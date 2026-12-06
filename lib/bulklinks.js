'use strict';
// Tracked links, reworked 2 Dec 2026 (Chris): the desk's link maker mirrors
// Campaign Copilot's own "Generate social URL" (every option it takes), made
// with each person's own Copilot sign-in so the code carries their initials.
//
// On top of that, a global series: give one petition ID, or one donation page
// (one-off OTD or monthly MD), and the tool finds every country's version in
// Copilot, then makes a post's links for all of them at once. Countries with no
// page are listed as missing; links that were made are saved and shown in a
// grid of countries x posts, with gaps marked so they can be filled later.
//
// Pure helpers here; lib/bulklinks-tool.js talks to Copilot and the database.

const crypto = require('crypto');
const copilot = require('./copilot');

// Copilot's generate_social_url, as its tool list gave it (2 Dec 2026).
const PLATFORMS = [
  { code: 'fb', name: 'Facebook' }, { code: 'ig', name: 'Instagram' }, { code: 'tw', name: 'X (Twitter)' },
  { code: 'wa', name: 'WhatsApp' }, { code: 'tg', name: 'Telegram' }, { code: 'yt', name: 'YouTube' },
  { code: 'tk', name: 'TikTok' }, { code: 'vb', name: 'Viber' },
];
const PLATFORM_CODES = PLATFORMS.map((p) => p.code);
const FAMILIES = { AA: 'Petition signature (AA)', OTD: 'One-off donation (OTD)', MD: 'Monthly donation (MD)' };
const SCOPES = { LO: 'Local', IN: 'International', GL: 'Global' };
// The "source" way: which utm_medium each utm_source may take.
const SOURCE_MEDIA = {
  em: ['email', 'shared'], fb: ['social', 'paid', 'shared'], tw: ['social', 'paid', 'shared'], ig: ['social', 'paid', 'shared'],
  wa: ['social', 'paid', 'shared', 'messaging'], tg: ['social', 'paid', 'shared'], tk: ['social', 'paid', 'shared'], yt: ['social', 'paid', 'shared'],
  vb: ['social', 'paid', 'shared'], sms: ['shared', 'messaging'], lnk: ['shared'], ggl: ['cpc'], sfdc: ['email'], direct_mail: ['print'], off: ['offline'],
  cd: ['email', 'shared', 'social', 'paid', 'messaging', 'cpc', 'print', 'offline'],
};
const ENTITY_MEDIA = ['referral', 'print']; // a partner (referral) or media (print) entity code from find_link_entities
const MAX_LINKS = 240;
const TITLE_MAX = 60;

const clean = (v) => String(v == null ? '' : v).trim();
// Post numbers 1-99 [3 Dec 2026, Chris: long campaigns have many posts;
// Copilot's own reference lists only 1-5, so a refusal is shown as it comes].
const MAX_POST = 99;
const n15 = (v) => { const n = Number(String(v || '').replace(/\D/g, '')); return n >= 1 && n <= MAX_POST ? n : 1; };

