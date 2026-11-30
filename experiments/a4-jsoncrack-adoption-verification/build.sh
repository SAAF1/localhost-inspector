#!/usr/bin/env bash
set -euo pipefail

source_commit=c30e379df2c35af5f7d6e81476acf329d3980598
source_tree=88b05e8853ad6b043b14c630b06bc9b581384636
stock_lock=af5871f7a2e77bfd5128fbe58fb86b418f792027ffdc1e1392549756caff7935
engine=c97b04a6bf1e918f4a0353081eb98311d436188e
public_prep=4d92ea1f232469e11ace3b10174dcb7ff81ba6e3
input=$(realpath "$ADOPTION_CHECK")
subject=$ADOPTION_SOURCE
evidence=$ADOPTION_EVIDENCE
mkdir -p "$evidence" "$RUNNER_TEMP/adoption-corepack"
cp "$input"/{source-save.json,provenance.json} "$evidence"

git diff --exit-code "$engine" HEAD -- experiments/a4-puck-native
git diff --exit-code "$public_prep" HEAD -- experiments/a4-jsoncrack-preparation
git init "$subject"
git -C "$subject" fetch --no-tags --depth 1 https://github.com/AykutSarac/jsoncrack.com.git "$source_commit"
git -C "$subject" checkout --detach FETCH_HEAD
test "$(git -C "$subject" rev-parse HEAD)" = "$source_commit"
test "$(git -C "$subject" rev-parse HEAD^{tree})" = "$source_tree"
test -z "$(git -C "$subject" status --porcelain)"
test "$(sha256sum "$subject/pnpm-lock.yaml" | cut -d' ' -f1)" = "$stock_lock"
corepack enable --install-directory "$RUNNER_TEMP/adoption-corepack"
export PATH="$RUNNER_TEMP/adoption-corepack:$PATH"
if [[ -f "$input/adoption.patch" ]]; then
  cp "$input/adoption.patch" "$evidence/adoption.patch"
else
  mkdir -p "$evidence/durable-state"
  cp "$evidence/source-save.json" "$evidence/durable-state/document.json"
  node -e 'const fs = require("fs"); const save = JSON.parse(fs.readFileSync(process.argv[1])); if (!(save.variants.find(v => v.id === "original")?.revision >= 1)) process.exit(1);' "$evidence/source-save.json"
  bash experiments/a4-jsoncrack-preparation/adoption.sh "$subject" "$evidence" 2>&1 | tee "$evidence/frozen-adoption-generation.log"
  test -z "$(git -C "$subject" status --porcelain)"
fi
{
  node --version
  git -C "$subject" show -s --format='source=%H%nsource_tree=%T'
  sha256sum "$subject/pnpm-lock.yaml"
  sha256sum "$evidence"/{adoption.patch,source-save.json}
} | tee "$evidence/input-sha256.txt"

git -C "$subject" apply --index --check "$evidence/adoption.patch" 2>&1 | tee "$evidence/patch-apply-check.log"
git -C "$subject" apply --index "$evidence/adoption.patch"
git -C "$subject" status --porcelain=v1 > "$evidence/source-status-after-apply.txt"
git -C "$subject" diff --cached --stat > "$evidence/source-adoption-stat.txt"
git -C "$subject" diff --cached --binary > "$evidence/source-applied.patch"
git -C "$subject" diff --exit-code
cmp "$subject/apps/www/src/native-region/registration.jsx" experiments/a4-jsoncrack-preparation/registration.jsx
node --input-type=module - "$subject" "$evidence" <<'JS' | tee "$evidence/snapshot-proof.json"
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const [subject, evidence] = process.argv.slice(2);
const read = (...paths) => readFileSync(resolve(...paths), "utf8");
const json = (...paths) => JSON.parse(read(...paths));
const digest = value => createHash("sha256").update(value).digest("hex");
const proof = json(evidence, "provenance.json");
const patchSha256 = digest(read(evidence, "adoption.patch"));
if (proof.patchSha256) assert.equal(patchSha256, proof.patchSha256);
assert.equal(digest(read(evidence, "source-save.json")), proof.publicSaveSha256);
const originalSave = json(evidence, "source-save.json");
const original = originalSave.variants.find(variant => variant.id === "original");
const adopted = json(subject, "apps/www/src/native-region/snapshot.json");
assert.ok(original.revision >= 1);
assert.deepEqual(adopted, { scenario: originalSave.basis.scenario, data: original.data });
const example = json(subject, "apps/www/src/data/example.json");
const graph = adopted.data.content.flatMap(block => block.props.content ?? []).find(block => block.type === "LibraryGraph");
assert.deepEqual(JSON.parse(graph.props.json), example);
assert.equal(graph.props.theme, "light");
const manifest = json(subject, "apps/www/package.json");
assert.equal(manifest.dependencies["@puckeditor/core"], "0.24.2");
console.log(JSON.stringify({
  sourceSaveStoreId: originalSave.storeId, sourceSaveVariantId: original.id, sourceSaveRevision: original.revision,
  servedSnapshotKeys: Object.keys(adopted), graphId: graph.props.id, graphTheme: graph.props.theme,
  graphDataMatchesStockExample: true, productionPuckPin: manifest.dependencies["@puckeditor/core"], patchSha256,
}, null, 2));
JS

cd "$subject"
test "$(pnpm --version)" = "10.20.0"
pnpm --filter www... install --frozen-lockfile 2>&1 | tee "$evidence/production-install.log"
pnpm --filter www list --depth 0 --prod > "$evidence/production-dependencies.txt"
set +e
pnpm build:www --env-mode=loose 2>&1 | tee "$evidence/production-build.log"
build_result=${PIPESTATUS[0]}
set -e
git status --porcelain=v1 > "$evidence/source-status-after-build.txt"
git diff --binary > "$evidence/production-build-source-output.patch"
git diff --cached --binary | cmp "$evidence/source-applied.patch" -
printf '%s\n' "$build_result" > "$evidence/production-build-exit-status.txt"
if [[ $build_result != 0 ]]; then exit "$build_result"; fi
test -f apps/www/out/native-graph.html
test -f apps/www/out/editor.html
sha256sum apps/www/out/{native-graph,editor}.html > "$evidence/production-route-sha256.txt"
