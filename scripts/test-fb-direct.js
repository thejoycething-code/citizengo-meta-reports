#!/usr/bin/env node
'use strict';
// Facebook direct in hand-off mode (Chris, 30 Nov 2026): config/handoff.json
// "direct": ["facebook"] (or ENGINE_DIRECT_PLATFORMS) makes the engine post
// Facebook itself while Instagram and X stay Asana tasks.
// Usage: node scripts/test-fb-direct.js
process.env.ENGINE_HANDOFF_MODE = '1';
process.env.ENGINE_DIRECT_PLATFORMS = 'facebook';

const H = require('../lib/handoff');
const E = require('../lib/engine');
const P = require('../lib/publish');
const A = require('../lib/asana');

let passed = 0, failed = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${name}`); passed++; } else { console.log(`  FAIL  ${name}\n          expected ${e}\n          got      ${a}`); failed++; }
}

const NOW = Date.parse('2026-11-30T12:00:00Z');
const team = { id: 'uk', accounts: [{ key: 'uk-fb', platform: 'facebook' }, { key: 'sc-fb', platform: 'facebook' }, { key: 'uk-ig', platform: 'instagram' }, { key: 'uk-x', platform: 'x' }] };
const mixed = { posting: { destinations: ['uk-fb', 'uk-ig', 'uk-x'], at: '2026-11-30T11:00:00Z', handoff: { at: '2026-11-30T09:00:00Z', by: 'chris' } }, review: { action: 'approve', by: 'chris' } };
const fbOnly = { posting: { destinations: ['uk-fb', 'sc-fb'], at: '2026-11-30T11:00:00Z', handoff: { at: '2026-11-30T09:00:00Z', by: 'chris' } }, review: { action: 'approve', by: 'chris' } };
const post = (id, doc, extra = {}) => ({ id, team_id: 'uk', status: 'scheduled', version: 1, post_at: '2026-11-30T11:00:00Z', doc: JSON.parse(JSON.stringify(doc)), ...extra });

// The switch
eq('switch: env lists facebook', H.direct(), ['facebook']);
eq('switch: junk and X are ignored', H.direct({ ENGINE_DIRECT_PLATFORMS: 'facebook, x, tiktok' }), ['facebook']);
eq('switch: "none" means everything by hand', H.direct({ ENGINE_DIRECT_PLATFORMS: 'none' }), []);
eq('switch: the repo default is off (empty)', H.direct({}), []);
eq('info: shows the direct platforms', H.info().direct, ['facebook']);

// Publisher: only Facebook is due
eq('plan: Facebook due, Instagram left to the task', P.plan([post('a', mixed)], [team], NOW, []).map((x) => [x.slot, x.action]), [['uk-fb', 'publish']]);
eq('plan: nothing due with direct empty', P.plan([post('a', mixed)], [team], NOW, [], { handoff: true, direct: [] }), []);
eq('plan: hand-off off still posts both', P.plan([post('a', mixed)], [team], NOW, [], { handoff: false }).map((x) => x.slot), ['uk-fb', 'uk-ig']);
eq('allOut: Facebook out, Instagram and X still by hand', P.allOut(post('a', { ...mixed, published: { 'uk-fb': { id: '1' } } }), [team]), { done: true, handOnly: true });
eq('allOut: Facebook-only post is fully out', P.allOut(post('b', { ...fbOnly, published: { 'uk-fb': { id: '1' }, 'sc-fb': { id: '2' } } }), [team]), { done: true, handOnly: false });

// Approving needs a Facebook right, nothing else
eq('approve: Facebook needs the right', E.transition({ from: 'hold', action: 'approve', doc: mixed, team, rights: [], handoff: true, direct: ['facebook'] }).ok, false);
eq('approve: with the Facebook right, Instagram needs none', E.transition({ from: 'hold', action: 'approve', doc: mixed, team, rights: [{ account_key: 'uk-fb' }], handoff: true, direct: ['facebook'] }), { ok: true, status: 'scheduled' });
eq('save: adding Scotland Facebook needs its right', E.saveAllowed({ status: 'scheduled', before: mixed, after: { posting: { destinations: ['uk-fb', 'sc-fb', 'uk-ig'] } }, team, rights: [{ account_key: 'uk-fb' }], handoff: true, direct: ['facebook'] }).ok, false);
eq('save: adding Instagram needs nothing', E.saveAllowed({ status: 'scheduled', before: fbOnly, after: { posting: { destinations: ['uk-fb', 'sc-fb', 'uk-ig'] } }, team, rights: [{ account_key: 'uk-fb' }, { account_key: 'sc-fb' }], handoff: true, direct: ['facebook'] }), { ok: true });

// Asana: no Facebook calendars
eq('task: Instagram and X calendars only', A.taskFor(post('a', mixed)).calendars.map((c) => c.key), ['uk-ig', 'uk-x']);
eq('task: none for a Facebook-only post', A.stepFor(post('b', fbOnly), { now: NOW }), null);
eq('task: mixed post still gets one', A.stepFor(post('a', mixed), { now: NOW }), 'create');
eq('task: closed hand-posted part is never remade', A.stepFor(post('a', { ...mixed, posting: { ...mixed.posting, asanaClosedAt: '2026-11-30T11:30:00Z' } }), { now: NOW }), null);

(async () => {
  const { run } = require('../collector/publish');
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const db = { posts: [], events: [] };
  const store = {
    async engineTeams() { return [team]; },
    async enginePosts({ statuses } = {}) { return clone(db.posts.filter((p) => !statuses || statuses.includes(p.status))); },
    async enginePost(id) { const p = db.posts.find((x) => x.id === id); return p ? clone(p) : null; },
    async engineUpdatePost(id, version, fields) { const p = db.posts.find((x) => x.id === id && x.version === version); if (!p) return null; Object.assign(p, fields, { version: version + 1 }); return clone(p); },
    async engineEvent(r) { db.events.push(r); },
    async enginePauses() { return []; },
    async engineRights() { return []; },
    async enginePageToken() { return null; },
    async engineMediaDownload() { return Buffer.from('x'); },
    async engineCacheSet() {},
  };
  const calls = [];
  const asanaFetch = async (url, opts = {}) => {
    const u = new URL(url); const m = opts.method || 'GET';
    calls.push({ m, path: u.pathname });
    const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
    if (m === 'GET' && /\/tasks\/T\d$/.test(u.pathname)) return ok({ completed: true, completed_at: '2026-11-30T11:10:00Z', custom_fields: [{ name: 'Post link', text_value: 'https://www.instagram.com/p/abc/' }] });
    return ok({});
  };
  const ready = (id, published) => {
    const doc = clone(mixed);
    doc.posting.asanaTaskGid = 'T' + id.slice(-1); doc.posting.asanaSig = 'same'; doc.posting.asanaStage = 'ready';
    if (published) doc.published = published;
    const p = post(id, doc);
    p.doc.posting.asanaSig = A.sigOf(p);
    return p;
  };
  // Task completed before Facebook went out: stays scheduled, hand-posted part filed.
  db.posts = [ready('p1', null), ready('p2', { 'uk-fb': { id: '9', at: '2026-11-30T11:00:00Z', by: 'chris' } })];
  // p1's Facebook time is in the future so the publisher doesn't try it here.
  db.posts[0].doc.posting.at = '2026-11-30T15:00:00Z'; db.posts[0].post_at = '2026-11-30T15:00:00Z';
  db.posts[0].doc.posting.asanaSig = A.sigOf(db.posts[0]);
  await run({ store, privateKey: 'x', live: true, now: NOW, log: () => {}, asanaToken: 'tok', asanaFetch });
  const [p1, p2] = db.posts;
  eq('task done first: post waits for Facebook', [p1.status, !!p1.doc.posting.asanaClosedAt, !!(p1.doc.published || {})['uk-ig'], !!(p1.doc.published || {})['uk-fb']], ['scheduled', true, true, false]);
  eq('task done after Facebook: marked posted', [p2.status, p2.doc.published['uk-fb'].byHand || false, p2.doc.published['uk-ig'].byHand], ['posted', false, true]);

  // B2 with Facebook already out: task deleted, post kept and marked posted.
  const late = ready('p3', { 'uk-fb': { id: '9', at: '2026-11-28T11:00:00Z', by: 'chris' } });
  late.post_at = '2026-11-28T09:00:00Z'; late.doc.posting.at = late.post_at; late.doc.posting.asanaSig = A.sigOf(late);
  db.posts = [late];
  const lateFetch = async (url, opts = {}) => { const u = new URL(url); calls.push({ m: opts.method || 'GET', path: u.pathname }); return { ok: true, status: 200, json: async () => ({ data: /\/tasks\/T3$/.test(u.pathname) && !opts.method ? { completed: false } : {} }) }; };
  calls.length = 0;
  await run({ store, privateKey: 'x', live: true, now: NOW, log: () => {}, asanaToken: 'tok', asanaFetch: lateFetch });
  const p3 = db.posts[0];
  eq('B2 partial: task deleted', calls.some((c) => c.m === 'DELETE' && /\/tasks\/T3$/.test(c.path)), true);
  eq('B2 partial: post kept, not in the Bin', [p3.status, !!p3.doc.missed.partial], ['posted', true]);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
