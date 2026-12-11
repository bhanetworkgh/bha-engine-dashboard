/*
 * append_sop (11 Dec 2026, Destiny; Jason, C0AFR4BH9UH 1796926139.700239). The pure rule: a section goes at the end
 * of the text as it is, an SOP is never shortened, a placeholder is refused, the same section twice is not added twice.
 * Run with:  npm run test:sop-append
 */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://x@localhost/x';
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { buildAppend, SOP_WRITE_TOOLS } = require(path.join(DIST, 'server/src/mcp/sopTools.js'));
let n = 0;
const ok = (m) => { n += 1; console.log('  ok  ' + m); };

const old = 'SOP -- Media Twin daily posting window\n\n1. Rule one.\n2. Rule two.\n';
const section = 'Media Twin revision window. While autopost is not fully automatic, the owner revises each draft by 12:00 America/New_York each day. Detection: pending full automation.';
const r = buildAppend(old, section);
assert.equal(r.ok, true);
assert.ok(r.text.startsWith('SOP -- Media Twin daily posting window\n\n1. Rule one.\n2. Rule two.'));
assert.ok(r.text.endsWith(section + '\n'));
assert.equal(r.text.indexOf(section), r.text.lastIndexOf(section));
ok('the section goes after the existing text, which is kept whole, with a blank line between');

assert.ok(r.text.length > old.length);
ok('the result is always longer than the old text: an append cannot shorten an SOP');

for (const bad of ['', '   ', '[text]', '[full text of the SOP with the new section]', '...', 'todo', 'the approved section', 'Add this [section text] here please ok ok']) {
  const x = buildAppend(old, bad);
  assert.equal(x.ok, false, `refused: ${JSON.stringify(bad)}`);
}
ok('an empty, short or placeholder section is refused');

const again = buildAppend(r.text, section);
assert.equal(again.ok, false);
assert.equal(again.reason, 'already_there');
ok('the same section appended twice is already_there, not a second copy');

assert.equal(buildAppend('', section).ok, false);
assert.equal(buildAppend('   \n', section).reason, 'no_text');
ok('an SOP with no text is refused rather than replaced by the section alone');

const crlf = buildAppend(old, section.replace(' ', '\r\n'));
assert.equal(crlf.ok, true);
assert.ok(!crlf.text.includes('\r'));
ok('line endings are normalised');

assert.ok(SOP_WRITE_TOOLS.some((t) => t.name === 'append_sop'));
const tool = SOP_WRITE_TOOLS.find((t) => t.name === 'append_sop');
assert.deepEqual(tool.inputSchema.required.sort(), ['id', 'reason', 'requester_user_id', 'section']);
assert.equal(tool.inputSchema.properties.content, undefined);
assert.equal(tool.inputSchema.properties.replacements, undefined);
ok('append_sop is a registered write tool that takes a section and has no content or replacements argument');
console.log(`\n${n} checks passed`);
