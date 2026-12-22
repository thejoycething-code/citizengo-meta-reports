// Country Pages' own best posting times.
const assert = require('assert');
const B = require('../lib/besttimes');
const post = (iso, v) => ({ created_time: iso, views_unique: v });
// Warsaw is UTC+1 in December. Weekday 19:00 local posts do best.
const posts = [
  post('2026-12-14T18:10:00Z', 900), post('2026-12-15T18:05:00Z', 1000), post('2026-12-16T18:20:00Z', 1100),
  post('2026-12-14T08:00:00Z', 300), post('2026-12-15T08:00:00Z', 200), post('2026-12-16T08:00:00Z', 250),
  post('2026-12-17T12:00:00Z', 5000), // one big post alone doesn't count (fewer than 3 in that hour)
  post('2026-12-19T11:00:00Z', 700), post('2026-12-20T11:00:00Z', 800), post('2026-12-13T11:00:00Z', 600),
];
const fb = B.facebook(posts, 'Europe/Warsaw');
assert.strictEqual(fb.weekday.time, '19:00');
assert.strictEqual(fb.weekend.time, '12:00');
assert.strictEqual(B.facebook([], 'Europe/Warsaw'), null);
// Instagram: hour 11 Pacific is 20:00 in Warsaw in December (PST = UTC-8).
const ig = B.instagram([{ kind: 'online', ig_username: 'citizengo_pl', data: { 10: 50, 11: 90, 12: 70 } }], 'Europe/Warsaw', { now: Date.parse('2026-12-22T12:00:00Z') });
assert.strictEqual(ig.time, '20:00');
assert.strictEqual(B.instagram([], 'Europe/Warsaw'), null);
console.log('best-times tests passed');
