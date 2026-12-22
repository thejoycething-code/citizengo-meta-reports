'use strict';
// Link in bio keeps itself up to date [12 Nov 2026, Chris: "have the Link in
// Bio tool auto update itself"]. Run by Vercel Cron every 3 hours
// (api/cron/bio.js) and by the desk's "Refresh now" (engine_bio action
// refresh). For every saved page it:
//
//   L1  reads each petition's public citizengo.org page for its title and
//       picture (the preview a link shows on WhatsApp), and keeps a copy of
//       the picture in desk-assets so it never expires. With no picture on
//       the page it uses the picture on our own newest Facebook post, then
//       Instagram post, about that petition. Pages are read again after
//       3 days (1 day while something is missing).
//   L4  keeps a copy of each Instagram grid picture (Instagram's own picture
//       links stop working after a while).
//   L3  takes closed, ended and old won petitions out of the saved list once
//       no recent post brings them back, so the desk list stays short.
//
// Only public pages and our own posts' pictures. Never throws for one
// petition or picture: it notes the failure and moves on. Stops when its
// time budget is spent; the next run carries on.

const B = require('./bio');
const FL = require('./fromlink');

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const RECHECK_MS = 2 * 3600e3; // totals move, so every run (3-hourly) reads them again
const RETRY_MS = 864e5;

// The petition as citizengo.org itself shows it [12 Nov 2026, Chris]: the
// site's own API, the same one the petition page uses (no sign-in). count is
// the page's figure: the larger of this language's count (plus padding) and
// the all-language total, so a petition with a parent shows every
// language's signatures.
const SITE_API = 'https://api.citizengo.org/api/v1/single_petition/?id=';
function readSite(json) {
  let v = json;
  try { if (typeof v === 'string' || Buffer.isBuffer(v)) v = JSON.parse(String(v)); } catch (e) { return null; }
  const p = Array.isArray(v) ? v[0] : v;
  if (!p || typeof p !== 'object') return null;
  const n = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  const own = n(p.signature_count) + n(p.padding), all = n(p.cluster_count);
  const seg = p.segment || {};
  const image = typeof p.featured_image === 'string' && /^https:\/\//.test(p.featured_image) ? p.featured_image : null;
  const title = B.pageTitle(p.title);
  const id = String(p.id || '').replace(/\D/g, '');
  const locale = /^[a-z]{2}-[a-z]{2}$/i.test(seg.code || '') ? seg.code.toLowerCase() : null;
  const list = /^[A-Z]{2}_[A-Z]{2}$/i.test(seg.listcode || '') ? seg.listcode.toUpperCase() : null;
  const start = typeof p.start_date === 'string' && !Number.isNaN(Date.parse(p.start_date)) ? new Date(p.start_date).toISOString() : null;
  return { title, image, count: Math.max(own, all) || null, own: n(p.signature_count) || null, goal: n(p.goal) || null, start, share: id && locale ? shareUrl({ id, title: p.title, locale, list }) : null };
}
// The share step a signer sees after signing (/LP2-share).
function shareUrl({ id, title, locale, list }) {
  const slug = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `https://citizengo.org/${locale}/LP2-share?m=8&nid=${encodeURIComponent(id)}&title=${encodeURIComponent(slug)}${list ? `&list=${list}` : ''}&utm_source=bio&utm_medium=linkinbio`;
}

