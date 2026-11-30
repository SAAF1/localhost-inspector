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
import { applySourceWorkerPatch, createSourceWorkerExchange } from './source-worker-exchange.mjs'
import { VARIATION_ID, variationChoices } from '../../../scripts/flow/gui-variation-protocol.mjs'

const [appArgument, evidenceArgument, trial = 'primary'] = process.argv.slice(2)
if (!appArgument || !evidenceArgument || !['primary', 'switch-discard', 'shared-build', 'restart', 'source-worker', 'source-worker-replay'].includes(trial)) {
  throw Error('Usage: node tests/pilots/gui/tasker-variation.mjs TASKER_APP EVIDENCE [primary|switch-discard|shared-build|restart|source-worker|source-worker-replay]')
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
let exchangeSource
const externalSource = trial.startsWith('source-worker')
const publicReplay = trial === 'source-worker-replay'
let choices = alternatives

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
function observedTitle(node) {
  const style = getComputedStyle(node)
  return { presentation: { px: style.fontSize, spacing: style.letterSpacing, weight: style.fontWeight,
    transform: style.textTransform, color: style.color, lineHeight: style.lineHeight },
  id: node.dataset.guiVariant ?? null, set: node.dataset.guiVariation ?? null, text: node.innerText }
}
const appStyle = () => session.title.evaluate(observedTitle)
const status = () => session.panel.getByRole('status')
async function acknowledge(set, id, px) {
  await until(async () => await activeControl(session.page).inputValue() === id && (await appStyle()).id === id,
    'The selected label and rendered owner did not agree: ' + id)
  const observed = await appStyle()
  assert.equal(observed.set, set)
  if (px) assert.equal(observed.presentation.px, px)
  record('variant correspondence', { set, id, observed })
  return observed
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
if (trial === 'source-worker') exchangeSource = await createSourceWorkerExchange(app, evidence, record)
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
    backend: join(evidence, 'd1'), helperState: state, origin, ports: [...ports],
    mode: publicReplay ? 'source-worker public replay with re-ID' : externalSource ? 'exact source-worker rendezvous' : 'pre-authored public calibration' })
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
  assert.equal((await appStyle()).presentation.px, '28px')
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
  if (exchangeSource) choices = await exchangeSource(generation)
  else if (publicReplay) choices = await replayWorkerOutput(set)
  else await writePublicDemo(app, set, { broken: trial === 'shared-build' })
  await writeFile(join(evidence, 'temporary-switch.diff'), sourceDiff())
  if (trial !== 'shared-build') {
    await until(async () => (await appStyle()).id === 'original', 'Prepared marker did not reach the real Vite app')
    await session.page.locator('#gui-publish').waitFor()
  }
  if (trial === 'switch-discard') await fault(set, 'compact')
  await session.panel.getByLabel('Agent’s alternative IDs and names').fill(JSON.stringify(choices))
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
    await until(async () => (await appStyle()).presentation.px === '28px', 'Ordinary app did not recover after restoring the source')
    assert.equal(await readFile(source, 'utf8'), initial)
  } else {
    if (trial === 'switch-discard') {
      await status().filter({ hasText: 'did not render' }).waitFor()
      assert.equal(await activeControl(session.page).inputValue(), '')
      assert.ok(await session.panel.getByRole('button', { name: 'Keep this' }).isDisabled())
      await snapshot('initial-switch-refusal')
      await recover()
    }
    const initialRender = await acknowledge(set, choices[0].id, externalSource ? null : '23px')
    if (trial === 'switch-discard') await fault(set, 'emphasis')
    await session.panel.getByRole('button', { name: 'Next alternative' }).click()
    if (trial === 'switch-discard') {
      await status().filter({ hasText: 'previous alternative is still showing' }).waitFor()
      assert.equal(await activeControl(session.page).inputValue(), 'compact')
      await snapshot('later-switch-refusal')
      await recover()
    }
    const later = await acknowledge(set, choices[1].id, externalSource ? null : '34px')
    assert.notDeepEqual(later.presentation, initialRender.presentation, 'The two alternatives must look different')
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
  const [compact, emphasis] = choices
  const compactPixels = externalSource ? null : '23px'
  const emphasisPixels = externalSource ? null : '34px'
  await selectVariant('original')
  await acknowledge(set, 'original', '28px')
  await selectVariant(compact.id)
  await acknowledge(set, compact.id, compactPixels)
  const firstMonth = (await appStyle()).text
  await session.frame.getByRole('button', { name: 'Next', exact: true }).click()
  await until(async () => (await appStyle()).text !== firstMonth, 'Natural Next month interaction did not work')
  await acknowledge(set, compact.id, compactPixels)
  await session.frame.getByRole('button', { name: 'Previous', exact: true }).click()
  assert.equal((await appStyle()).text, firstMonth)
  const day = session.frame.locator('.calendar-day:not(.is-muted)').first()
  await day.click()
  const draft = session.frame.getByRole('textbox', { name: 'Title' })
  await draft.fill('A5 public disposable draft')
  await draft.evaluate(node => node.ownerDocument.defaultView.localStorage.setItem('a5-public-state-probe', 'shared'))
  await selectVariant(emphasis.id)
  await acknowledge(set, emphasis.id, emphasisPixels)
  assert.equal(await draft.inputValue(), 'A5 public disposable draft')
  const stored = await draft.evaluate(node => {
    const storage = node.ownerDocument.defaultView.localStorage
    const value = storage.getItem('a5-public-state-probe')
    storage.removeItem('a5-public-state-probe')
    return value
  })
  assert.equal(stored, 'shared')
  await session.frame.getByRole('button', { name: 'Add task', exact: true }).click()
  await session.frame.locator('.mini-task').getByText('A5 public disposable draft').waitFor()
  await selectVariant(compact.id)
  await acknowledge(set, compact.id, compactPixels)
  await session.frame.locator('.mini-task').getByText('A5 public disposable draft').waitFor()
  const backend = await fetch(origin + '/api/tasks').then(response => response.json())
  assert.ok(JSON.stringify(backend).includes('A5 public disposable draft'))
  assert.deepEqual(await session.frame.locator('.view-title, .calendar-monthbar__meta').evaluateAll(
    nodes => nodes.map(node => getComputedStyle(node).fontSize)), peers)
  record('live form draft, local storage, and real backend record shared across alternatives',
    { set, peers, localStorageProbe: stored, backend: digest(JSON.stringify(backend)) })
  await selectVariant(emphasis.id)
  await acknowledge(set, emphasis.id, emphasisPixels)
  await reopen()
  const retained = await acknowledge(set, emphasis.id, emphasisPixels)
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
  assert.equal(keepRequest.productContext.variant.id, emphasis.id)
  if (!exchangeSource) await writeFile(join(evidence, 'keep-request.json'), JSON.stringify(keepRequest, null, 2))
  record('ordinary Keep request captured', { set, request: keepRequest })
  await session.panel.getByRole('button', { name: 'Check source cleanup' }).click()
  await status().filter({ hasText: 'still has temporary code' }).waitFor()
  if (publicReplay) {
    const directory = resolve(process.env.A5_PUBLIC_WORKER_OUTPUT)
    const receipt = JSON.parse(await readFile(join(directory,'keep-receipt.json'),'utf8'))
    const originalPatch = await readFile(join(directory,'keep.diff'),'utf8')
    assert.equal(digest(originalPatch),receipt.patchSha256)
    const currentSource = await readFile(source,'utf8')
    assert.equal(digest(currentSource.replaceAll(set,receipt.previousSet)),receipt.previousSourceSha256)
    const translatedPatch = originalPatch.replaceAll(receipt.previousSet,set)
    applySourceWorkerPatch(app,translatedPatch)
    assert.equal(digest(await readFile(source)),receipt.acceptedSourceSha256)
    record('applied exact separate clean Keep worker with public set-ID translation', {set,receipt,acceptedSourceSha256:receipt.acceptedSourceSha256})
  } else if (exchangeSource) await exchangeSource(keepRequest)
  else {
    await writeFile(source, initial)
    await writePublicDemo(app, set, { keep: emphasis.id })
  }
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
  const viewport = await session.title.evaluate(node => {
    const window = node.ownerDocument.defaultView
    return { width: window.innerWidth, height: window.innerHeight }
  })
  const page = await ordinary.newPage({ viewport })
  await page.goto(ordinaryOrigin + '/#/calendar')
  const title = page.locator('.calendar-monthbar__title')
  assert.deepEqual((await title.evaluate(observedTitle)).presentation, retained.presentation)
  assert.equal(await page.locator('[data-gui-variant], [data-gui-variation], #localhost-inspector').count(), 0)
  assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('gui:variation:'))), false)
  const before = await title.innerText()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  assert.notEqual(await title.innerText(), before)
  assert.deepEqual((await title.evaluate(observedTitle)).presentation, retained.presentation)
  assert.deepEqual(await page.locator('.view-title, .calendar-monthbar__meta').evaluateAll(
    nodes => nodes.map(node => getComputedStyle(node).fontSize)), peers)
  await page.screenshot({ path: join(evidence, 'source-only.png'), animations: 'disabled' })
  record('fresh ordinary built Tasker source retained the selected design, peer sizes, and real month interaction', { set, buildDigest,
    accepted: digest(accepted), owner: sourceFile, ordinaryOrigin, viewport })
}

async function replayWorkerOutput(set) {
  const directory = resolve(process.env.A5_PUBLIC_WORKER_OUTPUT ?? '')
  const [rawResponse, patch] = await Promise.all([readFile(join(directory, 'generation.json'), 'utf8'),
    readFile(join(directory, 'generation.diff'), 'utf8')])
  const receipt = JSON.parse(rawResponse)
  if (!VARIATION_ID.test(receipt.set) || !patch.includes(receipt.set) || digest(patch) !== receipt.patchSha256) {
    throw Error('The public generation patch does not match its source-worker receipt.')
  }
  const translated = patch.replaceAll(receipt.set, set)
  await writeFile(join(evidence, 'original-source-worker-generation.json'), rawResponse)
  await writeFile(join(evidence, 'original-source-worker-generation.diff'), patch)
  await writeFile(join(evidence, 'translated-source-worker-generation.diff'), translated)
  const file = applySourceWorkerPatch(app, translated)
  record('public worker source re-ID only', { file, originalSet: receipt.set, newSet: set,
    originalPatch: digest(patch), translatedPatch: digest(translated) })
  return variationChoices(receipt.variants).slice(1)
}
