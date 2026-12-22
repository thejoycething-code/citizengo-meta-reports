#!/usr/bin/env node
'use strict';
// Tests for scripts/check-bio.js: the Link in bio self-check finds a stale
// email launch list and a launched campaign missing from its page, leaves
// alone what people removed, and keeps at most one Asana task. No network.
const C = require('./check-bio');

let passed = 0, failed = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${name}`); passed++; } else { console.log(`  FAIL  ${name}\n          expected ${e}\n          got      ${a}`); failed++; }
}
const now = Date.parse('2026-12-22T09:00:00Z');
const cfg = { teams: { pl: { lists: ['pl_pl'] } } };
const launch = (list, pid, day, name) => ({ list, petition_id: pid, signatures: 900, codes: [`${list}-${day.replace(/-/g, '_')}-${name}-cjo-aa_na-lo-lf-${pid}-l1-x-1`] });
function store({ at = '2026-12-22T07:00:00Z', items = [], bios = {} } = {}) {
  return {
    engineCacheGet: async (k) => (k === 'email:campaigns' ? { computed_at: at, value: { items } } : null),
    engineTeams: async () => [{ id: 'uk', accounts: [] }, { id: 'pl', accounts: [] }],
    engineBios: async () => Object.keys(bios).map((t) => ({ team_id: t, slug: t })),
    engineBio: async ({ team_id }) => bios[team_id] || null,
    linkPostsSince: async () => [], enginePosts: async () => [], petitionStatus: async () => [],
  };
}

(async () => {
  const items = [launch('en_gb', '20195', '2026-12-15', 'embryo_14_day_limit'), launch('pl_pl', '20300', '2026-12-20', 'nowa')];
  eq('clean: every launch on its page', await C.problems(store({ items, bios: { uk: { slug: 'uk', items: [] }, pl: { slug: 'pl', items: [] } } }), { now, cfg }), []);
  eq('stale email list is reported', (await C.problems(store({ at: '2026-12-18T07:00:00Z' }), { now, cfg })).map((l) => /hasn't updated since 2026-12-18/.test(l)), [true]);
  eq('a page with auto off is not checked', await C.problems(store({ items, bios: { uk: { slug: 'uk', auto: false, items: [] } } }), { now, cfg }), []);
  eq('a launch a person removed is left alone', await C.problems(store({ items, bios: { uk: { slug: 'uk', items: [{ id: 'p20195', url: 'https://citizengo.org/en-gb/lf/20195', petition_id: '20195', hidden: true }] } } }), { now, cfg }), []);
  // Crowded out by the page limit: 24 pinned buttons fill the page.
  const pinned = Array.from({ length: 24 }, (_, k) => ({ id: 'l' + k, url: `https://example.com/${k}`, title: 'Link ' + k, pinned: true }));
  eq('a launch the page has no room for is reported', (await C.problems(store({ items, bios: { uk: { slug: 'uk', items: pinned } } }), { now, cfg })).map((l) => l.replace(/\s+/g, ' ')), ['/links/uk: "Embryo 14 day limit" (petition 20195, launched 2026-12-15) isn\'t on the page (cut by the page limit).']);

  const tasks = {}; let n = 0;
  const api = { async call(m, p, d) {
    if (m === 'POST' && p === '/tasks') { const gid = String(++n); tasks[gid] = { completed: false, ...d }; return { gid }; }
    const t = tasks[(p.match(/\/tasks\/(\d+)/) || [])[1]];
    if (!t) throw new Error('Asana 404: Not found');
    if (m === 'GET') return { completed: t.completed };
    if (m === 'PUT') return Object.assign(t, d);
    return {};
  } };
  const stateFile = require('path').join(require('os').tmpdir(), `bio-check-${process.pid}`);
  const log = () => {};
  const a = await C.sync({ lines: ['x'], api, assignee: '1', stateFile, today: '2026-12-22', log });
  const b = await C.sync({ lines: ['x'], api, assignee: '1', stateFile, today: '2026-12-23', log });
  const c = await C.sync({ lines: [], api, assignee: '1', stateFile, today: '2026-12-24', log });
  eq('task: opened once, kept, closed when clean', [a.action, b.action, c.action, Object.keys(tasks).length, tasks[1].completed, tasks[1].name], ['created', 'kept', 'closed', 1, true, 'Link in bio is missing new campaigns (2026-12-22)']);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
