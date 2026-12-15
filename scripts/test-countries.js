// Every country gets suggested posts (Chris, 1 Dec 2026): lib/countries.js.
const assert = require('assert');
const CO = require('../lib/countries');
let n = 0;
const eq = (name, a, b) => { assert.deepStrictEqual(a, b, name); n++; };

// 1 Dec 2026 was a Tuesday; 30 Nov a Monday; 5 Dec a Saturday (noon UTC).
const tue = Date.parse('2026-12-01T12:00:00Z'), mon = Date.parse('2026-11-30T12:00:00Z'), sat = Date.parse('2026-12-05T12:00:00Z');
eq('volume: weekday, Monday catch-up, weekend light', [CO.volumeFor('Europe/Berlin', tue), CO.volumeFor('Europe/Berlin', mon), CO.volumeFor('Europe/Berlin', sat)], [CO.CFG.volume.weekday, CO.CFG.volume.mon, CO.CFG.volume.weekend]);
// Late Monday in New York is already Tuesday in Sydney.
eq('volume: by the team\'s own day', [CO.weekdayIn('America/New_York', Date.parse('2026-11-30T23:30:00Z')), CO.weekdayIn('Australia/Sydney', Date.parse('2026-11-30T23:30:00Z'))], [1, 2]);
eq('volume: a bad time zone falls back to UK', CO.weekdayIn('Not/AZone', tue), 2);

const teams = [{ id: 'uk', accounts: [{ key: 'uk-fb' }] }, { id: 'scotland', accounts: [{ key: 'sc-fb' }] }, { id: 'test', accounts: [{ key: 't' }] },
  { id: 'de', accounts: [{ key: 'de-fb' }] }, { id: 'it', accounts: [{ key: 'it-fb' }] }, { id: 'hr', accounts: [{ key: 'hr-fb' }] }, { id: 'zz', accounts: [{ key: 'zz-fb' }] }, { id: 'fr', accounts: [] }];
const d0 = CO.draftingTeams(teams, tue).map((t) => t.id);
eq('teams: every country, not UK, Scotland, test, unknown or account-less teams', [...d0].sort(), ['de', 'hr', 'it']);
const d1 = CO.draftingTeams(teams, tue + 864e5).map((t) => t.id);
eq('teams: the order rotates by one each day', d1, [...d0.slice(1), d0[0]]);

eq('news: none while not approved', CO.newsFor('de', { ...CO.CFG, news_approved: false }), null);
const on = { ...CO.CFG, news_approved: true };
const nd = CO.newsFor('de', on), nm = CO.newsFor('mx', on), nb = CO.newsFor('br', on);
eq('news: Google News in the team\'s edition and language', [/hl=de&gl=DE&ceid=DE%3Ade/.test(nd.search), /hl=es-419&gl=MX&ceid=MX%3Aes-419/.test(nm.search), /hl=pt-BR&gl=BR/.test(nb.search), /when:7d/.test(nd.search)], [true, true, true, true]);

eq('asks: petition and short links only, trailing punctuation dropped', CO.asksIn('Firma: https://citizengo.org/it/fm/123-x. Leggi https://example.com/a e https://cgo.ac/AbC!'), ['https://citizengo.org/it/fm/123-x', 'https://cgo.ac/AbC']);

const b = CO.briefFor({ id: 'it', name: 'Italia', flag: '🇮🇹', tz: 'Europe/Rome', accounts: [{ key: 'it-fb', platform: 'facebook', name: 'CitizenGO Italia', page_id: '1' }, { key: 'it-x', platform: 'x', name: '@CitizenGOit' }] },
  { now: tue, posts: [{ created_time: '2026-11-28T10:00:00Z', page_name: 'CitizenGO Italia', permalink_url: 'https://fb/1', views_unique: 900, message: 'Firma ora https://citizengo.org/it/fm/1' }, { created_time: '2026-11-27T10:00:00Z', views_unique: 300, message: 'Ancora https://citizengo.org/it/fm/1 e https://cgo.ac/x' }] });
