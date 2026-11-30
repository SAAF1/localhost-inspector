import { ORIGINAL, renderedVariation, storedVariation, waitForVariation, writeVariation } from './gui-variation-protocol.mjs'

export function mountGuiAlternatives(toolbar, getFrame) {
  const control = document.createElement('div')
  control.className = 'gui-alternatives'
  control.innerHTML = `
    <button type="button" aria-expanded="false" aria-controls="gui-alternatives-panel">Alternatives</button>
    <section id="gui-alternatives-panel" aria-label="Source alternatives" hidden>
      <p id="gui-selection"></p>
      <label id="gui-request-label">What would you like to explore?<textarea rows="3"></textarea></label>
      <button id="gui-create" type="button">Create source request</button>
      <label id="gui-handoff-label" hidden>Source agent request<textarea rows="6" readonly></textarea></label>
      <button id="gui-copy" type="button" hidden>Copy request</button>
      <label id="gui-publish-label" hidden>Agent’s alternative IDs and names<textarea rows="3"></textarea></label>
      <button id="gui-publish" type="button" hidden>Show alternatives</button>
      <button id="gui-cancel-request" type="button" hidden>End request</button>
      <div id="gui-switch" hidden>
        <button id="gui-previous" type="button" aria-label="Previous alternative">‹</button>
        <select aria-label="Rendered alternative"></select>
        <button id="gui-next" type="button" aria-label="Next alternative">›</button>
      </div>
      <button id="gui-keep" type="button" hidden>Keep this</button>
      <button id="gui-discard" type="button" hidden>Discard alternatives…</button>
      <button id="gui-retry" type="button" hidden>Retry switch</button>
      <button id="gui-cleanup" type="button" hidden>Check source cleanup</button>
      <p id="gui-shared" hidden>One app and one build. Inspector edits are shared across alternatives.</p>
      <output role="status" aria-live="polite"></output>
    </section>`
  toolbar.prepend(control)
  const byId = name => control.querySelector('#gui-' + name)
  const toggle = control.firstElementChild
  const panel = byId('alternatives-panel')
  const selectionLabel = byId('selection')
  const requestLabel = byId('request-label')
  const requestText = requestLabel.querySelector('textarea')
  const create = byId('create')
  const handoffLabel = byId('handoff-label')
  const handoffText = handoffLabel.querySelector('textarea')
  const copy = byId('copy')
  const publishLabel = byId('publish-label')
  const publishText = publishLabel.querySelector('textarea')
  const publish = byId('publish')
  const cancelRequest = byId('cancel-request')
  const switcher = byId('switch')
  const select = switcher.querySelector('select')
  const previous = byId('previous')
  const next = byId('next')
  const keep = byId('keep')
  const discard = byId('discard')
  const retry = byId('retry')
  const checkCleanup = byId('cleanup')
  const status = panel.querySelector('output')
  const dialog = document.createElement('dialog')
  dialog.innerHTML = `
    <form method="dialog">
      <p>Restore the file that created these alternatives? Changes in other files stay in place.</p>
      <button value="cancel" autofocus>Cancel</button>
      <button value="discard">Discard alternatives</button>
    </form>`
  dialog.setAttribute('aria-label', 'Confirm discard')
  control.append(dialog)
  const discardScope = dialog.querySelector('p')
  const confirmDiscard = dialog.querySelector('[value="discard"]')

  let session
  let doc
  let selectedNode
  let ready = false
  let busy = false
  let switching = false
  let request = 0
  let observed = null
  let lastVerified = null
  let retryId
  let observer
  let selectChoices

  function selection() {
    if (!selectedNode?.isConnected || selectedNode.ownerDocument !== doc || doc !== getFrame().contentDocument) return null
    return {
      route: doc.location.pathname + doc.location.hash.split('?')[0],
      tag: selectedNode.localName,
      text: selectedNode.textContent.trim().replace(/\s+/g, ' ').slice(0, 160),
      classes: [...selectedNode.classList].slice(0, 8).join(' '),
    }
  }

  function render() {
    const phase = session?.phase
    const picked = selection()
    const pending = busy || switching
    selectionLabel.hidden = requestLabel.hidden = create.hidden = !ready || Boolean(phase)
    selectionLabel.textContent = picked ? 'Selected ' + (picked.text || picked.tag) : 'Select an element with Command-click.'
    create.disabled = pending || !picked || !requestText.value.trim()
    handoffLabel.hidden = copy.hidden = !session?.handoff
    if (session?.handoff) handoffText.value = JSON.stringify(session.handoff, null, 2)
    publishLabel.hidden = publish.hidden = cancelRequest.hidden = phase !== 'request'
    switcher.hidden = keep.hidden = discard.hidden = byId('shared').hidden = phase !== 'ready'
    retry.hidden = phase !== 'ready' || !retryId
    checkCleanup.hidden = phase !== 'keep'
    if (session?.choices !== selectChoices) {
      selectChoices = session?.choices
      select.replaceChildren(new Option('No verified alternative', ''))
      select.options[0].disabled = true
      for (const choice of selectChoices ?? []) select.add(new Option(choice.name, choice.id))
    }
    select.value = observed ?? ''
    select.disabled = previous.disabled = next.disabled = pending
    keep.disabled = pending || !observed
    publish.disabled = discard.disabled = retry.disabled = cancelRequest.disabled = checkCleanup.disabled = pending
  }

  async function api(action, details) {
    const response = await fetch('./gui-alternatives', action && {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, set: session?.set, ...details }),
    })
    const result = await response.json()
    if (!response.ok) throw Error(result.error)
    return result
  }

  function message(text) { status.value = text }

  function actual(document) {
    if (!document?.defaultView || document !== getFrame().contentDocument) return null
    const id = renderedVariation(document, session.set)
    return session.choices.some(choice => choice.id === id) ? id : null
  }

  async function activate(id) {
    if (session?.phase !== 'ready' || !doc?.defaultView || doc !== getFrame().contentDocument) return
    const version = ++request
    const document = doc
    const { set } = session
    const current = () => version === request && session?.set === set && document === getFrame().contentDocument
    const last = actual(document)
    observed = null
    switching = true
    retryId = null
    message('Checking the app render…')
    render()
    try {
      writeVariation(document.defaultView, set, id)
      const shown = await waitForVariation(document, set, id, current)
      if (!current()) return
      if (shown === id) {
        observed = lastVerified = id
        message('Verified in the app.')
      } else {
        retryId = id
        // Restore the last observed request so a reload cannot silently apply the failed flip.
        if (last && last !== id) {
          writeVariation(document.defaultView, set, last)
          const restored = await waitForVariation(document, set, last, current)
          if (!current()) return
          observed = restored === last && lastVerified === last ? last : null
        }
        lastVerified = observed
        message(observed ? 'The app did not switch. The previous alternative is still showing.' :
          'The app did not render the requested alternative. Check the app or retry.')
      }
    } catch (error) {
      if (current()) {
        retryId = id
        message(error.message)
      }
    } finally {
      if (version === request) {
        switching = false
        render()
      }
    }
  }

  function restoreRender() {
    if (session?.phase !== 'ready' || !doc?.defaultView) return
    try {
      const stored = storedVariation(doc.defaultView, session.set)
      const requested = session.choices.some(choice => choice.id === stored) ? stored : ORIGINAL
      void activate(requested)
    } catch (error) { message(error.message) }
  }

  async function update(action, details) {
    if (busy || switching) return
    busy = true
    render()
    try {
      const result = await api(action, details)
      if (result?.cleanup || result?.discarded) {
        const receipt = result.cleanup ?? result.discarded
        session = null
        observed = lastVerified = retryId = null
        if (doc?.defaultView) writeVariation(doc.defaultView, receipt.set, null)
        message(result.cleanup ? 'Source cleanup detected. Verify the ordinary app before accepting the design.' :
          'Alternatives discarded. The original source file was restored.')
      } else {
        session = result
        if (action === 'publish') void activate(session.choices[1].id)
        else if (action === 'keep') message('Send the request to your source agent, then check source cleanup.')
        else message(session ? 'Send this request to your source agent and enter its two alternatives below.' : '')
      }
    } catch (error) {
      message(error.message)
      if (action === 'discard') showDiscardDialog(error.message)
    } finally {
      busy = false
      render()
    }
  }

  function step(offset) {
    const choices = session.choices
    const index = choices.findIndex(choice => choice.id === observed)
    void activate(choices[(Math.max(0, index) + offset + choices.length) % choices.length].id)
  }

  toggle.onclick = () => {
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded', String(!panel.hidden))
  }
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    toggle.click()
    toggle.focus()
  })
  requestText.oninput = render
  create.onclick = () => void update('begin', { request: requestText.value, selection: selection() })
  copy.onclick = async () => {
    handoffText.select()
    try {
      await navigator.clipboard.writeText(handoffText.value)
      message('Request copied.')
    } catch { message('Request selected. Copy it with your keyboard.') }
  }
  publish.onclick = () => {
    let alternatives
    try { alternatives = JSON.parse(publishText.value) }
    catch { return message('Enter the two alternatives as a JSON array.') }
    void update('publish', { alternatives })
  }
  cancelRequest.onclick = () => void update('cancel-request')
  select.onchange = () => void activate(select.value)
  previous.onclick = () => step(-1)
  next.onclick = () => step(1)
  retry.onclick = () => void activate(retryId)
  keep.onclick = () => {
    if (observed && actual(doc) === observed) return void update('keep', { variant: observed })
    observed = null
    message('The verified alternative is no longer showing.')
    render()
  }
  checkCleanup.onclick = () => void update('check-cleanup')
  function showDiscardDialog(conflict) {
    dialog.returnValue = ''
    dialog.setAttribute('aria-label', conflict ? 'Discard conflict' : 'Confirm discard')
    discardScope.textContent = conflict || 'Restore the file that created these alternatives? Changes in other files stay in place.'
    confirmDiscard.hidden = Boolean(conflict)
    dialog.showModal()
  }
  discard.onclick = () => showDiscardDialog()
  dialog.onclose = () => {
    if (dialog.returnValue === 'discard') void update('discard')
  }

  void api().then(result => {
    session = result
    ready = true
    if (session?.phase === 'ready') restoreRender()
    else message(session ? 'A source request is open.' : 'Alternatives are available while this workspace server stays open.')
    render()
  }).catch(error => message(error.message))

  return {
    connect(document) {
      if (doc === document) return
      observer?.disconnect()
      doc = document
      selectedNode = null
      observed = lastVerified = null
      switching = false
      request++
      if (document?.URL !== 'about:blank') {
        document?.addEventListener('workspace-inspector-selection', event => {
          if (document !== doc) return
          const target = event.composedPath()[0]
          selectedNode = target?.nodeType === 1 ? target : null
          render()
        })
        if (document?.body) {
          observer = new MutationObserver(() => {
            if (doc !== document || switching || session?.phase !== 'ready' || !lastVerified) return
            const current = actual(document) === lastVerified ? lastVerified : null
            if (observed === current) return
            observed = current
            message(observed ? 'Verified in the app.' : 'The verified alternative is no longer showing.')
            render()
          })
          observer.observe(document.body, { childList: true, subtree: true, attributes: true,
            attributeFilter: ['data-gui-variation', 'data-gui-variant', 'hidden'] })
        }
        restoreRender()
      }
      render()
    },
  }
}
