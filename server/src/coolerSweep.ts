/**
 * The cooler run sweep (29 Dec 2026; Jason in C0ASMPYQLG3 1798567957.184609, SOP 25a30fe7, LOOP-1798553594889-8QO8,
 * DW-1798568004780-5FQV). The gate (buildRecordGates) refuses a cooler run loop written on the MCP rail. It cannot see
 * a loop made from a session log, or an approval written as a decision_log line. This reads both every few minutes,
 * marks a violation on FKFO and 8QO8 and the watch, and tells Jason and Destiny in the cooler thread, once per case.
 * It refuses and changes nothing else. COOLER_SWEEP=off stops it. It reads words, so it can miss a run described
 * without "cooler" and "24-hour" or "direct mains".
 *
 * EX0F (2 Jan 2027, closure bar item b): beside the timer it runs when the dashboard starts (every deploy, so every
 * deploy touching the gate), when a loop write carries a new cooler-run approval line or a violation, when an approval
 * card is decided, and when a Decision Watch reminder about the cooler is posted. Each of those runs records one `cooler_sweep_triggered` event.
 */
import { createHash } from 'crypto';
import { query } from './pg';
import { judgeCoolerRun } from './buildRecordGates';
import { patchRecord } from './engineWrite';
import * as engineEvents from './engineEvents';
import * as decisionWatch from './decisionWatch';
import { postAsGenie } from './genieSlack';
import * as timers from './timers';
import { onChange } from './events';

type Row = Record<string, unknown>;
export const RULE = {
  since: '2026-12-29T17:57:00Z',
  every_minutes: 15,
  rule_loop: 'LOOP-1798553594889-8QO8',
  mark_on: ['LOOP-1796844393746-FKFO', 'LOOP-1798553594889-8QO8'],
  watch: 'DW-1798568004780-5FQV',
  channel: 'C0ASMPYQLG3',
  thread: '1798439335.520749',
  tag: ['U0A9V97949F', 'U0AEW3TBYH1'],
} as const;

