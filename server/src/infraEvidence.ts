/**
 * SOP 56c788ee: an infrastructure loop closes only on evidence the engine can read (ratified 19 Dec 2026, Jason in
 * C0ASMPYQLG3 1797007208.883139: warn for one week from 19 Dec, then refuse).
 *
 * In scope: the close reason names drains or fills, hw_events, sensors, wet loops, air coolers, pump or valve timing,
 * or racks or coolers in production; or the loop is VFARM_HARDWARE and marked P1. A close reason that says "doc-only"
 * is out of scope (section 1).
 *
 * Passes when the proof type is live_natural and the close names at least one vFarm history row
 * ("hw_events row 72", "log_excerpts id 354") and every row named is held here; or names a live vFarm state read
 * (vfarm_device_status, vfarm_vision_images) with its UTC time. Only the close itself is read (Close Why,
 * Close Evidence and decision_log lines the write adds), so an old "row 72 not readable" line never counts as proof.
 * Jason alone may exempt one loop, with a signed decision_log line that names this SOP and the reason.
 *
 * A measurement-only, no-code loop (30 Dec 2026, Jason on GZ7Y, C0AFEAEHWR2 1798651879.361119) passes without a vFarm
 * row or a pull request when its proof_id is a held, live_natural, non-test EV record and Jason's signed
 * "measurement_only_waiver: <loop id>" line is on it. A row the close does name must still be readable.
 *
 * A refusal sticks (30 Dec 2026, Jason on UFMM, C0BN30RU3UK 1798637267.761279). Once a close of a loop has been
 * refused, every later close of it is judged under this rule however it is worded, so a reworded Close Why (or
 * "doc-only") cannot walk past the refusal. A later pass says it was not a clean first pass, and a close by a person
 * after a refusal is written on the loop as a human override. Refusals are read from the audit (real writes, not dry
 * runs) and from the infra_close_refused event of the other doors.
 *
 * Until 26 Dec 2026 00:00 UTC a gap warns; from then it refuses. INFRA_CLOSE_GUARD=warn or refuse overrides the date
 * (warn is the rollback). One rule for every door: planUpdate (MCP), engineWrite (n8n and decision closes) and
 * store.editLoop (the page).
 */
export const SOP = '56c788ee';
export const REFUSE_FROM = '2026-12-26T00:00:00Z';
export type Mode = 'warn' | 'refuse';
type Obj = Record<string, unknown>;
export interface RowRef { section: string; id: string }
export interface HeldRow extends RowRef { farm_id: string; at: string | null }
export interface Verdict { applies: boolean; ok: boolean; mode: Mode; message: string | null; line: string | null; missing: string[]; refused_at?: string }
export type Refused = (loopId: string) => Promise<string | null>;
export type Lookup = (ref: RowRef) => Promise<HeldRow | null>;

const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v.trim() : JSON.stringify(v));
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : str(v) ? [str(v)] : []);

export function mode(env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): Mode {
  const set = str(env.INFRA_CLOSE_GUARD).toLowerCase();
  if (set === 'warn' || set === 'refuse') return set;
  return now.getTime() >= Date.parse(REFUSE_FROM) ? 'refuse' : 'warn';
}

const TRIGGER = /\b(?:drain(?:s|ed|ing)?|fills?(?!\s+(?:in|out)\b)|hw_events?|sensors?|wet[ _-]?loops?|air[ -]?coolers?|(?:pump|valve)s?\b[^.;]{0,40}\btim(?:e|es|ing)|tim(?:e|es|ing)\b[^.;]{0,40}\b(?:pump|valve)s?|(?:racks?|coolers?)\b[^.;]{0,60}\bproduction|production\b[^.;]{0,60}\b(?:racks?|coolers?))\b/i;
const DOC_ONLY = /\b(?:doc|docs|document|documentation)[- ]only\b/i;

