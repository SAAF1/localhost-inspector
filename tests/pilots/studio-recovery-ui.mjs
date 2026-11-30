import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, chmodSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const product = realpathSync(process.argv[2])
const dependencies = realpathSync(process.argv[3])
const output = resolve(process.argv[4])
mkdirSync(output, { recursive: true })
console.log('EVIDENCE ' + output)
const { chromium } = await import(pathToFileURL(join(product, 'node_modules/playwright/index.mjs')))
const browsers = new Set()
const source = await import(pathToFileURL(join(product, 'scripts/proposal.mjs')))
const { prepareOnlook, onlookSourceKey } = await import(pathToFileURL(join(product, 'integrations/onlook-v1/index.mjs')))
const { variantJournal } = await import(pathToFileURL(join(product, 'scripts/flow/variant-journal.mjs')))
const command = (cwd, bin, args) => execFileSync(bin, args, { cwd, encoding: 'utf8' }).trim()
const git = (cwd, ...args) => command(cwd, 'git', args)
const hash = data => createHash('sha256').update(data).digest('hex')
const ownerPath = 'src/Owner.jsx'
const peerPath = 'src/Peer.jsx'
const headingPath = 'src/heading.js'
const ownerText = radius => `export const design = 'radius-${radius}'\n// independent authored location\nexport const detail = 'caption-original'\n`
const peerText = (label = 'original') => `export const peer = 'peer-${label}'\n`
const headingText = label => `export const heading = 'heading-${label}'\n`
const json = value => JSON.stringify(value, null, 2) + '\n'
const signal = AbortSignal.timeout
const active = new Set()
const wait = ms => new Promise(resolveWait => setTimeout(resolveWait, ms))
const caseFilter = process.argv.slice(5)

function record(type, value) {
  appendFileSync(join(output, 'trace.jsonl'), JSON.stringify({ at: new Date().toISOString(), type, ...value }) + '\n')
}
const metadata = { commit: git(product, 'rev-parse', 'HEAD'), tree: git(product, 'rev-parse', 'HEAD^{tree}'),
  trackedStatusBefore: git(product, 'status', '--short', '--untracked-files=no'), scope: 'Normal Chrome UI recovery on durable built-in source Studio. Initial alternative response and choice-ack are deterministic public fixture protocol inputs. Actual ordinary build is seen before source applies.' }
assert.equal(metadata.tree, process.env.RECOVERY_PRODUCT_TREE ?? '99a78a378bf3ecaca22858c2f775348f5d1cb048')
writeFileSync(join(output, 'metadata.json'), json(metadata))

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  await new Promise((done, reject) => server.close(error => error ? reject(error) : done()))
  return port
}

