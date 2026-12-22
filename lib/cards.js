'use strict';
// What happens to a draft's cards on their way into Review (engine_create),
// so the approved designs and the photo finder work whatever the morning run
// was told (its own notes on the Air still list the older designs):
//
//   1. a card in an older design becomes the matching approved one
//   2. a card that asks for a photo (photoNeed) gets one from the finder
//   3. a card that can't go out (empty field, tiny text, off-brand colour,
//      a missing photo) is mended if there is a plain way, or taken out
//
// The draft itself is never lost: with no good card left it gets a words-only
// card from its own title line. Only drafts that come with cardOptions (the
// engine's own) are touched; posts people compose are left alone.

const C = require('../desk/cards.js');
const PH = require('./photos');
const CO = require('./countries');

const BUDGET_MS = 25000;
const plain = (t) => String(t == null ? '' : t).replace(/\*/g, '').trim();
const langOf = (team) => ((CO.CFG.teams[team] || {}).lang) || 'en';

function sourcesOf(doc) {
  const p = doc.platforms || {}, t = (v) => (Array.isArray(v) ? v.join(' ') : typeof v === 'string' ? v : (v && (v.text || v.caption)) || '');
  return [doc.altText, ...(doc.altTexts || []), t(p.facebook), t(p.instagram), t(p.x), doc.action && doc.action.title, ...(doc.facts || []).map((f) => f && f.claim), doc.title].filter(Boolean).map(String);
}

// The plain ways to mend a card. Returns the card, or null if there is none.
function mend(card, lang) {
  let c = { ...card };
  if (c.buttonStyle === 'sign' && lang !== 'en' && !plain(c.signText)) c.buttonStyle = 'solid';
  if (c.button && plain(c.button).length > 26 && c.buttonStyle !== 'sign') delete c.button;
  for (const i of C.check(c)) {
    if (i.field === 'page' && c.layout === 'page' && c.headline) {
      // No real front page to show: the same words without one.
      const { page, outlet, dated, tilt, ...rest } = c; c = { ...rest, layout: 'type', ground: 'blue' }; break;
    }
    if (i.code === 'photo' && c.headline) {
      // No photo to be had: the same words in a design that doesn't need one.
      const { photo, photo2, photo3, photoNeed, ...rest } = c; c = { ...rest, layout: 'type', ground: C.GROUNDS[c.ground] ? c.ground : 'blue' }; break;
    }
    if (i.code === 'colour' && i.field === 'ground') delete c.ground;
    if (i.code === 'long' && i.field === 'headline' && !c.sub && !c.italic) {
      const m = plain(c.headline).match(/^(.{12,}?[.!?])\s+(.+)$/); if (m) { c.headline = m[1]; c.sub = m[2]; }
    }
    if (i.code === 'button') delete c.buttonStyle;
    if (i.code === 'long' && ['label', 'role'].includes(i.field)) delete c[i.field];
  }
  return blocking(C.check(c)).length ? null : c;
}
// A signature line carries its count under the line, so it may run longer.
const blocking = (issues) => issues.filter((i) => !(i.code === 'long' && i.field === 'button'));

async function fillPhotos(card, ctx) {
  if (!card || typeof card !== 'object') return card;
  if (card.template === 'carousel') { const slides = []; for (const s of card.slides || []) slides.push(await fillPhotos(s, ctx)); return { ...card, slides }; }
  const need = card.photoNeed; if (!need || card.template !== 'cgo') return card;
  const c = { ...card }; delete c.photoNeed;
  if (c.photo && c.photo.url) return c;
  const ask = typeof need === 'string' ? { q: need } : { q: need.q || '', who: need.who || '' }, key = JSON.stringify(ask);
  if (!ctx.found[key]) {
    if (Date.now() > ctx.until) return c;
    ctx.found[key] = (async () => {
      const r = await PH.find({ ...ask, team: ctx.team, posts: ctx.posts, numbers: ctx.numbers, limit: 4 }, ctx.opts);
      const kept = [];
      for (const p of r.photos) { if (kept.length >= 3 || Date.now() > ctx.until) break; try { kept.push(await PH.keep(p, ctx.opts)); } catch (e) { /* next */ } }
      return kept;
    })();
  }
  const kept = await ctx.found[key];
  if (!kept.length) return c;
  c.photo = kept[0]; if (kept.length > 1) c.photoOptions = kept.map((p) => ({ ...p, label: p.alt }));
  if (!ctx.credited.has(c.photo.url)) { ctx.credited.add(c.photo.url); ctx.photos.push(c.photo); }
  return c;
}

const WHERE = { own: 'our own event photo', desk: 'already used on this desk', commons: 'Wikimedia Commons', parliament: 'UK Parliament official portrait', openverse: 'Openverse' };

