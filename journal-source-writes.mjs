import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { requireRevision } from './journal-operations.mjs'
import { authoredOwnerKey } from './journal-lineage.mjs'
import { buildSourceHandoff } from './source-handoff.mjs'
import { validatePath } from './scripts/proposal-source.mjs'

const hash = bytes => createHash('sha256').update(bytes).digest('hex')

export function sourceWriteOperation(state, operationId, owner) {
  const operation = state.operations.find(item => item.id === operationId && item.status === 'pending')
  const authored = operation?.sourceOwner
  if (!authored || typeof authored !== 'object' || operation.changes.length !== 1 ||
    operation.changes[0].property !== 'border-radius' || (owner && authoredOwnerKey(owner) !== authoredOwnerKey(authored))) {
    throw Error('The saved operation no longer owns this qualified source write.')
  }
  return operation
}

function changedBytes(before, after) {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let oldEnd = before.length
  let newEnd = after.length
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd-- }
  return { offset: start, before: before.subarray(start, oldEnd).toString('base64'), after: after.subarray(start, newEnd).toString('base64') }
}

export function sourceWritePlan({ patch, operation, basis, previous }) {
  const { path, expected, replacement } = patch
  if (path !== operation.sourceOwner.file) throw Error('The prepared file does not own this saved operation.')
  const beforeHash = hash(expected)
  const afterHash = hash(replacement)
  if (previous && (previous.state === 'written' || previous.path !== path || previous.beforeHash !== beforeHash || previous.afterHash !== afterHash)) {
    throw Error('A previous source write needs verification or conflict review before replacing it.')
  }
  return { version: 1, id: previous?.id ?? randomUUID(), state: 'applying', path, beforeHash, afterHash,
    delta: changedBytes(expected, replacement), owner: operation.sourceOwner, request: operation.changes[0].requested, sourceBasis: basis }
}

export function inspectSourceWriteState(root, application) {
  if (!application) return null
  try {
    const stat = validatePath(root, application.path)
    if (!stat?.isFile()) return { status: 'conflict', application }
    const actual = hash(readFileSync(join(root, application.path)))
    if (actual === application.afterHash) return { status: 'awaiting-verification', application }
    if (actual === application.beforeHash && application.state === 'applying') return { status: 'retry', application }
  } catch { /* A missing or replaced path remains an explicit conflict. */ }
  return { status: 'conflict', application }
}

export function recordSourceWrite(binding, journal, { expectedRevision, operationId, application }) {
  requireRevision({ expectedRevision }, journal)
  const operation = sourceWriteOperation(buildSourceHandoff(binding, journal), operationId, application?.owner)
  if (application?.version !== 1 || !['applying', 'written'].includes(application.state) ||
    !/^[a-f0-9-]{36}$/.test(application.id) || application.path !== operation.sourceOwner.file ||
    application.request !== operation.changes[0].requested || application.sourceBasis?.root !== binding.source ||
    !/^[a-f0-9]{64}$/.test(application.beforeHash) || !/^[a-f0-9]{64}$/.test(application.afterHash) ||
    !Number.isSafeInteger(application.delta?.offset) || application.delta.offset < 0 ||
    [application.delta.before, application.delta.after].some(delta => typeof delta !== 'string' || delta.length > 4096)) {
    throw Error('Expected a bounded source application intent for this journal operation.')
  }
  const previous = journal.sourceWrites?.[operationId]
  if (application.state === 'written' && (previous?.id !== application.id || previous.state !== 'applying' ||
    previous.beforeHash !== application.beforeHash || previous.afterHash !== application.afterHash ||
    application.resultBasis?.root !== binding.source)) {
    throw Error('A matching prepared source application is required.')
  }
  if (application.state === 'applying' && previous && (previous.id !== application.id || previous.state !== 'applying' ||
    previous.beforeHash !== application.beforeHash || previous.afterHash !== application.afterHash)) {
    throw Error('A previous source application needs verification or conflict review.')
  }
  journal.sourceWrites = { ...journal.sourceWrites, [operationId]: application }
  journal.revision++
  return { revision: journal.revision }
}
