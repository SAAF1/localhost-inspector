import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'

let queue = Promise.resolve()

async function captureNow({ origin, mapRoot, route, frameId }) {
  const map = JSON.parse(await readFile(join(mapRoot, 'map.json'), 'utf8'))
  const frames = (map.frames ?? []).filter(frame =>
    (frameId && frame.id === frameId) || (!frameId && route && frame.route === route),
  )
  if (!frames.length) return []
  const viewport = map.viewport ?? { width: 1280, height: 800 }
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.INSPECTOR_BROWSER ? { executablePath: process.env.INSPECTOR_BROWSER } : {}),
  })
  const updated = []
  try {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2 })
    const page = await context.newPage()
    for (const frame of frames) {
      if (!frame.image || !/^frame-\d+\.png$/.test(frame.image)) continue
      const targetUrl = new URL(frame.route || '/', origin).href
      await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 15_000 }).catch(() => {})
      await page.waitForTimeout(250)
      const bytes = await page.screenshot({ type: 'png' })
      const base = frame.image.replace(/\.png$/, '')
      const targets = [frame.image, `${base}-desktop.webp`, `${base}-desktop-2x.webp`]
      await Promise.all(targets.map(name => writeFile(join(mapRoot, name), bytes)))
      updated.push(frame.id)
    }
  } finally {
    await browser.close()
  }
  return updated
}

export function recaptureFrame(options) {
  const run = queue.catch(() => {}).then(() => captureNow(options))
  queue = run.catch(() => {})
  return run
}
