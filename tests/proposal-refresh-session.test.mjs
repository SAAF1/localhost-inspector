import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createProposal, readProposal, refreshProposal } from '../scripts/proposal.mjs'
import { git } from '../scripts/proposal-source.mjs'
import { saveProposal } from '../scripts/proposal-record.mjs'
import { activeProposal, publishProposalLink, requestedRefreshContext, savedSession, writeSession } from '../scripts/flow/proposal-refresh-session.mjs'
import { proposalRefreshSession } from '../scripts/flow/proposal-refresh.mjs'

const origin = 'http://127.0.0.1:5611'
const first = 'http://127.0.0.1:5612'
const successor = 'http://127.0.0.1:5613'

test('cold refresh reopens the linked checkout and carries the selected route and choice', async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'studio-refresh-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const source = join(temp, 'original')
  const earlier = join(temp, 'earlier')
  const later = join(temp, 'later')
  const state = join(temp, 'helper')
  const developer = join(temp, 'developer')
  mkdirSync(source)
  mkdirSync(state)
  function commit(root, message) {
    git(root, ['-c', 'user.name=Design Studio', '-c', 'user.email=test@example.invalid', 'commit', '-am', message, '-q'])
  }
  const load = (root, file) => readFileSync(join(root, file), 'utf8')
  const write = (root, file, value) => writeFileSync(join(root, file), value)
  git(source, ['init', '-q'])
  write(source, 'heading.txt', 'Earlier heading\n')
  write(source, 'control.js', 'export const radius = 6\n')
  git(source, ['add', '.'])
  commit(source, 'Starting app')
  git(temp, ['clone', '-q', source, developer])
  const initial = createProposal(source, earlier)
  write(initial.appRoot, 'control.js', 'export const radius = 14\n')
  const alternatives = { setId: 'same-set', requestId: 'same-request', choices: [{ id: 'original' }, { id: 'b' }] }
  saveProposal(earlier, { ...initial, alternatives })
  const map = { origin, frames: [{ id: 'orders', route: '/orders' }] }
  const choice = { setId: 'same-set', choiceId: 'b' }
  const view = { frame: 'orders', page: '/orders?status=open', expanded: true, choice }
  const context = requestedRefreshContext(map, readProposal(earlier), view)
  assert.deepEqual(context.choice, choice)
  assert.equal(context.page, view.page)
  assert.throws(() => requestedRefreshContext(map, initial, { ...view, page: '//outside.test/orders' }), /original app/)
  assert.equal(requestedRefreshContext(map, readProposal(earlier), { ...view, choice: { ...choice, setId: 'different-set' } }).choice, undefined)
  const binding = { id: 'first-binding', origin: first, source: initial.appRoot }
  write(state, 'bindings.json', JSON.stringify({ [first]: binding }))
  await writeSession(earlier, { port: '5612', state, binding: binding.id, context }, true)
  const link = join(temp, 'proposal-preview.json')
  await publishProposalLink(link, { originalOrigin: origin, proposalOrigin: first, context }, [])

  write(developer, 'heading.txt', 'Incoming developer heading\n')
  commit(developer, 'Change the heading')
  git(source, ['pull', '--ff-only', developer, 'HEAD'])
  assert.equal(load(initial.appRoot, 'heading.txt'), 'Earlier heading\n')
  const refreshed = await refreshProposal(earlier, later)
  assert.equal(activeProposal(earlier).directory, later)
  assert.deepEqual(activeProposal(earlier).prior, [earlier])
  assert.equal(readProposal(earlier).status, 'superseded')
  assert.equal(refreshed.alternatives.setId, alternatives.setId)
  assert.equal(refreshed.alternatives.requestId, alternatives.requestId)
  assert.equal(load(refreshed.appRoot, 'control.js'), 'export const radius = 14\n')
  assert.equal(load(refreshed.appRoot, 'heading.txt'), 'Incoming developer heading\n')
  assert.equal(savedSession(later), undefined, 'the source refresh does not start a candidate process')
  await writeSession(later, { port: '5613', state, binding: 'successor-binding', context: refreshed.context }, true)
  assert.deepEqual(proposalRefreshSession(later), { choice })
  await assert.rejects(publishProposalLink(link, { originalOrigin: origin, proposalOrigin: successor, context }, []), /already linked/)
  await publishProposalLink(link, { originalOrigin: origin, proposalOrigin: successor, context: refreshed.context }, [first])
  assert.equal(JSON.parse(load(temp, 'proposal-preview.json')).proposalOrigin, successor)
  assert.equal(savedSession(earlier).binding, binding.id)
})
