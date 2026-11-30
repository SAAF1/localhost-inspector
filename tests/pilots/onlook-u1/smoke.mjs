import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { availablePort, processOwner, waitFor } from '../durable/native-queue-host.mjs'
import { bankSmoke, checkpoint } from './drawdb-data.mjs'
import { extensionBrowser, installed, ordinaryBrowser, profileIdentity } from './smoke-browser.mjs'

const exec = promisify(execFile)
const engine = 'baa0d1b69abc9fda2f413566e231b5dda78cd9e0'
const engineTree = 'b1728bd19ce978d44b6edea8b8761ca6024df086'
const app = await realpath(process.argv[2])
const evidence = resolve(process.argv[3])
const repo = await realpath('.')
const root = await realpath(await mkdtemp(join(tmpdir(), 'onlook-u1-smoke-')))
const extension = join(repo, 'dist/extension')
const vite = join(app, 'node_modules/vite/bin/vite.js')
const prep = join(repo, 'tests/pilots/onlook-u1/prepare.sh')
const publicFile = 'src/pages/LandingPage.jsx'
const state = join(root, 'helper')
const ports = []
const browserPids = []
const owners = []
const records = []
let context
let stage = 'verify inputs'
await mkdir(evidence, { recursive: true })

const sha = data => createHash('sha256').update(data).digest('hex')
const git = async (dir, ...args) => (await exec('git', ['-C', dir, ...args], { maxBuffer: 2e6 })).stdout
const json = (file, value) => writeFile(join(evidence, file), JSON.stringify(value, null, 2) + '\n')
const show = async (page, file) => page.screenshot({ path: join(evidence, file + '.png'), animations: 'disabled', timeout: 12000 })
const port = async () => {
  const next = await availablePort()
  ports.push(next)
  return next
}
const reachable = candidate => fetch('http://127.0.0.1:' + candidate, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false)
const alive = async pid => readFile('/proc/' + pid + '/stat', 'utf8').then(() => true, () => false)

