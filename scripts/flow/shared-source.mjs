import { randomUUID } from 'node:crypto'
import { requalifyOnlookSource, writeOnlookRadius } from '../../integrations/onlook-v1/source-write.mjs'
import { inspectSourceWrite, revalidateSharedSource, sourceVerificationBasis, verifySource, writeQualifiedSource } from '../../source-verification.mjs'

function eligibleOperations(state) {
  return state.operations.filter(operation => operation.status === 'pending' &&
    operation.changes.length === 1 && operation.changes[0].property === 'border-radius' &&
    operation.changes[0].authoredOwner)
}

export function sharedSourceController(sourceRoot, journal, ordinary) {
  const tickets = new Map()
  return {
    async handle(message) {
      const state = await journal.sourceState()
      if (state.sourceRoot !== sourceRoot) throw Error('Reconnect the journal belonging to this source application.')
      const operations = eligibleOperations(state)
      if (message.type === 'list') return {
        revision: state.revision,
        operations: operations.map(({ id, changes: [change] }) => ({
          id, requested: change.requested, route: change.route, tag: change.target.tag,
        })),
      }
      if (message.expectedRevision !== state.revision) throw Error('The pending edits changed. Reopen the current list.')
      const operation = operations.find(row => row.id === message.id)
      if (!operation) throw Error('This shared edit is no longer the current pending choice.')
      const change = operation.changes[0]
      if (message.type === 'revalidate') {
        return revalidateSharedSource({ sourceRoot, journal, operationId: operation.id,
          expectedRevision: state.revision, observed: message.observed,
          admit: oldOwner => requalifyOnlookSource(sourceRoot, oldOwner) })
      }
      if (message.type === 'confirm') {
        const ticket = tickets.get(operation.id)
        if (!ticket || ticket.id !== message.ticket) throw Error('Open a fresh ordinary application review.')
        const receipt = await verifySource(ticket.basis, basis => ordinary.observe({
          stage: 'handoff', basis, review: ticket.review, confirmation: message.confirmation,
        }))
        await journal.completeSource({ receipt, verified: [{ id: operation.id, summary: message.confirmation.outcome }] })
        tickets.delete(operation.id)
        return { accepted: true, revision: (await journal.sourceState()).revision }
      }
      if (message.type !== 'prepare') throw Error('Unknown shared source action.')
      const snapshot = await journal.handle({ type: 'load', route: message.route })
      if (snapshot.route !== change.route) throw Error('Return to the saved edit’s app page before reviewing its source.')
      const prior = await inspectSourceWrite({ sourceRoot, journal, operationId: operation.id })
      const phase = prior?.status
      if (phase === 'conflict') throw Error('The source changed after the shared edit was written. Review the conflicting work before continuing.')
      if (phase !== 'awaiting-verification') {
        await writeOnlookRadius({ sourceRoot, change, expectedBasis: await journal.sourceBasis() },
          request => writeQualifiedSource({ ...request, journal, operationId: operation.id, expectedRevision: state.revision, owner: change.authoredOwner }))
      }
      const current = await journal.sourceState()
      const basis = sourceVerificationBasis({ stage: 'handoff', projectId: current.projectId, source: await journal.sourceBasis(),
        journal: current, operationIds: [operation.id] })
      const review = await ordinary.begin({ stage: 'handoff', basis, record: { sourceRoot }, alternatives: { route: message.route } })
      const id = randomUUID()
      tickets.set(operation.id, { id, basis, review })
      return { ticket: id, url: review.url, revision: current.revision }
    },
  }
}
