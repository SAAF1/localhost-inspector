import { isSegment, maxSize } from './sketch-objects.mjs'

const directions = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']
const at = (handle, first, last) => handle.includes(first) ? -1 : handle.includes(last) ? 1 : 0
const size = value => Math.min(maxSize, Math.max(1, value))

function handle(name) {
  const node = document.createElement('span')
  node.dataset.sketchHandle = name
  return node
}

export function createSelection() {
  const box = document.createElement('div')
  box.className = 'sketch-selection'
  box.setAttribute('aria-hidden', 'true')
  box.append(...[...directions, 'start', 'end'].map(handle))
  return box
}

export function positionSelection(box, record) {
  box.toggleAttribute('data-segment', isSegment(record.kind))
  if (!box.hasAttribute('data-segment')) return
  box.style.setProperty('--sketch-start-x', record.dx < 0 ? '100%' : record.dx > 0 ? '0%' : '50%')
  box.style.setProperty('--sketch-start-y', record.dy < 0 ? '100%' : record.dy > 0 ? '0%' : '50%')
}

function vector(dx, dy, snap) {
  if (snap) {
    const step = Math.PI / 4
    const angle = Math.round(Math.atan2(dy, dx) / step) * step
    const length = Math.hypot(dx, dy)
    dx = Math.round(Math.cos(angle) * length)
    dy = Math.round(Math.sin(angle) * length)
  }
  return {
    dx: Math.max(-maxSize, Math.min(maxSize, dx || (dy === 0 ? 1 : 0))),
    dy: Math.max(-maxSize, Math.min(maxSize, dy)),
  }
}

export function drawGeometry(record, dx, dy, { shiftKey, altKey }) {
  const { x, y, kind } = record
  if (isSegment(kind)) return vector(dx, dy, shiftKey)
  if (shiftKey && kind !== 'text') {
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    dx = Math.sign(dx || 1) * side
    dy = Math.sign(dy || 1) * side
  }
  const width = size(Math.abs(dx) * (altKey ? 2 : 1))
  const height = size(Math.abs(dy) * (altKey ? 2 : 1))
  return {
    x: x - (altKey ? width / 2 : dx < 0 ? width : 0),
    y: y - (altKey ? height / 2 : dy < 0 ? height : 0),
    width, height,
  }
}

export function resizeGeometry(record, bounds, handle, dx, dy, { shiftKey, altKey }) {
  if (isSegment(record.kind)) {
    const fromStart = handle === 'start'
    const delta = vector(record.dx + (fromStart ? -dx : dx), record.dy + (fromStart ? -dy : dy), shiftKey)
    return {
      ...delta,
      x: fromStart ? record.x + record.dx - delta.dx : record.x,
      y: fromStart ? record.y + record.dy - delta.dy : record.y,
    }
  }
  const horizontal = at(handle, 'w', 'e')
  const vertical = at(handle, 'n', 's')
  const multiplier = altKey ? 2 : 1
  let width = size(bounds.width + dx * horizontal * multiplier)
  let height = size(bounds.height + dy * vertical * multiplier)
  if (shiftKey && record.kind !== 'text') {
    const horizontalScale = width / bounds.width
    const verticalScale = height / bounds.height
    const factor = horizontal && (!vertical || Math.abs(horizontalScale - 1) >= Math.abs(verticalScale - 1))
      ? horizontalScale : verticalScale
    const clamped = Math.max(1 / Math.min(bounds.width, bounds.height),
      Math.min(factor, maxSize / Math.max(bounds.width, bounds.height)))
    width = Math.round(bounds.width * clamped)
    height = Math.round(bounds.height * clamped)
  }
  const origin = (start, previous, next, direction) => start +
    (previous - next) * (altKey || !direction ? 0.5 : direction < 0 ? 1 : 0)
  const geometry = { x: origin(bounds.x, bounds.width, width, horizontal),
    y: origin(bounds.y, bounds.height, height, vertical), width }
  if (record.kind !== 'text' || record.height !== undefined || vertical) geometry.height = height
  return geometry
}
