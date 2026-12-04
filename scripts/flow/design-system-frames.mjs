// Live preview iframes of the Design System Sheet. Each frame survives re-renders, and Vite
// specimen pages measure their own content ({ frameKey, width, height }) so the frame fits it
// exactly: no fixed height clamp, no inner scrollbars. Specimens measure a max-content root,
// so resizing the frame never changes the measurement and no resize loop can start.
const ui = window.LocalhostInspector
const frames = new Map()
const minWidth = 256
let nextKey = 0

export const provenance = { storybook: 'Storybook', vite: 'Vite live', none: 'No preview' }

// The preview of one frame: the family's parts page when there is one, else the item's own frames.
export function previewBlock(item, { family = false } = {}) {
  if (!item?.preview?.frames?.length) return null
  const shown = family && item.preview.family ? [item.preview.family] : item.preview.frames
  const keys = shown.map(frame => item.id + '\n' + frame.url)
  // A specimen that rendered nothing falls back to No preview on every later render too.
  if (keys.every(key => frames.get(key)?.dataset.empty === 'true')) return null
  const block = ui.element('div', 'ds-preview')
  block.dataset.previewSource = item.preview.source
  shown.forEach((frame, index) => {
    const slot = ui.element('div', 'ds-preview-frame')
    slot.dataset.previewKey = keys[index]
    slot.dataset.previewUrl = frame.url
    slot.dataset.previewLabel = item.name + ' · ' + frame.label
    if (frames.get(keys[index])?.dataset.empty === 'true') slot.hidden = true
    block.append(slot)
  })
  // Story names label Storybook frames; a Vite specimen labels its own rows and states.
  if (item.preview.source === 'storybook') block.append(ui.element('p', 'ds-preview-caption', shown.map(frame => frame.label).join(', ')))
  return block
}

function previewFrame(slot, source) {
  let frame = frames.get(slot.dataset.previewKey)
  if (frame) return frame
  frame = ui.element('iframe', 'ds-preview-iframe')
  frame.title = 'Preview of ' + slot.dataset.previewLabel
  frame.loading = 'lazy'
  frame.referrerPolicy = 'no-referrer'
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
  frame.dataset.frameKey = String(++nextKey)
  // Vite specimens read their key from the hash; Storybook URLs stay exactly as Storybook lists them.
  frame.src = source === 'vite' ? slot.dataset.previewUrl + '#li-frame=' + frame.dataset.frameKey : slot.dataset.previewUrl
  frame.style.width = minWidth + 'px'
  frames.set(slot.dataset.previewKey, frame)
  return frame
}

// Fills preview slots under root. While old and new boards are both attached, moveBefore keeps
// each live iframe loaded; browsers without it reload the frame instead.
export function placePreviews(root) {
  for (const slot of root.querySelectorAll('.ds-preview-frame')) {
    const frame = previewFrame(slot, slot.closest('[data-preview-source]')?.dataset.previewSource)
    if (frame.parentNode === slot) continue
    try {
      if (frame.isConnected && typeof slot.moveBefore === 'function') { slot.moveBefore(frame, null); continue }
    } catch { /* Fall back to a plain insert. */ }
    slot.append(frame)
  }
}

// A specimen with nothing to show turns its card into a clean No preview card in place.
function markEmpty(frame) {
  frame.dataset.empty = 'true'
  const slot = frame.parentNode
  if (slot) slot.hidden = true
  const block = slot?.closest('.ds-preview')
  if (!block || [...block.querySelectorAll('.ds-preview-frame')].some(other => !other.hidden)) return
  block.hidden = true
  const card = block.closest('.ds-frame')
  card?.setAttribute('data-preview', 'none')
  const chip = card?.querySelector('.ds-provenance')
  if (chip) chip.textContent = provenance.none
}

window.addEventListener('message', event => {
  const data = event.data
  if (data?.type !== 'inspector-specimen-size') return
  // Only the frames this sheet created can resize themselves, and only within sane bounds.
  const frame = [...frames.values()].find(entry => entry.contentWindow === event.source)
  if (!frame || (data.frameKey != null && String(data.frameKey) !== frame.dataset.frameKey)) return
  if (data.empty) { markEmpty(frame); return }
  const width = Number(data.width), height = Number(data.height)
  if (!Number.isFinite(width) || !Number.isFinite(height)) return
  frame.style.width = Math.min(1600, Math.max(minWidth, Math.ceil(width))) + 'px'
  frame.style.height = Math.min(4000, Math.max(24, Math.ceil(height))) + 'px'
  frame.dataset.measured = 'true'
})
