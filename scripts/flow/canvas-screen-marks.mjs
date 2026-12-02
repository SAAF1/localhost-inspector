import { createMarkOverlay } from './variant-review-marks.mjs'
import { countPageComments, createPageCommentBadge } from './variant-review-store.mjs'

const SCREEN_MARK_TOOLS = new Set(['rectangle', 'arrow', 'line', 'text'])

export function createCanvasScreenMarks({
  map, store, editable, getActiveMarkId, getActiveTool,
  onSelectMark, onHoverMark, onSaveMark, onUpdateMark, onDeleteMark,
  onClickPageComments, onHoverPageComments, onEnsureVisible, onError,
}) {
  const ui = window.LocalhostInspector
  const overlays = new Map()
  let currentTool = null
  let activeDragCleanup = null

  function contentHost(wrapper) {
    let host = wrapper.querySelector(':scope > .canvas-mark-host')
    if (!host) {
      host = ui.element('div', 'canvas-mark-host')
      wrapper.append(host)
    }
    return host
  }

  function syncBadge(wrapper, variantId) {
    const title = wrapper.querySelector(':scope > .frame-caption > h2')
    if (!title) return
    const existing = title.querySelector('.vr-page-comment-badge')
    const count = countPageComments(store.variant(variantId))
    if (!count) { existing?.remove(); return }
    const next = createPageCommentBadge(ui, variantId, count, {
      onClick: onClickPageComments,
      onHover: onHoverPageComments,
    })
    if (existing) existing.replaceWith(next)
    else title.append(next)
  }

  function ensureOverlay(variantId, wrapper, label) {
    const existing = overlays.get(variantId)
    if (existing && existing.wrapper === wrapper && existing.host.isConnected) return existing
    if (existing) {
      existing.overlay.destroy()
      existing.host.remove()
      overlays.delete(variantId)
    }
    const host = contentHost(wrapper)
    const overlay = createMarkOverlay(host, variantId, {
      editable,
      variantLabel: label || wrapper.querySelector(':scope > .frame-caption h2')?.textContent?.trim() || variantId,
      getMarks: () => store.marksOf(variantId),
      getNextCallsign: () => store.nextCallsign(),
      getActiveTool: () => currentTool ?? getActiveTool?.() ?? null,
      getActiveMarkId,
      onSelectMark,
      onHoverMark,
      onSaveMark,
      onUpdateMark,
      onDeleteMark,
      onError,
    })
    const entry = { overlay, host, wrapper }
    overlays.set(variantId, entry)
    return entry
  }

  function syncFrames(variantFrames) {
    const liveIds = new Set()
    for (const [variantId, frame] of variantFrames) {
      const wrapper = frame.element ?? map.querySelector(`[data-variant="${CSS.escape(variantId)}"]`)
      if (!wrapper?.isConnected || frame.hidden) continue
      liveIds.add(variantId)
      syncBadge(wrapper, variantId)
      const entry = ensureOverlay(variantId, wrapper, frame.label)
      entry.overlay.syncBounds()
      entry.overlay.render()
    }
    for (const [id, entry] of overlays) {
      if (liveIds.has(id)) continue
      entry.overlay.destroy()
      entry.host.remove()
      overlays.delete(id)
    }
  }

  function findHitAt(clientX, clientY) {
    for (const wrapper of map.querySelectorAll('[data-variant]')) {
      if (!wrapper.isConnected) continue
      const style = getComputedStyle(wrapper)
      if (style.display === 'none' || style.visibility === 'hidden') continue
      const rect = wrapper.getBoundingClientRect()
      if (rect.width < 12 || rect.height < 12) continue
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        const variantId = wrapper.dataset.variant
        if (!variantId) continue
        return { variantId, entry: ensureOverlay(variantId, wrapper) }
      }
    }
    return null
  }

  function handleToolPointerDown(tool, event) {
    if (!editable || !SCREEN_MARK_TOOLS.has(tool)) return false
    const hit = findHitAt(event.clientX, event.clientY)
    if (!hit) return false
    activeDragCleanup?.()
    onEnsureVisible?.()
    currentTool = tool
    hit.entry.overlay.syncBounds()
    if (!hit.entry.overlay.beginDrag(event, { tool, capture: false })) {
      currentTool = null
      return false
    }
    if (tool === 'text') {
      currentTool = null
      return true
    }
    const onMove = moveEvent => {
      if (moveEvent.pointerId !== event.pointerId) return
      hit.entry.overlay.moveDrag(moveEvent)
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      if (activeDragCleanup === cleanup) activeDragCleanup = null
      currentTool = null
    }
    const onUp = upEvent => {
      if (upEvent.pointerId !== event.pointerId) return
      cleanup()
      hit.entry.overlay.finishDrag(upEvent)
    }
    const onCancel = cancelEvent => {
      if (cancelEvent.pointerId !== event.pointerId) return
      cleanup()
      hit.entry.overlay.cancelDrag()
    }
    activeDragCleanup = cleanup
    window.addEventListener('pointermove', onMove, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    return true
  }

  return {
    syncFrames,
    handleToolPointerDown,
    renderAll() {
      for (const [id, entry] of overlays) {
        syncBadge(entry.wrapper, id)
        entry.overlay.syncBounds()
        entry.overlay.render()
      }
    },
    renderVariant(variantId) {
      const entry = overlays.get(variantId)
      if (!entry) return
      syncBadge(entry.wrapper, variantId)
      entry.overlay.syncBounds()
      entry.overlay.render()
    },
    syncActive() { for (const { overlay } of overlays.values()) overlay.syncActive() },
    syncHover(markId) { for (const { overlay } of overlays.values()) overlay.syncHover(markId) },
    clearDrafts() { activeDragCleanup?.(); for (const { overlay } of overlays.values()) overlay.clearDraft() },
    hasDraft() { return [...overlays.values()].some(({ overlay }) => overlay.hasDraft()) },
  }
}
