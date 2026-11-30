// Adapted from Onlook v1 CSSManager at 423e2e924366419e418ee049093872d535eea41a.
// Inspector qualifies the actual app nodes and owns commit and sheet lifetime.
;(() => {
  const ui = window.LocalhostInspector
  const marker = 'data-li-onlook-source'
  const propertyName = 'border-radius'
  const html = 'http://www.w3.org/1999/xhtml'
  const sheets = new WeakMap()
  const isSite = value => typeof value === 'string' && /^onlook-[a-f0-9]{20}$/.test(value)
  const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  const radius = /^rounded(?:-(?:2xs|xs|sm|md|lg|xl|[2-9]xl|none|full|\[(?:0|\d+(?:\.\d+)?px)\]))?$/
  const supportsValue = value => typeof value === 'string' && /^\d{1,3}(?:\.\d{1,3})?px$/.test(value) &&
    CSS.supports(propertyName, value)
  const blocked = (status, reason) => ({ status, reason })

  function readOwner(node) {
    let data
    try {
      data = JSON.parse(node.getAttribute(marker))
    } catch {
      return blocked('stale', 'This element no longer has a valid shared radius owner. Select it again.')
    }
    if (!isSite(data?.site) || !digest(data.revision) || !digest(data.sourceRoot) ||
        typeof data.file !== 'string' || data.tag !== node.localName ||
        node.getAttribute('data-oid') !== data.site.slice(7) || node.getAttribute('data-li-revision') !== data.revision) {
      return blocked('stale', 'This element no longer matches its shared radius source. Select it again.')
    }
    if (typeof data.reason === 'string') return blocked('unsupported', data.reason)
    if (typeof data.className !== 'string' || typeof data.utility !== 'string' || !radius.test(data.utility) ||
        !data.className.split(/\s+/).includes(data.utility) || data.className !== node.getAttribute('class')) {
      return blocked('stale', 'The mounted class differs from its authored class. Select the current source owner.')
    }
    if (node.namespaceURI !== html || [...node.style].some(name => name === 'all' || /^border-.*radius$/.test(name))) {
      return blocked('unsupported', 'The mounted element has a conflicting radius style or is outside the HTML app.')
    }
    const { site, revision, file, tag, className, utility, sourceRoot } = data
    return { status: 'supported', owner: { site, revision, file, tag, className, utility, sourceRoot } }
  }

  function sameOwner(a, b) {
    return a?.site === b?.site && a?.file === b?.file && a?.sourceRoot === b?.sourceRoot &&
      a?.revision === b?.revision && a?.tag === b?.tag && a?.className === b?.className && a?.utility === b?.utility
  }

  function resolve(owner, property, doc = document) {
    if (property !== propertyName || !isSite(owner?.site)) return blocked('unsupported', 'Select a shared radius owner.')
    const members = [...doc.querySelectorAll(`[data-oid="${owner.site.slice(7)}"]`)]
    if (!members.length) return blocked('unmounted', 'The shared radius owner is still waiting for its app view.')
    const proofs = members.map(readOwner)
    if (proofs.every(proof => proof.status === 'supported' && sameOwner(owner, proof.owner))) {
      const file = owner.file.split('/').at(-1)
      return { status: 'supported', owner, members, label: `${owner.tag} in ${file}` }
    }
    if (proofs.every(proof => proof.status === 'supported' && sameOwner(proofs[0].owner, proof.owner))) {
      return blocked('stale', 'The shared radius source was updated. Review its saved intent against the current app.')
    }
    return blocked('ambiguous', 'The mounted uses disagree about their shared radius owner. Select it after the app updates.')
  }

  function qualify(node, property) {
    if (property !== propertyName || !node?.hasAttribute) return null
    if (!node.hasAttribute(marker)) {
      if (node.parentElement?.closest(`[${marker}]`))
        return blocked('unsupported', 'Select Parent to reach the element that owns the shared corners.')
      return null
    }
    const doc = node.ownerDocument
    if (!node.isConnected || node.getRootNode() !== doc)
      return blocked('stale', 'Select an element in the current app view.')
    const proof = readOwner(node)
    if (proof.status !== 'supported') return proof
    const cohort = resolve(proof.owner, property, doc)
    if (cohort.status !== 'supported' || cohort.members.includes(node)) return cohort
    return blocked('ambiguous', 'The selection is outside its shared radius group.')
  }

  function project(doc, records) {
    const rules = new Map()
    const outcomes = records.map(({ authoredOwner, property, requested }) => {
      if (!supportsValue(requested)) return blocked('unsupported', 'Enter a shared corner radius from 0 to 999.999px.')
      const result = resolve(authoredOwner, property, doc)
      if (result.status !== 'supported') return result
      const { site, revision, className, utility } = result.owner
      // The layer matches Tailwind v4. The extra OID specificity lets the
      // preview survive equivalent utility CSS reinserted by the app's HMR.
      const selector = `[data-oid="${site.slice(7)}"]:where([data-li-revision="${revision}"][class="${CSS.escape(className)}"]).${CSS.escape(utility)}`
      rules.set(selector, `${selector}{${propertyName}:${requested}}`)
      return result
    })
    let sheet = sheets.get(doc)
    if (!rules.size) {
      sheet?.remove()
      sheets.delete(doc)
      return outcomes
    }
    if (!sheet?.isConnected) {
      sheet = doc.createElement('style')
      sheet.setAttribute('data-li-onlook-runtime', 'onlook-v1')
      doc.head.appendChild(sheet)
      sheets.set(doc, sheet)
    }
    const css = `@layer utilities {${[...rules.values()].join('')}}`
    if (sheet.textContent !== css) sheet.textContent = css
    return outcomes
  }

  // Tailwind v4 named radii use theme variables. Resolve these in the
  // rendered project's CSS context, including rem, em, calc and overrides.
  function themeRadius(scope, baseline) {
    const suffix = /^rounded-(2xs|xs|sm|md|lg|xl|[2-9]xl)$/.exec(scope.owner.utility)?.[1]
    if (!suffix) return null
    const variable = '--radius-' + suffix
    const doc = scope.members[0].ownerDocument
    const probe = doc.createElement('span')
    probe.setAttribute('aria-hidden', 'true')
    probe.style.cssText = 'all:initial!important;position:fixed!important;visibility:hidden!important;pointer-events:none!important'
    doc.body.append(probe)
    try {
      for (const member of scope.members) {
        const style = doc.defaultView.getComputedStyle(member)
        const definition = style.getPropertyValue(variable).trim()
        if (!definition || !CSS.supports(propertyName, definition)) return null
        probe.style.setProperty('font-size', style.fontSize, 'important')
        probe.style.setProperty(propertyName, definition, 'important')
        if (doc.defaultView.getComputedStyle(probe).getPropertyValue(propertyName) !== baseline) return null
      }
      return { variable, pixels: baseline }
    } finally { probe.remove() }
  }

  ui.onlookPreview = { qualify, resolve, project, sameOwner, supportsValue, themeRadius }
})()
