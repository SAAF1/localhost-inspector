import assert from 'node:assert/strict'
import { until } from '../studio-foundation/host.mjs'

export async function closedPanel(context, page) {
  const cdp = await context.newCDPSession(page)
  const host = '#localhost-inspector-dock #localhost-inspector'
  await cdp.send('DOM.enable')

  async function inspect(selector, scroll) {
    const { root } = await cdp.send('DOM.getDocument', { depth: 1, pierce: true })
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: host })
    if (!nodeId) return null
    const { node } = await cdp.send('DOM.describeNode', { nodeId, depth: 1, pierce: true })
    const shadow = node.shadowRoots?.find(item => item.shadowRootType === 'closed')
    if (!shadow) return null
    const result = shadow.nodeId ? { nodeIds: [shadow.nodeId] } : await cdp.send('DOM.pushNodesByBackendIdsToFrontend', {
      backendNodeIds: [shadow.backendNodeId],
    })
    const control = await cdp.send('DOM.querySelector', { nodeId: result.nodeIds[0], selector })
    if (!control.nodeId) return null
    const { object } = await cdp.send('DOM.resolveNode', { nodeId: control.nodeId })
    try {
      const observed = await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId,
        functionDeclaration: String(function (shouldScroll) {
          if (shouldScroll && this.getClientRects().length) this.scrollIntoView({ block: 'nearest' })
          const { x, y, width, height } = this.getBoundingClientRect()
          return {
            text: this.textContent.trim(), value: this.value, disabled: Boolean(this.disabled || this.readOnly),
            selected: this.getAttribute('aria-selected'), pressed: this.getAttribute('aria-pressed'),
            point: width && height ? [x + width / 2, y + height / 2] : null,
          }
        }), arguments: [{ value: scroll }], returnByValue: true })
      assert.ok(!observed.exceptionDetails, 'Unable to read actual closed Inspector UI')
      return observed.result.value
    } finally { await cdp.send('Runtime.releaseObject', { objectId: object.objectId }).catch(() => {}) }
  }

  async function click(selector) {
    const control = await until(async () => {
      const value = await inspect(selector, true)
      return value?.point && !value.disabled && value
    }, 'Visible enabled Inspector control was unavailable: ' + selector)
    await page.mouse.click(...control.point)
  }

  return {
    read: selector => inspect(selector, false), click,
    async set(selector, value) {
      await click(selector)
      await page.keyboard.press('Control+a')
      await page.keyboard.insertText(String(value))
      await page.keyboard.press('Enter')
    },
  }
}
