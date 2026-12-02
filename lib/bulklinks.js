'use strict';
// Bulk tracked links (Chris, 2 Dec 2026, option E): a series of posts, each
// going out on many countries' accounts, gets one Campaign Copilot short link
// per post, country page and network in one go.
//
// A series is a name (YE2026_SM), what it asks for (petition signature,
// monthly or one-off gift), reach and topic, and its rows: one destination
// page each (a petition or a give page in one language) with the accounts that
// post it. Each new post in the series is just a name; the batch makes
//   rows x networks   links, coded  LIST-DATE-SERIES_POST-OWNER-CTA-SCOPE-TOPIC-ID-FB1
// Links are made with the person's own Copilot sign-in, so OWNER is their
// initials (FMA), not the engine's CJO. Batches are kept with who made them
// (desk Google sign-in, or the connector) and how (desk or Claude).

const crypto = require('crypto');
const L = require('./links');
const copilot = require('./copilot');
const { cleanTitle } = require('./tracked');

const NETWORKS = { facebook: { code: 'fb', series: 'FB' }, x: { code: 'tw', series: 'TW' }, instagram: { code: 'ig', series: 'IG' } };
// What the link asks for. ctaFamily is Copilot's ctaFamilyCode; the code shows
// it with its subtype (AA_NA, MD_NA, OTD_CLS).
const ASKS = {
  sign: { label: 'Petition signature', kind: 'petition', cta: 'AA' },
  monthly: { label: 'Monthly gift', kind: 'give', cta: 'MD' },
  oneoff: { label: 'One-off gift', kind: 'give', cta: 'OTD' },
};
const SCOPES = { LO: 'Local', IN: 'International', GL: 'Global' };
// Copilot's argument names for a give page (fundraising form). Read from
// Copilot's own tool list (capabilities below); these are the fallback.
// Copilot (2 Dec 2026): assetType 'fundraising', fundraisingId as a string.
const GIVE_ARGS = { assetType: 'fundraising', idField: 'fundraisingId', idType: 'string' };
const MAX_LINKS = 120; // per call; the desk sends one post at a time
const PETITION_PATH = /^\/([a-z]{2,3}-[a-z]{2,3})\/([a-z]{2,3})\/(\d+)/i;

// A pasted destination: a petition or a give page, in one language.
//   https://citizengo.org/pl-pl/fm/17684-...           petition 17684, list PL_PL, topic FM
//   https://donate.citizengo.org/en-us/md/?fundraising_id=682   give page 682, list EN_US
function parseDest(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(String(url || '').trim()) ? String(url).trim() : 'https://' + String(url || '').trim()); } catch (e) { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'donate.citizengo.org') {
    const id = u.searchParams.get('fundraising_id');
    const loc = (u.pathname.match(/^\/([a-z]{2,3}-[a-z]{2,3})(?:\/|$)/i) || [])[1];
    if (!id || !/^\d+$/.test(id) || !loc) return null;
    const md = /^\/[^/]+\/md(\/|$)/i.test(u.pathname);
    return { kind: 'give', id, locale: loc.toLowerCase(), topic: 'OT', ask: md ? 'monthly' : 'oneoff', url: `https://donate.citizengo.org/${loc.toLowerCase()}/${md ? 'md/' : ''}?fundraising_id=${id}` };
  }
  if (host === 'citizengo.org') {
    const m = u.pathname.match(PETITION_PATH);
    if (!m) return null;
    return { kind: 'petition', id: m[3], locale: m[1].toLowerCase(), topic: m[2].toUpperCase(), ask: 'sign', url: `https://citizengo.org/${m[1].toLowerCase()}/${m[2].toLowerCase()}/${m[3]}` };
  }
  return null;
}
const listCode = (locale) => String(locale || '').toUpperCase().replace(/-/g, '_');
const stamp = (now) => new Date(now).toISOString().slice(0, 10).replace(/-/g, '_');

// The campaign title Copilot is given: series and post as plain words
// ("YE2026 SM Victories Carousel" -> code YE2026_SM_Victories_Carousel).
function titleOf(series, post) { return cleanTitle(`${series || ''} ${post || ''}`.replace(/_/g, ' ')); }

function cleanSettings(s = {}) {
  const ask = ASKS[s.ask] ? s.ask : 'sign';
  const scope = SCOPES[String(s.scope || '').toUpperCase()] ? String(s.scope).toUpperCase() : 'GL';
  const nets = (Array.isArray(s.networks) ? s.networks : ['facebook', 'x']).filter((n) => NETWORKS[n]);
  const number = Math.min(5, Math.max(1, Number(s.number) || 1));
  const topic = /^[A-Z]{2}$/.test(String(s.topic || '').toUpperCase()) ? String(s.topic).toUpperCase() : null;
  return { ask, scope, networks: nets.length ? [...new Set(nets)] : ['facebook'], number, topic };
}

