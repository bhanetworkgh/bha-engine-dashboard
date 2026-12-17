/**
 * File records, Media / Evidence Ingestion v1 (7 Dec 2026). Part 1 checks the pure rules with no database. Part 2 runs
 * migration 232 against a LOCAL database (localhost or 127.0.0.1, name ending _test) and proves, one numbered check
 * each, the deterministic set promised to Jason in C0ASMPYQLG3 1796658701.755099. It empties the file-record tables
 * and removes its own loops, profile and evidence at the end, so never point it at anything but a test database.
 * Run with:  npm run test:file-assets
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const fa = require(path.join(DIST, 'server/src', 'fileAssets.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const reason = async (p, r) => assert.rejects(p, (x) => { assert.equal(x.reason, r, `expected ${r}, got ${x.reason}: ${x.message}`); return true; });

const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';
const KAVIN = 'U0TESTKAVIN';
const G3VH = 'LOOP-1796137546803-TST1';
const L4WA = 'LOOP-1791587880697-TST2';
const OTHER = 'LOOP-1796000000000-TST3';

(async () => {
  // ---------------------------------------------------------------- part 1, pure
  assert.deepEqual(fa.dateFromFilename('IMG_20261207_210059_300.jpg'), { on: '2026-12-07', local_time: '21:00:59' });
  assert.deepEqual(fa.dateFromFilename('PXL_20261201_081500123.jpg'), { on: '2026-12-01', local_time: null });
  assert.equal(fa.dateFromFilename('plant-a-closeup.jpg'), null);
  assert.equal(fa.dateFromFilename('IMG_20261332_000000.jpg'), null);
  assert.deepEqual(fa.dateFromCamera('2026:12:07 21:00:59'), { on: '2026-12-07', local_time: '21:00:59' });
  ok('a camera file name gives a date and time; a name with no date, or an impossible one, gives none');
  assert.deepEqual(fa.normPlants(null), ['unknown']);
  assert.deepEqual(fa.normPlants('a, plant B'), ['A', 'B']);
  assert.throws(() => fa.normPlants(['A', 'unknown']), (e) => e.reason === 'bad_plant_id');
  assert.throws(() => fa.normPlants(['tomato']), (e) => e.reason === 'bad_plant_id');
  ok('plant ids are letters or "unknown", never both, and default to unknown');
  assert.equal(fa.countsAsProof({ media_kind: 'image', source_kind: 'slack_file', caption: null, mirror_evidence_id: null }).counts, false);
  assert.equal(fa.countsAsProof({ media_kind: 'video', source_kind: 'drive_file', caption: 'short', mirror_evidence_id: null }).counts, false);
  assert.equal(fa.countsAsProof({ media_kind: 'image', source_kind: 'slack_file', caption: 'Plant A from the left, yellow lower leaf', mirror_evidence_id: null }).counts, true);
  assert.equal(fa.countsAsProof({ media_kind: 'video', source_kind: 'drive_file', caption: null, mirror_evidence_id: 'EV-1796000000000-ABCD' }).counts, true);
  assert.equal(fa.countsAsProof({ media_kind: 'document', source_kind: 'drive_file', caption: 'a caption long enough to count', mirror_evidence_id: null }).counts, false);
  ok('a picture or video counts as proof only with a person\'s caption or a mirror record; a document only as held text');
  assert.throws(() => fa.labelStatusFor({ requester: JASON, uploader: KAVIN, agent: 'genie', message_link: null, labelling: true }), (e) => e.reason === 'labels_need_uploader');
  assert.equal(fa.labelStatusFor({ requester: JASON, uploader: KAVIN, agent: 'genie', message_link: 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1796660252409609', labelling: true }).status, 'labelled_by_uploader');
  assert.equal(fa.labelStatusFor({ requester: KAVIN, uploader: KAVIN, agent: null, message_link: null, labelling: true }).status, 'labelled_by_uploader');
  assert.throws(() => fa.labelStatusFor({ requester: KAVIN, uploader: KAVIN, agent: 'genie', message_link: null, labelling: true }), (e) => e.reason === 'labels_need_uploader');
  ok('an agent labels only by relaying the uploader\'s own message');
  assert.equal(fa.driveId('https://drive.google.com/drive/folders/105CLZhXRBX6L5dg2vwaSBhSfPXMXrf9-?usp=drive_link'), '105CLZhXRBX6L5dg2vwaSBhSfPXMXrf9-');
  assert.equal(fa.slackFileId('https://bayshorizonnetwork.slack.com/files/U0BNQGG020Y/F0CQ1M9P29Z/rack.md'), 'F0CQ1M9P29Z');
  ok('Drive and Slack links resolve to their file ids');

  const url = process.env.DATABASE_URL || '';
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
    console.log(`\n${n} checks passed (part 2 skipped: DATABASE_URL is not a local _test database)`);
    return;
  }
  const { migrate } = require(path.join(DIST, 'server/src', 'migrations.js'));
  const { query, closePool } = require(path.join(DIST, 'server/src', 'pg.js'));
  const ev = require(path.join(DIST, 'server/src', 'evidence.js'));
  await migrate();
  await query('TRUNCATE engine_file_asset_history, engine_file_assets, engine_media_objects');
  const now = new Date().toISOString();
  for (const l of [G3VH, L4WA, OTHER]) {
    await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1, 'kavin', $2::jsonb, 'test', $3, $3)`, [l, JSON.stringify({ loop_id: l, What: 'test loop', Status: 'Open' }), now]);
  }
  await query(`INSERT INTO engine_builder_profiles (natural_id, fields, source, first_seen_at, updated_at) VALUES ($1, $2::jsonb, 'test', $3, $3)`, [KAVIN, JSON.stringify({ user_id: KAVIN, name: 'Kavin Test' }), now]).catch(() => undefined);

  const files = {
    F0TESTA0001: { file_name: 'IMG_20261207_210059_300.jpg', content_type: 'image/jpeg' },
    F0TESTA0002: { file_name: 'IMG_20261207_210108_872.jpg', content_type: 'image/jpeg' },
    F0TESTA0003: { file_name: 'IMG_20261206_090000_000.jpg', content_type: 'image/jpeg' },
    F0TESTA0004: { file_name: 'rack-run.mp4', content_type: 'video/mp4' },
  };
  const describe = async (kind, ref) => {
    if (kind === 'evidence') {
      const r = await ev.get(ref);
      return { file_name: r.file_name, content_type: r.content_type, url: null, camera_time: null, created_time: null };
    }
    const f = files[ref] ?? { file_name: `${ref}.bin`, content_type: 'application/octet-stream' };
    return { ...f, url: `https://example.test/${ref}`, camera_time: null, created_time: null };
  };
  const o = { via: 'test', describe };
  const reg = (f, extra = {}) => fa.register({ slack_file: f, loop_ids: [G3VH], uploader_id: KAVIN, requester_user_id: JASON, rack_id: 'P1-RACK', ...extra }, o);
  const LINK = 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1796660252409609';
  try {
    // 1. One file, one record.
    const a1 = (await reg('F0TESTA0001')).asset;
    assert.match(a1.asset_id, /^FA-\d+-[A-Z0-9]{4}$/);
    await reason(reg('F0TESTA0001'), 'already_registered');
    await reason(fa.register({ slack_file: 'https://bayshorizonnetwork.slack.com/files/U0X/F0TESTA0001/x.jpg', loop_ids: [L4WA], uploader_id: KAVIN, requester_user_id: JASON }, o), 'already_registered');
    const c1 = await query(`SELECT count(*)::int AS n FROM engine_file_assets WHERE source_ref = 'F0TESTA0001'`);
    assert.equal(c1.rows[0].n, 1);
    ok('1. one file gives one record: the same file again, by id or by link, is refused');

    // 2. One file on several loops.
    await fa.relink({ asset_id: a1.asset_id, loop_id: L4WA, requester_user_id: JASON }, 'link', o);
    const onG = await fa.find({ loop_id: G3VH });
    const onL = await fa.find({ loop_id: L4WA });
    assert.ok(onG.assets.some((a) => a.asset_id === a1.asset_id));
    assert.ok(onL.assets.some((a) => a.asset_id === a1.asset_id));
    assert.deepEqual((await fa.get(a1.asset_id)).loop_ids, [G3VH, L4WA]);
    ok('2. one file tied to two loops shows up on both, and keeps the first');

    // 3. Taking a loop off needs a reason; the last loop cannot come off.
    await reason(fa.relink({ asset_id: a1.asset_id, loop_id: L4WA, requester_user_id: JASON, reason: 'no' }, 'unlink', o), 'reason_required');
    await fa.relink({ asset_id: a1.asset_id, loop_id: L4WA, requester_user_id: JASON, reason: 'the PDF belongs to L4WA only' }, 'unlink', o);
    await reason(fa.relink({ asset_id: a1.asset_id, loop_id: G3VH, requester_user_id: JASON, reason: 'trying to empty it' }, 'unlink', o), 'last_loop');
    ok('3. unlink needs a reason, and a file always keeps one loop');

    // 4. Unknown loop refused.
    await reason(fa.register({ slack_file: 'F0TESTA0009', loop_ids: ['LOOP-1700000000000-NONE'], uploader_id: KAVIN, requester_user_id: JASON }, o), 'unknown_loop');
    await reason(fa.relink({ asset_id: a1.asset_id, loop_id: 'LOOP-1700000000000-NONE', requester_user_id: JASON }, 'link', o), 'unknown_loop');
    ok('4. a loop that is not held is refused, on register and on link');

    // 5. Capture date from the file name; none when the name has no date.
    assert.equal(a1.captured_on, '2026-12-07');
    assert.equal(a1.captured_source, 'filename');
    const a5 = (await reg('F0TESTA0005')).asset;
    assert.equal(a5.captured_on, null);
    assert.equal(a5.captured_source, 'unknown');
    ok('5. IMG_20261207_... is dated 7 Dec, marked filename; a name with no date is undated');

    // 6. A Drive folder never sets a plant id.
    const folder = [
      { id: 'drvTESTfile0000001', name: 'IMG_20261207_210136_892.jpg', mimeType: 'image/jpeg', cameraTime: '2026:12:07 21:01:36', createdTime: null, webViewLink: null },
      { id: 'drvTESTfile0000002', name: 'IMG_20261207_210156_237.jpg', mimeType: 'image/jpeg', cameraTime: null, createdTime: null, webViewLink: null },
      { id: 'drvTESTsubfolder01', name: 'old', mimeType: 'application/vnd.google-apps.folder', cameraTime: null, createdTime: null, webViewLink: null },
    ];
    const fr = await fa.registerDriveFolder({ folder: 'https://drive.google.com/drive/folders/105CLZhXRBX6L5dg2vwaSBhSf-TEST', loop_ids: [G3VH], uploader_id: KAVIN, requester_user_id: JASON, rack_id: 'P1-RACK' }, { ...o, agent: 'genie', list: async () => folder });
    assert.equal(fr.registered.length, 2);
    assert.equal(fr.skipped.length, 1);
    assert.ok(fr.registered.every((a) => a.plant_ids.length === 1 && a.plant_ids[0] === 'unknown' && a.label_status === 'unlabelled' && a.vantage === null));
    assert.equal(fr.registered[0].captured_source, 'camera');
    assert.equal(fr.registered[1].captured_source, 'filename');
    const fr2 = await fa.registerDriveFolder({ folder: '105CLZhXRBX6L5dg2vwaSBhSf-TEST', loop_ids: [G3VH], uploader_id: KAVIN, requester_user_id: JASON }, { ...o, list: async () => folder });
    assert.equal(fr2.registered.length, 0);
    assert.equal(fr2.already.length, 2);
    ok('6. a Drive folder registers each file unlabelled with plants unknown, the folder is not a record, and a second pass adds nothing');

    // 7. Labels are the uploader's: an agent relaying needs the uploader's message.
    await reason(fa.label({ asset_id: a1.asset_id, requester_user_id: JASON, plant_ids: ['A'] }, { ...o, agent: 'genie' }), 'labels_need_uploader');
    await reason(fa.label({ asset_id: a1.asset_id, requester_user_id: JASON, plant_ids: ['A'] }, o), 'labels_need_uploader');
    const l1 = await fa.label({ asset_id: a1.asset_id, requester_user_id: JASON, plant_ids: ['A'], vantage: 'plant_closeup', label_message_link: LINK, reason: 'Kavin said so in the thread' }, { ...o, agent: 'genie' });
    assert.equal(l1.asset.label_status, 'labelled_by_uploader');
    assert.equal(l1.asset.labelled_by, KAVIN);
    const a2 = (await reg('F0TESTA0002', { plant_ids: ['B'], vantage: 'plant_closeup', label_message_link: LINK })).asset;
    const a3 = (await fa.register({ slack_file: 'F0TESTA0003', loop_ids: [G3VH], uploader_id: KAVIN, requester_user_id: KAVIN, rack_id: 'P1-RACK', plant_ids: 'A', vantage: 'rack_overview' }, o)).asset;
    assert.equal(a3.label_status, 'labelled_by_uploader');
    ok('7. plant ids and vantage come only from the uploader, directly or by their own message; nothing is inferred');

    // 8. A witness cannot be the uploader, nor an agent.
    await reason(fa.label({ asset_id: a3.asset_id, requester_user_id: KAVIN, verify: true }, o), 'witness_is_uploader');
    await reason(fa.label({ asset_id: a3.asset_id, requester_user_id: DESTINY, verify: true }, { ...o, agent: 'genie' }), 'witness_must_be_a_person');
    await assert.rejects(query(`UPDATE engine_file_assets SET label_status = 'verified_by_witness', witness_id = uploader_id WHERE asset_id = $1`, [a3.asset_id]));
    const v = await fa.label({ asset_id: a3.asset_id, requester_user_id: DESTINY, verify: true, reason: 'I saw the rack on the call' }, o);
    assert.equal(v.asset.label_status, 'verified_by_witness');
    assert.equal(v.asset.witness_id, DESTINY);
    ok('8. a witness is a second person, never the uploader and never an agent; the table refuses it too');

    // 9. Label history is append-only, and a record is never deleted or re-pointed.
    const h = await fa.history(a1.asset_id);
    assert.deepEqual(h.map((x) => x.op), ['create', 'link', 'unlink', 'label']);
    assert.deepEqual(h[3].before.plant_ids, ['unknown']);
    assert.deepEqual(h[3].after.plant_ids, ['A']);
    await assert.rejects(query(`UPDATE engine_file_asset_history SET reason = 'edited' WHERE asset_id = $1`, [a1.asset_id]), /append-only/);
    await assert.rejects(query(`DELETE FROM engine_file_asset_history WHERE asset_id = $1`, [a1.asset_id]), /append-only/);
    await assert.rejects(query(`DELETE FROM engine_file_assets WHERE asset_id = $1`, [a1.asset_id]), /never deleted/);
    await assert.rejects(query(`UPDATE engine_file_assets SET source_ref = 'F0OTHER' WHERE asset_id = $1`, [a1.asset_id]), /keeps its file/);
    ok('9. every change is a history line with before and after; a line is never edited or deleted, nor is a record');

    // 10. A search for plant A on 7 Dec returns only plant A on that day.
    const pa = await fa.find({ plant_id: 'A', date: '2026-12-07' });
    assert.deepEqual(pa.assets.map((a) => a.asset_id), [a1.asset_id]);
    assert.equal((await fa.find({ plant_id: 'A' })).total, 2);
    assert.equal((await fa.find({ plant_id: 'B', date: '2026-12-07' })).assets[0].asset_id, a2.asset_id);
    assert.ok((await fa.find({ plant_id: 'unknown', date: '2026-12-07' })).assets.every((a) => a.plant_ids[0] === 'unknown'));
    ok('10. "plant A, 7 Dec" returns only plant A on 7 Dec; unknown plants match only "unknown"');

    // 11. Query by loop + rack + plant + date + vantage.
    const q = await fa.find({ loop_id: G3VH, rack_id: 'p1-rack', plant_id: 'A', date: '2026-12-07', vantage: 'plant_closeup' });
    assert.deepEqual(q.assets.map((a) => a.asset_id), [a1.asset_id]);
    assert.equal((await fa.find({ loop_id: G3VH, rack_id: 'P1-RACK', plant_id: 'A', date: '2026-12-07', vantage: 'rack_overview' })).total, 0);
    assert.equal((await fa.find({ date_from: '2026-12-06', date_to: '2026-12-06' })).assets[0].asset_id, a3.asset_id);
    ok('11. a query by loop, rack, plant, date and vantage returns exactly the matching files');

    // 12. A picture or video never counts without a caption or a mirror.
    const vid = (await reg('F0TESTA0004')).asset;
    assert.equal(vid.media_kind, 'video');
    assert.equal(vid.counts_as_proof, false);
    assert.ok(!(await fa.find({ proof_only: true })).assets.some((a) => a.asset_id === vid.asset_id));
    const mirror = await ev.save({ name: `rack-run-transcript-test-${Date.now()}`, proves: 'What the rack run video shows, written out.', author_id: KAVIN, requester_user_id: DESTINY, text: `The pump runs for ten seconds, then all relays go off. Run ${Date.now()}.`, file_name: 'rack-run.md', test: true }, { via: 'test' });
    const withMirror = await fa.label({ asset_id: vid.asset_id, requester_user_id: JASON, mirror_evidence_id: mirror.record.evidence_id, reason: 'transcript saved' }, o);
    assert.equal(withMirror.asset.counts_as_proof, true);
    assert.equal(a1.counts_as_proof, false);
    const capt = await fa.label({ asset_id: a1.asset_id, requester_user_id: KAVIN, caption: 'Plant A from the left, lower leaf turning light yellow' }, o);
    assert.equal(capt.asset.counts_as_proof, true);
    ok('12. an image or video counts as proof only once a person\'s caption or a mirror evidence record is on it');

    // 13. An evidence record is never changed by being registered.
    const before = await query(`SELECT to_jsonb(e) AS r FROM engine_evidence e WHERE evidence_id = $1`, [mirror.record.evidence_id]);
    const er = await fa.register({ evidence_id: mirror.record.evidence_id, loop_ids: [G3VH, L4WA], uploader_id: KAVIN, requester_user_id: JASON }, o);
    await fa.relink({ asset_id: er.asset.asset_id, loop_id: OTHER, requester_user_id: JASON }, 'link', o);
    await fa.label({ asset_id: er.asset.asset_id, requester_user_id: JASON, note: 'the written-out run', reason: 'context' }, o);
    const after = await query(`SELECT to_jsonb(e) AS r FROM engine_evidence e WHERE evidence_id = $1`, [mirror.record.evidence_id]);
    assert.deepEqual(after.rows[0].r, before.rows[0].r);
    assert.equal(er.asset.counts_as_proof, true);
    ok('13. registering, linking and labelling an EV- record leaves the evidence record exactly as it was');

    // A dry run writes nothing.
    const cBefore = (await query(`SELECT count(*)::int AS n FROM engine_file_asset_history`)).rows[0].n;
    const d = await fa.register({ slack_file: 'F0TESTA0099', loop_ids: [G3VH], uploader_id: KAVIN, requester_user_id: JASON }, { ...o, dry_run: true });
    assert.equal(d.written, false);
    assert.equal((await query(`SELECT count(*)::int AS n FROM engine_file_asset_history`)).rows[0].n, cBefore);
    assert.equal(await fa.get(d.asset.asset_id), null);
    ok('a dry run checks everything and writes nothing');
    console.log(`\nfile records: ${n} checks passed`);
  } finally {
    await query('TRUNCATE engine_file_asset_history, engine_file_assets, engine_media_objects');
    await query(`DELETE FROM engine_loops WHERE natural_id = ANY($1)`, [[G3VH, L4WA, OTHER]]).catch(() => undefined);
    await query(`DELETE FROM engine_builder_profiles WHERE natural_id = $1`, [KAVIN]).catch(() => undefined);
    await closePool();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
