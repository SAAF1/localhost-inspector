import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../extension/authored-preview.js', import.meta.url), 'utf8')
const destination = await readFile(new URL('../extension/edit-destination.js', import.meta.url), 'utf8')
const authoredOwner = { sourceRoot: 'root', file: 'src/Card.tsx', site: 'owner', revision: 'original' }
const property = 'border-radius'
const edit = (id, before, requested) => ({ id, before, requested, observed: requested, property, authoredOwner })

function preview() {
  const first = { isConnected: true, value: '6px' }
  const second = { isConnected: true, value: '6px' }
  let members = [first, second]
  let revision = authoredOwner.revision
  let baseline = '6px'
  let now = 0
  const resolve = owner => !members.length ? { status: 'unmounted' } :
    owner.revision !== revision ? { status: 'stale' } : { status: 'supported', owner, members }
  const ui = { onlookPreview: {
    resolve,
    project(_doc, edits) {
      const next = edits.findLast(item => resolve(item.authoredOwner).status === 'supported')
      for (const node of members) node.value = next?.requested ?? baseline
      return edits.map(item => resolve(item.authoredOwner))
    },
  } }
  vm.runInNewContext(source, {
    document: {}, window: { LocalhostInspector: ui },
    getComputedStyle: node => ({ getPropertyValue: () => node.value }),
    performance: { now: () => now += 700 }, setTimeout,
  })
  return { first, second, scope: () => resolve(authoredOwner), engine: ui.createAuthoredPreview(),
    replace(nodes, ownerRevision = revision) { members = nodes; revision = ownerRevision },
    updateBaseline(value) { baseline = value; for (const node of members) node.value = value },
  }
}

test('a failed shared save restores the prior ledger projection and an old acknowledgment cannot publish', async () => {
  const fixture = preview()
  const v1 = edit('original-v1', '6px', '10px')
  const v2 = edit('attempted-v2', '10px', '14px')
  await fixture.engine.restore([v1], () => true)
  await assert.rejects(fixture.engine.commit(v2, fixture.scope(), () => true, async () => {
    assert.equal(fixture.first.value, '14px')
    assert.equal(fixture.second.value, '14px')
    throw Error('Save rejected')
  }), /Save rejected/)
  assert.equal(fixture.first.value, '10px')
  assert.equal(fixture.second.value, '10px')
  let current = true
  const result = await fixture.engine.commit(v2, fixture.scope(), () => current, async () => {
    fixture.engine.clear()
    fixture.replace([{ isConnected: true, value: '6px' }])
    current = false
    return { revision: 2 }
  })
  assert.equal(result, null)
  assert.equal(fixture.engine.projected(v2.id), false)
})

test('original shared IDs survive revalidation, and a changed baseline conflicts without moving the edit', async () => {
  const fixture = preview()
  const records = [edit('original-v1', '6px', '10px'), edit('original-v2', '10px', '14px')]
  await fixture.engine.restore(records, () => true)
  assert.equal(fixture.first.value, '14px')
  fixture.engine.clear()
  assert.equal(fixture.first.value, '6px')
  await fixture.engine.restore(records, () => true)
  assert.deepEqual(records.map(record => record.id), ['original-v1', 'original-v2'])
  assert.equal(fixture.engine.projected(records[1].id), true)
  fixture.updateBaseline('8px')
  fixture.engine.invalidateSource()
  await fixture.engine.restore(records, () => true)
  assert.equal(fixture.first.value, '8px')
  assert.equal(fixture.engine.hasConflict, true)
  assert.equal(fixture.engine.projected(records[1].id), false)
})

test('rebinding a compatible native baseline keeps both saved IDs and cold Undo restores that new baseline', async () => {
  const fixture = preview()
  const records = [edit('original-v1', '6px', '10px'), edit('original-v2', '10px', '14px')]
  await fixture.engine.restore(records, () => true)
  const owner = { ...authoredOwner, revision: 'current' }
  fixture.replace([fixture.first, fixture.second], owner.revision)
  fixture.updateBaseline('8px')
  await fixture.engine.restore(records, () => true)
  assert.equal(fixture.first.value, '8px')
  assert.deepEqual(Array.from(fixture.engine.revalidationEdits(owner, property, records), record => record.id),
    ['original-v1', 'original-v2'])
  const rebound = records.map((record, index) => ({ ...record, authoredOwner: owner, before: index ? record.before : '8px' }))
  fixture.engine.clear()
  await fixture.engine.restore(rebound, () => true)
  assert.equal(fixture.first.value, '14px')
  assert.equal(fixture.engine.revalidationEdits(owner, property, rebound).length, 0)
  await fixture.engine.restore(rebound.slice(0, 1), () => true)
  assert.equal(fixture.first.value, '10px')
  await fixture.engine.restore([], () => true)
  assert.equal(fixture.first.value, '8px')
})

test('queried saved records reopen only from an app URL with the exact journal route identity', async () => {
  const ui = {}
  const origin = 'https://localhost'
  const native = ['/editor?record=saved-other', '/editor?record=saved-original']
  vm.runInNewContext(destination, {
    URL, location: { href: origin + '/home', origin }, window: { LocalhostInspector: ui },
    document: { querySelectorAll: () => native.map(path => ({ href: origin + path })) },
  })
  const reads = []
  const route = await ui.editRouteAddress('/editor?~self', path => {
    reads.push(path)
    return path === native[1] ? '/editor?~self' : '/editor?~other'
  }, () => true)
  assert.equal(route, native[1])
  assert.deepEqual(reads, native)
  assert.equal(await ui.editRouteAddress('/editor?~missing', () => '/editor?~different', () => true), null)
  assert.equal(await ui.editRouteAddress('//not-local.test/editor', () => '', () => true), null)
})
