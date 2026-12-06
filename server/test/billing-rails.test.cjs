/**
 * Billing rails (6 Dec 2026, Destiny; LOOP-1796468670117-GG96). The rail read off each registry row, the
 * SOP verdict, and the proposals, from rows shaped like the live System Registry. Pure: no database, no network.
 *
 * Run with:  npm run test:billing-rails
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const br = require(path.join(DIST, 'server/src/billingRails'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

assert.equal(br.railOf('Mercury card'), 'bha_card');
assert.equal(br.railOf('Mercury card ending 6670'), 'bha_card');
assert.equal(br.railOf('Company card ending 6670'), 'bha_card');
assert.equal(br.railOf('Mastercard 6670 (Jason)'), 'bha_card');
ok('the Mercury card, named any of the ways the registry names it, is a BHA rail');
assert.equal(br.railOf("Jegan's personal Visa (temporary); moving to Mercury card"), 'moving');
assert.equal(br.railOf('Cash App card (Jason), moving to the Mercury card'), 'moving');
ok('a card on its way to Mercury is moving, not compliant yet');
assert.equal(br.railOf('Visa 6967 (Destiny)'), 'personal');
assert.equal(br.railOf(null), 'unknown');
assert.equal(br.railOf('  '), 'unknown');
ok('a personal card is personal, and an empty paid_with is unknown, never guessed');

const row = (id, o) => ({ id, name: o.name || id, created_at: '', updated_at: '', deleted_at: null, status: 'active', cost_currency: 'USD', ...o });
const services = [
  row('aws', { name: 'AWS', category: 'hosting', cost_amount: 220, billing_cycle: 'monthly', renewal_date: '2027-01-01', paid_with: "Jegan's personal Visa (temporary); moving to Mercury card" }),
  row('claude-team', { category: 'ai', cost_amount: 150, billing_cycle: 'monthly', renewal_date: '2026-12-10', paid_with: 'Cash App card (Jason), moving to the Mercury card' }),
  row('render', { category: 'hosting', cost_amount: 104.6, billing_cycle: 'monthly', renewal_date: '2027-01-01', paid_with: 'Mercury card ending 6670' }),
  row('openrouter', { category: 'ai', cost_amount: null, paid_with: 'Mercury card' }),
  row('twilio', { name: 'Twilio', category: 'comms', cost_amount: null, paid_with: 'Mercury card' }),
  row('anthropic-api', { category: 'ai', cost_amount: null, paid_with: null }),
  row('loom', { category: 'comms', cost_amount: null, paid_with: null }),
  row('airtable', { category: 'data', status: 'retired', paid_with: null }),
];
const bal = {
  ok: true, checked_at: '2026-12-06T14:00:00Z', summary: '',
  openrouter: { service: 'openrouter', status: 'ok', remaining_usd: 50.95, floor_usd: 15, currency: 'USD', detail: null },
  twilio: { service: 'twilio', status: 'low', remaining_usd: 4.63, floor_usd: 10, currency: 'USD', detail: null },
};
const j = br.judge(services, bal, '2026-12-06');

assert.ok(!j.rows.find((r) => r.id === 'airtable'));
ok('a retired service is left out');
const by = Object.fromEntries(j.rows.map((r) => [r.id, r]));
assert.equal(by.render.compliant, true);
assert.equal(by.aws.compliant, false);
assert.equal(by.loom.core, false);
assert.equal(by.loom.compliant, true);
assert.equal(by.loom.proposal, null);
ok('core services on a BHA card comply; a core service on any other rail does not; a non-core one is not judged');

assert.equal(by.twilio.urgency, 'now');
assert.match(by.twilio.proposal, /Top up Twilio on the Mercury card: \$4\.63 is under the \$10 floor/);
assert.equal(by.openrouter.urgency, 'tidy');
assert.match(by.openrouter.proposal, /Add openrouter's cost and billing cycle/);
ok('a balance under its floor is a top-up now; a balance above it is not');
assert.equal(by['claude-team'].urgency, 'now');
assert.equal(by.aws.urgency, 'before_renewal');
assert.match(by.aws.proposal, /Move AWS from .* to the Mercury card before it renews on 2027-01-01/);
ok('a personal or temporary card renewing within 7 days is now; further out it is before renewal');
assert.equal(by['anthropic-api'].urgency, 'tidy');
assert.match(by['anthropic-api'].proposal, /Record which card pays/);
ok('a core service with no card recorded asks for the card, never assumes one');

assert.deepEqual(j.proposals.map((p) => p.urgency).slice(0, 2), ['now', 'now']);
assert.equal(j.proposals[j.proposals.length - 1].urgency, 'tidy');
ok('proposals come most urgent first');
assert.deepEqual(j.run_rate, [{ currency: 'USD', monthly: 474.6, services: 3 }]);
assert.match(j.run_rate_gaps, /carry no cost, core among them: openrouter, Twilio, anthropic-api/);
ok('the run rate counts priced monthly rows only and names the core ones it leaves out');

const blind = br.judge(services, { ...bal, twilio: { ...bal.twilio, status: 'unreadable', remaining_usd: null } }, '2026-12-06');
assert.match(blind.rows.find((r) => r.id === 'twilio').proposal, /could not be read/);
ok('a balance that could not be read is said as such, never guessed');

console.log(`billing rails: ${n} passed`);
