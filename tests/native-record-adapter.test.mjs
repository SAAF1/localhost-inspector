import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { recheckPreparedOwners } from '../prepared-requalification.mjs'
import { parseAuthoredJsx } from '../scripts/flow/authored-forwarding.mjs'
import { preparedSites } from '../scripts/flow/prepared-sites.mjs'
import { mappedPreviewSites } from '../scripts/flow/shared-preview-bindings.mjs'
import { buildSourceHandoff } from '../source-handoff.mjs'

const classify = (root, map) => mappedPreviewSites(root, map, { sheets: [] }, new Map(), 'src')
const adapterSource = "export function readKey(record) { return record.ref?.split(':').at(-1) }\n"

async function setup(t, {file, owner, collection, field, tag}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'inspector-native-record-')))
  t.after(() => rm(directory, { recursive:true, force:true }))
  const root = join(directory,'app')
  const dependency = 'src/data.json'
  const adapter = 'src/record-adapter.mjs'
  await mkdir(dirname(join(root,file)), { recursive:true })
  const opening = `<${tag} key={entry.${field}} style={{ padding: '12px 8px 6px 4px' }}>`
  const source = `export function ${owner}({${collection}}) { return <main>{${collection}.map(entry => (
    ${opening}{entry.label}</${tag}>
  ))}<${tag}>Independent lookalike</${tag}></main> }`
  await Promise.all([
    writeFile(join(root,file),source),
    writeFile(join(root,dependency),'[]'),
    writeFile(join(root,adapter),adapterSource),
  ])
  const spec = { id:'native-example', scope:'selected', host:{file,owner,opening}, properties:['padding-top'],
    record:{collection,field,dependencies:[dependency],adapter:{version:1,file:adapter}} }
  return {directory,root,file,adapter,dependency,source, spec,map:{version:1,bindings:[spec]} }
}

async function compile(fixture, manifest, {authoredUseSchema = 2, ssr = false} = {}) {
  const file = join(fixture.directory,'prepared.json')
  await writeFile(file,JSON.stringify(manifest))
  const plugin = preparedSites(fixture.root,file,{authoredUseSchema})
  return plugin.transform.handler.call({resolve:async (path, importer) => ({id:resolve(dirname(importer),path)})},
    fixture.source,join(fixture.root,fixture.file),{ssr})
}

