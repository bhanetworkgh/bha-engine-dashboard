/**
 * A rack-tied Stage 1 record is judged on its own thresholds, not on the crop profile's range.
 * Pure: no database. Run with:  npm run test:vfarm-gate-sources
 */
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const sources = require(path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src/vfarmGateSources.js'));

const dev = (temp, humidity, trust = null) => ({
  device_id: 'rack2_dht',
  cabinet_id: 'CAB-1',
  state: 'LIVE',
  latest: { temperature: { value: temp }, humidity: { value: humidity } },
  checks: [
    { metric: 'temperature', value: temp, min: 18.5, max: 29.5, unit: 'C', ok: trust ? null : true },
    { metric: 'humidity', value: humidity, min: 60, max: 80, unit: '%', ok: trust ? null : true },
  ],
  trust: trust ? { status: trust, reason: 'x' } : null,
});
const farm = (d) => ({ farm_id: 'f', name: 'v', devices: [d], cycle: null, blind_spots: [] });
const bar = { thresholds: { temperature: { max: 27, rule: 'under' }, humidity: { min: 60, max: 80 } } };
const read = (d, cabinet, check) => Object.fromEntries(sources.readingsFor(farm(d), cabinet, 'canopy_climate_check', check).map((r) => [r.metric, r]));

let r = read(dev(28.8, 60), 'CAB-1', bar);
assert.equal(r.temperature.in_range, false, '28.8 C is over the 27 C bar');
assert.equal(r.temperature.max, 27);
assert.equal(r.humidity.in_range, true, '60% is inside 60 to 80');
assert.equal(read(dev(27, 80), 'CAB-1', bar).temperature.in_range, false, 'under 27 means 27 does not pass');
assert.equal(read(dev(26.9, 80), 'CAB-1', bar).temperature.in_range, true);
assert.equal(read(dev(28.8, 70, 'HELD'), 'CAB-1', bar).temperature.in_range, null, 'a held sensor is never judged');
assert.equal(read(dev(28.8, 70), null, bar).temperature.in_range, true, 'with no rack the twin judges, on the profile');
assert.equal(read(dev(28.8, 70), 'CAB-1', undefined).temperature.in_range, true, 'a record with no bar keeps the profile range');
const shown = sources.sourcesFor(farm(dev(28.8, 70)), 'CAB-1', [], { canopy_climate_check: bar }).fields[0].readings[0];
assert.equal(shown.in_range, false, 'the gates page reads the same bar');
console.log('PASS vfarm gate sources: the record’s own bar judges a rack-tied reading');
