import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { chmodSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from '../w3/node_modules/playwright/index.mjs'
import { onlookRenderSites } from '../w3/integrations/onlook-v1/prepare.mjs'
import { planOnlookRadius } from '../w3/integrations/onlook-v1/index.mjs'
import { requalifyOnlookSource, writeOnlookRadius } from '../w3/integrations/onlook-v1/source-write.mjs'
import { currentSourceBasis, writeQualifiedSource } from '../w1/source-verification.mjs'

const project = dirname(dirname(new URL(import.meta.url).pathname))
const root = realpathSync(join(project, 'w3-drawdb'))
const script = join(project, 'w3/extension/onlook-preview.js')
const file = 'src/pages/Templates.jsx'
const source = join(root, file)
const clean = readFileSync(source, 'utf8')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const rootCommit = git('rev-parse', 'HEAD')
assert.equal(rootCommit, '0d963ec24f550eb86d0947f8d4a6f1443267b057')
assert.equal(git('status', '--porcelain'), '')
const usingPort = 5533
const origin = 'http://127.0.0.1:' + usingPort
const serverOptions = { host: '127.0.0.1', port: usingPort, strictPort: true }
process.chdir(root)
const require = createRequire(join(root, 'package.json'))
const { build, createServer, preview } = await import(pathToFileURL(require.resolve('vite')))
const evidence = { rootCommit, sourceVersion: sha(clean), origin, inspections: [] }
const record = (step, detail) => {
  evidence.inspections.push({ step, detail })
  console.log(JSON.stringify({ step, detail }))
}
let dev, app, browser, originalMode
const evidenceFile = process.argv[2]
try {
  dev = await createServer({ root, plugins: [onlookRenderSites(root)], server: serverOptions })
  await dev.listen()
  record('app server', { pid: process.pid, origin, stop: 'kill -TERM ' + process.pid })
  browser = await chromium.launch({ executablePath: process.env.INSPECTOR_BROWSER, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1240, height: 860 }, locale: 'en-US' })
  await context.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  const page = await context.newPage()
  page.on('pageerror', error => record('browser error', error.message))
  const adapter = async () => {
    await page.evaluate(() => { window.LocalhostInspector = {} })
    await page.addScriptTag({ path: script })
  }
  const card = page.locator('div.bg-gray-100.border').filter({ has: page.locator('button .fa-code-fork') })
  const defaultTab = page.getByRole('tab', { name: 'Default templates' })
  const customTab = page.getByRole('tab', { name: 'Your templates' })
  const snapshots = async () => card.evaluateAll(cards => cards.filter(el => el.offsetParent).map(el => {
    const thumb = el.querySelector('.h-48 > svg')
    return { title: el.querySelector('.font-bold')?.textContent, radius: getComputedStyle(el).borderRadius,
      thumbnail: thumb && getComputedStyle(thumb).borderRadius, site: el.getAttribute('data-oid') }
  }))
  function assertRadius(nodes, count, pixels, previous = undefined) {
    assert.equal(nodes.length, count)
    assert.ok(nodes.every(el => el.radius === pixels), JSON.stringify(nodes))
    if (previous) assert.deepEqual(nodes.map(el => el.thumbnail), previous.map(el => el.thumbnail))
  }
  await page.goto(origin + '/', { timeout: 45_000 })
  await page.getByText('What drawDB has to offer').waitFor({ timeout: 45_000 })
  await adapter()
  const homepage = page.locator('#features .rounded-xl').first()
  const homepageInner = homepage.locator('.px-8').first()
  await page.evaluate(() => {
    document.addEventListener('click', event => {
      window.childClick = { trusted: event.isTrusted, tag: event.target.localName,
        className: event.target.getAttribute('class'), marker: event.target.hasAttribute('data-li-onlook-source'),
        result: window.LocalhostInspector.onlookPreview.qualify(event.target, 'border-radius') }
    }, { capture: true, once: true })
  })
  await homepageInner.click({ modifiers: ['Meta'] })
  const child = await page.evaluate(() => window.childClick)
  const explicitParent = await homepage.evaluate(node => {
    const { status, owner, members } = window.LocalhostInspector.onlookPreview.qualify(node, 'border-radius')
    return { status, owner, mounted: members?.length }
  })
  assert.equal(child.trusted, true)
  assert.equal(child.marker, false)
  assert.equal(child.result.status, 'unsupported')
  assert.equal(explicitParent.status, 'supported')
  record('homepage wrong-child guard', { child, explicitParent, recordedMutations: 0,
    sheet: await page.locator('[data-li-onlook-runtime]').count() })

  await page.goto(origin + '/templates', { timeout: 45_000 })
  await defaultTab.waitFor({ timeout: 45_000 })
  await page.waitForFunction(() => document.querySelectorAll('div.bg-gray-100.border button .fa-code-fork').length >= 6)
  await adapter()
  const baseline = await snapshots()
  assertRadius(baseline, 6, '6px')
  assert.ok(baseline.every(card => card.thumbnail === '6px'), JSON.stringify(baseline))
  assert.equal(new Set(baseline.map(el => el.site)).size, 1)
  record('six ordinary default cards', baseline)

  const popup = page.waitForEvent('popup')
  await card.first().locator('button').click()
  const editor = await popup
  await editor.waitForURL(/\/editor\/templates\/[^/]+/, { timeout: 30_000 })
  const templateRoute = new URL(editor.url()).pathname
  const fileMenu = editor.getByText('File', { exact: true }).first()
  await fileMenu.waitFor({ timeout: 45_000 })
  await fileMenu.click()
  await editor.getByText('Save as template', { exact: true }).click()
  await editor.getByText('Template saved!', { exact: true }).waitFor({ timeout: 15_000 })
  const forkRoute = new URL(editor.url()).pathname
  record('native fork and Save as template', { templateRoute, forkRoute, toast: 'Template saved!' })
  await editor.close()

  await customTab.click()
  await page.waitForFunction(() => [...document.querySelectorAll('div.bg-gray-100.border')].some(el => el.offsetParent))
  const protectedBefore = await snapshots()
  assertRadius(protectedBefore, 1, '6px')
  assert.notEqual(protectedBefore[0].site, baseline[0].site)
  await defaultTab.click()
  const sharedOwner = await card.first().evaluate(node => window.LocalhostInspector.onlookPreview.qualify(node, 'border-radius').owner)
  assert.equal(sharedOwner.file, file)
  const requests = [10, 14].map(px => ({ authoredOwner: sharedOwner, property: 'border-radius', requested: px + 'px' }))
  function projection(records) {
    return page.evaluate(records => window.LocalhostInspector.onlookPreview.project(document, records).map(({ status, label, members }) => ({
      status, label, mounted: members?.length,
    })), records)
  }
  for (const [index, expected] of ['10px', '14px'].entries()) {
    const projected = await projection(requests.slice(0, index + 1))
    assert.equal(projected.at(-1).status, 'supported')
    const initial = await snapshots()
    await page.waitForFunction(({ expected, oid }) =>
      [...document.querySelectorAll('[data-oid="' + oid + '"]')].filter(el => el.offsetParent)
        .every(el => getComputedStyle(el).borderRadius === expected), { expected, oid: baseline[0].site })
    const settled = await snapshots()
    assertRadius(settled, 6, expected, baseline)
    assert.equal(readFileSync(source, 'utf8'), clean)
    record('stylesheet preview ' + expected, { projected, initial, settled, sourceUnchanged: true })
  }
  const unsupported = await card.first().locator('.h-48 > svg').evaluate(node =>
    window.LocalhostInspector.onlookPreview.qualify(node, 'border-radius'))
  assert.equal(unsupported.status, 'unsupported')
  assert.match(unsupported.reason, /expression/)
  assertRadius(await snapshots(), 6, '14px', baseline)
  record('actual rendered dynamic source refusal preserves preview', unsupported)
  await customTab.click()
  const protectedAfter = await snapshots()
  assert.deepEqual(protectedAfter, protectedBefore)
  record('protected custom card', protectedAfter)
  await defaultTab.click()
  await projection([])
  await page.waitForFunction(oid => [...document.querySelectorAll('[data-oid="' + oid + '"]')]
    .every(el => getComputedStyle(el).borderRadius === '6px'), baseline[0].site)
  assertRadius(await snapshots(), 6, '6px', baseline)
  record('projection removal baseline', await snapshots())

  const change = requests.at(-1)
  const request = { sourceRoot: root, expectedBasis: currentSourceBasis(root), change }
  let callCount = 0
  function physicalAuthority(args) {
    return writeQualifiedSource({ ...args, admit() { callCount++; return args.admit() } })
  }
  const dir = dirname(source)
  originalMode = statSync(dir).mode & 0o777
  chmodSync(dir, 0o555)
  try {
    await assert.rejects(writeOnlookRadius(request, physicalAuthority), error => {
      record('first physical write failure', { name: error.name, code: error.code, syscall: error.syscall,
        attemptedInsideSourceDirectory: dirname(error.path ?? '') === dir, callCount, bytes: sha(readFileSync(source)) })
      return error.code === 'EACCES' && error.syscall === 'open' && dirname(error.path) === dir
    })
    assert.equal(callCount, 1)
    assert.equal(readFileSync(source, 'utf8'), clean)
  } finally { chmodSync(dir, originalMode); originalMode = undefined }

  const result = await writeOnlookRadius(request, physicalAuthority)
  assert.equal(callCount, 2)
  const diff = git('diff', '--', file)
  assert.equal(readFileSync(source, 'utf8'), planOnlookRadius(clean, change).generated)
  record('same request retry through current W1', { path: result.path, beforeClass: result.beforeClass,
    afterClass: result.afterClass, beforeDigest: result.beforeDigest, afterDigest: result.afterDigest, diff, callCount })

  const rebased = requalifyOnlookSource(root, sharedOwner)
  assert.equal(rebased.site, sharedOwner.site)
  assert.equal(rebased.utility, 'rounded-[14px]')
  assert.notEqual(rebased.revision, sharedOwner.revision)
  record('runtime basis reproof', { site: rebased.site, before: sharedOwner.revision, after: rebased.revision })

  await dev.close()
  dev = undefined
  if (!process.env.REUSE_DRAWDB_BUILD) await build({ root, logLevel: 'error' })
  app = await preview({ root, logLevel: 'error', preview: serverOptions })
  await page.goto(origin + '/templates', { timeout: 60_000 })
  await defaultTab.waitFor({ timeout: 45_000 })
  await page.waitForFunction(() => document.querySelectorAll('div.bg-gray-100.border button .fa-code-fork').length >= 6)
  const ordinary = await snapshots()
  assertRadius(ordinary, 6, '14px', baseline)
  assert.equal(await page.locator('[data-li-onlook-source],[data-li-onlook-runtime]').count(), 0)
  await customTab.click()
  const ordinaryCustom = await snapshots()
  assertRadius(ordinaryCustom, 1, '6px', protectedBefore)
  assert.equal(ordinaryCustom[0].title, protectedBefore[0].title)
  record('fresh ordinary production result', { ordinary, ordinaryCustom, extensionScriptLoaded: false, reusedIdenticalOrdinaryBuild: Boolean(process.env.REUSE_DRAWDB_BUILD) })
  evidence.completed = true
} catch (error) {
  record('first terminal failure in this attempt', { message: error.message, stack: error.stack })
  throw error
} finally {
  if (originalMode !== undefined) chmodSync(dirname(source), originalMode)
  if (app) await new Promise(resolve => app.httpServer.close(resolve))
  await dev?.close()
  await browser?.close()
  if (readFileSync(source, 'utf8') !== clean) writeFileSync(source, clean)
  assert.equal(git('status', '--porcelain'), '')
  if (evidenceFile) writeFileSync(evidenceFile, JSON.stringify(evidence, null, 2))
}
