import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { variantJournal } from '../scripts/flow/variant-journal.mjs'
import { acceptProposal, applyProposal, createProposal, proposalVerificationBasis, readProposal, readProposalSnapshot, recoverProposalCandidate,
  recoverUnacceptedProposal, refreshProposal, updateProposalAlternatives } from '../scripts/proposal.mjs'
import { inspectSourceWrite, revalidateSharedSource, sourceVerificationBasis, writeQualifiedSource } from '../source-verification.mjs'
import { requalificationObservation } from '../journal-requalification.mjs'
import { observeFixture } from './support/source-authority-observer.mjs'

const execute = promisify(execFile)
const relativeView = 'src/card.jsx'
const view = radius => `<div className="card rounded-[${radius}px]" />\n// spacer between declarations\nexport const foregroundOverride = null\n`
const summary = 'Observed the shared authored radius and the protected heading at the ordinary endpoint.'

function fixture(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'inspector-source-authority-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const root = join(directory, 'app')
  const state = join(directory, 'canvas')
  const proposal = join(directory, 'proposal')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(state)
  const file = join(root, relativeView)
  writeFileSync(file, view(6))
  writeFileSync(join(root, 'heading.txt'), 'Protected heading\n')
  const git = (...args) => execFileSync('git', args, { cwd: root }).toString().trim()
  git('init', '--quiet')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '--quiet', '-m', 'Ordinary app')
  const open = () => variantJournal(state, 'original', { sourceRoot: root })
  return { root, state, proposal, file, git, open }
}

const owner = site => ({ site, revision: 'a'.repeat(64), file: relativeView, tag: 'div', className: 'card rounded-[6px]',
  utility: 'rounded-[6px]', sourceRoot: 'b'.repeat(64) })

async function save(journal, { property = 'border-radius', requested = '14px', before = '6px', authoredOwner } = {}) {
  const id = randomUUID()
  const { revision: expectedRevision } = await journal.sourceState()
  await journal.handle({ type: 'save', expectedRevision, record: { id, route: '/cards', target: { tag: 'div', id: null, slot: null,
    key: 'one-card' }, property, before, requested, observed: requested, restore: 'unique', intent: 'feature-template',
    ...(authoredOwner ? { authoredOwner } : {}) } })
  return id
}

async function authorityWrite(fixture, journal, operationId, { afterWrite } = {}) {
  const { root, file } = fixture
  const { revision } = await journal.sourceState()
  return writeQualifiedSource({ sourceRoot: root, journal, operationId, expectedRevision: revision, owner: owner('card'),
    expectedBasis: journal.sourceBasis(), afterWrite, admit() {
      assert.equal(readFileSync(file, 'utf8'), view(6))
      return { path: relativeView, before: view(6), after: view(14) }
    } })
}

async function sourceProof(t, journal, operationId) {
  const state = await journal.sourceState()
  const basis = sourceVerificationBasis({ stage: 'handoff', projectId: state.projectId, source: journal.sourceBasis(),
    journal: state, operationIds: [operationId] })
  return observeFixture(t, basis, { path: relativeView, bytes: view(14), protectedPath: 'heading.txt', protectedBytes: 'Protected heading\n' })
}

const report = (receipt, id, beforePublish) => ({ receipt, verified: [{ id, summary }], beforePublish })

async function cleanupAlternative(directory, journal, choice = 'b', radius = 18) {
  return updateProposalAlternatives(directory, { expectedRevision: null, journal, update({ writeCandidate }) {
    const checkpoints = writeCandidate({ path: relativeView, before: view(6), after: view(radius) })
    return { version: 1, setId: 'same-set', revision: 0, phase: 'awaiting-candidate-verification', choiceId: choice,
      requestId: 'same-keep-request', owner: { path: relativeView }, originalOperationIds: [], checkpoints: { before: checkpoints.before, cleaned: checkpoints.after } }
  } })
}

async function proposalProof(t, directory, stage, journal, radius = 18, heading = 'Protected heading\n') {
  return observeFixture(t, await proposalVerificationBasis(directory, { stage, journal }), { path: relativeView,
    bytes: view(radius), protectedPath: 'heading.txt', protectedBytes: heading })
}

