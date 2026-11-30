import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { cards, installedBrowser, observeOrdinary, snapshot, until, viewport } from './browser.mjs'

const source = await realpath(process.argv[2])
const evidence = resolve(process.argv[3])
const subjectPin = '0b401cae16ef309cf79a1fe1638f46c4778f06fa'
const sourceFile = 'src/features/apps/index.tsx'
const run = promisify(execFile)
const git = async (path, ...args) => (await run('git', ['-C', path, ...args])).stdout.trimEnd()
const inspector = await realpath('.')
const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-a2-shadcn-')))
const events = []
await mkdir(evidence, { recursive: true })
assert.equal(await git(source, 'rev-parse', 'HEAD'), subjectPin)
assert.equal(await git(source, 'status', '--porcelain', '--untracked-files=no'), '')

function record(trial, stage, data = {}) {
  const line = JSON.stringify({ trial, stage, time: new Date().toISOString(), ...data }).replaceAll(root, '<trial-root>')
  events.push(line)
  console.log(line)
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return port
}

async function stop(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  process.kill(-child.pid, 'SIGTERM')
  if (await Promise.race([exit.then(() => true), delay(2500, false, { ref: false })])) return
  process.kill(-child.pid, 'SIGKILL')
  await exit
}

for (const trial of ['primary', 'undo-companion', 'writer-fault']) {
  const app = join(root, trial)
  const state = app + '-helper'
  const [appPort, helperPort] = await Promise.all([freePort(), freePort()])
  assert.notEqual(appPort, helperPort)
  const origin = 'http://127.0.0.1:' + appPort
  const env = { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort) }
  const proc = {}
  let live
  let step = 'setup'
  const command = async (script, ...args) => (await run(process.execPath, [join(inspector, script), ...args], { env })).stdout
  const cli = async (...args) => JSON.parse(await command('local-helper.mjs', state, ...args))
  const handoff = () => cli('handoff', String(appPort))
  const vite = join(app, 'node_modules', 'vite', 'bin', 'vite.js')
  const noPort = port => fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) }).then(() => false, () => true)
  function launch(name, cwd, args) {
    const child = spawn(process.execPath, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    child.log = ''
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { child.log = (child.log + chunk).slice(-3500) })
    proc[name] = child
    record(trial, 'process launched', { name, pid: child.pid, cwd, command: [process.execPath, ...args], stop: `kill -TERM -- -${child.pid}` })
    return child
  }
  async function startApp(kind) {
    launch('app', app, [vite, ...(kind === 'preview' ? ['preview'] : []), '--host', '127.0.0.1', '--port', String(appPort), '--strictPort'])
    await until(() => fetch(origin + '/apps').then(res => res.ok, () => false), 'Shadcn app failed to serve /apps')
  }
  async function startHelper() {
    const helper = launch('helper', inspector, [join(inspector, 'local-helper.mjs'), state, 'serve'])
    await until(() => helper.log.includes('helper listening'), 'Inspector helper did not bind')
  }
  async function openInstalled(suffix) {
    const profile = app + '-chromium-' + suffix
    live = await installedBrowser(join(inspector, 'dist', 'extension'), profile, state, helperPort, origin)
    record(trial, 'installed extension paired and attached', { profile, viewport, browser: live.version, url: live.page.url() })
  }
  async function saveRadius(value) {
    const action = await live.edit(cards(live.page).first(), 'border-radius', value)
    const observed = await until(async () => {
      const actual = await snapshot(live.page)
      return actual.cards.length > 1 && actual.cards.every(card => card.radius === `${value}px`) && actual
    }, 'The shared edit did not reach the mounted App cards')
    const observedMs = performance.now() - action.startedMs
    assert.ok(observed.donorStyle && observed.donorStyle.includes(`border-radius:${value}px`), 'Onlook runtime stylesheet')
    const saved = await until(async () => {
      const current = await handoff()
      return current.operations.find(op => op.changes.some(change => change.requested === `${value}px`)) && current
    }, 'The saved operation did not reach the normal handoff')
    const operation = saved.operations.find(op => op.changes.some(change => change.requested === `${value}px`))
    assert.equal(operation.scope, 'feature-template')
    assert.equal(operation.status, 'pending')
    assert.equal(operation.changes[0].observed, `${value}px`)
    assert.equal(operation.changes[0].prepared.file, sourceFile)
    assert.ok(observed.cards.every(card => card.inline === '' && card.className.includes('rounded-lg')))
    record(trial, 'direct field edit, donor stylesheet and pending helper operation', {
      uiSubmitted: action.startedAt, observedMs, acknowledgedMs: performance.now() - action.startedMs, observed,
      id: operation.id, revision: saved.revision, before: operation.changes[0].before, value,
    })
    return { saved, operation, observed }
  }
  try {
    await git(source, 'worktree', 'add', '--detach', app, subjectPin)
    await symlink(join(source, 'node_modules'), join(app, 'node_modules'), 'dir')
    const prepare = JSON.parse(await command('scripts/onlook-prepare.mjs', 'prepare', app, sourceFile))
    assert.equal(prepare.changed.length, 1)
    assert.equal(prepare.changed[0].map.filter(item => item.supported).length, 1)
    await writeFile(join(evidence, `${trial}-preparation.patch`), (await git(app, 'diff', '--', sourceFile)) + '\n')
    record(trial, 'source indexes', { tree: await git(app, 'rev-parse', 'HEAD^{tree}'), prepare, appPort, helperPort, state })
    await startApp('dev')
    await cli('bind', String(appPort), app)
    await startHelper()
    await openInstalled('first')
    await cards(live.page).first().waitFor()
    const baseline = await snapshot(live.page)
    assert.ok(baseline.cards.length > 1 && baseline.cards.every(card => card.oid === baseline.cards[0].oid))
    assert.equal(baseline.donorStyle, null)
    assert.equal((await handoff()).operations.length, 0)
    record(trial, 'prepared ordinary baseline', { baseline })
    const checkPeers = actual => assert.deepEqual(actual.logoRadii, baseline.logoRadii)
    const saveValue = async value => {
      const result = await saveRadius(value)
      checkPeers(result.observed)
      return result
    }

    step = 'direct radius editing'
    const first = await saveValue(17)
    if (trial === 'undo-companion') {
      await live.edit(live.page.getByRole('heading', { name: 'App Integrations' }), 'font-size', 32)
      await until(async () => (await handoff()).operations.length === 2, 'Unrelated heading edit was not saved')
    }
    const second = await saveValue(23)
    assert.notEqual(first.operation.id, second.operation.id)

    if (trial === 'undo-companion') {
      step = 'separate companion Undo'
      await live.click('#edits-tab')
      await live.click('#undo')
      const undone = await until(async () => (await snapshot(live.page)).cards.every(card => card.radius === '17px') && await handoff(), 'Undo did not restore V1')
      assert.equal(undone.operations.length, 2)
      assert.ok(undone.operations.some(op => op.id === first.operation.id))
      assert.ok(!undone.operations.some(op => op.id === second.operation.id))
      assert.equal(await live.page.getByRole('heading', { name: 'App Integrations' }).evaluate(node => getComputedStyle(node).fontSize), '32px')
      checkPeers(await snapshot(live.page))
      record(trial, 'separate companion Undo retained V1 and unrelated heading', { removedId: second.operation.id, retainedIds: undone.operations.map(op => op.id) })
      continue
    }

    if (trial === 'primary') {
      step = 'Compare, app navigation and reload'
      await live.page.screenshot({ path: join(evidence, 'primary-preview.png'), animations: 'disabled' })
      await live.click('#edits-tab')
      await live.click('.li-pending-open[data-edit-id="' + second.operation.id + '"]')
      await live.click('#clear')
      await until(async () => !(await snapshot(live.page)).donorStyle, 'Compare did not remove the temporary stylesheet')
      assert.deepEqual(await snapshot(live.page), baseline)
      await live.click('#clear')
      await until(async () => (await snapshot(live.page)).donorStyle?.includes('23px'), 'Compare did not restore V2')
      await live.page.getByPlaceholder('Filter apps...').fill(baseline.cards[1].name)
      await until(async () => (await cards(live.page).count()) === 1, 'The ordinary app filter did not narrow the app list')
      assert.equal((await snapshot(live.page)).cards[0].radius, '23px')
      await live.page.reload()
      await until(async () => (await snapshot(live.page)).donorStyle?.includes('23px'), 'Reload did not replay V2')
      assert.equal((await handoff()).operations[0].id, second.operation.id)
      record(trial, 'Compare, normal filter and reload retained original V2', { id: second.operation.id })

      step = 'full app, helper and browser restart'
      await live.context.close()
      live = undefined
      await Promise.all(Object.values(proc).map(stop))
      assert.ok(await noPort(appPort) && await noPort(helperPort))
      await startApp('dev')
      await startHelper()
      await openInstalled('cold')
      await until(async () => (await snapshot(live.page)).donorStyle?.includes('23px'), 'Reopened journal did not replay V2')
      assert.equal((await handoff()).operations[0].id, second.operation.id)
      checkPeers(await snapshot(live.page))
      record(trial, 'full cold restart retained original V2', { id: second.operation.id })

      step = 'conditional class refuses ordinary radius edit'
      const logo = cards(live.page).first().locator('div > div[data-li-onlook-source]').first()
      await live.edit(logo, 'border-radius', 29)
      const refused = await until(async () => {
        const notice = await live.panel('#pending-status')
        return notice?.text.includes('one literal class') && notice.text
      }, 'Conditional class did not present source refusal')
      assert.equal((await handoff()).operations[0].id, second.operation.id)
      checkPeers(await snapshot(live.page))
      record(trial, 'conditional expression refused through installed control', { refused, preservedId: second.operation.id })
    } else {
      step = 'fault after reaching donor-backed filesystem write'
      const file = join(app, sourceFile)
      const before = await readFile(file, 'utf8')
      await chmod(dirname(file), 0o555)
      try {
        await assert.rejects(cli('write-onlook-source', String(appPort), String(second.saved.revision), second.operation.id), /Onlook writer reached the file write and failed \(EACCES\)/)
      } finally { await chmod(dirname(file), 0o755) }
      assert.equal(await readFile(file, 'utf8'), before)
      assert.deepEqual(await handoff(), second.saved)
      assert.equal((await snapshot(live.page)).donorStyle, second.observed.donorStyle)
      record(trial, 'caught EACCES at backend file-write boundary', { id: second.operation.id, sourceUnchanged: true, pending: true })
    }

    step = 'normal source handoff settlement'
    const staged = await cli('write-onlook-source', String(appPort), String(second.saved.revision), second.operation.id)
    assert.equal(staged.sourceState, 'written-awaiting-verification')
    assert.equal(staged.afterClass, 'rounded-[23px]')
    assert.equal(staged.operation, second.operation.id)
    record(trial, 'Onlook literal writer reached actual write; awaiting verification', { staged })
    await writeFile(join(evidence, `${trial}-prepared-source.patch`), (await git(app, 'diff', '--', sourceFile)) + '\n')
    await command('scripts/onlook-prepare.mjs', 'clean', app, sourceFile)
    const ordinaryDiff = await git(app, 'diff', '--', sourceFile)
    assert.match(ordinaryDiff, /\+\s+className='rounded-\[23px\] border p-4 hover:shadow-md'/)
    assert.doesNotMatch(ordinaryDiff, /data-oid|data-li-onlook-source/)
    await writeFile(join(evidence, `${trial}-accepted-source.patch`), ordinaryDiff + '\n')

    step = 'fresh ordinary production render and completion'
    await stop(proc.app)
    await run(process.execPath, [vite, 'build'], { cwd: app, env })
    await startApp('preview')
    const basis = () => cli('verification-basis', String(appPort), 'dist')
    const sourceBasis = await basis()
    const ordinary = await observeOrdinary(origin)
    assert.ok(ordinary.cards.length > 1 && ordinary.cards.every(card => card.radius === '23px' && card.inline === '' && card.oid === null))
    assert.equal(ordinary.markers, 0)
    assert.equal(ordinary.donorStyle, null)
    checkPeers(ordinary)
    assert.deepEqual(await basis(), sourceBasis)
    const reportFile = join(root, trial + '-report.json')
    await writeFile(reportFile, JSON.stringify({ projectId: second.saved.project.id, revision: second.saved.revision, sourceBasis,
      verified: [{ id: second.operation.id, summary: 'Clean ordinary production build showed 23px radius on every App card; protected logo radii held.' }] }))
    const completion = await cli('complete', String(appPort), reportFile)
    assert.equal(completion.completed[0].id, second.operation.id)
    assert.equal((await handoff()).operations.length, 0)
    record(trial, 'source-only accepted and normal helper completion retired original V2', { ordinary, completion })
  } catch (error) {
    record(trial, 'failed', { step, error: error.stack, output: Object.fromEntries(Object.entries(proc).map(([name, child]) => [name, child.log])) })
    process.exitCode = 1
  } finally {
    await live?.context.close()
    await Promise.all(Object.values(proc).map(stop))
    const closed = { app: await noPort(appPort), helper: await noPort(helperPort) }
    record(trial, 'teardown', { closed, ports: [appPort, helperPort] })
    if (!closed.app || !closed.helper) process.exitCode = 1
    await git(source, 'worktree', 'remove', '--force', app)
  }
}
await rm(root, { recursive: true, force: true })
await writeFile(join(evidence, 'events.ndjson'), events.join('\n') + '\n')
