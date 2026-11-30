import assert from 'node:assert/strict'
import test from 'node:test'
import { createHarness } from './harness.mjs'

const site = 'fixture-label', revision = 'a'.repeat(64), part = 'b'.repeat(32)
const input = '--li-render-' + part
const contract = JSON.stringify({ site, revision, renderedBindings: true, file: 'Label.jsx' })
const marker = JSON.stringify(encodeURIComponent(JSON.stringify([part, 'labels.css', '.label'])))
const body = `
  <style id="author-styles">
    .label { font-size: var(${input}, 12px); --li-owner-font-size: ${marker} }
    .lookalike { font-size: 12px }
    #overridden .label { font-size: 15px; --li-owner-font-size: unavailable }
    @media (max-width: 300px) { .label { font-size: 9px; --li-owner-font-size: unavailable } }
    :root { --li-known-${part}: 1; --li-cascade-font-size-labels: original }
    @property ${input} {syntax:"*";inherits:false;}
    @property --li-owner-font-size {syntax:"*";inherits:false;}
  </style>
  <div id="cohort">${['primary', 'sibling'].map(id => `
    <div id="${id}" class="label" data-li-contract='${contract}' data-li-revision="${revision}">${id}</div>
  `).join('')}</div>
  <div id="peer" class="lookalike">peer</div>
  <div id="overridden"><div class="label">cascade winner</div></div>
  <script>
    document.addEventListener('li-read-prepared-revisions', () => document.dispatchEvent(
      new CustomEvent('li-prepared-revisions', {detail: JSON.stringify({ '${site}': '${revision}' })})))
  </script>`

function observation(h) {
  return h.app.evaluate(input => {
    const css = id => getComputedStyle(document.querySelector(id)).fontSize
    return {
      sizes: ['#primary', '#sibling', '#peer', '#overridden .label'].map(css),
      rules: document.adoptedStyleSheets.flatMap(sheet => Array.from(sheet.cssRules, rule => rule.cssText))
        .filter(rule => rule.includes(input)),
    }
  }, input)
}

test('prepared class preview follows native controls and restores the previous Retune rule after insertRule throws', async t => {
  const h = await createHarness({ authoredUse: true, preparedPreviews: true, pendingEdits: true, failSave: 3,
    flowPages: { '/': { body } } })
  try {
    await h.open()
    await h.select('#primary')
    const source = await h.app.locator('#author-styles').textContent()
    const check = async (value, valueOfRule) => {
      const state = await observation(h)
      assert.deepEqual(state.sizes, [value, value, '12px', '15px'])
      assert.equal(state.rules.length, valueOfRule ? 1 : 0)
      if (valueOfRule) assert.ok(state.rules[0].includes(`${input}: ${valueOfRule} !important`), state.rules[0])
      return state
    }
    await check('12px')
    await h.enter('Font size', 16)
    await h.settled()
    const before = await check('16px', '16px')
    const [saved] = await h.journal()
    assert.equal(saved.requested, '16px')

    await h.app.evaluate(({ input }) => {
      const original = CSSStyleSheet.prototype.insertRule
      window.retuneFault = []
      CSSStyleSheet.prototype.insertRule = function (rule, ...args) {
        if (rule.includes(`${input}: 20px`)) {
          window.retuneFault.push({ rule, previous: Array.from(this.cssRules, css => css.cssText) })
          return original.call(this, '}', ...args)
        }
        return original.call(this, rule, ...args)
      }
      window.restoreInsertRule = () => { CSSStyleSheet.prototype.insertRule = original }
    }, { input })
    await h.enter('Font size', 20)
    await h.settled()
    const fault = await h.app.evaluate(() => window.retuneFault)
    assert.equal(fault.length, 1)
    assert.equal(fault[0].previous.some(rule => rule.includes(input)), false)
    assert.match(await h.host.locator('#status').textContent(), /did not install/)
    assert.deepEqual(await observation(h), before)
    assert.deepEqual((await h.journal()).map(edit => [edit.id, edit.requested]), [[saved.id, '16px']])
    t.diagnostic(JSON.stringify({ before, fault, after: await observation(h), operation: saved.id }))
    await h.app.evaluate(() => window.restoreInsertRule())
    await h.enter('Font size', 20)
    await h.settled()
    await check('20px', '20px')
    assert.deepEqual((await h.journal()).map(edit => edit.requested), ['16px', '20px'])
    await h.enter('Font size', 22)
    await h.settled()
    assert.match(await h.host.locator('#status').textContent(), /Simulated save failure/)
    await check('20px', '20px')
    assert.deepEqual((await h.journal()).map(edit => edit.requested), ['16px', '20px'])

    await h.app.locator('#primary').evaluate(node => node.replaceWith(node.cloneNode(true)))
    await h.select('#primary')
    await check('20px', '20px')
    await h.previewAction('Show original')
    await check('12px')
    await h.previewAction('Show previews')
    await check('20px', '20px')
    await h.page.setViewportSize({ width: 280, height: 900 })
    await h.page.waitForFunction(input => !document.adoptedStyleSheets.some(sheet =>
      Array.from(sheet.cssRules).some(rule => rule.cssText.includes(input))), input)
    assert.deepEqual((await observation(h)).sizes, ['9px', '9px', '12px', '15px'])
    await h.page.setViewportSize({ width: 1100, height: 1400 })
    await h.page.waitForFunction(() => getComputedStyle(document.querySelector('#primary')).fontSize === '20px')
    await check('20px', '20px')
    await h.app.locator('#primary').evaluate(node => { node.className = 'lookalike' })
    await h.showEdits()
    await h.page.waitForFunction(input => !document.adoptedStyleSheets.some(sheet =>
      Array.from(sheet.cssRules).some(rule => rule.cssText.includes(input))), input)
    await check('12px')
    assert.match(await h.host.locator('#status').textContent(), /source|changed/i)
    assert.equal(await h.app.locator('#author-styles').textContent(), source)
    assert.deepEqual((await h.journal()).map(edit => edit.requested), ['16px', '20px'])
  } finally { await h.close() }
})
