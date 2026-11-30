import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { hash, prepareTrial, run, snapshotTree } from './pilot-installed-runtime.mjs'
import { scenarios } from './pilot-observer-scenarios.mjs'

const repo = await realpath(resolve(process.argv[2] ?? '.'))
assert.ok(process.argv[3], 'Usage: node tests/support/pilot-observer.mjs <checkout> <new-evidence-dir>')
const evidence = resolve(process.argv[3])
await mkdir(dirname(evidence), { recursive: true })
await mkdir(evidence)
const contractFile = new URL('./pilot-observer-contract.json', import.meta.url)
const contractBytes = await readFile(contractFile)
const contract = JSON.parse(contractBytes)
const revision = (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
const dirty = (await run('git', ['status', '--porcelain=v1', '--untracked-files=all'], { cwd: repo })).stdout
assert.equal(dirty, '', 'Build and evidence must be tied to a clean checkout')
const [sourceTree, extensionTree, lock, helper] = await Promise.all([
  snapshotTree(join(repo, 'extension')), snapshotTree(join(repo, 'dist', 'extension')),
  readFile(join(repo, 'package-lock.json')), readFile(join(repo, 'local-helper.mjs')),
])
assert.deepEqual(extensionTree, sourceTree, 'Built unpacked extension differs from actual checkout extension sources')
const observerFiles = {}
for (const name of ['pilot-observer.mjs', 'pilot-observer-scenarios.mjs', 'pilot-observer-contract.json',
  'pilot-installed-runtime.mjs', 'pilot-installed-browser.mjs']) {
  observerFiles[name] = hash(await readFile(new URL(name, import.meta.url)))
}
const outcomes = {}
const source = join(repo, 'tests', 'support', 'visual-handoff-app')
const clock = { kind: 'Node performance.now for executive events', timeOrigin: performance.timeOrigin }
const configuration = { revision, clock, contract, contractSha256: hash(contractBytes), observerFiles, extensionTree,
  helperSha256: hash(helper), npmLockSha256: hash(lock), node: process.version, platform: process.platform,
  arch: process.arch, workflowRun: process.env.GITHUB_RUN_ID ?? null, workflowAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
  normalFixturePath: 'tests/support/visual-handoff-app', fixtureTree: await snapshotTree(source) }
await writeFile(join(evidence, 'configuration.json'), JSON.stringify(configuration, null, 2) + '\n', { flag: 'wx' })
let interrupted
let activeTrial
let activeDisposal
function interrupt(signal) {
  interrupted = signal
  if (activeTrial && !activeDisposal) {
    activeDisposal = activeTrial.dispose()
    void activeDisposal.catch(() => {})
  }
}
process.once('SIGINT', interrupt)
process.once('SIGTERM', interrupt)

for (const [kind, method] of Object.entries({ primary: 'primary', undo_companion: 'undoCompanion',
  observer_calibration: 'oracleNegative', failure_probe: 'failureProbe', timing_screen: 'timing' })) {
  if (interrupted) break
  const trialKey = [contract.run, contract.arm, revision, contract.subject, contract.case, '1', kind].join('/')
  const directory = join(evidence, kind)
  await mkdir(directory)
  const events = []
  const record = (event, details = {}) => {
    const row = { eventId: `${trialKey}/${events.length + 1}`, event, trialKey,
      monotonicMs: performance.now(), wallTime: new Date().toISOString(), ...details }
    events.push(row)
    console.log(JSON.stringify({ eventId: row.eventId, event, reason: details.reason, message: details.message }))
  }
  let stage = 'prepare'
  try {
    activeTrial = await prepareTrial(repo, source, record, { traceWrites: kind === 'failure_probe' })
    if (interrupted) throw Error(`Interrupted by ${interrupted}`)
    const checks = scenarios(repo, directory, activeTrial, contract, record)
    stage = 'installed entry and baseline'
    await checks.start()
    stage = kind
    const result = await checks[method]()
    outcomes[kind] = { outcome: 'pass', result: result ?? null }
    record('trial_pass', { stage })
  } catch (error) {
    const category = interrupted ? 'not_reached' : stage === 'prepare' || /browserType\.launch|Executable doesn't exist/.test(error.message) ?
      'environment_error' : 'fail'
    outcomes[kind] = { outcome: category, stage, message: error.message }
    record('trial_failed', { stage, category, message: error.stack ?? error.message })
  } finally {
    try { await (activeDisposal ?? activeTrial?.dispose()) } catch (error) {
      outcomes[kind] = { outcome: 'environment_error', stage: 'cleanup', message: error.message }
      record('cleanup_failed', { message: error.stack ?? error.message })
    }
    activeTrial = null
    activeDisposal = null
    await writeFile(join(directory, 'record.json'), JSON.stringify({ trialKey, kind, ...outcomes[kind], events }, null, 2) + '\n', { flag: 'wx' })
  }
}
const cleanupVerified = Object.values(outcomes).every(({ stage }) => stage !== 'cleanup')
const primary = outcomes.primary?.result
const companion = outcomes.undo_companion?.result
let sameBasisDistinctOriginals = false
if (primary && companion) {
  assert.equal(primary.sourceSha256, companion.sourceSha256)
  assert.notEqual(primary.finalOperationId, companion.finalOperationId)
  sameBasisDistinctOriginals = true
}
await writeFile(join(evidence, 'summary.json'), JSON.stringify({ revision, cleanupVerified, sameBasisDistinctOriginals,
  isolation: 'serialized disposable checkpoints', interrupted: interrupted ?? null, outcomes }, null, 2) + '\n', { flag: 'wx' })
if (interrupted) process.exitCode = interrupted === 'SIGINT' ? 130 : 143
else if (Object.values(outcomes).some(({ outcome }) => outcome !== 'pass')) process.exitCode = 1
