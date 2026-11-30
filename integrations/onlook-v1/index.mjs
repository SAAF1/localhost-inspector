import { createHash } from 'node:crypto'
import traverse from '@babel/traverse'
import * as t from '@babel/types'
import { parseAuthoredJsx } from '../../scripts/flow/authored-forwarding.mjs'
import { addClassToNode, addOidToOpening, oidAttribute, translateRadius } from './donor.mjs'

const walk = traverse.default
const marker = 'data-li-onlook-source'
const revisionAttribute = 'data-li-revision'
const preparationAttributes = [oidAttribute, revisionAttribute, marker]
const simpleRadius = /^rounded(?:-(?:2xs|xs|sm|md|lg|xl|[2-9]xl|none|full|\[(?:0|\d+(?:\.\d+)?px)\]))?$/
const numericPixels = /^([0-9]{1,3})(\.[0-9]{1,3})?px$/
export const onlookSite = site => /^onlook-[a-f0-9]{20}$/.test(site ?? '')
const hash = value => createHash('sha256').update(value).digest('hex')
const attrName = attribute => attribute?.name?.name
const attribute = (opening, name) => opening.attributes.find(item => attrName(item) === name)

function openings(text) {
  const result = []
  walk(parseAuthoredJsx(text), { JSXElement({ node }) { result.push(node) } })
  return result
}

function literalRadius(opening, text) {
  const tag = opening.name.name
  const classes = opening.attributes.filter(item => attrName(item) === 'className')
  const [className] = classes
  if (!/^[a-z][a-z0-9]*$/.test(tag ?? '') || classes.length !== 1 || !t.isStringLiteral(className.value) ||
      opening.attributes.some(item => t.isJSXSpreadAttribute(item) || ['style', 'class'].includes(attrName(item)))) return
  const { value, start, end } = className.value
  // Keep the original quote, source offsets, whitespace and unrelated classes.
  if (text.slice(start + 1, end - 1) !== value || /[\r\n]/.test(value)) return
  const tokens = [...value.matchAll(/\S+/g)].filter(match => /rounded|border-radius/.test(match[0]))
  if (tokens.length !== 1 || !simpleRadius.test(tokens[0][0])) return
  const [match] = tokens
  return { tag, className, value, token: match[0], start: start + 1 + match.index }
}

function editText(text, changes) {
  for (const { start, end, value } of [...changes].sort((a, b) => b.start - a.start)) {
    text = text.slice(0, start) + value + text.slice(end)
  }
  return text
}

function jsxString(value) {
  return `"${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')}"`
}

export function prepareOnlook(text, file) {
  const basis = hash(text)
  const edits = []
  const map = []
  for (const { openingElement: opening } of openings(text)) {
    if (opening.attributes.some(item => preparationAttributes.includes(attrName(item))))
      throw Error('The source already uses a reserved Onlook or Inspector JSX attribute.')
    const className = attribute(opening, 'className')
    if (!className || !/^[a-z][a-z0-9]*$/.test(opening.name.name ?? '') ||
        !/rounded|border-radius/.test(text.slice(className.start, className.end))) continue
    const owner = literalRadius(opening, text)
    const oid = hash(JSON.stringify([file, opening.start, opening.name.name])).slice(0, 20)
    const site = 'onlook-' + oid
    const revision = hash(JSON.stringify([file, basis, oid]))
    const payload = { site, revision, file, tag: opening.name.name, className: owner?.value ?? null }
    const oidNode = addOidToOpening(opening, oid)
    const start = opening.end - (opening.selfClosing ? 2 : 1)
    edits.push({ start, end: start, value: ` ${oidNode.name.name}=${jsxString(oidNode.value.value)} ${revisionAttribute}=${jsxString(revision)} ${marker}=${jsxString(JSON.stringify(payload))}` })
    map.push({ ...payload, opening: opening.start, supported: Boolean(owner) })
  }
  return { text: editText(text, edits), map, basis }
}

function preparedOpenings(text) {
  const found = new Map()
  for (const node of openings(text)) {
    const opening = node.openingElement
    const touched = opening.attributes.filter(attr => preparationAttributes.includes(attrName(attr)))
    if (!touched.length) continue
    const [oid, revision, data] = touched
    if (touched.length !== 3 || !touched.every((attr, i) => attrName(attr) === preparationAttributes[i] &&
        t.isStringLiteral(attr.value) && attr === opening.attributes.at(i - 3))) {
      throw Error('Onlook preparation markers are incomplete or duplicated.')
    }
    const payload = JSON.parse(data.value.value)
    const { site, file, tag } = payload
    if (!onlookSite(site) || site.slice(7) !== oid.value.value || payload.revision !== revision.value.value ||
        tag !== opening.name.name || found.has(site) || typeof file !== 'string' ||
        text[oid.start - 1] !== ' ' || text.slice(oid.end, revision.start) !== ' ' ||
        text.slice(revision.end, data.start) !== ' ' || !/^\s*\/?\s*>$/.test(text.slice(data.end, opening.end))) {
      throw Error('Onlook preparation markers no longer identify a unique authored JSX opening.')
    }
    found.set(site, { node, payload, insertion: { start: oid.start - 1, end: data.end, value: '' } })
  }
  return found
}

export function removeOnlookPreparation(text) {
  return editText(text, [...preparedOpenings(text).values()].map(({ insertion }) => insertion))
}

export function planOnlookRadius(text, change) {
  const { prepared, requested, property, target } = change
  if (!onlookSite(prepared?.site) || property !== 'border-radius' || !numericPixels.test(requested) ||
      prepared.mapping || prepared.field || prepared.part || prepared.instance !== undefined)
    throw Error('This Onlook source request is outside the literal shared radius contract.')
  const owners = preparedOpenings(text)
  const candidate = owners.get(prepared.site)
  const owner = candidate && literalRadius(candidate.node.openingElement, text)
  if (!owner) throw Error('Onlook needs one literal radius class on an intrinsic JSX opening.')
  const { payload } = candidate
  if (payload.file !== prepared.file || payload.revision !== prepared.revision || payload.tag !== target.tag ||
      payload.className !== owner.value) throw Error('The prepared Onlook source owner changed.')
  const original = editText(text, [...owners.values()].map(({ insertion }) => insertion))
  if (prepareOnlook(original, prepared.file).text !== text) throw Error('The prepared Onlook source basis changed.')

  const newToken = translateRadius(requested)
  const literal = owner.className.value
  // Let the donor merge the radius group, while Inspector keeps source trivia
  // and class order outside that group byte-for-byte.
  literal.value = owner.token
  addClassToNode(candidate.node, newToken)
  if (!newToken || literal.value !== newToken || newToken === owner.token)
    throw Error('Onlook did not produce a distinct bounded radius class.')
  const generated = editText(text, [{ start: owner.start, end: owner.start + owner.token.length, value: literal.value }])
  return { generated, sourceOwner: { site: payload.site, file: payload.file, tag: payload.tag },
    beforeClass: owner.token, afterClass: newToken, beforeDigest: hash(text), afterDigest: hash(generated) }
}
