// Read the actual event and the document receiving it. No selection, route,
// source, or journal state is supplied by the observer.
export async function observeSavedRoute(page) {
  const loads = []
  const collectLoad = async response => {
    try {
      if (!response.url().endsWith('/workspace-inspector') || response.request().postDataJSON()?.type !== 'load') return
      loads.push({ request: response.request().postData(), response: await response.text(), url: response.url() })
    } catch { /* A navigated document may close its network stream. */ }
  }
  page.on('response', collectLoad)
  await page.evaluate(() => {
    const trace = []
    const dock = document.querySelector('#localhost-inspector-dock')
    const events = ['open-inspector-edit-route', 'inspector-edit-route-unavailable']
    const record = event => {
      const frame = document.querySelector('#app-preview')
      const doc = frame?.contentDocument
      const entry = { type: event.type, detail: event.detail, shell: location.href, controller: doc?.documentURI,
        generation: doc?.defaultView?.localhostInspectorGeneration?.(), frameDocument: frame?.dataset.inspectorDocument }
      trace.push(entry)
      queueMicrotask(() => { entry.handled = event.defaultPrevented })
    }
    for (const type of events) dock.addEventListener(type, record, { capture: true, passive: true })
    window.publicStudioStopRouteObservation = () => {
      for (const type of events) dock.removeEventListener(type, record, true)
      delete window.publicStudioStopRouteObservation
      return trace
    }
  })
  return async () => {
    page.off('response', collectLoad)
    const events = await page.evaluate(() => window.publicStudioStopRouteObservation?.())
    return { events, loads }
  }
}
