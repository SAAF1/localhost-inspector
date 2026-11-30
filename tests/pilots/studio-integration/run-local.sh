#!/usr/bin/env bash
set -euo pipefail

driver=$(realpath "$(dirname "${BASH_SOURCE[0]}")/public-shared.mjs")
if test -x /usr/sbin/lsof; then
  exec node "$driver" "$@"
fi

# The Work image provides the real Linux executable in /usr/bin. Scope the
# compatibility path to the test's own mount namespace.
mount_root=$(mktemp -d)
trap 'rm -rf "$mount_root"' EXIT
ln -s "$(command -v lsof)" "$mount_root/lsof"
unshare --user --map-root-user --mount bash -c '
  set -e
  mount --bind "$1" /usr/sbin
  shift
  exec node "$@"
' _ "$mount_root" "$driver" "$@"
