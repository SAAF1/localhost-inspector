import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { launch, pair, attach, clickPanel, readAttachment } from './browser.mjs'
import { closeService, exec, listeners, profileProcesses, sha, startService, until } from './host.mjs'
import { requireSourceBasis } from '../../../source-basis.mjs'
import { candidateFiles, git, snapshot } from '../../../scripts/proposal-source.mjs'
import { activeProposal, savedSession } from '../../../scripts/flow/proposal-refresh-session.mjs'

const [sourceArgument, runArgument, evidenceArgument] = process.argv.slice(2)
const source = resolve(sourceArgument)
const run = resolve(runArgument)
const evidence = resolve(evidenceArgument)
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const app0 = '5261', app1 = '5262', helperPort = '5188'
const origin = 'http://127.0.0.1:' + app0
const profile = join(run, 'chrome')
const helper = join(run, 'helper')
const canvas = join(run, 'canvas')
const proposal = join(run, 'proposal')
const seed = join(run, 'map')
const script = name => join(repo, name)
const cli = (name, ...args) => exec(process.execPath, [script(name), ...args])
const helperCli = (...args) => cli('local-helper.mjs', helper, ...args)
const handoff = async () => JSON.parse((await helperCli('handoff', app0)).stdout)
const owned = []
const ownedPorts = new Set([app0, app1, helperPort])
let context, page, stage, observedViewport
let nativeRoute, recordId
let epoch = 0
const json = (name, value) => writeFile(join(evidence, name + '.json'), JSON.stringify(value, null, 2) + '\n')
const screenshot = async (name, tab = page) => tab?.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
const pause = process.env.PUBLIC_GUI_RESPONSE_REF
const remote = 'https://github.com/' + process.env.GITHUB_REPOSITORY + '.git'
const extension = join(repo, 'dist/extension')
const appRoute = '/tasks'
const record = async (message, fields = {}) => {
  const row = JSON.stringify({ time: new Date().toISOString(), message, ...fields })
  console.log(row)
  await appendFile(join(evidence, 'timeline.ndjson'), row + '\n')
}
const sourceServer = (label, map) => startService(label, [script('scripts/flow/serve.mjs'), '--source', source, app0, map],
  source, app0, evidence, owned)

function watchLoads(tab, label) {
  let consoleCount = 0
  tab.on('console', message => {
    if (['warning', 'error'].includes(message.type()) && consoleCount++ < 30) {
      void record('browser console', { label, type: message.type(), message: message.text().slice(0, 900) })
    }
  })
  tab.on('pageerror', error => { void record('page error', { label, message: error.message }) })
  tab.on('response', async response => {
    if (!response.url().endsWith('/workspace-inspector') || response.request().method() !== 'POST') return
    try {
      if (response.request().postDataJSON()?.type !== 'load') return
      const body = await response.json()
      await record('real workspace journal load', { label, status: response.status(), ok: body.ok,
        revision: body.value?.revision, savedRoute: body.value?.route, error: body.error })
    } catch (error) {
      await record('could not read workspace journal load', { label, message: error.message })
    }
  })
}

async function startRuntime() {
  epoch++
  await startService('helper-' + epoch, [script('local-helper.mjs'), helper, 'serve'], repo.slice(0, -1), helperPort, evidence, owned)
  process.env.INSPECTOR_CANVAS_HELPER_STATE = helper
  await sourceServer('original-' + epoch, canvas)
}

