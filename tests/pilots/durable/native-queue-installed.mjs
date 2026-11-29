// Installed Gate 0 trial. Run after npm ci in Inspector and in the native-queue fixture.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { candidateHandoff } from '../../../scripts/proposal-journal.mjs'
import { installedControls } from './installed-controls.mjs'
import { availablePort, launchOrdinary, openInstalled, processOwner, waitFor } from './native-queue-host.mjs'

const repo = fileURLToPath(new URL('../../../', import.meta.url)).replace(/\/$/, '')
const fixture = fileURLToPath(new URL('./native-queue/', import.meta.url))
const output = resolve(process.argv[2] ?? join(tmpdir(), 'inspector-native-queue-evidence'))
await mkdir(output, { recursive: true })
const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-native-queue-')))
const source = join(root, 'ordinary')
const studioDir = join(root, 'studio')
const bindings = join(source, 'binding-map.json')
const sourceName = 'src/Items.jsx'
const trace = []
const run = promisify(execFile)
const services = processOwner()
const ports = []
let session
let phase = 'fixture setup'

function record(stage, facts = {}) {
  const line = JSON.stringify({ stage, ...facts }).replaceAll(root, '<trial>').replaceAll(repo, '<checkout>')
  trace.push(JSON.parse(line))
  console.log(line)
}

const pad = (top = 12) => [top + 'px', '8px', '6px', '4px']
const marks = '[data-li-contract],[data-li-revision],[data-inspector-target],#localhost-inspector,[data-inspector-instance]'
const checkout = filename => join(source, filename)
const editedTop = 26
const nextTop = 30
const originalState = { rows: [{ label: 'Build', padding: pad() }, { label: 'Review', padding: pad() }], peer: pad() }
function expected(top, reversed = false) {
  const rows = [{ label: 'Build', padding: pad(top) }, { label: 'Review', padding: pad() }]
  return { rows: reversed ? rows.reverse() : rows, peer: pad() }
}

async function view(target) {
  await target.getByRole('heading', { name: 'Job queue', exact: true }).waitFor()
  return target.getByRole('main').evaluate(main => {
    const padding = element => {
      const css = getComputedStyle(element)
      return [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft]
    }
    return {
      rows: [...main.querySelectorAll('article')].map(row => ({ label: row.querySelector('h2').textContent, padding: padding(row) })),
      peer: padding(main.querySelector('aside')),
    }
  })
}

async function expectView(target, state, label) {
  let actual
  await waitFor(async () => {
    actual = await view(target)
    return JSON.stringify(actual) === JSON.stringify(state)
  }, label).catch(error => { throw Error(error.message + ' ' + JSON.stringify(actual)) })
  record(label, actual)
}

async function runOrdinary(app, label) {
  const port = await availablePort()
  ports.push(port)
  services.start(label, [join(app, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: app })
  const origin = 'http://127.0.0.1:' + port
  await waitFor(() => fetch(origin).then(response => response.ok, () => false), label + ' did not start')
  return origin
}

async function verifyOrdinary(page, state, label, screenshot) {
  await expectView(page, state, label)
  assert.equal(await page.locator(marks).count(), 0)
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource').some(
    entry => /inspector-record-adapter|__inspector-flow|__inspector-prepared/.test(entry.name),
  )), false)
  await page.getByRole('button', { name: 'Run Build', exact: true }).click()
  await page.getByText('Ran Build', { exact: true }).waitFor()
  await page.screenshot({ path: join(output, screenshot + '.png'), animations: 'disabled' })
  await page.getByRole('button', { name: 'Reverse' }).click()
  await expectView(page, { ...state, rows: [...state.rows].reverse() }, label + ' after ordinary reorder')
}

async function readInventory(map) {
  const config = JSON.parse(await readFile(join(studioDir, 'studio.json'), 'utf8'))
  ports.push(config.helperPort, ...config.versions.map(version => version.port))
  const design = config.versions.find(version => version.id === 'a')
  const inventory = JSON.parse(await readFile(join(design.directory, 'prepared.json'), 'utf8'))
  assert.equal(inventory.bindingError, undefined, inventory.bindingError)
  const mapped = inventory.sites.find(site => site.id === 'mapped-' + map.id)
  assert.equal(mapped?.mapping.record.adapter.file, map.record.adapter.file)
  const bytes = await readFile(join(design.app, map.record.adapter.file))
  const digest = createHash('sha256').update(bytes).digest('hex')
  assert.equal(mapped.mapping.record.adapter.digest, digest)
  return { config, design, digest }
}

async function attach(profile, resume) {
  session = await openInstalled(repo, studioDir, join(root, profile), record, resume)
  const { page, worker } = session
  const frame = page.frameLocator('#app-preview')
  const { panel } = installedControls(page, worker)
  return { page, frame, panel }
}

const buildCard = frame => frame.getByRole('article').filter({ hasText: 'Build' })

