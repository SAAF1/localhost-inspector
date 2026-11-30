;(() => {
  const ui = window.LocalhostInspector
  let revisions = {}
  document.addEventListener('li-prepared-revisions', (event) => {
    try {
      revisions = JSON.parse(event.detail) ?? {}
    } catch {
      /* Unrecognized development runtime. */
    }
  })
  document.dispatchEvent(new Event('li-read-prepared-revisions'))
  function stale(edit) {
    return Object.hasOwn(revisions, edit.prepared.site) && revisions[edit.prepared.site] !== edit.prepared.revision
  }
  const choiceProperties = ['background-color','color','font-size','height','width']
  function receivesChoice(node,input,option) {
    if (!input?.component) return shows(node,input,option)
    const live = ui.sourceComponentRequest(node,{type:'inspect'})
    return live?.source === input.component && live.properties.find(p=>p.id===input.field)?.value === option
  }
  function choiceFields(node,input,option) {
    if (!input?.component || !receivesChoice(node,input,option)) return []
    const tokens = input.verify?.[option]?.tokens ?? []
    return choiceProperties.filter(property => {
      const owner = declaration(node,property)
      return owner && tokens.some(token=>node.classList.contains(token) && owner.selector === '.'+CSS.escape(token))
    })
  }
  function choiceBackgroundToken(node,input,option) {
    if (!receivesChoice(node,input,option)) return
    const owner = declaration(node,'background-color')
    return input.verify?.[option]?.tokens.find(token => node.classList.contains(token) &&
      owner?.selector === '.' + CSS.escape(token))
  }
  function withdrawnBackground(node,input,before,requested,token) {
    if (!token || !input?.verify?.[before]?.tokens?.includes(token) ||
        !receivesChoice(node,input,requested) || node.classList.contains(token) ||
        node.style.getPropertyValue('background-color') || node.style.getPropertyValue('background')) return false
    const css = getComputedStyle(node)
    return !css.getPropertyValue('--li-owner-background-color').trim() &&
      css.backgroundColor === 'rgba(0, 0, 0, 0)' &&
      !node.getAnimations().some(a => a.playState === 'running' && a.transitionProperty === 'background-color')
  }
  function choiceValues(node) {
    const css=getComputedStyle(node)
    return Object.fromEntries(choiceProperties.map(property=>[property,css.getPropertyValue(property)]))
  }
  function shows(node, input, option) {
    if (input?.component) return choiceFields(node,input,option).length > 0
    const check = input.verify?.[option]
    return check?.self ? node.matches(check.self) : Boolean(check?.child && node.querySelector(check.child))
  }
  function surfacePart(node, contract, property) {
    const surface = contract?.surface
    if (!surface?.ready[property]) return node
    const part = node.firstElementChild
    if (node.childElementCount !== 1 || !part || part.localName !== surface.tag ||
        part.getAttribute('data-li-surface') !== contract.revision ||
        getComputedStyle(part).getPropertyValue(surface.ready[property]).trim() !== '1') return
    const outer = node.getBoundingClientRect(), inner = part.getBoundingClientRect()
    const css = getComputedStyle(node)
    if (inner.width <= 0 || inner.height <= 0 ||
        ['top','left','bottom','right'].some(side => Math.abs(inner[side]-outer[side]) >
          (parseFloat(css.getPropertyValue('border-'+side+'-width')) || 0)+1)) return
    return part
  }
  function revisionOf(node) {
    return node?.getAttribute('data-li-revision') ?? node?.getAttribute('data-li-render-revision')
  }
  function revisionSelector(revision, field) {
    const value = CSS.escape(revision)
    if (field) return ':is([data-li-input-revision="'+value+'"],'+revisionSelector(revision)+':not([data-li-input-revision]))'
    return ':is([data-li-revision="' + value + '"],[data-li-render-revision="' + value + '"]:not([data-li-revision]))'
  }
  const instanceOf = node => node.getAttribute('data-li-prepared-instance') ?? undefined
  const placementAddress = (revision, instance) => instance === undefined ? revision : revision + ':' + instance
  const declarationAddress = (revision, instance, property) => JSON.stringify([revision,instance,property])
  function membersOf(revision, field, instance) {
    const nodes = [...document.querySelectorAll(revisionSelector(revision, field))]
      .filter(node => instanceOf(node) === instance)
    return nodes.length > 1 && nodes.some(node => node.getAttribute('data-li-mapped-scope') === 'selected') ? [] : nodes
  }
  const activePlacements = new Map()
  let placementObserver
  function attachPlacements(edits) {
    const matches = (node, target) => node?.getAttribute('data-li-mapped-scope') === 'selected' &&
      (!target.absent || contract(node)?.styles?.includes(target.absent))
    for (const [address,node] of activePlacements) {
      const target = edits.get(address)
      if (!target || !node.isConnected || membersOf(target.revision,undefined,target.instance)[0] !== node ||
          !matches(node,target)) {
        node.removeAttribute('data-li-active-binding')
        activePlacements.delete(address)
      }
    }
    for (const [address,target] of edits) {
      const {revision,instance} = target
      const [node] = membersOf(revision,undefined,instance)
      for (const active of document.querySelectorAll('[data-li-active-binding="' + CSS.escape(address) + '"]'))
        if (active !== node) active.removeAttribute('data-li-active-binding')
      if (matches(node,target) && !activePlacements.has(address)) {
        node.setAttribute('data-li-active-binding',address)
        activePlacements.set(address,node)
      }
    }
  }
  const renderedFields = ['background-color', 'border-radius', 'font-size']
  function declaration(part, property) {
    const css = getComputedStyle(part)
    const value = css.getPropertyValue('--li-owner-' + property).trim()
    if (!value.startsWith('"') || part.style.getPropertyValue(property)) return
    try {
      const [id,file,selector] = JSON.parse(decodeURIComponent(JSON.parse(value)))
      if (/^[a-f0-9]{32}$/.test(id) && typeof file === 'string' && typeof selector === 'string')
        return {id,file,selector}
    } catch { /* An unrelated app declaration is not a verified input. */ }
  }
  function sameBox(a, b) {
    const outer = a.getBoundingClientRect(), inner = b.getBoundingClientRect()
    return inner.width > 0 && inner.height > 0 &&
      ['left','right','top','bottom'].every(edge => Math.abs(outer[edge] - inner[edge]) <= 1)
  }
  function renderedPart(node, property) {
    let part = node, depth = 0
    if (property !== 'font-size') {
      // Follow a unique, coextensive painted surface. Never pick one sibling
      // among several, or follow a child merely because it has some paint.
      let child = node
      for (let level = 1; level <= 4; level++) {
        // Sibling controls and badges can share the container without owning
        // its surface. Only one direct child may occupy the envelope.
        const candidates = [...child.children].filter(n => sameBox(node,n))
        if (candidates.length > 1) return false
        if (!candidates.length || (level > 1 && child.childElementCount !== 1)) break
        child = candidates[0]
        const css = getComputedStyle(child)
        if (css.backgroundColor === 'rgba(0, 0, 0, 0)' && css.backgroundImage === 'none') continue
        if (!revisionOf(child) || css.backgroundImage !== 'none') return false
        if (level > 1 && node.childElementCount !== 1) return false
        part = child
        depth = level
      }
    }
    const css = getComputedStyle(part)
    if (property === 'background-color' && css.backgroundImage !== 'none') return false
    if (property === 'border-radius' && part !== node) {
      const envelope = getComputedStyle(node)
      if (envelope.backgroundColor !== 'rgba(0, 0, 0, 0)' ||
          ['hidden','clip'].includes(envelope.overflowX) || ['hidden','clip'].includes(envelope.overflowY)) return false
    }
    const binding = declaration(part,property)
    if (part !== node && !binding) return false
    const revision = revisionOf(part)
    if (!binding || !/^[a-f0-9]{64}$/.test(revision ?? '')) return
    const owner = JSON.parse(part.getAttribute('data-li-contract') ?? part.getAttribute('data-li-render-contract'))
    if (owner?.revision !== revision || revisions[owner.site] !== revision) return false
    return { ...binding, depth, revision, site: owner.site }
  }
  function cascadeReceipt(property) {
    const root = getComputedStyle(document.documentElement)
    const prefix = '--li-cascade-' + property + '-'
    return Array.from(root).filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length) + ':' + root.getPropertyValue(key).trim()).sort().join(',')
  }
  // Re-attest only the same mounted authored use, with its original measured
  // effect and protected neighboring surfaces at the recorded viewport.
  async function cohortReceipt(edit) {
    const members = [...membersOf(edit.prepared.revision)]
    if (!members.length || edit.viewport?.width !== innerWidth || edit.viewport.height !== innerHeight) return
    const rows = []
    for (const member of members) {
      const active = contract(member)
      if (active?.site !== edit.prepared.site || !showsEffect(member,edit,active)) return
      const part = partNode(member,edit.prepared.part)
      const peers = new Set([member.parentElement,member,...member.children,...part.children])
      peers.delete(part)
      rows.push([part.tagName,...[...peers].filter(Boolean).map(n =>
        [n.tagName,revisionOf(n),getComputedStyle(n).getPropertyValue(edit.property)])])
    }
    const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(rows)))
    return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('')
  }
  function samePart(a,b) {
    return a?.id === b?.id && a?.revision === b?.revision && a?.depth === b?.depth
  }
  function partNode(node,binding) {
    if (binding.depth === 1) {
      const matches = [...node.children].filter(child=>revisionOf(child)===binding.revision)
      return matches.length === 1 ? matches[0] : null
    }
    for (let i=0; node && i<binding.depth; i++) node = node.childElementCount===1 ? node.firstElementChild : null
    return revisionOf(node) === binding.revision ? node : null
  }
  function renderedTextMatches(node, requested) {
    const walker = document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    let seen = false
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!text.data.trim()) continue
      range.selectNodeContents(text)
      if (!range.getClientRects().length || getComputedStyle(text.parentElement).visibility !== 'visible') continue
      seen = true
      if (getComputedStyle(text.parentElement).fontSize !== requested) return false
    }
    return seen
  }
  function read(node, edit) {
    if (edit.prepared.part) {
      const part = partNode(node,edit.prepared.part)
      return part ? getComputedStyle(part).getPropertyValue(edit.property) : ''
    }
    if (edit.prepared.field) {
      const choices = node.getAttribute('data-li-choices')
      if (choices === null) return node.getAttribute('data-li-choice')
      try { return JSON.parse(choices)[edit.prepared.field] } catch { return }
    }
    return getComputedStyle(surfacePart(node, contract(node), edit.property) ?? node).getPropertyValue(edit.property)
  }
  function showsEffect(node, edit, prepared, observed = read(node, edit)) {
    const { property, requested, spacingToken, colorToken } = edit
    const input = [prepared?.input,...(prepared?.additionalInputs ?? [])].find(item=>item?.field===edit.prepared.field)
    if (property === 'font-size' && edit.prepared.part) {
      const part = partNode(node,edit.prepared.part)
      if (!part || !renderedTextMatches(part,requested)) return false
    }
    if (edit.prepared.part && !samePart(prepared?.parts?.[property],edit.prepared.part)) return false
    if (prepared?.surface) {
      const part = surfacePart(node, prepared, property)
      if (!part || (prepared.surface.envelope.includes(property) &&
          getComputedStyle(node).getPropertyValue(property) !== observed)) return false
    }
    if (edit.prepared.effect) {
      const {property,value} = edit.prepared.effect
      if (!edit.prepared.field && property === 'gap') {
        const distances = ui.authoredUsePreview.separation(node, true)
        if (observed !== value || !distances || distances.some(distance => Math.abs(distance - parseFloat(value)) > 1))
          return false
      } else if (edit.prepared.effect.withdrawn) {
        if (property !== 'background-color' || value !== 'rgba(0, 0, 0, 0)' ||
            !withdrawnBackground(node,input,edit.before,requested,edit.prepared.effect.withdrawn)) return false
      } else if (!choiceFields(node,input,requested).includes(property) ||
          getComputedStyle(node).getPropertyValue(property) !== value) return false
    }
    if (edit.prepared.field)
      return input?.field === edit.prepared.field && observed === requested &&
        (edit.prepared.effect?.withdrawn ? receivesChoice(node,input,requested) : shows(node, input, requested))
    if (property === 'width' && ['100%', 'fit-content'].includes(requested)) {
      const parent = node.parentElement
      if (!parent || !ui.widthModes(node).length ||
          String(node.computedStyleMap().get('width')) !== requested ||
          !Number.isFinite(parseFloat(observed))) return false
      if (requested === 'fit-content') return true
      const style = getComputedStyle(parent)
      const available = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      return Math.abs(parseFloat(observed) - available) <= 1
    }
    if (spacingToken) return ui.spacingVariableMatches(node, property, spacingToken.name, observed)
    if (colorToken) return observed === ui.resolveColorVariable(node, colorToken.name)
    if (property === 'font-weight' && ['bold','normal'].includes(requested))
      return observed === (requested === 'bold' ? '700' : '400')
    if (['border-color','border-width'].includes(property) &&
        !['Top','Right','Bottom','Left'].some(side => parseFloat(getComputedStyle(node)['border'+side+'Width']) > 0))
      return false
    if (['color', 'background-color','border-color'].includes(property)) return observed === ui.normalizeSolidColor(requested)
    return observed === requested
  }
  let sheet
  let declarations = new Map()
  let inputs = new Map()
  const retune = ui.retunePreview
  let retuneEdits = new Map(), retuneUnavailable = new Set()
  function contract(node, forInput = false) {
    try {
      const separate = forInput && node.hasAttribute('data-li-input-revision')
      const raw = separate ? node.getAttribute('data-li-input-contract') :
        (node.getAttribute('data-li-contract') ?? node.getAttribute('data-li-render-contract'))
      const c = JSON.parse(raw)
      const revision = separate ? node.getAttribute('data-li-input-revision') : revisionOf(node)
      if (
        /^[a-z][a-z0-9-]{0,63}$/.test(c?.site) &&
        /^[a-f0-9]{64}$/.test(c.revision) &&
        revisions[c.site] === c.revision &&
        revision === c.revision
      ) {
        const instance = instanceOf(node)
        if (c.mapping && (node.getAttribute('data-li-mapped-scope') !== c.mapping ||
            (c.record && instance === undefined) ||
            (c.mapping === 'selected' && membersOf(revision,undefined,instance)[0] !== node))) return
        if (c.record) c.instance = instance
        if (c.absent) c.styles = c.styles.filter(property => {
          if (!c.absent[property]) return true
          const selectorMatches = selector => {
            try { return node.matches(selector) } catch { return false }
          }
          const inputs = c.absentInputs?.[property]
          if (!Array.isArray(inputs) || inputs.some(name=>node.style.getPropertyValue(name)) ||
              c.absent[property].some(selectorMatches)) return false
          if (property !== 'border-radius') return true
          const paint = getComputedStyle(node)
          return ['hidden','clip'].includes(paint.overflowX) && ['hidden','clip'].includes(paint.overflowY) &&
            (paint.backgroundColor !== 'rgba(0, 0, 0, 0)' || paint.backgroundImage !== 'none')
        })
        if (c.surface) c.styles = c.styles.filter(property => surfacePart(node,c,property))
        if (node.matches('[data-li-local-ordinary~="align-items"]') &&
            !['flex', 'inline-flex'].includes(getComputedStyle(node).display))
          c.styles = c.styles.filter(property => property !== 'align-items')
        if (c.styleInputs) c.styles = c.styles.filter(property => {
          const input = c.styleInputs[property]
          return !input || (node.localName === input.tag && node.style.getPropertyValue(input.property ?? property) === input.expression)
        })
        if(c.cssReady){
          const computed=getComputedStyle(node)
          const available=key=>!c.cssReady[key] || (!c.logicalInline?.includes(key) || (computed.writingMode==='horizontal-tb' && computed.direction==='ltr')) && computed.getPropertyValue(c.cssReady[key]).trim()==='1'
          if(c.styles)c.styles=c.styles.filter(available)
          if(c.style && !available(c.style))delete c.style
        }
        if (c.renderedBindings && !c.surface) {
          c.parts = {}
          c.styles ??= []
          for (const field of renderedFields) {
            if (c.styleInputs?.[field]) continue
            const part = renderedPart(node,field)
            if (part === false || (getComputedStyle(node).getPropertyValue('--li-owner-' + field).trim() === 'unavailable' &&
                !part?.depth)) {
              c.styles = c.styles.filter(p => p !== field)
              continue
            }
              if (!part || (c.cssReady?.[field] && !part.depth && !retune.supports({ prepared: { ...c, part } }))) continue
            c.parts[field] = part
            if (!c.styles.includes(field)) c.styles.push(field)
          }
        }
        return c
      }
    } catch {
      /* Ordinary app node. */
    }
  }
  function send(key, value) {
    const [revision,field] = key.split(':')
    document.dispatchEvent(new CustomEvent('li-prepared-input', { detail: JSON.stringify({ revision, field, value }) }))
  }
  document.addEventListener('li-prepared-ready', () => {
    for (const [revision, edit] of inputs) send(revision, edit.requested)
  })
  function supportedDeclaration(edit) {
    return !/[;{}]/.test(edit.requested) && CSS.supports(edit.property, edit.requested)
  }
  function projectRetune(edits, provisional = new Set()) {
    const rules = new Map(), unavailable = new Set()
    for (const edit of edits.values()) {
      const { part, revision } = edit.prepared
      const members = membersOf(revision)
      if (!members.length && !provisional.has(edit.id)) continue
      const otherConsumer = [...document.querySelectorAll(part.selector)].some(node =>
        !members.includes(node) && declaration(node,edit.property)?.id === part.id)
      if (!members.length || otherConsumer || stale(edit) || part.cascade !== cascadeReceipt(edit.property) ||
          !members.every(node => samePart(contract(node)?.parts?.[edit.property], part) && retune.ownerMatches(edit, node))) {
        unavailable.add(part.id + ':' + revision)
        if (provisional.has(edit.id)) throw Error('The class stylesheet owner changed or cannot be verified. No change was saved.')
        continue
      }
      const rule = retune.target(edit, revisionSelector(revision))
      rules.set(retune.address(rule), rule)
    }
    const installed = retune.project(rules, [...edits.values()].some(edit => provisional.has(edit.id)))
    if (!installed) for (const { prepared: { part, revision } } of edits.values())
      unavailable.add(part.id + ':' + revision)
    const changed = unavailable.size !== retuneUnavailable.size || [...unavailable].some(key => !retuneUnavailable.has(key))
    retuneUnavailable = unavailable
    return changed
  }
  function refreshRetune() {
    return retuneEdits.size > 0 && projectRetune(retuneEdits)
  }
  function project(records, provisional = new Set()) {
    const next = new Map()
    const rules = []
    const placements = new Map()
    const nextDeclarations = new Map(), nextRetune = new Map()
    for (const edit of records) {
      if (!edit.prepared || edit.previewHidden) continue
      const { revision, field, instance } = edit.prepared
      if (!/^[a-f0-9]{64}$/.test(revision)) continue
      if (field) next.set(revision + ':' + field, edit)
      else if (supportedDeclaration(edit)) {
        const address = declarationAddress(revision,instance,edit.property)
        nextDeclarations.set(address, edit)
        if (retune.supports(edit)) {
          nextRetune.set(address, edit)
          continue
        }
        let selector = '[data-li-revision="' + revision + '"]'
        if (edit.prepared.mapping === 'selected') {
          const address = placementAddress(revision,instance)
          selector += '[data-li-active-binding="' + CSS.escape(address) + '"]'
          placements.set(address,{revision,instance,
            absent:edit.prepared.authored === 'absent' ? edit.property : undefined})
        }
        const part = edit.prepared.part
        if (part) {
          if (/^[a-f0-9]{32}$/.test(part.id) && /^[a-f0-9]{64}$/.test(part.revision) &&
              Number.isInteger(part.depth) && part.depth >= 0 && part.depth <= 4) {
            const owner = revisionSelector(revision)
            const child = revisionSelector(part.revision)
            const selector = part.depth === 1 ? owner + ':not(:has(> ' + child + ' ~ ' + child + ')) > ' + child :
              part.depth ? owner + ' > :only-child'.repeat(part.depth) + child : owner
            rules.push(selector + '{--li-render-' + part.id + ':' + edit.requested + '}')
          }
          continue
        }
        if (['height', 'border-radius', 'background-color', 'font-size', 'align-items'].includes(edit.property) ||
            /^padding-(top|right|bottom|left)$/.test(edit.property)) {
          // Add a source-local default only while a value exists. A more specific
          // app rule in the same layer keeps its conditional ownership.
          for (const layer of ['ordinary', 'utilities']) {
            const localSelector = ':where(' + selector + '[data-li-local-' + layer + '~="' + edit.property + '"])'
            const rule = localSelector + '{' + edit.property + ':' + edit.requested + '}'
            rules.push(layer === 'ordinary' ? rule : '@layer utilities{' + rule + '}')
          }
        }
        if(edit.property.startsWith('padding-')){
          const prefix='--li-'+revision.slice(0,20)
          const shorthand=['top','right','bottom','left'].map(side=>'var('+prefix+'-padding-'+side+', var('+prefix+'-base-padding-'+side+'))').join(' ')
          rules.push(selector+'{'+prefix+'-padding:'+shorthand+'}')
        }
        rules.push(
          selector + '{--li-' + revision.slice(0, 20) + ':' + edit.requested + ';--li-' + revision.slice(0, 20) + '-' + edit.property + ':' + edit.requested + '}',
        )
      }
    }
    // A rejected provisional donor change leaves the entire previous
    // projection readable by both the browser and Inspector.
    projectRetune(nextRetune, provisional)
    retuneEdits = nextRetune
    declarations = nextDeclarations
    placementObserver?.disconnect()
    attachPlacements(placements)
    if (placements.size) {
      placementObserver = new MutationObserver(() => attachPlacements(placements))
      const attributeFilter = ['data-li-revision','data-li-mapped-scope','data-li-prepared-instance']
      if ([...placements.values()].some(target=>target.absent)) attributeFilter.push('style','class')
      placementObserver.observe(document.documentElement, {childList:true,subtree:true,attributes:true,attributeFilter})
    }
    if (sheet || rules.length) {
      if (!sheet) {
        sheet = new CSSStyleSheet()
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
      }
      const css = rules.join('\n')
      if (css !== sheet.lastProjection) {
        sheet.replaceSync(css)
        sheet.lastProjection = css
      }
    }
    for (const revision of inputs.keys()) if (!next.has(revision)) send(revision, null)
    for (const [revision, edit] of next) if (inputs.get(revision)?.requested !== edit.requested) send(revision, edit.requested)
    inputs = next
  }
  function locate(edit) {
    return membersOf(edit.prepared.revision, edit.prepared.field, edit.prepared.instance)[0]
  }
  // A saved destination may mount its members after the application fetches
  // its data. Observe this revision only while the requested page is open.
  function waitForMember(edit, current) {
    const present = () => locate(edit)?.isConnected
    if (!current() || present()) return
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer)
        observer.disconnect()
        resolve()
      }
      const observer = new MutationObserver(() => {
        if (!current() || present()) finish()
      })
      const timer = setTimeout(finish, 4500)
      observer.observe(document.body, {childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-li-revision', 'data-li-render-revision', 'data-li-input-revision', 'data-li-prepared-instance']})
    })
  }
  function observe(edit, visible, hidden) {
    if (!hidden && stale(edit)) return { state: 'stale' }
    const { revision, site, field, instance } = edit.prepared
    const members = membersOf(revision, field, instance)
      .filter(visible)
    if (!members.length) return { state: hidden ? 'hidden' : 'unobservable' }
    const [node] = members
    if (hidden) return { state: 'hidden', node }
    if (edit.prepared.part && getComputedStyle(document.documentElement)
        .getPropertyValue('--li-known-' + edit.prepared.part.id).trim() !== '1') return {state:'stale',node}
    if (edit.prepared.part && (!edit.prepared.part.cascade ||
        edit.prepared.part.cascade !== cascadeReceipt(edit.property))) return {state:'stale',node}
    if (edit.prepared.part && retuneUnavailable.has(edit.prepared.part.id + ':' + revision)) return {state:'stale',node}
    const contracts = members.map(member=>contract(member, Boolean(field)))
    if (contracts.some(c => !c || c.site !== site)) return { state: 'stale' }
    if (!field && !supportedDeclaration(edit)) return { state: 'failed', node }
    const current = field ? inputs.get(revision + ':' + field) : declarations.get(declarationAddress(revision,instance,edit.property))
    const effective = current && members.every((member, index) => {
      const c = contracts[index]
      return (field || c.style === edit.property || c.styles?.includes(edit.property)) &&
        showsEffect(member, current, c)
    })
    return { state: effective ? (current.id === edit.id ? 'applied' : 'superseded') : 'failed', node, visibleMembers: members.length }
  }
  function authored(node, property) {
    const revision = revisionOf(node)
    const edit = revision && declarations.get(declarationAddress(revision,instanceOf(node),property))
    return edit?.property === property ? edit.requested : undefined
  }
  ui.preparedPreview = { cascadeReceipt, cohortReceipt, choiceBackgroundToken, withdrawnBackground, receivesChoice, choiceFields, choiceValues, membersOf, samePart, contract, project, refreshRetune, locate, waitForMember, authored, shows, read, showsEffect, observe }
})()
