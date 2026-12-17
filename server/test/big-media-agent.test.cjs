/**
 * Big media, the agent door (Genie moves a tagged Slack video to the bucket). The limits are the whole point:
 * a record and a loop are required, only the poster (or Destiny or Jason) can have a file copied, a file already
 * copied is never copied twice, and the person-only signed link stays person-only. Slack is a local stand-in.
 * Needs a local database whose name ends in _test.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');

const url = process.env.DATABASE_URL || '';
if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url) || !/_test(\?|$)/.test(url)) {
  console.log('0 checks passed (part 2 skipped: DATABASE_URL must be a local database whose name ends in _test)');
  process.exit(0);
}

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const DESTINY = 'U0AEW3TBYH1';
const KAVIN = 'U0TESTKAVIN';
const OTHER = 'U0TESTOTHER';
const MiB = 1024 * 1024;
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };
const reason = async (p, r) => assert.rejects(p, (x) => { assert.equal(x.reason, r, `expected ${r}, got ${x.reason}: ${x.message}`); return true; });

(async () => {
  // Slack stand-in: files.info answers from this table. Set before the modules load (they read the env at load).
  const files = {
    F0AGENT0001: { id: 'F0AGENT0001', name: 'rack.mp4', size: 90 * MiB, user: KAVIN, mimetype: 'video/mp4', shares: { public: { C123: [{ ts: '1.1' }] } } },
    F0AGENT0002: { id: 'F0AGENT0002', name: 'private.mp4', size: 90 * MiB, user: KAVIN, mimetype: 'video/mp4', shares: {} },
    F0AGENT0003: { id: 'F0AGENT0003', name: 'again.mp4', size: 91 * MiB, user: KAVIN, mimetype: 'video/mp4', shares: { public: { C123: [{ ts: '1.2' }] } } },
    F0AGENT0004: { id: 'F0AGENT0004', name: 'has-copy.mp4', size: 92 * MiB, user: KAVIN, mimetype: 'video/mp4', shares: { public: { C123: [{ ts: '1.3' }] } } },
  };
  const slack = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const id = new URLSearchParams(body).get('file');
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(files[id] ? { ok: true, file: files[id] } : { ok: false, error: 'file_not_found' }));
    });
  });
  await new Promise((r) => slack.listen(0, '127.0.0.1', r));
  process.env.SLACK_API_URL = `http://127.0.0.1:${slack.address().port}`;
  process.env.SLACK_BAYS_BOT_TOKEN = 'xoxb-test';
  process.env.R2_ACCOUNT_ID = 'abc123'; process.env.R2_ACCESS_KEY_ID = 'k'; process.env.R2_SECRET_ACCESS_KEY = 's'; process.env.R2_BUCKET = 'b';

  const bm = require(path.join(DIST, 'server/src', 'bigMedia.js'));
  const { migrate } = require(path.join(DIST, 'server/src', 'migrations.js'));
  const { query, closePool } = require(path.join(DIST, 'server/src', 'pg.js'));
  const fa = require(path.join(DIST, 'server/src', 'fileAssets.js'));
  await migrate();

  const loop = 'LOOP-1797355179007-AGT1';
  const stamp = new Date().toISOString();
  const wipe = async () => {
    await query('ALTER TABLE engine_media_objects DISABLE TRIGGER USER').catch(() => undefined);
    await query('UPDATE engine_file_assets SET bucket_object_id = NULL').catch(() => undefined);
    await query('DELETE FROM engine_media_objects').catch(() => undefined);
    await query('ALTER TABLE engine_media_objects ENABLE TRIGGER USER').catch(() => undefined);
    await query('TRUNCATE engine_file_asset_history, engine_file_assets, engine_media_objects').catch(() => undefined);
  };
  try {
    await wipe();
    await query(`INSERT INTO engine_loops (natural_id, builder_id, fields, source, first_seen_at, updated_at) VALUES ($1,'destiny',$2::jsonb,'test',$3,$3)`,
      [loop, JSON.stringify({ loop_id: loop, What: 'agent copy test', Status: 'Open' }), stamp]);
    for (const id of [KAVIN, OTHER]) {
      await query(`INSERT INTO engine_builder_profiles (natural_id, fields, source, first_seen_at, updated_at) VALUES ($1,$2::jsonb,'test',$3,$3)`,
        [id, JSON.stringify({ user_id: id, name: 'Test ' + id }), stamp]).catch(() => undefined);
    }
    const reg = async (sf) => (await fa.register({ slack_file: sf, loop_ids: [loop], uploader_id: KAVIN, requester_user_id: DESTINY },
      { via: 'test', describe: async () => ({ file_name: files[sf].name, content_type: 'video/mp4', url: 'https://files.slack.com/x', camera_time: null, created_time: null }) })).asset;
    const a1 = await reg('F0AGENT0001');
    const a2 = await reg('F0AGENT0002');
    const a3 = await reg('F0AGENT0003');
    const a4 = await reg('F0AGENT0004');
    const base = { slack_file: 'F0AGENT0001', requester_user_id: KAVIN, by_agent: true, asset_id: a1.asset_id, loop_id: loop };

    await reason(bm.fromSlack({ ...base, asset_id: undefined }), 'agent_needs_record');
    await reason(bm.fromSlack({ ...base, loop_id: undefined }), 'agent_needs_record');
    await reason(bm.fromSlack({ ...base, asset_id: 'FA-0-NOPE' }), 'asset_not_found');
    await reason(bm.fromSlack({ ...base, asset_id: a3.asset_id }), 'asset_mismatch');
    await reason(bm.fromSlack({ ...base, loop_id: 'LOOP-1-WRNG' }), 'loop_mismatch');
    ok('an agent copy needs an existing file record for that very file, on the named loop');

    await reason(bm.fromSlack({ ...base, requester_user_id: OTHER }), 'not_the_poster');
    ok('a person who did not post the file cannot have it copied');

    await reason(bm.fromSlack({ ...base, slack_file: 'F0AGENT0002', asset_id: a2.asset_id }), 'not_shared');
    ok('a file not shared in a channel is refused');

    // already copied: the record has its bucket copy, nothing downloads
    await query(`INSERT INTO engine_media_objects (object_id, provider, bucket, object_key, file_name, content_type, size_bytes, part_size, status, uploader_id, uploaded_at)
      VALUES ('MO-1-AAAA','test','b','media/MO-1-AAAA/has-copy.mp4','has-copy.mp4','video/mp4',$1,16777216,'uploaded',$2,now())`, [92 * MiB, KAVIN]);
    await query(`UPDATE engine_file_assets SET bucket_object_id = 'MO-1-AAAA' WHERE asset_id = $1`, [a4.asset_id]);
    const had = await bm.fromSlack({ ...base, slack_file: 'F0AGENT0004', asset_id: a4.asset_id });
    assert.equal(had.already, true);
    assert.equal(had.object.object_id, 'MO-1-AAAA');
    ok('a record that already has its bucket copy answers with it and copies nothing');

    // same name and size already in the bucket: not copied twice
    await query(`INSERT INTO engine_media_objects (object_id, provider, bucket, object_key, file_name, content_type, size_bytes, part_size, status, uploader_id, uploaded_at)
      VALUES ('MO-2-BBBB','test','b','media/MO-2-BBBB/again.mp4','again.mp4','video/mp4',$1,16777216,'uploaded',$2,now())`, [91 * MiB, KAVIN]);
    const dup = await bm.fromSlack({ ...base, slack_file: 'F0AGENT0003', asset_id: a3.asset_id });
    assert.equal(dup.already, true);
    assert.equal(dup.object.object_id, 'MO-2-BBBB');
    ok('the same file (name and size) already in the bucket is never copied twice');

    // Destiny may copy another person's file (past the poster check; it then meets the same-size duplicate)
    const boss = await bm.fromSlack({ ...base, slack_file: 'F0AGENT0003', asset_id: a3.asset_id, requester_user_id: DESTINY });
    assert.equal(boss.already, true);
    ok('Destiny can have another person\'s file copied');

    // link by an agent: only the uploader (or Destiny/Jason)
    await reason(bm.link({ object_id: 'MO-2-BBBB', asset_id: a3.asset_id, requester_user_id: OTHER, by_agent: true }), 'not_the_uploader');
    ok('an agent link is refused for anyone but the file record\'s uploader, Destiny or Jason');

    // the signed link handler stays person-only on an agent token
    const tools = require(path.join(DIST, 'server/src/mcp', 'bigMediaTools.js'));
    const src = require('node:fs').readFileSync(path.join(__dirname, '../src/mcp/bigMediaTools.ts'), 'utf8');
    assert.match(src, /AGENT_OK = new Set\(\['big_media_from_slack', 'link_big_media'\]\)/);
    assert.ok(!/AGENT_OK[^\n]*big_media_signed_link/.test(src));
    assert.ok(tools);
    ok('big_media_signed_link is not on the agent allow-list');
  } finally {
    await wipe();
    await query('DELETE FROM engine_loops WHERE natural_id = $1', [loop]).catch(() => undefined);
    await query('DELETE FROM engine_builder_profiles WHERE natural_id = ANY($1)', [[KAVIN, OTHER]]).catch(() => undefined);
    slack.close();
    await closePool();
  }
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
