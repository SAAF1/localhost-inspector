import { authoredOwnerKey } from './journal-lineage.mjs'
import { targetFingerprint, validValue } from './journal-values.mjs'

function operations(edits) {
  const groups = new Map()
  for (const edit of edits) {
    const id = edit.group ?? edit.id
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(edit)
  }
  return groups
}

export function pendingEdits(edits) {
  return Array.from(operations(edits), ([id, group]) => {
    const { route, target, property, before, requested, pendingTextStyle, textStyleToken, spacingToken, colorToken, frameState, template } = group[0]
    const pair = properties => properties.every(name => group.some(edit => edit.property === name))
    const label = pendingTextStyle?.name ?? textStyleToken?.name ?? spacingToken?.name ?? colorToken?.name
    return {
      id, route, frameState, ...(template ? { template } : {}), ...(group[0].previewHidden ? { previewHidden: true } : {}),
      sessionOnly: group.some(edit => edit.restore !== 'unique'), target: { id: target.id, tag: target.tag, slot: target.slot },
      property: pendingTextStyle || textStyleToken ? 'text-style' :
        pair(['padding-top', 'padding-bottom']) ? 'vertical-padding' :
        pair(['padding-left', 'padding-right']) ? 'horizontal-padding' : property,
      before, requested: label ?? requested,
    }
  })
}

export function setPreviewVisibility(edits, id, hidden) {
  if (typeof hidden !== 'boolean') throw Error('Expected preview visibility')
  const members = operations(edits).get(id)
  if (!members) throw Error('Edit was not found')
  if (members.every(edit => Boolean(edit.previewHidden) === hidden)) return edits
  return edits.map(edit => {
    if ((edit.group ?? edit.id) !== id) return edit
    const updated = { ...edit }
    if (hidden) updated.previewHidden = true
    else delete updated.previewHidden
    return updated
  })
}

function sameOccurrence(a, b) {
  if (a.authoredOwner || b.authoredOwner) return Boolean(a.authoredOwner && b.authoredOwner &&
    authoredOwnerKey(a.authoredOwner) === authoredOwnerKey(b.authoredOwner) && a.route === b.route &&
    a.frameState === b.frameState && a.intent === b.intent)
  const left = a.target
  const right = b.target
  if (a.template && b.template) {
    if (a.templateSourceFingerprint && b.templateSourceFingerprint &&
        a.templateSourceFingerprint.startsWith('v2:') === b.templateSourceFingerprint.startsWith('v2:') &&
        a.templateSourceFingerprint !== b.templateSourceFingerprint) return false
    return a.template === b.template && left.tag === right.tag && left.slot === right.slot
  }
  if (a.route !== b.route || left.tag !== right.tag) return false
  if (a.frameState && b.frameState && a.frameState !== b.frameState) return false
  if (left.slot !== right.slot) return false
  if (left.key || right.key) return Boolean(left.key && left.key === right.key)
  if (left.anchor && right.anchor) {
    if (left.textFingerprint && right.textFingerprint && left.textFingerprint !== right.textFingerprint) return false
    return ['kind', 'value', 'path'].every(key => left.anchor[key] === right.anchor[key])
  }
  return left.id === right.id
}

function literal(edit) {
  return !edit.group && !edit.colorToken && !edit.spacingToken && !edit.pendingColor &&
    !edit.textStyleToken && !edit.pendingTextStyle && !edit.pendingTextStyleName && edit.property !== 'button-size' &&
    !edit.requested.startsWith('var(')
}

function overlappingProperty(left, right) {
  if (left === right) return true
  const groups = [
    ['gap', 'row-gap', 'column-gap'],
    ['padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left'],
    ['border-color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'],
  ]
  return groups.some(([shorthand, ...longhands]) => left === shorthand && longhands.includes(right) ||
    right === shorthand && longhands.includes(left))
}

