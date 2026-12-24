/**
 * The P1 safety bar, Mode 1: shadow only (24 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798072605.472359: "Approve Mode 1
 * (SOP 39b75a8f) as written, in shadow mode ... this is an auditor and a learning tool for the engine").
 *
 * The bar is SOP 6dca6a73: a P1 safety rule closes only after it fired once on the production farm, the alert reached
 * the right alerts channel, and it cleared. This reads whether a loop met it, writes the answer on the loop and tells
 * its owner when it did not. **It never refuses, delays, reverses, reopens or changes the status of anything.** Its
 * only writes are one decision_log entry, one DM and its own audit line.
 *
 *   scope    the entries in Codex record 660 and nothing else. An entry it cannot read stops the pass for every loop.
 *   events   a listed loop's Status became Closed (the database's own change history), or its closure was reviewed: a
 *            close proposed, an approval card that would close it, a close the write tools refused, or a person asking.
 *            A listed loop with no such event is never looked at.
 *   result   meets bar | configured, not proven | not checked (a source could not be read; tried again).
 *
 * Two traps found in the real rows. A clear row's own fired_at is when the alert STARTED, so only payload.cleared_at is
 * the clear. And cleared_reason device_silent means the sensor went quiet, which proves no recovery.
 *
 * P1_SAFETY_BAR_SHADOW: off (default), dry (audit line only) or on.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import * as mirror from './mirror';
import * as bharag from './bharag';
import * as events from './events';
import * as slack from './slack';
import * as timers from './timers';
import { postAsGenie } from './genieSlack';
import { permalink } from './decisionWatch';
import { closesLoop } from './genieApprovals';
import { isFormerBuilder } from './sources';
import { newestRow, ownerOf } from './loopClosure';
import { auditClose, auditOpen } from './mcp/writeTools';

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const DESTINY = 'U0AEW3TBYH1';

export const RULE = Object.freeze({
  list_id: 'U0AEW3TBYH1_P1-SAFETY-RULE-LIST_20261223',
  /** Jason's yes. Nothing before it is a closure event for this check. */
  since: '2026-12-24T00:36:45Z',
  every_minutes: 5,
  /** How long after the firing its Slack post may land. */
  route_seconds: 120,
  /** The vFarm alerts app's bot in Slack. */
  alerts_bot: 'B0C11EZ9D45',
  /** Failed reads of one event before an incident, and before it is given up. */
  incident_after: 3,
  give_up_after: 288,
  dm_gap_hours: 24,
  /** Audit lines looked back over for a proposed or refused close. */
  audit_lookback: 3000,
  /** Alert episodes read per rule, newest first. */
  episodes: 6,
});

export type Mode = 'off' | 'dry' | 'on';
/** Anything but a plain dry or on is off. Pure. */
export function modeOf(raw: string | undefined): Mode {
  const m = (raw ?? '').trim().toLowerCase();
  return m === 'dry' || m === 'on' ? m : 'off';
}
export const mode = (): Mode => modeOf(process.env.P1_SAFETY_BAR_SHADOW);

/* ------------------------------------------------------------------ the rule list */

