import { authoringGuidance } from './flow/authoring-guidance.mjs'
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyMergedChanges, candidateFiles, commitTree, directoryId, files, git, inside, snapshot, validatePath } from './proposal-source.mjs'
import { refreshOwnerCheckpoint, requireAlternativesOwner } from './proposal-owner.mjs'
import { checkRefresh } from './proposal-journal.mjs'
import { readProposalRecord, saveProposal } from './proposal-record.mjs'
import { currentSourceBasis, withSourceLock } from '../source-verification.mjs'
import { acceptProposal, applyProposal, proposalVerificationBasis, readProposal, recoverUnacceptedProposal } from './proposal-authority.mjs'

export { acceptProposal, applyProposal, proposalVerificationBasis, readProposal, recoverUnacceptedProposal }
export { readProposalSnapshot, recoverProposalCandidate, updateProposalAlternatives } from './proposal-alternatives.mjs'

function installedDependencies(sourceRoot) {
  const repoRoot = realpathSync(git(sourceRoot, ['rev-parse', '--show-toplevel']).toString().trimEnd())
  let directory = sourceRoot
  while (inside(repoRoot, directory)) {
    const dependencies = join(directory, 'node_modules')
    if (existsSync(dependencies)) return dependencies
    if (directory === repoRoot) break
    directory = dirname(directory)
  }
}

function initializeProposal(sourceRoot, proposalDir, publish) {
  sourceRoot = realpathSync(sourceRoot)
  proposalDir = join(realpathSync(dirname(resolve(proposalDir))), basename(resolve(proposalDir)))
  if (inside(sourceRoot, proposalDir)) throw Error('Choose a proposal directory outside the source working copy.')
  if (git(sourceRoot, ['rev-parse', '--is-inside-work-tree']).toString().trim() !== 'true') throw Error('Expected a Git working copy.')
  const names = files(sourceRoot)
  mkdirSync(proposalDir, { mode: 0o700 })
  const appRoot = join(proposalDir, 'app')
  try {
    mkdirSync(appRoot)
    git(appRoot, ['init', '--quiet'])
    git(appRoot, ['config', 'inspector.sourceRoot', sourceRoot])
    git(appRoot, ['config', 'inspector.sourceDirectory', directoryId(sourceRoot)])
    writeFileSync(join(appRoot, '.git/info/exclude'), '\n/node_modules/\n/node_modules\n', { flag: 'a' })
    for (const name of names) {
      const stat = validatePath(sourceRoot, name)
      if (!stat) continue
      const src = join(sourceRoot, name)
      const dest = join(appRoot, name)
      mkdirSync(dirname(dest), { recursive: true })
      if (stat.isSymbolicLink()) symlinkSync(readlinkSync(src), dest)
      else {
        copyFileSync(src, dest)
        chmodSync(dest, stat.mode & 0o777)
      }
    }
    const tree = snapshot(appRoot, appRoot, null, names)
    const basis = commitTree(appRoot, tree, null, 'Starting working copy')
    git(appRoot, ['update-ref', 'HEAD', basis])
    git(appRoot, ['update-ref', 'refs/inspector/basis', basis])
    git(appRoot, ['read-tree', basis])
    const deps = installedDependencies(sourceRoot)
    if (deps && !existsSync(join(appRoot, 'node_modules'))) symlinkSync(deps, join(appRoot, 'node_modules'), 'dir')
    const record = { sourceRoot, appRoot, basis, status: 'draft' }
    if (publish) saveProposal(proposalDir, record)
    return record
  } catch (error) {
    rmSync(proposalDir, { recursive: true, force: true })
    throw error
  }
}

export function createProposal(sourceRoot, proposalDir) {
  return initializeProposal(sourceRoot, proposalDir, true)
}

export function proposalStatus(proposalDir) {
  proposalDir = realpathSync(proposalDir)
  const record = readProposal(proposalDir)
  const { sourceRoot, appRoot, basis } = record
  const objects = mkdtempSync(join(tmpdir(), 'inspector-proposal-status-'))
  const objectEnvironment = {
    GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(appRoot, '.git/objects'),
  }
  try {
    function changedPaths(root, paths) {
      const tree = snapshot(root, appRoot, basis, paths, objectEnvironment)
      const result = git(appRoot, ['diff-tree', '-r', '--no-renames', '--name-only', '-z', basis, tree],
        { env: { ...process.env, ...objectEnvironment } })
      return result.toString().split('\0').filter(Boolean)
    }
    const originalChanges = changedPaths(sourceRoot, files(sourceRoot))
    const candidateChanges = changedPaths(appRoot, candidateFiles(appRoot, sourceRoot))
    return { ...record, proposalDir, sourceChanged: originalChanges.length > 0, originalChanges, candidateChanges }
  } finally {
    rmSync(objects, { recursive: true, force: true })
  }
}

