import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const repo = process.env.INSPECTOR_CHECKOUT
const work = process.env.PILOT_WORK_DIR
const evidence = process.env.PILOT_EVIDENCE_DIR
const subject = join(work, 'Tasker', 'tasker-web')
const preparedSource = join(work, 'Tasker-B', 'tasker-web')
const from = file => import(pathToFileURL(join(repo, file)).href)
const { availablePort, launchOrdinary, openInstalled, waitFor } = await from('tests/pilots/durable/native-queue-host.mjs')
const { installedControls } = await from('tests/pilots/durable/installed-controls.mjs')
const { heading, nav, seed } = await from('tests/pilots/blind/tasker/fixtures.mjs')
const { candidateHandoff } = await from('scripts/proposal-journal.mjs')

const origin = port => 'http://127.0.0.1:' + port
const services = new Set()
const results = []
const record = (stage, details = {}) => {
  const event = { timestamp: new Date().toISOString(), stage, ...details }
  results.push(event)
  console.log(JSON.stringify(event))
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const git = (directory, ...args) => execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8' }).trim()
const tree = directory => git(directory, 'rev-parse', 'HEAD^{tree}')
const listening = port => fetch(origin(port), { signal: AbortSignal.timeout(900) }).then(() => true, () => false)
const snapshot = (session, name) => session.page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })

function start(label, command, args, cwd, env = process.env) {
  const processHandle = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const service = { label, processHandle, output: '', exit: once(processHandle, 'close').then(([code, signal]) => ({ code, signal })) }
  services.add(service)
  const append = chunk => { service.output = (service.output + chunk).slice(-8000) }
  processHandle.stdout.on('data', append)
  processHandle.stderr.on('data', append)
  record('process started', { label, pid: processHandle.pid, cwd, stop: 'kill -TERM -- -' + processHandle.pid })
  return service
}

async function stop(service) {
  if (!services.delete(service)) return
  const signal = name => {
    try { process.kill(-service.processHandle.pid, name) }
    catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  signal('SIGTERM')
  let result = await Promise.race([service.exit, delay(4000, null, { ref: false })])
  if (!result) {
    signal('SIGKILL')
    result = await service.exit
  }
  record('process exited', { label: service.label, ...result })
}

async function panelValue(session, selector) {
  const panelOrigin = new URL(session.page.url()).origin
  return session.worker.evaluate(async ({ panelOrigin, selector }) => {
    const [tab] = await chrome.tabs.query({ url: panelOrigin + '/__inspector-flow/*' })
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: selector => {
        const host = document.querySelector('#localhost-inspector')
        const node = host && chrome.dom.openOrClosedShadowRoot(host)?.querySelector(selector)
        return node?.value ?? node?.textContent ?? null
      },
      args: [selector],
    })
    return result
  }, { panelOrigin, selector })
}

async function select(session, target) {
  await target.click({ modifiers: ['Meta'] })
  await session.panel('#design-tab')
  assert.equal(await panelValue(session, '#authored-edit-scope'), 'shared')
  return panelValue(session, '#prepared-scope')
}

async function enter(session, pixels) {
  const startTime = performance.now()
  await session.panel('#control-font-size')
  await session.page.keyboard.press('Control+a')
  await session.page.keyboard.type(String(pixels))
  assert.equal(await panelValue(session, '#control-font-size'), String(pixels))
  await session.page.keyboard.press('Enter')
  return startTime
}

async function scopeReceipt(session, selector) {
  const documentId = await session.page.locator('#app-preview').getAttribute('data-inspector-document')
  assert.ok(documentId, 'The installed extension must publish its attached app document')
  return session.worker.evaluate(async ({ pageOrigin, documentId, selector }) => {
    const [tab] = await chrome.tabs.query({ url: pageOrigin + '/__inspector-flow/*' })
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [documentId] },
      func: selector => {
        const target = document.querySelector(selector)
        const ui = window.LocalhostInspector
        if (!target || !ui?.retuneDonor) return
        return {
          helperContract: ui.preparedPreview.contract(target),
          donorOwner: ui.retuneDonor.getStyleSources(target).fontSize,
          styles: document.adoptedStyleSheets.flatMap(sheet => Array.from(sheet.cssRules, rule => rule.cssText))
            .filter(css => css.includes('--li-render-') && css.includes('!important')),
          viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, fonts: document.fonts.status },
          attached: location.href,
        }
      },
      args: [selector],
    })
    return result
  }, { pageOrigin: new URL(session.page.url()).origin, documentId, selector })
}
const styles = (view, selector) => view.locator(selector).evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fontSize))
const calendar = '.calendar-monthbar__title'
const calendarPeers = '.view-title, .calendar-monthbar__meta'
const title = view => view.locator(calendar)
const calendarControls = async (view, after) => {
  const current = await title(view).innerText()
  for (const action of ['Next', 'Previous', 'Previous', 'Current month']) {
    const before = await title(view).innerText()
    await view.getByRole('button', { name: action, exact: true }).click()
    await waitFor(async () => await title(view).innerText() !== before, 'Month did not change: ' + action)
    await after?.()
  }
  assert.equal(await title(view).innerText(), current)
}

