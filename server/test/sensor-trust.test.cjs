/*
 * A1 and A4: a held sensor is never "ok", a DHT11 is low confidence, and blind spots are named (25 Dec 2026, Destiny;
 * Jason, C0ASMPYQLG3 1798234757.000479). Pure: no database, no network. Proof type: test_forced.
 *
 * Run with:  npm run test:sensor-trust
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const st = require(path.join(DIST, 'server/src/sensorTrust.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const FARM = '21dde23e-f7f6-46bc-9b54-e97fabaaafd7';

const held = st.trustFor(FARM, 'rack1_ph', 'ph_analog');
assert.equal(held.status, 'HELD');
assert.equal(st.latestWithTrust({ ph: { value: 5.73, status: 'ok' } }, held).ph.status, 'held');
assert.equal(st.latestWithTrust({ ph: { value: 5.73, status: 'ok' } }, held).ph.value, 5.73);
assert.equal(st.checksWithTrust([{ metric: 'ph', ok: true }], held)[0].ok, null);
ok('the held pH sensor reads held, its check has no verdict, and the stored value is untouched');

const dht = st.trustFor(FARM, 'rack2_dht', 'dht11');
assert.equal(dht.status, 'LOW_CONFIDENCE');
assert.equal(st.latestWithTrust({ temperature: { value: 27, status: 'ok' } }, dht).temperature.status, 'low_confidence');
assert.equal(st.latestWithTrust({ temperature: { value: 27, status: 'error' } }, dht).temperature.status, 'error');
assert.equal(st.checksWithTrust([{ metric: 'temperature', ok: false }], dht)[0].ok, false);
ok('a DHT11 is low confidence: ok is not passed on, a reported fault and a range verdict are kept');

const soil = st.trustFor(FARM, 'rack1_soil', 'soil_capacitive');
assert.equal(soil, null);
const latest = { soil_moisture: { value: 74, status: 'ok' } };
assert.equal(st.latestWithTrust(latest, soil), latest);
assert.equal(st.trustFor('another-farm', 'rack1_ph', 'ph_analog'), null);
ok('a sensor with nothing against it, or the same name on another farm, is left as it was');

const spots = st.blindSpots({ devices: [{ device_id: 'rack1_ph', trust: held }, { device_id: 'rack2_dht', trust: dht }], ledger_reported: false, burn_in_state: null, cad_revision: null }).map((b) => b.what).join(' | ');
assert.match(spots, /ledger writes/);
assert.match(spots, /rack1_ph/);
assert.match(spots, /rack2_dht/);
assert.match(spots, /airflow and early disease/);
const seen = st.blindSpots({ devices: [], ledger_reported: true, burn_in_state: 'passed', cad_revision: 'v3' });
assert.deepEqual(seen.map((b) => b.what), ['airflow and early disease']);
ok('blind spots name what is not seen, and drop what has arrived');

console.log(`\n${n} checks passed (proof type: test_forced)`);