export async function refreshProposal(proposalDir, destination) {
  proposalDir = realpathSync(proposalDir)
  destination = join(realpathSync(dirname(resolve(destination))), basename(resolve(destination)))
  for (let dir = dirname(destination); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'proposal.json')) && existsSync(join(dir, 'app/.git'))) {
      throw Error('Choose a refresh directory outside existing proposals.')
    }
    if (dir === dirname(dir)) break
  }
  const initial = readProposalRecord(proposalDir)
  return withSourceLock(initial.sourceRoot, () => withSourceLock(initial.appRoot, async () => {
    const prior = readProposal(proposalDir)
    if (prior.status !== 'draft' || prior.candidateWrite) throw Error('Only a draft can be refreshed.')
    const context = await checkRefresh(proposalDir) ?? prior.context
    const ownerCheckpoint = refreshOwnerCheckpoint(prior.alternatives?.phase)
    if (ownerCheckpoint) requireAlternativesOwner(prior, ownerCheckpoint)
    const fresh = initializeProposal(prior.sourceRoot, destination, false)
    try {
      git(fresh.appRoot, ['fetch', '--no-tags', '--no-write-fetch-head', prior.appRoot, 'refs/inspector/basis',
        'refs/inspector/checkpoints/*:refs/inspector/checkpoints/*'])
      const candidateTree = snapshot(prior.appRoot, fresh.appRoot, prior.basis, candidateFiles(prior.appRoot, prior.sourceRoot))
      const currentTree = git(fresh.appRoot, ['rev-parse', fresh.basis + '^{tree}']).toString().trim()
      const merged = applyMergedChanges(fresh.appRoot, prior.basis, currentTree, candidateTree, fresh.appRoot)
      // A deliberately tracked draft addition can collide with an ignored,
      // existing file omitted from the new source basis. Keep the draft intact.
      const additions = git(fresh.appRoot, ['diff', '--no-renames', '--diff-filter=A', '--name-only', '-z', currentTree, merged])
      for (const name of additions.toString().split('\0').filter(Boolean)) {
        if (lstatSync(join(prior.sourceRoot, name), { throwIfNoEntry: false })) {
          throw Error('A source file outside the new basis already occupies: ' + name)
        }
      }
      git(fresh.appRoot, ['read-tree', merged])
      fresh.refreshedFrom = { proposalDir, basis: prior.basis }
      fresh.authorityVersion = 1
      if (context !== undefined) fresh.context = context
      await checkRefresh(proposalDir)
      const checkRetainedOwner = ownerCheckpoint ? () => {
        requireAlternativesOwner(prior, ownerCheckpoint)
        requireAlternativesOwner(fresh, ownerCheckpoint)
      } : undefined
      if (prior.alternatives) {
        fresh.alternatives = { ...prior.alternatives }
        checkRetainedOwner?.()
        fresh.alternatives.sourceDigest = currentSourceBasis(fresh.appRoot, { originalRoot: fresh.sourceRoot }).digest
      }
      saveProposal(destination, fresh)
      // The fresh record is inactive until this atomic replacement links it.
      // A cold reader cannot advance a partially published successor.
      saveProposal(proposalDir, { ...prior, authorityVersion: 1, status: 'superseded',
        successor: { proposalDir: destination, basis: fresh.basis } }, checkRetainedOwner)
      return fresh
    } catch (error) {
      rmSync(destination, { recursive: true, force: true })
      throw error
    }
  }))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [command, ...args] = process.argv.slice(2)
  try {
    let record
    if (command === 'create' && args.length === 2) {
      const { projectAuthoringStyles } = await import('./flow/canvas.mjs')
      const proposal = createProposal(...args)
      record = { ...proposal, styles: await projectAuthoringStyles(proposal.appRoot, proposal.sourceRoot), authoringGuidance }
    }
    else if (command === 'status' && args.length === 1) record = proposalStatus(...args)
    else if (command === 'refresh' && args.length === 2) record = await refreshProposal(...args)
    else if (command === 'recover' && args.length === 1) record = await recoverUnacceptedProposal(...args)
    else if (['apply', 'accept'].includes(command) && args.length === 2) {
      const [directory, observer] = args
      const { verifySource } = await import('../source-verification.mjs')
      const { observe } = await import(pathToFileURL(resolve(observer)).href)
      const stage = command === 'apply' ? 'candidate' : 'original'
      const receipt = await verifySource(await proposalVerificationBasis(directory, { stage }), observe)
      record = await (command === 'apply' ? applyProposal : acceptProposal)(directory, { receipt })
    }
    else throw Error('Usage: proposal.mjs create <app-root> <new-directory> | status <directory> | refresh <old-directory> <new-directory> | apply <directory> <ordinary-observer.mjs> | accept <directory> <ordinary-observer.mjs> | recover <directory>')
    console.log(JSON.stringify(record, null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
