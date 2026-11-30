import { isRegion, objectBounds } from './sketch-objects.mjs'

function contains(parent, child) {
  return parent.x <= child.x && parent.y <= child.y &&
    parent.x + parent.width >= child.x + child.width &&
    parent.y + parent.height >= child.y + child.height
}

export function regionContents(items, regionHierarchy) {
  const members = new Set()
  if ([...items].some(item => isRegion(item.record.kind))) {
    const { children } = regionHierarchy()
    for (const item of items) for (const child of children.get(item) ?? []) members.add(child)
    for (const item of members) for (const child of children.get(item) ?? []) members.add(child)
  }
  return members
}

export function sketchRegions(items) {
  const children = new Map()
  if (!items.some(item => isRegion(item.record.kind))) return { roots: items, children, regionAt: () => undefined }

  const entries = items.map(item => ({ item, bounds: objectBounds(item.record, item.node), region: isRegion(item.record.kind) }))
  const regions = entries.filter(entry => entry.region)
  // Stable sort keeps document order when equally sized regions both contain a sketch.
  regions.sort((a, b) => a.bounds.width * a.bounds.height - b.bounds.width * b.bounds.height)
  const roots = []
  for (const { item, bounds, region } of entries) {
    const parent = regions.find(candidate => {
      // A region can only belong to a strictly larger region, so the tree cannot cycle.
      if (region && candidate.bounds.width === bounds.width && candidate.bounds.height === bounds.height) return false
      return contains(candidate.bounds, bounds)
    })?.item
    if (!parent) {
      roots.push(item)
      continue
    }
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(item)
  }
  function regionAt(x, y) {
    return regions.find(region => contains(region.bounds, { x, y, width: 0, height: 0 }))?.item
  }
  return { roots, children, regionAt }
}
