import assert from 'node:assert/strict'
import { readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { waitFor } from '../durable/native-queue-host.mjs'

export const browserOptions = {
  channel: 'chromium', chromiumSandbox: true, headless: true, timeout: 15_000,
  locale: 'en-US', timezoneId: 'UTC', colorScheme: 'light', viewport: { width: 1280, height: 900 },
}

export async function installed(context, page, state, port) {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12000 })
  const id = new URL(worker.url()).host
  const key = (await readFile(join(state, 'pairing-key'), 'utf8')).trim()
  try {
    const settings = await context.newPage()
    await settings.goto('chrome-extension://' + id + '/settings.html')
    await settings.locator('#port').fill(String(port))
    await settings.locator('#key').fill(key)
    await settings.locator('#connect').click()
    await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor({ timeout: 8000 })
    await settings.close()
  } catch (error) {
    throw Error(error.message.replaceAll(key, '[redacted]'))
  }
  const session = await context.browser().newBrowserCDPSession()
  let version
  try {
    version = (await session.send('Browser.getVersion')).product
    const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = targetInfos.find(target => target.url === page.url())
    assert.ok(tab, 'Ordinary app is open in a browser tab')
    await session.send('Extensions.triggerAction', { id, targetId: tab.targetId })
  } finally { await session.detach() }
  await page.locator('#localhost-inspector').waitFor({ state: 'attached', timeout: 10000 })

  async function panel(selector) {
    return worker.evaluate(async ({ url, selector }) => {
      const [tab] = await chrome.tabs.query({ url })
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: selector => {
          const host = document.querySelector('#localhost-inspector')
          const root = host && chrome.dom.openOrClosedShadowRoot(host)
          const node = root?.querySelector(selector)
          if (!node) return { text: root?.textContent?.slice(-800) }
          const { x, y, width, height } = node.getBoundingClientRect()
          return { point: width && height && !node.disabled && !node.readOnly && node.getAttribute('aria-disabled') !== 'true'
            ? { x: x + width / 2, y: y + height / 2 } : null, text: node.textContent.trim(), value: node.value }
        },
        args: [selector],
      })
      return result
    }, { url: page.url(), selector })
  }
  async function click(selector) {
    let control
    await waitFor(async () => (control = await panel(selector))?.point, 'Unavailable installed control ' + selector)
    await page.mouse.click(control.point.x, control.point.y)
  }
  return { version, panel, click }
}

export async function profileIdentity(context, profile, exec) {
  const session = await context.browser().newBrowserCDPSession()
  try {
    const { product } = await session.send('Browser.getVersion')
    const { stdout } = await exec('ps', ['-eo', 'pid,args'])
    const argument = '--user-data-dir=' + profile
    const pid = Number(stdout.split('\n').find(line => line.includes(argument) && !line.includes('--type='))?.trim().split(/\s+/)[0])
    assert.ok(pid, 'Chromium profile process found')
    const argv = (await readFile('/proc/' + pid + '/cmdline', 'utf8')).split('\0')
    assert.ok(argv.includes(argument) && !argv.includes('--no-sandbox'))
    return { product, profile, pid, cwd: await readlink('/proc/' + pid + '/cwd'), stop: 'browser context close', sandbox: true }
  } finally { await session.detach() }
}

export function ordinaryBrowser(profile) {
  return chromium.launchPersistentContext(profile, browserOptions)
}

export function extensionBrowser(profile, extension) {
  return chromium.launchPersistentContext(profile, { ...browserOptions, args: [
    '--disable-extensions-except=' + extension, '--load-extension=' + extension,
    '--enable-unsafe-extension-debugging', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check',
  ] })
}
