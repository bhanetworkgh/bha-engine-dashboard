/* Tagged links on Media Twin posts and the measurement page's revision chains (28 Nov 2026). No database. */
const assert = require('node:assert/strict');
const path = require('node:path');
const dist = process.env.DIST || path.join(__dirname, '..', '..', 'server-dist');
const links = require(path.join(dist, 'server/src', 'mediaLinks.js'));
const measure = require(path.join(dist, 'server/src', 'mediaMeasure.js'));
const posts = require(path.join(dist, 'server/src', 'mediaPosts.js'));

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };
const ID = 'MTP-1795797158240-BOQ6';

check('the tagged link carries platform, MTP id and format', () => {
  const u = new URL(links.taggedLink('linkedin', ID, 'image'));
  assert.equal(u.origin + u.pathname, 'https://bhanetwork.org/vfarm');
  assert.equal(u.searchParams.get('utm_source'), 'linkedin');
  assert.equal(u.searchParams.get('utm_medium'), 'social');
  assert.equal(u.searchParams.get('utm_campaign'), ID);
  assert.equal(u.searchParams.get('utm_content'), 'image');
});

check('every plain vFarm link in the text is replaced, other links left alone', () => {
  const t = links.tagText('Join early access: bhanetwork.org/vfarm. Also https://www.bhanetwork.org/vfarm/ and https://bhanetwork.org/support', 'x', ID, 'text');
  assert.equal(t.tagged, 2);
  assert.ok(t.text.includes('https://bhanetwork.org/support'));
  assert.equal((t.text.match(/utm_campaign=MTP-1795797158240-BOQ6/g) || []).length, 2);
  assert.ok(t.text.includes('/vfarm?utm_source=x&utm_medium=social&utm_campaign=MTP-1795797158240-BOQ6&utm_content=text.'));
});

check('a link already tagged for an older draft is retagged to this one', () => {
  const old = links.taggedLink('facebook', 'MTP-1795000000000-AAAA', 'image');
  const t = links.tagText(`See ${old}`, 'facebook', ID, 'image');
  assert.equal(t.tagged, 1);
  assert.equal(links.campaignOf(t.text), ID);
});

check('Instagram text is left as written; the link is stored', () => {
  const t = links.tagText('Link in bio: bhanetwork.org/vfarm', 'instagram', ID, 'image');
  assert.equal(t.tagged, 0);
  assert.equal(t.text, 'Link in bio: bhanetwork.org/vfarm');
  assert.equal(links.campaignOf(t.link), ID);
});

check('text with no vFarm link gets none added', () => {
  const t = links.tagText('No link here.', 'linkedin', ID, 'text');
  assert.equal(t.tagged, 0);
  assert.equal(t.text, 'No link here.');
});

check('format: given, else image with a card, else text', () => {
  assert.equal(links.formatOf('video', {}), 'video');
  assert.equal(links.formatOf(null, { headline: 'Rack 1' }), 'image');
  assert.equal(links.formatOf('', {}), 'text');
  assert.equal(links.formatOf('gif', null), 'text');
});

check('a tagged link is never read as a performance claim', () => {
  const plain = posts.claimCheck('Join more growers on early access: bhanetwork.org/vfarm');
  const tagged = posts.claimCheck(`Join more growers on early access: ${links.taggedLink('linkedin', ID, 'image')}`);
  assert.equal(plain.status, 'clean');
  assert.equal(tagged.status, 'clean');
});

check('revision chains: one row per chain, named by its newest draft', () => {
  const c = measure.chains([
    { post_id: 'A', parent_post_id: null, created_at: '2026-11-20T10:00:00Z' },
    { post_id: 'B', parent_post_id: 'A', created_at: '2026-11-20T12:00:00Z' },
    { post_id: 'C', parent_post_id: 'B', created_at: '2026-11-20T14:00:00Z' },
    { post_id: 'D', parent_post_id: null, created_at: '2026-11-21T10:00:00Z' },
    { post_id: 'E', parent_post_id: 'MISSING', created_at: '2026-11-22T10:00:00Z' },
  ]);
  assert.deepEqual([...c.keys()].sort(), ['C', 'D', 'E']);
  assert.deepEqual(c.get('C').sort(), ['A', 'B', 'C']);
});

