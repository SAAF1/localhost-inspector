import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { journalValidators } from '../../journal-records.mjs'
import { applyJournalOperation, journalSnapshot, requireRevision } from '../../journal-operations.mjs'
import { validRoute } from '../../journal-values.mjs'
import { completeHandoff, requireHandoffReceipt } from '../../complete-handoff.mjs'
import { recordSourceRequalification } from '../../journal-requalification.mjs'
import { recordSourceWrite } from '../../journal-source-writes.mjs'
import { sourceJournalState } from '../../source-handoff.mjs'
import { currentSourceBasis, requireSourceBasis, withSourceLock } from '../../source-verification.mjs'
import { variantCatalogs } from './variant-catalogs.mjs'

// Separate preview instances use separate stores. Conditional database updates
// also protect a canvas opened from two independent server processes.
function useDatabase(file, action) {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 2000; CREATE TABLE IF NOT EXISTS journal (id INTEGER PRIMARY KEY CHECK(id = 1), revision INTEGER NOT NULL, body TEXT NOT NULL)')
    return action(db)
  } finally { db.close() }
}

export function variantJournal(directory, id, { seed = 'edits.json', catalogs = variantCatalogs(directory), onEdit, sourceRoot } = {}) {
  const file = join(directory, 'edits.sqlite')
  const routeKey = route => route.split('#').map(part => {
    const i = part.indexOf('?')
    if (i < 0) return part
    return part.slice(0, i) + '?~' + createHash('sha256').update(id + '\0' + part.slice(i + 1)).digest('hex')
  }).join('#')
  const validators = journalValidators(routeKey)

  async function read() {
    let data
    if (existsSync(file)) data = useDatabase(file, db => db.prepare('SELECT body FROM journal WHERE id = 1').get()?.body)
    if (!data) {
      try { data = await readFile(join(directory, seed), 'utf8') }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    const journal = data ? JSON.parse(data) : { version: 1, revision: 0, edits: [] }
    if (journal.version !== 1 || !Number.isSafeInteger(journal.revision) || !Array.isArray(journal.edits)) throw Error('Unknown saved variant journal')
    return journal
  }

  function publish(journal, expectedRevision, baseline) {
    useDatabase(file, db => {
      db.prepare('INSERT OR IGNORE INTO journal VALUES (1, ?, ?)').run(expectedRevision, baseline)
      const result = db.prepare('UPDATE journal SET revision = ?, body = ? WHERE id = 1 AND revision = ?')
        .run(journal.revision, JSON.stringify(journal), expectedRevision)
      if (!result.changes) requireRevision({ expectedRevision }, { revision: -1 })
    })
    onEdit?.()
  }
  const binding = { id, source: sourceRoot }
  function requireBoundSource() {
    if (!sourceRoot) throw Error('This journal has no bound source working copy.')
  }

  return {
    sourceBasis(options) {
      requireBoundSource()
      return currentSourceBasis(sourceRoot, { ...options, exclude: directory })
    },
    async sourceState() {
      requireBoundSource()
      return sourceJournalState(binding, await read())
    },
    async recordSourceWrite(message) {
      requireBoundSource()
      const journal = await read()
      const baseline = JSON.stringify(journal)
      const result = recordSourceWrite(binding, journal, message)
      publish(journal, message.expectedRevision, baseline)
      return result
    },
    async revalidateSource(message) {
      requireBoundSource()
      const journal = await read()
      const baseline = JSON.stringify(journal)
      const result = recordSourceRequalification(journal, message)
      if (message.source?.root !== sourceRoot) throw Error('Expected the bound source basis for revalidation.')
      requireSourceBasis(message.source)
      publish(journal, message.expectedRevision, baseline)
      return result
    },
    async completeSource({ receipt, verified, beforePublish }) {
      requireBoundSource()
      return withSourceLock(sourceRoot, async () => {
        const previous = await read()
        const report = { projectId: id, verified }
        requireHandoffReceipt(binding, previous, receipt, report, { exclude: directory })
        const journal = structuredClone(previous)
        const completion = completeHandoff(binding, journal, report, new Date().toISOString())
        await beforePublish?.()
        const current = await read()
        requireHandoffReceipt(binding, current, receipt, report, { exclude: directory })
        journal.revision++
        publish(journal, previous.revision, JSON.stringify(previous))
        return { ...completion, revision: journal.revision, reloadInspector: true }
      })
    },
    async status() {
      const journal = await read()
      const hasEdits = Boolean(journal.edits.length || journal.textStyleDefinitions?.length)
      const fingerprint = hasEdits || journal.revision
        ? createHash('sha256').update(JSON.stringify(journal)).digest('hex') : null
      return { hasEdits, revision: journal.revision, fingerprint }
    },
    async hasEdits() {
      const journal = await read()
      return Boolean(journal.edits.length || journal.textStyleDefinitions?.length)
    },
    async handle(message) {
      if (!message || typeof message.type !== 'string') throw Error('Expected an Inspector operation')
      if (message.type === 'ping') return true
      if (message.type === 'check') return { id, visualEvidence: false }
      if (message.type.endsWith('Catalog')) return catalogs.get(message.type)
      if (message.type === 'load') {
        const journal = await read()
        if (!validRoute(message.route)) throw Error('Expected a route')
        return journalSnapshot(message, journal, routeKey, await catalogs.button())
      }
      async function edit() {
        const journal = await read()
        requireRevision(message, journal)
        const baseline = JSON.stringify(journal)
        const { changed, value } = await applyJournalOperation(message, journal, { validators, journalRoute: routeKey,
          readCatalog: catalogs.read, readButtonSize: catalogs.button })
        if (changed) publish(journal, message.expectedRevision, baseline)
        return value
      }
      return sourceRoot ? withSourceLock(sourceRoot, edit) : edit()
    },
  }
}

export async function handleVariantInspector(request, response, address, journal) {
  function reply(status, body) {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    response.end(JSON.stringify(body))
  }
  if (request.method !== 'POST' || request.headers.origin !== address.origin ||
      request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    reply(403, { ok: false, error: 'Expected a same-origin Inspector request' })
    return
  }
  try {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 64000) { reply(413, { ok: false, error: 'Edit request too large' }); return }
      chunks.push(chunk)
    }
    const value = await journal.handle(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    reply(200, { ok: true, value })
  } catch (error) {
    reply(409, { ok: false, error: error.message, code: error.code === 'STALE_JOURNAL' ? error.code : 'WRITE_REJECTED' })
  }
}
