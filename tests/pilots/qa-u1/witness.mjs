import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { observeDrawdb } from '../control-prep/app-state.mjs'

const targetTitle = 'Blog database schema'
const protectedTitle = 'Human resources schema'
const customTitle = 'QA Design Baseline'
const expectedViewport = [1280, 900, 1, 1]
const cardSelector = '.grid > div.rounded-md'
const digest = input => createHash('sha256').update(input).digest('hex')

async function readPanel(worker, page) {
  return worker.evaluate(async href => {
    const tab = (await chrome.tabs.query({url: new URL(href).origin + '/__inspector-flow/*'})).find(tab => tab.url === href)
    if (!tab) throw Error('The observed Studio tab is absent')
    const [{ result }] = await chrome.scripting.executeScript({target: {tabId: tab.id}, func: () => {
      const root = chrome.dom.openOrClosedShadowRoot(document.querySelector('#localhost-inspector'))
      const node = id => root.getElementById(id)
      const active = n => n && !n.hidden && !!n.getClientRects().length
      return { selected:node('selected-name')?.textContent, scope:node('prepared-scope')?.textContent,
        scopeVisible:active(node('prepared-scope')), scopeControl: node('authored-edit-scope')?.value,
        scopeControlVisible:active(node('authored-edit-scope')), radius:node('control-border-radius')?.value,
        radiusReadonly:node('control-border-radius')?.readOnly, status:node('status')?.textContent,
        compare:node('clear')?.getAttribute('aria-pressed'), view:node('comparison-mode')?.textContent,
        compareVisible:active(node('comparison-mode')), pending:node('pending-list')?.textContent }
    }})
    return result
  }, page.url())
}

