#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo 'Usage: run-maintenance.sh W6_CHECKOUT CLEAN_DRAWDB_CHECKOUT EVIDENCE_DIRECTORY' >&2
  exit 2
fi
engine=$(realpath "$1")
baseline=$(realpath "$2")
mkdir -p "$3"
evidence=$(realpath "$3")
driver=$(realpath "$(dirname "${BASH_SOURCE[0]}")/run-local.sh")
work=$(mktemp -d "$(dirname "$baseline")/inspector-public-maintenance.XXXXXX")
primary_pid=''
undo_pid=''
lanes=(primary undo)
if [[ ${INSPECTOR_W6_PRIMARY_ONLY:-0} == 1 ]]; then
  lanes=(primary)
fi

cleanup() {
  for pid in "$primary_pid" "$undo_pid"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid"
      wait "$pid" 2>/dev/null || true
    fi
  done
  rm -rf "$work"
}
trap cleanup EXIT

for lane in "${lanes[@]}" developer; do
  git clone --quiet --shared "$baseline" "$work/$lane"
done
for lane in "${lanes[@]}"; do
  cp -al "$baseline/node_modules" "$work/$lane/"
  rm -rf "$work/$lane/node_modules/.vite"
  mkdir -p "$evidence/$lane"
done

developer="$work/developer"
updates="$work/updates.json"
barrier="$work/barrier"
mkdir "$barrier"
git -C "$developer" config user.name 'Public Trial Developer'
git -C "$developer" config user.email 'developer@localhost'

start_trial() {
  local lane=$1
  INSPECTOR_W6_TRIAL="$lane" INSPECTOR_W6_SEED_BARRIER="$barrier" INSPECTOR_W6_UPDATES="$updates" \
    bash "$driver" "$engine" "$work/$lane" "$evidence/$lane" > "$evidence/$lane/driver.log" 2>&1 &
  trial_pid=$!
}

wait_for_seed() {
  local lane=$1 pid=$2
  for ((check=0;check<1200;check++)); do
    if [[ -s "$barrier/$lane-ready.json" ]]; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then
      cat "$evidence/$lane/driver.log"
      wait "$pid"
      return 1
    fi
    sleep 0.25
  done
  echo "Timed out before the $lane old-basis seed" >&2
  return 1
}

# Every selected lane persists its original edits and closes its browser and
# servers before its designer checkout receives the updates.
start_trial primary
primary_pid=$trial_pid
wait_for_seed primary "$primary_pid"
if [[ ${#lanes[@]} == 2 ]]; then
  start_trial undo
  undo_pid=$trial_pid
  wait_for_seed undo "$undo_pid"
fi
cp "$barrier/"*-ready.json "$evidence/"

printf '\n<!-- Public trial developer documentation update. -->\n' >> "$developer/README.md"
git -C "$developer" add README.md
git -C "$developer" commit --quiet -m 'Add disjoint application documentation update'
disjoint=$(git -C "$developer" rev-parse HEAD)
node --input-type=module - "$developer/src/pages/Templates.jsx" <<'JS'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
const path = process.argv[2]
const contents = readFileSync(path, 'utf8')
const existing = 'border rounded-md"'
assert.equal(contents.split(existing).length, 3)
writeFileSync(path, contents.replace(existing, 'border rounded-lg"'))
JS
git -C "$developer" add src/pages/Templates.jsx
git -C "$developer" commit --quiet -m 'Increase the default template card radius from 6px to 8px'
controlling=$(git -C "$developer" rev-parse HEAD)
printf '{"developer":"%s","commits":["%s","%s"]}\n' "$developer" "$disjoint" "$controlling" > "$updates"
git -C "$developer" show --format=fuller "$disjoint" "$controlling" > "$evidence/incoming-source-commits.patch"

mark_and_wait() {
  local lane=$1 pid=$2
  touch "$barrier/$lane-resume"
  local status=0
  wait "$pid" || status=$?
  cat "$evidence/$lane/driver.log"
  return "$status"
}

primary_status=0
undo_status=skipped
mark_and_wait primary "$primary_pid" || primary_status=$?
primary_pid=''
if [[ -n "$undo_pid" ]]; then
  undo_status=0
  mark_and_wait undo "$undo_pid" || undo_status=$?
  undo_pid=''
fi
printf 'primary=%s undo=%s\n' "$primary_status" "$undo_status" | tee "$evidence/status.log"
[[ "$primary_status" == 0 && ( "$undo_status" == 0 || "$undo_status" == skipped ) ]]
