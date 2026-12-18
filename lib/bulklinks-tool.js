'use strict';
// engine_bulk_links: Tools › Tracked links (One link, Global series, History),
// and the same jobs from people's own Claude. Reworked 2 Dec 2026 to mirror
// Copilot's Generate social URL; see lib/bulklinks.js.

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
// A sign-in started in the last 10 minutes is handed back as it was: the desk
// asks for the address again whenever it regains focus, and a fresh state
// each time made the first, already opened, sign-in fail (Filip, 17 Dec).
const authorizeUrl = (clientId, state, verifier) => copilot.BASE + '/api/mcp/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT(), scope: 'campaigns', state,
  code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', resource: copilot.MCP });
async function signInUrl(who, { fetchImpl = fetch } = {}) {
  const was = ((await D().pg('GET', `${PEOPLE}?select=pending_state,pending_verifier,pending_client_id,pending_redirect,pending_at&who=eq.${q(who)}`).catch(() => [])) || [])[0];
  if (was && was.pending_state && was.pending_verifier && was.pending_client_id && was.pending_redirect === REDIRECT() && Date.parse(was.pending_at) > Date.now() - 10 * 60e3) return authorizeUrl(was.pending_client_id, was.pending_state, was.pending_verifier);
  const reg = await fetchImpl(copilot.BASE + '/api/mcp/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    client_name: 'CitizenGO Content Engine desk (bulk tracked links)', redirect_uris: [REDIRECT()], grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'campaigns' }), signal: AbortSignal.timeout(8000) }).then((r) => r.json());
  if (!reg || !reg.client_id) throw new Error('Copilot did not register the sign-in.');
  const verifier = b64url(crypto.randomBytes(48));
  const state = b64url(crypto.randomBytes(24));
  await D().pg('POST', `${PEOPLE}?on_conflict=who`, { who, pending_state: state, pending_verifier: verifier, pending_client_id: reg.client_id, pending_redirect: REDIRECT(), pending_at: new Date().toISOString(), updated_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
  return authorizeUrl(reg.client_id, state, verifier);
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

// Copilot's reference data (lists, topics, scopes, networks, CTA types,
// global initiatives), read with the person's sign-in and kept an hour.
const REF_TYPES = ['lists', 'topics', 'scopes', 'social-platforms', 'cta-types', 'global-campaign-initiatives'];
const REF = new Map();
async function reference(type, token, store) {
  const hit = REF.get(type);
  if (hit && hit.at > Date.now() - 3600e3) return hit.data;
  const data = await copilot.call(store, 'get_reference_data', { type }, { token });
  REF.set(type, { at: Date.now(), data });
  return data;
}

// list_campaigns, every page (at most 5 x 100).
async function allCampaigns(search, token, store) {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const r = await copilot.call(store, 'list_campaigns', { search, page, limit: 100 }, { token });
    const rows = (r && r.data) || [];
    out.push(...rows);
    if (!r || page >= (r.totalPages || 1) || !rows.length) break;
  }
  return out;
}

// Every country's version of a petition or a donation page.
async function family(kind, id, token, store) {
  id = String(id || '').replace(/\D/g, '');
  if (!id) return { ok: false, error: 'Give the petition ID or donation page ID.' };
  if (kind === 'AA') {
    const seed = ((await copilot.call(store, 'get_reference_data', { type: 'petitions', petitionId: Number(id) }, { token })) || [])[0];
    if (!seed) return { ok: false, error: `Copilot has no petition ${id}.` };
    // Search the full title and its main words, as other countries' titles differ.
    const search = async (terms) => (await Promise.all(terms.map((s) => copilot.call(store, 'get_reference_data', { type: 'petitions', search: s }, { token }).catch(() => [])))).flatMap((r) => (Array.isArray(r) ? r : []));
    let found = await search([seed.title, ...B.searchWords(seed.title)]);
    let countries = B.petitionFamily(seed, found);
    // Most countries share another title: search its words too.
    const more = B.searchWords(countries.title).filter((w) => !B.searchWords(seed.title).includes(w));
    if (more.length) { found = found.concat(await search([countries.title, ...more])); countries = B.petitionFamily(seed, found); }
    return { ok: true, family: 'AA', title: countries.title, label: countries.title, scope: countries.scope || 'GL', topic: (seed.topic && seed.topic.code) || 'OT', seed: id, countries: [...countries] };
  }
  const seedRows = await allCampaigns(`-${id}-`, token, store);
  const first = seedRows.map((c) => B.parseCampaignName(c.marketoName || c.displayName)).find((n) => n && n.id === id && n.family === kind);
  if (!first) {
    const other = seedRows.map((c) => B.parseCampaignName(c.marketoName || c.displayName)).find((n) => n && n.id === id);
    return { ok: false, error: other ? `Donation page ${id} is used for ${other.family} emails, not ${kind}. Switch to ${other.family}.` : `Copilot has no email campaign for donation page ${id} yet, so it can't tell which countries share it. Make single links in One link instead.` };
  }
  const all = await allCampaigns(first.title, token, store);
  const f = B.donationFamily(id, kind, seedRows.concat(all));
  return { ok: true, family: kind, title: f.title, label: f.label, scope: f.scope, topic: f.topic, seed: id, countries: f.countries };
}


// Codes already out there for these pages: Looker's (with sign-ups), our
// posts', the engine's and the desk's. Matched on -ID- in the code.
async function usedCodes(ids) {
  ids = [...new Set(ids.map((x) => String(x).replace(/\D/g, '')).filter(Boolean))].slice(0, 60);
  if (!ids.length) return [];
  const or = (col) => `or=(${ids.map((i) => `${col}.ilike.*-${i}-*`).join(',')})`;
  const [sig, posts, eng, desk] = await Promise.all([
    D().pg('GET', `link_signatures?select=campaign_code,signatures&${or('campaign_code')}&limit=5000`).catch(() => []),
    D().pg('GET', `link_posts?select=campaign_code&${or('campaign_code')}&limit=5000`).catch(() => []),
    D().pg('GET', `engine_tracked_links?select=code&${or('code')}&limit=5000`).catch(() => []),
    D().pg('GET', 'engine_link_batches?select=links&order=created_at.desc&limit=300').catch(() => []),
  ]);
  const sums = new Map();
  for (const r of sig || []) { const k = String(r.campaign_code || '').toLowerCase(); sums.set(k, (sums.get(k) || 0) + (Number(r.signatures) || 0)); }
  const codes = new Set([...(sig || []).map((r) => r.campaign_code), ...(posts || []).map((r) => r.campaign_code), ...(eng || []).map((r) => r.code),
    ...(desk || []).flatMap((b) => (b.links || []).filter((l) => l.short).map((l) => l.code))].filter(Boolean).map((c) => String(c).toLowerCase()));
  const want = new Set(ids);
  const out = [];
  for (const c of codes) { const u = B.parseCode(c); if (u && want.has(u.id)) out.push({ ...u, signatures: sums.get(c) || 0 }); }
  return out;
}

async function history(limit = 200, key) {
  return (await D().pg('GET', `engine_link_batches?select=${BATCH_COLS}${key ? `&series=eq.${q(key)}` : ''}&order=created_at.desc&limit=${limit}`)) || [];
}

const accessible = (ctx) => ctx.maintainer || Object.keys(ctx.myTeams || {}).length > 0;
const signedOut = async (who) => ({ ok: false, code: 'COPILOT_SIGNED_OUT', error: 'Sign in to Campaign Copilot first, so the links carry your own initials.', sign_in_url: await signInUrl(who).catch(() => null) });
const ownerOf = (links) => (links.map((l) => l.code && L.parseCode(l.code).owner).find(Boolean) || '').toUpperCase() || null;

async function handle(store, args, { who, ctx }) {
  if (!accessible(ctx)) return { ok: false, error: 'Join a Content Engine team to make links.' };
  const action = String(args.action || 'status');
  const me = personAuth(who);
  const via = args.via === 'desk' ? 'desk' : 'claude';

  if (action === 'status' || action === 'connect') {
    const row = await me.read().catch(() => null);
    const signed = !!(row && row.access_token);
    // The initials Copilot puts in codes: learnt from the first link made, or
    // the person's desk initials (Team and access) until then.
    let owner = (row && row.owner) || null;
    if (!owner) owner = ((((await D().pg('GET', `engine_people?select=initials&who=eq.${q(who)}`).catch(() => [])) || [])[0] || {}).initials || '').toUpperCase() || null;
    const out = { ok: true, copilot: { connected: signed, owner } };
    if (action === 'connect' || !signed) out.copilot.sign_in_url = await signInUrl(who).catch((e) => { out.copilot.sign_in_error = e.message; return null; });
    if (!signed) out.copilot.note = 'Open sign_in_url and allow Campaign Copilot, so the links carry your own initials. It lasts until you sign out.';
    return out;
  }
  if (action === 'disconnect') {
    await D().pg('PATCH', `${PEOPLE}?who=eq.${q(who)}`, { access_token: null, refresh_token: null, expires_at: null, updated_at: new Date().toISOString() }, 'return=minimal');
    return { ok: true, copilot: { connected: false } };
  }

  // Saved links: every single link and series post, newest first.
  if (action === 'history') {
    const rows = await history(Math.min(300, Number(args.limit) || 120));
    const qy = String(args.q || '').toLowerCase();
    return { ok: true, items: rows.filter((b) => !qy || [b.series, b.post, b.made_by].concat((b.links || []).map((l) => l.short)).some((v) => String(v || '').toLowerCase().includes(qy)))
      .map((b) => ({ id: b.id, kind: (b.settings && b.settings.kind) || 'series', series: b.series, label: (b.settings && b.settings.label) || b.series, post: b.post, made_by: b.made_by, made_via: b.made_via, owner: b.owner, at: b.created_at,
        made: (b.links || []).filter((l) => l.short).length, failed: (b.links || []).filter((l) => !l.short).length, links: args.full ? b.links : (b.links || []).filter((l) => l.short).slice(0, 3) })) };
  }
  // Take a record off History (and the grid): the maker's own, or any for a
  // maintainer. Copilot keeps the short links themselves.
  if (action === 'remove') {
    const id = String(args.id || '');
    const row = ((await D().pg('GET', `engine_link_batches?select=id,made_by&id=eq.${q(id)}`)) || [])[0];
    if (!row) return { ok: false, error: 'That record is not there any more.' };
    if (row.made_by !== who && !ctx.maintainer) return { ok: false, error: 'Only the person who made these links can remove them.' };
    await D().pg('DELETE', `engine_link_batches?id=eq.${q(id)}`, undefined, 'return=minimal');
    return { ok: true, removed: id };
  }
  // Global series opened before, for the picker.
  if (action === 'series_list') {
    const rows = await history(300);
    const seen = new Map();
    for (const b of rows) {
      if (!b.settings || b.settings.kind !== 'global') continue;
      const s = seen.get(b.series) || { key: b.series, family: b.settings.family, label: b.settings.label, seed: b.settings.seed, last: b.created_at, posts: 0 };
      s.posts++; seen.set(b.series, s);
    }
    return { ok: true, series: [...seen.values()] };
  }

  const token = await personToken(who);
  if (!token) return signedOut(who);

  if (action === 'reference') {
    const types = args.type ? [String(args.type)] : REF_TYPES;
    const out = {};
    for (const t of types) { if (!REF_TYPES.includes(t)) return { ok: false, error: `type is one of ${REF_TYPES.join(', ')}.` }; out[t] = await reference(t, token, store).catch((e) => ({ error: e.message })); }
    return { ok: true, ...out, platforms: B.PLATFORMS, source_media: B.SOURCE_MEDIA };
  }
  // A petition by ID or by name (fills list, topic, scope and title).
  if (action === 'petition') {
    const input = args.petitionId ? { type: 'petitions', petitionId: Number(String(args.petitionId).replace(/\D/g, '')) } : { type: 'petitions', search: String(args.search || '').slice(0, 80) };
    const r = await copilot.call(store, 'get_reference_data', input, { token });
    return { ok: true, petitions: (Array.isArray(r) ? r : []).map((p) => ({ petitionId: p.petitionId, title: p.title, list: p.list && p.list.code, topic: p.topic && p.topic.code, scope: p.scope && p.scope.code, createdAt: p.createdAt })) };
  }
  if (action === 'entities') {
    const r = await copilot.call(store, 'find_link_entities', args.query ? { query: String(args.query).slice(0, 50) } : {}, { token });
    return { ok: true, entities: r };
  }

  // One link, exactly like Copilot's Generate social URL.
  if (action === 'link') {
    const f = B.linkArgs(args.form || args);
    if (f.error) return { ok: false, error: f.error };
    const [made] = await B.make({ links: [{ list: f.args.listCode, id: String(f.args.petitionId || f.args.fundraisingId), outlet: f.key, flow: f.flow, args: f.args }] }, { token, store });
    if (made.short) {
      const owner = ownerOf([made]);
      await D().pg('POST', 'engine_link_batches', { id: B.newId(), series: 'single', post: f.args.campaignTitle, settings: { kind: 'one', label: 'Single link', form: f.args }, rows: [], links: [made], made_by: who, made_via: via, owner }, 'return=minimal').catch(() => {});
      if (owner) await D().pg('PATCH', `${PEOPLE}?who=eq.${q(who)}`, { owner }, 'return=minimal').catch(() => {});
    }
    return { ok: !!made.short, link: made, args: f.args, error: made.error, owner: made.short ? ownerOf([made]) : null };
  }

  // A global series: every country's page from one petition or donation page.
  if (action === 'family' || action === 'grid') {
    const kind = String(args.family || 'AA').toUpperCase();
    if (!B.FAMILIES[kind]) return { ok: false, error: 'family is AA, OTD or MD.' };
    const fam = await family(kind, args.id, token, store);
    if (!fam.ok) return fam;
    const key = B.seriesKey(kind, fam.title, fam.scope);
    const [lists, batches] = await Promise.all([reference('lists', token, store).catch(() => []), history(100, key)]);
    const names = new Map((Array.isArray(lists) ? lists : []).map((l) => [l.code, l.displayName]));
    fam.countries = fam.countries.map((c) => ({ ...c, name: names.get(c.list) || c.name }));
    // A country added by hand earlier (no page in Copilot) stays in the series.
    for (const b of batches) for (const r of b.rows || []) if (r.added && !fam.countries.some((c) => c.list === r.list)) fam.countries.push({ ...r, name: names.get(r.list) || r.list });
    // Pages given by hand (typed, or pasted links) win over what was found.
    for (const a of Array.isArray(args.added) ? args.added : []) {
      const p = a.url ? B.parseDest(a.url) : null;
      const list = String(a.list || (p && p.list) || '').toUpperCase(), id = String(a.id || (p && p.id) || '').replace(/\D/g, '');
      if (!/^[A-Z]{2,3}_[A-Z]{2,3}$/.test(list) || !id) continue;
      const had = fam.countries.find((c) => c.list === list);
      if (had && had.id === id) continue;
      fam.countries = fam.countries.filter((c) => c.list !== list);
      fam.countries.push({ list, id, name: names.get(list) || list, topic: (p && p.topic) || (had && had.topic) || fam.topic, scope: (had && had.scope) || fam.scope, added: true });
    }
    fam.countries.sort((a, b) => a.list.localeCompare(b.list));
    return { ok: true, key, ...fam, ...B.grid({ countries: fam.countries, lists: Array.isArray(lists) ? lists : [], batches: batches.slice().reverse() }) };
  }

  // Make one post's links for a global series (all countries, or the ones
  // given in lists, e.g. to fill gaps), saving them into the post's record.
  if (action === 'check' || action === 'make') {
    const kind = String(args.family || '').toUpperCase();
    const key = String(args.key || '');
    const countries = (Array.isArray(args.countries) ? args.countries : []).slice(0, 40).map((c) => ({ list: String(c.list || '').toUpperCase(), id: String(c.id || '').replace(/\D/g, ''), topic: String(c.topic || '').toUpperCase() || null, scope: String(c.scope || '').toUpperCase() || null, added: !!c.added }))
      .filter((c) => /^[A-Z]{2,3}_[A-Z]{2,3}$/.test(c.list) && c.id);
    const only = Array.isArray(args.lists) && args.lists.length ? new Set(args.lists.map((x) => String(x).toUpperCase())) : null;
    const outlets = Array.isArray(args.outlets) ? args.outlets : [];
    const pick = only ? countries.filter((c) => only.has(c.list)) : countries;
    let p = B.plan({ family: kind, post: args.post, countries: pick, outlets });
    if (p.error) return { ok: false, error: p.error };
    // Post numbers: "next free" (auto) moves a number another post already
    // uses; a fixed number is kept and its clashes reported.
    const check = B.checkNumbers(p, await usedCodes(pick.map((c) => c.id)), { auto: args.auto !== false });
    if (action === 'check') return { ok: true, post: p.title, outlets: p.outlets, cells: check.cells, numbers: check.numbers, countries: pick.length, links: p.links.length };
    if (Object.keys(check.numbers).length) p = B.plan({ family: kind, post: args.post, countries: pick, outlets, numbers: check.numbers });
    if (!key || !key.startsWith(kind + ':')) return { ok: false, error: 'Open the series first.' };
    if (p.links.length > B.MAX_LINKS) return { ok: false, error: `That's ${p.links.length} links; make at most ${B.MAX_LINKS} at a time.` };
    if (!p.links.length) return { ok: false, error: 'No country has a page to link to.' };
    const links = await B.make(p, { token, store });
    const owner = ownerOf(links);
    if (owner) await D().pg('PATCH', `${PEOPLE}?who=eq.${q(who)}`, { owner }, 'return=minimal').catch(() => {});
    const existing = args.batch ? ((await D().pg('GET', `engine_link_batches?select=${BATCH_COLS}&id=eq.${q(String(args.batch))}&series=eq.${q(key)}`)) || [])[0]
      : (await history(100, key)).find((b) => String(b.post).toLowerCase() === p.title.toLowerCase());
    const settings = { kind: kind && key.includes(':#') ? 'one' : 'global', family: kind, label: String(args.label || (existing && existing.settings && existing.settings.label) || key.split(':')[1] || '').slice(0, 80), seed: String(args.seed || (existing && existing.settings && existing.settings.seed) || ''), outlets: B.mergeOutlets(existing && existing.settings && existing.settings.outlets, p.outlets) };
    const made = links.filter((l) => l.short).length;
    let id = existing && existing.id;
    if (existing) await D().pg('PATCH', `engine_link_batches?id=eq.${q(id)}`, { settings, rows: countries, links: B.mergeLinks(existing.links, links), owner: existing.owner || owner }, 'return=minimal');
    else if (made) { id = B.newId(); await D().pg('POST', 'engine_link_batches', { id, series: key, post: p.title, settings, rows: countries, links, made_by: who, made_via: via, owner }, 'return=minimal'); }
    return { ok: made > 0, batch: id || null, post: p.title, made, failed: links.length - made, links, owner };
  }
  return { ok: false, error: 'action is status, connect, disconnect, reference, petition, entities, link, family (or grid), check, make, history, remove or series_list.' };
}

module.exports = { handle, finishSignIn, signInUrl, personToken, personAuth, family, history };
