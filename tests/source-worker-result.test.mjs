import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { listSnapshots, popAndRestoreSnapshot } from '../source-snapshots.mjs'
import { createSourceApplyManager, runFastCliApply } from '../source-apply-worker.mjs'
import { sourceFixture } from './source-apply-fixture.mjs'

const textEdit = { id: 'text', property: 'text', before: 'Hello', requested: 'World', sourceLocation: 'Card.tsx:1' }

async function settledJob(manager, binding) {
  for (let i = 0; i < 200; i++) {
    const job = manager.getStatus(binding.id)
    if (job.status !== 'applying') return job
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('Source worker did not settle')
}

test('unverified worker output fails without retiring edits or publishing recovery snapshots', async t => {
  const { stateDir, binding } = await sourceFixture(t)
  for (const output of ['', 'not JSON', '{"files":[]}', '{"appliedIds":[],"skipped":[],"files":[]}',
    '{"appliedIds":["unknown"],"skipped":[],"files":["Card.tsx"]}',
    '{"appliedIds":["text"],"skipped":[],"files":["Card.tsx"]}']) {
    const retired = []
    const manager = createSourceApplyManager({ stateDir, cliRunner: async () => output,
      onApplied: async (_, ids) => retired.push(...ids) })
    await manager.startApply(binding, [textEdit])
    const job = await settledJob(manager, binding)
    assert.equal(job.status, 'error', output)
    assert.deepEqual(job.appliedIds, [])
    assert.deepEqual(retired, [])
    assert.ok(job.recoverySnapshotId)
    assert.deepEqual(await listSnapshots(stateDir, binding.id), [])
  }
})

test('a CLI exception after a write preserves the original source in a recovery snapshot', async t => {
  const { stateDir, binding, file, original } = await sourceFixture(t)
  const result = await runFastCliApply(binding.source, [textEdit], { stateDir, bindingId: binding.id,
    cliRunner: async () => {
      await writeFile(file, original.replace('Hello', 'Interrupted'))
      throw Error('Worker timed out')
    } })
  assert.equal(result.ok, false)
  assert.match(result.error, /timed out/)
  const stored = JSON.parse(await readFile(join(stateDir, 'binding-snapshots.json'), 'utf8'))
  assert.equal(stored.find(item => item.id === result.recoverySnapshotId).files[0].content, original)
  assert.deepEqual(await listSnapshots(stateDir, binding.id), [])
  await assert.rejects(popAndRestoreSnapshot(stateDir, binding.id, binding.source), /snapshot/i)
})

test('direct and CLI group members retire together only after the final member succeeds', async t => {
  const { stateDir, binding, original, file } = await sourceFixture(t)
  const edits = [
    { id: 'first', group: 'first', property: 'padding', requested: '20px', sourceLocation: 'Card.tsx:1' },
    { ...textEdit, group: 'first' },
    { id: 'standalone', property: 'border-radius', requested: '8px', sourceLocation: 'Card.tsx:1' },
  ]
  const partial = createSourceApplyManager({ stateDir })
  await assert.rejects(partial.startApply(binding, [edits[1]]), /complete grouped operation/)
  assert.equal(await readFile(file, 'utf8'), original)
  for (const skip of [true, false]) {
    await writeFile(file, original)
    let resume
    const ready = new Promise(resolve => { resume = resolve })
    const retired = []
    const manager = createSourceApplyManager({ stateDir, onApplied: async (_, ids) => retired.push(ids),
      cliRunner: async () => {
        await ready
        if (skip) return '{"appliedIds":[],"skipped":[{"id":"text","reason":"Ambiguous"}],"files":[]}'
        await writeFile(file, (await readFile(file, 'utf8')).replace('Hello', 'World'))
        return '{"appliedIds":["text"],"skipped":[],"files":["Card.tsx"]}'
      } })
    const initial = await manager.startApply(binding, edits)
    assert.deepEqual(initial.appliedIds, ['standalone'])
    assert.deepEqual(retired, [['standalone']])
    resume()
    const done = await settledJob(manager, binding)
    assert.equal(done.status, 'applied')
    assert.deepEqual(retired, skip ? [['standalone']] : [['standalone'], ['first', 'text']])
    assert.deepEqual(done.skipped.map(edit => edit.id), skip ? ['text'] : [])
  }
})

test('an already-present edit needs a matching source line and creates no Undo entry', async t => {
  const { dir, stateDir, binding, original } = await sourceFixture(t)
  const edit = { ...textEdit, requested: 'Hello' }
  const options = { stateDir, bindingId: binding.id }
  const report = { appliedIds: ['text'], skipped: [], files: ['Card.tsx'] }
  for (const source of ['invented line', original]) {
    const alreadyPresent = [{ id: edit.id, file: 'Card.tsx', line: 1, source }]
    const result = await runFastCliApply(dir, [edit], { ...options,
      cliRunner: async () => JSON.stringify({ ...report, alreadyPresent }) })
    assert.equal(result.ok, source === original)
    assert.equal(result.snapshotId, null)
    assert.deepEqual(await listSnapshots(stateDir, binding.id), [])
  }
})
