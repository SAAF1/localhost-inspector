import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { availablePort, processOwner, waitFor } from '../durable/native-queue-host.mjs'
import { heading, nav, seed } from '../blind/tasker/fixtures.mjs'

const repo = resolve('.')
const app = resolve(process.argv[2])
const evidence = resolve(process.argv[3])
const trial = process.argv[4] ?? 'primary'
const exec = promisify(execFile)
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
const layoutSource = 'src/styles/layout.css'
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
    const tab = (await chrome.tabs.query({})).find(item => item.url === url)
    if (!tab) return null
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (selector, requestClick) => {
        const host = document.querySelector('#localhost-inspector')
        const root = host && chrome.dom.openOrClosedShadowRoot(host)
        const node = root?.querySelector(selector)
        if (!node) return null
        if (!requestClick) return { text: node.textContent, value: node.value, error: node.hasAttribute('data-error'), focused: root.activeElement === node }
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
      if (method === 'CSS.setStyleTexts' && globalThis.a1Fault === 'replace sheet') {
        globalThis.a1Fault = null
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: target.tabId },
          func: () => {
            const sheet = document.querySelector('style[data-vite-dev-id$="/src/index.css"]')
            const next = sheet?.cloneNode(true)
            if (!next) return false
            sheet.replaceWith(next)
            return !sheet.isConnected && next.isConnected
          },
        })
        console.info('A1_TRACE ' + JSON.stringify({ method, pathReached: true, faultConfirmed: result === true, fault: 'replace sheet' }))
      }
      try {
        const response = await send(target, method, params)
        if (['Page.getFrameTree','DOM.getDocument','DOM.describeNode','CSS.getMatchedStylesForNode','CSS.getComputedStyleForNode','CSS.setStyleTexts'].includes(method)) {
          const related = style => style?.cssProperties?.filter(item => /^(?:all|font(?:-size)?|gap|(?:grid-)?(?:row-|column-)?gap)$/.test(item.name))
          const rules = method === 'CSS.getMatchedStylesForNode' && response.matchedCSSRules?.flatMap(({ rule }) => {
            const declarations = related(rule.style)
            if (!declarations?.length) return []
            return [{ selector: rule.selectorList.text, origin: rule.origin, sheet: rule.styleSheetId, declarations,
              styleRange: rule.style.range, qualifiers: Object.keys(rule).filter(key => !['selectorList','style','styleSheetId','origin'].includes(key) && rule[key]?.length) }]
          })
          console.info('A1_TRACE ' + JSON.stringify({ method, tabId: target.tabId, nodeId: params?.nodeId,
            ...(rules ? { rules, inline: related(response.inlineStyle), attributes: related(response.attributesStyle), keyframes: response.cssKeyframesRules?.length } : {}),
            ...(method === 'Page.getFrameTree' ? { frame: response.frameTree?.frame.id,
              children: response.frameTree?.childFrames?.map(child => ({ frame: child.frame.id, url: child.frame.url })) } : {}),
            ...(method === 'DOM.getDocument' ? { root: response.root?.nodeId } : {}),
            ...(method === 'DOM.describeNode' ? { ownerNode: response.node?.nodeName, attributes: response.node?.attributes } : {}),
            ...(method === 'CSS.setStyleTexts' ? { edits: params.edits, after: response.styles?.map(style => style.cssText) } : {}) }))
        }
        return response
      } catch (error) {
        console.info('A1_TRACE ' + JSON.stringify({ method, error: error.message }))
        throw error
      }
    }
    chrome.debugger.onEvent.addListener((target, method, details) => {
      if (['DOM.documentUpdated','Page.frameNavigated','CSS.styleSheetChanged','CSS.styleSheetRemoved'].includes(method)) {
        console.info('A1_TRACE ' + JSON.stringify({ method, tabId: target.tabId, sheet: details?.styleSheetId, frame: details?.frame?.id }))
      }
    })
    chrome.debugger.onDetach.addListener((target, reason) => console.info('A1_TRACE ' + JSON.stringify({ method: 'onDetach', tabId: target.tabId, reason })))
    globalThis.fetch = async (url, options) => {
      if (globalThis.a1Fault === 'save' && options?.body && JSON.parse(options.body).type === 'save') {
        globalThis.a1Fault = null
        console.info('A1_TRACE ' + JSON.stringify({ method: 'durable save', pathReached: true, faultConfirmed: true, fault: 'save' }))
        await new Promise(resolve => { globalThis.a1ResumeSave = resolve })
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
  const [first, second] = node.children
  const separation = first && second && key === 'gap' ? second.getBoundingClientRect().left - first.getBoundingClientRect().right : undefined
  return { value: getComputedStyle(node).getPropertyValue(key), inline: node.style.getPropertyValue(key), box: [x, y, width, height], separation }
}), property)
const values = receipts => receipts.map(receipt => receipt.value)
const dashboard = '.stat__label'
const dashPeers = '.stat__value'
const calendar = '.calendar-monthbar__title'
const sharedGap = '.sidebar__button'

