#!/usr/bin/env node
'use strict';
// Bulk tracked links (2 Dec 2026): pages, codes, history rows, finding other
// countries, Copilot's offer, and the engine_bulk_links tool against a fake
// database and a fake Copilot.
const B = require('../lib/bulklinks');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`);
  if (!ok) console.log(`          expected ${JSON.stringify(want)}\n          got      ${JSON.stringify(got)}`);
}
const NOW = Date.parse('2026-12-02T18:00:00Z');
const USA = 'https://donate.citizengo.org/en-us/md/?fundraising_id=682&campaign=EN_US-2026_11_26-YE2026_SM_Victories_Carousel-FMA-MD_NA-GL-OT-682-FB1&utm_source=fb';
const HR = 'https://donate.citizengo.org/hr-hr/md/?fundraising_id=688';
const AT = 'https://citizengo.org/de-at/fr/20038?campaign=x';

console.log('pages');
eq('give page', B.parseDest(USA), { kind: 'give', id: '682', locale: 'en-us', topic: 'OT', ask: 'monthly', url: 'https://donate.citizengo.org/en-us/md/?fundraising_id=682' });
eq('one-off give page', B.parseDest('https://donate.citizengo.org/en-row/?fundraising_id=607').ask, 'oneoff');
eq('petition', B.parseDest(AT), { kind: 'petition', id: '20038', locale: 'de-at', topic: 'FR', ask: 'sign', url: 'https://citizengo.org/de-at/fr/20038' });
eq('no scheme', B.parseDest('citizengo.org/pl-pl/fm/17684-x').id, '17684');
eq('other site', B.parseDest('https://example.org/en-gb/fr/1'), null);
eq('give page with no id', B.parseDest('https://donate.citizengo.org/en-us/md/'), null);

console.log('plan');
const rows = [
  { label: 'USA', url: USA, accounts: [{ name: 'CitizenGO USA', platform: 'facebook' }, { name: '@CitizenGO_USA', platform: 'x' }] },
  { label: 'Hrvatska', url: HR, accounts: [{ name: 'CitizenGO Hrvatska', platform: 'facebook' }] },
  { label: 'Off', url: HR, off: true },
  { label: 'Bad', url: 'https://example.org/x' },
];
const p = B.plan({ series: 'YE2026_SM', post: 'Thank you video', settings: { ask: 'monthly', scope: 'GL', networks: ['facebook', 'x'] }, rows, owner: 'FMA', now: NOW });
eq('codes match Filip\'s pattern', p.links.filter((l) => l.code).map((l) => l.code), [
  'EN_US-2026_12_02-YE2026_SM_Thank_You_Video-FMA-MD_NA-GL-OT-682-FB1',
  'EN_US-2026_12_02-YE2026_SM_Thank_You_Video-FMA-MD_NA-GL-OT-682-TW1',
  'HR_HR-2026_12_02-YE2026_SM_Thank_You_Video-FMA-MD_NA-GL-OT-688-FB1']);
eq('no X link for a row with only a Facebook account', p.links.filter((l) => l.label === 'Hrvatska').map((l) => l.platform), ['facebook']);
eq('bad page reported, off row skipped', p.links.filter((l) => l.error).map((l) => l.label), ['Bad']);
eq('give args', (({ assetType, fundraisingId, ctaFamilyCode, listCode, platformCode, seriesFlow }) => ({ assetType, fundraisingId, ctaFamilyCode, listCode, platformCode, seriesFlow }))(p.links[1].args),
  { assetType: 'fundraising', fundraisingId: '682', ctaFamilyCode: 'MD', listCode: 'EN_US', platformCode: 'tw', seriesFlow: 'TW1' });
const pp = B.plan({ series: 'Chat', post: 'Control', settings: { ask: 'monthly', networks: ['facebook'] }, rows: [{ url: AT }], now: NOW });
eq('a petition stays a signature ask', [pp.links[0].args.assetType, pp.links[0].args.petitionId, pp.links[0].args.ctaFamilyCode, pp.links[0].args.topicCode], ['petition', 20038, 'AA', 'FR']);
const pg = B.plan({ series: 'X', post: 'Y', settings: { networks: ['facebook'] }, rows: [{ url: HR }], give: { assetType: 'donation_form', idField: 'formId' }, now: NOW });
eq('give args from Copilot\'s own names', [pg.links[0].args.assetType, pg.links[0].args.formId], ['donation_form', '688']);
eq('a plain list of pages gets every network', B.plan({ series: 'S', post: 'P', settings: { networks: ['facebook', 'x', 'instagram'] }, rows: [{ url: HR }] }).links.length, 3);
eq('settings cleaned', B.cleanSettings({ ask: 'nope', scope: 'zz', networks: ['tiktok'], number: 9 }), { ask: 'sign', scope: 'GL', networks: ['facebook'], number: 5, topic: null });

console.log('make');
(async () => {
  const calls = [];
  const made = await B.make(p, { token: 't', call: async (store, name, args, o) => {
    calls.push([name, o.token]);
    if (args.listCode === 'HR_HR') throw new Error('Copilot generate_social_url: form not found');
    return { shortUrl: `https://cgo.ac/${args.platformCode}${args.listCode}`, campaignName: `${args.listCode}-X-FMA`, reused: args.platformCode === 'tw' };
  } });
  eq('every planned link asked for, with the person\'s token', calls.length === 3 && calls.every((c) => c[0] === 'generate_social_url' && c[1] === 't'), true);
  eq('short links back', made.filter((l) => l.short).map((l) => l.short), ['https://cgo.ac/fbEN_US', 'https://cgo.ac/twEN_US']);
  eq('one failure kept on its own', made.filter((l) => l.error).map((l) => [l.label, l.error]), [['Hrvatska', 'form not found'], ['Bad', 'Not a citizengo.org petition or donate.citizengo.org give page.']]);
  eq('args not returned', made.some((l) => l.args), false);

  console.log('history');
  const teams = [{ id: 'us', accounts: [{ key: 'us-fb', name: 'CitizenGO USA', platform: 'facebook' }, { key: 'us-x', name: '@CitizenGO_USA', handle: 'CitizenGO_USA', platform: 'x' }] }];
  const hist = [
    { platform: 'facebook', account_label: 'CitizenGO USA', posted_at: '2026-12-01', full_url: USA, campaign_code: 'en_us-2026_11_26-ye2026_sm_victories_carousel-fma-md_na-gl-ot-682-fb1', owner: 'fma' },
    { platform: 'x', account_label: '@CitizenGO_USA', posted_at: '2026-12-01', full_url: USA.replace('FB1', 'TW1'), campaign_code: 'en_us-2026_11_26-ye2026_sm_victories_carousel-fma-md_na-gl-ot-682-tw1', owner: 'fma' },
    { platform: 'facebook', account_label: 'CitizenGO Hrvatska', posted_at: '2026-12-01', full_url: HR, campaign_code: 'hr_hr-2026_11_26-ye2026_sm_victories_carousel-fma-md_na-gl-ot-688-fb1', owner: 'fma' },
    { platform: 'facebook', account_label: 'CitizenGO USA', posted_at: '2026-11-01', full_url: 'https://donate.citizengo.org/en-us/md/?fundraising_id=999', campaign_code: 'en_us-2026_11_01-other_thing-fma-md_na-gl-ot-999-fb1', owner: 'fma' },
  ];
  const hr = B.rowsFromHistory(hist.slice(0, 3), B.accountIndex(teams));
  eq('one row per page', hr.map((r) => r.label), ['en-us', 'hr-hr']);
  eq('accounts matched to desk accounts', hr[0].accounts.map((a) => [a.key, a.platform]), [['us-fb', 'facebook'], ['us-x', 'x']]);
  eq('unknown accounts kept by name', hr[1].accounts.map((a) => [a.key, a.name]), [[null, 'CitizenGO Hrvatska']]);
  eq('history pattern', B.historyPattern('YE2026_SM'), '%-ye2026_sm%');
  eq('posts in a series', B.postsFromHistory(hist, 'YE2026_SM').map((x) => [x.post, x.links, x.owners]), [['Victories Carousel', 3, ['FMA']]]);
  eq('other countries of a page', B.siblingsFromHistory(hist, B.parseDest(USA)).map((x) => x.url), [HR]);
  eq('no siblings for a page never used', B.siblingsFromHistory(hist, B.parseDest('https://donate.citizengo.org/fr-fr/md/?fundraising_id=5')), []);

  console.log('Copilot\'s offer');
  const caps = B.capabilitiesFrom({ tools: [
    { name: 'generate_social_url', inputSchema: { properties: { assetType: { enum: ['petition', 'fundraising_form'] }, fundraisingId: { type: 'number' }, petitionId: {} } } },
    { name: 'get_petition_translations', description: 'Other language versions of a petition', inputSchema: { properties: { petitionId: {} } } },
    { name: 'create_campaign', description: 'translations too' } ] });
  eq('give args read from the tool list', caps.give, { assetType: 'fundraising_form', idField: 'fundraisingId', idType: 'number' });
  eq('a read-only lookup found, never a write tool', caps.lookup, { name: 'get_petition_translations', input: ['petitionId'] });
  eq('nothing offered', B.capabilitiesFrom({ tools: [{ name: 'generate_social_url', inputSchema: { properties: { assetType: { enum: ['petition'] } } } }] }).give, null);

  console.log('engine_bulk_links');
  const D = require('../lib/desk');
  const db = { engine_copilot_people: [], engine_link_batches: [], engine_people: [{ who: 'filip', initials: 'FMA' }], link_posts: hist };
  D.pg = async (method, path, body) => {
    const [table, qs] = path.split('?');
    const params = new URLSearchParams(qs || '');
    const rows = db[table] || (db[table] = []);
    const eqOf = (k) => { const v = params.get(k); return v && v.startsWith('eq.') ? v.slice(3) : null; };
    if (method === 'GET') {
      let out = rows.slice();
      for (const [k, v] of params) { if (v.startsWith('eq.')) out = out.filter((r) => String(r[k]) === v.slice(3)); if (v.startsWith('ilike.')) { const re = new RegExp('^' + v.slice(6).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*') + '$', 'i'); out = out.filter((r) => re.test(String(r[k] || ''))); } }
      return out;
    }
    if (method === 'POST') { const key = table === 'engine_copilot_people' ? 'who' : 'id'; const i = rows.findIndex((r) => r[key] === body[key]); if (i >= 0) Object.assign(rows[i], body); else rows.push({ ...body, created_at: new Date(NOW).toISOString() }); return null; }
    if (method === 'PATCH') { for (const r of rows) if (r.who === eqOf('who') && (!params.get('refresh_token') || r.refresh_token === eqOf('refresh_token'))) Object.assign(r, body); return null; }
    return null;
  };
  const C = require('../lib/copilot');
  const realFetch = global.fetch;
  const copilotCalls = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    const res = (obj) => ({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => obj, text: async () => JSON.stringify(obj) });
    if (u.endsWith('/oauth/register')) return res({ client_id: 'cid' });
    if (u === C.TOKEN_URL) return res({ access_token: 'tok-filip', refresh_token: 'r1', expires_in: 3600 });
    if (u === C.MCP) {
      const b = JSON.parse(opts.body);
      copilotCalls.push([b.method, opts.headers.Authorization]);
      if (b.method === 'tools/list') return res({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'generate_social_url', inputSchema: { properties: { assetType: { enum: ['petition', 'fundraising'] }, fundraisingId: {} } } }] } });
      const a = b.params.arguments;
      return res({ jsonrpc: '2.0', id: 1, result: { structuredContent: { shortUrl: `https://cgo.ac/s${a.listCode}${a.platformCode}`, fullUrl: 'https://x', campaignName: `${a.listCode}-2026_12_02-YE2026_SM_Thank_You_Video-FMA-MD_NA-GL-OT-1-FB1` } } });
    }
    throw new Error('unexpected fetch ' + u);
  };
  const T = require('../lib/bulklinks-tool');
  const ctx = { maintainer: false, myTeams: { pl: 'editor' } };
  const st = await T.handle({}, { action: 'status' }, { who: 'filip', ctx, teams });
  eq('signed out: a sign-in address with our callback', [st.copilot.connected, /redirect_uri=https%3A%2F%2Fmeta-organic-reporting\.vercel\.app%2Fapi%2Fdesk%3Fop%3Dcopilot_cb/.test(st.copilot.sign_in_url)], [false, true]);
  const refused = await T.handle({}, { action: 'make', series: 'YE2026_SM', post: 'P', rows: [{ url: USA }] }, { who: 'filip', ctx, teams });
  eq('make refused until signed in', [refused.ok, refused.code, !!refused.sign_in_url], [false, 'COPILOT_SIGNED_OUT', true]);
  const state = new URL(refused.sign_in_url).searchParams.get('state');
  eq('an older sign-in address stops working', (await T.finishSignIn({ state: new URL(st.copilot.sign_in_url).searchParams.get('state'), code: 'c' })).ok, false);
  eq('bad state refused', (await T.finishSignIn({ state: 'x', code: 'c' })).ok, false);
  eq('callback signs Filip in', await T.finishSignIn({ state, code: 'c' }), { ok: true, who: 'filip' });
  eq('state used once', (await T.finishSignIn({ state, code: 'c' })).ok, false);
  const ser = await T.handle({}, { action: 'series', series: 'YE2026_SM' }, { who: 'filip', ctx, teams });
  eq('series from our posts', [ser.from, ser.rows.length, ser.settings.ask, ser.settings.networks, ser.posts.map((x) => x.post)], ['posts', 2, 'monthly', ['facebook', 'x'], ['Victories Carousel']]);
  const out = await T.handle({}, { action: 'make', series: 'YE2026_SM', post: 'Thank you video', settings: ser.settings, rows: ser.rows, via: 'desk' }, { who: 'filip', ctx, teams });
  eq('made with Filip\'s token', [out.made, out.failed, copilotCalls.every((c) => c[1] === 'Bearer tok-filip')], [3, 0, true]);
  eq('batch saved with who made it', db.engine_link_batches.map((b) => [b.series, b.post, b.made_by, b.made_via, b.owner, b.links.length]), [['YE2026_SM', 'Thank you video', 'filip', 'desk', 'FMA', 3]]);
  eq('owner learnt from the code', db.engine_copilot_people[0].owner, 'FMA');
  const ser2 = await T.handle({}, { action: 'series', series: 'ye2026_sm' }, { who: 'filip', ctx, teams });
  eq('series now from its last batch', [ser2.from, ser2.posts.map((x) => x.post)], ['batch', ['Thank you video', 'Victories Carousel']]);
  const bl = await T.handle({}, { action: 'batches' }, { who: 'filip', ctx, teams });
  eq('batches list', bl.batches.map((b) => [b.post, b.made, b.made_by]), [['Thank you video', 3, 'filip']]);
  const f = await T.handle({}, { action: 'find', url: USA }, { who: 'filip', ctx, teams });
  eq('find the other countries', [f.page.locale, f.others.map((o) => o.label)], ['en-us', ['hr-hr']]);
  eq('outsiders refused', (await T.handle({}, { action: 'batches' }, { who: 'x', ctx: { maintainer: false, myTeams: {} }, teams })).ok, false);
  global.fetch = realFetch;
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
