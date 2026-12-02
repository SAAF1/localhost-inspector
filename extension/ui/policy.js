(() => {
  const ui = window.LocalhostInspector ||= {}
  const layouts = new Set(['flex', 'inline-flex', 'grid', 'inline-grid'])
  ui.widthModes = node => {
    const parent = node.parentElement && getComputedStyle(node.parentElement)
    const own = getComputedStyle(node)
    if (!parent || layouts.has(parent.display) || !['block', 'flow-root', 'flex', 'grid'].includes(own.display) ||
        own.boxSizing !== 'border-box' || !['static', 'relative'].includes(own.position)) return []
    return ['fill', 'hug']
  }
  const boxesWithoutPadding = new Set([
    'contents', 'table-row', 'table-row-group', 'table-header-group',
    'table-footer-group', 'table-column', 'table-column-group',
  ])
  ui.canApplyPadding = style => !boxesWithoutPadding.has(style.display)
  const isFlex = style => ['flex', 'inline-flex'].includes(style.display)
  ui.supportsPhysicalGaps = style => isFlex(style) && style.writingMode === 'horizontal-tb'
  ui.supported = (property, node, style = getComputedStyle(node)) => {
    if (property === 'padding' || property.startsWith('padding-')) return ui.canApplyPadding(style)
    if (['gap', 'justify-content', 'align-items'].includes(property)) return layouts.has(style.display)
    if (property === 'flex-direction') return isFlex(style)
    if (['row-gap', 'column-gap', 'flex-wrap', 'align-content'].includes(property)) return ui.supportsPhysicalGaps(style)
    if (property === 'justify-items') return style.display.includes('grid')
    if (['border-width', 'border-color'].includes(property)) return style.borderTopStyle !== 'none'
    return true
  }
  const weightNames = ['Thin', 'Extra Light', 'Light', 'Regular', 'Medium', 'Semi Bold', 'Bold', 'Extra Bold', 'Black']
  ui.weightName = value => weightNames[ui.choices.weights.indexOf(value)] || value
  ui.choices = {
    distribution: ['normal', 'start', 'center', 'end', 'space-between', 'space-around', 'space-evenly', 'stretch'],
    alignment: ['normal', 'start', 'center', 'end', 'stretch', 'baseline'],
    text: ['start', 'center', 'end', 'left', 'right', 'justify'],
    weights: ['100', '200', '300', '400', '500', '600', '700', '800', '900'],
    sizes: [10, 11, 12, 13, 14, 15, 16, 20, 24, 32, 36, 40, 48, 64, 96, 128],
  }
})()
