'use strict';
// The Content Engine desk as a web app (/desk), Nov 2026: sign-in sessions,
// invites and the desk's own shared documents. People sign in with their
// citizengo.net Google account (api/oauth/google/start.js?desk=1, Dec 2026) or
// with Facebook (api/fb/login.js -> api/fb/callback.js). An account is let in
// only when it is linked to a desk name (engine_people.google_email or
// fb_user_id), or by an admin's invite (a link, or made for a work email).
//
// Sessions: a random 32-byte cookie (HttpOnly, Secure, SameSite=Lax); only its
// SHA-256 is stored, so a database read can't be replayed as a cookie.

const crypto = require('crypto');

const SESSION_COOKIE = 'cgo_desk';
const SESSION_DAYS = 30;
const INVITE_DAYS = 7;
const DOC_COLLECTIONS = ['savedReplies', 'listenShares', 'listenWatches', 'listenVoices', 'toolLinks', 'analyticsGroups', 'analyticsViews', 'feedback', 'videoRequests', 'results', 'composeKit', 'calNotes', 'kits'];
// Written only through engine tools, which check team membership first (never through op=docs).
const ENGINE_COLLECTIONS = ['houseRules', 'personTags', 'reports', 'previewLinks'];

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const token = () => crypto.randomBytes(32).toString('base64url');

