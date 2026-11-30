import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { cssInput, cssReady, preparedStyles } from '../../../scripts/flow/prepared-css.mjs'

const root = resolve(process.argv[2])
const fixture = mkdtempSync(join(tmpdir(), 'inspector-css-collision-'))
const manifest = join(fixture, 'prepared.json')
const file = 'src/styles.css'
const ordinary = [
  '.card { border-radius: 8px; padding: 6px 12px 14px 18px; }',
  '@media (max-width: 500px) { .card { border-radius: 10px; padding: 3px 9px 11px 15px; } }',
  '.unmapped { border-radius: 8px; padding: 6px 12px 14px 18px; }',
  '.unproven { border-radius: 9px; }',
].join('\n')
const automatic = (property, declaration, value, literal = 'card') =>
  ({ property, literal, css: { file, declaration, value } })
const reviewed = (property, declaration, value, conditional, literal = '.card') => ({
  property, literal, css: {
    file, selector: literal, mappedDeclarations: [
      { declaration, value, base: true },
      ...(conditional ? [{ declaration, value: conditional, base: false }] : []),
    ],
  },
})
const autoRadius = automatic('border-radius', 'border-radius', '8px')
const autoPadding = ['top', 'right', 'bottom', 'left'].map(side =>
  automatic('padding-' + side, 'padding', '6px 12px 14px 18px'))
const reviewedRadius = reviewed('border-radius', 'border-radius', '8px', '10px')
const reviewedPadding = reviewed('padding-top', 'padding', '6px 12px 14px 18px', '3px 9px 11px 15px')
const unproven = reviewed('border-radius', 'border-radius', '8px', null, '.unproven')
const autoSite = { styles: [autoRadius, ...autoPadding] }
const reviewSite = { styles: [reviewedRadius, reviewedPadding, unproven] }
const viteSource = 'const __vite__css = ' + JSON.stringify(ordinary)
function transform(sites) {
  writeFileSync(manifest, JSON.stringify({ sites }))
  const { code } = preparedStyles(root, manifest).transform(viteSource, join(root, file))
  return JSON.parse(code.slice(code.indexOf('=') + 1))
}

try {
  const autoLast = transform([reviewSite, autoSite])
  const reviewedLast = transform([autoSite, reviewSite])
  const markerCounts = (css, site) => site.styles.map(style =>
    [...css.matchAll(new RegExp(cssReady(style) + ':', 'g'))].length)
  console.log(JSON.stringify({
    autoLast: { automatic: markerCounts(autoLast, autoSite), reviewed: markerCounts(autoLast, reviewSite), css: autoLast },
    reviewedLast: { automatic: markerCounts(reviewedLast, autoSite), reviewed: markerCounts(reviewedLast, reviewSite), css: reviewedLast },
  }, null, 2))
  assert.deepEqual(markerCounts(autoLast, autoSite), [1, 1, 1, 1, 1])
  assert.deepEqual(markerCounts(autoLast, reviewSite), [2, 2, 0])
  assert.equal(autoLast, reviewedLast, 'each consumer has the same connection in either inventory order')
  assert.match(autoLast, new RegExp('var\\(' + cssInput({...autoPadding[0], property: 'padding'}) +
    ', var\\(' + cssInput(reviewedPadding) + ', 6px\\) 12px 14px 18px\\)'))
  assert.ok(autoLast.includes('.unmapped { border-radius: 8px; padding: 6px 12px 14px 18px; }'))
  assert.ok(autoLast.includes('.unproven { border-radius: 9px; }'))
} finally {
  rmSync(fixture, { recursive: true, force: true })
}
