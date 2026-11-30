import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'

const execute = promisify(execFile)
const helperPath = fileURLToPath(new URL('../local-helper.mjs', import.meta.url))
const listen = createServer => new Promise((resolve, reject) => {
  const server = createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => resolve(server))
})

async function start(args, options) {
  const child = spawn(process.execPath, args, options)
  let timeout
  try {
    const line = await Promise.race([
      once(child.stdout, 'data').then(([data]) => data.toString().trim()),
      once(child, 'exit').then(([code]) => { throw Error('Server exited during startup: ' + code) }),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('Server did not start')), 5_000) }),
    ])
    return { child, line }
  } catch (error) {
    await stop(child)
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const done = once(child, 'exit')
  child.kill('SIGTERM')
  await done
}

test('normal completion rejects changed effective source and retains pending work for fresh verification', { timeout: 30_000 }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-source-completion-')))
  const app = join(root, 'app')
  const state = root
  const css = join(app, 'style.css')
  const reportPath = join(root, 'report.json')
  const git = (...args) => execFileSync('git', args, { cwd: app, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim()
  const writeCss = size => writeFile(css, '.calendar-monthbar__title { font-size: ' + size + 'px; }\n')
  let ordinary, helper
  try {
    await mkdir(app)
    await writeCss(24)
    git('init', '-q')
    git('add', 'style.css')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'Initial fixture')
    const head = git('rev-parse', 'HEAD')
    ordinary = await start(['--input-type=module', '-e', [
      "import { createServer } from 'node:http'",
      "import { readFileSync } from 'node:fs'",
      "const server = createServer((_, res) => res.end(readFileSync('style.css')))",
      "server.listen(0, '127.0.0.1', () => console.log(server.address().port))",
    ].join(';')], { cwd: app })
    const cssUrl = 'http://127.0.0.1:' + ordinary.line + '/style.css'
    const servedCss = async () => (await fetch(cssUrl)).text()
    const reservation = await listen(createServer)
    const helperPort = reservation.address().port
    await new Promise((resolve, reject) => reservation.close(error => error ? reject(error) : resolve()))
    const env = { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort) }
    const runHelper = async (mode, ...args) => JSON.parse((await execute(process.execPath,
      [helperPath, state, mode, ordinary.line, ...args], { env })).stdout)
    const binding = await runHelper('bind', app)
    helper = await start([helperPath, state, 'serve'], { env })
    const journalPath = join(state, binding.id + '-changes.json')
    const operation = 'calendar-title'
    const unrelated = 'calendar-peer'
    const journal = { version: 2, revision: 7, binding, edits: [operation, unrelated].map(id => ({
      id, route: '/calendar', target: { tag: 'h2' }, property: 'font-size', requested: '24px', intent: 'feature-template',
    })) }
    await writeFile(journalPath, JSON.stringify(journal))
    const initialJournal = await readFile(journalPath, 'utf8')
    const report = { projectId: binding.id, revision: journal.revision,
      verified: [{ id: operation, summary: 'Verified the ordinary Calendar title at 24px.' }] }
    const verify = async expected => {
      if (process.env.INSPECTOR_REPRO_H0 === '1') {
        assert.match(await servedCss(), new RegExp(expected + 'px'))
        return
      }
      const before = await runHelper('verification-basis', 'generated.css')
      assert.match(await servedCss(), new RegExp(expected + 'px'))
      assert.deepEqual(await runHelper('verification-basis', 'generated.css'), before)
      report.sourceBasis = before
    }
    await writeFile(join(app, '.gitignore'), 'generated.css\n')
    await writeFile(join(app, 'generated.css'), 'ordinary generated output\n')
    await verify(24)
    await writeCss(25)
    assert.match(await servedCss(), /25px/)
    assert.equal(git('rev-parse', 'HEAD'), head)
    assert.match(git('diff', '--', 'style.css'), /25px/)
    assert.equal(await readFile(journalPath, 'utf8'), initialJournal)
    await writeFile(reportPath, JSON.stringify(report))
    const old = await runHelper('complete', reportPath).then(value => ({ accepted: value }), error => ({ error: error.stderr }))
    console.log(JSON.stringify({ ordinaryPid: ordinary.child.pid, ordinaryPort: ordinary.line,
      helperPid: helper.child.pid, helperPort, stop: 'kill -TERM <owned PID>', old,
      journal: JSON.parse(await readFile(journalPath, 'utf8')).edits.map(edit => edit.id) }))
    assert.match(old.error ?? '', /source.*changed|source.*stale/i)
    assert.equal(await readFile(journalPath, 'utf8'), initialJournal)
    assert.match(await servedCss(), /25px/)
    assert.deepEqual((await runHelper('handoff')).operations.map(op => op.id), [operation, unrelated])

    await writeCss(24)
    await verify(24)
    const fresh = JSON.stringify(report)
    const completeWith = async changes => {
      await writeFile(reportPath, JSON.stringify({ ...report, ...changes }))
      return runHelper('complete', reportPath)
    }
    await assert.rejects(completeWith({ revision: journal.revision - 1 }), /handoff is stale/i)
    await assert.rejects(completeWith({ sourceBasis: undefined }), /verification basis/i)
    await assert.rejects(completeWith({ verified: [...report.verified, { id: 'nonexistent', summary: 'invalid' }] }),
      /distinct pending operation/i)
    await writeFile(join(app, 'new-config.js'), 'export default true\n')
    await assert.rejects(completeWith({}), /source.*changed/i)
    await rm(join(app, 'new-config.js'))
    await writeFile(join(app, 'generated.css'), 'different ordinary generated output\n')
    await assert.rejects(completeWith({}), /source.*changed/i)
    assert.equal(await readFile(journalPath, 'utf8'), initialJournal)
    assert.match(await servedCss(), /24px/)

    // Give the independent writer time to run during the helper's final scan.
    // Its trigger is the normal completion's staged journal, before replacement.
    await writeFile(join(app, 'zz-race-buffer.bin'), Buffer.alloc(16 * 1024 * 1024))
    await verify(24)
    assert.notEqual(JSON.stringify(report), fresh, 'fresh proof names the new generated output')
    const writer = await start(['--input-type=module', '-e', [
      "import { watch, writeFileSync } from 'node:fs'",
      "const [dir, prefix, css] = process.argv.slice(1)",
      "const observer = watch(dir, (_, name) => {",
      "if (!name?.startsWith(prefix) || !name.endsWith('.tmp')) return",
      "writeFileSync(css, '.calendar-monthbar__title { font-size: 25px; }\\n')",
      "console.log('changed-after-staging ' + name)",
      'observer.close()',
      '})',
      "console.log('watching for staged completion')",
    ].join('\n'), state, binding.id + '-changes.json.', css], { cwd: app })
    try {
      const reached = once(writer.child.stdout, 'data', { signal: AbortSignal.timeout(5_000) })
        .then(([bytes]) => bytes.toString().trim())
      await assert.rejects(completeWith({}), /source.*changed/i)
      assert.match(await reached, /^changed-after-staging .+\.tmp$/)
      console.log(JSON.stringify({ writerPid: writer.child.pid, fault: await reached, head, sourceSaw: 25,
        journalPreserved: await readFile(journalPath, 'utf8') === initialJournal }))
      assert.match(await servedCss(), /25px/)
      assert.equal(await readFile(journalPath, 'utf8'), initialJournal)
    } finally {
      await stop(writer.child)
    }
    await writeCss(24)
    await verify(24)
    const accepted = await completeWith({})
    assert.equal(accepted.revision, journal.revision + 1)
    assert.deepEqual(accepted.completed.map(item => item.id), [operation])
    assert.equal(accepted.completed[0].sourceDigest, report.sourceBasis.digest)
    assert.deepEqual((await runHelper('handoff')).operations.map(item => item.id), [unrelated])
    assert.match(await servedCss(), /24px/)
  } finally {
    await Promise.all([ordinary?.child, helper?.child].filter(Boolean).map(stop))
    if (ordinary) await assert.rejects(fetch('http://127.0.0.1:' + ordinary.line, { signal: AbortSignal.timeout(500) }))
    await rm(root, { recursive: true, force: true })
  }
})
