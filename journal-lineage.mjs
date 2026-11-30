import { createHash } from 'node:crypto'

export function authoredOwnerFrom(owner) {
  const { site, revision, file, tag, className, utility, sourceRoot } = owner ?? {}
  if (typeof site !== 'string' || !site || site.length > 512 || /[\u0000-\u001f]/.test(site) ||
    typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision) ||
    typeof sourceRoot !== 'string' || !/^[a-f0-9]{64}$/.test(sourceRoot) ||
    typeof file !== 'string' || file.length > 512 || file.split('/').some(part => !part || ['.', '..', '.git'].includes(part)) || /[\\\u0000-\u001f]/.test(file) ||
    typeof tag !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(tag) ||
    typeof className !== 'string' || !className || className.length > 4096 || /[\u0000]/.test(className) ||
    typeof utility !== 'string' || !utility || utility.length > 60 || /\s/.test(utility) || !className.split(/\s+/).includes(utility)) {
    throw Error('Invalid authored source owner.')
  }
  return { site, revision, file, tag, className, utility, sourceRoot }
}

export function authoredOwnerKey(owner) {
  return JSON.stringify([owner.sourceRoot, owner.file, owner.site])
}

// The actual saved operation is the unit of completion. Two operations only
// share a lineage when every member has the same qualified write scope.
export function sourceOperationWinners(byOperation) {
  const latest = new Map()
  const keys = new Map()
  for (const [id, edits] of byOperation) {
    if (!edits.every(edit => edit.authoredOwner && edit.intent === 'feature-template')) continue
    const scope = edits.map(edit => JSON.stringify([authoredOwnerKey(edit.authoredOwner), edit.property,
      edit.intent, edit.route, edit.frameState ?? null])).sort()
    const key = JSON.stringify(scope)
    keys.set(id, key)
    latest.set(key, id)
  }
  return new Map([...keys].map(([id, key]) => [id, latest.get(key)]))
}

export function sourceJournalDigest(journal) {
  return createHash('sha256').update(JSON.stringify(journal)).digest('hex')
}
