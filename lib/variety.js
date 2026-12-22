'use strict';
// Cycles through every design Chris approved (config/approved-cards.json, 247
// of them) so no team keeps seeing the same few (Chris, 22 Dec 2026):
//
//   - due()     the designs a team has gone longest without, per kind of post,
//               which engine_sources hands to the morning run
//   - another() the same words in the next approved design that suits them,
//               added to each draft as one more option
//
// A design's turn is read from the team's own posts, so there is no state to
// keep: every card remembers the approved design it came from (card.design).

const C = require('../desk/cards.js');
const DESIGNS = require('../config/approved-cards.json').designs;

const KINDS = {
  petition: 'New petition', deadline: 'Deadline or decision near', milestone: 'Petition milestone', proof: 'Social proof', event: 'Come along', give: 'Give', say: 'Have your say',
  delivery: 'Petition delivered', ground: 'On the ground', world: 'At the UN and WHO', victory: 'Victory', goodnews: 'Good news', update: 'Half a win or an update', thanks: 'Thank you',
  news: 'Headline news', frontpage: 'Front page', case: 'Named case or court day', politician: 'Calling out a politician', persecuted: 'Persecuted Christians', bill: 'Bills and votes',
  mp: 'MP or peer speaking', quote: 'Quote from a public figure', story: 'Personal story', ours: 'Our own spokespeople', feast: 'Christmas and feast days', prayer: 'Call to prayer', scripture: 'Scripture and Sundays',
  remembrance: 'National days and remembrance', family: 'Family and awareness days', memoriam: 'In memoriam', uplifting: 'Uplifting story', faith: 'Public figures of faith', values: 'Values and the wonder of life',
  explainer: 'Explainer', stats: 'Statistics', argument: 'Answering an argument', contrast: 'A tale of two', question: 'Question to followers', satire: 'Satire', carousel: 'Three-slide idea',
};
// Which kinds suit a draft, from the type the run gives it.
const TYPES = [
  [/calendar|occasion|prayer|feast/i, ['feast', 'prayer', 'scripture', 'remembrance']],
  [/parliament|explainer/i, ['bill', 'mp', 'politician', 'explainer', 'argument', 'quote']],
  [/news/i, ['news', 'case', 'politician', 'argument', 'stats', 'story']],
  [/victory|good news|win/i, ['victory', 'goodnews', 'thanks']],
  [/campaign|petition/i, ['petition', 'deadline', 'milestone', 'argument', 'question', 'values', 'story']],
];
const kindsOf = (doc) => { const t = String((doc && doc.type) || ''); const hit = TYPES.find(([re]) => re.test(t)); return hit ? hit[1] : ['petition', 'news', 'argument', 'values']; };

const groundOf = (o) => o.ground || (C.LAYOUTS[o.layout] || {}).ground || '';
const hasPhoto = (c) => !!((c.photo && c.photo.url) || c.photo === true);
// Where the ground can't be seen (a photo fills the card, or both halves have
// their own colour), a change of ground is not a change of look.
const looks = (c) => { const p = hasPhoto(c), g = ['duo', 'full', 'trio'].includes(c.layout) || (p && ['big', 'type'].includes(c.layout)) ? '' : groundOf(c); return `${c.layout}|${g}|${p ? 'photo' : ''}`; };

// When each approved design was last on a card in this team (0 = never). A card
// without a design id counts for the closest approved design.
function usage(posts) {
  const used = {}, looked = {};
  const note = (c, at) => {
    if (!c || typeof c !== 'object') return;
    if (c.template === 'carousel') { if (c.design) used[c.design] = Math.max(used[c.design] || 0, at); return; }
    if (c.template !== 'cgo') return;
    const k = looks(c); looked[k] = Math.max(looked[k] || 0, at); if (c.design) used[c.design] = Math.max(used[c.design] || 0, at);
  };
  for (const p of posts || []) { const at = Date.parse(p.created_at || p.updated_at || 0) || 0, d = p.doc || {}; note(d.card, at); (d.cardOptions || []).forEach((o) => note(o && o.card, at)); }
  return { used, looked };
}
// Longest-waiting first. Never-used designs come first, those whose look the
// team has not seen lately ahead of the rest.
function order(list, u) {
  return list.map((d, i) => ({ d, i, a: u.used[d.id] || 0, b: d.slides ? 0 : u.looked[looks(d)] || 0 })).sort((x, y) => x.a - y.a || x.b - y.b || x.i - y.i).map((x) => x.d);
}
const line = (d) => { const o = d.slides ? [`carousel of ${d.slides.join(', ')}`, d.pan ? 'one wide photo across it' : ''] : [d.layout, d.ground, d.photo ? 'photo' : '', d.italic ? 'italic' : '', d.at ? `at ${d.at}` : '', d.buttonStyle ? `button ${d.buttonStyle}` : '', d.tall ? 'tall' : '']; return `${d.id}: ${o.concat(d.cheer ? `cheer ${d.cheer}` : '').filter(Boolean).join(', ')}`; };
function due(posts, n = 3) {
  const u = usage(posts), out = {};
  for (const k of Object.keys(KINDS)) out[KINDS[k]] = order(DESIGNS.filter((d) => d.kind === k), u).slice(0, n).map(line);
  return out;
}

