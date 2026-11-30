import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { helperResult } from '../refresh-smoke/scripts/proposal-journal.mjs'
import { git } from '../refresh-smoke/scripts/proposal-source.mjs'
import { readProposal } from '../refresh-smoke/scripts/proposal.mjs'
import { saveProposal } from '../refresh-smoke/scripts/proposal-record.mjs'
import { onlookSourceKey, prepareOnlook } from '../refresh-smoke/integrations/onlook-v1/index.mjs'
import { currentSourceBasis } from '../refresh-smoke/source-verification.mjs'

const scratch = dirname(dirname(fileURLToPath(import.meta.url)))
const repo = join(scratch, 'refresh-smoke')
const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'studio-refresh-http-')))
const original = join(fixture, 'original')
const candidate = join(fixture, 'proposal')
const developer = join(fixture, 'developer')
const map = join(fixture, 'canvas')
const state = join(fixture, 'helper')
const logPath = process.argv[2]
const originalPort = '5661'
const initialPort = '5662'
const originalOrigin = 'http://127.0.0.1:' + originalPort
const oldOrigin = 'http://127.0.0.1:' + initialPort
const flow = '/__inspector-flow/'
const observations = []
const children = new Set()
const evidence = { product: git(repo, ['rev-parse', 'HEAD']).toString().trim(), observations }
function record(event, detail) {
  observations.push({ event, detail })
  console.log(JSON.stringify({ event, detail }))
}
function json(path) { return JSON.parse(readFileSync(path, 'utf8')) }
function save(path, value) { writeFileSync(path, JSON.stringify(value)) }
function run(script, args) {
  const child = spawn(process.execPath, [join(repo, script), ...args], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] })
  child.log = ''
  child.exit = once(child, 'exit')
  children.add(child)
  child.stdout.on('data', chunk => { child.log += chunk.toString() })
  child.stderr.on('data', chunk => { child.log += chunk.toString() })
  child.exit.finally(() => { children.delete(child) })
  record('owned server', { pid: child.pid, script, stop: 'kill -TERM ' + child.pid })
  return child
}
async function until(read, label, maxTime = 20_000) {
  const deadline = Date.now() + maxTime
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await wait(50)
  }
  throw Error('Timed out: ' + label)
}
function output(child, value) {
  return until(() => {
    if (child.log.includes(value)) return true
    if (child.exitCode !== null) throw Error(child.log)
  }, value)
}
const get = (origin, path) => fetch(origin + path, { signal: AbortSignal.timeout(3000) })
const post = (origin, path, body, headerOrigin = origin) => fetch(origin + flow + path, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: headerOrigin, 'sec-fetch-site': 'same-origin' },
  body: JSON.stringify(body), signal: AbortSignal.timeout(60_000),
})
async function closed(origin) {
  await until(async () => {
    try { await get(origin, '/'); return false } catch { return true }
  }, 'stop ' + origin)
}
function commit(root, message) {
  git(root, ['add', '.'])
  git(root, ['-c', 'user.name=Studio', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message])
}
async function stop(child, signal = 'SIGTERM') {
  child.kill(signal)
  await child.exit
}
let launcher
let nextOrigin
try {
  for (const dir of [original, map, state, join(map, 'variants'), join(original, 'public'), join(original, 'src')]) mkdirSync(dir)
  symlinkSync(join(scratch, 'w3-drawdb/node_modules'), join(original, 'node_modules'))
  writeFileSync(join(original, '.gitignore'), 'node_modules\n')
  writeFileSync(join(original, 'package.json'), '{"type":"module"}\n')
  writeFileSync(join(original, 'index.html'), '<main id="orders">Orders</main><script type="module" src="/src/control.js"></script>')
  writeFileSync(join(original, 'src/control.js'), 'export const radius = 6\n')
  writeFileSync(join(original, 'public/heading.txt'), 'Original heading\n')
  git(original, ['init', '-q'])
  commit(original, 'Baseline')
  git(fixture, ['clone', '-q', original, developer])
  save(join(map, 'canvas-project.json'), { version: 1 })
  save(join(map, 'map.json'), { origin: originalOrigin, viewport: { width: 1100, height: 800 }, frames: [{ id: 'orders', route: '/orders' }] })
  const originalServer = run('scripts/flow/serve.mjs', ['--source', original, originalPort, map])
  await output(originalServer, 'listening on ' + originalPort)
  const originalBinding = helperResult(state, 'bind', originalPort, original)
  const originalJournalPath = join(state, originalBinding.id + '-changes.json')
  const qFile = 'src/other.jsx'
  const other = 'export const Other = () => <div className="rounded-[4px]">Independent</div>\n'
  writeFileSync(join(original, qFile), other)
  commit(original, 'Add independent use')
  git(developer, ['pull', '--ff-only', original, 'HEAD'])
  const [{ owner: authoredOwner }] = prepareOnlook(other, qFile, onlookSourceKey(original)).sites
  const q = { id: 'a1e2ddbb-a6d0-4b19-b845-9316edb70740', route: '/orders',
    target: { tag: 'div', id: null, slot: null, key: 'other-card' }, property: 'border-radius',
    before: '4px', requested: '11px', observed: '11px', restore: 'unique',
    intent: 'feature-template', authoredOwner }
  const originalJournal = { binding: originalBinding, version: 2, revision: 7, edits: [q] }
  save(originalJournalPath, originalJournal)
  const originalSnapshot = helperResult(state, 'handoff', originalPort)
  assert.equal(originalSnapshot.operations[0].id, q.id)
  save(join(map, 'inspector-state.json'), { version: 1, revision: 7, edits: [q] })
  const start = () => run('scripts/preview-session.mjs', ['start', candidate, map, state, initialPort, originalOrigin + '/orders'])
  launcher = start()
  await output(launcher, '"candidateWorkspace":')
  const oldBinding = helperResult(state, 'handoff', initialPort).project
  const current = readProposal(candidate)
  const ownerPath = 'src/control.js'
  writeFileSync(join(current.appRoot, ownerPath), 'export const radius = 14 // candidate treatment\n')
  const oldDigest = currentSourceBasis(current.appRoot, { originalRoot: current.sourceRoot }).digest
  const choice = { setId: 'v-public', choiceId: 'b' }
  const route = '/orders?status=open'
  const originalRequest = 'public-gui-request'
  saveProposal(candidate, {
    ...current, alternatives: { version: 1, revision: 1, phase: 'ready', ...choice,
      sourceDigest: oldDigest, requestId: originalRequest, route, selection: { frame: 'orders', target: { tag: 'main' } },
      owner: { path: ownerPath }, choices: [{ id: 'original', name: 'Original' }, { id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
      request: { requestId: originalRequest, authoritativeSourceRoot: current.appRoot, candidateBasis: { digest: oldDigest } },
    },
  })
  const httpMap = await (await get(oldOrigin, flow + 'map.json')).json()
  assert.ok(Object.hasOwn(httpMap, 'sourceRefresh'))
  const body = { frame: 'orders', page: route, expanded: true, choice }
  const crossOrigin = await post(oldOrigin, 'proposal-refresh', body, originalOrigin)
  assert.equal(crossOrigin.status, 403)
  assert.equal(readProposal(candidate).status, 'draft')
  record('cross-origin refusal', await crossOrigin.json())
  const oldApp = {
    heading: await (await get(oldOrigin, '/heading.txt')).text(),
    change: await (await get(oldOrigin, '/src/control.js')).text(),
  }
  assert.equal(oldApp.heading, 'Original heading\n')
  assert.match(oldApp.change, /radius = 14/)
  writeFileSync(join(developer, 'public/heading.txt'), 'Incoming developer heading\n')
  commit(developer, 'Refresh heading')
  git(original, ['pull', '--ff-only', developer, 'HEAD'])
  assert.equal(await (await get(originalOrigin, '/heading.txt')).text(), 'Incoming developer heading\n')
  assert.equal(await (await get(oldOrigin, '/heading.txt')).text(), 'Original heading\n')
  record('actual Git pull reached original Vite while proposal still served old bytes', oldApp.heading)

  let interruptedBinding
  if (process.env.INJECT_STOP_BEFORE_LINK) {
    const denied = await post(oldOrigin, 'proposal-refresh', body)
    const detail = await denied.json()
    record('stopped listener response', { status: denied.status, detail })
    assert.equal(denied.status, 409)
    assert.match(detail.error, /stopped before it was connected/)
    const pending = readProposal(candidate)
    assert.equal(pending.status, 'superseded')
    const successorSession = json(join(pending.successor.proposalDir, 'preview-session.json'))
    interruptedBinding = successorSession.binding
    await closed('http://127.0.0.1:' + successorSession.port)
    const fault = launcher.log.split('\n').filter(line => line.startsWith('{"fault":')).map(JSON.parse).at(-1)
    assert.equal(fault.origin, 'http://127.0.0.1:' + successorSession.port)
    record('confirmed stopped owned listener with persisted retry binding', fault)
  }
  if (process.env.INJECT_RELINK_CONFLICT) {
    const linkPath = join(map, 'proposal-preview.json')
    const originalLink = json(linkPath)
    const foreign = { ...originalLink, proposalOrigin: 'http://127.0.0.1:5664' }
    save(linkPath, foreign)
    const denied = await post(oldOrigin, 'proposal-refresh', body)
    assert.equal(denied.status, 409)
    assert.match((await denied.json()).error, /already linked/)
    assert.deepEqual(json(linkPath), foreign)
    const pending = readProposal(candidate)
    assert.equal(pending.status, 'superseded')
    const successorSession = json(join(pending.successor.proposalDir, 'preview-session.json'))
    interruptedBinding = successorSession.binding
    await closed('http://127.0.0.1:' + successorSession.port)
    save(linkPath, originalLink)
    record('relink conflict left successor durable and closed its unlinked Vite process', {
      before: originalLink.proposalOrigin, conflicting: foreign.proposalOrigin, successor: pending.successor.proposalDir,
    })
  }
  const refreshedResponse = await post(oldOrigin, 'proposal-refresh', body)
  const refreshed = await refreshedResponse.json()
  assert.equal(refreshedResponse.status, 200, JSON.stringify(refreshed) + '\n' + launcher.log)
  const nextUrl = new URL(refreshed.workspace)
  nextOrigin = nextUrl.origin
  assert.notEqual(nextOrigin, oldOrigin)
  assert.equal(new URLSearchParams(nextUrl.hash.slice(1)).get('page'), route)
  const predecessor = readProposal(candidate)
  const next = readProposal(predecessor.successor.proposalDir)
  assert.equal(predecessor.status, 'superseded')
  assert.notEqual(next.appRoot, current.appRoot)
  assert.equal(next.alternatives.requestId, originalRequest)
  assert.equal(next.alternatives.setId, choice.setId)
  assert.notEqual(next.alternatives.sourceDigest, oldDigest)
  assert.equal(await (await get(nextOrigin, '/heading.txt')).text(), 'Incoming developer heading\n')
  assert.match(await (await get(nextOrigin, '/src/control.js')).text(), /radius = 14/)
  assert.match(await (await get(nextOrigin, route)).text(), /id="orders"/)
  const candidateMap = await (await get(nextOrigin, flow + 'map.json')).json()
  assert.deepEqual(candidateMap.sourceRefresh.choice, choice)
  const candidateState = await (await get(nextOrigin, flow + 'gui-alternatives')).json()
  assert.equal(candidateState.requestStale, true)
  assert.equal(candidateState.setId, choice.setId)
  const staleAck = await post(nextOrigin, 'gui-alternatives', { action: 'keep', setId: choice.setId, revision: 1,
    render: { frame: 'orders', route, generation: 'obsolete', sourceDigest: oldDigest, choiceId: choice.choiceId } })
  assert.equal(staleAck.status, 409)
  assert.match((await staleAck.json()).error, /Show the choice/)
  const newBinding = helperResult(state, 'handoff', nextUrl.port).project
  assert.notEqual(newBinding.id, oldBinding.id)
  if (interruptedBinding) assert.equal(newBinding.id, interruptedBinding)
  assert.equal(newBinding.source, next.appRoot)
  assert.deepEqual(json(originalJournalPath), originalJournal)
  const qAfter = helperResult(state, 'handoff', originalPort).operations.find(operation => operation.id === q.id)
  assert.equal(qAfter.status, 'pending')
  const originalMap = await (await get(originalOrigin, flow + 'map.json')).json()
  assert.equal(originalMap.comparison.otherOrigin, nextOrigin)
  await closed(oldOrigin)
  record('same-origin refresh replaced owned preview, confirmed present route/preference and refused prior ack', {
    oldOrigin, nextOrigin, oldRoot: current.appRoot, newRoot: next.appRoot, setId: candidateState.setId,
    oldBinding: oldBinding.id, newBinding: newBinding.id, requestId: originalRequest, originalRevision: originalJournal.revision, independentOperation: qAfter.id,
  })
  await stop(launcher, 'SIGKILL')
  await closed(nextOrigin)
  assert.equal(json(join(map, 'proposal-preview.json')).proposalOrigin, nextOrigin)
  launcher = start()
  await output(launcher, '"candidateWorkspace":')
  const reopenedLine = launcher.log.split('\n').find(line => line.includes('"candidateWorkspace":'))
  const reopenedWorkspace = new URL(JSON.parse(reopenedLine).candidateWorkspace)
  assert.equal(new URLSearchParams(reopenedWorkspace.hash.slice(1)).get('page'), route,
    'repeating predecessor launcher command must retain the migrated route')
  const reopenedBinding = helperResult(state, 'handoff', nextUrl.port).project
  assert.equal(reopenedBinding.id, newBinding.id)
  const reopenedMap = await (await get(nextOrigin, flow + 'map.json')).json()
  assert.deepEqual(reopenedMap.sourceRefresh.choice, choice)
  assert.equal(await (await get(nextOrigin, '/heading.txt')).text(), 'Incoming developer heading\n')
  record('killed launcher and reopened predecessor invocation into same persisted successor/binding', {
    nextOrigin, sameBinding: reopenedBinding.id, route, preference: reopenedMap.sourceRefresh.choice,
  })
  await stop(launcher)
  await closed(nextOrigin)
  assert.equal(existsSync(join(map, 'proposal-preview.json')), false)
  assert.equal(await (await get(originalOrigin, '/heading.txt')).text(), 'Incoming developer heading\n')
  await stop(originalServer)
  await closed(originalOrigin)
  evidence.completed = true
} catch (error) {
  record('failure', { message: error.message, stack: error.stack, launcherOutput: launcher?.log })
  throw error
} finally {
  await Promise.allSettled([...children].map(child => stop(child)))
  if (nextOrigin) await closed(nextOrigin)
  if (logPath) save(logPath, evidence)
  rmSync(fixture, { recursive: true, force: true })
}
