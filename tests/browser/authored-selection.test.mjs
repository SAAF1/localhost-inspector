import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness } from './harness.mjs'

test('normal selection refuses an unmarked child and Parent makes the actual shared operation explicit', async () => {
  const h = await createHarness({ pendingEdits: true, appStyles: `
    @layer utilities { .rounded-lg { border-radius: 6px } .rounded-sm { border-radius: 2px } }
    .card { box-sizing: border-box; display: block; width: 180px; height: 54px; padding: 12px }
    .thumbnail { display: inline-block; min-width: 80px; min-height: 20px }
  ` })
  try {
    await h.app.evaluate(() => {
      document.body.insertAdjacentHTML('afterbegin', `
        <div id="card-a" class="card rounded-lg"><span id="thumbnail" class="thumbnail rounded-sm">Preview</span></div>
        <div id="card-b" class="card rounded-lg">Second</div>
        <div id="lookalike" class="card rounded-lg">Separate</div>`)
      const sourceRoot = 'a'.repeat(64)
      const revision = 'b'.repeat(64)
      for (const [selector, site] of [['#card-a,#card-b', '1'.repeat(20)], ['#lookalike', '2'.repeat(20)]]) {
        for (const card of document.querySelectorAll(selector)) {
          card.setAttribute('data-oid', site)
          card.setAttribute('data-li-revision', revision)
          card.setAttribute('data-li-onlook-source', JSON.stringify({
            sourceRoot, revision, site: 'onlook-' + site, file: 'src/Cards.tsx',
            tag: 'div', className: 'card rounded-lg', utility: 'rounded-lg',
          }))
        }
      }
    })
    await h.open()
    await h.select('#thumbnail')
    assert.equal(await h.field('Corner radius').getAttribute('readonly'), '')
    assert.equal(await h.host.getByText(/Select Parent to reach/).isVisible(), true)
    assert.deepEqual(await h.journal(), [])

    await h.host.locator('#parent').click()
    await h.enter('Corner radius', 10)
    await h.settled()
    const [first] = await h.journal()
    await h.select('#other')
    await h.enter('Corner radius', 4)
    await h.settled()
    const independent = (await h.journal())[1]
    await h.select('#thumbnail')
    await h.host.locator('#parent').click()
    assert.equal(await h.host.getByText('Shared corners · div in Cards.tsx · 2 uses').isVisible(), true)
    await h.enter('Corner radius', 14)
    await h.settled()
    const radius = selector => h.app.locator(selector).evaluate(node => getComputedStyle(node).borderRadius)
    assert.deepEqual(await Promise.all(['#card-a', '#card-b', '#thumbnail', '#lookalike'].map(radius)),
      ['14px', '14px', '2px', '6px'])
    const saved = (await h.journal()).at(-1)
    assert.equal(saved.authoredOwner.site, 'onlook-' + '1'.repeat(20))
    assert.equal(saved.target.id, 'card-a')

    await h.previewAction('Show original')
    await h.settled()
    assert.equal(await h.field('Corner radius').isDisabled(), true)
    assert.equal(await radius('#card-a'), '6px')
    await h.previewAction('Show previews')
    await h.settled()
    assert.equal(await radius('#card-b'), '14px')
    assert.equal((await h.journal()).at(-1).id, saved.id)
    await h.previewAction('Undo last preview')
    await h.settled()
    assert.equal(await radius('#card-b'), '10px')
    assert.equal(await radius('#other'), '4px')
    assert.deepEqual((await h.journal()).map(edit => edit.id), [first.id, independent.id])
  } finally { await h.close() }
})
