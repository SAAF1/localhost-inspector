import { ORIGINAL, VARIATION_ID, storedVariation } from './gui-variation-protocol.mjs'
import { createGuiVariationRelay } from './gui-variation-relay.mjs'

const active = new Set(['generating', 'ready', 'keeping', 'awaiting-candidate-verification',
  'awaiting-original-verification', 'recovered', 'applying', 'application-conflict',
])
const canDiscard = new Set(['ready', 'keeping', 'awaiting-candidate-verification', 'recovered'])
const awaitingReview = new Set(['awaiting-candidate-verification', 'awaiting-original-verification'])
const labels = {
  generating: 'Waiting for your source agent to return two alternatives.',
  keeping: 'Waiting for your source agent to return the chosen treatment as ordinary source.',
  'awaiting-candidate-verification': 'Review the cleaned candidate. Confirming it applies the proposal to the original source.',
  'awaiting-original-verification': 'The proposal was applied to the original source. Review that application before accepting the choice.',
  applying: 'The source application was interrupted. Recover it before continuing.',
  'application-conflict': 'Original source changed during the unaccepted application. Its recovery checkpoint is available.',
  recovered: 'The unaccepted original application was recovered. The candidate and choice are available to review again.',
  discarded: 'The alternatives were discarded.',
  accepted: 'The chosen design was verified in the original application and accepted.',
}

export function requestedGuiChoice(window, state) {
  if (state?.phase !== 'ready' || typeof state.setId !== 'string' || !VARIATION_ID.test(state.setId)) return null
  try {
    const choiceId = storedVariation(window, state.setId)
    return state.choices?.some(choice => choice.id === choiceId) ? { setId: state.setId, choiceId } : null
  } catch { return null }
}

