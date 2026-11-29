# Public subject pilot runner

This workflow runs on the authorized experiment branch. The Inspector implementation is checked out by exact commit and built separately from the pilot driver. Every requested subject/stage gets an independent Ubuntu 22.04 runner with Node 22, Playwright's matching Chromium, and Linux lsof. Reuse the frozen installed-pilot browser launch semantics and keep Chromium's sandbox enabled.

| Subject | Setup entry | Evaluation entry |
| --- | --- | --- |
| Tasker | `tasker/setup.sh` | `tasker/evaluate.sh` |
| Sprint | `sprint/setup.sh` | `sprint/evaluate.sh` |

Entries run under Bash from the driver checkout root. The runner provides these absolute paths.

| Variable | Use |
| --- | --- |
| `INSPECTOR_CHECKOUT` | Frozen source, npm dependencies, and built `dist/extension`. Read-only for the driver. |
| `PILOT_DRIVER_CHECKOUT` | Checkout containing the public driver. |
| `PILOT_WORK_DIR` | Disposable app and helper working copies, profiles, dependency state, and raw diagnostics. |
| `PILOT_EVIDENCE_DIR` | Only deliberately public evidence, retained on success or failure. |

The entry owns the pinned public subject checkout, pinned prerequisites, ordinary app lifecycle, helper and browser cleanup, and exit status. Keep paired helper keys, raw journals, and ordinary temporary state in the work directory. Keep private reservations, hidden task specifications, private inputs, and private results out of scripts, Actions logs, and artifacts. The hosted runner is for public execution and public-safe evidence. Stage evaluation requests only after both setup arms have frozen and the public program is approved for publication.

To request a run, change the matching file in `requests/` and push the experiment branch. Use a short public sequence such as `run 1`, incrementing it for an intentional rerun. For example, change `requests/tasker-setup.txt` to request Tasker's public setup only. Files must exist in the pushed revision. Changing driver or engine code alone does not request a run.
