import assert from 'node:assert/strict'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { currentSourceBasis, requireSourceBasis } from '../source-basis.mjs'
import { createProposal } from '../scripts/proposal.mjs'
import { git } from '../scripts/proposal-source.mjs'

function fixture(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'inspector-source-links-')))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const root = join(parent, 'project')
  mkdirSync(join(root, 'assets'), { recursive: true })
  writeFileSync(join(root, 'assets/card.js'), "export const label = 'same'\n")
  git(root, ['init', '--quiet'])
  return { parent, root }
}

test('tracked directory aliases bind to canonical Git contents and preserve ordinary file links', t => {
  const { parent, root } = fixture(t)
  symlinkSync('assets', join(root, 'public-media'), 'dir')
  symlinkSync('assets', join(root, 'theme-media'), 'dir')
  symlinkSync('assets/card.js', join(root, 'direct-card.js'), 'file')
  writeFileSync(join(root, '.gitignore'), '*.generated\n')
  mkdirSync(join(root, 'another-assets'))
  writeFileSync(join(root, 'another-assets/card.js'), readFileSync(join(root, 'assets/card.js')))
  git(root, ['add', '.'])
  const index = readFileSync(join(root, '.git/index'))
  const start = currentSourceBasis(root)
  assert.deepEqual(requireSourceBasis(start), start)
  writeFileSync(join(root, 'assets/ignored.generated'), 'outside verification input')
  assert.deepEqual(currentSourceBasis(root), start)
  const { appRoot } = createProposal(root, join(parent, 'proposal'))
  assert.ok(lstatSync(join(appRoot, 'public-media')).isSymbolicLink())
  assert.equal(readFileSync(join(appRoot, 'theme-media/card.js'), 'utf8'), readFileSync(join(appRoot, 'direct-card.js'), 'utf8'))
  const candidate = currentSourceBasis(appRoot, { originalRoot: root })
  writeFileSync(join(appRoot, 'assets/card.js'), "export const label = 'candidate dirty change'\n")
  assert.throws(() => requireSourceBasis(candidate), { code: 'STALE_SOURCE' })
  assert.deepEqual(requireSourceBasis(start), start)
  writeFileSync(join(root, 'public-media/card.js'), "export const label = 'original dirty change'\n")
  assert.throws(() => requireSourceBasis(start), { code: 'STALE_SOURCE' })
  writeFileSync(join(root, 'assets/card.js'), readFileSync(join(root, 'another-assets/card.js')))
  const restored = currentSourceBasis(root)
  rmSync(join(root, 'public-media'))
  symlinkSync('another-assets', join(root, 'public-media'), 'dir')
  assert.equal(readFileSync(join(root, 'public-media/card.js'), 'utf8'), "export const label = 'same'\n")
  assert.throws(() => requireSourceBasis(restored), { code: 'STALE_SOURCE' })
  assert.ok(readFileSync(join(root, '.git/index')).equals(index))
})

test('directory alias capture refuses external and recursive graphs without traversing them', t => {
  const { parent, root } = fixture(t)
  const link = join(root, 'dir-link')
  const outside = join(parent, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'outside.js'), 'unrelated checkout\n')
  symlinkSync('../outside', link, 'dir')
  git(root, ['add', '.'])
  assert.throws(() => currentSourceBasis(root), /External project link: dir-link/)
  rmSync(link)
  symlinkSync('dir-link', link, 'dir')
  assert.throws(() => currentSourceBasis(root), { code: 'ELOOP' })
  rmSync(link)
  symlinkSync('.', link, 'dir')
  assert.throws(() => currentSourceBasis(root), /Cyclic project directory link: dir-link/)
  rmSync(link)
  mkdirSync(join(root, 'other'))
  writeFileSync(join(root, 'other/card.js'), 'different canonical subtree\n')
  symlinkSync('../other', join(root, 'assets/reroute'), 'dir')
  symlinkSync('../assets', join(root, 'other/reroute'), 'dir')
  assert.throws(() => currentSourceBasis(root), /Cyclic project directory link/)
})

test('directory aliases use explicitly covered artifacts without including ignored or excluded targets', t => {
  const { root } = fixture(t)
  writeFileSync(join(root, '.gitignore'), 'dist/\ngenerated/\n')
  mkdirSync(join(root, 'dist/physical'), { recursive: true })
  mkdirSync(join(root, 'generated'))
  const built = join(root, 'dist/physical/output.js')
  writeFileSync(built, 'compiled once\n')
  writeFileSync(join(root, 'generated/environment.js'), 'outside chosen build scope\n')
  symlinkSync('physical', join(root, 'dist/aliased'), 'dir')
  const source = currentSourceBasis(root)
  const proof = currentSourceBasis(root, { artifactPaths: ['dist'] })
  writeFileSync(built, 'compiled changed\n')
  assert.deepEqual(requireSourceBasis(source), source)
  assert.throws(() => requireSourceBasis(proof), { code: 'STALE_SOURCE' })
  assert.throws(() => currentSourceBasis(root, { artifactPaths: ['dist/aliased'] }), /Expected a local verification artifact/)
  symlinkSync('../generated', join(root, 'dist/uncovered'), 'dir')
  assert.throws(() => currentSourceBasis(root, { artifactPaths: ['dist'] }), /outside the verified source and artifacts/)
  assert.doesNotThrow(() => currentSourceBasis(root, { artifactPaths: ['dist', 'generated'] }))
  assert.throws(() => currentSourceBasis(root, { artifactPaths: ['dist'], exclude: join(root, 'generated') }), /Unsafe project directory link/)
})
