/**
 * The closed-loop evidence contract and its self-heal (16 Dec 2026, Destiny; LOOP-1797426903240-THKU, the "HYQL class":
 * a loop Closed without the evidence it needs, which a person then had to close by hand).
 *
 * The contract uses only what exists: Close Why, Close Evidence, Close Assumptions, the proof type, and the stores
 * a reference resolves in (EV- records in engine_evidence). `assess` (pure) reads one Closed loop and names every gap.
 * The sweep reads recently Closed loops (latest row per loop_id, last `RULE.window_days`, no backfill) and then:
 *   - links on its own only when the match is deterministic: no usable reference, and exactly one saved, non-test EV
 *     record that either names this loop (loop_id) or is quoted in the loop's own text. The link is one write of
 *     Close Evidence through the shared write path, so the loop's history keeps it.
 *   - otherwise records one `closed_evidence_gap` event and opens one incident for a person (Bays lane, subsystem
 *     AGENT, class CLOSE_EVIDENCE), never guessing which record was meant.
 * A loop with no gap, or whose gap is already linked or on an incident, is left alone (dedupe keys). It never reopens or
 * closes a loop. `refusals` reads why a close was refused, by audit id, from engine_mcp_writes, so Genie can say what
 * the dashboard refused without a person pasting it. Numbers live in RULE.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import * as bharag from './bharag';
import * as mirror from './mirror';
import * as events from './events';
import * as timers from './timers';
import { CLOSE_EVIDENCE_REF } from './writeGuards';
import { WATCHED, hasProofType, loopOwner } from './proofRule';

type Row = Record<string, unknown>;
export const RULE = { window_days: 14, every_minutes: 30, max_per_pass: 25, min_why: 20, min_assumptions: 4 } as const;
const EV_RE = /\bEV-\d{10,}-[A-Z0-9]{4}\b/g;
const CTX = { endpoint: 'timer:closed_evidence', method: 'TIMER', key_label: 'in-process' };
const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

export type Gap = 'close_why_missing' | 'close_evidence_missing' | 'close_assumptions_missing' | 'ev_not_held' | 'ev_test_only' | 'proof_type_missing';
export interface EvInfo { held: boolean; test: boolean; proof_type?: string | null }

/** Every EV id the loop's own text names (close fields, notes, decision log), each once. Pure. */
export function evIdsIn(f: Row): string[] {
  const text = [f['Close Why'], f['Close Evidence'], f['Close Assumptions'], f['Progress Note'], f.decision_log].map(str).join(' ');
  return [...new Set(text.match(EV_RE) ?? [])];
}

/**
 * What a Closed loop lacks. `evs` is what the evidence store says about each EV id it names. Pure.
 * A reference that is not an EV id (a PR, a link, an audit number) is accepted as written: the contract checks that one
 * exists, and the separate close validator checks structure.
 */
export function assess(f: Row, evs: Record<string, EvInfo>): Gap[] {
  const gaps: Gap[] = [];
  if (str(f['Close Why']).trim().length < RULE.min_why) gaps.push('close_why_missing');
  const evidence = str(f['Close Evidence']);
  if (!evidence.trim() || !CLOSE_EVIDENCE_REF.test(evidence)) gaps.push('close_evidence_missing');
  if (str(f['Close Assumptions']).trim().length < RULE.min_assumptions) gaps.push('close_assumptions_missing');
  const named = evidence.match(EV_RE) ?? [];
  if (named.length) {
    const info = named.map((id) => evs[id]);
    if (info.every((i) => !i || !i.held)) gaps.push('ev_not_held');
    else if (info.every((i) => !i || !i.held || i.test)) gaps.push('ev_test_only');
  }
  if (WATCHED[loopOwner(f)] && !hasProofType(`${str(f['Close Why'])} ${evidence} ${str(f['Proof Type'])} ${str(f.proof_type)} ${str(f.decision_log)}`)) gaps.push('proof_type_missing');
  return gaps;
}

/**
 * The one record that can be linked without guessing, or null. Only for a loop with no usable reference. The EV ids it
 * could be: those the loop's own text quotes plus those saved against this loop (engine_evidence.loop_id). Exactly one
 * saved, non-test candidate links; none or several do not. Pure.
 */
export function deterministicLink(f: Row, candidates: string[], evs: Record<string, EvInfo>): string | null {
  const evidence = str(f['Close Evidence']);
  if (evidence.trim() && CLOSE_EVIDENCE_REF.test(evidence)) return null;
  const ok = [...new Set([...evIdsIn(f), ...candidates])].filter((id) => evs[id]?.held && !evs[id].test);
  return ok.length === 1 ? ok[0] : null;
}

