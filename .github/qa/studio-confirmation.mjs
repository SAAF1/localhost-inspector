import assert from 'node:assert/strict'
import { verifySourceFlow } from './source-confirmation.mjs'
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = process.env.GITHUB_WORKSPACE
const product = await realpath(join(root, 'product-checkout'))
const source = await realpath(join(root, 'subject-checkout'))
const scratch = await mkdtemp(join(process.env.RUNNER_TEMP, 'studio-check-'))
const profile = join(scratch, 'browser')
const helper = join(scratch, 'helper')
const map = join(scratch, 'map')
const capture = join(scratch, 'capture')
const studioPort = 5267
const helperPort = 5188
const origin = 'http://127.0.0.1:' + studioPort
const createHashOf = input => createHash('sha256').update(input).digest('hex')
const rows = []
const services = []
const reviewPorts = new Set()
let browser, page, frame, stage = 'prepare'

process.env.VITE_LOCAL_ONLY = 'true'
process.env.INSPECTOR_CANVAS_HOME = join(scratch, 'linked')
process.env.INSPECTOR_CANVAS_HELPER_STATE = helper

function record(name, observed) {
  const line = { name, observed }
  rows.push(line)
  console.log('OBSERVATION ' + JSON.stringify(line))
}

const style = loc => loc.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).borderRadius))
const git = async (cwd, ...args) => (await exec('git', ['-C', cwd, ...args])).stdout.trim()
const runNode = (...args) => exec(process.execPath, args)
const cli = (...args) => runNode(join(product, 'local-helper.mjs'), helper, ...args)
const journal = async () => JSON.parse((await cli('handoff', String(studioPort))).stdout)
const archive = () => frame.getByTitle('Archive', { exact: true })
const edit = () => frame.getByTitle('Edit', { exact: true })
const heading = () => frame.locator('h1').first()
const notes = () => frame.locator('body').evaluate(() => JSON.parse(localStorage.getItem('react_notes_app_data') || '[]'))
const idsDigest = items => createHashOf(JSON.stringify(items.map(item => item.id).sort()))
const nativeSnapshot = async () => ({ archive: await style(archive()), edit: await style(edit()), heading: await heading().textContent() })
const Browser = createRequire(join(product, 'package.json'))('playwright').chromium
const nativeView = () => page.locator('#app-preview').evaluate(node => {
  const rect = node.getBoundingClientRect()
  return {
    url: node.contentWindow.location.href,
    browserDark: node.contentWindow.matchMedia('(prefers-color-scheme: dark)').matches,
    colorScheme: node.contentWindow.getComputedStyle(node.contentDocument.documentElement).colorScheme,
    document: node.dataset.inspectorDocument,
    generation: node.contentWindow.performance.timeOrigin,
    viewport: { outer: [innerWidth, innerHeight], inner: [node.contentWindow.innerWidth, node.contentWindow.innerHeight],
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } },
  }
})

async function until(check, message, timeout = 12000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await delay(80)
  } while (Date.now() < deadline)
  throw Error(message)
}

async function bundle(dir) {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
  const paths = files.map(entry => relative(dir, join(entry.parentPath, entry.name))).sort()
  assert.ok(paths.length)
  return createHashOf(JSON.stringify(await Promise.all(paths.map(async path => [path, createHashOf(await readFile(join(dir, path)))]))))
}

async function listeners(port) {
  try {
    const { stdout } = await exec('/usr/bin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t'])
    return [...new Set(stdout.trim().split(/\s+/))].map(Number)
  } catch (error) {
    if (error.code !== 1) throw error
    return []
  }
}

async function startService(args, cwd, port) {
  assert.deepEqual(await listeners(port), [])
  const child = spawn(process.execPath, args, { cwd, stdio: 'ignore', detached: true })
  const exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
  services.push({ child, exited })
  await until(async () => {
    if (child.exitCode !== null) throw Error('Service exited before listening on ' + port)
    const owners = await listeners(port)
    return owners.length === 1 && owners[0] === child.pid
  }, 'Service did not own expected port ' + port, 30000)
}

