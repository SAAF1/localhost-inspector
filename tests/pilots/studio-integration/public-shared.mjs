import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { attach, browserIdentity, launch, pair } from '../studio-foundation/browser.mjs'
import { closeService, exec, listeners, profileProcesses, sha, startService, until } from '../studio-foundation/host.mjs'
import { closedPanel } from './closed-panel.mjs'
import { customTemplates, databaseIdentity, defaultTemplates, expectCards, nativeFork, selectCard, templateTitle } from './drawdb.mjs'
import { afterBothSeeds, revalidateIncoming, undoRevalidated, updateFile } from './maintenance.mjs'

const [engineArg, appArg, evidenceArg] = process.argv.slice(2)
assert.ok(engineArg && appArg && evidenceArg, 'Usage: public-shared.mjs W6_CHECKOUT DRAWDB_CHECKOUT EVIDENCE_DIRECTORY')
const engine = await realpath(engineArg)
const app = await realpath(appArg)
const evidence = resolve(evidenceArg)
const subjectCommit = '0d963ec24f550eb86d0947f8d4a6f1443267b057'
const subjectTree = '9ad3c5781a388d87b9fa1f89de10720ec775753b'
const expected = process.env.INSPECTOR_W6_COMMIT ?? '24f95454174c58ab346b9dd33efad674369bf631'
const executable = process.env.INSPECTOR_BROWSER && await realpath(process.env.INSPECTOR_BROWSER)
const appPort = 5267
const helperPort = 5188
const origin = 'http://127.0.0.1:' + appPort
const route = '/templates'
const studio = origin + '/__inspector-flow/?page=' + encodeURIComponent(route)
const ownerFile = 'src/pages/Templates.jsx'
const ownerPath = join(app, ownerFile)
const initialSource = await readFile(ownerPath, 'utf8')
const trial = process.env.INSPECTOR_W6_TRIAL ?? 'primary'
const barrier = process.env.INSPECTOR_W6_SEED_BARRIER
const updates = process.env.INSPECTOR_W6_UPDATES && JSON.parse(await readFile(process.env.INSPECTOR_W6_UPDATES, 'utf8'))
assert.ok(['primary', 'undo'].includes(trial) && (!updates || barrier) && (trial === 'primary' || updates))
const root = await mkdtemp(join(tmpdir(), 'inspector-i01-w6-public-'))
const capture = join(root, 'capture'), canvas = join(root, 'canvas'), state = join(root, 'helper'), profile = join(root, 'chromium')
const host = join(engine, 'scripts/flow/serve.mjs')
const helperPath = join(engine, 'local-helper.mjs')
process.env.TMPDIR = join(root, 'tmp')
await mkdir(process.env.TMPDIR)
await mkdir(evidence, { recursive: true })

const timeline = [], active = [], reviewPorts = new Set(), errors = []
let context, page, frame, panel, journalFile, initialGeneration, deniedRestore
let stage = 'identity and paired durable startup'
function record(step, facts = {}) {
  const entry = { at: new Date().toISOString(), step, ...facts }
  timeline.push(entry)
  console.log(JSON.stringify(entry))
}
const json = (name, facts) => writeFile(join(evidence, name + '.json'), JSON.stringify(facts, null, 2) + '\n')
const screenshot = (name, target = page) => target.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled', timeout: 15_000 })
const git = async (root, ...args) => (await exec('git', ['-C', root, ...args])).stdout.trim()
const cli = (...args) => exec(process.execPath, [helperPath, state, ...args])
const handoff = async () => JSON.parse((await cli('handoff', String(appPort))).stdout)
const journal = async () => JSON.parse(await readFile(journalFile, 'utf8'))
const program = (label, args, cwd, port) => startService(label, args, cwd, port, evidence, active)
const frameGeneration = () => templateTitle(frame).evaluate(() => ({ route: location.pathname, generation: performance.timeOrigin,
  viewport: [innerWidth, innerHeight], outer: [top.innerWidth, top.innerHeight], theme: document.body.getAttribute('theme-mode') }))
