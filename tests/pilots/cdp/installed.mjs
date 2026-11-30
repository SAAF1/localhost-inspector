import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { availablePort, processOwner, waitFor } from '../durable/native-queue-host.mjs'
import { heading, nav, seed } from '../blind/tasker/fixtures.mjs'

const repo = resolve('.')
const app = resolve(process.argv[2])
const evidence = resolve(process.argv[3])
const trial = process.argv[4] ?? 'primary'
const root = await mkdtemp(join(tmpdir(), 'a1-installed-'))
const helperState = join(root, 'helper')
const helperPort = await availablePort()
const appPort = await availablePort()
const origin = 'http://127.0.0.1:' + appPort
const env = { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort), WRANGLER_SEND_METRICS: 'false', TZ: 'UTC' }
const services = processOwner()
const extension = join(repo, 'dist', 'extension')
const basis = 'bd697c0cc8e6091868400219076d6ff317c9ae40'
const source = 'src/styles/components.css'
const cdpChrome = 'Chrome/158.0.8127.18'
const events = []
const portList = [appPort, helperPort, 8788]
let context, page, worker

await mkdir(evidence, { recursive: true })
const record = (stage, facts = {}) => {
  const row = { stage, timestamp: new Date().toISOString(), ...facts }
  console.log(JSON.stringify(row))
  events.push(row)
}
const cli = (...args) => JSON.parse(execFileSync(process.execPath, [join(repo, 'local-helper.mjs'), helperState, ...args], { env, encoding: 'utf8' }))
const git = (...args) => execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim()
const handoff = () => cli('handoff', String(appPort))
const listen = port => fetch('http://127.0.0.1:' + port, { signal: AbortSignal.timeout(800) }).then(() => true, () => false)

function start(label, args, cwd) {
  const service = services.start(label, args, { cwd, env })
  record('owned process', { label, pid: service.child.pid, cwd, stop: 'kill -TERM -- -' + service.child.pid })
  return service
}

async function panel(selector, click = false) {
  const read = () => worker.evaluate(async ({ url, selector, click }) => {
    const [tab] = await chrome.tabs.query({ url })
    if (!tab) return null
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (selector, requestClick) => {
        const host = document.querySelector('#localhost-inspector')
        const root = host && chrome.dom.openOrClosedShadowRoot(host)
        const node = root?.querySelector(selector)
        if (!node) return null
        if (!requestClick) return { text: node.textContent, value: node.value, error: node.hasAttribute('data-error') }
        if (node.disabled || node.readOnly || !node.getClientRects().length) return null
        node.scrollIntoView({ block: 'nearest' })
        const { x, y, width, height } = node.getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2 }
      },
      args: [selector, click],
    })
    return result
  }, { url: page.url(), selector, click })
  if (!click) return read()
  const point = await waitFor(read, 'Inspector control unavailable ' + selector)
  await page.mouse.click(point.x, point.y)
}

async function traceTransport() {
  await worker.evaluate(() => {
    const send = chrome.debugger.sendCommand.bind(chrome.debugger)
    const nativeFetch = globalThis.fetch.bind(globalThis)
    chrome.debugger.sendCommand = async (target, method, params) => {
      if (method === 'CSS.setStyleTexts' && globalThis.a1Fault === 'detach') {
        globalThis.a1Fault = null
        await chrome.debugger.detach(target)
        console.info('A1_TRACE ' + JSON.stringify({ method, pathReached: true, faultConfirmed: true, fault: 'detach' }))
      }
      try {
        const response = await send(target, method, params)
        if (['DOM.getDocument','CSS.getMatchedStylesForNode','CSS.getComputedStyleForNode','CSS.setStyleTexts'].includes(method)) {
          console.info('A1_TRACE ' + JSON.stringify({ method, tabId: target.tabId, nodeId: params?.nodeId,
            ...(method === 'CSS.setStyleTexts' ? { edits: params.edits, after: response.styles?.map(style => style.cssText) } : {}) }))
        }
        return response
      } catch (error) {
        console.info('A1_TRACE ' + JSON.stringify({ method, error: error.message }))
        throw error
      }
    }
    chrome.debugger.onEvent.addListener((target, method, details) => {
      if (method === 'DOM.documentUpdated' || method === 'CSS.styleSheetChanged' || method === 'CSS.styleSheetRemoved') {
        console.info('A1_TRACE ' + JSON.stringify({ method, tabId: target.tabId, sheet: details?.styleSheetId }))
      }
    })
    chrome.debugger.onDetach.addListener((target, reason) => console.info('A1_TRACE ' + JSON.stringify({ method: 'onDetach', tabId: target.tabId, reason })))
    globalThis.fetch = async (url, options) => {
      if (globalThis.a1Fault === 'save' && options?.body && JSON.parse(options.body).type === 'save') {
        globalThis.a1Fault = null
        console.info('A1_TRACE ' + JSON.stringify({ method: 'durable save', pathReached: true, faultConfirmed: true, fault: 'save' }))
        return new Response(JSON.stringify({ error: 'Public test rejected durable save', code: 'WRITE_REJECTED' }), { status: 409 })
      }
      return nativeFetch(url, options)
    }
  })
}

