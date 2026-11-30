#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
  echo "Usage: bash smoke.sh /absolute/jsoncrack-checkout /absolute/evidence-directory" >&2
  exit 2
fi
subject=$(realpath "$1")
evidence=$(realpath -m "$2")
mkdir -p "$evidence"
prep_root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
host=$(realpath "$prep_root/../a4-puck-native")
workspace=$(mktemp -d)
ordinary_port=${A4_ORDINARY_PORT:-55260}
edit_port=${A4_NATIVE_EDIT_PORT:-55261}
render_port=${A4_NATIVE_RENDER_PORT:-55262}
pid=
port=
export A4_EVIDENCE="$evidence"

stop() {
  if [[ -z $pid ]]; then return; fi
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid"
    wait "$pid" || [[ $? == 143 ]]
  fi
  if kill -0 "$pid" 2>/dev/null || curl --noproxy '*' -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1; then
    echo "Process $pid or port $port remained active after stop." >&2
    return 1
  fi
  printf 'Stopped pid=%s port=%s and verified listener closed\n' "$pid" "$port" | tee -a "$evidence/processes.log"
  pid=
  port=
}
cleanup() {
  local result=$?
  trap - EXIT
  stop || result=1
  if [[ -d "$workspace/primary" ]]; then cp -r "$workspace/primary" "$evidence/durable-state"; fi
  rm -rf "$workspace"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start() {
  local stage=$1 cwd=$2 requested_port=$3 health=$4
  shift 4
  port=$requested_port
  (cd "$cwd" && exec "$@") >"$evidence/$stage-server.log" 2>&1 &
  pid=$!
  printf '%s utc=%s pid=%s cwd=%s port=%s profile=fresh-ephemeral state=%s stop="kill -TERM %s" command=' "$stage" "$(date -u +%FT%TZ)" "$pid" "$cwd" "$port" "$workspace/primary" "$pid" | tee -a "$evidence/processes.log"
  printf '%q ' "$@" | tee -a "$evidence/processes.log"
  printf '\n' | tee -a "$evidence/processes.log"
  for _ in {1..100}; do
    kill -0 "$pid" 2>/dev/null || { cat "$evidence/$stage-server.log"; return 1; }
    if curl --noproxy '*' -fsS "http://127.0.0.1:$port$health" >/dev/null 2>&1; then return; fi
    sleep 0.1
  done
  cat "$evidence/$stage-server.log" >&2
  return 1
}

git -C "$subject" rev-parse HEAD 'HEAD^{tree}' >"$evidence/subject-digests.txt"
sha256sum "$subject/pnpm-lock.yaml" "$host/package-lock.json" >>"$evidence/subject-digests.txt"
git -C "$host" rev-parse HEAD 'HEAD^{tree}' 'HEAD:experiments/a4-puck-native' 'HEAD:experiments/a4-jsoncrack-preparation' >"$evidence/preparation-digests.txt"
node --version >>"$evidence/preparation-digests.txt"
sha256sum "$A4_CHROME" >>"$evidence/preparation-digests.txt"
"$A4_CHROME" --version >>"$evidence/preparation-digests.txt"
export A4_PREPARATION
A4_PREPARATION=$(node "$prep_root/prepare.mjs" "$subject")
export A4_STATE="$workspace/primary"
cp "$A4_PREPARATION" "$evidence/preparation.json"

start ordinary "$subject" "$ordinary_port" /editor node "$prep_root/serve-export.mjs" "$subject/apps/www/out" "$ordinary_port"
ordinary_status=0
node "$prep_root/smoke.mjs" ordinary "http://127.0.0.1:$ordinary_port" || ordinary_status=$?
stop

(
  cd "$host"
  npm run check
  npm run build
) >"$evidence/native-build.log" 2>&1 || { cat "$evidence/native-build.log"; exit 1; }
mkdir -p "$host/dist/assets"
cp "$subject"/apps/www/public/assets/{cursor,open-in-todiagram}.svg "$host/dist/assets/"
for output in "$subject/apps/www/out" "$host/dist"; do
  (cd "$output" && find . -type f -print0 | sort -z | xargs -0 sha256sum) >"$evidence/$(basename "$output")-bundle.sha256"
done

start native-editor "$host" "$edit_port" /api/document node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port "$edit_port" --strictPort
node "$prep_root/smoke.mjs" editor "http://127.0.0.1:$edit_port"
stop

start native-fresh-render "$host" "$render_port" /api/document node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port "$render_port" --strictPort
node "$prep_root/smoke.mjs" render "http://127.0.0.1:$render_port"
stop
git -C "$subject" diff --exit-code
test -z "$(git -C "$subject" status --porcelain)"
exit "$ordinary_status"