const WORDS = ['label', 'headline', 'sub', 'name', 'role', 'button', 'signText', 'number', 'goal', 'day', 'month', 'time', 'items', 'first', 'firstText', 'second', 'secondText', 'when', 'week', 'elapsed', 'photo', 'photo2', 'photo3', 'photoOptions', 'italic', 'logo', 'cheer'];
// Layouts that say something more than their words (a real document, a real
// paper, a joke, names on a sheet, days left on a calendar) are never put on by rotation.
const BY_HAND = new Set(['page', 'article', 'notice', 'doc', 'sheet', 'seats', 'closing', 'days', 'month', 'leaf']);
function dress(design, base) {
  if (design.slides || BY_HAND.has(design.layout) || design.tall) return null;
  if (!!design.italic !== !!base.italic) return null; // spoken words, scripture and prayer only
  if (design.cheer && !base.cheer) return null;        // celebration belongs to the post, not to the design
  if (!!design.photo !== hasPhoto(base)) return null;
  if (design.buttonStyle === 'sign' && base.buttonStyle !== 'sign') return null;
  const c = { template: 'cgo', layout: design.layout, design: design.id }, L = C.LAYOUTS[design.layout];
  if (!L.need.every((k) => (/^photo/.test(k) ? base[k] && base[k].url : String(base[k] == null ? '' : base[k]).trim()))) return null;
  // Nothing the post says may go missing: a figure, a name or a line stays on the card.
  const lost = ['number', 'items', 'day', 'name', 'sub', 'first', 'button'].some((k) => base[k] && !L.fields.includes(k)); if (lost) return null;
  WORDS.forEach((k) => { if (base[k] != null && base[k] !== '') c[k] = base[k]; });
  if (design.ground) c.ground = design.ground;
  if (design.at) c.at = design.at;
  if (base.button) { if (design.buttonStyle) c.buttonStyle = design.buttonStyle; else if (base.buttonStyle === 'sign') c.buttonStyle = 'sign'; }
  return C.check(c).length ? null : c;
}
function another(base, doc, posts, avoid = []) {
  if (!base || base.template !== 'cgo' || BY_HAND.has(base.layout)) return null;
  const taken = new Set(avoid.concat(base).filter((c) => c && c.template === 'cgo').map(looks)), u = usage(posts), kinds = kindsOf(doc);
  const shapes = new Set(avoid.concat(base).filter(Boolean).map((c) => c.layout));
  // A different layout first; the same layout on another ground only if nothing else suits.
  const pick = (list) => { let near = null; for (const d of order(list, u)) { if (taken.has(looks(d))) continue; if (near && shapes.has(d.layout)) continue; const c = dress(d, base); if (!c) continue; if (!shapes.has(d.layout)) return c; near = near || c; } return near; };
  return pick(DESIGNS.filter((d) => kinds.includes(d.kind))) || pick(DESIGNS.filter((d) => !['memoriam', 'satire', 'give', 'victory', 'goodnews'].includes(d.kind)));
}
const known = (id) => DESIGNS.some((d) => d.id === id);
// The team has just led with this look twice or more: time for something else.
const tired = (card, posts) => {
  const last = (posts || []).filter((p) => p.doc && p.doc.card && p.doc.card.template === 'cgo').sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0)).slice(0, 8);
  return !!card && card.template === 'cgo' && last.filter((p) => looks(p.doc.card) === looks(card)).length >= 2;
};

module.exports = { DESIGNS, KINDS, due, another, dress, usage, looks, tired, known, kindsOf };
