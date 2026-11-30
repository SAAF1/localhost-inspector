import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { rename, mkdir, readdir, readFile, realpath, writeFile, lstat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
export const hash = value => createHash('sha256').update(value).digest('hex')
export const data = join(process.env.RUNNER_TEMP, 'heldout-gui')
const workspace = process.env.GITHUB_WORKSPACE
export const product = await realpath(join(workspace, 'product-checkout'))
export const original = await realpath(join(workspace, 'subject-checkout'))
export const proposal = join(data, 'proposal')
export const candidate = join(proposal, 'app')
const profile = join(data, 'browser')
const helper = join(data, 'helper')
const map = join(data, 'map')
const capture = join(data, 'capture')
const ports = new Set([5267, 5268, 5188])
const owned = []
let browser

process.env.VITE_LOCAL_ONLY = 'true'
process.env.INSPECTOR_CANVAS_HOME = join(data, 'linked')
process.env.INSPECTOR_CANVAS_HELPER_STATE = helper

export const record = (label, observed) => console.log('OBSERVATION ' + JSON.stringify({ label, observed }))
export const git = async (root, ...args) => (await exec('git', ['-C', root, ...args])).stdout.trim()
const node = (...args) => exec(process.execPath, args)
const cli = (...args) => node(join(product, 'local-helper.mjs'), helper, ...args)
const origin = 'http://127.0.0.1:5267'
const route = '/'
export const trackPort = port => ports.add(port)

const shutdown = new AbortController()
process.on('SIGTERM', () => shutdown.abort(Error('Runner stop was requested')))
process.on('SIGINT', () => shutdown.abort(Error('Runner stop was requested')))

export async function until(check, message, timeout = 10000) {
  const deadline = Date.now() + timeout
  do {
    shutdown.signal.throwIfAborted()
    const result = await check()
    if (result) return result
    await delay(100, undefined, { signal: shutdown.signal })
  } while (Date.now() < deadline)
  throw Error(message)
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

async function serve(label, port, cwd, args) {
  assert.deepEqual(await listeners(port), [])
  const child = spawn(process.execPath, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const service = { child, text: '', error: '', label }
  owned.push(service)
  child.stdout.on('data', bytes => { service.text = (service.text + bytes).slice(-25000) })
  child.stderr.on('data', bytes => { service.error = (service.error + bytes).slice(-25000) })
  service.exited = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })))
  await until(async () => {
    if (child.exitCode !== null) throw Error(label + ' stopped before opening its port')
    const owners = await listeners(port)
    if (owners.length !== 1) return false
    const { stdout } = await exec('ps', ['-o', 'pgid=', '-p', String(owners[0])])
    return Number(stdout.trim()) === child.pid
  }, label + ' did not own its expected port', 45000)
  record('owned-service', { label, port, stop: 'SIGTERM process group ' + child.pid })
  return service
}

