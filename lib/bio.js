'use strict';
// Link in bio [Phase 3, chosen 2 Nov 2026; "Classic" style and parity
// features 2 Nov]: one public page per country team, for the Instagram and X
// bio. Only that country's team edits it (engine_bio tool). It fills itself
// with the petitions the team's posts linked to recently, newest first;
// people can reorder, pin, feature, section, close, mark won, remove, retitle,
// date, add a countdown and add links. Every petition button goes out as a
// Campaign Copilot link marked BIO (lib/tracked.js), so signatures from the
// bio are attributed in Looker like any other link. Page views (by where the
// visitor came from, ?s=ig|x|fb|tt|qr|wa) and clicks are counted by the
// page's own redirect, no cookies.
//
// Petition totals come from the Bluebook (Looker), and closed or won hints
// from each campaign's Asana project, both pulled nightly on the Mini into
// petition_status (scripts/link-signatures-mini.sh). A petition with no
// signatures in the Bluebook for 14 days drops off by itself; one whose
// Asana project is complete or archived, or whose evaluation task is done,
// counts as closed. Won is always a person's call.
//
// Pure functions here; storage and the Copilot calls live in the engine_bio
// tool and api/bio.js.

const L = require('./links');

const AUTO_DAYS = 30;
const AUTO_MAX = 6;
const ITEMS_MAX = 24;
const TITLE_MAX = 100;
const SHOW_MAX = 5; // petitions shown in a section before "More petitions"
const WIN_DAYS = 30;
const QUIET_DAYS = 14;
const GRID_MAX = 9;
const SLUG = /^[a-z0-9][a-z0-9-]{1,30}$/;
const SECTIONS = ['Act now', 'Pray with us', 'Get involved', 'In the news', 'More'];
const NEWS = 'In the news';
// Custom links [1 Dec 2026, Chris, look B]: what a link that isn't a
// petition is. A Give link becomes the green appeal banner under the top
// card, news goes in a headline list, events and others are rows.
const KINDS = ['give', 'news', 'event', 'other'];
const NEWS_HOSTS = /(^|\.)(bbc\.co\.uk|bbc\.com|telegraph\.co\.uk|thetimes\.(co\.uk|com)|theguardian\.com|independent\.co\.uk|dailymail\.co\.uk|express\.co\.uk|mirror\.co\.uk|thesun\.co\.uk|spectator\.co\.uk|gbnews\.(com|uk)|news\.sky\.com|standard\.co\.uk|scotsman\.com|heraldscotland\.com|belfasttelegraph\.co\.uk|newsletter\.co\.uk|irishnews\.com|christiantoday\.com|catholicherald\.co\.uk|catholicnewsagency\.com|premierchristian\.news|christian\.org\.uk|reuters\.com|apnews\.com|cnn\.com|foxnews\.com|politico\.(eu|com)|unherd\.com|conservativewoman\.co\.uk|lifesitenews\.com|newsweek\.com|nytimes\.com|washingtonpost\.com)$/i;
const GIVE_HOSTS = /(^|\.)(justgiving\.com|donorbox\.org|gofundme\.com|paypal\.com|paypal\.me|givewp\.com|stripe\.com)$/i;
// A first guess from the address alone; people change it in the desk.
function guessKind(url) {
  let u;
  try { u = new URL(url); } catch (e) { return 'other'; }
  const h = u.hostname.replace(/^www\./, '').toLowerCase(), path = u.pathname.toLowerCase();
  if (GIVE_HOSTS.test(h) || (/(^|\.)citizengo\.org$/.test(h) && /donat|\/give|\/dona|\/appeal|\/support-us|\/spenden|\/donner/.test(path))) return 'give';
  if (NEWS_HOSTS.test(h) || /(^|\.)news\./.test(h) || /\/(news|article|articles|story)\//.test(path)) return 'news';
  return 'other';
}
// "citizengo.org", "The Telegraph": the site's name, else its address.
const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
const WINS = 'Recent wins';
const SOURCES = { ig: 'Instagram', x: 'X', fb: 'Facebook', tt: 'TikTok', qr: 'QR code', wa: 'WhatsApp' };
// Where a visitor's country sends them on the global link (team ids).
const COUNTRY_TEAM = { GB: 'uk', UK: 'uk' };

const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const day = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : null);
const httpsUrl = (u, n = 500) => (/^https:\/\/[^\s"'<>]+$/i.test(String(u || '').trim()) ? String(u).trim().slice(0, n) : null);
const fmt = (n) => Number(n || 0).toLocaleString('en-GB');

// "19691-sacked-for-being--pro-life---send-anita-your-support" → "Sacked for being pro life send anita your support"
function titleFromUrl(url) {
  try {
    const m = new URL(url).pathname.match(/\/\d+-([^/?#]+)/);
    if (!m) return null;
    const t = decodeURIComponent(m[1]).replace(/-+/g, ' ').trim();
    return t ? clip(t[0].toUpperCase() + t.slice(1), TITLE_MAX) : null;
  } catch (e) { return null; }
}

// Titles [12 Nov 2026, L1]. A page's own title, without the site's name.
function pageTitle(t) {
  const v = String(t || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/\s*[|\-–—]\s*CitizenGO(\.org)?\s*$/i, '').replace(/^CitizenGO(\.org)?\s*[|\-–—:]\s*/i, '').trim();
  return v && !/^citizengo(\.org)?$/i.test(v) ? clip(v, TITLE_MAX) : null;
}
// "EN_GB - Tell Andy Burnham: Rule Out UK Rejoining the EU  - 10/2026" → the title.
function asanaTitle(name) {
  const v = String(name || '').replace(/^\s*[A-Z]{2}_[A-Z]{2}\s*[-–]\s*/, '').replace(/\s*[-–]\s*\d{1,2}\/\d{4}\s*$/, '').replace(/\s+/g, ' ').trim();
  return v && v !== String(name || '').trim() ? clip(v, TITLE_MAX) : null;
}
// A title that shouldn't go on the page: a placeholder, an internal working
// name, or words lifted from the address (all lower case).
function badTitle(t) {
  const v = String(t || '').trim();
  if (!v || /^(petition|link)( \d+)?$/i.test(v) || /^citizengo$/i.test(v)) return 'placeholder';
  if (/\b(petition launch|launch post|EN_[A-Z]{2}|draft|test post)\b/i.test(v)) return 'internal';
  const words = v.split(/\s+/);
  if (words.length >= 4 && words.slice(1).every((w) => w === w.toLowerCase()) && /\b(eu|uk|nhs|bbc|mp|mps|[a-z]+ham|london|scotland|england)\b/.test(v)) return 'lower';
  return null;
}
// Long titles are shortened at a word, not mid-word.
// A button title from the first sentence of our own post about a petition,
// when nothing better exists: emoji, hashtags and links dropped.
function titleFromText(text) {
  const first = String(text || '').split(/\n/).map((l) => l.trim()).find((l) => /[A-Za-z]{3}/.test(l)) || '';
  const v = first.replace(/https?:\/\/\S+/g, '').replace(/#\w+/g, '').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}\u{1F1E6}-\u{1F1FF}👇👉]/gu, '').replace(/\s+/g, ' ').trim();
  if (v.length < 12) return null;
  if (v.length <= 90) return v;
  const s = v.match(/^(.{20,90}?[.!?])(\s|$)/);
  return s ? s[1] : shortTitle(v, 90);
}
function shortTitle(t, n = 72) {
  const v = String(t || '').trim();
  if (v.length <= n) return v;
  const cut = v.slice(0, n - 1);
  const at = cut.lastIndexOf(' ');
  return (at > n * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:\-–]+$/, '') + '…';
}

// Short titles [12 Nov 2026, Chris]: a button reads best under about 60
// characters. A long title keeps its first part when it has one ("Stop X -
// Protect Y: Z" becomes "Stop X"), else it is cut at a word.
const SHORT_MAX = 60;
function shortName(t, n = SHORT_MAX) {
  const v = String(t || '').replace(/\s+/g, ' ').trim();
  if (v.length <= n) return v;
  for (const sep of [' - ', ' – ', ' — ', ' | ', ': ']) {
    const at = v.indexOf(sep);
    if (at >= 15 && at <= n) return v.slice(0, at).trim();
  }
  return shortTitle(v, n);
}

// The bare petition link (no tracking parameters), so the same petition
// shared from three accounts is one button.
function cleanPetitionUrl(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)citizengo\.org$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/([a-z]{2,3}(?:-[a-z]{2,3})?)\/([a-z]{2,3})\/(\d+)/i);
    return m ? `https://citizengo.org/${m[1].toLowerCase()}/${m[2].toLowerCase()}/${m[3]}` : null;
  } catch (e) { return null; }
}

// Which link_posts rows belong to a team: Facebook by Page id, Instagram by
// IG user id, X by handle.
function teamMatcher(accounts) {
  const ids = new Set(), handles = new Set();
  for (const a of accounts || []) {
    if (a.page_id) ids.add(String(a.page_id));
    if (a.ig_id) ids.add(String(a.ig_id));
    if (a.handle) handles.add('@' + String(a.handle).toLowerCase());
  }
  return (r) => ids.has(String(r.account_id)) || handles.has(String(r.account_label || '').toLowerCase());
}

// Recent campaigns: petitions the team linked to in the last AUTO_DAYS,
// newest first, one per petition. titles: petition id → title from the
// team's engine posts (better than the URL's words). lead: a petition a post
// asked to put in the bio when it went out (it comes first, even if the
// collection hasn't seen the post yet).
function autoItems(rows, { accounts, titles = {}, now = Date.now(), days = AUTO_DAYS, max = AUTO_MAX, lead = null, launches = [] } = {}) {
  const matches = teamMatcher(accounts);
  // Campaigns launched by email to the team's lists count as the team's own
  // (they come with no account): see launchesFor.
  const mine = (r) => !!r.launch || matches(r);
  rows = (rows || []).concat(launches || []);
  const since = now - days * 864e5;
  const seen = new Map();
  if (lead && lead.url && cleanPetitionUrl(lead.url)) {
    const id = String(lead.petition_id || L.petitionIdOf(lead.url));
    seen.set(id, { id: 'p' + id, petition_id: id, url: cleanPetitionUrl(lead.url), title: clip(titles[id] || lead.title, TITLE_MAX) || titleFromUrl(lead.url) || `Petition ${id}`, last_posted: lead.at, posts: 1, auto: true, lead: true });
  }
  for (const r of (rows || []).slice().sort((a, b) => String(b.posted_at).localeCompare(String(a.posted_at)))) {
    if (!mine(r) || Date.parse(r.posted_at) < since) continue;
    const url = cleanPetitionUrl(r.full_url || r.url);
    if (!url) continue;
    const id = String(r.petition_id || L.petitionIdOf(url) || url.split('/').pop());
    const prev = seen.get(id);
    if (prev) { prev.posts++; continue; }
    if (seen.size >= max) continue;
    seen.set(id, { id: 'p' + id, petition_id: id, url, title: clip(titles[id], TITLE_MAX) || titleFromUrl(r.full_url || r.url) || clip(r.title, TITLE_MAX) || `Petition ${id}`, last_posted: r.posted_at, posts: 1, auto: true, ...(r.launch ? { launched: true } : {}) });
  }
  return [...seen.values()];
}

// New campaigns from the email launch [17 Dec 2026, Chris: "This should be
// auto updating with the most recently shared campaigns - where's the embryo
// one?"]. The page used to learn of a campaign only from our collected
// Facebook, Instagram and X posts, so when the Meta collection stopped (14
// Dec) a campaign launched the next day never appeared. Every campaign is
// launched by email first, and the Mini's nightly Looker pull
// (scripts/load-email-campaigns.js, engine_cache 'email:campaigns') already
// lists each petition emailed to each list with its codes. A petition whose
// launch email (its L1 code) to one of the team's lists is dated in the last
// AUTO_DAYS and that brought at least LAUNCH_MIN signatures from email is a
// new campaign of that team: it joins the recent campaigns as if posted on
// its launch day, so it shows even with no social post collected. Old
// campaigns emailed again (relaunches, retargeting) don't come in this way.
const LAUNCH_MIN = 50;
// Lists of teams the country config leaves out (the UK and Scotland drafts
// run separately, so config/countries.json skips them).
const BIO_LISTS = { uk: ['en_gb'] };
// Lists whose petitions live on another site (HazteOir) can't be linked here.
const OFF_SITE = new Set(['es_ho']);
function listsFor(teamId, cfg) {
  const t = (cfg && cfg.teams && cfg.teams[teamId]) || {};
  return ((t.lists && t.lists.length ? t.lists : BIO_LISTS[teamId]) || []).map((l) => String(l).toLowerCase()).filter((l) => !OFF_SITE.has(l));
}
// The petition page's language part for a list: the one the team's own posts
// use, else the list's own (en_gb → en-gb; the site takes pl-pl and pl alike).
function localeFor(list, seen = {}) {
  return seen[list] || String(list).replace('_', '-');
}
// "en_gb-2026_12_15-embryo_14_day_limit-cjo-aa_na-lo-lf-20195-l1-…" →
// { day: '2026-12-15', type: 'lf', name: 'Embryo 14 day limit' }.
function codeParts(code) {
  const c = String(code || '').toLowerCase();
  const d = c.match(/^[a-z]{2,4}_[a-z]{2,4}-(\d{4})[_-](\d{2})[_-](\d{2})-/);
  const t = c.match(/-(?:lo|gl|in)-([a-z]{2})-(\d{4,6})(?:-|$)/);
  const n = c.match(/^[a-z]{2,4}_[a-z]{2,4}-\d{4}[_-]\d{2}[_-]\d{2}-([a-z0-9_]+)-/);
  const name = n ? n[1].replace(/_+/g, ' ').trim() : '';
  return { day: d ? `${d[1]}-${d[2]}-${d[3]}` : null, type: t ? t[1] : null, id: t ? t[2] : null, l1: t ? new RegExp(`-${t[2]}-l1(?:-|$)`).test(c) : false, name: name ? name[0].toUpperCase() + name.slice(1) : null };
}
function launchesFor(items, { lists = [], locales = {}, now = Date.now(), days = AUTO_DAYS, min = LAUNCH_MIN } = {}) {
  const want = new Set(lists), since = new Date(now - days * 864e5).toISOString().slice(0, 10), today = new Date(now).toISOString().slice(0, 10);
  const out = [];
  for (const e of items || []) {
    const list = String(e.list || '').toLowerCase(), pid = String(e.petition_id || '').replace(/\D/g, '');
    if (!want.has(list) || !pid || (Number(e.signatures) || 0) < min) continue;
    // The launch: the petition's own first email (an L1 code), dated in the window.
    const first = (e.codes || []).map(codeParts).filter((p) => p.day && p.type && p.id === pid && p.l1).sort((a, b) => a.day.localeCompare(b.day))[0];
    if (!first || first.day < since || first.day > today) continue;
    out.push({ launch: true, list, petition_id: pid, url: `https://citizengo.org/${localeFor(list, locales)}/${first.type}/${pid}`, posted_at: `${first.day}T07:00:00Z`, title: first.name });
  }
  return out;
}
// Which language part the team's own posts use on citizengo.org, per list
// (by the petition's code, else the first one seen).
function localesSeen(rows, mine) {
  const out = {};
  for (const r of rows || []) {
    if (!mine(r)) continue;
    const u = cleanPetitionUrl(r.full_url || r.url);
    const m = u && u.match(/^https:\/\/citizengo\.org\/([a-z-]+)\//);
    if (!m) continue;
    const list = m[1].includes('-') ? m[1].replace('-', '_') : `${m[1]}_${m[1]}`;
    if (!out[list]) out[list] = m[1];
  }
  return out;
}

// The petition a post asked to put in the bio: the newest posted (or handed
// off) post going
// to Instagram, with "Change the Instagram link in bio" left ticked and a
// petition to act on, in the last AUTO_DAYS.
function leadFromPosts(posts, { now = Date.now(), days = AUTO_DAYS } = {}) {
  const since = now - days * 864e5;
  let best = null;
  for (const p of posts || []) {
    const doc = p.doc || {}, posting = doc.posting || {}, action = doc.action || {};
    // Posted, or (since posting moved to Asana, 8 Nov) handed off and its
    // time has come [12 Nov 2026, L9]: the person posting it may not close
    // the task for hours.
    const handed = p.status === 'scheduled' && posting.handoff && Date.parse(p.post_at || '') <= now;
    if ((p.status !== 'posted' && !handed) || posting.link_in_bio === false || !action.url || !cleanPetitionUrl(action.url)) continue;
    if (!(posting.destinations || []).some((k) => /(^|-)ig\d*$|instagram/i.test(String(k)))) continue;
    const at = (doc.posted && doc.posted.at) || p.post_at || p.updated_at;
    if (!at || Date.parse(at) < since || Date.parse(at) > now) continue;
    if (!best || String(at) > String(best.at)) best = { url: action.url, petition_id: action.petitionId || L.petitionIdOf(action.url), title: action.title || p.title, at };
  }
  return best;
}

// A saved item, checked: what people may set on a button.
function cleanItem(i) {
  const url = httpsUrl(i.url);
  if (!url) return null;
  const id = String(i.id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'l' + Math.random().toString(36).slice(2, 8);
  const section = SECTIONS.includes(i.section) ? i.section : null;
  return {
    id, url, title: clip(i.title, TITLE_MAX) || 'Link',
    petition_id: String(i.petition_id || (cleanPetitionUrl(url) && L.petitionIdOf(url)) || '').replace(/\D/g, '').slice(0, 12) || null,
    pinned: !!i.pinned, featured: !!i.featured, hidden: !!(i.hidden || i.removed),
    closed: !!i.closed, won: !!i.won, won_at: i.won ? day(i.won_at) : null,
    starts: day(i.starts), ends: day(i.ends), auto: !!i.auto, section,
    cd_date: day(i.cd_date), cd_label: clip(i.cd_label, 40) || null,
    image: httpsUrl(i.image), retitled: !!i.retitled,
    title_src: ['page', 'asana', 'post', 'text', 'url', 'id'].includes(i.title_src) ? i.title_src : null,
    tracked: httpsUrl(i.tracked), code: i.code ? String(i.code).slice(0, 160) : null,
    ...(kindOk(i) ? { kind: i.kind } : {}), blurb: clip(i.blurb, 140) || null, added: day(i.added), site: clip(i.site, 40) || null, pub: day(i.pub),
  };
}
const kindOk = (i) => KINDS.includes(i.kind) && !(i.petition_id || (cleanPetitionUrl(i.url || '') && L.petitionIdOf(i.url)));

const SETTINGS_DEFAULT = { donate_url: null, emails_url: null, whatsapp_url: null, grid: true, socials: true, totals: true, quiet: true };
function cleanSettings(s = {}) {
  const b = (k) => (s[k] === undefined ? SETTINGS_DEFAULT[k] : s[k] !== false);
  return { donate_url: httpsUrl(s.donate_url), emails_url: httpsUrl(s.emails_url), whatsapp_url: httpsUrl(s.whatsapp_url), grid: b('grid'), socials: b('socials'), totals: b('totals'), quiet: b('quiet'), bio_line: clip(s.bio_line, 160) || null };
}

function checkSettings(s) {
  const slug = String(s.slug || '').toLowerCase();
  if (!SLUG.test(slug)) return { error: 'The page address can use lower-case letters, numbers and dashes, 2 to 31 characters.' };
  return { slug, title: clip(s.title, 60) || 'CitizenGO', intro: clip(s.intro, 160), auto: s.auto !== false, settings: cleanSettings(s.settings || {}) };
}

// Why a petition is off the page by itself, from petition_status
// (Bluebook totals and Asana): 'asana' (campaign closed in Asana), 'quiet'
// (no signatures in 14 days) or null.
function autoClosed(st, { quiet = true } = {}) {
  if (!st) return null;
  if (st.asana_closed) return 'asana';
  if (quiet && st.total > 0 && st.last14 === 0) return 'quiet';
  return null;
}

// The buttons as the page shows them, in order: pinned first, then (if auto
// is on) recent campaigns not already saved, newest first, then the other
// saved buttons in the order people put them. Each comes with its section
// and, if it isn't shown, why. A saved item with the same petition as an
// auto one replaces it (so a retitle, move or remove sticks).
function resolve(bio, auto, { now = Date.now(), status = {} } = {}) {
  const today = new Date(now).toISOString().slice(0, 10);
  const settings = cleanSettings(bio.settings || {});
  const seenPet = new Set();
  const saved = (bio.items || []).map(cleanItem).filter(Boolean).filter((i) => !i.petition_id || (seenPet.has(i.petition_id) ? false : seenPet.add(i.petition_id)));
  const savedPet = new Set(saved.map((i) => i.petition_id).filter(Boolean));
  // New campaigns: the one a post asked for first, then the most signed in
  // the last 14 days, then the newest.
  const l14 = (a) => (status[a.petition_id] && Number(status[a.petition_id].last14)) || 0;
  const fresh = bio.auto === false ? [] : (auto || []).filter((a) => !savedPet.has(a.petition_id)).map((a) => ({ ...cleanItem(a), lead: !!a.lead, last_posted: a.last_posted })).filter((a) => a.id)
    .sort((a, b) => (b.lead - a.lead) || (l14(b) - l14(a)) || String(b.last_posted || '').localeCompare(String(a.last_posted || '')));
  const winFrom = new Date(now - WIN_DAYS * 864e5).toISOString().slice(0, 10);
  const why = (i) => {
    if (i.hidden) return 'removed';
    if (i.won) return i.won_at && i.won_at < winFrom ? 'won_old' : null;
    if (i.closed) return 'closed';
    if (i.starts && i.starts > today) return 'not_yet';
    if (i.ends && i.ends < today) return 'ended';
    if (i.petition_id && !i.pinned && !i.featured) { const a = autoClosed(status[i.petition_id], settings); if (a) return a; }
    return null;
  };
  const sectionOf = (i) => (i.won ? WINS : i.section || (i.petition_id ? SECTIONS[0] : i.kind === 'news' ? NEWS : SECTIONS[2]));
  const pinned = saved.filter((i) => i.pinned);
  const rest = saved.filter((i) => !i.pinned);
  const all = pinned.concat(fresh, rest).map((i) => ({ ...i, section: sectionOf(i), why: why(i) }));
  return { shown: all.filter((i) => !i.why).slice(0, ITEMS_MAX), all, today, settings };
}

// The big card at the top: the featured petition, else the one a post asked
// for, else the newest petition in Act now.
// The top card [12 Nov 2026, Chris, N1a]: the one chosen in the desk, else
// the petition with most signatures in the last 14 days, else the one a
// post asked for, else the first in Act now.
function pickHero(shown, status = {}) {
  const pets = shown.filter((i) => i.petition_id && !i.won);
  const busy = (i) => Number(status[String(i.petition_id)] && status[String(i.petition_id)].last14) || 0;
  const busiest = pets.filter((i) => busy(i) > 0).sort((a, b) => busy(b) - busy(a))[0];
  return pets.find((i) => i.featured) || busiest || pets.find((i) => i.lead) || pets.find((i) => i.section === SECTIONS[0]) || null;
}
function heroWhy(hero, status = {}) {
  if (!hero) return null;
  if (hero.featured) return 'chosen';
  const n = Number(status[String(hero.petition_id)] && status[String(hero.petition_id)].last14) || 0;
  return n > 0 ? 'busiest' : hero.lead ? 'post' : 'first';
}

// Round numbers worth a "Just passed" tag [N2]: 1,000, 5,000, 10,000,
// 25,000, 50,000, then every 10,000 to 100,000, then every 100,000.
function markOf(n) {
  const v = Number(n) || 0;
  if (v >= 100000) return Math.floor(v / 100000) * 100000;
  if (v >= 50000) return Math.floor(v / 10000) * 10000;
  return [25000, 10000, 5000, 1000].find((m) => v >= m) || 0;
}
// A petition's tag [12 Nov 2026, Chris, N2b]: "Just passed" for 2 days
// after a round number, else "New" for 7 days after it started.
function tagOf(st, now = Date.now()) {
  if (!st) return null;
  const at = Date.parse(st.passed_at || '');
  if (st.passed_mark && at && now - at < 2 * 864e5) return { kind: 'passed', mark: Number(st.passed_mark) };
  const start = Date.parse(st.site_start || '');
  if (start && now - start >= 0 && now - start < 7 * 864e5) return { kind: 'new' };
  return null;
}
const shortMark = (m) => (m >= 1e6 ? `${+(m / 1e6).toFixed(1)}m` : m >= 1000 ? `${Math.round(m / 1000)}k` : String(m));

// A round number to aim for, a little above where it is now.
const STEPS = [1000, 2500, 5000, 10000, 15000, 20000, 25000, 30000, 40000, 50000, 75000, 100000, 150000, 200000, 250000, 300000, 400000, 500000, 750000, 1000000];
function goalFor(total) {
  const t = Number(total) || 0;
  return STEPS.find((s) => s >= t * 1.1) || Math.ceil((t * 1.25) / 500000) * 500000;
}

// "Council decides in 4 days", from a countdown date and label.
function countdownText(i, today) {
  if (!i || !i.cd_date || !today) return null;
  const n = Math.round((Date.parse(i.cd_date) - Date.parse(today)) / 864e5);
  if (n < 0) return null;
  const what = i.cd_label || 'Ends';
  return n === 0 ? `${what} today` : n === 1 ? `${what} tomorrow` : `${what} in ${n} days`;
}

// "30 days left" for an appeal with a last day, counting today [1 Dec 2026].
function daysLeftText(ends, today) {
  if (!ends || !today) return null;
  const n = Math.round((Date.parse(ends) - Date.parse(today)) / 864e5);
  if (n < 0) return null;
  return n === 0 ? 'Last day' : n === 1 ? 'Ends tomorrow' : `${n + 1} days left`;
}
// How old a news link is: "Today", "Yesterday", "3 days ago", else "12 Nov".
function ageText(d, today) {
  if (!day(d) || !today) return null;
  const n = Math.round((Date.parse(today) - Date.parse(d)) / 864e5);
  if (n < 0) return null;
  if (n === 0) return 'Today';
  if (n === 1) return 'Yesterday';
  if (n < 14) return `${n} days ago`;
  return new Date(Date.parse(d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
// The appeal banner's label: "Year-end appeal" in December, else "Appeal".
const appealLabel = (i, today) => i.cd_label || (String(i.ends || today || '').slice(5, 7) === '12' ? 'Year-end appeal' : 'Appeal');

// The team's own accounts, one per platform, for the icons row.
function socialsFor(accounts, { whatsapp_url } = {}) {
  const out = [], seen = new Set();
  for (const a of accounts || []) {
    let url = null;
    if (a.platform === 'instagram' && a.handle) url = `https://www.instagram.com/${encodeURIComponent(a.handle)}`;
    else if (a.platform === 'facebook' && a.page_id) url = `https://www.facebook.com/${encodeURIComponent(a.page_id)}`;
    else if (a.platform === 'x' && a.handle) url = `https://x.com/${encodeURIComponent(String(a.handle).replace(/^@/, ''))}`;
    if (url && !seen.has(a.platform)) { seen.add(a.platform); out.push({ platform: a.platform, url }); }
  }
  if (whatsapp_url) out.push({ platform: 'whatsapp', url: whatsapp_url });
  return out;
}

const ICON = {
  instagram: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/>',
  facebook: '<path d="M15 3h-3a4 4 0 0 0-4 4v3H5v4h3v7h4v-7h3l1-4h-4V7h3z"/>',
  x: '<path d="M4 4l16 16M20 4L4 20"/>',
  whatsapp: '<path d="M4 20l1.5-4A8 8 0 1 1 8 18.5z"/>',
  share: '<path d="M12 15V3M7.5 7.5L12 3l4.5 4.5"/><path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  give: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
  news: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  event: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>',
};
const icon = (k, s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
const LABEL = { instagram: 'Instagram', facebook: 'Facebook', x: 'X', whatsapp: 'WhatsApp channel' };

// The one script on the page: Copy link. Its hash goes in the CSP.
const COPY_JS = 'document.addEventListener("click",function(e){var b=e.target.closest("[data-copy]");if(!b||!navigator.clipboard)return;e.preventDefault();navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function(){b.setAttribute("aria-label","Link copied");b.classList.add("ok")})});';
const COPY_HASH = 'sha256-' + require('crypto').createHash('sha256').update(COPY_JS).digest('base64');

// The page's picture: the team's own (copied by the refresh), else GO.
const logoOf = (bio) => (bio && /^https:\/\//.test(bio.logo || '') ? bio.logo : '/desk/go.png');

// The public page ("Classic"). Light and dark follow the phone.
// The top card's label [13 Nov 2026, Chris, look B].
// The page's words in each country's language [2 Dec 2026, Chris: every
// country gets a page]. lang from config/countries.json; English otherwise.
// Section names are translated only when they are the default ones.
const WORDS = {
  es: { 'Sign now': 'Firma ahora', Share: 'Compartir', 'Share this petition': 'Comparte esta petición', signed: 'firmas', goal: 'meta', of: 'de', Won: 'Ganada', New: 'Nueva', Passed: 'Superó', 'Just passed': 'Acaba de superar', 'Act now': 'Actúa ahora', 'Pray with us': 'Reza con nosotros', 'Get involved': 'Participa', 'In the news': 'En las noticias', More: 'Más', 'Recent wins': 'Victorias recientes', 'More petitions': 'Más peticiones', 'More links': 'Más enlaces', 'Most signed this fortnight': 'La más firmada estas dos semanas', 'Featured campaign': 'Campaña destacada', 'Latest on Instagram': 'Lo último en Instagram', 'Tap a post to see it on Instagram': 'Toca una publicación para verla en Instagram', 'New campaigns are on their way.': 'Pronto habrá nuevas campañas.', Donate: 'Donar', 'Get our emails': 'Recibe nuestros correos', 'Give now': 'Dona ahora', Appeal: 'Campaña de donación', 'Year-end appeal': 'Campaña de fin de año', 'Featured petition': 'Petición destacada', Signatures: 'Firmas', 'Sign, share, pray.': 'Firma, comparte, reza.' },
  pt: { 'Sign now': 'Assine agora', Share: 'Compartilhar', 'Share this petition': 'Compartilhe esta petição', signed: 'assinaturas', goal: 'meta', of: 'de', Won: 'Vitória', New: 'Nova', Passed: 'Passou de', 'Just passed': 'Acabou de passar', 'Act now': 'Aja agora', 'Pray with us': 'Reze conosco', 'Get involved': 'Participe', 'In the news': 'Nas notícias', More: 'Mais', 'Recent wins': 'Vitórias recentes', 'More petitions': 'Mais petições', 'More links': 'Mais links', 'Most signed this fortnight': 'A mais assinada nestas duas semanas', 'Featured campaign': 'Campanha em destaque', 'Latest on Instagram': 'Últimas no Instagram', 'Tap a post to see it on Instagram': 'Toque numa publicação para vê-la no Instagram', 'New campaigns are on their way.': 'Novas campanhas em breve.', Donate: 'Doar', 'Get our emails': 'Receba nossos e-mails', 'Give now': 'Doe agora', Appeal: 'Campanha de doação', 'Year-end appeal': 'Campanha de fim de ano', 'Featured petition': 'Petição em destaque', Signatures: 'Assinaturas', 'Sign, share, pray.': 'Assine, compartilhe, reze.' },
  fr: { 'Sign now': 'Je signe', Share: 'Partager', 'Share this petition': 'Partagez cette pétition', signed: 'signatures', goal: 'objectif', of: 'sur', Won: 'Gagnée', New: 'Nouveau', Passed: 'Plus de', 'Just passed': 'Vient de dépasser', 'Act now': 'Agissez', 'Pray with us': 'Priez avec nous', 'Get involved': "S'engager", 'In the news': "Dans l'actualité", More: 'Plus', 'Recent wins': 'Victoires récentes', 'More petitions': 'Plus de pétitions', 'More links': 'Plus de liens', 'Most signed this fortnight': 'La plus signée ces deux semaines', 'Featured campaign': 'Campagne à la une', 'Latest on Instagram': 'Derniers posts Instagram', 'Tap a post to see it on Instagram': 'Touchez un post pour le voir sur Instagram', 'New campaigns are on their way.': 'De nouvelles campagnes arrivent.', Donate: 'Faire un don', 'Get our emails': 'Recevoir nos e-mails', 'Give now': 'Je donne', Appeal: 'Appel aux dons', 'Year-end appeal': 'Appel de fin d’année', 'Featured petition': 'Pétition à la une', Signatures: 'Signatures', 'Sign, share, pray.': 'Signez, partagez, priez.' },
  de: { 'Sign now': 'Jetzt unterschreiben', Share: 'Teilen', 'Share this petition': 'Diese Petition teilen', signed: 'Unterschriften', goal: 'Ziel', of: 'von', Won: 'Gewonnen', New: 'Neu', Passed: 'Über', 'Just passed': 'Gerade über', 'Act now': 'Jetzt handeln', 'Pray with us': 'Bete mit uns', 'Get involved': 'Mitmachen', 'In the news': 'In den Nachrichten', More: 'Mehr', 'Recent wins': 'Unsere Erfolge', 'More petitions': 'Weitere Petitionen', 'More links': 'Weitere Links', 'Most signed this fortnight': 'Meistunterschrieben in den letzten zwei Wochen', 'Featured campaign': 'Aktuelle Kampagne', 'Latest on Instagram': 'Neu auf Instagram', 'Tap a post to see it on Instagram': 'Tippe auf einen Beitrag, um ihn auf Instagram zu sehen', 'New campaigns are on their way.': 'Neue Kampagnen kommen bald.', Donate: 'Spenden', 'Get our emails': 'E-Mails erhalten', 'Give now': 'Jetzt spenden', Appeal: 'Spendenaufruf', 'Year-end appeal': 'Spendenaufruf zum Jahresende', 'Featured petition': 'Aktuelle Petition', Signatures: 'Unterschriften', 'Sign, share, pray.': 'Unterschreiben, teilen, beten.' },
  it: { 'Sign now': 'Firma ora', Share: 'Condividi', 'Share this petition': 'Condividi questa petizione', signed: 'firme', goal: 'obiettivo', of: 'di', Won: 'Vinta', New: 'Nuova', Passed: 'Oltre', 'Just passed': 'Ha appena superato', 'Act now': 'Agisci ora', 'Pray with us': 'Prega con noi', 'Get involved': 'Partecipa', 'In the news': 'Nelle notizie', More: 'Altro', 'Recent wins': 'Vittorie recenti', 'More petitions': 'Altre petizioni', 'More links': 'Altri link', 'Most signed this fortnight': 'La più firmata in queste due settimane', 'Featured campaign': 'Campagna in evidenza', 'Latest on Instagram': 'Ultimi post su Instagram', 'Tap a post to see it on Instagram': 'Tocca un post per vederlo su Instagram', 'New campaigns are on their way.': 'Nuove campagne in arrivo.', Donate: 'Dona', 'Get our emails': 'Ricevi le nostre email', 'Give now': 'Dona ora', Appeal: 'Raccolta fondi', 'Year-end appeal': 'Raccolta di fine anno', 'Featured petition': 'Petizione in evidenza', Signatures: 'Firme', 'Sign, share, pray.': 'Firma, condividi, prega.' },
  nl: { 'Sign now': 'Teken nu', Share: 'Delen', 'Share this petition': 'Deel deze petitie', signed: 'handtekeningen', goal: 'doel', of: 'van', Won: 'Gewonnen', New: 'Nieuw', Passed: 'Meer dan', 'Just passed': 'Net voorbij', 'Act now': 'Kom nu in actie', 'Pray with us': 'Bid met ons', 'Get involved': 'Doe mee', 'In the news': 'In het nieuws', More: 'Meer', 'Recent wins': 'Recente overwinningen', 'More petitions': 'Meer petities', 'More links': 'Meer links', 'Most signed this fortnight': 'Meest getekend deze twee weken', 'Featured campaign': 'Uitgelichte campagne', 'Latest on Instagram': 'Nieuw op Instagram', 'Tap a post to see it on Instagram': 'Tik op een bericht om het op Instagram te zien', 'New campaigns are on their way.': 'Nieuwe campagnes komen eraan.', Donate: 'Doneer', 'Get our emails': 'Ontvang onze e-mails', 'Give now': 'Doneer nu', Appeal: 'Oproep', 'Year-end appeal': 'Eindejaarsoproep', 'Featured petition': 'Uitgelichte petitie', Signatures: 'Handtekeningen', 'Sign, share, pray.': 'Teken, deel, bid.' },
  pl: { 'Sign now': 'Podpisz teraz', Share: 'Udostępnij', 'Share this petition': 'Udostępnij tę petycję', signed: 'podpisów', goal: 'cel', of: 'z', Won: 'Wygrana', New: 'Nowa', Passed: 'Ponad', 'Just passed': 'Właśnie przekroczyła', 'Act now': 'Działaj teraz', 'Pray with us': 'Módl się z nami', 'Get involved': 'Zaangażuj się', 'In the news': 'W wiadomościach', More: 'Więcej', 'Recent wins': 'Ostatnie zwycięstwa', 'More petitions': 'Więcej petycji', 'More links': 'Więcej linków', 'Most signed this fortnight': 'Najczęściej podpisywana w ostatnich dwóch tygodniach', 'Featured campaign': 'Wyróżniona kampania', 'Latest on Instagram': 'Najnowsze na Instagramie', 'Tap a post to see it on Instagram': 'Dotknij posta, aby zobaczyć go na Instagramie', 'New campaigns are on their way.': 'Wkrótce nowe kampanie.', Donate: 'Wesprzyj', 'Get our emails': 'Otrzymuj nasze e-maile', 'Give now': 'Wesprzyj teraz', Appeal: 'Zbiórka', 'Year-end appeal': 'Zbiórka na koniec roku', 'Featured petition': 'Wyróżniona petycja', Signatures: 'Podpisy', 'Sign, share, pray.': 'Podpisz, udostępnij, módl się.' },
  hu: { 'Sign now': 'Aláírom', Share: 'Megosztás', 'Share this petition': 'Oszd meg ezt a petíciót', signed: 'aláírás', goal: 'cél', of: '/', Won: 'Győzelem', New: 'Új', Passed: 'Több mint', 'Just passed': 'Épp túllépte', 'Act now': 'Cselekedj most', 'Pray with us': 'Imádkozz velünk', 'Get involved': 'Csatlakozz', 'In the news': 'A hírekben', More: 'Továbbiak', 'Recent wins': 'Legutóbbi győzelmek', 'More petitions': 'További petíciók', 'More links': 'További linkek', 'Most signed this fortnight': 'A legtöbbet aláírt az elmúlt két hétben', 'Featured campaign': 'Kiemelt kampány', 'Latest on Instagram': 'Legújabbak az Instagramon', 'Tap a post to see it on Instagram': 'Koppints egy posztra, hogy megnézd az Instagramon', 'New campaigns are on their way.': 'Hamarosan új kampányok érkeznek.', Donate: 'Adományozz', 'Get our emails': 'Iratkozz fel e-mailjeinkre', 'Give now': 'Adományozz most', Appeal: 'Adománygyűjtés', 'Year-end appeal': 'Év végi adománygyűjtés', 'Featured petition': 'Kiemelt petíció', Signatures: 'Aláírások', 'Sign, share, pray.': 'Írd alá, oszd meg, imádkozz.' },
  sk: { 'Sign now': 'Podpíšte teraz', Share: 'Zdieľať', 'Share this petition': 'Zdieľajte túto petíciu', signed: 'podpisov', goal: 'cieľ', of: 'z', Won: 'Víťazstvo', New: 'Nová', Passed: 'Viac ako', 'Just passed': 'Práve prekročila', 'Act now': 'Konajte teraz', 'Pray with us': 'Modlite sa s nami', 'Get involved': 'Zapojte sa', 'In the news': 'V správach', More: 'Viac', 'Recent wins': 'Nedávne víťazstvá', 'More petitions': 'Ďalšie petície', 'More links': 'Ďalšie odkazy', 'Most signed this fortnight': 'Najpodpisovanejšia za posledné dva týždne', 'Featured campaign': 'Vybraná kampaň', 'Latest on Instagram': 'Najnovšie na Instagrame', 'Tap a post to see it on Instagram': 'Ťuknite na príspevok a pozrite si ho na Instagrame', 'New campaigns are on their way.': 'Čoskoro pribudnú nové kampane.', Donate: 'Darujte', 'Get our emails': 'Odoberajte naše e-maily', 'Give now': 'Darujte teraz', Appeal: 'Zbierka', 'Year-end appeal': 'Koncoročná zbierka', 'Featured petition': 'Vybraná petícia', Signatures: 'Podpisy', 'Sign, share, pray.': 'Podpíšte, zdieľajte, modlite sa.' },
  hr: { 'Sign now': 'Potpiši sada', Share: 'Podijeli', 'Share this petition': 'Podijeli ovu peticiju', signed: 'potpisa', goal: 'cilj', of: 'od', Won: 'Pobjeda', New: 'Novo', Passed: 'Više od', 'Just passed': 'Upravo prešla', 'Act now': 'Djeluj sada', 'Pray with us': 'Moli s nama', 'Get involved': 'Uključi se', 'In the news': 'U vijestima', More: 'Više', 'Recent wins': 'Nedavne pobjede', 'More petitions': 'Više peticija', 'More links': 'Više poveznica', 'Most signed this fortnight': 'Najpotpisivanija u zadnja dva tjedna', 'Featured campaign': 'Istaknuta kampanja', 'Latest on Instagram': 'Najnovije na Instagramu', 'Tap a post to see it on Instagram': 'Dodirni objavu da je vidiš na Instagramu', 'New campaigns are on their way.': 'Uskoro nove kampanje.', Donate: 'Doniraj', 'Get our emails': 'Primaj naše e-poruke', 'Give now': 'Doniraj sada', Appeal: 'Prikupljanje sredstava', 'Year-end appeal': 'Prikupljanje na kraju godine', 'Featured petition': 'Istaknuta peticija', Signatures: 'Potpisi', 'Sign, share, pray.': 'Potpiši, podijeli, moli.' },
};
const wordsFor = (lang) => { const w = WORDS[String(lang || '').slice(0, 2)] || {}; return (k) => w[k] || k; };
const KICK = { busiest: 'Most signed this fortnight', chosen: 'Featured campaign' };

function pageHtml({ bio, items, hero = null, heroWhy = null, grid = [], socials = [], status = {}, origin = '', src = null, today = null, logo = '/desk/go.png', lang = 'en' }) {
  const w = wordsFor(lang), hl = WORDS[String(lang || '').slice(0, 2)] ? String(lang).slice(0, 2) : 'en';
  const settings = cleanSettings(bio.settings || {});
  const q = src && SOURCES[src] ? `?s=${src}` : '';
  const go = (i, s = q) => `${origin}/links/${bio.slug}/go/${encodeURIComponent(i.id)}${s}`;
  // One share button: the petition's own share page, the one signers see
  // after signing [12 Nov 2026, Chris]. Without it, our link to the petition.
  const share = (i) => {
    const st = i.petition_id && status[i.petition_id];
    const link = (st && st.share_url) || go(i, '?s=share');
    return `<a class="shr" href="${esc(link)}" aria-label="${w('Share this petition')}" rel="noopener">${icon('share', 18)}<span>${w('Share')}</span></a>`;
  };
  // The total citizengo.org shows: every language's signatures when the
  // petition has a parent [12 Nov 2026, Chris]; else the Bluebook total.
  const totalOf = (i) => {
    const st = settings.totals && i.petition_id && status[i.petition_id];
    const t = st ? Math.max(Number(st.site_total) || 0, Number(st.total) || 0) : 0;
    return t > 0 ? t : null;
  };
  // The petition's own goal on citizengo.org [12 Nov 2026, Chris, 3a]; once
  // passed (before the site raises it), the next round number.
  const goalOf = (i, t) => {
    const g = Number(i.petition_id && status[i.petition_id] && status[i.petition_id].site_goal) || 0;
    return g > t ? g : goalFor(t);
  };
  const pct = (t, g) => Math.min(100, Math.round((100 * t) / g));
  const tag = (i) => (i.won || !i.petition_id ? null : tagOf(status[i.petition_id]));
  const pic = (i) => (i.image ? `<img class="th" src="${esc(i.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="th none" aria-hidden="true">${i.won ? icon('check') : ICON[i.kind] ? icon(i.kind, 22) : esc((i.title || '?').trim()[0] || '?')}</span>`);
  const thumb = (i) => {
    const t = tag(i);
    if (!t) return pic(i);
    return `<span class="tw">${pic(i)}<span class="tg${t.kind === 'passed' ? ' ok' : ''}">${t.kind === 'passed' ? `${w('Passed')} ${shortMark(t.mark)}` : w('New')}</span></span>`;
  };
  // Picture rows [12 Nov 2026, L2a]: a square picture, the title, and under
  // it the signatures and any countdown.
  const btn = (i) => {
    const t = totalOf(i), cd = !i.won && countdownText(i, today);
    // A custom link's line [1 Dec 2026]: its site, and for a Give link the
    // days left.
    const left = i.kind === 'give' && daysLeftText(i.ends, today);
    const site = i.kind && !i.petition_id ? esc(i.site || siteOf(i.url)) : '';
    const sub = i.won ? w('Won') : [t ? `<b>${fmt(t)}</b> ${w('signed')} · ${w('goal')} ${fmt(goalOf(i, t))}` : '', cd ? `<b class="soon">${esc(cd)}</b>` : '', !cd && site, left ? `<b class="soon">${esc(left)}</b>` : ''].filter(Boolean).join(' · ');
    // A progress bar on every petition [12 Nov 2026, Chris, 2a].
    const bar = t && !i.won ? `<span class="rbar" aria-hidden="true"><i style="width:${pct(t, goalOf(i, t))}%"></i></span>` : '';
    return `<a class="b${i.featured ? ' f' : ''}${i.won ? ' w' : ''}${i.petition_id || i.image || i.kind ? ' pic' : ''}${i.kind && !i.petition_id ? ` k-${i.kind}` : ''}" href="${esc(go(i))}" rel="nofollow">${thumb(i)}<span class="bt"><span>${esc(i.retitled ? shortTitle(i.title) : shortName(i.title))}</span>${sub ? `<small>${sub}</small>` : ''}${bar}</span></a>`;
  };
  let heroHtml = '';
  if (hero) {
    const t = totalOf(hero), g = t ? goalOf(hero, t) : null, cd = countdownText(hero, today);
    const ht = tag(hero);
    const htHtml = ht ? `<span class="tg${ht.kind === 'passed' ? ' ok' : ''}">${ht.kind === 'passed' ? `${w('Just passed')} ${fmt(ht.mark)}` : w('New')}</span>` : '';
    heroHtml = `<section class="hero" aria-label="${w('Featured petition')}">${hero.image ? `<div class="hi"><img src="${esc(hero.image)}" alt="" referrerpolicy="no-referrer">${cd ? `<span class="cd">${esc(cd)}</span>` : ''}${htHtml}</div>` : cd || htHtml ? `<div class="cdl">${cd ? `<span class="cd">${esc(cd)}</span> ` : ''}${htHtml}</div>` : ''}
<div class="hb">${KICK[heroWhy] ? `<span class="kick">${w(KICK[heroWhy])}</span>` : ''}<b class="ht">${esc(hero.retitled ? shortTitle(hero.title, 110) : shortName(hero.title, 90))}</b>${t ? `<div class="big"><b>${fmt(t)}</b> ${w('signed')}</div><div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="${g}" aria-valuenow="${t}" aria-label="${w('Signatures')}"><i style="width:${pct(t, g)}%"></i></div><span class="mu">${pct(t, g)}% ${w('of')} ${fmt(g)}</span>` : ''}
<div class="acts"><a class="sign" href="${esc(go(hero))}" rel="nofollow">${w('Sign now')}</a>${share(hero)}</div></div></section>`;
  }
  // The appeal banner [1 Dec 2026, Chris, look B]: the first Give link,
  // straight under the top card, until its last day.
  const appeal = items.find((i) => i.kind === 'give' && !i.petition_id && (!hero || i.id !== hero.id)) || null;
  let appealHtml = '';
  if (appeal) {
    const left = daysLeftText(appeal.ends, today);
    appealHtml = `<section class="apl${heroHtml ? '' : ' up'}" aria-label="${esc(w(appealLabel(appeal, today)))}"><span class="apk"><span>${esc(w(appealLabel(appeal, today)))}</span>${left ? `<b>${esc(left)}</b>` : ''}</span><b class="apt">${esc(shortTitle(appeal.title, 90))}</b>${appeal.blurb ? `<span class="apd">${esc(appeal.blurb)}</span>` : ''}<a class="apb" href="${esc(go(appeal))}" rel="nofollow">${w('Give now')}</a></section>`;
  }
  // News [1 Dec 2026, look B]: a headline list, like a newspaper column.
  const newsRow = (i) => {
    const age = ageText(i.pub || i.added, today);
    return `<a class="ni" href="${esc(go(i))}" rel="nofollow">${i.image ? `<img class="nt" src="${esc(i.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}<span class="nb"><span class="ns">${esc(i.site || siteOf(i.url))}</span><span class="nh">${esc(shortTitle(i.title, 110))}</span>${age ? `<small>${esc(age)}</small>` : ''}</span></a>`;
  };
  const rest = items.filter((i) => (!hero || i.id !== hero.id) && (!appeal || i.id !== appeal.id));
  const order = [];
  for (const i of rest) if (!order.includes(i.section)) order.push(i.section);
  if (order.includes(WINS)) { order.splice(order.indexOf(WINS), 1); order.push(WINS); }
  // Five per section, the rest folded under "More" [L3].
  const sections = order.map((s) => {
    const its = rest.filter((i) => i.section === s);
    if (s === NEWS && its.every((i) => !i.petition_id)) return `<h2>${esc(w(s))}</h2>\n<div class="nl">${its.slice(0, 8).map(newsRow).join('')}</div>`;
    const more = s === WINS ? [] : its.slice(SHOW_MAX);
    const top = s === WINS ? its : its.slice(0, SHOW_MAX);
    return `<h2>${esc(w(s))}</h2>\n${top.map(btn).join('\n')}${more.length ? `\n<details class="more"><summary>${w(s === SECTIONS[0] || s === SECTIONS[1] ? 'More petitions' : 'More links')} (${more.length})</summary><div class="ml">${more.map(btn).join('\n')}</div></details>` : ''}`;
  }).join('\n');
  const involve = [settings.donate_url && `<a class="b2 d" href="${esc(settings.donate_url)}" rel="nofollow">${w('Donate')}</a>`, settings.emails_url && `<a class="b2" href="${esc(settings.emails_url)}" rel="nofollow">${w('Get our emails')}</a>`].filter(Boolean);
  const icons = settings.socials && socials.length ? `<div class="soc">${socials.map((s) => `<a class="ic" href="${esc(s.url)}" aria-label="${esc(LABEL[s.platform] || s.platform)}" rel="noopener">${icon(s.platform)}</a>`).join('')}</div>` : '';
  const gridHtml = settings.grid && grid.length ? `<h2>${w('Latest on Instagram')}</h2><div class="grid">${grid.map((g) => `<a href="${esc(g.href)}" rel="nofollow"${g.label ? ` aria-label="${esc(g.label)}"` : ' aria-label="Instagram post"'}><img src="${esc(g.img)}" alt="" loading="lazy" referrerpolicy="no-referrer"></a>`).join('')}</div><p class="mu c">${w('Tap a post to see it on Instagram')}</p>` : '';
  const empty = !hero && !rest.length ? `<p class="mu c">${w('New campaigns are on their way.')}</p>` : '';
  const url = `${origin}/links/${bio.slug}`;
  // The page's own link preview [12 Nov 2026, Chris, 5b]: the top card's
  // picture and an invitation to sign it.
  const others = rest.filter((i) => i.petition_id && !i.won).length;
  const logoAbs = /^https:\/\//.test(logo) ? logo : origin + logo;
  const ogImg = hero && /^https:\/\//.test(hero.image || '') ? hero.image : logoAbs;
  const ogDesc = hero ? `Sign ${shortName(hero.title)}${others ? ` and ${others} more petition${others === 1 ? '' : 's'}` : ''}.` : bio.intro || w('Sign, share, pray.');
  return `<!doctype html><html lang="${hl}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(bio.title)}</title><meta name="description" content="${esc(bio.intro || bio.title)}"><meta name="robots" content="noindex">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(bio.title)}"><meta property="og:description" content="${esc(ogDesc)}"><meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${esc(ogImg)}"><meta name="twitter:card" content="${ogImg === logoAbs ? 'summary' : 'summary_large_image'}">
<style>:root{--give:#1b7343;--givef:#135c35;--bg:#f2f4f9;--fg:#1c2130;--mu:#5f6673;--card:#fff;--line:#dfe4ee;--ac:#2563d9;--acf:#fff;--soft:#e3e8f2;--ok:#1d7a46;--okbg:#eef8f1;--okl:#b9dcc6;--red:#b4282e;--band:#1f4fbf;--bandfg:#fff;--shadow:0 10px 28px rgba(20,35,80,.16)}
@media(prefers-color-scheme:dark){:root{--give:#1c6a41;--givef:#135c35;--bg:#0f1420;--fg:#e7eaf1;--mu:#9aa4b8;--card:#171d2b;--line:#2a3347;--ac:#7ea3ff;--acf:#0f1420;--soft:#2a3347;--ok:#7ad6a0;--okbg:#16261d;--okl:#2c5a3f;--red:#e0626a;--band:#183a8c;--bandfg:#fff;--shadow:0 10px 28px rgba(0,0,0,.45)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:520px;margin:0 auto;padding:0 16px 28px;display:flex;flex-direction:column;gap:10px}
.band{background:var(--band);color:var(--bandfg);margin:0 -16px;padding:28px 16px 70px}.band.solo{padding-bottom:28px}@media(min-width:552px){.band{border-radius:0 0 22px 22px}}
.band .h img{background:#fff;border-radius:50%;padding:4px}.band .ic{background:rgba(255,255,255,.14);border-color:rgba(255,255,255,.32);color:var(--bandfg)}.band .h p{color:rgba(255,255,255,.85)}
.h{display:flex;flex-direction:column;align-items:center;gap:6px;text-align:center}.h img{width:64px;height:64px;object-fit:cover;border-radius:50%}.h h1{margin:0;font-size:21px}.h p{margin:0;color:var(--mu);font-size:15px}
.soc{display:flex;gap:8px;justify-content:center;margin-top:4px}.ic{width:36px;height:36px;border-radius:50%;border:1px solid var(--line);background:var(--card);color:var(--fg);display:flex;align-items:center;justify-content:center;flex:none}.ic.sq{width:48px;height:48px}.ic.ok{border-color:var(--ok);color:var(--ok)}
.hero{background:var(--card);border-radius:18px;overflow:hidden;margin-top:-56px;box-shadow:var(--shadow);position:relative}.hi{position:relative;background:var(--soft);min-height:150px}.hi img{display:block;width:100%;height:200px;object-fit:cover}.cdl{padding:12px 14px 0}.cd{display:inline-block;background:var(--red);color:#fff;font-size:12px;font-weight:700;border-radius:999px;padding:3px 10px}.hi .cd{position:absolute;top:10px;left:10px}
.hb{padding:14px 16px 16px;display:flex;flex-direction:column;gap:8px}.kick{font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac)}.ht{font-size:21px;line-height:1.15;font-weight:800;letter-spacing:-.01em}.big{color:var(--mu);font-size:15px}.big b{font-size:34px;line-height:1.05;font-weight:800;letter-spacing:-.02em;color:var(--fg);font-variant-numeric:tabular-nums}.bar{height:10px;background:var(--soft);border-radius:999px;overflow:hidden}.bar i{display:block;height:10px;background:var(--ac);border-radius:999px}
.mu{color:var(--mu);font-size:14px;margin:0}.mu b{color:var(--fg)}.c{text-align:center}.acts{display:flex;gap:8px;margin-top:4px}.sign{flex:1;text-align:center;background:var(--ac);color:var(--acf);text-decoration:none;font-weight:800;letter-spacing:.05em;text-transform:uppercase;border-radius:12px;padding:14px;min-height:50px}.shr{display:flex;align-items:center;gap:6px;padding:0 14px;min-height:50px;border-radius:12px;border:1.5px solid var(--line);background:var(--card);color:var(--fg);text-decoration:none;font-weight:700;font-size:15px}.shr:hover,.shr:focus-visible{border-color:var(--ac);outline:none}
h2{margin:14px 0 0;font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:var(--fg);font-weight:800}
.b{display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:999px;padding:6px 16px 6px 6px;font-weight:700;font-size:15px;min-height:50px}
.b:hover,.b:focus-visible,.b2:hover,.b2:focus-visible,.ic:hover,.ic:focus-visible{border-color:var(--ac);outline:none}.b.f{border-color:var(--ac);box-shadow:inset 0 0 0 1px var(--ac)}.b.w{background:var(--okbg);border-color:var(--okl)}
.b.pic{border-radius:10px;border:0;border-left:4px solid var(--ac);padding:8px 14px 8px 8px;box-shadow:0 1px 3px rgba(20,35,80,.08)}.b.pic.w{border-left-color:var(--ok)}.b.pic .th{width:56px;height:56px;border-radius:8px}.b.pic .th.none{font-size:20px}.bt{display:flex;flex-direction:column;gap:2px;min-width:0}.bt small{font-weight:500;color:var(--mu);font-size:13px}.bt small b{color:var(--fg)}.bt small .soon{color:var(--red)}.tw{position:relative;flex:none;display:block}.tg{position:absolute;left:-4px;bottom:-5px;font-size:10px;font-weight:800;line-height:1.4;border-radius:999px;padding:1px 6px;background:var(--ac);color:var(--acf);white-space:nowrap}.tg.ok{background:var(--ok);color:var(--card)}.cdl .tg{position:static;display:inline-block}.hi .tg{left:auto;bottom:auto;top:10px;right:10px;font-size:12px;padding:3px 10px}.rbar{display:block;height:5px;background:var(--soft);border-radius:999px;overflow:hidden;margin-top:3px;max-width:220px}.rbar i{display:block;height:5px;background:var(--ac);border-radius:999px}
.more summary{cursor:pointer;list-style:none;text-align:center;color:var(--ac);font-weight:700;font-size:15px;padding:10px;border-radius:999px}.more summary::-webkit-details-marker{display:none}.more summary:focus-visible{outline:2px solid var(--ac)}.more[open] summary{display:none}.ml{display:flex;flex-direction:column;gap:10px}
.th{width:38px;height:38px;border-radius:50%;object-fit:cover;flex:none}.th.none{display:flex;align-items:center;justify-content:center;background:var(--soft);color:var(--mu);font-weight:800}.b.w .th.none{background:var(--ok);color:var(--card)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:8px}.b2{display:flex;align-items:center;justify-content:center;text-decoration:none;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:999px;font-weight:700;min-height:50px;padding:8px}.b2.d{background:var(--fg);color:var(--bg);border-color:var(--fg)}.two .b2:only-child{grid-column:1/-1}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}.grid a{display:block;aspect-ratio:1;border-radius:4px;overflow:hidden;background:var(--soft)}.grid img{width:100%;height:100%;object-fit:cover;display:block}
footer{text-align:center;color:var(--mu);font-size:13px;margin-top:16px}footer a{color:var(--mu)}
.apl{background:var(--give);color:#fff;border-radius:18px;padding:16px;display:flex;flex-direction:column;gap:8px;box-shadow:var(--shadow)}.apl.up{margin-top:-56px}.apk{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase}.apk b{background:rgba(255,255,255,.2);border-radius:999px;padding:3px 10px;letter-spacing:0;text-transform:none;white-space:nowrap}.apt{font-size:21px;line-height:1.15;font-weight:800}.apd{font-size:15px;opacity:.92}.apb{display:block;text-align:center;background:#fff;color:var(--givef);text-decoration:none;font-weight:800;letter-spacing:.05em;text-transform:uppercase;border-radius:12px;padding:14px;min-height:50px;margin-top:4px}.apb:hover,.apb:focus-visible{outline:3px solid rgba(255,255,255,.6)}
.b.k-give{border-left-color:var(--give)}.b.k-news{border-left-color:var(--mu)}.b.k-event{border-left-color:var(--red)}.b.k-give .th.none{background:var(--give);color:#fff}.b.k-event .th.none{color:var(--red)}
.nl{background:var(--card);border-radius:12px;padding:0 14px;box-shadow:0 1px 3px rgba(20,35,80,.08)}.ni{display:flex;gap:12px;padding:12px 0;border-top:1px solid var(--line);text-decoration:none;color:var(--fg);align-items:flex-start}.ni:first-child{border-top:0}.ni:hover .nh,.ni:focus-visible .nh{text-decoration:underline}.nt{width:72px;height:54px;border-radius:6px;object-fit:cover;flex:none;background:var(--soft)}.nb{display:flex;flex-direction:column;gap:2px;min-width:0}.ns{font-size:12px;font-weight:800;letter-spacing:.05em;text-transform:uppercase;color:var(--mu)}.nh{font-weight:700;font-size:15px;line-height:1.3}.ni small{color:var(--mu);font-size:13px}</style></head>
<body><main><header class="band${heroHtml || appealHtml ? '' : ' solo'}"><div class="h"><img src="${esc(logo)}" alt="${esc(bio.title)}" referrerpolicy="no-referrer"><h1>${esc(bio.title)}</h1>${bio.intro ? `<p>${esc(bio.intro)}</p>` : ''}${icons}</div></header>
${heroHtml}${appealHtml}
${sections}
${involve.length ? `<h2>${w('Get involved')}</h2><div class="two">${involve.join('')}</div>` : ''}
${gridHtml}${empty}
<footer><a href="https://citizengo.org">citizengo.org</a></footer></main><script>${COPY_JS}</script></body></html>`;
}

// The global link's picker, for visitors we can't place in a country.
// A share card for one petition [12 Nov 2026, Chris, 5a]:
// /links/<slug>/p/<petition id>. Link previews (WhatsApp, X, Facebook) read
// its picture, title and total; people are sent straight on to sign.
function cardHtml({ bio, item, status = {}, origin = '', logo = '/desk/go.png' }) {
  const st = (item.petition_id && status[item.petition_id]) || {};
  const t = Math.max(Number(st.site_total) || 0, Number(st.total) || 0);
  const g = t ? (Number(st.site_goal) > t ? Number(st.site_goal) : goalFor(t)) : 0;
  const title = shortName(item.title, 90);
  const desc = t ? `${fmt(t)} signed. Help reach ${fmt(g)}.` : 'Add your name.';
  const to = `${origin}/links/${bio.slug}/go/${encodeURIComponent(item.id)}`;
  const img = /^https:\/\//.test(item.image || '') ? item.image : /^https:\/\//.test(logo) ? logo : origin + logo;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><meta name="robots" content="noindex">
<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(bio.title)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><meta property="og:url" content="${esc(`${origin}/links/${bio.slug}/p/${item.petition_id}`)}"><meta property="og:image" content="${esc(img)}"><meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0;url=${esc(to)}"></head>
<body style="font:16px system-ui,sans-serif;text-align:center;margin-top:20vh"><p><a href="${esc(to)}">${esc(title)}</a></p></body></html>`;
}

function pickerHtml({ pages, other = 'https://citizengo.org', logo = '/desk/go.png' }) {
  const row = (p) => `<a class="c" href="/links/${esc(p.slug)}"><span class="cc">${esc(p.code)}</span>${esc(p.name)}</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CitizenGO</title><meta name="robots" content="noindex">
<style>:root{--bg:#f5f7fb;--fg:#202124;--mu:#5f6673;--card:#fff;--line:#dfe4ee;--ac:#2563d9}@media(prefers-color-scheme:dark){:root{--bg:#0f1420;--fg:#e7eaf1;--mu:#9aa4b8;--card:#171d2b;--line:#2a3347;--ac:#7ea3ff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:520px;margin:0 auto;padding:36px 16px 28px;display:flex;flex-direction:column;gap:10px}
.h{text-align:center}.h img{width:64px;height:64px}.h h1{margin:6px 0 0;font-size:21px}b{color:var(--mu);font-size:14px;margin-top:8px}
.c{display:flex;align-items:center;gap:12px;text-decoration:none;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;font-weight:700;min-height:50px}.c:hover,.c:focus-visible{border-color:var(--ac);outline:none}
.cc{width:36px;height:26px;border-radius:4px;background:var(--line);font-size:12px;font-weight:800;display:flex;align-items:center;justify-content:center}footer{text-align:center;color:var(--mu);font-size:13px;margin-top:16px}footer a{color:var(--mu)}</style></head>
<body><main><div class="h"><img src="${esc(logo)}" alt="CitizenGO"><h1>CitizenGO</h1></div><b>Choose your country</b>
${pages.map(row).join('\n')}
<a class="c" href="${esc(other)}"><span class="cc">+</span>All other countries</a>
<footer><a href="https://citizengo.org">citizengo.org</a></footer></main></body></html>`;
}

// Where the global link sends a visitor: their country's page, else the
// global team's page, else the picker (null).
function routeCountry(country, bios) {
  const c = String(country || '').toUpperCase();
  const team = COUNTRY_TEAM[c] || c.toLowerCase();
  const own = (bios || []).find((b) => b.team_id === team && team !== 'global');
  if (own) return own.slug;
  const global = (bios || []).find((b) => b.team_id === 'global');
  return global ? global.slug : null;
}

module.exports = { LAUNCH_MIN, listsFor, localeFor, codeParts, launchesFor, localesSeen, KINDS, NEWS, guessKind, siteOf, daysLeftText, ageText, logoOf, titleFromText, SHOW_MAX, GRID_MAX, TITLE_MAX, pageTitle, asanaTitle, badTitle, shortTitle, shortName, SHORT_MAX, AUTO_DAYS, AUTO_MAX, ITEMS_MAX, WIN_DAYS, QUIET_DAYS, SLUG, SECTIONS, WINS, SOURCES, COPY_HASH, titleFromUrl, cleanPetitionUrl, teamMatcher, autoItems, leadFromPosts, cleanItem, cleanSettings, checkSettings, autoClosed, resolve, pickHero, heroWhy, markOf, tagOf, goalFor, countdownText, socialsFor, pageHtml, cardHtml, pickerHtml, routeCountry, esc };

// Instagram's image links carry their expiry (oe=, hex seconds); one that
// runs out within a day is left out rather than shown broken.
function freshImage(url, now = Date.now()) {
  if (!url) return false;
  const m = String(url).match(/[?&]oe=([0-9a-f]{6,10})(?:&|$)/i);
  return !m || parseInt(m[1], 16) * 1000 > now + 864e5;
}
module.exports.freshImage = freshImage;
module.exports.WORDS = WORDS;
// A team's page language, from config/countries.json (English otherwise).
function langOf(teamId) {
  try { const t = require('../config/countries.json').teams[teamId]; return (t && t.lang) || 'en'; } catch (e) { return 'en'; }
}
// Every country gets a page [2 Dec 2026, Chris: "Ensure all countries have a
// working automatically updating link in bio"]. Scotland shares the UK page;
// the test team gets none. Same settings the UK page started with.
const NO_PAGE = ['scotland', 'test'];
function newPage(team) {
  if (!team || !team.id || NO_PAGE.includes(team.id) || !SLUG.test(team.id)) return null;
  const title = team.id === 'global' ? 'CitizenGO' : `CitizenGO ${String(team.name || team.id).replace(/^CitizenGO\s*/i, '').replace(/\s*\(.*\)$/, '')}`;
  return { team_id: team.id, slug: team.id, title, intro: '', auto: true, items: [], settings: { grid: true, quiet: true, totals: true, socials: true }, updated_by: 'auto' };
}
module.exports.langOf = langOf;
module.exports.newPage = newPage;
module.exports.NO_PAGE = NO_PAGE;
module.exports.wordsFor = wordsFor;

// Loading a team's page with its recent campaigns, totals, images and the
// Instagram grid: shared by the engine_bio tool (the desk) and api/bio.js
// (the public page), so both show the same.
async function load(store, { team, bio, now = Date.now() }) {
  const T = require('./tracked');
  const since = new Date(now - AUTO_DAYS * 864e5).toISOString();
  const igAccounts = (team.accounts || []).filter((a) => a.platform === 'instagram' && (a.ig_id || a.handle));
  const [rows, posts, gridMedia] = await Promise.all([
    store.linkPostsSince({ since }).catch(() => []),
    store.enginePosts({ team_ids: [team.id], limit: 500 }).catch(() => []),
    Promise.all(igAccounts.slice(0, 2).map((a) => (store.igGridMedia ? store.igGridMedia({ ig_user_id: a.ig_id || null, username: a.ig_id ? null : a.handle, limit: 12 }).catch(() => []) : []))),
  ]);
  const titles = Object.fromEntries(Object.entries(T.petitionsFrom(posts)).filter(([, v]) => v.title && !badTitle(v.title)).map(([id, v]) => [id, v.title]));
  const lead = leadFromPosts(posts, { now });
  // New campaigns launched by email to the team's lists [17 Dec 2026].
  const emailed = store.engineCacheGet ? await store.engineCacheGet('email:campaigns').catch(() => null) : null;
  const launches = launchesFor((emailed && emailed.value && emailed.value.items) || [], { lists: listsFor(team.id, require('./countries').CFG), locales: localesSeen(rows, teamMatcher(team.accounts)), now });
  const auto = autoItems(rows, { accounts: team.accounts, titles, now, lead, launches });
  const ids = [...new Set(auto.map((a) => a.petition_id).concat(((bio && bio.items) || []).map((i) => i.petition_id)).filter(Boolean).map(String))];
  const statusRows = ids.length && store.petitionStatus ? await store.petitionStatus({ ids }).catch(() => []) : [];
  const status = Object.fromEntries((statusRows || []).map((s) => [String(s.petition_id), { ...s, total: s.total == null ? null : Number(s.total), last14: s.last14 == null ? null : Number(s.last14) }]));
  // Images: the newest Instagram post of ours that linked to each petition.
  const mine = teamMatcher(team.accounts);
  const igPostOf = {}, petitionOfPost = {};
  for (const r of (rows || []).slice().sort((a, b) => String(b.posted_at).localeCompare(String(a.posted_at)))) {
    if (r.platform !== 'instagram' || !mine(r) || !r.post_id || !r.petition_id) continue;
    petitionOfPost[String(r.post_id)] = String(r.petition_id);
    if (!igPostOf[r.petition_id]) igPostOf[r.petition_id] = String(r.post_id);
  }
  const grid = [].concat(...gridMedia).sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  const media = Object.fromEntries(grid.map((m) => [String(m.media_id), m]));
  const missing = Object.values(igPostOf).filter((id) => !media[id]);
  if (missing.length && store.igMediaByIds) for (const m of await store.igMediaByIds({ ids: missing }).catch(() => [])) media[String(m.media_id)] = m;
  // Pictures [12 Nov 2026, L1/L4]: the kept copy from the petition's page
  // or our own post (api/cron/bio.js), else our Instagram post's kept copy,
  // else its Instagram link while that still works.
  const igImage = (m) => (m && (m.image_copy || (freshImage(m.thumbnail_url, now) ? m.thumbnail_url : null))) || null;
  const imageOf = (pid) => (status[pid] && status[pid].page_image) || igImage(media[igPostOf[pid]]);
  // Titles: the petition page's own, else its Asana project's, else the
  // post's (unless it's a working name), else the address's words.
  const bestTitle = (pid) => {
    const st = status[pid] || {};
    if (st.page_title && st.page_title_src !== 'post') return { title: clip(st.page_title, TITLE_MAX), src: 'page' };
    const a = asanaTitle(st.asana_project);
    if (a) return { title: a, src: 'asana' };
    if (titles[pid]) return { title: clip(titles[pid], TITLE_MAX), src: 'post' };
    if (st.page_title) return { title: clip(st.page_title, TITLE_MAX), src: 'text' };
    return null;
  };
  const cdn = (u) => /^https:\/\/[^/]*(cdninstagram\.com|fbcdn\.net)\//i.test(String(u || ''));
  // Custom links [1 Dec 2026]: what the refresh read from each linked page
  // (title, kept picture, site name, date), by address.
  const linkInfo = (store.engineCacheGet && bio && (bio.items || []).some((i) => !i.petition_id) ? await store.engineCacheGet(`bio:links:${team.id}`).catch(() => null) : null);
  const info = (linkInfo && linkInfo.value && linkInfo.value.links) || {};
  const withLink = (i) => {
    const x = info[i.url] || {}, out = { ...i, kind: i.kind || guessKind(i.url) };
    if (x.image) out.image = x.image;
    if (x.title && !out.retitled) { out.title = clip(x.title, TITLE_MAX); out.title_src = 'page'; }
    if (x.site) out.site = clip(x.site, 40);
    if (day(x.pub)) out.pub = x.pub;
    if (!out.blurb && x.desc && out.kind === 'give') out.blurb = shortTitle(x.desc, 140);
    return out;
  };
  for (const a of auto) {
    a.image = imageOf(a.petition_id);
    const b = bestTitle(a.petition_id);
    if (b) { a.title = b.title; a.title_src = b.src; } else a.title_src = /^Petition \d+$/.test(a.title) ? 'id' : 'url';
  }
  const withImages = { ...bio, items: ((bio && bio.items) || []).map((i) => {
    if (!i.petition_id) return withLink(i);
    const pid = String(i.petition_id), out = { ...i };
    if (!out.image || (cdn(out.image) && !freshImage(out.image, now)) || (cdn(out.image) && status[pid] && status[pid].page_image)) out.image = imageOf(pid);
    const b = !out.retitled && bestTitle(pid);
    if (b && (out.auto || badTitle(out.title)) && !(b.src === 'text' && !badTitle(out.title))) { out.title = b.title; out.title_src = b.src; }
    return out;
  }) };
  const r = resolve(withImages, auto, { now, status });
  const hero = pickHero(r.shown, status);
  const byPetition = Object.fromEntries(r.shown.filter((i) => i.petition_id).map((i) => [i.petition_id, i]));
  const tiles = grid.filter((m) => igImage(m)).slice(0, GRID_MAX).map((m) => {
    const pid = petitionOfPost[String(m.media_id)], item = pid && byPetition[pid];
    return { media_id: m.media_id, img: igImage(m), item_id: item ? item.id : null, permalink: /^https:\/\/(www\.)?instagram\.com\//.test(m.permalink || '') ? m.permalink : null, label: clip(m.caption, 80) || (item ? item.title : null) };
  });
  // Kept for the cron: what it should fetch or copy next.
  return { auto, status, hero, heroWhy: heroWhy(hero, status), tiles, grid, media, igPostOf, socials: socialsFor(team.accounts, r.settings), ...r };
}

// Where a button goes: its petition as a Copilot link marked BIO (made once,
// then cached in engine_tracked_links, because the code is dated by when the
// petition was first posted, not by today), or the link as saved. Never
// throws: on any failure the plain link goes out.
async function destination(store, item, { owner = 'CJO', call, fetchImpl } = {}) {
  if (item.tracked) return item.tracked;
  if (!item.petition_id) return bioUtm(item.url);
  try {
    const T = require('./tracked');
    const when = Date.parse(item.last_posted || item.starts || '') || Date.UTC(2026, 10, 2);
    const r = await T.trackLink({ store, url: item.url, platform: 'instagram', mark: 'BIO', who: owner, owner, now: when, ...(call ? { call } : {}), ...(fetchImpl ? { fetchImpl } : {}) });
    return (r && r.to) || item.url;
  } catch (e) { return item.url; }
}

// citizengo.org links that aren't petitions (a donation page) say they came
// from the bio, like the share links do [1 Dec 2026].
function bioUtm(url) {
  try {
    const u = new URL(url);
    if (!/(^|\.)citizengo\.org$/i.test(u.hostname) || u.searchParams.has('utm_source')) return url;
    u.searchParams.set('utm_source', 'bio'); u.searchParams.set('utm_medium', 'linkinbio');
    return u.toString();
  } catch (e) { return url; }
}
module.exports.bioUtm = bioUtm;
module.exports.load = load;
module.exports.destination = destination;
