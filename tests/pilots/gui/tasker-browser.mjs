import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

export async function openInspector(repo, evidence, origin, helperPort, helperState, name) {
  const extension = join(repo, 'dist/extension')
  const context = await chromium.launchPersistentContext(join(evidence, 'profiles', name), {
    headless: true, channel: 'chromium',
    ...(process.env.INSPECTOR_BROWSER ? { executablePath: process.env.INSPECTOR_BROWSER } : {}),
    viewport: { width: 1440, height: 980 },
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension,
      '--enable-unsafe-extension-debugging', '--use-mock-keychain', '--no-first-run', '--no-default-browser-check'],
  })
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
    const id = new URL(worker.url()).host
    const settings = await context.newPage()
    await settings.goto('chrome-extension://' + id + '/settings.html')
    await settings.locator('#port').fill(String(helperPort))
    await settings.locator('#key').fill((await readFile(join(helperState, 'pairing-key'), 'utf8')).trim())
    await settings.locator('#connect').click()
    await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor({ timeout: 6000 })
    await settings.close()
    const page = context.pages()[0] ?? await context.newPage()
    page.setDefaultTimeout(12000)
    const url = new URL('/__inspector-flow/', origin)
    url.searchParams.set('page', '/#/calendar')
    url.searchParams.set('editor', 'extension')
    await page.goto(url.href)
    const cdp = await context.browser().newBrowserCDPSession()
    let chrome
    try {
      chrome = (await cdp.send('Browser.getVersion')).product
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
      const targetId = targetInfos.find(target => target.url === page.url())?.targetId
      assert.ok(targetId, 'Expected the installed workspace tab')
      await cdp.send('Extensions.triggerAction', { id, targetId })
    } finally { await cdp.detach() }
    await page.locator('#app-preview[data-inspector-document]').waitFor({ state: 'attached' })
    const frame = page.frameLocator('#app-preview')
    const panel = page.getByRole('region', { name: 'Source alternatives' })
    const openPanel = () => page.getByRole('button', { name: 'Alternatives', exact: true }).click()
    const title = frame.locator('.calendar-monthbar__title')
    await title.waitFor()
    return { context, page, frame, panel, title, chrome, openPanel }
  } catch (error) { await context.close(); throw error }
}
