/**
 * Media Twin Pilot 1 claim check and one-retry send (20 Dec 2026, Destiny; Jason in C0AFR4BH9UH 1797781774.147079:
 * "SOP alone is not enough", SOP aa3a0f96-237c-4518-8a3a-65a49e40d723, loop LOOP-1797781990673-V8DL).
 *
 * Two enforcement rules for any Media Twin post that states Pilot 1 facts:
 *  1. CLAIM CHECK. A post that says how many of the four Pilot 1 checks have cleared ("zero of four"), or that Stage 1
 *     has not passed, is checked against the live board (`engine_vfarm_gates`, real Stage 1 records only) when the
 *     platform is approved and again right before it is sent. A count that is not the live count, a "not passed" that is
 *     no longer true, or a board that cannot be read blocks the send until the text is corrected. A person still
 *     approves the final post; this only guarantees the words match the board at that moment.
 *  2. ONE RETRY. A transient failure sending to X, Facebook, Instagram or LinkedIn (a network error, a timeout, a 5xx or
 *     429 from n8n or the dashboard) is retried once; a permanent one (a refusal, revoked auth, a 4xx) is not, and a
 *     retry that fails too escalates to a person with a friction row. The retry never sends a platform twice: if the
 *     post was recorded as posted in between, it is counted as sent.
 *
 * A third rule, P1-EVID-1 (29 Dec 2026): a P1 line that presents plant vision as live evidence is blocked while the mode
 * is SENSOR_ONLY, whatever the board says (p1EvidenceMode.ts).
 *
 * Everything here is pure except `readSnapshot`, so both rules are tested without a database or a network.
 */
import { query } from './pg';
import { countsForStage1 } from './stage1Run';
import * as evidenceMode from './p1EvidenceMode';

const CHECKS = ['canopy_climate_check', 'root_zone_moisture_check', 'airflow_velocity_check', 'early_disease_detection_check'] as const;
const WORDS: Record<string, number> = { zero: 0, no: 0, none: 0, one: 1, two: 2, three: 3, four: 4 };
const NUMBER_WORDS = ['zero', 'none', 'no', 'one', 'two', 'three', 'four'];

/* ----------------------------------------------------------------- the board */

export interface BoardRecord {
  id: string;
  status: string;
  passed: number;
  failed: number;
  pending: number;
}
export interface BoardSnapshot {
  read_at: string;
  total_checks: number;
  /** The most checks a real Stage 1 record on the run that counts has passed. The claim "N of four cleared" is read against this. */
  best_passed: number;
  stage1_passed: boolean;
  records: BoardRecord[];
}

/** Pure: the snapshot from the stored Stage 1 rows. Fixtures are never passed in. */
export function snapshotFrom(rows: { object_id: string; status: string; fields: Record<string, unknown> }[], now = new Date()): BoardSnapshot {
  const records = rows.map((r) => {
    const states = CHECKS.map((c) => {
      const v = r.fields?.[c];
      const s = v && typeof v === 'object' ? String((v as Record<string, unknown>).status ?? 'pending') : 'pending';
      return s === 'passed' || s === 'failed' ? s : 'pending';
    });
    return { id: r.object_id, status: r.status, passed: states.filter((s) => s === 'passed').length, failed: states.filter((s) => s === 'failed').length, pending: states.filter((s) => s === 'pending').length };
  });
  return {
    read_at: now.toISOString(),
    total_checks: CHECKS.length,
    best_passed: records.reduce((m, r) => Math.max(m, r.passed), 0),
    stage1_passed: rows.some((r) => r.status === 'passed'),
    records,
  };
}

