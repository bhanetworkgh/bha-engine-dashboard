/**
 * Genie's evidence entries (28 Dec 2026, Jason in C0ASMPYQLG3 1798467966.813809, proposal RE-2 on
 * LOOP-1798464092199-8CVV, after Genie was refused Jegan's CAD link on FKFO, audit 22582).
 *
 * When a builder posts evidence and asks Genie to log it on a loop Genie stewards or checks, Genie appends the link,
 * its readback and its CLOSE/DEFER view. Every rule is held here, from the records and from Slack, never from what the
 * agent says about who asked:
 *   - the loop carries `Genie Role` (genieRole.ts), is not Closed and is not a protected record;
 *   - Slack is read for the message linked: a person posted it (not a bot), they are an active builder, it tags Genie,
 *     asks for it to be logged, and carries the evidence itself (the link or the file);
 *   - the message belongs to the loop: it or its thread's root names the loop, or the thread is the loop's own.
 * The write adds to `decision_log` and `Evidence Links` and nothing else, so it cannot move an owner, a date or a
 * status. Each line is headed "(engine, Genie evidence)", which no decision or sign-off parser reads as Jason's or
 * Destiny's, and Genie's words cannot state a proof type.
 */
import { ROLE_FIELD, roleOf } from './genieRole';
import * as slack from './slack';
import { parseLink } from './chargeGate';
import { protectedReason } from './protectedRecords';
import { NAMES } from './intentCheck';

export const GENIE_USER = 'U0ADAEB9JTH';
export const TAG = 'GENIE-EVIDENCE';
export const LINKS_FIELD = 'Evidence Links';

/** What each kind of evidence can carry. Written by the server on every entry, so CAD is never read as built. */
export const PROOF_BY_KIND: Readonly<Record<string, string>> = {
  cad: 'design only: it does not show anything was built or tested',
  drawing: 'design only: it does not show anything was built or tested',
  document: 'a document: what it says, not a test of it',
  photo: "the builder's own photo: shows what is in frame only, not independently checked",
  video: "the builder's own video: shows what is in frame only, not independently checked",
  log: "the builder's own log, not independently checked",
  reading: "the builder's own reading, not independently checked",
};
export const VERDICTS = ['DEFER', 'CLOSE_RECOMMENDED'] as const;

export interface SlackMessage { ts: string; user?: string; bot_id?: string; text?: string; files?: Array<{ id?: string; name?: string }> }
export type ThreadRead = (channel: string, rootTs: string) => Promise<{ ok: true; messages: SlackMessage[] } | { ok: false; message: string }>;

export interface EvidenceInput {
  message_link: string;
  kind: string;
  evidence_url?: string | null;
  evidence_file_id?: string | null;
  shows: string;
  does_not_show: string;
  verdict?: string | null;
  verdict_reason?: string | null;
  missing?: string[] | null;
}

export type Refused = { ok: false; reason: string; message: string };
export interface Planned {
  ok: true;
  author: string;
  entries: string[];
  links: string[];
  already_logged: boolean;
  patch: Record<string, unknown>;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const oneLine = (v: unknown): string => text(v).replace(/\s+/g, ' ').trim();
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))) : text(v) ? [text(v)] : []);
const unescape = (s: string): string => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const refuse = (reason: string, message: string): Refused => ({ ok: false, reason, message: `${message} Nothing was written.` });

/** Words of Genie's that a parser elsewhere would read as more than a readback. */
const FORBIDDEN = /\b(live[_ ]natural|test[_ ]forced|DECISION\s+[^:]{1,80}:)/i;
const ASKS = /\b(log|link|record|attach|add|put|file|save)\b/i;

