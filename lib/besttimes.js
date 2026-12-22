'use strict';
// Each country Page's own best posting times (Chris, 22 Dec 2026), so country
// drafts are not timed by the UK's hours. Facebook: the hour (in the team's
// time zone) when the Page's own posts of the last 90 days reached most people
// (median reach, at least 3 posts in the hour), weekdays and weekends apart.
// Instagram: the hour most of the account's followers are online (Meta).

const local = (iso, tz) => {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', weekday: 'short', hour: '2-digit' }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return { hour: Number(p.hour), weekend: p.weekday === 'Sat' || p.weekday === 'Sun' };
  } catch (e) { return null; }
};
const median = (a) => { const s = a.slice().sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const hh = (h) => `${String(h).padStart(2, '0')}:00`;

function facebook(posts, tz, { min = 3 } = {}) {
  const by = { wd: {}, we: {} };
  let n = 0;
  for (const p of posts || []) {
    const v = Number(p.views_unique), t = p.created_time;
    if (!t || !(v >= 0)) continue;
    const l = local(t, tz); if (!l) continue;
    (by[l.weekend ? 'we' : 'wd'][l.hour] = by[l.weekend ? 'we' : 'wd'][l.hour] || []).push(v); n++;
  }
  const best = (b) => {
    const rows = Object.entries(b).filter(([, v]) => v.length >= min).map(([h, v]) => ({ h: Number(h), m: median(v), n: v.length }));
    if (!rows.length) return null;
    rows.sort((a, c) => c.m - a.m || c.n - a.n);
    return { time: hh(rows[0].h), posts: rows[0].n, median_reach: Math.round(rows[0].m) };
  };
  const wd = best(by.wd), we = best(by.we);
  return wd || we ? { weekday: wd, weekend: we, posts: n } : null;
}

// Meta's online_followers is in Pacific time, by hour.
function offsetHours(tz, at = Date.now()) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
    return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(at / 60000) * 60000) / 3600e3;
  } catch (e) { return 0; }
}
function instagram(rows, tz, { now = Date.now() } = {}) {
  const r = (rows || []).find((x) => x.kind === 'online' && x.data);
  if (!r) return null;
  const shift = Math.round(offsetHours(tz, now) - offsetHours('America/Los_Angeles', now));
  let top = null;
  for (const [h, v] of Object.entries(r.data)) if (typeof v === 'number' && (!top || v > top.v)) top = { h: ((Number(h) + shift) % 24 + 24) % 24, v };
  return top ? { time: hh(top.h), account: r.ig_username || null } : null;
}

const RULE = 'Country posting times (Chris, 22 Dec 2026): a country brief\'s best_times are that Page\'s own best hours in the team\'s time zone (Facebook: when its own posts of the last 90 days reached most people, weekdays and weekends apart; Instagram: when most of its followers are online). Set each country draft\'s posting.suggestedAt to the best_times hour for its lead network on the day it is meant for, spreading two drafts on one day at least 3 hours apart. Without best_times, use a sensible local hour (not the UK\'s). A feast or a dated post keeps its own time.';

module.exports = { facebook, instagram, offsetHours, RULE };
