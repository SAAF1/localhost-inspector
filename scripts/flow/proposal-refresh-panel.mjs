import { VARIATION_ID } from './gui-variation-protocol.mjs'

const setParameter = 'refresh-alternatives'
const choiceParameter = 'refresh-choice'

function validChoice(setId, choiceId) {
  return typeof setId === 'string' && VARIATION_ID.test(setId) &&
    typeof choiceId === 'string' && VARIATION_ID.test(choiceId)
}

export function refreshedWorkspaceUrl(address, pathname, preference) {
  const url = new URL(address)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password ||
      !url.port || url.pathname !== pathname) throw Error('The refreshed Studio address was unavailable.')
  const params = new URLSearchParams(url.hash.slice(1))
  const transfer = validChoice(preference?.setId, preference?.choiceId)
  if (!transfer && !params.has(setParameter) && !params.has(choiceParameter)) return url
  params.delete(setParameter)
  params.delete(choiceParameter)
  if (transfer) {
    params.set(setParameter, preference.setId)
    params.set(choiceParameter, preference.choiceId)
  }
  url.hash = params.toString()
  return url
}

export function consumeRefreshedChoice(window) {
  const url = new URL(window.location.href)
  const params = new URLSearchParams(url.hash.slice(1))
  const sets = params.getAll(setParameter)
  const choices = params.getAll(choiceParameter)
  if (!sets.length && !choices.length) return null
  params.delete(setParameter)
  params.delete(choiceParameter)
  url.hash = params.toString()
  window.history.replaceState(window.history.state, '', url.href)
  return sets.length === 1 && choices.length === 1 && validChoice(sets[0], choices[0])
    ? { setId: sets[0], choiceId: choices[0] } : null
}

export function mountProposalRefresh(toolbar, getContext, getPreference) {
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
      const preference = getPreference?.()
      const response = await window.fetch('./proposal-refresh', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(getContext()),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.error)
      window.location.assign(refreshedWorkspaceUrl(result.workspace, window.location.pathname, preference).href)
    } catch (error) {
      status.value = error.message
      button.disabled = false
    }
  }
}
