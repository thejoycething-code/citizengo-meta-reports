#!/usr/bin/env node
'use strict';
// Link in bio self-check [22 Dec 2026, Chris: "is there more we can do to
// improve this feature?" after the embryo campaign went missing from
// /links/uk on 17 Dec]. Answers: does every country page show the campaigns
// launched to its lists this week?
//
// A page learns of new campaigns from two places: our collected posts
// (link_posts) and the email launches the Mini pulls from Looker each night
// (engine_cache 'email:campaigns', lib/bio.js launchesFor). This finds:
//   - the email launch list not updated for MAX_AGE_DAYS (the nightly pull
//     on the Mini has stopped, so new campaigns would stop appearing);
//   - a campaign launched by email in the last WEEK_DAYS that its country's
//     page doesn't show, unless a person removed or closed it, or it is
//     closed in Asana, quiet, won or ended (those are on purpose).
//
//   node scripts/check-bio.js            print, exit 1 when something's wrong
//   node scripts/check-bio.js --task     also open ONE Asana task for Chris
//                                        (My Tasks, due today) while wrong,
//                                        and close it once all is well
//
// Run by the Mini's 09:00 watchdog (scripts/mini-collect.sh). Needs
// SUPABASE_URL and SUPABASE_SERVICE_KEY; the task needs ASANA_TOKEN.

const os = require('os');
const path = require('path');
const B = require('../lib/bio');

const MAX_AGE_DAYS = 2;
const WEEK_DAYS = 7;
// Left off on purpose: a person's call, Asana, or no signatures for 14 days.
const ON_PURPOSE = new Set(['removed', 'closed', 'asana', 'quiet', 'won_old', 'ended', 'not_yet']);
const STATE = path.join(os.homedir(), 'runner', 'state', 'bio-check-task');

// What's wrong, as lines for a person. Pure apart from B.load (store reads).
async function problems(store, { now = Date.now(), cfg = require('../lib/countries').CFG } = {}) {
  const out = [];
  const emailed = await store.engineCacheGet('email:campaigns').catch(() => null);
  const at = Date.parse((emailed && (emailed.computed_at || (emailed.value && emailed.value.at))) || '');
  if (!at) out.push('The email launch list (Looker pull on the Mini) is missing, so new campaigns only appear once a post linking them is collected.');
  else if (now - at > MAX_AGE_DAYS * 864e5) out.push(`The email launch list hasn't updated since ${new Date(at).toISOString().slice(0, 10)} (the Mini's nightly Looker pull), so new campaigns only appear once a post linking them is collected.`);
  const items = (emailed && emailed.value && emailed.value.items) || [];
  const teams = (await store.engineTeams()) || [];
  for (const b of (await store.engineBios()) || []) {
    const team = teams.find((t) => t.id === b.team_id);
    if (!team) continue;
    const lists = B.listsFor(team.id, cfg);
    const week = B.launchesFor(items, { lists, now, days: WEEK_DAYS });
    if (!week.length) continue;
    const bio = await store.engineBio({ team_id: team.id });
    if (!bio || bio.auto === false) continue;
    const L = await B.load(store, { team, bio, now });
    const shown = new Set(L.shown.map((i) => String(i.petition_id)));
    for (const w of week) {
      if (shown.has(w.petition_id)) continue;
      const it = L.all.find((i) => String(i.petition_id) === w.petition_id);
      if (it && ON_PURPOSE.has(it.why)) continue;
      out.push(`/links/${bio.slug}: "${w.title || 'Petition ' + w.petition_id}" (petition ${w.petition_id}, launched ${w.posted_at.slice(0, 10)}) isn't on the page${it ? ` (${it.why || 'cut by the page limit'})` : ''}.`);
    }
  }
  return out;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function taskFor(lines, today) {
  return {
    name: `Link in bio is missing new campaigns (${today})`,
    due_on: today,
    html_notes: `<body>The daily Link in bio check found:<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>\n<strong>Next step</strong>: ask Claude in the project to look at it.\n\nThis task closes itself once the check is clean.</body>`,
  };
}

// Same rules as the collection task (scripts/collect-alert-task.js): one open
// task at most, closed with a comment when all is well.
async function sync({ lines, api, assignee, stateFile = STATE, today = new Date().toISOString().slice(0, 10), log = console.log }) {
  const A = require('./collect-alert-task');
  const open = await A.openTaskGid(api, stateFile);
  if (lines.length) {
    if (open) { log(`Asana: Link in bio task ${open} is still open - no new one`); return { action: 'kept', gid: open }; }
    const created = await api.call('POST', '/tasks', { ...taskFor(lines, today), assignee, workspace: A.WORKSPACE });
    A.writeState(stateFile, created.gid);
    log(`Asana: opened Link in bio task ${created.gid}`);
    return { action: 'created', gid: created.gid };
  }
  if (!open) return { action: 'none' };
  await api.call('POST', `/tasks/${open}/stories`, { text: `The Link in bio check is clean again (${today}). Closing this task.` });
  await api.call('PUT', `/tasks/${open}`, { completed: true });
  A.writeState(stateFile, null);
  log(`Asana: Link in bio is fine again - closed task ${open}`);
  return { action: 'closed', gid: open };
}

module.exports = { problems, taskFor, sync, MAX_AGE_DAYS, WEEK_DAYS };

if (require.main === module) {
  (async () => {
    const { loadEnv } = require('../lib/graph');
    loadEnv();
    const { supabaseStore } = require('../lib/store');
    const store = supabaseStore({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_KEY });
    const lines = await problems(store);
    if (lines.length) for (const l of lines) console.log(`Link in bio: ${l}`);
    else console.log('Link in bio: every page shows this week\'s new campaigns.');
    if (process.argv.includes('--task')) {
      if (!process.env.ASANA_TOKEN) console.log('Asana: no ASANA_TOKEN - no task made');
      else { const A = require('../lib/asana'); await sync({ lines, api: A.client(process.env.ASANA_TOKEN), assignee: A.ASSIGNEE }); }
    }
    if (lines.length) process.exitCode = 1;
  })().catch((e) => { console.log(`Link in bio check failed: ${e.message}`); process.exitCode = 3; });
}
