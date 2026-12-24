/*
 * The dashboard's timers do not all tick in one second (24 Dec 2026, Destiny).
 * On 24 Dec every hourly pass of the P1 nudge flow failed, 06:50 to 09:50 UTC, waiting for a database connection.
 * No database and no network. Run with:  npm run test:timer-spread
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
process.env.NODE_ENV = 'test';
const timers = require(path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src/timers.js'));
let c = 0;
const ok = (s) => { c += 1; console.log('  ok  ' + s); };
const MIN = 60_000;

// About what runs in production: 1, 2, 5, 10, 15, 30 and 60 minute timers, 55 in all.
const mix = [[1, 6], [2, 5], [3, 1], [5, 16], [10, 4], [15, 8], [30, 3], [60, 12]].flatMap(([m, n]) => Array(n).fill(m * MIN));
const busiest = (offset, order) => {
  const at = order.map((ms, i) => 60 * MIN + offset(i + 1, ms)).sort((a, b) => a - b); // every one of them is due on the hour
  return Math.max(...at.map((t) => at.filter((x) => x >= t && x < t + 5000).length));
};
assert.equal(busiest(() => 0, mix), 55);
for (let seed = 1; seed <= 200; seed += 1) {
  let r = seed; const order = [...mix];
  for (let i = order.length - 1; i > 0; i -= 1) { r = (r * 48271) % 2147483647; const j = r % (i + 1); [order[i], order[j]] = [order[j], order[i]]; }
  const worst = busiest(timers.offsetFor, order);
  assert.ok(worst <= 8, `order ${seed}: ${worst} timers start within 5 seconds`);
}
ok('on the hour, 55 timers that all started together never start more than 8 in any 5 seconds, whatever their order');

for (let i = 1; i < 300; i += 1) for (const m of [0.75, 1, 5, 60]) { const o = timers.offsetFor(i, m * MIN); assert.ok(o >= 0 && o < m * MIN && o < timers.SPREAD_MS); }
ok('a place is always inside the period, and at most 5 minutes late');

const src = path.join(__dirname, '../src');
const plain = fs.readdirSync(src).filter((f) => f.endsWith('.ts') && f !== 'timers.ts').flatMap((f) => fs.readFileSync(path.join(src, f), 'utf8').split('\n').filter((l) => /(^|[^.\w])setInterval\(/.test(l) && !/keep-alive/.test(l)).map((l) => `${f}: ${l.trim()}`));
assert.deepEqual(plain, [], 'start a background timer with timers.every, not setInterval');
ok('no background timer in server/src starts with a plain setInterval');

(async () => {
  let n = 0;
  const t = timers.every(() => { n += 1; }, 20);
  await new Promise((r) => setTimeout(r, 200));
  clearInterval(t);
  await new Promise((r) => setTimeout(r, 40));
  const seen = n;
  assert.ok(seen >= 3, `ticked ${seen} times`);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(n, seen);
  assert.equal(typeof t.unref, 'function');
  ok('it repeats, and clearInterval stops it');
  console.log(`\n${c} checks passed`);
})();
