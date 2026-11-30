import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { drawdb, observeDrawdb } from '../control-prep/app-state.mjs'
import { processOwner, waitFor } from '../durable/native-queue-host.mjs'
import { checkVariantCycle } from './variant-d08.mjs'

const exec=promisify(execFile)
const repo=process.cwd()
const source=await realpath(process.argv[2])
const evidence=resolve(process.argv[3])
const b1='24cd8ffa3434f2733db1629f1fa6ac0d8ea9770c'
const extension=join(repo,'dist/extension')
const map=join(repo,'tests/pilots/control-prep')
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
await mkdir(evidence,{recursive:true})
assert.equal((await exec('git',['-C',source,'rev-parse','HEAD^{tree}'])).stdout.trim(),drawdb.tree)
assert.equal((await exec('git',['-C',source,'status','--porcelain'])).stdout.trim(),'')
await exec('git',['diff','--exit-code',b1,'--','.',':(exclude).github/workflows',':(exclude)tests/pilots/control-prep',':(exclude)tests/pilots/qa-u1',':(exclude)tests/pilots/qa-u1-extra'])
function listening(port) {
  return new Promise(resolve=>{
    const socket=createConnection({host:'127.0.0.1',port,timeout:500})
    const done=value=>{socket.destroy();resolve(value)}
    socket.once('connect',()=>done(true));socket.once('error',()=>done(false));socket.once('timeout',()=>done(null))
  })
}
function diagnostic(locator,property) {
  return locator.evaluateAll((nodes,property)=>nodes.map(n=>{
    const s=getComputedStyle(n),rect=n.getBoundingClientRect()
    const childBoxes=[...n.children].map(ch=>Math.round(ch.getBoundingClientRect().width*100)/100)
    return {tag:n.tagName,id:n.id,classes:n.getAttribute('class'),label:n.getAttribute('aria-label')||n.value||n.textContent.trim().slice(0,90),
      actual:s.getPropertyValue(property),style:n.getAttribute('style'),rect:[rect.width,rect.height],row:s.rowGap,col:s.columnGap,
      childBoxes,gapMode:s.justifyContent,font:s.fontFamily,weight:s.fontWeight,bg:s.backgroundColor,
      gridColumns:s.gridTemplateColumns,tabIndex:n.tabIndex}
  }),property)
}

