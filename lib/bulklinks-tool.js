'use strict';
// engine_bulk_links: the Tools › Tracked links "Series" and "Batches" tabs, and
// the same job from people's own Claude (option E, 2 Dec 2026). The handler is
// given the engine's access context by mcp/engine-tools.js.

const crypto = require('crypto');
const B = require('./bulklinks');
const copilot = require('./copilot');
const L = require('./links');

const ORIGIN = () => String(process.env.PUBLIC_ORIGIN || 'https://meta-organic-reporting.vercel.app').replace(/\/+$/, '');
const REDIRECT = () => `${ORIGIN()}/api/desk?op=copilot_cb`;
const b64url = (b) => b.toString('base64url');
const q = encodeURIComponent;
const PEOPLE = 'engine_copilot_people';
const BATCH_COLS = 'id,series,post,settings,rows,links,made_by,made_via,owner,created_at';

function D() { return require('./desk'); }

// One person's Copilot sign-in, as {read, save} for copilot.freshToken.
function personAuth(who) {
  const read = async () => ((await D().pg('GET', `${PEOPLE}?select=client_id,access_token,refresh_token,expires_at,owner&who=eq.${q(who)}`)) || [])[0] || null;
  const save = (f, { ifRefresh } = {}) => D().pg('PATCH', `${PEOPLE}?who=eq.${q(who)}${ifRefresh ? `&refresh_token=eq.${q(ifRefresh)}` : ''}`, f, 'return=minimal');
  return { read, save };
}
async function personToken(who, opts) {
  try { return await copilot.freshToken(personAuth(who), opts); }
  catch (e) { if (e.code === 'COPILOT_SIGNED_OUT' || /sign-in/i.test(e.message)) return null; throw e; }
}

// Start a Copilot sign-in for this person: register a client for our callback,
// keep the PKCE verifier against a one-off state, and hand back the address.
async function signInUrl(who, { fetchImpl = fetch } = {}) {
  const reg = await fetchImpl(copilot.BASE + '/api/mcp/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    client_name: 'CitizenGO Content Engine desk (bulk tracked links)', redirect_uris: [REDIRECT()], grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'campaigns' }), signal: AbortSignal.timeout(8000) }).then((r) => r.json());
  if (!reg || !reg.client_id) throw new Error('Copilot did not register the sign-in.');
  const verifier = b64url(crypto.randomBytes(48));
  const state = b64url(crypto.randomBytes(24));
  await D().pg('POST', `${PEOPLE}?on_conflict=who`, { who, pending_state: state, pending_verifier: verifier, pending_client_id: reg.client_id, pending_redirect: REDIRECT(), pending_at: new Date().toISOString(), updated_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
  return copilot.BASE + '/api/mcp/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: REDIRECT(), scope: 'campaigns', state,
    code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: copilot.MCP });
}

// The callback (api/desk.js op=copilot_cb): swap the code for tokens. Pending
// sign-ins last 15 minutes.
async function finishSignIn({ state, code, error }, { fetchImpl = fetch } = {}) {
  if (!state || !/^[A-Za-z0-9_-]{20,64}$/.test(state)) return { ok: false, error: 'This sign-in link is not valid. Start again from the desk.' };
  const row = ((await D().pg('GET', `${PEOPLE}?select=who,pending_verifier,pending_client_id,pending_redirect,pending_at&pending_state=eq.${q(state)}`)) || [])[0];
  if (!row || Date.parse(row.pending_at) < Date.now() - 15 * 60e3) return { ok: false, error: 'This sign-in has run out. Start again from the desk.' };
  if (error || !code) return { ok: false, who: row.who, error: `Copilot said: ${String(error || 'no code').slice(0, 100)}` };
  const tok = await fetchImpl(copilot.TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: row.pending_redirect, client_id: row.pending_client_id, code_verifier: row.pending_verifier, resource: copilot.MCP }) }).then((r) => r.json()).catch(() => ({}));
  if (!tok.access_token) return { ok: false, who: row.who, error: `Copilot gave no sign-in (${String(tok.error_description || tok.error || 'unknown').slice(0, 100)}).` };
  const now = new Date().toISOString();
  await D().pg('PATCH', `${PEOPLE}?who=eq.${q(row.who)}`, { client_id: row.pending_client_id, access_token: tok.access_token, refresh_token: tok.refresh_token || null,
    expires_at: new Date(Date.now() + (Number(tok.expires_in) || 3600) * 1000).toISOString(), pending_state: null, pending_verifier: null, pending_client_id: null, pending_at: null, signed_in_at: now, updated_at: now }, 'return=minimal');
  return { ok: true, who: row.who };
}

