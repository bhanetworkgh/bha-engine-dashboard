/**
 * Self-Improvement Twin friction log (20 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797785861.572699, Genie Builder V1.5).
 * One structured row per time Genie (or the dashboard on its behalf) hits friction: a nudge refused, an owner that
 * is not the closer, a P1 gate that blocks. Each row says what failed, which rule or pattern was applied and the
 * correction to apply next time. This table is the source of truth for how Genie evolves, not DMs or a hand-written
 * decision_log. Append-only: a trigger refuses edits and removals (migration 248).
 *
 * Two writers: the dashboard itself, from the P1 intent check, so nothing depends on Genie remembering to call a hook;
 * and `log_friction_event` for friction the dashboard cannot see (a harness block, an owner mismatch Genie found).
 * `ownerCorrection` is the deterministic Owner_Correction rule for Decision Watches whose owner is not the closer.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';

export const KINDS = ['nudge_refused', 'owner_mismatch', 'p1_gate', 'harness_block', 'other'] as const;
export type FrictionKind = (typeof KINDS)[number];

export interface FrictionInput {
  kind: FrictionKind;
  agent: string;
  what_failed: string;
  rule_applied: string;
  suggested_correction: string;
  subject_id?: string | null;
  source_ref?: string | null;
  loop_id?: string | null;
}

const clip = (v: unknown, n: number): string => String(v ?? '').trim().slice(0, n);
const newId = () => `FE-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0')}`;

export type FrictionResult = { ok: true; friction_id: string } | { ok: false; reason: string; message: string };

export async function record(input: FrictionInput): Promise<FrictionResult> {
  if (!(KINDS as readonly string[]).includes(input.kind)) return { ok: false, reason: 'bad_kind', message: `kind is one of ${KINDS.join(', ')}.` };
  const what = clip(input.what_failed, 1500);
  const rule = clip(input.rule_applied, 600);
  const fix = clip(input.suggested_correction, 1500);
  if (what.length < 8 || rule.length < 4 || fix.length < 8) return { ok: false, reason: 'incomplete', message: 'A friction event needs what failed (8+ characters), the rule or pattern applied (4+) and the suggested correction (8+).' };
  const id = newId();
  await query(
    `INSERT INTO engine_friction_events (friction_id, kind, agent, what_failed, rule_applied, suggested_correction, subject_id, source_ref, loop_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, input.kind, clip(input.agent, 40) || 'unknown', what, rule, fix, clip(input.subject_id, 200) || null, clip(input.source_ref, 400) || null, clip(input.loop_id, 60) || null],
  );
  await engineEvents
    .record({ event_type: 'friction_event_logged', subject_id: id, lane: 'SELF_IMPROVEMENT', actor: input.agent || 'unknown', source_ref: input.source_ref ?? null, detail: { kind: input.kind, rule_applied: rule, subject_id: input.subject_id ?? null }, dedupe_key: `friction:${id}` })
    .catch((e) => console.error(`[friction] event for ${id} not recorded: ${e instanceof Error ? e.message : String(e)}`));
  return { ok: true, friction_id: id };
}

/** Never throws: the caller is already refusing something and must not lose that refusal to a logging fault. */
export async function recordQuietly(input: FrictionInput): Promise<string | null> {
  try {
    const r = await record(input);
    return r.ok ? r.friction_id : null;
  } catch (e) {
    console.error(`[friction] not recorded: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export async function list(opts: { kind?: string | null; agent?: string | null; subject_id?: string | null; limit?: number } = {}) {
  const lim = Math.min(Math.max(Math.floor(opts.limit || 20), 1), 100);
  const where: string[] = [];
  const params: unknown[] = [];
  for (const [col, v] of [['kind', opts.kind], ['agent', opts.agent], ['subject_id', opts.subject_id]] as const) {
    if (v) {
      params.push(v);
      where.push(`${col} = $${params.length}`);
    }
  }
  params.push(lim);
  const rows = await query(`SELECT * FROM engine_friction_events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT $${params.length}`, params);
  const total = await query<{ n: string }>(`SELECT count(*)::text AS n FROM engine_friction_events`);
  return { ok: true, total: Number(total.rows[0]?.n ?? 0), returned: rows.rows.length, events: rows.rows };
}

/* ------------------------------------------------------------ Owner_Correction */

const DESTINY = 'U0AEW3TBYH1';
const JASON = 'U0A9V97949F';

/** A person named in a phrase: a literal Slack id, else Destiny or Jason by name. */
export function personIn(s: string): string | null {
  const lit = /\bU[A-Z0-9]{8,}\b/.exec(s);
  if (lit) return lit[0];
  if (/\bdestiny\b/i.test(s)) return DESTINY;
  if (/\bjason\b/i.test(s)) return JASON;
  return null;
}

export interface WatchView {
  watch_id: string;
  owner_user_id: string;
  next_step?: string | null;
  decision?: string | null;
  history?: Array<{ at?: string; what?: string }> | null;
}
export interface OwnerCorrection {
  ok: boolean;
  watch_id: string;
  current_owner: string;
  proposed_owner: string | null;
  action: 'Owner_Correction' | 'none';
  rule: string | null;
  evidence: string | null;
  patch: { tool: 'update_decision_watch'; args: { watch_id: string; owner_user_id: string; requester_user_id: string } } | null;
  note: string;
}

/**
 * The closer is read from what people wrote on the watch, newest statement first, never guessed:
 *  R1 "Owner field should be <person>" (an explicit ruling about the owner field);
 *  R2 "Closer-of-record: <person>";
 *  R3 "<Destiny or Jason> closes".
 * A watch whose owner already is the closer needs nothing. A watch that names no closer is left alone and says so.
 */
export function ownerCorrection(w: WatchView, requester = DESTINY): OwnerCorrection {
  const text = [String(w.next_step ?? ''), ...(w.history ?? []).map((h) => String(h.what ?? ''))].join('\n');
  const rules: Array<{ rule: string; re: RegExp }> = [
    { rule: 'R1 explicit owner ruling ("Owner field should be <person>")', re: /owner field should be ([^.;\n]{3,60})/gi },
    { rule: 'R2 closer-of-record ("Closer-of-record: <person>")', re: /closer[- ]of[- ]record:?\s*([^.;\n]{3,60})/gi },
    { rule: 'R3 stated closer ("<person> closes")', re: /\b(Destiny|Jason)\b[^.\n]{0,20}\bcloses\b/gi },
  ];
  for (const { rule, re } of rules) {
    const hits = [...text.matchAll(re)];
    for (let i = hits.length - 1; i >= 0; i--) {
      const who = personIn(hits[i][1] ?? hits[i][0]);
      if (!who) continue;
      const evidence = hits[i][0].trim().slice(0, 200);
      if (who === w.owner_user_id) return { ok: true, watch_id: w.watch_id, current_owner: w.owner_user_id, proposed_owner: who, action: 'none', rule, evidence, patch: null, note: 'The owner already is the closer. Nothing to correct.' };
      return { ok: true, watch_id: w.watch_id, current_owner: w.owner_user_id, proposed_owner: who, action: 'Owner_Correction', rule, evidence, patch: { tool: 'update_decision_watch', args: { watch_id: w.watch_id, owner_user_id: who, requester_user_id: requester } }, note: `Proposed owner: ${who}. Applying the patch needs Destiny or Jason as requester.` };
    }
  }
  return { ok: false, watch_id: w.watch_id, current_owner: w.owner_user_id, proposed_owner: null, action: 'none', rule: null, evidence: null, patch: null, note: 'No person has written who closes this watch, so no owner is proposed. Ask Jason or Destiny one question: who closes it?' };
}
