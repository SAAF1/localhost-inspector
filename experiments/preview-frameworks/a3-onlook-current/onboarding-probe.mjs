import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const endpoint = `http://127.0.0.1:${process.argv[2]}`;

function record(event, facts = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...facts }));
}

async function waitFor(description, observe, horizon = 10_000) {
  const deadline = performance.now() + horizon;
  while (performance.now() < deadline) {
    const result = await observe();
    if (result) return result;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

async function endpointJson(path) {
  try {
    const response = await fetch(`${endpoint}${path}`, { signal: AbortSignal.timeout(750) });
    return await response.json();
  } catch {
    return undefined;
  }
}

async function connect(url) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let nextId = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('CDP connection timed out'));
    }, 1000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP connection failed')); }, { once: true });
  });
  socket.addEventListener('message', ({ data }) => {
    const frame = JSON.parse(data);
    const request = pending.get(frame.id);
    if (!request) return;
    pending.delete(frame.id);
    clearTimeout(request.timer);
    if (frame.error) request.reject(new Error(frame.error.message));
    else request.resolve(frame.result);
  });

  return {
    close: () => socket.close(),
    send(method, params = {}) {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`No response to ${method}`));
        }, 1500);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

const renderer = await waitFor('ordinary Onlook tab renderer', async () => {
  const targets = await endpointJson('/json/list');
  return targets?.find(target => target.type === 'page' && /\/renderer\/index\.html(?:[#?]|$)/.test(target.url));
});
const tab = await connect(renderer.webSocketDebuggerUrl);
const id = name => `[data-testid=${JSON.stringify(name)}]`;

async function evaluate(expression) {
  const result = await tab.send('Runtime.evaluate', { expression, returnByValue: true });
  if (result.exceptionDetails) throw new Error('DOM observer could not read the native renderer');
  return result.result.value;
}

async function snapshot() {
  return evaluate(`(() => {
    const select = name => document.querySelector('[data-testid="' + name + '"]');
    const visible = element => !!element && element.getClientRects().length > 0 && getComputedStyle(element).visibility === 'visible';
    const more = select('onboarding-continue');
    const dialog = [...document.querySelectorAll('[data-testid^="onboarding-dialog-"]')].find(visible);
    const label = element => String(element?.innerText || element?.getAttribute('aria-label') || '').trim();
    return {
      bridge: typeof window.studio === 'object',
      agentScreen: visible(select('onboarding-agents')),
      importVisible: visible(select('onboarding-import')),
      skipVisible: visible(select('onboarding-skip')),
      continue: visible(more) ? { label: label(more), disabled: more.matches(':disabled,[aria-disabled="true"]') } : null,
      providers: ['claude', 'codex', 'coming-soon-opencode', 'coming-soon-other'].map(name => {
        const tile = select('onboarding-tile-' + name);
        return { name, visible: visible(tile), state: tile?.dataset.state || tile?.dataset.tile, text: label(tile) };
      }),
      dialog: dialog ? {
        provider: dialog.dataset.provider,
        state: dialog.dataset.state,
        text: label(dialog).slice(0, 1200),
        actions: [...dialog.querySelectorAll('button')].filter(visible).map(button => ({
          id: button.dataset.testid, label: label(button), disabled: button.matches(':disabled,[aria-disabled="true"]'),
        })),
      } : null,
    };
  })()`);
}

async function press(selector, { allowDisabled = false } = {}) {
  const target = await waitFor(`visible control ${selector}`, () => evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(selector)});
    const actionable = root?.matches('button,[role="button"]') ? root : root?.querySelector('button,[role="button"]') ?? root;
    if (!actionable) return null;
    const box = actionable.getBoundingClientRect();
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    if (!box.width || !box.height || !actionable.contains(document.elementFromPoint(x, y))) return null;
    return { x, y, label: (actionable.getAttribute('aria-label') || actionable.innerText || '').trim(),
      disabled: actionable.matches(':disabled,[aria-disabled="true"]') };
  })()`));
  assert(allowDisabled || !target.disabled, `Expected enabled control ${selector}`);
  record('mouse-input', { selector, ...target });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
  await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 });
  await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1 });
}

async function waitForDialog(provider, state) {
  return waitFor(`${provider} ${state} dialog`, async () => {
    const facts = await snapshot();
    return facts.dialog?.provider === provider && facts.dialog.state === state ? facts : undefined;
  });
}

async function dismissDialog() {
  record('key-input', { key: 'Escape' });
  const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
  await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', ...escape });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...escape });
  return waitFor('provider dialog to close', async () => (await snapshot()).dialog === null);
}

function assertGate(facts) {
  assert(facts.bridge && facts.agentScreen && facts.continue?.disabled);
  assert(!facts.importVisible && !facts.skipVisible);
}

try {
  const start = await waitFor('first-run agent screen', async () => {
    const facts = await snapshot();
    return facts.agentScreen && facts.continue ? facts : undefined;
  });
  record('first-run', start);
  assertGate(start);
  await press(id('onboarding-tile-codex'));
  const setup = await waitForDialog('codex', 'not-set-up');
  record('codex-native-setup-offer', setup);
  await press(id('setup-action-set-up'));
  const first = await waitForDialog('codex', 'setup-failed');
  record('codex-first-native-failure', first);
  assert.match(first.dialog.text, /not published for linux\/x64/i);
  assertGate(first);

  await press(id('setup-action-try-again'));
  // The main-process receipt checks that this dispatch really ran setup again instead of rereading the first failure.
  await delay(400);
  const retry = await waitForDialog('codex', 'setup-failed');
  record('codex-retry-native-failure', retry);
  assert.match(retry.dialog.text, /not published for linux\/x64/i);
  assertGate(retry);
  await dismissDialog();

  await press(id('onboarding-tile-claude'));
  const claude = await waitForDialog('claude', 'not-signed-in');
  record('claude-native-sign-in-required', claude);
  assertGate(claude);
  await dismissDialog();

  await press(id('onboarding-continue'), { allowDisabled: true });
  await delay(400);
  const stop = await snapshot();
  record('ordinary-import-blocked', stop);
  assertGate(stop);
} finally {
  tab.close();
}

const browserFacts = await endpointJson('/json/version');
if (browserFacts?.webSocketDebuggerUrl) {
  const browser = await connect(browserFacts.webSocketDebuggerUrl);
  try {
    await browser.send('Browser.close');
    record('browser-close-request', { acknowledged: true });
  } catch (error) {
    record('browser-close-request', { acknowledged: false, detail: error.message });
  } finally {
    browser.close();
  }
}
