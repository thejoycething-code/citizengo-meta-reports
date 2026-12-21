#!/usr/bin/env node
'use strict';
// Tests for scripts/collect-alert-task.js: one Asana task while collection is
// stale, none twice, closed when collection is back. No network.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, reasonsOf, taskFor } = require('./collect-alert-task');

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ok    ${name}`); } catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`); }
}

function fakeAsana() {
  const tasks = {}; const calls = []; let n = 100;
  const api = { async call(method, p, data) {
    calls.push([method, p, data]);
    if (method === 'POST' && p === '/tasks') { const gid = String(++n); tasks[gid] = { gid, completed: false, ...data }; return { gid }; }
    const m = p.match(/^\/tasks\/(\d+)/); const t = m && tasks[m[1]];
    if (!t) throw new Error('Asana 404: Not found');
    if (method === 'GET') return { gid: t.gid, completed: t.completed };
    if (method === 'PUT') { Object.assign(t, data); return t; }
    if (method === 'POST' && p.endsWith('/stories')) { (t.stories = t.stories || []).push(data.text); return {}; }
    throw new Error(`unexpected ${method} ${p}`);
  } };
  return { api, tasks, calls };
}

const OUTPUT = [
  '::error::CitizenGO organic reporting has stopped. Last collection was 2026-12-14, 2 days ago.',
  'Coverage: 36 page(s) across the last 3 runs, best recent 36',
  '  token 1 (a54565): ERROR — Error validating access token: The session has been invalidated because the user changed their password',
  'Pruned 32 expired auth-failure row(s).',
].join('\n');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'collect-alert-'));
  const stateFile = path.join(dir, 'state', 'gid');
  const quiet = () => {};

  await test('reasons keep the stale and token lines, drop noise', () => {
    const r = reasonsOf(OUTPUT);
    assert(r.some((l) => l.startsWith('CitizenGO organic reporting has stopped')));
    assert(r.some((l) => /invalidated/.test(l)));
    assert(!r.some((l) => /Pruned/.test(l)));
  });

  await test('token trouble gives the renewal steps; no token text in the task', () => {
    const t = taskFor(reasonsOf(OUTPUT), '2026-12-16');
    assert(/Graph API Explorer/.test(t.html_notes));
    assert(/^<body>[\s\S]*<\/body>$/.test(t.html_notes));
    assert.strictEqual(t.due_on, '2026-12-16');
    const plain = taskFor(['CitizenGO organic reporting has stopped.'], '2026-12-16');
    assert(!/Graph API Explorer/.test(plain.html_notes));
  });

  const A = fakeAsana();
  await test('stale: one task in My Tasks, assigned, workspace set', async () => {
    const r = await run({ mode: 'stale', input: OUTPUT, api: A.api, stateFile, assignee: '42', today: '2026-12-16', log: quiet });
    assert.strictEqual(r.action, 'created');
    const t = A.tasks[r.gid];
    assert.strictEqual(t.assignee, '42');
    assert(t.workspace);
    assert.strictEqual(fs.readFileSync(stateFile, 'utf8').trim(), r.gid);
  });

  await test('stale again next day: no second task while the first is open', async () => {
    const r = await run({ mode: 'stale', input: OUTPUT, api: A.api, stateFile, assignee: '42', today: '2026-12-17', log: quiet });
    assert.strictEqual(r.action, 'kept');
    assert.strictEqual(Object.keys(A.tasks).length, 1);
  });

  await test('fresh: the open task gets a comment and is completed', async () => {
    const gid = fs.readFileSync(stateFile, 'utf8').trim();
    const r = await run({ mode: 'fresh', api: A.api, stateFile, today: '2026-12-18', log: quiet });
    assert.strictEqual(r.action, 'closed');
    assert.strictEqual(A.tasks[gid].completed, true);
    assert.strictEqual(A.tasks[gid].stories.length, 1);
    assert(!fs.existsSync(stateFile));
  });

  await test('fresh with no task: does nothing', async () => {
    const before = A.calls.length;
    const r = await run({ mode: 'fresh', api: A.api, stateFile, log: quiet });
    assert.strictEqual(r.action, 'none');
    assert.strictEqual(A.calls.length, before);
  });

  await test('a task completed by hand while still stale: a new one is made', async () => {
    const r1 = await run({ mode: 'stale', input: OUTPUT, api: A.api, stateFile, assignee: '42', log: quiet });
    A.tasks[r1.gid].completed = true;
    const r2 = await run({ mode: 'stale', input: OUTPUT, api: A.api, stateFile, assignee: '42', log: quiet });
    assert.strictEqual(r2.action, 'created');
    assert.notStrictEqual(r2.gid, r1.gid);
  });

  await test('a deleted task: a new one is made', async () => {
    const gid = fs.readFileSync(stateFile, 'utf8').trim();
    delete A.tasks[gid];
    const r = await run({ mode: 'stale', input: OUTPUT, api: A.api, stateFile, assignee: '42', log: quiet });
    assert.strictEqual(r.action, 'created');
  });

  await test('a task Asana answers 403 for (deleted, out of reach): a new one is made', async () => {
    const gid = fs.readFileSync(stateFile, 'utf8').trim();
    const real = A.api.call;
    A.api.call = async (m, p, d) => { if (p.startsWith(`/tasks/${gid}`)) throw new Error('Asana 403: You do not have access to this task.'); return real(m, p, d); };
    const r = await run({ mode: 'stale', input: OUTPUT, api: A.api, stateFile, assignee: '42', log: quiet });
    assert.strictEqual(r.action, 'created');
    assert.notStrictEqual(r.gid, gid);
    A.api.call = real;
  });

  await test('fresh with a 403 task: forgets it quietly instead of failing every day', async () => {
    fs.writeFileSync(stateFile, '999\n');
    const real = A.api.call;
    A.api.call = async (m, p, d) => { if (p.startsWith('/tasks/999')) throw new Error('Asana 403: You do not have access to this task.'); return real(m, p, d); };
    const r = await run({ mode: 'fresh', api: A.api, stateFile, log: quiet });
    assert.strictEqual(r.action, 'none');
    assert(!fs.existsSync(stateFile));
    A.api.call = real;
  });

  await test('a locked token says the token stopped working, not "two days"', () => {
    const t = taskFor(['CitizenGO Meta reporting — TOKEN PROBLEM. token 1 (99320a): could not be inspected — You cannot access the app till you log in'], '2026-12-21');
    assert(/token the nightly collection uses has stopped working/.test(t.html_notes));
    assert(/Graph API Explorer/.test(t.html_notes));
  });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