const font = target => templateTitle(target).evaluate(node => getComputedStyle(node).fontSize)

async function services(boot) {
  const storage = await program('helper-' + boot, [helperPath, state, 'serve'], engine, helperPort)
  const original = await program('studio-' + boot, [host, '--source', app, String(appPort), canvas], app, appPort)
  record('durable services started', { boot, storage, original })
}

async function browser(boot) {
  context = executable
    ? await chromium.launchPersistentContext(profile, { executablePath: executable, headless: true,
      args: ['--no-sandbox'], viewport: { width: 1480, height: 1024 }, timeout: 20_000 })
    : await launch(profile, join(engine, 'dist/extension'))
  await context.route('**/*', intercepted => {
    const url = new URL(intercepted.request().url())
    return url.hostname === '127.0.0.1' || ['data:', 'blob:', 'chrome-extension:'].includes(url.protocol) ? intercepted.continue() : intercepted.abort()
  })
  page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(20_000)
  page.on('pageerror', error => errors.push({ stage, error: error.message }))
  await page.goto(studio, { timeout: 45_000 })
  await page.locator('body[data-canvas-editor]').waitFor()
  await page.locator('#app-preview[data-inspector-document="canvas"]').waitFor({ timeout: 40_000 })
  if (!executable) {
    const { id, worker } = await pair(context, state)
    await attach(context, page, id)
    record('built extension installed and paired alongside the durable canvas', { ...await browserIdentity(context, profile), worker: worker.url() })
  }
  frame = page.frameLocator('#app-preview')
  panel = await closedPanel(context, page)
  record('embedded browser ready', { boot, executable, profile, pids: await profileProcesses(profile), stop: 'persistent context.close()' })
}

async function closeBrowser() {
  await context?.close()
  context = undefined
  await until(async () => (await profileProcesses(profile)).length === 0, 'Headless Shell profile did not exit')
}

async function stopServices() {
  for (const child of active.splice(0).reverse()) record('stopped service', { label: child.label, pid: child.pid, exit: await closeService(child) })
  for (const port of [appPort, helperPort, ...reviewPorts]) assert.deepEqual(await listeners(port), [], 'Listener remained on ' + port)
}

