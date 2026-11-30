import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { proposalCheckpointFile } from './proposal-record.mjs'
import { git, validatePath } from './proposal-source.mjs'

export function refreshOwnerCheckpoint(phase) {
  if (phase === 'ready' || phase === 'keeping') return 'prepared'
  if (phase === 'awaiting-candidate-verification' || phase === 'recovered') return 'cleaned'
}

export function requireAlternativesOwner(record, checkpoint, { root = record.appRoot, tree } = {}) {
  const { owner, checkpoints } = record.alternatives ?? {}
  try {
    const path = owner?.path
    const expected = proposalCheckpointFile(record, checkpoints?.[checkpoint], path)
    if (tree) {
      const mode = git(record.appRoot, ['ls-tree', tree, '--', ':(literal)' + path]).toString()
      if (/^100[67]/.test(mode) && expected.equals(git(record.appRoot, ['show', tree + ':' + path]))) return
    } else {
      const file = join(root, path)
      if (validatePath(root, path)?.isFile() && realpathSync(file) === file && expected.equals(readFileSync(file))) return
    }
  } catch (error) {
    if (error.status !== 128 && !['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw error
  }
  throw Object.assign(Error('The alternatives owner differs from its retained ' + checkpoint +
    ' source. Reconcile the owner before continuing this same alternatives set.'), { code: 'STALE_SOURCE' })
}
