/**
 * The browser agent: observe the page, ask the model for ONE next action, do it
 * with trusted CDP input, repeat. Used by submit.js for vendor registration and
 * bid submission on a c0mpute browser.
 *
 * Secrets (portal passwords, EIN, bank numbers) never reach a model: the model
 * sees `{{name}}` placeholders and they are substituted only when typed into the
 * page; anything that echoes a secret back in the page is redacted before the
 * next observation. AI is c0mpute first, then Anthropic/OpenAI (house rule).
 */
import { z } from 'zod';
import { clickAt, evaluate, insertText, navigate, pressKey, screenshot } from './cbrowser.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const ActionSchema = z.object({
  thought: z.string().default(''),
  action: z.enum(['goto', 'click', 'type', 'select', 'check', 'fill', 'upload', 'key', 'scroll', 'wait', 'human', 'done', 'fail', 'email']),
  memo: z.string().optional(),
  fields: z.array(z.object({ i: z.number().int(), text: z.string().optional(), on: z.boolean().optional() })).max(16).optional(),
  to: z.string().optional(),
  subject: z.string().optional(),
  i: z.number().int().optional(),
  text: z.string().optional(),
  url: z.string().optional(),
  key: z.enum(['Enter', 'Tab', 'Escape', 'Backspace', 'ArrowDown']).optional(),
  file: z.string().optional(),
  on: z.boolean().optional(),
  reason: z.string().optional(),
  confirmation: z.string().optional(),
});

/**
 * Runs in the page. Tags every visible interactive element (in this document and
 * same-origin iframes) with data-gc=<n>, defines window.__gcFind(n), and returns
 * the elements plus visible text.
 */
const OBSERVE = String.raw`(() => {
  const out = []; let n = 0; const texts = [];
  const SEL = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[contenteditable=true],summary,label[for]';
  const walk = (doc, ox, oy, depth) => {
    for (const el of doc.querySelectorAll('[data-gc]')) el.removeAttribute('data-gc');
    for (const el of doc.querySelectorAll(SEL)) {
      const r = el.getBoundingClientRect();
      const st = doc.defaultView.getComputedStyle(el);
      if ((r.width < 2 || r.height < 2) && el.type !== 'file' && el.type !== 'checkbox' && el.type !== 'radio') continue;
      if (st.visibility === 'hidden' || st.display === 'none') { if (el.type !== 'file') continue; }
      if (n >= 220) break;
      const i = n++;
      el.setAttribute('data-gc', String(i));
      const lab = (el.labels && el.labels[0] && el.labels[0].innerText) || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || el.id || '';
      const tag = el.tagName.toLowerCase();
      const e = { i, tag, label: String(lab).trim().slice(0, 80) };
      if (tag === 'input') { e.type = el.type; e.value = el.type === 'password' ? (el.value ? '***' : '') : (el.type === 'file' ? Array.from(el.files || []).map(f => f.name).join(',') : String(el.value || '').slice(0, 60)); if (el.type === 'checkbox' || el.type === 'radio') e.checked = el.checked; if (el.required) e.required = true; }
      else if (tag === 'select') { e.value = el.options[el.selectedIndex] ? el.options[el.selectedIndex].text.slice(0, 50) : ''; e.options = Array.from(el.options).slice(0, 25).map(o => o.text.trim().slice(0, 40)); }
      else if (tag === 'textarea') e.value = String(el.value || '').slice(0, 60);
      else { e.text = (el.innerText || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 80); if (tag === 'a') e.href = (el.getAttribute('href') || '').slice(0, 120); }
      if (el.disabled) e.disabled = true;
      out.push(e);
    }
    texts.push((doc.body ? doc.body.innerText : '').slice(0, depth ? 3000 : 14000));
    for (const f of doc.querySelectorAll('iframe,frame')) {
      try { const r = f.getBoundingClientRect(); if (f.contentDocument) walk(f.contentDocument, ox + r.left, oy + r.top, depth + 1); } catch (e) {}
    }
  };
  walk(document, 0, 0, 0);
  window.__gcFind = (i) => {
    const find = (doc, ox, oy) => {
      const el = doc.querySelector('[data-gc="' + i + '"]');
      if (el) return { el, ox, oy };
      for (const f of doc.querySelectorAll('iframe,frame')) { try { const r = f.getBoundingClientRect(); const x = f.contentDocument && find(f.contentDocument, ox + r.left, oy + r.top); if (x) return x; } catch (e) {} }
      return null;
    };
    return find(document, 0, 0);
  };
  const captcha = !!document.querySelector('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],.g-recaptcha,.h-captcha,.cf-turnstile');
  return { url: location.href, title: document.title, elements: out, text: texts.join('\n---\n').replace(/\n{3,}/g, '\n\n'), captcha, pdf: document.contentType === 'application/pdf' || !!document.querySelector('embed[type="application/pdf"]') };
})()`;

