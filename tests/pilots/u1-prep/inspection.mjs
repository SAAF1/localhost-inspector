// Read the real extension panel and the attached app. All edits use the visible UI.
export async function observeScope(page, worker, title) {
  const panel = await worker.evaluate(async origin => {
    const [tab] = await chrome.tabs.query({ url: origin + '/__inspector-flow/*' })
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const host = document.querySelector('#localhost-inspector')
        const root = host && chrome.dom.openOrClosedShadowRoot(host)
        const selector = root?.querySelector('#authored-edit-scope')
        const owner = root?.querySelector('#prepared-scope')
        const status = root?.querySelector('#status')
        return {
          scope: selector ? { visible: Boolean(selector.getClientRects().length), value: selector.value,
            options: [...selector.options].map(item => item.value) } : null,
          owner: owner?.textContent ?? '',
          status: { text: status?.textContent ?? '', error: /error/i.test(status?.className ?? '') },
        }
      },
    })
    return result
  }, new URL(page.url()).origin)
  const rendered = await title.evaluate(node => ({
    tag: node.localName, className: node.className, url: location.href,
    preparedAttributes: node.getAttributeNames().filter(name => name.startsWith('data-li-')),
    donorRules: document.adoptedStyleSheets.flatMap(sheet => Array.from(sheet.cssRules, rule => rule.cssText))
      .filter(css => /--li-render-/.test(css) && css.includes('!important')),
  }))
  return { ...panel, ...rendered, eligible: /font-size\s*·\s*\.|Shared source controls\s*·\s*[^·]*font[- ]size/i.test(panel.owner) }
}

export function readStyle(locator) {
  return locator.evaluate(node => [getComputedStyle(node).fontSize, node.style.fontSize])
}

export async function selectScope(page, panel, receipt, value) {
  if (!receipt.scope?.visible || receipt.scope.value === value) return
  if (!receipt.scope.options.includes(value)) throw Error('The desired edit scope is unavailable')
  await panel('#authored-edit-scope')
  await page.keyboard.press(value === receipt.scope.options[0] ? 'Home' : 'End')
  await page.keyboard.press('Enter')
}

export async function submitSize(page, panel, size) {
  await panel('#control-font-size')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a')
  await page.keyboard.insertText(size)
  await page.keyboard.press('Enter')
}
