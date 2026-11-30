import assert from 'node:assert/strict'
import test from 'node:test'
import { requestedGuiChoice } from '../scripts/flow/gui-alternatives.mjs'
import { createGuiVariationRelay } from '../scripts/flow/gui-variation-relay.mjs'
import { consumeRefreshedChoice, refreshedWorkspaceUrl } from '../scripts/flow/proposal-refresh-panel.mjs'

const state = { phase: 'ready', enabled: true, revision: 2, sourceDigest: 'prepared-digest', setId: 'v-test',
  frame: 'records', route: '/records/3', choices: [
    { id: 'original', name: 'Original' }, { id: 'bordered', name: 'Bordered' }, { id: 'muted', name: 'Muted' },
  ] }

function documentSurface({ storage = new Map(), delay = 10, onRender } = {}) {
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
      onRender?.(choice)
      for (const callback of watch) callback()
    }
    if (detail.variant === 'muted') setTimeout(render, delay)
    else render()
  })
  return { document, storage }
}

function panel(surface, initialChoice) {
  let preview = { frame: state.frame, route: state.route, sourceGeneration: '1', document: surface.document }
  let shown
  const relay = createGuiVariationRelay(() => preview, value => { shown = value }, initialChoice)
  const updatePreview = overrides => { preview = { ...preview, ...overrides } }
  return { relay, shown: () => shown, updatePreview, replace(overrides, record = state) {
    updatePreview(overrides)
    relay.connect(record)
  } }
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
  replace({ document: reopened.document, route: state.route, sourceGeneration: '2' })
  assert.equal(relay.check(), null)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(relay.check()?.choiceId, 'bordered')
  assert.equal(relay.check()?.generation, '2')
  replace({}, { ...state, stale: true })
  assert.equal(relay.check(), null)
})

test('refresh carries the saved choice despite stale acknowledgement and checks a fresh successor render', async () => {
  const original = documentSurface()
  const { relay, replace } = panel(original)
  relay.connect(state)
  await relay.activate('muted')
  replace({ sourceGeneration: 'stale' }, { ...state, stale: true })
  assert.equal(relay.check(), null)
  const stored = requestedGuiChoice(original.document.defaultView, { ...state, stale: true })
  assert.deepEqual(stored, { setId: state.setId, choiceId: 'muted' })
  assert.equal(requestedGuiChoice(original.document.defaultView, { ...state, setId: 'other-set' }), null)
  assert.equal(requestedGuiChoice(original.document.defaultView, { ...state, choices: state.choices.slice(0, 2) }), null)

  const successor = documentSurface()
  const next = panel(successor, stored)
  const afterRefresh = { ...state, sourceDigest: 'successor-digest' }
  next.replace({ sourceGeneration: 'successor' }, afterRefresh)
  assert.equal(next.relay.check(), null)
  await waitForChoice(next.relay, 'muted')
  assert.equal(next.relay.check().sourceDigest, 'successor-digest')
  assert.equal(next.relay.check().generation, 'successor')

  const reopened = panel(documentSurface({ storage: successor.storage }), { ...stored, choiceId: 'bordered' })
  reopened.replace({ sourceGeneration: 'fresh-document' }, afterRefresh)
  await waitForChoice(reopened.relay, 'muted')
  assert.equal(reopened.relay.check().generation, 'fresh-document')

  const freshBrowser = panel(documentSurface())
  freshBrowser.relay.connect(afterRefresh)
  await waitForChoice(freshBrowser.relay, 'original')
  const wrongSet = panel(documentSurface(), { ...stored, setId: 'other-set' })
  wrongSet.relay.connect(afterRefresh)
  await waitForChoice(wrongSet.relay, 'original')
})

test('refresh places the choice only on the requesting navigation and consumes it without disturbing the native route', () => {
  const pathname = '/__inspector-flow/'
  const base = 'http://127.0.0.1:4010' + pathname + '?size=large#' + new URLSearchParams({
    context: '1', frame: 'records', page: '/records/3?filter=red#details', view: 'canvas',
  })
  const choice = { setId: state.setId, choiceId: 'muted' }
  const transferred = refreshedWorkspaceUrl(base, pathname, choice)
  assert.equal(transferred.search, '?size=large')
  const window = {
    location: new URL(transferred),
    history: { state: { marker: 1 }, replaceState(state, _title, href) { this.state = state; window.location = new URL(href) } },
  }
  assert.deepEqual(consumeRefreshedChoice(window), choice)
  assert.equal(window.location.href, base)
  assert.deepEqual(window.history.state, { marker: 1 })
  assert.equal(consumeRefreshedChoice(window), null)
  window.location = new URL(transferred.href + '&refresh-choice=bordered')
  assert.equal(consumeRefreshedChoice(window), null)
  assert.equal(window.location.href, base)
  assert.throws(() => refreshedWorkspaceUrl('https://other.test:4010' + pathname, pathname, choice), /unavailable/)
})

async function waitForChoice(relay, id) {
  for (let i = 0; i < 30 && relay.check()?.choiceId !== id; i++) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.equal(relay.check()?.choiceId, id)
}

test('a rendered alternative can change the selected owner class without superseding the switch', async () => {
  let selectionVersion = 0
  let className = 'original-title'
  const surface = documentSurface({ onRender(choice) {
    className = choice + '-title'
    selectionVersion++
  } })
  const getPreview = () => ({ document: surface.document, frame: state.frame, route: state.route,
    sourceGeneration: 'current-document-source', selection: { generation: 'current-selection-' + selectionVersion },
  })
  let shown
  const relay = createGuiVariationRelay(getPreview, value => { shown = value })
  relay.connect(state)
  await relay.activate('bordered')
  assert.equal(className, 'bordered-title')
  assert.equal(relay.check()?.generation, 'current-document-source')
  assert.equal(shown.note, 'Showing Bordered.')
  await relay.activate('muted')
  assert.equal(className, 'muted-title')
  assert.equal(relay.check()?.choiceId, 'muted')
  assert.equal(shown.switching, false)
})

test('an abandoned switch stops waiting even if the host has not announced route replacement', async () => {
  const surface = documentSurface({ delay: 125 })
  const { relay, replace, updatePreview, shown } = panel(surface)
  relay.connect(state)
  await waitForChoice(relay, 'original')
  const switching = relay.activate('muted')
  updatePreview({ route: '/records/elsewhere' })
  await switching
  assert.equal(relay.check(), null)
  assert.equal(shown().available, false)
  assert.equal(shown().switching, false)
  assert.equal(shown().note, '')
  const reopened = documentSurface({ storage: surface.storage })
  replace({ document: reopened.document, sourceGeneration: 'returned-document', route: state.route })
  assert.equal(relay.check(), null)
  await waitForChoice(relay, 'muted')
  assert.equal(relay.check().generation, 'returned-document')
})
