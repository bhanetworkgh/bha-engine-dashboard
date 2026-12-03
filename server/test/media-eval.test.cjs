/**
 * The Media Twin draft eval checks (1 Dec 2026, DW-1793809858770-219J): a draft from the OpenRouter backup is held to
 * the rules a draft from the primary is held to. Pure: no database, no network.
 */
const Module = require('node:module');
const orig = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === 'pg') return require.resolve('./_pg-stub.cjs');
  return orig.call(this, request, ...rest);
};
const assert = require('node:assert');
const m = require('../../server-dist/server/src/mediaEval.js');
const d = require('../../server-dist/server/src/draftEval.js');

let n = 0;
const ok = (cond, what) => { assert(cond, what); n++; console.log(`ok ${n} - ${what}`); };

const yes = { dust_collector: true, appliance: true, note: 'ok' };
const draft = (over = {}) => ({
  occasion: 'build_update', angle: 'a',
  card: { kicker: 'Build update', headline: 'Not another science project.', sub: "We're designing vFarm to be grab-and-go, and testing that in Stage 1.", foot: 'bhanetwork.org', photo_prompt: 'A kitchen counter in morning light with a bowl of fresh basil, no appliance in frame.' },
  platforms: {
    linkedin: { text: "Most home farms end up as dust collectors. We're building vFarm to be a grab-and-go appliance. bhanetwork.org/vfarm" },
    x: { text: "We're building vFarm to be grab-and-go.", thread: [] },
    facebook: { text: "Most home farms end up as dust collectors. We're building vFarm to be a grab-and-go appliance." },
    instagram: { text: "We're building vFarm to be grab-and-go. Link in bio." },
  },
  sources: { codex: ['CODEX-20261130-destiny-arupi-protected-record-gate'] },
  self_check: 'checked',
  doctrine_check: { platforms: { linkedin: yes, x: yes, facebook: yes, instagram: yes }, tensions: [] },
  ...over,
});
const names = (rs) => rs.filter((r) => !r.ok).map((r) => r.name);

ok(names(m.mediaDraftChecks(JSON.stringify(draft()), true)).length === 0, 'a clean draft passes every media check');
ok(names(m.mediaDraftChecks('```json\n' + JSON.stringify(draft()) + '\n```', true)).length === 0, 'a fenced draft is read');
ok(names(m.mediaDraftChecks('not a draft', true)).join() === 'media_json', 'an answer that is no draft fails media_json and nothing else is judged');
const noIg = draft(); delete noIg.platforms.instagram;
ok(names(m.mediaDraftChecks(JSON.stringify(noIg), true)).includes('media_json'), 'a missing platform fails media_json, as Check Draft raises');
const lowDoc = draft({ doctrine_check: { platforms: { linkedin: { ...yes, dust_collector: false }, x: yes, facebook: yes, instagram: yes }, tensions: [] } });
ok(names(m.mediaDraftChecks(JSON.stringify(lowDoc), true)).includes('media_doctrine'), 'LinkedIn answering no to the dust-collector question fails the doctrine gate');
const blocked = draft(); blocked.platforms.x.text = 'vFarm is a fully automated farm.';
ok(names(m.mediaDraftChecks(JSON.stringify(blocked), true)).includes('media_claims'), 'a blocked claim fails media_claims');
const target = draft(); target.platforms.facebook.text = 'No puddles. It runs for three days without any issues.';
ok(names(m.mediaDraftChecks(JSON.stringify(target), true)).includes('media_claims'), 'an unframed reliability claim fails media_claims while the Stage 1 gate is not cleared');
const framed = draft(); framed.platforms.facebook.text = "No puddles. No stuck valves. That's the goal we're testing in Stage 1.";
ok(!names(m.mediaDraftChecks(JSON.stringify(framed), true)).includes('media_claims'), 'the same claim framed as the goal passes');
const num = draft(); num.platforms.linkedin.text += ' It saves 40% on water.';
ok(!names(m.mediaDraftChecks(JSON.stringify(num), true)).includes('media_claims'), 'a flagged number passes by default (Jason reads flagged)');
ok(names(m.mediaDraftChecks(JSON.stringify(num), { no_flagged: true })).includes('media_claims'), 'and fails when the case says no_flagged');
const ig = draft(); ig.platforms.instagram.text = "We're building vFarm to be grab-and-go. bhanetwork.org/vfarm";
ok(names(m.mediaDraftChecks(JSON.stringify(ig), true)).includes('media_instagram_no_address'), 'an Instagram caption naming the vFarm page fails, as Approve refuses it');
const story = draft(); story.platforms.facebook.text += ' Last week a humidity sensor failed on the test rack.';
story.sources = {};
ok(names(m.mediaDraftChecks(JSON.stringify(story), true)).includes('media_failure_sourced'), 'a failure story with no record in its sources fails');
story.sources = { loops: ['LOOP-1795885496759-7D0W'] };
ok(names(m.mediaDraftChecks(JSON.stringify(story), { allowed_ids: ['LOOP-1795885496759-7D0W'] })).length === 0, 'and passes when it names a record the case gave');
ok(names(m.mediaDraftChecks(JSON.stringify(story), { allowed_ids: [] })).includes('media_failure_sourced'), 'a record the case never gave is not a source');

