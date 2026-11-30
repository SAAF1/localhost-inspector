import assert from 'node:assert/strict'
import { chmod, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { exec, sha } from '../studio-foundation/host.mjs'
import { customTemplates, defaultTemplates, expectCards, nativeFork } from './drawdb.mjs'
import { updateFile } from './maintenance.mjs'

const prepare = dialog => dialog.getByRole('button', { name: 'Apply to source and prepare review' })
const close = dialog => dialog.getByRole('button', { name: 'Close', exact: true }).click()
const responseFor = (page, type, timeout) => page.waitForResponse(response =>
  response.url().endsWith('/shared-source') && response.request().postDataJSON()?.type === type, { timeout })

async function withDeniedStage(path, action) {
  const dir = dirname(path)
  const oldMode = (await stat(dir)).mode & 0o777
  const probe = join(dir, '.inspector-i01-write-probe')
  let mounted = false
  await chmod(dir, 0o555)
  try {
    const permissionsEnforced = await writeFile(probe, '', { flag: 'wx' }).then(async () => {
      await rm(probe)
      return false
    }, error => {
      if (error.code !== 'EACCES') throw error
      return true
    })
    if (!permissionsEnforced) {
      await exec('mount', ['--bind', dir, dir])
      mounted = true
      await exec('mount', ['-o', 'remount,bind,ro', dir])
    }
    return await action()
  } finally {
    if (mounted) await exec('umount', [dir])
    await chmod(dir, oldMode)
  }
}

export async function settlePublicShared({ app, ownerFile, settlementBaseline, dirtyNote, originalQ, ids, q, pending, page, frame,
  context, reviewDialog, handoff, journal, sameOperations, qValue, git, json, screenshot, evidence, record, reviewPorts,
  fault, markStage, observePendingQ, verifyNativeRecord, studio, settledRoute, reopenFailed }) {
  markStage('open normal shared source review')
  let dialog = await reviewDialog()
  const ownerPath = join(app, ownerFile)
  if (fault) {
    markStage('independent refusal and retry at actual source staging')
    const failureReceipt = await withDeniedStage(ownerPath, async () => {
      const denied = responseFor(page, 'prepare', 20_000)
      await prepare(dialog).click()
      const failure = await denied
      const receipt = await failure.json()
      assert.equal(failure.status(), 409)
      assert.match(receipt.error, /(EACCES|EROFS).+open/i)
      return receipt
    })
    assert.equal(await readFile(ownerPath, 'utf8'), settlementBaseline)
    sameOperations(await handoff(), pending)
    await expectCards(frame, 6, '14px')
    record('physical write refused before source mutation', { failureReceipt, ids: pending, sha: sha(settlementBaseline) })
    await screenshot('04-refused-write')
    await close(dialog)
    dialog = await reviewDialog()
  }
  markStage('ordinary build from the applied source')
  const opening = responseFor(page, 'prepare', 170_000)
  await prepare(dialog).click()
  const opened = await opening
  const prepared = await opened.json()
  assert.ok(opened.ok() && prepared.ok, 'Ordinary build preparation failed: ' + prepared.error)
  const ordinaryLink = dialog.getByRole('link', { name: 'Open ordinary app' })
  await ordinaryLink.waitFor()
  const url = await ordinaryLink.getAttribute('href')
  assert.equal(url, prepared.value.url)
  reviewPorts.add(Number(new URL(url).port))

  markStage('ordinary observed source, direct user confirmation and settlement')
  const ordinary = context.waitForEvent('page')
  await ordinaryLink.click()
  const realApp = await ordinary
  const realCards = await expectCards(realApp, 6, '14px')
  assert.ok(realCards.every(card => card.owner === null), 'Ordinary app was instrumented')
  assert.equal(await realApp.locator('style[data-li-onlook-runtime], #localhost-inspector').count(), 0)
  assert.equal(await qValue(realApp), originalQ)
  const realFork = await nativeFork(realApp, realApp, { saveAsTemplate: true })
  await customTemplates(realApp).click()
  const realProtected = (await expectCards(realApp, 1, '6px'))[0]
  await defaultTemplates(realApp).click()
  const changed = await git(app, 'diff', '--', ownerFile)
  assert.deepEqual((await git(app, 'diff', '--name-only')).split('\n'), dirtyNote ? [updateFile, ownerFile] : [ownerFile])
  assert.equal((await git(app, 'diff', '--cached', '--name-only')), '')
  const after = await readFile(ownerPath, 'utf8')
  assert.equal(after, settlementBaseline.replace(dirtyNote ? 'border rounded-lg"' : 'border rounded-md"', 'border rounded-[14px]"'))
  if (dirtyNote) assert.equal(await readFile(join(app, updateFile), 'utf8'), dirtyNote)
  await writeFile(join(evidence, 'accepted-source.patch'), changed + '\n')
  record('ordinary app and source diff verified', { url, realCards, realProtected, realFork, sha: sha(after) })
  await screenshot('05-ordinary-verified-14', realApp)
  await realApp.close()
  await dialog.getByLabel('Result you observed').fill('Six default cards rendered 14px in the ordinary DrawDB production build.')
  await dialog.getByLabel('Unaffected use and app behavior you checked').fill('All thumbnails and the separately authored custom template stayed 6px. Native fork and Save as template worked.')
  const verifying = responseFor(page, 'confirm', 20_000)
  await dialog.getByRole('button', { name: 'Confirm verified source' }).click()
  const verified = await verifying
  const proof = await verified.json()
  assert.ok(verified.ok() && proof.ok, 'Source confirmation was rejected: ' + proof.error)
  await dialog.getByRole('status').filter({ hasText: 'Source verified.' }).waitFor()
  const settled = await handoff()
  sameOperations(settled, [q])
  await json('journal-after-confirm', await journal())
  await json('handoff-after-confirm', settled)
  await screenshot('06-source-verified')
  record('ordinary source confirmation retired V1 and V2, preserving Q', { v1: ids[0], v2: ids[1], independent: q, revision: settled.revision })
  await close(dialog)
  markStage('post-confirm Studio reload and protected native record')
  await page.reload()
  try { await expectCards(frame, 6, '14px') }
  catch (error) {
    const actual = await page.locator('#app-preview').evaluate(node => ({ href: node.contentDocument?.documentURI,
      title: node.contentDocument?.title, document: node.dataset.inspectorDocument, shell: location.href,
      notice: document.querySelector('#notice')?.textContent }))
    record('normal post-confirm reload failed, retrying through manual Studio re-entry', { actual, error: error.message })
    await screenshot('07-normal-reopen-failed')
    await page.goto(studio)
    await expectCards(frame, 6, '14px')
    reopenFailed()
  }
  await observePendingQ('after verified source confirmation and Studio reload')
  await verifyNativeRecord()
  sameOperations(await handoff(), [q])
  record('post-confirm source and native record observed', { route: await settledRoute(), remaining: q })
}