async function open(profile, address = origin) {
  context = await chromium.launchPersistentContext(join(root, profile), {
    channel: 'chromium', headless: true, chromiumSandbox: true, viewport: { width: 1520, height: 990 },
    ...(process.env.INSPECTOR_BROWSER ? { executablePath: process.env.INSPECTOR_BROWSER } : {}),
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension, '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check'],
  })
  worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  worker.on('console', event => {
    const text = event.text()
    if (text.startsWith('A1_TRACE ')) record('extension CDP trace', { ...JSON.parse(text.slice(9)), transientProtocolIds: true })
  })
  await traceTransport()
  const id = new URL(worker.url()).host
  const settings = await context.newPage()
  await settings.goto('chrome-extension://' + id + '/settings.html')
  await settings.locator('#port').fill(String(helperPort))
  await settings.locator('#key').fill((await readFile(join(helperState, 'pairing-key'), 'utf8')).trim())
  await settings.locator('#connect').click()
  await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor()
  await settings.close()
  page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto(address)
  const observer = await context.browser().newBrowserCDPSession()
  try {
    const { product, protocolVersion } = await observer.send('Browser.getVersion')
    assert.equal(product, cdpChrome)
    const { targetInfos } = await observer.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = targetInfos.find(item => item.url === page.url())
    assert.ok(tab)
    await observer.send('Extensions.triggerAction', { id, targetId: tab.targetId })
    record('paired and attached unpacked extension via toolbar action', { product, protocolVersion, profile, address, sandbox: true })
  } finally { await observer.detach() }
  await page.locator('#localhost-inspector').waitFor({ state: 'attached' })
}

const styles = (target, property) => target.evaluateAll((nodes, key) => nodes.map(node => {
  const { x, y, width, height } = node.getBoundingClientRect()
  return { value: getComputedStyle(node).getPropertyValue(key), inline: node.style.getPropertyValue(key), box: [x, y, width, height] }
}), property)
const values = receipts => receipts.map(receipt => receipt.value)
const dashboard = '.stat__label'
const dashPeers = '.stat__value'
const calendar = '.calendar-monthbar__title'
const calendarGap = '.calendar-monthbar'

async function select(locator, property) {
  await locator.click({ modifiers: ['Meta'] })
  await panel('#design-tab', true)
  await waitFor(async () => {
    const scope = await panel('#prepared-scope')
    return scope?.text.includes(property + ' · ') && scope.text
  }, 'No verified class owner in ordinary ' + property + ' scope')
  const scope = await panel('#authored-edit-scope')
  if (scope.value !== 'shared') {
    await panel('#authored-edit-scope', true)
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
  }
  assert.equal((await panel('#authored-edit-scope')).value, 'shared')
  record('ordinary Command-click and shared owner', { property, scope: (await panel('#prepared-scope')).text, route: page.url(), selected: await locator.innerText() })
}

async function enter(property, pixels) {
  await panel('#control-' + property, true)
  await page.keyboard.press('Control+a')
  await page.keyboard.type(String(pixels))
  assert.equal((await panel('#control-' + property)).value, String(pixels))
  await page.keyboard.press('Enter')
  return performance.now()
}

async function saved(view, selector, property, pixels, count, peers, peersBefore) {
  const started = await enter(property, pixels)
  const expected = pixels + 'px'
  const observed = await waitFor(async () => {
    const evidence = await styles(view.locator(selector), property)
    const status = await panel('#status')
    if (status?.error) throw Error(status.text)
    return evidence.length === count && evidence.every(item => item.value === expected && item.inline === '') && evidence
  }, 'Explicit CSS declaration did not reach all mounted cohort members')
  const visibleMs = performance.now() - started
  if (peers) assert.deepEqual(values(await styles(view.locator(peers), property)), peersBefore)
  const operation = await waitFor(() => handoff().operations.find(item => item.changes.some(change =>
    change.property === property && change.requested === expected && change.cssOwner?.selector === selector)), 'No durable CSS source handoff receipt')
  assert.equal(operation.status, 'pending')
  assert.equal(operation.changes[0].cssOwner.file, source)
  record('visible and durable shared CSS', { property, expected, operation: operation.id, owner: operation.changes[0].cssOwner,
    observed, peersBefore, visibleMs: Math.round(visibleMs), savedMs: Math.round(performance.now() - started) })
  return operation
}

