const { chromium } = require('playwright');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const qa = path.resolve(process.env.SUBJECT_QA_EVIDENCE);
const source = path.resolve(process.env.SUBJECT_QA_SOURCE);
const chrome = chromium.executablePath();
const port = 4175;
const base = 'http://127.0.0.1:' + port;
const profile = path.join(process.env.RUNNER_TEMP, 'ordinary-u1-profile');
const log = fs.openSync(path.join(qa, 'u1-server.log'), 'a');
const eventPath = path.join(qa, 'ordinary-u1-events.jsonl');

function record(event, data = {}) {
  fs.appendFileSync(eventPath, JSON.stringify({
    event, wall: new Date().toISOString(), monotonicMs: performance.now(),
    pidNamespace: process.platform === 'linux' ? fs.readlinkSync('/proc/self/ns/pid') : null, ...data
  }) + '\n');
}
const wait = ms => new Promise(r => setTimeout(r, ms));

function dataReceipt(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('drawDB');
      request.onsuccess = () => resolve(request.result);
      request.onerror = reject;
    });
    try {
      const read = table => new Promise((resolve, reject) => {
        const records = db.transaction(table).objectStore(table).getAll();
        records.onsuccess = () => resolve(records.result);
        records.onerror = reject;
      });
      return {
        database: db.name, version: db.version,
        templates: (await read('templates')).map(t => ({
          name: t.title, templateId: t.templateId, tables: (t.tables || []).map(r => r.name)
        })),
        diagrams: (await read('diagrams')).map(d => ({
          title: d.name, id: d.diagramId,
          tables: (d.tables || []).map(t => ({ name: t.name, id: t.id, fields: t.fields.map(f => ({ id: f.id, name: f.name })) }))
        }))
      };
    } finally { db.close(); }
  });
}

