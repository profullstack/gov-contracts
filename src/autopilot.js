/**
 * Autopilot: a standing authorization that turns the per-bid "Submit" click into
 * a setting an operator flips once. When it is on, the work loop calls
 * autosubmitTick() after drafting; a bid that clears every guardrail (fit floor,
 * price ceiling, has an official link, allowed org, under the daily/concurrent
 * caps) is submitted by the same agents on a c0mpute browser, with no click.
 *
 * The guardrails are the operator's business decision and live in safety.js
 * (AUTOPILOT_DEFAULTS / normalizeAutopilot). Nothing here weakens the HUMAN_ONLY
 * line: a CAPTCHA, Login.gov ID check, 2FA code, fee or wet signature still hands
 * the live browser to a person — in Autopilot that handoff also pushes a
 * notification (notify()) so no one has to be watching.
 */
import { AUTOPILOT_DEFAULTS, normalizeAutopilot, standingAuthorization } from './safety.js';
import {
  activeSubmissionCount, getSetting, logRun, now, openDb, setSetting,
  solicitationsWithSubmission, submissionsSince,
} from './store.js';

const KEY = 'autopilot';

/** The current Autopilot config (stored over defaults). */
export function getAutopilot() {
  return normalizeAutopilot({ ...AUTOPILOT_DEFAULTS, ...(getSetting(KEY) || {}) });
}

/**
 * Turn Autopilot on/off and set guardrails. `by` is the operator (their CoinPay
 * sub or 'api-key'); turning it ON records them as the authorizing operator and
 * the time, which is the standing authorization every auto-submission carries.
 */
export function setAutopilot(patch = {}, { by } = {}) {
  const cur = getAutopilot();
  const next = normalizeAutopilot({ ...cur, ...patch });
  if (next.enabled && !cur.enabled) {
    next.authorized_by = by || patch.authorized_by || cur.authorized_by || null;
    next.authorized_at = now();
  }
  if (!next.enabled) { next.authorized_by = null; next.authorized_at = null; }
  setSetting(KEY, next);
  logRun('autopilot:set', true, { enabled: next.enabled, by: next.authorized_by, min_fit: next.min_fit, max_price_usd: next.max_price_usd });
  return next;
}

/** Bids that currently clear every guardrail, most-fit first. Does not submit. */
export function eligibleForAutopilot(cfg = getAutopilot(), { limit = 50 } = {}) {
  if (!cfg.enabled) return [];
  const today = now().slice(0, 10);
  const rows = openDb().prepare(
    `SELECT id, org_id, url, fit_score, title, agency FROM solicitations
     WHERE fit_score >= ? AND json_extract(fit, '$.method') = 'ai'
       AND niche_score > 0
       AND status NOT IN ('skipped', 'closed', 'error')
       AND (due_at IS NULL OR due_at >= ?)
     ORDER BY fit_score DESC, due_at ASC LIMIT ?`,
  ).all(cfg.min_fit, today, Math.min(Number(limit) || 50, 200));
  const taken = solicitationsWithSubmission();
  return rows.filter((r) => {
    if (taken.has(r.id)) return false;
    if (cfg.require_url && !String(r.url || '').trim()) return false;
    if (cfg.orgs && !cfg.orgs.includes(r.org_id || '')) return false;
    return true;
  });
}

/**
 * One autopilot pass. Submits up to the remaining daily and concurrent budget.
 * Returns { enabled, eligible, started, ids }. The actual submit work runs in
 * the background inside startSubmission (it drafts if needed, prices, and stops
 * at the price ceiling or a human step).
 *
 * startSubmission is passed in to avoid an import cycle with submit.js.
 */
export async function autosubmitTick({ startSubmission, max } = {}) {
  const cfg = getAutopilot();
  if (!cfg.enabled) return { enabled: false, eligible: 0, started: 0, ids: [] };
  if (!startSubmission) ({ startSubmission } = await import('./submit.js'));

  const active = activeSubmissionCount();
  const concurrentRoom = Math.max(0, cfg.max_concurrent - active);
  const dayStart = `${now().slice(0, 10)}T00:00:00.000Z`;
  const dailyRoom = Math.max(0, cfg.max_per_day - submissionsSince(dayStart));
  const budget = Math.max(0, Math.min(concurrentRoom, dailyRoom, Number.isFinite(max) ? max : Infinity));

  const eligible = eligibleForAutopilot(cfg);
  if (!budget || !eligible.length) {
    return { enabled: true, eligible: eligible.length, started: 0, ids: [], budget, active };
  }
  const auth = standingAuthorization(cfg);
  const started = [];
  for (const sol of eligible.slice(0, budget)) {
    try {
      const sub = startSubmission(sol.id, auth, { autopilot: cfg });
      started.push(sol.id);
      logRun('autopilot:submit', true, { solicitation: sol.id, submission: sub?.id, fit: sol.fit_score });
    } catch (e) {
      logRun('autopilot:submit', false, { solicitation: sol.id, error: String(e?.message || e).slice(0, 200) });
    }
  }
  return { enabled: true, eligible: eligible.length, started: started.length, ids: started, budget, active };
}

/**
 * Notify an operator that a run needs a human (CAPTCHA/ID/2FA/pay) or stopped at
 * the price ceiling. POSTs a short JSON message to GOV_NOTIFY_WEBHOOK (Slack,
 * Discord or any endpoint) when set; otherwise logs. Never includes secrets.
 */
export async function notify(text, { url, env = process.env } = {}) {
  const hook = env.GOV_NOTIFY_WEBHOOK;
  const body = String(text || '').slice(0, 900);
  if (!hook) { console.error('[autopilot notify]', body, url || ''); return { sent: false, reason: 'no webhook' }; }
  try {
    // Slack/Discord both accept { content } or { text }; send both keys.
    const payload = JSON.stringify({ text: `${body}${url ? `\n${url}` : ''}`, content: `${body}${url ? `\n${url}` : ''}` });
    const r = await fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload, signal: AbortSignal.timeout(Number(env.GOV_NOTIFY_TIMEOUT_MS || 8000)) });
    return { sent: r.ok, status: r.status };
  } catch (e) {
    console.error('[autopilot notify] failed', String(e?.message || e).slice(0, 150));
    return { sent: false, reason: String(e?.message || e).slice(0, 150) };
  }
}
