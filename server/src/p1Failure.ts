/**
 * P1_FAILURE: a Pilot 1 gate that fails is never silent (8 Dec 2026, Destiny; Jason in C0ASMPYQLG3
 * 1796585151.549819, after Shibu's Form 2 card said "has been emailed" while nothing reached him; SOP 10bf879b).
 *
 * A sweep every five minutes reads the Pilot 1 gates from their own records and opens one failure per thing that
 * is wrong, never two for the same thing:
 *   send_failed        the newest Form 2 send to a Pilot 1 buyer failed, with no later send that went
 *   no_current_send    a Pilot 1 buyer in Stage 2 has no Form 2 send that went to the address the lead holds today
 *   payment_failed     a Pilot 1 buyer's newest live payment failed or expired
 *   missed_sla         a gate loop past its Due Date and not Closed, or a gate watch escalated
 *   state_disagrees    a gate loop Closed while its watch is still open
 *   alert_not_sent     a real-farm monitoring incident still open that the engine could not tell a person about
 * Escalation is Jason's fixed order: Tier 1 Destiny at once, Tier 2 Jason if Tier 1 has not acknowledged in
 * RULE.window_min (60, Destiny's choice), Tier 3 Jegan after another window. Each DM goes as Genie, Bays if Genie
 * cannot post. A failure is acknowledged with ack_p1_failure by the person it reached, with the action taken, which
 * is written on the gate's loop; it is resolved by the sweep once its condition no longer holds. The detection
 * reads only records; it never guesses, and it changes nothing but its own table, one line on the gate's loop and
 * the DMs. Adding a Pilot 1 client or gate is an edit to P1_LEADS or GATES and a BUILD_LOG line.
 */
import { query, type Queryable } from './pg';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import { postAsGenie } from './genieSlack';
import * as slack from './slack';
import { appendTo } from './mcp/writeTools';
import * as timers from './timers';

type Row = Record<string, unknown>;

export const SOP_DELIVERY = '10bf879b-112a-47b8-963c-9ff6834213e5';
export const RULE = { window_min: 60, sweep_min: 5 } as const;
export const TIERS = [
  { tier: 1, user: 'U0AEW3TBYH1', name: 'Destiny' },
  { tier: 2, user: 'U0A9V97949F', name: 'Jason' },
  { tier: 3, user: 'U0AF011R821', name: 'Jegan' },
] as const;

/** The Pilot 1 buyers: buyer_intake_id, who, and the loop their failures are written on. */
export const P1_LEADS = [{ buyer: 'VFBUYER-FORMA-19RS5Q3', client: 'Shibu (Pilot 1)', loop: 'LOOP-1791897276067-U902' }] as const;

/** The Pilot 1 gates: a loop, the watch that tracks it (if any), and what the gate is. */
export const GATES = [
  { gate: 'intake_2', loop: 'LOOP-1791897276067-U902', watch: 'DW-1796484734085-2JA5', client: 'Shibu (Pilot 1)', label: 'Intake 2 / Form 2' },
  { gate: 'mains', loop: 'LOOP-1795457002058-DGQ6', watch: 'DW-1795747060206-X4UM', client: 'Shibu (Pilot 1)', label: 'Mains safety (P1.0 US rack BOM)' },
  { gate: 'monitoring', loop: 'LOOP-1796244662836-V9JB', watch: null, client: 'Shibu (Pilot 1)', label: 'P1 monitoring: notification to a human' },
] as const;

export interface Failure {
  key: string;
  kind: 'send_failed' | 'no_current_send' | 'payment_failed' | 'missed_sla' | 'state_disagrees' | 'alert_not_sent';
  client: string;
  gate: string;
  record_id: string;
  loop_id: string;
  what: string;
  at: string | null;
  action: string;
  target: string;
}

export interface State {
  leads: Array<{ buyer: string; email: string | null; stage: number | null; closed: boolean; sends: Array<{ send_id?: string; at?: string; to?: string; outcome?: string; error?: string | null }>; payment: { status?: string; mode?: string; updated_at?: string; at?: string } | null }>;
  loops: Array<{ id: string; status: string | null; due: string | null }>;
  watches: Array<{ id: string; status: string }>;
  alerts: Array<{ incident_id: string; farm_id: string; device_id: string | null; opened_at: string; notify_attempts: number; notify_error: string | null }>;
}

