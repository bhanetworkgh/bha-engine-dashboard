/**
 * Big media (files over 25 MB in a private bucket): the pure rules, then the real upload path against an in-process
 * S3 stand-in that checks the signatures and the clock the way a bucket does.
 *   T1  a 90 MB upload reads back with a matching checksum (and a wrong checksum is rejected and removed)
 *   T2  a 600 MB upload is refused with a reason, and so is a small one
 *   T3  a signed link works, then fails after 5 minutes
 *   T4  a finished upload is kept past 30 days, linked or not; one that never finished is cleared (shortened clock)
 * Part 2 needs a local database whose name ends in _test and refuses anything else.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const bm = require(path.join(DIST, 'server/src', 'bigMedia.js'));

let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const reason = async (p, r) => assert.rejects(p, (x) => { assert.equal(x.reason, r, `expected ${r}, got ${x.reason}: ${x.message}`); return true; });

const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';
const KAVIN = 'U0TESTKAVIN';
const MiB = 1024 * 1024;

(async () => {
  /* ---------------------------------------------------------------- part 1: pure */
  // AWS's published presigned-URL example.
  const vec = bm.presignV4('GET', 'https://examplebucket.s3.amazonaws.com/test.txt',
    { keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' }, 86400, new Date('2013-05-24T00:00:00Z'));
  assert.ok(vec.includes('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'), vec);
  ok('SigV4 presign matches the AWS published test vector');

  // T2: size rules
  assert.equal(bm.sizeRefusal(600 * MiB).reason, 'too_large');
  assert.equal(bm.sizeRefusal(600 * MiB).status, 413);
  assert.match(bm.sizeRefusal(600 * MiB).message, /500 MB/);
  assert.equal(bm.sizeRefusal(500 * MiB + 1).reason, 'too_large');
  assert.equal(bm.sizeRefusal(500 * MiB), null);
  assert.equal(bm.sizeRefusal(25 * MiB + 1), null);
  assert.equal(bm.sizeRefusal(25 * MiB), null);
  assert.equal(bm.sizeRefusal(1), null);
  assert.equal(bm.sizeRefusal(0).reason, 'bad_size');
  assert.equal(bm.sizeRefusal(NaN).reason, 'bad_size');
  ok('T2 size rules: 600 MB refused too_large with a reason, small files are allowed too (every photo and video goes to the bucket), 500 MB allowed');

  // provider config: keys are environment only
  for (const k of Object.keys(process.env)) if (/^(R2_|B2_)/.test(k)) delete process.env[k];
  assert.equal(bm.providers().length, 0);
  assert.equal(bm.configured().configured, false);
  assert.ok(bm.configured().missing.includes('R2_BUCKET'));
  process.env.R2_ACCESS_KEY_ID = 'k'; process.env.R2_SECRET_ACCESS_KEY = 's'; process.env.R2_BUCKET = 'b';
  process.env.R2_ACCOUNT_ID = 'abc123';
  assert.equal(bm.providers()[0].endpoint, 'https://abc123.r2.cloudflarestorage.com');
  assert.equal(bm.providers()[0].provider, 'r2');
  delete process.env.R2_ACCOUNT_ID;
  process.env.R2_ENDPOINT = 'http://evil.example.com';
  assert.throws(() => bm.providers(), (e) => e.reason === 'bad_endpoint');
  for (const k of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ENDPOINT']) delete process.env[k];
  ok('providers: read from the environment only, https required, nothing configured says what is missing');

  const url = process.env.DATABASE_URL || '';
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
    console.log(`\n${n} checks passed (part 2 skipped: DATABASE_URL must be a local database whose name ends in _test)`);
    return;
  }

  /* ---------------------------------------------------------------- part 2: database + S3 stand-in */
  const { migrate } = require(path.join(DIST, 'server/src', 'migrations.js'));
  const { query, closePool } = require(path.join(DIST, 'server/src', 'pg.js'));
  const fa = require(path.join(DIST, 'server/src', 'fileAssets.js'));
  const ev = require(path.join(DIST, 'server/src', 'evidence.js'));
  await migrate();

  // ---- S3 stand-in: verifies presigned signatures and expiry on its own clock
  const CREDS = { keyId: 'TESTKEYID', secret: 'testsecret/abc', region: 'auto' };
  let now = () => new Date();
  const objects = new Map(); // key -> Buffer
  const uploads = new Map(); // uploadId -> { key, parts: Map<n, Buffer> }
  const reqLog = [];
  const body = (req) => new Promise((res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => res(Buffer.concat(c))); });
  const xml = (s) => `<?xml version="1.0" encoding="UTF-8"?>${s}`;
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, `http://${req.headers.host}`);
    const key = decodeURIComponent(u.pathname).replace(/^\/[^/]+\//, '');
    const deny = (code, msg) => { res.writeHead(code, { 'content-type': 'application/xml' }); res.end(xml(`<Error><Code>${msg}</Code></Error>`)); };
    const sig = u.searchParams.get('X-Amz-Signature');
    if (sig) {
      const date = u.searchParams.get('X-Amz-Date');
      const expires = Number(u.searchParams.get('X-Amz-Expires'));
      const t = new Date(date.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));
      if (now().getTime() > t.getTime() + expires * 1000) return deny(403, 'AccessDenied-Expired');
      const extra = [...u.searchParams.entries()].filter(([k]) => !k.startsWith('X-Amz-'));
      const expect = bm.presignV4(req.method, `http://${req.headers.host}${u.pathname}`, CREDS, expires, t, extra);
      if (new URL(expect).searchParams.get('X-Amz-Signature') !== sig) return deny(403, 'SignatureDoesNotMatch');
    } else if (!/^AWS4-HMAC-SHA256 Credential=TESTKEYID\//.test(req.headers.authorization || '')) {
      return deny(403, 'AccessDenied-NoAuth');
    }
    reqLog.push(`${req.method} ${u.pathname}${u.search.slice(0, 40)}`);
    const q = u.searchParams;
    const b = await body(req);
    if (req.method === 'POST' && q.has('uploads')) {
      const id = 'UP' + crypto.randomBytes(4).toString('hex');
      uploads.set(id, { key, parts: new Map() });
      res.writeHead(200); return res.end(xml(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`));
    }
    if (req.method === 'PUT' && q.has('partNumber')) {
      const up = uploads.get(q.get('uploadId'));
      if (!up) return deny(404, 'NoSuchUpload');
      up.parts.set(Number(q.get('partNumber')), b);
      res.writeHead(200, { etag: `"${crypto.createHash('md5').update(b).digest('hex')}"` }); return res.end();
    }
    if (req.method === 'GET' && q.has('uploadId')) {
      const up = uploads.get(q.get('uploadId'));
      if (!up) return deny(404, 'NoSuchUpload');
      const parts = [...up.parts.entries()].sort((a, c) => a[0] - c[0])
        .map(([i, d]) => `<Part><PartNumber>${i}</PartNumber><ETag>"${crypto.createHash('md5').update(d).digest('hex')}"</ETag><Size>${d.length}</Size></Part>`).join('');
      res.writeHead(200); return res.end(xml(`<ListPartsResult>${parts}<IsTruncated>false</IsTruncated></ListPartsResult>`));
    }
    if (req.method === 'POST' && q.has('uploadId')) {
      const up = uploads.get(q.get('uploadId'));
      if (!up) return deny(404, 'NoSuchUpload');
      const order = [...b.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((m) => Number(m[1]));
      objects.set(up.key, Buffer.concat(order.map((i) => up.parts.get(i))));
      uploads.delete(q.get('uploadId'));
      res.writeHead(200); return res.end(xml('<CompleteMultipartUploadResult><Location>x</Location></CompleteMultipartUploadResult>'));
    }
    if (req.method === 'DELETE' && q.has('uploadId')) { uploads.delete(q.get('uploadId')); res.writeHead(204); return res.end(); }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
    if (req.method === 'HEAD') {
      const o = objects.get(key);
      if (!o) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-length': o.length }); return res.end();
    }
    if (req.method === 'GET') {
      const o = objects.get(key);
      if (!o) return deny(404, 'NoSuchKey');
      res.writeHead(200, { 'content-length': o.length }); return res.end(o);
    }
    deny(400, 'Unsupported');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  process.env.R2_ENDPOINT = `http://127.0.0.1:${port}`;
  process.env.R2_ACCESS_KEY_ID = CREDS.keyId; process.env.R2_SECRET_ACCESS_KEY = CREDS.secret; process.env.R2_BUCKET = 'bha-large-media-test';
  bm.setClock(() => now());
  assert.equal(bm.providers()[0].provider, 'test');

  const loops = ['LOOP-1797355179007-BMT1'];
  const stamp = new Date().toISOString();
  try {
    await query('TRUNCATE engine_file_asset_history, engine_file_assets, engine_media_objects');
    await query('DELETE FROM engine_media_objects').catch(async () => {
      // the guard trigger refuses deletes; clear by dropping it for the test database only
      await query('ALTER TABLE engine_media_objects DISABLE TRIGGER USER'); await query('DELETE FROM engine_media_objects'); await query('ALTER TABLE engine_media_objects ENABLE TRIGGER USER');
    });
    await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1,'destiny',$2::jsonb,'test',$3,$3)`,
      [loops[0], JSON.stringify({ loop_id: loops[0], What: 'big media test', Status: 'Open' }), stamp]);
    await query(`INSERT INTO engine_builder_profiles (natural_id, fields, source, first_seen_at, updated_at) VALUES ($1,$2::jsonb,'test',$3,$3)`,
      [KAVIN, JSON.stringify({ user_id: KAVIN, name: 'Kavin Test' }), stamp]).catch(() => undefined);

    // ---- not configured / refusals through begin
    const saved = { ...process.env };
    delete process.env.R2_BUCKET;
    await reason(bm.begin({ file_name: 'a.mp4', size_bytes: 90 * MiB, requester_user_id: DESTINY }), 'not_configured');
    process.env.R2_BUCKET = saved.R2_BUCKET;
    await reason(bm.begin({ file_name: 'a.mp4', size_bytes: 600 * MiB, requester_user_id: DESTINY }), 'too_large');
    await reason(bm.begin({ file_name: 'a.mp4', size_bytes: 90 * MiB, requester_user_id: 'U0NOBODY0000' }), 'not_permitted');
    assert.equal(objects.size, 0);
    ok('begin refuses: unconfigured, 600 MB (T2 through the real call, nothing reached the bucket), unknown requester');

    // ---- T1: 90 MB upload, matching checksum
    const big = crypto.randomBytes(90 * MiB);
    const sha = crypto.createHash('sha256').update(big).digest('hex');
    const b1 = await bm.begin({ file_name: 'cooler video.mp4', content_type: 'video/mp4', size_bytes: big.length, sha256: sha, requester_user_id: DESTINY });
    assert.equal(b1.parts.length, 6);
    assert.equal(b1.object.status, 'pending');
    assert.equal(b1.object.provider, 'test');
    // incomplete -> complete is refused, resume lists the rest
    const putPart = async (p, data) => {
      const r = await fetch(p.url, { method: 'PUT', body: data });
      assert.equal(r.status, 200, `part ${p.part} PUT ${r.status}`);
    };
    const slice = (p) => big.subarray((p.part - 1) * bm.RULE.part_size, (p.part - 1) * bm.RULE.part_size + p.bytes);
    for (const p of b1.parts.slice(0, 3)) await putPart(p, slice(p));
    await reason(bm.complete(b1.object.object_id), 'parts_missing');
    const rs = await bm.resume(b1.object.object_id);
    assert.deepEqual(rs.parts_done, [1, 2, 3]);
    assert.deepEqual(rs.parts.map((p) => p.part), [4, 5, 6]);
    for (const p of rs.parts) await putPart(p, slice(p));
    const done = await bm.complete(b1.object.object_id);
    assert.equal(done.object.status, 'uploaded');
    assert.equal(done.object.verified_sha256, sha);
    assert.equal(done.checksum.matched_declared, true);
    assert.ok(objects.get(b1.object.object_key).equals(big));
    assert.equal((await bm.complete(b1.object.object_id)).already, true);
    ok('T1 a 90 MB upload (6 parts, resumed after 3) reads back with a matching checksum; complete is idempotent');

    // a wrong declared checksum is rejected and the object removed
    const small = crypto.randomBytes(30 * MiB);
    const bad = await bm.begin({ file_name: 'bad.mp4', size_bytes: small.length, sha256: '0'.repeat(64), requester_user_id: DESTINY });
    for (const p of bad.parts) await putPart(p, small.subarray((p.part - 1) * bm.RULE.part_size, (p.part - 1) * bm.RULE.part_size + p.bytes));
    await reason(bm.complete(bad.object.object_id), 'rejected');
    assert.equal(objects.has(bad.object.object_key), false);
    assert.equal((await bm.get(bad.object.object_id)).status, 'rejected');
    ok('T1b a checksum that does not match is rejected, the object is deleted from the bucket and the record says why');

    // ---- T3: signed link works, then fails after 5 minutes
    const sl = await bm.signedLink(b1.object.object_id, 3600);
    assert.equal(sl.expires_in, 300);
    const r1 = await fetch(sl.url);
    assert.equal(r1.status, 200);
    assert.equal(Buffer.from(await r1.arrayBuffer()).length, big.length);
    const d = new URL(sl.url).searchParams.get('X-Amz-Date'); // signing time, not the time the 90 MB read finished
    const t0 = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(9, 11), +d.slice(11, 13), +d.slice(13, 15));
    now = () => new Date(t0 + 299_000);
    assert.equal((await fetch(sl.url)).status, 200);
    now = () => new Date(t0 + 301_000);
    assert.equal((await fetch(sl.url)).status, 403);
    now = () => new Date();
    await reason(bm.signedLink(bad.object.object_id), 'not_readable');
    ok('T3 a signed link reads the file, still works at 299 s, and fails at 301 s; a rejected object has no link; the ttl is capped at 5 minutes');

    // ---- link needs the caption and a mirror EV; then immutable
    const reg = await fa.register({ slack_file: 'F0TESTBIG001', loop_ids: loops, uploader_id: KAVIN, requester_user_id: JASON, rack_id: 'P1-RACK' },
      { via: 'test', describe: async () => ({ file_name: 'cooler.mp4', content_type: 'video/mp4', url: 'https://files.slack.com/x', camera_time: null, created_time: null }) });
    const asset = reg.asset;
    await reason(bm.link({ object_id: b1.object.object_id, asset_id: asset.asset_id, requester_user_id: DESTINY }), 'not_proof');
    const mirror = await ev.save({ name: 'big-media-transcript-test-' + Date.now(), proves: 'Cooler video run text mirror', author_id: KAVIN, requester_user_id: DESTINY, text: 'Cooler video, compressor cycles on at 4 C. Run ' + Date.now(), file_name: 'cooler.md', test: true }, { via: 'test' });
    await fa.label({ asset_id: asset.asset_id, requester_user_id: JASON, mirror_evidence_id: mirror.record.evidence_id, reason: 'transcript saved' }, { via: 'test' });
    const e2 = await bm.link({ object_id: b1.object.object_id, asset_id: asset.asset_id, requester_user_id: DESTINY }).catch((x) => x);
    assert.equal(e2.reason, 'not_proof', 'a mirror alone is not enough, the uploader caption is needed');
    assert.ok(e2.extra.problems.some((p) => /caption/.test(p)));
    await fa.label({ asset_id: asset.asset_id, requester_user_id: KAVIN, caption: 'Cooler door open, compressor running, 4 C on the display' }, { via: 'test' });
    const linked = await bm.link({ object_id: b1.object.object_id, asset_id: asset.asset_id, requester_user_id: DESTINY });
    assert.equal(linked.object.status, 'linked');
    assert.equal(linked.evidence_id, mirror.record.evidence_id);
    assert.equal((await bm.link({ object_id: b1.object.object_id, asset_id: asset.asset_id, requester_user_id: DESTINY })).already, true);
    const row = await query('SELECT bucket_object_id FROM engine_file_assets WHERE asset_id = $1', [asset.asset_id]);
    assert.equal(row.rows[0].bucket_object_id, b1.object.object_id);
    ok('link refuses without the uploader caption and a text EV (not_proof), then ties the bytes to the file record and the EV; repeat is idempotent');

    await assert.rejects(query(`UPDATE engine_media_objects SET file_name = 'x' WHERE object_id = $1`, [b1.object.object_id]), /linked|immutable/i);
    await assert.rejects(query(`DELETE FROM engine_media_objects WHERE object_id = $1`, [b1.object.object_id]), /linked|immutable|delete/i);
    ok('a linked object is immutable: no edit and no delete (database trigger)');

    // ---- T4: a finished upload is kept, linked or not; an unfinished one is cleared at 30 days
    const keep = await bm.begin({ file_name: 'unlinked.mp4', size_bytes: 30 * MiB, requester_user_id: DESTINY });
    const data = crypto.randomBytes(30 * MiB);
    for (const p of keep.parts) await putPart(p, data.subarray((p.part - 1) * bm.RULE.part_size, (p.part - 1) * bm.RULE.part_size + p.bytes));
    await bm.complete(keep.object.object_id);
    assert.ok(objects.has(keep.object.object_key));
    const half = await bm.begin({ file_name: 'never-finished.mp4', size_bytes: 30 * MiB, requester_user_id: DESTINY });
    const early = await bm.sweep(new Date(Date.now() + 29 * 86_400_000));
    assert.equal(early.expired.includes(half.object.object_id), false);
    const day31 = new Date(Date.now() + 31 * 86_400_000);
    now = () => day31;
    const swept = await bm.sweep(day31);
    assert.ok(swept.expired.includes(half.object.object_id), JSON.stringify(swept));
    assert.equal((await bm.get(half.object.object_id)).status, 'expired');
    assert.equal(swept.failed.length, 0);
    assert.equal(swept.expired.includes(keep.object.object_id), false);
    assert.ok(objects.has(keep.object.object_key), 'a finished upload nobody linked stays in the bucket');
    assert.equal((await bm.get(keep.object.object_id)).status, 'uploaded');
    assert.equal((await bm.get(b1.object.object_id)).status, 'linked');
    assert.ok(objects.has(b1.object.object_key), 'the linked object stays in the bucket');
    now = () => new Date();
    ok('T4 at 29 days nothing goes; at 31 days only the upload that never finished is cleared; finished ones stay, linked or not');
  } finally {
    await query('ALTER TABLE engine_media_objects DISABLE TRIGGER USER').catch(() => undefined);
    await query('DELETE FROM engine_media_objects').catch(() => undefined);
    await query('ALTER TABLE engine_media_objects ENABLE TRIGGER USER').catch(() => undefined);
    await query('UPDATE engine_file_assets SET bucket_object_id = NULL').catch(() => undefined);
    await query('TRUNCATE engine_file_asset_history, engine_file_assets, engine_media_objects').catch(() => undefined);
    await query('DELETE FROM engine_loops WHERE natural_id = ANY($1)', [loops]).catch(() => undefined);
    await query('DELETE FROM engine_builder_profiles WHERE natural_id = $1', [KAVIN]).catch(() => undefined);
    bm.setClock(null);
    server.close();
    await closePool();
  }
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
