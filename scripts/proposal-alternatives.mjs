import { applyCheckedSourcePatch, checkedSourcePatch, journalVerificationIdentity,
  requireJournalIdentity, requireSourceBasis } from '../source-verification.mjs'
import { candidateSourceBasis, candidateSourceTree, readProposal, withProposalAuthority } from './proposal-authority.mjs'
import { proposalJournalState } from './proposal-journal.mjs'
import { checkpointTree, keepProposalCheckpoint, saveProposal } from './proposal-record.mjs'
import { applySourcePatch, git, snapshotFilePatch, sourcePatch } from './proposal-source.mjs'

function validIdentity(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 300 && !/[\u0000-\u001f]/.test(value)
}

function validateAlternatives(next, prior) {
  if (next?.version !== 1 || !validIdentity(next.setId) || !validIdentity(next.choiceId) || !validIdentity(next.requestId) ||
    !validIdentity(next.phase) || !Number.isSafeInteger(next.revision) || next.revision < 0 ||
    (prior && (next.revision !== prior.revision + 1 || prior.setId !== next.setId && prior.phase !== 'discarded'))) {
    throw Error('Expected the same alternatives set with its next revision and current request and choice.')
  }
}

export function readProposalSnapshot(directory, checkpoint, path) {
  const record = readProposal(directory)
  checkpointTree(record, checkpoint)
  if (typeof path !== 'string' || !path || path.split('/').some(part => !part || ['.', '..', '.git'].includes(part)) || /[\\\u0000]/.test(path)) {
    throw Error('Expected a relative proposal snapshot file path.')
  }
  return git(record.appRoot, ['show', checkpoint + ':' + path])
}

function candidateRecord(record, alternatives) {
  const { candidateWrite, ...previous } = record
  return { ...previous, authorityVersion: 1, status: 'draft', alternatives: { ...alternatives, sourceDigest: candidateSourceBasis(record).digest } }
}

export async function updateProposalAlternatives(directory, { expectedRevision, journal, update, afterWrite } = {}) {
  return withProposalAuthority(directory, async (path, record) => {
    if (record.status !== 'draft' || typeof update !== 'function') throw Error('Expected an active draft alternatives authority.')
    const prior = record.alternatives
    if (expectedRevision !== (prior?.revision ?? null)) throw Object.assign(Error('The alternatives changed. Reload and review the current set.'), { code: 'STALE_ALTERNATIVES' })
    if (typeof journal?.sourceState !== 'function') throw Error('Source alternatives need their original Inspector journal.')
    const journalState = await journal.sourceState()
    if (journalState.sourceRoot && journalState.sourceRoot !== record.sourceRoot) throw Error('The journal belongs to a different original source.')
    const journalIdentity = journalVerificationIdentity(journalState)
    const candidateJournal = proposalJournalState(path)
    const candidateBasis = candidateSourceBasis(record)
    let planned
    function writeCandidate(request) {
      if (planned) throw Error('An alternatives action can write one qualified candidate file.')
      requireSourceBasis(candidateBasis)
      const patch = checkedSourcePatch(record.appRoot, request)
      const beforeTree = candidateSourceTree(record)
      const afterTree = snapshotFilePatch(record.appRoot, beforeTree, patch)
      const before = keepProposalCheckpoint(record, beforeTree, 'Before alternatives source change')
      const after = keepProposalCheckpoint(record, afterTree, 'Planned alternatives source change')
      planned = { patch, path: patch.path, before, after }
      return { before, after }
    }
    const next = await update({ record: structuredClone(record), alternatives: structuredClone(prior),
      candidateBasis: structuredClone(candidateBasis), journalState: structuredClone(journalState),
      candidateJournal: structuredClone(candidateJournal), writeCandidate })
    validateAlternatives(next, prior)
    requireJournalIdentity(await journal.sourceState(), journalIdentity)
    requireJournalIdentity(proposalJournalState(path), candidateJournal ? journalVerificationIdentity(candidateJournal) : null)
    requireSourceBasis(candidateBasis)
    if (planned) {
      const { patch, ...checkpoint } = planned
      saveProposal(path, { ...record, authorityVersion: 1, candidateWrite: { ...checkpoint, next, journalIdentity } })
      try { applyCheckedSourcePatch(patch) }
      catch (error) {
        if (candidateSourceTree(record) === checkpointTree(record, checkpoint.before)) saveProposal(path, record)
        throw error
      }
      await afterWrite?.()
      if (candidateSourceTree(record) !== checkpointTree(record, checkpoint.after)) {
        throw Error('Candidate source changed during publication. The retained source checkpoints are available for recovery.')
      }
    }
    const updated = candidateRecord(record, next)
    saveProposal(path, updated)
    return updated
  })
}

export async function recoverProposalCandidate(directory, { journal, complete = false, expectedCheckpoint } = {}) {
  return withProposalAuthority(directory, async (path, record) => {
    const { candidateWrite: pending } = record
    if (!pending) throw Error('No interrupted candidate write can be recovered.')
    if (expectedCheckpoint && expectedCheckpoint !== pending.after) throw Error('The interrupted candidate write changed. Reload the current recovery state.')
    const before = checkpointTree(record, pending.before)
    const after = checkpointTree(record, pending.after)
    const current = candidateSourceTree(record)
    if (current !== before && current !== after) throw Error('The candidate changed after the interrupted write. Its checkpoints were preserved for review.')
    if (complete) {
      if (current !== after) throw Error('The candidate write did not reach disk. Return to the previous alternatives state and retry.')
      if (typeof journal?.sourceState !== 'function') throw Error('Source alternatives need their original Inspector journal.')
      requireJournalIdentity(await journal.sourceState(), pending.journalIdentity)
    } else if (current === after) {
      applySourcePatch(record.appRoot, record.appRoot, sourcePatch(record.appRoot, after, before))
      if (candidateSourceTree(record) !== before) throw Error('Candidate changed during recovery. Its checkpoints were preserved for review.')
    }
    const { candidateWrite, ...previous } = record
    const updated = complete ? candidateRecord(previous, pending.next) : { ...previous, status: 'draft',
      candidateRecovery: { path: pending.path, before: pending.before, after: pending.after } }
    saveProposal(path, updated)
    return updated
  })
}