export interface ListedRule { label: string; rule_id: string | null }
export interface Entry { loop_id: string; name: string; owner: string; alert: boolean; note: string; channel: string; rules: ListedRule[]; from: string }
export type List = { ok: true; entries: Entry[] } | { ok: false; why: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The entries of Codex record 660. Each is
 *   LOOP-… | short name | lane owner | yes, #channel (C…) | rules: label = <rule id>; label = none yet | proof counts from YYYY-MM-DD
 * or ends "| no, <reason>". One entry that does not read refuses the whole list. Pure.
 */
export function parseList(text: string): List {
  const heads = [...text.matchAll(/LOOP-\d{6,}-[A-Z0-9]{3,6}(?=\s*\|)/g)];
  if (!heads.length) return { ok: false, why: 'it holds no entries' };
  const out: Entry[] = [];
  for (const [i, h] of heads.entries()) {
    const id = h[0];
    const bad = (why: string): List => ({ ok: false, why: `the entry for ${id} cannot be read: ${why}` });
    const parts = text.slice(h.index, heads[i + 1]?.index ?? text.length).split('|').map((p) => p.trim());
    if (parts.length < 4) return bad('it needs a name, an owner and yes or no');
    if (out.some((e) => e.loop_id === id)) return bad('it is listed twice');
    const [, name, owner, expect] = parts;
    const base = { loop_id: id, name, owner, note: expect.split('\n')[0] };
    if (/^no\b/i.test(expect)) { out.push({ ...base, alert: false, channel: '', rules: [], from: '' }); continue; }
    if (!/^yes\b/i.test(expect)) return bad('the alert part must start with yes or no');
    const channel = /\b(C[A-Z0-9]{8,})\b/.exec(expect)?.[1];
    if (!channel) return bad('it names no channel id');
    const ruleText = /^rules:\s*([\s\S]+)$/i.exec(parts[4] ?? '')?.[1];
    if (!ruleText) return bad('it names no rules');
    const rules: ListedRule[] = [];
    for (const r of ruleText.split(';').map((x) => x.trim()).filter(Boolean)) {
      const m = /^([^=]+)=\s*(\S.*)$/.exec(r);
      if (!m) return bad(`"${r}" is not "label = rule id"`);
      const v = m[2].trim().toLowerCase();
      if (v !== 'none yet' && !UUID.test(v)) return bad(`"${m[2].trim()}" is not a full rule id`);
      rules.push({ label: m[1].trim(), rule_id: v === 'none yet' ? null : v });
    }
    const from = /^proof counts from\s+(\d{4}-\d{2}-\d{2})\b/i.exec(parts[5] ?? '')?.[1];
    if (!rules.length || !from || Number.isNaN(Date.parse(from))) return bad('it has no "proof counts from" date');
    out.push({ ...base, alert: true, channel, rules, from });
  }
  return { ok: true, entries: out };
}

export async function readList(): Promise<List> {
  try {
    const r = await query<{ s: string | null }>(`SELECT fields->>'Summary' AS s FROM engine_codex_submissions WHERE natural_id = $1`, [RULE.list_id]);
    if (r.rows.length !== 1) return { ok: false, why: r.rows.length ? 'it is held twice' : 'the record is not there' };
    return parseList(str(r.rows[0].s));
  } catch (e) {
    return { ok: false, why: `the read failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/* ------------------------------------------------------------------ the evidence */

export interface AlertRow { event_id: string; kind: string; rule_id: string; rule_name: string; device_id: string; farm_id: string; farm: string; place_path: string; fired_at: string; cleared_at: string | null; cleared_reason: string | null }
export interface SlackMsg { ts: string; bot_id: string; text: string }
export interface EvRow { id: string; proof_type: string | null; text: string }

const isClear = (r: AlertRow): boolean => r.kind === 'clear';
const isFire = (r: AlertRow): boolean => !isClear(r) && r.kind !== 'device_online';
const at = (s: string | null): number => (s ? Date.parse(s) : NaN);
/** The clear row starts a few ms before the first alert it closes, so its start may be this much later or earlier. */
const START_SLACK_MS = 5000;

/** The clear that closed this firing: same rule, device and farm, begun by then and cleared after it. Pure. */
export function clearOf(fire: AlertRow, rows: AlertRow[]): AlertRow | null {
  const mine = rows.filter((r) => isClear(r) && r.rule_id === fire.rule_id && r.device_id === fire.device_id && r.farm_id === fire.farm_id && at(r.cleared_at) > at(fire.fired_at) && at(r.fired_at) <= at(fire.fired_at) + START_SLACK_MS);
  return mine.sort((a, b) => at(a.cleared_at) - at(b.cleared_at))[0] ?? null;
}

const plain = (s: string): string => s.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

/** The Slack post of this firing: the alerts app's, naming the rule and the place, within the window, not a clear. Pure. */
export function routeOf(fire: AlertRow, msgs: SlackMsg[]): SlackMsg | null {
  const place = fire.place_path.split('›').pop()?.trim() ?? '';
  const t0 = at(fire.fired_at) / 1000;
  return msgs
    .filter((m) => m.bot_id === RULE.alerts_bot && Number(m.ts) >= t0 - 1 && Number(m.ts) <= t0 + RULE.route_seconds)
    .map((m) => ({ ...m, text: plain(m.text) }))
    .filter((m) => !!fire.rule_name && m.text.includes(fire.rule_name) && !!place && m.text.includes(place) && !/\bCleared:/.test(m.text))
    .sort((a, b) => Number(a.ts) - Number(b.ts))[0] ?? null;
}

/** The evidence record that names one of these alerts and states its proof type. Pure. */
export function proofOf(ids: string[], evs: EvRow[]): EvRow | null {
  return evs.find((e) => !!e.proof_type && ids.some((id) => e.text.includes(id))) ?? null;
}

export interface Part { label: string; rule_id: string | null; fired: string | null; fired_at: string | null; routed: string | null; cleared: string | null; proof: { type: string; id: string } | null; missing: string[] }
export const holds = (p: Part): number => [p.fired, p.routed, p.cleared, p.proof].filter(Boolean).length;

/** A source that could not be read. It is never evidence of anything missing. */
export class Unread extends Error {}

export interface Outside {
  now: () => Date;
  /** Alert rows for a rule on real farms, or throws Unread. */
  alerts: (ruleId: string, from: string) => Promise<AlertRow[]>;
  /** Messages in a channel between two moments, or null when no bot can read it. */
  channel: (channel: string, from: Date, to: Date) => Promise<SlackMsg[] | null>;
  evidence: (loopId: string, fields: Obj) => Promise<EvRow[]>;
  dm: (user: string, text: string) => Promise<{ ok: boolean; error?: string }>;
  incident: (loopId: string, why: string, ref: string) => Promise<string | null>;
}

async function partFor(rule: ListedRule, e: Entry, evs: EvRow[], out: Outside, only?: string): Promise<Part> {
  const none = (missing: string[]): Part => ({ label: rule.label, rule_id: rule.rule_id, fired: null, fired_at: null, routed: null, cleared: null, proof: null, missing });
  if (!rule.rule_id) return none(['no alert rule exists yet']);
  const rows = await out.alerts(rule.rule_id, only ? '2000-01-01' : e.from);
  const fires = rows.filter((r) => isFire(r) && (only ? r.event_id === only : at(r.fired_at) >= Date.parse(e.from))).sort((a, b) => at(a.fired_at) - at(b.fired_at));
  if (!fires.length) return none([only ? `alert ${only} is not on record for this rule on the production farm` : `never fired on the production farm since ${e.from}`, 'no channel post', 'no clear']);
  // One episode is every repeat of an alert up to its clear. Each is judged on its first alert, newest episode first.
  const groups = new Map<string, { first: AlertRow; clear: AlertRow | null; ids: string[] }>();
  for (const f of fires) {
    const clear = clearOf(f, rows);
    const key = clear?.event_id ?? `open:${f.farm_id}:${f.device_id}`;
    const g = groups.get(key);
    if (g) g.ids.push(f.event_id); else groups.set(key, { first: f, clear, ids: [f.event_id, ...(clear ? [clear.event_id] : [])] });
  }
  let best: Part | null = null;
  for (const g of [...groups.values()].reverse().slice(0, RULE.episodes)) {
    const t = at(g.first.fired_at);
    const msgs = await out.channel(e.channel, new Date(t - 1000), new Date(t + RULE.route_seconds * 1000));
    if (msgs === null) throw new Unread('the alerts channel in Slack could not be read');
    const post = routeOf(g.first, msgs);
    const recovered = g.clear?.cleared_reason === 'recovered';
    const ev = proofOf(g.ids, evs);
    const p: Part = {
      label: rule.label, rule_id: rule.rule_id, fired: g.first.event_id, fired_at: g.first.fired_at,
      routed: post ? permalink(e.channel, post.ts) : null,
      cleared: recovered ? (g.clear as AlertRow).event_id : null,
      proof: ev ? { type: ev.proof_type as string, id: ev.id } : null,
      missing: [
        ...(post ? [] : [`no post in the alerts channel within ${RULE.route_seconds / 60} minutes of the alert`]),
        ...(recovered ? [] : [g.clear ? `it ended as ${g.clear.cleared_reason || 'an unstated reason'}, not recovered` : 'no clear found']),
        ...(ev ? [] : ['no evidence record on the loop names this alert and states test_forced or live_natural']),
      ],
    };
    if (!best || holds(p) > holds(best)) best = p;
    if (!p.missing.length) break;
  }
  return best as Part;
}

export type Result = 'meets bar' | 'configured, not proven' | 'not checked';
export interface Verdict { loop_id: string; result: Result; parts: Part[]; why: string | null }

/** Reads the evidence for one listed loop. `firing` narrows it to one alert, for a test on a past one. */
export async function judge(e: Entry, fields: Obj, out: Outside = live, firing?: { rule_id: string; event_id: string }): Promise<Verdict> {
  if (!e.alert) return { loop_id: e.loop_id, result: 'not checked', parts: [], why: `the rule list expects no alert for it (${e.note})` };
  try {
    const evs = await out.evidence(e.loop_id, fields);
    const parts: Part[] = [];
    for (const r of e.rules) if (!firing || r.rule_id === firing.rule_id) parts.push(await partFor(r, e, evs, out, firing?.event_id));
    return { loop_id: e.loop_id, result: parts.length && parts.every((p) => !p.missing.length) ? 'meets bar' : 'configured, not proven', parts, why: null };
  } catch (err) {
    return { loop_id: e.loop_id, result: 'not checked', parts: [], why: err instanceof Error ? err.message : String(err) };
  }
}

/* ------------------------------------------------------------------ words */

const partText = (p: Part): string =>
  p.rule_id === null
    ? `${p.label}: no alert rule exists yet.`
    : `${p.label}: Fired: ${p.fired ?? 'none found'}. Routed: ${p.routed ?? 'none found'}. Cleared: ${p.cleared ?? (p.fired ? `not proven (${p.missing.find((m) => /^it ended as|^no clear/.test(m)) ?? 'none found'})` : 'none found')}. Proof type: ${p.proof ? `${p.proof.type} (${p.proof.id})` : 'not stated'}.`;

/** The loop's log line. `ref` names the closure event, and is how a repeat is recognised. Pure. */
export function logLine(v: Verdict, what: string, ref: string, day: string): string {
  const head = `${day} (engine, SOP 6dca6a73, shadow): ${v.result}`;
  if (v.result === 'not checked') return `${head}, because ${v.why}. Read on: ${what}. It says nothing about the loop either way. Nothing was blocked. [${ref}]`;
  return `${head}. ${v.parts.map(partText).join(' ')} Read on: ${what}. This covers the alert bar only. Nothing was blocked. [${ref}]`;
}

const FIX: Array<[RegExp, string]> = [
  [/^no alert rule/, 'create the rule in vFarm, then prove it once'],
  [/^never fired/, 'force it once on the production rack; a test counts'],
  [/^no post/, 'check the rule sends to the alerts channel, then force it once more'],
  [/^it ended as|^no clear/, 'force it once more and let it recover, so it clears as recovered'],
  [/^no evidence/, 'save an evidence record on the loop naming the alert, marked test_forced or live_natural'],
];

/** The owner's DM. Pure. */
export function dmText(owner: string, e: Entry, v: Verdict, what: string, url: string): string {
  const lines = v.parts.filter((p) => p.missing.length).flatMap((p) => p.missing.filter((m) => !/^no channel post$|^no clear$/.test(m)).map((m) => `• ${p.label}: ${m}. To prove it: ${FIX.find(([re]) => re.test(m))?.[1] ?? 'add the missing proof'}.`));
  return [`Hi <@${owner}>, <${url}|${e.loop_id.split('-').pop()}> (${e.name}) was checked against the P1 safety bar because of this: ${what}. It reads *configured, not proven*. Still missing:`, ...lines, 'This is a check only. Nothing was blocked or changed.'].join('\n');
}

/* ------------------------------------------------------------------ live reads and posts */

export const live: Outside = {
  now: () => new Date(),
  alerts: async (ruleId, from) => {
    try {
      const r = await query<AlertRow>(
        `SELECT a.event_id, coalesce(a.kind, '') AS kind, a.rule_id, coalesce(a.rule_name, '') AS rule_name, coalesce(a.device_id, '') AS device_id, coalesce(a.farm_id, '') AS farm_id, coalesce(a.farm, '') AS farm,
                coalesce(a.place_path, '') AS place_path, to_char(a.fired_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS fired_at, a.payload->>'cleared_at' AS cleared_at, a.payload->>'cleared_reason' AS cleared_reason
           FROM engine_vfarm_alert_events a JOIN engine_vfarm_farms f ON f.farm_id = a.farm_id
          WHERE a.fired_at >= $2::timestamptz - interval '1 day' AND a.rule_id = $1 AND coalesce(f.fields->>'synthetic', 'false') <> 'true'
          ORDER BY a.fired_at`,
        [ruleId, from],
      );
      return r.rows;
    } catch (e) {
      throw new Unread(`the vFarm alert copy could not be read (${e instanceof Error ? e.message : String(e)})`);
    }
  },
  channel: async (channel, from, to) => {
    for (const token of [undefined, slack.northStarToken() ?? undefined]) {
      if (!token && !slack.slackConfigured()) continue;
      const r = await slack.botCall('conversations.history', { channel, oldest: String(from.getTime() / 1000), latest: String(to.getTime() / 1000), inclusive: true, limit: 200 }, 'form', token);
      if (r.ok && r.has_more !== true) return ((r.messages as Obj[]) ?? []).map((m) => ({ ts: str(m.ts), bot_id: str(m.bot_id), text: [str(m.text), str(m.blocks), str(m.attachments)].join('\n') }));
    }
    return null;
  },
  evidence: async (loopId, fields) => {
    const cited = [...new Set(JSON.stringify(fields).match(/EV-\d{10,}-[A-Z0-9]{4}/g) ?? [])];
    try {
      const r = await query<EvRow>(
        `SELECT e.evidence_id AS id, e.proof_type, e.text FROM engine_evidence e
          WHERE (e.loop_id = $1 OR e.evidence_id = ANY($2)) AND e.test = false AND NOT EXISTS (SELECT 1 FROM engine_evidence n WHERE n.supersedes = e.evidence_id) ORDER BY e.saved_at DESC`,
        [loopId, cited],
      );
      return r.rows;
    } catch (e) {
      throw new Unread(`the evidence store could not be read (${e instanceof Error ? e.message : String(e)})`);
    }
  },
  dm: async (user, text) => {
    const g = await postAsGenie(user, text, [{ type: 'section', text: { type: 'mrkdwn', text: text.slice(0, 2950) } }], undefined, { guarded: true });
    if (g.ok) return { ok: true };
    const b = await slack.dm(user, text);
    return b.ok ? { ok: true } : { ok: false, error: `${g.error}; ${b.detail}` };
  },
  incident: async (loopId, why, ref) => {
    const body = {
      type: 'INC' as const, subsystem: 'AGENT', source: 'bays', severity: 'warning', summary: `The P1 safety bar check could not read its evidence for ${loopId}`,
      payload: {
        lane: 'bays', workflow_or_scenario: 'P1 safety bar shadow check (dashboard)', failed_node_or_component: loopId, error_class: 'UPSTREAM_5XX',
        error_message: `${RULE.incident_after} reads in a row failed for ${loopId} (${ref}): ${why}. No result was given for it.`, error_message_original_bytes: null, execution_id: ref, impact_tags: ['loops', 'p1_safety_bar'],
        retry_policy: { retryable: false, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
        self_healing_strategy: 'The check keeps trying every 5 minutes for a day. A person restores the source it names: the Bays or North Star bot in #vfarm-alerts, the vFarm alert feed, or the evidence store.',
        research_needed: false, research_id: null, commercial_hint: null, resolved_at: null, resolved_by: null,
      },
    };
    try {
      const o = await bharag.openIncident('bays', body);
      const now = new Date().toISOString();
      await mirror.upsert('incidents', { fields: { ...body, resolution_status: 'open', created_at: now, entity_id: o.id }, lane_id: 'bays' }, 'engine')
        .then(() => query(`UPDATE engine_incidents SET open_now = true, last_seen_open = $2 WHERE natural_id = $1`, [o.id, now]))
        .then(() => events.changed('incidents'))
        .catch((e) => console.error(`[p1-safety-bar] Engine health copy of ${o.id} was not written: ${e instanceof Error ? e.message : String(e)}`));
      return o.id;
    } catch (e) {
      console.error(`[p1-safety-bar] the incident for ${loopId} was not opened: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  },
};

/* ------------------------------------------------------------------ closure events */

export interface Closure { ref: string; loop_id: string; kind: 'closed' | 'review'; what: string }

/** Every closure event on a listed loop since Jason's yes. Open loops with no event never appear. */
export async function closures(ids: string[]): Promise<Closure[]> {
  if (!ids.length) return [];
  const out: Closure[] = [];
  const h = await query<{ id: string; natural_id: string }>(
    `SELECT id::text, natural_id FROM engine_record_history
      WHERE natural_id = ANY($1) AND changed_at >= $2 AND table_name = 'engine_loops' AND op = 'update' AND 'Status' = ANY(changed_keys)
        AND lower(after_values->>'Status') = 'closed' AND lower(coalesce(before_fields->>'Status', '')) <> 'closed' ORDER BY id`,
    [ids, RULE.since],
  );
  for (const r of h.rows) out.push({ ref: `change ${r.id}`, loop_id: r.natural_id, kind: 'closed', what: 'the loop was closed' });
  const w = await query<{ id: string; natural_id: string; tool: string }>(
    `SELECT id::text, natural_id, tool FROM engine_mcp_writes
      WHERE id > (SELECT coalesce(max(id), 0) FROM engine_mcp_writes) - $3::int AND at >= $2 AND natural_id = ANY($1) AND NOT coalesce(dry_run, false)
        AND ((tool = 'propose_loop_close' AND outcome IN ('posted', 'refused'))
          OR (tool = 'archive_record' AND outcome = 'refused')
          OR (tool IN ('update_record', 'update_records') AND outcome = 'refused' AND lower(arguments->'fields'->>'Status') = 'closed')) ORDER BY id`,
    [ids, RULE.since, RULE.audit_lookback],
  );
  for (const r of w.rows) out.push({ ref: `audit ${r.id}`, loop_id: r.natural_id, kind: 'review', what: r.tool === 'propose_loop_close' ? 'its close was proposed' : 'a close was asked for and refused by another rule' });
  const rows = new Map((await query<{ id: string; natural_id: string }>(`SELECT id::text, natural_id FROM engine_loops WHERE natural_id = ANY($1)`, [ids])).rows.map((r) => [r.id, r.natural_id]));
  const cards = await query<{ id: string; tool: string; server: string; args: Obj | null }>(
    `SELECT id, tool, server, args FROM engine_genie_approvals WHERE created_at >= $1
     UNION ALL SELECT approval_id, tool, 'dashboard', arguments FROM engine_approvals WHERE created_at >= $1`,
    [RULE.since],
  );
  for (const c of cards.rows) {
    if (!closesLoop(c.server, c.tool, c.args)) continue;
    const text = JSON.stringify(c.args);
    for (const id of ids) if (text.includes(id) || rows.get(str(c.args?.id)) === id) out.push({ ref: `card ${c.id}`, loop_id: id, kind: 'review', what: 'an approval card would close it' });
  }
  return out;
}

const EVENT = 'p1_safety_bar_checked';
interface Held { id: number; tries: number }

/** Takes one closure event for this process, or null when it is done or being worked on. */
async function claim(c: Closure, m: Mode): Promise<Held | null> {
  const key = `psb:${m}:${c.loop_id}:${c.ref}`;
  const made = await engineEvents.record({ event_type: EVENT, subject_id: c.loop_id, lane: 'VFARM_HARDWARE', actor: 'p1-safety-bar', source_ref: c.ref, dedupe_key: key, detail: { mode: m, kind: c.kind, what: c.what, state: 'working', tries: 1, taken_at: new Date().toISOString() } });
  if (made.recorded) return { id: made.id as number, tries: 1 };
  const r = await query<{ id: string; tries: string }>(
    `UPDATE engine_events SET detail = detail || jsonb_build_object('state', 'working', 'tries', (detail->>'tries')::int + 1, 'taken_at', now())
      WHERE dedupe_key = $1 AND (detail->>'state' = 'retry' OR (detail->>'state' = 'working' AND (detail->>'taken_at')::timestamptz < now() - interval '10 minutes'))
      RETURNING id::text, detail->>'tries' AS tries`,
    [key],
  );
  return r.rows.length ? { id: Number(r.rows[0].id), tries: Number(r.rows[0].tries) } : null;
}

const settle = (id: number, patch: Obj): Promise<unknown> => query(`UPDATE engine_events SET detail = detail || $2::jsonb WHERE id = $1`, [id, JSON.stringify(patch)]);

const logOf = (f: Obj): string[] => (Array.isArray(f.decision_log) ? f.decision_log.map(str) : str(f.decision_log) ? [str(f.decision_log)] : []);

/** Adds the line to exactly this loop and reads it back. The list is checked again here, at the write. */
async function writeLog(loopId: string, listed: string[], line: string, ref: string): Promise<{ ok: boolean; message: string }> {
  if (!listed.includes(loopId)) return { ok: false, message: `${loopId} is not on the rule list, so nothing was written` };
  const row = await newestRow(loopId);
  if (!row || row.natural_id !== loopId) return { ok: false, message: `${loopId} is not held` };
  const had = logOf(row.fields as Obj);
  const unread = (x: string) => x.includes('shadow): not checked');
  if (had.some((x) => x.includes(`[${ref}]`) && unread(x) === unread(line))) return { ok: true, message: 'already on the loop' };
  await engineWrite.patchRecord('loops', String(row.id), { decision_log: [...had, line] }, { endpoint: 'timer:p1_safety_bar', method: 'ENGINE', key_label: 'none', t0: Date.now(), note: 'P1 safety bar, shadow' }, loopId);
  const back = await newestRow(loopId);
  return back && back.natural_id === loopId && logOf(back.fields as Obj).includes(line) ? { ok: true, message: 'written and read back' } : { ok: false, message: 'the line did not read back on the loop' };
}

export interface Done { loop_id: string; ref: string; result: Result; logged: boolean; dm: string | null; line: string; note?: string }

/** One closure event, start to finish. In dry only the audit line is written. */
async function handle(c: Closure, entries: Entry[], m: Mode, out: Outside, requester: string | null = null): Promise<Done | null> {
  const e = entries.find((x) => x.loop_id === c.loop_id);
  if (!e || m === 'off') return null;
  const held = await claim(c, m);
  if (!held) return null;
  const audit = await auditOpen({ tool: 'p1_safety_bar_shadow', args: { loop_id: c.loop_id, event: c.ref, kind: c.kind, mode: m, attempt: held.tries }, access: 'engine', kind: 'loops', requester, dry_run: m === 'dry' });
  try {
    const f = ((await newestRow(c.loop_id))?.fields ?? {}) as Obj;
    const v = await judge(e, f, out);
    const now = out.now();
    const line = logLine(v, c.what, c.ref, now.toISOString().slice(0, 10));
    const done: Done = { loop_id: c.loop_id, ref: c.ref, result: v.result, logged: false, dm: null, line };
    const unread = v.result === 'not checked' && e.alert;
    let patch: Obj = { state: unread && held.tries < RULE.give_up_after ? 'retry' : 'done', result: v.result, parts: v.parts, why: v.why };
    if (m === 'on') {
      const listed = entries.map((x) => x.loop_id);
      if (unread) {
        // The loop hears about it once, with the incident, not every five minutes.
        if (held.tries === RULE.incident_after) {
          patch = { ...patch, incident: await out.incident(c.loop_id, str(v.why), c.ref) };
          done.logged = (await writeLog(c.loop_id, listed, line, c.ref)).ok;
        }
      } else {
        // A review that says the same thing again the same day adds nothing to the log.
        const same = c.kind === 'review' && (await query(`SELECT 1 FROM engine_events WHERE event_type = $1 AND subject_id = $2 AND id <> $3 AND detail->>'mode' = 'on' AND detail->>'logged' = 'true' AND detail->>'result' = $4 AND detail->>'day' = $5 AND detail->'parts' = $6::jsonb LIMIT 1`, [EVENT, c.loop_id, held.id, v.result, now.toISOString().slice(0, 10), JSON.stringify(v.parts)])).rows.length > 0;
        if (same) done.note = 'the same result is already on the loop today';
        else {
          const w = await writeLog(c.loop_id, listed, line, c.ref);
          if (!w.ok) throw new Error(w.message);
          done.logged = true;
        }
        patch = { ...patch, logged: done.logged, day: now.toISOString().slice(0, 10) };
        if (v.result === 'configured, not proven') done.dm = await tellOwner(e, f, v, c, out);
      }
    }
    await settle(held.id, { ...patch, dm: done.dm });
    await auditClose(audit, { outcome: m === 'dry' ? 'dry_run' : done.logged ? 'updated' : 'unchanged', detail: `${line}${done.dm ? ` DM: ${done.dm}.` : ''}`.slice(0, 4000), natural_id: c.loop_id });
    return done;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await settle(held.id, { state: held.tries < RULE.give_up_after ? 'retry' : 'done', error: msg.slice(0, 400) }).catch(() => undefined);
    await auditClose(audit, { outcome: 'failed', detail: msg.slice(0, 1000), natural_id: c.loop_id });
    throw err;
  }
}

/** One DM a loop a day, claimed before it is sent and given back when Slack refuses it. */
async function tellOwner(e: Entry, f: Obj, v: Verdict, c: Closure, out: Outside): Promise<string> {
  const owner = ownerOf(f);
  if (!/^[UW][A-Z0-9]{6,}$/.test(owner) || isFormerBuilder(owner)) return 'not sent, the loop has no current owner';
  const recent = await query(`SELECT 1 FROM engine_events WHERE event_type = 'p1_safety_bar_dm' AND subject_id = $1 AND at > $2 LIMIT 1`, [e.loop_id, new Date(out.now().getTime() - RULE.dm_gap_hours * 3_600_000)]);
  if (recent.rows.length) return 'not sent, one went in the last 24 hours';
  const mark = await engineEvents.record({ event_type: 'p1_safety_bar_dm', at: out.now().toISOString(), subject_id: e.loop_id, lane: 'VFARM_HARDWARE', actor: 'p1-safety-bar', source_ref: c.ref, dedupe_key: `psb:dm:${e.loop_id}:${c.ref}`, detail: { to: owner } });
  if (!mark.recorded) return 'not sent, already sent for this event';
  const url = `${(process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/+$/, '')}/open-loops/${e.loop_id}`;
  const r = await out.dm(owner, dmText(owner, e, v, c.what, url));
  if (r.ok) return `sent to ${owner}`;
  await query(`DELETE FROM engine_events WHERE id = $1`, [mark.id]);
  console.error(`[p1-safety-bar] the DM for ${e.loop_id} was refused: ${r.error}`);
  return `refused by Slack (${r.error})`;
}

/** The list could not be read: nothing is classified, and Destiny hears once a day. */
async function listBroken(why: string, m: Mode, out: Outside): Promise<void> {
  const mark = await engineEvents.record({ event_type: 'p1_safety_bar_list_unread', subject_id: RULE.list_id, lane: 'VFARM_HARDWARE', actor: 'p1-safety-bar', dedupe_key: `psb:list:${m}:${out.now().toISOString().slice(0, 10)}`, detail: { why } });
  if (!mark.recorded) return;
  console.error(`[p1-safety-bar] the rule list could not be used: ${why}`);
  if (m !== 'on') return;
  const r = await out.dm(DESTINY, `The P1 safety check has stopped, because its rule list (Codex record 660) could not be used: ${why}. No loop is being checked until it reads again.`);
  if (!r.ok) await query(`DELETE FROM engine_events WHERE id = $1`, [mark.id]);
}

export async function pass(m: Mode = mode(), out: Outside = live, list: () => Promise<List> = readList): Promise<{ mode: Mode; done: Done[]; failed: string[]; list_error: string | null }> {
  const res = { mode: m, done: [] as Done[], failed: [] as string[], list_error: null as string | null };
  if (m === 'off') return res;
  const l = await list();
  if (!l.ok) { res.list_error = l.why; await listBroken(l.why, m, out); return res; }
  const ids = l.entries.map((e) => e.loop_id);
  // A person's ask that could not be read is tried again here; nothing else records it.
  const asked = (await query<Closure>(`SELECT source_ref AS ref, subject_id AS loop_id, 'review' AS kind, detail->>'what' AS what FROM engine_events WHERE event_type = $1 AND at >= $2 AND subject_id = ANY($3) AND source_ref LIKE 'asked %' AND detail->>'mode' = $4 AND detail->>'state' = 'retry'`, [EVENT, RULE.since, ids, m])).rows;
  for (const c of [...(await closures(ids)), ...asked]) {
    try {
      const d = await handle(c, l.entries, m, out);
      if (d) res.done.push(d);
    } catch (e) {
      res.failed.push(`${c.loop_id} ${c.ref}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return res;
}

/** A person asks for one loop to be checked: a closure review like any other. */
export async function review(loopId: string, requester: string, m: Mode = mode(), out: Outside = live, list: () => Promise<List> = readList): Promise<Obj> {
  if (m === 'off') return { ok: false, reason: 'switched_off', message: 'P1_SAFETY_BAR_SHADOW is off, so nothing is checked.' };
  const l = await list();
  if (!l.ok) return { ok: false, reason: 'list_unread', message: `The rule list (Codex record 660) could not be used: ${l.why}. Nothing was classified.` };
  if (!l.entries.some((e) => e.loop_id === loopId)) return { ok: true, mode: m, ignored: true, message: `${loopId} is not on the rule list (Codex record 660), so it was not checked and nothing was written.` };
  const d = await handle({ ref: `asked ${out.now().toISOString().slice(0, 19)}Z`, loop_id: loopId, kind: 'review', what: `<@${requester}> asked for it to be checked` }, l.entries, m, out, requester);
  return { ok: true, mode: m, ...(d ?? {}), message: m === 'dry' ? 'Dry: only the audit line was written.' : d?.logged ? 'Written on the loop.' : d?.note ?? 'Nothing new was written on the loop.' };
}

/** What the check would say about one past alert. Reads only, whatever the mode. */
export async function replay(eventId: string, o: { slack_unreadable?: boolean } = {}, out: Outside = live, list: () => Promise<List> = readList): Promise<Obj> {
  const l = await list();
  if (!l.ok) return { ok: false, reason: 'list_unread', message: `The rule list (Codex record 660) could not be used: ${l.why}. Nothing was classified.` };
  const row = (await query<{ rule_id: string }>(`SELECT rule_id FROM engine_vfarm_alert_events WHERE event_id = $1`, [eventId])).rows[0];
  if (!row) return { ok: false, reason: 'not_found', message: `No alert ${eventId} is held.` };
  const e = l.entries.find((x) => x.rules.some((r) => r.rule_id === row.rule_id));
  if (!e) return { ok: true, ignored: true, message: `The rule of alert ${eventId} is not on the rule list, so it was not checked.` };
  const f = ((await newestRow(e.loop_id))?.fields ?? {}) as Obj;
  const v = await judge(e, f, o.slack_unreadable ? { ...out, channel: async () => null } : out, { rule_id: row.rule_id, event_id: eventId });
  return { ok: true, read_only: true, loop_id: e.loop_id, result_for_this_alert: v.result, line: logLine(v, 'a test on one past alert', `alert ${eventId}`, out.now().toISOString().slice(0, 10)), parts: v.parts, why: v.why };
}

/** Whether the pass would take up one past status change, for the test on a closed loop. Reads only. */
export async function wouldTake(historyId: string, list: () => Promise<List> = readList): Promise<Obj> {
  const l = await list();
  if (!l.ok) return { ok: false, reason: 'list_unread', message: `The rule list (Codex record 660) could not be used: ${l.why}.` };
  const h = (await query<{ natural_id: string; status: string | null; at: string }>(`SELECT natural_id, after_values->>'Status' AS status, changed_at AS at FROM engine_record_history WHERE id = $1 AND table_name = 'engine_loops'`, [historyId])).rows[0];
  if (!h) return { ok: false, reason: 'not_found', message: `No loop change ${historyId} is held.` };
  const listed = l.entries.some((e) => e.loop_id === h.natural_id);
  return { ok: true, read_only: true, loop_id: h.natural_id, status_after: h.status, on_the_list: listed, ignored: !listed, message: listed ? `${h.natural_id} is on the rule list, so a close of it is checked.` : `${h.natural_id} is not on the rule list, so its close is ignored.` };
}

export function startSweeping(): void {
  let running = false;
  const tick = async () => {
    timers.beat('p1 safety bar');
    const m = mode();
    if (running || m === 'off') return;
    running = true;
    try {
      const r = await pass(m);
      for (const d of r.done) console.log(`[p1-safety-bar] (${m}) ${d.loop_id} ${d.ref}: ${d.result}`);
      for (const f of r.failed) console.error(`[p1-safety-bar] ${f}`);
    } catch (e) {
      console.error(`[p1-safety-bar] pass failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 200_000).unref?.();
  timers.every(() => void tick(), RULE.every_minutes * 60_000).unref?.();
}
