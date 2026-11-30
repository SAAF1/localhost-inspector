// Adapted from Onlook v1 at 423e2e924366419e418ee049093872d535eea41a.
// Inspector supplies the qualified intrinsic JSX opening and one radius group.
export const oidAttribute = 'data-oid'

// packages/parser/src/ids.ts: addOidsToAst -> createOidAttribute.
export function oidForOpening(oid) {
  return { name: oidAttribute, value: oid }
}

// packages/utility/src/tailwind.ts: border-radius with useAllDefaultValues=false.
export function translateRadius(value) {
  return Number.parseFloat(value) === 0 ? 'rounded-none' : `rounded-[${value}]`
}

// packages/parser/src/code-edit/style.ts: addClassToNode's literal branch.
// The proof admits exactly one conflicting radius token, so its merge is a
// replacement. Use original source offsets to preserve quote and whitespace.
export function replaceRadiusClass(text, start, previous, next) {
  return text.slice(0, start) + next + text.slice(start + previous.length)
}

// apps/web/client/src/components/store/editor/code/index.ts: writeRequest and
// write's caught error channel. Inspector retains physical write authority.
export async function writeOnlookRequest(write, onError) {
  try {
    return { result: await write() }
  } catch (error) {
    onError(error)
  }
}
