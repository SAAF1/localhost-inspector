import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { transformSourceTags } from '../vite-source-tagger.mjs'
import { applyDirectSourceEdits } from '../source-direct-apply.mjs'
import { createFileSnapshot, listSnapshots, popAndRestoreSnapshot, verifyAndGuardSnapshot } from '../source-snapshots.mjs'
import { buildFastApplyPrompt, createSourceApplyManager } from '../source-apply-worker.mjs'
import { variantJournal } from '../scripts/flow/variant-journal.mjs'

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

test('fast CLI prompt embeds exact file:line snippet and hybrid manager splits direct + background AI edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'li-worker-'))
  const stateDir = join(dir, '.state')
  const repoDir = join(dir, 'app')
  try {
    await mkdir(join(repoDir, 'src'), { recursive: true })
    const file = join(repoDir, 'src/Panel.tsx')
    await writeFile(file, [
      'export function Panel({ wide }: { wide: boolean }) {',
      '  return (',
      '    <section className="p-4">',
      '      <button className={wide ? "px-6" : "px-3"}>Go</button>',
      '    </section>',
      '  )',
      '}',
    ].join('\n'), 'utf8')

    const { prompt, hintedFiles } = await buildFastApplyPrompt(repoDir, [
      { id: 'ai-1', route: '/', property: 'padding-left', before: '12px', requested: '24px', sourceLocation: 'src/Panel.tsx:4:6' },
    ])
    assert.deepEqual(hintedFiles, ['src/Panel.tsx'])
    assert.match(prompt, /Exact source hint: src\/Panel\.tsx:4:6/)
    assert.match(prompt, /4:       <button className=/)

    const retired = []
    const manager = createSourceApplyManager({
      stateDir,
      onApplied: async (_binding, ids) => { retired.push(...ids) },
      cliRunner: async () => '{"appliedIds":["ai-1"],"skipped":[],"files":["src/Panel.tsx"]}',
    })
    const job = await manager.startApply({ id: 'b3', source: repoDir }, [
      { id: 'dir-1', route: '/', property: 'padding', before: '16px', requested: '32px', sourceLocation: 'src/Panel.tsx:3:4' },
      { id: 'ai-1', route: '/', property: 'padding-left', before: '12px', requested: '24px', sourceLocation: 'src/Panel.tsx:4:6' },
    ])
    assert.equal(job.status, 'applying')
    assert.deepEqual(job.directAppliedIds, ['dir-1'])
    assert.equal(job.queuedCount, 1)

    for (let i = 0; i < 20; i++) {
      if (manager.getStatus('b3').status !== 'applying') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    const done = manager.getStatus('b3')
    assert.equal(done.status, 'applied')
    assert.deepEqual(retired, ['dir-1', 'ai-1'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('inline text edit without sourceLocation finds file hint, records undoable history, and retires edit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'li-text-'))
  const stateDir = join(dir, '.state')
  const repoDir = join(dir, 'app')
  try {
    await mkdir(join(repoDir, 'src/components'), { recursive: true })
    const file = join(repoDir, 'src/components/Analytics.tsx')
    const initial = [
      'export function Analytics() {',
      '  return (',
      '    <section>',
      '      <p>Top sources driving traffic</p>',
      '    </section>',
      '  )',
      '}',
    ].join('\n')
    await writeFile(file, initial, 'utf8')

    const textEdit = {
      id: 'txt-1',
      route: '/',
      property: 'text',
      before: 'Top sources driving traffic',
      requested: 'Harry Potter',
      target: { kind: 'text', tag: 'div', slot: 'Text', id: null },
      component: { name: 'Text', prop: 'text' },
    }

    const { prompt, hintedFiles } = await buildFastApplyPrompt(repoDir, [textEdit])
    assert.deepEqual(hintedFiles, ['src/components/Analytics.tsx'])
    assert.match(prompt, /JSX text content/)
    assert.match(prompt, /Exact source hint: src\/components\/Analytics\.tsx:4/)
    assert.match(prompt, /Top sources driving traffic/)

    const retired = []
    const manager = createSourceApplyManager({
      stateDir,
      onApplied: async (_binding, ids) => { retired.push(...ids) },
      cliRunner: async () => {
        await writeFile(file, initial.replace('Top sources driving traffic', 'Harry Potter'), 'utf8')
        return JSON.stringify({ appliedIds: ['txt-1'], skipped: [], files: ['src/components/Analytics.tsx'] })
      },
    })

    const job = await manager.startApply({ id: 'b-text', source: repoDir }, [textEdit])
    assert.equal(job.status, 'applying')
    for (let i = 0; i < 20; i++) {
      if (manager.getStatus('b-text').status !== 'applying') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }

    const done = manager.getStatus('b-text')
    assert.equal(done.status, 'applied')
    assert.deepEqual(retired, ['txt-1'])
    assert.equal(done.snapshotIds.length, 1)

    const history = await listSnapshots(stateDir, 'b-text')
    assert.equal(history.length, 1)
    assert.deepEqual(history[0].editIds, ['txt-1'])
    assert.deepEqual(history[0].files, ['src/components/Analytics.tsx'])
    assert.equal(history[0].changes[0].property, 'text')
    assert.equal(history[0].changes[0].requested, 'Harry Potter')

    const undo = await popAndRestoreSnapshot(stateDir, 'b-text', repoDir, history[0].id)
    assert.deepEqual(undo.restoredFiles, ['src/components/Analytics.tsx'])
    assert.equal(await readFile(file, 'utf8'), initial)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('unhinted AI edit still records History entry and retires when CLI reports applied files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'li-unhinted-'))
  const stateDir = join(dir, '.state')
  const repoDir = join(dir, 'app')
  try {
    await mkdir(join(repoDir, 'src'), { recursive: true })
    const file = join(repoDir, 'src/Search.tsx')
    await writeFile(file, 'export const Search = () => <input placeholder="Find" />\n', 'utf8')

    const edit = {
      id: 'prop-1',
      route: '/apps',
      property: 'placeholder',
      before: 'Find',
      requested: 'Tan',
      target: { tag: 'input', slot: 'Search', id: null },
    }
    const retired = []
    const manager = createSourceApplyManager({
      stateDir,
      onApplied: async (_binding, ids) => { retired.push(...ids) },
      cliRunner: async () => {
        await writeFile(file, 'export const Search = () => <input placeholder="Tan" />\n', 'utf8')
        return JSON.stringify({ appliedIds: ['prop-1'], skipped: [], files: ['src/Search.tsx'] })
      },
    })

    await manager.startApply({ id: 'b-unhinted', source: repoDir }, [edit])
    for (let i = 0; i < 20; i++) {
      if (manager.getStatus('b-unhinted').status !== 'applying') break
      await new Promise(resolve => setTimeout(resolve, 20))
    }

    const done = manager.getStatus('b-unhinted')
    assert.equal(done.status, 'applied')
    assert.deepEqual(retired, ['prop-1'])
    const history = await listSnapshots(stateDir, 'b-unhinted')
    assert.equal(history.length, 1)
    assert.deepEqual(history[0].editIds, ['prop-1'])
    assert.deepEqual(history[0].files, ['src/Search.tsx'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('variantJournal retires applied edits even when seeded from edits.json before sqlite exists', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'li-seeded-'))
  const variantDir = join(dir, 'canvas')
  const repoDir = join(dir, 'app')
  try {
    await mkdir(variantDir, { recursive: true })
    await mkdir(join(repoDir, 'src'), { recursive: true })
    await writeFile(join(repoDir, 'src/Box.tsx'), 'export const Box = () => <div className="p-4">Hi</div>\n', 'utf8')
    await writeFile(join(variantDir, 'edits.json'), JSON.stringify({
      version: 1,
      revision: 3,
      edits: [{
        id: 'seed-1',
        route: '/',
        property: 'padding',
        before: '16px',
        requested: '24px',
        sourceLocation: 'src/Box.tsx:1:25',
      }],
    }), 'utf8')

    const journal = variantJournal(variantDir, 'original', { sourceRoot: repoDir })
    const result = await journal.handle({ type: 'applyToSource' })
    assert.equal(result.status, 'applied')
    assert.deepEqual(result.appliedIds, ['seed-1'])
    assert.equal(result.revision, 4)
    assert.equal(await journal.hasEdits(), false)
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
    assert.equal(result.fallback.length, 1)
    assert.equal(await readFile(join(repoDir, 'src/Tile.tsx'), 'utf8'), original)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
