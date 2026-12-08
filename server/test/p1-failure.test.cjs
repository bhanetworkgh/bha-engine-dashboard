/**
 * P1_FAILURE (8 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796585151.549819): what counts as a failure on a Pilot 1
 * gate, the tier order and the 60-minute window, and the DM each tier gets. Pure, no network, no database.
 * Run with:  npm run test:p1-failure
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const p1 = require(path.join(DIST, 'server/src', 'p1Failure.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const now = new Date('2026-12-08T12:00:00Z');
const B = 'VFBUYER-FORMA-19RS5Q3';
const healthy = () => ({
  leads: [{ buyer: B, email: 'shibu.kamath@gmail.com', stage: 2, closed: false, sends: [
    { send_id: 'S-1', at: '2026-11-02T10:00:00Z', to: 'shibu@agilitasx.com', outcome: 'sent' },
    { send_id: 'S-2', at: '2026-12-07T06:49:00Z', to: 'shibu.kamath@gmail.com', outcome: 'sent' },
  ], payment: null }],
  loops: [{ id: 'LOOP-1791897276067-U902', status: 'In Progress', due: '2026-12-13' }, { id: 'LOOP-1795457002058-DGQ6', status: 'In Progress', due: null }, { id: 'LOOP-1796244662836-V9JB', status: 'In Progress', due: null }],
  watches: [{ id: 'DW-1796484734085-2JA5', status: 'watching' }, { id: 'DW-1795747060206-X4UM', status: 'watching' }],
  alerts: [],
});

// 1. Today's records are clean
assert.deepEqual(p1.detect(healthy(), now), []);
ok("today's records (a send to Shibu's current Gmail, gates open in time) show no failure");

// 2. The 6 Dec bug: only the old misspelt send exists
let s = healthy(); s.leads[0].sends = [s.leads[0].sends[0]];
let f = p1.detect(s, now);
assert.deepEqual(f.map((x) => x.kind), ['no_current_send']);
assert.match(f[0].what, /shibu\.kamath@gmail\.com/);
ok('a buyer in Stage 2 with sends only to an old address is a no_current_send failure (the 6 Dec case)');

// 3. A failed newest send
s = healthy(); s.leads[0].sends.push({ send_id: 'S-3', at: '2026-12-08T09:00:00Z', to: 'shibu.kamath@gmail.com', outcome: 'failed', error: 'n8n 500' });
f = p1.detect(s, now);
assert.deepEqual(f.map((x) => x.kind), ['send_failed']);
assert.equal(f[0].key, `send_failed:${B}:S-3`);
ok('a newest send that failed is send_failed, keyed on its send id');

// 4. Payment, SLA, disagreement, alert
s = healthy();
s.leads[0].payment = { status: 'failed', mode: 'live', updated_at: '2026-12-08T08:00:00Z' };
s.loops[0].due = '2026-12-07';
s.loops[1].status = 'Closed';
s.watches[1].status = 'watching';
s.watches[0].status = 'escalated';
s.alerts = [{ incident_id: 'MT-1', farm_id: 'farm-a', device_id: 'RACK1_WTEMP', opened_at: '2026-12-08T10:00:00Z', notify_attempts: 5, notify_error: 'not_in_channel' }, { incident_id: 'MT-2', farm_id: 'farm-a', device_id: null, opened_at: '2026-12-08T11:00:00Z', notify_attempts: 1, notify_error: 'rate' }];
const kinds = p1.detect(s, now).map((x) => x.kind).sort();
assert.deepEqual(kinds, ['alert_not_sent', 'missed_sla', 'missed_sla', 'payment_failed', 'state_disagrees']);
s.leads[0].payment = { status: 'failed', mode: 'test' };
assert.ok(!p1.detect(s, now).some((x) => x.kind === 'payment_failed'));
ok('a live payment failed, a gate past due, an escalated watch, a closed loop with an open watch and an alert never posted (5 tries) are each one failure; a test payment and an alert still being retried are not');

// 5. A closed lead is never paged
s = healthy(); s.leads[0].sends = []; s.leads[0].closed = true;
assert.deepEqual(p1.detect(s, now), []);
ok('a closed lead raises nothing');

// 6. Tiers and the 60-minute window
assert.equal(p1.tierDue({ status: 'open', tier: 0 }, now), 1);
assert.equal(p1.tierDue({ status: 'open', tier: 1, tier1_at: '2026-12-08T11:30:00Z' }, now), null);
assert.equal(p1.tierDue({ status: 'open', tier: 1, tier1_at: '2026-12-08T11:00:00Z' }, now), 2);
assert.equal(p1.tierDue({ status: 'open', tier: 2, tier1_at: '2026-12-08T10:00:00Z', tier2_at: '2026-12-08T11:00:00Z' }, now), 3);
assert.equal(p1.tierDue({ status: 'open', tier: 3, tier3_at: '2026-12-08T09:00:00Z' }, now), null);
assert.equal(p1.tierDue({ status: 'acknowledged', tier: 1, tier1_at: '2026-12-08T09:00:00Z' }, now), null);
assert.deepEqual(p1.TIERS.map((t) => t.name), ['Destiny', 'Jason', 'Jegan']);
assert.equal(p1.RULE.window_min, 60);
ok('Destiny at once, Jason after 60 minutes unacknowledged, Jegan after another 60; an acknowledged failure goes no further');

// 7. The DMs
const row = { failure_id: 'P1F-1', client: 'Shibu (Pilot 1)', record_id: B, loop_id: 'LOOP-1791897276067-U902', what: 'x failed.', failed_at: '2026-12-08T09:00:00Z', required_action: 'Resend.', tier1_at: '2026-12-08T09:05:00Z', tier2_at: '2026-12-08T10:05:00Z' };
assert.match(p1.dmText(row, 1), /^P1_FAILURE P1F-1 for Shibu \(Pilot 1\)/);
assert.match(p1.dmText(row, 1), /within 60 minutes/);
assert.match(p1.dmText(row, 2), /Tier 1 \(Destiny\) did not acknowledge within 60 minutes of 2026-12-08 09:05 UTC/);
assert.match(p1.dmText(row, 3), /P1_FAILURE unresolved after Tier 1\/2: Destiny was told at 2026-12-08 09:05 UTC and Jason at 2026-12-08 10:05 UTC/);
assert.ok([1, 2, 3].every((t) => !/has been emailed|delivered/i.test(p1.dmText(row, t))));
ok('each tier gets its DM with the failure, the time, the next action and the window, and none says "has been emailed"');

console.log(`\n${n} checks passed`);