async function stopService({ child, exited }) {
  if (child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  const abort = new AbortController()
  try {
    return await Promise.race([exited, delay(5000, undefined, { signal: abort.signal }).then(async () => {
      process.kill(-child.pid, 'SIGKILL')
      return exited
    })])
  } finally { abort.abort() }
}

async function start(first = false) {
  const args = [join(product, 'scripts/flow/serve.mjs'), '--source', source, String(studioPort)]
  if (first) {
    await startService([...args, capture], source, studioPort)
    await cli('bind', String(studioPort), source)
    await stopService(services.pop())
  }
  await startService([...args, map], source, studioPort)
  const bindings = (await cli('status')).stdout.trim().split(/\r?\n/).map(line => JSON.parse(line))
  assert.ok(bindings.some(binding => binding.origin === origin && binding.source === source && binding.connection === 'verified'))
  await startService([join(product, 'local-helper.mjs'), helper, 'serve'], product, helperPort)
  browser = await Browser.launchPersistentContext(profile, {
    headless: true, channel: 'chromium', viewport: { width: 1480, height: 1024 }, colorScheme: 'light',
  })
  page = browser.pages()[0] ?? await browser.newPage()
  page.setDefaultTimeout(6500)
  assert.equal((await page.goto(origin + '/__inspector-flow/?page=%2F')).status(), 200)
  await page.locator('#app-preview[data-inspector-document]').waitFor()
  frame = page.frameLocator('#app-preview')
  await frame.getByRole('button', { name: 'Add Note', exact: true }).waitFor()
  const session = await browser.newCDPSession(page)
  try {
    const { product: browserVersion } = await session.send('Browser.getVersion')
    const native = await nativeView()
    record(first ? 'first-boot' : 'cold-boot', { browser: browserVersion, entry: 'embedded Studio', port: studioPort,
      helperPort, document: createHashOf(native.document), generation: native.generation, viewport: native.viewport })
  } finally { await session.detach() }
}

async function stop(label) {
  const closed = await Promise.allSettled([browser?.close(), ...services.splice(0).map(stopService)])
  browser = undefined
  page = undefined
  frame = undefined
  const ps = (await exec('ps', ['-eo', 'pid=,args='])).stdout
  const profileProcesses = ps.split('\n').filter(line => line.trim().split(/\s+/).includes('--user-data-dir=' + profile))
  const remaining = { studio: await listeners(studioPort), helper: await listeners(helperPort), browser: profileProcesses.length }
  const ordinaryReview = await Promise.all([...reviewPorts].map(async port => ({ port, listeners: await listeners(port) })))
  record(label, { closed: closed.every(result => result.status === 'fulfilled'), remaining, ordinaryReview })
  assert.deepEqual(remaining, { studio: [], helper: [], browser: 0 })
  assert.ok(ordinaryReview.every(result => result.listeners.length === 0))
  assert.ok(closed.every(result => result.status === 'fulfilled'))
}

async function panel(selector, use = false) {
  const session = await page.context().newCDPSession(page)
  try {
    const { root } = await session.send('DOM.getDocument', { depth: 2, pierce: true })
    const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#localhost-inspector-dock #localhost-inspector' })
    if (!nodeId) return null
    const { node } = await session.send('DOM.describeNode', { nodeId, depth: 2, pierce: true })
    const shadow = node.shadowRoots?.[0]?.nodeId
    if (!shadow) return null
    const { nodeIds } = await session.send('DOM.querySelectorAll', { nodeId: shadow, selector })
    for (const match of nodeIds) {
      const { object } = await session.send('DOM.resolveNode', { nodeId: match })
      const { result } = await session.send('Runtime.callFunctionOn', {
        objectId: object.objectId, returnByValue: true, functionDeclaration: `function () {
          const box = this.getBoundingClientRect()
          if (!this.getClientRects().length || this.disabled || this.readOnly || getComputedStyle(this).visibility !== 'visible') return null
          const x = box.x + box.width / 2, y = box.y + box.height / 2
          const hit = this.getRootNode().elementFromPoint(x, y)
          return { text: this.innerText, x, y, receivesPointer: this.contains(hit),
            rowSelected: this.parentElement.hasAttribute('data-selected'), ariaSelected: this.getAttribute('aria-selected') }
        }`,
      })
      if (!result.value) continue
      if (use) await page.mouse.click(result.value.x, result.value.y)
      return result.value
    }
    return null
  } finally { await session.detach() }
}

const clickPanel = selector => until(() => panel(selector, true), 'Studio control unavailable: ' + selector)

async function pointerLocations(control, requireOwner) {
  const inner = await control.evaluate((node, requireOwner) => {
    const r = node.getBoundingClientRect()
    const ratios = [[.5, .5], [.15, .5], [.85, .5], [.5, .82], [.5, .18], [.15, .82], [.85, .82], [.15, .18], [.85, .18]]
    return ratios.map(([x, y]) => {
      const point = { x: r.x + r.width * x, y: r.y + r.height * y }
      const hit = node.ownerDocument.elementFromPoint(point.x, point.y)
      return { ...point, targetHit: requireOwner ? hit === node : node.contains(hit) }
    })
  }, requireOwner)
  return page.locator('#app-preview').evaluate((iframe, locations) => {
    const rect = iframe.getBoundingClientRect()
    const sx = rect.width / iframe.offsetWidth
    const sy = rect.height / iframe.offsetHeight
    return locations.map(({ x, y, targetHit }) => {
      x = rect.left + (x + iframe.clientLeft) * sx
      y = rect.top + (y + iframe.clientTop) * sy
      const hit = iframe.ownerDocument.elementFromPoint(x, y)
      const parentHit = hit && hit !== iframe ? { tag: hit.tagName, id: hit.id, label: hit.getAttribute('aria-label'),
        title: hit.title, buttonText: hit.tagName === 'BUTTON' ? hit.innerText.trim().slice(0, 48) : undefined } : null
      return { x, y, targetHit, frameHit: hit === iframe, parentHit }
    })
  }, inner)
}

async function nativeClick(label, control, options = {}) {
  await control.waitFor()
  await control.scrollIntoViewIfNeeded()
  const modifiers = options.modifiers ?? []
  const locations = await pointerLocations(control, modifiers.length > 0)
  const usable = locations.find(point => point.targetHit && point.frameHit)
  if (usable) {
    if (label === 'Add Note' || usable !== locations[0] || modifiers.length) {
      record('native-pointer-location', { label, center: locations[0], used: usable, modifier: modifiers.length > 0 })
    }
    for (const modifier of modifiers) await page.keyboard.down(modifier)
    try { await page.mouse.click(usable.x, usable.y) }
    finally { for (const modifier of modifiers) await page.keyboard.up(modifier) }
    return
  }
  record('native-pointer-covered', { label, center: locations[0], candidatePoints: locations.length })
  assert.equal(modifiers.length, 0, 'Selection has no exposed point on the native button')
  for (let index = 0; index < 42; index++) {
    if (await control.evaluate(node => node.ownerDocument.activeElement === node)) {
      await page.keyboard.press('Enter')
      record('native-keyboard-recovery', { label, tabs: index })
      return
    }
    await page.keyboard.press('Tab')
  }
  throw Error('Native control could not be reached with a pointer or Tab: ' + label)
}

async function addNote(title, tag) {
  await nativeClick('Add Note', frame.getByRole('button', { name: 'Add Note', exact: true }))
  const titleInput = frame.getByPlaceholder('Title', { exact: true })
  await titleInput.fill(title)
  await frame.getByPlaceholder('Take a note...').fill('Hosted browser confirmation')
  const tags = frame.getByPlaceholder('Add tag and press Enter')
  await tags.fill(tag)
  await tags.press('Enter')
  await nativeClick('Save Note', frame.getByRole('button', { name: 'Save Note', exact: true }))
  const item = await until(async () => (await notes()).find(note => note.title === title && note.id), 'Native record not persisted')
  record('native-record-created', { id: createHashOf(JSON.stringify(item.id)), visibleArchiveActions: await archive().count() })
  return item
}

async function liveIdentityNearOutline(outline, nativeRecords) {
  const laidOut = await outline.isVisible()
  if (!laidOut) return null
  const box = await outline.boundingBox()
  if (!box) return null
  const key = Object.keys(box)
  for (const control of await archive().all()) {
    const controlBox = await control.boundingBox()
    if (!controlBox || !key.every(name => Math.abs(controlBox[name] - box[name]) <= 2)) continue
    const observedTitle = await control.evaluate((node, titles) => {
      for (let parent = node.parentElement; parent && parent !== node.ownerDocument.body; parent = parent.parentElement) {
        const matches = titles.filter(title => parent.textContent.includes(title))
        if (matches.length === 1) return matches[0]
        if (matches.length > 1) return null
      }
      return null
    }, nativeRecords.map(note => note.title))
    const observed = nativeRecords.find(note => note.title === observedTitle)
    return { nativeMatch: observed ? createHashOf(JSON.stringify(observed.id)) : null }
  }
  return null
}

async function recoverSavedRow(operation, expectedNativeIds) {
  await stop('restart-cleanup')
  await start()
  if (!(await page.locator('#localhost-inspector-dock[data-inspector-open]').count())) await page.locator('#inspector-toggle').click()
  await clickPanel('#edits-tab')
  assert.match(operation.id, /^[\w:-]+$/)
  const selector = '.li-pending-open[data-edit-id="' + operation.id + '"]'
  const before = await panel(selector)
  const click = await clickPanel(selector)
  const rowOutcome = await until(async () => {
    const row = await panel(selector)
    const explanation = (await panel('#pending-status'))?.text?.trim()
    return (row?.rowSelected || explanation) && { selected: Boolean(row?.rowSelected), explanation: explanation || null }
  }, 'Saved row did not expose selection or a status', 8000).catch(() => ({ selected: false, explanation: null }))
  const recovered = (await journal()).operations.find(row => row.id === operation.id)
  assert.ok(recovered)
  const nativeRecords = await notes()
  const outline = frame.locator('#localhost-inspector-outlines #outline')
  const outlineWhileEdits = await outline.isVisible()
  const liveWhileEdits = await liveIdentityNearOutline(outline, nativeRecords)
  await clickPanel('#design-tab')
  const shownDesign = await panel('#design-view')
  const liveInDesign = await liveIdentityNearOutline(outline, nativeRecords)
  record('cold-saved-row-observation', { operation: createHashOf(recovered.id), status: recovered.status,
    nativeIds: idsDigest(nativeRecords), sameNativeIds: idsDigest(nativeRecords) === expectedNativeIds,
    rowVisible: Boolean(before), rowSelectedBeforeClick: Boolean(before?.rowSelected), pointerHitsRow: click.receivesPointer,
    rowSelectedAfterClick: rowOutcome.selected, notice: rowOutcome.explanation, outlineWhileEdits, liveWhileEdits,
    designUnderNormalDesignTab: Boolean(shownDesign), sharedUseCount: Number(shownDesign?.text?.match(/(\d+)\s+uses/)?.[1]) || null,
    outlineInDesign: await outline.isVisible(), liveInDesign, ...await nativeSnapshot() })
}

try {
  assert.equal(await git(product, 'rev-parse', 'HEAD'), process.env.PRODUCT_REVISION)
  assert.equal(await git(product, 'rev-parse', 'HEAD^{tree}'), process.env.PRODUCT_TREE)
  assert.equal(await git(source, 'rev-parse', 'HEAD'), process.env.SUBJECT_REVISION)
  assert.equal(await git(source, 'rev-parse', 'HEAD^{tree}'), process.env.SUBJECT_TREE)
  assert.equal(await git(source, 'status', '--porcelain=v1', '--untracked-files=all'), '')
  const lock = createHashOf(await readFile(join(source, 'package-lock.json')))
  const built = await bundle(join(product, 'dist/extension'))
  assert.equal(lock, process.env.SUBJECT_LOCK_DIGEST)
  assert.equal(built, process.env.PRODUCT_EXTENSION_DIGEST)
  assert.equal(built, await bundle(join(product, 'extension')))
  record('exact-inputs', { product: process.env.PRODUCT_REVISION, tree: process.env.PRODUCT_TREE,
    extension: built, subject: process.env.SUBJECT_REVISION, subjectTree: process.env.SUBJECT_TREE, lock, clean: true })
  await mkdir(capture)
  await writeFile(join(capture, 'map.json'), JSON.stringify({ origin, viewport: { width: 1440, height: 900 }, connections: [],
    frames: [{ id: 'notes', route: '/', heading: 'Notes App', label: 'Notes App', steps: [], checkpoint: [] }] }))
  await runNode(join(product, 'scripts/flow/canvas.mjs'), 'init', map, capture)
  stage = 'native records'
  await start(true)
  const first = await addNote('Field observations', 'field')
  const second = await addNote('Paper reminders', 'paper')
  await nativeClick('Pin', frame.getByTitle('Pin', { exact: true }).first())
  await frame.getByTitle('Unpin', { exact: true }).first().waitFor()
  const classes = loc => loc.evaluateAll(nodes => nodes.map(node => node.className))
  assert.equal(await archive().count(), 2)
  record('native-baseline', { ...await nativeSnapshot(), sameClasses: JSON.stringify(await classes(archive())) === JSON.stringify(await classes(edit())),
    nativeIds: idsDigest([first, second]), pinnedCount: await frame.getByTitle('Unpin', { exact: true }).count() })
  stage = 'trusted selection and radius'
  await archive().first().hover()
  await nativeClick('Archive selection', archive().first(), { modifiers: ['Meta'] })
  await page.locator('#localhost-inspector-dock[data-inspector-open]').waitFor()
  const outline = frame.locator('#localhost-inspector-outlines #outline')
  await outline.waitFor({ state: 'visible' })
  const before = await nativeSnapshot()
  const design = await panel('#design-view')
  const outlineBox = await outline.boundingBox()
  const targetBox = await archive().first().boundingBox()
  const outlineDelta = outlineBox && targetBox && Object.fromEntries(Object.entries(outlineBox).map(([key, value]) => [key, Math.round(value - targetBox[key])]))
  record('trusted-selection', { outlineDelta, sharedUseCount: Number(design?.text?.match(/(\d+)\s+uses/)?.[1]) || null, ...before })
  await clickPanel('#control-border-radius')
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('7')
  await page.keyboard.press('Enter')
  const operation = await until(async () => (await journal()).operations.find(row => row.changes.some(change => change.requested === '7px')), 'Journal did not contain the requested value')
  const operationDigest = createHashOf(operation.id)
  record('saved-change', { operation: operationDigest, status: operation.status, ...await nativeSnapshot() })
  stage = 'saved row on fresh source operation'
  await recoverSavedRow(operation, idsDigest([first, second]))
  stage = 'actual source writer and ordinary browser review'
  await verifySourceFlow({ page, origin, checkout: source, edit: operation, journal, record, until,
    trackPort: port => reviewPorts.add(port) })
} catch (error) {
  record('stop-with-failure', { stage, name: error.name, message: error.message.split('\n')[0] })
  process.exitCode = 1
} finally {
  try { await stop('final-cleanup') }
  catch (error) {
    record('cleanup-failure', { message: error.message.split('\n')[0] })
    process.exitCode = 1
  }
  console.log('OBSERVATION-DIGEST ' + createHashOf(JSON.stringify(rows)))
  await rm(scratch, { recursive: true, force: true })
}