async function trial(testCase,perform,narrow=false) {
  if(process.env.QA_CASES && !process.env.QA_CASES.split(',').includes(testCase))return
  const root=await mkdtemp(join(tmpdir(),'inspector-u1-extra-'))
  const studioDir=join(root,'studio')
  const services=processOwner()
  const rows=[]
  const ports=[]
  let context
  let page
  function record(stage,details={}) {
    const row={id:'20261130-r01/B1/U1/'+testCase+'/observer-'+(process.env.QA_OBSERVER_REVISION||'3')+'/'+(rows.length+1),at:new Date().toISOString(),stage,...details}
    rows.push(row)
    console.log(JSON.stringify(row))
  }
  try {
    const service=services.start('Inspector Studio',[join(repo,'scripts/preview-studio.mjs'),studioDir,source,map],{cwd:repo})
    await waitFor(()=>service.output.includes('Studio ready')||service.child.exitCode!==null,'Studio did not start',60000)
    assert.ok(service.output.includes('Studio ready'),service.output)
    const studio=JSON.parse(await readFile(join(studioDir,'studio.json'),'utf8'))
    const version=studio.versions.find(version=>version.id==='a')
    ports.push(studio.helperPort,...studio.versions.map(item=>item.port))
    const pidFor=async port=>Number((await exec('lsof',['-nP','-t','-iTCP:'+port,'-sTCP:LISTEN'])).stdout.trim())
    const pid=await pidFor(version.port), cwd=await readlink('/proc/'+pid+'/cwd')
    assert.equal(cwd,version.app)
    record('source and owner',{candidate:b1,sourceCommit:drawdb.revision,sourceTree:drawdb.tree,retainedVersion:version.id,
      cwd,port:version.port,origin:version.origin,pid,helperPid:await pidFor(studio.helperPort),helperPort:studio.helperPort,
      stop:'kill -TERM -- -'+service.child.pid,profile:join(root,'profile'),
      lock:sha(await readFile(join(version.app,'package-lock.json'))),prepared:sha(await readFile(join(version.directory,'prepared.json')))})
    const handoff=async()=>JSON.parse((await exec(process.execPath,[join(repo,'local-helper.mjs'),join(studioDir,'helper'),'handoff',String(version.port)],
      {env:{...process.env,INSPECTOR_HELPER_PORT:String(studio.helperPort)}})).stdout)
    assert.equal((await handoff()).operations.length,0)
    const viewport=narrow?{width:390,height:844}:{width:1280,height:900}
    context=await chromium.launchPersistentContext(join(root,'profile'),{channel:'chromium',headless:true,chromiumSandbox:true,viewport,
      locale:'en-US',timezoneId:'UTC',deviceScaleFactor:1,colorScheme:'light',
      args:['--disable-extensions-except='+extension,'--load-extension='+extension,'--enable-unsafe-extension-debugging']})
    const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker',{timeout:12000})
    const extensionId=new URL(worker.url()).host
    const settings=await context.newPage()
    await settings.goto('chrome-extension://'+extensionId+'/settings.html')
    const key=(await readFile(join(studioDir,'helper','pairing-key'),'utf8')).trim()
    try {
      await settings.locator('#port').fill(String(studio.helperPort))
      await settings.locator('#key').fill(key)
      await settings.locator('#connect').click()
      await settings.locator('#result').filter({hasText:'Connected'}).waitFor({timeout:6000})
    } catch(error) {throw Error(error.message.replaceAll(key,'[redacted]'))}
    await settings.close()
    const catalog=context.pages()[0]
    catalog.setDefaultTimeout(7000)
    page=catalog
    await catalog.goto(version.origin+'/templates',{waitUntil:'commit',timeout:15000})
    const template=catalog.getByText('Blog database schema',{exact:true})
    await template.waitFor({timeout:35000})
    async function fork() {
      const [editor]=await Promise.all([context.waitForEvent('page'),template.locator('..').getByRole('button').click()])
      editor.setDefaultTimeout(7000)
      await editor.locator('#canvas foreignObject').first().waitFor()
      assert.equal(new URL(editor.url()).origin,version.origin)
      assert.match(new URL(editor.url()).pathname,/^\/editor\/(?:templates|diagrams)\//)
      return editor
    }
    page=testCase==='D06'||testCase==='D01-companion'?catalog:await fork()
    await page.bringToFront()
    const cdp=await context.browser().newBrowserCDPSession()
    let chromeVersion
    try {
      chromeVersion=await cdp.send('Browser.getVersion')
      const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})
      const tab=targetInfos.find(tab=>tab.url===page.url())
      assert.ok(tab)
      await cdp.send('Extensions.triggerAction',{id:extensionId,targetId:tab.targetId})
    } finally { await cdp.detach() }
    await page.locator('#localhost-inspector').waitFor({state:'attached',timeout:10000})
    const display=async()=>page.evaluate(async()=>{await document.fonts.ready;return {actual:[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale],source:location.href,theme:document.body.getAttribute('theme-mode')}})
    assert.deepEqual((await display()).actual,[viewport.width,viewport.height,1,1])
    const appState=await observeDrawdb(page)
    await writeFile(join(evidence,testCase+'-seed.json'),JSON.stringify(appState.indexedDB,null,2))
    record('entry',{browser:chromeVersion.product,fixtureHash:sha(JSON.stringify(appState.indexedDB)),view:await display(),journal:await handoff()})
    async function panel(selector=null,click=false) {
      let result
      const action=async()=>{
        result=await worker.evaluate(async({href,selector})=>{
          const active=(await chrome.tabs.query({url:new URL(href).origin+'/*'})).find(item=>item.url===href)
          if(!active)return null
          const [{result}]=await chrome.scripting.executeScript({target:{tabId:active.id},args:[selector],func:selector=>{
            const host=document.querySelector('#localhost-inspector')
            const root=host&&chrome.dom.openOrClosedShadowRoot(host)
            if(!root)return null
            const visible=n=>!n.hidden&&n.getClientRects().length>0&&getComputedStyle(n).visibility==='visible'
            const identity=root.querySelector('#selected-name')?.textContent
            const status=root.querySelector('#status')?.textContent
            const describe=n=>({id:n.id,label:n.getAttribute('aria-label')||n.title||n.textContent.trim().slice(0,120),
              value:n.value,disabled:n.disabled||n.readOnly||n.getAttribute('aria-disabled')==='true'})
            if(!selector)return {identity,status,scope:root.querySelector('#prepared-scope')?.textContent,
              controls:[...root.querySelectorAll('input,button,select,[role="option"]')].filter(visible).map(describe)}
            const control=[...root.querySelectorAll(selector)].find(visible)
            if(!control)return null
            control.scrollIntoView({block:'nearest'})
            const rect=control.getBoundingClientRect()
            return {...describe(control),x:rect.left+rect.width/2,y:rect.top+rect.height/2}
          }})
          return result
        },{href:page.url(),selector})
        return result
      }
      if(click) {
        await waitFor(action,'Actual UI control unavailable '+selector,4000)
        assert.ok(!result.disabled,'Actual control disabled '+selector)
        await page.mouse.click(result.x,result.y)
      } else await action()
      return result
    }
    async function select(locator,selector,position) {
      const levels=selector?await locator.evaluate((n,selector)=>{
        const target=n.closest(selector)
        if(!target) throw Error('Could not verify DOM ancestor '+selector)
        let levels=0
        while(n!==target){n=n.parentElement;levels++}
        return levels
      },selector):0
      await locator.click({modifiers:['Meta'],...(position?{position}:{})})
      await panel('#design-tab',true)
      for(let i=0;i<levels;i++)await panel('#parent',true)
      record('select',{levels,view:await display(),panel:await panel()})
      await page.screenshot({path:join(evidence,testCase+'-selection.png')}).catch(()=>{})
    }
    async function numeric(selector,value,read) {
      const starting=await handoff()
      await panel(selector,true)
      await page.keyboard.press('Control+a')
      await page.keyboard.type(String(value))
      const entered=(await panel(selector))?.value
      await page.keyboard.press('Enter')
      const first=await read()
      let stored
      await waitFor(async()=>{stored=await handoff(); return stored.revision>starting.revision},'No durable save',8000).catch(()=>{})
      const final=await read()
      record('edit',{value,entered,actual:{first,final},journalBefore:starting.revision,journal:stored,panel:await panel(),view:await display()})
      return {stored,final}
    }
    async function directPoint(locator) {
      await locator.scrollIntoViewIfNeeded()
      return locator.evaluate(n=>{
        const r=n.getBoundingClientRect()
        for(const y of [r.height/2,2,r.height-2]){
          for(const x of [2,5,r.width-3,r.width/2]){
            if(document.elementFromPoint(r.left+x,r.top+y)===n)return {x,y}
          }
        }
        throw Error('No actual pointer point selects the exact DOM node')
      })
    }
    const inspector={page,panel,select,numeric,read:diagnostic,display,record,handoff,fork,catalog,version,context,
      studio,worker,extensionId,studioDir,repo,source,recordRoot:root,directPoint,evidence}
    await perform(inspector)
    record('final-unchanged-source',{status:(await exec('git',['status','--porcelain'],{cwd:version.app})).stdout.trim()})
  } catch(error) {
    record('first unresolved observer or product stage',{reason:error.stack??error.message,services:services.log()})
    await page?.screenshot({path:join(evidence,testCase+'-first-unresolved.png'),timeout:3000}).catch(()=>{})
  } finally {
    const cleanup=[]
    await context?.close().catch(error=>cleanup.push(error.message))
    await services.close().catch(error=>cleanup.push(error.message))
    const listeners=await Promise.all(ports.map(async port=>({port,live:await listening(port)})))
    const {stdout:processes}=await exec('ps',['-eo','pid,args'])
    const remaining=processes.split('\n').filter(line=>line.includes(root))
    record('cleanup',{listeners,remaining,errors:cleanup})
    if(listeners.some(listener=>listener.live!==false)||remaining.length||cleanup.length)process.exitCode=1
    await writeFile(join(evidence,testCase+'.json'),JSON.stringify(rows,null,2)+'\n')
    await rm(root,{recursive:true,force:true})
  }
}
const fieldName=name=>'input[id^="scroll_table_"][value="'+name+'"]:visible'
const tableHeader=(page,name)=>page.locator('[id^="scroll_table_"] .semi-collapse-header').filter({has:page.getByText(name,{exact:true})}).first()
const ancestors={field:'.hover-1.flex.gap-2',grid:'.grid.gap-10',card:'.grid > div.rounded-md'}
async function openTable(page,name) {
  await tableHeader(page,name).getByText(name,{exact:true}).click()
}

