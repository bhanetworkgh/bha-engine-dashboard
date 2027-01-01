/**
 * A card that never reached review is a MISS (MEDIA-CARD-COMPLETENESS-001). The judging rule only: no network, no
 * database. The write, the Slack card and the loop are proven on the live path. Run with:  npm run test:media-card-miss
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused@localhost:1/unused';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { judge, GRACE_MIN } = require(path.join(DIST, 'server/src/mediaCardMiss.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const created = '2027-01-02T15:30:00.000Z';
const at = (min) => new Date(Date.parse(created) + min * 60_000);
const post = (platforms) => ({ post_id: 'MTP-1-AAAA', status: 'pending', test: false, created_at: created, platforms });
const pending = { decision: 'pending' };

assert.equal(judge(post({ linkedin: pending }), at(GRACE_MIN - 1)).length, 0);
ok('a draft still inside the grace time is not a miss');

const [m] = judge(post({ linkedin: pending, x: { decision: 'pending', slack_ts: '1.2' }, facebook: { decision: 'approved' } }), at(GRACE_MIN));
assert.equal(m.platform, 'linkedin');
assert.equal(m.miss.id, 'MEDIA-CARD-MISS-MTP-1-AAAA-linkedin');
assert.equal(m.miss.state, 'awaiting_steward');
assert.equal(judge(post({ linkedin: pending, x: { decision: 'pending', slack_ts: '1.2' } }), at(GRACE_MIN)).length, 1);
ok('the one pending platform with no card is the miss, by name');

assert.equal(judge(post({ linkedin: { decision: 'pending', miss: m.miss } }), at(90)).length, 0);
const [late] = judge(post({ linkedin: { decision: 'pending', slack_ts: '1.2', miss: m.miss } }), at(90));
assert.equal(late.miss.delivered_at, at(90).toISOString());
assert.equal(late.miss.state, 'awaiting_steward');
ok('a miss is written once, and a card that arrives later is noted without closing it');

assert.equal(judge({ ...post({ linkedin: pending }), test: true }, at(90)).length, 0);
assert.equal(judge({ ...post({ linkedin: pending }), status: 'superseded' }, at(90)).length, 0);
assert.equal(judge({ ...post({ linkedin: pending }), created_at: '2026-12-30T10:00:00.000Z' }, at(90)).length, 0);
ok('test, superseded and older drafts are left alone');

const copied = { ...post({ linkedin: { decision: 'pending', miss: m.miss } }), post_id: 'MTP-2-BBBB' };
assert.equal(judge(copied, at(90))[0].miss.id, 'MEDIA-CARD-MISS-MTP-2-BBBB-linkedin');
ok('a rewrite that copied its parent miss is still judged on its own card');

console.log(`\n${n} checks passed`);
