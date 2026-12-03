import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { createReviewApi } from '../../scripts/flow/review-api.mjs'
import { createHarness } from './harness.mjs'

async function designSystemFixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'inspector-sheet-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const save = async (path, content) => {
    await mkdir(dirname(join(dir, path)), { recursive: true })
    await writeFile(join(dir, path), content)
  }
  await save('app/package.json', '{"dependencies":{"tailwindcss":"^4.0.0"}}')
  await save('app/tokens.css', `@import "tailwindcss";
    @theme { --color-brand: #2456d6; --color-muted: #f1f5f9; --color-primary: #111827; --color-border: #e5e7eb; --color-chart-1: #f97316;
      --color-zinc-50: #fafafa; --color-zinc-900: #18181b; --spacing-4: 16px; --text-body: 14px; --font-sans: Inter, sans-serif; }`)
  await save('app/src/components/ui/button.tsx', 'export const Button = props => <span {...props} />')
  await save('app/pages/Home.tsx', `import { Button } from '../src/components/ui/button'
    import { Button as MuiButton, Tooltip } from '@mui/material'
    import { LegacyButton } from 'legacy'
    export const Home = () => <><Button variant="outline" /><Button /><MuiButton variant="contained" /><Tooltip /><LegacyButton /><div onClick={() => {}} /></>`)
  await save('app/pages/Settings.tsx', `import { Button } from '../src/components/ui/button'
    import { Button as MuiButton } from '@mui/material'
    export const Settings = () => <><Button /><MuiButton /><button /></>`)
  await save('canvas/canvas-project.json', '{"version":1}')
  return createReviewApi(join(dir, 'canvas'), async () => [], join(dir, 'app'))
}

async function openSheet(api) {
  const h = await createHarness({ canvas: true, dock: true, designSystemApi: api })
  await h.page.setViewportSize({ width: 1500, height: 960 })
  await h.open()
  const sidebar = h.page.locator('#workspace-sidebar')
  await sidebar.getByRole('button', { name: 'Variables', exact: true }).click()
  const sheet = h.page.locator('#design-system-sheet')
  await sheet.locator('.ds-board').first().waitFor()
  return { h, sidebar, sheet, board: name => sheet.locator('.ds-board[data-source="' + name + '"]') }
}

// Canvas mode turns a focus scroll into a camera move, which closes open menus; reveal a board before using it.
async function reveal(locator) {
  await locator.scrollIntoViewIfNeeded()
  await locator.page().evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
}

const boardTops = sheet => sheet.locator('.ds-board').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))

