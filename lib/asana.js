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
// Every country got its own calendar on 2 Dec 2026 (Chris: "create the hand
// off calendars for all countries except global which should hand off to
// their existing calendar"). tz: the time zone the task's times are told in.
const UK = { project: '1221042949465508', section: '1221042949465520', tz: 'Europe/London' };
const SCOTLAND = { project: '1221042587333450', section: '1221042587333462', tz: 'Europe/London' };
const IRELAND = { project: '1221042587443203', section: '1221042587443215', tz: 'Europe/Dublin', assignee: ASSIGNEE_IRELAND };
const cal = (project, section, tz, extra = {}) => ({ project, section, tz, ...extra });
const C = {
  africa: cal('1221106909966047', '1221106909966059', 'Africa/Nairobi', { assignee: ASSIGNEE_IRELAND }), // Caroline Farrow covers Africa too (Chris, 1 Dec 2026)
  ar: cal('1221106820443265', '1221106820443277', 'America/Argentina/Buenos_Aires'),
  at: cal('1221106799226329', '1221106799226341', 'Europe/Vienna'),
  au: cal('1221120685556217', '1221106835698515', 'Australia/Sydney'),
  be: cal('1221106909886575', '1221106909886587', 'Europe/Brussels'),
  br: cal('1221107151918339', '1221107151918351', 'America/Sao_Paulo'),
  ca: cal('1221106835914809', '1221106835914821', 'America/Toronto'),
  ch: cal('1221106909225472', '1221106909225484', 'Europe/Zurich'),
  de: cal('1221106909689147', '1221106909689159', 'Europe/Berlin'),
  es: cal('1221107151992230', '1221107151992242', 'Europe/Madrid'),
  fr: cal('1221106835344790', '1221106835344802', 'Europe/Paris'),
  hr: cal('1221107146262746', '1221107146262758', 'Europe/Zagreb'),
  hu: cal('1221107146837744', '1221107146837756', 'Europe/Budapest'),
  it: cal('1221106753195534', '1221106753195546', 'Europe/Rome'),
  mx: cal('1221107146077283', '1221106909767413', 'America/Mexico_City'),
  nl: cal('1221106753409845', '1221106753409857', 'Europe/Amsterdam'),
  pl: cal('1221106753130588', '1221107151980366', 'Europe/Warsaw'),
  qc: cal('1221106910132835', '1221106910132847', 'America/Toronto'),
  sk: cal('1221106799893030', '1221106800165642', 'Europe/Bratislava'),
  us: cal('1221107146380726', '1221107146380738', 'America/New_York'),
  uses: cal('1221106752771946', '1221106835337429', 'America/New_York'),
};
// Global hands off to the calendar it already has, "📱Social Media CitizenGO
// Calendar [CAMP GLOBAL]": one section per platform, the platform in its
// "Social Media CitizenGO" field, no Post Status or post link fields.
const GLOBAL = cal('1208475391107938', '1220201553318424', 'Europe/London', {
  existing: true,
  sectionFor: { facebook: '1220201553318424', instagram: '1208478544575000', x: '1208475391107939' },
  sectionNames: { facebook: 'Facebook', instagram: 'Instagram', x: 'Twitter' },
  platformField: 'Social Media CitizenGO',
  platformNames: { facebook: ['Facebook'], instagram: ['Instagram'], x: ['X (Twitter)', 'Twitter'] },
  extraFields: { 'Organic or Paid': ['Organic'], 'Made with AI': ['Yes'] },
});
const acct = (base, label, short, platform) => ({ ...base, label, short, platform });
const CALENDARS = {
  'uk-fb': acct(UK, 'Citizen GO UK (Facebook)', 'UK Facebook', 'facebook'),
  'uk-ig': acct(UK, 'citizengo_uk (Instagram)', 'UK Instagram', 'instagram'),
  'uk-x': acct(UK, '@CitizenGO_GB (X)', 'UK X', 'x'),
  'sc-fb': acct(SCOTLAND, 'Citizen GO Scotland (Facebook)', 'Scotland Facebook', 'facebook'),
  'sc-ig': acct(SCOTLAND, 'citizengo_scotland (Instagram)', 'Scotland Instagram', 'instagram'),
  'ie-fb': acct(IRELAND, 'Citizen GO Ireland (Facebook)', 'Ireland Facebook', 'facebook'),
  'ie-x': acct(IRELAND, '@CitizenGO_IE (X)', 'Ireland X', 'x'),
  'global-fb': acct(GLOBAL, 'CitizenGO (Facebook)', 'Global Facebook', 'facebook'),
  'global-ig': acct(GLOBAL, 'citizengo (Instagram)', 'Global Instagram', 'instagram'),
  'global-x': acct(GLOBAL, '@CitizenGO (X)', 'Global X', 'x'),
  'africa-fb': acct(C.africa, 'CitizenGO Africa (Facebook)', 'Africa Facebook', 'facebook'),
  'africa-x': acct(C.africa, '@CitizenGOAfrica (X)', 'Africa X', 'x'),
  'ar-fb': acct(C.ar, 'CitizenGO Argentina (Facebook)', 'Argentina Facebook', 'facebook'),
  'ar-ig': acct(C.ar, 'citizengo_argentina (Instagram)', 'Argentina Instagram', 'instagram'),
  'ar-x': acct(C.ar, '@CitizenGOar (X)', 'Argentina X', 'x'),
  'at-fb': acct(C.at, 'CitizenGO Österreich (Facebook)', 'Austria Facebook', 'facebook'),
  'au-fb': acct(C.au, 'Citizen GO Australia (Facebook)', 'Australia Facebook', 'facebook'),
  'au-x': acct(C.au, '@CitizenGO_AU (X)', 'Australia X', 'x'),
  'be-fb': acct(C.be, 'Citizen GO België (Facebook)', 'Belgium Facebook', 'facebook'),
  'be-x': acct(C.be, '@CitizenGO_BE (X)', 'Belgium X', 'x'),
  'br-fb': acct(C.br, 'Citizengo Brasil (Facebook)', 'Brazil Facebook', 'facebook'),
  'br-x': acct(C.br, '@CitizenGOBrasil (X)', 'Brazil X', 'x'),
  'ca-fb': acct(C.ca, 'CitizenGO Canada (Facebook)', 'Canada Facebook', 'facebook'),
  'ca-ig': acct(C.ca, 'citizengocanada (Instagram)', 'Canada Instagram', 'instagram'),
  'ca-x': acct(C.ca, '@CitizenGO_CA (X)', 'Canada X', 'x'),
  'ch-fb': acct(C.ch, 'Citizen GO Schweiz (Facebook)', 'Switzerland Facebook', 'facebook'),
  'ch-x': acct(C.ch, '@CitizenGO_CH (X)', 'Switzerland X', 'x'),
  'de-fb': acct(C.de, 'CitizenGO Deutsch (Facebook)', 'Germany Facebook', 'facebook'),
  'de-x': acct(C.de, '@CitizenGO_DE (X)', 'Germany X', 'x'),
  'es-fb': acct(C.es, 'HazteOir.org (Facebook)', 'Spain Facebook', 'facebook'),
  'es-ig': acct(C.es, 'hazteoir (Instagram)', 'Spain Instagram', 'instagram'),
  'es-x': acct(C.es, '@hazteoir (X)', 'Spain X', 'x'),
  'dav-fb': acct(C.es, 'Derecho a Vivir (Facebook)', 'Derecho a Vivir Facebook', 'facebook'),
  'fr-fb': acct(C.fr, 'CitizenGO France (Facebook)', 'France Facebook', 'facebook'),
  'hr-fb': acct(C.hr, 'CitizenGO Hrvatska (Facebook)', 'Croatia Facebook', 'facebook'),
  'hr-x': acct(C.hr, '@CitizenGO_HR (X)', 'Croatia X', 'x'),
  'hu-fb': acct(C.hu, 'CitizenGO Magyarország (Facebook)', 'Hungary Facebook', 'facebook'),
  'hu-ig': acct(C.hu, 'citizengo_magyar (Instagram)', 'Hungary Instagram', 'instagram'),
  'hu-x': acct(C.hu, '@CitizenGO_HU (X)', 'Hungary X', 'x'),
  'it-fb': acct(C.it, 'CitizenGO Italia (Facebook)', 'Italy Facebook', 'facebook'),
  'it-ig': acct(C.it, 'citizengo_italia (Instagram)', 'Italy Instagram', 'instagram'),
  'it-x': acct(C.it, '@CitizenGOit (X)', 'Italy X', 'x'),
  'mx-fb': acct(C.mx, 'Citizengo México (Facebook)', 'México Facebook', 'facebook'),
  'mx-ig': acct(C.mx, 'citizengo_mexico (Instagram)', 'México Instagram', 'instagram'),
  'latam-fb': acct(C.mx, 'CitizenGO Latam (Facebook)', 'Latam Facebook', 'facebook'),
  'latam-ig': acct(C.mx, 'citizengo_latam (Instagram)', 'Latam Instagram', 'instagram'),
  'latam-x': acct(C.mx, '@CitizenGOes (X)', 'Latam X', 'x'),
  'nl-fb': acct(C.nl, 'CitizenGO Nederlands (Facebook)', 'Netherlands Facebook', 'facebook'),
  'nl-x': acct(C.nl, '@CitizenGO_NL (X)', 'Netherlands X', 'x'),
  'pl-x': acct(C.pl, '@CitizenGO_PL (X)', 'Poland X', 'x'),
  'qc-fb': acct(C.qc, 'Citizen GO Québec (Facebook)', 'Québec Facebook', 'facebook'),
  'sk-fb': acct(C.sk, 'CitizenGO Slovensko (Facebook)', 'Slovakia Facebook', 'facebook'),
  'us-fb': acct(C.us, 'CitizenGO USA (Facebook)', 'USA Facebook', 'facebook'),
  'us-x': acct(C.us, '@CitizenGO_USA (X)', 'USA X', 'x'),
  'uses-fb': acct(C.uses, 'CitizenGo USAes (Facebook)', 'USA en español Facebook', 'facebook'),
  'uses-x': acct(C.uses, '@Citizengo_USAes (X)', 'USA en español X', 'x'),
};
const PLATFORM_NAME = { facebook: 'Facebook', instagram: 'Instagram', x: 'X' };
const PLATFORM_CODE = { facebook: 'FB', instagram: 'IG', x: 'X' };

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The place a time zone is named after, for "(Madrid time)".
function tzPlace(tz = 'Europe/London') {
  if (tz === 'Europe/London') return 'UK';
  return String(tz).split('/').pop().replace(/_/g, ' ');
}

