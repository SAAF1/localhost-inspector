import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { parse } from '@babel/parser'
import { localBindingNames } from './authored-use.mjs'
import { parseAuthoredJsx } from './authored-forwarding.mjs'
import { componentFingerprint } from './component-proof.mjs'
import { baseRule, cssFields, cssParser } from './prepared-css.mjs'
import { inlinePadding, preparedOpenings } from './prepared-site-qualification.mjs'
import { sourceUseId } from './selection-provenance.mjs'
import { recordKeyInput } from './runtime-record-contract.mjs'
import { identifier, member, returnedValue, renderOwnerFunction, walk } from './record-render-path.mjs'

const prop = '__liPreviewPlacement'
const slug = /^[a-z][a-z0-9-]{0,45}$/
const sourceFile = /^(?:[\w-]+\/)*[\w.-]+$/
const knownProperties = new Set(['border-radius', 'padding-top'])
const plainOpening = node => node.attributes.every(attr => attr.type === 'JSXAttribute' &&
  !String(attr.name.name).startsWith('data-li-') && attr.name.name !== prop)

function read(root, file, suffix) {
  if (typeof file !== 'string' || !sourceFile.test(file) || !suffix.test(file)) throw Error('Invalid binding source file.')
  const path = join(root, file)
  if (realpathSync(path) !== path) throw Error('A binding source must be in the working copy.')
  return readFileSync(path, 'utf8')
}

function anchor(root, spec) {
  const code = read(root, spec.file, /\.[jt]sx$/)
  const tree = parseAuthoredJsx(code)
  const owner = tree.program.body.flatMap(item => {
    const declaration = item.declaration ?? item
    return declaration.declarations ?? [declaration]
  }).find(item => item.id?.name === spec.owner)
  const fn = owner && renderOwnerFunction(tree, owner)
  if (!fn) throw Error('A mapped opening needs a local render function.')
  const hits = preparedOpenings(tree).filter(hit => hit.owner === owner &&
    code.slice(hit.node.start, hit.node.end) === spec.opening && plainOpening(hit.node))
  if (hits.length !== 1) throw Error('Mapped source opening is missing or ambiguous.')
  return { code, tree, fn, node: hits[0].node, element: hits[0].element }
}

function directRender(fn, element, allowRepeat) {
  // Do not treat calls inside callbacks, loops or array literals as a static placement.
  function visit(node, root = false) {
    if (node === element) return true
    if (!node?.type || (!root && !allowRepeat && /Function|Method|^For|^While|^DoWhile|^ArrayExpression$/.test(node.type))) return false
    return Object.values(node).some(value =>
      Array.isArray(value) ? value.some(child => visit(child)) : visit(value))
  }
  return visit(fn.body, true)
}

function stylesheetStyles(root, graph, spec, host, properties) {
  const entry = graph.sheets.find(sheet => sheet.file === spec.file)
  if (!entry || typeof spec.selector !== 'string' || !/^(?:\.[\w-]+\s+)*\.[\w-]+$/.test(spec.selector))
    throw Error('The selected stylesheet rule must be served and name the mapped class.')
  const classes = host.attributes.find(attr => attr.name?.name === 'className')?.value
  if (classes?.type !== 'StringLiteral' || !classes.value.split(/\s+/).includes(spec.selector.split(/\s+/).at(-1).slice(1)) ||
      host.attributes.some(attr => attr.name?.name === 'style')) throw Error('The mapped class is not the native source owner.')
  const file = read(root, spec.file, /\.css$/)
  const tree = cssParser(root).parse(file)
  const byProperty = new Map(properties.map(property => [property, []]))
  tree.walkRules(rule => {
    if (rule.selector !== spec.selector) return
    for (const [property, declarations] of byProperty) {
      const related = rule.nodes.filter(declaration => declaration.type === 'decl' &&
        (declaration.prop === property || (property === 'padding-top' &&
          /^(?:padding$|padding-(?:block|inline))/.test(declaration.prop))))
      if (!related.length) continue
      const [decl] = related
      if (related.length !== 1 || decl.important || !cssFields(decl).includes(property))
        throw Error('The mapped CSS declaration is ambiguous or unsupported.')
      declarations.push({declaration:decl.prop,value:decl.value,base:baseRule(rule)})
    }
  })
  const styles = []
  for (const [property, declarations] of byProperty) {
    if (declarations.filter(d => d.base).length !== 1) throw Error('The mapped CSS declaration lacks one base owner.')
    styles.push({property,literal:spec.selector,css:{file:spec.file,selector:spec.selector,
      mappedDeclarations:declarations,served:entry.served}})
  }
  return styles
}

