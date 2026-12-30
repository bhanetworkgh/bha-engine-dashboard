/**
 * Governed approval commands (30 Dec 2026, Destiny; Jason in C0CMPB01EQN 1798644002.909669 and 1798644233.567129:
 * "We are not allowed to have Bays approvals that never touch engine state").
 *
 *   APPROVE_ARCHITECTURE     loop_id and/or card_id
 *   SET_DOCTRINE_STATUS      gleaning_id, and the loop_id or card_id that holds it
 *   APPROVE_MILESTONE_PATH   milestone_id and loop_id, with card_id and gleaning_id where they apply
 *
 * Every command also states expected_status, new_status, constraints, gates and why.
 *
 * The engine reads the Slack message itself: the approver is whoever Slack says wrote it, never what an agent passes, so
 * no agent can write an approval nobody gave. Every named target must be held exactly once and stand at
 * expected_status, or nothing is written to any of them. A message with no command changes nothing and answers NO_CHANGE.
 */
import { query, withTransaction, type Queryable } from './pg';
import * as mirror from './mirror';
import * as slack from './slack';
import * as engineEvents from './engineEvents';
import { readThreadAsGenie } from './genieSlack';

export const NO_CHANGE = 'No state change applied; use APPROVE_* command with explicit targets for this to be recognized.';
export const COMMANDS = ['APPROVE_ARCHITECTURE', 'SET_DOCTRINE_STATUS', 'APPROVE_MILESTONE_PATH'] as const;
export type Command = (typeof COMMANDS)[number];
export const STATES = ['PROPOSAL', 'APPROVED_NOT_IMPLEMENTED', 'DOCTRINIZED'] as const;
export type State = (typeof STATES)[number];
/** The field a loop or card carries. New names; only this file writes them. */
export const ARCH_FIELD = 'Architecture Status';
export const APPROVERS: Record<string, string> = { U0AEW3TBYH1: 'Destiny', U0A9V97949F: 'Jason' };

const ID: Record<'loop_id' | 'card_id' | 'gleaning_id' | 'milestone_id', RegExp> = {
  loop_id: /^LOOP-\d{10,}-[A-Z0-9]{4}$/,
  card_id: /^CARD-\d{10,}-[A-Z0-9]{4}$/,
  gleaning_id: /^RG-\d{8}-\d{2,}$/,
  milestone_id: /^MS-\d{10,}-[A-Z0-9]{4}$/,
};
type TargetKey = keyof typeof ID;
const TARGET_KEYS = Object.keys(ID) as TargetKey[];
const TEXT_KEYS = ['constraints', 'gates', 'why'] as const;
const ALL_KEYS = [...TARGET_KEYS, 'expected_status', 'new_status', 'evidence', ...TEXT_KEYS];

export interface Parsed {
  command: Command;
  targets: Partial<Record<TargetKey, string>>;
  expected_status: State;
  new_status: State;
  constraints: string;
  gates: string;
  why: string;
  evidence: string | null;
}
export type Refusal = { ok: false; reason: string; message: string };
const no = (reason: string, message: string): Refusal => ({ ok: false, reason, message: `No state change applied. ${message}` });

