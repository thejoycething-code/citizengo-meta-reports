#!/usr/bin/env node
'use strict';
// Pins the ally and opponent watch lists for every country (Chris, 2 Dec 2026:
// "We should watch up to 50 in each category"). Usage: node scripts/test-watchlists.js
const W = require('../lib/watchlists');
const C = require('../config/countries.json');

let passed = 0, failed = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${name}`); passed++; }
  else { console.log(`  FAIL  ${name}\n          expected ${e}\n          got      ${a}`); failed++; }
}

const files = W.countryFiles();
const allies = W.rows('allies'), opponents = W.rows('opponents');
const norm = (h) => String(h || '').toLowerCase().replace(/^@/, '');

const over = [];
for (const side of ['allies', 'opponents']) {
  const by = {};
  for (const r of W.rows(side)) by[r.country || 'UK'] = (by[r.country || 'UK'] || 0) + 1;
  for (const [c, n] of Object.entries(by)) if (n > W.MAX_PER_SIDE) over.push(`${c} ${side} ${n}`);
}
eq('every country: at most 200 a side (UK counts its first lists too)', over, []);
eq('every country file entry has a name, a topic, and a handle with words its account name must match (or is an Ad Library-only opponent)',
  files.flatMap((f) => [...f.allies.map((r) => ({ ...r, ally: true })), ...f.opponents].filter((r) => !r.name || !r.group || (r.handle ? !(r.match || []).length : (r.ally || !r.instagram))).map((r) => `${f.country} ${r.name}`)), []);
const a = new Set(allies.map((r) => norm(r.handle)).filter(Boolean));
eq('no account is both an ally and an opponent', opponents.map((r) => norm(r.handle)).filter((h) => h && a.has(h)), []);
const seen = {}, dup = [];
for (const r of [...allies, ...opponents]) { const h = norm(r.handle); if (!h) continue; if (seen[h]) dup.push(h); seen[h] = 1; }
eq('no account is listed twice', dup, []);
eq('our own accounts are never on a watch list', [...allies, ...opponents].filter((r) => /citizengo|hazteoir/.test(norm(r.handle))).map((r) => r.handle), []);

const teams = Object.keys(C.teams);
eq('every country team sees at least one watch country', teams.filter((t) => !W.teamCountries(t)), []);
eq('UK and Scotland share the UK lists', [W.teamCountries('uk'), W.teamCountries('scotland')], [['UK'], ['UK']]);
eq('Africa sees its four countries; US Spanish sees the US too', [W.teamCountries('africa'), W.teamCountries('uses')], [['KE', 'NG', 'UG', 'ZA'], ['US', 'USES']]);
eq('a team no file names sees every country', W.teamCountries('test'), null);
eq('Ad Library countries', ['UK', 'INT', 'USES', 'QC', 'ES', 'KE'].map(W.adCountry), ['GB', null, 'US', 'CA', 'ES', 'KE']);

const f = W.countryFilter('KE,NG');
eq('country filter: by stored country, then by list name; old UK rows count as UK', [f('x', 'KE'), f('x', 'UK'), f('MSI Nigeria'), f('Some old UK name'), W.countryFilter('UK')('Some old UK name')], [true, false, true, false, true]);
eq('country filter: none asked, none applied', W.countryFilter(''), null);

{
  const { loadList, LISTS } = require('../collector/peers-ig');
  const l = loadList(LISTS.opponents);
  eq('collector reads the base list and every country file', [l.some((p) => p.username === 'bpas_1968'), l.some((p) => p.country === 'MX' && p.match && p.match.length)], [true, true]);
  const { loadPages, todaysPages } = require('../collector/ad-library');
  const pages = loadPages();
  eq('Ad Library: UK pages as before, abroad by name in their own country, no global bodies', [pages.find((p) => p.label === 'Dignity in Dying').country, pages.some((p) => p.country === 'MX'), pages.some((p) => !p.country)], ['GB', true, false]);
  const days = [0, 1, 2, 3, 4, 5, 6].map((d) => todaysPages(pages, new Date(Date.UTC(2026, 11, 6 + d))));
  const abroad = new Set(pages.filter((p) => p.country !== 'GB').map((p) => p.country));
  eq('Ad Library: the UK every day, each other country once a week', [days.every((d) => d.some((p) => p.country === 'GB')), new Set(days.flatMap((d) => d.filter((p) => p.country !== 'GB').map((p) => p.country))).size === abroad.size, days.reduce((n, d) => n + d.filter((p) => p.country !== 'GB').length, 0) === pages.filter((p) => p.country !== 'GB').length], [true, true, true]);
  const { args } = require('../collector/peers-ig');
  eq('collector: --countries for the UK-only midday read', args(['--countries', 'uk,ie']).countries, ['UK', 'IE']);
  const { sliceList } = require('../collector/peers-ig');
  const all = loadList(LISTS.allies), abroadA = all.filter((p) => p.country !== 'UK');
  const parts = [0, 1, 2, 3, 4, 5].map((k) => sliceList(all, args(['--abroad', '--slice', `${k}/6`])));
  eq('collector: six slices abroad cover every account abroad once, no UK', [parts.reduce((n, p) => n + p.length, 0) === abroadA.length, new Set(parts.flat().map((p) => p.username)).size === abroadA.length, parts.flat().some((p) => p.country === 'UK')], [true, true, false]);
  const { autoSlice } = require('../collector/peers-ig');
  const seenK = new Set();
  for (let h = 0; h < 24 * 3; h++) { const d = new Date(Date.UTC(2026, 11, 7, 0, 40) + h * 3600e3); const hr = d.getUTCHours(); if (hr !== 6 && hr !== 13) seenK.add(autoSlice(31, d)[0]); }
  eq('collector: hourly slices come round in turn (31 slices over three days)', seenK.size, 31);
  const auto = sliceList(all, { abroad: true, perRun: 70, now: new Date('2026-12-07T09:40:00Z') });
  eq('collector: an hourly run stays near 70 calls a list', auto.reduce((n, x) => n + 1 + (x.candidates || []).length, 0) <= 80, true);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
