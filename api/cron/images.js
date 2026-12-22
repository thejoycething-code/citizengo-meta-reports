'use strict';
// Pictures for the engine's cards (Vercel Cron, every 20 minutes) [22 Dec 2026]:
// keeps the latest UK front pages (lib/papers.js, asked once an hour) and redraws drafts still in
// Review that were made in the older designs (lib/cards.js refreshOld). Vercel
// calls it with "Authorization: Bearer <CRON_SECRET>".

const { supabaseStore } = require('../../lib/store');
const PAPERS = require('../../lib/papers');
const { refreshOld } = require('../../lib/cards');
const { takeTrouble } = require('../../lib/photos');

module.exports = async (req, res) => {
  const send = (status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)); };
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return send(401, { error: 'not allowed' });
  const store = supabaseStore({ url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_KEY });
  const lines = [], log = (l) => lines.push(l), out = {};
  out.papers = {}; const min = new Date().getUTCMinutes();
  if (min >= 20 && min < 40) try { out.papers = await PAPERS.grab(store, { log }); } catch (e) { out.papers = { error: e.message }; }
  try { out.redrawn = await refreshOld(store, { budgetMs: 240000, log, opts: { cache: { get: store.engineCacheGet, set: store.engineCacheSet } } }); } catch (e) { out.redrawn = { error: e.message }; }
  const trouble = takeTrouble(); if (Object.keys(trouble).length) out.photoSites = trouble;
  const bad = out.papers.error || out.redrawn.error;
  console[bad ? 'error' : 'log'](`images: ${JSON.stringify(out)}${lines.length ? `\n${lines.join('\n')}` : ''}`);
  return send(200, { ok: !bad, ...out });
};