async function start(root, port, canvas, otherPort, label) {
  const filename = join(output, label + '.stdio.log')
  const argv = ['scripts/flow/serve.mjs', '--source', root, String(port), canvas,
    ...(otherPort ? ['--original-port', String(otherPort)] : [])]
  const proc = spawn(process.execPath, argv, { cwd: product, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  active.add(proc)
  const stream = createWriteStream(filename)
  proc.stdout.pipe(stream, { end: false })
  proc.stderr.pipe(stream, { end: false })
  const stopped = once(proc, 'exit')
  proc.once('exit', () => { active.delete(proc); stream.end() })
  record('process-start', { label, pid: proc.pid, port, argv })
  const origin = 'http://127.0.0.1:' + port
  for (let attempt = 0; attempt < 100; attempt++) {
    if (proc.exitCode !== null) throw Error(label + ' exited with ' + proc.exitCode + '. See ' + filename)
    const reply = await fetch(origin, { signal: signal(1000) }).catch(() => null)
    proc.owned = { proc, stopped, origin, port, label }
    if (reply?.ok) {
      await reply.text()
      return { proc, stopped, origin, port, label }
    }
    await wait(75)
  }
  throw Error(label + ' never served its synthetic project. See ' + filename)
}

async function stop(server, name = 'SIGTERM') {
  if (!server?.proc || !active.has(server.proc)) return
  process.kill(-server.proc.pid, name)
  const [code, stoppedBy] = await server.stopped
  const closed = await fetch(server.origin, { signal: signal(1000) }).then(() => false, () => true)
  record('process-stop', { label: server.label, pid: server.proc.pid, port: server.port, code, stoppedBy, closed })
  assert.equal(closed, true)
}

async function request(server, path, data) {
  const url = server.origin + '/__inspector-flow/' + path
  const response = await fetch(url, { ...(data && { method: 'POST', headers: { origin: server.origin,
    'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, body: JSON.stringify(data) }), signal: signal(30_000) })
  const raw = await response.text()
  let body
  try { body = JSON.parse(raw) } catch { body = raw }
  record('http', { origin: server.origin, path, request: data, status: response.status, response: body })
  return { status: response.status, body }
}

const gui = (project, data) => request(project.candidate, 'gui-alternatives', data)
const operation = (project, state, action, details) => gui(project, { action, setId: state.setId, revision: state.revision, ...details })
const index = root => hash(readFileSync(join(root, '.git/index')))
const file = (root, path) => readFileSync(join(root, path), 'utf8')
const write = (root, path, contents) => writeFileSync(join(root, path), contents)
const proposalRecord = project => source.readProposal(project.directory)
async function checkQ(project) {
  const result = await request(project.original, 'workspace-inspector', { type: 'load', route: '/' })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.deepEqual(result.body.value.edits.map(edit => edit.id), [project.q]);
  return { q: project.q, revision: result.body.value.revision }
}

async function makeProject(label, { tailwind = false, q = true, directoryAlias = false } = {}) {
  const room = join(output, label)
  const originalRoot = join(room, 'original')
  const capture = join(room, 'capture')
  const canvas = join(room, 'canvas')
  const directory = join(room, 'proposal')
  mkdirSync(join(originalRoot, 'src'), { recursive: true })
  mkdirSync(capture)
  symlinkSync(dependencies, join(originalRoot, 'node_modules'), 'dir')
  write(originalRoot, '.gitignore', 'node_modules\ndist\n.vite-cache\n')
  write(originalRoot, 'vite.config.mjs', 'export default { cacheDir: ".vite-cache" }\n')
  write(originalRoot, 'package.json', json({ type: 'module', ...(tailwind ? { devDependencies: { tailwindcss: '^4.1.12' } } : {}) }))
  write(originalRoot, 'index.html', '<!doctype html><html><head><meta charset="utf-8"><title>Inspector source integrity fixture</title></head><body><script type="module" src="/src/main.js"></script></body></html>\n')
  write(originalRoot, ownerPath, ownerText(6))
  write(originalRoot, peerPath, peerText())
  write(originalRoot, headingPath, headingText('original'))
  if (directoryAlias) {
    mkdirSync(join(originalRoot, 'src/widgets'))
    write(originalRoot, 'src/widgets/badge.js', "export const badge = 'canonical-consumed-v1'\n")
    symlinkSync('widgets', join(originalRoot, 'src/assets'), 'dir')
    symlinkSync('widgets', join(originalRoot, 'src/secondary-assets'), 'dir')
  }
  write(originalRoot, 'src/main.js', `import {design,detail} from './Owner.jsx'\nimport {peer} from './Peer.jsx'\nimport {heading} from './heading.js'\n${
    directoryAlias ? "import {badge} from './assets/badge.js'\n" : ''}document.body.textContent=[design,detail,peer,heading${directoryAlias ? ',badge' : ''}].join(' · ')\n`)
  git(originalRoot, 'init', '--quiet')
  git(originalRoot, 'add', '.')
  git(originalRoot, '-c', 'user.name=Integrity Fixture', '-c', 'user.email=fixture@localhost', 'commit', '--quiet', '-m', 'Public synthetic baseline')
  const originalPort = await freePort()
  const candidatePort = await freePort()
  write(capture, 'map.json', json({ origin: 'http://127.0.0.1:' + originalPort, viewport: { width: 900, height: 600 }, connections: [],
    frames: [{ id: 'frame-1', route: '/', label: 'Integrity fixture', steps: [], checkpoint: [] }] }))
  command(product, process.execPath, ['scripts/flow/canvas.mjs', 'init', canvas, capture])
  const original = await start(originalRoot, originalPort, canvas, null, label + '-original')
  const project = { room, label, directory, originalRoot, original, canvas, originalPort, candidatePort, head: git(originalRoot, 'rev-parse', 'HEAD') }
  if (q) {
    project.q = randomUUID()
    const saving = await request(original, 'workspace-inspector', { type: 'save', expectedRevision: 0,
      record: { id: project.q, route: '/', target: { tag: 'div', id: null, slot: null, key: 'separate-peer' }, property: 'border-radius',
        before: '6px', requested: '27px', observed: '27px', restore: 'unique', intent: 'feature-template',
        authoredOwner: { site: 'separate-peer', file: peerPath, sourceRoot: 'a'.repeat(64), revision: 'b'.repeat(64), tag: 'div',
          className: 'rounded-[6px]', utility: 'rounded-[6px]' } } })
    assert.equal(saving.status, 200, JSON.stringify(saving.body))
  }
  if (!tailwind) {
    const { appRoot } = source.createProposal(originalRoot, directory)
    project.appRoot = appRoot
    project.candidate = await start(appRoot, candidatePort, canvas, originalPort, label + '-candidate')
  }
  return project
}

function generationRequest() {
  return { action: 'begin', revision: null, request: 'Prepare one restrained radius and one enlarged radius.',
    selection: { route: '/', frame: 'frame-1', generation: 'synthetic-transport-selection', target: { tag: 'div', id: 'fixture' },
      authoredOwner: { file: ownerPath } } }
}

async function seed(project, { ready = false, before = ownerText(6), cleaned = ownerText(18), anchor = "export const design = 'radius-6'", initial } = {}) {
  initial ??= await gui(project, generationRequest())
  assert.equal(initial.status, 200, JSON.stringify(initial.body))
  const { request, setId } = initial.body
  const prepared = before + `\nexport function marker() {\n const choice=localStorage.getItem('gui:variation:${setId}') ?? 'original';\n window.addEventListener('gui:variation', () => {});\n const actual=choice==='a' ? 'a' : choice==='b' ? 'b' : 'original';\n return <div data-gui-variation="${setId}" data-gui-variant={actual}/>;\n}\n`
  const imported = await operation(project, initial.body, 'submit-result', { result: { requestId: request.requestId, requestHash: request.requestHash,
    owner: { path: ownerPath, anchor, consumers: 'The synthetic app main entry consumes this module.' },
    choices: [{ id: 'a', name: 'Restrained' }, { id: 'b', name: 'Enlarged' }], patch: { path: ownerPath, before, after: prepared } } })
  assert.equal(imported.status, 200, JSON.stringify(imported.body))
  assert.equal(imported.body.phase, 'ready')
  if (ready) return imported.body
  const keeping = await operation(project, imported.body, 'keep', { render: { generation: 'synthetic-transport-render', route: '/',
    frame: imported.body.frame, choiceId: 'b', sourceDigest: imported.body.sourceDigest } })
  assert.equal(keeping.status, 200, JSON.stringify(keeping.body))
  const result = await operation(project, keeping.body, 'submit-result', { result: { requestId: keeping.body.request.requestId,
    requestHash: keeping.body.request.requestHash, patch: { path: ownerPath, before: prepared, after: cleaned } } })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.equal(result.body.phase, 'awaiting-candidate-verification')
  return result.body
}

async function openBrowser() {
  const browser = await chromium.launch({ executablePath: process.env.INSPECTOR_BROWSER })
  browsers.add(browser)
  return browser
}

async function closeBrowser(browser) {
  if (browsers.has(browser)) {
    browsers.delete(browser)
    await browser.close()
  }
}

async function visit(review, expected) {
  const browser = await openBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1480, height: 1024 } })
    const loaded = await page.goto(review.url)
    assert.equal(loaded.status(), 200)
    await page.waitForFunction(values => values.every(value => document.body.textContent.includes(value)), expected)
    const observed = await page.locator('body').textContent()
    assert.equal(await page.locator('[data-li-onlook-runtime],[data-gui-variation]').count(), 0)
    await page.screenshot({ path: join(output, activeCompanion + '-ordinary-cleaned.png'), scale: 'css' })
    record('real-ordinary-browser-observation', { case: activeCompanion, stage: review.stage, loaded: observed.trim() })
  } finally {
    await closeBrowser(browser)
  }
}

const confirmation = (ticket, outcome = 'Observed the exact requested design fragment in the ordinary compiled app') => ({ ticket,
  confirmation: { outcome, protectedBehavior: 'The independently compiled heading and separate peer bytes stayed present.' } })
async function review(project, state, expected) {
  const result = await operation(project, state, 'begin-review')
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.ok(result.body.review)
  await visit(result.body.review, expected)
  return result.body.review
}

async function apply(project, state, expected = ['radius-18', 'heading-original', 'peer-original']) {
  const candidate = await review(project, state, expected)
  const applied = await operation(project, state, 'confirm-review', confirmation(candidate.ticket))
  assert.equal(applied.status, 200, JSON.stringify(applied.body))
  assert.equal(applied.body.phase, 'awaiting-original-verification')
  assert.equal(applied.body.setId, state.setId)
  assert.equal(applied.body.originalRecovery, true)
  const raw = proposalRecord(project)
  const c = git(raw.appRoot, 'rev-parse', raw.application.candidate + '^{tree}')
  const r = git(raw.appRoot, 'rev-parse', raw.application.after + '^{tree}')
  record('apply-private-trees', { case: project.label, c, r, o: git(raw.appRoot, 'rev-parse', raw.application.before + '^{tree}'),
    sourceOwner: file(project.originalRoot, ownerPath), sourceHeading: file(project.originalRoot, headingPath),
    candidateOwner: file(project.appRoot, ownerPath), candidateHeading: file(project.appRoot, headingPath) })
  return { applied: applied.body, c, r }
}

async function cold(project) {
  await stop(project.candidate, 'SIGKILL')
  await stop(project.original, 'SIGKILL')
  project.original = await start(project.originalRoot, project.originalPort, project.canvas, null, project.label + '-original-cold')
  project.candidate = await start(project.appRoot, project.candidatePort, project.canvas, project.originalPort, project.label + '-candidate-cold')
  return (await gui(project)).body
}

let activeCompanion

async function exerciseRecovery(label, overlap) {
  activeCompanion = label
  const project = await makeProject(label)
  const { originalRoot, directory } = project
  const initialIndex = index(originalRoot)
  const before = ownerText(6)
  const r = ownerText(18)
  const pendingQ = await checkQ(project)
  const awaitingCandidate = await seed(project)
  const originalRequest = proposalRecord(project).alternatives.requestId
  const { applied, c, r: merged } = await apply(project, awaitingCandidate)
  assert.equal(index(originalRoot), initialIndex)
  assert.equal(file(originalRoot, ownerPath), r)
  const appliedCheckpoint = proposalRecord(project).application.after
  const laterNearby = (overlap ? ownerText(21) : r).replace('caption-original', 'caption-later-unstaged')
  const recoveredOwner = before.replace('caption-original', 'caption-later-unstaged')
  write(originalRoot, ownerPath, laterNearby)
  write(originalRoot, headingPath, headingText('later-staged'))
  git(originalRoot, 'add', headingPath)
  write(originalRoot, peerPath, peerText('later-unstaged'))
  const laterIndex = index(originalRoot)
  assert.notEqual(laterIndex, initialIndex)

  const reopened = await cold(project)
  assert.equal(reopened.setId, applied.setId)
  assert.equal(reopened.originalRecovery, true)
  assert.equal(reopened.phase, 'awaiting-original-verification')
  assert.equal(proposalRecord(project).application.after, appliedCheckpoint)
  const browser = await openBrowser()
  try {
    const page = await browser.newPage({ viewport: { width: 1480, height: 1024 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const entry = new URL('/__inspector-flow/', project.candidate.origin)
    entry.hash = new URLSearchParams({ context: '1', frame: 'frame-1', page: '/' })
    const opened = await page.goto(entry.href)
    assert.equal(opened.status(), 200)
    await page.locator('[data-workspace-ready]').waitFor()
    await page.waitForFunction(() => document.querySelector('#app-preview')?.contentDocument?.body?.textContent.includes('radius-18'))
    await page.getByRole('button', { name: 'Alternatives', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Source alternatives' })
    const recover = panel.getByRole('button', { name: 'Recover unaccepted source application…', exact: true })
    const discard = panel.getByRole('button', { name: 'Discard alternatives…', exact: true })
    await recover.waitFor()
    assert.equal(await discard.isVisible(), false)
    const clear = page.getByRole('dialog', { name: 'Confirm source recovery' })
    await page.screenshot({ path: join(output, label + '-recovery-available.png'), scale: 'css' })
    await recover.click()
    await clear.waitFor()
    assert.match(await clear.textContent(), /Reverse the unaccepted source application in the original working copy/)
    assert.equal(file(originalRoot, ownerPath), laterNearby, 'opening the dialog must not write source')
    await page.screenshot({ path: join(output, label + '-confirm-dialog.png'), scale: 'css' })
    const reply = page.waitForResponse(response => response.url().endsWith('/gui-alternatives') &&
      response.request().method() === 'POST' && response.request().postDataJSON().action === 'recover-application')
    await clear.getByRole('button', { name: 'Recover source application', exact: true }).click()
    const response = await reply
    const returned = await response.json()
    record('normal-gui-recover', { case: label, status: response.status(), result: returned,
      originalSet: reopened.setId, originalRequest, appliedCheckpoint, c, merged })
    const status = panel.locator('output[role=status]')
    if (overlap) {
      assert.equal(response.status(), 409, JSON.stringify(returned))
      assert.match(returned.error, /overlap|cannot recover|changed/i)
      await page.waitForFunction(expected => document.querySelector('output[data-gui=status]').value === expected, returned.error)
      assert.equal(file(originalRoot, ownerPath), laterNearby)
      assert.equal(await recover.isVisible(), true)
      assert.equal(await discard.isVisible(), false)
    } else {
      assert.equal(response.status(), 200, JSON.stringify(returned))
      assert.equal(returned.phase, 'recovered')
      assert.equal(returned.setId, reopened.setId)
      await page.waitForFunction(() => /application was recovered/.test(document.querySelector('output[data-gui=status]').value))
      assert.equal(await recover.isVisible(), false)
      assert.equal(file(originalRoot, ownerPath), recoveredOwner)
    }
    await page.screenshot({ path: join(output, label + '-recovery-result.png'), scale: 'css' })
    assert.equal(file(originalRoot, headingPath), headingText('later-staged'))
    assert.equal(file(originalRoot, peerPath), peerText('later-unstaged'))
    assert.equal(index(originalRoot), laterIndex)
    assert.equal(git(originalRoot, 'rev-parse', 'HEAD'), project.head)
    const afterQ = await checkQ(project)
    assert.deepEqual(afterQ, pendingQ)
    const afterRecord = proposalRecord(project)
    assert.equal(afterRecord.alternatives.setId, reopened.setId)
    assert.equal(afterRecord.alternatives.requestId, originalRequest)
    assert.equal(afterRecord.alternatives.choiceId, 'b')
    assert.equal(file(project.appRoot, ownerPath), r)
    const originalPage = await browser.newPage()
    await originalPage.goto(project.original.origin)
    const native = [overlap ? 'radius-21' : 'radius-6', 'caption-later-unstaged', 'peer-later-unstaged', 'heading-later-staged']
    await originalPage.waitForFunction(values => values.every(value => document.body.textContent.includes(value)), native)
    assert.deepEqual(errors, [])
    record('verified-native-source-and-retained-work', {
      case: label, native, status: afterRecord.status, phase: afterRecord.alternatives.phase,
      set: afterRecord.alternatives.setId, choice: afterRecord.alternatives.choiceId, q: afterQ,
      gitIndexUnchangedDuringRecovery: true, gitHeadUnchanged: true,
    })
    console.log(JSON.stringify({ case: label, recovered: !overlap, refused: overlap, q: afterQ.q, mountedStatus: await status.textContent() }))
  } finally {
    await closeBrowser(browser)
    await stop(project.candidate)
    await stop(project.original)
  }
}

const results = {}
try {
  for (const [label, overlap] of [['disjoint', false], ['overlap', true]]) {
    if (caseFilter.length && !caseFilter.includes(label)) continue
    await exerciseRecovery('recover-' + label, overlap)
    results[label] = 'passed'
  }
  writeFileSync(join(output, 'results.json'), json(results))
} catch (error) {
  record('first-failure', { case: activeCompanion, message: error.message, stack: error.stack })
  writeFileSync(join(output, 'results.json'), json({ ...results, failed: activeCompanion, message: error.message }))
  throw error
} finally {
  await Promise.allSettled([...browsers].map(closeBrowser))
  await Promise.allSettled([...active].map(proc => stop(proc.owned, 'SIGKILL')))
  assert.equal(active.size, 0)
  writeFileSync(join(output, 'cleanup.json'), json({ ownedStudioServersStopped: true, browsersClosed: browsers.size === 0 }))
}
