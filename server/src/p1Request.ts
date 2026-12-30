/**
 * The P1 front door, Phase 1.1 (30 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798069720.559029; gate BG-1798624508568-7MLO).
 *
 * Phase 1 asked builders to send Genie a "P1 REQUEST" with eight fields before working on a covered loop. Graded on
 * 30 Dec (EV-1798617726023-UBA9), four of five uses had no request and nothing noticed. The one that was sent had all
 * eight fields, so the form was not the fault. Now Genie writes the request and the builder says one word:
 *
 *  1. Asked. A builder tells Genie they are starting or reporting work; Genie calls draft_p1_request.
 *  2. Noticed. Every pass reads what landed on a covered loop: an evidence record, a status a builder gave Genie, a Codex
 *     log naming the loop. With no request from that builder on it in RULE.covers_days, one is drafted, marked late.
 *
 * Either way the draft goes in the thread, and the builder's own "confirm" (or Destiny's or Jason's) writes the P1 REQUEST
 * entry on the loop. A confirm records the request. It approves nothing and changes no gate, status, owner or date.
 *
 * Off switch: P1_REQUEST_DRAFTS=off, or dry to work out drafts and post none. `RULE` is the only place its numbers live.
 */
import { randomBytes } from 'node:crypto';
import { query } from './pg';
import { getMeta, setMetaIfAbsent } from './db';
import * as engineEvents from './engineEvents';
import * as friction from './friction';
import * as slack from './slack';
import * as timers from './timers';
import { postAsGenie } from './genieSlack';
import { parseThreadLink, permalink } from './decisionWatch';
import { newestRow, tailOf } from './loopClosure';
import { ADMIN_IDS } from './writeGuards';
import { isFormerBuilder } from './sources';
import { WRITE_TOOLS } from './mcp/writeTools';
import { PEOPLE } from './mcp/northStarTools';

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export const RULE = Object.freeze({
  tick_minutes: 10,
  /** Late drafts are posted Monday to Friday between these hours, UTC. A confirm is read at any time. */
  from_hour_utc: 6,
  to_hour_utc: 17,
  /** Late drafts posted in one pass, and to one builder in one UTC day. */
  per_pass: 3,
  per_builder_day: 2,
  /** One request covers a builder's work on a loop for this many days. */
  covers_days: 7,
  /** A draft nobody answered stops being read after this. */
  answer_days: 7,
  /** Where a loop with no channel thread of its own is asked about (#bha-loop-updates). */
  fallback_channel: 'C0CJUTHBBH8',
});

/** The loops the front door covers: the list Jason approved in EV-1798067051654-8LDJ. A change here is a new spec version. */
export const COVERED: readonly string[] = [
  'LOOP-1793394539473-UMP6', 'LOOP-1797960720112-IXM6', 'LOOP-1793892533234-6KQ1', 'LOOP-1789131492556-0IJL',
  'LOOP-1795457002058-DGQ6', 'LOOP-1791748310785-WFJO', 'LOOP-1796369323296-PY34', 'LOOP-1797363344653-914Q',
];
export const CHANGE_TYPES = ['code_change', 'doctrine_change', 'reporting'] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export interface Fields { loop_id: string; owner: string; change_type: ChangeType; claim: string; evidence_required: string; decision_required: string; due_date: string; source_link: string }
export interface Draft extends Fields { request_id: string; builder: string; late: boolean; trigger: string }
export interface Trigger { ref: string; kind: 'evidence' | 'status' | 'codex'; loop_id: string; builder: string; claim: string; link: string | null; change_type: ChangeType; evidence: string }

export interface Outside {
  post: (channel: string, text: string, threadTs?: string) => Promise<{ ok: true; ts: string } | { ok: false; error: string }>;
  replies: (channel: string, root: string, after: string) => Promise<Array<{ ts: string; user: string; text: string }> | null>;
}

