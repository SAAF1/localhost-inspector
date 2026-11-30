# A5 public Tasker calibration

The installed Inspector workspace switched the real Tasker Calendar between Original, Compact and Emphasis. On the pre-authored public trial, Inspector confirmed the live owner at 28px, 23px and 34px. Calendar month controls continued to work and the protected view heading and month metadata stayed at 30px and 12px. A draft and a real D1-backed task remained available across variants. The selected 34px styling survived workspace reload and rendered in an ordinary fresh Tasker build after Keep and source cleanup. A fresh profile while the server remained open could see the set and started on Original. [Public retry run](https://github.com/SAAF1/localhost-inspector/actions/runs/46409572315) · [primary artifact](https://github.com/SAAF1/localhost-inspector/actions/runs/46409572315/artifacts/15372104618).

| Trial | Observed result |
|---|---|
| Initial switch fault | The real event reached the app and storage held `compact`. The injected app read returned `original`, which the live markup still showed. The verified label stayed empty and Keep was disabled. Retry confirmed Compact after the fault was removed. |
| Later switch fault | The real event requested `emphasis`. The injected app read returned `compact`. The toolbar retained the verified Compact label. Retry confirmed Emphasis. |
| Discard companion | Cancel left source in place. A later edit in the tracked owner caused a visible conflict and Cancel preserved it. After the disposable conflict edit was removed, Discard restored only the owner's original content and retained a later edit in another source file. |
| Shared build | The intentional syntax fault reached Vite's transform error boundary, leaving all variants without an affirmative label or Keep. Discard restored the source and Tasker rendered its original heading. |
| Workspace restart | Source and the browser's prior selection survived. The restarted window had no registered alternatives or automatic Discard checkpoint. |
| B1 integrity | The retained ordinary completion test refused a checked 24px result after the actual source became 25px. Pending and unrelated work remained recoverable. A fresh report completed normally. |

[Switch/discard evidence](https://github.com/SAAF1/localhost-inspector/actions/runs/46409572315/artifacts/15373838165) · [build-failure evidence](https://github.com/SAAF1/localhost-inspector/actions/runs/46409572315/artifacts/15372044812) · [restart evidence](https://github.com/SAAF1/localhost-inspector/actions/runs/46409572315/artifacts/15372794505) · [Inspector checks](https://github.com/SAAF1/localhost-inspector/actions/runs/46409572315/job/141816654388).

The [first switch-companion attempt](https://github.com/SAAF1/localhost-inspector/actions/runs/46408855294/artifacts/15372238696) timed out looking for a failure status. Its capture showed Compact accurately verified because interrupting one event did not reliably prevent a later normal render from observing storage. It could not demonstrate the required failure. The retry faulted the app's actual storage read and captured both the changed stored value and the prior value returned to the renderer.

These are public developer observations on a known Tasker source location. They establish a bounded exploration option with shared app state and an explicit restart limit. They leave independent transfer, variant-scoped Inspector edits, promotion Undo, full runtime isolation and maintenance unverified or unsupported as listed in the [stage card](stage-card.json).