async function chooseBuild(ui) {
  await waitFor(() => buildCard(ui.frame).getAttribute('data-li-prepared-instance'), 'Build adapter instance unavailable')
  await ui.frame.getByRole('heading', { name: 'Build', exact: true }).click({ modifiers: ['Meta'] })
  await ui.panel('#design-tab')
  await ui.panel('#parent')
  await ui.panel('#authored-edit-scope', '', 'keyboard')
  await ui.page.keyboard.press('End')
  await ui.page.keyboard.press('Enter')
  await ui.panel('#prepared-scope', 'Reviewed individual record', false)
}

async function setTop(ui, px) {
  await ui.panel('#control-padding-top')
  await ui.page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
  await ui.page.keyboard.type(String(px))
  await ui.page.keyboard.press('Enter')
}

function pending(design) {
  return candidateHandoff(design.directory)
}

async function savedAt(design, px) {
  return waitFor(() => {
    const data = pending(design)
    return data.operations.some(op => op.changes.some(change => change.requested === px + 'px')) && data
  }, 'No durable save for ' + px + 'px')
}

function verifyReceipt(data, map, digest, px) {
  assert.equal(data.operations.length, 1)
  const [op] = data.operations
  const [change] = op.changes
  assert.equal(op.status, 'pending')
  assert.equal(op.scope, 'selected-record')
  assert.equal(op.previewScope.kind, 'one authored record')
  assert.equal(op.previewScope.host.file, sourceName)
  assert.equal(op.previewScope.host.opening, map.host.opening)
  assert.equal(op.previewScope.record.key, 'build')
  assert.equal(op.previewScope.record.adapter.file, map.record.adapter.file)
  assert.equal(op.previewScope.record.adapter.digest, digest)
  assert.equal(change.prepared.instance, JSON.stringify('build'))
  assert.equal(op.changes.length, 1)
  assert.equal(change.property, 'padding-top')
  assert.equal(change.before, '12px')
  assert.equal(change.requested, px + 'px')
  assert.equal(change.observed, px + 'px')
  const receipt = { revision: data.revision, scope: op.scope, property: change.property, before: change.before,
    requested: change.requested, observed: change.observed, host: op.previewScope.host, record: op.previewScope.record }
  record('exported one-record scope', receipt)
  return receipt
}

async function capture(ui, name) {
  await ui.page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
}