await trial('D01-companion',async h=>{
  const {page,select,numeric,panel,read,record,handoff}=h
  const heading=page.getByText('Database schema templates',{exact:true})
  await select(heading)
  const independent=(await read(heading,'font-size'))[0]
  const independentResult=await numeric('#control-font-size',parseFloat(independent.actual)+2,()=>read(heading,'font-size'))
  const target=page.getByText('Blog database schema',{exact:true})
  const card=page.locator(ancestors.card).filter({has:target})
  await select(target,ancestors.card)
  const v1=await numeric('#control-border-radius',10,()=>read(card,'border-radius'))
  const v2=await numeric('#control-border-radius',14,()=>read(card,'border-radius'))
  const independentIds=independentResult.stored?.operations.map(op=>op.id)
  await panel('#edits-tab',true)
  await panel('#undo',true)
  let after
  await waitFor(async()=>{after=await handoff();return after.revision>v2.stored?.revision},'Undo did not reach durable history')
  const observation=await read(card,'border-radius')
  record('one installed Undo',{actualUnit:'one preceding preview gesture',steps:1,expectedDiagnostic:'10px and independent change preserved',
    priorIds:v1.stored?.operations.map(op=>op.id),beforeUndo:v2.stored,afterUndo:after,observation,independent:await read(heading,'font-size'),
    preserved:independentIds?.every(id=>after.operations.some(op=>op.id===id)),scope:'selected-only fallback history diagnostic'})
})

