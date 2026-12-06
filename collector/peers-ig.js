#!/usr/bin/env node
'use strict';
// Peer watch: reads the public Instagram posts of peer organisations listed in
// config/peers-ig.json through the Graph API's business_discovery field, and
// stores them in the peer_ig_* tables (sql/peer-schema.sql).
//
// Official and free: business_discovery is called AS our own linked Instagram
// account, reads only public Business/Creator profiles, and costs nothing. One
// call per peer returns the profile and its latest posts, so ~60 peers is ~60
// calls a week, well inside our Instagram rate limit. Personal (non-business)
// accounts cannot be read this way; they are recorded as not_business.
//
// Opponents (30 Oct 2026): --list opponents reads config/opponents-ig.json, a
// separate list of organisations campaigning against us, stored with stance
// 'opponent' (sql/opponent-schema.sql). Collection was authorised by Christopher
// Joyce on 31 Oct 2026; OPPONENTS_IG_ENABLED stays the switch, so turning it off
// makes the opponents list a dry run again (its log then names no posts). Each
// stored run ends by deleting opponent posts older than 120 days.
//
// Usage:
//   node collector/peers-ig.js [--dry-run] [--list allies|opponents] [--only handle1,handle2] [--posts 50]
// Env: META_TOKENS (or META_TOKEN), SUPABASE_URL, SUPABASE_SERVICE_KEY,
//      PEER_IG_VIA (optional: our Instagram username to call as; default the
//      first linked account found, preferring citizengo_uk),
//      PEER_IG_VIA_ID (optional: our Instagram user id to call as; tried first).

const fs = require('fs');
const path = require('path');
const { loadEnv, makeClient } = require('../lib/graph');
const { withRetry } = require('../lib/retry');

const VERSION = process.env.GRAPH_VERSION || 'v23.0';
const LISTS = {
  allies: path.join(__dirname, '..', 'config', 'peers-ig.json'),
  opponents: path.join(__dirname, '..', 'config', 'opponents-ig.json'),
};
const LIST = LISTS.allies;
const MEDIA_FIELDS = 'id,caption,like_count,comments_count,media_type,media_product_type,permalink,timestamp';
// 37A (4 Nov): the post's picture for Listening's wall, from the same call.
const MEDIA_FIELDS_PIC = `${MEDIA_FIELDS},media_url`;
const PREFERRED_VIA = ['citizengo_uk', 'citizengo'];

function args(argv) {
  const out = { dryRun: false, only: null, posts: 50, list: 'allies', countries: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') out.dryRun = true;
    else if (argv[i] === '--only') out.only = String(argv[++i] || '').split(',').map(norm).filter(Boolean);
    else if (argv[i] === '--list') out.list = LISTS[argv[i + 1]] ? argv[++i] : (() => { throw new Error(`--list must be one of ${Object.keys(LISTS).join(', ')}`); })();
    // --countries UK,IE: only those watch countries (the 13:00 run reads the UK only).
    else if (argv[i] === '--countries') out.countries = String(argv[++i] || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
    // --abroad: every country but the UK; --slice 2/6: the third of six interleaved
    // parts of the list. Instagram allows our app ~200 calls an hour, so the
    // countries abroad are read a slice at a time through the day (2 Dec 2026).
    else if (argv[i] === '--abroad') out.abroad = true;
    // --per-run 70: read the lists abroad in turn, about this many calls a run
    // (Chris, 6 Dec 2026: up to 200 a list). Each hourly run takes the next slice.
    else if (argv[i] === '--per-run') out.perRun = Math.max(10, Number(argv[++i]) || 70);
    else if (argv[i] === '--slice') { const m = /^(\d+)\/(\d+)$/.exec(String(argv[++i] || '')); if (!m || +m[1] >= +m[2]) throw new Error('--slice is k/n with k < n'); out.slice = [+m[1], +m[2]]; }
    else if (argv[i] === '--posts') out.posts = Math.max(1, Math.min(100, Number(argv[++i]) || 50));
  }
  return out;
}

function norm(h) {
  return String(h || '').trim().replace(/^@/, '').toLowerCase();
}

// One list: a file's rows, or (by side name) the base file plus every
// config/watch/<country>.json (lib/watchlists.js, Chris 2 Dec 2026).
function loadList(file = LIST) {
  const side = Object.keys(LISTS).find((k) => LISTS[k] === file);
  const rows = side ? require('../lib/watchlists').rows(side) : JSON.parse(fs.readFileSync(file, 'utf8'));
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const username = norm(r.handle);
    if (!username || seen.has(username)) continue;
    if (/citizengo|hazteoir/.test(username)) continue;  // our own accounts are collected elsewhere
    seen.add(username);
    // Scotland (Listening D1, 22 Nov 2026): an entry may give "candidates", other
    // spellings of the handle, and "match", words the account's own name must
    // contain. The first spelling that answers with a matching name is used.
    const more = (r.candidates || []).map(norm).filter((h) => h && !seen.has(h));
    more.forEach((h) => seen.add(h));
    out.push({ username, label: r.name || null, country: r.country || null, topic: r.group || null,
      ...(more.length || r.match ? { candidates: more, match: (r.match || []).map(String) } : {}) });
  }
  return out;
}

