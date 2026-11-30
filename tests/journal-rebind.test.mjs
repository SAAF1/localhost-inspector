import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { rebindOccurrence } from '../journal-edits.mjs'
import { variantJournal } from '../scripts/flow/variant-journal.mjs'

const route = '/board?viewer=alpha'
const fingerprint = character => character.repeat(64)
const baseTarget = { tag: 'div', id: 'retained-target', slot: null, key: null,
  textFingerprint: fingerprint('a'), regionFingerprint: fingerprint('b'), classFingerprint: fingerprint('c'),
  contextFingerprint: fingerprint('d') }
const record = (fields = {}) => ({ id: randomUUID(), route, restore: 'unique', target: baseTarget, before: '0px',
  property: 'padding-top', requested: '27px', observed: '27px', intent: 'feature-template', frameState: fingerprint('e'), ...fields })
const correction = edit => ({ type: 'rebindOccurrence', id: edit.id, route: edit.route, property: edit.property,
  before: edit.before, frameState: edit.frameState, target: { ...edit.target, contextFingerprint: fingerprint('f') } })

test('explicit route-scoped correction preserves the pending original ID, intent and independent edits on cold reload', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'inspector-rebind-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sourceRoot = join(dir, 'project')
  mkdirSync(sourceRoot)
  const open = () => variantJournal(dir, 'active-frame', { sourceRoot })
  const store = open()
  const saved = record()
  const independent = record({ target: { ...baseTarget, id: 'separate-target' } })
  const sameIdOtherAppState = record({ frameState: fingerprint('8') })
  for (const [revision, operation] of [saved, independent, sameIdOtherAppState].entries()) {
    await store.handle({ type: 'save', record: operation, expectedRevision: revision })
  }
  const initial = await store.handle({ type: 'load', route })
  assert.equal(initial.rebindOccurrence, true)
  const change = { ...correction(saved), expectedRevision: initial.revision }
  for (const inconsistent of [
    { expectedRevision: initial.revision - 1 }, { route: '/board?viewer=beta' }, { frameState: fingerprint('7') },
    { before: '2px' }, { property: 'padding-left' }, { id: randomUUID() },
    ...Object.entries({ id: 'lookalike', tag: 'section', slot: 'other', textFingerprint: fingerprint('9'),
      regionFingerprint: fingerprint('9'), classFingerprint: fingerprint('9'), contextFingerprint: baseTarget.contextFingerprint,
    }).map(([name, value]) => ({ target: { ...change.target, [name]: value } })),
  ]) {
    await assert.rejects(store.handle({ ...change, ...inconsistent }))
    assert.deepEqual(await store.handle({ type: 'load', route }), initial)
  }
  const result = await store.handle(change)
  assert.equal(result.revision, initial.revision + 1)
  assert.deepEqual(result.pending, initial.pending)
  const cold = await open().handle({ type: 'load', route })
  const updated = { ...initial.edits[0], target: { ...initial.edits[0].target, contextFingerprint: fingerprint('f') } }
  assert.deepEqual(cold.edits, [updated, ...initial.edits.slice(1)])
  assert.equal(cold.edits[0].id, saved.id)
  await open().handle({ type: 'undo', id: saved.id, expectedRevision: cold.revision })
  assert.deepEqual((await open().handle({ type: 'load', route })).edits.map(edit => edit.id), [independent.id, sameIdOtherAppState.id])
})

test('correction refuses ambiguous histories and nonliteral or grouped saved edits', () => {
  const edit = record()
  const unsupported = [
    [edit, structuredClone(edit)],
    [edit, record()],
    [edit, record({ property: 'padding', target: { ...baseTarget, id: null } })],
    [{ ...edit, restore: 'ambiguous' }],
    [{ ...edit, template: 'shared' }],
    [{ ...edit, authoredOwner: { file: 'src/view.jsx' } }],
    [{ ...edit, group: edit.id }],
    [{ ...edit, spacingToken: { name: '--space' } }],
    [{ ...edit, target: { ...baseTarget, textFingerprint: undefined } }],
  ]
  for (const edits of unsupported) {
    const before = structuredClone(edits)
    assert.throws(() => rebindOccurrence(edits, correction(edit)))
    assert.deepEqual(edits, before)
  }
})
