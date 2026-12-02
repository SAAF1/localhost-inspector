import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness } from './harness.mjs'

test('reopening five pending edits waits for a local edit and Original locks all source actions', async () => {
  const journal = Array.from({ length: 5 }, (_, i) => ({
    id: 'seed-' + i, route: '/', target: { tag: 'div', id: 'target', slot: null },
    property: 'opacity', before: String(1 - i / 10), observed: String(0.9 - i / 10),
    requested: String(0.9 - i / 10), restore: 'unique',
  }))
  const snapshots = [{ id: 'earlier', label: 'Earlier save', createdAt: new Date().toISOString(), files: [] }]
  const h = await createHarness({ journal, pendingEdits: true, sourceApplyStatus: { status: 'idle', supported: true, snapshots } })
  try {
    await h.open()
    await h.showEdits()
    const save = h.host.locator('#apply-source')
    await save.waitFor()
    const note = h.host.locator('#source-apply-status')
    assert.equal(await save.isEnabled(), true)
    assert.equal(await note.textContent(), '')
    await h.app.evaluate(() => {
      const bridge = window.phaseABridge
      window.sourceWrites = []
      window.phaseABridge = message => {
        if (['applyToSource', 'undoSourceSnapshot'].includes(message.type)) {
          window.sourceWrites.push(message.type)
          return { status: 'applied', appliedIds: ['test'], snapshots: [] }
        }
        return bridge(message)
      }
    })
    await h.previewAction('Show original')
    await h.settled()
    for (const id of ['apply-source', 'undo-last-source', 'undo-source']) {
      const button = h.host.locator('#' + id)
      assert.equal(await button.isDisabled(), true, id)
      await button.evaluate(node => node.onclick())
    }
    assert.deepEqual(await h.app.evaluate(() => window.sourceWrites), [])
    await h.previewAction('Show previews')
    await h.settled()
    assert.equal(await save.isEnabled(), true)
    await h.app.evaluate(() => {
      window.__journal.push({ ...window.__journal[0], id: 'remote', route: '/other' })
      window.__revision++
      window.dispatchEvent(new Event('focus'))
    })
    await h.host.getByRole('tab', { name: 'Edits 6' }).waitFor()
    assert.deepEqual(await h.app.evaluate(() => window.sourceWrites), [])
    await h.host.locator('#design-tab').click()
    await h.select()
    await h.enter('Corner radius', 12)
    await h.settled()
    await h.app.waitForFunction(() => window.sourceWrites.length > 0)
    assert.deepEqual(await h.app.evaluate(() => window.sourceWrites), ['applyToSource'])
  } finally { await h.close() }
})

test('a source save with an off-page target stays unverified after the journal retires', async () => {
  const journal = [{
    id: 'off-page', route: '/another', target: { tag: 'div', id: 'another', slot: null },
    property: 'opacity', before: '1', requested: '0.7', observed: '0.7', restore: 'unique',
  }]
  const h = await createHarness({ journal, pendingEdits: true,
    sourceApplyStatus: { status: 'idle', supported: true, snapshots: [] } })
  try {
    await h.app.evaluate(() => {
      const bridge = window.phaseABridge
      window.phaseABridge = message => {
        if (message.type !== 'applyToSource') return bridge(message)
        window.__journal = []
        window.__revision++
        return { status: 'applied', appliedIds: ['off-page'], snapshots: [] }
      }
    })
    await h.open()
    await h.showEdits()
    await h.host.locator('#apply-source').click()
    const note = h.host.locator('#source-apply-status[data-error]')
    await note.waitFor()
    assert.match(await note.innerText(), /Source updated/)
    assert.deepEqual(await h.operations(), [])
  } finally { await h.close() }
})
