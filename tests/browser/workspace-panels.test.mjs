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
    const grid = page.getByRole('region', { name: 'Variants', exact: true })
    const sections = page.getByRole('navigation', { name: 'Variant sections' })
    const review = sections.getByRole('button', { name: 'All variants', exact: true })
    await page.getByRole('button', { name: 'Expand flow' }).click()
    const transform = () => page.locator('#map').evaluate(node => node.style.transform)
    const before = await transform()
    await review.press('Enter')
    await grid.waitFor()
    assert.equal(await review.getAttribute('aria-current'), 'true')
    assert.equal(await page.getByRole('tree', { name: 'Layers' }).isVisible(), true)
    assert.deepEqual(await sections.getByRole('button').allTextContents(), ['All variants', 'Inbox drafts', 'Reports'])
    assert.equal(await grid.locator('.variant-review-card').count(), 24)
    assert.equal(await grid.locator('iframe').count(), 0)
    const columns = grid.getByRole('button', { name: 'Grid columns' })
    await columns.click()
    await grid.getByRole('menuitemradio', { name: '4 columns' }).click()
    const count = () => grid.locator('.variant-review-grid').first().evaluate(node =>
      getComputedStyle(node).gridTemplateColumns.split(' ').length)
    assert.equal(await count(), 4)
    const inboxTitle = grid.getByRole('heading', { name: 'Inbox drafts' })
    const inboxCanvas = grid.getByRole('button', { name: 'Show Inbox drafts on canvas' })
    const pinned = await Promise.all([columns, inboxTitle, inboxCanvas].map(control => control.boundingBox()))
    await grid.hover()
    await grid.evaluate(node => node.addEventListener('scrollend', () => { node.dataset.testScrolled = '' }, { once: true }))
    await page.mouse.wheel(0, 350)
    await page.locator('#variant-review[data-test-scrolled]').waitFor()
    const offset = await grid.evaluate(node => node.scrollTop)
    assert.ok(offset > 0)
    for (const [index, control] of [columns, inboxTitle, inboxCanvas].entries()) {
      assert.equal((await control.boundingBox()).y, pinned[index].y)
    }
    await grid.getByRole('button', { name: 'Grid columns' }).press('Escape')
    assert.equal(await transform(), before)
    await page.getByRole('tree', { name: 'Layers' }).waitFor()
    await review.click()
    assert.equal(await grid.evaluate(node => node.scrollTop), offset)
    assert.equal(await count(), 4)

    await sections.getByRole('button', { name: 'Reports' }).click()
    assert.equal(await sections.getByRole('button', { name: 'Reports' }).getAttribute('aria-current'), 'true')
    const cards = grid.locator('.variant-review-card')
    assert.deepEqual(await cards.locator('.variant-review-label').allTextContents(),
      ['Draft 3', 'Draft 2', 'Draft 1', 'Draft 0'])
    const filter = grid.getByRole('button', { name: 'Needs review' })
    await filter.click()
    assert.equal(await cards.count(), 3)
    await cards.filter({ hasText: 'Draft 2' }).locator('.variant-review-preview').click()
    assert.equal(await grid.isVisible(), true)
    assert.equal(await grid.getByRole('button', { name: 'Draft 2', exact: true }).count(), 0)

    await page.setViewportSize({ width: 850, height: 650 })
    const reviewWidth = (await grid.boundingBox()).width
    const dock = page.locator('#localhost-inspector-dock')
    await page.getByRole('button', { name: 'Collapse Inspector' }).click()
    await sections.waitFor({ state: 'hidden' })
    assert.equal(await dock.getAttribute('data-inspector-open'), null)
    assert.equal(await dock.locator('#inspector-panel').isVisible(), false)
    const bounds = await grid.boundingBox()
    assert.equal(bounds.width, 850)
    assert.ok(bounds.width > reviewWidth)
    const open = page.getByRole('button', { name: 'Open Inspector' })
    const toggleBounds = await open.boundingBox()
    assert.ok((await filter.boundingBox()).x >= toggleBounds.x + toggleBounds.width)
    const columnBounds = await columns.boundingBox()
    assert.ok(columnBounds.x + columnBounds.width <= (await page.locator('#workspace-toolbar').boundingBox()).x)
    await open.click()
    await sections.waitFor()
    assert.equal(await dock.getAttribute('data-inspector-open'), '')
    assert.equal((await grid.boundingBox()).width, reviewWidth)
    assert.equal(await sections.getByRole('button', { name: 'Reports' }).getAttribute('aria-current'), 'true')
    assert.equal(await filter.getAttribute('aria-pressed'), 'true')
    assert.equal(await cards.count(), 3)
    await grid.getByRole('button', { name: 'Show Reports on canvas' }).click()
    await grid.waitFor({ state: 'hidden' })
    await page.locator('#map .variant-section[aria-label="Reports"][data-selected]').getByRole('heading', { name: 'Reports', exact: true }).waitFor()
  } finally { await h.close() }
})

