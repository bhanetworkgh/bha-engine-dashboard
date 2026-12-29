/**
 * Expenses owed back on Pay Tracker (29 Dec 2026, Destiny). The refusals need no database; the second half runs
 * migration 270 and the store on a local Postgres whose name ends _test, and says so when it is skipped.
 * Run with: npm run test:pay-expenses
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const url = process.env.DATABASE_URL || '';
const withDb = /^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost)(:\d+)?\/[^?]*_test(\?|$)/.test(url);
if (!withDb) {
  const realResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (request === 'pg') return require.resolve('./_pg-stub.cjs');
    return realResolve.call(this, request, ...rest);
  };
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const e = require(path.join(DIST, 'server/src', 'payExpenses.js'));
const t = require(path.join(DIST, 'server/src/mcp', 'payExpenseTools.js'));

let n = 0;
const ok = (msg) => { n += 1; console.log('  ok  ' + msg); };
const refuses = async (fn, reason, msg) => {
  await assert.rejects(fn, (x) => x instanceof e.PayExpenseError && x.reason === reason, `expected ${reason}`);
  ok(msg);
};
const D = 'U0AEW3TBYH1';
const good = { requester_user_id: D, vendor: 'Acme', what: 'test top-up', receipt_ref: 'R-1', paid_on: '2026-12-29', amount_usd: 10.5 };

(async () => {
  await refuses(() => e.add({ ...good, requester_user_id: 'U0SOMEONE' }), 'not_permitted', 'only Destiny or Jason records an expense');
  await refuses(() => e.add({ ...good, receipt_ref: '' }), 'missing_fields', 'a receipt reference is required');
  await refuses(() => e.add({ ...good, amount_usd: 1.005 }), 'bad_amount', 'the amount is dollars and cents');
  await refuses(() => e.add({ ...good, paid_on: '2026-02-30' }), 'bad_date', 'the date must be a real one');
  await refuses(() => e.reimbursed({ requester_user_id: D, ids: ['EXP-1'], reimbursed_on: '2026-12-30' }), 'missing_fields', 'paid back needs what shows it');
  assert.ok(t.PAY_EXPENSE_WRITE_TOOLS.some((x) => x.name === 'write_pay_expense')); ok('write_pay_expense is on the write connection');

  if (!withDb) {
    console.log(`\n${n} checks passed; database half skipped (no local _test DATABASE_URL)`);
    return;
  }
  const pg = require(path.join(DIST, 'server/src', 'pg.js'));
  await require(path.join(DIST, 'server/src', 'migrations.js')).migrate();
  await pg.query(`DELETE FROM engine_pay_expenses WHERE vendor = 'Acme'`);
  const seeded = (await e.list()).filter((x) => x.vendor === 'OpenRouter');
  assert.equal(seeded.reduce((c, x) => c + Math.round(x.amount_usd * 100), 0), 17091); ok('the two 29 Dec receipts are held, $170.91');
  const dry = await e.add(good, { dry_run: true });
  assert.equal(dry.written, false);
  assert.equal((await e.list()).filter((x) => x.vendor === 'Acme').length, 0); ok('a dry run writes nothing');
  const made = await e.add(good);
  await refuses(() => e.add({ ...good, vendor: 'ACME', receipt_ref: 'r-1' }), 'already_held', 'one claim per vendor receipt');
  const id = made.expense.id;
  const back = { requester_user_id: D, reimbursed_on: '2026-12-30', reimbursed_ref: 'test transfer' };
  await refuses(() => e.reimbursed({ ...back, ids: [id, 'EXP-NONE'] }), 'not_open', 'one unknown id changes nothing');
  assert.equal((await e.list()).find((x) => x.id === id).reimbursed_on, null);
  await e.reimbursed({ ...back, ids: [id] });
  assert.equal((await e.list()).find((x) => x.id === id).reimbursed_on, '2026-12-30'); ok('marked paid back, and still listed');
  await refuses(() => e.reimbursed({ ...back, ids: [id] }), 'not_open', 'never paid back twice');
  await pg.query(`DELETE FROM engine_pay_expenses WHERE vendor = 'Acme'`);
  console.log(`\n${n} checks passed (with database)`);
  process.exit(0);
})().catch((x) => { console.error(x); process.exit(1); });
