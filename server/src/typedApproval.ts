/**
 * Approving a Genie card by typed message, RECORD ONLY (24 Dec 2026, LOOP-1797623981983-3H8B; Jason in C0ASMPYQLG3
 * 1797703057.243389: "Pattern for APPROVE GAP-...", required fields North Star, Problem, Alternative, Full why;
 * Genie's draft in 1797703190.179159: step 1 records and applies nothing).
 *
 * Destiny or Jason reply in the card's own thread:
 *
 *   APPROVE GAP-1798105412244-WL7C
 *   North Star: ...
 *   Problem: ...
 *   Alternative rejected: ...
 *   Full why: ...
 *
 * or "DENY GAP-...". It is checked, kept as one engine event and answered in the thread. NOTHING HERE DECIDES A
 * REQUEST: this file never calls genieApprovals.decide and never writes engine_genie_approvals, so the card stays the
 * only way to approve. Making it decide is step 2 and is Destiny's call.
 */
import { query } from './pg';
import * as slack from './slack';
import * as timers from './timers';
import * as engineEvents from './engineEvents';
import { APPROVERS, MIN_WHY } from './genieApprovals';
import { parseWhy } from './buildGate';
import { postAsGenie, readThreadAsGenie } from './genieSlack';

type Row = Record<string, unknown>;

export const EVENT_RECORDED = 'typed_approval_recorded';
export const EVENT_REFUSED = 'typed_approval_refused';

const FIELD_NAMES: Record<string, string> = { north_star: 'North Star', problem: 'Problem', alternative_rejected: 'Alternative rejected', full_why: 'Full why' };
const FULL_WHY = /^\s*full why\s*[:\-]\s*/i;
const ANY_LABEL = /^\s*(north[ -]?star|problem|alternative|full why|pieces|lanes|used[ -]in|upside|revenue path)\b[^:\n]{0,40}[:\-]/i;

export interface Typed {
  decision: 'approve' | 'deny';
  id: string;
  north_star: string;
  problem: string;
  alternative_rejected: string;
  full_why: string;
  missing: string[];
}

