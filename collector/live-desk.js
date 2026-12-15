#!/usr/bin/env node
// UK Live (Chris, 15 Dec 2026: "we need them as live as possible. Like minutes
// after a speech has been made" ... "We should capture a under 60s variant and a
// full speech variant with the user of the tool deciding which of the two to
// share. I think it needs a separate page in the Engine. Maybe a UK only live tab").
//
// James Bot's live desk on the Mini (ai-os automation/cos-agent/tools/live_desk.py)
// records the Parliament TV stream, transcribes it as it goes, and when our issues
// come up cuts two clips: a short one (60 seconds at most) as soon as the passage is
// over, and the member's full speech once they sit down. This puts them in the
// engine for the desk's Live tab. Nothing is ever published: each moment is a draft
// in Review (type "Parliament live"), and the desk copies the text and downloads
// the clip it wants. Runs where SUPABASE_SERVICE_KEY is set (the Mini's
// ~/runner/meta-reports).
//
//   node collector/live-desk.js post <moment.json> <short.mp4>
//        a new draft with the short clip (its id must start "uk-live-")
//   node collector/live-desk.js full <postId> <full.mp4> [<seconds>]
//        the full speech on that draft (the desk's second download)
//   node collector/live-desk.js full-link <postId> <https url> [<seconds>]
//        when the full speech is too big for the engine, a link to it (Drive)
//
// moment.json: { id, title, issue, speaker, role, at, to, page, quote, transcript,
//   terms[], x, facebook, tags[], why, debate, place, dated }

const fs = require('fs');
const { loadEnv } = require('../lib/graph');
const E = require('../lib/engine');
const Q = require('./clip-queue');

