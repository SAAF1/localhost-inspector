// Public setup receipt. Run with a clean, locked, built DrawDB source checkout.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { arch, platform, release, tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { installedControls } from '../durable/installed-controls.mjs'
import { availablePort, processOwner, waitFor } from '../durable/native-queue-host.mjs'
import { bankDiagram, drawdb, editorReady, observeDrawdb } from './app-state.mjs'
import { observeScope, readStyle, selectScope, submitSize } from './inspection.mjs'

const arm = 'a6'
const engine = '231309452cd738bc2f46451d54e13272ec0d7430'
const engineTree = '6744e8888f73f68fb8c5e3826e917d5000de9b8f'
const expectedLock = 'c793e2893337dfb24f5534d8a8cf86ef5c5abf375c2b7bb688e56fa66600b4c1'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const map = fileURLToPath(new URL('./', import.meta.url))
const source = await realpath(process.argv[2])
const evidence = resolve(process.argv[3])
const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-u1-' + arm + '-')))
const studio = join(root, 'studio')
const exec = promisify(execFile)
const services = processOwner()
const ports = []
const trace = []
let context
let stage = 'verify inputs'
let activePage
const browserOptions = {
  channel: 'chromium', chromiumSandbox: true, headless: true,
  locale: drawdb.locale, timezoneId: drawdb.timezone,
  colorScheme: 'light', viewport: { width: 1440, height: 900 },
}

await mkdir(evidence, { recursive: true })
function record(event, fields = {}) {
  const row = { at: new Date().toISOString(), event, ...fields }
  trace.push(row)
  console.log(JSON.stringify(row))
}

function sha(data) {
  return createHash('sha256').update(data).digest('hex')
}
async function inventory(directory) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
  const pairs = await Promise.all(files.map(async entry => {
    const path = join(entry.parentPath, entry.name)
    return [relative(directory, path), sha(await readFile(path))]
  }))
  return Object.fromEntries(pairs.sort(([a], [b]) => a.localeCompare(b)))
}

