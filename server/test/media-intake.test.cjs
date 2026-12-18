/**
 * Media intake: every image and video a person posts in a watched channel goes to the bucket, stored but never
 * approved for posts. Slack and the bucket are local stand-ins. Needs a local database whose name ends in _test.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
  console.log('0 checks passed (part 2 skipped: DATABASE_URL must be a local database whose name ends in _test)');
  process.exit(0);
}
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const DESTINY = 'U0AEW3TBYH1';
const KAVIN = 'U0TESTKAVIN';
const STRANGER = 'U0TESTSTRANGER';
const MiB = 1024 * 1024;
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

(async () => {
  const bytes = crypto.randomBytes(3 * MiB);
  const files = {
    FINTAKE0001: { id: 'FINTAKE0001', name: 'rack.jpg', size: bytes.length, user: KAVIN, mimetype: 'image/jpeg', url_private_download: 'https://files.slack.com/files-pri/T-F1/rack.jpg' },
    FINTAKE0002: { id: 'FINTAKE0002', name: 'clip.mp4', size: bytes.length, user: KAVIN, mimetype: 'video/mp4', url_private_download: 'https://files.slack.com/files-pri/T-F2/clip.mp4' },
    FINTAKE0003: { id: 'FINTAKE0003', name: 'notes.pdf', size: bytes.length, user: KAVIN, mimetype: 'application/pdf', url_private_download: 'https://files.slack.com/files-pri/T-F3/notes.pdf' },
    FINTAKE0004: { id: 'FINTAKE0004', name: 'who.jpg', size: bytes.length, user: STRANGER, mimetype: 'image/jpeg', url_private_download: 'https://files.slack.com/files-pri/T-F4/who.jpg' },
    FINTAKE0005: { id: 'FINTAKE0005', name: 'named.png', size: bytes.length, user: KAVIN, mimetype: 'image/png', url_private_download: 'https://files.slack.com/files-pri/T-F5/named.png' },
  };
  let infoCalls = 0;
  const slack = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (req.url.startsWith('/files-pri/')) { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length }); return res.end(bytes); }
      infoCalls += 1;
      const id = new URLSearchParams(Buffer.concat(chunks).toString()).get('file');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(files[id] ? { ok: true, file: files[id] } : { ok: false, error: 'file_not_found' }));
    });
  });
  await new Promise((r) => slack.listen(0, '127.0.0.1', r));
  const sport = slack.address().port;
  process.env.SLACK_API_URL = `http://127.0.0.1:${sport}`;
  process.env.SLACK_FILES_ORIGIN = `http://127.0.0.1:${sport}`;
  process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-test';

  const objects = new Map(); const uploads = new Map();
  const body = (req) => new Promise((res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => res(Buffer.concat(c))); });
  const s3 = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://${req.headers.host}`);
    const key = decodeURIComponent(u.pathname).replace(/^\/[^/]+\//, '');
    const q = u.searchParams; const b = await body(req);
    const xml = (s) => `<?xml version="1.0" encoding="UTF-8"?>${s}`;
    if (req.method === 'POST' && q.has('uploads')) { const id = 'UP' + crypto.randomBytes(4).toString('hex'); uploads.set(id, { key, parts: new Map() }); res.writeHead(200); return res.end(xml(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`)); }
    if (req.method === 'PUT' && q.has('partNumber')) { const up = uploads.get(q.get('uploadId')); up.parts.set(Number(q.get('partNumber')), b); res.writeHead(200, { etag: `"${crypto.createHash('md5').update(b).digest('hex')}"` }); return res.end(); }
    if (req.method === 'GET' && q.has('uploadId')) { const up = uploads.get(q.get('uploadId')); const parts = [...up.parts.entries()].sort((a, c) => a[0] - c[0]).map(([i, d]) => `<Part><PartNumber>${i}</PartNumber><ETag>"${crypto.createHash('md5').update(d).digest('hex')}"</ETag><Size>${d.length}</Size></Part>`).join(''); res.writeHead(200); return res.end(xml(`<ListPartsResult>${parts}<IsTruncated>false</IsTruncated></ListPartsResult>`)); }
    if (req.method === 'POST' && q.has('uploadId')) { const up = uploads.get(q.get('uploadId')); const order = [...b.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((m) => Number(m[1])); objects.set(up.key, Buffer.concat(order.map((i) => up.parts.get(i)))); res.writeHead(200); return res.end(xml('<CompleteMultipartUploadResult><Location>x</Location></CompleteMultipartUploadResult>')); }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
    if (req.method === 'HEAD') { const o = objects.get(key); if (!o) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-length': o.length }); return res.end(); }
    if (req.method === 'GET') { const o = objects.get(key); if (!o) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-length': o.length }); return res.end(o); }
    res.writeHead(400); res.end();
  });
  await new Promise((r) => s3.listen(0, '127.0.0.1', r));
  process.env.R2_ENDPOINT = `http://127.0.0.1:${s3.address().port}`;
  process.env.R2_ACCESS_KEY_ID = 'TESTKEYID'; process.env.R2_SECRET_ACCESS_KEY = 'testsecret'; process.env.R2_BUCKET = 'intake-test';

  const mi = require(path.join(DIST, 'server/src', 'mediaIntake.js'));
  const { migrate } = require(path.join(DIST, 'server/src', 'migrations.js'));
  const { query, closePool } = require(path.join(DIST, 'server/src', 'pg.js'));
  await migrate();
  const stamp = new Date().toISOString();
  const wipe = async () => {
    await query('ALTER TABLE engine_media_objects DISABLE TRIGGER USER').catch(() => undefined);
    await query('UPDATE engine_file_assets SET bucket_object_id = NULL').catch(() => undefined);
    await query('DELETE FROM engine_media_objects').catch(() => undefined);
    await query('ALTER TABLE engine_media_objects ENABLE TRIGGER USER').catch(() => undefined);
    await query('TRUNCATE engine_file_asset_history, engine_file_assets').catch(() => undefined);
    await query('DELETE FROM engine_media_intake_channels').catch(() => undefined);
  };
  const OWN = 'LOOP-1797400000000-OWN1';
  const BUILDER_CH = 'CBUILDERLOG1';
  try {
    const evBefore = (await query(`SELECT count(*)::int c FROM engine_events WHERE event_type = 'media_intake_stored'`)).rows[0].c;
    await wipe();
    for (const id of [mi.CATCH_ALL_LOOP, OWN]) {
      await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1,'destiny',$2::jsonb,'test',$3,$3) ON CONFLICT DO NOTHING`,
        [id, JSON.stringify({ loop_id: id, What: 'intake test', Status: 'Open' }), stamp]).catch(() => undefined);
    }
    await query(`INSERT INTO engine_builder_profiles (natural_id, fields, source, first_seen_at, updated_at) VALUES ($1,$2::jsonb,'test',$3,$3)`,
      [KAVIN, JSON.stringify({ user_id: KAVIN, name: 'Kavin Test' }), stamp]).catch(() => undefined);
    await query(`INSERT INTO engine_codex_submissions (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ('INTAKE-TEST-1','kavin',$1::jsonb,'test',$2,$2)`,
      [JSON.stringify({ 'Builder Channel ID': BUILDER_CH }), stamp]).catch(async (e) => { console.log('  (codex row insert: ' + e.message + ')'); });

    // unwatched
    let r = await mi.ingest({ slack_file: 'FINTAKE0001', channel: 'DDIRECTMSG01', user: KAVIN });
    assert.equal(r.skipped, 'channel_not_watched'); assert.equal(infoCalls, 0);
    await query(`INSERT INTO engine_media_intake_channels (channel_id, label, kind, active, added_by) VALUES ('COFFCHANNEL1','off','other',false,'test') ON CONFLICT (channel_id) DO UPDATE SET active=false`);
    r = await mi.ingest({ slack_file: 'FINTAKE0001', channel: 'COFFCHANNEL1', user: KAVIN });
    assert.equal(r.skipped, 'channel_not_watched'); assert.equal(infoCalls, 0);
    ok('a direct message and a channel switched off are left alone, and Slack is not even asked');
    assert.equal(await mi.watchedKind('CNEVERLISTED1'), 'other');
    ok('any other channel the bot is in (like #bha-coordination) is taken, with no watch-list entry');

    // watched via builder log channel: stored, small file under 25 MB
    r = await mi.ingest({ slack_file: 'FINTAKE0001', channel: BUILDER_CH, user: KAVIN, text: 'rack today' });
    assert.equal(r.ok, true, JSON.stringify(r)); assert.equal(r.stored, true);
    assert.equal(r.loop, mi.CATCH_ALL_LOOP);
    const o = (await query('SELECT * FROM engine_media_objects WHERE object_id = $1', [r.object_id])).rows[0];
    assert.equal(o.status, 'uploaded'); assert.equal(o.slack_file, 'FINTAKE0001'); assert.equal(o.intake, true);
    assert.ok(objects.size === 1 && [...objects.values()][0].equals(bytes));
    ok('a 3 MB builder photo is stored in the bucket (bytes match), on the catch-all loop, with a file record');

    assert.ok(o.asset_id);
    const fa = (await query('SELECT * FROM engine_file_assets WHERE asset_id = $1', [o.asset_id])).rows[0];
    assert.ok(fa);
    ok('it has a file record (FA-)');

    // duplicate event
    const before = infoCalls;
    const again = await Promise.all([mi.ingest({ slack_file: 'FINTAKE0001', channel: BUILDER_CH, user: KAVIN }), mi.ingest({ slack_file: 'FINTAKE0001', channel: BUILDER_CH, user: KAVIN })]);
    assert.ok(again.every((x) => x.stored && x.object_id === r.object_id));
    assert.equal((await query(`SELECT count(*)::int c FROM engine_media_objects WHERE slack_file = 'FINTAKE0001'`)).rows[0].c, 1);
    assert.equal(infoCalls, before);
    ok('the same Slack file twice (even at once) is stored once');

    // library read for Media Twin
    const lib = await require(path.join(DIST, 'server/src', 'bigMedia.js')).library();
    const mine = lib.find((x) => x.object_id === r.object_id);
    assert.ok(mine && mine.kind === 'picture' && mine.approved_for_posts === false && mine.asset_id);
    ok('the bucket library lists the stored photo with its file record and says it is not approved for posts');

    // never linked
    assert.notEqual(o.status, 'linked');
    ok('stored is not approved: the object is not linked');

    // non media
    r = await mi.ingest({ slack_file: 'FINTAKE0003', channel: BUILDER_CH, user: KAVIN });
    assert.equal(r.skipped, 'not_image_or_video');
    ok('a PDF is left alone');

    // stranger
    r = await mi.ingest({ slack_file: 'FINTAKE0004', channel: BUILDER_CH, user: STRANGER });
    assert.equal(r.skipped, 'uploader_not_a_person');
    assert.equal((await query(`SELECT count(*)::int c FROM engine_media_objects WHERE slack_file = 'FINTAKE0004'`)).rows[0].c, 0);
    ok('a file from someone with no profile is skipped, not stored under a guess');

    // sandbox + loop named
    r = await mi.ingest({ slack_file: 'FINTAKE0005', channel: mi.SANDBOX_CHANNEL, user: KAVIN, text: `for ${OWN} please` });
    assert.equal(r.stored, true, JSON.stringify(r)); assert.equal(r.loop, OWN); assert.equal(r.loop_named_in_message, true);
    ok('the sandbox is always watched, and a LOOP- id in the message picks the loop');

    // channel row (vfarm) and dry run
    const refused = await mi.setChannel({ channel_id: 'CVFARMCHAN01', kind: 'vfarm', requester_user_id: KAVIN });
    assert.equal(refused.ok, false); assert.equal(refused.reason, 'not_permitted');
    await mi.setChannel({ channel_id: 'CVFARMCHAN01', kind: 'vfarm', label: 'vfarm', requester_user_id: DESTINY });
    r = await mi.ingest({ slack_file: 'FINTAKE0002', channel: 'CVFARMCHAN01', user: KAVIN, dry_run: true });
    assert.equal(r.dry_run, true); assert.equal(r.would_store.kind, 'vfarm');
    assert.equal((await query(`SELECT count(*)::int c FROM engine_media_objects WHERE slack_file = 'FINTAKE0002'`)).rows[0].c, 0);
    ok('only Destiny or Jason add a channel; a dry run on it stores nothing');

    const ev = (await query(`SELECT count(*)::int c FROM engine_events WHERE event_type = 'media_intake_stored'`)).rows[0].c;
    assert.equal(ev - evBefore, 2);
    ok('each stored file is one media_intake_stored event');
  } finally {
    await wipe();
    await query(`DELETE FROM engine_loops WHERE natural_id = ANY($1)`, [[mi.CATCH_ALL_LOOP, OWN]]).catch(() => undefined);
    await query(`DELETE FROM engine_codex_submissions WHERE natural_id = 'INTAKE-TEST-1'`).catch(() => undefined);
    await query(`DELETE FROM engine_builder_profiles WHERE natural_id = $1`, [KAVIN]).catch(() => undefined);
    slack.close(); s3.close();
    await closePool();
  }
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
