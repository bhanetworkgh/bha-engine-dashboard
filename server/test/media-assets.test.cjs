/* A Media Twin draft's clip and still (5 Dec 2026, Jason: SOPs b147f728 and 8a46ab08). No database. */
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.DATABASE_URL = process.env.DATABASE_URL || 'x';
const dist = path.join(process.env.SERVER_DIST || path.join(__dirname, '../../server-dist'), 'server/src');
const posts = require(path.join(dist, 'mediaPosts.js'));

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok ${n} ${name}`); };
const refused = (fn, reason) => assert.throws(fn, (e) => e instanceof posts.MediaPostError && e.reason === reason);

const v1 = { kind: 'clip', label: 'V1', ref: 'drive:1d1pmlqxTv_s8pNP6KmdQxqD20ZvrVJIS', prompt: 'Vertical 9:16, 8 seconds ...', run_id: 'BGFcOdbzsa9Bu1Ljv2xZ', tool: 'ElevenLabs flow', model: 'veo-3.1-lite-generate-001', size: '1080x1920', length_s: 8, ai_label: 'AI-generated concept' };
const img1 = { kind: 'still', label: 'IMG1', ref: 'drive:1Q2HXstEmGvcGzQsxL8x9_BY_hchip6mK', prompt: 'Square photorealistic ...', run_id: 'hyDz4mD6HIBe0AeytIH0', tool: 'ElevenLabs flow', model: 'gpt-image-2.5-sunburst', held: true, held_why: 'Reads as a countertop product; ties to no rack event.' };
const narrative = 'Where: the P1 dev rack in Coimbatore, its scout rover. What was wrong: the twin read the rover resting as offline. What we did: judge it on its passes.';
const good = { assets: [v1, img1], narrative, chosen: 'V1', chosen_why: 'Tied to a real event and labelled.', card_id: 'CARD-1796416671645-23XV' };

check('a full block is kept, with both SOPs and who set it', () => {
  const m = posts.parseMedia(good, 'U0AEW3TBYH1', '2026-12-05T00:00:00Z');
  assert.equal(m.assets.length, 2);
  assert.equal(m.chosen, 'V1');
  assert.deepEqual(m.sops, posts.MEDIA_SOPS);
  assert.equal(m.assets[1].held, true);
  assert.equal(m.assets[0].length_s, 8);
});
check('an asset without its generation record is refused', () => refused(() => posts.parseMedia({ ...good, assets: [{ ...v1, run_id: '' }] }, 'x'), 'missing_field'));
check('an asset not held needs its public label', () => refused(() => posts.parseMedia({ ...good, assets: [{ ...v1, ai_label: null }] }, 'x'), 'missing_field'));
check('a held asset needs why', () => refused(() => posts.parseMedia({ ...good, assets: [v1, { ...img1, held_why: '' }] }, 'x'), 'missing_field'));
check('a held asset cannot ship', () => refused(() => posts.parseMedia({ ...good, chosen: 'IMG1' }, 'x'), 'bad_value'));
check('the chosen asset must be one of them, with why', () => {
  refused(() => posts.parseMedia({ ...good, chosen: 'V9' }, 'x'), 'bad_value');
  refused(() => posts.parseMedia({ ...good, chosen_why: '' }, 'x'), 'missing_field');
});
check('no narrative, or a vague one, is refused', () => refused(() => posts.parseMedia({ ...good, narrative: 'A rover clip.' }, 'x'), 'narrative_required'));
check('ref is an https link or a drive id', () => refused(() => posts.parseMedia({ ...good, assets: [{ ...v1, ref: 'file.mp4' }] }, 'x'), 'bad_value'));
check('nothing chosen yet is allowed', () => assert.equal(posts.parseMedia({ ...good, chosen: null, chosen_why: null }, 'x').chosen, null));
console.log(`${n} checks passed`);
