/**
 * Guards on an agent's send_nudge (17 Dec 2026, Destiny — INC-BAYS.AGENT-326 follow-up).
 * Genie sent one nudge to Destiny three times (audits 16771 to 16773), two with links to threads that had
 * nothing to do with the ask, and reported only the last. Two rules, held here and not in the prompt:
 *  1. thread_link must point at the thread the ask came from, else `thread_link_not_ask_thread`.
 *  2. The same text to the same person from the same agent within DUPLICATE_WINDOW_MIN is refused
 *     `duplicate_recent_nudge`, naming the audit line, unless `resend: true`.
 * Pure parts are exported for the test; `check` adds the one database read.
 */
import { query } from './pg';

export const DUPLICATE_WINDOW_MIN = 30;
export const DUPLICATE_SIMILARITY = 0.6;

const digits = (ts: string) => ts.replace('.', '');

/** The channel and ts digits a Slack permalink names, or null. */
export function parseLink(link: string): { channel: string; p: string; thread: string | null } | null {
  const m = /\/archives\/([A-Z0-9]+)\/p(\d{10,})(?:\?([^#\s>|]*))?/.exec(link);
  if (!m) return null;
  const t = /(?:^|&)thread_ts=(\d+\.\d+)/.exec(m[3] ?? '');
  return { channel: m[1], p: m[2], thread: t ? t[1] : null };
}

/** null when the link belongs to the ask's thread (or message), else the reason. */
export function linkProblem(link: string | undefined, ask: { channel_id?: unknown; thread_ts?: unknown; message_ts?: unknown } | undefined): string | null {
  if (!link || !link.trim()) return null;
  const parsed = parseLink(link);
  const channel = typeof ask?.channel_id === 'string' ? ask.channel_id : '';
  const thread = typeof ask?.thread_ts === 'string' ? ask.thread_ts : '';
  if (!parsed) return 'thread_link is not a Slack message link';
  if (!channel || !thread) return 'no ask (channel and thread) was given, so thread_link cannot be checked against it; leave thread_link out or pass the ask';
  if (parsed.channel !== channel) return `thread_link is in channel ${parsed.channel}, not the ask's channel ${channel}`;
  const ok = new Set([digits(thread)]);
  if (typeof ask?.message_ts === 'string' && /^\d+\.\d+$/.test(ask.message_ts)) ok.add(digits(ask.message_ts));
  if (ok.has(parsed.p) || (parsed.thread && parsed.thread === thread)) return null;
  return `thread_link points at a different thread (${parsed.p}) than the ask's thread ${thread}`;
}

const tokens = (s: string) =>
  new Set(s.replace(/https?:\/\/\S+/g, ' ').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2));

export function similarity(a: string, b: string): number {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n);
}

const idsOf = (v: unknown): string[] =>
  (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[\s,;]+/) : [])
    .map((s) => (/[UW][A-Z0-9]{6,}/.exec(s) ?? [''])[0]).filter(Boolean);

/** A refusal answer, or null to let the nudge through. */
export async function check(agent: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const ask = (args.ask && typeof args.ask === 'object' ? args.ask : undefined) as Record<string, unknown> | undefined;
  const lp = linkProblem(typeof args.thread_link === 'string' ? args.thread_link : undefined, ask);
  if (lp) {
    return { ok: false, reason: 'thread_link_not_ask_thread', message: `${lp}. Nothing was sent. Resend with the link to the thread you were asked in, or with no thread_link.`, raise: false };
  }
  if (args.resend === true || args.dry_run === true) return null;
  const text = typeof args.text === 'string' ? args.text : typeof args.message === 'string' ? args.message : '';
  const to = new Set(idsOf(args.recipients));
  if (!text || !to.size) return null;
  const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id : null;
  const { rows } = await query<{ id: number; at: string; arguments: Record<string, unknown> }>(
    `SELECT id, at, arguments FROM engine_mcp_writes
      WHERE tool = 'send_nudge' AND outcome = 'applied' AND agent = $1
        AND requester_user_id IS NOT DISTINCT FROM $2
        AND at > now() - ($3 || ' minutes')::interval
      ORDER BY id DESC LIMIT 20`, [agent, requester, String(DUPLICATE_WINDOW_MIN)]);
  for (const r of rows) {
    const a = r.arguments ?? {};
    const prevTo = idsOf(a.recipients);
    if (!prevTo.some((p) => to.has(p))) continue;
    const prevText = typeof a.text === 'string' ? a.text : typeof a.message === 'string' ? a.message : '';
    if (similarity(text, prevText) >= DUPLICATE_SIMILARITY) {
      return { ok: false, reason: 'duplicate_recent_nudge', message: `The same nudge already went to this person (audit ${r.id}, ${r.at}). Nothing was sent. Report that one; pass resend: true only if the person asked for it again.`, audit_id: r.id, raise: false };
    }
  }
  return null;
}
