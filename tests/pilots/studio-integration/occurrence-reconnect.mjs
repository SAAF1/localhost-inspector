import assert from 'node:assert/strict'
import { until } from '../studio-foundation/host.mjs'
import { defaultTemplates, tabPreview } from './drawdb.mjs'

export async function reconnectOccurrence({ frame, panel, q, journal, record, screenshot }) {
  const original = await journal()
  const saved = original.edits.find(edit => edit.id === q)
  assert.ok(saved?.target?.contextFingerprint)
  const before = await tabPreview(frame)
  assert.equal(before.id, saved.target.id)
  assert.equal(before.computed, saved.before)
  assert.equal(before.inline, '')
  await defaultTemplates(frame).click({ modifiers: ['Meta'], position: { x: 3, y: 12 } })
  await panel.click('#edits-tab')
  const reconnect = 'button.li-pending-reconnect[data-edit-id="' + q + '"][aria-label="Reconnect saved edit"]'
  const dialog = 'dialog[aria-labelledby="reconnect-title"][open]'
  await panel.click(reconnect)
  const prompt = await panel.read(dialog)
  assert.match(prompt?.text ?? '', /Reconnect this saved edit\?/)
  assert.match(prompt.text, /Default templates|semiTab1/i)
  await screenshot('legacy-reconnect-prompt')
  await panel.click(dialog + ' button[value="cancel"]')
  assert.deepEqual(await journal(), original)
  assert.equal((await tabPreview(frame)).computed, saved.before)
  await panel.click(reconnect)
  await panel.click(dialog + ' button[value="reconnect"]')
  const rendered = await until(async () => {
    const observed = await tabPreview(frame)
    return observed.computed === saved.requested && observed
  }, 'The original scope did not render after explicit Reconnect')
  const updated = await journal()
  assert.equal(updated.revision, original.revision + 1)
  assert.notEqual(updated.edits.find(edit => edit.id === q)?.target?.contextFingerprint, saved.target.contextFingerprint)
  assert.deepEqual(updated.edits, original.edits.map(edit => edit.id === q ? {
    ...edit, target: { ...edit.target, contextFingerprint: rendered.fingerprints.contextFingerprint },
  } : edit))
  record('normal reconnect kept the exact legacy operation and rewrote its context once', {
    q, fromRevision: original.revision, toRevision: updated.revision, before, rendered,
  })
  await screenshot('legacy-reconnected')
  return updated.revision
}
