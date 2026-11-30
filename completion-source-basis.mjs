import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'
import { directoryId, files, git, inside, validatePath } from './scripts/proposal-source.mjs'

const checksum = bytes => createHash('sha256').update(bytes).digest('hex')
const version = 1
const staleSource = () => Object.assign(
  Error('The verified source or build output changed. Recheck the ordinary app and submit a fresh verification basis.'),
  { code: 'STALE_SOURCE' },
)

function artifactPaths(paths) {
  if (!Array.isArray(paths) || paths.length > 100 ||
    paths.some(path => typeof path !== 'string' || !path || path.length > 512 || isAbsolute(path) ||
      path.split('/').some(segment => !segment || ['.', '..', '.git'].includes(segment)) || /[\\\u0000]/.test(path))) {
    throw Error('Verification artifact paths must be relative files or directories inside the app.')
  }
  return [...new Set(paths)].sort()
}

function listTree(root, directory, ignore) {
  const paths = []
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.name === '.git' || ignore(path)) continue
    if (entry.isDirectory()) paths.push(...listTree(root, path, ignore))
    else paths.push(path)
  }
  return paths
}

function sourceFiles(root, ignore) {
  try {
    git(root, ['rev-parse', '--show-toplevel'])
  } catch (error) {
    if (error.status !== 128 && error.code !== 'ENOENT') throw error
    return listTree(root, '', path => path.split(sep).includes('node_modules') || ignore(path))
  }
  return files(root).filter(path => !ignore(path))
}

function fileStamp(file) {
  const stat = lstatSync(file, { bigint: true })
  return [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

export function completionSourceBasis(binding, stateRoot, requestedArtifacts = []) {
  const root = binding.source
  const hasNestedState = stateRoot !== root && inside(root, stateRoot)
  const ignore = name => hasNestedState && inside(stateRoot, join(root, name))
  const artifacts = artifactPaths(requestedArtifacts)
  const explicitFiles = () => artifacts.flatMap(name => {
    const path = join(root, name)
    if (ignore(name) || realpathSync(path) !== path) throw Error('Expected a local verification artifact: ' + name)
    return statSync(path).isDirectory() ? listTree(root, name, ignore) : [name]
  })
  const source = sourceFiles(root, ignore).sort()
  const explicit = new Set(explicitFiles())
  const rootId = directoryId(root)
  const tree = createHash('sha256')
  const observed = new Map()
  tree.update(JSON.stringify([version, rootId, artifacts]))
  for (const name of [...new Set([...source, ...explicit])].sort()) {
    const path = join(root, name)
    const stat = validatePath(root, name)
    if (!stat) {
      if (explicit.has(name)) throw staleSource()
      continue // A tracked file can already be deleted in the verified working copy.
    }
    const stamp = fileStamp(path)
    const target = stat.isSymbolicLink() ? realpathSync(path) : path
    const targetStamp = target !== path ? fileStamp(target) : stamp
    if (stat.isSymbolicLink() && !statSync(target).isFile()) throw Error('Expected a file link: ' + name)
    tree.update(JSON.stringify([name, stat.mode & 0o111, stat.isSymbolicLink() ? readlinkSync(path) : '',
      checksum(readFileSync(target))]))
    observed.set(path, stamp)
    if (target !== path) observed.set(target, targetStamp)
  }
  const currentExplicit = new Set(explicitFiles())
  if (JSON.stringify(sourceFiles(root, ignore).sort()) !== JSON.stringify(source) ||
      currentExplicit.size !== explicit.size || [...currentExplicit].some(name => !explicit.has(name)) ||
      directoryId(root) !== rootId) throw staleSource()
  // Catch replacements and writes that occurred while another input was read.
  for (const [path, stamp] of observed) if (fileStamp(path) !== stamp) throw staleSource()
  return { version, digest: tree.digest('hex'), artifacts }
}

export function requireCompletionSourceBasis(binding, stateRoot, basis) {
  if (basis?.version !== version || typeof basis.digest !== 'string' || !/^[0-9a-f]{64}$/.test(basis.digest) ||
      !Array.isArray(basis.artifacts)) {
    throw Error('Completion needs a verification basis. Run verification-basis before and after checking the ordinary app.')
  }
  let current
  try {
    current = completionSourceBasis(binding, stateRoot, basis.artifacts)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw staleSource()
    throw error
  }
  if (current.digest !== basis.digest) throw staleSource()
}
