# A5 Gui source-backed alternatives

Run 20261130-r01 · P2 public development candidate

A5 tests whether Gui's shared-build switch can expose two interactive alternatives to one existing authored owner through the Inspector workspace. The public development subject is Tasker's Calendar viewing-month heading from historical Calibration 09. This tests the switch and a bounded source request, Keep, and Discard path.

## Candidate and scope

- Inspector B1 is `24cd8ffa3434f2733db1629f1fa6ac0d8ea9770c`, tree `e3420f33900e30a0e5c62baed3e2159c4f4ca0f8`.
- [Gui's pinned switch contract](https://github.com/brijr/gui/blob/346148c07c0e3df86c8bb0d7a8a8105b9eca47c7/docs/variations.md) and [implementation](https://github.com/brijr/gui/blob/346148c07c0e3df86c8bb0d7a8a8105b9eca47c7/src/main/variations.ts) are from commit `346148c07c0e3df86c8bb0d7a8a8105b9eca47c7`, tree `4e267680af74e2db19d6ae4243785bab15019f25`. See [license](upstream/LICENSE) and [notices](upstream/NOTICE).
- [Public Tasker](https://github.com/Dalvelac/Tasker/tree/bd697c0cc8e6091868400219076d6ff317c9ae40) commit `bd697c0cc8e6091868400219076d6ff317c9ae40`, tree `70a728aaecd2f4c57e9bbf9f218441a588317bfe`, supplies the ordinary Vite app and Cloudflare D1 backend. The prior [public Calibration 09 replay](https://github.com/SAAF1/localhost-inspector/commit/3fec49a) supplies the observed Calendar use. The public harness maps one ordinary route and pre-authors its two source options. Its agent request artifacts record the normal toolbar workflow separately from the public fixture's deterministic writes.
- The candidate supports one active set of exactly three options in a clean, committed, source-mode Vite project. The source worker edits one existing unstaged JSX or TSX owner file, preserving natural sharing. The source-generation endpoint has no hardcoded Tasker selectors or paths. Repeated rendered roots are admissible when they agree on the observed ID.
- Inspector's journal, edit commit path, authored transaction admission, and source completion gate remain the authority for ordinary previews. Source alternatives share the app's form state, localStorage, data, and build. Persistent direct edits scoped to an individual alternative, promotion Undo, static canvas captures per alternative, and upstream refresh/migration are outside this candidate's supported envelope.
- The server holds session metadata in memory. The same origin retains its app choice in localStorage across a reload. A new profile has its own app choice. Stopping the workspace process loses registration and its Discard checkpoint while source and independently stored browser state remain accessible. Cleanup after this requires reviewing the source. A helper restart does not itself persist or retire set metadata.

## Ordinary entry

1. Serve an approved disposable checkout using its ordinary workspace with `INSPECTOR_GUI_VARIATIONS=1` in the server environment. For the source-mode entry use `npm run preview:project -- APP_DIRECTORY PORT MAP_DIRECTORY`. Open the workspace in installed Inspector, bind the helper to the same served source root, and attach normally.
2. Command-click one rendered occurrence. Open **Alternatives** in the live workspace toolbar. Enter an ordinary design request and select **Create source request**. Copy the generated JSON to the coding agent working in the served app root. The context includes the selected element's route, tag, excerpt, classes, set ID, and current source checkpoint. The agent locates the owner in source.
3. Enter the two alternatives the agent returns as an array of `{ "id": "...", "name": "..." }` and select **Show alternatives**. The active name is offered only after Inspector observes the target ID on the current app document, both at initial activation and on later navigation through alternatives. **Retry switch** repeats a failed request.
4. Select **Keep this** for the verified selection. Give the new source request to the agent. It removes losing alternatives and all switch plumbing. **Check source cleanup** records source cleanup and asks the operator to verify the normal build. It does not retire ordinary pending edits or assert that the selected styling survived.
5. In a separate disposable trial, **Discard alternatives…** confirms the scope before touching source. It restores exactly the owner file registered to that set. A later edit to that file or a change of Git HEAD conflicts. Other files are outside the restoration. Cancel leaves work in place.

## Reproduce the public development evidence

The [public GitHub Actions workflow](https://github.com/SAAF1/localhost-inspector/actions/workflows/public-a5-gui.yml) checks out exact public pins and runs primary, switch/discard, shared-build and restart trials in separate hosted environments. Each run publishes exact generated requests, source diffs, event chronology, computed style observations, and installed-workspace screenshots. Browsers, processes and backend state are disposable. The workflow uses read-only repository permissions.

Local form, on a supported Chromium host:

```sh
npm ci
npx playwright install chromium
npm run build
git clone https://github.com/Dalvelac/Tasker.git "$A5_TASKER"
git -C "$A5_TASKER" checkout --detach bd697c0cc8e6091868400219076d6ff317c9ae40
npm --prefix "$A5_TASKER/tasker-web" ci
node tests/pilots/gui/tasker-variation.mjs "$A5_TASKER/tasker-web" "$A5_EVIDENCE" primary
```

Use a fresh Tasker source checkout and evidence directory for each trial. The public Tasker proxy uses port 8788, which must be free. Other ports are assigned per trial. See `events.ndjson` for process groups and their exact stop commands. The driver closes owned browser contexts, verifies service exits and checks for occupied listener ports. The accepted source and companion diff are left in the disposable source checkout for review.

The public source script intentionally knows its Calendar owner and variant styling. That deterministic diagnostic can establish switch behavior, selection integrity, source cleanup, and preserved application interactions. Actual coding-agent execution, independent app transfer, and matched preparation/maintenance remain separately measured outcomes.