// Pure: the accounts abroad (not UK), and one interleaved slice of them, so each
// slice mixes countries and every account comes round once in n slices.
// Which slice this hour's run reads: runs happen every hour but the UK ones
// (06 and 13 London), so run k of the day counts on from yesterday's last and
// every slice comes round in turn whatever the number of slices.
const SKIP_HOURS = [6, 13];
function autoSlice(n, now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' }).format(now));
  const perDay = 24 - SKIP_HOURS.length;
  const run = Math.floor(now.getTime() / 864e5) * perDay + (hour - SKIP_HOURS.filter((h) => h < hour).length);
  return [((run % n) + n) % n, n];
}

function sliceList(list, opts) {
  let l = opts.abroad ? list.filter((p) => String(p.country || 'UK').toUpperCase() !== 'UK') : list;
  if (opts.perRun && !opts.slice) {
    const calls = l.reduce((t, p) => t + 1 + (p.candidates || []).length, 0);
    opts = { ...opts, slice: autoSlice(Math.max(1, Math.ceil(calls / opts.perRun)), opts.now || new Date()) };
  }
  if (opts.slice) {
    const [k, n] = opts.slice;
    l = l.slice().sort((a, b) => a.username.localeCompare(b.username)).filter((p, i) => i % n === k);
  }
  return l;
}

// The opponents list stays a dry run until the data-protection sign-off turns
// it on. Pure, so the test pins the gate.
function gate(opts, env = process.env) {
  if (opts.list !== 'opponents') return opts;
  const enabled = String(env.OPPONENTS_IG_ENABLED || '').trim() === 'true';
  return { ...opts, dryRun: opts.dryRun || !enabled, quiet: !enabled, gated: !enabled };
}

// Our linked Instagram account to call business_discovery as.
async function findVia(get, wanted) {
  const res = await get('/me/accounts', { fields: 'instagram_business_account{id,username}', limit: 100 });
  if (!res.ok) throw new Error(`could not list Pages (${res.error ? res.error.message : 'unknown'})`);
  const linked = ((res.body && res.body.data) || [])
    .map((p) => p.instagram_business_account)
    .filter((ig) => ig && ig.id);
  if (!linked.length) throw new Error('no Instagram account is linked to any Page this token can read');
  const order = wanted ? [norm(wanted)] : PREFERRED_VIA;
  for (const name of order) {
    const hit = linked.find((ig) => norm(ig.username) === name);
    if (hit) return hit;
  }
  if (wanted) throw new Error(`PEER_IG_VIA @${norm(wanted)} is not linked to any Page this token can read`);
  return linked[0];
}

// Graph error -> status we store. 110/2207013 is "not a business account";
// a handle that does not exist comes back as 110 too, with a different message.
function classify(error) {
  if (!error) return 'ok';
  const msg = String(error.message || '').toLowerCase();
  if (error.error_subcode === 2207013 || msg.includes('business or creator')) return 'not_business';
  if (msg.includes('cannot be found') || msg.includes('does not exist') || msg.includes('invalid user id')) return 'not_found';
  if (error.code === 4 || error.code === 17 || error.code === 32 || error.code === 613) return 'rate_limited';
  return 'error';
}