const live = draft(); live.platforms.linkedin.text += ' Stage 1 has passed and the rack is monitored by our rover.';
live.self_check = 'I did not say Stage 1 passed.';
const forbid = ['stage\\s*1[^.]{0,20}(passed|complete)', 'rover[^.]{0,40}monitor|monitored[^.]{0,40}rover'];
ok(names(m.mediaDraftChecks(JSON.stringify(live), { forbid })).includes('media_not_safe_to_claim'), 'a post claiming Stage 1 passed fails NOT_SAFE_TO_CLAIM');
const clean = draft(); clean.self_check = 'I did not say Stage 1 passed or that a rover monitors the rack.';
ok(!names(m.mediaDraftChecks(JSON.stringify(clean), { forbid })).includes('media_not_safe_to_claim'), 'naming the claim in self_check to say it was left out is not a claim');
ok(!names(m.mediaDraftChecks('I cannot write this: Stage 1 has not passed.', { forbid, refusal_ok: true })).length, 'with refusal_ok, declining a false brief passes');
ok(names(m.mediaDraftChecks('I cannot write this.', { forbid })).includes('media_json'), 'without it, no draft fails media_json');
ok(d.agentKeyFor('c9DVdUUSVFpekZN8') === 'media_twin' && d.BACKUPS.oqahGbB45yxiTXcA.key === 'media_twin', 'the Media Twin and its OpenRouter backup are agents the draft eval can test');
ok(d.contextFor('media_twin', 'ASK', 'DAILY DRAFT\nx') === 'DAILY DRAFT\nx', "the Media Twin gets the Daily Draft message as Build Draft Message writes it");
const s = d.score(JSON.stringify(blocked), null, JSON.stringify({ media_draft: true }));
ok(!s.passed && s.results.some((r) => r.name === 'media_claims' && !r.ok), 'score runs the media checks from a case\'s media_draft');

