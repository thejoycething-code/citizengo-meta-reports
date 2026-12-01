'use strict';
// Hand-off mode → the Asana posting calendars (Chris, 8 Nov 2026). While the
// engine can't publish (lib/handoff.js), the publisher on the Mini turns each
// handed-off post into ONE open Asana task, multi-homed in the calendar of
// every account it goes to, so a person can post it by hand in Business Suite
// or on X. Then it keeps the task in step and closes the loop:
//
//   * In Editing (status hold; Chris, 8 Nov 2026): the task is made early with
//     Post Status "In Progress" and a "don't post yet" line, so the calendar
//     shows what is coming. Handing it off switches it to Ready to Post.
//   * New hand-off (status scheduled, posting.handoff, no task yet): create
//     the task, due at the post's time, Post Status "Ready to Post", with the
//     copy per platform, first comment, alt text, desk link and the media
//     attached (images, the Reel cover and the video itself when under
//     Asana's 100 MB limit).
//   * The post changed on the desk after the task was made: update the
//     task's name, notes and due time (new media is attached).
//   * The task was completed: the post is marked posted, with the Post link
//     field as its link, and the results check runs as for any posted post.
//   * The post left Editing / Handed off (back to To review, sent back,
//     binned): the open task gets Post Status "Cancelled" and a comment.
//   * B1 (Chris, 23 Nov 2026): from two hours before the task is due, the
//     petition's signature count in the copy is read again from citizengo.org
//     and brought up to date (the task follows, with a comment).
//   * B2 (Chris, 23 Nov 2026): 48 hours past its time and still not completed,
//     the task is deleted (which takes it off every calendar it was in) and
//     the post goes to the Bin as "Missed".
//
// Needs ASANA_TOKEN (a personal access token) on the Mini; Chris allowed it on
// 8 Nov 2026. Without it this does nothing.
//
// Never twice: posting.asanaPending is claimed before a task is created, and
// posting.asanaTaskGid written after. A claim older than 15 minutes with no
// task is reported, not retried (the task may exist).

const crypto = require('crypto');
const H = require('./handoff');

const API = 'https://app.asana.com/api/1.0';
const ASSIGNEE = process.env.ASANA_ASSIGNEE || '1205223723565335'; // Chris Joyce
const ASSIGNEE_SCOTLAND = '1213515026033145'; // Scotland desk lead, Scotland-only posts (DAILY.md 1a)
const ASSIGNEE_IRELAND = '1198560546183805'; // Caroline Farrow, Ireland (Chris, 1 Dec 2026)
const CLAIM_MS = 15 * 60_000;
const MAX_TRIES = 3;
const ATTACH_MAX = 100 * 1048576; // Asana's attachment limit
const DESK = 'https://meta-organic-reporting.vercel.app/desk/';
const MISSED_MS = 48 * 3600_000; // B2: this long past its time with the task still open = missed
const FRESH_MS = 2 * 3600_000;   // B1: counts are refreshed from this long before the task is due
const FRESH_EVERY_MS = 30 * 60_000;

