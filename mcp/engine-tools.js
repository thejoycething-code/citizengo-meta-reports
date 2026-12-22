'use strict';
// Content Engine tools (Phase 2, Nov 2026): the posts desk and calendar.
//
// The desk is a claude.ai artifact that calls these through the viewer's own
// "CitizenGO Organic Meta" connector, so `who` is always the real person and
// every rule in lib/engine.js is applied here, on the server, never trusted
// to the page. The daily engine creates posts with engine_create the same way.
//
// All replies are JSON (raw: true): the desk machine-reads them, and the
// staleness banner would corrupt them.

const E = require('../lib/engine');
const H = require('../lib/handoff');
const VI = require('../lib/video-ideas');
const CARDS = require('../lib/cards');
const PHOTOS = require('../lib/photos');
const PAPERS = require('../lib/papers');
const VARIETY = require('../lib/variety');
const photoOpts = (store) => ({ ...(store.engineCacheGet ? { cache: { get: store.engineCacheGet, set: store.engineCacheSet } } : {}), ...(store.photoOpts || {}) });
const T = require('../lib/tracked');
const copilot = require('../lib/copilot');
const PS = require('../lib/post-signups');

const json = (obj) => ({ raw: true, text: JSON.stringify(obj) });
const err = (message, code = 'ENGINE_REFUSED') => { const e = new Error(message); e.code = code; return e; };

async function context(store, who) {
  if (!E.signedIn(who)) throw err('Sign in to use the Content Engine.', 'ENGINE_SIGN_IN');
  const [teams, members] = await Promise.all([store.engineTeams(), store.engineMembers({ who })]);
  const myTeams = E.teamsOf(members, who);
  return { who, teams, myTeams, maintainer: E.isMaintainer(who) };
}
const teamById = (ctx, id) => ctx.teams.find((t) => t.id === id) || null;

async function editablePost(store, ctx, id) {
  const post = await store.enginePost(String(id || ''));
  // Not found and not yours look the same: other teams' drafts stay invisible.
  if (!post || !E.canEditTeam(ctx, post.team_id)) throw err('No such post in your teams.', 'ENGINE_NOT_FOUND');
  return post;
}

const lite = (p) => ({
  id: p.id, team_id: p.team_id, status: p.status, title: p.title, post_at: p.post_at,
  version: p.version, updated_at: p.updated_at, updated_by: p.updated_by, clears_at: p.clears_at || null,
  destinations: E.destinations(p.doc), type: (p.doc && p.doc.type) || null,
  thumb: E.calendarItem(p, { editable: true }).thumb, source_team: p.source_team || null,
  track: { ...track(p.doc || {}), overdue: H.on() && H.overdue(p) },
});

// What the daily engine checks on every run, so it can list the desk without
// reading each whole post (cards and options make those large).
function track(d) {
  const posting = d.posting || {}, posted = d.posted || {}, source = d.source || {};
  return {
    asanaTaskGid: posting.asanaTaskGid || null, syncedAt: posting.syncedAt || null, changedAt: posting.changedAt || null,
    resultsCheckedAt: (d.results && d.results.checkedAt) || null, postedAt: posted.at || null, linksPending: !!posted.linksPending,
    stale: !!d.stale, pack: source.pack || null, requestAt: (source.request && source.request.at) || null,
    requestId: (source.request && source.request.id) || null, evergreenId: source.evergreen_id || null,
    asanaUrl: posting.asanaUrl || null,
    // Hand-off mode: approved to be posted by hand from its Asana task ({at, by}).
    handoff: (posting.handoff && posting.handoff.at) ? { at: posting.handoff.at, by: posting.handoff.by || null } : null,
    // Post now on the desk: {at, by}. The engine run adds its UK Asana task.
    postNow: (posting.postNow && posting.postNow.at) ? { at: posting.postNow.at, by: posting.postNow.by || null } : null,
  };
}

async function engineMe(store, args, { who }) {
  const ctx = await context(store, who);
  const rights = await store.engineRights({ who });
  return json({
    who, maintainer: ctx.maintainer,
    teams: ctx.teams.filter((t) => E.canEditTeam(ctx, t.id)).map((t) => ({ ...t, role: ctx.myTeams[t.id] || 'maintainer' })),
    all_teams: ctx.teams.map((t) => ({ id: t.id, name: t.name, flag: t.flag })),
    publish_rights: rights.map((r) => r.account_key),
    connected_rights: rights.filter((r) => r.source === 'meta').map((r) => r.account_key),
    pauses: await pausesFor(store, ctx, rights),
    // Accounts with an Asana posting calendar (lib/asana.js): handed-off posts
    // elsewhere are posted by hand and marked posted on the desk.
    handoff: { ...H.info(), calendars: Object.keys(require('../lib/asana').CALENDARS) },
  });
}

// Active pauses this person sees, each with whether they may resume it.
async function pausesFor(store, ctx, rights) {
  const open = E.pausesVisible(await store.enginePauses(), { ctx, teams: ctx.teams });
  if (!open.length) return [];
  rights = rights || await store.engineRights({ who: ctx.who });
  return open.map((p) => ({ ...p, can_resume: E.canResume(p, { ctx, teams: ctx.teams, rights }) }));
}

async function enginePause(store, args, { who }) {
  const ctx = await context(store, who);
  const rights = await store.engineRights({ who });
  if (args.action === 'resume') {
    const p = (await store.enginePauses()).find((x) => Number(x.id) === Number(args.id));
    if (!p || !E.pauseActive(p) || !E.pausesVisible([p], { ctx, teams: ctx.teams }).length) return json({ ok: false, error: 'That pause is not on any more.' });
    if (!E.canResume(p, { ctx, teams: ctx.teams, rights })) return json({ ok: false, error: `Only ${p.paused_by}, or someone who can post to all of its accounts, can resume this pause.` });
    const done = await store.engineResumePause(p.id, who);
    if (!done) return json({ ok: false, error: 'That pause is not on any more.' });
    return json({ ok: true, resumed: done, pauses: await pausesFor(store, ctx, rights) });
  }
  if (args.action !== 'pause') return json({ ok: false, error: 'action is pause or resume.' });
  const reason = String(args.reason || '').trim().slice(0, 300);
  if (!reason) return json({ ok: false, error: 'Give a reason: the team sees it.' });
  const hours = args.hours == null ? null : Number(args.hours);
  if (hours != null && !(hours > 0 && hours <= E.PAUSE_MAX_HOURS)) return json({ ok: false, error: `A timed pause is between 1 hour and ${E.PAUSE_MAX_HOURS / 24} days.` });
  const scope = String(args.scope || 'mine');
  const acc = E.pauseAccounts({ scope, team: args.team, ctx, teams: ctx.teams, rights });
  if (!acc.ok) return json({ ok: false, error: acc.error });
  const row = await store.engineInsertPause({
    scope, team_id: scope === 'team' ? String(args.team) : null, account_keys: acc.account_keys, reason, paused_by: who,
    until: hours ? new Date(Date.now() + hours * 3600_000).toISOString() : null,
  });
  return json({ ok: true, pause: row, pauses: await pausesFor(store, ctx, rights) });
}

// When each publisher last checked for due posts (the Mac Mini every 5
// minutes, the cloud backup every 15), for the desk's "Publishing live" chip.
async function publisherCheckins(store) {
  if (typeof store.engineCacheGet !== 'function') return null;
  const out = {};
  for (const r of ['mini', 'cloud']) {
    try { const row = await store.engineCacheGet(`publisher:${r}`); out[r] = row ? { at: row.value && row.value.at || row.computed_at, live: !!(row.value && row.value.live), error: (row.value && row.value.error) || null } : null; } catch (e) { out[r] = null; }
  }
  return out;
}

// A video idea written straight into a post (not through engine_create or
// engine_save) has no prompts yet: write them on the way out.
function withVideoPrompts(row, team) {
  const vi = row && row.doc && row.doc.videoIdea;
  if (!vi || (vi.prompts && vi.prompts.make && vi.prompts.film)) return row;
  return { ...row, doc: VI.applyToDoc(row.doc, team) };
}

async function enginePosts(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const statuses = args.status ? String(args.status).split(',').map((s) => s.trim()).filter((s) => E.STATUSES.includes(s)) : null;
  // clears_at: when the 72-hour auto-clear would bin it (lib/publish.js), for the desk's "Clears in".
  const PB = require('../lib/publish');
  const rows = (await store.enginePosts({ team_ids: [team], statuses, limit: args.limit })).map((r) => {
    const at = PB.clearsAt(r);
    return { ...withVideoPrompts(r, teamById(ctx, team)), clears_at: at == null ? null : new Date(at).toISOString() };
  });
  return json({ team, posts: args.full ? rows : rows.map(lite), pauses: await pausesFor(store, ctx), publishers: await publisherCheckins(store) });
}

async function enginePost(store, args, { who }) {
  const ctx = await context(store, who);
  const post = await editablePost(store, ctx, args.id);
  return json({ post: withVideoPrompts(post, teamById(ctx, post.team_id)) });
}

async function engineSave(store, args, { who }) {
  const ctx = await context(store, who);
  const post = await editablePost(store, ctx, args.id);
  if (Number(args.version) !== Number(post.version)) {
    return json({ ok: false, conflict: true, error: 'Someone saved this post meanwhile. Reload it and redo your change.', post });
  }
  let doc = E.mergeDoc(post.doc, args.patch || {});
  if (args.patch && 'videoIdea' in args.patch) doc = VI.applyToDoc(doc, teamById(ctx, post.team_id));
  const rights = await store.engineRights({ who, kind: 'post' });
  const allowed = E.saveAllowed({ status: post.status, before: post.doc, after: doc, team: teamById(ctx, post.team_id), rights, handoff: H.on(), direct: H.direct() });
  if (!allowed.ok) return json({ ok: false, error: allowed.error });
  const saved = await store.engineUpdatePost(post.id, post.version, {
    doc, title: String(doc.title || post.title || ''), post_at: E.postAt(doc), updated_by: who,
  });
  if (!saved) return json({ ok: false, conflict: true, error: 'Someone saved this post meanwhile. Reload it and redo your change.' });
  await store.engineEvent({ post_id: post.id, team_id: post.team_id, who, action: 'save', detail: { keys: Object.keys(args.patch || {}), status: post.status } });
  return json({ ok: true, post: saved });
}

// Bookkeeping only (lib/engine.js recordAllowed): the post's content and
// posting plan are untouched, so it works on posted and rejected posts too.
async function engineRecord(store, args, { who }) {
  const ctx = await context(store, who);
  const post = await editablePost(store, ctx, args.id);
  if (Number(args.version) !== Number(post.version)) {
    return json({ ok: false, conflict: true, error: 'Someone saved this post meanwhile. Reload it and redo your change.', post });
  }
  const allowed = E.recordAllowed(args.patch);
  if (!allowed.ok) return json({ ok: false, error: allowed.error });
  const doc = E.mergeDoc(post.doc, args.patch);
  const saved = await store.engineUpdatePost(post.id, post.version, { doc, title: post.title, post_at: post.post_at, updated_by: who });
  if (!saved) return json({ ok: false, conflict: true, error: 'Someone saved this post meanwhile. Reload it and redo your change.' });
  await store.engineEvent({ post_id: post.id, team_id: post.team_id, who, action: 'record', detail: { keys: Object.keys(args.patch) } });
  return json({ ok: true, post: saved });
}

async function engineStatus(store, args, { who }) {
  const ctx = await context(store, who);
  const post = await editablePost(store, ctx, args.id);
  if (Number(args.version) !== Number(post.version)) {
    return json({ ok: false, conflict: true, error: 'Someone changed this post meanwhile. Reload it first.', post });
  }
  const rights = await store.engineRights({ who, kind: 'post' });
  const handoff = H.on();
  const t = E.transition({ from: post.status, action: args.action, doc: post.doc, team: teamById(ctx, post.team_id), rights, note: args.note, handoff, direct: H.direct() });
  if (!t.ok) return json({ ok: false, error: t.error });
  const review = { by: who, at: new Date().toISOString(), action: args.action };
  if (args.note) review.note = String(args.note).slice(0, 2000);
  if (Array.isArray(args.reasons)) review.reasons = args.reasons.map(String).slice(0, 10);
  // Hand-off mode: an approval hands the post to a person through its Asana task.
  const change = { review };
  if (handoff && t.status === 'scheduled') change.posting = { handoff: { at: review.at, by: who } };
  const doc = E.mergeDoc(post.doc, change);
  const saved = await store.engineUpdatePost(post.id, post.version, { status: t.status, doc, post_at: E.postAt(doc), updated_by: who });
  if (!saved) return json({ ok: false, conflict: true, error: 'Someone changed this post meanwhile. Reload it first.' });
  await store.engineEvent({ post_id: post.id, team_id: post.team_id, who, action: args.action, detail: { from: post.status, to: t.status, note: review.note || null } });
  return json({ ok: true, post: saved });
}

// Empty the bin: rejected posts go to 'archived'. Archived posts leave the desk
// but stay in the store for the run's repeat checks. action count (default)
// says how many there are; empty clears them.
async function engineTrash(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const rows = await store.enginePosts({ team_ids: [team], limit: 1000 });
  // Binned drafts are no longer feedback (Chris, 22 Dec 2026: "just bin"), so
  // nothing waits for the morning run: every rejected draft can be cleared.
  const learnt = rows.filter((p) => p.created_by === 'import').reduce((m, p) => Math.max(m, Date.parse(p.created_at) || 0), 0);
  const ready = rows.filter((x) => x.status === 'rejected'), waiting = [];
  const learnt_at = learnt ? new Date(learnt).toISOString() : null;
  if (args.action !== 'empty') return json({ team, ready: ready.length, waiting: waiting.length, learnt_at });
  const at = new Date().toISOString();
  let archived = 0;
  for (const p of ready) {
    const doc = E.mergeDoc(p.doc, { archived: { from: 'rejected', at, by: who } });
    const saved = await store.engineUpdatePost(p.id, p.version, { status: 'archived', doc, updated_by: who });
    if (!saved) continue;
    archived++;
    await store.engineEvent({ post_id: p.id, team_id: team, who, action: 'archive', detail: { from: 'rejected', to: 'archived' } });
  }
  return json({ ok: true, team, archived, waiting: waiting.length + ready.length - archived, learnt_at });
}

const newId = (team) => `${team}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 8)}`;

async function engineCreate(store, args, { who }) {
  const ctx = await context(store, who);
  let team = String(args.team || '');
  // Scotland has its own board (Chris, 1 Dec 2026). The daily run still makes
  // Scotland drafts as team uk with doc.account "scotland": they go there.
  if (team === 'uk' && args.doc && args.doc.account === 'scotland' && teamById(ctx, 'scotland')) team = 'scotland';
  if (!teamById(ctx, team)) throw err('No such team.', 'ENGINE_NOT_FOUND');
  if (!E.canEditTeam(ctx, team)) throw err('You can only add posts to your own teams.', 'ENGINE_NOT_MEMBER');
  let doc = VI.applyToDoc(args.doc && typeof args.doc === 'object' ? args.doc : {}, teamById(ctx, team));
  // Standalone video ideas: up to 3 a day, up to 7 from two or more kinds of source (Chris, 12 Nov).
  if (doc.videoIdea && doc.videoIdea.standalone !== false) {
    const since = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').toISOString();
    const recent = await store.enginePosts({ team_ids: [team], limit: 300 });
    const today = recent.filter((p) => p.created_at >= since && p.doc && p.doc.videoIdea && p.doc.videoIdea.standalone !== false && !(p.doc.kit && args.doc && args.doc.kit)).map((p) => p.doc.videoIdea);
    const why = doc.kit ? null : VI.dayLimit(today, doc.videoIdea);
    if (why) throw err(why, 'ENGINE_LIMIT');
  }
  // The approved designs, photos found for them, and the card check (Chris, 22
  // Dec 2026), on the engine's own drafts only. A fault here never costs a draft.
  let cardNotes = [];
  if (Array.isArray(doc.cardOptions) && !doc.own && !args.source_post) {
    try {
      const ready = await CARDS.prepare(doc, { team, posts: await store.enginePosts({ team_ids: [team], limit: 200 }), opts: { ...photoOpts(store), papers: await PAPERS.list(store).catch(() => []) } });
      doc = ready.doc; cardNotes = ready.notes;
    } catch (e) { console.error('card prepare:', e.message); cardNotes = ['The card check could not run, so the cards were saved as written.']; }
  }
  const id = String(args.id || newId(team)).replace(/[^a-z0-9-]/gi, '-').slice(0, 120);
  const row = await store.engineInsertPost({
    id, team_id: team, status: 'review', title: String(doc.title || ''), post_at: E.postAt(doc), doc,
    source_team: args.source_team || null, source_post: args.source_post || null, created_by: who, updated_by: who,
  });
  await store.engineEvent({ post_id: id, team_id: team, who, action: 'create', detail: { source_team: args.source_team || null, source_post: args.source_post || null } });
  return json({ ok: true, post: row, ...(cardNotes.length ? { card_notes: cardNotes } : {}) });
}

// Photos that fit a card, for the morning run to look at and choose from.
async function enginePhotos(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!teamById(ctx, team)) throw err('No such team.', 'ENGINE_NOT_FOUND');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const q = String(args.q || '').trim(), person = String(args.who || '').trim();
  if (args.upload) {
    // A picture someone holds the licence for (a stock photo they bought, our own shot), sent as bytes and kept in desk-assets.
    const u = args.upload, credit = String(u.credit || '').trim().slice(0, 120);
    if (!credit) return json({ ok: false, error: 'Say whose picture it is in credit (for an AI-made stock picture, start it with "AI-generated image").' });
    const saved = await (store.photoOpts && store.photoOpts.saveBytes || require('../lib/fromlink').saveBytes)(Buffer.from(String(u.data || ''), 'base64'), store.photoOpts || {});
    return json({ ok: true, photo: { url: saved.url, src: `upload:${saved.id}`, alt: String(u.alt || '').slice(0, 200), source: 'upload', credit } });
  }
  if (args.made) {
    // A generated background: checked, copied and labelled; with id, kept for that
    // draft, which the images cron then redraws.
    const m = args.made, post = args.id ? await editablePost(store, ctx, args.id) : null, bad = PHOTOS.madeIssues(m.prompt, post ? CARDS.sourcesOf(post.doc) : []).concat(m.svg ? PHOTOS.svgIssues(m.svg) : /^https:\/\//.test(String(m.url || '')) ? [] : ['it needs a drawing (svg) or an https link (url)']);
    if (bad.length) return json({ ok: false, error: `That picture can't be used: ${bad.join('; ')}.` });
    if (post && (post.team_id !== team || post.status !== 'review' || post.updated_by !== 'engine')) return json({ ok: false, error: 'Only a draft in Review in this team that nobody has changed can be given a picture this way.' });
    const kept = { ...(await PHOTOS.keep({ url: m.svg ? await PHOTOS.keepDrawing(store, m.svg) : String(m.url), alt: String(m.alt || 'Illustrative background').slice(0, 200), src: `ai:${Date.now()}`, source: 'ai', credit: PHOTOS.MADE_CREDIT }, store.photoOpts || {})), prompt: String(m.prompt).slice(0, 600) };
    if (post) {
      const saved = await store.engineUpdatePost(post.id, post.version, { doc: { ...post.doc, photoNeed: { ...(post.doc.photoNeed || { q: kept.alt }), made: kept } }, title: post.title, post_at: post.post_at, updated_by: 'engine' });
      if (!saved) return json({ ok: false, conflict: true, error: 'Someone saved this post meanwhile.' });
      await store.engineEvent({ post_id: post.id, team_id: team, who, action: 'save', detail: { keys: ['photoNeed'], why: 'generated background added' } });
    }
    return json({ ok: true, photo: kept });
  }
  if (!q && !person) throw err('Say what the picture should show (q), or who (who).', 'ENGINE_LIMIT');
  const posts = await store.enginePosts({ team_ids: [team], limit: 200 });
  if (args.keep) {
    const p = (await PHOTOS.find({ q, who: person, team, posts, numbers: String(args.numbers || ''), limit: 20 }, photoOpts(store))).photos.find((x) => x.src === args.keep);
    if (!p) throw err('That photo is not in the results any more. Search again.', 'ENGINE_NOT_FOUND');
    return json({ ok: true, photo: await PHOTOS.keep(p, store.photoOpts || {}) });
  }
  const r = await PHOTOS.find({ q, who: person, team, posts, numbers: String(args.numbers || ''), limit: Math.min(20, Number(args.limit) || 8) }, photoOpts(store));
  return json({ ok: true, ...r, note: 'Look at the pictures before choosing. Then call again with the same q or who and keep = its src: the photo that comes back goes straight into the card. skipped = used by this team in the last 45 days.' });
}