await trial('D02',async ({page,select,read,record,panel})=>{
  await openTable(page,'users')
  const username=page.locator(fieldName('username'))
  const fields=page.locator(ancestors.field).filter({has:username})
  const peer=page.locator(ancestors.field).filter({has:page.locator(fieldName('email'))})
  await select(username,ancestors.field)
  record('axis control check',{requested:'column-gap only',selected:await read(fields,'column-gap'),peer:await read(peer,'column-gap'),
    panel:await panel(),independentAxis:await panel('#control-column-gap'),combined:await panel('#control-gap')})
})

await trial('D03',async ({page,select,read,numeric,record})=>{
  await openTable(page,'users')
  const input=page.locator(fieldName('username'))
  const peer=page.locator(fieldName('email'))
  const tableName=page.locator('input[value="users"]:visible')
  const observed=async()=>({input:await read(input,'font-size'),peer:await read(peer,'font-size'),tableName:await read(tableName,'font-size')})
  record('baseline',await observed())
  await select(input)
  await numeric('#control-font-size',15,observed)
  await numeric('#control-font-size',17,observed)
  await tableHeader(page,'blog_posts').getByText('blog_posts',{exact:true}).click()
  record('other real owner use',{title:await read(page.locator(fieldName('title')),'font-size')})
})

await trial('D04',async ({page,select,read,display,record,panel,directPoint})=>{
  const track=page.locator('.segmented-bg').filter({has:page.locator('.segmented-item').filter({hasText:'Structure'})})
  const active=track.locator('.segmented-item-active')
  const before=await read(track.locator('.segmented-item'),'background-color')
  const tokens=()=>active.evaluate(n=>['--semi-color-bg-1','--semi-color-bg-2','--semi-color-bg-3'].map(x=>[x,getComputedStyle(n).getPropertyValue(x).trim()]))
  await select(active,undefined,await directPoint(active))
  const palette=await panel('button[aria-label="Fill variables"]')
  if (palette&&!palette.disabled) {
    await panel('button[aria-label="Fill variables"]',true)
    record('actual fill library',{panel:await panel(),tokens:await tokens(),theme:await display()})
    await page.keyboard.press('Escape')
  }
  record('named token capability',{before,palette,literal:await panel('#control-background-color'),view:await display(),tokens:await tokens()})
  await track.locator('.segmented-item').filter({hasText:'Code'}).click()
  record('ordinary segment switch',{after:await read(track.locator('.segmented-item'),'background-color'),track:await read(track,'background-color')})
  const theme=page.locator('.toolbar-theme button').filter({has:page.locator('.fa-circle-half-stroke')})
  await panel('#close-inspector',true)
  await theme.click()
  record('ordinary dark theme',{view:await display(),after:await read(track.locator('.segmented-item'),'background-color'),tokens:await tokens()})
})

