/**
 * The loop-close validator (16 Dec 2026, Destiny; Jason in C0BN30RU3UK 1797426327.400399, SOP feff61e9): pure parts.
 * Run with: npm run test:loop-close-validator
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const v = require(path.join(DIST, 'server/src/loopCloseValidator'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const text = 'PR https://github.com/bhanetworkgh/vfarm-edge/pull/90; EV-1797414805008-PK6X; EV-1797417204785-ZL7B; LOOP-1796930429032-TLW9; LOOP-1797327310526-V0UG';
const { claim, repo, prNumber } = v.claimFromText('LOOP-1797327310526-V0UG', text);
assert.equal(repo, 'vfarm-edge'); assert.equal(prNumber, '90');
assert.deepEqual(claim.evIds, ['EV-1797414805008-PK6X', 'EV-1797417204785-ZL7B']);
assert.deepEqual(claim.sourceLoopIds, ['LOOP-1796930429032-TLW9']);
ok('a close text is read into PR, EV ids and source loops, never the closing loop itself');

assert.equal(v.hasStructure(v.claimFromText('LOOP-1-AAAA', 'PR 90 merged, fixed').claim), false); ok('a bare "PR 90" is not a structural reference');

const good = { pr: { id: '90', merged: true }, evs: { 'EV-1797414805008-PK6X': { id: 'a', proofType: 'live_natural' }, 'EV-1797417204785-ZL7B': { id: 'b', proofType: 'test_forced' } }, loops: { 'LOOP-1796930429032-TLW9': { id: 'x', status: 'Closed' } }, closingLoop: { id: 'LOOP-1797327310526-V0UG' } };
assert.equal(v.validateClose(claim, good).action, 'auto_approve'); ok('PR merged, EVs typed, source loops Closed: auto approve');

const narrative = v.validateClose({ ...claim, narrative: { pdf_pages: 'mismatch' } }, good);
assert.equal(narrative.action, 'auto_approve'); assert.equal(narrative.warnings.length, 1); ok('a narrative mismatch warns and does not block');

const refuse = (mut, re) => { const r = v.validateClose(claim, mut); assert.equal(r.action, 'refuse_escalate'); assert.match(r.structural.join(' '), re); };
refuse({ ...good, pr: { id: '90', merged: false } }, /not merged/); ok('PR not merged refuses');
refuse({ ...good, pr: null }, /unreadable/); ok('PR unreadable refuses (unknown is not proof)');
refuse({ ...good, evs: { ...good.evs, 'EV-1797414805008-PK6X': null } }, /missing/); ok('EV missing refuses');
refuse({ ...good, evs: { ...good.evs, 'EV-1797414805008-PK6X': { id: 'a' } } }, /proof_type/); ok('EV with no proof type refuses');
refuse({ ...good, loops: { 'LOOP-1796930429032-TLW9': { id: 'x', status: 'Open' } } }, /not Closed/); ok('source loop Open refuses');
refuse({ ...good, closingLoop: { id: 'LOOP-9-ZZZZ' } }, /wrong loop/); ok('wrong loop refuses');
console.log(`loop-close-validator: ${n} checks passed`);
