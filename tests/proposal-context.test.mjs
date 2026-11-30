import assert from 'node:assert/strict'
import test from 'node:test'
import { proposalContext, reviewUrl } from '../scripts/proposal-context.mjs'

const original = 'http://127.0.0.1:5100'
const candidate = 'http://127.0.0.1:5101'
const list = { id: 'first', route: '/records', steps: [], checkpoint: [] }
const dialog = { ...list, id: 'second', steps: [{ role: 'button', name: 'Details' }] }
const map = { origin: original, frames: [list, dialog] }

test('cold reopen resolves the saved scenario after frame IDs change and retains the filter', () => {
  const context = proposalContext(map, original + '/__inspector-flow/#context=1&frame=second&page=%2Frecords%3Fq%3Dgreen')
  const refreshed = { ...map, frames: [list, { ...dialog, id: 'third' }] }
  const restored = proposalContext(refreshed, null, context)
  const address = new URL(reviewUrl(candidate, restored))
  assert.equal(address.search, '')
  const state = new URLSearchParams(address.hash.slice(1))
  assert.equal(state.get('page'), '/records?q=green')
  assert.equal(state.get('frame'), 'third')
  assert.throws(() => proposalContext({ ...map, frames: [list] }, null, context), /saved scenario changed/)
})

test('a conflicting frame ID, ambiguous page or another origin cannot silently choose a scenario', () => {
  assert.throws(() => proposalContext(map, original + '/__inspector-flow/?frame=first&page=%2Fother'))
  assert.throws(() => proposalContext({ ...map, frames: [list, { ...list, id: 'duplicate' }] }, '/records?q=a'))
  assert.throws(() => proposalContext(map, candidate + '/records'))
})

test('proposal context admits the mapped directory path while retaining the exact native record URL', () => {
  const records = { ...list, route: '/app/records/?record=one' }
  const other = { ...list, id: 'other', route: '/app/records?record=two' }
  const scopedMap = { ...map, frames: [records, other] }
  const native = '/app/records/?record=one&filter=recent'
  assert.equal(proposalContext(scopedMap, original + native).page, native)
  const opened = proposalContext(scopedMap, original + '/app/records?record=one&filter=recent')
  assert.equal(opened.frame, records.id)
  assert.equal(opened.page, '/app/records?record=one&filter=recent')
  assert.throws(() => proposalContext(scopedMap, original + '/__inspector-flow/?frame=first&page=%2Fapp%2Frecords%2F%3Frecord%3Dtwo'))
  assert.throws(() => proposalContext(scopedMap, original + '/app/records/?record=one&record=two'))
})
