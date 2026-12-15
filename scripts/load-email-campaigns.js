#!/usr/bin/env node
'use strict';
// Recently emailed campaigns (Chris, 15 Dec 2026: "one [draft] is always on an
// existing campaign, and more often than not the most recent ones that have
// been emails"). One Looker pull on the Mini (scripts/link-signatures-mini.sh):
// signatures per email campaign code, petition and day, last 21 days, for
// signers who arrived from an email. Kept in engine_cache 'email:campaigns' as
// one row per petition and list: first and last day it brought signatures from
// email, and how many. lib/countries.js reads it for each country's brief.
//
//   node scripts/load-email-campaigns.js <stream.jsonl> [--dry-run]

const fs = require('fs');
const { rowsFromStream } = require('./load-link-signatures');

const F = 'petitions_signatures_3_0.';
const KEY = 'email:campaigns';

// Looker rows to one item per petition and list. Pure, for the tests.
function emailCampaigns(rows) {
  const out = new Map();
  for (const r of rows || []) {
    const code = String(r[F + 'utm_campaign'] || '').trim().toLowerCase();
    const list = (code.match(/^([a-z]{2,4}_[a-z]{2,4})-/) || [])[1] || null;
    const id = String(r[F + 'nid'] || '').trim() || ((code.match(/-(\d{4,6})(?:-|$)/) || [])[1]) || '';
    const day = String(r[F + 'date_date'] || '').slice(0, 10);
    const n = Number(r[F + 'sum_signatures']) || 0;
    if (!list || !/^\d+$/.test(id) || !/^\d{4}-\d{2}-\d{2}$/.test(day) || n <= 0) continue;
    const k = `${list}|${id}`;
    const x = out.get(k) || { list, petition_id: id, first: day, last: day, signatures: 0, codes: [] };
    if (day < x.first) x.first = day;
    if (day > x.last) x.last = day;
    x.signatures += n;
    if (x.codes.length < 3 && !x.codes.includes(code)) x.codes.push(code);
    out.set(k, x);
  }
  return [...out.values()].sort((a, b) => b.first.localeCompare(a.first) || b.signatures - a.signatures);
}

async function main() {
  const { loadEnv } = require('../lib/graph');
  loadEnv();
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!file) { console.error('Usage: node scripts/load-email-campaigns.js <stream.jsonl> [--dry-run]'); process.exit(2); }
  const items = emailCampaigns(rowsFromStream(fs.readFileSync(file, 'utf8')));
  const now = new Date().toISOString();
  if (!items.length) { console.log(`${now} email campaigns: no rows; last pull kept`); return; }
  if (process.argv.includes('--dry-run')) { console.log(JSON.stringify(items.slice(0, 5), null, 2)); return; }
  const base = process.env.SUPABASE_URL.trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_KEY;
  const r = await fetch(`${base}/rest/v1/engine_cache?on_conflict=key`, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ key: KEY, value: { pulled_at: now, items }, computed_at: now }),
  });
  if (!r.ok) throw new Error(`writing engine_cache failed: HTTP ${r.status}`);
  console.log(`${now} email campaigns: ${items.length} petition/list pairs`);
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { emailCampaigns, KEY };
