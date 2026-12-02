export function flowRoute(address) {
  return (address.pathname.replace(/\/$/, '') || '/') + address.search +
    (/^#!?\//.test(address.hash) ? address.hash : '')
}

export function observePage(doc = document, mode = 'page', find) {
  const visible = node => Boolean(node.getClientRects().length &&
    doc.defaultView.getComputedStyle(node).visibility === 'visible' &&
    !node.closest('[hidden], [inert], [aria-hidden="true"]'))
  const label = node => {
    const references = node.getAttribute('aria-labelledby')?.trim().split(/\s+/) ?? []
    const named = references.map(id => doc.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ')
    return (named || node.getAttribute('aria-label') || node.innerText || node.title || '').trim().replace(/\s+/g, ' ').slice(0, 100)
  }
  const main = doc.querySelector('main, [role="main"]')
  const heading = () => (main?.querySelector('h1, h2') || doc.querySelector('h1'))?.innerText.trim() || doc.title
  if (mode === 'heading') return heading()
  const role = node => node.getAttribute('role') || 'button'
  if (find) {
    const scope = find.inMain ? main : doc
    const matches = [...(scope?.querySelectorAll('[role="tab"], button') ?? [])].filter(node =>
      visible(node) && !node.disabled && !node.closest('th') && node.getAttribute('aria-disabled') !== 'true' &&
      (!find.popup || node.hasAttribute('aria-haspopup') || node.hasAttribute('popovertarget')) &&
      role(node) === find.role && label(node) === find.label)
    return matches.length === 1 ? matches[0] : null
  }
  const surfaceSelectors = [
    'dialog[open]',
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[role="menu"]',
    '[role="listbox"]',
    '[role="tabpanel"]',
    '[data-state="open"][data-side]',
    '[data-state="open"][data-slot$="-popup"]',
    '[data-state="open"][data-slot$="-content"]',
    '[data-open][data-side]',
    '[data-open][data-slot$="-popup"]',
    '[data-open][data-slot$="-content"]',
  ]
  const surfaceNodes = new Set(doc.querySelectorAll(surfaceSelectors.join(', ')))
  try {
    for (const node of doc.querySelectorAll(':popover-open')) surfaceNodes.add(node)
  } catch { /* Older engines without :popover-open support. */ }
  const surfaces = []
  const seenSurface = new Set()
  const addSurface = (surfaceRole, surfaceLabel) => {
    const key = surfaceRole + '\0' + surfaceLabel
    if (seenSurface.has(key)) return
    seenSurface.add(key)
    surfaces.push({ role: surfaceRole, label: surfaceLabel })
  }
  for (const node of [...surfaceNodes].filter(visible)) {
    const surfaceRole = node.getAttribute('role') || (node.matches('dialog[open]') ? 'dialog' : 'popover')
    const surfaceLabel = (doc.getElementById(node.getAttribute('aria-labelledby'))?.textContent || label(node)).trim().slice(0, 120)
    addSurface(surfaceRole, surfaceLabel)
  }
  for (const trigger of doc.querySelectorAll('button[aria-expanded="true"][aria-controls]')) {
    const panel = doc.getElementById(trigger.getAttribute('aria-controls'))
    if (panel && visible(panel) && !surfaceNodes.has(panel)) {
      addSurface(panel.getAttribute('role') || 'disclosure', (label(trigger) || label(panel)).trim().slice(0, 120))
    }
  }
  for (const tab of doc.querySelectorAll('[role="tab"][aria-selected="true"]')) {
    const name = label(tab)
    if (name && visible(tab)) addSurface('selected-tab', name)
  }
  if (mode === 'surfaces') return { surfaces }
  const links = [...doc.querySelectorAll('a[href]')].filter(visible).map(node => ({ href: node.href, label: label(node) }))
  // Controlled forms and disclosures may use ordinary buttons as their launchers.
  const openForm = /^(create|add|invite|import|new|filter|settings|customize|configure)(?: |$)/i
  const isTrigger = node =>
    node.matches('[role="tab"], button[aria-haspopup], button[popovertarget], button[aria-controls][aria-expanded="false"]') ||
    (main && openForm.test(label(node)) && !node.closest('form'))
  const triggers = [...(main || doc).querySelectorAll('[role="tab"], button')]
    .filter(isTrigger)
    .filter(node => visible(node) && !node.closest('th') && !node.disabled && node.getAttribute('aria-disabled') !== 'true' &&
      node.getAttribute('aria-selected') !== 'true' && node.getAttribute('aria-expanded') !== 'true' &&
      node.getAttribute('type') !== 'submit')
    .map(node => ({
      role: role(node),
      label: label(node),
      inMain: Boolean(main),
      popup: node.hasAttribute('aria-haspopup') || node.hasAttribute('popovertarget'),
    }))
    .filter(item => item.label && !/delete|remove|send|submit|sign out|log out|publish|purchase|pay now/i.test(item.label))
  return { links, triggers, surfaces, heading: heading() }
}

export function observeSurfaces(doc) {
  return observePage(doc, 'surfaces').surfaces
}
