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
//   node collector/clip-queue.js suggest <file.json>       # key-debate clips for the morning run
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

// The requests the Mini can cut now, oldest first.
async function list({ docs = D.docsList, post = null } = {}) {
  const rows = await docs('videoRequests', { limit: 500 });
  const out = [];
  for (const row of (rows || []).slice().reverse()) {
    const r = row.data || {};
    if (r.status !== 'requested' || !FOOTAGE.test(String(r.url || '')) || !hasSpan(r)) continue;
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

// Key-debate clips as suggestions (never twice: the id is the clip's).
function suggestionDoc(c) {
  const ok = c && /^[a-z0-9-]{4,120}$/i.test(String(c.id || '')) && /^[a-z]{2,10}$/.test(String(c.team || '')) && FOOTAGE.test(String(c.url || '')) && hasSpan(c);
  if (!ok) return null;
  const s = (v, n) => (v == null ? '' : String(v).slice(0, n));
  return { id: `key-${c.id}`, data: { kind: 'suggestion', team: c.team, url: c.url, start: s(c.start, 12), end: s(c.end, 12), who: s(c.who, 120), party: s(c.party, 80),
    title: s(c.title, 200), quote: s(c.quote, 600), dated: s(c.dated, 10), place: s(c.place, 60), status: 'suggested', at: new Date().toISOString() } };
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
  if (cmd === 'suggest' && a) return console.log(JSON.stringify({ ok: true, added: await suggest(JSON.parse(fs.readFileSync(a, 'utf8'))) }));
  console.error('usage: node collector/clip-queue.js list | mark <id> <cutting|failed> [reason] | attach <id> <file.mp4> [<preview.mp4>] | suggest <file.json>');
  process.exit(2);
}

if (require.main === module) main().catch((e) => { console.error(e.message || e); process.exit(1); });
module.exports = { list, mark, attach, attachedDoc, suggest, suggestionDoc, FOOTAGE };
