/*
 * The same ask to the same person minutes later, in other words, is one nudge (24 Dec 2026, Destiny).
 * Replays the XE9Z nudges of 23 and 24 Dec (audits 20767 to 20785) through the real send_nudge handler.
 * The wording rule runs anywhere; the replay needs a local _test database. Slack is stood in, nothing is sent.
 * Run with:  npm run test:nudge-repeat
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
process.env.DASHBOARD_INBOUND_KEY = 'test';
process.env.GENIE_URL = 'http://genie.test';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const nudges = D('nudges.js');
let c = 0;
const ok = (s) => { c += 1; console.log('  ok  ' + s); };

const K = ["rack1_ph calibration time, hand pH reading with time, which rack's tank the probe is in", "calibration time; hand pH reading with time; which rack's tank the probe is in", "time rack1_ph calibrated; hand pH reading from rack 1 tank with time; which rack's tank the probe is in"];
const J = ['RACK1_WTEMP moved to CAB-02 yes/no and, if yes, when rack 1 gets a probe back', 'RACK1_WTEMP moved to CAB-02 yes/no; if yes, when rack 1 gets a probe back', 'was RACK1_WTEMP moved to CAB-02; if so, when does rack 1 get a probe back'];
for (const set of [K, J]) for (const [a, b] of [[0, 1], [1, 2], [0, 2]]) assert.ok(nudges.sameAsk(set[a], set[b]), `${set[a]} / ${set[b]}`);
assert.ok(nudges.sameAsk('send rotated DASHBOARD_INBOUND_KEY to Kavin by private DM', 'Send rotated DASHBOARD_INBOUND_KEY to Kavin by private DM; confirm done or give date'));
ok('the real rewordings are the same ask');

// Real pairs sent to one person on one loop within minutes that asked for different things.
for (const [a, b] of [
  ['80 mm Z measured and logged on both loops', 'exhaust path decision (vent or recirculate) logged on both loops'],
  ['Measure and log the Z gap under the channel plane on the Shibu rack (distance, method, photo or diagram) on LOOP-1787830856033-3U6S', 'Waste lane: measure the channel-plane Z gap on the Shibu rack and log it on 3U6S; decide and log the waste-loop exhaust path on 3U6S and G2Y4'],
  ['Loop LOOP-1796407075222-6K79 (NFT grow rack) outcome: the loop stays In Progress and is not closed', 'Correction to my last note on LOOP-1796407075222-6K79 (NFT grow rack)'],
  ['L2KX proof call from named 0SNO caller and trace log', "L2KX proof call from Jason's linked test number"],
  // The same words about another numbered thing.
  ['Hand pH reading from rack 1 tank with its time', 'Hand pH reading from rack 2 tank with its time'],
  ['CI green on PR 45', 'CI green on PR 85'],
]) assert.equal(nudges.sameAsk(a, b), false, `${a} / ${b}`);
ok('a different ask, or the same words about another number, is not the same ask');

if (!hasDb) { console.log(`nudge-repeat: ${c} checks passed; database half skipped`); process.exit(0); }

(async () => {
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const { sendNudge } = D('mcp/slackTools.js');
  const [KAVIN, JEGAN, JASON, DESTINY] = ['U0BNQGG020Y', 'U0AF011R821', 'U0A9V97949F', 'U0AEW3TBYH1'];
  const LOOP = 'LOOP-1797971773688-XE9Z';
  await query('DELETE FROM engine_nudges');
  let ts = 0;
  const dms = [];
  global.fetch = async (u, o) => {
    assert.match(String(u), /^http:\/\/genie\.test\//, 'nothing but the stand-in is called');
    const b = JSON.parse(o.body); dms.push(b.channel); ts += 1;
    return { ok: true, status: 200, json: async () => ({ ok: true, ts: `1798070000.00000${ts}`, channel: `D${b.channel}` }) };
  };
  const send = async (to, checklist, by, due, extra = {}) => {
    const r = await sendNudge.handler({ recipients: [to], text: `Please post on the loop: ${checklist}`, loop_ids: [LOOP], checklist, requester_user_id: by, ...(due ? { due_date: due } : {}), ...extra }, { access: 'write', agent: 'genie' });
    return r.answer ?? r;
  };
  const rows = async (to) => (await query('SELECT * FROM engine_nudges WHERE recipient_slack_id = $1 ORDER BY created_at', [to])).rows;
  const FIRST = '2026-12-24T15:00:00Z', MOVED = '2026-12-24T09:30:00Z';

  for (const [to, set] of [[KAVIN, K], [JEGAN, J]]) {
    const a = await send(to, set[0], DESTINY, FIRST);
    assert.equal(a.sent_count, 1, JSON.stringify(a));
    const b = await send(to, set[1], JASON, MOVED);
    assert.equal(b.sent_count, 1, JSON.stringify(b));
    assert.deepEqual(b.nudges.map((x) => x.nudge_id), a.nudges.map((x) => x.nudge_id), 'the moved need-by goes onto the open nudge');
    const x = await send(to, set[2], JASON, MOVED, { resend: true });
    assert.equal(x.ok, false);
    assert.equal(x.reason, 'open_nudge_exists');
    assert.equal(x.sent_count, 0);
    assert.ok(x.summary.includes(a.nudges[0].nudge_id));
    const [row, ...more] = await rows(to);
    assert.equal(more.length, 0);
    assert.equal(row.due_date.toISOString(), '2026-12-24T09:30:00.000Z');
    assert.equal(row.checklist, set[1]);
    assert.equal(row.dedupe_key, nudges.dedupeKey(to, [LOOP], set[1]));
  }
  assert.equal(dms.length, 4);
  ok('the XE9Z replay: a DM each, one more for the moved need-by on the same nudge, and the third is refused even with resend');

  const none = await send(KAVIN, K[2], DESTINY, null);
  assert.equal(none.reason, 'open_nudge_exists', 'a need-by nobody gave is not a moved one');
  const day = await send(KAVIN, K[2], DESTINY, '2026-12-24');
  assert.equal(day.reason, 'open_nudge_exists', 'a bare date on the same day is not a moved one');
  const dry = await send(KAVIN, K[2], JASON, MOVED, { dry_run: true });
  assert.deepEqual(dry.would_send_to, []);
  const other = await send(KAVIN, 'New pH solution order number and delivery date', DESTINY, FIRST);
  assert.equal(other.sent_count, 1);
  assert.equal((await rows(KAVIN)).length, 2);
  ok('no date, or the same day, moves nothing; a different ask on the same loop still goes as its own nudge');

  await query(`UPDATE engine_nudges SET sent_at = now() - interval '31 minutes' WHERE recipient_slack_id = $1`, [JEGAN]);
  assert.equal((await send(JEGAN, J[2], JASON, MOVED)).sent_count, 1);
  assert.equal((await rows(JEGAN)).length, 2);
  await query(`UPDATE engine_nudges SET status = 'closed'`);
  assert.equal((await send(KAVIN, K[2], JASON, MOVED)).sent_count, 1);
  ok('after 30 minutes, or once the first is closed, the reworded ask goes');

  console.log(`nudge-repeat: all ${c} checks passed`);
  await getPool().end();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
