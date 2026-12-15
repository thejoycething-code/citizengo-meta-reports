#!/usr/bin/env node
// The Mini cuts the desk's video requests itself, with no Claude run (Chris,
// 1 Dec 2026: "rather than spend tokens generating the videos work in a way of
// requesting it"). The Parliamentary Monitor's clip server (parl-monitor
// tools/live_clip.py serve, the Mini's clip-requests lane) calls this once a
// minute or two; runs where SUPABASE_SERVICE_KEY is set (~/runner/meta-reports).
//
//   node collector/clip-queue.js list                      # requests it can cut, as JSON
//   node collector/clip-queue.js mark <id> <status> [reason]   # cutting | failed (reason shown on the desk)
//   node collector/clip-queue.js attach <id> <file.mp4> [<preview.mp4>]   # a post's request: the cut goes on the post
//   node collector/clip-queue.js suggest <file.json>       # clips to approve (and key-debate clips for the morning run)
//   node collector/clip-queue.js deliver <id> <file.mp4> <draft.json>   # an approved suggestion: a draft in Review with the clip
//
// list: every videoRequests doc still "requested" whose url is Parliament TV
// (parliamentlive.tv) or Oireachtas TV, with a start and an end; a post's
// request gets its team from the post. A Tools › Clip a video request is
// finished with collector/clip-upload.js as before.
//
// attach: the file is stored the way engine_video stores an upload (pieces in
// the post's folder; the publisher joins them), saved as the post's
// publishVideo, and the cut becomes the post's video (with a small preview
// for the trimmer); the request goes to "ready" ("Cut and attached").
//
// suggest: clips the Mini already cut from a key debate the monitor watched
// ([{ id, team, url, start, end, who, party, title, quote, dated, place }]),
// stored as videoRequests with status "suggested" for engine_sources'
// key_clips. Nothing is published anywhere.
//
// Approving (Chris, 6 Dec 2026: "BUILD IT", on suggesting clips in the engine
// and cutting them once approved): a suggestion may instead carry `ask`, the
// request in words the Mini's clip lane understands ("clip Rebecca Young in the
// Queensland Parliament on 3 December"), for any parliament it can clip; the
// desk's Approve turns either kind to "requested", list hands it to the Mini,
// and deliver puts the finished cut on a new draft in Review (the Mini's draft
// text: no hashtags, the member named as our posts name them), with every shape
// kept beside the request. The engine never renders video itself.

const fs = require('fs');
const crypto = require('crypto');
const { loadEnv } = require('../lib/graph');
const D = require('../lib/desk');
const E = require('../lib/engine');

const FOOTAGE = /^https:\/\/((www\.)?parliamentlive\.tv\/|www\.oireachtas\.ie\/en\/oireachtas-tv\/)/i;
const PART = 2.5 * 1024 * 1024;
const MAX = 250 * 1024 * 1024;
const STATUSES = ['cutting', 'failed', 'requested'];

const hasSpan = (r) => r.start != null && r.start !== '' && r.end != null && r.end !== '';
const ASK = /^clip\s+\S.{3,240}$/i;
const hasAsk = (r) => ASK.test(String(r.ask || '').trim());

// The requests the Mini can cut now, oldest first.
async function list({ docs = D.docsList, post = null } = {}) {
  const rows = await docs('videoRequests', { limit: 500 });
  const out = [];
  for (const row of (rows || []).slice().reverse()) {
    const r = row.data || {};
    if (r.status !== 'requested') continue;
    if (r.kind === 'suggestion') {
      // an approved suggestion: asked in words, or a Parliament TV / Oireachtas TV span
      if (!hasAsk(r) && !(FOOTAGE.test(String(r.url || '')) && hasSpan(r))) continue;
      out.push({ id: row.id, kind: 'suggestion', team: r.team || row.team || null, draftId: null, url: r.url || '',
        start: hasSpan(r) ? String(r.start) : '', end: hasSpan(r) ? String(r.end) : '', ask: hasAsk(r) ? String(r.ask).trim() : '',
        speaker: r.who || '', versions: null, at: r.at || null });
      continue;
    }
    if (!FOOTAGE.test(String(r.url || '')) || !hasSpan(r)) continue;
    let team = r.team || row.team || null;
    if (!team && r.draftId && post) { const p = await post(r.draftId); team = p ? p.team_id : null; }
    out.push({ id: row.id, kind: r.kind === 'clip' ? 'clip' : 'post', team, draftId: r.draftId || null, url: r.url,
      start: String(r.start), end: String(r.end), speaker: r.speaker || r.title || '', versions: r.versions || null, at: r.at || null });
  }
  return out;
}

async function mark(id, status, reason, { put = D.docsPut } = {}) {
  if (!STATUSES.includes(status)) throw new Error(`status is ${STATUSES.join(', ')}`);
  return put('videoRequests', id, { status, ...(reason ? { reason: String(reason).slice(0, 300) } : {}), [`${status}_at`]: new Date().toISOString() }, 'mini', { merge: true });
}

