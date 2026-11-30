import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, mkdirSync, readFileSync, readlinkSync, rmdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";

const [ordinaryPath, prepPath, evidencePath] = process.argv.slice(2).map(value => resolve(value));
assert(ordinaryPath && prepPath && evidencePath, "Pass ordinary app, preparation JSON, and new evidence directory");
mkdirSync(evidencePath);
const host = resolve(import.meta.dirname, "../a4-puck-native");
const durations = [];
const processes = [];
const evidence = [];
const clock = performance.now();
const origin = port => `http://127.0.0.1:${port}`;
let browser;
const report = (event, fields = {}) => {
  const entry = { event, at: new Date().toISOString(), ms: Math.round(performance.now() - clock), ...fields };
  evidence.push(entry);
  console.log(JSON.stringify(entry));
};

async function until(observe, message) {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const value = await observe();
    if (value) return value;
    if (performance.now() >= deadline) throw new Error(message);
    await delay(75);
  }
}

async function start(name, cwd, port, state, mode, preparation = prepPath) {
  const executable = process.execPath;
  const args = [join(cwd, "node_modules/vite/bin/vite.js"), ...(mode ? [mode] : []), "--host", "127.0.0.1", "--port", String(port), "--strictPort"];
  const child = spawn(executable, args, {
    cwd,
    env: { ...process.env, A4_PREPARATION: preparation, A4_STATE: state },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log = createWriteStream(join(evidencePath, `${name}.log`));
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const record = { name, executable, args, cwd, port, state, pid: child.pid, stopCommand: `kill -TERM ${child.pid}` };
  processes.push({ child, log, record });
  await until(async () => {
    if (child.exitCode !== null) throw new Error(`${name} exited before readiness. Inspect the server log.`);
    try { return (await fetch(origin(port))).ok; } catch { return false; }
  }, `${name} did not become ready`);
  record.observedCwd = readlinkSync(`/proc/${child.pid}/cwd`);
  assert.equal(record.observedCwd, cwd);
  report("server_started", record);
  return child;
}

async function stop(child) {
  if (!child) return;
  const specific = processes.find(item => item.child === child);
  if (child.exitCode === null && child.signalCode === null) {
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
  }
  specific.log.end();
  const stillListening = await fetch(origin(specific.record.port)).then(() => true, () => false);
  assert.equal(stillListening, false);
  report("server_stopped", { ...specific.record, exitCode: child.exitCode, signal: child.signalCode, listening: false });
  processes.splice(processes.indexOf(specific), 1);
}

async function newBrowser() {
  browser = await chromium.launch();
  report("browser_started", { version: browser.version(), executable: chromium.executablePath(), profile: "Playwright fresh temporary profile" });
}

async function page() {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 960 },
    deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC",
  });
  const view = await context.newPage();
  view.setDefaultTimeout(10_000);
  view.on("pageerror", error => report("page_error", { url: view.url(), message: error.message }));
  return view;
}

const canvas = view => view.frameLocator("iframe").first();
const review = view => view.getByRole("link", { name: "Review", exact: true });
const checkIn = view => view.getByRole("link", { name: "Daily Check-in", exact: true });
const regionBar = view => view.getByRole("navigation", { name: "Saved region" });
const status = view => regionBar(view).getByRole("status");
const saveControl = view => view.locator(".Puck").getByText("Save", { exact: true });
const variantField = view => view.locator('select[title="Button variant"]:visible');

