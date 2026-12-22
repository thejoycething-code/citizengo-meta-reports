#!/usr/bin/env node
'use strict';
// These tests cover the engine publishing itself; hand-off mode has its own (test-handoff.js).
process.env.ENGINE_HANDOFF_MODE = '0';
// Pins the Content Engine rules (lib/engine.js) and tools (mcp/engine-tools.js)
// against an in-memory store: who sees which team's posts and calendar, that
// approving needs publishing rights, that stale saves are refused, and that
// copying another team's post lands in your own team. No credentials needed.
// Usage: node scripts/test-engine.js

const E = require('../lib/engine');
const { ENGINE_TOOLS } = require('../mcp/engine-tools');

let passed = 0, failed = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${name}`); passed++; }
  else { console.log(`  FAIL  ${name}\n          expected ${e}\n          got      ${a}`); failed++; }
}

function memoryStore() {
  const db = {
    teams: [
      { id: 'de', name: 'Germany', flag: '🇩🇪', accounts: [{ key: 'de-fb', platform: 'facebook' }, { key: 'de-x', platform: 'x' }] },
      { id: 'at', name: 'Austria', flag: '🇦🇹', accounts: [{ key: 'at-fb', platform: 'facebook' }] },
      { id: 'uk', name: 'United Kingdom', flag: '🇬🇧', accounts: [{ key: 'uk-fb', platform: 'facebook' }, { key: 'sc-fb', platform: 'facebook' }, { key: 'uk-x', platform: 'x' }] },
    ],
    members: [{ team_id: 'de', who: 'greg', role: 'editor' }, { team_id: 'at', who: 'tamara@example.org', role: 'editor' }, { team_id: 'uk', who: 'chris', role: 'admin' }],
    rights: [{ who: 'greg', account_key: 'de-fb' }, { who: 'tamara@example.org', account_key: 'at-fb' }, { who: 'chris', account_key: 'uk-fb' }],
    posts: [], events: [],
    keyDates: [{ team_id: null, starts: '2026-11-20', title: "Universal Children's Day" }, { team_id: 'de', starts: '2026-11-22', title: 'Totensonntag' }, { team_id: 'at', starts: '2026-11-15', title: 'Leopolditag' }],
  };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  return {
    db,
    async engineTeams() { return clone(db.teams); },
    async engineMembers({ who }) { return clone(db.members.filter((m) => m.who.toLowerCase() === String(who).toLowerCase())); },
    async engineRights({ who }) { return clone(db.rights.filter((r) => r.who.toLowerCase() === String(who).toLowerCase())); },
    async enginePosts({ team_ids, statuses, from, to } = {}) {
      return clone(db.posts.filter((p) => (!team_ids || team_ids.includes(p.team_id)) && (!statuses || statuses.includes(p.status))
        && (!from || (p.post_at && p.post_at >= from)) && (!to || (p.post_at && p.post_at < to))));
    },
    async enginePost(id) { const p = db.posts.find((x) => x.id === id); return p ? clone(p) : null; },
    async engineInsertPost(row) { const p = { version: 1, updated_at: 'now', created_at: new Date().toISOString(), ...row }; db.posts.push(p); return clone(p); },
    async engineUpdatePost(id, version, fields) {
      const p = db.posts.find((x) => x.id === id && x.version === version);
      if (!p) return null;
      Object.assign(p, fields, { version: version + 1 });
      return clone(p);
    },
    async engineEvent(row) { db.events.push(row); },
    async engineMediaUpload(path, buf) { db.media = db.media || {}; db.media[path] = buf.length; return path; },
    async engineMediaList(prefix) { return Object.entries(db.media || {}).filter(([k]) => k.startsWith(prefix + '/')).map(([k, size]) => ({ name: k.slice(prefix.length + 1), size })); },
    async enginePauses() { return clone((db.pauses || []).filter((p) => !p.resumed_at)); },
    async engineInsertPause(row) { db.pauses = db.pauses || []; const p = { id: db.pauses.length + 1, paused_at: new Date().toISOString(), until: null, resumed_at: null, ...row }; db.pauses.push(p); return clone(p); },
    async engineResumePause(id, who) { const p = (db.pauses || []).find((x) => x.id === id && !x.resumed_at); if (!p) return null; Object.assign(p, { resumed_at: new Date().toISOString(), resumed_by: who }); return clone(p); },
    async engineRequests({ team_ids, statuses }) {
      return clone((db.requests || []).filter((r) => team_ids.includes(r.team_id) && (!statuses || statuses.includes(r.status))));
    },
    async engineInsertRequest(row) { db.requests = db.requests || []; const r = { id: db.requests.length + 1, status: 'open', ...row }; db.requests.push(r); return clone(r); },
    async engineUpdateRequest(id, fields) { const r = (db.requests || []).find((x) => x.id === id && x.status === 'open'); if (!r) return null; Object.assign(r, fields); return clone(r); },
    async engineEvergreen({ team_ids }) { return clone((db.evergreen || []).filter((r) => team_ids.includes(r.team_id))); },
    async engineInsertEvergreen(row) { db.evergreen = db.evergreen || []; const r = { id: db.evergreen.length + 1, status: 'active', snoozed_until: null, ...row }; db.evergreen.push(r); return clone(r); },
    async engineUpdateEvergreen(id, fields) { const r = (db.evergreen || []).find((x) => x.id === id); if (!r) return null; Object.assign(r, fields); return clone(r); },
    async engineKeyDates({ team_ids, from, to }) {
      return clone(db.keyDates.filter((k) => (k.team_id === null || team_ids.includes(k.team_id)) && k.starts < to && (k.ends || k.starts) >= from));
    },
  };
}
const tool = (name) => ENGINE_TOOLS.find((t) => t.name === name).handler;
const call = async (store, name, args, who) => JSON.parse((await tool(name)(store, args, { who })).text);
const callErr = async (store, name, args, who) => { try { await tool(name)(store, args, { who }); return null; } catch (e) { return e.code; } };

(async () => {
  // Pure rules.
  eq('board status: pending → review', E.fromBoardStatus('pending'), 'review');
  eq('board status: approved with a future time → scheduled', E.fromBoardStatus('approved', '2030-01-01T08:00:00Z'), 'scheduled');
  eq('board status: approved with no time → hold', E.fromBoardStatus('approved', null), 'hold');
  eq('board status: archived (purged reject) → rejected', E.fromBoardStatus('archived'), 'rejected');
  {
    const { toRow, upsertSql } = require('./engine-import-board');
    const now = Date.parse('2026-11-01T00:00:00Z');
    const r = toRow('sc-20261012-x', { status: 'approved', title: "Scotland's vote", posting: { destinations: ['sc-fb'], at: '2026-11-04T18:00:00Z' } }, now).row;
    eq('import: Scotland draft goes to the UK team, approved with a future time → scheduled, status not kept in doc', [r.team_id, r.status, r.post_at, 'status' in r.doc], ['uk', 'scheduled', '2026-11-04T18:00:00.000Z', false]);
    eq('import: ids with no team are skipped', !!toRow('de-1', {}).skip, true);
    const sql = upsertSql([r]);
    eq('import SQL: quotes escaped, only untouched posts refreshed', [sql.includes("'Scotland''s vote'"), /where engine_posts\.updated_by = 'import'/.test(sql)], [true, true]);
  }
  {
    const K = require('./engine-key-dates');
    eq('key dates: single day, week, and a span across years', [K.parseWhen('**Sun 8 Nov 2026**'), K.parseWhen('15–22 Nov 2026'), K.parseWhen('18 Dec 2026 – 4 Jan 2027')],
      [{ starts: '2026-11-08', ends: null }, { starts: '2026-11-15', ends: '2026-11-22' }, { starts: '2026-12-18', ends: '2027-01-04' }]);
    eq('key dates: no firm date, no row', [K.parseWhen('Mid-Jan 2027'), K.parseWhen('Oct 2026 (month)')], [null, null]);
    const md = '| Date | Occasion | a | b | c |\n| Fri 27 Nov 2026 | Hospice Funding Bill, Second Reading | x | y | verified |\n| Sat 11 Sep 2027 | 1 year since the Commons defeated the bill | x | y | verified |\n| **Sun 7 Mar 2027** | **Mothering Sunday** | Motherhood | Thank you | verified |';
    eq('key dates: sittings left out, anniversaries kept, Mothering Sunday is the team\'s Mother\'s Day', K.teamDates(md, 'uk').map((r) => [r.starts, r.kind]), [['2027-09-11', 'key'], ['2027-03-07', 'mothers_day']]);
  }
  eq('merge: objects merge, arrays replace, null removes', E.mergeDoc({ a: { x: 1, y: 2 }, l: [1, 2], k: 1 }, { a: { y: 3 }, l: [9], k: null }), { a: { x: 1, y: 3 }, l: [9] });
  eq('post times: per-account time wins, earliest first', E.postAt({ posting: { destinations: ['uk-fb', 'uk-x'], at: '2026-11-03T14:00:00Z', times: { 'uk-x': '2026-11-03T10:00:00Z' } } }), '2026-11-03T10:00:00.000Z');

  {
    const { toRow, applyRows } = require('./engine-import-board');
    const s2 = memoryStore();
    const rows = [toRow('uk-a', { status: 'pending', title: 'A' }).row, toRow('uk-b', { status: 'pending', title: 'B' }).row];
    eq('import apply: first run inserts', await applyRows(s2, rows), { inserted: 2, refreshed: 0, kept: 0 });
    await s2.engineUpdatePost('uk-b', 1, { title: 'B edited', updated_by: 'chris' });
    eq('import apply: re-run refreshes untouched posts, keeps ones edited in the engine', [await applyRows(s2, rows), s2.db.posts.find((p) => p.id === 'uk-b').title], [{ inserted: 0, refreshed: 1, kept: 1 }, 'B edited']);
  }

  const store = memoryStore();
  const docDe = { title: 'Wahlrecht', posting: { destinations: ['de-fb', 'de-x'], at: '2026-11-05T14:00:00Z' } };
  const de = await call(store, 'engine_create', { team: 'de', doc: docDe, id: 'de-1' }, 'greg');
  eq('greg creates a German post', [de.ok, de.post.status, de.post.post_at], [true, 'review', '2026-11-05T14:00:00.000Z']);
  eq('greg cannot add to Austria', await callErr(store, 'engine_create', { team: 'at', doc: {} }, 'greg'), 'ENGINE_NOT_MEMBER');
  await call(store, 'engine_create', { team: 'at', doc: { title: 'Lebensschutz', posting: { destinations: ['at-fb'], at: '2026-11-06T09:00:00Z' } }, id: 'at-1' }, 'tamara@example.org');

  eq('tamara cannot open the German desk', await callErr(store, 'engine_posts', { team: 'de' }, 'tamara@example.org'), 'ENGINE_NOT_MEMBER');
  eq('tamara cannot read a German post by id', await callErr(store, 'engine_post', { id: 'de-1' }, 'tamara@example.org'), 'ENGINE_NOT_FOUND');
  eq('anonymous is turned away', await callErr(store, 'engine_me', {}, 'anonymous'), 'ENGINE_SIGN_IN');

  let cal = await call(store, 'engine_calendar', { from: '2026-11-01', to: '2026-11-30' }, 'tamara@example.org');
  eq('calendar: German draft hidden from tamara, her own shows', cal.items.map((i) => i.id), ['at-1']);
  eq('calendar key dates: CitizenGO-wide plus her own team, not Germany\'s', cal.key_dates.map((k) => k.title).sort(), ['Leopolditag', "Universal Children's Day"]);

  // Approving: rights and versions.
  let st = await call(store, 'engine_status', { id: 'de-1', version: 1, action: 'approve' }, 'greg');
  eq('greg approves (de-x is posted by hand, needs no right)', [st.ok, st.post && st.post.status], [true, 'scheduled']);
  cal = await call(store, 'engine_calendar', { from: '2026-11-01', to: '2026-11-30' }, 'tamara@example.org');
  const g = cal.items.find((i) => i.id === 'de-1');
  eq('calendar: scheduled German post visible to tamara, read-only, no working text', [!!g, g && g.editable, g && g.text], [true, false, undefined]);

  const stale = await call(store, 'engine_save', { id: 'de-1', version: 1, patch: { title: 'old' } }, 'greg');
  eq('save pinned to an old version is a conflict', [stale.ok, stale.conflict], [false, true]);
  const add = await call(store, 'engine_save', { id: 'de-1', version: 2, patch: { posting: { destinations: ['de-fb', 'at-fb'] } } }, 'greg');
  eq('scheduled post: cannot add an account greg cannot publish to', [add.ok, /at-fb/.test(add.error)], [false, true]);
  const edit = await call(store, 'engine_save', { id: 'de-1', version: 2, patch: { firstComment: 'Jetzt unterschreiben' } }, 'greg');
  eq('scheduled post stays editable', [edit.ok, edit.post.status, edit.post.version], [true, 'scheduled', 3]);

  {
    const db = store.db;
    db.teams.push({ id: 'scotland', name: 'Scotland', accounts: [{ key: 'sc-fb', platform: 'facebook' }, { key: 'sc-ig', platform: 'instagram' }] });
    db.members.push({ team_id: 'scotland', who: 'chris', role: 'admin' });
    const r = await call(store, 'engine_create', { team: 'uk', doc: { title: 'Holyrood', account: 'scotland' }, id: 'sc-move' }, 'chris');
    eq('Scotland drafts made for uk go to the Scotland board', r.post.team_id, 'scotland');
    const u = await call(store, 'engine_create', { team: 'uk', doc: { title: 'Westminster', account: 'uk' }, id: 'uk-stay' }, 'chris');
    eq('UK drafts stay on the UK board', u.post.team_id, 'uk');
    for (const id of ['sc-move', 'uk-stay']) db.posts.splice(db.posts.findIndex((p) => p.id === id), 1);
    db.events = db.events.filter((e) => !['sc-move', 'uk-stay'].includes(e.post_id));
    db.teams.pop(); db.members.pop();
  }
  await call(store, 'engine_create', { team: 'uk', doc: { title: 'Lords', posting: { destinations: ['uk-fb', 'sc-fb'], at: '2026-11-02T14:00:00Z' } }, id: 'uk-1' }, 'chris');
  st = await call(store, 'engine_status', { id: 'uk-1', version: 1, action: 'approve' }, 'chris');
  eq('approve refused without a right for every Meta account', [st.ok, /sc-fb/.test(st.error)], [false, true]);
  st = await call(store, 'engine_status', { id: 'uk-1', version: 1, action: 'changes' }, 'chris');
  eq('changes needs a note', st.ok, false);
  st = await call(store, 'engine_status', { id: 'uk-1', version: 1, action: 'hold' }, 'chris');
  eq('hold works from review', [st.ok, st.post.status], [true, 'hold']);

  eq('posted: only once scheduled or on hold, and needs no publishing right', [E.transition({ from: 'review', action: 'posted' }).ok, E.transition({ from: 'scheduled', action: 'posted', doc: { posting: { destinations: ['sc-fb'] } }, rights: [] }).status], [false, 'posted']);
  eq('reopen: a scheduled post can go back to review', E.transition({ from: 'scheduled', action: 'reopen' }).status, 'review');

  // Plan: requests to draft a post for a date.
  eq('request: past dates and blank titles refused', [E.checkRequest({ for_date: '2026-10-01', title: 'x' }, new Date('2026-11-01')).ok, E.checkRequest({ for_date: '2026-11-08', title: ' ' }, new Date('2026-11-01')).ok], [false, false]);
  const rq = await call(store, 'engine_request', { action: 'create', team: 'uk', for_date: '2099-11-08', title: 'Remembrance Sunday', angle: 'Respectful poppy post', source: 'key_date' }, 'chris');
  eq('chris asks for a Remembrance Sunday draft', [rq.ok, rq.request.status, rq.request.requested_by, rq.request.source], [true, 'open', 'chris', 'key_date']);
  eq('greg cannot plan for the UK', await callErr(store, 'engine_request', { action: 'create', team: 'uk', for_date: '2099-11-08', title: 'x' }, 'greg'), 'ENGINE_NOT_MEMBER');
  eq('greg cannot see or cancel UK requests', [await callErr(store, 'engine_requests', { team: 'uk' }, 'greg'), (await call(store, 'engine_request', { action: 'cancel', id: rq.request.id }, 'greg')).ok], ['ENGINE_NOT_MEMBER', false]);
  const dr = await call(store, 'engine_request', { action: 'drafted', id: rq.request.id, post_id: 'uk-1' }, 'chris');
  eq('the daily engine marks it drafted with the new post', [dr.ok, dr.request.status, dr.request.post_id], [true, 'drafted', 'uk-1']);
  eq('a drafted request cannot be cancelled', (await call(store, 'engine_request', { action: 'cancel', id: rq.request.id }, 'chris')).ok, false);
  eq('the plan lists open and drafted requests', (await call(store, 'engine_requests', { team: 'uk' }, 'chris')).requests.map((r) => r.status), ['drafted']);

  // Evergreen bank: due 10 weeks after it last went out.
  const nov1 = new Date('2026-11-01T09:00:00Z');
  eq('evergreen: 18 weeks since → due; 7 weeks → coming; 2 weeks → resting; retired stays retired',
    [E.evergreenState({ last_out: '2026-06-26' }, nov1).state, E.evergreenState({ last_out: '2026-09-13' }, nov1).state, E.evergreenState({ last_out: '2026-10-18' }, nov1).state, E.evergreenState({ last_out: '2026-06-26', status: 'retired' }, nov1).state],
    ['due', 'coming', 'resting', 'retired']);
  eq('evergreen: a snooze pushes the due date', E.evergreenState({ last_out: '2026-06-26', snoozed_until: '2026-11-29' }, nov1), { state: 'coming', due_on: '2026-11-29', weeks_since: 18 });
  eq('evergreen: due date is 10 weeks on', E.evergreenState({ last_out: '2026-08-13' }, nov1).due_on, '2026-10-22');
  eq('evergreen add: needs a title and a past date', [E.checkEvergreen({ title: '', last_out: '2026-06-26' }).ok, E.checkEvergreen({ title: 'x', last_out: '2099-01-01' }).ok, E.checkEvergreen({ title: 'x', last_out: '2026-06-26', url: 'javascript:alert(1)' }).ok], [false, false, false]);
  const eg = await call(store, 'engine_evergreen_update', { action: 'add', team: 'uk', title: 'Pray for the persecuted Church in Nigeria', last_out: '2026-06-26', url: 'https://www.facebook.com/reel/1', format: 'Reel', account_key: 'uk-fb', result: '10.4x, 821 shares', why: 'Red Wednesday' }, 'chris');
  eq('chris adds a past winner to the UK bank', [eg.ok, eg.post.status, eg.post.added_by], [true, 'active', 'chris']);
  eq('greg cannot add to or see the UK bank', [await callErr(store, 'engine_evergreen_update', { action: 'add', team: 'uk', title: 'x', last_out: '2026-06-26' }, 'greg'), await callErr(store, 'engine_evergreen', { team: 'uk' }, 'greg'), (await call(store, 'engine_evergreen_update', { action: 'retire', id: eg.post.id }, 'greg')).ok], ['ENGINE_NOT_MEMBER', 'ENGINE_NOT_MEMBER', false]);
  const fd = await call(store, 'engine_request', { action: 'create', team: 'uk', for_date: '2099-11-18', title: 'Fresh: Pray for Nigeria', source: 'evergreen', evergreen_id: eg.post.id }, 'chris');
  eq('a fresh draft is a Plan request tied to the bank post', [fd.ok, fd.request.source, fd.request.evergreen_id], [true, 'evergreen', eg.post.id]);
  eq('a fresh draft needs a post from the same team\'s bank', (await call(store, 'engine_request', { action: 'create', team: 'uk', for_date: '2099-11-18', title: 'x', source: 'evergreen', evergreen_id: 99 }, 'chris')).ok, false);
  let bank = await call(store, 'engine_evergreen', { team: 'uk' }, 'chris');
  eq('the bank shows it due, with the open request', [bank.posts[0].state, bank.posts[0].requested && bank.posts[0].requested.for_date], ['due', '2099-11-18']);
  await call(store, 'engine_evergreen_update', { action: 'snooze', id: eg.post.id }, 'chris');
  bank = await call(store, 'engine_evergreen', { team: 'uk' }, 'chris');
  eq('snooze: 4 weeks, so it is coming up again, not due', bank.posts[0].state, 'coming');
  const wo = await call(store, 'engine_evergreen_update', { action: 'went_out', id: eg.post.id, last_out: new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10) }, 'chris');
  eq('a fresh version went out: it rests, and the snooze is cleared', [wo.post.state, wo.post.snoozed_until], ['resting', null]);

  // Slice 2: Connect Facebook.
  const teamsFb = [{ id: 'uk', accounts: [{ key: 'uk-fb', platform: 'facebook', page_id: '105' }, { key: 'uk-ig', platform: 'instagram', ig_id: '178' }, { key: 'sc-fb', platform: 'facebook', page_id: '120' }, { key: 'sc-ig', platform: 'instagram', handle: 'citizengo_scotland' }, { key: 'uk-x', platform: 'x' }] }];
  const pagesFb = [
    { id: '105', name: 'Citizen GO UK', tasks: ['CREATE_CONTENT', 'MODERATE'], access_token: 'T1', instagram_business_account: { id: '178', username: 'citizengo_uk' } },
    { id: '120', name: 'Citizen GO Scotland', tasks: ['ANALYZE'], access_token: 'T2', instagram_business_account: { id: '999', username: 'citizengo_scotland' } },
    { id: '777', name: 'Somebody else', tasks: ['CREATE_CONTENT'], access_token: 'T3' },
  ];
  eq('connect: a Page you can post to gives its Facebook and linked Instagram; analyst-only Pages and other Pages give nothing',
    E.rightsFromPages(teamsFb, pagesFb).map((r) => [r.account_key, r.token]), [['uk-fb', 'T1'], ['uk-ig', 'T1']]);
  pagesFb[1].tasks.push('CREATE_CONTENT');
  eq('connect: Instagram matched by handle when the team has no id', E.rightsFromPages(teamsFb, pagesFb).map((r) => r.account_key), ['uk-fb', 'uk-ig', 'sc-fb', 'sc-ig']);
  {
    const F = require('../lib/fbflow');
    const t = F.signLink('s3cret', 'greg', 1000);
    eq('connect link: names the person, ten minutes, tamper-proof', [F.verifyLink('s3cret', t, 2000).who, F.verifyLink('s3cret', t, 1000 + 11 * 60_000), F.verifyLink('other', t, 2000), F.verifyLink('s3cret', t.replace(/^./, 'x'), 2000)], ['greg', null, null, null]);
    const before = { ...process.env };
    Object.assign(process.env, { FB_APP_ID: '1', FB_APP_SECRET: '2', FB_REDIRECT_URI: 'https://x/api/fb/callback', OAUTH_SIGNING_SECRET: 's3cret', ENGINE_TOKEN_PUBLIC_KEY: 'k', PUBLIC_ORIGIN: 'https://meta.example' });
    const link = await call(store, 'engine_connect', {}, 'greg');
    eq('engine_connect: a link for the signed-in person', [link.ok, link.url.startsWith('https://meta.example/api/fb/authorize?t='), F.verifyLink('s3cret', decodeURIComponent(link.url.split('t=')[1])).who], [true, true, 'greg']);
    for (const k of ['FB_APP_ID', 'FB_APP_SECRET', 'FB_REDIRECT_URI', 'OAUTH_SIGNING_SECRET', 'ENGINE_TOKEN_PUBLIC_KEY', 'PUBLIC_ORIGIN']) { if (k in before) process.env[k] = before[k]; else delete process.env[k]; }
    eq('engine_connect: says plainly when it is not switched on', (await call(store, 'engine_connect', {}, 'greg')).configured, false);
    eq('engine_connect: anonymous is turned away', await callErr(store, 'engine_connect', {}, 'anonymous'), 'ENGINE_SIGN_IN');
  }

  // Copy an idea across teams.
  const cp = await call(store, 'engine_copy', { id: 'de-1', to_team: 'at' }, 'tamara@example.org');
  eq('tamara copies the scheduled German post into Austria, without its posting plan', [cp.ok, cp.post.team_id, cp.post.status, cp.post.source_team, !!cp.post.doc.posting], [true, 'at', 'review', 'de', false]);
  eq('tamara cannot copy a German draft she cannot see', await callErr(store, 'engine_copy', { id: 'uk-1', to_team: 'at' }, 'tamara@example.org'), 'ENGINE_NOT_FOUND');

  eq('every change is in the activity log', store.db.events.map((e) => e.action), ['create', 'create', 'approve', 'save', 'create', 'hold', 'create', 'copy']);

  const me = await call(store, 'engine_me', {}, 'chris');
  eq('engine_me: chris sees the UK team and his rights', [me.teams.map((t) => t.id), me.publish_rights], [['uk'], ['uk-fb']]);

  // Bookkeeping on posted and rejected posts (the daily engine after cutover).
  eq('record: results, posted, stale and the Asana fields are bookkeeping', [E.recordAllowed({ results: {}, posted: {}, stale: null }).ok, E.recordAllowed({ posting: { asanaTaskGid: '1', removedAt: 'x' } }).ok], [true, true]);
  eq('record: the post text, the posting time or nothing at all are refused', [E.recordAllowed({ platforms: {} }).ok, E.recordAllowed({ posting: { at: 'x' } }).ok, E.recordAllowed({}).ok], [false, false, false]);
  {
    const p = store.db.posts.find((x) => x.team_id === 'uk');
    p.status = 'posted';
    const v0 = p.version;
    const r = await call(store, 'engine_record', { id: p.id, version: v0, patch: { results: { verdict: 'Beat the playbook' }, posting: { asanaTaskGid: '42' } } }, 'chris');
    eq('engine_record: writes results onto a posted post and keeps the posting plan', [r.ok, r.post.doc.results.verdict, r.post.doc.posting.asanaTaskGid, !!r.post.doc.posting.destinations], [true, 'Beat the playbook', '42', !!p.doc.posting?.destinations]);
    const s = await call(store, 'engine_save', { id: p.id, version: r.post.version, patch: { title: 'x' } }, 'chris');
    eq('engine_save still refuses a posted post', s.ok, false);
    const bad = await call(store, 'engine_record', { id: p.id, version: r.post.version, patch: { platforms: { facebook: 'new' } } }, 'chris');
    eq('engine_record refuses the post text', bad.ok, false);
    const old = await call(store, 'engine_record', { id: p.id, version: v0, patch: { stale: null } }, 'chris');
    eq('engine_record refuses an old version', old.conflict, true);
    eq('engine_record: other teams cannot record on it', await callErr(store, 'engine_record', { id: p.id, version: r.post.version, patch: { stale: null } }, 'tamara@example.org'), 'ENGINE_NOT_FOUND');
  }

  {
    const list = await call(store, 'engine_posts', { team: 'uk', status: 'posted, review' }, 'chris');
    const t = list.posts.find((x) => x.status === 'posted');
    eq('engine_posts: several statuses, and track carries the Asana task and results check', [!!t, t && t.track.asanaTaskGid, t && t.track.resultsCheckedAt, list.posts.every((x) => ['posted', 'review'].includes(x.status))], [true, '42', null, true]);
  }

  // Pause everything.
  {
    const ctxOf = (who, maintainer = false) => ({ who, maintainer, myTeams: { uk: 'admin' } });
    const teams = store.db.teams, rights = [{ account_key: 'uk-fb' }];
    eq('pause scope: my accounts = the ones I can post to, plus my teams\' X', E.pauseAccounts({ scope: 'mine', ctx: ctxOf('chris'), teams, rights }).account_keys, ['uk-fb', 'uk-x']);
    eq('pause scope: a team I am not in, or everything without being an admin, is refused',
      [E.pauseAccounts({ scope: 'team', team: 'de', ctx: ctxOf('chris'), teams, rights }).ok, E.pauseAccounts({ scope: 'all', ctx: ctxOf('chris'), teams, rights }).ok, E.pauseAccounts({ scope: 'all', ctx: ctxOf('chris', true), teams, rights }).ok], [false, false, true]);
    const t0 = Date.parse('2026-11-02T09:00:00Z');
    const ps = [{ id: 1, scope: 'mine', account_keys: ['uk-fb'], until: '2026-11-02T10:00:00Z' }, { id: 2, scope: 'all', account_keys: [], resumed_at: 'x' }];
    eq('pause: active until its time, resumed ones are off, all covers every key',
      [!!E.pauseFor(E.pausedKeys(ps, t0), 'uk-fb'), !!E.pauseFor(E.pausedKeys(ps, t0 + 2 * 3600e3), 'uk-fb'), !!E.pauseFor(E.pausedKeys([{ scope: 'all', account_keys: [] }], t0), 'zz-ig')], [true, false, true]);

    eq('engine_pause: a reason is required', (await call(store, 'engine_pause', { action: 'pause', scope: 'mine' }, 'chris')).ok, false);
    eq('engine_pause: greg cannot pause everything', (await call(store, 'engine_pause', { action: 'pause', scope: 'all', reason: 'x' }, 'greg')).ok, false);
    const p = await call(store, 'engine_pause', { action: 'pause', scope: 'mine', reason: 'National tragedy', hours: 24 }, 'chris');
    eq('engine_pause: chris pauses his accounts for 24 hours', [p.ok, p.pause.account_keys, !!p.pause.until, p.pauses.length, p.pauses[0].can_resume], [true, ['uk-fb', 'uk-x'], true, 1, true]);
    eq('the pause shows on the desk (engine_posts) and engine_me', [(await call(store, 'engine_posts', { team: 'uk' }, 'chris')).pauses.length, (await call(store, 'engine_me', {}, 'chris')).pauses.length], [1, 1]);
    eq('the German team does not see a UK pause', (await call(store, 'engine_me', {}, 'greg')).pauses.length, 0);
    eq('greg cannot resume it', (await call(store, 'engine_pause', { action: 'resume', id: p.pause.id }, 'greg')).ok, false);
    const r = await call(store, 'engine_pause', { action: 'resume', id: p.pause.id }, 'chris');
    eq('chris resumes it, and nothing is paused after', [r.ok, r.pauses.length, (await call(store, 'engine_pause', { action: 'resume', id: p.pause.id }, 'chris')).ok], [true, 0, false]);
    eq('engine_pause: a timed pause is at most a week', (await call(store, 'engine_pause', { action: 'pause', scope: 'mine', reason: 'x', hours: 500 }, 'chris')).ok, false);
  }

  // Videos in pieces.
  {
    const crypto = require('crypto');
    const file = crypto.randomBytes(7000);
    const sha = crypto.createHash('sha256').update(file).digest('hex');
    await call(store, 'engine_create', { team: 'uk', id: 'uk-vid', doc: { title: 'Video' } }, 'chris');
    const part = (i, b) => call(store, 'engine_video', { action: 'part', id: 'uk-vid', upload: 'up12345678', index: i, data: b.toString('base64') }, 'chris');
    eq('engine_video: pieces are stored', [(await part(0, file.slice(0, 4000))).ok, (await part(1, file.slice(4000))).ok], [true, true]);
    const done = await call(store, 'engine_video', { action: 'done', id: 'uk-vid', upload: 'up12345678', parts: 2, size: file.length, sha256: sha, mime: 'video/mp4', name: 'clip.mp4' }, 'chris');
    eq('engine_video done: checks every piece and returns the video for the snapshot', [done.ok, done.video.prefix, done.video.parts, done.video.size], [true, 'uk/uk-vid/video-up12345678', 2, 7000]);
    const short = await call(store, 'engine_video', { action: 'done', id: 'uk-vid', upload: 'up12345678', parts: 3, size: file.length, sha256: sha, mime: 'video/mp4' }, 'chris');
    eq('engine_video done: a missing piece is named', [short.ok, short.missing], [false, [2]]);
    eq('engine_video done: sizes that do not add up are refused', (await call(store, 'engine_video', { action: 'done', id: 'uk-vid', upload: 'up12345678', parts: 2, size: 9999, sha256: sha, mime: 'video/mp4' }, 'chris')).ok, false);
    eq('engine_video: a bad upload id, a too-big piece, or a GIF are refused', [
      (await call(store, 'engine_video', { action: 'part', id: 'uk-vid', upload: '../x', index: 0, data: 'AA==' }, 'chris')).ok,
      (await part(2, Buffer.alloc(2.5 * 1024 * 1024 + 1))).ok,
      (await call(store, 'engine_video', { action: 'done', id: 'uk-vid', upload: 'up12345678', parts: 2, size: file.length, sha256: sha, mime: 'image/gif' }, 'chris')).ok,
    ], [false, false, false]);
    eq('engine_video: another team cannot send a video for it', await callErr(store, 'engine_video', { action: 'part', id: 'uk-vid', upload: 'up12345678', index: 0, data: 'AA==' }, 'greg'), 'ENGINE_NOT_FOUND');
  }

  {
    const store = memoryStore();
    store.db.posts.push(
      { id: 'uk-old', team_id: 'uk', status: 'rejected', version: 1, doc: { review: { at: '2026-10-20T09:00:00Z' } }, created_by: 'import', created_at: '2026-10-19T07:00:00Z' },
      { id: 'uk-run', team_id: 'uk', status: 'posted', version: 1, doc: {}, created_by: 'import', created_at: '2026-10-21T07:00:00Z' },
      { id: 'uk-new', team_id: 'uk', status: 'rejected', version: 1, doc: { review: { at: '2026-10-22T09:00:00Z' } }, created_by: 'chris', created_at: '2026-10-21T08:00:00Z' });
    const n = await call(store, 'engine_trash', { team: 'uk' }, 'chris');
    eq('engine_trash count: only rejections the morning run has read since are ready', [n.ready, n.waiting, n.learnt_at], [1, 1, '2026-10-21T07:00:00.000Z']);
    const e = await call(store, 'engine_trash', { team: 'uk', action: 'empty' }, 'chris');
    const old = store.db.posts.find((p) => p.id === 'uk-old');
    eq('engine_trash empty: archives the ready ones and keeps the rest', [e.archived, e.waiting, old.status, old.doc.archived.from, store.db.posts.find((p) => p.id === 'uk-new').status], [1, 1, 'archived', 'rejected', 'rejected']);
    eq('archived posts cannot be edited, rejected or reopened', [E.saveAllowed({ status: 'archived' }).ok, E.transition({ from: 'archived', action: 'reject' }).ok, E.transition({ from: 'archived', action: 'reopen' }).ok], [false, false, false]);
    eq('engine_trash: another team cannot empty it', await callErr(store, 'engine_trash', { team: 'uk', action: 'empty' }, 'greg'), 'ENGINE_NOT_MEMBER');
  }

  {
    const store = memoryStore();
    store.engineMediaUrl = async (p) => `https://signed/${p}`;
    await call(store, 'engine_create', { team: 'uk', id: 'uk-pv', doc: { title: 'Clip' } }, 'chris');
    const ok = await call(store, 'engine_preview', { id: 'uk-pv', path: 'uk/uk-pv/preview-video-abc.mp4' }, 'chris');
    eq('engine_preview: a signed link for the post\'s own preview', [ok.ok, ok.url], [true, 'https://signed/uk/uk-pv/preview-video-abc.mp4']);
    eq('engine_preview: another post\'s file or a path trick is refused', [
      (await call(store, 'engine_preview', { id: 'uk-pv', path: 'uk/uk-other/preview-video-abc.mp4' }, 'chris')).ok,
      (await call(store, 'engine_preview', { id: 'uk-pv', path: 'uk/uk-pv/preview-../../x.mp4' }, 'chris')).ok,
      (await call(store, 'engine_preview', { id: 'uk-pv', path: 'uk/uk-pv/video-abc/000.part' }, 'chris')).ok,
    ], [false, false, false]);
    eq('engine_preview: another team cannot get one', await callErr(store, 'engine_preview', { id: 'uk-pv', path: 'uk/uk-pv/preview-video-abc.mp4' }, 'greg'), 'ENGINE_NOT_FOUND');
    const { withPreview } = require('../collector/video-preview');
    eq('video-preview: sets the path on the cut video or on one suggestion', [
      withPreview({ video: { file: 'a.mp4' } }, 'video', 'p1').video.preview,
      withPreview({ videoSuggestions: [{ id: 'v1' }, { id: 'v2' }] }, 'v2', 'p2').videoSuggestions.map((s) => s.preview || null).join(','),
    ], ['p1', ',p2']);
  }

  eq('calendar items carry live post links, https only', JSON.stringify(E.calendarItem({ id: 'x', team_id: 'ie', status: 'posted', doc: { published: { 'ie-fb': { url: 'https://facebook.com/p/1' }, 'ie-ig': { url: 'javascript:alert(1)' } }, results: { x: { url: 'https://x.com/s/2' } } } }, { editable: false }).links), JSON.stringify([{ account: 'ie-fb', url: 'https://facebook.com/p/1' }, { account: 'x', url: 'https://x.com/s/2' }]));

  {
    const { addDayGain } = require('../mcp/engine-tools');
    const posts = [{ media_id: 'a' }, { media_id: 'b' }, { media_id: 'c' }];
    await addDayGain({ peerDayMetrics: async () => [{ media_id: 'a', like_count: 100, comments_count: 10 }, { media_id: 'a', like_count: 160, comments_count: 30 }, { media_id: 'b', like_count: 5, comments_count: 0 }] }, posts);
    eq('listening: gain since the day before, only with two reads, ids not sent', JSON.stringify(posts), JSON.stringify([{ gain_day: 80 }, {}, {}]));
    const bare = [{ media_id: 'z' }];
    await addDayGain({}, bare);
    eq('listening: no metrics store still drops the id', JSON.stringify(bare), '[{}]');
  }

  {
    const { addPictures } = require('../mcp/engine-tools');
    const posts = [{ media_id: '11' }, { post_id: '22_33' }, { media_id: '44' }, { post_id: '55' }];
    let asked;
    await addPictures({ listenPictures: async (q) => { asked = q; return { 11: 'https://scontent.cdninstagram.com/a.jpg', '22_33': 'https://scontent.xx.fbcdn.net/b.jpg', 55: 'javascript:alert(1)' }; } }, posts);
    eq('listening pictures (37A): Instagram and Facebook pictures by id, https only', [posts.map((p) => p.img || null), asked], [['https://scontent.cdninstagram.com/a.jpg', 'https://scontent.xx.fbcdn.net/b.jpg', null, null], { ig_ids: ['11', '44'], fb_ids: ['22_33', '55'] }]);
    const p2 = [{ media_id: '1' }];
    await addPictures({ listenPictures: async () => { throw new Error('no column'); } }, p2);
    await addPictures({}, p2);
    eq('listening pictures: a store without them leaves the words alone', JSON.stringify(p2), '[{"media_id":"1"}]');
  }

  {
    const LT = require('../lib/listen-topics');
    const { storyKeys } = require('../mcp/engine-tools');
    const now = Date.parse('2026-11-02T12:00:00Z'), d = (n) => new Date(now - n * 864e5).toISOString();
    eq('listen topics: keywords put a post in one or more topics', [LT.topicsOf('Peers debate the assisted suicide bill and hospice funding').join(','), LT.topicsOf('Nice weather').join(',')], ['assisted-dying,hospices', '']);
    const P = [
      { src: 'opponents', who: 'DiD', text: 'Assisted dying: safeguards poll #choice', created_time: d(1), x: 8 },
      { src: 'opponents', who: 'HUK', text: 'Assisted dying now, safeguards work #choice', created_time: d(2), x: 5 },
      { src: 'opponents', who: 'DiD', text: 'Assisted dying is compassion', created_time: d(3), x: 2 },
      { src: 'allies', who: 'RTL', text: 'Assisted suicide: safeguards fail the disabled #choice', created_time: d(4), x: 6 },
      { src: 'citizengo', who: 'CGO UK', text: 'Assisted suicide bill: write to peers', created_time: d(20), x: 2 },
    ];
    const o = LT.overview(P, { now, storyKeys });
    const a = o.topics[0];
    eq('listen topics: counts, change, share and gap', [a.key, a.posts, a.before, a.change_pct, a.share.opponents, a.gap && a.gap.kind], ['assisted-dying', 4, 1, 300, 75, 'opponents']);
    eq('listen topics: shared words leave out the topic words', a.words.map((w) => w.w).slice(0, 2).join(','), '#choice,safeguards');
    eq('listen topics: best post per side', a.top.map((p) => p.src + ':' + p.x).join(','), 'allies:6,opponents:8');
    eq('listen topics: #choice trends with 3 accounts this week', o.trending.map((t) => t.key + ':' + t.accounts).join(','), '#choice:3');
    eq('listen topics: topic page data by side', [a.by_before.citizengo, a.d28.opponents.reduce((x, y) => x + y, 0), a.voices[0].who, a.sides.opponents[0].w, a.sides.opponents[0].posts, !!a.sides.opponents[0].example], [1, 3, 'DiD', '#choice', 2, true]);
    const m = LT.watchMatches(P, [{ id: 'w1', words: ['Safeguards'], not: ['disabled'] }, { id: 'w2', words: ['peers'], sources: ['allies'] }, { id: 'w3', words: [] }], { now });
    eq('watches: any word, none of the not-words, chosen sides, 14 days', m.map((w) => w.id + ':' + w.total).join(','), 'w1:2,w2:0,w3:0');
    eq('watches: newest first', m[0].matches.map((p) => p.who).join(','), 'DiD,HUK');
    const mix = LT.opponentMix(P, [{ label: 'DiD', link_titles: 'Assisted dying: choice now', spend_lower: 100, spend_upper: 199, currency: 'GBP', delivery_start: d(1) }, { label: 'Stonewall', bodies: 'Trans rights', spend_lower: 1000, spend_upper: 1499, currency: 'GBP', delivery_start: d(2), delivery_stop: d(1) }], [{ label: 'DiD', username: 'did', followers_count: 118000, stance: 'opponent' }, { label: 'BPAS', username: 'bpas', stance: 'opponent' }], { now, days: 7, storyKeys });
    const did = mix.orgs.find((o) => o.who === 'DiD');
    eq('opponents: per org, per topic posts, best and ads', [did.posts, did.followers, did.topics[0].key, did.topics[0].posts, did.topics[0].best_x, did.topics[0].ads, did.topics[0].hi], [2, 118000, 'assisted-dying', 2, 8, 1, 199]);
    eq('opponents: what is new this window (C3)', [did.fresh.ads, !!did.fresh.big, did.fresh.big && did.fresh.big.x, Array.isArray(did.fresh.topics)], [1, true, 8, true]);
    const ab = LT.adBursts([1, 2, 3].map((i) => ({ label: 'DiD', link_titles: 'Assisted dying now', delivery_start: d(i) })).concat([{ label: 'DiD', link_titles: 'Assisted dying', delivery_start: d(9) }, { label: 'X', bodies: 'abortion', delivery_start: d(1) }]), { now });
    eq('ad bursts: 3 or more ads on one topic in 7 days (A5)', ab.map((b) => `${b.who}:${b.topic}:${b.ads}:${b.running}`).join(','), 'DiD:assisted-dying:3:3');
    const td = LT.todaySignals({ opponents: { posts: [{ who: 'DiD', text: 'Assisted dying is choice', url: 'https://ig/o1', created_time: d(0.5), x: 7, normal: 40 }, { who: 'Old', text: 'abortion', url: 'https://ig/o2', created_time: d(4), x: 9 }], converging: [] },
      allies: { posts: [{ who: 'RTL', text: 'Hospices need funding', url: 'https://ig/a1', created_time: d(0.2), x: 6 }] }, bursts: ab, gaps: [{ key: 'family', name: 'Marriage and family', posts: 5, accounts: 3, gap: { kind: 'alone', text: 'Allies are carrying this without us' } }] }, { now });
    eq('today: fresh posts at 5x, bursts and gaps; two signals on one topic rank first (C1)', td.map((x) => x.kind + (x.agree ? '+' : '')).join(','), 'ad_burst+,opp_post+,ally_post,gap');
    const bz = LT.beyond({ tags: [{ tag: 'assisteddying', topic: 'assisted-dying' }, { tag: 'rse', topic: 'sex-education' }],
      media: [{ hashtag: 'assisteddying', posted_at: d(1), like_count: 50, permalink: 'https://ig/h1', caption: 'x' }, { hashtag: 'assisteddying', posted_at: d(2), like_count: 9 }, { hashtag: 'assisteddying', posted_at: d(9), like_count: 1 }],
      news: [{ topic: 'assisted-dying', title: 'Peers debate', source: 'BBC', url: 'https://bbc/1', published_at: d(0.2) }],
      posts: [{ src: 'allies', who: 'A', text: 'Thanks @newgroup and @citizengo_uk', created_time: d(1) }, { src: 'opponents', who: 'B', text: 'with @newgroup.', created_time: d(2) }, { src: 'allies', who: 'C', text: 'hi @rtl_uk @solo', created_time: d(1) }, { src: 'allies', who: 'D', text: '@rtl_uk', created_time: d(1) }],
      known: ['rtl_uk'] }, { now });
    eq('beyond: hashtags this week vs last, top post; headlines by topic; new voices need 2 accounts and skip known and ours',
      [bz.hashtags.map((h) => `${h.tag}:${h.now}/${h.before}`).join(','), bz.hashtags[0].top[0].likes, bz.headlines[0].name, bz.voices.map((v) => v.handle + ':' + v.accounts).join(',')],
      ['assisteddying:2/1', 50, 'Assisted suicide', 'newgroup:2']);
    eq('beyond: news keeps topic headlines only', require('../collector/listen-news').parseFeed('<item><title>Peers back assisted dying bill - BBC</title><link>https://n/1</link><pubDate>' + new Date(now - 3600e3).toUTCString() + '</pubDate><source url="x">BBC</source></item><item><title>Vet updates euthanasia rules for horses</title><link>https://n/2</link><pubDate>' + new Date(now - 3600e3).toUTCString() + '</pubDate></item>', 'assisted-dying', now).map((r) => r.title + '|' + r.source).join(','), 'Peers back assisted dying bill|BBC');
    eq('opponents: ads-only org shows; quiet orgs listed; pushed together', [mix.orgs.some((o) => o.who === 'Stonewall' && o.running === 0 && o.topics[0].key === 'gender'), mix.quiet.map((q) => q.who).join(','), mix.together.map((t) => t.key).join(',')], [true, 'HUK,BPAS', '#choice']);
    const st = memoryStore();
    st.peerRecent = async () => [{ stance: 'opponent', label: 'DiD', caption: 'Hospice care is not enough, and the people know it now', permalink: 'https://ig/1', timestamp: new Date(Date.now() - 864e5).toISOString(), like_count: 5, comments_count: 1, vs_median: 2 }];
    const r = await call(st, 'engine_listening', { tab: 'watches', watches: [{ id: 'h', words: ['hospice'] }] }, 'chris');
    {
      // Today, context and the bell (22 Nov 2026): run end to end on a store with little data; never fails.
      const s2 = memoryStore(); const cache = {};
      s2.engineCacheGet = async (k) => cache[k] || null; s2.engineCacheSet = async (k, v) => { cache[k] = { value: v, computed_at: new Date().toISOString() }; };
      s2.opponentAds = async () => [1, 2, 3].map((i) => ({ label: 'DiD', link_titles: 'Assisted dying now', delivery_start: new Date(Date.now() - i * 864e5).toISOString(), snapshot_url: 'https://ads/' + i }));
      s2.engineBio = async () => null;
      const t = await call(s2, 'engine_listening', { tab: 'today', team: 'uk' }, 'chris');
      eq('today tab: ad burst signal from opponent ads', [t.tab, t.signals.map((x) => x.kind).join(','), t.bursts.length], ['today', 'ad_burst', 1]);
      const c = await call(s2, 'engine_listening', { tab: 'context', team: 'uk' }, 'chris');
      eq('context tab: petitions and last posts by topic, empty when nothing is known', [c.tab, typeof c.petitions, typeof c.last], ['context', 'object', 'object']);
      s2.engineInbox = async () => []; s2.engineInboxActions = async () => [];
      const b = await call(s2, 'engine_bell', { team: 'uk' }, 'chris');
      eq('bell: Listening ad burst from the cached Today view (A2)', b.items.filter((i) => i.kind === 'listen').map((i) => i.text.slice(0, 18)).join(','), 'Ad burst: DiD: 3 n');
      eq('today: someone outside the team is refused', await callErr(s2, 'engine_listening', { tab: 'today', team: 'uk' }, 'greg'), 'ENGINE_NOT_MEMBER');
      // Batch 2 (22 Nov 2026): thresholds (E4), timeline (C2), learn (E1-E3), account check (F4).
      const admins0 = process.env.ENGINE_ADMINS; process.env.ENGINE_ADMINS = 'chris';
      const set0 = await call(s2, 'engine_listening', { tab: 'settings' }, 'chris');
      eq('settings: the usual thresholds until someone changes them', [set0.settings.rise, set0.settings.hot, set0.settings.conv_accounts, set0.settings.conv_hours, set0.can_edit], [3, 5, 3, 48, true]);
      eq('settings: only a maintainer can change them', await callErr(s2, 'engine_listening', { tab: 'settings', set: { rise: 2 } }, 'greg'), 'ENGINE_REFUSED');
      const set1 = await call(s2, 'engine_listening', { tab: 'settings', set: { rise: 2.5, hot: 99, conv_accounts: 2, conv_hours: 72 } }, 'chris');
      eq('settings: saved, odd values fall back to the usual', [set1.settings.rise, set1.settings.hot, set1.settings.conv_accounts, set1.settings.conv_hours], [2.5, 5, 2, 72]);
      eq('settings: read back for everyone', (await call(s2, 'engine_listening', { tab: 'settings' }, 'chris')).settings.rise, 2.5);
      const pv = await call(s2, 'engine_listening', { tab: 'settings_preview', set: { rise: 2 } }, 'chris');
      eq('settings preview: counts, never fails on an empty week', [pv.tab, typeof pv.rising_7d, typeof pv.converging_now], ['settings_preview', 'number', 'number']);
      s2.peerRecent = async () => [{ username: 'ally1', stance: 'ally', caption: 'Assisted dying: protect the vulnerable', permalink: 'https://ig/a', timestamp: new Date(Date.now() - 3 * 864e5).toISOString(), media_type: 'VIDEO', media_product_type: 'REELS', vs_median: 4 }];
      const tl = await call(s2, 'engine_listening', { tab: 'timeline', team: 'uk', topic: 'assisted-dying' }, 'chris');
      eq('timeline: 90 days for the topic with the opponent ads marked', [tl.tab, tl.days, tl.daily.allies.reduce((a, b) => a + b, 0), tl.totals.ads], ['timeline', 90, 1, 3]);
      eq('timeline: an unknown topic is refused', await callErr(s2, 'engine_listening', { tab: 'timeline', team: 'uk', topic: 'nope' }, 'chris'), 'ENGINE_REFUSED');
      const ln = await call(s2, 'engine_listening', { tab: 'learn', team: 'uk' }, 'chris');
      eq('learn: answered, recap and formats, with the ad burst in the recap', [ln.tab, typeof ln.answered.listening.posts, ln.recap.bursts.length, typeof ln.formats.formats], ['learn', 'number', 1, 'object']);
      s2.peerAccounts = async () => [{ username: 'ally1', label: 'Ally One', stance: 'ally', last_status: 'ok', last_checked_at: new Date().toISOString() }, { username: 'gone', label: 'Gone', stance: 'opponent', last_status: 'not_found', last_checked_at: new Date().toISOString() }, { username: 'quiet', label: 'Quiet', stance: 'ally', last_status: 'ok', last_checked_at: new Date().toISOString() }];
      const hd = await call(s2, 'engine_listening', { tab: 'handles', fresh: true }, 'chris');
      eq('handle check: a missing account and a quiet one (F4)', [hd.checked, hd.ok, hd.problems.map((p) => p.username).join(',')], [3, 1, 'gone,quiet']);
      const b2 = await call(s2, 'engine_bell', { team: 'uk' }, 'chris');
      eq('bell: the monthly account check for a maintainer', b2.items.filter((i) => i.id.startsWith('lh:')).map((i) => i.text.slice(0, 31)).join(','), 'Monthly account check: 2 watche');
      // Batch 3: Bluesky in Rising (D5), the monitor's petitions when it isn't linked (D2).
      s2.peerPosts = async () => []; s2.opponentAds = async () => [];
      s2.bskyRecent = async () => [0, 1, 2, 3, 4].map((i) => ({ uri: 'at://d/p/' + i, handle: 'humanists.uk', label: 'Humanists UK', stance: 'opponent', text: i ? 'Weekly news' : 'Assisted dying: write to your MP', url: 'https://bsky.app/profile/humanists.uk/post/' + i, created_at: new Date(Date.now() - (i + 0.5) * 864e5).toISOString(), like_count: i ? 10 : 100, repost_count: 0, reply_count: 0, quote_count: 0 }));
      const op = await call(s2, 'engine_listening', { tab: 'opponents', days: 7, min_multiple: 3, fresh: true }, 'chris');
      eq('opponents tab: a Bluesky post at 10x its account\'s normal (D5)', op.posts.filter((p) => p.platform === 'bluesky').map((p) => `${p.who}:${p.x}:${p.topics.join('')}`).join(','), 'Humanists UK:10:assisted-dying');
      const pt = await call(s2, 'engine_listening', { tab: 'petitions', fresh: true }, 'chris');
      eq('petitions tab: says so plainly when the monitor is not linked', [pt.tab, pt.items.length, /not set up/.test(pt.error)], ['petitions', 0, true]);
      const src = await call(s2, 'engine_sources', { team: 'uk' }, 'chris');
      eq('sources: the morning run gets Listening\'s signals and a rule for them (A1)', [Array.isArray(src.listening.signals), Array.isArray(src.listening.petitions_climbing), src.rules.some((r) => r.startsWith('Listening (every run)'))], [true, true, true]);
      eq('sources: D2-D5 lists and their rules, empty when the monitor is not linked', [src.then_and_now, src.bills, src.have_your_say, Array.isArray(src.quiet_petitions), ['Check facts yourself', 'Quote cards for news', 'Then and now', 'Bill explainers', 'Have your say', 'Quiet petitions'].every((k) => src.rules.some((r) => r.startsWith(k)))], [[], [], [], true, true]);
      eq('sources: the uk call carries the other countries and their rule (1 Dec)', [Array.isArray(src.countries), src.countries.every((c) => !['uk', 'scotland', 'test'].includes(c.team)), src.rules[0].startsWith('Every country') === (src.countries.length > 0), src.countries_rule.startsWith('Every country'), Array.isArray(src.countries_resting), src.countries.every((c) => !c.recent_top_posts)], [true, true, true, true, true, true]);
      if (admins0 === undefined) delete process.env.ENGINE_ADMINS; else process.env.ENGINE_ADMINS = admins0;
    }
    eq('engine_listening watches: matched through the tool', [r.tab, r.watches.length, r.watches[0].id, r.watches[0].total], ['watches', 1, 'h', 1]);
  }

  {
    const { wellFormed } = require('../mcp/engine-tools');
    const cut = '🙏 pray'.slice(0, 1);
    eq('cache: half an emoji is dropped, whole ones kept', JSON.stringify(wellFormed({ a: [cut + 'x', '🙏 ok'] })), JSON.stringify({ a: ['x', '🙏 ok'] }));
  }
  {
    const st = memoryStore();
    const at = new Date(Date.now() - 2 * 864e5).toISOString();
    st.enginePosts = async () => [{ id: 'sp', team_id: 'uk', status: 'posted', title: 'Isabel', post_at: at, doc: { posted: { at }, action: { url: 'https://citizengo.org/en-gb/isabel', title: 'Free Isabel' }, links: { facebook: { campaign: 'UK-FB-ISA' } }, published: { 'uk-fb': { url: 'https://www.facebook.com/1/posts/123456789012' } } } }];
    st.engineSignatures = async () => [{ campaign_code: 'uk-fb-isa', signatures: 7, new_members: 2, pulled_at: at }];
    const { signaturesFor } = require('../mcp/engine-tools');
    const r = await signaturesFor(st, 'uk', 30);
    const c = require('../lib/analytics-extra').campaigns(r.linked, {});
    eq('analytics: signatures per linked post, with its petition and live link', [r.total, r.linked[0].action_title, r.linked[0].urls[0], c[0].title, c[0].signatures], [7, 'Free Isabel', 'https://www.facebook.com/1/posts/123456789012', 'Free Isabel', 7]);
  }
  {
    const T = require('../lib/tools-extra');
    const s = T.inviterSummary([{ day: '2026-11-01', user_email: 'a', device_id: 'd1', page_id: 'p1', page_name: 'UK', invites: 50, extension_version: '2.13.19', updated_at: '2026-11-01T10:00Z' }, { day: '2026-10-30', user_email: 'b', device_id: 'd2', page_id: 'p1', invites: 10, extension_version: '2.13.18', updated_at: '2026-10-30T10:00Z' }],
      [{ day: '2026-10-01', page_id: 'p1', invites: 20 }], { UK: { follows: 30, net: 25 } });
    eq('tools: inviter results per Page and person', [s.invites, s.before, s.pages[0].name, s.pages[0].last, s.pages[0].follows, s.people.map((p) => p.who + ':' + p.version).join(',')], [60, 20, 'UK', '2026-11-01', 30, 'a:2.13.19,b:2.13.18']);
    eq('tools: inviter per-day list is `daily`, not `days` (the desk reads days as the window)', [s.days, s.daily.map((d) => d.day + ':' + d.invites).join(',')], [undefined, '2026-10-30:10,2026-11-01:50']);
    const pet = T.petitionOf('citizengo.org/en-gb/fr/17968-stop-the-ban');
    eq('tools: Copilot args from a petition link, like make_links.py', JSON.stringify(T.copilotArgs(pet, { platform: 'x', series: 2, title: "Stop the banning of church outreach in Colchester's high street now" })),
      JSON.stringify({ assetType: 'petition', petitionId: 17968, ctaFamilyCode: 'AA', platformCode: 'tw', seriesFlow: 'TW2', listCode: 'EN_GB', topicCode: 'FR', scopeCode: 'LO', campaignTitle: 'Stop The Banning Of Church Outreach In Colchesters High' }));
    eq('tools: only citizengo.org petitions with a number', [T.petitionOf('https://example.com/en-gb/fr/123'), T.petitionOf('https://citizengo.org/en-gb')], [null, null]);
    const now = Date.parse('2026-11-02T12:00:00Z');
    const h = T.healthChecks({ team: { accounts: [{ key: 'uk-fb', platform: 'facebook', page_id: 'p1', label: 'UK Facebook' }, { key: 'uk-ig', platform: 'instagram' }] }, rights: [{ who: 'chris', account_key: 'uk-fb', checked_at: '2026-11-02T03:00:00Z' }], runs: [{ page_id: 'p1', started_at: '2026-11-02T04:30:00Z', status: 'ok' }], sigPulled: '2026-10-28T08:00:00Z', listenRows: 5, inviterLast: { p1: '2026-10-20' }, now });
    eq('tools: health puts problems first', h.slice(0, 3).map((c) => c.level + ':' + c.title).join(' | '), 'bad:Nobody can post to uk-ig | warn:Only chris can post to UK Facebook | warn:Signatures are late');
    const hp = (posts) => T.healthChecks({ team: { accounts: [] }, posts, now }).map((c) => c.title);
    const stuckPost = { id: 's', title: 'Stuck one', status: 'scheduled', doc: { posting: { asanaError: { tries: 3, message: 'Asana 500' } } } };
    const latePost = { id: 'l', title: 'Late one', status: 'scheduled', post_at: '2026-11-02T10:00:00Z', doc: { posting: { handoff: { at: 'x' }, asanaTaskGid: 'T' } } };
    const onTime = { id: 'o', title: 'Later', status: 'scheduled', post_at: '2026-11-02T18:00:00Z', doc: { posting: { handoff: { at: 'x' }, asanaTaskGid: 'T' } } };
    eq('health: posts that cannot reach Asana, and handed-off posts past their time', hp([stuckPost, latePost, onTime]).filter((t) => /Asana|past/.test(t)), ["1 post can't reach Asana", '1 handed-off post past its time']);
    eq('health: binned posts and two failures say nothing', hp([{ ...stuckPost, status: 'rejected' }, { ...stuckPost, doc: { posting: { asanaError: { tries: 2 } } } }]).filter((t) => /Asana/.test(t)), []);
  }

  // México team (3 Nov 2026): its own time zone, language and news edition.
  {
    const E = require('../lib/engine');
    eq('teams: México works in Mexico City time, others in UK time', [E.teamZone({ id: 'mx', tz: 'America/Mexico_City' }), E.teamZone({ id: 'uk' }), E.teamZone(null), E.teamZone({ tz: 'Not/AZone' }).tz],
      [{ tz: 'America/Mexico_City', label: 'Mexico City' }, { tz: 'Europe/London', label: 'UK' }, { tz: 'Europe/London', label: 'UK' }, 'Europe/London']);
    eq('teams: México reads Spanish and Google News México', [E.teamLang('mx'), E.newsEdition('mx'), E.teamLang('uk'), E.newsEdition('global')], ['es', 'mx', 'en', 'uk']);
    const LT = require('../lib/listen-topics');
    eq('topics: Spanish posts fall into the same topics', ['Diputados aprueban la eutanasia en la CDMX', 'Gran marcha provida en Monterrey', 'La ideología de género en las escuelas', 'Nuevos libros de texto de la SEP', 'Prohibir los vientres de alquiler', 'Violencia de género en aumento'].map((t) => LT.topicsOf(t).join(',')),
      ['assisted-dying', 'abortion', 'gender', 'sex-education', 'family', '']);
    const N = require('../collector/listen-news');
    const now = Date.parse('2026-11-03T12:00:00Z');
    const xml = `<rss><channel><item><title>Congreso discute la eutanasia - Milenio</title><link>https://example.mx/a</link><pubDate>Mon, 02 Nov 2026 10:00:00 GMT</pubDate><source>Milenio</source></item></channel></rss>`;
    const rows = N.parseFeed(xml, 'assisted-dying', now, 'mx');
    eq('news: Mexico edition rows say so', rows.map((r) => [r.edition, r.title, r.source].join('|')), ['mx|Congreso discute la eutanasia|Milenio']);
    eq('news: two editions, the UK one unchanged, plus a Scottish pass (D4)', N.EDITIONS.map((e) => e.edition + ':' + e.params), ['uk:hl=en-GB&gl=GB&ceid=GB:en', 'uk:hl=en-GB&gl=GB&ceid=GB:en', 'mx:hl=es-419&gl=MX&ceid=MX:es-419']);
    eq('news: the Scottish pass asks for a Scottish word', /Holyrood/.test(N.EDITIONS[1].suffix('abortion')), true);
    {
      const d0 = new Date(Date.now() - 3600e3).toUTCString();
      eq('news: an outlet feed keeps topic headlines under their topic (D4)', N.parseOutlet(`<item><title>MSPs debate assisted dying bill</title><link>https://www.bbc.co.uk/news/1?x=1</link><pubDate>${d0}</pubDate></item><item><title>Cup final tonight</title><link>https://b/2</link><pubDate>${d0}</pubDate></item><item><title>Vet abortion of foals</title><link>https://b/3</link><pubDate>${d0}</pubDate></item>`, 'BBC Scotland').map((r) => `${r.topic}|${r.source}|${r.url}`).join(','), 'assisted-dying|BBC Scotland|https://www.bbc.co.uk/news/1');
      eq('news: every outlet feed is https', N.OUTLETS.every(([, u]) => /^https:\/\//.test(u)), true);
    }
    {
      const B = require('../collector/bluesky');
      eq('bluesky: a domain handle with the same name is the organisation; a lookalike .bsky.social is not (D5)', [B.pickActor({ label: 'Humanists UK', username: 'humanistsuk' }, [{ handle: 'fan.bsky.social', displayName: 'Humanists UK' }, { handle: 'humanists.uk', displayName: 'Humanists UK', did: 'd' }]), B.pickActor({ label: 'SPUC', username: 'spucprolife' }, [{ handle: 'spuc.bsky.social', displayName: 'SPUC' }])], [{ handle: 'humanists.uk', did: 'd' }, null]);
      eq('bluesky: own posts only, no reposts or replies', B.parseFeed({ feed: [{ post: { uri: 'at://d/app.bsky.feed.post/a1', author: { handle: 'humanists.uk' }, record: { text: 'x', createdAt: '2026-11-20T10:00:00Z' }, likeCount: 3 } }, { reason: { $type: 'repost' }, post: { uri: 'at://d/app.bsky.feed.post/a2', author: { handle: 'humanists.uk' }, record: { text: 'y', createdAt: '2026-11-20T10:00:00Z' } } }, { post: { uri: 'at://d/app.bsky.feed.post/a3', author: { handle: 'humanists.uk' }, record: { text: 'z', reply: {}, createdAt: '2026-11-20T10:00:00Z' } } }] }, { label: 'Humanists UK', stance: 'opponent' }, 'humanists.uk').map((r) => r.url).join(','), 'https://bsky.app/profile/humanists.uk/post/a1');
    }
    {
      const P = require('../lib/parl');
      const wk = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
      const ps = P.shapePetitions([{ id: 1, title: 'Repeal buffer zones', signatures: 30000, areas: '[1]', now_count: 30000, prev_count: 20000, prev_at: wk }, { id: 2, title: 'Off topic', signatures: 90000, areas: '[]' }, { id: 3, title: 'Ban puberty blockers', signatures: 12000, areas: '[3]', now_count: 12000, prev_count: 11900, prev_at: wk }]);
      eq('petitions climbing: our issues only, fastest first, with the week\'s gain (D2)', ps.map((p) => `${p.id}:${p.gain}:${p.topics.join('')}`).join(','), '1:10000:abortion,3:100:gender');
      eq('opponents\' news: links and titles kept, tags stripped (D3)', P.shapeOppNews([{ url: 'https://humanists.uk/x', org: 'Humanists UK', title: 'Assisted dying  now', summary: '<p>Hi</p>', areas: '[2]', published: '2026-11-20' }, { url: 'http://bad', title: 'x' }]).map((n) => `${n.org}|${n.title}|${n.summary}|${n.topics}`).join(','), 'Humanists UK|Assisted dying now|Hi|assisted-dying');
    }
  }
  // Video ideas people make with their own Claude (12 Nov).
  {
    const VI = require('../lib/video-ideas');
    const store = memoryStore();
    const idea = { route: 'make', beats: [{ text: 'Tonight, churches turn *red*.', secs: 4 }, { text: 'Pray. Speak up.', look: 'blue' }, '  '], seconds: 10, ask: 'Sign: link in the first comment' };
    const r = await call(store, 'engine_create', { team: 'uk', id: 'uk-vi', doc: { title: 'Red Wednesday', videoIdea: idea } }, 'chris');
    const vi = r.post.doc.videoIdea;
    eq('video idea: tidied on create, empty beats dropped, a standalone idea becomes a Video post', [vi.standalone, vi.route, vi.beats.length, vi.brand, r.post.doc.type], [true, 'make', 2, 'CitizenGO UK', 'Video']);
    eq('video idea: the make prompt has the timings, highlights, blue screen, end card and no-invention rule', [
      /0-4 s: "Tonight, churches turn red\." \("red" in Brand Blue\)/.test(vi.prompts.make), /4-10 s: "Pray\. Speak up\." \(full Brand Blue background/.test(vi.prompts.make),
      /10-13 s: end card, "CitizenGO UK".*"Sign: link in the first comment"/.test(vi.prompts.make), /Don't add facts/.test(vi.prompts.make), /\*/.test(vi.prompts.make)],
      [true, true, true, true, false]);
    eq('video idea: the film prompt lists the lines in order and asks for captions (.srt)', [/1\. "Tonight, churches turn red\."\n2\. "Pray\. Speak up\."/.test(vi.prompts.film), /\.srt/.test(vi.prompts.film)], [true, true]);
    const s = await call(store, 'engine_save', { id: 'uk-vi', version: r.post.version, patch: { videoIdea: { route: 'film', standalone: false, beats: [{ text: 'Why I lit a candle', shot: 'outside the church' }] } } }, 'chris');
    eq('video idea: saving one merges it and rewrites its prompts', [s.ok, s.post.doc.videoIdea.route, s.post.doc.videoIdea.standalone, /shot: outside the church/.test(s.post.doc.videoIdea.prompts.film), s.post.doc.videoIdea.seconds], [true, 'film', false, true, 10]);
    const n = await call(store, 'engine_save', { id: 'uk-vi', version: s.post.version, patch: { videoIdea: null } }, 'chris');
    eq('video idea: null removes it', 'videoIdea' in n.post.doc, false);
    eq('video idea: nothing usable is dropped, other docs untouched', [VI.normalize({ beats: [] }), VI.applyToDoc({ title: 'x' }).title, 'videoIdea' in VI.applyToDoc({ videoIdea: { beats: [''] } })], [null, 'x', false]);
    store.db.posts.push({ id: 'uk-raw', team_id: 'uk', status: 'review', version: 1, doc: { title: 'Raw', videoIdea: { beats: ['Straight in'] } } });
    const listed = (await call(store, 'engine_posts', { team: 'uk', full: true }, 'chris')).posts.find((p) => p.id === 'uk-raw');
    eq('video idea: one written straight into the table gets its prompts when read', [/"Straight in"/.test(listed.doc.videoIdea.prompts.make), /"Straight in"/.test((await call(store, 'engine_post', { id: 'uk-raw' }, 'chris')).post.doc.videoIdea.prompts.film)], [true, true]);
    // 12 Nov: sources, existing footage and the daily limit (3, or 7 from two kinds of source).
    const fv = VI.normalize({ route: 'clip', beats: ['A peer said this'], source: { kind: 'parliament', who: 'Lord X', url: 'https://hansard.parliament.uk/x' }, footage: [{ url: 'https://parliamentlive.tv/event/1', from: '14:32', to: '15:01' }, { url: 'http://bad' }] });
    eq('video idea: footage and source are kept, clip prompt written', [fv.route, fv.footage.length, fv.source.kind, !!fv.prompts.clip, VI.normalize({ route: 'clip', beats: ['a'] }).route], ['clip', 1, 'parliament', true, 'make']);
    eq('video idea: footage becomes video suggestions to cut', VI.applyToDoc({ videoIdea: fv }).videoSuggestions.map((x) => [x.url, x.start, x.rights.ok]), [['https://parliamentlive.tv/event/1', '14:32', false]]);
    const lim = memoryStore();
    const mk = (i, kind) => call(lim, 'engine_create', { team: 'uk', id: `lim-${i}`, doc: { title: `V${i}`, videoIdea: { beats: ['x'], source: { kind } } } }, 'chris').then((r) => r.ok, (e) => e.message);
    const r3 = [await mk(1, 'news'), await mk(2, 'news'), await mk(3, 'news'), await mk(4, 'news')];
    eq('video ideas: a 4th from one kind of source is refused', [r3.slice(0, 3), /two kinds of source/.test(r3[3])], [[true, true, true], true]);
    const r7 = []; for (let i = 5; i <= 9; i++) r7.push(await mk(i, i % 2 ? 'parliament' : 'campaign'));
    eq('video ideas: up to 7 a day from several sources, then refused', [r7.slice(0, 4), /7 video ideas/.test(r7[4])], [[true, true, true, true], true]);
    eq('video idea: lengths stay between 6 and 60 seconds', [VI.normalize({ beats: ['a'], seconds: 400 }).seconds, VI.normalize({ beats: ['a'], seconds: 1 }).seconds], [60, 6]);
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
