import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [origin, subject, evidence] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(process.env.A4_PLAYWRIGHT).href);
const readJson = async file => JSON.parse(await readFile(file, "utf8"));
const snapshot = await readJson(resolve(subject, "apps/www/src/native-region/snapshot.json"));
const example = await readJson(resolve(subject, "apps/www/src/data/example.json"));
const graphBlocks = snapshot.data.content.flatMap(block => block.props.content ?? []);
const savedGraph = graphBlocks.find(block => block.type === "LibraryGraph").props;
const savedGraphData = JSON.parse(savedGraph.json);
const expectView = { width: 1280, height: 900, dpr: 1, scale: 1 };
const ordinaryMarker = "OrdinarySessionWroteThis";
const result = { snapshot: { theme: savedGraph.theme, id: savedGraph.id, data: savedGraphData }, checks: {} };
const browser = await chromium.launch({ executablePath: process.env.A4_CHROME, headless: true });
const output = (name, data) => writeFile(resolve(evidence, name), JSON.stringify(data, null, 2) + "\n");
const capture = (page, name, fullPage = false) =>
  page.screenshot({ path: resolve(evidence, name + ".png"), animations: "disabled", fullPage });

function observe(page) {
  const details = { pageErrors: [], consoleWarnings: [], failedResponses: [], requests: [] };
  page.on("pageerror", error => details.pageErrors.push(error.stack));
  page.on("console", message => {
    if (["error", "warning"].includes(message.type())) details.consoleWarnings.push(message.text());
  });
  page.on("response", response => {
    if (response.status() >= 400) details.failedResponses.push([response.status(), response.url()]);
  });
  page.on("request", request => details.requests.push(request.url()));
  return details;
}

async function measure(graph) {
  return graph.evaluate(async element => {
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    await doc.fonts.ready;
    await new Promise((done, fail) => {
      const timeout = view.setTimeout(() => fail(new Error("Graph never reached full opacity")), 6000);
      const ready = () => {
        if (view.getComputedStyle(element).opacity !== "1") return view.requestAnimationFrame(ready);
        view.clearTimeout(timeout);
        done();
      };
      ready();
    });
    const wrapper = element.closest('[aria-label="JSON data visualization"]') ?? element;
    const css = view.getComputedStyle(wrapper);
    return {
      viewport: { width: view.innerWidth, height: view.innerHeight, dpr: view.devicePixelRatio, scale: view.visualViewport.scale },
      document: doc.URL,
      sameDocument: view === view.top,
      graph: element.getBoundingClientRect().toJSON(),
      graphNodes: element.querySelectorAll("svg foreignObject").length,
      graphText: element.textContent,
      appearance: { background: css.backgroundColor, grid: css.backgroundImage, font: css.fontFamily },
      rootTheme: doc.documentElement.getAttribute("data-mantine-color-scheme"),
    };
  });
}

async function check(testName, page, run) {
  const observed = observe(page);
  try {
    const proof = await run();
    assert.deepEqual(observed.pageErrors, []);
    result.checks[testName] = { status: "passed", ...proof };
  } catch (error) {
    result.checks[testName] = { status: "failed", error: error.stack };
    await capture(page, testName + "-failure", true).catch(() => {});
    process.exitCode = 1;
  } finally {
    result.checks[testName].observed = observed;
    await output("browser-results.json", result);
    page.removeAllListeners("pageerror");
    page.removeAllListeners("console");
    page.removeAllListeners("response");
    page.removeAllListeners("request");
  }
}

async function open(page, route) {
  const response = await page.goto(origin + route);
  assert.equal(response?.status(), 200);
  assert.equal(new URL(page.url()).pathname, route);
}

const persistedTheme = page => page.evaluate(() => JSON.parse(localStorage.getItem("config"))?.state?.darkmodeEnabled);

async function nativeReady(page) {
  await open(page, "/native-graph");
  const region = page.getByRole("main", { name: "JSON Crack design region" });
  const graph = region.locator('[aria-label="Reusable JSON Crack graph"] .jsoncrack-space');
  await graph.getByText(example.fruits[0].name, { exact: false }).first().waitFor({ timeout: 20000 });
  return { graph, region };
}

async function native(page, name) {
  const { graph, region } = await nativeReady(page);
  const metrics = await measure(graph);
  const treeLabel = region.locator("label").getByText("fruits:", { exact: true });
  await treeLabel.waitFor({ timeout: 10000 });
  const tree = await treeLabel.locator("xpath=ancestor::ul[1]").textContent();
  const authoringMarkers = {
    frameCount: await page.locator("iframe").count(),
    authoringNodes: await page.locator("[data-puck-component],[data-variant][data-revision]").count(),
    saveControls: await page.getByRole("button", { name: "Save", exact: true }).count(),
    authoringNavs: await page.getByRole("navigation", { name: "Saved region" }).count(),
  };
  const requests = await page.evaluate(() => performance.getEntriesByType("resource").map(entry => entry.name));
  await capture(page, name, true);
  await output(name + "-observations.json", { metrics, tree, authoringMarkers, requests });
  assert.deepEqual(metrics.viewport, expectView);
  assert.equal(metrics.sameDocument, true);
  assert.ok(metrics.graphNodes > 0 && metrics.graph.width > 0 && metrics.graph.height > 0);
  assert.equal(metrics.appearance.background, savedGraph.theme === "light" ? "rgb(247, 247, 247)" : "rgb(20, 20, 20)");
  assert.ok(Object.values(authoringMarkers).every(count => count === 0));
  assert.deepEqual(requests.filter(url => {
    const target = new URL(url);
    return target.origin === origin && /\/(@vite|@react-refresh|render\.html|__inspector|__vite|api\/)/i.test(target.pathname);
  }), []);
  return { metrics, tree, authoringMarkers, requests };
}