async function run() {
  const command = [process.execPath, 'node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'];
  const app = spawn(command.shift(), command, { cwd: source, stdio: ['ignore', log, log] });
  record('app_started', { pid: app.pid, cwd: fs.readlinkSync('/proc/' + app.pid + '/cwd'), command: [process.execPath, ...command], port, stop: 'kill -TERM ' + app.pid });
  let context;
  try {
    const startup = performance.now();
    for (;;) {
      const response = await fetch(base + '/templates').catch(() => null);
      if (response?.ok) {
        record('ordinary_http', { status: response.status, startupMs: performance.now() - startup,
          listener: spawnSync('lsof',['-nP', '-iTCP:' + port, '-sTCP:LISTEN'], { encoding:'utf8' }).stdout });
        break;
      }
      if (app.exitCode !== null || performance.now() - startup > 12000) throw new Error('app startup failed');
      await wait(200);
    }
    const options = { executablePath: chrome, headless: true, locale: 'en-US', timezoneId: 'UTC',
      viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce',
      args: ['--no-sandbox', '--disable-dev-shm-usage'] };
    context = await chromium.launchPersistentContext(profile, options);
    context.setDefaultTimeout(6000);
    record('chrome_started', { profile, options, ps: spawnSync('ps', ['-eo','pid,pgid,stat,comm,args'], { encoding:'utf8' }).stdout.split('\n').filter(line => line.includes(chrome) && line.includes('--user-data-dir') && !line.includes('ps -eo')) });
    const page = context.pages()[0];
    page.on('pageerror', e => record('page_error', { message: e.message }));
    page.on('requestfailed', r => record('request_failed', { url: r.url(), failure: r.failure() }));
    await page.goto(base + '/templates', { waitUntil: 'domcontentloaded' });
    const title = page.getByText('Bank schema', { exact: true });
    await title.waitFor();
    const templates = await dataReceipt(page);
    assert.equal(templates.templates.length, 6);
    const ordinary = await title.evaluate(el => {
      const card = el.parentElement.parentElement.parentElement;
      const style = getComputedStyle(card);
      return { innerWidth, innerHeight, dpr: devicePixelRatio, viewportScale: visualViewport.scale,
        fontStatus: document.fonts.status, radius: style.borderTopLeftRadius,
        documentUrl: document.URL, title: document.title, html: card.outerHTML.slice(0, 150) };
    });
    assert.ok(Number.parseFloat(ordinary.radius) > 0);
    const acceptsRadius = expected => ordinary.radius === expected;
    assert.ok(acceptsRadius(ordinary.radius));
    assert.ok(!acceptsRadius('173px'));
    record('template_render_and_observer', { ordinary, templates, correctAccepted: true, wrongRejected: true });

    const fork = title.locator('..').getByRole('button');
    const [editor] = await Promise.all([context.waitForEvent('page'), fork.click()]);
    editor.on('pageerror', e => record('page_error', { message: e.message }));
    await editor.waitForLoadState('domcontentloaded');
    const before = await editor.locator('#canvas foreignObject').count().catch(() => 0);
    await editor.locator('#canvas foreignObject').first().waitFor();
    const firstRead = await editor.locator('#canvas foreignObject').allTextContents();
    record('ordinary_template_open', { url: editor.url(), beforeRenderCount: before, objects: firstRead });
    const add = editor.getByRole('button', { name: /^add table$/i }).first();
    try {
      await add.click();
    } catch {
      await editor.getByText('Add table', { exact: true }).first().click();
    }
    await editor.waitForFunction(length => document.querySelectorAll('#canvas foreignObject').length > length, firstRead.length);
    const updated = await editor.locator('#canvas foreignObject').allTextContents();
    record('ordinary_create_table', { url: editor.url(), priorObjectCount: firstRead.length, currentObjectCount: updated.length, addedVisibleText: updated.filter(x => !firstRead.includes(x)) });
    const save = editor.locator('button[title="Save"], button[aria-label="Save"]').first();
    if (await save.count() && await save.isVisible()) await save.click();
    else await editor.keyboard.press('Control+s');
    const saveHorizon = performance.now() + 7000;
    let saved;
    do {
      saved = await dataReceipt(editor);
      if (saved.diagrams.some(d => d.tables.length > firstRead.length)) break;
      await wait(200);
    } while (performance.now() < saveHorizon);
    record('ordinary_save_readback', { url: editor.url(), saved });
    assert.ok(saved.diagrams.some(d => d.tables.length > firstRead.length));
    const diagram = saved.diagrams.find(d => d.tables.length > firstRead.length);
    await editor.goto(base + '/editor/diagrams/' + diagram.id, { waitUntil: 'domcontentloaded' });
    await editor.locator('#canvas foreignObject').first().waitFor();
    const reopened = await editor.locator('#canvas foreignObject').allTextContents();
    assert.equal(reopened.length, updated.length);
    record('ordinary_reopen', { url: editor.url(), objects: reopened, state: await dataReceipt(editor) });
    await editor.screenshot({ path: path.join(qa, 'ordinary-u1.png'), timeout: 6000 });
  } finally {
    await context?.close();
    record('chrome_closed', { profile, remaining: spawnSync('ps', ['-eo','pid,pgid,stat,comm,args'], { encoding:'utf8' }).stdout.split('\n').filter(line => line.includes(chrome) && line.includes('--user-data-dir') && !line.includes('ps -eo')) });
    if (app.exitCode === null) app.kill('SIGTERM');
    if (app.exitCode === null) await new Promise(r => app.once('exit', r));
    record('app_stopped', { port, pid: app.pid, code: app.exitCode, signal: app.signalCode,
      listener: spawnSync('lsof',['-nP','-iTCP:' + port,'-sTCP:LISTEN'], { encoding:'utf8' }).stdout });
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exitCode = 125);
}

run().catch(error => {
  record('ordinary_error', { message: error.stack });
  console.error(error);
  process.exitCode = 1;
});
