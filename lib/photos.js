'use strict';
// The photo finder (Chris, 22 Dec 2026): a fitting photograph for a card,
// looked for in this order, with nothing for a person to set up:
//
//   1. our own event photos (config/own-photos.json), matched on what the
//      picture shows; pictures from earlier posts as a last resort
//   2. a named person: Wikimedia Commons pictures of them, then the official
//      UK Parliament portrait. Never somebody else's face as a stand-in.
//   3. free stock and Creative Commons pictures: Wikimedia Commons, then
//      Openverse (which covers Flickr). Only licences that allow cropping,
//      words on top and any use: CC0, public domain, CC BY, CC BY-SA.
//   4. Pexels and Pixabay (Chris, 22 Dec 2026), once their free keys are set
//      (PEXELS_API_KEY, PIXABAY_API_KEY). Pexels bars photos showing a person
//      from any political use, so only its pictures of places and things are
//      offered. Results are kept for a day, as Pixabay asks.
//
// A picture used by the team in the last 45 days is passed over, so the same
// candle never comes round again. The chosen picture is copied into
// desk-assets (so the card can always be drawn and downloaded) and carries the
// credit its licence asks for. Every source is free; 1 to 3 need no key.

const F = require('./fromlink');
const OWN = require('../config/own-photos.json');

const FRESH_DAYS = 45;
const UA = { 'User-Agent': 'CitizenGO-desk/1.0 (photo finder)', Accept: 'application/json' };
const STOP = new Set('the a an of in on at to for and or with from by is are was be this that our their his her its as it no not who what photo picture image showing people person official portrait'.split(' '));
const words = (t) => [...new Set(String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w)))];
const text = (html) => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const TITLES = /\b(mp|msp|mla|ms|rt|hon|the|dr|sir|dame|lord|lady|baroness|baron|rev|revd|mr|mrs|miss|prof)\b\.?/gi;
const nameWords = (n) => words(String(n || '').replace(TITLES, ' '));
const base = () => String(process.env.SUPABASE_URL || '').trim().replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
const assetUrl = (p) => `${base()}/storage/v1/object/public/desk-assets/${p}`;

