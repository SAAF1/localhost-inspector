import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createSourceWorkerExchange } from './pilots/gui/source-worker-exchange.mjs'

test('the source-worker relay applies only the patch for the exact pending request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'a5-source-exchange-'))
  const app = join(root, 'notebook')
  const owner = join(app, 'Title.tsx')
  const inbox = join(root, 'responses', 'public-title')
  const evidence = join(root, 'evidence')
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', encoding: 'utf8' })
  const digest = value => createHash('sha256').update(value).digest('hex')
  try {
    await Promise.all([mkdir(app), mkdir(inbox, { recursive: true }), mkdir(evidence)])
    const original = 'export const Title = () => <h2>Notebook</h2>\n'
    const changed = original.replace('<h2>', '<h2 data-gui-variation="public-title">')
    await writeFile(owner, original)
    git('init', '-q')
    git('add', 'notebook')
    git('-c', 'user.name=Inspector', '-c', 'user.email=inspector@example.invalid', 'commit', '-qm', 'original')
    await writeFile(owner, changed)
    const patch = git('diff', '--', 'notebook')
    await writeFile(owner, original)
    await writeFile(join(inbox, 'generate.diff'), patch)
    const handoff = { kind: 'generate', userRequest: 'Explore the title', productContext: { set: 'public-title' } }
    const receipt = { kind: handoff.kind, set: handoff.productContext.set, requestSha256: 'stale',
      patchSha256: digest(patch), variants: [{ id: 'compact', name: 'Compact' }, { id: 'wide', name: 'Wide' }] }
    const metadata = join(inbox, 'generate.json')
    await writeFile(metadata, JSON.stringify(receipt))
    const events = []
    const exchange = await createSourceWorkerExchange(app, evidence, (name, value) => events.push({ name, value }),
      { A5_SOURCE_RESPONSES: root })
    await assert.rejects(exchange(handoff), /does not match this exact request/)
    assert.equal(await readFile(owner, 'utf8'), original)
    receipt.requestSha256 = digest(await readFile(join(evidence, 'generate-request.json')))
    await writeFile(metadata, JSON.stringify(receipt))
    assert.deepEqual(await exchange(handoff), receipt.variants)
    assert.equal(await readFile(owner, 'utf8'), changed)
    assert.equal(git('diff', '--cached'), '')
    assert.equal(events.at(-1).value.requestSha256, receipt.requestSha256)
    assert.equal(events.at(-1).value.patchSha256, digest(patch))
    assert.equal(await readFile(join(evidence, 'generate-response.diff'), 'utf8'), patch)

    const remote = join(root, 'response-remote')
    const ref = 'refs/heads/experiment/a5-relay-fixture'
    const remoteGit = (...args) => git('-C', remote, ...args)
    await mkdir(remote)
    await cp(inbox, join(remote, 'responses', 'public-title'), { recursive: true })
    remoteGit('init', '-q', '-b', 'experiment/a5-relay-fixture')
    remoteGit('add', 'responses')
    remoteGit('-c', 'user.name=Inspector', '-c', 'user.email=inspector@example.invalid', 'commit', '-qm', 'response')
    await writeFile(owner, original)
    const remoteExchange = await createSourceWorkerExchange(app, evidence, (name, value) => events.push({ name, value }),
      { A5_SOURCE_RESPONSE_REMOTE: remote, A5_SOURCE_RESPONSE_REF: ref })
    assert.deepEqual(await remoteExchange(handoff), receipt.variants)
    assert.equal(await readFile(owner, 'utf8'), changed)
    assert.equal(events.at(-1).value.responseCommit, remoteGit('rev-parse', 'HEAD').trim())
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
