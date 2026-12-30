/**
 * The Pilot Resonance Stream (22 Dec 2026, LOOP-1797968639395-JCXX), against a local database with n8n, BHARAG and
 * Slack stood in. Run with: npm run test:pilot-stream
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '')) {
  console.error('test:pilot-stream writes rows, so it only runs against a local DATABASE_URL.');
  process.exit(1);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const st = { updates: [], notes: [], mails: [], failMail: false, posts: [], failDm: false, incidents: [] };
const srv = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const send = (code, o) => (res.writeHead(code, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)));
    const url = req.url.split('?')[0];
    if (url === '/webhook/vfarm-intake2-invite') {
      st.mails.push(JSON.parse(raw));
      return st.failMail ? send(500, { ok: false, error: 'Gmail refused' }) : send(200, { ok: true, gmail_message_id: `msg-${st.mails.length}` });
    }
    if (url === '/incidents') {
      st.incidents.push(JSON.parse(raw));
      return send(200, { incident: { id: `inc-${st.incidents.length}` } });
    }
    if (url === '/chat.postMessage') {
      const b = JSON.parse(raw);
      if (st.failDm && b.channel.startsWith('U')) return send(200, { ok: false, error: 'ratelimited' });
      st.posts.push(b);
      return send(200, { ok: true, channel: b.channel, ts: `179800000${st.posts.length}.000100` });
    }
    if (url === '/views.open') return send(200, JSON.parse(raw).trigger_id === 'late' ? { ok: false, error: 'expired_trigger_id' } : { ok: true });
    if (url === '/chat.update') st.updates.push(JSON.parse(raw));
    if (url === '/chat.postEphemeral') st.notes.push(JSON.parse(raw));
    send(200, { ok: true, permalink: 'https://slack.example/p1' });
  });
});

(async () => {
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  const base = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { N8N_API_URL: `${base}/api/v1`, DASHBOARD_INBOUND_KEY: 'k', INTAKE2_LINK_SECRET: 'test-secret-pilot', PUBLIC_DASHBOARD_URL: 'https://dash.test', SLACK_API_URL: base, SLACK_BAYS_BOT_TOKEN: 'xoxb-bays', BHARAG_API_URL: base, BHARAG_BASE_URL: base, BHARAG_BAYS_INCIDENTS: 'b' });
  delete process.env.BHA_POSTAL_ADDRESS;
  const req = (m) => require(path.join(DIST, 'server/src', m));
  await req('migrations.js').migrate();
  const { query } = req('pg.js');
  const p = req('pilotStream.js');
  const approvals = req('approvals.js');
  const tools = req('mcp/pilotStreamTools.js');
  let passed = 0;
  const ok = (n) => (passed++, console.log(`  ok  ${n}`));
  const DAY = 86_400_000;
  const T = Date.now().toString(36).toUpperCase();
  const SAFE = { change: 'We have started mapping the parts for a US version of the NFT greens rack you picked.', why: 'It means the rack you chose is being worked out with parts that can be bought in the US.', next: 'finishing that parts map and checking each part against the design.' };

  /* words */
  assert.deepEqual(p.heldFindings(Object.values(SAFE).join('\n')), []);
  for (const [t, rule] of [['The soil safety stop is on.', 'soil_rule'], ['Your rack is monitored.', 'monitored'], ['Call vFarm Assist.', 'assist'], ['It is available for $400.', 'offer'], ['It ships by March 3.', 'date_or_promise'], ['Your pilot is now running.', 'pilot_running'], ['On our test rack a pump stopped.', 'test_rack']])
    assert.ok(p.heldFindings(t).some((f) => f.rule === rule), `${rule}: ${t}`);
  ok('Jason\'s safe line passes; soil, monitored, Assist, offer, date, running-pilot and test-rack lines are held');
  assert.equal(p.linkProblem('https://www.linkedin.com/feed/update/urn:li:share:1/'), null);
  for (const l of ['https://dashboard.bhanetwork.org/x', 'https://bhanetwork.org/vfarm?utm_source=x', 'http://x.com/a', 'nope', 'https://linkedin.com.evil.io/a']) assert.ok(p.linkProblem(l), l);
  ok('an internal, tagged, plain-http or lookalike link is refused');

  /* rows */
  const lead = async (tag, email, intake = true) => {
    const buyer = `VFBUYER-FORMA-P${tag}${T}`;
    const id = (await query(`INSERT INTO engine_vfarm_leads (full_name, email, organization_name, source_surface, form_a, intake_2_completed_at) VALUES ('Ada Buyer', $1, 'Org', 'form_a', $2::jsonb, $3) RETURNING id`, [email, JSON.stringify({ buyer_intake_id: buyer }), intake ? new Date() : null])).rows[0].id;
    return { buyer, id };
  };
  const EV = `EV-${Date.now()}-AAAA`;
  const EVT = `EV-${Date.now()}-BBBB`;
  const LOOP = `LOOP-${Date.now()}-PILT`;
  await query(`INSERT INTO engine_loops (natural_id, builder_id, table_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', 't', '{}'::jsonb, 'engine', now(), now())`, [LOOP]);
  for (const [id, test] of [[EV, false], [EVT, true]])
    await query(`INSERT INTO engine_evidence (evidence_id, name, version, title, proves, author_id, saved_by, via, source_kind, file_name, content_type, file_size, file_sha256, file_bytes, text, text_chars, text_sha256, test) VALUES ($1, $2, 1, 't', 'proves a thing', 'U', 'U', 'test', 'text', 'f', 'text/plain', 1, $1, 'x', 'x', 1, 'x', $3)`, [id, `pilot-${id.toLowerCase()}`, test]);
  const post = async (n, text, url = `https://www.linkedin.com/feed/update/${n}/`, occasion = 'build_update') => {
    const id = `MTP-${Date.now()}-${n}`;
    await query(`INSERT INTO engine_media_posts (post_id, run_date, occasion, status, platforms, claim_check_status, drafted_by, created_at) VALUES ($1, now(), $3, 'posted', $2::jsonb, 'clean', 'test', now() + interval '1 day')`, [id, JSON.stringify({ linkedin: { text, thread: [], decision: 'approved', posted_url: url } }), occasion]);
    return id;
  };
  const good = await post('GOOD', 'Fresh produce prices rose again this month.');
  const weekend = await post('WKND', 'Picture vFarm in an office.', undefined, 'weekend');
  const tagged = await post('TAGD', 'A valve closed on time. https://bhanetwork.org/vfarm?utm_source=linkedin&utm_campaign=MTP-1');
  const rack = await post('RACK', 'On our test rack the pump stopped on purpose.');

  const real = await lead('R', `buyer${T}@example.org`);
  const team = await lead('T', `test${T}@bhanetwork.org`);
  const early = await lead('E', `early${T}@example.org`, false);
  const rejects = (f, reason) => assert.rejects(f, (e) => e.reason === reason);

  /* flag and enrolment */
  await rejects(() => p.setFlag(real.buyer, { flag: 'P1', reason: 'first pilot', by: 'U0SOMEONE' }), 'not_permitted');
  await rejects(() => p.setFlag(real.buyer, { flag: 'P9', reason: 'first pilot', by: p.JASON }), 'flag');
  await rejects(() => p.setFlag(team.buyer, { flag: 'P1', reason: 'dry run', by: p.DESTINY }), 'team_test');
  await rejects(() => p.setFlag(real.buyer, { flag: 'P1', reason: 'dry run', by: p.DESTINY, test_run: true }), 'real_buyer');
  assert.equal(await p.setFlag(early.buyer, { flag: 'EARLY_BUYER', reason: 'asked to follow along', by: p.JASON }), null);
  await p.enrol();
  assert.equal(await p.streamFor(real.buyer), null);
  ok('no flag or no Form 2 means no stream; only Jason or Destiny flag; a team lead joins only as a dry run');
  const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();
  const s0 = await p.setFlag(real.buyer, { flag: 'P1', reason: 'first pilot', by: p.DESTINY, first_due: inDays(1) });
  assert.equal(s0.status, 'active');
  assert.equal(s0.test, false);
  await query(`UPDATE engine_vfarm_leads SET intake_2_completed_at = now() WHERE id = $1`, [early.id]);
  assert.ok((await p.enrol()).includes(early.buyer));
  assert.deepEqual(await p.enrol(), []);
  assert.equal(st.posts.filter((x) => x.text.includes(early.buyer) && /is in the pilot update stream/.test(x.text)).length, 1);
  await p.clearFlag(early.buyer, p.JASON, 'done');
  assert.equal((await p.streamFor(early.buyer)).status, 'stopped');
  ok('a flagged lead with Form 2 in is enrolled once; clearing the flag stops the stream');

  /* consent and the page */
  assert.match((await p.draft(real.buyer)).message, /yes to these emails is not on record.*BHA_POSTAL_ADDRESS/);
  await p.sweep();
  await p.sweep();
  assert.equal(st.posts.filter((x) => x.channel === p.DESTINY && x.text.includes(real.buyer)).length, 1);
  ok('inside two days with something missing: no draft, and Destiny is told once');
  const token = p.tokenFor(real.buyer);
  assert.equal(await p.page('x'.repeat(43)), null);
  assert.match(await p.page(token), /Would you like progress updates/);
  assert.equal((await p.consentOf(String(real.id), `buyer${T}@example.org`)).state, 'none');
  await p.act(token, 'yes', 'WhatsApp');
  assert.equal((await p.consentOf(String(real.id), `buyer${T}@example.org`)).state, 'granted');
  assert.equal((await p.consentOf(String(real.id), 'other@example.org')).state, 'none');
  assert.equal((await p.streamFor(real.buyer)).message_app, 'WhatsApp');
  await assert.rejects(() => query(`DELETE FROM engine_pilot_consents WHERE lead_id = $1`, [String(real.id)]), /append-only/);
  ok('opening the page changes nothing; yes is recorded for that address only, and the log is append-only');

  /* anchors and draft */
  process.env.BHA_POSTAL_ADDRESS = '1 Test Street, Testville';
  const anchor = (o = {}, buyer = real.buyer) => p.addAnchor(buyer, { ...SAFE, loop_id: LOOP, proof_id: EV, source: 'Jason, 22 Dec', by: p.JASON, ...o });
  await rejects(() => anchor({ change: 'The soil safety stop is on and monitored.' }), 'not_allowed');
  await rejects(() => anchor({ proof_id: EVT }), 'not_allowed');
  await rejects(() => anchor({ proof_id: 'EV-1-NONE' }), 'not_allowed');
  assert.equal((await p.draft(real.buyer)).reason, 'no_anchor');
  await anchor();
  await p.schedule(real.buyer, { greeting: 'Bea' });
  const nx = (await p.read(real.buyer))[0].next_text;
  assert.ok(nx.text.includes(SAFE.change) && nx.text.includes('Hi [name],') && nx.media_post_id === good && !nx.text.includes('/updates/'));
  const d1 = await p.draft(real.buyer);
  assert.ok(d1.draft.text.includes('Hi Bea,') && d1.draft.text.includes('See our post: '));
  assert.equal(d1.reason, 'waiting', d1.message);
  assert.equal(d1.draft.media_post_id, good);
  for (const id of [rack, weekend, tagged]) assert.notEqual(d1.draft.media_post_id, id);
  assert.ok(d1.draft.text.includes(SAFE.change) && d1.draft.text.includes('/updates/') && d1.draft.text.includes('1 Test Street'));
  assert.ok(p.compose({ name: 'Ada', anchor: { change_line: SAFE.change, why_line: SAFE.why, next_line: SAFE.next }, link: 'https://x.com/a', stop_link: 'https://d/updates/x', address: 'a', test: false }).words < 120);
  const card = st.posts.at(-1);
  assert.match(JSON.stringify(card.blocks), /only <@U0A9V97949F> can decide/);
  assert.equal(st.mails.length, 0);
  ok('the draft holds the cleared line, a clean public post, the stop link and the address; its card asks Jason only; nothing is sent');

  /* approval */
  const appr = async (buyer) => (await p.streamFor(buyer)).draft.approval_id;
  assert.deepEqual(await p.deciders(d1.draft.touch_id), [p.JASON]);
  // The card's own approval, then the send it runs: the gate reads the card, so a bare approve() is not enough.
  const approveOnCard = async (buyer, d, user) => {
    await query(`UPDATE engine_approvals SET status = 'approved', decided_by = $2, decided_at = now(), decision_why = 'A clean progress update.' WHERE approval_id = $1`, [await appr(buyer), user]);
    return p.approve(d.touch_id, d.sha, user);
  };
  const WHY = 'Consent-first progress update, no price or offer.';
  const click = async (id, user, why = WHY) => approvals.decide({ approval_id: id, user_id: user, decision: 'approve', why });
  const no = await click(await appr(real.buyer), p.DESTINY);
  assert.equal(no.body.reason, 'not_an_approver');
  assert.equal((await p.streamFor(real.buyer)).draft.state, 'waiting');
  const bare = await tools.sendPilotTouchTool.handler({ touch_id: d1.draft.touch_id, text_sha256: d1.draft.sha }, { access: 'write' });
  assert.equal(bare.reason, 'needs_approval_card');
  await req('mcp/tools.js');
  await click(await appr(real.buyer), p.JASON);
  for (let i = 0; i < 40 && (await p.streamFor(real.buyer)).draft?.state === 'waiting'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await p.streamFor(real.buyer)).draft.state, 'approved');
  await p.sweep();
  assert.equal(st.mails.length, 0);
  ok('Destiny\'s click and a direct call send nothing on a first-four send; Jason\'s click approves; it waits for its due time');

  /* send */
  await query(`UPDATE engine_pilot_streams SET next_due = now() - interval '1 minute' WHERE buyer_intake_id = $1`, [real.buyer]);
  await Promise.all([p.sweep(), p.sweep()]);
  assert.equal(st.mails.length, 1);
  assert.equal(st.mails[0].kind, 'pilot_update');
  assert.ok(st.mails[0].update.stop_link.endsWith(token));
  const t1 = (await query(`SELECT * FROM engine_pilot_touches WHERE touch_id = $1`, [d1.draft.touch_id])).rows[0];
  assert.equal(t1.outcome, 'sent');
  assert.equal(t1.approved_by, p.JASON);
  assert.equal(t1.exact_text_sent, d1.draft.text);
  assert.equal(t1.pattern_ref, 'Resonance: Pilot vFarm Touch');
  const s1 = await p.streamFor(real.buyer);
  assert.equal(s1.draft, null);
  assert.ok(Math.abs(s1.next_due - Date.now() - 7 * DAY) < 60_000);
  await assert.rejects(() => query(`UPDATE engine_pilot_touches SET outcome_reason = 'edited' WHERE touch_id = $1`, [t1.touch_id]), /immutable/);
  await assert.rejects(() => query(`DELETE FROM engine_pilot_touches WHERE touch_id = $1`, [t1.touch_id]), /immutable/);
  await p.recordReply(t1.touch_id, null, p.DESTINY);
  await rejects(() => p.recordReply(t1.touch_id, null, p.DESTINY), 'no_touch');
  ok('at its due time it is sent once by two passes, logged with every field, and the row can only take one reply');

  /* held at the moment of sending */
  await query(`UPDATE engine_pilot_streams SET next_due = now() + interval '1 day' WHERE buyer_intake_id = $1`, [real.buyer]);
  assert.equal((await p.draft(real.buyer)).reason, 'no_anchor');
  const a2 = await anchor({ media_post_id: good });
  assert.equal((await p.draft(real.buyer)).reason, 'no_post');
  await p.retireAnchor(a2.anchor_id, 'wrong post');
  const aTag = await anchor({ media_post_id: tagged });
  assert.equal((await p.draft(real.buyer)).reason, 'no_post', 'a post with the tagged sign-up link is refused even when named');
  await p.retireAnchor(aTag.anchor_id, 'tagged post');
  await post('TWO', 'Greens travel a long way before they reach a shelf.');
  const a3 = await anchor();
  const d2 = await p.draft(real.buyer);
  assert.equal(d2.reason, 'waiting', d2.message);
  await p.retireAnchor(a3.anchor_id, 'no longer true');
  await query(`UPDATE engine_pilot_streams SET next_due = now() - interval '1 minute' WHERE buyer_intake_id = $1`, [real.buyer]);
  const held = await approveOnCard(real.buyer, d2.draft, p.JASON);
  assert.equal(held.reason, 'held');
  assert.equal(st.mails.length, 1);
  assert.equal((await p.approve(d2.draft.touch_id, d2.draft.sha, p.JASON)).reason, 'changed');
  const heldRow = (await query(`SELECT outcome, outcome_reason FROM engine_pilot_touches WHERE stream_id = (SELECT stream_id FROM engine_pilot_streams WHERE buyer_intake_id = $1) AND outcome = 'blocked'`, [real.buyer])).rows;
  assert.equal(heldRow.length, 1);
  assert.match(heldRow[0].outcome_reason, /retired/);
  const readBlocked = (await p.read(real.buyer))[0].touches.find((t) => t.outcome === 'blocked');
  assert.deepEqual([readBlocked.email_sent, readBlocked.stops_next_send], [false, false]);
  assert.match(readBlocked.means, /never left\. There is nothing to clear/);
  ok('a used line or post is not used again; a line retired after approval stops the send');

  /* failure */
  await anchor();
  const d3 = await p.draft(real.buyer);
  assert.equal((await p.approve(d3.draft.touch_id, 'wrong', p.JASON)).reason, 'changed');
  st.failMail = true;
  const f = await approveOnCard(real.buyer, d3.draft, p.JASON);
  st.failMail = false;
  assert.equal(f.reason, 'send_failed');
  assert.equal((await query(`SELECT outcome FROM engine_pilot_touches WHERE touch_id = $1`, [d3.draft.touch_id])).rows[0].outcome, 'failed');
  assert.equal(st.incidents.length, 1);
  await p.sweep();
  assert.equal(st.mails.length, 2);
  ok('a failed email is logged, opens an incident, and is never retried by itself');

  /* late */
  await query(`UPDATE engine_pilot_streams SET next_due = now() - interval '25 hours' WHERE buyer_intake_id = $1`, [real.buyer]);
  st.failDm = true;
  await p.sweep();
  st.failDm = false;
  const late = async () => (await p.sweep()).late.filter((x) => x.startsWith(real.buyer));
  assert.deepEqual(await late(), [`${real.buyer} destiny`]);
  assert.deepEqual(await late(), []);
  await query(`UPDATE engine_pilot_streams SET next_due = now() - interval '73 hours' WHERE buyer_intake_id = $1`, [real.buyer]);
  assert.deepEqual(await late(), [`${real.buyer} jason`]);
  await p.skip(real.buyer, 'nothing true to say this week', p.DESTINY);
  assert.deepEqual(await late(), []);
  const toJason = () => st.posts.filter((x) => x.channel === p.JASON && /skipped twice/.test(x.text)).length;
  assert.equal(toJason(), 0);
  await p.skip(real.buyer, 'still nothing true to say', p.DESTINY);
  assert.equal(toJason(), 1);
  ok('24 hours late tells Destiny and 72 tells Jason, once each, retried if the DM fails; a skip with a reason clears it, and two in a row go to Jason');

  /* stop */
  await query(`UPDATE engine_pilot_streams SET next_due = now() - interval '1 minute' WHERE buyer_intake_id = $1`, [real.buyer]);
  const d4 = await p.draft(real.buyer);
  assert.equal(d4.reason, 'waiting', d4.message);
  await p.act(token, 'stop');
  assert.equal((await p.approve(d4.draft.touch_id, d4.draft.sha, p.JASON)).ok, false);
  await p.sweep();
  assert.equal(st.mails.length, 2);
  assert.equal((await p.streamFor(real.buyer)).status, 'stopped');
  assert.match(await p.page(token), /Your updates are off/);
  await p.act(token, 'yes');
  assert.equal((await p.streamFor(real.buyer)).status, 'active');
  await query(`UPDATE engine_vfarm_leads SET closed_at = now() WHERE id = $1`, [real.id]);
  await p.sweep();
  assert.match((await p.streamFor(real.buyer)).stopped_reason, /closed/);
  ok('the stop link stops an approved draft too, yes turns it on again, and a closed lead stops it');

  /* dry run */
  const jasonBefore = st.posts.filter((x) => x.channel === p.JASON).length;
  await p.setFlag(team.buyer, { flag: 'P1', reason: 'dry run', by: p.DESTINY, test_run: true, first_due: inDays(-4) });
  await p.act(p.tokenFor(team.buyer), 'yes');
  await anchor({ proof_id: EVT }, team.buyer);
  const dt = await p.draft(team.buyer);
  assert.equal(dt.reason, 'waiting', dt.message);
  
  /* the P1 email gate: controlled attempts on the team lead, before its card is approved */
  const gate = req('p1EmailGate.js');
  const intake2 = req('intake2.js');
  const blockedRows = async (buyer) => (await query(`SELECT touch_id, outcome_reason FROM engine_pilot_touches WHERE buyer_intake_id = $1 AND outcome = 'blocked' ORDER BY created_at`, [buyer])).rows;
  const mailsBefore = st.mails.length;
  for (const [how, why] of [['unapproved', /\(c\) no approved draft/], ['no_address', /\(b\) this email does not carry the BHA postal address/], ['edited_text', /\(c\)/], ['other_email', /\(c\) a "proposal" email has no approval card/]]) {
    const a = await p.attempt(team.buyer, how, p.DESTINY);
    assert.equal(a.sent, false);
    assert.match(a.answer, why);
  }
  assert.equal(st.mails.length, mailsBefore, 'nothing reached n8n');
  const rows4 = await blockedRows(team.buyer);
  assert.equal(rows4.length, 4);
  assert.equal(Number((await query(`SELECT count(*) AS n FROM engine_events WHERE event_type = 'p1_email_blocked' AND subject_id = $1`, [team.buyer])).rows[0].n), 4);
  await assert.rejects(() => query(`DELETE FROM engine_pilot_touches WHERE touch_id = $1`, [rows4[0].touch_id]), /immutable/);
  assert.equal((await p.streamFor(team.buyer)).draft.state, 'waiting', 'an attempt never changes the draft');
  await rejects(() => p.attempt(real.buyer, 'unapproved', p.DESTINY), 'real_buyer');
  ok('gate: four controlled attempts are blocked before n8n, each with its reason in an immutable row and an event; never on a real buyer');

  /* the three conditions, one at a time, on a draft that is really being sent */
  const T1 = await p.streamFor(team.buyer);
  const mail = p.compose({ name: T1.full_name, anchor: T1.draft.anchor, link: T1.draft.link, stop_link: p.linkFor(p.tokenFor(team.buyer)), address: p.address(), test: true }).mail;
  const m = { kind: 'pilot_update', send_id: T1.draft.touch_id, to: T1.email, link: T1.draft.link, update: mail };
  const card1 = await appr(team.buyer);
  const setDraft = (state) => query(`UPDATE engine_pilot_streams SET draft = draft || jsonb_build_object('state', $2::text) WHERE buyer_intake_id = $1`, [team.buyer, state]);
  const setCard = (status, by, why = 'A clean progress update.') => query(`UPDATE engine_approvals SET status = $2, decided_by = $3, decision_why = $4, requires_why = $4::text IS NOT NULL WHERE approval_id = $1`, [card1, status, by, why]);
  const why = async (x = m) => (await gate.check(x)).reasons.join(' | ');
  await setDraft('sending');
  assert.match(await why(), /is pending, not approved/);
  await setCard('denied', p.JASON);
  assert.match(await why(), /is denied, not approved/);
  await setCard('approved', 'U0SOMEONE');
  assert.match(await why(), /cannot approve/);
  await setCard('approved', p.DESTINY, null);
  assert.match(await why(), /approved with no why/);
  await setCard('approved', p.DESTINY);
  assert.deepEqual(await gate.check(m), { allow: true, applies: true, buyer_intake_id: team.buyer, reasons: [] });
  assert.match(await why({ ...m, update: { ...mail, after: ['One more word.', ...mail.after] } }), /not the ones approved/);
  assert.match(await why({ ...m, link: 'https://x.com/other' }), /not the ones approved/);
  assert.match(await why({ ...m, to: 'someone@else.org' }), /\(a\) no pilot stream/);
  assert.match(await why({ ...m, update: { ...mail, stop_link: 'https://dash.test/updates/x' } }), /own stop link/);
  const addr = process.env.BHA_POSTAL_ADDRESS;
  delete process.env.BHA_POSTAL_ADDRESS;
  assert.match(await why(), /\(b\) BHA_POSTAL_ADDRESS is not set/);
  process.env.BHA_POSTAL_ADDRESS = addr;
  await query(`INSERT INTO engine_pilot_consents (lead_id, buyer_intake_id, email, state, source, recorded_by) VALUES ($1, $2, $3, 'stopped', 'test stop', 'test')`, [T1.lead_id, team.buyer, T1.email.toLowerCase()]);
  assert.match(await why(), /\(a\) the buyer asked to stop/);
  await query(`INSERT INTO engine_pilot_consents (lead_id, buyer_intake_id, email, state, source, recorded_by) VALUES ($1, $2, $3, 'granted', 'test yes', 'test')`, [T1.lead_id, team.buyer, T1.email.toLowerCase()]);
  await setCard('pending', null);
  await setDraft('waiting');
  ok('gate: consent, postal address, stop link, card, approver and exact words are each enough to block on their own; all three together pass');

  /* the one email that asks for the yes (SOP 3255c0a9) */
  const c = req('pilotConsentRequest.js');
  const asker = await lead('A', `ask${T}@bhanetwork.org`);
  await p.setFlag(asker.buyer, { flag: 'P1', reason: 'dry run', by: p.DESTINY, test_run: true, first_due: inDays(20) });
  const run = (args) => tools.pilotStreamTool.handler({ requester_user_id: p.DESTINY, buyer_intake_id: asker.buyer, ...args }, { access: 'write' });
  const m0 = st.mails.length;
  const posts0 = st.posts.length;
  const pre = await run({ action: 'request_consent', preview: true });
  assert.equal(pre.ok, true, pre.message);
  assert.ok(pre.text.includes('You are not subscribed yet') && pre.text.includes('No, thank you') && pre.text.includes('1 Test Street') && !pre.text.includes('/updates/'));
  assert.equal((await p.streamFor(asker.buyer)).consent_request, null);
  assert.equal(st.posts.length, posts0);
  assert.equal((await run({ action: 'request_consent', intro: 'Your rack is available for $400.' })).reason, 'not_ready');
  for (const [how, why2] of [['consent_no_card', /\(c\)/], ['consent_no_address', /\(b\) this email does not carry the BHA postal/], ['consent_no_stop_link', /\(b\).*own stop link/]]) {
    const x = await run({ action: 'gate_attempt', attempt: how });
    assert.equal(x.sent, false);
    assert.match(x.answer, why2);
  }
  const askRows = async () => (await query(`SELECT * FROM engine_pilot_touches WHERE buyer_intake_id = $1 AND touch_kind = 'consent_request' ORDER BY created_at`, [asker.buyer])).rows;
  assert.deepEqual((await askRows()).map((x) => x.outcome), ['blocked', 'blocked', 'blocked']);
  assert.equal((await run({ action: 'request_consent' })).reason, 'preview', 'no word to post means a preview');
  assert.equal((await run({ action: 'request_consent', source: 'POST CARD VFBUYER-OTHER' })).reason, 'preview');
  assert.equal((await p.streamFor(asker.buyer)).consent_request, null);
  await run({ action: 'request_consent', source: `POST CARD ${asker.buyer}` });
  const wrong = (await p.streamFor(asker.buyer)).consent_request;
  await query(`UPDATE engine_pilot_streams SET test = false WHERE buyer_intake_id = $1`, [asker.buyer]);
  assert.equal((await approvals.decide({ approval_id: wrong.approval_id, user_id: p.DESTINY, decision: 'deny' })).body.reason, 'not_an_approver');
  assert.equal((await run({ action: 'withdraw_consent_request', reason: 'posted too early' })).ok, true);
  assert.equal((await c.approve(wrong.touch_id, wrong.sha, p.JASON)).reason, 'changed');
  assert.equal((await approvals.decide({ approval_id: wrong.approval_id, user_id: p.DESTINY, decision: 'deny' })).body.ok, true);
  assert.equal((await run({ action: 'withdraw_consent_request', reason: 'again' })).reason, 'nothing_waiting');
  await query(`UPDATE engine_pilot_streams SET test = true WHERE buyer_intake_id = $1`, [asker.buyer]);
  assert.equal(st.mails.length, m0);
  const rq = await run({ action: 'request_consent', source: `POST CARD ${asker.buyer}` });
  assert.equal(rq.ok, true, rq.message);
  assert.match(JSON.stringify(st.posts.at(-1).blocks), /CONSENT REQUEST/);
  const A = () => p.streamFor(asker.buyer);
  const cr = (await A()).consent_request;
  const card2 = (await query(`SELECT arguments FROM engine_approvals WHERE approval_id = $1`, [cr.approval_id])).rows[0].arguments;
  assert.equal(card2.card_type, 'CONSENT_REQUEST');
  const cm = { kind: 'consent_request', send_id: cr.touch_id, to: (await A()).email, link: cr.link, update: cr.mail };
  const setAsk = (state) => query(`UPDATE engine_pilot_streams SET consent_request = consent_request || jsonb_build_object('state', $2::text) WHERE buyer_intake_id = $1`, [asker.buyer, state]);
  const setCard2 = (status, by, args = card2) => query(`UPDATE engine_approvals SET status = $2, decided_by = $3, decision_why = 'Asks for the yes only.', arguments = $4::jsonb WHERE approval_id = $1`, [cr.approval_id, status, by, JSON.stringify(args)]);
  await setAsk('sending');
  await setCard2('approved', p.DESTINY);
  assert.deepEqual(await gate.check(cm), { allow: true, applies: true, buyer_intake_id: asker.buyer, reasons: [] });
  assert.match(await why({ ...cm, update: { ...cr.mail, before: cr.mail.before.slice(0, -1) } }), /not subscribed yet/);
  assert.match(await why({ ...cm, link: 'https://x.com/a' }), /yes or no page/);
  assert.match(await why({ ...cm, update: { ...cr.mail, after: ['More.'] } }), /not the ones approved/);
  assert.match(await why({ ...cm, kind: 'pilot_update' }), /\(a\).*yes to these emails/);
  await setCard2('approved', p.DESTINY, { ...card2, card_type: undefined });
  assert.match(await why(cm), /\(a\) the buyer's yes to these emails is not on record.*not for this type of email/, 'the sender cannot make it a consent request; the card does');
  await setCard2('pending', null);
  await setAsk('waiting');
  await query(`UPDATE engine_pilot_streams SET test = false WHERE buyer_intake_id = $1`, [asker.buyer]);
  assert.deepEqual(await p.deciders(cr.touch_id), [p.JASON]);
  await query(`UPDATE engine_pilot_streams SET test = true WHERE buyer_intake_id = $1`, [asker.buyer]);
  assert.equal(st.mails.length, m0);
  const PL = req('approvalDoctrine.js').PILOT_LOOP;
  await query(`INSERT INTO engine_loops (natural_id, builder_id, table_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'destiny', 't', $2::jsonb, 'engine', now(), now())`, [PL, JSON.stringify({ loop_id: PL, decision_log: ['first line'] })]);
  const bareClick = await click(cr.approval_id, p.DESTINY, '');
  assert.equal(bareClick.body.reason, 'why_required');
  assert.equal(st.mails.length, m0, 'a click with no why sends nothing');
  // 24 Dec 2026, Jason: a pop-up that does not open. The card takes the why itself and says so; the private note only says what failed.
  const input = (bl) => bl.find((b) => b.type === 'input');
  assert.equal(input(st.posts.filter((x) => x.blocks && JSON.stringify(x.blocks).includes(cr.approval_id)).at(-1).blocks).element.action_id, 'why_text', 'the card has the box from the start');
  const noBox = await approvals.decide({ approval_id: cr.approval_id, user_id: p.DESTINY, decision: 'approve', trigger_id: 'late' });
  assert.deepEqual([noBox.body.reason, noBox.body.popup_failed], ['why_required', true]);
  const redrawn = st.updates.at(-1);
  assert.match(JSON.stringify(redrawn.blocks), /did not open, so \*nothing was approved\*.*approve: <why>.*deny/);
  assert.ok(input(redrawn.blocks) && redrawn.blocks.some((b) => b.type === 'actions'), 'the box and the buttons stay');
  assert.match(st.notes.at(-1).text, /took too long.*Nothing was approved.*The card now shows how to go on/);
  const fell = (await query(`SELECT detail FROM engine_events WHERE event_type = 'approval_popup_failed' AND subject_id = $1`, [cr.approval_id])).rows;
  assert.deepEqual([fell.length, fell[0].detail.error, fell[0].detail.fallback], [1, 'expired_trigger_id', 'card']);
  assert.equal(st.mails.length, m0);
  assert.equal((await approvals.decide({ approval_id: cr.approval_id, user_id: p.DESTINY, decision: 'approve', trigger_id: 'fine' })).body.reason, 'why_asked');
  ok('a why pop-up that does not open changes nothing: the card says so and takes the why itself, and the failure is on record');
  const said = await click(cr.approval_id, p.DESTINY);
  assert.deepEqual(said.body.why_filed_on, [PL]);
  const kept = (await query(`SELECT fields->'decision_log' AS d FROM engine_loops WHERE natural_id = $1 ORDER BY id DESC LIMIT 1`, [PL])).rows[0].d;
  assert.equal(kept[0], 'first line');
  assert.match(kept.at(-1), /TEST\. APPROVED send_pilot_touch .*Why: Consent-first progress update.*Constraints: one email, once for this buyer/);
  const doc = (await query(`SELECT detail FROM engine_events WHERE event_type = 'approval_why_recorded' AND subject_id = $1`, [cr.approval_id])).rows[0].detail;
  assert.deepEqual([doc.why, doc.filed_on, doc.action_ok], [WHY, [PL], true]);
  ok('no silent approval: a pilot card needs a why before anything runs; the why, its constraints and the action go on the stream loop and one event');
  for (let i = 0; i < 60 && (await A()).consent_request.state !== 'sent'; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await A()).consent_request.state, 'sent', (await A()).consent_request.note);
  assert.equal(st.mails.length, m0 + 1);
  assert.equal(st.mails.at(-1).kind, 'consent_request');
  const sentAsk = (await askRows()).at(-1);
  assert.equal(sentAsk.outcome, 'sent');
  assert.equal(sentAsk.approval_id, cr.approval_id);
  assert.equal(sentAsk.exact_text_sent, cr.text);
  assert.ok(sentAsk.stop_link_id && !cr.link.includes(sentAsk.stop_link_id));
  assert.match((await run({ action: 'request_consent' })).message, /already been sent/);
  assert.match((await run({ action: 'gate_attempt', attempt: 'consent_no_card' })).answer, /already been sent/);
  assert.match((await p.draft(asker.buyer)).message, /yes to these emails is not on record/, 'asking is not a yes');
  await p.act(p.tokenFor(asker.buyer), 'yes');
  assert.match((await run({ action: 'request_consent' })).message, /already said yes/);
  ok('consent request: only its own card type lifts the yes, never the address, stop link, exact words or approver; once per buyer, logged as consent_request; asking is not a yes');

  const asker2 = await lead('B', `ask2${T}@bhanetwork.org`);
  await p.setFlag(asker2.buyer, { flag: 'P1', reason: 'dry run', by: p.DESTINY, test_run: true, first_due: inDays(20) });
  await c.request(asker2.buyer, {});
  const cr2 = (await p.streamFor(asker2.buyer)).consent_request;
  await query(`UPDATE engine_approvals SET status = 'approved', decided_by = $2, decision_why = 'Asks for the yes only.' WHERE approval_id = $1`, [cr2.approval_id, p.DESTINY]);
  st.failMail = true;
  const inc0 = st.incidents.length;
  assert.equal((await c.approve(cr2.touch_id, cr2.sha, p.DESTINY)).reason, 'send_failed');
  st.failMail = false;
  assert.equal(st.incidents.length, inc0 + 1);
  assert.match((await c.request(asker2.buyer, {})).message, /Sent folder/);
  await p.act(p.tokenFor(asker2.buyer), 'stop');
  assert.match((await c.request(asker2.buyer, { reason: 'Sent folder checked, nothing there' })).message, /asked to stop/);
  await query(`DELETE FROM engine_vfarm_leads WHERE id = ANY($1)`, [[asker.id, asker2.id]]);
  ok('consent request: a failed one opens an incident and is not repeated until the Sent folder is checked; never after a no');

  /* every other email to a P1 buyer, by any address they are known by; and nobody else */
  await query(`UPDATE engine_vfarm_leads SET form_a = form_a || '{"email_corrections":[{"from":"Old@Example.org","to":"x"}]}'::jsonb WHERE id = $1`, [real.id]);
  const n0 = st.mails.length;
  for (const kind of ['invite', 'followup_1', 'followup_2', 'received', 'proposal']) {
    const r = await intake2.sendEmail({ kind, send_id: `T-${kind}`, invite_id: 'i', to: 'old@example.org', name: 'Ada', organisation: null, link: 'https://dash.test/intake/x', by: 'test' });
    assert.equal(r.outcome, 'failed');
    assert.ok(r.error.startsWith(gate.PREFIX), r.error);
  }
  assert.equal(st.mails.length, n0);
  assert.equal((await intake2.sendEmail({ kind: 'invite', send_id: 'T-other', invite_id: 'i', to: `nobody-${T}@example.com`.toLowerCase(), name: 'No', organisation: null, link: 'https://dash.test/intake/x', by: 'test' })).outcome, 'sent');
  ok('gate: a Form 2, reminder, receipt or proposal email to a P1 buyer is blocked at any address on their record; another lead is not touched');

  /* a gate that cannot read refuses */
  await query(`ALTER TABLE engine_pilot_consents RENAME TO engine_pilot_consents_away`);
  const broken = await gate.guard(m, 'test');
  await query(`ALTER TABLE engine_pilot_consents_away RENAME TO engine_pilot_consents`);
  assert.equal(broken.allow, false);
  assert.match(broken.reasons[0], /could not check/);
  ok('gate: a gate that cannot read its records refuses');

  /* one door: nothing else in the server posts to the email webhook or Gmail */
  const fs = require('node:fs');
  const src = path.join(__dirname, '../src');
  const files = fs.readdirSync(src, { recursive: true }).filter((x) => String(x).endsWith('.ts'));
  const doors = files.filter((x) => /webhook\/vfarm-intake2-invite|\$\{INVITE_PATH\}|webhook\/vfarm-early-access-update|gmail\.googleapis|nodemailer/.test(fs.readFileSync(path.join(src, String(x)), 'utf8')) && String(x) !== 'registrySeed.ts');
  assert.deepEqual(doors, ['intake2.ts']);
  const sender = fs.readFileSync(path.join(src, 'intake2.ts'), 'utf8').split('export async function sendEmail')[1];
  assert.ok(sender.indexOf('p1EmailGate.guard') > 0 && sender.indexOf('p1EmailGate.guard') < sender.indexOf('await fetch('));
  ok('gate: intake2.sendEmail is the only door to the mailbox, and it asks the gate before it opens');

  const sent = await approveOnCard(team.buyer, dt.draft, p.DESTINY);
  assert.equal(sent.reason, 'sent', sent.message);
  assert.equal(st.mails.at(-1).test, true);
  assert.match(st.mails.at(-1).update.subject, /^\[Test\]/);
  assert.equal((await query(`SELECT test FROM engine_pilot_touches WHERE touch_id = $1`, [dt.draft.touch_id])).rows[0].test, true);
  await query(`UPDATE engine_pilot_streams SET next_due = now() - interval '80 hours' WHERE buyer_intake_id = $1`, [team.buyer]);
  await p.sweep();
  assert.equal(st.posts.filter((x) => x.channel === p.JASON).length, jasonBefore);
  ok('a team test lead runs the whole path marked test, on Destiny\'s approval, and never troubles Jason');

  /* tools */
  const rd = JSON.stringify(await tools.readPilotStreamTool.handler({}, { access: 'read' }));
  assert.ok(!rd.includes('@example.org') && !rd.includes('Ada') && !rd.includes('/updates/'));
  const denied = await tools.pilotStreamTool.handler({ action: 'run_sweep', requester_user_id: 'U0SOMEONE' }, { access: 'write' });
  assert.equal(denied.reason, 'not_permitted');
  const agent = await tools.pilotStreamTool.handler({ action: 'run_sweep', requester_user_id: p.DESTINY }, { access: 'write', agent: 'genie' });
  assert.equal(agent.ok, false);
  ok('the read holds no name, email or stop link; the write tool is Jason\'s or Destiny\'s, never an agent\'s');

  await query(`DELETE FROM engine_vfarm_leads WHERE id = ANY($1)`, [[real.id, team.id, early.id]]);
  console.log(`pilot-stream: ${passed} passed`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
