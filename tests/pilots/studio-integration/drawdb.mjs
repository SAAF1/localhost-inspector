import assert from 'node:assert/strict'
import { until } from '../studio-foundation/host.mjs'

export const templateCard = target => target.locator('div.bg-gray-100.border:visible')
  .filter({ has: target.locator('button .fa-code-fork') })
export const templateTitle = target => target.getByText('Database schema templates', { exact: true })
export const defaultTemplates = target => target.getByRole('tab', { name: 'Default templates' })
export const customTemplates = target => target.getByRole('tab', { name: 'Your templates' })

export async function snapshots(target) {
  return templateCard(target).evaluateAll(cards => cards.map(element => ({
    title: element.querySelector(':scope > .px-4.py-3 .font-bold')?.textContent,
    radius: getComputedStyle(element).borderRadius,
    thumbnail: getComputedStyle(element.querySelector('.h-48 > svg')).borderRadius,
    owner: element.getAttribute('data-oid'),
  })))
}

export async function expectCards(target, count, radius) {
  return until(async () => {
    const cards = await snapshots(target)
    return cards.length === count && cards.every(card => card.radius === radius && card.thumbnail === '6px') && cards
  }, 'Expected ' + count + ' cards at ' + radius + ' and unchanged 6px thumbnails', 25_000)
}

export async function nativeFork(top, target, { saveAsTemplate = false } = {}) {
  const popup = top.waitForEvent('popup', { timeout: 30_000 })
  await templateCard(target).first().locator('button').filter({ has: target.locator('.fa-code-fork') }).click()
  const editor = await popup
  try {
    await editor.waitForURL(/\/editor\/(templates|diagrams)\/[^/]+/)
    const opened = new URL(editor.url()).pathname
    const file = editor.getByText('File', { exact: true }).first()
    await file.waitFor({ timeout: 45_000 })
    if (saveAsTemplate) {
      await file.click()
      await editor.getByText('Save as template', { exact: true }).click()
      await editor.getByText('Template saved!', { exact: true }).waitFor()
    }
    return { opened, final: new URL(editor.url()).pathname, savedAsTemplate: saveAsTemplate }
  } finally { await editor.close() }
}

export async function databaseIdentity(target, nativeRecord) {
  return templateTitle(target).evaluate(async (_, nativeRecord) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('drawDB')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    })
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(['templates', 'diagrams'], 'readonly')
        const templates = transaction.objectStore('templates').getAll()
        const diagrams = transaction.objectStore('diagrams').getAll()
        transaction.onerror = () => reject(transaction.error)
        transaction.oncomplete = () => resolve({ templates: templates.result.map(({ id, templateId, custom, title }) => ({ id, templateId, custom, title })),
          diagrams: diagrams.result.map(({ id, diagramId, title }) => ({ id, diagramId, title })), ...(nativeRecord && {
            savedTemplate: templates.result.find(row => row.templateId === nativeRecord.template),
            savedDiagram: diagrams.result.find(row => row.diagramId === nativeRecord.diagram),
          }) })
      })
    } finally { database.close() }
  }, nativeRecord)
}

export async function tabPreview(target) {
  return defaultTemplates(target).evaluate(async node => {
    const window = node.ownerDocument.defaultView
    const inspector = window.LocalhostInspector
    const style = window.getComputedStyle(node)
    const description = inspector?.describePreviewTarget?.(node, false)
    const fingerprints = description && await inspector.previewTargetForJournal(description)
    return {
      id: node.id, role: node.getAttribute('role'), owner: node.getAttribute('data-li-onlook-source'),
      computed: style.paddingLeft, inline: node.style.getPropertyValue('padding-left'),
      inlinePriority: node.style.getPropertyPriority('padding-left'), declaration: node.getAttribute('style'),
      href: window.location.href, generation: window.localhostInspectorGeneration?.(), fingerprints, occurrenceContext: description?.context,
    }
  })
}

export async function selectCard(target, panel, page, { revalidating = false } = {}) {
  const card = templateCard(target).first()
  const title = card.locator(':scope > .px-4.py-3 .font-bold')
  await title.click({ modifiers: ['Meta'] })
  await page.locator('#localhost-inspector-dock[data-inspector-open]').waitFor()
  const child = await panel.read('.li-appearance-section')
  const field = await panel.read('#control-border-radius')
  assert.ok(!field || field.disabled, 'Unqualified child must not silently expose shared radius edits')
  const outline = target.locator('#localhost-inspector-outlines #outline')
  const dimensions = ['x', 'y', 'width', 'height']
  let parents = 0
  let selected, actual, matched
  while (parents < 5) {
    await panel.click('#parent')
    parents++
    await title.evaluate(node => new Promise(resolve => node.ownerDocument.defaultView.requestAnimationFrame(resolve)))
    const boxes = await Promise.all([outline.boundingBox(), card.boundingBox()])
    selected = boxes[0]
    actual = boxes[1]
    matched = selected && actual && dimensions.every(key => Math.abs(selected[key] - actual[key]) < 3)
    if (matched) break
  }
  assert.ok(matched, 'The selected live frame bounds did not identify the default card: ' + JSON.stringify({ selected, actual }))
  const scope = await panel.read('.li-appearance-section')
  assert.match(scope?.text ?? '', revalidating ? /conflicts with the current app/ : /Shared corners.*6 uses/)
  assert.equal((await panel.read('#control-border-radius')).disabled, revalidating)
  return { child: child?.text, scope: scope.text, parents, selected }
}
