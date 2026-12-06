#!/usr/bin/env node
'use strict';
// Watch lists for every country (Chris, 2 Dec 2026): reads each listed
// organisation's own website (config/watch/*.json "site") once and prints the
// Instagram accounts it links to, so a handle on the list is the one the
// organisation itself publishes. One plain GET of the home page each; a site
// that refuses or blocks is skipped, never worked around. Writes nothing.
// Usage: node scripts/find-watch-handles.js [--country ES] > found.json
const W = require('../lib/watchlists');

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; CitizenGO-ContentDesk/1.0; +https://meta-organic-reporting.vercel.app)', Accept: 'text/html' };
const SKIP = new Set(['p', 'reel', 'reels', 'explore', 'accounts', 'stories', 'tv', 'about', 'developer', 'legal', 'direct', 'web', 'share', 'sharer']);

// Pure: Instagram usernames linked from a page.
function igLinks(html) {
  const out = [];
  const re = /instagram\.com\/(?:#!\/)?@?([A-Za-z0-9_.]{2,30})(?=[\/"'?#\s<&]|$)/g;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const h = m[1].toLowerCase().replace(/\.+$/, '');
    if (!SKIP.has(h) && !out.includes(h)) out.push(h);
  }
  return out;
}

async function page(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(url, { headers: UA, redirect: 'follow', signal: ctl.signal });
    if (!r.ok) return { status: r.status };
    return { status: r.status, html: (await r.text()).slice(0, 3_000_000) };
  } catch (e) { return { status: e.name === 'AbortError' ? 'timeout' : 'error' }; } finally { clearTimeout(t); }
}

async function main() {
  const i = process.argv.indexOf('--country');
  const only = i === -1 ? null : String(process.argv[i + 1] || '').toUpperCase();
  const jobs = [];
  for (const f of W.countryFiles()) {
    if (only && f.country !== only) continue;
    for (const side of ['allies', 'opponents']) for (const e of f[side]) if (e.site) jobs.push({ country: f.country, side, handle: e.handle, name: e.name, site: e.site, pending: !!e.pending });
  }
  // While new names are waiting to be checked, read only their sites.
  if (jobs.some(j => j.pending)) jobs.splice(0, jobs.length, ...jobs.filter(j => j.pending));
  const results = [];
  let next = 0;
  async function worker() {
    while (next < jobs.length) {
      const j = jobs[next++];
      const base = /^https?:\/\//.test(j.site) ? j.site : `https://${j.site}`;
      let r = await page(base);
      if (!r.html && !/^https?:\/\/www\./.test(base) && !j.site.includes('/')) r = await page(base.replace('https://', 'https://www.'));
      const found = r.html ? igLinks(r.html) : [];
      results.push({ ...j, status: r.status, found });
      console.error(`${j.country} ${j.side} @${j.handle}: ${r.html ? (found.length ? found.join(', ') : 'no Instagram link') : `site ${r.status}`}`);
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  console.log(JSON.stringify(results.sort((a, b) => (a.country + a.handle).localeCompare(b.country + b.handle))));
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
module.exports = { igLinks };