// Title and picture from a petition page's HTML.
function readPage(html, base) {
  const s = String(html || '').slice(0, 400000);
  const metas = s.match(/<meta\b[^>]*>/gi) || [];
  const meta = (want) => {
    for (const m of metas) {
      const key = (m.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
      const val = (m.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || [])[1];
      if (key && val && key.toLowerCase() === want) return val;
    }
    return null;
  };
  const tag = (s.match(/<title[^>]*>([^<]{2,300})<\/title>/i) || [])[1];
  const title = B.pageTitle(meta('og:title') || meta('twitter:title') || tag);
  const txt = (v) => String(v || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
  const site = txt(meta('og:site_name')).slice(0, 40) || null;
  const desc = txt(meta('og:description') || meta('description') || meta('twitter:description')).slice(0, 300) || null;
  const when = meta('article:published_time') || meta('og:published_time') || meta('date') || meta('pubdate');
  const pub = when && !Number.isNaN(Date.parse(when)) ? new Date(when).toISOString().slice(0, 10) : null;
  return { title, image: FL.ogImage(s, base), site, desc, pub };
}

// L6 Custom links [1 Dec 2026, Chris]: a donation page, a news article or
// an event added in the desk. Its page is read for the title, picture, site
// name, description and date (the preview it shows on WhatsApp), and the
// picture is kept in desk-assets. Read again after 3 days (1 day while
// something is missing). Kept in engine_cache bio:links:<team>, by address.
const LINK_RECHECK_MS = 3 * 864e5;
function linkDue(x, now) {
  if (!x || !x.checked_at) return true;
  const age = now - Date.parse(x.checked_at);
  return age > LINK_RECHECK_MS || ((!x.title || !x.image) && age > RETRY_MS);
}
async function refreshLinks(store, { team, bio, now = Date.now(), deadline = Infinity, force = false, opts = {}, log = () => {} }) {
  const out = { links: 0, failed: 0 };
  if (!store.engineCacheGet || !store.engineCacheSet) return out;
  const urls = [...new Set(((bio && bio.items) || []).filter((i) => !i.petition_id && !i.hidden && /^https:\/\//.test(i.url || '')).map((i) => i.url))];
  if (!urls.length) return out;
  const key = `bio:links:${team.id}`;
  const old = ((await store.engineCacheGet(key).catch(() => null)) || {}).value || {};
  const links = {};
  for (const u of urls) if (old.links && old.links[u]) links[u] = old.links[u];
  let changed = Object.keys(links).length !== Object.keys(old.links || {}).length;
  for (const u of urls) {
    if (Date.now() >= deadline) break;
    const was = links[u];
    if (!force && !linkDue(was, now)) continue;
    const x = { ...(was || {}), checked_at: new Date(now).toISOString() };
    try {
      const r = await FL.get(u, opts);
      if (/html/.test(r.type)) {
        const pg = readPage(r.buf.toString('utf8'), r.url);
        x.title = pg.title || x.title || null; x.site = pg.site || x.site || null; x.desc = pg.desc || x.desc || null; x.pub = pg.pub || x.pub || null;
        if (pg.image && pg.image !== x.image_from) {
          const id = require('crypto').createHash('sha1').update(u).digest('hex').slice(0, 12);
          try { x.image = await copyPicture(store, pg.image, `bio/links/${team.id}/${id}`, opts); x.image_from = pg.image; }
          catch (e) { out.failed++; log(`link picture ${u}: ${e.message}`); }
        }
        out.links++;
      }
    } catch (e) { out.failed++; log(`link ${u}: ${e.message}`); }
    links[u] = x; changed = true;
  }
  if (changed) await store.engineCacheSet(key, { links }).catch((e) => { out.failed++; log(`link save: ${e.message}`); });
  return out;
}

// Is a petition's page due another look?
function due(st, now) {
  if (!st || !st.page_checked_at) return true;
  const age = now - Date.parse(st.page_checked_at);
  return age > RECHECK_MS || ((!st.page_title || !st.page_image) && age > RETRY_MS);
}

// What to drop from the saved list: closed, ended or old won petitions no
// recent post brings back, unless pinned or removed on purpose (Remove must
// stick, so it stays saved).
function staleSaved(bio, L) {
  const autoIds = new Set((L.auto || []).map((a) => a.id));
  const why = Object.fromEntries((L.all || []).map((i) => [i.id, i.why]));
  return ((bio && bio.items) || []).filter((i) => !i.pinned && !i.hidden && !autoIds.has(String(i.id)) && ['closed', 'asana', 'quiet', 'ended', 'won_old'].includes(why[String(i.id)])).map((i) => String(i.id));
}

async function copyPicture(store, url, objectPath, opts) {
  const res = await FL.get(url, opts);
  const type = FL.sniff(res.buf);
  if (!type) throw new Error('not a picture');
  const at = await store.publicAssetPut(`${objectPath}.${EXT[type]}`, res.buf, type);
  return `${at}?v=${Date.now().toString(36)}`;
}

async function refreshTeam(store, { team, bio, now = Date.now(), deadline = Infinity, force = false, fetchImpl, lookup, log = () => {} }) {
  const opts = { ...(fetchImpl ? { fetchImpl } : {}), ...(lookup ? { lookup } : {}) };
  const out = { team: team.id, pages: 0, titles: 0, pictures: 0, grid: 0, removed: 0, failed: 0 };
  const L = await B.load(store, { team, bio, now });
  const left = () => Date.now() < deadline;

  // L1: petitions on the page or in the list (not removed ones).
  const items = (L.all || []).filter((i) => i.petition_id && i.why !== 'removed');
  const byPid = new Map();
  for (const i of items) if (!byPid.has(String(i.petition_id))) byPid.set(String(i.petition_id), i);
  const todo = [...byPid.values()].filter((i) => force || due(L.status[String(i.petition_id)], now));
  const fb = todo.length && store.fbPicturesForPetitions ? await store.fbPicturesForPetitions({ ids: todo.map((i) => i.petition_id) }).catch(() => []) : [];
  for (const i of todo) {
    if (!left()) break;
    const pid = String(i.petition_id), st = L.status[pid] || {};
    const row = { petition_id: pid, page_checked_at: new Date(now).toISOString() };
    let page = { title: null, image: null };
    if (/^\d+$/.test(pid)) {
      try {
        const r = await FL.get(SITE_API + pid, opts);
        const site = readSite(r.buf.toString('utf8'));
        if (site) {
          page = site; out.pages++;
          if (site.count) { row.site_total = site.count; row.site_checked_at = row.page_checked_at; }
          if (site.own) row.site_count = site.own;
          if (site.goal) row.site_goal = site.goal;
          if (site.start) row.site_start = site.start;
          // A round number passed since the last look [N2].
          const was = Number(st.site_total) || 0, mark = B.markOf(site.count);
          if (was && mark > B.markOf(was)) { row.passed_mark = mark; row.passed_at = new Date(now).toISOString(); }
          if (site.share) row.share_url = site.share;
        }
      } catch (e) { out.failed++; log(`site ${pid}: ${e.message}`); }
    }
    if (page.title) { row.page_title = page.title; row.page_title_src = 'page'; if (page.title !== st.page_title) out.titles++; }
    else if (!st.page_title || st.page_title_src === 'post') {
      // No title on the page: the first line of our newest post about it,
      // which the desk shows as one to check.
      const ig = L.media && L.igPostOf && L.media[L.igPostOf[pid]];
      const t = (fb.filter((f) => f.petition_id === pid && f.message && !(f.petitions > 1)).map((f) => B.titleFromText(f.message)).find(Boolean)) || (ig && B.titleFromText(ig.caption));
      if (t) { row.page_title = t; row.page_title_src = 'post'; if (t !== st.page_title) out.titles++; }
      else if (st.page_title) { row.page_title = null; row.page_title_src = null; }
    }
    // The picture: the page's, else our newest Facebook post's, else our
    // Instagram post's. Copied again only when its source changes or after
    // a week.
    const fbPic = fb.find((f) => f.petition_id === pid && f.picture && B.freshImage(f.picture, now));
    const ig = L.media && L.igPostOf && L.media[L.igPostOf[pid]];
    const cands = [page.image && { src: 'page', url: page.image }, fbPic && { src: 'fb', url: fbPic.picture }, ig && B.freshImage(ig.thumbnail_url, now) && { src: 'ig', url: ig.thumbnail_url }].filter(Boolean);
    // Copied again only when the picture itself changes.
    const stale = !st.page_image || !cands.length || st.page_image_from !== cands[0].url;
    if (stale) {
      for (const c of cands) {
        if (st.page_image && st.page_image_from === c.url) break;
        try { row.page_image = await copyPicture(store, c.url, `bio/petitions/${pid}`, opts); row.page_image_src = c.src; row.page_image_from = c.url; out.pictures++; break; }
        catch (e) { out.failed++; log(`picture ${pid} (${c.src}): ${e.message}`); }
      }
    }
    try { await store.petitionPagesSet([row]); } catch (e) { out.failed++; log(`save ${pid}: ${e.message}`); }
  }

  // L6: custom links.
  if (left()) { const l6 = await refreshLinks(store, { team, bio, now, deadline, force, opts, log }); out.links = l6.links; out.failed += l6.failed; }

  // L4: kept copies of the grid pictures (and the Instagram posts the
  // petitions' pictures may come from).
  const want = new Map();
  for (const m of (L.grid || []).slice(0, B.GRID_MAX)) want.set(String(m.media_id), m);
  for (const id of Object.values(L.igPostOf || {})) if (L.media && L.media[id]) want.set(String(id), L.media[id]);
  for (const m of want.values()) {
    if (!left()) break;
    if (m.image_copy || !B.freshImage(m.thumbnail_url, now)) continue;
    try { await store.igImageCopySet(m.media_id, await copyPicture(store, m.thumbnail_url, `bio/ig/${m.media_id}`, opts)); out.grid++; }
    catch (e) { out.failed++; log(`grid ${m.media_id}: ${e.message}`); }
  }

  // L5: the team's own profile picture for the top of the page [13 Nov 2026,
  // Chris: "use the UK social media icon"], from its Facebook Page's public
  // picture. Copied again after a week.
  const fbPage = (team.accounts || []).find((a) => a.platform === 'facebook' && /^\d+$/.test(String(a.page_id || '')));
  const logoOld = Date.parse(bio.logo_at || '') || 0;
  if (fbPage && store.engineBioLogoSet && left() && (force || !bio.logo || now - logoOld > 7 * 864e5)) {
    try {
      const logo = await copyPicture(store, `https://graph.facebook.com/${fbPage.page_id}/picture?width=320&height=320`, `bio/logo/${team.id}`, opts);
      await store.engineBioLogoSet(team.id, logo); out.logo = true;
    } catch (e) { out.failed++; log(`logo: ${e.message}`); }
  }

  // L3: tidy the saved list.
  const drop = new Set(staleSaved(bio, L));
  if (drop.size && store.engineSaveBio) {
    const items2 = bio.items.filter((i) => !drop.has(String(i.id)));
    try {
      await store.engineSaveBio({ team_id: team.id, slug: bio.slug, title: bio.title, intro: bio.intro || '', auto: bio.auto !== false, settings: bio.settings || {}, items: items2, updated_at: bio.updated_at || new Date(now).toISOString(), updated_by: bio.updated_by || 'auto' });
      out.removed = drop.size;
    } catch (e) { out.failed++; log(`tidy: ${e.message}`); }
  }
  return out;
}

// Live totals [13 Nov 2026, Chris: "get the signature counts refreshing
// quicker"]: when someone opens the page, petitions whose total is more than
// 10 minutes old are read again from citizengo.org, waiting at most 1.5
// seconds; whatever arrives in time is shown and kept. Changes status in place.
async function liveTotals(store, status, ids, { now = Date.now(), maxAgeMs = 10 * 60e3, timeoutMs = 1500, fetchImpl, lookup } = {}) {
  const opts = { ...(fetchImpl ? { fetchImpl } : {}), ...(lookup ? { lookup } : {}) };
  const stale = [...new Set(ids.map(String))].filter((pid) => /^\d{1,9}$/.test(pid)).filter((pid) => {
    const at = Date.parse((status[pid] && status[pid].site_checked_at) || '');
    return !at || now - at > maxAgeMs;
  }).slice(0, 10);
  if (!stale.length) return { read: 0 };
  const rows = [], titled = [];
  const one = async (pid) => {
    const site = readSite((await FL.get(SITE_API + pid, opts)).buf.toString('utf8'));
    if (!site || !site.count) return;
    const st = status[pid] || (status[pid] = { petition_id: pid });
    const row = { petition_id: pid, site_total: site.count, site_checked_at: new Date(now).toISOString() };
    if (site.own) row.site_count = site.own;
    // A petition the refresh hasn't read yet (a new launch) gets its page's
    // own title now, not up to 3 hours later [22 Dec 2026]; its picture is
    // used for this view and copied by the next refresh.
    if (site.title && (!st.page_title || st.page_title_src !== 'page')) { st.page_title = site.title; st.page_title_src = 'page'; titled.push({ petition_id: pid, page_title: site.title, page_title_src: 'page' }); }
    if (site.image && !st.page_image) st.site_image = site.image;
    const was = Number(st.site_total) || 0, mark = B.markOf(site.count);
    if (was && mark > B.markOf(was)) { row.passed_mark = mark; row.passed_at = row.site_checked_at; }
    Object.assign(st, row);
    rows.push(row);
  };
  let timer;
  await Promise.race([Promise.allSettled(stale.map(one)), new Promise((r) => { timer = setTimeout(r, timeoutMs); })]);
  clearTimeout(timer);
  const done = rows.slice(), named = titled.slice();
  if (done.length && store.petitionPagesSet) await store.petitionPagesSet(done).catch(() => null);
  // Saved apart: one upsert's rows must all have the same columns.
  if (named.length && store.petitionPagesSet) await store.petitionPagesSet(named).catch(() => null);
  return { read: done.length, titles: named.length };
}

// After liveTotals: buttons whose title or picture was only a stand-in (from
// the email code or the address) take what the site gave [22 Dec 2026].
// Changes the items in place; a title someone typed stays.
function applySite(items, status) {
  for (const i of items || []) {
    const st = i && i.petition_id && status[String(i.petition_id)];
    if (!st) continue;
    if (st.page_title && !i.retitled && i.title_src !== 'page' && i.title_src !== 'asana') { i.title = B.pageTitle(st.page_title) || i.title; i.title_src = 'page'; }
    if (!i.image && st.site_image) i.image = st.site_image;
  }
  return items;
}

// Every saved page, or one team's.
async function refresh(store, { team: only = null, now = Date.now(), budgetMs = 240000, force = false, fetchImpl, lookup, log = () => {} } = {}) {
  const deadline = Date.now() + budgetMs;
  const teams = (await store.engineTeams()) || [];
  const bios = (await store.engineBios()) || [];
  // Every team without a page gets one, filled by itself from its posts
  // [2 Dec 2026, Chris]. Never on a one-team refresh.
  const made = [];
  if (!only) for (const t of teams) {
    if (bios.some((b) => b.team_id === t.id) || bios.some((b) => b.slug === t.id)) continue;
    const row = B.newPage(t);
    if (!row || !(t.accounts || []).length) continue;
    try { await store.engineSaveBio({ ...row, updated_at: new Date(now).toISOString() }); bios.push({ team_id: t.id, slug: row.slug, title: row.title }); made.push(t.id); }
    catch (e) { log(`${t.id}: new page failed: ${e.message}`); }
  }
  const runs = [];
  for (const b of bios) {
    if (only && b.team_id !== only) continue;
    if (Date.now() >= deadline) break;
    const team = teams.find((t) => t.id === b.team_id);
    const bio = team && await store.engineBio({ team_id: team.id });
    if (!bio) continue;
    try { runs.push(await refreshTeam(store, { team, bio, now, deadline, force, fetchImpl, lookup, log })); }
    catch (e) { log(`${b.team_id}: ${e.message}`); runs.push({ team: b.team_id, error: e.message }); }
  }
  const summary = { at: new Date().toISOString(), runs, ...(made.length ? { new_pages: made } : {}) };
  // The desk shows when each page last refreshed and what it found.
  if (store.engineCacheSet) for (const r of runs) await store.engineCacheSet(`bio:refresh:${r.team}`, { at: summary.at, ...r }).catch(() => null);
  return summary;
}

module.exports = { refreshLinks, linkDue, refresh, refreshTeam, liveTotals, applySite, readPage, readSite, shareUrl, due, staleSaved, SITE_API };
