import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { candidateHandoff } from '../../../scripts/proposal-journal.mjs'
import { installedControls } from './installed-controls.mjs'
import { openInstalled, processOwner, waitFor } from './native-queue-host.mjs'

const repo = resolve(import.meta.dirname, '../../..')
const evidence = resolve(process.argv[2])
const root = await realpath(await mkdtemp(join(tmpdir(), 'inspector-css-overlap-')))
const source = join(root, 'app')
const studio = join(root, 'studio')
const map = join(root, 'prepared-map.json')
const fixture = join(import.meta.dirname, 'native-queue')
const services = processOwner()
const events = []
let ports = [], session
const record = (step, facts = {}) => {
  const event = { step, ...facts }
  events.push(event)
  console.log(JSON.stringify(event))
}

const sourceCss = [
  'body { margin: 30px; font: 16px system-ui; }',
  '.card, .peer { display: block; margin-bottom: 24px; width: 235px; background: #cee3ed; color: #18303a; }',
  '.card { border-radius: 8px; padding: 6px 12px 14px 18px; }',
  '.peer { border-radius: 8px; padding: 6px 12px 14px 18px; }',
].join('\n')
const reviewed = '<article className="card" data-note="reviewed">'
const automatic = '<article className="card" data-note="automatic">'
const properties = ['border-radius', 'padding-top']
const jsx = [
  "import React from 'react'; import {createRoot} from 'react-dom/client'; import './styles.css';",
  'function Automatic() { return ' + automatic + 'Automatically discovered card</article> }',
  'function Reviewed() { return ' + reviewed + 'Reviewed card</article> }',
  'function App() { return <main><Automatic/><Reviewed/><aside className="peer">Independent peer</aside></main> }',
  "createRoot(document.getElementById('app')).render(<App/>)",
].join('\n')

