(() => {
  const ui = window.LocalhostInspector
  function confirmDialog(root, { id, heading, description, label, destructive = false }) {
    const dialog = ui.element('dialog', 'li-revert-dialog')
    const title = ui.element('h2', '', heading)
    title.id = id + '-title'
    const detail = ui.element('p', '', description)
    detail.id = id + '-description'
    dialog.setAttribute('aria-labelledby', title.id)
    dialog.setAttribute('aria-describedby', detail.id)
    const form = ui.element('form', 'li-dialog-actions')
    form.method = 'dialog'
    const cancel = ui.element('button', 'li-dialog-button', 'Cancel')
    cancel.type = 'submit'
    cancel.value = 'cancel'
    cancel.autofocus = true
    const accept = ui.element('button', 'li-dialog-button' + (destructive ? ' li-dialog-revert' : ''), label)
    accept.type = 'submit'
    accept.value = id
    form.append(cancel, accept)
    dialog.append(title, detail, form)
    root.append(dialog)

    function confirm(details = description) {
      if (dialog.open) return Promise.resolve(false)
      ui.dismissTooltip()
      detail.textContent = details
      dialog.returnValue = ''
      dialog.showModal()
      return new Promise(resolve => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === id), { once: true })
      })
    }
    function dismiss() {
      if (dialog.open) dialog.close('cancel')
    }
    return { confirm, dismiss }
  }
  ui.createRevertDialog = root => confirmDialog(root, {
    id: 'revert', heading: 'Revert all previews?', label: 'Revert all', destructive: true,
    description: 'This removes all pending edits and previews across every page in this app.',
  })
  ui.createReconnectDialog = root => confirmDialog(root, {
    id: 'reconnect', heading: 'Reconnect this saved edit?', label: 'Reconnect',
    description: 'The original edit will apply to the selected element. Check that it belongs to the same app record.',
  })
})()
