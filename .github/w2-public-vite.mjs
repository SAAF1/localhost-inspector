import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { chromium } from 'playwright'

const inspector = process.argv[2]
const fixture = await mkdtemp('/tmp/inspector-w2-public-vite-')
const appPath = '/app/'
const recordsPath = '/app/records/'
const nativeRecord = recordsPath + '?record=original&filter=recent'
const hosts = []
let browser
async function port() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const value = server.address().port
  await new Promise(resolve => server.close(resolve))
  return value
}
async function launch(version, port, ...flags) {
  const app = join(fixture, version)
  await mkdir(app)
  await symlink(process.env.VITE_FIXTURE_NODE_MODULES, join(app, 'node_modules'))
  await writeFile(join(app, 'package.json'), '{"type":"module"}')
  await writeFile(join(app, 'vite.config.mjs'), "export default { base: '/app/' }\n")
  await writeFile(join(app, 'index.html'),
    '<main><h1>Start</h1><a href="' + nativeRecord + '">Open original record</a><p></p></main><script type="module" src="/app/record.js"></script>')
  await writeFile(join(app, 'record.js'), "if (location.pathname === '" + recordsPath + "') {\n" +
    "document.querySelector('h1').textContent = 'Records'\n" +
    "document.querySelector('p').textContent = '" + version + ": ' + new URLSearchParams(location.search).get('record')\n}\n")
  const child = spawn(process.execPath, [join(inspector, 'scripts/flow/serve.mjs'), '--source', app, String(port), fixture, ...flags],
    { cwd: inspector, stdio: ['ignore', 'pipe', 'inherit'] })
  hosts.push(child)
  await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(([code]) => { throw Error('Host exited ' + code) })])
}
try {
  const [originalPort, proposalPort] = [await port(), await port()]
  const origin = port => 'http://127.0.0.1:' + port
  const originalOrigin = origin(originalPort)
  const proposalOrigin = origin(proposalPort)
  const frame = (id, path, heading) => ({ id, route: path, label: heading, heading, steps: [], checkpoint: [] })
  await writeFile(join(fixture, 'map.json'), JSON.stringify({
    origin: originalOrigin, viewport: { width: 1000, height: 700 }, connections: [],
    frames: [frame('start', appPath, 'Start'), frame('records', recordsPath + '?record=original', 'Records'),
      frame('other', recordsPath + '?record=other', 'Records')],
  }))
  await writeFile(join(fixture, 'proposal-preview.json'), JSON.stringify({ originalOrigin, proposalOrigin,
    context: { frame: 'start', page: appPath, expanded: false } }))
  await launch('Original', originalPort)
  await launch('Candidate', proposalPort, '--original-port', String(originalPort))
  const browserRedirect = await fetch(originalOrigin, { redirect: 'manual' })
  assert.equal(browserRedirect.headers.get('location'), appPath)
  browser = await chromium.launch({ executablePath: process.env.INSPECTOR_BROWSER })
  const page = await browser.newPage()
  page.setDefaultTimeout(6500)
  await page.goto(originalOrigin + '/__inspector-flow/')
  const app = page.frameLocator('#app-preview')
  await app.getByRole('link', { name: 'Open original record' }).click()
  await app.getByText('Original: original', { exact: true }).waitFor()
  assert.equal(await app.locator('body').evaluate(() => location.pathname + location.search), nativeRecord)
  const openedPage = page.context().waitForEvent('page')
  await page.getByRole('button', { name: 'Open source proposal' }).click()
  const candidate = await openedPage
  candidate.setDefaultTimeout(6500)
  await candidate.locator('body[data-workspace-ready]').waitFor()
  const address = await candidate.locator('#app-preview').evaluate(iframe => iframe.contentDocument.URL)
  const status = await candidate.locator('#notice').evaluate(output => output.value)
  const context = new URLSearchParams(new URL(candidate.url()).hash.slice(1))
  console.log(JSON.stringify({ ports: [originalPort, proposalPort], version: 'Vite 8.0.16', base: appPath, nativeRecord,
    context: Object.fromEntries(context), candidateDocument: address, status }))
  assert.equal(context.get('page'), nativeRecord)
  assert.equal(context.get('frame'), 'records')
  assert.equal(address, proposalOrigin + nativeRecord)
  await candidate.frameLocator('#app-preview').getByText('Candidate: original', { exact: true }).waitFor()
} finally {
  await browser?.close()
  for (const host of hosts) {
    if (host.exitCode === null && host.signalCode === null) {
      const exited = once(host, 'exit')
      host.kill()
      await exited
    }
  }
  await rm(fixture, { recursive: true, force: true })
}
