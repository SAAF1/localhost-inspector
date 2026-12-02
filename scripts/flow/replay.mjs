import { flowRoute, observePage, observeSurfaces } from './page-state.mjs'

let lastObservedLoadMs = 0

export function waitFor(read, current, changedDocument, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    const end = performance.now() + timeoutMs
    let observed, observer, timer, nextPaint
    function cleanup() {
      observer?.disconnect()
      clearTimeout(timer)
      cancelAnimationFrame(nextPaint)
    }
    function check() {
      clearTimeout(timer)
      cancelAnimationFrame(nextPaint)
      nextPaint = null
      try {
        if (!current() || performance.now() >= end) throw Error('State unavailable')
        const result = read()
        if (result) { cleanup(); resolve(result); return }
        const doc = changedDocument?.()
        if (doc && doc !== observed) {
          observer?.disconnect()
          observed = doc
          observer = new MutationObserver(() => { nextPaint ??= requestAnimationFrame(check) })
          observer.observe(doc, { childList: true, subtree: true, attributes: true, characterData: true })
        }
      } catch (error) { cleanup(); reject(error); return }
      // Navigation replaces the document. Styles and timers can change a
      // checkpoint without any DOM mutation, including in a background tab.
      timer = setTimeout(check, 25)
    }
    check()
  })
}

export function findControl(doc, step) {
  return observePage(doc, 'control', step)
}

export function openControl(control) {
  const view = control.ownerDocument.defaultView
  const events = { bubbles: true, cancelable: true, composed: true, button: 0, view }
  // Some tabs and popovers open on press rather than click.
  control.dispatchEvent(new view.PointerEvent('pointerdown', { ...events, pointerType: 'mouse', isPrimary: true, buttons: 1 }))
  control.dispatchEvent(new view.MouseEvent('mousedown', { ...events, buttons: 1 }))
  control.click()
}

export function matchesCheckpoint(doc, frame, surfaces) {
  if (frame.kind === 'component-matrix') return Boolean(doc.defaultView?.__liComponentMatrixReady)
  if (frame.heading && observePage(doc, 'heading') !== frame.heading) return false
  if (!frame.checkpoint.length) return true
  const version = frame.checkpointVersion ?? 1
  const currentSurfaces = version >= 2 ? observeSurfaces(doc, version) : (surfaces ?? observeSurfaces(doc, 1))
  return frame.checkpoint.every(check => currentSurfaces.some(item => item.role === check.role && item.label === check.label))
}

export async function replayFrame(app, frame, current) {
  const loadStart = performance.now()
  const loadTimeout = Math.max(4500, Math.min(12000, lastObservedLoadMs ? Math.round(lastObservedLoadMs * 2.5) : 7000))
  let lastRoute = null
  let doc
  try {
    doc = await waitFor(() => {
      const loaded = app.contentDocument
      if (!loaded || loaded.readyState === 'loading') return false
      const actual = flowRoute(loaded.location)
      if (loaded.body?.innerText.trim()) lastRoute = actual
      return actual === frame.route && loaded.body?.innerText.trim() && loaded
    }, current, () => app.contentDocument, loadTimeout)
    lastObservedLoadMs = Math.max(lastObservedLoadMs * 0.5, performance.now() - loadStart)
  } catch (error) {
    if (lastRoute && lastRoute !== frame.route) {
      error.stage = 'redirect'
      error.actualRoute = lastRoute
    } else {
      error.stage = 'load'
    }
    throw error
  }
  const routeStillMatches = () => {
    if (doc !== app.contentDocument) return false
    const actual = flowRoute(doc.location)
    if (actual !== frame.route) {
      const err = Error('Redirected to ' + actual)
      err.stage = 'redirect'
      err.actualRoute = actual
      throw err
    }
    return true
  }
  for (const step of frame.steps) {
    let control
    try {
      control = await waitFor(() => routeStillMatches() && findControl(doc, step), current, () => doc)
    } catch (error) {
      if (!error.stage) {
        error.stage = 'control'
        error.controlLabel = step.label
      }
      throw error
    }
    openControl(control)
  }
  try {
    const checkpointTimeout = frame.kind === 'component-matrix' ? 25000 : 4500
    await waitFor(() => routeStillMatches() && matchesCheckpoint(doc, frame), current, () => doc, checkpointTimeout)
  } catch (error) {
    if (!error.stage) error.stage = 'checkpoint'
    throw error
  }
  for (const animation of doc.getAnimations()) {
    if (animation.playState === 'running' && animation.playbackRate > 0 &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish()
  }
  return doc
}
