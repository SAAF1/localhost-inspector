import { spawn } from 'node:child_process'
import { createProposal, readProposal, refreshProposal } from './proposal.mjs'
import { proposalContext, reviewUrl } from './proposal-context.mjs'
import { once } from 'node:events'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { candidateHandoff, helperResult } from './proposal-journal.mjs'
import { refreshDelivered, refreshRequest, refreshResult } from './flow/proposal-refresh.mjs'
import {
  activeProposal, optionalText, publishProposalLink, requestedRefreshContext, savedSession, unusedProposalPort, writeSession,
} from './flow/proposal-refresh-session.mjs'

export { candidateHandoff, checkAcceptance, checkRefresh } from './proposal-journal.mjs'

const json = path => JSON.parse(readFileSync(path, 'utf8'))
const host = fileURLToPath(new URL('flow/serve.mjs', import.meta.url))
const originFor = port => 'http://127.0.0.1:' + port

function spawnCandidate({ source, port, mapRoot, original }) {
  const child = spawn(process.execPath, [host, '--source', source, port, mapRoot, '--original-port', original.port], {
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
  })
  const exit = once(child, 'exit')
  let readyText = ''
  const ready = new Promise(resolveReady => child.stdout.on('data', chunk => {
    readyText = (readyText + chunk).slice(-8192)
    if (readyText.includes('Inspector project preview listening on ' + port)) resolveReady()
  }))
  return { child, exit, ready: Promise.race([ready, exit.then(() => { throw Error('Proposal server stopped before startup.') })]) }
}

