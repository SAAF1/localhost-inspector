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
    subject=${BASH_REMATCH[1]}
    stage=${BASH_REMATCH[2]}
    arms=(setup)
    if [[ "$stage" == evaluate ]]; then
      read -r -a requested < "$path"
      keyword=${requested[0]:-}
      arms=("${requested[@]:1}")
      [[ "$keyword" == arms && ${#arms[@]} -gt 0 ]] || { echo "Missing evaluation arms" >&2; exit 1; }
    fi
    for arm in "${arms[@]}"; do
      [[ "$arm" =~ ^(setup|D|A|final)$ ]] || { echo "Unknown arm" >&2; exit 1; }
      label="$subject-$stage"
      if [[ "$stage" == evaluate ]]; then label+="-$arm"; fi
      matrix=$(jq -c --arg subject "$subject" --arg stage "$stage" --arg arm "$arm" --arg artifact_name "$label" \
        '. + [{subject:$subject, stage:$stage, arm:$arm, label:$artifact_name}]' <<< "$matrix")
    done
  fi
done <<< "$changed"

printf 'matrix=%s\ncount=%s\n' "$(jq -c '{include:.}' <<< "$matrix")" "$(jq length <<< "$matrix")"