const live: Outside = {
  post: (channel, text, threadTs) => postAsGenie(channel, text, [{ type: 'section', text: { type: 'mrkdwn', text: text.slice(0, 2950) } }], undefined, { guarded: true, ...(threadTs ? { thread_ts: threadTs } : {}) }),
  replies: async (channel, root, after) => {
    for (const token of [undefined, slack.northStarToken() ?? undefined]) {
      if (!token && !slack.slackConfigured()) continue;
      const out: Array<{ ts: string; user: string; text: string }> = [];
      let cursor = '';
      let ok = true;
      for (let page = 0; page < 5; page++) {
        const r = await slack.botCall('conversations.replies', { channel, ts: root, oldest: after, limit: 200, ...(cursor ? { cursor } : {}) }, 'form', token);
        if (!r.ok) { ok = false; break; }
        for (const m of (r.messages as Obj[]) ?? []) if (str(m.user) && !m.bot_id && Number(m.ts) > Number(after)) out.push({ ts: str(m.ts), user: str(m.user), text: str(m.text) });
        cursor = str((r.response_metadata as Obj | undefined)?.next_cursor);
        if (!cursor) break;
      }
      if (ok) return out;
    }
    return null;
  },
};

export const newId = (): string => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `P1R-${Date.now()}-${[...randomBytes(4)].map((b) => abc[b % abc.length]).join('')}`;
};

/* ------------------------------------------------------------ pure */

/** The builder a decision_log entry was written for ("(Genie, per Jegan…)"), else null. Admins are not chased. Pure. */
export function builderOfEntry(entry: string): string | null {
  const m = /^\d{4}-\d{2}-\d{2} \(Genie, per ([A-Za-z]+)/.exec(entry);
  if (!m) return null;
  const name = m[1].toLowerCase();
  const hit = Object.entries(PEOPLE).find(([, full]) => { const f = full.split(' ')[0].toLowerCase(); return name === f || (f.length >= 4 && name.startsWith(f)); });
  return hit && !ADMIN_IDS.includes(hit[0]) && !isFormerBuilder(hit[0]) ? hit[0] : null;
}

/** What an entry says, without its date and author. Pure. */
export const entryClaim = (entry: string): string => clip(entry.replace(/^\d{4}-\d{2}-\d{2} \([^)]*\):?\s*/, '').replace(/\s+/g, ' ').trim(), 300);

export type Answer = { kind: 'confirm'; note: string } | { kind: 'skip'; note: string } | null;

/**
 * A reply read against one draft. Only a message that opens with "confirm" or "skip" counts, so a yes to something else
 * in a busy thread records nothing. With two drafts open in a thread the reply must name which. Pure.
 */
export function readAnswer(text: string, requestId: string, only: boolean): Answer {
  const t = text.replace(/<@[A-Z0-9]+(\|[^>]*)?>/g, ' ').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
  const m = /^(confirm|confirmed|skip)\b(?:[\s:,.-]+([A-Z0-9]{4})\b(?=$|[\s:,.-]))?[\s:,.-]*(.*)$/i.exec(t);
  if (!m) return null;
  const tail = tailOf(requestId).toUpperCase();
  const named = (m[2] ?? '').toUpperCase();
  if (named !== tail && !only) return null;
  const note = clip((named && named !== tail ? `${m[2]} ${m[3]}` : m[3]).trim(), 400);
  return { kind: m[1].toLowerCase() === 'skip' ? 'skip' : 'confirm', note };
}

const loopUrl = (id: string): string => `${(process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/+$/, '')}/open-loops/${id}`;
const who = (id: string): string => (/^[UW][A-Z0-9]{6,}$/.test(id) ? PEOPLE[id] ?? `<@${id}>` : id);

/** What the builder reads. Pure. */
export function draftText(d: Draft): string {
  const tail = tailOf(d.request_id);
  return [
    `<@${d.builder}> I wrote the P1 request for <${loopUrl(d.loop_id)}|${tailOf(d.loop_id)}> ${d.late ? 'from the update that just landed on it, because it had no request' : 'from your message'}. Is this right?`,
    `• *What is true:* ${d.claim}`,
    `• *Type:* ${d.change_type.replace('_', ' ')}`,
    `• *Proof owed:* ${d.evidence_required}`,
    `• *Decision needed:* ${d.decision_required}`,
    `• *Due:* ${d.due_date}`,
    `Reply *confirm ${tail}* and I will log it. If something is wrong, put the correction after it (*confirm ${tail}, due 8 Jan*). *skip ${tail}* if it needs no request.`,
  ].join('\n');
}

