// The Colors panel of a token board: semantic roles as swatch grids, base ramps as strips.
import { bucketLabels, chip, tokenValue } from './design-system-cards.mjs'

const ui = window.LocalhostInspector

// Matched in this order (Sidebar before Brand, so sidebar-primary stays with Sidebar); shown in roleOrder.
const roles = [
  ['Sidebar', /^sidebar/i],
  ['Charts', /^chart/i],
  ['Borders & Inputs', /^(border|input|ring|outline|divider)/i],
  ['Brand & Actions', /^(primary|secondary|accent|destructive|brand|success|warning|danger|error|info)/i],
  ['Surfaces & Text', /^(background|foreground|card|popover|muted|surface|paper|text|content)/i],
]
const roleOrder = ['Surfaces & Text', 'Brand & Actions', 'Borders & Inputs', 'Sidebar', 'Charts', 'Other']
const rampStep = /^(.+?)[-._](\d{2,3})$/

// "--color-primary-foreground" reads as "primary-foreground" on a board already titled Colors.
export const colorName = name => name.replace(/^--/, '').replace(/^colou?r[-.]/i, '')

export function groupColors(items) {
  const semantic = new Map(roleOrder.map(role => [role, []]))
  const ramps = new Map()
  for (const item of items) {
    const name = colorName(item.name)
    const step = rampStep.exec(name)
    if (step) {
      if (!ramps.has(step[1])) ramps.set(step[1], [])
      ramps.get(step[1]).push({ item, step: Number(step[2]) })
      continue
    }
    semantic.get(roles.find(([, pattern]) => pattern.test(name))?.[0] ?? 'Other').push(item)
  }
  for (const steps of ramps.values()) steps.sort((a, b) => a.step - b.step)
  return { semantic: [...semantic].filter(([, list]) => list.length), ramps: [...ramps] }
}

function marks(item) {
  const list = []
  if (item.verdictSource === 'item') list.push(chip(bucketLabels[item.bucket], 'ds-bucket-' + item.bucket))
  if (item.isNew) list.push(chip('New', 'ds-new'))
  return list
}

function selectable(element, item, ctx) {
  element.type = 'button'
  element.dataset.itemId = item.id
  if (ctx.selectedId === item.id) element.dataset.selected = ''
  element.setAttribute('aria-label', 'Open feedback for ' + item.name + ' ' + tokenValue(item))
  element.onclick = () => ctx.onSelect({ type: 'item', id: item.id })
  return element
}

function swatch(item, ctx) {
  const card = selectable(ui.element('button', 'ds-color'), item, ctx)
  const block = ui.element('span', 'ds-color-block')
  block.style.background = tokenValue(item)
  const text = ui.element('span', 'ds-color-text')
  text.append(ui.element('span', 'ds-color-name', colorName(item.name)), ui.element('span', 'ds-color-value', tokenValue(item)))
  card.title = item.name
  card.append(block, text)
  const flags = marks(item)
  if (flags.length) {
    const row = ui.element('span', 'ds-color-flags')
    row.append(...flags)
    block.append(row)
  }
  return card
}

function ramp(family, steps, ctx) {
  const row = ui.element('div', 'ds-ramp')
  row.append(ui.element('span', 'ds-ramp-name', family))
  const strip = ui.element('div', 'ds-ramp-strip')
  for (const { item, step } of steps) {
    const cell = selectable(ui.element('button', 'ds-ramp-step'), item, ctx)
    cell.style.background = tokenValue(item)
    const flags = marks(item).map(flag => flag.textContent)
    cell.title = [item.name, tokenValue(item), ...flags].join(' · ')
    if (flags.length) cell.dataset.flagged = ''
    cell.append(ui.element('span', 'ds-ramp-label', String(step)))
    strip.append(cell)
  }
  row.append(strip)
  return row
}

function group(title, count, body) {
  const section = ui.element('section', 'ds-color-group')
  section.dataset.role = title
  const head = ui.element('h4', 'ds-color-group-title', title)
  head.append(ui.element('span', 'ds-color-count', String(count)))
  section.append(head, body)
  return section
}

export function colorPanel(items, ctx) {
  const { semantic, ramps } = groupColors(items)
  const panel = ui.element('article', 'ds-colors')
  panel.dataset.category = 'color'
  const meta = [items.length + ' colors', ramps.length && ramps.length + (ramps.length === 1 ? ' base ramp' : ' base ramps')]
  panel.append(ui.element('h3', 'ds-category-title', 'Colors'), ui.element('p', 'ds-card-meta', meta.filter(Boolean).join(' · ')))
  if (semantic.length) {
    panel.append(ui.element('p', 'ds-color-kind', 'Semantic'))
    for (const [role, list] of semantic) {
      const grid = ui.element('div', 'ds-swatch-grid')
      grid.append(...list.map(item => swatch(item, ctx)))
      panel.append(group(role, list.length, grid))
    }
  }
  if (ramps.length) {
    panel.append(ui.element('p', 'ds-color-kind', 'Base / Primitive'))
    const list = ui.element('div', 'ds-ramps')
    list.append(...ramps.map(([family, steps]) => ramp(family, steps, ctx)))
    panel.append(group('Ramps', ramps.reduce((sum, [, steps]) => sum + steps.length, 0), list))
  }
  return panel
}