async function roleVariant(scope, name, value) {
  const link = name === "Review" ? review(scope) : checkIn(scope);
  await link.waitFor();
  const indicator = new RegExp(`(?:^| )MuiButton-${value}(?: |$)`);
  await until(async () => indicator.test(await link.getAttribute("class")), `${name} did not render MUI ${value}`);
  return link.evaluate(element => {
    const doc = element.ownerDocument;
    const win = doc.defaultView;
    const style = win.getComputedStyle(element);
    const body = win.getComputedStyle(doc.body);
    return {
      tag: element.tagName, href: element.href, className: element.className,
      viewport: [win.innerWidth, win.innerHeight], dpr: win.devicePixelRatio,
      bodyBackground: body.backgroundColor, bodyImage: body.backgroundImage,
      buttonBackground: style.backgroundColor, buttonBorder: style.borderTopStyle,
      bodyFont: body.fontFamily, interLoaded: doc.fonts.check("600 16px Inter") && [...doc.fonts].some(font => font.family === "Inter" && font.status === "loaded"),
      emotionStyleTags: doc.head.querySelectorAll("style[data-emotion]").length,
      mirrorStyleTags: doc.head.querySelectorAll("[data-puck-style-mirror]").length,
    };
  });
}

async function edit(view, value) {
  const field = variantField(view);
  if (!(await field.isVisible())) {
    await canvas(view).locator('[data-puck-component="ReviewLink-sprint"]').click();
  }
  const gesture = performance.now();
  await field.focus();
  const chosen = JSON.stringify({ value });
  await field.selectOption(chosen);
  assert.equal(await field.inputValue(), chosen);
  const effect = await roleVariant(canvas(view), "Review", value);
  await until(async () => (await status(view).innerText()).includes("Unsaved draft"), "Draft was not marked unsaved");
  durations.push({ value, observedDomByMs: Math.round(performance.now() - gesture) });
  report("live_effect", { value, effect });
}

async function save(view, expected = 200) {
  const [response] = await Promise.all([
    view.waitForResponse(result => result.url().endsWith("/api/document") && result.request().method() === "POST"),
    saveControl(view).click(),
  ]);
  const data = await response.json();
  report("save_response", { http: response.status(), boundary: data.boundary, error: data.error, versions: data.variants?.map(({ id, revision }) => ({ id, revision })) });
  assert.equal(response.status(), expected);
  if (expected === 200) await until(async () => (await status(view).innerText()).startsWith("Saved revision"), "Save not acknowledged");
  return data;
}

function readState(state) {
  return readFileSync(join(state, "document.json"));
}

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const dataIn = (state, id) => JSON.parse(readState(state)).variants.find(item => item.id === id);
const expectVariant = (artifact, value) => assert.equal(artifact.data.content[1].props.links.find(item => item.type === "ReviewLink").props.variant, value);