/** The entry a confirm writes on the loop, in the spec's own format (EV-1798067051654-8LDJ, 2c). Pure. */
export function entryText(d: Draft, by: string, link: string, note: string, day: string): string {
  return `${day} (Genie, for ${who(d.builder)}): P1 REQUEST ${d.request_id}${d.late ? ', LATE (the work landed first)' : ''}. owner: ${who(d.owner)} | change_type: ${d.change_type} | claim: ${d.claim} | evidence_required: ${d.evidence_required} | decision_required: ${d.decision_required} | due: ${d.due_date} | source: ${d.source_link}. Confirmed by ${who(by)}: ${link}${note ? `. Correction, in their words: "${note}"` : ''}`;
}

/** Counts for the grading: a request before the work, late, or never answered. Pure. */
export function score(rows: ReadonlyArray<{ late: boolean; state: string }>): { total: number; confirmed: number; before_the_work: number; late: number; waiting: number; skipped: number; unanswered: number } {
  const c = (f: (r: { late: boolean; state: string }) => boolean) => rows.filter(f).length;
  return {
    total: rows.length,
    confirmed: c((r) => r.state === 'confirmed'),
    before_the_work: c((r) => r.state === 'confirmed' && !r.late),
    late: c((r) => r.late),
    waiting: c((r) => r.state === 'open'),
    skipped: c((r) => r.state === 'skipped'),
    unanswered: c((r) => r.state === 'expired'),
  };
}

export const mode = (): 'on' | 'off' | 'dry' => {
  const v = (process.env.P1_REQUEST_DRAFTS ?? '').trim().toLowerCase();
  return /^(off|false|0|no)$/.test(v) ? 'off' : v === 'dry' ? 'dry' : 'on';
};

/* ------------------------------------------------------------ drafting */

const statusOf = (f: Obj): string => str(f.Status);
const ownerOf = (f: Obj): string => str(f['Assignee Slack User ID']).trim() || str(f.working_builder).trim();

/** Whether this builder already has a request on this loop inside the window: a draft in any state, or a hand-written one. */
async function covered(loopId: string, builder: string, fields: Obj, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - RULE.covers_days * 86_400_000);
  const r = await query(`SELECT 1 FROM engine_p1_requests WHERE loop_id = $1 AND builder_id = $2 AND state <> 'not_posted' AND created_at > $3 LIMIT 1`, [loopId, builder, since.toISOString()]);
  if (r.rows.length) return true;
  const log = Array.isArray(fields.decision_log) ? (fields.decision_log as unknown[]).map(str) : [];
  const first = (PEOPLE[builder] ?? '').split(' ')[0];
  return !!first && log.some((e) => /\bP1 REQUEST\b/.test(e) && e.slice(0, 10) >= since.toISOString().slice(0, 10) && new RegExp(`\\((?:Genie|Claude), (?:for|per) ${first}|owner: ${first}`, 'i').test(e));
}

export interface AskInput { loop_id: string; builder: string; change_type: ChangeType; claim: string; evidence_required: string; decision_required: string; due_date?: string; source_link: string; late?: boolean; trigger?: string }
export interface Drafted { ok: boolean; posted: boolean; reason?: string; message: string; request?: Draft; link?: string }