check('a waiting draft on the plain link is brought onto its tagged link, text and X thread, once', () => {
  const p = { text: 'Early access: bhanetwork.org/vfarm', thread: ['More: https://bhanetwork.org/vfarm'], decision: 'pending' };
  const a = posts.tagPlatform(p, 'x', ID, { headline: 'Rack 1' });
  assert.equal(a.changed, true);
  assert.equal(links.campaignOf(a.next.text), ID);
  assert.equal(links.campaignOf(a.next.thread[0]), ID);
  assert.equal(a.next.tagged_link, links.taggedLink('x', ID, 'image'));
  assert.deepEqual(links.untaggedLinks(a.next.text, ID), []);
  const b = posts.tagPlatform(a.next, 'x', ID, { headline: 'Rack 1' });
  assert.equal(b.changed, false, 'a platform already tagged is left as it is');
});

check('a link for another draft, or a plain one, counts as untagged', () => {
  assert.equal(links.untaggedLinks('Go: bhanetwork.org/vfarm', ID).length, 1);
  assert.equal(links.untaggedLinks(`Go: ${links.taggedLink('x', 'MTP-1795000000000-AAAA', 'text')}`, ID).length, 1);
  assert.equal(links.untaggedLinks(`Go: ${links.taggedLink('x', ID, 'text')} and https://bhanetwork.org/support`, ID).length, 0);
});

check('Instagram keeps its words and still gets its stored tagged link', () => {
  const a = posts.tagPlatform({ text: 'Link in bio: bhanetwork.org/vfarm', decision: 'pending' }, 'instagram', ID, null);
  assert.equal(a.next.text, 'Link in bio: bhanetwork.org/vfarm');
  assert.equal(a.next.tagged_link, links.taggedLink('instagram', ID, 'text'));
  assert.equal(a.changed, true);
});

check('an Instagram caption that names the vFarm page is caught; other platforms and clean captions are not', () => {
  assert.deepEqual(links.addressesInCaption('Join vFarm Early Access: bhanetwork.org/vfarm', 'instagram'), ['bhanetwork.org/vfarm']);
  assert.equal(links.addressesInCaption(`Tap the link in bio. ${links.taggedLink('instagram', ID, 'image')}`, 'instagram').length, 1);
  assert.deepEqual(links.addressesInCaption('Join vFarm Early Access: link in bio', 'instagram'), []);
  assert.deepEqual(links.addressesInCaption('Go: bhanetwork.org/vfarm', 'linkedin'), []);
});

check('a weekend draft keeps its draft id as the campaign and marks medium and content (7 Dec 2026)', () => {
  const o = links.linkOptsFor({ occasion: 'weekend', run_date: '2026-12-12', asset_key: 'WVF-01' }, 'image');
  assert.deepEqual(o, { medium: 'weekend_social', content: 'sat_20261212_WVF-01' });
  assert.deepEqual(links.linkOptsFor({ occasion: 'weekend', run_date: '2026-12-13' }, 'text'), { medium: 'weekend_social', content: 'sun_20261213_text' });
  assert.deepEqual(links.linkOptsFor({ occasion: 'build_update', run_date: '2026-12-12' }, 'image'), {});
  const a = posts.tagPlatform({ text: 'See bhanetwork.org/vfarm', decision: 'pending' }, 'linkedin', ID, null, { occasion: 'weekend', run_date: '2026-12-12' });
  assert.ok(a.next.text.includes('utm_medium=weekend_social'));
  assert.ok(a.next.text.includes(`utm_campaign=${ID}`));
  assert.equal(links.untaggedLinks(a.next.text, ID).length, 0);
});

console.log(`media links: ${n} checks pass`);
