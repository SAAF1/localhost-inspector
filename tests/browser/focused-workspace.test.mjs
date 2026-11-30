import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { createHarness } from './harness.mjs'

test('focused Studio leaves the native top-right action available and keeps canvas navigation', async () => {
  const h = await createHarness({ canvas: true, dock: true, flowPages: { '/': { body: `
    <button id="native-save" style="position:fixed;inset:17px 16px auto auto;width:48px;height:36px">Save</button>
    <output id="native-saves">0</output>
    <script>document.querySelector('#native-save').addEventListener('click', event => {
      if (event.isTrusted) document.querySelector('#native-saves').value++
    })</script>`,
  } } })
  try {
    await h.page.setViewportSize({ width: 1480, height: 1024 })
    const button = h.app.getByRole('button', { name: 'Save', exact: true })
    const toggle = h.page.locator('#flow-toggle')
    const preview = h.page.locator('#app-preview')
    const inspect = h.page.locator('#localhost-inspector-dock')
    const toolbar = h.page.locator('#workspace-toolbar')
    const measure = async () => {
      const buttonBox = await button.boundingBox()
      const point = { x: buttonBox.x + buttonBox.width / 2, y: buttonBox.y + buttonBox.height / 2 }
      const outerHit = await h.page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button, iframe')?.id, point)
      const nativeHit = await button.evaluate(node => {
        const r = node.getBoundingClientRect()
        return node.ownerDocument.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.id
      })
      return { point, outerHit, nativeHit, app: await preview.boundingBox(), toolbar: await toolbar.boundingBox() }
    }
    const saveScreenshot = label => process.env.FOCUSED_WORKSPACE_EVIDENCE &&
      h.page.screenshot({ path: join(process.env.FOCUSED_WORKSPACE_EVIDENCE, label + '.png'), scale: 'css' })
    const focused = await measure()
    await saveScreenshot('focused')
    await h.page.mouse.click(focused.point.x, focused.point.y)
    assert.equal(focused.nativeHit, 'native-save')
    assert.equal(focused.outerHit, 'app-preview', JSON.stringify(focused))
    assert.equal(await h.app.locator('#native-saves').textContent(), '1')
    assert.ok(focused.app.y >= focused.toolbar.y + focused.toolbar.height)
    assert.equal(focused.app.width, 1480)
    assert.equal(focused.app.y + focused.app.height, 1024)

    await button.focus()
    await h.page.keyboard.press('Enter')
    assert.equal(await h.app.locator('#native-saves').textContent(), '2')

    await h.open()
    const docked = await measure()
    const dock = await inspect.boundingBox()
    await saveScreenshot('focused-dock')
    assert.equal(dock.y, 0)
    assert.equal(dock.height, 1024)
    assert.ok(dock.width > 0)
    assert.equal(docked.app.x + docked.app.width, dock.x)
    assert.equal(docked.outerHit, 'app-preview')
    await h.open()

    await toggle.focus()
    await h.page.keyboard.press('Enter')
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await h.app.evaluate(() => [innerWidth, innerHeight]), [1100, 1356])
    await saveScreenshot('overview')
    const map = h.page.locator('#map')
    const camera = await map.evaluate(node => node.style.transform)
    await h.page.mouse.move(3, 180)
    await h.page.mouse.wheel(58, 77)
    await h.page.waitForFunction(before => document.querySelector('#map').style.transform !== before, camera)
    await toggle.press('Enter')
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
    assert.equal((await measure()).outerHit, 'app-preview')
    assert.equal(await h.app.locator('#native-saves').textContent(), '2')

    await h.page.setViewportSize({ width: 420, height: 860 })
    await toolbar.evaluate(node => {
      for (const title of ['Open source proposal', 'Refresh proposal', 'Review shared edits', 'Compare alternatives']) {
        const action = document.createElement('button')
        action.className = 'source-action'
        action.type = 'button'
        action.textContent = title
        node.prepend(action)
      }
    })
    const wrapped = await measure()
    assert.ok(wrapped.toolbar.height > focused.toolbar.height)
    assert.ok(wrapped.app.y >= wrapped.toolbar.y + wrapped.toolbar.height)
    assert.equal(wrapped.outerHit, 'app-preview')
    assert.equal(wrapped.app.width, 420)
    await saveScreenshot('focused-narrow')
  } finally { await h.close() }
})
