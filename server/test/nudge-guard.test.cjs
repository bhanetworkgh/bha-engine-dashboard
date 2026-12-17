// npm run test:nudge-guard — pure parts of nudgeGuard and the long-message context (INC-BAYS.AGENT-326).
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const assert = require('node:assert');
const g = require(path.join(DIST, 'server/src/nudgeGuard'));
const ic = require(path.join(DIST, 'server/src/intentCheck'));
const ask = { channel_id: 'C0ASMPYQLG3', thread_ts: '1797507699.928449', message_ts: '1797518146.091189' };
assert.strictEqual(g.linkProblem(undefined, ask), null);
assert.strictEqual(g.linkProblem('https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1797507699928449', ask), null);
assert.strictEqual(g.linkProblem('https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1797518146091189?thread_ts=1797507699.928449', ask), null);
assert.ok(g.linkProblem('https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1795448143976959', ask));
assert.ok(g.linkProblem('https://slack.com/archives/C0AFR4BH9UH/p1797352737918949', ask));
assert.ok(g.linkProblem('https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1797507699928449', undefined));
assert.ok(g.similarity('Please send the close-out list update today', 'please send the close-out list update today <https://x.y/z>') >= g.DUPLICATE_SIMILARITY);
assert.ok(g.similarity('soil sensor back online', 'review the Stripe webhook drill') < g.DUPLICATE_SIMILARITY);
const long = { text: 'x'.repeat(900) + ' LASTITEM', bot_id: undefined };
assert.ok(ic.ctxLine(long).includes('LASTITEM'));
assert.ok(!ic.ctxLine({ ...long, bot_id: 'B1' }).includes('LASTITEM'));
console.log('nudge-guard: ok');