export function rebindOccurrence(edits, { id, route, frameState, property, before, target }) {
  const matches = edits.filter(edit => edit.id === id)
  const [edit] = matches
  if (matches.length !== 1 || edit.undone || edit.restore !== 'unique' || edit.authoredOwner || edit.template ||
    edit.templateSourceFingerprint || !literal(edit) || !validValue(edit.property, edit.requested) ||
    edits.some(entry => entry.group === id) || route !== edit.route || frameState !== edit.frameState ||
    property !== edit.property || before !== edit.before) {
    throw Error('The saved edit’s route, app state, property or baseline no longer matches this occurrence.')
  }
  const saved = edit.target
  const fingerprints = ['textFingerprint', 'regionFingerprint', 'classFingerprint']
  if (!target || typeof saved?.id !== 'string' || !saved.id || saved.id.length > 120 ||
    typeof saved.tag !== 'string' || !/^[a-z][a-z0-9-]*$/.test(saved.tag) ||
    [saved, target].some(evidence => evidence.key != null || evidence.anchor != null || evidence.mount != null) ||
    ['id', 'tag', 'slot'].some(field => target[field] !== saved[field]) ||
    fingerprints.some(field => !targetFingerprint(saved[field]) || target[field] !== saved[field]) ||
    !targetFingerprint(saved.contextFingerprint) || !targetFingerprint(target.contextFingerprint) ||
    target.contextFingerprint === saved.contextFingerprint) {
    throw Error('Select the exact saved element. Only its surrounding layout may change.')
  }
  const ambiguous = edits.some(entry => {
    if (entry === edit || entry.undone || (entry.route !== route && !entry.template && !entry.authoredOwner) ||
      (entry.frameState && frameState && entry.frameState !== frameState) || !overlappingProperty(property, entry.property)) return false
    const other = entry.target
    return other?.id ? other.id === saved.id : !other || other.tag === saved.tag && other.slot === saved.slot
  })
  if (ambiguous) throw Error('Another pending edit may affect this occurrence and property. Resolve it before rebinding.')
  return edits.map(entry => entry === edit ? { ...edit, target: { ...saved, contextFingerprint: target.contextFingerprint } } : entry)
}

export function removePendingEdit(edits, id) {
  const group = operations(edits).get(id)
  if (!group) throw Error('Edit was not found')
  const removed = new Set(group.map(edit => edit.id))
  const rebase = new Map()
  for (const edit of group) {
    const later = edits.slice(edits.indexOf(edit) + 1).filter(entry => !removed.has(entry.id))
    const style = edit.pendingTextStyle?.name
    if (style && edits.some(entry => !removed.has(entry.id) && entry.pendingTextStyleName === style)) {
      throw Error('Remove edits using this text style first.')
    }
    const color = edit.pendingColor?.name
    if (color && edits.some(entry => !removed.has(entry.id) && entry.colorToken?.name === color)) {
      throw Error('Remove edits using this color first.')
    }
    const possible = later.filter(entry => sameOccurrence(edit, entry) && entry.property === edit.property)
    const guarded = next => edit.target.id || (edit.target.anchor && next.target.anchor)
    const sameVerifiedTarget = next => edit.authoredOwner || next.authoredOwner ? sameOccurrence(edit, next)
      : edit.template || next.template
      ? Boolean(edit.template && edit.template === next.template && edit.templateSourceFingerprint === next.templateSourceFingerprint)
      : edit.frameState === next.frameState && Boolean(edit.target.key ||
      (guarded(next) && edit.target.regionFingerprint &&
        ['regionFingerprint', 'classFingerprint', 'textFingerprint', 'contextFingerprint'].every(key => edit.target[key] === next.target[key])))
    // A matching tag is weak evidence. A later baseline can only depend on an
    // unverified earlier edit if that edit actually changed the value saved.
    const next = possible.find(entry => sameVerifiedTarget(entry) ||
      (edit.before !== edit.observed && entry.before === edit.observed))
    if (!next) continue
    if (!sameVerifiedTarget(next)) {
      throw Error('Inspector can’t tell whether a newer edit uses this value. Remove the newer edit first.')
    }
    if (next.before !== edit.observed || !literal(edit) || !literal(next) || edit.restore !== 'unique' || next.restore !== 'unique') {
      throw Error('A newer edit on this element may use this value. Remove the newer edit first.')
    }
    // A hidden intermediate preview lets two later edits use this same baseline.
    // Rebasing just the first one would strand the other after a reload.
    const branch = possible.slice(possible.indexOf(next))
    if (branch.some((entry, index) => index > 0 && entry.before === edit.observed &&
        entry.before !== branch[index - 1].observed)) {
      throw Error('Multiple newer edits may use this value. Remove the newer edits first.')
    }
    rebase.set(next.id, edit.before)
  }
  return {
    edits: edits.filter(edit => !removed.has(edit.id))
      .map(edit => rebase.has(edit.id) ? { ...edit, before: rebase.get(edit.id) } : edit),
    removed: group,
    rebased: Array.from(rebase, ([id, before]) => ({ id, before })),
  }
}
