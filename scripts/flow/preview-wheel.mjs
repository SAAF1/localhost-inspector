// Wheel events end at the embedded document. Forward canvas gestures in screen
// pixels; Command-scroll remains available to scroll inside the app.
export function forwardPreviewWheel(frameWindow, receiver, origin, stamp = () => undefined) {
  frameWindow.addEventListener('wheel', event => {
    if (event.metaKey && !event.ctrlKey) return
    event.preventDefault()
    event.stopImmediatePropagation()
    receiver.postMessage({
      type: 'canvas-preview-wheel', deltaX: event.deltaX, deltaY: event.deltaY,
      clientX: event.clientX, clientY: event.clientY, ctrlKey: event.ctrlKey, metaKey: event.metaKey, ...stamp(),
    }, origin)
  }, { capture: true, passive: false })
}

// A direct app preview opts in only when its local canvas identifies itself.
if (window.parent !== window) {
  let generation, initialize, parentOrigin
  function connect(event) {
    if (event.source !== window.parent || event.data?.type !== 'connect-canvas-wheel' ||
        typeof event.data.generation !== 'string') return
    if (!/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(event.origin)) return
    if (parentOrigin && event.origin !== parentOrigin) return
    parentOrigin = event.origin
    const next = event.data.generation
    generation = next
    initialize ??= connectDocument(event.data.prepareEditor)
    void initialize.then(editor => {
      if (generation !== next) return
      send({ type: 'variant-inspection-ready' })
      if (editor.restored) send({ type: 'variant-edits-restored' })
    })
  }
  function send(message) {
    if (generation) window.parent.postMessage({ ...message, generation }, parentOrigin)
  }
  async function connectDocument(prepareEditor) {
    // Compile the editor while the pictured app first renders. Execution still
    // belongs to mountVariantEditor after its dock and bridge are in place.
    if (prepareEditor) {
      const link = document.createElement('link')
      link.rel = 'modulepreload'
      link.href = new URL('./variant-runtime.mjs', import.meta.url).href
      document.head.append(link)
    }
    forwardPreviewWheel(window, window.parent, parentOrigin, () => ({ generation }))
    const sheet = new CSSStyleSheet()
    sheet.replaceSync('html, body { background-color: transparent !important; }')
    const background = [document.body, document.documentElement].map(node => getComputedStyle(node).backgroundColor)
      .find(color => color !== 'rgba(0, 0, 0, 0)')
    send({ type: 'canvas-frame-default', color: background ?? 'white' })
    window.addEventListener('message', message => {
      if (message.source !== window.parent || message.origin !== parentOrigin ||
          message.data?.generation !== generation || message.data.type !== 'canvas-frame-backdrop') return
      const sheets = document.adoptedStyleSheets
      if (message.data.active === true && !sheets.includes(sheet)) sheets.push(sheet)
      if (message.data.active === false && sheets.includes(sheet)) sheets.splice(sheets.indexOf(sheet), 1)
    })
    const { connectVariantSelection } = await import('./variant-inspection.mjs')
    return connectVariantSelection(window.parent, parentOrigin, () => generation, send)
  }
  window.addEventListener('message', connect)
  if (document.referrer) {
    const parent = new URL(document.referrer)
    if (['127.0.0.1', 'localhost', '[::1]'].includes(parent.hostname)) {
      window.parent.postMessage('variant-bridge-listening', parent.origin)
    }
  }
}
