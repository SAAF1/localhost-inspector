import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readProposal } from '../proposal.mjs'
import { canvasHelper, proposalCanvasHelper } from './canvas-helper.mjs'
import { variantJournal, handleVariantInspector } from './variant-journal.mjs'
import { projectUsesTailwind4 } from '../../integrations/onlook-v1/prepare.mjs'
import { createGuiAlternativesHandler } from './gui-variation-source.mjs'
import { createProposalRefreshHandler, proposalRefreshSession } from './proposal-refresh.mjs'
import { ordinarySourceReview } from './ordinary-source-review.mjs'
import { sharedSourceController } from './shared-source.mjs'

// Proposal directories are registered by the launcher. The browser never
// chooses the checkout, the source store, or the journal to complete.
export async function studioSourceTools({ appRoot, mapRoot, comparison, origin, originalEditor }) {
  const review = ordinarySourceReview()
  const proposalDir = dirname(appRoot)
  if (comparison?.role === 'proposal' && existsSync(join(proposalDir, 'proposal.json'))) {
    const record = readProposal(proposalDir)
    if (record.appRoot !== appRoot) throw Error('The proposal source directory changed.')
    const journal = await canvasHelper(mapRoot, record.sourceRoot, comparison.otherOrigin) ||
      variantJournal(mapRoot, 'original', { sourceRoot: record.sourceRoot, seed: 'inspector-state.json' })
    // The launcher verifies and binds the listening process after Vite starts.
    const editor = { async handle(message) {
      const paired = await proposalCanvasHelper(proposalDir, origin)
      if (!paired) throw Error('The candidate journal is connecting. Reopen the proposal when its preview is ready.')
      return paired.handle(message)
    } }
    return { editor, gui: createGuiAlternativesHandler({ appRoot, origin, journal, ordinarySourceReview: review }),
      refresh: process.connected ? createProposalRefreshHandler(origin) : undefined,
      refreshContext: () => proposalRefreshSession(proposalDir), close: review.close }
  }
  if (originalEditor && projectUsesTailwind4(appRoot)) {
    const controller = sharedSourceController(appRoot, originalEditor, review)
    return { shared: (request, response) => handleVariantInspector(request, response, new URL(origin), controller), close: review.close }
  }
  return {}
}
