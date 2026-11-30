import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { attach, browserIdentity, launch, pair } from '../studio-foundation/browser.mjs'
import { bundle, closeService, exec, listeners, profileProcesses, sha, startService, until } from '../studio-foundation/host.mjs'
import { closedPanel } from './closed-panel.mjs'
import { customTemplates, databaseIdentity, defaultTemplates, expectCards, nativeFork, selectCard, tabPreview, templateTitle } from './drawdb.mjs'
import { afterBothSeeds, revalidateIncoming, undoRevalidated, updateFile } from './maintenance.mjs'
import { settlePublicShared } from './review-source.mjs'
import { observeSavedRoute } from './route-observation.mjs'
import { reconnectOccurrence } from './occurrence-reconnect.mjs'

const [engineArg, appArg, evidenceArg] = process.argv.slice(2)
assert.ok(engineArg && appArg && evidenceArg, 'Usage: public-shared.mjs W6_CHECKOUT DRAWDB_CHECKOUT EVIDENCE_DIRECTORY')
const engine = await realpath(engineArg)
const app = await realpath(appArg)
const evidence = resolve(evidenceArg)
const subjectCommit = '0d963ec24f550eb86d0947f8d4a6f1443267b057'
const subjectTree = '9ad3c5781a388d87b9fa1f89de10720ec775753b'
const expected = process.env.INSPECTOR_W6_COMMIT ?? '8b7ccc9f99e7dcd2959f610ca71c347576bd6638'
const legacyCommit = '02c61945bb1788259bd630a8352eca15fdedabbf'
const legacyTree = 'f7b8211100eae3daf5ab1c917b60dcb9f9dc52aa'
const legacy = process.env.INSPECTOR_W6_LEGACY_ENGINE && await realpath(process.env.INSPECTOR_W6_LEGACY_ENGINE)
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
const updatesPath = process.env.INSPECTOR_W6_UPDATES
assert.ok(['primary', 'undo', 'fault', 'legacy'].includes(trial) && (!updatesPath || barrier) && (trial !== 'undo' || updatesPath))
assert.equal(Boolean(legacy), trial === 'legacy', 'Use an exact old product checkout only for the independent legacy trial')
let runningEngine = legacy || engine
const root = await mkdtemp(join(tmpdir(), 'inspector-i01-w6-public-'))
const capture = join(root, 'capture'), canvas = join(root, 'canvas'), state = join(root, 'helper'), profile = join(root, 'chromium')
const host = () => join(runningEngine, 'scripts/flow/serve.mjs')
const helperPath = () => join(runningEngine, 'local-helper.mjs')
process.env.TMPDIR = join(root, 'tmp')
await mkdir(process.env.TMPDIR)
await mkdir(evidence, { recursive: true })

const timeline = [], active = [], reviewPorts = new Set(), errors = []
const unachieved = []
let context, page, frame, panel, journalFile, initialGeneration
let stage = 'identity and paired durable startup'
function record(step, facts = {}) {
  const entry = { at: new Date().toISOString(), step, ...facts }
  timeline.push(entry)
  console.log(JSON.stringify(entry))
}
const json = (name, facts) => writeFile(join(evidence, name + '.json'), JSON.stringify(facts, null, 2) + '\n')
const screenshot = (name, target = page) => target.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled', timeout: 15_000 })
const git = async (root, ...args) => (await exec('git', ['-C', root, ...args])).stdout.trim()
const cli = (...args) => exec(process.execPath, [helperPath(), state, ...args])
const handoff = async () => JSON.parse((await cli('handoff', String(appPort))).stdout)
const journal = async () => JSON.parse(await readFile(journalFile, 'utf8'))
const program = (label, args, cwd, port) => startService(label, args, cwd, port, evidence, active)
const frameGeneration = () => templateTitle(frame).evaluate(() => ({ route: location.pathname, generation: performance.timeOrigin,
  viewport: [innerWidth, innerHeight], outer: [top.innerWidth, top.innerHeight], theme: document.body.getAttribute('theme-mode') }))
const qValue = target => defaultTemplates(target).evaluate(node => getComputedStyle(node).paddingLeft)