// Where the link goes ("outlet"), checked and turned into Copilot's arguments.
// Channel way: social (network + organic/paid), offline, partner.
// Source way: utmSource + utmMedium (+ utmTerm, generalForm).
// flow is the post number 1-99; the prefix comes from the outlet.
function outletArgs(o = {}, { family } = {}) {
  const way = o.way === 'source' ? 'source' : 'channel';
  const n = n15(o.flow || o.seriesFlow);
  if (way === 'channel') {
    const channel = ['social', 'offline', 'partner'].includes(o.channel) ? o.channel : 'social';
    if (channel === 'social') {
      const p = clean(o.platformCode).toLowerCase();
      if (!PLATFORM_CODES.includes(p)) return { error: 'Pick a network.' };
      const traffic = o.trafficType === 'paid' ? 'paid' : 'organic';
      return { args: { channel, trafficType: traffic, platformCode: p, seriesFlow: p.toUpperCase() + n }, key: `${p}${traffic === 'paid' ? '-paid' : ''}`, flow: p.toUpperCase() + n };
    }
    if (channel === 'offline') return { args: { channel, seriesFlow: 'OF' + n }, key: 'off', flow: 'OF' + n };
    const partner = clean(o.partnerCode).toLowerCase();
    if (!/^[a-z]{2,20}$/.test(partner)) return { error: 'The partner code is 2 to 20 lowercase letters, like cconcern.' };
    if (PLATFORM_CODES.includes(partner) || partner === 'off') return { error: `"${partner}" is already a network code; pick another partner code.` };
    return { args: { channel, partnerCode: partner, seriesFlow: 'PN' + n }, key: 'pn-' + partner, flow: 'PN' + n };
  }
  const src = clean(o.utmSource).toLowerCase();
  const med = clean(o.utmMedium).toLowerCase();
  if (!/^[a-z_]{2,20}$/.test(src)) return { error: 'Pick a source.' };
  const known = SOURCE_MEDIA[src];
  if (known ? !known.includes(med) : !ENTITY_MEDIA.includes(med)) return { error: known ? `Source ${src} takes ${known.join(', ')}.` : 'A partner or media code takes referral (partner) or print (media).' };
  const args = { utmSource: src, utmMedium: med };
  let flow = null;
  if (!((src === 'em' && med === 'email') || med === 'messaging')) {
    flow = PLATFORM_CODES.includes(src) ? src.toUpperCase() + n : src === 'direct_mail' ? 'DM' + n : src === 'off' ? 'OF' + n : (!known && med === 'referral') ? 'PN' + n : 'P' + n;
    args.seriesFlow = flow;
  }
  const term = clean(o.utmTerm).toLowerCase();
  if (term) {
    if (!/^[a-z0-9_]{1,50}$/.test(term)) return { error: 'utm_term is lowercase letters, digits and _ only.' };
    if (med === 'paid' || src === 'direct_mail') args.utmTerm = term;
  }
  if (o.generalForm && (family === 'OTD' || family === 'MD')) args.generalForm = true;
  return { args, key: `${src}-${med}${args.utmTerm ? '-' + args.utmTerm : ''}`, flow: flow || `${src}-${med}` };
}

// One whole generate_social_url call from a form (the "One link" tab).
function linkArgs(f = {}) {
  const family = clean(f.ctaFamilyCode).toUpperCase();
  if (!FAMILIES[family]) return { error: 'Pick what the link asks for: AA, OTD or MD.' };
  const assetType = family === 'AA' ? 'petition' : 'fundraising';
  const id = clean(assetType === 'petition' ? f.petitionId : f.fundraisingId).replace(/\D/g, '');
  if (!id) return { error: assetType === 'petition' ? 'Give the petition ID.' : 'Give the donation page (fundraising) ID.' };
  const list = clean(f.listCode).toUpperCase();
  if (!/^[A-Z]{2,3}_[A-Z]{2,3}$/.test(list)) return { error: 'Pick the list (country), like EN_GB.' };
  const topic = clean(f.topicCode).toUpperCase();
  if (!/^[A-Z]{2}$/.test(topic)) return { error: 'Pick the topic.' };
  const scope = clean(f.scopeCode).toUpperCase();
  if (!SCOPES[scope]) return { error: 'Pick the scope: LO, IN or GL.' };
  const title = clean(f.campaignTitle).replace(/\s+/g, ' ').slice(0, TITLE_MAX);
  if (!title) return { error: 'Give the campaign title.' };
  const out = outletArgs(f, { family });
  if (out.error) return out;
  const args = { ...out.args, assetType, ctaFamilyCode: family, listCode: list, topicCode: topic, scopeCode: scope, campaignTitle: title };
  if (assetType === 'petition') args.petitionId = Number(id); else args.fundraisingId = String(id);
  return { args, key: out.key, flow: out.flow };
}

