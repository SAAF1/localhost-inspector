export function mountProposalRefresh(toolbar, getContext) {
  const document = toolbar.ownerDocument
  const window = document.defaultView
  const button = document.createElement('button')
  button.className = 'source-action'
  button.type = 'button'
  button.textContent = 'Refresh proposal'
  const status = document.createElement('output')
  status.setAttribute('role', 'status')
  status.hidden = true
  toolbar.prepend(button, status)

  button.onclick = async () => {
    button.disabled = true
    status.hidden = false
    status.value = 'Refreshing the proposal from current source…'
    try {
      const response = await window.fetch('./proposal-refresh', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(getContext()),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.error)
      const next = new URL(result.workspace)
      if (next.protocol !== 'http:' || next.hostname !== '127.0.0.1' || next.username || next.password ||
          !next.port || next.pathname !== window.location.pathname) throw Error('The refreshed Studio address was unavailable.')
      window.location.assign(next.href)
    } catch (error) {
      status.value = error.message
      button.disabled = false
    }
  }
}
