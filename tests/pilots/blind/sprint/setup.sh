#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
: "${INSPECTOR_CHECKOUT:?Frozen, built Inspector checkout required}"
: "${PILOT_WORK_DIR:?Writable runner workspace required}"
: "${PILOT_EVIDENCE_DIR:?Evidence directory required}"
mkdir -p "$PILOT_WORK_DIR" "$PILOT_EVIDENCE_DIR"
export SPRINT_NPM_CLI
SPRINT_NPM_CLI=$(realpath "$(command -v npm)")
export SPRINT_SUBJECT_URL=https://github.com/limyaoqi/psw-2025-2-sprint-planner.git
export SPRINT_SUBJECT_SHA=30a4551194bee02a735d12a72953a836068e2e8c
export SPRINT_LOCK_SHA=e94708bef663cc108979402ed4007dd3cf7a5b0f2bea29cd4d0ef08b358ab6db
export SPRINT_INSPECTOR_TREE=fef1cea709572715899bc3f0216b402e7ad7ae7a
export SPRINT_SUBJECT_ROOT="$PILOT_WORK_DIR/sprint-planner"
export SPRINT_SUBJECT_ORDINARY="$SPRINT_SUBJECT_ROOT/ordinary"

{
  printf 'Environment start %s\n' "$(date -u +%FT%T.%NZ)"
  test "$(git -C "$INSPECTOR_CHECKOUT" rev-parse 'HEAD^{tree}')" = "$SPRINT_INSPECTOR_TREE"
  mkdir -p "$SPRINT_SUBJECT_ROOT"
  git clone --template='' --no-tags "$SPRINT_SUBJECT_URL" "$SPRINT_SUBJECT_ORDINARY"
  git -C "$SPRINT_SUBJECT_ORDINARY" checkout --detach "$SPRINT_SUBJECT_SHA"
  test "$(git -C "$SPRINT_SUBJECT_ORDINARY" rev-parse HEAD)" = "$SPRINT_SUBJECT_SHA"
  test "$(sha256sum "$SPRINT_SUBJECT_ORDINARY/package-lock.json" | cut -d' ' -f1)" = "$SPRINT_LOCK_SHA"
  cd "$SPRINT_SUBJECT_ORDINARY"
  npm ci
  git status --porcelain=v1 --untracked-files=normal
  test -z "$(git status --porcelain=v1 --untracked-files=normal)"
  printf 'Locked install complete %s\n' "$(date -u +%FT%T.%NZ)"
} 2>&1 | tee "$PILOT_EVIDENCE_DIR/environment.log"

node "$script_dir/check.mjs" 2>&1 | tee "$PILOT_EVIDENCE_DIR/check.log"