export function mountGuiAlternatives(toolbar, {
  getPreview, returnToView, endpoint = './gui-alternatives', originalUrl, initialChoice, onState, onVariation,
} = {}) {
  const document = toolbar.ownerDocument
  const control = document.createElement('div')
  control.className = 'gui-alternatives'
  control.innerHTML = `
    <button class="gui-toggle" type="button" aria-expanded="false" aria-controls="gui-panel">Alternatives</button>
    <section id="gui-panel" class="gui-panel" aria-label="Source alternatives" hidden>
      <div data-gui="create" hidden>
        <p data-gui="selection"></p>
        <label>What two designs would you like to explore?<textarea data-gui="intent" rows="3" maxlength="8000"></textarea></label>
        <button type="button" data-gui="begin">Create source request</button>
      </div>
      <div data-gui="handoff" hidden>
        <label>Source agent request<textarea data-gui="request" rows="5" readonly></textarea></label>
        <div class="gui-actions">
          <button type="button" data-gui="copy">Copy request</button>
          <a data-gui="download" download="inspector-source-request.json">Download request</a>
        </div>
        <label>Import the source agent’s JSON result <input data-gui="result" type="file" accept=".json,application/json"></label>
        <button type="button" data-gui="reissue" hidden>Reissue request</button>
        <button type="button" data-gui="cancel-request" hidden>End request</button>
      </div>
      <div data-gui="switch" hidden>
        <label>Show an alternative <select data-gui="choices"></select></label>
        <button type="button" data-gui="return-view" hidden>Return to saved alternative view</button>
        <div class="gui-actions">
          <button type="button" data-gui="keep">Keep this</button>
          <button type="button" data-gui="retry" hidden>Retry switch</button>
        </div>
      </div>
      <div data-gui="candidate-recovery" hidden>
        <button type="button" data-gui="resume-candidate">Finish candidate update</button>
        <button type="button" data-gui="restore-candidate">Restore previous candidate source</button>
      </div>
      <p data-gui="scope" hidden></p>
      <div data-gui="review" hidden>
        <button type="button" data-gui="begin-review">Prepare ordinary app review</button>
        <div data-gui="review-details" hidden>
          <a data-gui="review-link" target="_blank" rel="noopener">Open ordinary app</a>
          <label>Chosen design you observed<textarea data-gui="outcome" rows="2" maxlength="2000"></textarea></label>
          <label>Unchanged use and ordinary behavior you checked<textarea data-gui="protected" rows="2" maxlength="2000"></textarea></label>
          <button type="button" data-gui="confirm-review">Confirm review</button>
        </div>
      </div>
      <div class="gui-actions">
        <button type="button" data-gui="discard" hidden>Discard alternatives…</button>
        <button type="button" data-gui="recover-application" hidden>Recover unaccepted source application…</button>
        <button type="button" data-gui="retry-application" hidden>Review candidate again</button>
        <a data-gui="original" target="_blank" rel="noopener" hidden>Open original app</a>
      </div>
      <output data-gui="status" role="status" aria-live="polite"></output>
    </section>
    <dialog aria-label="Confirm source recovery" data-gui="dialog">
      <form method="dialog">
        <p data-gui="dialog-text"></p>
        <div class="gui-actions">
          <button value="cancel" autofocus>Cancel</button>
          <button data-gui="confirm" value="confirm"></button>
        </div>
      </form>
    </dialog>`
  toolbar.prepend(control)
  const element = name => control.querySelector('[data-gui="' + name + '"]')
  const toggle = control.firstElementChild
  const panel = control.querySelector('section')
  const dialog = element('dialog')
  const choices = element('choices')
  const intent = element('intent')
  const window = document.defaultView
  const link = element('original')
  if (originalUrl) link.href = originalUrl

  let state
  let runtime = {}
  let busy = false
  let review
  let download
  let requestText
  let options
  let error = ''
  let confirmAction

  const relay = createGuiVariationRelay(getPreview, value => {
    runtime = value
    onVariation?.(value.ack && { setId: state.setId, ...value.ack })
    render()
  }, initialChoice)
  function selection(view = getPreview()) {
    const { document, route, frame, sourceGeneration, selection } = view ?? {}
    if (!sourceGeneration || !selection?.generation || !selection.node?.isConnected ||
        selection.node.ownerDocument !== document) return null
    return { route, frame, generation: sourceGeneration + ':' + selection.generation,
      target: selection.target, authoredOwner: selection.authoredOwner }
  }

  function render() {
    const phase = state?.mutable && !state.candidateRecovery ? state.phase : undefined
    const view = getPreview()
    const live = selection(view)
    element('create').hidden = !state?.enabled || Boolean(state.candidateRecovery) || active.has(phase)
    element('selection').textContent = live?.target
      ? 'Selected ' + (live.target.text || live.target.tag) : 'Command-click an element in the live app.'
    element('begin').disabled = busy || !live?.target || !intent.value.trim()
    element('handoff').hidden = !state?.request || !phase
    if (state?.request?.requestId !== requestText) {
      requestText = state?.request?.requestId
      if (download) window.URL.revokeObjectURL(download)
      if (state?.request) {
        const json = JSON.stringify(state.request, null, 2)
        element('request').value = json
        download = window.URL.createObjectURL(new window.Blob([json], { type: 'application/json' }))
        element('download').href = download
      }
    }
    element('result').disabled = busy || state?.requestStale
    element('reissue').hidden = !state?.requestStale
    element('cancel-request').hidden = phase !== 'generating'
    element('switch').hidden = phase !== 'ready'
    element('return-view').hidden = !returnToView || !state?.enabled || !state?.frame || !state?.route ||
      (view?.frame === state.frame && view?.route === state.route)
    element('return-view').disabled = busy
    element('candidate-recovery').hidden = !state?.candidateRecovery
    element('resume-candidate').disabled = element('restore-candidate').disabled = busy
    if (options !== state?.choices) {
      options = state?.choices
      choices.replaceChildren(new window.Option('Choose Original, A, or B', ''))
      choices.options[0].disabled = true
      for (const choice of options ?? []) choices.add(new window.Option(choice.name, choice.id))
    }
    choices.value = runtime.ack?.choiceId ?? ''
    choices.disabled = busy || !runtime.available
    element('keep').disabled = busy || !runtime.ack || runtime.ack.choiceId === ORIGINAL
    element('retry').hidden = !runtime.wanted || runtime.ack || runtime.switching
    element('discard').hidden = !canDiscard.has(phase)
    element('recover-application').hidden = !state?.originalRecovery
    element('retry-application').hidden = phase !== 'recovered'
    element('review').hidden = !awaitingReview.has(phase)
    element('begin-review').hidden = Boolean(review)
    element('begin-review').disabled = busy || !state?.reviewAvailable || (phase === 'awaiting-candidate-verification' && state.stale)
    element('review-details').hidden = !review
    if (review) element('review-link').href = review.url
    element('scope').hidden = !state?.owner || !active.has(phase)
    element('scope').textContent = state?.owner ? 'Source owner: ' + state.owner : ''
    link.hidden = !originalUrl || !active.has(phase)
    for (const action of ['discard', 'cancel-request', 'reissue', 'recover-application', 'retry-application', 'confirm-review']) {
      element(action).disabled = busy
    }
    const status = element('status')
    status.value = error || state?.conflict ||
      (state?.candidateRecovery && ('An interrupted update is saved for ' + state.candidateRecovery.path + '.')) ||
      (state?.phase === 'accepted' && labels.accepted) || (state?.stale && phase === 'ready'
      ? 'Candidate source changed. Reconcile the owner or discard the alternatives after checking the file.'
      : (phase === 'ready' && !runtime.available
        ? 'Open the saved proposal frame to verify a choice.'
        : runtime.note || labels[phase] || (state ? '' : 'Loading proposal…')))
    if (!error && awaitingReview.has(phase) && !state.reviewAvailable) status.value += ' Ordinary app review is unavailable in this session.'
  }

  function update(next) {
    const prior = state
    state = next
    if (prior?.setId && prior.setId === state.setId && ['discarded', 'accepted'].includes(state.phase)) relay.removePreference(prior.setId)
    if (prior?.setId !== state.setId || prior?.phase !== state.phase) {
      review = undefined
      element('outcome').value = element('protected').value = ''
    }
    if (next.review) review = next.review
    relay.connect(state)
    onState?.(state)
    render()
  }

  async function request(action, details) {
    const response = await window.fetch(endpoint, action && {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, setId: state?.setId, revision: state?.revision ?? null, ...details }),
    })
    const result = await response.json()
    if (!response.ok) throw Error(result.error)
    return result
  }

  async function refresh() {
    if (busy) return
    try {
      const next = await request()
      if (!busy && (state?.revision === null || state?.revision === undefined || next.revision >= state.revision)) update(next)
    } catch (failure) {
      error = failure.message
      render()
    }
  }

  async function act(action, details) {
    if (busy) return
    busy = true
    error = ''
    render()
    try {
      update(await request(action, details))
      if (action === 'begin') intent.value = ''
    } catch (failure) {
      error = failure.message
      if (action === 'confirm-review') review = undefined
    } finally {
      busy = false
      render()
    }
  }

  function confirm(action, text, label) {
    confirmAction = action
    dialog.returnValue = ''
    element('dialog-text').textContent = text
    element('confirm').textContent = label
    dialog.showModal()
  }

  toggle.onclick = () => {
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
    if (!panel.hidden) void refresh()
  }
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    toggle.click()
    toggle.focus()
  })
  intent.oninput = render
  element('begin').onclick = () => void act('begin', { request: intent.value, selection: selection() })
  element('copy').onclick = async () => {
    const field = element('request')
    field.select()
    try { await window.navigator.clipboard.writeText(field.value) }
    catch { field.focus() }
  }
  element('result').onchange = async event => {
    const field = event.target
    const file = field.files[0]
    field.value = ''
    if (!file) return
    try {
      if (file.size > 6 * 1024 * 1024) throw Error('The source response is too large.')
      await act('submit-result', { result: JSON.parse(await file.text()) })
    } catch (failure) {
      error = failure.message
      render()
    }
  }
  choices.onchange = () => { error = ''; void relay.activate(choices.value) }
  element('retry').onclick = () => { error = ''; void relay.activate(runtime.wanted) }
  element('return-view').onclick = async () => {
    if (busy) return
    busy = true
    error = ''
    render()
    try {
      if (!await returnToView(state.frame, state.route)) throw Error('The saved alternative view could not be reopened.')
      relay.connect(state)
    } catch (failure) {
      error = failure.message
    } finally {
      busy = false
      render()
    }
  }
  element('keep').onclick = () => {
    const render = relay.check()
    if (render) void act('keep', { render })
  }
  element('discard').onclick = () => confirm('discard',
    'Restore the entire alternatives owner ' + state.owner + ' in the candidate? Changes to other files stay in place.',
    'Discard alternatives')
  element('recover-application').onclick = () => confirm('recover-application',
    'Reverse the unaccepted source application in the original working copy? Recovery checks for overlapping source changes.',
    'Recover source application')
  element('resume-candidate').onclick = () => void act('recover-candidate', { checkpoint: state.candidateRecovery.checkpoint, complete: true })
  element('restore-candidate').onclick = () => void act('recover-candidate', { checkpoint: state.candidateRecovery.checkpoint, complete: false })
  dialog.onclose = () => {
    if (dialog.returnValue === 'confirm') void act(confirmAction)
  }
  for (const action of ['cancel-request', 'reissue', 'retry-application', 'begin-review']) {
    element(action).onclick = () => void act(action)
  }
  element('confirm-review').onclick = () => void act('confirm-review', {
    ticket: review?.ticket, confirmation: { outcome: element('outcome').value, protectedBehavior: element('protected').value },
  })

  void refresh()
  return {
    preference: () => requestedGuiChoice(window, state),
    connect() { relay.connect(); render() },
    refresh,
  }
}
