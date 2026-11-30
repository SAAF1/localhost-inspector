export function mountSharedSource(toolbar, getRoute, currentObservation, refreshInspector) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Review shared edits'
  button.className = 'source-action'
  toolbar.prepend(button)
  const dialog = document.createElement('dialog')
  dialog.className = 'source-review-dialog'
  dialog.setAttribute('aria-label', 'Review shared source edits')
  dialog.innerHTML = `<form method="dialog"><h2>Review shared edits</h2>
    <label>Pending shared edit<select></select></label>
    <button type="button" data-action="revalidate" hidden>Revalidate shared edit</button>
    <button type="button" data-action="prepare">Apply to source and prepare review</button>
    <section hidden>
      <a target="_blank" rel="noopener">Open ordinary app</a>
      <label>Result you observed<textarea name="outcome" maxlength="800"></textarea></label>
      <label>Unaffected use and app behavior you checked<textarea name="protectedBehavior" maxlength="2000"></textarea></label>
      <button type="button" data-action="confirm">Confirm verified source</button>
    </section>
    <output role="status"></output><button>Close</button></form>`
  document.body.append(dialog)
  const select = dialog.querySelector('select')
  const status = dialog.querySelector('output')
  const section = dialog.querySelector('section')
  const prepare = dialog.querySelector('[data-action=prepare]')
  const revalidate = dialog.querySelector('[data-action=revalidate]')
  let revision, ticket, busy = false
  async function send(type, extra = {}) {
    const response = await fetch('./shared-source', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, expectedRevision: revision, id: select.value, ...extra }) })
    const result = await response.json()
    if (!response.ok || !result.ok) throw Error(result.error || 'Source review failed.')
    return result.value
  }
  async function run(work) {
    if (busy) return
    busy = true
    for (const el of dialog.querySelectorAll('select,[data-action]')) el.disabled = true
    try { await work() } catch (error) { status.textContent = error.message }
    finally {
      busy = false
      for (const el of dialog.querySelectorAll('select,[data-action]')) el.disabled = !select.options.length
    }
  }
  function clearReview() {
    ticket = null
    section.hidden = true
    for (const el of section.querySelectorAll('textarea')) el.value = ''
  }
  async function load() {
    const data = await send('list')
    revision = data.revision
    select.replaceChildren(...data.operations.map(row => new Option(
      row.tag + ' · ' + row.requested + ' corners · ' + row.route.split('?')[0], row.id)))
    revalidate.hidden = !currentObservation()?.pendingIds?.includes(select.value)
    status.textContent = select.options.length ? '' : 'There are no pending shared corner edits.'
  }
  button.onclick = () => {
    if (busy) return
    dialog.showModal()
    clearReview()
    void run(load)
  }
  select.onchange = () => {
    clearReview()
    revalidate.hidden = !currentObservation()?.pendingIds?.includes(select.value)
  }
  revalidate.onclick = () => run(async () => {
    const observed = currentObservation()
    if (!observed || !observed.pendingIds.includes(select.value)) throw Error('Select the updated shared element and reopen this review.')
    const result = await send('revalidate', { observed })
    const refreshed = await refreshInspector(result.revision)
    await load()
    status.textContent = Number.isSafeInteger(refreshed)
      ? 'The original pending edit now uses the updated source baseline.'
      : 'The journal was revalidated. Reopen its app page to see the current preview.'
  })
  prepare.onclick = () => run(async () => {
    clearReview()
    status.textContent = 'Checking the saved edit and building the ordinary application…'
    const result = await send('prepare', { route: getRoute() })
    ticket = result.ticket
    revision = result.revision
    section.querySelector('a').href = result.url
    section.hidden = false
    status.textContent = 'Source applied. Check the ordinary app before confirming.'
  })
  dialog.querySelector('[data-action=confirm]').onclick = () => run(async () => {
    const confirmation = Object.fromEntries(new FormData(dialog.querySelector('form')))
    const result = await send('confirm', { ticket, confirmation })
    await refreshInspector(result.revision)
    clearReview()
    await load()
    status.textContent = 'Source verified. The completed preview has been retired.'
  })
}
