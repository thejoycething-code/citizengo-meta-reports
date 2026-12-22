// Feast-day packs: dates for every tradition, packs, times in the team's zone.
const assert = require('assert');
const F = require('../lib/feasts');
let n = 0; const t = (name, f) => { f(); n++; };
const d = (x) => new Date(x).toISOString().slice(0, 10);
t('western Easter', () => { assert.strictEqual(d(F.westernEaster(2027)), '2027-03-28'); assert.strictEqual(d(F.westernEaster(2028)), '2028-04-16'); assert.strictEqual(d(F.westernEaster(2026)), '2026-04-05'); });
t('orthodox Easter', () => { assert.strictEqual(d(F.orthodoxEaster(2027)), '2027-05-02'); assert.strictEqual(d(F.orthodoxEaster(2028)), '2028-04-16'); assert.strictEqual(d(F.orthodoxEaster(2026)), '2026-04-12'); });
t('christmas pack on 22 Dec, London times', () => {
  const p = F.due({ now: Date.parse('2026-12-22T06:00:00Z') });
  assert.deepStrictEqual(p.map((x) => x.id), ['christmas-2026']);
  assert.deepStrictEqual(p[0].feasts.map((f) => f.key), ['christmas', 'stephen', 'innocents']);
  assert.strictEqual(p[0].feasts[0].post_at, '2026-12-25T08:00:00.000Z');
  assert.strictEqual(p[0].feasts[0].ref, 'feast:christmas:2026-12-25');
});
t('Epiphany and Orthodox Christmas join the same pack', () => {
  const p = F.due({ now: Date.parse('2026-12-30T06:00:00Z') });
  assert.strictEqual(p[0].id, 'christmas-2026');
  assert.deepStrictEqual(p[0].feasts.map((f) => f.key + ' ' + f.date), ['epiphany 2027-01-06', 'christmas-orthodox 2027-01-07']);
});
t('used refs are left out', () => {
  const p = F.due({ now: Date.parse('2026-12-22T06:00:00Z'), used: new Set(['feast:christmas:2026-12-25']) });
  assert.deepStrictEqual(p[0].feasts.map((f) => f.key), ['stephen', 'innocents']);
});
t('time zone: New York 08:00 is 13:00Z; London summer time', () => {
  assert.strictEqual(F.localIso('2026-12-25', '08:00', 'America/New_York'), '2026-12-25T13:00:00.000Z');
  assert.strictEqual(F.localIso('2027-03-28', '07:00', 'Europe/London'), '2027-03-28T06:00:00.000Z');
});
t('Easter season: Western and Orthodox dates differ in 2027', () => {
  const p = F.due({ now: Date.parse('2027-03-20T06:00:00Z') });
  const e = p.find((x) => x.id === 'easter-2027').feasts.find((f) => f.key === 'easter');
  assert.strictEqual(e.orthodox_date, '2027-05-02');
  assert.ok(p.find((x) => x.id === 'annunciation-2027'));
});
t('shared Easter 2028 has no Orthodox duplicate', () => {
  const all = F.feastsIn(2028).filter((f) => f.key.startsWith('easter'));
  assert.deepStrictEqual(all.map((f) => f.key + ' ' + f.tradition), ['easter shared']);
});
t('rule names every tradition', () => { for (const w of ['Catholic', 'Orthodox', 'Anglican', 'Protestant', 'evangelical']) assert.ok(F.RULE.includes(w)); });
console.log(`${n}/${n} feast tests passed`);
{
  const posts = [
    { id: 'uk-cal-20261225-christmas-day', status: 'review', doc: { title: 'Christmas Day', posting: { suggestedAt: '2026-12-25T09:00:00Z' } } },
    { id: 'ie-20261221-st-stephens-day-shahzad', status: 'review', doc: { title: "St Stephen's Day", posting: { suggestedAt: '2026-12-26T12:00:00Z' } } },
    { id: 'uk-20261228-innocents-binned', status: 'rejected', doc: { title: 'Holy Innocents', posting: { suggestedAt: '2026-12-28T12:00:00Z' } } },
    { id: 'uk-20261219-netflix-body-christmas', status: 'review', doc: { title: 'Netflix Christmas', posting: { suggestedAt: '2026-12-23T14:00:00Z' } } },
  ];
  const c = F.covered(posts, { years: [2026, 2027] });
  assert.deepStrictEqual([...c].sort(), ['feast:christmas:2026-12-25', 'feast:stephen:2026-12-26']);
  const p = F.due({ now: Date.parse('2026-12-22T06:00:00Z'), used: c });
  assert.deepStrictEqual(p[0].feasts.map((f) => f.key), ['innocents']);
  console.log('covered: existing feast drafts are not written twice');
}
{
  // Plan calendar markers are built from the same list (mcp/engine-tools feastDates).
  const all = F.feastsIn(2027).map((f) => f.key);
  for (const k of ['christmas', 'christmas-orthodox', 'epiphany', 'epiphany-orthodox', 'easter', 'easter-orthodox', 'pentecost', 'annunciation']) assert.ok(all.includes(k), k);
  console.log('calendar list has Western and Orthodox feasts');
}