async function open(studioDir, name, route) {
  const studio = JSON.parse(await readFile(join(studioDir, 'studio.json')))
  const design = studio.versions.find(item => item.id === 'a')
  const url = new URL('/__inspector-flow/', design.origin)
  url.searchParams.set('page', route)
  url.searchParams.set('editor', 'extension')
  const session = await openInstalled(repo, studioDir, join(work, name), record, url.href)
  session.frame = session.page.frameLocator('#app-preview')
  session.panel = installedControls(session.page, session.worker).panel
  record('opened installed inspector', { route, url: url.href, profile: join(work, name), candidate: design.directory, helperPort: studio.helperPort })
  return session
}

async function trial(id, route, source, capture, check) {
  const dir = join(work, 'studio-' + id)
  const args = [join(repo, 'scripts/preview-studio.mjs'), dir, source, capture]
  const startTime = performance.now()
  const env = { ...process.env, INSPECTOR_AUTHORED_USE: '1', INSPECTOR_SOURCE_BOUNDARY: 'src',
    INSPECTOR_SHARED_BINDING_MAP: join(repo, 'tests/pilots/blind/tasker/binding-b.json') }
  const service = start('Studio ' + id, process.execPath, args, repo, env)
  let session, ports
  try {
    await waitFor(() => service.output.includes('Studio ready') || service.processHandle.exitCode !== null,
      'Studio startup failed: ' + id, 75000)
    assert.ok(service.output.includes('Studio ready'), service.output)
    const studio = JSON.parse(await readFile(join(dir, 'studio.json')))
    const design = studio.versions.find(item => item.id === 'a')
    ports = [studio.helperPort, ...studio.versions.map(item => item.port)]
    const manifest = await readFile(join(design.directory, 'prepared.json'))
    const digest = sha(manifest)
    const basis = tree(join(design.directory, 'app'))
    record('prepared candidate', { id, preparationMilliseconds: Math.round(performance.now() - startTime), digest, basis, ports })
    assert.equal(candidateHandoff(design.directory).operations.length, 0)
    session = await open(dir, 'profile-' + id, route)
    return await check(session, design.directory, dir)
  } catch (error) {
    record('trial incomplete', { id, error: error.message, output: service.output })
    await (session && snapshot(session, id + '-first-issue').catch(() => {}))
    throw error
  } finally {
    await session?.context.close()
    await stop(service)
    if (ports) {
      await waitFor(async () => (await Promise.all(ports.map(listening))).every(value => !value), 'Studio still listening')
      record('Studio ports closed', { id, ports })
    }
  }
}

async function dashboard(session, candidate) {
  const { frame } = session
  await heading(frame, 'Personal operating system').waitFor()
  const labels = () => styles(frame, '.stat__label')
  const values = () => styles(frame, '.stat__value')
  const before = await labels()
  const protectedValues = await values()
  const app = join(candidate, 'app')
  const sourceBefore = tree(app)
  assert.deepEqual(before, ['12px', '12px', '12px', '12px'])
  assert.deepEqual(protectedValues, ['24px', '24px', '24px', '24px'])
  await snapshot(session, '03-baseline')
  const scope = await select(session, frame.getByText('completed today', { exact: true }))
  for (const size of [13, 15]) {
    const startTime = await enter(session, size)
    let notice
    await waitFor(async () => (notice = await panelValue(session, '#status'))?.includes('Shared source is unavailable'),
      'Expected shared refusal from installed Inspector')
    const observed = await labels()
    assert.deepEqual(observed, before)
    assert.deepEqual(await values(), protectedValues)
    assert.equal(candidateHandoff(candidate).operations.length, 0)
    record('03 shared request refused', { requested: size + 'px', observed, notice, scope, milliseconds: Math.round(performance.now() - startTime) })
    await snapshot(session, '03-refused-' + size)
  }
  await nav(frame, 'Calendar')
  await title(frame).waitFor()
  assert.deepEqual(await styles(frame, '.view-description'), ['15px'])
  assert.equal(tree(app), sourceBefore)
  assert.equal(git(app, 'status', '--porcelain'), '')
  record('03 protected Calendar and source unchanged', { sourceBefore, sourceAfter: tree(app), operations: 0, protectedValues })
}