// The latest UK front pages (lib/papers.js): the list, one page to read, or
// the name and headline somebody has read off it.
async function enginePapers(store, args, { who }) {
  const ctx = await context(store, who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team first.', 'ENGINE_NOT_MEMBER');
  const id = String(args.id || '');
  if (id && (args.outlet || args.headline)) { const p = await PAPERS.name(store, id, args); if (!p) throw err('That front page is not kept any more.', 'ENGINE_NOT_FOUND'); return json({ ok: true, page: p }); }
  const days = Math.min(PAPERS.KEEP_DAYS, Math.max(1, Number(args.days) || 2)), from = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
  const pages = (await PAPERS.list(store)).filter((p) => (id ? p.id === id : p.date >= from));
  if (id && !pages.length) throw err('That front page is not kept any more.', 'ENGINE_NOT_FOUND');
  return json({ ok: true, pages, note: 'Open a page (url) and read the paper\'s name off its masthead and its main headline word for word, then save them with id, outlet and headline. On a card: layout "page", paper = the id. Never name a paper or quote a headline you have not read on the page.' });
}

// "Copy as an idea to Germany": any post the person can see (their own team's,
// or another team's scheduled or posted one) goes to Review in one of THEIR
// teams, without its posting plan or review history.
async function engineCopy(store, args, { who }) {
  const ctx = await context(store, who);
  const src = await store.enginePost(String(args.id || ''));
  const visible = src && (E.canEditTeam(ctx, src.team_id) || ['scheduled', 'posted'].includes(src.status));
  if (!visible) throw err('No such post.', 'ENGINE_NOT_FOUND');
  const { posting, review, posted, results, ...rest } = src.doc || {};
  const doc = { ...rest, copiedFrom: { team: src.team_id, id: src.id, at: new Date().toISOString(), by: who } };
  const out = await engineCreate(store, { team: args.to_team, doc, source_team: src.team_id, source_post: src.id }, { who });
  await store.engineEvent({ post_id: src.id, team_id: src.team_id, who, action: 'copy', detail: { to_team: args.to_team } });
  return out;
}

// Feasts for every tradition on the Plan calendar (Chris, 22 Dec 2026),
// Orthodox dates included; a feast already among the key dates is left out.
function feastDates(keyDates, from, to) {
  const F = require('../lib/feasts');
  const y0 = Number(String(from).slice(0, 4)), y1 = Number(String(to).slice(0, 4));
  const have = (f) => keyDates.some((k) => k.starts === f.date && String(k.title || '').toLowerCase().includes(f.name.toLowerCase().replace(/^the /, '').split(/[ ,(]/)[0]));
  const out = [];
  for (let y = y0; y <= y1; y++) for (const f of F.feastsIn(y)) {
    if (f.date < String(from).slice(0, 10) || f.date > String(to).slice(0, 10) || have(f)) continue;
    out.push({ team_id: null, starts: f.date, ends: null, title: f.name, kind: 'feast', confidence: 'fixed', angle: f.key === 'easter-orthodox' ? 'Kept on this day by every Orthodox church' : f.tradition === 'orthodox' ? 'Kept on this day by Orthodox churches on the Julian calendar' : `Kept by ${String(f.kept_by).replace(/^all\b/, 'Christians of every tradition')}` });
  }
  return out.sort((a, b) => a.starts.localeCompare(b.starts));
}

async function engineCalendar(store, args, { who }) {
  const ctx = await context(store, who);
  const from = args.from && /^\d{4}-\d{2}-\d{2}/.test(args.from) ? args.from : new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const to = args.to && /^\d{4}-\d{2}-\d{2}/.test(args.to) ? args.to : new Date(Date.now() + 35 * 864e5).toISOString().slice(0, 10);
  const mine = ctx.teams.filter((t) => E.canEditTeam(ctx, t.id)).map((t) => t.id);
  // E4 (Chris, 22 Nov 2026): the Parliamentary Monitor's big dates as markers,
  // for the UK and Scotland teams; never fails the Calendar.
  const P = require('../lib/parl');
  const parlTeams = mine.filter((t) => P.TEAM_PARLIAMENTS[t]);
  const [posts, keyDates, parl] = await Promise.all([
    store.enginePosts({ from, to, limit: 1000 }),
    store.engineKeyDates ? store.engineKeyDates({ team_ids: mine, from, to }) : [],
    parlTeams.length ? P.bigDates({ from, to }).then((r) => P.bigDatesFor(r, parlTeams)).catch(() => []) : [],
  ]);
  return json({
    from, to,
    teams: ctx.teams.map((t) => ({ id: t.id, name: t.name, flag: t.flag, mine: E.canEditTeam(ctx, t.id) })),
    items: E.calendarFor(posts, ctx),
    key_dates: keyDates.concat(parl, feastDates(keyDates, from, to)),
  });
}

// Plan: "draft this for that date". Anyone in the team can ask; the daily
// engine drafts open requests into Review and marks them drafted.
async function engineRequests(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const statuses = args.status ? [String(args.status)] : ['open', 'drafted'];
  return json({ team, requests: await store.engineRequests({ team_ids: [team], statuses, from: args.from, to: args.to }) });
}

async function engineRequest(store, args, { who }) {
  const ctx = await context(store, who);
  if (args.action === 'cancel' || args.action === 'drafted') {
    const [cur] = (await store.engineRequests({ team_ids: Object.keys(ctx.myTeams).concat(ctx.maintainer ? ctx.teams.map((t) => t.id) : []), statuses: ['open'] }))
      .filter((r) => Number(r.id) === Number(args.id));
    if (!cur) return json({ ok: false, error: 'No open request with that id in your teams.' });
    const fields = { status: args.action === 'cancel' ? 'cancelled' : 'drafted', done_at: new Date().toISOString(), done_by: who };
    if (args.action === 'drafted') fields.post_id = String(args.post_id || '') || null;
    const row = await store.engineUpdateRequest(cur.id, fields);
    return row ? json({ ok: true, request: row }) : json({ ok: false, error: 'That request was already handled.' });
  }
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You can only plan for your own teams.', 'ENGINE_NOT_MEMBER');
  const v = E.checkRequest(args);
  if (!v.ok) return json({ ok: false, error: v.error });
  if (v.request.source === 'evergreen') {
    const eg = (await store.engineEvergreen({ team_ids: [team] })).find((r) => Number(r.id) === Number(args.evergreen_id));
    if (!eg) return json({ ok: false, error: 'No such post in your evergreen bank.' });
    v.request.evergreen_id = eg.id;
  }
  const row = await store.engineInsertRequest({ team_id: team, ...v.request, requested_by: who });
  return json({ ok: true, request: row });
}

// Evergreen bank (A): past winners, due a fresh version 10 weeks after they
// last went out. Suggest only: a fresh draft is a Plan request.
async function engineEvergreen(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const [rows, reqs] = await Promise.all([store.engineEvergreen({ team_ids: [team] }), store.engineRequests({ team_ids: [team], statuses: ['open'] })]);
  const now = new Date();
  return json({
    team, due_weeks: E.EVERGREEN_DUE_WEEKS,
    posts: rows.map((r) => {
      const open = reqs.find((q) => Number(q.evergreen_id) === Number(r.id));
      return { ...r, ...E.evergreenState(r, now), requested: open ? { id: open.id, for_date: open.for_date } : null };
    }),
  });
}

async function engineEvergreenUpdate(store, args, { who }) {
  const ctx = await context(store, who);
  if (args.action === 'add') {
    const team = String(args.team || '');
    if (!E.canEditTeam(ctx, team)) throw err('You can only add to your own teams\' bank.', 'ENGINE_NOT_MEMBER');
    const v = E.checkEvergreen(args);
    if (!v.ok) return json({ ok: false, error: v.error });
    const row = await store.engineInsertEvergreen({ team_id: team, ...v.row, source_post: args.source_post ? String(args.source_post) : null, added_by: who, updated_by: who });
    return json({ ok: true, post: row });
  }
  const mine = Object.keys(ctx.myTeams).concat(ctx.maintainer ? ctx.teams.map((t) => t.id) : []);
  const cur = (await store.engineEvergreen({ team_ids: mine })).find((r) => Number(r.id) === Number(args.id));
  if (!cur) return json({ ok: false, error: 'No such post in your teams\' banks.' });
  const today = new Date();
  const fields = args.action === 'snooze' ? { snoozed_until: new Date(today.getTime() + 28 * 864e5).toISOString().slice(0, 10) }
    : args.action === 'retire' ? { status: 'retired' }
    : args.action === 'restore' ? { status: 'active', snoozed_until: null }
    : args.action === 'went_out' ? { last_out: String(args.last_out || today.toISOString().slice(0, 10)).slice(0, 10), snoozed_until: null }
    : null;
  if (!fields) return json({ ok: false, error: `Unknown action: ${args.action}.` });
  const row = await store.engineUpdateEvergreen(cur.id, { ...fields, updated_by: who });
  return json({ ok: true, post: row ? { ...row, ...E.evergreenState(row, today) } : null });
}

// Slice 2: a finished image for a post (the desk draws cards in the browser).
// Stored in the private engine-media bucket; the desk then saves the returned
// path in the post's `final` snapshot, and the publisher signs a short-lived
// link for Facebook or Instagram to fetch.
const MEDIA_MAX_BYTES = 3 * 1024 * 1024;
// Inbox [slice 3]: comments and DMs read on the Mini. Desk-only actions
// (done, reopen, assign, label) apply at once; anything that changes Facebook
// or Instagram is queued for the Mini, which sends it with the person's own
// Page token after a 10-second undo window. Every action is the history.
const I = require('../lib/inbox');
const SENT = require('../lib/sentiment');
// Each item's tone from its words (lib/sentiment.js, no paid AI); our own
// replies have none. Worked out as it is read, so nothing is stored.
// A tone fixed by hand (tone_set) wins; tone_rule keeps what the words said.
const ruleTone = (i) => (SENT.toneOf(i.text, { lang: langOf(i.text) }) || {}).tone || null;
const toned = (items) => items.map((i) => {
  if (i.from_us) return i;
  const rule = ruleTone(i);
  return i.tone_set ? { ...i, tone: i.tone_set === 'neutral' ? null : i.tone_set, tone_rule: rule, tone_fixed: true } : { ...i, tone: rule };
});
const TONES = ['positive', 'neutral', 'negative', 'mixed'];
// Inbox checks [Priority One, 3 Nov]: a teammate marked needs_check has their
// Facebook and Instagram actions wait (status 'check') until a team admin, or
// the maintainer, approves; then they're queued like any other.
const isChecker = (ctx, team) => ctx.maintainer || ctx.myTeams[team] === 'admin';
async function needsCheck(store, team, who) {
  const m = (await store.engineMembers({ team_id: team })).find((x) => String(x.who).toLowerCase() === String(who).toLowerCase());
  return !!(m && m.needs_check);
}
async function inboxItem(store, ctx, id) {
  const item = await store.engineInboxItem(String(id || ''));
  if (!item || !E.canEditTeam(ctx, item.team_id)) throw err('No such item in your teams.', 'ENGINE_NOT_FOUND');
  return item;
}

async function engineInbox(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  if (args.thread) {
    const items = await store.engineInbox({ team_ids: [team], thread_id: String(args.thread), limit: 500 });
    return json({ team, thread: String(args.thread), items: toned(items) });
  }
  const status = args.status === 'all' ? null : [args.status === 'done' ? 'done' : 'open'];
  const accounts = [].concat(args.accounts || []).map(String).filter(Boolean).slice(0, 30);
  const q = String(args.q || '').trim();
  const items = await store.engineInbox({ team_ids: [team], statuses: status, platform: args.platform || null, kind: args.kind || null, before: args.before || null, since: args.since || null, account_keys: accounts.length ? accounts : null, q: q || null, limit: args.limit || 200 });
  const allOpen = await store.engineInbox({ team_ids: [team], statuses: ['open'], limit: 1000 });
  // Per-account open counts always cover every account, so the picker can show them.
  const byAccount = {};
  for (const i of allOpen) if (!i.from_us) byAccount[i.account_key] = (byAccount[i.account_key] || 0) + 1;
  const open = accounts.length ? allOpen.filter((i) => accounts.includes(i.account_key)) : allOpen;
  const counts = { open: open.length, facebook: 0, instagram: 0, messages: 0, mentions: 0, mine: 0, fb_comments: 0, messenger: 0, ig_comments: 0, ig_dms: 0, flagged: 0, accounts: byAccount, all_open: allOpen.length };
  for (const i of open) {
    counts[i.platform]++; if (i.kind === 'message') counts.messages++; if (i.kind === 'mention') counts.mentions++;
    if (i.kind === 'comment') counts[i.platform === 'facebook' ? 'fb_comments' : 'ig_comments']++;
    if (i.kind === 'message') counts[i.platform === 'facebook' ? 'messenger' : 'ig_dms']++;
    if (i.hidden || (i.labels || []).some((l) => /^(auto-hidden|threat|abuse)/i.test(l))) counts.flagged++; if (String(i.assigned_to || '').toLowerCase() === String(who).toLowerCase()) counts.mine++; }
  const pending = await store.engineInboxActions({ team_ids: [team], statuses: ['queued', 'running'], limit: 100 });
  const waiting = await store.engineInboxActions({ team_ids: [team], statuses: ['check'], limit: 200 });
  counts.check = waiting.length;
  const alerts = await store.engineInboxAlerts({ team_ids: [team], statuses: ['open'], since: new Date(Date.now() - 24 * 3600_000).toISOString() });
  // Who can reply for each of the team's accounts: the people to assign to.
  const t = teamById(ctx, team);
  const keys = new Set(((t && t.accounts) || []).map((a) => a.key));
  const [members, rights] = await Promise.all([store.engineMembers({ team_id: team }), store.engineAllRights ? store.engineAllRights() : []]);
  const people = members.map((m) => ({ who: m.who, role: m.role, accounts: rights.filter((r) => String(r.who).toLowerCase() === String(m.who).toLowerCase() && keys.has(r.account_key)).map((r) => r.account_key) }));
  const tones = { positive: 0, negative: 0, mixed: 0 };
  for (const i of toned(open)) { if (i.from_us) continue; if (i.tone && tones[i.tone] != null) tones[i.tone]++; }
  // Waiting checks with the comment each one is about, for the To check tab.
  const checkItems = waiting.length ? await Promise.all([...new Set(waiting.map((a) => a.item_id))].map((id) => store.engineInboxItem(id))) : [];
  const checks = waiting.map((a) => ({ ...a, item: toned(checkItems.filter(Boolean)).find((i) => i.id === a.item_id) || null }));
  const mine = members.find((m) => String(m.who).toLowerCase() === String(who).toLowerCase());
  return json({ team, items: toned(items), counts, tone: tones, pending, alerts, people, checks, me: { needs_check: !!(mine && mine.needs_check), checker: isChecker(ctx, team) } });
}

async function engineInboxAct(store, args, { who }) {
  const ctx = await context(store, who);
  const item = await inboxItem(store, ctx, args.id);
  return json(await actOn(store, ctx, item, args, who, I.UNDO_MS));
}

// One item, one action: desk-only ones apply at once, Meta ones are queued
// for undoMs. Shared by the single and bulk tools so the rules can't drift.
async function actOn(store, ctx, item, args, who, undoMs, rightsCache) {
  const action = String(args.action || '');
  const now = new Date();
  const base = { item_id: item.id, team_id: item.team_id, account_key: item.account_key, action, by: who };
  if (action === 'tone') {
    const tone = String(args.tone || '');
    if (!TONES.includes(tone)) return { ok: false, error: 'Tone is positive, neutral, negative or mixed.' };
    if (item.from_us) return { ok: false, error: 'Our own replies have no tone.' };
    const rule = ruleTone(item) || 'neutral';
    // Back to what the words say clears the fix; either way it's in the history.
    const fields = tone === rule ? { tone_set: null, tone_set_by: null } : { tone_set: tone, tone_set_by: who };
    const saved = await store.engineInboxUpdate(item.id, { ...fields, updated_at: now.toISOString(), updated_by: who });
    await store.engineInboxInsertAction({ ...base, detail: { tone, rule }, status: 'done', run_after: now.toISOString(), done_at: now.toISOString() });
    return { ok: true, item: saved ? toned([saved])[0] : null };
  }
  if (I.DESK_ACTIONS.includes(action)) {
    let fields;
    if (action === 'done' || action === 'reopen') fields = { status: action === 'done' ? 'done' : 'open' };
    else if (action === 'assign') fields = { assigned_to: args.assign_to ? String(args.assign_to).slice(0, 120) : null };
    else {
      const labels = [...new Set([].concat(args.labels || []).map((l) => String(l).trim().slice(0, 30)).filter(Boolean))];
      if (labels.length > 10) return { ok: false, error: 'At most 10 labels.' };
      fields = { labels };
    }
    const saved = await store.engineInboxUpdate(item.id, { ...fields, updated_at: now.toISOString(), updated_by: who });
    await store.engineInboxInsertAction({ ...base, detail: fields, status: 'done', run_after: now.toISOString(), done_at: now.toISOString() });
    return { ok: true, item: saved };
  }
  // Hand-off mode: the app is in Development mode, so replies and moderation
  // made through it on Facebook aren't seen by the public. Business Suite instead.
  if (H.on() && !H.isDirect('facebook') && item.platform === 'facebook') return { ok: false, error: 'Facebook replies and moderation are done in Meta Business Suite for now: the desk Inbox is read-only for Facebook while the Meta app is in Development mode.' };
  const kind = ['reply', 'private_reply'].includes(action) ? 'reply' : 'moderate';
  const rights = (rightsCache && rightsCache[kind]) || (await store.engineRights({ who, kind })).map((r) => r.account_key);
  if (!rights.includes(item.account_key)) return { ok: false, error: `You can't act for ${item.account_key}: connect Facebook with a Page role on it, or leave it for someone who has one.` };
  let lastIncomingAt, recipient;
  if (item.kind === 'message') {
    const thread = await store.engineInbox({ team_ids: [item.team_id], thread_id: item.thread_id, limit: 500 });
    const theirs = thread.filter((m) => !m.from_us);
    const last = theirs[theirs.length - 1] || item;
    lastIncomingAt = last.created_at; recipient = last.author_id;
    if (!recipient) return { ok: false, error: "Can't tell who to reply to in this conversation." };
  }
  const ok = I.allowed(item, action, { text: args.text, lastIncomingAt, now: now.getTime(), attachment: args.attachment || undefined });
  if (!ok.ok) return ok;
  const attachment = args.attachment ? I.attachmentOk(args.attachment).attachment : null;
  // Petition links become tracked Copilot links (or the same code as a long
  // link if Copilot can't be reached) before anything is queued.
  const tr = args.text ? await T.trackForItem(store, item, String(args.text).trim(), { action, who }) : { text: null, links: [] };
  const detail = { ...(recipient ? { recipient } : {}), ...(attachment ? { attachment } : {}), ...(tr.links.length ? { links: tr.links.map(({ to, code, via }) => ({ to, code, via })) } : {}) };
  if (await needsCheck(store, item.team_id, who)) {
    const row = await store.engineInboxInsertAction({ ...base, text: tr.text, detail, run_after: now.toISOString(), status: 'check' });
    return { ok: true, check: row, links: detail.links || [] };
  }
  const row = await store.engineInboxInsertAction({
    ...base, text: tr.text, detail,
    run_after: new Date(now.getTime() + undoMs).toISOString(), status: 'queued',
  });
  return { ok: true, queued: row, undo_until: row.run_after, links: detail.links || [] };
}

// Bulk by topic: one action on up to 100 items. Replies rotate through the
// texts given, so the account doesn't post the same words a hundred times.
// Meta actions wait 30 seconds; anything a rule refuses is listed, not fatal.
async function engineInboxBulk(store, args, { who }) {
  const ctx = await context(store, who);
  const ids = [...new Set([].concat(args.ids || []).map(String))];
  if (!ids.length) return json({ ok: false, error: 'Pick some comments first.' });
  if (ids.length > 100) return json({ ok: false, error: 'At most 100 at a time.' });
  const texts = [].concat(args.texts || (args.text ? [args.text] : [])).map((t) => String(t).trim()).filter(Boolean).slice(0, 5);
  if (['reply', 'private_reply'].includes(args.action) && !texts.length) return json({ ok: false, error: 'Write the reply first.' });
  const rights = { reply: (await store.engineRights({ who, kind: 'reply' })).map((r) => r.account_key), moderate: (await store.engineRights({ who, kind: 'moderate' })).map((r) => r.account_key) };
  const done = [], refused = [];
  let n = 0;
  for (const id of ids) {
    const item = await store.engineInboxItem(id);
    if (!item || !E.canEditTeam(ctx, item.team_id)) { refused.push({ id, error: 'Not in your teams.' }); continue; }
    if (item.kind !== 'comment' && !['done', 'reopen', 'assign', 'label'].includes(args.action)) { refused.push({ id, error: 'Messages are answered one by one.' }); continue; }
    const r = await actOn(store, ctx, item, { ...args, text: texts.length ? texts[n % texts.length] : args.text }, who, I.BULK_UNDO_MS, rights);
    if (r.ok) { done.push(r.queued ? { id, action_id: r.queued.id } : r.check ? { id, check: r.check.id } : { id }); if (r.queued || r.check) n++; } else refused.push({ id, error: r.error });
  }
  const queued = done.filter((d) => d.action_id);
  return json({ ok: true, done: done.length, refused, action_ids: queued.map((d) => d.action_id), undo_until: queued.length ? new Date(Date.now() + I.BULK_UNDO_MS).toISOString() : null, for_check: done.filter((d) => d.check).length });
}

// Inbox checks: approve or send back a waiting action (team admins, not on
// their own), or switch checks on or off for a teammate (team admins).
async function engineInboxCheck(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  if (!isChecker(ctx, team)) return json({ ok: false, error: 'Only team admins check teammates\' actions.' });
  if (args.person != null) {
    const m = (await store.engineMembers({ team_id: team })).find((x) => String(x.who).toLowerCase() === String(args.person).toLowerCase());
    if (!m) return json({ ok: false, error: 'They are not in that team.' });
    const row = await store.engineSetNeedsCheck(team, m.who, !!args.needs_check);
    return json({ ok: true, person: m.who, needs_check: !!(row ? row.needs_check : args.needs_check) });
  }
  const a = (await store.engineInboxActions({ team_ids: [team], statuses: ['check'], limit: 500 })).find((r) => Number(r.id) === Number(args.action_id));
  if (!a) return json({ ok: false, error: 'Already checked, or withdrawn.' });
  if (String(a.by).toLowerCase() === String(who).toLowerCase()) return json({ ok: false, error: 'Someone else checks your own actions.' });
  const now = new Date();
  const note = String(args.note || '').trim().slice(0, 300);
  if (args.decision === 'approve') {
    const row = await store.engineInboxUpdateAction(a.id, 'check', { status: 'queued', run_after: new Date(now.getTime() + I.UNDO_MS).toISOString(), detail: { ...(a.detail || {}), checked_by: who, checked_at: now.toISOString() } });
    return json(row ? { ok: true, queued: row, undo_until: row.run_after } : { ok: false, error: 'Already checked, or withdrawn.' });
  }
  if (args.decision === 'reject') {
    const row = await store.engineInboxUpdateAction(a.id, 'check', { status: 'cancelled', done_at: now.toISOString(), detail: { ...(a.detail || {}), checked_by: who, checked_at: now.toISOString(), sent_back: true, note } });
    return json(row ? { ok: true, sent_back: row } : { ok: false, error: 'Already checked, or withdrawn.' });
  }
  return json({ ok: false, error: 'decision is approve or reject.' });
}

// A person's own desk settings and saved views. Only the listed keys, each
// kept small; nothing here is shared with the team.
const PREF_KEYS = { inbox_views: 20000, settings: 4000, bell_seen: 40 };
async function enginePrefsTool(store, args, { who }) {
  await context(store, who);
  const cur = await store.enginePrefs(who);
  if (!args.set) return json({ prefs: cur });
  const next = { ...cur };
  for (const [k, v] of Object.entries(args.set || {})) {
    if (!PREF_KEYS[k]) return json({ ok: false, error: `Unknown setting: ${k}.` });
    if (JSON.stringify(v).length > PREF_KEYS[k]) return json({ ok: false, error: 'That is too much to save.' });
    if (v == null) delete next[k]; else next[k] = v;
  }
  await store.engineSavePrefs(who, next, who);
  return json({ ok: true, prefs: next });
}

async function engineInboxUndo(store, args, { who }) {
  const ctx = await context(store, who);
  const rows = await store.engineInboxActions({ team_ids: Object.keys(ctx.myTeams).concat(ctx.maintainer ? ctx.teams.map((t) => t.id) : []), statuses: ['queued', 'check'], limit: 500 });
  if (Array.isArray(args.action_ids)) {
    const want = new Set(args.action_ids.map(Number));
    let undone = 0;
    for (const a of rows.filter((r) => want.has(Number(r.id)))) {
      if (String(a.by).toLowerCase() !== String(who).toLowerCase() && !ctx.maintainer) continue;
      if (await store.engineInboxUpdateAction(a.id, a.status, { status: 'cancelled', done_at: new Date().toISOString() })) undone++;
    }
    return json({ ok: undone > 0, undone, of: want.size, ...(undone ? {} : { error: 'Too late to undo: they have already gone to Meta.' }) });
  }
  const a = rows.find((r) => Number(r.id) === Number(args.action_id));
  if (!a) return json({ ok: false, error: 'Too late to undo: it has already gone to Meta, or was undone.' });
  if (String(a.by).toLowerCase() !== String(who).toLowerCase() && !ctx.maintainer) return json({ ok: false, error: 'Only the person who did it can undo it.' });
  const done = await store.engineInboxUpdateAction(a.id, a.status, { status: 'cancelled', done_at: new Date().toISOString() });
  return json(done ? { ok: true, cancelled: done } : { ok: false, error: 'Too late to undo: it has already gone to Meta.' });
}

// Supporter history: one person's comments and messages on the team's
// accounts in the last 90 days (they're one author_id per platform).
async function engineInboxPerson(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  if (!args.author_id) return json({ ok: false, error: 'author_id is needed.' });
  const since = new Date(Date.now() - 90 * 24 * 3600_000).toISOString();
  const all = await store.engineInbox({ team_ids: [team], author_id: String(args.author_id), since, limit: 500 });
  const rows = all.filter((r) => !r.from_us);
  const labels = [...new Set(rows.flatMap((r) => r.labels || []))];
  const author = String(args.author_id);
  // 19B (Priority Three, 4 Nov): a few fixed tags on a person, never free text,
  // seen only by this team and gone 120 days after they were last set.
  let tags = await personTagsGet(store, team, author);
  if (args.tags !== undefined) {
    const want = [...new Set([].concat(args.tags || []).map(String))];
    const bad = want.filter((t) => !PERSON_TAGS.includes(t));
    if (bad.length) return json({ ok: false, error: `Tags are one of: ${PERSON_TAGS.join(', ')}.` });
    tags = want.length ? { tags: want, by: who, at: new Date().toISOString(), expires_at: new Date(Date.now() + PERSON_TAG_DAYS * 864e5).toISOString() } : null;
    await personTagsPut(store, team, author, tags, who);
  }
  // 19E: what the team already did about this person, from the moderation log. Nothing new is stored.
  const ids = all.map((r) => r.id).slice(0, 200);
  const acts = ids.length ? await store.engineInboxActions({ team_ids: [team], item_ids: ids, limit: 200 }) : [];
  const handled = acts.filter((a) => HANDLED.includes(a.action) && ['done', 'queued', 'running', 'check'].includes(a.status))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 12)
    .map((a) => ({ action: a.action, by: a.by, at: a.created_at, item_id: a.item_id, status: a.status }));
  return json({
    team, author_id: author, author_name: (rows[0] && rows[0].author_name) || null,
    counts: { comments: rows.filter((r) => r.kind === 'comment').length, messages: rows.filter((r) => r.kind === 'message').length, hidden: rows.filter((r) => r.hidden).length, on_ads: rows.filter((r) => r.is_ad).length },
    labels, recent: rows.slice(0, 8),
    tags: tags ? tags.tags : [], tags_by: tags ? tags.by : null, tags_at: tags ? tags.at : null, tags_expire: tags ? tags.expires_at : null,
    tag_choices: PERSON_TAGS, handled,
  });
}
const PERSON_TAGS = ['Regular supporter', 'Asks questions', 'Journalist', 'Politician', 'Organisation', 'Repeat abuse'];
const PERSON_TAG_DAYS = 120;
const HANDLED = ['reply', 'private_reply', 'like', 'hide', 'unhide', 'delete', 'ban', 'unban', 'assign', 'label', 'tone', 'done'];
const tagDocId = (team, author) => `pt_${team}_${String(author).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 200);
async function personTagsGet(store, team, author) {
  let doc = null;
  if (store.personTagsGet) doc = await store.personTagsGet(team, author);
  else {
    const D = require('../lib/desk');
    try {
      // Sweep anything past its 120 days first, so expired tags are really gone.
      await D.pg('DELETE', `engine_desk_docs?collection=eq.personTags&data->>expires_at=lt.${encodeURIComponent(new Date().toISOString())}`, undefined, 'return=minimal');
      const rows = await D.pg('GET', `engine_desk_docs?select=data&collection=eq.personTags&id=eq.${encodeURIComponent(tagDocId(team, author))}`);
      doc = (rows[0] && rows[0].data) || null;
    } catch (e) { doc = null; }
  }
  if (!doc || !Array.isArray(doc.tags) || !doc.tags.length || Date.parse(doc.expires_at) < Date.now()) return null;
  return doc;
}
async function personTagsPut(store, team, author, doc, who) {
  if (store.personTagsPut) return store.personTagsPut(team, author, doc);
  const D = require('../lib/desk');
  if (!doc) return D.pg('DELETE', `engine_desk_docs?collection=eq.personTags&id=eq.${encodeURIComponent(tagDocId(team, author))}`, undefined, 'return=minimal');
  return D.docsPut('personTags', tagDocId(team, author), { team, author_id: String(author), ...doc }, who, { engine: true });
}

// 33 (Priority Two, 3 Nov): a team's house rules (voice, tone, audience,
// always, never, style, and the rules people added), the saved copy over the
// built-in default, with prompt-ready text for compose, inbox or the morning run.
async function engineHouseRules(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const HR = require('../lib/house-rules');
  const D = () => require('../lib/desk');
  // Save (anyone in the team): sections and rules, or reset: true for the built-in default.
  if (args.set || args.reset) {
    const s = args.set || {};
    const doc = args.reset ? { team, updated_by: who, updated_at: new Date().toISOString() }
      : { team, sections: s.sections && typeof s.sections === 'object' ? s.sections : undefined, rules: Array.isArray(s.rules) ? s.rules : undefined, updated_by: who, updated_at: new Date().toISOString() };
    const clean = HR.merge(team, doc);
    const out = { team, updated_by: who, updated_at: doc.updated_at, ...(args.reset ? {} : { sections: clean.sections, rules: clean.rules }) };
    if (store.houseRulesPut) await store.houseRulesPut(team, out);
    else await D().docsPut('houseRules', `hr_${team}`, out, who, { engine: true });
  }
  let saved = null;
  if (store.houseRulesDoc) saved = await store.houseRulesDoc(team);
  else { try { const rows = await D().docsList('houseRules', { team, engine: true }); saved = (rows.find((r) => r.id === `hr_${team}`) || {}).data || null; } catch (e) { saved = null; } }
  const h = HR.merge(team, saved);
  const where = ['compose', 'inbox', 'morning'].includes(args.for) ? args.for : 'compose';
  return json({ ...h, sections_order: HR.SECTIONS, default_sections: HR.defaults(team).sections, default_rules: HR.defaults(team).rules, text: HR.text(h, where), for: where });
}

// 28A/B (Priority Two, 3 Nov): our Instagram beside allied organisations'
// Instagram over the last days (30 by default): followers, posts, likes +
// comments, and per post. Allies only: opponents are left out on purpose.
// The watch countries each team sees (lib/watchlists.js, every country since 2 Dec 2026).
function teamCountry(team) { const c = require('../lib/watchlists').teamCountries(team); return c ? c.join(',') : null; }
async function engineBenchmark(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  const t = teamById(ctx, team);
  if (!t || !E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const days = [7, 30, 90].includes(Number(args.days)) ? Number(args.days) : 30;
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const country = args.country === 'all' ? null : String(args.country || teamCountry(team) || '') || null;
  const igs = (t.accounts || []).filter((a) => a.platform === 'instagram' && (a.ig_id || a.handle));
  const B = await store.allyBenchmark({ country, since, ig_ids: igs.map((a) => ({ ig_id: a.ig_id || null, handle: a.handle || null, key: a.key })) });
  const row = (o) => ({ ...o, engagement: o.likes + o.comments, per_post: o.posts ? Math.round((o.likes + o.comments) / o.posts) : 0, per_1k_followers: o.followers ? Math.round((o.likes + o.comments) / o.posts / o.followers * 1000 * 10) / 10 || 0 : null });
  const rows = (B.accounts || []).map((a) => {
    const ps = (B.posts || []).filter((p) => p.username === a.username);
    const top = ps.slice().sort((x, y) => ((y.like_count || 0) + (y.comments_count || 0)) - ((x.like_count || 0) + (x.comments_count || 0)))[0];
    return row({ name: a.label || a.username, handle: a.username, country: a.country, topic: a.topic, ours: false, followers: a.followers_count || null, posts: ps.length,
      likes: ps.reduce((n, p) => n + (p.like_count || 0), 0), comments: ps.reduce((n, p) => n + (p.comments_count || 0), 0),
      top: top ? { url: top.permalink, text: String(top.caption || '').slice(0, 140), engagement: (top.like_count || 0) + (top.comments_count || 0), at: top.timestamp } : null });
  }).filter((r) => r.posts);
  for (const o of B.ours || []) {
    const by = Object.fromEntries((o.metrics || []).map((m) => [m.media_id, m]));
    const likes = o.media.reduce((n, m) => n + ((by[m.media_id] || {}).likes || 0), 0), comments = o.media.reduce((n, m) => n + ((by[m.media_id] || {}).comments || 0), 0);
    const acc = igs.find((a) => a.key === o.key) || {};
    rows.push(row({ name: acc.name || ('@' + (o.username || 'us')), handle: o.username, country: teamCountry(team) || null, ours: true, followers: o.followers, posts: o.media.length, likes, comments, top: null }));
  }
  rows.sort((a, b) => b.per_post - a.per_post);
  return json({ team, days, country: country || 'all', measure: 'likes + comments on Instagram', rows, note: 'Allies only. Their figures come from Instagram business discovery: likes and comments, no reach.' });
}

// 10A (Priority Two, 3 Nov): the post a conversation is on, with its newest
// nightly figures (reactions by type, shares, comments, views) and the post's
// own tone. Facebook pictures can't be shown (Meta's stored picture links
// expire); Instagram thumbnails can.
async function engineInboxPost(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const thread = String(args.thread_id || '');
  if (!thread) return json({ ok: false, error: 'thread_id is needed.' });
  const rows = await store.engineInbox({ team_ids: [team], thread_id: thread, limit: 1000 });
  if (!rows.length) return json({ ok: false, error: 'No conversation with that id in this team.' });
  const r0 = rows[0];
  const fig = store.postFigures ? await store.postFigures({ platform: r0.platform, id: thread }).catch(() => null) : null;
  const text = (fig && fig.text) || r0.post_text || '';
  const t = text ? SENT.toneOf(text, { lang: langOf(text) }) : null;
  const theirs = rows.filter((r) => !r.from_us);
  return json({
    team, thread_id: thread, platform: r0.platform, account_key: r0.account_key, is_ad: !!r0.is_ad,
    text: String(text).slice(0, 600), url: (fig && fig.url) || r0.post_url || null, img: (fig && fig.img) || null, type: (fig && fig.type) || null, at: (fig && fig.at) || null,
    figures: fig && fig.collected_date ? { as_of: fig.collected_date, views: fig.views ?? null, reactions: fig.reactions, shares: fig.shares ?? null, comments: fig.comments ?? null, saved: fig.saved ?? null } : null,
    tone: (t && t.tone) || 'neutral',
    here: { comments: theirs.length, open: theirs.filter((r) => r.status === 'open').length, ours: rows.length - theirs.length },
  });
}

// 35A (Priority Two, 3 Nov): the team's own past replies to comments like
// this one, matched by shared words (no AI). Up to three, best first.
const SIM_STOP = new Set('the and for you your our are was this that with have has had not but they them their what when where who why how can could would will just about from into its is be been being a an to of in on at by or as if so do does did i me my we us he she his her him all any more most some such than too very also there here then now only own same other out up down off over under again once yes no ok please thanks thank'.split(' '));
const simWords = (t) => new Set(String(t || '').toLowerCase().normalize('NFKD').replace(/https?:\S+/g, ' ').split(/[^\p{L}\p{N}']+/u).filter((w) => w.length > 2 && !SIM_STOP.has(w)));
function simScore(a, b) { if (!a.size || !b.size) return 0; let n = 0; for (const w of a) if (b.has(w)) n++; return n / Math.min(a.size, b.size) * (n >= 2 ? 1 : 0.5); }
async function engineInboxSimilar(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const item = args.id && store.engineInboxItem ? await store.engineInboxItem(String(args.id)) : null;
  const text = String(args.text || (item && item.team_id === team ? item.text : '') || '');
  const mine = simWords(text);
  if (!mine.size) return json({ team, replies: [] });
  const acts = (await store.engineInboxActions({ team_ids: [team], limit: 1000 })).filter((a) => a.action === 'reply' && a.status === 'done' && a.text && a.item_id !== args.id);
  const parents = store.engineInboxByIds ? await store.engineInboxByIds(acts.map((a) => a.item_id)) : [];
  const byId = Object.fromEntries(parents.map((p) => [p.id, p]));
  const seen = new Set();
  const out = acts.map((a) => { const p = byId[a.item_id]; return p ? { a, p, score: simScore(mine, simWords(p.text)) } : null; })
    .filter((x) => x && x.score >= 0.34).sort((x, y) => y.score - x.score || String(y.a.created_at).localeCompare(String(x.a.created_at)))
    .filter((x) => { const k = String(x.a.text).toLowerCase().replace(/\s+/g, ' ').trim(); if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 3)
    .map((x) => ({ text: x.a.text, by: x.a.by, at: x.a.created_at, to: String(x.p.text || '').slice(0, 160), to_name: x.p.author_name || null, platform: x.p.platform, score: Math.round(x.score * 100) / 100 }));
  return json({ team, replies: out });
}

// By post: the last 7 days' comments grouped by the post or ad they're on,
// busiest unanswered first.
async function engineInboxPosts(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const days = Math.min(30, Math.max(1, Number(args.days) || 7));
  const rows = await store.engineInbox({ team_ids: [team], kind: 'comment', since: new Date(Date.now() - days * 24 * 3600_000).toISOString(), limit: 1000 });
  const by = {};
  for (const r of rows) {
    const p = by[r.thread_id] || (by[r.thread_id] = { thread_id: r.thread_id, account_key: r.account_key, platform: r.platform, post_text: r.post_text, post_url: r.post_url, is_ad: r.is_ad, comments: 0, open: 0, hidden: 0, ours: 0, last_at: r.created_at, tone: { positive: 0, negative: 0, mixed: 0, neutral: 0 } });
    if (r.from_us) { p.ours++; continue; }
    p.comments++; if (r.status === 'open') p.open++; if (r.hidden) p.hidden++;
    { const t = SENT.toneOf(r.text, { lang: langOf(r.text) }); if (t) p.tone[t.tone]++; }
    if (r.created_at > p.last_at) p.last_at = r.created_at;
  }
  const posts = Object.values(by).filter((p) => p.comments).sort((a, b) => b.open - a.open || String(b.last_at).localeCompare(String(a.last_at)));
  return json({ team, days, posts: args.ads ? posts.filter((p) => p.is_ad) : posts });
}

// Auto-hide list: everyone in the team sees it; team admins change it.
async function engineInboxRules(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  return json({ team, rules: await store.engineInboxRules({ team_ids: [team] }), scam_phrases: I.SCAM_PHRASES, can_edit: ctx.maintainer || ctx.myTeams[team] === 'admin' });
}
async function engineInboxRule(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  if (!(ctx.maintainer || ctx.myTeams[team] === 'admin')) return json({ ok: false, error: "Only the team's admins can change the auto-hide list." });
  if (args.action === 'remove') {
    const gone = await store.engineDeleteInboxRule(args.id, team);
    return json(gone ? { ok: true, rules: await store.engineInboxRules({ team_ids: [team] }) } : { ok: false, error: 'No such rule.' });
  }
  if (args.action !== 'add') return json({ ok: false, error: 'action is add or remove.' });
  const c = I.checkRule({ kind: args.kind, value: args.value });
  if (!c.ok) return json(c);
  const have = await store.engineInboxRules({ team_ids: [team] });
  if (have.some((r) => r.kind === args.kind && String(r.value).toLowerCase() === c.value.toLowerCase())) return json({ ok: false, error: 'Already on the list.' });
  if (have.length >= 200) return json({ ok: false, error: 'At most 200 rules.' });
  await store.engineInsertInboxRule({ team_id: team, kind: args.kind, value: c.value, created_by: who });
  return json({ ok: true, rules: await store.engineInboxRules({ team_ids: [team] }) });
}

async function engineInboxAlert(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const done = await store.engineUpdateInboxAlert(args.id, team, { status: 'seen', seen_by: who, seen_at: new Date().toISOString() });
  return json(done ? { ok: true, alert: done } : { ok: false, error: 'No such alert.' });
}

// Settings › Team and access [gaps §7]: per person and account, what they can
// do (post, reply and DM, moderate; analytics per team), where it comes from
// (Facebook, set up by hand, none) and what an admin narrowed. Admins narrow,
// never widen: a limit only ever turns something off. Initials (2-3 letters,
// ideally the person's Copilot ones) go into their tracked links.
const ACCESS_KINDS = ['post', 'reply', 'moderate'];
async function engineAccessList(store, team, ctx) {
  const t = teamById(ctx, team);
  const members = (await store.engineMembers({ team_id: team })) || [];
  const whos = [...new Set(members.map((m) => m.who))];
  const [rights, limits, people] = await Promise.all([store.engineAllRightsFor({ whos }), store.engineAccessLimits({ team_id: team }), store.enginePeople()]);
  const accounts = (t.accounts || []).filter((a) => a.platform !== 'x');
  return {
    team, can_edit: ctx.maintainer || ctx.myTeams[team] === 'admin', kinds: ACCESS_KINDS,
    accounts: accounts.map((a) => ({ key: a.key, name: a.name || a.key, platform: a.platform })),
    people: members.map((m) => {
      const lim = (k) => limits.find((l) => l.who.toLowerCase() === m.who.toLowerCase() && l.account_key === k) || {};
      const initials = ((people || []).find((p) => p.who.toLowerCase() === m.who.toLowerCase()) || {}).initials || null;
      return {
        who: m.who, role: m.role, initials, analytics: lim('*').can_analytics !== false,
        accounts: accounts.map((a) => {
          const r = rights.find((x) => x.who.toLowerCase() === m.who.toLowerCase() && x.account_key === a.key);
          const l = lim(a.key);
          return { key: a.key, source: r ? (r.source === 'meta' ? 'meta' : 'hand') : null, checked_at: r ? r.checked_at : null,
            ...Object.fromEntries(ACCESS_KINDS.map((k) => [k, !!r && l[`can_${k}`] !== false])), narrowed: ACCESS_KINDS.filter((k) => l[`can_${k}`] === false) };
        }),
      };
    }),
  };
}
async function engineAccess(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const admin = ctx.maintainer || ctx.myTeams[team] === 'admin';
  const now = new Date().toISOString();
  if (args.action === 'initials') {
    const target = String(args.who || who);
    if (target.toLowerCase() !== String(who).toLowerCase() && !admin) return json({ ok: false, error: "Only the team's admins can set someone else's initials." });
    const ini = String(args.initials || '').trim().toUpperCase();
    if (!/^[A-Z]{2,3}$/.test(ini)) return json({ ok: false, error: 'Initials are 2 or 3 letters, ideally the ones Copilot shows for them (e.g. CJO).' });
    await store.engineSetInitials(target, ini, who);
  } else if (args.action === 'limit') {
    if (!admin) return json({ ok: false, error: "Only the team's admins can change access." });
    const target = String(args.who || '');
    if (!((await store.engineMembers({ team_id: team })) || []).some((m) => m.who.toLowerCase() === target.toLowerCase())) return json({ ok: false, error: 'They are not in this team.' });
    const key = String(args.account_key || '');
    const t = teamById(ctx, team);
    if (key !== '*' && !(t.accounts || []).some((a) => a.key === key)) return json({ ok: false, error: 'That account is not in this team.' });
    const cur = (await store.engineAccessLimits({ team_id: team, who: target })).find((l) => l.account_key === key) || {};
    const pick = (k) => (args[k] === undefined ? cur[`can_${k}`] !== false : !!args[k]);
    await store.engineSetAccessLimit({ team_id: team, who: target, account_key: key, can_post: key === '*' ? true : pick('post'), can_reply: key === '*' ? true : pick('reply'), can_moderate: key === '*' ? true : pick('moderate'), can_analytics: key === '*' ? pick('analytics') : true, set_by: who, set_at: now });
    await store.engineEvent({ post_id: `access:${team}`, team_id: team, who, action: 'access', detail: { who: target, account_key: key, post: args.post, reply: args.reply, moderate: args.moderate, analytics: args.analytics } }).catch(() => {});
  } else if (args.action && args.action !== 'list') return json({ ok: false, error: 'action is list, limit or initials.' });
  return json({ ok: true, ...(await engineAccessList(store, team, ctx)) });
}

// One Campaign Copilot link with the engine's sign-in (the laptop's morning
// link run uses this since its own sign-in moved into the engine: Copilot
// rotates refresh tokens, so there is one copy). args are make_links.py's
// copilotArgs; the result is the link object it writes into a post's links.
async function engineCopilotLink(store, args, { who }) {
  const ctx = await context(store, who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team to make links.', 'ENGINE_NOT_MEMBER');
  // Maintainers only: what Copilot offers (tools and their inputs, or one kind of reference data).
  if (!args.probe && args.args && args.args.probe) args = { ...args.args };
  if (args.probe) {
    if (!ctx.maintainer) throw err('Only maintainers can look at Copilot itself.', 'ENGINE_FORBIDDEN');
    try {
      if (args.probe === 'tools') return json({ ok: true, tools: await copilot.rpc(store, 'tools/list', {}) });
      const tool = String(args.tool || 'get_reference_data');
      if (!/^(get|list|search|find|lookup)_/.test(tool)) return json({ ok: false, error: 'Only read-only Copilot tools (get_, list_, search_, find_, lookup_).' });
      return json({ ok: true, data: await copilot.call(store, tool, args.input && typeof args.input === 'object' ? args.input : { type: String(args.probe) }) });
    } catch (e) { return json({ ok: false, error: `Copilot: ${e.message}` }); }
  }
  const a = args.args && typeof args.args === 'object' ? args.args : null;
  const need = ['assetType', 'petitionId', 'ctaFamilyCode', 'platformCode', 'seriesFlow', 'listCode', 'topicCode', 'scopeCode', 'campaignTitle'];
  if (!a || need.some((k) => a[k] === undefined || a[k] === '') || a.assetType !== 'petition') return json({ ok: false, error: `args needs ${need.join(', ')} (make_links.py --dry-run gives them as copilotArgs).` });
  if (!/^(FB|IG|TW)([1-9]|[1-9]\d)$/.test(String(a.seriesFlow)) || String(a.campaignTitle).length > 60) return json({ ok: false, error: 'seriesFlow is FB1-99, IG1-99 or TW1-99; campaignTitle at most 60 characters.' });
  try {
    const r = await copilot.call(store, 'generate_social_url', { channel: 'social', trafficType: 'organic', ...a });
    if (!r || !r.shortUrl) return json({ ok: false, error: 'Copilot gave no short link.' });
    return json({ ok: true, reused: !!r.reused, link: { short: r.shortUrl, long: r.fullUrl, campaign: r.campaignName, linkId: r.linkId || null, via: 'copilot', at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') } });
  } catch (e) {
    return json({ ok: false, error: e.code === 'COPILOT_SIGNED_OUT' ? 'The engine is not signed in to Campaign Copilot: Chris runs npm run copilot:adopt (or copilot:login).' : `Copilot: ${e.message}` });
  }
}

// Tracked links with the person's own Copilot sign-in: one link with every
// Copilot option, and global series across countries. lib/bulklinks-tool.js.
async function engineBulkLinks(store, args, { who }) {
  const ctx = await context(store, who);
  const teams = await store.engineTeams().catch(() => []);
  return json(await require('../lib/bulklinks-tool').handle(store, args, { who, ctx, teams }));
}

// The desk's own documents (were the board artifact's collections): the morning
// run reads feedback and video requests and appends results here.
async function engineDeskDocs(store, args, { who }) {
  const ctx = await context(store, who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team first.', 'ENGINE_NOT_MEMBER');
  const D = require('../lib/desk');
  const collection = String(args.collection || '');
  if (!['feedback', 'videoRequests', 'results', 'kits'].includes(collection)) return json({ ok: false, error: 'collection is feedback, videoRequests, results or kits.' });
  if (!args.action || args.action === 'list') {
    const rows = await D.docsList(collection, { since: args.since, limit: args.limit });
    const docs = rows.map((r) => ({ id: r.id, created_at: r.created_at, updated_at: r.updated_at, ...r.data })).filter((d) => !args.status || d.status === args.status);
    return json({ collection, docs });
  }
  if (args.action === 'put') {
    if (!args.data || typeof args.data !== 'object') return json({ ok: false, error: 'data (an object) is required.' });
    const out = await D.docsPut(collection, args.id, args.data, who, { merge: !!args.merge });
    return json({ ok: true, id: out.id });
  }
  return json({ ok: false, error: 'action is list or put.' });
}

// Analytics and Listening read 90 days of posts, so their answers are kept:
// the Mini works out the desk's views every night from the collected data
// (scripts/engine-warm-cache.js) and they last until the next night's run.
// Access is checked on every call before anything is served; fresh: true
// (the desk's Refresh) recalculates now.
const CACHE_MS = 26 * 3600e3;
const wellFormed = (v) => JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'string' ? x.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '') : x)));
async function cached(store, key, args, compute) {
  if (!args.fresh && store.engineCacheGet) {
    const hit = await store.engineCacheGet(key).catch(() => null);
    if (hit && Date.now() - Date.parse(hit.computed_at) < CACHE_MS) return json({ ...hit.value, cached_at: hit.computed_at });
  }
  const out = await compute();
  let value; try { value = JSON.parse(out.text); } catch (e) { return out; }
  // Text cut to a length can end in half an emoji, which Postgres refuses as
  // JSON: keep every string well formed before caching it.
  if (value && value.ok !== false && store.engineCacheSet) await store.engineCacheSet(key, wellFormed(value)).catch(() => {});
  return json({ ...value, cached_at: new Date().toISOString() });
}
// B1 Sign-ups per post (Chris, 12 Nov 2026): petition sign-ups traced to each
// post on the team's own accounts (lib/post-signups.js: each day's signers from
// a platform go to the post of that link live that day), plus which engine post
// each one was, so the desk can badge its own posts.
function teamAccountMatcher(team) {
  const ids = new Set(); const names = new Set();
  const norm = (v) => String(v || '').replace(/^@/, '').trim().toLowerCase();
  for (const a of (team && team.accounts) || []) {
    for (const k of ['page_id', 'ig_id', 'x_id', 'user_id', 'id']) if (a[k]) ids.add(String(a[k]));
    for (const k of ['handle', 'name', 'label']) if (a[k]) names.add(norm(a[k]));
  }
  return (p) => ids.has(String(p.account_id)) || names.has(norm(p.account_label));
}
// Post type for the signature path: link, video, photo, text (Facebook media_type,
// Instagram media_type / reels), X posts are 'post'.
function PS_KIND(t, platform) {
  const v = String(t || '').toLowerCase();
  if (platform === 'x') return 'post';
  if (/reel|video/.test(v)) return 'video';
  if (/link|share/.test(v)) return 'link';
  if (/photo|image|album|carousel/.test(v)) return 'photo';
  return v ? 'other' : null;
}
async function engineSignups(store, args, ctx0, now = Date.now()) {
  const ctx = await context(store, ctx0.who);
  const teamId = String(args.team || '');
  if (!E.canEditTeam(ctx, teamId)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const team = teamById(ctx, teamId);
  const days = [7, 30, 90].includes(Number(args.days)) ? Number(args.days) : 30;
  const key = `signups:v2:${teamId}:${days}`;
  return cached(store, key, args, async () => {
    const since = new Date(now - days * 864e5).toISOString();
    const mine = teamAccountMatcher(team);
    const inWindow = (await store.linkPosts({ since })).filter(mine);
    const traced = inWindow.filter((p) => p.campaign_code && PS.PLATFORM_SOURCE[p.platform]);
    const untraced = new Set(inWindow.filter((p) => !p.campaign_code).map((p) => `${p.platform}|${p.post_id}`)).size;
    // Which engine post carried each code (the links minted at hand-off).
    const eposts = await store.enginePosts({ team_ids: [teamId], statuses: ['posted', 'scheduled'], limit: 500 });
    const byCode = {};
    for (const ep of eposts) for (const [plat, l] of Object.entries((ep.doc && ep.doc.links) || {})) if (l && l.campaign) byCode[String(l.campaign).toLowerCase()] = { id: ep.id, title: ep.title || '', plat };
    if (!traced.length) return json({ ok: true, ready: true, days, posts: [], totals: { signatures: 0, new_members: 0, posts: 0 }, untraced, by_post: {} });
    const codes = [...new Set(traced.map((p) => p.campaign_code))];
    const [allPosts, sigDays] = await Promise.all([store.linkPostsByCodes(codes), store.linkSignatureDays({ codes })]);
    if (sigDays === null) return json({ ok: true, ready: false, days, posts: [], untraced, by_post: {} });
    const { posts } = PS.attribute(allPosts.length ? allPosts : traced, sigDays);
    const keep = new Set(traced.map((p) => `${p.platform}|${p.post_id}`));
    const rows = posts.filter((p) => keep.has(`${p.platform}|${p.post_id}`));
    const want = { xPostIds: rows.filter((r) => r.platform === 'x').map((r) => r.post_id), fbPostIds: rows.filter((r) => r.platform === 'facebook').map((r) => r.post_id), igMediaIds: rows.filter((r) => r.platform === 'instagram').map((r) => r.post_id) };
    const reach = new Map((store.linkPostReach ? await store.linkPostReach(want) : []).map((r) => [String(r.post_id), r]));
    const by_post = {};
    const out = rows.map((r) => {
      const x = reach.get(String(r.post_id));
      const audience = x && x.impressions != null ? Number(x.impressions) : null;
      const ep = byCode[String(r.campaign_code).toLowerCase()] || null;
      if (ep) { const b = by_post[ep.id] = by_post[ep.id] || { signatures: 0, new_members: 0 }; b.signatures += r.signatures || 0; b.new_members += r.new_members || 0; }
      // The path [13 Nov 2026, Chris: signature path C + A]: reached (unique where the
      // platform gives it), clicked (link clicks where known, else all clicks), signed.
      const kind = PS_KIND(x && x.media_type, r.platform);
      const reached = x ? (x.reach != null ? x.reach : x.impressions) : null;
      const allClicks = x && x.url_link_clicks != null ? Number(x.url_link_clicks) : null;
      // Link clicks only when they can explain the sign-ups: on Reels and posts whose link is in
      // the first comment, Meta counts most clicks as "other", so all clicks are the fairer base.
      const clicks = x && x.link_clicks != null && x.link_clicks > 0 && x.link_clicks >= 2 * (r.signatures || 0) ? Number(x.link_clicks) : allClicks;
      return { platform: r.platform, account: r.account_label || r.account_id, posted_at: r.posted_at, url: r.permalink_url || null, petition_id: r.petition_id || null,
        kind, reached, clicks, all_clicks: allClicks, link_clicks: x && x.link_clicks != null ? Number(x.link_clicks) : null, post_id: r.post_id,
        signatures: r.signatures || 0, new_members: r.new_members || 0, first_days: r.first_days || 0, audience, per_1k: audience ? Math.round((r.signatures / audience) * 10000) / 10 : null,
        shared_with: r.shared_with || 0, post: ep ? { id: ep.id, title: ep.title } : null };
    }).sort((a, b) => b.signatures - a.signatures || String(b.posted_at).localeCompare(String(a.posted_at)));
    const tot = (k) => out.reduce((n, r) => n + (r[k] || 0), 0);
    return json({ ok: true, ready: true, days, posts: out.slice(0, 200), totals: { signatures: tot('signatures'), new_members: tot('new_members'), first_days: tot('first_days'), posts: out.length }, untraced, by_post });
  });
}
// What the morning run turns into posts and videos (Chris, 12 Nov): speeches on
// our issues from Westminster and Holyrood (B2, not yet used in a post), the
// team's campaigns bringing in sign-ups, and campaign kits people asked for in
// Tools. News the run reads itself. Read-only.
async function engineSources(store, args, ctx0) {
  const ctx = await context(store, ctx0.who);
  const teamId = String(args.team || '');
  if (!E.canEditTeam(ctx, teamId)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const P = require('../lib/parl');
  const D = require('../lib/desk');
  const days = Math.min(7, Math.max(1, Number(args.days) || 3));
  const recent = await store.enginePosts({ team_ids: [teamId], limit: 500 });
  const used = new Set();
  for (const p of recent) for (const s of [p.doc && p.doc.source, p.doc && p.doc.videoIdea && p.doc.videoIdea.source]) if (s && s.ref) used.add(String(s.ref));
  let parliament = [], parliamentError = null, allSpeeches = [];
  try { const r = await P.speeches(teamId, { days }); allSpeeches = r.items; parliament = r.items.filter((i) => !used.has(i.ref)); if (r.errors.length) parliamentError = r.errors.join('; '); }
  catch (e) { parliamentError = e.message; }
  let campaigns = [];
  try {
    const sig = await signaturesFor(store, teamId, 30, Date.now(), { posts: recent.filter((p) => ['posted', 'scheduled'].includes(p.status)) });
    const by = {};
    for (const p of sig.linked || []) {
      if (!p.action_url) continue;
      const c = by[p.action_url] = by[p.action_url] || { url: p.action_url, title: p.action_title || '', signatures: 0, new_members: 0, posts: 0, last_posted: null };
      c.signatures += p.signatures || 0; c.new_members += p.new_members || 0; c.posts += 1;
      if (!c.last_posted || String(p.posted_at) > c.last_posted) c.last_posted = p.posted_at ? String(p.posted_at) : c.last_posted;
    }
    campaigns = Object.values(by).sort((a, b) => b.signatures - a.signatures).slice(0, 8);
  } catch (e) { campaigns = []; }
  // Key-debate clips (Chris, 1 Dec 2026): speeches the Mini already cut from a
  // debate the Parliamentary Monitor watched live (collector/clip-queue.js
  // suggest), for the run to offer as footage. Cutting is the Mini's, on request.
  let keyClips = [];
  try {
    const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10);
    keyClips = (await D.docsList('videoRequests', { team: teamId, limit: 500 })).map((r) => r.data || {})
      .filter((c) => c.kind === 'suggestion' && c.team === teamId && c.status === 'suggested' && c.start && c.end && String(c.dated || '') >= since)
      .map((c) => ({ url: c.url, from: c.start, to: c.end, who: c.who || null, party: c.party || null, title: c.title || null, quote: c.quote || null, dated: c.dated || null, place: c.place || null }))
      .slice(0, 20);
  } catch (e) { keyClips = []; }
  let kits = [];
  try { kits = (await D.docsList('kits', { team: teamId })).map((r) => ({ id: r.id, ...r.data })).filter((k) => k.team === teamId && k.status === 'requested'); }
  catch (e) { kits = []; }
  // A1 (Chris, 22 Nov 2026): the morning run reads Listening through this call,
  // so no runbook change is needed: Today's signals, petitions climbing and the
  // other side's own news (all cached views; never fails the sources).
  const lv = async (a) => { try { return JSON.parse((await engineListening(store, a, ctx0)).text); } catch (e) { return {}; } };
  const [today, ctxv, pets, oppNews] = await Promise.all([lv({ tab: 'today', team: teamId }), lv({ tab: 'context', team: teamId }), lv({ tab: 'petitions' }), lv({ tab: 'opp_news' })]);
  const petOf = (keys) => { for (const k of keys || []) { const l = (ctxv.petitions || {})[k]; if (l && l.length) return l[0]; } return null; };
  const lastOf = (keys) => { for (const k of keys || []) { const l = (ctxv.last || {})[k]; if (l) return l; } return null; };
  const listening = {
    signals: (today.signals || []).slice(0, 8).map((s) => ({ id: s.id, kind: s.kind, side: s.side || null, title: s.title, why: s.why || null, url: s.url || (s.post && s.post.url) || null, topics: s.topic_names || [], petition: petOf(s.topics), last: lastOf(s.topics), agree: s.agree || null })),
    petitions_climbing: (pets.items || []).filter((x) => x.gain).slice(0, 5).map((x) => ({ title: x.title, url: x.url, signatures: x.signatures, gain: x.gain, days: x.days, areas: (x.areas || []).map((a) => a.name) })),
    opponents_news: (oppNews.items || []).slice(0, 8).map((x) => ({ org: x.org, title: x.title, at: x.at })),
    // E5 (Chris, 22 Nov 2026): Westminster petitions on our issues nearing 100,000, for the UK team, once each.
    petitions_near_100k: teamId === 'uk' ? P.nearHundredK(pets.items).filter((x) => !used.has(`petition:${x.id}`)).slice(0, 3)
      .map((x) => ({ id: x.id, ref: `petition:${x.id}`, title: x.title, url: x.url, signatures: x.signatures, per_day: x.per_day, closes: x.closes, areas: (x.areas || []).map((a) => a.name) })) : [],
  };
  // D2-D5 (Chris, 23 Nov 2026): more kinds of post from what the desk
  // already reads. Each list leaves out what a post already used (its ref)
  // and never fails the sources.
  const safe = async (f, d) => { try { return await f(); } catch (e) { return d; } };
  const [tn, bl, say, quiet] = await Promise.all([
    safe(() => P.thenAndNow(teamId, allSpeeches), { items: [], errors: [] }),
    safe(() => P.billsLive(teamId), { items: [], errors: [] }),
    safe(() => P.haveYourSay(), []),
    safe(() => require('../lib/quiet').quietFor(store, teamById(ctx, teamId) || { id: teamId, accounts: [] }), []),
  ]);
  const fresh = (x) => !used.has(x.ref);
  const more = {
    then_and_now: tn.items.filter(fresh).slice(0, 6).map((x) => ({ ref: x.ref, now: { ref: x.now.ref, who: x.now.who, party: x.now.party, place: x.now.place, dated: x.now.dated, title: x.now.title, quote: x.now.quote, areas: x.now.areas.map((a) => a.name) }, then: x.then.map((t) => ({ ref: t.ref, dated: t.dated, title: t.title, quote: t.quote })) })),
    bills: bl.items.filter(fresh).slice(0, 12),
    have_your_say: say.filter(fresh).slice(0, 6).map((c) => ({ ...c, areas: c.areas.map((a) => a.name) })),
    quiet_petitions: quiet.filter(fresh),
  };
  // Every country (Chris, 1 Dec 2026): the run calls this for uk every
  // morning, so the other teams to draft for come back here (lib/countries.js).
  // A country team's own call gets its own brief.
  const CO = require('../lib/countries');
  const since14 = new Date(Date.now() - 14 * 864e5).toISOString();
  const pagePosts = async (t) => {
    const ids = (t.accounts || []).filter((a) => a.platform === 'facebook' && a.page_id).map((a) => a.page_id);
    const rows = [];
    for (const id of ids) rows.push(...await safe(() => store.searchPosts({ page_id: id, since: since14, limit: 6 }), []));
    return rows.sort((a, b) => (b.views_unique || 0) - (a.views_unique || 0));
  };
  // Engine drafts a cadence team already got this week (its own Monday on),
  // so a lighter rhythm (15 Dec 2026) never goes past per_week.
  const madeThisWeek = async (t) => {
    if (!CO.cadenceFor(t.id)) return 0;
    const from = CO.weekStart(t.tz);
    const rows = await safe(() => store.enginePosts({ team_ids: [t.id], limit: 200 }), []);
    return rows.filter((r) => !(r.doc && r.doc.own) && String(r.created_at || '') >= from).length;
  };
  let countries = null, resting = null, country = null;
  if (teamId === 'uk') {
    // One short line per team (15 Dec 2026: 23 full briefs came to ~122,000
    // characters); each team's full brief comes from its own call.
    const lines = await Promise.all(CO.draftingTeams(ctx.teams).map(async (t) => CO.lineFor(t, { made: await madeThisWeek(t) })));
    countries = lines.filter((l) => !l.cadence || l.drafts_today > 0);
    resting = lines.filter((l) => l.cadence && !l.drafts_today).map((l) => ({ team: l.team, cadence: l.cadence }));
  } else if (CO.CFG.teams[teamId] && teamById(ctx, teamId)) {
    const t = teamById(ctx, teamId);
    // Existing campaigns (15 Dec 2026): recently emailed petitions (Looker
    // email arrivals, nightly on the Mini) and the team's recent social codes.
    const [emailCache, social] = await Promise.all([
      safe(() => store.engineCacheGet('email:campaigns'), null),
      safe(() => store.linkSignatures({ from: new Date(Date.now() - 30 * 864e5).toISOString() }), []),
    ]);
    const email = (emailCache && emailCache.value && emailCache.value.items) || [];
    const lists = new Set(CO.CFG.teams[teamId].lists || []);
    const ids = [...new Set(email.filter((e) => lists.has(e.list)).map((e) => String(e.petition_id))
      .concat((social || []).filter((r) => lists.has(String(r.campaign_code || '').split('-')[0]) && r.petition_id).map((r) => String(r.petition_id))))].slice(0, 200);
    const status = Object.fromEntries((ids.length && store.petitionStatus ? await safe(() => store.petitionStatus({ ids }), []) : []).map((x) => [String(x.petition_id), x]));
    const campaigns = CO.campaignsFor(teamId, { email, social: social || [], status });
    country = CO.briefFor(t, { posts: await pagePosts(t), made: await madeThisWeek(t), campaigns });
    // Its own Page's best hours (lib/besttimes.js), never failing the brief.
    const BT = require('../lib/besttimes');
    const fbId = ((t.accounts || []).find((a) => a.platform === 'facebook' && a.page_id) || {}).page_id;
    if (fbId) {
      const tz = t.tz || 'Europe/London';
      const [fbRows, igRows] = await Promise.all([
        safe(() => store.searchPosts({ page_id: fbId, since: new Date(Date.now() - 90 * 864e5).toISOString(), limit: 200 }), []),
        safe(() => store.igAudience({ page_id: fbId }), []),
      ]);
      const fb = BT.facebook(fbRows, tz), ig = BT.instagram(igRows, tz);
      if (fb || ig) country.best_times = { tz, facebook: fb, instagram: ig };
    }
  }
  return json({
    ok: true, team: teamId, since_days: days,
    ...(countries ? { countries_rule: CO.RULE, countries, country_groups: CO.groupsOf(countries), countries_resting: resting } : {}), ...(country ? { country } : {}),
    parliament: parliament.slice(0, 40), parliament_error: parliamentError, key_clips: keyClips, campaigns, kits, listening, ...more,
    milestones: await (async () => { const M = require('../lib/milestones'); const mine = M.teamPetitions(recent); const ids = Object.keys(mine); if (!ids.length || !store.petitionStatus) return []; return M.due(await safe(() => store.petitionStatus({ ids }), []), mine, { used }); })(),
    feasts_due: (() => { const F = require('../lib/feasts'); const tz = (teamById(ctx, teamId) || {}).tz || 'Europe/London'; return F.due({ tz, used: new Set([...used, ...F.covered(recent, { tz })]) }); })(),
    bare_drafts: CARDS.bare(await store.enginePosts({ team_ids: [teamId], statuses: ['review'], limit: 200 }).catch(() => [])),
    designs_due: VARIETY.due(await store.enginePosts({ team_ids: [teamId], limit: 200 }).catch(() => [])),
    video_limit: { base: VI.DAY_BASE, max: VI.DAY_MAX },
    rules: [
      ...(countries && countries.length ? ['Every country: see countries_rule at the top (draft for every team in countries after UK and Scotland, each from its own engine_sources call).'] : []),
      'The Bin is not feedback (Chris, 22 Dec 2026): binned and auto-cleared drafts carry no reasons. Do not read the Bin, rejected or archived posts, or their reasons to decide what to draft, and do not avoid a topic, angle or format because a draft of it was binned. Use them only to avoid repeating a post already drafted.',
      require('../lib/feasts').RULE,
      require('../lib/milestones').RULE,
      require('../lib/besttimes').RULE,
      'In English (Chris, 22 Dec 2026): every draft whose words are not in English also carries doc.english = { from: "<language>", facebook, instagram, x }: a faithful plain English translation of each platform\'s text (an X thread as an array), for the desk to read beside the preview. It is never posted; the post keeps its own language.',
      ...CARDS.RULES,
      'Check facts yourself (every run, every draft, Chris 1 Dec): before saving, open the source of each claim and confirm it there; only a claim you could not confirm goes in facts with status "check". Go to the ORIGINAL: when a page quotes or reports another outlet ("told the Disability News Service", "according to the BBC"), follow its link and check the words in that article; a number goes back to the primary release (Hansard, Commons Votes API, ONS, the FOI reply, the judgment). Quotes must match word for word, the speaker and role must match, and reported speech stays reported speech. Confirmed: status "verified", url = the page you checked it on (the original, not the page that quoted it), source = "Checked <date> against <outlet>, <date of piece>: \'<the exact words found>\'". Wrong: fix the words in every platform, the card and cardOptions, then verify the corrected claim. Use free, public pages only; a paywall, login, block or captcha means you stop for that claim (never work around one) and leave it "check" with source saying why ("DNS article paywalled", "no original found; only Right To Life UK quoting it"). Say in the run summary how many facts you checked yourself and how many are left for a person.',
      `Video ideas: up to ${VI.DAY_BASE} a day, and up to ${VI.DAY_MAX} when there is good enough content from at least two kinds of source (parliament, campaign, news, own). Give every video idea its videoIdea.source; engine_create refuses beyond the limit.`,
      'Existing footage is welcome: put it in videoIdea.footage [{ url, from, to, who, title }] and use route clip. Parliament footage stays fair and in context: no cuts that change meaning, no mocking.',
      'Key debate clips (key_clips, Chris 1 Dec): speeches the Mini already cut from a key debate. Prefer them for Parliament video: put the clip in videoIdea.footage exactly as given ({ url, from, to, who, title }) with route clip and rights_ok true, on the post about that speech. Never cut, render or download video yourself: the desk\'s Cut it sends the request to the Mini, which cuts it for free and attaches it to the post.',
      'A speech from parliament becomes a post with doc.source (kind parliament, ref, who, party, title, quote, dated, place) and, when it would work as one, a video idea (standalone: false, same source). Whether the post backs or challenges the speaker follows from what they said and our position on the issue; never attack the person.',
      'Listening (every run): each listening.signals item is a candidate draft. Opponent posts, ad bursts and converging opponent pushes get a counter with facts (title "Counter: <who>: <one line>"), never quoting or linking the opponent; ally posts get a rework in our own words (title "Rework: <who>: <one line>"); a gap gets a post on that topic (title "Gap: <topic>"). Use the signal\'s petition as the ask when it fits; skip a signal when last shows a post on that topic in the last 2 days unless the story is new; a desk request already filed for it wins. A climbing petition on our side can be a share; opponents_news is context only, never linked. Say in the summary how many signals there were and which became drafts.',
      'Petitions near 100,000 (listening.petitions_near_100k): draft one post for each. If the petition is on our side, a push to get it over the line (at 100,000 signatures Parliament considers it for a debate) with its link, title "Petition push: <title>". If it is against us, a post making our case on the issue, never linking or naming the petition as a target, title "Answer: <title>". Give the post doc.source = { kind: "parliament", ref (the item\'s ref), title, url }, so it is never drafted twice.',
      'Quote cards for news (D1): a news draft built on a named person\'s words (a peer, a doctor, a regulator, a church leader) gets a quote card: layout "side" with a photo of them, or "type" in italic without one (headline = their exact words in quote marks, cut only at the end; name and role), plus one other layout in cardOptions. The words are copied from the source and checked against the original before saving (see Check facts yourself). Ask for the photo with photoNeed { who }; never a stand-in face.',
      'Then and now (D2, then_and_now): each item pairs a speech this week with the same member\'s earlier words on the same issue from the official record. Draft one only when the two clearly differ (a changed position, or a promise against what they now back); if they say the same thing, skip it. Layout "duo" (first and second, each starting with its REAL date, then the exact words), each linked in facts. Fair and in context: no cuts that change meaning, never mock the person. doc.source = { kind: "parliament", ref (the item\'s ref), who, party, place, dated (now), quote (now), title: "Then and now" }. At most one a day.',
      'Bill explainers (D3, bills): for a Bill the team campaigns on (a live petition about it, or a post naming it in the last 60 days; a draft Bill under scrutiny counts too, with ref "explainer:draft-<short-name>:<stage>"), make one explainer carousel: card template "carousel" with 5 "cgo" slides in different layouts (what the Bill says, what it would mean, who is warning, where it is in Parliament now with the stage, what you can do with the petition ask), altTexts one per slide, type "Explainer". doc.source = { kind: "parliament", ref (the item\'s ref), title (the Bill), url }. The ref carries the stage, so a Bill that moves on gets a fresh one. At most one a day; Bills nobody campaigns on are skipped.',
      'Have your say (D4, have_your_say): for an open government consultation or committee call for evidence on our issues, when say is "opened" (first week) or "closing" (last week), draft a post saying what it is about, who is asking, the closing date and how to respond (the url). Neutral on facts, clear on our view; never tell people what to write word for word. A live petition on the same issue can be the first comment. doc.source = { kind: "parliament", ref (the item\'s ref), title, url, dated (closes) }. title "Have your say: <title>".',
      'Quiet petitions (D5, quiet_petitions): each is a live petition of ours still gaining signatures with no post for 14 days or more. Draft one post for each with that petition as the ask (doc.action with petitionId, title, url, signatures), a fresh angle, not a repeat of the last post. doc.source = { kind: "campaign", ref (the item\'s ref), title, url, petition (its id) }.',
      'Campaign kits: draft every post and video in the kit with doc.kit = { id, name, step } (kit posts do not count toward the daily video limit), then mark the kit drafted with engine_desk_docs put (collection kits, merge, data { status: "drafted", drafted_at }).',
    ],
  });
}
async function engineAnalytics(store, args, ctx0) {
  const ctx = await context(store, ctx0.who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team to see Analytics.', 'ENGINE_NOT_MEMBER');
  if (!ctx.maintainer) {
    const off = (store.engineAccessLimits ? await store.engineAccessLimits({ who: ctx0.who }) : []).filter((l) => l.account_key === '*' && l.can_analytics === false).map((l) => l.team_id);
    if (Object.keys(ctx.myTeams).every((t) => off.includes(t))) throw err('A team admin has turned Analytics off for you.', 'ENGINE_NOT_ALLOWED');
  }
  const scope = ['citizengo', 'hazteoir', 'team', 'countries', 'leaderboard'].includes(args.scope) ? args.scope : 'citizengo';
  const days = [7, 30, 90].includes(Number(args.days)) ? Number(args.days) : 30;
  const team = scope === 'team' ? String(args.team || '') : '';
  if (team && !E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  if (scope === 'leaderboard') return cached(store, `analytics:v2:leaderboard:${days}`, args, () => leaderboardCompute(store, ctx, days));
  if (scope === 'countries') return cached(store, `analytics:v2:countries:${days}`, args, () => countriesCompute(store, ctx, days));
  // A date range of the person's own choosing (and, optionally, the window to
  // compare it with): only the round-two report, posts and conversations.
  if (args.from || args.to) {
    const r = rangeArgs(args);
    if (!r.ok) return json({ ok: false, error: r.error });
    return cached(store, `analytics:v3:range:${scope}:${team}:${r.from}:${r.to}:${r.cfrom || ''}`, args, () => rangeCompute(store, { ...args, ...r }, ctx0));
  }
  return cached(store, `analytics:v3:${scope}:${days}:${team}`, args, () => analyticsCompute(store, args, ctx0));
}
// from / to (YYYY-MM-DD, inclusive, up to 92 days, not in the future) and
// compare_from (the comparison window's first day; same length). Without
// compare_from the comparison is the same number of days just before.
function rangeArgs(args, now = Date.now()) {
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) && !isNaN(Date.parse(`${d}T00:00:00Z`));
  const today = new Date(now).toISOString().slice(0, 10);
  const to = ok(args.to) ? String(args.to) : today;
  if (!ok(args.from)) return { ok: false, error: 'Pick a start date.' };
  const from = String(args.from);
  if (from > to) return { ok: false, error: 'The start date is after the end date.' };
  if (to > today) return { ok: false, error: 'The end date is in the future.' };
  const n = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5) + 1;
  if (n > 92) return { ok: false, error: 'Pick at most 92 days.' };
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);
  let cfrom = null, cto = null;
  if (args.compare === 'none') return { ok: true, from, to, days: n, cfrom, cto };
  if (ok(args.compare_from)) { cfrom = String(args.compare_from); cto = ymd(Date.parse(`${cfrom}T00:00:00Z`) + (n - 1) * 864e5); if (cto >= from && cfrom <= to) return { ok: false, error: 'The comparison overlaps the dates you picked.' }; }
  else { cto = ymd(Date.parse(`${from}T00:00:00Z`) - 864e5); cfrom = ymd(Date.parse(`${from}T00:00:00Z`) - n * 864e5); }
  return { ok: true, from, to, days: n, cfrom, cto };
}
async function engineListening(store, args, ctx0) {
  const ctx = await context(store, ctx0.who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team to see Listening.', 'ENGINE_NOT_MEMBER');
  const team = args.team ? String(args.team) : '';
  if (team && !E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  // Every country's watches (Chris, 2 Dec 2026): a team sees its own country's
  // allies and opponents unless a country is asked for.
  if (['allies', 'opponents', 'opponents_mix'].includes(args.tab) && !args.country && team && teamCountry(team)) args = { ...args, country: teamCountry(team) };
  // Topics read the team's own language (México: Spanish); the UK keeps its cache key.
  const lang = E.teamLang(team), edition = E.newsEdition(team);
  if (args.tab === 'overview') return cached(store, `listening:overview:v2${lang === 'en' ? '' : `:${lang}`}`, args, () => topicsOverview(store, Date.now(), lang));
  if (args.tab === 'beyond') {
    return cached(store, `listening:beyond:v2${edition === 'uk' ? '' : `:${edition}`}`, args, async () => {
      const now = Date.now(), since = new Date(now - 14 * 864e5).toISOString();
      const [media, news, posts, accounts] = await Promise.all([store.listenHashtagMedia ? store.listenHashtagMedia({ since }).catch(() => []) : [], store.listenNews ? store.listenNews({ since: new Date(now - 3 * 864e5).toISOString(), edition }).catch(() => []) : [], listeningCorpus(store, now), store.peerAccounts ? store.peerAccounts().catch(() => []) : []]);
      const tags = require('../config/listen-hashtags.json').map((t) => ({ tag: String(t.tag).toLowerCase(), topic: t.topic }));
      // A hashtag post counts only when it's in the team's language and its own words fit
      // the hashtag's topic: hashtags travel (cars on #rse, pets on #euthanasia).
      const T = require('../lib/listen-topics');
      const tagTopic = Object.fromEntries(tags.map((t) => [t.tag, t.topic]));
      const fit = (media || []).filter((m) => tagTopic[m.hashtag] && langOf(m.caption) === lang && T.topicsOf(m.caption).includes(tagTopic[m.hashtag]));
      return json({ tab: 'beyond', edition, ...require('../lib/listen-topics').beyond({ tags, media: fit, news, posts, known: (accounts || []).map((a) => a.username) }, { now }), hashtag_rows: fit.length, news_rows: news.length });
    });
  }
  // Supporter posts [13 Nov 2026, Chris: "Do 6, no permission builder, we can just
  // rework or repost; part of Listening"]: public posts that tag the team's Pages
  // and Instagram accounts (meta_social_tags, read by the nightly collector),
  // last 30 days, most liked first. Read-only; Rework and Repost file requests.
  if (args.tab === 'supporters') {
    if (!team) throw err('Pick a team.', 'ENGINE_REFUSED');
    const t = teamById(ctx, team);
    const pages = [...new Set(((t && t.accounts) || []).map((a) => a.page_id).filter(Boolean).map(String))];
    return cached(store, `listening:supporters:v1:${team}`, args, async () => {
      const since = new Date(Date.now() - 30 * 864e5).toISOString();
      const rows = pages.length && store.socialTags ? (await Promise.all(pages.map((page_id) => store.socialTags({ since, page_id, limit: 200 }).catch(() => [])))).flat() : [];
      const seen = new Set();
      const label = (r) => { const a = ((t && t.accounts) || []).find((x) => String(x.page_id) === String(r.page_id) && x.platform === r.platform); return (a && (a.label || a.name || (a.handle ? '@' + a.handle : ''))) || r.account_name || ''; };
      const posts = rows.filter((r) => { const k = `${r.platform}|${r.item_id}`; if (seen.has(k)) return false; seen.add(k); return true; })
        .map((r) => ({ id: `${r.platform}:${r.item_id}`, platform: r.platform, who: r.author || 'Someone', text: String(r.text || '').slice(0, 1200), url: r.permalink || null,
          media_type: r.media_type || null, created_time: r.created_at, likes: r.likes == null ? null : Number(r.likes), comments: r.comments == null ? null : Number(r.comments), tagged: label(r) }))
        .sort((a, b) => ((b.likes || 0) + 2 * (b.comments || 0)) - ((a.likes || 0) + 2 * (a.comments || 0)) || String(b.created_time).localeCompare(String(a.created_time)));
      return json({ tab: 'supporters', team, days: 30, posts: posts.slice(0, 120) });
    });
  }
  if (args.tab === 'opponents_mix') {
    const days = [7, 14].includes(Number(args.days)) ? Number(args.days) : 7;
    return cached(store, `listening:opponents_mix:v3:${days}:${args.country || ''}`, args, async () => {
      const now = Date.now(), since = new Date(now - days * 864e5).toISOString();
      const [posts0, ads0, accounts0] = await Promise.all([listeningCorpus(store, now), store.opponentAds ? store.opponentAds({ since }).catch(() => []) : [], store.peerAccounts ? store.peerAccounts().catch(() => []) : []]);
      const inC = require('../lib/watchlists').countryFilter(args.country);
      const posts = inC ? posts0.filter((p) => p.src !== 'opponents' || inC(p.who, p.country)) : posts0;
      const ads = inC ? (ads0 || []).filter((a) => inC(a.label || a.page_name)) : (ads0 || []);
      const accounts = (accounts0 || []).filter((a) => a.stance === 'opponent' && (!inC || inC(a.label, a.country)));
      return json({ tab: 'opponents_mix', country: args.country || null, ...require('../lib/listen-topics').opponentMix(posts, ads, accounts, { now, days, storyKeys }) });
    });
  }
  // C1 Today, A5 ad bursts, B3 petitions and B4 "last time we spoke" (Chris, 22 Nov 2026).
  if (args.tab === 'today') {
    if (!team) throw err('Pick a team.', 'ENGINE_REFUSED');
    return cached(store, `listening:today:v2:${team}`, args, () => listeningToday(store, ctx0, team, lang));
  }
  // E4 thresholds (Chris, 22 Nov 2026): one set for Listening, changed by a maintainer.
  if (args.tab === 'settings') {
    if (args.set) {
      if (!ctx.maintainer) throw err('Only Chris can change the Listening thresholds.', 'ENGINE_REFUSED');
      const v = cleanListenSettings(args.set);
      await store.engineCacheSet(LISTEN_SETTINGS_KEY, { ...v, by: ctx0.who, at: new Date().toISOString() });
      return json({ tab: 'settings', ok: true, settings: v, can_edit: true });
    }
    return json({ tab: 'settings', settings: await listenSettings(store), defaults: LISTEN_DEFAULTS, can_edit: !!ctx.maintainer });
  }
  if (args.tab === 'settings_preview') return listenPreview(store, cleanListenSettings(args.set || {}));
  // C2 timeline, E1-E3 learning, F4 account check (Chris, 22 Nov 2026).
  if (args.tab === 'timeline') {
    const T = require('../lib/listen-topics');
    const topic = String(args.topic || '');
    if (!T.TOPICS.some((t) => t.key === topic)) throw err('Pick a topic.', 'ENGINE_REFUSED');
    if (!team) throw err('Pick a team.', 'ENGINE_REFUSED');
    return cached(store, `listening:timeline:v1:${team}:${topic}`, args, () => listeningTimeline(store, ctx, ctx0, team, topic));
  }
  if (args.tab === 'learn') {
    if (!team) throw err('Pick a team.', 'ENGINE_REFUSED');
    return cached(store, `listening:learn:v1:${team}`, args, () => listeningLearn(store, ctx, ctx0, team));
  }
  if (args.tab === 'handles') return cached(store, 'listening:handles:v1', args, () => listeningHandles(store));
  // D2 petitions climbing and D3 opponents' own news (Chris, 22 Nov 2026), read
  // from the Parliamentary Monitor (lib/parl.js); once a day, never fails Listening.
  if (args.tab === 'petitions' || args.tab === 'opp_news') {
    const P = require('../lib/parl');
    return cached(store, `listening:${args.tab}:v1:${new Date().toISOString().slice(0, 10)}`, args, async () => {
      try {
        const items = args.tab === 'petitions' ? await P.petitionsClimbing() : await P.opponentNews({ days: 14 });
        return json({ tab: args.tab, items: items.slice(0, 40) });
      } catch (e) { return json({ tab: args.tab, items: [], ok: false, error: e.code === 'PARL_NOT_CONFIGURED' ? 'The Parliamentary Monitor link is not set up yet.' : "The Parliamentary Monitor didn't answer." }); }
    });
  }
  if (args.tab === 'context') {
    if (!team) throw err('Pick a team.', 'ENGINE_REFUSED');
    return cached(store, `listening:context:v1:${team}`, args, () => listeningContext(store, ctx, team));
  }
  if (args.tab === 'watches') {
    const ws = (Array.isArray(args.watches) ? args.watches : []).slice(0, 30).map((w) => ({ id: String(w.id || '').slice(0, 60), words: (w.words || []).map(String).slice(0, 20), not: (w.not || []).map(String).slice(0, 20), sources: (w.sources || []).map(String).slice(0, 3) }));
    const sig = require('crypto').createHash('sha1').update(JSON.stringify(ws)).digest('hex').slice(0, 16);
    return cached(store, `listening:watches:${sig}`, args, () => watchesCompute(store, ws));
  }
  const tab = ['citizengo', 'allies', 'opponents'].includes(args.tab) ? args.tab : 'citizengo';
  // Only the citizengo tab depends on the team (it leaves the team's own Pages out).
  const LSET = await listenSettings(store);
  const key = `listening:p5:${tab}:${tab === 'citizengo' ? team : ''}:${args.country || ''}:${Number(args.days) || ''}:${Number(args.min_multiple) || ''}${tab === 'citizengo' ? '' : `:c${LSET.conv_accounts}-${LSET.conv_hours}`}`;
  return cached(store, key, args, () => listeningCompute(store, args, ctx0));
}

// The Desk AI helper (a claude.ai page) answers the web desk's AI requests with
// its viewer's own Claude: get the prompt, then complete with the answer (or
// fail). Only the person who filed the request can read or answer it.
async function engineAiJob(store, args, { who }) {
  if (!E.signedIn(who)) throw err('Sign in to use the Content Engine.', 'ENGINE_SIGN_IN');
  const D = require('../lib/desk');
  const action = args.action || 'get';
  let id = String(args.id || '');
  // next: the newest unanswered request (the page may be opened without an id).
  if (action === 'next') {
    const next = await D.aiJobNext(who);
    if (!next) return json({ ok: false, error: 'No request is waiting for you. Press the AI button on the desk again.' });
    id = next.id;
  }
  if (!/^[0-9a-f]{24}$/.test(id)) return json({ ok: false, error: 'That request id is not valid.' });
  const job = await D.aiJobGet(id, who);
  if (!job) return json({ ok: false, error: 'No such request for you (it may belong to someone else).' });
  if (action === 'get' || action === 'next') {
    const again = ['queued', 'failed'].includes(job.status);
    if (again) await D.aiJobUpdate(id, who, { status: 'running', error: null });
    return json({ ok: true, id, status: again ? 'running' : job.status, prompt: job.prompt, created_at: job.created_at });
  }
  if (!['running', 'queued', 'failed'].includes(job.status)) return json({ ok: false, error: `This request is already ${job.status}.` });
  if (action === 'complete') {
    const text = String(args.text || '');
    if (!text.trim()) return json({ ok: false, error: 'text is required.' });
    await D.aiJobUpdate(id, who, { status: 'done', text: text.slice(0, 60000), done_at: new Date().toISOString() });
    return json({ ok: true });
  }
  if (action === 'fail') {
    await D.aiJobUpdate(id, who, { status: 'failed', error: String(args.error || 'Claude could not answer').slice(0, 500), done_at: new Date().toISOString() });
    return json({ ok: true });
  }
  return json({ ok: false, error: 'action is get, next, complete or fail.' });
}

// Comment-to-DM automations: the team sees them; team admins change them.
async function engineAutomationsList(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const autos = await store.engineAutomations({ team_ids: [team] });
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const sent = {};
  const blank = () => ({ queued: 0, sent: 0, failed: 0, steps: { dm: 0, reply: 0, react: 0, failed: 0 } });
  for (const a of await store.engineInboxActions({ team_ids: [team], limit: 1000 })) {
    const id = a.detail && a.detail.automation_id;
    if (!id || a.created_at < since || a.status === 'cancelled') continue;
    const s = sent[id] = sent[id] || blank();
    if (a.action === 'private_reply') s[a.status === 'done' ? 'sent' : a.status === 'failed' ? 'failed' : 'queued']++;
    const step = a.action === 'private_reply' ? 'dm' : a.action === 'reply' ? 'reply' : a.action === 'like' ? 'react' : null;
    if (step && a.status === 'done') s.steps[step]++;
    if (step && a.status === 'failed') s.steps.failed++;
  }
  const pauses = await store.enginePauses();
  const held = E.pausedKeys(pauses);
  const accounts = (teamById(ctx, team).accounts || []).map((a) => a.key);
  const paused = !!held['*'] || (accounts.length > 0 && accounts.every((k) => held[k]));
  return json({ team, automations: autos.map((a) => ({ ...a, applies_to: I.automationScope(a), last_7_days: sent[a.id] || blank() })), can_edit: ctx.maintainer || ctx.myTeams[team] === 'admin', daily_max: I.AUTOMATION_DAILY_MAX, post_types: I.POST_TYPES, paused });
}
async function engineAutomation(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  if (!(ctx.maintainer || ctx.myTeams[team] === 'admin')) return json({ ok: false, error: "Only the team's admins can change automations." });
  const now = new Date().toISOString();
  if (args.action === 'add') {
    const c = I.checkAutomation(args);
    if (!c.ok) return json(c);
    const rights = (await store.engineRights({ who })).map((r) => r.account_key);
    const fbs = (teamById(ctx, team).accounts || []).filter((a) => a.platform === 'facebook').map((a) => a.key);
    if (!fbs.some((k) => rights.includes(k))) return json({ ok: false, error: "Automations send as you, so you need a publishing right on at least one of the team's Facebook Pages." });
    if ((await store.engineAutomations({ team_ids: [team] })).length >= 20) return json({ ok: false, error: 'At most 20 automations per team.' });
    await store.engineInsertAutomation({ team_id: team, ...c.value, thread_id: args.thread_id ? String(args.thread_id) : null, created_by: who });
  } else if (args.action === 'update') {
    const cur = (await store.engineAutomations({ team_ids: [team] })).find((a) => a.id === Number(args.id));
    if (!cur) return json({ ok: false, error: 'No such automation.' });
    const keys = ['name', 'keywords', 'dm_text', 'reply_text', 'reply_texts', 'scope', 'post_type', 'thread_id', 'platforms', 'skip_repeat', 'tag', 'hand_to'];
    const merged = Object.fromEntries(keys.map((k) => [k, args[k] !== undefined ? args[k] : cur[k]]));
    const c = I.checkAutomation(merged);
    if (!c.ok) return json(c);
    if (!await store.engineUpdateAutomation(cur.id, team, { ...c.value, thread_id: merged.thread_id ? String(merged.thread_id) : null, updated_at: now, updated_by: who })) return json({ ok: false, error: 'No such automation.' });
  } else if (['pause', 'resume'].includes(args.action)) {
    if (!await store.engineUpdateAutomation(args.id, team, { active: args.action === 'resume', updated_at: now, updated_by: who })) return json({ ok: false, error: 'No such automation.' });
  } else if (args.action === 'remove') {
    if (!await store.engineUpdateAutomation(args.id, team, null)) return json({ ok: false, error: 'No such automation.' });
  } else return json({ ok: false, error: 'action is add, update, pause, resume or remove.' });
  return engineAutomationsList(store, { team }, { who });
}

async function engineInboxHistory(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  return json({ team, actions: await store.engineInboxActions({ team_ids: [team], limit: Math.min(500, Number(args.limit) || 200) }) });
}

// Listening › Parliament [Phase 3, chosen 2 Nov]: UK parliaments' triaged
// items on our issues, read-only from the Parliamentary Monitor (lib/parl.js).
// Ten-minute memory per team and window.
const PARL_MEMO = new Map();
async function engineParliament(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const P = require('../lib/parl');
  if (!P.TEAM_PARLIAMENTS[team]) return json({ team, covered: [], items: [], upcoming: [], note: 'The Parliamentary Monitor feed covers the UK team for now.' });
  const days = Math.min(60, Math.max(1, Number(args.days) || 21));
  const key = `${team}:${days}`; const hit = PARL_MEMO.get(key);
  if (hit && !args.fresh && Date.now() - hit.at < 10 * 60e3) return json({ ...hit.data, cached_at: new Date(hit.at).toISOString() });
  try {
    const data = await P.feed(team, { days });
    PARL_MEMO.set(key, { at: Date.now(), data });
    return json(data);
  } catch (e) {
    if (e.code === 'PARL_NOT_CONFIGURED') return json({ team, configured: false, covered: [], items: [], upcoming: [], note: e.message });
    throw err(e.message, 'ENGINE_UNAVAILABLE');
  }
}

// Tools › Link in bio [Phase 3, chosen 2 Nov; parity features 2 Nov]: the
// team's public page (/links/<slug>) and its buttons. Only the team's own
// members see or change it. action get (default): settings, every button in
// page order with its section, whether it shows (and why not), its clicks
// and signatures from the bio in the last 30 days, the petition's Bluebook
// total and Asana hints; plus page views by source, click rate and a daily
// series. action save: slug, title, intro, auto, settings and the saved
// buttons in order.
async function engineBio(store, args, { who }) {
  const B = require('../lib/bio');
  const ctx = await context(store, who);
  const team = teamById(ctx, String(args.team || ''));
  if (!team || !E.canEditTeam(ctx, team.id)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  let bio = await store.engineBio({ team_id: team.id });
  // A link pasted in the desk [1 Dec 2026, Chris]: its page's title,
  // picture, site and a guess at what it is, before it's added.
  if (args.action === 'peek') {
    const url = String(args.url || '').trim();
    if (!/^https:\/\/[^\s"'<>]+\.[^\s"'<>]+$/i.test(url)) throw err('Paste a link starting with https://', 'ENGINE_REFUSED');
    if (B.cleanPetitionUrl(url)) return json({ url, kind: 'petition', title: B.titleFromUrl(url), site: 'citizengo.org' });
    const FL = require('../lib/fromlink'), R = require('../lib/bio-refresh');
    let pg = {};
    try {
      const r = await Promise.race([FL.get(url), new Promise((_, no) => setTimeout(() => no(new Error("That page took too long to answer.")), 6000))]);
      if (/html/.test(r.type)) pg = R.readPage(r.buf.toString('utf8'), r.url);
    } catch (e) { return json({ url, kind: B.guessKind(url), site: B.siteOf(url), title: null, problem: e.message }); }
    return json({ url, kind: B.guessKind(url), title: pg.title || null, image: pg.image || null, site: pg.site || B.siteOf(url), desc: pg.desc || null, pub: pg.pub || null });
  }
  // Refresh now [12 Nov 2026]: the same as the 3-hourly run, for this page,
  // in a short time budget (what's left waits for the next run).
  if (args.action === 'refresh' && bio) {
    await require('../lib/bio-refresh').refresh(store, { team: team.id, budgetMs: 8000, force: true, log: (l) => console.warn(`bio refresh ${team.id}: ${l}`) }).catch((e) => console.error(`bio refresh ${team.id}: ${e.message}`));
    bio = await store.engineBio({ team_id: team.id });
  }
  if (args.action === 'save') {
    const set = B.checkSettings({ slug: args.slug || (bio && bio.slug) || team.id, title: args.title != null ? args.title : bio && bio.title, intro: args.intro != null ? args.intro : bio && bio.intro, auto: args.auto != null ? args.auto : !(bio && bio.auto === false), settings: args.settings != null ? args.settings : (bio && bio.settings) || {} });
    if (set.error) throw err(set.error, 'ENGINE_REFUSED');
    const items = Array.isArray(args.items) ? args.items.slice(0, 40).map(B.cleanItem).filter(Boolean).map(({ image, site, pub, ...i }) => i) : (bio && bio.items) || [];
    try { bio = await store.engineSaveBio({ team_id: team.id, ...set, items, updated_at: new Date().toISOString(), updated_by: who }); }
    catch (e) { if (e.status === 409) throw err('Another team already uses that page address.', 'ENGINE_REFUSED'); throw e; }
    // New custom links get their title and picture straight away (what's
    // left waits for the 3-hourly refresh).
    await require('../lib/bio-refresh').refreshLinks(store, { team, bio, deadline: Date.now() + 6000, log: (l) => console.warn(`bio links ${team.id}: ${l}`) }).catch((e) => console.error(`bio links ${team.id}: ${e.message}`));
  }
  bio = bio || { team_id: team.id, slug: team.id, title: `CitizenGO ${team.name || ''}`.trim(), intro: '', auto: true, items: [], settings: {}, unsaved: true };
  const L = await B.load(store, { team, bio });
  const refreshed = store.engineCacheGet ? await store.engineCacheGet(`bio:refresh:${team.id}`).catch(() => null) : null;
  const days = 30, now = Date.now();
  const since = new Date(now - days * 864e5).toISOString().slice(0, 10);
  const clicks = {}, views = {}, daily = {};
  if (!bio.unsaved) for (const c of await store.engineBioClicks({ slug: bio.slug, since }).catch(() => [])) {
    const n = c.clicks || 0;
    if (String(c.item_id).startsWith('_v')) {
      const src = String(c.item_id).split(':')[1] || 'other';
      views[src] = (views[src] || 0) + n; daily[c.day] = (daily[c.day] || 0) + n;
    } else clicks[c.item_id] = (clicks[c.item_id] || 0) + n;
  }
  // Signatures from the bio: Copilot codes marked BIO for each petition, in
  // the petition's own list (en_gb for an en-gb link).
  const sigs = {};
  const bioSigRows = store.bioSignatures ? await store.bioSignatures().catch(() => []) : [];
  const listOf = (url) => { const m = String(url || '').match(/citizengo\.org\/([a-z]{2})-([a-z]{2})\//i); return m ? `${m[1]}_${m[2]}`.toLowerCase() : null; };
  const lists = Object.fromEntries(L.all.filter((i) => i.petition_id).map((i) => [i.petition_id, listOf(i.url)]));
  for (const r of bioSigRows) {
    const pid = String(r.petition_id || ''); if (!(pid in lists)) continue;
    if (lists[pid] && !String(r.campaign_code).startsWith(lists[pid] + '-')) continue;
    sigs[pid] = (sigs[pid] || 0) + (Number(r.signatures) || 0);
  }
  const shown = new Set(L.shown.map((i) => i.id));
  const savedIds = new Set(((!bio.unsaved && bio.items) || []).map((i) => String(i.id)));
  const totalViews = Object.values(views).reduce((a, b) => a + b, 0);
  const totalClicks = Object.values(clicks).reduce((a, b) => a + b, 0);
  const series = [];
  for (let d = days - 1; d >= 0; d--) { const k = new Date(now - d * 864e5).toISOString().slice(0, 10); series.push({ day: k, views: daily[k] || 0 }); }
  // L7: the real page, as visitors see it, for the desk's phone preview
  // (links switched off so the preview never counts a click).
  const grid = L.tiles.map((t) => ({ img: t.img, label: t.label, href: '#' }));
  const preview = B.pageHtml({ bio, items: L.shown, hero: L.hero, heroWhy: L.heroWhy, grid, socials: L.socials, status: L.status, logo: B.logoOf(bio), origin: '', today: L.today, lang: B.langOf(bio.team_id) })
    .replace('</head>', '<style>a{pointer-events:none}</style></head>').replace(/<script>[\s\S]*?<\/script>/, '');
  return json({ team: team.id, preview, bio: { slug: bio.slug, title: bio.title, intro: bio.intro || '', auto: bio.auto !== false, settings: B.cleanSettings(bio.settings || {}), saved: !bio.unsaved, updated_at: bio.updated_at || null, updated_by: bio.updated_by || null },
    path: `/links/${bio.slug}`, qr: `/links/${bio.slug}/qr.svg`, sources: B.SOURCES, sections: B.SECTIONS,
    hero: L.hero ? L.hero.id : null, hero_why: L.heroWhy || null, grid: L.tiles.length, socials: L.socials,
    items: L.all.map((i) => {
      const st = i.petition_id ? L.status[i.petition_id] || null : null;
      return { ...i, title_bad: B.badTitle(i.title) || (i.title_src === 'url' || i.title_src === 'id' ? 'guess' : i.title_src === 'text' && !i.retitled ? 'check' : null), page_title: (st && st.page_title) || null, image_src: (st && st.page_image && i.image === st.page_image && st.page_image_src) || (i.image ? 'ig' : null), saved: savedIds.has(i.id), shown: shown.has(i.id), clicks: clicks[i.id] || 0, signatures: i.petition_id ? sigs[i.petition_id] || 0 : null,
        total: st && (st.site_total || st.total) != null ? Math.max(Number(st.site_total) || 0, Number(st.total) || 0) : null, share_url: (st && st.share_url) || null, goal: (st && Number(st.site_goal)) || null, short_title: !i.retitled && String(i.title || '').length > B.SHORT_MAX ? B.shortName(i.title) : null, last14: st && st.last14 != null ? st.last14 : null, asana_closed: !!(st && st.asana_closed), asana_victory: !!(st && st.asana_victory), asana_project: (st && st.asana_project) || null,
        last_posted: (L.auto.find((a) => a.id === i.id) || {}).last_posted || null };
    }),
    stats: { days, views: totalViews, views_by_source: views, clicks: totalClicks, rate: totalViews ? Math.round((100 * totalClicks) / totalViews) : null, signatures: Object.values(sigs).reduce((a, b) => a + b, 0), daily: series },
    refreshed: refreshed && refreshed.value ? { at: refreshed.value.at || refreshed.computed_at, pages: refreshed.value.pages || 0, pictures: refreshed.value.pictures || 0, grid: refreshed.value.grid || 0, removed: refreshed.value.removed || 0 } : null,
    total_clicks: totalClicks, auto_days: B.AUTO_DAYS, quiet_days: B.QUIET_DAYS, win_days: B.WIN_DAYS });
}

// Calendar › Instagram grid [Phase 3, chosen 2 Nov]: each of the team's
// Instagram accounts with its latest posts from the nightly collection, so
// the desk can lay the planned posts on top of the live profile.
async function engineIgGrid(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  const t = teamById(ctx, team);
  if (!t) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const igs = (t.accounts || []).filter((a) => a.platform === 'instagram');
  const accounts = await Promise.all(igs.map(async (a) => {
    const media = (a.ig_id || a.handle) ? await store.igGridMedia({ ig_user_id: a.ig_id || null, username: a.ig_id ? null : a.handle, limit: 12 }) : [];
    return { key: a.key, name: a.name, handle: a.handle || (media[0] && media[0].ig_username) || null, media: media.map((m) => ({ id: m.media_id, type: m.media_type, product: m.media_product_type, caption: String(m.caption || '').slice(0, 140), url: m.permalink, img: m.thumbnail_url || null, at: m.timestamp })) };
  }));
  return json({ team, accounts });
}

// Inbox › Team [Phase 3, 2 Nov]: who has what, reply times and when comments
// arrive, over the last `days` (default 7, up to 30).
async function engineInboxTeam(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const days = Math.min(30, Math.max(1, Number(args.days) || 7));
  const since = new Date(Date.now() - days * 864e5).toISOString();
  const [items, open, actions, members, rules] = await Promise.all([
    store.engineInbox({ team_ids: [team], since, limit: 1000 }),
    store.engineInbox({ team_ids: [team], statuses: ['open'], limit: 1000 }),
    store.engineInboxActions({ team_ids: [team], limit: 1000 }),
    store.engineMembers({ team_id: team }),
    store.engineInboxRules ? store.engineInboxRules({ team_ids: [team] }).catch(() => []) : [],
  ]);
  const ids = new Set(items.map((i) => i.id));
  const all = items.concat(open.filter((i) => !ids.has(i.id)));
  const recent = actions.filter((a) => a.created_at >= since);
  const zone = E.teamZone(teamById(ctx, team));
  const stats = I.teamStats({ items: all, actions: recent, people: members.map((m) => m.who), tz: zone.tz, hostile: (i) => I.isHostile(i.text, rules) });
  stats.hours.forEach((h) => { h.arrived = 0; });
  for (const i of items) if (!i.from_us) stats.hours[hourIn(i.created_at, zone.tz).hour].arrived++;
  const checks = Object.fromEntries(members.map((m) => [m.who, !!m.needs_check]));
  stats.people = (stats.people || []).map((p) => ({ ...p, needs_check: !!checks[p.who] }));
  return json({ team, days, zone, ...stats, checker: isChecker(ctx, team), partial: items.length >= 1000 || actions.length >= 1000 });
}

// Analytics [slice 3, chosen 1 Nov]: the desk's dashboard as one structured
// answer, built from the same handlers the reporting tools use (their `data`,
// which the MCP text answers drop), so the figures match what Claude reports.
// scope: citizengo (every CitizenGO Page, the default), hazteoir (shown
// apart, never mixed into CitizenGO totals) or team (one of your teams).
const IS_CGO = /citizen\s?go/i;
const IS_HO = /hazte\s?o[ií]r/i;
// A post's language from its common words (no paid AI): en, es, pt, fr, it,
// de, pl, hu, sk, nl, hr; null when it can't tell.
const LANG_WORDS = {
  en: 'the and to of is that for you this with are our we be have not', es: 'el la los las que y en por para una con del es se su hoy ahora aquí muy hasta',
  pt: 'os as e em uma com do da não é você também está são muito pelo pela nos', fr: 'le la les des que de et en pour une avec du est pas ne',
  it: 'il la le che di e per una con del della non è sono', de: 'der die das und ist nicht mit für ein eine zu den von',
  pl: 'i w na nie się to że jest z do jak dla', hu: 'a az és hogy nem is egy meg már van', sk: 'a sa na je to že v do nie aj',
  nl: 'de het een en van is dat niet voor op met', hr: 'i je u na da se za ne su od',
};
const LANG_SETS = Object.fromEntries(Object.entries(LANG_WORDS).map(([k, v]) => [k, new Set(v.split(' '))]));
function langOf(text) {
  const words = String(text || '').toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  if (words.length < 4) return null;
  let best = null, top = 0;
  const uniq = [...new Set(words)];
  for (const [k, set] of Object.entries(LANG_SETS)) { const n = uniq.filter((w) => set.has(w)).length; if (n > top) { top = n; best = k; } }
  return top >= 2 ? best : null;
}
const median = (xs) => { const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
// One post shared to a second Page (UK to Scotland) comes back once per Page
// with the same link: keep its first, original appearance.
const oncePerLink = (rows) => { const seen = new Set(); return rows.filter((r) => { const k = r.permalink_url || r.url; if (!k) return true; if (seen.has(k)) return false; seen.add(k); return true; }); };
const sumOf = (xs) => { const v = xs.filter((x) => typeof x === 'number'); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
// Analytics round two (3 Nov 2026): the report, the ranked posts and the
// Conversations figures for one window and its comparison window.
async function roundTwo(store, { pageIds, team, from, to, cfrom, cto }) {
  const { TOOLS } = require('./tools');
  const AX = require('../lib/analytics-extra');
  const run = (name, a) => TOOLS.find((t) => t.name === name).handler(store, a);
  const postsIn = async (since, until) => (since ? ((((await run('top_posts', { since, until, sort: 'views', compact: true, limit: 1000 })).data) || {}).rows || []).filter((r) => pageIds.has(r.page_id)) : []);
  const grow = (since, until) => (since && store.pageGrowth ? store.pageGrowth({ since, until }).catch(() => []) : []);
  // A day of follower counts before the window, so the first day has one to carry.
  const before = new Date(Date.parse(`${from}T00:00:00Z`) - 7 * 864e5).toISOString().slice(0, 10);
  const [growth, growthPrev, posts, postsPrev] = await Promise.all([grow(before, to), grow(cfrom, cto), postsIn(from, to), postsIn(cfrom, cto)]);
  const med = {};
  for (const id of pageIds) med[id] = median(posts.filter((r) => r.page_id === id).map((r) => r.views_total));
  const report = AX.report({ growth, growthPrev, posts, postsPrev, pageIds, from, to, cfrom, cto, med });
  const ranked = AX.ranked(oncePerLink(posts), { med, fbFormat, langOf });
  let talk = null;
  if (team) {
    const since = `${from}T00:00:00Z`, until = `${to}T23:59:59Z`;
    const [items, actions] = await Promise.all([
      store.engineInbox({ team_ids: [team.id], since, limit: 1000 }).catch(() => []),
      store.engineInboxActions({ team_ids: [team.id], statuses: ['done'], limit: 1000 }).catch(() => []),
    ]);
    const inWin = (t) => t >= since && t <= until;
    const tz = E.teamZone(team).tz;
    talk = AX.conversations(items.filter((i) => inWin(i.created_at)), actions.filter((a) => inWin(a.created_at)), {
      dates: report.dates, hourOf: (iso) => hourIn(iso, tz).hour,
      toneOf: (text) => { const t = SENT.toneOf(text, { lang: langOf(text) }); return t ? t.tone : null; },
    });
    talk.partial = items.length >= 1000 || actions.length >= 1000;
  }
  return { report, ranked, talk, zone: E.teamZone(team) };
}
async function rangeCompute(store, args, { who }) {
  const ctx = await context(store, who);
  const scope = ['citizengo', 'hazteoir', 'team'].includes(args.scope) ? args.scope : 'citizengo';
  let team = null;
  if (scope === 'team') {
    team = teamById(ctx, String(args.team || ''));
    if (!team || !E.canEditTeam(ctx, team.id)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  }
  const fbIds = ((team && team.accounts) || []).filter((a) => a.platform === 'facebook' && a.page_id).map((a) => a.page_id);
  const pagesAll = (await store.loadAll()).pages || [];
  const inScope = (page) => (scope === 'team' ? fbIds.includes(page.page_id) : scope === 'citizengo' ? IS_CGO.test(page.name || '') : !IS_CGO.test(page.name || ''));
  const pageIds = new Set(pagesAll.filter(inScope).map((p) => p.page_id));
  const two = await roundTwo(store, { pageIds, team, from: args.from, to: args.to, cfrom: args.cfrom, cto: args.cto });
  return json({ scope, team: team ? team.id : null, custom: true, days: args.days, from: args.from, to: args.to, counts: { facebook_pages: pageIds.size }, ...two });
}

async function analyticsCompute(store, args, { who }) {
  const ctx = await context(store, who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team to see Analytics.', 'ENGINE_NOT_MEMBER');
  if (!ctx.maintainer) {
    const off = (store.engineAccessLimits ? await store.engineAccessLimits({ who }) : []).filter((l) => l.account_key === '*' && l.can_analytics === false).map((l) => l.team_id);
    if (Object.keys(ctx.myTeams).every((t) => off.includes(t))) throw err("A team admin has turned Analytics off for you.", 'ENGINE_NOT_ALLOWED');
  }
  const scope = ['citizengo', 'hazteoir', 'team'].includes(args.scope) ? args.scope : 'citizengo';
  const days = [7, 30, 90].includes(Number(args.days)) ? Number(args.days) : 30;
  let team = null;
  if (scope === 'team') {
    team = teamById(ctx, String(args.team || ''));
    if (!team || !E.canEditTeam(ctx, team.id)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  }
  const { TOOLS } = require('./tools');
  const xtools = require('./x-tools');
  const run = (list, name, a) => list.find((t) => t.name === name).handler(store, a);
  const acc = (team && team.accounts) || [];
  const fbIds = acc.filter((a) => a.platform === 'facebook' && a.page_id).map((a) => a.page_id);
  const igNames = acc.filter((a) => a.platform === 'instagram' && a.handle).map((a) => a.handle.toLowerCase());
  const xHandles = acc.filter((a) => a.platform === 'x' && a.handle).map((a) => a.handle.toLowerCase());
  const pagesAll = (await store.loadAll()).pages || [];
  const inScope = (page) => (scope === 'team' ? fbIds.includes(page.page_id) : scope === 'citizengo' ? IS_CGO.test(page.name || '') : !IS_CGO.test(page.name || ''));
  const pageIds = new Set(pagesAll.filter(inScope).map((p) => p.page_id));
  const pageNames = new Set(pagesAll.filter(inScope).map((p) => p.name));

  // Page-level growth (Facebook) and Instagram follower movement.
  const growth = (await run(TOOLS, 'page_growth', { days })).data || { facebook: [], instagram: [] };
  const fb = (growth.facebook || []).filter((r) => pageNames.has(r.name));
  const ig = (growth.instagram || []).filter((r) => (scope === 'team' ? igNames.includes(String(r.name).toLowerCase()) : scope === 'citizengo' ? /citizengo/i.test(r.name) : !/citizengo/i.test(r.name)));

  // Every post in the window, each against its own Page's median.
  const tp = (await run(TOOLS, 'top_posts', { days, sort: 'views', compact: true, limit: 1000 })).data;
  const rows = ((tp && tp.rows) || []).filter((r) => pageIds.has(r.page_id));
  const med = {};
  for (const id of pageIds) med[id] = median(rows.filter((r) => r.page_id === id).map((r) => r.views_total));
  const top = oncePerLink(rows.filter((r) => typeof r.views_total === 'number').sort((a, b) => b.views_total - a.views_total || String(a.created_time).localeCompare(String(b.created_time)))).slice(0, 10).map((r) => ({
    page: r.page_name, text: String(r.message || '').slice(0, 140), url: r.permalink_url, created_time: r.created_time,
    views: r.views_total, x_median: med[r.page_id] ? Math.round((r.views_total / med[r.page_id]) * 10) / 10 : null,
    beyond_pct: r.beyond_followers_pct, engagement_rate: r.engagement_rate, shares: r.shares_total,
    engagements: r.engagement_total, format: fbFormat(r), lang: langOf(r.message),
  }));

  // Instagram posts (team: its linked Pages; otherwise every account, filtered by name).
  let igRows = [];
  for (const pid of scope === 'team' ? fbIds : [null]) {
    const d = (await run(TOOLS, 'instagram_posts', { days, sort: 'reach', limit: 100, ...(pid ? { page_id: pid } : {}) })).data;
    igRows = igRows.concat(Array.isArray(d) ? d : []);
  }
  if (scope !== 'team') igRows = igRows.filter((r) => (scope === 'citizengo' ? /citizengo/i.test(r.ig_username || '') : !/citizengo/i.test(r.ig_username || '')));
  const igTop = igRows.slice(0, 10).map((r) => ({
    account: r.ig_username, text: String(r.caption || '').slice(0, 140), url: r.permalink, created_time: r.timestamp, type: r.media_product_type || r.media_type,
    reach: r.reach, views: r.views, saves: r.saved, saves_per_1k: r.saves_per_1k_reached, rate: r.interaction_rate_pct, watch_s: r.reels_avg_watch_seconds,
  }));

  // X, if collected.
  let x = [];
  if (xtools.enabled()) {
    const to = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
    const out = await run(xtools.X_TOOLS, 'x_period_summary', { from, to });
    x = ((out && out.rows) || []).filter((r) => {
      const u = String(r.username || '').toLowerCase();
      return scope === 'team' ? xHandles.includes(u) : scope === 'citizengo' ? /citizengo/i.test(u) : !/citizengo/i.test(u);
    }).map((r) => ({
      account: r.label || `@${r.username}`, posts: Number(r.posts || 0), impressions: Number(r.impressions || 0), engagements: Number(r.engagements || 0),
      rate: r.engagement_rate_pct, link_clicks: r.link_clicks, profile_clicks: r.profile_clicks ?? null, follower_change: r.followers_first === null || r.followers_first === undefined ? null : Number(r.followers_last) - Number(r.followers_first),
      followers: r.followers_last, top_text: r.top_post_text ? String(r.top_post_text).slice(0, 140) : null, top_url: r.top_post_url || null, top_impressions: r.top_post_impressions,
    }));
  }

  // 12-week trend: weekly reach, net follows and engagements for the scope's
  // biggest Pages (a team: all of its own), against the median CitizenGO Page.
  const trend = await weeklyTrend(store, { pagesAll, inScope, scope });
  const inbox = team ? await inboxFigures(store, team.id, days) : null;
  const now = Date.now();
  const teamPosts = team && store.enginePosts ? await store.enginePosts({ team_ids: [team.id], statuses: ['posted', 'scheduled'], limit: 500 }).catch(() => []) : [];
  const signatures = team && store.engineSignatures ? await signaturesFor(store, team.id, days, now, { posts: teamPosts }).catch(() => null) : null;
  const sigPrev = team && store.engineSignatures ? await signaturesFor(store, team.id, days, now - days * 864e5, { posts: teamPosts }).catch(() => null) : null;
  const zone = E.teamZone(team);
  const facebook = facebookDetail(rows, med, zone.tz);

  // Board C: what works, over 90 days whatever the window (enough posts to compare).
  const rows90 = days === 90 ? rows : (((await run(TOOLS, 'top_posts', { days: 90, sort: 'views', compact: true, limit: 1000 })).data || {}).rows || []).filter((r) => pageIds.has(r.page_id));
  const med90 = {};
  for (const id of pageIds) med90[id] = median(rows90.filter((r) => r.page_id === id).map((r) => r.views_total));
  const works = require('../lib/analytics-extra').works(oncePerLink(rows90), { med: med90, ukParts: (iso) => hourIn(iso, zone.tz), topicsOf: require('../lib/listen-topics').topicsOf, langOf, fbFormat });

  // Boards A and B: the window before this one, daily lines, what changed, campaigns.
  const AX = require('../lib/analytics-extra');
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);
  const growthPrev = (await run(TOOLS, 'page_growth', { since: ymd(now - 2 * days * 864e5), until: ymd(now - (days + 1) * 864e5) })).data || { facebook: [], instagram: [] };
  const fbPrev = (growthPrev.facebook || []).filter((r) => pageNames.has(r.name));
  const igPrev = (growthPrev.instagram || []).filter((r) => (scope === 'team' ? igNames.includes(String(r.name).toLowerCase()) : scope === 'citizengo' ? /citizengo/i.test(r.name) : !/citizengo/i.test(r.name)));
  let xPrev = [];
  if (xtools.enabled() && x.length) {
    const out = await run(xtools.X_TOOLS, 'x_period_summary', { from: ymd(now - (2 * days - 1) * 864e5), to: ymd(now - days * 864e5) }).catch(() => null);
    xPrev = ((out && out.rows) || []).filter((r) => x.some((c) => c.account === (r.label || `@${r.username}`))).map((r) => ({ impressions: Number(r.impressions || 0) }));
  }
  const curT = AX.totals(fb, ig, x), prevT = AX.totals(fbPrev, igPrev, xPrev);
  if (sigPrev) prevT.signatures = sigPrev.total;
  if (signatures) curT.signatures = signatures.total;
  const daily = AX.dailySeries(store.pageGrowth ? await store.pageGrowth({ since: ymd(now - (days + 1) * 864e5) }).catch(() => []) : [], pageIds, { now, days });
  const changed = AX.whatChanged({ kpis: curT, prev: prevT, detail: facebook, top, sig: signatures, sigPrev, days, zone: zone.label });
  const campaignList = signatures ? AX.campaigns(signatures.linked || [], { fbRows: rows, igRows }) : null;
  // Signatures on the best posts, where a post was ours from the desk.
  if (signatures) { const by = {}; for (const p of signatures.linked || []) for (const u of p.urls || []) by[AX.postKey(u)] = p; for (const t of top) { const hit = by[AX.postKey(t.url)]; if (hit) t.signatures = hit.signatures; } }
  const instagramAll = team ? igRows.slice(0, 60).map((r) => ({
    account: r.ig_username, text: String(r.caption || '').slice(0, 140), url: r.permalink, created_time: r.timestamp, type: r.media_product_type || r.media_type,
    reach: r.reach, views: r.views, saves: r.saved, saves_per_1k: r.saves_per_1k_reached, rate: r.interaction_rate_pct, watch_s: r.reels_avg_watch_seconds, follows: r.follows,
  })) : null;

  const two = await roundTwo(store, { pageIds, team, from: ymd(now - days * 864e5), to: ymd(now - 864e5), cfrom: ymd(now - 2 * days * 864e5), cto: ymd(now - (days + 1) * 864e5) });
  return json({
    ...two,
    scope, team: team ? team.id : null, days, to: new Date().toISOString().slice(0, 10), trend, inbox, facebook: team ? facebook : null, instagram_all: instagramAll, signatures: signatures ? { ...signatures, linked: undefined } : null,
    previous: prevT, change: AX.changes(curT, prevT), daily, changed, campaigns: campaignList, works,
    counts: { facebook_pages: pageIds.size, instagram: ig.length, x: x.length },
    kpis: {
      reach: sumOf(fb.map((r) => r.reach)), views: sumOf(fb.map((r) => r.views)), engagements: sumOf(fb.map((r) => r.engagements)),
      net_follows: sumOf(fb.map((r) => r.netFollows)), followers: sumOf(fb.map((r) => r.followers)),
      ig_followers: sumOf(ig.map((r) => r.followers)), ig_new: sumOf(ig.map((r) => r.newFollowers)),
      x_impressions: sumOf(x.map((r) => r.impressions)), posts: rows.length,
    },
    pages: fb.map((r) => ({ name: r.name, followers: r.followers, reach: r.reach, views: r.views, engagements: r.engagements, net: r.netFollows, follows: r.newFollows, unfollows: r.unfollows })).sort((a, b) => (b.reach || 0) - (a.reach || 0)),
    instagram: ig.map((r) => ({ name: r.name, followers: r.followers, new: r.newFollowers, unfollows: r.unfollows, net: r.net })),
    top_posts: top, instagram_posts: igTop, x,
  });
}

// Board E, every country: each team's own Facebook Pages, reach and net
// follows against the window before, 12 weeks of weekly reach, signatures
// from its tracked links, and its best post against its Page's normal.
// 37E + 37C (Chris, 4 Nov): a friendly leaderboard of CitizenGO's own Facebook
// Pages (HazteOir kept apart), this window against the one before, so the desk
// can rank by any measure and show who moved. Trophies are picked on the desk.
// Only figures we already collect nightly; nothing about other organisations.
async function leaderboardCompute(store, ctx, days, now = Date.now()) {
  const { TOOLS } = require('./tools');
  const run = (name, a) => TOOLS.find((t) => t.name === name).handler(store, a);
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);
  const all = await store.loadAll();
  const pages = (all.pages || []).filter((p) => !IS_HO.test(p.name || ''));
  const byName = Object.fromEntries(pages.map((p) => [p.name, p]));
  const pStart = now - 2 * days * 864e5, cStart = now - days * 864e5;
  const [cur, prev, tp] = await Promise.all([
    run('page_growth', { days }), run('page_growth', { since: ymd(pStart), until: ymd(cStart - 864e5) }),
    run('top_posts', { days, sort: 'views', compact: true, limit: 1000 }),
  ]);
  const count = { cur: {}, prev: {} };
  for (const x of all.posts || []) {
    const t = Date.parse(x.created_time); if (!t) continue;
    const k = t >= cStart ? 'cur' : t >= pStart ? 'prev' : null; if (k) count[k][x.page_id] = (count[k][x.page_id] || 0) + 1;
  }
  const rowsTp = (tp.data && tp.data.rows) || [];
  const med = {};
  for (const r of rowsTp) if (typeof r.views_total === 'number') (med[r.page_id] = med[r.page_id] || []).push(r.views_total);
  for (const k of Object.keys(med)) med[k] = median(med[k]);
  const teamOf = {};
  for (const t of ctx.teams || []) for (const a of t.accounts || []) if (a.platform === 'facebook' && a.page_id) teamOf[a.page_id] = { id: t.id, flag: t.flag || '' };
  const fig = (r, posts) => {
    if (!r) return null;
    const start = typeof r.followers === 'number' && typeof r.netFollows === 'number' ? r.followers - r.netFollows : null;
    return { followers: r.followers, net_follows: r.netFollows, growth: start > 0 && r.netFollows != null ? Math.round((r.netFollows / start) * 1000) / 10 : null,
      engagements: r.engagements, reach: r.reach, posts: posts || 0,
      per_post: posts && r.engagements != null ? Math.round(r.engagements / posts) : null,
      per_1k: r.followers && r.engagements != null ? Math.round((r.engagements / r.followers) * 10000) / 10 : null };
  };
  const curRows = (cur.data && cur.data.facebook) || [], prevRows = (prev.data && prev.data.facebook) || [];
  const out = [];
  for (const r of curRows) {
    const p = byName[r.name]; if (!p) continue;
    const pr = prevRows.find((x) => x.name === r.name);
    const best = rowsTp.filter((x) => x.page_id === p.page_id && med[x.page_id] && typeof x.views_total === 'number').sort((a, b) => b.views_total - a.views_total)[0];
    const tm = teamOf[p.page_id] || null;
    // Shared cache: no viewer-specific fields here (the desk marks its own teams' Pages).
    out.push({ page_id: p.page_id, name: r.name, team: tm && tm.id, flag: tm ? tm.flag : '',
      cur: fig(r, count.cur[p.page_id]), prev: fig(pr, count.prev[p.page_id]),
      best: best ? { text: String(best.message || '').slice(0, 140), url: best.permalink_url, views: best.views_total, x: Math.round((best.views_total / med[best.page_id]) * 10) / 10 } : null });
  }
  return json({ scope: 'leaderboard', days, to: ymd(now), pages: out.filter((x) => x.cur && (x.cur.posts || x.cur.engagements)) });
}

async function countriesCompute(store, ctx, days, now = Date.now()) {
  const { TOOLS } = require('./tools');
  const AX = require('../lib/analytics-extra');
  const run = (name, a) => TOOLS.find((t) => t.name === name).handler(store, a);
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);
  const teams = (ctx.teams || []).filter((t) => (t.accounts || []).some((a) => a.platform === 'facebook' && a.page_id));
  const pagesAll = (await store.loadAll()).pages || [];
  const nameOf = Object.fromEntries(pagesAll.map((p) => [p.page_id, p.name]));
  const groups = Object.fromEntries(teams.map((t) => [t.id, new Set(t.accounts.filter((a) => a.platform === 'facebook' && a.page_id).map((a) => a.page_id))]));
  const [cur, prev, tp, growthRows] = await Promise.all([
    run('page_growth', { days }), run('page_growth', { since: ymd(now - 2 * days * 864e5), until: ymd(now - (days + 1) * 864e5) }),
    run('top_posts', { days, sort: 'views', compact: true, limit: 1000 }),
    store.pageGrowth ? store.pageGrowth({ since: ymd(now - 13 * 7 * 864e5) }).catch(() => []) : [],
  ]);
  const rows = ((tp.data && tp.data.rows) || []);
  const med = {};
  for (const r of rows) (med[r.page_id] = med[r.page_id] || []).push(r.views_total);
  for (const k of Object.keys(med)) med[k] = median(med[k]);
  const weekly = AX.weeklyByGroup(growthRows, groups, { now });
  const out = [];
  for (const t of teams) {
    const names = new Set([...groups[t.id]].map((id) => nameOf[id]).filter(Boolean));
    const fb = ((cur.data && cur.data.facebook) || []).filter((r) => names.has(r.name));
    const fbp = ((prev.data && prev.data.facebook) || []).filter((r) => names.has(r.name));
    const c = AX.totals(fb, [], []), p = AX.totals(fbp, [], []);
    const best = rows.filter((r) => groups[t.id].has(r.page_id) && med[r.page_id] && typeof r.views_total === 'number').sort((a, b) => b.views_total / med[b.page_id] - a.views_total / med[a.page_id])[0];
    const sig = store.engineSignatures ? await signaturesFor(store, t.id, days, now).catch(() => null) : null;
    out.push({ id: t.id, name: t.name, flag: t.flag || '', pages: names.size, reach: c.reach, reach_prev: p.reach, change: AX.pct(c.reach, p.reach), net_follows: c.net_follows, engagements: c.engagements,
      weekly: weekly.series[t.id], signatures: sig ? sig.total : null,
      best: best ? { page: best.page_name, text: String(best.message || '').slice(0, 140), url: best.permalink_url, x: Math.round((best.views_total / med[best.page_id]) * 10) / 10, views: best.views_total, format: fbFormat(best), created_time: best.created_time } : null });
  }
  out.sort((a, b) => (b.reach || 0) - (a.reach || 0));
  return json({ scope: 'countries', days, to: ymd(now), weeks: weekly.weeks, teams: out });
}

// Tools section (Nov 2026). Page Inviter results: the extension's own daily
// reports per Page, the window before, the Pages' new follows over the same
// days, and each Page's most-reacted posts of the last 30 days.
async function engineInviter(store, args, { who }) {
  const ctx = await context(store, who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team first.', 'ENGINE_NOT_MEMBER');
  const days = [7, 30, 90].includes(Number(args.days)) ? Number(args.days) : 30;
  const T = require('../lib/tools-extra');
  const { TOOLS } = require('./tools');
  const run = (name, a) => TOOLS.find((t) => t.name === name).handler(store, a);
  const ymd = (t) => new Date(t).toISOString().slice(0, 10);
  const now = Date.now();
  const all = store.inviterUsage ? await store.inviterUsage({ since: ymd(now - (2 * days - 1) * 864e5) }).catch(() => []) : [];
  const cut = ymd(now - (days - 1) * 864e5);
  const rows = all.filter((r) => r.day >= cut), prev = all.filter((r) => r.day < cut);
  const growth = ((await run('page_growth', { days }).catch(() => ({}))).data || {}).facebook || [];
  const follows = Object.fromEntries(growth.map((g) => [g.name, { follows: g.newFollows ?? null, net: g.netFollows ?? null }]));
  const out = T.inviterSummary(rows, prev, follows);
  const tp = (((await run('top_posts', { days: 30, sort: 'recent', compact: true, limit: 1000 }).catch(() => ({}))).data || {}).rows || []);
  const ids = new Set(out.pages.map((p) => p.page_id));
  const posts = tp.filter((r) => ids.has(r.page_id) && typeof r.reactions_total === 'number').sort((a, b) => b.reactions_total - a.reactions_total).slice(0, 8)
    .map((r) => ({ page: r.page_name, text: String(r.message || '').slice(0, 120), url: r.permalink_url, created_time: r.created_time, reactions: r.reactions_total, comments: r.comments_total }));
  // days last: the summary's own per-day list is `daily`, so it can't overwrite the window length.
  return json({ ...out, days, posts });
}

// Tracked links: every link the team's posts carry (made by the morning run)
// and links made here, with the signatures Looker counted for each code.
// action make: one Copilot link per network for a petition, saved for the list.
async function engineLinks(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const T = require('../lib/tools-extra');
  const D = require('../lib/desk');
  if (args.action === 'make') {
    const pet = T.petitionOf(String(args.url || ''));
    if (!pet) return json({ ok: false, error: 'Paste a citizengo.org petition link (with its number in it).' });
    const plats = (Array.isArray(args.platforms) ? args.platforms : []).filter((p) => ['facebook', 'instagram', 'x'].includes(p));
    if (!plats.length) return json({ ok: false, error: 'Pick at least one network.' });
    const series = Math.min(99, Math.max(1, Number(args.series) || 1));
    // The person's own Copilot sign-in when they have one (their initials in the code), else the engine's.
    const myToken = await require('../lib/bulklinks-tool').personToken(who).catch(() => null);
    const made = [];
    for (const platform of plats) {
      const a = T.copilotArgs(pet, { platform, series, scope: args.scope, title: args.title });
      try {
        const r = await copilot.call(store, 'generate_social_url', { channel: 'social', trafficType: 'organic', ...a }, { token: myToken || undefined });
        if (!r || !r.shortUrl) { made.push({ platform, error: 'Copilot gave no short link.' }); continue; }
        const doc = { team, platform, series, short: r.shortUrl, long: r.fullUrl, campaign: String(r.campaignName || '').toLowerCase(), petition_url: pet.url, petition_title: args.title ? String(args.title).slice(0, 200) : null, reused: !!r.reused, by: who, at: new Date().toISOString() };
        await D.docsPut('toolLinks', `${team}-${doc.campaign || platform + Date.now()}`.slice(0, 190), doc, who).catch(() => {});
        made.push(doc);
      } catch (e) {
        made.push({ platform, error: e.code === 'COPILOT_SIGNED_OUT' ? 'The engine is not signed in to Campaign Copilot: Chris runs npm run copilot:adopt.' : `Copilot: ${e.message}` });
      }
    }
    return json({ ok: made.some((m) => !m.error), links: made });
  }
  const since = new Date(Date.now() - 90 * 864e5).toISOString();
  const posts = store.enginePosts ? await store.enginePosts({ team_ids: [team], statuses: ['posted', 'scheduled', 'approved'], limit: 500 }).catch(() => []) : [];
  const list = [];
  for (const p of posts) {
    const doc = p.doc || {}; const at = (doc.posted && doc.posted.at) || p.post_at || p.updated_at || '';
    if (at < since) continue;
    for (const [plat, l] of Object.entries(doc.links || {})) if (l && (l.short || l.campaign)) list.push({ short: l.short || null, long: l.long || null, campaign: String(l.campaign || '').toLowerCase() || null, platform: plat, used_in: p.title, post_id: p.id, status: p.status, petition_title: (doc.action && doc.action.title) || null, petition_url: (doc.action && doc.action.url) || null, by: l.via === 'copilot' ? 'Morning run' : null, at: l.at || at });
  }
  const mine = (await D.docsList('toolLinks', { team }).catch(() => [])).map((r) => r.data || {}).filter((d) => d.team === team);
  for (const d of mine) if (!list.some((x) => x.short && x.short === d.short)) list.push({ ...d, used_in: null, made_here: true });
  // Links this person made in the Copilot link maker (One link and global
  // series), which History lists: they belong in Your links too (Filip, 17 Dec).
  const NETS = { fb: 'facebook', ig: 'instagram', tw: 'x', wa: 'whatsapp', tg: 'telegram', yt: 'youtube', tk: 'tiktok', vb: 'viber', off: 'offline' };
  const batches = await require('../lib/bulklinks-tool').history(200).catch(() => []);
  for (const b of batches) {
    if (b.made_by !== who || String(b.created_at || '') < since) continue;
    for (const l of b.links || []) {
      if (!l.short || list.some((x) => x.short === l.short)) continue;
      list.push({ short: l.short, long: l.long || null, campaign: String(l.code || '').toLowerCase() || null, platform: NETS[String(l.outlet || '').split('-')[0]] || l.outlet || null, used_in: null, made_here: true,
        petition_title: `${b.post}${l.list ? ` · ${l.list}` : ''}`, petition_url: l.long || null, by: who, at: b.created_at });
    }
  }
  const sig = store.engineSignatures ? await store.engineSignatures({ codes: list.map((l) => l.campaign).filter(Boolean) }).catch(() => []) : [];
  const by = {}; let pulled = null;
  for (const r of sig) { const k = r.campaign_code; const o = by[k] = by[k] || { signatures: 0, new_members: 0 }; o.signatures += Number(r.signatures) || 0; o.new_members += Number(r.new_members) || 0; if (!pulled || r.pulled_at > pulled) pulled = r.pulled_at; }
  for (const l of list) Object.assign(l, by[l.campaign] || { signatures: 0, new_members: 0 });
  list.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return json({ team, links: list.slice(0, 300), pulled_at: pulled });
}

// Health check for a team: who can post where, pauses, and how fresh each
// data feed is. Nothing is changed.
async function engineHealth(store, args, { who }) {
  const ctx = await context(store, who);
  const team = teamById(ctx, String(args.team || ''));
  if (!team || !E.canEditTeam(ctx, team.id)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const now = Date.now();
  const keys = new Set((team.accounts || []).map((a) => a.key));
  const pageIds = (team.accounts || []).filter((a) => a.platform === 'facebook' && a.page_id).map((a) => a.page_id);
  const pagesAll = (await store.loadAll().catch(() => ({ pages: [] }))).pages || [];
  const nameOf = Object.fromEntries(pagesAll.map((p) => [p.page_id, p.name]));
  const twoDays = new Date(now - 2 * 864e5).toISOString();
  const [tokens, rights, pauses, runs, peers, media, news, usage, sig] = await Promise.all([
    store.engineConnectedTokens ? store.engineConnectedTokens().catch(() => []) : [],
    store.engineMetaRights ? store.engineMetaRights().catch(() => []) : [],
    store.enginePauses ? store.enginePauses().catch(() => []) : [],
    store.latestRuns ? store.latestRuns(pageIds).catch(() => []) : [],
    store.peerAccounts ? store.peerAccounts().catch(() => []) : [],
    store.listenHashtagMedia ? store.listenHashtagMedia({ since: twoDays }).catch(() => []) : [],
    store.listenNews ? store.listenNews({ since: twoDays }).catch(() => []) : [],
    store.inviterUsage ? store.inviterUsage({ since: new Date(now - 90 * 864e5).toISOString().slice(0, 10) }).catch(() => []) : [],
    store.linkSignaturesPulled ? store.linkSignaturesPulled().catch(() => null) : null,
  ]);
  const posts = await store.enginePosts({ team_ids: [team.id], statuses: ['review', 'changes', 'hold', 'scheduled'], limit: 300 }).catch(() => []);
  const inviterLast = {};
  for (const r of usage) if (!inviterLast[r.page_id] || r.day > inviterLast[r.page_id]) inviterLast[r.page_id] = r.day;
  const T = require('../lib/tools-extra');
  const myPauses = pauses.filter((p) => p.scope === 'all' || p.team_id === team.id || (p.account_keys || []).some((k) => keys.has(k)));
  const checks = T.healthChecks({ team, tokens: tokens.filter((t) => keys.has(t.account_key)), rights: rights.filter((r) => keys.has(r.account_key)), pauses: myPauses,
    runs: runs.map((r) => ({ ...r, name: nameOf[r.page_id] })), sigPulled: sig || null,
    peersChecked: peers.map((a) => a.last_checked_at).filter(Boolean).sort().pop() || null, listenRows: media.length, newsRows: news.length, inviterLast, posts, now });
  return json({ team: team.id, checked_at: new Date(now).toISOString(), checks });
}

// Listening [slice 3, 1 Nov]: posts beating their own normal, as data.
// citizengo: other CitizenGO Pages' posts (not your team's), views against that
// Page's 90-day median. allies / opponents: the watched Instagram accounts
// (likes + comments against their own 120-day median, from ally_watch and
// opponent_watch), opponents with their Meta Ad Library issue ads. "Rework
// for…" on the desk files a Plan request; nothing here posts anything.
const topicsOfText = (t) => require('../lib/listen-topics').topicsOf(t);
async function listeningCompute(store, args, { who }) {
  const ctx = await context(store, who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team to see Listening.', 'ENGINE_NOT_MEMBER');
  const tab = ['citizengo', 'allies', 'opponents'].includes(args.tab) ? args.tab : 'citizengo';
  const minX = Math.max(1.5, Math.min(50, Number(args.min_multiple) || 3));
  const team = args.team ? teamById(ctx, String(args.team)) : null;
  if (team && !E.canEditTeam(ctx, team.id)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  if (tab === 'citizengo') {
    const days = [7, 30].includes(Number(args.days)) ? Number(args.days) : 30;
    const { TOOLS } = require('./tools');
    const own = new Set(((team && team.accounts) || []).filter((a) => a.page_id).map((a) => a.page_id));
    const rows = ((await TOOLS.find((t) => t.name === 'top_posts').handler(store, { days: 90, sort: 'recent', compact: true, limit: 1000 })).data || {}).rows || [];
    const cgo = rows.filter((r) => (IS_CGO.test(r.page_name || '') || IS_HO.test(r.page_name || '')) && typeof r.views_total === 'number');
    const med = {};
    for (const r of cgo) (med[r.page_id] = med[r.page_id] || []).push(r.views_total);
    for (const k of Object.keys(med)) med[k] = median(med[k]);
    const since = Date.now() - days * 864e5;
    const posts = oncePerLink(cgo.filter((r) => !own.has(r.page_id) && Date.parse(r.created_time) >= since && med[r.page_id] && r.views_total >= minX * med[r.page_id])
      .map((r) => ({ who: r.page_name, page_id: r.page_id, post_id: r.post_id, text: String(r.message || '').slice(0, 300), url: r.permalink_url, created_time: r.created_time, format: r.media_type || r.status_type || null,
        views: r.views_total, x: Math.round((r.views_total / med[r.page_id]) * 10) / 10, normal: Math.round(med[r.page_id]), normal_unit: 'views', topics: topicsOfText(r.message), beyond_pct: r.beyond_followers_pct, hazteoir: IS_HO.test(r.page_name || ''), lang: langOf(r.message) }))
      .sort((a, b) => b.x - a.x)).slice(0, 60);
    await markReworked(store, ctx, posts);
    await addPictures(store, posts);
    for (const p of posts) delete p.post_id;
    return json({ tab, days, min_multiple: minX, posts, topics: topicsOf(posts) });
  }
  const { PEER_TOOLS } = require('./peer-tools');
  const days = [7, 10, 30].includes(Number(args.days)) ? Number(args.days) : (tab === 'allies' ? 10 : 7);
  const out = await PEER_TOOLS.find((t) => t.name === (tab === 'allies' ? 'ally_watch' : 'opponent_watch')).handler(store, { days, min_multiple: minX, limit: 40, ...(args.country ? { country: String(args.country) } : {}) });
  const posts = ((out && out.rows) || []).map((r) => ({ who: r.label || `@${r.username}`, handle: r.username, country: r.country || null, text: String(r.caption || '').slice(0, 300), url: r.permalink, created_time: r.timestamp,
    format: r.media_product_type || r.media_type || null, likes: r.like_count, comments: r.comments_count, x: r.vs_median === null || r.vs_median === undefined ? null : Number(r.vs_median), normal: r.median_engagement == null ? null : Math.round(Number(r.median_engagement)), normal_unit: 'likes and comments', topics: topicsOfText(r.caption), settled: !!r.settled, lang: langOf(r.caption), media_id: r.media_id }));
  // D5: the same organisations' Bluesky posts at the same bar.
  const bsky = await bskyPosts(store, Date.now() - Math.max(days, 3) * 864e5);
  const inC = require('../lib/watchlists').countryFilter(args.country);
  for (const p of bsky) {
    if (p.src !== tab || (inC && !inC(p.who, p.country)) || Date.parse(p.created_time) < Date.now() - days * 864e5 || p.x == null || p.x < minX) continue;
    posts.push({ who: p.who, handle: p.handle, country: p.country, text: p.text.slice(0, 300), url: p.url, created_time: p.created_time, format: 'Bluesky', platform: 'bluesky',
      likes: p.likes, comments: p.comments, x: p.x, normal: p.normal, normal_unit: 'likes, reposts and replies', topics: topicsOfText(p.text), lang: p.lang });
  }
  posts.sort((a, b) => (b.x == null ? -1 : b.x) - (a.x == null ? -1 : a.x));
  await addPictures(store, posts);
  await addDayGain(store, posts);
  if (tab === 'allies') await markReworked(store, ctx, posts);
  const ads = tab === 'opponents' ? ((out && out.ads) || []).slice(0, 40).map((a) => ({ who: a.label || a.page_name, started: a.delivery_start, running: !a.delivery_stop, spend_lower: Number(a.spend_lower) || 0, spend_upper: Number(a.spend_upper) || Number(a.spend_lower) || 0, currency: a.currency || null, title: a.link_titles || a.bodies || null, url: a.snapshot_url || null })) : [];
  // Convergence reads every watched post from the last 48 hours, not only the breakouts.
  // Allies and (since 13 Nov 2026, Chris) opponents alike; side says which.
  const all = await PEER_TOOLS.find((t) => t.name === (tab === 'allies' ? 'ally_watch' : 'opponent_watch')).handler(store, { days: 3, limit: 200, sort: 'recent', ...(args.country ? { country: String(args.country) } : {}) });
  // One organisation on Instagram and Bluesky is one account for convergence.
  const igOf = Object.fromEntries(((all && all.rows) || []).filter((r) => r.label).map((r) => [r.label, r.username]));
  const recent = ((all && all.rows) || []).map((r) => ({ who: r.label || `@${r.username}`, handle: r.username, text: r.caption, url: r.permalink, created_time: r.timestamp, x: r.vs_median }))
    .concat(bsky.filter((p) => p.src === tab && (!inC || inC(p.who, p.country))).map((p) => ({ who: p.who, handle: igOf[p.who] || p.who, text: p.text, url: p.url, created_time: p.created_time, x: p.x })));
  const LSET = await listenSettings(store);
  const cOpts = { min: LSET.conv_accounts, ms: LSET.conv_hours * 3600e3 };
  const converging = convergence(recent, Date.now(), cOpts).map((c) => ({ ...c, side: tab }));
  const building = convergenceBuilding(recent, converging, Date.now(), cOpts).map((c) => ({ ...c, side: tab }));
  return json({ tab, days, min_multiple: minX, posts, ads, converging, building, topics: topicsOf(posts), note: out && !out.rows ? String(out.text || '').slice(0, 300) : null });
}

// 37A (4 Nov): each post's picture as img (a link to Meta's own copy, which
// expires; the desk shows the words when it does). Never fails Listening.
async function addPictures(store, posts) {
  if (!store.listenPictures || !posts.length) return;
  const pics = await store.listenPictures({ ig_ids: posts.map((p) => p.media_id).filter(Boolean), fb_ids: posts.map((p) => p.post_id).filter(Boolean) }).catch(() => ({}));
  for (const p of posts) { const u = pics[p.media_id] || pics[p.post_id]; if (u && /^https:\/\//.test(u)) p.img = u; }
}

// Listening › Topics: every watched Instagram post and every CitizenGO Facebook
// post of the last 28 days in the team's language (English; México: Spanish),
// sorted into campaign topics.
async function topicsOverview(store, now = Date.now(), lang = 'en') {
  const posts = (await listeningCorpus(store, now)).filter((p) => p.lang === lang);
  return json({ tab: 'overview', lang, ...require('../lib/listen-topics').overview(posts, { now, storyKeys }), read: posts.length });
}
// Listening › Watches: the team's watches matched against the same 28 days of
// posts (every language), cached by the watches' words.
async function watchesCompute(store, watches, now = Date.now()) {
  const posts = await listeningCorpus(store, now);
  return json({ tab: 'watches', watches: require('../lib/listen-topics').watchMatches(posts, watches, { now }), read: posts.length });
}
const LISTEN_SETTINGS_KEY = 'settings:listening';
const LISTEN_DEFAULTS = { rise: 3, hot: 5, conv_accounts: 3, conv_hours: 48 };
function cleanListenSettings(v = {}) {
  const pick = (x, list, d) => (list.includes(Number(x)) ? Number(x) : d);
  return { rise: pick(v.rise, [2, 2.5, 3, 4, 5], LISTEN_DEFAULTS.rise), hot: pick(v.hot, [3, 4, 5, 7, 10], LISTEN_DEFAULTS.hot),
    conv_accounts: pick(v.conv_accounts, [2, 3, 4, 5], LISTEN_DEFAULTS.conv_accounts), conv_hours: pick(v.conv_hours, [24, 48, 72], LISTEN_DEFAULTS.conv_hours) };
}
async function listenSettings(store) {
  const hit = store.engineCacheGet ? await store.engineCacheGet(LISTEN_SETTINGS_KEY).catch(() => null) : null;
  return cleanListenSettings((hit && hit.value) || {});
}
// How many items a candidate setting would show, from the last 7 days of posts.
async function listenPreview(store, set, now = Date.now()) {
  const posts = (await listeningCorpus(store, now)).filter((p) => p.src !== 'citizengo');
  const wk = posts.filter((p) => now - Date.parse(p.created_time || 0) <= 7 * 864e5);
  const rising = wk.filter((p) => p.x != null && p.x >= set.rise).length;
  const hot = wk.filter((p) => p.x != null && p.x >= set.hot && now - Date.parse(p.created_time) <= 48 * 3600e3).length;
  const rows = wk.map((p) => ({ ...p, handle: p.who }));
  let conv = 0;
  for (const side of ['allies', 'opponents']) conv += convergence(rows.filter((p) => p.src === side), now, { min: set.conv_accounts, ms: set.conv_hours * 3600e3 }).length;
  return json({ tab: 'settings_preview', settings: set, rising_7d: rising, hot_48h: hot, converging_now: conv, read: wk.length });
}
async function listeningTimeline(store, ctx, ctx0, teamId, topic, now = Date.now()) {
  const T = require('../lib/listen-topics');
  const team = teamById(ctx, teamId);
  const since = new Date(now - 90 * 864e5).toISOString();
  const { TOOLS } = require('./tools');
  const [peers, fb, ads, parl] = await Promise.all([
    store.peerRecent ? store.peerRecent({ since }).catch(() => []) : [],
    TOOLS.find((t) => t.name === 'top_posts').handler(store, { days: 90, sort: 'recent', compact: true, limit: 1000 }).then((r) => ((r.data || {}).rows || [])).catch(() => []),
    store.opponentAds ? store.opponentAds({ since }).catch(() => []) : [],
    engineParliamentItems(store, ctx0, teamId).catch(() => []),
  ]);
  const own = new Set(((team && team.accounts) || []).map((a) => a.page_id).filter(Boolean).map(String));
  const posts = [
    ...fb.filter((r) => IS_CGO.test(r.page_name || '') && !own.has(String(r.page_id))).map((r) => ({ src: 'citizengo', text: r.message, created_time: r.created_time })),
    ...(peers || []).map((r) => ({ src: r.stance === 'opponent' ? 'opponents' : 'allies', text: r.caption, created_time: r.timestamp })),
  ];
  const ours = fb.filter((r) => own.has(String(r.page_id))).map((r) => ({ text: r.message, created_time: r.created_time, url: r.permalink_url }));
  return json({ tab: 'timeline', team: teamId, ...T.timeline(topic, { posts, ours, ads, parl }, { now }) });
}
async function engineParliamentItems(store, ctx0, teamId) {
  const r = await engineParliament(store, { team: teamId, days: 60 }, ctx0);
  const v = JSON.parse(r.text);
  return [...(v.items || []).map((i) => ({ date: i.date, title: i.title, why: i.why, url: i.url })), ...(v.upcoming || []).map((i) => ({ date: i.date, title: i.title, why: i.why || '', url: i.url }))];
}
// E1 did our answer work, E2 the week's recap, E3 allies' formats.
async function listeningLearn(store, ctx, ctx0, teamId, now = Date.now()) {
  const T = require('../lib/listen-topics');
  const LSET = await listenSettings(store);
  const since90 = new Date(now - 90 * 864e5).toISOString(), since7 = now - 7 * 864e5;
  const parse = (out) => { try { return JSON.parse(out.text); } catch (e) { return {}; } };
  const [reqs, sg, allies, opponents, overview, peers30, ads] = await Promise.all([
    store.engineRequests({ team_ids: [teamId] }).catch(() => []),
    engineSignups(store, { team: teamId, days: 90 }, ctx0).then(parse).catch(() => ({})),
    listeningView(store, { tab: 'allies', team: teamId, days: 10, min_multiple: LSET.rise }, ctx0).catch(() => ({})),
    listeningView(store, { tab: 'opponents', team: teamId, days: 7, min_multiple: LSET.rise }, ctx0).catch(() => ({})),
    listeningView(store, { tab: 'overview', team: teamId }, ctx0).catch(() => ({})),
    store.peerRecent ? store.peerRecent({ since: new Date(now - 30 * 864e5).toISOString() }).catch(() => []) : [],
    store.opponentAds ? store.opponentAds({ since: new Date(since7).toISOString() }).catch(() => []) : [],
  ]);
  const mine = (reqs || []).map((r) => ({ ...r, kind: T.listenKind(r.title) })).filter((r) => r.kind && String(r.created_at || r.for_date || '') >= since90.slice(0, 10));
  // E1: posts drafted from Listening, against the team's other traced posts.
  const fromListen = new Map(mine.filter((r) => r.post_id).map((r) => [String(r.post_id), r]));
  const rows = (sg.posts || []);
  const sum = (l, k) => l.reduce((n, r) => n + (Number(r[k]) || 0), 0);
  const side = (l) => { const reached = sum(l.filter((r) => r.reached != null), 'reached'); const sig = sum(l, 'signatures'); return { posts: l.length, signatures: sig, reached, per_1k: reached ? Math.round((sig / reached) * 10000) / 10 : null }; };
  const ls = rows.filter((r) => r.post && fromListen.has(String(r.post.id))), rest = rows.filter((r) => !(r.post && fromListen.has(String(r.post.id))));
  const byKind = {};
  for (const r of ls) { const k = fromListen.get(String(r.post.id)).kind; (byKind[k] = byKind[k] || []).push(r); }
  const answered = { listening: side(ls), others: side(rest), kinds: Object.entries(byKind).map(([kind, l]) => ({ kind, ...side(l) })),
    requests: { total: mine.length, drafted: mine.filter((r) => r.post_id || r.status === 'drafted').length, open: mine.filter((r) => r.status === 'open').length },
    posts: ls.slice(0, 20).map((r) => ({ title: r.post.title, kind: fromListen.get(String(r.post.id)).kind, url: r.url, reached: r.reached, signatures: r.signatures, per_1k: r.per_1k, posted_at: r.posted_at })), ready: sg.ready !== false };
  // E2: the week on each side, what we asked for back, and gaps left open.
  const wk = (p) => Date.parse(p.created_time || 0) >= since7;
  const top = (l) => (l.posts || []).filter(wk).filter((p) => p.x != null).sort((a, b) => b.x - a.x).slice(0, 5).map((p) => ({ who: p.who, x: p.x, text: String(p.text || '').slice(0, 160), url: p.url, topics: (p.topics || []).map((k) => (T.TOPICS.find((t) => t.key === k) || {}).name).filter(Boolean) }));
  const asked = mine.filter((r) => Date.parse(r.created_at || r.for_date || 0) >= since7).map((r) => ({ kind: r.kind, title: String(r.title || '').replace(/^[^:]+: /, '').slice(0, 120), status: r.post_id ? 'drafted' : r.status, at: r.created_at || r.for_date }));
  const recap = { opponents: top(opponents), allies: top(allies), converging: [...(allies.converging || []), ...(opponents.converging || [])].map((c) => ({ key: c.key, side: c.side, accounts: c.accounts })),
    bursts: T.adBursts(ads || [], { now }).slice(0, 5), asked, gaps: (overview.topics || []).filter((t) => t.gap).map((t) => ({ key: t.key, name: t.name, text: t.gap.text, answered: mine.some((r) => r.kind === 'Gap' && String(r.title).includes(t.name) && Date.parse(r.created_at || r.for_date || 0) >= since7) })) };
  const formats = T.allyFormats((peers30 || []).filter((r) => r.stance !== 'opponent'), { min: LSET.rise });
  return json({ tab: 'learn', team: teamId, answered, recap, formats, settings: LSET });
}
// F4: the watched accounts' own check, done on every daily read (still there,
// same handle, still a public business account), with the ones to look at.
async function listeningHandles(store, now = Date.now()) {
  const accts = store.peerAccounts ? await store.peerAccounts().catch(() => []) : [];
  const since = new Date(now - 60 * 864e5).toISOString();
  const recent = store.peerRecent ? await store.peerRecent({ since }).catch(() => []) : [];
  const lastPost = {};
  for (const r of recent || []) if (!lastPost[r.username] || r.timestamp > lastPost[r.username]) lastPost[r.username] = r.timestamp;
  const WHY = { not_found: 'Not found: renamed, deleted or made private', not_business: 'No longer a business or creator account, so it can\'t be read', error: 'Instagram refused the read', rate_limited: 'Not read: Instagram asked us to slow down' };
  const rows = (accts || []).map((a) => {
    const stale = !a.last_checked_at || now - Date.parse(a.last_checked_at) > 3 * 864e5;
    const quiet = a.last_status === 'ok' && !lastPost[a.username];
    const problem = a.last_status && a.last_status !== 'ok' ? WHY[a.last_status] || a.last_status : stale ? 'Not checked for over 3 days' : quiet ? 'No posts in 60 days: check the handle is still the one they use' : null;
    return { username: a.username, label: a.label, stance: a.stance, country: a.country, status: a.last_status || null, checked: a.last_checked_at || null, last_post: lastPost[a.username] || null, problem, error: a.last_error || null };
  });
  const problems = rows.filter((r) => r.problem);
  return json({ tab: 'handles', checked: rows.length, ok: rows.length - problems.length, problems, month: new Date(now).toISOString().slice(0, 7) });
}
// The same cached views Rising reads (same keys), so Today costs nothing extra.
async function listeningView(store, args, ctx0) {
  const out = await engineListening(store, args, ctx0);
  try { return JSON.parse(out.text); } catch (e) { return {}; }
}
async function listeningToday(store, ctx0, team, lang) {
  const T = require('../lib/listen-topics');
  const now = Date.now();
  const LSET = await listenSettings(store);
  const [allies, opponents, overview] = await Promise.all([
    listeningView(store, { tab: 'allies', team, days: 10, min_multiple: LSET.rise }, ctx0).catch(() => ({})),
    listeningView(store, { tab: 'opponents', team, days: 7, min_multiple: LSET.rise }, ctx0).catch(() => ({})),
    listeningView(store, { tab: 'overview', team }, ctx0).catch(() => ({})),
  ]);
  const since = new Date(now - 7 * 864e5).toISOString();
  const inC = require('../lib/watchlists').countryFilter(teamCountry(team));
  const ads = (store.opponentAds ? await store.opponentAds({ since }).catch(() => []) : (opponents.ads || [])).filter((a) => !inC || inC(a.label || a.page_name));
  const bursts = T.adBursts(ads || [], { now });
  const signals = T.todaySignals({ allies, opponents, bursts, gaps: overview.topics || [] }, { now, hot: LSET.hot });
  return json({ tab: 'today', team, lang, signals, bursts: bursts.slice(0, 10), settings: LSET });
}
// B3 + B4: the team's live petitions (its Link in bio) and its own latest
// post, each by topic, so every Listening item can show both.
async function listeningContext(store, ctx, teamId) {
  const T = require('../lib/listen-topics');
  const team = teamById(ctx, teamId);
  const petitions = {};
  try {
    const B = require('../lib/bio');
    const bio = (await store.engineBio({ team_id: team.id }).catch(() => null)) || { team_id: team.id, slug: team.id, auto: true, items: [], settings: {} };
    const L = await B.load(store, { team, bio });
    for (const i of L.shown || []) {
      if (!i.url || i.kind === 'link') continue;
      const st = (i.petition_id && L.status && L.status[i.petition_id]) || {};
      for (const k of T.topicsOf(`${i.title || ''} ${st.page_title || ''} ${i.url}`)) (petitions[k] = petitions[k] || []).push({ title: i.title, url: i.url });
    }
  } catch (e) { console.warn(`listening context petitions ${teamId}: ${e.message}`); }
  const last = {};
  try {
    const own = new Set((team.accounts || []).map((a) => a.page_id).filter(Boolean).map(String));
    const { TOOLS } = require('./tools');
    const rows = own.size ? (((await TOOLS.find((t) => t.name === 'top_posts').handler(store, { days: 90, sort: 'recent', compact: true, limit: 1000 })).data || {}).rows || []) : [];
    for (const r of rows.filter((x) => own.has(String(x.page_id))).sort((a, b) => String(b.created_time).localeCompare(String(a.created_time)))) {
      for (const k of T.topicsOf(r.message)) if (!last[k]) last[k] = { at: r.created_time, url: r.permalink_url || null, text: String(r.message || '').replace(/\s+/g, ' ').slice(0, 120), page: r.page_name || null };
    }
  } catch (e) { console.warn(`listening context posts ${teamId}: ${e.message}`); }
  return json({ tab: 'context', team: teamId, petitions, last, days: 90 });
}
// D5 (Chris, 22 Nov 2026): Bluesky posts of the watched organisations, each
// against its account's 90-day median of likes, reposts, replies and quotes
// (null until an account has five posts). Never fails Listening.
async function bskyPosts(store, sinceMs, now = Date.now()) {
  if (!store.bskyRecent) return [];
  const rows = await store.bskyRecent({ since: new Date(now - 90 * 864e5).toISOString() }).catch(() => []);
  const eng = (r) => (Number(r.like_count) || 0) + (Number(r.repost_count) || 0) + (Number(r.reply_count) || 0) + (Number(r.quote_count) || 0);
  const by = {};
  for (const r of rows || []) (by[r.handle] = by[r.handle] || []).push(eng(r));
  const med = {};
  for (const [h, l] of Object.entries(by)) med[h] = l.length >= 5 ? median(l) : null;
  return (rows || []).filter((r) => Date.parse(r.created_at) >= sinceMs).map((r) => ({
    platform: 'bluesky', src: r.stance === 'opponent' ? 'opponents' : 'allies', stance: r.stance, who: r.label || `@${r.handle}`, handle: r.handle, country: r.country || null,
    text: String(r.text || ''), url: r.url, created_time: r.created_at, likes: Number(r.like_count) || 0, comments: Number(r.reply_count) || 0, reposts: Number(r.repost_count) || 0,
    engagement: eng(r), normal: med[r.handle] == null ? null : Math.round(med[r.handle]), x: med[r.handle] ? Math.round((eng(r) / Math.max(1, med[r.handle])) * 10) / 10 : null, lang: langOf(r.text) }));
}
async function listeningCorpus(store, now = Date.now()) {
  const since = new Date(now - 28 * 864e5).toISOString();
  const { TOOLS } = require('./tools');
  const [peers, fb] = await Promise.all([
    store.peerRecent ? store.peerRecent({ since }).catch(() => []) : [],
    TOOLS.find((t) => t.name === 'top_posts').handler(store, { days: 90, sort: 'recent', compact: true, limit: 1000 }).then((r) => ((r.data || {}).rows || [])).catch(() => []),
  ]);
  const cgo = fb.filter((r) => IS_CGO.test(r.page_name || '') && typeof r.views_total === 'number');
  const med = {};
  for (const r of cgo) (med[r.page_id] = med[r.page_id] || []).push(r.views_total);
  for (const k of Object.keys(med)) med[k] = median(med[k]);
  const bsky = await bskyPosts(store, Date.parse(since), now);
  return [
    ...bsky.map((p) => ({ src: p.src, who: p.who, country: p.country || null, text: p.text, url: p.url, created_time: p.created_time, likes: p.likes, comments: p.comments, lang: p.lang, x: p.x, platform: 'bluesky' })),
    ...oncePerLink(cgo.filter((r) => r.created_time >= since)).map((r) => ({ src: 'citizengo', who: r.page_name, text: r.message, url: r.permalink_url, created_time: r.created_time, views: r.views_total, lang: langOf(r.message), x: med[r.page_id] ? Math.round((r.views_total / med[r.page_id]) * 10) / 10 : null })),
    ...(peers || []).map((r) => ({ src: r.stance === 'opponent' ? 'opponents' : 'allies', who: r.label || `@${r.username}`, country: r.country || null, text: r.caption, url: r.permalink, created_time: r.timestamp, likes: r.like_count, comments: r.comments_count, lang: langOf(r.caption), x: r.vs_median == null ? null : Number(r.vs_median) })),
  ];
}

// What each watched post gained (likes + comments) between its last two daily
// reads: the "still moving" signal on Rising now. Missing when only one read.
async function addDayGain(store, posts) {
  const rows = posts.length && store.peerDayMetrics ? await store.peerDayMetrics(posts.map((p) => p.media_id).filter(Boolean)).catch(() => []) : [];
  const by = {};
  for (const r of rows) (by[r.media_id] = by[r.media_id] || []).push((Number(r.like_count) || 0) + (Number(r.comments_count) || 0));
  for (const p of posts) {
    const l = by[p.media_id];
    if (l && l.length >= 2) p.gain_day = Math.max(0, l[l.length - 1] - l[l.length - 2]);
    delete p.media_id;
  }
}

// "Already reworked by": Plan requests (any team, last 60 days) that name the
// post's link, as team and status only.
async function markReworked(store, ctx, posts) {
  if (!posts.length || !store.engineRequests) return;
  const from = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
  const reqs = await store.engineRequests({ team_ids: ctx.teams.map((t) => t.id), from }).catch(() => []);
  for (const p of posts) {
    if (!p.url) continue;
    const hits = reqs.filter((r) => String(r.angle || '').includes(p.url));
    if (hits.length) p.reworked = hits.map((r) => { const t = teamById(ctx, r.team_id) || {}; return { team: r.team_id, name: t.name || r.team_id, flag: t.flag || '', status: r.status, post_id: r.post_id || null }; });
  }
}

// Topics: hashtags, links and names used by two or more of the posts shown.
function topicsOf(posts) {
  const by = {};
  for (const p of posts || []) for (const k of storyKeys(p.text)) (by[k] = by[k] || []).push(p);
  return Object.entries(by).map(([key, list]) => ({ key: key.replace(/^link:/, ''), kind: key.startsWith('#') ? 'hashtag' : key.startsWith('link:') ? 'link' : 'story', posts: list.length, accounts: new Set(list.map((p) => p.handle || p.who)).size, best_x: Math.max(...list.map((p) => Number(p.x) || 0)) }))
    .filter((t) => t.posts >= 2 && t.accounts >= 2).sort((a, b) => b.accounts - a.accounts || b.posts - a.posts).slice(0, 15);
}

// Facebook page for a team's Analytics: the best post, formats compared and
// the best hours to post (in the team's own time zone), from the window's posts. Medians, not
// averages, so one viral post doesn't make a format look better than it is.
const FORMAT_NAMES = { photo: 'Photo', video: 'Video', link: 'Link', album: 'Album', status: 'Text', share: 'Shared', event: 'Event' };
function fbFormat(r) {
  const t = String(r.media_type || r.status_type || '').toLowerCase();
  if (/reel/.test(t) || r.video_avg_seconds_watched != null) return 'Reel';
  for (const [k, v] of Object.entries(FORMAT_NAMES)) if (t.includes(k)) return v;
  return t ? t[0].toUpperCase() + t.slice(1) : 'Other';
}
// A time's hour and weekday in a team's time zone (UK by default).
function hourIn(iso, tz = E.DEFAULT_TZ) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false, weekday: 'short' }).formatToParts(new Date(iso));
  const g = (k) => (parts.find((p) => p.type === k) || {}).value;
  const weekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(g('weekday'));
  return { hour: Number(g('hour')) % 24, weekday, weekend: weekday >= 5 };
}
function facebookDetail(rows, med, tz) {
  const scored = rows.filter((r) => typeof r.views_total === 'number');
  if (!scored.length) return { posts: 0, formats: [], hours: [], best: null };
  const best = scored.slice().sort((a, b) => b.views_total - a.views_total)[0];
  const group = (keyOf) => { const g = {}; for (const r of scored) (g[keyOf(r)] = g[keyOf(r)] || []).push(r); return g; };
  const formats = Object.entries(group(fbFormat)).map(([format, list]) => ({
    format, posts: list.length, median_views: Math.round(median(list.map((r) => r.views_total))),
    median_rate: median(list.map((r) => r.engagement_rate)), median_beyond_pct: median(list.map((r) => r.beyond_followers_pct)), median_shares: median(list.map((r) => r.shares_total)),
  })).sort((a, b) => b.median_views - a.median_views);
  const slot = (r) => { const h = hourIn(r.created_time, tz); const b = Math.floor(h.hour / 3) * 3; return `${h.weekend ? 'Weekend' : 'Weekday'} ${String(b).padStart(2, '0')}:00–${String(b + 3).padStart(2, '0')}:00`; };
  const hours = Object.entries(group(slot)).filter(([, list]) => list.length >= 2).map(([when, list]) => ({ when, posts: list.length, median_views: Math.round(median(list.map((r) => r.views_total))) }))
    .sort((a, b) => b.median_views - a.median_views).slice(0, 6);
  const ranked = scored.slice().sort((a, b) => b.views_total - a.views_total).slice(0, 200).map((r, i) => ({
    rank: i + 1, page: r.page_name, text: String(r.message || '').slice(0, 140), url: r.permalink_url, created_time: r.created_time, format: fbFormat(r), lang: langOf(r.message),
    views: r.views_total, engagements: r.engagement_total, rate: r.engagement_rate, beyond_pct: r.beyond_followers_pct, shares: r.shares_total,
    x_median: med[r.page_id] ? Math.round((r.views_total / med[r.page_id]) * 10) / 10 : null,
  }));
  return {
    posts: scored.length, formats, hours, ranked,
    views: sumOf(scored.map((r) => r.views_total)), post_engagements: sumOf(scored.map((r) => r.engagement_total)),
    median_engagements: median(scored.map((r) => r.engagement_total)), median_rate: median(scored.map((r) => r.engagement_rate)),
    best: { page: best.page_name, text: String(best.message || '').slice(0, 200), url: best.permalink_url, created_time: best.created_time, views: best.views_total, beyond_pct: best.beyond_followers_pct, shares: best.shares_total, x_median: med[best.page_id] ? Math.round((best.views_total / med[best.page_id]) * 10) / 10 : null },
  };
}

// Signatures from social for a team's Analytics: the Looker pull (nightly on
// the Mini) joined to each post's tracked links by campaign code, for posts
// that went out in the window, plus the reply and DM links (by marker).
// Signatures count from the code's whole life, not only the window.
async function signaturesFor(store, teamId, days, now = Date.now(), { posts: given = null } = {}) {
  const since = new Date(now - days * 864e5).toISOString(), until = new Date(now).toISOString();
  const at = (p) => (p.doc && p.doc.posted && p.doc.posted.at ? p.doc.posted.at : p.post_at || '');
  const posts = (given || await store.enginePosts({ team_ids: [teamId], statuses: ['posted', 'scheduled'], limit: 500 }))
    .filter((p) => at(p) >= since && at(p) < until);
  const codeOf = {};
  for (const p of posts) for (const [plat, l] of Object.entries((p.doc && p.doc.links) || {})) if (l && l.campaign) codeOf[String(l.campaign).toLowerCase()] = { post: p, plat };
  const rows = await store.engineSignatures({ codes: Object.keys(codeOf), markers: true });
  const per = {};
  const marks = { DM: 0, RE: 0, ADM: 0, ARE: 0 };
  let pulled = null;
  for (const r of rows) {
    pulled = !pulled || r.pulled_at > pulled ? r.pulled_at : pulled;
    const hit = codeOf[r.campaign_code];
    if (hit) {
      const k = hit.post.id;
      const e = per[k] = per[k] || blankSig(hit.post);
      e.signatures += Number(r.signatures) || 0; e.new_members += Number(r.new_members) || 0;
      e.by_platform[hit.plat] = (e.by_platform[hit.plat] || 0) + (Number(r.signatures) || 0);
    }
    const m = String(r.campaign_code).match(/^[^-]+-[^-]+-(dm|re|adm|are)_/);
    if (m) marks[m[1].toUpperCase()] += Number(r.signatures) || 0;
  }
  const list = Object.values(per).sort((a, b) => b.signatures - a.signatures);
  // Every post with a tracked link, signatures or not, for Campaigns.
  const linked = {};
  for (const x of Object.values(codeOf)) linked[x.post.id] = per[x.post.id] || blankSig(x.post);
  return {
    total: list.reduce((n, p) => n + p.signatures, 0), new_members: list.reduce((n, p) => n + p.new_members, 0),
    posts_with_links: new Set(Object.values(codeOf).map((x) => x.post.id)).size, posts: list.slice(0, 30), linked: Object.values(linked), replies_and_dms: marks, pulled_at: pulled,
  };
}
function blankSig(post) {
  const doc = post.doc || {};
  return { id: post.id, title: post.title, posted_at: (doc.posted && doc.posted.at) || post.post_at, signatures: 0, new_members: 0, by_platform: {},
    action_url: (doc.action && doc.action.url) || null, action_title: (doc.action && doc.action.title) || null, urls: E.liveLinks(doc).map((l) => l.url) };
}

// The Inbox's own figures for a team's Analytics (Phase 2): what came in, how
// much we answered and how fast, and what was hidden or deleted, in the window.
async function inboxFigures(store, teamId, days, now = Date.now()) {
  const since = new Date(now - days * 864e5).toISOString();
  const [items, actions] = await Promise.all([
    store.engineInbox({ team_ids: [teamId], since, limit: 1000 }),
    store.engineInboxActions({ team_ids: [teamId], statuses: ['done'], limit: 1000 }),
  ]);
  const theirs = items.filter((i) => !i.from_us);
  const answered = theirs.filter((i) => i.replied_at);
  const mins = answered.map((i) => (Date.parse(i.replied_at) - Date.parse(i.created_at)) / 60000).filter((m) => m >= 0);
  const recent = actions.filter((a) => a.created_at >= since);
  const count = (pred) => recent.filter(pred).length;
  return {
    comments: theirs.filter((i) => i.kind === 'comment').length, messages: theirs.filter((i) => i.kind === 'message').length,
    answered: answered.length, answered_pct: theirs.length ? Math.round((100 * answered.length) / theirs.length) : null,
    median_reply_minutes: mins.length ? Math.round(median(mins)) : null,
    replies: count((a) => a.action === 'reply'), private_replies: count((a) => a.action === 'private_reply'),
    hidden: count((a) => a.action === 'hide' && !(a.detail && a.detail.auto)), auto_hidden: count((a) => a.action === 'hide' && a.detail && a.detail.auto),
    deleted: count((a) => a.action === 'delete'), on_ads: theirs.filter((i) => i.is_ad).length,
    // Phase 2: comment-to-DM links sent by automations, and tracked links in
    // replies and DMs (Copilot or the long fallback). Clicks need click data
    // from the shortener, not collected yet.
    automation_dms: count((a) => a.action === 'private_reply' && a.detail && a.detail.automation_id),
    automation_replies: count((a) => a.action === 'reply' && a.detail && a.detail.automation_id),
    tracked_links: recent.reduce((n, a) => n + ((a.detail && a.detail.links) || []).length, 0),
    tracked_links_long: recent.reduce((n, a) => n + ((a.detail && a.detail.links) || []).filter((l) => l.via === 'long').length, 0),
    link_clicks: null,
    capped: items.length >= 1000,
  };
}

// Convergence: the same hashtag, link or named story (two capitalised words
// together, e.g. "Prince Alois") used by at least CONVERGE_MIN watched accounts
// within 48 hours. Plain text matching, no paid AI.
const CONVERGE_MIN = 3, CONVERGE_MS = 48 * 3600_000;
const STOP_NAMES = new Set(['the', 'this', 'that', 'our', 'we', 'you', 'they', 'it', 'in', 'on', 'at', 'for', 'and', 'but', 'if', 'a', 'an', 'is', 'are', 'please', 'join', 'link', 'bio', 'click', 'read', 'watch', 'today', 'tonight', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
function storyKeys(text) {
  const t = String(text || '');
  const keys = new Set();
  for (const h of t.match(/#[\p{L}\p{N}_]{3,}/gu) || []) keys.add(h.toLowerCase());
  for (const u of t.match(/\bhttps?:\/\/[^\s)]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s)]+/gi) || []) keys.add(`link:${u.replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase()}`);
  const words = t.split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
  for (let i = 0; i + 1 < words.length; i++) {
    const [a, b] = [words[i], words[i + 1]];
    if (/^\p{Lu}[\p{Ll}'-]+$/u.test(a) && /^\p{Lu}[\p{Ll}'-]+$/u.test(b) && !STOP_NAMES.has(a.toLowerCase()) && !STOP_NAMES.has(b.toLowerCase())) keys.add(`${a} ${b}`);
  }
  return [...keys];
}
// rows: { who, handle, text, url, created_time }. Returns stories used by
// CONVERGE_MIN+ different accounts within 48 hours, most accounts first.
function convergence(rows, now = Date.now(), { min = CONVERGE_MIN, ms = CONVERGE_MS } = {}) {
  const by = {};
  for (const r of rows) {
    const at = Date.parse(r.created_time);
    if (!(at >= now - ms)) continue;
    for (const k of storyKeys(r.text)) (by[k] = by[k] || []).push(r);
  }
  const out = [];
  for (const [key, list] of Object.entries(by)) {
    const accounts = [...new Set(list.map((r) => r.handle || r.who))];
    if (accounts.length < min) continue;
    out.push({ key: key.replace(/^link:/, ''), kind: key.startsWith('#') ? 'hashtag' : key.startsWith('link:') ? 'link' : 'story', accounts: accounts.length,
      posts: list.sort((a, b) => String(a.created_time).localeCompare(String(b.created_time))).map((r) => ({ who: r.who, url: r.url, created_time: r.created_time, x: r.x })) });
  }
  // A story and its hashtag often name the same thing; keep the biggest per set of accounts.
  const seen = new Set();
  return out.sort((a, b) => b.accounts - a.accounts || b.posts.length - a.posts.length).filter((c) => { const sig = [...new Set(c.posts.map((p) => p.who))].sort().join('|'); if (seen.has(sig)) return false; seen.add(sig); return true; }).slice(0, 10);
}

// Convergence "building": a story one account has posted twice, or that two
// accounts share, in 48 hours: not an alert yet (that takes CONVERGE_MIN).
function convergenceBuilding(rows, converging = [], now = Date.now(), { min = CONVERGE_MIN, ms = CONVERGE_MS } = {}) {
  const done = new Set(converging.map((c) => c.key));
  const seen = new Set();
  const by = {};
  for (const r of rows) { if (!(Date.parse(r.created_time) >= now - ms)) continue; for (const k of storyKeys(r.text)) (by[k] = by[k] || []).push(r); }
  return Object.entries(by).map(([key, list]) => ({ key: key.replace(/^link:/, ''), raw: key, accounts: [...new Set(list.map((r) => r.handle || r.who))], list }))
    .filter((b) => !done.has(b.key) && b.accounts.length < min && (b.accounts.length === 2 || b.list.length >= 2))
    .sort((a, b) => b.accounts.length - a.accounts.length || b.list.length - a.list.length)
    .filter((b) => { const sig = b.list.map((r) => `${r.handle || r.who}@${r.created_time}`).sort().join('|'); if (seen.has(sig)) return false; seen.add(sig); return true; }).slice(0, 8)
    .map((b) => ({ key: b.key, kind: b.raw.startsWith('#') ? 'hashtag' : b.raw.startsWith('link:') ? 'link' : 'story', accounts: b.accounts.length, posts: b.list.map((r) => ({ who: r.who, url: r.url, created_time: r.created_time })), needs: min - b.accounts.length }));
}

const WEEKS = 12;
function weekStart(d) { const t = new Date(`${d}T00:00:00Z`); const wd = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - wd); return t.toISOString().slice(0, 10); }
async function weeklyTrend(store, { pagesAll, inScope, scope, now = Date.now() }) {
  // The last 12 COMPLETE weeks: a week still in progress would read as a collapse.
  const first = weekStart(new Date(now - WEEKS * 7 * 864e5).toISOString().slice(0, 10));
  const weeks = Array.from({ length: WEEKS }, (_, i) => new Date(Date.parse(`${first}T00:00:00Z`) + i * 7 * 864e5).toISOString().slice(0, 10));
  const rows = (await store.pageGrowth({ since: first })) || [];
  const cell = () => ({ reach: null, net: null, engagements: null });
  const add = (a, v) => (typeof v === 'number' ? (a || 0) + v : a);
  const by = {};
  for (const r of rows) {
    const w = weekStart(String(r.metric_date).slice(0, 10)), i = weeks.indexOf(w);
    if (i < 0) continue;
    const s = by[r.page_id] || (by[r.page_id] = weeks.map(cell));
    const c = s[i];
    c.reach = add(c.reach, r.media_view_unique); c.engagements = add(c.engagements, r.post_engagements);
    if (typeof r.daily_follows === 'number' || typeof r.daily_unfollows === 'number') c.net = (c.net || 0) + (r.daily_follows || 0) - (r.daily_unfollows || 0);
  }
  const name = Object.fromEntries(pagesAll.map((p) => [p.page_id, p.name]));
  const cgo = pagesAll.filter((p) => IS_CGO.test(p.name || '') && by[p.page_id]).map((p) => p.page_id);
  const metric = (ids, k) => weeks.map((_, i) => median(ids.map((id) => by[id][i][k])));
  const total = (id) => by[id].reduce((n, c) => n + (c.reach || 0), 0);
  const mine = pagesAll.filter((p) => inScope(p) && by[p.page_id]).map((p) => p.page_id).sort((a, b) => total(b) - total(a)).slice(0, 4);
  return {
    weeks,
    series: mine.map((id) => ({ name: name[id], reach: by[id].map((c) => c.reach), net: by[id].map((c) => c.net), engagements: by[id].map((c) => c.engagements) })),
    median: { name: 'CitizenGO median Page', reach: metric(cgo, 'reach'), net: metric(cgo, 'net'), engagements: metric(cgo, 'engagements') },
  };
}

// Reels and videos [1 Nov]: a published page can't reach Storage, so the desk
// sends the file here in pieces (action part), then asks for them to be
// checked (action done), which returns what goes in the post's final snapshot.
// The publisher on the Mini joins the pieces and uploads to Meta itself.
const VIDEO_PART_MAX = 2.5 * 1024 * 1024;
const VIDEO_MAX_BYTES = 250 * 1024 * 1024;
const VIDEO_MAX_PARTS = 128;
const VIDEO_TYPES = ['video/mp4', 'video/quicktime'];
async function engineVideo(store, args, { who }) {
  const ctx = await context(store, who);
  const post = await editablePost(store, ctx, args.id);
  if (['posted', 'rejected', 'archived'].includes(post.status)) return json({ ok: false, error: `A ${post.status} post can't take a new video.` });
  const upload = String(args.upload || '');
  if (!/^[a-z0-9]{8,32}$/.test(upload)) return json({ ok: false, error: 'upload must be 8-32 lowercase letters and digits.' });
  const prefix = `${post.team_id}/${String(post.id).replace(/[^a-z0-9-]/gi, '-')}/video-${upload}`;
  if (args.action === 'part') {
    const index = Number(args.index);
    if (!Number.isInteger(index) || index < 0 || index >= VIDEO_MAX_PARTS) return json({ ok: false, error: `A video is at most ${VIDEO_MAX_PARTS} pieces.` });
    const buf = Buffer.from(String(args.data || ''), 'base64');
    if (!buf.length) return json({ ok: false, error: 'No data received.' });
    if (buf.length > VIDEO_PART_MAX) return json({ ok: false, error: 'Each piece is at most 2.5 MB.' });
    await store.engineMediaUpload(`${prefix}/${String(index).padStart(3, '0')}.part`, buf, 'application/octet-stream');
    return json({ ok: true, index, bytes: buf.length });
  }
  if (args.action === 'done') {
    const parts = Number(args.parts), size = Number(args.size);
    const mime = String(args.mime || '');
    if (!VIDEO_TYPES.includes(mime)) return json({ ok: false, error: 'Videos must be MP4 or MOV.' });
    if (!/^[a-f0-9]{64}$/.test(String(args.sha256 || ''))) return json({ ok: false, error: 'sha256 must be the file\'s SHA-256 in hex.' });
    if (!(size > 0 && size <= VIDEO_MAX_BYTES)) return json({ ok: false, error: 'A video is at most 250 MB.' });
    if (!Number.isInteger(parts) || parts < 1 || parts > VIDEO_MAX_PARTS) return json({ ok: false, error: 'Wrong number of pieces.' });
    const have = await store.engineMediaList(prefix);
    const want = Array.from({ length: parts }, (_, i) => `${String(i).padStart(3, '0')}.part`);
    const missing = want.filter((n) => !have.some((h) => h.name === n));
    if (missing.length) return json({ ok: false, error: `${missing.length} piece${missing.length === 1 ? ' is' : 's are'} missing; send ${missing.length === 1 ? 'it' : 'them'} again.`, missing: missing.map((n) => Number(n.slice(0, 3))) });
    const total = have.filter((h) => want.includes(h.name)).reduce((n, h) => n + h.size, 0);
    if (total !== size) return json({ ok: false, error: `The pieces add up to ${total} bytes, not ${size}. Upload the video again.` });
    const video = { prefix, parts, size, sha256: String(args.sha256), mime, name: String(args.name || '').slice(0, 120) };
    await store.engineEvent({ post_id: post.id, team_id: post.team_id, who, action: 'video', detail: { size, parts } });
    return json({ ok: true, video });
  }
  return json({ ok: false, error: 'action is part or done.' });
}