try {
  await cp(fixture, source, { recursive: true, filter: path => basename(path) !== 'node_modules' })
  await run('git', ['init', '--quiet'], { cwd: source })
  await run('git', ['add', '.'], { cwd: source })
  await writeFile(join(source, '.git/info/exclude'), '\n/node_modules/\n/node_modules\n', { flag: 'a' })
  await symlink(await realpath(join(fixture, 'node_modules')), join(source, 'node_modules'), 'dir')
  const authored = await readFile(checkout(sourceName), 'utf8')
  const map = JSON.parse(await readFile(bindings, 'utf8')).bindings[0]

  phase = 'unmodified ordinary Vite'
  const ordinary = await runOrdinary(source, phase)
  await launchOrdinary(ordinary, page => verifyOrdinary(page, originalState, 'ordinary preflight', '01-ordinary'))

  phase = 'public Studio prepare'
  const start = services.start('Studio', [join(repo, 'scripts/preview-studio.mjs'), studioDir, source], {
    cwd: repo,
    env: { ...process.env, INSPECTOR_AUTHORED_USE: '1', INSPECTOR_SHARED_BINDING_MAP: bindings },
  })
  await waitFor(() => start.output.includes('Studio ready') || start.child.exitCode !== null, 'Studio failed to prepare', 45000)
  assert.ok(start.output.includes('Studio ready'), start.output)
  const { config, design, digest } = await readInventory(map)
  process.env.INSPECTOR_HELPER_PORT = String(config.helperPort)
  const { stdout } = await run(process.execPath, [join(repo, 'local-helper.mjs'), join(studioDir, 'helper'), 'status'])
  const statuses = stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.equal(statuses.find(binding => binding.origin === design.origin)?.connection, 'verified')
  record('public Studio verified the bound candidate and local adapter', { adapter: map.record.adapter.file, digest })
  assert.equal(pending(design).operations.length, 0)

  phase = 'installed baseline parity'
  let ui = await attach('first-profile')
  await expectView(ui.frame, originalState, 'installed empty candidate matches ordinary app')
  await ui.frame.getByRole('button', { name: 'Run Build', exact: true }).click()
  await ui.frame.getByText('Ran Build', { exact: true }).waitFor()
  assert.equal(pending(design).operations.length, 0)
  await capture(ui, '02-installed-empty')

  phase = 'selected edit and saved receipt'
  await chooseBuild(ui)
  await setTop(ui, editedTop)
  const saved = await savedAt(design, editedTop)
  const receipt = verifyReceipt(saved, map, digest, editedTop)
  await expectView(ui.frame, expected(editedTop), 'only Build top padding changed')
  await capture(ui, '03-selected-preview')

  phase = 'reorder and adapter refusal'
  await ui.frame.getByRole('button', { name: 'Reverse' }).click()
  await expectView(ui.frame, expected(editedTop, true), 'preview follows record through reorder')
  const legacy = ui.frame.getByRole('button', { name: 'Use legacy reference' })
  await legacy.click()
  assert.equal(await legacy.getAttribute('aria-pressed'), 'true')
  await waitFor(async () => !await buildCard(ui.frame).getAttribute('data-li-prepared-instance'), 'Mismatched identity remained editable')
  await expectView(ui.frame, expected(12, true), 'decoded legacy identity mismatches the unchanged authored React key')
  await ui.frame.getByRole('button', { name: 'Run Build', exact: true }).click()
  await ui.frame.getByText('Ran Build', { exact: true }).waitFor()
  assert.equal(pending(design).revision, saved.revision)
  await capture(ui, '04-adapter-ablation')
  await legacy.click()
  await expectView(ui.frame, expected(editedTop, true), 'eligible record restores its saved preview')

  phase = 'real navigation and cold reopen'
  await ui.frame.getByRole('link', { name: 'Open Build', exact: true }).click()
  await ui.frame.getByRole('heading', { name: 'Build details', exact: true }).waitFor()
  await ui.frame.getByRole('link', { name: 'Back to queue', exact: true }).click()
  await expectView(ui.frame, expected(editedTop), 'route return replays the saved record')
  const resume = ui.page.url()
  await session.context.close()
  session = undefined
  ui = await attach('reopened-profile', resume)
  await expectView(ui.frame, expected(editedTop), 'cold reopen replays the saved record')
  assert.equal(pending(design).revision, saved.revision)

  phase = 'open saved edit, Compare and Undo'
  await chooseBuild(ui)
  await ui.panel('#edits-tab')
  await ui.panel('.li-pending-open')
  await ui.panel('#clear')
  await expectView(ui.frame, originalState, 'Compare shows original top and protects peer')
  await capture(ui, '05-compare-original')
  await ui.panel('#clear')
  await expectView(ui.frame, expected(editedTop), 'Compare restores the selected preview')
  await ui.panel('#edits-tab')
  await ui.panel('#undo')
  await waitFor(() => pending(design).operations.length === 0, 'Undo did not clear the journal')
  assert.ok(pending(design).revision > saved.revision)
  await expectView(ui.frame, originalState, 'Undo restored the original and cleared the edit')
  await capture(ui, '06-undo')

  phase = 'new preview starts from the original baseline'
  await chooseBuild(ui)
  await setTop(ui, nextTop)
  verifyReceipt(await savedAt(design, nextTop), map, digest, nextTop)
  await expectView(ui.frame, expected(nextTop), 'new edit starts from the restored 12px baseline')
  await ui.panel('#edits-tab')
  await ui.panel('#undo')
  await waitFor(() => pending(design).operations.length === 0, 'Second Undo did not clear the journal')
  await expectView(ui.frame, originalState, 'second Undo restored the baseline')
  await session.context.close()
  session = undefined

  phase = 'independent clean authoring proof'
  const candidateFile = join(design.app, sourceName)
  assert.equal(await readFile(candidateFile, 'utf8'), authored, 'Preview leaked into candidate source')
  assert.equal(await readFile(checkout(sourceName), 'utf8'), authored, 'Preview leaked into original source')
  const baseline = "padding: '12px 8px 6px 4px'"
  assert.equal(authored.split(baseline).length, 2)
  assert.equal(receipt.record.key, 'build')
  const promoted = "padding: item.id === 'build' ? '26px 8px 6px 4px' : '12px 8px 6px 4px'"
  await writeFile(candidateFile, authored.replace(baseline, promoted))
  const native = await runOrdinary(design.app, phase)
  await launchOrdinary(native, page => verifyOrdinary(page, expected(editedTop), 'fresh ordinary candidate source has the new baseline', '07-clean-source'))
  assert.equal(await readFile(checkout(sourceName), 'utf8'), authored)
  const sibling = config.versions.find(version => version.id === 'b')
  assert.equal(await readFile(join(sibling.app, sourceName), 'utf8'), authored)
  assert.equal(pending(sibling).operations.length, 0)
  assert.equal(pending(design).operations.length, 0, 'Authored source proof unexpectedly created a preview')
  record('source proof completed', { file: sourceName, record: 'build', padding: pad(editedTop), protected: ['Review', 'Independent card'] })
} catch (error) {
  record('failed', { phase, message: error.stack ?? error.message, services: services.log() })
  process.exitCode = 1
} finally {
  try {
    await session?.context.close()
  } catch (error) {
    record('browser cleanup failed', { message: error.message })
    process.exitCode = 1
  }
  try {
    await services.close()
    const listeners = await Promise.all(ports.map(async port => ({
      port, listening: await fetch('http://127.0.0.1:' + port, { signal: AbortSignal.timeout(750) }).then(() => true, () => false),
    })))
    assert.ok(listeners.every(listener => !listener.listening), 'A disposable service still listens')
    record('disposable services stopped', { listeners })
  } catch (error) {
    record('service cleanup failed', { message: error.message })
    process.exitCode = 1
  } finally {
    await rm(root, { recursive: true, force: true })
    await writeFile(join(output, 'result.json'), JSON.stringify(trace, null, 2) + '\n')
  }
}