// The post's doc once the cut is on it.
function attachedDoc(doc, video, { preview, label, cut } = {}) {
  return E.mergeDoc(doc, { publishVideo: video, video: { ...(doc.video || {}), label: label || 'Clip from Parliament', cut: cut || '', file: video.name, status: 'ready', ...(preview ? { preview } : {}) }, videoDismissed: null });
}

async function attach(id, file, previewFile, { store, docs = D.docsList, put = D.docsPut } = {}) {
  const row = ((await docs('videoRequests', { limit: 1000 })) || []).find((r) => r.id === id);
  const r = row && row.data;
  if (!r || !r.draftId) throw new Error(`No post request ${id}`);
  const post = await store.enginePost(r.draftId);
  if (!post) throw new Error(`No post ${r.draftId}`);
  if (['posted', 'rejected', 'archived'].includes(post.status)) throw new Error(`The post is ${post.status}`);
  const buf = fs.readFileSync(file);
  if (!buf.length || buf.length > MAX) throw new Error('A video is at most 250 MB');
  const upload = crypto.randomBytes(8).toString('hex');
  const prefix = `${post.team_id}/${String(post.id).replace(/[^a-z0-9-]/gi, '-')}/video-${upload}`;
  const parts = Math.ceil(buf.length / PART);
  for (let i = 0; i < parts; i++) await store.engineMediaUpload(`${prefix}/${String(i).padStart(3, '0')}.part`, buf.subarray(i * PART, (i + 1) * PART), 'application/octet-stream');
  const video = { prefix, parts, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), mime: 'video/mp4', name: `${id}.mp4` };
  let preview = null;
  if (previewFile && fs.existsSync(previewFile)) {
    const pb = fs.readFileSync(previewFile);
    if (pb.length <= 25 * 1024 * 1024) {
      preview = `${post.team_id}/${String(post.id).replace(/[^a-z0-9-]/gi, '-')}/preview-video-${upload.slice(0, 10)}.mp4`;
      await store.engineMediaUpload(preview, pb, 'video/mp4');
    }
  }
  const cut = `${r.start}–${r.end}${r.speaker ? `, ${r.speaker}` : ''}`;
  const doc = attachedDoc(post.doc || {}, video, { preview, label: r.speaker ? `${r.speaker}'s speech` : 'Clip from Parliament', cut });
  const saved = await store.engineUpdatePost(post.id, post.version, { doc, updated_by: 'mini' });
  if (!saved) throw new Error('Someone changed the post meanwhile; it will be tried again');
  await store.engineEvent({ post_id: post.id, team_id: post.team_id, who: 'mini', action: 'video', detail: { size: buf.length, parts, request: id } });
  await put('videoRequests', id, { status: 'ready', ready_at: new Date().toISOString() }, 'mini', { merge: true });
  return { prefix, parts, preview };
}

// Key-debate clips, and speeches from any parliament the Mini clips, as
// suggestions (never twice: the id is the clip's or the speech's).
function suggestionDoc(c) {
  const footage = c && FOOTAGE.test(String(c.url || '')) && hasSpan(c);
  const ok = c && /^[a-z0-9-]{4,120}$/i.test(String(c.id || '')) && /^[a-z]{2,10}$/.test(String(c.team || '')) && (footage || hasAsk(c));
  if (!ok) return null;
  const s = (v, n) => (v == null ? '' : String(v).slice(0, n));
  const data = { kind: 'suggestion', team: c.team, url: /^https:\/\//.test(String(c.url || '')) ? s(c.url, 500) : '',
    start: footage ? s(c.start, 12) : '', end: footage ? s(c.end, 12) : '', who: s(c.who, 120), party: s(c.party, 80),
    title: s(c.title, 200), quote: s(c.quote, 600), dated: s(c.dated, 10), place: s(c.place, 60), status: 'suggested', at: new Date().toISOString() };
  if (hasAsk(c)) Object.assign(data, { ask: s(String(c.ask).trim(), 240), country: s(c.country, 12), side: ['ally', 'opponent'].includes(c.side) ? c.side : '',
    issue: s(c.issue, 80), score: Number.isFinite(Number(c.score)) ? Number(c.score) : 0, why: s(c.why, 300) });
  return { id: `${hasAsk(c) && !footage ? 'sug' : 'key'}-${c.id}`, data };
}

