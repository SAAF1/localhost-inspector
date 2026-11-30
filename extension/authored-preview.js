(() => {
  const ui = window.LocalhostInspector
  const ownerKey = ({ authoredOwner: { sourceRoot, file, site }, property }) =>
    JSON.stringify([sourceRoot, file, site, property])
  const sameMembers = (left, right) => left.length === right.length && left.every(node => right.includes(node))
  const sameOwner = (left, right) => Object.keys(left).every(key => left[key] === right[key]) &&
    Object.keys(left).length === Object.keys(right).length
  const resolve = edit => ui.onlookPreview?.resolve(edit.authoredOwner, edit.property, document) ?? { status: 'unmounted' }
  const renderedValue = (node, property) => getComputedStyle(node).getPropertyValue(property)

  async function waitForEffect(members, property, value, isCurrent) {
    const deadline = performance.now() + 650
    while (isCurrent()) {
      if (members.every(node => node.isConnected && renderedValue(node, property) === value)) return true
      if (performance.now() >= deadline) break
      await new Promise(resolve => setTimeout(resolve, 16))
    }
    return false
  }

  ui.sameAuthoredScope = (left, right) => left?.status === 'supported' && right?.status === 'supported' &&
    sameOwner(left.owner, right.owner) && sameMembers(left.members, right.members)

  ui.createAuthoredPreview = () => {
    let applied = []
    let mounted = new Map()
    let generation = 0
    let recheckBaseline = true
    const project = edits => ui.onlookPreview?.project(document, edits) ?? []

    function clear() {
      generation++
      project([])
      applied = []
      mounted = new Map()
      recheckBaseline = true
    }

    function needsRestore(edits) {
      if (!edits.length) return false
      if (recheckBaseline) return true
      return edits.some(edit => {
        if (edit.previewHidden) return false
        const previous = mounted.get(edit.id)
        const live = resolve(edit)
        return !previous || (previous.status === 'conflict' ? live.status !== previous.scopeStatus :
          previous.status !== live.status || (live.status === 'supported' &&
            (!sameMembers(previous.members, live.members) || !sameOwner(previous.owner, live.owner))))
      })
    }

    async function restore(edits, isCurrent) {
      const epoch = ++generation
      const current = () => epoch === generation && isCurrent()
      const firstByOwner = new Map()
      const finalByOwner = new Map()
      const candidates = []
      const states = new Map()
      const checkBaseline = recheckBaseline
      if (checkBaseline && applied.length) project([])
      for (const edit of edits) {
        const key = ownerKey(edit)
        if (!firstByOwner.has(key)) firstByOwner.set(key, edit)
        if (edit.previewHidden) continue
        const scope = resolve(edit)
        if (scope.status === 'unmounted') states.set(edit.id, scope)
        else if (scope.status !== 'supported' || mounted.get(edit.id)?.status === 'conflict' && !checkBaseline) {
          states.set(edit.id, { status: 'conflict', scopeStatus: scope.status })
        } else {
          candidates.push({ edit, key, scope })
          finalByOwner.set(key, { edit, scope })
        }
      }
      const invalid = new Set()
      if (checkBaseline) {
        await Promise.all(Array.from(finalByOwner, async ([key, { edit, scope }]) => {
          if (!await waitForEffect(scope.members, edit.property, firstByOwner.get(key).before, current)) invalid.add(key)
        }))
      }
      if (!current()) return
      const eligible = candidates.filter(({ key }) => !invalid.has(key))
      const projected = project(eligible.map(({ edit }) => edit))
      await Promise.all(Array.from(finalByOwner, async ([key, { edit, scope }]) => {
        if (invalid.has(key)) return
        if (!await waitForEffect(scope.members, edit.property, edit.observed, current)) invalid.add(key)
      }))
      if (!current()) return
      for (const [index, { edit, key, scope }] of eligible.entries()) {
        if (!ui.sameAuthoredScope(scope, projected[index]) || !ui.sameAuthoredScope(scope, resolve(edit))) invalid.add(key)
      }
      for (const { edit, key, scope } of candidates) {
        states.set(edit.id, invalid.has(key) ? { status: 'conflict', scopeStatus: scope.status } : scope)
      }
      applied = eligible.filter(({ key }) => !invalid.has(key)).map(({ edit }) => edit)
      if (invalid.size) project(applied)
      mounted = states
      recheckBaseline = false
    }

    async function commit(edit, scope, isCurrent, persist) {
      const epoch = ++generation
      const current = () => epoch === generation && isCurrent()
      if (!current() || !scope.members.every(node => renderedValue(node, edit.property) === edit.before)) {
        throw Error('The shared elements no longer have one corner radius. Select the element again.')
      }
      const next = [...applied, edit]
      const rollback = async () => {
        if (epoch !== generation) return
        project(applied)
        await waitForEffect(scope.members, edit.property, edit.before, current)
      }
      try {
        const projected = project(next).at(-1)
        if (!ui.sameAuthoredScope(scope, projected) ||
            !await waitForEffect(scope.members, edit.property, edit.requested, current)) {
          throw Error('The app could not show that radius on the selected shared elements.')
        }
        if (!current()) throw Error('Selection changed. Select the shared element again.')
        const result = await persist()
        if (!current()) {
          await rollback()
          return null
        }
        applied = next
        mounted.set(edit.id, scope)
        recheckBaseline = false
        return result
      } catch (error) {
        await rollback()
        throw error
      }
    }

    return {
      clear, commit, restore, needsRestore,
      invalidateSource() { recheckBaseline = true },
      scope: resolve,
      renderedScope(edit) {
        const scope = resolve(edit)
        if (!ui.sameAuthoredScope(mounted.get(edit.id), scope)) return null
        const key = ownerKey(edit)
        const current = applied.findLast(record => ownerKey(record) === key)
        if (!current || !scope.members.every(node => renderedValue(node, edit.property) === current.observed)) return null
        return { count: scope.members.length, value: current.observed }
      },
      blocked(owner, property, edits) {
        const key = ownerKey({ authoredOwner: owner, property })
        return edits.some(edit => ownerKey(edit) === key && mounted.get(edit.id)?.status === 'conflict')
      },
      revalidationEdits(owner, property, edits) {
        const key = ownerKey({ authoredOwner: owner, property })
        if (applied.some(edit => ownerKey(edit) === key)) return []
        const matching = edits.filter(edit => ownerKey(edit) === key)
        return matching.some(edit => mounted.get(edit.id)?.status === 'conflict') ? matching : []
      },
      projected: id => mounted.get(id)?.status === 'supported',
      get hasConflict() { return Array.from(mounted.values()).some(scope => scope.status === 'conflict') },
      get hasUnmounted() { return Array.from(mounted.values()).some(scope => scope.status === 'unmounted') },
      get hasProjection() { return applied.length > 0 },
    }
  }
})()