/** Stores a draft and puts it to the builder in the thread. */
export async function draft(i: AskInput, o: { dry?: boolean; out?: Outside; now?: Date } = {}): Promise<Drafted> {
  const out = o.out ?? live;
  const now = o.now ?? new Date();
  const no = (reason: string, message: string): Drafted => ({ ok: false, posted: false, reason, message: `${message} Nothing was posted.` });
  if (!COVERED.includes(i.loop_id)) return no('not_covered', `${i.loop_id} is not one of the front door's loops: ${COVERED.map(tailOf).join(', ')}. It needs no P1 request.`);
  if (!/^[UW][A-Z0-9]{6,}$/.test(i.builder) || isFormerBuilder(i.builder)) return no('no_builder', 'builder_user_id must be the Slack id of a current builder.');
  if (!(CHANGE_TYPES as readonly string[]).includes(i.change_type)) return no('bad_change_type', `change_type is one of ${CHANGE_TYPES.join(', ')}.`);
  const row = await newestRow(i.loop_id);
  if (!row) return no('not_found', `${i.loop_id} is not held.`);
  const f = (row.fields ?? {}) as Obj;
  if (/^closed$/i.test(statusOf(f))) return no('closed', `${i.loop_id} is Closed.`);
  const missing = (['claim', 'evidence_required', 'decision_required', 'source_link'] as const).filter((k) => !str(i[k]).trim());
  if (missing.length) return no('incomplete', `The draft lacks ${missing.join(', ')}. Ask the builder for exactly that, or take it from the loop.`);
  const at = parseThreadLink(i.source_link);
  const src = at && !at.channel.startsWith('D') ? at : null;
  if (!i.late && !src) return no('bad_source', 'source_link must be the Slack link of the channel message the request came from.');
  if (await covered(i.loop_id, i.builder, f, now)) return no('already_requested', `${who(i.builder)} already has a P1 request on ${tailOf(i.loop_id)} from the last ${RULE.covers_days} days.`);
  const d: Draft = {
    request_id: newId(), loop_id: i.loop_id, builder: i.builder, owner: ownerOf(f) || 'not set', change_type: i.change_type,
    claim: clip(i.claim.replace(/\s+/g, ' ').trim(), 400), evidence_required: clip(i.evidence_required.trim(), 300), decision_required: clip(i.decision_required.trim(), 200),
    due_date: clip(str(i.due_date).trim() || str(f['Due Date']).trim() || 'not set on the loop', 80), source_link: i.source_link.trim(), late: i.late === true, trigger: i.trigger ?? 'asked',
  };
  const text = draftText(d);
  if (o.dry) return { ok: true, posted: false, reason: 'dry_run', message: text, request: d };
  // Claimed before the post, so two passes never both ask. One open draft per builder and loop, held by a unique index.
  const claim = await query(
    `INSERT INTO engine_p1_requests (request_id, loop_id, builder_id, late, trigger_ref, draft, state) VALUES ($1,$2,$3,$4,$5,$6::jsonb,'posting') ON CONFLICT DO NOTHING RETURNING request_id`,
    [d.request_id, d.loop_id, d.builder, d.late, d.trigger, JSON.stringify(d)],
  );
  if (!claim.rows.length) return no('already_requested', `A P1 request for ${tailOf(i.loop_id)} is already waiting on ${who(i.builder)}, or this update was already drafted.`);
  const loopSrc = parseThreadLink(str(f['Source Link']));
  const thread = src ?? (loopSrc && !loopSrc.channel.startsWith('D') ? loopSrc : null);
  let channel = thread?.channel ?? RULE.fallback_channel;
  let root = thread?.ts;
  let p = await out.post(channel, text, root);
  if (!p.ok && thread) { channel = RULE.fallback_channel; root = undefined; p = await out.post(channel, text); }
  if (!p.ok) {
    await query(`DELETE FROM engine_p1_requests WHERE request_id = $1 AND state = 'posting'`, [d.request_id]);
    return no('post_refused', `Slack refused the draft: ${p.error}.`);
  }
  await query(`UPDATE engine_p1_requests SET state = 'open', channel = $2, root_ts = $3, post_ts = $4, seen_ts = $4 WHERE request_id = $1`, [d.request_id, channel, root ?? p.ts, p.ts]);
  await engineEvents.record({ event_type: 'p1_request_drafted', subject_id: d.request_id, lane: str(f.lane_tag) || 'GENIE', actor: 'p1-request', source_ref: permalink(channel, p.ts), detail: { loop_id: d.loop_id, builder: d.builder, late: d.late, trigger: d.trigger }, dedupe_key: `p1r:${d.request_id}` });
  return { ok: true, posted: true, message: `${d.request_id} was put to ${who(d.builder)}. It is on the loop once they reply "confirm ${tailOf(d.request_id)}".`, request: d, link: permalink(channel, p.ts) };
}