// One row: a destination page and the accounts that post it.
function cleanRow(r = {}, i = 0) {
  const d = parseDest(r.url);
  const accounts = (Array.isArray(r.accounts) ? r.accounts : []).filter((a) => a && NETWORKS[a.platform]).slice(0, 8)
    .map((a) => ({ key: String(a.key || '').slice(0, 40) || null, name: String(a.name || '').slice(0, 80), platform: a.platform, team: a.team ? String(a.team).slice(0, 20) : null }));
  return { id: String(r.id || `r${i + 1}`).replace(/[^a-z0-9_-]/gi, '').slice(0, 24) || `r${i + 1}`, label: String(r.label || (d && d.locale) || '').slice(0, 60), url: d ? d.url : String(r.url || '').trim().slice(0, 400), dest: d, accounts, off: !!r.off };
}

// Everything Copilot will be asked for, one entry per row and network.
// Networks a row has no account on still get a link when it has no accounts
// listed at all (a plain list of pages).
function plan({ series, post, settings, rows, owner = 'XXX', now = Date.now(), give = GIVE_ARGS }) {
  const st = cleanSettings(settings);
  const title = titleOf(series, post);
  const out = [];
  for (const row of rows.map(cleanRow)) {
    if (row.off) continue;
    if (!row.dest) { out.push({ row: row.id, label: row.label, error: 'Not a citizengo.org petition or donate.citizengo.org give page.' }); continue; }
    const nets = st.networks.filter((n) => !row.accounts.length || row.accounts.some((a) => a.platform === n));
    for (const n of nets) {
      const d = row.dest;
      const ask = d.kind === 'give' ? (ASKS[st.ask].kind === 'give' ? st.ask : d.ask) : 'sign';
      const cta = ASKS[ask].cta;
      const topic = st.topic || d.topic;
      const seriesFlow = `${NETWORKS[n].series}${st.number}`;
      const args = { channel: 'social', trafficType: 'organic', platformCode: NETWORKS[n].code, seriesFlow, listCode: listCode(d.locale), topicCode: topic, scopeCode: st.scope, campaignTitle: title, ctaFamilyCode: cta };
      if (d.kind === 'give') { args.assetType = give.assetType; args[give.idField] = give.idType === 'integer' || give.idType === 'number' ? Number(d.id) : String(d.id); } else { args.assetType = 'petition'; args.petitionId = Number(d.id); }
      const code = [args.listCode, stamp(now), title.replace(/ +/g, '_').slice(0, 40).replace(/_+$/, ''), owner, `${cta}_NA`, st.scope, topic, d.id, seriesFlow].join('-');
      out.push({ row: row.id, label: row.label, platform: n, accounts: row.accounts.filter((a) => a.platform === n).map((a) => a.name), kind: d.kind, args, code });
    }
  }
  return { title, settings: st, links: out };
}

// Make the planned links with one person's Copilot token. Four at a time; a
// failed link is reported on its own and the rest carry on.
async function make(planned, { token, store, fetchImpl = fetch, call = copilot.call, limit = 4 } = {}) {
  const out = planned.links.map((l) => ({ ...l }));
  const todo = out.filter((l) => l.args);
  let i = 0;
  async function worker() {
    while (i < todo.length) {
      const o = todo[i++];
      try {
        const r = await call(store, 'generate_social_url', o.args, { fetchImpl, token, timeoutMs: 12000 });
        if (!r || !r.shortUrl) throw new Error('Copilot gave no short link');
        Object.assign(o, { short: r.shortUrl, long: r.fullUrl || null, code: r.campaignName || o.code, reused: !!r.reused, linkId: r.linkId ? String(r.linkId) : null });
      } catch (e) { o.error = String(e.message || e).replace(/^Copilot generate_social_url: /, '').slice(0, 300); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, todo.length) }, worker));
  return out.map(({ args, ...rest }) => rest);
}

// What Copilot offers, read from its tool list: the asset type and id field
// generate_social_url wants for a give page, and any tool that looks up a
// petition's or form's other language versions.
function capabilitiesFrom(tools) {
  const list = (tools && tools.tools) || tools || [];
  const gen = list.find((t) => t.name === 'generate_social_url');
  const props = (gen && gen.inputSchema && gen.inputSchema.properties) || {};
  const types = (props.assetType && (props.assetType.enum || (props.assetType.anyOf || []).flatMap((x) => x.enum || []))) || [];
  const giveType = types.find((t) => /fund|donat|give|form/i.test(t));
  const idField = Object.keys(props).find((k) => /^(fundraising|donation|form)[a-z]*id$/i.test(k)) || (props.assetId ? 'assetId' : null);
  const lookup = list.find((t) => t.name !== 'generate_social_url' && /translat|language|locale|versions|sibling/i.test(`${t.name} ${t.description || ''}`) && /^(get|list|search|find|lookup)_/.test(t.name));
  return { give: giveType && idField ? { assetType: giveType, idField, idType: (props[idField] && props[idField].type) || 'string' } : null, lookup: lookup ? { name: lookup.name, input: Object.keys((lookup.inputSchema && lookup.inputSchema.properties) || {}) } : null, assetTypes: types, tools: list.map((t) => t.name) };
}

