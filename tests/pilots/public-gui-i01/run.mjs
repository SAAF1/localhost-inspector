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
let context, page, stage, observedViewport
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
  const child = spawn(process.execPath, [script('scripts/preview-session.mjs'), 'start', proposal, canvas, helper, app1, appRoute],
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
  for (const port of [app0, app1, helperPort]) assert.deepEqual(await listeners(port), [], 'Listener survived restart: ' + port)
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
const proposalRecord = async () => JSON.parse(await readFile(join(proposal, 'proposal.json'), 'utf8'))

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
const titleRequest = 'Explore two alternatives for only the Tasks page title. A: blue rgb(30, 64, 175) and 20px. B: plum rgb(107, 33, 168) and 32px. Keep the wording, original design, summary, table, and ordinary app interactions.'

async function review(stageName, expectedImport, disjointUpdate) {
  await panel().getByRole('button', { name: 'Prepare ordinary app review' }).click()
  const open = panel().getByRole('link', { name: 'Open ordinary app' })
  await open.waitFor({ timeout: 180_000 })
  const opening = context.waitForEvent('page')
  await open.click()
  const ordinary = await opening
  if (observedViewport) await ordinary.setViewportSize({ width: observedViewport[0], height: observedViewport[1] })
  const heading = ordinary.getByRole('heading', { name: 'Tasks', exact: true })
  await heading.waitFor()
  assert.deepEqual(visual(await readStyle(heading)), keepDesign)
  assert.equal(await ordinary.locator('[data-gui-variation], #localhost-inspector').count(), 0)
  await ordinary.getByRole('button', { name: expectedImport, exact: true }).waitFor()
  await ordinary.getByText("Here's a list of your tasks for this month!", { exact: true }).waitFor()
  await ordinary.getByRole('button', { name: 'Create', exact: true }).click()
  await ordinary.getByText('Create Task', { exact: true }).waitFor()
  await ordinary.keyboard.press('Escape')
  await screenshot(stageName, ordinary)
  await ordinary.close()
  await disjointUpdate?.()
  await panel().getByRole('textbox', { name: 'Chosen design you observed' }).fill('Tasks title rendered plum rgb(107, 33, 168) at 32px on the ordinary Tasks page.')
  await panel().getByRole('textbox', { name: 'Unchanged use and ordinary behavior you checked' }).fill(
    'The task summary and table were present; Create opened the Create Task drawer and Escape closed it. The expected button read ' + expectedImport + '.')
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
  const recordId = await nativeRecord(original).textContent()
  assert.match(recordId, /^TASK-\d{4}$/)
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
  stage = 'leave and return to the saved proposal route'
  await app().getByRole('link', { name: 'Users', exact: true }).click()
  await app().getByRole('heading', { name: 'User List', exact: true }).waitFor()
  await app().getByRole('link', { name: 'Tasks', exact: true }).click()
  await title().waitFor()
  await output().filter({ hasText: 'Showing ' + choiceB.name + '.' }).waitFor()
  stage = 'cold restart all owned processes and reopen the same set'
  await stopRuntime()
  await record('verified browser helper and app processes all stopped', { ports: [app0, app1, helperPort] })
  await startRuntime()
  await openCandidateAfterRestart()
  const afterRestart = (await proposalRecord()).alternatives
  assert.deepEqual([afterRestart.setId, afterRestart.choices, afterRestart.generationRequest.requestId],
    [initial.setId, initial.choices, initial.generationRequest.requestId])
  assert.equal(await nativeRecord().textContent(), recordId)
  assert.deepEqual(visual(await readStyle(title())), keepDesign)
  await switchTo(choiceA)
  await switchTo(choiceB)
  await screenshot('cold-B')
  stage = 'Keep through a separate external worker'
  await panel().getByRole('button', { name: 'Keep this', exact: true }).click()
  await sendRequest('keep')
  await output().filter({ hasText: /Review the cleaned candidate/ }).waitFor()
  stage = 'ordinary candidate review and disjoint original change'
  await review('ordinary-candidate', 'Import', async () => {
    const path = join(source, 'src/features/tasks/components/tasks-primary-buttons.tsx')
    const before = await readFile(path, 'utf8')
    const after = before.replace('>Import<', '>Import CSV<').replace(/>\n\s*Import\n/, '>\n          Import CSV\n')
    assert.notEqual(after, before, 'Expected ordinary Import button source')
    await writeFile(path, after)
  })
  await output().filter({ hasText: /applied to the original source/ }).waitFor({ timeout: 60_000 })
  const applied = await proposalRecord()
  assert.equal(applied.alternatives.setId, initial.setId)
  assert.equal(applied.status, 'awaiting-original-verification')
  assert.equal(applied.verification, undefined)
  await json('source-applied', { status: applied.status, setId: applied.alternatives.setId, choiceId: applied.alternatives.choiceId,
    candidate: applied.application.candidate, originalResult: applied.application.after })
  stage = 'ordinary original result review and final acceptance'
  await review('ordinary-original', 'Import CSV')
  await output().filter({ hasText: /verified in the original application and accepted/ }).waitFor({ timeout: 60_000 })
  const accepted = await proposalRecord()
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.alternatives.setId, initial.setId)
  assert.equal(accepted.verification.basis.stage, 'original')
  assert.equal(accepted.verification.basis.selection.choiceId, choiceB.id)
  assert.equal((await handoff()).operations.find(operation => operation.id === q.id)?.id, q.id)
  await json('accepted', { status: accepted.status, verification: accepted.verification, originalQ: q.id })
  await record('public T2 core complete', { setId: initial.setId, choiceId: choiceB.id, q: q.id, recordId })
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
  const localOrigins = new Set([origin, 'http://127.0.0.1:' + app1])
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
