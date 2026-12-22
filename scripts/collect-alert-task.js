#!/usr/bin/env node
'use strict';
// An Asana task for Chris when Meta collection has stopped (Chris, 16 Dec 2026:
// "create me a task ... whenever this fails two days running").
//
// The Mini's watchdog (scripts/mini-collect.sh watchdog, 09:00) runs this after
// check-freshness.js, which fails once the last collection is two days old -
// that is, two nightly runs in a row did not land. It reads the watchdog's
// output on stdin, so the task says why (an invalidated token, a stale run).
//
//   node scripts/collect-alert-task.js --stale < watchdog-output
//       opens ONE task in Chris's My Tasks, due today. While that task is
//       still open nothing more is made, however many days it stays stale.
//   node scripts/collect-alert-task.js --fresh
//       collection is back: the open task gets a comment and is completed.
//
// The open task's gid is kept in ~/runner/state/meta-collect-alert-task.
// Needs ASANA_TOKEN (the Mini's, allowed by Chris 8 Nov 2026); without it this
// does nothing. Never prints a token: only lines from the checks, which name a
// token by its short label.

const fs = require('fs');
const os = require('os');
const path = require('path');

const WORKSPACE = '826488630492934';
const DEFAULT_STATE = path.join(os.homedir(), 'runner', 'state', 'meta-collect-alert-task');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// The lines of the watchdog's output worth putting in the task.
function reasonsOf(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/^::error::/, '').replace(/\u001b\[[0-9;]*m/g, '').trim();
    if (!line || /^Pruned /.test(line)) continue;
    if (/has stopped|Last collection|TOKEN PROBLEM|invalidated|expired|ERROR|MISSING SCOPES|coverage/i.test(line) && !out.includes(line)) out.push(line);
  }
  return out.slice(0, 8);
}

const tokenTrouble = (reasons) => reasons.some((r) => /token/i.test(r));

function taskFor(reasons, today) {
  const steps = tokenTrouble(reasons)
    ? '<strong>The Facebook token needs renewing</strong><ol>'
      + '<li>Log in to the Facebook profile that owns the reporting token (admin on all the Pages) and clear any security check.</li>'
      + '<li>Graph API Explorer (developers.facebook.com/tools/explorer): the CitizenGO reporting app, User Token, with pages_show_list, pages_read_engagement, read_insights, pages_read_user_content, instagram_basic, instagram_manage_insights, ads_read.</li>'
      + '<li>Generate Access Token; in the popup opt in to all current and future businesses, Pages and Instagram accounts.</li>'
      + '<li>Blue i next to the token, Open in Access Token Tool, Extend Access Token. Copy the long token.</li>'
      + '<li>On the Mac Mini, save it as plain text at ~/Desktop/meta-token.txt and ask Claude in the project to put it in place. Never paste it into a chat.</li></ol>'
    : '<strong>Next step</strong>: ask Claude in the project to look at the Mini log ~/runner/logs/meta-nightly.log and the GitHub Watchdog run.';
  return {
    name: `Meta reporting collection has stopped (${today})`,
    due_on: today,
    html_notes: '<body>' + (tokenTrouble(reasons)
      ? 'The Facebook token the nightly collection uses has stopped working, so collection has stopped and the reports and the desk will go out of date.\n\n'
      : 'The watchdog found no Meta collection for two days running, so the reports and the desk are out of date.\n\n')
      + (reasons.length ? `<strong>What the checks said</strong><ul>${reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>\n` : '')
      + steps
      + '\n\nThis task closes itself once collection is running again.</body>',
  };
}

function readState(file) {
  try { return fs.readFileSync(file, 'utf8').trim() || null; } catch { return null; }
}
function writeState(file, gid) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (gid) fs.writeFileSync(file, gid + '\n'); else fs.rmSync(file, { force: true });
}

async function openTaskGid(api, file) {
  const gid = readState(file);
  if (!gid) return null;
  try {
    const t = await api.call('GET', `/tasks/${gid}?opt_fields=completed`);
    if (t && !t.completed) return gid;
  } catch (e) {
    // Deleted, or out of the token's reach: Asana answers 404, or 403 "You do
    // not have access to this task" for a deleted one (18-21 Dec 2026 the
    // watchdog stuck on such a task for four days and opened no new one).
    if (!/Asana 40[34]/.test(e.message)) throw e;
  }
  writeState(file, null);
  return null;
}

async function run({ mode, input = '', api, stateFile = DEFAULT_STATE, assignee, today = new Date().toISOString().slice(0, 10), log = console.log }) {
  const open = await openTaskGid(api, stateFile);
  if (mode === 'stale') {
    if (open) { log(`Asana: collection-stopped task ${open} is still open - no new one`); return { action: 'kept', gid: open }; }
    const t = taskFor(reasonsOf(input), today);
    const created = await api.call('POST', '/tasks', { ...t, assignee, workspace: WORKSPACE });
    writeState(stateFile, created.gid);
    log(`Asana: opened collection-stopped task ${created.gid}`);
    return { action: 'created', gid: created.gid };
  }
  if (mode === 'fresh') {
    if (!open) return { action: 'none' };
    await api.call('POST', `/tasks/${open}/stories`, { text: `Meta collection is running again (checked ${today}). Closing this task.` });
    await api.call('PUT', `/tasks/${open}`, { completed: true });
    writeState(stateFile, null);
    log(`Asana: collection is back - closed task ${open}`);
    return { action: 'closed', gid: open };
  }
  throw new Error('usage: collect-alert-task.js --stale|--fresh');
}

module.exports = { run, reasonsOf, taskFor, WORKSPACE, openTaskGid, readState, writeState };

if (require.main === module) {
  (async () => {
    const { loadEnv } = require('../lib/graph');
    loadEnv();
    const token = process.env.ASANA_TOKEN;
    if (!token) { console.log('Asana: no ASANA_TOKEN - no task made'); return; }
    const A = require('../lib/asana');
    const mode = process.argv.includes('--stale') ? 'stale' : process.argv.includes('--fresh') ? 'fresh' : '';
    const input = mode === 'stale' && !process.stdin.isTTY ? fs.readFileSync(0, 'utf8') : '';
    await run({ mode, input, api: A.client(token), assignee: A.ASSIGNEE });
  })().catch((e) => { console.log(`Asana collection-stopped task failed: ${e.message}`); process.exitCode = 1; });
}
