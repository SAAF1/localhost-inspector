import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const folder = process.argv[2];
const read = path => readFile(resolve(folder, path), "utf8").then(JSON.parse);
const summary = [];
function measure(left, right, path, differences) {
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) {
      differences.push({ path, editor: left.length, render: right.length });
      return;
    }
    for (const [index, item] of left.entries()) measure(item, right[index], path + "[" + index + "]", differences);
  } else if (left && right && typeof left === "object" && typeof right === "object") {
    for (const key of Object.keys(left)) measure(left[key], right[key], path + "." + key, differences);
  } else if (typeof left === "number" && typeof right === "number") {
    if (Math.abs(left - right) > 0.5) differences.push({ path, editor: left, render: right });
  } else if (left !== right) {
    differences.push({ path, editor: left, render: right });
  }
}

const project = capture => ({
  region: capture.region, slot: capture.slot, tables: capture.tables,
  thumbnail: {
    box: capture.thumbnail.box, heading: capture.thumbnail.heading,
    drawing: capture.thumbnail.drawing, parts: capture.thumbnail.parts,
  },
});

for (const mode of ["baseline", "inline"]) {
  const proof = await read(mode + "/bounds.json");
  assert.equal(proof.captures.length, 6);
  for (const capture of proof.captures) {
    const { editor, render, width, variant } = capture;
    const deltas = [];
    measure(project(editor), project(render), "project", deltas);
    summary.push({ mode, width, variant, viewport: editor.viewport, deltas,
      editorThumbnail: editor.thumbnail.box, renderThumbnail: render.thumbnail.box,
      editorTables: editor.tables.map(table => table.box), renderTables: render.tables.map(table => table.box),
      editorFields: editor.tables.map(table => table.fields.length),
      renderFields: render.tables.map(table => table.fields.length),
      direct: editor.thumbnail.direct, dragTarget: editor.thumbnail.dragTarget, wrapperTarget: editor.thumbnail.wrapperTarget,
    });
  }
}
await writeFile(resolve(folder, "comparison.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary.map(({ deltas, ...row }) => ({ ...row, differences: deltas.length }))));

for (const item of summary.filter(row => row.mode === "baseline")) {
  if (item.width === 1280) assert.ok(item.deltas.length, "Expected desktop geometry divergence");
  assert.equal(item.direct, false);
  assert.equal(item.wrapperTarget, "thumbnail");
}
for (const item of summary.filter(row => row.mode === "inline")) {
  assert.equal(item.direct, true);
  assert.equal(item.dragTarget, "thumbnail");
  assert.deepEqual(item.deltas, [], `Project geometry diverges at ${item.width} / ${item.variant}`);
}
const [original, inline] = await Promise.all(["baseline/durable.json", "inline/durable.json"].map(read));
assert.deepEqual(inline.variants.map(variant => variant.data), original.variants.map(variant => variant.data));