test('the variant column menu stays anchored and supports keyboard selection', async () => {
  const h = await createHarness({ canvas: true, dock: true, flowVariants: [{ id: 'draft', label: 'Draft', route: '/', anchor: 'first' }] })
  try {
    const { page } = h
    await page.setViewportSize({ width: 1500, height: 900 })
    await h.open()
    const review = page.getByRole('button', { name: 'All variants', exact: true })
    const grid = page.getByRole('region', { name: 'Variants', exact: true })
    const columns = grid.getByRole('button', { name: 'Grid columns' })
    const menu = grid.getByRole('menu', { name: 'Grid columns' })
    const choices = menu.getByRole('menuitemradio')
    await review.click()
    const layoutColumns = () => grid.locator('.variant-review-grid').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length)
    assert.equal(await layoutColumns(), 3)
    for (const size of [{ width: 1500, height: 900 }, { width: 850, height: 650 }]) {
      await page.setViewportSize(size)
      // Wait for the resize event that would dismiss an already-open menu.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await columns.press('ArrowDown')
      await menu.waitFor()
      const triggerBounds = await columns.boundingBox()
      const menuBounds = await menu.boundingBox()
      assert.ok(Math.abs(menuBounds.x + menuBounds.width - triggerBounds.x - triggerBounds.width) <= 1)
      assert.ok(menuBounds.y >= triggerBounds.y + triggerBounds.height && menuBounds.y + menuBounds.height <= size.height)
      assert.deepEqual(await choices.allTextContents(), ['Auto columns', '1 column', '2 columns', '3 columns', '4 columns'])
      assert.equal(await choices.first().getAttribute('aria-checked'), 'true')
      await choices.first().press('Escape')
      await menu.waitFor({ state: 'detached' })
      assert.equal(await columns.evaluate(node => node.getRootNode().activeElement === node), true)
    }
    assert.equal(await layoutColumns(), 1)
    await columns.press('ArrowDown')
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    assert.equal(await columns.textContent(), '4 columns')
    assert.equal(await layoutColumns(), 4)
    await columns.click()
    assert.equal(await choices.last().getAttribute('aria-checked'), 'true')
    await page.getByRole('button', { name: 'Back to localhost' }).press('Enter')
    assert.equal(await page.locator('.li-menu').count(), 0)
    await review.click()
    assert.equal(await columns.textContent(), '4 columns')
    await grid.getByRole('button', { name: /^Show .+ on canvas$/ }).click()
    const standalone = page.getByRole('button', { name: 'Focus Draft on canvas', exact: true })
    await standalone.click()
    await page.getByRole('button', { name: 'Return to review' }).waitFor()
    assert.equal(await page.locator('#map [data-focus-root]').getAttribute('data-variant'), 'draft')
  } finally { await h.close() }
})

