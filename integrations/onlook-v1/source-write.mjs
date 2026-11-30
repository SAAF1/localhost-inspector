import { randomUUID } from 'node:crypto'
import { rename, unlink, writeFile } from 'node:fs/promises'
import { source } from '../../authored-source-file.mjs'
import { planOnlookRadius } from './index.mjs'
import { writeOnlookRequest } from './donor.mjs'

export async function qualifyOnlookEdit(binding, change) {
  const initial = await source(binding.source, change.prepared?.file)
  return { initial, plan: planOnlookRadius(initial.text, change) }
}

export async function stageOnlookSource(binding, operation) {
  if (operation?.status !== 'pending' || operation.scope !== 'feature-template' || operation.changes.length !== 1)
    throw Error('Select one current pending shared Onlook operation.')
  const [change] = operation.changes
  const file = change.prepared?.file
  const { initial, plan: { generated, ...plan } } = await qualifyOnlookEdit(binding, change)
  let failure
  let attemptedAt
  let writtenAt
  const codeEditor = {
    async writeFile(path, value) {
      attemptedAt = new Date().toISOString()
      const temp = path + '.inspector-' + randomUUID() + '.tmp'
      try {
        await writeFile(temp, value, { flag: 'wx', mode: initial.stat.mode & 0o777, flush: true })
        const current = await source(binding.source, file)
        if (current.stat.ino !== initial.stat.ino || current.stat.dev !== initial.stat.dev || current.text !== initial.text)
          throw Error('The candidate source changed at the Onlook write boundary.')
        await rename(temp, path)
        writtenAt = new Date().toISOString()
      } finally {
        await unlink(temp).catch(error => { if (error.code !== 'ENOENT' && !writtenAt) throw error })
      }
    },
  }
  await writeOnlookRequest(codeEditor, { path: initial.path, generated }, error => { failure = error })
  if (failure || !writtenAt) {
    const detail = failure?.code ?? failure?.message ?? 'Missing write acknowledgement'
    throw Object.assign(Error(`Onlook writer reached the file write and failed (${detail}). The preview is still pending.`),
      { code: 'ONLOOK_WRITER_FAILED' })
  }
  return { operation: operation.id, mechanism: 'onlook-v1', attemptedAt, writtenAt, sourceState: 'written-awaiting-verification', ...plan }
}