export function inScope(after: Obj): boolean {
  const why = str(after['Close Why']);
  if (DOC_ONLY.test(why)) return false;
  const p1 = after.p1 === true || str(after.p1).toLowerCase() === 'true' || /^P1\b/i.test(str(after.Priority));
  return TRIGGER.test(why) || (str(after.lane_tag).toUpperCase() === 'VFARM_HARDWARE' && p1);
}

/** Jason's one-time exemption: a decision_log line signed by him, naming the SOP, "exempt" and a reason. */
export function exemption(log: unknown): string | null {
  return lines(log).find((l) => /^\s*\d{4}-\d{2}-\d{2}\s*\((?:Genie, per )?Jason\b[^)]*\)/i.test(l)
    && l.includes(SOP) && /\bexempt(?:ed|ion)?\b/i.test(l) && !/\bnot exempt/i.test(l) && l.length >= 60) ?? null;
}

/** Jason's measurement-only waiver: a line signed by him that opens "measurement_only_waiver:" and names this loop. */
export function measurementWaiver(log: unknown, loopId: string): string | null {
  if (!loopId) return null;
  return lines(log).find((l) => /^\s*\d{4}-\d{2}-\d{2}\s*\((?:Genie, per )?Jason\b[^)]*\)\s*:?\s*measurement_only_waiver\s*:/i.test(l)
    && l.includes(loopId) && !/\b(?:withdrawn|revoked|not accepted)\b/i.test(l)) ?? null;
}

/** The waiver lines this write adds to decision_log. Only Jason may write one. */
export function addedWaiver(before: Obj | null, fields: Obj): string | null {
  if (!('decision_log' in fields)) return null;
  const loopId = str(fields.loop_id) || str((before ?? {}).loop_id);
  const old = new Set(lines((before ?? {}).decision_log));
  return measurementWaiver(lines(fields.decision_log).filter((l) => !old.has(l)), loopId);
}

export type EvLookup = (id: string) => Promise<boolean>;

/** True when the id is a held, current, non-test EV record marked live_natural. */
export async function liveEvidence(id: string): Promise<boolean> {
  const { query } = await import('./pg');
  const r = await query(
    `SELECT 1 FROM engine_evidence e WHERE e.evidence_id = $1 AND NOT coalesce(e.test, false) AND e.proof_type = 'live_natural'
       AND NOT EXISTS (SELECT 1 FROM engine_evidence n WHERE n.supersedes = e.evidence_id)`,
    [id],
  );
  return r.rows.length > 0;
}

const SECTIONS = 'hw_events|log_excerpts|automation_events|device_events|device_commands|vision_frames|rover_passes|rover_runs|rover_stops|alert_changes|alert_firings';
const ID = '(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{8}\\b|\\d{1,12}\\b)';
const REF = new RegExp(`\\b(${SECTIONS})\\b[\\s:]*(?:rows?|ids?|request(?:_id)?|event(?:_id)?)?[\\s:#=]*(${ID}(?:\\s*(?:,|and|&)\\s*${ID})*)`, 'gi');

export function rowRefs(text: string): RowRef[] {
  const out = new Map<string, RowRef>();
  for (const m of text.matchAll(REF)) {
    for (const id of m[2].match(new RegExp(ID, 'gi')) ?? []) {
      const ref = { section: m[1].toLowerCase(), id: id.toLowerCase() };
      out.set(`${ref.section} ${ref.id}`, ref);
    }
  }
  return [...out.values()];
}

const STATE_READ = /\bvfarm_(?:device_status|vision_images)\b[^;\n]{0,160}\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/i;

/**
 * Whether the close claims live_natural proof. The Proof Type field decides when it is set; without it, the close's own
 * words must say live_natural and not deny it ("not live_natural") anywhere (26 Dec 2026, seen on P7D4, audit 20351).
 */
