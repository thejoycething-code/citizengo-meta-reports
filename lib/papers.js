'use strict';
// The front page grabber (Chris, 22 Dec 2026): keeps a copy of each morning's
// UK front pages, so a card can show the real page. The source is the public
// RSS feed of tomorrowspapers.co.uk, which its robots.txt leaves open; it lists
// only the latest ten, so api/cron/images.js reads it every hour.
//
// The feed gives the edition's date and picture, not the paper's name. Whoever
// uses a page reads the name off its masthead (engine_papers with an id shows
// the page), and the name is kept so it is only read once. The list
// covers the last 14 days.

const F = require('./fromlink');
const KEY = 'papers:uk', FEED = 'https://www.tomorrowspapers.co.uk/feed/', KEEP_DAYS = 14;
const HOST = /^https:\/\/(www\.)?tomorrowspapers\.co\.uk\/wp-content\/uploads\/[\w/.-]+\.(jpe?g|png|webp)$/i;
const MONTHS = 'January February March April May June July August September October November December'.split(' ');
const nice = (d) => { const [y, m, day] = String(d).split('-').map(Number); return `${day} ${MONTHS[m - 1]} ${y}`; };

function parse(xml) {
  return String(xml || '').split(/<item>/i).slice(1).map((it) => {
    const id = ((it.match(/<link>\s*https?:\/\/[^<]*?\/(\d{4}-\d{2}-\d{2}-[a-z0-9]+)\/?\s*<\/link>/i) || [])[1] || '').toLowerCase();
    const pic = (it.match(/https:\/\/(?:www\.)?tomorrowspapers\.co\.uk\/wp-content\/uploads\/[^"'\s<>]+?\.(?:jpe?g|png|webp)/i) || [])[0];
    return id && pic && HOST.test(pic) ? { id, date: id.slice(0, 10), pic } : null;
  }).filter(Boolean);
}

async function list(store) { const r = await store.engineCacheGet(KEY); return (r && r.value && Array.isArray(r.value.pages) && r.value.pages) || []; }

async function grab(store, { fetchImpl = fetch, save = F.saveFromLink, now = Date.now(), log = () => {} } = {}) {
  const old = await store.engineCacheGet(KEY), before = (old && old.value) || {}, pages = Array.isArray(before.pages) ? before.pages.slice() : [];
  const state = { at: new Date(now).toISOString(), error: null }; let added = 0;
  try {
    const r = await fetchImpl(FEED, { headers: { 'User-Agent': 'CitizenGO-desk/1.0 (front pages)', Accept: 'application/rss+xml' } });
    if (!r.ok) throw new Error(`the feed answered ${r.status}`);
    for (const x of parse(await r.text())) {
      if (pages.some((p) => p.id === x.id)) continue;
      try { const kept = await save(x.pic, { fetchImpl }); pages.push({ id: x.id, date: x.date, url: kept.url, at: state.at }); added++; } catch (e) { log(`${x.id}: ${e.message}`); state.error = e.message; }
    }
  } catch (e) { state.error = e.message; }
  // Older pages leave the list; their files stay, so a card showing one still draws.
  const cut = new Date(now - KEEP_DAYS * 864e5).toISOString().slice(0, 10); let keep = pages.filter((p) => p.date >= cut);
  // Names given while this ran are kept.
  const latest = await list(store);
  keep = keep.map((p) => ({ ...p, ...(latest.find((q) => q.id === p.id) || {}) })).sort((a, b) => (b.date + b.at).localeCompare(a.date + a.at));
  await store.engineCacheSet(KEY, { ...state, pages: keep });
  return { added, kept: keep.length, error: state.error };
}

async function name(store, id, { outlet, headline }) {
  const r = await store.engineCacheGet(KEY), v = (r && r.value) || {}, pages = v.pages || [], p = pages.find((x) => x.id === id); if (!p) return null;
  if (outlet) p.outlet = String(outlet).trim().slice(0, 60); if (headline) p.headline = String(headline).trim().slice(0, 200);
  await store.engineCacheSet(KEY, { ...v, pages }); return p;
}

// A card that asks for a page (paper = its id) gets the page, its date and its name.
function fill(card, pages) {
  if (!card || card.template !== 'cgo' || card.layout !== 'page' || (card.page && card.page.url) || !card.paper) return card;
  const p = (pages || []).find((x) => x.id === card.paper); const { paper, ...c } = card; if (!p) return c;
  const outlet = String(c.outlet || p.outlet || '').trim();
  return { ...c, outlet, dated: nice(p.date), page: { url: p.url, src: `paper:${p.id}`, alt: `Front page of ${outlet || 'a newspaper'}, ${nice(p.date)}` } };
}

module.exports = { KEY, FEED, KEEP_DAYS, parse, list, grab, name, fill, nice };
