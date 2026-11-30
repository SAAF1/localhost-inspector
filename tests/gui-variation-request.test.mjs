import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { checkSourceResponse, readGenerationIntent, sourceRequest } from '../scripts/flow/gui-variation-request.mjs'

const setId = 'v-example'
const owner = 'src/routes/(public)/Notice.tsx'
const source = 'export function Notice() { return <aside>Reminder</aside> }'
const prepared = `const set = '${setId}'
const options = ['original', 'bordered', 'muted']
window.addEventListener('gui:variation', () => {})
export function Notice() {
  const saved = localStorage.getItem('gui:variation:' + set)
  const choice = options.includes(saved) ? saved : 'original'
  return <aside data-gui-variation={set} data-gui-variant={choice}>Reminder</aside>
}`
const userRequest = 'Compare a bordered notice with a muted notice.'
const selection = { route: '/board/12?tab=notes', frame: 'notes', generation: 'live-generation',
  target: { tag: 'aside', text: 'Reminder' } }
const candidateBasis = { version: 1, digest: 'candidate-digest' }
const record = { appRoot: '/tmp/proposal/app' }

function generation() {
  const intent = readGenerationIntent({ request: userRequest, selection })
  const alternatives = { setId, ...intent }
  const request = sourceRequest({ kind: 'generate', record, candidateBasis, alternatives })
  const response = { requestId: request.requestId, requestHash: request.requestHash,
    owner: { path: owner, anchor: '<aside>Reminder</aside>', consumers: 'Used by each notice in the board.' },
    choices: [{ id: 'bordered', name: 'Bordered' }, { id: 'muted', name: 'Muted' }],
    patch: { path: owner, before: source, after: prepared },
  }
  return { request, response, alternatives: { ...alternatives, request } }
}

test('a source request binds the actual intent, serving root, selection and submitted IDs', () => {
  const { request, response, alternatives } = generation()
  const { requestHash, ...body } = request
  assert.equal(createHash('sha256').update(JSON.stringify(body)).digest('hex'), requestHash)
  assert.deepEqual(request.context.selection, selection)
  assert.equal(request.userRequest, userRequest)
  assert.equal(request.authoritativeSourceRoot, record.appRoot)
  assert.equal(request.candidateBasis, candidateBasis)
  assert.ok(request.instructions.some(text => text.includes('gui:variation:' + setId)))
  assert.deepEqual(checkSourceResponse(alternatives, response).choices.map(item => item.id), ['original', 'bordered', 'muted'])
})

test('an expired response, narrowed owner hint, malformed marker, and invalid shared source are refused', () => {
  const { response, alternatives } = generation()
  assert.throws(() => checkSourceResponse(alternatives, { ...response, requestHash: 'old' }), /expired/)
  assert.throws(() => checkSourceResponse(alternatives, { ...response,
    patch: { ...response.patch, after: prepared.replace('data-gui-variant', 'data-other') } }), /render markers/)
  assert.throws(() => checkSourceResponse(alternatives, { ...response,
    patch: { ...response.patch, after: prepared + '\nconst incomplete =' } }), /does not parse/)
  assert.throws(() => checkSourceResponse(alternatives, { ...response, choices: [response.choices[0], response.choices[0]] }), /distinct/)
  const selected = { ...selection, authoredOwner: { file: 'src/Other.tsx' } }
  const different = { ...alternatives, ...readGenerationIntent({ request: userRequest, selection: selected }) }
  const request = sourceRequest({ kind: 'generate', record, candidateBasis, alternatives: different })
  assert.throws(() => checkSourceResponse({ ...different, request }, { ...response, requestId: request.requestId, requestHash: request.requestHash }), /authored owner/)
})

test('Keep names the exact chosen option, retains the original intent, and only accepts its owner file', () => {
  const initial = generation()
  const alternatives = { ...initial.alternatives, owner: initial.response.owner, chosen: initial.response.choices[1],
    supersedesRequestId: initial.request.requestId }
  const request = sourceRequest({ kind: 'keep', record, candidateBasis, alternatives })
  assert.deepEqual(request.context.chosen, { id: 'muted', name: 'Muted' })
  assert.equal(request.userRequest, userRequest)
  assert.equal(request.context.supersedesRequestId, initial.request.requestId)
  const result = { requestId: request.requestId, requestHash: request.requestHash,
    patch: { path: owner, before: prepared, after: source.replace('<aside>', '<aside className="muted">') } }
  assert.deepEqual(checkSourceResponse({ ...alternatives, request }, result), { patch: result.patch })
  assert.throws(() => checkSourceResponse({ ...alternatives, request }, { ...result,
    patch: { ...result.patch, path: 'src/Other.tsx' } }), /registered source file/)
})
