import { isDeepStrictEqual } from 'node:util'
import { authoredOwnerFrom, authoredOwnerKey, sourceOperationWinners } from './journal-lineage.mjs'
import { requireRevision } from './journal-operations.mjs'
import { activeSourceOperations } from './source-handoff.mjs'

function checkBaseline(utility, observed, themeRadius) {
  const suffix = /^rounded-(2xs|xs|sm|md|lg|xl|[2-9]xl)$/.exec(utility)?.[1]
  if (suffix && typeof observed === 'string' && /^\d{1,3}(?:\.\d{1,3})?px$/.test(observed) &&
    themeRadius?.variable === '--radius-' + suffix && themeRadius.pixels === observed) return
  const literal = utility.match(/^rounded-\[(0|\d+(?:\.\d+)?px)\]$/)?.[1]
  const sourceValue = literal === '0' || utility === 'rounded-none' ? 0 : Number.parseFloat(literal)
  if (typeof observed !== 'string' || !/^\d+(?:\.\d+)?px$/.test(observed) || !Number.isFinite(sourceValue) ||
    Number.parseFloat(observed) !== sourceValue) throw Error('The unprojected shared radius does not match the current authored pixel value.')
}

export function requalificationObservation(observed, expectedRevision) {
  if (!observed || typeof observed.generation !== 'string' || !observed.generation || observed.generation.length > 200 ||
    typeof observed.route !== 'string' || !observed.route.startsWith('/') || observed.route.length > 3000 ||
    observed.journalRevision !== expectedRevision || !Number.isSafeInteger(observed.memberCount) || observed.memberCount < 1 ||
    !Array.isArray(observed.pendingIds) || !observed.pendingIds.length || observed.pendingIds.length > 100 ||
    new Set(observed.pendingIds).size !== observed.pendingIds.length ||
    observed.pendingIds.some(id => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))) {
    throw Error('Select the current unprojected shared radius and reopen the saved operation.')
  }
  const authoredOwner = authoredOwnerFrom(observed.authoredOwner)
  checkBaseline(authoredOwner.utility, observed.baseline, observed.themeRadius)
  return { ...observed, authoredOwner }
}

export function recordSourceRequalification(journal, { expectedRevision, operationId, observed, owner, route }) {
  requireRevision({ expectedRevision }, journal)
  observed = requalificationObservation(observed, expectedRevision)
  owner = authoredOwnerFrom(owner)
  if (!isDeepStrictEqual(owner, observed.authoredOwner)) throw Error('The selected app owner differs from the current parsed source.')
  const grouped = activeSourceOperations(journal)
  const winners = sourceOperationWinners(grouped)
  const lineage = [...winners].filter(([, winner]) => winner === operationId).map(([id]) => id)
  if (!lineage.length || lineage.length !== observed.pendingIds.length ||
    lineage.some(id => !observed.pendingIds.includes(id) || journal.sourceWrites?.[id])) {
    throw Error('The original pending lineage changed or includes an unresolved physical source write.')
  }
  const edits = lineage.map(id => grouped.get(id))
  if (edits.some(group => group.length !== 1)) throw Error('This shared radius needs one qualified write per gesture.')
  const ordered = edits.map(([edit]) => edit)
  const first = ordered[0]
  const previous = first.authoredOwner
  if (previous.revision === owner.revision || authoredOwnerKey(previous) !== authoredOwnerKey(owner) ||
    ordered.some((edit, index) => edit.property !== 'border-radius' || edit.route !== route || edit.frameState !== observed.frameState ||
      !isDeepStrictEqual(edit.authoredOwner, previous) || (index > 0 && edit.before !== ordered[index - 1].observed))) {
    throw Error('The pending shared radius has no compatible, ordered source change for this selected app scope.')
  }
  const ids = new Set(ordered.map(edit => edit.id))
  journal.edits = journal.edits.map(edit => ids.has(edit.id) ? { ...edit, authoredOwner: owner,
    ...(edit === first ? { before: observed.baseline } : {}) } : edit)
  journal.sourceRequalifications = [...(journal.sourceRequalifications ?? []), {
    operationId, operationIds: lineage, previousOwner: previous, owner, previousBaseline: first.before, baseline: observed.baseline,
  }]
  journal.revision++
  return { revision: journal.revision, operationIds: lineage, baseline: observed.baseline }
}