function when(iso, tz = 'Europe/London') {
  const d = new Date(iso);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]));
  return `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute}`;
}

// "Tue 18:30" (UK time, or the calendar's own), for task names.
function shortWhen(iso, tz = 'Europe/London') {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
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
  // Times in the country's own zone; a post across countries stays in UK time.
  const zones = [...new Set(keys.map((k) => CALENDARS[k].tz || 'Europe/London'))];
  const tz = zones.length === 1 ? zones[0] : 'Europe/London';
  const existing = keys.some((k) => CALENDARS[k].existing);
  const lines = [];
  if (stage === 'progress') lines.push(`<strong>⏳ Still being finished on the desk: don't post yet.</strong> It switches to Ready to Post when it is handed off${at ? `; planned for ${esc(when(at, tz))}` : ''}.`);
  lines.push(`<strong>Post on:</strong> ${keys.map((k) => esc(CALENDARS[k].label)).join(', ')}${at ? ` · <strong>${esc(when(at, tz))}</strong> (${esc(tzPlace(tz))} time)` : ''}`);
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
  // What comes with the task (Chris, 2 Dec 2026: the content goes in the task).
  const files = mediaOf(post).filter((m) => m.text == null);
  const big = files.filter((m) => m.video && m.size > ATTACH_MAX);
  const att = files.length - big.length;
  const pics = stage === 'progress' && !files.length && doc.card && doc.card.template
    ? `<strong>Picture:</strong> attached here when it is handed off. Until then: <a href="${DESK}#${encodeURIComponent(post.id)}">see it on the desk</a>.`
    : files.length ? [att ? `<strong>Attached:</strong> ${files.filter((m) => !big.includes(m)).map((m) => esc(m.name)).join(', ')} (ready to upload as they are).` : '', big.length ? `<strong>Video:</strong> too big to attach here (${Math.round(big[0].size / 1048576)} MB, Asana takes 100 MB): <a href="${DESK}#${encodeURIComponent(post.id)}">download it from the desk</a>.` : ''].filter(Boolean).join('\n') : '';
  // E8 (12 Nov): captions written on the desk from the video's lines go with the video as captions.srt.
  const cap = captionsOf(doc) && Object.values(doc.final || {}).some((x) => x && x.video) ? '<strong>Captions:</strong> captions.srt is attached. Upload it with the video (Facebook: Captions; Instagram: auto captions off).' : '';
  const html = [lines.join('\n'), ...blocks, pics, alt, cap, existing ? `<em>Made by the Content Engine. When it is live: add the post link${plats.length > 1 ? 's' : ''} in a comment and complete the task.</em>` : `<em>Made by the Content Engine. When it is live: paste each link into its post link field (${plats.map((x) => PLATFORM_NAME[x]).join(', ')}), set Post Status to Scheduled // Posted and complete the task.</em>`].filter(Boolean).join('\n\n');
  // "FB+IG · Tue 18:30 · Title" (the calendar template, 1 Dec 2026).
  return {
    name: [plats.map((x) => PLATFORM_CODE[x]).join('+'), at ? shortWhen(at, tz) : '', title].filter(Boolean).join(' · '),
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
  // X-only posts carry their own picture (final.x); Story frames go too.
  for (const p of ['facebook', 'instagram', 'x']) {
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
  const st = f.story && Array.isArray(f.story.media) ? f.story.media.filter(Boolean) : [];
  st.forEach((m, i) => { if (!seen.has(m)) { seen.add(m); out.push({ key: m, name: `story-${i + 1}.jpg`, path: m, mime: 'image/jpeg' }); } });
  const srt = captionsOf(post.doc);
  if (srt && out.some((m) => m.video)) out.push({ key: 'srt:' + crypto.createHash('sha1').update(srt).digest('hex').slice(0, 12), name: 'captions.srt', text: srt, mime: 'application/x-subrip' });
  return out;
}

// A task the token can no longer read: deleted, or moved where it can't see.
const goneError = (e) => /^Asana (403|404):/.test(String((e && e.message) || ''));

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
function fieldValues(setup, { status, format, platforms }, cal = {}) {
  const f = setup.fields;
  const out = {};
  // Fields only an existing calendar has (Global: Organic, Made with AI).
  if (status !== 'cancelled') {
    for (const [name, want] of Object.entries(cal.extraFields || {})) {
      const x = f[norm(name)];
      const o = option(x, want);
      if (x && o) out[x.gid] = x.resource_subtype === 'multi_enum' ? [o] : o;
    }
  }
  const st = f['post status'];
  const sv = option(st, status === 'cancelled' ? ['Cancelled'] : status === 'progress' ? ['In Progress'] : ['Ready to Post']);
  if (st && sv) out[st.gid] = sv;
  if (format) {
    const type = f['content type'];
    const ty = option(type, TYPE_NAMES[format] || ['Image']);
    if (type && ty) out[type.gid] = ty;
  }
  const pf = f[norm(cal.platformField || 'Platform')];
  if (pf && platforms && platforms.length) {
    const opts = platforms.map((p) => option(pf, (cal.platformNames && cal.platformNames[p]) || [PLATFORM_NAME[p]])).filter(Boolean);
    if (opts.length) out[pf.gid] = pf.resource_subtype === 'multi_enum' ? opts : opts[0];
  }
  return out;
}
// Global's calendar has a section per platform: the post's first platform.
function sectionFor(setup, cal, platforms = []) {
  if (cal.sectionFor) {
    const p = platforms.find((x) => cal.sectionFor[x]) || 'facebook';
    const want = norm((cal.sectionNames || {})[p]);
    const byName = want && setup.sections.find((x) => norm(x.name) === want);
    return (byName && byName.gid) || cal.sectionFor[p] || cal.section;
  }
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
  const who = [...new Set(calendars.map((c) => (CALENDARS[c.key] || c).assignee || ASSIGNEE))];
  return who.length === 1 ? who[0] : ASSIGNEE;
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
    setups.forEach((s, i) => Object.assign(custom, fieldValues(s, { status: task.stage, format: task.format, platforms: task.platforms }, cals[i])));
    for (let i = 0; i < cals.length; i++) {
      await api.call('POST', `/tasks/${created.gid}/addProject`, { project: cals[i].project, section: sectionFor(setups[i], cals[i], task.platforms) });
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
    if (added) await api.call('POST', `/tasks/${gid}/addProject`, { project: cal.project, section: sectionFor(setup, cal, task.platforms) });
    Object.assign(custom, fieldValues(setup, { status: task.stage, format: added ? task.format : null, platforms: task.platforms }, cal));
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
  // Global's own calendar has no post link fields: its people add the links
  // in a comment, so a completed task with none in fields reads its comments.
  if (t && t.completed && !links.length) {
    try {
      const stories = await api.call('GET', `/tasks/${gid}/stories?opt_fields=text,resource_subtype`);
      for (const st of stories || []) {
        if (st.resource_subtype && st.resource_subtype !== 'comment_added') continue;
        for (const u of String(st.text || '').match(/https?:\/\/[^\s<>"')]+/g) || []) if (!links.includes(u)) links.push(u);
      }
    } catch (e) { /* links stay empty: still marked posted */ }
  }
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
      const v = fieldValues(setup, { status: 'cancelled' }, cal);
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

module.exports = { goneError, tzPlace, projectsOf, assigneeFor, shortWhen, MISSED_MS, FRESH_MS, dueAt, deleteTask, freshDue, freshCounts, fmtCount, captionsOf, stageOf, CALENDARS, CLAIM_MS, MAX_TRIES, ATTACH_MAX, ASSIGNEE, keysOf, stepFor, taskFor, sigOf, mediaOf, formatOf, xPosts, client, calendarSetup, fieldValues, sectionFor, createTask, updateTask, readTask, linksByKey, cancelTask, when };
