// Excerpts adapted from Onlook v1 423e2e924366419e418ee049093872d535eea41a.
// Only intrinsic JSX, literal radius and one file are retained.
import * as t from '@babel/types'
import { twMerge } from 'tailwind-merge'

export const oidAttribute = 'data-oid'

// packages/parser/src/ids.ts: addOidsToAst -> handleMissingOid -> createOidAttribute.
// Inspector supplies a stable source-derived OID and refuses existing markers.
export function addOidToOpening(opening, oid) {
  const attribute = t.jsxAttribute(t.jsxIdentifier(oidAttribute), t.stringLiteral(oid))
  opening.attributes.push(attribute)
  return attribute
}

// packages/utility/src/tailwind.ts: border-radius propertyMap entry with
// useAllDefaultValues=false. The caller has already admitted one px literal.
export function translateRadius(value) {
  const r = { '0': 'rounded-none', '0px': 'rounded-none' }[value]
  if (r) return r
  const vals = value.split(' ').filter(v => v !== '').map(v => `-[${v}]`)
  if (vals.length === 1) return `rounded${vals[0]}`
  return ''
}

// packages/parser/src/code-edit/style.ts: addClassToNode literal branch.
// Only the affected utility is passed to the merger. Onlook's custom merge
// does an extra background-token reorder, which has no role in this branch.
export function addClassToNode(node, className) {
  const classNameAttr = node.openingElement.attributes.find(
    attr => t.isJSXAttribute(attr) && attr.name.name === 'className',
  )
  if (t.isStringLiteral(classNameAttr?.value)) {
    classNameAttr.value.value = twMerge(classNameAttr.value.value, className)
  }
}

// apps/web/client/src/components/store/editor/code/index.ts: writeRequest's
// backend call and write's caught failure channel, with the shell/UI omitted.
export async function writeOnlookRequest(codeEditor, diff, addCodeApplicationError) {
  try {
    await codeEditor.writeFile(diff.path, diff.generated)
  } catch (error) {
    addCodeApplicationError(error)
  }
}