test('same-HEAD source, journal revision and post-observation source races refuse completion, then V2 supersedes only V1', async t => {
  const project = fixture(t)
  const journal = project.open()
  const first = await save(journal, { requested: '10px', authoredOwner: owner('card') })
  const latest = await save(journal, { before: '10px', authoredOwner: owner('card') })
  const independent = await save(journal, { property: 'font-size', requested: '27px' })
  const peer = await save(journal, { requested: '11px', authoredOwner: owner('other-card') })
  const head = project.git('rev-parse', 'HEAD')
  assert.equal((await authorityWrite(project, journal, latest)).revision, 6)
  const seen = await sourceProof(t, journal, latest)
  writeFileSync(project.file, view(15))
  await assert.rejects(journal.completeSource(report(seen, latest)), { code: 'STALE_SOURCE' })
  assert.equal(project.git('rev-parse', 'HEAD'), head)
  assert.equal(readFileSync(project.file, 'utf8'), view(15))
  writeFileSync(project.file, view(14))
  const later = await save(journal, { property: 'font-size', requested: '29px' })
  await assert.rejects(journal.completeSource(report(seen, latest)), { code: 'STALE_JOURNAL' })
  const refreshed = await sourceProof(t, journal, latest)
  await assert.rejects(journal.completeSource(report(refreshed, latest, () => writeFileSync(project.file, view(17)))), { code: 'STALE_SOURCE' })
  assert.equal((await journal.sourceState()).operations.find(operation => operation.id === latest).status, 'pending')
  writeFileSync(project.file, view(14))
  const final = await sourceProof(t, journal, latest)
  const result = await journal.completeSource(report(final, latest))
  assert.deepEqual(result.completed.map(entry => entry.id), [latest])
  assert.deepEqual(result.superseded.map(entry => [entry.id, entry.supersededBy]), [[first, latest]])
  const cold = await project.open().handle({ type: 'load', route: '/cards' })
  assert.deepEqual(cold.edits.map(edit => edit.id), [independent, peer, later])
  assert.equal(readFileSync(project.file, 'utf8'), view(14))
})

test('an actual permission failure reaches the source writer, then the same operation retries and competes at final publication', {
  skip: process.getuid?.() === 0 ? 'Root bypasses ordinary file permissions' : false,
}, async t => {
  const project = fixture(t)
  const journal = project.open()
  const id = await save(journal, { authoredOwner: owner('card') })
  chmodSync(dirname(project.file), 0o500)
  try { await assert.rejects(authorityWrite(project, journal, id), { code: 'EACCES' }) }
  finally { chmodSync(dirname(project.file), 0o700) }
  assert.equal(readFileSync(project.file, 'utf8'), view(6))
  assert.equal((await inspectSourceWrite({ sourceRoot: project.root, journal: project.open(), operationId: id })).status, 'retry')
  await authorityWrite(project, journal, id)
  const proof = await sourceProof(t, journal, id)
  const outcomes = await Promise.allSettled([journal.completeSource(report(proof, id)), project.open().completeSource(report(proof, id))])
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'SOURCE_BUSY')
  assert.equal((await project.open().sourceState()).operations.length, 0)
})

test('a cold direct-write journal can distinguish the written bytes from a pending or conflicting patch', async t => {
  const project = fixture(t)
  const journal = project.open()
  const id = await save(journal, { authoredOwner: owner('card') })
  await assert.rejects(authorityWrite(project, journal, id, { afterWrite() { throw Error('Interrupted after bytes reached disk') } }), /Interrupted/)
  assert.equal((await inspectSourceWrite({ sourceRoot: project.root, journal: project.open(), operationId: id })).status, 'awaiting-verification')
  writeFileSync(project.file, view(16))
  assert.equal((await inspectSourceWrite({ sourceRoot: project.root, journal: project.open(), operationId: id })).status, 'conflict')
  assert.equal((await journal.sourceState()).operations[0].id, id)
  writeFileSync(project.file, view(14))
  const proof = await sourceProof(t, project.open(), id)
  assert.equal((await project.open().completeSource(report(proof, id))).completed[0].id, id)
})

