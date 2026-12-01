import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness } from './harness.mjs'

test('review variants by section with adjustable columns and a preserved canvas position', async () => {
  const variants = Array.from({ length: 24 }, (_, index) => ({
    id: 'draft-' + index, label: 'Draft ' + index, route: '/', anchor: 'first',
    section: index < 4 ? 'Reports' : 'Inbox drafts',
  }))
  const h = await createHarness({ canvas: true, dock: true, flowVariants: variants,
    flowActivity: variants.map((item, index) => ({ id: item.id, created: index, respondedAt: index === 3 ? 12 : null })) })
  try {
    const { page } = h
    await page.setViewportSize({ width: 1500, height: 900 })
    await h.open()
    const tabs = page.getByRole('tablist', { name: 'Workspace view' })
    const canvas = tabs.getByRole('tab', { name: 'Canvas', exact: true })
    const review = tabs.getByRole('tab', { name: 'Variants', exact: true })
    const grid = page.getByRole('tabpanel', { name: 'Variants' })
    const sections = page.getByRole('navigation', { name: 'Variant sections' })
    await canvas.click()
    const transform = () => page.locator('#map').evaluate(node => node.style.transform)
    const before = await transform()
    await canvas.press('ArrowRight')
    await grid.waitFor()
    assert.equal(await review.getAttribute('aria-selected'), 'true')
    assert.equal(await page.getByRole('tree', { name: 'Layers' }).isVisible(), false)
    assert.deepEqual(await sections.getByRole('button').allTextContents(), ['All variants', 'Inbox drafts', 'Reports'])
    assert.equal(await grid.locator('.variant-review-card').count(), 24)
    assert.equal(await grid.locator('iframe').count(), 0)
    const columns = grid.getByRole('combobox', { name: 'Grid columns' })
    await columns.selectOption('4')
    const count = () => grid.locator('.variant-review-grid').first().evaluate(node =>
      getComputedStyle(node).gridTemplateColumns.split(' ').length)
    assert.equal(await count(), 4)
    await grid.hover()
    await grid.evaluate(node => node.addEventListener('scrollend', () => { node.dataset.testScrolled = '' }, { once: true }))
    await page.mouse.wheel(0, 350)
    await page.locator('#variant-review[data-test-scrolled]').waitFor()
    const offset = await grid.evaluate(node => node.scrollTop)
    assert.ok(offset > 0)
    await review.press('ArrowLeft')
    assert.equal(await transform(), before)
    await page.getByRole('tree', { name: 'Layers' }).waitFor()
    await review.click()
    assert.equal(await grid.evaluate(node => node.scrollTop), offset)
    assert.equal(await count(), 4)

    await sections.getByRole('button', { name: 'Reports' }).click()
    assert.equal(await sections.getByRole('button', { name: 'Reports' }).getAttribute('aria-current'), 'true')
    const cards = grid.getByRole('button', { name: /^Draft / })
    assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))),
      ['Draft 3', 'Draft 2', 'Draft 1', 'Draft 0'])
    await grid.getByRole('button', { name: 'Needs review' }).click()
    assert.equal(await cards.count(), 3)
    await grid.getByRole('button', { name: 'Draft 2', exact: true }).press('Enter')
    await page.locator('#localhost-inspector-dock[data-canvas-paint-target="frame:draft-2"]').waitFor()
    assert.equal(await canvas.getAttribute('aria-selected'), 'true')
    assert.equal(await grid.isVisible(), false)
    await review.click()
    assert.equal(await cards.count(), 3)
  } finally { await h.close() }
})

test('the workspace Inspector action brings both panels to the advertised state', async () => {
  const h = await createHarness({ canvas: true, dock: true })
  try {
    const toggle = h.page.locator('#inspector-toggle')
    const sidebar = h.page.locator('#workspace-sidebar')
    const dock = h.page.locator('#localhost-inspector-dock')
    async function panels(left, right) {
      await sidebar.waitFor({ state: left ? 'visible' : 'hidden' })
      assert.equal(await dock.evaluate(node => node.hasAttribute('data-inspector-open')), right)
      assert.equal(await toggle.getAttribute('aria-expanded'), String(right))
      assert.equal(await toggle.getAttribute('aria-label'), right ? 'Collapse Inspector' : 'Open Inspector')
    }

    await panels(false, false)
    await toggle.click()
    await panels(true, true)
    await toggle.click()
    await panels(false, false)

    await h.app.locator('#target').click({ modifiers: ['Meta'], position: { x: 120, y: 70 } })
    await panels(true, true)
    await toggle.click()
    await panels(false, false)
    await toggle.click()
    await panels(true, true)

    // The Inspector's own close action also collapses the workspace panel.
    await dock.evaluate(node => node.firstElementChild.dispatchEvent(new Event('hide-workspace-inspector')))
    await panels(false, false)
  } finally { await h.close() }
})

