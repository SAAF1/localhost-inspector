import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { pendingEdits, removePendingEdit, setPreviewVisibility } from '../journal-edits.mjs'
import { applyJournalOperation } from '../journal-operations.mjs'
import { journalValidators } from '../journal-records.mjs'
import { cornerProperties, validValue } from '../journal-values.mjs'
import { buildSourceHandoff } from '../source-handoff.mjs'

const change = (id, before, requested, target) => ({
  id, route: '/orders', property: 'gap', before, requested, observed: requested, target, restore: 'unique',
})

test('the journal accepts exactly four matching physical corners as one operation', async () => {
  const journal = { edits: [], revision: 0 }
  const route = value => value
  const context = { validators: journalValidators(route), journalRoute: route }
  const target = { tag: 'div', key: 'card', id: null, slot: null }
  const records = cornerProperties.map((property, index) => ({
    ...change(randomUUID(), index + 'px', '10px', target), property, intent: 'selected occurrence only',
  }))
  const save = records => applyJournalOperation({ type: 'saveCornerRadii', records }, journal, context)
  for (const changed of [
    records.slice(1),
    [...records.slice(0, 3), { ...records[3], property: records[0].property }],
    [...records.slice(0, 3), { ...records[3], route: '/another' }],
    [...records.slice(0, 3), { ...records[3], target: { ...target, key: 'other' } }],
    [...records.slice(0, 3), { ...records[3], frameState: 'a'.repeat(64) }],
    [...records.slice(0, 3), { ...records[3], observed: '9px' }],
    records.map(record => ({ ...record, requested: '-1px', observed: '-1px' })),
  ]) {
    await assert.rejects(save(changed), /Invalid (?:edit record|corner radius operation)/)
    assert.deepEqual(journal, { edits: [], revision: 0 })
  }
  assert.equal(pendingEdits([records[0]])[0].observed, records[0].observed)
  const { value } = await save(records)
  assert.equal(value.revision, 1)
  assert.equal(value.pending.length, 1)
  assert.deepEqual([value.pending[0].property, value.pending[0].before, value.pending[0].requested], ['border-radius', 'Mixed', '10px'])
  assert.ok(journal.edits.every(edit => edit.group === records[0].id))
  await applyJournalOperation({ type: 'undo', id: records[0].id }, journal, context)
  assert.deepEqual(journal, { edits: [], revision: 2 })
})

test('identical values on separately identified elements do not form a removal chain', () => {
  const first = change('first', '8px', '12px', { tag: 'div', key: 'delivery-row' })
  const other = change('other', '12px', '16px', { tag: 'div', key: 'billing-row' })
  assert.deepEqual(removePendingEdit([first, other], 'first'), { edits: [other], removed: [first], rebased: [] })
})

test('removing an edit preserves the baseline of a lookalike in another app state', () => {
  const target = { tag: 'button', id: 'action', regionFingerprint: 'region', classFingerprint: 'class' }
  const first = { ...change('first', '20px', '30px', target), frameState: 'a'.repeat(64) }
  const other = { ...change('other', '30px', '40px', target), frameState: 'b'.repeat(64) }
  assert.deepEqual(removePendingEdit([first, other], 'first'), { edits: [other], removed: [first], rebased: [] })
})

test('removing a template edit rebases the same template across routes and preserves neighboring templates', () => {
  const first = { ...change('first', '8px', '12px', { tag: 'span', key: 'open/1' }), template: 'orders/status' }
  const other = { ...change('other', '12px', '18px', { tag: 'span', key: 'paid/2' }), template: 'orders/priority' }
  const later = { ...change('later', '12px', '16px', { tag: 'span', key: 'paid/1' }), template: first.template, route: '/paid' }
  assert.deepEqual(removePendingEdit([first, other, later], 'first'), {
    removed: [first], rebased: [{ id: 'later', before: '8px' }], edits: [other, { ...later, before: '8px' }],
  })
})

test('ambiguous or nonliteral scope preserves the journal instead of rebasing a possible dependency', () => {
  const unknown = { tag: 'div', id: null, slot: 'row' }
  const first = change('first', '8px', '12px', unknown)
  const later = change('later', '12px', '16px', unknown)
  const edits = [first, later]
  assert.throws(() => removePendingEdit(edits, 'first'), /can’t tell whether a newer edit uses this value/)
  assert.deepEqual(edits.map(edit => edit.before), ['8px', '12px'])

  const known = { tag: 'div', key: 'delivery-row' }
  const literal = change('literal', '8px', '12px', known)
  const named = { ...change('named', '12px', '16px', known), spacingToken: { name: '--gap' } }
  assert.throws(() => removePendingEdit([literal, named], 'literal'), /A newer edit on this element may use this value/)
})