// A signed link (1 hour) to a video preview stored for a post you can see in
// the desk (collector/video-preview.js puts them in the post's own folder).
async function enginePreview(store, args, { who }) {
  const ctx = await context(store, who);
  // Tools › Clip a video: a team's own clips, cut on the Mini into <team>/clips/<id>/.
  if (args.clip) {
    const team = String(args.team || '');
    if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
    const prefix = `${team}/clips/${String(args.clip).replace(/[^a-z0-9-]/gi, '-')}/`;
    const p = String(args.path || '');
    if (!p.startsWith(prefix) || p.includes('..') || !/\.mp4$/.test(p)) return json({ ok: false, error: 'That file is not part of this clip.' });
    const url = await store.engineMediaUrl(p, 3600);
    return url ? json({ ok: true, url, expires_in: 3600 }) : json({ ok: false, error: 'The clip could not be found.' });
  }
  const post = await editablePost(store, ctx, args.id);
  const prefix = `${post.team_id}/${String(post.id).replace(/[^a-z0-9-]/gi, '-')}/preview-`;
  const p = String(args.path || '');
  if (!p.startsWith(prefix) || p.includes('..') || !/\.mp4$/.test(p)) return json({ ok: false, error: 'That preview is not part of this post.' });
  const url = await store.engineMediaUrl(p, 3600);
  return url ? json({ ok: true, url, expires_in: 3600 }) : json({ ok: false, error: 'The preview could not be found.' });
}