/* Each trial starts with its own clean Studio and installed profile. */
async function monthTitle(session, candidate, studioDir) {
  const { frame } = session
  await title(frame).waitFor()
  const before = await styles(frame, calendar)
  const peers = await styles(frame, calendarPeers)
  const app = join(candidate, 'app')
  const sourceBefore = tree(app)
  assert.deepEqual(before, ['28px'])
  assert.deepEqual(peers, ['30px', '12px'])
  const observed = async pixels => {
    await waitFor(async () => (await styles(frame, calendar))[0] === pixels + 'px', 'Calendar title did not reach ' + pixels)
    assert.deepEqual(await styles(frame, calendarPeers), peers)
  }
  await snapshot(session, '09-baseline')
  const scope = await select(session, title(frame))
  assert.match(scope, /font-size/)
  record('09 scope receipt before edit', await scopeReceipt(session, calendar))
  let earlier
  for (const pixels of [24, 26]) {
    const startTime = await enter(session, pixels)
    await observed(pixels)
    const visibleMs = Math.round(performance.now() - startTime)
    const operation = await waitFor(() => candidateHandoff(candidate).operations.find(item =>
      item.status === 'pending' && item.changes.some(change => change.property === 'font-size' && change.requested === pixels + 'px')),
      'Calendar edit did not reach durable source handoff: ' + pixels)
    if(pixels===24) earlier=candidateHandoff(candidate)
    record('09 shared Calendar save', { actor: await scopeReceipt(session, calendar), requested: pixels + 'px', visibleMs, savedMs: Math.round(performance.now() - startTime),
      operation: operation.id, scope: operation.scope, previewScope: operation.previewScope, source: operation.sourceHint ?? null })
  }
  const sameFinal = () => candidateHandoff(candidate).operations.find(item =>
    item.changes.some(change => change.property === 'font-size' && change.requested === '26px'))
  const final = sameFinal()
  await snapshot(session, '09-saved')
  await calendarControls(frame, () => observed(26))
  await select(session, title(frame))
  await session.panel('#edits-tab')
  await session.panel('.li-pending-open', '26px')
  await session.panel('#clear')
  await observed(28)
  await snapshot(session, '09-compare-before')
  await session.panel('#clear')
  await observed(26)
  await nav(frame, 'Dashboard')
  await heading(frame, 'Personal operating system').waitFor()
  await nav(frame, 'Calendar')
  await observed(26)
  await session.page.reload()
  await observed(26)
  assert.equal(sameFinal().id, final.id)
  await session.context.close()
  const cold = await open(studioDir, 'profile-09-cold', '/#/calendar')
  try {
    await waitFor(async () => (await styles(cold.frame, calendar))[0] === '26px', 'Cold return did not restore the Calendar title')
    assert.deepEqual(await styles(cold.frame, calendarPeers), peers)
    assert.equal(sameFinal().id, final.id)
    await snapshot(cold, '09-cold-return')
    record('09 same durable operation survived month controls, Compare, return, reload and fresh browser profile', { operation: final.id, before, peers })
  } finally {
    await cold.context.close()
  }
  assert.equal(tree(app), sourceBefore)
  assert.equal(git(app, 'status', '--porcelain'), '')
  record('09 source handoff offer, serving source retained', { operation: final.id, sourceBefore, sourceAfter: tree(app), status: final.status })
  await acceptMonthTitle(candidate, studioDir, final, earlier)
}

