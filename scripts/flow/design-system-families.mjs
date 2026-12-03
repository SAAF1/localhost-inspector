// Component families and live previews for the Design System Sheet. Sub-parts exported from one
// local file (Card, CardHeader, CardTitle…) share one card; each part keeps its own ID for
// verdicts and Uses. Previews are Storybook stories or the project's Vite specimen page.
import { cardShell, chip, itemVerdict, replacement, variantChips } from './design-system-cards.mjs'

const ui = window.LocalhostInspector
const localFile = /\.[cm]?[jt]sx?$/
const squash = text => text.toLowerCase().replace(/[^a-z0-9]/g, '')
// One iframe per card preview, kept across re-renders so selecting or filtering does not reload it.
const frames = new Map()

// "card.tsx" → Card; otherwise the export every other part starts with; otherwise the most used.
function primaryOf(members, source) {
  const stem = squash(source.split('/').at(-1).replace(localFile, ''))
  return members.find(item => squash(item.name) === stem) ??
    members.filter(item => members.every(other => other.name.startsWith(item.name))).sort((a, b) => a.name.length - b.name.length)[0] ??
    [...members].sort((a, b) => b.uses - a.uses)[0]
}

function family(source, members) {
  const primary = primaryOf(members, source)
  const files = new Set(members.flatMap(item => (item.locations ?? []).map(location => location.replace(/:\d+$/, ''))))
  return { type: 'family', source, primary, members: [primary, ...members.filter(item => item !== primary)],
    uses: members.reduce((sum, item) => sum + (item.uses ?? 0), 0),
    files: Math.max(files.size, ...members.map(item => item.files ?? 0)) }
}

// Shown items in order, with components from the same local file folded into one family.
export function componentFamilies(items) {
  const byFile = new Map()
  const order = []
  for (const item of items) {
    if (item.type !== 'component' || !localFile.test(item.source ?? '')) { order.push(item); continue }
    if (!byFile.has(item.source)) { byFile.set(item.source, []); order.push(item.source) }
    byFile.get(item.source).push(item)
  }
  return order.map(entry => {
    if (typeof entry !== 'string') return entry
    const members = byFile.get(entry)
    return members.length > 1 ? family(entry, members) : members[0]
  })
}

// A family card shows the Vite page of all its parts when there is one, else the item's own frames.
export function previewBlock(item, { family = false } = {}) {
  if (!item.preview?.frames?.length) return null
  const block = ui.element('div', 'ds-preview')
  block.dataset.previewSource = item.preview.source
  const shown = family && item.preview.family ? [item.preview.family] : item.preview.frames
  for (const frame of shown) {
    const slot = ui.element('div', 'ds-preview-frame')
    slot.dataset.previewKey = item.id + '\n' + frame.url
    slot.dataset.previewUrl = frame.url
    slot.dataset.previewLabel = item.name + ' · ' + frame.label
    block.append(slot)
  }
  const source = item.preview.source === 'storybook' ? 'Storybook' : 'Live · Vite'
  block.append(ui.element('p', 'ds-preview-caption', source + ' · ' + shown.map(frame => frame.label).join(', ')))
  return block
}

function previewFrame(slot) {
  let frame = frames.get(slot.dataset.previewKey)
  if (frame) return frame
  frame = ui.element('iframe', 'ds-preview-iframe')
  frame.title = 'Preview of ' + slot.dataset.previewLabel
  frame.loading = 'lazy'
  frame.referrerPolicy = 'no-referrer'
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
  frame.src = slot.dataset.previewUrl
  frames.set(slot.dataset.previewKey, frame)
  return frame
}

// Fills preview slots under root. While old and new boards are both attached, moveBefore keeps
// each live iframe loaded; browsers without it reload the frame instead.
export function placePreviews(root) {
  for (const slot of root.querySelectorAll('.ds-preview-frame')) {
    const frame = previewFrame(slot)
    if (frame.parentNode === slot) continue
    try {
      if (frame.isConnected && typeof slot.moveBefore === 'function') { slot.moveBefore(frame, null); continue }
    } catch { /* Fall back to a plain insert. */ }
    slot.append(frame)
  }
}

// Specimen pages report their content height so each card fits its variants.
window.addEventListener('message', event => {
  if (event.origin !== location.origin || event.data?.type !== 'inspector-specimen-size') return
  const height = Number(event.data.height)
  if (!Number.isFinite(height)) return
  for (const frame of frames.values()) {
    if (frame.contentWindow === event.source) frame.style.height = Math.min(360, Math.max(48, height)) + 'px'
  }
})

function partsList(group, ctx) {
  const list = ui.element('div', 'ds-parts')
  list.setAttribute('role', 'group')
  list.setAttribute('aria-label', group.primary.name + ' parts')
  for (const item of group.members) {
    const part = ui.element('button', 'ds-part', item.name)
    part.type = 'button'
    part.dataset.itemId = item.id
    if (ctx.selectedId === item.id) part.dataset.selected = ''
    if (item.verdictSource === 'item') part.dataset.bucket = item.bucket
    part.setAttribute('aria-label', 'Show uses of ' + item.name)
    part.onclick = () => ctx.onUses(item)
    list.append(part)
  }
  return list
}

function mergedVariants(members) {
  const variants = {}
  for (const item of members) {
    for (const [prop, counts] of Object.entries(item.variants ?? {})) {
      variants[prop] ??= {}
      for (const [value, count] of Object.entries(counts)) variants[prop][value] = (variants[prop][value] ?? 0) + count
    }
  }
  return variants
}

export function familyCard(group, ctx) {
  const { primary, members } = group
  const card = cardShell(primary, ctx, 'ds-component ds-family-card')
  card.dataset.family = group.source
  if (members.some(item => item.isNew) && !primary.isNew) card.querySelector('.ds-card-head').append(chip('New', 'ds-new'))
  card.append(ui.element('p', 'ds-card-meta', group.uses + ' uses · ' + group.files + (group.files === 1 ? ' file' : ' files') +
    ' · ' + members.length + ' parts'))
  const code = ui.element('code', 'ds-source', group.source.split('/').at(-1))
  code.title = group.source
  card.append(code, partsList(group, ctx))
  const preview = previewBlock(members.find(item => item.preview) ?? primary, { family: true })
  if (preview) {
    card.classList.add('ds-has-preview')
    card.append(preview)
  } else {
    const chips = variantChips({ variants: mergedVariants(members) })
    if (chips.length) {
      const row = ui.element('div', 'ds-chips')
      row.append(...chips)
      card.append(row)
    }
  }
  const replace = replacement(primary, ctx)
  if (replace) card.append(replace)
  card.append(itemVerdict(primary, value => ctx.onVerdict({ type: 'item', id: primary.id }, value)))
  return card
}
