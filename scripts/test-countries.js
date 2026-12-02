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
console.log(`countries: ${n} passed`);
