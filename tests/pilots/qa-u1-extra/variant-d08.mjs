import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { observeDrawdb } from '../control-prep/app-state.mjs'
import { installedControls } from '../durable/installed-controls.mjs'
import { waitFor } from '../durable/native-queue-host.mjs'

const run=promisify(execFile)
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const title='Blog database schema'
const toolbar='.toolbar-theme.rounded-xl'
const appPeer='.segmented-bg:has(.segmented-item-active)'
const actual=(page)=>page.locator('html').evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale])

export async function checkVariantCycle(h) {
  const { context, version: a, studio, studioDir, repo, worker, extensionId, record, read, directPoint }=h
  const b=studio.versions.find(item=>item.id==='b')
  assert.ok(b)
  const artifacts=[a,b]
  async function seed(version){
    const catalog=await context.newPage()
    try {
      await catalog.goto(version.origin+'/templates',{waitUntil:'commit'})
      await catalog.getByText(title,{exact:true}).waitFor({timeout:35000})
      const [editor]=await Promise.all([context.waitForEvent('page'),catalog.getByText(title,{exact:true}).locator('..').getByRole('button').click()])
      try {
        await editor.locator('#canvas foreignObject').first().waitFor({timeout:20000})
        await waitFor(()=>new URL(editor.url()).pathname.startsWith('/editor/diagrams/'),'ordinary saved route absent')
        const data=await observeDrawdb(editor)
        assert.equal(data.indexedDB.diagrams.length,1)
        const { name,tables,references,notes,areas,views }=data.indexedDB.diagrams[0]
        return {value:digest({ name,tables,references,notes,areas,views }),diagram:data.indexedDB.diagramIds[0],href:editor.url()}
      }finally{await editor.close()}
    }finally{await catalog.close()}
  }
  await waitFor(()=>new URL(h.page.url()).pathname.startsWith('/editor/diagrams/'),'ordinary A saved route absent')
  const aDB=await observeDrawdb(h.page)
  const contents=({name,tables,references,notes,areas,views})=>({name,tables,references,notes,areas,views})
  const dataA={value:digest(contents(aDB.indexedDB.diagrams[0])),diagram:aDB.indexedDB.diagramIds[0],href:h.page.url()}
  const dataB=await seed(b)
  assert.equal(dataA.value,dataB.value)
  assert.notEqual(dataA.diagram,dataB.diagram)
  record('distinct ordinary saved app data by version',{versions:artifacts.map(v=>({id:v.id,origin:v.origin,basis:v.basis})),dataA,dataB})
  const expected=new Map([[a.origin,dataA],[b.origin,dataB]])
  const activeDocument=new Map()
  const shell=await context.newPage()
  try {
    const launch=version=>shell.goto(version.origin+'/__inspector-flow/?page=%2Feditor&editor=extension',{waitUntil:'domcontentloaded'})
    await launch(a)
    const frame=shell.frameLocator('#app-preview')
    const page=frame.locator('html')
    const owner=frame.locator(toolbar).first()
    const chooser=shell.getByRole('combobox',{name:'Design version'})
    async function loaded(version){
      await owner.waitFor({timeout:15000})
      await frame.locator('#canvas foreignObject').first().waitFor({timeout:15000})
      await waitFor(async()=>page.evaluate(()=>location.pathname.startsWith('/editor/diagrams/')),'Studio did not open a saved app document')
      const app=await observeDrawdb(frame)
      assert.equal(new URL(app.url).origin,version.origin)
      const documentId=new URL(app.url).pathname.split('/').at(-1)
      const index=app.indexedDB.diagramIds.indexOf(documentId)
      assert.ok(index>=0,'The active diagram is not recorded by the normal app')
      const diagram=app.indexedDB.diagrams[index]
      const contentSha=digest(contents(diagram))
      assert.equal(contentSha,expected.get(version.origin).value)
      const original=activeDocument.get(version.origin)
      if(!original)activeDocument.set(version.origin,documentId)
      return {url:app.url,documentId,initialShellDocument:original??documentId,
        identityRetained:!original||original===documentId,ordinarySeed:expected.get(version.origin).diagram,contentSha}
    }
    async function matchViewport (){
      const frameSize=await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale])
      const shellSize=await actual(shell)
      if(frameSize[0]!==1280||frameSize[1]!==900)await shell.setViewportSize({width:shellSize[0]+1280-frameSize[0],height:shellSize[1]+900-frameSize[1]})
      const corrected=await page.evaluate(()=>[innerWidth,innerHeight,devicePixelRatio,visualViewport.scale])
      assert.deepEqual(corrected,[1280,900,1,1])
      return {first:frameSize,corrected}
    }
    async function attach(){
      if(await shell.locator('#app-preview').getAttribute('data-inspector-document'))return
      const cdp=await context.browser().newBrowserCDPSession()
      try{
        const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab'}]})
        const tab=targetInfos.find(item=>item.url===shell.url())
        assert.ok(tab)
        await cdp.send('Extensions.triggerAction',{id:extensionId,targetId:tab.targetId})
      }finally{await cdp.detach()}
      await shell.waitForFunction(()=>document.querySelector('#app-preview')?.dataset.inspectorDocument,null,{timeout:10000})
    }
    function helper(version){
      return run(process.execPath,[join(repo,'local-helper.mjs'),join(studioDir,'helper'),'handoff',String(version.port)],
        {env:{...process.env,INSPECTOR_HELPER_PORT:String(studio.helperPort)}}).then(result=>JSON.parse(result.stdout))
    }
    async function active(version, stage){
      const app=await loaded(version)
      await attach()
      const geometry=await matchViewport()
      const toolbarData=await read(owner,'border-radius')
      record(stage,{artifact:version.id,origin:version.origin,app,geometry,toolbar:toolbarData,
        peer:await read(frame.locator(appPeer),'border-radius'),journal:await helper(version)})
      return toolbarData
    }
    async function edit(version,radius){
      await active(version,'variant '+version.id+' admitted')
      const p=installedControls(shell,worker).panel
      const point=await directPoint(owner)
      await owner.click({modifiers:['Meta'],position:point})
      await p('#design-tab')
      await matchViewport()
      await p('#control-border-radius')
      await shell.keyboard.press('Control+a')
      await shell.keyboard.type(String(radius))
      await shell.keyboard.press('Enter')
      await waitFor(async()=>(await helper(version)).operations.some(op=>op.changes.some(change=>change.requested===radius+'px')),'variant save did not acknowledge')
      await active(version,'variant '+version.id+' saved '+radius)
    }
    async function go(version,stage){
      const waited=shell.waitForURL(url=>url.origin===version.origin,{timeout:12000})
      await chooser.selectOption(version.origin)
      await waited
      return active(version,stage)
    }
    await edit(a,14)
    await go(b,'normal A to B before B edit')
    await edit(b,18)
    await go(a,'normal B to A return')
    await shell.reload({waitUntil:'domcontentloaded'})
    await active(a,'ordinary A reload')
    await go(b,'normal A to B return')
    await shell.reload({waitUntil:'domcontentloaded'})
    await active(b,'ordinary B reload')
    const file=frame.getByText('File',{exact:true}).first()
    await file.click()
    await frame.getByText('Save as template',{exact:true}).waitFor()
    await shell.keyboard.press('Escape')
    record('ordinary File interaction',{dismissed:!(await frame.getByText('Save as template',{exact:true}).isVisible())})
    const prior=await helper(b)
    const keep=await run(process.execPath,[join(repo,'scripts/keep-studio.mjs'),b.directory],{cwd:repo})
      .then(output=>({stdout:output.stdout}),error=>({stderr:error.stderr}))
    record('normal keep-B boundary',{keep,prior,current:await helper(b),
      actualSource:(await run('git',['status','--porcelain'],{cwd:b.app})).stdout.trim()})
  }finally{await shell.close()}
}