eq('brief: language, count, destinations, top posts and their asks', [b.language, b.lang, b.drafts_today, b.destinations.map((x) => x.key), b.recent_top_posts.length, b.live_asks, b.news], ['Italian', 'it', CO.CFG.volume.weekday, ['it-fb', 'it-x'], 2, ['https://citizengo.org/it/fm/1', 'https://cgo.ac/x'], CO.CFG.news_approved ? CO.newsFor('it') : null]);
eq('config: every team on the desk except UK, Scotland and test has a language', ['africa', 'ar', 'at', 'au', 'be', 'br', 'ca', 'ch', 'de', 'es', 'fr', 'global', 'hr', 'hu', 'ie', 'it', 'mx', 'nl', 'pl', 'qc', 'sk', 'us', 'uses'].filter((id) => !CO.CFG.teams[id]), []);
eq('rule: tells the run to draft natively per team and report skips', [/natively in its language/.test(CO.RULE), /skipped/.test(CO.RULE), /news is null, do not read any other news/.test(CO.RULE)], [true, true, true]);
eq('parliament: Italy reads its own monitor then the EU; Africa has none', [b.parliament && b.parliament.monitor, CO.parlFor('africa'), /get_edition/.test(CO.parlFor('de').how)], [['it', 'eu'], null, true]);
eq('rule: one draft from the Parliamentary Monitor when given', /Parliamentary Monitor/.test(CO.RULE), true);
const nh = CO.newsFor('hr', on);
eq('news: Croatia uses Bing News in Croatian, Croatian outlets only', [/bing\.com\/news\/search/.test(nh.search), /setmkt=hr-HR/.test(nh.search), /\.hr/.test(nh.how), /never work around/.test(nh.open)], [true, true, true, true]);
eq('news: stories are opened on the outlet, never the Google link', [/never the Google link/.test(CO.newsFor('de', { ...CO.CFG, news_approved: true }).open), /news\.open/.test(CO.RULE)], [true, true]);
{
  const ids = Array.from({ length: 22 }, (_, i) => ({ team: 't' + i }));
  const g = CO.groupsOf(ids);
  eq('every country in a group, about 6 each, none twice', [g.length, g.flat().length, new Set(g.flat()).size, Math.max(...g.map((x) => x.length))], [4, 22, 22, 6]);
  eq('rule: every country every run, subagents when possible', [/EVERY team in countries, every run/.test(CO.RULE), /country_groups/.test(CO.RULE), /run out of time/.test(CO.RULE)], [true, true, false]);
}

{
  // Lighter, petition-led rhythm (Caroline Farrow, 15 Dec 2026): Ireland and Africa, three a week.
  const ie = { id: 'ie', name: 'Ireland', tz: 'Europe/Dublin', accounts: [{ key: 'ie-fb', platform: 'facebook' }] };
  const wed = Date.parse('2026-12-16T09:00:00Z'), thu = Date.parse('2026-12-17T09:00:00Z'), mon2 = Date.parse('2026-12-14T09:00:00Z'), sun = Date.parse('2026-12-20T09:00:00Z');
  eq('cadence: Ireland and Africa have it, France does not', [!!CO.cadenceFor('ie'), !!CO.cadenceFor('africa'), CO.cadenceFor('fr')], [true, true, null]);
  eq('cadence: Monday 1, Wednesday 1 more, rest days 0', [CO.todayFor(ie, { now: mon2 }).drafts_today, CO.todayFor(ie, { now: wed, made: 1 }).drafts_today, CO.todayFor(ie, { now: thu, made: 2 }).drafts_today, CO.todayFor(ie, { now: sun, made: 3 }).drafts_today], [1, 1, 0, 0]);
  eq('cadence: a missed Monday is caught up on Wednesday', CO.todayFor(ie, { now: wed, made: 0 }).drafts_today, 2);
  eq('cadence: never past three a week', CO.todayFor(ie, { now: Date.parse('2026-12-18T09:00:00Z'), made: 3 }).drafts_today, 0);
  const t = CO.todayFor(ie, { now: wed, made: 1 });
  eq('cadence: brief says petition-led and the week so far', [t.cadence.petition_led, t.cadence.per_week, t.cadence.made_this_week, t.drafts_aim], [true, 3, 1, [1, 1]]);
  eq('cadence: daily teams unchanged', CO.todayFor({ id: 'fr', tz: 'Europe/Paris' }, { now: wed }).drafts_today, CO.CFG.volume.weekday);
  eq('week starts on the team\'s Monday', CO.weekStart('Europe/Dublin', wed), '2026-12-14T00:00:00.000Z');
  const l = CO.lineFor({ id: 'it', name: 'Italia', flag: '🇮🇹', tz: 'Europe/Rome' }, { now: wed });
  eq('line: short, no posts, news or parliament', Object.keys(l).sort(), ['cadence', 'drafts_aim', 'drafts_today', 'flag', 'language', 'name', 'team']);
  eq('rule: prompt naming team uk does not stop countries; petition-led and suggested times', [/whatever the run's own prompt says about team uk/.test(CO.RULE), /petition_led/.test(CO.RULE), /suggestedAt/.test(CO.RULE), /countries_resting/.test(CO.RULE)], [true, true, true, true]);
}
console.log(`countries: ${n} passed`);
