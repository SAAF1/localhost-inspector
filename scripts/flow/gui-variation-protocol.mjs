// Adapted from Gui src/main/variations.ts at 346148c07c0e3df86c8bb0d7a8a8105b9eca47c7.
// See docs/experiments/a5/upstream/ for the upstream license and notices.
export const VARIATION_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
export const ORIGINAL = 'original'
const storageKey = set => `gui:variation:${set}`
const elementOf = set => `[data-gui-variation="${set}"]`
const SHOW_TIMEOUT_MS = 3000
const SHOW_POLL_MS = 100

export function writeVariation(window, set, variant) {
  const key = storageKey(set)
  variant === null ? window.localStorage.removeItem(key) : window.localStorage.setItem(key, variant)
  if (variant !== null) window.dispatchEvent(new window.CustomEvent('gui:variation', { detail: { set, variant } }))
}

export function storedVariation(window, set) {
  return window.localStorage.getItem(storageKey(set))
}

export function renderedVariation(document, set) {
  const visible = Array.from(document.querySelectorAll(elementOf(set))).filter(node =>
    node.getClientRects().length && document.defaultView.getComputedStyle(node).visibility === 'visible')
  const ids = new Set(visible.map(node => node.getAttribute('data-gui-variant')))
  return ids.size === 1 ? ids.values().next().value : null
}

export async function waitForVariation(document, set, variant, current) {
  const until = performance.now() + SHOW_TIMEOUT_MS
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  while (current()) {
    const observed = renderedVariation(document, set)
    if (observed === variant || performance.now() >= until) return observed
    await sleep(SHOW_POLL_MS)
  }
  return null
}

export function variationChoices(alternatives) {
  if (!Array.isArray(alternatives) || alternatives.length !== 2) throw Error('Enter exactly two alternatives.')
  const ids = new Set([ORIGINAL])
  const options = [{ id: ORIGINAL, name: 'Original' }]
  for (const { id, name } of alternatives) {
    if (typeof id !== 'string' || !VARIATION_ID.test(id) || ids.has(id) ||
        typeof name !== 'string' || !name.trim() || name.length > 40) {
      throw Error('Each alternative needs its own lowercase ID and a short name.')
    }
    ids.add(id)
    options.push({ id, name: name.trim() })
  }
  return options
}

export function keepPrompt(set, variant) {
  const which = variant.id === ORIGINAL ? 'the original' : `"${variant.name}" (\`${variant.id}\`)`
  return `Keep ${which} of the "${set}" variations as the real code. Remove the other versions and Gui's switch (its localStorage reading, event listener and data-gui-variation attributes), so nothing of the set is left.`
}