// Every photo on a card, slide by slide, and in its options.
function photosOn(card) {
  if (!card || typeof card !== 'object') return [];
  const own = ['photo', 'photo2', 'photo3'].map((k) => card[k]).filter((p) => p && p.url);
  return own.concat((card.slides || []).flatMap(photosOn), (card.layers || []).filter((l) => l && l.type === 'photo' && l.url));
}
const keyOf = (p) => String((p && (p.src || p.url)) || '').replace(/^.*\/(legacy\/|_blob\/)/, 'legacy/').replace(/^.*\/desk-assets\//, '');

// Which pictures the team has used lately (key -> how often).
function usedIn(posts, now = Date.now()) {
  const used = new Map();
  for (const p of posts || []) {
    if (now - Date.parse(p.created_at || p.updated_at || 0) > FRESH_DAYS * 864e5) continue;
    const seen = new Set(photosOn(p.doc && p.doc.card).flatMap((x) => [keyOf(x), keyOf({ url: x.url })]));
    seen.forEach((k) => used.set(k, (used.get(k) || 0) + 1));
  }
  return used;
}

// 1. Our own, by how many words of the request the picture's description has.
function fromOwn({ q, who, team, posts, numbers = '' }) {
  const want = words(q), person = nameWords(who);
  const pool = OWN.photos.filter((p) => !p.teams || p.teams.includes(team)).map((p) => ({ url: assetUrl(p.path), src: p.path, alt: p.alt, tags: p.tags, shows: p.shows, source: 'own' }));
  const known = new Set(pool.map((p) => p.src));
  for (const p of posts || []) for (const x of photosOn(p.doc && p.doc.card)) {
    const k = keyOf(x); if (known.has(k) || !x.alt || !/\/desk-assets\//.test(x.url) || /photo needed/i.test(x.alt)) continue;
    known.add(k); pool.push({ url: x.url, src: x.src || k, alt: x.alt, credit: x.credit, fx: x.fx, fy: x.fy, z: x.z, source: 'desk' });
  }
  return pool.map((p) => {
    const have = new Set(words(`${p.alt} ${p.tags || ''}`));
    if (person.length && !person.every((w) => have.has(w))) return null;
    // A number painted on a petition box only fits the post about that number.
    if (p.shows && !String(numbers).includes(p.shows)) return null;
    const hit = want.filter((w) => have.has(w)).length;
    const score = person.length ? 1 : want.length ? hit / want.length : 0;
    return score >= 0.6 && (person.length || hit >= 2) ? { ...p, score } : null;
  }).filter(Boolean).sort((a, b) => b.score - a.score || (a.source === 'own' ? -1 : 1));
}

// Wikimedia asks for one request at a time; the free sites answer 429 to a
// burst. So each site has its own queue, a refusal is tried once more after the
// wait it asks for, and what went wrong is counted for the cron's log.
const GAP = { 'commons.wikimedia.org': 1500, 'upload.wikimedia.org': 250, 'api.openverse.org': 1000 };
const queues = {}, trouble = {}, rests = {};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const note = (host, what) => { const k = `${host} ${what}`; trouble[k] = (trouble[k] || 0) + 1; };
const takeTrouble = () => { const t = { ...trouble }; Object.keys(trouble).forEach((k) => delete trouble[k]); return t; };
// A site that has said "too many requests" twice is left alone for as long as
// it asked (a minute at least), so nothing keeps knocking.
const resting = (host) => Math.max(0, (rests[host] || 0) - Date.now());
const busyFor = () => Math.min(resting('commons.wikimedia.org'), resting('api.openverse.org'));
const rest = (host, s) => { rests[host] = Date.now() + Math.min(Math.max(Number(s) || 60, 60), 3600) * 1000; };
function inTurn(url, job, opts = {}) {
  const host = new URL(url).hostname, gap = opts.gap != null ? opts.gap : GAP[host]; if (gap == null) return job();
  const run = (queues[host] || Promise.resolve()).then(job);
  queues[host] = run.catch(() => {}).then(() => wait(gap));
  return run;
}
async function getJson(url, opts = {}) {
  const { fetchImpl = fetch, ms = 8000, headers = {} } = opts, host = new URL(url).hostname;
  const once = async () => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetchImpl(url, { headers: { ...UA, ...headers }, signal: ctl.signal });
      if (r.ok) return { json: await r.json() };
      const ask = Number(r.headers && r.headers.get && r.headers.get('retry-after')) || 0; note(host, r.status);
      return r.status === 429 || r.status === 503 ? { busy: true, ask } : {};
    } catch (e) { note(host, e.name === 'AbortError' ? 'timeout' : 'failed'); return {}; } finally { clearTimeout(t); }
  };
  return inTurn(url, async () => {
    if (resting(host)) return null;
    let r = await once();
    if (r.busy && r.ask <= 8) { await wait(opts.gap === 0 ? 0 : (r.ask || 3) * 1000); r = await once(); }
    if (r.busy) rest(host, r.ask);
    return r.json || null;
  }, opts);
}

// Licences that let us crop, add words and use the card anywhere.
function licenceOk(name) {
  const s = String(name || '').toLowerCase();
  if (/\bnc\b|-nc|\bnd\b|-nd|non-?commercial|no ?deriv|fair use|gfdl only/.test(s)) return false;
  return /\bcc0\b|public domain|\bpdm?\b|\bcc[ -]by\b|^by(-sa)?\b/.test(s);
}
const needsCredit = (l) => !/cc0|public domain|^pdm?\b/i.test(String(l || ''));
const NOT_PHOTO = /\b(map|logo|diagram|chart|graph|coat of arms|flag of|seal of|icon|stamp|painting|drawing|engraving|poster|screenshot|signature|plan of|book|page \d|pdf|svg)\b/i;

