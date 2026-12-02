(() => {
  const ui = window.LocalhostInspector
  const AUTO_SAVE_THRESHOLD = 5
  const propNames = {
    'border-radius': 'Corner radius', 'background-color': 'Fill', color: 'Text color',
    'font-size': 'Text size', 'font-weight': 'Font weight', 'font-family': 'Font',
    'line-height': 'Line height', 'letter-spacing': 'Letter spacing', 'flex-direction': 'Flow',
    'text-align': 'Text align', 'border-width': 'Stroke', 'border-color': 'Stroke color',
    'horizontal-padding': 'Horizontal padding', 'vertical-padding': 'Vertical padding',
  }
  const humanize = v => propNames[v] ?? String(v || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase())
  const shortTime = iso => { try { return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) } catch { return '' } }
  const dayLabel = iso => {
    try {
      const d = new Date(iso), now = new Date()
      const start = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
      const diff = Math.round((start(now) - start(d)) / 86400000)
      return diff === 0 ? 'Today' : diff === 1 ? 'Yesterday' : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
    } catch { return '' }
  }
  const shortFile = files => {
    const first = Array.isArray(files) && files[0] ? files[0].split('/').pop() : ''
    return files?.length > 1 ? `${first} +${files.length - 1}` : first
  }
  const summaryTitle = snap => {
    const first = Array.isArray(snap.changes) ? snap.changes[0] : null
    return first?.element ? humanize(first.element) : (snap.label || 'Source edit')
  }
  const summaryProps = (changes, expanded) => {
    if (!Array.isArray(changes) || !changes.length) return ''
    if (expanded && changes.length > 1) return `${changes.length} properties`
    if (changes.length === 1) return humanize(changes[0].property)
    if (changes.length === 2) return `${humanize(changes[0].property)}, ${humanize(changes[1].property).toLowerCase()}`
    return `${humanize(changes[0].property)} +${changes.length - 1} more`
  }

  ui.createSourceApply = ({ host, get, send, onApplied, locate }) => {
    const scrollEl = get('edits-scroll')
    const pendingSection = get('pending-section')
    const pendingList = get('pending-list')
    const jumpFab = get('jump-to-pending')
    if (!scrollEl || !pendingSection || !pendingList) return { sync: () => {}, checkStatus: async () => {} }

    const historyWrap = ui.element('section', 'li-source-history')
    historyWrap.id = 'source-history'
    historyWrap.hidden = true
    historyWrap.setAttribute('aria-label', 'Applied source history')

    const historyHeader = ui.element('div', 'li-edits-section-header')
    const historyHeading = ui.element('div', 'li-edits-section-title')
    const historyCount = ui.element('span', 'li-edits-section-count', '0')
    historyCount.id = 'source-history-count'
    historyHeading.append(ui.element('span', 'li-edits-section-label', 'History'), historyCount)
    const undoLastBtn = ui.element('button', 'li-edits-section-action', 'Undo last')
    undoLastBtn.id = 'undo-last-source'
    undoLastBtn.type = 'button'
    historyHeader.append(historyHeading, undoLastBtn)

    const historyList = ui.element('div', 'li-source-history-list')
    historyList.id = 'source-history-list'
    historyWrap.append(historyHeader, historyList)
    scrollEl.insertBefore(historyWrap, pendingSection)

    const bar = ui.element('div', 'li-source-apply-bar')
    bar.id = 'source-apply-bar'
    const autoMeta = ui.element('div', 'li-autosave-meta')
    const stepsWrap = ui.element('span', 'li-autosave-steps')
    stepsWrap.setAttribute('aria-hidden', 'true')
    const stepDots = Array.from({ length: AUTO_SAVE_THRESHOLD }, () => {
      const dot = ui.element('span', 'li-autosave-step')
      stepsWrap.append(dot)
      return dot
    })
    const autoLabel = ui.element('span', 'li-autosave-label')
    autoMeta.append(stepsWrap, autoLabel)

    const applyBtn = ui.element('button', 'li-source-apply-btn', 'Save now')
    applyBtn.id = 'apply-source'
    applyBtn.type = 'button'
    const note = ui.element('output', 'li-source-apply-status')
    note.id = 'source-apply-status'
    note.hidden = true
    note.setAttribute('aria-live', 'polite')
    bar.append(autoMeta, applyBtn, note)
    pendingList.after(bar)

    const emitApplying = active => host?.dispatchEvent(new CustomEvent('inspector-source-applying', { bubbles: true, detail: { active } }))
    const report = (message, error = false) => {
      note.textContent = message
      note.hidden = !message
      note.toggleAttribute('data-error', error)
    }

    let pendingCount = 0, snapshots = [], supported = false, applying = false
    let pollTimer = null, watchedTargets = [], expandedId = null, userInHistory = false, autoSaveBlockedAt = null

    function syncJumpFab() {
      if (!jumpFab) return
      if (historyWrap.hidden || !scrollEl.clientHeight) { jumpFab.hidden = true; return }
      jumpFab.hidden = pendingSection.offsetTop < scrollEl.scrollTop + scrollEl.clientHeight - 12
    }

    function syncPendingMinHeight() {
      pendingSection.style.minHeight = !historyWrap.hidden && scrollEl.clientHeight ? `${scrollEl.clientHeight}px` : ''
    }

    function restAtPending(smooth = false) {
      if (historyWrap.hidden) {
        pendingSection.style.minHeight = ''
        if (jumpFab) jumpFab.hidden = true
        return
      }
      syncPendingMinHeight()
      const target = pendingSection.offsetTop
      if (smooth && typeof scrollEl.scrollTo === 'function') scrollEl.scrollTo({ top: target, behavior: 'smooth' })
      else scrollEl.scrollTop = target
      userInHistory = false
      syncJumpFab()
    }

    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => {
        syncPendingMinHeight()
        if (!userInHistory && !historyWrap.hidden) scrollEl.scrollTop = pendingSection.offsetTop
        syncJumpFab()
      }).observe(scrollEl)
    }

    scrollEl.addEventListener('scroll', () => {
      if (!historyWrap.hidden) userInHistory = scrollEl.scrollTop < pendingSection.offsetTop - 8
      syncJumpFab()
    }, { passive: true })
    if (jumpFab) jumpFab.onclick = () => restAtPending(true)
    host?.addEventListener('inspector-edits-opened', () => {
      userInHistory = false
      requestAnimationFrame(() => restAtPending(false))
    })

    async function undoSnapshot(snap, button) {
      if (applying || !snap) return
      if (button) button.disabled = true
      undoLastBtn.disabled = true
      emitApplying(true)
      try {
        const result = await send({ type: 'undoSourceSnapshot', snapshotId: snap.id })
        snapshots = Array.isArray(result?.snapshots) ? result.snapshots : snapshots.filter(item => item.id !== snap.id)
        if (expandedId === snap.id) expandedId = null
        report(`Reverted ${result?.label || 'source edit'}.`)
        host?.dispatchEvent(new CustomEvent('inspector-source-changed', { bubbles: true }))
      } catch (error) {
        emitApplying(false)
        report(error.message || 'Could not undo source edit.', true)
      } finally { sync(pendingCount) }
    }
    undoLastBtn.onclick = () => { const latest = snapshots[snapshots.length - 1]; if (latest) void undoSnapshot(latest, undoLastBtn) }

    function renderHistory() {
      const wasHidden = historyWrap.hidden
      historyWrap.hidden = !supported || !snapshots.length
      if (historyWrap.hidden) { if (jumpFab) jumpFab.hidden = true; return }
      historyCount.textContent = String(snapshots.length)
      undoLastBtn.disabled = applying
      historyList.replaceChildren()

      let lastDay = ''
      snapshots.forEach((snap, index) => {
        const day = dayLabel(snap.createdAt)
        if (day && day !== lastDay) { historyList.append(ui.element('div', 'li-edits-day', day)); lastDay = day }
        const isLatest = index === snapshots.length - 1
        const isExpanded = expandedId === snap.id
        const changes = Array.isArray(snap.changes) ? snap.changes : []
        const first = changes[0]

        const card = ui.element('div', 'li-source-history-card')
        card.toggleAttribute('data-expanded', isExpanded)
        const row = ui.element('div', 'li-source-history-row')
        const toggleBtn = ui.element('button', 'li-source-history-toggle-row')
        toggleBtn.type = 'button'
        toggleBtn.setAttribute('aria-expanded', String(isExpanded))
        const caret = ui.element('span', 'li-source-history-caret')
        caret.setAttribute('aria-hidden', 'true')
        caret.append(ui.icon(isExpanded ? 'chevronDown' : 'chevronRight'))
        const tile = ui.editTile ? ui.editTile(first?.property, first?.requested) : ui.element('span', 'li-edits-tile')
        const info = ui.element('span', 'li-source-history-info')
        info.append(ui.element('span', 'li-source-history-line', summaryTitle(snap)))
        const meta = [shortTime(snap.createdAt), summaryProps(changes, isExpanded), shortFile(snap.files)].filter(Boolean)
        info.append(ui.element('span', 'li-source-history-meta', meta.join(' · ')))
        toggleBtn.append(caret, tile, info)
        toggleBtn.onclick = () => { expandedId = isExpanded ? null : snap.id; renderHistory(); syncJumpFab() }

        const undo = ui.action(`Undo ${summaryTitle(snap)}`, 'undoPreview')
        undo.classList.add('li-source-undo-icon')
        if (isLatest) undo.id = 'undo-source'
        undo.disabled = applying
        undo.onclick = () => void undoSnapshot(snap, undo)
        row.append(toggleBtn, undo)
        card.append(row)

        if (isExpanded && changes.length) {
          const detail = ui.element('div', 'li-source-history-detail')
          for (const change of changes) {
            const line = ui.element('div', 'li-source-change-line')
            line.append(
              ui.element('span', 'li-source-change-prop', humanize(change.property)),
              ui.element('span', 'li-source-change-val', `${change.before} → ${change.requested}`),
            )
            detail.append(line)
          }
          card.append(detail)
        }
        historyList.append(card)
      })
      if (wasHidden || !userInHistory) requestAnimationFrame(() => restAtPending(false))
      else requestAnimationFrame(syncJumpFab)
    }

    function sync(count = pendingCount) {
      if (count !== autoSaveBlockedAt) autoSaveBlockedAt = null
      pendingCount = count
      renderHistory()
      const showBar = supported && (pendingCount > 0 || applying || Boolean(note.textContent))
      bar.hidden = !showBar
      if (!showBar) return

      const filled = Math.min(pendingCount, AUTO_SAVE_THRESHOLD)
      stepDots.forEach((dot, idx) => dot.toggleAttribute('data-filled', idx < filled))
      stepsWrap.hidden = !pendingCount && !applying
      const remaining = Math.max(0, AUTO_SAVE_THRESHOLD - pendingCount)
      autoLabel.textContent = applying ? 'Saving…'
        : remaining > 0 ? `Saves in ${remaining} edit${remaining === 1 ? '' : 's'}` : 'Auto-saving…'
      autoMeta.hidden = !pendingCount && !applying
      applyBtn.hidden = !pendingCount && !applying
      applyBtn.disabled = applying || !pendingCount
      applyBtn.textContent = applying ? 'Saving…' : 'Save now'

      const comparing = get('clear')?.getAttribute('aria-pressed') === 'true'
      if (supported && !applying && !comparing && pendingCount >= AUTO_SAVE_THRESHOLD && autoSaveBlockedAt !== pendingCount) {
        void startApply()
      }
    }

    function stopPolling() { if (pollTimer !== null) { clearTimeout(pollTimer); pollTimer = null } }
    async function verifySettled() {
      if (!watchedTargets.length) return true
      await new Promise(resolve => setTimeout(resolve, 260))
      for (const { node, property, observed } of watchedTargets) {
        if (node?.isConnected && observed && getComputedStyle(node).getPropertyValue(property).trim() !== observed.trim()) return false
      }
      return true
    }

    async function finishJob(result) {
      applying = false
      stopPolling()
      if (Array.isArray(result.snapshots)) snapshots = result.snapshots
      await onApplied()
      if (result.status === 'error') {
        autoSaveBlockedAt = pendingCount
        emitApplying(false)
        report(result.error || 'Could not save changes to code.', true)
        sync(pendingCount)
        return
      }
      const verified = await verifySettled()
      watchedTargets = []
      const seconds = typeof result.durationMs === 'number' ? ` (${(result.durationMs / 1000).toFixed(1)}s)` : ''
      const skipped = Array.isArray(result.skipped) ? result.skipped.length : 0
      if (skipped && !result.appliedIds?.length) {
        autoSaveBlockedAt = pendingCount
        report(`Could not save ${skipped} edit${skipped === 1 ? '' : 's'}: ${result.skipped[0]?.reason || 'target could not be resolved'}`, true)
      } else if (skipped) {
        report(`Saved${seconds} · ${skipped} skipped`, true)
      } else {
        report(verified ? `Saved${seconds}` : 'Source updated — reload if the app did not hot-refresh.', !verified)
      }
      host?.dispatchEvent(new CustomEvent('inspector-source-changed', { bubbles: true }))
      sync(pendingCount)
    }

    function schedulePoll() {
      stopPolling()
      pollTimer = setTimeout(async () => {
        try {
          const result = await send({ type: 'applyStatus' })
          if (Array.isArray(result?.snapshots)) snapshots = result.snapshots
          if (result?.status === 'applying') schedulePoll()
          else await finishJob(result ?? { status: 'applied' })
        } catch (error) {
          applying = false
          autoSaveBlockedAt = pendingCount
          stopPolling()
          emitApplying(false)
          report(error.message || 'Lost connection while saving.', true)
          sync(pendingCount)
        }
      }, 800)
    }

    async function startApply() {
      if (applying || !pendingCount) return
      applying = true
      sync(pendingCount)
      emitApplying(true)
      report('Saving changes to code…')
      try {
        watchedTargets = typeof locate === 'function' ? locate() : []
        const result = await send({ type: 'applyToSource' })
        if (Array.isArray(result?.snapshots)) snapshots = result.snapshots
        if (result?.status === 'applying') {
          report(`Saving ${result.queuedCount} edit${result.queuedCount === 1 ? '' : 's'}…`)
          schedulePoll()
        } else { await finishJob(result ?? { status: 'applied' }) }
      } catch (error) {
        applying = false
        autoSaveBlockedAt = pendingCount
        emitApplying(false)
        report(error.message || 'Could not save changes to code.', true)
        sync(pendingCount)
      }
    }

    applyBtn.onclick = () => void startApply()
    async function checkStatus() {
      try {
        const result = await send({ type: 'applyStatus' })
        supported = result?.supported === true
        snapshots = Array.isArray(result?.snapshots) ? result.snapshots : []
        if (supported && result?.status === 'applying') {
          applying = true
          emitApplying(true)
          report('Saving changes in background…')
          schedulePoll()
        }
        sync(pendingCount)
      } catch { supported = false; sync(pendingCount) }
    }

    window.addEventListener('pagehide', stopPolling)
    sync(0)
    return { sync, checkStatus }
  }
})()
