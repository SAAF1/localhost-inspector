import { affectsCssProperty, cdpProperties, pixels, sameCssOwner, simpleClass } from './cdp-css-contract.js'

const sessions = new Map()
const queues = new Map()
const markerAttribute = 'data-li-cdp-selection'
const ownerError = () => Error('A unique, active shared CSS declaration could not be verified.')
const lifetimeError = () => Error('The browser style session changed. Reload the app and reselect the edit.')

chrome.debugger.onDetach.addListener(({ tabId }) => sessions.delete(tabId))
chrome.debugger.onEvent.addListener(({ tabId, sessionId }, method, params) => {
  const session = sessions.get(tabId)
  if (!session || sessionId) return
  if (method === 'DOM.documentUpdated' || method === 'Page.frameNavigated') session.documentGeneration++
  if (method === 'CSS.styleSheetAdded') session.sheets.set(params.header.styleSheetId, { header: params.header, generation: ++session.styleGeneration })
  if (method === 'CSS.styleSheetRemoved') session.sheets.delete(params.styleSheetId)
  if (method === 'CSS.styleSheetChanged') {
    const sheet = session.sheets.get(params.styleSheetId)
    if (sheet) sheet.generation = ++session.styleGeneration
  }
})

export function forgetCdpTab(tabId) {
  sessions.delete(tabId)
  queues.delete(tabId)
}

async function bindDocument(sender, marker, pageUrl) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
      func: (attribute, value, top, expectedUrl) => {
        try {
          const view = top ? window === window.top : window.parent === window.top &&
            window.frameElement === window.parent.document.querySelector('#app-preview') &&
            window.parent.location.origin === location.origin
          return view && location.href === expectedUrl && document.querySelectorAll('[' + attribute + '="' + value + '"]').length === 1
        } catch { return false }
      },
      args: [markerAttribute, marker, sender.frameId === 0, pageUrl],
    })
    if (result) return
  } catch { /* A closed or navigated document cannot receive a style write. */ }
  throw lifetimeError()
}

async function debuggerSession(tabId) {
  const existing = sessions.get(tabId)
  if (existing) return existing
  const target = { tabId }
  const api = chrome.debugger
  const session = {
    tabId, sheets: new Map(), documentGeneration: 0, styleGeneration: 0,
    async command(method, params = {}) {
      try { return await api.sendCommand(target, method, params) }
      catch (error) {
        // Extension-initiated detach does not dispatch onDetach in Chrome.
        // Retire the failed session. A later gesture or journal replay attaches
        // and qualifies the current document instead of retrying this write.
        if (error.message.startsWith('Debugger is not attached') || sessions.get(tabId) !== session) {
          if (sessions.get(tabId) === session) sessions.delete(tabId)
          throw lifetimeError()
        }
        throw error
      }
    },
  }
  await api.attach(target, '1.3')
  sessions.set(tabId, session)
  try {
    await session.command('Page.enable')
    await session.command('DOM.enable')
    await session.command('CSS.enable')
    return session
  } catch (error) {
    sessions.delete(tabId)
    await api.detach(target).catch(() => {})
    throw error
  }
}

async function selectNode(session, sender, marker, pageUrl) {
  await bindDocument(sender, marker, pageUrl)
  const generation = session.documentGeneration
  const top = sender.frameId === 0
  const { root } = await session.command('DOM.getDocument', top ? { depth: 0 } : { depth: -1, pierce: true })
  const { frameTree } = await session.command('Page.getFrameTree')
  const documents = []
  if (top) documents.push({ document: root, frameId: frameTree.frame.id })
  else {
    const visit = node => {
      if (node.nodeName === 'IFRAME' && node.attributes?.some((name, i, attrs) => !(i % 2) && name === 'id' && attrs[i + 1] === 'app-preview') &&
          node.contentDocument && node.frameId) documents.push({ document: node.contentDocument, frameId: node.frameId })
      for (const child of node.children ?? []) visit(child)
    }
    visit(root)
  }
  if (documents.length !== 1) throw Error('The current app frame is unavailable to the browser style session.')
  const [{ document, frameId }] = documents
  const find = async selector => (await session.command('DOM.querySelectorAll', { nodeId: document.nodeId, selector })).nodeIds
  const nodes = await find('[' + markerAttribute + '="' + marker + '"]')
  if (nodes.length !== 1 || generation !== session.documentGeneration) throw lifetimeError()
  return { nodeId: nodes[0], frameId, generation, find, pageUrl }
}

function related(style, property) {
  return (style?.cssProperties ?? []).filter(item => !item.disabled && !item.implicit && affectsCssProperty(item.name, property))
}

