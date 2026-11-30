import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { onlookSourceKey, planOnlookRadius, prepareOnlook, requalifyOnlookRadius } from '../integrations/onlook-v1/index.mjs'
import { onlookRenderSites } from '../integrations/onlook-v1/prepare.mjs'
import { writeOnlookRadius } from '../integrations/onlook-v1/source-write.mjs'

const text = `export function App({ items }) {
  return items.map(item => <section key={item.id} className='rounded-lg  border hover:bg-blue-300'>
    <div className={item.ready ? 'rounded-md' : 'rounded-lg'} />
    <div className='rounded-lg dark:rounded-sm' />
    <input {...item.props} className='rounded-lg' />
    <div style={{ borderRadius: 6 }} className='rounded-lg' />
    <span className='rounded-lg border' />
  </section>)
}
`
const file = 'src/App.tsx'
const sourceRoot = onlookSourceKey('/example/app')
const request = (authoredOwner, requested = '23px') => ({ authoredOwner, property: 'border-radius', requested })
const expected = text.replace('rounded-lg  border', 'rounded-[23px]  border')

test('maps the JSX opening once and plans a lossless one-utility source change', () => {
  const prepared = prepareOnlook(text, file, sourceRoot)
  const [owner, ...others] = prepared.sites
  assert.equal(prepared.sites.length, 6)
  assert.equal(new Set(prepared.sites.map(({ owner }) => owner.site)).size, 6)
  assert.equal(owner.reason, undefined)
  assert.ok(others.slice(0, 4).every(({ reason }) => reason))
  assert.equal(others[4].reason, undefined)
  assert.notEqual(prepareOnlook(text, file, onlookSourceKey('/another/app')).sites[0].owner.site, owner.owner.site)

  const output = prepared.code.toString()
  let reversed = output
  for (const { insertion } of [...prepared.sites].reverse()) {
    const start = insertion.start + prepared.sites.filter(site => site.insertion.start < insertion.start)
      .reduce((total, site) => total + site.insertion.value.length, 0)
    assert.equal(reversed.slice(start, start + insertion.value.length), insertion.value)
    reversed = reversed.slice(0, start) + reversed.slice(start + insertion.value.length)
  }
  assert.equal(reversed, text)
  assert.equal(planOnlookRadius(text, request(owner.owner)).generated, expected)
  assert.equal(planOnlookRadius(text, request(owner.owner, '0.0px')).afterClass, 'rounded-none')
  assert.throws(() => planOnlookRadius(text, request(owner.owner, '1rem')), /0 to 999.999px/)
  for (const unsupported of others.slice(0, 4)) {
    assert.throws(() => planOnlookRadius(text, request(unsupported.owner)), { message: unsupported.reason })
  }
})

test('re-proves a changed controlling radius and refuses other source drift', () => {
  const [{ owner }] = prepareOnlook(text, file, sourceRoot).sites
  const incoming = text.replace('rounded-lg  border', 'rounded-[8px]  border')
  const current = requalifyOnlookRadius(incoming, owner)
  assert.equal(current.site, owner.site)
  assert.notEqual(current.revision, owner.revision)
  assert.equal(current.utility, 'rounded-[8px]')
  assert.throws(() => planOnlookRadius(incoming, request(owner)), /owner changed/)
  assert.equal(planOnlookRadius(incoming, request(current)).generated, expected)
  const incompatible = incoming.replace('rounded-[8px]  border', 'rounded-t-[8px]  border')
  assert.throws(() => requalifyOnlookRadius(incompatible, owner), /unqualified/)
  assert.throws(() => requalifyOnlookRadius(incoming + '// other change', owner), /owner changed/)
})

test('prepares only a verified project and surfaces denied bytes before retrying the same request', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-onlook-')))
  t.after(() => rm(root, { force: true, recursive: true }))
  const install = join(root, 'node_modules/tailwindcss')
  const sourcePath = join(root, file)
  await mkdir(install, { recursive: true })
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'package.json'), JSON.stringify({ dependencies: { tailwindcss: '^4.0.0' } }))
  await writeFile(sourcePath, text)
  const version = version => writeFile(join(install, 'package.json'), JSON.stringify({ name: 'tailwindcss', version }))
  await version('3.5.0')
  assert.equal(onlookRenderSites(root).transform.handler(text, sourcePath), undefined)
  await version('4.2.0')
  assert.equal(onlookRenderSites(root, { enabled: false }).transform.handler(text, sourcePath), undefined)
  const prepared = onlookRenderSites(root).transform.handler(text, sourcePath)
  assert.match(prepared.code, /data-li-onlook-source=/)
  assert.ok(prepared.map.mappings)
  assert.equal(await readFile(sourcePath, 'utf8'), text)
  assert.equal(onlookRenderSites(root).transform.handler(text + ' ', sourcePath), undefined)

  const [{ owner }] = prepareOnlook(text, file, onlookSourceKey(root)).sites
  const pending = { sourceRoot: root, expectedBasis: Symbol('original-basis'), change: request(owner) }
  let attempts = 0
  // The wrapper must invoke the authority's admission callback and surface a
  // failure thrown by the real filesystem call. W1 tests the guard separately.
  async function authority({ sourceRoot, expectedBasis, admit }) {
    assert.equal(sourceRoot, root)
    assert.equal(expectedBasis, pending.expectedBasis)
    const { path, before, after } = admit()
    assert.equal(path, file)
    assert.deepEqual(before, Buffer.from(text))
    attempts++
    await writeFile(join(sourceRoot, path), after)
    return { path }
  }
  if (process.getuid?.() !== 0) {
    await chmod(sourcePath, 0o444)
    try {
      await assert.rejects(writeOnlookRadius(pending, authority), { code: 'EACCES' })
      assert.equal(attempts, 1)
      assert.equal(await readFile(sourcePath, 'utf8'), text)
    } finally {
      await chmod(sourcePath, 0o644)
    }
  }
  const beforeRetry = attempts
  const result = await writeOnlookRadius(pending, authority)
  assert.equal(attempts, beforeRetry + 1)
  assert.equal(result.path, file)
  assert.equal(result.afterClass, 'rounded-[23px]')
  assert.equal(await readFile(sourcePath, 'utf8'), expected)
})