// The posting calendars (Chris, 1 Dec 2026): one project per country in the
// Asana team "📱 Social Calendars", every platform in it, told apart by the
// shared Platform field. Keys are the desk's account keys; accounts of the
// same country share a project, so a task is added to each project once.
// The section a new task lands in is matched by name first (gid fallback).
const UK = { project: '1221042949465508', section: '1221042949465520' };
const SCOTLAND = { project: '1221042587333450', section: '1221042587333462' };
const IRELAND = { project: '1221042587443203', section: '1221042587443215' };
const CALENDARS = {
  'uk-fb': { ...UK, label: 'Citizen GO UK (Facebook)', short: 'UK Facebook', platform: 'facebook' },
  'uk-ig': { ...UK, label: 'citizengo_uk (Instagram)', short: 'UK Instagram', platform: 'instagram' },
  'uk-x': { ...UK, label: '@CitizenGO_GB (X)', short: 'UK X', platform: 'x' },
  'sc-fb': { ...SCOTLAND, label: 'Citizen GO Scotland (Facebook)', short: 'Scotland Facebook', platform: 'facebook' },
  'sc-ig': { ...SCOTLAND, label: 'citizengo_scotland (Instagram)', short: 'Scotland Instagram', platform: 'instagram' },
  'ie-fb': { ...IRELAND, label: 'Citizen GO Ireland (Facebook)', short: 'Ireland Facebook', platform: 'facebook' },
  'ie-x': { ...IRELAND, label: '@CitizenGO_IE (X)', short: 'Ireland X', platform: 'x' },
};
const PLATFORM_NAME = { facebook: 'Facebook', instagram: 'Instagram', x: 'X' };
const PLATFORM_CODE = { facebook: 'FB', instagram: 'IG', x: 'X' };

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function when(iso) {
  const d = new Date(iso);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute}`;
}

// "Tue 18:30" (UK time), for task names.
function shortWhen(iso) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return `${parts.weekday} ${parts.hour}:${parts.minute}`;
}

// X text as the desk shows it: the edit wins; one string or a thread.
function xPosts(doc) {
  const e = doc.edited && doc.edited.x;
  const v = e != null ? e : doc.platforms && doc.platforms.x;
  return (Array.isArray(v) ? v : [v]).map((x) => (typeof x === 'string' ? x : (x && x.text) || '')).filter((x) => x !== '');
}
function formatOf(doc) {
  const f = (doc.final && (doc.final.facebook || doc.final.instagram)) || {};
  const media = Array.isArray(f.media) ? f.media.filter(Boolean) : [];
  if (f.video || (doc.card && doc.card.template === 'reel') || /video|reel/i.test(String(doc.type || ''))) return 'video';
  if (media.length > 1) return 'carousel';
  if (media.length === 1) return 'image';
  if (!f.text && doc.card && doc.card.template) return 'image'; // still in Editing: the card becomes the picture
  return /https?:\/\//.test(String(f.text || '')) ? 'link' : 'text';
}
// Content Type option names to try, in order, per format (calendars differ).
const TYPE_NAMES = { image: ['Image', 'Single Post'], carousel: ['Carousel', 'Image'], video: ['Video', 'Reel'], link: ['Link', 'Image'], text: ['Text Only', 'Single Post', 'Image'] };

// The calendars a post's task belongs in, or [] when it has none. Platforms
// the engine posts itself (lib/handoff.js direct, e.g. Facebook) get no task.
function keysOf(doc, direct = H.direct()) {
  const d = (doc && doc.posting && doc.posting.destinations) || [];
  return d.filter((k) => CALENDARS[k] && !direct.includes(CALENDARS[k].platform));
}

// Which stage a post's task shows: 'progress' (in Editing), 'ready' (handed
// off), or null (no task wanted).
function stageOf(post) {
  const doc = (post && post.doc) || {};
  const p = doc.posting || {};
  if (post.status === 'hold') return 'progress';
  if (post.status === 'scheduled' && p.handoff) return 'ready';
  return null;
}

// When the post is due: its time, else the planned or suggested one.
function dueAt(post) {
  const g = ((post && post.doc) || {}).posting || {};
  const times = Object.values(g.times || {}).concat(g.at ? [g.at] : []).filter((t) => !Number.isNaN(Date.parse(t))).sort();
  return post.post_at || times[0] || g.suggestedAt || null;
}

// What to do for one post: create, update, close, cancel, missed, or nothing.
function stepFor(post, { handoffOn = true, now = null } = {}) {
  const doc = (post && post.doc) || {};
  const p = doc.posting || {};
  const stage = stageOf(post);
  if (p.asanaTaskGid) {
    if (p.asanaClosedAt) return null;
    const due = Date.parse(dueAt(post) || '');
    if (stage === 'ready' && now != null && Number.isFinite(due) && now - due > MISSED_MS) return 'missed';
    if (stage) return sigOf(post) !== p.asanaSig ? 'update' : stage === 'ready' ? 'check' : null;
    if (['changes', 'review', 'rejected'].includes(post.status)) return 'cancel';
    return null;
  }
  if (p.asanaClosedAt) return null;
  if (!handoffOn || !stage || !keysOf(doc).length) return null;
  return 'create';
}

// What the task says. Same layout as the daily run's tasks (DAILY.md 1a):
// Source / Post Text / First comment blocks, one per platform.
function taskFor(post) {
  const doc = post.doc || {};
  const keys = keysOf(doc);
  const fmt = formatOf(doc);
  const title = String(doc.title || doc.headline || post.id).replace(/^Scotland:\s*/i, '').trim().slice(0, 140);
  const at = dueAt(post);
  const stage = stageOf(post) || 'ready';
  const fbKeys = keys.filter((k) => CALENDARS[k].platform === 'facebook');
  const lines = [];
  if (stage === 'progress') lines.push(`<strong>⏳ Still being finished on the desk: don't post yet.</strong> It switches to Ready to Post when it is handed off${at ? `; planned for ${esc(when(at))}` : ''}.`);
  lines.push(`<strong>Post on:</strong> ${keys.map((k) => esc(CALENDARS[k].label)).join(', ')}${at ? ` · <strong>${esc(when(at))}</strong> (UK time)` : ''}`);
  if (fbKeys.includes('uk-fb') && fbKeys.includes('sc-fb')) lines.push('<strong>Facebook:</strong> post once on Citizen GO UK with Citizen GO Scotland as collaborator.');
  const collab = doc.final && doc.final.instagram && doc.final.instagram.collaborators;
  if (collab && collab.length) lines.push(`<strong>Instagram collaborators:</strong> ${collab.map((h) => '@' + esc(h)).join(' ')}`);
  lines.push(`<strong>Desk:</strong> <a href="${DESK}#${encodeURIComponent(post.id)}">open the post on the desk</a> (facts, history, download)`);
  const blocks = [];
  const plats = [...new Set(keys.map((k) => CALENDARS[k].platform))];
  for (const platform of plats) {
    const label = PLATFORM_NAME[platform];
    let text, comment = '';
    if (platform === 'x') {
      const xs = xPosts(doc);
      text = xs.map((x, i) => (xs.length > 1 ? `Post ${i + 1}: ` : '') + x).join('\n\n');
    } else {
      // Handed off: the final words. Still in Editing: the desk's edit, else the draft.
      const f = (doc.final && doc.final[platform]) || {};
      const pick = (k) => { const e = doc.edited && doc.edited[k]; const v = e != null ? e : doc.platforms && doc.platforms[k]; return typeof v === 'string' ? v : (v && v.text) || ''; };
      text = String(f.text || pick(platform));
      comment = String(f.comment || pick(platform + 'Comment'));
    }
    blocks.push([`<strong><u>${label} copy:</u></strong>`, esc(text), ...(comment ? [`<strong><u>${label} first comment</u></strong> (post it straight after publishing):`, esc(comment)] : [])].join('\n'));
  }
  const alt = doc.altText ? `<strong>Alt text:</strong> ${esc(doc.altText)}` : '';
  // E8 (12 Nov): captions written on the desk from the video's lines go with the video as captions.srt.
  const cap = captionsOf(doc) && Object.values(doc.final || {}).some((x) => x && x.video) ? '<strong>Captions:</strong> captions.srt is attached. Upload it with the video (Facebook: Captions; Instagram: auto captions off).' : '';
  const html = [lines.join('\n'), ...blocks, alt, cap, `<em>Made by the Content Engine. When it is live: paste each link into its post link field (${plats.map((x) => PLATFORM_NAME[x]).join(', ')}), set Post Status to Scheduled // Posted and complete the task.</em>`].filter(Boolean).join('\n\n');
  // "FB+IG · Tue 18:30 · Title" (the calendar template, 1 Dec 2026).
  return {
    name: [plats.map((x) => PLATFORM_CODE[x]).join('+'), at ? shortWhen(at) : '', title].filter(Boolean).join(' · '),
    platforms: plats,
    html_notes: `<body>${html}</body>`,
    due_at: at ? new Date(at).toISOString() : null,
    format: fmt,
    stage,
    calendars: keys.map((k) => ({ key: k, ...CALENDARS[k] })),
  };
}

