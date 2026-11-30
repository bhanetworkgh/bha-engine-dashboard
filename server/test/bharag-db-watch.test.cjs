/**
 * The BHARAG2 database alarm (30 Nov 2026, V957), pinned on its pure rules: no database, no network, no Slack.
 *
 *   - /ready's answers are read right: database true and fast is ok, slow past the line is slow, database false
 *     or no answer at all is down, an answer with no database check is down (bad_answer), and the faster of the
 *     two reads is the latency (the first may carry BHARAG2's OpenAI refresh);
 *   - an OpenAI failure (503, database true) is not this alarm's;
 *   - one bad look never alarms; two down looks open one DB_OUTAGE, three slow looks one DB_DEGRADED;
 *   - more bad looks keep the same episode, a degraded one that goes down is upgraded in place;
 *   - two good looks end it, and the recovery is owed as a thread reply only when the alert was posted;
 *   - an ended episode with work owed stays until settled; a settled one moves to history;
 *   - a new episode while the old one's ledger copy is unsettled marks that copy abandoned, never lost;
 *   - the alert and the signal say what it means for CST and vFarm; the ledger body carries only the keys the
 *     ledger accepts, with the episode's class.
 *
 * Run with:  npm run test:bharag-db-watch
 */
const assert = require('node:assert/strict');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const w = require(path.join(DIST, 'server/src', 'bharagDbWatch.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const at = (m) => new Date(Date.UTC(2026, 10, 30, 12, m)).toISOString();
const ready = (database, ms, http = 200) => ({ ok: true, http, ms, body: { status: database ? 'ready' : 'not_ready', checks: { database, openai: true }, ...(database ? {} : { reasons: { database: 'unreachable' } }) } });

// 1. classify
{
  const r = w.classify([ready(true, 900), ready(true, 40)], at(0));
  assert.equal(r.health, 'ok');
  assert.equal(r.ms, 40, 'the faster read is the latency');
  ok('database true and fast is ok, latency the faster read');

  const slow = w.classify([ready(true, 4200), ready(true, 3900)], at(0));
  assert.equal(slow.health, 'slow');
  assert.equal(slow.ms, 3900);
  ok('both reads past the line is slow');

  const down = w.classify([ready(false, 30, 503), ready(false, 25, 503)], at(0));
  assert.equal(down.health, 'down');
  assert.equal(down.reason, 'database_unreachable');
  assert.match(down.detail, /unreachable/);
  ok('database false is down, with BHARAG2\'s own reason');

  const openai = w.classify([{ ok: true, http: 503, ms: 50, body: { status: 'not_ready', checks: { database: true, openai: false }, reasons: { openai: 'credits_exhausted' } } }, { ok: true, http: 503, ms: 30, body: { checks: { database: true, openai: false } } }], at(0));
  assert.equal(openai.health, 'ok', 'an OpenAI failure is not a database failure');
  ok('a 503 for OpenAI with database true is ok for this alarm');

  const none = w.classify([{ ok: false, http: null, ms: 10000, body: null, error: 'no answer in 10000 ms' }], at(0));
  assert.equal(none.health, 'down');
  assert.equal(none.reason, 'service_unreachable');
  ok('no answer at all is down (service_unreachable)');

  const html = w.classify([{ ok: false, http: 502, ms: 80, body: null, error: 'HTTP 502, not JSON: <html>' }], at(0));
  assert.equal(html.reason, 'service_unreachable');
  assert.equal(html.http, 502);
  ok('an nginx 502 page is down, with its status');

  const bad = w.classify([{ ok: true, http: 200, ms: 20, body: { status: 'ready' } }], at(0));
  assert.equal(bad.health, 'down');
  assert.equal(bad.reason, 'bad_answer');
  ok('an answer with no database check is down (bad_answer), never ok');
}

// 2. episodes
{
  const okR = (m) => w.simulated('ok', at(m));
  const downR = (m) => w.simulated('outage', at(m));
  const slowR = (m) => w.simulated('slow', at(m));

  let s = w.EMPTY;
  let d = w.decide(s, downR(0));
  assert.equal(d.opened, false);
  assert.equal(d.state.episode, null);
  assert.equal(w.signal(d.state, new Date(at(0))).status, 'watching');
  ok('one down look does not alarm, the signal says watching');

  d = w.decide(d.state, downR(1));
  assert.equal(d.opened, true);
  assert.equal(d.state.episode.kind, 'DB_OUTAGE');
  assert.equal(d.state.episode.alert.status, 'pending');
  assert.equal(d.state.episode.incident.ledger, 'pending');
  assert.match(d.state.episode.incident.local_id, /^INC-BHARAG2\.DB-/);
  assert.equal(w.signal(d.state, new Date(at(1))).status, 'down');
  ok('two down looks open one DB_OUTAGE, alert and ledger owed');

  const id = d.state.episode.id;
  d = w.decide(d.state, downR(2));
  assert.equal(d.opened, false);
  assert.equal(d.state.episode.id, id);
  assert.equal(d.state.episode.bad_reads, 2);
  ok('another down look keeps the same episode');

  // posted, then recovery
  d.state.episode.alert.status = 'posted';
  d = w.decide(d.state, okR(3));
  assert.equal(d.ended, false, 'one good look does not end it');
  assert.match(w.signal(d.state, new Date(at(3))).headline, /answered on the last look/);
  d = w.decide(d.state, okR(4));
  assert.equal(d.ended, true);
  assert.equal(d.state.episode.ended_at, at(4));
  assert.equal(d.state.episode.alert.recovered, 'owed');
  assert.equal(w.signal(d.state, new Date(at(4))).status, 'ok');
  ok('two good looks end it, recovery owed in the alert thread, signal ok');

  // not settled yet: stays; settled: moves to history
  d = w.decide(d.state, okR(5));
  assert.ok(d.state.episode, 'an episode with work owed is kept');
  Object.assign(d.state.episode.alert, { recovered: 'posted' });
  Object.assign(d.state.episode.incident, { ledger: 'closed', health_row: true, health_closed: true });
  d = w.decide(d.state, okR(6));
  assert.equal(d.state.episode, null);
  assert.equal(d.state.history.length, 1);
  assert.equal(d.state.history[0].id, id);
  ok('a settled episode moves to history');

  // degraded, upgraded in place
  s = w.EMPTY;
  for (const m of [0, 1]) s = w.decide(s, slowR(m)).state;
  assert.equal(s.episode, null, 'two slow looks do not alarm');
  d = w.decide(s, slowR(2));
  assert.equal(d.opened, true);
  assert.equal(d.state.episode.kind, 'DB_DEGRADED');
  d.state.episode.alert.status = 'posted';
  d = w.decide(d.state, downR(3));
  assert.equal(d.upgraded, false, 'one down look is not yet an outage');
  d = w.decide(d.state, downR(4));
  assert.equal(d.upgraded, true);
  assert.equal(d.state.episode.kind, 'DB_OUTAGE');
  assert.equal(d.state.episode.alert.upgrade, 'owed');
  ok('three slow looks open DB_DEGRADED; it is upgraded in place to DB_OUTAGE, a thread reply owed');

  // a new episode while the old ledger copy is unsettled
  let t = w.EMPTY;
  for (const m of [0, 1]) t = w.decide(t, downR(m)).state;
  for (const m of [2, 3]) t = w.decide(t, okR(m)).state;
  assert.ok(t.episode.ended_at);
  for (const m of [4, 5]) t = w.decide(t, downR(m)).state;
  assert.notEqual(t.episode.started_at, at(0));
  assert.equal(t.history[0].incident.ledger, 'abandoned');
  assert.match(t.history[0].incident.error, /close it by hand/);
  ok('a new episode marks the old unsettled ledger copy abandoned, kept in history');

  // alert never posted: no recovery reply owed
  let u = w.EMPTY;
  for (const m of [0, 1]) u = w.decide(u, downR(m)).state;
  for (const m of [2, 3]) u = w.decide(u, okR(m)).state;
  assert.equal(u.episode.alert.recovered, 'none');
  ok('an alert never posted owes no recovery reply (settle posts the alert and then marks it owed)');
}

// 3. words
{
  const e = w.decide(w.decide(w.EMPTY, w.simulated('outage', at(0))).state, w.simulated('outage', at(1))).state.episode;
  const text = w.alertText(e, w.simulated('outage', at(1)));
  assert.match(text, /database is down/);
  assert.match(text, /For CST:/);
  assert.match(text, /For vFarm:/);
  assert.match(text, /posted once/);
  assert.match(text, new RegExp(e.incident.local_id.replace(/\./g, '\\.')));
  ok('the alert says down, what it means for CST and vFarm, the incident, and that it is posted once');

  const body = w.ledgerBody(e);
  assert.equal(body.type, 'INC');
  assert.equal(body.source, 'bays');
  assert.equal(body.severity, 'critical');
  assert.equal(body.payload.error_class, 'DB_OUTAGE');
  assert.equal(body.payload.research_needed, false);
  assert.deepEqual(Object.keys(body.payload).sort(), ['commercial_hint', 'error_class', 'error_message', 'error_message_original_bytes', 'execution_id', 'failed_node_or_component', 'impact_tags', 'lane', 'research_id', 'research_needed', 'resolved_at', 'resolved_by', 'retry_policy', 'self_healing_strategy', 'workflow_or_scenario'].sort());
  ok('the ledger body carries the handlers\' payload keys only, class DB_OUTAGE, no research asked');

  assert.match(w.probeUrl(), /\/ready$/);
  assert.doesNotMatch(w.probeUrl(), /api\/v1/);
  ok('the probe is BHARAG2\'s /ready at its origin');
}

console.log(`\ntest:bharag-db-watch: ${passed} checks passed`);
