// replay_stripe_test_event: the header it signs must verify under the webhook's own check, as test mode,
// and fail under another secret or a changed body. Pure: no database, no network.
const assert = require('assert');
const { signForReplay } = require('../../server-dist/server/src/mcp/stripeReplayTools.js');
const { verify } = require('../../server-dist/server/src/stripeLedger.js');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('ok', n, name); };
const body = JSON.stringify({ id: 'evt_test_1', livemode: false, type: 'checkout.session.completed' });
const t = 1796800000;
const header = signForReplay(body, 'whsec_test', t);
ok('signed replay verifies as test mode', () => assert.deepStrictEqual(verify(Buffer.from(body), header, t, { test: 'whsec_test', live: 'whsec_live' }), { ok: true, mode: 'test' }));
ok('another secret does not verify', () => assert.strictEqual(verify(Buffer.from(body), header, t, { test: 'whsec_other', live: null }).ok, false));
ok('a changed body does not verify', () => assert.strictEqual(verify(Buffer.from(body + ' '), header, t, { test: 'whsec_test', live: null }).ok, false));
ok('outside five minutes is too old', () => assert.deepStrictEqual(verify(Buffer.from(body), header, t + 301, { test: 'whsec_test', live: null }), { ok: false, reason: 'too_old' }));
console.log(`${n} passed`);