await trial('D05',async ({page,select,read,record,panel,directPoint})=>{
  const eye=header=>header.locator('button.semi-button').filter({has:page.locator('[class*="eye"]')}).first()
  const users=eye(tableHeader(page,'users'))
  const posts=eye(tableHeader(page,'blog_posts'))
  await select(users,undefined,await directPoint(users))
  const control=await panel('#control-button-size')
  record('component prop affordance',{control,users:await read(users,'height'),posts:await read(posts,'height'),
    add:await read(page.getByText('Add table',{exact:true}),'height'),panel:await panel()})
  const active=()=>page.locator('#canvas foreignObject').evaluateAll(nodes=>nodes.map(n=>n.textContent.slice(0,35)))
  await panel('#close-inspector',true)
  await users.focus()
  assert.equal(await users.evaluate(node=>document.activeElement===node),true)
  const before=await active()
  const beforeIcon=await users.locator('[class*="eye"]').first().getAttribute('class')
  await users.press('Space')
  record('first keyboard action',{before,beforeIcon,after:await active(),afterIcon:await users.locator('[class*="eye"]').first().getAttribute('class')})
  await waitFor(async()=> !(await active()).some(n=>n.startsWith('users')),'User table did not hide')
  const hidden=await active()
  await users.press('Space')
  await waitFor(async()=> (await active()).some(n=>n.startsWith('users')),'User table did not reshow')
  record('native eye keyboard toggle',{before,hidden,after:await active()})
})

await trial('D06',async ({page,select,read,record,display,panel,fork})=>{
  const label=page.getByText('Blog database schema',{exact:true})
  const grid=page.locator(ancestors.grid).filter({has:label})
  await select(label,ancestors.grid)
  record('narrow axis capability',{view:await display(),grid:await read(grid,'row-gap'),
    rowControl:await panel('#control-row-gap'),combined:await panel('#control-gap'),panel:await panel()})
  for(const width of [900,1280]){
    await page.setViewportSize({width,height:900})
    assert.deepEqual((await display()).actual,[width,900,1,1])
    record('wide unedited guard',{view:await display(),grid:await read(grid,'row-gap')})
  }
  await page.setViewportSize({width:390,height:844})
  await panel('#close-inspector',true)
  const editor=await fork()
  record('narrow ordinary fork',{view:await display(),nativeUrl:editor.url()})
  await editor.setViewportSize({width:1280,height:900})
  const file=editor.getByText('File',{exact:true}).first()
  await file.click()
  await editor.getByText('Rename',{exact:true}).click()
  await editor.getByPlaceholder('Name',{exact:true}).last().fill('QA Design Baseline')
  await editor.getByRole('dialog').getByRole('button',{name:/^(ok|confirm|rename|save)$/i}).last().click()
  await file.click()
  await editor.getByText('Save as template',{exact:true}).click()
  await editor.close()
  await page.bringToFront()
  await page.getByText('Your templates',{exact:true}).click()
  await page.getByText('QA Design Baseline',{exact:true}).waitFor()
  record('narrow custom baseline',{view:await display(),customGrid:await read(page.locator('.grid.gap-8:visible'),'row-gap')})
},true)

await trial('D07',async ({page,select,read,numeric,record})=>{
  const stripe=name=>tableHeader(page,name).locator('.w-1.absolute')
  const scope=async()=>({user:await read(stripe('users'),'border-radius'),peer:await read(stripe('blog_posts'),'border-radius'),
    canvas:await page.locator('#canvas foreignObject').count()})
  const readBefore=await scope()
  await select(stripe('users'))
  record('ordinary same-owner stripe baseline',readBefore)
  await numeric('#control-border-radius',2,scope)
  await numeric('#control-border-radius',3,scope)
  const prior=new Set(await page.locator('.semi-collapse-header [class*="text-ellipsis"]').allTextContents())
  await page.getByText('Add table',{exact:true}).click()
  const names=await page.locator('.semi-collapse-header [class*="text-ellipsis"]').allTextContents()
  const newTitle=names.find(name=>!prior.has(name))
  assert.ok(newTitle,'New native table was not visible')
  const edit=page.locator('input[value="'+newTitle+'"]:visible')
  if(!await edit.count())await openTable(page,newTitle)
  await edit.fill('check_audit_ledger')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Control+s')
  let state
  await waitFor(async()=>{state=await observeDrawdb(page);return state.indexedDB.diagrams.some(d=>d.tables?.some(t=>t.name==='check_audit_ledger'))},
    'New diagram table did not reach saved app data')
  record('future table creation',{newTitle,saved:true,view:page.url(),diagramIds:state.indexedDB.diagramIds,
    row:await read(stripe('check_audit_ledger'),'border-radius'),scene:await scope()})
  await page.reload({waitUntil:'domcontentloaded'})
  await tableHeader(page,'check_audit_ledger').waitFor()
  record('future table reopened',{view:page.url(),row:await read(stripe('check_audit_ledger'),'border-radius'),scene:await scope()})
})

await trial('D08',checkVariantCycle)