async function closeService(service) {
  try { process.kill(-service.child.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  const abort = new AbortController()
  try {
    return await Promise.race([service.exited, delay(5000, undefined, { signal: abort.signal }).then(async () => {
      try { process.kill(-service.child.pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
      return service.exited
    })])
  } finally { abort.abort() }
}

async function bundle(directory) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile())
  const paths = files.map(entry => relative(directory, join(entry.parentPath, entry.name))).sort()
  assert.ok(paths.length)
  return hash(JSON.stringify(await Promise.all(paths.map(async path => [path, hash(await readFile(join(directory, path)))]))))
}

export async function prepare() {
  await mkdir(data, { recursive: true, mode: 0o700 })
  assert.equal(await git(product, 'rev-parse', 'HEAD'), process.env.PRODUCT_REVISION)
  assert.equal(await git(product, 'rev-parse', 'HEAD^{tree}'), process.env.PRODUCT_TREE)
  assert.equal(await git(original, 'rev-parse', 'HEAD'), process.env.SUBJECT_REVISION)
  assert.equal(await git(original, 'rev-parse', 'HEAD^{tree}'), process.env.SUBJECT_TREE)
  assert.equal(await git(original, 'status', '--porcelain=v1', '--untracked-files=all'), '')
  const lock = hash(await readFile(join(original, 'package-lock.json')))
  const buildDigest = await bundle(join(product, 'dist/extension'))
  assert.equal(lock, process.env.SUBJECT_LOCK_DIGEST)
  assert.equal(buildDigest, process.env.PRODUCT_EXTENSION_DIGEST)
  assert.equal(buildDigest, await bundle(join(product, 'extension')))
  record('exact-inputs', { product: process.env.PRODUCT_REVISION, tree: process.env.PRODUCT_TREE,
    extension: buildDigest, subject: process.env.SUBJECT_REVISION, subjectTree: process.env.SUBJECT_TREE, lock, clean: true })
  await mkdir(capture)
  await writeFile(join(capture, 'map.json'), JSON.stringify({ origin, viewport: { width: 1440, height: 900 }, connections: [],
    frames: [{ id: 'notes', route, heading: 'Notes App', label: 'Notes App', steps: [], checkpoint: [] }] }))
  await node(join(product, 'scripts/flow/canvas.mjs'), 'init', map, capture)
}

export async function openStudio() {
  const serveArgs = [join(product, 'scripts/flow/serve.mjs'), '--source', original, '5267']
  const bind = await serve('bind-original', 5267, original, [...serveArgs, capture])
  await cli('bind', '5267', original)
  await closeService(bind)
  owned.pop()
  await serve('original-studio', 5267, original, [...serveArgs, map])
  await serve('helper', 5188, product, [join(product, 'local-helper.mjs'), helper, 'serve'])
  const session = await serve('proposal-studio', 5268, product, [join(product, 'scripts/preview-session.mjs'),
    'start', proposal, map, helper, '5268', route])
  const published = await until(() => session.text.split('\n').filter(line => line.startsWith('{')).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).find(row => row?.candidateWorkspace), 'Proposal launcher never published its ordinary entry')
  assert.equal(new URL(published.candidateWorkspace).origin, 'http://127.0.0.1:5268')
  assert.equal(await realpath(published.candidateSource), await realpath(candidate))
  assert.equal(await realpath(published.originalSource), original)
  const { chromium } = createRequire(join(product, 'package.json'))('playwright')
  browser = await chromium.launchPersistentContext(profile, {
    headless: true, channel: 'chromium', acceptDownloads: true, viewport: { width: 1480, height: 1024 }, colorScheme: 'light',
  })
  const journalLoads = new Set()
  browser.on('response', response => {
    if (!response.url().endsWith('/workspace-inspector') || response.request().method() !== 'POST') return
    try {
      if (response.request().postDataJSON()?.type === 'load' && response.status() === 200) journalLoads.add(new URL(response.url()).origin)
    } catch { /* Ignore other product traffic. */ }
  })
  const originPage = browser.pages()[0] ?? await browser.newPage()
  originPage.setDefaultTimeout(12000)
  assert.equal((await originPage.goto(published.workspace)).status(), 200)
  const [page] = await Promise.all([browser.waitForEvent('page'),
    originPage.getByRole('button', { name: 'Open source proposal', exact: true }).click()])
  page.setDefaultTimeout(9000)
  await page.waitForURL(url => url.origin === new URL(published.candidateWorkspace).origin)
  assert.equal(new URL(page.url()).origin, new URL(published.candidateWorkspace).origin)
  await page.locator('#app-preview[data-inspector-document]').waitFor()
  const focus = page.getByRole('button', { name: 'Back to localhost', exact: true })
  if (await focus.isVisible()) await focus.click()
  await page.locator('#app-preview[data-inspector-document="canvas"]').waitFor()
  const candidateOrigin = new URL(page.url()).origin
  const journalReady = await until(() => journalLoads.has(candidateOrigin), 'No successful candidate journal load was observed', 15000)
    .then(() => true, () => false)
  record('live-proposal-journal', { candidateOrigin, observedSuccessfulLoad: journalReady })
  const cdp = await browser.newCDPSession(page)
  const { product: browserBuild } = await cdp.send('Browser.getVersion')
  await cdp.detach()
  const baseline = await git(candidate, 'rev-parse', 'HEAD^{tree}')
  assert.equal(baseline, process.env.SUBJECT_TREE)
  record('proposal-entry', { url: page.url(), original: published.workspace, baseline, browser: browserBuild,
    productStop: 'Playwright context.close()' })
  return { page, frame: page.frameLocator('#app-preview') }
}

export async function trackedMap(dir, name) {
  const names = (await exec('git', ['-C', dir, 'ls-files', '-z'])).stdout.split('\u0000').filter(Boolean).sort()
  assert.ok(names.length && names.every(name => !name.startsWith('/') && !name.split('/').some(part => ['..', '.git', 'node_modules'].includes(part))))
  const manifest = await Promise.all(names.map(async path => {
    const full = join(dir, path)
    assert.ok((await lstat(full)).isFile())
    return [path, hash(await readFile(full))]
  }))
  await writeFile(join(data, name, 'source-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  const list = join(data, name + '-paths')
  await writeFile(list, names.join('\u0000') + '\u0000')
  await exec('tar', ['-C', dir, '-czf', join(data, name, 'mapped-source.tgz'), '--null', '-T', list])
  return hash(JSON.stringify(manifest))
}

export async function exportRequest(page, name) {
  const path = join(data, name)
  await mkdir(path)
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download request', exact: true }).click()])
  const temporary = join(path, '.request.tmp')
  await download.saveAs(temporary)
  const raw = await readFile(temporary, 'utf8')
  const { requestHash, ...body } = JSON.parse(raw)
  assert.equal(hash(JSON.stringify(body)), requestHash)
  assert.equal(body.kind, name)
  assert.match(body.requestId, /^[\da-f-]{36}$/)
  assert.equal(await realpath(body.authoritativeSourceRoot), await realpath(candidate))
  assert.deepEqual(Object.keys(body).sort(), ['authoritativeSourceRoot', 'candidateBasis', 'context', 'instructions', 'kind', 'requestId', 'responseFormat', 'userRequest', 'version'])
  const { requireSourceBasis } = await import(pathToFileURL(join(product, 'source-verification.mjs')))
  requireSourceBasis(body.candidateBasis)
  const { candidateFiles, snapshot } = await import(pathToFileURL(join(product, 'scripts/proposal-source.mjs')))
  const basis = await git(candidate, 'rev-parse', 'refs/inspector/basis')
  const names = candidateFiles(candidate, original).sort()
  const tracked = (await exec('git', ['-C', candidate, 'ls-files', '-z'])).stdout.split('\u0000').filter(Boolean).sort()
  assert.deepEqual(names, tracked)
  const sourceTree = snapshot(candidate, candidate, basis, names)
  const sourceDigest = await trackedMap(candidate, name)
  const receipt = { kind: name, requestId: body.requestId, setId: body.context.setId, requestHash, sourceDigest, sourceTree,
    basis, productUrl: page.url(), runnerWaitMinutes: 15 }
  await writeFile(join(path, 'mapping-receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  await rename(temporary, join(path, 'request.json'))
  record('exported-source-request', receipt)
  return { ...body, requestHash }
}

export async function getWorkerResult(request) {
  const response = join(data, request.kind, 'imported-response.json')
  const endpoint = 'https://raw.githubusercontent.com/SAAF1/localhost-inspector/refs/heads/' +
    'experiment/inspector-integration/20261130-i01/w5-confirm-hosted/evidence/heldout-gui-responses/' + request.requestId + '.json'
  const deadline = Date.now() + 15 * 60000
  while (Date.now() < deadline) {
    shutdown.signal.throwIfAborted()
    const reply = await fetch(endpoint + '?t=' + Math.floor(Date.now() / 5000),
      { signal: AbortSignal.any([AbortSignal.timeout(8000), shutdown.signal]), cache: 'no-store' }).catch(() => null)
    if (reply?.ok) {
      const raw = await reply.text()
      assert.ok(Buffer.byteLength(raw) < 6 * 1024 * 1024)
      const result = JSON.parse(raw)
      assert.equal(result.requestId, request.requestId)
      assert.equal(result.requestHash, request.requestHash)
      await writeFile(response, raw)
      record('worker-response-arrived', { requestId: request.requestId, digest: hash(raw) })
      return response
    }
    await delay(4500, undefined, { signal: shutdown.signal })
  }
  throw Error('No matching source-worker response within the hosted wait for ' + request.kind)
}

export async function cleanup() {
  const closed = await Promise.allSettled([browser?.close(), ...owned.splice(0).reverse().map(closeService)])
  const running = (await exec('ps', ['-eo', 'args='])).stdout.split('\n').filter(line => line.trim().split(/\s+/).includes('--user-data-dir=' + profile))
  const remaining = await Promise.all([...ports].sort().map(async port => ({ port, listeners: await listeners(port) })))
  const verified = closed.every(row => row.status === 'fulfilled') && remaining.every(port => !port.listeners.length) && !running.length
  record('cleanup', { verified, remaining, browser: running.length })
  await writeFile(join(data, 'cleanup.json'), JSON.stringify({ verified, remaining, browser: running.length }))
  assert.ok(verified)
}