test('native mapped adapter uses source-verified identity and enters the existing pending handoff', async t => {
  const fixture = await setup(t,{file:'src/Queue.jsx',owner:'Queue',collection:'jobs',field:'ticket',tag:'article'})
  const {root,file,map,spec,adapter,dependency} = fixture
  const unmapped = structuredClone(map)
  delete unmapped.bindings[0].record.adapter
  assert.throws(() => classify(root,unmapped),/forwarded record/)

  const sites = classify(root,map)
  const digest = createHash('sha256').update(adapterSource).digest('hex')
  assert.deepEqual(sites[0].mapping.record.adapter,{version:1,file:adapter,digest})
  assert.deepEqual(sites[0].dependencies,[adapter,dependency])
  const manifest = {sites,namespace:'test-queue',panelBindings:true,bindingMap:map}
  const output = await compile(fixture,manifest)
  parseAuthoredJsx(output.code)
  assert.match(output.code,/import\("\.\/record-adapter\.mjs"\)/)
  assert.match(output.code,/__liNativeRecordKey\("[^"\n]+",jobs,entry,"ticket",__liNativeRecordReader0\)/)
  assert.equal([...output.code.matchAll(/data-li-prepared-instance=/g)].length,1)
  const rev = output.code.match(/__liReport\(\{"mapped-native-example":"([a-f0-9]{64})"/)?.[1]
  assert.ok(rev)
  for (const options of [{authoredUseSchema:0},{ssr:true}])
    assert.doesNotMatch((await compile(fixture,manifest,options))?.code ?? '',/record-adapter\.mjs/)
  assert.doesNotMatch((await compile(fixture,{...manifest,bindingMap:undefined}))?.code ?? '',/record-adapter\.mjs/)

  const binding = {id:'candidate',origin:'http://localhost:3000',source:root,authoredUse:{directory:fixture.directory}}
  const journal = {revision:1,edits:[{id:'edit',route:'/',target:{tag:'article'},intent:'selected occurrence only',
    property:'padding-top',requested:'24px',prepared:{site:sites[0].id,file,revision:rev,mapping:'selected',instance:'"job-42"'}}]}
  const exportHandoff = async () => {
    const handoff = buildSourceHandoff(binding,journal)
    await recheckPreparedOwners(binding,handoff.operations,async () => manifest)
    return handoff.operations[0]
  }
  const operation = await exportHandoff()
  assert.equal(operation.status,'pending')
  assert.equal(operation.scope,'selected-record')
  assert.deepEqual(operation.previewScope.host,spec.host)
  assert.equal(operation.previewScope.record.key,'job-42')
  assert.deepEqual(operation.previewScope.record.adapter,{version:1,file:adapter,digest})

  await writeFile(join(root,dependency),'["changed"]')
  assert.equal((await exportHandoff()).status,'blocked')
  await writeFile(join(root,dependency),'[]')
  await writeFile(join(root,adapter),"throw Error('Adapter initialization failed')\n")
  const stale = await exportHandoff()
  assert.equal(stale.status,'blocked')
  assert.equal(stale.reason,'reviewed-binding-source-changed')
  assert.doesNotMatch((await compile(fixture,manifest)).code,/record-adapter\.mjs/)
  const changed = {...manifest,sites:classify(root,map)}
  assert.match((await compile(fixture,changed)).code,/\(\) => import\("\.\/record-adapter\.mjs"\)/)
})

test('a different native use qualifies with its actual collection and key only', async t => {
  const fixture = await setup(t,{file:'src/inbox/Notices.jsx',owner:'Notices',collection:'notices',field:'sequence',tag:'li'})
  const {root,map,spec,adapter,directory} = fixture
  const sites = classify(root,map)
  const manifest = {sites,namespace:'test-inbox',panelBindings:true,bindingMap:map}
  const output = await compile(fixture,manifest)
  assert.match(output.code,/import\("\.\.\/record-adapter\.mjs"\)/)
  assert.match(output.code,/__liNativeRecordKey\("[^"\n]+",notices,entry,"sequence",__liNativeRecordReader0\)/)
  const qualify = updated => classify(root,{...map,bindings:[{...spec,...updated}]})
  assert.throws(() => qualify({record:{...spec.record,collection:'other'}}),/directly keyed/)
  assert.throws(() => qualify({record:{...spec.record,field:'label'}}),/directly keyed/)
  assert.throws(() => qualify({scope:'shared'}),/record binding/)
  assert.throws(() => qualify({record:{...spec.record,adapter:{version:2,file:adapter}}}),/local module/)
  assert.throws(() => qualify({record:{...spec.record,adapter:{version:1,file:'../elsewhere.mjs'}}}),/local module/)
  const outside = join(directory,'elsewhere.mjs')
  await writeFile(outside,adapterSource)
  await symlink(outside,join(root,'src/linked.mjs'))
  assert.throws(() => qualify({record:{...spec.record,adapter:{version:1,file:'src/linked.mjs'}}}),/working copy/)
  await writeFile(join(root,adapter),"export { readKey } from './another.mjs'\n")
  assert.throws(() => classify(root,map),/standalone module/)
})

test('the existing forwarded-record binding qualifies without a project adapter', async t => {
  const fixture = await setup(t,{file:'src/Queue.jsx',owner:'Queue',collection:'jobs',field:'ticket',tag:'article'})
  const host = {file:'src/Job.jsx',owner:'Job',opening:"<article style={{ padding: '12px 8px 6px 4px' }}>"}
  const invocation = {file:fixture.file,owner:'Queue',opening:'<Job key={entry.ticket} item={entry} />'}
  const app = `import Job from './Job.jsx'; export function Queue({jobs}) {
    return <main>{jobs.map(entry => ${invocation.opening})}</main>
  }`
  await Promise.all([
    writeFile(join(fixture.root,host.file),`export default function Job({item}){return ${host.opening}{item.label}</article>}`),
    writeFile(join(fixture.root,invocation.file),app),
  ])
  const map = {version:1,bindings:[{...fixture.spec,host,invocation,
    record:{collection:'jobs',field:'ticket',prop:'item',dependencies:[invocation.file]}}]}
  const resolved = new Map([[JSON.stringify([invocation.file,'./Job.jsx']),host.file]])
  const [site] = mappedPreviewSites(fixture.root,map,{sheets:[]},resolved,'src')
  assert.equal(site.mapping.record.adapter,undefined)
  assert.equal(site.mapping.record.prop,'item')
  assert.equal(site.mapping.invocation.component,host.file)
  const output = await compile({...fixture,source:app},{sites:[site],namespace:'test-original-map',panelBindings:true,bindingMap:map})
  assert.match(output.code,/__liPreviewPlacement=\{__liMappedRecord\(/)
  assert.doesNotMatch(output.code,/usePreparedRecordAdapter/)
})

test('browser identity projection requires adapter output to match one real authored record', async () => {
  const original = globalThis.document
  globalThis.document = {addEventListener() {}}
  let mappedNativeRecordKey
  try { ({mappedNativeRecordKey} = await import('../integrations/prepared-registry.mjs')) }
  finally { globalThis.document = original }
  const one = {ticket:'A',ref:'local:A'}, two = {ticket:'B',ref:'foreign:B'}
  const readKey = record => record.ref.startsWith('local:') ? record.ref.slice('local:'.length) : undefined
  const id = (records,record,reader = readKey) => mappedNativeRecordKey('site',records,record,'ticket',reader)
  assert.equal(id([one,two],one),'"A"')
  assert.equal(id([two,one],one),'"A"')
  assert.equal(id([one,two],two),undefined)
  assert.equal(id([one,two],one,() => 'B'),undefined)
  assert.equal(id([one,two],one,null),undefined)
  assert.equal(id([one,two],one,() => { throw Error('Declined') }),undefined)
  assert.equal(id([two],one),undefined)
  assert.equal(id([one,{...one}],one),undefined)
  assert.equal(id([one,one],one),undefined)
  const numeric = {ticket:41,ref:'local:41'}
  assert.equal(id([numeric],numeric,() => 41),'41')
  assert.equal(id([numeric,{ticket:'41'}],numeric,() => 41),undefined)
})