try {
  await mkdir(evidence, { recursive: true })
  await mkdir(join(source, 'src'), { recursive: true })
  await copyFile(join(fixture, 'package.json'), join(source, 'package.json'))
  await copyFile(join(fixture, 'package-lock.json'), join(source, 'package-lock.json'))
  await writeFile(join(source, '.gitignore'), 'node_modules\n')
  await symlink(await realpath(join(fixture, 'node_modules')), join(source, 'node_modules'), 'dir')
  await writeFile(join(source, 'index.html'), '<div id="app"></div><script type="module" src="/src/App.jsx"></script>')
  await writeFile(join(source, 'src/App.jsx'), jsx)
  await writeFile(join(source, 'src/styles.css'), sourceCss)
  execFileSync('git', ['init', '-q'], { cwd: source })
  execFileSync('git', ['add', '.'], { cwd: source })
  await writeFile(map, JSON.stringify({ version: 1, bindings: [{
    id: 'reviewed-card', scope: 'selected', properties,
    host: { file: 'src/App.jsx', owner: 'Reviewed', opening: reviewed },
    css: { file: 'src/styles.css', selector: '.card' },
  }] }))
  const service = services.start('Studio', [join(repo, 'scripts/preview-studio.mjs'), studio, source], {
    cwd: repo,
    env: { ...process.env, INSPECTOR_AUTHORED_USE: '1', INSPECTOR_SHARED_BINDING_MAP: map },
  })
  record('Studio started', { pid: service.child.pid, stop: 'kill -TERM -- -' + service.child.pid })
  await waitFor(() => service.output.includes('Studio ready') || service.child.exitCode !== null, 'Studio did not start', 45_000)
  assert.match(service.output, /Studio ready/)
  session = await openInstalled(repo, studio, join(root, 'profile'), record)
  const { page, worker, version } = session
  ports = [session.studio.helperPort, ...session.studio.versions.map(item => item.port)]
  process.env.INSPECTOR_HELPER_PORT = String(session.studio.helperPort)
  const frame = page.frameLocator('#app-preview')
  const { panel } = installedControls(page, worker)
  const nodes = [frame.locator('[data-note=automatic]'), frame.locator('[data-note=reviewed]'), frame.locator('.peer')]
  const inventory = JSON.parse(await readFile(join(version.directory, 'prepared.json'), 'utf8'))
  assert.equal(inventory.bindingError, undefined, inventory.bindingError)
  assert.ok(inventory.sites.some(site => site.owner === 'Automatic' && site.styles.some(style => style.css?.declaration === 'border-radius')))
  assert.ok(inventory.sites.some(site => site.id === 'mapped-reviewed-card'))
  const readback = () => Promise.all(nodes.map(node => node.evaluate((element, fields) => {
    const wire = JSON.parse(element.getAttribute('data-li-contract') ?? 'null')
    const css = getComputedStyle(element)
    return { radius: css.borderRadius, padding: [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft],
      markers: wire && fields.map(field => [wire.cssReady?.[field], css.getPropertyValue(wire.cssReady?.[field] ?? '--missing').trim()]) }
  }, properties)))
  const observation = async (radii, tops, label) => {
    let seen
    await waitFor(async () => {
      seen = await readback()
      return seen.every((record, index) => record.radius === radii[index] + 'px' &&
        JSON.stringify(record.padding) === JSON.stringify([tops[index] + 'px', '12px', '14px', '18px']))
    }, label)
    record(label, { seen })
    return seen
  }
  const baseline = await observation([8, 8, 8], [6, 6, 6], 'Empty installed view preserves ordinary values')
  for (const node of baseline.slice(0, 2)) for (const [marker, value] of node.markers) {
    assert.match(marker, /^--li-css-/)
    assert.equal(value, '1')
  }
  assert.notEqual(baseline[0].markers[0][0], baseline[1].markers[0][0])
  const pending = () => candidateHandoff(version.directory).operations
  const select = async (node, selected = false) => {
    await node.scrollIntoViewIfNeeded()
    const box = await node.boundingBox()
    assert.ok(box, 'The selection target is visible')
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const hit = await page.evaluate(({ x, y }) => {
      const app = document.querySelector('#app-preview')
      if (document.elementFromPoint(x, y) !== app) return null
      const bounds = app.getBoundingClientRect()
      const hit = app.contentDocument?.elementFromPoint(
        (x - bounds.x) * app.clientWidth / bounds.width, (y - bounds.y) * app.clientHeight / bounds.height,
      )
      return hit?.closest('[data-note]')?.getAttribute('data-note')
    }, point)
    assert.equal(hit, await node.getAttribute('data-note'), 'The click reaches the app under the Canvas chrome')
    record('App hit target checked', { hit, point })
    await page.keyboard.down('Meta')
    try {
      await page.mouse.click(point.x, point.y)
    } finally {
      await page.keyboard.up('Meta')
    }
    await panel('#design-tab')
    if (selected) {
      await panel('#authored-edit-scope', '', 'keyboard')
      await page.keyboard.press('End')
      await page.keyboard.press('Enter')
    }
    await panel('#prepared-scope', selected ? 'Reviewed selected part' : 'Shared source controls', false)
  }
  const edit = async (property, px, sourceStatus) => {
    await panel('#control-' + property)
    await page.keyboard.press('Control+a')
    await page.keyboard.type(String(px))
    await page.keyboard.press('Enter')
    let operation
    await waitFor(() => {
      operation = pending().find(op => op.changes.some(change => change.property === property && change.requested === px + 'px'))
      return operation
    }, 'No saved ' + property + ' at ' + px)
    assert.equal(operation.status, 'pending')
    assert.equal(operation.scope, sourceStatus)
    record('Saved actual field edit', { id: operation.id, scope: operation.scope, property, px })
    return operation.id
  }
  await select(nodes[0])
  const automaticId = await edit('border-radius', 15, 'feature-template')
  await observation([15, 8, 8], [6, 6, 6], 'Automatic consumer changes without leaking')
  await select(nodes[1], true)
  const reviewedId = await edit('border-radius', 19, 'selected-use')
  await observation([15, 19, 8], [6, 6, 6], 'Both CSS consumers respond independently')
  assert.deepEqual(pending().map(operation => operation.id), [automaticId, reviewedId])
  await page.screenshot({ path: join(evidence, 'overlap-saved.png'), animations: 'disabled' })
  await panel('#edits-tab')
  await panel('#clear')
  await observation([8, 8, 8], [6, 6, 6], 'Compare shows original values')
  await panel('#clear')
  await observation([15, 19, 8], [6, 6, 6], 'Compare restores both values')
  await panel('#undo')
  await observation([15, 8, 8], [6, 6, 6], 'Undo preserves independent automatic edit')
  await waitFor(() => JSON.stringify(pending().map(op => op.id)) === JSON.stringify([automaticId]), 'Undo did not preserve automatic receipt')
  const currentCss = await readFile(join(version.app, 'src/styles.css'), 'utf8')
  assert.equal(currentCss, sourceCss, 'preview changed authored CSS')
} catch (error) {
  record('Failure', { error: error.stack ?? error.message, processLogs: services.log() })
  throw error
} finally {
  try {
    await session?.context.close()
    await services.close()
    const listening = await Promise.all(ports.map(port => fetch('http://127.0.0.1:' + port, {
      signal: AbortSignal.timeout(750),
    }).then(() => true, () => false)))
    assert.ok(listening.every(value => !value), 'A disposable Studio process still listens')
    record('Stopped all owned processes', { ports })
  } finally {
    await writeFile(join(evidence, 'overlap-events.json'), JSON.stringify(events, null, 2))
    await rm(root, { recursive: true, force: true })
  }
}
