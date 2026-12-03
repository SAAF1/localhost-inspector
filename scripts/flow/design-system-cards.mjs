// Boards and cards of the Design System Sheet. App names and values always go in textContent.
import { colorPanel } from './design-system-colors.mjs'
import { componentFamilies, familyCard, previewBlock } from './design-system-families.mjs'
import { spacingPanel, typographyPanels } from './design-system-typography.mjs'

const ui = window.LocalhostInspector

export const bucketLabels = { use: 'Use', 'phase-out': 'Phase out', ignore: 'Ignore', 'decide-later': 'Decide later' }
export const categories = [['components', 'Components'], ['color', 'Colors'], ['typography', 'Typography'], ['spacing', 'Spacing']]
export const categoryOf = item => item.type === 'token' ? item.category : 'components'
const nouns = { components: 'components', color: 'colors', typography: 'type tokens', spacing: 'spacing' }
const sectionOptions = [['use', 'Use whole section'], ['phase-out', 'Phase out whole section'],
  ['ignore', 'Ignore whole section'], ['decide-later', 'Decide later']]
const itemOptions = Object.entries(bucketLabels)

export function itemLabel(item) {
  if (item.type !== 'hand-built') return item.name
  return item.kind === 'clickable' ? item.name + ' (clickable)' : '<' + item.name + '>'
}

export function tokenValue(item) {
  if (item.kind === 'recipe') {
    const field = name => item.fields?.[name]?.values?.light ?? ''
    return [field('font-family').split(',')[0], [field('font-size'), field('line-height')].filter(Boolean).join('/')].filter(Boolean).join(' · ')
  }
  return item.values?.light ?? Object.values(item.values ?? {})[0] ?? ''
}

export function pixels(value) {
  const match = /^(-?[\d.]+)(px|rem)$/.exec(String(value).trim())
  return match ? Number(match[1]) * (match[2] === 'rem' ? 16 : 1) : null
}

// One control for section and item verdicts: an outlined button that opens the shared menu.
export function verdictButton(target, { decided, bucket, label, onChoose, section = false }) {
  const button = ui.element('button', 'ds-verdict')
  button.type = 'button'
  button.dataset.bucket = decided ? bucket : 'none'
  button.setAttribute('aria-haspopup', 'menu')
  button.setAttribute('aria-expanded', 'false')
  button.setAttribute('aria-label', (section ? 'Section verdict for ' : 'Verdict for ') + target.label + ': ' + label)
  button.append(ui.element('span', 'ds-verdict-dot'), ui.element('span', '', label), ui.icon('chevronDown'))
  button.onclick = event => {
    event.stopPropagation()
    if (button.getAttribute('aria-expanded') === 'true') { ui.closeMenu(); return }
    ui.openMenu(button, section ? sectionOptions : itemOptions, decided ? bucket : null,
      value => onChoose(value, button), { label: section ? 'Section verdict' : 'Verdict', below: true })
  }
  return button
}

export function itemVerdict(item, onChoose) {
  const label = item.verdictSource ? bucketLabels[item.bucket] : 'Set verdict'
  const button = verdictButton({ label: itemLabel(item) }, { decided: Boolean(item.verdictSource), bucket: item.bucket, label, onChoose })
  if (item.verdictSource === 'section') button.dataset.inherited = ''
  return button
}

export function chip(text, className = '') {
  return ui.element('span', ('ds-chip ' + className).trim(), text)
}

export function variantChips(item) {
  const rows = Object.entries(item.variants ?? {}).flatMap(([prop, counts]) =>
    Object.entries(counts).map(([value, count]) => [value === 'true' ? prop : value, count]))
  return rows.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([value, count]) => chip(value + ' ×' + count))
}

export function cardShell(item, ctx, className) {
  const card = ui.element('article', 'ds-card ' + className)
  card.dataset.itemId = item.id
  if (ctx.selectedId === item.id) card.dataset.selected = ''
  card.onclick = event => { if (!event.target.closest('button')) ctx.onSelect({ type: 'item', id: item.id }) }
  const head = ui.element('div', 'ds-card-head')
  const title = ui.element('button', 'ds-card-title', itemLabel(item))
  title.type = 'button'
  title.setAttribute('aria-label', 'Open feedback for ' + itemLabel(item))
  title.onclick = () => ctx.onSelect({ type: 'item', id: item.id })
  head.append(title)
  if (item.isNew) head.append(chip('New', 'ds-new'))
  card.append(head)
  return card
}