export async function runWitness({page, frame, worker, context, design, studioUrl, panel, helper, evidence, record, photograph, services, ports}) {
  const observePanel = () => readPanel(worker, page)
  const catalog = frame.getByText('Default templates', {exact:true})
  const custom = frame.getByText('Your templates', {exact:true})
  const labels = name => frame.getByText(name, {exact:true})
  const activeCards = () => frame.locator(cardSelector + ':visible')
  const snapshot = async () => (await helper('handoff', String(design.port)))[0]
  const facts = await readFile(join(design.app, 'src/pages/Templates.jsx'))
  const sourceSha = digest(facts)
  const frames = () => frame.locator('html').evaluate(() => ({
    viewport: [innerWidth, innerHeight, devicePixelRatio, visualViewport.scale],
    fonts: document.fonts.status, href: location.href, iframe: frameElement?.getBoundingClientRect().toJSON()
  }))
  const save = (label, data) => writeFile(join(evidence, label + '.json'), JSON.stringify(data, null, 2) + '\n')
  function event(stage, facts) { record('B1/U1/D01/' + stage, facts) }
  async function observe() {
    return activeCards().evaluateAll(nodes => {
      const read = n => {
        const style = getComputedStyle(n)
        return [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius]
      }
      return nodes.map(n => ({
        label: n.querySelector('.text-lg.font-bold')?.textContent,
        radius: read(n),
        thumbnail: n.querySelector('svg') ? read(n.querySelector('svg')) : null,
        className: n.className, style: n.getAttribute('style'),
      }))
    })
  }
  async function matchViewport(stage) {
    const first = await frames()
    const shell = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, visualViewport.scale])
    if (first.viewport[0] !== expectedViewport[0] || first.viewport[1] !== expectedViewport[1]) {
      await page.setViewportSize({width: shell[0] + expectedViewport[0] - first.viewport[0],
        height: shell[1] + expectedViewport[1] - first.viewport[1]})
    }
    const after = await frames()
    event('viewport', {stage, first, shell, after, finalShell:page.viewportSize()})
    assert.deepEqual(after.viewport, expectedViewport)
    return after
  }
  async function enterCatalog() {
    if (await frame.locator('html').evaluate(() => location.pathname) !== '/templates') {
      await frame.locator('a[href="/templates"]:visible').first().click({timeout:15000})
    }
    await labels(targetTitle).waitFor()
    assert.equal(await frame.locator('html').evaluate(() => location.pathname),'/templates')
  }
  async function fork(label, purpose) {
    const [editor] = await Promise.all([context.waitForEvent('page'), labels(label).locator('..').getByRole('button').click()])
    await editor.waitForLoadState('domcontentloaded')
    await editor.locator('#canvas foreignObject').first().waitFor({timeout:15000})
    assert.equal(new URL(editor.url()).origin, design.origin)
    assert.match(new URL(editor.url()).pathname, /^\/editor\/(?:templates|diagrams)\/[^/]+$/)
    const tables = await editor.locator('#canvas foreignObject').allTextContents()
    event('fork/' + purpose,{url:editor.url(), tables})
    return editor
  }

  await page.goto(studioUrl('/templates'),{waitUntil:'domcontentloaded'})
  await page.waitForFunction(() => document.querySelector('#app-preview')?.dataset.inspectorDocument)
  await enterCatalog()
  await frame.locator('html').evaluate(() => document.fonts.ready.then(() => true))
  await matchViewport('entry')
  const baseline = await observe()
  assert.equal(baseline.length, 6)
  assert.ok(baseline.some(row => row.label === protectedTitle))
  assert.ok(baseline.every(row => row.radius.every(value => value === '6px')))
  const initial = await snapshot()
  assert.equal(initial.operations.length,0)
  event('entry', {state:baseline, journal:initial, frame:await frames(), sourceSha, host:page.url()})
  await photograph(page,'D01-00-baseline')

  // A same-origin custom card is seeded only through DrawDB's regular editor controls.
  let customSeed
  let editor
  try {
    editor = await fork(targetTitle, 'custom-seed')
    const file = editor.getByText('File', {exact:true}).first()
    await file.click({timeout:5000})
    await editor.getByText('Rename',{exact:true}).click({timeout:5000})
    const name = editor.getByPlaceholder('Name',{exact:true}).last()
    await name.fill(customTitle,{timeout:5000})
    const dialog = editor.getByRole('dialog')
    await dialog.getByRole('button',{name:/^(ok|confirm|rename|save)$/i}).last().click({timeout:5000})
    await file.click({timeout:5000})
    await editor.getByText('Save as template',{exact:true}).click({timeout:5000})
    const state = await observeDrawdb(editor)
    assert.equal(state.indexedDB.templates.filter(row=>row.title === customTitle).length,1)
    await save('D01-custom-fixture', state.indexedDB)
    event('custom-seeded', {templateHash:digest(JSON.stringify(state.indexedDB.templates)), source:editor.url()})
  } catch (error) {
    event('custom-seed-blocked',{reason:error.message})
    if (editor) await photograph(editor,'D01-custom-seed-error').catch(() => {})
  } finally {
    await editor?.close()
    await page.bringToFront()
  }
  if (await custom.isVisible()) {
    await custom.click()
    if (await labels(customTitle).isVisible()) customSeed = (await observe()).find(row => row.label === customTitle)
    event('custom-baseline',{customSeed})
    await catalog.click()
    await labels(targetTitle).waitFor()
  }

  const label = labels(targetTitle)
  const levels = await label.evaluate((n, selector) => {
    let item=n; let count=0
    const card=n.closest(selector)
    while (item && item!==card) {item=item.parentElement; count++}
    if (!card || item!==card) throw Error('Visible label is outside the expected outer card')
    return count
  },cardSelector)
  await label.click({modifiers:['Meta']})
  await panel('#design-tab')
  for (let i=0;i<levels;i++) await panel('#parent')
  await matchViewport('selection dock open')
  const selected = await observePanel()
  assert.equal(selected.radius,'6')
  assert.ok(!selected.radiusReadonly)
  event('select',{selected,levels,passedScopeControl:selected.scopeVisible || selected.scopeControlVisible})
  await photograph(page,'D01-01-selected')

  const edits = []
  for (const [stage,value] of [['V1',10],['V2',14]]) {
    await matchViewport(stage)
    const before = await snapshot()
    await panel('#control-border-radius')
    await page.keyboard.press('Control+a')
    await page.keyboard.type(String(value))
    const entered = (await observePanel()).radius
    assert.equal(entered,String(value))
    const commitTime = await page.evaluate(() => ({timeOrigin:performance.timeOrigin, now:performance.now()}))
    await page.keyboard.press('Enter')
    const first = await observe()
    let observed = first
    let journal
    const deadline = Date.now()+10000
    do {
      observed = await observe()
      journal = await snapshot()
      if (observed.every(row=>row.radius.every(n=>n===value+'px')) &&
          journal.operations.some(op=>op.changes?.some(change=>change.requested===value+'px'))) break
      await page.waitForTimeout(160)
    } while(Date.now()<deadline)
    const current = await observePanel()
    const result = {stage,value,entered,commitTime,first,observed,frame:await frames(),journal,beforeRevision:before.revision,
      shared:observed.every(row=>row.radius.every(n=>n===value+'px')),
      selected:observed.find(row=>row.label===targetTitle)?.radius,
      independentShared:observed.find(row=>row.label===protectedTitle)?.radius,
      thumbnailsUnchanged:observed.every(row=>JSON.stringify(row.thumbnail) === JSON.stringify(baseline.find(old=>old.label===row.label)?.thumbnail)),
      panel:current}
    assert.deepEqual(result.frame.viewport,expectedViewport)
    edits.push(result)
    event(stage,result)
    await save('D01-' + stage,result)
    await photograph(page,'D01-' + stage)
  }

  let protectedPeer
  await custom.click()
  if (customSeed) {
    const after = (await observe()).find(row=>row.label===customTitle)
    protectedPeer = {before:customSeed,after,unchanged:JSON.stringify(after?.radius)===JSON.stringify(customSeed.radius)}
  }
  await catalog.click()
  await labels(targetTitle).waitFor()
  const finalFork = await fork(targetTitle,'after-final')
  await finalFork.close()
  await page.bringToFront()
  event('protect',{protectedPeer, thumbnailsUnchanged:edits.at(-1).thumbnailsUnchanged,sourceUnchanged:sourceSha===digest(await readFile(join(design.app,'src/pages/Templates.jsx')))})
  if (process.env.QA_SOURCE_GATE_DIR) {
    const {verifySourceOutput}=await import('./source-output.mjs')
    const accepted=await verifySourceOutput({design,evidence,record,helper,handoff:edits.at(-1).journal,baseline,customBaseline:customSeed,services,ports})
    if(process.env.QA_POST_ACCEPT_REPLAY==='1'){
      const observeAnyCard=()=>frame.locator('.grid > div:visible').evaluateAll(nodes=>nodes.flatMap(n=>{
        const label=n.querySelector('.text-lg.font-bold')?.textContent
        if(!label)return []
        const style=getComputedStyle(n)
        return [{label,radius:[style.borderTopLeftRadius,style.borderTopRightRadius,style.borderBottomRightRadius,style.borderBottomLeftRadius],
          inline:n.style.borderRadius,viewport:[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale]}]
      }))
      await page.reload({waitUntil:'domcontentloaded'})
      await enterCatalog()
      const first=await observeAnyCard()
      let attachment='restored by reload'
      try {
        await page.waitForFunction(()=>document.querySelector('#app-preview')?.dataset.inspectorDocument,null,{timeout:6500})
      } catch {
        attachment='user browser action after reload'
        const cdp=await context.browser().newBrowserCDPSession()
        try {
          const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})
          const tab=targetInfos.find(tab=>tab.url===page.url())
          assert.ok(tab)
          await cdp.send('Extensions.triggerAction',{id:new URL(worker.url()).host,targetId:tab.targetId})
        } finally{await cdp.detach()}
        await page.waitForFunction(()=>document.querySelector('#app-preview')?.dataset.inspectorDocument)
      }
      await matchViewport('post-accept reload')
      const observations=[]
      const seen=Date.now()
      do {
        observations.push({ms:Date.now()-seen,cards:await observeAnyCard()})
        await page.waitForTimeout(400)
      }while(Date.now()-seen<10000)
      await panel('#entry').catch(()=>{})
      await panel('#edits-tab')
      await matchViewport('post-accept pending row visible')
      const final=await observeAnyCard()
      const pending=await snapshot()
      const payload={attachment,first,observations,final,panel:await observePanel(),pending,
        acceptedId:accepted.completion.completed[0].id,priorIdsBeforeReload:accepted.remaining.operations.map(op=>op.id)}
      event('post-accept-reload',payload)
      await save('D01-post-accept-reload',payload)
      await photograph(page,'D01-post-accept-reload')
    }
  }
  if (!edits.every(result=>result.shared)) {
    event('qualified-continuity-blocked',{reason:'The selected card changed without the required shared catalog effect.',revision:edits.at(-1).journal.revision,
      operations:edits.at(-1).journal.operations.map(({id,status,scope,sourceOwner,reason,changes})=>({id,status,scope,sourceOwner,reason,changes}))})
  }
}
