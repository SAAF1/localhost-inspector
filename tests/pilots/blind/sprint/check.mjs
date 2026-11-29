import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile as callbackExec } from 'node:child_process'
import { cp, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { attachButtonBridge, bridgeEnv, buttonKey, buttonSource } from './attach-button-bridge.mjs'
import { setupButtonView, verifyButtonSize } from './check-button.mjs'
import { createFixture, dailyView, dailyTitle, goalTitles, planTitle, readFixture, rowFor, ordinaryArchive, snap, waitDashboard } from './fixture.mjs'

const { INSPECTOR_CHECKOUT: inspector, PILOT_EVIDENCE_DIR: out, SPRINT_NPM_CLI: npm, SPRINT_SUBJECT_ROOT: root,
  SPRINT_SUBJECT_ORDINARY: ordinary, SPRINT_SUBJECT_SHA: subject, SPRINT_LOCK_SHA: subjectLock } = process.env
const importInspector = name => import(pathToFileURL(join(inspector, name)).href)
const { availablePort, launchOrdinary, openInstalled, processOwner, waitFor } = await importInspector('tests/pilots/durable/native-queue-host.mjs')
const { installedControls } = await importInspector('tests/pilots/durable/installed-controls.mjs')
const { candidateHandoff, helperResult } = await importInspector('scripts/proposal-journal.mjs')
const execFile = promisify(callbackExec)
const sha = source => createHash('sha256').update(source).digest('hex')
const monotonicStart = performance.now()
const report = {
  utc: new Date().toISOString(), subject, subjectLock, boundary: 'src', sourceRoot: '.',
  inspector: (await execFile('git', ['-C', inspector, 'rev-parse', 'HEAD'])).stdout.trim(),
  tree: process.env.SPRINT_INSPECTOR_TREE,
  node: process.version,
  events: [],
}
const record = (stage, details = {}) => {
  const entry = { stage, utc: new Date().toISOString(), elapsedMs: Math.round(performance.now() - monotonicStart), ...details }
  report.events.push(entry)
  console.log(JSON.stringify(entry))
}
const write = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n')
const document = (dir, name) => readFile(join(dir, name), 'utf8').then(JSON.parse)
const shortError = error => error.message.split('\n').slice(0, 3).join(' ')
const capture = join(out, 'mapper')
await mkdir(capture)
let baseline
let buttonBaseline
let fixture
let capturePath
let phase = 'ordinary environment'
let result = 'pass'

async function closedPorts(ports) {
  const open = []
  await Promise.all(ports.map(async port => {
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1800) })
      open.push(port)
    } catch { /* connection was closed */ }
  }))
  assert.deepEqual(open, [], 'All owned listening ports closed')
  return []
}

