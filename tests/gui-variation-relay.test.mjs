import assert from 'node:assert/strict'
import test from 'node:test'
import { createGuiVariationRelay } from '../scripts/flow/gui-variation-relay.mjs'

const state = { phase: 'ready', enabled: true, revision: 2, sourceDigest: 'prepared-digest', setId: 'v-test',
  frame: 'records', route: '/records/3', choices: [
    { id: 'original', name: 'Original' }, { id: 'bordered', name: 'Bordered' }, { id: 'muted', name: 'Muted' },
  ] }

function documentSurface({ storage = new Map(), delay = 10 } = {}) {
  const window = new EventTarget()
  const watch = new Set()
  let choice = 'original'
  const node = { getClientRects: () => [1], getAttribute: () => choice }
  const document = { defaultView: window, documentElement: {}, querySelectorAll: () => [node] }
  Object.assign(window, { CustomEvent, getComputedStyle: () => ({ visibility: 'visible' }),
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, id) => storage.set(key, id),
      removeItem: key => storage.delete(key) },
    MutationObserver: class {
      constructor(callback) { this.callback = callback }
      observe() { watch.add(this.callback) }
      disconnect() { watch.delete(this.callback) }
    },
  })
  window.addEventListener('gui:variation', ({ detail }) => {
    if (detail.set !== state.setId) return
    const render = () => {
      choice = detail.variant
      for (const callback of watch) callback()
    }
    if (detail.variant === 'muted') setTimeout(render, delay)
    else render()
  })
  return { document, storage }
}

function panel(surface) {
  let preview = { frame: state.frame, route: state.route, generation: '1', document: surface.document }
  let shown
  const relay = createGuiVariationRelay(() => preview, value => { shown = value })
  return { relay, shown: () => shown, replace: (overrides, record = state) => { preview = { ...preview, ...overrides }; relay.connect(record) } }
}

test('a delayed B render clears A acknowledgement and retry verifies the actual choice', async () => {
  const surface = documentSurface({ delay: 125 })
  const { relay, shown } = panel(surface)
  relay.connect(state)
  await relay.activate('original')
  assert.equal(relay.check().choiceId, 'original')
  const pendingB = relay.activate('muted')
  await relay.activate('bordered')
  assert.equal(relay.check().choiceId, 'bordered')
  await pendingB
  await new Promise(resolve => setTimeout(resolve, 130))
  assert.equal(relay.check(), null)
  assert.match(shown().note, /changed in the app/)
  await relay.activate('bordered')
  assert.deepEqual(relay.check(), { choiceId: 'bordered', frame: 'records', route: '/records/3', generation: '1',
    sourceDigest: 'prepared-digest' })
})

test('a new document and source generation cannot inherit render acknowledgement', async () => {
  const surface = documentSurface()
  const { relay, shown, replace } = panel(surface)
  relay.connect(state)
  await relay.activate('bordered')
  replace({ route: '/records/other' })
  assert.equal(relay.check(), null)
  assert.equal(shown().available, false)
  const reopened = documentSurface({ storage: surface.storage })
  replace({ document: reopened.document, route: state.route, generation: '2' })
  assert.equal(relay.check(), null)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(relay.check()?.choiceId, 'bordered')
  assert.equal(relay.check()?.generation, '2')
  replace({}, { ...state, stale: true })
  assert.equal(relay.check(), null)
})