function usageLine(item, ctx) {
  const line = ui.element('p', 'ds-card-meta')
  const uses = ui.element('button', 'ds-uses', item.uses + (item.uses === 1 ? ' use' : ' uses'))
  uses.type = 'button'
  uses.setAttribute('aria-label', 'Show uses of ' + itemLabel(item))
  uses.onclick = () => ctx.onUses(item)
  line.append(uses, document.createTextNode(' · ' + item.files + (item.files === 1 ? ' file' : ' files')))
  return line
}

export function replacement(item, ctx) {
  if (item.bucket !== 'phase-out') return null
  const line = ui.element('p', 'ds-replace')
  line.append(document.createTextNode('Replace with '))
  if (item.verdictSource !== 'item') {
    if (!item.replaceWith) return null
    line.append(ui.element('strong', '', item.replaceWith))
    return line
  }
  const pick = ui.element('button', 'ds-replace-pick', item.replaceWith ?? 'Choose…')
  pick.type = 'button'
  pick.setAttribute('aria-haspopup', 'menu')
  pick.setAttribute('aria-expanded', 'false')
  pick.setAttribute('aria-label', 'Replacement for ' + itemLabel(item) + ': ' + (item.replaceWith ?? 'none'))
  pick.onclick = () => {
    if (pick.getAttribute('aria-expanded') === 'true') { ui.closeMenu(); return }
    const options = [['', 'No replacement'], ...ctx.replacements(item).map(name => [name, name])]
    ui.openMenu(pick, options, item.replaceWith ?? '', value => ctx.onVerdict({ type: 'item', id: item.id }, 'phase-out', value || null),
      { label: 'Replace with', below: true, align: 'start' })
  }
  line.append(pick)
  return line
}

function componentCard(item, ctx) {
  const card = cardShell(item, ctx, item.type === 'hand-built' ? 'ds-handbuilt' : 'ds-component')
  card.append(usageLine(item, ctx))
  const source = item.type === 'hand-built' ? item.locations?.[0] : item.source !== item.sourceGroup && item.source
  if (source) {
    // Files show their name; packages keep their full name, such as @radix-ui/react-dialog.
    const code = ui.element('code', 'ds-source', /\.[cm]?[jt]sx?(:\d+)?$/.test(source) ? source.split('/').at(-1) : source)
    code.title = source
    card.append(code)
  }
  // A live preview replaces the variant chips; without one the chips summarize variants in use.
  const preview = previewBlock(item)
  const chips = preview ? [] : variantChips(item)
  if (preview) card.classList.add('ds-has-preview')
  if (preview) card.append(preview)
  if (chips.length) {
    const row = ui.element('div', 'ds-chips')
    row.append(...chips)
    card.append(row)
  }
  const replace = replacement(item, ctx)
  if (replace) card.append(replace)
  card.append(itemVerdict(item, value => ctx.onVerdict({ type: 'item', id: item.id }, value)))
  return card
}

// Type tokens that are neither families nor text styles, such as weights and line heights.
function tokenRow(item, ctx) {
  const row = ui.element('button', 'ds-token')
  row.type = 'button'
  row.dataset.itemId = item.id
  if (ctx.selectedId === item.id) row.dataset.selected = ''
  const value = tokenValue(item)
  row.setAttribute('aria-label', 'Open feedback for ' + item.name + ' ' + value)
  row.onclick = () => ctx.onSelect({ type: 'item', id: item.id })
  const text = ui.element('span', 'ds-token-text')
  text.append(ui.element('span', 'ds-token-name', item.name), ui.element('span', 'ds-token-value', value))
  const sample = ui.element('span', 'ds-specimen', 'Ag')
  if (item.kind === 'weight') sample.style.fontWeight = value
  row.append(sample, text)
  if (item.verdictSource === 'item') row.append(chip(bucketLabels[item.bucket], 'ds-bucket-' + item.bucket))
  if (item.isNew) row.append(chip('New', 'ds-new'))
  return row
}

