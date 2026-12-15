#!/usr/bin/env node
'use strict';
// collector/live-desk.js: James Bot's live moments for the desk's UK Live tab.
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../collector/live-desk');

let pass = 0, fail = 0;
function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}`);
  if (!ok) console.log(`          expected ${JSON.stringify(want)}\n          got      ${JSON.stringify(got)}`);
}

function fakeStore() {
  const posts = {}, files = {}, events = [];
  return {
    posts, files, events,
    async enginePost(id) { return posts[id] || null; },
    async engineInsertPost(row) { posts[row.id] = { ...row, version: 1 }; return posts[row.id]; },
    async engineUpdatePost(id, version, f) { const p = posts[id]; if (!p || p.version !== version) return null; Object.assign(p, f, { version: version + 1 }); return p; },
    async engineMediaUpload(p, buf) { files[p] = buf.length; },
    async engineEvent(e) { events.push(e); },
  };
}

(async () => {
  const m = { id: 'uk-live-20270111-health-bill-m01', speaker: 'Baroness Example', role: 'Crossbench peer', at: '15:42:10', to: '15:43:05',
    page: 'https://parliamentlive.tv/Event/Index/1b2c3d4e-0000-4000-8000-1234567890ab', quote: 'doctors should never be drawn into this',
    transcript: 'My Lords, doctors should never be drawn into this.', terms: ['assisted suicide'], x: 'x'.repeat(300), facebook: 'fb',
    debate: 'Health Bill report', place: 'House of Lords', dated: '2027-01-11', issue: 'Assisted suicide', tags: ['@Example'], why: 'A champion.' };
  const d = L.liveDoc(m, 'uk/p/preview-live-short.mp4', 55);
  eq('doc: type and source kind the guard and desk expect', [d.type, d.source.kind, d.source.place], ['Parliament live', 'parliament', 'House of Lords']);
  eq('doc: X text capped at 280', d.platforms.x[0].length, 280);
  eq('doc: the quote is marked for checking', d.facts[0].status, 'live transcript: check against the clip');
  eq('doc: short ready, full still recording', [d.live.short.path, d.live.short.secs, d.live.full.status], ['uk/p/preview-live-short.mp4', 55, 'recording']);
  eq('doc: a non-https page is dropped', L.liveDoc({ ...m, page: 'javascript:alert(1)' }, 'p', 1).live.page, '');
  eq('path: previews sit where engine_preview signs them', L.pathFor('uk-live-x1', 'full'), 'uk/uk-live-x1/preview-live-full.mp4');

  const st = fakeStore();
  const tmp = path.join(os.tmpdir(), `live-${process.pid}.mp4`);
  fs.writeFileSync(tmp, Buffer.alloc(3 * 1024 * 1024, 1));
  const r = await L.post(m, tmp, { store: st });
  const p = st.posts[m.id];
  eq('post: a review draft in the UK team, made by the Mini', [p.status, p.team_id, p.created_by, p.doc.type], ['review', 'uk', 'mini', 'Parliament live']);
  eq('post: the short clip as a preview and as the post video in pieces', [!!st.files['uk/uk-live-20270111-health-bill-m01/preview-live-short.mp4'], p.doc.publishVideo.parts], [true, 2]);
  eq('post: twice is once', (await L.post(m, tmp, { store: st })).existed, true);
  let bad = null; try { await L.post({ ...m, id: 'uk-debate-1' }, tmp, { store: st }); } catch (e) { bad = e.message; }
  eq('post: only uk-live- ids', /uk-live-/.test(bad || ''), true);

  await L.full(m.id, tmp, 480, { store: st });
  eq('full: stored beside the short one, the draft says ready', [st.posts[m.id].doc.live.full.status, st.posts[m.id].doc.live.full.path, st.posts[m.id].doc.live.full.secs], ['ready', 'uk/uk-live-20270111-health-bill-m01/preview-live-full.mp4', 480]);
  eq('full: the rest of the live block is kept', st.posts[m.id].doc.live.speaker, 'Baroness Example');
  await L.fullLink(m.id, 'https://drive.google.com/file/d/abc/view', 900, { store: st });
  eq('full-link: a Drive link when it is too big', st.posts[m.id].doc.live.full.url, 'https://drive.google.com/file/d/abc/view');
  bad = null; try { await L.fullLink(m.id, 'http://x', 1, { store: st }); } catch (e) { bad = e.message; }
  eq('full-link: https only', !!bad, true);
  fs.unlinkSync(tmp);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
