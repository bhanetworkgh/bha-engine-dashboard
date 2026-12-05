/**
 * Parameters on the simulate_conversation approval card (5 Dec 2026, LOOP-1796320122196-7J09). Pure.
 * Run with:  npm run test:simulate-params
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const sim = require(path.join(DIST, 'server/src/simulateRun.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const ARGS = { agent_id: 'agent_5701m66tmyfseeyt84r3rcwrg3b7', simulated_user_prompt: 'A new early-access vFarm customer who asks casual questions.', first_message: 'Hi, what do you do?', max_turns: 10, extra_evaluation_criteria: [{ id: 'x' }] };
const P = { channels: ['voice', 'whatsapp'], persona: 'A non-technical early-access vFarm rack owner who writes casually.', first_message: '', runs_per_channel: 2, max_turns: 8, max_minutes: 15 };

assert.equal(sim.isSimulate({ server: 'elevenlabs', tool: 'simulate_conversation' }), true);
assert.equal(sim.isSimulate({ server: 'github', tool: 'simulate_conversation' }), false);
ok('only an ElevenLabs simulate_conversation request takes parameters');

const d = sim.defaultsFor(ARGS);
assert.deepEqual(d.channels, ['voice']);
assert.equal(d.max_turns, 10);
assert.equal(d.persona, ARGS.simulated_user_prompt);
ok('the card opens with what Genie asked for');

const plan = sim.planFor(ARGS, P);
assert.equal(plan.runs.length, 4);
assert.deepEqual(plan.runs.map((r) => r.channel), ['voice', 'whatsapp', 'voice', 'whatsapp']);
assert.equal(plan.runs[1].args.agent_id, 'agent_4001m6xekyhzfs4vek064jvr8c8j');
assert.equal(plan.runs[0].args.simulated_user_prompt, P.persona);
assert.equal(plan.runs[0].args.max_turns, 8);
assert.equal('first_message' in plan.runs[0].args, false);
assert.deepEqual(plan.runs[0].args.extra_evaluation_criteria, [{ id: 'x' }]);
assert.match(plan.summary, /4 simulated conversations/);
ok('channels, persona, opening line and limits become the exact calls, the rest of the request kept');

const reason = (fn) => { try { fn(); return null; } catch (e) { return e.reason; } };
assert.equal(reason(() => sim.planFor(ARGS, { ...P, channels: [] })), 'no_channel');
assert.equal(reason(() => sim.planFor(ARGS, { ...P, channels: ['sms'] })), 'unknown_channel');
assert.equal(reason(() => sim.planFor(ARGS, { ...P, persona: 'short' })), 'bad_persona');
assert.equal(reason(() => sim.planFor(ARGS, { ...P, runs_per_channel: 6 })), 'bad_limit');
assert.equal(reason(() => sim.planFor(ARGS, { ...P, max_turns: 0 })), 'bad_limit');
assert.equal(reason(() => sim.planFor(ARGS, { ...P, max_minutes: 31 })), 'bad_limit');
ok('no channel, an unknown channel, a thin persona and limits past the ceilings are refused');

console.log(`\n${n} checks passed`);
