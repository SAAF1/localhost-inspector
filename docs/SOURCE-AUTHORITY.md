# Source verification and recovery

The local helper and Studio retire journal work only after a trusted observer checks the ordinary application. The observer should confirm the requested value, representative uses of the authored owner and an unaffected comparison with previews off. The receipt binds those observations to source and optional built artifact bytes, the project or proposal, the journal revision and operation IDs, the application endpoint and build identity. For alternatives it also binds the set, revision, choice and request. Source bytes and the journal revision are checked again at publication.

## Complete a local handoff

Export the handoff and inspect the current authored owner. After writing the source, select the exact pending IDs in a JSON request with `operationIds`. Include relative `artifactPaths` when verifying a separate output directory. Use a trusted local observer you control which exports `observe(basis, { project })`, checks ordinary rendering and returns `{ endpoint, buildId, evidence }`. `evidence` is an array of references to the direct observations. Throw if any required check fails. The observer for the installed fixture is a working example.

```sh
node local-helper.mjs "$state" verify-source "$port" request.json observer.mjs > proof.json
```

Include the decoded object from `proof.json` in the completion report as `proof`. Use the project ID, revision and `verified` array of `{ id, summary }` from the same checked handoff. Then submit the existing `complete` command.

```sh
node local-helper.mjs "$state" complete "$port" report.json
```

A qualified authored radius write records its plan under the original pending operation before writing, then writes the exact checked file. On reopen, exact written bytes allow ordinary verification to resume for the same operation. Exact before bytes leave the operation retryable, and unexpected controlling bytes need conflict review. Accepting a latest qualified operation records older operations in its proven lineage as superseded. Independent pending operations remain in the journal.

## Apply, verify and accept a source proposal

Candidate and original source each require an ordinary observation. A trusted observer receives the current basis, including `stage` and `source.root`. Use the ordinary application for that root. The merge preserves compatible existing dirty changes and keeps the original Git index intact. As a result, the applied original source may differ from the observed candidate.

```sh
node scripts/proposal.mjs apply "$proposal" candidate-observer.mjs
node scripts/proposal.mjs accept "$proposal" original-observer.mjs
```

After `apply`, the proposal remains `awaiting-original-verification`. The original before and applied source remain reachable as private Git checkpoints. If application is interrupted or the original observation fails, use the recovery action before discarding or retrying the source work.

```sh
node scripts/proposal.mjs recover "$proposal"
```

Recovery uses the checked reverse patch from the actual original before and applied result. Later compatible work is preserved. An overlap leaves the current files and checkpoints available for review. The feature covers an unaccepted source application. Preview gesture Undo remains a separate action, and accepted source reversal is outside this release.

Refreshing a draft creates a successor that keeps its semantic set, choice, requests and private checkpoints. Restart the candidate preview with the successor and a new available port, then use that port for subsequent reopens. The predecessor remains available for inspection, and its old proof cannot authorize the successor. Active alternatives require the same exact authored owner file as the retained prepared or cleaned checkpoint. An edit inside that file needs reconciliation before Refresh or Apply can continue. Compatible edits in other files can carry forward.

Inspector writers sharing the same working copy serialize through a local lock. Other editors can write independently. The source checks reject stale proof at the tested publication boundary, and a detected interrupted or conflicting write retains recovery state. Internal directory aliases use the same verified source and artifact inputs as their canonical targets. Links that lead outside the working copy, outside those inputs, or into a directory cycle cannot produce a receipt.
