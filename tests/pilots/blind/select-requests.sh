#!/usr/bin/env bash
set -euo pipefail

before=$1
after=$2
freeze=$3
if [[ "$before" == 0000000000000000000000000000000000000000 ]]; then
  before=$freeze
fi

matrix='[]'
changed=$(git diff --diff-filter=ACMR --name-only "$before" "$after" -- tests/pilots/blind/requests/)
while IFS= read -r path; do
  if [[ "$path" =~ ^tests/pilots/blind/requests/(tasker|sprint)-(setup|evaluate)\.txt$ ]]; then
    matrix=$(jq -c --arg subject "${BASH_REMATCH[1]}" --arg stage "${BASH_REMATCH[2]}" \
      '. + [{subject:$subject, stage:$stage}]' <<< "$matrix")
  fi
done <<< "$changed"

printf 'matrix=%s\ncount=%s\n' "$(jq -c '{include:.}' <<< "$matrix")" "$(jq length <<< "$matrix")"
