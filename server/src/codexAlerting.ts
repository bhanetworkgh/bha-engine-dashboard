/**
 * Stranded-log and Codex-save alerting (16 Dec 2026, Destiny, LOOP-1797432590288-AOGZ; SOP d4db78f8 "Self-Heal
 * Pattern: Codex Save Failed After AI Review", accepted by Jason 16 Dec).
 *
 *   A1  a "Bays — Submit Actions" run still not finished `RULE.stuck_min` (30) minutes after it started: a log stuck
 *       at "waiting for AI review" or stranded after it. One Bays-lane incident, and Destiny plus the builder told.
 *   A2  an incident on Submit Actions whose error is K1 (HTTP 401/403, dashboard key missing or wrong) or K2
 *       (transient 5xx or timeout) raises an alert at once to Destiny and the builder whose run failed.
 * Any other error code is not matched here: it stays with the normal error handler. The builder is read from the
 * run or incident itself (a Builder User ID, else a Slack id that has a Builder Profile) and never guessed; when it
 * cannot be read the alert says so and goes to Destiny alone. Each alert is claimed once on engine_events before
 * anything is sent (dedupe_key), so a repeat pass sends nothing, and the claim is given back if no DM landed.
 * It retries, closes and changes nothing; the existing healer owns the replay.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import * as bharag from './bharag';
import * as mirror from './mirror';
import * as n8n from './n8n';
import { postAsGenie } from './genieSlack';
import * as slack from './slack';
import { appendTo } from './mcp/writeTools';
import * as timers from './timers';

type Row = Record<string, unknown>;

export const SOP = 'd4db78f8-5f06-41fe-907d-f96aeb455793';
export const LOOP = 'LOOP-1797432590288-AOGZ';
export const WORKFLOW = 'Bays — Submit Actions';
export const DESTINY = 'U0AEW3TBYH1';
export const RULE = { stuck_min: 30, lookback_h: 24, sweep_min: 5, max_alerts_per_pass: 10 } as const;
const TERMINAL = ['success', 'error', 'crashed', 'canceled', 'cancelled', 'failed'];

export type ErrorKind = 'K1' | 'K2';

/** K1 auth, K2 transient. Anything else is null: not matched, left to the normal handler. Pure. */
export function classifyError(text: string): ErrorKind | null {
  const t = text ?? '';
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|dashboard key (is )?(missing|wrong)|x-dashboard-key/i.test(t)) return 'K1';
  if (/\b(500|502|503|504)\b|timed? ?out|ETIMEDOUT|ECONNRESET|ESOCKETTIMEDOUT|bad gateway|service unavailable|gateway time-?out/i.test(t)) return 'K2';
  return null;
}

export interface Run { execution_id: string; status: string; started_at: string; builder?: string | null }
export interface Inc { id: string; summary: string; error: string; node: string; at: string | null; builder?: string | null }
export interface Alert { key: string; rule: 'A1' | 'A2'; kind: ErrorKind | 'STUCK'; ref: string; what: string; builder: string | null; at: string | null }

/** What is wrong, from records only. Pure. */
export function detect(s: { runs: Run[]; incidents: Inc[]; now: Date }): Alert[] {
  const out: Alert[] = [];
  for (const r of s.runs) {
    if (TERMINAL.includes(r.status.toLowerCase())) continue;
    const ageMin = Math.floor((s.now.getTime() - new Date(r.started_at).getTime()) / 60_000);
    if (!(ageMin >= RULE.stuck_min)) continue;
    out.push({ key: `a1:${r.execution_id}`, rule: 'A1', kind: 'STUCK', ref: r.execution_id, builder: r.builder ?? null, at: r.started_at,
      what: `${WORKFLOW} run ${r.execution_id} has been ${r.status} for ${ageMin} minutes (limit ${RULE.stuck_min}); the log is stuck waiting for its AI review or stranded after it and has not reached the Codex.` });
  }
  for (const i of s.incidents) {
    const kind = classifyError(`${i.error} ${i.summary}`);
    if (!kind) continue;
    out.push({ key: `a2:${i.id}`, rule: 'A2', kind, ref: i.id, builder: i.builder ?? null, at: i.at,
      what: `${i.summary || WORKFLOW} failed${i.node ? ` at ${i.node}` : ''} with a ${kind === 'K1' ? 'K1 (auth: HTTP 401/403 or dashboard key missing or wrong)' : 'K2 (transient 5xx or timeout)'} error: ${i.error.slice(0, 300)}` });
  }
  return out;
}

