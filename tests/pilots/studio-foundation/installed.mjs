import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { attach, browserIdentity, clickPanel, launch, pair, readAttachment } from './browser.mjs'
import { bundle, closeService, exec, listeners, profileProcesses, sha, startService, until } from './host.mjs'

const baseline = 'df05c9d1334c742110bfb90794e38dcaf1369a0b'
const publicSubject = 'designs/shadcn-admin'
const publicTree = 'a70bc12a7d8469f527f38a9dcf1628fc74f54c41'
const route = '/tasks'
const evidence = resolve(process.argv[2] ?? '')
assert.ok(process.argv[2], 'Usage: node tests/pilots/studio-foundation/installed.mjs EVIDENCE_DIRECTORY')
const repo = await realpath(fileURLToPath(new URL('../../../', import.meta.url)))
const source = await realpath(join(repo, publicSubject))
const appPort = Number(process.env.INSPECTOR_FOUNDATION_PORT ?? '5257')
const helperPort = 5188
assert.ok(Number.isInteger(appPort) && appPort >= 1024 && appPort <= 65535 && appPort !== helperPort)
const origin = 'http://127.0.0.1:' + appPort
const studio = origin + '/__inspector-flow/?page=' + encodeURIComponent(route)
const extension = join(repo, 'dist/extension')

await mkdir(evidence, { recursive: true })
const runRoot = await realpath(await mkdtemp(join(tmpdir(), 'inspector-i01-w0-')))
const profile = join(runRoot, 'chromium')
const state = join(runRoot, 'helper')
const map = join(runRoot, 'map')
const json = (name, data) => writeFile(join(evidence, name + '.json'), JSON.stringify(data, null, 2) + '\n')
const git = async (...args) => (await exec('git', ['-C', repo, ...args])).stdout.trim()
const helper = (...args) => exec(process.execPath, [join(repo, 'local-helper.mjs'), state, ...args])
const handoff = async () => JSON.parse((await helper('handoff', String(appPort))).stdout)
const timeline = []
function record(event, data = {}) {
  const entry = { at: new Date().toISOString(), event, ...data }
  timeline.push(entry)
  console.log(JSON.stringify(entry))
}

const owned = []
const ports = []
const errors = []
let stage = 'verify product, subject and builds'
let context
let page
const screenshot = name => page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled', timeout: 8000 })

