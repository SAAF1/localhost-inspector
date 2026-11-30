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
  const objects = diagram.locator('#canvas foreignObject.group')
  await waitFor(() => objects.count().then(count => count === 7), 'Bank fork did not display seven canvas objects')
  // DrawDB's default autosave assigns a real local diagram ID after a fork.
  // Let it settle before issuing an explicit Save for the eight-table diagram.
  await diagram.waitForURL('**/editor/diagrams/*')
  const savedUrl = diagram.url()
  // The pinned toolbar renders its unlabeled Add Table icon inside the button.
  const icon = diagram.locator('svg path[d="M4 2 L20 2 A4 4 0 0 1 22 4 L22 14 M14 22 L4 22 A4 4 0 0 1 1 18 L1 4 A4 4 0 0 1 5 2 M22 17 L22 25 M18 21 L26 21 M1 8 L22 8"]')
  const add = diagram.locator('button').filter({ has: icon })
  await add.click()
  await waitFor(() => objects.count().then(count => count === 8), 'Add table did not produce an eighth canvas object')
  await diagram.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  return { page: diagram, receipt: { forkUrl, savedUrl, canvasObjectsBefore: 7, canvasObjectsAfter: 8 } }
}

export async function observeDrawdb(target) {
  return target.locator('html').evaluate(async () => {
    const fontDeadline = new Promise(resolve => setTimeout(resolve, 8000))
    await Promise.race([document.fonts.ready, fontDeadline])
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
