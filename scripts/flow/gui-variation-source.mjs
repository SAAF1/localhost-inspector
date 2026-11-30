import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as proposalAuthority from '../proposal.mjs'
import { validatePath } from '../proposal-source.mjs'
import * as verification from '../../source-verification.mjs'
import { checkSourceResponse, isOwnerPath, readGenerationIntent, sourceRequest } from './gui-variation-request.mjs'
import { ORIGINAL, VARIATION_ID } from './gui-variation-protocol.mjs'

const activePhases = new Set([
  'generating', 'ready', 'keeping', 'awaiting-candidate-verification', 'awaiting-original-verification', 'recovered',
  'applying', 'application-conflict',
])
const discardPhases = new Set(['ready', 'keeping', 'awaiting-candidate-verification', 'recovered'])
const originalRecoveryPhases = new Set(['applying', 'application-conflict', 'awaiting-original-verification'])

function pendingOwner(operation) {
  const owner = operation.authoredOwner ?? operation.sourceOwner
  const path = owner?.file ?? owner?.path ?? owner
  return isOwnerPath(path) ? path : null
}

function checkPending(owner, ...journals) {
  for (const operation of journals.flatMap(journal => journal?.operations ?? [])) {
    if (operation.status === 'settled' || operation.status === 'verified') continue
    const pending = pendingOwner(operation)
    if (!pending || pending === owner) {
      throw Error('Settle the pending source edit in Inspector before exploring alternatives on this owner.')
    }
  }
}

function checkOwner(record, path) {
  const stat = validatePath(record.appRoot, path)
  if (!stat?.isFile()) throw Error('The response must edit an existing ordinary JSX or TSX owner.')
}

function currentRecord(alternatives, data) {
  if (!alternatives || data.setId !== alternatives.setId) throw Error('The alternatives set changed. Reload the current state.')
}

function redact(record, candidateBasis, reviewAvailable, basisError) {
  const state = record.alternatives
  const active = state && activePhases.has(state.phase)
  const moved = Boolean(record.successor || record.refreshedTo || state?.successor)
  const candidateRecovery = record.candidateWrite && { path: record.candidateWrite.path, checkpoint: record.candidateWrite.after }
  return {
    enabled: record.status === 'draft' && !moved,
    mutable: !moved && record.status !== 'accepted',
    reviewAvailable,
    revision: state?.revision ?? null,
    phase: state?.phase,
    candidateRecovery,
    originalRecovery: Boolean(state && originalRecoveryPhases.has(record.status)),
    ...(state && {
      setId: state.setId, route: state.route, frame: state.selection?.frame,
      owner: state.owner?.path, choices: state.choices, chosen: state.chosen, target: state.selection?.target,
      sourceDigest: state.sourceDigest,
      stale: Boolean(active && (moved || basisError || (state.sourceDigest && candidateBasis?.digest !== state.sourceDigest))),
      request: ['generating', 'keeping'].includes(state.phase) ? state.request : undefined,
      requestStale: Boolean(state.request && (state.request.authoritativeSourceRoot !== record.appRoot ||
        state.request.candidateBasis?.digest !== candidateBasis?.digest)),
      conflict: state.conflict?.message ?? (typeof state.conflict === 'string' ? state.conflict : undefined),
    }),
    ...(basisError && { conflict: basisError }),
    ...(moved && { conflict: 'This proposal was refreshed. Reopen its successor to continue the same alternatives.' }),
  }
}

function routePreview(data, alternatives) {
  const { generation, route, frame, choiceId, sourceDigest } = data.render ?? {}
  if (!VARIATION_ID.test(choiceId ?? '') || typeof generation !== 'string' || !generation ||
      generation.length > 250 || route !== alternatives.route || frame !== alternatives.selection.frame ||
      sourceDigest !== alternatives.sourceDigest ||
      !alternatives.choices.some(choice => choice.id === choiceId && choice.id !== ORIGINAL)) {
    throw Error('Show the choice in the original proposal frame before keeping it.')
  }
  return alternatives.choices.find(choice => choice.id === choiceId)
}

function nextRequest(kind, record, candidateBasis, state) {
  const request = sourceRequest({ kind, record, candidateBasis, alternatives: state })
  return { ...state, requestId: request.requestId, request }
}

function reviewStage(state) {
  if (state?.phase === 'awaiting-candidate-verification') return 'candidate'
  if (state?.phase === 'awaiting-original-verification') return 'original'
  throw Error('This alternatives set is not awaiting ordinary source review.')
}

function currentBytes(record, path) {
  return readFileSync(join(record.appRoot, path), 'utf8')
}