test('canvas Command-click reserves tab buttons and links even before Inspector attaches', async () => {
  const h = await createHarness({ canvas: true, dock: true })
  try {
    for (const attached of [true, false]) {
      if (!attached) {
        await h.page.goto(new URL('/__inspector-flow/', h.page.url()).href)
        await h.page.getByRole('button', { name: 'Connect Inspector' }).click()
        await h.page.getByText(/click the Localhost Inspector extension to connect both panels/).waitFor()
        assert.equal(await h.page.locator('#workspace-sidebar').isVisible(), false)
        assert.equal(await h.page.locator('#localhost-inspector-dock[data-inspector-open]').count(), 0)
      }
      const app = h.page.frameLocator('#app-preview')
      await app.locator('#target').waitFor()
      await app.locator('body').evaluate(body => {
        const nav = document.createElement('nav')
        nav.style.cssText = 'position:fixed;top:0;left:0;z-index:10;background:white'
        nav.innerHTML = '<a href="/tasks" target="_blank">Tasks link</a> <button role="tab">Analytics tab</button>'
        for (const type of ['mousedown', 'click']) {
          nav.addEventListener(type, () => { body.dataset.appHandled = 'yes' })
        }
        body.prepend(nav)
      })
      await h.page.locator('#flow-toggle').click()
      for (const target of [app.getByRole('link', { name: 'Tasks link' }), app.getByRole('tab', { name: 'Analytics tab' })]) {
        await target.click({ modifiers: ['Meta'] })
        assert.equal(await app.locator('body').getAttribute('data-app-handled'), null, 'Inspector attached: ' + attached)
        assert.equal(h.page.context().pages().length, 1)
        if (attached) await h.page.locator('#localhost-inspector-dock[data-inspector-floating]').locator('#inspector-panel')
          .waitFor({ timeout: 5000 })
      }
    }
  } finally { await h.close() }
})

test('both panel controls stay reachable after the browser magnifies the canvas', async () => {
  const h = await createHarness({ canvas: true, dock: true, hasTouch: true })
  try {
    await h.page.locator('#flow-toggle').click()
    await h.page.locator('#inspector-toggle').click()
    const client = await h.page.context().newCDPSession(h.page)
    const physicalWidth = locator => locator.evaluate(node => node.getBoundingClientRect().width * visualViewport.scale)
    const controls = ['workspace-sidebar', 'localhost-inspector-dock', 'flow-toggle', 'inspector-toggle']
    const before = await Promise.all(controls.map(id => physicalWidth(h.page.locator('#' + id))))
    // Exercise native page magnification regardless of the runner's gesture settings.
    await client.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.6 })
    await h.page.waitForFunction(() => visualViewport.scale > 1.4 &&
      Math.abs(parseFloat(document.documentElement.style.getPropertyValue('--chrome-scale')) * visualViewport.scale - 1) < 0.001,
    null, { timeout: 3000 })
    const withinView = async locator => locator.evaluate(node => {
      const r = node.getBoundingClientRect(), v = visualViewport
      return v.scale > 1.4 && r.left >= v.offsetLeft - 1 && r.right <= v.offsetLeft + v.width + 1 &&
        r.top >= v.offsetTop - 1 && r.bottom <= v.offsetTop + v.height + 1
    })
    for (const [index, id] of controls.entries()) {
      const control = h.page.locator('#' + id)
      assert.ok(await withinView(control), id + ' outside magnified viewport: ' + JSON.stringify(await control.evaluate(node => ({
        bounds: node.getBoundingClientRect().toJSON(), viewport: [visualViewport.offsetLeft, visualViewport.offsetTop, visualViewport.width, visualViewport.height],
      }))))
      assert.ok(Math.abs(await physicalWidth(control) - before[index]) < 1, id + ' keeps its screen size')
    }
    await h.page.locator('#inspector-toggle').click()
    assert.ok(await withinView(h.page.locator('#inspector-toggle')))
    await h.page.locator('#inspector-toggle').click()
    await h.page.locator('#workspace-sidebar').waitFor()
  } finally { await h.close() }
})
