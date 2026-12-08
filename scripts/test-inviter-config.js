#!/usr/bin/env node
'use strict';
// inviter_config and update_inviter_config, against an in-memory store, plus
// the Page Inviter extension's origin. No database or network needed.
//
// The write tool is the only write on the MCP request path, so the refusals
// are tested as carefully as the successes: who may write, what may be written,
// and that a refused or previewed change leaves the table untouched.

const path = require('path');
const fs = require('fs');
const { callTool, TOOLS, visibleTools } = require('../mcp/tools');
const { problems } = require('../mcp/inviter-tools');
const { originAllowed } = require('../lib/origin');

let pass = 0; let fail = 0;
const check = (name, ok, detail) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  ok ? pass++ : fail++;
};

// The seed the extension ships with, so the validator is proven against the
// real thing rather than a fixture that could drift from it.
function seedConfig() {
  const file = path.join(__dirname, '..', '..', 'citizengo-page-inviter', 'config.default.js');
  if (fs.existsSync(file)) {
    const vm = require('vm');
    const ctx = vm.createContext({});
    vm.runInContext(fs.readFileSync(file, 'utf8') + '\nthis.D = CGO_DEFAULT_CONFIG;', ctx);
    return JSON.parse(JSON.stringify(ctx.D));
  }
  return {
    configVersion: 1, minExtensionVersion: '2.3.0', killSwitch: false, notice: '',
    inviteWords: ['invite'], closeWords: ['close'], supportedLangs: ['en'],
    limitPatterns: ['try again later'], pageLimitPatterns: ['no more invitations to like this page'],
    reactSummaryPatterns: ['see who reacted'],
    postLinkPattern: '/(posts|reel)\\b',
    reactions: { 1635855486666999: 'rLike' },
    selectors: {
      row: 'div', toolbar: '[role="toolbar"]', tab: '[role="tab"]', dialog: '[role="dialog"]',
      alerts: '[role="dialog"]', limitLink: 'a', reactionIcon: '/reaction/image/(\\d+)', pageIdInHtml: '"delegate_page_id":"(\\d+)"',
    },
    newRowsMargin: 10,
    routes: {
      feed_grid: { url: 'https://business.facebook.com/latest/posts/feed_and_grid?asset_id={pageId}', match: 'feed_and_grid' },
      prodash: { url: 'https://www.facebook.com/professional_dashboard/content/content_library/', match: 'content_library' },
      notifications: { url: 'https://www.facebook.com/notifications', match: 'notifications' },
    },
  };
}

function memoryStore(initial) {
  const rows = [{ id: 1, config: initial, note: 'seed', updated_at: '2026-10-06T08:00:00Z' }];
  let inserts = 0;
  return {
    rows,
    get inserts() { return inserts; },
    // Stale on purpose: proves the banner never reaches the extension's JSON.
    async freshness() { return { latest: '2026-09-01', recentFailures: 0 }; },
    async loadAll() {
      return {
        pages: [{ page_id: '105872884133170', name: 'Citizen GO UK', platform: 'facebook', is_active: true },
          { page_id: '434058216680321', name: 'CitizenGO', platform: 'facebook', is_active: true }],
        posts: [
          { post_id: '1_a', page_id: '105872884133170', created_time: new Date(Date.now() - 2 * 864e5).toISOString(), permalink_url: 'https://www.facebook.com/1/posts/a', message: 'secret copy' },
          { post_id: '1_b', page_id: '105872884133170', created_time: new Date(Date.now() - 90 * 864e5).toISOString(), permalink_url: 'https://www.facebook.com/1/posts/b', message: 'old' },
        ],
        metrics: [
          { post_id: '1_a', page_id: '105872884133170', collected_date: '2026-10-05', reactions_total: 70, views_total: 999 },
          { post_id: '1_a', page_id: '105872884133170', collected_date: '2026-10-06', reactions_total: 74, views_total: 1200 },
        ],
      };
    },
    async inviterConfigs(limit = 1) { return rows.slice().sort((a, b) => b.id - a.id).slice(0, limit); },
    async inviterConfigById(id) { return rows.find((r) => r.id === Number(id)) || null; },
    async insertInviterConfig({ config, note }) {
      inserts++;
      const row = { id: rows.length + 1, config, note, updated_at: new Date().toISOString() };
      rows.push(row);
      return row;
    },
  };
}

