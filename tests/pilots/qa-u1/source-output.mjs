import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { observeDrawdb } from '../control-prep/app-state.mjs'
import { availablePort, waitFor } from '../durable/native-queue-host.mjs'

const exec = promisify(execFile)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const title = 'Blog database schema'
const custom = 'QA Design Baseline'
const api = 'https://github.com/SAAF1/localhost-inspector.git'
const branch = 'refs/heads/experiment/preview-frameworks-20261130-r01/qa-b1-d01-source-response'
const responsePath = 'tests/pilots/qa-u1/source-response.patch'

async function awaitPatch(gate, evidence) {
  const response = join(evidence, 'source-response.patch')
  const responseGit = join(gate, 'source-response-repo')
  await mkdir(responseGit)
  await exec('git',['init','-q',responseGit])
  const deadline = Date.now() + 8 * 60 * 1000
  let scannedCommit
  while (Date.now() < deadline) {
    const { stdout:found } = await exec('git',['ls-remote',api,branch],{timeout:8000}).catch(()=>({stdout:''}))
    if (found.trim()) {
      const [commit] = found.trim().split(/\s+/,1)
      if (commit === scannedCommit) {
        await delay(4500)
        continue
      }
      const options = {cwd:responseGit,timeout:12000}
      await exec('git',['fetch','--depth=1','-q',api,commit],options)
      const { stdout:patch } = await exec('git',['show',commit+':'+responsePath],options).catch(()=>({stdout:''}))
      scannedCommit=commit
      if (patch.startsWith('diff --git ') && patch.length < 100000) {
        await writeFile(response,patch)
        return {commit,path:response,sha256:sha(patch)}
      }
    }
    await delay(4500)
  }
  throw Error('No source response was published during the bounded hold')
}