// What the task depends on, so a change on the desk updates it.
function sigOf(post) {
  const t = taskFor(post);
  const f = (post.doc && post.doc.final) || {};
  const media = ['facebook', 'instagram'].map((p) => f[p] ? [...(f[p].media || []), f[p].cover || '', f[p].video ? f[p].video.sha256 : ''] : []);
  return crypto.createHash('sha1').update(JSON.stringify([t.name, t.html_notes, t.due_at, t.calendars.map((c) => c.key), media])).digest('hex').slice(0, 16);
}

function captionsOf(doc) {
  const c = doc && doc.captions;
  const srt = c && typeof c.srt === 'string' ? c.srt.trim() : '';
  return srt && /-->/.test(srt) && srt.length <= 20000 ? srt + '\n' : null;
}

// Media to attach: { name, path | video | text }, each once (by its storage path).
function mediaOf(post) {
  const f = (post.doc && post.doc.final) || {};
  const out = [];
  const seen = new Set();
  for (const p of ['facebook', 'instagram']) {
    const x = f[p];
    if (!x) continue;
    (x.media || []).forEach((m, i) => { if (m && !seen.has(m)) { seen.add(m); out.push({ key: m, name: `${p}-${i + 1}.jpg`, path: m, mime: 'image/jpeg' }); } });
    if (x.cover && !seen.has(x.cover)) { seen.add(x.cover); out.push({ key: x.cover, name: 'reel-cover.jpg', path: x.cover, mime: 'image/jpeg' }); }
    if (x.video && x.video.sha256 && !seen.has(x.video.sha256)) {
      seen.add(x.video.sha256);
      const ext = /quicktime/.test(String(x.video.mime || '')) ? 'mov' : 'mp4';
      out.push({ key: x.video.sha256, name: `video.${ext}`, video: x.video, mime: x.video.mime || 'video/mp4', size: x.video.size });
    }
  }
  const srt = captionsOf(post.doc);
  if (srt && out.some((m) => m.video)) out.push({ key: 'srt:' + crypto.createHash('sha1').update(srt).digest('hex').slice(0, 12), name: 'captions.srt', text: srt, mime: 'application/x-subrip' });
  return out;
}

