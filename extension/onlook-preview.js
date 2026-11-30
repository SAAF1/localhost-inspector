// Adapted from Onlook v1 CSSManager (423e2e924366419e418ee049093872d535eea41a).
// Inspector supplies the admitted authored cohort and owns sheet lifetime.
;(() => {
  const ui = window.LocalhostInspector
  const { generate, parse, walk } = csstree
  const marker = 'data-li-onlook-source'
  const property = 'border-radius'
  const radiusUtility = /^rounded(?:-|$)/
  const isSite = site => /^onlook-[a-f0-9]{20}$/.test(site ?? '')
  const qualifiedRevision = value => /^[a-f0-9]{64}$/.test(value ?? '')
  const supportsValue = value => /^([0-9]{1,3})(\.[0-9]{1,3})?px$/.test(value) && CSS.supports(property, value)
  let sheet

  function contract(node) {
    const raw = node.getAttribute(marker)
    if (!raw) return
    try {
      const { site, revision, file, tag, className } = JSON.parse(raw)
      if (!isSite(site) || !qualifiedRevision(revision) || typeof file !== 'string' ||
          tag !== node.localName || node.getAttribute('data-oid') !== site.slice(7) ||
          node.getAttribute('data-li-revision') !== revision || typeof className !== 'string' ||
          node.getAttribute('class') !== className || [...node.style].some(name => /^border-.*radius$/.test(name))) return
      const utility = className.split(/\s+/).find(value => radiusUtility.test(value))
      if (!utility) return
      return { site, revision, file, styles: [property], className, utility }
    } catch {
      // An incomplete marker is not source evidence.
    }
  }

  function find(ast, selector) {
    const matchingNodes = []
    walk(ast, {
      visit: 'Rule',
      enter(rule) {
        if (rule.prelude.type === 'SelectorList') rule.prelude.children.forEach(item => {
          if (generate(item) === selector) matchingNodes.push(rule)
        })
      },
    })
    return matchingNodes
  }

  function updateStyle(ast, selectorText, property, value) {
    const prelude = parse(selectorText, { context: 'selectorList' })
    const selector = generate(prelude)
    const matchingNodes = find(ast, selector)
    const declaration = { type: 'Declaration', property, value: { type: 'Raw', value }, important: false }
    if (!matchingNodes.length) {
      // Use css-tree Lists for appended nodes so later walks can visit them.
      const block = parse('{}', { context: 'block' })
      block.children.push(declaration)
      ast.children.first.block.children.push({ type: 'Rule', prelude, block })
      return
    }
    for (const node of matchingNodes) {
      let found = false
      walk(node.block, {
        visit: 'Declaration',
        enter(decl) {
          if (decl.property === property) {
            decl.value = declaration.value
            found = true
          }
        },
      })
      if (!found) node.block.children.push(declaration)
    }
  }

  function project(records, membersOf) {
    if (!records.length) {
      sheet?.remove()
      sheet = undefined
      return
    }
    const ast = parse('@layer utilities {}')
    for (const { prepared: { site, revision, file }, property: key, requested } of records) {
      if (key !== property || !supportsValue(requested)) continue
      const members = membersOf(revision)
      const owner = members[0] && contract(members[0])
      if (!owner || owner.site !== site || owner.file !== file || !members.every(member => {
        const current = contract(member)
        return current?.site === site && current.file === file && current.className === owner.className
      })) continue
      // A repeated intrinsic JSX opening keeps one source OID. Re-rendered nodes
      // match the qualified opening without replaying an old renderer handle.
      const selector = `:where([data-oid="${site.slice(7)}"][data-li-revision="${revision}"][class="${CSS.escape(owner.className)}"]).${CSS.escape(owner.utility)}`
      updateStyle(ast, selector, property, requested)
    }
    const css = generate(ast)
    if (!ast.children.first.block.children.size) {
      sheet?.remove()
      sheet = undefined
      return
    }
    if (!sheet) {
      sheet = document.createElement('style')
      sheet.setAttribute('data-li-onlook-runtime', 'onlook-v1')
      document.head.appendChild(sheet)
    }
    if (sheet.textContent !== css) sheet.textContent = css
  }

  ui.onlookPreview = { contract, isSite, project, supportsValue, marked: node => node.hasAttribute(marker) }
})()
