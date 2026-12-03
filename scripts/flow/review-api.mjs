import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { canvasVariants } from './canvas.mjs'
import { getVariantContext, listVariantContexts } from './context-docs.mjs'
import { listSectionOrientations, parseSectionMarkdown, readQueueState, SECTION_LIMITS, SECTIONS_DIR, setSectionSettled } from './section-docs.mjs'
import {
  addVariantComment, deleteVariantComment, recordVariantFocus, toggleCommentReaction,
} from './variant-feedback.mjs'
import { appendTrailEvent } from './variant-marks-io.mjs'
import {
  addVariantMark, collectUsedCallsigns, deleteVariantMark, readReviewTrail,
  readSnapshotDigests, readVariantMarks, setVariantDisposition, updateVariantMark,
} from './variant-marks.mjs'

const MAX_POST_BYTES = 32768

export function reply(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  response.end(JSON.stringify(body))
}

export async function readJsonBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_POST_BYTES) throw Object.assign(Error('Request payload too large'), { status: 413 })
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw Object.assign(Error('Expected valid JSON payload'), { status: 400 })
  }
}

async function orientations(directory) {
  const dir = join(directory, SECTIONS_DIR)
  const entries = await readdir(dir, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return []
  })
  const docs = await Promise.all(entries.filter(e => e.isFile() && e.name.endsWith('.md')).map(async e => {
    try {
      const file = join(dir, e.name)
      const info = lstatSync(file)
      if (info.isFile() && info.size <= SECTION_LIMITS.maxBytes) return parseSectionMarkdown(await readFile(file, 'utf8'))
    } catch { /* The existing orientations list skips unreadable documents. */ }
    return null
  }))
  return docs.filter(Boolean)
}

function contextRow({ doc, route: _route, ...row }) {
  return { ...row, question: doc?.question ?? null, decisionNeeded: doc?.decisionNeeded ?? null,
    derivedFrom: doc?.derivedFrom ?? null, docRevision: doc?.docRevision ?? null }
}

function marksStamp(directory, id) {
  const [owner, step] = id.split('~')
  const path = join(directory, 'variants', owner, ...(step ? ['steps', step] : []), 'marks.json')
  const info = lstatSync(path, { throwIfNoEntry: false })
  return info && [info.ino, info.size, info.ctimeMs, info.mtimeMs].join(':')
}

