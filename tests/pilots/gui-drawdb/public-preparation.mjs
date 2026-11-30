import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { availablePort, processOwner, waitFor } from '../durable/native-queue-host.mjs'
import { createSourceWorkerExchange } from '../gui/source-worker-exchange.mjs'

const candidate = '4248e76e7e77257257555045ea9f89501d4b3b15'
const candidateTree = '72e28f24e16ad977e800735a68d0bab434888b0c'
const drawdb = '0d963ec24f550eb86d0947f8d4a6f1443267b057'
const drawdbTree = '9ad3c5781a388d87b9fa1f89de10720ec775753b'
const drawdbLock = 'c793e2893337dfb24f5534d8a8cf86ef5c5abf375c2b7bb688e56fa66600b4c1'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const app = await realpath(process.argv[2])
const evidence = resolve(process.argv[3])
const root = await mkdtemp(join(tmpdir(), 'a5-drawdb-public-'))
const helperState = join(root, 'helper')
const map = join(root, 'map')
const responses = join(root, 'responses')
const viteCache = join(root, 'vite-cache')
const services = processOwner()
const ports = []
const events = []
const profiles = []
let context, activePage, pairingKey
const originOf = port => `http://127.0.0.1:${port}`
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const git = (directory, ...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim()
const cleanApp = () => assert.equal(git(app, 'status', '--porcelain', '--untracked-files=all'), '')
const extension = join(repo, 'dist/extension')
const browserOptions = {
  channel: 'chromium', headless: true, chromiumSandbox: true,
  ...(process.env.INSPECTOR_BROWSER ? { executablePath: process.env.INSPECTOR_BROWSER } : {}),
  viewport: { width: 1440, height: 900 }, locale: 'en-US', timezoneId: 'UTC', colorScheme: 'light',
}

function record(event, data = {}) {
  const item = { event, at: new Date().toISOString(), monotonicMs: performance.now(), ...data }
  events.push(item)
  console.log(JSON.stringify(item))
}

async function inventory(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  const files = await Promise.all(entries.filter(entry => entry.isFile()).map(async entry => {
    const path = join(entry.parentPath, entry.name)
    return [relative(directory, path), hash(await readFile(path))]
  }))
  return Object.fromEntries(files.sort(([left], [right]) => left.localeCompare(right)))
}

function listening(port) {
  return new Promise(done => {
    const socket = createConnection({ host: '127.0.0.1', port, timeout: 500 })
    const finish = value => { socket.destroy(); done(value) }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

async function start(label, args, cwd, port, env = process.env) {
  const service = services.start(label, args, { cwd, env })
  await waitFor(() => listening(port), `${label} never listened`, 25000)
  const pid = Number(execFileSync('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim())
  assert.equal(pid, service.child.pid)
  record('listener', { label, command: [process.execPath, ...args], cwd, listenerCwd: await readlink(`/proc/${pid}/cwd`),
    pid, port, stop: `kill -TERM -- -${pid}` })
  return pid
}

async function openProfile(name, options = {}) {
  const path = join(root, name)
  profiles.push(path)
  context = await chromium.launchPersistentContext(path, { ...browserOptions, ...options })
  const cdp = await context.browser().newBrowserCDPSession()
  try {
    record('browser profile', { path, chrome: (await cdp.send('Browser.getVersion')).product, sandbox: true })
  } finally { await cdp.detach() }
  activePage = context.pages()[0] ?? await context.newPage()
  activePage.setDefaultTimeout(15000)
  return activePage
}

async function closeProfile() {
  await context.close()
  context = activePage = undefined
}

async function state(target) {
  return target.locator('html').evaluate(async () => {
    const databases = await indexedDB.databases()
    const database = databases.find(item => item.name === 'drawDB')
    if (!database) return null
    return new Promise((ok, fail) => {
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
          ok({ version: database.version, templates: templates.result.map(item => item.title),
            diagrams: diagrams.result.map(item => ({ id: item.diagramId, tables: item.tables.length })),
            settings: localStorage.getItem('settings'), variationKeys: Object.keys(localStorage).filter(key => key.startsWith('gui:variation:')) })
        }
      }
    })
  })
}

const seeded = target => waitFor(async () => {
  const observed = await state(target)
  return observed?.templates.length === 6 && observed
}, 'Built-in DrawDB templates never populated', 30000)

async function openCatalog(page, origin) {
  await page.goto(origin + '/templates')
  await page.getByText('Bank schema', { exact: true }).waitFor({ timeout: 45000 })
  return seeded(page)
}

async function forkBank(page) {
  // This public app's visible Fork button is icon-only and shares the title row.
  const bank = page.getByText('Bank schema', { exact: true }).locator('..').getByRole('button')
  const popup = page.waitForEvent('popup')
  await bank.click()
  const editor = await popup
  activePage = editor
  await editor.locator('#diagram').getByText('accounts', { exact: true }).waitFor({ timeout: 45000 })
  // DrawDB's default autosave assigns a local diagram URL after opening a template.
  await editor.waitForURL('**/editor/diagrams/*')
  return editor
}

const canvasTables = target => target.locator('#diagram foreignObject.group')
const screenshot = (page, name) => page.screenshot({ path: join(evidence, `${name}.png`), animations: 'disabled', timeout: 12000 })

await mkdir(evidence, { recursive: true })
try {
  assert.equal(git(repo, 'rev-parse', `${candidate}^{tree}`), candidateTree)
  assert.equal(git(repo, 'diff', candidate, '--', '.', ':(exclude)tests/pilots/gui-drawdb', ':(exclude).github/workflows/public-a5-drawdb-preparation.yml'), '')
  assert.equal(git(app, 'rev-parse', 'HEAD'), drawdb)
  assert.equal(git(app, 'rev-parse', 'HEAD^{tree}'), drawdbTree)
  assert.equal(hash(await readFile(join(app, 'package-lock.json'))), drawdbLock)
  cleanApp()
  const builds = { ordinary: await inventory(join(app, 'dist')), extension: await inventory(extension) }
  await writeFile(join(evidence, 'build-digests.json'), JSON.stringify(builds, null, 2) + '\n')
  record('frozen inputs', { candidate, candidateTree, driver: git(repo, 'rev-parse', 'HEAD'), drawdb, drawdbTree, drawdbLock,
    app, node: process.version, inspectorLock: hash(await readFile(join(repo, 'package-lock.json'))),
    ordinaryBuild: hash(JSON.stringify(builds.ordinary)), extensionBuild: hash(JSON.stringify(builds.extension)) })

  const ordinaryPort = await availablePort(), workspacePort = await availablePort(), helperPort = await availablePort()
  ports.push(ordinaryPort, workspacePort, helperPort)
  const ordinaryOrigin = originOf(ordinaryPort), workspaceOrigin = originOf(workspacePort)
  const ordinaryPid = await start('DrawDB Vite production', [join(app, 'node_modules/vite/bin/vite.js'), 'preview',
    '--host', '127.0.0.1', '--port', String(ordinaryPort), '--strictPort'], app, ordinaryPort)
  assert.equal(await readlink(`/proc/${ordinaryPid}/cwd`), app)
  const ordinary = await openProfile('ordinary-bank')
  const before = await openCatalog(ordinary, ordinaryOrigin)
  assert.equal(before.diagrams.length, 0)
  const editor = await forkBank(ordinary)
  assert.equal(await canvasTables(editor).count(), 7)
  await editor.getByText('Settings', { exact: true }).hover()
  await editor.getByText('Autosave', { exact: true }).click()
  await waitFor(async () => JSON.parse((await state(editor)).settings).autosave === false, 'DrawDB Autosave did not turn off')
  const add = editor.locator('button').filter({ has: editor.locator('path[d$="M18 21 L26 21 M1 8 L22 8"]') })
  await add.hover()
  await editor.getByText('Add table', { exact: true }).waitFor()
  await add.click()
  await waitFor(async () => await canvasTables(editor).count() === 8, 'Add Table did not add the eighth canvas table')
  const unsaved = await state(editor)
  assert.equal(unsaved.diagrams[0].tables, 7)
  await editor.keyboard.press('Control+s')
  const savedUrl = editor.url()
  const saved = await waitFor(async () => {
    const observed = await seeded(editor)
    return observed.diagrams[0]?.tables === 8 && observed
  }, 'Ordinary Save did not persist the eighth table')
  assert.deepEqual(saved.diagrams, [{ id: new URL(savedUrl).pathname.split('/').at(-1), tables: 8 }])
  await editor.reload()
  await waitFor(async () => await canvasTables(editor).count() === 8, 'Saved diagram did not reopen with eight canvas tables', 30000)
  await screenshot(editor, '01-public-bank-reopened')
  record('public Bank fork saved and reopened', { before, unsaved, saved, savedUrl, renderedTables: 8 })
  await closeProfile()

  const reset = await openCatalog(await openProfile('ordinary-fresh'), ordinaryOrigin)
  assert.deepEqual(reset, before)
  record('separate ordinary profile reset IndexedDB and storage at the same origin', { reset })
  await closeProfile()

  await Promise.all([map, responses].map(path => mkdir(path)))
  const manifest = { origin: workspaceOrigin, frames: [{ id: 'frame-1', label: 'Templates', route: '/templates', steps: [], checkpoint: [] }],
    connections: [], viewport: browserOptions.viewport }
  await writeFile(join(map, 'map.json'), JSON.stringify(manifest))
  const servingPid = await start('A5 source workspace', [join(repo, 'scripts/flow/serve.mjs'), '--source', app, String(workspacePort), map], repo,
    workspacePort, { ...process.env, INSPECTOR_GUI_VARIATIONS: '1', INSPECTOR_VITE_CACHE: viteCache })
  assert.equal(await readlink(`/proc/${servingPid}/cwd`), app)
  const helperEnv = { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort) }
  const helperArgs = [join(repo, 'local-helper.mjs'), helperState]
  const helper = (...args) => execFileSync(process.execPath, [...helperArgs, ...args], { cwd: repo, env: helperEnv, encoding: 'utf8' }).trim()
  const binding = helper('bind', String(workspacePort), app)
  await start('Inspector helper', [...helperArgs, 'serve'], repo, helperPort, helperEnv)
  const journalBefore = JSON.parse(helper('handoff', String(workspacePort)))
  assert.equal(journalBefore.operations.length, 0)
  record('bound source workspace and clean journal', { binding, journal: journalBefore.revision, helperState, map, responses, viteCache, manifest })

  const page = await openProfile('installed', { args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
    '--enable-unsafe-extension-debugging', '--use-mock-keychain'] })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 15000 })
  const extensionId = new URL(worker.url()).host
  const settings = await context.newPage()
  await settings.goto(`chrome-extension://${extensionId}/settings.html`)
  pairingKey = (await readFile(join(helperState, 'pairing-key'), 'utf8')).trim()
  await settings.locator('#port').fill(String(helperPort))
  await settings.locator('#key').fill(pairingKey)
  await settings.locator('#connect').click()
  await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor()
  await settings.close()

  assert.deepEqual(await openCatalog(page, workspaceOrigin), before)
  const publicEditor = await forkBank(page)
  const route = new URL(publicEditor.url()).pathname
  const forked = await seeded(publicEditor)
  assert.deepEqual(forked.diagrams, [{ id: route.split('/').at(-1), tables: 7 }])
  await publicEditor.close()
  activePage = page
  manifest.frames.push({ id: 'frame-2', label: 'Bank schema', route, steps: [], checkpoint: [] })
  const effectiveMap = JSON.stringify(manifest)
  await writeFile(join(map, 'map.json'), effectiveMap)
  const workspaceUrl = new URL('/__inspector-flow/', workspaceOrigin)
  workspaceUrl.searchParams.set('page', route)
  workspaceUrl.searchParams.set('editor', 'extension')
  await page.goto(workspaceUrl.href)
  const frame = page.frameLocator('#app-preview')
  const owner = frame.locator('#diagram').getByText('accounts', { exact: true })
  await owner.waitFor({ timeout: 45000 })
  const cdp = await context.browser().newBrowserCDPSession()
  try {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = targetInfos.find(item => item.url === page.url())
    assert.ok(tab, 'Expected the live installed workspace tab')
    await cdp.send('Extensions.triggerAction', { id: extensionId, targetId: tab.targetId })
  } finally { await cdp.detach() }
  await page.locator('#app-preview[data-inspector-document]').waitFor({ state: 'attached' })
  assert.deepEqual(await seeded(frame), forked)
  const frameUrl = await frame.locator('html').evaluate(() => location.href)
  assert.equal(frameUrl, workspaceOrigin + route)
  const sourceResponse = await fetch(workspaceOrigin + '/src/main.jsx')
  assert.equal(sourceResponse.status, 200)
  await owner.click({ modifiers: ['Meta'] })
  await page.getByRole('button', { name: 'Alternatives', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Source alternatives' })
  await panel.getByText(/Selected /).waitFor()
  const userRequest = 'Explore two ways to make this table heading easier to scan while preserving normal table interactions.'
  await panel.getByLabel('What would you like to explore?').fill(userRequest)
  await panel.getByRole('button', { name: 'Create source request' }).click()
  const requestBox = panel.getByLabel('Source agent request')
  await requestBox.waitFor()
  const raw = await requestBox.inputValue()
  const handoff = JSON.parse(raw)
  const { selection, checkpoint, set } = handoff.productContext
  assert.equal(handoff.userRequest, userRequest)
  assert.equal(selection.text, 'accounts')
  assert.equal(selection.route, route)
  assert.equal(checkpoint.head, drawdb)
  await screenshot(page, '02-public-installed-request')
  record('installed Alternatives emitted a live source request', { shell: page.url(), frameUrl, extensionId,
    mainModuleSha256: hash(Buffer.from(await sourceResponse.arrayBuffer())), mapSha256: hash(effectiveMap), selection, checkpoint, set,
    requestSha256: hash(raw) })

  // Exercise the unchanged relay with a deliberately mismatched receipt and no source candidate.
  const exchange = await createSourceWorkerExchange(app, evidence, record, { A5_SOURCE_RESPONSES: responses })
  const rejected = assert.rejects(exchange(handoff), /does not match this exact request and patch/)
  const spool = join(evidence, 'generate-request.json')
  await waitFor(async () => readFile(spool, 'utf8').catch(() => ''), 'Relay did not write its request')
  assert.equal(await readFile(spool, 'utf8'), raw)
  const reply = join(responses, 'responses', set)
  await mkdir(reply, { recursive: true })
  await writeFile(join(reply, 'generate.diff'), '')
  await writeFile(join(reply, 'generate.json.tmp'), JSON.stringify({ kind: 'generate', set, requestSha256: 'wrong', patchSha256: hash('') }))
  await rename(join(reply, 'generate.json.tmp'), join(reply, 'generate.json'))
  await rejected
  cleanApp()
  assert.equal(await requestBox.inputValue(), raw)
  await panel.getByRole('button', { name: 'End request' }).click()
  await requestBox.waitFor({ state: 'hidden' })
  assert.equal(JSON.parse(helper('handoff', String(workspacePort))).operations.length, 0)
  record('relay preserved exact request bytes, rejected a mismatched receipt and left source clean', { set, sourceChanged: false, journalOperations: 0 })
  await closeProfile()
} catch (error) {
  const message = error.stack ?? error.message
  record('failed', { message: pairingKey ? message.replaceAll(pairingKey, '[redacted]') : message })
  if (activePage) await screenshot(activePage, 'failure').catch(() => {})
  process.exitCode = 1
} finally {
  const errors = []
  await context?.close().catch(error => errors.push(error.message))
  await services.close().catch(error => errors.push(error.message))
  const live = []
  for (const port of ports) if (await listening(port)) live.push(port)
  const remaining = execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' }).split('\n').filter(line => line.includes(root))
  if (errors.length || live.length || remaining.length) process.exitCode = 1
  record('cleanup', { ports, live, remaining, errors, profiles, services: services.log() })
  await rm(root, { recursive: true, force: true })
  await writeFile(join(evidence, 'events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n')
}