// A pasted page: a petition, or a donation page (one-off, or monthly under /md/).
//   https://www.citizengo.org/pl-pl/fm/17684-...                 petition 17684
//   https://donate.citizengo.org/en-us/md/?fundraising_id=682    monthly page 682
// A page's locale as Copilot's list: en-gb -> EN_GB, pl -> PL_PL, vls-be -> VLS_BE.
const listOf = (loc) => { const l = clean(loc).toUpperCase(); return l.includes('-') ? l.replace(/-/g, '_') : `${l}_${l}`; };
const PETITION_PATH = /^\/([a-z]{2,3}(?:-[a-z]{2,3})?)\/([a-z]{2,3})\/(\d+)/i;
function parseDest(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(clean(url)) ? clean(url) : 'https://' + clean(url)); } catch (e) { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'donate.citizengo.org') {
    const id = u.searchParams.get('fundraising_id');
    if (!id || !/^\d+$/.test(id)) return null;
    const loc = u.pathname.match(/^\/([a-z]{2,3}(?:-[a-z]{2,3})?)\//i);
    return { family: /^\/[^/]+\/md(\/|$)/i.test(u.pathname) ? 'MD' : 'OTD', id, list: loc ? listOf(loc[1]) : null };
  }
  if (host === 'citizengo.org') {
    const m = u.pathname.match(PETITION_PATH);
    return m ? { family: 'AA', id: m[3], topic: m[2].toUpperCase(), list: listOf(m[1]) } : null;
  }
  return null;
}

// Copilot's email campaign names carry each country's donation page:
//   EN_GB-2026_12_01-FR_MD_YearEnd_2026-CJO-MD_CLS-GL-OT-718-L1-MQR9B-567169
//   list  date       title              owner fam_type scope topic id flow series iterable
function parseCampaignName(name) {
  const p = clean(name).split('-');
  if (p.length < 9 || !/^[A-Z]{2,3}_[A-Z]{2,3}$/.test(p[0]) || !/^\d+$/.test(p[7] || '')) return null;
  const [family, type] = String(p[4] || '').split('_');
  return { list: p[0], date: p[1], title: p[2], owner: p[3], family, type: type || null, scope: p[5], topic: p[6], id: p[7], flow: p[8] || null };
}

// Every country's version of a petition. Copilot gives each language its own
// petition. Their internal titles and scopes often differ by country
// [3 Dec 2026, Netflix "The Body": "Netflix_Cancel_The_Body" LO in EN_GB, IN
// elsewhere, "PL_Netflix_Cancel_The_Body", "Netflix_Schrap_The_Body",
// "Netflix_TheBody"], so a title counts when its words mostly match the
// seed's, it was made within ~5 months of it and it is not a TEST_ copy.
// Per list: exact title and scope first, then exact title, then the closest
// title; newest wins a tie. The seed keeps its own list.
const TITLE_STOP = new Set(['the', 'and', 'for', 'del', 'les', 'des', 'der', 'die', 'das', 'het', 'een', 'una', 'uno', 'por', 'para', 'con', 'test']);
const titleWords = (t) => clean(t).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !TITLE_STOP.has(w));
function titleMatch(a, b) {
  if (normTitle(a) === normTitle(b)) return 1;
  const A = new Set(titleWords(a)), Bw = new Set(titleWords(b));
  if (!A.size || !Bw.size) return 0;
  let both = 0;
  for (const w of A) if (Bw.has(w)) both++;
  return both / Math.min(A.size, Bw.size);
}
const isTest = (t) => /^\s*test[\s_-]/i.test(clean(t));
const FAMILY_DAYS = 150;
// Words to search Copilot for besides the full title: the longest ones.
const searchWords = (t) => [...new Set(titleWords(t))].filter((w) => !/^\d+$/.test(w)).sort((a, b) => b.length - a.length).slice(0, 3);
function petitionFamily(seed, found = [], refs) {
  // Titles to compare with: the seed's, then the family's commonest one, so
  // a seed with an odd title ("Netflix_Schrap_The_Body") still finds them all.
  refs = refs || [seed.title];
  const scope = seed.scope && seed.scope.code;
  const at = Date.parse(seed.createdAt);
  const rank = (p) => {
    if (p === seed) return 9;
    if (!p || !p.list || (isTest(p.title) && !isTest(seed.title))) return 0;
    if (at && Date.parse(p.createdAt) && Math.abs(Date.parse(p.createdAt) - at) > FAMILY_DAYS * 864e5) return 0;
    const m = Math.max(...refs.map((t) => titleMatch(t, p.title)));
    if (m < 0.6) return 0;
    return m === 1 ? ((p.scope && p.scope.code) === scope ? 3 : 2) : 1 + m / 2;
  };
  const best = new Map();
  for (const p of [seed, ...found]) {
    const r = rank(p);
    if (!r) continue;
    const have = best.get(p.list.code);
    if (!have || r > have.r || (r === have.r && have.p !== seed && String(p.createdAt) > String(have.p.createdAt))) best.set(p.list.code, { p, r });
  }
  const rows = [...best.values()].map((x) => x.p);
  const countries = rows.map((p) => ({ list: p.list.code, name: p.list.displayName || p.list.code, id: String(p.petitionId), topic: (p.topic && p.topic.code) || 'OT', scope: (p.scope && p.scope.code) || 'GL' }))
    .sort((a, b) => a.list.localeCompare(b.list));
  // The series' own title and scope: the ones most countries share, so the
  // same series opens whichever country's petition is given.
  const most = (vals) => { const n = new Map(); for (const v of vals) n.set(v, (n.get(v) || 0) + 1); return [...n.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))[0][0]; };
  countries.title = most(rows.map((p) => clean(p.title)));
  countries.scope = most(countries.map((c) => c.scope));
  // A country found by a close (not exact) title says so, to be checked.
  const byList = new Map(rows.map((p) => [p.list.code, p]));
  for (const c of countries) { const t = clean(byList.get(c.list).title); if (normTitle(t) !== normTitle(countries.title)) { c.title = t; c.close = true; } }
  if (!refs.some((t) => normTitle(t) === normTitle(countries.title))) return petitionFamily(seed, found, [...refs, countries.title]);
  return countries;
}

