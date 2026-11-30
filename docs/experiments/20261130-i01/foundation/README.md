# W0 installed Studio foundation

Run `20261130-i01`, protocol 1.0, claim `a4b14fbf-c50f-4aec-a4a0-27b8b294336b`. O0 passed on the public Shadcn Admin Tasks regression. This trial used the installed extension and its attached live Studio frame. The separate durable-canvas preflight verified the launch and helper topology over HTTP.

| Identity | Verified value |
| --- | --- |
| Product M and control C | `df05c9d1334c742110bfb90794e38dcaf1369a0b`, tree `70feee13fd67cbb8abe458a1a12c3b47d15cce56`. No product or app changes were needed. |
| Actual hosted driver | `429e2a7a2f4da14c4c3cc4d3eeec8da65f554aad`, tree `e0f58d68f784d35dc9bd581d677d233805e4ab9f`. |
| Build | Runtime extension SHA-256 aggregate `b73d857d31feca42e85204feea8e07f5f2be2136cb2148498f843fc0eda775fa` over 56 sorted path/file-digest pairs. |
| Subject | `designs/shadcn-admin`, same checkout as driver, subtree `a70bc12a7d8469f527f38a9dcf1628fc74f54c41`, clean before and after. Pinned pnpm 10.32.1, Vite 8.0.8 and Tailwind 4.2.2. |
| Ordinary build | `designs/shadcn-admin/dist`, digest `0d5c2427fa2590167682f01317688b3cc80996ee020a857b6c1143c49b211861`. The observed workspace and app ran from the live Vite source host. |
| Browser | Linux Node 24.22.3, Playwright 1.65.0, sandboxed Chrome for Testing `158.0.8127.18`, full Chromium executable from Playwright revision 1254. |
| Official results | `npm run check` 50/50, `npm run test:browser` 195/195, `npm run build` passed. [Check job](https://github.com/SAAF1/localhost-inspector/actions/runs/46455569266/job/141977500604) |

## Installed workflow

- The source host served `/__inspector-flow/?page=%2Ftasks` on 5257. The real helper refused a wrong working copy using `lsof` PID and cwd verification, then bound the intended source on the same port. The built extension registered its real service worker and paired through options.
- Command-click selected the live **Create** button. The visible outline matched its bounds. The Chrome attachment and active iframe agreed on document `5D44BEE2271F0EBB06FE84DC98EC2CF7`. Viewport after docking was 960×1024 inside a 1480×1024 browser at 1× device and visual scale. The app was light theme and the first visible task was `TASK-9366`. [Selected screenshot](hosted-pass/01-selected.png)
- A normal Corner radius edit rendered `8px → 19px` and saved operation `251e27d2-657f-4331-b4da-45bfc5944e65` to revision 1. The neighboring **Import** button stayed at `8px`, and the app record and document stayed the same. [Saved screenshot](hosted-pass/02-saved-edit.png) · [Raw revision 1 journal](hosted-pass/journal-after-edit.json)
- **Edits → Undo last preview** retired the operation at revision 2, restored computed radius to `8px`, and cleared the temporary inline declaration. Create Task still opened and Escape closed it. The immediate Design screenshot still shows `19` in its Corner radius field while the actual button and Edits badge have reverted. The observer did not time or verify the field's eventual refresh. [Undo screenshot](hosted-pass/03-undone.png) · [Raw revision 2 journal](hosted-pass/journal-after-undo.json)
- Browser PID `3206` closed through its persistent context. Studio group `3102` and helper group `3192` stopped via `kill -TERM -- -3102` and `kill -TERM -- -3192`. Ports 5188 and 5257 and the private profile had no remaining processes. The live preview was closed. [Timed process and workflow record](hosted-pass/timeline.json)

[Successful workflow and artifact](https://github.com/SAAF1/localhost-inspector/actions/runs/46456386883/artifacts/15396742702), ZIP SHA-256 `5423853b16397e8682a2890038232a029f818042c1909735dae969dcd6729a25`. The archive contains only public trial evidence. Pairing credentials and Chrome profiles stayed in disposable state.

## Earlier attempts

| Attempt | Direct result | Evidence |
| --- | --- | --- |
| Local Work setup | `/usr/bin/chromium --version` found its launcher, but `/usr/lib/chromium/chromium` was absent. Matching Chromium download failed HTTP 403 at `cdn.playwright.dev`; local browser checks could not launch. `/usr/sbin/lsof` was absent. The locked app install and build passed. The actual source-mode HTTP host opened and closed cleanly. | Work preflight and the recorded hosted fallback |
| First hosted job | GitHub rejected job-scoped `runner.temp` during workflow validation; zero jobs were allocated. Evidence directory moved to a runtime step. | [Run 46455299835](https://github.com/SAAF1/localhost-inspector/actions/runs/46455299835) |
| First installed observation | Genuine attach and normal selection, then observer stopped because a query-bearing exact Chrome tab query returned no tab. The retry uses the loopback origin to resolve a tab and its verified tab ID thereafter. Both listeners and browser exited. | [Run 46455569241](https://github.com/SAAF1/localhost-inspector/actions/runs/46455569241) · [Original artifact](failed-46455569241.zip) |
| Second installed observation | Selected and saved the real edit, then observer failed to find Undo while the Design tab was open. The retry opens Edits and invokes the visible Undo. Both listeners and browser exited. | [Run 46455988205](https://github.com/SAAF1/localhost-inspector/actions/runs/46455988205) · [Original artifact](undo-navigation-46455988205.zip) |

## Reuse the launch paths

Use the tested hosted driver commit for a clean rerun. With the locked dependencies, ordinary app build, built extension, matching full Chromium and real `/usr/sbin/lsof` in place, run `node tests/pilots/studio-foundation/installed.mjs EVIDENCE_DIRECTORY`, with the evidence directory outside the checkout. The observer owns an isolated profile, map and helper state, loopback 5257 and fixed helper port 5188. On Linux with `lsof` under `/usr/bin`, the hosted runner can add a symlink to the actual executable. [Compressed raw setup log](hosted-pass/setup.log.gz)

The helper-backed durable workspace uses the same source but a saved canvas directory. After generating a capture with the product mapper or the public one-frame map, run the following in order with disposable absolute paths and unused ports.

1. Start `node scripts/flow/serve.mjs --source "$app" "$original_port" "$capture"` to establish the ordinary source listener. Run `node local-helper.mjs "$state" bind "$original_port" "$app"`, then stop the seed listener.
2. Run `node scripts/flow/canvas.mjs init "$canvas" "$capture"` and start `node local-helper.mjs "$state" serve`. Run `INSPECTOR_CANVAS_HELPER_STATE="$state" node scripts/flow/serve.mjs --source "$app" "$original_port" "$canvas"`.
3. `node scripts/preview-session.mjs start "$proposal" "$canvas" "$state" "$candidate_port" /tasks` prints the original and candidate workspace URLs after both real bindings exist. Use the returned URLs and the two independent helper journal identities. Standalone Studio attachment and the durable embedded editor have different entry paths.
4. Stop the proposal launcher with SIGTERM, then the original server and helper. Verify the temporary `proposal-preview.json` link and all three listeners are gone before using those ports again.

The Work preflight exposed real `/usr/bin/lsof` at `/usr/sbin/lsof` only inside a private user and mount namespace via `unshare --user --map-root-user --mount`. No system path was modified. The served original had `data-canvas-editor` and same-origin `/tasks` load through the real helper returned revision 0. The proposal served actual Vite source from its own working copy, and both source bindings verified with different journals. The normal proposal stop removed its link. All listeners exited. This separate preflight exercised no browser gestures in the embedded editor. [Durable launch and cleanup log](durable-preflight.log)