test('Gui cleaned source is choice-bound; ordinary R needs its own uninstrumented proof and a final recheck', async t => {
  const project = fixture(t)
  const journal = project.open()
  const q = await save(journal, { property: 'font-size', requested: '27px' })
  const { appRoot } = createProposal(project.root, project.proposal)
  const clean = await cleanupAlternative(project.proposal, journal)
  const candidate = await proposalProof(t, project.proposal, 'candidate', journal)
  writeFileSync(join(appRoot, relativeView), view(17))
  await assert.rejects(applyProposal(project.proposal, { receipt: candidate, journal }), { code: 'STALE_SOURCE' })
  assert.equal(readProposal(project.proposal).alternatives.phase, 'awaiting-candidate-verification')
  assert.equal(readProposal(project.proposal).alternatives.setId, clean.alternatives.setId)
  writeFileSync(join(appRoot, relativeView), view(18))
  const changedHeading = 'Later original heading\n'
  writeFileSync(join(project.root, 'heading.txt'), changedHeading)
  project.git('add', 'heading.txt')
  const index = readFileSync(join(project.root, '.git/index'))
  const originalOwnerOverride = view(6).replace('foregroundOverride = null', 'foregroundOverride = 17')
  writeFileSync(project.file, originalOwnerOverride)
  await assert.rejects(applyProposal(project.proposal, { receipt: candidate, journal }), /alternatives owner differs from its retained cleaned source/)
  assert.equal(readFileSync(project.file, 'utf8'), originalOwnerOverride)
  assert.equal(readProposal(project.proposal).status, 'draft')
  assert.ok(readFileSync(join(project.root, '.git/index')).equals(index))
  writeFileSync(project.file, view(6))
  const applied = await applyProposal(project.proposal, { receipt: candidate, journal })
  assert.equal(applied.status, 'awaiting-original-verification')
  assert.equal(applied.alternatives.phase, 'awaiting-original-verification')
  assert.notEqual(applied.application.candidate, applied.application.after)
  assert.ok(readFileSync(join(project.root, '.git/index')).equals(index))
  await assert.rejects(acceptProposal(project.proposal, { receipt: candidate, journal }), /different proposal, stage, request, choice, or operation/)
  const original = await proposalProof(t, project.proposal, 'original', journal, 18, changedHeading)
  await assert.rejects(acceptProposal(project.proposal, { receipt: original, journal,
    beforePublish: () => writeFileSync(project.file, view(17)) }), { code: 'STALE_SOURCE' })
  assert.equal(readFileSync(join(appRoot, relativeView), 'utf8'), view(18))
  assert.equal(readProposal(project.proposal).status, 'awaiting-original-verification')
  writeFileSync(project.file, view(18))
  const fresh = await proposalProof(t, project.proposal, 'original', journal, 18, changedHeading)
  const accepted = await acceptProposal(project.proposal, { receipt: fresh, journal })
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.alternatives.setId, clean.alternatives.setId)
  assert.equal(accepted.alternatives.phase, 'accepted')
  assert.equal((await project.open().sourceState()).operations[0].id, q)
})

test('a killed apply discovers the actual original on reopen; checked recovery preserves disjoint work and refuses overlap', async t => {
  const project = fixture(t)
  const source = radius => '// retained declaration\n' + view(radius) + "// stable separator\nconst caption = 'original'\n// retained ending\n"
  writeFileSync(project.file, source(6))
  const { appRoot } = createProposal(project.root, project.proposal)
  writeFileSync(join(appRoot, relativeView), source(14))
  const child = `
    import { applyProposal, proposalVerificationBasis } from './scripts/proposal.mjs'
    import { observeFixture } from './tests/support/source-authority-observer.mjs'
    const [proposal, path, bytes] = process.argv.slice(1)
    const basis = await proposalVerificationBasis(proposal, {stage:'candidate'})
    const proof = await observeFixture({after(){}}, basis, {path, bytes})
    await applyProposal(proposal, {receipt: proof, afterWrite(){ process.exit(91) }})
  `
  await assert.rejects(execute(process.execPath, ['--input-type=module', '-e', child, project.proposal, relativeView, source(14)]), { code: 91 })
  assert.equal(readProposal(project.proposal).status, 'awaiting-original-verification')
  assert.equal(readFileSync(project.file, 'utf8'), source(14))
  writeFileSync(project.file, source(17))
  await assert.rejects(recoverUnacceptedProposal(project.proposal), /overlaps later original source changes/)
  assert.equal(readFileSync(project.file, 'utf8'), source(17))
  const withLaterCaption = radius => source(radius).replace("'original'", "'later'")
  writeFileSync(project.file, withLaterCaption(14))
  writeFileSync(join(project.root, 'heading.txt'), 'Later original edit\n')
  project.git('add', 'heading.txt')
  const index = readFileSync(join(project.root, '.git/index'))
  assert.equal((await recoverUnacceptedProposal(project.proposal)).status, 'draft')
  assert.equal(readFileSync(project.file, 'utf8'), withLaterCaption(6))
  assert.equal(readFileSync(join(project.root, 'heading.txt'), 'utf8'), 'Later original edit\n')
  assert.ok(readFileSync(join(project.root, '.git/index')).equals(index))
})

