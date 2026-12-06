#!/usr/bin/env node
'use strict';
// collector/clip-queue.js: the Mini's free cutting of the desk's video requests.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Q = require('../collector/clip-queue');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`);
  if (!ok) console.log(`          expected ${JSON.stringify(want)}\n          got      ${JSON.stringify(got)}`);
}

const UK = 'https://parliamentlive.tv/Event/Index/1b2c3d4e-0000-4000-8000-1234567890ab';
const IE = 'https://www.oireachtas.ie/en/oireachtas-tv/video-on-demand/dail/2026-11-26/';

(async () => {
  // newest first, as docsList returns them
  const docs = [
    { id: 'clip-uk-2', team: 'uk', data: { kind: 'clip', team: 'uk', url: IE, start: '12:03:00', end: '12:04:00', title: 'Dáil', versions: ['reel', 'x'], status: 'requested' } },
    { id: 'd9-vf0', team: null, data: { draftId: 'd9', url: UK, start: '1:02:10', end: '1:03:00', speaker: 'Danny Kruger', status: 'requested' } },
    { id: 'd8-vf0', team: null, data: { draftId: 'd8', url: 'https://youtube.com/watch?v=x', start: '0:10', end: '0:40', status: 'requested' } },
    { id: 'd7-vf0', team: null, data: { draftId: 'd7', url: UK, start: null, end: null, status: 'requested' } },
    { id: 'd6-vf0', team: null, data: { draftId: 'd6', url: UK, start: '1:00', end: '2:00', status: 'ready' } },
  ];
  const got = await Q.list({ docs: async () => docs, post: async (id) => ({ id, team_id: 'uk' }) });
  eq('list: only Parliament TV and Oireachtas TV requests with a span, oldest first', got.map((r) => [r.id, r.kind, r.team]), [['d9-vf0', 'post', 'uk'], ['clip-uk-2', 'clip', 'uk']]);
  eq('list: the span and speaker', [got[0].start, got[0].end, got[0].speaker], ['1:02:10', '1:03:00', 'Danny Kruger']);

  const puts = [];
  await Q.mark('d9-vf0', 'failed', 'Parliament TV gave no start time', { put: async (...a) => puts.push(a) });
  eq('mark: merges the status and the reason the desk shows', [puts[0][0], puts[0][1], puts[0][2].status, puts[0][2].reason, puts[0][4]], ['videoRequests', 'd9-vf0', 'failed', 'Parliament TV gave no start time', { merge: true }]);
  let bad = null; try { await Q.mark('x', 'ready', '', { put: async () => {} }); } catch (e) { bad = e.message; }
  eq('mark: only cutting, failed or requested (attach sets ready)', !!bad, true);

  const doc = Q.attachedDoc({ text: 'hi', video: { words: [] }, videoDismissed: { by: 'x' } }, { prefix: 'uk/d9/video-a', parts: 1, size: 10, name: 'd9-vf0.mp4' }, { preview: 'uk/d9/p.mp4', label: "Danny Kruger's speech", cut: '1:02:10–1:03:00' });
  eq('attach: the post gets publishVideo and a ready video, and No video is lifted',
    [doc.text, doc.publishVideo.prefix, doc.video.status, doc.video.preview, doc.video.label, 'videoDismissed' in doc], ['hi', 'uk/d9/video-a', 'ready', 'uk/d9/p.mp4', "Danny Kruger's speech", false]);

  // attach end to end with a fake store
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cq-'));
  const file = path.join(tmp, 'a.mp4'); fs.writeFileSync(file, Buffer.alloc(3 * 1024 * 1024, 1));
  const media = {}; let updated = null; const events = []; const rputs = [];
  const store = {
    enginePost: async (id) => ({ id, team_id: 'uk', status: 'review', version: 4, doc: { text: 'x' } }),
    engineMediaUpload: async (p, b) => { media[p] = b.length; },
    engineUpdatePost: async (id, v, f) => { updated = { id, v, f }; return { id }; },
    engineEvent: async (e) => events.push(e),
  };
  const r = await Q.attach('d9-vf0', file, null, { store, docs: async () => docs, put: async (...a) => rputs.push(a) });
  eq('attach: the file goes up in 2.5 MB pieces in the post folder', [r.parts, Object.keys(media).length, Object.keys(media).every((k) => k.startsWith('uk/d9/video-'))], [2, 2, true]);
  eq('attach: the post is saved at its version and the request is ready', [updated.v, updated.f.doc.publishVideo.size, rputs[0][2].status], [4, 3 * 1024 * 1024, 'ready']);

  const sug = Q.suggestionDoc({ id: 'live-2026-12-01-lords-c3', team: 'uk', url: UK + '?in=14:05:10', start: '14:05:10', end: '14:06:40', who: 'Baroness Finlay', dated: '2026-12-01' });
  eq('suggest: a key-debate clip becomes a suggested request', [sug.id, sug.data.kind, sug.data.status], ['key-live-2026-12-01-lords-c3', 'suggestion', 'suggested']);
  eq('suggest: a link that is not Parliament footage is refused', Q.suggestionDoc({ id: 'abcd', team: 'uk', url: 'https://youtube.com/x', start: '1', end: '2' }), null);
  const sputs = [];
  const n = await Q.suggest([{ id: 'live-a', team: 'uk', url: UK, start: '1:00', end: '2:00' }, { id: 'live-b', team: 'uk', url: UK, start: '3:00', end: '4:00' }],
    { docs: async () => [{ id: 'key-live-a' }], put: async (...a) => sputs.push(a) });
  eq('suggest: never twice', [n, sputs.map((x) => x[1])], [1, ['key-live-b']]);

  // Approving: suggestions asked in words, for any parliament the Mini clips
  const ASKED = { id: 'pt-2026-12-03-rui-rocha', team: 'es', ask: 'clip Rui Rocha in the Assembleia da República on 3 December', who: 'Rui Rocha', party: 'IL',
    place: 'Assembleia da República', dated: '2026-12-03', side: 'ally', issue: 'Life', score: 7, quote: 'A vida...' };
  const asked = Q.suggestionDoc(ASKED);
  eq('approve: a speech asked in words becomes a suggestion', [asked.id, asked.data.ask, asked.data.side, asked.data.url, asked.data.start], ['sug-pt-2026-12-03-rui-rocha', ASKED.ask, 'ally', '', '']);
  eq('approve: an ask that is not a clip request is refused', Q.suggestionDoc({ id: 'abcd', team: 'es', ask: 'delete everything' }), null);
  const queued = await Q.list({ docs: async () => [
    { id: 'sug-a', data: { kind: 'suggestion', team: 'es', ask: ASKED.ask, who: 'Rui Rocha', status: 'requested' } },
    { id: 'sug-b', data: { kind: 'suggestion', team: 'es', ask: ASKED.ask, status: 'suggested' } },
    { id: 'key-c', data: { kind: 'suggestion', team: 'uk', url: UK, start: '1:00', end: '2:00', status: 'requested' } },
  ] });
  eq('approve: list hands the Mini approved suggestions only', queued.map((q) => [q.id, q.kind, q.ask, q.start]), [['key-c', 'suggestion', '', '1:00'], ['sug-a', 'suggestion', ASKED.ask, '']]);
  const dp = Q.deliveredPost('sug-a', asked.data, { facebook: 'Rui Rocha (IL) in the Assembleia...', x: 'Rui Rocha in the Assembleia', link: 'https://www.youtube.com/watch?v=x&t=10', found: '14:05 to 15:10' }, { name: 'clip.mp4' }, null);
  eq('approve: the draft carries the Mini text, no hashtag added, and the clip', [dp.platforms.x[0], dp.source.kind, dp.video.status, dp.publishVideo.name, /#/.test(dp.platforms.x[0])], ['Rui Rocha in the Assembleia', 'parliament', 'ready', 'clip.mp4', false]);
  const withShapes = Q.deliveredPost('sug-a', { ...asked.data, files: [{ version: 'reel', path: 'es/clips/sug-a/reel.mp4' }, { version: 'x', path: 'es/clips/sug-a/x.mp4' }] }, {}, { name: 'clip.mp4' }, null);
  eq('approve: every shape the Mini cut is kept on the draft', withShapes.video.shapes.map((f) => f.version), ['reel', 'x']);
  const inserted = []; const dputs = []; const dmedia = {};
  const dstore = { enginePost: async () => null, engineMediaUpload: async (p, b) => { dmedia[p] = b.length; },
    engineInsertPost: async (row) => { inserted.push(row); return row; }, engineEvent: async () => {} };
  const del = await Q.deliver('sug-a', file, { facebook: 'f', x: 'x' }, { store: dstore, previewFile: path.join(tmp, 'none.mp4'),
    docs: async () => [{ id: 'sug-a', data: { ...asked.data, status: 'requested' } }], put: async (...a) => dputs.push(a) });
  eq('deliver: a new draft in Review for the team, the request ready with it', [del.postId, inserted[0].status, inserted[0].team_id, inserted[0].doc.publishVideo.parts, dputs[0][2].status, dputs[0][2].postId],
    ['clip-sug-a', 'review', 'es', 2, 'ready', 'clip-sug-a']);
  const again = []; await Q.deliver('sug-a', file, {}, { store: { ...dstore, enginePost: async (id) => ({ id }), engineInsertPost: async (r) => again.push(r) },
    docs: async () => [{ id: 'sug-a', data: asked.data }], put: async () => {} });
  eq('deliver: never a second draft', again.length, 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