export const slackThread: ThreadRead = async (channel, rootTs) => {
  const tokens: Array<string | undefined> = [];
  if (slack.slackConfigured()) tokens.push(undefined);
  const ns = slack.northStarToken();
  if (ns) tokens.push(ns);
  if (!tokens.length) return { ok: false, message: 'No Slack token is set, so the message cannot be checked.' };
  let last = '';
  for (const token of tokens) {
    const messages: SlackMessage[] = [];
    let cursor = '';
    for (let page = 0; page < 10; page++) {
      const r = await slack.botCall('conversations.replies', { channel, ts: rootTs, limit: 200, ...(cursor ? { cursor } : {}) }, 'form', token);
      if (!r.ok) { last = String(r.error); break; }
      messages.push(...((r.messages as SlackMessage[]) ?? []));
      cursor = String((r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? '');
      if (!cursor) return { ok: true, messages };
    }
    if (cursor) return { ok: true, messages };
  }
  return { ok: false, message: `Could not read ${channel} (${last || 'no answer'}), so the message cannot be checked.` };
};

/** Whether the thread is one the loop itself points at. */
function loopThread(fields: Record<string, unknown>, channel: string, rootTs: string): boolean {
  return ['Source Link', 'Proof Thread'].some((f) =>
    lines(fields[f]).some((l) => (l.match(/https:\/\/[^\s>|]+/g) ?? []).some((u) => {
      const p = parseLink(u);
      return !!p && p.channel === channel && (p.thread_ts ?? p.ts) === rootTs;
    })));
}

/** Every rule, against the row as it stands and the thread as Slack has it. Writes nothing. */
export async function plan(
  loop: { natural_id: string; fields: Record<string, unknown> },
  input: EvidenceInput,
  deps: { read?: ThreadRead; isBuilder: (id: string) => Promise<boolean>; today?: string },
): Promise<Planned | Refused> {
  const id = loop.natural_id;
  const f = loop.fields;
  const role = roleOf(f);
  if (!role) return refuse('no_genie_role', `${id} does not name Genie as steward or checker ("${ROLE_FIELD}"). Destiny or Jason can set it.`);
  if (text(f.Status).toLowerCase() === 'closed') return refuse('loop_closed', `${id} is Closed, and evidence entries are only added to open loops.`);
  const protection = protectedReason('loops', id, f);
  if (protection) return refuse('protected_record', `${id} is a protected record (${protection}), which an agent never changes by itself.`);

  const kind = oneLine(input.kind).toLowerCase();
  if (!PROOF_BY_KIND[kind]) return refuse('unknown_kind', `kind must be one of: ${Object.keys(PROOF_BY_KIND).join(', ')}.`);
  const shows = oneLine(input.shows);
  const notShows = oneLine(input.does_not_show);
  if (shows.length < 20 || shows.length > 900 || notShows.length < 10 || notShows.length > 900) return refuse('readback_required', 'Give the readback as "shows" (20 to 900 characters) and "does_not_show" (10 to 900 characters).');
  const verdict = oneLine(input.verdict).toUpperCase();
  const reason = oneLine(input.verdict_reason);
  const missing = (input.missing ?? []).map(oneLine).filter(Boolean).slice(0, 20);
  if (verdict && !(VERDICTS as readonly string[]).includes(verdict)) return refuse('unknown_verdict', `verdict is ${VERDICTS.join(' or ')}, or left out.`);
  if (verdict && reason.length < 10) return refuse('verdict_reason_required', 'A verdict needs "verdict_reason" (10 characters or more).');
  if (FORBIDDEN.test([shows, notShows, reason, ...missing].join(' '))) return refuse('claims_proof_or_decision', 'A readback cannot state a proof type (live_natural, test_forced) or write a decision line.');

  const link = parseLink(oneLine(input.message_link));
  if (!link) return refuse('bad_message_link', 'message_link is the Slack link of the message that posted the evidence and asked for it to be logged.');
  const root = link.thread_ts ?? link.ts;
  const thread = await (deps.read ?? slackThread)(link.channel, root);
  if (!thread.ok) return refuse('message_unread', thread.message);
  const msg = thread.messages.find((m) => m.ts === link.ts);
  if (!msg) return refuse('message_not_found', `Slack has no message ${link.ts} in that thread. A reply's link carries ?thread_ts=.`);
  if (!msg.user || msg.bot_id) return refuse('not_a_persons_message', 'That message was not posted by a person.');
  if (!(await deps.isBuilder(msg.user))) return refuse('not_a_builder', `${msg.user} is not an active builder with a Builder Profile.`);
  const body = unescape(text(msg.text));
  if (!body.includes(`<@${GENIE_USER}>`)) return refuse('genie_not_asked', 'That message does not tag Genie, so it did not ask Genie to log anything.');
  if (!ASKS.test(body.replace(/<[^>]*>/g, ' '))) return refuse('genie_not_asked', 'That message does not ask for anything to be logged or linked.');

  const rootText = unescape(text(thread.messages.find((m) => m.ts === root)?.text));
  if (!body.includes(id) && !rootText.includes(id) && !loopThread(f, link.channel, root)) {
    return refuse('not_this_loops_thread', `Neither the message nor its thread names ${id}, and the thread is not the loop's own.`);
  }

  const url = oneLine(input.evidence_url);
  const fileId = oneLine(input.evidence_file_id);
  if (!url === !fileId) return refuse('evidence_required', 'Give exactly one of evidence_url or evidence_file_id.');
  if (url && !(/^https:\/\/[^\s<>|]+$/.test(url) && (body.includes(`<${url}>`) || body.includes(`<${url}|`)))) return refuse('evidence_not_in_message', 'That message does not carry this link, whole.');
  const file = fileId ? (msg.files ?? []).find((x) => x.id === fileId) : null;
  if (fileId && !file) return refuse('evidence_not_in_message', `That message has no file ${fileId} attached.`);
  const ref = url || `Slack file ${fileId}${file?.name ? ` (${oneLine(file.name)})` : ''}`;

  const messageLink = oneLine(input.message_link);
  const already = lines(f.decision_log).some((l) => l.includes(`${TAG} EVIDENCE_LINK`) && l.includes(url || `Slack file ${fileId}`) && l.includes(messageLink));
  if (already) return { ok: true, author: msg.user, entries: [], links: lines(f[LINKS_FIELD]), already_logged: true, patch: {} };

  const day = deps.today ?? new Date().toISOString().slice(0, 10);
  const who = NAMES[msg.user] ?? msg.user;
  const head = `${day} (engine, Genie evidence): ${TAG}`;
  const entries = [
    `${head} EVIDENCE_LINK (${kind}) ${ref}, posted by ${who}, who asked Genie to log it: ${messageLink}. Carries: ${PROOF_BY_KIND[kind]}.`,
    `${head} READBACK (Genie, as ${role}) Shows: ${shows} Does not show: ${notShows}`,
    ...(verdict ? [`${head} CLOSE_DEFER (Genie, a recommendation only; the loop's status is unchanged) ${verdict}: ${reason}${missing.length ? ` Still missing: ${missing.join('; ')}` : ''}`] : []),
  ];
  const links = [...lines(f[LINKS_FIELD]), `${ref} (${kind}; ${who}; ${messageLink})`];
  return { ok: true, author: msg.user, entries, links, already_logged: false, patch: { decision_log: [...lines(f.decision_log), ...entries], [LINKS_FIELD]: links } };
}