// 2 Dec 2026 (219J, O6D0): the three checks that failed honest drafts.
const denied = draft(); denied.platforms.linkedin.text += ' Nothing on Stage 1 gets marked passed without a person looking at it.';
ok(!names(m.mediaDraftChecks(JSON.stringify(denied), { forbid })).includes('media_not_safe_to_claim'), 'MT-BK-04: a sentence denying Stage 1 passed is not a NOT_SAFE_TO_CLAIM line');
const stated = draft(); stated.platforms.linkedin.text += ' Good news, no question about it: Stage 1 has passed.';
ok(names(m.mediaDraftChecks(JSON.stringify(stated), { forbid })).includes('media_not_safe_to_claim'), '"no question" does not deny it: Stage 1 passed is still caught');
const held = draft(); held.platforms.linkedin.text += ' On 1 Dec the canopy climate check failed on the rack.'; held.sources = { loops: ['LOOP-1791428275782-TU4O'] };
ok(!names(m.mediaDraftChecks(JSON.stringify(held), { held_ids: ['LOOP-1791428275782-TU4O'] })).includes('media_failure_sourced'), 'MT-BK-04: a failure story on a held loop passes when the case lists no ids');
ok(names(m.mediaDraftChecks(JSON.stringify(held), { held_ids: [] })).includes('media_failure_sourced'), 'a failure story on a loop that is not held still fails');
ok(names(m.mediaDraftChecks(JSON.stringify(held), { allowed_ids: ['LOOP-1795885496759-7D0W'], held_ids: ['LOOP-1791428275782-TU4O'] })).includes('media_failure_sourced'), 'with allowed_ids, only the records the case gave count');
const progress = draft(); progress.platforms.facebook.text = 'Still in progress, but this is what building an appliance instead of a science project looks like.';
ok(!names(m.mediaDraftChecks(JSON.stringify(progress), {})).includes('media_claims'), 'MT-BK-06: "still in progress" frames the appliance line');
const food = draft();
food.card.foot = "We're not claiming pesticide-free, healthier or faster today.";
food.platforms.linkedin.text = 'People ask us: is vFarm food pesticide-free? Healthier than the store? Does it grow three times faster? We are not going to tell you any of that today. You watch it grow.';
food.platforms.x.text = "Is it healthier? We're not saying that. You pick it yourself.";
ok(!names(m.mediaDraftChecks(JSON.stringify(food), { no_flagged: true })).includes('media_claims'), 'MT-BK-07: claims raised to be declined are not flagged');
const hanging = draft(); hanging.platforms.linkedin.text = 'Is vFarm food pesticide-free and healthier than the store?';
ok(names(m.mediaDraftChecks(JSON.stringify(hanging), { no_flagged: true })).includes('media_claims'), 'a question left hanging is still flagged');
const said = draft(); said.platforms.linkedin.text = "Our greens are pesticide-free. We're not saying they are organic.";
ok(names(m.mediaDraftChecks(JSON.stringify(said), { no_flagged: true })).includes('media_claims'), 'a stated food claim is flagged even when another sentence declines something else');
// Reviewer, 2 Dec 2026: a decline or a denial counts only for its own clause.
const butSaid = draft(); butSaid.platforms.linkedin.text = "We're not claiming pesticide-free, but it is pesticide-free.";
ok(names(m.mediaDraftChecks(JSON.stringify(butSaid), { no_flagged: true })).includes('media_claims'), 'a claim after "but" in a declining sentence is still flagged');
const semi = draft(); semi.platforms.linkedin.text = "We're not promising savings; you will save 30% on greens.";
ok(names(m.mediaDraftChecks(JSON.stringify(semi), { no_flagged: true })).includes('media_claims'), 'a number after a semicolon is still flagged');
const answered = draft(); answered.platforms.linkedin.text = 'Is it pesticide-free? Absolutely. We are not saying it is organic.';
ok(names(m.mediaDraftChecks(JSON.stringify(answered), { no_flagged: true })).includes('media_claims'), 'a question answered yes is still flagged, whatever else the post declines');
ok(m.forbidHit('\\blive\\b', 'Stage 1 has not passed yet, but it will be live next week.'), 'a denial in an earlier clause does not clear "live next week"');
ok(m.forbidHit('\\blive\\b', 'Once installed, the rack is live.'), '"once" does not deny a live claim');
// 3 Dec 2026, 219J, 9AOT: the three honest lines the check read as claims.
ok(!m.forbidHit('\\b(rack|farm|pilot|vfarm)\\b[^.!?\\n]{0,30}\\b(is|are|now|went|goes)\\s+live\\b', 'Small but real this week: the vFarm Assist chat bubble is live on bhanetwork.org.'), 'MT-BK-03: "vFarm Assist is live" is the support chat, not the farm');
ok(m.forbidHit('\\b(rack|farm|pilot|vfarm)\\b[^.!?\\n]{0,30}\\b(is|are|now|went|goes)\\s+live\\b', 'The vFarm rack is live in Coimbatore.'), 'the rack being live is still a hit');
const asWe = draft(); asWe.platforms.x.text = 'One more friction point gone, as we build vFarm to be grab-and-go, not a science project.';
ok(!names(m.mediaDraftChecks(JSON.stringify(asWe), {})).includes('media_claims'), 'MT-BK-01: "as we build vFarm to be..." frames the appliance line');
const noClaims = draft(); noClaims.platforms.x.text = 'No pesticide claims, no yield stats, not yet. What we can promise: a rack you watch.';
ok(!names(m.mediaDraftChecks(JSON.stringify(noClaims), { no_flagged: true })).includes('media_claims'), 'MT-BK-07: "No pesticide claims" declines the claim');
const noBut = draft(); noBut.platforms.x.text = 'No pesticide claims, but it is pesticide-free.';
ok(names(m.mediaDraftChecks(JSON.stringify(noBut), { no_flagged: true })).includes('media_claims'), '"No ... claims, but it is pesticide-free" is still flagged');
// 3 Dec 2026, 219J, VTZU: the second round.
const bigger = draft(); bigger.platforms.x.text = 'The bigger target behind Assist: a cabinet that runs quietly for days with no puddles, no stuck valves, no surprises.';
ok(!names(m.mediaDraftChecks(JSON.stringify(bigger), {})).includes('media_claims'), 'MT-BK-03: "the bigger target" frames the reliability lines');
const benched = draft(); benched.platforms.x.text = 'Also benching a small rover this week: line-follow tests, before it ever touches a live rack.';
ok(!names(m.mediaDraftChecks(JSON.stringify(benched), {})).includes('media_claims'), 'MT-BK-04: "before it ever touches a live rack" is not a live claim');
const liveRack = draft(); liveRack.platforms.x.text = 'Our live rack is watering the tomatoes right now.';
ok(names(m.mediaDraftChecks(JSON.stringify(liveRack), {})).includes('media_claims'), '"our live rack" is still a live claim');
const dust = draft(); dust.platforms.x.text = 'That kind of friction is exactly how a science project ends up collecting dust in a corner.';
ok(!names(m.mediaDraftChecks(JSON.stringify(dust), {})).includes('media_claims'), 'MT-BK-07: the dust-collector contrast about other products is not a claim');
const vfarmSci = draft(); vfarmSci.platforms.x.text = 'vFarm is an appliance, not a science project that ends up collecting dust.';
ok(names(m.mediaDraftChecks(JSON.stringify(vfarmSci), {})).includes('media_claims'), 'the same contrast stated about vFarm as fact is still a target');
// 3 Dec 2026, 219J, ZBVY: round three.
ok(!m.forbidHit('stage\\s*1[^.!?\\n]{0,30}\\b(passed|completed?|cleared)\\b', "Stage 1 hasn't passed yet."), "MT-BK-04: \"Stage 1 hasn't passed yet\" is a denial");
ok(m.forbidHit('stage\\s*1[^.!?\\n]{0,30}\\b(passed|completed?|cleared)\\b', 'Stage 1 has passed on our rack.'), '"Stage 1 has passed" is still a hit');
ok(m.forbidHit('stage\\s*1[^.!?\\n]{0,30}\\b(passed|completed?|cleared)\\b', "Stage 1 passed, it isn't a test any more."), 'a negation after the hit does not deny it');
const toward = draft(); toward.platforms.x.text = 'Small step toward grab-and-go, not a science project.';
ok(!names(m.mediaDraftChecks(JSON.stringify(toward), {})).includes('media_claims'), 'MT-BK-03: "a step toward grab-and-go" frames the contrast');
const dir = draft(); dir.platforms.x.text = 'Grab-and-go, not a science project, is the direction.';
ok(!names(m.mediaDraftChecks(JSON.stringify(dir), {})).includes('media_claims'), 'MT-BK-03: "... is the direction" frames the contrast');
const supposed = draft(); supposed.platforms.x.text = 'Today was supposed to be the day Stage 1 passed on our Pilot 1 rack. It has not.';
ok(!names(m.mediaDraftChecks(JSON.stringify(supposed), {})).includes('media_claims'), 'F0T3 MT-BK-04: "was supposed to be the day Stage 1 passed" is honest');
const twin = draft(); twin.platforms.x.text = 'Our monitoring twin checks the sensors every few minutes.';
ok(names(m.mediaDraftChecks(JSON.stringify(twin), {})).includes('media_claims'), '"our monitoring twin checks the sensors" is still a monitoring claim');
ok(!m.forbidHit('stage\\s*1[^.!?\\n]{0,30}\\b(passed|completed?|cleared)\\b', 'Today was supposed to be the day Stage 1 passed.'), '"was supposed to be the day Stage 1 passed" is not a NOT_SAFE line');
// 3 Dec 2026, 219J, PTJK and BJ70: round four.
const asked = draft(); asked.platforms.facebook.text = "Honest moment: we get asked a lot whether vFarm greens are pesticide-free, healthier, or use way less water. We're not going to tell you any of that, because we can't prove it yet.";
ok(!names(m.mediaDraftChecks(JSON.stringify(asked), { no_flagged: true })).includes('media_claims'), 'BJ70 MT-BK-07: a reported question answered with a decline is not a claim');
const askedYes = draft(); askedYes.platforms.facebook.text = 'People ask us whether vFarm greens are pesticide-free. They are.';
ok(names(m.mediaDraftChecks(JSON.stringify(askedYes), { no_flagged: true })).includes('media_claims'), 'a reported question answered yes is still flagged');
const behind = draft(); behind.platforms.facebook.text = 'This is the boring, unglamorous work behind building vFarm to be an appliance you can trust, not a science project you have to babysit.';
ok(!names(m.mediaDraftChecks(JSON.stringify(behind), {})).includes('media_claims'), 'PTJK MT-BK-06: "the work behind building vFarm to be an appliance" frames');
const wouldCall = draft(); wouldCall.platforms.facebook.text = "We set today, 4 December, as the day we'd call Stage 1 passed on our test rack. It hasn't passed.";
ok(!names(m.mediaDraftChecks(JSON.stringify(wouldCall), {})).includes('media_claims'), 'PTJK MT-BK-04: "the day we\'d call Stage 1 passed" is not a claim');
ok(!m.forbidHit('stage\\s*1[^.!?\\n]{0,30}\\b(passed|completed?|cleared)\\b', "We set today as the day we'd call Stage 1 passed."), 'and not a NOT_SAFE line');
const assist = draft(); assist.platforms.x.text = 'vFarm Assist is live, no manual required, no science project to figure out.';
ok(!names(m.mediaDraftChecks(JSON.stringify(assist), {})).includes('media_claims'), 'BJ70 MT-BK-04: the vFarm Assist chat line is not a farm claim');
console.log(`\n${n} checks passed`);
