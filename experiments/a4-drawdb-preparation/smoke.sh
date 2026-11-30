#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 ]]; then
  echo "Usage: smoke.sh /absolute/drawdb-checkout /absolute/new-evidence-directory" >&2
  exit 2
fi
subject=$(realpath "$1")
evidence=$(realpath -m "$2")
mkdir "$evidence"
prep_root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
host=$(realpath "$prep_root/../a4-puck-native")
preparation=$(node "$prep_root/prepare.mjs" "$subject")
workspace=$(mktemp -d)
pids=()
ports=()
export A4_SMOKE_EVIDENCE="$evidence" A4_SMOKE_WORKSPACE="$workspace"
ordinary_port=${A4_ORDINARY_PORT:-55160}
dev_port=${A4_NATIVE_DEV_PORT:-55161}
cold_port=${A4_NATIVE_COLD_PORT:-55162}
reset_port=${A4_NATIVE_RESET_PORT:-55163}
cleanup() {
  local status=$?
  trap - EXIT
  for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
  for pid in "${pids[@]}"; do wait "$pid" 2>/dev/null || true; done
  for port in "${ports[@]}"; do
    if curl --noproxy '*' -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1; then
      echo "Listener still active on $port" >&2
      status=1
    else
      echo "Listener stopped on $port"
    fi
  done
  rm -rf "$workspace"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start() {
  local stage=$1 cwd=$2 port=$3 mode=$4 state=${5:-}
  local pid health=/
  local args=(--host 127.0.0.1 --port "$port" --strictPort)
  if [[ $mode == preview ]]; then args=(preview "${args[@]}"); fi
  if [[ -n "$state" ]]; then health=/api/document; fi
  (
    cd "$cwd"
    A4_PREPARATION="$preparation" A4_STATE="$state" exec node node_modules/vite/bin/vite.js "${args[@]}"
  ) >"$evidence/$stage.log" 2>&1 &
  pid=$!
  pids+=("$pid")
  ports+=("$port")
  printf '%s pid=%s cwd=%s port=%s state=%s stop="kill -TERM %s"\n' "$stage" "$pid" "$cwd" "$port" "$state" "$pid" | tee -a "$evidence/processes.txt"
  for _ in {1..100}; do
    kill -0 "$pid" 2>/dev/null || { cat "$evidence/$stage.log"; return 1; }
    if curl --noproxy '*' -fsS "http://127.0.0.1:$port$health" >/dev/null 2>&1; then return 0; fi
    sleep 0.1
  done
  cat "$evidence/$stage.log" >&2
  return 1
}

git -C "$subject" rev-parse HEAD 'HEAD^{tree}' >"$evidence/subject-digests.txt"
sha256sum "$subject/package-lock.json" "$host/package-lock.json" "$preparation" >>"$evidence/subject-digests.txt"
git -C "$host" rev-parse HEAD 'HEAD^{tree}' >"$evidence/preparation-digests.txt"
node --version >>"$evidence/preparation-digests.txt"
cp "$preparation" "$evidence/preparation.json"
(
  cd "$host"
  npm run check
  A4_PREPARATION="$preparation" A4_STATE="$workspace/native-original" npm run build
) >"$evidence/native-build.log" 2>&1
for output in "$subject/dist" "$host/dist"; do
  (cd "$output" && find . -type f -print0 | sort -z | xargs -0 sha256sum) >"$evidence/$(basename "$(dirname "$output")")-bundle.sha256"
done

start ordinary "$subject" "$ordinary_port" preview
start native-edit "$host" "$dev_port" "${A4_SMOKE_EDITOR_MODE:-preview}" "$workspace/native-original"
start native-cold "$host" "$cold_port" preview "$workspace/native-original"
start native-reset "$host" "$reset_port" preview "$workspace/native-reset"

A4_ORDINARY_URL="http://127.0.0.1:$ordinary_port" \
A4_NATIVE_DEV_URL="http://127.0.0.1:$dev_port" \
A4_NATIVE_COLD_URL="http://127.0.0.1:$cold_port" \
A4_NATIVE_RESET_URL="http://127.0.0.1:$reset_port" \
node "$prep_root/smoke.mjs"
git -C "$subject" diff --exit-code
test -z "$(git -C "$subject" status --porcelain)"
