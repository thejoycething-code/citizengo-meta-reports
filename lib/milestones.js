'use strict';
// Petition milestones (Chris, 22 Dec 2026): when one of a team's petitions
// passes 10,000, 25,000, 50,000 or a multiple of 100,000 signatures, the
// morning run drafts a thank-you that always carries a new reason to sign.
// The crossing itself is found by the bio refresh (lib/bio-refresh.js), which
// stamps petition_status.passed_mark / passed_at.

const DAY = 864e5;
const BIG = (m) => m === 10000 || m === 25000 || m === 50000 || (m >= 100000 && m % 100000 === 0);

// The team's own petitions: those its posts asked people to sign (doc.action).
function teamPetitions(posts) {
  const out = {};
  for (const p of posts || []) {
    const a = (p.doc && p.doc.action) || {};
    const id = String(a.petitionId || '').trim();
    if (!/^\d+$/.test(id)) continue;
    if (!out[id] || String(p.created_at || '') > out[id].seen) out[id] = { id, url: a.url || null, title: a.title || null, seen: String(p.created_at || '') };
  }
  return out;
}

// Milestones passed in the last `days` days, not yet drafted (ref milestone:<id>:<mark>).
function due(statusRows, mine, { now = Date.now(), days = 3, used = new Set() } = {}) {
  const out = [];
  for (const s of statusRows || []) {
    const id = String(s.petition_id), mark = Number(s.passed_mark) || 0, at = Date.parse(s.passed_at || '');
    if (!mine[id] || !BIG(mark) || !(at > now - days * DAY)) continue;
    if (s.asana_closed) continue; // a closed petition can't take more names
    const ref = `milestone:${id}:${mark}`;
    if (used.has(ref)) continue;
    out.push({ ref, petition_id: id, mark, passed_at: s.passed_at, signatures: Number(s.site_total || s.total) || null, goal: Number(s.site_goal) || null,
      title: s.page_title || mine[id].title || null, url: mine[id].url || s.share_url || null });
  }
  return out.sort((a, b) => String(b.passed_at).localeCompare(String(a.passed_at)));
}

const RULE = 'Petition milestones (milestones, Chris 22 Dec 2026): each item is one of this team\'s petitions that has just passed a round number. Draft one post for each: open the petition page first (H12: only a live petition can be the ask) and check the count there. It thanks the people who signed, by the number ("Thank you: 25,000 of you have signed"), AND always gives a NEW reason to sign that no earlier post used: a fresh fact, a development since launch, a deadline, what the next number would let us do, or who the petition goes to and when. Never only a thank-you. The ask stays: doc.action { petitionId, title, url } with the url as given, doc.source { kind: "milestone", ref } with the item\'s ref, and the next round number as the new goal when the page shows none. Card: a big-number layout (the count) with the petition\'s own picture or a fitting photo.';

module.exports = { due, teamPetitions, BIG, RULE };