test('variant sections open in the full canvas or isolate on pinch-out', async () => {
  const flowVariants = [
    ...Array.from({ length: 4 }, (_, index) => ({ id: 'ticket-' + index, label: 'Ticket ' + index,
      section: 'Swap a Linear ticket', route: '/', anchor: 'first' })),
    { id: 'report', label: 'Report draft', section: 'Reports', route: '/', anchor: 'first' },
  ]
  const h = await createHarness({ canvas: true, dock: true, flowVariants })
  try {
    const { page } = h
    await page.setViewportSize({ width: 1500, height: 900 })
    await h.open()
    const sections = page.getByRole('navigation', { name: 'Variant sections' })
    const layers = page.getByRole('tree', { name: 'Layers' })
    const split = page.getByRole('separator', { name: 'Resize Variants and Layers' })
    const open = sections.getByRole('button', { name: 'Swap a Linear ticket', exact: true })
    await split.waitFor()
    const initialHeight = Number(await split.getAttribute('aria-valuenow'))
    assert.ok(initialHeight > 0)
    const box = await split.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + 32, { steps: 4 })
    await page.mouse.up()
    assert.equal(Number(await split.getAttribute('aria-valuenow')), initialHeight + 32)
    await split.press('ArrowUp')
    assert.equal(Number(await split.getAttribute('aria-valuenow')), initialHeight + 24)

    await open.click()
    const review = page.getByRole('region', { name: 'Variants', exact: true })
    await review.waitFor()
    await layers.waitFor()
    const locate = review.getByRole('button', { name: 'Show Swap a Linear ticket on canvas' })
    assert.equal(await locate.textContent(), '')
    await locate.click()
    await review.waitFor({ state: 'hidden' })
    const map = page.locator('#map')
    const ticket = map.locator('.variant-section[aria-label="Swap a Linear ticket"]')
    const other = map.locator('.variant-section[aria-label="Reports"] > .variant-section-surface')
    assert.equal(await ticket.getAttribute('data-selected'), '')
    assert.equal(await other.isVisible(), true)
    const disclosure = ticket.getByRole('button', { name: 'Collapse Swap a Linear ticket rows' })
    await disclosure.evaluate(button => button.click())
    assert.equal(await ticket.locator('[data-variant="ticket-3"]').isVisible(), false)

    await open.click()
    await review.dispatchEvent('wheel', { ctrlKey: true, deltaY: 4, cancelable: true })
    assert.equal(await review.isVisible(), true)
    await review.dispatchEvent('wheel', { ctrlKey: true, deltaY: 8, cancelable: true })
    await page.locator('body[data-variant-focus]').waitFor()
    await review.waitFor({ state: 'hidden' })
    assert.equal(await ticket.locator('[data-variant]:visible').count(), 4)
    assert.equal(await other.isVisible(), false)
    assert.equal(await page.locator('#app-preview').isVisible(), false)
    assert.equal(await layers.getByRole('treeitem', { name: 'Reports', exact: true }).count(), 0)
    await ticket.getByRole('button', { name: 'Interact with Ticket 0' }).evaluate(button => button.click())
    await page.locator('#localhost-inspector-dock[data-canvas-paint-target="frame:ticket-0"]').waitFor()
    assert.equal(await other.isVisible(), false)
    await open.click()
    await review.waitFor()
    await page.getByRole('button', { name: 'Collapse Inspector' }).click()
    await sections.waitFor({ state: 'hidden' })
    assert.equal(await review.isVisible(), true)
    await page.getByRole('button', { name: 'Open Inspector' }).click()
    await sections.waitFor()
    assert.equal(await open.getAttribute('aria-current'), 'true')
    await sections.getByRole('button', { name: 'All variants', exact: true }).click()
    await locate.click()
    assert.equal(await other.isVisible(), true)
    assert.equal(await ticket.locator('[data-variant="ticket-3"]').isVisible(), false)
    const focus = ticket.getByRole('button', { name: 'Focus Swap a Linear ticket on canvas' })
    assert.equal(await focus.textContent(), '')
    await focus.click()
    assert.equal(await ticket.locator('[data-variant]:visible').count(), 4)
    assert.equal(await other.isVisible(), false)
    await page.getByRole('button', { name: 'Return to review' }).click()
    assert.equal(await open.getAttribute('aria-current'), 'true')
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
