#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")" && pwd)
onlook=$(realpath "${1:?usage: run-onboarding.sh ONLOOK_CHECKOUT XVFB_BIN}")
xvfb=$(realpath "${2:?provide an Xvfb executable}")
pin=ba2f37b280f467f335e8157639392e72ee4ed8a7
[[ $(git -C "$onlook" rev-parse HEAD) == "$pin" ]]
[[ -z $(git -C "$onlook" status --porcelain) ]]
electron=$(realpath "$onlook/apps/studio/node_modules/electron/dist/electron")
test -x "$electron" && test -s "$onlook/apps/studio/out/main/index.js"
runtime=$(mktemp -d /tmp/a3-onlook-ui.XXXXXXXX)
display_pid=
electron_pid=

stop_group() {
  local pid=$1
  if [[ -z $pid ]]; then return; fi
  if kill -0 -- "-$pid" 2>/dev/null; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    for _ in {1..15}; do
      kill -0 -- "-$pid" 2>/dev/null || break
      sleep .1
    done
    kill -KILL -- "-$pid" 2>/dev/null || true
  fi
  wait "$pid" 2>/dev/null || true
  if kill -0 -- "-$pid" 2>/dev/null; then
    printf 'cleanup_error=process group %s still exists\n' "$pid"
    return 1
  fi
  printf 'process_group_absent=%s\n' "$pid"
}

cleanup() {
  local status=$?
  stop_group "$electron_pid" || status=1
  stop_group "$display_pid" || status=1
  rm -rf "$runtime"
  if [[ -e $runtime ]]; then status=1; else printf 'disposable_runtime_removed=true\n'; fi
  date -u +closed_at=%FT%TZ
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

date -u +started_at=%FT%TZ
printf 'source=%s\n' "$pin"
ELECTRON_RUN_AS_NODE=1 "$electron" -p 'JSON.stringify({electron:process.versions.electron,chromium:process.versions.chrome})'
mkdir -p "$runtime"/{home,state,workspaces,user-data,codex-home,tmp,config,cache,xdg}
chmod 700 "$runtime/xdg"
display_port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
display_number=$((display_port - 6000))
export DISPLAY="127.0.0.1:$display_number" XAUTHORITY="$runtime/Xauthority"
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" MIT-MAGIC-COOKIE-1 "$(mcookie)"
setsid "$xvfb" ":$display_number" -screen 0 1280x800x24 -nolisten local -nolisten unix \
  -listen tcp -auth "$XAUTHORITY" -noreset >"$runtime/xvfb.log" 2>&1 &
display_pid=$!
for _ in {1..40}; do
  if xdpyinfo >/dev/null 2>&1; then break; fi
  if ! kill -0 "$display_pid" 2>/dev/null; then break; fi
  sleep .1
done
if ! xdpyinfo >/dev/null 2>&1; then
  cat "$runtime/xvfb.log"
  exit 1
fi
printf 'xvfb_pid=%s display=%s port=%s\n' "$display_pid" "$DISPLAY" "$display_port"

observer_port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
cd "$onlook/apps/studio"
setsid env -i \
  PATH="$PATH" DISPLAY="$DISPLAY" XAUTHORITY="$XAUTHORITY" LANG=C.UTF-8 TMPDIR="$runtime/tmp" \
  HOME="$runtime/home" CODEX_HOME="$runtime/codex-home" XDG_RUNTIME_DIR="$runtime/xdg" \
  XDG_CONFIG_HOME="$runtime/config" XDG_CACHE_HOME="$runtime/cache" NODE_ENV=production \
  STUDIO_STATE_ROOT="$runtime/state" STUDIO_WORKSPACE_ROOT="$runtime/workspaces" \
  STUDIO_TELEMETRY=0 AGENT_CDP_PORT="$observer_port" \
  "$electron" . --user-data-dir="$runtime/user-data" --force-color-profile=srgb \
  >"$runtime/onlook.log" 2>&1 &
electron_pid=$!
printf 'electron_pid=%s observer_port=%s\n' "$electron_pid" "$observer_port"

observer_status=0
node "$root/onboarding-probe.mjs" "$observer_port" || observer_status=$?
xwininfo -root -tree | rg -i 'onlook' || true
if ! kill -0 "$electron_pid" 2>/dev/null; then
  exit_code=0
  wait "$electron_pid" || exit_code=$?
  printf 'electron_exited_before_group_cleanup=%s\n' "$exit_code"
fi
printf 'workspace_registry_paths=%s\n' "$(find "$runtime/workspaces" -mindepth 1 -maxdepth 1 -type d | wc -l)"
rg -F 'setup unsupported' "$runtime/onlook.log" || true
unsupported_count=$(rg -c -F 'setup unsupported' "$runtime/onlook.log" || true)
printf 'codex_unsupported_main_process_count=%s\n' "${unsupported_count:-0}"
if (( observer_status != 0 )); then
  tail -55 "$runtime/onlook.log"
  exit "$observer_status"
fi
[[ $unsupported_count == 2 ]]
