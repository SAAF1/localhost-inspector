import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parse } from '@babel/parser'

const maxSnapshots = 50

async function safeRepoFile(repoRoot, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || isAbsolute(relativePath)) {
    throw Error('Expected a relative path inside the repository')
  }
  const root = await realpath(repoRoot)
  const target = resolve(root, relativePath)
  const rel = relative(root, target)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw Error('Path escapes connected repository: ' + relativePath)
  }
  const real = await realpath(target).catch(error => (error.code === 'ENOENT' ? target : Promise.reject(error)))
  const realRel = relative(root, real)
  if (!realRel || realRel === '..' || realRel.startsWith('..' + sep) || isAbsolute(realRel)) {
    throw Error('Path escapes connected repository: ' + relativePath)
  }
  return { absolute: real, relative: realRel.split(sep).join('/') }
}

const snapshotsFile = (stateDir, bindingId) => join(stateDir, bindingId + '-snapshots.json')

async function readSnapshots(stateDir, bindingId) {
  return readFile(snapshotsFile(stateDir, bindingId), 'utf8')
    .then(JSON.parse)
    .catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
}

async function writeSnapshots(stateDir, bindingId, snapshots) {
  const applied = snapshots.filter(isApplied)
  const expired = new Set(applied.slice(0, Math.max(0, applied.length - maxSnapshots)))
  await mkdir(stateDir, { recursive: true, mode: 0o700 })
  const file = snapshotsFile(stateDir, bindingId)
  const temp = file + '.' + randomUUID() + '.tmp'
  await writeFile(temp, JSON.stringify(snapshots.filter(item => !expired.has(item)), null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  await rename(temp, file)
}

export async function createFileSnapshot(stateDir, bindingId, repoRoot, relativePaths, metadata = {}) {
  const unique = [...new Set(relativePaths)]
  const files = []
  for (const path of unique) {
    const resolved = await safeRepoFile(repoRoot, path)
    let existed = true
    let content = null
    try {
      content = await readFile(resolved.absolute, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') existed = false
      else throw error
    }
    files.push({ path: resolved.relative, existed, content })
  }
  const snapshot = {
    state: 'pending',
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    label: metadata.label ?? 'Source edit',
    mode: metadata.mode ?? 'direct',
    editIds: Array.isArray(metadata.editIds) ? metadata.editIds : [],
    changes: Array.isArray(metadata.changes) ? metadata.changes : [],
    files,
  }
  const snapshots = await readSnapshots(stateDir, bindingId)
  snapshots.push(snapshot)
  await writeSnapshots(stateDir, bindingId, snapshots)
  return snapshot
}

export async function recordAppliedSnapshot(stateDir, bindingId, repoRoot, relativePaths = [], metadata = {}) {
  const unique = [...new Set(Array.isArray(relativePaths) ? relativePaths : [])]
  const files = []
  for (const path of unique) {
    let resolved
    try { resolved = await safeRepoFile(repoRoot, path) } catch { continue }
    let existed = true
    let afterContent = null
    try {
      afterContent = await readFile(resolved.absolute, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') existed = false
      else throw error
    }
    files.push({ path: resolved.relative, existed, content: null, afterContent, untracked: true })
  }
  const snapshot = {
    state: 'applied',
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    label: metadata.label ?? 'Source edit',
    mode: metadata.mode ?? 'ai-cli',
    editIds: Array.isArray(metadata.editIds) ? metadata.editIds : [],
    changes: Array.isArray(metadata.changes) ? metadata.changes : [],
    files,
  }
  const snapshots = await readSnapshots(stateDir, bindingId)
  snapshots.push(snapshot)
  await writeSnapshots(stateDir, bindingId, snapshots)
  return snapshot
}

export async function removeSnapshot(stateDir, bindingId, snapshotId) {
  const snapshots = await readSnapshots(stateDir, bindingId)
  const index = snapshots.findIndex(item => item.id === snapshotId)
  if (index < 0) return false
  snapshots.splice(index, 1)
  await writeSnapshots(stateDir, bindingId, snapshots)
  return true
}

export async function finalizeFileSnapshot(stateDir, bindingId, repoRoot, snapshotId, updates = {}) {
  const snapshots = await readSnapshots(stateDir, bindingId)
  const snapshot = snapshots.find(item => item.id === snapshotId)
  if (!snapshot) return null
  if (typeof updates.label === 'string') snapshot.label = updates.label
  if (Array.isArray(updates.editIds)) snapshot.editIds = updates.editIds
  if (Array.isArray(updates.changes)) snapshot.changes = updates.changes
  const tracked = new Set(snapshot.files.map(entry => entry.path))
  for (const entry of snapshot.files) {
    const resolved = await safeRepoFile(repoRoot, entry.path)
    try {
      entry.afterContent = await readFile(resolved.absolute, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') entry.afterContent = null
      else throw error
    }
  }
  if (Array.isArray(updates.extraFiles)) {
    for (const path of updates.extraFiles) {
      let resolved
      try { resolved = await safeRepoFile(repoRoot, path) } catch { continue }
      if (tracked.has(resolved.relative)) continue
      tracked.add(resolved.relative)
      let existed = true
      let afterContent = null
      try {
        afterContent = await readFile(resolved.absolute, 'utf8')
      } catch (error) {
        if (error.code === 'ENOENT') existed = false
        else throw error
      }
      snapshot.files.push({ path: resolved.relative, existed, content: null, afterContent, untracked: true })
    }
  }
  snapshot.state = 'applied'
  await writeSnapshots(stateDir, bindingId, snapshots)
  return snapshot
}

function isApplied(snapshot) {
  if (snapshot.state) return snapshot.state === 'applied'
  // Older finalized records have an after-image, including null for deleted files.
  return snapshot.files.every(file => Object.hasOwn(file, 'afterContent'))
}

function trySurgicalReverse(before, after, current) {
  if (current === after) return { ok: true, content: before }
  if (before == null || after == null || current == null) return { ok: false }
  const bLines = before.split('\n')
  const aLines = after.split('\n')
  let prefix = 0
  while (prefix < bLines.length && prefix < aLines.length && bLines[prefix] === aLines[prefix]) prefix++
  let suffix = 0
  while (
    suffix < bLines.length - prefix &&
    suffix < aLines.length - prefix &&
    bLines[bLines.length - 1 - suffix] === aLines[aLines.length - 1 - suffix]
  ) suffix++
  const removedBlock = aLines.slice(prefix, aLines.length - suffix).join('\n')
  const originalBlock = bLines.slice(prefix, bLines.length - suffix).join('\n')
  if (!removedBlock) return { ok: false }
  const firstIdx = current.indexOf(removedBlock)
  if (firstIdx < 0 || current.indexOf(removedBlock, firstIdx + 1) >= 0) return { ok: false }
  return {
    ok: true,
    content: current.slice(0, firstIdx) + originalBlock + current.slice(firstIdx + removedBlock.length),
  }
}

export async function restoreSnapshotFiles(repoRoot, snapshot, { safe = false } = {}) {
  if (!Array.isArray(snapshot.files) || !snapshot.files.length) {
    throw Error('Cannot undo this edit because no original source files were captured.')
  }
  const restored = []
  const planned = []
  for (const entry of snapshot.files) {
    if (entry.untracked) {
      throw Error('Cannot undo ' + entry.path + ' because its original contents were not captured before editing.')
    }
    const resolved = await safeRepoFile(repoRoot, entry.path)
    if (safe) {
      const current = await readFile(resolved.absolute, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      const reversed = trySurgicalReverse(entry.content, entry.afterContent, current)
      if (!reversed.ok) {
        throw Error('Cannot safely undo ' + entry.path + ' because the same code was edited afterwards.')
      }
      planned.push({ resolved, existed: entry.existed, content: reversed.content })
    } else {
      planned.push({ resolved, existed: entry.existed, content: entry.content })
    }
  }
  for (const item of planned) {
    if (item.existed) {
      await mkdir(dirname(item.resolved.absolute), { recursive: true })
      await writeFile(item.resolved.absolute, item.content, 'utf8')
    } else {
      await unlink(item.resolved.absolute).catch(error => {
        if (error.code !== 'ENOENT') throw error
      })
    }
    restored.push(item.resolved.relative)
  }
  return restored
}

export async function popAndRestoreSnapshot(stateDir, bindingId, repoRoot, snapshotId) {
  const snapshots = await readSnapshots(stateDir, bindingId)
  if (!snapshots.length) throw Error('No source snapshot available to undo')
  const index = snapshots.findLastIndex(item => isApplied(item) && (!snapshotId || item.id === snapshotId))
  if (index < 0) throw Error('Source snapshot not found')
  const snapshot = snapshots[index]
  const restoredFiles = await restoreSnapshotFiles(repoRoot, snapshot, { safe: true })
  snapshots.splice(index, 1)
  await writeSnapshots(stateDir, bindingId, snapshots)
  return {
    id: snapshot.id,
    label: snapshot.label,
    mode: snapshot.mode,
    editIds: snapshot.editIds,
    restoredFiles,
    remainingSnapshots: snapshots.filter(isApplied).length,
  }
}

export async function listSnapshots(stateDir, bindingId) {
  const snapshots = await readSnapshots(stateDir, bindingId)
  return snapshots.filter(isApplied).map(({ id, createdAt, label, mode, editIds, changes, files }) => ({
    id, createdAt, label, mode, editIds, changes: Array.isArray(changes) ? changes : [], files: files.map(file => file.path),
  }))
}

export function verifySyntax(filePath, content) {
  if (/\.[cm]?[jt]sx?$/i.test(filePath)) {
    try {
      parse(content, {
        sourceType: 'unambiguous',
        plugins: ['jsx', 'typescript', 'decorators-legacy', 'importAttributes'],
      })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: 'Syntax error in ' + filePath + ': ' + error.message }
    }
  }
  if (/\.css$/i.test(filePath)) {
    const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(["'])(?:\\.|(?!\1).)*\1/g, '')
    let depth = 0
    for (const char of stripped) {
      if (char === '{') depth++
      else if (char === '}') depth--
      if (depth < 0) return { ok: false, error: 'Unbalanced braces in ' + filePath }
    }
    if (depth !== 0) return { ok: false, error: 'Unclosed block in ' + filePath }
  }
  return { ok: true }
}

export async function verifyAndGuardSnapshot(repoRoot, snapshot) {
  for (const entry of snapshot.files) {
    const resolved = await safeRepoFile(repoRoot, entry.path)
    let content
    try {
      content = await readFile(resolved.absolute, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') continue
      throw error
    }
    const check = verifySyntax(entry.path, content)
    if (!check.ok) {
      await restoreSnapshotFiles(repoRoot, snapshot)
      return { ok: false, reverted: true, error: check.error }
    }
  }
  return { ok: true }
}
