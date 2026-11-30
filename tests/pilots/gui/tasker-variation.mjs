import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { openInspector } from './tasker-browser.mjs'
import { alternatives, sourceFile, writePublicDemo } from './tasker-demo.mjs'

const [appArgument, evidenceArgument, trial = 'primary'] = process.argv.slice(2)
if (!appArgument || !evidenceArgument || !['primary', 'switch-discard', 'shared-build', 'restart'].includes(trial)) {
  throw Error('Usage: node tests/pilots/gui/tasker-variation.mjs TASKER_APP EVIDENCE [primary|switch-discard|shared-build|restart]')
}
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const app = resolve(appArgument)
const evidence = resolve(evidenceArgument)
const state = join(evidence, 'helper')
const map = join(evidence, 'map')
const logs = join(evidence, 'output')
const source = join(app, sourceFile)
const requestText = 'Show two ways to style this viewing-month title. Try one compact treatment and one with more emphasis. Keep the calendar navigation, filters, and task behavior the same.'
const services = new Set()
const ports = new Set([8788])
const events = []
const originOf = port => 'http://127.0.0.1:' + port
const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const sourceDiff = () => git(app, 'diff', '--no-ext-diff', '--', '.')
const listen = port => fetch(originOf(port), { signal: AbortSignal.timeout(900) }).then(() => true, () => false)
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', TZ: 'UTC' }
let session, ordinary

