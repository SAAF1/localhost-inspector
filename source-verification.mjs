import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { currentSourceBasis, requireSourceBasis, staleSource } from './source-basis.mjs'
import { authoredOwnerKey } from './journal-lineage.mjs'
import { requalificationObservation } from './journal-requalification.mjs'
import { inspectSourceWriteState, sourceWriteOperation, sourceWritePlan } from './journal-source-writes.mjs'
import { directoryId, inside, validatePath } from './scripts/proposal-source.mjs'

export { currentSourceBasis, requireSourceBasis }

const receipts = new WeakSet()
const hash = value => createHash('sha256').update(value).digest('hex')
const staleJournal = () => Object.assign(Error('The saved Inspector journal changed. Verify the current operations again.'), { code: 'STALE_JOURNAL' })

export function journalVerificationIdentity(state) {
  if (!state || typeof state.projectId !== 'string' || !Number.isSafeInteger(state.revision) ||
    state.revision < 0 || !Array.isArray(state.operations)) throw Error('Expected the authoritative journal state.')
  return { projectId: state.projectId, revision: state.revision, digest: state.digest ?? hash(JSON.stringify(state.operations)) }
}

export function requireJournalIdentity(state, expected) {
  if (!isDeepStrictEqual(state ? journalVerificationIdentity(state) : null, expected)) throw staleJournal()
}

export function sourceVerificationBasis({ stage, projectId, source, journal = null, operationIds = [], proposal = null, selection = null }) {
  if (!['handoff', 'candidate', 'original'].includes(stage) || typeof projectId !== 'string' || !projectId ||
    !Array.isArray(operationIds) || operationIds.length > 20 || new Set(operationIds).size !== operationIds.length ||
    operationIds.some(id => typeof id !== 'string' || !id) ||
    (operationIds.length && (!journal || operationIds.some(id => !journal.operations.some(operation => operation.id === id && operation.status === 'pending'))))) {
    throw Error('Expected current pending operations and a verification stage.')
  }
  return { version: 1, stage, projectId, source, journal: journal ? journalVerificationIdentity(journal) : null,
    operationIds: [...operationIds].sort(), proposal, selection }
}

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

// Only the trusted host supplies observe. It must check actual ordinary output
// for this basis and throw on mismatched results. Worker response summaries are
// never passed as observers. The digest binds that observation to source bytes.
export async function verifySource(basis, observe) {
  if (basis?.version !== 1 || typeof observe !== 'function') throw Error('Current ordinary-source verification is required.')
  basis = freeze(structuredClone(basis))
  requireSourceBasis(basis.source)
  const { endpoint, buildId, evidence } = await observe(basis) ?? {}
  let url
  try { url = new URL(endpoint) } catch { throw Error('Verification needs the ordinary application endpoint.') }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password ||
    typeof buildId !== 'string' || !buildId.trim() || buildId.length > 512 || !Array.isArray(evidence) || !evidence.length ||
    evidence.length > 20 || evidence.some(ref => typeof ref !== 'string' || !ref.trim() || ref.length > 2048)) {
    throw Error('Expected ordinary loopback output, build identity, and direct evidence references.')
  }
  requireSourceBasis(basis.source)
  const receipt = freeze({ version: 1, id: randomUUID(), basis, endpoint: url.href, buildId, evidence: [...evidence] })
  receipts.add(receipt)
  return receipt
}

export function requireSourceReceipt(receipt, expected) {
  if (!receipts.has(receipt)) throw Error('Current ordinary-source verification receipt required.')
  if (expected) {
    const { source, journal, ...identity } = receipt.basis
    const { source: current, journal: latest, ...target } = expected
    if (!isDeepStrictEqual(journal, latest)) throw staleJournal()
    if (!isDeepStrictEqual(identity, target)) throw Error('Verification belongs to a different proposal, stage, request, choice, or operation.')
    if (!isDeepStrictEqual(source, current)) throw staleSource()
  }
  requireSourceBasis(receipt.basis.source)
  return receipt
}

// A paired helper is a second process. Only its existing pairing authority can
// authenticate a receipt in transit. Untrusted Studio request bodies cannot mint receipts.
export function transportSourceReceipt(receipt, key) {
  requireSourceReceipt(receipt)
  const payload = JSON.stringify(receipt)
  return { payload, signature: createHmac('sha256', key).update('source-verification-v1\0' + payload).digest('hex') }
}

export function importSourceReceipt(proof, key) {
  const { payload, signature } = proof ?? {}
  if (typeof payload !== 'string' || !/^[0-9a-f]{64}$/.test(signature)) throw Error('Current ordinary-source verification receipt required.')
  const expected = createHmac('sha256', key).update('source-verification-v1\0' + payload).digest()
  if (!timingSafeEqual(Buffer.from(signature, 'hex'), expected)) throw Error('Invalid source verification receipt.')
  const receipt = freeze(JSON.parse(payload))
  receipts.add(receipt)
  return receipt
}

// SQLite releases a transaction lock if its owner dies. The database carries no
// source or journal state. All participating source writers use the same lock.
export async function withSourceLock(root, work) {
  root = realpathSync(root)
  const directory = join(tmpdir(), 'localhost-inspector-source-locks-' + (process.getuid?.() ?? process.pid))
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const info = lstatSync(directory)
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()) || (info.mode & 0o077)) {
    throw Error('Expected a private source lock directory.')
  }
  const db = new DatabaseSync(join(directory, hash(directoryId(root)) + '.sqlite'))
  try {
    try { db.exec('BEGIN IMMEDIATE') } catch (error) {
      if (error.errcode === 5) throw Object.assign(Error('Another Inspector source operation is active.'), { code: 'SOURCE_BUSY' })
      throw error
    }
    try { return await work() } finally { db.exec('ROLLBACK') }
  } finally { db.close() }
}