const LIVE = /\blive[_ -]natural\b/i;
const DENIED = /\b(?:not|never|no|isn['’]?t|without)\b(?:\s+(?:yet|a|an|been|any|marked|proven|as)){0,3}\s+["'`]?live[_ -]natural\b/i;
export function provenLive(after: Obj, text: string): boolean {
  const field = `${str(after['Proof Type'])} ${str(after.proof_type)}`.trim();
  const say = field || text;
  return LIVE.test(say) && !DENIED.test(say) && !(field && /\btest[_ -]forced\b/i.test(field));
}

/** Judges one loop write. `before` is the stored row (null for a new one). */
export async function judge(before: Obj | null, fields: Obj, lookup: Lookup = heldRow, m: Mode = mode(), now: Date = new Date(), refused: Refused = refusedBefore, evidence: EvLookup = liveEvidence): Promise<Verdict> {
  const none: Verdict = { applies: false, ok: true, mode: m, message: null, line: null, missing: [] };
  const b = before ?? {};
  if (str(fields.Status).toLowerCase() !== 'closed' || str(b.Status).toLowerCase() === 'closed') return none;
  const after: Obj = { ...b, ...fields };
  const loopId = str(after.loop_id);
  const refusedAt = loopId ? await refused(loopId) : null;
  if (!inScope(after) && !refusedAt) return none;
  const since: Partial<Verdict> = refusedAt ? { refused_at: refusedAt } : {};
  const day = now.toISOString().slice(0, 10);
  const exempt = exemption(after.decision_log);
  if (exempt) return { ...none, ...since, applies: true, line: `${day} (engine, SOP ${SOP}): closed on Jason's exemption for this loop.` };

  const old = new Set(lines(b.decision_log));
  const added = 'decision_log' in fields ? lines(fields.decision_log).filter((l) => !old.has(l)) : [];
  const text = [str(fields['Close Why']), str(fields['Close Evidence']), ...added].join('\n');
  const missing: string[] = [];
  const held: HeldRow[] = [];
  const refs = rowRefs(text);
  for (const ref of refs) {
    try {
      const row = await lookup(ref);
      if (row) held.push(row);
      else missing.push(`${ref.section} ${ref.id} not readable`);
    } catch (e) {
      missing.push(`${ref.section} ${ref.id} could not be checked (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  const proofId = str(after.proof_id);
  if (!missing.length && proofId.startsWith('EV-') && str(after.scope).toLowerCase() !== 'software' && measurementWaiver(after.decision_log, loopId)) {
    let live = false;
    try { live = await evidence(proofId); } catch (e) { console.error(`[infraEvidence] ${proofId} could not be read: ${e instanceof Error ? e.message : String(e)}`); }
    if (live) {
      const rows = held.length ? ` Rows read: ${held.map((r) => `${r.section} ${r.id}`).join(', ')}.` : ' No vFarm row is named.';
      const again = refusedAt ? ` Not a clean first pass: a close of this loop was refused under this SOP on ${refusedAt.slice(0, 10)}.` : '';
      return { ...none, ...since, applies: true, line: `${day} (engine, SOP ${SOP}): closed on Jason's measurement-only waiver, proof ${proofId}.${rows}${again}` };
    }
  }
  const state = STATE_READ.test(text);
  if (!refs.length && !state) missing.push('no engine-readable row named (for example "hw_events row 72" or "log_excerpts id 354")');
  if (!provenLive(after, text)) missing.push('the proof type live_natural');

  if (!missing.length) {
    const read = held.map((r) => `${r.section} ${r.id} (farm ${r.farm_id}, at ${r.at ?? 'unknown'})`);
    if (state) read.push('a live vFarm state read named in the close (not re-read by the engine)');
    const again = refusedAt ? ` Not a clean first pass: a close of this loop was refused under this SOP on ${refusedAt.slice(0, 10)}.` : '';
    return { ...none, ...since, applies: true, line: `${day} (engine, SOP ${SOP}): evidence read by id at ${now.toISOString()}: ${read.join('; ')}.${again}` };
  }
  const gap = missing.join('; ');
  const owner = str(after.working_builder) || str(after['Assignee Slack User ID']) || 'no owner on the loop';
  const how = `This guard takes event rows, not sensor readings, so this refusal does not mean vFarm has no readings: read_vfarm_history shows them, and section hw_events shows the rows for the same day. Name the vFarm rows in Close Evidence, or, if there is no telemetry by design, only Jason can exempt this loop with a decision_log line naming SOP ${SOP} and the reason. Owner: ${owner}.`;
  return {
    ...since, applies: true, ok: false, mode: m, missing,
    message: m === 'refuse'
      ? `An infrastructure loop closes only on evidence the engine can read (SOP ${SOP}). Missing: ${gap}. ${how} Nothing was written.`
      : `Warning (SOP ${SOP}): this infrastructure close is missing: ${gap}. It was allowed because the rule only warns until ${REFUSE_FROM.slice(0, 10)}. ${how}`,
    line: m === 'refuse' ? null : `${day} (engine, SOP ${SOP} warning): closed without engine-readable evidence. Missing: ${gap}. Owner: ${owner}.`,
  };
}

/** When a close of this loop was last refused under this rule, at any door. Null when never, or when it cannot be read. */
export async function refusedBefore(loopId: string): Promise<string | null> {
  try {
    const { query } = await import('./pg');
    const r = await query<{ at: string | null }>(
      `SELECT to_char(max(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at FROM (
         SELECT at FROM engine_mcp_writes WHERE natural_id = $1 AND outcome = 'refused' AND NOT dry_run AND detail LIKE 'infra_evidence_missing:%'
         UNION ALL
         SELECT at FROM engine_events WHERE subject_id = $1 AND event_type = 'infra_close_refused'
       ) x`,
      [loopId],
    );
    return r.rows[0]?.at ?? null;
  } catch (e) {
    console.error(`[infraEvidence] earlier refusals of ${loopId} could not be read: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** The label a person's close carries after a refusal: an override, never a clean pass (Jason, 30 Dec 2026). */
export function overrideLine(who: string, door: string, refusedAt: string, now: Date = new Date()): string {
  return `${now.toISOString().slice(0, 10)} (engine, SOP ${SOP}): HUMAN OVERRIDE. Closed by ${who} through ${door} after this rule refused a close on ${refusedAt.slice(0, 10)}. Not a clean SOP pass.`;
}

/** The exemption lines this write adds to decision_log. Only Jason may write one. */
export function addedExemption(before: Obj | null, fields: Obj): string | null {
  if (!('decision_log' in fields)) return null;
  const old = new Set(lines((before ?? {}).decision_log));
  return exemption(lines(fields.decision_log).filter((l) => !old.has(l)));
}

/** The write with the engine's line added to decision_log. */
export function withLine(before: Obj | null, fields: Obj, line: string | null): Obj {
  if (!line) return fields;
  return { ...fields, decision_log: [...lines('decision_log' in fields ? fields.decision_log : before?.decision_log), line] };
}

/** One real (not simulated) row held from vFarm, by its key, its integer row_id, its request id, or the first 8 of either. */
export async function heldRow(ref: RowRef): Promise<HeldRow | null> {
  const { query } = await import('./pg');
  const r = await query<{ source_id: string; farm_id: string; at: string | null }>(
    `SELECT source_id, farm_id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
       FROM engine_vfarm_history
      WHERE section = $1 AND NOT coalesce(synthetic, false)
        AND (lower(source_id) = $2 OR row->>'row_id' = $2 OR lower(row->>'request_id') = $2
             OR ($3 AND (left(lower(source_id), 9) = $2 || '-' OR left(lower(row->>'request_id'), 9) = $2 || '-')))
      ORDER BY at DESC NULLS LAST LIMIT 1`,
    [ref.section, ref.id, /^[0-9a-f]{8}$/.test(ref.id)],
  );
  const x = r.rows[0];
  return x ? { section: ref.section, id: ref.id, farm_id: x.farm_id, at: x.at } : null;
}
