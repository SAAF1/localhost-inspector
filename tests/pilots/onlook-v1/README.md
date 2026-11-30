# A2 Onlook v1

The experimental extension previews a change to a shared intrinsic JSX opening with one literal Tailwind CSS v4 radius class. It records the edit through the existing Inspector Controls, Edits, Compare and Undo path. The local helper can translate the winning pending operation into a one-token source change. Ordinary build verification and explicit completion still own the source acceptance decision.

## Run the public development proof

The historical shadcn-admin project is pinned here to `0b401cae16ef309cf79a1fe1638f46c4778f06fa` (tree `d8db616afa2df973349a18c7247464d594add633`). It uses its pinned `pnpm-lock.yaml`, SHA-256 `5613b26ef1c3bf1da38640891da1b458e6df7f343490abd1a9e951eef4541f53`. The public witness is the repeated Apps-card native `<li>` and the protected logo inside each card. The three trials use separate app worktrees, helper state and browser profiles.

Use Node 24, `lsof` and sandboxed Playwright Chromium. From a checked-out Inspector candidate:

```sh
npm ci
npx playwright install --with-deps chromium
npm run check
npm run test:browser
npm run build

git clone https://github.com/satnaing/shadcn-admin /tmp/a2-public-shadcn
git -C /tmp/a2-public-shadcn checkout --detach 0b401cae16ef309cf79a1fe1638f46c4778f06fa
(cd /tmp/a2-public-shadcn && corepack pnpm install --frozen-lockfile)
node tests/pilots/onlook-v1/run.mjs /tmp/a2-public-shadcn /tmp/a2-evidence
```

The driver owns disposable loopback listeners, logs their PIDs and `kill -TERM -- -<pid>` stop commands, and checks listener exit. Its integration evidence is public development evidence. An evaluator still needs to run the frozen engine and independently choose an unfamiliar eligible use.

## Prepare and operate one candidate

In a disposable working copy, run `node scripts/onlook-prepare.mjs prepare CANDIDATE_ROOT RELATIVE_JSX_OR_TSX [...]`. Each file is explicitly named. Preparation inserts an Onlook `data-oid`, Inspector revision and literal shape descriptor on intrinsic JSX openings with radius-like class text. It applies no class or design edits. Start the app ordinarily, bind its port and working directory, start the local helper, pair a built extension, and attach with the browser action. A Command-click selects an occurrence. Use the existing Corner radius control for an explicit px value.

Settle only after reviewing the current helper `handoff`. The command `node local-helper.mjs STATE write-onlook-source PORT REVISION OPERATION_ID` uses the current journal winner and checks the authored file inside the bound working directory. It reports `written-awaiting-verification` after the file write. Remove temporary JSX annotations using `node scripts/onlook-prepare.mjs clean CANDIDATE_ROOT RELATIVE_JSX_OR_TSX [...]`, review the source diff, launch a fresh ordinary build and complete using the existing `verification-basis` and `complete` commands. The ordinary editor's Undo covers the pending preview. Submitting and cleaning a source edit is an explicit local source operation. Use ordinary source review and version control for changes already written to source.

## Compatibility and attribution

| Source or runtime shape | Candidate behavior |
| --- | --- |
| Repeated direct native JSX opening with a single unqualified `rounded` utility | Cohort is limited to the verified `data-oid`, source revision and original literal class. One literal pixel edit is supported. |
| Conditional/template/call class expression, spreads, custom component, inline radius, conditional/corner radius classes | Shared writer refuses. Existing Inspector controls outside the declared A2 path retain their normal behavior. |
| Identical JSX in distinct openings | Each has its own OID. Runtime IDs and list indices play no role in source selection. |
| Source or annotation drift | Writer checks the full prepared file against its original-source digest and exact JSX owner. Re-indexing a changed file can leave prior pending operations unresolved. No maintenance migration claim. |
| CSS-only Tasker and control-prop Sprint historical cases | Outside the A2 Tailwind radius source envelope. Their archived H0 failures remain in the historical replay. |

The pinned donor is Onlook `423e2e924366419e418ee049093872d535eea41a`. The extension projects the donor `CSSManager` find, add and update algorithm in the Tailwind utilities layer using locked CSS Tree 3.1.0. Its exact cohort selector, co-rendering, teardown and journal behavior are Inspector integration. The JSX preparation adapts the donor AST insertion with deterministic OIDs and a conservative native-only gate. Its literal AST branch runs with the donor's Tailwind Merge 3.3.1. The radius translator uses the arbitrary-pixel branch to avoid assuming a project theme token measures the same number of pixels. The write path retains the donor backend call and catches errors, with Inspector translating the error-channel signal into a failed source operation. The actual file write and verification guards are local helper code. No editor engine, Webview lifecycle, command history, agent, or custom class-composition fallback is imported. Tailwind qualification, OID injection and explicit file preparation are treatment costs. A stylesheet marker shows that the donor preview ran and a source receipt records the writer's separate invocation. No superiority claim without a matched control that keeps preparation constant.