async function start(directory, mapDirectory, stateDirectory, port, activeUrl) {
  if (!/^\d+$/.test(port) || +port < 1024 || +port > 65535 || +port === 5188) throw Error('Choose an available development port.')
  const state = realpathSync(stateDirectory)
  const mapRoot = realpathSync(mapDirectory)
  const map = json(join(mapRoot, 'map.json'))
  const original = new URL(map.origin)
  if (original.protocol !== 'http:' || original.hostname !== '127.0.0.1' || !original.port || original.port === port) {
    throw Error('Expected a mapped loopback app and a separate proposal port.')
  }
  const saved = savedSession(directory)
  if (saved && (saved.port !== port || saved.state !== state)) throw Error('Reopen using the original journal directory and proposal port.')
  const basis = helperResult(state, 'handoff', original.port)
  if (!existsSync(join(directory, 'proposal.json'))) createProposal(basis.project.source, directory)
  const linkPath = join(mapRoot, 'proposal-preview.json')
  const owned = new Set()
  let current
  let linkData
  let outcome
  let switching
  let stopping = false
  let complete
  const finished = new Promise(resolve => { complete = resolve })
  function stop() {
    stopping = true
    for (const session of owned) session.child.kill()
    complete()
  }
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)

  function linkOrigins(prior) {
    return prior.flatMap(ancestor => {
      const previous = savedSession(ancestor)
      return previous?.state === state ? [originFor(previous.port)] : []
    })
  }

  async function open(next, requestedPort, entry, from) {
    const { directory, proposal, prior } = next
    if (proposal.sourceRoot !== basis.project.source || proposal.status === 'accepted') throw Error('Expected an open proposal from this app.')
    const stored = savedSession(directory)
    if (stored && stored.state !== state) throw Error('Reopen using the original proposal journal directory.')
    const port = stored?.port ?? requestedPort ?? await unusedProposalPort(state)
    const origin = originFor(port)
    const source = proposal.appRoot
    const retained = stored?.context ?? proposal.context
    const activeEntry = entry || (!retained && map.frames.find(frame => !frame.steps?.length)?.route)
    const selected = proposalContext(map, activeEntry, retained)
    const context = requestedRefreshContext(map, proposal, { choice: retained?.choice }, selected)
    const candidate = { ...spawnCandidate({ source, port, mapRoot, original }), directory, origin }
    owned.add(candidate)
    candidate.exit.then(([code, signal]) => {
      if (current === candidate && !stopping) {
        if (code !== 0 && !['SIGINT', 'SIGTERM'].includes(signal)) outcome = Error('Proposal server stopped unexpectedly.')
        stop()
      }
    }, error => {
      if (current === candidate && !stopping) { outcome = error; stop() }
    }).finally(() => owned.delete(candidate))
    function requireRunning() {
      if (stopping || candidate.child.exitCode !== null || candidate.child.signalCode) {
        throw Error('The proposal preview stopped before it was connected. Refresh again to reopen it.')
      }
    }
    try {
      await candidate.ready
      requireRunning()
      const binding = helperResult(state, 'bind', port, source)
      if (stored && binding.id !== stored.binding) throw Error('The original proposal journal is unavailable.')
      const { skipped } = stored ? { skipped: stored.skippedRegistrations } :
        helperResult(state, 'copy-registrations', from && !from.child.killed ? new URL(from.origin).port : original.port, port)
      const record = { state, port, binding: binding.id, context: context.frame ? context : undefined, skippedRegistrations: skipped }
      if (!stored || JSON.stringify(record) !== JSON.stringify(stored)) await writeSession(directory, record, !stored)
      requireRunning()
      linkData = await publishProposalLink(linkPath, { originalOrigin: original.origin, proposalOrigin: origin, context }, linkOrigins(prior))
      requireRunning()
      candidate.record = record
      candidate.context = context
      current = candidate
      candidate.child.on('message', message => dispatch(candidate, message))
      const candidateWorkspace = reviewUrl(origin, context)
      console.log(JSON.stringify({ workspace: reviewUrl(original.origin, { ...context, expanded: true }), candidateWorkspace,
        skippedRegistrations: skipped, candidateSource: source, originalSource: basis.project.source,
        originalPendingOperations: basis.operations.length, originalPendingStyles: basis.textStyleDefinitions?.length ?? 0 }))
      return { workspace: candidateWorkspace }
    } catch (error) {
      candidate.child.kill()
      throw error
    }
  }

  async function refresh(session, context) {
    const currentRecord = readProposal(session.directory)
    if (currentRecord.status === 'draft') {
      const retained = requestedRefreshContext(map, currentRecord, context, session.context)
      await writeSession(session.directory, { ...session.record, context: retained.frame ? retained : undefined })
      const destination = join(dirname(session.directory), 'proposal-refresh-' + randomUUID())
      await refreshProposal(session.directory, destination)
    }
    const next = activeProposal(session.directory)
    if (next.directory === session.directory) throw Error('Finish source recovery or verified review before refreshing this proposal.')
    return open(next, undefined, undefined, session)
  }

  function dispatch(session, message) {
    if (message?.type === refreshDelivered && message.id === session.delivered) {
      session.child.kill()
      return
    }
    if (message?.type !== refreshRequest || typeof message.id !== 'string') return
    const respond = (result, error) => {
      if (session.child.connected) session.child.send({ type: refreshResult, id: message.id, result, error }, () => {})
    }
    if (switching || current !== session || stopping) {
      respond(null, 'A proposal refresh is already in progress. Reopen the proposal from Studio when it is ready.')
      return
    }
    switching = refresh(session, message.context).then(result => {
      session.delivered = message.id
      // Keep the owned old server alive until its HTTP response reaches the
      // browser. A disappeared client cannot keep the old listener indefinitely.
      const timer = setTimeout(() => session.child.kill(), 4000)
      timer.unref()
      void session.exit.then(() => clearTimeout(timer), () => clearTimeout(timer))
      respond(result)
    }, failure => respond(null, failure.message)).finally(() => { switching = null })
  }

  try {
    const next = activeProposal(directory)
    // An invocation for a superseded directory is a recovery entry point.
    // Its original launch port and seed route must not replace the newer session.
    const relocated = next.prior.length > 0
    await open(next, relocated ? undefined : port, relocated ? undefined : activeUrl)
    await finished
    if (outcome) throw outcome
  } finally {
    stop()
    await switching
    await Promise.allSettled([...owned].map(session => session.exit))
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    if (linkData && optionalText(linkPath) === linkData) await unlink(linkPath)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [action, directory, ...args] = process.argv.slice(2)
  if (action === 'start' && directory && args.length >= 3 && args.length <= 4) await start(resolve(directory), ...args)
  else if (action === 'handoff' && directory && !args.length) console.log(JSON.stringify(candidateHandoff(resolve(directory)), null, 2))
  else throw Error('Usage: preview-session.mjs start PROPOSAL MAP_DIRECTORY HELPER_STATE PORT [ACTIVE_URL] | handoff PROPOSAL')
}
