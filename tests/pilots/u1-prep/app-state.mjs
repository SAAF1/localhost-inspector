// Public app setup and read-only observation, shared by any DrawDB host.
export const drawdb = Object.freeze({
  remote: 'https://github.com/drawdb-io/drawdb.git',
  revision: '0d963ec24f550eb86d0947f8d4a6f1443267b057',
  tree: '9ad3c5781a388d87b9fa1f89de10720ec775753b',
  route: '/editor',
  locale: 'en-US',
  timezone: 'UTC',
})

export async function editorReady(target) {
  await target.getByText('Choose a database', { exact: true }).waitFor({ timeout: 45000 })
}

export async function bankDiagram(page, waitFor) {
  await page.goto(new URL('/templates', page.url()).href)
  const bank = page.getByText('Bank schema', { exact: true })
  await bank.waitFor({ timeout: 30000 })
  const popup = page.waitForEvent('popup')
  await bank.locator('..').getByRole('button').click()
  const diagram = await popup
  await diagram.waitForURL('**/editor/templates/*')
  const forkUrl = diagram.url()
  const objects = diagram.locator('#diagram foreignObject')
  await waitFor(() => objects.count().then(count => count === 7), 'Bank fork did not display seven canvas objects')
  const add = diagram.getByRole('button', { name: 'Add table', exact: true })
  if (!(await add.isVisible())) await diagram.getByRole('tab', { name: /^Tables / }).click()
  await add.click()
  await waitFor(() => objects.count().then(count => count === 8), 'Add table did not produce an eighth canvas object')
  await diagram.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await diagram.waitForURL('**/editor/diagrams/*')
  return { page: diagram, receipt: { forkUrl, savedUrl: diagram.url(), canvasObjectsBefore: 7, canvasObjectsAfter: 8 } }
}

export async function observeDrawdb(target) {
  return target.locator('html').evaluate(async () => {
    await document.fonts.ready
    const databases = await indexedDB.databases()
    const database = databases.find(item => item.name === 'drawDB')
    const stores = database && await new Promise((ok, fail) => {
      const request = indexedDB.open(database.name)
      request.onerror = () => fail(request.error)
      request.onsuccess = () => {
        const connection = request.result
        const transaction = connection.transaction(['templates', 'diagrams'], 'readonly')
        const templates = transaction.objectStore('templates').getAll()
        const diagrams = transaction.objectStore('diagrams').getAll()
        transaction.onerror = () => fail(transaction.error)
        transaction.oncomplete = () => {
          connection.close()
          ok({
            templates: templates.result.map(({ id, templateId, ...data }) => data),
            diagrams: diagrams.result.map(({ id, diagramId, lastModified, ...data }) => data),
            diagramIds: diagrams.result.map(diagram => diagram.diagramId),
          })
        }
      }
    })
    return {
      url: location.href,
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, zoom: visualViewport.scale },
      locale: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      theme: document.body.getAttribute('theme-mode'),
      fonts: {
        status: document.fonts.status,
        family: getComputedStyle(document.body).fontFamily,
        faces: [...document.fonts].map(({ family, status }) => ({ family, status })),
      },
      settings: JSON.parse(localStorage.getItem('settings') ?? 'null'),
      controlledServiceWorker: Boolean(navigator.serviceWorker?.controller),
      indexedDB: { version: database?.version ?? null, ...stores },
      assets: performance.getEntriesByType('resource')
        .map(entry => entry.name)
        .filter(url => ['script', 'link', 'css'].includes(
          performance.getEntriesByName(url)[0]?.initiatorType,
        )),
    }
  })
}
