import { createHash } from 'node:crypto'
import { parse } from '@babel/parser'
import MagicString from 'magic-string'
import { oidAttribute, oidForOpening, replaceRadiusClass, translateRadius } from './donor.mjs'

const marker = 'data-li-onlook-source'
const revisionAttribute = 'data-li-revision'
const reserved = new Set([marker, revisionAttribute, oidAttribute])
const hostTag = /^[a-z][a-z0-9]*$/
const simpleRadius = /^rounded(?:-(?:2xs|xs|sm|md|lg|xl|[2-9]xl|none|full|\[(?:0|\d+(?:\.\d+)?px)\]))?$/
const radiusMention = /rounded|border(?:-[\w-]+)?-radius/
const supportedValue = /^\d{1,3}(?:\.\d{1,3})?px$/
const digest = value => createHash('sha256').update(value).digest('hex')
const attrName = attribute => attribute.name?.name

export const onlookSite = value => typeof value === 'string' && /^onlook-[a-f0-9]{20}$/.test(value)
export const onlookSourceKey = canonicalRoot => digest(JSON.stringify(['onlook-v1', canonicalRoot]))

export function onlookSourceFile(file) {
  return typeof file === 'string' && /\.[jt]sx?$/.test(file) && !/[\\\x00-\x1f:#?]/.test(file) &&
    file.split('/').every(part => part && !['.', '..', '.git', 'node_modules'].includes(part))
}

function cleanOpenings(text) {
  const { program } = parse(text, {
    sourceType: 'unambiguous',
    plugins: ['jsx', 'typescript', 'decorators-legacy'],
  })
  const sites = []
  function visit(node, path) {
    if (!node?.type) return
    if (node.type === 'JSXOpeningElement') sites.push({ opening: node, path })
    for (const [key, child] of Object.entries(node)) {
      if (Array.isArray(child)) {
        child.forEach((item, index) => visit(item, `${path}.${key}[${index}]`))
      } else if (child?.type) visit(child, `${path}.${key}`)
    }
  }
  visit(program, '')
  return sites
}

function literalRadius(opening, text) {
  const classes = opening.attributes.filter(item => attrName(item) === 'className')
  if (!classes.some(item => radiusMention.test(text.slice(item.start, item.end)))) return null
  if (opening.attributes.some(item => reserved.has(attrName(item)))) {
    return { reason: 'The source already declares an Inspector or Onlook marker.' }
  }
  if (classes.length !== 1 || opening.attributes.some(item => item.type === 'JSXSpreadAttribute' ||
      ['style', 'class'].includes(attrName(item)))) {
    return { reason: 'The source has a spread, inline style, or multiple class owners.' }
  }
  const literal = classes[0].value
  if (literal?.type !== 'StringLiteral') return { reason: 'The source uses an expression for its radius class.' }
  const { value, start, end } = literal
  const tokens = [...value.matchAll(/\S+/g)].filter(match => radiusMention.test(match[0]))
  if (text.slice(start + 1, end - 1) !== value || /[\r\n]/.test(value) ||
      tokens.length !== 1 || !simpleRadius.test(tokens[0][0])) {
    return { reason: 'Use a single unqualified, all-corner radius utility in a literal class.' }
  }
  const [match] = tokens
  return { className: value, utility: match[0], start: start + 1 + match.index }
}

function sourceOwners(text, file, sourceRoot) {
  if (!onlookSourceFile(file) || !/^[a-f0-9]{64}$/.test(sourceRoot ?? ''))
    throw Error('The Onlook source root or JSX file is invalid.')
  const basis = digest(text)
  return cleanOpenings(text).flatMap(({ opening, path }) => {
    const tag = opening.name.type === 'JSXIdentifier' && opening.name.name
    if (!hostTag.test(tag)) return []
    const radius = literalRadius(opening, text)
    if (!radius) return []
    const site = 'onlook-' + digest(JSON.stringify([sourceRoot, file, path, tag])).slice(0, 20)
    const revision = digest(JSON.stringify([site, basis]))
    const { className = null, utility = null, reason, start } = radius
    return [{ opening, start, owner: { site, revision, file, tag, className, utility, sourceRoot }, reason }]
  })
}

const jsxString = value => `"${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}"`

export function prepareOnlook(text, file, sourceRoot) {
  const code = new MagicString(text)
  const sites = []
  for (const { owner, opening, reason } of sourceOwners(text, file, sourceRoot)) {
    // Never mask an authored attribute. A marked ancestor or the writer still
    // refuses unsupported descendants without inferring ownership for them.
    if (opening.attributes.some(item => reserved.has(attrName(item)))) continue
    const oid = oidForOpening(owner.site.slice(7))
    const start = opening.end - (opening.selfClosing ? 2 : 1)
    const value = ` ${oid.name}=${jsxString(oid.value)} ${revisionAttribute}=${jsxString(owner.revision)} ${marker}=${jsxString(JSON.stringify({ ...owner, reason }))}`
    code.appendLeft(start, value)
    sites.push({ owner, reason, insertion: { start, value } })
  }
  return { code, sites }
}

function matchingSite(text, owner) {
  if (!onlookSite(owner?.site)) throw Error('Select a qualified shared radius owner.')
  const found = sourceOwners(text, owner.file, owner.sourceRoot).find(site => site.owner.site === owner.site)
  if (!found) throw Error('The authored radius opening moved or was replaced. Reselect it in the current app.')
  if (found.reason) throw Error(found.reason)
  return found
}

const sameOwner = (before, after) => before.revision === after.revision && before.tag === after.tag &&
  before.className === after.className && before.utility === after.utility

export function requalifyOnlookRadius(text, owner) {
  const current = matchingSite(text, owner)
  if (sameOwner(owner, current.owner)) return current.owner
  if (typeof owner.utility !== 'string' || !simpleRadius.test(owner.utility))
    throw Error('The earlier radius utility is missing or unsupported.')
  // Reversing just the current token must reproduce the exact earlier source
  // revision. A different envelope is a recoverable conflict.
  const prior = replaceRadiusClass(text, current.start, current.owner.utility, owner.utility)
  const priorSite = matchingSite(prior, owner)
  if (!sameOwner(owner, priorSite.owner)) throw Error('The authored radius owner changed. Review the pending edit against the current app.')
  return current.owner
}

export function planOnlookRadius(text, { authoredOwner, property, requested }) {
  if (property !== 'border-radius' || !supportedValue.test(requested ?? ''))
    throw Error('Enter a shared corner radius from 0 to 999.999px.')
  const current = matchingSite(text, authoredOwner)
  if (!sameOwner(authoredOwner, current.owner)) throw Error('The authored radius owner changed. Review the pending edit against the current app.')
  const beforeClass = current.owner.utility
  const afterClass = translateRadius(requested)
  const generated = replaceRadiusClass(text, current.start, beforeClass, afterClass)
  return { generated, beforeClass, afterClass, beforeDigest: digest(text), afterDigest: digest(generated) }
}
