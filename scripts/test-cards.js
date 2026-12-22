#!/usr/bin/env node
'use strict';
// The approved card designs (desk/cards.js), the photo finder (lib/photos.js)
// and what engine_create does with a draft's cards (lib/cards.js), against a
// fake web: nothing is fetched.
// Usage: node scripts/test-cards.js

process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://x.supabase.co';
const C = require('../desk/cards.js');
const PH = require('../lib/photos');
const L = require('../lib/cards');
let passed = 0, failed = 0;
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) { console.log(`  ok    ${name}`); passed++; } else { console.log(`  FAIL  ${name}\n          expected ${e}\n          got      ${a}`); failed++; }
}
const codes = (c) => C.check(c).map((i) => `${i.code}:${i.field}`);
const cgo = (o) => ({ template: 'cgo', ...o });
const jpg = (title, o = {}) => ({ index: o.index || 1, title: `File:${title}.jpg`, imageinfo: [{ url: `https://upload.example/${encodeURIComponent(title)}.jpg`, thumburl: `https://upload.example/1920-${encodeURIComponent(title)}.jpg`, width: o.width || 3000, height: 2000, mime: o.mime || 'image/jpeg', descriptionurl: `https://commons.example/${encodeURIComponent(title)}`, extmetadata: { LicenseShortName: { value: o.lic || 'CC BY 2.0' }, Artist: { value: '<a href="x">Ann Photographer</a>' }, ImageDescription: { value: o.desc || title } } }] });
const web = (routes) => async (url) => { const k = Object.keys(routes).find((r) => url.includes(r)); return { ok: !!k, json: async () => (k ? routes[k] : null) }; };
const V = require('../lib/variety');
const PP = require('../lib/papers');
const save = async (u) => { if (/broken|ThreeFour/.test(u)) throw new Error('no'); return { url: `https://x.supabase.co/storage/v1/object/public/desk-assets/desk/2026-12/${Buffer.from(u).toString('hex').slice(-12)}.jpg` }; };