test('Design System Sheet groups live sources, filters to lookalikes, and arranges the same boards in Grid mode', async t => {
  const api = await designSystemFixture(t)
  const { h, sidebar, sheet, board } = await openSheet(api)
  try {
    // The sidebar starts at the source list, without the Variables dropdown, counts line or collapse control.
    const sources = sidebar.getByRole('list', { name: 'Design system sources' })
    assert.deepEqual(await sources.locator('.ds-source-label').allTextContents(),
      ['All', 'src/components/ui', '@mui/material', 'tokens.css', 'Third-party', 'Possible hand-built'])
    assert.equal(await sidebar.locator('.li-var-category').isVisible(), false)
    assert.equal(await sidebar.getByRole('button', { name: 'Collapse layers' }).count(), 0)
    assert.equal(await sidebar.getByText(/Official|Detached|Unofficial/).filter({ visible: true }).count(), 0)

    // Each component appears once, with usage counts and variant chips; tokens become category cards.
    const ui = board('src/components/ui')
    assert.equal(await ui.locator('.ds-card').count(), 1)
    assert.match(await ui.locator('.ds-card-meta').textContent(), /^3 uses · 2 files$/)
    assert.deepEqual(await ui.locator('.ds-chip').allTextContents(), ['outline ×1'])
    assert.deepEqual(await board('@mui/material').locator('.ds-card-title').allTextContents(), ['Button', 'Tooltip'])
    const tokens = board('tokens.css')
    assert.deepEqual(await tokens.locator('.ds-category-title').allTextContents(), ['Colors', 'Typography', 'Spacing'])
    assert.equal(await tokens.locator('.ds-color, .ds-ramp-step').count(), 7)
    assert.equal(await tokens.locator('.ds-specimen').count(), 2)
    assert.equal(await tokens.locator('.ds-bar').evaluate(node => node.style.width), '16px')
    assert.deepEqual(await board('Possible hand-built').locator('.ds-card-title').allTextContents(), ['<button>', 'div (clickable)'])
    assert.equal(await sheet.getByText(/more$/).count(), 0, 'No collapsed summary bars')

    // One compact Filter button; a name search adds a dismissible chip and shows lookalikes side by side.
    const filter = sheet.getByRole('button', { name: 'Filter', exact: true })
    await filter.click()
    const popover = sheet.getByRole('dialog', { name: 'Filter design system' })
    await popover.getByRole('searchbox', { name: 'Search by name' }).fill('Button')
    await popover.getByRole('searchbox', { name: 'Search by name' }).press('Enter')
    await popover.waitFor({ state: 'detached' })
    assert.deepEqual(await sheet.locator('.ds-board').evaluateAll(nodes => nodes.map(node => node.dataset.source)),
      ['src/components/ui', '@mui/material', 'Third-party', 'Possible hand-built'])
    assert.deepEqual(await sheet.locator('.ds-card-title').allTextContents(), ['Button', 'Button', 'LegacyButton', '<button>'])
    assert.equal(await board('Third-party').locator('.ds-source').textContent(), 'legacy', 'Roll-up cards keep their exact package')
    const tops = await boardTops(sheet)
    assert.ok(tops.every(box => Math.abs(box.top - tops[0].top) < 1), 'Matching boards sit side by side')
    assert.equal(await sheet.locator('table, .ds-comparison').count(), 0)
    assert.match(await board('@mui/material').locator('.ds-board-meta').textContent(), /^1 of 2 components$/)
    assert.equal(await sources.getByRole('button', { name: /^All/ }).locator('.ds-source-meta').textContent(), '4')
    await filter.click()
    await popover.getByRole('checkbox', { name: 'Colors' }).check()
    await popover.press('Escape')
    assert.equal(await sheet.locator('.ds-board').count(), 0)
    assert.deepEqual(await sources.locator('.ds-source-label').allTextContents(), ['All'], 'Sources without matches leave the list')
    await sheet.getByRole('button', { name: 'Remove filter Button' }).click()
    assert.deepEqual(await sources.locator('.ds-source-label').allTextContents(), ['All', 'tokens.css'])
    assert.equal(await sources.getByRole('button', { name: /^All/ }).locator('.ds-source-meta').textContent(), '7')
    await sheet.getByRole('button', { name: 'Remove filter Colors' }).click()
    await filter.click()
    await popover.getByRole('searchbox', { name: 'Search by name' }).fill('Button')
    await popover.getByRole('searchbox', { name: 'Search by name' }).press('Enter')
    assert.equal(await sheet.locator('.ds-board').count(), 4)

    // Uses opens the left-hand Uses list and the matching card with its recorded locations.
    await ui.getByRole('button', { name: 'Show uses of Button' }).click()
    assert.deepEqual(await sidebar.getByRole('list', { name: 'Uses of Button' }).locator('li').allTextContents(),
      ['pages/Home.tsx:4', 'pages/Settings.tsx:3'])
    assert.equal(await sheet.locator('.ds-card-title').count(), 1)
    assert.equal(await sheet.getByRole('region', { name: 'Uses of Button' }).locator('.ds-location').count(), 2)
    await sidebar.getByRole('button', { name: 'Back', exact: true }).click()
    await sheet.getByRole('button', { name: 'Remove filter Button' }).click()

    // Grid view with one column stacks the very same boards and cards; Canvas view puts them back side by side.
    const boardCount = await sheet.locator('.ds-board').count()
    const cardCount = await sheet.locator('.ds-card').count()
    await sheet.getByRole('button', { name: 'Grid view' }).click()
    await sheet.getByRole('button', { name: '1 column' }).click()
    const stacked = await boardTops(sheet)
    assert.equal(stacked.length, boardCount)
    assert.equal(await sheet.locator('.ds-card').count(), cardCount)
    assert.ok(stacked.every((box, index) => Math.abs(box.left - stacked[0].left) < 1 && (!index || box.top > stacked[index - 1].bottom)))
    assert.equal(await sheet.locator('table').count(), 0)
    await sheet.getByRole('slider', { name: 'Grid columns' }).evaluate(input => {
      input.value = '2'
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const paired = await boardTops(sheet)
    assert.ok(Math.abs(paired[0].top - paired[1].top) < 1 && paired[1].left > paired[0].right, 'Two columns sit side by side')
    await sheet.getByRole('button', { name: 'Canvas view' }).click()
    const spread = await boardTops(sheet)
    assert.ok(spread.some((box, index) => index && Math.abs(box.top - spread[index - 1].top) < 1), 'Canvas mode places boards side by side')

    await sidebar.getByRole('button', { name: 'File', exact: true }).click()
    assert.equal(await sheet.isVisible(), false)
  } finally { await h.close() }
})

test('Canvas view pans and zooms like the workspace, Grid view scrolls, and Colors group by role', async t => {
  const api = await designSystemFixture(t)
  const { h, sheet, board } = await openSheet(api)
  try {
    // The sheet uses the workspace's own [Canvas | Grid] pill: same buttons, same icons.
    const icons = pill => pill.locator('.vr-lens-btn').evaluateAll(nodes => nodes.map(node => [node.getAttribute('aria-label'), node.innerHTML]))
    const workspacePill = h.page.locator('#viewport > .vr-lens-pill')
    assert.deepEqual(await icons(sheet.locator('.vr-lens-pill')), await icons(workspacePill))
    assert.equal(await sheet.getByRole('button', { name: 'Canvas view' }).getAttribute('aria-pressed'), 'true')
    assert.equal(await sheet.getByRole('slider', { name: 'Grid columns' }).isVisible(), false)

    // Colors fill the board as role groups of swatches, with base ramps as one strip each.
    const colors = board('tokens.css').locator('.ds-colors')
    const groups = await colors.locator('.ds-color-group').evaluateAll(nodes => nodes.map(node =>
      [node.dataset.role, [...node.querySelectorAll('.ds-color-name, .ds-ramp-name')].map(name => name.textContent)]))
    assert.deepEqual(groups, [['Surfaces & Text', ['muted']], ['Brand & Actions', ['brand', 'primary']],
      ['Borders & Inputs', ['border']], ['Charts', ['chart-1']], ['Ramps', ['zinc']]])
    assert.deepEqual(await colors.locator('.ds-ramp-label').allTextContents(), ['50', '900'])
    const brand = await colors.locator('[data-role="Brand & Actions"] .ds-color').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()))
    assert.ok(Math.abs(brand[0].top - brand[1].top) < 1 && brand[1].left > brand[0].right, 'Swatches share a row')
    assert.ok((await colors.boundingBox()).width >= 700, 'Colors are not a skinny list')

    // Canvas view: wheel pans, Control-wheel zooms at the pointer, the readout follows and Fit resets.
    const plane = sheet.locator('.ds-boards')
    const zoom = sheet.getByRole('combobox', { name: 'Sheet zoom' })
    assert.equal(await zoom.locator('option:checked').textContent(), '100%')
    const stage = await sheet.locator('.ds-stage').boundingBox()
    await h.page.mouse.move(stage.x + 300, stage.y + 300)
    await h.page.mouse.wheel(0, 120)
    assert.match(await plane.evaluate(node => node.style.transform), /^translate\(0px, -\d+px\) scale\(1\)$/, 'Scrolling pans down')
    await h.page.keyboard.down('Control')
    await h.page.mouse.wheel(0, 20)
    await h.page.keyboard.up('Control')
    assert.match(await zoom.locator('option:checked').textContent(), /^\d+%$/)
    assert.notEqual(await zoom.locator('option:checked').textContent(), '100%')
    assert.equal(await h.page.evaluate(() => window.visualViewport.scale), 1, 'The page itself does not zoom')
    await zoom.selectOption('1')
    assert.equal(await zoom.locator('option:checked').textContent(), '100%')

    // Dragging a card pans without selecting it; a plain click still opens its feedback.
    const card = board('@mui/material').locator('.ds-card').first()
    const box = await card.boundingBox()
    await h.page.mouse.move(box.x + 60, box.y + box.height - 8)
    await h.page.mouse.down()
    await h.page.mouse.move(box.x + 160, box.y + box.height + 40, { steps: 4 })
    await h.page.mouse.up()
    const moved = await card.boundingBox()
    assert.ok(Math.abs(moved.x - box.x - 100) < 2 && Math.abs(moved.y - box.y - 48) < 2)
    assert.equal(await card.getAttribute('data-selected'), null)
    // Keyboard focus on a control panned above the stage brings it back into view.
    await h.page.mouse.move(stage.x + 300, stage.y + 300)
    await h.page.mouse.wheel(0, 600)
    const title = board('src/components/ui').getByRole('button', { name: 'Open feedback for section src/components/ui' })
    assert.ok((await title.boundingBox()).y < stage.y, 'The first board is above the stage')
    await title.focus()
    const shown = await title.boundingBox()
    assert.ok(shown.y >= stage.y && shown.y + shown.height <= stage.y + stage.height)
    await zoom.selectOption('fit')
    const fitted = await plane.boundingBox()
    assert.ok(fitted.y >= stage.y && fitted.y + fitted.height <= stage.y + stage.height + 1, 'Fit shows every board')

    // Grid view scrolls the boards inside the stage, under a fixed toolbar.
    await h.page.setViewportSize({ width: 1500, height: 520 })
    await sheet.getByRole('button', { name: 'Grid view' }).click()
    await sheet.getByRole('button', { name: '1 column' }).click()
    assert.equal(await zoom.isVisible(), false)
    const scroller = sheet.locator('.ds-stage')
    assert.ok(await scroller.evaluate(node => node.scrollHeight > node.clientHeight + 200))
    const filterTop = (await sheet.getByRole('button', { name: 'Filter', exact: true }).boundingBox()).y
    await h.page.mouse.move(stage.x + 300, stage.y + 200)
    await h.page.mouse.wheel(0, 400)
    await h.page.waitForFunction(() => document.querySelector('#design-system-sheet').shadowRoot.querySelector('.ds-stage').scrollTop > 0)
    await scroller.evaluate(node => { node.scrollTop = node.scrollHeight })
    const last = await sheet.locator('.ds-board').last().boundingBox()
    assert.ok(last.y + last.height <= 520, 'The last board scrolls fully into view')
    assert.equal((await sheet.getByRole('button', { name: 'Filter', exact: true }).boundingBox()).y, filterTop)
  } finally { await h.close() }
})

