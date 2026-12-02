/**
 * Sign in with CoinPay (OAuth 2.1, PKCE). Login = signup. Accounts bind to the
 * CoinPay `sub` only, never the email (CoinPay never verifies it). Who may work
 * the intervention queue is an allowlist of CoinPay subs (OPERATOR_SUBS), and
 * scripts/CLI/MCP use the operator API key (OPERATOR_API_KEY) as a Bearer.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  exchangeCoinPayCode, fetchCoinPayUserinfo, generateCoinPayPkcePair, generateCoinPayState, getCoinPayAuthorizeUrl, validateCoinPayState,
} from '@profullstack/stack/coinpay';
import { accountBySession, accountBySub, createAccount, createSession, deleteSession } from './store.js';

export const SITE = (process.env.SITE_URL || 'https://gov.procurement.pit.world').replace(/\/$/, '') + '/';
const COOKIE = 'gc_session';
const STATE_COOKIE = 'gc_oauth';

const oauthReady = () => !!(process.env.COINPAY_OAUTH_CLIENT_ID && process.env.COINPAY_OAUTH_CLIENT_SECRET);
const issuer = () => (process.env.COINPAY_OAUTH_ISSUER || 'https://coinpayportal.com').replace(/\/$/, '');
const redirectUri = () => `${SITE}auth/coinpay/callback`;
const operatorSubs = () => new Set(String(process.env.OPERATOR_SUBS || '').split(',').map((s) => s.trim()).filter(Boolean));
/** Same-site paths only, so `next` can never send someone off-site. */
export const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s\\]*$/.test(n) ? n : '/queue');
const withParam = (path, k, v) => `${path}${path.includes('?') ? '&' : '?'}${k}=${encodeURIComponent(v)}`;

const sameKey = (a, b) => {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
};

/** The signed-in person (session cookie), or null. */
export function me(c) {
  return accountBySession(getCookie(c, COOKIE));
}

/** Operator = the API key as Bearer, or a signed-in CoinPay sub on the allowlist. */
export function operator(c) {
  const key = process.env.OPERATOR_API_KEY;
  const m = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') || '');
  if (key && m && sameKey(m[1], key)) return { id: 'api-key', name: 'operator key', via: 'key' };
  const a = me(c);
  if (a && operatorSubs().has(a.coinpay_sub)) return { ...a, via: 'coinpay' };
  return null;
}

export function bearerIsOperator(authHeader) {
  const key = process.env.OPERATOR_API_KEY;
  const m = /^Bearer\s+(\S+)$/i.exec(authHeader || '');
  return !!(key && m && sameKey(m[1], key));
}

export function mountAuth(app, { fetch: fetchImpl } = {}) {
  app.get('/signin', (c) => c.redirect(`/auth/coinpay?next=${encodeURIComponent(safeNext(c.req.query('next')))}`, 302));

  app.get('/auth/coinpay', (c) => {
    const next = safeNext(c.req.query('next'));
    if (!oauthReady()) return c.redirect(withParam('/', 'signin_error', 'Sign-in with CoinPay is not set up yet.'), 302);
    const state = generateCoinPayState();
    const { codeVerifier, codeChallenge } = generateCoinPayPkcePair();
    setCookie(c, STATE_COOKIE, Buffer.from(JSON.stringify({ state, codeVerifier, next })).toString('base64url'), {
      path: '/auth/coinpay', httpOnly: true, secure: SITE.startsWith('https:'), sameSite: 'Lax', maxAge: 600,
    });
    c.header('cache-control', 'no-store');
    return c.redirect(getCoinPayAuthorizeUrl({
      clientId: process.env.COINPAY_OAUTH_CLIENT_ID, redirectUri: redirectUri(), state, codeChallenge, issuer: issuer(), scopes: ['openid', 'profile'],
    }), 302);
  });

  app.get('/auth/coinpay/callback', async (c) => {
    let saved = {};
    try { saved = JSON.parse(Buffer.from(getCookie(c, STATE_COOKIE) || '', 'base64url').toString()); } catch { saved = {}; }
    deleteCookie(c, STATE_COOKIE, { path: '/auth/coinpay' });
    c.header('cache-control', 'no-store');
    const next = safeNext(saved.next);
    const fail = (msg) => c.redirect(withParam('/', 'signin_error', msg), 302);
    if (!oauthReady()) return fail('Sign-in with CoinPay is not set up yet.');
    if (c.req.query('error')) return fail('CoinPay sign-in was cancelled.');
    const code = c.req.query('code');
    if (!code || !validateCoinPayState(c.req.query('state'), saved.state)) return fail('That sign-in link expired. Please try again.');
    let claims;
    try {
      const tokens = await exchangeCoinPayCode({
        code, redirectUri: redirectUri(), clientId: process.env.COINPAY_OAUTH_CLIENT_ID, clientSecret: process.env.COINPAY_OAUTH_CLIENT_SECRET,
        codeVerifier: saved.codeVerifier, issuer: issuer(), ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      claims = await fetchCoinPayUserinfo({ accessToken: tokens.access_token, issuer: issuer(), ...(fetchImpl ? { fetch: fetchImpl } : {}) });
    } catch (e) {
      console.error('coinpay sign-in failed', String(e?.message || e).slice(0, 200));
      return fail('CoinPay sign-in did not finish. Please try again.');
    }
    const sub = String(claims?.sub || '');
    if (!sub) return fail('CoinPay did not say who you are. Please try again.');
    // Bind by sub only; the email is never looked at.
    const account = accountBySub(sub) || createAccount(sub, String(claims.name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'CoinPay user');
    deleteSession(getCookie(c, COOKIE));
    setCookie(c, COOKIE, createSession(account.id), { path: '/', httpOnly: true, secure: SITE.startsWith('https:'), sameSite: 'Lax', maxAge: 90 * 86400 });
    return c.redirect(next, 302);
  });

  const signout = (c) => {
    deleteSession(getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: '/' });
    c.header('cache-control', 'no-store');
    return c.req.method === 'GET' ? c.redirect('/', 302) : c.json({ ok: true });
  };
  app.get('/signout', signout);
  app.post('/signout', signout);
}