(async () => {
  // check
  eq('a good card passes', codes(cgo({ layout: 'type', headline: 'Should a teacher know more about your child than you do?' })), []);
  eq('an unknown layout', codes(cgo({ layout: 'poster', headline: 'Some words here' })), ['layout:layout']);
  eq('empty fields and a missing photo', codes(cgo({ layout: 'big', headline: '' })).concat(codes(cgo({ layout: 'full', headline: 'Two words' }))), ['empty:number', 'empty:headline', 'photo:photo']);
  eq('"undefined" never goes out', codes(cgo({ layout: 'type', headline: 'undefined signatures today' })), ['junk:headline']);
  eq('capitals, one word, hashtag', [...codes(cgo({ layout: 'type', headline: 'THEY FAILED. THEY ARE BACK.' })), ...codes(cgo({ layout: 'type', headline: 'Betrayed' })), ...codes(cgo({ layout: 'type', headline: 'Say no today', sub: 'Share #WHO' }))], ['caps:headline', 'short:headline', 'hashtag:sub']);
  eq('initials in a sentence are not shouting', codes(cgo({ layout: 'type', headline: 'WHO, UN and EU talks are back' })), []);
  eq('too long to read', codes(cgo({ layout: 'frame', photo: { url: 'x' }, headline: 'word '.repeat(20) })), ['long:headline']);
  eq('bars need numbers; squares need x out of y', [...codes(cgo({ layout: 'bars', headline: 'How we compare', items: 'UK | many\nFrance | 14' })), ...codes(cgo({ layout: 'dots', headline: 'Most say no', number: '11', goal: '10' }))], ['items:items', 'number:number']);
  eq('numbers as each country writes them', ['27,264', '273.885', '27 264', '1.2 million', '£125.25', '3,5 mio'].map(C.num), [27264, 273885, 27264, 1200000, 125.25, 3500000]);
  eq('fresh designs: tiny text, off-brand colour, empty layer', codes({ template: 'free', bg: '#0f2742', layers: [{ type: 'text', text: 'small', size: 1.8, color: '#fff' }, { type: 'rect', fill: '#FFD400' }, { type: 'text', text: '', size: 5 }] }), ['tiny:layers.0', 'colour:layers.1.fill', 'empty:layers.2']);
  eq('brand colours', ['#4285F4', '#15181D', '#fff', 'rgba(17,17,17,.5)', '#CFDDF3', '#f2b45a', '#c00', '#0a7d32'].map(C.onBrand), [true, true, true, true, true, false, false, false]);
  eq('a before-and-after with nested dates is caught', codes({ template: 'beforeafter', before: { date: '2007' }, after: { date: '2026' } }).length, 4);

  // older designs become approved ones
  const src = ['White capitals on black. Text: 11 January. The WHO treaty talks are back. Negotiators meet again.'];
  const up = C.upgrade({ template: 'ig1d', kicker: '11 JANUARY', headline: 'THE WHO TREATY TALKS ARE *BACK*', sub: 'November ended without a deal.', photo: { url: 'https://p/x.jpg' } }, { sources: src });
  const say = (t, src, lang = 'en') => C.sentence(t, [src], lang);
  eq('titles keep their The, stressed words calm down, little words stay small', [say('CANCEL THE BODY', 'People asked Netflix to cancel The Body. The body text says the same.'), say('BACK AGAIN', 'The bill is BACK again.'), say('PEOPLE HAVE EVER UNDERGONE THIS', 'They have EVER undergone it.'), say('¿QUÉ SE HACE CON MENORES?', 'Se hace mucho con menores.', 'es'), say('THE WHO TREATY TALKS ARE BACK', 'Now the WHO treaty talks are back.')], ['Cancel The Body', 'Back again', 'People have ever undergone this', '¿Qué se hace con menores?', 'The WHO treaty talks are back']);
  eq('ig1d in capitals becomes a sentence, names kept', [up.layout, up.headline, up.label, up.photo.url], ['split', 'The WHO treaty talks are back', '11 January', 'https://p/x.jpg']);
  const q = C.upgrade({ template: 'duo', variant: 'top', quote: 'The time to prevent a massacre is before Christmas', name: 'Shawn Wright', role: 'International Christian Concern' });
  eq('a quote card keeps the words, name and role', [q.layout, q.italic, q.headline, q.name, q.role], ['side', true, '“The time to prevent a massacre is before Christmas”', 'Shawn Wright', 'International Christian Concern']);
  const said = ['Nel Trattato dell\'OMS i Santi Innocenti. Holy Innocents, 28 December. It is Christmas Eve in Westminster.'];
  eq('initials inside an elided word are kept', C.sentence('IL TRATTATO DELL\'OMS TORNA', said, 'it'), 'Il Trattato dell\'OMS torna');
  eq('a short line above keeps its names and months', C.upgrade({ template: 'vigil', kicker: 'HOLY INNOCENTS · 28 DECEMBER', headline: 'We remember them' }, { sources: said, lang: 'en' }).label, 'Holy Innocents · 28 December');
  eq('a German line with a noun the post never uses is left alone', C.sentence('DAS GESETZ KOMMT ZURÜCK', ['Es kommt zurück, das ist klar.'], 'de'), 'DAS GESETZ KOMMT ZURÜCK');
  const bn = C.upgrade({ template: 'bignum', number: '206,314', headline: 'HAVE SAID *NO* TO THE TREATY', sub: 'Talks restart.' }, { sources: [] });
  eq('a big number reads on into its line', [bn.number, bn.headline, bn.sub], ['206,314', 'have said no to the treaty', 'Talks restart.']);
  const ba = C.upgrade({ template: 'beforeafter', headline: 'Netflix, *te estamos hablando*', before: { date: '20 NOV 2026', text: '130.000+ firmas' }, after: { date: '3 DIC 2026', text: '280.000+ firmas' } });
  eq('then and now is read from nested fields', [ba.layout, ba.items], ['line', '20 NOV 2026 | 130.000+ firmas\n3 DIC 2026 | 280.000+ firmas']);
  eq('then and now with no title of its own gets no English one', C.upgrade({ template: 'beforeafter', beforeLabel: '2015', before: '65,909 births', afterLabel: '2025', after: '54,125 births' }).layout, 'duo');
  eq('an off-brand fresh design gives up its words', C.wordsOf({ template: 'free', bg: '#7a0f14', layers: [{ type: 'text', size: 8, text: 'Le luci non bastano' }, { type: 'text', size: 3.4, text: 'Servono aiuti' }] }), { template: 'cgo', layout: 'type', ground: 'blue', headline: 'Le luci non bastano', sub: 'Servono aiuti' });
  eq('the description says what the card shows', C.altOf({ template: 'cgo', layout: 'big', number: '1%', headline: 'of people', sub: 'A survey' }), '1% of people. A survey.');
  eq('a verse with no photo asks for a quiet picture', C.upgrade({ template: 'vigil', headline: '"Rachel weeping"', kicker: '' }, {}), { template: 'cgo', layout: 'full', ground: 'ink', italic: true, headline: '“Rachel weeping”', photoNeed: { q: 'candle dark church' } });
  eq('a sheet needs its next number', codes(cgo({ layout: 'sheet', headline: 'Room for one more', items: '56,141 | Signed\n56,142 | Signed' })), ['empty:number']);
  eq('a mock notice must be labelled', codes(cgo({ layout: 'notice', from: 'Penalty notice', items: 'Offence | Thinking\nVolume | Silent', headline: 'Mind what you think' })), ['empty:tag']);
  eq('a month needs a real date', codes(cgo({ layout: 'month', headline: 'MPs decide then', month: 'January', when: '15 January', week: 'M T W T F S S' })), ['date:when']);
  eq('an unknown celebration or logo is caught', codes(cgo({ layout: 'type', headline: 'We won this one', cheer: 'fireworks', logo: 'grey' })), ['cheer:cheer', 'logo:logo']);
  eq('outlet news sheets are left as they are', C.upgrade({ template: 'torn', headline: 'x' }), null);

  // licences
  eq('licences we can crop and write on', ['CC0', 'Public domain', 'CC BY 2.0', 'CC BY-SA 4.0', 'by', 'pdm', 'CC BY-NC 2.0', 'by-nd', 'CC BY-NC-ND 4.0', 'Fair use', ''].map(PH.licenceOk), [true, true, true, true, true, true, false, false, false, false, false]);

  // the finder
  const commons = { query: { pages: [jpg('Candle in a dark church', { index: 1 }), jpg('Church candle votive', { index: 2, lic: 'CC0' }), jpg('Map of candle makers', { index: 3 }), jpg('Candle nc', { index: 4, lic: 'CC BY-NC 2.0' }), jpg('Candle tiny', { index: 5, width: 500 })] } };
  const open = { results: [{ id: 'a1', url: 'https://live.example/a1.jpg', title: 'Candles at night', license: 'by', license_version: '2.0', creator: 'Bob', width: 2000, height: 1500, foreign_landing_url: 'https://flickr.example/a1' }] };
  const opts = { fetchImpl: web({ 'commons.wikimedia.org': commons, 'openverse.org': open }), save };
  const now = new Date().toISOString();
  let r = await PH.find({ q: 'candle dark church', team: 'uk' }, opts);
  eq('subjects: only usable licences, sizes and photographs, best first', r.photos.map((p) => p.src), ['commons:Candle in a dark church', 'commons:Church candle votive', 'openverse:a1']);
  eq('credit only where the licence asks for it', r.photos.map((p) => p.credit), ['Ann Photographer, CC BY 2.0', '', 'Bob, CC BY 2.0']);
  r = await PH.find({ q: 'candle dark church', team: 'uk', posts: [{ created_at: now, doc: { card: { photo: { url: 'https://x/desk-assets/desk/1.jpg', src: 'commons:Candle in a dark church' } } } }] }, opts);
  eq('the candle used last week is passed over', [r.photos[0].src, r.skipped], ['commons:Church candle votive', 1]);
  const old = new Date(Date.now() - 60 * 864e5).toISOString();
  eq('after 45 days it may come back', PH.usedIn([{ created_at: old, doc: { card: { photo: { url: 'u', src: 's' } } } }]).size, 0);

  const people = { query: { pages: [jpg('Official portrait of Carla Lockhart MP', { index: 1 }), jpg('Carla Lockhart speaking in Belfast', { index: 2 }), jpg('Lockhart River', { index: 3 })] } };
  const members = { items: [{ value: { id: 4774, nameDisplayAs: 'Carla Lockhart' } }] };
  const pOpts = { fetchImpl: web({ 'commons.wikimedia.org': people, 'members-api': members, 'openverse.org': open }), save };
  r = await PH.find({ who: 'Carla Lockhart MP', team: 'uk' }, pOpts);
  eq('a person: only pictures naming them, at work before the portrait', r.photos.map((p) => p.src), ['commons:Carla Lockhart speaking in Belfast', 'commons:Official portrait of Carla Lockhart MP', 'parliament:4774']);
  eq('two members with one name: no guess', (await PH.fromParliament({ who: 'John Smith' }, { fetchImpl: web({ 'members-api': { items: [{ value: { id: 1, nameDisplayAs: 'John Smith' } }, { value: { id: 2, nameDisplayAs: 'John Smith' } }] } }) })).length, 0);
  eq('a portrait crop that fails falls back', (await PH.keep(r.photos[2], pOpts)).src, 'parliament:4774');

  eq('our own: a box with another number is not used', PH.fromOwn({ q: 'petition delivery colchester council', team: 'uk', numbers: 'other' }).length, 0);
  eq('our own: it is for the post about that number', PH.fromOwn({ q: 'petition delivery colchester council', team: 'uk', numbers: 'box of 27,264' }).length, 2);
  eq('our own: another country does not get them', PH.fromOwn({ q: 'march for life london crowd', team: 'pl' }).length, 0);
  eq('nothing reachable: no photos, no error', (await PH.find({ q: 'candle', team: 'uk' }, { fetchImpl: async () => { throw new Error('down'); } })).photos.length, 0);

  // a draft on its way in
  const doc = { title: 'Holy Innocents', altText: 'A candle. Text: Rachel weeping for her children.', cardChoice: 'a', facts: [], cardOptions: [
    { id: 'a', label: 'Candle', card: cgo({ layout: 'full', italic: true, headline: 'Rachel weeping for her children', photoNeed: { q: 'candle dark church' } }) },
    { id: 'b', label: 'Fresh', card: { template: 'free', bg: '#000', layers: [{ type: 'text', text: 'gold', size: 1, color: '#f2b45a' }] } },
    { id: 'c', label: 'Old', card: { template: 'vigil', headline: 'RACHEL WEEPING FOR HER *CHILDREN*' } },
  ] };
  let out = await L.prepare(doc, { team: 'uk', posts: [], opts });
  eq('photo found, copied and credited; bad option out; old design redrawn', [out.doc.cardOptions.map((o) => o.id), out.doc.card.photo.src, out.doc.card.photo.credit, out.doc.card.photoNeed, out.doc.cardOptions[1].card.headline], [['a', 'c', 'cycle'], 'commons:Candle in a dark church', 'Ann Photographer, CC BY 2.0', undefined, 'Rachel weeping for her children']);
  eq('the other finds are one tap away', out.doc.card.photoOptions.length, 3);
  eq('each option takes its own photo, and each is listed as a fact to check', [out.doc.facts.length, out.doc.facts[0].status], [2, 'check']);
  eq('the notes say what happened', out.notes.map((n) => n.split(':')[0]), ['Fresh', 'Old']);
  eq('the draft passed in is not changed', [doc.cardOptions.length, !!doc.cardOptions[0].card.photo], [3, false]);
  out = await L.prepare(doc, { team: 'uk', opts: { fetchImpl: async () => { throw new Error('down'); }, save } });
  eq('no photo to be had: the same words without one', [out.doc.card.layout, out.doc.card.headline, L.blocking(C.check(out.doc.card)).length], ['type', 'Rachel weeping for her children', 0]);
  out = await L.prepare({ cardOptions: [{ id: 'a', card: cgo({ layout: 'page', headline: 'We read the papers for you', outlet: 'The Daily Telegraph', dated: '22 December' }) }], cardChoice: 'a' }, { team: 'uk', opts: { save } });
  eq('a front page card with no page becomes words only', [out.doc.card.layout, out.doc.card.outlet, out.doc.card.headline], ['type', undefined, 'We read the papers for you']);
  out = await L.prepare({ title: 'T', altText: 'Good words here. More.', card: { template: 'free', layers: [] }, cardOptions: [{ id: 'x', card: { template: 'free', layers: [] } }] }, { opts });
  eq('no good card left: the post still gets one', [out.doc.card.template, out.doc.card.headline, C.check(out.doc.card).length], ['cgo', 'Good words here.', 0]);
  out = await L.prepare({ title: 'T', cardOptions: [{ id: 'x', card: cgo({ layout: 'type', headline: 'Podpisz petycję dziś', button: '15 958 podpisów', buttonStyle: 'sign' }) }] }, { team: 'pl', opts });
  eq('an English signature line never lands on a Polish card', out.doc.card.buttonStyle, 'solid');
  // every approved design takes its turn
  eq('all 247 approved designs are there, each with a known layout', [V.DESIGNS.length, new Set(V.DESIGNS.map((d) => d.id)).size, V.DESIGNS.every((d) => V.KINDS[d.kind] && (d.slides || [d.layout]).every((l) => C.LAYOUTS[l]))], [247, 247, true]);
  const seenIds = new Set(); let hist = [];
  for (let day = 0; day < 8; day++) { const dueNow = V.due(hist, 3)[V.KINDS.petition].map((x) => x.split(':')[0]); dueNow.forEach((id) => seenIds.add(id)); hist = hist.concat(dueNow.map((id, i) => ({ created_at: new Date(Date.UTC(2026, 11, 1 + day, i)).toISOString(), doc: { card: { template: 'cgo', layout: 'type', design: id } } }))); }
  eq('petition designs all come round before any comes back', V.DESIGNS.filter((d) => d.kind === 'petition').every((d) => seenIds.has(d.id)), true);
  const base = cgo({ layout: 'split', headline: 'Don’t make criminals of parents', button: 'Sign the petition', photo: { url: 'https://p/1.jpg' } });
  const next = V.another(base, { type: 'Campaign' }, [], [base]);
  eq('another design: same words, another look, passes the check', [next.headline, next.button, next.photo.url, V.looks(next) !== V.looks(base), V.known(next.design), C.check(next).length], [base.headline, base.button, 'https://p/1.jpg', true, true, 0]);
  eq('rotation never adds confetti, or drops a figure', [V.another(cgo({ layout: 'type', headline: 'Pray for the bereaved tonight' }), { type: 'Calendar' }, []).cheer, V.another(cgo({ layout: 'big', number: '27,264', headline: 'names carried by hand' }), { type: 'Campaign' }, []).number], [undefined, '27,264']);
  const led = (n) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, created_at: new Date(Date.UTC(2026, 11, 20, i)).toISOString(), doc: { card: base } }));
  out = await L.prepare({ type: 'Campaign', cardChoice: 'a', cardOptions: [{ id: 'a', card: base }] }, { posts: led(2), opts });
  eq('a look led with twice gives way to the next one', [out.doc.cardChoice, V.looks(out.doc.card) === V.looks(base)], ['cycle', false]);
  out = await L.prepare({ type: 'Campaign', cardChoice: 'a', cardOptions: [{ id: 'a', card: base }] }, { posts: led(1), opts });
  eq('otherwise the run keeps its choice', out.doc.cardChoice, 'a');

  // one-off designs in the house look
  const logo = { type: 'logo', x: 77, y: 114, w: 17, variant: 'neg' }, words = (o) => ({ type: 'text', text: 'One empty chair at the table', font: 'robotoserif', size: 11, x: 6, y: 20, w: 80, h: 50, color: '#F4F7FB', ...o });
  const uni = (...layers) => ({ template: 'free', unique: true, bg: '#4285F4', layers });
  eq('a unique design in the house look passes', codes(uni(words(), logo)), []);
  eq('one that is not ours is caught', [codes(uni(words({ font: 'anton' }), logo)), codes(uni(words())), codes(uni(words({ x: 1 }), logo)), codes(uni(words({ text: 'ONE EMPTY CHAIR AT THE TABLE' }), logo))], [['font:layers'], ['logo:layers'], ['edge:layers'], ['caps:layers']]);

  // Pexels and Pixabay
  const px = { photos: [{ id: 1, width: 3000, height: 2000, url: 'https://www.pexels.com/photo/1', alt: 'Empty wooden pews in a church', photographer: 'Jo', src: { large2x: 'https://images.pexels.com/1.jpg' } }, { id: 2, width: 3000, height: 2000, url: 'u', alt: 'Woman praying in a church', photographer: 'Al', src: { large2x: 'https://images.pexels.com/2.jpg' } }, { id: 3, width: 3000, height: 2000, url: 'u', alt: '', photographer: 'Al', src: { large2x: 'https://images.pexels.com/3.jpg' } }] };
  const pb = { hits: [{ id: 7, pageURL: 'https://pixabay.com/7', tags: 'church, pews', user: 'sam', largeImageURL: 'https://pixabay.com/get/7.jpg' }, { id: 8, pageURL: 'x', tags: 'church, ai generated', user: 'sam', largeImageURL: 'https://pixabay.com/get/8.jpg' }] };
  const kOpts = { pexelsKey: 'k1', pixabayKey: 'k2', fetchImpl: web({ 'api.pexels.com': px, 'pixabay.com/api': pb }) };
  eq('Pexels: nobody in the picture; Pixabay: nothing made by AI', (await PH.find({ q: 'empty church pews', team: 'uk' }, kOpts)).photos.filter((p) => p.source !== 'own').map((p) => [p.src, p.credit]), [['pexels:1', 'Jo, Pexels'], ['pixabay:7', 'sam, Pixabay']]);
  eq('without keys neither is asked', (await PH.find({ q: 'empty church pews', team: 'uk' }, { fetchImpl: kOpts.fetchImpl })).photos.filter((p) => p.source !== 'own').length, 0);
  const mem = {}, cache = { get: async (k) => mem[k] || null, set: async (k, value) => { mem[k] = { value, computed_at: new Date().toISOString() }; } }; let asked = 0;
  const count = { ...kOpts, cache, fetchImpl: async (u) => { if (/pixabay/.test(u)) asked++; return kOpts.fetchImpl(u); } };
  await PH.fromPixabay({ q: 'church pews' }, count); await PH.fromPixabay({ q: 'church pews' }, count);
  eq('a Pixabay search is kept for a day, and no key is stored', [asked, /k1|k2/.test(JSON.stringify(mem))], [1, false]);

  // museums
  const met = { objectID: 5, isPublicDomain: true, primaryImage: 'https://images.metmuseum.org/5.jpg', title: 'The Adoration of the Shepherds', artistDisplayName: 'Mantegna', objectURL: 'https://www.metmuseum.org/5', tags: null };
  const eu = { items: [{ id: '/1/a', title: ['Adoration of the Shepherds'], edmIsShownBy: ['https://m.eu/a.jpg'], rights: ['http://creativecommons.org/publicdomain/mark/1.0/'], dataProvider: ['Rijksmuseum'], guid: 'https://www.europeana.eu/item/1/a?utm=1' }, { id: '/1/b', title: ['Adoration of the Shepherds'], edmIsShownBy: ['https://m.eu/b.jpg'], rights: ['http://rightsstatements.org/vocab/InC/1.0/'] }] };
  const art = { europeanaKey: 'e', fetchImpl: web({ '/v1.1/search': { objectIDs: [5] }, '/objects/5': met, 'api.europeana.eu': eu }) };
  eq('a feast gets museum paintings, public domain only', (await PH.find({ q: 'adoration shepherds', team: 'uk' }, art)).photos.filter((p) => p.source === 'museum').map((p) => [p.src, p.credit]), [['met:5', 'Mantegna, The Met'], ['europeana:/1/a', 'Rijksmuseum']]);
  eq('news never does', (await PH.find({ q: 'parliament vote', team: 'uk' }, art)).photos.filter((p) => p.source === 'museum').length, 0);

  const bay = [['Senate of Canada building', 'capitol, dome, washington, dc, government, federal, congress, senate, usa, building'], ['Croatian Parliament Zagreb Sabor', 'parliament, building, budapest, city, hungary'], ['Ohio Supreme Court building', 'supreme-court, court, washington-dc, usa, architecture, building'], ['Nationalratssaal Bern', 'mountains, alps, switzerland, bern'], ['hospital incubator empty', 'cafe, interior, furniture'], ['Bundeshaus Bern', 'bundeshaus, facade, bern'], ['hospital corridor empty', 'hallway, hospital, clean'], ['baby shoes', 'baby shoe, infant, footwear'], ['family with children walking in a park', 'family, children, walking, park, autumn'], ['Pula Croatia arena', 'coliseum, stone, pula, croatia']];
  eq('a stock picture of the wrong place is left out, the right one kept', bay.map(([q, t]) => PH.fits(q, t)), [false, false, false, false, false, true, true, true, true, true]);
  const off = [['Senate of Canada building', { source: 'pixabay', alt: 'toronto, canada, ontario, skyline, building, tower' }], ['Ohio Supreme Court building', { source: 'pixabay', alt: 'courthouse, court, building, dayton, ohio' }], ['open door light', { source: 'pixabay', alt: 'open, sign, neon, light, door' }], ['television remote sofa', { source: 'pixabay', alt: 'television, sofa, remote', page: 'https://pixabay.com/photos/netflix-watching-tv-1/' }], ['United Nations General Assembly hall', { source: 'openverse', alt: 'Barbados - Prime Minister Addresses General Debate' }], ['Senate of Canada building', { source: 'pixabay', alt: 'senate, ottawa, canada, building' }], ['Pula Croatia arena', { source: 'commons', alt: 'Pula arena' }]];
  eq('nor another building in the same place, a neon sign, a brand or a politician at a lectern', off.map(([q, p]) => PH.misfit(q, p)), [true, true, true, true, true, false, false]);
  eq('nor pumpkins, an airport or a state capitol, unless asked for', [['cemetery candles night', 'halloween, graveyard, pumpkin, candle'], ['Zagreb old town church', 'Zagreb Airport 20090711 0288'], ['US Capitol Washington DC', 'washington-state, state-capitol, capitol, dome'], ['Zagreb airport', 'Zagreb Airport hall'], ['US Capitol Washington DC', 'US Capitol west side']].map(([q, alt]) => PH.misfit(q, { source: 'commons', alt })), [true, true, true, false, false]);
  const wrongPic = { id: 'w', team_id: 'ca', status: 'review', updated_by: 'engine', doc: { photoNeed: { q: 'Senate of Canada building' }, oldCards: { cardOptions: [{}], tries: 5 }, cardOptions: [{ id: 'a', card: { template: 'cgo', layout: 'full', photo: { url: 'https://x/y.jpg', source: 'pixabay', alt: bay[0][1] } } }] } };
  eq('a draft that got a wrong one is redone, but not after a person changes it', [L.wantsPhoto(wrongPic), L.wantsPhoto({ ...wrongPic, updated_by: 'ann' })], [true, false]);

  const turned = { ...wrongPic, doc: { ...wrongPic.doc, photoNeed: { q: 'hospital entrance', not: ['commons:A real hospital'] }, cardOptions: [{ id: 'a', card: { template: 'cgo', layout: 'full', photo: { url: 'https://x/y.jpg', source: 'commons', src: 'commons:A real hospital', alt: 'A real hospital' } } }] } };
  eq('a picture turned down by hand is replaced, and never found again', [L.wantsPhoto(turned), (await PH.find({ q: 'empty church pews', team: 'uk', not: ['pexels:1'] }, kOpts)).photos.some((p) => p.src === 'pexels:1')], [true, false]);

  // generated backgrounds
  const ok = 'Photograph of one empty blue plastic seat at a football ground, a few fans from behind, no text, no logos, no recognisable place or person';
  eq('a stadium seat and some fans pass; the ground, a named person or a sign do not; a family with children does', [ok, 'Photograph of the entire stadium at night under lights', 'A quiet street outside the home of Shahzad Masih at dusk', 'A family with two small children walking on a beach, seen from behind', 'A man holding a placard in the rain, soft light', ''].map((p) => PH.madeIssues(p).length > 0), [false, true, true, false, true, true]);
  eq('nor a name from the post in small letters', PH.madeIssues('photograph of st james park seats in the rain', ['The match at St James Park was called off']).length > 0, true);
  const made = async (prompt) => (await L.prepare({ title: 'T', platforms: { facebook: 'The seats are empty.' }, cardChoice: 'a', cardOptions: [{ id: 'a', card: { template: 'cgo', layout: 'full', headline: 'The seats are empty tonight', photo: { url: 'https://export.example/x.jpg', source: 'ai', alt: 'An empty seat', prompt } } }] }, { opts: { ...opts, gap: 0, save: async () => ({ url: 'https://x.supabase.co/storage/v1/object/public/desk-assets/ai.jpg' }) } })).doc;
  const good = await made(ok), poor = await made('Photograph of the entire stadium at night under lights');
  eq('a generated background is copied and labelled on the card and in the facts', [good.card.photo.credit, /desk-assets/.test(good.card.photo.url), good.facts.some((f) => f.status === 'check' && /not a real photograph/.test(f.source))], ['AI-generated image', true, true]);
  eq('one that breaks the rules comes off the card', !!(poor.card.photo && poor.card.photo.url), false);

  const svg = (body, head = 'width="1080" height="1350"') => `<svg xmlns="http://www.w3.org/2000/svg" ${head}><defs><linearGradient id="a"><stop offset="0"/></linearGradient></defs>${body}</svg>`;
  eq('a plain drawing passes', PH.svgIssues(svg('<g filter="url(#b)"><rect width="9" height="9" fill="url(#a)"/><use href="#s"/></g>')), []);
  eq('scripts, words, outside files, styles and wrong sizes do not', [svg('<script>1</script>'), svg('<rect onload="x()"/>'), svg('<rect/onload=x()>'), svg('<text>Hi</text>'), svg('<use href="https://e.example/a.svg#x"/>'), svg('<rect fill="url(https://e.example/a)"/>'), svg('<rect style="fill:red"/>'), svg('<!-- x -->'), svg('<rect/>', 'width="10" height="10"'), 'https://e.example/a.jpg', ''].map((x) => PH.svgIssues(x).length > 0), Array(11).fill(true));

  const box = { m: {}, async engineCacheSet(k, value) { this.m[k] = { value }; }, async engineCacheGet(k) { return this.m[k] || null; } }, artUrl = await PH.keepDrawing(box, svg('<rect/>')), artId = (artUrl.match(PH.DRAWING) || [])[1];
  box.m['art:' + 'a'.repeat(20)] = { value: { svg: svg('<script/>') } };
  eq('a drawing is kept and shown, and a bad one never is', [await PH.drawing(box, artId), await PH.drawing(box, 'a'.repeat(20)), await PH.drawing(box, '../x')], [svg('<rect/>'), null, null]);
  const drawn = (await L.prepare({ title: 'T', platforms: { facebook: 'The seats are empty.' }, cardChoice: 'a', cardOptions: [{ id: 'a', card: { template: 'cgo', layout: 'full', headline: 'The seats are empty tonight', photo: { url: artUrl, source: 'ai', credit: 'AI-generated image', alt: 'Seats', prompt: ok } } }] }, { opts: { ...opts, gap: 0 } })).doc;
  eq('and stays on the card with its label', [drawn.card.photo.url, drawn.card.photo.credit], [artUrl, 'AI-generated image']);

  const kept = { url: 'https://x.supabase.co/storage/v1/object/public/desk-assets/ai.jpg', source: 'ai', credit: 'AI-generated image', alt: 'An empty seat', prompt: ok };
  const last = (await L.prepare({ title: 'T', platforms: { facebook: 'The seats are empty.' }, photoNeed: { q: 'zzz qqq', made: kept }, cardChoice: 'a', cardOptions: [{ id: 'a', card: { template: 'ig1d', headline: 'THE SEATS ARE EMPTY TONIGHT' } }] }, { opts: { ...opts, gap: 0, fetchImpl: web({}) } })).doc;
  eq('a generated background is used only when no real photo is found', last.card.photo && last.card.photo.credit, 'AI-generated image');

  // front pages
  const item = (id, pic) => `<item><title>Edition ${id}</title><link>https://www.tomorrowspapers.co.uk/${id}/</link><content:encoded><![CDATA[<img src="${pic}">]]></content:encoded></item>`;
  const up1 = 'https://www.tomorrowspapers.co.uk/wp-content/uploads/2026/12/2026-12-22-2bf61a.jpg', feed = `<rss>${item('2026-12-22-2bf61a', up1)}${item('2026-12-22-aaaaaa', 'https://evil.example/x.jpg')}</rss>`;
  const st = { v: null, async engineCacheGet() { return this.v && { value: JSON.parse(JSON.stringify(this.v)) }; }, async engineCacheSet(k, v) { this.v = v; } };
  const paperNow = Date.parse('2026-12-22T00:25:00Z'), gOpts = { fetchImpl: async () => ({ ok: true, text: async () => feed }), save, now: paperNow };
  const g1 = await PP.grab(st, gOpts), g2 = await PP.grab(st, gOpts);
  eq('front pages: kept once, only from the paper site', [g1.added, g2.added, st.v.pages.length, st.v.pages[0].date], [1, 0, 1, '2026-12-22']);
  await PP.name(st, '2026-12-22-2bf61a', { outlet: 'The Daily Telegraph', headline: 'A headline' }); await PP.grab(st, gOpts);
  eq('a name read off the page is remembered', st.v.pages[0].outlet, 'The Daily Telegraph');
  out = await L.prepare({ cardOptions: [{ id: 'a', card: cgo({ layout: 'page', headline: 'What the front page leaves out', paper: '2026-12-22-2bf61a' }) }], cardChoice: 'a' }, { team: 'uk', opts: { save, papers: st.v.pages } });
  eq('a card asking for a page gets it, credited and dated', [out.doc.card.layout, !!out.doc.card.page.url, out.doc.card.outlet, out.doc.card.dated], ['page', true, 'The Daily Telegraph', '22 December 2026']);
  await PP.grab(st, { ...gOpts, fetchImpl: async () => ({ ok: false, status: 500 }) });
  eq('a feed that is down loses nothing', [st.v.pages.length, st.v.error], [1, 'the feed answered 500']);
  await PP.grab(st, { ...gOpts, now: paperNow + 20 * 864e5, fetchImpl: async () => ({ ok: true, text: async () => '' }) });
  eq('after 14 days a page leaves the list', st.v.pages.length, 0);

  // an older draft whose post says what its picture should show
  out = await L.prepare({ type: 'Campaign', photoNeed: { q: 'candle dark church' }, cardChoice: 'a', cardOptions: [{ id: 'a', card: { template: 'ig1d', headline: 'THE TALKS ARE BACK' } }, { id: 'b', card: { template: 'duo', quote: 'We need time.', name: 'The minister' } }] }, { opts });
  eq('doc.photoNeed pictures a plain card, never somebody else\'s quote', [out.doc.cardOptions[0].card.layout, !!out.doc.cardOptions[0].card.photo, !!out.doc.cardOptions[1].card.photo], ['split', true, false]);
  eq('strict: a label we cannot write properly is left off', [C.sentence('PARLIAMENT HOUSE, CANBERRA', ['A baby is a patient.'], 'en', { short: true, strict: true }), C.sentence('PARLIAMENT HOUSE, CANBERRA', ['At Parliament House, Canberra, today.'], 'en', { short: true, strict: true })], ['', 'Parliament House, Canberra']);
  eq('strangers are passed over unless the request asks for people', [(await PH.find({ q: 'church candle', team: 'uk' }, { fetchImpl: web({ 'commons.wikimedia': { query: { pages: [{ title: 'File:Woman with church candle.jpg', imageinfo: [{ mime: 'image/jpeg', width: 2000, height: 1500, url: 'https://c/w.jpg', extmetadata: { LicenseShortName: { value: 'CC0' } } }] }] } } }) })).photos.filter((p) => p.source === 'commons').length], [0]);

  // old drafts in Review
  const olds = [{ id: 'o1', team_id: 'uk', status: 'review', version: 3, title: 'T', created_at: '2026-12-21T08:00:00Z', doc: { type: 'Campaign', platforms: { facebook: 'The talks are back.' }, cardChoice: 'a', card: { template: 'ig1d', headline: 'THE TALKS ARE BACK' }, cardOptions: [{ id: 'a', card: { template: 'ig1d', headline: 'THE TALKS ARE BACK' } }] } },
    { id: 'o2', team_id: 'uk', status: 'review', version: 1, doc: { own: true, card: { template: 'ig1d', headline: 'MINE' }, cardOptions: [{ id: 'a', card: { template: 'ig1d' } }] } }, { id: 'o3', team_id: 'uk', status: 'scheduled', version: 1, doc: { card: { template: 'ig1d', headline: 'X' }, cardOptions: [{ id: 'a', card: { template: 'ig1d' } }] } }];
  const wrote = [], db = { enginePosts: async (q) => olds.filter((p) => !q.statuses || q.statuses.includes(p.status)), engineUpdatePost: async (id, v, f) => { wrote.push([id, v, f]); Object.assign(olds.find((p) => p.id === id), { doc: f.doc, version: v + 1 }); return {}; }, engineEvent: async () => {} };
  const t1 = await L.refreshOld(db, { opts }), t2 = await L.refreshOld(db, { opts });
  eq('old drafts are redrawn once; people\'s own and approved ones are not', [t1.done, t2.done, wrote.map((w) => w[0]), wrote[0][2].doc.card.template, wrote[0][2].doc.oldCards.card.headline, wrote[0][2].doc.platforms.facebook], [1, 0, ['o1'], 'cgo', 'THE TALKS ARE BACK', 'The talks are back.']);

  const bare = { id: 'o4', team_id: 'uk', status: 'review', version: 2, updated_by: 'engine', created_at: '2026-12-21T08:00:00Z', doc: { ...olds[0].doc, photoNeed: { q: 'Leinster House Dublin' }, oldCards: { ...olds[0].doc.oldCards } } };
  olds.push(bare); eq('a redrawn draft with no photo is tried again, but not after a person changes it', [L.wantsPhoto(bare), L.wantsPhoto({ ...bare, updated_by: 'chris' }), L.wantsPhoto({ ...bare, doc: { ...bare.doc, oldCards: { ...bare.doc.oldCards, tries: 5 } } })], [true, false, false]);
  const pics = { query: { pages: [1, 2, 3].map((n) => ({ index: n, title: `File:Leinster House Dublin ${n}.jpg`, imageinfo: [{ url: `https://upload.wikimedia.org/${n}.jpg`, width: 1600, height: 1200, mime: 'image/jpeg', extmetadata: { LicenseShortName: { value: 'CC0' } } }] })) } };
  let calls = 0; const busy = async (url) => (/commons/.test(url) && ++calls === 1 ? { ok: false, status: 429, headers: { get: () => '1' } } : web({ 'commons.wikimedia.org': pics })(url));
  const t3 = await L.refreshOld(db, { opts: { ...opts, gap: 0, fetchImpl: busy, save: async (u) => ({ url: `https://x.supabase.co/storage/v1/object/public/desk-assets/${u.slice(-5)}` }) } });
  eq('a busy photo site is asked once more, and the old words come back with a picture', [t3.pictured, bare.doc.oldCards.tries, bare.doc.oldCards.card.headline, L.wantsPhoto(bare)], [1, 2, 'THE TALKS ARE BACK', false]);

  const mine = { title: 'My own', card: { template: 'ig1d', headline: 'HELLO THERE EVERYONE' } };
  eq('posts people compose are left alone', (await L.prepare(mine, { opts })).doc === mine, true);
  eq('the guide names every layout', Object.keys(C.LAYOUTS).every((k) => C.GUIDE.includes(`· ${k} (`)), true);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