/** Reads the live board. Returns null when it cannot be read, which the check treats as "cannot verify, block". */
export async function readSnapshot(): Promise<BoardSnapshot | null> {
  try {
    const r = await query<{ object_id: string; status: string; fields: Record<string, unknown> }>(
      `SELECT object_id, status, fields FROM engine_vfarm_gates WHERE kind = 'stage1' AND is_fixture IS NOT TRUE ORDER BY created_at, id`,
    );
    // One run counts (Jason, 24 Dec 2026): a duplicate or old record never makes the count or the pass.
    return snapshotFrom(r.rows.filter((x) => countsForStage1(typeof x.fields?.loop_ref === 'string' ? x.fields.loop_ref : null)));
  } catch (e) {
    console.error(`[media-p1] board not read: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/* ----------------------------------------------------------------- the claims in the words */

export type P1Claim = { kind: 'checks_cleared'; count: number; text: string } | { kind: 'stage1_not_passed'; text: string } | { kind: 'vision_live'; text: string };

const COUNT_OF_FOUR = new RegExp(`\\b(${NUMBER_WORDS.join('|')}|[0-4])\\s+of\\s+(?:the\\s+|our\\s+)?(?:four|4)\\b(?:[^.!?\\n]{0,60}?\\bchecks?\\b)?`, 'gi');
const STAGE1 = /\bstage[\s-]*(?:1|one)\b/i;
const NOT_PASSED = /\b(?:not\s+(?:yet\s+)?(?:passed|cleared|complete[d]?|done)|hasn['’]?t\s+(?:yet\s+)?(?:passed|cleared)|has\s+not\s+(?:yet\s+)?(?:passed|cleared)|still\s+in\s+stage[\s-]*(?:1|one)|in\s+stage[\s-]*(?:1|one)\s+testing|yet\s+to\s+pass)\b/i;

/** Pure: every Pilot 1 claim the words make. A line that says no such thing returns nothing. */
export function claimsIn(texts: string[]): P1Claim[] {
  const out: P1Claim[] = [];
  for (const raw of texts) {
    const sentences = String(raw ?? '').split(/(?<=[.!?])\s+|\n+/);
    for (const sentence of sentences) {
      for (const m of sentence.matchAll(COUNT_OF_FOUR)) {
        const w = m[1].toLowerCase();
        const n = w in WORDS ? WORDS[w] : Number(w);
        // "one of four" about something that is not the checks ("one of four renders") needs the word checks or pilot near it.
        if (/\bchecks?\b/i.test(m[0]) || /\b(?:pilot|stage)\b/i.test(sentence)) out.push({ kind: 'checks_cleared', count: n, text: sentence.trim().slice(0, 240) });
      }
      if (STAGE1.test(sentence) && NOT_PASSED.test(sentence)) out.push({ kind: 'stage1_not_passed', text: sentence.trim().slice(0, 240) });
    }
  }
  for (const text of evidenceMode.visionAsLive(texts)) out.push({ kind: 'vision_live', text });
  return out;
}

export interface P1Finding {
  rule: 'p1_count_mismatch' | 'p1_stage1_now_passed' | 'p1_board_unreadable' | 'p1_vision_sensor_only';
  claim: string;
  why: string;
}
export interface P1Check {
  /** False when the words make no Pilot 1 claim, so there is nothing to check. */
  applies: boolean;
  ok: boolean;
  claims: P1Claim[];
  findings: P1Finding[];
  board: BoardSnapshot | null;
}

/** Pure: the words against the board. An unreadable board blocks any post that makes a Pilot 1 claim. */
export function check(texts: string[], board: BoardSnapshot | null): P1Check {
  const claims = claimsIn(texts);
  if (!claims.length) return { applies: false, ok: true, claims, findings: [], board };
  const findings: P1Finding[] = claims.filter((c) => c.kind === 'vision_live').map((c) => ({ rule: 'p1_vision_sensor_only', claim: c.text, why: evidenceMode.WHY }));
  const boardClaim = claims.find((c) => c.kind !== 'vision_live');
  if (!board) {
    if (boardClaim) findings.push({ rule: 'p1_board_unreadable', claim: boardClaim.text, why: 'The Pilot 1 board could not be read, so the claim cannot be checked. Nothing posts until it can.' });
    return { applies: true, ok: false, claims, board, findings };
  }
  for (const c of claims) {
    if (c.kind === 'checks_cleared' && c.count !== board.best_passed) {
      findings.push({ rule: 'p1_count_mismatch', claim: c.text, why: `The post says ${c.count} of ${board.total_checks} Pilot 1 checks have cleared; the live board shows ${board.best_passed} of ${board.total_checks} (${board.records.map((r) => `${r.id} ${r.passed}/${board.total_checks}`).join(', ') || 'no real Stage 1 record'}), read ${board.read_at}.` });
    }
    if (c.kind === 'stage1_not_passed' && board.stage1_passed) {
      findings.push({ rule: 'p1_stage1_now_passed', claim: c.text, why: `The post says Stage 1 has not passed; the live board shows a Stage 1 record passed (${board.records.filter((r) => r.status === 'passed').map((r) => r.id).join(', ')}), read ${board.read_at}.` });
    }
  }
  return { applies: true, ok: findings.length === 0, claims, findings, board };
}

/** One sentence saying what is wrong and what to do, for a refusal or a thread line. */
export function blockMessage(c: P1Check): string {
  const why = [...new Set(c.findings.map((f) => f.why))].join(' ');
  const board = c.findings.some((f) => f.rule !== 'p1_vision_sensor_only') ? ' Correct the Pilot 1 line to match the board.' : '';
  return `${why}${board} Edit the draft, then Approve again.`;
}

/* ----------------------------------------------------------------- the one retry */

export type SendOutcome = { sent: true; live: string; retried: boolean } | { sent: false; error: string; retried: boolean; transient: boolean };

const PERMANENT = /\b(?:revoked|unauthori[sz]ed|forbidden|refus(?:ed|al)|invalid (?:token|credential|grant)|permission|policy violation|duplicate (?:content|status|post)|not approved|rejected by|oauth|expired token|content (?:blocked|violat))\b|answered (?:400|401|403|404|409|410|422)\b/i;
const TRANSIENT = /\b(?:timeout|timed out|aborted|abort|fetch failed|econnreset|econnrefused|etimedout|enotfound|eai_again|socket hang up|network|temporar(?:y|ily)|try again|rate limit|too many requests|slow|overloaded|bad gateway|service unavailable|gateway time-?out)\b|answered (?:408|425|429|500|502|503|504|520|521|522|524)\b/i;

/** Pure: is this failure worth one retry? A permanent signal always wins, and an unknown failure is not retried. */
export function isTransient(message: string): boolean {
  if (PERMANENT.test(message)) return false;
  return TRANSIENT.test(message);
}

/* ------------------------------------------------- the one-shot send test hook (V8DL Run 2) */

/**
 * SOP aa3a0f96 proof hook (Jason, C0AFR4BH9UH 1797781774.147079, 20 Dec 2026): forces exactly ONE transient failure on the
 * first X send of ONE named, clearly labelled system-test post, so the single retry can be seen to succeed in production.
 * Off unless MEDIA_TEST_FORCE_X_TRANSIENT_POST_ID names that exact post id, X only, and the draft must say "SYSTEM TEST".
 * Remove it, or unset the variable, once the proof is recorded.
 */
export const FORCED_TRANSIENT_MESSAGE = 'n8n answered 503: forced transient failure (SYSTEM TEST hook, one shot)';
const forcedFired = new Set<string>();

export function forcedTransientFor(i: { env?: string | undefined; postId: string; platform: string; texts: string[] }): string | null {
  const wanted = (i.env ?? '').trim();
  if (!wanted || wanted !== i.postId || i.platform !== 'x') return null;
  if (!i.texts.some((t) => /SYSTEM TEST/.test(t))) return null;
  if (forcedFired.has(i.postId)) return null;
  forcedFired.add(i.postId);
  return FORCED_TRANSIENT_MESSAGE;
}

/** For tests only: lets one process run the one-shot twice. */
export function resetForcedTransient(): void { forcedFired.clear(); }

export interface RetryDeps {
  /** One send attempt: resolves with the live link, or throws. */
  attempt: () => Promise<string>;
  /** The platform's link if the post was recorded as posted since the first attempt, else null. Guards a double post. */
  alreadyPosted: () => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
}

/** One automatic retry for a transient failure, then give up for a person. Never retries a permanent failure. */
export async function sendWithOneRetry(deps: RetryDeps): Promise<SendOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  try {
    return { sent: true, live: await deps.attempt(), retried: false };
  } catch (first) {
    const error = first instanceof Error ? first.message : String(first);
    if (!isTransient(error)) return { sent: false, error, retried: false, transient: false };
    await sleep(deps.delayMs ?? 5000);
    try {
      const already = await deps.alreadyPosted();
      if (already) return { sent: true, live: already, retried: true };
    } catch {
      // Cannot tell whether it went out: do not send again, a double post is worse than a person looking.
      return { sent: false, error: `${error} (not retried: could not confirm the first attempt did not post)`, retried: false, transient: true };
    }
    try {
      return { sent: true, live: await deps.attempt(), retried: true };
    } catch (second) {
      const again = second instanceof Error ? second.message : String(second);
      return { sent: false, error: `${again} (after one automatic retry; first failure: ${error})`, retried: true, transient: isTransient(again) };
    }
  }
}
