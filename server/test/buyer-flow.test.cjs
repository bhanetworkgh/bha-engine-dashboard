/**
 * The Engine Surfaces Contract (2026-10-18), against a real local database.
 *
 *   - a stage move, a close and a reopen each write one vfarm_flow_* event, dated, naming the lead
 *     by its buyer_intake_id and never by the person's name;
 *   - the proposal's Accept writes the 3 -> 4 move as an event too, with actor "buyer";
 *   - read_buyer_flow answers position, payment state and mode, and returns no name, email,
 *     organisation or answer anywhere in its JSON;
 *   - the tool is in North Star's, Research Twin's, Bays' and Genie's scopes, with read_sop.
 *
 * Run with:  npm run test:buyer-flow   (needs a LOCAL DATABASE_URL)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('test:buyer-flow writes rows, so it only runs against a local DATABASE_URL.');
  process.exit(1);
}
process.env.INTAKE2_LINK_SECRET = process.env.INTAKE2_LINK_SECRET || 'test-secret-buyer-flow';
process.env.SLACK_API_URL = process.env.SLACK_API_URL || 'http://127.0.0.1:9/';
let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));

(async () => {
  const req = (m) => require(path.join(DIST, 'server/src', m));
  const { migrate } = req('migrations.js');
  const { query } = req('pg.js');
  const ea = req('earlyAccess.js');
  const prop = req('proposal.js');
  const { readBuyerFlow } = req('mcp/buyerFlowTools.js');
  await migrate();

  const T = Date.now();
  const BUYER = `VFBUYER-BFTEST-${T}`;
  const clean = async () => {
    await query(`DELETE FROM engine_events WHERE subject_id LIKE 'VFBUYER-BFTEST-%'`);
    await query(`DELETE FROM engine_pilot_streams WHERE buyer_intake_id LIKE 'VFBUYER-BFTEST-%'`);
    await query(`DELETE FROM engine_vfarm_leads WHERE form_a->>'buyer_intake_id' LIKE 'VFBUYER-BFTEST-%'`);
  };
  await clean();
  const id = (
    await query(`INSERT INTO engine_vfarm_leads (full_name, email, organization_name, source_surface, source_campaign, source_page, utm_source, utm_medium, utm_campaign, form_a, stage) VALUES ('Zed Secretname', 'zed.secret@bhanetwork.org', 'Hidden Orchard', 'website', 'vfarm_flagship_1031', '/vfarm', 'linkedin', 'social', 'MTP-TEST', $1::jsonb, 1) RETURNING id::text AS id`, [
      JSON.stringify({ buyer_intake_id: BUYER, answers: { 'Full name': 'Zed Secretname', 'Early Access lane': 'Household', 'What would you like vFarm to help you accomplish?': 'Grow greens' } }),
    ])
  ).rows[0].id;
  const events = async () => (await query(`SELECT event_type, actor, detail FROM engine_events WHERE subject_id = $1 AND event_type LIKE 'vfarm_flow_%' ORDER BY id`, [BUYER])).rows;

  await ea.moveStage({ id }, 2, 'Destiny', 'cleared by Jason', 'page');
  let ev = await events();
  assert.equal(ev.length, 1);
  assert.equal(ev[0].event_type, 'vfarm_flow_stage_moved');
  assert.deepEqual([ev[0].detail.from_stage, ev[0].detail.to_stage, ev[0].detail.via, ev[0].detail.lead_id], [1, 2, 'page', id]);
  ok('a stage move writes one vfarm_flow_stage_moved event naming the buyer id');

  await assert.rejects(ea.moveStage({ id }, 3, 'Destiny', null, 'page'));
  assert.equal((await events()).length, 1);
  ok('a refused move writes no event');

  await ea.close(id, 'timing', null, 'Destiny');
  await ea.reopen(id, 'Destiny');
  ev = await events();
  assert.deepEqual(ev.map((e) => e.event_type), ['vfarm_flow_stage_moved', 'vfarm_flow_closed', 'vfarm_flow_reopened']);
  assert.equal(ev[1].detail.closed_reason, 'timing');
  ok('close and reopen each write one event');

  await query(`UPDATE engine_vfarm_leads SET intake_2_completed_at = now() WHERE id::text = $1`, [id]);
  await ea.moveStage({ id }, 3, 'Destiny', 'five checks cleared', 'page');
  const made = await prop.create(id, { setup_name: 'One rack', summary: 'A single rack for the room described.', inclusions: ['Rack'], price_amount: 450000, currency: 'usd', timeline: null }, 'Destiny');
  await prop.act(made.proposal.link.split('/proposal/')[1], 'accept', null);
  ev = await events();
  const last = ev[ev.length - 1];
  assert.equal(last.event_type, 'vfarm_flow_stage_moved');
  assert.deepEqual([last.detail.from_stage, last.detail.to_stage, last.actor, last.detail.via], [3, 4, 'buyer', 'buyer']);
  assert.ok(!JSON.stringify(ev).includes('Secretname'), "no event carries the buyer's name");
  ok("the buyer's Accept writes the 3 -> 4 move, actor buyer, with no name");

  await query(`UPDATE engine_vfarm_leads SET stripe_payment = $2::jsonb WHERE id::text = $1`, [id, JSON.stringify({ state: 'paid', mode: 'test', amount: 100, currency: 'usd', paid_at: new Date().toISOString(), updated_at: new Date().toISOString() })]);
  const out = await readBuyerFlow.handler({ buyer_intake_id: BUYER }, { access: 'read' });
  assert.equal(out.ok, true);
  assert.equal(out.leads.length, 1);
  const l = out.leads[0];
  assert.deepEqual([l.stage, l.position, l.payment.state, l.payment.mode, l.proposal.test], [4, 'agreement', 'paid', 'test', true]);
  assert.ok(out.counts.payments.paid_test >= 1);
  assert.deepEqual([l.payment.amount, l.payment.amount_minor_units, l.payment.amount_text], [100, 100, '1.00 USD']);
  assert.ok(out.notes.some((n) => /smallest unit/.test(n)));
  assert.equal(l.team_test, true, 'a lead on an @bhanetwork.org address is a team test');
  const text = JSON.stringify(out);
  for (const s of ['Secretname', 'zed.secret', 'Hidden Orchard', 'Full name', 'One rack', 'Grow greens']) assert.ok(!text.includes(s), `read_buyer_flow leaked "${s}"`);
  assert.deepEqual([l.source_surface, l.source_page, l.lane, l.utm], ['website', '/vfarm', 'Household', { source: 'linkedin', medium: 'social', campaign: 'MTP-TEST' }]);
  ok('read_buyer_flow carries the lane choice, the surface, the page and the tracking tags, and no free-text answer');
  assert.ok(out.rules.length >= 5);
  ok('read_buyer_flow answers stage, position, payment and mode (100 cents read as 1.00 USD), and no personal field');

  // W7H3 (24 Dec 2026): the pilot label and the produce split, set and read on the lead.
  const { editVfarmLeadTool } = req('mcp/leadMoveTools.js');
  const DESTINY = 'U0AEW3TBYH1';
  const split = (over = {}, deps = { access: 'write' }) => editVfarmLeadTool.handler({ action: 'set_produce_split', lead: BUYER, requester_user_id: DESTINY, reason: 'agreed with Jason', waterfall_pct: 65, buyer_pct: 35, source: 'https://example.slack.com/archives/C1/p1', ...over }, deps);
  assert.deepEqual([l.pilot, l.produce_split], [null, null]);
  assert.equal((await split()).reason, 'no_pilot_label');
  await req('pilotStream.js').setFlag(BUYER, { flag: 'P2', reason: 'second pilot', by: DESTINY, test_run: true, first_due: new Date(T + 40 * 86400000).toISOString() });
  assert.equal((await split({ buyer_pct: 30 })).reason, 'not_100');
  assert.equal((await split({ waterfall_pct: '65' })).reason, 'bad_split');
  assert.equal((await split({ source: 'Jason said so' })).reason, 'source_required');
  assert.equal((await split({ requester_user_id: 'U0SOMEONE' })).reason, 'not_permitted');
  assert.equal((await split({}, { access: 'write', agent: 'genie' })).reason, 'not_permitted');
  assert.equal((await split({ dry_run: true })).dry_run, true);
  const readLead = async () => (await readBuyerFlow.handler({ buyer_intake_id: BUYER }, { access: 'read' })).leads[0];
  assert.equal((await readLead()).produce_split, null, 'refusals and a dry run write nothing');
  assert.equal((await split()).set, true);
  const two = await readLead();
  assert.deepEqual([two.pilot.label, two.produce_split.waterfall_pct, two.produce_split.buyer_pct, two.produce_split.set_by, two.stage], ['P2', 65, 35, DESTINY, 4]);
  const page = (await ea.leads()).leads.find((x) => x.id === id);
  assert.deepEqual([page.pilot_flag, page.produce_split.waterfall_pct], ['P2', 65]);
  await split({ waterfall_pct: 60, buyer_pct: 40, reason: 'changed' });
  const se = (await query(`SELECT detail FROM engine_events WHERE subject_id = $1 AND event_type = 'pilot_produce_split_set' ORDER BY id`, [BUYER])).rows;
  assert.deepEqual([se.length, se[0].detail.before, se[1].detail.before.waterfall_pct], [2, null, 65]);
  await assert.rejects(query(`UPDATE engine_vfarm_leads SET produce_buyer_pct = 10 WHERE id::text = $1`, [id]), /produce_split_whole/);
  await assert.rejects(query(`UPDATE engine_vfarm_leads SET produce_buyer_pct = NULL WHERE id::text = $1`, [id]), /produce_split_whole/);
  ok('the pilot label and the produce split are fields on the lead: set by Jason or Destiny, making 100, read back, history kept');

  const bad = await readBuyerFlow.handler({ position: 'paying' }, { access: 'read' });
  assert.equal(bad.reason, 'unknown_position');
  const all = await readBuyerFlow.handler({}, { access: 'read' });
  assert.ok(all.counts.total >= 1 && typeof all.counts.by_position.agreement === 'number');
  assert.ok(all.counts.by_surface.website.all >= 1 && all.counts.by_surface.website.open <= all.counts.by_surface.website.all);
  ok('an unknown position is refused by name; no arguments gives counts');

  const idx = fs.readFileSync(path.join(__dirname, '../src/mcp/index.ts'), 'utf8');
  for (const agent of ['north_star', 'research_twin', 'bays', 'genie']) {
    let block = idx.slice(idx.indexOf(`agent: '${agent}'`)).split(/\n\s*\},\n\s*\{/)[0];
    // Bays' scope is the BAYS_TOOLS set, which Genie's also spreads (since 20 Nov 2026).
    if (/BAYS_TOOLS/.test(block)) block += idx.slice(idx.indexOf('const BAYS_TOOLS'), idx.indexOf(']);', idx.indexOf('const BAYS_TOOLS')));
    assert.ok(block.includes("'read_buyer_flow'"), `${agent} has read_buyer_flow`);
    assert.ok(block.includes("'read_sop'"), `${agent} has read_sop`);
  }
  ok('read_buyer_flow and read_sop are in all four agent scopes');

  await clean();
  console.log(`\n${passed} checks passed`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