// Every country's version of a donation page, from the email campaigns made
// for it: the seed id's campaigns give the internal title; every campaign with
// that title and family gives one page per list (live before test, newest first).
function donationFamily(seedId, family, campaigns = []) {
  const rows = campaigns.map((c) => ({ c, n: parseCampaignName(c.marketoName || c.displayName) })).filter((x) => x.n && x.n.family === family);
  const seeds = rows.filter((x) => x.n.id === String(seedId));
  if (!seeds.length) return { title: null, countries: [] };
  const seed = seeds[0];
  const title = seed.n.title.toLowerCase();
  const rank = (x) => `${x.c.isTest ? 0 : 1}${x.c.status === 'superseded' ? 0 : 1}${x.c.createdAt || ''}`;
  const best = new Map();
  for (const x of rows) {
    if (x.n.title.toLowerCase() !== title) continue;
    const have = best.get(x.n.list);
    if (!have || rank(x) > rank(have)) best.set(x.n.list, x);
  }
  best.set(seed.n.list, seed);
  return { title: seed.n.title, label: seed.c.campaignTitle || seed.n.title, scope: seed.n.scope, topic: seed.n.topic,
    countries: [...best.values()].map((x) => ({ list: x.n.list, name: x.n.list, id: x.n.id, topic: x.n.topic, scope: x.n.scope })).sort((a, b) => a.list.localeCompare(b.list)) };
}

// One global series' key: what it asks for, the internal title and scope.
const seriesKey = (family, title, scope) => `${family}:${clean(title)}:${clean(scope || 'GL').toUpperCase()}`.slice(0, 120);

