import assert from 'node:assert/strict'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hash, horizonMs, run, until } from './pilot-installed-runtime.mjs'

async function processIdentity(pid) {
  if (process.platform === 'linux') {
    const root = `/proc/${pid}`
    return { command: (await readFile(join(root, 'cmdline'), 'utf8')).split('\0').filter(Boolean),
      executable: await realpath(join(root, 'exe')) }
  }
  // ps exposes the real command on macOS. Arguments beginning with a flag delimit it.
  const { stdout } = await run('ps', ['-ww', '-p', String(pid), '-o', 'command='])
  const command = stdout.trim().split(/ (?=--)/)
  return { command, executable: await realpath(command[0]) }
}

export async function startInstalledBrowser(repo, trial, record, { restart = false } = {}) {
  const { chromium } = await import(pathToFileURL(join(repo, 'node_modules', 'playwright', 'index.mjs')))
  const extension = await realpath(join(repo, 'dist', 'extension'))
  const context = await chromium.launchPersistentContext(trial.profile, {
    channel: 'chromium', headless: true, chromiumSandbox: true, timeout: 15_000,
    viewport: { width: 1400, height: 980 }, deviceScaleFactor: 1,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--enable-unsafe-extension-debugging', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check'],
  })
  trial.setContext(context)
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: horizonMs })
  const id = new URL(worker.url()).host
  const manifest = await worker.evaluate(() => chrome.runtime.getManifest())
  assert.deepEqual(manifest, JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8')))
  const browser = await context.browser().newBrowserCDPSession()
  try {
    const version = await browser.send('Browser.getVersion')
    const { processInfo } = await browser.send('SystemInfo.getProcessInfo')
    const browserPid = processInfo.find(item => item.type === 'browser')?.id
    assert.ok(browserPid, 'Installed browser PID unavailable')
    const { command, executable } = await processIdentity(browserPid)
    const profilePath = await realpath(command.find(arg => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length))
    assert.equal(profilePath, await realpath(trial.profile))
    const { dev, ino } = await stat(profilePath)
    assert.ok(command.includes(`--load-extension=${extension}`))
    assert.ok(!command.includes('--no-sandbox'))
    record('installed_browser_identity', { restart, version, profileRequested: trial.profile, profilePath,
      profileIdentity: [dev, ino], browserPid, command, executable, extension, extensionId: id, workerUrl: worker.url(), manifest })
  } finally { await browser.detach() }

  if (!restart) {
    const settings = await context.newPage()
    const pairingKey = await trial.key()
    try {
      await settings.goto(`chrome-extension://${id}/settings.html`)
      await settings.locator('#port').fill(String(trial.helperPort))
      await settings.locator('#key').fill(pairingKey)
      await settings.locator('#connect').click()
      await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor({ timeout: horizonMs })
    } catch (error) { throw Error((error.stack ?? error.message).replaceAll(pairingKey, '[redacted]')) }
    finally { await settings.close() }
    record('paired_via_extension_settings', { extensionId: id, helperPort: trial.helperPort })
  }

  const page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(horizonMs)
  const session = await context.newCDPSession(page)
  const responses = new Map()
  page.on('response', response => {
    if (!response.url().startsWith(`${trial.origin}/`)) return
    responses.set(new URL(response.url()).pathname, response.body().then(body => ({
      sha256: hash(body), status: response.status(), fromServiceWorker: response.fromServiceWorker(),
    }), error => ({ error: error.message })))
  })
  await page.goto(trial.origin)
  const tabSession = await context.browser().newBrowserCDPSession()
  let tabId
  try {
    const { targetInfos } = await tabSession.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = targetInfos.find(target => target.url === page.url())
    assert.ok(tab, 'Ordinary app has no matching Chrome tab action target')
    tabId = tab.targetId
    if (!restart || await page.locator('#localhost-inspector').count() === 0) {
      await tabSession.send('Extensions.triggerAction', { id, targetId: tabId })
      record('invoked_real_extension_action', { restart, extensionId: id, tabTargetId: tabId })
    }
  } finally { await tabSession.detach() }
  await page.locator('#localhost-inspector').waitFor({ state: 'attached' })

  async function panel(selector, scroll = false) {
    return worker.evaluate(async ({ url, selector, scroll }) => {
      const [tab] = await chrome.tabs.query({ url })
      if (!tab) return null
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (selector, scroll) => {
          const host = document.querySelector('#localhost-inspector')
          const root = host && chrome.dom.openOrClosedShadowRoot(host)
          const control = root?.querySelector(selector)
          if (!control) return null
          if (scroll) control.scrollIntoView({ block: 'nearest' })
          const { x, y, width, height } = control.getBoundingClientRect()
          return { value: control.value ?? null, focused: root.activeElement === control,
            disabled: Boolean(control.disabled || control.readOnly || control.getAttribute('aria-disabled') === 'true'),
            shown: width > 0 && height > 0, error: control.hasAttribute('data-error'),
            label: control.getAttribute('aria-label'), pressed: control.getAttribute('aria-pressed'),
            className: control.className, text: control.textContent, point: { x: x + width / 2, y: y + height / 2 } }
        }, args: [selector, scroll],
      })
      return result
    }, { url: page.url(), selector, scroll })
  }

  async function clickPanel(selector) {
    const control = await until(async () => {
      const found = await panel(selector, true)
      return found?.shown && !found.disabled && found
    }, 'Inspector UI control unavailable: ' + selector)
    await page.mouse.click(control.point.x, control.point.y)
    return control
  }

  async function frame() {
    const app = await page.evaluate(() => ({
      url: document.URL, route: location.pathname, htmlTitle: document.title, mainHeading: document.querySelector('main h1')?.textContent,
      viewport: [innerWidth, innerHeight], visualViewport: [visualViewport.width, visualViewport.height, visualViewport.scale],
      dpr: devicePixelRatio, rootFont: getComputedStyle(document.body).fontFamily, fonts: document.fonts.status,
      darkPreference: matchMedia('(prefers-color-scheme: dark)').matches,
      currentCategory: document.querySelector('nav button[aria-pressed="true"]')?.textContent ?? null,
      stylesheets: [...document.styleSheets].map(sheet => sheet.href), timeOrigin: performance.timeOrigin,
    }))
    assert.equal(new URL(app.url).origin, trial.origin)
    assert.equal(app.url, page.mainFrame().url())
    const { frameTree } = await session.send('Page.getFrameTree')
    assert.equal(frameTree.frame.url, app.url)
    assert.deepEqual(app.viewport, [1400, 980])
    assert.deepEqual(app.visualViewport, [1400, 980, 1])
    assert.equal(app.dpr, 1)
    const assets = {}
    for (const path of [app.route, '/device.css', '/identity.css']) {
      assets[path] = await responses.get(path)
      assert.deepEqual(assets[path], { sha256: trial.served[path], status: 200, fromServiceWorker: false })
    }
    return { ...app, tabTargetId: tabId, frameId: frameTree.frame.id, loaderId: frameTree.frame.loaderId, assets }
  }

  async function typeFontSize(selector, value) {
    const target = page.locator(selector)
    await target.click({ modifiers: ['Meta'] })
    await clickPanel('#control-font-size')
    assert.equal((await panel('#control-font-size')).focused, true)
    await page.evaluate(selector => {
      globalThis.pilotTiming?.dispose()
      const target = document.querySelector(selector)
      const host = document.querySelector('#localhost-inspector')
      const events = []
      const add = (event, extra) => events.push({ event, monotonic_ms: performance.now(), ...extra })
      const input = event => {
        if (event.isTrusted && event.target === host) add('trusted_input', { browser_event_ms: event.timeStamp, data: event.data })
      }
      const keydown = event => {
        if (event.isTrusted && event.target === host && event.key === 'Enter')
          add('commit_gesture', { browser_event_ms: event.timeStamp })
      }
      const observer = new MutationObserver(() => add('app_style_observed', {
        observed: getComputedStyle(target).fontSize, inline: target.style.getPropertyValue('font-size'),
      }))
      observer.observe(target, { attributes: true, attributeFilter: ['style'] })
      document.addEventListener('input', input, true)
      document.addEventListener('keydown', keydown, true)
      globalThis.pilotTiming = {
        events, timeOrigin: performance.timeOrigin,
        dispose() {
          observer.disconnect()
          document.removeEventListener('input', input, true)
          document.removeEventListener('keydown', keydown, true)
        },
      }
    }, selector)
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
    await page.keyboard.insertText(String(value))
    const entered = await panel('#control-font-size')
    assert.equal(entered.value, String(value))
    assert.equal(entered.focused, true)
    return entered.value
  }

  const timings = () => page.evaluate(() => ({ events: pilotTiming.events, timeOrigin: pilotTiming.timeOrigin }))
  return { page, panel, clickPanel, frame, typeFontSize, timings }
}

// Independent application-document observer. Pure readback and exact truth comparison are separate
// from the driver so negative calibration can exercise the same assertions without product mapping.
export async function appValues(page, targets) {
  return page.evaluate(targets => Object.fromEntries(Object.entries(targets).map(([name, selector]) => {
    const nodes = document.querySelectorAll(selector)
    if (nodes.length !== 1) throw Error(`${name}: expected one app element, found ${nodes.length}`)
    const [node] = nodes
    return [name, { computed: getComputedStyle(node).fontSize, inline: node.style.getPropertyValue('font-size'),
      priority: node.style.getPropertyPriority('font-size'), text: node.textContent.trim() }]
  })), targets)
}

export function mismatches(actual, expected) {
  return Object.entries(expected).flatMap(([name, fields]) => Object.entries(fields).filter(([field, value]) =>
    actual[name]?.[field] !== value).map(([field, value]) => ({ name, field, expected: value, observed: actual[name]?.[field] })))
}
