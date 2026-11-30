# Relay an exact source request during a hosted trial

Use the normal **Alternatives** toolbar and agent handoff described in [the candidate guide](README.md). An operator with the app checkout can paste the request directly into the coding agent and register its response in Inspector. The relay below is test infrastructure for a source worker who cannot write into the test runner's checkout.

The runner saves the exact product request and waits for its source response without closing the browser, changing runtime identity, or rewriting a set ID. Run the two source steps against the same original set. The worker uses the normal user request and product context. It receives no evaluator-owned app selectors, expected values, source diagnosis, or fallback patch.

## Run the public reference workflow

In a supported disposable environment, start the reference Tasker driver in `source-worker` mode using a dedicated response location. The rest of the launch and browser setup is the [public Tasker recipe](README.md). For a test of another app, the evaluator uses that app's ordinary preparation and visible selector while reusing the generic `createSourceWorkerExchange` module.

```sh
A5_SOURCE_RESPONSES="$A5_RESPONSE_DIRECTORY" \
  node tests/pilots/gui/tasker-variation.mjs "$A5_TASKER/tasker-web" "$A5_EVIDENCE" source-worker
```

A remote hosted observer can instead set `A5_SOURCE_RESPONSE_REMOTE` to an approved read-only Git URL and `A5_SOURCE_RESPONSE_REF` to a dedicated `refs/heads/experiment/...` ref. The runner fetches the ref into a separate temporary bare Git directory. The subject receives no repository write access. The implementation, normal app source clone, and worker response ref each have separate paths. A hosted step may run the driver in the background, wait for its request file, and publish that exact file in the next step while the same driver stays open. Publish requests and responses only to storage approved for the trial's visibility.

The first source request appears at `generate-request.json` after normal Command-click selection and request creation. Keep generates `keep-request.json` after rendered-ID acknowledgment and user selection. Each file is written atomically. No new request is synthesized after the browser session closes.

## Return exactly one source change per request

Place these files in the response directory or commit them to the dedicated response ref. Use the set ID and stage in the exact delivered request.

- `responses/<set>/generate.json` and `responses/<set>/generate.diff`.
- `responses/<set>/keep.json` and `responses/<set>/keep.diff`.

The JSON has four required fields. `kind` is `generate` or `keep`, `set` matches the request, `requestSha256` hashes the exact request bytes, and `patchSha256` hashes the exact patch bytes. Generation includes the worker's original `variants` array. In local delivery, finish the diff before publishing its JSON receipt. For Git delivery, commit both together.

Use a normal Git patch touching one existing JSX or TSX file relative to the app checkout's Git root. Generation starts from the original source. Keep starts from the exact generated source so its patch applies to the currently serving owner. Capture the Keep comparison in a disposable comparison checkout or index and leave the runner's working tree and index alone. The test checks and applies the patch, verifies source through the original workspace and retains exact request and response bytes. Git-mode records also include the observed response commit.

Each stage stops after five minutes of observation. After a timeout, retain its recorded inputs, source state, and partial artifacts. The public `source-worker-replay` mode reproduces the response from a previous public run by changing its old set ID to the new session's ID. That mode is useful for a known-case diagnostic and does not supply evidence of uninterrupted or independent transfer.
