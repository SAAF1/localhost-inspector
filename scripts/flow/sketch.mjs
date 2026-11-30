import { canvasCamera, positionOnCanvas } from './render-frames.mjs'
import { connectSketchToolbar, isSketchShortcutExcluded } from './sketch-toolbar.mjs'
import { createSelection, drawGeometry, positionSelection, resizeGeometry } from './sketch-resize.mjs'
import { editSketchText } from './sketch-text.mjs'
import { sketchRegions } from './sketch-regions.mjs'
import { applyStackLayout, canStack, connectSketchLayout, stackRecord } from './sketch-layout.mjs'
import { createRecord, createSketchNode, draw, isRegion, kindLabel, maxSize, namedSketch, objectBounds, objectOrigin, renderPaint, sketchLabel } from './sketch-objects.mjs'

const endpoint = './sketches.json'
const solid = value => typeof value === 'string' && CSS.supports('color', value)

export function connectSketch({ viewport, dock, background, getCamera, selectCanvas, onOutline }) {
  const layer = document.createElement('div')
  layer.id = 'canvas-sketch'
  layer.setAttribute('aria-label', 'Canvas sketch')
  // The active app iframe renders beside the map. Put sketches above both
  // so drawing on a live screen uses the same surface as drawing beside it.
  viewport.insertBefore(layer, dock)
  const projectLayer = canvasCamera(layer)
  const selection = createSelection()
  let selectionScale
  function syncScale(scale) {
    if (scale === selectionScale) return
    selectionScale = scale
    layer.style.setProperty('--sketch-ui-unit', (1 / scale) + 'px')
  }
  syncScale(getCamera().scale)
  const toolbar = connectSketchToolbar(viewport.querySelector('#sketch-toolbar'), kind => {
    if (kind === null) finish(true)
    const next = tool === kind ? null : kind
    if (next && dock.firstElementChild && !dock.hasAttribute('data-inspector-open')) {
      if (!selectCanvas()) return
      document.querySelector('#inspector-toggle').click()
    }
    setTool(next)
  })
  const saveNotice = document.createElement('div')
  saveNotice.id = 'sketch-save'
  saveNotice.hidden = true
  const status = document.createElement('span')
  status.setAttribute('aria-live', 'polite')
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = 'Retry save'
  saveNotice.append(status, retry)
  viewport.append(saveNotice)

  const objects = new Map()
  const layout = connectSketchLayout(layer, objects, getCamera)
  const regionHierarchy = () => sketchRegions([...objects.values()].filter(item => !item.pending && !layout.parent(item)))
  function contentsOf(region) {
    const { children } = regionHierarchy()
    const descendants = [...children.get(region) ?? []]
    for (const child of descendants) {
      for (const nested of children.get(child) ?? []) descendants.push(nested)
    }
    return descendants.map(child => ({ child, ...objectOrigin(child.record) }))
  }
  const picked = new Set()
  let grouping
  let outlineRows
  function refreshStructure() {
    outlineRows = undefined
    onOutline()
  }
  document.fonts.addEventListener('loadingdone', () => { if (objects.size) refreshStructure() })
  let selected, gesture, tool, editing, naming, suppressClick
  let revision, saving, dirty, conflict
  function announce(message, canRetry = false) {
    status.textContent = message
    retry.hidden = !canRetry
    saveNotice.hidden = !message
  }

  async function save() {
    if (saving || conflict) return
    dirty = true
    saving = true
    announce('Saving sketch…')
    try {
      while (dirty) {
        dirty = false
        const response = await fetch(endpoint, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: 1, revision, objects: [...objects.values()].filter(item => !item.pending).map(item => item.record) }),
        })
        const result = await response.json()
        if (!response.ok) {
          conflict = response.status === 409
          throw Error(result.error)
        }
        revision = result.revision
      }
      announce('')
    } catch (error) {
      dirty = true
      announce(error.message || 'Could not save the sketch.', !conflict)
    } finally { saving = false }
  }
  function commit(keepGrouping = false) {
    if (grouping && !keepGrouping) {
      grouping = null
      background.refreshGeometry()
    }
    dirty = true
    void save()
  }
  retry.addEventListener('click', save)

  function add(record, pending = false) {
    const node = createSketchNode(record)
    const item = { node, record, pending }
    item.surface = {
      element: node, key: 'sketch:' + record.id, kind: kindLabel(record.kind),
      color: () => record.paint.color,
      readPaint: () => record.paint,
      render: color => renderPaint(node, record.kind, color),
      getGeometry: () => ({ ...item.preview ?? record, sketch: {
        count: picked.size, order: layout.actions(item), canUndoGrouping: grouping?.item === item,
      } }),
      savePaint(paint) {
        if (solid(paint.color)) {
          record.paint = { color: paint.color, opacity: paint.opacity, visible: paint.visible, ...(paint.variable ? { variable: paint.variable } : {}) }
          commit()
        }
      },
      saveGeometry(changes) {
        if (record.kind === 'stack') {
          if (!applyStackLayout(record, changes)) return
          render(item)
          refreshStructure()
          commit()
          return
        }
        const fields = record.kind === 'text' ? { fontSize: [1, 2000], fontWeight: [1, 1000] }
          : { width: [1, maxSize], height: [1, maxSize], radius: [0, maxSize], weight: [0, maxSize] }
        for (const [key, [min, max]] of Object.entries(fields)) {
          const value = changes[key]
          if (Object.hasOwn(record, key) && Number.isFinite(value) && value >= min && value <= max) record[key] = value
        }
        if (record.kind === 'text') {
          if (changes.typography) {
            const { name, family, lineHeight, letterSpacing } = changes.typography
            if (/^--[a-zA-Z_][a-zA-Z0-9_-]{0,78}$/.test(name) && CSS.supports('font-family', family) &&
                CSS.supports('line-height', lineHeight) && CSS.supports('letter-spacing', letterSpacing))
              record.typography = { name, family, lineHeight, letterSpacing }
          } else if (record.typography && (changes.detachTextStyle || changes.fontSize !== undefined || changes.fontWeight !== undefined)) {
            delete record.typography.name
          }
        }
        if (Object.hasOwn(record, 'stroke') && solid(changes.stroke)) record.stroke = changes.stroke
        render(item)
        refreshStructure()
        commit()
      },
    }
    if (!objects.size) {
      const view = getCamera()
      projectLayer(view)
      syncScale(view.scale)
    }
    objects.set(record.id, item)
    draw(record, node)
    layer.append(node)
    return item
  }

  function render(item, record = item.record) {
    draw(record, item.node)
    if (selected === item) positionSelection(selection, record)
  }

  function clearSelection() {
    if (!picked.size) return
    for (const item of picked) {
      item.node.removeAttribute('data-selected')
      item.node.removeAttribute('data-in-multiselect')
    }
    selection.remove()
    picked.clear()
    selected = null
    onOutline()
  }

  function select(item, extend = false) {
    const eligible = candidate => canStack(candidate) && !layout.parent(candidate)
    if (!extend || !selected || !eligible(item) || ![...picked].every(eligible)) {
      if (selected === item && picked.size === 1) return true
      if (!selectCanvas()) return false
      clearSelection()
      picked.add(item)
    } else if (picked.has(item)) {
      if (picked.size === 1) return true
      item.node.removeAttribute('data-selected')
      item.node.removeAttribute('data-in-multiselect')
      picked.delete(item)
    } else {
      picked.add(item)
    }
    selected = picked.has(item) ? item : [...picked].at(-1)
    selection.remove()
    for (const candidate of picked) {
      candidate.node.setAttribute('data-selected', '')
      candidate.node.toggleAttribute('data-in-multiselect', picked.size > 1)
    }
    if (picked.size === 1) {
      selected.node.append(selection)
      positionSelection(selection, selected.record)
    }
    background.select(selected.surface)
    background.refreshGeometry()
    onOutline()
    return true
  }

  function remove(item) {
    if (picked.has(item)) {
      clearSelection()
      background.select(null)
    }
    const stack = layout.unlink(item)
    if (item.record.kind === 'stack') {
      for (const id of item.record.children.splice(0)) {
        const child = objects.get(id)
        child.node.remove()
        objects.delete(id)
        layout.unlink(child)
      }
    }
    item.node.remove()
    objects.delete(item.record.id)
    if (stack && !stack.record.children.length && objects.has(stack.record.id)) remove(stack)
    refreshStructure()
  }

  function makeStack(axis) {
    const items = [...picked]
    if (items.length < 2 || !items.every(item => canStack(item) && !layout.parent(item))) return
    const stack = add(stackRecord(items, axis))
    grouping = { item: stack, positions: new Map(items.map(({ record }) => [record.id, { x: record.x, y: record.y }])) }
    layout.mount(stack)
    refreshStructure()
    select(stack)
    commit(true)
  }

  function ungroup(stack, undo = false) {
    const children = layout.release(stack, undo ? grouping?.positions : undefined)
    stack.record.children.length = 0
    remove(stack)
    for (const child of children) render(child)
    children.forEach((child, index) => select(child, index > 0))
    commit()
  }

  function edit(item, isNew = false) {
    const { node, record } = item
    if (node.hasAttribute('data-editing') || !select(item)) return
    editing = editSketchText(node, record, value => {
      editing = null
      if (isNew && !value.trim()) {
        remove(item)
        return
      }
      const changed = value !== record.text
      record.text = value
      item.pending = false
      render(item)
      if (changed || isNew) {
        refreshStructure()
        commit()
      }
    })
  }

  function saveName(item, value) {
    if (!item || item.pending || !namedSketch(item.record.kind)) return
    const name = value.trim()
    if (!name || name.length > 120 || /[\r\n]/.test(name) || name === sketchLabel(item.record)) return
    item.record.name = name
    render(item)
    if (item === selected) background.refreshGeometry()
    refreshStructure()
    commit()
  }

  function rename(item) {
    if (!namedSketch(item.record.kind) || naming || !select(item)) return
    const label = item.node.firstElementChild
    const field = document.createElement('input')
    field.className = 'sketch-name-editor'
    field.setAttribute('aria-label', 'Layer name')
    field.value = sketchLabel(item.record)
    field.maxLength = 120
    label.hidden = true
    item.node.append(field)
    naming = field
    let cancelled = false
    field.addEventListener('keydown', event => {
      if (event.isComposing) return
      if (event.key !== 'Escape' && event.key !== 'Enter') return
      event.preventDefault()
      event.stopPropagation()
      cancelled = event.key === 'Escape'
      field.blur()
      item.node.focus({ preventScroll: true })
    })
    field.addEventListener('blur', () => {
      naming = null
      label.hidden = false
      field.remove()
      if (!cancelled) saveName(item, field.value)
    }, { once: true })
    field.focus({ preventScroll: true })
    field.select()
  }

  function openOutline(id, { extend } = {}) {
    editing?.blur()
    naming?.blur()
    const item = objects.get(id)
    if (!item || item.pending || !select(item, extend)) return null
    const { x, y, width, height } = item.node.getBoundingClientRect()
    return { x: x + width / 2, y: y + height / 2 }
  }

  dock.addEventListener('sketch-inspector-action', event => {
    if (!selected || event.target !== dock.firstElementChild) return
    const { key, action } = event.detail ?? {}
    if (key !== selected.surface.key) return
    if (action === 'rename') rename(selected)
    if (action === 'row' || action === 'column') makeStack(action)
    if (action === 'ungroup' && selected.record.kind === 'stack') ungroup(selected)
    if (action === 'undo-group' && grouping?.item === selected) ungroup(selected, true)
    if ((action === 'earlier' || action === 'later') && layout.reorder(selected, action === 'earlier' ? -1 : 1)) {
      background.refreshGeometry()
      refreshStructure()
      commit()
    }
    if (action === 'copy' && !selected.pending) {
      const url = new URL(location.href)
      const hash = new URLSearchParams(url.hash.slice(1))
      hash.set('view', 'canvas')
      hash.set('sketch', selected.record.id)
      url.hash = hash
      void navigator.clipboard.writeText(url.href).catch(() => announce('Could not copy the sketch link.'))
    }
  }, true)

  function setTool(next) {
    tool = next
    if (tool) viewport.dataset.sketchTool = tool
    else delete viewport.dataset.sketchTool
    toolbar.setActive(tool)
  }

  function pointer(event) {
    suppressClick = false
    if (gesture || event.button !== 0 || event.metaKey || !document.body.hasAttribute('data-expanded') ||
        event.target.closest('#workspace-toolbar, #sketch-toolbar, #localhost-inspector-dock, #variant-properties, #sketch-save, textarea, input')) return
    const item = objects.get(event.target.closest('[data-sketch-id]')?.dataset.sketchId)
    if (!tool && !item) return
    event.preventDefault()
    event.stopPropagation()
    editing?.blur()
    const handle = !tool && event.target.closest('[data-sketch-handle]')?.dataset.sketchHandle
    if (!tool && event.shiftKey && !handle) {
      select(item, true)
      return
    }
    const view = getCamera()
    const box = viewport.getBoundingClientRect()
    const x = Math.round((event.clientX - box.left - view.x) / view.scale)
    const y = Math.round((event.clientY - box.top - view.y) / view.scale)
    const creating = Boolean(tool)
    const target = creating ? add(createRecord(tool, x, y), true) : item
    if (!select(target)) { if (creating) remove(target); return }
    if (creating) target.node.setAttribute('data-drawing', '')
    target.node.focus({ preventScroll: true })
    if (!handle && layout.parent(target)) return
    gesture = { id: event.pointerId, item: target, creating, scale: view.scale, clientX: event.clientX, clientY: event.clientY,
      x: target.record.x, y: target.record.y, moved: false, handle,
      bounds: handle ? objectBounds(target.record, target.node) : null,
      contents: !creating && !handle && isRegion(target.record.kind) ? contentsOf(target) : [] }
    viewport.dataset.sketchDrag = handle || 'move'
    if (creating || handle) viewport.setPointerCapture(event.pointerId)
  }

  function move(event) {
    if (gesture?.id !== event.pointerId) return
    const { item, creating, handle, bounds, clientX, clientY, x, y, scale, contents } = gesture
    if (!gesture.moved && Math.hypot(event.clientX - clientX, event.clientY - clientY) < 3) return
    if (!gesture.moved && !creating && !handle && event.type === 'pointermove') viewport.setPointerCapture(event.pointerId)
    gesture.moved = true
    const dx = Math.round((event.clientX - clientX) / scale)
    const dy = Math.round((event.clientY - clientY) / scale)
    if (creating || handle) {
      const geometry = creating ? drawGeometry(item.record, dx, dy, event)
        : resizeGeometry(item.record, bounds, handle, dx, dy, event)
      item.preview = { ...item.record, ...geometry }
      render(item, item.preview)
    } else {
      item.preview = { ...item.record, x: x + dx, y: y + dy }
      const origin = objectOrigin(item.preview)
      positionOnCanvas(item.node, origin.x, origin.y)
      for (const member of contents) positionOnCanvas(member.child.node, member.x + dx, member.y + dy)
    }
  }
  function finish(cancelled) {
    if (!gesture) return
    const { id, item, creating, moved, contents, x, y } = gesture
    gesture = null
    delete viewport.dataset.sketchDrag
    if (viewport.hasPointerCapture(id)) viewport.releasePointerCapture(id)
    if (creating) {
      item.node.removeAttribute('data-drawing')
      setTool(null)
    }
    suppressClick = creating || moved
    if (cancelled) {
      if (creating) remove(item)
      else {
        render(item)
        for (const member of contents) positionOnCanvas(member.child.node, member.x, member.y)
      }
    } else if (creating || moved) {
      if (item.preview) Object.assign(item.record, item.preview)
      for (const { child } of contents) {
        child.record.x += item.record.x - x
        child.record.y += item.record.y - y
      }
      if (creating && item.record.kind === 'text') edit(item, true)
      else {
        item.pending = false
        refreshStructure()
        commit()
      }
    }
    delete item.preview
  }
  window.addEventListener('click', event => {
    if (!suppressClick) return
    suppressClick = false
    if (!viewport.contains(event.target) || event.target.closest('#workspace-toolbar, #sketch-toolbar, #localhost-inspector-dock, #sketch-save')) return
    event.preventDefault()
    event.stopPropagation()
  }, true)
  viewport.addEventListener('pointerdown', pointer)
  viewport.addEventListener('pointermove', move)
  viewport.addEventListener('pointerup', event => {
    if (event.pointerId !== gesture?.id) return
    move(event)
    finish(false)
  })
  viewport.addEventListener('lostpointercapture', event => { if (event.pointerId === gesture?.id) finish(true) })
  viewport.addEventListener('pointercancel', event => { if (event.pointerId === gesture?.id) finish(true) })
  viewport.addEventListener('dblclick', event => {
    if (!document.body.hasAttribute('data-expanded') || tool || gesture || event.metaKey ||
        event.target.closest('input, textarea, #workspace-toolbar, #sketch-toolbar, #localhost-inspector-dock, #variant-properties, #sketch-save')) return
    const item = objects.get(event.target.closest('[data-sketch-id]')?.dataset.sketchId)
    if (item) {
      if (item.record.kind === 'text') edit(item)
      else if (event.target.closest('.sketch-region-label')) rename(item)
      return
    }
    if (event.target.closest('.flow-frame, .linked-frame, .variant-section-surface, iframe, button')) return
    const view = getCamera()
    const box = viewport.getBoundingClientRect()
    const region = regionHierarchy().regionAt((event.clientX - box.left - view.x) / view.scale,
      (event.clientY - box.top - view.y) / view.scale)
    if (region) rename(region)
  })
  window.addEventListener('keydown', event => {
    if (!document.body.hasAttribute('data-expanded') || isSketchShortcutExcluded(event)) return
    if (event.key.toLowerCase() === 'a' && event.shiftKey && !event.metaKey && !event.altKey && !event.ctrlKey && picked.size > 1) {
      event.preventDefault()
      makeStack('column')
      return
    }
    if (event.key.toLowerCase() === 'z' && (event.metaKey || event.ctrlKey) && !event.shiftKey && grouping && selected === grouping.item) {
      event.preventDefault()
      ungroup(selected, true)
      return
    }
    if (event.key === 'Escape' && !toolbar.menuOpen && (gesture || tool)) {
      event.preventDefault()
      finish(true)
      setTool(null)
    }
  }, true)
  layer.addEventListener('focusin', event => {
    const item = objects.get(event.target.dataset.sketchId)
    if (item) select(item)
  })
  layer.addEventListener('keydown', event => {
    if (event.target !== selected?.node) return
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      remove(selected)
      commit()
    } else if (event.key === 'F2' && namedSketch(selected.record.kind)) {
      event.preventDefault()
      rename(selected)
    } else if (event.key === 'Enter' && selected.record.kind === 'text') {
      event.preventDefault()
      edit(selected)
    }
  })

  const ready = fetch(endpoint).then(async response => {
    if (!response.ok) throw Error()
    const document = await response.json()
    revision = document.revision
    for (const record of document.objects) add(record)
    for (const item of objects.values()) if (item.record.kind === 'stack') layout.mount(item)
    toolbar.show()
    refreshStructure()
  }).catch(() => announce('Could not load the canvas sketch. Reload to try again.'))

  return {
    clearSelection,
    ready,
    openOutline,
    renameOutline(id, name) { saveName(objects.get(id), name) },
    outline() {
      if (outlineRows) return outlineRows
      const { roots, children } = regionHierarchy()
      function row(item) {
        const { record } = item
        const members = record.children ? record.children.map(id => objects.get(id)) : children.get(item) ?? []
        return { key: 'sketch:' + record.id, label: sketchLabel(record), kind: record.kind,
          rename: namedSketch(record.kind), children: members.map(row) }
      }
      return outlineRows = roots.map(row)
    },
    get primaryKey() { return selected?.surface.key },
    get selectedKeys() { return new Set([...picked].map(item => item.surface.key)) },
    project(view) {
      if (!objects.size) return
      projectLayer(view)
      syncScale(view.scale)
    },
    get dragging() { return Boolean(gesture) },
    leave() {
      editing?.blur()
      naming?.blur()
      finish(true)
      setTool(null)
      toolbar.close()
      if (selected) background.select(null)
      clearSelection()
    },
    bounds: () => [...objects.values()].filter(item => !layout.parent(item)).map(({ node, record }) => {
      const bounds = objectBounds(record, node)
      const labelHeight = namedSketch(record.kind) ? node.firstElementChild.offsetHeight : 0
      return { ...bounds, y: bounds.y - labelHeight, labelHeight }
    }),
  }
}
