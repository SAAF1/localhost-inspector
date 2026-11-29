#!/usr/bin/env bash
set -euo pipefail
: "${INSPECTOR_CHECKOUT:?built Inspector checkout}"
: "${PILOT_WORK_DIR:?disposable working directory}"
: "${PILOT_EVIDENCE_DIR:?public evidence directory}"
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$PILOT_WORK_DIR" "$PILOT_EVIDENCE_DIR"
checkout="$PILOT_WORK_DIR/Tasker"
subject=bd697c0cc8e6091868400219076d6ff317c9ae40
date -u +%FT%T.%NZ > "$PILOT_EVIDENCE_DIR/environment-start.utc"
if [[ ! -d "$checkout/.git" ]]; then
  git clone --quiet https://github.com/Dalvelac/Tasker.git "$checkout" > "$PILOT_EVIDENCE_DIR/clone.log" 2>&1
  git -C "$checkout" checkout --detach "$subject" >> "$PILOT_EVIDENCE_DIR/clone.log" 2>&1
fi
[[ "$(git -C "$checkout" rev-parse HEAD)" == "$subject" ]]
[[ -z "$(git -C "$checkout" status --porcelain)" ]]
[[ "$(git -C "$INSPECTOR_CHECKOUT" rev-parse 'HEAD^{tree}')" == fef1cea709572715899bc3f0216b402e7ad7ae7a ]]
{
  printf 'Inspector commit and tree\n'
  git -C "$INSPECTOR_CHECKOUT" rev-parse HEAD 'HEAD^{tree}'
  printf 'Tasker commit and tree\n'
  git -C "$checkout" rev-parse HEAD 'HEAD^{tree}'
  (cd "$checkout/tasker-web" && sha256sum package-lock.json schema.sql)
  (cd "$here" && sha256sum binding-a.json binding-b.json inspector-task-record.mjs)
  node --version
  npm --version
} > "$PILOT_EVIDENCE_DIR/inputs.txt"
export WRANGLER_SEND_METRICS=false TZ=UTC
export GIT_AUTHOR_NAME=Inspector GIT_AUTHOR_EMAIL=inspector@example.invalid
export GIT_COMMITTER_NAME=Inspector GIT_COMMITTER_EMAIL=inspector@example.invalid
(
  cd "$checkout/tasker-web"
  npm ci > "$PILOT_EVIDENCE_DIR/npm-ci.log" 2>&1
  npm run db:init > "$PILOT_EVIDENCE_DIR/db-init.log" 2>&1
)
git clone --no-hardlinks --quiet --shared "$checkout" "$PILOT_WORK_DIR/Tasker-B"
git -C "$PILOT_WORK_DIR/Tasker-B" checkout --quiet --detach "$subject"
ln -s "$checkout/tasker-web/node_modules" "$PILOT_WORK_DIR/Tasker-B/tasker-web/node_modules"
cp "$here/inspector-task-record.mjs" "$PILOT_WORK_DIR/Tasker-B/tasker-web/src/"
git -C "$PILOT_WORK_DIR/Tasker-B" add tasker-web/src/inspector-task-record.mjs
git -C "$PILOT_WORK_DIR/Tasker-B" diff --cached --binary > "$PILOT_EVIDENCE_DIR/adapter.diff"
node "$here/self-check.mjs" 2>&1 | tee "$PILOT_EVIDENCE_DIR/driver.log"
[[ -z "$(git -C "$checkout" status --porcelain)" ]]