/** The DM text. Pure. */
export function dmText(a: Alert, builderName: string | null, forBuilder: boolean): string {
  const head = a.rule === 'A1' ? `*Stuck log: ${a.ref}*` : `*Codex save failed (${a.kind}): ${a.ref}*`;
  const who = a.builder ? `Builder: ${builderName ?? `<@${a.builder}>`}.` : 'The builder could not be read from the run, so this went to Destiny alone.';
  const next = a.rule === 'A1'
    ? 'The healer replays a run from its failed step; if it is still stuck after that, a person resumes it from n8n.'
    : a.kind === 'K1'
      ? 'Check the dashboard key on the Submit Actions workflow (it must match DASHBOARD_INBOUND_KEY), then replay the run from the failed step.'
      : 'This kind is usually transient: the healer retries it; if it does not recover, replay the run from the failed step.';
  const ask = forBuilder ? 'Your log is not lost: nothing needs resubmitting unless Destiny says so.' : '';
  return [head, a.what, who, next, ask, `SOP ${SOP.slice(0, 8)}, loop ${LOOP}.`].filter(Boolean).join('\n');
}

async function dm(user: string, text: string): Promise<{ ok: boolean; detail: string }> {
  const g = await postAsGenie(user, text, [], undefined, { guarded: true });
  if (g.ok) return { ok: true, detail: `genie ${g.ts}` };
  const b = await slack.dm(user, text);
  return { ok: b.ok, detail: b.ok ? 'bays' : `genie: ${g.error}; bays: ${b.detail}` };
}

async function profiles(): Promise<Map<string, string>> {
  const r = await query<{ id: string; name: string | null }>(`SELECT fields->>'user_id' AS id, fields->>'name' AS name FROM engine_builder_profiles WHERE coalesce(fields->>'user_id','') <> ''`);
  return new Map(r.rows.map((x) => [x.id, x.name ?? x.id]));
}

/** The builder a block of text names: a Builder User ID field, else the first Slack id that has a profile. Pure. */
export function builderIn(text: string, known: Map<string, string>): string | null {
  const m = /Builder User ID"?\s*[:=]\s*"?(U[A-Z0-9]{6,})/.exec(text);
  if (m && known.has(m[1])) return m[1];
  for (const id of text.match(/\bU[A-Z0-9]{8,12}\b/g) ?? []) if (known.has(id) && id !== DESTINY) return id;
  return null;
}

async function builderOfRun(id: string, known: Map<string, string>): Promise<string | null> {
  try {
    const d = await n8n.executionDetailBounded(id, 4_000_000);
    return d.status === 'ok' ? builderIn(JSON.stringify(d.execution), known) : null;
  } catch { return null; }
}

export async function readState(now: Date): Promise<{ runs: Run[]; incidents: Inc[]; known: Map<string, string> }> {
  const known = await profiles();
  const since = new Date(now.getTime() - RULE.lookback_h * 3_600_000).toISOString();
  const rr = await query<Row>(
    `SELECT execution_id::text AS execution_id, status, started_at::text AS started_at FROM engine_execution_runs
      WHERE workflow_name = $1 AND started_at > $2 AND lower(status) <> ALL($3::text[]) ORDER BY started_at DESC LIMIT 50`,
    [WORKFLOW, since, TERMINAL],
  );
  const runs: Run[] = [];
  for (const r of rr.rows) {
    const run: Run = { execution_id: String(r.execution_id), status: String(r.status), started_at: new Date(String(r.started_at)).toISOString() };
    if (now.getTime() - new Date(run.started_at).getTime() >= RULE.stuck_min * 60_000) run.builder = await builderOfRun(run.execution_id, known);
    runs.push(run);
  }
  const ir = await query<Row>(
    `SELECT natural_id AS id, fields->>'summary' AS summary, fields->'payload'->>'error_message' AS error,
            fields->'payload'->>'failed_node_or_component' AS node, fields::text AS raw, updated_at::text AS at
       FROM engine_incidents
      WHERE coalesce(fields->>'resolution_status','open') IN ('open','retrying') AND updated_at > $1
        AND (fields->>'summary' ILIKE $2 OR fields->'payload'->>'workflow_or_scenario' ILIKE $2) ORDER BY updated_at DESC LIMIT 50`,
    [since, `%Submit Actions%`],
  );
  const incidents: Inc[] = ir.rows.map((r) => ({
    id: String(r.id), summary: String(r.summary ?? ''), error: String(r.error ?? ''), node: String(r.node ?? ''),
    at: r.at ? new Date(String(r.at)).toISOString() : null, builder: builderIn(String(r.raw ?? ''), known),
  }));
  return { runs, incidents, known };
}

