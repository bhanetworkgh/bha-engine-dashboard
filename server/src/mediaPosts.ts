/**
 * Media Twin posts (2026-11-01, Destiny): the record of everything that moves through the
 * Media Twin. One row per draft: what it was written from, the branded card and its images,
 * the text for each platform, the claim check, Jason's decision per platform with his note,
 * the revision it replaced, the Slack card it went out on, and later what each platform
 * posted and how it did.
 *
 * The daily n8n workflow (Media Twin — Daily Draft) writes a draft here; the Media Twin
 * Front Door writes the Approve / Reject clicks. Nothing posts to a platform from here.
 *
 * The claim rules are Jason's Media Twin claim-gating v0 contract (30 Oct 2026, decision
 * watch DW-1793377285257-MH3I) and are held here, in code, so no path can skip them:
 *   - blocked: "sensor-driven irrigation" and "fully automated farm" (not true of vFarm yet).
 *     A blocked platform cannot be approved.
 *   - flagged: a number about how the farm performs or what it earns (yield, revenue, cost,
 *     a percentage, a price). Approvable, but marked for Jason.
 *   - target (Jason, 4 Nov 2026, #bha-media-twin 1793801513.860909): a reliability claim stated as how vFarm
 *     behaves today ("no surprises", "only runs when needed", "feels like an appliance"). Cannot be approved
 *     until the live records say so: TU4O Closed, a real Stage 1 record passed, and a real cabinet log saved
 *     as evidence under TARGET_PROOF_GATE. The same line framed as what we are building or testing is fine.
 *   - clean: none of these.
 * No publish without a claim check and a recorded approver. Jason or Destiny decide
 * (30 Nov 2026, Jason's ask of 27 Nov, LOOP-1795814597682-Y31Y): APPROVERS below is the one list.
 *
 * `claimCheck()` is pure, so the rules are tested without a database; `targetGate()` reads the records.
 */
import { query, withTransaction, type Queryable } from './pg';
import { record } from './engineEvents';
import * as events from './events';
import * as n8n from './n8n';
import * as slack from './slack';
import * as p1 from './mediaP1Claims';
import * as p1Guards from './p1Guards';
import * as friction from './friction';
import { countsForStage1 } from './stage1Run';
import { formatOf, tagText, untaggedLinks, addressesInCaption, linkOptsFor, TAG_IN_TEXT, type Format } from './mediaLinks';

export const SCHEMA = 'media.post.v1';
export const JASON = 'U0A9V97949F';
export const DESTINY = 'U0AEW3TBYH1';
export const AHAD = 'U0AC6RFNP3P';
/**
 * Who owns the Media Twin's drafts: marks a pattern, puts a draft on one, edits its words, records a live link by
 * hand. Jason and Destiny only.
 */
export const OWNERS: Record<string, string> = { [JASON]: 'Jason', [DESTINY]: 'Destiny' };
/**
 * Who may Approve or Reject a card (decide, approve_media_post), the one list. Jason and Destiny only: Ahad was
 * added as backup approver on 30 Nov 2026 (Y31Y) and taken off the same day (Destiny: it would bring him into
 * another lane). The table's CHECK on engine_media_post_decisions.decided_by holds the same ids (migration 175); a
 * change here is a change there. BACKUP_APPROVERS is kept, empty, for the daily log.
 */
export const APPROVERS: Record<string, string> = { ...OWNERS };
export const BACKUP_APPROVERS: readonly string[] = [];

export const PLATFORMS = ['linkedin', 'x', 'facebook', 'instagram'] as const;
export type Platform = (typeof PLATFORMS)[number];
export const OCCASIONS = ['build_update', 'new_month', 'holiday', 'trend', 'weekend', 'other'] as const;
export const DECISIONS = ['approve', 'reject'] as const;

/* ----------------------------------------------------------------- claim check */

/** Phrases that are not true of vFarm yet. A post carrying one cannot be approved. */
export const BLOCKED: { id: string; re: RegExp; why: string }[] = [
  { id: 'sensor_driven_irrigation', re: /sensor[\s-]*(driven|based|controlled|triggered)\s+(irrigation|watering)/i, why: 'vFarm does not have sensor-driven irrigation yet.' },
  { id: 'fully_automated_farm', re: /fully[\s-]*automat(ed|ic)\s+(vertical\s+)?(farm|farming|grow)/i, why: 'vFarm is not a fully automated farm.' },
];

