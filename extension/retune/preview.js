;(() => {
  const ui = window.LocalhostInspector
  const { LivePreviewEngine, getStyleSources } = ui.retuneDonor
  let engine, active = new Map()

  function supports(edit) {
    const { part, field, instance, mapping } = edit.prepared
    return !field && !mapping && instance === undefined && part?.depth === 0 &&
      /^[a-f0-9]{32}$/.test(part.id) && /^\.[a-zA-Z_][\w-]*$/.test(part.selector) &&
      /^[a-f0-9]{64}$/.test(part.revision)
  }

  function ownerMatches(edit, node) {
    const { part } = edit.prepared
    if (!node.isConnected || !node.matches(part.selector)) return false
    // A fresh read on the currently mounted member, after Inspector has
    // qualified the authored declaration and its actual cascade.
    const sources = getStyleSources(node)
    const property = edit.property.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
    const source = sources[property] ?? (edit.property === 'background-color' ? sources.background : undefined)
    return source?.selector === part.selector && source.value.trim().startsWith('var(--li-render-' + part.id + ',')
  }

  function target(edit, revisionSelector) {
    const { part } = edit.prepared
    return {
      selector: revisionSelector + part.selector,
      property: '--li-render-' + part.id,
      breakpoint: null,
      value: edit.requested,
    }
  }

  function address({ selector, property, breakpoint }) {
    return JSON.stringify([selector, property, breakpoint])
  }

  function project(next, required) {
    if (next.size === 0 && active.size === 0) return true
    engine ??= new LivePreviewEngine()
    // Retune's TypeScript-private fields are ordinary JS fields at the pin.
    // Snapshot both representations because insertRule failure is swallowed.
    const { sheet } = engine
    const previousRules = Array.from(engine.getChanges())
    const previousCss = Array.from(sheet.cssRules, rule => rule.cssText).join('\n')
    try {
      for (const [key, rule] of active) {
        if (!next.has(key)) engine.removeChange(rule.selector, rule.property, rule.breakpoint)
      }
      for (const [key, rule] of next) {
        if (active.get(key)?.value !== rule.value)
          engine.applyChange(rule.selector, rule.property, rule.value, rule.breakpoint)
      }
      const actual = engine.getChanges()
      if (actual.length !== next.size || sheet.cssRules.length !== next.size || actual.some((rule, index) => {
        const expected = next.get(address(rule))
        const css = sheet.cssRules[index]
        return expected?.value !== rule.value || css?.style?.getPropertyValue(rule.property).trim() !== rule.value ||
          css.style.getPropertyPriority(rule.property) !== 'important'
      })) throw Error('Retune did not install the requested stylesheet rule.')
      if (!next.size) engine.detach()
      else if (!document.adoptedStyleSheets.includes(sheet)) {
        engine.detach()
        engine.attach()
      }
      active = next
      return true
    } catch (error) {
      sheet.replaceSync(previousCss)
      engine.rules = previousRules
      if (required) throw error
      // Replay could no longer certify this sheet. Keep the saved journal;
      // drop its effects rather than leaving possibly outdated rules applied.
      engine.detach()
      engine.clearAll()
      active = new Map()
      return false
    }
  }

  ui.retunePreview = { address, ownerMatches, project, supports, target }
})()
