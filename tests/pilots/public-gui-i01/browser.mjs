import assert from 'node:assert/strict'
import { readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { profileProcesses, until } from './host.mjs'

export async function launch(profile, extension) {
  return chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, chromiumSandbox: true, timeout: 16_000,
    colorScheme: 'light', viewport: { width: 1480, height: 1024 },
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--enable-unsafe-extension-debugging', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check'],
  })
}

export async function browserIdentity(context, profile) {
  const browserSession = await context.browser().newBrowserCDPSession()
  try {
    const [pid] = await until(async () => {
      const matches = await profileProcesses(profile)
      return matches.length && matches
    }, 'Chromium profile process was not found')
    const argv = (await readFile('/proc/' + pid + '/cmdline', 'utf8')).split('\0')
    assert.ok(!argv.includes('--no-sandbox'), 'Chromium must run with its sandbox')
    return { ...await browserSession.send('Browser.getVersion'), profile, pid, executable: await readlink('/proc/' + pid + '/exe'),
      cwd: await readlink('/proc/' + pid + '/cwd'), stop: 'Playwright persistent context.close()' }
  } finally { await browserSession.detach() }
}

export async function pair(context, helperState) {
  const worker = context.serviceWorkers().find(item => item.url().endsWith('/worker.js')) ??
    await context.waitForEvent('serviceworker', { predicate: item => item.url().endsWith('/worker.js'), timeout: 12_000 })
  const id = new URL(worker.url()).host
  const key = (await readFile(join(helperState, 'pairing-key'), 'utf8')).trim()
  const settings = await context.newPage()
  try {
    await settings.goto('chrome-extension://' + id + '/settings.html')
    await settings.locator('#key').fill(key)
    await settings.locator('#connect').click()
    await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor({ timeout: 8000 })
  } catch (error) {
    throw Error(error.message.replaceAll(key, '[redacted]'))
  } finally { await settings.close() }
  return { worker, id }
}

export async function attach(context, page, extensionId) {
  const session = await context.browser().newBrowserCDPSession()
  try {
    const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = targetInfos.find(candidate => candidate.url === page.url())
    assert.ok(tab, 'Studio is open in a Chrome tab')
    await session.send('Extensions.triggerAction', { id: extensionId, targetId: tab.targetId })
  } finally { await session.detach() }
}

export async function readAttachment(worker, page) {
  return worker.evaluate(async url => {
    const tabs = await chrome.tabs.query({ url: new URL(url).origin + '/*' })
    const tab = tabs.find(candidate => candidate.url === url)
    if (!tab) throw Error('Studio tab missing from the mounted loopback origin')
    const values = await chrome.storage.session.get(['tab:' + tab.id, 'flow:' + tab.id])
    return { tabId: tab.id, origin: values['tab:' + tab.id], documentId: values['flow:' + tab.id] }
  }, page.url())
}

export async function clickPanel(worker, page, tabId, selector) {
  // Only measure the hidden Inspector control here. The browser performs the real click.
  const point = await until(() => worker.evaluate(async ({ tabId, selector }) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: selector => {
      const host = document.querySelector('#localhost-inspector-dock #localhost-inspector')
      const control = host && chrome.dom.openOrClosedShadowRoot(host).querySelector(selector)
      if (!control || control.disabled || control.readOnly || !control.getClientRects().length) return null
      control.scrollIntoView({ block: 'nearest' })
      const { x, y, width, height } = control.getBoundingClientRect()
      return { x: x + width / 2, y: y + height / 2 }
    }, args: [selector] })
    return result
  }, { tabId, selector }), 'Unavailable installed Inspector control ' + selector)
  await page.mouse.click(point.x, point.y)
}
