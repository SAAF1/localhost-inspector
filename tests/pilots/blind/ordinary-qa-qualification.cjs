const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { chromium } = require('playwright');

const evidence = path.resolve(process.env.SUBJECT_QA_EVIDENCE);
const source = path.resolve(process.env.SUBJECT_QA_SOURCE);
const chrome = chromium.executablePath();
const profile = path.join(process.env.RUNNER_TEMP, 'ordinary-u2-profile');
const port = 4176;
const url = 'http://127.0.0.1:' + port + '/editor';
const log = fs.openSync(path.join(evidence, 'static-server.log'), 'a');
const command = ['python3', path.join(__dirname, 'ordinary-qa-static.py')];
const cwd = path.join(source, 'apps/www/out');

function record(event, data = {}) {
  fs.appendFileSync(path.join(evidence, 'ordinary-u2-events.jsonl'),
    JSON.stringify({ event, time: new Date().toISOString(), monotonicMs: performance.now(), ...data }) + '\n');
}
const listener = () => spawnSync('lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN'], { encoding:'utf8' }).stdout;
const ownBrowser = () => spawnSync('ps', ['-eo', 'pid,pgid,stat,comm,args'], { encoding:'utf8' }).stdout.split('\n')
  .filter(line => line.includes(chrome) && line.includes('--user-data-dir') && !line.includes('ps -eo'));
const wait = ms => new Promise(r => setTimeout(r, ms));

async function run() {
  const server = spawn(command[0], command.slice(1), { cwd, stdio: ['ignore', log, log] });
  record('server_started', { command, pid: server.pid, cwd: fs.readlinkSync('/proc/' + server.pid + '/cwd'), port,
    stop: 'kill -TERM ' + server.pid });
  let context;
  try {
    const started = performance.now();
    while (!(await fetch(url).catch(() => null))?.ok) {
      if (server.exitCode !== null || performance.now() - started > 10000) throw Error('Static app did not start');
      await wait(200);
    }
    record('server_ready', { url, startupMs: performance.now() - started, listener: listener() });
    const options = { executablePath: chrome, headless: true, locale: 'en-US', timezoneId: 'UTC',
      viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, colorScheme: 'light', reducedMotion: 'reduce' };
    context = await chromium.launchPersistentContext(profile, options);
    context.setDefaultTimeout(12000);
    record('browser_started', { profile, options, processes: ownBrowser(), stop: 'Playwright context.close()' });
    const page = context.pages()[0];
    page.on('pageerror', e => record('page_error', { message: e.message }));
    page.on('requestfailed', r => record('request_failed', { url: r.url(), failure: r.failure() }));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const stay = page.getByRole('button', { name: 'Stay in JSON Crack', exact: true });
    await stay.waitFor({ state: 'visible', timeout: 3500 }).catch(() => {});
    if (await stay.isVisible()) await stay.click();
    const graph = page.locator('[aria-label="JSON data visualization"]');
    await graph.locator('foreignObject').filter({ hasText: 'Apple' }).first().waitFor();
    const before = await graph.locator('foreignObject').allTextContents();
    assert.ok(before.some(text => text.includes('Banana')));
    const observation = await page.getByRole('button', { name: 'File', exact: true }).evaluate(el => ({
      url: document.URL, innerWidth, innerHeight, dpr: devicePixelRatio, scale: visualViewport.scale,
      fonts: document.fonts.status, radius: getComputedStyle(el).borderRadius,
    }));
    assert.equal(observation.radius, '3px');
    assert.notEqual(observation.radius, '173px');
    record('repeatable_default_data', { before, observation, wrongRejected: true, example: 'repository default' });

    const data = { fixture: 'ordinary-reset', inventory: [{ SKU: 'PLUM-18421', count: 1 }, { SKU: 'PEAR-32761', count: 3 }] };
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Import', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import File' });
    await dialog.locator('input[type=file]').setInputFiles({
      name: 'ordinary-config.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
    });
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await graph.locator('foreignObject').filter({ hasText: 'PEAR-32761' }).first().waitFor();
    const session = await page.evaluate(() => JSON.parse(sessionStorage.getItem('content')));
    assert.deepEqual(session, data);
    record('import_and_data_readback', { visible: await graph.locator('foreignObject').allTextContents(), session });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await graph.locator('foreignObject').filter({ hasText: 'PEAR-32761' }).first().waitFor();
    record('ordinary_reload', { visible: await graph.locator('foreignObject').allTextContents() });
    const fresh = await context.newPage();
    await fresh.goto(url, { waitUntil: 'domcontentloaded' });
    const freshStay = fresh.getByRole('button', { name: 'Stay in JSON Crack', exact: true });
    await freshStay.waitFor({ state: 'visible', timeout: 3500 }).catch(() => {});
    if (await freshStay.isVisible()) await freshStay.click();
    await fresh.locator('[aria-label="JSON data visualization"] foreignObject').filter({ hasText: 'Apple' }).first().waitFor();
    assert.equal(await fresh.locator('[aria-label="JSON data visualization"] foreignObject').filter({ hasText: 'PEAR-32761' }).count(), 0);
    record('ordinary_fresh_data_reset', { visible: await fresh.locator('[aria-label="JSON data visualization"] foreignObject').allTextContents() });
    await page.screenshot({ path: path.join(evidence, 'ordinary-u2.png') });
  } finally {
    await context?.close();
    record('browser_closed', { remaining: ownBrowser() });
    if (server.exitCode === null) server.kill('SIGTERM');
    if (server.exitCode === null) await new Promise(r => server.once('exit', r));
    record('server_stopped', { pid: server.pid, code: server.exitCode, signal: server.signalCode, listener: listener() });
  }
}

run().catch(error => { record('ordinary_error', { message: error.stack }); console.error(error); process.exitCode = 1; });
