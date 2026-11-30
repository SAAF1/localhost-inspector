import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  candidate, cleanup, data, exportRequest, getWorkerResult, git, hash, openStudio, original, prepare, proposal, record, trackPort, trackedMap, until,
} from './gui-host.mjs'

const specifications = [
  { title: 'Field observation', tag: 'field' },
  { title: 'Paper observation', tag: 'paper' },
]
const intent = 'Show two radius treatments for the tag chips on existing note cards, one at 2 px and one at 8 px, with note filtering and editor chips unchanged.'
let stage = 'prepare'
let page
let workspace
let failure
const tagText = tag => new RegExp('^#?' + tag + '$', 'i')
const ids = surface => surface.locator('body').evaluate(() => (JSON.parse(localStorage.getItem('react_notes_app_data') || '[]')).map(item => item.id).sort())
const tagOnCard = (surface, note) => surface.getByText(note.title, { exact: true })
  .locator('xpath=ancestor::*[.//button[@title="Archive"]][1]').getByText(tagText(note.tag))

async function nativeFormSnapshot(surface) {
  return surface.locator('body').evaluate(node => {
    const visible = item => item.getClientRects().length && getComputedStyle(item).visibility === 'visible'
    return {
      origin: node.ownerDocument.location.origin, route: node.ownerDocument.location.pathname,
      ready: node.ownerDocument.readyState, generation: node.ownerDocument.defaultView.performance.timeOrigin,
      controls: [...node.querySelectorAll('input,textarea,button')].filter(visible).slice(0, 18).map(item => ({
        tag: item.tagName, placeholder: item.placeholder, label: item.title || item.getAttribute('aria-label') || item.innerText.trim().slice(0, 28),
      })),
    }
  }).catch(() => null)
}

async function addNote(surface, { title, tag }) {
  const plus = surface.getByRole('button', { name: 'Add Note', exact: true })
  const name = surface.getByPlaceholder('Title', { exact: true })
  await plus.click()
  if (!await name.waitFor({ state: 'visible', timeout: 2200 }).then(() => true, () => false)) {
    const observed = await nativeFormSnapshot(surface)
    record('native-form-after-first-click', observed)
    if (await plus.isVisible()) {
      await plus.click()
      await name.waitFor({ state: 'visible' })
      record('normal-compose-retry', { titleVisible: true })
    }
  }
  const body = surface.getByPlaceholder('Take a note...')
  const input = surface.getByPlaceholder('Add tag and press Enter')
  for (const [control, locator, value] of [['title', name, title], ['note body', body, 'Independent ordinary GUI check'], ['tag', input, tag]]) {
    try { await locator.fill(value) }
    catch (error) {
      record('unavailable-native-form-control', { control, app: await nativeFormSnapshot(surface) })
      throw error
    }
  }
  await input.press('Enter')
  await surface.getByRole('button', { name: 'Save Note', exact: true }).click()
  await tagOnCard(surface, { title, tag }).waitFor()
  record('native-tagged-record', { cards: (await ids(surface)).length, tagOnCard: true })
}

async function cardStyles(surface) {
  return Promise.all(specifications.map(note => tagOnCard(surface, note).evaluate(node => {
    const marker = node.closest('[data-gui-variation]')
    return { radius: getComputedStyle(node).borderRadius, tag: node.tagName, choice: marker?.getAttribute('data-gui-variant') ?? null,
      set: marker?.getAttribute('data-gui-variation') ?? null }
  })))
}