// Preview links for planned posts [13 Nov 2026, Chris]: a read-only page for
// someone outside the desk to check one post before it goes out (lib/preview.js).
// action get (default) says whether one is live; create makes a new one (the old
// one stops); stop ends it. Only while the post is planned (hold or scheduled).
async function enginePreviewLink(store, args, { who }) {
  const ctx = await context(store, who);
  const post = await editablePost(store, ctx, args.id);
  const PV = require('../lib/preview');
  const D = require('../lib/desk');
  const id = String(post.id);
  const cur = (await D.pg('GET', `engine_desk_docs?select=data&collection=eq.previewLinks&id=eq.${encodeURIComponent(id)}`).catch(() => [])) || [];
  const link = cur[0] && cur[0].data;
  const base = 'https://meta-organic-reporting.vercel.app/preview/';
  const live = link && link.nonce && link.exp > Date.now() && !link.stopped;
  const planned = PV.PLANNED.has(post.status);
  const action = args.action || 'get';
  if (action === 'get') return json({ ok: true, planned, live: !!(live && planned), url: live && planned ? base + PV.tokenFor({ id, nonce: link.nonce, exp: link.exp }) : null, exp: live ? new Date(link.exp).toISOString() : null, by: live ? link.by : null });
  if (action === 'stop') {
    if (link) await D.docsPut('previewLinks', id, { ...link, stopped: true, stopped_by: who, stopped_at: new Date().toISOString() }, who, { engine: true });
    await store.engineEvent({ post_id: id, team_id: post.team_id, who, action: 'preview-link-stop', detail: {} });
    return json({ ok: true, live: false });
  }
  if (action !== 'create') return json({ ok: false, error: 'Use get, create or stop.' });
  if (!planned) return json({ ok: false, error: 'Preview links are for planned posts only: approve it or hand it off first.' });
  const nonce = PV.newNonce(), exp = Date.now() + PV.DAYS * 864e5;
  await D.docsPut('previewLinks', id, { team: post.team_id, post_id: id, nonce, exp, by: who, at: new Date().toISOString() }, who, { engine: true });
  await store.engineEvent({ post_id: id, team_id: post.team_id, who, action: 'preview-link', detail: { exp: new Date(exp).toISOString() } });
  return json({ ok: true, live: true, planned, url: base + PV.tokenFor({ id, nonce, exp }), exp: new Date(exp).toISOString(), by: who });
}

