// Only an explicitly paired launcher can give this canvas access to its original
// project's journal. Never forward a client-provided origin or helper command.
import { readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { currentSourceBasis, transportSourceReceipt } from '../../source-verification.mjs'
import { readProposal } from '../proposal.mjs'
import { sessionFile } from '../proposal-journal.mjs'

const allowed = new Set(('load check colorCatalog spacingCatalog textStyleCatalog fontFamilyCatalog variablesCatalog ' +
  'save saveTextStyleDefinition saveButtonSize saveComponentProperty saveSharedPadding savePairedPadding saveSelectionPaint ' +
  'saveTextStyle setPreviewVisibility rebindOccurrence removeEdit undo reset resetAll').split(' '))

const optional = path => readFile(path, 'utf8').then(JSON.parse).catch(error => {
  if (error.code !== 'ENOENT') throw error
})

export async function canvasHelper(canvas, project, origin, configured) {
  const marker = join(canvas, 'paired-helper.local.json')
  const reference = await optional(marker)
  if (!reference && !configured) return null
  const state = await realpath(configured || reference.state)
  const binding = (await optional(join(state, 'bindings.json')))?.[origin]
  if (!binding || binding.source !== await realpath(project) || binding.origin !== origin ||
      !/^[a-f0-9-]{36}$/i.test(binding.id) || (reference && (reference.id !== binding.id || reference.state !== state))) {
    throw Error('Canvas helper binding changed. Check the paired project and its original port.')
  }
  if (!reference) {
    const seed = await optional(join(canvas, 'inspector-state.json'))
    if (seed && (seed.edits?.length || seed.textStyleDefinitions?.length)) {
      const live = await optional(join(state, binding.id + '-changes.json'))
      if (!live || seed.revision !== live.revision || JSON.stringify(seed.edits) !== JSON.stringify(live.edits) ||
          JSON.stringify(seed.textStyleDefinitions ?? []) !== JSON.stringify(live.textStyleDefinitions ?? [])) {
        throw Error('The saved canvas and paired helper have different edits. Reconcile their histories before connecting.')
      }
    }
    // Never silently replace an independent standalone history.
    const standalone = await readFile(join(canvas, 'edits.sqlite')).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (standalone) throw Error('This canvas already has standalone edits. Reconcile them before connecting another journal.')
    await writeFile(marker, JSON.stringify({state, id: binding.id, origin}), {flag:'wx', mode:0o600})
  }
  return pairedJournal(state, binding)
}

export async function proposalCanvasHelper(directory, origin) {
  const proposal = readProposal(directory)
  if (['accepted', 'superseded'].includes(proposal.status)) throw Error('This proposal no longer has an active candidate journal.')
  const session = await optional(sessionFile(directory))
  if (!session) return null
  if (session.port !== new URL(origin).port) throw Error('The proposal candidate port changed.')
  const state = await realpath(session.state)
  const binding = (await optional(join(state, 'bindings.json')))?.[origin]
  if (!binding || binding.id !== session.binding || binding.origin !== origin || binding.source !== proposal.appRoot) {
    throw Error('The candidate journal belongs to a different proposal.')
  }
  return pairedJournal(state, binding)
}

function pairedJournal(state, binding) {
  const keyForHelper = async () => (await readFile(join(state, 'pairing-key'), 'utf8')).trim()
  async function call(message, key) {
    key ??= await keyForHelper()
    const response = await fetch('http://127.0.0.1:5188/inspector', {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ ...message, origin: binding.origin, expectedBindingId: binding.id }), signal: AbortSignal.timeout(5000),
    }).catch(() => { throw Error('The paired Inspector helper is offline. Restart it and reload to edit.') })
    const result = await response.json()
    if (!response.ok) throw Object.assign(Error(result.error || 'The paired Inspector rejected this change'), { code: result.code })
    return result.value
  }
  return {
    sourceBasis(options) {
      return currentSourceBasis(binding.source, { ...options, exclude: state })
    },
    sourceState() {
      return call({ type: 'sourceState' })
    },
    recordSourceWrite(message) {
      return call({ ...message, type: 'recordSourceWrite' })
    },
    revalidateSource(message) {
      return call({ ...message, type: 'revalidateSource' })
    },
    async completeSource({ receipt, verified }) {
      const key = await keyForHelper()
      return call({ type: 'complete', expectedRevision: receipt?.basis?.journal?.revision,
        report: { projectId: binding.id, verified, proof: transportSourceReceipt(receipt, key) } }, key)
    },
    async handle(message) {
      if (message.type === 'ping') return true
      if (!allowed.has(message.type)) throw Error('Unsupported canvas operation')
      const value = await call(message)
      if (value && typeof value === 'object') {
        delete value.file
        // Screen captures need the extension; this client can only save edits.
        delete value.visualEvidence
      }
      return value
    },
  }
}
