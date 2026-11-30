import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { waitFor } from '../durable/native-queue-host.mjs'

const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')

export async function checkpoint(page, diagramsExpected, tablesExpected) {
  let observed
  await waitFor(async () => {
    observed = await page.evaluate(async () => {
      await document.fonts.ready
      const registry = await indexedDB.databases()
      if (!registry.some(item => item.name === 'drawDB')) return
      return new Promise((resolve, reject) => {
        const request = indexedDB.open('drawDB')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const database = request.result
          const transaction = database.transaction(['templates', 'diagrams'], 'readonly')
          const templates = transaction.objectStore('templates').getAll()
          const diagrams = transaction.objectStore('diagrams').getAll()
          transaction.onerror = () => { database.close(); reject(transaction.error) }
          transaction.oncomplete = () => {
            database.close()
            resolve({
              templates: templates.result.map(({ id, templateId, ...content }) => content),
              diagrams: diagrams.result.map(({ id, diagramId, lastModified, ...content }) => ({ id: diagramId, content })),
              settings: JSON.parse(localStorage.getItem('settings') ?? 'null'),
              environment: {
                locale: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                viewport: [innerWidth, innerHeight], zoom: visualViewport.scale, dpr: devicePixelRatio,
                theme: document.body.getAttribute('theme-mode'), fonts: document.fonts.status,
              },
            })
          }
        }
      })
    })
    return observed?.templates.length === 6 && observed.diagrams.length === diagramsExpected &&
      (tablesExpected === undefined || observed.diagrams[0]?.content.tables?.length === tablesExpected)
  }, 'Expected ordinary DrawDB data checkpoint', 15000)
  const { templates, diagrams, settings, environment } = observed
  return {
    titles: templates.map(item => item.title), digest: hash({ templates, settings }),
    diagrams: diagrams.map(item => ({ id: item.id, tables: item.content.tables?.length, digest: hash(item.content) })),
    environment,
  }
}

export async function bankSmoke(context, page, origin) {
  await page.goto(origin + '/editor')
  await page.getByText('Choose a database', { exact: true }).waitFor({ timeout: 20000 })
  const blank = await checkpoint(page, 0)
  await page.goto(origin + '/templates')
  const bank = page.getByText('Bank schema', { exact: true })
  const fork = bank.locator('xpath=..').getByRole('button')
  const [diagram] = await Promise.all([context.waitForEvent('page'), fork.click()])
  await diagram.waitForURL('**/editor/templates/*')
  const objects = diagram.locator('#canvas foreignObject.group')
  await waitFor(async () => await objects.count() === 7, 'Seven Bank tables did not render', 20000)
  const tableAction = diagram.locator('button').filter({ has: diagram.locator('svg path[d="M4 2 L20 2 A4 4 0 0 1 22 4 L22 14 M14 22 L4 22 A4 4 0 0 1 1 18 L1 4 A4 4 0 0 1 5 2 M22 17 L22 25 M18 21 L26 21 M1 8 L22 8"]') })
  await tableAction.click()
  await waitFor(async () => await objects.count() === 8, 'Native Add table did not render an eighth table')
  await diagram.keyboard.press('Control+s')
  const saved = await checkpoint(diagram, 1, 8)
  const [item] = saved.diagrams
  assert.equal(item.tables, 8)
  const savedURL = origin + '/editor/diagrams/' + item.id
  await diagram.goto(savedURL)
  await waitFor(async () => await objects.count() === 8, 'Saved Bank diagram did not reopen with eight tables')
  const reopened = await checkpoint(diagram, 1, 8)
  assert.deepEqual(reopened.diagrams, saved.diagrams)
  return { blank, savedURL, saved, reopened }
}