test('section and card verdicts and Feedback notes persist through the design-system API across reloads', async t => {
  const api = await designSystemFixture(t)
  let { h, sheet, board } = await openSheet(api)
  try {
    await sheet.getByRole('button', { name: 'Grid view' }).click()
    await reveal(board('Third-party'))
    await board('Third-party').getByRole('button', { name: 'Section verdict for Third-party: Set section verdict' }).click()
    await sheet.getByRole('menuitemradio', { name: 'Phase out whole section' }).click()
    await board('Third-party').getByRole('button', { name: 'Section verdict for Third-party: Phase out · whole section' }).waitFor()
    assert.equal(await board('Third-party').getByRole('button', { name: 'Verdict for LegacyButton: Phase out' }).getAttribute('data-inherited'), '')

    const mui = board('@mui/material')
    await reveal(mui)
    await mui.getByRole('button', { name: 'Verdict for Button: Set verdict' }).click()
    await sheet.getByRole('menuitemradio', { name: 'Phase out', exact: true }).click()
    await mui.getByRole('button', { name: 'Replacement for Button: none' }).click()
    await sheet.getByRole('menuitemradio', { name: 'src/components/ui Button' }).click()
    await mui.getByRole('button', { name: 'Replacement for Button: src/components/ui Button' }).waitFor()

    await mui.getByRole('button', { name: 'Open feedback for Button' }).click()
    assert.equal(await h.host.locator('#feedback-tab').getAttribute('aria-selected'), 'true')
    const note = h.page.getByRole('textbox', { name: 'Feedback for Button · @mui/material' })
    await note.fill('Raw MUI Button should move to the shared Button.')
    await h.page.getByRole('button', { name: 'Send', exact: true }).click()
    const thread = h.page.getByRole('log', { name: 'Feedback on Button · @mui/material' })
    await thread.getByText('Raw MUI Button should move to the shared Button.').waitFor()
    assert.equal(await note.inputValue(), '')
    assert.equal(await h.page.locator('.vr-feedback-rail').isVisible(), false)

    await h.close()
    ;({ h, sheet, board } = await openSheet(api))
    await board('Third-party').getByRole('button', { name: 'Section verdict for Third-party: Phase out · whole section' }).waitFor()
    await board('@mui/material').getByRole('button', { name: 'Verdict for Button: Phase out' }).waitFor()
    assert.match(await board('@mui/material').locator('.ds-replace').textContent(), /Replace with src\/components\/ui Button/)
    await board('@mui/material').getByRole('button', { name: 'Open feedback for Button' }).click()
    await h.page.getByRole('log', { name: 'Feedback on Button · @mui/material' })
      .getByText('Raw MUI Button should move to the shared Button.').waitFor()
  } finally { await h.close() }
})