export function createGuiAlternativesController({
  appRoot, journal, ordinarySourceReview, verifySelection, authority = proposalAuthority, sourceVerification = verification,
}) {
  // This is the server's already bound candidate root, never a browser-supplied directory.
  const directory = dirname(appRoot)
  let openReview
  function proposal() {
    const record = authority.readProposal(directory)
    if (record.appRoot !== appRoot) throw Error('This server is not bound to the proposal source directory.')
    return record
  }
  const currentBasis = record => sourceVerification.currentSourceBasis(record.appRoot, { originalRoot: record.sourceRoot })
  function state(record = proposal()) {
    const reviewAvailable = Boolean(ordinarySourceReview)
    try { return redact(record, currentBasis(record), reviewAvailable) }
    catch (error) { return redact(record, null, reviewAvailable, error.message) }
  }

  async function change(data) {
    return authority.updateProposalAlternatives(directory, {
      expectedRevision: data.revision, journal,
      async update({ record, alternatives, candidateBasis, journalState, candidateJournal, writeCandidate }) {
        const revision = (alternatives?.revision ?? 0) + 1
        const journals = {
          original: sourceVerification.journalVerificationIdentity(journalState),
          ...(candidateJournal && { candidate: sourceVerification.journalVerificationIdentity(candidateJournal) }),
        }
        if (data.action === 'begin') {
          if (activePhases.has(alternatives?.phase)) throw Error('Finish the current alternatives before starting a new set.')
          const intent = readGenerationIntent(data)
          await verifySelection?.(record, intent.selection)
          checkPending(intent.selection.ownerHint, journalState, candidateJournal)
          return nextRequest('generate', record, candidateBasis, {
            version: 1, setId: 'v-' + randomUUID().replaceAll('-', ''), revision, phase: 'generating', choiceId: ORIGINAL,
            route: intent.selection.route, selection: intent.selection, userRequest: intent.userRequest, journals,
          })
        }
        currentRecord(alternatives, data)
        const next = { ...alternatives, revision, journals }
        const { phase, request, checkpoints, owner } = alternatives
        if (data.action === 'submit-result' && ['generating', 'keeping'].includes(phase)) {
          if (request.candidateBasis.digest !== candidateBasis.digest || request.authoritativeSourceRoot !== record.appRoot) {
            throw Error('The source changed since this request. Reissue the request for the same set before importing a result.')
          }
          const result = checkSourceResponse(alternatives, data.result)
          checkPending(result.patch.path, journalState, candidateJournal)
          checkOwner(record, result.patch.path)
          if (phase === 'keeping') {
            const original = authority.readProposalSnapshot(directory, checkpoints.before, owner.path).toString('utf8')
            checkCleanedSwitch(original, result.patch.after)
          }
          const saved = writeCandidate(result.patch)
          return phase === 'generating'
            ? { ...next, phase: 'ready', owner: result.owner, choices: result.choices, generationRequest: request,
              checkpoints: { before: saved.before, prepared: saved.after } }
            : { ...next, phase: 'awaiting-candidate-verification', checkpoints: { ...checkpoints, cleaned: saved.after } }
        }
        if (data.action === 'keep' && phase === 'ready') {
          if (alternatives.sourceDigest !== candidateBasis.digest) {
            throw Error('Candidate source changed after the alternatives were prepared. Review the source before keeping a choice.')
          }
          checkPending(owner.path, journalState, candidateJournal)
          const chosen = routePreview(data, alternatives)
          return nextRequest('keep', record, candidateBasis, { ...next, phase: 'keeping', chosen, choiceId: chosen.id })
        }
        if (data.action === 'reissue' && ['generating', 'keeping'].includes(phase)) {
          if (request.candidateBasis.digest === candidateBasis.digest && request.authoritativeSourceRoot === record.appRoot) {
            throw Error('The current request can be retried without reissuing it.')
          }
          if (phase === 'keeping' && currentBytes(record, owner.path) !==
              authority.readProposalSnapshot(directory, checkpoints.prepared, owner.path).toString('utf8')) {
            throw Error('The prepared owner changed. Reconcile the candidate source before requesting Keep again.')
          }
          checkPending(owner?.path ?? alternatives.selection.ownerHint, journalState, candidateJournal)
          return nextRequest(request.kind, record, candidateBasis, { ...next, supersedesRequestId: request.requestId })
        }
        if (data.action === 'cancel-request' && phase === 'generating') {
          return { ...next, phase: 'discarded' }
        }
        if (data.action === 'discard' && discardPhases.has(phase)) {
          checkOwner(record, owner.path)
          const checkpoint = phase === 'awaiting-candidate-verification' || phase === 'recovered' ? checkpoints.cleaned : checkpoints.prepared
          const before = authority.readProposalSnapshot(directory, checkpoint, owner.path).toString('utf8')
          const after = authority.readProposalSnapshot(directory, checkpoints.before, owner.path).toString('utf8')
          if (before !== currentBytes(record, owner.path)) {
            throw Error('The alternatives owner changed. Resolve those changes before discarding this set.')
          }
          if (before !== after) writeCandidate({ path: owner.path, before, after })
          return { ...next, phase: 'discarded' }
        }
        if (data.action === 'retry-application' && phase === 'recovered') {
          if (alternatives.sourceDigest !== candidateBasis.digest) throw Error('Candidate source changed after the original application was recovered.')
          checkPending(owner.path, journalState, candidateJournal)
          return { ...next, phase: 'awaiting-candidate-verification' }
        }
        throw Error('This alternatives action is no longer available.')
      },
    })
  }

  async function review(data, record) {
    const alternatives = record.alternatives
    if (!ordinarySourceReview) throw Error('Ordinary application review is unavailable in this Studio session.')
    const stage = reviewStage(alternatives)
    const checkJournal = ({ record, journalState, candidateJournal }) =>
      checkPending(record.alternatives.owner.path, journalState, candidateJournal)
    const readBasis = () => authority.proposalVerificationBasis(directory, { stage, journal, operationIds: [], checkJournal })
    const basis = await readBasis()
    if (['setId', 'revision', 'choiceId', 'requestId'].some(key => basis.selection?.[key] !== alternatives[key])) {
      throw Error('The alternatives changed while opening the source review. Reload the current choice.')
    }
    if (data.action === 'begin-review') {
      openReview = null
      const view = await ordinarySourceReview.begin({ stage, basis, record, alternatives })
      if (JSON.stringify(await readBasis()) !== JSON.stringify(basis)) {
        throw Error('Source or journals changed during the ordinary build. Open a fresh review.')
      }
      const ticket = randomUUID()
      openReview = { ticket, view, basis, stage }
      return { ...state(record), review: { ticket, url: view.url, stage } }
    }
    const current = openReview
    openReview = null
    if (!current || current.ticket !== data.ticket || current.stage !== stage ||
        JSON.stringify(current.basis) !== JSON.stringify(basis)) {
      throw Error('The review no longer matches the source and journals. Open a fresh ordinary application review.')
    }
    const { outcome, protectedBehavior } = data.confirmation ?? {}
    if ([outcome, protectedBehavior].some(value => typeof value !== 'string' || !value.trim() || value.length > 2000)) {
      throw Error('Record the chosen design and the ordinary behavior you verified.')
    }
    const receipt = await sourceVerification.verifySource(current.basis, () => ordinarySourceReview.observe({
      stage, basis: current.basis, record, alternatives, review: current.view,
      confirmation: { outcome, protectedBehavior },
    }))
    const operation = stage === 'candidate' ? authority.applyProposal : authority.acceptProposal
    return state(await operation(directory, { receipt, journal, checkJournal }))
  }

  return {
    state,
    async action(data) {
      if (!journal) throw Error('The original proposal journal is unavailable. Reconnect the original application before continuing.')
      const record = proposal()
      if (data.action === 'recover-candidate') {
        if (!record.candidateWrite || data.checkpoint !== record.candidateWrite.after) {
          throw Error('The pending candidate write changed. Reload its recovery state.')
        }
        return state(await authority.recoverProposalCandidate(directory, {
          journal, complete: data.complete === true, expectedCheckpoint: data.checkpoint,
        }))
      }
      if (data.action === 'begin') return state(await change(data))
      currentRecord(record.alternatives, data)
      if (data.revision !== record.alternatives.revision) throw Error('The alternatives changed. Reload the current state.')
      if (data.action === 'begin-review' || data.action === 'confirm-review') return review(data, record)
      if (data.action === 'recover-application') {
        if (!originalRecoveryPhases.has(record.status)) throw Error('Source application recovery is no longer available.')
        return state(await authority.recoverUnacceptedProposal(directory, { journal }))
      }
      return state(await change(data))
    },
  }
}

