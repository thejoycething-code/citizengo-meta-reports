'use strict';
// Ally and opponent watch lists (Chris, 2 Dec 2026: watches for every country,
// up to 50 organisations a side). The UK's first lists are config/peers-ig.json
// and config/opponents-ig.json; config/watch/<country>.json adds every other
// country (and more UK), each with the desk teams that see it.
const fs = require('fs');
const path = require('path');

const CONFIG = path.join(__dirname, '..', 'config');
const BASE = { allies: path.join(CONFIG, 'peers-ig.json'), opponents: path.join(CONFIG, 'opponents-ig.json') };
const DIR = path.join(CONFIG, 'watch');
const MAX_PER_SIDE = 200;  // Chris, 6 Dec 2026: "go up to 150, even 200 per list"

function countryFiles(dir = DIR) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); } catch (e) { return []; }
  return names.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

// Raw rows for one side, base file first, each carrying its country.
function rows(side, { dir = DIR, base = BASE[side] } = {}) {
  if (!BASE[side]) throw new Error(`side must be allies or opponents`);
  const out = base ? JSON.parse(fs.readFileSync(base, 'utf8')) : [];
  for (const f of countryFiles(dir)) for (const r of f[side] || []) out.push({ ...r, country: r.country || f.country });
  return out;
}

// The country codes a desk team watches. UK and Scotland share the UK lists;
// a team no file names (test, or a new team) sees every country.
function teamCountries(teamId, dir = DIR) {
  const id = String(teamId || '').toLowerCase();
  if (!id) return null;
  if (id === 'uk' || id === 'scotland') return ['UK'];
  const codes = countryFiles(dir).filter((f) => (f.teams || []).includes(id)).map((f) => f.country);
  return codes.length ? codes : null;
}

// Meta Ad Library country (ISO 3166) for a watch country code.
const ISO = { UK: 'GB', INT: null, USES: 'US', QC: 'CA' };
function adCountry(code) {
  const c = String(code || '').toUpperCase();
  if (Object.prototype.hasOwnProperty.call(ISO, c)) return ISO[c];
  return /^[A-Z]{2}$/.test(c) ? c : null;
}

// A filter for watched posts and ads by their organisation's name (the label
// stored with each account and ad), for a "UK" or "KE,NG,UG,ZA" country list.
// null means no filter. Names not on any list (older rows) pass only for the UK.
let LABELS = null;
function labelCountries() {
  if (LABELS) return LABELS;
  LABELS = {};
  for (const side of ['allies', 'opponents']) for (const r of rows(side)) if (r.name && !LABELS[r.name]) LABELS[r.name] = String(r.country || 'UK').toUpperCase();
  return LABELS;
}
function countryFilter(countries) {
  const cs = new Set(String(countries || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean));
  if (!cs.size) return null;
  const L = labelCountries();
  return (label, country) => {
    const c = String(country || L[label] || (String(label || '').startsWith('@') ? '' : 'UK')).toUpperCase();
    return cs.has(c);
  };
}

module.exports = { rows, teamCountries, countryFilter, countryFiles, adCountry, BASE, DIR, MAX_PER_SIDE };