async function engineMedia(store, args, { who }) {
  const ctx = await context(store, who);
  const post = await editablePost(store, ctx, args.id);
  if (!['facebook', 'instagram', 'story', 'x'].includes(args.platform)) return json({ ok: false, error: 'Images are stored for Facebook, Instagram, X or the Instagram Story.' });
  const index = Number(args.index || 0);
  if (!Number.isInteger(index) || index < 0 || index > 9) return json({ ok: false, error: 'Up to 10 images per post.' });
  const mime = String(args.mime || '');
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png' }[mime];
  if (!ext) return json({ ok: false, error: 'Images must be JPEG or PNG.' });
  const buf = Buffer.from(String(args.data || ''), 'base64');
  if (!buf.length) return json({ ok: false, error: 'No image received.' });
  if (buf.length > MEDIA_MAX_BYTES) return json({ ok: false, error: 'That image is over 3 MB.' });
  const magic = ext === 'jpg' ? buf[0] === 0xff && buf[1] === 0xd8 : buf.slice(0, 4).toString('hex') === '89504e47';
  if (!magic) return json({ ok: false, error: `That isn't a ${ext.toUpperCase()} image.` });
  const hash = require('crypto').createHash('sha256').update(buf).digest('hex').slice(0, 12);
  const safeId = String(post.id).replace(/[^a-z0-9-]/gi, '-');
  const path = `${post.team_id}/${safeId}/${args.platform}-${index}-${hash}.${ext}`;
  await store.engineMediaUpload(path, buf, mime);
  return json({ ok: true, path, bytes: buf.length });
}