function client(token, fetchImpl = fetch) {
  async function call(method, path, data) {
    const res = await fetchImpl(`${API}${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(data ? { 'Content-Type': 'application/json' } : {}) }, ...(data ? { body: JSON.stringify({ data }) } : {}) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Asana ${res.status}: ${((body.errors || [])[0] || {}).message || 'request failed'}`);
    return body.data;
  }
  async function attach(taskGid, name, buffer, mime) {
    const form = new FormData();
    form.append('parent', taskGid);
    form.append('file', new Blob([buffer], { type: mime }), name);
    const res = await fetchImpl(`${API}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: form });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Asana ${res.status}: ${((body.errors || [])[0] || {}).message || 'attachment failed'}`);
    return body.data;
  }
  return { call, attach };
}

// A calendar's fields and sections, matched by name so new option gids don't
// break it.
async function calendarSetup(api, cal) {
  const [settings, sections] = await Promise.all([
    api.call('GET', `/projects/${cal.project}/custom_field_settings?opt_fields=custom_field.gid,custom_field.name,custom_field.resource_subtype,custom_field.enum_options.gid,custom_field.enum_options.name,custom_field.enum_options.enabled`),
    api.call('GET', `/projects/${cal.project}/sections?opt_fields=gid,name`),
  ]);
  const fields = {};
  for (const s of settings || []) { const f = s.custom_field || {}; fields[norm(f.name)] = f; }
  return { fields, sections: sections || [] };
}
function option(field, names) {
  const opts = ((field && field.enum_options) || []).filter((o) => o.enabled !== false);
  for (const n of names) { const o = opts.find((x) => norm(x.name) === norm(n)); if (o) return o.gid; }
  return null;
}
function fieldValues(setup, { status, format, platforms }) {
  const f = setup.fields;
  const out = {};
  const st = f['post status'];
  const sv = option(st, status === 'cancelled' ? ['Cancelled'] : status === 'progress' ? ['In Progress'] : ['Ready to Post']);
  if (st && sv) out[st.gid] = sv;
  if (format) {
    const type = f['content type'];
    const ty = option(type, TYPE_NAMES[format] || ['Image']);
    if (type && ty) out[type.gid] = ty;
  }
  const pf = f.platform;
  if (pf && platforms && platforms.length) {
    const opts = platforms.map((p) => option(pf, [PLATFORM_NAME[p]])).filter(Boolean);
    if (opts.length) out[pf.gid] = pf.resource_subtype === 'multi_enum' ? opts : opts[0];
  }
  return out;
}
function sectionFor(setup, cal) {
  const s = setup.sections.find((x) => /^(this week|to schedule|scheduled)$/i.test(x.name || ''));
  return (s && s.gid) || cal.section;
}

