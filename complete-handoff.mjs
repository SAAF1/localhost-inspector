import { activeSourceOperations, buildSourceHandoff, sourceJournalState } from './source-handoff.mjs'
import { sourceOperationWinners } from './journal-lineage.mjs'
import { inspectSourceWriteState } from './journal-source-writes.mjs'
import { currentSourceBasis, requireSourceReceipt, sourceVerificationBasis } from './source-verification.mjs'

export function requireHandoffReceipt(binding, journal, receipt, report, { exclude } = {}) {
  const { basis } = requireSourceReceipt(receipt)
  const state = sourceJournalState(binding, journal)
  const operationIds = report?.verified?.map(item => item?.id)
  const current = requireSourceReceipt(receipt, sourceVerificationBasis({ stage: 'handoff', projectId: binding.id,
    source: currentSourceBasis(binding.source, { exclude, artifactPaths: basis.source.artifacts }), journal: state, operationIds }))
  for (const id of current.basis.operationIds) {
    const operation = state.operations.find(item => item.id === id)
    if (typeof operation.sourceOwner === 'object' &&
      inspectSourceWriteState(binding.source, state.sourceWrites[id])?.status !== 'awaiting-verification') {
      throw Error('Verify the exact qualified source write for this operation before completing it.')
    }
  }
  return current
}

export function completeHandoff(binding, journal, report, completedAt) {
  const { projectId, verified } = report ?? {}
  if (projectId !== binding.id || !Array.isArray(verified) || verified.length === 0 || verified.length > 20) {
    throw Error('Expected a verified operation list for this project')
  }
  const pending = new Map(buildSourceHandoff(binding, journal).operations
    .filter(operation => operation.status === 'pending').map(operation => [operation.id, operation]))
  const completed = []
  for (const { id, summary } of verified.map(item => item ?? {})) {
    const operation = pending.get(id)
    if (!operation || typeof summary !== 'string' || !summary.trim() || summary.length > 800) {
      throw Error('Each completion must name a distinct pending operation and include a verification summary')
    }
    pending.delete(id)
    completed.push({ id, summary: summary.trim(), completedAt })
  }

  // A handoff can show only the edits needed to describe one source change.
  // Completion must also retire its preview-only journal members.
  const completedIds = new Set(completed.map(entry => entry.id))
  const byOperation = activeSourceOperations(journal)
  const winners = sourceOperationWinners(byOperation)
  const superseded = [...winners].flatMap(([id, winner]) => id !== winner && completedIds.has(winner)
    ? [{ id, status: 'superseded', supersededBy: winner, completedAt, edits: byOperation.get(id) }] : [])
  const retired = new Set(journal.edits.filter(edit => {
    const id = edit.group ?? edit.id
    return !edit.undone && completedIds.has(winners.get(id) ?? id)
  }).map(edit => edit.id))
  const retiredStyles = new Set(journal.edits.flatMap(edit =>
    retired.has(edit.id) && edit.pendingTextStyle ? [edit.pendingTextStyle.name] : []))
  const remaining = journal.edits.filter(edit => !retired.has(edit.id))
  const dependent = remaining.find(edit => !edit.undone && retiredStyles.has(edit.pendingTextStyleName))
  if (dependent) {
    throw Error('Pending edits still use ' + dependent.pendingTextStyleName +
      '. Verify and complete those applications first or include them in the same report.')
  }

  journal.edits = remaining
  journal.completed = [...(journal.completed ?? []), ...completed]
  if (superseded.length) journal.superseded = [...(journal.superseded ?? []), ...superseded]
  return { completed, retired: [...retired], ...(superseded.length ? { superseded } : {}) }
}