async function ordinaryPreflight() {
  const owner = processOwner()
  const port = await availablePort()
  const origin = 'http://127.0.0.1:' + port
  const service = owner.start('ordinary npm dev', [npm, 'run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: ordinary })
  record('ordinary launched', { port, pid: service.child.pid, command: 'npm run dev -- --host 127.0.0.1 --port ' + port + ' --strictPort' })
  const evidence = join(out, 'ordinary')
  await mkdir(evidence)
  try {
    await waitFor(() => fetch(origin).then(response => response.ok, () => false), 'Ordinary frontend did not start', 25000)
    phase = 'ordinary real fixture'
    await launchOrdinary(origin, async page => {
      await page.setViewportSize({ width: 1560, height: 1000 })
      await waitDashboard(page)
      await snap(page, join(evidence, '01-dashboard.png'))
      fixture = await createFixture(page, async setup => {
        buttonBaseline = await setupButtonView(setup)
        await snap(page, join(evidence, '01-setup.png'))
      })
      baseline = await dailyView(page)
      assert.equal(await page.locator('#localhost-inspector,[data-li-prepared-instance],[data-li-contract]').count(), 0)
      await snap(page, join(evidence, '02-daily.png'))
      await ordinaryArchive(page)
      await snap(page, join(evidence, '03-history-details.png'))
    })
    await write(join(evidence, 'baseline.json'), baseline)
    record('ordinary rendered fixture, daily save and archive verified', { route: '/daily', baseline, fixtureHash: sha(JSON.stringify(fixture)) })
    phase = 'frozen mapper'
    try {
      const process = await execFile(globalThis.process.execPath, [join(inspector, 'scripts/flow/map.mjs'), ordinary, origin + '/', capture], { cwd: inspector, timeout: 100000 })
      await writeFile(join(out, 'mapper.log'), process.stdout + process.stderr)
      const map = await document(capture, 'map.json')
      capturePath = capture
      record('mapped ordinary routes', { frames: map.frames.map(frame => ({ route: frame.route, label: frame.label })), gaps: map.gaps,
        requiredDailyBaseFrame: map.frames.some(frame => frame.route === '/daily' && frame.steps.length === 0),
        activeGoalStateMapped: false })
    } catch (error) {
      await writeFile(join(out, 'mapper.log'), String(error.stdout ?? '') + String(error.stderr ?? '') + '\n' + shortError(error))
      record('mapper did not complete; Studio direct-entry fallback', { error: shortError(error) })
    }
  } finally {
    await owner.close()
    await write(join(evidence, 'process-log.json'), owner.log())
    record('ordinary cleanup', { ports: [port], openAfterStop: await closedPorts([port]) })
  }
}

function entryFor(origin, route) {
  const url = new URL('/__inspector-flow/', origin)
  url.searchParams.set('page', route)
  url.searchParams.set('editor', 'extension')
  return url.href
}

async function seedVersion(session) {
  const page = await session.context.newPage()
  try {
    await page.goto(session.version.origin)
    await waitDashboard(page)
    assert.equal((await readFixture(page)).currentSprint, null)
    await page.evaluate(input => {
      for (const [key, value] of Object.entries(input)) if (value !== null) localStorage.setItem(key, value)
    }, fixture)
  } finally { await page.close() }
  await session.page.reload()
}

async function fontSize(loc) {
  return loc.evaluate(node => getComputedStyle(node).fontSize)
}

async function selectedTextCheck({ arm, page, worker, dir, version }) {
  const frame = page.frameLocator('#app-preview')
  const heading = dailyTitle(frame)
  const sibling = planTitle(frame)
  const { panel } = installedControls(page, worker)
  phase = arm + ' selected text control'
  await heading.click({ modifiers: ['Meta'] })
  await panel('#design-tab')
  await snap(page, join(dir, '02-selected.png'))
  const before = await fontSize(heading)
  const unaffected = await fontSize(sibling)
  const size = Number.parseFloat(before) + 4
  const request = String(size) + 'px'
  const journal = () => candidateHandoff(version.directory).operations
  assert.equal(journal().length, 0)
  async function setSize() {
    await panel('#control-font-size')
    await page.keyboard.press('Control+a')
    await page.keyboard.type(String(size))
    await page.keyboard.press('Enter')
  }
  try {
    await setSize()
    await panel('#status', 'Shared source is unavailable', false)
    assert.equal(await fontSize(heading), before)
    assert.equal(journal().length, 0)
    record(arm + ' shared text blocked with clean journal', { before })
    await snap(page, join(dir, '03-shared-refused.png'))
  } catch (error) {
    // Preserve an unexpected working path independently from selected fallback.
    record(arm + ' primary shared text control differed', { status: shortError(error), current: await fontSize(heading), operations: journal().length })
    if (journal().length !== 0) throw error
  }
  await panel('#authored-edit-scope', '', 'keyboard')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  const scope = await panel('#prepared-scope', 'Selected occurrence preview', false)
  await setSize()
  await waitFor(async () => (await fontSize(heading)) === request, 'Selected text size did not apply', 12000)
  const handoff = await waitFor(() => journal().find(operation => operation.changes.some(change => change.property === 'font-size' && change.requested === request)), 'Selected text edit was not journaled', 10000)
  assert.equal(await fontSize(sibling), unaffected)
  assert.deepEqual(await readFixture(frame), fixture)
  await snap(page, join(dir, '04-saved.png'))
  record(arm + ' selected occurrence saved', { scope, before, requested: request, protectedPlanHeading: unaffected,
    journalScope: handoff.scope, change: handoff.changes.map(({ property, before, requested, observed }) => ({ property, before, requested, observed })) })
  phase = arm + ' preview return and Undo'
  await page.goto(entryFor(version.origin, '/'))
  await waitDashboard(frame)
  await snap(page, join(dir, '05-away.png'))
  await page.goto(entryFor(version.origin, '/daily'))
  await heading.waitFor()
  await waitFor(async () => (await fontSize(heading)) === request, 'Saved presentation did not return', 12000)
  assert.equal(await fontSize(sibling), unaffected)
  assert.deepEqual(await readFixture(frame), fixture)
  await snap(page, join(dir, '06-returned.png'))
  record(arm + ' selected occurrence returned', { fontSize: request, storageUnchanged: true, protectedPlanHeading: unaffected })
  await panel('#edits-tab')
  await panel('#undo')
  await waitFor(async () => (await fontSize(heading)) === before && journal().length === 0, 'Undo did not restore the style and journal', 12000)
  assert.deepEqual(await dailyView(frame), baseline)
  assert.deepEqual(await readFixture(frame), fixture)
  await snap(page, join(dir, '07-undone.png'))
  record(arm + ' preview returned and Undo restored ordinary baseline', { storageUnchanged: true, journal: 0 })
}

async function selectedGoalCheck({ arm, page, worker, dir, version }) {
  phase = arm + ' selected goal control'
  const frame = page.frameLocator('#app-preview')
  const goal = rowFor(frame, goalTitles[0])
  const peer = rowFor(frame, goalTitles[1])
  const { panel } = installedControls(page, worker)
  const radius = loc => loc.evaluate(node => getComputedStyle(node).borderRadius)
  const before = await radius(goal)
  const unaffected = await radius(peer)
  const amount = Number.parseFloat(before) + 4
  const request = amount + 'px'
  const operations = () => candidateHandoff(version.directory).operations
  assert.equal(operations().length, 0)
  await panel('#design-tab')
  await goal.click({ modifiers: ['Meta'], position: { x: 6, y: 6 } })
  await panel('#authored-edit-scope', '', 'keyboard')
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  const scope = await panel('#prepared-scope', '', false)
  await snap(page, join(dir, '08-goal-selected.png'))
  let op
  try {
    await panel('#control-border-radius')
    await page.keyboard.press('Control+a')
    await page.keyboard.type(String(amount))
    await page.keyboard.press('Enter')
    await waitFor(async () => (await radius(goal)) === request, 'Selected goal radius did not apply', 4500)
    op = await waitFor(() => operations().find(operation => operation.changes.some(change =>
      change.property === 'border-radius' && change.requested === request)), 'Selected goal radius was not journaled', 4500)
  } catch (error) {
    const feedback = await panel('#status', '', false).catch(() => '')
    assert.equal(await radius(goal), before)
    assert.equal(await radius(peer), unaffected)
    assert.equal(operations().length, 0)
    assert.deepEqual(await readFixture(frame), fixture)
    record(arm + ' selected goal operation refused', { scope, feedback, error: shortError(error), before, protectedGoal: unaffected })
    await snap(page, join(dir, '09-goal-refused.png'))
    return
  }
  assert.equal(await radius(peer), unaffected)
  assert.deepEqual(await readFixture(frame), fixture)
  const change = op.changes.find(change => change.property === 'border-radius')
  const recordProof = op.previewScope?.record ?? change.recordScope
  record(arm + ' selected goal occurrence saved', { scope, journalScope: op.scope, before, request, protectedGoal: unaffected,
    approvedRecordHandoff: Boolean(recordProof), recordKind: recordProof?.kind })
  await snap(page, join(dir, '09-goal-saved.png'))
  await panel('#edits-tab')
  await panel('#undo')
  await waitFor(async () => (await radius(goal)) === before && operations().length === 0, 'Goal Undo did not restore the style and journal', 10000)
  assert.deepEqual(await dailyView(frame), baseline)
  assert.deepEqual(await readFixture(frame), fixture)
  await snap(page, join(dir, '10-goal-undone.png'))
  record(arm + ' selected goal Undo restored ordinary baseline', { storageUnchanged: true, journal: 0 })
}

async function runArm(arm, mapping, adapter, bridge) {
  const owner = processOwner()
  const dir = join(out, arm)
  const studioDir = join(root, 'studio-' + arm)
  await mkdir(dir)
  let app = ordinary
  if (adapter || bridge) {
    app = join(root, 'candidate-' + arm)
    await cp(ordinary, app, { recursive: true, filter: path => !path.includes('/node_modules') })
    await symlink(await realpath(join(ordinary, 'node_modules')), join(app, 'node_modules'), 'dir')
    if (adapter) await cp(adapter, join(app, 'src/inspector-goal-identity.mjs'))
    if (bridge) await attachButtonBridge(app, bridge)
  }
  const env = { ...process.env, INSPECTOR_AUTHORED_USE: '1', INSPECTOR_SOURCE_BOUNDARY: 'src' }
  delete env.INSPECTOR_SHARED_BINDING_MAP
  if (mapping) env.INSPECTOR_SHARED_BINDING_MAP = mapping
  delete env[bridgeEnv]
  if (bridge) env[bridgeEnv] = '1'
  const args = [join(inspector, 'scripts/preview-studio.mjs'), studioDir, app, ...(capturePath ? [capturePath] : [])]
  const service = owner.start(arm + ' Studio', args, { cwd: inspector, env })
  let ports = []
  let session
  try {
    phase = arm + ' Studio preparation'
    await waitFor(() => service.output.includes('Studio ready') || service.child.exitCode !== null, 'Studio startup timed out', 50000)
    assert.ok(service.output.includes('Studio ready'), service.output)
    const config = await document(studioDir, 'studio.json')
    ports = [config.helperPort, ...config.versions.map(({ port }) => port)]
    const version = config.versions.find(item => item.id === 'a')
    const inventoryFile = join(version.directory, 'prepared.json')
    const inventoryBytes = await readFile(inventoryFile)
    const inventory = JSON.parse(inventoryBytes)
    await cp(inventoryFile, join(dir, 'prepared.json'))
    record(arm + ' Studio ready', { pid: service.child.pid, ports, inventoryHash: sha(inventoryBytes),
      bindingHash: mapping && sha(await readFile(mapping)), adapterHash: adapter && sha(await readFile(adapter)),
      bindingError: inventory.bindingError, diagnostics: inventory.preparation?.diagnostics,
      candidateSites: inventory.sites.length, unresolvedSites: inventory.unresolved.length,
      acceptedMappings: inventory.sites.filter(site => site.mapping).map(site => site.id) })
    assert.equal(candidateHandoff(version.directory).operations.length, 0)
    const route = bridge ? '/sprint/new' : '/daily'
    if (bridge) {
      const registration = helperResult(join(studioDir, 'helper'), 'register-button-size', String(version.port), buttonKey, buttonSource)
      assert.deepEqual(registration, { key: buttonKey, source: buttonSource })
      record('B-prop frozen helper registration accepted', registration)
    }
    phase = arm + ' installed attachment and empty parity'
    session = await openInstalled(inspector, studioDir, join(root, 'profile-' + arm), record, entryFor(version.origin, route))
    await seedVersion(session)
    if (bridge) {
      phase = arm + ' actual MUI Button Size through installed editor'
      const { panel } = installedControls(session.page, session.worker)
      await verifyButtonSize({ page: session.page, panel, journal: () => candidateHandoff(version.directory).operations,
        waitFor, dir, baseline: buttonBaseline, fixture, record })
      return
    }
    const frame = session.page.frameLocator('#app-preview')
    await waitFor(async () => JSON.stringify(await dailyView(frame)) === JSON.stringify(baseline), 'Installed empty journal did not match ordinary rendered state', 15000)
    assert.deepEqual(await readFixture(frame), fixture)
    assert.equal(candidateHandoff(version.directory).operations.length, 0)
    await snap(session.page, join(dir, '01-installed-empty.png'))
    record(arm + ' empty journal parity', { route: '/daily', baseline, storageUnchanged: true })
    const check = { arm, page: session.page, worker: session.worker, dir, version }
    await selectedTextCheck(check)
    await selectedGoalCheck(check)
  } catch (error) {
    result = 'partial'
    record(phase + ' incomplete', { error: shortError(error) })
    if (session) await snap(session.page, join(dir, 'failure.png')).catch(() => {})
  } finally {
    if (session) await session.context.close()
    await owner.close()
    await write(join(dir, 'process-log.json'), owner.log())
    record(arm + ' cleanup', { ports, openAfterStop: await closedPorts(ports) })
  }
}

try {
  await ordinaryPreflight()
  await runArm('D')
  const inputs = new URL('./inputs/', import.meta.url)
  const bindings = name => resolve(decodeURIComponent(new URL(name, inputs).pathname))
  const available = name => readFile(bindings(name)).then(() => true, () => false)
  if (await available('A.json')) await runArm('A', bindings('A.json'))
  if (await available('B.json') && await available('inspector-goal-identity.mjs')) {
    await runArm('B', bindings('B.json'), bindings('inspector-goal-identity.mjs'))
  }
  const buttonInputs = new URL('./inputs/B-prop/', import.meta.url)
  if (await readFile(new URL('button-size-vite.mjs', buttonInputs)).then(() => true, () => false))
    await runArm('B-prop', undefined, undefined, fileURLToPath(buttonInputs))
  const { stdout: status } = await execFile('git', ['-C', ordinary, 'status', '--porcelain=v1', '--untracked-files=normal'])
  assert.equal(status, '')
} catch (error) {
  result = 'failed'
  record(phase + ' failed', { error: shortError(error) })
  process.exitCode = 1
} finally {
  report.result = result
  await write(join(out, 'result.json'), report)
  await sleep(10)
}
