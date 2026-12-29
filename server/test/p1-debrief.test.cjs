/**
 * The missed P1 debrief detector (30 Dec 2026, LRS9; spec EV-1798532796200-2YVX, its pass tests 1 to 5). The pure
 * rules always run; the database half needs a local _test database. Slack is stood in for: nothing leaves this machine.
 * Run with:  npm run test:p1-debrief
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const WITH_DB = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!WITH_DB) {
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'pg' ? require('./_pg-stub.cjs') : load.call(this, request, ...rest);
  };
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const p = D('p1Debrief.js');
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const IIPH = 'LOOP-1797278233274-IIPH';
const MX6S = 'LOOP-1797968491655-MX6S';
const DAY = '2026-12-30';
const PERSON = 'U0AEW3TBYH1';
const people = new Set([PERSON]);
const full = (loops = 'IIPH') => `*Debrief*\n*Discussed:* the clips\n• Agreed: film them Saturday\nOwners / Next steps: Jegan films\nDates/Deadlines: 6 Jan\nLoop ids: ${loops}`;
const msg = (over = {}) => ({ channel: 'C0ASMPYQLG3', ts: String(Date.parse(`${DAY}T15:00:00Z`) / 1000), user: PERSON, text: full(), ...over });

// What counts as moved.
const moved = p.netMoves([
  { loop: IIPH, field: 'Due Date', from: '2026-12-30', to: '2027-01-06' },
  { loop: MX6S, field: 'Assignee', from: 'U0AF011R821', to: PERSON },
  { loop: MX6S, field: 'Assignee', from: PERSON, to: 'U0AF011R821' },
  { loop: 'LOOP-1-ZZZZ', field: 'Due Date', from: 'a', to: 'b' },
]);
assert.deepEqual(moved, [{ loop: IIPH, moves: ['Due Date 2026-12-30 to 2027-01-06'] }]);
assert.deepEqual(p.netMoves([{ loop: MX6S, field: 'working_builder', from: undefined, to: 'U0AF011R821' }])[0].moves, ['working_builder none to Jegan']);
assert.equal(p.targetWords({ kind: 'window', from: '2027-01-01', to: '2027-01-08' }), '2027-01-01 to 2027-01-08');
ok('a watched owner or date that ends the day different is a move; changed and changed back, or an unwatched loop, is not');

// What counts as a debrief.
assert.ok(p.debriefFor(IIPH, DAY, [msg()], people));
assert.ok(p.debriefFor(IIPH, DAY, [msg({ text: full(IIPH) })], people));
assert.equal(p.debriefFor(IIPH, DAY, [msg({ text: full().replace(/Agreed.*\n/, '') })], people), null);
assert.deepEqual(p.missingLabels(full().replace('Owners / Next steps', 'Next steps')), ['Owners / Next steps']);
assert.deepEqual(p.missingLabels('we discussed it and agreed'), ['Discussed', 'Agreed', 'Owners / Next steps', 'Dates / Deadlines', 'Loop ids']);
assert.equal(p.debriefFor(IIPH, DAY, [msg({ channel: 'D0AF0DG8ZPY' })], people), null);
assert.equal(p.debriefFor(IIPH, DAY, [msg({ user: 'U0BOTBOT' })], people), null);
assert.equal(p.debriefFor(IIPH, DAY, [msg({ subtype: 'bot_message' })], people), null);
assert.equal(p.debriefFor(IIPH, DAY, [msg({ ts: String(Date.parse(`${DAY}T00:00:00Z`) / 1000 - 1) })], people), null);
assert.equal(p.debriefFor(IIPH, DAY, [msg({ ts: String(Date.parse(`${DAY}T00:00:00Z`) / 1000 + 86400) })], people), null);
assert.equal(p.debriefFor(MX6S, DAY, [msg()], people), null);
assert.equal(p.namesLoop('LOOP-9-XIIPHX', IIPH), false);
ok('a debrief is a person’s message that day, in a shared channel, with all five labels and the loop: no DM, bot, other day or missing label');

// The report lines.
assert.deepEqual(p.summaryLines(DAY, []), [`P1 debrief check: could not check ${DAY}, the check has not run`]);
assert.deepEqual(p.summaryLines(DAY, [{ event_type: 'p1_debrief_unchecked', detail: { reason: 'x' } }]), [`P1 debrief check: could not check ${DAY}, x`]);
const done = { event_type: 'p1_debrief_checked', detail: { missing: moved } };
assert.deepEqual(p.summaryLines(DAY, [{ event_type: 'p1_debrief_unchecked', detail: {} }, done]), [`P1 debrief missing: 1 (${DAY} UTC)`, 'IIPH: Due Date 2026-12-30 to 2027-01-06']);
assert.deepEqual(p.summaryLines(DAY, [{ event_type: 'p1_debrief_checked', detail: { missing: [] } }]), [`P1 debrief missing: none (${DAY} UTC)`]);
ok('the report says the count and the loops, or none, or why it could not check');

if (!WITH_DB) {
  console.log(`SKIPPED the database half: DATABASE_URL is not a local _test database. ${n} pure checks passed.`);
  process.exit(0);
}

(async () => {
  delete process.env.DASHBOARD_INBOUND_KEY;
  delete process.env.SLACK_NORTH_STAR_BOT_TOKEN;
  process.env.SLACK_BAYS_BOT_TOKEN = 'test';
  process.env.QUOTA_ALERT_CHANNEL = 'C0ALERTS';
  const posts = [];
  global.fetch = async (u, o) => {
    if (!String(u).includes('slack.com')) throw new Error('no network in this test: ' + u);
    posts.push(JSON.parse(o.body));
    return new Response(JSON.stringify({ ok: true, ts: '1.1' }), { status: 200 });
  };
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const loops = [IIPH, MX6S];
  await query(`DELETE FROM engine_loops WHERE natural_id = ANY($1)`, [loops]);
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'p1_debrief%'`);
  // History is stamped now(), so the day judged is the real day, judged as if it were over.
  const day = new Date().toISOString().slice(0, 10);
  if (day < p.RULE.since) p.RULE.since = day;
  const later = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000 + 3_600_000);
  const engineWrite = D('engineWrite.js');
  const ctx = () => ({ endpoint: 'test', method: 'POST', key_label: 'test', t0: Date.now() });
  for (const id of loops) {
    await engineWrite.postRecord('loops', { record_id: null, builder_id: 'destiny', fields: { loop_id: id, What: 'test loop', Status: 'Open', lane_tag: 'MEDIA', 'Due Date': '2026-12-30' } }, ctx());
    const row = (await query(`SELECT id::text AS id FROM engine_loops WHERE natural_id = $1`, [id])).rows[0];
    await engineWrite.patchRecord('loops', row.id, { 'Due Date': '2027-01-06' }, ctx(), id);
  }
  const log = async (id) => (await query(`SELECT fields->'decision_log' AS l FROM engine_loops WHERE natural_id = $1`, [id])).rows[0].l ?? [];
  const inDay = String(Date.parse(`${day}T00:00:01Z`) / 1000);
  const reads = (messages) => async () => ({ ok: true, messages, channels: 3 });

  let r = await p.check(day, { dry_run: false, now: later, reader: async () => ({ ok: false, reason: '#general could not be read' }) });
  assert.equal(r.ok, false);
  await p.check(day, { dry_run: false, now: later, reader: async () => ({ ok: false, reason: '#general could not be read' }) });
  for (const id of loops) assert.equal((await log(id)).length, 0);
  assert.equal(posts.length, 1);
  assert.match(posts[0].text, /could not check/);
  ok('a failed channel read writes no miss, says it could not check, and alerts once');

  r = await p.check(day, { dry_run: true, now: later, reader: reads([msg({ ts: inDay })]) });
  assert.deepEqual(r.missing.map((m) => m.loop), [MX6S]);
  assert.deepEqual(r.found.map((f) => f.loop), [IIPH]);
  for (const id of loops) assert.equal((await log(id)).length, 0);
  ok('a dry run lists the miss and the debrief found, and writes nothing');

  r = await p.check(day, { dry_run: false, now: later, reader: reads([msg({ ts: inDay })]) });
  assert.deepEqual(r.written, [MX6S]);
  assert.equal((await log(IIPH)).length, 0);
  assert.equal((await log(MX6S)).length, 1);
  assert.match((await log(MX6S))[0], new RegExp(`P1 debrief missing for ${day}\\. Due Date 2026-12-30 to 2027-01-06`));
  assert.deepEqual((await p.summary(later)), [`P1 debrief missing: 1 (${day} UTC)`, 'MX6S: Due Date 2026-12-30 to 2027-01-06']);
  ok('a move with no debrief writes exactly one miss and one summary line; the move with a full debrief writes nothing');

  r = await p.check(day, { dry_run: false, now: later, reader: reads([]) });
  assert.equal(r.already, true);
  assert.equal((await log(MX6S)).length, 1);
  assert.equal((await log(IIPH)).length, 0);
  ok('a second run writes nothing');

  r = await p.check(day, { dry_run: false, now: new Date(`${day}T12:00:00Z`) });
  assert.match(r.reason, /not over yet/);
  ok('a day that is not over is never written');

  console.log(`p1-debrief: all ${n} checks passed.`);
  await getPool().end();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