function record(event, details = {}) {
  const item = { trial, event, time: new Date().toISOString(), monotonicMs: performance.now(), ...details }
  events.push(item)
  console.log(JSON.stringify(item))
}
function start(label, command, args, cwd, additions = {}) {
  const child = spawn(command, args, { cwd, env: { ...env, ...additions }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const service = { child, label, output: '', exit: once(child, 'close').then(([code, signal]) => ({ code, signal })) }
  services.add(service)
  const append = chunk => { service.output += String(chunk) }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  record('process started', { label, pid: child.pid, cwd, command, args, stop: 'kill -TERM -- -' + child.pid })
  return service
}
async function stop(service) {
  if (!services.delete(service)) return
  const signal = name => {
    try { process.kill(-service.child.pid, name) }
    catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  signal('SIGTERM')
  let result = await Promise.race([service.exit, delay(4000, null, { ref: false })])
  if (!result) { signal('SIGKILL'); result = await service.exit }
  await writeFile(join(logs, service.label + '.log'), service.output)
  record('process exited', { label: service.label, ...result })
}
async function until(check, label, deadline = 15000) {
  const end = performance.now() + deadline
  while (performance.now() < end) {
    try { if (await check()) return }
    catch (error) {
      if (!/Execution context was destroyed|Frame was detached/.test(String(error))) throw error
    }
    await delay(70)
  }
  throw Error(label)
}
async function reserve() {
  const server = createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  ports.add(port)
  return port
}
const snapshot = name => session.page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
const activeControl = page => page.getByLabel('Rendered alternative')
const appStyle = () => session.title.evaluate(node => ({ px: getComputedStyle(node).fontSize,
  spacing: getComputedStyle(node).letterSpacing, id: node.dataset.guiVariant ?? null, set: node.dataset.guiVariation ?? null,
  text: node.innerText }))
const status = () => session.panel.getByRole('status')
async function acknowledge(set, id, px) {
  await until(async () => await activeControl(session.page).inputValue() === id && (await appStyle()).id === id,
    'The selected label and rendered owner did not agree: ' + id)
  const observed = await appStyle()
  assert.deepEqual([observed.set, observed.px], [set, px])
  record('variant correspondence', { set, id, observed })
}
async function selectVariant(id) { await activeControl(session.page).selectOption(id) }
async function fault(set, id) {
  await session.title.evaluate((node, { injectedSet, variant }) => {
    const win = node.ownerDocument.defaultView
    const storage = win.Storage.prototype
    const get = storage.getItem
    const key = 'gui:variation:' + injectedSet
    const retained = node.dataset.guiVariant
    const seenEvents = []
    let receipt
    const onEvent = event => {
      if (event.detail?.set === injectedSet) seenEvents.push(event.detail.variant)
    }
    win.addEventListener('gui:variation', onEvent, true)
    storage.getItem = function (name) {
      const stored = get.call(this, name)
      if (this !== win.localStorage || name !== key || stored !== variant) return stored
      receipt = { requested: variant, stored, returnedToApp: retained, seenEvents }
      return retained
    }
    win.a5RemoveFault = () => {
      storage.getItem = get
      win.removeEventListener('gui:variation', onEvent, true)
      delete win.a5RemoveFault
      return receipt
    }
  }, { injectedSet: set, variant: id })
}
async function recover() {
  const receipt = await session.title.evaluate(node => node.ownerDocument.defaultView.a5RemoveFault())
  assert.ok(receipt?.seenEvents.includes(receipt.requested))
  assert.equal(receipt.stored, receipt.requested)
  assert.notEqual(receipt.stored, receipt.returnedToApp)
  record('app read the previous selection after the real write and dispatch', { faultTarget: 'Tasker app read of the changed localStorage selection', pathReached: true,
    faultConfirmed: true, receipt, current: await appStyle(), label: await activeControl(session.page).inputValue() })
  await session.panel.getByRole('button', { name: 'Retry switch' }).click()
}
async function reopen() {
  await session.page.reload()
  await session.page.locator('body[data-workspace-ready]').waitFor({ state: 'attached' })
  await session.openPanel()
}

await mkdir(logs, { recursive: true })
await mkdir(map, { recursive: true })
const appPort = await reserve(), helperPort = await reserve(), apiInspectorPort = await reserve()
const origin = originOf(appPort)
const initial = await readFile(source, 'utf8')
const cli = (...args) => execFileSync(process.execPath, [join(repo, 'local-helper.mjs'), state, ...args], {
  cwd: repo, env: { ...env, INSPECTOR_HELPER_PORT: String(helperPort) }, encoding: 'utf8',
})
async function startWorkspace() {
  const process = start('workspace' + services.size, processExec, ['run', 'preview:project', '--', app, String(appPort), map], repo,
    { INSPECTOR_GUI_VARIATIONS: '1', INSPECTOR_VITE_CACHE: join(evidence, 'vite-cache') })
  await until(() => listen(appPort), 'Inspector workspace did not start')
  return process
}
const processExec = 'npm'
try {
  assert.equal(git(app, 'rev-parse', 'HEAD').trim(), 'bd697c0cc8e6091868400219076d6ff317c9ae40')
  assert.equal(git(app, 'rev-parse', 'HEAD^{tree}').trim(), '70a728aaecd2f4c57e9bbf9f218441a588317bfe')
  assert.equal(git(app, 'status', '--porcelain'), '')
  assert.equal(await listen(8788), false, 'Tasker historical Vite API port is occupied')
  record('frozen setup', { candidate: git(repo, 'rev-parse', 'HEAD').trim(), tree: git(repo, 'rev-parse', 'HEAD^{tree}').trim(),
    tasker: git(app, 'rev-parse', 'HEAD').trim(), initialOwner: digest(initial), lock: digest(await readFile(join(app, 'package-lock.json'))),
    backend: join(evidence, 'd1'), helperState: state, origin, ports: [...ports], mode: 'pre-authored public calibration' })
  const backend = join(evidence, 'd1')
  execFileSync(join(app, 'node_modules/.bin/wrangler'), ['d1','execute','tasker-db','--local','--file=./schema.sql','--persist-to',backend],
    { cwd: app, env, stdio: 'pipe' })
  start('tasker-api', 'npm', ['run', 'dev:api', '--', '--inspector-port', String(apiInspectorPort), '--persist-to', backend], app)
  await until(async () => fetch(originOf(8788) + '/api/sections', { signal: AbortSignal.timeout(2500) }).then(r => r.ok, () => false),
    'Tasker backend did not start', 40000)
  const frames = [{ id: 'frame-1', route: '/#/calendar', label: 'Calendar', steps: [], checkpoint: [] }]
  await writeFile(join(map, 'map.json'), JSON.stringify({ origin, frames, connections: [], viewport: { width: 1440, height: 900 } }))
  const workspace = await startWorkspace()
  record('verified app process cwd', { output: cli('bind', String(appPort), app).trim() })
  const helper = start('helper', process.execPath, [join(repo, 'local-helper.mjs'), state, 'serve'], repo,
    { INSPECTOR_HELPER_PORT: String(helperPort) })
  await until(() => helper.output.includes('helper listening'), 'Local Inspector helper did not start')
  session = await openInspector(repo, evidence, origin, helperPort, state, 'main')
  record('installed Inspector attached', { browser: session.chrome, url: session.page.url(), profile: join(evidence, 'profiles/main') })
  assert.equal((await appStyle()).px, '28px')
  const peers = await session.frame.locator('.view-title, .calendar-monthbar__meta').evaluateAll(
    nodes => nodes.map(node => getComputedStyle(node).fontSize))
  await session.title.click({ modifiers: ['Meta'] })
  await session.openPanel()
  await session.panel.getByText(/Selected /).waitFor()
  await session.panel.getByLabel('What would you like to explore?').fill(requestText)
  await session.panel.getByRole('button', { name: 'Create source request' }).click()
  const requestBox = session.panel.getByLabel('Source agent request')
  await requestBox.waitFor()
  const generation = JSON.parse(await requestBox.inputValue())
  const { set } = generation.productContext
  assert.equal(generation.userRequest, requestText)
  assert.equal(generation.productContext.selection.classes, 'calendar-monthbar__title')
  await writeFile(join(evidence, 'generation-request.json'), JSON.stringify(generation, null, 2))
  record('ordinary source request captured', { set, request: generation })
  // This is a controlled public app fixture, independent from any measured agent invocation.
  await writePublicDemo(app, set, { broken: trial === 'shared-build' })
  await writeFile(join(evidence, 'temporary-switch.diff'), sourceDiff())
  if (trial !== 'shared-build') {
    await until(async () => (await appStyle()).id === 'original', 'Prepared marker did not reach the real Vite app')
    await session.page.locator('#gui-publish').waitFor()
  }
  if (trial === 'switch-discard') await fault(set, 'compact')
  await session.panel.getByLabel('Agent’s alternative IDs and names').fill(JSON.stringify(alternatives))
  await session.panel.getByRole('button', { name: 'Show alternatives' }).click()
  if (trial === 'shared-build') {
    await status().filter({ hasText: 'did not render' }).waitFor()
    assert.equal(await activeControl(session.page).inputValue(), '')
    assert.ok(await session.panel.getByRole('button', { name: 'Keep this' }).isDisabled())
    await snapshot('shared-build-blocked')
    assert.match(workspace.output, /Transform failed with 1 error/)
    record('common build failure withheld an affirmative label', { owner: sourceFile, faultConfirmed: true, pathReached: true })
    await session.panel.getByRole('button', { name: 'Discard alternatives…' }).click()
    await session.page.getByRole('dialog').getByRole('button', { name: 'Discard alternatives', exact: true }).click()
    await status().filter({ hasText: 'original source file was restored' }).waitFor()
    await until(async () => (await appStyle()).px === '28px', 'Ordinary app did not recover after restoring the source')
    assert.equal(await readFile(source, 'utf8'), initial)
  } else {
    if (trial === 'switch-discard') {
      await status().filter({ hasText: 'did not render' }).waitFor()
      assert.equal(await activeControl(session.page).inputValue(), '')
      assert.ok(await session.panel.getByRole('button', { name: 'Keep this' }).isDisabled())
      await snapshot('initial-switch-refusal')
      await recover()
    }
    await acknowledge(set, 'compact', '23px')
    if (trial === 'switch-discard') await fault(set, 'emphasis')
    await session.panel.getByRole('button', { name: 'Next alternative' }).click()
    if (trial === 'switch-discard') {
      await status().filter({ hasText: 'previous alternative is still showing' }).waitFor()
      assert.equal(await activeControl(session.page).inputValue(), 'compact')
      await snapshot('later-switch-refusal')
      await recover()
    }
    await acknowledge(set, 'emphasis', '34px')
    await snapshot('emphasis')
    if (trial === 'restart') {
      await stop(workspace)
      await until(async () => !(await listen(appPort)), 'Original workspace port did not close')
      await startWorkspace()
      await reopen()
      assert.equal(await activeControl(session.page).isVisible(), false)
      await until(async () => (await appStyle()).id === 'emphasis', 'Stored application choice did not survive')
      assert.ok(sourceDiff().includes(set))
      record('workspace restart loses the set control while source and stored render survive', { set, observed: await appStyle() })
    } else if (trial === 'switch-discard') {
      const peer = join(app, 'src/views/TodayView.tsx')
      const priorPeer = await readFile(peer, 'utf8')
      const laterPeer = priorPeer + '\n// Unrelated public handoff sentinel.\n'
      const prepared = await readFile(source, 'utf8')
      await writeFile(peer, laterPeer)
      await session.panel.getByRole('button', { name: 'Discard alternatives…' }).click()
      await session.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
      assert.equal(await readFile(source, 'utf8'), prepared)
      await snapshot('discard-cancel')
      await writeFile(source, prepared + '\n// Later conflicting source edit.\n')
      await session.panel.getByRole('button', { name: 'Discard alternatives…' }).click()
      await session.page.getByRole('dialog').getByRole('button', { name: 'Discard alternatives', exact: true }).click()
      const conflict = session.page.getByRole('dialog', { name: 'Discard conflict' })
      await conflict.getByText(/changed after registration/).waitFor()
      assert.match(await readFile(source, 'utf8'), /Later conflicting source edit/)
      assert.equal(await readFile(peer, 'utf8'), laterPeer)
      await snapshot('discard-conflict')
      await conflict.getByRole('button', { name: 'Cancel' }).click()
      assert.match(await readFile(source, 'utf8'), /Later conflicting source edit/)
      await writeFile(source, prepared)
      await session.panel.getByRole('button', { name: 'Discard alternatives…' }).click()
      await session.page.getByRole('dialog').getByRole('button', { name: 'Discard alternatives', exact: true }).click()
      await status().filter({ hasText: 'original source file was restored' }).waitFor()
      assert.equal(await readFile(source, 'utf8'), initial)
      assert.equal(await readFile(peer, 'utf8'), laterPeer)
      await writeFile(join(evidence, 'after-discard.diff'), sourceDiff())
      record('bounded discard preserved disjoint work, canceled before writing, and refused a same-file conflict', { owner: sourceFile, set })
    } else {
      await runPrimary(set, peers)
    }
  }
} catch (error) {
  record('incomplete', { error: error.stack })
  if (session) await snapshot('earliest-observed-failure').catch(() => {})
  process.exitCode = 1
} finally {
  await ordinary?.close()
  await session?.context.close()
  for (const process of [...services].reverse()) await stop(process)
  await until(async () => (await Promise.all([...ports].map(listen))).every(up => !up), 'Owned service remains listening')
  record('owned ports closed', { ports: [...ports] })
  await writeFile(join(evidence, 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n')
}

async function runPrimary(set, peers) {
  await selectVariant('original')
  await acknowledge(set, 'original', '28px')
  await selectVariant('compact')
  await acknowledge(set, 'compact', '23px')
  const firstMonth = (await appStyle()).text
  await session.frame.getByRole('button', { name: 'Next', exact: true }).click()
  await until(async () => (await appStyle()).text !== firstMonth, 'Natural Next month interaction did not work')
  await acknowledge(set, 'compact', '23px')
  await session.frame.getByRole('button', { name: 'Previous', exact: true }).click()
  assert.equal((await appStyle()).text, firstMonth)
  const day = session.frame.locator('.calendar-day:not(.is-muted)').first()
  await day.click()
  const draft = session.frame.getByRole('textbox', { name: 'Title' })
  await draft.fill('A5 public disposable draft')
  await selectVariant('emphasis')
  await acknowledge(set, 'emphasis', '34px')
  assert.equal(await draft.inputValue(), 'A5 public disposable draft')
  await session.frame.getByRole('button', { name: 'Add task', exact: true }).click()
  await session.frame.locator('.mini-task').getByText('A5 public disposable draft').waitFor()
  await selectVariant('compact')
  await acknowledge(set, 'compact', '23px')
  await session.frame.locator('.mini-task').getByText('A5 public disposable draft').waitFor()
  const backend = await fetch(origin + '/api/tasks').then(response => response.json())
  assert.ok(JSON.stringify(backend).includes('A5 public disposable draft'))
  assert.deepEqual(await session.frame.locator('.view-title, .calendar-monthbar__meta').evaluateAll(
    nodes => nodes.map(node => getComputedStyle(node).fontSize)), peers)
  record('live form draft and real backend record shared across alternatives', { set, peers, backend: digest(JSON.stringify(backend)) })
  await selectVariant('emphasis')
  await acknowledge(set, 'emphasis', '34px')
  await reopen()
  await acknowledge(set, 'emphasis', '34px')
  const fresh = await openInspector(repo, evidence, origin, helperPort, state, 'new-profile')
  try {
    await fresh.openPanel()
    await until(async () => await activeControl(fresh.page).inputValue() === 'original', 'New profile did not start with original')
    assert.equal(await fresh.title.getAttribute('data-gui-variant'), 'original')
    record('new browser profile sees the server set but uses original', { set })
  } finally { await fresh.context.close() }
  await session.panel.getByRole('button', { name: 'Keep this' }).click()
  const handoff = session.panel.getByLabel('Source agent request')
  await handoff.waitFor()
  const keepRequest = JSON.parse(await handoff.inputValue())
  assert.equal(keepRequest.productContext.variant.id, 'emphasis')
  await writeFile(join(evidence, 'keep-request.json'), JSON.stringify(keepRequest, null, 2))
  record('ordinary Keep request captured', { set, request: keepRequest })
  await session.panel.getByRole('button', { name: 'Check source cleanup' }).click()
  await status().filter({ hasText: 'still has temporary code' }).waitFor()
  // The public calibration simulates an agent response with a pre-authored source edit.
  await writeFile(source, initial)
  await writePublicDemo(app, set, { keep: keepRequest.productContext.variant.id })
  await session.panel.getByRole('button', { name: 'Check source cleanup' }).click()
  await status().filter({ hasText: 'Verify the ordinary app' }).waitFor()
  const accepted = sourceDiff()
  assert.doesNotMatch(accepted, /gui:variation|data-gui-/)
  await writeFile(join(evidence, 'accepted.diff'), accepted)
  const build = execFileSync('npm', ['run', 'build'], { cwd: app, env, encoding: 'utf8', stdio: 'pipe' })
  await writeFile(join(logs, 'tasker-ordinary-build.log'), build)
  const buildDigest = digest(await readFile(join(app, 'dist/index.html')))
  const port = await reserve()
  const ordinaryOrigin = originOf(port)
  start('ordinary-source-preview', 'npm', ['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], app)
  await until(() => listen(port), 'Fresh ordinary build did not start')
  ordinary = await chromium.launch({ headless: true })
  const page = await ordinary.newPage()
  await page.goto(ordinaryOrigin + '/#/calendar')
  const title = page.locator('.calendar-monthbar__title')
  assert.equal(await title.evaluate(node => getComputedStyle(node).fontSize), '34px')
  assert.equal(await page.locator('[data-gui-variant], [data-gui-variation], #localhost-inspector').count(), 0)
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('gui:variation:'))), false)
  const before = await title.innerText()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  assert.notEqual(await title.innerText(), before)
  assert.equal(await title.evaluate(node => getComputedStyle(node).fontSize), '34px')
  assert.deepEqual(await page.locator('.view-title, .calendar-monthbar__meta').evaluateAll(
    nodes => nodes.map(node => getComputedStyle(node).fontSize)), peers)
  await page.screenshot({ path: join(evidence, 'source-only.png'), animations: 'disabled' })
  record('fresh ordinary built Tasker source retained the selected design, peer sizes, and real month interaction', { set, buildDigest,
    accepted: digest(accepted), owner: sourceFile, ordinaryOrigin })
}
