import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { attach, browserIdentity, clickPanel, launch, pair, readAttachment } from './browser.mjs'
import { bundle, closeService, exec, listeners, profileProcesses, sha, startService, until } from './host.mjs'

const [product, source, runtime, evidence] = process.argv.slice(2).map(path => resolve(path))
const expected = { product: 'e5d80525fffa041ecdca2cab4dbe1e42f855741c', tree: '87ad1790d78bd8798e24804646773bfe2c036360',
  subject: '01352d61776c29101463b5501aec1a8f198df6d6', subjectTree: '82a8ab97aa361db70332ebddcd4e5139fc39dfe9',
  subjectLock: '096c2398d5cb8c9c3e15524d0f6eb56496c2b173fb22c597584fbe6e7e14f64f' }
const port = 5257
const origin = `http://127.0.0.1:${port}`
const route = '/startup-page/'
const state = join(runtime, 'helper')
const map = join(runtime, 'capture')
const profile = join(runtime, 'chrome')
const extension = join(product, 'dist/extension')
const git = async (root, ...args) => (await exec('git', ['-C', root, ...args])).stdout.trim()
const cli = (...args) => exec(process.execPath, [join(product, 'local-helper.mjs'), state, ...args])
const handoff = async () => JSON.parse((await cli('handoff', String(port))).stdout)
const report = { entry: 'installed-extension live source-mode Studio', run: '20261130-i01', stage: 'identity', expected }
const services = []
let browser

await mkdir(map, { recursive: true })
await mkdir(evidence, { recursive: true })
try {
  assert.equal(await git(product, 'rev-parse', 'HEAD'), expected.product)
  assert.equal(await git(product, 'rev-parse', 'HEAD^{tree}'), expected.tree)
  assert.equal(await git(source, 'rev-parse', 'HEAD'), expected.subject)
  assert.equal(await git(source, 'rev-parse', 'HEAD^{tree}'), expected.subjectTree)
  assert.equal(sha(await readFile(join(source, 'pnpm-lock.yaml'))), expected.subjectLock)
  assert.equal(await git(source, 'status', '--porcelain'), '')
  const built = await bundle(extension)
  assert.deepEqual(built, await bundle(join(product, 'extension')))
  report.extensionBuild = built.digest
  await writeFile(join(map, 'map.json'), JSON.stringify({ origin, viewport: { width: 1440, height: 900 }, connections: [],
    frames: [{ id: 'dashboard', route, heading: 'Dashboard', label: 'Dashboard', steps: [], checkpoint: [] }] }))
  report.stage = 'source binding'
  for (const p of [port, 5188]) assert.deepEqual(await listeners(p), [])
  await startService('studio', [join(product, 'scripts/flow/serve.mjs'), '--source', source, String(port), map], source, port, runtime, services)
  await cli('bind', String(port), source)
  const binding = JSON.parse((await cli('status')).stdout)
  assert.equal(binding.source, source)
  assert.equal(binding.connection, 'verified')
  await startService('helper', [join(product, 'local-helper.mjs'), state, 'serve'], product, 5188, runtime, services)
  report.stage = 'installed Studio attachment'
  browser = await launch(profile, extension)
  report.browser = (await browserIdentity(browser, profile)).product
  const { id, worker } = await pair(browser, state)
  const page = browser.pages()[0] ?? await browser.newPage()
  page.setDefaultTimeout(12_000)
  await page.goto(origin + '/__inspector-flow/?page=' + encodeURIComponent(route))
  await attach(browser, page, id)
  await page.locator('#app-preview[data-inspector-document]').waitFor()
  const attachment = await until(async () => {
    const actual = await readAttachment(worker, page)
    const rendered = await page.locator('#app-preview').getAttribute('data-inspector-document')
    report.attachmentSample = { chromeDocument: actual.documentId, renderedDocument: rendered, origin: actual.origin }
    return actual.documentId && actual.documentId === rendered && actual
  }, 'Chrome document and active Studio attachment did not converge')
  report.stage = 'ordinary public app setup'
  const frame = page.frameLocator('#app-preview')
  const settings = frame.getByRole('button', { name: 'Settings', exact: true })
  await settings.waitFor()
  const bar = frame.getByRole('toolbar', { name: 'Edit dashboard' })
  await settings.press('e')
  if (!(await bar.isVisible())) await settings.click()
  await bar.getByRole('button', { name: 'Add', exact: true }).click()
  const panel = frame.getByRole('complementary', { name: 'Side panel' })
  await panel.getByRole('textbox', { name: 'Search widgets' }).fill('Stack')
  await panel.getByRole('button', { name: /^Stack\b/ }).press('Enter')
  await panel.getByRole('heading', { name: 'Stack (swipeable)', exact: true }).waitFor()
  await panel.getByRole('button', { name: 'Add', exact: true }).click()
  await panel.getByRole('combobox', { name: 'Widget type' }).last().selectOption('search')
  const choices = panel.getByRole('combobox', { name: 'Icon', exact: true })
  await choices.first().waitFor()
  assert.ok(await choices.count() >= 2)
  report.stage = 'trusted radius edit'
  const radii = () => choices.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).borderRadius))
  await choices.first().click({ modifiers: ['Meta'], position: { x: 7, y: 9 } })
  await page.locator('#localhost-inspector-dock[data-inspector-open]').waitFor()
  report.frame = await page.locator('#app-preview').evaluate(node => ({ path: node.contentWindow.location.pathname,
    innerWidth: node.contentWindow.innerWidth, innerHeight: node.contentWindow.innerHeight,
    dock: document.querySelector('#localhost-inspector-dock').getBoundingClientRect().width, generation: node.dataset.inspectorDocument }))
  assert.ok(report.frame.dock > 0 && report.frame.generation === attachment.documentId)
  report.before = await radii()
  await clickPanel(worker, page, attachment.tabId, '#control-border-radius')
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('10')
  await page.keyboard.press('Enter')
  report.projected = await until(async () => {
    const values = await radii()
    return values.length > 1 && values.every(value => value === '10px') && values
  }, 'A shared corner edit did not render on the ordinary public app controls')
  const operation = await until(async () => (await handoff()).operations.find(op => op.changes.some(change => change.requested === '10px')), 'No durable operation for the normal gesture')
  report.authoredOwnerRecorded = Boolean(operation.changes[0]?.authoredOwner)
  assert.ok(report.authoredOwnerRecorded)
  report.stage = 'ordinary Undo'
  await clickPanel(worker, page, attachment.tabId, '#edits-tab')
  await clickPanel(worker, page, attachment.tabId, '#undo')
  await until(async () => JSON.stringify(await radii()) === JSON.stringify(report.before), 'Undo did not restore original rendered radii')
  await until(async () => !(await handoff()).operations.some(op => op.id === operation.id && op.status === 'pending'), 'Undo left original operation actionable')
  report.stage = 'complete'
} catch (error) {
  report.failure = String(error?.message ?? error).slice(0, 800)
  process.exitCode = 1
} finally {
  const closed = await Promise.allSettled([browser?.close(), ...services.reverse().map(closeService)])
  report.cleanup = { allClosed: closed.every(row => row.status === 'fulfilled'), studio: await listeners(port), helper: await listeners(5188), browser: await profileProcesses(profile) }
  await writeFile(join(evidence, 'installed-public-receipt.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ stage: report.stage, failure: report.failure, extensionBuild: report.extensionBuild, cleanup: report.cleanup }))
  assert.ok(report.cleanup.allClosed && ![...report.cleanup.studio, ...report.cleanup.helper, ...report.cleanup.browser].length)
}
