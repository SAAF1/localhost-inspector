#!/usr/bin/env bash
set -euo pipefail

subject=$(realpath "$1")
evidence=$(realpath "$2")
prep_root=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
workspace=$(mktemp -d)
adoption="$workspace/adoption"
cleanup() {
  local result=$?
  trap - EXIT
  if [[ -d "$adoption" ]]; then git -C "$subject" worktree remove --force "$adoption" || result=1; fi
  rm -rf "$workspace"
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git -C "$subject" worktree add --detach "$adoption" HEAD
web="$adoption/apps/www"
mkdir "$web/src/native-region"
cp "$prep_root/registration.jsx" "$web/src/native-region/registration.jsx"
cat > "$web/src/native-region/view.jsx" <<'JSX'
import { Render } from "@puckeditor/core";
import { createConfig } from "./registration";
import snapshot from "./snapshot.json";

const config = createConfig(snapshot.scenario);

export default function NativeGraphRegion() {
  return <Render config={config} data={snapshot.data} />;
}
JSX
cat > "$web/src/pages/native-graph.jsx" <<'JSX'
import dynamic from "next/dynamic";

export default dynamic(() => import("../native-region/view"), { ssr: false });
JSX
node --input-type=module - "$evidence" "$web" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const [evidence, web] = process.argv.slice(2);
const saved = JSON.parse(readFileSync(resolve(evidence, "durable-state/document.json"), "utf8"));
const original = saved.variants.find(variant => variant.id === "original");
const snapshot = { scenario: saved.basis.scenario, data: original.data };
writeFileSync(resolve(web, "src/native-region/snapshot.json"), JSON.stringify(snapshot, null, 2) + "\n");
JS
(
  cd "$adoption"
  pnpm --filter www add --save-exact --lockfile-only --ignore-scripts @puckeditor/core@0.24.2
  git add --intent-to-add apps/www/src/native-region apps/www/src/pages/native-graph.jsx
  git diff --binary -- apps/www/package.json pnpm-lock.yaml apps/www/src/native-region apps/www/src/pages/native-graph.jsx >"$evidence/adoption.patch"
)
git -C "$subject" apply --check "$evidence/adoption.patch"
sha256sum "$evidence/adoption.patch" >"$evidence/adoption.sha256"
