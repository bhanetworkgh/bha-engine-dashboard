/*
 * The five-step P1 and waterfall pattern (23 Dec 2026, SOP e8688a56): need-by, one huddle offer, then Jason.
 * The rules run anywhere; the passes need a local _test database. Slack is stood in, nothing is sent.
 * Run with:  npm run test:p1-nudge-flow
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
D('paySync.js');
const m = D('p1NudgeFlow.js');
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };
const [KAVIN, JEGAN, JASON, DESTINY] = ['U0BNQGG020Y', 'U0AF011R821', 'U0A9V97949F', 'U0AEW3TBYH1'];
const T = (s) => new Date(s);

assert.equal(m.nextNeedBy(T('2026-12-23T17:50:00Z')).toISOString(), '2026-12-24T12:00:00.000Z');
assert.equal(m.nextNeedBy(T('2026-12-25T10:00:00Z')).toISOString(), '2026-12-28T12:00:00.000Z');
assert.equal(m.needByOf('2026-12-24T00:00:00Z').toISOString(), '2026-12-24T23:59:00.000Z');
assert.equal(m.plusAnswerTime(T('2026-12-25T12:10:00Z')).toISOString(), '2026-12-28T12:10:00.000Z');
ok('a need-by is 12:00 UTC on the next weekday, a bare date is the end of that day, and a weekend is never counted');

assert.equal(m.idle('on', T('2026-12-25T11:00:00Z')), 'a day off');
assert.equal(m.idle('on', T('2026-12-24T11:00:00Z')), null);
assert.equal(m.idle('on', T('2026-12-28T11:00:00Z')), null);
assert.equal(m.nextNeedBy(T('2026-12-24T10:50:00Z')).toISOString(), '2026-12-28T12:00:00.000Z');
assert.equal(m.plusAnswerTime(T('2026-12-24T12:41:45Z')).toISOString(), '2026-12-28T12:41:45.000Z');
ok('Christmas Day counts like a weekend: nothing is sent, and an offer made on 24 Dec reaches Jason on Monday 28 Dec at the earliest');

assert.ok(m.scopeWhy({ lane_tag: 'VFARM_HARDWARE' }));
assert.ok(m.scopeWhy({ lane_tag: 'CST', What: '[P1_PAY] pay' }));
assert.ok(m.scopeWhy({ lane_tag: 'BAYS', p1: true }));
assert.ok(m.scopeWhy({ lane_tag: 'GENIE', waterfall: true }));
assert.equal(m.scopeWhy({ lane_tag: 'MEDIA', What: 'a post' }), null);
ok('scope is P1, P1_PAY, VFARM_HARDWARE or marked waterfall, and nothing else');

const base = { recipient_slack_id: KAVIN, due_date: '2027-01-07T12:00:00Z', snoozed_until: null, escalated_at: null, huddle_at: null, answered_at: null };
const S = (o, moved, now) => m.stepOf({ ...base, ...o }, moved ? T(moved) : null, T(now));
assert.equal(S({}, null, '2027-01-07T11:59:00Z'), null);
assert.equal(S({}, null, '2027-01-07T12:00:00Z'), 'huddle');
assert.equal(S({}, '2027-01-07T09:00:00Z', '2027-01-07T12:30:00Z'), null);
assert.equal(S({}, '2027-01-07T09:00:00Z', '2027-01-08T09:00:00Z'), 'huddle');
const off = { huddle_at: '2027-01-07T12:10:00Z' };
assert.equal(S(off, null, '2027-01-08T12:00:00Z'), null);
assert.equal(S(off, null, '2027-01-08T12:10:00Z'), 'escalate');
assert.equal(S(off, '2027-01-07T09:00:00Z', '2027-01-08T12:10:00Z'), 'escalate');
assert.equal(S(off, '2027-01-07T13:00:00Z', '2027-01-08T12:10:00Z'), 'answered');
for (const o of [{ escalated_at: '2027-01-08T12:10:00Z' }, { snoozed_until: '2027-01-19T00:00:00Z' }, { recipient_slack_id: 'U0ADAEB9JTH' }, { recipient_slack_id: 'U0BKT6MAW2Y' }]) assert.equal(S({ ...off, ...o }, null, '2027-01-11T12:10:00Z'), null);
assert.equal(S({ ...off, recipient_slack_id: JASON }, null, '2027-01-11T12:10:00Z'), null);
ok('need-by, then one offer, then Jason a day later; any movement by the owner stops it, and bots, leavers and snoozes are left alone');

for (const t of ['yes', '<@U0ADAEB9JTH> sure, 3pm works', 'can we huddle at 10:30 UTC']) assert.ok(m.wantsHuddle(t), t);
for (const t of ['PR 45 is merged now', 'no huddle needed, blocked on the board']) assert.equal(m.wantsHuddle(t), false, t);
const pad = 'The rack state stands as read and both loops stay open with their watches and dates. '.repeat(3);
for (const t of [`<@U0ADAEB9JTH> ${pad} QA64 is due Fri 1 Jan 12:00 PM IST and the call is Destiny's.`, `Follow-up to my 4:51 PM post. ${pad} Tank sensor back at 4:43 PM IST.`]) assert.equal(m.wantsHuddle(t), false, t);
assert.ok(m.wantsHuddle(`${pad} Yes, let us huddle on this.`));
assert.equal(m.idle('off', T('2027-01-07T12:00:00Z')), 'P1_NUDGE_FLOW=off');
assert.equal(m.idle('on', T('2027-01-09T12:00:00Z')), 'weekend');
assert.ok(m.idle('on', T('2027-01-07T03:00:00Z')));
assert.equal(m.idle('on', T('2027-01-07T12:00:00Z')), null);
ok('it posts on weekdays from 06:00 to 17:00 UTC only, and P1_NUDGE_FLOW=off stops it');

const ask = (id, loops, due, sent, o = {}) => ({ nudge_id: id, recipient_slack_id: JEGAN, loop_ids: loops, due_date: due, sent_at: sent, sent_by: DESTINY, ...o });
const old = ask('OLD', ['L1', 'L2'], '2026-12-28T12:00:00Z', '2026-12-26T10:00:00Z');
const newer = ask('NEW', ['L1'], '2026-12-30T06:30:00Z', '2026-12-29T08:00:00Z');
assert.equal(m.replacedBy(old, 'L1', [old, newer]), 'NEW');
assert.equal(m.replacedBy(old, 'L2', [old, newer]), null);
assert.equal(m.replacedBy(newer, 'L1', [old, newer]), null);
for (const o of [{ sent_by: 'p1-nudge-flow' }, { recipient_slack_id: KAVIN }]) assert.equal(m.replacedBy(old, 'L1', [old, { ...newer, ...o }]), null);
const fact = (id, owner) => ({ loop_id: id, status: 'Open', what: 'w', why: null, missing: [], owner });
const chase = m.huddleText(JEGAN, [{ checklist: 'second', due_date: '2026-12-30T06:30:00Z', loops: [fact('LOOP-1-PKU3', KAVIN)] }, { checklist: 'first', due_date: '2026-12-29T15:00:00Z', loops: [fact('LOOP-1-KMG9', JEGAN)] }], T('2026-12-31T07:00:00Z'));
assert.ok(chase.indexOf('Tue 29 Dec, 15:00 UTC') < chase.indexOf('KMG9') && chase.indexOf('KMG9') < chase.indexOf('Wed 30 Dec, 06:30 UTC') && chase.indexOf('Wed 30 Dec, 06:30 UTC') < chase.indexOf('PKU3'));
assert.ok(/PKU3>? \(Kavin's loop\)/.test(chase) && !/KMG9>? \(/.test(chase));
assert.ok(chase.includes('I see nothing new.'));
const answered = m.huddleText(JEGAN, [{ checklist: 'XE9Z points', due_date: '2026-12-30T06:30:00Z', loops: [fact('LOOP-1-XE9Z', JEGAN)], heard: T('2026-12-29T13:16:00Z') }], T('2027-01-01T07:42:00Z'));
assert.ok(!answered.includes('nothing new') && answered.includes('nothing on record closes it.') && answered.includes('on Tue 29 Dec, 13:16 UTC'));
ok('a person\'s newer ask with a later date replaces the older one loop by loop; each ask stands under its own need-by; another\'s loop is named as theirs');

if (!hasDb) { console.log(`p1-nudge-flow: ${n} checks passed; database half skipped`); process.exit(0); }

(async () => {
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  await query('DELETE FROM engine_nudges');
  await query('DELETE FROM engine_loops');
  await query('DELETE FROM engine_record_history');
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'p1_%' OR event_type = 'loop_closure_pass'`);
  const L = (t) => `LOOP-1796000000000-${t}`;
  const loop = (t, builder, f) => D('engineWrite.js').postRecord('loops', { builder_id: builder, fields: { loop_id: L(t), Status: 'In Progress', What: `Work on ${t}`, lane_tag: 'VFARM_HARDWARE', 'Assignee Slack User ID': builder === 'kavin' ? KAVIN : JEGAN, ...f } }, { endpoint: 'test', method: 'POST', key_label: 'test', t0: Date.now() });
  await loop('G3VH', 'kavin'); await loop('6I43', 'kavin'); await loop('AAA1', 'jegan'); await loop('MED1', 'jegan', { lane_tag: 'MEDIA' });
  const LINK = 'https://bayshorizonnetwork.slack.com/archives/C0BN30RU3UK/p1796930429232239';
  const nud = (id, to, ids, due, sent = '2026-12-23T17:49:58Z') => query(`INSERT INTO engine_nudges (nudge_id, recipient_slack_id, loop_ids, checklist, due_date, thread_link, sent_at, status, escalation_target, escalation_after_hours, dedupe_key) VALUES ($1,$2,$3,'CI green on PR 45 and 85',$4,$5,$6,'sent',$7,168,$1)`, [id, to, ids, due, LINK, sent, JASON]);
  await nud('NUD-K', KAVIN, [L('G3VH'), L('6I43')], '2027-01-07T12:00:00Z');
  await nud('NUD-K2', KAVIN, [L('6I43')], '2027-01-07T12:00:00Z');
  await nud('NUD-J', JEGAN, [L('AAA1')], '2027-01-07T12:00:00Z');
  await nud('NUD-MEDIA', JEGAN, [L('MED1')], '2027-01-07T12:00:00Z');
  await nud('NUD-OLD', JEGAN, [L('AAA1')], '2026-12-20T12:00:00Z', '2026-12-19T12:00:00Z');
  let now = T('2027-01-07T11:00:00Z');
  const posts = []; let said = []; let readable = true; let slackOk = true;
  const out = {
    now: () => now,
    post: async (channel, text, ts) => { if (!slackOk) return { ok: false, error: 'not_in_channel' }; posts.push({ channel, text, ts }); return { ok: true, ts: `${1798100000 + posts.length}.000100` }; },
    said: async (channel, _r, user, after) => (readable ? said.filter((x) => x.user === user && Number(x.ts) * 1000 > after.getTime()) : null),
  };
  const run = (dry = false) => m.pass({ dry_run: dry }, out);
  const row = async (id) => (await query('SELECT * FROM engine_nudges WHERE nudge_id = $1', [id])).rows[0];
  const at = (s) => String(Date.parse(s) / 1000);

  let r = await run();
  assert.equal(posts.length, 0);
  assert.equal(r.followed, 3, 'a media nudge and one from before the pattern keep the old cadence');
  assert.equal((await row('NUD-MEDIA')).flow, null);
  const sweep = D('nudgeSweep.js');
  assert.deepEqual((await sweep.defaultDeps.load()).map((x) => x.nudge_id).sort(), ['NUD-MEDIA', 'NUD-OLD']);
  ok('before the need-by nothing is posted, and a nudge this follows leaves the old reminder cadence');

  now = T('2027-01-07T12:20:00Z');
  said = [{ user: JEGAN, ts: at('2027-01-07T10:00:00Z'), text: 'AAA1 slips to the 28th' }];
  readable = false;
  r = await run(true);
  assert.equal(r.offered.length, 0); assert.equal(r.held.length, 3);
  readable = true;
  r = await run(true);
  assert.equal(r.offered.length, 1); assert.equal(posts.length, 0); assert.equal((await row('NUD-K')).huddle_at, null);
  slackOk = false; r = await run(); slackOk = true;
  assert.equal(r.failed.length, 1); assert.equal((await row('NUD-K')).huddle_at, null);
  await Promise.all([run(), run()]);
  assert.equal(posts.length, 1);
  assert.deepEqual([posts[0].channel, posts[0].ts], ['C0BN30RU3UK', '1796930429.232239']);
  for (const x of [KAVIN, 'G3VH', '6I43', '15 to 30 minute huddle', 'Nothing is booked', 'Why:', 'Fri 8 Jan, 12:20 UTC']) assert.ok(posts[0].text.includes(x), x);
  assert.ok((await row('NUD-K2')).huddle_at);
  ok('need-by passed: Kavin gets one huddle offer in the thread for both nudges, Jegan who answered gets none, an unreadable thread is held, and a refused post is tried again');

  now = T('2027-01-08T11:00:00Z'); await run(); assert.equal(posts.length, 2, 'Jegan, quiet for a day after his reply, is offered one');
  now = T('2027-01-08T12:30:00Z');
  await Promise.all([run(), run()]);
  assert.equal(posts.length, 3);
  assert.equal(posts[2].channel, JASON);
  for (const x of [KAVIN, 'G3VH', 'vFarm hardware', 'the offer']) assert.ok(posts[2].text.includes(x), x);
  now = T('2027-01-08T14:30:00Z'); await run(); assert.equal(posts.length, 3);
  ok('an ignored offer goes to Jason once, a day later, with the P1 reason');

  said.push({ user: JEGAN, ts: at('2027-01-08T15:00:00Z'), text: 'yes, 3pm IST works' });
  now = T('2027-01-11T12:30:00Z'); await run(); await run();
  assert.equal(posts.length, 4);
  assert.ok(posts[3].text.includes(DESTINY) && posts[3].text.includes('booked nothing'));
  assert.ok((await row('NUD-J')).answered_at);
  ok('a yes is passed to a person once, nothing is booked, and it never goes to Jason');

  const id = (await query('SELECT id FROM engine_loops WHERE natural_id = $1', [L('AAA1')])).rows[0].id;
  await query(`UPDATE engine_loops SET fields = fields || '{"Status":"Closed"}' WHERE id = $1`, [id]);
  await run();
  assert.equal((await row('NUD-J')).status, 'closed');
  ok('a nudge whose loops are all Closed closes itself');

  // Steps 1 and 2.
  await query('DELETE FROM engine_nudges'); await query('DELETE FROM engine_record_history'); posts.length = 0;
  await loop('LAT1', 'jegan', { p1: true, 'Due Date': '2026-12-20' });
  await loop('LAT2', 'jegan', { 'Due Date': '2026-12-20' });
  await loop('SIGN', 'kavin');
  await loop('LATG', 'jegan', { loop_id: 'LOOP-1794856525804-H9KF', p1: true, 'Due Date': '2026-12-20' });
  now = T('2027-01-12T10:05:00Z');
  await query(`INSERT INTO engine_events (event_type, at, subject_id, actor, detail) VALUES ('loop_closure_pass', $1, 'x', 'loop-closure', $2)`, [T('2027-01-12T09:02:00Z'), JSON.stringify({ state: 'finished', not_ready: [{ loop_id: L('G3VH'), missing: ['vfarm-edge PR 45: no run', 'no sign-off on the loop'] }, { loop_id: L('SIGN'), missing: ['no sign-off on the loop'] }] })]);
  r = await run();
  assert.deepEqual(r.opened.map((x) => x.to).sort(), [DESTINY, JEGAN, KAVIN].sort());
  const by = (u) => posts.find((p) => p.channel === u).text;
  assert.ok(by(JEGAN).includes('LAT1') && !by(JEGAN).includes('LAT2') && !by(JEGAN).includes('H9KF'));
  assert.ok(by(KAVIN).includes('PR 45') && !by(KAVIN).includes('sign-off') && by(KAVIN).includes('Wed 13 Jan, 12:00 UTC') && by(KAVIN).includes('Why:'));
  assert.ok(by(DESTINY).includes('SIGN'));
  now = T('2027-01-12T11:05:00Z'); await run(); now = T('2027-01-13T10:05:00Z'); await run();
  assert.equal(posts.filter((p) => p.channel === KAVIN).length, 1);
  assert.equal((await query('SELECT count(*)::int n FROM engine_nudges')).rows[0].n, 3);
  ok('each owner gets one DM with the missing items, a need-by and the why; a missing sign-off goes to Destiny; H9KF is never opened by the engine; nobody is asked twice');

  // A later date on the record, and a newer ask, both replace an old need-by.
  await query('DELETE FROM engine_nudges'); posts.length = 0; said = [];
  await loop('MOVE', 'jegan', { p1: true, 'Due Date': '2027-01-15' }); await loop('NEWR', 'jegan', { p1: true });
  await query('DELETE FROM engine_record_history');
  await nud('NUD-MOVE', JEGAN, [L('MOVE')], '2027-01-14T12:00:00Z', '2027-01-13T10:00:00Z');
  await nud('NUD-WAS', JEGAN, [L('NEWR')], '2027-01-14T12:00:00Z', '2027-01-13T10:00:00Z');
  await nud('NUD-NOW', JEGAN, [L('NEWR')], '2027-01-22T12:00:00Z', '2027-01-13T11:00:00Z');
  await query(`UPDATE engine_loops SET fields = fields || '{"Due Date":"2027-01-20"}' WHERE natural_id = $1`, [L('MOVE')]);
  await query(`UPDATE engine_record_history SET changed_at = '2027-01-13T12:00:00Z' WHERE natural_id = $1`, [L('MOVE')]);
  now = T('2027-01-15T10:05:00Z'); r = await run(true);
  assert.equal(r.offered.length, 0);
  assert.ok(r.held.some((h) => h.nudge_id === 'NUD-MOVE' && h.why.includes('moved to 2027-01-20')));
  assert.ok(r.held.some((h) => h.nudge_id === 'NUD-WAS' && h.why.includes('NUD-NOW')));
  now = T('2027-01-21T10:05:00Z'); r = await run(true);
  assert.deepEqual(r.offered.map((x) => x.nudge_ids), [['NUD-MOVE']]);
  assert.ok(r.offered[0].text.includes('Wed 20 Jan, 23:59 UTC') && !r.offered[0].text.includes('Thu 14 Jan'));
  ok('a loop whose date was moved, or that a newer ask carries, is not chased on the old need-by');

  assert.equal((await query(`SELECT count(*)::int n FROM engine_events WHERE event_type = 'p1_nudge_flow_pass'`)).rows[0].n > 0, true);
  assert.throws(() => m.passDetail({ ...r, held: undefined }, 'on'), /contract broken/);
  const nb = await m.defaultNeedBy([L('G3VH')], [KAVIN], T('2026-12-23T17:50:00Z'));
  assert.match(nb.line, /Need by: Thu 24 Dec, 12:00 UTC/);
  assert.equal(await m.defaultNeedBy([L('MED1')], [JEGAN]), null);
  assert.equal(await m.defaultNeedBy([L('G3VH')], [JASON]), null);
  ok('every pass that acts leaves its event, and a P1 nudge sent with no date gets a need-by');
  console.log(`p1-nudge-flow: all ${n} checks passed`);
  await getPool().end();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
