import { realpathSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { currentSourceBasis, journalVerificationIdentity, requireJournalIdentity, requireSourceBasis, requireSourceReceipt,
  sourceVerificationBasis, withSourceLock } from '../source-verification.mjs'
import { proposalJournalState } from './proposal-journal.mjs'
import { checkpointTree, keepProposalCheckpoint, readProposalRecord, saveProposal } from './proposal-record.mjs'
import { applySourcePatch, candidateFiles, files, git, mergedSourceTree, snapshot, sourcePatch, treeFiles } from './proposal-source.mjs'

export function candidateSourceBasis(record, artifacts) {
  return currentSourceBasis(record.appRoot, { originalRoot: record.sourceRoot, artifactPaths: artifacts })
}

export function candidateSourceTree(record) {
  return snapshot(record.appRoot, record.appRoot, record.basis, candidateFiles(record.appRoot, record.sourceRoot))
}

function originalTree(record, expected) {
  const names = files(record.sourceRoot)
  if (expected) names.push(...treeFiles(record.appRoot, expected))
  return snapshot(record.sourceRoot, record.appRoot, record.basis, [...new Set(names)])
}

function recoveryTrees(record) {
  return [checkpointTree(record, record.application.before), checkpointTree(record, record.application.after)]
}

function canApply(record, from, to, patch = sourcePatch(record.appRoot, from, to)) {
  try { applySourcePatch(record.appRoot, record.sourceRoot, patch, { check: true }); return true }
  catch (error) { if (error.status === 1) return false; throw error }
}

function coldApplicationPhase(record) {
  const [before, after] = recoveryTrees(record)
  const current = originalTree(record, after)
  if (current === before) return 'applying'
  if (current === after || (canApply(record, after, before) && !canApply(record, before, after))) {
    return 'awaiting-original-verification'
  }
  return canApply(record, before, after) && !canApply(record, after, before) ? 'applying' : 'application-conflict'
}

export function readProposal(directory) {
  const record = readProposalRecord(directory)
  if (record.status === 'applying') {
    record.status = coldApplicationPhase(record)
    if (record.alternatives) record.alternatives.phase = record.status
  }
  if (record.status === 'recovering') {
    const current = originalTree(record, record.application.afterRecovery)
    if (current === record.application.afterRecovery) return recoveredRecord(record)
    record.status = current === record.application.beforeRecovery ? 'awaiting-original-verification' : 'application-conflict'
    if (record.alternatives) record.alternatives.phase = record.status
  }
  if (record.candidateWrite) record.status = 'candidate-recovery'
  return record
}

export function withProposalAuthority(directory, work) {
  const path = realpathSync(directory)
  const initial = readProposalRecord(path)
  return withSourceLock(initial.sourceRoot, () => withSourceLock(initial.appRoot, () => work(path, readProposal(path))))
}

async function journalFacts(directory, record, journal) {
  if (journal && typeof journal.sourceState !== 'function') throw Error('Expected a trusted source journal adapter.')
  const original = journal ? await journal.sourceState() : null
  if (original?.sourceRoot && original.sourceRoot !== record.sourceRoot) throw Error('The journal belongs to a different original source.')
  const candidate = proposalJournalState(directory)
  if (candidate?.pending) throw Error('Inspector refinements are still pending in the candidate. Apply and verify them in that candidate before proceeding.')
  return { original, candidate }
}

function selectedAlternative(alternatives) {
  if (!alternatives) return null
  const { setId, revision, choiceId, requestId } = alternatives
  return { setId, revision, choiceId, requestId }
}

async function currentVerification(directory, record, { stage, journal, operationIds = [], artifactPaths, checkJournal }) {
  if (stage === 'candidate' && record.status !== 'draft') throw Error('Expected an active draft proposal.')
  if (stage === 'original' && record.status !== 'awaiting-original-verification') throw Error('Apply the verified candidate before ordinary original-source verification.')
  if (!['candidate', 'original'].includes(stage)) throw Error('Expected a candidate or original verification stage.')
  if (operationIds.length) throw Error('Complete source journal operations through their original handoff authority.')
  const { sourceRoot, appRoot, basis, alternatives, application } = record
  if (alternatives && !journal) throw Error('Source alternatives need their original Inspector journal.')
  const { original, candidate } = await journalFacts(directory, record, journal)
  await checkJournal?.({ record: structuredClone(record), journalState: structuredClone(original), candidateJournal: structuredClone(candidate) })
  const source = stage === 'candidate' ? candidateSourceBasis(record, artifactPaths) : currentSourceBasis(sourceRoot, { artifactPaths })
  if (stage === 'candidate' && alternatives && (alternatives.phase !== 'awaiting-candidate-verification' ||
    alternatives.choiceId === 'original' || alternatives.sourceDigest !== source.digest &&
    alternatives.sourceDigest !== candidateSourceBasis(record).digest)) {
    throw Error('The selected alternatives must have a current cleaned candidate before verification.')
  }
  if (stage === 'original') {
    requireJournalIdentity(original, application.originalJournal)
    requireSourceBasis(application.candidateVerification.basis.source)
    const intended = recoveryTrees(record)[1]
    if (originalTree(record, intended) !== intended ||
      (application.originalDigest && currentSourceBasis(sourceRoot).digest !== application.originalDigest)) {
      throw Object.assign(Error('The applied original source changed. Recover or reconcile the application before re-verifying.'), { code: 'STALE_SOURCE' })
    }
  }
  return sourceVerificationBasis({ stage, projectId: original?.projectId ?? candidate?.projectId ?? sourceRoot,
    source, journal: original, operationIds, selection: selectedAlternative(alternatives), proposal: { directory, appRoot, sourceRoot, basis,
      candidateJournal: candidate ? journalVerificationIdentity(candidate) : null, application: stage === 'original' ? application.after : null } })
}

export async function proposalVerificationBasis(directory, options) {
  directory = realpathSync(directory)
  return currentVerification(directory, readProposal(directory), options)
}

async function checkReceipt(directory, record, receipt, journal, stage, checkJournal) {
  const { basis } = requireSourceReceipt(receipt)
  const expected = await currentVerification(directory, record, { stage, journal,
    operationIds: basis.operationIds, artifactPaths: basis.source.artifacts, checkJournal })
  if (!isDeepStrictEqual(basis.proposal?.candidateJournal, expected.proposal.candidateJournal)) {
    throw Object.assign(Error('The candidate Inspector journal changed. Verify the current proposal again.'), { code: 'STALE_JOURNAL' })
  }
  return requireSourceReceipt(receipt, expected)
}

// Test hooks are trusted in-process barriers through the actual write and
// publication branches. Host routes never accept a hook from a request.
export async function applyProposal(directory, { receipt, journal, checkJournal, beforeWrite, afterWrite } = {}) {
  return withProposalAuthority(directory, async (path, record) => {
    await checkReceipt(path, record, receipt, journal, 'candidate', checkJournal)
    const { appRoot, sourceRoot, basis } = record
    const candidate = candidateSourceTree(record)
    if (candidate === git(appRoot, ['rev-parse', basis + '^{tree}']).toString().trim()) {
      throw Error('The proposal has no source changes to apply.')
    }
    const original = originalTree(record)
    const originalBasis = currentSourceBasis(sourceRoot)
    const merged = mergedSourceTree(appRoot, basis, original, candidate)
    if (merged === original) throw Error('The proposal has no unapplied source changes.')
    const patch = sourcePatch(appRoot, original, merged)
    const applying = { ...record, authorityVersion: 1, status: 'applying', application: {
      ...(record.application ? { previousRecovery: record.application } : {}),
      before: keepProposalCheckpoint(record, original, 'Before applying proposal'),
      candidate: keepProposalCheckpoint(record, candidate, 'Verified candidate'),
      after: keepProposalCheckpoint(record, merged, 'Intended original result'),
      candidateVerification: receipt, originalJournal: receipt.basis.journal,
    } }
    const draft = { ...record }
    if (applying.alternatives) {
      applying.alternatives = { ...applying.alternatives, phase: 'applying' }
    }
    await beforeWrite?.()
    await checkReceipt(path, record, receipt, journal, 'candidate', checkJournal)
    requireSourceBasis(originalBasis)
    saveProposal(path, applying)
    try {
      applySourcePatch(appRoot, sourceRoot, patch)
    } catch (error) {
      if (originalTree(record, merged) === original) saveProposal(path, draft)
      throw error
    }
    await afterWrite?.()
    if (originalTree(record, merged) !== merged) {
      applying.status = 'application-conflict'
      if (applying.alternatives) applying.alternatives.phase = applying.status
      saveProposal(path, applying)
      throw Object.assign(Error('Original source changed during application. The unaccepted patch is available for recovery.'), { code: 'STALE_SOURCE' })
    }
    const actualTree = originalTree(record, merged)
    applying.application.after = keepProposalCheckpoint(record, actualTree, 'Actual original source result')
    applying.application.originalDigest = currentSourceBasis(sourceRoot).digest
    applying.status = 'awaiting-original-verification'
    if (applying.alternatives) applying.alternatives.phase = applying.status
    saveProposal(path, applying)
    return applying
  })
}

export async function acceptProposal(directory, { receipt, journal, checkJournal, beforePublish } = {}) {
  return withProposalAuthority(directory, async (path, record) => {
    await checkReceipt(path, record, receipt, journal, 'original', checkJournal)
    await beforePublish?.()
    await checkReceipt(path, record, receipt, journal, 'original', checkJournal)
    const accepted = { ...record, status: 'accepted', verification: receipt }
    if (accepted.alternatives) accepted.alternatives = { ...accepted.alternatives, phase: 'accepted' }
    saveProposal(path, accepted, () => requireSourceReceipt(receipt))
    return accepted
  })
}

function recoveredRecord(record) {
  return { ...record, status: 'draft', application: { ...record.application, recovered: true },
    ...(record.alternatives ? { alternatives: { ...record.alternatives, phase: 'recovered' } } : {}) }
}

export async function recoverUnacceptedProposal(directory) {
  return withProposalAuthority(directory, (path, record) => {
    if (!['applying', 'awaiting-original-verification', 'application-conflict'].includes(record.status) || !record.application) {
      if (record.status === 'draft' && record.application?.recovered) return record
      throw Error('No unaccepted original-source application can be recovered.')
    }
    const { appRoot, sourceRoot } = record
    const [before, after] = recoveryTrees(record)
    if (record.status === 'applying' && canApply(record, before, after) && !canApply(record, after, before)) {
      const recovered = recoveredRecord(record)
      saveProposal(path, recovered)
      return recovered
    }
    const reverse = sourcePatch(appRoot, after, before)
    if (!canApply(record, after, before, reverse)) throw Error('Recovery overlaps later original source changes. The current source and application were preserved.')
    const current = originalTree(record, after)
    const planned = mergedSourceTree(appRoot, record.application.after, current, before)
    const source = currentSourceBasis(sourceRoot)
    const recovering = { ...record, status: 'recovering', application: { ...record.application,
      beforeRecovery: current, afterRecovery: planned,
      recoveryBefore: keepProposalCheckpoint(record, current, 'Before recovering unaccepted source'),
      recoveryAfter: keepProposalCheckpoint(record, planned, 'Intended recovered source') } }
    requireSourceBasis(source)
    saveProposal(path, recovering)
    applySourcePatch(appRoot, sourceRoot, reverse)
    if (originalTree(record, planned) !== planned) throw Error('Original source changed during recovery. Review the retained application.')
    const recovered = recoveredRecord(recovering)
    saveProposal(path, recovered)
    return recovered
  })
}
