import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { readFile, readdir, readlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

export const exec = promisify(execFile)
export const sha = value => createHash('sha256').update(value).digest('hex')

export async function bundle(directory) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
  const paths = files.map(entry => relative(directory, join(entry.parentPath, entry.name))).sort()
  assert.ok(paths.length, 'Expected built files in ' + directory)
  const hashes = await Promise.all(paths.map(async path => [path, sha(await readFile(join(directory, path)))]))
  return { digest: sha(JSON.stringify(hashes)), files: hashes }
}

export async function until(read, message, timeout = 10_000) {
  const deadline = Date.now() + timeout
  do {
    const result = await read()
    if (result) return result
    await delay(80)
  } while (Date.now() < deadline)
  assert.fail(message)
}

export async function listeners(port) {
  try {
    const { stdout } = await exec('/usr/sbin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t'])
    return [...new Set(stdout.trim().split(/\s+/))].map(Number)
  } catch (error) {
    if (error.code !== 1) throw error
    return []
  }
}

export async function startService(label, args, cwd, port, evidence, owned) {
  const command = [process.execPath, ...args]
  const output = createWriteStream(join(evidence, label + '.log'))
  const child = spawn(command[0], command.slice(1), { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const service = { child, label, pid: child.pid, cwd, port, command, stop: 'kill -TERM -- -' + child.pid }
  owned.push(service)
  const exited = new Promise(resolve => child.once('close', (code, signal) => {
    output.end(() => resolve({ code, signal }))
  }))
  service.exited = exited
  let startupError
  child.once('error', error => { startupError = error })
  child.stdout.pipe(output, { end: false })
  child.stderr.pipe(output, { end: false })
  await until(async () => {
    if (startupError) throw startupError
    assert.equal(child.exitCode, null, label + ' exited during startup; see ' + label + '.log')
    const running = await listeners(port)
    if (!running.length) return false
    assert.deepEqual(running, [child.pid], label + ' did not own the expected port')
    return true
  }, label + ' did not listen on ' + port, 30_000)
  assert.equal(await readlink('/proc/' + child.pid + '/cwd'), cwd)
  return { label, pid: child.pid, cwd, port, command, stop: service.stop }
}

export async function closeService(service) {
  if (service.child.pid) {
    try { process.kill(-service.child.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  const timeout = new AbortController()
  try {
    return await Promise.race([service.exited, delay(4500, undefined, { signal: timeout.signal }).then(async () => {
      process.kill(-service.child.pid, 'SIGKILL')
      return service.exited
    })])
  } finally { timeout.abort() }
}

export async function profileProcesses(profile) {
  const { stdout } = await exec('ps', ['-eo', 'pid=,args='])
  return stdout.split('\n').filter(line => line.trim().split(/\s+/).includes('--user-data-dir=' + profile))
    .map(line => Number(line.trim().split(/\s+/)[0]))
}