// Each project once, in the order the accounts come (several accounts of
// one country share a project).
function projectsOf(calendars) {
  const seen = new Set();
  return calendars.filter((c) => !seen.has(c.project) && seen.add(c.project));
}
function assigneeFor(calendars) {
  if (calendars.every((c) => /^sc-/.test(c.key))) return ASSIGNEE_SCOTLAND;
  if (calendars.every((c) => /^ie-/.test(c.key))) return ASSIGNEE_IRELAND;
  return ASSIGNEE;
}

// Creates the task in every calendar and returns { gid, url }.
async function createTask(api, task) {
  const cals = projectsOf(task.calendars);
  const setups = [];
  for (const cal of cals) setups.push(await calendarSetup(api, cal));
  const first = cals[0];
  const created = await api.call('POST', '/tasks', { name: task.name, html_notes: task.html_notes, ...(task.due_at ? { due_at: task.due_at } : {}), assignee: assigneeFor(task.calendars), projects: [first.project] });
  const out = { gid: created.gid, url: created.permalink_url || `https://app.asana.com/0/${first.project}/${created.gid}` };
  // From here the task exists: a failure must still hand back its gid, so it
  // is recorded and never made a second time.
  try {
    const custom = {};
    setups.forEach((s) => Object.assign(custom, fieldValues(s, { status: task.stage, format: task.format, platforms: task.platforms })));
    for (let i = 0; i < cals.length; i++) {
      await api.call('POST', `/tasks/${created.gid}/addProject`, { project: cals[i].project, section: sectionFor(setups[i], cals[i]) });
    }
    await api.call('PUT', `/tasks/${created.gid}`, { custom_fields: custom });
  } catch (e) { throw Object.assign(e, { task: out }); }
  return out;
}

// stageChanged: Editing → handed off (or back), so Post Status follows.
async function updateTask(api, gid, task, { stageChanged = false } = {}) {
  await api.call('PUT', `/tasks/${gid}`, { name: task.name, html_notes: task.html_notes, ...(task.due_at ? { due_at: task.due_at } : {}) });
  // A calendar added on the desk: put the task in it too.
  const now = await api.call('GET', `/tasks/${gid}?opt_fields=memberships.project.gid`);
  const have = new Set(((now && now.memberships) || []).map((m) => m.project && m.project.gid));
  const custom = {};
  const anyAdded = task.calendars.some((c) => !have.has(c.project));
  for (const cal of projectsOf(task.calendars)) {
    const added = !have.has(cal.project);
    if (!added && !stageChanged && !anyAdded) continue;
    const setup = await calendarSetup(api, cal);
    if (added) await api.call('POST', `/tasks/${gid}/addProject`, { project: cal.project, section: sectionFor(setup, cal) });
    Object.assign(custom, fieldValues(setup, { status: task.stage, format: added ? task.format : null, platforms: task.platforms }));
  }
  if (Object.keys(custom).length) await api.call('PUT', `/tasks/${gid}`, { custom_fields: custom });
}

