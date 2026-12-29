/**
 * SH-1 (27 Dec 2026, Destiny; Jason on 26 Dec, LOOP-1798309080887-OQEJ): when neither the primary nor the
 * backup model can answer the intent check, the write does not go through. It is held here and replayed.
 *
 * Rules held here:
 *   - Only a call the check could not judge is queued. A guard refusal is never queued and never replayed.
 *   - Every replay runs the intent check again first. A refusal ends the record.
 *   - A replay that would overwrite or close a record changed since it was queued is not run ('stale').
 *   - The same call sent twice is held once; if the agent's resend passes the check, the held copy is dropped.
 *   - A record still unchecked after GIVE_UP_HOURS is 'expired'. A replay cut off mid-run is 'failed', never re-run.
 *   - Each held write opens one incident; a replay that lands closes it, anything else leaves it for a person.
 *
 * INTENT_OUTAGE_PASS=1 is the one rollback switch: it restores the old pass-through. It stays until two clean
 * scheduled days have been seen, then comes out.
 */
import { loopList } from './loopList';
import { createHash, randomUUID } from 'node:crypto';
import { query } from './db';
import * as bharag from './bharag';
import * as mirror from './mirror';
import * as events from './events';
import * as engineEvents from './engineEvents';
import * as slack from './slack';

/** Minutes before replay 1, 2, 3, then every hour. */
export const BACKOFF_MIN: readonly number[] = [2, 10, 30, 60];
export const GIVE_UP_HOURS = 24;
/** The two unchecked writes this was built on (Jason's plan on OQEJ). */
export const REFERENCES = 'IC-1798138062879-674A, IC-1798164490247-0276';
export const UNAVAILABLE = 'intent_check_unavailable';

type Args = Record<string, unknown>;

/** The rollback switch. Anything but an explicit yes means the write is held. */
export function passThrough(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|on|yes)$/i.test((env.INTENT_OUTAGE_PASS ?? '').trim());
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as Args).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Args)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** One call, whatever order its keys came in and whichever message the agent named as the ask. Pure. */
export function digestOf(agent: string, tool: string, args: Args): string {
  const { ask: _ask, ...rest } = args;
  void _ask;
  return createHash('sha256').update(`${agent}\n${tool}\n${stable(rest)}`).digest('hex');
}

/** Pins the ask to the message the first run read, so a later, newer message cannot become the ask. Pure. */
export function pinAsk(args: Args, askKey: string): Args {
  const m = /^slack:([CDG][A-Z0-9]+):(\d+\.\d+)$/.exec(askKey);
  if (!m) return args;
  return { ...args, ask: { channel_id: m[1], message_ts: m[2] } };
}

/** The records a replay could overwrite or close, or none where it only adds. Pure. */
export function targetsAtRisk(tool: string, args: Args): string[] {
  const overwrites = tool === 'archive_record' || tool === 'move_loop' || args.fields !== undefined || args.replace !== undefined;
  if (!overwrites) return [];
  const ids = [args.natural_id, args.loop_id, ...loopList(args.natural_ids)];
  return [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()))];
}