async function settledRoute() {
  return page.locator('#app-preview').evaluate(async node => {
    const app = node.contentWindow
    const loading = app.phaseAInspectorReady
    await loading
    return loading && app.localhostInspectorGeneration?.() ? app.location.pathname : null
  })
}

async function services(boot) {
  const storage = await program('helper-' + boot, [helperPath(), state, 'serve'], runningEngine, helperPort)
  const original = await program('studio-' + boot, [host(), '--source', app, String(appPort), canvas], app, appPort)
  record('durable services started', { boot, product: await git(runningEngine, 'rev-parse', 'HEAD'), storage, original })
}

async function browser(boot) {
  context = executable
    ? await chromium.launchPersistentContext(profile, { executablePath: executable, headless: true,
      args: ['--no-sandbox'], viewport: { width: 1480, height: 1024 }, timeout: 20_000 })
    : await launch(profile, join(runningEngine, 'dist/extension'))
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
  const target = defaultTemplates(frame)
  const nativeId = await target.getAttribute('id')
  assert.ok(nativeId, 'The independent control must have its naturally authored runtime identity')
  await target.click({ modifiers: ['Meta'], position: { x: 3, y: 12 } })
  if (!(await panel.read('#control-padding-left'))?.point) await panel.click('#control-padding-toggle')
  await panel.set('#control-padding-left', 29)
  await until(async () => (await qValue(frame)) === '29px', 'Independent padding edit did not render')
  const operation = await until(async () => (await handoff()).operations.find(operation => operation.changes[0].property === 'padding-left'), 'Independent edit did not save')
  assert.equal(operation.changes[0].target.id, nativeId)
  assert.equal(operation.changes[0].previewRestore, 'unique')
  return operation
}

async function observePendingQ(name) {
  const initial = await tabPreview(frame)
  let settled = initial
  const usable = await until(async () => {
    settled = await tabPreview(frame)
    return settled.computed === '29px'
  }, 'Q did not settle visibly', 4500).then(() => true, () => false)
  record('observable independent pending Q', { name, usable, initial, settled })
  if (!usable) unachieved.push('Q unavailable ' + name)
}