function checkCleanedSwitch(original, cleaned) {
  for (const token of ['gui:variation', 'data-gui-variation', 'data-gui-variant']) {
    if (cleaned.split(token).length > original.split(token).length) {
      throw Error('The cleaned source still contains temporary alternatives code.')
    }
  }
}

async function requestBody(request) {
  const chunks = []
  let total = 0
  for await (const chunk of request) {
    total += chunk.length
    if (total > 6 * 1024 * 1024) throw Error('The source response is too large.')
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('Expected an alternatives request object.')
  return body
}

export function createGuiAlternativesHandler({ origin, ...options }) {
  const controller = createGuiAlternativesController(options)
  return async (request, response) => {
    const reply = (status, body) => response.writeHead(status, {
      'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    }).end(JSON.stringify(body))
    if ((request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') ||
        (request.headers.origin && request.headers.origin !== origin)) {
      return reply(403, { error: 'Expected a same-origin Studio request.' })
    }
    try {
      if (request.method === 'GET') return reply(200, controller.state())
      if (request.method !== 'POST' || request.headers.origin !== origin ||
          request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
        return reply(403, { error: 'Expected a same-origin Studio JSON request.' })
      }
      return reply(200, await controller.action(await requestBody(request)))
    } catch (error) {
      return reply(409, { error: error.message })
    }
  }
}
