(() => {
  const ui = window.LocalhostInspector
  const marker = 'data-li-cdp-selection'
  const properties = ['font-size', 'gap']
  const keyOf = ({ cssOwner, property }) => JSON.stringify([cssOwner.file, cssOwner.selector, property])
  const members = edit => [...document.querySelectorAll(edit.cssOwner.selector)]
  const eligibleValue = value => /^\d+(?:\.\d+)?px$/.test(value)
  const currentValue = (node, property) => getComputedStyle(node).getPropertyValue(property)

  async function requestOn(node, request) {
    if (!node?.isConnected || node.ownerDocument !== document || node.getRootNode() !== document)
      throw Error('The shared CSS target changed. Select it again.')
    const token = crypto.randomUUID()
    node.setAttribute(marker, token)
    try { return await window.phaseABridge({ ...request, marker: token, pageUrl: location.href }) }
    finally { if (node.getAttribute(marker) === token) node.removeAttribute(marker) }
  }

  ui.createCdpPreview = () => {
    const available = Boolean((window === window.top || window.localhostInspectorDock) && globalThis.chrome?.runtime?.id)
    const applied = new Map()
    const failed = new Set()

    async function inspect(node) {
      if (!available || !node?.classList.length) return {}
      const active = Object.fromEntries([...applied.values()].filter(edit => node.matches(edit.cssOwner.selector))
        .map(edit => [edit.property, { owner: edit.cssOwner, expected: edit.requested }]))
      return requestOn(node, { type: 'cdpCssInspect', active })
    }

    function latest(records) {
      const visible = new Map()
      if (available) for (const edit of records) {
        if (edit.cssOwner && !edit.previewHidden) visible.set(keyOf(edit), edit)
      }
      return visible
    }

    async function set(key, prior, next, current, { rollback = false, restoring = false, anchor } = {}) {
      const edit = next ?? prior
      const { cssOwner, property } = edit
      const node = anchor?.matches(cssOwner.selector) ? anchor : members(edit)[0]
      if (!node && restoring) return false
      if (!current() || !node) throw Error('Open the shared CSS owner before changing this saved preview.')
      const from = prior?.requested ?? cssOwner.baseline
      const to = next?.requested ?? cssOwner.baseline
      if (prior?.cssOwner.revision && next && prior.cssOwner.revision !== next.cssOwner.revision)
        throw Error('The shared CSS source changed. Review the saved edit before applying it.')
      await requestOn(node, { type: rollback ? 'cdpCssRollback' : 'cdpCssChange', property, owner: cssOwner, expected: from, requested: to })
      if (next) applied.set(key, next)
      else applied.delete(key)
      failed.delete(edit.id)
      return true
    }

    async function project(records, current, options = {}) {
      const desired = latest(records)
      const previous = new Map(applied)
      const changed = []
      try {
        for (const key of new Set([...applied.keys(), ...desired.keys()])) {
          const next = desired.get(key)
          const prior = applied.get(key)
          if (prior?.id === next?.id && options.restoring) continue
          if (prior?.id === next?.id && !options.check) continue
          try {
            if (await set(key, prior, next, current, options)) changed.push(key)
          } catch (error) {
            if (next) failed.add(next.id)
            if (!options.restoring) throw error
          }
        }
        return async () => {
          for (const key of changed.reverse()) await set(key, applied.get(key), previous.get(key), () => true, { rollback: true })
        }
      } catch (error) {
        for (const key of changed.reverse()) await set(key, applied.get(key), previous.get(key), () => true, { rollback: true })
        throw error
      }
    }

    async function transact(records, current, persist, { anchor, check = false } = {}) {
      const undo = await project(records, current, { anchor, check })
      try { return await persist() }
      catch (error) {
        try { await undo() }
        catch { throw Error('The shared preview could not be rolled back. Reload the app to check pending work.', { cause: error }) }
        throw error
      }
    }

    function observe(edit, hidden) {
      const nodes = members(edit)
      const node = nodes[0]
      const active = applied.get(keyOf(edit))
      if (hidden) return { state: 'hidden', node }
      if (!available || failed.has(edit.id)) return { state: 'stale', node }
      if (!node) return { state: 'unobservable' }
      if (active && nodes.every(member => currentValue(member, edit.property) === active.requested)) {
        return { state: active.id === edit.id ? 'applied' : 'superseded', node, visibleMembers: nodes.length }
      }
      return { state: 'failed', node }
    }

    function needsRestore(records) {
      return [...latest(records)].some(([key, edit]) => !applied.has(key) && !failed.has(edit.id) && members(edit).length)
    }

    function capturePeers(node, edit) {
      const { cssOwner, property } = edit
      const peers = [...(node.parentElement?.children ?? [])].filter(peer => !peer.matches(cssOwner.selector))
        .map(peer => [peer, currentValue(peer, property)])
      return () => peers.every(([peer, before]) => peer.isConnected && currentValue(peer, property) === before)
    }

    return { available, properties, eligibleValue, inspect, project, transact, observe, needsRestore, capturePeers }
  }
})()
