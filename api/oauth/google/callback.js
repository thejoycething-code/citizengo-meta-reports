'use strict';
// Google sign-in, step two: Google sends the browser back with a code. Exchange
// it, verify the id_token, and if the person belongs to an allowed Workspace
// domain mint OUR authorization code for the assistant - exactly what the
// consent page does after a correct team token, with the verified work email
// as the identity instead of a name from MCP_TOKENS.
const { sign, verify, claimsFor, originOf } = require('../../../lib/oauth');
const { corsFor } = require('../../../lib/origin');
const guard = require('../../../lib/guard');
const google = require('../../../lib/google');
const D = require('../../../lib/desk');
const { identityStillValid, deskNameFor } = require('../../../lib/identity');

const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function page(title, text) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>
:root{color-scheme:light dark}
body{font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:26rem;margin:12vh auto;padding:0 1.25rem}
h1{font-size:1.25rem;margin:0 0 .5rem}p{color:#666;font-size:.95rem}
</style></head><body><h1>${esc(title)}</h1><p>${esc(text)}</p></body></html>`;
}

function headers(res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "frame-ancestors 'none'; default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
}

module.exports = async function handler(req, res) {
  headers(res);
  if (!corsFor(req, res, { methods: 'GET, OPTIONS', headers: 'Content-Type' })) {
    res.status(403).send('origin not allowed'); return;
  }
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'GET') { res.status(405).send('method not allowed'); return; }
  if (!google.configured()) { res.status(404).send('Google sign-in is not enabled on this server'); return; }

  const q = req.query || {};
  const html = (status, title, text) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(status).send(page(title, text));
  };

  // The parked request must verify before anything Google sent is looked at.
  const desk = verify(q.state, 'gdesk');
  if (desk) { await deskSignIn(req, res, q, desk, html); return; }
  const parked = verify(q.state, 'gstate');
  if (!parked) { html(400, 'This sign-in link has expired', 'Go back to Claude and connect again.'); return; }
  if (q.error) { html(400, 'Google did not complete the sign-in', `Google reported: ${q.error}. Go back to Claude and try again.`); return; }
  if (!q.code) { html(400, 'Missing sign-in code', 'Go back to Claude and try again.'); return; }

  // Same brute-force posture as the token form: refusals count by source.
  const source = guard.clientIp(req);
  if (await guard.failureLimited(source)) {
    res.setHeader('Retry-After', '600');
    html(429, 'Too many attempts', 'Wait a few minutes and try again.'); return;
  }

  let who;
  try {
    const idToken = await google.exchangeCode({ origin: originOf(req), code: q.code });
    who = (await google.verifyIdToken(idToken, { nonce: parked.nonce })).email;
  } catch (e) {
    await guard.recordFailure(source, 'google');
    console.warn(JSON.stringify({ at: new Date().toISOString(), event: 'google_refused', reason: e.reason || e.code || e.message,
      // Google's own error name (invalid_client, redirect_uri_mismatch...),
      // never the secret: the message carries only body.error or the status.
      detail: e.code === 'GOOGLE_EXCHANGE' ? e.message : undefined }));
    const domainProblem = e.code === 'GOOGLE_REFUSED' && /domain|Workspace/.test(e.reason || '');
    html(403, 'Sign-in refused', domainProblem
      ? `Only ${google.allowedDomains().join(', ')} Google accounts can use this connector. Sign in with your work account.`
      : 'The sign-in could not be verified. Go back to Claude and try again.');
    return;
  }

  console.log(JSON.stringify({ at: new Date().toISOString(), event: 'consent', via: 'google', who }));

  // Identical to the token path from here: a 60-second code carrying PKCE,
  // the redirect it may be redeemed at, the client, WHO, and this deployment.
  const code = sign({
    typ: 'code',
    code_challenge: parked.code_challenge,
    redirect_uri: parked.redirect_uri,
    client_id: parked.client_id,
    who,
    ...claimsFor(req),
  }, 60);

  const dest = new URL(parked.redirect_uri);
  dest.searchParams.set('code', code);
  if (parked.state) dest.searchParams.set('state', parked.state);
  res.writeHead(302, { Location: dest.toString() });
  res.end();
};

// Signing in to the desk web app with Google (Dec 2026). The verified work
// email is let in when it is linked to a desk name, when an admin invited it
// (by email, or with the invite link it came through), or when
// GOOGLE_DESK_NAMES pairs it (linked on first use); otherwise not.
async function deskSignIn(req, res, q, parked, html) {
  const retry = 'Go back to the desk and choose Continue with Google again.';
  if (q.error) { html(400, 'Google did not complete the sign-in', `Google reported: ${q.error}. ${retry}`); return; }
  if (!q.code) { html(400, 'Missing sign-in code', retry); return; }
  const source = guard.clientIp(req);
  if (await guard.failureLimited(source)) {
    res.setHeader('Retry-After', '600');
    html(429, 'Too many attempts', 'Wait a few minutes and try again.'); return;
  }
  let email;
  try {
    const idToken = await google.exchangeCode({ origin: originOf(req), code: q.code });
    email = (await google.verifyIdToken(idToken, { nonce: parked.nonce })).email;
    if (!(await identityStillValid(email))) throw Object.assign(new Error('revoked'), { code: 'GOOGLE_REFUSED', reason: 'revoked' });
  } catch (e) {
    await guard.recordFailure(source, 'google');
    console.warn(JSON.stringify({ at: new Date().toISOString(), event: 'google_refused', mode: 'desk', reason: e.reason || e.code || e.message,
      detail: e.code === 'GOOGLE_EXCHANGE' ? e.message : undefined }));
    const domainProblem = e.code === 'GOOGLE_REFUSED' && /domain|Workspace/.test(e.reason || '');
    html(403, 'Sign-in refused', domainProblem
      ? `Only ${google.allowedDomains().join(', ')} Google accounts can use the desk. Sign in with your work account.`
      : `The sign-in could not be verified. ${retry}`);
    return;
  }

  let who;
  try {
    who = await D.whoForGoogle(email);
    if (parked.invite) {
      const inv = await D.useInvite(parked.invite, { googleEmail: email });
      if (inv) { who = inv.who; await D.linkGoogle(who, email); }
      else if (!who) { html(400, 'Invite not valid', 'This invite has been used, has expired, or was made for another work email. Ask a team admin for a new one.'); return; }
    }
    if (!who) {
      const invited = await D.useEmailInvites(email);
      const paired = deskNameFor(email);
      const name = invited || (paired !== email ? paired : null);
      if (name) { who = name; await D.linkGoogle(who, email); }
    } else {
      // Already on the desk: invites made for this email since still add their teams.
      await D.useEmailInvites(email);
    }
  } catch (e) {
    console.error(`desk google sign-in: ${e.message}`);
    html(500, 'Could not sign you in', 'Try again in a minute. If it repeats, tell Chris.'); return;
  }
  if (!who) {
    console.log(JSON.stringify({ at: new Date().toISOString(), event: 'desk_signin_refused', via: 'google', email }));
    html(403, 'Not on the desk yet', `${email} isn't on the Content Engine desk yet. Ask a team admin to invite this email (Settings › Team and access), then sign in again.`);
    return;
  }
  console.log(JSON.stringify({ at: new Date().toISOString(), event: 'desk_signin', via: 'google', who }));
  const s = await D.createSession({ who, userAgent: req.headers['user-agent'] });
  res.setHeader('Set-Cookie', s.cookie);
  res.writeHead(302, { Location: '/desk/' });
  res.end();
}