function mappedInvocation(root, placement, host, resolved, record) {
  const { node, tree, fn, element, code } = anchor(root, placement)
  const imported = tree.program.body.find(statement => statement.type === 'ImportDeclaration' &&
    statement.specifiers.some(spec => spec.local.name === node.name.name && spec.type === 'ImportDefaultSpecifier'))
  if (!imported || !/^[A-Z]/.test(node.name.name) || localBindingNames(tree).has(node.name.name) ||
      resolved.get(JSON.stringify([placement.file, imported.source.value])) !== host.spec.file ||
      !host.tree.program.body.some(item => item.type === 'ExportDefaultDeclaration' &&
        (item.declaration.name ?? item.declaration.id?.name) === host.spec.owner) ||
      host.fn.params[0]?.type !== 'ObjectPattern' || /\b__liPreviewPlacement\b/.test(code + host.code))
    throw Error('The invocation does not prove a direct imported placement and native part.')
  if (record) {
    if (!keyedCollection(fn, element, record) || !host.fn.params[0].properties.some(property =>
      property.type === 'ObjectProperty' && !property.computed && property.key.name === record.prop))
      throw Error('The mapped call does not pass one keyed record from the declared collection to this component.')
  } else if (!directRender(fn, element, false) || node.attributes.some(attr => attr.name?.name === 'key')) {
    throw Error('A static placement must occur outside loops and keyed calls.')
  }
  return { ...placement, component: host.spec.file }
}

function keyedCollection(fn, element, record) {
  const key = recordKeyInput(element.openingElement)
  const prop = element.openingElement.attributes.find(attr => attr.name?.name === record.prop)
  if (!key || key.field !== record.field || (record.adapter
    ? key.variable === record.collection
    : !identifier(prop?.value?.expression,key.variable))) return
  const render = record.adapter ? returnedValue(fn) : fn.body
  const calls = []
  walk(render, node => {
    if (node.type !== 'CallExpression' || !member(node.callee,'map') ||
        !identifier(node.callee.object,record.collection) || node.arguments.length !== 1) return
    const [callback] = node.arguments
    if (callback.type === 'ArrowFunctionExpression' && identifier(callback.params[0],key.variable) &&
        (record.adapter ? !callback.async && callback.body === element : returnedValue(callback) === element) &&
        directRender(fn,node,false)) calls.push(node)
  })
  return calls.length === 1 && key
}

function nativeAdapter(root, boundary, record, source) {
  const { adapter } = record
  if (adapter?.version !== 1 || typeof adapter.file !== 'string' || !adapter.file.startsWith(boundary + '/') ||
      /\b__liNativeRecord\w*\b/.test(source.code) || !keyedCollection(source.fn,source.element,record))
    throw Error('A native record adapter needs a local module and a directly keyed native map child.')
  const code = read(root, adapter.file, /\.mjs$/)
  const tree = parse(code,{sourceType:'module'})
  walk(tree.program,node => {
    if (['ImportDeclaration','Import','ImportExpression','ExportAllDeclaration'].includes(node.type) ||
        (node.type === 'ExportNamedDeclaration' && node.source))
      throw Error('A native record adapter must be a standalone module.')
  })
  const digest = createHash('sha256').update(code).digest('hex')
  return { version:1, file:adapter.file, digest }
}