// The draft a delivered clip goes on (pure): from the Mini's draft text.
function deliveredPost(id, r, draft, video, preview) {
  const d = draft || {};
  const facebook = String(d.facebook || d.x || '').slice(0, 5000);
  const x = String(d.x || '').slice(0, 280);
  const title = String(d.title || (r.who ? `${r.who}${r.place ? `, ${r.place}` : ''}` : 'Clip from Parliament')).slice(0, 140);
  const label = r.who ? `${r.who}'s speech` : 'Clip from Parliament';
  return {
    title,
    platforms: { facebook, x: x ? [x] : [] },
    source: { kind: 'parliament', ref: `clip:${id}`, title: r.title || '', url: d.link || r.url || '', dated: r.dated || null, place: r.place || '' },
    notes: [`Approved clip suggestion (${r.ask || r.url}).`, d.credit ? `Credit: ${d.credit}` : null, d.warning ? `Check: ${d.warning}` : null,
      d.found ? `Found: ${d.found}.` : null].filter(Boolean).join(' '),
    publishVideo: video,
    video: { label, cut: d.found || '', file: video.name, status: 'ready', ...(preview ? { preview } : {}),
      // every shape the Mini cut (collector/clip-upload.js), for the desk's downloads
      ...(Array.isArray(r.files) && r.files.length ? { shapes: r.files.filter((f) => f && f.version && f.path).map((f) => ({ version: String(f.version), path: String(f.path) })) } : {}) },
  };
}

async function uploadVideo(store, team, folder, file, previewFile) {
  const buf = fs.readFileSync(file);
  if (!buf.length || buf.length > MAX) throw new Error('A video is at most 250 MB');
  const upload = crypto.randomBytes(8).toString('hex');
  const prefix = `${team}/${folder}/video-${upload}`;
  const parts = Math.ceil(buf.length / PART);
  for (let i = 0; i < parts; i++) await store.engineMediaUpload(`${prefix}/${String(i).padStart(3, '0')}.part`, buf.subarray(i * PART, (i + 1) * PART), 'application/octet-stream');
  let preview = null;
  if (previewFile && fs.existsSync(previewFile)) {
    const pb = fs.readFileSync(previewFile);
    if (pb.length <= 25 * 1024 * 1024) { preview = `${team}/${folder}/preview-video-${upload.slice(0, 10)}.mp4`; await store.engineMediaUpload(preview, pb, 'video/mp4'); }
  }
  return { video: { prefix, parts, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), mime: 'video/mp4', name: `${folder}.mp4` }, preview };
}

// An approved suggestion, cut: a new draft in Review with the clip on it.
async function deliver(id, file, draft, { store, docs = D.docsList, put = D.docsPut, previewFile = null } = {}) {
  const row = ((await docs('videoRequests', { limit: 1000 })) || []).find((x) => x.id === id);
  const r = row && row.data;
  if (!r || r.kind !== 'suggestion') throw new Error(`No suggestion ${id}`);
  const team = r.team;
  if (!/^[a-z]{2,10}$/.test(String(team || ''))) throw new Error(`Suggestion ${id} has no team`);
  const postId = `clip-${String(id).replace(/[^a-z0-9-]/gi, '-')}`.slice(0, 120);
  let post = await store.enginePost(postId);
  if (!post) {
    const { video, preview } = await uploadVideo(store, team, postId, file, previewFile || file);
    const doc = deliveredPost(id, r, draft, video, preview);
    post = await store.engineInsertPost({ id: postId, team_id: team, status: 'review', title: doc.title, post_at: E.postAt(doc), doc,
      created_by: 'mini', updated_by: 'mini' });
    await store.engineEvent({ post_id: postId, team_id: team, who: 'mini', action: 'create', detail: { from: 'clip suggestion', request: id } });
  }
  await put('videoRequests', id, { status: 'ready', ready_at: new Date().toISOString(), postId }, 'mini', { merge: true });
  return { postId };
}
async function suggest(clips, { docs = D.docsList, put = D.docsPut } = {}) {
  const have = new Set(((await docs('videoRequests', { limit: 1000 })) || []).map((r) => r.id));
  let n = 0;
  for (const c of clips || []) {
    const d = suggestionDoc(c);
    if (!d || have.has(d.id)) continue;
    await put('videoRequests', d.id, d.data, 'mini');
    n++;
  }
  return n;
}

async function main() {
  loadEnv();
  const [cmd, a, b, c] = process.argv.slice(2);
  const { supabaseStore } = require('../lib/store');
  const store = supabaseStore({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_KEY });
  if (cmd === 'list') return console.log(JSON.stringify(await list({ post: (id) => store.enginePost(id) })));
  if (cmd === 'mark' && a && b) { await mark(a, b, c); return console.log(JSON.stringify({ ok: true })); }
  if (cmd === 'attach' && a && b) return console.log(JSON.stringify({ ok: true, ...(await attach(a, b, c, { store })) }));
  if (cmd === 'deliver' && a && b && c) return console.log(JSON.stringify({ ok: true, ...(await deliver(a, b, JSON.parse(fs.readFileSync(c, 'utf8')), { store })) }));
  if (cmd === 'suggest' && a) return console.log(JSON.stringify({ ok: true, added: await suggest(JSON.parse(fs.readFileSync(a, 'utf8'))) }));
  console.error('usage: node collector/clip-queue.js list | mark <id> <cutting|failed> [reason] | attach <id> <file.mp4> [<preview.mp4>] | suggest <file.json> | deliver <id> <file.mp4> <draft.json>');
  process.exit(2);
}

if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
module.exports = { list, mark, attach, attachedDoc, suggest, suggestionDoc, deliver, deliveredPost, uploadVideo, FOOTAGE };
