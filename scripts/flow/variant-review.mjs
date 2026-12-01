import { sectionColumns, variantSectionName } from './variant-sections.mjs'

const digest = /^[a-f0-9]{64}$/

export function createVariantReview(viewport, frames, { onBrowse, onLocate }) {
  const ui = window.LocalhostInspector
  const navigation = ui.element('nav', 'variant-review-navigation')
  navigation.setAttribute('aria-label', 'Variant sections')
  const element = ui.element('section', 'variant-review')
  element.id = 'variant-review'
  element.setAttribute('aria-label', 'Variants')
  element.hidden = true
  element.style.setProperty('--review-columns', sectionColumns)
  const tools = ui.element('div', 'variant-review-tools')
  const filter = ui.element('button', 'variant-review-filter', 'Needs review')
  filter.type = 'button'
  filter.setAttribute('aria-pressed', 'false')
  const columnsHost = ui.element('div')
  const columnsRoot = columnsHost.attachShadow({ mode: 'open' })
  const columnsStyles = ui.element('style')
  columnsStyles.textContent = ui.tokens + ui.styles + ':host { --li-field-width: 116px; }'
  const columns = ui.selectTrigger('Grid columns')
  columns.setAttribute('aria-haspopup', 'menu')
  columns.setAttribute('aria-expanded', 'false')
  columnsRoot.append(columnsStyles, columns)
  tools.append(filter, columnsHost)
  const toolbar = ui.element('div', 'variant-review-toolbar')
  toolbar.append(tools)
  const groups = ui.element('div', 'variant-review-groups')
  element.append(toolbar, groups)
  viewport.append(element)
  const collapsed = new Set()
  let sections = new Map(), activity = new Map()
  let pendingOnly = false
  let sectionKey = ''
  let dirty = true
  let scroll = 0

  const columnKey = 'inspectorVariantReviewColumns'
  const columnOptions = [['auto', 'Auto columns'], ...[1, 2, 3, 4].map(n => [String(n), n + (n === 1 ? ' column' : ' columns')])]
  let columnCount
  let closeColumns
  function setColumns(value) {
    const [count, label] = columnOptions.find(([count]) => count === value) ?? columnOptions[0]
    columnCount = count
    columns.firstElementChild.textContent = label
    columns.setAttribute('aria-description', label)
    element.toggleAttribute('data-columns', columnCount !== 'auto')
    element.style.setProperty('--review-columns', columnCount === 'auto' ? sectionColumns : columnCount)
  }
  try { setColumns(sessionStorage.getItem(columnKey)) } catch { setColumns('auto') }
  columns.onclick = () => {
    if (closeColumns) { closeColumns(); return }
    closeColumns = ui.openMenu(columns, columnOptions, columnCount, value => {
      setColumns(value)
      try { sessionStorage.setItem(columnKey, columnCount) } catch { /* Keep the active setting. */ }
    }, { label: 'Grid columns', below: true, onClose: () => { closeColumns = undefined } })
  }
  columns.onkeydown = event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    columns.click()
  }

  function card(item) {
    const tile = ui.element('div', 'variant-review-card')
    tile.dataset.variantId = item.id
    tile.title = [item.label, item.note].filter(Boolean).join(' · ')
    const label = ui.element('span', 'variant-review-label', item.label)
    const preview = ui.element('span', 'variant-review-preview')
    const fallback = ui.element('span', 'variant-review-fallback', 'Preview unavailable')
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
        fallback.textContent = 'Preview unavailable'
        fallback.hidden = false
      }
      img.src = './variant-previews/' + picture + '.webp'
      preview.append(img)
    }
    tile.append(label, preview)
    return tile
  }

  function renderNavigation() {
    const navFocus = navigation.getRootNode().activeElement?.dataset.reviewSection
    const sectionButtons = new Map()
    for (const [key, name] of [['', 'All variants'], ...[...sections].map(([key, section]) => [key, section.name])]) {
      const button = ui.element('button', 'variant-review-section')
      button.type = 'button'
      button.dataset.reviewSection = key
      if (!element.hidden && key === sectionKey) button.setAttribute('aria-current', 'true')
      button.append(ui.icon('section'), ui.element('span', '', name))
      button.onclick = () => {
        select(key)
        onBrowse()
      }
      sectionButtons.set(key, button)
    }
    navigation.replaceChildren(...sectionButtons.values())
    if (navFocus !== undefined) (sectionButtons.get(navFocus) ?? sectionButtons.get('')).focus({ preventScroll: true })
  }

  function select(key) {
    if (sectionKey === key) return
    sectionKey = key
    scroll = element.scrollTop = 0
    dirty = true
    if (!element.hidden) {
      render()
      renderNavigation()
    }
  }

  function render() {
    const offset = element.scrollTop
    const content = document.createDocumentFragment()
    for (const [key, { name, entries }] of sections) {
      if (sectionKey && sectionKey !== key) continue
      const visible = pendingOnly ? entries.filter(item => (activity.get(item.id)?.respondedAt ?? item.respondedAt) == null) : entries
      if (!visible.length) continue
      const group = ui.element('div', 'variant-review-group')
      group.dataset.reviewSection = key
      const header = ui.element('div', 'variant-review-heading')
      const heading = ui.element('h2')
      const toggle = ui.element('button', 'variant-review-disclosure')
      toggle.type = 'button'
      toggle.append(ui.icon('chevronRight'), ui.element('span', '', name))
      heading.append(toggle)
      const locate = ui.action('Show ' + name + ' on canvas', 'openOccurrences', () => onLocate(key))
      locate.title = locate.getAttribute('aria-label')
      header.append(heading, locate)
      const section = ui.element('div', 'variant-review-body')
      function setOpen(open) {
        section.hidden = !open
        toggle.setAttribute('aria-expanded', String(open))
      }
      setOpen(sectionKey === key || !collapsed.has(key))
      toggle.onclick = () => {
        const open = section.hidden
        if (open) collapsed.delete(key)
        else collapsed.add(key)
        setOpen(open)
      }
      for (const [path, children] of Map.groupBy(visible, item => (item.sectionPath ?? []).join(' · '))) {
        const grid = ui.element('div', 'variant-review-grid')
        grid.append(...children.map(card))
        if (path) {
          const subgroup = ui.element('div')
          subgroup.append(ui.element('h3', 'variant-review-subgroup', path), grid)
          section.append(subgroup)
        } else section.append(grid)
      }
      group.append(header, section)
      content.append(group)
    }
    if (!content.childElementCount) content.append(ui.element('p', 'variant-review-empty', pendingOnly ? 'No variants need review.' : 'No variants yet.'))
    groups.replaceChildren(content)
    element.scrollTop = offset
    dirty = false
  }

  filter.onclick = () => {
    pendingOnly = !pendingOnly
    filter.setAttribute('aria-pressed', String(pendingOnly))
    render()
  }

  return {
    element, navigation, select,
    section(key) { return sections.get(key) },
    sectionAt(x, y) {
      if (sectionKey && sections.has(sectionKey)) return sectionKey
      const underPointer = document.elementFromPoint(x, y)?.closest('.variant-review-group')
      if (groups.contains(underPointer)) return underPointer.dataset.reviewSection
      const { bottom } = element.getBoundingClientRect()
      const { bottom: top } = toolbar.getBoundingClientRect()
      const visible = [...groups.children].find(group => {
        const box = group.getBoundingClientRect()
        return box.bottom > top && box.top < bottom
      })
      return visible?.dataset.reviewSection
    },
    focusSection() {
      navigation.querySelector('[data-review-section="' + CSS.escape(sectionKey) + '"]')?.focus({ preventScroll: true })
    },
    get visible() { return !element.hidden },
    show(open) {
      if (open === !element.hidden) return
      if (!open) {
        scroll = element.scrollTop
        closeColumns?.(false)
      }
      element.hidden = !open
      renderNavigation()
      if (open) {
        if (dirty) render()
        element.scrollTop = scroll
      }
    },
    update(entries, responses) {
      activity = new Map((responses ?? []).map(item => [item.id, item]))
      const items = (entries ?? []).filter(item => frames.has(item.anchor))
        .sort((a, b) => (activity.get(b.id)?.created ?? b.created ?? 0) - (activity.get(a.id)?.created ?? a.created ?? 0))
      sections = new Map([...Map.groupBy(items, item => JSON.stringify([item.anchor, variantSectionName(item, frames.get(item.anchor))]))].map(([key, entries]) =>
        [key, { key, name: entries[0].section || frames.get(entries[0].anchor).label || 'Variants', entries }]))
      if (sectionKey && !sections.has(sectionKey)) sectionKey = ''
      renderNavigation()
      dirty = true
      if (!element.hidden) render()
    },
  }
}