async function select(locator, property, position) {
  await locator.click({ modifiers: ['Meta'], position })
  await panel('#design-tab', true)
  await chooseShared()
  await waitFor(async () => {
    const scope = await panel('#prepared-scope')
    return scope?.text.includes(property + ' · ') && scope.text
  }, 'No verified class owner in ordinary ' + property + ' scope')
  record('ordinary Command-click and shared owner', { property, scope: (await panel('#prepared-scope')).text, route: page.url(), selected: await locator.innerText() })
}

async function chooseShared() {
  const scope = await panel('#authored-edit-scope')
  if (scope.value !== 'shared') {
    await panel('#authored-edit-scope', true)
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
  }
  assert.equal((await panel('#authored-edit-scope')).value, 'shared')
}

async function enter(property, pixels) {
  const selector = '#control-' + property
  await panel(selector, true)
  assert.equal((await panel(selector))?.focused, true, 'The ordinary inspector input did not receive focus')
  await page.keyboard.press('Control+a')
  // Browser text insertion exercises the native focused field without invoking
  // Tasker's existing window-level shortcuts for individual digits.
  await page.keyboard.insertText(String(pixels))
  assert.equal((await panel(selector))?.value, String(pixels))
  const started = performance.now()
  await page.keyboard.press('Enter')
  return started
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
  if (property === 'gap') assert.ok(observed.every(item => item.separation === pixels), 'The layout did not show the requested item spacing')
  if (peers) assert.deepEqual(values(await styles(view.locator(peers), property)), peersBefore)
  const operation = await waitFor(() => handoff().operations.find(item => item.changes.some(change =>
    change.property === property && change.requested === expected && change.cssOwner?.selector === selector)), 'No durable CSS source handoff receipt')
  assert.equal(operation.status, 'pending')
  assert.equal(operation.changes[0].cssOwner.file, property === 'gap' ? layoutSource : source)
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
  const earlier = handoff()
  const gapCount = await page.locator(sharedGap).count()
  const brand = values(await styles(page.locator('.sidebar__brand'), 'gap'))
  await select(page.locator(sharedGap).first(), 'gap', { x: 8, y: 8 })
  const independent = await saved(page, sharedGap, 'gap', 14, gapCount, '.sidebar__brand', brand)
  await page.screenshot({ path: join(evidence, '03-saved.png') })
  await panel('#edits-tab', true)
  await panel('#clear', true)
  await expectValues(page, dashboard, 'font-size', '12px', 4)
  await expectValues(page, sharedGap, 'gap', '10px', gapCount)
  await panel('#clear', true)
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  await expectValues(page, sharedGap, 'gap', '14px', gapCount)
  await nav(page, 'Today')
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  await panel('#edits-tab', true)
  await panel('.li-pending-open[data-edit-id="' + final.id + '"]', true)
  await heading(page, 'Personal operating system').waitFor()
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  await page.reload()
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  assert.deepEqual(handoff().operations.map(item => item.id), [final.id, independent.id])
  await context.close()
  await open('cold')
  await expectValues(page, dashboard, 'font-size', '15px', 4)
  assert.deepEqual(handoff().operations.map(item => item.id), [final.id, independent.id])
  assert.deepEqual(values(await styles(page.locator(dashPeers), 'font-size')), peers)
  assert.equal(git('status', '--porcelain'), '')
  record('03 Compare, same-route unmounted return and reload, complete Chrome close/reopen, legitimate Today consumers', { final: final.id, independent: independent.id, peers })
  await sourceAcceptance(final, independent, peers, earlier)
}

