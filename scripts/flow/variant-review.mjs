import { isSketchShortcutExcluded } from './sketch-toolbar.mjs'
import { createAttentionQueue } from './variant-queue.mjs'
import { createFeedbackRail } from './variant-review-feedback.mjs'
import { createMarkOverlay } from './variant-review-marks.mjs'
import {
  buildGlassCardHead, buildOrientationNode, buildPreviewSurface, countPageComments,
  createBottomDock, createLensPill, createReviewStore, syncCardBadge,
} from './variant-review-store.mjs'
import { variantSectionName } from './variant-sections.mjs'

const MARK_HIT_SEL = '.vr-reaction-strip, .variant-review-box, .vr-vector-mark, .vr-vector-tag, .vr-text-mark, .vr-text-input, .vr-page-comment-badge, .vr-bottom-dock, .variant-focus-bar, .vr-lens-pill'
const TOOL_KEYS = { R: 'rectangle', 'Shift+L': 'arrow', L: 'line', T: 'text' }

export function createVariantReview(viewport, frames, {
  dock, onSelectSection, onChooseLens, onFocusCanvasVariant, onHoverCanvasVariant,
  onSelectSketch, onHoverSketch, onMarksChange, onAnnotationsChange, onActiveMarkChange, onHoverMarkChange, getSketchCallsigns,
}) {
  const ui = window.LocalhostInspector, editable = document.body.hasAttribute('data-canvas-editor'), store = createReviewStore({ getExtraCallsigns: getSketchCallsigns })
  const navigation = ui.element('nav', 'variant-review-navigation')
  navigation.setAttribute('aria-label', 'Variant sections')
  const element = ui.element('section', 'variant-review')
  element.id = 'variant-review'; element.setAttribute('aria-label', 'Variants'); element.hidden = true

  let activeTool = null, annotationsVisible = true
  const lensPill = createLensPill(ui, element, { onChooseLens: lens => onChooseLens?.(lens) })
  const bottomDock = createBottomDock(ui, {
    editable, onToggleMarks: () => setAnnotationsVisible(!annotationsVisible), onChooseTool: tool => setActiveTool(tool),
  })
  const groups = ui.element('div', 'variant-review-groups')
  element.append(groups, bottomDock.dock)
  viewport.append(element, lensPill.pill)

  const collapsed = new Set(), overlays = new Map()
  let sections = new Map(), activity = new Map(), workingJobs = [], canvasSketches = []
  let activeMarkId = null, focusedVariantId = null, lastLoggedFocusId = null
  let sectionKey = '', activeFilterKey = null, dirty = true, scroll = 0, canvasFocusEntries = null

  const queue = createAttentionQueue(ui, navigation, {
    editable, onSelect: key => onSelectSection?.(key),
    onSettle: async (key, name, settled) => {
      try { await store.mutateMark({ action: 'settleSection', sectionKey: key, section: name, settled }); renderQueue() }
      catch (error) { feedbackRail.setError(error.message) }
    },
  })
  const renderQueue = () => queue.render({ sections, activeKey: activeFilterKey, store, activity, working: workingJobs })
  function visibleVariants() {
    if (canvasFocusEntries) return canvasFocusEntries
    const list = []
    for (const [key, { entries }] of sections) if (!sectionKey || sectionKey === key) list.push(...entries)
    return list
  }
  const badgeHandlers = {
    onClick: id => { setActiveMark(null); feedbackRail.openFloating(); focusVariant(id, { scrollRail: true }) },
    onHover: id => setHoverVariant(id),
  }
  function syncFeedbackRail() {
    feedbackRail.setEntries(visibleVariants().map(item => {
      const meta = store.variant(item.id)
      return { id: item.id, label: item.label, question: meta?.question ?? null, marks: meta?.marks ?? [], comments: meta?.comments ?? [] }
    }), focusedVariantId, activeMarkId, canvasSketches)
  }
  const feedbackRail = createFeedbackRail(dock, {
    editable, onHoverVariant: id => setHoverVariant(id), onHoverMark: (_, id) => setHoverMark(id),
    onFocusVariant: id => { focusVariant(id, { scrollCard: true, scrollRail: false }); if (canvasFocusEntries || element.hidden) onFocusCanvasVariant?.(id) },
    onSelectMark: (vid, mid) => { focusVariant(vid, { scrollCard: true, scrollRail: false }); if (canvasFocusEntries || element.hidden) onFocusCanvasVariant?.(vid); setActiveMark(mid) },
    onUpdateMark: (variantId, markId, patch) => runMutation({ action: 'update', variantId, markId, ...patch }),
    onDeleteMark: (variantId, markId) => runMutation({ action: 'delete', variantId, markId }),
    onReactComment: (variantId, commentId, reaction) => runMutation({ action: 'reactComment', variantId, commentId, reaction }),
    onDeleteComment: (variantId, commentId) => runMutation({ action: 'deleteComment', variantId, commentId }),
    onSelectSketch: id => onSelectSketch?.(id), onHoverSketch: id => onHoverSketch?.(id),
    onTabActivated: () => { void refreshReviewContext() },
  })
  async function refreshReviewContext() {
    if (!await store.loadAll()) return
    renderQueue(); if (!element.hidden) render(); onMarksChange?.(null); syncFeedbackRail()
  }
  async function runMutation(body) {
    try {
      const { value } = await store.mutateMark(body)
      if (body.action === 'add' && value?.mark?.id) activeMarkId = value.mark.id
      if (body.action === 'delete' && activeMarkId === body.markId) activeMarkId = null
      if (!element.hidden) {
        overlays.get(body.variantId)?.render()
        syncCardBadge(ui, groups, body.variantId, countPageComments(store.variant(body.variantId)), badgeHandlers)
      }
      onMarksChange?.(body.variantId); onActiveMarkChange?.(activeMarkId); syncFeedbackRail()
      return value
    } catch (error) { feedbackRail.setError(error.message); throw error }
  }

  function focusVariant(variantId, { scrollCard = false, scrollRail = true, log = true } = {}) {
    if (!variantId) return
    focusedVariantId = variantId
    for (const tile of groups.querySelectorAll('.variant-review-card')) {
      const focused = tile.dataset.variantId === variantId
      tile.toggleAttribute('data-focused', focused)
      const titleWrap = tile.querySelector('.variant-review-card-title')
      const dot = titleWrap?.querySelector('.variant-review-focus-dot')
      if (focused && titleWrap && !dot) titleWrap.prepend(ui.element('span', 'variant-review-focus-dot'))
      else if (!focused && dot) dot.remove()
    }
    feedbackRail.focusVariant(variantId, { scroll: scrollRail })
    if (scrollCard && !element.hidden) {
      groups.querySelector(`.variant-review-card[data-variant-id="${CSS.escape(variantId)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
    if (log && editable && lastLoggedFocusId !== variantId) {
      lastLoggedFocusId = variantId
      void store.mutateMark({ action: 'focus', variantId }).catch(() => {})
    }
  }

  function setHoverVariant(variantId) {
    for (const tile of groups.querySelectorAll('.variant-review-card')) tile.toggleAttribute('data-hover-card', Boolean(variantId) && tile.dataset.variantId === variantId)
    if (canvasFocusEntries) onHoverCanvasVariant?.(variantId)
  }
  function setHoverMark(markId) { for (const o of overlays.values()) o.syncHover(markId); onHoverMarkChange?.(markId); feedbackRail.setHoverMark(markId) }
  function setActiveMark(markId) {
    if (activeMarkId === markId) return
    activeMarkId = markId
    for (const o of overlays.values()) o.syncActive()
    onActiveMarkChange?.(activeMarkId); feedbackRail.setActiveMark(activeMarkId)
  }
  function setAnnotationsVisible(visible) {
    annotationsVisible = Boolean(visible)
    element.toggleAttribute('data-marks-hidden', !annotationsVisible)
    document.body.toggleAttribute('data-annotations-hidden', !annotationsVisible)
    bottomDock.setMarksVisible(annotationsVisible); onAnnotationsChange?.(annotationsVisible)
    if (!annotationsVisible && activeMarkId) setActiveMark(null)
  }
  function setActiveTool(tool) {
    activeTool = editable && tool ? tool : null
    if (activeTool && !annotationsVisible) setAnnotationsVisible(true)
    bottomDock.setActiveTool(activeTool); element.toggleAttribute('data-mark-mode', Boolean(activeTool))
    if (activeTool) element.dataset.markTool = activeTool
    else { delete element.dataset.markTool; for (const overlay of overlays.values()) overlay.clearDraft() }
  }
  element.addEventListener('pointerdown', event => {
    const onMark = Boolean(event.target.closest(MARK_HIT_SEL))
    if (activeMarkId && !onMark) setActiveMark(null)
    if (feedbackRail.floating && !onMark && !event.metaKey) feedbackRail.dismissFloating()
  })

  function card(item, inFlowShell = false) {
    const focused = focusedVariantId === item.id
    const tile = ui.element('div', inFlowShell ? 'variant-review-card is-flow-step' : 'variant-review-card')
    tile.dataset.variantId = item.id
    if (focused) tile.setAttribute('data-focused', '')
    tile.title = [item.label, item.note].filter(Boolean).join(' · ')
    const preview = buildPreviewSurface(ui, item.snapshot)
    const overlay = createMarkOverlay(preview, item.id, {
      editable, variantLabel: item.label,
      getMarks: () => store.marksOf(item.id), getNextCallsign: () => store.nextCallsign(),
      getActiveTool: () => activeTool, getActiveMarkId: () => activeMarkId,
      onHoverMark: (_, markId) => setHoverMark(markId),
      onSelectMark: (variantId, markId) => { feedbackRail.openFloating(); focusVariant(variantId, { scrollRail: true }); setActiveMark(markId) },
      onSaveMark: (variantId, payload) => {
        setActiveTool(null); if (!annotationsVisible) setAnnotationsVisible(true)
        feedbackRail.openFloating(); focusVariant(variantId, { scrollRail: true, log: false })
        return runMutation({ action: 'add', variantId, ...payload })
      },
      onUpdateMark: (variantId, markId, patch) => runMutation({ action: 'update', variantId, markId, ...patch }),
      onDeleteMark: (variantId, markId) => runMutation({ action: 'delete', variantId, markId }),
      onError: message => feedbackRail.setError(message),
    })
    overlay.render()
    overlays.set(item.id, overlay)
    tile.addEventListener('click', event => {
      if (activeTool || event.target.closest(MARK_HIT_SEL)) return
      if (event.metaKey) feedbackRail.openFloating()
      focusVariant(item.id, { scrollRail: true })
    })
    tile.append(buildGlassCardHead(ui, item, {
      focused, pageCommentCount: countPageComments(store.variant(item.id)),
      onClickPageComments: badgeHandlers.onClick, onHoverPageComments: badgeHandlers.onHover,
    }), preview)
    return tile
  }

  function renderSubgroup(children) {
    const flowBuckets = Map.groupBy(children, item => (item.id.includes('~') ? item.id.split('~')[0] : null))
    if (![...flowBuckets.entries()].some(([flowId, list]) => flowId && list.length > 1)) {
      const grid = ui.element('div', 'variant-review-grid')
      grid.append(...children.map(item => card(item, false)))
      return grid
    }
    const wrap = ui.element('div', 'variant-review-flow-stack')
    for (const [flowId, list] of flowBuckets) {
      const inShell = Boolean(flowId && list.length > 1)
      const grid = ui.element('div', inShell ? 'variant-review-grid variant-review-flow-shell' : 'variant-review-grid')
      grid.append(...list.map(item => card(item, inShell)))
      wrap.append(grid)
    }
    return wrap
  }

  function select(key) {
    if (sectionKey === key) return
    sectionKey = key; scroll = element.scrollTop = 0; dirty = true
    if (!element.hidden) { render(); syncFeedbackRail() }
  }

  function render() {
    const offset = element.scrollTop
    for (const overlay of overlays.values()) overlay.destroy()
    overlays.clear()
    const content = document.createDocumentFragment()
    for (const [key, { name, entries }] of sections) {
      if ((sectionKey && sectionKey !== key) || !entries.length) continue
      const group = ui.element('div', 'variant-review-group'), header = ui.element('div', 'variant-review-heading'), heading = ui.element('h2')
      group.dataset.reviewSection = key
      const toggle = ui.element('button', 'variant-review-disclosure')
      toggle.type = 'button'; toggle.append(ui.icon('chevronRight'), ui.element('span', '', name)); heading.append(toggle)
      header.append(heading)
      const section = ui.element('div', 'variant-review-body')
      const orient = buildOrientationNode(ui, store.section(name))
      if (orient) section.append(orient)
      const setOpen = open => { section.hidden = !open; toggle.setAttribute('aria-expanded', String(open)) }
      setOpen(sectionKey === key || !collapsed.has(key))
      toggle.onclick = () => { const open = section.hidden; open ? collapsed.delete(key) : collapsed.add(key); setOpen(open) }
      for (const [path, children] of Map.groupBy(entries, item => (item.sectionPath ?? []).join(' · '))) {
        const block = renderSubgroup(children)
        if (path) { const sub = ui.element('div'); sub.append(ui.element('h3', 'variant-review-subgroup', path), block); section.append(sub) }
        else section.append(block)
      }
      group.append(header, section); content.append(group)
    }
    if (!content.childElementCount) content.append(ui.element('p', 'variant-review-empty', 'No variants yet.'))
    groups.replaceChildren(content); element.scrollTop = offset; dirty = false
    if (!focusedVariantId || !visibleVariants().some(v => v.id === focusedVariantId)) focusedVariantId = visibleVariants()[0]?.id ?? null
    syncFeedbackRail()
  }

  window.addEventListener('keydown', event => {
    if (element.hidden || !event.isTrusted || isSketchShortcutExcluded(event)) return
    if (event.key === 'Escape' && !event.defaultPrevented) {
      const activeDraft = [...overlays.values()].find(overlay => overlay.hasDraft())
      if (activeDraft) { event.preventDefault(); activeDraft.clearDraft(); return }
      if (bottomDock.annotateControl.menuOpen) { event.preventDefault(); bottomDock.annotateControl.close(true); return }
      if (activeTool) { event.preventDefault(); setActiveTool(null); return }
      if (activeMarkId) { event.preventDefault(); setActiveMark(null); return }
      if (feedbackRail.floating) { event.preventDefault(); feedbackRail.dismissFloating() }
      return
    }
    if (!editable || event.defaultPrevented || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return
    const key = (event.shiftKey ? 'Shift+' : '') + event.key.toUpperCase()
    if (TOOL_KEYS[key]) { event.preventDefault(); setActiveTool(activeTool === TOOL_KEYS[key] ? null : TOOL_KEYS[key]) }
    else if (key === 'V') { event.preventDefault(); setActiveTool(null) }
  }, true)

  return {
    element, navigation, lensPill, select, store, section: key => sections.get(key),
    get activeMarkId() { return activeMarkId },
    get visible() { return !element.hidden },
    refreshContext: refreshReviewContext,
    focusVariant, setHoverVariant, setHoverMark, setActiveMark, setAnnotationsVisible,
    toggleAnnotations: () => setAnnotationsVisible(!annotationsVisible),
    openFloatingFeedback: () => feedbackRail.openFloating(),
    showFeedbackTab: () => feedbackRail.showTab(),
    addMark: (variantId, payload) => { if (!annotationsVisible) setAnnotationsVisible(true); feedbackRail.openFloating(); focusVariant(variantId, { scrollRail: true, log: false }); return runMutation({ action: 'add', variantId, ...payload }) },
    updateMark: (variantId, markId, patch) => runMutation({ action: 'update', variantId, markId, ...patch }),
    deleteMark: (variantId, markId) => runMutation({ action: 'delete', variantId, markId }),
    setActiveFilter(key) { activeFilterKey = key ?? null; renderQueue() },
    setCanvasSketches(list) { canvasSketches = list ?? []; syncFeedbackRail() },
    setWorking(jobs) { workingJobs = jobs ?? []; renderQueue() },
    cardAt(x, y) {
      const hit = document.elementFromPoint(x, y)?.closest('.variant-review-card')
      const tile = (hit && groups.contains(hit)) ? hit : groups.querySelector('.variant-review-card')
      const preview = tile?.querySelector('.variant-review-preview')
      return tile && preview ? { variantId: tile.dataset.variantId, previewRect: preview.getBoundingClientRect() } : null
    },
    focusSection() { navigation.querySelector('[data-review-section="' + CSS.escape(activeFilterKey ?? sectionKey) + '"]')?.focus({ preventScroll: true }) },
    show(open) {
      if (open === !element.hidden) return
      if (!open) { scroll = element.scrollTop; bottomDock.annotateControl.close(); setActiveTool(null); setActiveMark(null); setHoverVariant(null) }
      element.hidden = !open
      if (open) canvasFocusEntries = null
      feedbackRail.show(open || Boolean(canvasFocusEntries))
      renderQueue()
      if (open) { if (dirty) render(); element.scrollTop = scroll; void refreshReviewContext() }
    },
    setCanvasFocus(section, selectedId = null) {
      canvasFocusEntries = section?.entries ?? null
      if (canvasFocusEntries) { focusedVariantId = selectedId ?? canvasFocusEntries[0]?.id ?? null; feedbackRail.show(true); syncFeedbackRail(); void refreshReviewContext() }
      else feedbackRail.show(!element.hidden)
    },
    focusCanvasVariant(variantId) { if (canvasFocusEntries && variantId) focusVariant(variantId, { scrollCard: false, scrollRail: true, log: true }) },
    update(entries, responses) {
      activity = new Map((responses ?? []).map(item => [item.id, item]))
      const items = (entries ?? []).filter(item => frames.has(item.anchor))
        .sort((a, b) => (activity.get(b.id)?.created ?? b.created ?? 0) - (activity.get(a.id)?.created ?? a.created ?? 0))
      sections = new Map([...Map.groupBy(items, item => JSON.stringify([item.anchor, variantSectionName(item, frames.get(item.anchor))]))].map(([key, list]) =>
        [key, { key, name: list[0].section || frames.get(list[0].anchor).label || 'Variants', entries: list }]))
      if (sectionKey && !sections.has(sectionKey)) sectionKey = ''
      renderQueue(); dirty = true
      if (!element.hidden) { render(); void refreshReviewContext() }
    },
  }
}