// Wikimedia Commons: photographs only, wide enough, licence read from its own metadata.
async function fromCommons({ q, who }, opts) {
  const search = who ? `"${String(who).replace(TITLES, ' ').replace(/["\s]+/g, ' ').trim()}"` : words(q).slice(0, 6).join(' ');
  if (!search.replace(/"/g, '').trim()) return [];
  const u = `https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrnamespace=6&gsrlimit=20&gsrsearch=${encodeURIComponent(`${search} filetype:bitmap`)}&prop=imageinfo&iiprop=url%7Csize%7Cmime%7Cextmetadata&iiurlwidth=1920&iiextmetadatafilter=LicenseShortName%7CArtist%7CImageDescription`;
  const j = await getJson(u, opts);
  const person = nameWords(who);
  return ((j && j.query && j.query.pages) || []).sort((a, b) => (a.index || 0) - (b.index || 0)).map((p) => {
    const i = (p.imageinfo || [])[0], m = (i && i.extmetadata) || {}; if (!i) return null;
    const title = String(p.title || '').replace(/^File:/, '').replace(/\.\w+$/, '').replace(/_/g, ' '), lic = text(m.LicenseShortName && m.LicenseShortName.value);
    if (!/^image\/jpeg$/.test(i.mime) || Math.min(i.width, i.height) < 800 || !licenceOk(lic) || NOT_PHOTO.test(title)) return null;
    // The file's own title has to name the person, or have the subject in it.
    const have = new Set(words(`${title} ${text(m.ImageDescription && m.ImageDescription.value).slice(0, 300)}`)), inTitle = new Set(words(title));
    if (person.length ? !person.every((w) => inTitle.has(w)) : !(words(q).some((w) => have.has(w)) && namesPlace(q, [...have].join(' ')) && namesBody(q, [...have].join(' ')))) return null;
    const artist = text(m.Artist && m.Artist.value).slice(0, 60);
    return { url: i.width > 1920 && i.thumburl ? i.thumburl : i.url, src: `commons:${title}`, page: i.descriptionurl, alt: title, credit: needsCredit(lic) ? [artist || 'Wikimedia Commons', lic].join(', ') : '', licence: lic, source: 'commons', portrait: /official portrait/i.test(title) };
  }).filter(Boolean).sort((a, b) => Number(a.portrait) - Number(b.portrait)); // a person at work before their official portrait
}

// The official portrait of a sitting or former UK parliamentarian.
// A search that finds little is tried again on its first two words.
async function fromCommonsWide({ q, who }, opts) {
  const got = await fromCommons({ q, who }, opts); if (who || got.length > 2 || words(q).length < 3) return got;
  const more = await fromCommons({ q: words(q).slice(0, 2).join(' ') }, opts);
  return got.concat(more.filter((m) => !got.some((g) => g.src === m.src)));
}
async function fromParliament({ who }, opts) {
  const n = nameWords(who); if (n.length < 1) return [];
  const j = await getJson(`https://members-api.parliament.uk/api/Members/Search?Name=${encodeURIComponent(n.join(' '))}&skip=0&take=5`, opts);
  const hits = ((j && j.items) || []).map((x) => x.value || {}).filter((v) => { const h = nameWords(v.nameDisplayAs); return v.id && n.every((w) => h.includes(w)); });
  if (hits.length !== 1) return []; // two people with one name: a person has to choose
  return [{ url: `https://members-api.parliament.uk/api/Members/${hits[0].id}/Portrait?cropType=ThreeFour`, fallback: `https://members-api.parliament.uk/api/Members/${hits[0].id}/Portrait?cropType=OneOne`, src: `parliament:${hits[0].id}`, page: `https://members.parliament.uk/member/${hits[0].id}/portrait`, alt: `Official portrait of ${hits[0].nameDisplayAs}`, credit: 'UK Parliament, CC BY 3.0', licence: 'CC BY 3.0', source: 'parliament', fy: 0.15 }];
}

async function fromOpenverse({ q, who }, opts) {
  if (who) return []; // tags are too loose to trust with a face
  const s = words(q).slice(0, 5).join(' '); if (!s) return [];
  const j = await getJson(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(s)}&license=cc0,pdm,by,by-sa&category=photograph&page_size=20`, opts);
  return ((j && j.results) || []).filter((r) => r && /^https:/.test(r.url || '') && licenceOk(r.license) && Math.min(r.width || 0, r.height || 0) >= 800 && !NOT_PHOTO.test(r.title || '') && [namesPlace, namesBody].every((ok) => ok(q, `${r.title || ''} ${(r.tags || []).map((t) => t.name).join(' ')}`)) && !r.mature)
    .map((r) => { const lic = /cc0|pdm/.test(r.license) ? 'CC0' : `CC ${String(r.license).toUpperCase()} ${r.license_version || ''}`.trim(); return { url: r.url, src: `openverse:${r.id}`, page: r.foreign_landing_url, alt: text(r.title) || s, credit: needsCredit(lic) ? [text(r.creator).slice(0, 60) || 'Openverse', lic].join(', ') : '', licence: lic, source: 'openverse' }; });
}

// Stock sites answer with anything close: the US Capitol for a Canadian Senate,
// a mountain for a ministry. So a picture has to match more than half of what
// was asked, and a place that was named has to be named in its own words too.
const BODY = new Set(words('parliament parliamentary senate congress supreme high court federal national house commons lords general assembly council hall building chamber church cathedral world united nations organization organisation headquarters state city international ministry government legislature palace square christmas easter advent christian catholic bible nativity noel navidad natale natal'));
const SAME = [['corridor', 'hallway'], ['sofa', 'couch'], ['television', 'tv'], ['crib', 'nativity', 'manger'], ['cell', 'prison', 'jail'], ['graveyard', 'cemetery'], ['colour', 'color', 'colourful', 'colorful'], ['bible', 'scripture']].map((l) => l.map((w) => words(w)[0]).filter(Boolean));
const placesIn = (q) => words((String(q || '').match(/\p{Lu}[\p{L}'’-]+/gu) || []).join(' ')).filter((w) => !BODY.has(w));
const one = (w) => w.replace(/ies$/, 'y').replace(/(?<=ch|sh|x|ss)es$|(?<!s)s$/, '');
const hasWord = (have, w) => { const h = new Set([...have].map(one)), k = one(w); return h.has(k) || SAME.some((l) => l.some((x) => one(x) === k) && l.some((x) => h.has(one(x)))); };
const namesPlace = (q, desc) => { const names = placesIn(q), have = new Set(words(desc)); return !names.length || names.some((w) => hasWord(have, w)); };
// "Ohio Supreme Court" is not any courthouse in Ohio, nor "Senate of Canada" any
// tower: when a place and its institution are both named, both have to be there.
const BODIES = ['parliament parliamentary senate congress legislature legislatura congreso parlament sejm', 'supreme', 'cathedral catedral', 'headquarters'].map(words);
const namesBody = (q, desc) => { const want = words(q), have = new Set(words(desc)); return !placesIn(q).length || BODIES.every((l) => !want.some((w) => l.includes(w)) || l.some((w) => hasWord(have, w))); };
const SIGN = /\b(neon|signage|signboard|billboard)\b/i;
function fits(q, desc) {
  if (!namesBody(q, desc) || (SIGN.test(desc) && !SIGN.test(q))) return false;
  const want = [...new Set(words(q))], have = new Set(words(desc)), hit = want.filter((w) => hasWord(have, w)).length;
  return namesPlace(q, desc) && hit >= Math.min(want.length, Math.max(2, Math.floor(want.length / 2) + 1));
}

// Somebody else's brand on show, or a named politician at a lectern: wrong
// behind our words, whatever the search was for.
const BRAND = /\b(netflix|disney|youtube|google|facebook|instagram|tiktok|whatsapp|twitter|amazon|apple|iphone|spotify|coca[ -]?cola|mcdonalds?)\b/i;
const OFFICE = /\b(president|prime minister|minister|premier|chancellor|ambassador|senator|governor|addresses|speaks|speech)\b/i;
// Never what a post means unless it says so: pumpkins for a martyr's day, an
// airport for a city, a state's capitol for the US Congress.
const ODD = [/halloween|jack-o|pumpkin/i, /\bairport\b/i, /state[- ]capitol/i];
function misfit(q, p) {
  if (ODD.some((x) => x.test(p.alt || '') && !x.test(q))) return true;
  const stock = ['pixabay', 'pexels'].includes(p.source), said = `${p.alt || ''} ${stock ? String(p.page || '').replace(/-/g, ' ') : ''}`;
  return (stock && (!fits(q, p.alt) || (BRAND.test(said) && !BRAND.test(q)))) || (['openverse', 'commons'].includes(p.source) && OFFICE.test(p.alt || '') && !OFFICE.test(q));
}

// One day's memory of a keyed search, when the caller has somewhere to keep it.
async function daily(key, opts, get) {
  const c = opts && opts.cache; if (!c) return get();
  try { const hit = await c.get(key); if (hit && Date.now() - Date.parse(hit.computed_at) < 864e5) return hit.value; } catch (e) { /* ask again */ }
  const v = await get(); if (v) { try { await c.set(key, v); } catch (e) { /* not kept */ } } return v;
}
const PEOPLE = /\b(m[ae]n|wom[ae]n|persons?|people|child(?:ren)?|kids?|girls?|boys?|bab(?:y|ies)|toddlers?|infants?|newborn|teen\w*|adults?|famil(?:y|ies)|couples?|mothers?|fathers?|mum|mom|dad|parents?|grand\w+|sons?|daughters?|brothers?|sisters?|friends?|crowds?|audience|group|portraits?|selfie|face|hands?|fingers?|feet|foot|legs?|arms?|hair|eyes?|smil\w+|priests?|nuns?|monks?|pastors?|brides?|grooms?|bridal|students?|pupils?|teachers?|doctors?|nurses?|surgeons?|patients?|workers?|soldiers?|police\w*|protest\w*|commuters?|tourists?|pedestrians?|someone|s?he|his|her|models?|silhouettes?|holding|wearing|praying|sitting|walking|pregnan\w+)\b/i;
async function fromPexels({ q, who }, opts = {}) {
  const key = opts.pexelsKey || process.env.PEXELS_API_KEY, s = words(q).slice(0, 5).join(' '); if (!key || who || !s) return [];
  const j = await daily(`pexels:${s}`, opts, async () => { const r = await getJson(`https://api.pexels.com/v1/search?query=${encodeURIComponent(s)}&per_page=30`, { ...opts, headers: { Authorization: key } }); return r && { photos: (r.photos || []).map((p) => ({ id: p.id, width: p.width, height: p.height, url: p.url, alt: p.alt, photographer: p.photographer, src: { large2x: p.src && p.src.large2x } })) }; });
  // No description means no way to tell whether somebody is in it.
  return ((j && j.photos) || []).filter((p) => p.alt && fits(q, p.alt) && !PEOPLE.test(p.alt) && p.src && p.src.large2x && Math.min(p.width, p.height) >= 800)
    .map((p) => ({ url: p.src.large2x, src: `pexels:${p.id}`, page: p.url, alt: text(p.alt), credit: `${text(p.photographer).slice(0, 60)}, Pexels`, licence: 'Pexels', source: 'pexels' }));
}
async function fromPixabay({ q, who }, opts = {}) {
  const key = opts.pixabayKey || process.env.PIXABAY_API_KEY, s = words(q).slice(0, 5).join(' ').slice(0, 100); if (!key || who || !s) return [];
  const j = await daily(`pixabay:${s}`, opts, async () => { const r = await getJson(`https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(s)}&image_type=photo&safesearch=true&min_width=1000&min_height=800&per_page=30`, opts); return r && { hits: (r.hits || []).map((p) => ({ id: p.id, pageURL: p.pageURL, tags: p.tags, user: p.user, largeImageURL: p.largeImageURL, isAiGenerated: p.isAiGenerated })) }; });
  return ((j && j.hits) || []).filter((p) => /^https:/.test(p.largeImageURL || '') && !p.isAiGenerated && !/\bai[ -]generated\b/i.test(p.tags || '') && !NOT_PHOTO.test(p.tags || '') && fits(q, p.tags))
    .map((p) => ({ url: p.largeImageURL, src: `pixabay:${p.id}`, page: p.pageURL, alt: text(p.tags) || s, credit: `${text(p.user).slice(0, 60)}, Pixabay`, licence: 'Pixabay', source: 'pixabay' }));
}
// Paintings of the scene for feasts, scripture and saints, from museums that put
// their public-domain pictures out under CC0. The Met needs no key.
const SACRED = /\b(nativity|manger|bethlehem|shepherds?|magi|wise men|epiphany|madonna|virgin|holy family|holy innocents|herod|annunciation|visitation|adoration|crucifixion|resurrection|calvary|last supper|pentecost|ascension|apostles?|evangelists?|angels?|archangels?|saint|st|christ|jesus|good samaritan|prodigal son|noah|moses|david|flight into egypt|stained glass|altarpiece|painting)\b/i;
const BARE = /\b(nudes?|naked|venus|bath(?:ers?|ing))\b/i;
const named = (q, t) => { const have = new Set(words(t)); return words(q).filter((w) => have.has(w)).length >= Math.min(2, words(q).length); };
async function fromMet({ q, who }, opts = {}) {
  if (who || !SACRED.test(q)) return [];
  const j = await getJson(`https://collectionapi.metmuseum.org/public/collection/v1.1/search?q=${encodeURIComponent(words(q).slice(0, 5).join(' '))}&hasImages=true&medium=Paintings&limit=8`, opts);
  const got = await Promise.all(((j && j.objectIDs) || []).slice(0, 8).map((id) => getJson(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${encodeURIComponent(id)}`, opts)));
  return got.filter((o) => o && o.isPublicDomain && /^https:/.test(o.primaryImage || '')).map((o) => ({ o, t: `${o.title} ${(o.tags || []).map((x) => x && x.term).join(' ')}` })).filter(({ t }) => named(q, t) && !BARE.test(t))
    .map(({ o }) => ({ url: o.primaryImage, fallback: o.primaryImageSmall || undefined, src: `met:${o.objectID}`, page: o.objectURL, alt: `${text(o.title)}, painting${o.artistDisplayName ? ` by ${text(o.artistDisplayName)}` : ''}`, credit: `${o.artistDisplayName ? `${text(o.artistDisplayName).slice(0, 50)}, ` : ''}The Met`, licence: 'CC0', source: 'museum' }));
}
async function fromEuropeana({ q, who }, opts = {}) {
  const key = opts.europeanaKey || process.env.EUROPEANA_API_KEY; if (!key || who || !SACRED.test(q)) return [];
  const j = await getJson(`https://api.europeana.eu/record/v2/search.json?wskey=${encodeURIComponent(key)}&query=${encodeURIComponent(words(q).slice(0, 5).join(' AND '))}&reusability=open&media=true&qf=${encodeURIComponent('TYPE:IMAGE')}&rows=20`, opts);
  return ((j && j.items) || []).map((o) => {
    const url = [].concat(o.edmIsShownBy || [])[0] || '', rights = String([].concat(o.rights || [])[0] || ''), title = text([].concat(o.title || [])[0] || ''), who2 = text([].concat(o.dataProvider || [])[0] || '');
    const lic = /publicdomain\/(mark|zero)/.test(rights) ? 'CC0' : /licenses\/by(-sa)?\//.test(rights) ? `CC ${rights.match(/licenses\/(by(?:-sa)?)\/([\d.]+)?/).slice(1).filter(Boolean).join(' ').toUpperCase()}` : '';
    if (!/^https:/.test(url) || !lic || !named(q, title) || BARE.test(title)) return null;
    return { url, src: `europeana:${o.id}`, page: String(o.guid || '').split('?')[0], alt: title, credit: [who2.slice(0, 60) || 'Europeana', needsCredit(lic) ? lic : ''].filter(Boolean).join(', '), licence: lic, source: 'museum' };
  }).filter(Boolean);
}
// Generated backgrounds (Chris, 22 Dec 2026: "where photos are lacking ... but
// do so sensibly"): ordinary things and anonymous scenes only, never a real
// person, the subject of a petition or a real place. The prompt comes with the
// picture and is checked here; "no ..." clauses in it are left out of the check.
const NOT_MADE = [
  [/\b(parliament|westminster|downing street|big ben|elizabeth tower|capitol|white house|vatican|supreme court|st\.? james'?s? park|wembley|old trafford|anfield|landmarks?|famous|replica|lookalike|in the style of)\b/i, 'a real or famous place'],
  [/\b(whole|entire|aerial|exterior|outside|view) (?:of |view of )?(?:an? |the )?(?:\w+ )?(stadium|cathedral|court|hospital|school|prison|embassy)\b/i, 'a whole building that could pass for a real one'],
  [/\b(portrait|close-?up of (?:an? |the |his |her )?(?:\w+ )?face|politicians?|minister|celebrit\w+|judge|activist|campaigner|prisoner|victim|patient)\b/i, 'a person who could pass for somebody real'],
  [/\b(logo|badge|flag|newspaper|headline|document|letterhead|certificate|petition|placard|banner)s?\b/i, 'something that would pass for a real document, sign or badge'],
];
const SEASONS = new Set('Christmas Advent Easter Lent Bible Christian Nativity'.split(' '));
function madeIssues(prompt, sources = []) {
  const said = String(prompt || '').trim(); if (said.length < 20) return ['the prompt used to make it is missing'];
  const p = said.replace(/\b(?:no|without|not)\b[^,.;]*/gi, ' '), out = NOT_MADE.filter(([re]) => re.test(p)).map(([, why]) => `it asks for ${why}`);
  const named = p.match(/(?<=[\p{Ll}\d,;:]\s)\p{Lu}[\p{L}'’-]{2,}/gu) || [];
  if (named.some((w) => !SEASONS.has(w))) out.push(`it names something real (${named.filter((w) => !SEASONS.has(w)).join(', ')})`);
  // Names in the post itself, however they are written in the prompt.
  const names = new Set(sources.flatMap((s) => String(s).match(/(?<=[\p{Ll}\d,;:]\s)\p{Lu}\p{Ll}[\p{L}'’-]{2,}(?:\s\p{Lu}\p{Ll}[\p{L}'’-]+)+/gu) || []).map((n) => n.toLowerCase()));
  const low = p.toLowerCase(); if ([...names].some((n) => low.includes(n))) out.push('it names somebody or somewhere in the post');
  return out;
}
const MADE_CREDIT = 'AI-generated image';
// Photo-like backgrounds come from Canva, within the work account's credits, then
// from Z-Image Turbo on Hugging Face (free). When neither can make one Claude may
// draw a simple one itself, as an SVG (Chris, 22 Dec 2026). Only drawing: nothing that runs, loads a file or writes words. Answers
// what is wrong with it.
const SVG_MAX = 60000;
const SVG_TAGS = new Set('svg g defs symbol use path rect circle ellipse line polyline polygon lineargradient radialgradient stop pattern mask clippath filter fegaussianblur feturbulence fecolormatrix feoffset feblend fecomposite feflood femerge femergenode fedropshadow fecomponenttransfer fefunca fefuncr fefuncg fefuncb fedisplacementmap femorphology'.split(' '));
function svgIssues(svg) {
  const s = String(svg || '').trim(), out = [];
  if (!/^<svg\s[^>]*>[\s\S]*<\/svg>$/.test(s)) return ['it is not one complete svg'];
  if (Buffer.byteLength(s) > SVG_MAX) out.push(`it is over ${SVG_MAX / 1000} KB: repeat shapes with <use>`);
  if (/<[!?]|&(?!amp;|lt;|gt;|quot;|#39;)/.test(s)) out.push('it has comments, a doctype or entities');
  const root = s.match(/^<svg\s[^>]*>/)[0];
  if (!/\sxmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(root) || !/\swidth="1080"/.test(root) || !/\sheight="1350"/.test(root)) out.push('the svg tag needs xmlns, width="1080" and height="1350"');
  const odd = [...new Set([...s.matchAll(/<\/?\s*([^\s/>]+)/g)].map((m) => m[1].toLowerCase()).filter((t) => !SVG_TAGS.has(t)))];
  if (odd.length) out.push(`it uses ${odd.slice(0, 5).join(', ')}`);
  if (/[\s"'/](?:on\w+|style)\s*=/i.test(s) || /javascript:|@import|data:/i.test(s)) out.push('it has scripts or styles');
  if ([...s.matchAll(/(?:href\s*=\s*["']?|url\(\s*["']?)\s*([^\s"')]*)/gi)].some((m) => !m[1].startsWith('#'))) out.push('it loads something from outside');
  if (s.replace(/<[^>]*>/g, '').trim()) out.push('it has words in it');
  return out;
}
// Kept in engine_cache and shown by /api/desk?op=art to people signed in to the
// desk, checked again on the way out; the finished card is an ordinary picture.
const DRAWING = /^\/api\/desk\?op=art&id=([0-9a-f]{20})$/;
async function keepDrawing(store, svg) {
  const s = String(svg).trim(), id = require('crypto').createHash('sha256').update(s).digest('hex').slice(0, 20);
  await store.engineCacheSet(`art:${id}`, { svg: s });
  return `/api/desk?op=art&id=${id}`;
}
async function drawing(store, id) {
  if (!/^[0-9a-f]{20}$/.test(String(id || ''))) return null;
  const r = await store.engineCacheGet(`art:${id}`), svg = r && r.value && r.value.svg;
  return svg && !svgIssues(svg).length ? svg : null;
}
const mix = (...lists) => { const out = []; for (let i = 0; i < Math.max(0, ...lists.map((l) => l.length)); i++) lists.forEach((l) => { if (l[i]) out.push(l[i]); }); return out; };

// Candidates, best first, without the ones used lately (those are listed as
// skipped, so a run can see why a favourite did not come back).
async function find({ q = '', who = '', not = [], team = 'uk', posts = [], numbers = '', limit = 8 }, opts = {}) {
  const used = usedIn(posts), args = { q, who, team, posts, numbers };
  const own = fromOwn(args);
  const [met, europeana, commons, parl, pexels, pixabay] = await Promise.all([fromMet(args, opts), fromEuropeana(args, opts), fromCommonsWide(args, opts), who ? fromParliament(args, opts) : [], fromPexels(args, opts), fromPixabay(args, opts)]);
  // A stranger's face never ends up on a post by accident: unless the request
  // asks for people, pictures described as showing them are passed over.
  const calm = (l) => (who ? l : l.filter((p) => (PEOPLE.test(q) || !PEOPLE.test(p.alt || '')) && !misfit(q, p)));
  // Openverse allows few searches a day without a key, so only when it's needed.
  const open = who || calm(commons).length + pexels.length + pixabay.length > 3 ? [] : await fromOpenverse(args, opts);
  // Pictures from earlier posts help with a person we have shown before; for a
  // subject they come last, so new pictures keep arriving.
  const ours = own.filter((p) => p.source === 'own'), desk = own.filter((p) => p.source === 'desk');
  const all = who ? [...ours, ...desk, ...commons, ...parl] : [...ours, ...mix(mix(met, europeana), calm(commons), calm(pexels), calm(pixabay)), ...calm(open), ...desk], seen = new Set();
  const fresh = all.filter((p) => { const k = keyOf(p); if (seen.has(k)) return false; seen.add(k); return !not.includes(p.src) && !used.has(k) && !used.has(keyOf({ url: p.url })); });
  return { photos: fresh.slice(0, limit), skipped: all.length - fresh.length };
}

// Keep a copy and shape it as a card's photo.
async function keep(p, opts = {}) {
  const save = opts.save || F.saveFromLink;
  let url = p.url;
  const copy = (u) => inTurn(u, async () => {
    try { return (await save(u, opts)).url; } catch (e) {
      note(new URL(u).hostname, `copy: ${e.message}`.slice(0, 80)); if (!/answered (429|503)/.test(e.message)) throw e;
      await wait(opts.gap === 0 ? 0 : 4000); return (await save(u, opts)).url;
    }
  }, opts);
  if (!/\/desk-assets\//.test(url) && !DRAWING.test(url)) { try { url = await copy(p.url); } catch (e) { if (!p.fallback) throw e; url = await copy(p.fallback); } }
  const out = { url, src: p.src, alt: p.alt, source: p.source };
  ['credit', 'page', 'fx', 'fy', 'z'].forEach((k) => { if (p[k] != null && p[k] !== '') out[k] = p[k]; });
  return out;
}

module.exports = { fits, misfit, madeIssues, svgIssues, keepDrawing, drawing, DRAWING, MADE_CREDIT, takeTrouble, busyFor, find, keep, usedIn, photosOn, keyOf, fromOwn, fromCommons, fromParliament, fromOpenverse, fromPexels, fromPixabay, fromMet, fromEuropeana, licenceOk, FRESH_DAYS };
