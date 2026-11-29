import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFixture, snap } from './fixture.mjs'
import { buttonKey } from './attach-button-bridge.mjs'

const startSprint = target => target.getByRole('button', { name: 'Start Sprint', exact: true })
const addGoal = target => target.getByRole('button', { name: 'Add', exact: true })
const sizeMarker = 'data-inspector-button-size'
const sizeView = locator => locator.evaluate(node => {
  const { paddingTop, paddingBottom, paddingLeft, paddingRight, fontSize, borderRadius } = getComputedStyle(node)
  const size = ['Small', 'Medium', 'Large'].find(size => node.classList.contains('MuiButton-size' + size))
  return { tag: node.localName, size, paddingTop, paddingBottom, paddingLeft, paddingRight, fontSize, borderRadius }
})
export async function setupButtonView(target) {
  await target.getByRole('heading', { name: 'New Sprint', exact: true }).waitFor()
  return { target: await sizeView(startSprint(target)), peer: await sizeView(addGoal(target)) }
}

export async function verifyButtonSize({ page, panel, journal, waitFor, dir, baseline, fixture, record }) {
  const frame = page.frameLocator('#app-preview')
  const target = startSprint(frame)
  const peer = addGoal(frame)
  assert.deepEqual(await setupButtonView(frame), baseline)
  assert.equal(await target.getAttribute('data-inspector-target'), buttonKey)
  assert.equal(await target.getAttribute(sizeMarker), 'default')
  assert.equal(await peer.getAttribute(sizeMarker), null)
  assert.deepEqual(await readFixture(frame), fixture)
  assert.equal(journal().length, 0)
  await snap(page, join(dir, '01-button-parity.png'))
  record('B-prop empty parity with genuine MUI Button and unaffected Add control', { ...baseline, storageUnchanged: true })

  let acknowledged = false
  async function choose(label) {
    await target.click({ modifiers: ['Meta'] })
    await panel('#design-tab')
    const shown = await panel('#control-button-size', '', false)
    if (!acknowledged) {
      record('B-prop installed Button Size control shown', { initialControlValue: shown })
      acknowledged = true
    }
    await panel('#control-button-size')
    await panel('[role="menuitemradio"]', label)
  }
  await choose('Icon')
  const feedback = await panel('#status', 'did not confirm its new Size', false)
  assert.deepEqual(await setupButtonView(frame), baseline)
  assert.deepEqual(await readFixture(frame), fixture)
  assert.equal(journal().length, 0)
  await snap(page, join(dir, '02-unsupported-icon.png'))
  record('B-prop unmapped Icon refused without mutation', { feedback, storageUnchanged: true, journal: 0 })

  async function edit(label, requested) {
    await choose(label)
    await waitFor(async () => (await target.getAttribute(sizeMarker)) === requested &&
      (await sizeView(target)).size === label, 'MUI did not render its public Size ' + label, 8000)
    const operation = await waitFor(() => journal().find(op => op.changes.some(change =>
      change.property === 'button-size' && change.requested === requested)), 'Button Size handoff missing', 8000)
    assert.equal(journal().length, 1)
    assert.deepEqual(await sizeView(peer), baseline.peer)
    assert.deepEqual(await readFixture(frame), fixture)
    const actual = await sizeView(target)
    assert.notEqual(actual.fontSize + actual.paddingTop, baseline.target.fontSize + baseline.target.paddingTop)
    await snap(page, join(dir, '03-button-' + requested + '-saved.png'))
    record('B-prop MUI Size ' + label + ' committed and protected peer unchanged', {
      actual, protectedPeer: baseline.peer, change: operation.changes.map(
        ({ property, before, observed, component, restore }) => ({ property, before, observed, component, restore })),
    })
    return operation
  }
  async function undo(label) {
    await panel('#edits-tab')
    await panel('#undo')
    await waitFor(async () => (await target.getAttribute(sizeMarker)) === 'default' && journal().length === 0,
      'Real Button Size Undo failed', 8000)
    assert.deepEqual(await setupButtonView(frame), baseline)
    assert.deepEqual(await readFixture(frame), fixture)
    await snap(page, join(dir, '04-button-' + label + '-undone.png'))
    record('B-prop Button Size Undo restored ordinary baseline', { after: label, journal: 0, storageUnchanged: true })
  }
  await edit('Large', 'lg')
  await undo('large')
  await edit('Small', 'sm')
  await undo('small')

  await target.focus()
  await target.press('Enter')
  const warning = 'Please add at least one goal before starting a sprint.'
  await frame.getByText(warning, { exact: true }).waitFor()
  assert.deepEqual(await readFixture(frame), fixture)
  assert.equal(journal().length, 0)
  record('B-prop existing keyboard activation and validation still work', { warning, storageUnchanged: true })

  const savedForReturn = await edit('Small', 'sm')
  await page.reload()
  assert.deepEqual(await setupButtonView(frame), baseline)
  assert.equal(await target.getAttribute(sizeMarker), 'default')
  assert.deepEqual(await readFixture(frame), fixture)
  assert.ok(journal().some(operation => operation.id === savedForReturn.id))
  await snap(page, join(dir, '05-button-session-ended.png'))
  record('B-prop documented reload boundary', { activePreviewReset: true, journalIntentRetained: true, storageUnchanged: true })
}