try {
  const app = await start("ordinary", ordinaryPath, 54141, "");
  await newBrowser();
  const normal = await page();
  await normal.goto(origin(54141));
  await normal.getByRole("link", { name: "New Sprint" }).click();
  await normal.getByRole("textbox", { name: "Sprint Name" }).fill("Release Sprint");
  await normal.getByRole("textbox", { name: "Goal Description" }).fill("Verify the real dashboard actions");
  await normal.getByRole("button", { name: "Add", exact: true }).click();
  await normal.getByRole("button", { name: "Start Sprint", exact: true }).click();
  const normalReview = await roleVariant(normal, "Review", "outlined");
  const normalCheckIn = await roleVariant(normal, "Check-in", "contained");
  await normal.screenshot({ path: join(evidencePath, "ordinary-dashboard.png") });
  report("ordinary_baseline", { normalReview, normalCheckIn });
  assert.equal(normalReview.tag, "A");

  const primaryState = join(evidencePath, "primary-state");
  const primary = await start("native-primary", host, 54142, primaryState);
  const editor = await page();
  await editor.goto(origin(54142));
  const initial = await roleVariant(canvas(editor), "Review", "outlined");
  assert.equal(initial.bodyBackground, normalReview.bodyBackground);
  assert.equal(initial.buttonBorder, normalReview.buttonBorder);
  assert.equal(initial.bodyImage, normalReview.bodyImage);
  assert(initial.emotionStyleTags > 0);
  await editor.screenshot({ path: join(evidencePath, "native-initial.png") });
  report("native_initial", { initial, disk: hash(readState(primaryState)) });

  await edit(editor, "contained");
  await save(editor);
  await edit(editor, "text");
  await save(editor);
  const v2 = readState(primaryState);
  expectVariant(dataIn(primaryState, "original"), "text");
  await roleVariant(canvas(editor), "Check-in", "contained");
  await editor.screenshot({ path: join(evidencePath, "native-edited.png") });

  const picker = regionBar(editor).getByRole("combobox", { name: "Variant", exact: true });
  await editor.getByRole("button", { name: "Duplicate as alternative" }).click();
  await until(async () => (await picker.inputValue()) !== "original", "Alternative was not selected");
  const alternative = await picker.inputValue();
  await edit(editor, "outlined");
  await save(editor);
  expectVariant(dataIn(primaryState, alternative), "outlined");
  assert.deepEqual(dataIn(primaryState, "original"), JSON.parse(v2).variants[0]);
  await picker.selectOption("original");
  await roleVariant(canvas(editor), "Review", "text");
  await editor.getByRole("button", { name: "Compare with initial region" }).click();
  await roleVariant(editor.getByRole("region", { name: "Initial region comparison" }), "Review", "outlined");
  assert.equal(await saveControl(editor).isVisible(), false);
  await editor.getByRole("button", { name: "Return to editing" }).click();
  await roleVariant(canvas(editor), "Review", "text");
  await editor.reload();
  await roleVariant(canvas(editor), "Review", "text");
  report("primary_reopened", { alternative, original: dataIn(primaryState, "original"), disk: hash(readState(primaryState)) });
  await browser.close();
  browser = undefined;
  await stop(primary);
  const built = await start("native-cold-render", host, 54143, primaryState, "preview");
  await newBrowser();
  const cold = await page();
  await cold.goto(origin(54143));
  await roleVariant(canvas(cold), "Review", "text");
  const [production] = await Promise.all([
    cold.waitForEvent("popup"),
    cold.getByRole("link", { name: "Open saved render" }).click(),
  ]);
  const rendered = await roleVariant(production, "Review", "text");
  await roleVariant(production, "Check-in", "contained");
  assert.equal(await production.locator('iframe,[data-puck-component]').count(), 0);
  assert.equal(await production.locator('[data-variant="original"][data-revision="2"]').count(), 1);
  assert.equal(await production.getByRole("button", { name: "Save", exact: true }).count(), 0);
  assert.equal(rendered.bodyBackground, normalReview.bodyBackground);
  await production.screenshot({ path: join(evidencePath, "native-production.png") });
  await review(production).focus();
  await production.keyboard.press("Enter");
  await production.waitForURL(`${origin(54141)}/sprint/review`);
  await production.getByText("Sprint Review", { exact: true }).first().waitFor();
  report("cold_production_accepted", { from: "original", revision: 2, rendered, navigatedTo: production.url(), disk: hash(readState(primaryState)) });
  await stop(built);

  const undoState = join(evidencePath, "undo-state");
  const companion = await start("native-companion", host, 54142, undoState);
  const undo = await page();
  await undo.goto(origin(54142));
  const undoPicker = regionBar(undo).getByRole("combobox", { name: "Variant", exact: true });
  await roleVariant(canvas(undo), "Review", "outlined");
  await undo.getByRole("button", { name: "Duplicate as alternative" }).click();
  const neighborId = await until(async () => {
    const id = await undoPicker.inputValue();
    return id !== "original" && id;
  }, "Undo companion alternative did not open");
  await edit(undo, "text");
  await save(undo);
  const neighborBefore = dataIn(undoState, neighborId);
  await undoPicker.selectOption("original");
  await edit(undo, "contained");
  await save(undo);
  // Puck records one history entry for changes within its 250 ms debounce.
  // Keep the two companion gestures in distinct settled entries.
  await delay(300);
  await edit(undo, "text");
  await save(undo);
  await delay(300);
  await undo.getByTitle("undo", { exact: true }).click();
  await roleVariant(canvas(undo), "Review", "contained");
  expectVariant(dataIn(undoState, "original"), "text");
  await save(undo);
  expectVariant(dataIn(undoState, "original"), "contained");
  assert.deepEqual(dataIn(undoState, neighborId), neighborBefore);
  report("native_undo_companion", { historyUnit: "one settled field edit, after 250 ms Puck coalescing", before: "text", draftAfterUndo: "contained", durability: "only after separate Save", protectedAlternative: neighborId });
  await stop(companion);

  const probeState = join(evidencePath, "probe-state");
  const recovery = await start("native-recovery", host, 54142, probeState);
  const firstWriter = await page();
  const secondWriter = await page();
  await firstWriter.goto(origin(54142));
  await secondWriter.goto(origin(54142));
  await edit(firstWriter, "contained");
  await save(firstWriter);
  const before = readState(probeState);
  await edit(firstWriter, "text");
  const staging = join(probeState, "document.json.next");
  mkdirSync(staging);
  try {
    const failure = await save(firstWriter, 503);
    assert.equal(failure.boundary, "store_write");
    assert.match(await firstWriter.locator(".region-error").innerText(), /EEXIST/);
    assert.deepEqual(readState(probeState), before);
    const failedRender = await page();
    await failedRender.goto(`${origin(54142)}/render.html`);
    await roleVariant(failedRender, "Review", "contained");
    await roleVariant(canvas(firstWriter), "Review", "text");
    report("file_write_failure_preserved", { before: hash(before), after: hash(readState(probeState)), draft: "text", durable: "contained", pathReached: failure.boundary, fault: "exclusive staging exists" });
  } finally {
    rmdirSync(staging);
  }
  await save(firstWriter);
  const newer = readState(probeState);
  await edit(secondWriter, "contained");
  const conflict = await save(secondWriter, 409);
  assert.equal(conflict.boundary, "revision");
  assert.deepEqual(readState(probeState), newer);
  await secondWriter.getByRole("button", { name: "Save draft as alternative" }).click();
  const secondPicker = regionBar(secondWriter).getByRole("combobox", { name: "Variant", exact: true });
  const recoveredId = await until(async () => {
    const id = await secondPicker.inputValue();
    return id !== "original" && id;
  }, "Stale draft did not become a saved alternative");
  expectVariant(dataIn(probeState, recoveredId), "contained");
  expectVariant(dataIn(probeState, "original"), "text");
  report("stale_revision_preserved", { pathReached: conflict.boundary, newer: hash(newer), preserved: dataIn(probeState, "original"), recoveredId });
  await stop(recovery);

  // The old editor stays mounted across a real same-origin host restart.
  // Built preview has no development HMR client that could reload its draft.
  const previousState = join(evidencePath, "basis-previous-state");
  const previous = await start("basis-previous", host, 54143, previousState, "preview");
  const previousSave = await page();
  const previousFork = await page();
  await previousSave.goto(origin(54143));
  await edit(previousSave, "contained");
  const previousSaved = await save(previousSave);
  await previousFork.goto(origin(54143));
  await roleVariant(canvas(previousFork), "Review", "contained");
  await edit(previousSave, "text");
  await edit(previousFork, "text");
  const previousBytes = readState(previousState);
  await stop(previous);

  const nextPreparation = join(evidencePath, "replacement-preparation.json");
  const prior = JSON.parse(readFileSync(prepPath));
  // Keep the real imports, variant ID, initial data, source commit and origin.
  // Change a public scenario input and start a separate document store.
  writeFileSync(nextPreparation, JSON.stringify({
    ...prior,
    registration: resolve(dirname(prepPath), prior.registration),
    scenario: { ...prior.scenario, sprintName: "Replacement Sprint" },
  }));
  const currentState = join(evidencePath, "basis-current-state");
  execFileSync(process.execPath, [join(host, "node_modules/vite/bin/vite.js"), "build"], {
    cwd: host,
    env: { ...process.env, A4_PREPARATION: nextPreparation, A4_STATE: currentState },
    stdio: "inherit",
  });
  const replacement = await start("basis-current", host, 54143, currentState, "preview", nextPreparation);
  const current = await page();
  await current.goto(origin(54143));
  await canvas(current).getByText("Current Sprint: Replacement Sprint", { exact: true }).waitFor();
  await edit(current, "contained");
  const currentSaved = await save(current);
  assert.notEqual(previousSaved.basisToken, currentSaved.basisToken);
  assert.equal(previousSaved.variants[0].id, currentSaved.variants[0].id);
  assert.equal(previousSaved.variants[0].revision, currentSaved.variants[0].revision);
  const acknowledged = readState(currentState);

  const basisSave = await save(previousSave, 409);
  assert.equal(basisSave.boundary, "basis");
  await until(async () => (await status(previousSave).innerText()).includes("Preparation changed"), "The stale editor did not show the basis conflict");
  assert.equal(await regionBar(previousSave).getByRole("link", { name: "Open saved render" }).count(), 0);
  const [forkResponse] = await Promise.all([
    previousFork.waitForResponse(result => result.url().endsWith("/api/document") && result.request().method() === "POST"),
    regionBar(previousFork).getByRole("button", { name: "Save draft as alternative" }).click(),
  ]);
  assert.equal(forkResponse.status(), 409);
  assert.equal((await forkResponse.json()).boundary, "basis");
  report("stale_preparation_refused", {
    origin: origin(54143), matchingVariant: currentSaved.variants[0].id, matchingRevision: currentSaved.variants[0].revision,
    oldScenario: previousSaved.basis.scenario.sprintName, newScenario: currentSaved.basis.scenario.sprintName,
    saveStatus: 409, forkStatus: forkResponse.status(), boundary: basisSave.boundary,
    lastAcknowledged: hash(acknowledged),
  });
  assert.deepEqual(readState(currentState), acknowledged);
  assert.deepEqual(readState(previousState), previousBytes);

  const [download] = await Promise.all([
    previousSave.waitForEvent("download"),
    regionBar(previousSave).getByRole("button", { name: "Download draft" }).click(),
  ]);
  const downloaded = readFileSync(await download.path());
  const recovered = JSON.parse(downloaded);
  assert.deepEqual(recovered.basis, previousSaved.basis);
  assert.equal(recovered.variantId, "original");
  assert.equal(recovered.baseRevision, 1);
  expectVariant(recovered, "text");
  await roleVariant(canvas(previousSave), "Review", "text");
  writeFileSync(join(evidencePath, "exported-previous-draft.json"), downloaded);

  await edit(current, "text");
  const currentRetry = await save(current);
  assert.equal(currentRetry.variants[0].revision, 2);
  assert.equal(currentRetry.basisToken, currentSaved.basisToken);
  report("preparation_recovery_verified", {
    exportedDraft: hash(downloaded), oldDocument: hash(previousBytes), newDocument: hash(readState(currentState)),
    currentRevision: currentRetry.variants[0].revision,
  });
  await stop(replacement);
  await stop(app);
} catch (error) {
  report("witness_failed", { error: error.stack });
  for (const ctx of browser?.contexts() ?? []) {
    for (const active of ctx.pages()) {
      const index = ctx.pages().indexOf(active);
      const name = `failure-${browser.contexts().indexOf(ctx)}-${index}`;
      try {
        await active.screenshot({ path: join(evidencePath, `${name}.png`), timeout: 3_000 });
        writeFileSync(join(evidencePath, `${name}.html`), await active.content());
      } catch { /* retain the original failure */ }
    }
  }
  throw error;
} finally {
  if (browser) await browser.close();
  for (const { child } of [...processes]) await stop(child);
  writeFileSync(join(evidencePath, "events.ndjson"), evidence.map(item => JSON.stringify(item)).join("\n") + "\n");
  writeFileSync(join(evidencePath, "development-observer-timings.json"), JSON.stringify(durations, null, 2) + "\n");
}