async function git(dir, ...args) {
  return (await exec('git', ['-C', dir, ...args])).stdout.trim()
}
async function listeners(port) {
  const { stdout } = await exec('/usr/bin/lsof', ['-nP', '-t', '-iTCP:' + port, '-sTCP:LISTEN'])
  return Promise.all(stdout.trim().split('\n').filter(Boolean).map(async pid => ({ pid: Number(pid), cwd: await readlink('/proc/' + pid + '/cwd') })))
}
function listening(port) {
  return new Promise(done => {
    const socket = createConnection({ host: '127.0.0.1', port, timeout: 500 })
    const finish = result => { socket.destroy(); done(result) }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

function photograph(page, label) {
  return page.screenshot({ path: join(evidence, label + '.png'), animations: 'disabled', timeout: 12000 })
}
async function browserIdentity(requested) {
  const session = await context.browser().newBrowserCDPSession()
  try {
    const { product } = await session.send('Browser.getVersion')
    const dataArgument = '--user-data-dir=' + requested
    const { stdout } = await exec('ps', ['-eo', 'pid,args'])
    const pid = Number(stdout.split('\n').find(line => line.includes(dataArgument) && !line.includes('--type='))?.trim().split(/\s+/)[0])
    assert.ok(pid, 'Chromium profile owner was not observed')
    const argv = (await readFile('/proc/' + pid + '/cmdline', 'utf8')).split('\0')
    assert.ok(argv.includes(dataArgument))
    const actual = await realpath(dataArgument.slice('--user-data-dir='.length))
    assert.equal(actual, await realpath(requested))
    assert.ok(!argv.includes('--no-sandbox'))
    return { product, pid, requested, actual, sandbox: true }
  } finally {
    await session.detach()
  }
}

async function dataReceipt(target, count, expectedTables) {
  let view
  await waitFor(async () => {
    view = await observeDrawdb(target)
    return view.indexedDB.templates?.length === 6 && view.indexedDB.diagrams.length === count &&
      (expectedTables === undefined || view.indexedDB.diagrams[0]?.tables.length === expectedTables)
  }, 'DrawDB did not reach expected data checkpoint')
  const { indexedDB, ...environment } = view
  return {
    ...environment,
    assets: environment.assets.filter(url => !url.startsWith(environment.url.split('/').slice(0, 3).join('/') + '/node_modules/')),
    state: {
      version: indexedDB.version,
      templates: indexedDB.templates.map(template => template.title),
      templateContentSha256: sha(JSON.stringify(indexedDB.templates)),
      diagramIds: indexedDB.diagramIds,
      diagramTableCounts: indexedDB.diagrams.map(diagram => diagram.tables.length),
      diagramContentSha256: sha(JSON.stringify(indexedDB.diagrams)),
      hash: sha(JSON.stringify({ settings: view.settings, templates: indexedDB.templates, diagrams: indexedDB.diagrams })),
    },
  }
}
async function serveBytes(url) {
  const response = await fetch(url)
  assert.equal(response.status, 200, url)
  return { url, type: response.headers.get('content-type'), sha256: sha(Buffer.from(await response.arrayBuffer())) }
}

try {
  assert.equal(await git(source, 'rev-parse', 'HEAD'), drawdb.revision)
  assert.equal(await git(source, 'rev-parse', 'HEAD^{tree}'), drawdb.tree)
  assert.equal(await git(source, 'status', '--porcelain', '--untracked-files=all'), '')
  assert.equal(await git(repo, 'rev-parse', engine + '^{tree}'), engineTree)
  assert.equal(await git(repo, 'diff', engine, '--', '.', ':(exclude)tests/pilots/u1-prep', ':(exclude).github/workflows/a6-preparation.yml'), '')
  assert.equal(sha(await readFile(join(source, 'package-lock.json'))), expectedLock)
  const built = await inventory(join(source, 'dist'))
  const extension = await inventory(join(repo, 'dist/extension'))
  const browser = chromium.executablePath()
  record('validated source and generated builds', {
    platform: [platform(), release(), arch()], node: process.version, source, drawdb,
    arm, inspectorCheckout: await git(repo, 'rev-parse', 'HEAD'), inspectorCheckoutTree: await git(repo, 'rev-parse', 'HEAD^{tree}'),
    inspectorEngine: engine, inspectorEngineTree: engineTree, commonSetup: '7337fc387cf0cd022817aa7bef4dfe0a92e3410a',
    drawdbLock: sha(await readFile(join(source, 'package-lock.json'))),
    inspectorLock: sha(await readFile(join(repo, 'package-lock.json'))),
    chromium: { executable: await realpath(browser), sha256: sha(await readFile(browser)) },
    extensionSha256: sha(JSON.stringify(extension)), ordinaryBuildSha256: sha(JSON.stringify(built)),
    mapSha256: sha(await readFile(join(map, 'map.json'))),
  })
  await writeFile(join(evidence, 'build-digests.json'), JSON.stringify({ built, extension }, null, 2) + '\n')

  // The two browser checks can run on independent reset state.
  let ordinaryBaselineHash = '568777b7d3d681bb54f655bf3e50cf0d3b9036f969ae0a563fb7305602f5d3e1'
  if (process.env.INSPECTOR_U1_SMOKE === 'installed') {
    record('using the independently validated B1 ordinary app checkpoint', {
      stateHash: ordinaryBaselineHash, control: '7337fc387cf0cd022817aa7bef4dfe0a92e3410a',
      ordinaryBuildSha256: sha(JSON.stringify(built)),
    })
  } else {
    stage = 'ordinary production entry'
    const ordinaryPort = await availablePort()
    ports.push(ordinaryPort)
    const origin = 'http://127.0.0.1:' + ordinaryPort
    const command = [join(source, 'node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(ordinaryPort), '--strictPort']
    const server = services.start('DrawDB Vite preview', command, { cwd: source })
    await waitFor(() => listening(ordinaryPort), 'DrawDB server unavailable')
    assert.deepEqual(await listeners(ordinaryPort), [{ pid: server.child.pid, cwd: source }])
    record('ordinary listener', { command: [process.execPath, ...command], port: ordinaryPort, pid: server.child.pid,
      cwd: source, stop: 'kill -TERM -- -' + server.child.pid })

    const ordinaryProfiles = ['ordinary-a', 'ordinary-b'].map(name => join(root, name))
    let sentinel
    for (let i = 0; i < 3; i++) {
      const profile = ordinaryProfiles[i === 1 ? 1 : 0]
      context = await chromium.launchPersistentContext(profile, browserOptions)
      const browser = await browserIdentity(profile)
      let page = context.pages()[0]
      activePage = page
      await page.goto(i === 2 ? sentinel.url : origin + drawdb.route)
      if (i < 2) await editorReady(page)
      const before = await dataReceipt(page, i === 2 ? 1 : 0, i === 2 ? 8 : undefined)
      assert.equal(new URL(before.url).pathname.startsWith(drawdb.route), true)
      assert.equal(before.controlledServiceWorker, false)
      if (i === 0) {
        ordinaryBaselineHash = before.state.hash
        const scripts = await page.locator('script[type=module][src]').evaluateAll(nodes => nodes.map(node => node.src))
        const assets = await Promise.all([origin + drawdb.route, ...scripts].map(serveBytes))
        assets.forEach(asset => assert.equal(asset.sha256, built[new URL(asset.url).pathname.slice(1)] ?? built['index.html']))
        record('ordinary fresh profile seeded by the pinned app', { browser, ...before, assets })
        await photograph(page, '01-ordinary-fresh')
        const bank = await bankDiagram(page, waitFor)
        page = bank.page
        activePage = page
        sentinel = await dataReceipt(page, 1, 8)
        assert.equal(sentinel.url, bank.receipt.savedUrl)
        assert.deepEqual(sentinel.state.diagramTableCounts, [8])
        record('ordinary profile A forked Bank schema, added a table and saved through the app', { browser, state: sentinel.state, ...bank.receipt })
        await photograph(page, '05-ordinary-bank-saved')
      } else if (i === 1) {
        assert.equal(before.state.hash, ordinaryBaseline.state.hash)
        record('same origin, fresh profile B stayed at the untouched app checkpoint', { browser, state: before.state })
      } else {
        assert.deepEqual(before.state, sentinel.state)
        await waitFor(() => page.locator('#canvas foreignObject.group').count().then(count => count === 8), 'Saved Bank diagram did not reopen with eight canvas objects')
        record('ordinary profile A reopen retained its own saved Bank diagram', { browser, state: before.state, renderedCanvasObjects: 8 })
      }
      await context.close()
      context = undefined
      activePage = undefined
    }
  }

  stage = 'unmodified Studio startup and bound copies'
  const studioCommand = [join(repo, 'scripts/preview-studio.mjs'), studio, source, map]
  const studioProcess = services.start('Inspector Studio', studioCommand, { cwd: repo })
  await waitFor(() => studioProcess.output.includes('Studio ready') || studioProcess.child.exitCode !== null, 'Studio startup deadline', 90000)
  const config = JSON.parse(await readFile(join(studio, 'studio.json'), 'utf8'))
  ports.push(config.helperPort, ...config.versions.map(item => item.port))
  assert.ok(studioProcess.output.includes('Studio ready'), studioProcess.output)
  const state = await realpath(join(studio, 'helper'))
  const helperEnv = { ...process.env, INSPECTOR_HELPER_PORT: String(config.helperPort) }
  async function helper(...args) {
    const { stdout } = await exec(process.execPath, [join(repo, 'local-helper.mjs'), state, ...args], { env: helperEnv })
    return args[0] === 'status'
      ? stdout.trim().split('\n').map(line => JSON.parse(line))
      : [JSON.parse(stdout)]
  }
  const status = await helper('status')
  const versions = []
  for (const version of config.versions) {
    const [listener] = await listeners(version.port)
    assert.equal(listener.cwd, version.app)
    assert.equal(await git(version.app, 'rev-parse', 'HEAD^{tree}'), drawdb.tree)
    assert.equal(await git(version.app, 'status', '--porcelain', '--untracked-files=all'), '')
    const binding = status.find(item => item.origin === version.origin)
    assert.equal(binding.connection, 'verified')
    assert.equal(binding.source, version.app)
    const manifest = await readFile(join(version.directory, 'prepared.json'))
    const prepared = JSON.parse(manifest)
    assert.equal(prepared.bindingError, undefined)
    const [snapshot] = await helper('handoff', String(version.port))
    assert.equal(snapshot.operations.length, 0)
    versions.push({ id: version.id, origin: version.origin, listener, basis: version.basis,
      effectiveTree: drawdb.tree, preparedSha256: sha(manifest), sites: prepared.sites.length,
      preparation: prepared.preparation, sourcePatch: null, journal: binding.journal, revision: snapshot.revision })
  }
  record('Studio bound real app copies and fresh journals', {
    pid: studioProcess.child.pid, command: [process.execPath, ...studioCommand], cwd: repo,
    stop: 'kill -TERM -- -' + studioProcess.child.pid, helperPort: config.helperPort,
    helper: await listeners(config.helperPort), state, versions,
  })

  stage = 'installed Studio DrawDB editor frame'
  const design = config.versions.find(item => item.id === 'a')
  const studioUrl = route => new URL('/__inspector-flow/?page=' + encodeURIComponent(route) + '&editor=extension', design.origin).href
  const installedProfile = join(root, 'installed')
  const extensionDir = join(repo, 'dist/extension')
  context = await chromium.launchPersistentContext(installedProfile, {
    ...browserOptions, viewport: { width: 1560, height: 1000 },
    args: ['--disable-extensions-except=' + extensionDir, '--load-extension=' + extensionDir,
      '--enable-unsafe-extension-debugging'],
  })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 12000 })
  const extensionId = new URL(worker.url()).host
  const settings = await context.newPage()
  await settings.goto('chrome-extension://' + extensionId + '/settings.html')
  await settings.locator('#port').fill(String(config.helperPort))
  const key = (await readFile(join(state, 'pairing-key'), 'utf8')).trim()
  try {
    await settings.locator('#key').fill(key)
    await settings.locator('#connect').click()
    await settings.locator('#result').filter({ hasText: 'Connected' }).waitFor({ timeout: 7000 })
  } catch (error) {
    throw Error((error.stack ?? error.message).replaceAll(key, '[redacted]'))
  }
  await settings.close()

  const page = context.pages()[0] ?? await context.newPage()
  activePage = page
  page.on('pageerror', error => record('browser exception', { message: error.message }))
  page.on('response', response => {
    const url = response.url()
    if (response.status() >= 400 && url.startsWith(design.origin + '/') && !/previews\.json|favicon\.ico/.test(url)) {
      record('DrawDB or Studio HTTP error', { url, status: response.status() })
    }
  })
  page.on('framenavigated', frame => record('browser frame navigation', { url: frame.url() }))
  await page.goto(studioUrl(drawdb.route), { waitUntil: 'domcontentloaded' })
  const frame = page.frameLocator('#app-preview')
  await editorReady(frame)
  record('Studio rendered the ordinary app before extension attachment', {
    shell: page.url(), frame: await frame.locator('html').evaluate(() => location.href),
  })
  const action = await context.browser().newBrowserCDPSession()
  try {
    const { targetInfos } = await action.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = targetInfos.find(item => item.url === page.url())
    assert.ok(tab, 'Real Studio tab must receive the installed extension action')
    await action.send('Extensions.triggerAction', { id: extensionId, targetId: tab.targetId })
  } finally {
    await action.detach()
  }
  await page.waitForFunction(() => document.querySelector('#app-preview')?.dataset.inspectorDocument, null, { timeout: 15000 })
  const editor = await dataReceipt(frame, 0)
  assert.equal(editor.state.hash, ordinaryBaselineHash)
  assert.equal(editor.url, design.origin + drawdb.route)
  const documentId = await page.locator('#app-preview').getAttribute('data-inspector-document')
  const runtimeFiles = await Promise.all(['/editor', '/src/main.jsx', '/src/index.css'].map(path => serveBytes(design.origin + path)))
  const otherSource = await serveBytes(config.versions[0].origin + '/src/main.jsx')
  const observedAssets = editor.assets.filter(url => /\/src\/(main\.jsx|index\.css)(\?|$)/.test(url))
  assert.ok(observedAssets.some(url => url.includes('/src/main.jsx')))
  record('installed extension opened the actual DrawDB editor frame', {
    browser: await browserIdentity(installedProfile), shell: page.url(), ...editor, runtimeFiles, originalServedMain: otherSource,
  })
  await photograph(page, '02-studio-editor')

  stage = 'public support-page Inspector controls'
  await page.goto(studioUrl('/bug-report'))
  await page.waitForFunction(() => document.querySelector('#app-preview')?.dataset.inspectorDocument)
  const title = frame.getByText('Report a bug', { exact: true })
  await title.waitFor()
  const peer = frame.getByText('Expected behaviour', { exact: true })
  const baseline = await readStyle(title)
  const untouched = await readStyle(peer)
  assert.equal(baseline[1], '')
  await frame.getByPlaceholder('Title', { exact: true }).fill('Public setup self-check')
  await frame.getByPlaceholder('Title', { exact: true }).evaluate(node => { node.blur() })
  assert.equal(await frame.getByRole('button', { name: 'Submit', exact: true }).isEnabled(), true)
  await title.click({ modifiers: ['Meta'] })
  const { panel } = installedControls(page, worker)
  const requested = String(Number.parseFloat(baseline[0]) + 3)
  assert.notEqual(baseline[0], requested + 'px', 'Actual-application observer must reject unsaved value')
  const onSupport = await page.locator('#app-preview').getAttribute('data-inspector-document')
  assert.notEqual(onSupport, documentId, 'Ordinary route change must reach the current app document')
  const snapshot = () => observeScope(page, worker, title)
  const beforeScope = await snapshot()
  let shared
  if (beforeScope.scope?.visible) {
    await selectScope(page, panel, beforeScope, 'shared')
    const decision = await waitFor(async () => {
      const receipt = await snapshot()
      return !receipt.owner.includes('Checking shared CSS owner') && receipt
    }, 'The shared scope did not settle')
    shared = { decision, outcome: 'shared edit was not admitted by the frozen source-owner contract' }
    if (decision.eligible) {
      await submitSize(page, panel, requested)
      const result = await waitFor(async () => {
        const [handoff] = await helper('handoff', String(design.port))
        const view = await snapshot()
        return (handoff.operations.length || view.status.error) && { handoff, view }
      }, 'Shared edit neither saved nor refused')
      if (result.handoff.operations.length) {
        const change = result.handoff.operations[0].changes[0]
        assert.equal(change.property, 'font-size')
        assert.equal(change.observed, requested + 'px')
        assert.equal((await readStyle(title))[0], requested + 'px')
        assert.deepEqual(await readStyle(peer), untouched)
        const donor = Boolean(change.cssOwner) || result.view.donorRules.some(rule => !beforeScope.donorRules.includes(rule))
        shared = { decision, outcome: donor ? 'donor reached' : 'retained shared path reached', donor, change, after: result.view }
        await panel('#edits-tab')
        await panel('#undo')
        await waitFor(async () => !(await helper('handoff', String(design.port)))[0].operations.length, 'Shared smoke Undo did not clear journal')
        await waitFor(async () => JSON.stringify(await readStyle(title)) === JSON.stringify(baseline), 'Shared smoke Undo did not restore the title')
        await panel('#design-tab')
        await title.click({ modifiers: ['Meta'] })
      } else {
        assert.deepEqual(await readStyle(title), baseline)
        shared = { decision, outcome: 'shared edit refused without saving', after: result.view }
      }
    }
  } else {
    shared = { decision: beforeScope, outcome: 'shared-scope control unavailable for this public use' }
  }
  record('public support-page shared scope observed', { route: '/bug-report', scope: shared })
  await selectScope(page, panel, await snapshot(), 'selected')
  await submitSize(page, panel, requested)
  const saved = await waitFor(async () => {
    const [handoff] = await helper('handoff', String(design.port))
    return handoff.operations.length === 1 && handoff
  }, 'Public selected-element edit lacked durable saved acknowledgment')
  const [change] = saved.operations[0].changes
  const after = await snapshot()
  assert.equal(change.property, 'font-size')
  assert.equal(change.observed, requested + 'px')
  assert.equal(change.cssOwner, undefined)
  assert.deepEqual(after.donorRules, beforeScope.donorRules)
  assert.deepEqual(await readStyle(title), [requested + 'px', requested + 'px'])
  assert.deepEqual(await readStyle(peer), untouched)
  for (const sibling of config.versions.filter(item => item.id !== design.id)) {
    const [snapshot] = await helper('handoff', String(sibling.port))
    assert.equal(snapshot.operations.length, 0)
  }
  record('public edit saved only in design A and left its peer and sibling journals intact', {
    route: '/bug-report', mechanism: 'retained selected-element path', donorReached: false, chosenScope: after.scope, change, baseline, requested, revision: saved.revision, operationId: saved.operations[0].id, peer: untouched,
  })
  await photograph(page, '03-public-saved')
  await panel('#edits-tab')
  await panel('#undo')
  const undone = await waitFor(async () => {
    const [snapshot] = await helper('handoff', String(design.port))
    return snapshot.revision > saved.revision && snapshot.operations.length === 0 && snapshot
  }, 'Public Undo lacked durable acknowledgment')
  assert.deepEqual(await readStyle(title), baseline)
  assert.deepEqual(await readStyle(peer), untouched)
  assert.equal(await git(source, 'status', '--porcelain', '--untracked-files=all'), '')
  record('public Undo restored the baseline and left upstream clean', { revision: undone.revision, baseline, peer: untouched })
  await photograph(page, '04-public-undone')
} catch (error) {
  record('failed', { stage, message: error.stack ?? error.message, services: services.log() })
  if (activePage) await photograph(activePage, 'failure').catch(() => {})
  process.exitCode = 1
} finally {
  const errors = []
  await context?.close().catch(error => errors.push(error.message))
  await services.close().catch(error => errors.push(error.message))
  const live = []
  for (const port of ports) if (await listening(port)) live.push(port)
  const { stdout } = await exec('ps', ['-eo', 'pid,args'])
  const remaining = stdout.split('\n').filter(line => line.includes(root))
  if (live.length || remaining.length || errors.length) process.exitCode = 1
  record('cleanup', { checkedPorts: ports, live, remaining, errors, logs: services.log() })
  await writeFile(join(evidence, 'result.json'), JSON.stringify(trace, null, 2) + '\n')
  await rm(root, { recursive: true, force: true })
}
