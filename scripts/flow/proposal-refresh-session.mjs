import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { link, rename, writeFile, unlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { proposalContext, reviewUrl } from '../proposal-context.mjs'
import { sessionFile } from '../proposal-journal.mjs'
import { readProposal } from '../proposal.mjs'

export function optionalText(path) {
  try { return readFileSync(path, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error }
}

export function savedSession(directory) {
  const raw = optionalText(sessionFile(directory))
  return raw === undefined ? undefined : JSON.parse(raw)
}

export function activeProposal(directory) {
  directory = realpathSync(directory)
  const visited = new Set()
  const prior = []
  let proposal = readProposal(directory)
  while (proposal.status === 'superseded') {
    if (visited.has(directory) || !proposal.successor?.proposalDir) throw Error('The refreshed proposal lineage is incomplete.')
    visited.add(directory)
    prior.push(directory)
    const predecessor = { proposalDir: directory, basis: proposal.basis }
    directory = proposal.successor.proposalDir
    const basis = proposal.successor.basis
    const sourceRoot = proposal.sourceRoot
    proposal = readProposal(directory)
    if (proposal.sourceRoot !== sourceRoot || proposal.basis !== basis ||
        proposal.refreshedFrom?.proposalDir !== predecessor.proposalDir || proposal.refreshedFrom.basis !== predecessor.basis) {
      throw Error('The refreshed proposal does not match its predecessor.')
    }
  }
  return { directory, proposal, prior }
}

export function requestedRefreshContext(map, proposal, context, currentContext) {
  const { frame, page, expanded, choice = currentContext?.choice } = context
  if ((frame !== undefined && (typeof frame !== 'string' || frame.length > 200)) ||
      (page !== undefined && page !== null && (typeof page !== 'string' || page.length > 2000)) ||
      (expanded !== undefined && typeof expanded !== 'boolean')) throw Error('Expected the current mapped proposal view.')
  const address = frame ? reviewUrl(map.origin, { frame, page, expanded }) : page || undefined
  const next = proposalContext(map, address, currentContext?.frame ? currentContext : undefined)
  const set = proposal.alternatives
  if (choice && set && choice.setId === set.setId && set.choices?.some(option => option.id === choice.choiceId)) {
    next.choice = { setId: set.setId, choiceId: choice.choiceId }
  }
  return next
}

export async function writeSession(directory, record, creating = false) {
  const path = sessionFile(directory)
  if (creating) return writeFile(path, JSON.stringify(record), { flag: 'wx', mode: 0o600 })
  await replaceText(path, JSON.stringify(record))
}

async function replaceText(path, data, existing = true) {
  const temp = path + '.' + randomUUID()
  await writeFile(temp, data, { flag: 'wx', mode: 0o600 })
  try {
    if (existing) await rename(temp, path)
    else await link(temp, path)
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
}

export async function publishProposalLink(path, data, predecessors) {
  const next = JSON.stringify(data)
  const previous = optionalText(path)
  if (previous === next) return next
  if (previous !== undefined) {
    const current = JSON.parse(previous)
    if (current.originalOrigin !== data.originalOrigin ||
        (!predecessors.includes(current.proposalOrigin) && current.proposalOrigin !== data.proposalOrigin)) {
      throw Error('Another proposal is already linked to this canvas.')
    }
  }
  await replaceText(path, next, previous !== undefined)
  return next
}

export async function unusedProposalPort(state) {
  const path = join(state, 'bindings.json')
  for (let attempt = 0; attempt < 10; attempt++) {
    const reserved = JSON.parse(optionalText(path) ?? '{}')
    const listener = createServer()
    const port = await new Promise((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', () => {
        const { port } = listener.address()
        listener.close(error => error ? reject(error) : resolve(String(port)))
      })
    })
    if (port !== '5188' && !Object.hasOwn(reserved, 'http://127.0.0.1:' + port)) return port
  }
  throw Error('No unused development port for the refreshed proposal. Retry Refresh.')
}