const lower = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

/** Every P1_FAILURE the records show now. Pure. */
export function detect(s: State, now = new Date()): Failure[] {
  const out: Failure[] = [];
  for (const p of P1_LEADS) {
    const lead = s.leads.find((l) => l.buyer === p.buyer);
    if (!lead || lead.closed) continue;
    const sends = [...lead.sends].sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
    const last = sends[sends.length - 1];
    if (lead.stage === 2) {
      if (last && last.outcome === 'failed') {
        out.push({ key: `send_failed:${p.buyer}:${last.send_id ?? last.at}`, kind: 'send_failed', client: p.client, gate: 'intake_2', record_id: p.buyer, loop_id: p.loop, what: `The newest Form 2 send (${last.send_id ?? 'no send id'}) to ${last.to ?? 'an unrecorded address'} failed: ${String(last.error ?? 'no reason recorded').slice(0, 200)}.`, at: last.at ?? null, action: 'Resend Form 2 to the address the lead holds today and confirm with the buyer that it arrived.', target: 'within the window' });
      } else if (!sends.some((x) => x.outcome === 'sent' && lower(x.to) === lower(lead.email))) {
        out.push({ key: `no_current_send:${p.buyer}:${lower(lead.email)}`, kind: 'no_current_send', client: p.client, gate: 'intake_2', record_id: p.buyer, loop_id: p.loop, what: `The buyer is in Stage 2 and no Form 2 send has gone to the address the lead holds today (${lead.email ?? 'none'}).`, at: null, action: 'Send Form 2 to that address and log the send on the loop.', target: 'within the window' });
      }
    }
    const pay = lead.payment;
    if (pay && pay.mode === 'live' && (pay.status === 'failed' || pay.status === 'expired')) {
      out.push({ key: `payment_failed:${p.buyer}:${pay.updated_at ?? pay.at ?? ''}`, kind: 'payment_failed', client: p.client, gate: 'payment', record_id: p.buyer, loop_id: p.loop, what: `The buyer's live payment is ${pay.status}.`, at: pay.updated_at ?? pay.at ?? null, action: 'Contact the buyer, find out what happened, and send a new payment link if they want one.', target: 'within the window' });
    }
  }
  const today = now.toISOString().slice(0, 10);
  for (const g of GATES) {
    const loop = s.loops.find((l) => l.id === g.loop);
    const watch = g.watch ? s.watches.find((w) => w.id === g.watch) : undefined;
    if (loop && loop.status !== 'Closed' && loop.due && loop.due < today) {
      out.push({ key: `missed_sla:${g.loop}:${loop.due}`, kind: 'missed_sla', client: g.client, gate: g.gate, record_id: g.loop, loop_id: g.loop, what: `${g.label}: ${g.loop} was due ${loop.due} and is still ${loop.status ?? 'open'}.`, at: `${loop.due}T23:59:59Z`, action: 'Close it with proof, or set a new due date with the reason.', target: 'within the window' });
    }
    if (watch && watch.status === 'escalated') {
      out.push({ key: `missed_sla:${g.watch}`, kind: 'missed_sla', client: g.client, gate: g.gate, record_id: String(g.watch), loop_id: g.loop, what: `${g.label}: ${g.watch} ran out of reminders and escalated with nothing answered.`, at: null, action: 'Answer what the watch is waiting on, or close it with proof.', target: 'within the window' });
    }
    if (loop && watch && loop.status === 'Closed' && watch.status === 'watching') {
      out.push({ key: `state_disagrees:${g.loop}:${g.watch}`, kind: 'state_disagrees', client: g.client, gate: g.gate, record_id: g.loop, loop_id: g.loop, what: `${g.label}: ${g.loop} is Closed but its watch ${g.watch} is still open.`, at: null, action: 'Bring the two into line: close the watch with the loop\'s proof, or reopen the loop.', target: 'within the window' });
    }
  }
  const mon = GATES.find((g) => g.gate === 'monitoring')!;
  for (const a of s.alerts) {
    if (a.notify_attempts >= 5) {
      out.push({ key: `alert_not_sent:${a.incident_id}`, kind: 'alert_not_sent', client: mon.client, gate: 'monitoring', record_id: a.incident_id, loop_id: mon.loop, what: `Monitoring incident ${a.incident_id} (${a.farm_id}${a.device_id ? ` / ${a.device_id}` : ''}) has been open since ${a.opened_at} and nobody was told: ${String(a.notify_error ?? 'no reason recorded').slice(0, 200)}.`, at: a.opened_at, action: 'Look at the farm now and tell the lane owner; then fix why the alert could not post.', target: 'within the window' });
    }
  }
  return out;
}

