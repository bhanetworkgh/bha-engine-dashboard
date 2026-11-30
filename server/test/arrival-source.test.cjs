/**
 * Website signup arrival labels (30 Nov 2026, Destiny). Pure, no database:
 *   npm run test:arrival-source
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const { readArrival, arrivalLabel, arrivalWords } = require(path.join(DIST, 'server/src', 'arrivalSource.js'));

let passed = 0;
const ok = (name) => (passed++, console.log(`  ok  ${name}`));
const ext = (host) => readArrival({ referrer: host, referrer_kind: 'external', landing_page: '/vfarm' });

assert.equal(arrivalLabel({ utm_source: 'LinkedIn', utm_campaign: 'MTP-1-AAAA' }, ext('www.google.com')), 'tagged:linkedin');
ok('a tagged link wins over the referrer');
assert.equal(arrivalLabel({}, ext('www.google.com')), 'search:google');
assert.equal(arrivalLabel({}, ext('google.co.uk')), 'search:google');
assert.equal(arrivalLabel({}, ext('duckduckgo.com')), 'search:duckduckgo');
ok('search engines are named');
assert.equal(arrivalLabel({}, ext('www.linkedin.com')), 'social:linkedin');
assert.equal(arrivalLabel({}, ext('lnkd.in')), 'social:linkedin');
assert.equal(arrivalLabel({}, ext('com.linkedin.android')), 'social:linkedin');
assert.equal(arrivalLabel({}, ext('t.co')), 'social:x');
assert.equal(arrivalLabel({}, ext('l.facebook.com')), 'social:facebook');
assert.equal(arrivalLabel({}, ext('www.instagram.com')), 'social:instagram');
ok('social networks are named, apps included');
assert.equal(arrivalLabel({}, ext('news.example.org')), 'referral:news.example.org');
ok('any other site is a referral by host');
assert.equal(arrivalLabel({}, readArrival({ referrer: '', referrer_kind: 'none', landing_page: '/vfarm' })), 'direct');
assert.equal(arrivalLabel({}, readArrival({ referrer: '', referrer_kind: 'same_site', landing_page: '/' })), 'same_site');
ok('no referrer is direct, and an own-site reload says the source is lost');
assert.equal(readArrival(undefined), null);
assert.equal(readArrival({}), null);
assert.equal(readArrival({ referrer_kind: 'made-up' }), null);
assert.equal(arrivalLabel({}, null), 'not_recorded');
ok('a site that sent no arrival is not_recorded, never direct');
assert.deepEqual(readArrival({ referrer: 'WWW.Google.com/<x>', referrer_kind: 'external' }), { referrer: 'www.google.comx', referrer_kind: 'external', landing_page: null });
assert.equal(readArrival({ referrer: '', referrer_kind: 'external' }).referrer_kind, 'none');
ok('the host is cleaned, and an external referrer with no host reads as none');
assert.match(arrivalWords('direct'), /straight to the site/);
assert.match(arrivalWords('social:linkedin'), /plain link \(linkedin\)/);
assert.match(arrivalWords('not_recorded'), /Not recorded/);
ok('every label has plain words');

console.log(`\ntest:arrival-source: ${passed} checks passed`);
