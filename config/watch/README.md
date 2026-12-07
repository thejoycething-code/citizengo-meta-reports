# Watch lists per country

Chris, 2 Dec 2026: "Add opponent and ally watches for all countries and include
more organisations including for the UK. We should watch up to 50 in each
category."

One file per country: `country` is the code stored with each account, `teams`
are the desk teams that see it (Listening, Today, opponent mix). The UK's first
lists stay in `config/peers-ig.json` and `config/opponents-ig.json`; `uk.json`
adds to them.

Every entry here has `match`: words the Instagram account's own display name
must contain. The collector stores an account only when the name matches, so a
wrong or lookalike handle is skipped, never collected. `candidates` are other
spellings tried in turn. Organisations only, in their public role; opponent
posts and ads are deleted after 120 days. Free, official sources only
(Instagram business_discovery, Meta Ad Library, Bluesky's public API).

Chris, 6 Dec 2026: "don't limit to 50, go up to 150, even 200 per list".
Keep each side of a country at 200 or fewer (scripts/test-watchlists.js checks).