async function acceptMonthTitle(candidate, studioDir, final, earlier) {
  const app = join(candidate, 'app')
  const sourcePath = 'src/styles/components.css'
  const file = join(app, sourcePath)
  const previous = await readFile(file, 'utf8')
  const declaration = /(\.calendar-monthbar__title\s*\{[^}]*\bfont-size:\s*)28px(?=;)/g
  assert.equal([...previous.matchAll(declaration)].length, 1)
  const updated = previous.replace(declaration, (_, prefix) => prefix + '26px')
  assert.notEqual(updated, previous)
  const { project, revision } = candidateHandoff(candidate)
  // A public development self-check can use the known historical source owner.
  // Independent cases prepare a separate product request and oracle.
  await writeFile(file, updated)
  const diff = git(app, 'diff', '--', sourcePath)
  await writeFile(join(evidence, '09-accepted-source.patch'), diff + '\n')
  const command = (mode, ...args) => JSON.parse(execFileSync(process.execPath,
    [join(repo, 'local-helper.mjs'), join(studioDir, 'helper'), mode, String(designPort), ...args],
    { env: { ...process.env, INSPECTOR_HELPER_PORT: String(helperPort) }, encoding: 'utf8' }))
  const studio = JSON.parse(await readFile(join(studioDir, 'studio.json'), 'utf8'))
  const helperPort = studio.helperPort
  const designPort = studio.versions.find(item => item.id === 'a').port
  const build = start('Tasker ordinary accepted build', 'npm', ['run', 'build'], app)
  const result = await Promise.race([build.exit, delay(60_000, null, { ref: false })])
  assert.equal(result?.code, 0, build.output)
  services.delete(build)
  record('process exited', { label: build.label, ...result })
  const port = await availablePort()
  const server = start('Tasker ordinary accepted app', 'npm', ['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], app)
  try {
    await waitFor(() => listening(port), 'Accepted ordinary Tasker did not listen')
    const basis = command('verification-basis', 'dist')
    await launchOrdinary(origin(port), async view => {
      await nav(view, 'Calendar')
      await title(view).waitFor()
      assert.deepEqual(await styles(view, calendar), ['26px'])
      assert.deepEqual(await styles(view, calendarPeers), ['30px', '12px'])
      await calendarControls(view)
      assert.equal(await view.locator('[data-li-contract], [data-li-revision], #localhost-inspector').count(), 0)
      assert.equal(await view.locator('html').evaluate(() => document.adoptedStyleSheets.length), 0)
    })
    assert.deepEqual(command('verification-basis', 'dist'), basis)
    assert.match(diff, /- {2}font-size: 28px;\n\+ {2}font-size: 26px;/)
    record('09 ordinary accepted source verified before completing', { operation: final.id, changed: sourcePath, basis,
      sourceBefore: sha(previous), sourceAfter: sha(updated), observed: ['26px', '30px', '12px'], port })
    const report = join(evidence, '09-completion-report.json')
    await writeFile(report, JSON.stringify({ projectId: project.id, revision, sourceBasis: basis,
      verified: [{ id: final.id, summary: 'Ordinary Tasker showed the existing Calendar month title class at 26px with its peers and month controls preserved.' }] }, null, 2) + '\n')
    const payload=JSON.parse(await readFile(report,'utf8'))
    const current=candidateHandoff(candidate)
    const beforeHead=git(app,'rev-parse','HEAD')
    await writeFile(file,previous.replace(declaration,(_,prefix)=>prefix+'25px'))
    try{
      const dirty=command('verification-basis','dist')
      assert.notEqual(dirty.digest,basis.digest)
      assert.equal(git(app,'rev-parse','HEAD'),beforeHead)
      assert.throws(()=>command('complete',report),/verified source or build output changed/i)
      assert.deepEqual(candidateHandoff(candidate),current)
      record('R02 same-HEAD dirty controlling source rejected',{pathReached:true,faultConfirmed:true,beforeHead,stale:basis.digest,current:dirty.digest,restoredOperation:final.id})
    }finally{await writeFile(file,updated)}
    assert.deepEqual(command('verification-basis','dist'),basis)
    assert.ok(earlier.revision < current.revision)
    await writeFile(report,JSON.stringify({...payload,revision:earlier.revision}))
    assert.throws(()=>command('complete',report),/handoff is stale/i)
    assert.deepEqual(candidateHandoff(candidate),current)
    record('R02 stale journal rejected',{pathReached:true,faultConfirmed:true,earlier:earlier.revision,current:current.revision,restoredOperation:final.id})
    await writeFile(report,JSON.stringify(payload))
    const receipt = command('complete', report)
    assert.ok(receipt.completed.some(item => item.id === final.id && item.sourceDigest === basis.digest))
    assert.equal(candidateHandoff(candidate).operations.some(item => item.id === final.id), false)
    record('09 ordinary completion retired the original final operation', { operation: final.id, receipt })
  } finally {
    await stop(server)
    assert.equal(await listening(port), false)
    record('ordinary accepted Tasker port closed', { port })
  }
}

async function ruleRecovery(session, candidate) {
  const { frame } = session
  const counts = '.calendar-day__count'
  const protectedTargets = '.calendar-day__number, .calendar-monthbar__title'
  const count = frame.locator(counts).first()
  const donorRules = async () => (await scopeReceipt(session, counts)).styles
  await count.waitFor()
  const baseline = await styles(frame, counts)
  const peers = await styles(frame, protectedTargets)
  assert.ok(baseline.length > 30 && baseline.every(value => value === '11px'), JSON.stringify(baseline))
  const observeCohort = size => waitFor(async () => {
    const values = await styles(frame, counts)
    return values.length === baseline.length && values.every(value => value === size)
  }, 'Calendar counts did not settle at ' + size)
  const search = async size => candidateHandoff(candidate).operations.find(item => item.status === 'pending' &&
    item.changes.some(change => change.property === 'font-size' && change.requested === size))
  const apply = async size => {
    await enter(session, size)
    const operation = await waitFor(() => search(size + 'px'), 'No durable count edit for ' + size)
    assert.deepEqual(await styles(frame, counts), baseline.map(() => size + 'px'))
    assert.deepEqual(await styles(frame, protectedTargets), peers)
    return operation
  }
  const baselineSheets = await donorRules()
  assert.deepEqual(baselineSheets, [])
  const scope = await select(session, count)
  record('repeated class owner before edit', await scopeReceipt(session, counts))
  const a = await apply(13)
  const aRules = await donorRules()
  assert.ok(aRules.some(rule => rule.includes('.calendar-day__count') && rule.includes('13px !important')), JSON.stringify(aRules))
  record('retune scoped class cohort', { requested: '13px', scope, owner: a.scope, operation: a.id, cohort: baseline.length,
    before: baseline, after: await styles(frame, counts), peers, rules: aRules, fallbackUsed: false })

  const documentId = await session.page.locator('#app-preview').getAttribute('data-inspector-document')
  const frameInjection = task => session.worker.evaluate(async ({ pageOrigin, documentId, task }) => {
    const [tab] = await chrome.tabs.query({ url: pageOrigin + '/__inspector-flow/*' })
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id, documentIds: [documentId] },
      func: task => {
        const count = document.querySelector('.calendar-day__count')
        if (!count) return
        if (task === 'watch') {
          window.a6Fault = []
          const original = CSSStyleSheet.prototype.insertRule
          CSSStyleSheet.prototype.insertRule = function (rule, ...args) {
            if (rule.includes('.calendar-day__count') && /--li-render-[a-f0-9]+:\s*15px\s*!important/.test(rule)) {
              const previous = Array.from(this.cssRules, css => css.cssText)
              try { return original.call(this, '}', ...args) }
              catch (error) {
                window.a6Fault.push({ rule, previous, error: error.name, message: error.message })
                throw error
              }
            }
            return original.call(this, rule, ...args)
          }
          window.a6Reset = () => { CSSStyleSheet.prototype.insertRule = original }
          return { watching: true }
        }
        if (task === 'restore') window.a6Reset?.()
        return window.a6Fault
      },
      args: [task],
    })
    return result
  }, { pageOrigin: new URL(session.page.url()).origin, documentId, task })
  assert.deepEqual(await frameInjection('watch'), { watching: true })
  await enter(session, 15)
  const notice = await waitFor(async () => {
    const notice = await panelValue(session, '#status')
    return notice?.includes('Retune did not install') && notice
  }, 'Expected Retune insertion error was not observed')
  const fault = await frameInjection('restore')
  assert.equal(fault.length, 1)
  assert.equal(fault[0].error, 'SyntaxError')
  assert.equal(fault[0].previous.some(rule => rule.includes('.calendar-day__count')), false)
  assert.deepEqual(await donorRules(), aRules)
  assert.deepEqual(await styles(frame, counts), baseline.map(() => '13px'))
  assert.deepEqual(await styles(frame, protectedTargets), peers)
  assert.equal(await search('15px'), undefined)
  assert.equal((await search('13px')).id, a.id)
  record('actual Retune insertRule fault, prior preview restored and replacement unacknowledged', { fault, notice,
    preFaultState: aRules, postFaultState: await donorRules(), priorOperation: a.id, replacementAcknowledged: false })
  await snapshot(session, 'actual-insert-fault')
  const b = await apply(15)
  record('retry acknowledged and visible', { operation: b.id, rules: await donorRules(), values: await styles(frame, counts) })

  // The normal month action gives fresh calendar records. Then replace the
  // selected node at its exact coordinates to exercise the upstream witness.
  const old = await count.elementHandle()
  const returnStarted = performance.now()
  await frame.getByRole('button', { name: 'Next', exact: true }).click()
  await waitFor(() => old.evaluate(node => !node.isConnected), 'Prior record still mounted')
  const immediate = await styles(frame, counts)
  record('first observed values after ordinary Calendar remount', { immediate, elapsedMs: Math.round(performance.now() - returnStarted) })
  await observeCohort('15px')
  assert.equal((await search('15px')).id, b.id)
  assert.deepEqual(await styles(frame, protectedTargets), peers)
  record('same operation restored after Calendar remount', { operation: b.id, elapsedMs: Math.round(performance.now() - returnStarted),
    protectedPeers: await styles(frame, protectedTargets), rules: await donorRules() })
  await select(session, count)
  assert.deepEqual(await styles(frame, counts), baseline.map(() => '15px'))
  await count.evaluate(node => node.replaceWith(node.cloneNode(true)))
  await select(session, count)
  await apply(16)
  record('newly selected mounted nodes verified', { live: await styles(frame, counts), rules: await donorRules() })

  await session.panel('#edits-tab')
  await session.panel('#clear')
  await observeCohort('11px')
  assert.deepEqual(await donorRules(), [])
  await session.panel('#clear')
  const firstAfterCompare = await styles(frame, counts)
  await observeCohort('16px')
  record('cohort Compare restored the saved class rule', { firstAfterCompare, rule: await donorRules(), pending: (await search('16px')).id })
  const original = await count.getAttribute('class')
  await count.evaluate(node => { node.className = 'retired-class' })
  await waitFor(async () => (await donorRules()).length === 0, 'Stale cohort remained adopted')
  assert.deepEqual(await styles(frame, counts), baseline.slice(1))
  assert.ok(await search('16px'))
  const staleNotice = await waitFor(async () => {
    const notice = await panelValue(session, '#status')
    return /source changed/i.test(notice ?? '') && notice
  }, 'Retired owner did not show the existing source-conflict notice')
  record('stale scope detached; pending intent retained', { changed: 'removed owner class on one saved cohort member',
    rules: await donorRules(), live: await styles(frame, counts), pending: (await search('16px')).id, staleNotice })
  await frame.locator('.retired-class').evaluate((node, original) => { node.className = original }, original)
  await waitFor(async () => (await styles(frame, counts)).every(value => value === '16px'), 'Requalified cohort did not restore')
  await snapshot(session, 'requalified-cohort')
}