/* ------------------------------------------------------------ noticing */

/** Work that landed on a covered loop since `since`, from a builder. Oldest first. */
export async function landed(since: string): Promise<Trigger[]> {
  const out: Trigger[] = [];
  const ev = await query<{ evidence_id: string; loop_id: string; author_id: string; proves: string; source_ref: string | null }>(
    `SELECT evidence_id, loop_id, author_id, proves, source_ref FROM engine_evidence WHERE saved_at >= $1 AND test = false AND loop_id = ANY($2) ORDER BY saved_at`,
    [since, COVERED],
  );
  for (const e of ev.rows) out.push({ ref: e.evidence_id, kind: 'evidence', loop_id: e.loop_id, builder: e.author_id, claim: clip(e.proves, 300), link: e.source_ref, change_type: 'reporting', evidence: `${e.evidence_id}, already on record` });
  // An entry carries a day and no time, so only days after the first one are read: nothing from before the start is asked about.
  const day = since.slice(0, 10);
  for (const id of COVERED) {
    const row = await newestRow(id);
    const log = row && Array.isArray((row.fields as Obj)?.decision_log) ? ((row.fields as Obj).decision_log as unknown[]).map(str) : [];
    for (const e of log) {
      const b = e.slice(0, 10) > day && !/\bP1 REQUEST\b/.test(e) ? builderOfEntry(e) : null;
      if (!b) continue;
      const link = /https:\/\/[a-z0-9.-]*slack\.com\/archives\/[A-Z0-9]+\/p\d{16}[^\s)"]*/.exec(e)?.[0] ?? null;
      out.push({ ref: `${id}:${e.slice(0, 10)}:${b}`, kind: 'status', loop_id: id, builder: b, claim: entryClaim(e), link, change_type: 'reporting', evidence: 'one EV record showing this, or "unknown" where nothing was measured' });
    }
  }
  const cx = await query<{ ref: string; b: string; d: string; t: string }>(
    `SELECT natural_id AS ref, fields->>'Builder User ID' AS b, coalesce(fields->>'Session Description', '') AS d, concat_ws(' ', fields->>'Session Description', fields->>'Summary', fields->>'Transcript') AS t
       FROM engine_codex_submissions WHERE created_time >= $1 ORDER BY created_time`,
    [since],
  );
  for (const c of cx.rows) {
    for (const id of COVERED) {
      if (c.b && c.t?.includes(id)) out.push({ ref: `${c.ref}:${tailOf(id)}`, kind: 'codex', loop_id: id, builder: c.b, claim: clip(`Work reported in the log "${clip(c.d, 200)}"`, 300), link: null, change_type: 'reporting', evidence: 'the EV record or commit the log rests on' });
    }
  }
  return out.filter((t) => /^[UW][A-Z0-9]{6,}$/.test(t.builder ?? '') && !ADMIN_IDS.includes(t.builder) && !isFormerBuilder(t.builder));
}