async function sourceAcceptance(final, independent, peers, earlier) {
  const snapshot = handoff()
  const { cssOwner, requested } = final.changes[0]
  assert.equal(cssOwner.selector, dashboard)
  const file = join(app, cssOwner.file)
  const original = await readFile(file, 'utf8')
  const expression = /(\.stat__label\s*\{[^}]*?font-size:\s*)12px(?=\s*;)/g
  assert.equal([...original.matchAll(expression)].length, 1)
  await context.close()
  context = null
  await writeFile(file, original.replace(expression, (_match, prefix) => prefix + requested))
  try {
    const basisBefore = cli('verification-basis', String(appPort))
    const browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true })
    try {
      const fresh = await browser.newPage({ viewport: { width: 1520, height: 990 } })
      await fresh.goto(origin)
      await expectValues(fresh, dashboard, 'font-size', requested, 4)
      assert.deepEqual(values(await styles(fresh.locator(dashPeers), 'font-size')), peers)
      assert.equal(await fresh.locator('#localhost-inspector').count(), 0)
      const gapCount = await fresh.locator(sharedGap).count()
      await expectValues(fresh, sharedGap, 'gap', '10px', gapCount)
      await nav(fresh, 'Today')
      await expectValues(fresh, dashboard, 'font-size', requested, 4)
      await fresh.screenshot({ path: join(evidence, '03-source-only.png') })
    } finally { await browser.close() }
    const basisAfter = cli('verification-basis', String(appPort))
    assert.deepEqual(basisAfter, basisBefore)
    const patch = git('diff', '--', cssOwner.file)
    await writeFile(join(evidence, '03-source-only.patch'), patch + '\n')
    const reportPath = join(root, 'source-only-report.json')
    await writeFile(reportPath, JSON.stringify({ projectId: snapshot.project.id, revision: snapshot.revision,
      sourceBasis: basisAfter, verified: [{ id: final.id, summary: `${cssOwner.file} ${dashboard} ${requested}. Dashboard and Today consumers, protected values, no preview.` }] }))
    const beforeHead = git('rev-parse','HEAD')
    const report = JSON.parse(await readFile(reportPath,'utf8'))
    await writeFile(file,original.replace(expression, (_match,prefix) => prefix+'16px'))
    try {
      const dirty = cli('verification-basis', String(appPort))
      assert.notEqual(dirty.digest,basisAfter.digest)
      assert.equal(git('rev-parse','HEAD'),beforeHead)
      assert.throws(()=>cli('complete', String(appPort), reportPath), /verified source or build output changed/i)
      assert.deepEqual(handoff(),snapshot)
      record('R02 same-HEAD dirty controlling source rejected',{pathReached:true,faultConfirmed:true,beforeHead,stale:basisAfter.digest,current:dirty.digest,restoredOperation:final.id})
    } finally { await writeFile(file, original.replace(expression, (_match,prefix) => prefix+requested)) }
    assert.deepEqual(cli('verification-basis', String(appPort)),basisAfter)
    assert.ok(earlier.revision < snapshot.revision && earlier.operations.some(op=>op.id===final.id))
    await writeFile(reportPath,JSON.stringify({...report,revision:earlier.revision}))
    assert.throws(()=>cli('complete', String(appPort), reportPath), /handoff is stale/i)
    assert.deepEqual(handoff(),snapshot)
    record('R02 stale journal rejected',{pathReached:true,faultConfirmed:true,earlier:earlier.revision,current:snapshot.revision,restoredOperation:final.id})
    await writeFile(reportPath,JSON.stringify(report))
    const result = cli('complete', String(appPort), reportPath)
    assert.ok(result.completed.some(entry => entry.id === final.id))
    assert.deepEqual(handoff().operations.map(item => item.id), [independent.id])
    record('normal source completion self-check with a fresh source-only browser', { final: final.id, independent: independent.id, result, patch, sourceBasis: basisAfter })
  } finally { await writeFile(file, original) }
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
  const gapCount = await page.locator(sharedGap).count()
  const brand = values(await styles(page.locator('.sidebar__brand'), 'gap'))
  assert.ok(gapCount > 1)
  await select(page.locator(sharedGap).first(), 'gap', { x: 8, y: 8 })
  const v1 = await saved(page, sharedGap, 'gap', 21, gapCount, '.sidebar__brand', brand)
  const v2 = await saved(page, sharedGap, 'gap', 22, gapCount, '.sidebar__brand', brand)
  const beforeUndoRevision = handoff().revision
  await panel('#edits-tab', true)
  await panel('#undo', true)
  await expectValues(page, sharedGap, 'gap', '21px', gapCount)
  await expectValues(page, calendar, 'font-size', '26px', 1)
  const undone = await waitFor(() => {
    const snapshot = handoff()
    return snapshot.revision > beforeUndoRevision && snapshot.operations.some(edit => edit.id === v1.id) &&
      !snapshot.operations.some(edit => edit.id === v2.id) && snapshot
  }, 'Panel Undo was not durably acknowledged')
  const { revision } = undone
  record('normal Edits Undo restored the prior saved gap and kept the Calendar draft', { revision, restored: v1.id, removed: v2.id })
  await panel('#design-tab', true)
  for (const fault of ['save', 'detach', 'replace sheet']) {
    await worker.evaluate(value => { globalThis.a1Fault = value }, fault)
    await enter('gap', 23)
    await waitFor(() => events.some(row => row.fault === fault && row.pathReached && row.faultConfirmed), fault + ' missed the named boundary')
    if (fault === 'save') {
      await expectValues(page, sharedGap, 'gap', '23px', gapCount)
      await externalRuleUpdate(sharedGap, 'padding-right', '19px')
      await expectValues(page, sharedGap, 'padding-right', '19px', gapCount)
      await worker.evaluate(() => globalThis.a1ResumeSave())
    }
    await waitFor(async () => (await panel('#status'))?.error, 'No visible error for ' + fault)
    await expectValues(page, sharedGap, 'gap', fault === 'replace sheet' ? '10px' : '21px', gapCount)
    if (fault === 'save') await expectValues(page, sharedGap, 'padding-right', '19px', gapCount)
    assert.equal(handoff().revision, revision)
    record('normal control fault preserved pending work', { fault, revision, notice: (await panel('#status')).text,
      ...(fault === 'save' ? { visibleBeforeRejection: '23px', unrelatedLaterEditKept: 'padding-right: 19px' } : {}) })
    await page.reload()
    await expectValues(page, sharedGap, 'gap', '21px', gapCount)
    await select(page.locator(sharedGap).first(), 'gap', { x: 8, y: 8 })
  }
  await page.screenshot({ path: join(evidence, '09-gap-fault-return.png') })
  await refuseExternalUndo(gapCount, revision, false)
  await cascadeNegative(title, revision)
}