async function evInfo(ids: string[]): Promise<Record<string, EvInfo>> {
  if (!ids.length) return {};
  const r = await query<Row>(`SELECT evidence_id, proof_type, test FROM engine_evidence WHERE evidence_id = ANY($1)`, [ids]);
  return Object.fromEntries(r.rows.map((x) => [String(x.evidence_id), { held: true, test: x.test === true, proof_type: (x.proof_type as string | null) ?? null }]));
}

/** Latest row per loop_id, Closed, changed within the window. */
export async function closedLoops(days: number = RULE.window_days, loopId?: string): Promise<Array<{ id: string; loop_id: string; fields: Row }>> {
  const r = await query<{ id: string; natural_id: string; fields: Row }>(
    `SELECT id::text AS id, natural_id, fields FROM (
       SELECT DISTINCT ON (natural_id) id, natural_id, fields, updated_at FROM engine_loops
        WHERE natural_id IS NOT NULL AND ($2::text IS NULL OR natural_id = $2) ORDER BY natural_id, updated_at::timestamptz DESC
     ) l WHERE lower(fields->>'Status') = 'closed' AND ($2::text IS NOT NULL OR updated_at::timestamptz > now() - ($1 || ' days')::interval)
     ORDER BY updated_at::timestamptz DESC LIMIT 500`,
    [String(days), loopId ?? null],
  );
  return r.rows.map((x) => ({ id: x.id, loop_id: x.natural_id, fields: x.fields }));
}

async function savedAgainst(loopId: string): Promise<string[]> {
  const r = await query<{ evidence_id: string }>(`SELECT evidence_id FROM engine_evidence WHERE loop_id = $1 AND test = false`, [loopId]);
  return r.rows.map((x) => x.evidence_id);
}

