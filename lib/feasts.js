'use strict';
// Feast-day packs (Chris, 22 Dec 2026): the great feasts that Christians of
// every tradition keep, so the morning run drafts a season's posts together,
// each with its time; the desk groups them, and each is approved on its own. Our audience is
// Catholic, Orthodox, Anglican, Protestant and evangelical alike: only feasts
// most of them share are listed, and the Orthodox date is given wherever the
// Orthodox Churches keep the feast on another day (the Julian calendar, 13
// days behind until 2100, and their own Easter).

const DAY = 864e5;

// season: which pack the feast belongs to. at: suggested local time.
// kept_by: who keeps it, for the run's note to itself (never printed as a label).
const FIXED = [
  { key: 'christmas', match: /christmas|navidad|natal|no[eë]l|weihnacht|kerst|bo[zż]e narodzenie|kar[aá]csony|vianoce|bo[zž]i[cć]/i, md: '12-25', season: 'christmas', name: 'Christmas Day', at: '08:00', scripture: 'Luke 2:1-20; John 1:1-14', kept_by: 'all', orthodox: { name: 'Orthodox Christmas' } },
  { key: 'stephen', match: /stephen|stefan|esteban|estev|[eé]tienne|stefano|szczepan|istv[aá]n|[sš]tefan|stjepan/i, md: '12-26', season: 'christmas', name: 'Stephen, the first Christian martyr', at: '10:00', scripture: 'Acts 6:8 to 7:60', kept_by: 'Catholic, Anglican, Lutheran and other churches on 26 December; the Orthodox on 27 December (9 January on the Julian calendar)' },
  { key: 'innocents', match: /innocent|inocente|unschuldig|niewini|apr[oó]szent|neviniatk|nevin/i, md: '12-28', season: 'christmas', name: 'The Holy Innocents', at: '09:00', scripture: 'Matthew 2:13-18; Jeremiah 31:15', kept_by: 'Catholic, Anglican, Lutheran and other churches on 28 December; the Orthodox on 29 December (11 January on the Julian calendar)' },
  { key: 'epiphany', match: /epiphan|theophan|epifan|[eé]piphanie|dreik[oö]nig|trzech kr[oó]li|magi|reyes/i, md: '01-06', season: 'christmas', name: 'Epiphany', at: '09:00', scripture: 'Matthew 2:1-12 (the Magi); Matthew 3:13-17 (the Baptism)', kept_by: 'all; in the West it recalls the Magi, for the Orthodox (Theophany) the Baptism of Jesus', orthodox: { name: 'Theophany (Orthodox)' } },
  { key: 'annunciation', match: /annunciat|anunciaci|annonciation|verk[uü]ndigung|zwiastowan|annunciazione/i, md: '03-25', season: 'annunciation', name: 'The Annunciation', at: '09:00', scripture: 'Luke 1:26-38', kept_by: 'Catholic, Orthodox, Anglican and Lutheran churches; nine months before Christmas', orthodox: { name: 'The Annunciation (Orthodox)' } },
];
// Days from Easter Sunday. Ash Wednesday is Western only: the Orthodox begin
// Lent on Clean Monday (Easter - 48), said in the note rather than a post.
const MOVABLE = [
  { key: 'ash-wednesday', match: /ash wednesday|ceniza|cendres|ceneri|aschermittwoch|popielec|hamvaz/i, off: -46, season: 'easter', name: 'Ash Wednesday', at: '08:00', scripture: 'Joel 2:12-13; Matthew 6:1-6, 16-21', kept_by: 'Catholic, Anglican, Lutheran, Methodist and many other churches; the Orthodox begin Lent on Clean Monday', western: true },
  { key: 'palm-sunday', match: /palm|ramos|rameaux|palme|palmow|vir[aá]gvas/i, off: -7, season: 'easter', name: 'Palm Sunday', at: '08:00', scripture: 'Matthew 21:1-11', kept_by: 'all' },
  { key: 'good-friday', match: /good friday|viernes santo|vendredi saint|venerd[iì] santo|karfreitag|wielki pi|nagyp[eé]ntek/i, off: -2, season: 'easter', name: 'Good Friday', at: '09:00', scripture: 'John 18:1 to 19:42; Isaiah 53', kept_by: 'all' },
  { key: 'easter', match: /easter|pascua|p[aâ]ques|pasqua|ostern|wielkanoc|h[uú]sv[eé]t|pascha|resurrect/i, off: 0, season: 'easter', name: 'Easter Sunday', at: '07:00', scripture: 'Matthew 28:1-10; 1 Corinthians 15:3-8', kept_by: 'all', orthodox: { name: 'Orthodox Easter (Pascha)' } },
  { key: 'ascension', match: /ascension|ascensi[oó]n|himmelfahrt|wniebowst|mennybemenetel/i, off: 39, season: 'ascension', name: 'Ascension Day', at: '09:00', scripture: 'Acts 1:6-11', kept_by: 'all' },
  { key: 'pentecost', match: /pentecost|pentec[oô]te|pfingst|zes[lł]anie|p[uü]nk[oö]sd/i, off: 49, season: 'pentecost', name: 'Pentecost', at: '08:00', scripture: 'Acts 2:1-21', kept_by: 'all' },
];
const SEASONS = { christmas: 'Christmas', easter: 'Lent and Easter', annunciation: 'The Annunciation', ascension: 'Ascension', pentecost: 'Pentecost' };