/** Which tier is owed a DM now, if any. Pure. */
export function tierDue(f: { status: string; tier: number; tier1_at?: string | null; tier2_at?: string | null }, now = new Date()): 1 | 2 | 3 | null {
  if (f.status !== 'open') return null;
  const past = (at: string | null | undefined) => !!at && Date.parse(at) + RULE.window_min * 60_000 <= now.getTime();
  if (f.tier === 0) return 1;
  if (f.tier === 1 && past(f.tier1_at)) return 2;
  if (f.tier === 2 && past(f.tier2_at)) return 3;
  return null;
}

/** The DM a tier gets. Pure. */
export function dmText(f: Row, tier: 1 | 2 | 3): string {
  const head = `P1_FAILURE ${String(f.failure_id)} for ${String(f.client)} on ${String(f.record_id)} (loop ${String(f.loop_id)}).`;
  const body = `Failed: ${String(f.what)}${f.failed_at ? ` (at ${String(f.failed_at).slice(0, 16).replace('T', ' ')} UTC)` : ''}\nNext human action: ${String(f.required_action)}\nTarget: acknowledge and log an action within ${RULE.window_min} minutes.`;
  const ack = `To acknowledge, tell Genie: "ack ${String(f.failure_id)}: <what you are doing>". That writes your action on the loop and stops the escalation.`;
  if (tier === 1) return `${head}\n${body}\n${ack}\nUnder SOP ${SOP_DELIVERY}: do not tell the buyer anything is sent or done until a record shows it.`;
  if (tier === 2) return `${head}\nTier 1 (Destiny) did not acknowledge within ${RULE.window_min} minutes of ${String(f.tier1_at ?? '').slice(0, 16).replace('T', ' ')} UTC.\n${body}\n${ack}`;
  return `${head}\nP1_FAILURE unresolved after Tier 1/2: Destiny was told at ${String(f.tier1_at ?? '').slice(0, 16).replace('T', ' ')} UTC and Jason at ${String(f.tier2_at ?? '').slice(0, 16).replace('T', ' ')} UTC, with no acknowledgement.\n${body}\n${ack}`;
}

function newId(): string {
  const tail = Array.from({ length: 4 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 36)]).join('');
  return `P1F-${Date.now()}-${tail}`;
}

const CTX = { endpoint: 'timer:p1_failure', method: 'TIMER', key_label: 'in-process' };

