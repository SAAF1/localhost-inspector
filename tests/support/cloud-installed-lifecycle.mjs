import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

// Run after npm ci and the matching Playwright Chromium install.
const repo = await realpath(resolve(process.argv[2] ?? '.'))
const evidence = resolve(process.argv[3] ?? join(tmpdir(), 'inspector-installed-evidence'))
await mkdir(evidence, { recursive: true })
const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-installed-startup-')))
const appDir = join(root, 'app')
const state = join(root, 'helper')
const extension = join(repo, 'dist', 'extension')
const run = promisify(execFile)
const processes = []
const stages = []
let context
let step = 'startup'
let appPort
let helperPort
let origin
let env
let pairingKey

async function reservePort() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise(resolve => listener.close(resolve))
  return port
}

async function acceptsConnection(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port, timeout: 500 })
    function finish(connected) {
      socket.destroy()
      resolve(connected)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

async function ownedProcesses() {
  const { stdout } = await run('ps', ['-eo', 'pid,args'])
  return stdout.split('\n').filter(line => line.includes(root)).map(line => Number(line.trim().split(/\s+/)[0]))
}

async function until(check, reason, timeout = 8500) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(100)
  }
  throw Error(reason)
}

function start(label, args, cwd) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const entry = { label, child, output: '', errors: [] }
  processes.push(entry)
  child.on('error', error => entry.errors.push(error.message))
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', chunk => { entry.output = (entry.output + chunk).slice(-2000) })
  return entry
}

async function stop({ label, child }) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  if (await Promise.race([exited.then(() => true), delay(2500, false, { ref: false })])) return
  child.kill('SIGKILL')
  await exited
  console.error(label + ' needed SIGKILL')
}

function record(stage, facts = {}) {
  let line = JSON.stringify({ stage, ...facts }).replaceAll(root, '<trial>').replaceAll(repo, '<checkout>')
  if (pairingKey) line = line.replaceAll(pairingKey, '[redacted]')
  stages.push(JSON.parse(line))
  console.log(line)
}

async function cli(...args) {
  const { stdout } = await run(process.execPath, [join(repo, 'local-helper.mjs'), state, ...args], { env })
  return JSON.parse(stdout)
}

async function handoff() {
  return cli('handoff', String(appPort))
}

function styleOf(locator) {
  return locator.evaluate(element => ({
    computed: getComputedStyle(element).fontSize,
    inline: element.style.getPropertyValue('font-size'),
    priority: element.style.getPropertyPriority('font-size'),
  }))
}

async function clickPanel(page, worker, selector, timeout) {
  const point = await until(() => worker.evaluate(async ({ url, selector }) => {
    const [tab] = await chrome.tabs.query({ url })
    if (!tab) return null
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: selector => {
        const host = document.querySelector('#localhost-inspector')
        const root = host && chrome.dom.openOrClosedShadowRoot(host)
        const control = root?.querySelector(selector)
        if (!control || control.disabled || control.readOnly || control.getAttribute('aria-disabled') === 'true' ||
            !control.getClientRects().length) return null
        control.scrollIntoView({ block: 'nearest' })
        const { x, y, width, height } = control.getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2 }
      },
      args: [selector],
    })
    return result
  }, { url: page.url(), selector }), 'Inspector control unavailable ' + selector, timeout)
  await page.mouse.click(point.x, point.y)
}

async function screenshot(page, name) {
  await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
}