async function pg(method, pathAndQuery, body, prefer) {
  const base = String(process.env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!base || !key) throw Object.assign(new Error('database not configured'), { code: 'CONFIG' });
  const r = await fetch(`${base}/rest/v1/${pathAndQuery}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) {
    console.error(`desk: ${method} ${pathAndQuery.split('?')[0]} -> HTTP ${r.status} ${text.slice(0, 300)}`);
    throw Object.assign(new Error(`database request failed (HTTP ${r.status})`), { status: r.status });
  }
  return text ? JSON.parse(text) : null;
}
const q = encodeURIComponent;

function cookieOf(req, name) {
  const raw = String(req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  return raw ? decodeURIComponent(raw.slice(name.length + 1)) : null;
}
function sessionCookie(value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

async function createSession({ who, fbUserId, userAgent }, now = Date.now()) {
  const t = token();
  await pg('POST', 'engine_desk_sessions', {
    id_hash: sha(t), who, fb_user_id: fbUserId || null, user_agent: String(userAgent || '').slice(0, 200),
    expires_at: new Date(now + SESSION_DAYS * 864e5).toISOString(), last_seen_at: new Date(now).toISOString(),
  }, 'return=minimal');
  return { cookie: sessionCookie(t, SESSION_DAYS * 86400) };
}
// The signed-in desk name, or null. Touches last_seen at most every 10 minutes.
async function readSession(req, now = Date.now()) {
  const t = cookieOf(req, SESSION_COOKIE);
  if (!t || t.length < 20) return null;
  const rows = await pg('GET', `engine_desk_sessions?select=id_hash,who,fb_user_id,expires_at,last_seen_at&id_hash=eq.${sha(t)}`);
  const s = rows && rows[0];
  if (!s || Date.parse(s.expires_at) <= now) return null;
  if (!s.last_seen_at || now - Date.parse(s.last_seen_at) > 10 * 60e3) {
    pg('PATCH', `engine_desk_sessions?id_hash=eq.${s.id_hash}`, { last_seen_at: new Date(now).toISOString() }, 'return=minimal').catch(() => {});
  }
  return { who: s.who, fbUserId: s.fb_user_id, idHash: s.id_hash };
}
async function endSession(req) {
  const t = cookieOf(req, SESSION_COOKIE);
  if (t) await pg('DELETE', `engine_desk_sessions?id_hash=eq.${sha(t)}`, undefined, 'return=minimal').catch(() => {});
  return { cookie: sessionCookie('', 0) };
}

// Facebook account -> desk name.
async function whoForFacebook(fbUserId) {
  const rows = await pg('GET', `engine_people?select=who&fb_user_id=eq.${q(fbUserId)}`);
  return (rows && rows[0] && rows[0].who) || null;
}
async function linkFacebook(who, fbUserId, fbName) {
  // One Facebook account belongs to one desk name: unlink it elsewhere first.
  await pg('PATCH', `engine_people?fb_user_id=eq.${q(fbUserId)}&who=neq.${q(who)}`, { fb_user_id: null }, 'return=minimal');
  await pg('POST', 'engine_people?on_conflict=who', { who, fb_user_id: fbUserId, fb_name: fbName || null, updated_at: new Date().toISOString(), updated_by: 'facebook' }, 'resolution=merge-duplicates,return=minimal');
}

// Google account (citizengo.net) -> desk name (Dec 2026: the desk's main
// sign-in, so new people need no Meta app role).
async function whoForGoogle(email) {
  const rows = await pg('GET', `engine_people?select=who&google_email=eq.${q(String(email).toLowerCase())}`);
  return (rows && rows[0] && rows[0].who) || null;
}
async function linkGoogle(who, email) {
  const e = String(email).toLowerCase();
  // One Google account belongs to one desk name: unlink it elsewhere first.
  await pg('PATCH', `engine_people?google_email=eq.${q(e)}&who=neq.${q(who)}`, { google_email: null }, 'return=minimal');
  await pg('POST', 'engine_people?on_conflict=who', { who, google_email: e, updated_at: new Date().toISOString(), updated_by: 'google' }, 'resolution=merge-duplicates,return=minimal');
}

// Invites: an admin names the person (and optionally adds them to a team).
// A link works once, for 7 days, and links whichever account uses it. An
// invite made with a work email needs no link: that Google account is let in
// the first time it signs in, for 30 days.
const EMAIL_INVITE_DAYS = 30;
async function createInvite({ who, team_id, role, by, email }, now = Date.now()) {
  const t = token();
  const days = email ? EMAIL_INVITE_DAYS : INVITE_DAYS;
  const expires_at = new Date(now + days * 864e5).toISOString();
  await pg('POST', 'engine_desk_invites', { code_hash: sha(t), who, team_id: team_id || null, role: role === 'admin' ? 'admin' : 'editor', created_by: by, expires_at, ...(email ? { email: String(email).toLowerCase() } : {}) }, 'return=minimal');
  return { code: t, expires_at };
}
// usedBy: a Facebook user id (string), or { googleEmail }.
async function claimInvite(inv, usedBy, now) {
  if (!inv || inv.used_at || Date.parse(inv.expires_at) <= now) return null;
  const mark = typeof usedBy === 'string' ? { used_fb_user_id: usedBy } : { used_google_email: String(usedBy.googleEmail).toLowerCase() };
  const done = await pg('PATCH', `engine_desk_invites?code_hash=eq.${inv.code_hash}&used_at=is.null`, { used_at: new Date(now).toISOString(), ...mark }, 'return=representation');
  if (!done || !done.length) return null; // someone used it a moment ago
  if (inv.team_id) await pg('POST', 'engine_members?on_conflict=team_id,who', { team_id: inv.team_id, who: inv.who, role: inv.role, added_by: 'invite' }, 'resolution=ignore-duplicates,return=minimal');
  return inv;
}
const INVITE_COLS = 'code_hash,who,team_id,role,expires_at,used_at,email';
async function useInvite(code, usedBy, now = Date.now()) {
  const rows = await pg('GET', `engine_desk_invites?select=${INVITE_COLS}&code_hash=eq.${sha(code)}`);
  const inv = rows && rows[0];
  // An invite made for one work email can't be used by another Google account.
  if (inv && inv.email && typeof usedBy !== 'string' && inv.email !== String(usedBy.googleEmail).toLowerCase()) return null;
  return claimInvite(inv, usedBy, now);
}
// Every open invite made for this work email (one per team), all used now.
// Returns the desk name they were made for, or null.
async function useEmailInvites(email, now = Date.now()) {
  const e = String(email).toLowerCase();
  const rows = (await pg('GET', `engine_desk_invites?select=${INVITE_COLS}&email=eq.${q(e)}&used_at=is.null&order=created_at.asc`)) || [];
  let who = null;
  for (const inv of rows) {
    if (who && inv.who !== who) continue; // two names for one email: the first wins
    if (await claimInvite(inv, { googleEmail: e }, now)) who = who || inv.who;
  }
  return who;
}

// The desk's own shared documents (were the artifact's database).
async function docsList(collection, { team, since, limit = 500, engine = false } = {}) {
  if (!DOC_COLLECTIONS.includes(collection) && !(engine && ENGINE_COLLECTIONS.includes(collection))) throw Object.assign(new Error('Unknown collection.'), { status: 400 });
  const after = since && !Number.isNaN(Date.parse(since)) ? `&created_at=gt.${q(new Date(since).toISOString())}` : '';
  return pg('GET', `engine_desk_docs?select=id,team,data,created_by,created_at,updated_at&collection=eq.${q(collection)}${team ? `&or=(team.eq.${q(team)},team.is.null)` : ''}${after}&order=created_at.desc&limit=${Math.min(1000, Math.max(1, Number(limit) || 500))}`);
}
async function docsPut(collection, id, data, by, { merge = false, engine = false } = {}) {
  if (!DOC_COLLECTIONS.includes(collection) && !(engine && ENGINE_COLLECTIONS.includes(collection))) throw Object.assign(new Error('Unknown collection.'), { status: 400 });
  const did = String(id || crypto.randomUUID()).slice(0, 200);
  const clean = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  if (JSON.stringify(clean).length > 200000) throw Object.assign(new Error('Too big.'), { status: 413 });
  let doc = clean;
  if (merge) {
    const cur = await pg('GET', `engine_desk_docs?select=data&collection=eq.${q(collection)}&id=eq.${q(did)}`);
    doc = { ...((cur && cur[0] && cur[0].data) || {}), ...clean };
  }
  await pg('POST', 'engine_desk_docs?on_conflict=collection,id', { collection, id: did, team: doc.team || null, data: doc, created_by: by, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
  return { id: did };
}

// Photo uploads go straight from the browser to Supabase storage (Vercel caps
// request bodies at 4.5 MB): a signed upload URL for one new file in the
// public desk-assets bucket, valid two hours, and the public URL it will have.
const ASSET_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
async function signedUpload({ type, size }) {
  const ext = ASSET_TYPES[type];
  if (!ext) throw Object.assign(new Error('Use a JPG, PNG or WebP photo.'), { status: 400, code: 'unsupported_type' });
  if (!(size > 0) || size > 20 * 1048576) throw Object.assign(new Error('That photo is too large (20 MB max).'), { status: 413, code: 'too_large' });
  const base = String(process.env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_KEY;
  const id = crypto.randomUUID().replace(/-/g, '');
  const objectPath = `desk/${new Date().toISOString().slice(0, 7)}/${id}.${ext}`;
  const r = await fetch(`${base}/storage/v1/object/upload/sign/desk-assets/${objectPath}`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.url) throw Object.assign(new Error('Could not prepare the upload.'), { status: 502 });
  return { id, upload_url: `${base}/storage/v1${j.url}`, url: `${base}/storage/v1/object/public/desk-assets/${objectPath}` };
}

// Presence ("also viewing") and nudges between open desks ("inbox changed",
// "assigned to you"), by polling: each open desk syncs every 15 seconds.
const PRESENCE_MS = 45e3;
async function presenceSync({ idHash, who, name, state, after }, now = Date.now()) {
  const clean = state && typeof state === 'object' ? JSON.parse(JSON.stringify(state).slice(0, 2000)) : {};
  await pg('POST', 'engine_desk_presence?on_conflict=session_hash', { session_hash: idHash, who, name: String(name || who).slice(0, 80), state: clean, seen_at: new Date(now).toISOString() }, 'resolution=merge-duplicates,return=minimal');
  const [peers, events] = await Promise.all([
    pg('GET', `engine_desk_presence?select=session_hash,who,name,state&seen_at=gt.${q(new Date(now - PRESENCE_MS).toISOString())}`),
    pg('GET', `engine_desk_events?select=id,topic,data,by,at&order=id.desc&limit=50${after != null ? `&id=gt.${Number(after)}` : ''}`),
  ]);
  if (Math.random() < 0.02) pg('DELETE', `engine_desk_presence?seen_at=lt.${q(new Date(now - 864e5).toISOString())}`, undefined, 'return=minimal').catch(() => {});
  const lastId = events.length ? events[0].id : Number(after) || 0;
  const first = after == null;
  return {
    peers: peers.map((p) => ({ self: p.session_hash === idHash, who: p.who, state: { ...p.state, name: p.name } })),
    // The first sync only learns where the stream is; later ones get what's new.
    events: !first ? events.reverse().map((e) => ({ id: e.id, topic: e.topic, data: e.data, by: e.by })) : [],
    last_id: lastId,
  };
}
async function emitEvent({ topic, data, by }) {
  if (!['inbox', 'assigned'].includes(topic)) throw Object.assign(new Error('Unknown topic.'), { status: 400 });
  await pg('POST', 'engine_desk_events', { topic, data: JSON.parse(JSON.stringify(data || {}).slice(0, 2000)), by }, 'return=minimal');
}

// Private files for signed-in people (e.g. the Page Inviter zip, which
// carries the extension's built-in connection token): a link valid 5 minutes.
const FILES = { 'page-inviter': 'page-inviter/citizengo-page-inviter.zip' };
async function fileLink(name) {
  const objectPath = FILES[name];
  if (!objectPath) throw Object.assign(new Error('No such file.'), { status: 404 });
  const base = String(process.env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SERVICE_KEY;
  const r = await fetch(`${base}/storage/v1/object/sign/desk-files/${objectPath}`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 300 }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.signedURL) throw Object.assign(new Error('That file is not uploaded yet.'), { status: 404 });
  return { url: `${base}/storage/v1${j.signedURL}&download=${encodeURIComponent(objectPath.split('/').pop())}` };
}

// AI with each person's own Claude: the desk files a job; the Desk AI helper
// (a claude.ai page using its viewer's Claude) picks it up through the
// engine_ai_job tool, answers it and saves the text; the desk polls for it.
// Only the person who filed a job can read or answer it.
async function aiJobCreate(who, prompt) {
  const p = String(prompt || '');
  if (!p.trim()) throw Object.assign(new Error('Nothing to ask.'), { status: 400 });
  if (p.length > 60000) throw Object.assign(new Error('That request is too long.'), { status: 413 });
  const id = crypto.randomBytes(12).toString('hex');
  await pg('POST', 'engine_ai_jobs', { id, who, prompt: p }, 'return=minimal');
  return { id };
}
async function aiJobGet(id, who) {
  const rows = await pg('GET', `engine_ai_jobs?select=id,who,prompt,status,text,error,created_at,done_at&id=eq.${q(id)}&who=eq.${q(who)}`);
  return (rows && rows[0]) || null;
}
// The person's newest unanswered request from the last 30 minutes, for a Desk
// AI page opened without a request id.
async function aiJobNext(who, now = Date.now()) {
  const since = new Date(now - 30 * 60e3).toISOString();
  const rows = await pg('GET', `engine_ai_jobs?select=id,who,prompt,status,text,error,created_at,done_at&who=eq.${q(who)}&status=in.(queued,failed)&created_at=gt.${q(since)}&order=created_at.desc&limit=1`);
  return (rows && rows[0]) || null;
}
async function aiJobUpdate(id, who, fields) {
  const rows = await pg('PATCH', `engine_ai_jobs?id=eq.${q(id)}&who=eq.${q(who)}`, fields, 'return=representation');
  return (rows && rows[0]) || null;
}

// Only the desk's own pages may call the desk API with the session cookie.
function sameOrigin(req) {
  const origin = req.headers.origin || '';
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  return !!origin && !!host && origin === `https://${host}` && req.headers['x-desk'] === '1';
}

module.exports = { SESSION_COOKIE, SESSION_DAYS, INVITE_DAYS, DOC_COLLECTIONS, sha, pg, cookieOf, createSession, readSession, endSession, whoForFacebook, linkFacebook, whoForGoogle, linkGoogle, createInvite, useInvite, useEmailInvites, EMAIL_INVITE_DAYS, docsList, docsPut, sameOrigin, signedUpload, ASSET_TYPES, presenceSync, emitEvent, fileLink, FILES, aiJobCreate, aiJobGet, aiJobNext, aiJobUpdate };
