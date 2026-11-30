import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { until } from '../studio-foundation/host.mjs'
import { expectCards, selectCard } from './drawdb.mjs'

export const updateFile = 'CONTRIBUTING.md'

export async function afterBothSeeds({ barrier, trial, closeBrowser, stopServices, services, browser, pending, record }) {
  await closeBrowser()
  await stopServices()
  await writeFile(join(barrier, trial + '-ready.json'), JSON.stringify({ pending }) + '\n', { flag: 'wx' })
  record('pre-update seed independently saved and services closed', { trial, pending })
  await until(() => existsSync(join(barrier, trial + '-resume')), 'Timed out waiting for both protected pre-update seeds', 360_000)
  await services(3)
  await browser(3)
}

export async function revalidateIncoming({ updates, app, ownerFile, git, page, frame, panel, handoff,
  ids, q, expectPending, reviewDialog, observePendingQ, record, screenshot }) {
  const { developer, commits } = updates
  const local = join(app, updateFile)
  const dirtyNote = (await readFile(local, 'utf8')) + '\n<!-- Public fixture independent designer note. -->\n'
  await writeFile(local, dirtyNote)
  await git(app, 'fetch', '--no-tags', developer, ...commits)
  await git(app, 'merge', '--ff-only', commits[0])
  assert.equal(await git(app, 'rev-parse', 'HEAD'), commits[0])
  await page.reload()
  await expectCards(frame, 6, '14px')
  await observePendingQ('after the disjoint Git update')
  expectPending(await handoff(), [...ids, q])
  assert.equal(await readFile(local, 'utf8'), dirtyNote)
  record('disjoint incoming Git update kept original IDs and the rendered V2', { commit: commits[0], ids: [...ids, q] })

  await git(app, 'merge', '--ff-only', commits[1])
  assert.equal(await git(app, 'rev-parse', 'HEAD'), commits[1])
  const newSource = await readFile(join(app, ownerFile), 'utf8')
  await page.reload()
  const updated = await expectCards(frame, 6, '8px')
  await observePendingQ('after the controlling Git update')
  expectPending(await handoff(), [...ids, q])
  record('compatible controlling change reached the ordinary live app before revalidation', { commit: commits[1], updated })
  const selection = await selectCard(frame, panel, page, { revalidating: true })
  record('selected the updated live owner through Parent', { selection, commit: commits[1] })
  const dialog = await reviewDialog()
  const revalidating = page.waitForResponse(response => response.url().endsWith('/shared-source') &&
    response.request().postDataJSON()?.type === 'revalidate')
  await dialog.getByRole('button', { name: 'Revalidate shared edit', exact: true }).click()
  const response = await revalidating
  const receipt = await response.json()
  record('actual source revalidation response', { status: response.status(), request: response.request().postData(), receipt })
  assert.ok(response.ok() && receipt.ok, 'Normal source revalidation was rejected: ' + receipt.error)
  const status = dialog.getByRole('status')
  await status.filter({ hasText: 'now uses the updated source baseline' }).waitFor()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expectCards(frame, 6, '14px')
  await observePendingQ('after shared revalidation')
  expectPending(await handoff(), [...ids, q])
  assert.equal(await readFile(local, 'utf8'), dirtyNote)
  await screenshot('04-shared-revalidated')
  record('same original operation IDs revalidated through ordinary Studio UI', { commit: commits[1], ids: [...ids, q] })
  return { newSource, dirtyNote }
}

export async function undoRevalidated({ page, frame, panel, handoff, ids, q, expectPending, observePendingQ, record, screenshot }) {
  for (const [index, expected] of [10, 8].entries()) {
    await panel.click('#edits-tab')
    await panel.click('#undo')
    const observed = await expectCards(frame, 6, expected + 'px')
    await panel.click('#design-tab')
    const field = await until(async () => {
      const value = await panel.read('#control-border-radius')
      return value?.value === String(expected) && value
    }, 'The Design field did not refresh to the actual settled ' + expected + 'px result')
    await observePendingQ('after Undo to ' + expected + 'px')
    expectPending(await handoff(), index ? [q] : [ids[0], q])
    await screenshot('0' + (5 + index) + '-undo-' + expected, page)
    record('user Undo returned to settled current baseline', { expected, field: field.value, observed, remaining: index ? [q] : [ids[0], q] })
  }
}
