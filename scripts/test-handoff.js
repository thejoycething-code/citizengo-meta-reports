#!/usr/bin/env node
'use strict';
// Hand-off mode (config/handoff.json, ENGINE_HANDOFF_MODE): the publisher has
// nothing due, approving needs no publishing right and records the hand-off,
// and overdue means 30 minutes past the post's time without being posted.
// Usage: node scripts/test-handoff.js
process.env.ENGINE_HANDOFF_MODE = '1';

const H = require('../lib/handoff');
const E = require('../lib/engine');
const P = require('../lib/publish');

let passed = 0, failed = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${name}`); passed++; } else { console.log(`  FAIL  ${name}\n          expected ${e}\n          got      ${a}`); failed++; }
}

const NOW = Date.parse('2026-11-09T10:00:00Z');
const team = { id: 'uk', accounts: [{ key: 'uk-fb', platform: 'facebook' }, { key: 'sc-fb', platform: 'facebook' }, { key: 'uk-x', platform: 'x' }] };
const doc = { posting: { destinations: ['uk-fb', 'sc-fb'], at: '2026-11-09T09:00:00Z' }, review: { action: 'approve', by: 'chris' } };
const due = { id: 'p1', team_id: 'uk', status: 'scheduled', post_at: '2026-11-09T09:00:00Z', doc };

eq('switch: env 1 forces it on', H.on({ ENGINE_HANDOFF_MODE: '1' }), true);
eq('switch: env 0 forces it off', H.on({ ENGINE_HANDOFF_MODE: '0' }), false);
eq('switch: the config file has it on', H.on({}), true);
eq('info: says why and the overdue minutes', [H.info({}).on, H.info({}).overdue_minutes, !!H.info({}).why], [true, 30, true]);

eq('publisher: nothing is due in hand-off mode', P.plan([due], [team], NOW, [], { handoff: true }), []);
eq('publisher: the same post is due with hand-off off', P.plan([due], [team], NOW, [], { handoff: false }).map((x) => x.action), ['publish', 'publish']);

eq('approve: no publishing right needed in hand-off mode', E.transition({ from: 'hold', action: 'approve', doc, team, rights: [], handoff: true }), { ok: true, status: 'scheduled' });
eq('approve: still needs the right with hand-off off', E.transition({ from: 'hold', action: 'approve', doc, team, rights: [], handoff: false }).ok, false);
eq('approve: still needs a time', E.transition({ from: 'hold', action: 'approve', doc: { posting: { destinations: ['uk-fb'] } }, team, rights: [], handoff: true }).ok, false);
eq('save: a handed-off post can add an account', E.saveAllowed({ status: 'scheduled', before: { posting: { destinations: ['uk-fb'] } }, after: doc, team, rights: [], handoff: true }), { ok: true });

eq('overdue: 60 minutes past its time', H.overdue(due, NOW), true);
eq('overdue: 20 minutes past is not yet', H.overdue({ ...due, post_at: '2026-11-09T09:40:00Z' }, NOW), false);
eq('overdue: a posted post never is', H.overdue({ ...due, status: 'posted' }, NOW), false);

(async () => {
  // engine_status records the hand-off on approval.
  const { ENGINE_TOOLS } = require('../mcp/engine-tools');
  const tool = (n) => ENGINE_TOOLS.find((t) => t.name === n).handler;
  const post = { id: 'p2', team_id: 'uk', status: 'hold', version: 1, doc: { posting: { destinations: ['uk-fb'], at: '2026-11-10T09:00:00Z' } } };
  const saved = [];
  const store = {
    async engineTeams() { return [team]; },
    async engineMembers() { return [{ team_id: 'uk', who: 'tobias', role: 'editor' }]; },
    async engineMaintainers() { return []; },
    async enginePost() { return JSON.parse(JSON.stringify(post)); },
    async engineRights() { return []; },
    async engineUpdatePost(id, v, f) { saved.push(f); return { ...post, ...f, version: v + 1 }; },
    async engineEvent() {},
  };
  try {
    const r = JSON.parse((await tool('engine_status')(store, { id: 'p2', version: 1, action: 'approve' }, { who: 'tobias' })).text);
    eq('engine_status: approved with no Meta right', [r.ok, saved[0] && saved[0].status], [true, 'scheduled']);
    eq('engine_status: records who handed it off', saved[0] && saved[0].doc.posting.handoff.by, 'tobias');
  } catch (e) { eq(`engine_status: ran (${e.message})`, false, true); }
  await asanaTests();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();

// The Mini's Asana pass against an in-memory engine and a fake Asana.
async function asanaTests() {
  const A = require('../lib/asana');
  const { run } = require('../collector/publish');
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const db = {
    posts: [{ id: 'uk-1', team_id: 'uk', status: 'scheduled', version: 1, post_at: '2026-11-09T12:00:00Z', doc: {
      title: 'Red Week begins', altText: 'Candle on black',
      platforms: { x: ['X one', 'X two'] },
      final: { facebook: { text: 'FB copy https://cgo.ac/abc', comment: 'Find an event', media: ['uk/uk-1/facebook-0.jpg'] }, instagram: { text: 'IG copy', comment: '', media: ['uk/uk-1/instagram-0.jpg'] } },
      posting: { destinations: ['uk-fb', 'sc-fb', 'uk-ig', 'uk-x'], at: '2026-11-09T12:00:00Z', handoff: { at: '2026-11-08T23:00:00Z', by: 'chris' } } } }],
    events: [],
  };
  const store = {
    async engineTeams() { return [team]; },
    async enginePosts({ statuses } = {}) { return clone(db.posts.filter((p) => !statuses || statuses.includes(p.status))); },
    async enginePost(id) { const p = db.posts.find((x) => x.id === id); return p ? clone(p) : null; },
    async engineUpdatePost(id, version, fields) { const p = db.posts.find((x) => x.id === id && x.version === version); if (!p) return null; Object.assign(p, fields, { version: version + 1 }); return clone(p); },
    async engineEvent(r) { db.events.push(r); },
    async enginePauses() { return []; },
    async engineMediaDownload(path) { return Buffer.from('jpeg:' + path); },
    async engineCacheSet() {},
  };
  const calls = [];
  let completed = false;
  const fields = (proj) => [{ custom_field: { gid: `ps-${proj}`, name: 'Post Status', resource_subtype: 'enum', enum_options: [{ gid: `ready-${proj}`, name: 'Ready to Post' }, { gid: `progress-${proj}`, name: 'In Progress' }, { gid: `done-${proj}`, name: 'Scheduled // Posted' }, { gid: `cx-${proj}`, name: 'Cancelled' }] } },
    { custom_field: { gid: `ct-${proj}`, name: 'Content Type', resource_subtype: 'enum', enum_options: [{ gid: `img-${proj}`, name: 'Image' }] } },
    { custom_field: { gid: `pf-${proj}`, name: 'Platform', resource_subtype: 'multi_enum', enum_options: [{ gid: `fb-${proj}`, name: 'Facebook' }, { gid: `ig-${proj}`, name: 'Instagram' }, { gid: `x-${proj}`, name: 'X' }] } },
    { custom_field: { gid: `pl-${proj}`, name: 'Facebook post link', resource_subtype: 'text' } }];
  const asanaFetch = async (url, opts = {}) => {
    const u = new URL(url); const m = opts.method || 'GET';
    const body = opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body).data : (opts.body ? '[form]' : null);
    calls.push({ m, path: u.pathname, body });
    const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
    let mm;
    if ((mm = u.pathname.match(/projects\/(\d+)\/custom_field_settings/))) return ok(fields(mm[1]));
    if (u.pathname.match(/projects\/\d+\/sections/)) return ok([{ gid: 'sec-ts', name: 'To Schedule' }]);
    if (m === 'POST' && u.pathname.endsWith('/tasks')) return ok({ gid: 'T1', permalink_url: 'https://app.asana.com/0/0/T1' });
    if (m === 'GET' && u.pathname.endsWith('/tasks/T1')) return ok(u.searchParams.get('opt_fields').includes('memberships') ? { memberships: [{ project: { gid: A.CALENDARS['uk-fb'].project } }, { project: { gid: A.CALENDARS['sc-fb'].project } }, { project: { gid: A.CALENDARS['uk-ig'].project } }, { project: { gid: A.CALENDARS['uk-x'].project } }] } : { completed, completed_at: completed ? '2026-11-09T12:05:00Z' : null, custom_fields: completed ? [{ name: 'Facebook post link', text_value: 'https://www.facebook.com/105/posts/9' }, { name: 'Post link', text_value: 'https://x.com/CitizenGO_GB/status/1' }, { name: 'Post link', text_value: null }] : [] });
    return ok({});
  };
  const opts = { store, privateKey: 'x', live: true, now: Date.parse('2026-11-09T10:00:00Z'), log: () => {}, asanaToken: 'tok', asanaFetch };

  const t = A.taskFor(db.posts[0]);
  eq('task: platforms, UK time and title', t.name, 'FB+IG+X · Mon 12:00 · Red Week begins');
  eq('task: one project per country (UK, Scotland)', A.projectsOf(t.calendars).map((c) => c.key), ['uk-fb', 'sc-fb']);
  eq('task: Ireland-only posts go to Caroline, Scotland-only to Scotland', [A.assigneeFor([{ key: 'ie-fb' }, { key: 'ie-x' }]), A.assigneeFor([{ key: 'sc-ig' }]), A.assigneeFor([{ key: 'uk-fb' }, { key: 'ie-fb' }])], ['1198560546183805', '1213515026033145', A.ASSIGNEE]);
  eq('task: every account has a calendar', ['uk-fb', 'uk-ig', 'uk-x', 'sc-fb', 'sc-ig', 'ie-fb', 'ie-x'].every((k) => A.CALENDARS[k] && A.CALENDARS[k].project), true);
  eq('task: due at the post time', t.due_at, '2026-11-09T12:00:00.000Z');
  {
    // The content goes in the task (Chris, 2 Dec 2026).
    eq('content: the task lists what is attached', /Attached:<\/strong> facebook-1\.jpg, instagram-1\.jpg/.test(t.html_notes), true);
    const xo = { id: 'pl-1', status: 'scheduled', doc: { title: 'X only', platforms: { x: 'Tekst' }, final: { x: { media: ['pl/pl-1/x-0-abc.jpg'] } }, posting: { destinations: ['pl-x'], handoff: {} } } };
    eq('content: an X-only post carries its picture', A.mediaOf(xo).map((m) => [m.name, m.path]), [['x-1.jpg', 'pl/pl-1/x-0-abc.jpg']]);
    const so = { id: 's1', status: 'scheduled', doc: { final: { instagram: { text: 'a', media: ['a.jpg'] }, story: { media: ['s0.jpg', 's1.jpg'] } }, posting: { destinations: ['uk-ig'] } } };
    eq('content: Story frames are attached too', A.mediaOf(so).map((m) => m.name), ['instagram-1.jpg', 'story-1.jpg', 'story-2.jpg']);
    const bv = { id: 'v2', status: 'scheduled', doc: { type: 'Video', title: 'Big', final: { facebook: { text: 'a', video: { sha256: 'h', size: 180 * 1048576, mime: 'video/mp4' } } }, posting: { destinations: ['uk-fb'], handoff: {} } } };
    eq('content: a video over 100 MB says to download it from the desk', /too big to attach here \(180 MB/.test(A.taskFor(bv).html_notes), true);
    const ed = { id: 'e9', status: 'hold', doc: { title: 'E', card: { template: 'bignum' }, platforms: { facebook: 'Draft' }, posting: { destinations: ['uk-fb'] } } };
    eq('content: still in Editing, the picture comes at hand-off', /Picture:<\/strong> attached here when it is handed off/.test(A.taskFor(ed).html_notes), true);
  }
  {
    // Every country's calendar (Chris, 2 Dec 2026), Global in its existing one.
    const keys = ['africa-fb', 'africa-x', 'ar-fb', 'ar-ig', 'ar-x', 'at-fb', 'au-fb', 'au-x', 'be-fb', 'be-x', 'br-fb', 'br-x', 'ca-fb', 'ca-ig', 'ca-x', 'ch-fb', 'ch-x', 'de-fb', 'de-x', 'es-fb', 'es-ig', 'es-x', 'dav-fb', 'fr-fb', 'global-fb', 'global-ig', 'global-x', 'hr-fb', 'hr-x', 'hu-fb', 'hu-ig', 'hu-x', 'it-fb', 'it-ig', 'it-x', 'mx-fb', 'mx-ig', 'latam-fb', 'latam-ig', 'latam-x', 'nl-fb', 'nl-x', 'pl-x', 'qc-fb', 'sk-fb', 'us-fb', 'us-x', 'uses-fb', 'uses-x'];
    eq('countries: every account has a calendar', keys.filter((k) => !(A.CALENDARS[k] && A.CALENDARS[k].project && A.CALENDARS[k].tz)), []);
    const projects = new Set(Object.values(A.CALENDARS).map((c) => c.project));
    eq('countries: 25 calendars (UK, Scotland, Ireland, Global, 21 new)', projects.size, 25);
    eq('countries: Global hands off to its existing calendar', A.CALENDARS['global-x'].project, '1208475391107938');
    eq('countries: México and Latam share one calendar, Derecho a Vivir is in Spain', [A.CALENDARS['latam-x'].project === A.CALENDARS['mx-fb'].project, A.CALENDARS['dav-fb'].project === A.CALENDARS['es-fb'].project], [true, true]);
    eq('countries: Africa goes to Caroline, Spain to Chris', [A.assigneeFor([{ key: 'africa-fb' }]), A.assigneeFor([{ key: 'es-fb' }, { key: 'es-x' }])], ['1198560546183805', A.ASSIGNEE]);
    const es = A.taskFor({ id: 'es-1', status: 'scheduled', post_at: '2026-12-03T09:00:00Z', doc: { title: 'Hola', final: { facebook: { text: 'Hola' } }, posting: { destinations: ['es-fb'], handoff: {} } } });
    eq('countries: times in the country\'s own zone', [es.name, /10:00<\/strong> \(Madrid time\)/.test(es.html_notes)], ['FB · Thu 10:00 · Hola', true]);
    const gl = A.taskFor({ id: 'g-1', status: 'scheduled', post_at: '2026-12-03T09:00:00Z', doc: { title: 'G', platforms: { x: 'Tweet' }, posting: { destinations: ['global-x'], handoff: {} } } });
    eq('global: asks for the link in a comment (no link fields there)', [/in a comment and complete/.test(gl.html_notes), /post link field/.test(gl.html_notes)], [true, false]);
    const gcal = A.CALENDARS['global-x'];
    const gsetup = { fields: { 'social media citizengo': { gid: 'sm', resource_subtype: 'enum', enum_options: [{ gid: 'tw', name: 'Twitter' }, { gid: 'xt', name: 'X (Twitter)' }, { gid: 'fb', name: 'Facebook' }] }, 'organic or paid': { gid: 'op', resource_subtype: 'enum', enum_options: [{ gid: 'org', name: 'Organic' }, { gid: 'paid', name: 'Paid' }] }, 'made with ai': { gid: 'ai', resource_subtype: 'enum', enum_options: [{ gid: 'yes', name: 'Yes' }] } }, sections: [{ gid: 's-tw', name: 'Twitter' }, { gid: 's-ig', name: 'Instagram' }, { gid: 's-fb', name: 'Facebook' }] };
    eq('global: X lands in the Twitter section, its field set to X (Twitter), Organic, Made with AI', [A.sectionFor(gsetup, gcal, ['x']), A.fieldValues(gsetup, { status: 'ready', platforms: ['x'] }, gcal)], ['s-tw', { op: 'org', ai: 'yes', sm: 'xt' }]);
    eq('global: Facebook lands in the Facebook section', A.sectionFor(gsetup, gcal, ['facebook', 'x']), 's-fb');
    eq('country calendar: This Week section by name', A.sectionFor({ fields: {}, sections: [{ gid: 'tw', name: 'This Week' }] }, A.CALENDARS['ar-fb'], ['facebook']), 'tw');
  }
  eq('task: four calendars', t.calendars.map((c) => c.key), ['uk-fb', 'sc-fb', 'uk-ig', 'uk-x']);
  eq('task: says UK + Scotland is one post with a collaborator', /Citizen GO Scotland as collaborator/.test(t.html_notes), true);
  {
    const srt = '1\n00:00:00,000 --> 00:00:04,000\nEvery year\n';
    const vp = { id: 'v1', status: 'scheduled', doc: { type: 'Video', title: 'V', captions: { srt }, posting: { destinations: ['uk-fb'] }, final: { facebook: { video: { sha256: 'abc', size: 10, mime: 'video/mp4' } } } } };
    const md = A.mediaOf(vp);
    eq('E8: captions.srt goes with the video, as text', md.map((m) => [m.name, m.mime, m.text]), [['video.mp4', 'video/mp4', undefined], ['captions.srt', 'application/x-subrip', srt]]);
    eq('E8: the task says the captions are attached', /captions\.srt is attached/.test(A.taskFor(vp).html_notes), true);
    const nv = { ...vp, doc: { ...vp.doc, final: {} } };
    eq('E8: no video, no captions file', A.mediaOf(nv).length, 0);
    eq('E8: junk captions are ignored', A.captionsOf({ captions: { srt: 'hello' } }), null);
  }
  eq('task: copy, first comment, X thread, alt text and desk link', ['FB copy https://cgo.ac/abc', 'Find an event', 'Post 2: X two', 'Candle on black', 'desk/#uk-1'].map((x) => t.html_notes.includes(x)), [true, true, true, true, true]);

  await run(opts);
  let p = db.posts[0];
  eq('create: one task, recorded on the post', [p.doc.posting.asanaTaskGid, p.doc.posting.asanaUrl], ['T1', 'https://app.asana.com/0/0/T1']);
  eq('create: added once to UK and once to Scotland', calls.filter((c) => /addProject/.test(c.path)).map((c) => c.body.project), [A.CALENDARS['uk-fb'].project, A.CALENDARS['sc-fb'].project]);
  eq('create: Platform set to all three', (calls.find((c) => c.m === 'PUT' && c.body && c.body.custom_fields) || { body: { custom_fields: {} } }).body.custom_fields[`pf-${A.CALENDARS['uk-fb'].project}`], ['fb', 'ig', 'x'].map((x) => `${x}-${A.CALENDARS['uk-fb'].project}`));
  eq('create: Ready to Post on every calendar', ['uk-fb', 'sc-fb', 'uk-ig', 'uk-x'].every((k) => (calls.find((c) => c.m === 'PUT' && c.body && c.body.custom_fields) || { body: { custom_fields: {} } }).body.custom_fields[`ps-${A.CALENDARS[k].project}`] === `ready-${A.CALENDARS[k].project}`), true);
  eq('create: both images attached', calls.filter((c) => c.path.endsWith('/attachments')).length, 2);
  eq('create: still Handed off', p.status, 'scheduled');

  calls.length = 0;
  await run(opts);
  eq('next run: nothing new while the task is open', calls.filter((c) => c.m !== 'GET').length, 0);

  db.posts[0].doc.final.facebook.text = 'FB copy, edited';
  calls.length = 0;
  await run(opts);
  eq('edit on the desk: the task is updated, not remade', [calls.filter((c) => c.m === 'POST' && c.path.endsWith('/tasks')).length, calls.filter((c) => c.m === 'PUT' && c.path.endsWith('/tasks/T1') && c.body.html_notes && c.body.html_notes.includes('FB copy, edited')).length], [0, 1]);

  completed = true;
  await run(opts);
  p = db.posts[0];
  eq('task completed: post marked Posted', p.status, 'posted');
  eq('task completed: links filed by account', [p.doc.published['uk-fb'].url, p.doc.published['sc-fb'].url, p.doc.published['uk-x'].url, !!p.doc.published['uk-ig'].url], ['https://www.facebook.com/105/posts/9', 'https://www.facebook.com/105/posts/9', 'https://x.com/CitizenGO_GB/status/1', false]);
  eq('task completed: the run looks for the missing link', p.doc.posted.linksPending, true);

  // Sent back to To review: the open task is cancelled.
  completed = false;
  db.posts.push({ id: 'uk-2', team_id: 'uk', status: 'review', version: 1, post_at: null, doc: { title: 'B', posting: { destinations: ['uk-fb'], handoff: { at: 'x', by: 'chris' }, asanaTaskGid: 'T1', asanaUrl: 'u', asanaSig: 's' } } });
  calls.length = 0;
  await run(opts);
  const p2 = db.posts[1];
  eq('taken back: task set to Cancelled with a comment', [calls.some((c) => c.m === 'PUT' && c.body && c.body.custom_fields && Object.values(c.body.custom_fields).some((v) => /^cx-/.test(v))), calls.some((c) => /stories$/.test(c.path))], [true, true]);
  eq('taken back: the post forgets the task', [p2.doc.posting.asanaTaskGid, p2.doc.posting.asanaOldTask], [null, 'T1']);

  // In Editing: an In Progress task early, switched to Ready to Post on hand-off.
  const ed = { id: 'uk-3', team_id: 'uk', status: 'hold', version: 1, post_at: null, doc: { title: 'Red Wednesday',
    final: { facebook: { text: 'FB', media: [] } }, posting: { destinations: ['uk-fb'], suggestedAt: '2026-11-18T08:00:00Z' } } };
  db.posts.push(ed);
  eq('editing: stage In Progress', A.stageOf(ed), 'progress');
  eq('editing: task says not to post yet, due at the suggested time', [/don't post yet/.test(A.taskFor(ed).html_notes), A.taskFor(ed).due_at], [true, '2026-11-18T08:00:00.000Z']);
  const draft = { id: 'uk-4', status: 'hold', doc: { title: 'Draft only', card: { template: 'vigil' }, platforms: { facebook: 'FB draft', facebookComment: 'Event link', instagram: 'IG draft', x: ['X one'] }, edited: { instagram: 'IG edited' }, posting: { destinations: ['uk-fb', 'uk-ig', 'uk-x'] } } };
  const dt = A.taskFor(draft);
  eq('editing, no final yet: copy from the draft and its edits', [/FB draft/.test(dt.html_notes), /Event link/.test(dt.html_notes), /IG edited/.test(dt.html_notes), /IG draft/.test(dt.html_notes), /X one/.test(dt.html_notes), dt.format], [true, true, true, false, true, 'image']);
  calls.length = 0;
  await run(opts);
  const e1 = db.posts.find((x) => x.id === 'uk-3');
  eq('editing: task made, In Progress', [e1.doc.posting.asanaTaskGid, e1.doc.posting.asanaStage, calls.some((c) => c.m === 'PUT' && c.body && c.body.custom_fields && Object.values(c.body.custom_fields).includes('progress-' + A.CALENDARS['uk-fb'].project))], ['T1', 'progress', true]);
  calls.length = 0;
  await run(opts);
  eq('editing: nothing to do while it stays in Editing', calls.filter((c) => c.m !== 'GET').length, 0);
  Object.assign(e1, { status: 'scheduled', post_at: '2026-11-18T08:00:00Z' });
  e1.doc.posting.handoff = { at: 'x', by: 'chris' }; e1.doc.posting.at = '2026-11-18T08:00:00Z';
  db.posts[db.posts.findIndex((x) => x.id === 'uk-3')] = e1;
  calls.length = 0;
  await run(opts);
  const e2 = db.posts.find((x) => x.id === 'uk-3');
  eq('hand-off: same task, now Ready to Post', [calls.filter((c) => c.m === 'POST' && c.path.endsWith('/tasks')).length, e2.doc.posting.asanaStage, calls.some((c) => c.m === 'PUT' && c.body && c.body.custom_fields && Object.values(c.body.custom_fields).includes('ready-' + A.CALENDARS['uk-fb'].project))], [0, 'ready', true]);

  // B1 (23 Nov): the signature count is brought up to date two hours before it's due.
  {
    const fc = A.freshCounts({ action: { signatures: 29338 }, final: { facebook: { text: '29,338 have signed. Not 129,338 or 29,3380.' } }, platforms: { x: ['29,338 people'] }, card: { label: '29,338' } }, 29512);
    eq('B1: only the exact count is swapped', [fc.patch.final.facebook.text, fc.patch.platforms.x[0], fc.hits, fc.inPicture], ['29,512 have signed. Not 129,338 or 29,3380.', '29,512 people', 2, true]);
    eq('B1: a lower or equal live count changes nothing', [A.freshCounts({ action: { signatures: 100 }, final: { facebook: { text: '100' } } }, 100), A.freshCounts({ action: { signatures: 100 } }, 90)], [null, null]);
  }
  db.posts.push({ id: 'uk-5', team_id: 'uk', status: 'scheduled', version: 1, post_at: '2026-11-09T11:00:00Z', doc: { title: 'Count',
    action: { petitionId: '18560', signatures: 29338 }, card: { template: 'bignum', number: '29,338' },
    final: { facebook: { text: '29,338 people have signed', media: [] } }, platforms: { x: ['29,338 have signed'] },
    posting: { destinations: ['uk-fb', 'uk-x'], at: '2026-11-09T11:00:00Z', handoff: { at: 'x', by: 'chris' }, asanaTaskGid: 'T5', asanaUrl: 'u', asanaStage: 'ready' } } });
  db.posts.find((x) => x.id === 'uk-5').doc.posting.asanaSig = A.sigOf(db.posts.find((x) => x.id === 'uk-5'));
  const asked = [];
  const siteCount = async (pid) => { asked.push(pid); return 29512; };
  calls.length = 0;
  await run({ ...opts, siteCount });
  let c5 = db.posts.find((x) => x.id === 'uk-5');
  eq('B1: count read for the petition and swapped in the copy', [asked, c5.doc.final.facebook.text, c5.doc.platforms.x[0], c5.doc.action.signatures], [['18560'], '29,512 people have signed', '29,512 have signed', 29512]);
  eq('B1: the task is updated and told, including that the picture shows the old count', [calls.some((c) => c.m === 'PUT' && /\/tasks\/T5$/.test(c.path) && c.body.html_notes && c.body.html_notes.includes('29,512')), calls.some((c) => /T5\/stories$/.test(c.path) && /29,512 \(was 29,338/.test(c.body.text) && /picture still shows/.test(c.body.text))], [true, true]);
  asked.length = 0;
  await run({ ...opts, siteCount });
  eq('B1: not read again within 30 minutes', asked.length, 0);
  await run({ ...opts, siteCount, now: Date.parse('2026-11-09T07:00:00Z') });
  // B2 (23 Nov): 48 hours past its time and not completed: the task is deleted, the post goes to the Bin.
  calls.length = 0;
  await run({ ...opts, siteCount, now: Date.parse('2026-11-11T11:30:00Z') });
  c5 = db.posts.find((x) => x.id === 'uk-5');
  eq('B2: missed task deleted (off every calendar)', calls.some((c) => c.m === 'DELETE' && /\/tasks\/T5$/.test(c.path)), true);
  eq('B2: post in the Bin as Missed, task forgotten', [c5.status, c5.doc.review.reasons, c5.doc.posting.asanaTaskGid, c5.doc.posting.asanaOldTask, !!c5.doc.missed], ['rejected', ['Missed'], null, 'T5', true]);
  calls.length = 0;
  await run({ ...opts, siteCount, now: Date.parse('2026-11-11T12:00:00Z') });
  eq('B2: nothing more for it next run', calls.filter((c) => /T5/.test(c.path)).length, 0);
  eq('B2: 47 hours late is not missed yet', A.stepFor({ status: 'scheduled', post_at: '2026-11-09T11:00:00Z', doc: { posting: { handoff: {}, asanaTaskGid: 'T', asanaSig: 'x', destinations: ['uk-fb'] } } }, { now: Date.parse('2026-11-11T10:00:00Z') }) !== 'missed', true);

  // A task gone from Asana (deleted by hand, or 403): stop asking (22 Dec 2026).
  {
    const mk = (id, status, at, gid) => ({ id, team_id: 'uk', status, version: 1, post_at: at, doc: { title: id, final: { facebook: { text: 'a', media: [] } },
      posting: { destinations: ['uk-fb'], at, handoff: status === 'scheduled' ? { at: 'x', by: 'chris' } : undefined, asanaTaskGid: gid, asanaUrl: 'u', asanaStage: status === 'scheduled' ? 'ready' : undefined } } });
    db.posts.push(mk('uk-g1', 'scheduled', '2026-11-20T12:00:00Z', 'G404'), mk('uk-g2', 'rejected', null, 'G403'), mk('uk-g3', 'scheduled', '2026-11-25T12:00:00Z', 'G404b'));
    for (const id of ['uk-g1', 'uk-g3']) { const x = db.posts.find((y) => y.id === id); x.doc.posting.asanaSig = A.sigOf(x); }
    const goneFetch = async (url, o = {}) => {
      const u = new URL(url);
      if (/\/tasks\/G404/.test(u.pathname)) return { ok: false, status: 404, json: async () => ({ errors: [{ message: 'task: Not a recognized ID' }] }) };
      if (/\/tasks\/G403/.test(u.pathname)) return { ok: false, status: 403, json: async () => ({ errors: [{ message: 'You do not have access to this task.' }] }) };
      return asanaFetch(url, o);
    };
    const now = Date.parse('2026-11-23T12:00:00Z');
    await run({ ...opts, now, asanaFetch: goneFetch });
    const g = (id) => db.posts.find((x) => x.id === id);
    eq('gone: past 48 hours, the post goes to the Bin as Missed', [g('uk-g1').status, g('uk-g1').doc.review.reasons, g('uk-g1').doc.posting.asanaTaskGid, g('uk-g1').doc.posting.asanaOldTask], ['rejected', ['Missed'], null, 'G404']);
    eq('gone: a binned post forgets its task (403)', [g('uk-g2').doc.posting.asanaTaskGid, g('uk-g2').doc.posting.asanaOldTask, !!g('uk-g2').doc.posting.asanaError], [null, 'G403', false]);
    eq('gone: one still due forgets it, ready for a new task', [g('uk-g3').status, g('uk-g3').doc.posting.asanaTaskGid, A.stepFor(g('uk-g3'), { now })], ['scheduled', null, 'create']);
    const v = db.posts.filter((x) => /^uk-g/.test(x.id)).map((x) => x.version);
    await run({ ...opts, now, asanaFetch: goneFetch });
    eq('gone: nothing rewritten next run for the binned ones', [g('uk-g1').version, g('uk-g2').version], v.slice(0, 2));
    db.posts = db.posts.filter((x) => !/^uk-g/.test(x.id));
    // Other errors: after 3 tries, once an hour.
    const b = mk('uk-b1', 'scheduled', '2026-11-25T12:00:00Z', 'B500');
    b.doc.posting.asanaSig = A.sigOf(b); b.doc.posting.asanaError = { at: new Date(now - 10 * 60e3).toISOString(), tries: 3, message: 'Asana 500' };
    db.posts.push(b);
    calls.length = 0;
    await run({ ...opts, now });
    eq('backoff: a task failing 3 times is left alone within the hour', [calls.filter((c) => /B500/.test(c.path)).length, g('uk-b1').version], [0, 1]);
    await run({ ...opts, now: now + 3600_000 });
    eq('backoff: and asked again after it', calls.filter((c) => /B500/.test(c.path)).length > 0, true);
    db.posts = db.posts.filter((x) => x.id !== 'uk-b1');
  }

  // No token (the cloud backup): no Asana at all.
  calls.length = 0;
  await run({ ...opts, asanaToken: null });
  eq('no token: no Asana calls', calls.length, 0);
}
