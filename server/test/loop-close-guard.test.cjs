// OERU, the n8n door: warn by default, refuse when asked, MCP never asked twice. Pure checks, no database.
const assert = require('assert');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
require.cache[require.resolve(path.join(DIST, 'server/src/pg.js'))] = { exports: { query: async () => ({ rows: [] }), withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) } };
const g = require(path.join(DIST, 'server/src/loopCloseGuard.js'));
let n = 0; const ok = (m) => { n += 1; console.log(`ok ${n} ${m}`); };
const open = { Status: 'In Progress' };
const full = { Status: 'Closed', 'Close Why': 'Both conditions met on the evidence, closed by Jegan.', 'Close Evidence': 'EV-1796990162977-99MP, PR #74', 'Close Assumptions': 'none' };

assert.strictEqual(g.mode({}), 'warn'); ok('default mode is warn');
assert.strictEqual(g.mode({ OERU_N8N_CLOSE_GUARD: 'refuse' }), 'refuse'); ok('refuse is switched on by the env');
assert.strictEqual(g.mode({ OERU_N8N_CLOSE_GUARD: 'anything' }), 'warn'); ok('any other value stays warn');
assert.strictEqual(g.decide('/api/engine/loops/1', open, { Status: 'Closed' }, 'warn').action, 'warn'); ok('a bare close on the n8n door warns');
assert.strictEqual(g.decide('/api/engine/loops/1', open, { Status: 'Closed' }, 'refuse').action, 'refuse'); ok('a bare close is refused in refuse mode');
const d = g.decide('/api/engine/loops/1', open, { Status: 'Closed' }, 'refuse');
assert(/Close Why/.test(d.gap) && /Close Evidence/.test(d.gap) && /Close Assumptions/.test(d.gap)); ok('the gap names all three');
assert.strictEqual(g.decide('/api/engine/loops/1', open, full, 'refuse').action, 'none'); ok('a full rationale passes in either mode');
assert.strictEqual(g.decide('/api/engine/loops/1', open, { Status: 'In Progress' }, 'refuse').action, 'none'); ok('a non-closing write is never asked');
assert.strictEqual(g.decide('/api/engine/loops/1', { Status: 'Closed' }, { Status: 'Closed' }, 'refuse').action, 'none'); ok('an already closed loop is not asked again');
assert.strictEqual(g.decide('mcp:update_record', open, { Status: 'Closed' }, 'refuse').action, 'none'); ok('the MCP door is left to planUpdate');
assert.strictEqual(g.decide('/api/engine/loops', null, { Status: 'Closed' }, 'warn').action, 'warn'); ok('a new loop posted already closed warns');
console.log(`loop-close-guard: ${n} checks passed`);