test('interrupted candidate publication retains its checkpoints; normal refresh preserves semantic identities but stales old receipts', async t => {
  const project = fixture(t)
  const journal = project.open()
  createProposal(project.root, project.proposal)
  await assert.rejects(updateProposalAlternatives(project.proposal, { expectedRevision: null, journal,
    afterWrite() { throw Error('Interrupted candidate publication') }, update({ writeCandidate }) {
      const { before, after } = writeCandidate({ path: relativeView, before: view(6), after: view(18) })
      return { version: 1, setId: 'same-set', revision: 0, phase: 'awaiting-candidate-verification', choiceId: 'b',
        requestId: 'same-request', owner: { path: relativeView }, originalOperationIds: ['original-id'], checkpoints: { before, cleaned: after } }
    } }), /Interrupted candidate publication/)
  const cold = readProposal(project.proposal)
  assert.equal(cold.status, 'candidate-recovery')
  assert.equal(readProposalSnapshot(project.proposal, cold.candidateWrite.before, relativeView).toString(), view(6))
  assert.equal(readProposalSnapshot(project.proposal, cold.candidateWrite.after, relativeView).toString(), view(18))
  await assert.rejects(recoverProposalCandidate(project.proposal, { journal, complete: true, expectedCheckpoint: 'obsolete' }), /changed/)
  const recovered = await recoverProposalCandidate(project.proposal, { journal, complete: true, expectedCheckpoint: cold.candidateWrite.after })
  assert.equal(recovered.alternatives.phase, 'awaiting-candidate-verification')
  const oldReceipt = await proposalProof(t, project.proposal, 'candidate', journal, 18)
  writeFileSync(join(project.root, 'heading.txt'), 'Incoming original update\n')
  const nextDir = project.proposal + '-successor'
  const stagePath = join(project.root, '.git/index')
  project.git('add', 'heading.txt')
  const staged = readFileSync(stagePath)
  const ownerPath = join(cold.appRoot, relativeView)
  writeFileSync(ownerPath, view(17))
  await assert.rejects(refreshProposal(project.proposal, nextDir), /alternatives owner differs from its retained cleaned source/)
  assert.equal(existsSync(nextDir), false)
  assert.equal(readFileSync(ownerPath, 'utf8'), view(17))
  assert.equal(readProposal(project.proposal).alternatives.setId, recovered.alternatives.setId)
  assert.equal(readProposalSnapshot(project.proposal, recovered.alternatives.checkpoints.cleaned, relativeView).toString(), view(18))
  assert.ok(readFileSync(stagePath).equals(staged))
  writeFileSync(ownerPath, view(18))
  const next = await refreshProposal(project.proposal, nextDir)
  assert.equal(readProposal(project.proposal).successor.proposalDir, nextDir)
  assert.equal(readProposal(project.proposal).status, 'superseded')
  assert.deepEqual(next.alternatives, { ...recovered.alternatives, sourceDigest: next.alternatives.sourceDigest })
  assert.equal(readProposalSnapshot(nextDir, next.alternatives.checkpoints.before, relativeView).toString(), view(6))
  assert.equal(readFileSync(join(next.appRoot, 'heading.txt'), 'utf8'), 'Incoming original update\n')
  await assert.rejects(applyProposal(nextDir, { receipt: oldReceipt, journal }), /different proposal/)
  await assert.rejects(refreshProposal(project.proposal, project.proposal + '-another'), /Only a draft/)
  const fresh = await proposalProof(t, nextDir, 'candidate', journal, 18, 'Incoming original update\n')
  await applyProposal(nextDir, { receipt: fresh, journal })
  const result = await proposalProof(t, nextDir, 'original', journal, 18, 'Incoming original update\n')
  assert.equal((await acceptProposal(nextDir, { receipt: result, journal })).alternatives.setId, recovered.alternatives.setId)
  assert.equal(readFileSync(project.file, 'utf8'), view(18))
  assert.ok(readFileSync(stagePath).equals(staged))
})

