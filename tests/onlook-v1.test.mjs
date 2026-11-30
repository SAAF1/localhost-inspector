import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareOnlook, planOnlookRadius, removeOnlookPreparation } from '../integrations/onlook-v1/index.mjs'

const file = 'src/App.tsx'
const text = `export function App({items}) {
  return items.map(item => <section key={item.id} className='rounded-lg  border hover:bg-blue-300'>
    <div className={item.ready ? 'rounded-md' : 'rounded-lg'} />
    <div className='rounded-lg dark:rounded-sm' />
    <input {...item.props} className='rounded-lg' />
  </section>)
}
`

function change(owner) {
  return { prepared: owner, property: 'border-radius', requested: '23px', target: { tag: owner.tag } }
}

test('Onlook indexes one authored intrinsic opening and preserves source outside one radius token', () => {
  const prepared = prepareOnlook(text, file)
  const [owner, ...refusals] = prepared.map
  assert.equal(prepared.map.length, 4)
  assert.equal(owner.supported, true)
  assert.ok(refusals.every(row => !row.supported))
  assert.equal(new Set(prepared.map.map(item => item.site)).size, 4)
  assert.equal(removeOnlookPreparation(prepared.text), text)
  assert.deepEqual(prepareOnlook(text, file), prepared)

  const written = planOnlookRadius(prepared.text, change(owner))
  assert.equal(written.afterClass, 'rounded-[23px]')
  assert.equal(removeOnlookPreparation(written.generated), text.replace('rounded-lg  border', 'rounded-[23px]  border'))
  assert.throws(() => planOnlookRadius(prepared.text + '// Concurrent unrelated change\n', change(owner)), /source basis changed/)
  assert.throws(() => planOnlookRadius(prepared.text.replace("className='rounded-lg  border hover:bg-blue-300'", "className={cn('rounded-lg')}"), change(owner)), /literal radius class/)
  refusals.forEach(row => assert.throws(() => planOnlookRadius(prepared.text, change(row)), /literal radius class/))
})