const ymd = (t) => new Date(t).toISOString().slice(0, 10);
const utc = (y, m, d) => Date.UTC(y, m - 1, d);

// Western (Gregorian) Easter, the anonymous Gregorian algorithm.
function westernEaster(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(y, mo, da);
}
// Orthodox Easter (Julian computus), told as a Gregorian date (1900-2099).
function orthodoxEaster(y) {
  const a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
  const mo = Math.floor((d + e + 114) / 31), da = ((d + e + 114) % 31) + 1;
  return utc(y, mo, da) + 13 * DAY;
}

// Every feast in a Gregorian year, Western and Orthodox, as dated items.
function feastsIn(y) {
  const out = [];
  for (const f of FIXED) {
    const [m, d] = f.md.split('-').map(Number);
    const w = utc(y, m, d);
    if (f.orthodox) out.push({ ...f, date: ymd(w), tradition: 'western' });
    // Julian date for the same feast: 13 days later (December feasts land in
    // January). Orthodox churches on the revised calendar keep the Western date.
    if (f.orthodox) out.push({ ...f, key: `${f.key}-orthodox`, name: f.orthodox.name, date: ymd(w + 13 * DAY), tradition: 'orthodox', western_date: ymd(w) });
    else out.push({ ...f, date: ymd(w), tradition: 'western' });
  }
  const we = westernEaster(y), oe = orthodoxEaster(y);
  for (const f of MOVABLE) {
    const w = we + f.off * DAY;
    const same = we === oe;
    out.push({ ...f, date: ymd(w), tradition: same && !f.western ? 'shared' : 'western', ...(same || f.western ? {} : { orthodox_date: ymd(oe + f.off * DAY) }) });
    if (!same && f.orthodox) out.push({ ...f, key: `${f.key}-orthodox`, name: f.orthodox.name, date: ymd(oe + f.off * DAY), tradition: 'orthodox', western_date: ymd(w) });
  }
  return out;
}

// The local wall-clock time hh:mm on a date in a time zone, as an ISO instant.
function localIso(date, hhmm, tz) {
  const guess = Date.parse(`${date}T${hhmm}:00Z`);
  let off = 0;
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Europe/London', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      .formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
    off = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - guess;
  } catch (e) { off = 0; }
  return new Date(guess - off).toISOString();
}

// Pack id: the season and the year it starts in (Epiphany 2027 is in christmas-2026).
const packOf = (f) => `${f.season}-${Number(f.date.slice(0, 4)) - (f.season === 'christmas' && f.date.slice(5, 7) === '01' ? 1 : 0)}`;