export function checkedSourcePatch(root, patch) {
  const { path, before, after } = patch ?? {}
  if (typeof path !== 'string' || !path || path.split('/').some(part => !part || ['.', '..', '.git'].includes(part)) || /[\\\u0000]/.test(path) ||
    !(typeof before === 'string' || Buffer.isBuffer(before)) || !(typeof after === 'string' || Buffer.isBuffer(after))) {
    throw Error('Expected one checked, relative source file patch.')
  }
  const destination = join(root, path)
  const stat = validatePath(root, path)
  if (!inside(root, destination) || !stat?.isFile() || realpathSync(destination) !== destination) throw Error('Expected an ordinary source file: ' + path)
  const expected = Buffer.from(before)
  const replacement = Buffer.from(after)
  if (!readFileSync(destination).equals(expected)) throw staleSource()
  if (expected.equals(replacement)) throw Error('The source patch has no changes.')
  return { path, destination, expected, replacement, mode: stat.mode & 0o777 }
}

export function applyCheckedSourcePatch(patch) {
  const { destination, expected, replacement, mode } = patch
  const temp = join(dirname(destination), '.' + basename(destination) + '.inspector-' + randomUUID())
  try {
    writeFileSync(temp, replacement, { flag: 'wx', mode })
    // Recheck immediately before atomic replacement. An external editor can
    // still race this operation and should use the project's normal conflict review.
    if (realpathSync(destination) !== destination || !readFileSync(destination).equals(expected)) throw staleSource()
    renameSync(temp, destination)
    if (!readFileSync(destination).equals(replacement)) throw staleSource()
  } finally { rmSync(temp, { force: true }) }
}

export async function inspectSourceWrite({ sourceRoot, journal, operationId }) {
  const root = realpathSync(sourceRoot)
  const state = await journal.sourceState()
  if (state.sourceRoot !== root) throw Error('This journal belongs to a different original source.')
  sourceWriteOperation(state, operationId)
  return inspectSourceWriteState(root, state.sourceWrites?.[operationId])
}

export async function writeQualifiedSource({ sourceRoot, expectedBasis, admit, journal, operationId, expectedRevision, owner, afterWrite }) {
  return withSourceLock(sourceRoot, async () => {
    const root = realpathSync(sourceRoot)
    if (expectedBasis?.root !== root || typeof admit !== 'function') throw Error('Expected current qualification for this working copy.')
    let operation, previous
    if (journal) {
      const state = await journal.sourceState()
      if (state.sourceRoot !== root) throw Error('This journal belongs to a different original source.')
      if (state.revision !== expectedRevision) throw staleJournal()
      operation = sourceWriteOperation(state, operationId, owner)
      previous = state.sourceWrites?.[operationId]
    }
    requireSourceBasis(expectedBasis)
    const patch = checkedSourcePatch(root, admit())
    const application = operation ? sourceWritePlan({ patch, operation, basis: expectedBasis, previous }) : null
    let planned
    if (application) planned = await journal.recordSourceWrite({ operationId, expectedRevision, application })
    requireSourceBasis(expectedBasis)
    applyCheckedSourcePatch(patch)
    await afterWrite?.()
    const sourceBasis = currentSourceBasis(root, { artifactPaths: expectedBasis.artifacts,
      exclude: expectedBasis.exclude, originalRoot: expectedBasis.originalRoot })
    if (!application) return { path: patch.path, sourceBasis }
    if (inspectSourceWriteState(root, application)?.status !== 'awaiting-verification') throw staleSource()
    const result = await journal.recordSourceWrite({ operationId, expectedRevision: planned.revision,
      application: { ...application, state: 'written', resultBasis: sourceBasis } })
    return { path: patch.path, sourceBasis, revision: result.revision }
  })
}

// W6 supplies a live, unprojected cohort observation and the trusted W3
// parser. The browser observation neither chooses an owner nor defines a patch.
export async function revalidateSharedSource({ journal, sourceRoot, operationId, expectedRevision, observed, admit }) {
  if (typeof admit !== 'function' || typeof journal?.sourceBasis !== 'function' || typeof journal.revalidateSource !== 'function') {
    throw Error('Shared source revalidation needs the bound journal and trusted source parser.')
  }
  return withSourceLock(sourceRoot, async () => {
    const root = realpathSync(sourceRoot)
    const current = await journal.sourceState()
    if (current.sourceRoot !== root) throw Error('The journal belongs to a different source working copy.')
    if (current.revision !== expectedRevision) throw staleJournal()
    const anchored = requalificationObservation(observed, expectedRevision)
    const operation = sourceWriteOperation(current, operationId, anchored.authoredOwner)
    const snapshot = await journal.handle({ type: 'load', route: anchored.route })
    if (snapshot.revision !== expectedRevision) throw staleJournal()
    if (snapshot.route !== operation.changes[0].route) throw Error('Select this saved operation on its current app page.')
    const source = await journal.sourceBasis()
    const owner = admit(operation.sourceOwner)
    if (!owner || authoredOwnerKey(owner) !== authoredOwnerKey(operation.sourceOwner) || !isDeepStrictEqual(owner, anchored.authoredOwner)) {
      throw Error('The parsed owner and the selected app scope do not agree.')
    }
    requireSourceBasis(source)
    return journal.revalidateSource({ expectedRevision, operationId, observed: anchored, owner, route: snapshot.route, source })
  })
}