async function ordinaryRead(base,evidence) {
  const browser = await chromium.launch({channel:'chromium',chromiumSandbox:true,headless:true})
  try {
    const context = await browser.newContext({viewport:{width:1280,height:900},deviceScaleFactor:1,locale:'en-US',timezoneId:'UTC'})
    const page = await context.newPage()
    await page.goto(base+'/templates',{waitUntil:'domcontentloaded'})
    const titleLocator = page.getByText(title,{exact:true})
    await titleLocator.waitFor()
    const selector='.grid > div:visible'
    const read = () => page.locator(selector).evaluateAll(nodes=>{
      const properties=['borderTopLeftRadius','borderTopRightRadius','borderBottomRightRadius','borderBottomLeftRadius']
      const box=n=>properties.map(key=>getComputedStyle(n)[key])
      return nodes.flatMap(n=>{
        const name=n.querySelector('.text-lg.font-bold')?.textContent
        const svg=n.querySelector('svg')
        return name?[{name,radius:box(n),thumbnail:svg?box(svg):null,marker:n.getAttribute('data-inspector-target'),inline:n.style.borderRadius}]:[]
      })
    })
    const environment = await page.locator('html').evaluate(async () => {
      await document.fonts.ready
      return {width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scale:visualViewport.scale,
        editingHost:!!document.querySelector('#localhost-inspector, #app-preview'), scripts:[...document.scripts].map(x=>x.src).filter(Boolean)}
    })
    assert.deepEqual([environment.width,environment.height,environment.dpr,environment.scale],[1280,900,1,1])
    assert.equal(environment.editingHost,false)
    const defaultCards = await read()
    await page.screenshot({path:join(evidence,'source-only-default.png')})
    const [fork] = await Promise.all([context.waitForEvent('page'),titleLocator.locator('..').getByRole('button').click()])
    await fork.locator('#canvas foreignObject').first().waitFor()
    const forkUrl = fork.url()
    assert.equal(new URL(forkUrl).origin,base)
    assert.match(new URL(forkUrl).pathname,/^\/editor\/(?:templates|diagrams)\//)
    const tables=await fork.locator('#canvas foreignObject').allTextContents()
    const file=fork.getByText('File',{exact:true}).first()
    await file.click()
    await fork.getByText('Rename',{exact:true}).click()
    await fork.getByPlaceholder('Name',{exact:true}).last().fill(custom)
    await fork.getByRole('dialog').getByRole('button',{name:/^(ok|confirm|rename|save)$/i}).last().click()
    await file.click()
    await fork.getByText('Save as template',{exact:true}).click()
    const data=await observeDrawdb(fork)
    assert.equal(data.indexedDB.templates.filter(row=>row.title===custom).length,1)
    await writeFile(join(evidence,'source-only-fixture.json'),JSON.stringify(data.indexedDB,null,2))
    await fork.close()
    await page.bringToFront()
    await page.getByText('Your templates',{exact:true}).click()
    await page.getByText(custom,{exact:true}).waitFor()
    const customCards=await read()
    await page.screenshot({path:join(evidence,'source-only-custom.png')})
    return {environment,defaultCards,customCards,forkUrl,tables}
  } finally {
    await browser.close()
  }
}

export async function verifySourceOutput({design,evidence,record,helper,handoff,baseline,customBaseline,services,ports}) {
  const gate=process.env.QA_SOURCE_GATE_DIR
  const request=join(gate,'request')
  await mkdir(request,{recursive:true})
  const final=handoff.operations.find(op=>op.status==='pending' && op.changes.some(c=>c.property==='border-radius'&&c.requested==='14px'))
  assert.ok(final,'No genuine final source-handoff operation')
  await writeFile(join(request,'handoff.json'),JSON.stringify(handoff,null,2)+'\n')
  record('B1/U1/D01/source-handoff-admitted',{project:handoff.project,revision:handoff.revision,operationIds:handoff.operations.map(op=>op.id),finalId:final.id})
  await writeFile(join(gate,'ready'),new Date().toISOString()+'\n')
  const patch=await awaitPatch(gate,evidence)
  if(process.env.QA_EXPECT_RESPONSE_COMMIT) assert.equal(patch.commit,process.env.QA_EXPECT_RESPONSE_COMMIT)
  record('B1/U1/D01/source-response-received',patch)
  const app=design.app
  const args={cwd:app}
  assert.equal((await exec('git',['status','--porcelain'],args)).stdout.trim(),'')
  await exec('git',['apply','--check',patch.path],args)
  await exec('git',['apply',patch.path],args)
  const {stdout:diff}=await exec('git',['diff','--'],args)
  await writeFile(join(evidence,'source-actual.diff'),diff)
  assert.ok(diff.trim(),'No authored source change')
  const build=await exec('npm',['run','build'],{...args,timeout:90000,maxBuffer:5*1024*1024})
  await writeFile(join(evidence,'source-ordinary-build.log'),build.stdout+build.stderr)
  const port=await availablePort()
  ports.push(port)
  const command=[join(app,'node_modules/vite/bin/vite.js'),'preview','--host','127.0.0.1','--port',String(port),'--strictPort']
  const server=services.start('DrawDB fresh ordinary source verification',command,{cwd:app})
  const base='http://127.0.0.1:'+port
  await waitFor(async()=>fetch(base+'/templates').then(res=>res.ok).catch(()=>false),'Fresh ordinary app unavailable')
  record('B1/U1/D01/source-preview-owner',{pid:server.child.pid,cwd:app,port,command:[process.execPath,...command],stop:'kill -TERM -- -'+server.child.pid})
  const [basisBefore]=await helper('verification-basis',String(design.port),'dist')
  const observed=await ordinaryRead(base,evidence)
  const [basisAfter]=await helper('verification-basis',String(design.port),'dist')
  await writeFile(join(evidence,'source-ordinary-observation.json'),JSON.stringify({observed,basisBefore,basisAfter},null,2)+'\n')
  assert.deepEqual(basisAfter,basisBefore,'Source changed during ordinary verification')
  assert.equal(observed.defaultCards.length,6)
  assert.ok(observed.defaultCards.every(card=>card.radius.every(px=>px==='14px')&&!card.marker))
  assert.ok(observed.defaultCards.every(card=>JSON.stringify(card.thumbnail)===JSON.stringify(baseline.find(old=>old.label===card.name)?.thumbnail)))
  const customCard=observed.customCards.find(card=>card.name===custom)
  assert.deepEqual(customCard?.radius,customBaseline?.radius)
  assert.deepEqual(customCard?.thumbnail,customBaseline?.thumbnail)
  assert.ok(observed.tables.some(record=>record.startsWith('users')))
  const [untouched]=await helper('handoff',String(design.port))
  assert.deepEqual(untouched,handoff,'Operation list or provenance changed before source completion')
  const report={projectId:handoff.project.id,revision:handoff.revision,sourceBasis:basisAfter,
    verified:[{id:final.id,summary:'Fresh ordinary production build at 1280×900: all six default cards have four 14px corners, saved custom card and thumbnails retain their original radii, and ordinary Blog fork opens real editors tables.'}]}
  const reportPath=join(evidence,'source-verification-report.json')
  await writeFile(reportPath,JSON.stringify(report,null,2)+'\n')
  const [completion]=await helper('complete',String(design.port),reportPath)
  const [remaining]=await helper('handoff',String(design.port))
  assert.deepEqual(completion.completed.map(item=>item.id),[final.id])
  assert.equal(completion.completed[0].sourceDigest,basisAfter.digest)
  assert.deepEqual(remaining.operations.map(op=>op.id),handoff.operations.filter(op=>op.id!==final.id).map(op=>op.id))
  record('B1/U1/D01/source-accepted',{completion,remaining:remaining.operations.map(op=>op.id),basis:basisAfter.digest,patch})
  await writeFile(join(evidence,'source-completion.json'),JSON.stringify({completion,remaining,basis:basisAfter},null,2)+'\n')
  return {completion,remaining,basis:basisAfter}
}
