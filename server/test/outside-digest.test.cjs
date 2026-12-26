/**
 * The outside digest from BHA RSS (14 Nov 2026, D4): what a post must carry before it is stored.
 * Pure, no database or network. Run with: npm run test:outside-digest
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
try { require.resolve('pg'); } catch {
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (req, ...rest) { return req === 'pg' ? { Pool: class {}, types: { setTypeParser() {} } } : load.call(this, req, ...rest); };
}
const od = require(path.join(DIST, 'server/src/outsideDigest.js'));
const bharag = require(path.join(DIST, 'server/src/bharag.js'));

const good = {
  digest_date: '2026-11-14',
  title: 'Outside digest -- 2026-11-14: Robots pick fruit',
  body: '## What moved outside\n- A robot picks strawberries [x](https://ex.com/a)\n'.repeat(2),
  period_start: '2026-11-14T00:00:00Z',
  period_end: '2026-11-15T00:00:00Z',
  items_used: 12,
  sources_used: 5,
  items: [{ title: 'A', url: 'https://ex.com/a', kind: 'rss', source: 'Ex' }],
};

// 1. A complete digest parses.
const p = od.parse(good);
assert.equal(p.digest_date, '2026-11-14');
assert.equal(p.items_used, 12);
assert.equal(p.items.length, 1);
assert.equal(p.period_end, '2026-11-15T00:00:00.000Z');

// 2. Each missing or wrong field is refused by name, never stored half.
const bad = (patch, word) => assert.throws(() => od.parse({ ...good, ...patch }), (e) => e instanceof od.DigestError && e.status === 422 && e.message.includes(word));
bad({ digest_date: '14 Nov' }, 'digest_date');
bad({ title: '' }, 'title');
bad({ body: 'short' }, 'body');
bad({ period_end: '2026-11-13T00:00:00Z' }, 'period_start');

// 3. The digest goes to its own BHARAG workspace variable.
assert.equal(bharag.INGEST_KEY_VARS.outside, 'BHARAG_OUTSIDE_KEY');

// 4. The OEDT object: every cited item carries section, tags, themes and flags; the rest are kept behind them.
const oedt = require(path.join(DIST, 'server/src/oedt.js'));
const body = [
  '## What moved outside',
  '- [VFARM] [CAPITAL] A firm bought an irrigation maker. [Deal](https://igrownews.com/deal/)',
  '## Post ideas for the Media Twin',
  '- [AGENTS] Say how our agents are scoped. [Poet agents](https://techcrunch.com/poets-mistyped)',
  '## Context for Genie',
  '- [AGENTS] A to-do app now speaks MCP. [Things](https://techcrunch.com/things/?utm=1)',
].join('\n');
const items = [
  { title: 'Deal', url: 'https://igrownews.com/deal/', kind: 'rss', source: 'iGrow News', published_at: '2026-11-13T10:00:00Z' },
  { title: 'Poet agents', url: 'https://techcrunch.com/poets', kind: 'rss', source: 'TechCrunch' },
  { title: 'Things', url: 'https://techcrunch.com/things', kind: 'rss', source: 'TechCrunch' },
  { title: 'A workflow release', url: 'https://simonwillison.net/x', kind: 'rss', source: 'Simon Willison' },
];
const o = oedt.classify({ digest_date: '2026-11-14', body, items, sources_used: 3, items_used: 4 }, '2026-11-15T06:00:00Z');
assert.equal(o.schema, 'oedt-digest/v1');
assert.equal(o.flags_by, 'keywords');
assert.equal(o.items.length, 4, 'a mistyped link finds its item by title, so nothing is doubled');
const [deal, poets, things, simon] = o.items;
assert.deepEqual([deal.section, deal.is_vfarm_relevant, deal.has_build_logic, deal.published_at], ['what_moved', 1, 'n', '2026-11-13T10:00:00Z']);
assert.ok(deal.themes.includes('vfarm_cea') && deal.tags.includes('CAPITAL'));
assert.equal(poets.link, 'https://techcrunch.com/poets');
assert.deepEqual(poets.used_by, ['media_twin']);
assert.deepEqual([things.has_build_logic, things.used_by], ['y', ['genie_builder']]);
assert.deepEqual([simon.section, simon.used_by, simon.has_build_logic], [null, [], 'y']);
assert.ok(simon.themes.includes('builder_patterns'));
assert.equal(new Set(o.items.map((i) => i.item_id)).size, 4);
const v = oedt.view(o, { build_logic: true, top_n: 2 });
assert.deepEqual([v.matched, v.items.length, v.top_n], [3, 2, 2]);

console.log('outside digest: 4 checks passed');
