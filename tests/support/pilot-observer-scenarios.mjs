import assert from 'node:assert/strict'
import { chmod, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { appValues, mismatches, startInstalledBrowser } from './pilot-installed-browser.mjs'
import { hash, horizonMs, snapshotTree, until } from './pilot-installed-runtime.mjs'

const targetText = { heading: 'Workplace admin', protected: 'Manage policies for this workspace.', independent: 'About this workspace' }
const fontControl = '#control-font-size'
function font(px, inline = false) { return { computed: `${px}px`, inline: inline ? `${px}px` : '', priority: '' } }

export function scenarios(repo, evidence, trial, contract, record) {
  let driver
  let documentId
  async function observe(name, { screenshot = false, fresh = false, checkStyles = true } = {}) {
    const frame = await driver.frame()
    if (fresh) assert.notEqual(frame.loaderId, documentId)
    documentId = frame.loaderId
    const app = checkStyles ? await appValues(driver.page, contract.targets) : null
    let capture
    if (screenshot) {
      const path = `${name}.png`
      const bytes = await driver.page.screenshot({ path: join(evidence, path), animations: 'disabled' })
      const after = await driver.frame()
      assert.equal(after.loaderId, frame.loaderId)
      if (app) assert.deepEqual(await appValues(driver.page, contract.targets), app)
      capture = { path, sha256: hash(bytes), loaderId: frame.loaderId }
    }
    record('application_observed', { name, frame, app, capture })
    return app
  }

  async function ordinaryInteraction() {
    const identity = driver.page.getByRole('button', { name: 'Identity rules', exact: true })
    await identity.click()
    await driver.page.getByRole('heading', { name: 'Identity rules', exact: true }).waitFor()
    await driver.page.getByRole('heading', { name: 'Device rules', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await identity.getAttribute('aria-pressed'), 'true')
    record('ordinary_app_interaction', { action: 'click Identity rules normally while attached', selectedCategory: 'Identity rules' })
  }

  const read = () => appValues(driver.page, contract.targets)
  const expectedBaseline = Object.fromEntries(Object.entries(contract.baseline_px).map(([name, px]) => [name, { ...font(px), text: targetText[name] }]))
  const expectedWith = ({ heading, independent } = {}) => ({ ...expectedBaseline,
    heading: { ...expectedBaseline.heading, ...(heading == null ? {} : font(heading, true)) },
    independent: { ...expectedBaseline.independent, ...(independent == null ? {} : font(independent, true)) },
  })
  async function correct(expected, reason) {
    const actual = await until(async () => {
      const values = await read()
      return mismatches(values, expected).length === 0 && values
    }, reason).catch(async error => { throw Error(`${error.message}: ${JSON.stringify(mismatches(await read(), expected))}`, { cause: error }) })
    assert.deepEqual(mismatches(actual, expected), [])
    return actual
  }

  async function start() {
    assert.equal(contract.style_selector, fontControl)
    driver = await startInstalledBrowser(repo, trial, record)
    await ordinaryInteraction()
    await correct(expectedBaseline, 'Clean trial does not match the prepared application baseline')
    assert.equal((await trial.handoff()).operations.length, 0)
    await observe('00-baseline', { screenshot: true })
  }

  async function save(name, requested) {
    const [before, beforeJournal] = await Promise.all([read(), trial.journalState()])
    const entered = await driver.typeFontSize(contract.targets[name], requested)
    try {
      await driver.page.keyboard.press('Enter')
      // The external filesystem boundary observes durable bytes. Handoff and rendered style are
      // verified independently of the UI field and of one another.
      const saved = await until(async () => {
        const state = await trial.journalState()
        return state.revision > beforeJournal.revision && state
      }, `No durable journal advance for ${name}=${requested}`)
      const journalObservedAtBrowserMs = await driver.page.evaluate(() => performance.now())
      assert.equal(saved.revision, beforeJournal.revision + 1)
      assert.deepEqual(saved.edits.slice(0, -1), beforeJournal.edits)
      const edit = saved.edits.at(-1)
      assert.equal(edit.route, '/')
      assert.equal(edit.property, 'font-size')
      assert.equal(edit.requested, `${requested}px`)
      assert.equal(edit.observed, `${requested}px`)
      assert.ok(!beforeJournal.edits.some(previous => previous.id === edit.id))
      const app = await correct({ ...before, [name]: { ...before[name], ...font(requested, true) } }, 'Wrong app result after save')
      const handoff = await trial.handoff()
      assert.equal(handoff.revision, saved.revision)
      const operation = handoff.operations.find(operation => operation.id === edit.id)
      assert.ok(operation, 'Original durable edit missing from handoff')
      assert.equal(operation.changes[0].requested, edit.requested)
      const timing = { ...await driver.timings(), journalObservedAtBrowserMs }
      record('durable_save_observed', { name, before, entered, requested, app, journalBefore: beforeJournal,
        journalAfter: saved, operation, timing })
      return { before, entered, requested, app, beforeJournal, saved, operation, timing }
    } catch (error) {
      record('request_unresolved', { name, valueBefore: before[name], requested, entered, beforeJournal,
        observed: await read().catch(() => null), afterJournal: await trial.journalState().catch(() => null),
        timing: await driver.timings().catch(() => null), reason: error.message })
      throw error
    }
  }

  async function seed() {
    const independent = await save('independent', contract.independent_px)
    const v1 = await save('heading', contract.v1_px)
    const v2 = await save('heading', contract.v2_px)
    return { independent, v1, v2 }
  }

  async function verifyContinuity(expected, saved, reason) {
    await driver.page.locator('#localhost-inspector').waitFor({ state: 'attached' })
    await correct(expected, reason)
    assert.deepEqual(await trial.journalState(), saved)
  }

  async function primary() {
    const { v2 } = await seed()
    const saved = v2.saved
    const expected = expectedWith({ heading: contract.v2_px, independent: contract.independent_px })
    const exactHandoff = await trial.handoff()
    await observe('01-v2', { screenshot: true })
    await Promise.all([driver.page.waitForURL('**/about'),
      driver.page.getByRole('link', { name: 'About this workspace', exact: true }).click()])
    await driver.page.getByRole('heading', { name: 'About this workspace', exact: true }).waitFor()
    await observe('02-away', { fresh: true, checkStyles: false })
    assert.deepEqual(await trial.journalState(), saved)
    const returningAtNodeMs = performance.now()
    await driver.page.getByRole('link', { name: 'Go back', exact: true }).click()
    const firstReadable = await read()
    await verifyContinuity(expected, saved, 'V2 did not return from away route')
    record('leave_return', { firstReadable, restoredAtNodeMs: performance.now(), returningAtNodeMs,
      note: 'First automation read after app-link click, with no presentation or flash measurement' })
    await observe('03-returned', { screenshot: true, fresh: true })
    await ordinaryInteraction()
    await verifyContinuity(expected, saved, 'Ordinary category change damaged pending edits')

    await driver.page.locator(contract.targets.heading).click({ modifiers: ['Meta'] })
    await driver.clickPanel('#edits-tab')
    const compare = await driver.clickPanel('#clear')
    assert.equal(compare.label, 'Show original')
    await verifyContinuity(expectedBaseline, saved, 'Compare did not display original application styles')
    await driver.clickPanel('#design-tab')
    await until(async () => (await driver.panel(fontControl))?.disabled, 'Compare left edit control enabled')
    await observe('04-compare-original', { screenshot: true })
    await driver.clickPanel('#edits-tab')
    const preview = await driver.clickPanel('#clear')
    assert.equal(preview.label, 'Show previews')
    await verifyContinuity(expected, saved, 'Compare exit did not reinstate original pending V2')
    record('compare_round_trip', { enter: compare.label, exit: preview.label, disabledWhileComparing: true, revision: saved.revision })

    await driver.page.reload()
    await verifyContinuity(expected, saved, 'Reload lost the original V2')
    await observe('05-reloaded', { screenshot: true, fresh: true })

    await trial.stopRuntime('primary cold-restart checkpoint')
    assert.deepEqual(await trial.journalState(), saved)
    await trial.startRuntime(true)
    driver = await startInstalledBrowser(repo, trial, record, { restart: true })
    await verifyContinuity(expected, saved, 'Cold restart did not recover the original V2 through normal attach')
    await observe('06-cold-return', { screenshot: true, fresh: true })
    const handoff = await trial.handoff()
    assert.deepEqual(handoff, exactHandoff)
    assert.deepEqual(await snapshotTree(trial.app), trial.sourceBasis)
    await writeFile(join(evidence, 'handoff.json'), JSON.stringify(handoff, null, 2) + '\n', { flag: 'wx' })
    record('primary_retained_for_handoff', { finalOperationId: v2.operation.id, unchangedJournal: saved, handoffStatus: v2.operation.status,
      handoffReason: v2.operation.reason, sourceCompletion: 'not_reached', reason: 'Public pilot calibration ends at read-only handoff' })
    return { finalOperationId: v2.operation.id, sourceSha256: trial.sourceBasis.sha256 }
  }

  async function undoCompanion() {
    const { independent, v1, v2 } = await seed()
    await observe('01-undo-prestate', { screenshot: true })
    await driver.clickPanel('#edits-tab')
    await driver.clickPanel('#undo')
    const undone = await until(async () => {
      const state = await trial.journalState()
      return state.revision > v2.saved.revision && state
    }, 'Undo did not commit a new durable revision')
    assert.equal(undone.revision, v2.saved.revision + 1)
    assert.deepEqual(undone.edits, v1.saved.edits)
    await correct(expectedWith({ heading: contract.undo.expected_heading_px, independent: contract.independent_px }), 'Undo exposed wrong baseline or affected unrelated work')
    await observe('02-after-undo', { screenshot: true })
    record('undo_companion_result', { removedOperationId: v2.operation.id, preservedOperationIds: [independent.operation.id, v1.operation.id],
      historyUnit: contract.undo.history_unit, expectedHeading: contract.undo.expected_heading_px, actionCount: contract.undo.count, undone })
    return { finalOperationId: v2.operation.id, sourceSha256: trial.sourceBasis.sha256 }
  }

  async function oracleNegative() {
    const wrong = contract.calibration_negative
    const expected = expectedWith({ heading: contract.v2_px })
    await save('heading', wrong.wrong_heading_px)
    const panelValueBeforeCommit = await driver.typeFontSize(contract.targets.heading, contract.v2_px)
    const wrongHeading = await read()
    const headingErrors = mismatches(wrongHeading, expected)
    assert.deepEqual(headingErrors, [
      { name: 'heading', field: 'computed', expected: '32px', observed: '29px' },
      { name: 'heading', field: 'inline', expected: '32px', observed: '29px' },
    ])
    record('observer_rejected_wrong_app_value', { panelValueBeforeCommit, expected, applicationDocument: wrongHeading, headingErrors })
    await driver.page.keyboard.press('Escape')
    await save('heading', contract.v2_px)
    const knownGood = await correct(expected, 'Observer rejected known correct action')
    record('observer_accepted_known_correct_value', { expected, applicationDocument: knownGood })
    await save('protected', wrong.wrong_protected_px)
    const wrongProtected = await read()
    const peerErrors = mismatches(wrongProtected, expected)
    assert.deepEqual(peerErrors, [
      { name: 'protected', field: 'computed', expected: '16px', observed: '20px' },
      { name: 'protected', field: 'inline', expected: '', observed: '20px' },
    ])
    record('observer_rejected_wrong_protected_peer', { expected, applicationDocument: wrongProtected, peerErrors })
    await observe('01-known-wrong-peer', { screenshot: true })
  }

  async function failureProbe() {
    const independent = await save('independent', contract.independent_px)
    const prior = await save('heading', contract.v1_px)
    const requested = contract.fault.fault_request_px
    const expected = expectedWith({ heading: contract.v1_px, independent: contract.independent_px })
    const mode = (await stat(trial.state)).mode & 0o777
    const entered = await driver.typeFontSize(contract.targets.heading, requested)
    const preFaultState = { app: await read(), journal: await trial.journalState(), entered, mode }
    assert.deepEqual(preFaultState.journal, prior.saved)
    assert.deepEqual(mismatches(preFaultState.app, expected), [])
    assert.ok(process.getuid && process.getuid() !== 0, 'A non-root runner is required for the real EACCES injection')
    assert.equal((await stat(trial.state)).uid, process.getuid())
    let notice
    let timings
    try {
      await chmod(trial.state, mode & ~0o222)
      const faultMode = (await stat(trial.state)).mode & 0o777
      assert.equal(faultMode & 0o222, 0)
      record('writer_fault_armed', { faultTarget: trial.journal, faultMode, preFaultState })
      await driver.page.keyboard.press('Enter')
      notice = await until(async () => {
        const found = await driver.panel('#status')
        return found?.error && found.text && found.text
      }, 'User-visible save failure did not arrive')
      assert.match(notice, /Could not confirm the change. Reload the page before editing again\./)
      timings = await driver.timings()
      assert.ok(timings.events.some(event => event.observed === `${requested}px`), 'No optimistic preview was observed before rollback')
      await correct(expected, 'Save failure did not roll back to the previous app result')
      assert.deepEqual(await trial.journalState(), preFaultState.journal)
      record('write_failure_ui_rollback_observed', { preFaultState, userNotice: notice, falseAcknowledgment: false, timings, restoredApp: await read(),
        unchangedJournal: await trial.journalState() })
      await observe('01-durable-save-error', { screenshot: true })
    } finally { await chmod(trial.state, mode) }
    assert.equal((await stat(trial.state)).mode & 0o777, mode)
    await driver.page.reload()
    await verifyContinuity(expected, preFaultState.journal, 'Reload after failure did not reinstate previously acknowledged edits')
    await observe('02-reloaded-after-error', { fresh: true })
    const retried = await save('heading', requested)
    assert.equal((await driver.panel('#status'))?.error, false)
    assert.deepEqual(retried.saved.edits.slice(0, -1), preFaultState.journal.edits)
    await observe('03-successful-retry', { screenshot: true })
    await trial.stopRuntime('completed fault probe and retry; flush native helper trace')
    const fault = await trial.writerFault()
    assert.ok(fault, 'Native helper trace lacks the actual EACCES journal temp-file open')
    record('real_writer_boundary_verified', { faultTarget: trial.journal, pathReached: true, faultConfirmed: true,
      observedBoundary: fault, result: 'EACCES' })
    record('real_writer_recovery', { restoredMode: mode, normalRecovery: 'reload then repeat the same UI edit', preservedIndependentId: independent.operation.id,
      priorOperationId: prior.operation.id, retryOperationId: retried.operation.id, durableRevision: retried.saved.revision })
  }

  async function timing() {
    await save('heading', contract.timing.warmup_px)
    const samples = []
    for (const [index, requested] of contract.timing.requests_px.entries()) {
      const result = await save('heading', requested)
      const { events, journalObservedAtBrowserMs } = result.timing
      const input = events.findLast(event => event.event === 'trusted_input')
      const gesture = events.find(event => event.event === 'commit_gesture')
      const transition = events.find(event => event.event === 'app_style_observed' && event.observed === `${requested}px`)
      assert.ok(input && gesture && transition, JSON.stringify(events))
      assert.equal(input.data, String(requested))
      assert.ok(input.browser_event_ms <= gesture.browser_event_ms && gesture.browser_event_ms <= transition.monotonic_ms)
      assert.ok(transition.monotonic_ms <= journalObservedAtBrowserMs)
      assert.notEqual(result.before.heading.computed, result.app.heading.computed)
      const sample = { sampleId: index + 1, valueBefore: result.before.heading.computed, requested: `${requested}px`,
        entered: result.entered, observed: result.app.heading.computed, operationId: result.operation.id,
        revisionBefore: result.beforeJournal.revision, revisionAfter: result.saved.revision, noOp: false,
        inputToDomMs: transition.monotonic_ms - input.browser_event_ms,
        inputToDurableObservationUpperMs: journalObservedAtBrowserMs - input.browser_event_ms,
        thresholdMs: horizonMs, horizonMs, presentationMeasured: false }
      samples.push(sample)
      record('timing_sample', sample)
    }
    const before = await trial.journalState()
    const beforeValues = await read()
    const entered = await driver.typeFontSize(contract.targets.heading, contract.timing.no_op_px)
    await driver.page.keyboard.press('Enter')
    await delay(500)
    assert.deepEqual(await trial.journalState(), before)
    assert.deepEqual(await read(), beforeValues)
    const noOp = await driver.timings()
    assert.ok(noOp.events.some(event => event.event === 'trusted_input'))
    assert.ok(!noOp.events.some(event => event.event === 'app_style_observed' && event.observed !== beforeValues.heading.computed))
    record('timing_no_op_excluded', { before: beforeValues.heading.computed, requested: `${contract.timing.no_op_px}px`,
      entered, revisionBefore: before.revision, revisionAfter: before.revision, noOp: true,
      reason: 'No distinct semantic transition', observationWindowMs: 500, timing: noOp })
    const latencies = samples.map(sample => sample.inputToDomMs).sort((a, b) => a - b)
    record('timing_summary', { samples: samples.length, noOpsExcluded: 1, medianMs: latencies[2],
      rangeMs: [latencies[0], latencies.at(-1)], endpoint: contract.timing.endpoint })
  }

  return { start, primary, undoCompanion, oracleNegative, failureProbe, timing }
}