async function prepare(doc, { team = 'uk', posts = [], opts = {} } = {}) {
  if (!doc || !Array.isArray(doc.cardOptions) || !doc.cardOptions.length) return { doc, notes: [] };
  const lang = langOf(team), sources = sourcesOf(doc), notes = [];
  const ctx = { team, posts, opts, found: {}, photos: [], credited: new Set(), until: Date.now() + (opts.budgetMs || BUDGET_MS), numbers: JSON.stringify([doc.action || {}, sources]) };
  const run = async (card, label) => {
    let c = card; const up = C.upgrade(c, { sources, lang }); if (up) { c = up; notes.push(`${label}: drawn in the approved design`); }
    if (c.template === 'free' && blocking(C.check(c)).length) { const w = C.wordsOf(c, { sources, lang }); if (w) { c = w; notes.push(`${label}: its colours or text sizes can't go out, so its words are in an approved design`); } }
    c = await fillPhotos(c, ctx);
    const bad = blocking(C.check(c)); if (!bad.length && c.template !== 'cgo') return c;
    const fixed = c.template === 'cgo' ? mend(c, lang) : null;
    if (!fixed) { notes.push(`${label}: held back. ${bad.map((b) => b.msg).join(' ')}`); return null; }
    if (bad.length) notes.push(`${label}: mended. ${bad.map((b) => b.msg).join(' ')}`);
    return fixed;
  };
  const cardOptions = [];
  for (const o of doc.cardOptions) { if (!o || !o.card) continue; const c = await run(o.card, String(o.label || o.id || 'option')); if (c) cardOptions.push({ ...o, card: c }); }
  const chosen = cardOptions.find((o) => o.id === doc.cardChoice);
  let card = chosen ? chosen.card : doc.card ? await run(doc.card, 'card') : null, choice = chosen ? chosen.id : doc.cardChoice;
  if (!card && cardOptions.length) { card = cardOptions[0].card; choice = cardOptions[0].id; notes.push('card: the first good option was used instead'); }
  if (!card) {
    const words = plain(doc.card && (doc.card.headline || doc.card.caption || doc.card.quote || doc.card.label)) || plain(sources[0]).split(/(?<=[.!?])\s/)[0];
    card = { template: 'cgo', layout: 'type', ground: 'blue', headline: C.sentence(words, sources, lang).slice(0, 130) }; notes.push('card: no option could go out, so the post has a words-only card');
  }
  const facts = Array.isArray(doc.facts) ? doc.facts.slice() : [];
  for (const p of ctx.photos) facts.push({ claim: `Photo: ${p.alt}`, status: ['own', 'parliament'].includes(p.source) ? 'verified' : 'check', url: p.page || p.url, source: `Found by the engine: ${WHERE[p.source]}${p.credit ? `. Credit on the card: ${p.credit}` : ''}${['commons', 'openverse'].includes(p.source) ? '. Check it shows the right person or place' : p.source === 'desk' ? '. Check whose photo it is before reusing it' : ''}` });
  // The picture's description has to match the card that now goes out.
  const changed = JSON.stringify(card) !== JSON.stringify((doc.cardOptions.find((o) => o && o.id === doc.cardChoice) || {}).card || doc.card);
  const alt = changed && ['cgo', 'carousel'].includes(card.template) ? C.altOf(card).slice(0, 900) : '';
  return { doc: { ...doc, card, cardOptions, ...(alt ? { altText: alt } : {}), ...(choice ? { cardChoice: choice } : {}), facts }, notes };
}

const RULES = [
  `Cards (Chris, 22 Dec 2026; replaces every earlier list of designs, including the one in your own notes): draw every card with template "cgo". Give each draft 3 or 4 cardOptions in clearly different layouts, chosen for what the post is, and don't recommend the same layout on more than two drafts in a run.\n${C.GUIDE}`,
  'Which layout: petition or story = full, split, side; deadline = leaf, month, days, closing or date; event = date; signatures = sheet, seats, big, prog, or buttonStyle "sign"; victory or good news = split, full, big, type or list with cheer; satire = notice, with its label; delivery or rally = trio, top, full; quote = side, band, or type in italic; vote or law explained = list, line, bars, dots, cols; then and now = duo; an outlet\'s real headline = article (outlet and date as published, its words unchanged); a real front page = page (the actual page only, credited and dated); a letter, Bill or ruling = doc (exact words); prayer, feast or mourning = full with a photo, or type in italic, ground "ink", no button. Victories and good news should look like it: bright photographs of people celebrating or of the person helped, or a big number on blue, never a sombre picture.',
  'Photos: every card that can carry a photograph asks for one. Call engine_photos (team, q in English for what the picture should show, or who for a named person), look at what comes back, and put the best in photo; or leave photo out and give photoNeed { q } or { who }, and the engine finds, copies and credits one when the draft is saved. Ask for something particular to this post ("empty school corridor", "candles in a dark church window"), not the same candle or the same Big Ben each time; pictures the team used in the last 45 days are passed over. For a person, only a picture of that person; never a stand-in face. Our own event photos come first, but never one whose box or placard shows another petition or number.',
  'Card check: engine_create mends or holds back any card with an empty field, words in capitals, tiny text, too many words or a colour that is not ours, and says what it did in card_notes. Read card_notes and fix the cause in the next draft.',
];

module.exports = { prepare, mend, blocking, sourcesOf, RULES };