/** Slack's text as the person typed it: mentions dropped from the front, links and escapes undone, no bold or code marks. */
function plain(text: string): string {
  return String(text ?? '')
    .replace(/<((?:https?|mailto):[^>|]+)(\|[^>]*)?>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[*`]/g, '')
    .replace(/^(\s*<@[A-Z0-9]+(\|[^>]*)?>[\s,:]*)+/, '');
}

/** Pure: the command in a message, or why there is none. The message must open with the command word. */
export function parse(text: string): { ok: true; command: Parsed } | Refusal {
  const body = plain(text).trim();
  const head = /^(APPROVE_ARCHITECTURE|SET_DOCTRINE_STATUS|APPROVE_MILESTONE_PATH)\b[ \t:]*/.exec(body);
  if (!head) return { ok: false, reason: 'no_command', message: NO_CHANGE };
  const command = head[1] as Command;
  const got: Record<string, string> = {};
  let key: string | null = null;
  for (const raw of body.slice(head[0].length).split(/\r?\n/)) {
    const line = raw.replace(/^\s*(?:[>•▪◦]|-(?=\s))\s*/, '').trim();
    const m = /^([a-z_ ]+?)\s*[:=]\s*(.*)$/i.exec(line);
    const name = m ? m[1].trim().toLowerCase().replace(/ /g, '_') : '';
    if (m && ALL_KEYS.includes(name)) {
      if (name in got) return no('repeated_field', `"${name}" is given twice. One command names one of each.`);
      key = name;
      got[key] = m[2].trim();
    } else if (line && key && (TEXT_KEYS as readonly string[]).includes(key)) {
      got[key] = `${got[key]} ${line}`.trim();
    } else if (line) {
      return no('unreadable_line', `This line is not a field of the command: "${line.slice(0, 120)}". Fields: ${ALL_KEYS.join(', ')}.`);
    }
  }
  const targets: Parsed['targets'] = {};
  for (const k of TARGET_KEYS) {
    if (!(k in got)) continue;
    const v = got[k].toUpperCase();
    if (!ID[k].test(v)) return no('bad_target', `${k} "${got[k]}" is not an id of that kind. One id per field.`);
    targets[k] = v;
  }
  const need: Record<Command, { ok: boolean; says: string }> = {
    APPROVE_ARCHITECTURE: { ok: !!(targets.loop_id || targets.card_id) && !targets.milestone_id && !targets.gleaning_id, says: 'loop_id and/or card_id, and no other target' },
    SET_DOCTRINE_STATUS: { ok: !!targets.gleaning_id && !!(targets.loop_id || targets.card_id) && !targets.milestone_id, says: 'gleaning_id and the loop_id or card_id that holds it' },
    APPROVE_MILESTONE_PATH: { ok: !!(targets.milestone_id && targets.loop_id), says: 'milestone_id and loop_id (card_id and gleaning_id where they apply)' },
  };
  if (!need[command].ok) return no('targets_required', `${command} needs ${need[command].says}.`);
  const missing = ['expected_status', 'new_status', ...TEXT_KEYS].filter((k) => !got[k]);
  if (missing.length) return no('fields_missing', `${command} also needs ${missing.join(', ')}, each on its own line.`);
  const state = (k: string): State | null => ((STATES as readonly string[]).includes(got[k].toUpperCase()) ? (got[k].toUpperCase() as State) : null);
  const expected = state('expected_status');
  const next = state('new_status');
  if (!expected || !next) return no('bad_status', `expected_status and new_status are each one of ${STATES.join(', ')}.`);
  if (expected === next) return no('no_change', `expected_status and new_status are both ${next}.`);
  if (expected === 'PROPOSAL' && next === 'DOCTRINIZED') return no('not_approved_first', 'A proposal is approved (APPROVED_NOT_IMPLEMENTED) before it can be DOCTRINIZED.');
  if (got.why.length < 10) return no('why_required', 'why is 10 characters or more.');
  const evidence = got.evidence ? got.evidence.toUpperCase() : null;
  if (next === 'DOCTRINIZED' && !/^EV-\d{10,}-[A-Z0-9]{4}$/.test(evidence ?? '')) return no('evidence_required', 'DOCTRINIZED needs evidence: the EV- id of the record that shows the gates passed.');
  return { ok: true, command: { command, targets, expected_status: expected, new_status: next, constraints: got.constraints, gates: got.gates, why: got.why, evidence } };
}

/** Pure: a Slack message link into its channel, ts and thread. */
export function parseLink(link: string): { channel: string; ts: string; thread: string } | null {
  const m = /archives\/([CGD][A-Z0-9]+)\/p(\d{10})(\d{6})/.exec(String(link ?? ''));
  if (!m) return null;
  const ts = `${m[2]}.${m[3]}`;
  const t = /[?&]thread_ts=(\d{10}\.\d{6})/.exec(link);
  return { channel: m[1], ts, thread: t ? t[1] : ts };
}

export type Message = { ts: string; user?: string; bot_id?: string; text?: string };
export type Read = (channel: string, thread: string) => Promise<{ ok: true; messages: Message[] } | { ok: false; error: string }>;

const readSlack: Read = async (channel, thread) => {
  const bays = await slack.botCall('conversations.replies', { channel, ts: thread, limit: 200 }, 'form');
  if (bays.ok && Array.isArray(bays.messages)) return { ok: true, messages: bays.messages as Message[] };
  const genie = await readThreadAsGenie(channel, thread);
  return genie.ok ? { ok: true, messages: genie.messages as Message[] } : { ok: false, error: `Bays: ${String(bays.error)}; ${genie.error}` };
};

type Change = { target: TargetKey; id: string; from: State; to: State };
export interface Applied {
  ok: true;
  command_id: string;
  command: Command;
  by: string;
  source: string;
  written: Change[];
  decision_log_on: string[];
  already_applied?: boolean;
  dry_run?: boolean;
  message: string;
}

const asState = (v: unknown): State => ((STATES as readonly string[]).includes(String(v)) ? (v as State) : 'PROPOSAL');

/** One row of a loop or card, locked for this write. Held twice is refused, never picked between. */
async function row(db: Queryable, table: string, id: string): Promise<{ id: string; fields: Record<string, unknown> } | Refusal> {
  const r = await db.query<{ id: string; fields: Record<string, unknown> }>(`SELECT id::text AS id, fields FROM ${table} WHERE natural_id = $1 ORDER BY id FOR UPDATE`, [id]);
  if (!r.rows.length) return no('not_found', `${id} is not on record.`);
  if (r.rows.length > 1) return no('ambiguous', `${id} is held ${r.rows.length} times, so the target is not exactly one record.`);
  return r.rows[0];
}

const logOf = (v: unknown, line: string): unknown[] => (v === undefined || v === null || v === '' ? [line] : Array.isArray(v) ? [...v, line] : [v, line]);

function report(a: Omit<Applied, 'ok' | 'message'>): Applied {
  const lines = a.written.map((c) => `${c.id}: ${c.from} -> ${c.to}`).join('; ');
  const verb = a.dry_run ? 'Would write' : a.already_applied ? 'Already applied, nothing new written' : 'Written';
  return { ok: true, ...a, message: `${verb} (${a.command_id}, ${a.command} by ${APPROVERS[a.by] ?? a.by}): ${lines}. decision_log on ${a.decision_log_on.join(', ') || 'none'}.` };
}

class Abort extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message);
  }
}
const stop = (r: Refusal): never => {
  throw new Abort(r);
};

/** Applies the command in one Slack message. */
export async function apply(a: { link: string; dry_run?: boolean; auditId?: number | null }, read: Read = readSlack): Promise<Applied | Refusal> {
  const at = parseLink(a.link);
  if (!at) return no('bad_link', 'message_link is the Slack link of the message that holds the command.');
  const got = await read(at.channel, at.thread);
  if (!got.ok) return no('unreadable', `The message could not be read from Slack: ${got.error}.`);
  const msg = got.messages.find((m) => m.ts === at.ts);
  if (!msg) return no('not_found', 'Slack has no message at that link. A reply needs its link with thread_ts.');
  const by = String(msg.user ?? '');
  const p = parse(String(msg.text ?? ''));
  if (!p.ok) return p;
  if (msg.bot_id || !APPROVERS[by]) return no('not_permitted', 'Only a command Jason or Destiny wrote is applied.');
  const c = p.command;
  const source = `https://bayshorizonnetwork.slack.com/archives/${at.channel}/p${at.ts.replace('.', '')}${at.thread === at.ts ? '' : `?thread_ts=${at.thread}`}`;
  const day = new Date(Number(at.ts) * 1000).toISOString().slice(0, 10);

  try {
    return await withTransaction(async (db) => {
      await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`approval_command:${at.channel}:${at.ts}`]);
      const done = (await db.query<{ command_id: string; command: Command; actor: string; changes: Change[]; decision_log_on: string[] }>(
        `SELECT command_id, command, actor, changes, decision_log_on FROM engine_approval_commands WHERE channel = $1 AND message_ts = $2`, [at.channel, at.ts])).rows[0];
      if (done) return report({ command_id: done.command_id, command: done.command, by: done.actor, source, written: done.changes, decision_log_on: done.decision_log_on, already_applied: true });

      if (c.evidence) {
        const ev = (await db.query<{ test: boolean }>(`SELECT test FROM engine_evidence WHERE evidence_id = $1`, [c.evidence])).rows[0];
        if (!ev || ev.test) stop(no('evidence_not_held', `${c.evidence} is ${ev ? 'a test record' : 'not in the evidence store'}.`));
      }

      // Read and check every target before writing any of them.
      const changes: Change[] = [];
      const check = (target: TargetKey, id: string, current: State) => {
        if (current !== c.expected_status) stop(no('status_mismatch', `${id} is ${current}, not ${c.expected_status}. Nothing was written to any target.`));
        changes.push({ target, id, from: current, to: c.new_status });
      };
      const holders: Array<{ kind: 'loops' | 'commercial'; target: 'loop_id' | 'card_id'; id: string; rowId: string; fields: Record<string, unknown> }> = [];
      for (const [target, kind, table] of [['loop_id', 'loops', 'engine_loops'], ['card_id', 'commercial', 'engine_commercial_cards']] as const) {
        const id = c.targets[target];
        if (!id) continue;
        const r = await row(db, table, id);
        if ('ok' in r) stop(r);
        else holders.push({ kind, target, id, rowId: r.id, fields: r.fields });
      }
      // SET_DOCTRINE_STATUS moves the gleaning only; its loop or card gets the log line.
      if (c.command !== 'SET_DOCTRINE_STATUS') for (const h of holders) check(h.target, h.id, asState(h.fields[ARCH_FIELD]));

      const gid = c.targets.gleaning_id;
      if (gid) {
        if (!holders.some((h) => JSON.stringify(h.fields).includes(gid))) stop(no('gleaning_not_found', `${gid} is not written on ${holders.map((h) => h.id).join(' or ')}.`));
        const g = (await db.query<{ doctrine_status: State }>(`SELECT doctrine_status FROM engine_gleanings WHERE gleaning_id = $1 FOR UPDATE`, [gid])).rows[0];
        check('gleaning_id', gid, asState(g?.doctrine_status));
      }
      const mid = c.targets.milestone_id;
      if (mid) {
        const m = (await db.query<{ approval_status: string | null; linked_loops: string[]; status: string }>(`SELECT approval_status, linked_loops, status FROM engine_milestones WHERE milestone_id = $1 FOR UPDATE`, [mid])).rows[0];
        if (!m) stop(no('not_found', `${mid} is not on record.`));
        if (m.status === 'dropped') stop(no('dropped', `${mid} is dropped.`));
        if (c.targets.loop_id && !m.linked_loops.includes(c.targets.loop_id)) stop(no('not_linked', `${c.targets.loop_id} is not linked to ${mid}.`));
        check('milestone_id', mid, asState(m.approval_status));
      }

      const commandId = `AC-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const logOn = holders.map((h) => h.id);
      if (a.dry_run) return report({ command_id: commandId, command: c.command, by, source, written: changes, decision_log_on: logOn, dry_run: true });

      const line = `${day} (${APPROVERS[by]}): ${c.command} ${changes.map((x) => `${x.id} ${x.from} -> ${x.to}`).join(', ')}. Why: ${c.why} Constraints: ${c.constraints} Gates: ${c.gates}${c.evidence ? ` Evidence: ${c.evidence}` : ''} (${commandId}, ${source})`;
      for (const h of holders) {
        const patch: Record<string, unknown> = { decision_log: logOf(h.fields.decision_log, line) };
        if (changes.some((x) => x.target === h.target)) patch[ARCH_FIELD] = c.new_status;
        await mirror.patchFields(h.kind, h.rowId, patch, 'engine', db);
      }
      if (gid) {
        await db.query(
          `INSERT INTO engine_gleanings (gleaning_id, holder_id, doctrine_status, updated_by) VALUES ($1,$2,$3,$4)
           ON CONFLICT (gleaning_id) DO UPDATE SET doctrine_status = $3, updated_by = $4, updated_at = now()`,
          [gid, logOn[0], c.new_status, by]);
      }
      if (mid) {
        await db.query(`UPDATE engine_milestones SET approval_status = $2, updated_at = now() WHERE milestone_id = $1`, [mid, c.new_status]);
        await db.query(
          `INSERT INTO engine_milestone_history (milestone_id, changed_by, change, from_value, to_value, reason, audit_id) VALUES ($1,$2,'approval_status',$3::jsonb,$4::jsonb,$5,$6)`,
          [mid, by, JSON.stringify(c.expected_status), JSON.stringify(c.new_status), line, a.auditId ?? null]);
      }
      await db.query(
        `INSERT INTO engine_approval_commands (command_id, command, actor, channel, message_ts, source_link, payload, changes, decision_log_on, audit_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
        [commandId, c.command, by, at.channel, at.ts, source, JSON.stringify(c), JSON.stringify(changes), logOn, a.auditId ?? null]);
      await engineEvents.record({ event_type: 'approval_command_applied', subject_id: commandId, lane: String(holders[0]?.fields.lane_tag ?? '') || null, actor: by, source_ref: source, detail: { command: c.command, changes, why: c.why, constraints: c.constraints, gates: c.gates }, dedupe_key: `approval_command:${at.channel}:${at.ts}` }, db);
      return report({ command_id: commandId, command: c.command, by, source, written: changes, decision_log_on: logOn });
    });
  } catch (e) {
    if (e instanceof Abort) return e.refusal;
    throw e;
  }
}