// A post's links for many countries: country x outlet. numbers overrides the
// post number for one country and outlet ({"EN_GB|fb": 2}), as the in-use
// check picks the next free number per country.
function plan({ family, post, countries = [], outlets = [], numbers = {} }) {
  const title = clean(post).replace(/\s+/g, ' ').slice(0, TITLE_MAX);
  if (!title) return { error: 'Give the post a name (it becomes the campaign title).' };
  if (!FAMILIES[family]) return { error: 'Unknown family.' };
  const outs = [];
  for (const o of outlets) { const r = outletArgs(o, { family }); if (r.error) return { error: r.error }; if (!outs.some((x) => x.key === r.key && x.flow === r.flow)) outs.push({ ...r, src: o }); }
  if (!outs.length) return { error: 'Pick at least one network or channel.' };
  const links = [];
  for (const c of countries) {
    if (!c || !c.id || !c.list) continue;
    for (const o0 of outs) {
      const n = numbers && numbers[`${c.list}|${o0.key}`];
      const o = n && o0.flow && /\d$/.test(o0.flow) ? { ...outletArgs({ ...o0.src, flow: n }, { family }), src: o0.src } : o0;
      const args = { ...o.args, assetType: family === 'AA' ? 'petition' : 'fundraising', ctaFamilyCode: family, listCode: c.list, topicCode: c.topic || 'OT', scopeCode: c.scope || 'GL', campaignTitle: title };
      if (family === 'AA') args.petitionId = Number(c.id); else args.fundraisingId = String(c.id);
      links.push({ list: c.list, id: String(c.id), outlet: o.key, flow: o.flow, args });
    }
  }
  return { title, outlets: outs.map((o) => ({ key: o.key, flow: o.flow })), links };
}

// Any tracked-link code, in any case:
//   en_gb-2026_12_01-ye2026_sm_victories_carousel-cjo-md_na-gl-ot-718-fb1
function parseCode(code) {
  const p = clean(code).split('-');
  const list = String(p[0] || '').toUpperCase();
  if (p.length < 9 || !/^[A-Z]{2,3}_[A-Z]{2,3}$/.test(list) || !/^\d+$/.test(p[7] || '')) return null;
  const m = String(p[8] || '').toUpperCase().match(/^([A-Z]+)(\d{1,2})$/);
  if (!m) return null;
  return { list, date: p[1], title: p[2], owner: String(p[3] || '').toUpperCase(), family: String(p[4] || '').split('_')[0].toUpperCase(), id: p[7], prefix: m[1], n: Number(m[2]) };
}
const normTitle = (t) => clean(t).toLowerCase().replace(/[^a-z0-9]+/g, '');

// The in-use check. used: codes already out there (parsed, with who/when and
// sign-ups). For each planned link: free, same (this post already has it, so
// Copilot hands back the same link), bumped (moved to the next free number)
// or used (a fixed number another post already has).
function checkNumbers(planned, used = [], { auto = true } = {}) {
  const taken = new Map(); // LIST|ID|PREFIX -> Map(n -> [code info])
  for (const u of used) {
    if (!u) continue;
    const k = `${u.list}|${u.id}|${u.prefix}`;
    if (!taken.has(k)) taken.set(k, new Map());
    const m = taken.get(k);
    if (!m.has(u.n)) m.set(u.n, []);
    m.get(u.n).push(u);
  }
  const me = normTitle(planned.title);
  const numbers = {};
  const cells = planned.links.map((l) => {
    const fm = String(l.flow || '').match(/^([A-Z]+)(\d{1,2})$/);
    if (!fm) return { list: l.list, outlet: l.outlet, flow: l.flow, status: 'free' };
    const [, prefix, n0] = fm;
    const m = taken.get(`${l.list}|${l.id}|${prefix}`) || new Map();
    const other = (n) => (m.get(n) || []).filter((u) => normTitle(u.title) !== me);
    const same = (n) => (m.get(n) || []).some((u) => normTitle(u.title) === me);
    const want = Number(n0);
    const info = (n) => { const u = other(n)[0]; return u ? { title: u.title, owner: u.owner, date: u.date, signatures: u.signatures || 0 } : null; };
    // This post already has a number here: keep it.
    const NUMS = Array.from({ length: MAX_POST }, (_, i) => i + 1);
    const mine = NUMS.find((n) => same(n));
    if (auto && mine) { if (mine !== want) numbers[`${l.list}|${l.outlet}`] = mine; return { list: l.list, outlet: l.outlet, flow: prefix + mine, status: 'same' }; }
    if (!other(want).length) return { list: l.list, outlet: l.outlet, flow: l.flow, status: same(want) ? 'same' : 'free' };
    if (!auto) return { list: l.list, outlet: l.outlet, flow: l.flow, status: 'used', by: info(want) };
    const free = NUMS.find((n) => n > want && !other(n).length) || NUMS.find((n) => !other(n).length);
    if (!free) return { list: l.list, outlet: l.outlet, flow: l.flow, status: 'full', by: info(want) };
    numbers[`${l.list}|${l.outlet}`] = free;
    return { list: l.list, outlet: l.outlet, flow: prefix + free, status: 'bumped', was: l.flow, by: info(want) };
  });
  return { cells, numbers };
}

