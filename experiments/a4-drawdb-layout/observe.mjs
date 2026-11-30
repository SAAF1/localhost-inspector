import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const [mode, origin, output] = process.argv.slice(2);
const { chromium } = await import(process.env.A4_PLAYWRIGHT ?? "playwright");
const captures = [];
const errors = [];
const browser = await chromium.launch({ executablePath: process.env.A4_CHROME, headless: true });
const config = { viewport: { width: 1600, height: 1024 }, locale: "en-US" };
const editorContext = await browser.newContext(config);
const editor = await editorContext.newPage();
editor.setDefaultTimeout(8000);
editor.on("pageerror", error => errors.push(error.message));

function projectBounds() {
  const main = document.querySelector('main[aria-label="DrawDB diagram inspection"]');
  const thumbnail = main.querySelector('section[aria-label$=" thumbnail"]');
  const tables = Array.from(main.querySelectorAll('svg[aria-label$=" canvas table"]'));
  const firstChild = thumbnail.parentElement;
  const slot = getComputedStyle(firstChild).display === "flex" ? firstChild : firstChild.parentElement;
  const box = element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return [x, y, width, height];
  };
  const nodes = (element, selector) => Array.from(element.querySelectorAll(selector), node => ({
    tag: node.tagName,
    box: box(node),
  }));
  return {
    viewport: { width: window.innerWidth, height: window.innerHeight, contentWidth: document.documentElement.clientWidth },
    theme: document.body.getAttribute("theme-mode"),
    region: box(main),
    slot: { box: box(slot), display: getComputedStyle(slot).display, wrapping: getComputedStyle(slot).flexWrap },
    thumbnail: {
      box: box(thumbnail),
      heading: box(thumbnail.querySelector("h2")),
      drawing: box(thumbnail.querySelector("svg")),
      parts: nodes(thumbnail, "svg rect, svg foreignObject, svg foreignObject *"),
      parent: thumbnail.parentElement.tagName,
      direct: thumbnail.parentElement === slot,
      dragTarget: thumbnail.getAttribute("data-puck-dnd"),
      wrapperTarget: thumbnail.parentElement.getAttribute("data-puck-dnd"),
    },
    tables: tables.map(table => ({
      label: table.getAttribute("aria-label"),
      box: box(table),
      parts: nodes(table, "foreignObject, foreignObject *"),
      fields: Array.from(table.querySelectorAll("foreignObject span[title]"), field => ({
        name: field.title,
        box: box(field),
        row: box(field.parentElement.parentElement),
        dataType: field.parentElement.parentElement.lastElementChild.textContent,
      })),
    })),
  };
}

const frame = () => editor.frames().find(item => item.url() === "about:srcdoc");
const preview = editor.frameLocator("#preview-frame");
const thumbnail = preview.locator('section[aria-label$=" thumbnail"]');
const table = title => preview.locator(`svg[aria-label="${title} canvas table"]`);
const status = text => editor.getByRole("status").filter({ hasText: text }).waitFor();
const variantPicker = editor.getByLabel("Variant");

async function setAppViewport(width, label) {
  const button = editor.getByTitle(`Switch to ${label} viewport`);
  if (await button.isEnabled()) await button.click();
  await frame().waitForFunction(expected => innerWidth === expected, width, { timeout: 8000 });
}

async function sample(variant, width, label, stage) {
  await setAppViewport(width, label);
  const previewBounds = await frame().evaluate(projectBounds);
  assert.equal(previewBounds.tables.length, 2);
  const renderContext = await browser.newContext({ ...config, viewport: {
    width: previewBounds.viewport.width, height: previewBounds.viewport.height,
  } });
  try {
    const render = await renderContext.newPage();
    render.setDefaultTimeout(8000);
    render.on("pageerror", error => errors.push(error.message));
    await render.goto(`${origin}/render.html?variant=${encodeURIComponent(variant)}`);
    await render.locator('main[aria-label="DrawDB diagram inspection"]').waitFor();
    await render.locator("link[href*='drawdb-']").evaluate(link => {
      if (link.sheet) return;
      return new Promise((resolve, reject) => {
        link.addEventListener("load", resolve, { once: true });
        link.addEventListener("error", reject, { once: true });
      });
    });
    const renderedBounds = await render.evaluate(projectBounds);
    assert.deepEqual(renderedBounds.viewport, previewBounds.viewport);
    assert.equal(renderedBounds.theme, "light");
    assert.equal(previewBounds.theme, "light");
    captures.push({ variant: stage, width, editor: previewBounds, render: renderedBounds });
    if (width === 1280) {
      await editor.screenshot({ path: resolve(output, `${stage}-editor.png`) });
      await render.screenshot({ path: resolve(output, `${stage}-render.png`) });
    }
  } finally {
    await renderContext.close();
  }
}

try {
  await editor.goto(origin);
  await table("products").waitFor();
  await thumbnail.locator("h2").click();
  const zoom = editor.getByRole("spinbutton", { name: "Thumbnail zoom", exact: true });
  await zoom.waitFor();
  const beforeZoom = await zoom.inputValue();
  assert.equal(Number(beforeZoom), 0.3);
  for (const [width, label] of [[1280, "Large"], [768, "Medium"], [360, "Small"]]) {
    await sample("original", width, label, "original");
  }

  await setAppViewport(1280, "Large");
  await editor.getByRole("button", { name: "Duplicate as alternative" }).click();
  await status(/^Saved revision 1$/);
  const variant = await variantPicker.inputValue();
  assert.notEqual(variant, "original");
  await thumbnail.locator("h2").click();
  await zoom.fill("0.4");
  assert.equal(Number(await zoom.inputValue()), 0.4);
  await table("products").locator('span[title="price"]').click();
  const title = editor.getByRole("textbox", { name: "Table name override" });
  await title.fill("Public layout witness");
  await table("Public layout witness").waitFor();
  await editor.getByText("Yes", { exact: true }).filter({ visible: true }).click();
  await editor.locator("header").getByText("Save", { exact: true }).filter({ visible: true }).click();
  await status(/^Saved revision 2$/);
  for (const [width, label] of [[1280, "Large"], [768, "Medium"], [360, "Small"]]) {
    await sample(variant, width, label, "alternative");
  }
  await variantPicker.selectOption("original");
  await table("products").waitFor();
  await thumbnail.locator("h2").click();
  assert.equal(Number(await zoom.inputValue()), 0.3);
  const document = await editor.request.get(origin + "/api/document").then(res => res.json());
  assert.equal(document.variants[0].revision, 0);
  assert.deepEqual(document.variants[0].data, document.baseline);
  assert.equal(document.variants[1].revision, 2);
  assert.equal(document.variants[1].data.content[0].props.content[0].props.zoom, 0.4);
  assert.equal(document.variants[1].data.content[0].props.content[1].props.collapsed, true);
  assert.deepEqual(errors, []);
  console.log(mode, "activated thumbnail and table, updated zoom/title/collapse, saved and reopened", captures.length, "samples");
} catch (error) {
  await editor.screenshot({ path: resolve(output, "error.png") }).catch(() => {});
  console.error("Diagnostic context", { mode, errors, captures: captures.length });
  throw error;
} finally {
  await writeFile(resolve(output, "bounds.json"), JSON.stringify({ mode, browser: browser.version(), errors, captures }, null, 2));
  await editorContext.close();
  await browser.close();
}