async function openIncident(loopId: string, what: string, gaps: Gap[]): Promise<string | null> {
  const body = {
    type: 'INC' as const, subsystem: 'AGENT', source: 'bays', severity: 'warning',
    summary: `Closed loop ${loopId} has no usable evidence: ${gaps.join(', ')}`,
    payload: {
      lane: 'bays', workflow_or_scenario: 'Closed-loop evidence contract (dashboard)', failed_node_or_component: loopId,
      error_class: 'CLOSE_EVIDENCE',
      error_message: `${loopId} (${what.slice(0, 160)}) is Closed and its record has: ${gaps.join(', ')}. Nothing was linked because no single saved record matches.`,
      error_message_original_bytes: null, execution_id: loopId, impact_tags: ['loops', 'close_evidence'],
      retry_policy: { retryable: false, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
      self_healing_strategy: 'A person opens the loop, adds Close Why, a Close Evidence reference someone can open (an EV record, PR, audit number or link) and Close Assumptions, or reopens it if the work is not done. read_closed_evidence names the exact gaps.',
      research_needed: false, research_id: null, commercial_hint: null, resolved_at: null, resolved_by: null,
    },
  };
  try {
    const opened = await bharag.openIncident('bays', body);
    try {
      const res = opened.raw && typeof opened.raw === 'object' ? (opened.raw as Row) : {};
      const inc = (res.incident && typeof res.incident === 'object' ? res.incident : res) as Row;
      await mirror.upsert('incidents', { fields: { ...body, resolution_status: 'open', created_at: new Date().toISOString(), ...inc, entity_id: opened.id }, lane_id: 'bays' }, 'engine');
      await query(`UPDATE engine_incidents SET open_now = true, last_seen_open = $2 WHERE natural_id = $1`, [opened.id, new Date().toISOString()]);
      events.changed('incidents');
    } catch (e) {
      console.error(`[closed-evidence] Engine health copy of ${opened.id} was not written: ${e instanceof Error ? e.message : String(e)}`);
    }
    return opened.id;
  } catch (e) {
    console.error(`[closed-evidence] the incident for ${loopId} was not opened: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export interface Finding { loop_id: string; title: string; gaps: Gap[]; link: string | null; evs: Record<string, EvInfo> }

/** Every Closed loop in the window with a gap, and what would be linked. Reads only. */
export async function findings(days: number = RULE.window_days, loopId?: string): Promise<Finding[]> {
  const loops = await closedLoops(days, loopId);
  const ids = [...new Set(loops.flatMap((l) => evIdsIn(l.fields)))];
  const evs = await evInfo(ids);
  const out: Finding[] = [];
  for (const l of loops) {
    const gaps = assess(l.fields, evs);
    if (!gaps.length) continue;
    const cand = gaps.includes('close_evidence_missing') ? await savedAgainst(l.loop_id) : [];
    const extra = await evInfo(cand.filter((c) => !evs[c]));
    out.push({ loop_id: l.loop_id, title: str(l.fields.What).slice(0, 160), gaps, link: deterministicLink(l.fields, cand, { ...evs, ...extra }), evs });
  }
  return out;
}

export async function sweep(dryRun = false): Promise<Row> {
  const found = (await findings()).slice(0, RULE.max_per_pass);
  let linked = 0, raised = 0;
  const detail: Row[] = [];
  for (const f of found) {
    if (f.link) {
      if (dryRun) { detail.push({ loop_id: f.loop_id, action: 'would_link', ev: f.link }); continue; }
      const row = (await closedLoops(RULE.window_days, f.loop_id))[0];
      if (!row) continue;
      const prev = str(row.fields['Close Evidence']).trim();
      try {
        await engineWrite.patchRecord('loops', row.id, { 'Close Evidence': prev ? `${prev}; ${f.link}` : f.link, 'Close Evidence Linked By': `closed-evidence sweep, ${new Date().toISOString().slice(0, 10)}` }, { ...CTX, t0: Date.now() }, f.loop_id);
        await engineEvents.record({ event_type: 'closed_evidence_linked', subject_id: f.loop_id, lane: null, actor: 'closed-evidence', source_ref: 'closedEvidence', dedupe_key: `closed_evidence_linked:${f.loop_id}:${f.link}`, detail: { evidence_id: f.link, gaps: f.gaps } });
        linked++;
        detail.push({ loop_id: f.loop_id, action: 'linked', ev: f.link });
      } catch (e) {
        detail.push({ loop_id: f.loop_id, action: 'link_failed', error: e instanceof Error ? e.message : String(e) });
      }
      continue;
    }
    if (dryRun) { detail.push({ loop_id: f.loop_id, action: 'would_raise', gaps: f.gaps }); continue; }
    const key = `closed_evidence_gap:${f.loop_id}:${f.gaps.join('+')}`;
    const r = await engineEvents.record({ event_type: 'closed_evidence_gap', subject_id: f.loop_id, lane: null, actor: 'closed-evidence', source_ref: 'closedEvidence', dedupe_key: key, detail: { gaps: f.gaps, title: f.title } });
    if (!r.recorded) continue;
    const inc = await openIncident(f.loop_id, f.title, f.gaps);
    if (inc) raised++;
    detail.push({ loop_id: f.loop_id, action: 'incident', gaps: f.gaps, incident: inc });
  }
  return { ok: true, checked: found.length, linked, incidents: raised, dry_run: dryRun, detail };
}

/** Why closes were refused, from the audit rows, newest first. `auditId` reads one. */
export async function refusals(opts: { auditId?: number; loopId?: string; days?: number; limit?: number } = {}): Promise<Row[]> {
  const params: unknown[] = [];
  const where = [`tool IN ('update_record', 'update_records', 'archive_record')`, `outcome = 'refused'`];
  if (opts.auditId) { params.push(opts.auditId); where.push(`id = $${params.length}`); }
  else {
    params.push(String(opts.days ?? 7)); where.push(`at > now() - ($${params.length} || ' days')::interval`);
    if (opts.loopId) { params.push(opts.loopId); where.push(`(target = $${params.length} OR arguments::text LIKE '%' || $${params.length} || '%')`); }
  }
  params.push(Math.min(opts.limit ?? 20, 50));
  const r = await query<Row>(
    `SELECT id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, tool, target, detail, actor, agent FROM engine_mcp_writes WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT $${params.length}`,
    params,
  );
  return r.rows.map((x) => ({ audit_id: x.id, at: x.at, tool: x.tool, target: x.target, actor: x.actor, agent: x.agent, reason: str(x.detail).slice(0, 1500) }));
}

let timer: NodeJS.Timeout | null = null;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    timers.beat('closed evidence');
    sweep()
      .then((r) => { if (Number(r.linked) || Number(r.incidents)) console.log(`[closed-evidence] linked ${String(r.linked)}, incidents ${String(r.incidents)}`); })
      .catch((e) => console.error(`[closed-evidence] sweep failed: ${e instanceof Error ? e.message : String(e)}`));
  };
  setTimeout(tick, 180_000).unref();
  timer = timers.every(tick, RULE.every_minutes * 60_000);
  timer.unref();
}