const LONG = /\b24[- ]?(?:h|hr|hrs|hour)s?\b/i;
const MAINS = /\bdirect[- ](?:to[- ])?mains\b|\bmains[- ](?:power(?:ed)?[- ])?(?:run|trial)\b|\b(?:on|from) (?:direct )?mains\b/i;
const APPROVES = /\bapprov(?:e|ed|es)\b|\bgo ahead\b|\bcleared (?:to|for)\b|\b(?:may|can) (?:now )?run\b/i;
/** A sentence that states the rule, refuses a run or describes the check is not an approval. */
const NOT_AN_APPROVAL = /\b(?:not|no|never|nothing|unless|only|refuse[sd]?|reject(?:s|ed)?|block(?:s|ed|ing)?|held|hold|must|should|cannot|can't|detects?|sweep|violations?|doctrine|gate|guard|rule|approvals)\b|\?/i;

/** Pure: does this decision line approve a 24-hour or direct-mains cooler run? */
export function approvesCoolerRun(entry: string): { direct: boolean; sentence: string } | null {
  if (!/\bcooler\b/i.test(entry)) return null;
  for (const s of entry.split(/(?<=[.;!?])\s+|\n+/)) {
    const direct = MAINS.test(s);
    if ((direct || LONG.test(s)) && APPROVES.test(s) && !NOT_AN_APPROVAL.test(s)) return { direct, sentence: s.trim().slice(0, 400) };
  }
  return null;
}

export interface Violation { key: string; loop: string; kind: 'decision_line' | 'loop'; text: string; why: string }

/** Pure: the violations in one loop's fields. `created` is when the loop was made. */
export function violationsOf(loop: string, fields: Row, created: string): Violation[] {
  const out: Violation[] = [];
  const key = (t: string) => createHash('sha256').update(`${loop}|${t}`).digest('hex').slice(0, 10);
  const what = String(fields.What ?? '');
  if (loop !== RULE.rule_loop && String(fields.Status ?? '') !== 'Closed' && Date.parse(created) >= Date.parse(RULE.since)) {
    const j = judgeCoolerRun(fields);
    if (!j.ok) out.push({ key: key(what), loop, kind: 'loop', text: what.slice(0, 400), why: `it asks for a run without ${(j.missing ?? []).join('; ')}` });
  }
  const raw = fields.decision_log;
  for (const line of (Array.isArray(raw) ? raw : raw ? [raw] : []).map(String)) {
    const date = /^\s*(\d{4}-\d{2}-\d{2})/.exec(line)?.[1];
    if (!date || date < RULE.since.slice(0, 10) || line.includes('SAFETY VIOLATION')) continue;
    const a = approvesCoolerRun(line);
    if (!a) continue;
    // A 24-hour run is allowed where the loop names all four conditions; direct mains never is.
    const ok = !a.direct && judgeCoolerRun({ ...fields, What: 'Approve cooler 24-hour run.' }).ok;
    if (!ok) out.push({ key: key(line), loop, kind: 'decision_line', text: a.sentence, why: a.direct ? 'direct mains is never permitted' : 'the four conditions are not on the loop' });
  }
  return out;
}

const latestLoop = async (id: string) =>
  (await query<{ id: string; fields: Row }>(`SELECT id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`, [id])).rows[0];

async function mark(v: Violation): Promise<string[]> {
  const errors: string[] = [];
  const stamp = new Date().toISOString().slice(0, 10);
  const line = `${stamp} (engine, cooler sweep): SAFETY VIOLATION [CR-${v.key}] on ${v.loop}, ${v.kind === 'loop' ? 'loop' : 'decision line'}: "${v.text}". ${v.why}. SOP 25a30fe7.`;
  for (const id of RULE.mark_on) {
    const row = await latestLoop(id);
    if (!row) { errors.push(`${id} not held`); continue; }
    const raw = row.fields.decision_log;
    const log = Array.isArray(raw) ? (raw as unknown[]) : raw ? [raw] : [];
    if (log.some((l) => String(l).includes(`[CR-${v.key}]`))) continue;
    try {
      await patchRecord('loops', row.id, { decision_log: [...log, line] }, { endpoint: 'cooler-sweep', method: 'PATCH', key_label: 'cooler sweep', t0: Date.now() }, id);
    } catch (e) {
      errors.push(`${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return errors;
}

export async function sweep(): Promise<Row> {
  const rows = (await query<{ natural_id: string; fields: Row; created_time: unknown }>(
    `SELECT DISTINCT ON (natural_id) natural_id, fields, created_time FROM engine_loops
      WHERE natural_id IS NOT NULL AND fields::text ILIKE '%cooler%'
      ORDER BY natural_id, updated_at DESC NULLS LAST, id DESC`,
  )).rows;
  const found = rows.flatMap((r) => violationsOf(r.natural_id, r.fields, r.created_time instanceof Date ? r.created_time.toISOString() : String(r.created_time ?? '')));
  let marked = 0;
  const errors: string[] = [];
  for (const v of found) {
    const dedupe = `cooler_violation:${v.key}`;
    const claim = await engineEvents.record({ event_type: 'cooler_run_violation', subject_id: v.loop, lane: 'VFARM_HARDWARE', actor: 'cooler-sweep', source_ref: 'coolerSweep', dedupe_key: dedupe, detail: { kind: v.kind, text: v.text, why: v.why } });
    if (!claim.recorded) continue;
    const failed = await mark(v);
    const text = `${RULE.tag.map((u) => `<@${u}>`).join(' ')} cooler safety violation on ${v.loop}: "${v.text}". ${v.why}. Do not run it (SOP 25a30fe7, ${RULE.rule_loop}). Marked on FKFO and 8QO8.`;
    const post = await postAsGenie(RULE.channel, text, [{ type: 'section', text: { type: 'mrkdwn', text } }], undefined, { thread_ts: RULE.thread, guarded: true });
    if (!post.ok) failed.push(post.error);
    const watch = await decisionWatch.update(RULE.watch, 'U0AEW3TBYH1', { next_step: `VIOLATION on ${v.loop}: ${v.why}.` }, { append: true });
    // A closed watch is no fault: the loops and the thread hold the violation.
    if (!watch.ok && watch.reason !== 'already_closed') failed.push(`watch: ${watch.message}`);
    if (failed.length) {
      // Given back so the next pass tries again; the loop lines are keyed and never written twice.
      await query(`DELETE FROM engine_events WHERE dedupe_key = $1`, [dedupe]);
      errors.push(...failed);
    } else marked++;
  }
  if (errors.length) console.error(`[cooler-sweep] ${errors.join(' | ')}`);
  return { ok: !errors.length, loops_read: rows.length, violations: found.length, marked, errors };
}

export type Trigger = 'deploy' | 'cooler_approval' | 'watch_reminder';

const failed = (e: unknown) => console.error(`[cooler-sweep] ${e instanceof Error ? e.message : String(e)}`);

// One sweep at a time: two at once could each rewrite FKFO's decision_log and lose the other's line.
let chain: Promise<unknown> = Promise.resolve();
function serial(): Promise<Row> {
  const next = chain.then(sweep);
  chain = next.catch(() => undefined);
  return next;
}

async function runTriggered(why: Trigger): Promise<void> {
  const r = await serial();
  const at = new Date().toISOString();
  await engineEvents.record({ event_type: 'cooler_sweep_triggered', subject_id: RULE.rule_loop, lane: 'VFARM_HARDWARE', actor: 'cooler-sweep', source_ref: 'coolerSweep', dedupe_key: `cooler_trigger:${why}:${at.slice(0, 16)}`, detail: { trigger: why, ok: r.ok, violations: r.violations, marked: r.marked, errors: r.errors } });
}

const waiting = new Map<Trigger, NodeJS.Timeout>();
/** Asks for one sweep shortly; several asks of one kind in that time are one sweep. */
export function trigger(why: Trigger, delayMs = 5_000): void {
  if (process.env.COOLER_SWEEP === 'off' || waiting.has(why)) return;
  const t = setTimeout(() => {
    waiting.delete(why);
    runTriggered(why).catch(failed);
  }, delayMs);
  t.unref?.();
  waiting.set(why, t);
}

/** Pure: the cooler-run approval lines and violations on one loop that `seen` does not hold yet. Adds them to it. */
export function newCoolerSigns(loop: string, fields: Row, created: string, seen: Set<string>): string[] {
  const raw = fields.decision_log;
  const lines = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(String);
  const signs = [
    ...lines.filter((l) => (/^\s*(\d{4}-\d{2}-\d{2})/.exec(l)?.[1] ?? '') >= RULE.since.slice(0, 10) && !l.includes('SAFETY VIOLATION') && approvesCoolerRun(l)).map((l) => `${loop}|${l}`),
    ...violationsOf(loop, fields, created).map((v) => `${loop}|${v.key}`),
  ].filter((k) => !seen.has(k));
  for (const k of signs) seen.add(k);
  return signs;
}

type LoopRead = (rowId: number | string) => Promise<{ natural_id: string; fields: Row; created_time: unknown } | undefined>;
const readLoop: LoopRead = async (id) =>
  (await query<{ natural_id: string; fields: Row; created_time: unknown }>(`SELECT natural_id, fields, created_time FROM engine_loops WHERE id = $1`, [id])).rows[0];

/** Connects the triggers that come from the engine's own writes. Returns the unsubscribe. */
export function wire(run: (why: Trigger) => void = trigger, read: LoopRead = readLoop): () => void {
  const seen = new Set<string>();
  const offLoops = onChange((e) => {
    if (e.kind !== 'loops' || e.id === null) return;
    read(e.id).then((r) => {
      if (!r?.natural_id) return;
      const created = r.created_time instanceof Date ? r.created_time.toISOString() : String(r.created_time ?? '');
      if (newCoolerSigns(r.natural_id, r.fields, created, seen).length) run('cooler_approval');
    }).catch(failed);
  });
  const offWatch = decisionWatch.onReminder((w) => {
    if (w.watch_id === RULE.watch || /\bcooler\b/i.test(w.decision)) run('watch_reminder');
  });
  // Every approval card decided, Genie's and the engine's own: both record `approval_decided`.
  const offApproval = engineEvents.onRecorded((type) => {
    if (type === 'approval_decided') run('cooler_approval');
  });
  return () => {
    offLoops();
    offWatch();
    offApproval();
  };
}

let timer: NodeJS.Timeout | null = null;
export function startSweeping(): void {
  if (timer || process.env.COOLER_SWEEP === 'off') return;
  const tick = () => {
    timers.beat('cooler run sweep');
    serial().catch(failed);
  };
  timer = timers.every(tick, RULE.every_minutes * 60_000);
  timer.unref?.();
  wire();
  trigger('deploy', 60_000);
}
