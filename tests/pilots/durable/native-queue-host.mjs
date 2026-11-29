import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

export async function waitFor(check, message, timeout = 10000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(100)
  }
  throw Error(message)
}

export async function availablePort() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise(resolve => listener.close(resolve))
  return port
}

export function processOwner() {
  const services = []
  const start = (label, args, { cwd, env = process.env }) => {
    const child = spawn(process.execPath, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const service = { label, child, output: '' }
    services.push(service)
    const append = data => { service.output = (service.output + data).slice(-3500) }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.on('error', append)
    return service
  }
  const log = () => services.map(({ label, output }) => ({ label, output }))
  async function close() {
    for (const { child, label } of [...services].reverse()) {
      if (!child.pid) continue
      const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : once(child, 'exit')
      const signal = name => {
        try { process.kill(-child.pid, name) }
        catch (error) { if (error.code !== 'ESRCH') throw error }
      }
      signal('SIGTERM')
      if (!await Promise.race([exited.then(() => true), delay(2500, false, { ref: false })])) {
        signal('SIGKILL')
        await exited
        throw Error(label + ' required forced cleanup')
      }
    }
  }
  return { start, close, log }
}

// Same persistent Chromium extension action mechanism as scripts/studio-browser.mjs.
// The branch pilot points it at the built artifact and keeps the Linux browser sandbox enabled.
export async function openInstalled(repo, dir, profile, record, resume) {
  const studio = JSON.parse(await readFile(join(dir, 'studio.json'), 'utf8'))
  const version = studio.versions.find(item => item.id === 'a')
  const extension = join(repo, 'dist', 'extension')
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, chromiumSandbox: true,
    viewport: { width: 1560, height: 1000 }, timeout: 15000,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--enable-unsafe-extension-debugging',
      '--use-mock-keychain',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  })
  let key
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12000 })
    const id = new URL(worker.url()).host
    const settings = await context.newPage()
    await settings.goto('chrome-extension://' + id + '/settings.html')
    key = (await readFile(join(dir, 'helper', 'pairing-key'), 'utf8')).trim()
    await settings.locator('#port').fill(String(studio.helperPort))
    await settings.locator('#key').fill(key)
    await settings.locator('#connect').click()
    await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor()
    await settings.close()

    const entry = new URL(resume ?? '/__inspector-flow/?page=/&editor=extension', version.origin)
    assert.equal(entry.origin, version.origin)
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    await page.goto(entry.href)
    const cdp = await context.browser().newBrowserCDPSession()
    try {
      const { product } = await cdp.send('Browser.getVersion')
      record('installed Chromium', { product, sandbox: true })
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
      const tab = targetInfos.find(target => target.url === page.url())
      assert.ok(tab, 'Studio tab is available through browser action')
      await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId })
    } finally {
      await cdp.detach()
    }
    await page.waitForFunction(() => document.querySelector('#app-preview')?.dataset.inspectorDocument)
    return { context, page, worker, version, studio }
  } catch (error) {
    await context.close()
    const message = error.stack ?? error.message
    throw Error(key ? message.replaceAll(key, '[redacted]') : message)
  }
}

export async function launchOrdinary(origin, check) {
  const browser = await chromium.launch({ channel: 'chromium', chromiumSandbox: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
    await page.goto(origin)
    return await check(page)
  } finally {
    await browser.close()
  }
}