async function preferenceFlow(page, destination) {
  await open(page, "/editor");
  await page.getByRole("button", { name: "Stay in JSON Crack" }).click({ timeout: 12000 });
  const stockGraph = page.locator(".jsoncrack-space").first();
  await stockGraph.getByText(example.fruits[0].name, { exact: false }).first().waitFor({ timeout: 20000 });
  await page.getByTitle("Light Mode", { exact: true }).click();
  await page.locator('html[data-mantine-color-scheme="light"]').waitFor({ state: "attached" });
  const before = { darkMode: await persistedTheme(page), graph: (await measure(stockGraph)).appearance.background };
  assert.deepEqual(before, { darkMode: false, graph: "rgb(247, 247, 247)" });
  if (destination === "/native-graph") {
    await nativeReady(page);
  } else {
    await open(page, destination);
  }
  const afterVisit = { path: destination, darkMode: await persistedTheme(page), documentTheme: await page.locator("html").getAttribute("data-mantine-color-scheme") };
  await open(page, "/editor");
  await stockGraph.getByText(example.fruits[0].name, { exact: false }).first().waitFor({ timeout: 20000 });
  const metrics = await measure(stockGraph);
  const returnToEditor = { darkMode: await persistedTheme(page), graph: metrics.appearance.background, documentTheme: metrics.rootTheme };
  await capture(page, destination === "/docs" ? "preference-control-editor-1280" : "preference-repeat-editor-1280");
  return { before, afterVisit, returnToEditor };
}

try {
  const options = { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: "UTC" };
  const profile = await browser.newContext(options);
  const adopted = await profile.newPage();
  await check("adopted", adopted, () => native(adopted, "adopted-native-1280"));
  const ordinary = await profile.newPage();
  await check("ordinary", ordinary, async () => {
    await open(ordinary, "/editor");
    await ordinary.getByRole("button", { name: "Stay in JSON Crack" }).click({ timeout: 12000 });
    const graph = ordinary.locator(".jsoncrack-space").first();
    await graph.getByText(example.fruits[0].name, { exact: false }).first().waitFor({ timeout: 20000 });
    await ordinary.getByRole("button", { name: "search", exact: true }).click();
    await ordinary.getByPlaceholder("Search nodes").waitFor({ timeout: 8000 });
    const initial = await measure(graph);
    assert.deepEqual(initial.viewport, expectView);
    assert.equal(initial.appearance.background, "rgb(20, 20, 20)");
    assert.equal(await ordinary.getByRole("main", { name: "JSON Crack design region" }).count(), 0);
    await capture(ordinary, "ordinary-editor-1280");
    await ordinary.getByTitle("File", { exact: true }).click();
    await ordinary.getByRole("menuitem", { name: "Import", exact: true }).click();
    const importDialog = ordinary.getByRole("dialog", { name: "Import File" });
    await importDialog.locator('input[type="file"]').setInputFiles({
      name: "ordinary-editor-check.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ verification: ordinaryMarker })),
    });
    await importDialog.getByRole("button", { name: "Import", exact: true }).click();
    await graph.getByText(ordinaryMarker, { exact: false }).first().waitFor({ timeout: 12000 });
    await ordinary.reload();
    await graph.getByText(ordinaryMarker, { exact: false }).first().waitFor({ timeout: 12000 });
    assert.equal(await graph.getByText(example.fruits[0].name, { exact: false }).count(), 0);
    await capture(ordinary, "ordinary-editor-session-reloaded-1280");
    const imported = await measure(graph);
    await ordinary.getByTitle("Light Mode", { exact: true }).click();
    await ordinary.locator('html[data-mantine-color-scheme="light"]').waitFor({ state: "attached" });
    const darkModeAfterToggle = await persistedTheme(ordinary);
    assert.equal(darkModeAfterToggle, false);
    return { initial, imported, retainedThroughReload: true, darkModeAfterToggle };
  });
  await check("adopted_after_ordinary_import", ordinary, async () => {
    const { graph } = await nativeReady(ordinary);
    assert.equal(await graph.getByText(ordinaryMarker, { exact: false }).count(), 0);
    await capture(ordinary, "adopted-after-ordinary-session-1280", true);
    return { ordinaryImportAbsent: true, ordinaryPersistedDarkModeAfterAdoptedVisit: await persistedTheme(ordinary) };
  });
  await check("ordinary_return", ordinary, async () => {
    await open(ordinary, "/editor");
    const graph = ordinary.locator(".jsoncrack-space").first();
    await graph.getByText(ordinaryMarker, { exact: false }).first().waitFor({ timeout: 12000 });
    return { metrics: await measure(graph), persistedDarkMode: await persistedTheme(ordinary) };
  });
  const control = await (await browser.newContext(options)).newPage();
  await check("preference_control_docs", control, () => preferenceFlow(control, "/docs"));
  const repeat = await (await browser.newContext(options)).newPage();
  await check("preference_repeat_adopted", repeat, () => preferenceFlow(repeat, "/native-graph"));
} finally {
  await browser.close();
}