async function editorStyle(surface) {
  const field = specifications[0]
  const card = surface.getByText(field.title, { exact: true }).locator('xpath=ancestor::*[.//button[@title="Archive"]][1]')
  await card.getByTitle('Edit', { exact: true }).click()
  const entry = surface.getByPlaceholder('Add tag and press Enter')
  await entry.waitFor()
  const peer = await entry.evaluate((input, tag) => {
    const normalized = text => text?.trim()?.replace(/^#/, '').toLowerCase()
    for (let area = input.parentElement; area && area !== input.ownerDocument.body; area = area.parentElement) {
      const matches = [...area.querySelectorAll('span,button')].filter(node => {
        if (normalized(node.innerText) === tag) return true
        return [...node.childNodes].some(child => child.nodeType === Node.TEXT_NODE && normalized(child.textContent) === tag)
      }).filter(node => node.getClientRects().length)
      if (matches.length) return matches.map(node => ({ tag: node.tagName, radius: getComputedStyle(node).borderRadius }))
    }
    return []
  }, field.tag)
  const cancel = surface.getByRole('button', { name: /^(cancel|close)$/i }).or(surface.getByTitle(/^(cancel|close)$/i)).first()
  if (await cancel.count() && await cancel.isVisible()) await cancel.click()
  else await surface.getByRole('button', { name: /^(save|update)( note)?$/i }).click()
  await entry.waitFor({ state: 'hidden' })
  return peer
}

async function filterNotes(surface) {
  const search = surface.getByRole('searchbox').or(surface.getByPlaceholder(/search/i)).first()
  await search.fill(specifications[1].title)
  const cards = surface.getByTitle('Archive', { exact: true })
  await until(async () => await cards.count() === 1, 'Native search did not narrow the notes to one')
  await search.fill('')
  await until(async () => await cards.count() === 2, 'Native search did not restore two notes')
  return [1, 2]
}

async function selectCardTag(surface, note) {
  const target = tagOnCard(surface, note)
  assert.equal(await target.count(), 1)
  await target.scrollIntoViewIfNeeded()
  const inside = await target.evaluate(node => {
    const b = node.getBoundingClientRect()
    return [.5, .18, .8].flatMap(px => [.5, .25, .75].map(py => {
      const x = b.x + b.width * px, y = b.y + b.height * py
      return { x, y, targetHit: node.ownerDocument.elementFromPoint(x, y) === node }
    }))
  })
  const points = await page.locator('#app-preview').evaluate((iframe, inner) => {
    const b = iframe.getBoundingClientRect()
    return inner.map(({ x, y, targetHit }) => {
      x = b.x + (x + iframe.clientLeft) * b.width / iframe.offsetWidth
      y = b.y + (y + iframe.clientTop) * b.height / iframe.offsetHeight
      return { x, y, targetHit, frameHit: iframe.ownerDocument.elementFromPoint(x, y) === iframe }
    })
  }, inside)
  const point = points.find(p => p.targetHit && p.frameHit)
  record('native-gui-selection-pointer', { intended: 'native card tag', observed: point ?? null, sample: points[0] })
  assert.ok(point, 'The live native card tag had no accessible physical hit point')
  await page.keyboard.down('Meta')
  try { await page.mouse.click(point.x, point.y) } finally { await page.keyboard.up('Meta') }
  const outline = surface.locator('#localhost-inspector-outlines #outline')
  await outline.waitFor()
  const a = await outline.boundingBox(), b = await target.boundingBox()
  const delta = Object.fromEntries(Object.keys(a).map(k => [k, Math.round(a[k] - b[k])]))
  record('native-gui-selection-outline', { delta, mountedTag: await target.evaluate(node => node.tagName) })
  assert.ok(Object.values(delta).every(value => Math.abs(value) <= 2))
}

async function importResult(panel, path) {
  await panel.getByLabel(/Import the source agent/).setInputFiles(path)
}

async function choose(panel, surface, choice, set, originalIds) {
  const list = panel.getByRole('combobox')
  await list.selectOption(choice.id)
  const observed = await until(async () => {
    if (await list.inputValue() !== choice.id) return false
    const cards = await cardStyles(surface).catch(() => null)
    if (!cards || cards.some(card => card.choice !== choice.id || card.set !== set)) return false
    return cards
  }, 'The requested choice did not acknowledge and render every live card tag', 23000)
  assert.deepEqual(await ids(surface), originalIds)
  record('genuine-gui-choice', { id: choice.id, name: choice.name, radii: observed.map(tag => tag.radius), originalNativeIds: true })
  return observed.map(tag => tag.radius)
}

async function review(panel, phase, radius, editorBaseline) {
  await panel.getByRole('button', { name: 'Prepare ordinary app review', exact: true }).click()
  const link = panel.getByRole('link', { name: 'Open ordinary app', exact: true })
  await link.waitFor({ timeout: 100000 })
  const [ordinary] = await Promise.all([page.context().waitForEvent('page'), link.click()])
  ordinary.setDefaultTimeout(9000)
  try {
    await ordinary.getByRole('button', { name: 'Add Note', exact: true }).waitFor()
    const endpoint = new URL(ordinary.url())
    trackPort(Number(endpoint.port))
    assert.equal(endpoint.hostname, '127.0.0.1')
    assert.notEqual(endpoint.origin, new URL(page.url()).origin)
    assert.equal(await ordinary.locator('#app-preview,#localhost-inspector-dock,#localhost-inspector-outlines').count(), 0)
    for (const item of specifications) await addNote(ordinary, item)
    assert.equal(await ordinary.locator('[data-gui-variation],[data-gui-variant]').count(), 0)
    const observed = await cardStyles(ordinary)
    assert.deepEqual(observed.map(tag => tag.radius), [radius, radius])
    const peer = await editorStyle(ordinary)
    assert.ok(editorBaseline.length && peer.length)
    assert.deepEqual(peer, editorBaseline)
    const filtered = await filterNotes(ordinary)
    record('ordinary-gui-review', { phase, radius, editorPeer: peer, filtered, port: Number(endpoint.port),
      inspector: false, temporaryMarkers: 0 })
    await page.bringToFront()
    await panel.getByLabel('Chosen design you observed', { exact: true }).fill('Both live note-card tag chips rendered at ' + radius + ' without a preview or temporary switch.')
    await panel.getByLabel('Unchanged use and ordinary behavior you checked', { exact: true }).fill('The separate note-editor chip kept its original corners. Native search narrowed the two notes to one and clearing search restored both.')
    await panel.getByRole('button', { name: 'Confirm review', exact: true }).click()
    const expected = phase === 'candidate' ? /proposal was applied to the original source/i : /verified in the original application and accepted/i
    const status = panel.getByRole('status')
    await until(async () => expected.test(await status.textContent()), 'Expected ordinary ' + phase + ' confirmation was not shown', 20000)
    const live = await fetch(endpoint.origin, { signal: AbortSignal.timeout(1100) }).then(() => true, () => false)
    assert.equal(live, false)
  } finally { await ordinary.close() }
}

async function preserve() {
  const dir = join(data, 'final')
  await mkdir(dir, { recursive: true })
  const raw = await readFile(join(proposal, 'proposal.json'), 'utf8').then(JSON.parse, () => null)
  const status = raw && { basis: raw.basis, status: raw.status, setId: raw.alternatives?.setId,
    phase: raw.alternatives?.phase, requestId: raw.alternatives?.requestId, chosen: raw.alternatives?.chosen?.id }
  const details = { stage, completed: !failure, status, productUrl: workspace, failure }
  if (raw) {
    await mkdir(join(dir, 'candidate'), { recursive: true })
    await mkdir(join(dir, 'original'), { recursive: true })
    details.candidateDigest = await trackedMap(candidate, 'final/candidate')
    details.originalDigest = await trackedMap(original, 'final/original')
    details.originalTrackedChanges = (await git(original, 'diff', 'HEAD', '--name-only')).split('\n').filter(Boolean).length
  }
  await writeFile(join(dir, 'proposal-retention.json'), JSON.stringify(details, null, 2) + '\n')
  record('proposal-retained', details)
}

try {
  await prepare()
  const studio = await openStudio()
  page = studio.page
  page.on('pageerror', error => record('candidate-runtime-error', { error: error.name, message: error.message.split('\n')[0].slice(0, 120) }))
  workspace = page.url()
  const surface = studio.frame
  stage = 'actual native tagged records'
  for (const note of specifications) await addNote(surface, note)
  const originalIds = await ids(surface)
  assert.equal(originalIds.length, 2)
  const originalStyles = await cardStyles(surface)
  const editorBaseline = await editorStyle(surface)
  record('ordinary-cohort-baseline', { originalStyles, editorBaseline, idsDigest: hash(JSON.stringify(originalIds)), filter: await filterNotes(surface) })
  stage = 'select actual ordinary card tag'
  await selectCardTag(surface, specifications[0])
  await page.getByRole('button', { name: 'Alternatives', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Source alternatives', exact: true })
  const begin = panel.getByRole('button', { name: 'Create source request', exact: true })
  await panel.getByLabel('What two designs would you like to explore?', { exact: true }).fill(intent)
  await until(() => begin.isEnabled(), 'The GUI could not admit the current live tag as a source request')
  await begin.click()
  stage = 'exact Generate request and mapped public candidate'
  const generate = await exportRequest(page, 'generate')
  stage = 'await separate Generate response'
  await importResult(panel, await getWorkerResult(generate))
  stage = 'live Original, A and B comparisons'
  const select = panel.getByRole('combobox')
  await select.waitFor({ timeout: 35000 })
  const choices = await select.evaluate(node => [...node.options].filter(option => !option.disabled).map(option => ({ id: option.value, name: option.text })))
  assert.equal(choices.length, 3)
  assert.equal(choices[0].id, generate.context.originalChoice)
  const a = await choose(panel, surface, choices[1], generate.context.setId, originalIds)
  const b = await choose(panel, surface, choices[2], generate.context.setId, originalIds)
  assert.deepEqual([a[0], b[0]].sort(), ['2px', '8px'])
  assert.deepEqual(a, [a[0], a[0]])
  assert.deepEqual(b, [b[0], b[0]])
  const shownOriginal = await choose(panel, surface, choices[0], generate.context.setId, originalIds)
  assert.deepEqual(shownOriginal, originalStyles.map(tag => tag.radius))
  await choose(panel, surface, choices[2], generate.context.setId, originalIds)
  assert.deepEqual(await editorStyle(surface), editorBaseline)
  const liveFilter = await filterNotes(surface)
  assert.deepEqual(await ids(surface), originalIds)
  await choose(panel, surface, choices[2], generate.context.setId, originalIds)
  record('live-gui-protected-behavior', { editorPeer: editorBaseline, filter: liveFilter })
  stage = 'exact Keep request and mapped prepared candidate'
  const keepButton = panel.getByRole('button', { name: 'Keep this', exact: true })
  await until(() => keepButton.isEnabled(), 'The acknowledged B choice was not eligible for Keep')
  await keepButton.click()
  const keeping = await exportRequest(page, 'keep')
  assert.equal(keeping.context.setId, generate.context.setId)
  assert.notEqual(keeping.requestId, generate.requestId)
  stage = 'await separate Keep response'
  await importResult(panel, await getWorkerResult(keeping))
  stage = 'ordinary cleaned-candidate review'
  await review(panel, 'candidate', b[0], editorBaseline)
  stage = 'ordinary merged-original review'
  await review(panel, 'original', b[0], editorBaseline)
  stage = 'accepted ordinary original'
  assert.equal((await git(original, 'diff', 'HEAD', '--name-only')).split('\n').filter(Boolean).length, 1)
  record('gui-accepted', { setId: generate.context.setId, generateId: generate.requestId, keepId: keeping.requestId,
    chosen: choices[2].id, radius: b[0], originalChanges: 1, originalDiff: hash(await git(original, 'diff', 'HEAD', '--binary')) })
} catch (error) {
  failure = error.message.split('\n')[0]
  record('failed-stage', { stage, error: failure, name: error.name })
  if (page) {
    const status = page.getByRole('region', { name: 'Source alternatives', exact: true }).getByRole('status')
    const userNotice = await status.textContent({ timeout: 1000 }).catch(() => null)
    await page.screenshot({ path: join(data, 'gui-failure.png') }).catch(() => {})
    if (userNotice) record('normal-user-notice', { message: userNotice.replace(/\/[^\s]+\.(?:jsx?|tsx?)/g, '[source file]').slice(0, 300) })
  }
  process.exitCode = 1
} finally {
  try { await preserve() } catch { record('retention-failed', { stage }); process.exitCode = 1 }
  try { await cleanup() } catch { record('cleanup-failed', { stage }); process.exitCode = 1 }
  await writeFile(join(data, 'finished.json'), JSON.stringify({ stage, processExit: process.exitCode ?? 0 }))
}