async function refuseExternalUndo(gapCount, revision, requireTarget) {
  await panel('#edits-tab', true)
  await externalRuleUpdate(sharedGap, 'gap', '24px')
  await expectValues(page, sharedGap, 'gap', '24px', gapCount)
  const traceStart = events.length
  await panel('#undo', true)
  await waitFor(async () => (await panel('#status'))?.error, 'Undo accepted an external edit to the same declaration')
  await expectValues(page, sharedGap, 'gap', '24px', gapCount)
  assert.equal(handoff().revision, revision)
  const trace = events.slice(traceStart)
  const targetGuardReached = trace.some(row => row.method === 'CSS.getMatchedStylesForNode' && row.rules?.some(rule =>
    rule.selector === sharedGap && rule.declarations.some(decl => decl.range && decl.value === '24px')))
  assert.ok(!trace.some(row => row.method === 'CSS.setStyleTexts'), 'Conflict altered a live declaration')
  if (requireTarget) assert.ok(targetGuardReached, 'Undo declined elsewhere before rechecking the target declaration')
  record(targetGuardReached ? 'Undo rechecked and refused the externally changed target declaration' :
    'Undo refused before rechecking its target with another active draft', { revision, externalValue: '24px', targetGuardReached, notice: (await panel('#status')).text })
}

async function isolatedUndoConflict() {
  const gapCount = await page.locator(sharedGap).count()
  await expectValues(page, sharedGap, 'gap', '10px', gapCount)
  await select(page.locator(sharedGap).first(), 'gap', { x: 8, y: 8 })
  const savedGap = await saved(page, sharedGap, 'gap', 21, gapCount)
  const { revision } = handoff()
  await refuseExternalUndo(gapCount, revision, true)
  assert.deepEqual(handoff().operations.map(edit => edit.id), [savedGap.id])
}

async function externalRuleUpdate(selector, property, value) {
  const updated = await page.evaluate(({ selector, property, value }) => {
    const sheet = document.querySelector('style[data-vite-dev-id$="/src/index.css"]')?.sheet
    const rule = [...(sheet?.cssRules ?? [])].find(rule => rule.selectorText === selector)
    rule?.style.setProperty(property, value)
    return rule?.style.getPropertyValue(property)
  }, { selector, property, value })
  assert.equal(updated, value)
}