/** What has been approved: every gleaning's doctrine status and the latest commands, narrowed by any target id. */
export async function state(id?: string | null) {
  const want = id?.trim().toUpperCase() || null;
  const gleanings = (await query(`SELECT gleaning_id, holder_id, doctrine_status, updated_by, updated_at FROM engine_gleanings WHERE $1::text IS NULL OR gleaning_id = $1 OR holder_id = $1 ORDER BY updated_at DESC LIMIT 50`, [want])).rows;
  const milestones = (await query(`SELECT milestone_id, approval_status, status FROM engine_milestones WHERE approval_status IS NOT NULL AND ($1::text IS NULL OR milestone_id = $1 OR $1 = ANY(linked_loops))`, [want])).rows;
  const records = (await query(
    `SELECT natural_id AS id, fields->>$2 AS architecture_status FROM engine_loops WHERE fields ? $2 AND ($1::text IS NULL OR natural_id = $1)
     UNION ALL SELECT natural_id, fields->>$2 FROM engine_commercial_cards WHERE fields ? $2 AND ($1::text IS NULL OR natural_id = $1) LIMIT 50`, [want, ARCH_FIELD])).rows;
  const commands = (await query(`SELECT command_id, command, actor, at, source_link, payload, changes FROM engine_approval_commands WHERE $1::text IS NULL OR payload::text LIKE '%' || $1 || '%' ORDER BY at DESC LIMIT 20`, [want])).rows;
  return { ok: true as const, states: STATES, architecture: records, gleanings, milestones, commands, note: 'A record, gleaning or milestone not listed has had no approval command: it is a PROPOSAL.' };
}

/**
 * The approval fields are written only by apply(). Every other door is refused a change to them; a whole-record write
 * that leaves them out keeps what is held.
 */
export function guardFields(held: Record<string, unknown> | null, incoming: Record<string, unknown>, whole: boolean): { ok: true; fields: Record<string, unknown> } | Refusal {
  const cur = held?.[ARCH_FIELD];
  if (ARCH_FIELD in incoming && incoming[ARCH_FIELD] !== cur) return no('use_approval_command', `"${ARCH_FIELD}" is set only by an APPROVE_* command from Jason or Destiny (apply_approval_command).`);
  return { ok: true, fields: whole && cur !== undefined && !(ARCH_FIELD in incoming) ? { ...incoming, [ARCH_FIELD]: cur } : incoming };
}
