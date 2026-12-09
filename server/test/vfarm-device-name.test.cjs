// 9 Dec 2026: the history read finds a device by the name vFarm shows (Ph_01) as well as its id (rack1_ph).
const assert = require('node:assert/strict');
const { matchDevice } = require('../../server-dist/server/src/vfarmHistory.js');
const devices = [
  { device_id: 'rack1_ph', name: 'Ph_01' },
  { device_id: 'rack2_dht', name: 'DHT 01' },
  { device_id: 'a', name: 'Twin' },
  { device_id: 'b', name: 'twin' },
];
let n = 0;
const check = (label, fn) => { fn(); n++; console.log('ok', n, label); };
check('exact id', () => assert.deepEqual(matchDevice(devices, 'rack1_ph'), { ids: ['rack1_ph'], matched_by: 'id' }));
check('screen name', () => assert.deepEqual(matchDevice(devices, 'Ph_01'), { ids: ['rack1_ph'], matched_by: 'name' }));
check('name ignores case, space and underscore', () => assert.deepEqual(matchDevice(devices, 'dht_01'), { ids: ['rack2_dht'], matched_by: 'name' }));
check('a shared name returns both, never one', () => assert.deepEqual(matchDevice(devices, 'TWIN').ids.sort(), ['a', 'b']));
check('unknown is empty', () => assert.deepEqual(matchDevice(devices, 'nope'), { ids: [], matched_by: null }));
check('id with other punctuation', () => assert.deepEqual(matchDevice(devices, 'RACK1-PH'), { ids: ['rack1_ph'], matched_by: 'id' }));
console.log(`${n} checks passed`);