// Ask Copilot for each planned link, a few at a time.
async function make(planned, { token, store, fetchImpl = fetch, call = copilot.call, limit = 5 } = {}) {
  const out = planned.links.map((l) => ({ ...l }));
  const todo = out.filter((l) => l.args);
  let i = 0;
  async function worker() {
    while (i < todo.length) {
      const o = todo[i++];
      try {
        const r = await call(store, 'generate_social_url', o.args, { fetchImpl, token, timeoutMs: 15000 }) || {};
        const link = r.link && typeof r.link === 'object' ? r.link : r; // source way answers {link, qr}
        if (!link.shortUrl) throw new Error('Copilot gave no short link');
        Object.assign(o, { short: link.shortUrl, long: link.fullUrl || null, code: r.campaignName || link.campaignName || null, reused: !!(r.reused || link.reused), linkId: (link.linkId || r.linkId) ? String(link.linkId || r.linkId) : null });
        if (r.qr && r.qr.shortUrl) o.qr = r.qr.shortUrl;
      } catch (e) { o.error = String(e.message || e).replace(/^Copilot generate_social_url: /, '').slice(0, 300); }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, todo.length) }, worker));
  return out.map(({ args, ...rest }) => rest);
}

// New links into a post's saved ones: a short link wins over an error, and an
// old short link stays if a retry failed.
const linkKey = (l) => `${l.list}|${l.outlet}|${l.flow}`;
function mergeLinks(old = [], fresh = []) {
  const m = new Map(old.map((l) => [linkKey(l), l]));
  for (const l of fresh) { const o = m.get(linkKey(l)); if (!o || l.short || !o.short) m.set(linkKey(l), l); }
  return [...m.values()];
}
function mergeOutlets(old = [], fresh = []) {
  const out = [...old];
  for (const o of fresh) if (!out.some((x) => x.key === o.key)) out.push(o);
  return out;
}

// The grid: countries x posts. Each cell is the post's saved links for that
// country, plus what's missing (an outlet the post used with no link there).
function grid({ countries = [], lists = [], batches = [] }) {
  const posts = batches.map((b) => ({ id: b.id, post: b.post, outlets: (b.settings && b.settings.outlets) || [], made_by: b.made_by, at: b.created_at, links: b.links || [] }));
  const rows = countries.map((c) => ({ ...c, cells: posts.map((p) => {
    const links = p.links.filter((l) => l.list === c.list);
    return { links: links.filter((l) => l.short), errors: links.filter((l) => !l.short && l.error).map((l) => `${l.flow}: ${l.error}`),
      missing: p.outlets.filter((o) => !links.some((l) => l.outlet === o.key && l.short)).map((o) => o.flow) };
  }) }));
  const have = new Set(countries.map((c) => c.list));
  return {
    posts: posts.map((p, i) => ({ id: p.id, post: p.post, outlets: p.outlets, made_by: p.made_by, at: p.at, made: p.links.filter((l) => l.short).length, gaps: rows.filter((r) => r.cells[i].missing.length).length })),
    rows,
    no_page: lists.filter((l) => l.isActive !== false && !have.has(l.code)).map((l) => ({ list: l.code, name: l.displayName || l.code })),
  };
}

const newId = () => 'b' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');

module.exports = { MAX_POST, parseCode, normTitle, checkNumbers, PLATFORMS, PLATFORM_CODES, FAMILIES, SCOPES, SOURCE_MEDIA, ENTITY_MEDIA, MAX_LINKS, TITLE_MAX, outletArgs, linkArgs, parseDest, parseCampaignName,
  petitionFamily, titleMatch, searchWords, donationFamily, seriesKey, plan, make, mergeLinks, mergeOutlets, grid, newId };