function categoryCard(label, items, ctx) {
  const card = ui.element('article', 'ds-card ds-category')
  card.dataset.category = 'typography'
  card.append(ui.element('h3', 'ds-category-title', label), ui.element('p', 'ds-card-meta', items.length + ' ' + nouns.typography))
  const list = ui.element('div', 'ds-token-list')
  list.append(...items.map(item => tokenRow(item, ctx)))
  card.append(list)
  return card
}

export function sectionLabel(section) {
  return section.reviewedAt ? bucketLabels[section.bucket] + ' · whole section' : 'Set section verdict'
}

function sectionMeta(section, shown) {
  if (section.items[0]?.type === 'hand-built') return shown.length + ' of ' + section.items.length + ' found in source'
  const parts = categories.map(([key]) => {
    const total = section.items.filter(item => categoryOf(item) === key).length
    const visible = shown.filter(item => categoryOf(item) === key).length
    return total ? (visible === total ? total : visible + ' of ' + total) + ' ' + nouns[key] : ''
  })
  return parts.filter(Boolean).join(' · ')
}

export function renderBoard(section, shown, ctx) {
  const board = ui.element('section', 'ds-board')
  board.dataset.source = section.sourceGroup
  board.setAttribute('aria-label', section.sourceGroup)
  if (ctx.selectedId === section.sourceGroup) board.dataset.selected = ''
  const header = ui.element('header', 'ds-board-head')
  const titles = ui.element('div', 'ds-board-titles')
  const title = ui.element('button', 'ds-board-title', section.sourceGroup)
  title.type = 'button'
  title.setAttribute('aria-label', 'Open feedback for section ' + section.sourceGroup)
  title.onclick = () => ctx.onSelect({ type: 'section', id: section.sourceGroup })
  const heading = ui.element('h2')
  heading.append(title)
  titles.append(heading, ui.element('p', 'ds-board-meta', sectionMeta(section, shown)))
  header.append(titles)
  const fresh = section.items.filter(item => item.isNew).length
  if (fresh) header.append(chip(fresh + ' new', 'ds-new'))
  header.append(verdictButton({ label: section.sourceGroup }, {
    section: true, decided: Boolean(section.reviewedAt), bucket: section.bucket, label: sectionLabel(section),
    onChoose: value => ctx.onVerdict({ type: 'section', id: section.sourceGroup }, value),
  }))
  const cards = ui.element('div', 'ds-cards')
  cards.append(...componentFamilies(shown.filter(item => item.type !== 'token'))
    .map(entry => entry.type === 'family' ? familyCard(entry, ctx) : componentCard(entry, ctx)))
  const tokensOf = key => shown.filter(item => item.type === 'token' && item.category === key)
  if (tokensOf('color').length) cards.append(colorPanel(tokensOf('color'), ctx))
  const typography = typographyPanels(tokensOf('typography'), ctx)
  cards.append(...typography.panels)
  if (typography.rest.length) cards.append(categoryCard('Type tokens', typography.rest, ctx))
  if (tokensOf('spacing').length) cards.append(spacingPanel(tokensOf('spacing'), ctx))
  board.append(header, cards)
  return board
}

export function locationsBoard(item) {
  const board = ui.element('section', 'ds-board ds-locations')
  board.setAttribute('aria-label', 'Uses of ' + itemLabel(item))
  const header = ui.element('header', 'ds-board-head')
  const titles = ui.element('div', 'ds-board-titles')
  titles.append(ui.element('h2', 'ds-board-plain', 'Uses'), ui.element('p', 'ds-board-meta',
    item.uses + ' uses in ' + item.files + (item.files === 1 ? ' file' : ' files')))
  header.append(titles)
  const cards = ui.element('div', 'ds-cards')
  for (const location of item.locations ?? []) {
    const [file, line] = [location.replace(/:\d+$/, ''), location.match(/:(\d+)$/)?.[1]]
    const card = ui.element('article', 'ds-card ds-location')
    card.append(ui.element('h3', 'ds-category-title', file.split('/').at(-1)),
      ui.element('p', 'ds-card-meta', file.split('/').slice(0, -1).join('/') || '.'),
      ui.element('code', 'ds-source', line ? 'Line ' + line : location))
    cards.append(card)
  }
  board.append(header, cards)
  return board
}
