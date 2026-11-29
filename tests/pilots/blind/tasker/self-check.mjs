import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { boxProperties, capturePanel, css, fixtures, heading, inboxPeer, nav, seed, taskRow } from './fixtures.mjs'

const repo = process.env.INSPECTOR_CHECKOUT
const work = process.env.PILOT_WORK_DIR
const evidence = process.env.PILOT_EVIDENCE_DIR
const here = fileURLToPath(new URL('./', import.meta.url))
const source = join(work, 'Tasker', 'tasker-web')
const sourceB = join(work, 'Tasker-B', 'tasker-web')
const own = new Set()
const trace = []
const basePath = '/__inspector-flow/'
const resultFile = join(evidence, 'result.json')
const from = relative => import(pathToFileURL(join(repo, relative)))
const { availablePort, openInstalled, waitFor } = await from('tests/pilots/durable/native-queue-host.mjs')
const { installedControls } = await from('tests/pilots/durable/installed-controls.mjs')
const { candidateHandoff } = await from('scripts/proposal-journal.mjs')
const { chromium } = await from('node_modules/playwright/index.mjs')

function record(stage, details = {}) {
  const line = JSON.stringify({ now: new Date().toISOString(), stage, ...details })
    .replaceAll(work, '<work>').replaceAll(repo, '<inspector>')
  trace.push(JSON.parse(line))
  console.log(line)
}
function start(label, args, options = {}) {
  const { cwd = repo, env = process.env, folder = evidence } = options
  const out = createWriteStream(join(folder, label + '.log'))
  const child = spawn(args[0], args.slice(1), { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const entry = { label, child, output: '', stopped: false }
  own.add(entry)
  const append = data => {
    entry.output = (entry.output + data).slice(-5000)
    out.write(data)
  }
  child.stdout.on('data', append)
  child.stderr.on('data', append)
  child.on('error', error => append(error.message))
  entry.exit = once(child, 'close').then(([code, signal]) => {
    out.end()
    return { code, signal }
  })
  record('process started', { label, pid: child.pid })
  return entry
}
async function stop(entry) {
  if (!entry || entry.stopped) return
  const signal = name => {
    try { process.kill(-entry.child.pid, name) }
    catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  signal('SIGTERM')
  let exit = await Promise.race([entry.exit, delay(6000, null, { ref: false })])
  if (!exit) {
    signal('SIGKILL')
    exit = await entry.exit
    record('forced process stop', { label: entry.label })
  }
  entry.stopped = true
  own.delete(entry)
  record('process stopped', { label: entry.label, ...exit })
}
const json = async path => JSON.parse(await readFile(path, 'utf8'))
const portURL = port => 'http://127.0.0.1:' + port
const accessible = url => fetch(url, { signal: AbortSignal.timeout(1500) }).then(response => response.ok, () => false)
const isListening = port => fetch(portURL(port), { signal: AbortSignal.timeout(900) }).then(() => true, () => false)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const capture = (page, folder, name) => page.screenshot({ path: join(folder, name + '.png'), animations: 'disabled' })
const closeDialog = async dialog => {
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function ordinaryCoverage(view) {
  await heading(view, 'Personal operating system').waitFor()
  await view.locator('.heatmap__month').first().waitFor()
  assert.equal(await view.getByText('Statistics unavailable', { exact: true }).count(), 0)

  await view.locator('body').press('Control+Shift+A')
  const quick = view.getByRole('dialog', { name: 'Quick add task' })
  await quick.getByLabel('Title', { exact: true }).waitFor()
  const quickBox = await css(quick, boxProperties)
  await closeDialog(quick)

  await view.locator('body').press('Control+k')
  const search = view.getByRole('dialog', { name: 'Search tasks and notes' })
  await search.getByRole('link', { name: new RegExp(fixtures.unscheduled[0]) }).waitFor()
  const searchBox = await css(search, boxProperties)
  await closeDialog(search)

  await nav(view, 'Sections')
  await heading(view, 'Areas and projects').waitFor()
  await view.getByRole('heading', { name: 'Personal', exact: true }).waitFor()
  const sectionCount = await view.locator('.section-card').count()
  assert.ok(sectionCount > 1)

  await nav(view, 'Calendar')
  await heading(view, 'Calendar View').waitFor()
  await view.getByText(fixtures.calendar[0], { exact: true }).first().waitFor()
  const calendarFilter = await css(view.locator('.calendar-toolbar'), boxProperties)
  await view.locator('button.calendar-day').filter({ hasText: fixtures.calendar[0] }).click()
  await heading(view, /^Create on /).waitFor()

  await nav(view, 'Unscheduled')
  await heading(view, 'Tasks without a day').waitFor()
  await taskRow(view, fixtures.unscheduled[0]).waitFor()
  await taskRow(view, fixtures.unscheduled[1]).waitFor()
  const unscheduled = await Promise.all(fixtures.unscheduled.map(title => css(taskRow(view, title), boxProperties)))

  await nav(view, 'Overdue')
  await heading(view, 'Recovery queue').waitFor()
  await taskRow(view, fixtures.overdue[0]).waitFor()
  await taskRow(view, fixtures.overdue[1]).waitFor()
  const overdue = await Promise.all(fixtures.overdue.map(title => css(taskRow(view, title), boxProperties)))

  await nav(view, 'Inbox')
  await heading(view, 'Quick capture').waitFor()
  const inbox = await Promise.all([capturePanel(view), inboxPeer(view)].map(node => css(node, boxProperties)))
  return { quickBox, searchBox, sectionCount, calendarFilter, unscheduled, overdue, inbox }
}

async function attach(studioDir, profile, label, route = '/') {
  const studio = await json(join(studioDir, 'studio.json'))
  const design = studio.versions.find(item => item.id === 'a')
  const url = new URL(basePath, design.origin)
  url.searchParams.set('page', route)
  url.searchParams.set('editor', 'extension')
  const session = await openInstalled(repo, studioDir, join(work, profile),
    (stage, details) => record(stage, { label, ...details }), url.href)
  session.frame = session.page.frameLocator('#app-preview')
  session.panel = installedControls(session.page, session.worker).panel
  return session
}
async function inspect(ui, locator, position, selected = true) {
  await locator.click({ modifiers: ['Meta'], position })
  await ui.panel('#design-tab')
  if (selected) {
    await ui.panel('#authored-edit-scope', '', 'keyboard')
    await ui.page.keyboard.press('End')
    await ui.page.keyboard.press('Enter')
  }
  return ui.panel('#prepared-scope', '', false)
}
async function enter(ui, control, value) {
  await ui.panel(control)
  await ui.page.keyboard.press('Control+a')
  await ui.page.keyboard.type(String(value))
  await ui.page.keyboard.press('Enter')
}
function operation(design, property, px) {
  return candidateHandoff(design.directory).operations.find(op => op.changes.some(change =>
    change.property === property && change.requested === px + 'px'))
}
function receipt(op) {
  return {
    scope: op.scope, status: op.status, scopeKind: op.previewScope?.kind,
    host: op.previewScope?.host, record: op.previewScope?.record,
    changes: op.changes.map(({ property, before, requested, observed }) => ({ property, before, requested, observed })),
  }
}
async function verifyBox(locator, values, message) {
  let actual
  await waitFor(async () => {
    actual = await css(locator, boxProperties)
    return JSON.stringify(actual) === JSON.stringify(values)
  }, message).catch(error => { throw Error(error.message + ' ' + JSON.stringify(actual)) })
}
async function undo(ui, design, property, px) {
  await ui.panel('#edits-tab')
  await ui.panel('#undo')
  await waitFor(() => !operation(design, property, px), 'Inspector Undo did not clear the authoring operation')
}
async function caseWithReport(name, arm, folder, current, run) {
  try {
    await run()
    record('public case completed', { arm, name })
  } catch (error) {
    record('public case incomplete', { arm, name, message: error.message })
    if (current()) await capture(current().page, folder, name + '-first-failure').catch(() => {})
    process.exitCode = 1
  }
}
async function inboxCheck(ui, design, label, folder, baseline) {
  await heading(ui.frame, 'Quick capture').waitFor()
  const target = capturePanel(ui.frame)
  const peer = inboxPeer(ui.frame)
  await verifyBox(target, baseline.inbox[0], 'Empty-journal inbox Capture differs from ordinary')
  await verifyBox(peer, baseline.inbox[1], 'Empty-journal inbox list differs from ordinary')
  record('empty-journal Inbox parity', { arm: label, capture: baseline.inbox[0], peer: baseline.inbox[1] })
  await capture(ui.page, folder, 'inbox-baseline')
  const scope = await inspect(ui, target, { x: 24, y: 10 })
  record('selected public Inbox panel', { arm: label, scope })
  await capture(ui.page, folder, 'inbox-selected')
  const provenance = await target.evaluate(node => {
    const wire = JSON.parse(node.getAttribute('data-li-contract') ?? 'null')
    const css = getComputedStyle(node)
    return {
      mappedScope: node.getAttribute('data-li-mapped-scope'), site: wire?.site,
      cssReady: Object.fromEntries(Object.entries(wire?.cssReady ?? {}).map(([property, marker]) =>
        [property, { marker, computed: css.getPropertyValue(marker).trim() }])),
      computedRadius: css.borderRadius,
    }
  })
  record('Inbox native host readiness', { arm: label, ...provenance })
  const px = 25
  await enter(ui, '#control-border-radius', px)
  const saved = await waitFor(() => operation(design, 'border-radius', px), 'No durable Inbox radius save', 4500)
    .catch(async error => {
      const status = await ui.panel('#status', '', false).catch(() => '')
      throw Error(error.message + '; computed radius ' + (await css(target, ['border-radius']))[0] + '; Inspector status ' + status)
    })
  if (label !== 'D') assert.equal(saved.previewScope?.kind, 'one authored occurrence')
  record('saved public Inbox radius', { arm: label, ...receipt(saved) })
  const edited = [...baseline.inbox[0].slice(0, 4), px + 'px']
  await verifyBox(target, edited, 'Inbox Capture radius did not change')
  await verifyBox(peer, baseline.inbox[1], 'Inbox list peer changed')
  await capture(ui.page, folder, 'inbox-saved')
  await nav(ui.frame, 'Dashboard')
  await heading(ui.frame, 'Personal operating system').waitFor()
  await capture(ui.page, folder, 'inbox-away')
  await nav(ui.frame, 'Inbox')
  await verifyBox(target, edited, 'Inbox radius did not survive route return')
  await verifyBox(peer, baseline.inbox[1], 'Inbox peer changed after return')
  await capture(ui.page, folder, 'inbox-returned')
  await inspect(ui, target, { x: 26, y: 12 })
  await ui.panel('#edits-tab')
  await ui.panel('.li-pending-open')
  await ui.panel('#clear')
  await verifyBox(target, baseline.inbox[0], 'Compare did not show ordinary Inbox radius')
  await capture(ui.page, folder, 'inbox-compared')
  await ui.panel('#clear')
  await verifyBox(target, edited, 'Compare did not restore Inbox preview')
  await undo(ui, design, 'border-radius', px)
  await verifyBox(target, baseline.inbox[0], 'Undo did not restore Inbox Capture radius')
  await verifyBox(peer, baseline.inbox[1], 'Inbox peer changed after Undo')
  await capture(ui.page, folder, 'inbox-undone')
}

async function inspectRecord(ui, target) {
  const [outer, inner] = await Promise.all([target.boundingBox(), target.getByRole('article').boundingBox()])
  assert.ok(outer && inner, 'The record wrapper and card need visible bounds')
  return inspect(ui, target, { x: 8, y: inner.y + inner.height - outer.y + 3 })
}

async function rowCheck(ui, design, label, folder, baseline, kind, rows, reopen) {
  const title = kind === 'unscheduled' ? 'Unscheduled' : 'Overdue'
  await heading(ui.frame, kind === 'unscheduled' ? 'Tasks without a day' : 'Recovery queue').waitFor()
  const target = taskRow(ui.frame, fixtures[kind][0])
  const peer = taskRow(ui.frame, fixtures[kind][1])
  const article = target.getByRole('article')
  await article.waitFor()
  await verifyBox(target, baseline[kind][0], 'Empty-journal selected record differs from ordinary')
  await verifyBox(peer, baseline[kind][1], 'Empty-journal record peer differs from ordinary')
  record('empty-journal record parity', { arm: label, kind, target: baseline[kind][0], peer: baseline[kind][1] })
  await capture(ui.page, folder, kind + '-baseline')
  if (label === 'B') await waitFor(() => target.getAttribute('data-li-prepared-instance'), 'Reviewed task ID did not mount')
  const instance = await target.getAttribute('data-li-prepared-instance')
  const scope = await inspectRecord(ui, target)
  record('selected public record wrapper', { arm: label, kind, instance, scope })
  await capture(ui.page, folder, kind + '-selected')
  if (label !== 'B') {
    assert.doesNotMatch(scope, /Reviewed individual record/)
    record('reviewed individual record unavailable', { arm: label, kind })
    return
  }
  assert.match(scope, /Reviewed individual record/)
  const identity = rows.find(row => row.title === fixtures[kind][0]).id
  assert.equal(JSON.parse(instance), identity)
  await ui.panel('#control-padding-toggle', '', false)
  if (!await ui.panel('#control-padding-top', '', false).catch(() => null))
    await ui.panel('#control-padding-toggle')
  const px = kind === 'unscheduled' ? 22 : 24
  await enter(ui, '#control-padding-top', px)
  const saved = await waitFor(() => operation(design, 'padding-top', px), 'No durable record top padding save')
  assert.equal(saved.scope, 'selected-record')
  assert.equal(saved.previewScope?.kind, 'one authored record')
  assert.equal(saved.previewScope?.record?.key, identity)
  assert.equal(saved.previewScope?.record?.adapter?.file, 'src/inspector-task-record.mjs')
  record('saved public record padding', { arm: label, kind, ...receipt(saved) })
  const edited = [px + 'px', ...baseline[kind][0].slice(1)]
  await verifyBox(target, edited, 'Selected task wrapper padding did not change')
  await verifyBox(peer, baseline[kind][1], 'Neighbor task wrapper changed')
  await capture(ui.page, folder, kind + '-saved')
  await nav(ui.frame, 'Inbox')
  await heading(ui.frame, 'Quick capture').waitFor()
  await capture(ui.page, folder, kind + '-away')
  await nav(ui.frame, title)
  await verifyBox(target, edited, 'Record padding did not survive route return')
  await verifyBox(peer, baseline[kind][1], 'Neighbor changed after route return')
  await capture(ui.page, folder, kind + '-returned')
  const cold = await reopen(ui, '/#/' + kind, title)
  await verifyBox(taskRow(cold.frame, fixtures[kind][0]), edited, 'Cold reopen lost saved record padding')
  await verifyBox(taskRow(cold.frame, fixtures[kind][1]), baseline[kind][1], 'Cold reopen changed neighbor')
  await capture(cold.page, folder, kind + '-cold-reopened')
  const reopenedTarget = taskRow(cold.frame, fixtures[kind][0])
  const reopenedPeer = taskRow(cold.frame, fixtures[kind][1])
  assert.match(await inspectRecord(cold, reopenedTarget), /Reviewed individual record/)
  await cold.panel('#edits-tab')
  await cold.panel('.li-pending-open')
  await cold.panel('#clear')
  await verifyBox(reopenedTarget, baseline[kind][0], 'Compare did not show the ordinary task wrapper padding')
  await verifyBox(reopenedPeer, baseline[kind][1], 'Compare changed neighbor')
  await capture(cold.page, folder, kind + '-compared')
  await cold.panel('#clear')
  await verifyBox(reopenedTarget, edited, 'Compare did not restore the saved task wrapper padding')
  await undo(cold, design, 'padding-top', px)
  await verifyBox(reopenedTarget, baseline[kind][0], 'Undo did not restore task wrapper padding')
  await verifyBox(reopenedPeer, baseline[kind][1], 'Undo changed neighbor')
  await capture(cold.page, folder, kind + '-undone')
  return cold
}

async function searchSharedCheck(ui, design, label, folder, baseline) {
  const button = ui.frame.getByRole('button', { name: 'Search', exact: true })
  const dialog = ui.frame.getByRole('dialog', { name: 'Search tasks and notes' })
  const rows = dialog.locator('a.search-result')
  const target = dialog.getByRole('link', { name: new RegExp(fixtures.unscheduled[0]) })
  const radiusValues = () => rows.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).borderRadius))
  const open = async () => {
    await button.press('Enter')
    await target.waitFor()
  }
  const verify = (values, message) => waitFor(async () =>
    JSON.stringify(await radiusValues()) === JSON.stringify(values), message)
  await open()
  const original = await radiusValues()
  assert.ok(original.length > 1)
  assert.deepEqual(await css(dialog, boxProperties), baseline.searchBox)
  assert.equal(await target.getAttribute('data-li-mapped-scope'), 'shared')
  const scope = await inspect(ui, target, { x: 20, y: 8 }, false)
  assert.match(scope, /Shared source controls.*border-radius/)
  record('selected shared Search results', { arm: label, scope, followerCount: original.length, original })
  await capture(ui.page, folder, 'search-shared-selected')
  const px = 21
  await enter(ui, '#control-border-radius', px)
  const saved = await waitFor(() => operation(design, 'border-radius', px), 'No durable Search radius save')
  assert.equal(saved.previewScope?.kind, 'shared authored use')
  assert.equal(saved.previewScope?.host?.owner, 'SearchModal')
  record('saved public shared Search radius', { arm: label, ...receipt(saved) })
  const edited = original.map(() => px + 'px')
  await verify(edited, 'Shared Search result radii did not change')
  assert.deepEqual(await css(dialog, boxProperties), baseline.searchBox)
  await capture(ui.page, folder, 'search-shared-saved')
  await closeDialog(dialog)
  await open()
  await verify(edited, 'Reopened Search lost the shared radius')
  await capture(ui.page, folder, 'search-shared-returned')
  await inspect(ui, target, { x: 20, y: 8 }, false)
  await undo(ui, design, 'border-radius', px)
  await verify(original, 'Undo did not restore the original Search results')
  assert.deepEqual(await css(dialog, boxProperties), baseline.searchBox)
  await capture(ui.page, folder, 'search-shared-undone')
  await closeDialog(dialog)
}

async function checkArm(label, captureDir, ordinary, rows) {
  const folder = join(evidence, label)
  await mkdir(folder)
  const studioDir = join(work, 'studio-' + label)
  const app = label === 'B' ? sourceB : source
  const args = [process.execPath, join(repo, 'scripts/preview-studio.mjs'), studioDir, app]
  if (captureDir) args.push(captureDir)
  const env = { ...process.env, INSPECTOR_AUTHORED_USE: '1', INSPECTOR_SOURCE_BOUNDARY: 'src' }
  delete env.INSPECTOR_SHARED_BINDING_MAP
  if (label !== 'D') env.INSPECTOR_SHARED_BINDING_MAP = join(here, 'binding-' + label.toLowerCase() + '.json')
  const startTime = performance.now()
  const studioService = start('studio', args, { folder, env })
  let session
  let studio
  try {
    await waitFor(() => studioService.output.includes('Studio ready') || studioService.child.exitCode !== null,
      'Studio did not finish', 75000)
    assert.ok(studioService.output.includes('Studio ready'), studioService.output)
    studio = await json(join(studioDir, 'studio.json'))
    const design = studio.versions.find(item => item.id === 'a')
    const filename = join(design.directory, 'prepared.json')
    const bytes = await readFile(filename)
    const inventory = JSON.parse(bytes)
    await writeFile(join(folder, 'prepared-a.json'), bytes)
    await writeFile(join(folder, 'studio.json'), await readFile(join(studioDir, 'studio.json')))
    record('prepared inventory', {
      arm: label, milliseconds: Math.round(performance.now() - startTime), sha256: sha(bytes),
      count: inventory.sites.length, unresolved: inventory.unresolved.length,
      mapped: inventory.sites.filter(site => site.mapping).map(site => site.id),
      diagnostics: inventory.preparation?.diagnostics, bindingError: inventory.bindingError,
      helperPort: studio.helperPort, previews: studio.versions.map(({ id, port }) => ({ id, port })),
    })
    assert.equal(inventory.bindingError, undefined, inventory.bindingError)
    assert.equal(inventory.sites.filter(site => site.mapping).length, { D: 0, A: 8, B: 11 }[label])
    assert.equal(candidateHandoff(design.directory).operations.length, 0)

    let openCount = 0
    async function openCase(route, navLabel) {
      await session?.context.close()
      session = undefined
      session = await attach(studioDir, 'profile-' + label + '-' + ++openCount, label + ' ' + route, captureDir ? route : '/')
      const visibleRoute = await session.frame.locator('body').evaluate(() => location.pathname + location.hash)
      if (navLabel && visibleRoute !== route) await nav(session.frame, navLabel)
      const actualRoute = await session.frame.locator('body').evaluate(() => location.pathname + location.hash)
      assert.equal(actualRoute, route)
      return session
    }
    const reopen = async (_previous, route, navLabel) => openCase(route, navLabel)
    const runCase = (name, run) => caseWithReport(name, label, folder, () => session, run)
    await runCase('inbox-panel-radius', async () => {
      const ui = await openCase('/#/inbox', 'Inbox')
      await inboxCheck(ui, design, label, folder, ordinary)
    })
    await runCase('unscheduled-record-padding', async () => {
      const ui = await openCase('/#/unscheduled', 'Unscheduled')
      await rowCheck(ui, design, label, folder, ordinary, 'unscheduled', rows, reopen)
    })
    if (label === 'B') {
      await runCase('overdue-record-padding', async () => {
        const ui = await openCase('/#/overdue', 'Overdue')
        await rowCheck(ui, design, label, folder, ordinary, 'overdue', rows, reopen)
      })
    }
    await runCase('quick-add-normal-button-keyboard', async () => {
      const ui = await openCase('/')
      await heading(ui.frame, 'Personal operating system').waitFor()
      const button = ui.frame.getByRole('button', { name: 'Quick add', exact: true })
      await button.press('Enter')
      const dialog = ui.frame.getByRole('dialog', { name: 'Quick add task' })
      await dialog.getByLabel('Title', { exact: true }).waitFor({ timeout: 3500 })
      assert.deepEqual(await css(dialog, boxProperties), ordinary.quickBox)
      await capture(ui.page, folder, 'quick-add-keyboard')
      await closeDialog(dialog)
    })
    await runCase('search-normal-button-keyboard', async () => {
      const ui = await openCase('/')
      await heading(ui.frame, 'Personal operating system').waitFor()
      await ui.frame.getByRole('button', { name: 'Search', exact: true }).press('Enter')
      const dialog = ui.frame.getByRole('dialog', { name: 'Search tasks and notes' })
      await dialog.getByRole('link', { name: new RegExp(fixtures.unscheduled[0]) }).waitFor({ timeout: 3500 })
      assert.deepEqual(await css(dialog, boxProperties), ordinary.searchBox)
      await capture(ui.page, folder, 'search-keyboard')
      await closeDialog(dialog)
    })
    if (label === 'A') {
      await runCase('search-shared-radius', async () => {
        const ui = await openCase('/')
        await searchSharedCheck(ui, design, label, folder, ordinary)
      })
    }
    const remaining = candidateHandoff(design.directory).operations
    record('remaining public journal operations', { arm: label, operations: remaining.map(receipt) })
    const checked = await Promise.all(rows.map(async row => {
      const result = await fetch(design.origin + '/api/tasks/' + row.id)
      assert.ok(result.ok)
      const task = (await result.json()).data
      assert.equal(task.title, row.title)
      assert.equal(task.date, row.date)
      return { id: task.id, revision: task.revision }
    }))
    record('ordinary task identities and revisions retained', { arm: label, checked })
  } catch (error) {
    record('arm incomplete', { arm: label, message: error.message })
    if (session) await capture(session.page, folder, 'arm-first-failure').catch(() => {})
    process.exitCode = 1
  } finally {
    await session?.context.close()
    await stop(studioService)
    if (studio) {
      const ports = [studio.helperPort, ...studio.versions.map(item => item.port)]
      const listening = (await Promise.all(ports.map(isListening))).filter(Boolean)
      assert.equal(listening.length, 0, 'A Studio port remains open')
      record('Studio ports closed', { arm: label, ports })
    }
  }
}

try {
  assert.equal(await isListening(8788), false, 'Ordinary Tasker API port 8788 is in use')
  const apiInspectorPort = await availablePort()
  const webPort = await availablePort()
  record('ordinary ports allocated', { api: 8788, apiInspectorPort, webPort })
  const api = start('ordinary-api', ['npm', 'run', 'dev:api', '--', '--inspector-port', String(apiInspectorPort)], { cwd: source })
  const vite = start('ordinary-vite', ['npm', 'run', 'dev', '--', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], { cwd: source })
  const origin = portURL(webPort)
  await waitFor(() => accessible(origin + '/api/sections'), 'Ordinary Vite and D1 API did not become ready', 75000)
  const rows = await seed(origin)
  record('ordinary seeded', { rows })
  const browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true })
  let ordinary
  try {
    const page = await browser.newPage({ viewport: { width: 1560, height: 1000 } })
    await page.goto(origin)
    ordinary = await ordinaryCoverage(page)
    const markings = await page.locator('[data-li-contract], [data-li-revision], [data-inspector-target], #localhost-inspector').count()
    assert.equal(markings, 0)
    await capture(page, evidence, 'ordinary-public-baseline')
    record('rendered ordinary controls and local data verified', { browser: browser.version(), ordinary })
  } finally {
    await browser.close()
  }
  let captureDir = join(evidence, 'flow-capture')
  const mapper = start('mapper', [process.execPath, join(repo, 'scripts/flow/map.mjs'), source, origin + '/', captureDir])
  const mapped = await Promise.race([mapper.exit, delay(180000, null, { ref: false })])
  if (mapped?.code === 0) {
    const data = await json(join(captureDir, 'map.json'))
    record('actual flow capture', {
      mapped: data.frames.map(({ route, label }) => ({ route, label })),
      connections: data.connections.length, gaps: data.gaps,
    })
  } else {
    await stop(mapper)
    record('mapper incomplete; direct entry only', { exit: mapped, message: mapper.output.slice(-1000) })
    captureDir = undefined
    process.exitCode = 1
  }
  if (mapped?.code === 0) {
    mapper.stopped = true
    own.delete(mapper)
  }
  for (const label of ['D', 'A', 'B']) await checkArm(label, captureDir, ordinary, rows)
  await stop(vite)
  await stop(api)
  for (const port of [8788, apiInspectorPort, webPort]) assert.equal(await isListening(port), false)
  record('ordinary ports closed', { ports: [8788, apiInspectorPort, webPort] })
} catch (error) {
  record('harness incomplete', { message: error.stack ?? error.message })
  process.exitCode = 1
} finally {
  for (const service of [...own].reverse()) await stop(service)
  await writeFile(resultFile, JSON.stringify(trace, null, 2) + '\n')
}