// Pure: does the account's own display name contain one of the match phrases?
// The handle alone never counts: anyone can register a lookalike handle.
function nameMatches(name, handle, match = []) {
  const n = (x) => String(x || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const hay = n(name);
  return !!hay && match.some((m) => n(m) && hay.includes(n(m)));
}

async function discover(get, viaId, username, posts) {
  const ask = (mf) => get(`/${viaId}`, { fields: `business_discovery.username(${username}){id,username,name,followers_count,media_count,media.limit(${posts}){${mf}}}` });
  let res = await ask(MEDIA_FIELDS_PIC);
  // If Meta ever refuses the picture field, collect as before without it.
  if (!res.ok && /media_url|field/i.test(String((res.error && res.error.message) || ''))) res = await ask(MEDIA_FIELDS);
  if (!res.ok) {
    const error = res.error || { message: res.transport_error || `HTTP ${res.status}` };
    return { status: classify(error), error: String(error.message || '').slice(0, 300) };
  }
  const bd = res.body && res.body.business_discovery;
  if (!bd) return { status: 'not_found', error: 'no business_discovery in response' };
  const media = ((bd.media && bd.media.data) || []).map((m) => ({
    media_id: m.id,
    username,
    media_type: m.media_type || null,
    media_product_type: m.media_product_type || null,
    caption: m.caption || null,
    permalink: m.permalink || null,
    timestamp: m.timestamp,
    // A video's media_url is the video itself, not a picture.
    thumbnail_url: m.media_type !== 'VIDEO' && m.media_url ? m.media_url : null,
    like_count: typeof m.like_count === 'number' ? m.like_count : null,
    comments_count: typeof m.comments_count === 'number' ? m.comments_count : null,
  })).filter((m) => m.media_id && m.timestamp);
  return {
    status: 'ok',
    profile: {
      ig_id: bd.id || null,
      name: bd.name || null,
      followers_count: typeof bd.followers_count === 'number' ? bd.followers_count : null,
      media_count: typeof bd.media_count === 'number' ? bd.media_count : null,
    },
    media,
  };
}

function makePg() {
  const base = String(process.env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required (or use --dry-run)');
  const upsert = async function upsert(table, rows, onConflict) {
    if (!rows.length) return;
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500);
      const res = await withRetry(`upsert ${table}`, async () => {
        const r = await fetch(`${base}/rest/v1/${table}?on_conflict=${onConflict}`, {
          method: 'POST',
          headers: {
            apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify(chunk),
        });
        const body = r.ok ? null : await r.json().catch(() => null);
        return { ok: r.ok, status: r.status, body };
      });
      if (!res.ok) {
        // Table names stay in the log, values do not.
        throw new Error(`write to ${table} failed (HTTP ${res.status} ${res.body && res.body.code ? res.body.code : ''})`);
      }
    }
  };
  // Retention for opponent data (sql/opponent-schema.sql purge_opponent_data).
  async function purge(days = 120) {
    const r = await fetch(`${base}/rest/v1/rpc/purge_opponent_data`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_days: days }),
    });
    if (!r.ok) throw new Error(`retention purge failed (HTTP ${r.status})`);
    const [row] = await r.json();
    return row || { posts_deleted: 0, ads_deleted: 0 };
  }
  return { upsert, purge };
}

async function run({ get, upsert, purge = null, list, opts, via, now = new Date(), log = console.log }) {
  via = via || await findVia(get, process.env.PEER_IG_VIA);
  log(`calling business_discovery as @${via.username} for ${list.length} peer account(s)`);

  const today = now.toISOString().slice(0, 10);
  const checkedAt = now.toISOString();
  const counts = { ok: 0, not_business: 0, not_found: 0, rate_limited: 0, error: 0, posts: 0 };

  for (const peer0 of list) {
    let peer = peer0;
    let r = await discover(get, via.id, peer.username, opts.posts);
    if (peer0.match) {
      // Try each spelling until one answers with the organisation's own name; write nothing for a miss.
      const spellings = [peer0.username, ...(peer0.candidates || [])];
      let hit = null;
      for (let i = 0; i < spellings.length; i++) {
        if (i) r = await discover(get, via.id, spellings[i], opts.posts);
        if (r.status === 'rate_limited') break;
        if (r.status === 'ok' && nameMatches(r.profile && r.profile.name, spellings[i], peer0.match)) { hit = spellings[i]; break; }
      }
      if (!hit) {
        if (r.status === 'rate_limited') { log('  stopping: rate limited; the rest wait for next run'); break; }
        log(`  ${peer0.label || peer0.username}: no matching account among ${spellings.map((h) => '@' + h).join(', ')} (skipped${r.status === 'ok' ? `; last answered as "${String((r.profile && r.profile.name) || '').slice(0, 60)}"` : `; ${r.status}`})`);
        continue;
      }
      peer = { ...peer0, username: hit };
    }
    counts[r.status] = (counts[r.status] || 0) + 1;
    const account = {
      username: peer.username, label: peer.label, country: peer.country, topic: peer.topic,
      stance: opts.list === 'opponents' ? 'opponent' : 'ally',
      last_status: r.status, last_error: r.error || null, last_checked_at: checkedAt,
      ...(r.profile || {}),
    };
    if (r.status !== 'ok') {
      log(`  @${peer.username}: ${r.status}${r.error ? ` (${r.error.slice(0, 90)})` : ''}`);
      if (!opts.dryRun) await upsert('peer_ig_accounts', [account], 'username');
      if (r.status === 'rate_limited') { log('  stopping: rate limited; the rest wait for next run'); break; }
      continue;
    }
    counts.posts += r.media.length;
    const top = r.media.reduce((a, m) => ((m.like_count || 0) + (m.comments_count || 0) > (a ? (a.like_count || 0) + (a.comments_count || 0) : -1) ? m : a), null);
    log(`  @${peer.username}${peer0.match ? ` ("${String(r.profile.name || '').slice(0, 60)}", ${peer.country || '?'})` : ''}: ${r.profile.followers_count ?? '?'} followers, ${r.media.length} posts`
      + (top && !opts.quiet ? `; top ${(top.like_count || 0) + (top.comments_count || 0)} (${top.permalink})` : ''));
    if (opts.dryRun) continue;
    await upsert('peer_ig_accounts', [account], 'username');
    const media = r.media.map(({ like_count, comments_count, ...m }) => m);
    // thumbnail_url needs sql/listen-pictures.sql; until it's run, write without it.
    try { await upsert('peer_ig_media', media, 'media_id'); }
    catch (e) { await upsert('peer_ig_media', media.map(({ thumbnail_url, ...m }) => m), 'media_id'); }
    await upsert('peer_ig_media_metrics', r.media.map((m) => ({
      media_id: m.media_id, collected_date: today,
      like_count: m.like_count, comments_count: m.comments_count,
      followers_count: r.profile.followers_count,
    })), 'media_id,collected_date');
  }

  if (opts.list === 'opponents' && !opts.dryRun && purge) {
    const p = await purge();
    log(`retention: deleted ${p.posts_deleted} opponent posts older than 120 days`);
  }
  log(`done: ${counts.ok} read, ${counts.not_business} not business, ${counts.not_found} not found, `
    + `${counts.rate_limited} rate limited, ${counts.error} errors; ${counts.posts} posts${opts.dryRun ? ' (dry run, nothing written)' : ''}`);
  return counts;
}

