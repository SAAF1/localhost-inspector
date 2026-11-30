import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commitTree, directoryId, git, inside } from './proposal-source.mjs'

const metadata = directory => join(directory, 'proposal.json')
const json = file => JSON.parse(readFileSync(file, 'utf8'))

export function saveProposal(directory, record, beforePublish) {
  const file = metadata(directory)
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temp, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    beforePublish?.()
    renameSync(temp, file)
  } finally { rmSync(temp, { force: true }) }
}

export function readProposalRecord(directory) {
  directory = realpathSync(directory)
  const record = json(metadata(directory))
  const { sourceRoot, appRoot, basis, refreshedFrom } = record
  if (appRoot !== join(directory, 'app') || realpathSync(appRoot) !== appRoot ||
      realpathSync(sourceRoot) !== sourceRoot || inside(sourceRoot, directory) ||
      git(appRoot, ['config', '--local', 'inspector.sourceRoot']).toString().trimEnd() !== sourceRoot ||
      git(appRoot, ['config', '--local', 'inspector.sourceDirectory']).toString().trim() !== directoryId(sourceRoot) ||
      git(appRoot, ['rev-parse', 'refs/inspector/basis']).toString().trim() !== basis) {
    throw Error('The proposal origin or starting version has changed.')
  }
  if (record.authorityVersion === 1 && refreshedFrom) {
    const predecessor = json(metadata(refreshedFrom.proposalDir))
    if (predecessor.sourceRoot !== sourceRoot || predecessor.basis !== refreshedFrom.basis ||
      predecessor.successor?.proposalDir !== directory || predecessor.successor.basis !== basis) {
      throw Error('The refreshed proposal is awaiting its predecessor link.')
    }
  }
  return record
}

export function keepProposalCheckpoint(record, tree, description) {
  const checkpoint = commitTree(record.appRoot, tree, record.basis, description)
  git(record.appRoot, ['update-ref', 'refs/inspector/checkpoints/' + checkpoint, checkpoint])
  return checkpoint
}

export function checkpointTree(record, checkpoint) {
  if (typeof checkpoint !== 'string' || !/^[a-f0-9]{40,64}$/.test(checkpoint) ||
    git(record.appRoot, ['rev-parse', 'refs/inspector/checkpoints/' + checkpoint]).toString().trim() !== checkpoint) {
    throw Error('Expected a retained proposal checkpoint.')
  }
  return git(record.appRoot, ['rev-parse', checkpoint + '^{tree}']).toString().trim()
}

export function proposalCheckpointFile(record, checkpoint, path) {
  if (typeof path !== 'string' || !path || path.split('/').some(part => !part || ['.', '..', '.git'].includes(part)) || /[\\\u0000]/.test(path)) {
    throw Error('Expected a relative proposal snapshot file path.')
  }
  const tree = checkpointTree(record, checkpoint)
  return git(record.appRoot, ['show', tree + ':' + path])
}
