#!/usr/bin/env bash
set -euo pipefail

subject=$(realpath "$1")
evidence=$(realpath -m "$2")
mkdir "$evidence"
diagnostic=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
host=$(realpath "$diagnostic/../a4-puck-native")
repo=$(git -C "$host" rev-parse --show-toplevel)
inline=$(node "$diagnostic/../a4-drawdb-preparation/prepare.mjs" "$subject")
prepared=$(dirname "$inline")
git -C "$repo" show e2ae965cd6f67c2d62d401aef29ace3a3e01ec94:experiments/a4-drawdb-preparation/registration.jsx >"$prepared/baseline-registration.jsx"
jq '.registration = "baseline-registration.jsx"' "$inline" >"$prepared/baseline-preparation.json"

temporary=$(mktemp -d)
pid=
port=
stop() {
  if [[ -n "$pid" ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=
    if curl --noproxy '*' -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1; then
      echo "Listener still active on $port" >&2
      return 1
    fi
    echo "Listener stopped on $port" | tee -a "$evidence/processes.txt"
  fi
}
cleanup() {
  local code=$?
  trap - EXIT
  stop || code=1
  rm -rf "$temporary"
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git -C "$repo" diff --exit-code 4651a3421ed9a435e2fde32fa18bc061ff5e9749 HEAD -- experiments/a4-puck-native
git -C "$repo" rev-parse HEAD 'HEAD^{tree}' >"$evidence/snapshot.txt"
git -C "$subject" rev-parse HEAD 'HEAD^{tree}' >>"$evidence/snapshot.txt"
sha256sum "$subject/package-lock.json" "$host/package-lock.json"   "$prepared/"{registration.jsx,baseline-registration.jsx,drawdb.css} >>"$evidence/snapshot.txt"

for mode in baseline inline; do
  mkdir "$evidence/$mode"
  preparation=$inline
  port=55271
  if [[ "$mode" == baseline ]]; then preparation="$prepared/baseline-preparation.json"; port=55270; fi
  state="$temporary/$mode"
  (
    cd "$host"
    A4_PREPARATION="$preparation" A4_STATE="$state" npm run build
  ) >"$evidence/$mode/build.log" 2>&1
  cp "$host/dist/native-basis.json" "$evidence/$mode/basis.json"
  (cd "$host/dist" && find . -type f -print0 | sort -z | xargs -0 sha256sum) >"$evidence/$mode/bundle.sha256"
  (
    cd "$host"
    A4_PREPARATION="$preparation" A4_STATE="$state"       exec node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port "$port" --strictPort
  ) >"$evidence/$mode/preview.log" 2>&1 &
  pid=$!
  printf '%s pid=%s cwd=%s port=%s state=%s stop="kill -TERM %s"\n' "$mode" "$pid" "$host" "$port" "$state" "$pid" | tee -a "$evidence/processes.txt"
  ready=
  for _ in {1..100}; do
    kill -0 "$pid" 2>/dev/null || { cat "$evidence/$mode/preview.log"; exit 1; }
    if curl --noproxy '*' -fsS "http://127.0.0.1:$port/api/document" >/dev/null 2>&1; then ready=yes; break; fi
    sleep 0.1
  done
  test "$ready" = yes
  node "$diagnostic/observe.mjs" "$mode" "http://127.0.0.1:$port" "$evidence/$mode"
  cp "$state/document.json" "$evidence/$mode/durable.json"
  stop
done

node "$diagnostic/compare.mjs" "$evidence"
test -z "$(git -C "$subject" status --porcelain)"