async function startProposal() {
  const file = join(evidence, 'proposal-' + epoch + '.log')
  const output = createWriteStream(file)
  const initialRoute = epoch === 1 ? [nativeRoute || appRoute] : []
  const child = spawn(process.execPath, [script('scripts/preview-session.mjs'), 'start', proposal, canvas, helper, app1, ...initialRoute],
    { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.pipe(output, { end: false })
  child.stderr.pipe(output, { end: false })
  const exited = new Promise(resolveExit => child.once('close', code => output.end(() => resolveExit(code))))
  owned.push({ child, label: 'proposal', port: app1, exited })
  await record('started proposal launcher', { port: app1, pid: child.pid, stop: 'kill -TERM -- -' + child.pid })
  return until(async () => {
    assert.equal(child.exitCode, null, 'Proposal launcher exited. See ' + file)
    const lines = (await readFile(file, 'utf8').catch(() => '')).trim().split('\n')
    return lines.filter(line => line.startsWith('{"workspace":')).map(line => JSON.parse(line))[0]
  }, 'Proposal workspace was unavailable', 30_000)
}

async function stopRuntime() {
  if (context) { await context.close(); context = null }
  while (owned.length) await closeService(owned.pop())
  for (const port of ownedPorts) assert.deepEqual(await listeners(port), [], 'Listener survived restart: ' + port)
  assert.deepEqual(await profileProcesses(profile), [], 'Browser profile process survived restart')
}

async function launchBrowser() {
  context = await launch(profile, extension)
  const paired = await pair(context, helper)
  await record('installed browser paired', { epoch, extensionId: paired.id })
  return paired
}

async function openCandidate(workspace) {
  const original = await context.newPage()
  watchLoads(original, 'original-entry')
  await original.goto(workspace)
  const opening = context.waitForEvent('page')
  await original.getByRole('button', { name: 'Open source proposal', exact: true }).click()
  page = await opening
  watchLoads(page, 'candidate-entry')
  const heading = page.frameLocator('#app-preview').getByRole('heading', { name: 'Tasks', exact: true })
  await heading.waitFor({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Back to localhost', exact: true }).click()
  await page.locator('#app-preview[data-inspector-document=canvas]').waitFor({ timeout: 12_000 })
  return original
}

const app = tab => (tab ?? page).frameLocator('#app-preview')
const title = tab => app(tab).locator('h2').filter({ hasText: /^Tasks$/ })
const panel = () => page.getByRole('region', { name: 'Source alternatives' })
const alternativesToggle = () => page.getByRole('button', { name: 'Alternatives', exact: true })
const output = () => panel().getByRole('status')
const proposalRecord = async () => activeProposal(proposal).proposal
const firstProposalRecord = async () => JSON.parse(await readFile(join(proposal, 'proposal.json'), 'utf8'))
const positionOfApp = async () => title().evaluate(() => ({ nativeRoute: location.pathname + location.search + location.hash,
  inspectorGeneration: window.localhostInspectorGeneration?.(), origin: location.origin,
}))

async function readStyle(locator) {
  return locator.evaluate(node => {
    const style = getComputedStyle(node)
    return { color: style.color, size: style.fontSize, radius: style.borderRadius, text: node.textContent,
      set: node.getAttribute('data-gui-variation'), choice: node.getAttribute('data-gui-variant'),
      viewport: [innerWidth, innerHeight], route: location.pathname + location.search + location.hash }
  })
}

async function switchTo(choice) {
  await panel().getByRole('combobox', { name: 'Show an alternative' }).selectOption(choice.id)
  await output().filter({ hasText: 'Showing ' + choice.name + '.' }).waitFor()
  const shown = await readStyle(title())
  const markers = await app().locator('[data-gui-variation]').evaluateAll(nodes => nodes.map(node => [
    node.getAttribute('data-gui-variation'), node.getAttribute('data-gui-variant'),
  ]))
  assert.ok(markers.length && markers.every(pair => pair[1] === choice.id))
  return { shown, markers }
}

async function sendRequest(kind) {
  const raw = await panel().getByRole('textbox', { name: 'Source agent request' }).inputValue()
  const request = JSON.parse(raw)
  assert.equal(request.kind, kind)
  const basis = requireSourceBasis(request.candidateBasis)
  const persisted = await proposalRecord()
  const files = candidateFiles(persisted.appRoot, persisted.sourceRoot)
  const tree = snapshot(persisted.appRoot, persisted.appRoot, persisted.basis, files)
  const patch = git(persisted.appRoot, ['diff', '--binary', 'HEAD', tree])
  requireSourceBasis(basis)
  await writeFile(join(evidence, kind + '-base.diff'), patch)
  await json(kind + '-mapping', { candidateBasis: request.candidateBasis, candidateTree: tree, basisCommit: persisted.basis,
    subjectTree: 'a70bc12a7d8469f527f38a9dcf1628fc74f54c41', fileCount: files.length, fullContentSha256: sha(raw) })
  await writeFile(join(evidence, kind + '-request.json'), raw)
  await writeFile(join(evidence, kind + '.ready'), request.requestId)
  await record('awaiting genuine source-worker response', { kind, requestId: request.requestId, requestHash: request.requestHash,
    sourceBasis: basis.digest, tree })
  const exchange = join(run, 'exchange')
  await mkdir(exchange, { recursive: true })
  await exec('git', ['init', '--bare', '--quiet', exchange])
  const deadline = Date.now() + 13 * 60_000
  while (Date.now() < deadline) {
    try {
      await exec('git', ['-C', exchange, 'fetch', '--quiet', '--no-tags', '--depth=1', remote, pause], { timeout: 15_000 })
      const { stdout } = await exec('git', ['-C', exchange, 'show', 'FETCH_HEAD:responses/' + request.requestId + '.json'])
      const result = JSON.parse(stdout)
      assert.equal(result.requestId, request.requestId)
      assert.equal(result.requestHash, request.requestHash)
      const file = join(evidence, kind + '-result.json')
      await writeFile(file, stdout)
      await panel().getByLabel('Import the source agent’s JSON result').setInputFiles(file)
      await record('imported exact external source response through normal Studio UI', { kind, responseSha256: sha(stdout) })
      return result
    } catch (error) {
      if (error.code !== 128) throw error
    }
    await delay(5000)
  }
  throw Error('No matching external ' + kind + ' response was delivered in 13 minutes.')
}

const visual = row => ({ color: row.color, size: row.size })
const beforeDesign = { color: 'rgb(30, 64, 175)', size: '20px' }
const keepDesign = { color: 'rgb(107, 33, 168)', size: '32px' }
const summary = tab => app(tab).getByText("Here's a list of your tasks for this month!", { exact: true })
const radiusQ = tab => app(tab).locator('div.overflow-hidden.rounded-md.border').filter({ has: app(tab).locator('table') })
const nativeRecord = tab => app(tab).locator('tbody tr').first().locator('td').nth(1)
const nativeFilter = tab => app(tab).getByPlaceholder('Filter by title or ID...', { exact: true })
const importButtonFile = 'src/features/tasks/components/tasks-primary-buttons.tsx'
const titleRequest = 'Explore two alternatives for only the Tasks page title. A: blue rgb(30, 64, 175) and 20px. B: plum rgb(107, 33, 168) and 32px. Keep the wording, original design, summary, table, and ordinary app interactions.'

async function review(stageName, expectedImport, expectedCreate, disjointUpdate) {
  await panel().getByRole('button', { name: 'Prepare ordinary app review' }).click()
  const open = panel().getByRole('link', { name: 'Open ordinary app' })
  await open.waitFor({ timeout: 180_000 })
  const opening = context.waitForEvent('page')
  await open.click()
  const ordinary = await opening
  if (observedViewport) await ordinary.setViewportSize({ width: observedViewport[0], height: observedViewport[1] })
  const heading = ordinary.getByRole('heading', { name: 'Tasks', exact: true })
  await heading.waitFor()
  const measured = await readStyle(heading)
  assert.deepEqual(visual(measured), keepDesign)
  assert.deepEqual(measured.viewport, observedViewport)
  assert.equal(await ordinary.locator('[data-gui-variation], #localhost-inspector').count(), 0)
  await ordinary.getByRole('button', { name: expectedImport, exact: true }).waitFor()
  assert.equal(await ordinary.getByPlaceholder('Filter by title or ID...', { exact: true }).inputValue(), recordId)
  assert.equal(await ordinary.locator('tbody tr').count(), 1)
  assert.equal(await ordinary.locator('tbody tr').first().locator('td').nth(1).textContent(), recordId)
  await ordinary.getByText("Here's a list of your tasks for this month!", { exact: true }).waitFor()
  await ordinary.getByRole('button', { name: expectedCreate, exact: true }).click()
  const drawer = ordinary.getByRole('dialog', { name: 'Create Task', exact: true })
  await drawer.waitFor()
  await ordinary.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  await record('ordinary reviewed app and matched viewport', {
    stageName, viewport: measured.viewport, route: measured.route, recordId, expectedImport, expectedCreate, title: visual(measured),
  })
  await screenshot(stageName, ordinary)
  await ordinary.close()
  await disjointUpdate?.()
  await panel().getByRole('textbox', { name: 'Chosen design you observed' }).fill('Tasks title rendered plum rgb(107, 33, 168) at 32px on the ordinary Tasks page.')
  await panel().getByRole('textbox', { name: 'Unchanged use and ordinary behavior you checked' }).fill(
    'The saved task ' + recordId + ' was the only filtered row; the summary and ' + expectedImport + ' button were present. ' + expectedCreate + ' opened the native drawer and Escape closed it.')
  await panel().getByRole('button', { name: 'Confirm review' }).click()
}

try {
  assert.ok(/^refs\/heads\/experiment\//.test(pause ?? ''))
  await mkdir(evidence, { recursive: true })
  await mkdir(seed, { recursive: true })
  delete process.env.INSPECTOR_CANVAS_HELPER_STATE
  await writeFile(join(seed, 'map.json'), JSON.stringify({ origin, viewport: { width: 1440, height: 900 }, connections: [],
    frames: ['Tasks', 'Users'].map(label => ({ id: label.toLowerCase(), route: '/' + label.toLowerCase(),
      heading: label, label, steps: [], checkpoint: [] })) }))
  stage = 'bind original and initialize durable canvas'
  await sourceServer('seed-original', seed)
  await helperCli('bind', app0, source)
  await closeService(owned.pop())
  await cli('scripts/flow/canvas.mjs', 'init', canvas, seed)
  await startRuntime()
  stage = 'create disjoint pending Q through installed original Studio'
  const paired = await launchBrowser()
  const original = await context.newPage()
  page = original
  watchLoads(original, 'original-Q')
  await original.goto(origin + '/__inspector-flow/?page=/tasks')
  await nativeRecord(original).waitFor({ timeout: 30_000 })
  recordId = await nativeRecord(original).textContent()
  assert.match(recordId, /^TASK-\d{4}$/)
  await nativeFilter(original).fill(recordId)
  nativeRoute = await until(async () => nativeFilter(original).evaluate((input, value) =>
    input.value === value && new URL(location.href).searchParams.get('filter') === value
      ? location.pathname + location.search + location.hash : null, recordId), 'Native task filter did not enter app route')
  await checkNativeRecord(original)
  await record('saved native filter through ordinary app control', { nativeRoute, recordId })
  await attach(context, original, paired.id)
  await original.locator('#app-preview[data-inspector-document=canvas]').waitFor()
  const attachment = await readAttachment(paired.worker, original)
  await record('durable canvas took the installed handoff', { origin, tabId: attachment.tabId, frame: 'canvas' })
  await radiusQ(original).click({ modifiers: ['Meta'], position: { x: 0.5, y: 40 } })
  const qOwnerSelected = () => radiusQ(original).evaluate(node => window.localhostInspectorSelection?.()?.node === node)
  for (let level = 0; level < 7 && !(await qOwnerSelected()); level++) {
    await clickPanel(paired.worker, original, attachment.tabId, 'button[aria-label="Select parent element"]')
  }
  assert.ok(await qOwnerSelected(), 'Select parent did not reach the table wrapper')
  await clickPanel(paired.worker, original, attachment.tabId, '#control-border-radius')
  await original.keyboard.press('Control+a')
  await original.keyboard.insertText('19')
  await original.keyboard.press('Enter')
  const q = await until(async () => (await handoff()).operations.find(operation => operation.sourceOwner?.file), 'No qualified Onlook Q was saved')
  await until(async () => (await readStyle(radiusQ(original))).radius === '19px', 'Q did not render 19px')
  await json('q', q)
  stage = 'launch real proposal and request two designs'
  const launchInfo = await startProposal()
  await openCandidate(launchInfo.workspace)
  await title().click({ modifiers: ['Meta'] })
  await page.getByRole('button', { name: 'Alternatives', exact: true }).click()
  await panel().getByText('Selected Tasks', { exact: true }).waitFor({ timeout: 12_000 })
  await record('selected real candidate Tasks title in focused app', await readStyle(title()))
  const ordinaryTitle = await readStyle(title())
  observedViewport = ordinaryTitle.viewport
  const protectedSummary = await readStyle(summary())
  await panel().getByRole('textbox', { name: 'What two designs would you like to explore?' }).fill(titleRequest)
  await panel().getByRole('button', { name: 'Create source request', exact: true }).click()
  const response = await sendRequest('generate')
  const [choiceA, choiceB] = response.choices
  await output().filter({ hasText: 'Showing Original.' }).waitFor()
  assert.deepEqual(visual(await readStyle(title())), visual(ordinaryTitle))
  stage = 'observe warm A/B switching and unsaved app value'
  await alternativesToggle().click()
  await app().getByRole('button', { name: 'Create', exact: true }).click()
  const draft = app().getByRole('textbox', { name: 'Title', exact: true })
  await draft.fill('Unsubmitted public regression value')
  await alternativesToggle().click()
  for (const [choice, expected] of [[choiceA, beforeDesign], [choiceB, keepDesign], [choiceA, beforeDesign], [choiceB, keepDesign]]) {
    const shown = await switchTo(choice)
    assert.deepEqual(visual(shown.shown), expected)
    assert.equal(await draft.inputValue(), 'Unsubmitted public regression value')
    assert.deepEqual(visual(await readStyle(summary())), visual(protectedSummary))
    await record('warm switch with draft held', { option: choice, ...shown })
  }
  await screenshot('warm-B')
  await draft.press('Escape')
  assert.equal(await nativeRecord().textContent(), recordId)
  const initial = (await proposalRecord()).alternatives
  stage = 'real disjoint developer commit and normal physical proposal refresh'
  const refreshed = await refreshInstalledProposal(initial, choiceA, choiceB, q)
  stage = 'cold restart all owned processes and reopen the refreshed set'
  await stopRuntime()
  await record('verified browser helper and app processes all stopped', { ports: [...ownedPorts] })
  await startRuntime()
  await openCandidateAfterRestart()
  const afterRestart = await proposalRecord()
  assert.equal(afterRestart.appRoot, refreshed.appRoot)
  assert.deepEqual([afterRestart.alternatives.setId, afterRestart.alternatives.choices, afterRestart.alternatives.generationRequest.requestId],
    [initial.setId, initial.choices, initial.generationRequest.requestId])
  await checkNativeRecord()
  await app().getByRole('button', { name: 'Import CSV', exact: true }).waitFor()
  assert.deepEqual(visual(await readStyle(title())), keepDesign)
  await switchTo(choiceA)
  await switchTo(choiceB)
  observedViewport = (await readStyle(title())).viewport
  await screenshot('cold-B')
  stage = 'Keep through a separate external worker'
  await panel().getByRole('button', { name: 'Keep this', exact: true }).click()
  await sendRequest('keep')
  await output().filter({ hasText: /Review the cleaned candidate/ }).waitFor()
  stage = 'ordinary candidate review and disjoint original change'
  const indexBeforeMerge = git(source, ['write-tree']).toString().trim()
  await review('ordinary-candidate', 'Import CSV', 'Create', async () => {
    await replaceDisjointLabel('<span>Create</span>', '<span>New Task</span>')
  })
  await output().filter({ hasText: /applied to the original source/ }).waitFor({ timeout: 60_000 })
  const applied = await proposalRecord()
  assert.equal(applied.alternatives.setId, initial.setId)
  assert.equal(applied.status, 'awaiting-original-verification')
  assert.equal(applied.verification, undefined)
  await json('source-applied', { status: applied.status, setId: applied.alternatives.setId, choiceId: applied.alternatives.choiceId,
    candidate: applied.application.candidate, originalResult: applied.application.after })
  stage = 'ordinary original result review and final acceptance'
  await review('ordinary-original', 'Import CSV', 'New Task')
  await output().filter({ hasText: /verified in the original application and accepted/ }).waitFor({ timeout: 60_000 })
  const accepted = await proposalRecord()
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.alternatives.setId, initial.setId)
  assert.equal(accepted.verification.basis.stage, 'original')
  assert.equal(accepted.verification.basis.selection.choiceId, choiceB.id)
  assert.equal((await handoff()).operations.find(operation => operation.id === q.id)?.id, q.id)
  assert.equal(git(source, ['write-tree']).toString().trim(), indexBeforeMerge)
  await json('accepted', { status: accepted.status, verification: accepted.verification, originalQ: q.id,
    preservedIndexTree: indexBeforeMerge })
  stage = 'cold reopen the original, select retained Q through its pending row, and Undo'
  await reopenOriginalAndUndo(q)
  await record('public T2 maintenance complete', { setId: initial.setId, choiceId: choiceB.id, q: q.id, recordId })
} catch (error) {
  await record('first failure', { stage, error: error.stack ?? String(error) })
  await screenshot('first-failure').catch(() => {})
  await preserveBrowserState().catch(async failure => record('browser state capture failed', { error: failure.message }))
  process.exitCode = 1
} finally {
  await stopRuntime()
  if (process.exitCode) {
    await preserveRuntime().catch(async failure => record('failure checkpoint archive failed', { error: failure.message }))
  }
  await writeFile(join(evidence, 'ended'), String(process.exitCode ?? 0))
}

async function openCandidateAfterRestart() {
  await launchBrowser()
  const resumed = await startProposal()
  await openCandidate(resumed.workspace)
  await page.getByRole('button', { name: 'Alternatives', exact: true }).click()
  await output().filter({ hasText: /^Showing / }).waitFor()
}

async function preserveBrowserState() {
  if (!context) return
  const state = await context.storageState({ indexedDB: true })
  const localOrigins = new Set([...ownedPorts].filter(port => port !== helperPort).map(port => 'http://127.0.0.1:' + port))
  // The app is a public fixture. Preserve only app storage. Cookies, sign-in
  // and extension settings (including the helper pairing key) are omitted.
  await json('browser-app-storage', { cookies: [], origins: state.origins.filter(item => localOrigins.has(item.origin)) })
}

async function preserveRuntime() {
  assert.equal(dirname(run), dirname(source))
  const archive = join(evidence, 'public-recovery-checkpoint.tgz')
  await exec('tar', ['-czf', archive, '--exclude=node_modules', '--exclude=vite-cache',
    '--exclude=' + basename(run) + '/chrome', '--exclude=' + basename(run) + '/exchange',
    '--exclude=' + basename(run) + '/helper/pairing-key',
    '-C', dirname(run), basename(source), basename(run)])
  const entries = (await exec('tar', ['-tzf', archive], { maxBuffer: 16 * 1024 * 1024 })).stdout.split('\n')
  if (entries.some(path => /(^|\/)(pairing-key|Local Extension Settings|Cookies|Login Data)$/.test(path))) {
    await rm(archive, { force: true })
    throw Error('Removed an archive that included excluded browser or helper files.')
  }
  await record('preserved public source, proposal checkpoints and journals after listener shutdown', {
    archive, source, proposal, helper, entries: entries.length - 1,
  })
}

async function checkNativeRecord(tab) {
  await until(async () => await app(tab).locator('tbody tr').count() === 1 &&
    await nativeRecord(tab).textContent() === recordId, 'The native task filter did not preserve its original record')
  assert.equal(await nativeFilter(tab).inputValue(), recordId)
  assert.equal(await nativeFilter(tab).evaluate(() => location.pathname + location.search + location.hash), nativeRoute)
}

async function replaceDisjointLabel(before, after) {
  const path = join(source, importButtonFile)
  const prior = await readFile(path, 'utf8')
  assert.equal(prior.split(before).length, 2, 'Expected a single protected app button label')
  await writeFile(path, prior.replace(before, after))
}

async function refreshInstalledProposal(initial, choiceA, choiceB, q) {
  const beforeApp = await positionOfApp()
  const beforeProposal = await proposalRecord()
  const developerBefore = git(source, ['rev-parse', 'HEAD']).toString().trim()
  await replaceDisjointLabel('<span>Import</span>', '<span>Import CSV</span>')
  git(source, ['add', '--', importButtonFile])
  git(source, ['-c', 'user.name=Public developer', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'Label the task CSV import'])
  const developerAfter = git(source, ['rev-parse', 'HEAD']).toString().trim()
  assert.notEqual(developerAfter, developerBefore)
  assert.equal((await handoff()).operations.find(operation => operation.id === q.id)?.id, q.id)
  await page.addInitScript(() => {
    if (window.parent !== window || location.pathname !== '/__inspector-flow/') return
    window.publicGuiRefreshTrace = []
    const observe = new MutationObserver(() => {
      const panel = document.querySelector('.gui-panel')
      const note = panel?.querySelector('[data-gui="status"]')?.value
      const switcher = panel?.querySelector('[data-gui="switch"]')
      const usableKeep = Boolean(switcher && !switcher.hidden && !switcher.querySelector('[data-gui="keep"]').disabled)
      const marker = document.querySelector('#app-preview')?.contentDocument?.querySelector('[data-gui-variant]')
      const sample = { note, usableKeep, variant: marker?.getAttribute('data-gui-variant') ?? null }
      const rows = window.publicGuiRefreshTrace
      if (rows.length < 75 && JSON.stringify(rows.at(-1)) !== JSON.stringify(sample)) rows.push(sample)
    })
    observe.observe(document, { subtree: true, childList: true, attributes: true })
  })
  await Promise.all([
    page.waitForURL(url => url.origin !== beforeApp.origin, { timeout: 60_000 }),
    page.getByRole('button', { name: 'Refresh proposal', exact: true }).click(),
  ])
  const requestedPort = new URL(page.url()).port
  ownedPorts.add(requestedPort)
  await title().waitFor()
  await page.locator('#app-preview[data-inspector-document=canvas]').waitFor()
  await app().getByRole('button', { name: 'Import CSV', exact: true }).waitFor()
  await checkNativeRecord()
  await alternativesToggle().click()
  await output().filter({ hasText: 'Showing ' + choiceB.name + '.' }).waitFor()
  assert.deepEqual(visual(await readStyle(title())), keepDesign)
  const afterApp = await positionOfApp()
  assert.notEqual(afterApp.origin, beforeApp.origin)
  assert.ok(beforeApp.inspectorGeneration && afterApp.inspectorGeneration)
  assert.notEqual(afterApp.inspectorGeneration, beforeApp.inspectorGeneration)
  assert.equal(afterApp.nativeRoute, beforeApp.nativeRoute)
  const after = activeProposal(proposal)
  const predecessor = await firstProposalRecord()
  assert.equal(predecessor.status, 'superseded')
  assert.equal(predecessor.successor.proposalDir, after.directory)
  assert.equal(after.proposal.refreshedFrom.proposalDir, proposal)
  assert.notEqual(after.proposal.appRoot, beforeProposal.appRoot)
  assert.equal(savedSession(after.directory).port, requestedPort)
  assert.equal(savedSession(after.directory).context.choice, undefined)
  const cleanWorkspace = new URL(page.url())
  const workspaceParams = new URLSearchParams(cleanWorkspace.hash.slice(1))
  assert.equal(workspaceParams.has('refresh-alternatives') || workspaceParams.has('refresh-choice'), false)
  const transferredChoice = await page.evaluate(set => localStorage.getItem('gui:variation:' + set), initial.setId)
  assert.equal(transferredChoice, choiceB.id)
  assert.deepEqual([after.proposal.alternatives.setId, after.proposal.alternatives.choices, after.proposal.alternatives.generationRequest.requestId],
    [initial.setId, initial.choices, initial.generationRequest.requestId])
  assert.notEqual(after.proposal.alternatives.sourceDigest, initial.sourceDigest)
  const firstAcknowledgements = await page.evaluate(() => window.publicGuiRefreshTrace)
  await json('refresh-lineage', { developerBefore, developerAfter, old: beforeApp, next: afterApp,
    predecessor: predecessor.successor, successor: after.proposal.refreshedFrom, browserChoice: transferredChoice,
    sharedSessionChoice: savedSession(after.directory).context.choice ?? null,
    setId: initial.setId, originalRequestId: initial.generationRequest.requestId, originalQ: q.id,
    sourceBefore: initial.sourceDigest, sourceAfter: after.proposal.alternatives.sourceDigest, firstAcknowledgements })
  assert.ok(firstAcknowledgements.some(row => row.usableKeep && row.variant === choiceB.id))
  assert.ok(firstAcknowledgements.every(row => !row.usableKeep || row.variant === choiceB.id))
  await until(async () => (await listeners(new URL(beforeApp.origin).port)).length === 0, 'Predecessor listener stayed writable')
  await switchTo({ id: 'original', name: 'Original' })
  assert.equal(await panel().getByRole('button', { name: 'Keep this', exact: true }).isDisabled(), true)
  assert.deepEqual(visual((await switchTo(choiceA)).shown), beforeDesign)
  assert.deepEqual(visual((await switchTo(choiceB)).shown), keepDesign)
  await screenshot('refreshed-B')
  await observeFreshProfile(cleanWorkspace.href)
  assert.deepEqual(visual(await readStyle(title())), keepDesign)
  await record('physical refresh retained same set and app state with a fresh acknowledgement', {
    setId: initial.setId, beforeOrigin: beforeApp.origin, afterOrigin: afterApp.origin, nativeRoute, recordId,
  })
  return after.proposal
}

async function observeFreshProfile(workspace) {
  const fresh = await context.browser().newContext({ viewport: { width: 1480, height: 1024 } })
  try {
    const tab = await fresh.newPage()
    watchLoads(tab, 'fresh-profile')
    await tab.goto(workspace)
    await checkNativeRecord(tab)
    await tab.getByRole('button', { name: 'Alternatives', exact: true }).click()
    const options = tab.getByRole('region', { name: 'Source alternatives' })
    await options.getByRole('status').filter({ hasText: 'Showing Original.' }).waitFor({ timeout: 12_000 })
    const markers = await app(tab).locator('[data-gui-variation]').evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('data-gui-variant')))
    assert.ok(markers.length && markers.every(id => id === 'original'))
    assert.equal(await options.getByRole('button', { name: 'Keep this', exact: true }).isDisabled(), true)
    await screenshot('fresh-profile-original', tab)
    await record('fresh browser context verified Original independently of requesting profile', { workspace, recordId })
  } finally {
    await fresh.close()
  }
}

async function reopenOriginalAndUndo(q) {
  await stopRuntime()
  await startRuntime()
  const paired = await launchBrowser()
  page = await context.newPage()
  watchLoads(page, 'original-after-acceptance')
  const url = new URL('/__inspector-flow/', origin)
  url.hash = new URLSearchParams({ context: '1', frame: 'tasks', page: nativeRoute })
  await page.goto(url.href)
  await page.locator('#app-preview[data-inspector-document=canvas]').waitFor()
  await checkNativeRecord()
  await app().getByRole('button', { name: 'New Task', exact: true }).waitFor()
  await app().getByRole('button', { name: 'Import CSV', exact: true }).waitFor()
  assert.deepEqual(visual(await readStyle(title())), keepDesign)
  assert.equal(await app().locator('[data-gui-variation]').count(), 0)
  await until(async () => (await readStyle(radiusQ())).radius === '19px', 'Saved Q did not render after final cold reopen')
  await attach(context, page, paired.id)
  const { tabId } = await readAttachment(paired.worker, page)
  await title().click({ modifiers: ['Meta'] })
  await clickPanel(paired.worker, page, tabId, '#edits-tab')
  const row = '.li-pending-open[data-edit-id="' + q.id + '"]'
  await clickPanel(paired.worker, page, tabId, row)
  await until(() => radiusQ().evaluate(node => window.localhostInspectorSelection?.()?.node === node),
    'The saved pending row did not select its mounted authored owner')
  const checkedRow = await until(() => paired.worker.evaluate(async ({ tabId, row }) => {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, args: [row], func: selector => {
      const host = document.querySelector('#localhost-inspector-dock #localhost-inspector')
      return Boolean(chrome.dom.openOrClosedShadowRoot(host).querySelector(selector)?.parentElement.hasAttribute('data-selected'))
    } })
    return result
  }, { tabId, row }), 'The achieved occurrence was not marked selected')
  await screenshot('original-cold-Q-selected')
  await clickPanel(paired.worker, page, tabId, 'button[aria-label="Undo last preview"]')
  await until(async () => (await readStyle(radiusQ())).radius === '8px' &&
    !(await handoff()).operations.some(operation => operation.id === q.id), 'Undo did not restore the original shared radius')
  assert.deepEqual(visual(await readStyle(title())), keepDesign)
  await checkNativeRecord()
  await screenshot('original-cold-Q-undone')
  await json('reopened-original-q', { q: q.id, nativeRoute, recordId, selectedConfirmed: checkedRow, beforeUndo: '19px', afterUndo: '8px',
    acceptedChoiceStillRendered: 'plum' })
}
