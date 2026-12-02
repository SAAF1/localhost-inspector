import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium } from 'playwright'
import { capture, verifyCaptureState } from './capture-previews.mjs'
import { locateTrigger } from './discover.mjs'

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
    const encoderContext = await browser.newContext({ viewport })
    const encoder = await encoderContext.newPage()
    const byTheme = Map.groupBy(frames, frame => (frame.theme === 'dark' ? 'dark' : 'light'))
    for (const [theme, themedFrames] of byTheme) {
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: 2,
        colorScheme: theme,
        reducedMotion: 'reduce',
      })
      const page = await context.newPage()
      try {
        for (const frame of themedFrames) {
          if (!frame.image || !/^frame-\d+\.png$/.test(frame.image)) continue
          if (frame.kind === 'component-matrix' || frame.edgeState) continue
          try {
            const targetUrl = new URL(frame.route || '/', origin).href
            const response = await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 15_000 })
            if (response && response.status() >= 400) continue
            if (theme === 'dark') {
              await page.evaluate(() => {
                document.documentElement.classList.add('dark')
                document.documentElement.dataset.theme = 'dark'
              })
            }
            for (const step of frame.steps ?? []) {
              const trigger = locateTrigger(page, step)
              await trigger.waitFor({ state: 'visible', timeout: 3000 })
              await trigger.click({ timeout: 3000 })
            }
            const deadline = Date.now() + 1500
            let verified = false
            while (Date.now() < deadline) {
              if (await verifyCaptureState(page, frame, origin)) { verified = true; break }
              await pause(40)
            }
            if (!verified) continue
            const base = frame.image.replace(/\.png$/, '')
            const png = await page.screenshot({ type: 'png', animations: 'disabled', timeout: 5000 })
            await capture(page, encoder, mapRoot, `${base}-desktop.webp`, undefined, frame.thumb)
            const pngPath = join(mapRoot, frame.image)
            await writeFile(pngPath + '.tmp', png)
            await rename(pngPath + '.tmp', pngPath)
            updated.push(frame.id)
          } catch {
            // Preserve the previous verified screenshot when the state cannot be reproduced.
          }
        }
      } finally {
        await context.close()
      }
    }
    await encoderContext.close()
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