async function undoCompanion(session, candidate) {
  const { frame } = session
  const counts = '.calendar-day__count'
  const check = async (selector, value) => waitFor(async () => {
    const values = await styles(frame, selector)
    return values.length && values.every(observed => observed === value)
  }, selector + ' should show ' + value)
  const operations = () => candidateHandoff(candidate).operations
  const find = pixels => operations().find(operation => operation.changes.some(change => change.requested === pixels))
  await select(session, title(frame))
  await enter(session, 25)
  const unrelated = await waitFor(() => find('25px'), 'Independent Calendar title was not saved')
  await select(session, frame.locator(counts).first())
  for (const pixels of [13, 15]) {
    await enter(session, pixels)
    await waitFor(() => find(pixels + 'px'), 'Calendar count was not saved: ' + pixels)
    await check(counts, pixels + 'px')
  }
  const affected = find('15px').id
  const before = await scopeReceipt(session, counts)
  assert.ok(before.styles.some(rule => rule.includes('.calendar-day__count') && rule.includes('15px !important')))
  await session.panel('#edits-tab')
  for (const [index, value] of ['13px', '11px'].entries()) {
    await session.panel('#undo')
    await check(counts, value)
    await check(calendar, '25px')
    assert.equal(find('25px').id, unrelated.id)
    record('separate Undo companion', { action: index + 1, value, affected, independent: unrelated.id,
      pending: operations().map(operation => operation.id), actor: await scopeReceipt(session, counts) })
  }
}