// Slice 2: the "Connect Facebook" link for the signed-in person. The link
// names them, lasts ten minutes, and starts api/fb/authorize.js.
async function engineConnect(store, args, { who }) {
  await context(store, who);
  const fbflow = require('../lib/fbflow');
  const cfg = fbflow.config();
  if (!cfg.ok) return json({ ok: false, configured: false, error: 'Connecting Facebook is not switched on yet.' });
  const origin = String(process.env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');
  if (!origin) return json({ ok: false, configured: false, error: 'Connecting Facebook is not switched on yet.' });
  return json({ ok: true, configured: true, url: `${origin}/api/fb/authorize?t=${encodeURIComponent(fbflow.signLink(cfg.secret, who))}`, expires_in: 600 });
}

// The bell [Priority One 21A, chosen 3 Nov]: what needs this person, inside
// the desk only (no email, phone or Slack). Built from what is already stored:
// Inbox items assigned to them, teammates' actions waiting for their check
// (admins), their own checked, sent back or failed actions, their posts
// approved, sent back or rejected by someone else, publishing failures on posts
// they made or approved, and their Facebook connection running out (20C:
// Meta asks people to sign in again every 90 days, counted from Connect).
const CONNECT_DAYS = 90;
async function engineBell(store, args, { who }) {
  const ctx = await context(store, who);
  const team = String(args.team || '');
  if (!E.canEditTeam(ctx, team)) throw err('You are not in that team.', 'ENGINE_NOT_MEMBER');
  const now = Date.now(), since = new Date(now - 7 * 864e5).toISOString();
  const me = String(who).toLowerCase(), isMe = (x) => String(x || '').toLowerCase() === me;
  const safe = (p) => Promise.resolve(p).catch(() => []);
  const [open, acts, posts, conns, prefs] = await Promise.all([
    safe(store.engineInbox({ team_ids: [team], statuses: ['open'], limit: 500 })),
    safe(store.engineInboxActions({ team_ids: [team], limit: 300 })),
    safe(store.enginePosts({ team_ids: [team], limit: 300 })),
    store.engineMyConnections ? safe(store.engineMyConnections(who)) : [],
    store.enginePrefs ? Promise.resolve(store.enginePrefs(who)).catch(() => ({})) : {},
  ]);
  const out = [];
  const add = (o) => { if (o.at && o.at >= since) out.push(o); };
  const quote = (t) => `“${String(t || 'a post').replace(/\s+/g, ' ').trim().slice(0, 70)}”`;
  for (const i of open || []) if (isMe(i.assigned_to)) add({ id: `as:${i.id}`, kind: 'assigned', at: i.updated_at || i.created_at, text: `${i.author_name || 'Someone'}'s ${i.kind === 'message' ? 'message' : 'comment'} was assigned to you`, go: 'inbox:mine', ref: i.id });
  const ACT = { reply: 'reply', private_reply: 'private reply', hide: 'hide', unhide: 'unhide', delete: 'delete', ban: 'ban', like: 'like' };
  if (isChecker(ctx, team)) for (const a of acts || []) if (a.status === 'check' && !isMe(a.by)) add({ id: `ck:${a.id}`, kind: 'check', at: a.created_at, text: `${a.by} asked you to check a ${ACT[a.action] || a.action}`, go: 'inbox:check', ref: a.item_id });
  for (const a of acts || []) {
    if (!isMe(a.by)) continue;
    const d = a.detail || {}, what = ACT[a.action] || a.action;
    if (a.status === 'cancelled' && d.sent_back) add({ id: `sb:${a.id}`, kind: 'sent_back', at: a.done_at || a.created_at, text: `${d.checked_by || 'An admin'} sent back your ${what}${d.note ? `: ${String(d.note).slice(0, 120)}` : ''}`, go: 'inbox:inbox', ref: a.item_id });
    else if (a.status === 'failed') add({ id: `fa:${a.id}`, kind: 'failed', at: a.done_at || a.created_at, text: `Your ${what} didn't go through${a.result && a.result.error ? `: ${String(a.result.error).slice(0, 120)}` : ''}`, go: 'inbox:inbox', ref: a.item_id });
    else if (d.checked_by && ['queued', 'running', 'done'].includes(a.status)) add({ id: `ok:${a.id}`, kind: 'approved', at: d.checked_at || a.done_at || a.created_at, text: `${d.checked_by} approved your ${what}`, go: 'inbox:inbox', ref: a.item_id });
  }
  const teamRow = ctx.teams.find((t) => t.id === team) || {};
  const accName = (k) => { const a = (teamRow.accounts || []).find((x) => x.key === k); return a ? `${a.name || k} ${a.platform === 'instagram' ? 'Instagram' : a.platform === 'facebook' ? 'Facebook' : a.platform || ''}`.trim() : k; };
  const VERB = { scheduled: 'approved', hold: 'approved (on hold)', changes: 'sent back', rejected: 'rejected' };
  for (const p of posts || []) {
    const doc = p.doc || {}, r = doc.review || {};
    const mine = isMe(p.created_by) || isMe(doc.own && doc.own.who);
    if (mine && VERB[p.status] && r.by && !isMe(r.by)) add({ id: `pv:${p.id}:${r.at}`, kind: p.status === 'scheduled' || p.status === 'hold' ? 'approved' : 'sent_back', at: r.at, text: `${r.by} ${VERB[p.status]} ${quote(p.title || doc.title)}${r.note ? `: ${String(r.note).slice(0, 120)}` : ''}`, go: 'post', ref: p.id });
    if (mine || isMe(r.by)) for (const [slot, e] of Object.entries(doc.publishErrors || {})) if (e && e.at) add({ id: `pf:${p.id}:${slot}:${e.at}`, kind: 'failed', at: e.at, text: `Post failed: ${quote(p.title || doc.title)} on ${accName(slot)}${e.message ? `. ${String(e.message).slice(0, 160)}` : ''}`, go: 'post', ref: p.id });
  }
  const connections = (conns || []).filter((c) => c.connected_at).map((c) => {
    const ends = Date.parse(c.connected_at) + CONNECT_DAYS * 864e5;
    return { account_key: c.account_key, connected_at: c.connected_at, ends_at: new Date(ends).toISOString(), days_left: Math.ceil((ends - now) / 864e5) };
  }).sort((a, b) => a.days_left - b.days_left);
  const ending = connections.filter((c) => c.days_left <= 7);
  if (ending.length) {
    const c = ending[0];
    out.push({ id: `cn:${c.ends_at.slice(0, 10)}:${c.days_left <= 1 ? 1 : c.days_left <= 3 ? 3 : 7}`, kind: 'connection', at: new Date(Math.min(now, Date.parse(c.ends_at) - Math.max(0, c.days_left) * 864e5)).toISOString(), text: c.days_left > 0 ? `Your Facebook connection ends in ${c.days_left} day${c.days_left === 1 ? '' : 's'} (${ending.length} account${ending.length === 1 ? '' : 's'}). Renew it so scheduled posts keep going out.` : 'Your Facebook connection has ended. Renew it so scheduled posts go out.', go: 'renew' });
  }
  // 40A + 40C (4 Nov): problem reports. Chris sees new ones; whoever sent one sees when it's fixed.
  const reps = await reportsAll(store).catch(() => []);
  for (const r of reps) {
    if (ctx.maintainer && r.status === 'open' && !isMe(r.by)) add({ id: `rp:${r.id}`, kind: 'report', at: r.at, text: `${r.by} reported a problem${r.page ? ` on ${r.page}` : ''}: ${quote(r.text)}`, go: 'reports', ref: r.id });
    if (isMe(r.by) && r.status === 'fixed' && r.fixed_at) add({ id: `rf:${r.id}`, kind: 'fixed', at: r.fixed_at, text: `${r.fixed_by || 'Chris'} fixed the problem you reported: ${quote(r.text)}${r.reply ? ` · ${String(r.reply).slice(0, 120)}` : ''}`, go: 'reports', ref: r.id });
  }
  // A2 (Chris, 22 Nov 2026): Listening's big ones, from the team's cached Today
  // view (warmed nightly and whenever someone opens Listening): converging
  // pushes, opponent ad bursts and opponent posts at 5x their normal. In the desk only.
  const today = store.engineCacheGet ? await store.engineCacheGet(`listening:today:v2:${team}`).catch(() => null) : null;
  for (const s of ((today && today.value && today.value.signals) || [])) {
    if (!['converging', 'ad_burst', 'opp_post'].includes(s.kind)) continue;
    if (s.kind === 'converging' && s.side !== 'opponents' && !(s.agree || []).length) continue;
    const at = s.at && Date.parse(s.at) <= now ? s.at : today.computed_at;
    add({ id: `ls:${s.id}`.slice(0, 200), kind: 'listen', at, text: s.kind === 'ad_burst' ? `Ad burst: ${s.title}` : s.kind === 'converging' ? `Converging: ${s.title}` : `Opponent post at ${(s.post && s.post.x) || ''}× normal: ${s.title}`, go: 'listening:rising', ref: s.id });
  }
  // F4 (Chris, 22 Nov 2026): once a month, for maintainers, the watched
  // accounts that need a look (from the nightly-warmed account check).
  if (ctx.maintainer && store.engineCacheGet) {
    const hc = await store.engineCacheGet('listening:handles:v1').catch(() => null);
    const v = hc && hc.value, month = new Date(now).toISOString().slice(0, 7);
    if (v && (v.problems || []).length && String(hc.computed_at || '').slice(0, 7) === month) {
      // Dated the 1st and kept all month (not only the bell's 7 days), so it rings once a month.
      out.push({ id: `lh:${month}`, kind: 'listen', at: `${month}-01T00:00:00.000Z`, text: `Monthly account check: ${v.problems.length} watched account${v.problems.length === 1 ? '' : 's'} to look at (${v.problems.slice(0, 3).map((p) => '@' + p.username).join(', ')}${v.problems.length > 3 ? '…' : ''})`, go: 'settings:listen', ref: month });
    }
  }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return json({ team, items: out.slice(0, 50), seen: (prefs && prefs.bell_seen) || null, connections });
}

// 40A + 40C (Chris, 4 Nov): "Report a problem" from the Help menu or a page's
// "?". Text and the page it came from only (no screenshots: an Inbox
// screenshot shows the public's comments). Only maintainers (Chris) see every
// report; people see their own. Deleted 30 days after it's marked fixed.
const REPORT_KEEP_DAYS = 30, REPORT_MAX_DAY = 20;
async function reportsAll(store) {
  if (store.reportsList) return store.reportsList();
  const D = require('../lib/desk');
  const cut = new Date(Date.now() - REPORT_KEEP_DAYS * 864e5).toISOString();
  try { await D.pg('DELETE', `engine_desk_docs?collection=eq.reports&data->>status=eq.fixed&data->>fixed_at=lt.${encodeURIComponent(cut)}`, undefined, 'return=minimal'); } catch (e) { /* sweep again next time */ }
  const rows = await D.docsList('reports', { limit: 500, engine: true });
  return rows.map((r) => ({ id: r.id, ...r.data }));
}
async function reportPut(store, id, doc, who) {
  if (store.reportsPut) return store.reportsPut(id, doc);
  return require('../lib/desk').docsPut('reports', id, doc, who, { engine: true });
}
async function engineReport(store, args, { who }) {
  const ctx = await context(store, who);
  if (!ctx.maintainer && !Object.keys(ctx.myTeams).length) throw err('Join a Content Engine team to use the desk.', 'ENGINE_NOT_MEMBER');
  const action = String(args.action || 'list');
  const all = (await reportsAll(store)).filter((r) => !(r.status === 'fixed' && Date.parse(r.fixed_at) < Date.now() - REPORT_KEEP_DAYS * 864e5));
  const mine = (r) => String(r.by || '').toLowerCase() === String(who).toLowerCase();
  if (action === 'send') {
    const text = String(args.text || '').trim().slice(0, 2000);
    if (text.length < 3) return json({ ok: false, error: 'Say what went wrong first.' });
    const team = args.team ? String(args.team) : null;
    if (team && !E.canEditTeam(ctx, team)) return json({ ok: false, error: 'You are not in that team.' });
    if (all.filter((r) => mine(r) && Date.parse(r.at) > Date.now() - 864e5).length >= REPORT_MAX_DAY) return json({ ok: false, error: 'That is a lot of reports today: tell Chris directly.' });
    const at = new Date().toISOString();
    const id = `r-${at.replace(/\D/g, '').slice(0, 14)}-${require('crypto').randomBytes(3).toString('hex')}`;
    const doc = { by: who, team, page: String(args.page || '').slice(0, 120) || null, text, at, status: 'open' };
    await reportPut(store, id, doc, who);
    return json({ ok: true, report: { id, ...doc } });
  }
  if (action === 'fix' || action === 'reopen') {
    if (!ctx.maintainer) return json({ ok: false, error: 'Only Chris can mark reports fixed.' });
    const r = all.find((x) => x.id === String(args.id || ''));
    if (!r) return json({ ok: false, error: 'No such report (fixed reports go after 30 days).' });
    const { id, ...rest } = r;
    const doc = action === 'fix' ? { ...rest, status: 'fixed', fixed_at: new Date().toISOString(), fixed_by: who, reply: args.reply ? String(args.reply).slice(0, 500) : null } : { ...rest, status: 'open', fixed_at: null, fixed_by: null, reply: null };
    await reportPut(store, id, doc, who);
    return json({ ok: true, report: { id, ...doc } });
  }
  const list = (ctx.maintainer ? all : all.filter(mine)).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 200);
  return json({ ok: true, maintainer: !!ctx.maintainer, reports: list, keep_days: REPORT_KEEP_DAYS });
}

