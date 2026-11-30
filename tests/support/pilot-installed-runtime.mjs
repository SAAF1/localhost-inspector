import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

export const horizonMs = 10_000
export const run = promisify(execFile)
export const hash = bytes => createHash('sha256').update(bytes).digest('hex')

export async function snapshotTree(root, prefix = root) {
  const files = {}
  const names = (await readdir(prefix)).sort()
  for (const name of names) {
    const entry = join(prefix, name)
    const info = await lstat(entry)
    if (info.isDirectory()) Object.assign(files, (await snapshotTree(root, entry)).files)
    else if (info.isFile()) files[relative(root, entry)] = hash(await readFile(entry))
    else throw Error('Unexpected non-regular tree input: ' + entry)
  }
  return { sha256: hash(JSON.stringify(files)), files }
}

export async function until(check, reason, timeout = horizonMs) {
  const deadline = performance.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await delay(25)
  } while (performance.now() < deadline)
  throw Error(reason)
}

async function ephemeralPort() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise(resolve => listener.close(resolve))
  return port
}

async function listening(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port, timeout: 500 })
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
    function finish(result) { socket.destroy(); resolve(result) }
  })
}

async function listenerIdentity(port, entry, cwd) {
  const { child, traced } = entry
  const lsof = process.platform === 'linux' ? '/usr/bin/lsof' : '/usr/sbin/lsof'
  const { stdout } = await run(lsof, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
  const pids = [...new Set(stdout.trim().split(/\s+/))]
  assert.equal(pids.length, 1)
  const [pid] = pids.map(Number)
  assert.ok(Number.isSafeInteger(pid) && pid > 1)
  const observed = await run(lsof, ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
  const actualCwd = await realpath(observed.stdout.split('\n').find(line => line.startsWith('n')).slice(1))
  assert.equal(actualCwd, await realpath(cwd))
  const ps = await run('ps', ['-o', 'pgid=,ppid=', '-p', String(pid)])
  const [processGroup, parentPid] = ps.stdout.trim().split(/\s+/).map(Number)
  if (traced) {
    assert.equal(parentPid, child.pid)
    assert.equal(processGroup, child.pid)
  } else assert.equal(pid, child.pid)
  return { actualCwd, pid, processGroup, port, executable: process.execPath, tracerPid: traced ? child.pid : null }
}

async function stop(entry) {
  const { child } = entry
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  const exit = once(child, 'exit')
  const signal = name => entry.traced ? process.kill(-child.pid, name) : child.kill(name)
  signal('SIGTERM')
  if (await Promise.race([exit.then(() => true), delay(2500, false, { ref: false })])) return
  entry.escalated = true
  signal('SIGKILL')
  await exit
}

export async function prepareTrial(repo, source, record, { traceWrites = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-pilot-')))
  const app = join(root, 'ordinary')
  const state = join(root, 'helper')
  const profile = join(root, 'profile')
  const tracePrefix = 'helper-file-open'
  const ports = []
  const helperScript = join(repo, 'local-helper.mjs')
  let context
  let appPort
  let helperPort
  let origin
  let env
  let journal
  let current
  let initialBasis

  async function cli(...args) {
    const result = await run(process.execPath, [helperScript, state, ...args], { env, cwd: repo })
    return JSON.parse(result.stdout)
  }

  function start(label, args, cwd, port) {
    const traced = label === 'helper' && traceWrites
    const executable = traced ? '/usr/bin/strace' : process.execPath
    const actualArgs = traced ? ['-ff', '-s', '512', '-e', 'trace=openat,openat2', '-o', join(root, tracePrefix), process.execPath, ...args] : args
    const child = spawn(executable, actualArgs, { cwd, env, detached: traced, stdio: ['ignore', 'pipe', 'pipe'] })
    const entry = { label, child, traced, output: '', error: null, port }
    child.on('error', error => { entry.error = error.message })
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', chunk => { entry.output = (entry.output + chunk).slice(-1500) })
    }
    record('process_started', { label, pid: child.pid, cwd, port, command: [executable, ...actualArgs],
      node: process.version, stop: traced ? `kill -TERM -- -${child.pid}` : `kill -TERM ${child.pid}` })
    return entry
  }

  async function journalState() {
    try {
      const bytes = await readFile(journal)
      const data = JSON.parse(bytes)
      return { revision: data.revision, sha256: hash(bytes), edits: data.edits, binding: data.binding }
    } catch (error) {
      if (error.code === 'ENOENT') return { revision: 0, sha256: null, edits: [] }
      throw error
    }
  }

  async function stopRuntime(reason) {
    const active = current ?? []
    const errors = []
    if (context) {
      try { await context.close() } catch (error) { errors.push(error.message) }
      context = null
    }
    for (const result of await Promise.allSettled(active.map(stop))) {
      if (result.status === 'rejected') errors.push(result.reason.message)
    }
    const listenerChecks = await Promise.all(ports.map(async port => ({ port, listening: await listening(port) })))
    let remaining = []
    try {
      await until(async () => {
        const { stdout } = await run('ps', ['-eo', 'pid,args'])
        remaining = stdout.split('\n').filter(line => line.includes(root)).map(line => Number(line.trim().split(/\s+/)[0]))
        return remaining.length === 0
      }, 'Trial-owned processes remain', 3000)
    } catch (error) { errors.push(error.message) }
    if (listenerChecks.some(item => item.listening)) errors.push('Trial port is still listening')
    record('runtime_stopped', { reason, listenerChecks, remaining, errors,
      processes: active.map(({ label, child, escalated, output, error }) => ({ label, pid: child.pid,
        exitCode: child.exitCode, signal: child.signalCode, escalated: !!escalated, output, error })) })
    current = null
    assert.deepEqual(errors, [])
  }

  async function startRuntime(restart = false) {
    current = []
    const ordinary = start('ordinary', ['server.mjs', String(appPort)], app, appPort)
    current.push(ordinary)
    await until(() => fetch(origin).then(response => response.ok, () => false), 'Ordinary app did not listen')
    const observedApp = await listenerIdentity(appPort, ordinary, app)
    const binding = restart ? (await cli('status')) : await cli('bind', String(appPort), app)
    assert.equal(binding.origin, origin)
    assert.equal(binding.source, await realpath(app))
    const helper = start('helper', [helperScript, state, 'serve'], repo, helperPort)
    current.push(helper)
    await until(() => helper.output.includes('helper listening'), 'Original helper did not start')
    const observedHelper = await listenerIdentity(helperPort, helper, repo)
    const status = await cli('status')
    assert.equal(status.connection, 'verified')
    const stateResolved = await realpath(state)
    const stateInfo = await stat(stateResolved)
    assert.equal(await realpath(dirname(status.journal)), stateResolved)
    assert.equal(status.id, binding.id)
    if (restart) assert.equal(journal, status.journal)
    journal = status.journal
    const served = {}
    for (const [path, file] of [['/', 'index.html'], ['/about', 'index.html'], ['/device.css', 'device.css'], ['/identity.css', 'identity.css']]) {
      const response = await fetch(origin + path)
      assert.equal(response.status, 200)
      served[path] = hash(Buffer.from(await response.arrayBuffer()))
      assert.equal(served[path], initialBasis.files[file])
    }
    assert.deepEqual(await snapshotTree(app), initialBasis)
    record('runtime_identity', { restart, bindingId: status.id, origin, requestedSource: app, observedApp, observedHelper,
      stateRequested: state, stateResolved, stateIdentity: [stateInfo.dev, stateInfo.ino], profileRequested: profile,
      journal, sourceBasis: initialBasis, served, storeAtStartup: await journalState() })
    return { served }
  }

  async function writerFault() {
    assert.ok(traceWrites && journal, 'The independent writer trace is enabled for the fault trial')
    const traces = (await readdir(root)).filter(name => name.startsWith(`${tracePrefix}.`))
    for (const file of traces) {
      const lines = (await readFile(join(root, file), 'utf8')).split('\n')
      const syscall = lines.find(line => line.includes(`${journal}.`) && line.includes('.tmp"') &&
        line.includes('O_EXCL') && line.includes(' = -1 EACCES'))
      if (syscall) return { threadId: Number(file.split('.').at(-1)), syscall }
    }
    return null
  }

  async function dispose() {
    try { await stopRuntime('trial cleanup') } finally {
      await rm(root, { recursive: true, force: true })
      await assert.rejects(stat(root), { code: 'ENOENT' })
      record('disposable_root_removed', { root })
    }
  }

  try {
    await cp(source, app, { recursive: true })
    await mkdir(profile)
    initialBasis = await snapshotTree(app)
    assert.deepEqual(initialBasis, await snapshotTree(source))
    appPort = await ephemeralPort()
    do { helperPort = await ephemeralPort() } while (appPort === helperPort)
    ports.push(appPort, helperPort)
    origin = `http://127.0.0.1:${appPort}`
    env = { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort) }
    const network = await startRuntime()
    assert.deepEqual(await journalState(), { revision: 0, sha256: null, edits: [] })
    return { app, state, profile, origin, helperPort, sourceBasis: initialBasis,
      ...network, journalState, writerFault, get journal() { return journal }, startRuntime, stopRuntime, dispose,
      setContext(value) { context = value }, handoff: () => cli('handoff', String(appPort)),
      key: async () => (await readFile(join(state, 'pairing-key'), 'utf8')).trim() }
  } catch (error) {
    try { await dispose() } catch (cleanup) { throw new AggregateError([error, cleanup], 'Pilot startup and cleanup failed') }
    throw error
  }
}