export function dueAt(attempt: number, from: Date): Date {
  return new Date(from.getTime() + BACKOFF_MIN[Math.min(Math.max(attempt, 1), BACKOFF_MIN.length) - 1] * 60_000);
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

async function alert(text: string, dedupe: string): Promise<void> {
  try {
    const claim = await engineEvents.record({ event_type: 'intent_check_alert', subject_id: dedupe, lane: 'BAYS', actor: 'write-replay', detail: { text: clip(text, 1000) }, dedupe_key: dedupe });
    if (!claim.recorded) return;
    const channel = process.env.QUOTA_ALERT_CHANNEL?.trim();
    if (!channel) return void console.error(`[write-replay] no QUOTA_ALERT_CHANNEL, alert not posted: ${text}`);
    const res = await slack.botCall('chat.postMessage', { channel, text, unfurl_links: false });
    if (!res.ok) console.error(`[write-replay] alert refused by Slack (${res.error}): ${text}`);
  } catch (e) {
    console.error(`[write-replay] alert not posted: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function openIncident(id: string, agent: string, tool: string, action: string, error: string): Promise<string | null> {
  const body = {
    type: 'INC' as const,
    subsystem: 'AGENT', source: 'bays', severity: 'warning',
    summary: `SH-1 intent check unavailable: ${agent} ${tool} held as ${id}, not written`,
    payload: {
      lane: 'bays', workflow_or_scenario: 'Bays intent check (dashboard)', failed_node_or_component: tool,
      error_class: 'CHECK_UNAVAILABLE',
      error_message: clip(`Neither model could check this write, so it was not made: ${action} Model errors: ${error}. It is held as ${id} and replayed with the check run again. Same class as ${REFERENCES}.`, 1000),
      error_message_original_bytes: null,
      execution_id: id, impact_tags: ['bays', 'intent_check', 'sh1'],
      retry_policy: { retryable: true, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
      self_healing_strategy: `The dashboard replays ${id} and closes this when it lands. If it stays open, read engine_write_retries for the reason and make the change by hand.`,
      research_needed: false, research_id: null, commercial_hint: null, resolved_at: null, resolved_by: null,
    },
  };
  try {
    const opened = await bharag.openIncident('bays', body);
    try {
      const res = opened.raw && typeof opened.raw === 'object' ? (opened.raw as Record<string, unknown>) : {};
      const inc = (res.incident && typeof res.incident === 'object' ? res.incident : res) as Record<string, unknown>;
      await mirror.upsert('incidents', { fields: { ...body, resolution_status: 'open', created_at: new Date().toISOString(), ...inc, entity_id: opened.id }, lane_id: 'bays' }, 'engine');
      await query(`UPDATE engine_incidents SET open_now = true, last_seen_open = $2 WHERE natural_id = $1`, [opened.id, new Date().toISOString()]);
      events.changed('incidents');
    } catch (e) {
      console.error(`[write-replay] Engine health copy of ${opened.id} was not written: ${e instanceof Error ? e.message : String(e)}`);
    }
    return opened.id;
  } catch (e) {
    console.error(`[write-replay] incident for ${id} not opened: ${e instanceof Error ? e.message : String(e)}`);
    await alert(`${id}: ${agent} ${tool} is held because the intent check could not run, and its incident could not be opened (${e instanceof Error ? e.message : String(e)}).`, `write_replay_incident_failed:${id}`);
    return null;
  }
}

async function closeIncident(incidentId: string, by: string): Promise<void> {
  try {
    const at = new Date().toISOString();
    await bharag.markRetrying('bays', incidentId);
    await bharag.closeIncident('bays', incidentId, by, at, 'self_healed');
    await query(`UPDATE engine_incidents SET fields = fields || $2::jsonb, open_now = false, updated_at = $3, resolved_at = $3, resolved_by = $4 WHERE natural_id = $1`, [incidentId, JSON.stringify({ resolution_status: 'self_healed' }), at, by]);
    events.changed('incidents');
  } catch (e) {
    console.error(`[write-replay] ${incidentId} not closed: ${e instanceof Error ? e.message : String(e)}`);
    await alert(`${incidentId}: its held write landed but the incident could not be closed (${e instanceof Error ? e.message : String(e)}).`, `write_replay_close_failed:${incidentId}`);
  }
}

export interface Held { retry_id: string; incident_id: string | null; again: boolean }

/** Hold one write. Null when it could not be saved; the caller must still refuse the write. */
export async function hold(input: { agent: string; tool: string; args: Args; askKey: string; checkId: string | null; action: string; error: string }): Promise<Held | null> {
  try {
    const id = `WR-${Date.now()}-${randomUUID().slice(0, 4).toUpperCase()}`;
    const digest = digestOf(input.agent, input.tool, input.args);
    const ins = await query<{ retry_id: string }>(
      `INSERT INTO engine_write_retries (retry_id, agent, tool, args, digest, check_id, action, error, status, attempts, next_attempt_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'queued',0,$9)
       ON CONFLICT (digest) WHERE status IN ('queued', 'replaying') DO NOTHING
       RETURNING retry_id`,
      [id, input.agent, input.tool, JSON.stringify(pinAsk(input.args, input.askKey)), digest, input.checkId, clip(input.action, 4000), clip(input.error, 1000), dueAt(1, new Date())],
    );
    if (!ins.rows.length) {
      const have = await query<{ retry_id: string; incident_id: string | null }>(`SELECT retry_id, incident_id FROM engine_write_retries WHERE digest = $1 AND status IN ('queued', 'replaying') LIMIT 1`, [digest]);
      return have.rows[0] ? { ...have.rows[0], again: true } : null;
    }
    await engineEvents.record({ event_type: 'intent_write_held', subject_id: id, lane: 'BAYS', actor: 'intent-check', detail: { agent: input.agent, tool: input.tool, check_id: input.checkId, error: clip(input.error, 500) }, dedupe_key: `intent_write_held:${id}` }).catch(() => undefined);
    const incident = await openIncident(id, input.agent, input.tool, input.action, input.error);
    if (incident) await query(`UPDATE engine_write_retries SET incident_id = $2 WHERE retry_id = $1`, [id, incident]);
    await alert(`The intent check could not reach a model (${clip(input.error, 250)}). ${input.agent}'s ${input.tool} was not written; it is held as ${id} and will be checked and run by itself.`, `intent_write_held:${new Date().toISOString().slice(0, 13)}`);
    return { retry_id: id, incident_id: incident, again: false };
  } catch (e) {
    console.error('[write-replay] could not hold a write', e);
    await alert(`The intent check could not reach a model and ${input.agent}'s ${input.tool} could not be held either (${e instanceof Error ? e.message : String(e)}). Nothing was written.`, `intent_write_hold_failed:${new Date().toISOString().slice(0, 13)}`);
    return null;
  }
}

/** The agent sent the same call again and it passed the check, so the held copy must not run as well. Never throws. */
export async function supersede(agent: string, tool: string, args: Args): Promise<void> {
  try {
    const r = await query<{ retry_id: string; incident_id: string | null }>(
      `UPDATE engine_write_retries SET status = 'superseded', reason = 'the same call passed the check when sent again', closed_at = now(), next_attempt_at = NULL
        WHERE digest = $1 AND status = 'queued' RETURNING retry_id, incident_id`,
      [digestOf(agent, tool, args)],
    );
    for (const row of r.rows) {
      if (row.incident_id) await closeIncident(row.incident_id, `write-replay (${row.retry_id}: the same call passed when sent again)`);
    }
  } catch (e) {
    console.error(`[write-replay] could not drop a held copy of ${tool}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface Replayer {
  /** Run the intent check again. A refusal with reason intent_check_unavailable means try later. */
  gate: (agent: string, tool: string, args: Args) => Promise<{ refusal: Record<string, unknown> | null; args: Args; check_id?: string }>;
  /** Marks the pass when the write was then refused. */
  settle?: (checkId: string | undefined, answer: unknown) => Promise<void>;
  /** Run the tool itself, as the agent that asked. */
  run: (agent: string, tool: string, args: Args) => Promise<Record<string, unknown>>;
}

interface Row { retry_id: string; agent: string; tool: string; args: Args; attempts: number; incident_id: string | null; created_at: Date | string }

export type Outcome = 'replayed' | 'refused' | 'stale' | 'expired' | 'failed' | 'requeued';

/** Why this replay could overwrite a later change, or null. */
async function overtaken(r: Row): Promise<string | null> {
  const ids = targetsAtRisk(r.tool, r.args);
  if (!ids.length) {
    // A replace or close that names its record only by row id cannot be checked, so it is not run.
    const byRow = r.args.id !== undefined && (r.args.fields !== undefined || r.args.replace !== undefined || r.tool === 'archive_record');
    return byRow ? `it names row ${String(r.args.id)} with no natural_id, so whether that record changed cannot be checked.` : null;
  }
  const got = await query<{ natural_id: string }>(`SELECT DISTINCT natural_id FROM engine_record_history WHERE natural_id = ANY($1) AND changed_at > $2`, [ids, r.created_at]);
  return got.rows.length ? `${got.rows.map((x) => x.natural_id).join(', ')} changed after the write was held, so replaying it could overwrite that change.` : null;
}

async function close(r: Row, status: Exclude<Outcome, 'requeued'>, reason: string): Promise<void> {
  await query(`UPDATE engine_write_retries SET status = $2, reason = $3, closed_at = now(), next_attempt_at = NULL WHERE retry_id = $1`, [r.retry_id, status, clip(reason, 1000)]);
  await engineEvents.record({ event_type: `intent_write_${status}`, subject_id: r.retry_id, lane: 'BAYS', actor: 'write-replay', detail: { agent: r.agent, tool: r.tool, reason: clip(reason, 500), attempts: r.attempts }, dedupe_key: `intent_write_${status}:${r.retry_id}` }).catch(() => undefined);
  if (status === 'replayed') {
    if (r.incident_id) await closeIncident(r.incident_id, `write-replay (${r.retry_id} passed the check and was written)`);
  } else {
    await alert(`Held write ${r.retry_id} (${r.agent} ${r.tool}) was NOT made: ${clip(reason, 400)} A person makes the change by hand or asks again.`, `intent_write_not_made:${r.retry_id}`);
  }
}

/** One sweep: every due record once. */
export async function sweep(rep: Replayer, now = new Date()): Promise<Array<{ retry_id: string; outcome: Outcome; reason: string }>> {
  const out: Array<{ retry_id: string; outcome: Outcome; reason: string }> = [];
  // A record left 'replaying' was cut off by a restart: whether its write landed is not known, so it is never run again.
  const cut = await query<Row>(`SELECT retry_id, agent, tool, args, attempts, incident_id, created_at FROM engine_write_retries WHERE status = 'replaying' AND claimed_at < $1`, [new Date(now.getTime() - 10 * 60_000)]);
  for (const r of cut.rows) {
    const reason = 'the replay was cut off, so whether it was written is not known; check the record';
    await close(r, 'failed', reason);
    out.push({ retry_id: r.retry_id, outcome: 'failed', reason });
  }
  const claimed = await query<Row>(
    `UPDATE engine_write_retries SET status = 'replaying', attempts = attempts + 1, claimed_at = $1
      WHERE retry_id IN (SELECT retry_id FROM engine_write_retries WHERE status = 'queued' AND next_attempt_at <= $1 ORDER BY created_at LIMIT 5 FOR UPDATE SKIP LOCKED)
      RETURNING retry_id, agent, tool, args, attempts, incident_id, created_at`,
    [now],
  );
  claimed.rows.sort((a, b) => String(a.retry_id).localeCompare(String(b.retry_id)));
  for (const r of claimed.rows) {
    const done = async (outcome: Exclude<Outcome, 'requeued'>, reason: string) => {
      await close(r, outcome, reason);
      out.push({ retry_id: r.retry_id, outcome, reason });
    };
    try {
      const late = await overtaken(r);
      if (late) { await done('stale', late); continue; }
      const g = await rep.gate(r.agent, r.tool, r.args);
      if (g.refusal) {
        if (g.refusal.reason !== UNAVAILABLE) { await done('refused', `the check refused it on replay: ${String(g.refusal.reason)}. ${String(g.refusal.message ?? '')}`); continue; }
        if (now.getTime() - new Date(r.created_at).getTime() >= GIVE_UP_HOURS * 3_600_000) { await done('expired', `no model could check it for ${GIVE_UP_HOURS} hours.`); continue; }
        await query(`UPDATE engine_write_retries SET status = 'queued', next_attempt_at = $2 WHERE retry_id = $1`, [r.retry_id, dueAt(r.attempts + 1, now)]);
        out.push({ retry_id: r.retry_id, outcome: 'requeued', reason: 'the check is still unavailable' });
        continue;
      }
      const answer = await rep.run(r.agent, r.tool, g.args);
      await rep.settle?.(g.check_id, answer);
      if (answer.ok === false && answer.reason === 'awaiting_approval') { await done('replayed', 'the check passed; the tool posted its approval card and waits on it'); continue; }
      if (answer.ok === false) { await done('refused', `the tool refused it: ${String(answer.reason ?? '')}. ${String(answer.message ?? '')}`); continue; }
      await done('replayed', 'the check passed and it was written');
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      await done('failed', `the replay broke: ${m}`).catch(() => undefined);
    }
  }
  return out;
}

/** Held writes, newest first. */
export async function read(limit = 50): Promise<Record<string, unknown>> {
  const rows = await query(
    `SELECT retry_id, agent, tool, status, attempts, action, error, reason, check_id, incident_id, created_at, closed_at, next_attempt_at
       FROM engine_write_retries ORDER BY created_at DESC LIMIT $1`, [Math.min(Math.max(limit, 1), 200)]);
  return { waiting: rows.rows.filter((r) => ['queued', 'replaying'].includes(String((r as Args).status))).length, rows: rows.rows };
}