/** A message that is a typed decision, or null. It must open with APPROVE or DENY and a request id. Pure. */
export function parse(text: string): Typed | null {
  const clean = String(text ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/^(\s*<@[A-Z0-9]+(\|[^>]*)?>[\s,:]*)+/, '').replace(/[*`]/g, '');
  const m = /^\s*(approved?|deny|denied)\b[\s:,.\-–—]*(GAP-\d{10,}-[A-Z0-9]{4})\b[ \t:,.\-–—]*([\s\S]*)$/i.exec(clean);
  if (!m) return null;
  const decision = /^approv/i.test(m[1]) ? 'approve' as const : 'deny' as const;
  // A quoted or bulleted label is still a label.
  const body = m[3].split(/\r?\n/).map((l) => l.replace(/^\s*(?:[>•▪◦]|-(?=\s))\s*/, '')).join('\n');
  const { why, missing } = parseWhy(body);
  const lines = body.split('\n');
  const at = lines.findIndex((l) => FULL_WHY.test(l));
  let full = '';
  if (at >= 0) {
    const end = lines.findIndex((l, i) => i > at && ANY_LABEL.test(l));
    full = [lines[at].replace(FULL_WHY, ''), ...lines.slice(at + 1, end < 0 ? undefined : end)].join('\n').trim();
  }
  const gone = decision === 'approve' ? [...missing.map((k) => FIELD_NAMES[k] ?? k), ...(full.length < MIN_WHY ? [FIELD_NAMES.full_why] : [])] : [];
  return { decision, id: m[2].toUpperCase(), north_star: why?.north_star ?? '', problem: why?.problem ?? '', alternative_rejected: why?.alternative_rejected ?? '', full_why: full.slice(0, 3000), missing: gone };
}

/** What would happen to this message. The first valid one wins; every later one is a named refusal. Pure. */
export function judge(t: Typed, who: string, row: Row | null, ctx: { inThread: boolean; earlier: { by: string; decision: string } | null; now?: number }): { ok: boolean; reason: string; message: string } {
  const no = (reason: string, message: string) => ({ ok: false, reason, message });
  if (!APPROVERS.has(who)) return no('not_permitted', 'Only Destiny or Jason can approve or deny a request.');
  if (!row) return no('not_found', 'No request has that id.');
  if (!ctx.inThread) return no('wrong_thread', 'That request belongs to another thread. Reply under its own card.');
  if (row.status !== 'pending') return no('already_decided', `That request is already ${String(row.status)}.`);
  if (new Date(String(row.expires_at)).getTime() <= (ctx.now ?? Date.now())) return no('expired', 'That request is over 24 hours old and has expired. Ask Genie again.');
  if (ctx.earlier) return no('already_typed', `<@${ctx.earlier.by}> already typed ${ctx.earlier.decision.toUpperCase()} for that request, and the first one stands.`);
  if (t.missing.length) return no('fields_missing', `It needs ${t.missing.join(', ')}, each on its own labelled line. Post the whole message again.`);
  return { ok: true, reason: 'recorded', message: '' };
}

export function replyText(t: Typed, v: { ok: boolean; message: string }): string {
  if (!v.ok) return `Your typed ${t.decision === 'approve' ? 'approval' : 'denial'} of \`${t.id}\` was not recorded. ${v.message} Nothing was run.`;
  return `Recorded your typed ${t.decision === 'approve' ? 'approval' : 'denial'} of \`${t.id}\`${t.decision === 'approve' ? ', with your reason' : ''}. Typed messages are only recorded for now, so nothing has run and the request is still waiting. Press ${t.decision === 'approve' ? 'Approve' : 'Deny'} on the card to decide it.`;
}

async function readThread(channel: string, ts: string, oldest: string): Promise<{ ok: true; messages: Row[] } | { ok: false; error: string }> {
  const bays = await slack.botCall('conversations.replies', { channel, ts, oldest, limit: 200 }, 'form');
  if (bays.ok && Array.isArray(bays.messages)) return { ok: true, messages: bays.messages as Row[] };
  const genie = await readThreadAsGenie(channel, ts);
  return genie.ok ? { ok: true, messages: genie.messages as Row[] } : { ok: false, error: `Bays: ${String(bays.error)}; ${genie.error}` };
}

export interface Deps {
  read: typeof readThread;
  post: (channel: string, thread: string, text: string) => Promise<{ ok: boolean; error?: string }>;
}

const live: Deps = {
  read: readThread,
  post: async (channel, thread, text) => {
    const g = await postAsGenie(channel, text, [{ type: 'section', text: { type: 'mrkdwn', text } }], undefined, { thread_ts: thread, guarded: true });
    if (g.ok) return { ok: true };
    const b = await slack.botCall('chat.postMessage', { channel, thread_ts: thread, text });
    return b.ok ? { ok: true } : { ok: false, error: `${g.error}; Bays: ${String(b.error)}` };
  },
};

/** One pass over the threads of requests asked for in the last 24 hours. Records and answers; decides nothing. */
export async function sweep(deps: Deps = live): Promise<{ recorded: number; refused: number; unread: number }> {
  const out = { recorded: 0, refused: 0, unread: 0 };
  const threads = (await query<{ channel_id: string; thread: string; oldest: string }>(
    `SELECT channel_id, coalesce(thread_ts, card_ts) AS thread, min(card_ts) AS oldest FROM engine_genie_approvals
      WHERE card_ts IS NOT NULL AND channel_id ~ '^[CDG][A-Z0-9]+$' AND created_at > now() - interval '24 hours'
      GROUP BY 1, 2 HAVING bool_or(status = 'pending') ORDER BY max(created_at) DESC LIMIT 15`)).rows;
  for (const th of threads) {
    const got = await deps.read(th.channel_id, th.thread, th.oldest);
    if (!got.ok) {
      out.unread++;
      console.error(`[typed-approval] thread ${th.channel_id} ${th.thread} could not be read: ${got.error}`);
      continue;
    }
    const msgs = got.messages.filter((m) => typeof m.ts === 'string' && Number(m.ts) > Number(th.oldest) && !m.bot_id && typeof m.user === 'string').sort((a, b) => Number(a.ts) - Number(b.ts));
    for (const m of msgs) {
      const t = parse(String(m.text ?? ''));
      if (!t) continue;
      const who = String(m.user);
      const key = `typed_approval:${th.channel_id}:${String(m.ts)}`;
      if ((await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [key])).rows.length) continue;
      const row = (await query<Row>(`SELECT id, status, expires_at, channel_id, thread_ts, card_ts FROM engine_genie_approvals WHERE id = $1`, [t.id])).rows[0] ?? null;
      const first = (await query<{ actor: string; d: string }>(`SELECT actor, detail->>'decision' AS d FROM engine_events WHERE subject_id = $1 AND event_type = $2 ORDER BY id LIMIT 1`, [t.id, EVENT_RECORDED])).rows[0];
      const inThread = !!row && row.channel_id === th.channel_id && String(row.thread_ts ?? row.card_ts) === th.thread;
      const v = judge(t, who, row, { inThread, earlier: first ? { by: first.actor, decision: first.d } : null });
      const saved = await engineEvents.record({
        event_type: v.ok ? EVENT_RECORDED : EVENT_REFUSED, subject_id: t.id, lane: 'GENIE', actor: who, dedupe_key: key,
        source_ref: `https://bayshorizonnetwork.slack.com/archives/${th.channel_id}/p${String(m.ts).replace('.', '')}`,
        detail: { ...t, reason: v.reason, applied: false, note: 'Recorded only. Nothing was decided or run from this message.' },
      });
      // Another instance got there first: it answers, this one does not.
      if (!saved.recorded) continue;
      if (v.ok) out.recorded++; else out.refused++;
      const said = await deps.post(th.channel_id, th.thread, replyText(t, v));
      if (!said.ok) {
        console.error(`[typed-approval] ${t.id}: the answer was not posted: ${said.error}`);
        await engineEvents.record({ event_type: 'typed_approval_reply_failed', subject_id: t.id, lane: 'GENIE', actor: 'dashboard', dedupe_key: `${key}:reply`, detail: { error: said.error ?? null, message_ts: m.ts } });
      }
    }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
export function startSweeping(): void {
  if (timer) return;
  timer = timers.every(() => {
    timers.beat('typed approvals');
    sweep().catch((e) => console.error(`[typed-approval] sweep failed: ${e instanceof Error ? e.message : String(e)}`));
  }, 2 * 60_000);
  timer.unref();
}