const pdfCache = new Map();

/**
 * Chrome's PDF viewer has no DOM text, so an RFP PDF looks blank to the agent.
 * Read it ourselves: GET the same public URL (https, public address, 8 MB, 45 s)
 * and extract the text. Cached per URL.
 */
export async function pdfPageText(url) {
  if (pdfCache.has(url)) return pdfCache.get(url);
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
  const { lookup } = await import('node:dns/promises');
  const { isPublicAddress } = await import('@profullstack/scraper-daemon');
  const addrs = await lookup(u.hostname, { all: true });
  if (!addrs.length || !addrs.every((a) => isPublicAddress(a.address))) throw new Error('not a public address');
  const res = await fetch(u, { signal: AbortSignal.timeout(45_000), headers: { 'user-agent': 'Mozilla/5.0 (gov-contracts agent; reading an RFP PDF)' } });
  if (!res.ok) throw new Error(`${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 8_000_000) throw new Error('PDF too large');
  const { pdfText } = await import('./http.js');
  const text = await pdfText(buf, 30_000);
  pdfCache.set(url, text);
  return text;
}

/** The same PDF fetched by the browser itself (its cookies, past bot walls), text extracted here. */
export async function pdfInBrowser(page, url) {
  if (pdfCache.has(url)) return pdfCache.get(url);
  const b64 = await evaluate(page, `(async () => { const r = await fetch(${JSON.stringify(url)}, { credentials: 'include' }); if (!r.ok) throw new Error('HTTP ' + r.status); const b = new Uint8Array(await r.arrayBuffer()); if (b.length > 8000000) throw new Error('PDF too large'); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); return btoa(s); })()`);
  const buf = Buffer.from(String(b64 || ''), 'base64');
  if (buf.subarray(0, 4).toString() !== '%PDF') throw new Error('not a PDF');
  const { pdfText } = await import('./http.js');
  const text = await pdfText(buf, 30_000);
  pdfCache.set(url, text);
  return text;
}

export async function observe(page, redact = (s) => s) {
  const o = await evaluate(page, OBSERVE);
  const clean = (v) => (typeof v === 'string' ? redact(v) : v);
  let text = o.text;
  if (o.pdf || /\.pdf($|\?)|showpublisheddocument/i.test(o.url)) {
    const t = await pdfInBrowser(page, o.url).catch(() => pdfPageText(o.url)).catch((e) => `(could not read this PDF: ${e.message})`);
    if (t) text = `[This page is a PDF document. Its text, read for you:]\n${t}`;
  }
  return {
    url: o.url,
    title: clean(o.title),
    captcha: o.captcha,
    text: clean(text),
    elements: o.elements.map((e) => Object.fromEntries(Object.entries(e).map(([k, v]) => [k, Array.isArray(v) ? v.map(clean) : clean(v)]))),
  };
}

const elementJs = (i, body) => `(() => { const f = window.__gcFind && window.__gcFind(${Number(i)}); if (!f) return { missing: true }; const el = f.el; ${body} })()`;

async function centre(page, i) {
  const r = await evaluate(page, elementJs(i, `el.scrollIntoView({ block: 'center', inline: 'center' }); const b = el.getBoundingClientRect(); return { x: f.ox + b.left + b.width / 2, y: f.oy + b.top + b.height / 2 };`));
  if (r?.missing) throw new Error(`element ${i} is gone; observe again`);
  return r;
}

/** Do one action. Returns a short result line for the model's history. */
export async function execute(page, a, { secrets = {}, files = {} } = {}) {
  // A placeholder with no value on file must never be typed as literal "{{...}}" text.
  const fill = (t) => String(t ?? '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => {
    if (Object.hasOwn(secrets, k) && String(secrets[k] ?? '') !== '') return secrets[k];
    throw new Error(`no value on file for {{${k}}}; ask a person for it (action human) instead of typing it`);
  });
  switch (a.action) {
    case 'fill': {
      // Several fields of one form in a single turn: each is typed, selected or ticked by its kind.
      const done = [];
      for (const f of (a.fields || []).slice(0, 16)) {
        try {
          const k = await evaluate(page, elementJs(f.i, `return { kind: el.tagName === 'SELECT' ? 'select' : (el.type === 'checkbox' || el.type === 'radio' || /^(checkbox|radio)$/.test(el.getAttribute('role') || '')) ? 'check' : 'type' };`));
          if (k?.missing) throw new Error(`element ${f.i} is gone; observe again`);
          const kind = k?.kind === 'select' ? 'select' : (k?.kind === 'check' || (f.on != null && f.text == null)) ? 'check' : 'type';
          await execute(page, { action: kind, i: f.i, text: f.text, on: f.on }, { secrets, files });
          done.push(f.i);
        } catch (e) {
          throw new Error(`${done.length ? `filled [${done.join('], [')}] then ` : ''}stopped at [${f.i}]: ${String(e.message).slice(0, 110)}`);
        }
      }
      return `filled [${done.join('], [')}]`;
    }
    case 'goto': {
      const u = new URL(a.url);
      if (!/^https?:$/.test(u.protocol)) throw new Error('only http(s) pages');
      await navigate(page, u.toString());
      return `opened ${u.host}${u.pathname}`;
    }
    case 'click': {
      const { x, y } = await centre(page, a.i);
      const nav = page.waitFor('Page.frameNavigated', 2500);
      await clickAt(page, x, y);
      if (await nav) await page.waitFor('Page.loadEventFired', 20_000);
      await sleep(900);
      return `clicked [${a.i}]`;
    }
    case 'type': {
      // Date, time, number and similar inputs ignore typed text: set their value the way frameworks see it.
      const direct = await evaluate(page, elementJs(a.i, `if (el.tagName === 'INPUT' && /^(date|time|datetime-local|month|week|number|range|color)$/.test(el.type)) { const set = Object.getOwnPropertyDescriptor(el.ownerDocument.defaultView.HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(fill(a.text))}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return { direct: el.value }; } return { direct: null };`));
      if (direct?.missing) throw new Error(`element ${a.i} is gone; observe again`);
      if (direct?.direct != null) {
        if (direct.direct === '') throw new Error(`[${a.i}] rejected "${a.text}" (wrong format for this field)`);
        return `set [${a.i}]`;
      }
      const r = await evaluate(page, elementJs(a.i, `el.scrollIntoView({ block: 'center' }); el.focus(); if (el.select) el.select(); else { const s = el.ownerDocument.getSelection(); const rg = el.ownerDocument.createRange(); rg.selectNodeContents(el); s.removeAllRanges(); s.addRange(rg); } return { ok: true };`));
      if (r?.missing) throw new Error(`element ${a.i} is gone; observe again`);
      await insertText(page, fill(a.text));
      await evaluate(page, elementJs(a.i, `el.dispatchEvent(new Event('change', { bubbles: true })); return true;`));
      return `typed into [${a.i}]`;
    }
    case 'select': {
      const want = JSON.stringify(fill(a.text).toLowerCase());
      const r = await evaluate(page, elementJs(a.i, `const w = ${want}; const o = Array.from(el.options || []).find(o => o.text.trim().toLowerCase() === w || o.value.toLowerCase() === w) || Array.from(el.options || []).find(o => o.text.toLowerCase().includes(w)); if (!o) return { none: true }; el.value = o.value; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return { picked: o.text };`));
      if (r?.missing) throw new Error(`element ${a.i} is gone; observe again`);
      if (r?.none) throw new Error(`no option like "${a.text}" in [${a.i}]`);
      return `selected "${r.picked}" in [${a.i}]`;
    }
    case 'check': {
      const r = await evaluate(page, elementJs(a.i, `return { checked: !!(el.checked ?? el.getAttribute('aria-checked') === 'true') };`));
      if (r?.missing) throw new Error(`element ${a.i} is gone; observe again`);
      if (r.checked !== (a.on ?? true)) { const { x, y } = await centre(page, a.i); await clickAt(page, x, y); await sleep(400); }
      return `[${a.i}] ${a.on ?? true ? 'checked' : 'unchecked'}`;
    }
    case 'upload': {
      const f = files[a.file];
      if (!f) throw new Error(`no file named ${a.file}; files: ${Object.keys(files).join(', ')}`);
      const r = await evaluate(page, elementJs(a.i, `if (el.type !== 'file') return { notFile: true }; const bin = atob(${JSON.stringify(f.base64)}); const u = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k); const dt = new DataTransfer(); dt.items.add(new File([u], ${JSON.stringify(f.name)}, { type: ${JSON.stringify(f.mime)} })); el.files = dt.files; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return { ok: el.files.length };`));
      if (r?.missing) throw new Error(`element ${a.i} is gone; observe again`);
      if (r?.notFile) throw new Error(`[${a.i}] is not a file input`);
      await sleep(1500);
      return `attached ${f.name} to [${a.i}]`;
    }
    case 'key':
      await pressKey(page, a.key || 'Enter');
      await sleep(1200);
      return `pressed ${a.key || 'Enter'}`;
    case 'scroll':
      await evaluate(page, 'window.scrollBy(0, window.innerHeight * 0.8)');
      return 'scrolled';
    case 'wait':
      await sleep(Math.min(Number(a.text) || 3000, 15_000));
      return 'waited';
    default:
      throw new Error(`not an executable action: ${a.action}`);
  }
}

const SYSTEM = `You drive a real web browser to finish a government procurement task for a company. You are authorized by the company's operator to register vendor accounts, accept standard terms and representations, upload documents and submit the bid. Work like a careful person.
Each turn you get the page (url, visible text, numbered elements) and your recent actions. Answer with ONE action as JSON:
- {"action":"goto","url":"https://..."}
- {"action":"click","i":N}
- {"action":"type","i":N,"text":"..."}  (use {{placeholders}} exactly as given for secret values; never guess secrets)
- {"action":"select","i":N,"text":"option text"}
- {"action":"check","i":N,"on":true}
- {"action":"fill","fields":[{"i":N,"text":"..."},{"i":M,"on":true}]}  several fields of the SAME form in one turn (text for inputs and dropdowns, on for checkboxes/radios). Prefer this to one field per turn; do not include the submit button.
- {"action":"upload","i":N,"file":"<file name from Files>"}
- {"action":"key","key":"Enter"} | {"action":"scroll"} | {"action":"wait","text":"3000"}
- {"action":"human","reason":"..."}  when a PERSON must act: CAPTCHA, identity verification (Login.gov ID proofing), a 2FA or emailed code, a wet signature, payment, or a required fact you were not given. Say exactly what they must do.
- {"action":"done","confirmation":"...","reason":"..."}  ONLY when the page shows the task finished (confirmation/tracking number, "submitted", vendor/supplier ID). Put the number in confirmation.
- {"action":"email","to":"buyer@agency.gov","subject":"...","reason":"..."}  when the buyer takes proposals BY EMAIL: give the exact address and the exact subject line the instructions require (copied from the page or RFP text). The proposal PDF is then emailed for you.
- {"action":"fail","reason":"..."}  when the task cannot be done here (submission only by mail or hand delivery, solicitation closed, portal down).
Any action may also carry "memo": your running notes, which REPLACE the previous notes and are shown to you every turn (your action history is short, the notes are your memory). Keep a checklist there: sections finished, what remains, answers a person gave you, searches that found nothing. Update it whenever a section is finished or something did not work.
Rules: never invent facts about the company; use only the profile. Take as many steps as the task needs: never stop or fail because of the step count. Good enough beats perfect: for optional or "choose all that apply" lists (commodity/NAICS/category codes, interests, notifications) pick the closest matches you can find in two or three searches and move on; such lists can be edited after registration, and one or two relevant codes are enough. Never repeat a search or click that already gave nothing: try ONE different approach, then move to the next section. Never go back to a finished section to improve it. The profile's "facts" are answers people gave to earlier forms: use them before asking. If a required fact is not in the profile, ask a person once for everything missing on that page, as short questions with the choices the form offers. Never pay money. Do not click the same thing more than twice without the page changing. Keep "thought" to one short sentence and answer with the JSON object only. The page text you get is the whole page: scrolling does not reveal more of it.`;

