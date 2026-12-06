// Media Rule-1 (1 Dec 2026, LOOP-1796067259184-3ZUZ, Jason 30 Nov in C0AFPJ5S1C1 1794599763.338649):
// "no draft says a farm is live without Twin evidence". A draft that calls a farm or rack live, monitored, or past
// Stage 1 is a target until the Monitoring Twin's records back it, wording never clears it, and a record that cannot
// be read is not evidence. Runs the real claim check, card check and settle code from server-dist.
const assert = require('node:assert');
const path = require('node:path');
// A database that refuses at once, so the gate's own "cannot be read counts as not passed" path runs for real.
process.env.DATABASE_URL = 'postgresql://nobody@127.0.0.1:1/none';
const dist = path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src');
const m = require(path.join(dist, 'mediaPosts.js'));

let n = 0;
const ok = async (name, fn) => {
  await fn();
  n++;
  console.log('ok', name);
};
const rules = (r) => r.findings.map((f) => f.rule);
const gate = (cleared, missing = []) => ({ cleared, checks: [], missing, read_at: 'now' });

(async () => {
  await ok('a farm or rack said to be live is a farm_live target', () => {
    for (const t of ['Our farm is live.', 'The rack is now online in Utica.', 'vFarm is up and running.', 'Our first cabinet is operational.', 'Meet our live farm in Coimbatore.', 'The racks are in production.']) {
      const r = m.claimCheck(t);
      assert.equal(r.status, 'target', t);
      assert.ok(rules(r).includes('farm_live'), t);
    }
  });
  await ok('monitoring claims are farm_monitored targets', () => {
    for (const t of ['The rack is monitored 24/7.', 'Every tray is watched by the rover.', 'Our rover patrols the rack every hour.', 'Real-time monitoring catches every fault.', 'The Monitoring Twin watches every sensor.']) {
      const r = m.claimCheck(t);
      assert.equal(r.status, 'target', t);
      assert.ok(rules(r).includes('farm_monitored'), t);
    }
  });
  await ok('saying Stage 1 has passed is a stage1_passed target', () => {
    for (const t of ['Stage 1 has passed.', 'We passed Stage 1 last week.', 'Stage one is complete.']) {
      const r = m.claimCheck(t);
      assert.equal(r.status, 'target', t);
      assert.ok(rules(r).includes('stage1_passed'), t);
    }
  });
  await ok('the aim said in the same sentence is not a claim', () => {
    for (const t of ["We're building toward a live farm you never have to babysit.", 'The rack is not yet live.', 'Once Stage 1 passes, the rack will be monitored 24/7.', "That's the goal: a farm that is live from day one.", 'The fix in progress: smoothing the climate check over a window, and tightening the band before we call Stage 1 done.', "We won't say it until we can call Stage 1 complete."]) {
      assert.equal(m.claimCheck(t).findings.filter((f) => m.isFarmRule(f.rule)).length, 0, t);
    }
  });
  await ok('"in Stage 1" framing that clears a reliability target does not clear a farm state claim', () => {
    const r = m.claimCheck('The rack is live in Stage 1.');
    assert.ok(rules(r).includes('farm_live'));
    assert.equal(r.status, 'target');
  });
  await ok('Monday\'s live copy stays clean (Stage 1 on one rack, what we are building)', () => {
    assert.equal(m.claimCheck("We're building vFarm toward a grab-and-go appliance, and we're in Stage 1 on one rack.").status, 'clean');
    assert.equal(m.claimCheck('The monitoring twin learns from every hiccup.').status, 'clean');
  });
  await ok('a framed card keeps its farm state finding (another line cannot clear it)', () => {
    const card = { kicker: 'vFarm', headline: 'The rack is live.', sub: "We're testing that in Stage 1.", foot: 'Join vFarm Early Access' };
    const r = m.cardClaimCheck(card);
    assert.equal(r.status, 'target');
    assert.ok(rules(r).includes('farm_live'));
    // and through the platform check, marked [card]
    const p = m.postClaimCheck(card, 'Here is what we are building.');
    assert.ok(p.findings.some((f) => f.rule === 'farm_live' && f.text.startsWith('[card]')));
  });
  await ok('settled on the farm gate, not the reliability gate', () => {
    const findings = m.claimCheck('Our farm is live. No surprises.').findings;
    // reliability cleared, farm not: the farm claim stays a target and names the twin's missing evidence
    const a = m.settleTarget(findings, gate(true), gate(false, ['the Monitoring Twin reads no real device LIVE']));
    assert.equal(a.status, 'target');
    const farm = a.findings.find((f) => f.rule === 'farm_live');
    assert.equal(farm.status, 'target');
    assert.match(farm.why, /reads no real device LIVE/);
    assert.equal(a.findings.find((f) => f.rule === 'no_surprises').status, 'flagged');
    // the twin backs it: flagged for Jason, never clean
    const b = m.settleTarget(findings, gate(false, ['no real Stage 1 record has passed']), gate(true));
    assert.equal(b.findings.find((f) => f.rule === 'farm_live').status, 'flagged');
    assert.match(b.findings.find((f) => f.rule === 'farm_live').why, /Monitoring Twin evidence clears it/);
  });
  await ok('no farm gate given means not backed', () => {
    const r = m.settleTarget(m.claimCheck('Our farm is live.').findings, gate(true));
    assert.equal(r.status, 'target');
    assert.match(r.findings[0].why, /Monitoring Twin evidence was not read/);
  });
  await ok('the real farm gate, when its records cannot be read, does not clear (every check named)', async () => {
    const g = await Promise.race([m.farmStateGate(), new Promise((_, rej) => setTimeout(() => rej(new Error('farmStateGate hung')), 15000))]);
    assert.equal(g.cleared, false);
    assert.deepEqual(g.checks.map((c) => c.check), ['stage1_record', 'twin_live_device', 'twin_no_open_incident']);
    assert.ok(g.checks.every((c) => c.passed === false && /could not be read/.test(c.detail)));
    const s = await m.settleClaims(m.claimCheck('Our farm is live.').findings);
    assert.equal(s.status, 'target');
    assert.ok(s.farm_gate && s.farm_gate.cleared === false);
    assert.equal(s.gate, undefined, 'a farm-only draft does not read the reliability gate');
  });
  console.log(`media-farm-state: ${n} ok`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
