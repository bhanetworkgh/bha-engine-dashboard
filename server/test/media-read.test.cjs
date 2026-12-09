/**
 * The media read and loop proof attachment (9 Dec 2026, 97UU): which files are media, what the model is told,
 * which thread files become proof records and with whose words, and that a file record counts only when
 * captioned. Pure: no network, no database, no model.  Run with:  npm run test:media-read
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const m = require(path.join(DIST, 'server/src', 'mediaRead.js'));
const h = require(path.join(DIST, 'server/src', 'hardwarePaySop.js'));
let n = 0;
const ok = (msg) => { n += 1; console.log('  ok  ' + msg); };

// 1. What is media.
assert.equal(m.mediaKindOf('image/jpeg', 'IMG_1.jpg'), 'image');
assert.equal(m.mediaKindOf('', 'IMG_20261207_111350.jpg'), 'image');
assert.equal(m.mediaKindOf('video/mp4', 'clip.mp4'), 'video');
assert.equal(m.mediaKindOf('application/octet-stream', 'valve.mov'), 'video');
assert.equal(m.mediaKindOf('audio/mp4', 'audio_message.m4a'), 'audio');
assert.equal(m.mediaKindOf('application/pdf', 'report.pdf'), null);
ok('pictures, videos and recordings are told apart from documents');

// 2. The mime type sent to the model.
assert.equal(m.mimeFor('image', 'image/png', 'a.png'), 'image/png');
assert.equal(m.mimeFor('image', 'application/octet-stream', 'a.jpeg'), 'image/jpeg');
assert.equal(m.mimeFor('video', '', 'v.mov'), 'video/quicktime');
assert.equal(m.mimeFor('video', null, 'v'), 'video/mp4');
ok('the mime type follows the file, never octet-stream');

// 3. The instruction: what is visible, nothing more, and the question bounded by it.
const p = m.promptFor('image', 'does it show the box wired?');
assert.match(p, /only what is actually visible/);
assert.match(p, /do not say something works or is finished unless that is plainly shown/i);
assert.match(p, /does it show the box wired\?/);
assert.match(p, /say so/);
assert.match(m.promptFor('video'), /what moves or changes/);
assert.match(m.NOT_PROOF, /not proof/);
ok('the model is told to describe only what is visible and never to call it working or finished');

// 4. Slack's mrkdwn as plain words.
assert.equal(h.plainText('<@U0A9V97949F|Jason Bays> loop <https://x.y/z|the thread> &amp; <#C123|bha-coordination>'), '@Jason Bays loop the thread & #bha-coordination');
assert.equal(h.plainText('cc <@U0AEW3TBYH1>'), 'cc @Destiny');
ok('mentions, links and channels read as their labels');

// 5. Thread files: only the executor's or owner's photos and videos, with their own words.
const LOOP = 'LOOP-1795456936085-97UU';
const accept = new Set(['U0BNQGG020Y', 'U0AF011R821']);
const messages = [
  { user: 'U0BNQGG020Y', ts: '1796739681.509019', text: `<@U0A9V97949F> Loop: ${LOOP}. 97UU: solenoid valve at rack video + UNO box photo set for 23 Nov proof.`, files: [
    { id: 'F0CQP9GE38U', name: 'video_clip.mp4', mimetype: 'video/mp4' },
    { id: 'F0CQDB9FX3M', name: 'IMG_20261124_101751.jpg', mimetype: 'image/jpeg' },
  ] },
  { user: 'U0BNQGG020Y', ts: '1796739690.000100', text: '', files: [{ id: 'F0CQ46WCKMM', name: 'IMG_20261207_111350.jpg', mimetype: 'image/jpeg' }] },
  { user: 'U0BNQGG020Y', ts: '1796739695.000100', text: '', files: [{ id: 'F0DOC0000001', name: 'notes.pdf', mimetype: 'application/pdf' }] },
  { user: 'U0SOMEONE01', ts: '1796739700.000100', text: `${LOOP} here is mine`, files: [{ id: 'F0OTHER0001', name: 'x.jpg', mimetype: 'image/jpeg' }] },
  { bot_id: 'B1', user: 'U0BNQGG020Y', ts: '1796739710.000100', text: LOOP, files: [{ id: 'F0BOT000001', name: 'b.jpg', mimetype: 'image/jpeg' }] },
];
const files = h.proofFiles(messages, 'C0ASMPYQLG3', LOOP, accept);
assert.deepEqual(files.map((f) => f.file_id), ['F0CQP9GE38U', 'F0CQDB9FX3M', 'F0CQ46WCKMM']);
assert.match(files[0].caption, /^@Jason Loop: LOOP-1795456936085-97UU\. 97UU: solenoid valve/);
assert.equal(files[0].message_link, 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1796739681509019');
assert.equal(files[2].caption, files[0].caption, 'a file posted with no words takes the poster\'s closure note in that thread');
assert.equal(files[2].message_link, 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1796739690000100');
ok('only the executor\'s or owner\'s photos and videos are taken, never a bot\'s, another person\'s or a document');
ok('each is captioned with the poster\'s own words: its message, else their note naming the loop');

const bare = h.proofFiles([{ user: 'U0BNQGG020Y', ts: '1.2', text: 'here', files: [{ id: 'F0BARE00001', name: 'a.jpg', mimetype: 'image/jpeg' }] }], 'C0ASMPYQLG3', LOOP, accept);
assert.equal(bare[0].caption, null);
ok('a file with no words of the builder\'s naming the loop gets no caption, never one made up');

// 6. A file record counts only when captioned.
const asset = (over) => ({ asset_id: 'FA-1-AAAA', media_kind: 'image', file_name: 'a.jpg', url: null, uploader_id: 'U0BNQGG020Y', caption: null, mirror_evidence_id: null, source_kind: 'slack_file', ...over });
assert.equal(h.assetArtifact(asset({})).kind, 'other');
assert.equal(h.assetArtifact(asset({ caption: 'UNO box printed, mounted and wired, photo posted by Kavin' })).kind, 'photo');
assert.equal(h.assetArtifact(asset({ media_kind: 'video', caption: 'Solenoid valve working at the rack, video by Kavin' })).kind, 'video');
assert.equal(h.assetArtifact(asset({})).source, 'asset');
ok('a file record counts toward the SOP only with a person\'s caption');

// 7. Thread links from a record.
assert.equal(h.threadLink('C0ASMPYQLG3', '1796739681.509019'), 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1796739681509019');
assert.equal(h.threadLink(null, '1.2'), null);
assert.equal(h.threadLink('C0ASMPYQLG3', 'x'), null);
ok('a record\'s thread is found again from its channel and ts');

console.log(`\nmedia-read: ${n} checks passed`);
