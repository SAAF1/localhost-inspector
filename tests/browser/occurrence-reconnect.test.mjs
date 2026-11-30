import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import { createHarness } from './harness.mjs'

const tabId = 'semiTabQuarterly'
const legacyUuid = 'ab147199-e12d-4e1e-ab31-d22089a9a56c'
const selector = '#' + tabId
const normalized = [[0, [['data-tabkey', tabId]]]]
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function renderReport(h, uuid, record) {
  await h.app.evaluate(({ uuid, record, tabId }) => {
    const previous = document.querySelector('#report-review')
    const main = document.createElement('main')
    main.id = 'report-review'
    if (record) main.dataset.record = record
    const tab = document.createElement('div')
    tab.id = tab.dataset.tabkey = tabId
    tab.className = 'semi-tabs-tab'
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-controls', 'semiTabPanelQuarterly')
    tab.textContent = 'Quarterly revenue'
    const tabs = document.createElement('div')
    tabs.className = 'semi-tabs-bar'
    tabs.setAttribute('role', 'tablist')
    tabs.dataset.uuid = uuid
    tabs.append(tab)
    main.append(tabs)
    if (previous) previous.replaceWith(main)
    else document.body.prepend(main)
  }, { uuid, record, tabId })
}

async function saveReportEdit(h) {
  await renderReport(h, legacyUuid)
  await h.open()
  await h.select(selector)
  await h.enter('Corner radius', 18)
  await h.settled()
  return (await h.journal())[0]
}

const waitForRadius = (h, radius) => h.app.waitForFunction(({ selector, radius }) =>
  getComputedStyle(document.querySelector(selector)).borderRadius === radius, { selector, radius })

test('a report tab preview survives a new scroll UUID and refuses a different record with the same tab ID', async () => {
  const h = await createHarness({ pendingEdits: true, rebindOccurrence: true })
  try {
    const saved = await saveReportEdit(h)
    assert.equal(saved.target.contextFingerprint, digest(normalized))
    await renderReport(h, randomUUID())
    await waitForRadius(h, '18px')
    await renderReport(h, randomUUID(), 'different-account')
    assert.equal(await h.css('border-radius', selector), '0px')
    await h.select(selector)
    await h.showEdits()
    assert.equal(await h.host.getByRole('button', { name: 'Reconnect saved edit' }).count(), 0)
    assert.equal((await h.journal())[0].id, saved.id)
  } finally { await h.close() }
})

test('trusted selection and confirmation reconnect a legacy report edit under its original ID', async () => {
  const h = await createHarness({ pendingEdits: true, rebindOccurrence: true })
  try {
    const saved = await saveReportEdit(h)
    const legacy = digest([...normalized, [1, [['data-uuid', legacyUuid]]]])
    await h.app.evaluate(fingerprint => {
      window.__journal[0].target.contextFingerprint = fingerprint
      window.__revision++
    }, legacy)
    await renderReport(h, randomUUID())
    await h.app.evaluate(() => window.localhostInspectorRefresh())
    await h.showEdits()
    const reconnect = h.host.getByRole('button', { name: 'Reconnect saved edit' })
    assert.equal(await reconnect.count(), 0)
    assert.equal(await h.css('border-radius', selector), '0px')
    await h.select(selector)
    await h.showEdits()
    assert.equal(await h.page.evaluate(() => visualViewport.scale), 1)
    await reconnect.click()
    const dialog = h.host.getByRole('dialog', { name: 'Reconnect this saved edit?' })
    await dialog.getByText(/18px on Quarterly revenue/).waitFor()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await h.settled()
    assert.equal((await h.journal())[0].target.contextFingerprint, legacy)
    await reconnect.focus()
    await reconnect.press('Enter')
    await dialog.getByRole('button', { name: 'Reconnect', exact: true }).press('Enter')
    await waitForRadius(h, '18px')
    const [rebound] = await h.journal()
    assert.deepEqual(rebound, saved)
    await renderReport(h, randomUUID())
    await waitForRadius(h, '18px')
    await h.previewAction('Undo last preview')
    await h.settled()
    assert.equal(await h.css('border-radius', selector), '0px')
    assert.deepEqual(await h.journal(), [])
  } finally { await h.close() }
})
