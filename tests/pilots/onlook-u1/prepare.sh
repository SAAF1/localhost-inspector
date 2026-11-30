#!/usr/bin/env bash
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
app="$(cd "$1" && pwd -P)"
evidence="$(realpath -m "$2")"
mkdir -p "$evidence"
expected=0d963ec24f550eb86d0947f8d4a6f1443267b057
test "$(git -C "$app" rev-parse HEAD)" = "$expected"
test -z "$(git -C "$app" status --porcelain --untracked-files=all)"
test "$(sha256sum "$app/package-lock.json" | cut -d' ' -f1)" = c793e2893337dfb24f5534d8a8cf86ef5c5abf375c2b7bb688e56fa66600b4c1

# Use the same source boundary for every trial. No selected callsite or mapping.
git -C "$app" ls-files -z -- 'src/*.jsx' 'src/*.tsx' > "$evidence/prepared-files.nul"
mapfile -d '' -t files < "$evidence/prepared-files.nul"
printf '%s\n' "${files[@]}" > "$evidence/prepared-files.txt"
rm "$evidence/prepared-files.nul"
date -u +%FT%TZ > "$evidence/preparation-started.txt"
node "$repo/scripts/onlook-prepare.mjs" prepare "$app" "${files[@]}" > "$evidence/annotation-index.json"
date -u +%FT%TZ > "$evidence/preparation-finished.txt"
git -C "$app" diff --binary --no-ext-diff HEAD > "$evidence/preparation.patch"
git -C "$app" diff --stat HEAD > "$evidence/preparation-stat.txt"
index="$(mktemp)"
rm "$index"
trap 'rm -f "$index"' EXIT
export GIT_INDEX_FILE="$index"
git -C "$app" read-tree HEAD
git -C "$app" add --update -- src
git -C "$app" write-tree > "$evidence/prepared-tree.txt"
sha256sum "$evidence/preparation.patch" "$evidence/annotation-index.json" | sed "s|$evidence/||" > "$evidence/preparation-sha256.txt"
