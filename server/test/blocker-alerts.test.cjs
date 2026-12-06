/**
 * Blocker alerts (24 Nov 2026, Destiny): who a blocked loop is waiting on, read from its own "Blocked By".
 *
 * Pure parts only, no database. The texts are real "Blocked By" values held on 24 Nov 2026. What is pinned:
 *   - "Name: what" names the person before the colon, and a ";" clause each;
 *   - with no colon, the words before "(" name the person, and so does a bracket of names only;
 *   - a bracket of prose, a vendor, a part arriving or "none named" tags nobody;
 *   - the post tags the person, names each loop by its last four, and asks why and when;
 *   - the round is due Monday and Friday from 14:00 UTC only.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'pg') return require.resolve('./_pg-stub.cjs');
  return realResolve.call(this, request, ...rest);
};

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const b = require(path.join(DIST, 'server/src/blockerAlerts.js'));
let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));

const PEOPLE = [
  { id: 'U0A9V97949F', name: 'Jason Bays' },
  { id: 'U0AEW3TBYH1', name: 'Destiny Arupi' },
  { id: 'U0AF011R821', name: 'Jegan' },
  { id: 'U_KAVIN', name: 'Kavin' },
  { id: 'U_HARDIK', name: 'Hardik Bhatt' },
  { id: 'U0AC6RFNP3P', name: 'Ahad' },
];
const who = (t) => b.blockersNamed(t, PEOPLE).map((p) => p.name).sort();

assert.deepEqual(who('Jason: his yes on the AUTO_REUSE plan'), ['Jason Bays']);
assert.deepEqual(who('LOOP-1794416320069-UN0Y (Jegan): PR #109 merge; Destiny: answers to the five open envelope questions'), ['Destiny Arupi', 'Jegan']);
assert.deepEqual(who('Jegan and Kavin: lock the first version of the vFarm Asset Manifest'), ['Jegan', 'Kavin']);
ok('a colon names the person before it, one clause at a time');

assert.deepEqual(who('Jason Bays (authorized reviewer for KMG9 RAG acceptance)'), ['Jason Bays']);
assert.deepEqual(who('Jegan (confirm composite index applied, with exact SQL and table name)'), ['Jegan']);
assert.deepEqual(who('Sample video approval (Jason) and confirmation of provider eligibility'), ['Jason Bays']);
assert.deepEqual(who('Separate approval (Destiny or Jason) for the Context Harvester correction'), ['Destiny Arupi', 'Jason Bays']);
ok('with no colon, the head or a bracket of names says who');

assert.deepEqual(who("Tello support's answer on the 5862 line's history (Hardik's email, 19 Nov)"), []);
assert.deepEqual(who('DFRobot DFR0300 EC sensor arriving'), []);
assert.deepEqual(who('A reviewer for the ordering-bug fix (none named)'), []);
assert.deepEqual(who('TikTok lockout clearing (Destiny binds TikTok after)'), []);
assert.deepEqual(who('Fabricator: confirm the aluminum arm sections'), []);
ok('prose in a bracket, a vendor or a part tags nobody');

const text = 'LOOP-1794416320069-UN0Y (Jegan): PR #109 merge; Destiny: answers to the five open envelope questions';
assert.equal(b.whatIsNeeded(text, PEOPLE[1]), 'answers to the five open envelope questions');
assert.equal(b.whatIsNeeded(text, PEOPLE[2]), 'PR #109 merge');
ok('each person is shown only what is waiting on them');

const loop = { loop_id: 'LOOP-1788320149597-RSA1', title: 'Envelope contract', status: 'Open', blocked_by: text, unblock_date: '2026-11-20', late: true, days_late: 4, lane: 'VFARM', tag: null, why: null, owner: 'Jegan', link: 'https://dashboard.bhanetwork.org/open-loops/LOOP-1788320149597-RSA1' };
const post = b.postText(PEOPLE[1], [loop]);
assert.match(post, /^<@U0AEW3TBYH1> this loop is waiting on you/);
assert.match(post, /\|RSA1>/);
assert.match(post, /why it's held and when you can clear it/);
assert.match(post, /4 days late/);
assert.doesNotMatch(post, /PR #109/);
ok('the post tags the person, names the loop and asks why and when');

assert.equal(b.isDue(new Date('2026-11-23T14:00:00Z')), true); // Monday
assert.equal(b.isDue(new Date('2026-11-23T13:59:00Z')), false);
assert.equal(b.isDue(new Date('2026-11-27T18:00:00Z')), true); // Friday
assert.equal(b.isDue(new Date('2026-11-24T15:00:00Z')), false); // Tuesday
ok('due Monday and Friday from 14:00 UTC only');

// 27 Nov 2026: Jegan's Builder Profile name is "Jeganathan", but loops say "Jegan". The first round tagged him for
// none of the 39 loops waiting on him. His short name (BUILDER_LABELS, by his Slack id) now counts too.
const REAL = [{ id: 'U0AF011R821', name: 'Jeganathan' }, { id: 'U0A9V97949F', name: 'Jason Bays' }];
const realWho = (t) => b.blockersNamed(t, REAL).map((p) => p.name).sort();
assert.deepEqual(realWho('Jegan: the v0.1 vFarm mechanical spec'), ['Jeganathan']);
assert.deepEqual(realWho('LOOP-1794856525804-H9KF (Jegan): the Stage 1 run on the production rack'), ['Jeganathan']);
assert.deepEqual(realWho('Jegan and Jason Bays (ruling on the 3NBE scope conflict, commit 9b81f568)'), ['Jason Bays', 'Jeganathan']);
assert.deepEqual(realWho('Jeganathan: the canonical config'), ['Jeganathan']);
// 27 Nov 2026: a loop whose Blocked By names nobody the round can tag is raised, not dropped.
const miss = b.unmatched([
  { loop_id: 'LOOP-1-AAAA', blocked_by: 'Jegan: the spec' },
  { loop_id: 'LOOP-2-BBBB', blocked_by: 'Hardik: the CAD handover; Vendor quote (external)' },
  { loop_id: 'LOOP-3-CCCC', blocked_by: '' },
], REAL);
assert.deepEqual(miss.map((m) => m.loop_id), ['LOOP-2-BBBB']);
assert.deepEqual(miss[0].who, ['Hardik', 'Vendor quote']);
ok('a loop waiting on a name nobody matches is raised with that name');
ok('Jegan is tagged by his short name though his profile says Jeganathan');

// Replies (6 Dec 2026): Jason directed Genie in his 4 Dec thread and each message went onto all 20 loops in the post.
const POST = ['LOOP-1793892689276-WH6L', 'LOOP-1795739699110-1AQR', 'LOOP-1793031575930-X4EI', 'LOOP-1794326998164-O7CU'];
assert.deepEqual(b.loopsForReply('<@U0ADAEB9JTH> Golden path comes first: TU4O and Client 2 are the only paths', POST), []);
assert.deepEqual(b.loopsForReply('<@U0AEW3TBYH1> This is exactly the kind of movement we needed on the gates', POST), []);
assert.deepEqual(b.loopsForReply('<@U0AEW3TBYH1> cc <@U0A9V97949F> 1AQR: the two production reads, run today', POST), ['LOOP-1795739699110-1AQR']);
ok('a reply that opens with a mention and names no loop is a conversation and goes on no loop');
assert.deepEqual(b.loopsForReply('X4EI waits on my accept, I will read the map tonight. O7CU next week.', POST), ['LOOP-1793031575930-X4EI', 'LOOP-1794326998164-O7CU']);
assert.deepEqual(b.loopsForReply('LOOP-1795739699110-1AQR is fine as it is', POST), ['LOOP-1795739699110-1AQR']);
assert.deepEqual(b.loopsForReply('1AQRX is not a loop, nor is X4EIZ', POST), []);
ok('a reply goes on the loops it names, by full id or last four, and only whole matches count');
assert.deepEqual(b.loopsForReply('Held on the vendor, cleared Friday', POST), []);
assert.deepEqual(b.loopsForReply('Held on the vendor, cleared Friday', ['LOOP-1795739699110-1AQR']), ['LOOP-1795739699110-1AQR']);
ok("a reply naming no loop goes on the post's loop only when the post holds one");

console.log(`blocker alerts: ${passed} passed`);