try {
  const { chromium } = await import(pathToFileURL(join(repo, 'node_modules', 'playwright', 'index.mjs')))
  const manifestPath = join(extension, 'manifest.json')
  let manifestText = await readFile(manifestPath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!manifestText) {
    await run(process.execPath, ['scripts/build.mjs'], { cwd: repo })
    manifestText = await readFile(manifestPath, 'utf8')
  }
  const manifest = JSON.parse(manifestText)
  assert.equal(manifest.manifest_version, 3)
  const revision = (await run('git', ['-C', repo, 'rev-parse', 'HEAD'])).stdout.trim()
  await cp(join(repo, 'tests', 'support', 'visual-handoff-app'), appDir, { recursive: true })
  appPort = await reservePort()
  helperPort = await reservePort()
  assert.notEqual(appPort, helperPort)
  origin = 'http://127.0.0.1:' + appPort
  env = { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort) }
  start('app', ['server.mjs', String(appPort)], appDir)
  await until(() => fetch(origin).then(response => response.ok, () => false), 'Ordinary fixture did not start')
  const homepage = await fetch(origin)
  const about = await fetch(origin + '/about')
  assert.equal(homepage.status, 200)
  assert.equal(about.status, 200)
  assert.match(await homepage.text(), /<h1>Workplace admin<\/h1>/)
  const binding = await cli('bind', String(appPort), appDir)
  assert.equal(binding.origin, origin)
  assert.equal(binding.source, appDir)
  const helper = start('helper', [join(repo, 'local-helper.mjs'), state, 'serve'], repo)
  await until(() => helper.output.includes('helper listening'), 'Helper did not start')
  assert.equal((await cli('status')).connection, 'verified')
  assert.equal(await acceptsConnection(helperPort), true)
  record('ordinary subject started and helper bound', { revision, build: 'dist/extension', appPort, helperPort,
    homeStatus: homepage.status, aboutStatus: about.status, binding: 'verified', sandbox: 'enabled',
    processIds: processes.map(({ label, child }) => ({ label, pid: child.pid })) })

  step = 'installed browser startup'
  context = await chromium.launchPersistentContext(join(root, 'browser'), {
    channel: 'chromium',
    headless: true,
    chromiumSandbox: true,
    timeout: 12000,
    viewport: { width: 1400, height: 980 },
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--enable-unsafe-extension-debugging',
      '--use-mock-keychain',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  })
  const versionSession = await context.browser().newBrowserCDPSession()
  try {
    const { product, protocolVersion } = await versionSession.send('Browser.getVersion')
    record('browser CDP responding', { product, protocolVersion })
  } finally {
    await versionSession.detach()
  }
  step = 'installed extension service worker'
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12000 })
  record('installed extension service worker discovered')
  step = 'extension pairing'
  const id = new URL(worker.url()).host
  const settings = await context.newPage()
  await settings.goto('chrome-extension://' + id + '/settings.html')
  await settings.locator('#port').fill(String(helperPort))
  pairingKey = (await readFile(join(state, 'pairing-key'), 'utf8')).trim()
  await settings.locator('#key').fill(pairingKey)
  await settings.locator('#connect').click()
  await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor({ timeout: 7000 })
  await settings.close()
  record('paired installed extension')

  step = 'attach and ordinary action'
  const page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(8500)
  await page.goto(origin)
  const heading = page.getByRole('heading', { name: 'Workplace admin', exact: true })
  const neighbor = page.getByText('Manage policies for this workspace.', { exact: true })
  const cdp = await context.browser().newBrowserCDPSession()
  try {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = targetInfos.find(target => target.url === page.url())
    assert.ok(tab, 'Fixture tab is available through browser action')
    await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId })
  } finally {
    await cdp.detach()
  }
  await page.locator('#localhost-inspector').waitFor({ state: 'attached' })
  const device = page.getByRole('heading', { name: 'Device rules', exact: true })
  const identity = page.getByRole('heading', { name: 'Identity rules', exact: true })
  await device.waitFor()
  const action = page.getByRole('button', { name: 'Identity rules', exact: true })
  await action.click()
  await identity.waitFor()
  await device.waitFor({ state: 'hidden' })
  assert.equal(await action.getAttribute('aria-pressed'), 'true')
  const baseline = await styleOf(heading)
  const neighborBaseline = await styleOf(neighbor)
  assert.equal(baseline.computed, '24px')
  assert.equal((await handoff()).operations.length, 0)
  await screenshot(page, '01-baseline')
  record('ordinary Identity rules button worked while attached', { baseline, neighborBaseline, pending: 0 })

  step = 'normal edit and durable save'
  await heading.click({ modifiers: ['Meta'] })
  await clickPanel(page, worker, '#control-font-size')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
  await page.keyboard.type('32')
  await page.keyboard.press('Enter')
  const savedStyle = { computed: '32px', inline: '32px', priority: '' }
  await until(async () => (await styleOf(heading)).computed === savedStyle.computed, 'Font-size control did not take effect')
  assert.deepEqual(await styleOf(heading), savedStyle)
  assert.deepEqual(await styleOf(neighbor), neighborBaseline)
  const saved = await until(async () => {
    const snapshot = await handoff()
    return snapshot.operations.length === 1 && snapshot
  }, 'Saved edit missing from helper handoff')
  const status = await cli('status')
  const persisted = JSON.parse(await readFile(status.journal, 'utf8'))
  assert.equal(persisted.revision, saved.revision)
  assert.equal(persisted.edits.length, 1)
  const [change] = saved.operations[0].changes
  assert.equal(change.property, 'font-size')
  assert.equal(change.before, baseline.computed)
  assert.equal(change.requested, savedStyle.computed)
  assert.equal(change.observed, savedStyle.computed)
  await screenshot(page, '02-saved')
  record('edit visibly applied and read from journal', { revision: saved.revision, property: change.property, before: change.before,
    requested: change.requested, observed: change.observed, pending: saved.operations.length, neighbor: await styleOf(neighbor) })

  step = 'leave and return through app links'
  await page.getByRole('link', { name: 'About this workspace' }).click()
  await page.getByRole('heading', { name: 'About this workspace', exact: true }).waitFor()
  assert.equal(new URL(page.url()).pathname, '/about')
  const awaySnapshot = await handoff()
  assert.equal(awaySnapshot.revision, saved.revision)
  assert.deepEqual(awaySnapshot.operations, saved.operations)
  await screenshot(page, '03-away')
  await page.getByRole('link', { name: 'Go back' }).click()
  await heading.waitFor()
  assert.equal(new URL(page.url()).pathname, '/')
  await page.locator('#localhost-inspector').waitFor({ state: 'attached' })
  await until(async () => (await styleOf(heading)).computed === savedStyle.computed, 'Returned document did not replay the edit')
  assert.deepEqual(await styleOf(heading), savedStyle)
  assert.deepEqual(await styleOf(neighbor), neighborBaseline)
  const returned = await handoff()
  assert.equal(returned.revision, saved.revision)
  assert.deepEqual(returned.operations, saved.operations)
  await screenshot(page, '04-returned')
  record('returned to a fresh app document and replayed saved edit', { away: '/about', returned: '/', style: await styleOf(heading),
    unchangedJournalRevision: returned.revision, pending: returned.operations.length })

  step = 'Undo through saved edit panel'
  await heading.click({ modifiers: ['Meta'] })
  await clickPanel(page, worker, '#edits-tab')
  await clickPanel(page, worker, '#undo')
  const undone = await until(async () => {
    const snapshot = await handoff()
    return snapshot.operations.length === 0 && snapshot
  }, 'Undo did not clear helper handoff')
  await until(async () => (await styleOf(heading)).computed === baseline.computed, 'Undo did not restore the visible baseline')
  assert.deepEqual(await styleOf(heading), baseline)
  assert.deepEqual(await styleOf(neighbor), neighborBaseline)
  assert.ok(undone.revision > saved.revision)
  const persistedUndo = JSON.parse(await readFile(status.journal, 'utf8'))
  assert.equal(persistedUndo.revision, undone.revision)
  assert.equal(persistedUndo.edits.length, 0)
  await screenshot(page, '05-undone')
  record('Undo restored exact computed and inline baseline and cleared journal', { baseline, revision: undone.revision,
    pending: undone.operations.length, neighbor: await styleOf(neighbor) })
} catch (error) {
  record('failed', {
    step,
    message: error.stack ?? error.message,
    processes: processes.map(({ label, output, errors }) => ({ label, output, errors })),
  })
  process.exitCode = 1
} finally {
  const cleanup = []
  try { await context?.close() } catch (error) { cleanup.push(error.message) }
  const closed = await Promise.allSettled(processes.reverse().map(stop))
  for (const process of closed) if (process.status === 'rejected') cleanup.push(process.reason.message)
  const ports = await Promise.all([appPort, helperPort].filter(Boolean).map(async port => ({
    port,
    listening: await acceptsConnection(port),
  })))
  if (ports.some(({ listening }) => listening)) cleanup.push('A pilot process still listens after cleanup')
  let remainingPids
  try {
    const deadline = Date.now() + 2500
    do {
      remainingPids = await ownedProcesses()
      if (!remainingPids.length) break
      await delay(100)
    } while (Date.now() < deadline)
    if (remainingPids.length) cleanup.push('Owned processes remain after cleanup')
  } catch (error) { cleanup.push(error.message) }
  await rm(root, { recursive: true, force: true }).catch(error => cleanup.push(error.message))
  record('disposable processes and profile checked after cleanup', { ports, remainingPids, cleanup })
  await writeFile(join(evidence, 'result.json'), JSON.stringify(stages, null, 2) + '\n')
  if (cleanup.length) process.exitCode = 1
}
