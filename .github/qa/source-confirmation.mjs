import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const hash = value => createHash('sha256').update(value).digest('hex')
const cssRadii = loc => loc.evaluateAll(elements => elements.map(node => getComputedStyle(node).borderRadius))

async function createNote(ordinary, title, tag) {
  await ordinary.getByRole('button', { name: 'Add Note', exact: true }).click()
  await ordinary.getByPlaceholder('Title', { exact: true }).fill(title)
  await ordinary.getByPlaceholder('Take a note...').fill('Ordinary source review')
  const input = ordinary.getByPlaceholder('Add tag and press Enter')
  await input.fill(tag)
  await input.press('Enter')
  await ordinary.getByRole('button', { name: 'Save Note', exact: true }).click()
}

export async function verifySourceFlow({ page, origin, checkout, edit, journal, record, until, trackPort }) {
  const git = async (...args) => (await exec('git', ['-C', checkout, ...args])).stdout
  assert.equal(await git('status', '--porcelain=v1', '--untracked-files=all'), '')
  await page.getByRole('button', { name: 'Review shared edits', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Review shared source edits', exact: true })
  const pending = dialog.getByRole('combobox')
  await until(async () => (await pending.inputValue()) === edit.id, 'The review dialog did not show the saved operation')
  record('source-review-start', { operation: hash(edit.id), actualPendingRow: true, sourceClean: true })
  await dialog.getByRole('button', { name: 'Apply to source and prepare review', exact: true }).click()
  const link = dialog.getByRole('link', { name: 'Open ordinary app', exact: true })
  const result = await until(async () => {
    if (await link.isVisible()) return { ready: true }
    const status = (await dialog.getByRole('status').textContent())?.trim()
    return status && !status.startsWith('Checking') && { ready: false, status }
  }, 'The ordinary review link did not become available', 120000)
  if (!result.ready) {
    const reason = result.status.match(/conflict|build|ambiguous|baseline|source|worktree|journal|review|operation/i)?.[0].toLowerCase()
    record('source-prepare-unavailable', { reason: reason ?? 'other', userNoticePresent: Boolean(result.status) })
    throw Error('The product displayed a source-prepare notice before making the ordinary review available')
  }
  const changedFiles = (await git('diff', 'HEAD', '--name-only', '-z')).split('\u0000').filter(Boolean).length
  const diff = await git('diff', 'HEAD', '--binary')
  record('source-written', { changedFiles, changedSource: Boolean(diff), diffDigest: hash(diff) })
  assert.equal(changedFiles, 1)
  assert.ok(diff)
  const [ordinary] = await Promise.all([page.context().waitForEvent('page'), link.click()])
  ordinary.setDefaultTimeout(10000)
  try {
    await ordinary.getByRole('button', { name: 'Add Note', exact: true }).waitFor()
    const ordinaryOrigin = new URL(ordinary.url()).origin
    const reviewPort = Number(new URL(ordinary.url()).port)
    trackPort(reviewPort)
    assert.notEqual(ordinaryOrigin, origin)
    assert.equal(new URL(ordinaryOrigin).hostname, '127.0.0.1')
    assert.equal(await ordinary.locator('#localhost-inspector-dock,#localhost-inspector-outlines,#app-preview').count(), 0)
    record('ordinary-review-open', { independentOrigin: true, inspectorPresent: false, reviewPort, ownedStop: 'Studio review confirmation or Studio stop' })
    const archive = ordinary.getByTitle('Archive', { exact: true })
    const editor = ordinary.getByTitle('Edit', { exact: true })
    await createNote(ordinary, 'Ordinary field note', 'field')
    await createNote(ordinary, 'Ordinary paper note', 'paper')
    await ordinary.getByTitle('Pin', { exact: true }).first().click()
    await ordinary.getByTitle('Unpin', { exact: true }).first().waitFor()
    const archives = await cssRadii(archive)
    const editors = await cssRadii(editor)
    assert.deepEqual(archives, ['7px', '7px'])
    assert.deepEqual(editors, ['4px', '4px'])
    const search = ordinary.getByRole('searchbox').or(ordinary.getByPlaceholder(/search/i)).first()
    await search.fill('Ordinary paper note')
    await until(async () => (await archive.count()) === 1, 'Ordinary app filter did not produce one record')
    await search.fill('')
    await until(async () => (await archive.count()) === 2, 'Ordinary app filter did not restore two records')
    record('ordinary-source-result', { archive: archives, edit: editors, onePinned: await ordinary.getByTitle('Unpin', { exact: true }).count() === 1,
      filtered: 1, cleared: 2 })
    await page.bringToFront()
    await dialog.getByLabel('Result you observed', { exact: true }).fill('Two actual Archive buttons render at 7 px in the ordinary app.')
    await dialog.getByLabel('Unaffected use and app behavior you checked', { exact: true }).fill('Both separate Edit buttons remain at 4 px. Pin works, and search narrows to one record then returns both.')
    await dialog.getByRole('button', { name: 'Confirm verified source', exact: true }).click()
    await dialog.getByText('Source verified. The completed preview has been retired.', { exact: true }).waitFor({ timeout: 30000 })
    const settled = (await journal()).operations.find(operation => operation.id === edit.id)
    assert.notEqual(settled?.status, 'pending')
    const responding = await fetch(ordinaryOrigin, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)
    assert.equal(responding, false)
    record('source-accepted', { operation: hash(edit.id), retired: true, finalStatus: settled?.status ?? 'absent', reviewPortClosed: !responding,
      sameSourceDiff: hash(await git('diff', 'HEAD', '--binary')) === hash(diff) })
  } finally { await ordinary.close() }
}