export async function mappedNativeRecord({root,file,tree,site,owner,element,code,index,resolveImport}) {
  const record = site.mapping?.record
  if (!record?.adapter) return
  const fn = renderOwnerFunction(tree,owner)
  if (!fn || /\b__liNativeRecord\w*\b/.test(code)) return
  const key = keyedCollection(fn,element,record)
  if (!key) return
  const path = relative(dirname(file),record.adapter.file).split(sep).join('/')
  const specifier = path.startsWith('../') ? path : './' + path
  if (await resolveImport(specifier) !== join(root,record.adapter.file)) return
  const loader = '__liNativeRecordLoader' + index
  const reader = '__liNativeRecordReader' + index
  return { fn,
    load:'const ' + loader + ' = () => import(' + JSON.stringify(specifier) + ');',
    subscribe:'\nconst ' + reader + ' = __liNativeRecordUse(' + loader + ');\n',
    instance:'__liNativeRecordKey(' + JSON.stringify(record.namespace) + ',' + record.collection + ',' +
      key.variable + ',' + JSON.stringify(key.field) + ',' + reader + ')',
  }
}

function absentStyle(root, graph, host, property) {
  const parser = cssParser(root)
  const classes = host.attributes.find(attr => attr.name?.name === 'className')?.value
  if (classes?.type !== 'StringLiteral' || host.attributes.some(attr => attr.name?.name === 'style'))
    throw Error('An absent property needs a literal native class and no inline styles.')
  // Logical sides can map to the selected physical side in another writing
  // mode. An authored corner also owns part of the Radius shorthand.
  const declarations = property === 'padding-top'
    ? ['all','padding','padding-top','padding-block','padding-block-start','padding-block-end',
        'padding-inline','padding-inline-start','padding-inline-end']
    : ['all','border-radius',
        ...['top-left','top-right','bottom-left','bottom-right','start-start','start-end','end-start','end-end']
          .map(corner=>'border-'+corner+'-radius')]
  const competitors = new Set(declarations)
  const guards = new Set()
  for (const sheet of graph.sheets) {
    parser.parse(read(root,sheet.file,/\.css$/)).walkRules(rule => {
      if (rule.nodes.some(declaration => declaration.type === 'decl' &&
          competitors.has(declaration.prop.toLowerCase())))
        guards.add(rule.selector)
    })
  }
  return [{property, absent:true, absentInputs:declarations, guards:[...guards], local:'ordinary'}]
}

