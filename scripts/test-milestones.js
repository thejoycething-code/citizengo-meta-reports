// Petition milestones: which crossings become drafts.
const assert = require('assert');
const M = require('../lib/milestones');
const now = Date.parse('2026-12-22T06:00:00Z');
const posts = [
  { created_at: '2026-12-20', doc: { action: { petitionId: '20022', url: 'https://citizengo.org/en-gb/20022', title: 'Polygamy' } } },
  { created_at: '2026-12-19', doc: { action: { petitionId: '20146', url: 'https://citizengo.org/en/20146' } } },
  { created_at: '2026-12-19', doc: { action: { petitionId: '30000' } } },
  { created_at: '2026-12-19', doc: {} },
];
const mine = M.teamPetitions(posts);
assert.deepStrictEqual(Object.keys(mine).sort(), ['20022', '20146', '30000']);
const rows = [
  { petition_id: '20022', passed_mark: 25000, passed_at: '2026-12-21T09:00:00Z', site_total: 25210, site_goal: 50000, page_title: 'Polygamy is illegal' },
  { petition_id: '20146', passed_mark: 10000, passed_at: '2026-12-10T09:00:00Z', site_total: 14000 }, // too old
  { petition_id: '30000', passed_mark: 5000, passed_at: '2026-12-21T09:00:00Z' }, // not a big mark
  { petition_id: '99999', passed_mark: 100000, passed_at: '2026-12-21T09:00:00Z' }, // not this team's
];
const d = M.due(rows, mine, { now });
assert.strictEqual(d.length, 1);
assert.strictEqual(d[0].ref, 'milestone:20022:25000');
assert.strictEqual(d[0].url, 'https://citizengo.org/en-gb/20022');
assert.strictEqual(M.due(rows, mine, { now, used: new Set(['milestone:20022:25000']) }).length, 0);
assert.ok(M.BIG(200000) && M.BIG(50000) && !M.BIG(60000) && !M.BIG(5000));
assert.ok(/NEW reason to sign/.test(M.RULE));
console.log('milestone tests passed');
