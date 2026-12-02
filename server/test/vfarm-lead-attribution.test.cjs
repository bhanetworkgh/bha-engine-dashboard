/**
 * vFarm lead attribution (10 Nov 2026, Destiny — Jason's paid-test gate: "UTM/basic attribution in
 * place"). The /vfarm form's utm_* tags reach the dashboard from the website intake and land on
 * the lead, whichever arrives first. In process against a local database:
 *   1. tags posted before the lead are copied when Hardik's tracker posts the lead;
 *   2. tags posted after the lead are copied onto it at once;
 *   3. a lead that already has a source keeps it (a second link never overwrites the first);
 *   4. a signup with no tags changes nothing, and is still kept as a fact;
 *   5. a bad email is refused;
 *   6. (30 Nov 2026) every lead gets one arrival label, from the browser's report or its tags,
 *      whichever arrives first, written once; a site that sent none reads not_recorded.
 *
 * Run with:  npm run test:vfarm-lead-attribution   (needs a LOCAL DATABASE_URL)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('test:vfarm-lead-attribution writes rows, so it only runs against a local DATABASE_URL (localhost or 127.0.0.1).');
  process.exit(1);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const req = (m) => require(path.join(DIST, 'server/src', m));

(async () => {
  const { migrate } = req('migrations.js');
  const { query } = req('pg.js');
  const early = req('earlyAccess.js');
  await migrate();
  let passed = 0;
  const ok = (name) => (passed++, console.log(`  ok  ${name}`));
  const t = Date.now();
  const e1 = `attr-a-${t}@example.org`, e2 = `attr-b-${t}@example.org`, e3 = `attr-c-${t}@example.org`;
  const e4 = `attr-d-${t}@example.org`, e5 = `attr-e-${t}@example.org`;
  const cleanup = [];
  const lead = (email, buyer) => early.storeFormA({ name: 'Pat', email, buyer_intake_id: buyer, answers: { 'Email address': email } });
  const tags = { utm_source: 'tiktok', utm_medium: 'paid', utm_campaign: 'tomatoes_paid_p1', utm_content: 'v1' };
  const row = async (email) => (await query(`SELECT utm_source, utm_medium, utm_campaign, source_page, form_a FROM engine_vfarm_leads WHERE email = $1`, [email])).rows[0];
  try {
    let w = await early.storeAttribution(early.readAttribution({ email: e1.toUpperCase(), utm: tags, page: '/vfarm' }));
    assert.equal(w.applied_to, null);
    await lead(e1, `VFBUYER-ATTR-${t}-A`);
    let r = await row(e1);
    assert.deepEqual([r.utm_source, r.utm_medium, r.utm_campaign, r.source_page], ['tiktok', 'paid', 'tomatoes_paid_p1', '/vfarm']);
    assert.equal(r.form_a.utm.utm_content, 'v1');
    ok('tags that arrive before the lead are copied when the lead is posted');

    await lead(e2, `VFBUYER-ATTR-${t}-B`);
    w = await early.storeAttribution(early.readAttribution({ email: e2, utm: { ...tags, utm_source: 'instagram' } }));
    assert.ok(w.applied_to);
    r = await row(e2);
    assert.equal(r.utm_source, 'instagram');
    ok('tags that arrive after the lead are copied onto it at once');

    await early.storeAttribution(early.readAttribution({ email: e2, utm: { utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'x' } }));
    r = await row(e2);
    assert.equal(r.utm_source, 'instagram');
    ok('a lead that already has a source keeps it');

    w = await early.storeAttribution(early.readAttribution({ email: e3, utm: {} }));
    await lead(e3, `VFBUYER-ATTR-${t}-C`);
    r = await row(e3);
    assert.equal(r.utm_source ?? '', '');
    assert.equal(w.utm_keys.length, 0);
    const kept = (await query(`SELECT count(*)::int n FROM engine_vfarm_lead_attribution WHERE email = $1`, [e3])).rows[0].n;
    assert.equal(kept, 1);
    ok('a signup with no tags changes nothing on the lead, and the visit is still kept');

    assert.throws(() => early.readAttribution({ email: 'not-an-email', utm: tags }), /email is required/);
    ok('a bad email is refused');

    const lab = async (email) => (await query(`SELECT source_channel, arrival FROM engine_vfarm_leads WHERE email = $1`, [email])).rows[0];
    r = await lab(e1);
    assert.equal(r.arrival.label, 'tagged:tiktok');
    assert.equal(r.source_channel, 'tagged:tiktok');
    ok('a tagged signup is labelled by its tags');

    w = await early.storeAttribution(early.readAttribution({ email: e4, utm: {}, page: '/vfarm', arrival: { referrer: 'www.linkedin.com', referrer_kind: 'external', landing_page: '/vfarm' } }));
    assert.equal(w.label, 'social:linkedin');
    assert.equal(w.label_applied_to, null);
    await lead(e4, `VFBUYER-ATTR-${t}-D`);
    r = await lab(e4);
    assert.equal(r.source_channel, 'social:linkedin');
    assert.deepEqual([r.arrival.referrer, r.arrival.referrer_kind, r.arrival.landing_page], ['www.linkedin.com', 'external', '/vfarm']);
    ok('an untagged signup is labelled by where the browser said it came from, when the lead lands after it');

    await lead(e5, `VFBUYER-ATTR-${t}-E`);
    w = await early.storeAttribution(early.readAttribution({ email: e5, utm: {}, arrival: { referrer: '', referrer_kind: 'none', landing_page: '/' } }));
    assert.ok(w.label_applied_to);
    r = await lab(e5);
    assert.equal(r.source_channel, 'direct');
    await early.storeAttribution(early.readAttribution({ email: e5, utm: {}, arrival: { referrer: 'www.google.com', referrer_kind: 'external', landing_page: '/' } }));
    r = await lab(e5);
    assert.equal(r.source_channel, 'direct');
    ok('a lead that lands first is labelled at once, and a later visit never relabels it');

    r = await lab(e3);
    assert.equal(r.arrival.label, 'not_recorded');
    assert.equal(r.source_channel, 'not_recorded');
    ok('a signup whose site sent no arrival reads not_recorded, never direct');
    const e6 = `attr-f-${t}@example.org`;
    const w6 = await early.storeFormA({ name: 'Pat', email: e6, buyer_intake_id: `VFBUYER-ATTR-${t}-F`, source_surface: 'website', answers: { 'Full name': 'Pat', 'Email address': e6, 'Early Access lane': 'Household', 'What would you like vFarm to help you accomplish?': 'greens' } });
    // A website lead is asked four questions, so four answers is complete (2 Dec 2026).
    assert.deepEqual([w6.missing_questions, w6.unexpected_questions], [[], []]);
    await early.storeAttribution(early.readAttribution({ email: e6, utm: tags, page: '/vfarm' }));
    r = (await query(`SELECT source_surface, organization_name, utm_source, source_page, form_a FROM engine_vfarm_leads WHERE email = $1`, [e6])).rows[0];
    assert.deepEqual([r.source_surface, r.organization_name, r.utm_source, r.source_page], ['website', null, 'tiktok', '/vfarm']);
    assert.equal(r.form_a.answers['Early Access lane'], 'Household');
    assert.equal(early.leadSurface('anything else'), 'form_a');
    ok('a four-field website signup is stored with no organisation, its lane, source website and its tags');
    cleanup.push(e6);
    console.log(`\n${passed} passed`);
  } finally {
    await query(`DELETE FROM engine_events WHERE subject_id LIKE $1`, [`VFBUYER-ATTR-${t}%`]);
    await query(`DELETE FROM engine_vfarm_leads WHERE email = ANY($1)`, [[e1, e2, e3, e4, e5, ...cleanup]]);
    await query(`DELETE FROM engine_vfarm_lead_attribution WHERE email = ANY($1)`, [[e1, e2, e3, e4, e5, ...cleanup]]);
    process.exit(process.exitCode ?? 0);
  }
})().catch((e) => { console.error(e); process.exit(1); });
