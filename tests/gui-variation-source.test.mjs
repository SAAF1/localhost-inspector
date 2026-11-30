import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createGuiVariationSource } from '../scripts/flow/gui-variation-source.mjs'

test('Gui discard restores only the registered owner and refuses a newer same-file edit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'inspector-gui-source-'))
  const app = join(directory, 'nested')
  const owner = join(app, 'Button.tsx')
  const peer = join(app, 'peer.txt')
  const original = 'export const Button = () => <button>Save</button>\n'
  const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'pipe' })
  const choices = [{ id: 'light', name: 'Light' }, { id: 'strong', name: 'Strong' }]
  await mkdir(app)
  await writeFile(owner, original)
  await writeFile(peer, 'original peer')
  git('init', '-q')
  git('add', '--all')
  git('-c', 'user.name=Inspector', '-c', 'user.email=inspector@example.invalid', 'commit', '-qm', 'original')
  let handler
  const server = createServer((request, response) => handler(request, response))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  handler = createGuiVariationSource(app, directory, origin)
  const post = async (action, details = {}, requestOrigin = origin) => {
    const response = await fetch(origin, { method: 'POST', headers: { origin: requestOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...details }) })
    return { status: response.status, body: await response.json() }
  }
  try {
    const begin = { request: 'Show two treatments for Save', selection: { route: '/', tag: 'button', text: 'Save' } }
    assert.equal((await post('begin', begin, 'https://example.invalid')).status, 403)
    const { body: opened } = await post('begin', begin)
    assert.deepEqual(opened.handoff.productContext.selection, { route: '/', tag: 'button', text: 'Save', classes: '' })
    const { set } = opened
    const prepared = original.replace('<button>', `<button data-gui-variation="${set}" data-gui-variant="original">`)
    await writeFile(owner, prepared)
    const { body: published } = await post('publish', { set, alternatives: choices })
    assert.equal(published.owner, 'Button.tsx')
    await writeFile(peer, 'new unrelated peer')
    await writeFile(owner, prepared + '// new owner work\n')
    const conflict = await post('discard', { set })
    assert.equal(conflict.status, 409)
    assert.match(conflict.body.error, /changed after registration/)
    assert.equal(await readFile(owner, 'utf8'), prepared + '// new owner work\n')
    await writeFile(owner, prepared)
    const { body: discarded } = await post('discard', { set })
    assert.equal(discarded.discarded.set, set)
    assert.equal(await readFile(owner, 'utf8'), original)
    assert.equal(await readFile(peer, 'utf8'), 'new unrelated peer')

    await writeFile(peer, 'original peer')
    const { body: next } = await post('begin', begin)
    await writeFile(owner, prepared.replace(set, next.set))
    assert.equal((await post('publish', { set: next.set, alternatives: choices })).status, 200)
    const keep = await post('keep', { set: next.set, variant: 'light' })
    assert.match(keep.body.handoff.userRequest, /Keep "Light"/)
    assert.equal((await post('check-cleanup', { set: next.set })).status, 409)
    const accepted = original.replace('<button>', '<button title="Save">')
    await writeFile(owner, accepted)
    const { body: cleaned } = await post('check-cleanup', { set: next.set })
    assert.equal(cleaned.cleanup.variant.id, 'light')
    assert.equal(await readFile(owner, 'utf8'), accepted)
  } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})
