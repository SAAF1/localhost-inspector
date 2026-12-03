import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { transformSourceTags } from '../vite-source-tagger.mjs'
import { applyDirectSourceEdits } from '../source-direct-apply.mjs'
import { createFileSnapshot, listSnapshots, popAndRestoreSnapshot, verifyAndGuardSnapshot } from '../source-snapshots.mjs'
import { undoSnapshotWithAiFallback } from '../source-apply-worker.mjs'
import { applyTailwindTokens, tailwindUpdateForEdit } from '../tailwind-class-map.mjs'
import { sourceFixture, tailwindFixture } from './source-apply-fixture.mjs'

test('vite source tagger tags native JSX elements with exact file:line:col and skips React components', () => {
  const input = [
    'export function Card() {',
    '  return (',
    '    <div className="flex flex-row p-4 rounded-md">',
    '      <Button variant="primary">Save</Button>',
    '    </div>',
    '  )',
    '}',
  ].join('\n')
  const result = transformSourceTags(input, 'src/Card.tsx')
  assert.ok(result)
  assert.match(result.code, /<div data-inspector-source="src\/Card\.tsx:3:4" className=/)
  assert.doesNotMatch(result.code, /<Button data-inspector-source/)
})

test('direct Tailwind writer handles all 7 style categories and falls back cleanly on dynamic className', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'li-direct-'))
  const stateDir = join(dir, '.state')
  const repoDir = join(dir, 'app')
  try {
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await tailwindFixture(repoDir)
    const file = join(repoDir, 'src/Card.tsx')
    const initial = [
      'export function Card({ active }: { active: boolean }) {',
      '  return (',
      '    <div className="flex flex-row gap-2 p-4 rounded-md opacity-100 bg-white border border-gray-200 text-sm font-normal text-gray-900">',
      '      <button className={active ? "p-4" : "p-2"}>Upgrade</button>',
      '    </div>',
      '  )',
      '}',
    ].join('\n')
    await writeFile(file, initial, 'utf8')

    const edits = [
      { id: 'e1', route: '/', property: 'flex-direction', before: 'row', requested: 'column', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e2', route: '/', property: 'gap', before: '8px', requested: '16px', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e3', route: '/', property: 'padding', before: '16px', requested: '24px', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e4', route: '/', property: 'border-radius', before: '6px', requested: '12px', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e5', route: '/', property: 'opacity', before: '1', requested: '0.8', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e6', route: '/', property: 'background-color', before: '#ffffff', requested: 'rgb(248, 250, 252)', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e7', route: '/', property: 'border-width', before: '1px', requested: '2px', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e8', route: '/', property: 'font-size', before: '14px', requested: '18px', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e9', route: '/', property: 'font-weight', before: '400', requested: '600', sourceLocation: 'src/Card.tsx:3:4' },
      { id: 'e10', route: '/', property: 'padding', before: '16px', requested: '20px', sourceLocation: 'src/Card.tsx:4:6' },
    ]

    const result = await applyDirectSourceEdits(repoDir, edits, { stateDir, bindingId: 'b1' })
    assert.equal(result.applied.length, 9)
    assert.equal(result.fallback.length, 1)
    assert.equal(result.fallback[0].edit.id, 'e10')
    assert.equal(result.fallback[0].reason, 'dynamic-classname-expression')
    assert.ok(result.snapshotId)

    const updated = await readFile(file, 'utf8')
    assert.match(updated, /flex-col/)
    assert.match(updated, /gap-4/)
    assert.match(updated, /p-6/)
    assert.match(updated, /rounded-xl/)
    assert.match(updated, /opacity-80/)
    assert.match(updated, /bg-\[#f8fafc\]/)
    assert.match(updated, /border-2/)
    assert.match(updated, /text-lg/)
    assert.match(updated, /font-semibold/)

    // Simulate a separate Opus edit on line 4 ("Upgrade" -> "Subscribe")
    const withOpusEdit = updated.replace('Upgrade', 'Subscribe')
    await writeFile(file, withOpusEdit, 'utf8')

    // Undo should reverse the Inspector style edit while preserving Opus's label edit!
    const undo = await popAndRestoreSnapshot(stateDir, 'b1', repoDir, result.snapshotId)
    assert.deepEqual(undo.restoredFiles, ['src/Card.tsx'])
    const afterUndo = await readFile(file, 'utf8')
    assert.match(afterUndo, /flex-row gap-2 p-4 rounded-md/)
    assert.match(afterUndo, /Subscribe/)
    assert.doesNotMatch(afterUndo, /Upgrade/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('syntax guard auto-reverts broken JSX immediately', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'li-guard-'))
  const stateDir = join(dir, '.state')
  const repoDir = join(dir, 'app')
  try {
    await mkdir(join(repoDir, 'src'), { recursive: true })
    const file = join(repoDir, 'src/Broken.tsx')
    const valid = 'export const Box = () => <div className="p-4">Hi</div>\n'
    await writeFile(file, valid, 'utf8')
    const snapshot = await createFileSnapshot(stateDir, 'b2', repoDir, ['src/Broken.tsx'], { label: 'test' })
    await writeFile(file, 'export const Box = () => <div className="p-4">Hi</div\n', 'utf8')
    const check = await verifyAndGuardSnapshot(repoDir, snapshot)
    assert.equal(check.ok, false)
    assert.equal(check.reverted, true)
    assert.equal(await readFile(file, 'utf8'), valid)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('applyDirectSourceEdits requires exact column match when a column is supplied', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'li-exact-col-'))
  const repoDir = join(dir, 'app')
  const stateDir = join(dir, 'state')
  try {
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await tailwindFixture(repoDir)
    await mkdir(stateDir, { recursive: true })
    const original = 'export const Tile = () => (\n  <aside className="p-2">Other</aside>\n)\n'
    await writeFile(join(repoDir, 'src/Tile.tsx'), original, 'utf8')
    const result = await applyDirectSourceEdits(repoDir, [{
      id: 'col-mismatch',
      property: 'padding',
      before: '8px',
      requested: '24px',
      sourceLocation: 'src/Tile.tsx:2:99',
    }], { stateDir, bindingId: 'b-col' })
    assert.deepEqual(result.applied, [])
    assert.equal(result.fallback[0].reason, 'jsx-element-not-found')
    assert.equal(await readFile(join(repoDir, 'src/Tile.tsx'), 'utf8'), original)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('source Undo keeps the snapshot and later edits intact on a conflict', async t => {
  const { dir, stateDir, binding, file, original } = await sourceFixture(t)
  const { snapshotId } = await applyDirectSourceEdits(dir, [
    { id: 'p', property: 'padding', requested: '20px', sourceLocation: 'Card.tsx:1' },
  ], { stateDir, bindingId: binding.id })
  const later = original.replace('p-4', 'p-8')
  await writeFile(file, later)
  await assert.rejects(undoSnapshotWithAiFallback(stateDir, binding.id, dir, snapshotId), /Cannot safely undo/)
  assert.equal(await readFile(file, 'utf8'), later)
  assert.deepEqual((await listSnapshots(stateDir, binding.id)).map(item => item.id), [snapshotId])
})

test('background rewrites preserve image, layout, and variant utilities, and opacity retains precision', () => {
  const keep = 'bg-[url(/cover.png)] bg-gradient-to-r bg-cover bg-center bg-no-repeat bg-[length:4px] hover:bg-white'
  const update = tailwindUpdateForEdit({ property: 'background-color', requested: '#abcdef' })
  assert.equal(applyTailwindTokens(keep + ' bg-white bg-red-500/50', [update]), keep + ' bg-[#abcdef]')
  assert.equal(tailwindUpdateForEdit({ property: 'opacity', requested: '0.951' }).add, 'opacity-[0.951]')
  assert.equal(tailwindUpdateForEdit({ property: 'opacity', requested: '0.95' }).add, 'opacity-95')
  assert.equal(tailwindUpdateForEdit({ property: 'background-color', requested: '#abcdef',
    pendingColor: { name: '--new-color', value: '#abcdef' } }), null)
})

test('a syntax-rejected direct write restores the source and removes its temporary snapshot', async t => {
  const { dir, stateDir, binding, original, file } = await sourceFixture(t)
  const result = await applyDirectSourceEdits(dir, [
    { id: 'bad', property: 'font-size', requested: '"invalid"', sourceLocation: 'Card.tsx:1' },
  ], { stateDir, bindingId: binding.id })
  assert.equal(result.reverted, true)
  assert.match(result.error, /Syntax error/)
  assert.deepEqual(result.applied, [])
  assert.equal(await readFile(file, 'utf8'), original)
  assert.deepEqual(JSON.parse(await readFile(join(stateDir, 'binding-snapshots.json'), 'utf8')), [])
})

test('MUI and hybrid sx targets retain their exact source and create no snapshot', async t => {
  const { dir, file, stateDir, binding } = await sourceFixture(t)
  const pkg = join(dir, 'package.json')
  const dependencies = { '@mui/material': '^7.0.0' }
  await writeFile(pkg, JSON.stringify({ dependencies }))
  const original = Buffer.from('export const Card = () => <div data-inspector-source="Card.tsx:1" className="card" sx={{ p: 2 }} />\n')
  await writeFile(file, original)
  const edit = { id: 'pad', property: 'padding', requested: '24px', sourceLocation: 'Card.tsx:1' }
  async function check(source, reason) {
    const before = await readFile(join(dir, source))
    const change = { ...edit, sourceLocation: source + ':1' }
    const result = await applyDirectSourceEdits(dir, [change], { stateDir, bindingId: binding.id })
    assert.deepEqual(result, { applied: [], fallback: [{ edit: change, reason }], snapshotId: null })
    assert.deepEqual(await readFile(join(dir, source)), before)
    await assert.rejects(readFile(join(stateDir, binding.id + '-snapshots.json')), { code: 'ENOENT' })
  }
  await check('Card.tsx', 'styling-not-tailwind')
  dependencies.tailwindcss = '^4.0.0'
  await writeFile(pkg, JSON.stringify({ dependencies }))
  await check('Card.tsx', 'jsx-sx-attribute')
  await mkdir(join(dir, 'packages/ui'), { recursive: true })
  await writeFile(join(dir, 'packages/ui/Card.tsx'), 'export const Card = () => <div />')
  await check('packages/ui/Card.tsx', 'shared-ui-primitive')
  await mkdir(join(dir, 'apps/dashboard'), { recursive: true })
  await writeFile(join(dir, 'apps/dashboard/package.json'), JSON.stringify({ dependencies: { '@mui/material': '^7' } }))
  await writeFile(join(dir, 'apps/dashboard/Card.tsx'), 'export const Card = () => <div className="card" />')
  await check('apps/dashboard/Card.tsx', 'styling-not-tailwind')
})
