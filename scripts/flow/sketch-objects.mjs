import { positionOnCanvas } from './render-frames.mjs'
import { showText } from './sketch-text.mjs'

const ink = '#23252D'
const fill = '#E0E8FF'
export const maxSize = 8192
export const isSegment = kind => kind === 'line' || kind === 'arrow'
export const isRegion = kind => kind === 'frame' || kind === 'section'
export const kindLabel = kind => kind === 'stack' ? 'Auto layout' : kind[0].toUpperCase() + kind.slice(1)
export const sketchLabel = record => record.name || (record.kind === 'text' && record.text.trim().split('\n')[0].slice(0, 90)) || kindLabel(record.kind)
export const namedSketch = kind => isRegion(kind) || kind === 'stack'
const svgNode = name => document.createElementNS('http://www.w3.org/2000/svg', name)

export function objectOrigin({ x, y, dx = 0, dy = 0 }) {
  return { x: x + Math.min(0, dx), y: y + Math.min(0, dy) }
}

export function objectBounds(record, node) {
  const origin = objectOrigin(record)
  if (isSegment(record.kind)) {
    return { ...origin, width: Math.max(1, Math.abs(record.dx)), height: Math.max(1, Math.abs(record.dy)) }
  }
  return { ...origin, width: record.width ?? node.offsetWidth, height: record.height ?? node.offsetHeight }
}

export function renderPaint(node, kind, color) {
  node.style[kind === 'text' || isSegment(kind) ? 'color' : 'backgroundColor'] = color
}

function segmentNode() {
  const svg = svgNode('svg')
  svg.setAttribute('class', 'sketch-segment')
  svg.setAttribute('aria-hidden', 'true')
  const stroke = svgNode('path')
  const hit = svgNode('path')
  stroke.setAttribute('stroke', 'currentColor')
  hit.setAttribute('stroke', 'transparent')
  hit.setAttribute('class', 'sketch-segment-hit')
  for (const path of [stroke, hit]) {
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke-linecap', 'round')
    path.setAttribute('stroke-linejoin', 'round')
  }
  svg.append(stroke, hit)
  return svg
}

function drawSegment(record, node) {
  const { dx, dy, weight } = record
  const startX = dx === 0 ? 0.5 : Math.max(0, -dx)
  const startY = dy === 0 ? 0.5 : Math.max(0, -dy)
  const endX = startX + dx
  const endY = startY + dy
  const length = Math.hypot(dx, dy)
  let path = `M${startX} ${startY} L${endX} ${endY}`
  if (record.kind === 'arrow' && length) {
    const head = Math.min(0.65 * length, Math.max(12, 4 * weight))
    const ux = dx / length
    const uy = dy / length
    const baseX = endX - head * ux
    const baseY = endY - head * uy
    const wingX = head * uy * 0.5
    const wingY = head * ux * 0.5
    path += ` M${baseX + wingX} ${baseY - wingY} L${endX} ${endY} L${baseX - wingX} ${baseY + wingY}`
  }
  const [stroke, hit] = node.firstElementChild.children
  stroke.setAttribute('stroke-width', weight)
  hit.setAttribute('stroke-width', Math.max(14, weight))
  for (const line of [stroke, hit]) line.setAttribute('d', path)
}

export function draw(record, node) {
  const { x, y } = objectOrigin(record)
  positionOnCanvas(node, x, y)
  const { color, opacity, visible } = record.paint
  renderPaint(node, record.kind, visible ? 'color-mix(in srgb, ' + color + ' ' + opacity + '%, transparent)' : 'transparent')
  if (namedSketch(record.kind)) {
    node.firstElementChild.textContent = sketchLabel(record)
    node.setAttribute('aria-label', sketchLabel(record))
  }
  if (record.kind === 'stack') {
    const { padding } = record
    const insets = typeof padding === 'number' ? padding + 'px' :
      [padding.top, padding.right, padding.bottom, padding.left].map(value => value + 'px').join(' ')
    Object.assign(node.style, { flexDirection: record.axis, gap: record.gap + 'px', padding: insets,
      alignItems: { start: 'flex-start', center: 'center', end: 'flex-end' }[record.align] })
  } else if (record.kind === 'text') {
    showText(node, record)
  } else {
    const { width, height } = objectBounds(record, node)
    Object.assign(node.style, { width: width + 'px', height: height + 'px' })
    if (isSegment(record.kind)) drawSegment(record, node)
    else {
      node.style.borderColor = record.stroke
      node.style.borderWidth = record.weight + 'px'
      node.style.setProperty('--sketch-stroke', record.weight + 'px')
      if (record.kind === 'rectangle') node.style.borderRadius = record.radius + 'px'
    }
  }
}

export function createRecord(kind, x, y) {
  const record = { id: crypto.randomUUID(), kind, x, y, paint: { color: fill, opacity: 100, visible: true } }
  if (kind === 'text') return { ...record, text: '', fontSize: 26, fontWeight: 400, paint: { ...record.paint, color: ink } }
  if (isSegment(kind)) return { ...record, dx: 180, dy: 0, weight: 3, paint: { ...record.paint, color: ink } }
  if (isRegion(kind)) return { ...record, width: 320, height: 220, weight: 2, stroke: '#667791',
    paint: { ...record.paint, color: kind === 'frame' ? '#FFFFFF' : '#E2E7FB', opacity: 50 } }
  return { ...record, width: 180, height: 110, stroke: ink, weight: 0, ...(kind === 'rectangle' ? { radius: 0 } : {}) }
}

export function createSketchNode(record) {
  const node = document.createElement('div')
  node.dataset.sketchId = record.id
  node.className = 'sketch-object sketch-' + record.kind
  node.tabIndex = 0
  node.setAttribute('aria-label', 'Canvas ' + record.kind)
  if (record.kind === 'text') {
    const copy = document.createElement('span')
    copy.className = 'sketch-text-copy'
    node.append(copy)
  }
  if (isSegment(record.kind)) node.append(segmentNode())
  if (namedSketch(record.kind)) {
    const label = document.createElement('span')
    label.className = 'sketch-region-label'
    label.textContent = sketchLabel(record)
    node.append(label)
  }
  return node
}
