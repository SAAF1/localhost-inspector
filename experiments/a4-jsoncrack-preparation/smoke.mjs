import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [stage, origin] = process.argv.slice(2);
const evidence = process.env.A4_EVIDENCE;
const { chromium } = await import(pathToFileURL(process.env.A4_PLAYWRIGHT).href);
const browser = await chromium.launch({ executablePath: process.env.A4_CHROME, headless: true });
const diagnostics = { errors: [], console: [], responses: [] };
const width = 1280;
const height = 900;
const context = viewport => browser.newContext({ viewport, deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC" });
const write = (name, data) => writeFile(resolve(evidence, name), JSON.stringify(data, null, 2) + "\n");
const capture = (page, name) => page.screenshot({ path: resolve(evidence, name), animations: "disabled" });
const graph = (scope, label) => scope.locator(`[aria-label="${label}"] .jsoncrack-space`);
const library = "Reusable JSON Crack graph";

function observe(page) {
  page.on("pageerror", error => diagnostics.errors.push(error.stack));
  page.on("console", message => {
    if (["error", "warning"].includes(message.type())) diagnostics.console.push(message.text());
  });
  page.on("response", response => {
    if (response.status() >= 400) diagnostics.responses.push([response.status(), response.url()]);
  });
  return page;
}

async function metric(locator) {
  await locator.waitFor();
  return locator.evaluate(async node => {
    const document = node.ownerDocument;
    const view = document.defaultView;
    await document.fonts.ready;
    const css = view.getComputedStyle(node.closest('[aria-label="JSON data visualization"]') ?? node);
    const rect = node.getBoundingClientRect().toJSON();
    const frame = view.frameElement;
    return {
      viewport: { width: view.innerWidth, height: view.innerHeight, dpr: view.devicePixelRatio, visualScale: view.visualViewport?.scale },
      frame: frame?.getBoundingClientRect().toJSON() ?? null,
      theme: document.documentElement.getAttribute("data-mantine-color-scheme"),
      font: css.fontFamily,
      fonts: document.fonts.status,
      css: { background: css.backgroundColor, backgroundImage: css.backgroundImage },
      rect,
      document: document.URL,
    };
  });
}

async function ordinary(page) {
  await page.goto(origin + "/editor");
  await page.getByRole("button", { name: "Stay in JSON Crack" }).click({ timeout: 12000 });
  const space = page.locator(".jsoncrack-space").first();
  await space.getByText("Apple", { exact: false }).first().waitFor({ timeout: 25000 });
  await page.getByRole("button", { name: "search", exact: true }).click();
  await page.getByPlaceholder("Search nodes").waitFor({ timeout: 8000 });
  const desktop = await metric(space);
  assert.equal(desktop.viewport.width, width);
  assert.equal(desktop.viewport.height, height);
  await capture(page, "ordinary-1280-dark.png");
  await page.setViewportSize({ width: 768, height });
  await page.getByTitle("Light Mode", { exact: true }).click();
  await page.locator('html[data-mantine-color-scheme="light"]').waitFor({ state: "attached" });
  const tablet = await metric(space);
  assert.equal(tablet.viewport.width, 768);
  assert.equal(tablet.theme, "light");
  await capture(page, "ordinary-768-light.png");
  await write("ordinary.json", { route: "/editor", openedSearch: true, desktop, tablet });
}

async function editor(page) {
  await page.goto(origin);
  const iframe = page.frameLocator("iframe").first();
  const node = graph(iframe, library);
  await node.getByText("Apple", { exact: false }).first().waitFor({ timeout: 25000 });
  await iframe.getByTestId("dropzone:Panel-tree:content").getByText("fruits:", { exact: true }).waitFor({ timeout: 10000 });
  const desktopControl = page.getByTitle("Switch to Desktop 1280 × 900 viewport", { exact: true });
  if (await desktopControl.isEnabled()) await desktopControl.click();
  const desktop = await metric(node);
  assert.deepEqual(desktop.viewport, { width, height, dpr: 1, visualScale: 1 });
  assert.ok(Math.abs(desktop.frame.width - width) < 1, "Puck desktop display must remain at 100% zoom");
  await capture(page, "native-editor-1280.png");
  await page.getByTitle("Switch to Tablet 768 × 900 viewport", { exact: true }).click();
  await iframe.locator("body").evaluate(body => new Promise((done, fail) => {
    const view = body.ownerDocument.defaultView;
    const timeout = view.setTimeout(() => fail(new Error("Tablet app frame did not reach 768 CSS pixels")), 5000);
    const check = () => {
      if (view.innerWidth === 768) {
        view.clearTimeout(timeout);
        done();
      } else view.requestAnimationFrame(check);
    };
    check();
  }));
  const before = await metric(node);
  assert.deepEqual(before.viewport, { width: 768, height, dpr: 1, visualScale: 1 });
  assert.ok(Math.abs(before.frame.width - 768) < 1, "Puck tablet display must remain at 100% zoom");
  assert.equal(before.css.background, "rgb(20, 20, 20)");
  await iframe.locator('[data-puck-component="LibraryGraph-library-graph"]').click({ position: { x: 30, y: 30 } });
  const theme = page.getByTitle("Canvas theme", { exact: true }).filter({ visible: true });
  await theme.selectOption({ label: "Light" });
  const selected = JSON.parse(await theme.inputValue()).value;
  assert.equal(selected, "light");
  await page.locator("header").getByText("Save", { exact: true }).filter({ visible: true }).click();
  await page.getByRole("status").filter({ hasText: /^Saved revision 1$/ }).waitFor();
  const durable = JSON.parse(await readFile(resolve(process.env.A4_STATE, "document.json"), "utf8"));
  const props = durable.variants[0].data.content[2].props.content[0].props;
  assert.equal(props.theme, "light");
  const after = await metric(node);
  assert.equal(after.css.background, "rgb(247, 247, 247)");
  await capture(page, "native-editor-768-selected.png");
  await write("editor.json", { desktop, before, after, selected, documentId: durable.storeId, variantId: durable.variants[0].id, revision: durable.variants[0].revision });
}

async function render(page) {
  await page.goto(origin + "/render.html?variant=original");
  const node = graph(page, library);
  await node.getByText("Apple", { exact: false }).first().waitFor({ timeout: 25000 });
  assert.equal(await page.locator("[data-revision]").getAttribute("data-revision"), "1");
  assert.equal(await page.locator("[data-variant][data-revision]").getAttribute("data-variant"), "original");
  assert.equal(await page.getByRole("navigation", { name: "Saved region" }).count(), 0);
  const desktop = await metric(node);
  const edit = JSON.parse(await readFile(resolve(evidence, "editor.json"), "utf8"));
  assert.equal(desktop.css.background, edit.after.css.background);
  assert.equal(desktop.theme, "dark");
  await capture(page, "native-fresh-1280-dark.png");
  await page.setViewportSize({ width: 768, height });
  await page.getByTitle("Light Mode", { exact: true }).click();
  await page.locator('html[data-mantine-color-scheme="light"]').waitFor({ state: "attached" });
  const tablet = await metric(node);
  assert.equal(tablet.viewport.width, 768);
  assert.equal(tablet.theme, "light");
  await capture(page, "native-fresh-768-light.png");
  await write("renderer.json", { desktop, tablet, variant: "original", revision: 1 });
}

try {
  const profile = await context(stage === "editor" ? { width: 2160, height: 1120 } : { width, height });
  const page = observe(await profile.newPage());
  const checks = { ordinary, editor, render };
  await checks[stage](page);
  assert.deepEqual(diagnostics.errors, []);
} catch (error) {
  await capture(browser.contexts()[0].pages()[0], stage + "-failure.png").catch(() => {});
  console.error(error, diagnostics);
  process.exitCode = 1;
} finally {
  await write(stage + "-diagnostics.json", diagnostics);
  await browser.close();
}