function matchingDeclaration(matched, property) {
  if (related(matched.inlineStyle, property).length || related(matched.attributesStyle, property).length || matched.cssKeyframesRules?.length)
    throw ownerError()
  const candidates = (matched.matchedCSSRules ?? []).filter(({ rule }) =>
    rule.origin !== 'user-agent' && related(rule.style, property).length)
  if (candidates.length !== 1) throw ownerError()
  const { rule } = candidates[0]
  const selector = rule.selectorList.text
  // Chromium appends CSSOM properties to the source declarations, including
  // range-less copies of the same property and expanded shorthand longhands.
  const declarations = related(rule.style, property).filter(item => item.range)
  const [declaration] = declarations
  if (rule.origin !== 'regular' || !simpleClass.test(selector) || declarations.length !== 1 ||
      ['media', 'containerQueries', 'supports', 'layers', 'scopes', 'nestingSelectors', 'ruleTypes', 'startingStyles', 'navigations']
        .some(key => rule[key]?.length) ||
      declaration.name !== property || declaration.important || declaration.parsedOk === false ||
      !declaration.range || !rule.style.range || !pixels.test(declaration.value)) throw ownerError()
  const styleSheetId = rule.styleSheetId ?? rule.style.styleSheetId
  return { selector, declaration, style: rule.style, styleSheetId }
}

async function checkComputed(session, nodeId, property, expected) {
  const { computedStyle } = await session.command('CSS.getComputedStyleForNode', { nodeId })
  const properties = property === 'gap' ? ['row-gap', 'column-gap'] : [property]
  if (!properties.every(name => computedStyle.some(value => value.name === name && value.value === expected))) throw ownerError()
}

async function getDeclaration(session, nodeId, property) {
  const matched = await session.command('CSS.getMatchedStylesForNode', { nodeId })
  const declared = matchingDeclaration(matched, property)
  await checkComputed(session, nodeId, property, declared.declaration.value)
  return declared
}

function sameRange(a, b) {
  return ['startLine', 'startColumn', 'endLine', 'endColumn'].every(key => a[key] === b[key])
}

async function ownerEntry(session, selection, styleSheetId, origin) {
  const sheet = session.sheets.get(styleSheetId)?.header
  if (!sheet?.ownerNode || sheet.frameId !== selection.frameId || sheet.disabled || sheet.isConstructed || sheet.hasSourceURL) throw ownerError()
  const { node } = await session.command('DOM.describeNode', { backendNodeId: sheet.ownerNode })
  const attrs = Object.fromEntries((node.attributes ?? []).flatMap((name, i, values) => i % 2 ? [] : [[name, values[i + 1]]]))
  if (node.nodeName === 'STYLE' && attrs['data-vite-dev-id']) return { entryPath: attrs['data-vite-dev-id'], kind: 'vite' }
  if (node.nodeName !== 'LINK' || !attrs.rel?.split(/\s+/).includes('stylesheet') || !sheet.sourceURL) throw ownerError()
  const url = new URL(sheet.sourceURL)
  if (url.origin !== origin || url.search || url.hash) throw ownerError()
  return { entryPath: decodeURIComponent(url.pathname), kind: 'link' }
}

async function qualify(session, selection, sender, property, loadSource, options = {}) {
  const styleGeneration = session.styleGeneration
  const matched = await getDeclaration(session, selection.nodeId, property)
  const { selector, styleSheetId, declaration, style } = matched
  const nodes = await selection.find(selector)
  if (!nodes.includes(selection.nodeId) || nodes.length > 40) throw ownerError()
  await Promise.all(nodes.filter(nodeId => nodeId !== selection.nodeId).map(async nodeId => {
    const peer = await getDeclaration(session, nodeId, property)
    if (peer.styleSheetId !== styleSheetId || !sameRange(peer.declaration.range, declaration.range)) throw ownerError()
  }))
  const entry = await ownerEntry(session, selection, styleSheetId, new URL(sender.url).origin)
  const { owner, declarations } = await loadSource({ ...entry, selector, property })
  const runtime = style.cssProperties.filter(item => item.range && !item.disabled).map(item => [item.name,
    item === declaration ? owner.baseline : item.value, Boolean(item.important)])
  if ((options.owner && !sameCssOwner(owner, options.owner)) ||
      (!options.rollback && JSON.stringify(runtime) !== JSON.stringify(declarations)) ||
      (!options.owner && declaration.value !== owner.baseline) ||
      (options.expected !== undefined && declaration.value !== options.expected)) throw ownerError()
  const styleVersion = session.sheets.get(styleSheetId)?.generation
  if (styleVersion === undefined || styleVersion > styleGeneration || selection.generation !== session.documentGeneration) throw lifetimeError()
  return { ...matched, owner, nodes, styleVersion }
}