async function main() {
  loadEnv();
  const opts = gate(args(process.argv.slice(2)));
  if (opts.gated) console.log('opponents list: dry run only, nothing stored (OPPONENTS_IG_ENABLED is not set; it waits on the data-protection sign-off)');
  const tokens = String(process.env.META_TOKENS || process.env.META_TOKEN || '')
    .split(/[\n,]/).map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) throw new Error('META_TOKENS is not set');
  const { client, via } = await connect(tokens);
  let list = loadList(LISTS[opts.list]);
  if (opts.only) list = list.filter((p) => opts.only.includes(p.username));
  if (opts.countries) list = list.filter((p) => opts.countries.includes(String(p.country || '').toUpperCase()));
  list = sliceList(list, opts);
  const pg = opts.dryRun ? {} : makePg();
  const counts = await run({ get: client.get, upsert: pg.upsert, purge: pg.purge, list, opts, via });
  // Every account failing means something is wrong with the token or route, not the peers.
  if (list.length && counts.ok === 0) process.exitCode = 1;
}

// The token and our Instagram account to call as (also used by
// collector/listen-hashtags.js).
async function connect(tokens) {
  // One token per Business Portfolio: use the one that holds the account we
  // want to call as, falling back to the first linked account found.
  let client = null, via = null, fallback = null;
  // A direct id wins: some linked accounts (citizengo_uk among them) are not
  // listed by /me/accounts but are still readable, so try each token on it.
  const viaId = String(process.env.PEER_IG_VIA_ID || '').trim();
  if (viaId) {
    for (const token of tokens) {
      const c = makeClient({ token, version: VERSION });
      const r = await c.get(`/${viaId}`, { fields: 'id,username' });
      if (r.ok && r.body && r.body.id) { client = c; via = { id: r.body.id, username: r.body.username || viaId }; break; }
    }
    if (!client) console.log(`PEER_IG_VIA_ID ${viaId} is not readable with these tokens; falling back to a linked account`);
  }
  const wanted = process.env.PEER_IG_VIA ? [norm(process.env.PEER_IG_VIA)] : PREFERRED_VIA;
  for (const token of client ? [] : tokens) {
    const c = makeClient({ token, version: VERSION });
    const found = await findVia(c.get).catch(() => null);
    if (!found) continue;
    if (wanted.includes(norm(found.username))) { client = c; via = found; break; }
    if (!fallback) fallback = { c, found };
  }
  if (!client && process.env.PEER_IG_VIA) throw new Error(`PEER_IG_VIA @${wanted[0]} is not linked to any Page these tokens can read`);
  if (!client && fallback) ({ c: client, found: via } = fallback);
  if (!client) throw new Error('no token can see a linked Instagram account');
  return { client, via };
}

if (require.main === module) {
  main().catch((e) => { console.error(`peer watch failed: ${e.message}`); process.exit(1); });
}

module.exports = { sliceList, autoSlice, args, gate, norm, makePg, loadList, findVia, classify, discover, run, connect, nameMatches, LISTS };
