/** A pending platform with no Slack card on record is never read as under review (1 Jan 2027, CUYI). Pure. */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { noCardNote } = require(path.join(DIST, 'server/src', 'mediaPosts.js'));

const post = { status: 'partly_decided', test: false, created_at: '2027-01-01T15:33:48.687Z' };
const pending = { decision: 'pending' };
assert.match(noCardNote(post, pending), /NO SLACK CARD ON RECORD/);
assert.equal(noCardNote(post, { decision: 'pending', slack_ts: '1798819827.024849' }), null);
assert.equal(noCardNote(post, { decision: 'approved' }), null);
assert.equal(noCardNote(post, { decision: 'pending', posted_url: 'https://x.com/a' }), null);
assert.equal(noCardNote({ ...post, test: true }, pending), null);
assert.equal(noCardNote({ ...post, status: 'superseded' }, pending), null);
assert.equal(noCardNote({ ...post, created_at: '2026-11-01T00:00:00Z' }, pending), null);
assert.equal(noCardNote(post, undefined), null);
console.log('media-card-gap: 8 checks passed');
