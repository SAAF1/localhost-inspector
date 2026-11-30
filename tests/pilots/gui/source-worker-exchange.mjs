import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { VARIATION_ID, variationChoices } from '../../../scripts/flow/gui-variation-protocol.mjs'

const digest = data => createHash('sha256').update(data).digest('hex')
const git = (cwd, args, input) => execFileSync('git', args, {
  cwd, input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 10000,
  maxBuffer: 64000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
}).toString('utf8')

export function applySourceWorkerPatch(app, patch) {
  if (!patch || Buffer.byteLength(patch) > 60000) throw Error('Expected a bounded source patch.')
  const prefix = git(app, ['rev-parse', '--show-prefix']).trimEnd()
  const match = /^(\d+)\t(\d+)\t([^\0\n\r\t]+)\0$/.exec(git(app, ['apply', '--numstat', '-z', '-'], patch))
  const file = match?.[3]?.startsWith(prefix) ? match[3].slice(prefix.length) : null
  if (!file || isAbsolute(file) || !/\.[jt]sx$/.test(file)) {
    throw Error('The source response must patch one existing JSX or TSX owner file.')
  }
  git(app, ['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', file])
  git(app, ['apply', '--check', '-'], patch)
  git(app, ['apply', '-'], patch)
  return file
}

export async function createSourceWorkerExchange(app, evidence, record, env = process.env) {
  const local = env.A5_SOURCE_RESPONSES
  const ref = env.A5_SOURCE_RESPONSE_REF
  const remote = env.A5_SOURCE_RESPONSE_REMOTE
  if (Boolean(local) === Boolean(ref) || Boolean(ref) !== Boolean(remote)) {
    throw Error('Provide A5_SOURCE_RESPONSES or a read-only Git remote and ref together.')
  }
  if (ref && !ref.startsWith('refs/heads/experiment/')) throw Error('Use an experiment ref for source responses.')
  const storage = join(evidence, 'response-checkout')
  if (ref) {
    await mkdir(storage)
    git(storage, ['init', '--bare', '-q'])
    git(storage, ['check-ref-format', ref])
  }

  async function readResponse(set, kind) {
    const stem = join('responses', set, kind)
    if (local) {
      const raw = await Promise.all([readFile(join(resolve(local), stem + '.json'), 'utf8'),
        readFile(join(resolve(local), stem + '.diff'), 'utf8')]).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      return raw && { raw, commit: null }
    }
    try {
      git(storage, ['fetch', '--quiet', '--no-tags', '--', remote, ref])
      const commit = git(storage, ['rev-parse', 'FETCH_HEAD']).trim()
      const raw = [git(storage, ['show', commit + ':' + stem + '.json']), git(storage, ['show', commit + ':' + stem + '.diff'])]
      return { raw, commit }
    } catch (error) {
      if (error.status === 128) return null
      throw error
    }
  }

  return async handoff => {
    const { kind, productContext: { set } } = handoff
    if (!VARIATION_ID.test(set) || !['generate', 'keep'].includes(kind)) throw Error('Unexpected source request identity.')
    const request = JSON.stringify(handoff, null, 2)
    const requestSha256 = digest(request)
    const requestFile = join(evidence, kind + '-request.json')
    await writeFile(requestFile + '.tmp', request)
    await rename(requestFile + '.tmp', requestFile)
    record('waiting for source worker', { kind, set, requestSha256, horizonMs: 300000 })
    const stop = performance.now() + 300000
    let received
    while (performance.now() <= stop) {
      const response = await readResponse(set, kind)
      if (performance.now() > stop) break
      if (response) {
        received = response
        break
      }
      await delay(Math.min(4500, Math.max(0, stop - performance.now())))
    }
    if (!received) throw Error('Source work did not return before its five-minute observation horizon.')
    const [rawReceipt, patch] = received.raw
    const receipt = JSON.parse(rawReceipt)
    if (receipt.set !== set || receipt.kind !== kind || receipt.requestSha256 !== requestSha256 || receipt.patchSha256 !== digest(patch)) {
      throw Error('The source response does not match this exact request and patch.')
    }
    const alternatives = kind === 'generate' ? variationChoices(receipt.variants).slice(1) : undefined
    await writeFile(join(evidence, kind + '-response.json'), rawReceipt)
    await writeFile(join(evidence, kind + '-response.diff'), patch)
    const file = applySourceWorkerPatch(app, patch)
    record('exact source worker patch applied', { kind, set, requestSha256, patchSha256: receipt.patchSha256,
      responseCommit: received.commit, file })
    return alternatives
  }
}
