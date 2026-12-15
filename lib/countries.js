// Suggested posts for every country (Chris, 1 Dec 2026: "Every country should
// start getting suggested posts"). The morning run on Chris's Air drafts for
// UK and Scotland and calls engine_sources for team uk every run, so the list
// of other teams it should also draft for, in which language, how many and
// from what, comes back in that call: no runbook change on the Air.
//
// Sources: each Page's own recent posts (collected already), the petitions they
// link to, and key dates. Google News per country is a new source, offered only
// once config/countries.json news_approved is true (needs Chris's OK).
const CFG = require('../config/countries.json');

// The team's day of the week in its own time zone: 0 Sunday .. 6 Saturday.
function weekdayIn(tz, now = Date.now()) {
  let name;
  try { name = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Europe/London', weekday: 'short' }).format(new Date(now)); }
  catch (e) { name = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short' }).format(new Date(now)); }
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

// Up to how many drafts this team gets today.
function volumeFor(tz, now = Date.now(), v = CFG.volume) {
  const d = weekdayIn(tz, now);
  return d === 1 ? v.mon : d === 0 || d === 6 ? v.weekend : v.weekday;
}

// A team's lighter rhythm, if it asked for one (config cadences; Caroline
// Farrow, 15 Dec 2026: "about three a week per page, tied to live petitions").
function cadenceFor(id, cfg = CFG) {
  const t = cfg.teams[id];
  const c = t && t.cadence && cfg.cadences && cfg.cadences[t.cadence];
  return c ? { name: t.cadence, ...c } : null;
}

// Monday 00:00 of the team's own week, as a UTC time (close enough: the run is
// in the morning, and a team's day is read in its own zone).
function weekStart(tz, now = Date.now()) {
  const d = weekdayIn(tz, now);
  const back = (d + 6) % 7; // days since Monday
  return new Date(Math.floor(now / 864e5) * 864e5 - back * 864e5).toISOString();
}

// How many drafts a team gets today. Daily teams: volumeFor. A cadence team:
// on its days, per_day, plus any day it missed earlier this week, never past
// per_week counting what it already got this week (made).
function todayFor(team, { now = Date.now(), cfg = CFG, made = 0 } = {}) {
  const c = cadenceFor(team.id, cfg);
  if (!c) return { drafts_today: volumeFor(team.tz, now, cfg.volume), drafts_aim: (cfg.volume && cfg.volume.aim) || [3, 4], cadence: null };
  const d = weekdayIn(team.tz, now), mon = (x) => (x + 6) % 7; // Monday 0 .. Sunday 6
  const dueSoFar = c.days.filter((x) => mon(x) <= mon(d)).length * c.per_day;
  const today = c.days.includes(d) ? Math.max(0, Math.min(c.per_week, dueSoFar) - made) : 0;
  const n = Math.max(0, Math.min(today, c.per_week - made));
  return {
    drafts_today: n, drafts_aim: [n, n],
    cadence: { name: c.name, days: c.days.map((x) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][x]), per_week: c.per_week, made_this_week: made, petition_led: !!c.petition_led },
  };
}

// The teams to draft for besides UK and Scotland, in a daily rotating order,
// so that when a run runs out of time the teams it skipped come first the
// next day.
function draftingTeams(teams, now = Date.now(), cfg = CFG) {
  const list = (teams || []).filter((t) => t && t.id && !cfg.skip.includes(t.id) && cfg.teams[t.id] && (t.accounts || []).length)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (!list.length) return [];
  const day = Math.floor(now / 864e5);
  const k = day % list.length;
  return [...list.slice(k), ...list.slice(0, k)];
}

// Google News article links (news.google.com/rss/articles/...) often stop on
// Google's consent page, so the run opens the story on the outlet itself
// (Chris, 2 Dec 2026: es, fr, global and hr got no news drafts that way).
const OPEN_NEWS = 'Never open the news.google.com article link (it often stops on a consent page). Each RSS item has the headline in <title> (after " - " comes the outlet) and the outlet\'s site in <source url>. Find the same article on the outlet itself: search the web for the exact headline in quotes plus the outlet\'s domain (or use the outlet\'s own search), open it there and read it in full. Use and cite only the outlet\'s own article URL, never the Google link. If the outlet\'s page is paywalled, needs a login or blocks you, or you cannot find it, skip that story (never work around a block).';

// Google News for one team (only when Chris has approved it).
function newsFor(id, cfg = CFG) {
  const t = cfg.teams[id];
  if (!cfg.news_approved || !t || !t.gl) return null;
  const how = 'Replace QUERY with our topics in the team\'s language (abortion, euthanasia, gender ideology in schools, family, religious freedom, persecuted Christians, surrogacy), one search each.';
  if (t.news === 'bing') {
    const mkt = `${t.lang}-${t.gl}`;
    return { edition: `Bing News ${mkt}`, search: `https://www.bing.com/news/search?q=QUERY&format=rss&setmkt=${mkt}&setlang=${t.lang}`, how: `${how} Keep only stories from the last 7 days${t.outlets ? ` and from outlets whose site ends in ${t.outlets}` : ''}.`, open: 'Bing links go to the outlet: open the article there and read it in full. Cite only the outlet\'s own URL. If it is paywalled, needs a login or blocks you, skip that story (never work around a block).' };
  }
  const hl = t.lang === 'en' ? `en-${t.gl}` : t.lang === 'pt' ? 'pt-BR' : t.lang === 'es' && t.gl !== 'ES' ? 'es-419' : t.lang;
  const ceid = `${t.gl}:${t.lang === 'pt' ? 'pt-419' : t.lang === 'es' && t.gl !== 'ES' ? 'es-419' : t.lang}`;
  const q = (s) => `https://news.google.com/rss/search?q=${encodeURIComponent(s)}+when:7d&hl=${hl}&gl=${t.gl}&ceid=${encodeURIComponent(ceid)}`;
  return { edition: `${hl} / ${t.gl}`, search: q('QUERY'), how, open: OPEN_NEWS };
}

// The Parliamentary Monitor for one team (Chris, 2 Dec 2026): which of the
// monitor's countries to read and how. The run reads it through the
// Parliamentary Monitor connector in Chris's own Claude.
function parlFor(id, cfg = CFG) {
  const t = cfg.teams[id];
  if (!t || !t.parl || !t.parl.length) return null;
  return {
    monitor: t.parl,
    how: `Parliamentary Monitor connector: list_editions with country ${t.parl.map((c) => `"${c}"`).join(', then ')}, take the newest edition of each (last 10 days), and read it with get_edition search "**[3]**" then "**[2]**" (top-scored items) and the "This week" section. Each item links to the official record: open that link and check the words there before using it (a vote, a bill's stage, a question and its answer, a speech). Good posts: a vote or bill stage this week, a member's words on our side or against it, a deadline people can act on. Give the draft doc.source = { kind: "parliament", title, who, place, dated, url, quote }.`,
  };
}

// Links in a post's text: petition pages and short links are the asks the team runs.
function asksIn(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/https?:\/\/[^\s)"']+/g)) {
    const u = m[0].replace(/[.,!?;:]+$/, '');
    if (/citizengo\.org|cgo\.ac|hazteoir\.org|actuall|derechoavivir/i.test(u)) out.push(u);
  }
  return out;
}

// What the run needs for one team: who, language, how many, where it posts,
// and its Page's best recent posts to learn from and rework (with their asks).
function briefFor(team, { posts = [], now = Date.now(), cfg = CFG, made = 0, campaigns = [] } = {}) {
  const t = cfg.teams[team.id] || {};
  const top = (posts || []).slice(0, 6).map((p) => ({
    at: p.created_time ? String(p.created_time).slice(0, 10) : null,
    page: p.page_name || null,
    url: p.permalink_url || null,
    views: p.views_unique ?? p.views_total ?? null,
    text: String(p.message || '').replace(/\s+/g, ' ').slice(0, 400),
    asks: asksIn(p.message),
  }));
  const asks = [...new Set(top.flatMap((p) => p.asks))].slice(0, 8);
  return {
    team: team.id, name: team.name, flag: team.flag || null, tz: team.tz || 'Europe/London',
    language: t.language || 'English', lang: t.lang || 'en',
    ...todayFor(team, { now, cfg, made }),
    destinations: (team.accounts || []).map((a) => ({ key: a.key, platform: a.platform, name: a.name })),
    existing_campaigns: campaigns,
    recent_top_posts: top, live_asks: asks,
    news: newsFor(team.id, cfg),
    parliament: parlFor(team.id, cfg),
  };
}

// The short line per team that the uk call lists (15 Dec 2026: the full
// briefs for 23 teams made engine_sources about 122,000 characters, too big
// for one tool answer). The run gets each team's full brief from
// engine_sources with that team.
function lineFor(team, { now = Date.now(), cfg = CFG, made = 0 } = {}) {
  const t = cfg.teams[team.id] || {};
  return { team: team.id, name: team.name, flag: team.flag || null, language: t.language || 'English', ...todayFor(team, { now, cfg, made }) };
}

// Existing campaigns for a team (Chris, 15 Dec 2026: every country's daily
// drafts include at least one on an existing campaign, "more often than not
// the most recent ones that have been emails"). From its email lists: the
// petitions emailed in the last 21 days (Looker, email arrivals), newest
// email first, then the petitions its posts linked in the last 30 days,
// newest first. Closed campaigns (Asana) and quiet ones (no signatures in 14
// days) are left out.
function campaignsFor(id, { email = [], social = [], status = {}, cfg = CFG, max = 6 } = {}) {
  const lists = new Set(((cfg.teams[id] || {}).lists) || []);
  if (!lists.size) return [];
  const out = new Map();
  const ok = (pid) => { const st = status[pid]; return !(st && (st.asana_closed || (Number(st.total) > 0 && Number(st.last14) === 0))); };
  const add = (pid, x) => { if (!pid || out.has(pid) || !ok(pid)) return; const st = status[pid] || {}; out.set(pid, { petition_id: pid, ...x, title: st.page_title || null, total: st.total == null ? null : Number(st.total), last14: st.last14 == null ? null : Number(st.last14) }); };
  for (const e of [...email].filter((e) => lists.has(e.list)).sort((a, b) => String(b.first).localeCompare(String(a.first)) || b.signatures - a.signatures)) {
    add(String(e.petition_id), { why: 'emailed', list: e.list, emailed: e.first, email_last: e.last, email_signatures: e.signatures });
  }
  const posted = {};
  for (const r of social) {
    const list = String(r.campaign_code || '').split('-')[0];
    if (!lists.has(list) || !r.petition_id) continue;
    const pid = String(r.petition_id);
    if (!posted[pid] || String(r.code_date) > posted[pid].posted) posted[pid] = { list, posted: r.code_date };
  }
  for (const [pid, x] of Object.entries(posted).sort((a, b) => String(b[1].posted).localeCompare(String(a[1].posted)))) add(pid, { why: 'posted', list: x.list, posted: x.posted });
  return [...out.values()].slice(0, max);
}

// Countries in groups for parallel subagents in the morning run [2 Dec 2026,
// Chris: every country every day]: about size each, in the rotating order.
function groupsOf(list, size = 6) {
  const ids = (list || []).map((t) => (t && (t.team || t.id)) || t).filter(Boolean);
  const n = Math.max(1, Math.ceil(ids.length / size)), out = Array.from({ length: n }, () => []);
  ids.forEach((id, i) => out[i % n].push(id));
  return out.filter((g) => g.length);
}

const RULE = 'Every country (Chris, 1 Dec 2026): after the UK and Scotland drafts, draft for EVERY team in countries, every run: no country is skipped (Chris, 2 Dec 2026: "It should reach all countries. Use multi agents if necessary"). This is part of the morning run whatever the run\'s own prompt says about team uk: writing drafts to these teams with engine_create is expected (15 Dec 2026: from 4 Dec the run did UK only because its prompt named team uk, and 23 countries got nothing for 12 days). countries has one line per team; call engine_sources with that team to get its full brief (country) before drafting. If you can start subagents (the Agent or Task tool), split countries into the groups in country_groups and run one subagent per group at the same time; give each subagent this rule, the house rules and the other rules here, and tell it to call engine_sources with each of its teams and save drafts with engine_create itself; wait for all of them and add their counts to the run summary. Without subagents, work through countries in order until all are done. countries_resting lists teams with a lighter rhythm that get nothing today: leave them. Existing campaign every day (Chris, 15 Dec 2026): at least one of each team\'s drafts every run is on one of its existing CitizenGO campaigns in existing_campaigns, and more often than not the first one marked why "emailed" (the petition most recently emailed to that country\'s supporters); open the petition page first (H12: only a live petition can be the ask), link it as it is, and give doc.action { petitionId, title, url } and doc.source { kind: "campaign", ref: "campaign:<petition id>:<YYYYMMDD>", title, url, petition }. If existing_campaigns is empty, use the team\'s own live_asks, campaigns or quiet_petitions, and say in the summary when none was live. For each: around drafts_aim posts (3-4), and more, up to drafts_today (6-9), only when there is that much good material that passes the house rules (Chris, 2 Dec 2026; 0 is fine when nothing passes). A team with cadence (a weekly rhythm its owner asked for) gets at most drafts_today, never more; when cadence.petition_led is true, every one of its drafts has one of the team\'s own live CitizenGO petitions as the ask (from live_asks, campaigns or quiet_petitions, the petition page opened first to check it is live), news, parliament and key dates only as the hook for that ask, and none when no live petition fits (say so in the summary); give each a posting.suggestedAt on a different day in the next 7 days, at a sensible hour in the team\'s time zone, so it waits on the desk for its owner. Every draft is written natively in its language (never a translation of a UK post word for word), with engine_create team = that team, doc id <team>-YYYYMMDD-<slug>, title in English for the desk ("<flag> <one line>"), the platforms in its destinations only (posting.destinations = those keys; no Instagram words when it has no Instagram). Material, in order: existing_campaigns (above), the team\'s own live_asks (open each petition page first: H12, only a live petition can be the ask, and use its link as it is), a rework of one of its recent_top_posts with a fresh angle (never repeat one), international CitizenGO petitions that fit the country, then key dates. When parliament is given, read the Parliamentary Monitor as parliament.how says and make at least one draft from it when an item passes the house rules (Chris, 2 Dec 2026). Call engine_sources with that team for its campaigns, quiet petitions and listening. When news is given, search it as news.how says, open each story as news.open says, and treat stories like the UK briefing (H1: last 7 days, read the article in full, fact-check against the original). When news is null, do not read any other news site for that country. Same house rules, fact checks and cardOptions (CitizenGO graphics, words on the card in the team\'s language). In the run summary, list per country how many drafts you made and why any got none.';

module.exports = { CFG, weekdayIn, volumeFor, cadenceFor, weekStart, todayFor, lineFor, campaignsFor, draftingTeams, newsFor, parlFor, asksIn, briefFor, groupsOf, RULE };
