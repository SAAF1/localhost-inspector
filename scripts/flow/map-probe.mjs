// Generic visual readiness, conservative Escape reset, and cross-route shell deduplication.
import { flowRoute, observePage } from './page-state.mjs'

export async function waitForVisualReady(page, maxWaitMs = 1800) {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    const busy = await page.evaluate(() => {
      const visible = el => {
        if (!el || el.closest('[hidden], [inert], [aria-hidden="true"]')) return false
        const r = el.getBoundingClientRect()
        return r.width > 16 && r.height > 8 && getComputedStyle(el).visibility === 'visible'
      }
      const root = document.querySelector('main, [role="main"]') || document.body
      const busySel = '[aria-busy="true"], [role="progressbar"], [data-loading="true"], [data-state="loading"], [data-slot="skeleton"], .animate-pulse, [class*="skeleton" i]'
      const hasBusy = [...root.querySelectorAll(busySel)].some(visible)
      const mainEl = document.querySelector('main, [role="main"]')
      const emptyMain = Boolean(mainEl && mainEl.innerText.trim().length < 8 && document.body.innerText.trim().length > 20)
      return hasBusy || emptyMain
    }).catch(() => false)
    if (!busy) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))).catch(() => {})
}

export async function readThemeFlags(page) {
  return page.evaluate(() => ({
    dark: document.documentElement.classList.contains('dark'),
    dataTheme: document.documentElement.getAttribute('data-theme') || '',
  })).catch(() => ({ dark: false, dataTheme: '' }))
}

export async function matchesBaseline(page, route, baseline) {
  try {
    if (flowRoute(new URL(page.url())) !== route) return false
    const [observed, theme] = await Promise.all([page.evaluate(observePage, 'surfaces'), readThemeFlags(page)])
    if (theme.dark !== baseline.theme.dark || theme.dataTheme !== baseline.theme.dataTheme) return false
    return JSON.stringify(observed.surfaces) === baseline.surfacesKey
  } catch {
    return false
  }
}

export async function tryResetWithEscape(page, route, baseline) {
  if (await matchesBaseline(page, route, baseline)) return true
  await page.keyboard.press('Escape').catch(() => {})
  const deadline = Date.now() + 300
  while (Date.now() < deadline) {
    if (await matchesBaseline(page, route, baseline)) return true
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  return false
}

export function createShellDeduplicator(maxProbesPerControl = 2) {
  const counts = new Map()
  return {
    shouldSkip(trigger) {
      if (!trigger.inShell) return false
      const key = trigger.role + ':' + trigger.label
      return (counts.get(key) ?? 0) >= maxProbesPerControl
    },
    record(trigger) {
      if (!trigger.inShell) return
      const key = trigger.role + ':' + trigger.label
      counts.set(key, (counts.get(key) ?? 0) + 1)
    },
  }
}
