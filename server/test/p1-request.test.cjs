/*
 * The P1 front door, Phase 1.1 (30 Dec 2026, 8KZ0). The rules run anywhere; the second half (notice, draft, confirm,
 * write through update_record) needs a local _test database.
 * Run with:  npm run test:p1-request
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const url = process.env.DATABASE_URL || '';
const hasDb = /^postgres(ql)?:\/\/[^/]*@(127\.0\.0\.1|localhost)(:\d+)?\/\w*_test$/.test(url);
if (!url) process.env.DATABASE_URL = 'postgres://x@localhost/x';
delete process.env.SLACK_BAYS_BOT_TOKEN;
delete process.env.SLACK_NORTH_STAR_BOT_TOKEN;
delete process.env.P1_REQUEST_DRAFTS;
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const D = (f) => require(path.join(DIST, 'server/src', f));
const m = D('p1Request.js');
let n = 0;
const ok = (s) => { n += 1; console.log('  ok  ' + s); };
const JEGAN = 'U0AF011R821', KAVIN = 'U0BNQGG020Y', AHAD = 'U0AC6RFNP3P', DESTINY = 'U0AEW3TBYH1';
const UMP6 = 'LOOP-1793394539473-UMP6', PY34 = 'LOOP-1796369323296-PY34', KQ1 = 'LOOP-1793892533234-6KQ1';
const RID = 'P1R-1798624000000-Q7XM';

// Entries as they stand on the live loops.
assert.equal(m.builderOfEntry('2026-12-29 (Genie, per Jeganathan, Slack 1798542788.613689 in thread 1793394257.722039): (1) VFARM-CAB-002 is the rack'), JEGAN);
assert.equal(m.builderOfEntry('2026-12-28 (Genie, per Jegan, thread C0AFR4BH9UH 1798057716.967859): WFJO status'), JEGAN);
for (const e of ['2026-12-28 (Genie, per Destiny, https://x): ASKED of Jegan', '2026-12-29 (Genie, per Jason): CURRENT MAINS PLAN', '2026-12-29 (Claude, for Destiny): READ', '2026-12-26 (Genie, build-done check): BG-1', 'Genie, per Jegan']) assert.equal(m.builderOfEntry(e), null, e);
assert.equal(m.entryClaim("2026-12-29 (Genie, per Jeganathan): Jegan had a word with DSR. The DSR person's name is Dennis M."), "Jegan had a word with DSR. The DSR person's name is Dennis M.");
ok('only what a builder told Genie is read as their work; Destiny, Jason and automatic lines are not');

const yes = (t, only = true) => m.readAnswer(t, RID, only);
for (const t of ['confirm', 'Confirm.', '*confirm Q7XM*', '<@U0ADAEB9JTH> confirm', 'confirmed']) assert.deepEqual(yes(t), { kind: 'confirm', note: '' }, t);
assert.deepEqual(yes('confirm Q7XM, due 8 Jan'), { kind: 'confirm', note: 'due 8 Jan' });
assert.deepEqual(yes('confirm, due 8 Jan'), { kind: 'confirm', note: 'due 8 Jan' });
assert.deepEqual(yes('skip Q7XM'), { kind: 'skip', note: '' });
for (const t of ['yes', 'ok', 'can you confirm the rack id?', 'I will confirm later', 'skipping lunch', 'confirmation is on the way']) assert.equal(yes(t), null, t);
assert.equal(yes('confirm', false), null);
assert.equal(yes('confirm ABCD', false), null);
assert.equal(yes('confirm q7xm', false).kind, 'confirm');
ok('one word confirms; a yes, a question or an unnamed reply in a thread with two drafts does not');

const d = { request_id: RID, loop_id: UMP6, builder: JEGAN, owner: JEGAN, change_type: 'reporting', claim: 'Dennis M at DSR took the board in', evidence_required: 'one EV record, owed by Jegan', decision_required: 'no', due_date: '31 Dec 2026', source_link: 'https://x', late: true, trigger: 't' };
for (const x of [JEGAN, 'UMP6', 'Dennis M', 'reporting', '31 Dec 2026', 'confirm Q7XM', 'skip Q7XM', 'had no request']) assert.ok(m.draftText(d).includes(x), x);
const e = m.entryText(d, JEGAN, 'https://link', 'due 8 Jan', '2026-12-31');
for (const x of ['P1 REQUEST ' + RID, 'LATE', 'owner: Jegan', 'change_type: reporting', 'claim: Dennis', 'evidence_required: one EV', 'decision_required: no', 'due: 31 Dec 2026', 'source: https://x', 'Confirmed by Jegan: https://link', '"due 8 Jan"']) assert.ok(e.includes(x), x);
assert.equal(m.builderOfEntry(e), null, 'the entry itself is never read as new work');
ok('the draft shows every field in plain words, and the entry carries all eight with the confirm link');

assert.deepEqual(m.score([{ late: false, state: 'confirmed' }, { late: true, state: 'confirmed' }, { late: true, state: 'open' }, { late: false, state: 'skipped' }]), { total: 4, confirmed: 2, before_the_work: 1, late: 2, waiting: 1, skipped: 1, unanswered: 0 });
process.env.P1_REQUEST_DRAFTS = 'off'; assert.equal(m.mode(), 'off');
process.env.P1_REQUEST_DRAFTS = 'dry'; assert.equal(m.mode(), 'dry');
delete process.env.P1_REQUEST_DRAFTS; assert.equal(m.mode(), 'on');
ok('a late request never counts as one before the work, and there is an off switch');

const scope = D('mcp/index.js');
assert.ok(scope);
const names = (a) => D('mcp/tools.js').toolsFor ? D('mcp/tools.js').toolsFor(a).map((t) => t.name) : null;
if (names('write')) { assert.ok(names('write').includes('draft_p1_request')); assert.ok(!names('read').includes('draft_p1_request')); assert.ok(names('read').includes('read_p1_requests')); }

if (!hasDb) { console.log(`p1-request: ${n} checks passed; database half skipped`); process.exit(0); }

(async () => {
  const { query, getPool } = D('pg.js');
  await D('migrations.js').migrate();
  const engineWrite = D('engineWrite.js');
  await query('DELETE FROM engine_p1_requests');
  await query(`DELETE FROM engine_events WHERE event_type LIKE 'p1_request%'`);
  await query(`DELETE FROM meta WHERE key = 'p1_request.since'`);
  await query('DELETE FROM engine_loops WHERE natural_id = ANY($1)', [[UMP6, PY34, KQ1]]);
  const put = (id, builder_id, fields) => engineWrite.postRecord('loops', { builder_id, fields: { loop_id: id, What: 'x', Status: 'In Progress', lane_tag: 'VFARM_HARDWARE', 'Source Link': 'https://bayshorizonnetwork.slack.com/archives/C0A90TS44T1/p1793394257722039', decision_log: [], ...fields } }, { endpoint: 'test', method: 'POST', key_label: 'test', t0: Date.now() });
  await put(UMP6, 'jegan', { 'Assignee Slack User ID': JEGAN, 'Due Date': '2026-12-31' });
  await put(PY34, 'destiny', { 'Assignee Slack User ID': DESTINY, working_builder: AHAD, lane_tag: 'CST' });
  await put(KQ1, 'jegan', { 'Assignee Slack User ID': JEGAN, decision_log: ['2026-12-31 (Genie, for Jegan): P1 REQUEST: owner: Jegan | claim: rows'] });
  const row = async (id) => (await query('SELECT id, fields FROM engine_loops WHERE natural_id = $1', [id])).rows[0];
  const append = async (id, line) => { const r = await row(id); await engineWrite.patchRecord('loops', String(r.id), { decision_log: [...(r.fields.decision_log ?? []), line] }, { endpoint: 'test', method: 'PATCH', key_label: 'test', t0: Date.now() }); };
  const posts = []; let thread = []; let slackOk = true;
  const base = Math.floor(Date.now() / 1000);
  const out = {
    post: async (channel, text, ts) => { if (!slackOk) return { ok: false, error: 'not_in_channel' }; posts.push({ channel, text, ts }); return { ok: true, ts: `${base + posts.length}.000100` }; },
    replies: async (_c, _r, after) => thread.filter((x) => Number(x.ts) > Number(after)),
  };
  // The clock is the test's own: the first pass on the 30th, the work on the 31st.
  const t0 = new Date('2026-12-30T12:00:00Z'), t1 = new Date('2026-12-31T09:00:00Z');
  await append(UMP6, '2026-12-30 (Genie, per Jegan): said before the watch began');
  assert.deepEqual((await m.notice(t0, { out })).drafted, []);
  ok('nothing from before the first pass is asked about');

  await append(UMP6, "2026-12-31 (Genie, per Jegan, https://bayshorizonnetwork.slack.com/archives/C0A90TS44T1/p1798545696525749?thread_ts=1793394257.722039): Dennis M took the board in on 17 Dec.");
  await append(KQ1, '2026-12-31 (Genie, per Jegan): eight lights');
  const dry = await m.notice(t1, { out, dry: true });
  assert.equal(dry.would_draft.length, 1); assert.equal(posts.length, 0);
  slackOk = false;
  assert.match((await m.notice(t1, { out })).problems[0], /not_in_channel/);
  assert.equal((await query('SELECT 1 FROM engine_p1_requests')).rows.length, 0, 'a draft Slack refused is let go');
  slackOk = true;
  const first = await m.notice(t1, { out });
  assert.equal(first.drafted.length, 1, JSON.stringify(first));
  assert.deepEqual([posts[0].channel, posts[0].ts], ['C0A90TS44T1', '1793394257.722039']);
  assert.match(posts[0].text, /Dennis M took the board in/);
  assert.equal((await m.notice(t1, { out })).drafted.length, 0);
  assert.equal(posts.length, 1);
  ok('work with no request gets one late draft in its own thread; a loop that has a request, and a second pass, get none');

  const rid = (await query('SELECT request_id FROM engine_p1_requests')).rows[0].request_id;
  const say = (user, text) => thread.push({ ts: `${base + 100 + thread.length}.000100`, user, text });
  say(KAVIN, 'confirm'); say(JEGAN, 'yes');
  await m.readAnswers({ out });
  assert.ok(!JSON.stringify((await row(UMP6)).fields.decision_log).includes('P1 REQUEST'));
  say(JEGAN, `confirm ${rid.slice(-4)}, due 2 Jan`);
  assert.deepEqual((await m.readAnswers({ out })).confirmed, [rid]);
  const log = (await row(UMP6)).fields.decision_log;
  assert.equal(log.length, 3); assert.match(log[2], new RegExp(`P1 REQUEST ${rid}, LATE.*due: 2026-12-31.*"due 2 Jan"`));
  assert.equal((await row(UMP6)).fields.Status, 'In Progress'); assert.equal((await row(UMP6)).fields['Due Date'], '2026-12-31');
  assert.match(posts.at(-1).text, /Logged on/);
  assert.deepEqual((await m.readAnswers({ out })).confirmed, []);
  ok("only the builder's own confirm logs it, once, and nothing else on the loop changes");

  const ask = { loop_id: PY34, builder: AHAD, change_type: 'reporting', claim: 'the four consent rows are read', evidence_required: 'the rows on PY34, owed by Ahad', decision_required: 'no', source_link: 'https://bayshorizonnetwork.slack.com/archives/C0AD3PM603T/p1798043773115789' };
  assert.equal((await m.draft({ ...ask, loop_id: 'LOOP-1790000000000-ZZZZ' }, { out })).reason, 'not_covered');
  assert.match((await m.draft({ ...ask, claim: '' }, { out })).message, /lacks claim/);
  assert.equal((await m.draft({ ...ask, source_link: 'the thread' }, { out })).reason, 'bad_source');
  const a = await m.draft(ask, { out });
  assert.equal(a.posted, true, a.message); assert.equal(a.request.due_date, 'not set on the loop'); assert.equal(a.request.owner, DESTINY);
  assert.equal((await m.draft(ask, { out })).reason, 'already_requested');
  thread = []; say(AHAD, 'confirm');
  const done = await m.readAnswers({ out });
  assert.deepEqual(done.confirmed, [a.request.request_id], posts.at(-1).text);
  assert.match(JSON.stringify((await row(PY34)).fields.decision_log), /for Ahad\): P1 REQUEST P1R-\d+-\w{4}\. owner: Destiny/);
  const r = await m.read({});
  assert.deepEqual([r.counts.total, r.counts.before_the_work, r.counts.late], [2, 1, 1]);
  assert.equal(r.by_builder.Ahad.before_the_work, 1);
  ok('asked first, it counts as before the work, and a working builder who does not own the loop can confirm it');

  await query('DELETE FROM engine_p1_requests');
  const b = await m.draft({ ...ask }, { out, now: new Date('2027-01-20T09:00:00Z') });
  assert.equal(b.posted, true, b.message);
  thread = []; say(AHAD, 'skip');
  assert.equal((await m.readAnswers({ out })).skipped.length, 1);
  ok('skip logs nothing on the loop and is counted');

  const before = async () => Number((await query(`SELECT count(*) AS n FROM engine_friction_events WHERE loop_id = $1`, [PY34])).rows[0].n);
  const was = await before();
  await m.noteRefusal('genie', 'update_record', { natural_id: PY34 }, `bad_id_${Date.now()}`, 'not a row id');
  await m.noteRefusal('genie', 'update_record', { natural_id: PY34, dry_run: true }, 'x', 'y');
  await m.noteRefusal('bays', 'update_record', { natural_id: PY34 }, 'x', 'y');
  await m.noteRefusal('genie', 'update_record', { natural_id: 'LOOP-1790000000000-ZZZZ' }, 'x', 'y');
  assert.equal(await before(), was + 1);
  ok("Genie's refused write on a covered loop leaves one friction event with its reason; a dry run or another loop leaves none");

  console.log(`p1-request: all ${n} checks passed`);
  await getPool().end();
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