function record(event, facts = {}) {
  const row = JSON.stringify({ at: new Date().toISOString(), event, ...facts })
  records.push(row)
  console.log(row)
}
async function buildDigest(label, directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  const files = await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
    const path = join(entry.parentPath, entry.name)
    return [relative(directory, path), sha(await readFile(path))]
  }))
  files.sort(([a], [b]) => a.localeCompare(b))
  await json(label + '-bundle-files.json', files)
  return sha(JSON.stringify(files))
}
async function listener(pid, expectedCwd, boundPort) {
  const { stdout } = await exec('/usr/bin/lsof', ['-nP', '-t', '-iTCP:' + boundPort, '-sTCP:LISTEN'])
  assert.equal(stdout.trim(), String(pid))
  const cwd = await readlink('/proc/' + pid + '/cwd')
  assert.equal(cwd, expectedCwd)
  return { pid, cwd, port: boundPort, stop: 'kill -TERM -- -' + pid }
}
async function startApp(kind, appPort) {
  const service = processOwner()
  owners.push(service)
  const args = [vite, ...(kind === 'preview' ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(appPort), '--strictPort']
  const { child } = service.start('DrawDB ' + kind, args, { cwd: app })
  await waitFor(() => reachable(appPort), 'Vite listener not ready: ' + kind, 20000)
  record('app listening', { kind, command: [process.execPath, ...args], ...await listener(child.pid, app, appPort) })
  return service
}
async function openBrowser(profile, appExtension) {
  const path = join(root, profile)
  context = await (appExtension ? extensionBrowser(path, extension) : ordinaryBrowser(path))
  const identity = await profileIdentity(context, path, exec)
  browserPids.push(identity.pid)
  record('browser opened', identity)
  const page = context.pages()[0]
  page.setDefaultTimeout(15000)
  return page
}
async function closeBrowser() {
  await context.close()
  context = undefined
}
const cards = page => page.locator('#features .rounded-xl, #features [class*="rounded-[37px]"]')
const protectedNode = page => page.getByRole('button', { name: 'Learn more', exact: true })
async function visual(page) {
  const features = cards(page)
  await features.first().waitFor()
  const result = await features.evaluateAll(nodes => nodes.map(node => ({
    radius: getComputedStyle(node).borderRadius, className: node.className,
    oid: node.getAttribute('data-oid'), inline: node.style.borderRadius,
  })))
  assert.ok(result.length > 1)
  return {
    cards: result,
    unrelated: await protectedNode(page).evaluate(node => getComputedStyle(node).borderRadius),
    css: await page.locator('html').evaluate(node => node.querySelector('style[data-li-onlook-runtime="onlook-v1"]')?.textContent ?? null),
    markers: await page.locator('[data-li-onlook-source]').count(),
  }
}
try {
  assert.equal((await git(repo, 'rev-parse', engine + '^{tree}')).trim(), engineTree)
  assert.equal(await git(repo, 'diff', engine, '--', '.', ':(exclude)tests/pilots/onlook-u1', ':(exclude).github/workflows/check.yml', ':(exclude).github/workflows/onlook-u1-preparation.yml'), '')
  assert.equal(await git(app, 'status', '--porcelain', '--untracked-files=all'), '')
  record('inputs verified', { engine, engineTree, harness: (await git(repo, 'rev-parse', 'HEAD')).trim(),
    source: (await git(app, 'rev-parse', 'HEAD')).trim(), appTree: (await git(app, 'rev-parse', 'HEAD^{tree}')).trim(),
    app, node: process.version, platform: process.platform, inspectorLock: sha(await readFile(join(repo, 'package-lock.json'))),
    appLock: sha(await readFile(join(app, 'package-lock.json'))),
    ordinaryBuild: await buildDigest('ordinary', join(app, 'dist')), extensionBuild: await buildDigest('extension', extension) })

  stage = 'ordinary pinned app and seed data'
  const ordinaryPort = await port()
  const ordinary = await startApp('preview', ordinaryPort)
  const ordinaryURL = 'http://127.0.0.1:' + ordinaryPort
  const ordinaryPage = await openBrowser('ordinary', false)
  await ordinaryPage.goto(ordinaryURL + '/editor')
  await ordinaryPage.getByText('Choose a database', { exact: true }).waitFor()
  const ordinarySeed = await checkpoint(ordinaryPage, 0)
  await ordinaryPage.goto(ordinaryURL)
  const ordinaryVisual = await visual(ordinaryPage)
  assert.equal(ordinaryVisual.markers, 0)
  assert.equal(ordinaryVisual.css, null)
  record('ordinary baseline', { data: ordinarySeed, visual: ordinaryVisual })
  await closeBrowser()
  const bankPage = await openBrowser('bank', false)
  try {
    const bank = await bankSmoke(context, bankPage, ordinaryURL)
    assert.equal(bank.blank.digest, ordinarySeed.digest)
    record('Bank template fork, native table creation, save and reopen', bank)
  } catch (error) {
    record('ordinary Bank onboarding observer failed', { error: error.stack })
    process.exitCode = 1
  } finally { await closeBrowser() }
  const fresh = await openBrowser('ordinary-reset', false)
  await fresh.goto(ordinaryURL + '/editor')
  await fresh.getByText('Choose a database', { exact: true }).waitFor()
  const freshSeed = await checkpoint(fresh, 0)
  assert.equal(freshSeed.digest, ordinarySeed.digest)
  record('ordinary fresh profile on the same origin stayed at the native baseline', { data: freshSeed })
  await closeBrowser()
  await ordinary.close()

  stage = 'generic A2 preparation and bound editable app'
  const preparedAt = performance.now()
  await exec('bash', [prep, app, evidence])
  const preparedTree = (await readFile(join(evidence, 'prepared-tree.txt'), 'utf8')).trim()
  const index = JSON.parse(await readFile(join(evidence, 'annotation-index.json'), 'utf8'))
  const markers = index.changed.flatMap(file => file.map)
  record('prepared without app maps or dependency changes', { preparedTree, files: index.changed.length,
    markers: markers.length, syntacticallyEligible: markers.filter(item => item.supported).length, ms: performance.now() - preparedAt })
  const appPort = await port()
  const helperPort = await port()
  const origin = 'http://127.0.0.1:' + appPort
  const dev = await startApp('dev', appPort)
  const env = { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort) }
  const helper = async (...args) => JSON.parse((await exec(process.execPath, [join(repo, 'local-helper.mjs'), state, ...args], { env })).stdout)
  const handoff = () => helper('handoff', String(appPort))
  await helper('bind', String(appPort), app)
  const helperOwner = processOwner()
  owners.push(helperOwner)
  const helperArgs = [join(repo, 'local-helper.mjs'), state, 'serve']
  const helperService = helperOwner.start('Inspector helper', helperArgs, { cwd: repo, env })
  await waitFor(() => helperService.output.includes('helper listening'), 'Helper did not start')
  const initial = await handoff()
  assert.equal(initial.operations.length, 0)
  record('helper bound with fresh journal', { state, source: app, origin, journal: initial.project, revision: initial.revision,
    command: [process.execPath, ...helperArgs], ...await listener(helperService.child.pid, repo, helperPort) })

  stage = 'installed Inspector public homepage radius smoke'
  const page = await openBrowser('installed', true)
  await page.goto(origin)
  const baseline = await visual(page)
  assert.equal(baseline.cards.length, ordinaryVisual.cards.length)
  assert.deepEqual(baseline.cards.map(card => card.radius), ordinaryVisual.cards.map(card => card.radius))
  assert.ok(baseline.cards.every(card => card.oid && card.oid === baseline.cards[0].oid))
  const ui = await installed(context, page, state, helperPort)
  record('paired and attached through browser action', { url: page.url(), chrome: ui.version, baseline })
  const first = cards(page).first()
  await first.scrollIntoViewIfNeeded()
  const hit = await first.evaluate(node => {
    const { left, right, top, bottom } = node.getBoundingClientRect()
    const y = (top + bottom) / 2
    const x = [left + 0.5, right - 0.5].find(edge => document.elementFromPoint(edge, y) === node)
    if (x === undefined) throw Error('Could not find an actual hit point on the card border')
    window.addEventListener('click', event => {
      window.__a2SmokeClick = { tag: event.target.localName, className: event.target.getAttribute('class'),
        revision: event.target.getAttribute('data-li-revision'), oid: event.target.getAttribute('data-oid'), meta: event.metaKey }
    }, { capture: true, once: true })
    return { x, y, oid: node.getAttribute('data-oid') }
  })
  assert.equal(hit.oid, baseline.cards[0].oid)
  await page.keyboard.down('Meta')
  try { await page.mouse.click(hit.x, hit.y) }
  finally { await page.keyboard.up('Meta') }
  const selected = await page.evaluate(() => window.__a2SmokeClick)
  record('normal occurrence selection hit the annotated outer card', { selected, hit })
  assert.equal(selected?.oid, baseline.cards[0].oid)
  assert.ok(selected.meta && selected.revision)
  const field = '#control-border-radius'
  await ui.click(field)
  await page.keyboard.press('Control+a')
  await page.keyboard.type('37')
  assert.equal((await ui.panel(field)).value, '37')
  const start = performance.now()
  await page.keyboard.press('Enter')
  let updated
  try {
    await waitFor(async () => {
      updated = await visual(page)
      return updated.cards.every(card => card.radius === '37px') && updated.css?.includes('border-radius:37px')
    }, 'Installed A2 donor preview did not reach the repeated public cards')
  } finally {
    const rules = await page.evaluate(() => {
      const walk = (rules, layer) => Array.from(rules).flatMap(rule => {
        if (rule.cssRules) return walk(rule.cssRules, rule.name ?? layer)
        if (!rule.selectorText?.includes('rounded-xl') || !rule.style?.borderRadius) return []
        const matches = document.querySelectorAll(rule.selectorText)
        return [{ layer, selector: rule.selectorText, radius: rule.style.borderRadius, matches: matches.length }]
      })
      return Array.from(document.styleSheets).flatMap(sheet => {
        try { return walk(sheet.cssRules) } catch { return [] }
      })
    })
    record('installed owner, observed computed radii, matching CSS and journal', {
      selected, updated, rules, status: await ui.panel('#pending-status'), handoff: await handoff() })
  }
  const previewMs = performance.now() - start
  let pending
  await waitFor(async () => (pending = await handoff()).operations.length === 1, 'Pending radius operation did not reach the helper')
  const [operation] = pending.operations
  assert.equal(pending.operations.length, 1)
  assert.equal(operation.scope, 'feature-template')
  assert.equal(operation.status, 'pending')
  assert.equal(operation.changes[0].prepared.file, publicFile)
  assert.equal(updated.unrelated, baseline.unrelated)
  assert.ok(updated.cards.every((card, index) => !card.inline && card.className === baseline.cards[index].className))
  record('donor preview and pending operation', { previewMs, acknowledgementMs: performance.now() - start, updated, operation })
  await show(page, 'installed-preview')

  stage = 'ordinary helper source write and cleanup'
  const staged = await helper('write-onlook-source', String(appPort), String(pending.revision), operation.id)
  assert.equal(staged.sourceState, 'written-awaiting-verification')
  assert.equal(staged.afterClass, 'rounded-[37px]')
  await json('writer-receipt.json', staged)
  await writeFile(join(evidence, 'prepared-source.patch'), await git(app, 'diff', '--binary', 'HEAD'))
  const files = (await readFile(join(evidence, 'prepared-files.txt'), 'utf8')).trim().split('\n')
  await exec(process.execPath, [join(repo, 'scripts/onlook-prepare.mjs'), 'clean', app, ...files])
  assert.equal((await git(app, 'diff', '--name-only', 'HEAD')).trim(), publicFile)
  const designPatch = await git(app, 'diff', '--binary', 'HEAD')
  assert.match(designPatch, /\+\s+className="flex rounded-\[37px\]/)
  assert.doesNotMatch(designPatch, /data-oid|data-li-onlook-source/)
  await writeFile(join(evidence, 'design-only.patch'), designPatch)
  record('writer invocation and annotation cleanup', { staged, designPatch: sha(designPatch) })
  await closeBrowser()
  await dev.close()
  await waitFor(async () => !await reachable(appPort), 'Vite dev loopback listener did not stop')
  const { stdout, stderr } = await exec('npm', ['run', 'build'], { cwd: app, maxBuffer: 2e6 })
  await writeFile(join(evidence, 'design-build.log'), stdout + stderr)
  const production = await startApp('preview', appPort)
  const sourceBasis = await helper('verification-basis', String(appPort), 'dist')
  const sourcePage = await openBrowser('clean-source', false)
  await sourcePage.goto(origin)
  const changed = await visual(sourcePage)
  assert.ok(changed.cards.every(card => card.radius === '37px' && !card.inline && card.oid === null))
  assert.equal(changed.unrelated, baseline.unrelated)
  assert.equal(changed.css, null)
  assert.equal(changed.markers, 0)
  await cards(sourcePage).first().scrollIntoViewIfNeeded()
  await show(sourcePage, 'source-only')
  assert.deepEqual(await helper('verification-basis', String(appPort), 'dist'), sourceBasis)
  const report = join(root, 'verification.json')
  await writeFile(report, JSON.stringify({ projectId: pending.project.id, revision: pending.revision, sourceBasis,
    verified: [{ id: operation.id, summary: 'Fresh DrawDB production build computed 37px on the repeated public homepage feature cards.' }] }))
  const completed = await helper('complete', String(appPort), report)
  assert.equal(completed.completed[0].id, operation.id)
  assert.equal((await handoff()).operations.length, 0)
  record('clean ordinary production verified and source operation completed', { changed, completed,
    designBuild: await buildDigest('design', join(app, 'dist')), sourceBasis })
  await closeBrowser()

  stage = 'isolated reset'
  await production.close()
  await git(app, 'restore', '--source=HEAD', '--', publicFile)
  assert.equal(await git(app, 'status', '--porcelain', '--untracked-files=all'), '')
  const restored = join(evidence, 'reset-preparation')
  await exec('bash', [prep, app, restored])
  assert.equal((await readFile(join(restored, 'prepared-tree.txt'), 'utf8')).trim(), preparedTree)
  assert.deepEqual(await readFile(join(restored, 'preparation.patch')), await readFile(join(evidence, 'preparation.patch')))
  const resetState = join(root, 'new-helper')
  const resetPort = await port()
  const resetDev = await startApp('dev', resetPort)
  async function resetHelper(...args) {
    return JSON.parse((await exec(process.execPath, [join(repo, 'local-helper.mjs'), resetState, ...args], { env })).stdout)
  }
  await resetHelper('bind', String(resetPort), app)
  const resetHandoff = await resetHelper('handoff', String(resetPort))
  assert.equal(resetHandoff.operations.length, 0)
  const resetPage = await openBrowser('resumption-baseline', false)
  await resetPage.goto('http://127.0.0.1:' + resetPort + '/editor')
  await resetPage.getByText('Choose a database', { exact: true }).waitFor()
  const resetSeed = await checkpoint(resetPage, 0)
  assert.equal(resetSeed.digest, ordinarySeed.digest)
  record('reset reproduced prepared tree, fresh journal and native data on fresh origin', {
    preparedTree, state: resetState, project: resetHandoff.project, data: resetSeed })
  await closeBrowser()
  await resetDev.close()
} catch (error) {
  record('first failed stage', { stage, error: error.stack, processes: owners.flatMap(owner => owner.log()) })
  if (context?.pages()[0]) await show(context.pages()[0], 'failure').catch(() => {})
  process.exitCode = 1
} finally {
  if (context) await closeBrowser().catch(error => record('browser cleanup failed', { error: error.message }))
  for (const owner of owners.reverse()) await owner.close().catch(error => record('process cleanup failed', { error: error.message }))
  const remainingPorts = (await Promise.all(ports.map(async p => await reachable(p) ? p : null))).filter(Boolean)
  const remainingBrowsers = (await Promise.all(browserPids.map(async pid => await alive(pid) ? pid : null))).filter(Boolean)
  await rm(root, { recursive: true, force: true })
  record('trial cleanup', { root, ports, browserPids, remainingPorts, remainingBrowsers })
  if (remainingPorts.length || remainingBrowsers.length) process.exitCode = 1
  await writeFile(join(evidence, 'events.ndjson'), records.join('\n') + '\n')
}
