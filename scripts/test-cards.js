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
  eq('photo found, copied and credited; bad option out; old design redrawn', [out.doc.cardOptions.map((o) => o.id), out.doc.card.photo.src, out.doc.card.photo.credit, out.doc.card.photoNeed, out.doc.cardOptions[1].card.headline], [['a', 'c'], 'commons:Candle in a dark church', 'Ann Photographer, CC BY 2.0', undefined, 'Rachel weeping for her children']);
  eq('the other finds are one tap away', out.doc.card.photoOptions.length, 3);
  eq('the photo is listed as a fact to check', [out.doc.facts.length, out.doc.facts[0].status], [1, 'check']);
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
  const mine = { title: 'My own', card: { template: 'ig1d', headline: 'HELLO THERE EVERYONE' } };
  eq('posts people compose are left alone', (await L.prepare(mine, { opts })).doc === mine, true);
  eq('the guide names every layout but the front page, which needs a person', Object.keys(C.LAYOUTS).every((k) => k === 'page' ? !C.GUIDE.includes('· page (') : C.GUIDE.includes(`· ${k} (`)), true);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