try {
  const basis = await git('rev-parse', process.env.INSPECTOR_FOUNDATION_BASIS ?? baseline)
  const tree = await git('rev-parse', basis + '^{tree}')
  const driverCommit = await git('rev-parse', 'HEAD')
  const driverTree = await git('rev-parse', 'HEAD^{tree}')
  const dirty = await git('status', '--porcelain=v1', '--untracked-files=all')
  assert.equal(dirty, '', 'Expected a clean driver and subject checkout')
  assert.equal(await git('diff', basis, '--', '.', ':(exclude)tests/pilots/studio-foundation',
    ':(exclude).github/workflows/studio-foundation-20261130-i01.yml'), '', 'Product differs from the declared basis')
  assert.equal(await git('rev-parse', 'HEAD:' + publicSubject), publicTree)
  const extensionFiles = await bundle(extension)
  assert.deepEqual(extensionFiles, await bundle(join(repo, 'extension')), 'Built extension differs from product source files')
  const appFiles = await bundle(join(source, 'dist'))
  await json('extension-build', extensionFiles)
  await json('public-app-ordinary-build', appFiles)
  record('verified input identities', { run: '20261130-i01', trial: 'T0-public-shadcn-admin', basis, tree, driverCommit, driverTree,
    extension, extensionBuild: extensionFiles.digest, source, sourceRevision: driverCommit, sourceTree: publicTree,
    dirty, node: process.version, platform: process.platform, studio,
    inspectorLockfile: sha(await readFile(join(repo, 'package-lock.json'))), appLockfile: sha(await readFile(join(source, 'pnpm-lock.yaml'))),
    ordinaryBuildDirectory: join(source, 'dist'), ordinaryBuild: appFiles.digest, servedApp: 'live Vite source mode' })

  stage = 'start source-mode Studio and verify actual listener binding'
  for (const port of [appPort, helperPort]) {
    assert.deepEqual(await listeners(port), [], 'Port already held by another process: ' + port)
    ports.push(port)
  }
  await mkdir(map)
  await writeFile(join(map, 'map.json'), JSON.stringify({ origin, viewport: { width: 1440, height: 900 }, connections: [],
    frames: [{ id: 'frame-1', route, heading: 'Tasks', label: 'Tasks', steps: [], checkpoint: [] }] }))
  await copyFile(join(map, 'map.json'), join(evidence, 'studio-map.json'))
  record('Studio listener', await startService('studio', [join(repo, 'scripts/flow/serve.mjs'), '--source', source, String(appPort), map],
    source, appPort, evidence, owned))
  const wrong = join(runRoot, 'wrong-source')
  await mkdir(wrong)
  await assert.rejects(exec(process.execPath, [join(repo, 'local-helper.mjs'), join(runRoot, 'wrong-state'), 'bind', String(appPort), wrong]),
    error => {
      assert.match(error.stderr, /This port is serving a different working copy/)
      record('wrong source refused by real bind', { path: wrong, port: appPort, exit: error.code, stderr: error.stderr })
      return true
    })
  const binding = JSON.parse((await helper('bind', String(appPort), source)).stdout)
  const status = JSON.parse((await helper('status')).stdout)
  assert.equal(status.connection, 'verified')
  assert.equal(status.source, source)
  const initial = await handoff()
  assert.equal(initial.operations.length, 0)
  const service = await startService('helper', [join(repo, 'local-helper.mjs'), state, 'serve'], repo, helperPort, evidence, owned)
  record('real helper ready', { ...service, binding, map, state, journal: status.journal, revision: status.revision })

  stage = 'load unpacked extension and pair through options'
  context = await launch(profile, extension)
  record('Chromium launched', await browserIdentity(context, profile))
  const { id, worker } = await pair(context, state)
  record('installed service worker paired', { id, worker: worker.url() })

  stage = 'open live Studio and select real app target'
  page = context.pages()[0] ?? await context.newPage()
  page.setDefaultTimeout(12_000)
  page.on('pageerror', error => errors.push(error.message))
  const response = await page.goto(studio)
  assert.equal(response.status(), 200)
  const frame = page.frameLocator('#app-preview')
  const create = frame.getByRole('button', { name: 'Create', exact: true })
  const other = frame.getByRole('button', { name: 'Import', exact: true })
  const style = locator => locator.evaluate(node => ({ radius: getComputedStyle(node).borderRadius, inline: node.style.borderRadius }))
  const task = frame.locator('tbody tr').first().locator('td').nth(1)
  const recordId = await task.textContent()
  assert.match(recordId, /^TASK-\d{4}$/)
  await create.waitFor()
  await attach(context, page, id)
  await page.locator('#app-preview[data-inspector-document]').waitFor()
  await create.click({ modifiers: ['Meta'], position: { x: 3, y: 15 } })
  await page.locator('#localhost-inspector-dock[data-inspector-open]').waitFor()
  const outline = frame.locator('#localhost-inspector-outlines #outline')
  await outline.waitFor({ state: 'visible' })
  const selected = await outline.boundingBox()
  const actual = await create.boundingBox()
  for (const dimension of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(selected[dimension] - actual[dimension]) < 2,
    JSON.stringify({ dimension, selected, actual }))
  const frameId = await page.locator('#app-preview').getAttribute('data-inspector-document')
  const attachment = await readAttachment(worker, page)
  assert.equal(attachment.documentId, frameId, 'The live frame must match Chrome attachment authority')
  assert.equal(attachment.origin, origin)
  const dimensions = await create.evaluate(() => ({ url: location.href, frame: [innerWidth, innerHeight],
    outer: [top.innerWidth, top.innerHeight], dpr: devicePixelRatio, visualScale: visualViewport.scale,
    theme: document.documentElement.className, zoom: top.document.querySelector('#zoom').textContent,
    dockWidth: top.document.querySelector('#localhost-inspector-dock').getBoundingClientRect().width }))
  assert.equal(new URL(dimensions.url).pathname, route)
  assert.ok(dimensions.dockWidth > 0)
  const before = await style(create)
  const protectedBefore = await style(other)
  assert.notEqual(before.radius, '19px')
  record('live Studio selection verified after dock', { frameId, attachment, dimensions, recordId, before, protectedBefore })
  await screenshot('01-selected')

  stage = 'ordinary radius edit saved through real helper'
  await clickPanel(worker, page, attachment.tabId, '#control-border-radius')
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('19')
  await page.keyboard.press('Enter')
  await until(async () => (await style(create)).radius === '19px', '19px did not render on the selected button')
  const saved = await until(async () => {
    const current = await handoff()
    return current.operations.length === 1 && current
  }, 'The real helper did not save one operation')
  const [operation] = saved.operations
  assert.deepEqual(operation.changes.map(({ route, property, requested, before }) => ({ route, property, requested, before })),
    [{ route, property: 'border-radius', requested: '19px', before: before.radius }])
  assert.deepEqual(await style(other), protectedBefore)
  assert.equal(await task.textContent(), recordId)
  const edited = await style(create)
  await json('handoff-after-edit', saved)
  await copyFile(status.journal, join(evidence, 'journal-after-edit.json'))
  record('saved edit verified in frame and journal', { operationId: operation.id, journalRevision: saved.revision, edited })
  await screenshot('02-saved-edit')

  stage = 'ordinary Undo and app interaction'
  await clickPanel(worker, page, attachment.tabId, '#edits-tab')
  await clickPanel(worker, page, attachment.tabId, 'button[aria-label="Undo last preview"]')
  await until(async () => (await style(create)).radius === before.radius, 'Undo did not restore the button radius')
  const undone = await until(async () => {
    const current = await handoff()
    return current.operations.length === 0 && current
  }, 'Undo did not retire the saved edit')
  assert.deepEqual(await style(create), before)
  assert.deepEqual(await style(other), protectedBefore)
  assert.equal(await task.textContent(), recordId)
  assert.equal(await page.locator('#app-preview').getAttribute('data-inspector-document'), frameId)
  await json('handoff-after-undo', undone)
  await copyFile(status.journal, join(evidence, 'journal-after-undo.json'))
  await clickPanel(worker, page, attachment.tabId, '#design-tab')
  await screenshot('03-undone')
  await create.click()
  const drawer = frame.getByRole('dialog', { name: /Create Task/i })
  await drawer.waitFor()
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  assert.equal(await git('status', '--porcelain=v1', '--untracked-files=all'), dirty)
  record('O0 observable workflow complete', { undoRevision: undone.revision, restored: await style(create),
    appInteraction: 'Create Task opened and Escape closed it', pageErrors: errors, sourceStatusAfter: dirty })
} catch (error) {
  record('observer failed', { stage, error: error.stack, pageErrors: errors })
  if (page) await screenshot('failure').catch(() => {})
  throw error
} finally {
  const results = await Promise.allSettled([context?.close(), ...[...owned].reverse().map(closeService)])
  const listenersRemaining = Object.fromEntries(await Promise.all(ports.map(async port => [port, await listeners(port)])))
  const browserRemaining = await profileProcesses(profile)
  record('cleanup', { processes: results, listenersRemaining, browserRemaining })
  await json('timeline', timeline)
  assert.ok(results.every(result => result.status === 'fulfilled'), 'An owned process failed to stop')
  assert.ok(Object.values(listenersRemaining).every(pids => pids.length === 0), 'An owned listener remains')
  assert.deepEqual(browserRemaining, [], 'An owned Chromium process remains')
  await rm(runRoot, { recursive: true, force: true })
}