async function expectValues(view, selector, property, expected, count) {
  return waitFor(async () => {
    const found = values(await styles(view.locator(selector), property))
    return found.length === count && found.every(value => value === expected) && found
  }, 'Expected ' + count + ' ' + selector + ' at ' + expected)
}

async function lifecycle() {
  await heading(page, 'Personal operating system').waitFor()
  const peers = values(await styles(page.locator(dashPeers), 'font-size'))
  assert.deepEqual(peers, ['24px','24px','24px','24px'])
  assert.deepEqual(values(await styles(page.locator(dashboard), 'font-size')), ['12px','12px','12px','12px'])
  await select(page.getByText('completed today', { exact: true }), 'font-size')
  await page.screenshot({ path: join(evidence, '03-scope.png') })
  await saved(page, dashboard, 'font-size', 13, 4, dashPeers, peers)
  const final = await saved(page, dashboard, 'font-size', 15, 4, dashPeers, peers)
  await page.screenshot({ path: join(evidence, '03-saved.png') })
  await panel('#clear', true)
  await expectValues(page, dashboard, 'font-size', '12px', 4)
  await panel('#clear', true)
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  await nav(page, 'Today')
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  await nav(page, 'Dashboard')
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  await page.reload()
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  assert.equal(handoff().operations[0].id, final.id)
  await context.close()
  await open('cold')
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  assert.equal(handoff().operations[0].id, final.id)
  assert.deepEqual(values(await styles(page.locator(dashPeers), 'font-size')), peers)
  assert.equal(git('status', '--porcelain'), '')
  record('03 Compare, same-route unmounted return and reload, complete Chrome close/reopen, protected Today consumers', { final: final.id, peers })
}

async function spacingAndFaults() {
  await nav(page, 'Calendar')
  const title = page.locator(calendar)
  await title.waitFor()
  const titlePeers = '.view-title, .calendar-monthbar__meta'
  const before = values(await styles(page.locator(titlePeers), 'font-size'))
  await select(title, 'font-size')
  await saved(page, calendar, 'font-size', 24, 1, titlePeers, before)
  await saved(page, calendar, 'font-size', 26, 1, titlePeers, before)
  await select(page.locator(calendarGap), 'gap')
  await saved(page, calendarGap, 'gap', 21, 1)
  await saved(page, calendarGap, 'gap', 22, 1)
  await panel('#undo', true)
  await expectValues(page, calendarGap, 'gap', '21px', 1)
  await expectValues(page, calendar, 'font-size', '26px', 1)
  const revision = handoff().revision
  for (const fault of ['save', 'detach']) {
    await worker.evaluate(value => { globalThis.a1Fault = value }, fault)
    await enter('gap', 23)
    await waitFor(async () => (await panel('#status'))?.error, 'No visible error for ' + fault)
    await expectValues(page, calendarGap, 'gap', '21px', 1)
    assert.equal(handoff().revision, revision)
    assert.ok(events.some(row => row.fault === fault && row.pathReached && row.faultConfirmed))
    record('normal control fault preserved pending and prior preview', { fault, revision, notice: (await panel('#status')).text })
  }
  await page.reload()
  await expectValues(page, calendarGap, 'gap', '21px', 1)
  await page.screenshot({ path: join(evidence, '09-gap-fault-return.png') })
}

try {
  assert.equal(git('rev-parse', 'HEAD'), basis)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(await listen(8788), false, 'Tasker API port is occupied')
  start('public Tasker API', [join(app, 'node_modules/wrangler/bin/wrangler.js'), 'pages', 'dev', 'public', '--ip', '127.0.0.1', '--port', '8788'], app)
  start('public Tasker Vite', [join(app, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(appPort), '--strictPort'], app)
  await waitFor(() => fetch(origin + '/api/sections').then(response => response.ok, () => false), 'Tasker regular start did not finish', 45000)
  record('unchanged public Tasker with ordinary test data', { basis, app, origin, helperPort, rows: await seed(origin) })
  assert.equal(cli('bind', String(appPort), app).source, app)
  start('paired helper', [join(repo, 'local-helper.mjs'), helperState, 'serve'], repo)
  await waitFor(() => listen(helperPort), 'Local helper did not start')
  await open(trial)
  if (trial === 'primary') await lifecycle()
  else await spacingAndFaults()
  assert.equal(git('status', '--porcelain'), '')
} catch (error) {
  record('first failure', { error: error.stack ?? error.message, processOutput: services.log() })
  if (page) await page.screenshot({ path: join(evidence, 'first-failure.png') }).catch(() => {})
  process.exitCode = 1
} finally {
  await context?.close().catch(() => {})
  await services.close()
  await waitFor(async () => (await Promise.all(portList.map(listen))).every(open => !open), 'Owned process remains listening')
  record('owned processes and ports closed', { ports: portList })
  await writeFile(join(evidence, 'events.json'), JSON.stringify(events, null, 2) + '\n')
}