const allPorts = [8788]
let rows
try {
  assert.equal(await listening(8788), false, 'Tasker API port is occupied')
  const apiInspectorPort = await availablePort()
  const webPort = await availablePort()
  allPorts.push(apiInspectorPort, webPort)
  record('ordinary ports', { allPorts })
  start('Tasker API', 'npm', ['run', 'dev:api', '--', '--inspector-port', String(apiInspectorPort)], subject)
  start('Tasker Vite', 'npm', ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], subject)
  await waitFor(async () => fetch(origin(webPort) + '/api/sections').then(response => response.ok, () => false), 'Tasker API and Vite startup failed', 75000)
  rows = await seed(origin(webPort))
  const apiSnapshot = async () => Promise.all(rows.map(({ id }) => fetch(origin(webPort) + '/api/tasks/' + id).then(response => response.json()).then(result => result.data)))
  const ordinaryData = await apiSnapshot()
  record('seeded historical public setup fixture', { rows, sha256: sha(JSON.stringify(ordinaryData)) })
  let capture = process.env.PUBLIC_TASKER_CAPTURE
  if (!capture) {
    capture = join(work, 'public-capture')
    const mapper = start('real Tasker mapper', process.execPath, [join(repo, 'scripts/flow/map.mjs'), subject, origin(webPort) + '/', capture], repo)
    const exit = await Promise.race([mapper.exit, delay(180000, null, { ref: false })])
    assert.equal(exit?.code, 0, mapper.output)
    services.delete(mapper)
    record('process exited', { label: mapper.label, ...exit })
  }
  const map = await readFile(join(capture, 'map.json'))
  record('capture read', { sha256: sha(map), routes: JSON.parse(map).frames.map(frame => frame.route),
    provenance: process.env.PUBLIC_TASKER_CAPTURE ? 'supplied public capture' : 'regenerated from historical public recipe' })
  for (const [id, route, check] of [['03', '/', dashboard], ['09', '/#/calendar', monthTitle],
    ['rule-recovery', '/#/calendar', ruleRecovery], ['undo-companion', '/#/calendar', undoCompanion]]) {
    try { await trial(id, route, preparedSource, capture, check) }
    catch { process.exitCode = 1 }
  }
  await launchOrdinary(origin(webPort), async view => {
    await heading(view, 'Personal operating system').waitFor()
    assert.deepEqual(await styles(view, '.stat__label'), ['12px', '12px', '12px', '12px'])
    await nav(view, 'Calendar')
    await title(view).waitFor()
    assert.deepEqual(await styles(view, calendar), ['28px'])
    assert.deepEqual(await styles(view, calendarPeers), ['30px', '12px'])
    await calendarControls(view)
    assert.equal(await view.locator('[data-li-contract], [data-li-revision], #localhost-inspector').count(), 0)
  })
  assert.deepEqual(await apiSnapshot(), ordinaryData)
  assert.equal(git(subject, 'status', '--porcelain'), '')
  record('ordinary source-only control and backend fixture unchanged', { tree: tree(subject), sha256: sha(JSON.stringify(ordinaryData)) })
} catch (error) {
  record('harness incomplete', { error: error.stack ?? error.message,
    processOutput: [...services].map(({ label, output }) => ({ label, output })) })
  process.exitCode = 1
} finally {
  const remaining = [...services].reverse()
  for (const service of remaining) await stop(service)
  await waitFor(async () => (await Promise.all(allPorts.map(listening))).every(value => !value), 'Ordinary process still listening')
  record('remaining owned processes and ports closed', { ports: allPorts })
  await writeFile(join(evidence, 'result.json'), JSON.stringify(results, null, 2) + '\n')
}
