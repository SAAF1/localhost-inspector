import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { sketchAssetStore, sketchStore } from '../scripts/flow/sketch-store.mjs'

const origin = 'http://127.0.0.1:5050'
async function request(store, method, url, name = '', type = 'image/png', body = '', from = origin) {
  const input = Object.assign(Readable.from([Buffer.from(body)]), { method, url, headers: { origin: from, 'content-type': type } })
  const result = {}
  await store(input, {
    writeHead(status, headers) { Object.assign(result, { status, headers }); return this },
    end(data) { result.body = data && Buffer.from(data).toString() },
  }, origin, name)
  return result
}
async function directory(t) {
  const root = await mkdtemp(join(tmpdir(), 'sketch-photos-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('mip reads fall back to the exact original until a WebP is atomically published', async t => {
  const root = await directory(t)
  const store = sketchAssetStore(root)
  const upload = await request(store, 'POST', '/sketch-assets', '', 'image/png', 'original')
  const { asset } = JSON.parse(upload.body)
  const url = '/sketch-assets/' + asset
  const small = () => request(store, 'GET', url + '?mip=512', asset)
  const publish = body => request(store, 'POST', '/sketch-assets?mipFor=' + asset, '', 'image/webp', body)
  const fallback = await small()
  assert.equal(fallback.body, 'original')
  assert.equal(fallback.headers['content-type'], 'image/png')
  assert.doesNotMatch(fallback.headers['cache-control'], /immutable/)
  assert.equal((await publish('first')).status, 200)
  const mip = await small()
  assert.equal(mip.headers['content-type'], 'image/webp')
  assert.equal(mip.body, 'first')
  const mipFile = join(root, 'sketch-assets/.mips', asset.replace(/\.png$/, '.webp'))
  await link(mipFile, join(root, 'previous'))
  assert.equal((await publish('second')).status, 200)
  assert.equal(await readFile(join(root, 'previous'), 'utf8'), 'first')
  assert.equal((await small()).body, 'second')
  assert.equal((await request(store, 'GET', url, asset)).body, 'original')
})

test('sidecars require a local WebP upload and a valid existing original', async t => {
  const store = sketchAssetStore(await directory(t))
  const asset = randomUUID() + '.jpg'
  const post = (name, type = 'image/webp', from = origin) =>
    request(store, 'POST', '/sketch-assets?mipFor=' + encodeURIComponent(name), '', type, 'bytes', from)
  assert.equal((await post('../' + asset)).status, 400)
  assert.equal((await post('')).status, 400)
  assert.equal((await post(asset, 'image/png')).status, 415)
  assert.equal((await post(asset, 'image/webp', 'https://example.org')).status, 403)
  assert.equal((await post(asset)).status, 404)
  assert.equal((await request(store, 'GET', '/sketch-assets/', '.mips/' + asset)).status, 404)
})

test('revision replacement preserves the old file and rejects a stale writer', async t => {
  const root = await directory(t)
  const store = sketchStore(root)
  const put = revision => request(store, 'PUT', '/sketches.json', '', 'application/json', JSON.stringify({ version: 1, revision, objects: [] }))
  assert.equal((await put(0)).status, 200)
  await link(join(root, 'sketches.json'), join(root, 'previous'))
  assert.deepEqual((await Promise.all([put(1), put(1)])).map(result => result.status).sort(), [200, 409])
  assert.equal(JSON.parse(await readFile(join(root, 'previous'))).revision, 1)
  assert.equal(JSON.parse(await readFile(join(root, 'sketches.json'))).revision, 2)
})

test('symlinked thumbnail directories and files outside sketch-assets are rejected with 403', async t => {
  const root = await directory(t)
  const outside = await directory(t)
  const store = sketchAssetStore(root)
  const upload = await request(store, 'POST', '/sketch-assets', '', 'image/png', 'original')
  const { asset } = JSON.parse(upload.body)
  await writeFile(join(outside, 'secret.txt'), 'secret')
  await symlink(outside, join(root, 'sketch-assets/.mips'))
  assert.equal((await request(store, 'POST', '/sketch-assets?mipFor=' + asset, '', 'image/webp', 'evil')).status, 403)
  assert.equal((await request(store, 'GET', '/sketch-assets/' + asset + '?mip=512', asset)).status, 403)
  await rm(join(root, 'sketch-assets/.mips'))
  await mkdir(join(root, 'sketch-assets/.mips'), { recursive: true })
  await symlink(join(outside, 'secret.txt'), join(root, 'sketch-assets/.mips', asset.replace(/\.png$/, '.webp')))
  assert.equal((await request(store, 'GET', '/sketch-assets/' + asset + '?mip=512', asset)).status, 403)
})
