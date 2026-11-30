import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { onlookSourceKey, prepareOnlook } from '../../integrations/onlook-v1/index.mjs'

const script = fileURLToPath(new URL('../../extension/onlook-preview.js', import.meta.url))
const jsx = `function App({items}) { return <main>
  {items.map(item => <section className="rounded-md  border"><span>Nested</span></section>)}
  <section className="rounded-md  border"><span>Separate opener</span></section>
</main> }`

test('projects mounted uses of one JSX owner and refuses a trusted inner hit before mutation', async () => {
  const sites = prepareOnlook(jsx, 'App.jsx', onlookSourceKey('/example/app')).sites
  const browser = await chromium.launch({ executablePath: process.env.INSPECTOR_BROWSER })
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>@layer theme, base, components, utilities;
      @layer utilities { .rounded-md { border-radius: 6px } }
      section { width: 140px; height: 30px; }
    </style><main></main> }`)
    await page.evaluate(sites => {
      window.LocalhostInspector = {}
      window.addUse = ({ owner, reason }, name) => {
        const use = document.createElement(owner.tag)
        use.className = owner.className
        use.dataset.oid = owner.site.slice(7)
        use.dataset.liRevision = owner.revision
        use.dataset.liOnlookSource = JSON.stringify({ ...owner, reason })
        use.appendChild(document.createElement('span')).textContent = name
        document.querySelector('main').append(use)
      }
      window.addUse(sites[0], 'Inner hit')
      window.addUse(sites[0], 'Other shared instance')
      window.addUse(sites[1], 'Independent instance')
    }, sites)
    await page.addScriptTag({ path: script })
    await page.evaluate(() => {
      window.projections = []
      window.selectRadius = event => {
        const proof = window.LocalhostInspector.onlookPreview.qualify(event.target, 'border-radius')
        window.observed = { trusted: event.isTrusted, status: proof.status, reason: proof.reason }
        if (proof.status === 'supported') window.observed.owner = proof.owner
      }
      document.addEventListener('click', window.selectRadius)
    })
    await page.getByText('Inner hit', { exact: true }).click({ modifiers: ['Meta'] })
    assert.deepEqual(await page.evaluate(() => window.observed), {
      trusted: true, status: 'unsupported', reason: 'Select Parent to reach the element that owns the shared corners.',
    })
    const observed = await page.evaluate(() => {
      const { qualify, project } = window.LocalhostInspector.onlookPreview
      const parent = document.querySelector('span').parentElement
      const { owner, label, members } = qualify(parent, 'border-radius')
      const request = requested => ({ authoredOwner: owner, property: 'border-radius', requested })
      const values = () => [...document.querySelectorAll('section')].map(el => getComputedStyle(el).borderRadius)
      const before = values()
      const supported = project(document, [request('10px')])[0].status
      const first = values()
      project(document, [request('10px'), request('14px')])
      const second = values()
      parent.style.borderTopLeftRadius = '20px'
      const conflicted = project(document, [request('14px')])[0].status
      const unaffected = values().at(-1)
      parent.style.removeProperty('border-top-left-radius')
      project(document, [request('14px')])
      const retry = values()
      project(document, [])
      return { label, members: members.length, before, supported, first, second, conflicted, unaffected, retry, compare: values() }
    })
    assert.deepEqual(observed, {
      label: 'section in App.jsx',
      members: 2,
      before: ['6px', '6px', '6px'],
      supported: 'supported',
      first: ['10px', '10px', '6px'],
      second: ['14px', '14px', '6px'],
      conflicted: 'ambiguous',
      unaffected: '6px',
      retry: ['14px', '14px', '6px'],
      compare: ['6px', '6px', '6px'],
    })
  } finally {
    await browser.close()
  }
})

test('a named radius uses the actual theme for every unprojected member', async () => {
  const browser = await chromium.launch({ executablePath: process.env.INSPECTOR_BROWSER })
  try {
    const page = await browser.newPage()
    await page.setContent(`<style>html { font-size: 20px } main { --radius-lg: calc(.4rem + 1px) }
      .rounded-lg { border-radius: var(--radius-lg) }</style>
      <main><div class="rounded-lg"></div><div class="rounded-lg"></div></main>`)
    await page.evaluate(() => { window.LocalhostInspector = {} })
    await page.addScriptTag({ path: script })
    const results = await page.evaluate(() => {
      const members = [...document.querySelectorAll('.rounded-lg')]
      const scope = { owner: { utility: 'rounded-lg' }, members }
      const read = px => window.LocalhostInspector.onlookPreview.themeRadius(scope, px)
      const matching = read('9px')
      const wrong = read('8px')
      members[1].style.setProperty('--radius-lg', '2px')
      const mixed = read('9px')
      return { matching, wrong, mixed, leftover: document.querySelector('body > span') !== null }
    })
    assert.deepEqual(results, { matching: { variable: '--radius-lg', pixels: '9px' },
      wrong: null, mixed: null, leftover: false })
  } finally { await browser.close() }
})
