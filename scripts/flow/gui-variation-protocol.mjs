// Switch protocol adapted from Gui (346148c07c0e3df86c8bb0d7a8a8105b9eca47c7).
// See gui-LICENSE and gui-NOTICE alongside this module.
export const VARIATION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
export const ORIGINAL = 'original'
export const EVENT = 'gui:variation'
export const SET_ATTRIBUTE = 'data-gui-variation'
export const CHOICE_ATTRIBUTE = 'data-gui-variant'
export const storageKey = set => EVENT + ':' + set
const selector = set => '[' + SET_ATTRIBUTE + '="' + set + '"]'
const SHOW_TIMEOUT_MS = 3000
const SHOW_POLL_MS = 50

export function writeVariation(window, set, variant) {
  const key = storageKey(set)
  if (variant === null) window.localStorage.removeItem(key)
  else window.localStorage.setItem(key, variant)
  window.dispatchEvent(new window.CustomEvent(EVENT, { detail: { set, variant: variant ?? ORIGINAL } }))
}

export function storedVariation(window, set) {
  return window.localStorage.getItem(storageKey(set))
}

export function renderedVariation(document, set, target) {
  if (!VARIATION_ID.test(set) || !document.defaultView) return null
  const visible = Array.from(document.querySelectorAll(selector(set))).filter(node =>
    node.getClientRects().length && document.defaultView.getComputedStyle(node).visibility === 'visible')
  if (target?.key || target?.id) {
    const escape = document.defaultView.CSS.escape
    const identity = target.key ? '[data-inspector-target="' + escape(target.key) + '"]' : '#' + escape(target.id)
    const selected = Array.from(document.querySelectorAll(identity))
    if (selected.length !== 1 || !visible.some(root => root.contains(selected[0]))) return null
  }
  const ids = new Set(visible.map(node => node.getAttribute(CHOICE_ATTRIBUTE)))
  return ids.size === 1 ? ids.values().next().value : null
}

export async function waitForVariation(document, set, variant, current, target) {
  const until = performance.now() + SHOW_TIMEOUT_MS
  while (current()) {
    const observed = renderedVariation(document, set, target)
    if (observed === variant || performance.now() >= until) return observed
    await new Promise(resolve => setTimeout(resolve, SHOW_POLL_MS))
  }
  return null
}

export function variationChoices(alternatives) {
  if (!Array.isArray(alternatives) || alternatives.length !== 2) throw Error('The response must provide two alternatives.')
  const ids = new Set([ORIGINAL])
  const names = new Set(['original'])
  const options = [{ id: ORIGINAL, name: 'Original' }]
  for (const item of alternatives) {
    const id = item?.id
    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    if (typeof id !== 'string' || !VARIATION_ID.test(id) || ids.has(id) ||
        !name || name.length > 40 || names.has(name.toLowerCase())) {
      throw Error('Each alternative needs a distinct lowercase ID and a distinct short name.')
    }
    ids.add(id)
    names.add(name.toLowerCase())
    options.push({ id, name })
  }
  return options
}
