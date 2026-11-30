import { sectionColumns } from './variant-sections.mjs'

const digest = /^[a-f0-9]{64}$/

export function createVariantReview(viewport, frames, onOpen) {
  const ui = window.LocalhostInspector
  const navigation = ui.element('nav', 'variant-review-navigation')
  navigation.setAttribute('aria-label', 'Variant sections')
  navigation.hidden = true
  const element = ui.element('section', 'variant-review')
  element.id = 'variant-review'
  element.setAttribute('role', 'tabpanel')
  element.setAttribute('aria-label', 'Variants')
  element.hidden = true
  element.style.setProperty('--review-columns', sectionColumns)
  const tools = ui.element('div', 'variant-review-tools')
  const filter = ui.element('button', 'variant-review-filter', 'Needs review')
  filter.type = 'button'
  filter.setAttribute('aria-pressed', 'false')
  const columns = ui.element('select', 'variant-review-columns')
  columns.setAttribute('aria-label', 'Grid columns')
  columns.append(new Option('Auto columns', 'auto'), ...[1, 2, 3, 4].map(n => new Option(n + (n === 1 ? ' column' : ' columns'), String(n))))
  tools.append(filter, columns)
  const groups = ui.element('div', 'variant-review-groups')
  element.append(tools, groups)
  viewport.append(element)
  const collapsed = new Set()
  let variants = [], activity = new Map()
  let pendingOnly = false
  let sectionKey = ''
  let dirty = true
  let scroll = 0

  const columnKey = 'inspectorVariantReviewColumns'
  function setColumns(value) {
    const count = /^[1-4]$/.test(value) ? value : 'auto'
    columns.value = count
    element.toggleAttribute('data-columns', count !== 'auto')
    element.style.setProperty('--review-columns', count === 'auto' ? sectionColumns : count)
  }
  try { setColumns(sessionStorage.getItem(columnKey)) } catch { setColumns('auto') }
  columns.onchange = () => {
    setColumns(columns.value)
    try { sessionStorage.setItem(columnKey, columns.value) } catch { /* Keep the active setting. */ }
  }

  function card(item) {
    const button = ui.element('button', 'variant-review-card')
    button.type = 'button'
    button.dataset.variantId = item.id
    button.setAttribute('aria-label', item.label)
    button.title = [item.label, item.note].filter(Boolean).join(' · ')
    button.onclick = () => onOpen(item.id)
    const label = ui.element('span', 'variant-review-label', item.label)
    const preview = ui.element('span', 'variant-review-preview')
    const fallback = ui.element('span', 'variant-review-fallback', 'Open live preview')
    preview.append(fallback)
    const snapshot = item.snapshot
    const picture = snapshot?.small
    if (digest.test(picture)) {
      const img = ui.element('img')
      img.alt = ''
      img.loading = 'lazy'
      img.decoding = 'async'
      fallback.textContent = 'Loading preview…'
      img.onload = () => { fallback.hidden = true }
      if (snapshot.sharp !== picture && digest.test(snapshot.sharp) && Number.isSafeInteger(snapshot.width)) {
        img.sizes = 'auto, 320px'
        img.srcset = './variant-previews/' + picture + '.webp ' + Math.min(256, snapshot.width) + 'w, ./variant-previews/' +
          snapshot.sharp + '.webp ' + snapshot.width * 2 + 'w'
      }
      img.onerror = () => {
        if (img.hasAttribute('srcset')) { img.removeAttribute('srcset'); return }
        img.remove()
        fallback.textContent = 'Open live preview'
        fallback.hidden = false
      }
      img.src = './variant-previews/' + picture + '.webp'
      preview.append(img)
    }
    button.append(label, preview)
    return button
  }

  function render() {
    const offset = element.scrollTop
    const focused = groups.contains(document.activeElement) && document.activeElement.dataset.variantId
    const navFocus = navigation.getRootNode().activeElement?.dataset.reviewSection
    const items = variants.filter(item => frames.has(item.anchor))
      .sort((a, b) => (activity.get(b.id)?.created ?? b.created ?? 0) - (activity.get(a.id)?.created ?? a.created ?? 0))
    const sections = Map.groupBy(items, item => JSON.stringify([item.anchor, item.section ?? '']))
    const sectionName = item => item.section || frames.get(item.anchor).label || 'Variants'
    if (sectionKey && !sections.has(sectionKey)) sectionKey = ''
    const sectionButtons = new Map()
    for (const [key, name] of [['', 'All variants'], ...[...sections].map(([key, entries]) => [key, sectionName(entries[0])])]) {
      const button = ui.element('button', 'variant-review-section')
      button.type = 'button'
      button.dataset.reviewSection = key
      if (key === sectionKey) button.setAttribute('aria-current', 'true')
      button.append(ui.icon('section'), ui.element('span', '', name))
      button.onclick = () => {
        if (sectionKey === key) return
        sectionKey = key
        element.scrollTop = 0
        render()
      }
      sectionButtons.set(key, button)
    }
    navigation.replaceChildren(...sectionButtons.values())
    if (navFocus !== undefined) (sectionButtons.get(navFocus) ?? sectionButtons.get('')).focus({ preventScroll: true })
    const content = document.createDocumentFragment()
    for (const [key, entries] of sections) {
      if (sectionKey && sectionKey !== key) continue
      const visible = pendingOnly ? entries.filter(item => (activity.get(item.id)?.respondedAt ?? item.respondedAt) == null) : entries
      if (!visible.length) continue
      const section = ui.element('details', 'variant-review-group')
      section.open = sectionKey === key || !collapsed.has(key)
      section.addEventListener('toggle', () => {
        if (section.open) collapsed.delete(key)
        else collapsed.add(key)
      })
      section.append(ui.element('summary', '', sectionName(entries[0])))
      for (const [path, children] of Map.groupBy(visible, item => (item.sectionPath ?? []).join(' · '))) {
        if (path) section.append(ui.element('h3', 'variant-review-subgroup', path))
        const grid = ui.element('div', 'variant-review-grid')
        grid.append(...children.map(card))
        section.append(grid)
      }
      content.append(section)
    }
    if (!content.childElementCount) content.append(ui.element('p', 'variant-review-empty', pendingOnly ? 'No variants need review.' : 'No variants yet.'))
    groups.replaceChildren(content)
    element.scrollTop = offset
    if (focused) (groups.querySelector('[data-variant-id="' + CSS.escape(focused) + '"]') ?? filter).focus({ preventScroll: true })
    dirty = false
  }

  filter.onclick = () => {
    pendingOnly = !pendingOnly
    filter.setAttribute('aria-pressed', String(pendingOnly))
    render()
  }

  return {
    element, navigation,
    get visible() { return !element.hidden },
    show(open) {
      if (open === !element.hidden) return
      if (!open) scroll = element.scrollTop
      element.hidden = !open
      navigation.hidden = !open
      if (open) {
        if (dirty) render()
        element.scrollTop = scroll
      }
    },
    update(entries, responses) {
      variants = entries ?? []
      activity = new Map((responses ?? []).map(item => [item.id, item]))
      dirty = true
      if (!element.hidden) render()
    },
  }
}
