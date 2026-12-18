#!/usr/bin/env node
'use strict';
// Tracked links (reworked 2 Dec 2026): Copilot's Generate social URL options,
// global series (every country's petition or donation page), the grid, and the
// engine_bulk_links tool against a fake database and a fake Copilot.
const B = require('../lib/bulklinks');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`);
  if (!ok) console.log(`          expected ${JSON.stringify(want)}\n          got      ${JSON.stringify(got)}`);
}
const NOW = Date.parse('2026-12-02T18:00:00Z');

console.log('outlets (where the link goes)');
eq('social organic', B.outletArgs({ channel: 'social', platformCode: 'fb', flow: 2 }), { args: { channel: 'social', trafficType: 'organic', platformCode: 'fb', seriesFlow: 'FB2' }, key: 'fb', flow: 'FB2' });
eq('social paid TikTok', B.outletArgs({ channel: 'social', platformCode: 'tk', trafficType: 'paid' }).args, { channel: 'social', trafficType: 'paid', platformCode: 'tk', seriesFlow: 'TK1' });
eq('unknown network refused', !!B.outletArgs({ channel: 'social', platformCode: 'xx' }).error, true);
eq('offline', B.outletArgs({ channel: 'offline', flow: 3 }).args, { channel: 'offline', seriesFlow: 'OF3' });
eq('partner', B.outletArgs({ channel: 'partner', partnerCode: 'cconcern' }).args, { channel: 'partner', partnerCode: 'cconcern', seriesFlow: 'PN1' });
eq('partner code that is a network refused', !!B.outletArgs({ channel: 'partner', partnerCode: 'fb' }).error, true);
eq('partner code with digits refused', !!B.outletArgs({ channel: 'partner', partnerCode: 'abc1' }).error, true);
eq('source email: no flow', B.outletArgs({ way: 'source', utmSource: 'em', utmMedium: 'email' }).args, { utmSource: 'em', utmMedium: 'email' });
eq('source WhatsApp messaging: no flow', B.outletArgs({ way: 'source', utmSource: 'wa', utmMedium: 'messaging' }).args, { utmSource: 'wa', utmMedium: 'messaging' });
eq('source direct mail: DM and term', B.outletArgs({ way: 'source', utmSource: 'direct_mail', utmMedium: 'print', utmTerm: 'xmas_card', flow: 2 }).args, { utmSource: 'direct_mail', utmMedium: 'print', seriesFlow: 'DM2', utmTerm: 'xmas_card' });
eq('source paid fb keeps term', B.outletArgs({ way: 'source', utmSource: 'fb', utmMedium: 'paid', utmTerm: 'lookalike' }).args, { utmSource: 'fb', utmMedium: 'paid', seriesFlow: 'FB1', utmTerm: 'lookalike' });
eq('term dropped where it does not count', B.outletArgs({ way: 'source', utmSource: 'lnk', utmMedium: 'shared', utmTerm: 'x' }).args, { utmSource: 'lnk', utmMedium: 'shared', seriesFlow: 'P1' });
eq('wrong medium refused', !!B.outletArgs({ way: 'source', utmSource: 'ggl', utmMedium: 'social' }).error, true);
eq('partner entity referral: PN', B.outletArgs({ way: 'source', utmSource: 'cconcern', utmMedium: 'referral' }).args.seriesFlow, 'PN1');
eq('media entity print: P', B.outletArgs({ way: 'source', utmSource: 'thetimes', utmMedium: 'print' }).args.seriesFlow, 'P1');
eq('general form only for gifts', [B.outletArgs({ way: 'source', utmSource: 'em', utmMedium: 'shared', generalForm: true }, { family: 'MD' }).args.generalForm, B.outletArgs({ way: 'source', utmSource: 'em', utmMedium: 'shared', generalForm: true }, { family: 'AA' }).args.generalForm], [true, undefined]);

console.log('one link (every Copilot option)');
const one = B.linkArgs({ ctaFamilyCode: 'MD', fundraisingId: '718', listCode: 'en_gb', topicCode: 'ot', scopeCode: 'gl', campaignTitle: '  YE2026 SM  Victories  ', channel: 'social', platformCode: 'ig', flow: 1 });
eq('monthly gift link args', one.args, { channel: 'social', trafficType: 'organic', platformCode: 'ig', seriesFlow: 'IG1', assetType: 'fundraising', ctaFamilyCode: 'MD', listCode: 'EN_GB', topicCode: 'OT', scopeCode: 'GL', campaignTitle: 'YE2026 SM Victories', fundraisingId: '718' });
eq('petition link: id as a number', B.linkArgs({ ctaFamilyCode: 'AA', petitionId: '20024', listCode: 'VLS_BE', topicCode: 'FR', scopeCode: 'GL', campaignTitle: 'Chat', channel: 'offline' }).args.petitionId, 20024);
eq('missing id', B.linkArgs({ ctaFamilyCode: 'AA', listCode: 'EN_GB', topicCode: 'FR', scopeCode: 'GL', campaignTitle: 'x' }).error, 'Give the petition ID.');
eq('missing list', !!B.linkArgs({ ctaFamilyCode: 'AA', petitionId: 1, topicCode: 'FR', scopeCode: 'GL', campaignTitle: 'x' }).error, true);

console.log('pages');
eq('monthly page', B.parseDest('https://donate.citizengo.org/en-us/md/?fundraising_id=682&utm_source=fb'), { family: 'MD', id: '682', list: 'EN_US' });
eq('one-off page', B.parseDest('donate.citizengo.org/en-row/?fundraising_id=607'), { family: 'OTD', id: '607', list: 'EN_ROW' });
eq('petition', B.parseDest('https://www.citizengo.org/vls-be/fr/20024-blijf'), { family: 'AA', id: '20024', topic: 'FR', list: 'VLS_BE' });
eq('petition, short locale', B.parseDest('https://citizengo.org/pl/fm/18114-x').id, '18114');
eq('other site', B.parseDest('https://example.org/en-gb/fr/1'), null);

console.log('global series: petitions');

// In-use check
eq('parse a code', B.parseCode('EN_GB-2026_12_01-YE_Victories-FMA-MD_CLS-GL-OT-718-FB1'), { list: 'EN_GB', date: '2026_12_01', title: 'YE_Victories', owner: 'FMA', family: 'MD', id: '718', prefix: 'FB', n: 1 });
eq('not a code', [B.parseCode('hello'), B.parseCode('EN_GB-2026-T-FMA-MD-GL-OT-718-X')], [null, null]);
{
  const planned = { title: 'Victories Carousel', links: [{ list: 'EN_GB', id: '718', outlet: 'fb', flow: 'FB1' }, { list: 'EN_US', id: '682', outlet: 'fb', flow: 'FB1' }, { list: 'EN_AU', id: '701', outlet: 'fb', flow: 'FB1' }] };
  const used = [B.parseCode('EN_GB-2026_11_20-Advent-CJO-MD_CLS-GL-OT-718-FB1'), B.parseCode('EN_GB-2026_11_21-Advent2-CJO-MD_CLS-GL-OT-718-FB2'),
    B.parseCode('EN_US-2026_12_01-Victories_Carousel-FMA-MD_CLS-GL-OT-682-FB2')];
  const r = B.checkNumbers(planned, used);
  eq('in use: bumped past every used number, this post keeps its own', r.cells.map((c) => [c.list, c.flow, c.status]), [['EN_GB', 'FB3', 'bumped'], ['EN_US', 'FB2', 'same'], ['EN_AU', 'FB1', 'free']]);
  eq('numbers to send', r.numbers, { 'EN_GB|fb': 3, 'EN_US|fb': 2 });
  eq('flag only, no bump', B.checkNumbers(planned, used, { auto: false }).cells.map((c) => c.status), ['used', 'free', 'free']);
}
{
  // Post numbers beyond 5 [3 Dec 2026, Chris: up to 99].
  eq('code with a two-digit post number', B.parseCode('EN_GB-2026_12_01-Advent-FMA-MD_CLS-GL-OT-718-FB12'), { list: 'EN_GB', date: '2026_12_01', title: 'Advent', owner: 'FMA', family: 'MD', id: '718', prefix: 'FB', n: 12 });
  const used = [1, 2, 3, 4, 5, 6].map((n) => B.parseCode(`EN_GB-2026_11_20-P${n}-CJO-MD_CLS-GL-OT-718-FB${n}`));
  const r = B.checkNumbers({ title: 'Advent Day 7', links: [{ list: 'EN_GB', id: '718', outlet: 'fb', flow: 'FB1' }] }, used);
  eq('next free number goes past 5', [r.cells[0].flow, r.cells[0].status, r.numbers], ['FB7', 'bumped', { 'EN_GB|fb': 7 }]);
  eq('a chosen number up to 99 is kept', [B.outletArgs({ platformCode: 'fb', flow: 42 }).flow, B.outletArgs({ platformCode: 'fb', flow: 100 }).flow], ['FB42', 'FB1']);
}
const pet = (id, list, title, scope = 'GL', at = '2026-11-19', topic = 'FR') => ({ petitionId: id, title, createdAt: at, list: { code: list, displayName: list }, scope: { code: scope }, topic: { code: topic } });
const seed = pet(20024, 'VLS_BE', 'EU Chat Control', 'GL', '2026-11-18');
const found = [pet(20041, 'HU_HU', 'EU Chat Control', 'GL', '2026-11-20', 'OT'), pet(20040, 'DE_DE', 'EU Chat Control'), pet(18633, 'DE_DE', 'Chat Control Third Attempt', 'LO'),
  pet(17839, 'DE_DE', 'EU Chat Control', 'LO'), pet(20024, 'VLS_BE', 'EU Chat Control'), pet(19999, 'DE_DE', 'EU Chat Control', 'GL', '2026-10-01')];
eq('same title and scope, one per list, newest', B.petitionFamily(seed, found).map((c) => [c.list, c.id, c.topic]), [['DE_DE', '20040', 'FR'], ['HU_HU', '20041', 'OT'], ['VLS_BE', '20024', 'FR']]);

{
  // Netflix "The Body" [3 Dec 2026]: titles and scopes differ by country.
  const N = (id, list, title, scope, at, topic = 'FR') => pet(id, list, title, scope, at, topic);
  const s0 = N(19960, 'EN_GB', 'Netflix_Cancel_The_Body', 'LO', '2026-11-10');
  const rows = [N(20107, 'PL_PL', 'PL_Netflix_Cancel_The_Body', 'IN', '2026-12-02'), N(20117, 'NL_NL', 'Netflix_Schrap_The_Body', 'IN', '2026-12-02', 'FM'),
    N(20069, 'SK_SK', 'Netflix_The_Body', 'IN', '2026-12-01'), N(20025, 'DE_AT', 'Netflix_TheBody', 'IN', '2026-11-19'), N(20001, 'PT_PT', 'Netflix_Cancelem_The_Body', 'IN', '2026-11-16'),
    N(19966, 'ES_US', 'Netflix_Cancel_The_Body', 'IN', '2026-11-10'), N(20000, 'EN_CA', 'Neflix_Cancel_The_Body', 'IN', '2026-11-16'), N(19942, 'EN_US', 'Netflix_Cancel_The_Body', 'LO', '2026-11-05'), N(19963, 'EN_GB', 'TEST_Netflix_Cancel_The_Body', 'IN', '2026-11-10'),
    N(19964, 'ES_ROW', 'TEST_Netflix_Cancel_The_Body', 'IN', '2026-11-10'), N(19965, 'ES_ROW', 'Netflix_Cancel_The_Body', 'IN', '2026-11-10'),
    N(17931, 'DE_DE', 'Stop Netflix insult', 'IN', '2026-04-25'), N(17886, 'PT_PT', 'Netflix insulta al Papa', 'IN', '2026-04-09'), N(17879, 'ES_US', 'Netflix Insults Pope', 'IN', '2026-04-07')];
  const f = B.petitionFamily(s0, rows);
  eq('every Netflix country, whatever its title or scope', f.map((c) => [c.list, c.id]), [['DE_AT', '20025'], ['EN_CA', '20000'], ['EN_GB', '19960'], ['EN_US', '19942'], ['ES_ROW', '19965'], ['ES_US', '19966'], ['NL_NL', '20117'], ['PL_PL', '20107'], ['PT_PT', '20001'], ['SK_SK', '20069']]);
  eq('series title and scope are the commonest', [f.title, f.scope], ['Netflix_Cancel_The_Body', 'IN']);
  eq('the same series from another country', [B.petitionFamily(rows[1], [s0, ...rows]).title, B.petitionFamily(rows[1], [s0, ...rows]).length], ['Netflix_Cancel_The_Body', 10]);
  eq('close titles are flagged', f.filter((c) => c.close).map((c) => c.list), ['DE_AT', 'EN_CA', 'NL_NL', 'PL_PL', 'PT_PT', 'SK_SK']);
  eq('NL keeps its own topic', f.find((c) => c.list === 'NL_NL').topic, 'FM');
  eq('search words', B.searchWords('Netflix_Cancel_The_Body'), ['netflix', 'cancel', 'body']);
  eq('pasted links give the list', [B.parseDest('citizengo.org/pl-pl/fr/20107').list, B.parseDest('https://citizengo.org/nl-nl/fm/20117').list, B.parseDest('https://citizengo.org/pl/fm/1').list], ['PL_PL', 'NL_NL', 'PL_PL']);
}

console.log('global series: donation pages');
const camp = (name, extra = {}) => ({ marketoName: name, campaignTitle: 'FR MD Year-End 2026', createdAt: name.split('-')[1], isTest: false, status: 'created', ...extra });
const camps = [
  camp('EN_GB-2026_12_01-FR_MD_YearEnd_2026-CJO-MD_CLS-GL-OT-718-L1-MQR9B-567169'),
  camp('EN_US-2026_11_25-FR_MD_YearEnd_2026-ADE-MD_CLS-GL-OT-682-L1-XG6ZX-561088'),
  camp('PT_BR-2026_11_26-FR_MD_YearEnd_2026-GTE-MD_CLS-GL-OT-692-L1-ERW78-562040', { isTest: true, status: 'superseded' }),
  camp('PT_BR-2026_11_20-FR_MD_YearEnd_2026-GTE-MD_CLS-GL-OT-690-L1-ERW77-562000'),
  camp('EN_GB-2026_12_01-FR_OTD_YearEnd_2026-CJO-OTD_CLS-GL-OT-719-L1-MQR9C-567170'),
  camp('HU_HU-2026_12_01-OTHER-BTE-MD_CLS-GL-OT-720-L1-QRW2K-567407'),
];
eq('campaign name read', B.parseCampaignName(camps[0].marketoName), { list: 'EN_GB', date: '2026_12_01', title: 'FR_MD_YearEnd_2026', owner: 'CJO', family: 'MD', type: 'CLS', scope: 'GL', topic: 'OT', id: '718', flow: 'L1' });
const fam = B.donationFamily('718', 'MD', camps);
eq('every country\'s monthly page, live sends before tests', fam.countries.map((c) => [c.list, c.id]), [['EN_GB', '718'], ['EN_US', '682'], ['PT_BR', '690']]);
eq('family title and label', [fam.title, fam.label, fam.scope], ['FR_MD_YearEnd_2026', 'FR MD Year-End 2026', 'GL']);
eq('wrong family finds nothing', B.donationFamily('718', 'OTD', camps).countries, []);

console.log('plan and grid');
const countries = [{ list: 'EN_GB', id: '718', topic: 'OT', scope: 'GL' }, { list: 'EN_US', id: '682', topic: 'OT', scope: 'GL' }, { list: 'XX_XX' }];
const p = B.plan({ family: 'MD', post: 'Victories Carousel', countries, outlets: [{ channel: 'social', platformCode: 'fb' }, { channel: 'social', platformCode: 'tw' }, { channel: 'social', platformCode: 'fb' }] });
eq('countries x outlets, duplicates dropped, no-page rows skipped', p.links.map((l) => `${l.list}:${l.flow}`), ['EN_GB:FB1', 'EN_GB:TW1', 'EN_US:FB1', 'EN_US:TW1']);
eq('Copilot args', p.links[0].args, { channel: 'social', trafficType: 'organic', platformCode: 'fb', seriesFlow: 'FB1', assetType: 'fundraising', ctaFamilyCode: 'MD', listCode: 'EN_GB', topicCode: 'OT', scopeCode: 'GL', campaignTitle: 'Victories Carousel', fundraisingId: '718' });
eq('no post name', !!B.plan({ family: 'MD', post: ' ', countries, outlets: [{ platformCode: 'fb' }] }).error, true);
const merged = B.mergeLinks([{ list: 'EN_GB', outlet: 'fb', flow: 'FB1', short: 'a' }, { list: 'EN_US', outlet: 'fb', flow: 'FB1', error: 'x' }], [{ list: 'EN_GB', outlet: 'fb', flow: 'FB1', error: 'later fail' }, { list: 'EN_US', outlet: 'fb', flow: 'FB1', short: 'b' }]);
eq('merge keeps old links, fills gaps', merged.map((l) => l.short || l.error), ['a', 'b']);
const g = B.grid({ countries: countries.slice(0, 2), lists: [{ code: 'EN_GB' }, { code: 'EN_US' }, { code: 'PL_PL', displayName: 'Polish' }, { code: 'OLD', isActive: false }],
  batches: [{ id: 'b1', post: 'Victories', settings: { outlets: [{ key: 'fb', flow: 'FB1' }, { key: 'tw', flow: 'TW1' }] }, links: [{ list: 'EN_GB', outlet: 'fb', flow: 'FB1', short: 's1' }, { list: 'EN_GB', outlet: 'tw', flow: 'TW1', short: 's2' }, { list: 'EN_US', outlet: 'fb', flow: 'FB1', short: 's3' }, { list: 'EN_US', outlet: 'tw', flow: 'TW1', error: 'boom' }] }] });
eq('grid: missing links per country', g.rows.map((r) => [r.list, r.cells[0].links.length, r.cells[0].missing, r.cells[0].errors]), [['EN_GB', 2, [], []], ['EN_US', 1, ['TW1'], ['TW1: boom']]]);
eq('grid: post totals', g.posts.map((x) => [x.post, x.made, x.gaps]), [['Victories', 3, 1]]);
eq('grid: countries with no page', g.no_page, [{ list: 'PL_PL', name: 'Polish' }]);

(async () => {
  console.log('make (fake Copilot)');
  const calls = [];
  const fake = async (store, name, args) => { calls.push(args.listCode + args.seriesFlow); if (args.listCode === 'EN_US' && args.seriesFlow === 'TW1') throw new Error('Copilot generate_social_url: nope'); return { shortUrl: 'https://cgo.ac/' + args.listCode + args.seriesFlow, fullUrl: 'https://x', campaignName: `${args.listCode}-2026_12_02-Victories_Carousel-FMA-MD_CLS-GL-OT-1-${args.seriesFlow}`, reused: false, linkId: 9 }; };
  const made = await B.make(p, { call: fake, token: 't' });
  eq('made, one error kept', made.map((l) => l.short || l.error), ['https://cgo.ac/EN_GBFB1', 'https://cgo.ac/EN_GBTW1', 'https://cgo.ac/EN_USFB1', 'nope']);
  eq('source way answer {link, qr}', (await B.make({ links: [{ args: {} }] }, { call: async () => ({ link: { shortUrl: 'L', fullUrl: 'F' }, qr: { shortUrl: 'Q' }, campaignName: 'C' }) }))[0], { short: 'L', long: 'F', code: 'C', reused: false, linkId: null, qr: 'Q' });

  console.log('engine_bulk_links');
  const D = require('../lib/desk');
  const db = { engine_copilot_people: [], engine_link_batches: [], engine_people: [{ who: 'filip', initials: 'FMA' }] };
  let tick = 0;
  D.pg = async (method, path, body) => {
    const [table, qs] = path.split('?');
    const params = new URLSearchParams(qs || '');
    const rows = db[table] || (db[table] = []);
    const match = (r) => [...params].every(([k, v]) => !v.startsWith('eq.') || String(r[k]) === v.slice(3));
    if (method === 'GET') { let out = rows.filter(match); if (/order=created_at\.desc/.test(qs)) out = out.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))); return out; }
    if (method === 'POST') { const key = table === 'engine_copilot_people' ? 'who' : 'id'; const i = rows.findIndex((r) => r[key] === body[key]); if (i >= 0) Object.assign(rows[i], body); else rows.push({ ...body, created_at: new Date(NOW + (tick++) * 1000).toISOString() }); return null; }
    if (method === 'PATCH') { for (const r of rows) if (match(r)) Object.assign(r, body); return null; }
    if (method === 'DELETE') { db[table] = rows.filter((r) => !match(r)); return null; }
    return null;
  };
  const C = require('../lib/copilot');
  const realFetch = global.fetch;
  const auths = [];
  const lists = [{ code: 'EN_GB', displayName: 'English-United Kingdom' }, { code: 'EN_US', displayName: 'English-United States' }, { code: 'PL_PL', displayName: 'Polish' }];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const res = (obj) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => obj, text: async () => JSON.stringify(obj) });
    if (u.endsWith('/oauth/register')) return res({ client_id: 'cid' });
    if (u === C.TOKEN_URL) return res({ access_token: 'tok-filip', refresh_token: 'r1', expires_in: 3600 });
    if (u === C.MCP) {
      const b = JSON.parse(opts.body);
      auths.push(opts.headers.Authorization);
      const a = b.params.arguments || {};
      const sc = (x) => res({ jsonrpc: '2.0', id: 1, result: { structuredContent: x } });
      if (b.params.name === 'get_reference_data') {
        if (a.type === 'lists') return sc(lists);
        if (a.type === 'petitions' && a.petitionId) return sc([pet(20024, 'EN_GB', 'EU Chat Control')]);
        if (a.type === 'petitions') return sc([pet(20030, 'EN_US', 'EU Chat Control'), pet(1, 'PL_PL', 'Other')]);
        return sc([]);
      }
      if (b.params.name === 'list_campaigns') return sc({ data: camps, total: camps.length, totalPages: 1 });
      if (b.params.name === 'generate_social_url') return sc({ shortUrl: `https://cgo.ac/${a.listCode}${a.seriesFlow || a.utmSource}`, fullUrl: 'https://x', campaignName: `${a.listCode}-2026_12_02-T-FMA-MD_CLS-GL-OT-1-FB1` });
      return sc({});
    }
    throw new Error('unexpected fetch ' + u);
  };
  const T = require('../lib/bulklinks-tool');
  const ctx = { maintainer: false, myTeams: { pl: 'editor' } };
  const as = (args) => T.handle({}, args, { who: 'filip', ctx, teams: [] });
  const st = await as({ action: 'status' });
  eq('signed out: a sign-in address with our callback', [st.copilot.connected, /redirect_uri=https%3A%2F%2Fmeta-organic-reporting\.vercel\.app%2Fapi%2Fdesk%3Fop%3Dcopilot_cb/.test(st.copilot.sign_in_url)], [false, true]);
  const refused = await as({ action: 'family', family: 'AA', id: '20024' });
  eq('Copilot calls refused until signed in', [refused.ok, refused.code, !!refused.sign_in_url], [false, 'COPILOT_SIGNED_OUT', true]);
  const state = new URL(refused.sign_in_url).searchParams.get('state');
  eq('asking again within minutes hands back the same sign-in (an opened one still works)', new URL(st.copilot.sign_in_url).searchParams.get('state'), state);
  eq('status shows the desk initials before any link is made', st.copilot.owner, 'FMA');
  eq('callback signs Filip in', await T.finishSignIn({ state, code: 'c' }), { ok: true, who: 'filip' });
  eq('state used once', (await T.finishSignIn({ state, code: 'c' })).ok, false);

  const ln = await as({ action: 'link', via: 'desk', form: { ctaFamilyCode: 'AA', petitionId: '20024', listCode: 'EN_GB', topicCode: 'FR', scopeCode: 'GL', campaignTitle: 'Chat', channel: 'social', platformCode: 'fb' } });
  eq('one link made and saved', [ln.ok, ln.link.short, db.engine_link_batches.length, db.engine_link_batches[0].settings.kind, db.engine_link_batches[0].made_via], [true, 'https://cgo.ac/EN_GBFB1', 1, 'one', 'desk']);
  eq('owner learnt from the code', db.engine_copilot_people[0].owner, 'FMA');
  eq('with Filip\'s own token', auths.every((a) => a === 'Bearer tok-filip'), true);

  const pf = await as({ action: 'family', family: 'AA', id: '20024' });
  eq('petition series: countries and missing', [pf.key, pf.countries.map((c) => [c.list, c.id, c.name]), pf.no_page.map((x) => x.list)], ['AA:EU Chat Control:GL', [['EN_GB', '20024', 'English-United Kingdom'], ['EN_US', '20030', 'English-United States']], ['PL_PL']]);
  const mf = await as({ action: 'family', family: 'MD', id: '718' });
  eq('donation series from email campaigns', [mf.key, mf.label, mf.countries.map((c) => c.list)], ['MD:FR_MD_YearEnd_2026:GL', 'FR MD Year-End 2026', ['EN_GB', 'EN_US', 'PT_BR']]);
  eq('wrong family explained', (await as({ action: 'family', family: 'OTD', id: '718' })).error, 'Donation page 718 is used for MD emails, not OTD. Switch to MD.');
  const mk = await as({ action: 'make', via: 'desk', family: 'MD', key: mf.key, label: mf.label, seed: '718', countries: mf.countries, post: 'Victories Carousel', outlets: [{ platformCode: 'fb' }, { platformCode: 'tw' }], lists: ['EN_GB'] });
  eq('make for some countries first', [mk.ok, mk.made, mk.links.map((l) => l.list + l.flow)], [true, 2, ['EN_GBFB1', 'EN_GBTW1']]);
  const mk2 = await as({ action: 'make', via: 'desk', family: 'MD', key: mf.key, countries: mf.countries, post: 'victories carousel', outlets: [{ platformCode: 'fb' }, { platformCode: 'tw' }], lists: ['EN_US'] });
  eq('the rest join the same post', [mk2.batch, db.engine_link_batches.filter((b) => b.series === mf.key).length, db.engine_link_batches.find((b) => b.id === mk.batch).links.length], [mk.batch, 1, 4]);
  const gr = await as({ action: 'grid', family: 'MD', id: '718', added: [{ list: 'PL_PL', id: '711' }] });
  eq('grid: PT_BR still missing, Poland added by hand', [gr.posts.map((x) => [x.post, x.made, x.gaps]), gr.rows.map((r) => [r.list, r.cells[0].missing.join()]), gr.no_page.map((x) => x.list)],
    [[['Victories Carousel', 4, 2]], [['EN_GB', ''], ['EN_US', ''], ['PL_PL', 'FB1,TW1'], ['PT_BR', 'FB1,TW1']], []]);
  const hi = await as({ action: 'history' });
  eq('history, newest first, with who made it', hi.items.map((x) => [x.kind, x.post, x.made, x.made_by]), [['global', 'Victories Carousel', 4, 'filip'], ['one', 'Chat', 1, 'filip']]);
  const sl = await as({ action: 'series_list' });
  eq('series list', sl.series.map((s) => [s.key, s.label, s.posts]), [['MD:FR_MD_YearEnd_2026:GL', 'FR MD Year-End 2026', 1]]);
  db.link_posts = [{ campaign_code: 'EN_GB-2026_11_20-Advent-CJO-MD_CLS-GL-OT-718-FB1' }];
  db.link_signatures = [{ campaign_code: 'EN_GB-2026_11_20-Advent-CJO-MD_CLS-GL-OT-718-FB1', signatures: 12 }];
  const ck = await as({ action: 'check', family: 'MD', key: mf.key, countries: mf.countries, post: 'Advent Reel', outlets: [{ platformCode: 'fb' }], lists: ['EN_GB', 'PT_BR'] });
  eq('check flags FB1 in use and moves to the next free number', [ck.ok, ck.cells.map((c) => [c.list, c.flow, c.status, c.by && c.by.signatures]), ck.numbers], [true, [['EN_GB', 'FB2', 'bumped', 12], ['PT_BR', 'FB1', 'free', undefined]], { 'EN_GB|fb': 2 }]);
  eq('make says whose initials the codes carry', mk.owner, 'FMA');
  const other = (args) => T.handle({}, args, { who: 'anna', ctx, teams: [] });
  eq('someone else cannot remove Filip\'s links', (await other({ action: 'remove', id: mk.batch })).ok, false);
  eq('Filip removes his own record', [(await as({ action: 'remove', id: mk.batch })).ok, db.engine_link_batches.some((b) => b.id === mk.batch)], [true, false]);
  db.engine_copilot_people.push({ who: 'anna', pending_state: 'old-state-aaaaaaaaaaaaaaaa', pending_verifier: 'v', pending_client_id: 'c', pending_redirect: 'https://meta-organic-reporting.vercel.app/api/desk?op=copilot_cb', pending_at: new Date(Date.now() - 11 * 60e3).toISOString() });
  const an = await other({ action: 'status' });
  eq('a sign-in older than 10 minutes is started afresh', new URL(an.copilot.sign_in_url).searchParams.get('state') !== 'old-state-aaaaaaaaaaaaaaaa', true);
  eq('outsiders refused', (await T.handle({}, { action: 'history' }, { who: 'x', ctx: { maintainer: false, myTeams: {} }, teams: [] })).ok, false);
  global.fetch = realFetch;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