async function observe() {
  assert.equal(await git(engine, 'rev-parse', 'HEAD'), expected)
  assert.equal(await git(engine, 'status', '--porcelain=v1'), '')
  if (legacy) {
    assert.notEqual(expected, legacyCommit)
    assert.equal(await git(legacy, 'rev-parse', 'HEAD'), legacyCommit)
    assert.equal(await git(legacy, 'rev-parse', 'HEAD^{tree}'), legacyTree)
    assert.equal(await git(legacy, 'status', '--porcelain=v1'), '')
    record('independent legacy migration basis', { commit: legacyCommit, tree: legacyTree, app, profile, state })
  }
  assert.equal(await git(app, 'rev-parse', 'HEAD'), subjectCommit)
  assert.equal(await git(app, 'rev-parse', 'HEAD^{tree}'), subjectTree)
  assert.equal(await git(app, 'status', '--porcelain=v1'), '')
  assert.deepEqual(await listeners(appPort), [])
  assert.deepEqual(await listeners(helperPort), [])
  const extensionBuild = executable ? undefined : (await bundle(join(engine, 'dist/extension'))).digest
  record('verified public basis', { candidate: expected, tree: await git(engine, 'rev-parse', 'HEAD^{tree}'),
    extensionBuild, productLockfile: sha(await readFile(join(engine, 'package-lock.json'))),
    subject: subjectCommit, subjectTree, node: process.version, browser: executable ? (await exec(executable, ['--version'])).stdout.trim() : 'matching Playwright Chromium',
    app, trial, initialSource: sha(initialSource), lockfile: sha(await readFile(join(app, 'package-lock.json'))), root, studio,
    topology: 'helper-backed embedded durable canvas' })
  await mkdir(capture)
  await writeFile(join(capture, 'map.json'), JSON.stringify({ origin, viewport: { width: 1180, height: 860 }, connections: [],
    frames: [{ id: 'frame-1', route, label: 'Templates', heading: 'Templates | drawDB', steps: [], checkpoint: [] },
      { id: 'frame-2', route: '/', label: 'DrawDB Home', heading: 'Draw, Copy, and Paste', steps: [], checkpoint: [] }] }))
  record('seed ordinary source listener', await program('seed', [host(), '--source', app, String(appPort), capture], app, appPort))
  const binding = JSON.parse((await cli('bind', String(appPort), app)).stdout)
  journalFile = join(state, binding.id + '-changes.json')
  const seed = active.pop()
  await closeService(seed)
  await exec(process.execPath, [join(runningEngine, 'scripts/flow/canvas.mjs'), 'init', canvas, capture], { cwd: runningEngine })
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
  const forkState = await databaseIdentity(frame, { template: recordId.templateId, diagram: native.final.split('/').at(-1) })
  await json('native-fork-work', { recordId, native, ...forkState })
  await defaultTemplates(frame).click()
  const originalQ = await qValue(frame)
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
  record('independent Q pending', { id: q.id, originalQ, operation: q, actual: await tabPreview(frame) })
  await screenshot('02-pending-14-and-q')

  if (legacy) {
    stage = 'migrate an actual rc7 operation through normal explicit Reconnect'
    await closeBrowser()
    await stopServices()
    runningEngine = engine
    await services('repaired')
    await browser('repaired')
    await expectCards(frame, 6, '14px')
    sameOperations(await handoff(), pending)
    const revision = await reconnectOccurrence({ frame, panel, q: q.id, journal, record, screenshot })
    await json('journal-reconnected', await journal())
    sameOperations(await handoff(), pending)
    stage = 'cold reopen the corrected original legacy operation'
    await closeBrowser()
    await stopServices()
    await services('repaired-cold')
    await browser('repaired-cold')
    await expectCards(frame, 6, '14px')
    await observePendingQ('after cold reopen of the same once-reconnected operation')
    sameOperations(await handoff(), pending)
    assert.equal((await journal()).revision, revision)
    await customTemplates(frame).click()
    await expectCards(frame, 1, '6px')
    assert.deepEqual((await databaseIdentity(frame)).templates.find(item => item.id === recordId.id), recordId)
    await defaultTemplates(frame).click()
    await screenshot('legacy-reconnected-cold')
    record('original legacy Q and native fork verified after another normal cold reopen', { q: q.id, revision, recordId })
    assert.deepEqual(unachieved, [])
    return
  }

  async function settle(settlementBaseline, dirtyNote) {
    const verifyNativeRecord = async () => {
      await customTemplates(frame).click()
      const [restored] = await expectCards(frame, 1, '6px')
      assert.equal(restored.title, protectedCard.title)
      assert.deepEqual((await databaseIdentity(frame)).templates.find(item => item.id === recordId.id), recordId)
      await defaultTemplates(frame).click()
      record('same protected native record after settled-source reopen', { recordId, restored })
    }
    await settlePublicShared({ app, ownerFile, settlementBaseline, dirtyNote, originalQ, ids, q: q.id, pending,
      page, frame, context, reviewDialog, handoff, journal, sameOperations, qValue, git, json, screenshot, evidence,
      record, reviewPorts, fault: trial === 'fault', observePendingQ, verifyNativeRecord, studio, settledRoute,
      reopenFailed: () => { unachieved.push('post-confirm Studio reopen required manual entry') }, markStage: next => { stage = next } })
  }
  if (trial === 'fault') {
    await settle(initialSource)
    assert.deepEqual(unachieved, [])
    return
  }

  stage = 'navigate away and return through saved edit'
  const stopRouteObservation = await observeSavedRoute(page)
  await frame.getByRole('link').filter({ has: frame.getByAltText('logo') }).click()
  const homeLink = frame.getByRole('link', { name: 'Templates', exact: true }).first()
  await homeLink.waitFor()
  await until(async () => (await settledRoute()) === '/', 'Ordinary Home route had no settled Inspector generation')
  if (!(await panel.read('#edits-tab'))?.point) await page.locator('#inspector-toggle').click()
  await panel.click('#edits-tab')
  await panel.click('button.li-pending-open[data-edit-id="' + ids[1] + '"]')
  const savedReturn = await until(async () => (await settledRoute()) === route, 'The saved edit did not return to its application route', 8000).then(() => true, () => false)
  await json('saved-route-observation', await stopRouteObservation())
  if (!savedReturn) {
    const current = await handoff()
    const saved = current.operations.find(operation => operation.id === ids[1])
    const error = await panel.read('#pending-status') ?? await panel.read('#status')
    const actual = await page.locator('#app-preview').evaluate(node => node.contentWindow.location.href)
    record('saved entry navigation did not return; continuing original IDs via native link', { error, ids: pending,
      intended: saved?.changes[0].route, frameState: (await journal()).edits.find(edit => edit.id === ids[1])?.frameState, protectedRecord: recordId, actual })
    await screenshot('saved-entry-failed')
    await homeLink.click()
    unachieved.push('saved-entry navigation required native app recovery')
  }
  await expectCards(frame, 6, '14px')
  await observePendingQ('after saved entry return')
  sameOperations(await handoff(), pending)
  record('V2 visibly restored and original operations retained after returning to Templates', { savedReturn, generation: await frameGeneration(), ids: pending })

  stage = 'compare original and cold restart'
  await panel.click('#edits-tab')
  await panel.click('#clear')
  await expectCards(frame, 6, '6px')
  await until(async () => (await qValue(frame)) === originalQ, 'Original comparison kept Q applied')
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
  await observePendingQ('after cold restart')
  await customTemplates(frame).click()
  assert.deepEqual((await expectCards(frame, 1, '6px'))[0], protectedCard)
  assert.deepEqual((await databaseIdentity(frame)).templates.find(item => item.id === recordId.id), recordId)
  await defaultTemplates(frame).click()
  sameOperations(await handoff(), pending)
  const reopened = await frameGeneration()
  assert.notEqual(reopened.generation, initialGeneration.generation)
  record('V2 visibly restored and original operation IDs and app record retained after cold restart', { ids: pending, generation: reopened, recordId })
  await screenshot('03-cold-return')

  let settlementBaseline = initialSource, dirtyNote
  if (updatesPath) {
    stage = 'both independent old-basis seeds before actual incoming update'
    await afterBothSeeds({ barrier, trial, closeBrowser, stopServices, services, browser, pending, record })
    stage = 'actual incoming Git updates and explicit normal revalidation'
    const updates = JSON.parse(await readFile(updatesPath, 'utf8'))
    const result = await revalidateIncoming({ updates, app, ownerFile, git, page, frame, panel, handoff,
      ids, q: q.id, expectPending: sameOperations, reviewDialog, observePendingQ, record, screenshot })
    settlementBaseline = result.newSource
    dirtyNote = result.dirtyNote
    if (trial === 'undo') {
      stage = 'independent two-gesture undo companion'
      await undoRevalidated({ page, frame, panel, handoff, ids, q: q.id, expectPending: sameOperations, observePendingQ, record, screenshot })
      await json('journal-after-undo-companion', await journal())
      assert.equal(await readFile(ownerPath, 'utf8'), settlementBaseline)
      assert.equal(await readFile(join(app, updateFile), 'utf8'), dirtyNote)
      assert.deepEqual(unachieved, [])
      return
    }
  }
  await settle(settlementBaseline, dirtyNote)
  assert.deepEqual(unachieved, [])

}

try {
  await observe()
} catch (error) {
  record('public observer stopped', { stage, error: error.stack, pageErrors: errors })
  if (page) await screenshot('failure').catch(() => {})
  if (journalFile) await journal().then(value => json('journal-on-failure', value)).catch(() => {})
  throw error
} finally {
  const cleanup = await Promise.allSettled([closeBrowser(), stopServices()])
  record('cleanup', { cleanup, remainingBrowser: await profileProcesses(profile), previewPorts: [...reviewPorts] })
  await json('timeline', timeline)
  if (cleanup.every(result => result.status === 'fulfilled')) await rm(root, { recursive: true, force: true })
  else assert.fail('An owned browser or listener remained')
}
