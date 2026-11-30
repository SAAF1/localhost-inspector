import {
  CHOICE_ATTRIBUTE, ORIGINAL, SET_ATTRIBUTE, renderedVariation, storedVariation, waitForVariation, writeVariation,
} from './gui-variation-protocol.mjs'

const samePreview = (a, b) => a?.document === b?.document && a?.sourceGeneration === b?.sourceGeneration &&
  a?.route === b?.route && a?.frame === b?.frame
const stateIdentity = state => [state?.setId, state?.revision, state?.sourceDigest, state?.stale, state?.enabled].join('/')

export function createGuiVariationRelay(getPreview, changed, initialChoice) {
  let context
  let state
  let ack
  let wanted
  let switching = false
  let sequence = 0
  let observer
  let note = ''

  function usable(preview) {
    return state?.phase === 'ready' && state.enabled && !state.stale && preview?.document?.defaultView &&
      preview.frame === state.frame && preview.route === state.route && Boolean(preview.sourceGeneration)
  }

  function report() {
    changed({ ack, wanted, switching, note, available: Boolean(usable(context)) })
  }

  function invalidate() {
    sequence++
    ack = wanted = null
    switching = false
    note = ''
  }

  function matches(preview, id) {
    return usable(preview) && samePreview(preview, getPreview()) &&
      renderedVariation(preview.document, state.setId, state.target) === id
  }

  function check() {
    if (!ack) return null
    if (matches(context, ack.choiceId)) return ack
    ack = null
    note = 'The choice changed in the app. Select a choice or retry to verify it again.'
    report()
    return null
  }

  async function activate(id) {
    if (!usable(context) || !state.choices.some(choice => choice.id === id)) return
    if (!samePreview(context, getPreview())) {
      connect()
      return
    }
    const version = ++sequence
    const preview = context
    const { setId } = state
    const current = () => version === sequence && usable(preview) && samePreview(preview, getPreview())
    ack = null
    wanted = id
    switching = true
    note = 'Waiting for the app to show the choice…'
    report()
    try {
      writeVariation(preview.document.defaultView, setId, id)
      await waitForVariation(preview.document, setId, id, current, state.target)
      if (!current()) return
      if (matches(preview, id)) {
        ack = { choiceId: id, frame: preview.frame, route: preview.route, generation: preview.sourceGeneration,
          sourceDigest: state.sourceDigest }
        note = 'Showing ' + state.choices.find(choice => choice.id === id).name + '.'
      } else {
        note = 'The app did not render the choice. Check the candidate app or retry the switch.'
      }
    } catch {
      if (current()) note = 'This app document could not store or render the choice.'
    } finally {
      if (version === sequence) {
        switching = false
        if (samePreview(preview, getPreview())) report()
        else connect()
      }
    }
  }

  function connect(nextState = state) {
    const preview = getPreview()
    if (samePreview(context, preview) && stateIdentity(state) === stateIdentity(nextState) && state?.phase === nextState?.phase) return
    observer?.disconnect()
    invalidate()
    context = preview
    state = nextState
    report()
    if (!usable(context)) return
    const document = context.document
    observer = new document.defaultView.MutationObserver(() => { if (!switching) check() })
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
      attributeFilter: [SET_ATTRIBUTE, CHOICE_ATTRIBUTE, 'class', 'style', 'hidden'] })
    try {
      const stored = storedVariation(document.defaultView, state.setId)
      const desired = stored ?? (initialChoice?.setId === state.setId ? initialChoice.choiceId : ORIGINAL)
      void activate(state.choices.some(choice => choice.id === desired) ? desired : ORIGINAL)
    } catch {
      note = 'The candidate app could not load the saved choice.'
      report()
    }
  }

  function removePreference(set) {
    const window = context?.document?.defaultView
    if (!window) return
    try { writeVariation(window, set, null) } catch { /* Preference is optional. */ }
  }

  return { activate, check, connect, removePreference }
}
