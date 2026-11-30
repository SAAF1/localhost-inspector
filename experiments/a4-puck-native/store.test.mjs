import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openStore } from "./store.mjs";

const data = { root: { props: {} }, content: [] };

test("an equal-revision document with a different identity rejects old saves and forks", () => {
  const root = mkdtempSync(join(tmpdir(), "puck-store-basis-"));
  try {
    const basis = { scenario: "shared preparation" };
    const old = openStore(join(root, "old"), basis, data);
    const newerPath = join(root, "newer");
    const newer = openStore(newerPath, basis, data);
    const oldToken = old.read().basisToken;
    const file = join(newerPath, "document.json");
    const before = readFileSync(file);
    const draft = { action: "save", id: "original", revision: 0, data, basisToken: oldToken };

    assert.notEqual(oldToken, newer.read().basisToken);
    assert.throws(() => newer.write(draft), { status: 409, boundary: "basis" });
    assert.throws(() => newer.write({ ...draft, action: "fork" }), { status: 409, boundary: "basis" });
    assert.throws(() => newer.write({ ...draft, basisToken: undefined }), { status: 409, boundary: "basis" });
    assert.deepEqual(readFileSync(file), before);

    const valid = { ...draft, basisToken: newer.read().basisToken };
    assert.equal(newer.write(valid).variants[0].revision, 1);
    assert.throws(() => newer.write(valid), { status: 409, boundary: "revision" });
    assert.equal(newer.write({ ...valid, action: "fork" }).variants.length, 2);
    assert.equal(openStore(newerPath, basis, data).read().basisToken, valid.basisToken);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opening an older document adds identity without altering its saved data or revisions", () => {
  const directory = mkdtempSync(join(tmpdir(), "puck-store-legacy-"));
  try {
    const basis = { scenario: "legacy preparation" };
    const variants = [{ id: "original", label: "Original", revision: 4, data }];
    const file = join(directory, "document.json");
    writeFileSync(file, JSON.stringify({ basis, variants, baseline: data }));
    const store = openStore(directory, basis, data);
    assert.deepEqual(store.read().variants, variants);
    assert.deepEqual(store.read().baseline, data);
    assert.equal(openStore(directory, basis, data).read().basisToken, store.read().basisToken);

    const before = readFileSync(file);
    const request = { action: "save", id: "original", revision: 4, data, basisToken: store.read().basisToken };
    const staging = join(directory, "document.json.next");
    mkdirSync(staging);
    assert.throws(() => store.write(request), { status: 503, boundary: "store_write" });
    assert.deepEqual(readFileSync(file), before);
    rmSync(staging, { recursive: true });
    assert.equal(store.write(request).variants[0].revision, 5);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