function at(text, line, column) {
  const lines = text.split('\n')
  if (!Number.isInteger(line) || line < 0 || line >= lines.length || column < 0 || column > lines[line].length) throw ownerError()
  return lines.slice(0, line).reduce((length, current) => length + current.length + 1, column)
}

async function writeDeclaration(session, selection, sender, marker, qualified, property, value) {
  const { styleSheetId, style, declaration, styleVersion } = qualified
  const { text } = await session.command('CSS.getStyleSheetText', { styleSheetId })
  const span = (range) => [at(text, range.startLine, range.startColumn), at(text, range.endLine, range.endColumn)]
  const [bodyStart, bodyEnd] = span(style.range)
  const [start, end] = span(declaration.range)
  const exact = text.slice(start, end)
  const format = new RegExp('^(\\s*' + property + '\\s*:\\s*)(' + declaration.value.replaceAll('.', '\\.') + ')(\\s*;?\\s*)$')
  if (start < bodyStart || end > bodyEnd || !format.test(exact)) throw ownerError()
  const edited = text.slice(bodyStart, start) + exact.replace(format, (_, prefix, _prior, suffix) => prefix + value + suffix) + text.slice(end, bodyEnd)
  await bindDocument(sender, marker, selection.pageUrl)
  if (sessions.get(session.tabId) !== session || selection.generation !== session.documentGeneration ||
      styleVersion !== session.sheets.get(styleSheetId)?.generation) throw lifetimeError()
  await session.command('CSS.setStyleTexts', { edits: [{ styleSheetId, range: style.range, text: edited }] })
  if (sessions.get(session.tabId) !== session || selection.generation !== session.documentGeneration) throw lifetimeError()
}

function bestEffortInspection(error) {
  return { error: error.message || 'The browser style session is unavailable.' }
}

async function request(sender, message, loadSource) {
  const { marker, pageUrl, type, owner, property, expected, requested, active } = message
  const options = { owner, expected, rollback: type === 'cdpCssRollback' }
  if (!sender.documentId) throw lifetimeError()
  if (typeof marker !== 'string' || !/^[\da-f-]{36}$/.test(marker)) throw ownerError()
  if (typeof pageUrl !== 'string' || pageUrl.length > 4096 || new URL(pageUrl).origin !== new URL(sender.url).origin) throw lifetimeError()
  if (type !== 'cdpCssInspect' && (!cdpProperties.includes(property) || !owner ||
      [expected, requested].some(value => typeof value !== 'string' || value.length > 30 || !pixels.test(value)))) throw ownerError()
  const session = await debuggerSession(sender.tab.id)
  const selection = await selectNode(session, sender, marker, pageUrl)
  if (type === 'cdpCssInspect') {
    const found = {}
    for (const key of cdpProperties) {
      try {
        const previous = active?.[key]
        const result = await qualify(session, selection, sender, key, loadSource, previous)
        found[key] = { owner: result.owner, mounted: result.nodes.length }
      } catch (error) { found[key] = bestEffortInspection(error) }
    }
    return found
  }
  const qualified = await qualify(session, selection, sender, property, loadSource, options)
  if (expected === requested) return { mounted: qualified.nodes.length }
  await writeDeclaration(session, selection, sender, marker, qualified, property, requested)
  try {
    const applied = await qualify(session, selection, sender, property, loadSource, { ...options, expected: requested })
    if (qualified.styleSheetId !== applied.styleSheetId ||
        qualified.nodes.length !== applied.nodes.length || qualified.nodes.some(node => !applied.nodes.includes(node))) throw ownerError()
    return { mounted: applied.nodes.length }
  } catch (error) {
    if (type === 'cdpCssRollback' || sessions.get(session.tabId) !== session) throw error
    try {
      const applied = await qualify(session, selection, sender, property, loadSource, { ...options, expected: requested, rollback: true })
      if (applied.styleSheetId !== qualified.styleSheetId) throw lifetimeError()
      await writeDeclaration(session, selection, sender, marker, applied, property, expected)
    } catch { throw lifetimeError() }
    throw error
  }
}

export function cdpCssRequest(sender, message, loadSource) {
  const id = sender.tab.id
  const active = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(() => request(sender, message, loadSource))
  queues.set(id, active)
  return active.finally(() => { if (queues.get(id) === active) queues.delete(id) })
}