async function main() {
  const seed = seedConfig();

  console.log('\n1. The seed config');
  check('the extension\'s built-in config passes validation', problems(seed).length === 0, problems(seed).join(' '));
  check('both tools are registered', ['inviter_config', 'update_inviter_config'].every((n) => TOOLS.some((t) => t.name === n)));

  console.log('\n2. Reading (inviter_config)');
  const store = memoryStore(seed);
  const r = await callTool(store, 'inviter_config', {}, { who: 'campaigner' });
  let parsed = null; try { parsed = JSON.parse(r.text); } catch (e) { /* checked below */ }
  check('the text is bare JSON the extension can parse, even when data is stale', parsed && parsed.configVersion === seed.configVersion);
  check('the config is also returned as structured content', r.structured && r.structured.config && r.structured.row === 1);
  const h = await callTool(store, 'inviter_config', { history: true }, { who: 'campaigner' });
  check('history lists versions with their notes', /\| 1 \(live\) \|/.test(h.text) && /seed/.test(h.text));

  console.log('\n3. Who may write');
  delete process.env.INVITER_CONFIG_ADMINS;
  let u = await callTool(store, 'update_inviter_config', { note: 'x', set: { notice: 'hi' } }, { who: 'Chris' });
  check('nobody may write while INVITER_CONFIG_ADMINS is unset', u.isError && store.inserts === 0, u.text);
  process.env.INVITER_CONFIG_ADMINS = 'Chris, maintainer@example.org';
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { notice: 'hi' } }, { who: 'invite-to-like-extension' });
  check('the extension\'s own token cannot write', u.isError && store.inserts === 0);
  check('a refused request is routed to the maintainer named in the config, or the fallback contact',
    /Only .+ can change/.test(u.text) && /Send the request/.test(u.text), u.text.slice(0, 90));
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { notice: 'hi' } }, {});
  check('an unnamed caller cannot write', u.isError && store.inserts === 0);

  console.log('\n4. What may be written');
  u = await callTool(store, 'update_inviter_config', { set: { notice: 'hi' } }, { who: 'chris' });
  check('a note is required', u.isError && store.inserts === 0);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { limitPatterns: ['(unclosed'] } }, { who: 'chris' });
  check('a pattern that does not compile is refused', u.isError && /not a valid pattern/.test(u.text) && store.inserts === 0);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { bogus: 1 } }, { who: 'chris' });
  check('an unknown setting is refused', u.isError && store.inserts === 0);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { routes: { feed_grid: { url: 'https://evil.example/{pageId}' } } } }, { who: 'chris' });
  check('a route off facebook.com is refused', u.isError && /facebook\.com/.test(u.text) && store.inserts === 0);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { selectors: { reactionIcon: '/reaction/image/' } } }, { who: 'chris' });
  check('a selector pattern without its capture group is refused', u.isError && store.inserts === 0);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { killSwitch: 'yes' } }, { who: 'chris' });
  check('a wrongly-typed switch is refused', u.isError && store.inserts === 0);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { configVersion: 99 } }, { who: 'chris' });
  check('configVersion cannot be set by hand', u.isError && store.inserts === 0);

  console.log('\n5. Changes that are allowed');
  u = await callTool(store, 'update_inviter_config', { note: 'Polish button renamed', add: { inviteWords: ['Zaproś do polubienia'] }, dry_run: true }, { who: 'Chris' });
  check('a dry run previews without saving', !u.isError && /Preview/.test(u.text) && store.inserts === 0, u.text.split('\n')[0]);
  u = await callTool(store, 'update_inviter_config', { note: 'Polish button renamed', add: { inviteWords: ['Zaproś do polubienia', 'INVITE'] } }, { who: 'Chris' });
  const live = (await store.inviterConfigs(1))[0];
  check('adding a word saves a new version', !u.isError && store.inserts === 1 && live.config.inviteWords.includes('Zaproś do polubienia'), u.text.split('\n')[0]);
  check('a word already present (any case) is not duplicated', live.config.inviteWords.filter((w) => w.toLowerCase() === 'invite').length === 1);
  check('configVersion goes up by one', live.config.configVersion === seed.configVersion + 1);
  check('the note records who made the change', /— Chris$/.test(live.note), live.note);
  check('earlier versions are kept', store.rows.length === 2 && store.rows[0].config.inviteWords.length === seed.inviteWords.length);
  u = await callTool(store, 'update_inviter_config', { note: 'Pause', set: { killSwitch: true, notice: 'Facebook is limiting invites this week' } }, { who: 'maintainer@example.org' });
  check('a Google sign-in on the list can pause everyone', !u.isError && (await store.inviterConfigs(1))[0].config.killSwitch === true);
  u = await callTool(store, 'update_inviter_config', { note: 'again', set: { killSwitch: true } }, { who: 'chris' });
  check('a change that changes nothing is not saved', !u.isError && store.inserts === 2);
  u = await callTool(store, 'update_inviter_config', { note: 'Undo', revert_to: 1 }, { who: 'chris' });
  const reverted = (await store.inviterConfigs(1))[0].config;
  check('revert_to brings back an earlier version as a new row', !u.isError && reverted.killSwitch === false && reverted.configVersion === seed.configVersion + 3 && store.inserts === 3);

  u = await callTool(store, 'update_inviter_config', { note: 'Contact', set: { maintainerName: 'Christopher Joyce', maintainerEmail: 'maintainer@example.org' } }, { who: 'chris' });
  check('the maintainer\'s name and email can be added to a config saved before they existed', !u.isError, u.text.split('\n')[0]);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { notice: 'hi' } }, { who: 'someone-else' });
  check('after that, refusals name Christopher and his email', /Christopher Joyce \(maintainer@example\.org\)/.test(u.text));
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { maintainerEmail: 'not an email' } }, { who: 'chris' });
  check('a malformed maintainer email is refused', u.isError);

  // Settings added with extension 2.11 and 2.12.
  const base = (await store.inviterConfigs(1))[0].config;
  const old = JSON.parse(JSON.stringify(base));
  for (const k of ['subtitles', 'captchaPatterns', 'moreCommentsPatterns', 'captchaSelector', 'photoLinkPattern']) delete old[k];
  delete old.routes.page_feed; delete old.routes.photos;
  check('a config saved before 2.11 (none of the new settings) is still valid', problems(old).length === 0, problems(old).join(' '));
  const n0 = store.inserts;
  store.rows.push({ id: store.rows.length + 1, config: old, note: 'pre-2.11', updated_at: '2026-10-06T09:00:00Z' });
  u = await callTool(store, 'update_inviter_config', { note: 'x', add: { subtitles: ['Hello'] } }, { who: 'chris' });
  check('adding to a list the live config lacks is refused, so the built-in list is not wiped', u.isError && /set with the whole list/.test(u.text) && store.inserts === n0, u.text);
  u = await callTool(store, 'update_inviter_config', { note: 'subtitles', set: { subtitles: ['Growing CitizenGO, one invite at a time', 'Turning likes into followers'] } }, { who: 'chris' });
  check('the popup subtitles can be set', !u.isError && (await store.inviterConfigs(1))[0].config.subtitles.length === 2, u.text.split('\n')[0]);
  u = await callTool(store, 'update_inviter_config', { note: 'more', add: { subtitles: ['Small invites, big movement'] } }, { who: 'chris' });
  check('then added to', !u.isError && (await store.inviterConfigs(1))[0].config.subtitles.length === 3, u.text.split('\n')[0]);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { subtitles: ['x'.repeat(121)] } }, { who: 'chris' });
  check('a subtitle longer than 120 characters is refused', u.isError);
  u = await callTool(store, 'update_inviter_config', { note: 'x', add: { captchaPatterns: ['(unclosed'] } }, { who: 'chris' });
  check('captcha wording must be a valid pattern (and the live config needs the list first)', u.isError);
  u = await callTool(store, 'update_inviter_config', { note: 'x', set: { routes: { photos: { url: 'https://evil.example/{pageId}/photos', match: 'photos' } } } }, { who: 'chris' });
  check('the photos route must stay on facebook.com', u.isError && /facebook\.com/.test(u.text));

  console.log('\n7. The extension\'s own token is limited to Page Inviter tools');
  const ext = { who: 'invite-to-like-extension' };
  const seen = visibleTools(ext.who).map((t) => t.name).sort();
  check('it sees only the inviter tools', JSON.stringify(seen) === JSON.stringify(['inviter_config', 'inviter_done', 'inviter_pages', 'inviter_posts', 'inviter_report_done', 'inviter_report_usage', 'update_inviter_config']), seen.join(', '));
  check('everyone else still sees every tool', visibleTools('chris').length === TOOLS.length);
  let refused = null;
  try { await callTool(store, 'top_posts', {}, ext); } catch (e) { refused = e; }
  check('calling a reporting tool with it is refused', refused && refused.code === 'FORBIDDEN_TOOL', refused && refused.message);
  const pg = await callTool(store, 'inviter_pages', {}, ext);
  const pgs = JSON.parse(pg.text).pages;
  check('inviter_pages returns names and IDs only', pgs.length === 2 && pgs.every((p) => JSON.stringify(Object.keys(p)) === '["page_id","name"]') && pgs.some((p) => p.name === 'CitizenGO'));
  const po = await callTool(store, 'inviter_posts', { page_id: '105872884133170', days: 60 }, ext);
  const posts = JSON.parse(po.text).posts;
  check('inviter_posts returns recent posts with their latest reaction total', posts.length === 1 && posts[0].reactions_total === 74 && posts[0].permalink_url.endsWith('/posts/a'));
  check('and nothing else: no views, no post text', !/views|secret copy/.test(po.text), po.text);
  const nope = await callTool(store, 'inviter_posts', { page_id: '999999999' }, ext);
  check('a Page that is not collected says so rather than looking empty', JSON.parse(nope.text).collected === false);

  console.log('\n6. The extension\'s origin');
  check('the Page Inviter extension is allowed', originAllowed('chrome-extension://gndfogfkkcpphoddibbooeoclgkgmcef', { headers: {} }));
  check('any other extension is refused', !originAllowed('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { headers: {} }));
  check('a lookalike with a path is refused', !originAllowed('chrome-extension://gndfogfkkcpphoddibbooeoclgkgmcef/x', { headers: {} }));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