// Rows for a series from links already out there (our collected posts), so a
// series started outside the desk (Filip's YE2026 links) can be repeated:
// one row per destination page, with the accounts that posted it.
function rowsFromHistory(linkRows, accountIndex = {}) {
  const byUrl = new Map();
  for (const r of linkRows || []) {
    const d = parseDest(r.full_url);
    if (!d) continue;
    const key = d.url;
    if (!byUrl.has(key)) byUrl.set(key, { label: d.locale, url: d.url, accounts: [], seen: r.posted_at || '' });
    const row = byUrl.get(key);
    const platform = r.platform === 'twitter' ? 'x' : r.platform;
    const acc = accountIndex[String(r.account_label || '').toLowerCase()] || { key: null, name: r.account_label, platform, team: null };
    if (NETWORKS[platform] && !row.accounts.some((a) => a.name === acc.name && a.platform === platform)) row.accounts.push({ ...acc, platform });
  }
  return [...byUrl.values()].sort((a, b) => a.label.localeCompare(b.label)).map((r, i) => cleanRow({ ...r, id: `r${i + 1}` }, i));
}

// engine_teams -> { "citizengo usa": {key, name, platform, team}, "@citizengo_usa": … }
function accountIndex(teams) {
  const out = {};
  for (const t of teams || []) for (const a of t.accounts || []) {
    const acc = { key: a.key, name: a.name, platform: a.platform, team: t.id };
    out[String(a.name || '').toLowerCase()] = acc;
    if (a.handle) out['@' + String(a.handle).toLowerCase()] = acc;
  }
  return out;
}

// What a series' code prefix looks like in link_posts.campaign_code (lowercase):
// "YE2026_SM" matches -ye2026_sm_...-
function historyPattern(series) {
  const t = cleanTitle(String(series || '').replace(/_/g, ' ')).replace(/ +/g, '_').toLowerCase();
  return t && t !== 'na' ? `%-${t}%` : null;
}

// The posts of a series seen in collected links: "YE2026_SM_Victories_Carousel" -> "Victories Carousel".
function postsFromHistory(linkRows, series) {
  const pre = cleanTitle(String(series || '').replace(/_/g, ' ')).replace(/ +/g, '_').toLowerCase() + '_';
  const out = new Map();
  for (const r of linkRows || []) {
    const parts = String(r.campaign_code || '').split('-');
    const t = parts[2] || '';
    if (!t.startsWith(pre)) continue;
    const name = t.slice(pre.length).split('_').map((w) => w ? w[0].toUpperCase() + w.slice(1) : w).join(' ');
    const o = out.get(name) || { post: name, links: 0, owners: new Set(), first: r.posted_at, last: r.posted_at };
    o.links++; if (r.owner) o.owners.add(String(r.owner).toUpperCase());
    if (r.posted_at < o.first) o.first = r.posted_at; if (r.posted_at > o.last) o.last = r.posted_at;
    out.set(name, o);
  }
  return [...out.values()].map((o) => ({ ...o, owners: [...o.owners] }));
}

// Each country's version of a page, for "Find the other countries" (option 3):
// pages that went out under the same campaign title, or alongside it in an
// earlier batch, grouped by language. Copilot's own lookup is added in
// mcp/engine-tools.js when it offers one.
function siblingsFromHistory(linkRows, dest) {
  if (!dest) return [];
  const titles = new Set();
  for (const r of linkRows || []) {
    const d = parseDest(r.full_url);
    if (d && d.id === dest.id && d.kind === dest.kind) titles.add(String(r.campaign_code || '').split('-')[2]);
  }
  titles.delete(undefined); titles.delete('');
  const out = new Map();
  for (const r of linkRows || []) {
    if (!titles.has(String(r.campaign_code || '').split('-')[2])) continue;
    const d = parseDest(r.full_url);
    if (!d || d.kind !== dest.kind || d.url === dest.url) continue;
    if (!out.has(d.url)) out.set(d.url, { label: d.locale, url: d.url, via: 'history' });
  }
  return [...out.values()];
}

const newId = () => 'b' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

module.exports = { NETWORKS, ASKS, SCOPES, GIVE_ARGS, capabilitiesFrom, MAX_LINKS, parseDest, listCode, titleOf, cleanSettings, cleanRow, plan, make, rowsFromHistory, accountIndex, historyPattern, postsFromHistory, siblingsFromHistory, newId };