function normalizedSectionKey(raw) {
  if (raw === null) return null
  try {
    const pair = JSON.parse(raw.replace(/^section:(?=\[)/, ''))
    if (Array.isArray(pair) && pair.length === 2 && pair.every(part => typeof part === 'string')) return JSON.stringify(pair)
  } catch { /* A plain display name can also select a section. */ }
  return null
}

function lazyReviewContext(directory, getRows) {
  // Only retain aggregates for files already read on demand. A legacy marks file
  // has no separate count. Null reports that explicitly until its section opens.
  const known = new Map()
  return async function read(rawKey) {
    const anchoredKey = normalizedSectionKey(rawKey)
    const sectionKey = anchoredKey ?? rawKey
    const membership = sectionKey === null ? getRows() : canvasVariants(directory)
    const [rows, docs, queue] = await Promise.all([membership, orientations(directory), readQueueState(directory)])
    const labels = new Map()
    if (rows.some(row => !row.section)) {
      const map = JSON.parse(await readFile(join(directory, 'map.json'), 'utf8'))
      for (const frame of map.frames ?? []) labels.set(frame.id, frame.label)
    }
    const byName = new Map(docs.map(doc => [doc.section, { ...doc, variantCount: 0 }]))
    const counts = new Map()
    const matching = new Set()
    const callsigns = new Set()
    const stamps = new Map()
    for (const row of rows) {
      const name = row.section || (labels.get(row.anchor) || 'Screen') + ' variants'
      const key = JSON.stringify([row.anchor, name])
      if (!byName.has(name)) byName.set(name, { section: name, variantCount: 0 })
      byName.get(name).variantCount++
      if (sectionKey !== null) {
        if (sectionKey !== (anchoredKey ? key : name)) continue
        if (row.id.includes('~')) matching.add(row.id.split('~')[0])
        matching.add(row.id)
        stamps.set(row.id, marksStamp(directory, row.id))
        continue
      }
      const cached = known.get(row.id)
      if (cached && marksStamp(directory, row.id) !== cached.stamp) known.delete(row.id)
      const summary = known.get(row.id)
      const prior = counts.get(key)
      counts.set(key, prior === null || !summary ? null : (prior ?? 0) + summary.count)
      for (const name of summary?.callsigns ?? []) callsigns.add(name)
    }
    for (const [name, state] of Object.entries(queue.sections)) {
      if (name.startsWith('[')) continue
      const section = byName.get(name) ?? { section: name, variantCount: 0 }
      section.settledAt = state?.settledAt ?? null
      byName.set(name, section)
    }
    const sections = [...byName.values()].sort((a, b) => a.section.localeCompare(b.section))
    const base = { sections, queueState: queue.sections }
    if (sectionKey === null) return { ...base, summaryOnly: true, variants: [], variantCount: rows.length,
      markCountsBySection: Object.fromEntries(counts), usedCallsigns: [...callsigns] }

    const snapshotMap = await readSnapshotDigests(directory)
    async function hydrate(id) {
      const item = contextRow(await getVariantContext(directory, id))
      if (item.kind === 'flow') return item
      const { marks, disposition, comments } = await readVariantMarks(directory, id, { snapshotMap })
      const names = marks.map(mark => mark.callsign).filter(Boolean)
      for (const name of names) callsigns.add(name)
      if (stamps.get(id) === marksStamp(directory, id)) {
        known.set(id, { stamp: stamps.get(id), count: marks.length, callsigns: names })
      }
      return { ...item, marks, comments, disposition }
    }
    const ids = [...matching]
    const variants = []
    for (let i = 0; i < ids.length; i += 32) {
      variants.push(...await Promise.all(ids.slice(i, i + 32).map(hydrate)))
    }
    return { ...base, sectionKey, variants, usedCallsigns: [...callsigns] }
  }
}

export function createReviewApi(canvasDir, getRows = () => canvasVariants(canvasDir)) {
  const lazyContext = lazyReviewContext(canvasDir, getRows)
  return async function handleReviewApi(request, response, origin, route, url) {
    if (route === 'review-context') {
      if (request.method !== 'GET') { reply(response, 405, { ok: false, error: 'Method not allowed' }); return }
      const id = url.searchParams.get('id')
      try {
        if (id) {
          const [context, marks] = await Promise.all([
            getVariantContext(canvasDir, id),
            readVariantMarks(canvasDir, id).catch(() => null),
          ])
          reply(response, 200, { ok: true, value: { ...context, ...(marks ? { marks } : {}) } })
          return
        }
        if (url.searchParams.has('section') || url.searchParams.get('summary') === '1') {
          const value = await lazyContext(url.searchParams.get('section'))
          reply(response, 200, { ok: true, value })
          return
        }
        const [sections, queueState, list, snapshotMap, usedCallsigns] = await Promise.all([
          listSectionOrientations(canvasDir),
          readQueueState(canvasDir),
          listVariantContexts(canvasDir),
          readSnapshotDigests(canvasDir),
          collectUsedCallsigns(canvasDir),
        ])
        const variants = await Promise.all(list.items.map(async item => {
          if (item.kind === 'flow') return item
          const marks = await readVariantMarks(canvasDir, item.id, { snapshotMap })
          return { ...item, disposition: marks.disposition, marks: marks.marks, comments: marks.comments }
        }))
        reply(response, 200, { ok: true, value: { sections, queueState: queueState.sections, variants, usedCallsigns: [...usedCallsigns] } })
      } catch (error) {
        reply(response, 400, { ok: false, error: error.message })
      }
      return
    }

    if (route === 'marks-trail') {
      if (request.method !== 'GET') { reply(response, 405, { ok: false, error: 'Method not allowed' }); return }
      try {
        const since = url.searchParams.get('since') || undefined
        const rawLimit = url.searchParams.get('limit')
        const limit = rawLimit ? Number(rawLimit) : 50
        const value = await readReviewTrail(canvasDir, { since, limit })
        reply(response, 200, { ok: true, value })
      } catch (error) {
        reply(response, 400, { ok: false, error: error.message })
      }
      return
    }

    if (route === 'marks') {
      if (request.method !== 'POST') { reply(response, 405, { ok: false, error: 'Method not allowed' }); return }
      if (request.headers.origin !== origin ||
          request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
        reply(response, 403, { ok: false, error: 'Expected a same-origin JSON request' })
        return
      }
      try {
        const body = await readJsonBody(request)
        const { action, variantId } = body ?? {}
        if (action === 'settleSection') {
          const result = await setSectionSettled(canvasDir, body.sectionKey ?? body.section, Boolean(body.settled), body.section ?? null)
          await appendTrailEvent(canvasDir, {
            eventId: randomUUID(), at: new Date().toISOString(),
            action: result.settledAt ? 'settle' : 'unsettle', section: result.section, sectionKey: result.sectionKey,
          })
          reply(response, 200, { ok: true, value: result })
          return
        }
        if (!variantId) { reply(response, 400, { ok: false, error: 'Expected variantId' }); return }
        if (action === 'add') {
          const result = await addVariantMark(canvasDir, variantId, {
            source: body.source === 'agent' ? 'agent' : 'user',
            kind: body.source === 'agent' ? 'changed' : 'reaction',
            shape: body.shape,
            reaction: body.reaction,
            rect: body.rect,
            points: body.points,
            snapshotDigest: body.snapshotDigest,
            callsign: body.callsign,
            label: body.label,
            note: body.note,
          })
          reply(response, 200, { ok: true, value: result })
          return
        }
        if (action === 'update') {
          const patch = {}
          if (Object.hasOwn(body, 'reaction')) patch.reaction = body.reaction
          if (Object.hasOwn(body, 'note')) patch.note = body.note
          const result = await updateVariantMark(canvasDir, variantId, body.markId, patch)
          reply(response, 200, { ok: true, value: result })
          return
        }
        if (action === 'delete') {
          const state = await deleteVariantMark(canvasDir, variantId, body.markId)
          reply(response, 200, { ok: true, value: state })
          return
        }
        if (action === 'disposition') {
          const state = await setVariantDisposition(canvasDir, variantId, body.disposition)
          reply(response, 200, { ok: true, value: state })
          return
        }
        if (action === 'focus') {
          const event = await recordVariantFocus(canvasDir, variantId)
          reply(response, 200, { ok: true, value: event })
          return
        }
        if (action === 'comment') {
          const result = await addVariantComment(canvasDir, variantId, body)
          reply(response, 200, { ok: true, value: result })
          return
        }
        if (action === 'reactComment') {
          const result = await toggleCommentReaction(canvasDir, variantId, body.commentId, body.reaction)
          reply(response, 200, { ok: true, value: result })
          return
        }
        if (action === 'deleteComment') {
          const state = await deleteVariantComment(canvasDir, variantId, body.commentId)
          reply(response, 200, { ok: true, value: state })
          return
        }
        reply(response, 400, {
          ok: false,
          error: 'Expected action: add, update, delete, disposition, focus, comment, reactComment, or deleteComment',
        })
      } catch (error) {
        reply(response, error.status ?? 400, { ok: false, error: error.message })
      }
      return
    }

    reply(response, 404, { ok: false, error: 'Unknown review route' })
  }
}