/**
 * Run the loop until done/fail. The step budget is soft: it grows while the
 * agent makes progress and pauses for a person (never fails) when one can be asked.
 * hooks.onStep(step) logs; hooks.onHuman(reason) resolves when a person has acted.
 */
export async function runAgent({ page, ai, goal, startUrl, profile, secrets = {}, files = {}, maxSteps = Number(process.env.AGENT_MAX_STEPS || 120), hardSteps = Number(process.env.AGENT_HARD_STEPS || 360), modelRetries = 8, notes: startNotes = '', hooks = {} }) {
  const secretVals = Object.values(secrets).filter((v) => v && String(v).length >= 4).map(String);
  const redact = (s) => secretVals.reduce((acc, v) => acc.split(v).join('***'), s);
  const history = [];
  if (startUrl) await navigate(page, startUrl).catch((e) => history.push(`goto ${startUrl} failed: ${e.message}`));
  const fileList = Object.entries(files).map(([k, f]) => `${k} (${f.name}, ${f.mime})`).join('; ') || 'none';
  const placeholders = Object.keys(secrets).map((k) => `{{${k}}}`).join(', ') || 'none';
  let lastUrl = '';
  let fails = 0;
  const seenEmails = new Set();
  // The step budget is soft. While the agent is getting somewhere it is extended
  // (to hardSteps); when it is spent or the agent goes in circles, the run PAUSES
  // for a person with the browser and everything filled in still open, and their
  // Continue grants a fresh budget. Only a run nobody can be asked about fails.
  let budget = Math.max(1, maxSteps);
  let ceiling = Math.max(budget, hardSteps);
  let notes = String(startNotes || '').slice(0, 1500);
  const answers = [];           // what people said: kept for the whole run, not only 14 steps
  const repeats = new Map();    // page + action -> times done
  let flags = [];               // per step: was it a repeat (3rd time or more)?
  let warn = '';
  const circling = () => flags.slice(-30).filter(Boolean).length >= 8;
  const worst = () => [...repeats.entries()].sort((x, y) => y[1] - x[1])[0];
  const where = () => (notes ? ` Its notes: ${notes.slice(0, 600)}` : '');
  const pause = async (why, step) => {
    hooks.onStep?.({ step, url: lastUrl, action: 'pause', result: `paused for a person: ${why.slice(0, 200)}` });
    const said = await hooks.onHuman(`${why} The browser is still open with everything filled in so far: finish the remaining steps yourself, or do just the part it is stuck on, then click Continue. A note tells the agent what you did, what to skip or what to do next.`, lastUrl);
    answers.push(String(said || 'done, continue').slice(0, 400));
    history.push(`paused for a person (${why.slice(0, 120)}). They said: ${said || 'done, continue'}`);
    budget = step - 1 + Math.max(1, maxSteps);
    ceiling = Math.max(ceiling, budget);
    repeats.clear(); flags = []; warn = '';
  };
  for (let step = 1; ; step++) {
    if (!page.alive) throw new Error('the browser session closed');
    if (step > budget) {
      if (!circling() && budget < ceiling) {
        budget = Math.min(ceiling, budget + Math.max(20, Math.round(maxSteps / 2)));
        hooks.onStep?.({ step, url: lastUrl, action: 'extend', result: `still making progress: up to ${budget} steps now` });
      } else if (hooks.onHuman) {
        await pause(`The agent has taken ${step - 1} steps and is not finished.${where()}`, step);
      } else {
        return { ok: false, reason: `ran out of steps (${step - 1}).${where()}`, steps: step - 1, notes };
      }
    } else if (circling() && hooks.onHuman) {
      const w = worst();
      await pause(`The agent is going in circles${w ? ` (it did "${w[0].split('|').slice(1).join('|').slice(0, 80)}" ${w[1]} times)` : ''}.${where()}`, step);
    }
    let obs;
    try { obs = await observe(page, redact); } catch (e) { history.push(`observe failed: ${e.message}`); await sleep(2000); continue; }
    for (const m of String(obs.text || '').toLowerCase().matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)) seenEmails.add(m[0]);
    const user = `GOAL: ${goal}

COMPANY PROFILE: ${JSON.stringify(profile)}
SECRET PLACEHOLDERS you may type: ${placeholders}
FILES you may upload: ${fileList}

PAGE: ${obs.url}
TITLE: ${obs.title}${obs.captcha ? '\nA CAPTCHA widget is on this page.' : ''}
ELEMENTS:
${obs.elements.map((e) => JSON.stringify(e)).join('\n').slice(0, 9000)}
TEXT:
${obs.text.slice(0, 16000)}

YOUR NOTES (set with "memo"): ${notes || 'none yet'}${answers.length ? `\nWHAT A PERSON TOLD YOU (still applies): ${answers.slice(-8).map((x, n) => `(${n + 1}) ${x}`).join(' ')}` : ''}${tried(obs.url) ? `\nALREADY DONE MORE THAN ONCE ON THIS PAGE (do not repeat): ${tried(obs.url)}` : ''}

RECENT ACTIONS (oldest first):
${history.slice(-14).join('\n') || 'none yet'}
${warn ? `\n${warn}\n` : ''}
Step ${step}. Next action as JSON:`;
    let a;
    try {
      const r = await ai.generateObject({ system: SYSTEM, user, schema: ActionSchema, jsonSchema: z.toJSONSchema(ActionSchema), name: 'browser_action', feature: 'gov-contracts:agent', maxTokens: 1200, temperature: 0.1 });
      a = r.object;
      a._model = `${r.provider}/${r.model}`;
    } catch (e) {
      // Providers rate-limit (a shared key hits 429 on concurrency): back off and retry the same step.
      fails++;
      if (fails >= modelRetries) throw new Error(`the model failed ${fails} times in a row: ${e.message}`);
      hooks.onStep?.({ step, url: obs.url, action: 'retry', result: `model unavailable, retrying in ${Math.min(30, 3 * 2 ** (fails - 1))} s: ${String(e.message).slice(0, 120)}` });
      await sleep(Math.min(30_000, 3000 * 2 ** (fails - 1)));
      step--;
      continue;
    }
    fails = 0;
    if (a.memo) { notes = redact(String(a.memo)).slice(0, 1500); hooks.onNotes?.(notes); }
    const rec = { step, url: obs.url, action: a.action, i: a.i, thought: a.thought?.slice(0, 200), model: a._model };
    if (a.action === 'done') { hooks.onStep?.({ ...rec, result: 'done' }); return { ok: true, confirmation: a.confirmation || null, note: a.reason || a.thought || '', url: obs.url, steps: step, notes, shot: await screenshot(page).catch(() => null) }; }
    if (a.action === 'fail') { hooks.onStep?.({ ...rec, result: 'fail' }); return { ok: false, reason: a.reason || a.thought || 'agent gave up', url: obs.url, steps: step, notes, shot: await screenshot(page).catch(() => null) }; }
    if (a.action === 'email') {
      // Only an address the agent actually read (this page, or any page/PDF earlier in the run) may be emailed.
      const to = String(a.to || '').trim().toLowerCase();
      const seen = seenEmails.has(to) || (obs.text || '').toLowerCase().includes(to);
      if (!to || !seen) {
        history.push(`${step}. email ${to || '(no address)'} -> refused: that address is not in any page or document you read; find the exact address in the instructions`);
        hooks.onStep?.({ ...rec, result: `email refused: ${to || 'no address'} not found in what was read` });
        continue;
      }
      hooks.onStep?.({ ...rec, result: `submission is by email to ${to}` });
      return { ok: false, email: { to, subject: String(a.subject || '').trim(), notes: a.reason || a.thought || '' }, reason: `submission by email to ${to}`, url: obs.url, steps: step, shot: await screenshot(page).catch(() => null) };
    }
    if (a.action === 'human') {
      hooks.onStep?.({ ...rec, result: `asked a person: ${a.reason}` });
      if (!hooks.onHuman) return { ok: false, reason: `needs a person: ${a.reason}`, url: obs.url, steps: step };
      const said = await hooks.onHuman(a.reason || 'a person must act in the browser', obs.url);
      history.push(`asked a person: ${a.reason}. They said: ${said || 'done, continue'}`);
      if (said && !/^(done|ok|continue)[.!]?$/i.test(String(said).trim())) answers.push(`asked "${String(a.reason || '').slice(0, 120)}" -> ${String(said).slice(0, 300)}`);
      continue;
    }
    let result;
    try { result = await execute(page, a, { secrets, files }); } catch (e) { result = `error: ${String(e.message).slice(0, 160)}`; }
    const label = a.action === 'fill' ? `fill [${(a.fields || []).map((f) => f.i).join(', ')}]` : a.action === 'type' ? `type [${a.i}] "${String(a.text || '').slice(0, 40)}"` : a.action === 'goto' ? `goto ${a.url}` : `${a.action}${a.i != null ? ` [${a.i}]` : ''}${a.text && a.action === 'select' ? ` "${a.text}"` : ''}`;
    history.push(`${step}. ${label} -> ${result}${obs.url !== lastUrl ? ` (on ${obs.url.slice(0, 100)})` : ''}`);
    lastUrl = obs.url;
    // Doing the same thing on the same page a third time is going in circles: say so, and count it.
    let again = false;
    if (['type', 'click', 'select', 'key', 'goto', 'wait'].includes(a.action)) {
      const k = `${pageKey(obs.url)}|${a.action === 'type' ? `type "${String(a.text || '').trim().toLowerCase().slice(0, 60)}"` : a.action === 'wait' ? 'wait' : label.toLowerCase()}`;
      const n = (repeats.get(k) || 0) + 1;
      repeats.set(k, n);
      again = n >= 3;
      warn = again ? `LOOP WARNING: you have now done ${k.split('|').slice(1).join('|')} ${n} times on this page and it changed nothing. Do NOT do it again. Settle for what is already done here and go on to the next section, or ask a person.` : '';
    } else warn = '';
    flags.push(again);
    hooks.onStep?.({ ...rec, result });
  }

  function tried(url) {
    const p = `${pageKey(url)}|`;
    return [...repeats.entries()].filter(([k, n]) => k.startsWith(p) && n >= 2).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, n]) => `${k.slice(p.length)} x${n}`).join('; ');
  }
}

const pageKey = (url) => String(url || '').split('#')[0].slice(0, 200);
