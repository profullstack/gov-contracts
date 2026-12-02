/**
 * A c0mpute browser (DIP 0041): a real TronBrowser on a c0mpute node, rented by
 * the minute and driven over the Chrome DevTools Protocol.
 *
 *   rent:    POST c0mpute.com/api/v1/rentals {kind: "browser", minutes}
 *   connect: WebSocket to a gateway's /browse/v1/ws, hello {v, w, id, token},
 *            the gateway answers "ok control", then CDP JSON both ways
 *   watch:   rental.browser.view_link (c0mpute.com/browse, watch only)
 *   take over: rental.browser.link (a person drives the same tab)
 *
 * Same protocol as c0mpute's own MCP browser tools (apps/web/src/lib/rentals/cdp.ts),
 * but one long session: the agent keeps the tab across many steps.
 */

const SITE = () => (process.env.C0MPUTE_SITE || 'https://c0mpute.com').replace(/\/$/, '');
const GATEWAY = () => process.env.C0MPUTE_BROWSE_GATEWAY || 'https://gateway.c0mpute.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function browserConfigured(env = process.env) {
  return !!env.C0MPUTE_ACCOUNT_KEY;
}

async function api(path, { method = 'GET', body } = {}) {
  const key = process.env.C0MPUTE_ACCOUNT_KEY;
  if (!key) throw new Error('C0MPUTE_ACCOUNT_KEY is not set (a full c0mpute account key, `c0mpute login`; OAuth app keys cannot rent).');
  const r = await fetch(`${SITE()}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(`c0mpute ${method} ${path}: ${r.status} ${j?.error?.message || j?.error?.code || ''}`.trim());
    e.status = r.status;
    e.top_up_url = j?.error?.top_up_url;
    throw e;
  }
  return j;
}

/** Rent a browser and wait until its host reports it running (usually under 2 minutes). */
export async function rentBrowser({ minutes = 120, waitMs = 240_000 } = {}) {
  const { rental } = await api('/api/v1/rentals', { method: 'POST', body: { kind: 'browser', minutes } });
  const end = Date.now() + waitMs;
  let r = rental;
  while (Date.now() < end) {
    if (r.status === 'running' && r.browser?.token) return r;
    if (['failed', 'stopped', 'expired', 'ended'].includes(r.status)) throw new Error(`c0mpute browser ${r.id} ${r.status}${r.error ? `: ${r.error}` : ''}`);
    await sleep(4000);
    r = (await api(`/api/v1/rentals/${encodeURIComponent(rental.id)}`)).rental ?? r;
  }
  await stopBrowser(rental.id).catch(() => {});
  throw new Error(`c0mpute browser ${rental.id} did not start in ${Math.round(waitMs / 1000)} s`);
}

/** Stop now (retried: the API can 503 for a moment; the rental's minute cap ends it regardless). */
export async function stopBrowser(id, tries = 4) {
  if (!id) return null;
  for (let n = 1; ; n++) {
    try {
      return (await api(`/api/v1/rentals/${encodeURIComponent(id)}/stop`, { method: 'POST' })).rental;
    } catch (e) {
      if (n >= tries || (e.status && e.status < 500 && e.status !== 429)) throw e;
      await sleep(3000 * n);
    }
  }
}

export function bridgeUrl(gateway) {
  const u = new URL(gateway);
  u.protocol = u.protocol === 'http:' ? 'ws:' : 'wss:';
  u.pathname = '/browse/v1/ws';
  u.search = '';
  u.hash = '';
  return u.toString();
}

/**
 * Open a CDP session on the rental's browser and attach to one page tab.
 * Returns { send, waitFor, close } where send() goes to the page session.
 */
export async function connect(rental, { Ws = globalThis.WebSocket, gateway = GATEWAY(), timeoutMs = 30_000 } = {}) {
  const ref = { host: rental.browser.host, id: rental.id, token: rental.browser.token };
  const ws = new Ws(bridgeUrl(gateway));
  let next = 1;
  const pending = new Map();
  const listeners = new Set();
  let hello;
  const opened = new Promise((res, rej) => { hello = { res, rej }; });
  let dead = null;
  const failAll = (e) => {
    dead = e;
    hello?.rej(e);
    for (const p of pending.values()) p.fail(e);
    pending.clear();
  };
  ws.onopen = () => ws.send(JSON.stringify({ v: 1, w: ref.host, id: ref.id, token: ref.token }));
  ws.onclose = (ev) => failAll(new Error(ev?.reason || 'the gateway closed the browser session'));
  ws.onerror = () => failAll(new Error('could not reach the c0mpute gateway'));
  ws.onmessage = (ev) => {
    const data = typeof ev.data === 'string' ? ev.data : '';
    if (hello) {
      const h = hello;
      hello = null;
      if (data.startsWith('ok control')) h.res();
      else failAll(new Error(`gateway refused the session: ${data.slice(0, 80)}`));
      return;
    }
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (typeof m.id === 'number') {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p?.fail(new Error(m.error.message || 'CDP error'));
      else p?.ok(m.result || {});
      return;
    }
    if (m.method) for (const l of listeners) l(m);
  };
  const raw = (method, params = {}, sessionId) => {
    if (dead) return Promise.reject(dead);
    return new Promise((ok, fail) => {
      const id = next++;
      const t = setTimeout(() => { pending.delete(id); fail(new Error(`${method} timed out`)); }, timeoutMs);
      pending.set(id, { ok: (v) => (clearTimeout(t), ok(v)), fail: (e) => (clearTimeout(t), fail(e)) });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  };
  await Promise.race([opened, sleep(timeoutMs).then(() => { throw new Error('the c0mpute gateway did not answer'); })]);

  const { targetInfos = [] } = await raw('Target.getTargets');
  const pages = targetInfos.filter((t) => t.type === 'page');
  // A fresh browser's first about:blank tab can be wedged; open our own and close the blank ones.
  let targetId = pages.find((t) => t.url !== 'about:blank')?.targetId;
  if (!targetId) {
    targetId = String((await raw('Target.createTarget', { url: 'about:blank' })).targetId);
    for (const p of pages) raw('Target.closeTarget', { targetId: p.targetId }).catch(() => {});
  }
  await raw('Target.activateTarget', { targetId }).catch(() => {});
  const { sessionId } = await raw('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => raw(method, params || {}, sessionId);
  const waitFor = (event, ms) => new Promise((res) => {
    const l = (m) => { if (m.method === event && m.sessionId === sessionId) { listeners.delete(l); clearTimeout(t); res(true); } };
    const t = setTimeout(() => { listeners.delete(l); res(false); }, ms);
    listeners.add(l);
  });
  await send('Page.enable').catch(() => {});
  await send('Runtime.enable').catch(() => {});
  // Native file pickers and JS dialogs would stall a remote session.
  await send('Page.setInterceptFileChooserDialog', { enabled: true }).catch(() => {});
  listeners.add((m) => {
    if (m.method === 'Page.javascriptDialogOpening' && m.sessionId === sessionId) send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  });
  return {
    send,
    waitFor,
    targetId,
    get alive() { return !dead; },
    close() { try { ws.close(); } catch { /* already closed */ } },
  };
}

/** Navigate and wait for the load event (or give up waiting after `ms`). */
export async function navigate(page, url, ms = 30_000) {
  const loaded = page.waitFor('Page.loadEventFired', ms);
  const r = await page.send('Page.navigate', { url });
  if (r.errorText) throw new Error(`could not open ${url}: ${r.errorText}`);
  await loaded;
  await sleep(800);
}

/** Evaluate an expression in the page and return its value. */
export async function evaluate(page, expression) {
  const r = await page.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(`page script failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text || ''}`.slice(0, 300));
  return r.result?.value;
}

export async function screenshot(page) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
  return data; // base64
}

/** A trusted mouse click at the centre of a box (CSS pixels). */
export async function clickAt(page, x, y) {
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  }
}

export async function insertText(page, text) {
  await page.send('Input.insertText', { text });
}

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
};

export async function pressKey(page, name) {
  const k = KEYS[name];
  if (!k) throw new Error(`unknown key ${name}`);
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', ...k });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...k, text: undefined });
}