const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const ENGINE_TOOLS = [
  { name: 'engine_report', description: 'Content Engine desk: report a problem with the desk (action send: text, page, team), list reports (Chris sees all, everyone else their own), or for Chris mark one fixed or open again (action fix / reopen: id, optional reply). Text only, no screenshots; deleted 30 days after it is fixed. Reports show in the desk bell, never by email or Slack.', inputSchema: obj({ action: { type: 'string', enum: ['send', 'list', 'fix', 'reopen'] }, text: { type: 'string' }, page: { type: 'string' }, team: { type: 'string' }, id: { type: 'string' }, reply: { type: 'string' } }), handler: engineReport },
  { name: 'engine_signups', description: 'Content Engine Reports › Sign-ups: petition sign-ups traced to each post on one team\'s own accounts over the last 7, 30 or 90 days (each day\'s signers from a platform go to the post of that link live that day), with sign-ups per 1,000 reached and which desk post each one was (by_post).', inputSchema: obj({ team: { type: 'string' }, days: { type: 'number' }, fresh: { type: 'boolean' } }, ['team']), handler: engineSignups },
  { name: 'engine_sources', description: 'Content Engine morning run: what to turn into posts and videos for one team. parliament: speeches on our issues from Westminster and Holyrood in the last days (default 3, up to 7) not yet used in a post (ref, who, party, title, quote, dated, place, areas); campaigns: the team\'s petitions by sign-ups from its posts (30 days); kits: campaign kits people asked for in Tools; listening; then_and_now (a speech beside the same member\'s earlier words), bills (Bills on our issues and their stage, for explainers), have_your_say (open consultations and calls for evidence), quiet_petitions (live petitions with no post for 14 days); video_limit and rules for using them.', inputSchema: obj({ team: { type: 'string' }, days: { type: 'number' } }, ['team']), handler: engineSources },
  { name: 'engine_me', description: 'Content Engine: who you are, your country teams and the accounts you can publish to. Used by the posts desk.', inputSchema: obj({}), handler: engineMe },
  { name: 'engine_posts', description: 'Content Engine: the posts in one of your teams (the desk), optionally by status (one, or several comma-separated: review, changes, hold, scheduled, posted, rejected, archived: rejected posts cleared from the desk bin). Each post comes with track (its Asana task, results check, posted time, stale flag and source); full: true returns each whole post instead.', inputSchema: obj({ team: { type: 'string' }, status: { type: 'string' }, full: { type: 'boolean' }, limit: { type: 'number' } }, ['team']), handler: enginePosts },
  { name: 'engine_post', description: 'Content Engine: one whole post from your teams.', inputSchema: obj({ id: { type: 'string' } }, ['id']), handler: enginePost },
  { name: 'engine_save', description: 'Content Engine: save changes to a post (text, graphic, first comment, where and when). patch merges into the post; version must be the one you read, or the save is refused as a conflict.', inputSchema: obj({ id: { type: 'string' }, version: { type: 'number' }, patch: { type: 'object' } }, ['id', 'version', 'patch']), handler: engineSave },
  { name: 'engine_pause', description: 'Content Engine Pause everything: hold every scheduled post at once (action pause: scope mine = every account you can post to, team = one of your teams (team), all = every account, admins only; a reason the team sees; optional hours, otherwise until someone resumes), or resume a pause (action resume: id). Nothing is deleted or changed: the publisher just waits.', inputSchema: obj({ action: { type: 'string', enum: ['pause', 'resume'] }, scope: { type: 'string', enum: ['mine', 'team', 'all'] }, team: { type: 'string' }, reason: { type: 'string' }, hours: { type: 'number' }, id: { type: 'number' } }, ['action']), handler: enginePause },
  { name: 'engine_video', description: 'Content Engine: send a Reel or video for a post you can edit, in pieces of up to 2.5 MB (action part: id, upload (8-32 lowercase letters and digits, the same for every piece), index from 0, data base64), then check them (action done: id, upload, parts, size, sha256 hex, mime video/mp4 or video/quicktime, optional name). done returns the video to save in the post\'s final snapshot. Up to 250 MB.', inputSchema: obj({ action: { type: 'string', enum: ['part', 'done'] }, id: { type: 'string' }, upload: { type: 'string' }, index: { type: 'number' }, data: { type: 'string' }, parts: { type: 'number' }, size: { type: 'number' }, sha256: { type: 'string' }, mime: { type: 'string', enum: ['video/mp4', 'video/quicktime'] }, name: { type: 'string' } }, ['action', 'id', 'upload']), handler: engineVideo },
  { name: 'engine_inbox', description: 'Content Engine Inbox: comments and DMs on one of your teams\' Facebook Pages and Instagram accounts, newest first (status open by default, or done, or all; optional platform facebook/instagram, kind comment/message, before an ISO time), each with its tone from its words (positive, negative, mixed, neutral; tone of the words, not whether they agree with us), with open counts, the open items\' tone, actions still in their undo window and pile-on alerts from the last 24 hours. thread returns one post\'s comments or one conversation, oldest first. q searches the words, the person\'s name and the post; accounts limits to some account keys; since an ISO time. Also lists actions waiting for a check (checks) and whether yours need one (me).', inputSchema: obj({ team: { type: 'string' }, status: { type: 'string', enum: ['open', 'done', 'all'] }, platform: { type: 'string', enum: ['facebook', 'instagram'] }, kind: { type: 'string', enum: ['comment', 'message', 'mention'] }, thread: { type: 'string' }, before: { type: 'string' }, since: { type: 'string' }, accounts: { type: 'array', items: { type: 'string' } }, q: { type: 'string' }, limit: { type: 'number' } }, ['team']), handler: engineInbox },
  { name: 'engine_inbox_act', description: 'Content Engine Inbox: act on a comment or message. done, reopen, assign (assign_to, or empty to unassign) and label (labels) apply at once. reply, private_reply (Facebook comments, within 7 days), like (Facebook only), hide, unhide, delete and ban / unban (block the author from the Facebook Page; threats can be hidden but not deleted) go to Meta from the Mini with your own Page token after 10 seconds, so they can be undone; message replies only within 24 hours of their last message. A public reply to a Facebook comment can carry one desk picture (attachment, kind image; no GIFs). If your actions need a check, they wait for a team admin instead (check). tone (positive, neutral, negative, mixed) fixes a wrong tone by hand.', inputSchema: obj({ id: { type: 'string' }, action: { type: 'string', enum: ['reply', 'private_reply', 'like', 'hide', 'unhide', 'delete', 'ban', 'unban', 'done', 'reopen', 'assign', 'label', 'tone'] }, text: { type: 'string' }, attachment: obj({ url: { type: 'string' }, kind: { type: 'string', enum: ['image'] } }, ['url']), assign_to: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } }, tone: { type: 'string', enum: ['positive', 'neutral', 'negative', 'mixed'] } }, ['id', 'action']), handler: engineInboxAct },
  { name: 'engine_inbox_check', description: 'Content Engine Inbox checks (team admins): approve or send back (decision approve / reject, optional note) a teammate\'s reply, hide, delete or ban waiting for a check (action_id from engine_inbox checks), or switch checks on or off for a teammate (person, needs_check).', inputSchema: obj({ team: { type: 'string' }, action_id: { type: 'number' }, decision: { type: 'string', enum: ['approve', 'reject'] }, note: { type: 'string' }, person: { type: 'string' }, needs_check: { type: 'boolean' } }, ['team']), handler: engineInboxCheck },
  { name: 'engine_inbox_post', description: "Content Engine Inbox: the post a conversation is on (thread_id from engine_inbox), with its newest nightly figures (reactions by type, shares, comments, views), the post's own tone and how many comments are open on it.", inputSchema: obj({ team: { type: 'string' }, thread_id: { type: 'string' } }, ['team', 'thread_id']), handler: engineInboxPost },
  { name: 'engine_inbox_similar', description: "Content Engine Inbox: up to three of the team's own past replies to comments like this one (id of an inbox item, or text), matched by shared words, best first. No AI.", inputSchema: obj({ team: { type: 'string' }, id: { type: 'string' }, text: { type: 'string' } }, ['team']), handler: engineInboxSimilar },
  { name: 'engine_benchmark', description: "Content Engine Analytics: your team's Instagram beside allied organisations' Instagram over the last days (7, 30 or 90; 30 by default): followers, posts, likes + comments, per post and each ally's best post. country: UK, US, IE... or all (default the team's country). Allies only.", inputSchema: obj({ team: { type: 'string' }, days: { type: 'number' }, country: { type: 'string' } }, ['team']), handler: engineBenchmark },
  { name: 'engine_house_rules', description: "Content Engine: read or save a team's house rules (voice, tone, audience, always, never, spelling and style, plus the rules teammates added, each marked for compose, inbox and/or the morning run): the team's saved copy over the built-in default, and prompt-ready text for: compose (default), inbox or morning.", inputSchema: obj({ team: { type: 'string' }, for: { type: 'string', enum: ['compose', 'inbox', 'morning'] }, set: { type: 'object', description: 'Save: { sections, rules } (anyone in the team)' }, reset: { type: 'boolean', description: 'Back to the built-in default' } }, ['team']), handler: engineHouseRules },
  { name: 'engine_bell', description: 'Content Engine: what needs you in one team (the desk bell): Inbox items assigned to you, teammates\' actions waiting for your check, your actions checked, sent back or failed, your posts approved or sent back, publishing failures, and your Facebook connection running out. Read state is engine_prefs bell_seen.', inputSchema: obj({ team: { type: 'string' } }, ['team']), handler: engineBell },
  { name: 'engine_prefs', description: 'Content Engine: your own desk settings and saved Inbox views. No set reads them; set merges keys (inbox_views, settings; null removes one).', inputSchema: obj({ set: { type: 'object' } }), handler: enginePrefsTool },
  { name: 'engine_inbox_undo', description: 'Content Engine Inbox: undo a reply, like, hide, unhide or delete you did while it is still in its window (action_id from engine_inbox_act), or a whole bulk action (action_ids from engine_inbox_bulk).', inputSchema: obj({ action_id: { type: 'number' }, action_ids: { type: 'array', items: { type: 'number' } } }), handler: engineInboxUndo },
  { name: 'engine_inbox_bulk', description: 'Content Engine Inbox bulk by topic: one action on up to 100 comments (ids): reply (texts: up to 5 wordings, rotated), like, hide, unhide, delete, done, reopen, assign (assign_to) or label (labels). Same rules as one at a time; refusals are listed. Facebook and Instagram actions wait 30 seconds so the whole batch can be undone with engine_inbox_undo action_ids.', inputSchema: obj({ ids: { type: 'array', items: { type: 'string' } }, action: { type: 'string', enum: ['reply', 'like', 'hide', 'unhide', 'delete', 'ban', 'done', 'reopen', 'assign', 'label'] }, text: { type: 'string' }, texts: { type: 'array', items: { type: 'string' } }, assign_to: { type: 'string' }, labels: { type: 'array', items: { type: 'string' } } }, ['ids', 'action']), handler: engineInboxBulk },
  { name: 'engine_inbox_person', description: 'Content Engine Inbox supporter history: one person\'s comments and messages on your team\'s accounts in the last 90 days (author_id from an inbox item), with counts (comments, messages, hidden, on ads), their labels, the most recent, what the team did about them before (handled, from the moderation log), and the team\'s tags on them. Pass tags (Regular supporter, Asks questions, Journalist, Politician, Organisation, Repeat abuse; empty to clear) to set them: fixed tags only, seen by this team, deleted 120 days after they were set.', inputSchema: obj({ team: { type: 'string' }, author_id: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } }, ['team', 'author_id']), handler: engineInboxPerson },
  { name: 'engine_inbox_posts', description: 'Content Engine Inbox by post: the last days\' comments (7 by default, up to 30) grouped by the post or ad they\'re on, with comment, open, hidden and our-reply counts and the comments\' tone (positive, negative, mixed, neutral), most open first; ads: true for ads only. Open one with engine_inbox thread.', inputSchema: obj({ team: { type: 'string' }, days: { type: 'number' }, ads: { type: 'boolean' } }, ['team']), handler: engineInboxPosts },
  { name: 'engine_inbox_rules', description: 'Content Engine Inbox auto-hide list for one of your teams: banned words, phrases, "any link that isn\'t ours" and the built-in scam phrases (listed), and whether you can change it (team admins).', inputSchema: obj({ team: { type: 'string' } }, ['team']), handler: engineInboxRules },
  { name: 'engine_inbox_rule', description: 'Content Engine Inbox: add to or remove from a team\'s auto-hide list (team admins). add: kind word (whole word), phrase (anywhere), links (any link that isn\'t citizengo.org or cgo.ac) or scams (the built-in scam phrases), with value for word and phrase. remove: id. New comments that match are hidden (never deleted) as you, and labelled auto-hidden.', inputSchema: obj({ action: { type: 'string', enum: ['add', 'remove'] }, team: { type: 'string' }, kind: { type: 'string', enum: ['word', 'phrase', 'links', 'scams'] }, value: { type: 'string' }, id: { type: 'number' } }, ['action', 'team']), handler: engineInboxRule },
  { name: 'engine_inbox_alert', description: 'Content Engine Inbox: mark a pile-on alert (from engine_inbox alerts) as seen, so it leaves the desk for everyone in the team.', inputSchema: obj({ team: { type: 'string' }, id: { type: 'number' } }, ['team', 'id']), handler: engineInboxAlert },
  { name: 'engine_access', description: "Content Engine Settings › Team and access for one of your teams: each person's role, initials (used in tracked links) and, per Facebook and Instagram account, whether they can post, reply and DM, and moderate (from their own Facebook connection, or set up by hand), plus Analytics per team. Team admins narrow access (action limit: who, account_key or '*' for Analytics, post / reply / moderate / analytics true or false; turning one back on only restores what Facebook already allows, it never widens). Anyone sets their own initials, admins anyone's (action initials: who, initials).", inputSchema: obj({ action: { type: 'string', enum: ['list', 'limit', 'initials'] }, team: { type: 'string' }, who: { type: 'string' }, account_key: { type: 'string' }, post: { type: 'boolean' }, reply: { type: 'boolean' }, moderate: { type: 'boolean' }, analytics: { type: 'boolean' }, initials: { type: 'string' } }, ['team']), handler: engineAccess },
  { name: 'engine_inviter', description: 'Content Engine Tools: Page Inviter results as data: invites per Page and person (from the extension\'s reports) for the last 7, 30 or 90 days against the window before, the Pages\' new follows over the same days, and the most-reacted posts of the last 30 days on those Pages.', inputSchema: obj({ days: { type: 'number', enum: [7, 30, 90] } }), handler: engineInviter },
  { name: 'engine_links', description: 'Content Engine Tools: tracked links. action list (default): a team\'s links from its posts (90 days) and links made here, each with Looker signatures by campaign code. action make: url (citizengo.org petition), title, platforms [facebook, instagram, x], series 1-99, scope LO/IN/GL: one Campaign Copilot link per network, saved for the list.', inputSchema: obj({ action: { type: 'string', enum: ['list', 'make'] }, team: { type: 'string' }, url: { type: 'string' }, title: { type: 'string' }, platforms: { type: 'array', items: { type: 'string' } }, series: { type: 'number' }, scope: { type: 'string' } }), handler: engineLinks },
  { name: 'engine_health', description: 'Content Engine Tools: health check for a team: who can post to each account, pauses, and how fresh the Facebook figures, Looker signatures, ally and opponent watch, hashtags and news, and Page Inviter runs are. Read only.', inputSchema: obj({ team: { type: 'string' } }), handler: engineHealth },
  { name: 'engine_copilot_link', description: "Content Engine: make one Campaign Copilot tracked link with the engine's Copilot sign-in. args = one copilotArgs object from make_links.py --dry-run (assetType petition, petitionId, ctaFamilyCode, platformCode, seriesFlow FB1-99/IG1-99/TW1-99, listCode, topicCode, scopeCode, campaignTitle). Returns link {short, long, campaign, linkId, via, at} to write into the post's links for that platform. Asking twice with the same args returns the same link.", inputSchema: obj({ args: { type: 'object' }, probe: { type: 'string', description: 'Maintainers: tools (Copilot tools/list) or a reference data type; with tool + input, call a read-only Copilot tool.' }, tool: { type: 'string' }, input: { type: 'object' } }), handler: engineCopilotLink },
  { name: 'engine_bulk_links', description: "Content Engine Tools › Tracked links, with your own Campaign Copilot sign-in (the tech team asks for it so they can fix URL shortener problems). action status (default): signed in? (sign_in_url if not); connect: a fresh sign-in address; disconnect. action reference (type optional): Copilot's lists, topics, scopes, social-platforms, cta-types, global-campaign-initiatives. action petition (petitionId or search): petitions with list, topic, scope, title. action entities (query): partner/media codes. action link (form): ONE link, every option of Copilot's generate_social_url: ctaFamilyCode AA|OTD|MD, petitionId (AA) or fundraisingId (OTD/MD), listCode, topicCode, scopeCode, campaignTitle, and either way channel (channel social with platformCode fb|ig|tw|wa|tg|yt|tk|vb + trafficType organic|paid; offline; partner with partnerCode) or way source (utmSource, utmMedium, utmTerm, generalForm); flow 1-99 is the post number (FB1, OF1, PN1... FB12). action family (family AA|OTD|MD, id): a GLOBAL SERIES: every country's version of that petition or donation page from Copilot, the countries with no page (no_page), and the grid of posts made so far with gaps (missing) per country; added [{list,id} or {url}] adds or replaces a country's page by hand (a pasted link gives its list). Countries match on a similar internal title (titles and scopes often differ by country), so close matches carry close:true and their own title, to check. action make (family, key, countries from family, post = campaign title, outlets [{way, channel, platformCode, trafficType, partnerCode, utmSource, utmMedium, utmTerm, flow}], lists to make only some countries): makes the post's links. action check (same args as make): before making, each planned code checked against codes already used (Looker sign-ups, link posts, saved links): status free, same (this post already has it, reused), used (another post has that number) or bumped (moved to the next free number); numbers {list|outlet: n} overrides a number. Then make for every country and saves them. action history (q): saved links and series posts, newest first, with who made them; series_list: global series opened before.", inputSchema: obj({ action: { type: 'string', enum: ['status', 'connect', 'disconnect', 'reference', 'petition', 'entities', 'link', 'family', 'grid', 'check', 'make', 'history', 'series_list'] }, numbers: { type: 'object' }, auto: { type: 'boolean' }, type: { type: 'string' }, petitionId: { type: 'number' }, search: { type: 'string' }, query: { type: 'string' }, form: { type: 'object' }, family: { type: 'string', enum: ['AA', 'OTD', 'MD'] }, id: { type: 'string' }, key: { type: 'string' }, label: { type: 'string' }, seed: { type: 'string' }, added: { type: 'array', items: { type: 'object' } }, countries: { type: 'array', items: { type: 'object' } }, post: { type: 'string' }, outlets: { type: 'array', items: { type: 'object' } }, lists: { type: 'array', items: { type: 'string' } }, batch: { type: 'string' }, q: { type: 'string' }, full: { type: 'boolean' }, limit: { type: 'number' }, via: { type: 'string' } }), handler: engineBulkLinks },
  { name: 'engine_desk_docs', description: "Content Engine desk documents (formerly the board artifact's collections): feedback (reviewers' decisions and notes), videoRequests (requested video cuts) and results (one row per checked post) and kits (campaign kits asked for in Tools: team, name, petition, starts, days, accounts, posts, videos, angles, notes, status requested|drafted). action list: collection, optional since (ISO time; newer only), status, limit; newest first. action put: collection, id (omit to create), data, merge (true updates fields, e.g. a video request's status).", inputSchema: obj({ action: { type: 'string', enum: ['list', 'put'] }, collection: { type: 'string', enum: ['feedback', 'videoRequests', 'results', 'kits'] }, since: { type: 'string' }, status: { type: 'string' }, limit: { type: 'number' }, id: { type: 'string' }, data: { type: 'object' }, merge: { type: 'boolean' } }, ['collection']), handler: engineDeskDocs },
  { name: 'engine_ai_job', description: "Content Engine Desk AI helper: the web desk's AI requests are answered with the requester's own Claude. action get (id): the request's prompt (yours only). action next: your newest unanswered request from the last 30 minutes, with its id. action complete (id, text): save the answer for the desk. action fail (id, error).", inputSchema: obj({ action: { type: 'string', enum: ['get', 'next', 'complete', 'fail'] }, id: { type: 'string' }, text: { type: 'string' }, error: { type: 'string' } }, []), handler: engineAiJob },
  { name: 'engine_automations', description: 'Content Engine comment-to-DM automations for one of your teams: each rule\'s keywords, private message, public replies (taking turns), what it applies to (one post, a post type, or every post; the most specific wins), Facebook and/or Instagram, tag and hand-over, whether it is on, and its last 7 days (queued, sent, failed, and per step). paused: Pause everything is holding the team\'s accounts, so automations are held too.', inputSchema: obj({ team: { type: 'string' } }, ['team']), handler: engineAutomationsList },
  { name: 'engine_automation', description: 'Content Engine: add or update a comment-to-DM automation (team admins; name, keywords (whole words), dm_text with the real cgo.ac link, reply_texts (up to 5 public replies, taking turns), scope all / type (post_type petition, prayer, reel, wins, news) / post (thread_id), platforms facebook and/or instagram, skip_repeat (someone who already got the link just gets a like; default on), tag, hand_to (who to assign the comment to)), or pause, resume or remove one (id). A new comment with a keyword gets the private message (and a public reply) as you, through the Mini, at most one per comment and 200 per rule a day; Pause everything holds them too.', inputSchema: obj({ action: { type: 'string', enum: ['add', 'update', 'pause', 'resume', 'remove'] }, team: { type: 'string' }, id: { type: 'number' }, name: { type: 'string' }, keywords: { type: 'array', items: { type: 'string' } }, dm_text: { type: 'string' }, reply_text: { type: 'string' }, reply_texts: { type: 'array', items: { type: 'string' } }, scope: { type: 'string', enum: ['all', 'type', 'post'] }, post_type: { type: 'string', enum: ['petition', 'prayer', 'reel', 'wins', 'news'] }, thread_id: { type: 'string' }, platforms: { type: 'array', items: { type: 'string', enum: ['facebook', 'instagram'] } }, skip_repeat: { type: 'boolean' }, tag: { type: 'string' }, hand_to: { type: 'string' } }, ['action', 'team']), handler: engineAutomation },
  { name: 'engine_parliament', description: 'Content Engine Listening › Parliament for one of your teams (UK for now): Westminster and Scottish Parliament items on our issues that the Parliamentary Monitor triaged as worth a line or worth acting on (score 2 or 3), newest first, with why it matters, issue areas, kind and date, plus coming deadlines; last 21 days by default (days up to 60).', inputSchema: obj({ team: { type: 'string' }, days: { type: 'number' }, fresh: { type: 'boolean' } }, ['team']), handler: engineParliament },
  { name: 'engine_bio', description: 'Content Engine Tools › Link in bio for one of your teams (only its members can see or change it): its public page (/links/<slug>, QR at /links/<slug>/qr.svg), filled with the petitions the team linked to in the last 30 days plus saved buttons. action get (default) lists every button in page order with its section, whether it shows (why: removed, closed, asana, quiet, ended, not_yet, won_old), clicks and signatures from the bio in 30 days, the Bluebook total and Asana hints, plus page views by source (ig, x, fb, tt, qr, wa), click rate and a daily series; action refresh first re-reads petition titles and pictures, custom links pages and the Instagram grid (also done every 3 hours by itself); action peek reads one pasted url page (title, picture, site, date) and guesses its kind (give, news, event, other, or petition); action save sets slug, title, intro, auto, settings (donate_url, emails_url, whatsapp_url, grid, socials, totals, quiet) and items in order (id, title, url, petition_id, pinned, featured, hidden = removed, closed, won, won_at, section (Act now, Pray with us, Get involved, In the news, More), starts, ends, cd_date, cd_label, auto, retitled = a person chose the title so it is never replaced, kind for links that are not petitions (give = the green appeal banner under the top card while it shows, news = the In the news headline list, event, other), blurb = the line under an appeal, added = the day it was added).', inputSchema: obj({ team: { type: 'string' }, action: { type: 'string', enum: ['get', 'save', 'refresh', 'peek'] }, url: { type: 'string' }, slug: { type: 'string' }, title: { type: 'string' }, intro: { type: 'string' }, auto: { type: 'boolean' }, settings: { type: 'object' }, items: { type: 'array', items: { type: 'object' } } }, ['team']), handler: engineBio },
  { name: 'engine_ig_grid', description: 'Content Engine Calendar › Instagram grid for one of your teams: each Instagram account with its latest 12 posts (type, caption start, link, preview image, time) from the nightly collection.', inputSchema: obj({ team: { type: 'string' } }, ['team']), handler: engineIgGrid },
  { name: 'engine_inbox_team', description: 'Content Engine Inbox › Team for one of your teams: open conversations per person and unassigned, each person\'s replies and median first-reply time, what has waited over 2 hours, and comments arriving by hour (in the team\'s own time zone) against reply times, over the last 7 days (days up to 30).', inputSchema: obj({ team: { type: 'string' }, days: { type: 'number' } }, ['team']), handler: engineInboxTeam },
  { name: 'engine_inbox_history', description: 'Content Engine Inbox moderation history for one of your teams: every reply, hide, delete, like, assignment, label and done, by whom, newest first.', inputSchema: obj({ team: { type: 'string' }, limit: { type: 'number' } }, ['team']), handler: engineInboxHistory },
  { name: 'engine_analytics', description: 'Content Engine Analytics for the desk, as data: page reach, views, engagements and net follows, Instagram follower movement, top Facebook posts against their own Page\'s median, top Instagram posts and X totals, for the last 7, 30 or 90 days. scope citizengo (every CitizenGO Page, default), hazteoir (kept apart), team (with team), countries (every team side by side) or leaderboard (every CitizenGO Facebook Page, this window and the one before: followers, growth, engagements, posts, per post, per 1,000 followers, best post).', inputSchema: obj({ scope: { type: 'string', enum: ['citizengo', 'hazteoir', 'team', 'countries', 'leaderboard'] }, team: { type: 'string' }, days: { type: 'number', enum: [7, 30, 90] }, from: { type: 'string', description: 'Custom range start, YYYY-MM-DD (up to 92 days). Returns only the report, ranked posts and conversations.' }, to: { type: 'string', description: 'Custom range end, inclusive; defaults to today.' }, compare_from: { type: 'string', description: 'First day of the window to compare with (same length). Default: the days just before.' }, compare: { type: 'string', enum: ['previous', 'none'] }, fresh: { type: 'boolean' } }), handler: engineAnalytics },
  { name: 'engine_listening', description: 'Content Engine Listening for the desk, as data: posts beating their own normal (min_multiple, default 3). tab citizengo: other CitizenGO Pages\' posts (not your team\'s, with team) by views against that Page\'s 90-day median, last 7 or 30 days. tab allies: watched ally Instagram accounts, last 7, 10 or 30 days. tab opponents: watched opponent accounts plus their Meta Ad Library issue ads. allies, opponents and opponents_mix show the team\'s own country (with team) or country (a code such as UK, ES, MX, or several comma-separated). tab beyond: hashtag posts from anyone (config/listen-hashtags.json), UK headlines per topic, and accounts our watched posts keep tagging that are not on our lists. tab opponents_mix: each opponent organisation\'s last 7 or 14 days split by topic (posts, best post, ads, spend). tab watches: watches [{id, words, not, sources}] matched against the last 14 days of those posts. tab overview: English posts from all of those in the last 14 days sorted into campaign topics (posts, change, share of voice, words, top posts, gaps) plus rising hashtags, links and names. tab supporters (with team): public posts that tagged the team\'s Pages and Instagram accounts in the last 30 days, most liked first. tab today (with team): the few things most worth acting on now (converging pushes, opponent posts and ad bursts, ally posts, gaps), each with the team\'s petition and last post on its topic. tab context (team): petitions and our last post by topic. tab timeline (team, topic): 90 days of one topic with our posts, opponent ads and Parliament marked. tab learn (team): did Listening posts work, the week\'s recap, allies\' formats. tab handles: watched accounts that need a look. tab petitions: open UK Parliament petitions on our issues, fastest climbing first. tab opp_news: opponents\' own published news, 14 days. tab settings: the thresholds (set: maintainers only); settings_preview (set): counts a setting would show.', inputSchema: obj({ tab: { type: 'string', enum: ['citizengo', 'allies', 'opponents', 'overview', 'watches', 'opponents_mix', 'beyond', 'supporters', 'today', 'context', 'timeline', 'learn', 'handles', 'petitions', 'opp_news', 'settings', 'settings_preview'] }, watches: { type: 'array', items: { type: 'object' } }, team: { type: 'string' }, topic: { type: 'string' }, set: { type: 'object' }, country: { type: 'string' }, days: { type: 'number' }, min_multiple: { type: 'number' }, fresh: { type: 'boolean' } }), handler: engineListening },
  { name: 'engine_record', description: 'Content Engine: record bookkeeping on a post in any status, posted and rejected included: results, posted (the real post links and time), stale, and posting.asanaTaskGid / asanaUrl / syncedAt / removedAt. Nothing else; the post itself is saved with engine_save. version must be the one you read.', inputSchema: obj({ id: { type: 'string' }, version: { type: 'number' }, patch: { type: 'object' } }, ['id', 'version', 'patch']), handler: engineRecord },
  { name: 'engine_trash', description: "Content Engine: the desk's bin of rejected posts for one of your teams. action count (default) says how many there are (ready); action empty archives them: they leave the desk but stay in the store for repeat checks.", inputSchema: obj({ team: { type: 'string' }, action: { type: 'string', enum: ['count', 'empty'] } }, ['team']), handler: engineTrash },
  { name: 'engine_status', description: 'Content Engine: approve (schedules it; needs publishing rights for every Facebook and Instagram account), hold, changes (needs a note), reject, reopen, or mark as posted (it went out) a post.', inputSchema: obj({ id: { type: 'string' }, version: { type: 'number' }, action: { type: 'string', enum: ['approve', 'hold', 'changes', 'reject', 'reopen', 'posted'] }, note: { type: 'string' }, reasons: { type: 'array', items: { type: 'string' } } }, ['id', 'version', 'action']), handler: engineStatus },
  { name: 'engine_create', description: 'Content Engine: add a new post to Review in one of your teams (the daily engine, "Rework for…" and imports use this). A video idea people make with their own Claude: doc.videoIdea = { standalone (true: its own idea in For review; false: an optional video version of this draft), route (make: animated words Claude renders as an MP4; film: Claude writes the shoot; clip: cut from existing footage), seconds (6-60), beats [{ text (*word* = highlight), secs, look (plain|blue), shot }], ask, notes, source { kind parliament|campaign|news|own, title, who, quote, url, dated, place, petition }, footage [{ url (https), from, to (h:mm:ss), who, title, note, rights_ok }] }. The engine writes the copy-ready prompts; footage also becomes the post videoSuggestions so the desk can ask the Mini to cut it. Standalone video ideas: up to 3 a day per team, up to 7 when they come from at least two kinds of source (refused beyond that); kit posts (doc.kit) do not count. A post from Parliament carries doc.source the same shape as videoIdea.source.', inputSchema: obj({ team: { type: 'string' }, doc: { type: 'object' }, id: { type: 'string' }, source_team: { type: 'string' }, source_post: { type: 'string' } }, ['team', 'doc']), handler: engineCreate },
  { name: 'engine_photos', description: 'Content Engine: find a photograph for a card. q (English: what the picture should show) or who (a named person; only pictures of that person come back). Looks in our own event photos, Wikimedia Commons, the UK Parliament portraits, Openverse, open museum collections (for feasts, saints and scripture), Pexels (places and things only) and Pixabay (free licences that allow cropping and text only), leaving out pictures the team used in the last 45 days. numbers: figures the post is about, so a petition box showing its number can match. keep (a src from the results, same q or who) stores a copy and returns the photo ready for the card, with its credit. made (url or svg, prompt, alt): a generated background, as a link to the picture Canva or Z-Image Turbo made or a drawing by Claude, checked, kept and labelled (prompt says what it shows); id = a draft without a picture to give it to. upload (data = base64 JPEG or PNG up to 3 MB, credit, alt): a picture someone holds the licence for, kept and returned ready for the card; an AI-made stock picture gets a credit starting "AI-generated image".', inputSchema: obj({ team: { type: 'string' }, q: { type: 'string' }, who: { type: 'string' }, numbers: { type: 'string' }, keep: { type: 'string' }, limit: { type: 'number' }, made: obj({ url: { type: 'string' }, svg: { type: 'string' }, prompt: { type: 'string' }, alt: { type: 'string' } }, ['prompt']), upload: obj({ data: { type: 'string' }, alt: { type: 'string' }, credit: { type: 'string' } }, ['data', 'credit']), id: { type: 'string' } }, ['team']), handler: enginePhotos },
  { name: 'engine_papers', description: 'Content Engine: the latest UK newspaper front pages, kept every hour (days: how far back, 2 by default). id with outlet and headline records what the page says, read off the page itself, so it is only read once. A card shows one with layout "page" and paper = its id.', inputSchema: obj({ id: { type: 'string' }, outlet: { type: 'string' }, headline: { type: 'string' }, days: { type: 'number' } }), handler: enginePapers },
  { name: 'engine_copy', description: 'Content Engine: copy a post you can see (yours, or another team\'s scheduled or posted one) into one of your teams as a new draft in Review.', inputSchema: obj({ id: { type: 'string' }, to_team: { type: 'string' } }, ['id', 'to_team']), handler: engineCopy },
  { name: 'engine_requests', description: 'Content Engine Plan: the "draft this for that date" requests for one of your teams (open and drafted by default), optionally between from and to (YYYY-MM-DD).', inputSchema: obj({ team: { type: 'string' }, status: { type: 'string', enum: ['open', 'drafted', 'cancelled'] }, from: { type: 'string' }, to: { type: 'string' } }, ['team']), handler: engineRequests },
  { name: 'engine_request', description: 'Content Engine Plan: ask the daily engine to draft a post for a date (action create: team, for_date YYYY-MM-DD, title, optional angle, source key_date or idea), cancel an open request (action cancel: id), or record that it was drafted (action drafted: id, post_id).', inputSchema: obj({ action: { type: 'string', enum: ['create', 'cancel', 'drafted'] }, id: { type: 'number' }, team: { type: 'string' }, for_date: { type: 'string' }, title: { type: 'string' }, angle: { type: 'string' }, source: { type: 'string', enum: ['key_date', 'idea', 'evergreen'] }, evergreen_id: { type: 'number' }, post_id: { type: 'string' } }, ['action']), handler: engineRequest },
  { name: 'engine_evergreen', description: 'Content Engine evergreen bank for one of your teams: past winners with their state (due, coming, resting, retired), due date and any open fresh-draft request. Due 10 weeks after a post last went out.', inputSchema: obj({ team: { type: 'string' } }, ['team']), handler: engineEvergreen },
  { name: 'engine_evergreen_update', description: 'Content Engine evergreen bank: add a past winner (action add: team, title, last_out YYYY-MM-DD, optional url, format, account_key, result, why), or snooze it 4 weeks, retire, restore, or record that a fresh version went out (went_out, optional last_out) by id.', inputSchema: obj({ action: { type: 'string', enum: ['add', 'snooze', 'retire', 'restore', 'went_out'] }, id: { type: 'number' }, team: { type: 'string' }, title: { type: 'string' }, last_out: { type: 'string' }, url: { type: 'string' }, format: { type: 'string' }, account_key: { type: 'string' }, result: { type: 'string' }, why: { type: 'string' }, source_post: { type: 'string' } }, ['action']), handler: engineEvergreenUpdate },
  { name: 'engine_preview_link', description: 'Content Engine: a read-only preview link for one planned post (Idea approved or handed off), for someone outside the desk to check it. action get (default) says whether one is live, create makes a new one (14 days; the old one stops), stop ends it. The page stops once the post is posted.', inputSchema: obj({ id: { type: 'string' }, action: { type: 'string', enum: ['get', 'create', 'stop'] } }, ['id']), handler: enginePreviewLink },
  { name: 'engine_preview', description: "Content Engine: a 1-hour signed link to play a video preview stored for a post (path from the post's video.preview or a videoSuggestions entry's preview), for the desk's trimmer. Or clip + team: a file from that team's clip (Tools › Clip a video).", inputSchema: obj({ id: { type: 'string' }, clip: { type: 'string' }, team: { type: 'string' }, path: { type: 'string' } }, ['path']), handler: enginePreview },
  { name: 'engine_media', description: 'Content Engine: store one finished image (base64 JPEG or PNG, up to 3 MB) for a post you can edit, for Facebook or Instagram (index 0-9 for carousels), X (for posts on X only, so its hand-off task carries the picture), or platform story for the Instagram Story frames (index 0-9, in order). Returns its path for the post\'s final snapshot.', inputSchema: obj({ id: { type: 'string' }, platform: { type: 'string', enum: ['facebook', 'instagram', 'x', 'story'] }, index: { type: 'number' }, mime: { type: 'string', enum: ['image/jpeg', 'image/png'] }, data: { type: 'string' } }, ['id', 'platform', 'mime', 'data']), handler: engineMedia },
  { name: 'engine_connect', description: 'Content Engine: a ten-minute link that connects your own Facebook account, so the Pages you can post to become your publishing rights.', inputSchema: obj({}), handler: engineConnect },
  { name: 'engine_calendar', description: 'Content Engine calendar: every team\'s scheduled and posted items (read-only for teams you are not in) plus your own teams\' drafts and holds, and the key dates (CitizenGO-wide and your teams\' own), between from and to (YYYY-MM-DD).', inputSchema: obj({ from: { type: 'string' }, to: { type: 'string' } }), handler: engineCalendar },
];

module.exports = { cached, wellFormed, signaturesFor, CACHE_MS, addDayGain, addPictures, convergence, convergenceBuilding, topicsOf, langOf, storyKeys, ENGINE_TOOLS, context, feastDates };
