import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'

async function readPanel(worker, origin) {
  return worker.evaluate(async origin => {
    const [tab] = await chrome.tabs.query({url: origin + '/__inspector-flow/*'})
    const [{result}] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:() => {
      const root=chrome.dom.openOrClosedShadowRoot(document.querySelector('#localhost-inspector'))
      return {
        selected: root.querySelector('#selection')?.textContent,
        scope: root.querySelector('#prepared-scope')?.textContent,
        scopeControl: root.querySelector('#authored-edit-scope')?.value,
        radius: root.querySelector('#control-border-radius')?.value,
        status: root.querySelector('.li-status')?.textContent,
        visible: root.textContent.slice(-2200),
      }
    }})
    return result
  },origin)
}
export async function runWitness({page, frame, worker, context, design, studioUrl, panel, helper, evidence, record, photograph}) {
  const route='/templates'
  const goto = async () => {
    await page.goto(studioUrl(route),{waitUntil:'domcontentloaded'})
    await page.waitForFunction(() => document.querySelector('#app-preview')?.dataset.inspectorDocument)
    const landed=await frame.locator('body').evaluate(()=>location.pathname)
    if(landed!==route){
      const link=frame.locator('a[href="/templates"]:visible').first()
      await link.waitFor({timeout:15000})
      await link.click()
    }
    await frame.getByText('Blog database schema',{exact:true}).waitFor()
    assert.equal(await frame.locator('body').evaluate(()=>location.pathname),route)
  }
  const cards=frame.locator('.grid > div.rounded-md')
  const blog=cards.filter({hasText:'Blog database schema'})
  const hr=cards.filter({hasText:'Human resources schema'})
  const read = () => cards.evaluateAll(nodes=>nodes.map(n=>({
    label:n.querySelector('.font-bold')?.textContent,
    radius:['borderTopLeftRadius','borderTopRightRadius','borderBottomRightRadius','borderBottomLeftRadius'].map(key=>getComputedStyle(n)[key]),
    thumbnail: n.querySelector('svg') ? getComputedStyle(n.querySelector('svg')).borderRadius : null,
    marker:n.getAttribute('data-inspector-target'),
    viewport:[innerWidth,innerHeight]
  })))
  const snap=async()=> (await helper('handoff',String(design.port)))[0]
  await goto()
  assert.equal(await blog.count(),1)
  assert.equal(await hr.count(),1)
  const before=await read()
  assert.ok(before.length>=2 && before.every(r=>r.radius.every(v=>v==='6px')))
  record('U1 D01 primary V0',{state:before,journal:await snap(),frame:await blog.evaluate(()=>location.href), host:page.url()})
  await blog.scrollIntoViewIfNeeded()
  // This card's two children cover its content box. Find a real pointer-accessible pixel on its border.
  const hit=async()=>blog.evaluate(n=>{
    const r=n.getBoundingClientRect()
    for(const y of [r.top+r.height/2,r.top+r.height*.25,r.bottom-.5,r.top+.5]){
      for(const x of [r.left+.3,r.left+.7,r.right-.7,r.left+r.width*.5]){
        if(document.elementFromPoint(x,y)===n)return{x:x-r.left,y:y-r.top}
      }
    }return null
  })
  let pt=await hit()
  assert.ok(pt,'No visible native card border for pointer selection')
  await blog.hover({position:pt})
  await page.waitForTimeout(450)
  pt=await hit()
  assert.ok(pt,'No visible native card border after hover')
  await blog.click({modifiers:['Meta'],position:pt})
  await panel('#design-tab')
  const selected=await readPanel(worker,design.origin)
  record('actual selection and panel controls',{selected,pt})
  const scope=selected.scopeControl
  if(scope && scope!=='shared') throw Error('Wrong actual scope before shared edit: '+scope)
  for(const next of [10,14]){
    try {
      await panel('#control-border-radius')
    }catch(e){
      record('requested control unavailable',{next,panel:await readPanel(worker,design.origin),message:e.message}); return
    }
    await page.keyboard.press('Control+a')
    await page.keyboard.type(String(next))
    const entered=await readPanel(worker,design.origin)
    await page.keyboard.press('Enter')
    const end=Date.now()+10000
    let observed
    do{
      await page.waitForTimeout(150)
      observed=await read()
      if(observed.every(r=>r.radius.every(v=>v===next+'px')))break
    }while(Date.now()<end)
    const journal=await snap()
    const state={next,entered,observed,journal,panel:await readPanel(worker,design.origin)}
    record('requested shared edit observed',{next,entered:entered.radius,observed,journalOperations:journal.operations.length,panel:state.panel})
    await writeFile(join(evidence,'D01-'+next+'.json'),JSON.stringify(state,null,2))
    await photograph(page,'D01-'+next)
    if(!observed.every(r=>r.radius.every(v=>v===next+'px')) || !journal.operations.some(op=>op.changes?.some(c=>c.requested===next+'px'))){
      record('D01 subsequent continuity stages not reached',{from:next,reason:'Required shared effect or matching durable operation absent'});break
    }
  }
}
