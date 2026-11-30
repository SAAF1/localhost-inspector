#!/usr/bin/env bash
set -euo pipefail

subject=$ADOPTION_SOURCE
evidence=$ADOPTION_EVIDENCE
port=55341
origin="http://127.0.0.1:$port"
node experiments/a4-jsoncrack-preparation/serve-export.mjs "$subject/apps/www/out" "$port" > "$evidence/server.log" 2>&1 &
server_pid=$!
cleanup() {
  local result=$?
  trap - EXIT
  if kill -0 "$server_pid" 2>/dev/null; then
    kill -TERM "$server_pid"
    wait "$server_pid" || true
  fi
  if kill -0 "$server_pid" 2>/dev/null || curl -fsS --max-time 1 "$origin/native-graph" >/dev/null 2>&1; then
    printf 'Owned export server or route still live\n' >> "$evidence/processes.log"
    result=1
  else
    printf 'Confirmed export server exited and port %s closed\n' "$port" >> "$evidence/processes.log"
  fi
  local chrome_processes
  chrome_processes=$(ps -eo pid=,args= | awk '/\/adoption-browser\/chrome-linux64\/chr[o]me/ {print}')
  if [[ -n "$chrome_processes" ]]; then
    printf 'Owned Chrome processes remained after browser close:\n%s\n' "$chrome_processes" >> "$evidence/processes.log"
    result=1
  else
    printf 'Confirmed owned Playwright Chrome processes exited\n' >> "$evidence/processes.log"
  fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf 'Static export %s PID %s. Stop with kill -TERM %s\n' "$origin" "$server_pid" "$server_pid" > "$evidence/processes.log"
for _ in {1..30}; do
  if curl -fsS "$origin/native-graph" > "$evidence/native-graph-response.html"; then break; fi
  kill -0 "$server_pid"
  sleep 1
done
test -s "$evidence/native-graph-response.html"
node "$ADOPTION_CHECK/verify.mjs" "$origin" "$subject" "$evidence"
