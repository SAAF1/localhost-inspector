import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { sessionFile } from '../proposal-journal.mjs'

export const refreshRequest = 'inspector:proposal-refresh'
export const refreshResult = 'inspector:proposal-refresh-result'
export const refreshDelivered = 'inspector:proposal-refresh-delivered'

export function proposalRefreshSession(directory) {
  try {
    const { context } = JSON.parse(readFileSync(sessionFile(directory), 'utf8'))
    return { choice: context?.choice }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return {}
  }
}

async function refreshBody(request) {
  const chunks = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > 4096) throw Error('The proposal view is too large to refresh.')
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Expected the current proposal view.')
  return data
}

function askLauncher(id, context) {
  return new Promise((resolve, reject) => {
    function finish(error, result) {
      clearTimeout(timeout)
      process.off('message', received)
      process.off('disconnect', disconnected)
      if (error) reject(error)
      else resolve(result)
    }
    const received = message => {
      if (message?.type === refreshResult && message.id === id) {
        finish(message.error ? Error(message.error) : null, message.result)
      }
    }
    const disconnected = () => finish(Error('Reopen the active proposal from Studio to continue.'))
    const timeout = setTimeout(() => finish(Error('The refreshed proposal is still starting. Reopen it from Studio when ready.')), 45_000)
    process.on('message', received)
    process.once('disconnect', disconnected)
    if (process.connected) process.send({ type: refreshRequest, id, context }, error => { if (error) finish(error) })
    else disconnected()
  })
}

export function createProposalRefreshHandler(origin) {
  // An interrupted launcher leaves only its recorded successor. Its child
  // must release the port so the same session can reopen from that record.
  process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'))
  return async (request, response) => {
    const reply = (status, body) => response.writeHead(status, {
      'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    }).end(JSON.stringify(body))
    if (request.method !== 'POST' || request.headers.origin !== origin ||
        (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') ||
        request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      return reply(403, { error: 'Expected a same-origin Studio JSON request.' })
    }
    try {
      const id = randomUUID()
      const result = await askLauncher(id, await refreshBody(request))
      response.once('finish', () => {
        if (process.connected) process.send({ type: refreshDelivered, id }, () => {})
      })
      return reply(200, result)
    } catch (error) {
      return reply(409, { error: error.message })
    }
  }
}