async function reviewDialog() {
  await page.getByRole('button', { name: 'Review shared edits', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Review shared source edits' })
  const option = dialog.getByRole('option', { name: /14px corners/ })
  await option.waitFor({ state: 'attached' })
  await dialog.getByLabel('Pending shared edit').selectOption({ label: await option.textContent() })
  return dialog
}

function sameOperations(handoff, ids) {
  assert.deepEqual(handoff.operations.map(operation => operation.id).sort(), [...ids].sort())
}

async function saveIndependent() {
  await templateTitle(frame).click({ modifiers: ['Meta'] })
  await panel.set('#control-font-size', 29)
  await until(async () => (await font(frame)) === '29px', 'Independent font edit did not render')
  return until(async () => (await handoff()).operations.find(operation => operation.changes[0].property === 'font-size'), 'Independent edit did not save')
}

async function observe() {
  assert.equal(await git(engine, 'rev-parse', 'HEAD'), expected)
  assert.equal(await git(engine, 'status', '--porcelain=v1'), '')
  assert.equal(await git(app, 'rev-parse', 'HEAD'), subjectCommit)
  assert.equal(await git(app, 'rev-parse', 'HEAD^{tree}'), subjectTree)
  assert.equal(await git(app, 'status', '--porcelain=v1'), '')
  assert.deepEqual(await listeners(appPort), [])
  assert.deepEqual(await listeners(helperPort), [])
  record('verified public basis', { candidate: expected, tree: await git(engine, 'rev-parse', 'HEAD^{tree}'),
    subject: subjectCommit, subjectTree, node: process.version, browser: executable ? (await exec(executable, ['--version'])).stdout.trim() : 'matching Playwright Chromium',
    app, trial, initialSource: sha(initialSource), lockfile: sha(await readFile(join(app, 'package-lock.json'))), root, studio,
    topology: 'helper-backed embedded durable canvas' })
  await mkdir(capture)
  await writeFile(join(capture, 'map.json'), JSON.stringify({ origin, viewport: { width: 1180, height: 860 }, connections: [],
    frames: [{ id: 'frame-1', route, label: 'Templates', heading: 'Database schema templates', steps: [], checkpoint: [] },
      { id: 'frame-2', route: '/', label: 'DrawDB Home', heading: 'drawDB', steps: [], checkpoint: [] }] }))
  record('seed ordinary source listener', await program('seed', [host, '--source', app, String(appPort), capture], app, appPort))
  const binding = JSON.parse((await cli('bind', String(appPort), app)).stdout)
  journalFile = join(state, binding.id + '-changes.json')
  const seed = active.pop()
  await closeService(seed)
  await exec(process.execPath, [join(engine, 'scripts/flow/canvas.mjs'), 'init', canvas, capture], { cwd: engine })
  process.env.INSPECTOR_CANVAS_HELPER_STATE = state
  await services(1)
  await browser(1)

  stage = 'ordinary app baseline, native template and child/parent selection'
  const original = await expectCards(frame, 6, '6px')
  assert.equal(new Set(original.map(card => card.owner)).size, 1)
  assert.ok(original[0].owner)
  const native = await nativeFork(page, frame, { saveAsTemplate: true })
  await customTemplates(frame).click()
  const protectedCard = (await expectCards(frame, 1, '6px'))[0]
  assert.notEqual(protectedCard.owner, original[0].owner)
  const recordId = (await databaseIdentity(frame)).templates.find(item => item.custom === 1 && item.title === protectedCard.title)
  assert.ok(recordId?.id && recordId.templateId, 'Protected custom card did not match its native saved record')
  await defaultTemplates(frame).click()
  const originalFont = await font(frame)
  let q = trial === 'undo' ? await saveIndependent() : undefined
  const selection = await selectCard(frame, panel, page)
  initialGeneration = await frameGeneration()
  record('native protected record and shared selection', { selection, native, recordId, protectedCard, original, generation: initialGeneration })
  await screenshot('01-rendered-shared-scope')

  stage = 'two real shared edits and independent ordinary pending edit'
  const ids = []
  for (const next of [10, 14]) {
    await panel.set('#control-border-radius', next)
    const observed = await expectCards(frame, 6, next + 'px')
    const saved = await until(async () => (await handoff()).operations.find(operation =>
      operation.changes[0].authoredOwner?.file === ownerFile && operation.changes[0].requested === next + 'px'), 'No authored source operation saved')
    ids.push(saved.id)
    assert.equal(await readFile(ownerPath, 'utf8'), initialSource)
    record('shared edit saved', { px: next, operation: saved, observed })
  }
  await customTemplates(frame).click()
  assert.deepEqual((await expectCards(frame, 1, '6px'))[0], protectedCard)
  await defaultTemplates(frame).click()
  q ??= await saveIndependent()
  const pending = [...ids, q.id]
  sameOperations(await handoff(), pending)
  await json('journal-initial-pending', await journal())
  record('independent Q pending', { id: q.id, originalFont, operation: q })
  await screenshot('02-pending-14-and-q')

  stage = 'navigate away and return through saved edit'
  await frame.getByRole('link').filter({ has: frame.getByAltText('logo') }).click()
  await until(async () => page.locator('#app-preview').evaluate(node => node.contentWindow?.location.pathname === '/'), 'Ordinary logo did not navigate home')
  if (!(await panel.read('#edits-tab'))?.point) await page.locator('#inspector-toggle').click()
  await panel.click('#edits-tab')
  await panel.click('button.li-pending-open[data-edit-id="' + ids[1] + '"]')
  await expectCards(frame, 6, '14px')
  await until(async () => (await font(frame)) === '29px', 'Q was unavailable after saved entry return')
  sameOperations(await handoff(), pending)
  record('original operations usable after saved entry return', { generation: await frameGeneration(), ids: pending })

  stage = 'compare original and cold restart'
  await panel.click('#edits-tab')
  await panel.click('#clear')
  await expectCards(frame, 6, '6px')
  await until(async () => (await font(frame)) === originalFont, 'Original comparison kept Q applied')
  await panel.click('#design-tab')
  const compareField = await panel.read('#control-border-radius')
  assert.ok(!compareField || compareField.disabled, 'Comparison still permits editing')
  await panel.click('#edits-tab')
  await panel.click('#clear')
  await expectCards(frame, 6, '14px')
  await page.reload()
  await expectCards(frame, 6, '14px')
  sameOperations(await handoff(), pending)
  await closeBrowser()
  await stopServices()
  await services(2)
  await browser(2)
  await expectCards(frame, 6, '14px')
  await until(async () => (await font(frame)) === '29px', 'Q was unavailable after cold restart')
  await customTemplates(frame).click()
  assert.deepEqual((await expectCards(frame, 1, '6px'))[0], protectedCard)
  assert.deepEqual((await databaseIdentity(frame)).templates.find(item => item.id === recordId.id), recordId)
  await defaultTemplates(frame).click()
  sameOperations(await handoff(), pending)
  const reopened = await frameGeneration()
  assert.notEqual(reopened.generation, initialGeneration.generation)
  record('same V1 V2 Q and protected app record usable after cold restart', { ids: pending, generation: reopened, recordId })
  await screenshot('03-cold-return')

  let settlementBaseline = initialSource, expectedDirty = [ownerFile], dirtyNote
  if (updates) {
    stage = 'both independent old-basis seeds before actual incoming update'
    await afterBothSeeds({ barrier, trial, closeBrowser, stopServices, services, browser, pending, record })
    stage = 'actual incoming Git updates and explicit normal revalidation'
    const result = await revalidateIncoming({ updates, app, ownerFile, git, page, frame, panel, handoff,
      ids, q: q.id, expectPending: sameOperations, reviewDialog, font, record, screenshot })
    settlementBaseline = result.newSource
    dirtyNote = result.dirtyNote
    expectedDirty.unshift(updateFile)
    if (trial === 'undo') {
      stage = 'independent two-gesture undo companion'
      await undoRevalidated({ page, frame, panel, handoff, ids, q: q.id, expectPending: sameOperations, font, record, screenshot })
      await json('journal-after-undo-companion', await journal())
      assert.equal(await readFile(ownerPath, 'utf8'), settlementBaseline)
      assert.equal(await readFile(join(app, updateFile), 'utf8'), dirtyNote)
      return
    }
  }
  stage = 'rejected real source staging and ordinary retry'
  let dialog = await reviewDialog()
  const dir = dirname(ownerPath)
  const originalMode = (await stat(dir)).mode & 0o777
  const probe = join(dir, '.inspector-i01-write-probe')
  await chmod(dir, 0o555)
  deniedRestore = async () => chmod(dir, originalMode)
  try {
    await writeFile(probe, '', { flag: 'wx' })
    await rm(probe)
    await exec('mount', ['--bind', dir, dir])
    deniedRestore = async () => { await exec('umount', [dir]); await chmod(dir, originalMode) }
    await exec('mount', ['-o', 'remount,bind,ro', dir])
  } catch (error) { if (error.code !== 'EACCES') throw error }
  const denied = page.waitForResponse(response => response.url().endsWith('/shared-source') && response.request().postDataJSON().type === 'prepare')
  await dialog.getByRole('button', { name: 'Apply to source and prepare review' }).click()
  const failure = await denied
  const failureReceipt = await failure.json()
  assert.equal(failure.status(), 409)
  assert.match(failureReceipt.error, /(EACCES|EROFS).+open/i)
  await deniedRestore()
  deniedRestore = undefined
  assert.equal(await readFile(ownerPath, 'utf8'), settlementBaseline)
  sameOperations(await handoff(), pending)
  await expectCards(frame, 6, '14px')
  record('physical write refused before source mutation', { failureReceipt, ids: pending, sha: sha(settlementBaseline) })
  await screenshot('04-refused-write')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  dialog = await reviewDialog()
  await dialog.getByRole('button', { name: 'Apply to source and prepare review' }).click()
  const ordinaryLink = dialog.getByRole('link', { name: 'Open ordinary app' })
  await ordinaryLink.waitFor({ timeout: 170_000 })
  const url = await ordinaryLink.getAttribute('href')
  reviewPorts.add(Number(new URL(url).port))

  stage = 'ordinary observed source, direct user confirmation and settlement'
  const ordinary = context.waitForEvent('page')
  await ordinaryLink.click()
  const realApp = await ordinary
  const realCards = await expectCards(realApp, 6, '14px')
  assert.ok(realCards.every(card => card.owner === null), 'Ordinary app was instrumented')
  assert.equal(await realApp.locator('style[data-li-onlook-runtime], #localhost-inspector').count(), 0)
  assert.equal(await font(realApp), originalFont)
  const realFork = await nativeFork(realApp, realApp, { saveAsTemplate: true })
  await customTemplates(realApp).click()
  const realProtected = (await expectCards(realApp, 1, '6px'))[0]
  await defaultTemplates(realApp).click()
  const changed = await git(app, 'diff', '--', ownerFile)
  assert.deepEqual((await git(app, 'diff', '--name-only')).split('\n'), expectedDirty)
  assert.equal((await git(app, 'diff', '--cached', '--name-only')), '')
  const after = await readFile(ownerPath, 'utf8')
  assert.equal(after, settlementBaseline.replace(updates ? 'border rounded-lg"' : 'border rounded-md"', 'border rounded-[14px]"'))
  if (updates) assert.equal(await readFile(join(app, updateFile), 'utf8'), dirtyNote)
  await writeFile(join(evidence, 'accepted-source.patch'), changed + '\n')
  record('ordinary app and source diff verified', { url, realCards, realProtected, realFork, sha: sha(after) })
  await screenshot('05-ordinary-verified-14', realApp)
  await realApp.close()
  await dialog.getByLabel('Result you observed').fill('Six default cards rendered 14px in the ordinary DrawDB production build.')
  await dialog.getByLabel('Unaffected use and app behavior you checked').fill('All thumbnails and the separately authored custom template stayed 6px. Native fork and Save as template worked.')
  await dialog.getByRole('button', { name: 'Confirm verified source' }).click()
  await dialog.getByRole('status').filter({ hasText: 'Source verified.' }).waitFor()
  const settled = await handoff()
  sameOperations(settled, [q.id])
  await json('journal-after-confirm', await journal())
  await json('handoff-after-confirm', settled)
  await screenshot('06-source-verified')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.reload()
  await expectCards(frame, 6, '14px')
  await until(async () => (await font(frame)) === '29px', 'Q no longer usable after source confirmation')
  record('public integrated flow complete', { v1: ids[0], v2: ids[1], independent: q.id, revision: settled.revision, pageErrors: errors })
}

try {
  await observe()
} catch (error) {
  record('public observer stopped', { stage, error: error.stack, pageErrors: errors })
  if (page) await screenshot('failure').catch(() => {})
  if (journalFile) await journal().then(value => json('journal-on-failure', value)).catch(() => {})
  throw error
} finally {
  await deniedRestore?.()
  const cleanup = await Promise.allSettled([closeBrowser(), stopServices()])
  record('cleanup', { cleanup, remainingBrowser: await profileProcesses(profile), previewPorts: [...reviewPorts] })
  await json('timeline', timeline)
  if (cleanup.every(result => result.status === 'fulfilled')) await rm(root, { recursive: true, force: true })
  else assert.fail('An owned browser or listener remained')
}
