import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

export async function checkPreviewOff(endpoint, expectedDevice = '8px', expectedIdentity = '8px') {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    await page.goto(endpoint)
    assert.equal(await page.locator('#localhost-inspector').count(), 0)
    for (const [name, selector, expected] of [
      ['Device rules', '.device-rule', expectedDevice],
      ['Identity rules', '.identity-rule', expectedIdentity],
    ]) {
      await page.getByRole('button', { name }).click()
      const actual = await page.locator(selector).evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node)
        return [style.rowGap, style.columnGap, style.alignItems, node.getAttribute('style')]
      }))
      const expectedRow = [expected, expected, 'center', null]
      assert.deepEqual(actual, [expectedRow, expectedRow], name)
    }
  } finally {
    await browser.close()
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , port, expectedDevice, expectedIdentity] = process.argv
  await checkPreviewOff('http://127.0.0.1:' + port, expectedDevice, expectedIdentity)
  console.log('Preview-off source check passed across both uses of both templates.')
}
