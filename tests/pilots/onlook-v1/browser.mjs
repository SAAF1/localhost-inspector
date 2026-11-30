import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

export const viewport = { width: 1400, height: 980 }

export async function until(check, description) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(50)
  }
  throw Error(description)
}

export async function installedBrowser(extension, profile, state, helperPort, origin) {
  const context = await chromium.launchPersistentContext(profile, {
    headless: true, channel: 'chromium', chromiumSandbox: true, timeout: 12_000, viewport,
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--enable-unsafe-extension-debugging', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check'],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12_000 })
    const id = new URL(worker.url()).host
    const settings = await context.newPage()
    await settings.goto(`chrome-extension://${id}/settings.html`)
    await settings.locator('#port').fill(String(helperPort))
    await settings.locator('#key').fill((await readFile(join(state, 'pairing-key'), 'utf8')).trim())
    await settings.locator('#connect').click()
    await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor()
    await settings.close()
    const page = context.pages()[0] ?? await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(origin + '/apps')
    await page.getByRole('heading', { name: 'App Integrations' }).waitFor()
    const session = await context.browser().newBrowserCDPSession()
    let version
    try {
      version = (await session.send('Browser.getVersion')).product
      const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] })
      const tab = targetInfos.find(target => target.url === page.url())
      assert.ok(tab, 'The ordinary app tab is available to the installed extension action')
      await session.send('Extensions.triggerAction', { id, targetId: tab.targetId })
    } finally { await session.detach() }
    await page.locator('#localhost-inspector').waitFor({ state: 'attached' })
    const panel = async selector => worker.evaluate(async ({ url, selector }) => {
      // Observe the closed shadow root opened by the installed extension. All
      // clicks, keyboard input and extension actions are real browser input.
      const [tab] = await chrome.tabs.query({ url })
      if (!tab) return null
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: selector => {
          const host = document.querySelector('#localhost-inspector')
          const control = host && chrome.dom.openOrClosedShadowRoot(host)?.querySelector(selector)
          if (!control) return null
          const {x, y, width, height} = control.getBoundingClientRect()
          return { point: width && height && !control.disabled && !control.readOnly && control.getAttribute('aria-disabled') !== 'true'
            ? { x: x + width / 2, y: y + height / 2 } : null, text: control.textContent.trim(), value: control.value }
        },
        args: [selector],
      })
      return result
    }, { url: page.url(), selector })
    async function click(selector) {
      const point = await until(async () => (await panel(selector))?.point, 'Unavailable control: ' + selector)
      await page.mouse.click(point.x, point.y)
    }
    async function edit(locator, field, value) {
      await locator.click({ modifiers: ['Meta'], position: { x: 5, y: 5 } })
      const selector = '#control-' + field
      await click(selector)
      await page.keyboard.press('Control+a')
      await page.keyboard.type(String(value))
      assert.equal((await panel(selector)).value, String(value))
      const startedAt = new Date().toISOString()
      const startedMs = performance.now()
      await page.keyboard.press('Enter')
      return { startedAt, startedMs }
    }
    return { context, page, click, edit, panel, version }
  } catch (error) {
    await context.close()
    throw error
  }
}

export function cards(page) {
  return page.locator('main li').filter({ has: page.getByRole('heading', { level: 2 }) })
}

export function snapshot(page) {
  return cards(page).evaluateAll(nodes => {
    const radius = node => getComputedStyle(node).borderRadius
    return {
      cards: nodes.map(node => ({ name: node.querySelector('h2').textContent.trim(), radius: radius(node),
        className: node.className, oid: node.getAttribute('data-oid'), inline: node.style.borderRadius })),
      logoRadii: nodes.map(node => radius(node.querySelector('div > div'))),
      donorStyle: document.querySelector('style[data-li-onlook-runtime="onlook-v1"]')?.textContent ?? null,
      markers: document.querySelectorAll('[data-li-onlook-source]').length,
    }
  })
}

export async function observeOrdinary(origin) {
  const browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true, headless: true })
  try {
    const page = await browser.newPage({ viewport })
    await page.goto(origin + '/apps')
    await page.getByRole('heading', { name: 'App Integrations' }).waitFor()
    return await snapshot(page)
  } finally { await browser.close() }
}