async function cascadeNegative(title, revision) {
  await title.evaluate(node => { node.style.font = '20px sans-serif' })
  await expectValues(page, calendar, 'font-size', '20px', 1)
  await title.click({ modifiers: ['Meta'] })
  await panel('#design-tab', true)
  await chooseShared()
  const writes = events.filter(row => row.method === 'CSS.setStyleTexts').length
  await enter('font-size', 25)
  await waitFor(async () => (await panel('#status'))?.error, 'Expected explicit conflicting cascade refusal')
  await expectValues(page, calendar, 'font-size', '20px', 1)
  assert.equal(handoff().revision, revision)
  assert.equal(events.filter(row => row.method === 'CSS.setStyleTexts').length, writes)
  record('live inline font shorthand blocks an ambiguous shared font-size save', { revision, notice: (await panel('#status')).text, writes })
}

async function flowWitness() {
  const view = page.frameLocator('#app-preview')
  await page.locator('#app-preview[data-inspector-document]').waitFor()
  await heading(view, 'Personal operating system').waitFor()
  const external = await context.newPage()
  await external.goto(origin)
  await expectValues(external, dashboard, 'font-size', '12px', 4)
  await page.bringToFront()
  const peers = values(await styles(view.locator(dashPeers), 'font-size'))
  await select(view.getByText('completed today', { exact: true }), 'font-size')
  await saved(view, dashboard, 'font-size', 13, 4, dashPeers, peers)
  await expectValues(external, dashboard, 'font-size', '12px', 4)
  await page.screenshot({ path: join(evidence, '03-flow-frame.png') })
  record('installed Flow canvas mutated only its authorized live app frame', { alias: external.url(), externalBaseline: '12px', view: 'same-origin #app-preview' })
  await external.close()
}

try {
  assert.equal(git('rev-parse', 'HEAD'), basis)
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(await listen(8788), false, 'Tasker API port is occupied')
  start('public Tasker API', [join(app, 'node_modules/wrangler/bin/wrangler.js'), 'pages', 'dev', 'public', '--ip', '127.0.0.1', '--port', '8788'], app)
  const capture = join(root, 'flow-capture')
  if (trial === 'flow') {
    await mkdir(capture)
    start('public Tasker Flow', [join(repo, 'scripts/flow/serve.mjs'), '--source', app, String(appPort), capture], app)
  } else start('public Tasker Vite', [join(app, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(appPort), '--strictPort'], app)
  await waitFor(() => fetch(origin + '/api/sections').then(response => response.ok, () => false), 'Tasker regular start did not finish', 45000)
  record('unchanged public Tasker with ordinary test data', { basis, app, origin, helperPort, rows: await seed(origin) })
  assert.equal(cli('bind', String(appPort), app).source, app)
  start('paired helper', [join(repo, 'local-helper.mjs'), helperState, 'serve'], repo)
  await waitFor(() => listen(helperPort), 'Local helper did not start')
  if (trial === 'flow') {
    const { stdout } = await exec(process.execPath, ['scripts/flow/map.mjs', app, origin, capture], { cwd: repo, timeout: 180000 })
    record('ordinary Inspector Flow capture prepared without source annotation', { stdout, capture })
    await open(trial, origin + '/__inspector-flow/?page=/&editor=extension')
    await flowWitness()
  } else {
    await open(trial)
    if (trial === 'primary') await lifecycle()
    else if (trial === 'conflict') await isolatedUndoConflict()
    else await spacingAndFaults()
  }
  assert.equal(git('status', '--porcelain'), '')
} catch (error) {
  const scope = page && worker ? await panel('#prepared-scope').catch(() => null) : null
  const notice = page && worker ? await panel('#status').catch(() => null) : null
  record('first failure', { error: error.stack ?? error.message, scope, notice, processOutput: services.log() })
  if (page) await page.screenshot({ path: join(evidence, 'first-failure.png') }).catch(() => {})
  process.exitCode = 1
} finally {
  await context?.close().catch(() => {})
  await services.close()
  await waitFor(async () => (await Promise.all(portList.map(listen))).every(open => !open), 'Owned process remains listening')
  record('owned processes and ports closed', { ports: portList })
  await writeFile(join(evidence, 'events.json'), JSON.stringify(events, null, 2) + '\n')
}
