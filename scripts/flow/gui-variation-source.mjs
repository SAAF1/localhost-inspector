import { randomUUID } from 'node:crypto'
import { replaceSourceFile, revision, source } from '../../authored-source-file.mjs'
import { completionSourceBasis } from '../../completion-source-basis.mjs'
import { directoryId, git } from '../proposal-source.mjs'
import { keepPrompt, variationChoices } from './gui-variation-protocol.mjs'

const protocol = 'gui:variation'
const temporarySyntax = /gui:variation|data-gui-vari(?:ation|ant)/
const trimmed = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : ''

async function requestBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > 16000) throw Error('The alternatives request is too large.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function createGuiVariationSource(root, stateRoot, origin) {
  const gitText = (...args) => git(root, args).toString('utf8')
  const head = () => gitText('rev-parse', 'HEAD').trim()
  const gitStatus = () => gitText('status', '--porcelain=v1', '--untracked-files=all', '-z', '--', '.')
  const basis = () => completionSourceBasis({ source: root }, stateRoot).digest
  const paths = value => value.split('\0').filter(Boolean)
  let active
  let busy = false

  function requireCurrent(data) {
    if (!active || data.set !== active.set || directoryId(root) !== active.rootId || head() !== active.head) {
      throw Error('The project basis changed. The source files were left in place.')
    }
  }

  function staged(file) {
    return gitText('--literal-pathspecs', 'diff', '--cached', '--name-only', '--', file).length > 0
  }

  async function requirePrepared(data) {
    requireCurrent(data)
    const { file, afterRevision, mode } = active.patch
    const current = await source(root, file)
    if (staged(file) || revision(current.text) !== afterRevision || (current.stat.mode & 0o777) !== mode) {
      throw Error('The alternatives file changed after registration. Cancel and review the source changes.')
    }
  }

  function publicState() {
    if (!active) return null
    const { set, phase, choices, handoff, preparedBasis, patch } = active
    return { set, phase, choices, handoff, preparedBasis, owner: patch?.file }
  }

  async function action(data) {
    if (data.action === 'begin') {
      if (active) throw Error('Finish the current alternatives request first.')
      if (gitStatus()) throw Error('Start from committed application source to give this set a safe discard point.')
      const userRequest = trimmed(data.request, 2000)
      const selection = Object.fromEntries(['route', 'tag', 'text', 'classes'].map(key => [key, trimmed(data.selection?.[key], 200)]))
      if (!userRequest || !selection.route.startsWith('/') || !/^[a-z][a-z0-9-]*$/.test(selection.tag)) {
        throw Error('Select an element in Inspector and describe the alternatives you want.')
      }
      const set = 'v-' + randomUUID().replaceAll('-', '')
      const checkpoint = { head: head(), digest: basis() }
      const handoff = {
        kind: 'generate', userRequest, productContext: { selection, checkpoint, set },
        instructions: [
          'Work in the currently serving application source folder. Use the selection as a clue and find the existing authored owner in source.',
          'Preserve its original behavior and legitimate consumers. Leave unrelated work untouched.',
          'Edit one existing tracked JSX or TSX owner file. Do not stage or commit. Produce exactly two alternatives alongside original.',
          `Read localStorage['${protocol}:${set}'] on render and render original when absent or unknown.`,
          `Rerender on the window CustomEvent('${protocol}', { detail: { set, variant } }) for this set.`,
          `Mark every rendered root with data-gui-variation="${set}" and data-gui-variant equal to the actually rendered ID.`,
          'Return a JSON array of two objects with id and name for Inspector. IDs are lowercase letters, digits and dashes, up to 40; original is implicit.',
        ],
      }
      active = { set, phase: 'request', rootId: directoryId(root), head: checkpoint.head, handoff }
      return publicState()
    }

    requireCurrent(data)
    if (data.action === 'publish' && active.phase === 'request') {
      const choices = variationChoices(data.alternatives)
      const names = paths(gitText('diff', '--no-renames', '--name-only', '--relative', '-z', 'HEAD', '--', '.'))
      if (names.length !== 1 || staged(names[0]) || gitText('ls-files', '--others', '--exclude-standard', '-z', '--', '.')) {
        throw Error('Register a change to one existing, unstaged JSX or TSX owner file.')
      }
      const [file] = names
      const { text, stat } = await source(root, file)
      const prefix = gitText('rev-parse', '--show-prefix').trimEnd()
      const before = gitText('show', 'HEAD:' + prefix + file)
      if (before === text || !text.includes(active.set) || !temporarySyntax.test(text) ||
          gitText('diff', '--summary', 'HEAD', '--', '.')) {
        throw Error('The source change must contain this set’s temporary switch and preserve the file mode.')
      }
      const patch = { file, mode: stat.mode & 0o777, beforeRevision: revision(before), afterRevision: revision(text),
        patch: { start: 0, before, after: text } }
      Object.assign(active, { phase: 'ready', preparedBasis: basis(), choices, patch, handoff: null })
      return publicState()
    }

    if (data.action === 'keep' && active.phase === 'ready') {
      const variant = active.choices.find(choice => choice.id === data.variant)
      if (!variant) throw Error('Choose an alternative that Inspector verified in the app.')
      await requirePrepared(data)
      active.phase = 'keep'
      active.handoff = {
        kind: 'keep', userRequest: keepPrompt(active.set, variant),
        productContext: { set: active.set, variant, generation: active.preparedBasis, checkpoint: basis() },
        instructions: [
          'Keep the design at its existing owner and preserve unrelated work. Edit only the file containing this set.',
          'Remove all temporary event, storage and marker code. Leave the result unstaged and report the change for ordinary source verification.',
        ],
      }
      return publicState()
    }

    if (data.action === 'check-cleanup' && active.phase === 'keep') {
      const { file, afterRevision, mode } = active.patch
      const current = await source(root, file)
      if (staged(file) || revision(current.text) === afterRevision || (current.stat.mode & 0o777) !== mode ||
          current.text.includes(active.set) || temporarySyntax.test(current.text)) {
        throw Error('The saved owner still has temporary code or changed outside the supported source boundary.')
      }
      const receipt = { set: active.set, owner: file, variant: active.handoff.productContext.variant,
        sourceBasis: basis(), sourceRevision: revision(current.text) }
      active = null
      return { cleanup: receipt }
    }

    if (data.action === 'cancel-request' && active.phase === 'request') {
      if (gitStatus()) throw Error('Source work is present. Review it before ending this request.')
      active = null
      return null
    }

    if (data.action === 'discard' && active.phase === 'ready') {
      await requirePrepared(data)
      await replaceSourceFile(root, active.patch, false, () => requirePrepared(data))
      const retired = { set: active.set, owner: active.patch.file, sourceRevision: active.patch.beforeRevision }
      active = null
      return { discarded: retired }
    }

    throw Error('This alternatives action is no longer available.')
  }

  return async (request, response) => {
    const reply = (status, body) => response.writeHead(status, {
      'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    }).end(JSON.stringify(body))
    if (request.method === 'GET') return reply(200, publicState())
    if (request.method !== 'POST' || request.headers.origin !== origin ||
        request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      return reply(403, { error: 'Expected a same-origin Inspector request.' })
    }
    if (busy) return reply(409, { error: 'Another alternatives action is still running.' })
    busy = true
    try { reply(200, await action(await requestBody(request))) }
    catch (error) { reply(409, { error: error.message }) }
    finally { busy = false }
  }
}
