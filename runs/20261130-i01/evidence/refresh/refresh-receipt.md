# Studio proposal refresh receipt

The launcher changes are at `b92576946d2dfc35702d34a6886efd622bb2f19b`, `960edc2f530d70246327bc1f70cbaa9de397316e`, and `4b27ec9bf060c94f02ddb8e0235a80bcd4ab8cbe`. The final tested integration is `ee2d94f0501b0179ff72ae409ef5a8d843a714b2`, built from W6 `614538a` plus the startup guard.

| Check | Observation |
| --- | --- |
| Incoming source | A developer clone committed a heading change. The original checkout pulled it fast-forward-only and its running Vite endpoint served the new bytes. The earlier candidate still served its old heading. |
| Refresh and rebind | Same-origin Studio HTTP refresh started a distinct physical successor on a new loopback origin and bound the actual listener through the existing helper. The successor served the incoming heading, retained the candidate radius treatment, and reopened the same mapped route and filter. The original Studio map linked it. |
| Semantic continuity | The successor retained the set, request, option preference, and one preexisting disjoint pending edit in the original journal. Its changed source basis made the prior request stale and the earlier render acknowledgement was rejected. |
| Map-link conflict | A disposable conflicting map link produced HTTP 409 after the successor was recorded. The unlinked listener closed. Clearing the conflict and retrying reused the same successor and binding. |
| Stopped listener between bind and link | The test preload terminated the actual Vite child owned by the launcher at the atomic link rename and waited for its exit. The baseline advertised the dead listener in an HTTP 200 response. With the guard the old launcher answered HTTP 409. Retrying used the recorded successor and the same binding, while the original journal stayed at its initial revision. |
| Cold reopen | Reopening from the predecessor command after SIGKILL used the same successor, binding, route filter, and choice preference. The earlier assembly instead overwrote the filter with the command's bootstrap route. |
| Cleanup | Every owned original/candidate listener closed. The launcher removed its link on its final normal exit. |

`npm run check` passed all 71 tests and `npm run build` passed. The smoke used actual Vite, Git, helper verification and HTTP routes, with a synthetic prepared alternatives set. Browser chooser painting and app-specific record reopening remain integrated-browser checks. The successor's new origin requires an app to reconstruct its own route and any origin-scoped data.

- [Reproducible smoke driver](studio-refresh-smoke.mjs)
- [Test-only stopped-listener injection](stop-before-link.mjs)
- [Lost route filter before repair](attempt-03-route-baseline.json)
- [Cold route fix](attempt-04-fixed.json)
- [Map-link conflict and retry](attempt-07-w6-recovery.json)
- [Stopped listener after repair](attempt-08-stopped-listener.json)
- [Stopped listener before repair](attempt-09-stopped-listener-baseline.json)

Run the stopped-listener companion from the `refresh-smoke` checkout with dependencies installed and Vite available from the sibling public DrawDB checkout. The driver creates and removes its own fixture and uses ports 5661 and 5662 plus the allocated successor port.

```sh
NODE_OPTIONS="--import=$PWD/../refresh-evidence/stop-before-link.mjs" INJECT_STOP_BEFORE_LINK=1 \
  node ../refresh-evidence/studio-refresh-smoke.mjs ../refresh-evidence/repeat-stopped-listener.json
```