// Copilot's offer (give page arguments, a language lookup), read once an hour.
let CAPS = null;
async function capabilities(token, store) {
  if (CAPS && CAPS.at > Date.now() - 3600e3) return CAPS.caps;
  const caps = B.capabilitiesFrom(await copilot.rpc(store, 'tools/list', {}, { token }));
  CAPS = { at: Date.now(), caps };
  return caps;
}

async function history(series) {
  const pat = B.historyPattern(series);
  if (!pat) return [];
  return (await D().pg('GET', `link_posts?select=platform,account_label,posted_at,full_url,campaign_code,owner&campaign_code=ilike.${q(pat)}&order=posted_at.desc&limit=2000`).catch(() => [])) || [];
}
async function batchesOf(series, limit = 50) {
  return (await D().pg('GET', `engine_link_batches?select=${BATCH_COLS}${series ? `&series=ilike.${q(String(series).replace(/[%*,()]/g, ''))}` : ''}&order=created_at.desc&limit=${limit}`)) || [];
}

const accessible = (ctx) => ctx.maintainer || Object.keys(ctx.myTeams || {}).length > 0;

async function handle(store, args, { who, ctx, teams }) {
  if (!accessible(ctx)) return { ok: false, error: 'Join a Content Engine team to make links.' };
  const action = String(args.action || 'status');
  const me = personAuth(who);

  if (action === 'status' || action === 'connect') {
    const row = await me.read().catch(() => null);
    const signed = !!(row && row.access_token);
    const out = { ok: true, copilot: { connected: signed, owner: (row && row.owner) || null } };
    if (action === 'connect' || !signed) out.copilot.sign_in_url = await signInUrl(who).catch((e) => { out.copilot.sign_in_error = e.message; return null; });
    if (!signed) out.copilot.note = 'Open sign_in_url and allow Campaign Copilot, so the links carry your own initials. It lasts until you sign out.';
    return out;
  }
  if (action === 'disconnect') {
    await D().pg('PATCH', `${PEOPLE}?who=eq.${q(who)}`, { access_token: null, refresh_token: null, expires_at: null, updated_at: new Date().toISOString() }, 'return=minimal');
    return { ok: true, copilot: { connected: false } };
  }

  if (action === 'batches') {
    const rows = await batchesOf(args.series, Math.min(200, Number(args.limit) || 60));
    const qy = String(args.q || '').toLowerCase();
    const list = rows.filter((b) => !qy || [b.series, b.post, b.made_by].concat((b.links || []).map((l) => l.short)).some((v) => String(v || '').toLowerCase().includes(qy)));
    return { ok: true, batches: list.map((b) => ({ ...b, made: (b.links || []).filter((l) => l.short).length, failed: (b.links || []).filter((l) => l.error).length, links: args.full ? b.links : undefined, rows: args.full ? b.rows : undefined })) };
  }
  if (action === 'batch') {
    const b = ((await D().pg('GET', `engine_link_batches?select=${BATCH_COLS}&id=eq.${q(String(args.id || ''))}`)) || [])[0];
    return b ? { ok: true, batch: b } : { ok: false, error: 'No such batch.' };
  }

  // A series: its settings and rows from its last batch, or from the links
  // already collected from our posts; and every post made in it so far.
  if (action === 'series') {
    if (!args.series) {
      const rows = await batchesOf(null, 200);
      const seen = new Map();
      for (const b of rows) if (!seen.has(b.series.toLowerCase())) seen.set(b.series.toLowerCase(), { series: b.series, last: b.created_at, posts: 0 });
      for (const b of rows) seen.get(b.series.toLowerCase()).posts++;
      return { ok: true, series: [...seen.values()] };
    }
    const [mine, hist] = await Promise.all([batchesOf(args.series, 100), history(args.series)]);
    const last = mine[0];
    const rows = last ? last.rows : B.rowsFromHistory(hist, B.accountIndex(teams));
    const settings = last ? last.settings : (() => {
      const c = String((hist[0] || {}).campaign_code || '').split('-');
      const cta = String(c[4] || '').split('_')[0].toUpperCase();
      return B.cleanSettings({ ask: cta === 'MD' ? 'monthly' : cta === 'OTD' ? 'oneoff' : 'sign', scope: String(c[5] || 'gl').toUpperCase(), topic: c[6] ? String(c[6]).toUpperCase() : null, networks: [...new Set(hist.map((h) => (h.platform === 'twitter' ? 'x' : h.platform)))] });
    })();
    const posts = mine.map((b) => ({ post: b.post, batch: b.id, made_by: b.made_by, made_via: b.made_via, at: b.created_at, links: b.links }))
      .concat(B.postsFromHistory(hist, args.series).filter((p) => !mine.some((b) => b.post.toLowerCase() === p.post.toLowerCase())).map((p) => ({ post: p.post, from: 'posts', owners: p.owners, at: p.last, links: hist.filter((h) => String(h.campaign_code).split('-')[2] === B.titleOf(args.series, p.post).replace(/ +/g, '_').toLowerCase()).map((h) => ({ label: h.account_label, platform: h.platform === 'twitter' ? 'x' : h.platform, url: h.full_url, code: h.campaign_code })) })));
    return { ok: true, series: args.series, settings, rows, posts, from: last ? 'batch' : hist.length ? 'posts' : 'new' };
  }

  // Option 3: each country's version of a page.
  if (action === 'find') {
    const dest = B.parseDest(args.url);
    if (!dest) return { ok: false, error: 'Paste a citizengo.org petition or a donate.citizengo.org give page.' };
    const hist = (await D().pg('GET', `link_posts?select=platform,account_label,posted_at,full_url,campaign_code,owner&full_url=ilike.${q(`*${dest.kind === 'give' ? 'fundraising_id=' : '/'}${dest.id}*`)}&order=posted_at.desc&limit=200`).catch(() => [])) || [];
    const titles = [...new Set(hist.map((h) => String(h.campaign_code || '').split('-')[2]).filter(Boolean))].slice(0, 5);
    const near = [];
    for (const t of titles) near.push(...((await D().pg('GET', `link_posts?select=platform,account_label,posted_at,full_url,campaign_code,owner&campaign_code=ilike.${q(`*-${t}-*`)}&limit=500`).catch(() => [])) || []));
    const found = B.siblingsFromHistory(hist.concat(near), dest);
    const fromBatches = (await batchesOf(null, 200)).filter((b) => (b.rows || []).some((r) => r.url === dest.url)).flatMap((b) => b.rows || []).filter((r) => r.url !== dest.url);
    for (const r of fromBatches) if (!found.some((f) => f.url === r.url)) found.push({ label: r.label, url: r.url, via: 'batch' });
    let copilotFound = null;
    const token = await personToken(who) || await copilot.accessToken(store).catch(() => null);
    if (token) {
      const caps = await capabilities(token, store).catch(() => null);
      if (caps && caps.lookup) {
        const input = {};
        for (const k of caps.lookup.input) if (/petition/i.test(k) && dest.kind === 'petition') input[k] = Number(dest.id); else if (/fund|form|donat|asset/i.test(k)) input[k] = Number(dest.id); else if (/url|link/i.test(k)) input[k] = dest.url; else if (/type/i.test(k)) input[k] = dest.kind === 'give' ? (caps.give || B.GIVE_ARGS).assetType : 'petition';
        copilotFound = await copilot.call(store, caps.lookup.name, input, { token }).catch((e) => ({ error: e.message }));
        for (const u of JSON.stringify(copilotFound || '').match(/https:\/\/(?:donate\.)?citizengo\.org\/[^"\\\s]+/g) || []) { const d = B.parseDest(u); if (d && d.url !== dest.url && !found.some((f) => f.url === d.url)) found.push({ label: d.locale, url: d.url, via: 'copilot' }); }
      }
    }
    const idx = B.accountIndex(teams);
    const accountsFor = (url) => B.rowsFromHistory(hist.concat(near).filter((h) => { const d = B.parseDest(h.full_url); return d && d.url === url; }), idx)[0]?.accounts || [];
    return { ok: true, page: { ...dest, accounts: accountsFor(dest.url) }, others: found.map((f) => ({ ...f, accounts: accountsFor(f.url) })), copilot_lookup: copilotFound ? true : false };
  }

  if (action === 'preview' || action === 'make') {
    const series = String(args.series || '').trim().slice(0, 40), post = String(args.post || '').trim().slice(0, 60);
    if (!series || !post) return { ok: false, error: 'Give the series name and the post name.' };
    const rows = (Array.isArray(args.rows) ? args.rows : []).slice(0, 60).map(B.cleanRow);
    if (!rows.length) return { ok: false, error: 'Add at least one country page.' };
    const person = ((await D().pg('GET', `engine_people?select=initials&who=eq.${q(who)}`).catch(() => [])) || [])[0] || {};
    const row = await me.read().catch(() => null);
    const token = await personToken(who);
    const caps = token ? await capabilities(token, store).catch(() => null) : null;
    const planned = B.plan({ series, post, settings: args.settings, rows, owner: (row && row.owner) || person.initials || 'XXX', give: (caps && caps.give) || B.GIVE_ARGS });
    const n = planned.links.filter((l) => l.args).length;
    if (n > B.MAX_LINKS) return { ok: false, error: `That's ${n} links; make at most ${B.MAX_LINKS} at a time (one post at a time in the desk).` };
    if (action === 'preview') return { ok: true, title: planned.title, settings: planned.settings, links: planned.links.map(({ args: a, ...l }) => l) };
    if (!token) { const u = await signInUrl(who).catch(() => null); return { ok: false, code: 'COPILOT_SIGNED_OUT', error: 'Sign in to Campaign Copilot first, so the links carry your initials.', sign_in_url: u }; }
    const links = await B.make(planned, { token, store });
    const owner = (links.map((l) => l.code && L.parseCode(l.code).owner).find(Boolean) || '').toUpperCase() || null;
    if (owner && (!row || row.owner !== owner)) await D().pg('PATCH', `${PEOPLE}?who=eq.${q(who)}`, { owner }, 'return=minimal').catch(() => {});
    const id = B.newId();
    const made = links.filter((l) => l.short).length;
    if (made) await D().pg('POST', 'engine_link_batches', { id, series, post, settings: planned.settings, rows: rows.map(({ dest, ...r }) => r), links, made_by: who, made_via: args.via === 'desk' ? 'desk' : 'claude', owner }, 'return=minimal');
    return { ok: made > 0, batch: made ? id : null, series, post, made, failed: links.filter((l) => l.error).length, links };
  }
  return { ok: false, error: 'action is status, connect, disconnect, series, find, preview, make, batches or batch.' };
}

module.exports = { handle, finishSignIn, signInUrl, personToken, personAuth };