// Refs of feasts a team's live post already covers: a post planned for the
// feast's date (in the team's zone) whose id, title or source names it, so
// drafts written before packs existed are not written twice.
function covered(posts, { tz = 'Europe/London', years } = {}) {
  const out = new Set();
  const day = (v) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(v)); } catch (e) { return String(v).slice(0, 10); } };
  const ys = years || [new Date().getUTCFullYear() - 1, new Date().getUTCFullYear(), new Date().getUTCFullYear() + 1];
  const feasts = ys.flatMap(feastsIn);
  for (const p of posts || []) {
    if (['rejected', 'archived'].includes(p.status)) continue;
    const d = p.doc || {}, g = d.posting || {};
    const when = g.at || g.suggestedAt || p.post_at;
    const dates = new Set([when ? day(when) : null, (String(p.id).match(/(\d{4})(\d{2})(\d{2})/) || []).slice(1).join('-') || null].filter(Boolean));
    const text = [p.id, d.title, d.type, d.source && d.source.ref, d.source && d.source.kind].filter(Boolean).join(' ');
    for (const f of feasts) if (dates.has(f.date) && f.match.test(text)) out.add(`feast:${f.key}:${f.date}`);
  }
  return out;
}

// Feasts from today to `days` ahead (in the team's time zone), grouped into
// packs, leaving out those a post already used (ref feast:<key>:<date>).
function due({ now = Date.now(), days = 14, tz = 'Europe/London', used = new Set() } = {}) {
  let today;
  try { today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(now)); } catch (e) { today = ymd(now); }
  const end = ymd(Date.parse(today) + days * DAY);
  const y = Number(today.slice(0, 4));
  const all = [...feastsIn(y - 1), ...feastsIn(y), ...feastsIn(y + 1)]
    .filter((f) => f.date >= today && f.date <= end)
    .sort((a, b) => a.date.localeCompare(b.date) || a.at.localeCompare(b.at));
  const packs = {};
  for (const f of all) {
    const ref = `feast:${f.key}:${f.date}`;
    if (used.has(ref)) continue;
    const id = packOf(f);
    const p = packs[id] = packs[id] || { id, title: `${SEASONS[f.season]} pack`, feasts: [] };
    p.feasts.push({
      ref, key: f.key, name: f.name, date: f.date, post_at: localIso(f.date, f.at, tz), scripture: f.scripture, kept_by: f.kept_by, tradition: f.tradition,
      ...(f.orthodox_date ? { orthodox_date: f.orthodox_date } : {}), ...(f.western_date ? { western_date: f.western_date } : {}),
    });
  }
  return Object.values(packs);
}

const RULE = 'Feast-day packs (feasts_due, Chris 22 Dec 2026): for each pack, draft one post per feast in it, all in the same run, each with doc.pack { id, title } from the pack, doc.source { kind: "feast", ref } and posting.suggestedAt = its post_at, so the desk shows them together with their times (each is still approved on its own). Our audience is Christians of every tradition: Catholic, Orthodox, Anglican, Protestant and evangelical. Write from what they all share: the Bible (quote the scripture given word for word from the NIV, the New International Version, for every English-language team (Chris, 22 Dec 2026: never the King James wording); other languages use the translation most churches there share; give the reference with NIV after it: "(Acts 7:60, NIV)" in the text, "Acts 7:60 NIV" as the card\'s sub), the Creeds and the story of the feast. Do not ask anyone to pray to or through a saint or Mary, use Marian titles or teachings beyond what scripture says, speak of the Pope, the Mass or one church\'s sacraments, or write "the Church teaches" for one tradition; call Stephen "the first Christian martyr" (Acts 6-7). Say "Christians" or "Christians around the world", never one denomination. Where the Orthodox keep a feast on another day (orthodox_date, or the separate Orthodox items), say so warmly in the Western post ("many Orthodox Christians celebrate on 7 January"; Orthodox churches on the revised calendar keep fixed feasts on the Western date, but all keep Orthodox Easter) and draft the Orthodox item too, for the UK, Global and English-speaking teams. A petition ask only where it fits the feast itself (the Holy Innocents and children before birth; the Annunciation and life from conception; Christmas and the family), never on Good Friday or Easter Sunday; the rest are greetings and reflections. Feast posts are posts of the faith: warm, reverent, never a fundraising push, no politics on Christmas Day or Easter Sunday. Photos: religious art that shows THIS feast\'s story, best a stained-glass window of it, else a museum painting of the scene (engine_photos q naming it: "stained glass Stoning of Saint Stephen", "Massacre of the Innocents"); never a generic window, candle or seasonal photograph, and look at it to check it shows the story; layout from designs_due kinds feast, scripture or prayer.';

module.exports = { due, covered, feastsIn, westernEaster, orthodoxEaster, localIso, RULE };