export function mappedPreviewSites(root, map, graph, resolved, boundary) {
  if (!map) return []
  if (map.version !== 1 || !Array.isArray(map.bindings) || !map.bindings.length || map.bindings.length > 12)
    throw Error('Invalid shared preview binding map.')
  const ids = new Set(), owners = new Set(), placements = new Map()
  return map.bindings.map(spec => {
    const { id, scope, host, invocation, css, properties, record, absent } = spec
    const native = record && Object.hasOwn(record, 'adapter')
    const key = JSON.stringify(host)
    if (!slug.test(id ?? '') || ids.has(id) || owners.has(key) || !['selected','shared'].includes(scope) ||
        !Array.isArray(properties) || !properties.length || new Set(properties).size !== properties.length ||
        properties.some(p => !knownProperties.has(p)) || !host?.file?.startsWith(boundary + '/') ||
        (invocation && (scope !== 'selected' || !invocation.file?.startsWith(boundary + '/'))))
      throw Error('Invalid shared preview binding.')
    if (record && (scope !== 'selected' || (native ? invocation || record.prop !== undefined : !invocation) ||
        !(native ? [record.collection,record.field] : [record.collection,record.field,record.prop])
        .every(value => typeof value === 'string' && /^[a-zA-Z_$][\w$]*$/.test(value)) ||
        !Array.isArray(record.dependencies) || record.dependencies.length === 0 || record.dependencies.length > 8))
      throw Error('A record binding requires the collection, forwarded record and source dependencies.')
    if (absent && (!record || css || !knownProperties.has(absent) || properties.length !== 1 || properties[0] !== absent))
      throw Error('An absent property requires a single reviewed input on a keyed record.')
    ids.add(id)
    owners.add(key)
    const source = anchor(root, host)
    if (!/^[a-z][\w-]*$/.test(source.node.name.name) ||
        (!native && !directRender(source.fn, source.element, scope === 'shared')))
      throw Error('The mapped part must be an authored native render opening.')
    const adapter = native && nativeAdapter(root,boundary,record,source)
    const placement = invocation && mappedInvocation(root, invocation, {...source,spec:host}, resolved, record)
    const use = placement ?? host
    const namespace = (placement || record) && sourceUseId(use.file,use.owner,use.opening)
    if (placement) {
      const owner = JSON.stringify([placement.component,record ?? null])
      if (placements.has(namespace) && (!record || placements.get(namespace) !== owner))
        throw Error('The same invocation has conflicting placement or record identity.')
      placements.set(namespace,owner)
    }
    const padding = !css && inlinePadding(source.node)
    const styles = absent ? absentStyle(root,graph,source.node,absent) : css ? stylesheetStyles(root, graph, css, source.node, properties) :
      padding && properties.length === 1 && properties[0] === 'padding-top' &&
        [{property:'padding-top', tag:source.node.name.name, inlinePadding:true, base:padding.base}]
    if (!styles) throw Error('The mapped inline padding has no unambiguous static shorthand.')
    const relevantCSS = [...new Set(graph.sheets.map(sheet => sheet.file))]
    const proofs = Object.fromEntries([...(placement ? [placement.file] : []), ...(!native ? record?.dependencies ?? [] : [])]
      .map(file => [file,componentFingerprint(read(root,file,/\.[jt]sx?$/))]))
    const nativeDependencies = adapter ? [adapter.file,...record.dependencies] : []
    if (adapter) for (const file of record.dependencies) read(root,file,/\.(?:mjs|[jt]sx?|json)$/)
    const dependencies = [...new Set([...relevantCSS,...Object.keys(proofs),...nativeDependencies])]
    return { ...host, id:'mapped-' + id, styles, dependencies, mapping:{scope, properties,
      ...(placement ? {invocation:placement} : {}), ...(record ? {record:{...record,namespace,...(adapter ? {adapter} : {})}} : {})},
      ...(placement ? {componentProof:proofs} : {}) }
  })
}

export function markMappedPlacements(file, sites, code, tree, out) {
  let changed = false
  let records = false
  const registered = new Set()
  for (const site of sites) {
    const placement = site.mapping?.invocation
    if (placement?.file !== file || componentFingerprint(code) !== site.componentProof[file]) continue
    const opening = preparedOpenings(tree).find(({node,owner}) => owner.id.name === placement.owner &&
      code.slice(node.start,node.end) === placement.opening)?.node
    if (!opening) continue
    const record = site.mapping.record
    let token = JSON.stringify(site.id)
    if (record) {
      if (registered.has(record.namespace)) continue
      const key = recordKeyInput(opening)
      if (key?.field !== record.field) continue
      token = '{__liMappedRecord(' + JSON.stringify(record.namespace) + ',' + record.collection + ',' + key.variable + ',' +
        JSON.stringify(key.field) + ')}'
      registered.add(record.namespace)
      records = true
    }
    out.appendLeft(opening.attributes.at(-1)?.end ?? opening.name.end, ' ' + prop + '=' + token)
    changed = true
  }
  if (records) out.prepend('import { mappedRecordKey as __liMappedRecord } from "virtual:inspector-prepared-registry";\n')
  return changed
}

export function mappedHostGate(tree, site, owner, out, registered) {
  if (!site.mapping?.invocation) return ''
  const parameter = renderOwnerFunction(tree,owner)?.params[0]
  if (parameter?.type !== 'ObjectPattern') return null
  if (!registered.has(parameter)) {
    out.appendLeft(parameter.start + 1, prop + ',')
    registered.add(parameter)
  }
  return site.mapping.record ? prop + '?.site === ' + JSON.stringify(site.mapping.record.namespace) :
    prop + ' === ' + JSON.stringify(site.id)
}