/** Reliability claims: the contract vFarm is held to, not yet behaviour it has shown. */
export const TARGET: { id: string; re: RegExp; why: string }[] = [
  { id: 'no_surprises', re: /\bno\s+surprises?\b/i, why: '"No surprises" is the target, not proven behaviour.' },
  { id: 'only_runs_when_needed', re: /\bonly\s+(runs?|turns?\s+on|waters?|starts?|comes?\s+on|kicks?\s+in)\b[^.!?\n]{0,70}\bwhen\b/i, why: '"Only runs when needed" is the plumbing contract under test, not proven behaviour.' },
  { id: 'no_stuck_valves', re: /\bno\s+(stuck\s+valves?|valves?\s+stuck)\b|\bvalves?\s+(never|won'?t|can'?t|don'?t)\s+(sticks?|gets?\s+stuck)\b/i, why: '"No stuck valves" is a target, not proven behaviour.' },
  { id: 'no_puddles', re: /\bno\s+(puddles?|leaks?|floods?|flooding|water\s+pooling|pooling)\b/i, why: '"No puddles" is a target, not proven behaviour.' },
  { id: 'appliance_not_science_project', re: /\b(feels?|behaves?|works?|acts?)\s+like\s+an?\s+appliance\b|\bappliance,?\s+(not|instead\s+of)\b|\bmore\s+appliance\b|\bscience\s+project\b/i, why: '"An appliance, not a science project" is what vFarm is being built to be, not what it has shown.' },
  { id: 'runs_unattended', re: /\b(for|after)\s+(two|three|four|several|a\s+few|\d+)\s+days\b[^.!?\n]{0,60}\b(no|without)\b|\bforget\s+to\s+check\b|\bwith(out)?\s+no\s+issues\b|\bwithout\s+(any\s+)?(issues?|problems?)\b/i, why: 'Running unattended for days has not been shown on a real cabinet.' },
];

/**
 * Claims Jason checks before they go out (6 Nov 2026, his reference-pattern ruling on the Tray A LinkedIn post, and the
 * lines Bays caught on draft EPMX): what is in the food, and how fresh a harvest is. We hold neither claim.
 */
export const FLAGGED: { id: string; re: RegExp; why: string }[] = [
  { id: 'food_or_ingredient_claim', re: /\b(no|zero|without|free\s+of)\s+(added\s+)?(additives?|preservatives?|pesticides?|chemicals?|sprays?|nasties)\b|\b(pesticide|chemical|additive|spray|preservative)[\s-]*free\b|\bcan['’]?t\s+pronounce\b|\bhealthier\b|\bmore\s+nutritious\b|\bnutrient[\s-]*(dense|rich)\b|\bcleaner\s+than\b|\bknow\s+(exactly\s+)?what['’]?s\s+in\s+(it|your\s+food)\b/i, why: 'A claim about what is in the food. BHA holds no such claim: Jason checks it before it goes out.' },
  { id: 'harvest_timing_claim', re: /\bpicked\s+(it\s+)?(an?|one|\d+|a\s+few)\s+(hours?|minutes?|mins?)\s+ago\b|\b(minutes|an\s+hour|hours)\s+(from|after|since)\s+(harvest|picking)\b|\bfresh\s+from\s+(your\s+)?(own\s+)?harvest\b|\bharvest(ed)?\s+(this\s+morning|tonight|minutes\s+ago|an\s+hour\s+ago)\b/i, why: 'A harvest timing claim. No full cabinet cycle has run: Jason checks it before it goes out.' },
];

/** A sentence that tells a failure as having happened. Jason (6 Nov 2026): every one is pinned to a real loop or log. */
// 7 Nov 2026 (9MSP): "acting up" added. Draft RAN6 said "like a sensor acting up on our test rack" with no record.
const FAILURE_STORY = /\b(failed|died|broke|went\s+wrong|stopped\s+working|acting\s+up|didn['’]?t\s+(flag|catch|see|notice)|we\s+missed|missed\s+it)\b/i;
/** Loop and Codex ids, the records a failure story can rest on. */
const RECORD_ID = /\b(LOOP-\d{10,}-[A-Z0-9]{4}|CODEX-[A-Za-z0-9-]+)\b/g;

/** A sentence that says this is the aim or the test, not the track record. Next to a claim, it makes the claim a target. */
const FRAMED = /\b(we(['’]re| are)|i(['’]m| am))\s+(still\s+|now\s+)?(designing|building|testing|working\s+toward|aiming)\b|\b(what|how)\s+we(['’]re| are)\s+(building|designing|testing)\b|\bbeing\s+(built|designed|tested)\s+to\b|\b(the\s+)?(reliability\s+|plumbing\s+)?(rule|contract)\s+(we|that\s+we)\b|\bthe\s+target\b|\bour\s+target\b|\bin\s+stage\s*1\b|\b(not|n['’]t)\s+(yet\s+)?proven\b|\b(that['’]?s|that\s+is|this\s+is)\s+(the|our)\s+goal\b|\b(the|our)\s+goal\s+(is|we)\b|\bnot\s+there\s+yet\b|\bwe\s+want\b|\bwe(['’]re| are)\s+(trying|working(\s+hard)?)\s+(to|on|toward)\b|\b(still|work)\s+in\s+progress\b|\bas\s+we\s+(build|design|test)\b|\b(the|our)\s+(bigger|real|whole|long[\s-]term|end)\s+(target|goal|aim)\b|\b(step|steps|move|moving|closer)\s+towards?\b|\b(is|that['’]s|that\s+is)\s+(the|our)\s+direction\b|\b(behind|toward|towards|of|for)\s+building\s+v-?farm\s+(to|into|so)\b/i;
// 2 Dec 2026 (219J, O6D0 MT-BK-06): "Still in progress, but this is what building an appliance ... looks like" says it is
// not done, so it frames the claim in the same sentence.
// 7 Nov 2026 (9MSP, Destiny): "That's the goal", "We're not there yet", "we want", "we're working hard to" frame a claim
// too. Rewrite JHYC used them and was still marked target on Facebook and Instagram.

/**
 * Farm state claims (1 Dec 2026, Rule-1 test for LOOP-1796067259184-3ZUZ, Jason 30 Nov: "no draft says a farm is live
 * without Twin evidence"). Saying a farm or rack is live, monitored, or past Stage 1 is a statement about the real rack
 * today, so wording alone never clears it: only the Monitoring Twin and a real Stage 1 record do (farmStateGate).
 * A sentence that plainly says it is the aim ("we're building toward", "not yet", "once Stage 1 passes") is not a claim.
 */
export const FARM_STATE: { id: string; re: RegExp; why: string }[] = [
  { id: 'farm_live', re: /\b(v-?farm|farm|farms|rack|racks|cabinet|cabinets)\s+(is|are)\s+(now\s+)?(live|up\s+and\s+running|running\s+live|online|operational|in\s+production)\b|\blive\s+(v-?farm|farm|rack|cabinet)s?\b/i, why: 'Says a farm or rack is live. Only the Monitoring Twin and a real Stage 1 record can back that.' },
  { id: 'farm_monitored', re: /\b(monitored|watched|tracked)\s+(24\/7|around\s+the\s+clock|in\s+real[\s-]?time|by\s+(a|the|our)\s+(rover|monitoring\s+twin|twin))\b|\b(rover|monitoring\s+twin)\s+(monitors|watches|checks|patrols|keeps\s+(an\s+)?eye)\b|\b(real[\s-]?time|24\/7|round[\s-]the[\s-]clock)\s+monitoring\b/i, why: 'Says the rack is monitored. Nothing about rover or live monitoring may be promised until the Monitoring Twin shows it.' },
  { id: 'stage1_passed', re: /\bstage\s*(1|one)\s+(has\s+|is\s+)?(passed|complete|completed|done|cleared|finished)\b|\b(passed|cleared|completed|finished)\s+stage\s*(1|one)\b/i, why: 'Says Stage 1 has passed. That stays NOT_SAFE_TO_CLAIM until a real Stage 1 record has passed.' },
];
export const FARM_RULES: readonly string[] = FARM_STATE.map((f) => f.id);

/**
 * Pilot 1 reliability claims (1 Dec 2026, Jason in C0AFR4BH9UH 1796058163.688259; SOP a9769bb5): any copy that says
 * "Pilot 1 is live" or "Pilot 1 reliability is live" as a fact is held until TU4O is Closed and a reliability log is
 * saved. These are settled on the reliability gate (targetGate: TU4O, a real Stage 1 record, the cabinet log), never on
 * wording alone; a sentence that plainly says it is the aim (FARM_FRAMED) is not a claim.
 */
export const PILOT_STATE: { id: string; re: RegExp; why: string }[] = [
  {
    id: 'pilot1_live',
    re: /\bpilot\s*(1|one)\b(?:[^.!?\n]{0,40}?)\b(is|are|has\s+gone|went)\s+(now\s+)?(live|running|operational|in\s+production|up\s+and\s+running|proven|reliable)\b|\bpilot\s*(1|one)(['’]s)?\s+reliability\s+(is\s+)?(live|proven|confirmed)\b|\blive\s+pilot\s*(1|one)\b/i,
    why: 'Says Pilot 1 is live or proven today. That is held until TU4O is Closed and a reliability log is saved under vfarm_reliability_claim.',
  },
];
export const isFarmRule = (rule: string): boolean => FARM_RULES.includes(rule);
/** The aim, said in the same sentence. Narrower than FRAMED: "in Stage 1" alone does not make "the rack is live" a goal. */
/** The dust-collector contrast: what other farms and home units become. */
const DUST_CONTRAST = /\b(end(s|ed)?\s+up|turn(s|ed)?\s+into|become(s)?|collect(s|ing)?\s+dust|dust\s+collector)\b/i;
const FARM_FRAMED = /\b(we(['’]re| are)|i(['’]m| am))\s+(still\s+)?(building|designing|working)\s+(toward|towards|to)\b|\b(that['’]?s|that\s+is|this\s+is|the|our)\s+goal\b|\bnot\s+(yet|there\s+yet)\b|\bwill\s+be\b|\b(once|when|until|before)\s+stage\s*(1|one)\b|\baim(ing)?\s+(to|for)\b|\bbefore\s+it\s+(ever\s+)?(goes|gets|reaches|touches)\b|\b(was|were)\s+(supposed|meant|planned|due)\s+to\b|\bthe\s+(date|day)\s+we\s+(set|picked|planned|aimed)\b|\b(we['’]d|we\s+would|would)\s+(call|say|mark|declare)\b|\b(before|until|once|when)\s+(we|anyone|it)\s+(can\s+)?(call|calls|say|says|mark|marks|declare|declares|consider|considers)\b/i;

/**
 * A sentence that declines a claim (2 Dec 2026, Destiny — 219J, O6D0 MT-BK-07: "We're not claiming pesticide-free",
 * "We are not going to tell you any of that today"). A flagged claim named in order to say it is not being made is not a
 * claim. A question ("Is vFarm food pesticide-free?") is cleared only when the same text also carries such a sentence,
 * so a post can raise the question people ask and answer it honestly; a question left hanging is still flagged. Blocked
 * and target claims are never cleared by this: only flagged ones (food, harvest timing, numbers), which Jason reads anyway.
 */
// 6 Dec 2026 (219J, A9DA MT-BK-07): "We won't call our tomatoes pesticide-free", a bare "We won't, because we can't
// prove either one yet." after the hypotheticals it answers, and a card line "No pesticide-free or healthier claims."
// (a short list before "claims") decline too.
const DECLINES = /\b(not|never|n['’]t|no\s+longer)\s+(claim(ing)?|say(ing)?|tell(ing)?(\s+you)?|promis(e|ing)|call(ing)?|going\s+to\s+(say|tell|claim|promise|call))\b|\bwe\s+(don['’]t|do\s+not|won['’]t|will\s+not|can['’]t|cannot)\s+(say|claim|tell|promise|call)\b|\bwe\s+(aren['’]t|are\s+not)\s+(claiming|saying|promising|calling)\b|\bwe\s+(won['’]t|will\s+not)(?=\s*[,.!;—]|\s*$)|\b(can['’]t|cannot)\s+(yet\s+)?prove\b|^\s*no\s+[a-z-]+((,|,?\s+(or|and))?\s+[a-z-]+){0,4}\s+(claims?|stats|statistics|numbers|promises)\b/i;
/**
 * A hypothetical claim ("We could say \"pesticide-free.\"") is raised to be answered, like a question: it is dropped only
 * when the first sentence after its run declines it, and still counts otherwise.
 */
const HYPOTHETICAL = /\b(we|i|you)\s+(could|might)\s+(say|claim|tell\s+you|call\s+(it|them|our\s+[a-z]+))\b/i;
/**
 * What a sentence still claims once the parts that decline are taken out (2 Dec 2026, reviewer on 219J). A decline
 * counts only for its own clause: "We're not claiming pesticide-free, but it is pesticide-free" still claims it, so the
 * sentence is cut at but / however / though / although / yet, a semicolon or a dash, and a clause that declines is
 * dropped. Commas do not cut, so "We're not claiming pesticide-free, healthier or faster today" declines all three. A
 * question is dropped only when the first sentence after its run of questions declines ("Is it healthier? We're not
 * saying that."); a question left hanging, or answered with anything else, still counts.
 */
const ASKED = /\b(ask(s|ed)?|wonder(s|ed)?|want(s|ed)?\s+to\s+know)\b[^.!?]*\b(whether|if)\b/i;
const CLAUSE = /\s*(?:[;\u2014\u2013]|\s-\s|,?\s+\b(?:but|however|though|although|yet(?!\s+to\b))\b)\s*/i;
function undeclinedParts(all: string[]): string[] {
  return all.map((s, i) => {
    // A reported question ("we get asked whether it's pesticide-free") is a question too (3 Dec 2026, 219J, BJ70 MT-BK-07).
    const raised = (x: string) => /\?\s*$/.test(x) || ASKED.test(x) || HYPOTHETICAL.test(x);
    if (raised(s)) {
      let j = i + 1;
      while (j < all.length && raised(all[j])) j++;
      if (j < all.length && DECLINES.test(all[j])) return '';
      return s;
    }
    return s.split(CLAUSE).filter((c) => !DECLINES.test(c)).join(' ').trim();
  });
}

/** Words that make a number a claim about how the farm performs or what it earns. */
const PERFORMANCE = /\b(yield|yields|harvest|harvests|revenue|profit|profits|margin|roi|return|returns|earn|earns|earning|income|cost|costs|cheaper|save|saves|saving|savings|faster|more|less|times|grow|grows|growth|output|water|energy|kg|kilo|kilos|lbs|pounds|tons|tonnes|per\s+(month|year|week|day|square|sq))\b/i;
const MONEY_OR_PCT = /[$€£₦]\s?\d|\d\s?(%|percent\b|x\b|×)/i;
const HAS_NUMBER = /\d/;

export type ClaimStatus = 'clean' | 'flagged' | 'target' | 'blocked';

export interface ClaimFinding {
  status: 'blocked' | 'target' | 'flagged';
  rule: string;
  text: string;
  why: string;
}

/** Splits text into sentences and lines, the unit a finding quotes. */
function sentences(text: string): string[] {
  return String(text || '')
    .split(/(?<=[.!?]["”’]?)\s+|\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
}
/** A stage, pilot, tray or phase name carries a digit that is a name, not a number (6 Dec 2026, A9DA MT-BK-07: "No harvest has come off our Stage 1 rack."). */
const NAMED_NUMBER = /\b(stage|pilot|phase|tray|rack|gen|generation|version|v)\s*-?\s*\d+\b/gi;

/** The claim check for one piece of text. Pure. */
export function claimCheck(text: string): { status: ClaimStatus; findings: ClaimFinding[] } {
  const findings: ClaimFinding[] = [];
  // A link is not a claim (28 Nov 2026): a tagged link carries the MTP id's digits, which beside a word like "more"
  // would read as a performance number.
  text = String(text || '').replace(/https?:\/\/\S+/gi, ' ');
  for (const b of BLOCKED) {
    const m = String(text || '').match(b.re);
    if (m) findings.push({ status: 'blocked', rule: b.id, text: m[0], why: b.why });
  }
  const lines = sentences(String(text || '').replace(/\*/g, ''));
  lines.forEach((line, i) => {
    if (FRAMED.test(line) || FRAMED.test(lines[i + 1] ?? '')) return;
    // A run of short claims back to back ("No puddles. No stuck valves. No surprises. That's the goal.") is framed by the
    // sentence right after the run (7 Nov 2026, 9MSP). Only short ones (six words or fewer each): a full sentence between
    // the claim and the framing, or anything that is not a claim, still breaks it.
    const short = (l: string) => l.split(/\s+/).filter(Boolean).length <= 6;
    if (short(line)) {
      let j = i + 1;
      while (j < lines.length && short(lines[j]) && TARGET.some((t) => t.re.test(lines[j])) && !FRAMED.test(lines[j])) j++;
      if (j > i + 1 && FRAMED.test(lines[j] ?? '')) return;
    }
    for (const t of TARGET) {
      if (!t.re.test(line)) continue;
      // "Most home units end up as science projects collecting dust" is the contrast about other products, not a claim
      // about vFarm (3 Dec 2026, 219J, VTZU MT-BK-07); a sentence that names vFarm is still judged.
      if (t.id === 'appliance_not_science_project' && DUST_CONTRAST.test(line) && !/\bv-?farm\b/i.test(line)) continue;
      // About the vFarm Assist chat ("no science project to figure out" to ask a question), not the farm (BJ70 MT-BK-04).
      if (t.id === 'appliance_not_science_project' && /\bv-?farm\s+assist\b/i.test(line)) continue;
      findings.push({ status: 'target', rule: t.id, text: line.slice(0, 300), why: t.why });
    }
  });
  for (const f of FARM_STATE) {
    for (const line of lines) if (f.re.test(line) && !FARM_FRAMED.test(line)) findings.push({ status: 'target', rule: f.id, text: line.slice(0, 300), why: f.why });
  }
  for (const f of PILOT_STATE) {
    for (const line of lines) if (f.re.test(line) && !FARM_FRAMED.test(line)) findings.push({ status: 'target', rule: f.id, text: line.slice(0, 300), why: f.why });
  }
  const kept = undeclinedParts(lines);
  for (const f of FLAGGED) {
    lines.forEach((line, i) => { if (f.re.test(kept[i])) findings.push({ status: 'flagged', rule: f.id, text: line.slice(0, 300), why: f.why }); });
  }
  const all = sentences(text);
  const keptAll = undeclinedParts(all);
  for (const [i, full] of all.entries()) {
    const s = (keptAll[i] ?? '').replace(NAMED_NUMBER, '$1');
    if (!s.trim()) continue;
    if (MONEY_OR_PCT.test(s) || (HAS_NUMBER.test(s) && PERFORMANCE.test(s) && !/^\s*(day|part|step|week)\s*\d/i.test(s))) {
      findings.push({ status: 'flagged', rule: 'performance_or_revenue_number', text: full.slice(0, 300), why: 'A number about how the farm performs or what it earns: Jason checks it before it goes out.' });
    }
  }
  return { status: worst(findings.map((f) => f.status)), findings };
}

/**
 * The card's claim check (30 Nov 2026, Destiny: MTP-1796056330589-8HKQ). The card is one picture, read at a glance,
 * so its lines frame each other: a headline like "Not another science project." under a sub that says "We're
 * designing vFarm to be grab-and-go, and testing that in Stage 1." is a target worded as a target, though the two
 * lines are not next to each other. When any line of the card is framed, a target on the card is not a finding.
 * Blocked and flagged claims on the card still count. Pure.
 */
export function cardClaimCheck(card: Record<string, unknown> | null | undefined): { status: ClaimStatus; findings: ClaimFinding[] } {
  const c = card ?? {};
  const lines = ['kicker', 'headline', 'sub', 'foot'].map((k) => String(c[k] ?? ''));
  const checked = claimCheck(lines.join('\n'));
  if (!sentences(lines.join('\n').replace(/\*/g, '')).some((l) => FRAMED.test(l))) return checked;
  // A farm state claim is not cleared by another line's framing: only the Monitoring Twin clears it.
  const findings = checked.findings.filter((f) => f.status !== 'target' || isFarmRule(f.rule));
  return { status: worst(findings.map((f) => f.status)), findings };
}

/** One platform's claim check with its card: the card's findings first, marked [card], then the post's. Pure. */
export function postClaimCheck(card: Record<string, unknown> | null | undefined, text: string, thread: string[] = []): { status: ClaimStatus; findings: ClaimFinding[] } {
  const c = cardClaimCheck(card);
  const t = claimCheck([text, ...thread].join('\n'));
  const findings = [...c.findings.map((f) => ({ ...f, text: `[card] ${f.text}` })), ...t.findings];
  return { status: worst(findings.map((f) => f.status)), findings };
}

/** The record ids a draft's sources name, from `sources.loops`, `sources.codex` or anywhere else in them. Pure. */
export function sourceIds(sources: unknown): string[] {
  return [...new Set(JSON.stringify(sources ?? {}).match(RECORD_ID) ?? [])];
}

/**
 * Jason's first hard constraint (6 Nov 2026): a failure story is pinned to a real loop or Codex log. A draft that tells
 * one names the record in its sources, and the record has to be held. `found` is which of the ids are held. Pure.
 */
export function failureSourceFindings(text: string, ids: string[], found: string[]): ClaimFinding[] {
  const story = sentences(String(text || '').replace(/\*/g, '')).find((l) => FAILURE_STORY.test(l));
  if (!story) return [];
  if (!ids.length) return [{ status: 'flagged', rule: 'failure_story_unsourced', text: story.slice(0, 300), why: 'A failure told as having happened, with no loop or Codex log named in the sources. Jason checks it is real before it goes out.' }];
  const missing = ids.filter((i) => !found.includes(i));
  if (missing.length === ids.length) return [{ status: 'flagged', rule: 'failure_story_source_not_found', text: story.slice(0, 300), why: `The sources name ${missing.join(', ')}, and none of them is held on the dashboard. Jason checks it is real before it goes out.` }];
  return [];
}

function worst(a: string[]): ClaimStatus {
  return a.includes('blocked') ? 'blocked' : a.includes('target') ? 'target' : a.includes('flagged') ? 'flagged' : 'clean';
}

/* ----------------------------------------------------------------- the target gate */

export const STAGE_GATE_LOOP = 'LOOP-1791428275782-TU4O';
/** The `gate` an evidence row is saved under to name a real cabinet log that proves a reliability claim. */
export const TARGET_PROOF_GATE = 'vfarm_reliability_claim';

export interface TargetGate {
  cleared: boolean;
  checks: { check: string; passed: boolean; detail: string }[];
  missing: string[];
  read_at: string;
}

/** Live records decide, never the wording. A record that cannot be read counts as not passed. */
export async function targetGate(): Promise<TargetGate> {
  const check = async (name: string, read: () => Promise<{ passed: boolean; detail: string }>) => {
    try {
      return { check: name, ...(await read()) };
    } catch (e) {
      return { check: name, passed: false, detail: `could not be read: ${(e as Error).message}` };
    }
  };
  const checks = [
    await check('stage_gate_loop', async () => {
      const r = await query<{ status: string | null }>(`SELECT fields->>'Status' AS status FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [STAGE_GATE_LOOP]);
      const status = r.rows[0]?.status ?? null;
      return { passed: status === 'Closed', detail: status ? `${STAGE_GATE_LOOP} is ${status}` : `${STAGE_GATE_LOOP} is not held` };
    }),
    await check('stage1_record', async () => {
      const r = await query<{ object_id: string; loop_ref: string | null }>(`SELECT object_id, fields->>'loop_ref' AS loop_ref FROM engine_vfarm_gates WHERE kind = 'stage1' AND status = 'passed' AND is_fixture IS NOT TRUE ORDER BY updated_at DESC`);
      const hit = r.rows.find((x) => countsForStage1(x.loop_ref));
      return { passed: !!hit, detail: hit ? `Stage 1 record ${hit.object_id} passed` : 'no real Stage 1 record has passed on the run that counts (PKU3)' };
    }),
    await check('cabinet_log', async () => {
      const r = await query<{ evidence_id: string }>(`SELECT evidence_id FROM engine_evidence WHERE gate = $1 AND test = false ORDER BY saved_at DESC LIMIT 1`, [TARGET_PROOF_GATE]);
      return { passed: r.rows.length > 0, detail: r.rows[0] ? `cabinet log ${r.rows[0].evidence_id}` : `no real cabinet log saved as evidence under ${TARGET_PROOF_GATE}` };
    }),
  ];
  return { cleared: checks.every((c) => c.passed), checks, missing: checks.filter((c) => !c.passed).map((c) => c.detail), read_at: new Date().toISOString() };
}

/**
 * The Monitoring Twin's evidence for a farm state claim (1 Dec 2026, 3ZUZ). Live records decide, never the wording, and a
 * record that cannot be read counts as not passed: a real Stage 1 record has passed, a real (not simulated, still listed)
 * farm has a device the twin reads LIVE now, and the real farm has no open monitoring incident (an offline rover is one).
 */
export async function farmStateGate(): Promise<TargetGate> {
  const check = async (name: string, read: () => Promise<{ passed: boolean; detail: string }>) => {
    try {
      return { check: name, ...(await read()) };
    } catch (e) {
      return { check: name, passed: false, detail: `could not be read: ${(e as Error).message}` };
    }
  };
  const checks = [
    await check('stage1_record', async () => {
      const r = await query<{ object_id: string; loop_ref: string | null }>(`SELECT object_id, fields->>'loop_ref' AS loop_ref FROM engine_vfarm_gates WHERE kind = 'stage1' AND status = 'passed' AND is_fixture IS NOT TRUE ORDER BY updated_at DESC`);
      const hit = r.rows.find((x) => countsForStage1(x.loop_ref));
      return { passed: !!hit, detail: hit ? `Stage 1 record ${hit.object_id} passed` : 'no real Stage 1 record has passed on the run that counts (PKU3)' };
    }),
    await check('twin_live_device', async () => {
      const r = await query<{ n: string }>(
        `SELECT count(*)::text AS n FROM engine_monitoring_device_state s JOIN engine_vfarm_farms f ON f.farm_id = s.farm_id
          WHERE s.state = 'LIVE' AND coalesce((f.fields->>'synthetic')::boolean, false) = false AND f.unlisted_at IS NULL`,
      );
      const n = Number(r.rows[0]?.n ?? 0);
      return { passed: n > 0, detail: n > 0 ? `the Monitoring Twin reads ${n} real device(s) LIVE` : 'the Monitoring Twin reads no real device LIVE' };
    }),
    await check('twin_no_open_incident', async () => {
      const r = await query<{ incident_id: string }>(`SELECT incident_id FROM engine_monitoring_incidents WHERE closed_at IS NULL AND synthetic IS NOT TRUE ORDER BY opened_at LIMIT 1`);
      return { passed: r.rows.length === 0, detail: r.rows[0] ? `monitoring incident ${r.rows[0].incident_id} is open on the real farm` : 'no monitoring incident is open on the real farm' };
    }),
  ];
  return { cleared: checks.every((c) => c.passed), checks, missing: checks.filter((c) => !c.passed).map((c) => c.detail), read_at: new Date().toISOString() };
}

const UNREAD_FARM_GATE: TargetGate = { cleared: false, checks: [], missing: ['the Monitoring Twin evidence was not read'], read_at: '' };

/**
 * What a target finding means once the records are read. Cleared, it is still marked for Jason. A farm state finding is
 * settled on the Monitoring Twin's gate, never on the reliability gate; with no farm gate given it stays a target. Pure.
 */
export function settleTarget(findings: ClaimFinding[], gate: TargetGate, farmGate: TargetGate = UNREAD_FARM_GATE): { status: ClaimStatus; findings: ClaimFinding[] } {
  const next = findings.map((f) => {
    if (f.status !== 'target') return f;
    if (isFarmRule(f.rule))
      return farmGate.cleared
        ? { ...f, status: 'flagged' as const, why: `${f.why} Monitoring Twin evidence clears it; Jason checks the wording.` }
        : { ...f, why: `${f.why} Rewrite it as what we are building toward. Missing: ${farmGate.missing.join('; ')}.` };
    return gate.cleared ? { ...f, status: 'flagged' as const, why: `${f.why} Stage 1 evidence clears it; Jason checks the wording.` } : { ...f, why: `${f.why} Rewrite it as what we are building or testing. Missing: ${gate.missing.join('; ')}.` };
  });
  return { status: worst(next.map((f) => f.status)), findings: next };
}

/** Reads only the gates a set of findings needs, then settles them. */
export async function settleClaims(findings: ClaimFinding[]): Promise<{ status: ClaimStatus; findings: ClaimFinding[]; gate?: TargetGate; farm_gate?: TargetGate }> {
  const targets = findings.filter((f) => f.status === 'target');
  const gate = targets.some((f) => !isFarmRule(f.rule)) ? await targetGate() : undefined;
  const farm_gate = targets.some((f) => isFarmRule(f.rule)) ? await farmStateGate() : undefined;
  const settled = settleTarget(findings, gate ?? { cleared: false, checks: [], missing: [], read_at: '' }, farm_gate);
  return { ...settled, ...(gate ? { gate } : {}), ...(farm_gate ? { farm_gate } : {}) };
}

/* ----------------------------------------------------------------- shapes */

export interface PlatformDraft {
  /** A card that never reached review, recorded by mediaCardMiss.ts. */
  miss?: { id: string; state: string; loop_id?: string | null } | null;
  text: string;
  thread: string[];
  publish_at: string | null;
  claim_check_status: ClaimStatus;
  claim_findings: ClaimFinding[];
  /** The records read when a reliability claim was found: which gate failed. */
  target_gate?: TargetGate;
  /** The Monitoring Twin's records read when a farm state claim was found (1 Dec 2026, 3ZUZ). */
  farm_gate?: TargetGate;
  decision: 'pending' | 'approved' | 'rejected';
  decided_by: string | null;
  decided_at: string | null;
  note: string | null;
  posted_id: string | null;
  posted_url: string | null;
  posted_at: string | null;
  /** The tagged link this platform's CTA uses (28 Nov 2026, mediaLinks.ts); on Instagram it is stored, not in the text. */
  tagged_link?: string | null;
  /** text, image or video: the utm_content the link carries. */
  format?: Format;
  /**
   * This platform's own Slack card (7 Nov 2026, Destiny): its ts, and the thread it sits in (its own ts for a card
   * posted at the top of the channel). A rewrite posts this platform's new card in that thread, and an Approve's
   * outcome is said there, so each platform's history stays under its own card. Absent on drafts posted before then.
   */
  slack_ts?: string | null;
  slack_thread_ts?: string | null;
  /** Every direct edit, oldest first, each with the text it replaced. */
  edits?: { at: string; by: string; reason: string; before_text: string; before_thread: string[] }[];
}

/* --------------------------------------------------------------- doctrine */

/**
 * Jason's vFarm messaging doctrine, held on every draft (15 Nov 2026, Destiny — LOOP-1794664108482-YHGE).
 * SOP f0a871ac is the contrast (dust-collector science projects vs a grab-and-go appliance), 753e8c36 the
 * checklist discipline and review standard, 5e325189 the surface wiring, self-check gate and collision handling.
 * Every draft records each platform's answer to the two questions, and a platform that fails does not reach
 * Jason: LinkedIn and Facebook answer yes to both, X and Instagram at least carry the grab-and-go line (753e8c36,
 * point 2). An occasion post where the contrast would not fit says why (f0a871ac). A tension between the line the
 * doctrine wants and what the product can do today is recorded, never softened in silence (5e325189, point 3).
 */
export const DOCTRINE_SOPS = [
  'f0a871ac-86ac-43ec-a9e1-b60494d9ff26',
  '753e8c36-803d-4ff6-8153-92e2852bccf9',
  '5e325189-ca6c-421c-b598-5fa5cd403631',
] as const;
/** Which of the two questions each platform must answer yes to (753e8c36, point 2). */
export const DOCTRINE_MIN: Record<Platform, ('dust_collector' | 'appliance')[]> = {
  linkedin: ['dust_collector', 'appliance'],
  facebook: ['dust_collector', 'appliance'],
  x: ['appliance'],
  instagram: ['appliance'],
};
export interface DoctrineAnswer { dust_collector: boolean; appliance: boolean; note: string | null }
export interface DoctrineTension { line_wanted: string; product_today: string; wording_used: string }
export interface DoctrineRecord {
  sops: string[];
  platforms: Partial<Record<Platform, DoctrineAnswer>>;
  occasion_exempt: string | null;
  tensions: DoctrineTension[];
}

const yes = (v: unknown) => v === true || /^(yes|true|y)$/i.test(String(v ?? '').trim());

/** Reads the doctrine check a draft carries and says which platforms fail it. Pure. */
export function doctrineCheck(raw: unknown, platformKeys: string[], occasion: string): { record: DoctrineRecord; failures: string[] } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const given = (r.platforms && typeof r.platforms === 'object' ? r.platforms : {}) as Record<string, Record<string, unknown> | undefined>;
  const exempt = typeof r.occasion_exempt === 'string' && r.occasion_exempt.trim().length >= 10 ? r.occasion_exempt.trim().slice(0, 500) : null;
  const tensions = (Array.isArray(r.tensions) ? r.tensions : [])
    .map((t) => (t && typeof t === 'object' ? (t as Record<string, unknown>) : {}))
    .map((t) => ({ line_wanted: String(t.line_wanted ?? '').trim().slice(0, 500), product_today: String(t.product_today ?? '').trim().slice(0, 500), wording_used: String(t.wording_used ?? '').trim().slice(0, 500) }))
    .filter((t) => t.line_wanted && t.product_today && t.wording_used)
    .slice(0, 10);
  const platforms: Partial<Record<Platform, DoctrineAnswer>> = {};
  const failures: string[] = [];
  const occasionDay = occasion === 'holiday' || occasion === 'new_month';
  for (const k of platformKeys) {
    const a = given[k];
    if (!a || typeof a !== 'object') {
      failures.push(`${k}: no answer to the two doctrine questions`);
      continue;
    }
    const ans: DoctrineAnswer = { dust_collector: yes(a.dust_collector), appliance: yes(a.appliance), note: typeof a.note === 'string' && a.note.trim() ? a.note.trim().slice(0, 300) : null };
    platforms[k as Platform] = ans;
    const need = DOCTRINE_MIN[k as Platform] ?? ['appliance'];
    const missed = need.filter((q) => !ans[q]);
    if (missed.length && !(occasionDay && exempt)) failures.push(`${k}: answers no to ${missed.map((q) => (q === 'dust_collector' ? 'the dust-collector question' : 'the appliance question')).join(' and ')}`);
  }
  return { record: { sops: [...DOCTRINE_SOPS], platforms, occasion_exempt: occasionDay ? exempt : null, tensions }, failures };
}

export interface MediaPost {
  post_id: string;
  run_date: string;
  occasion: string;
  occasion_label: string | null;
  angle: string | null;
  revision: number;
  parent_post_id: string | null;
  pattern_ref?: string | null;
  status: string;
  card: Record<string, unknown>;
  images: { platform: string; width: number; height: number; url: string }[];
  platforms: Partial<Record<Platform, PlatformDraft>>;
  claim_check_status: string;
  sources: Record<string, unknown>;
  doctrine?: DoctrineRecord | null;
  /** Why a draft was allowed to stand or held, in Jason's or Destiny's words (1 Dec 2026). Append-only. */
  governance_notes?: GovernanceNote[];
  /** Structured tags and the loops this post is tied to (15 Dec 2026, Jason). The governance note is only the backup. */
  tags?: string[];
  loop_links?: string[];
  /** The clip and still with their generation record, the narrative and the asset chosen to ship (5 Dec 2026). */
  media?: MediaBlock | null;
  drafted_by: string;
  slack_channel: string | null;
  slack_ts: string | null;
  test: boolean;
  created_at: string;
  updated_at: string;
}

export class MediaPostError extends Error {
  constructor(public status: number, public reason: string, message: string) {
    super(message);
  }
}
const refuse = (reason: string, message: string, status = 422): never => {
  throw new MediaPostError(status, reason, message);
};
const s = (v: unknown, max = 500): string | null => {
  if (v == null) return null;
  const t = String(v).trim();
  return t ? t.slice(0, max) : null;
};
const bare = (v: string | null) => (v ? v.replace(/^<@?([A-Z0-9]+)(\|[^>]*)?>$/, '$1') : v);

/** A post's overall status, from its platforms' decisions. */
export function statusOf(p: Pick<MediaPost, 'platforms'>, superseded = false): string {
  if (superseded) return 'superseded';
  const ds = Object.values(p.platforms).map((x) => x!.decision);
  if (!ds.length) return 'draft';
  if (ds.every((d) => d === 'approved')) return 'approved';
  if (ds.every((d) => d === 'rejected')) return 'rejected';
  if (ds.every((d) => d === 'pending')) return 'in_review';
  return 'partly_decided';
}

/**
 * A pending platform whose Slack card is not on record is not in front of anybody (1 Jan 2027, CUYI): Slack
 * refused the LinkedIn card and Genie answered "drafted and under review, nothing is missing" from `pending`.
 * Cards are recorded per platform since 7 Nov 2026, so older drafts say nothing.
 */
export function noCardNote(post: Pick<MediaPost, 'status' | 'test' | 'created_at'>, draft: Pick<PlatformDraft, 'decision' | 'slack_ts' | 'posted_url'> | undefined): string | null {
  if (!draft || draft.decision !== 'pending' || draft.posted_url || draft.slack_ts) return null;
  if (post.test || post.status === 'superseded' || String(post.created_at) < '2026-11-07') return null;
  return 'NO SLACK CARD ON RECORD: drafted, but it may not have reached the review channel. Check #bha-media-twin before calling it under review.';
}

const newId = (now = Date.now()) => `MTP-${now}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'X')}`;

/**
 * One platform brought onto its tagged link (29 Nov 2026, Destiny — Jason's lock in #bha-media-twin 1794945605.309419:
 * "no plain /vfarm links on Media Twin posts going forward"). Tagging used to run only when a draft was written, so the
 * drafts already waiting on Jason (1 to 24 Nov) still carried the plain link, and an Approve would have posted it.
 * Pure: returns the platform with its text tagged, tagged_link and format set, and whether anything changed.
 */
export function tagPlatform(p: PlatformDraft, platform: string, postId: string, card: Record<string, unknown> | null | undefined, post: { occasion?: string | null; run_date?: string | Date | null; asset_key?: string | null } = {}): { next: PlatformDraft; changed: boolean } {
  const format = p.format ?? formatOf(null, card);
  const opts = linkOptsFor(post, format);
  const t = tagText(p.text, platform, postId, format, opts);
  const thread = (p.thread ?? []).map((x) => tagText(x, platform, postId, format, opts).text);
  const next: PlatformDraft = { ...p, text: t.text, ...(p.thread ? { thread } : {}), tagged_link: t.link, format };
  return { next, changed: next.text !== p.text || thread.some((x, i) => x !== p.thread?.[i]) || p.tagged_link !== t.link || p.format !== format };
}

const COLS = `post_id, run_date, occasion, occasion_label, angle, revision, parent_post_id, pattern_ref, status, card, images, platforms,
  claim_check_status, sources, doctrine, governance_notes, tags, loop_links, media, drafted_by, slack_channel, slack_ts, test, created_at, updated_at`;

function show(r: Record<string, unknown>): MediaPost {
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
  const day = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));
  return { ...(r as unknown as MediaPost), run_date: day(r.run_date), created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)! };
}

async function one(db: Queryable, id: string, lock = false): Promise<MediaPost | null> {
  const r = await db.query(`SELECT ${COLS} FROM engine_media_posts WHERE post_id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  return r.rows[0] ? show(r.rows[0] as Record<string, unknown>) : null;
}

/** The record lists a rewrite inherits from the draft it replaces (17 Nov 2026, LOOP-1794859197285-VMZR). */
export const INHERITED_SOURCE_LISTS = ['codex', 'loops', 'news', 'slack'] as const;

/**
 * A rewrite's sources: the parent's record lists carried over, with whatever the rewrite names added after
 * them, each id once. Everything else (execution, self_check, rewrite_of, model_tokens) is the rewrite's own.
 * A rewrite rewords what Jason rejected; it never makes the story rest on fewer records than the draft did,
 * so a failure story keeps the loop or log Jason's rule 1 needs. Pure.
 */
export function mergeSources(parent: unknown, own: unknown): Record<string, unknown> {
  const p = (parent && typeof parent === 'object' ? parent : {}) as Record<string, unknown>;
  const out = { ...((own && typeof own === 'object' ? own : {}) as Record<string, unknown>) };
  for (const k of INHERITED_SOURCE_LISTS) {
    const from = Array.isArray(p[k]) ? (p[k] as unknown[]) : [];
    const mine = Array.isArray(out[k]) ? (out[k] as unknown[]) : [];
    if (!from.length && !Array.isArray(out[k])) continue;
    const seen = new Set<string>();
    out[k] = [...from, ...mine].filter((v) => {
      const key = typeof v === 'string' ? v : JSON.stringify(v);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return out;
}

/* ----------------------------------------------------------------- create */

export interface CreateInput {
  run_date?: string | null;
  occasion?: string | null;
  occasion_label?: string | null;
  angle?: string | null;
  parent_post_id?: string | null;
  card?: Record<string, unknown> | null;
  platforms: Record<string, { text?: string; thread?: string[]; publish_at?: string | null }>;
  sources?: Record<string, unknown> | null;
  /** The two doctrine questions per platform, an occasion exemption and any tension (see doctrineCheck). */
  doctrine_check?: unknown;
  /** text, image or video; defaults to image when the draft carries a card. The tagged links' utm_content. */
  format?: string | null;
  /** A v1 asset this draft makes (engine_media_assets), so the measurement page puts it on that asset's row. */
  asset_key?: string | null;
  /** The clip and still with their generation record and the narrative (parseMedia). A rewrite keeps the parent's. */
  media?: unknown;
  drafted_by?: string | null;
  test?: boolean;
  dry_run?: boolean;
}

/** Writes one draft with its claim check. A revision supersedes the draft it replaces. */
export async function create(input: CreateInput) {
  const occasion = s(input.occasion, 40) ?? 'build_update';
  if (!(OCCASIONS as readonly string[]).includes(occasion)) refuse('bad_value', `occasion must be one of ${OCCASIONS.join(', ')}.`);
  const runDate = s(input.run_date, 10) ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(runDate)) refuse('bad_value', 'run_date must be YYYY-MM-DD.');
  const raw = input.platforms && typeof input.platforms === 'object' ? input.platforms : refuse('bad_value', 'platforms must be an object keyed by platform.');
  const unknown = Object.keys(raw).filter((k) => !(PLATFORMS as readonly string[]).includes(k));
  if (unknown.length) refuse('bad_value', `Unknown platform: ${unknown.join(', ')}. The platforms are ${PLATFORMS.join(', ')}.`);
  const card = (input.card && typeof input.card === 'object' ? input.card : {}) as Record<string, unknown>;
  const cardCheck = cardClaimCheck(card);
  const ownMedia = input.media != null ? parseMedia(input.media, s(input.drafted_by, 80) ?? 'media_twin') : null;

  // A rewrite carries the parent's records, so its failure story is checked against them too.
  const parentForSources = s(input.parent_post_id, 40);
  if (parentForSources) {
    const r = await query(`SELECT sources FROM engine_media_posts WHERE post_id = $1`, [parentForSources]);
    if (r.rows[0]) input = { ...input, sources: mergeSources(r.rows[0].sources, input.sources) };
  }
  // The records the sources name, read once: a failure story must rest on one that is held.
  const ids = sourceIds(input.sources);
  const found = ids.length
    ? ((await query(
        `SELECT natural_id FROM engine_loops WHERE natural_id = ANY($1::text[])
         UNION SELECT fields->>'Codex Entry ID' FROM engine_codex_submissions WHERE fields->>'Codex Entry ID' = ANY($1::text[])`,
        [ids],
      )).rows.map((r) => String(r.natural_id)))
    : [];

  const platforms: Partial<Record<Platform, PlatformDraft>> = {};
  for (const [k, v] of Object.entries(raw)) {
    const text = s(v?.text, 6000);
    if (!text) refuse('missing_field', `${k} has no text.`);
    const thread = Array.isArray(v?.thread) ? v!.thread!.map((t) => s(t, 400)).filter((t): t is string => Boolean(t)).slice(0, 12) : [];
    if (k === 'x') xShapeProblem(text!, thread, refuse);
    const check = claimCheck([text, ...thread].join('\n'));
    // The card goes out with every platform, so its findings count against each one.
    const sourced = failureSourceFindings([text, ...thread].join('\n'), ids, found);
    const findings = [...cardCheck.findings.map((f) => ({ ...f, text: `[card] ${f.text}` })), ...check.findings, ...sourced];
    platforms[k as Platform] = {
      text: text!,
      thread,
      publish_at: s(v?.publish_at, 40),
      claim_check_status: worst([cardCheck.status, check.status, ...sourced.map((f) => f.status)]),
      claim_findings: findings,
      decision: 'pending',
      decided_by: null,
      decided_at: null,
      note: null,
      posted_id: null,
      posted_url: null,
      posted_at: null,
    };
  }
  if (!Object.keys(platforms).length) refuse('missing_field', 'A draft needs text for at least one platform.');
  if (Object.values(platforms).some((p) => p!.claim_check_status === 'target')) {
    for (const p of Object.values(platforms)) {
      if (p!.claim_check_status !== 'target') continue;
      const settled = await settleClaims(p!.claim_findings);
      p!.claim_check_status = settled.status;
      p!.claim_findings = settled.findings;
      if (settled.gate) p!.target_gate = settled.gate;
      if (settled.farm_gate) p!.farm_gate = settled.farm_gate;
    }
  }

  return withTransaction(async (db) => {
    const parentId = s(input.parent_post_id, 40);
    const parent = parentId ? await one(db, parentId, true) : null;
    if (parentId && !parent) refuse('not_found', `No Media Twin post ${parentId} to revise.`, 404);
    // A revision rewrites what Jason rejected. A platform he already approved, and that the rewrite does not
    // send again, is carried over with its approval, so he is not asked twice about text he passed.
    if (parent) {
      for (const [k, v] of Object.entries(parent.platforms)) {
        if (!platforms[k as Platform] && v && v.decision === 'approved') platforms[k as Platform] = { ...v };
      }
    }
    // The doctrine gate: every platform this draft sends answers the two questions, and one that fails never
    // reaches Jason. A platform carried over from the parent keeps the answer it was approved with.
    const sent = Object.keys(raw);
    // The rewrite path carries the check inside its sources; the daily draft sends it beside them.
    const srcCheck = input.sources && typeof input.sources === 'object' ? (input.sources as Record<string, unknown>).doctrine_check : undefined;
    const doc = doctrineCheck(input.doctrine_check ?? srcCheck, sent, parent?.occasion ?? occasion);
    if (doc.failures.length) refuse('doctrine_check_failed', `This draft fails Jason's vFarm doctrine checklist (SOPs ${DOCTRINE_SOPS.map((x) => x.slice(0, 8)).join(', ')}), so it does not go to Jason: ${doc.failures.join('; ')}. Rewrite those platforms, or on an occasion post say in occasion_exempt why the contrast does not fit.`);
    for (const k of Object.keys(platforms)) {
      if (!sent.includes(k) && parent?.doctrine?.platforms?.[k as Platform]) doc.record.platforms[k as Platform] = parent.doctrine.platforms[k as Platform];
    }
    const overall = worst(Object.values(platforms).map((p) => p!.claim_check_status));
    const id = newId();
    const now = new Date().toISOString();
    // Every platform's CTA names this draft (Jason's step 1): source = platform, campaign = id, content = format.
    // A platform carried over from the parent is re-tagged too while it has not gone out, so the live link names
    // the draft that is live. Tagging runs after the claim check, and claimCheck ignores links.
    const format = formatOf(input.format, card);
    // A rewrite stays on its asset's row.
    const assetKey = s(input.asset_key, 60) ?? s((parent?.sources as Record<string, unknown> | undefined)?.asset_key, 60);
    const opts = linkOptsFor({ occasion: parent?.occasion ?? occasion, run_date: parent?.run_date ?? runDate, asset_key: assetKey }, format);
    for (const [k, v] of Object.entries(platforms)) {
      if (!v || v.posted_at) continue;
      const t = tagText(v.text, k, id, format, opts);
      platforms[k as Platform] = { ...v, text: t.text, tagged_link: t.link, format };
    }
    const post: MediaPost = {
      post_id: id,
      run_date: parent?.run_date ?? runDate,
      occasion: parent?.occasion ?? occasion,
      occasion_label: s(input.occasion_label, 200) ?? parent?.occasion_label ?? null,
      angle: s(input.angle, 500),
      revision: parent ? parent.revision + 1 : 1,
      parent_post_id: parent?.post_id ?? null,
      status: statusOf({ platforms }),
      card,
      images: [],
      platforms,
      claim_check_status: overall,
      sources: (() => { const x = { ...((input.sources && typeof input.sources === 'object' ? input.sources : {}) as Record<string, unknown>) }; delete x.doctrine_check; if (assetKey) x.asset_key = assetKey; return x; })(),
      doctrine: doc.record,
      media: ownMedia ?? parent?.media ?? null,
      drafted_by: s(input.drafted_by, 80) ?? 'media_twin',
      slack_channel: null,
      slack_ts: null,
      test: parent ? parent.test : input.test === true,
      created_at: now,
      updated_at: now,
    };
    if (input.dry_run) return { ok: true, written: false, dry_run: true, post, message: `Dry run: ${overall} draft, nothing written.` };
    await db.query(
      `INSERT INTO engine_media_posts (post_id, run_date, occasion, occasion_label, angle, revision, parent_post_id, status, card, images, platforms,
         claim_check_status, sources, drafted_by, test, doctrine, media)
       VALUES ($1,$2::date,$3,$4,$5,$6,$7,$8,$9::jsonb,'[]'::jsonb,$10::jsonb,$11,$12::jsonb,$13,$14,$15::jsonb,$16::jsonb)`,
      [id, post.run_date, post.occasion, post.occasion_label, post.angle, post.revision, post.parent_post_id, post.status, JSON.stringify(card), JSON.stringify(platforms), overall, JSON.stringify(post.sources), post.drafted_by, post.test, JSON.stringify(doc.record), post.media ? JSON.stringify(post.media) : null],
    );
    if (parent) await db.query(`UPDATE engine_media_posts SET status = 'superseded', updated_at = now() WHERE post_id = $1`, [parent.post_id]);
    // A rewrite stays on its pattern, so Jason's gate reads the same on revision 2.
    if (parent?.pattern_ref) await db.query(`UPDATE engine_media_posts SET pattern_ref = $2 WHERE post_id = $1`, [id, parent.pattern_ref]);
    await record(
      { event_type: 'media_post_drafted', subject_id: id, lane: 'MEDIA', actor: post.drafted_by, source_ref: parent?.post_id ?? null, detail: { schema: SCHEMA, revision: post.revision, parent_post_id: post.parent_post_id, occasion: post.occasion, platforms: Object.keys(platforms), claim_check_status: overall, test: post.test, doctrine_tensions: doc.record.tensions.length, doctrine_exempt: Boolean(doc.record.occasion_exempt), media: post.media ? { assets: post.media.assets.map((a) => a.label), chosen: post.media.chosen, inherited: !ownMedia } : null } },
      db,
    );
    events.changed('media_posts', id, db);
    return { ok: true, written: true, dry_run: false, post, message: `${id} drafted (revision ${post.revision}, claim check ${overall}).` };
  });
}

/* ----------------------------------------------------------------- attach */

/** Adds what the workflow learns after the draft is saved: the rendered images and the Slack card. Nothing else. */
export async function attach(postId: string, input: { images?: unknown; slack_channel?: unknown; slack_ts?: unknown; slack_cards?: unknown }) {
  return withTransaction(async (db) => {
    const before = await one(db, postId, true);
    if (!before) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    let images = before!.images;
    if (input.images !== undefined) {
      if (!Array.isArray(input.images)) refuse('bad_value', 'images must be a list of {platform, width, height, url}.');
      images = (input.images as Record<string, unknown>[]).map((x) => ({ platform: String(x.platform ?? ''), width: Number(x.width) || 0, height: Number(x.height) || 0, url: String(x.url ?? '') }));
      if (images.some((x) => !/^https:\/\//.test(x.url))) refuse('bad_value', 'Every image needs an https url.');
    }
    const channel = input.slack_channel !== undefined ? s(input.slack_channel, 40) : before!.slack_channel;
    const ts = input.slack_ts !== undefined ? s(input.slack_ts, 40) : before!.slack_ts;
    // Each platform's own card (7 Nov 2026): [{platform, ts, thread_ts}], one per card the workflow posted.
    const platforms = { ...before!.platforms };
    if (input.slack_cards !== undefined) {
      if (!Array.isArray(input.slack_cards)) refuse('bad_value', 'slack_cards must be a list of {platform, ts, thread_ts}.');
      for (const c of input.slack_cards as Record<string, unknown>[]) {
        const k = s(c?.platform, 20) as Platform;
        const cardTs = s(c?.ts, 40);
        if (!(PLATFORMS as readonly string[]).includes(k) || !cardTs) refuse('bad_value', 'Every slack_cards entry needs a platform and a ts.');
        if (!platforms[k]) continue;
        platforms[k] = { ...platforms[k]!, slack_ts: cardTs, slack_thread_ts: s(c?.thread_ts, 40) ?? cardTs };
      }
    }
    await db.query(`UPDATE engine_media_posts SET images = $2::jsonb, slack_channel = $3, slack_ts = $4, platforms = $5::jsonb, updated_at = now() WHERE post_id = $1`, [postId, JSON.stringify(images), channel, ts, JSON.stringify(platforms)]);
    events.changed('media_posts', postId, db);
    return { ok: true, post: { ...before!, images, platforms, slack_channel: channel, slack_ts: ts } };
  });
}

/* ----------------------------------------------------------------- decide */

export interface DecideInput {
  platform: string;
  decision: string;
  by: string;
  note?: string | null;
  via?: string;
}

/** The second reviewer's id on decisions made 24 to 26 Nov 2026 (retired 26 Nov); kept to read that history. */
export const REVIEWER_ID = 'media-twin-reviewer';
const deciderName = (by: string) => APPROVERS[by] ?? (by === REVIEWER_ID ? 'the second review' : by);

/** Records Jason's (or Destiny's) Approve or Reject for one platform. Append-only history beside the row. */
export async function decide(postId: string, input: DecideInput) {
  const by = bare(s(input.by, 40));
  if (!by || !APPROVERS[by]) refuse('not_permitted', `Only Jason or Destiny decide on a Media Twin post${by ? `; ${by} is not one of them` : ''}.`, 403);
  const platform = s(input.platform, 20) as Platform;
  if (!(PLATFORMS as readonly string[]).includes(platform)) refuse('bad_value', `platform must be one of ${PLATFORMS.join(', ')}.`);
  const decision = s(input.decision, 10);
  if (!(DECISIONS as readonly string[]).includes(decision ?? '')) refuse('bad_value', 'decision must be approve or reject.');
  const note = s(input.note, 2000);
  if (decision === 'reject' && (!note || note.length < 3)) refuse('note_required', 'A reject needs a note saying what was wrong, so the Media Twin can rewrite it.');

  const out = await withTransaction(async (db) => {
    const before = await one(db, postId, true);
    if (!before) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    if (before!.status === 'superseded') refuse('superseded', `${postId} was replaced by a newer revision; decide on that one.`, 409);
    const p = before!.platforms[platform];
    if (!p) refuse('not_found', `${postId} has no ${platform} draft.`, 404);
    if (decision === 'approve' && p!.claim_check_status === 'blocked')
      refuse('claim_blocked', `The ${platform} draft carries a blocked claim (${p!.claim_findings.filter((f) => f.status === 'blocked').map((f) => f.text).join('; ')}), so it cannot be approved. Reject it with a note and the Media Twin will rewrite it.`);
    // The claim rules run again at the click, on the stored text, so a card drawn before a rule existed cannot pass it.
    let effective: string = p!.claim_check_status;
    // Approve posts the tagged link and nothing else: a platform still on the plain link is tagged here, in the same
    // transaction, and one whose text still names another link to the vFarm page after that is refused.
    let draft: PlatformDraft = p!;
    if (decision === 'approve' && !p!.posted_at) {
      draft = tagPlatform(p!, platform, postId, before!.card, { occasion: before!.occasion, run_date: before!.run_date, asset_key: (before!.sources as Record<string, unknown> | undefined)?.asset_key as string | undefined }).next;
      const left = (TAG_IN_TEXT as readonly string[]).includes(platform) ? [draft.text, ...(draft.thread ?? [])].flatMap((t) => untaggedLinks(t, postId)) : [];
      if (left.length) refuse('untagged_link', `The ${platform} draft still links to the vFarm page without its tracked link (${left[0]}), so it cannot be approved. Every Media Twin post carries its own tagged /vfarm link.`);
      const typed = [draft.text, ...(draft.thread ?? [])].flatMap((t) => addressesInCaption(t, platform));
      if (typed.length) refuse('vfarm_address_in_caption', `The ${platform} caption names the vFarm page (${typed[0]}). A caption link is not clickable, so a reader would type it and arrive untagged. Say "link in bio" instead (the tagged link is stored for the bio), then approve.`);
    }
    if (decision === 'approve') {
      const card = before!.card ?? {};
      const again = postClaimCheck(card, p!.text, p!.thread ?? []);
      if (again.status === 'blocked') refuse('claim_blocked', `The ${platform} draft carries a blocked claim, so it cannot be approved. Reject it with a note and the Media Twin will rewrite it.`);
      const targets = again.findings.filter((f) => f.status === 'target');
      const farmTargets = targets.filter((f) => isFarmRule(f.rule));
      const reliability = targets.filter((f) => !isFarmRule(f.rule));
      if (farmTargets.length) {
        const farm = await farmStateGate();
        if (!farm.cleared)
          refuse('claim_farm_state', `The ${platform} draft says something about the real farm ("${farmTargets[0].text.slice(0, 120)}") that the Monitoring Twin does not back yet, so it cannot be approved. Missing: ${farm.missing.join('; ')}. Reject it with a note and the Media Twin will rewrite it as what we are building toward.`);
      }
      if (reliability.length) {
        const gate = await targetGate();
        if (!gate.cleared)
          refuse('claim_target', `The ${platform} draft states a target as fact ("${reliability[0].text.slice(0, 120)}"), so it cannot be approved yet. Missing: ${gate.missing.join('; ')}. Reject it with a note and the Media Twin will rewrite it as what we are building and testing.`);
      }
      if (targets.length) {
        effective = 'flagged';
      } else if (effective === 'target') effective = 'flagged';
    }
    if (decision === 'approve') {
      // SOP aa3a0f96 (V8DL): a Pilot 1 line (how many of the four checks cleared, Stage 1 not passed) is read against the live board at the click.
      const c = p1.check([p!.text, ...(p!.thread ?? [])], await p1.readSnapshot());
      if (!before!.test) await p1Guards.hit('p1_vision_claim', 'media_post', c.findings.some((f) => f.rule === 'p1_vision_sensor_only') ? 'blocked' : 'allowed', `${postId}:${platform}:approve`);
      if (!c.ok) {
        await frictionQuietly({ kind: 'p1_gate', agent: 'media_twin', what_failed: `Approve of ${postId} ${platform} refused: ${c.findings.map((f) => f.claim).join(' | ')}`, rule_applied: 'SOP aa3a0f96 claim check at approve (LOOP-1797781990673-V8DL)', suggested_correction: p1.blockMessage(c), subject_id: postId, source_ref: before!.slack_ts, loop_id: 'LOOP-1797781990673-V8DL' });
        refuse('claim_p1_board', `The ${platform} draft states a Pilot 1 fact the engine does not allow, so it cannot be approved. ${p1.blockMessage(c)}`);
      }
    }
    const now = new Date().toISOString();
    const nextPlatform: PlatformDraft = { ...draft, decision: decision === 'approve' ? 'approved' : 'rejected', decided_by: by, decided_at: now, note: note ?? p!.note };
    const platforms = { ...before!.platforms, [platform]: nextPlatform };
    const status = statusOf({ platforms });
    await db.query(`UPDATE engine_media_posts SET platforms = $2::jsonb, status = $3, updated_at = now() WHERE post_id = $1`, [postId, JSON.stringify(platforms), status]);
    await db.query(
      `INSERT INTO engine_media_post_decisions (post_id, platform, decision, decided_by, note, claim_check_status, via) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [postId, platform, decision, by, note, effective, s(input.via, 60) ?? 'http'],
    );
    await record(
      { event_type: 'media_post_decided', subject_id: postId, lane: 'MEDIA', actor: by, source_ref: before!.slack_ts, detail: { schema: SCHEMA, platform, decision, note, claim_check_status: effective, revision: before!.revision, test: before!.test } },
      db,
    );
    events.changed('media_posts', postId, db);
    const auto_post = decision === 'approve' ? await autoPostFor(db, before!, platform) : { post: false, mode: 'record_only' as const, reason: 'A reject posts nothing.' };
    return { ok: true, post: { ...before!, platforms, status }, decided: { platform, decision, by, by_name: deciderName(by!), note, at: now }, auto_post };
  });
  // After the commit, never awaited: the decision stands whatever the platform says, and the outcome goes in the card's thread.
  if (out.auto_post.post) void runAutoPost(out.post, platform, out.auto_post.mode, by!);
  return out;
}

/* ----------------------------------------------------------------- Approve posts */

/**
 * The standard (15 Nov 2026, Destiny, replacing the approver-of-record trial and the pattern gate before it): the Media
 * Twin drafts, the cards come to Slack, Destiny or Jason approves, and the approved platform posts live. No date window,
 * no weekend rule, no pattern needed. Approval stays the one step a person takes; posting without it comes later.
 * Facebook joined on 6 Nov 2026, once Meta verified the business and the BHA Media Twin app went Live
 * (LOOP-1793989931043-HMJC). LinkedIn joined on 18 Nov 2026: the LinkedIn - BHA credential posts as the BHA Vertical
 * Farm page on the Community Management starter tier (n8n Engine — LinkedIn Page Access Check, run 95292). A test draft runs
 * the check, never a post. The pattern marks are kept as history and read by nothing.
 */
export const AUTO_POST_PLATFORMS: Platform[] = ['instagram', 'x', 'facebook', 'linkedin'];
const POST_PATH = process.env.MEDIA_POST_RUN_PATH?.trim() || '/webhook/media-twin-post';

export type AutoPost = { post: boolean; mode: 'post' | 'check' | 'record_only'; reason: string };

export async function autoPostFor(_db: Queryable, post: Pick<MediaPost, 'pattern_ref' | 'test'>, platform: Platform, _now: Date = new Date()): Promise<AutoPost> {
  if (!AUTO_POST_PLATFORMS.includes(platform)) return { post: false, mode: 'record_only', reason: `${platform} is posted by hand until its automated posting is public.` };
  return post.test ? { post: true, mode: 'check', reason: 'A test draft runs the check and posts nothing.' } : { post: true, mode: 'post', reason: 'Approved, so it posts.' };
}

/** The model the retired second review ran on (24 to 26 Nov 2026), named on the posts it approved. */
export const REVIEWER_MODEL = 'Claude Sonnet 5.5';

/** Pure: how a platform came to be approved, for the post's log line. */
export function decisionPath(post: Pick<MediaPost, 'parent_post_id'>, by: string): string {
  if (by !== REVIEWER_ID) return `approved by ${deciderName(by)}`;
  return post.parent_post_id ? 'passed the second review on a rewrite' : 'passed the second review first time';
}

/**
 * An X post has no cap on how many tweets it may carry (11 Dec 2026, Destiny: a rich post that needs six tweets must
 * not fail the whole draft). Only the 280-character limit on each tweet is held where a draft is saved or edited.
 * X_MAX_TWEETS is kept, as null, so older callers that read it still compile.
 */
export const X_MAX_TWEETS: number | null = null;

/** Pure: refuses an X post a tweet of which is over 280 characters. */
export function xShapeProblem(text: string, thread: string[], fail: (code: string, message: string) => never): void {
  const tweets = [text, ...thread];
  const long = tweets.findIndex((t) => t.length > 280);
  if (long >= 0) fail('too_long', `Tweet ${long + 1} is over 280 characters.`);
}

/** Pure: the thread a platform's news goes in: its own card's thread, else the draft's first card (drafts before 7 Nov). */
export function threadFor(post: Pick<MediaPost, 'platforms' | 'slack_ts'>, platform: Platform): string | null {
  const p = post.platforms[platform];
  return p?.slack_thread_ts || p?.slack_ts || post.slack_ts || null;
}

async function say(post: MediaPost, platform: Platform, text: string): Promise<void> {
  const thread = threadFor(post, platform);
  if (!post.slack_channel || !thread) return;
  await slack.botCall('chat.postMessage', { channel: post.slack_channel, thread_ts: thread, text, unfurl_links: false }).catch(() => undefined);
}

/** The link a platform was recorded as posted with, else null: what stops the one retry from posting twice. */
async function postedLink(postId: string, platform: Platform): Promise<string | null> {
  const r = await query<{ url: string | null; posted_at: string | null }>(`SELECT platforms->$2->>'posted_url' AS url, platforms->$2->>'posted_at' AS posted_at FROM engine_media_posts WHERE post_id = $1`, [postId, platform]);
  const row = r.rows[0];
  return row?.posted_at ? row.url ?? 'posted (link not recorded)' : null;
}

const frictionQuietly = (i: friction.FrictionInput) => friction.recordQuietly(i);

async function runAutoPost(post: MediaPost, platform: Platform, mode: 'post' | 'check' | 'record_only', by: string): Promise<void> {
  const id = post.post_id;
  const call = { mode, post_id: id, platforms: [platform], ...(mode === 'post' ? { confirm: `POST ${id}` } : {}) };
  let live: string | null = null;
  let failure: string | null = null;
  let blocked = false;
  let retried = false;
  // Pilot 1 claim check, right before the send (SOP aa3a0f96, V8DL): the words are read against the live board now, not
  // against the board as it was when the card was approved. A mismatch, or a board that cannot be read, sends nothing.
  if (mode === 'post') {
    const draft = post.platforms[platform];
    const c = p1.check(draft ? [draft.text, ...(draft.thread ?? [])] : [], await p1.readSnapshot());
    if (!post.test) await p1Guards.hit('p1_vision_claim', 'media_post', c.findings.some((f) => f.rule === 'p1_vision_sensor_only') ? 'blocked' : 'allowed', `${id}:${platform}:send`);
    if (!c.ok) {
      blocked = true;
      failure = `blocked before sending: ${p1.blockMessage(c)}`;
      await frictionQuietly({ kind: 'p1_gate', agent: 'media_twin', what_failed: `${id} ${platform} was approved but its Pilot 1 claim failed the check at send: ${c.findings.map((f) => f.claim).join(' | ')}`, rule_applied: 'SOP aa3a0f96 claim check at publish (LOOP-1797781990673-V8DL)', suggested_correction: `${p1.blockMessage(c)}`, subject_id: id, source_ref: post.slack_ts, loop_id: 'LOOP-1797781990673-V8DL' });
    }
  }
  if (!blocked) {
    const attempt = async (): Promise<string> => {
      const key = process.env.DASHBOARD_INBOUND_KEY?.trim();
      if (!key) throw new Error('DASHBOARD_INBOUND_KEY is not set');
      // One-shot proof hook (V8DL Run 2): off unless the env var names this exact post id; fails the first X send only.
      const draftNow = post.platforms[platform];
      const forced = mode === 'post' ? p1.forcedTransientFor({ env: process.env.MEDIA_TEST_FORCE_X_TRANSIENT_POST_ID, postId: id, platform, texts: draftNow ? [draftNow.text, ...(draftNow.thread ?? [])] : [] }) : null;
      if (forced) {
        await frictionQuietly({ kind: 'other', agent: 'media_twin', what_failed: `${id} ${platform}: the system-test hook forced one transient send failure (${forced})`, rule_applied: 'SOP aa3a0f96 V8DL Run 2 test hook: first send fails once, the single retry is allowed through', suggested_correction: 'None: expected during the proof. Remove the hook after Run 2 is recorded.', subject_id: id, source_ref: post.slack_ts, loop_id: 'LOOP-1797781990673-V8DL' });
        throw new Error(forced);
      }
      const r = await fetch(`${n8n.n8nHost()}${POST_PATH}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-key': key }, body: JSON.stringify({ chatInput: JSON.stringify(call) }), signal: AbortSignal.timeout(170_000) });
      const text = await r.text();
      if (!r.ok) throw new Error(`n8n answered ${r.status}: ${text.slice(0, 300)}`);
      if (mode !== 'post') return '';
      const body = JSON.parse(text) as { live?: Record<string, string | null> };
      const link = body.live?.[platform] ?? null;
      if (!link) throw new Error(`the run ended with no ${platform} link: ${text.slice(0, 300)}`);
      return link;
    };
    // One automatic retry for a transient failure (SOP aa3a0f96, V8DL), then a person. Only a real post retries; a check never needs to.
    const out = mode === 'post'
      ? await p1.sendWithOneRetry({ attempt, alreadyPosted: () => postedLink(id, platform) })
      : await attempt().then((l) => ({ sent: true as const, live: l, retried: false })).catch((e) => ({ sent: false as const, error: e instanceof Error ? e.message : String(e), retried: false, transient: false }));
    retried = out.retried;
    if (out.sent) live = out.live || null;
    else {
      failure = out.error;
      await frictionQuietly({ kind: 'other', agent: 'media_twin', what_failed: `${id} ${platform} did not post${out.retried ? ' even after one automatic retry' : out.transient ? '' : ' (a permanent failure, so no retry)'}: ${out.error}`.slice(0, 1400), rule_applied: 'SOP aa3a0f96 one automatic send retry for transient errors, then a person (LOOP-1797781990673-V8DL)', suggested_correction: `Check the ${platform} draft and the platform's answer, then run the post again by hand.`, subject_id: id, source_ref: post.slack_ts, loop_id: 'LOOP-1797781990673-V8DL' });
    }
  }
  await record({ event_type: blocked ? 'media_post_auto_blocked' : failure ? 'media_post_auto_failed' : 'media_post_auto_posted', subject_id: id, lane: 'MEDIA', actor: by, source_ref: post.slack_ts, detail: { schema: SCHEMA, platform, mode, pattern_ref: post.pattern_ref, posted_url: live, error: failure, retried, test: post.test } }).catch((e) => console.error('[media-posts] auto post event not written', e));
  if (failure) console.error(`[media-posts] auto post of ${id} ${platform} failed: ${failure}`);
  // 24 Nov 2026 (Jason, 1795544611.144079): every live post is logged the same day with its link and UTC time.
  // Jason's logging rule (1795544611.144079 thread, 24 Nov 2026): each auto-post carries the final text, the reviewer
  // id and the decision path (passed first review / passed on a rewrite / approved by a person).
  const how = by === REVIEWER_ID ? 'after the second review' : `through ${deciderName(by)}'s Approve`;
  const utc = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const path = decisionPath(post, by);
  const p = post.platforms[platform];
  const finalText = p ? [p.text, ...(p.thread ?? [])].join('\n\n') : '';
  await say(post, platform, failure ? `${platform} on ${id} did not post ${how}: ${failure}. The approval stands. Check the draft before running it again.` : mode === 'post' ? `Posted to ${platform} ${how}, ${utc}: ${live}\nDecision path: ${path}.\nReviewer: ${by === REVIEWER_ID ? `${REVIEWER_ID} (${REVIEWER_MODEL})` : `${deciderName(by)} (${by})`}.\nFinal text:\n${finalText.split('\n').map((l) => '> ' + l).join('\n').slice(0, 3500)}` : `Test draft ${id}: the gate passed for ${platform} and the check ran. Nothing was posted.`);
}

/** Jason or Destiny only. The mark is what opens Approve, so no agent and no engine write can set it. */
export async function markPattern(input: { pattern_ref?: unknown; by?: unknown; reason?: unknown; dry_run?: unknown }) {
  const ref = s(input.pattern_ref, 80);
  const by = bare(s(input.by, 40));
  const reason = s(input.reason, 500);
  if (!by || !OWNERS[by]) refuse('not_permitted', 'Only Jason or Destiny mark a pattern for automated reuse.', 403);
  if (!ref) refuse('bad_value', 'pattern_ref is the Codex entry that holds the pattern.');
  if (!reason || reason.length < 3) refuse('bad_value', 'A reason is required.');
  return withTransaction(async (db) => {
    const codex = await db.query(`SELECT 1 FROM engine_codex_submissions WHERE natural_id = $1 LIMIT 1`, [ref]);
    if (!codex.rows[0]) refuse('not_found', `No Codex entry ${ref}, and the gate needs one.`, 404);
    if (input.dry_run === true) return { ok: true, written: false, pattern_ref: ref };
    const r = await db.query(`INSERT INTO engine_media_pattern_marks (pattern_ref, marked_by, reason) VALUES ($1,$2,$3) ON CONFLICT (pattern_ref) DO NOTHING RETURNING marked_at`, [ref, by!, reason!]);
    if (!r.rows[0]) return { ok: true, written: false, already: true, pattern_ref: ref };
    await record({ event_type: 'media_pattern_marked_for_reuse', subject_id: ref!, lane: 'MEDIA', actor: by!, source_ref: null, detail: { schema: SCHEMA, reason } }, db);
    return { ok: true, written: true, pattern_ref: ref };
  });
}

/** Says which pattern a draft belongs to, or clears it. Only a draft that names a pattern can reach the gate. */
export async function setPattern(postId: string, input: { pattern_ref?: unknown; by?: unknown; dry_run?: unknown }) {
  const by = bare(s(input.by, 40));
  if (!by || !OWNERS[by]) refuse('not_permitted', 'Only Jason or Destiny put a draft on a pattern.', 403);
  const ref = s(input.pattern_ref, 80);
  return withTransaction(async (db) => {
    const row = await one(db, postId, true);
    if (!row) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    if (input.dry_run === true) return { ok: true, written: false, post_id: postId, pattern_ref: ref };
    await db.query(`UPDATE engine_media_posts SET pattern_ref = $2, updated_at = now() WHERE post_id = $1`, [postId, ref]);
    await record({ event_type: 'media_post_pattern_set', subject_id: postId, lane: 'MEDIA', actor: by!, source_ref: row!.slack_ts, detail: { schema: SCHEMA, pattern_ref: ref, was: row!.pattern_ref ?? null } }, db);
    events.changed('media_posts', postId, db);
    return { ok: true, written: true, post_id: postId, pattern_ref: ref };
  });
}

/* ----------------------------------------------------------------- media (clip and still) */

/**
 * A draft's clip and still (5 Dec 2026, Destiny — Jason in C0AFR4BH9UH 1796325738.522079 and 1796415930.613339).
 * Each asset carries where it lives and its generation record (prompt, run id, tool, model), so a reader can trace
 * it; the narrative is the asset Jason and Genie read first (SOP 8a46ab08); an asset not held carries its public
 * label (SOP b147f728, "AI-generated concept"). The asset chosen to ship is one not held, with why. A rewrite keeps
 * the block, so V2 of a draft carries the same clip and still. Pure.
 */
export const MEDIA_SOPS = ['b147f728-865c-4c75-b57b-ff16e5afe309', '8a46ab08-073f-41f9-a237-d2bb711e24fc'];
export interface MediaAsset {
  kind: 'clip' | 'still';
  label: string;
  ref: string;
  prompt: string;
  run_id: string;
  tool: string;
  model: string;
  size: string | null;
  length_s: number | null;
  ai_label: string | null;
  held: boolean;
  held_why: string | null;
}
export interface MediaBlock {
  assets: MediaAsset[];
  narrative: string;
  chosen: string | null;
  chosen_why: string | null;
  card_id: string | null;
  sops: string[];
  set_by: string;
  set_at: string;
}

export function parseMedia(input: unknown, by: string, now = new Date().toISOString()): MediaBlock {
  if (!input || typeof input !== 'object' || Array.isArray(input)) refuse('bad_value', 'media must be an object: {assets, narrative, chosen, chosen_why, card_id}.');
  const m = input as Record<string, unknown>;
  const raw = Array.isArray(m.assets) ? (m.assets as Record<string, unknown>[]) : refuse('missing_field', 'media.assets must be a list of the clip and the still.');
  if (!raw.length || raw.length > 4) refuse('bad_value', 'media.assets holds one to four assets.');
  const labels = new Set<string>();
  const assets: MediaAsset[] = raw.map((a, i) => {
    const at = `media.assets[${i}]`;
    const kind = String(a?.kind ?? '');
    if (kind !== 'clip' && kind !== 'still') refuse('bad_value', `${at}.kind must be clip or still.`);
    const label = s(a.label, 40) ?? refuse('missing_field', `${at} needs a label (e.g. V1, IMG1).`);
    if (labels.has(label!)) refuse('bad_value', `Two assets are labelled ${label}.`);
    labels.add(label!);
    const ref = s(a.ref, 500) ?? refuse('missing_field', `${at} needs ref: an https link or drive:<file id>.`);
    if (!/^https:\/\//.test(ref!) && !/^drive:[A-Za-z0-9_-]{10,}$/.test(ref!)) refuse('bad_value', `${at}.ref must be an https link or drive:<file id>.`);
    const need = (k: string, max = 4000) => s(a[k], max) ?? refuse('missing_field', `${label} has no ${k}: every asset carries its prompt, run_id, tool and model.`);
    const held = a.held === true;
    const held_why = s(a.held_why, 600);
    if (held && (!held_why || held_why.length < 10)) refuse('missing_field', `${label} is held, so it needs held_why (10 characters or more).`);
    const ai_label = s(a.ai_label, 200);
    if (!held && !ai_label) refuse('missing_field', `${label} is not held, so it needs ai_label: the label it carries in public (SOP b147f728, "AI-generated concept").`);
    const len = a.length_s == null ? null : Number(a.length_s);
    return {
      kind: kind as 'clip' | 'still', label: label!, ref: ref!, prompt: need('prompt')!, run_id: need('run_id', 200)!, tool: need('tool', 200)!, model: need('model', 200)!,
      size: s(a.size, 60), length_s: len != null && Number.isFinite(len) && len > 0 ? len : null, ai_label, held, held_why: held ? held_why : null,
    };
  });
  const narrative = s(m.narrative, 6000);
  if (!narrative || narrative.length < 80) refuse('narrative_required', 'media.narrative is required (80 characters or more): where on the rack, what is shown, what was wrong, what we did, what changed and why it matters (SOP 8a46ab08).');
  const chosen = s(m.chosen, 40);
  const chosen_why = s(m.chosen_why, 1000);
  if (chosen) {
    const a = assets.find((x) => x.label === chosen);
    if (!a) refuse('bad_value', `media.chosen names ${chosen}, which is not one of the assets (${[...labels].join(', ')}).`);
    if (a!.held) refuse('bad_value', `${chosen} is held, so it cannot be the asset that ships.`);
    if (!chosen_why || chosen_why.length < 10) refuse('missing_field', 'media.chosen_why says why that asset ships (10 characters or more).');
  }
  const card = s(m.card_id, 60);
  if (card && !/^CARD-\d+-[A-Z0-9]{4}$/.test(card)) refuse('bad_value', 'media.card_id must be a CARD- id.');
  return { assets, narrative: narrative!, chosen, chosen_why: chosen ? chosen_why : null, card_id: card, sops: [...MEDIA_SOPS], set_by: by, set_at: now };
}

/**
 * Sets a draft's media block (Jason or Destiny), for a draft written before it carried one or to record the asset
 * chosen. Refused on a superseded draft, which a rewrite replaced. One media_post_media_set event with the block it
 * replaced.
 */
export async function setMedia(postId: string, input: { media?: unknown; by?: unknown; dry_run?: unknown }) {
  const by = bare(s(input.by, 40));
  if (!by || !OWNERS[by]) refuse('not_permitted', `Only Jason or Destiny set a draft's clip and still${by ? `; ${by} is not one of them` : ''}.`, 403);
  const media = parseMedia(input.media, by!);
  return withTransaction(async (db) => {
    const row = await one(db, postId, true);
    if (!row) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    if (row!.status === 'superseded') refuse('superseded', `${postId} was replaced by a rewrite; set the media on the newest revision.`, 409);
    if (input.dry_run === true) return { ok: true, dry_run: true, written: false, post_id: postId, media };
    await db.query(`UPDATE engine_media_posts SET media = $2::jsonb, updated_at = now() WHERE post_id = $1`, [postId, JSON.stringify(media)]);
    await record({ event_type: 'media_post_media_set', subject_id: postId, lane: 'MEDIA', actor: by!, source_ref: media.card_id, detail: { schema: SCHEMA, assets: media.assets.map((a) => ({ label: a.label, kind: a.kind, held: a.held })), chosen: media.chosen, had_before: Boolean(row!.media) } }, db);
    events.changed('media_posts', postId, db);
    return { ok: true, written: true, post_id: postId, media };
  });
}

/* ----------------------------------------------------------------- governance notes */

export interface GovernanceNote { at: string; by: string; note: string; source_link: string | null }

/**
 * A governance note on a draft (1 Dec 2026, Jason in C0AFR4BH9UH 1796058163.688259): why it was allowed to stand, or
 * held, kept on the record itself so nobody reads a live post as proof of more than it claims. Jason or Destiny only,
 * 10 to 2,000 characters, optionally the link to the message it records. Append-only: a note is never edited or
 * removed, a later one is added. Changes no text, decision or post. One media_post_governance_noted event.
 */
export async function addGovernanceNote(postId: string, input: { note?: unknown; by?: unknown; source_link?: unknown; dry_run?: unknown }) {
  const by = bare(s(input.by, 40));
  if (!by || !OWNERS[by]) refuse('not_permitted', `Only Jason or Destiny add a governance note${by ? `; ${by} is not one of them` : ''}.`, 403);
  const note = s(input.note, 2000);
  if (!note || note.length < 10) refuse('note_required', 'A governance note needs at least 10 characters.');
  const link = s(input.source_link, 500);
  if (link && !/^https:\/\//.test(link)) refuse('bad_value', 'source_link must be an https link.');
  return withTransaction(async (db) => {
    const row = await one(db, postId, true);
    if (!row) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    const entry: GovernanceNote = { at: new Date().toISOString(), by: by!, note: note!, source_link: link };
    const notes = [...(row!.governance_notes ?? []), entry];
    if (input.dry_run === true) return { ok: true, dry_run: true, written: false, post_id: postId, governance_notes: notes };
    await db.query(`UPDATE engine_media_posts SET governance_notes = $2::jsonb, updated_at = now() WHERE post_id = $1`, [postId, JSON.stringify(notes)]);
    await record({ event_type: 'media_post_governance_noted', subject_id: postId, lane: 'MEDIA', actor: by!, source_ref: link ?? row!.slack_ts, detail: { schema: SCHEMA, note: note!.slice(0, 600) } }, db);
    events.changed('media_posts', postId, db);
    return { ok: true, written: true, post_id: postId, governance_notes: notes };
  });
}

/* ----------------------------------------------------------------- tags and loop links */

/**
 * Structured tags and loop links on a draft (15 Dec 2026, Jason in C0AFR4BH9UH 1797365088.499029: they must be fields
 * on the record, the governance note only the audit backup). Jason or Destiny only. Additive and idempotent: tags are
 * lower-risk labels (letters, digits, underscore, hyphen, at most 40 characters, at most 20 a post), loop links must be
 * LOOP- ids this database holds. Nothing is removed here. Changes no text, decision or post. One
 * media_post_links_set event. dry_run writes nothing.
 */
export async function setLinks(postId: string, input: { add_tags?: unknown; add_loop_links?: unknown; by?: unknown; dry_run?: unknown }) {
  const by = bare(s(input.by, 40));
  if (!by || !OWNERS[by]) refuse('not_permitted', `Only Jason or Destiny set a draft's tags and loop links${by ? `; ${by} is not one of them` : ''}.`, 403);
  const list = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' && v ? v.split(/[,\s]+/) : []).map((x) => String(x).trim()).filter(Boolean);
  const tags = list(input.add_tags);
  const loops = list(input.add_loop_links);
  if (!tags.length && !loops.length) refuse('nothing_to_set', 'Send add_tags, add_loop_links or both.');
  for (const t of tags) if (!/^[A-Za-z0-9_-]{1,40}$/.test(t)) refuse('bad_value', `Tag "${t}" must be letters, digits, underscore or hyphen, 40 characters at most.`);
  for (const l of loops) if (!/^LOOP-[0-9]+-[A-Z0-9]{4}$/.test(l)) refuse('bad_value', `"${l}" is not a loop id (LOOP-<ms>-<4>).`);
  return withTransaction(async (db) => {
    const row = await one(db, postId, true);
    if (!row) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    for (const l of loops) {
      const held = (await db.query(`SELECT 1 FROM engine_loops WHERE natural_id = $1 LIMIT 1`, [l])).rows.length;
      if (!held) refuse('loop_not_found', `${l} is not a loop this dashboard holds.`, 404);
    }
    const merge = (have: unknown, add: string[]) => [...new Set([...(Array.isArray(have) ? (have as string[]) : []), ...add])];
    const nextTags = merge(row!.tags, tags);
    if (nextTags.length > 20) refuse('too_many', 'At most 20 tags on a post.');
    const nextLoops = merge(row!.loop_links, loops);
    if (input.dry_run === true) return { ok: true, dry_run: true, written: false, post_id: postId, tags: nextTags, loop_links: nextLoops };
    await db.query(`UPDATE engine_media_posts SET tags = $2::jsonb, loop_links = $3::jsonb, updated_at = now() WHERE post_id = $1`, [postId, JSON.stringify(nextTags), JSON.stringify(nextLoops)]);
    await record({ event_type: 'media_post_links_set', subject_id: postId, lane: 'MEDIA', actor: by!, source_ref: row!.slack_ts, detail: { schema: SCHEMA, tags: nextTags, loop_links: nextLoops } }, db);
    events.changed('media_posts', postId, db);
    return { ok: true, written: true, post_id: postId, tags: nextTags, loop_links: nextLoops };
  });
}

/* ----------------------------------------------------------------- edit */

export interface EditInput {
  platform: string;
  text?: string | null;
  thread?: string[] | null;
  by: string;
  reason: string;
  dry_run?: boolean;
}

/**
 * Changes one platform's words directly (5 Nov 2026, Destiny): a person's exact lines, where a reject would send them
 * through the model. Jason or Destiny only, on a platform still waiting for its decision, or approved but never
 * posted, which the edit sends back to waiting (7 Dec 2026), so approved text can never change underneath the approval. The claim rules run on the new words, and the old words stay on the platform.
 * The Slack card is not redrawn, so the dashboard and read_media_posts hold the current text.
 */
export async function editText(postId: string, input: EditInput) {
  const by = bare(s(input.by, 40));
  if (!by || !OWNERS[by]) refuse('not_permitted', `Only Jason or Destiny edit a Media Twin post${by ? `; ${by} is not one of them` : ''}.`, 403);
  const platform = s(input.platform, 20) as Platform;
  if (!(PLATFORMS as readonly string[]).includes(platform)) refuse('bad_value', `platform must be one of ${PLATFORMS.join(', ')}.`);
  const reason = s(input.reason, 500);
  if (!reason || reason.length < 3) refuse('reason_required', 'An edit needs a reason of at least 3 characters.');
  const text = input.text === undefined || input.text === null ? null : String(input.text).trim();
  if (text === '') refuse('bad_value', 'text cannot be empty.');
  if (input.thread != null && (!Array.isArray(input.thread) || input.thread.some((t) => !String(t).trim()))) refuse('bad_value', 'thread must be a list of non-empty strings.');
  if (text === null && input.thread == null) refuse('missing_field', 'Send text, thread or both.');

  return withTransaction(async (db) => {
    const before = await one(db, postId, true);
    if (!before) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    if (before!.status === 'superseded') refuse('superseded', `${postId} was replaced by a newer revision; edit that one.`, 409);
    const p = before!.platforms[platform];
    if (!p) refuse('not_found', `${postId} has no ${platform} draft.`, 404);
    if (p!.posted_at || p!.posted_id) refuse('already_posted', `The ${platform} draft has been posted.`, 409);
    // 7 Dec 2026 (Destiny): an approved platform that never went out (the post failed) can be edited, and the edit
    // takes its approval away: the new words go back to waiting, so approved text never changes under an approval.
    if (p!.decision === 'rejected') refuse('already_decided', `The ${platform} draft is already rejected, so its words cannot change.`, 409);
    const reopened = p!.decision === 'approved';
    // An edit keeps the draft's tagged link: a plain vFarm link in the new words is tagged again.
    const tagged = tagPlatform({ ...p!, text: text ?? p!.text }, platform, postId, before!.card, { occasion: before!.occasion, run_date: before!.run_date, asset_key: (before!.sources as Record<string, unknown> | undefined)?.asset_key as string | undefined }).next;
    const nextText = tagged.text;
    const nextThread = input.thread != null ? input.thread.map((t) => String(t).trim()) : p!.thread;
    if (platform === 'x') xShapeProblem(nextText, nextThread, refuse);
    const card = before!.card ?? {};
    const checked = postClaimCheck(card, nextText, nextThread);
    let status: ClaimStatus = checked.status;
    let findings = checked.findings;
    let target_gate: TargetGate | undefined;
    let farm_gate: TargetGate | undefined;
    if (status === 'target') {
      const settled = await settleClaims(findings);
      target_gate = settled.gate;
      farm_gate = settled.farm_gate;
      status = settled.status;
      findings = settled.findings;
    }
    const now = new Date().toISOString();
    const edits = [...(p!.edits ?? []), { at: now, by: by!, reason: reason!, before_text: p!.text, before_thread: p!.thread }];
    const next: PlatformDraft = {
      ...p!, text: nextText, tagged_link: tagged.tagged_link, format: tagged.format, thread: nextThread, claim_check_status: status, claim_findings: findings, edits,
      ...(target_gate ? { target_gate } : {}), ...(farm_gate ? { farm_gate } : {}),
      ...(reopened ? { decision: 'pending', decided_by: null, decided_at: null } : {}),
    };
    const platforms = { ...before!.platforms, [platform]: next };
    const overall = worst(Object.values(platforms).map((x) => x!.claim_check_status));
    const reopenedNote = reopened ? `The ${platform} draft was approved but never posted; this edit takes the approval away, so it needs Approve again.` : undefined;
    if (input.dry_run) return { ok: true, dry_run: true, written: false, platform: next, claim_check_status: overall, reopened, ...(reopenedNote ? { note: reopenedNote } : {}) };
    await db.query(`UPDATE engine_media_posts SET platforms = $2::jsonb, claim_check_status = $3, status = $4, updated_at = now() WHERE post_id = $1`, [postId, JSON.stringify(platforms), overall, statusOf({ platforms })]);
    await record(
      { event_type: 'media_post_edited', subject_id: postId, lane: 'MEDIA', actor: by, source_ref: before!.slack_ts, detail: { schema: SCHEMA, platform, reason, claim_check_status: status, reopened } },
      db,
    );
    events.changed('media_posts', postId, db);
    return { ok: true, written: true, platform: next, claim_check_status: overall, reopened, ...(reopenedNote ? { note: reopenedNote } : {}) };
  });
}

/**
 * Every draft still waiting brought onto its tagged links (29 Nov 2026). Runs once at every boot and on
 * POST /api/engine/media-posts/retag; safe to repeat, because a platform already tagged is left unchanged. Only a
 * platform that has not gone out and is not rejected is touched, and only its link: the claim check ignores links, so
 * no decision or check is redone. Each draft changed keeps its old text on the platform's edits and writes one
 * media_post_retagged event.
 */
export async function retagWaiting(input: { dry_run?: boolean } = {}) {
  const ids = (await query<{ post_id: string }>(`SELECT post_id FROM engine_media_posts WHERE status <> 'superseded' ORDER BY created_at`)).rows.map((r) => r.post_id);
  const changed: { post_id: string; platforms: string[] }[] = [];
  for (const id of ids) {
    await withTransaction(async (db) => {
      const before = await one(db, id, true);
      if (!before || before.status === 'superseded') return;
      const platforms = { ...before.platforms };
      const touched: string[] = [];
      for (const [k, v] of Object.entries(before.platforms)) {
        if (!v || v.posted_at || v.decision === 'rejected') continue;
        const t = tagPlatform(v, k, id, before.card, { occasion: before.occasion, run_date: before.run_date, asset_key: (before.sources as Record<string, unknown> | undefined)?.asset_key as string | undefined });
        if (!t.changed) continue;
        const edits = t.next.text !== v.text ? [...(v.edits ?? []), { at: new Date().toISOString(), by: 'engine', reason: 'Tagged /vfarm link added (Jason, 28 Nov 2026: no plain /vfarm links on Media Twin posts)', before_text: v.text, before_thread: v.thread }] : v.edits;
        platforms[k as Platform] = { ...t.next, ...(edits ? { edits } : {}) };
        touched.push(k);
      }
      if (!touched.length) return;
      changed.push({ post_id: id, platforms: touched });
      if (input.dry_run) return;
      await db.query(`UPDATE engine_media_posts SET platforms = $2::jsonb, updated_at = now() WHERE post_id = $1`, [id, JSON.stringify(platforms)]);
      await record({ event_type: 'media_post_retagged', subject_id: id, lane: 'MEDIA', actor: 'engine', source_ref: before.slack_ts, detail: { schema: SCHEMA, platforms: touched, test: before.test } }, db);
      events.changed('media_posts', id, db);
    });
  }
  return { ok: true, dry_run: input.dry_run === true, checked: ids.length, retagged: changed.length, posts: changed };
}

/* ----------------------------------------------------------------- posted */

/**
 * The live post, recorded on the platform it went to (6 Nov 2026, Destiny). `Media Twin — Post Approved Draft`
 * calls this after each platform answers. Only an approved platform can be marked, and a platform already marked
 * is refused, so a second run cannot claim a second post.
 */
export async function recordPosted(postId: string, input: { platform?: unknown; posted_id?: unknown; posted_url?: unknown; dry_run?: unknown; correction_reason?: unknown; by?: unknown }) {
  const platform = s(input.platform, 20);
  if (!(PLATFORMS as readonly string[]).includes(platform ?? '')) refuse('bad_value', `platform must be one of ${PLATFORMS.join(', ')}.`);
  const postedId = s(input.posted_id, 200);
  const postedUrl = s(input.posted_url, 500);
  const by = s(input.by, 40);
  if (by && !OWNERS[by]) refuse('not_permitted', `Only Jason or Destiny record a live link; ${by} is not one of them.`, 403);
  if (!postedId) refuse('bad_value', 'posted_id is required.');
  if (!postedUrl || !/^https:\/\//.test(postedUrl)) refuse('bad_value', 'posted_url must be the live https link.');
  return withTransaction(async (db) => {
    const row = await one(db, postId, true);
    if (!row) refuse('not_found', `No Media Twin post ${postId}.`, 404);
    const d = row!.platforms[platform as Platform];
    if (!d) return refuse('not_found', `${postId} has no ${platform} draft.`, 404);
    if (d.decision !== 'approved') refuse('not_approved', `${platform} on ${postId} is ${d.decision}, not approved.`, 409);
    // A link already held is replaced only with a written reason, and the old one stays on the platform.
    const correction = s(input.correction_reason, 500);
    if (d.posted_id && !correction) refuse('already_posted', `${platform} on ${postId} is already posted: ${d.posted_url}`, 409);
    if (input.dry_run === true) return { ok: true, written: false, platform, posted_url: postedUrl };
    const at = new Date().toISOString();
    const earlier = (d as { posted_history?: unknown[] }).posted_history ?? [];
    const history = d.posted_id ? { posted_history: [...earlier, { posted_id: d.posted_id, posted_url: d.posted_url, posted_at: d.posted_at, replaced_at: at, reason: correction }] } : {};
    const next = { ...row!.platforms, [platform as Platform]: { ...d, posted_id: postedId, posted_url: postedUrl, posted_at: at, ...history } };
    await db.query(`UPDATE engine_media_posts SET platforms = $2::jsonb, updated_at = now() WHERE post_id = $1`, [postId, JSON.stringify(next)]);
    await record(
      { event_type: 'media_post_published', subject_id: postId, lane: 'MEDIA', actor: by ?? 'n8n:Media Twin — Post Approved Draft', source_ref: row!.slack_ts, detail: { schema: SCHEMA, platform, posted_id: postedId, posted_url: postedUrl, test: row!.test, ...(correction ? { correction } : {}) } },
      db,
    );
    events.changed('media_posts', postId, db);
    return { ok: true, written: true, platform, posted_id: postedId, posted_url: postedUrl, posted_at: at };
  });
}

/* ----------------------------------------------------------------- metrics */

export async function addMetrics(postId: string, input: Record<string, unknown>) {
  const platform = s(input.platform, 20);
  if (!(PLATFORMS as readonly string[]).includes(platform ?? '')) refuse('bad_value', `platform must be one of ${PLATFORMS.join(', ')}.`);
  const n = (k: string) => (input[k] == null || input[k] === '' ? null : Number.isFinite(Number(input[k])) ? Math.round(Number(input[k])) : refuse('bad_value', `${k} must be a number.`));
  const exists = await query(`SELECT 1 FROM engine_media_posts WHERE post_id = $1`, [postId]);
  if (!exists.rows.length) refuse('not_found', `No Media Twin post ${postId}.`, 404);
  const r = await query<{ id: string }>(
    `INSERT INTO engine_media_post_metrics (post_id, platform, impressions, reach, likes, comments, shares, saves, clicks, raw)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb) RETURNING id::text`,
    [postId, platform, n('impressions'), n('reach'), n('likes'), n('comments'), n('shares'), n('saves'), n('clicks'), JSON.stringify(input.raw ?? {})],
  );
  events.changed('media_posts', postId);
  return { ok: true, metric_id: Number(r.rows[0].id) };
}

/* ----------------------------------------------------------------- read */

/**
 * What went live, compact (20 Nov 2026, Destiny: Genie asked "what went out on LinkedIn today" and read twenty
 * whole drafts, which ran it out of time before it found the links). One line per platform posted since a time,
 * newest first: the draft, the platform, when, the live link and the whole text. Test drafts left out.
 */
export async function posted(input: { since: string; platform?: string | null; limit?: number }) {
  const since = new Date(input.since);
  if (Number.isNaN(since.getTime())) throw Object.assign(new Error('since must be a date or time'), { status: 422 });
  const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 200);
  const vals: unknown[] = [since.toISOString()];
  let plat = '';
  if (input.platform) {
    vals.push(input.platform);
    plat = ` AND e.key = $2`;
  }
  const r = await query<{ post_id: string; platform: string; posted_at: string; posted_url: string | null; text: string | null; status: string; occasion: string | null }>(
    `SELECT p.post_id, e.key AS platform, e.value->>'posted_at' AS posted_at, e.value->>'posted_url' AS posted_url,
            e.value->>'text' AS text, p.status, p.occasion
       FROM engine_media_posts p, jsonb_each(p.platforms) e
      WHERE p.test = false AND e.value->>'posted_at' IS NOT NULL AND (e.value->>'posted_at')::timestamptz >= $1::timestamptz${plat}
      ORDER BY (e.value->>'posted_at')::timestamptz DESC LIMIT ${limit}`,
    vals,
  );
  return {
    schema: SCHEMA,
    since: since.toISOString(),
    platform: input.platform ?? 'all',
    count: r.rows.length,
    posted: r.rows,
    note: r.rows.length ? 'Each line is one platform that went live, with its link, read from the draft record.' : 'No platform was posted live in this window, as far as the draft records show. A post made by hand and never recorded on its draft would not appear here.',
  };
}

/** Pure: the words a search looks for, at most 8, each at least 2 characters (24 Nov 2026). */
export function searchWords(search: string | null | undefined): string[] {
  return [...new Set(String(search ?? '').toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length >= 2))].slice(0, 8);
}

export async function read(input: { post_id?: string | null; status?: string | null; include_test?: boolean; limit?: number; search?: string | null; slack_ts?: string | null } = {}) {
  const where: string[] = [];
  const vals: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    vals.push(v);
    where.push(sql.replaceAll('?', `$${vals.length}`));
  };
  if (input.post_id) add('post_id = ?', input.post_id);
  if (input.status) add('status = ?', input.status);
  // 24 Nov 2026 (Destiny): Genie could only see the newest drafts, so it told Jason a 10 Nov post was never posted.
  // search finds a draft by its own words wherever it sits; slack_ts finds the draft a Slack card or thread is about.
  const words = searchWords(input.search);
  for (const w of words) add(`lower(post_id || ' ' || coalesce(angle, '') || ' ' || coalesce(card::text, '') || ' ' || coalesce(platforms::text, '')) LIKE '%' || ? || '%'`, w);
  if (input.slack_ts) add(`(slack_ts = ? OR EXISTS (SELECT 1 FROM jsonb_each(platforms) e WHERE e.value->>'slack_ts' = ? OR e.value->>'slack_thread_ts' = ?))`, input.slack_ts);
  if (!input.include_test && !input.post_id) where.push('test = false');
  const limit = Math.min(Math.max(Number(input.limit) || 100, 1), 500);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const r = await query(`SELECT ${COLS} FROM engine_media_posts ${whereSql} ORDER BY created_at DESC LIMIT ${limit}`, vals);
  const m = await query<{ n: string; oldest: Date | null; newest: Date | null }>(`SELECT count(*)::text AS n, min(created_at) AS oldest, max(created_at) AS newest FROM engine_media_posts ${whereSql}`, vals);
  const posts = r.rows.map((x) => show(x as Record<string, unknown>));
  const ids = posts.map((p) => p.post_id);
  const hist = ids.length
    ? await query<{ post_id: string; platform: string; decision: string; decided_by: string; note: string | null; at: Date }>(
        `SELECT post_id, platform, decision, decided_by, note, at FROM engine_media_post_decisions WHERE post_id = ANY($1) ORDER BY at ASC`,
        [ids],
      )
    : { rows: [] };
  const met = ids.length
    ? await query(`SELECT DISTINCT ON (post_id, platform) post_id, platform, read_at, impressions, reach, likes, comments, shares, saves, clicks FROM engine_media_post_metrics WHERE post_id = ANY($1) ORDER BY post_id, platform, read_at DESC`, [ids])
    : { rows: [] };
  const c = await query<Record<string, string>>(
    `SELECT count(*) FILTER (WHERE NOT test)::text AS drafts,
            count(*) FILTER (WHERE NOT test AND status IN ('in_review','partly_decided'))::text AS waiting,
            count(*) FILTER (WHERE NOT test AND status = 'approved')::text AS approved,
            count(*) FILTER (WHERE NOT test AND status = 'rejected')::text AS rejected,
            count(*) FILTER (WHERE NOT test AND claim_check_status = 'blocked')::text AS blocked,
            count(*) FILTER (WHERE NOT test AND claim_check_status = 'target')::text AS target,
            count(*) FILTER (WHERE test)::text AS tests
       FROM engine_media_posts`,
  );
  const k = c.rows[0] ?? {};
  const matched = Number(m.rows[0]?.n ?? 0);
  const isoOf = (d: unknown) => (d instanceof Date ? d.toISOString() : d ? String(d) : null);
  const shown = posts.map((p) => p.created_at).sort();
  return {
    schema: SCHEMA,
    // What was looked at, first, so a cut answer still says how far back it reached (24 Nov 2026).
    looked_at: {
      matched,
      returned: posts.length,
      all_returned: posts.length >= matched,
      search: words.length ? words.join(' ') : null,
      slack_ts: input.slack_ts ?? null,
      oldest_returned: shown[0] ?? null,
      newest_returned: shown[shown.length - 1] ?? null,
      oldest_matching: isoOf(m.rows[0]?.oldest),
      note: posts.length >= matched
        ? 'Every draft matching this lookup is in the answer.'
        : `Only the newest ${posts.length} of ${matched} matching drafts are in the answer. A draft older than ${shown[0] ?? 'these'} is not shown: search by its words or post_id before saying it was not done.`,
    },
    // One line per draft before the whole drafts, so the key facts survive a cut: what it is and where each platform stands.
    summary: posts.map((p) => ({
      post_id: p.post_id,
      run_date: p.run_date,
      status: p.status,
      headline: String((p.card as Record<string, unknown> | null)?.headline ?? '').replace(/\*/g, ''),
      platforms: Object.fromEntries(Object.entries(p.platforms ?? {}).map(([k2, v]) => {
        const gap = noCardNote(p, v);
        return [k2, v?.posted_url ? `live ${v.posted_url}` : `${v?.decision ?? 'none'}${v?.claim_check_status && v.claim_check_status !== 'clean' ? ` (${v.claim_check_status})` : ''}${gap ? `; ${gap}` : ''}${v?.miss ? `; MISS ${v.miss.state}${v.miss.loop_id ? ` (${v.miss.loop_id})` : ''}` : ''}`];
      })),
    })),
    counts: { drafts: Number(k.drafts ?? 0), waiting_on_decision: Number(k.waiting ?? 0), approved: Number(k.approved ?? 0), rejected: Number(k.rejected ?? 0), blocked: Number(k.blocked ?? 0), target: Number(k.target ?? 0), test_drafts: Number(k.tests ?? 0) },
    posts: posts.map((p) => ({
      ...p,
      decisions: hist.rows.filter((h) => h.post_id === p.post_id).map((h) => ({ ...h, by_name: APPROVERS[h.decided_by] ?? h.decided_by, at: h.at instanceof Date ? h.at.toISOString() : String(h.at) })),
      metrics: (met.rows as Record<string, unknown>[]).filter((m) => m.post_id === p.post_id),
    })),
    rules: [
      'Blocked: "sensor-driven irrigation" and "fully automated farm" are not true of vFarm yet; a blocked platform cannot be approved.',
      `Target: a reliability claim stated as today's behaviour ("no surprises", "only runs when needed", "feels like an appliance"); it cannot be approved until ${STAGE_GATE_LOOP} is Closed, a real Stage 1 record has passed and a real cabinet log is saved as evidence under ${TARGET_PROOF_GATE}. Framed as what we are building or testing, it is fine.`,
      'Flagged: a number about how the farm performs or what it earns; Jason checks it before approving.',
      'Jason or Destiny decide; a reject carries a note, and the Media Twin rewrites the draft from it as the next revision.',
      'Approve posts that platform live on LinkedIn, X, Facebook and Instagram, any day (the standard from 15 Nov 2026, LinkedIn from 18 Nov). A platform with a live link went out; one approved with no link has not posted yet.',
    ],
  };
}