const MAX_FILE = 25 * 1024 * 1024;        // engine-media's file limit
const ID = /^uk-live-[a-z0-9-]{4,100}$/;
const s = (v, n) => (v == null ? '' : String(v)).slice(0, n);
const https = (u) => (/^https:\/\//.test(String(u || '')) ? s(u, 500) : '');
const pathFor = (postId, version) => `uk/${postId}/preview-live-${version}.mp4`;

// The draft's doc (pure): the X and Facebook text, the source, and the live block
// the Live tab shows (speaker, times, quote, transcript, both clips).
function liveDoc(m, shortPath, shortSecs) {
  const x = s(m.x, 280);
  return {
    type: 'Parliament live',
    title: s(m.title || `LIVE ${m.at || ''} · ${m.speaker || 'Parliament'}`, 140),
    issue: s(m.issue, 80),
    platforms: { x: x ? [x] : [], facebook: s(m.facebook, 5000) },
    source: { kind: 'parliament', title: s(m.debate, 200), who: s(m.speaker, 120), quote: s(m.quote, 600), url: https(m.page),
      dated: s(m.dated, 10) || null, place: s(m.place, 60) },
    facts: m.quote ? [{ claim: s(m.quote, 600), url: https(m.page), source: 'Parliament TV (live auto-transcript)', status: 'live transcript: check against the clip' }] : [],
    rationale: s(`Quote from the live auto-transcript: check it against the clip before posting. ${m.why || ''}`.trim(), 600),
    timing: { date: s(m.dated, 10) || null, label: `Live: ${s(m.debate, 120)}` },
    live: {
      dated: s(m.dated, 10), at: s(m.at, 8), to: s(m.to, 8), speaker: s(m.speaker, 120), role: s(m.role, 160), debate: s(m.debate, 200), place: s(m.place, 60),
      page: https(m.page), quote: s(m.quote, 600), transcript: s(m.transcript, 4000), terms: (Array.isArray(m.terms) ? m.terms : []).slice(0, 12).map((t) => s(t, 40)),
      tags: (Array.isArray(m.tags) ? m.tags : []).slice(0, 6).map((t) => s(t, 40)),
      check: 'Auto-transcript: check the quote against the clip',
      short: { path: shortPath, secs: Number(shortSecs) || null },
      full: { status: 'recording' },
    },
    video: { label: m.speaker ? `${s(m.speaker, 120)}, live clip` : 'Live clip from Parliament', status: 'ready', preview: shortPath, cut: `${s(m.at, 8)}–${s(m.to, 8)}` },
  };
}

function secsOf(file) {
  try {
    const V = require('../lib/video');
    const ff = V.findFfmpeg && V.findFfmpeg();
    if (!ff) return null;
    const out = require('child_process').spawnSync(ff, ['-i', file], { encoding: 'utf8' }).stderr || '';
    const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(out);
    return m ? Math.round(+m[1] * 3600 + +m[2] * 60 + +m[3]) : null;
  } catch (e) { return null; }
}

async function post(m, shortFile, { store }) {
  if (!m || !ID.test(String(m.id || ''))) throw new Error('The id must start "uk-live-" (letters, digits and dashes)');
  const have = await store.enginePost(m.id);
  if (have) return { postId: m.id, existed: true };
  const buf = fs.readFileSync(shortFile);
  if (!buf.length || buf.length > MAX_FILE) throw new Error('The short clip must be under 25 MB');
  const shortPath = pathFor(m.id, 'short');
  await store.engineMediaUpload(shortPath, buf, 'video/mp4');
  // the short clip is also the post's video, so the engine could publish it later
  const { video } = await Q.uploadVideo(store, 'uk', m.id, shortFile, null);
  const doc = { ...liveDoc(m, shortPath, secsOf(shortFile)), publishVideo: video };
  await store.engineInsertPost({ id: m.id, team_id: 'uk', status: 'review', title: doc.title, post_at: E.postAt(doc), doc, created_by: 'mini', updated_by: 'mini' });
  await store.engineEvent({ post_id: m.id, team_id: 'uk', who: 'mini', action: 'create', detail: { from: 'live desk', at: doc.live.at } });
  return { postId: m.id, short: shortPath };
}

async function setFull(postId, full, { store }) {
  const p = await store.enginePost(postId);
  if (!p || p.team_id !== 'uk' || !ID.test(postId)) throw new Error(`No UK live post ${postId}`);
  const doc = E.mergeDoc(p.doc || {}, { live: { full } });
  const saved = await store.engineUpdatePost(p.id, p.version, { doc, updated_by: 'mini' });
  if (!saved) throw new Error('Someone changed the post meanwhile; try again');
  return { postId, full };
}

async function full(postId, file, secs, { store }) {
  const buf = fs.readFileSync(file);
  if (!buf.length) throw new Error('Empty file');
  if (buf.length > MAX_FILE) throw new Error('Over 25 MB: upload it to Drive and use full-link');
  const path = pathFor(postId, 'full');
  await store.engineMediaUpload(path, buf, 'video/mp4');
  return setFull(postId, { status: 'ready', path, secs: Number(secs) || secsOf(file) }, { store });
}

async function fullLink(postId, url, secs, { store }) {
  if (!https(url)) throw new Error('The link must start https://');
  return setFull(postId, { status: 'ready', url: https(url), secs: Number(secs) || null }, { store });
}

async function main() {
  loadEnv();
  const [cmd, a, b, c] = process.argv.slice(2);
  const { supabaseStore } = require('../lib/store');
  const store = supabaseStore({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_KEY });
  if (cmd === 'post' && a && b) return console.log(JSON.stringify({ ok: true, ...(await post(JSON.parse(fs.readFileSync(a, 'utf8')), b, { store })) }));
  if (cmd === 'full' && a && b) return console.log(JSON.stringify({ ok: true, ...(await full(a, b, c, { store })) }));
  if (cmd === 'full-link' && a && b) return console.log(JSON.stringify({ ok: true, ...(await fullLink(a, b, c, { store })) }));
  console.error('usage: node collector/live-desk.js post <moment.json> <short.mp4> | full <postId> <full.mp4> [secs] | full-link <postId> <url> [secs]');
  process.exit(2);
}

if (require.main === module) main().catch((e) => { console.log(JSON.stringify({ ok: false, error: e.message || String(e) })); process.exit(1); });
module.exports = { liveDoc, post, full, fullLink, pathFor, ID };