/** One pass over what landed. Posts at most RULE.per_pass late drafts. */
export async function notice(now = new Date(), o: { out?: Outside; dry?: boolean } = {}): Promise<{ looked_at: number; drafted: string[]; would_draft: string[]; problems: string[]; held: number }> {
  const res = { looked_at: 0, drafted: [] as string[], would_draft: [] as string[], problems: [] as string[], held: 0 };
  const dry = o.dry === true || mode() === 'dry';
  const start = dry ? (await getMeta('p1_request.since')) ?? now.toISOString() : await setMetaIfAbsent('p1_request.since', now.toISOString());
  const window = new Date(now.getTime() - 2 * 86_400_000).toISOString();
  const triggers = await landed(start > window ? start : window);
  res.looked_at = triggers.length;
  const today = now.toISOString().slice(0, 10);
  const asked = await query<{ builder_id: string; n: string }>(`SELECT builder_id, count(*)::text AS n FROM engine_p1_requests WHERE late AND state <> 'not_posted' AND created_at >= $1 GROUP BY 1`, [`${today}T00:00:00Z`]);
  const perDay = new Map(asked.rows.map((r) => [r.builder_id, Number(r.n)]));
  const seen = new Set<string>();
  for (const t of triggers) {
    const key = `${t.loop_id}:${t.builder}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (res.drafted.length + res.would_draft.length >= RULE.per_pass || (perDay.get(t.builder) ?? 0) >= RULE.per_builder_day) { res.held += 1; continue; }
    const r = await draft({ loop_id: t.loop_id, builder: t.builder, change_type: t.change_type, claim: t.claim, evidence_required: t.evidence, decision_required: 'no', source_link: t.link ?? loopUrl(t.loop_id), late: true, trigger: t.ref }, { dry, out: o.out, now });
    if (r.posted || (r.ok && dry)) { (dry ? res.would_draft : res.drafted).push(`${tailOf(t.loop_id)} ${who(t.builder)} (${t.ref})`); perDay.set(t.builder, (perDay.get(t.builder) ?? 0) + 1); }
    else if (!['already_requested', 'closed'].includes(r.reason ?? '')) res.problems.push(`${t.ref}: ${r.message}`);
  }
  return res;
}

/* ------------------------------------------------------------ answers */

interface Row { request_id: string; loop_id: string; builder_id: string; draft: Draft; channel: string; root_ts: string; post_ts: string; seen_ts: string; unread: boolean }

/** Reads the answers to open drafts, and writes the request onto the loop on a confirm. */
export async function readAnswers(o: { out?: Outside; now?: Date } = {}): Promise<{ confirmed: string[]; skipped: string[]; failed: string[]; expired: number }> {
  const out = o.out ?? live;
  const now = o.now ?? new Date();
  const res = { confirmed: [] as string[], skipped: [] as string[], failed: [] as string[], expired: 0 };
  // A process that died mid-post or mid-write leaves its row behind: a draft nobody saw is let go, an answer is read again.
  const stuck = new Date(now.getTime() - 10 * 60_000).toISOString();
  await query(`UPDATE engine_p1_requests SET state = 'not_posted', trigger_ref = trigger_ref || ':' || request_id WHERE state = 'posting' AND created_at < $1`, [stuck]);
  await query(`UPDATE engine_p1_requests SET state = 'open', seen_ts = post_ts WHERE state = 'logging' AND answered_at < $1`, [stuck]);
  const old = await query(`UPDATE engine_p1_requests SET state = 'expired' WHERE state = 'open' AND created_at < $1 RETURNING request_id`, [new Date(now.getTime() - RULE.answer_days * 86_400_000).toISOString()]);
  res.expired = old.rows.length;
  const open = (await query<Row>(`SELECT request_id, loop_id, builder_id, draft, channel, root_ts, post_ts, seen_ts, unread FROM engine_p1_requests WHERE state = 'open' ORDER BY created_at`)).rows;
  for (const q of open) {
    const msgs = await out.replies(q.channel, q.root_ts, q.seen_ts);
    if (msgs === null) {
      if (!q.unread) { console.error(`[p1-request] the thread of ${q.request_id} could not be read, so an answer there is not seen`); await query(`UPDATE engine_p1_requests SET unread = true WHERE request_id = $1`, [q.request_id]); }
      continue;
    }
    const only = open.filter((x) => x.channel === q.channel && x.root_ts === q.root_ts).length === 1;
    for (const m of msgs.sort((a, b) => Number(a.ts) - Number(b.ts))) {
      if (m.user !== q.builder_id && !ADMIN_IDS.includes(m.user)) continue;
      const a = readAnswer(m.text, q.request_id, only);
      if (!a) continue;
      const link = permalink(q.channel, m.ts);
      const took = await query(`UPDATE engine_p1_requests SET state = $2, answered_by = $3, answered_at = $4, answer_link = $5, answer_note = $6, seen_ts = $7 WHERE request_id = $1 AND state = 'open' RETURNING request_id`, [q.request_id, a.kind === 'skip' ? 'skipped' : 'logging', m.user, new Date(Number(m.ts) * 1000).toISOString(), link, a.note || null, m.ts]);
      if (!took.rows.length) break;
      if (a.kind === 'skip') {
        await engineEvents.record({ event_type: 'p1_request_skipped', subject_id: q.request_id, actor: m.user, source_ref: link, detail: { loop_id: q.loop_id, note: a.note }, dedupe_key: `p1rs:${q.request_id}` });
        await out.post(q.channel, `Skipped. ${tailOf(q.loop_id)} has no P1 request for this, and the grading will say so.`, q.root_ts);
        res.skipped.push(q.request_id);
        break;
      }
      const w = await log(q, m.user, link, a.note, now);
      // A write that did not land is asked for again: the draft goes back to open and the thread says why.
      await query(`UPDATE engine_p1_requests SET state = $2, audit_id = $3, error = $4 WHERE request_id = $1`, [q.request_id, w.ok ? 'confirmed' : 'open', w.audit_id ?? null, w.ok ? null : clip(w.message, 500)]);
      if (w.ok) await engineEvents.record({ event_type: 'p1_request_confirmed', subject_id: q.request_id, actor: m.user, source_ref: link, detail: { loop_id: q.loop_id, builder: q.builder_id, late: q.draft.late, audit_id: w.audit_id ?? null }, dedupe_key: `p1rc:${q.request_id}` });
      const said = await out.post(q.channel, w.ok ? `Logged on <${loopUrl(q.loop_id)}|${tailOf(q.loop_id)}> as ${q.request_id} (audit ${String(w.audit_id)}).${a.note ? ' Your correction is on it in your words.' : ''}` : `<@${m.user}> I could not log it: ${clip(w.message, 300)} Reply *confirm ${tailOf(q.request_id)}* to try again.`, q.root_ts);
      if (!said.ok) console.error(`[p1-request] the outcome of ${q.request_id} was not posted: ${said.error}`);
      (w.ok ? res.confirmed : res.failed).push(q.request_id);
      break;
    }
  }
  return res;
}

/** The entry, through update_record's own handler. A builder who may not change the loop has it logged under its owner. */
async function log(q: Row, by: string, link: string, note: string, now: Date): Promise<{ ok: boolean; message: string; audit_id?: number }> {
  const tool = WRITE_TOOLS.find((t) => t.name === 'update_record');
  if (!tool) return { ok: false, message: 'update_record is not available in this process.' };
  const entry = entryText(q.draft, by, link, note, now.toISOString().slice(0, 10));
  let last = 'the write was refused';
  for (const requester of [...new Set([by, q.draft.owner])].filter((x) => /^[UW][A-Z0-9]{6,}$/.test(x))) {
    try {
      const a = (await tool.handler({ kind: 'loops', natural_id: q.loop_id, requester_user_id: requester, append: { decision_log: entry } }, { access: 'write' } as Parameters<typeof tool.handler>[1])) as Obj;
      if (a.ok === true && a.written !== false) return { ok: true, message: 'logged', audit_id: Number(a.audit_id) || undefined };
      last = str(a.message ?? a.reason ?? last);
      if (a.reason !== 'not_permitted') break;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      if (!/not_permitted|permission/i.test(last)) break;
    }
  }
  return { ok: false, message: last };
}

/* ------------------------------------------------------------ friction on a refusal */

/**
 * A write of Genie's that is refused on a covered loop leaves its own friction event, with the reason the dashboard gave
 * (30 Dec 2026: audit 20821 left none, and Genie told the thread no reason was given). Never throws.
 */
export async function noteRefusal(agent: string | null | undefined, tool: string, args: Obj, reason: string, message: string): Promise<string | null> {
  if (agent !== 'genie' || args.dry_run === true || !['update_record', 'update_records', 'archive_record', 'save_evidence', 'draft_p1_request'].includes(tool)) return null;
  const said = [args.natural_id, args.id, args.loop_id, ...(Array.isArray(args.natural_ids) ? args.natural_ids : [])].map(str);
  const loop = COVERED.find((id) => said.includes(id));
  if (!loop) return null;
  try {
    const again = await query(`SELECT 1 FROM engine_friction_events WHERE loop_id = $1 AND rule_applied = $2 AND created_at > now() - interval '30 minutes' LIMIT 1`, [loop, clip(`${tool}: ${reason}`, 600)]);
    if (again.rows.length) return null;
  } catch { return null; }
  return friction.recordQuietly({ kind: 'harness_block', agent: 'genie', what_failed: `${tool} on ${loop} was refused (${reason}): ${clip(message, 900)}`, rule_applied: `${tool}: ${reason}`, suggested_correction: 'Correct exactly what the refusal names and send it once more. Tell the thread the reason the refusal gave.', subject_id: loop, loop_id: loop });
}

/* ------------------------------------------------------------ read and timer */

/** What read_p1_requests answers. */
export async function read(o: { loop_id?: string; builder?: string; since?: string; limit?: number } = {}): Promise<Obj> {
  const p: unknown[] = [];
  const w: string[] = [`state NOT IN ('posting', 'not_posted')`];
  for (const [col, v, op] of [['loop_id', o.loop_id, '='], ['builder_id', o.builder, '='], ['created_at', o.since, '>=']] as const) if (v) { p.push(v); w.push(`${col} ${op} $${p.length}`); }
  const rows = (await query<Obj & { late: boolean; state: string; builder_id: string }>(`SELECT request_id, loop_id, builder_id, late, trigger_ref, state, draft, created_at, answered_by, answered_at, answer_link, answer_note, audit_id, error, channel, post_ts FROM engine_p1_requests WHERE ${w.join(' AND ')} ORDER BY created_at DESC`, p)).rows;
  const by: Record<string, unknown> = {};
  for (const b of new Set(rows.map((r) => r.builder_id))) by[who(b)] = score(rows.filter((r) => r.builder_id === b));
  const limit = Math.min(Math.max(Math.floor(Number(o.limit) || 20), 1), 100);
  return {
    ok: true, mode: mode(), covered_loops: COVERED, watching_since: await getMeta('p1_request.since'),
    counts: score(rows), by_builder: by, returned: Math.min(rows.length, limit),
    requests: rows.slice(0, limit).map(({ channel, post_ts, ...r }) => ({ ...r, link: channel && post_ts ? permalink(str(channel), str(post_ts)) : null })),
    note: 'before_the_work counts confirmed requests a builder opened first; late means the work landed with no request and Genie drafted one. A request typed by hand before 30 Dec 2026 is only on its loop. A deploy or a pull request alone is not noticed.',
  };
}

export function startSweeping(): void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    timers.beat('p1 requests');
    try {
      const a = await readAnswers();
      if (a.confirmed.length || a.skipped.length || a.failed.length) console.log(`[p1-request] confirmed ${a.confirmed.length}, skipped ${a.skipped.length}, not logged ${a.failed.length}`);
      const now = new Date();
      if (mode() !== 'off' && ![0, 6].includes(now.getUTCDay()) && now.getUTCHours() >= RULE.from_hour_utc && now.getUTCHours() < RULE.to_hour_utc) {
        const n = await notice(now);
        if (n.drafted.length || n.would_draft.length) console.log(`[p1-request] late drafts: ${[...n.drafted, ...n.would_draft.map((x) => `${x} (dry)`)].join(', ')}`);
        if (n.problems.length) console.error(`[p1-request] not drafted: ${n.problems.join(' | ')}`);
      }
    } catch (e) {
      console.error(`[p1-request] pass failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 200_000).unref?.();
  timers.every(() => void tick(), RULE.tick_minutes * 60_000).unref?.();
}