async function logOnLoop(line: string): Promise<string | null> {
  try {
    const r = await query<{ id: string; fields: Row }>(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [LOOP]);
    if (!r.rows[0]) return `${LOOP} is not held`;
    const next = appendTo(r.rows[0].fields.decision_log, [line]);
    if (!next.ok) return next.message;
    await engineWrite.patchRecord('loops', r.rows[0].id, { decision_log: next.value }, { endpoint: 'timer:codex_alerting', method: 'TIMER', key_label: 'in-process', t0: Date.now() }, LOOP);
    return null;
  } catch (e) { return e instanceof Error ? e.message : String(e); }
}

/** A1 opens one Bays-lane incident for the stuck run (A2's incident already exists). Never throws. */
async function openStuckIncident(a: Alert): Promise<string | null> {
  const body = {
    type: 'INC' as const, subsystem: 'CODEX', source: 'bays', severity: 'warning',
    summary: `${WORKFLOW} log stuck: run ${a.ref}`,
    payload: {
      lane: 'bays', workflow_or_scenario: WORKFLOW, failed_node_or_component: 'waiting for AI review', error_class: 'STUCK_LOG',
      error_message: a.what.slice(0, 1000), error_message_original_bytes: null, execution_id: a.ref, impact_tags: ['bays', 'codex_alerting'],
      retry_policy: { retryable: true, max_retries: 3, retry_interval: '5m', retries_attempted: 0 },
      self_healing_strategy: `SOP ${SOP}: the healer replays a run from its failed step; if it stays stuck a person resumes it in n8n.`,
      research_needed: false, research_id: null, commercial_hint: null, resolved_at: null, resolved_by: null,
    },
  };
  try {
    const opened = await bharag.openIncident('bays', body);
    const res = opened.raw && typeof opened.raw === 'object' ? (opened.raw as Row) : {};
    const inc = (res.incident && typeof res.incident === 'object' ? res.incident : res) as Row;
    await mirror.upsert('incidents', { fields: { ...body, resolution_status: 'open', created_at: new Date().toISOString(), ...inc, entity_id: opened.id }, lane_id: 'bays' }, 'engine');
    return opened.id;
  } catch (e) { console.error(`[codex-alerting] incident for ${a.ref} not opened: ${(e as Error).message}`); return null; }
}

export async function sweep(opts: { dry_run?: boolean; now?: Date } = {}): Promise<Row> {
  const now = opts.now ?? new Date();
  const st = await readState(now);
  const found = detect({ runs: st.runs, incidents: st.incidents, now }).slice(0, RULE.max_alerts_per_pass);
  if (opts.dry_run) return { ok: true, dry_run: true, would_alert: found.map((a) => ({ key: a.key, rule: a.rule, kind: a.kind, builder: a.builder })) };
  const sent: Row[] = [];
  for (const a of found) {
    const claim = await engineEvents.record({ event_type: 'codex_alert_raised', subject_id: a.ref, lane: 'BAYS', actor: 'codex-alerting', source_ref: a.ref, detail: { rule: a.rule, kind: a.kind, builder: a.builder, what: a.what }, dedupe_key: `codex_alert:${a.key}` });
    if (!claim.recorded) continue;
    const incident = a.rule === 'A1' ? await openStuckIncident(a) : a.ref;
    const name = a.builder ? st.known.get(a.builder) ?? null : null;
    const targets = [DESTINY, ...(a.builder && a.builder !== DESTINY ? [a.builder] : [])];
    const results: Row[] = [];
    for (const u of targets) {
      const r = await dm(u, dmText(a, name, u !== DESTINY));
      results.push({ to: u, ok: r.ok, detail: r.detail });
    }
    if (!results.some((r) => r.ok)) {
      await query(`DELETE FROM engine_events WHERE dedupe_key = $1`, [`codex_alert:${a.key}`]).catch(() => undefined);
      await engineEvents.record({ event_type: 'codex_alert_dm_failed', subject_id: a.ref, lane: 'BAYS', actor: 'codex-alerting', detail: { results } }).catch(() => undefined);
      continue;
    }
    await logOnLoop(`${now.toISOString().slice(0, 10)} (engine, codex alerting ${a.rule}): ${a.what.slice(0, 300)} Told: ${results.filter((r) => r.ok).map((r) => r.to).join(', ')}${incident ? `; incident ${incident}` : ''}.`);
    sent.push({ key: a.key, incident, results });
  }
  return { ok: true, detected: found.length, sent };
}

let timer: NodeJS.Timeout | null = null;
let running = false;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    sweep().then((r) => { if ((r.sent as unknown[])?.length) console.log(`[codex-alerting] ${JSON.stringify(r.sent)}`); })
      .catch((e) => console.error(`[codex-alerting] sweep failed: ${(e as Error).message}`))
      .finally(() => { running = false; });
  };
  timer = timers.every(() => (timers.beat('codex alerting sweep'), tick()), RULE.sweep_min * 60_000);
  timer.unref();
  setTimeout(tick, 150_000).unref();
}