/** One dated line added to a loop's decision_log. Never fails the caller. */
async function logOnLoop(loopId: string, line: string): Promise<string | null> {
  try {
    const r = await query<{ id: string; fields: Row }>(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [loopId]);
    const row = r.rows[0];
    if (!row) return `${loopId} is not held`;
    const next = appendTo(row.fields.decision_log, [line]);
    if (!next.ok) return next.message;
    await engineWrite.patchRecord('loops', row.id, { decision_log: next.value }, { ...CTX, t0: Date.now() }, loopId);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

async function send(user: string, text: string): Promise<{ ok: boolean; as: string; detail: string }> {
  const g = await postAsGenie(user, text, [], undefined, { guarded: true });
  if (g.ok) return { ok: true, as: 'genie', detail: g.ts };
  const b = await slack.dm(user, text);
  return { ok: b.ok, as: 'bays', detail: b.ok ? (b.ts ?? 'sent') : `genie: ${g.error}; bays: ${b.detail}` };
}

export async function readState(db: Queryable = { query } as Queryable): Promise<State> {
  const buyers = P1_LEADS.map((p) => p.buyer);
  const leads = await db.query<Row>(
    `SELECT form_a->>'buyer_intake_id' AS buyer, email, stage, closed_at, coalesce(intake_2_invite->'sends', '[]'::jsonb) AS sends, stripe_payment AS payment
       FROM engine_vfarm_leads WHERE form_a->>'buyer_intake_id' = ANY($1::text[])`,
    [buyers],
  );
  const loopIds = GATES.map((g) => g.loop);
  const loops = await db.query<Row>(
    `SELECT DISTINCT ON (natural_id) natural_id AS id, fields->>'Status' AS status, nullif(fields->>'Due Date', '') AS due FROM engine_loops WHERE natural_id = ANY($1::text[]) ORDER BY natural_id, updated_at DESC`,
    [loopIds],
  );
  const watchIds = GATES.map((g) => g.watch).filter((x): x is NonNullable<typeof x> => !!x);
  const watches = await db.query<Row>(`SELECT watch_id AS id, status FROM engine_decision_watches WHERE watch_id = ANY($1::text[])`, [watchIds]);
  const alerts = await db.query<Row>(
    `SELECT incident_id, farm_id, device_id, opened_at::text AS opened_at, notify_attempts, notify_error FROM engine_monitoring_incidents
      WHERE closed_at IS NULL AND notified_at IS NULL AND coalesce(synthetic, false) = false AND planned_window_id IS NULL AND notify_attempts > 0`,
  );
  return {
    leads: leads.rows.map((l) => ({ buyer: String(l.buyer), email: (l.email as string) ?? null, stage: l.stage === null ? null : Number(l.stage), closed: !!l.closed_at, sends: Array.isArray(l.sends) ? (l.sends as State['leads'][number]['sends']) : [], payment: (l.payment as State['leads'][number]['payment']) ?? null })),
    loops: loops.rows.map((l) => ({ id: String(l.id), status: (l.status as string) ?? null, due: (l.due as string) ?? null })),
    watches: watches.rows.map((w) => ({ id: String(w.id), status: String(w.status) })),
    alerts: alerts.rows.map((a) => ({ incident_id: String(a.incident_id), farm_id: String(a.farm_id), device_id: (a.device_id as string) ?? null, opened_at: String(a.opened_at), notify_attempts: Number(a.notify_attempts), notify_error: (a.notify_error as string) ?? null })),
  };
}

/** One pass: open what is newly wrong, resolve what is no longer wrong, DM the tier that is owed one. */
export async function sweep(opts: { dry_run?: boolean; now?: Date } = {}): Promise<Row> {
  const now = opts.now ?? new Date();
  const found = detect(await readState(), now);
  const keys = new Set(found.map((f) => f.key));
  const open = (await query<Row>(`SELECT * FROM engine_p1_failures WHERE status IN ('open', 'acknowledged')`)).rows;
  const heldKeys = new Set(open.map((f) => String(f.failure_key)));
  const fresh = found.filter((f) => !heldKeys.has(f.key));
  const clearing = open.filter((f) => !keys.has(String(f.failure_key)));
  if (opts.dry_run) return { ok: true, dry_run: true, detected: found, would_open: fresh.map((f) => f.key), would_resolve: clearing.map((f) => f.failure_id), would_dm: open.filter((f) => keys.has(String(f.failure_key)) && tierDue(f as never, now)).map((f) => ({ failure_id: f.failure_id, tier: tierDue(f as never, now) })) };
  const opened: string[] = [];
  for (const f of fresh) {
    const id = newId();
    const ins = await query<Row>(
      `INSERT INTO engine_p1_failures (failure_id, failure_key, kind, client, gate, record_id, loop_id, what, failed_at, required_action, target)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING *`,
      [id, f.key, f.kind, f.client, f.gate, f.record_id, f.loop_id, f.what, f.at, f.action, f.target],
    );
    if (!ins.rows[0]) continue;
    opened.push(id);
    const err = await logOnLoop(f.loop_id, `${now.toISOString().slice(0, 10)} (engine, P1_FAILURE ${id}, SOP ${SOP_DELIVERY}): ${f.what} Next human action: ${f.action} Escalation: Destiny, then Jason after ${RULE.window_min} min, then Jegan.`);
    if (err) await query(`UPDATE engine_p1_failures SET history = history || $2::jsonb WHERE failure_id = $1`, [id, JSON.stringify([{ at: now.toISOString(), what: `not written on ${f.loop_id}: ${err}` }])]);
    await engineEvents.record({ event_type: 'p1_failure_opened', subject_id: id, lane: 'VFARM_HARDWARE', actor: 'p1-failure', source_ref: f.record_id, detail: { ...f, logged_on_loop: !err } }).catch(() => undefined);
    open.push(ins.rows[0]);
  }
  const resolved: string[] = [];
  for (const f of clearing) {
    await query(`UPDATE engine_p1_failures SET status = 'resolved', resolved_at = now(), resolve_reason = $2, history = history || $3::jsonb WHERE failure_id = $1 AND status <> 'resolved'`, [f.failure_id, 'the records no longer show it', JSON.stringify([{ at: now.toISOString(), what: 'resolved: the records no longer show it' }])]);
    resolved.push(String(f.failure_id));
    await engineEvents.record({ event_type: 'p1_failure_resolved', subject_id: String(f.failure_id), lane: 'VFARM_HARDWARE', actor: 'p1-failure', source_ref: String(f.record_id), detail: { kind: f.kind, tier: f.tier, acked: !!f.acked_at } }).catch(() => undefined);
  }
  const sent: Row[] = [];
  for (const f of open.filter((x) => keys.has(String(x.failure_key)))) {
    const t = tierDue({ status: String(f.status), tier: Number(f.tier ?? 0), tier1_at: f.tier1_at ? new Date(String(f.tier1_at)).toISOString() : null, tier2_at: f.tier2_at ? new Date(String(f.tier2_at)).toISOString() : null }, now);
    if (!t) continue;
    // Claimed before the DM so two instances never send the same tier twice; given back if the DM fails.
    const claim = await query<Row>(`UPDATE engine_p1_failures SET tier = $2, tier${t}_at = now() WHERE failure_id = $1 AND tier = $3 AND status = 'open' RETURNING *`, [f.failure_id, t, t - 1]);
    if (!claim.rows[0]) continue;
    const who = TIERS[t - 1];
    const res = await send(who.user, dmText(claim.rows[0], t));
    if (!res.ok) {
      await query(`UPDATE engine_p1_failures SET tier = $2, tier${t}_at = NULL, history = history || $3::jsonb WHERE failure_id = $1`, [f.failure_id, t - 1, JSON.stringify([{ at: now.toISOString(), what: `tier ${t} DM to ${who.name} not sent: ${res.detail}` }])]);
      await engineEvents.record({ event_type: 'p1_failure_dm_failed', subject_id: String(f.failure_id), lane: 'VFARM_HARDWARE', actor: 'p1-failure', source_ref: String(f.record_id), detail: { tier: t, to: who.name, error: res.detail } }).catch(() => undefined);
      continue;
    }
    await query(`UPDATE engine_p1_failures SET history = history || $2::jsonb WHERE failure_id = $1`, [f.failure_id, JSON.stringify([{ at: now.toISOString(), what: `tier ${t} DM to ${who.name} as ${res.as}` }])]);
    await engineEvents.record({ event_type: 'p1_failure_escalated', subject_id: String(f.failure_id), lane: 'VFARM_HARDWARE', actor: 'p1-failure', source_ref: String(f.record_id), detail: { tier: t, to: who.name, as: res.as } }).catch(() => undefined);
    sent.push({ failure_id: f.failure_id, tier: t, to: who.name, as: res.as });
  }
  return { ok: true, detected: found.length, opened, resolved, dms: sent };
}

/** The person a failure reached says what they are doing; it is written on the loop and the escalation stops. */
export async function ack(b: { failure_id: string; by: string; action: string; dry_run?: boolean }): Promise<Row> {
  const f = (await query<Row>(`SELECT * FROM engine_p1_failures WHERE failure_id = $1`, [b.failure_id])).rows[0];
  if (!f) return { ok: false, reason: 'not_found', message: `No failure ${b.failure_id}.` };
  if (f.status !== 'open') return { ok: false, reason: 'not_open', message: `${b.failure_id} is ${String(f.status)}.` };
  const reached = TIERS.filter((t) => t.tier <= Math.max(1, Number(f.tier ?? 0))).map((t) => t.user);
  if (!reached.includes(b.by as never)) return { ok: false, reason: 'not_permitted', message: `${b.failure_id} has reached ${TIERS.filter((t) => reached.includes(t.user)).map((t) => t.name).join(', ')}; one of them acknowledges it.` };
  const action = b.action.trim();
  if (action.length < 10) return { ok: false, reason: 'action_required', message: 'Say what you are doing about it (10 characters or more).' };
  const who = TIERS.find((t) => t.user === b.by)!;
  if (b.dry_run) return { ok: true, dry_run: true, failure_id: b.failure_id, would_log_on: f.loop_id };
  const err = await logOnLoop(String(f.loop_id), `${new Date().toISOString().slice(0, 10)} (${who.name}, P1_FAILURE ${b.failure_id} acknowledged): ${action}`);
  if (err) return { ok: false, reason: 'not_logged', message: `The action could not be written on ${String(f.loop_id)}: ${err}. Nothing was acknowledged.` };
  await query(`UPDATE engine_p1_failures SET status = 'acknowledged', acked_at = now(), acked_by = $2, ack_action = $3, history = history || $4::jsonb WHERE failure_id = $1 AND status = 'open'`, [b.failure_id, b.by, action, JSON.stringify([{ at: new Date().toISOString(), what: `acknowledged by ${who.name}` }])]);
  await engineEvents.record({ event_type: 'p1_failure_acknowledged', subject_id: b.failure_id, lane: 'VFARM_HARDWARE', actor: b.by, source_ref: String(f.record_id), detail: { by: who.name, action, tier: f.tier } }).catch(() => undefined);
  return { ok: true, failure_id: b.failure_id, status: 'acknowledged', logged_on: f.loop_id, message: `Acknowledged; your action is on ${String(f.loop_id)} and the escalation has stopped. It resolves when the records no longer show the failure.` };
}

export async function list(o: { status?: string | null; limit?: number } = {}): Promise<Row> {
  const params: unknown[] = [];
  let where = '';
  if (o.status) { params.push(o.status); where = `WHERE status = $1`; }
  params.push(Math.max(1, Math.min(100, o.limit ?? 20)));
  const r = await query<Row>(`SELECT * FROM engine_p1_failures ${where} ORDER BY detected_at DESC LIMIT $${params.length}`, params);
  return { ok: true, failures: r.rows, gates: GATES, p1_leads: P1_LEADS, tiers: TIERS, window_min: RULE.window_min, sop: SOP_DELIVERY, not_detected: 'Copy that says more than a record shows is not detected here: form2Line in server/src/approvals.ts no longer says "has been emailed", and SOP 10bf879b governs what agents write. Contracts have no send to fail yet; payments are covered by payment_failed.' };
}

let timer: NodeJS.Timeout | null = null;
let running = false;
/** Every RULE.sweep_min minutes, first look two minutes after boot. Never two at once, never able to crash the process. */
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    if (running) return;
    running = true;
    sweep()
      .then((r) => { if ((r.opened as unknown[])?.length || (r.dms as unknown[])?.length || (r.resolved as unknown[])?.length) console.log(`[p1-failure] ${JSON.stringify({ opened: r.opened, resolved: r.resolved, dms: r.dms })}`); })
      .catch((e) => console.error(`[p1-failure] sweep failed: ${(e as Error).message}`))
      .finally(() => { running = false; });
  };
  timer = timers.every(() => (timers.beat('p1 failure sweep'), tick()), RULE.sweep_min * 60_000);
  timer.unref();
  setTimeout(tick, 120_000).unref();
}
