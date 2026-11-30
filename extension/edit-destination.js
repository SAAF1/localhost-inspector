(() => {
  const ui = window.LocalhostInspector
  ui.editRoute = ({ pathname, search, hash }) => pathname + search + (/^#!?\//.test(hash) ? hash : '')

  // The journal stores keyed digests of query values. Recover an exact URL
  // from the app's links or the current frame's navigation history.
  ui.editRouteAddress = async (savedRoute, readJournalRoute, isCurrent) => {
    if (!savedRoute.startsWith('/') || savedRoute.startsWith('//') || savedRoute.includes('\\')) return null
    if (!savedRoute.includes('?')) return ui.editRoute(new URL(savedRoute, location.origin))
    const withoutQuery = route => route.replace(/\?[^#]*/g, '')
    const base = withoutQuery(savedRoute)
    const candidates = new Set()
    function consider(address) {
      if (!address) return
      const url = new URL(address, location.href)
      const route = ui.editRoute(url)
      if (url.origin === location.origin && withoutQuery(route) === base && route.includes('?')) candidates.add(route)
    }
    for (const address of window.navigation?.entries().slice(-25) ?? []) consider(address.url)
    for (const link of document.querySelectorAll('a[href]')) consider(link.href)
    for (const candidate of [...candidates].slice(0, 25)) {
      if (!isCurrent()) return null
      if (await readJournalRoute(candidate) === savedRoute && isCurrent()) return candidate
    }
    return null
  }
})()
