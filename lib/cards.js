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

const crypto = require('crypto');
const C = require('../desk/cards.js');
const PH = require('./photos');
const CO = require('./countries');
const V = require('./variety');
const PP = require('./papers');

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

// A generated background: checked against the rules, copied like any photo and
// labelled, on the card and in the facts. One that breaks them comes off, and the
// photo finder is asked instead.
async function madePhoto(card, ctx) {
  const p = card.photo; if (!p || p.source !== 'ai' || !p.url) return card;
  const bad = p.credit === PH.MADE_CREDIT && (/\/desk-assets\//.test(p.url) || PH.DRAWING.test(p.url)) ? [] : PH.madeIssues(p.prompt, ctx.sources);
  let kept = null; if (!bad.length) try { kept = await PH.keep({ ...p, src: p.src || `ai:${crypto.createHash('sha1').update(String(p.prompt)).digest('hex').slice(0, 12)}`, credit: PH.MADE_CREDIT, alt: p.alt || 'Illustrative background' }, ctx.opts); } catch (e) { bad.push('it could not be copied'); }
  if (!kept) { const { photo, ...rest } = card; ctx.notes.push(`Generated background taken off: ${bad.join('; ')}`); return rest; }
  if (!ctx.credited.has(kept.url)) { ctx.credited.add(kept.url); ctx.photos.push(kept); }
  return { ...card, photo: { ...kept, prompt: String(p.prompt || '').slice(0, 600) } };
}
async function fillPhotos(card, ctx) {
  if (!card || typeof card !== 'object') return card;
  card = await madePhoto(card, ctx);
  card = PP.fill(card, ctx.opts.papers);
  if (card.template === 'carousel') { const slides = []; for (const s of card.slides || []) slides.push(await fillPhotos(s, ctx)); return { ...card, slides }; }
  const need = card.photoNeed; if (!need || card.template !== 'cgo') return card;
  const c = { ...card }; delete c.photoNeed;
  if (c.photo && c.photo.url) return c;
  const ask = typeof need === 'string' ? { q: need } : { q: need.q || '', who: need.who || '', ...(Array.isArray(need.not) ? { not: need.not } : {}) }, key = JSON.stringify(ask);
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
  // Nothing real to be had: the background generated for this post, if there is one.
  if (!kept.length) return need.made && need.made.url ? madePhoto({ ...c, photo: { ...need.made, source: 'ai' } }, ctx) : c;
  // Each option takes the next picture found, so the choices differ.
  const turn = ctx.turns[key] || 0; ctx.turns[key] = turn + 1;
  c.photo = kept[turn % kept.length]; if (kept.length > 1) c.photoOptions = kept.map((p) => ({ ...p, label: p.alt }));
  if (!ctx.credited.has(c.photo.url)) { ctx.credited.add(c.photo.url); ctx.photos.push(c.photo); }
  return c;
}

const WHERE = { own: 'our own event photo', desk: 'already used on this desk', commons: 'Wikimedia Commons', parliament: 'UK Parliament official portrait', openverse: 'Openverse', pexels: 'Pexels', pixabay: 'Pixabay', museum: 'a museum\'s open collection', ai: 'generated background, not a real photograph' };

const PICTURED = new Set(['ig1d', 'placard', 'duo', 'bignum', 'vigil', 'tick', 'phone']);
async function prepare(doc, { team = 'uk', posts = [], opts = {} } = {}) {
  if (!doc || !Array.isArray(doc.cardOptions) || !doc.cardOptions.length) return { doc, notes: [] };
  const lang = langOf(team), sources = sourcesOf(doc), notes = [];
  const ctx = { team, posts, opts, sources, notes, found: {}, turns: {}, photos: [], credited: new Set(), until: Date.now() + (opts.budgetMs || BUDGET_MS), numbers: JSON.stringify([doc.action || {}, sources]) };
  // doc.photoNeed says what a picture for this post should show, for every
  // older card that has none. A quote keeps to pictures of the person quoted.
  const topic = doc.photoNeed && (doc.photoNeed.q || doc.photoNeed.who) ? doc.photoNeed : null;
  const run = async (card, label) => {
    let c = topic && PICTURED.has(card.template) && !(card.photo && card.photo.url) && !card.photoNeed && !(card.quote && card.name) ? { ...card, photoNeed: topic } : card; const up = C.upgrade(c, { sources, lang }); if (up) { c = up; notes.push(`${label}: drawn in the approved design`); }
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
  // One more option: the same words in the approved design this team has waited
  // longest for. It leads when the team has just seen the chosen look twice.
  const lead = cardOptions.find((o) => o.id === doc.cardChoice) || cardOptions[0];
  let turn = '';
  if (lead && !cardOptions.some((o) => o.id === 'cycle')) {
    const c = V.another(lead.card, doc, posts, cardOptions.map((o) => o.card));
    if (c) {
      cardOptions.push({ id: 'cycle', label: C.LAYOUTS[c.layout].name, why: 'The approved design this board has gone longest without', card: c });
      if (V.tired(lead.card, posts)) { turn = 'cycle'; notes.push('card: this board has led with that design twice lately, so the next approved one leads'); }
    }
  }
  const chosen = cardOptions.find((o) => o.id === (turn || doc.cardChoice));
  let card = chosen ? chosen.card : doc.card ? await run(doc.card, 'card') : null, choice = chosen ? chosen.id : doc.cardChoice;
  if (!card && cardOptions.length) { card = cardOptions[0].card; choice = cardOptions[0].id; notes.push('card: the first good option was used instead'); }
  if (!card) {
    const words = plain(doc.card && (doc.card.headline || doc.card.caption || doc.card.quote || doc.card.label)) || plain(sources[0]).split(/(?<=[.!?])\s/)[0];
    card = { template: 'cgo', layout: 'type', ground: 'blue', headline: C.sentence(words, sources, lang).slice(0, 130) }; notes.push('card: no option could go out, so the post has a words-only card');
  }
  const facts = Array.isArray(doc.facts) ? doc.facts.slice() : [];
  for (const p of ctx.photos) facts.push({ claim: `Photo: ${p.alt}`, status: ['own', 'parliament'].includes(p.source) ? 'verified' : 'check', url: p.page || p.url, source: `Found by the engine: ${WHERE[p.source]}${p.credit ? `. Credit on the card: ${p.credit}` : ''}${['commons', 'openverse', 'pexels', 'pixabay'].includes(p.source) ? '. Check it shows the right person or place' : p.source === 'desk' ? '. Check whose photo it is before reusing it' : ''}` });
  // The picture's description has to match the card that now goes out.
  const changed = JSON.stringify(card) !== JSON.stringify((doc.cardOptions.find((o) => o && o.id === doc.cardChoice) || {}).card || doc.card);
  const alt = changed && ['cgo', 'carousel'].includes(card.template) ? C.altOf(card).slice(0, 900) : '';
  return { doc: { ...doc, card, cardOptions, ...(alt ? { altText: alt } : {}), ...(choice ? { cardChoice: choice } : {}), facts }, notes };
}

// Drafts made before the approved designs (Chris, 22 Dec 2026: "update old
// drafts too"): cards only, words untouched, and the old cards stay on the post
// (doc.oldCards). Drafts a person made or already sent on are left alone.
const OLD_OK = new Set(['cgo', 'carousel', 'story']);
function isOld(post) {
  const d = (post && post.doc) || {};
  if (!post || post.status !== 'review' || d.own || d.oldCards || !Array.isArray(d.cardOptions) || !d.cardOptions.length) return false;
  const dated = (c) => c && (c.template === 'carousel' ? (c.slides || []).some(dated) : c.template === 'free' ? !c.unique : !OLD_OK.has(c.template));
  return !!(dated(d.card) || d.cardOptions.some((o) => o && dated(o.card)));
}
// A redrawn draft that asked for a photo and got none (a photo site was busy)
// is drawn again from its old cards, up to four times, unless someone has
// changed it since.
const TRIES = 5;
// A picture that isn't what the draft asked for (the wrong parliament), or one
// turned down by hand (photoNeed.not, a list of src):
// taken off and looked for again.
const stray = (d) => !!(d && d.photoNeed && d.photoNeed.q) && [d.card, ...(d.cardOptions || []).map((o) => o && o.card)].some((c) => PH.photosOn(c).some((p) => (d.photoNeed.not || []).includes(p.src) || PH.misfit(d.photoNeed.q, p)));
function wantsPhoto(post) {
  const d = (post && post.doc) || {}, need = d.photoNeed, old = d.oldCards;
  if (!post || post.status !== 'review' || d.own || !old || !Array.isArray(old.cardOptions) || !(need && (need.q || need.who))) return false;
  if (post.updated_by !== 'engine') return false;
  if (stray(d)) return true;
  if ((old.tries == null ? 1 : old.tries) >= TRIES && !(need.made && need.made.url)) return false;
  return !(d.cardOptions || []).some((o) => o && PH.photosOn(o.card).length);
}
async function refreshOld(store, { opts = {}, budgetMs = 200000, log = () => {} } = {}) {
  const until = Date.now() + budgetMs, tally = { done: 0, left: 0, failed: 0, pictured: 0 };
  const todo = (await store.enginePosts({ statuses: ['review'], limit: 1000 })).filter((p) => isOld(p) || wantsPhoto(p)), teams = {};
  const one = async (post) => {
    // Photo sites that are busy are waited for if there's time, or left to the next run.
    const busy = post.doc.photoNeed && post.doc.photoNeed.made ? 0 : PH.busyFor(); if (Date.now() + busy > until) { tally.left++; return; } if (busy) await new Promise((r) => setTimeout(r, busy));
    try {
      const posts = teams[post.team_id] || (teams[post.team_id] = await store.enginePosts({ team_ids: [post.team_id], limit: 200 }));
      const others = posts.filter((p) => p.id !== post.id), again = !isOld(post), wrong = again && stray(post.doc), was = again ? { ...post.doc, ...post.doc.oldCards, facts: (post.doc.facts || []).filter((f) => !/^Found by the engine: /.test((f && f.source) || '')) } : post.doc;
      ['at', 'tries', 'oldCards'].forEach((k) => { if (again) delete was[k]; });
      const r = await prepare(was, { team: post.team_id, posts: others, opts: { ...opts, budgetMs: 40000 } });
      const got = r.doc.cardOptions.some((o) => PH.photosOn(o.card).length), refused = !got && PH.busyFor() > 0;
      if (again && refused && !wrong) { tally.left++; return; } // not a fair try: nobody answered
      const { card, cardOptions, cardChoice, altText, altTexts } = was;
      const doc = { ...r.doc, oldCards: { card, cardOptions, cardChoice, altText, altTexts, at: new Date().toISOString(), tries: again ? (post.doc.oldCards.tries ?? 1) + (refused ? 0 : 1) : refused ? 0 : 1 } };
      const saved = await store.engineUpdatePost(post.id, post.version, { doc, title: post.title, post_at: post.post_at, updated_by: 'engine' });
      if (!saved) { tally.failed++; return; } // someone saved it meanwhile: the next hour tries again
      await store.engineEvent({ post_id: post.id, team_id: post.team_id, who: 'engine', action: 'save', detail: { keys: ['card', 'cardOptions', 'altText'], why: 'redrawn in the approved designs', notes: r.notes.slice(0, 6) } });
      teams[post.team_id] = others.concat({ ...post, doc }); tally.done++; if (got) tally.pictured++;
    } catch (e) { tally.failed++; log(`${post.id}: ${e.message}`); }
  };
  // Four teams at a time; one team's drafts in turn, so each sees the pictures the last one took.
  const queue = [...new Set(todo.map((p) => p.team_id))].sort((a, b) => (b === 'uk') - (a === 'uk') || a.localeCompare(b));
  await Promise.all([0, 1, 2, 3].map(async () => { for (let t = queue.shift(); t; t = queue.shift()) for (const p of todo.filter((x) => x.team_id === t).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) await one(p); }));
  return tally;
}

const RULES = [
  `Cards (Chris, 22 Dec 2026; replaces every earlier list of designs, including the one in your own notes): draw every card with template "cgo". Give each draft 3 cardOptions in clearly different layouts, then one unique design (below). Work through ALL the approved designs: designs_due lists, for each kind of post, the ones this team has gone longest without. Take the kind that fits the post, use its first design that suits the words, and put its id in the card as design ("B2-3"). Don't recommend the same layout on more than two drafts in a run. engine_create adds one more approved design to each draft by itself.\n${C.GUIDE}`,
  'Which layout: petition or story = full, split, side; deadline = leaf, month, days, closing or date; event = date; signatures = sheet, seats, big, prog, or buttonStyle "sign"; victory or good news = split, full, big, type or list with cheer; satire = notice, with its label; delivery or rally = trio, top, full; quote = side, band, or type in italic; vote or law explained = list, line, bars, dots, cols; then and now = duo; an outlet\'s real headline = article (outlet and date as published, its words unchanged); a real front page = page, when the post answers or comments on that day\'s papers: engine_papers lists the latest UK front pages; open one, read the paper\'s name off the masthead and its headline word for word, and give the card paper (the id), outlet and headline, which is OUR comment on the page, never a pretend headline. Never name a paper you have not read off the page; a letter, Bill or ruling = doc (exact words); prayer, feast or mourning = full with a photo, or type in italic, ground "ink", no button. Victories and good news should look like it: bright photographs of people celebrating or of the person helped, or a big number on blue, never a sombre picture.',
  'Photos: every card that can carry a photograph asks for one. Call engine_photos (team, q in English for what the picture should show, or who for a named person), look at what comes back, and put the best in photo; or leave photo out and give photoNeed { q } or { who }, and the engine finds, copies and credits one when the draft is saved. Ask for something particular to this post ("empty school corridor", "candles in a dark church window"), not the same candle or the same Big Ben each time; pictures the team used in the last 45 days are passed over. Religious posts (Chris, 22 Dec 2026: feasts, saints, scripture, prayer, Sundays, martyrs) always get religious art that shows the post\'s own story: best a stained-glass window of it, else a museum painting; name the scene ("stained glass Stoning of Saint Stephen", "Adoration of the Shepherds painting") and look at what comes back: a window or painting of something else, a candle or a landscape is not good enough. For modern news never use one. For a person, only a picture of that person; never a stand-in face. For a post about family life or childhood, ask for a photograph of a family with children ("mother and two children walking in a park"): that is welcome, but never as if they were the people in the story. No fitting photograph? Generate a background (Chris, 22 Dec 2026), photo-like, with the Canva generate-image tool, inside the limits of the work account: no paid service beyond it, and the moment Canva says it is cooling down or out of credits, stop asking it for the rest of the run and use Z-Image Turbo instead (free; the z_image_turbo_generate tool of the Hugging Face connector): resolution "1120x1440 ( 7:9 )", everything else as it comes. It returns a link to the picture, which soon expires, so pass that link straight on. It miscounts, so never ask it for a number of people or things that matters, and if it answers with an error or a quota message, stop asking it for the rest of the run too. Never use a FLUX model: its terms bar campaigning. Generate ordinary things and anonymous scenes: a stadium seat, a few fans from behind, an empty chair, a candle, a corridor, rain on a window, a family with children in a park. Never a real person or anyone who could pass for them, the subject of a petition, a real or recognisable place (a seat from the ground is fine, the ground is not), an event as if it had been photographed, or a logo, sign or document. Never for news that needs the real picture. End the prompt with "no text, no logos, no recognisable place or person" and look at the result. For the link from Canva: open the Canva design "Content engine backgrounds (export page)", set_background with the new media id, commit, then export-design as jpg, 1080 by 1350. Call engine_photos with made { url, prompt, alt }. When neither can make one, or those tools are not there, you may draw a simple setting yourself instead (seats, a window, a candle; no people, which come out as cut-outs): one svg, width 1080, height 1350, under 60 KB, only shapes, gradients, masks and filters, no words, no style attributes, no outside files, passed as made { svg, prompt, alt }; drop it if it looks crude. Each is checked, kept and labelled "AI-generated image", and comes back as the photo for the card. For a draft listed in bare_drafts, also pass its id and the desk redraws it. At most 5 in a run, new drafts first, only after engine_photos finds nothing. Our own event photos come first, but never one whose box or placard shows another petition or number.',
  'New petitions (Chris, 22 Dec 2026): a card for a new or newly launched petition mostly uses the petition\'s own title, word for word as on its page, as a large headline, with only the button and the logo: no label line (such as "Petition · Scotland") and no subheading. Use another headline only now and then, for variety or when the title is too long to set large.',
  'Photo credits (Chris, 22 Dec 2026): the card draws a photo\'s credit itself, small and level in the margin under the logo, never sideways and never over the picture. Give photo.credit only when the licence asks for one (Commons, Openverse, Pixabay names, museum pictures) and "AI-generated image" for pictures the engine generated. Licensed stock that needs no credit (Adobe Stock bought by the team) gets no credit at all, not even an AI label. Never write a credit into the headline, sub or text on the picture.',
  `Unique design (Chris, 22 Dec 2026): one extra cardOption on every draft, id "unique", and whenever somebody asks for one. Not one of the layouts: composed for this post alone.\n${C.UNIQUE}`,
  'Card check: engine_create mends or holds back any card with an empty field, words in capitals, tiny text, too many words or a colour that is not ours, and says what it did in card_notes. Read card_notes and fix the cause in the next draft.',
];

// Drafts still without a picture, for the run to generate one for.
const bare = (posts) => posts.filter((p) => wantsPhoto(p) && !p.doc.photoNeed.made).map((p) => ({ id: p.id, team: p.team_id, title: p.title, wanted: p.doc.photoNeed.q || p.doc.photoNeed.who }));
module.exports = { bare, prepare, isOld, wantsPhoto, refreshOld, mend, blocking, sourcesOf, RULES };
