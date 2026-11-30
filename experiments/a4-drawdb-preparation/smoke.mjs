import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const { chromium } = await import(process.env.A4_PLAYWRIGHT ?? "playwright");
const executablePath = process.env.A4_CHROME;
const evidence = process.env.A4_SMOKE_EVIDENCE;
const workspace = process.env.A4_SMOKE_WORKSPACE;
const ordinary = process.env.A4_ORDINARY_URL;
const editor = process.env.A4_NATIVE_DEV_URL;
const cold = process.env.A4_NATIVE_COLD_URL;
const reset = process.env.A4_NATIVE_RESET_URL;
const viewport = { width: 1280, height: 900 };
const report = { viewport };
const initial = "products";
const edited = "Public smoke products";
const output = (name, value) => writeFile(resolve(evidence, name), JSON.stringify(value, null, 2) + "\n");
const readDocument = state => readFile(resolve(workspace, state, "document.json"), "utf8").then(JSON.parse);
const canvasTable = (page, name) => page.locator(`svg[aria-label="${name} canvas table"]`);
const sourceData = variant => variant.data.content[0].props.content.find(component => component.props.id === "table-one").props;

async function count(locator, expected) {
  await locator.nth(expected - 1).waitFor({ state: "attached" });
  assert.equal(await locator.count(), expected);
}

async function diagrams(page) {
  return page.evaluate(async () => {
    const result = await indexedDB.databases();
    if (!result.some(database => database.name === "drawDB")) return [];
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("drawDB");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = db.transaction("diagrams").objectStore("diagrams").getAll();
        request.onsuccess = () => { db.close(); resolve(request.result); };
        request.onerror = () => { db.close(); reject(request.error); };
      };
    });
  });
}

async function ordinaryDrawDb(browser) {
  const profile = await browser.newContext({ viewport, locale: "en-US" });
  try {
    const page = await profile.newPage();
    await page.goto(ordinary + "/templates");
    await page.getByText("Bank schema", { exact: true }).waitFor();
    assert.deepEqual(await diagrams(page), []);
    await count(page.locator("button").filter({ has: page.locator(".fa-code-fork") }), 6);
    const bank = page.getByText("Bank schema", { exact: true }).locator("..").getByRole("button");
    const [fork] = await Promise.all([page.waitForEvent("popup"), bank.click()]);
    const objects = fork.locator("#diagram foreignObject.group");
    await count(objects, 7);
    const add = fork.locator("button").filter({ has: fork.locator('svg[height="26"][width="26"] path[d$="M22 17 L22 25 M18 21 L26 21 M1 8 L22 8"]') });
    await add.hover();
    await fork.getByText("Add table", { exact: true }).waitFor();
    await add.click();
    await count(objects, 8);
    await fork.keyboard.press("Control+s");
    await fork.waitForURL("**/editor/diagrams/*");
    const reopened = await profile.newPage();
    await reopened.goto(fork.url());
    await count(reopened.locator("#diagram foreignObject.group"), 8);
    const saved = (await diagrams(reopened)).find(diagram => reopened.url().endsWith("/" + diagram.diagramId));
    assert.equal(saved?.tables.length, 8);
    await reopened.screenshot({ path: resolve(evidence, "ordinary-reopened.png") });
    return { origin: ordinary, seededTemplates: 6, before: 7, persisted: 8, reopened: 8, url: reopened.url() };
  } finally {
    await profile.close();
  }
}

async function nativeDrawDb(browser) {
  const profile = await browser.newContext({ viewport, locale: "en-US" });
  const coldProfile = await browser.newContext({ viewport, locale: "en-US" });
  const errors = [];
  const diagnostics = [];
  const page = await profile.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (["error", "warning"].includes(message.type())) diagnostics.push(message.text());
  });
  page.on("response", response => {
    if (response.status() >= 400) diagnostics.push(`${response.status()} ${response.url()}`);
  });
  try {
    await page.goto(editor);
    const frame = page.frameLocator("iframe").first();
    const rendered = canvasTable(frame, initial);
    await rendered.waitFor({ timeout: 15000 });
    assert.equal(await frame.locator("body").getAttribute("theme-mode"), "light");
    await frame.locator('link[rel="stylesheet"][href*="drawdb"]').waitFor({ state: "attached" });
    await rendered.getByText("INT", { exact: true }).first().waitFor();
    await rendered.getByText(initial, { exact: true }).click();

    const name = page.getByRole("textbox", { name: "Table name override" });
    await name.fill(edited);
    await canvasTable(frame, edited).waitFor();
    await page.locator("header").getByText("Save", { exact: true }).filter({ visible: true }).click();
    await page.getByRole("status").filter({ hasText: /^Saved revision 1$/ }).waitFor();
    const durable = await readDocument("native-original");
    assert.equal(sourceData(durable.variants[0]).name, edited);
    assert.equal(durable.variants[0].revision, 1);
    assert.deepEqual(await diagrams(page), []);
    await page.screenshot({ path: resolve(evidence, "native-editor.png") });

    const reopened = await coldProfile.newPage();
    reopened.on("pageerror", error => errors.push(error.message));
    await reopened.goto(cold + "/render.html?variant=original");
    await canvasTable(reopened, edited).waitFor();
    assert.equal(await reopened.locator("[data-revision]").getAttribute("data-revision"), "1");
    assert.equal(await reopened.locator("body").getAttribute("theme-mode"), "light");
    const fresh = await coldProfile.newPage();
    await fresh.goto(reset + "/render.html?variant=original");
    await canvasTable(fresh, initial).waitFor();
    assert.equal(await canvasTable(fresh, edited).count(), 0);
    assert.equal(await fresh.locator("[data-revision]").getAttribute("data-revision"), "0");
    const empty = await readDocument("native-reset");
    assert.deepEqual(empty.baseline, durable.baseline);
    assert.equal(sourceData(empty.variants[0]).name, "");
    assert.deepEqual(await diagrams(fresh), []);
    assert.deepEqual(errors, []);
    await output("native-durable.json", durable);
    await output("native-reset.json", empty);
    await reopened.screenshot({ path: resolve(evidence, "native-cold-render.png") });
    return { editor, cold, reset, before: initial, after: edited, durableRevision: 1, resetRevision: 0 };
  } catch (error) {
    const frames = await Promise.all(page.frames().map(async frame => ({
      url: frame.url(),
      text: (await frame.locator("body").innerText({ timeout: 2000 }).catch(() => "")).slice(0, 2000),
      tables: await frame.locator("svg[aria-label]").evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label"))),
    })));
    await output("native-diagnostics.json", { errors, diagnostics, frames });
    console.error("Native setup diagnostics:", { errors, diagnostics, frames });
    throw error;
  } finally {
    await coldProfile.close();
    await profile.close();
  }
}

const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
try {
  report.browser = browser.version();
  for (const [name, verify] of [["ordinary", ordinaryDrawDb], ["native", nativeDrawDb]]) {
    const started = performance.now();
    console.log("Starting", name);
    report[name] = { ...await verify(browser), seconds: Number(((performance.now() - started) / 1e3).toFixed(2)) };
    console.log(name, report[name]);
    await output("summary.json", report);
  }
} finally {
  await browser.close();
}