// The task's state: completed, when, and every post link field filled in
// ("Facebook post link", "Instagram post link", "X post link"; tasks from the
// old per-platform calendars have plain "Post link" fields).
async function readTask(api, gid) {
  const t = await api.call('GET', `/tasks/${gid}?opt_fields=completed,completed_at,custom_fields.name,custom_fields.text_value,custom_fields.display_value`);
  const links = [...new Set(((t && t.custom_fields) || []).filter((f) => /(^| )post link$/.test(norm(f.name)))
    .map((f) => String(f.text_value || f.display_value || '').trim()).filter((u) => /^https?:\/\//.test(u)))];
  return { completed: !!(t && t.completed), completed_at: (t && t.completed_at) || null, links };
}

// Which account each pasted link is for, by its address.
function linksByKey(keys, links) {
  const out = {};
  const pick = (re) => links.find((u) => re.test(u));
  for (const k of keys) {
    const platform = CALENDARS[k] && CALENDARS[k].platform;
    const u = platform === 'facebook' ? pick(/facebook\.com|fb\.watch|fb\.me/i) : platform === 'instagram' ? pick(/instagram\.com/i) : platform === 'x' ? pick(/(^https?:\/\/(www\.)?(x|twitter)\.com)/i) : null;
    if (u) out[k] = u;
  }
  return out;
}

async function cancelTask(api, gid, calendars, why) {
  for (const cal of projectsOf(calendars)) {
    try {
      const setup = await calendarSetup(api, cal);
      const v = fieldValues(setup, { status: 'cancelled' });
      if (Object.keys(v).length) await api.call('PUT', `/tasks/${gid}`, { custom_fields: v });
    } catch (e) { /* the comment below still says it */ }
  }
  await api.call('POST', `/tasks/${gid}/stories`, { text: why });
}

// B2: deleting a task takes it out of every project (calendar) it is in.
async function deleteTask(api, gid) {
  await api.call('DELETE', `/tasks/${gid}`);
}

// B1: is it time to read the petition's count again for this post?
function freshDue(post, now) {
  if (stageOf(post) !== 'ready') return false;
  const doc = post.doc || {};
  const p = doc.posting || {};
  const a = doc.action || {};
  if (!p.asanaTaskGid || p.asanaClosedAt || !/^\d{1,9}$/.test(String(a.petitionId || '')) || !(Number(a.signatures) > 0)) return false;
  const due = Date.parse(dueAt(post) || '');
  if (!Number.isFinite(due) || due - now > FRESH_MS || now - due > MISSED_MS) return false;
  const last = Date.parse(p.countsAt || '');
  return !(Number.isFinite(last) && now - last < FRESH_EVERY_MS);
}
const fmtCount = (n) => Number(n).toLocaleString('en-GB');
// B1: the copy with the old count swapped for the live one. Only the words
// people post (final, edited, draft); the picture is already made, so it is
// only reported. Returns null when nothing changes.
function freshCounts(doc, count) {
  const a = (doc && doc.action) || {};
  const from = Number(a.signatures), to = Number(count);
  if (!(from > 0) || !(to > from)) return null;
  const re = new RegExp(`(?<![\\d,.])${fmtCount(from).replace(/,/g, ',')}(?![\\d]|,\\d)`, 'g');
  let hits = 0;
  const swap = (v) => {
    if (typeof v === 'string') return v.replace(re, () => { hits++; return fmtCount(to); });
    if (Array.isArray(v)) return v.map(swap);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
    return v;
  };
  const patch = {};
  for (const k of ['final', 'edited', 'platforms']) if (doc[k]) patch[k] = swap(doc[k]);
  const one = new RegExp(re.source);
  const inPicture = one.test(JSON.stringify(doc.card || {})) || one.test(JSON.stringify(doc.cards || {}));
  if (!hits) return { patch: null, from, to, hits: 0, inPicture };
  return { patch, from, to, hits, inPicture };
}

module.exports = { projectsOf, assigneeFor, shortWhen, MISSED_MS, FRESH_MS, dueAt, deleteTask, freshDue, freshCounts, fmtCount, captionsOf, stageOf, CALENDARS, CLAIM_MS, MAX_TRIES, ATTACH_MAX, ASSIGNEE, keysOf, stepFor, taskFor, sigOf, mediaOf, formatOf, xPosts, client, calendarSetup, fieldValues, sectionFor, createTask, updateTask, readTask, linksByKey, cancelTask, when };