test('an equal-value edit on an unidentified target can be removed from the saved list', () => {
  const target = { tag: 'span', id: null, slot: null }
  const first = { ...change('token', '8px', '8px', target), restore: 'ambiguous', spacingToken: { name: '--space-2' } }
  const later = { ...change('later', '8px', '12px', target), restore: 'ambiguous' }
  assert.deepEqual(removePendingEdit([first, later], 'token'),
    { edits: [later], removed: [first], rebased: [] })
})

test('an unrelated baseline on a lookalike does not block removal', () => {
  const target = { tag: 'span', id: null, slot: null }
  const first = change('first', '8px', '12px', target)
  const later = change('later', '4px', '16px', target)
  assert.deepEqual(removePendingEdit([first, later], 'first'),
    { edits: [later], removed: [first], rebased: [] })
})

test('removing a template edit only rebases later edits to the same CSS declaration', () => {
  const target = { tag: 'span', slot: 'status' }
  const normal = { ...change('normal', '8px', '12px', target), template: 'status', templateSourceFingerprint: 'a'.repeat(64) }
  const special = { ...normal, ...change('special', '12px', '16px', target), templateSourceFingerprint: 'b'.repeat(64) }
  const later = { ...normal, ...change('later', '12px', '20px', target) }
  assert.deepEqual(removePendingEdit([normal, special, later], normal.id), {
    removed: [normal], rebased: [{ id: later.id, before: '8px' }], edits: [special, { ...later, before: '8px' }],
  })
  const newerFormat = { ...special, templateSourceFingerprint: 'v2:' + 'b'.repeat(64) }
  assert.throws(() => removePendingEdit([normal, newerFormat], normal.id), /can’t tell whether a newer edit/)
  const legacy = { ...special, templateSourceFingerprint: undefined }
  assert.throws(() => removePendingEdit([normal, legacy], normal.id), /can’t tell whether a newer edit/)
})

test('hiding a grouped operation keeps both sides saved for handoff and leaves other previews visible', () => {
  const target = { tag: 'td', key: 'price' }
  const edits = ['padding-left', 'padding-right', 'gap'].map((property, i) => ({
    ...change(String(i), '4px', '12px', target), property, intent: 'feature-template', ...(i < 2 ? { group: '0' } : {}),
  }))
  const hidden = setPreviewVisibility(edits, '0', true)
  assert.deepEqual(hidden.map(edit => edit.previewHidden), [true, true, undefined])
  assert.deepEqual(pendingEdits(hidden).map(edit => edit.previewHidden), [true, undefined])
  assert.deepEqual(buildSourceHandoff({}, { edits: hidden }).operations, buildSourceHandoff({}, { edits }).operations)
  assert.equal(setPreviewVisibility(hidden, '0', true), hidden)
  assert.deepEqual(setPreviewVisibility(hidden, '0', false), edits)
  assert.throws(() => setPreviewVisibility(hidden, 'missing', false), /not found/)
  assert.throws(() => setPreviewVisibility(hidden, '0', 'false'), /visibility/)
})

test('removing a baseline shared by two branches cannot strand a later preview', () => {
  const target = { tag: 'div', key: 'item' }
  const first = change('first', '0px', '8px', target)
  const middle = change('middle', '8px', '16px', target)
  const later = change('later', '8px', '24px', target)
  for (const previewHidden of [true, false]) {
    assert.throws(() => removePendingEdit([first, { ...middle, previewHidden }, later], first.id), /Multiple newer edits/)
  }
  const returned = change('returned', '16px', '8px', target)
  assert.deepEqual(removePendingEdit([first, middle, returned, later], first.id).rebased, [{ id: 'middle', before: '0px' }])
})

test('removing a border shorthand cannot strand grouped Stroke longhands on the same target', () => {
  const target = { tag: 'div', key: 'item' }
  const shorthand = { ...change('legacy', '1px', '2px', target), property: 'border-width' }
  const preset = { ...change('top', '2px', '0px', target), property: 'border-top-width', stroke: true, group: 'top' }
  assert.throws(() => removePendingEdit([shorthand, preset], shorthand.id), /Remove the newer edit first/)
  const other = { ...preset, target: { ...target, key: 'other' } }
  assert.deepEqual(removePendingEdit([shorthand, other], shorthand.id).edits, [other])
})

test('removing a shared template gap rejects cross-route dependent axis edits and single pixel bounds match grouped limits', () => {
  const target = { tag: 'div', id: null, slot: 'card', key: null }
  const shared = { ...change('shared-gap', '8px', '12px', target), route: '/a', template: 'card-template' }
  const child = { ...change('axis-gap', '12px', '16px', target), route: '/b', property: 'row-gap' }
  assert.throws(() => removePendingEdit([shared, child], shared.id), /Remove the newer edit first/)
  assert.equal(validValue('row-gap', '-4px'), false)
  assert.equal(validValue('border-top-left-radius', '2001px'), false)
  assert.equal(validValue('letter-spacing', '-20px'), true)
  assert.equal(validValue('letter-spacing', '-21px'), false)
})