test('missing preview-session state and legacy accepted flags provide no verification bypass', async t => {
  const project = fixture(t)
  const { appRoot } = createProposal(project.root, project.proposal)
  writeFileSync(join(appRoot, relativeView), view(14))
  assert.equal(existsSync(join(project.proposal, 'preview-session.json')), false)
  await assert.rejects(applyProposal(project.proposal), /current ordinary-source verification receipt/i)
  await assert.rejects(acceptProposal(project.proposal, { receipt: { summary } }), /current ordinary-source verification receipt/i)
  assert.equal(readFileSync(project.file, 'utf8'), view(6))
  const record = readProposal(project.proposal)
  writeFileSync(join(project.proposal, 'proposal.json'), JSON.stringify({ ...record, status: 'accepted' }))
  assert.equal(readProposal(project.proposal).verification, undefined)
  await assert.rejects(acceptProposal(project.proposal), /current ordinary-source verification receipt/i)
  assert.equal(readFileSync(join(appRoot, relativeView), 'utf8'), view(14))
})

test('verified incoming source requalifies the same radius gestures, preserves Q, and exposes the incoming value after Undo', async t => {
  const project = fixture(t)
  const journal = project.open()
  const oldOwner = owner('card')
  const first = await save(journal, { requested: '10px', authoredOwner: oldOwner })
  const latest = await save(journal, { before: '10px', authoredOwner: oldOwner })
  const q = await save(journal, { property: 'font-size', requested: '27px' })
  writeFileSync(project.file, view(8))
  const incoming = { ...oldOwner, revision: 'c'.repeat(64), className: 'card rounded-[8px]', utility: 'rounded-[8px]' }
  const revision = (await journal.sourceState()).revision
  const observed = { generation: 'document:route:selection', journalRevision: revision, route: '/cards',
    authoredOwner: incoming, pendingIds: [first, latest], baseline: '8px', memberCount: 3 }
  const args = { journal, sourceRoot: project.root, operationId: latest, expectedRevision: revision, observed, admit(previous) {
    assert.deepEqual(previous, oldOwner)
    if (readFileSync(project.file, 'utf8').replace('rounded-[8px]', 'rounded-[6px]') !== view(6)) {
      throw Error('The authored envelope changed beyond the controlling radius.')
    }
    return incoming
  } }
  await assert.rejects(revalidateSharedSource({ ...args, observed: { ...observed, baseline: '7px' } }), /does not match/)
  const themeObserved = { ...observed, authoredOwner: { ...observed.authoredOwner, utility: 'rounded-lg',
    className: observed.authoredOwner.className.replace(observed.authoredOwner.utility, 'rounded-lg') } }
  assert.throws(() => requalificationObservation(themeObserved, revision), /does not match/)
  assert.throws(() => requalificationObservation({ ...themeObserved, themeRadius: { variable: '--radius-md', pixels: '8px' } }, revision), /does not match/)
  assert.throws(() => requalificationObservation({ ...themeObserved, themeRadius: { variable: '--radius-lg', pixels: '9px' } }, revision), /does not match/)
  assert.equal(requalificationObservation({ ...themeObserved, themeRadius: { variable: '--radius-lg', pixels: '8px' } }, revision).baseline, '8px')
  await assert.rejects(revalidateSharedSource({ ...args, observed: { ...observed, route: '/another' } }), /current app page/)
  await assert.rejects(revalidateSharedSource({ ...args, observed: { ...observed, pendingIds: [latest] } }), /original pending lineage/)
  writeFileSync(project.file, view(8) + '// unrelated declaration')
  await assert.rejects(revalidateSharedSource(args), /beyond the controlling radius/)
  assert.equal((await journal.sourceState()).revision, revision)
  writeFileSync(project.file, view(8))
  const rebound = await revalidateSharedSource(args)
  assert.deepEqual(rebound, { revision: revision + 1, operationIds: [first, latest], baseline: '8px' })
  const cold = project.open()
  const load = () => cold.handle({ type: 'load', route: '/cards' })
  assert.deepEqual((await load()).edits.map(edit => [edit.id, edit.before, edit.requested]), [
    [first, '8px', '10px'], [latest, '10px', '14px'], [q, '6px', '27px'],
  ])
  assert.deepEqual((await load()).edits[1].authoredOwner, incoming)
  await cold.handle({ type: 'undo', expectedRevision: rebound.revision, id: latest })
  assert.equal((await load()).edits[0].requested, '10px')
  await cold.handle({ type: 'undo', expectedRevision: (await load()).revision, id: first })
  assert.deepEqual((await load()).edits.map(edit => edit.id), [q])
  assert.equal(readFileSync(project.file, 'utf8'), view(8))
})
