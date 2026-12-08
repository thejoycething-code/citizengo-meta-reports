#!/usr/bin/env node
'use strict';
// inviter_report_done and inviter_done against an in-memory store: the record the Page
// Inviter's copies share of Pages and posts already handled. No database or network needed.
const { callTool } = require('../mcp/tools');

let pass = 0; let fail = 0;
const check = (name, ok, detail) => { console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`); ok ? pass++ : fail++; };

const table = new Map();
const store = {
  async upsertInviterDone(rows) { for (const r of rows) table.set(`${r.page_id}|${r.item}`, r); return rows.length; },
  async inviterDone(pageId) { return [...table.values()].filter((r) => r.page_id === pageId); },
};
const ext = { who: 'invite-to-like-extension' };
const FR = '702065149817690';
const chris = { user_email: 'Chris@Example.org', device_id: 'mini-1234-abcd', extension_version: '1.7' };
const paul = { user_email: 'paul@example.org', device_id: 'paul-5678-efgh', extension_version: '1.7' };
const read = async (pageId) => JSON.parse((await callTool(store, 'inviter_done', { page_id: pageId }, ext)).text);

(async () => {
  console.log('1. Reporting what was handled');
  let r = await callTool(store, 'inviter_report_done', { ...chris, page_id: FR, posts: [
    { post_id: '1234567890123', reactions: 310 },
    { post_id: '2234567890123', reactions: 12 },
  ] }, ext);
  check('the extension\'s own token can report posts', !r.isError && JSON.parse(r.text).saved === 2, r.text);
  r = await callTool(store, 'inviter_report_done', { ...chris, page_id: FR, page_reactions: 4120 }, ext);
  check('and a finished Page', !r.isError && table.has(`${FR}|page`));
  check('email is lower-cased', table.get(`${FR}|page`).user_email === 'chris@example.org');
  r = await callTool(store, 'inviter_report_done', { ...paul, page_id: FR, posts: [{ post_id: '1234567890123', reactions: 330 }] }, ext);
  check('a later report for a post replaces the earlier one', table.get(`${FR}|1234567890123`).reactions === 330 && table.get(`${FR}|1234567890123`).user_email === 'paul@example.org');
  r = await callTool(store, 'inviter_report_done', { ...chris, page_id: FR, posts: [
    { post_id: 'abc', reactions: 5 }, { post_id: '3234567890123', reactions: -1 }, { post_id: '4234567890123', reactions: 2.5 },
  ] }, ext);
  check('bad post IDs and counts are skipped', JSON.parse(r.text).saved === 0 && JSON.parse(r.text).skipped === 3, r.text);
  r = await callTool(store, 'inviter_report_done', { ...chris, page_id: FR, posts: [{ post_id: '5234567890123', reactions: 1 }, { post_id: '5234567890123', reactions: 4 }] }, ext);
  check('the same post twice in one report: the last wins', table.get(`${FR}|5234567890123`).reactions === 4);
  r = await callTool(store, 'inviter_report_done', { ...chris, page_id: 'France', posts: [] }, ext);
  check('a bad Page ID is refused', r.isError);
  r = await callTool(store, 'inviter_report_done', { ...chris, page_id: FR, page_reactions: -5 }, ext);
  check('a bad Page total is refused', r.isError);
  r = await callTool(store, 'inviter_report_done', { ...chris, user_email: 'not an email', page_id: FR }, ext);
  check('a bad email is refused', r.isError);
  r = await callTool(store, 'inviter_report_done', { ...chris, device_id: 'x', page_id: FR }, ext);
  check('a bad device ID is refused', r.isError);
  r = await callTool(store, 'inviter_report_done', { ...chris, page_id: FR, posts: new Array(501).fill({ post_id: '1234567890123', reactions: 1 }) }, ext);
  check('more than 500 posts is refused', r.isError);

  console.log('\n2. Reading the shared record');
  const d = await read(FR);
  check('the Page total and who finished it', d.page && d.page.reactions === 4120 && d.page.by === 'chris' && !!d.page.at, JSON.stringify(d.page));
  check('each post\'s latest total', d.posts['1234567890123'] === 330 && d.posts['2234567890123'] === 12, JSON.stringify(d.posts));
  check('no emails in the answer', !/@/.test(JSON.stringify(d)));
  const empty = await read('154268578340');
  check('a Page nobody has handled: no Page record, no posts', empty.page === null && Object.keys(empty.posts).length === 0);
  r = await callTool(store, 'inviter_done', { page_id: 'x' }, ext);
  check('a bad Page ID is refused', r.isError);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
