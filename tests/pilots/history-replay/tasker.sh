#!/usr/bin/env bash
set -euo pipefail
: "${INSPECTOR_CHECKOUT:?built Inspector checkout}"
: "${PILOT_WORK_DIR:?new disposable working directory}"
: "${PILOT_EVIDENCE_DIR:?new evidence directory}"
here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$PILOT_EVIDENCE_DIR"
mkdir "$PILOT_WORK_DIR"
tasker="$PILOT_WORK_DIR/Tasker"
subject=bd697c0cc8e6091868400219076d6ff317c9ae40
export WRANGLER_SEND_METRICS=false TZ=UTC
export GIT_AUTHOR_NAME=Inspector GIT_AUTHOR_EMAIL=inspector@example.invalid
export GIT_COMMITTER_NAME=Inspector GIT_COMMITTER_EMAIL=inspector@example.invalid
git clone --quiet https://github.com/Dalvelac/Tasker.git "$tasker"
git -C "$tasker" checkout --quiet --detach "$subject"
test "$(git -C "$tasker" rev-parse 'HEAD^{tree}')" = 70a728aaecd2f4c57e9bbf9f218441a588317bfe
test -z "$(git -C "$INSPECTOR_CHECKOUT" status --porcelain)"
test "$(git -C "$INSPECTOR_CHECKOUT" rev-parse HEAD)" = 62327695ee1df80bc7050b3bd8ab1a1c66dafacf
{
  printf 'Inspector revision and tree\n'
  git -C "$INSPECTOR_CHECKOUT" rev-parse HEAD 'HEAD^{tree}'
  printf 'Tasker revision and tree\n'
  git -C "$tasker" rev-parse HEAD 'HEAD^{tree}'
  (cd "$tasker/tasker-web" && sha256sum package-lock.json schema.sql)
  (cd "$INSPECTOR_CHECKOUT/tests/pilots/blind/tasker" && sha256sum binding-b.json inspector-task-record.mjs)
  node --version
  npm --version
} > "$PILOT_EVIDENCE_DIR/inputs.txt"
(
  cd "$tasker/tasker-web"
  npm ci > "$PILOT_EVIDENCE_DIR/tasker-npm.log" 2>&1
  npm run db:init > "$PILOT_EVIDENCE_DIR/tasker-db.log" 2>&1
)
git clone --quiet --shared "$tasker" "$PILOT_WORK_DIR/Tasker-B"
git -C "$PILOT_WORK_DIR/Tasker-B" checkout --quiet --detach "$subject"
ln -s "$tasker/tasker-web/node_modules" "$PILOT_WORK_DIR/Tasker-B/tasker-web/node_modules"
cp "$INSPECTOR_CHECKOUT/tests/pilots/blind/tasker/inspector-task-record.mjs" "$PILOT_WORK_DIR/Tasker-B/tasker-web/src/"
git -C "$PILOT_WORK_DIR/Tasker-B" add tasker-web/src/inspector-task-record.mjs
node "$here/tasker.mjs" | tee "$PILOT_EVIDENCE_DIR/driver.log"
test -z "$(git -C "$tasker" status --porcelain)"
test -z "$(git -C "$INSPECTOR_CHECKOUT" status --porcelain)"
