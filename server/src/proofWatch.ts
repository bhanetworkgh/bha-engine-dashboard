/**
 * Proof type tracking (5 Dec 2026, Destiny — what he promised Jason in DM D0AF0DG8ZPY 1796405808.603679).
 *
 * Three parts, one rule (proofRule.ts):
 *
 *   1. The card. Jason's Codex review card for a Pending log with no proof type on the record carries
 *      "Proof type missing for this log" and a "Nudge for proof type" button, put on by a sweep every five minutes and
 *      taken off (replaced by a line naming the proof type) once the log carries one. Logs from 1 Dec 2026, no Reports,
 *      no former builders.
 *   2. The nudge. The button reuses the approval card's action id (engine_approval_approve) with value PTN-<row id>,
 *      so Bays — Front Door and Bays — Approval Decision forward it unchanged to /api/engine/approvals/decide. Only
 *      Destiny or Jason. Bays posts in the builder's log channel (Builder Channel ID) tagging them, asking for the
 *      proof type and the proof on that log, with its link, and DMs them a pointer to that post. One nudge per log per
 *      UTC day: the claim is a `proof_type_nudged` event written before anything goes to Slack and deleted if the
 *      channel post is refused. The builder's reply in that thread is written onto the log (Proof Type Answer,
 *      Proof Type Answered At, Proof Type Answer Link: the Watch Supervisor's field names) and confirmed in the thread.
 *   3. The weekly DM. Every Monday from 07:00 UTC, one DM to Destiny as Bays on Kavin and Jegan for the week just
 *      ended (Monday to Sunday, UTC), with the three weeks before it: logs with no proof type, loops closed without a
 *      proof type and proof, watches escalated in the week and open watches quiet 14 days. A clean week has none of
 *      them. It says when 2 and when 4 clean weeks in a row are reached (Jason's 2 to 4 weeks), and flags a builder
 *      missing in 2 or more of the 4 weeks as a lane-health matter. Claimed once a week by `proof_watch_weekly_sent`.
 *
 * It never changes pay, closes nothing and reopens nothing.
 */
import { query } from './pg';
import { record } from './engineEvents';
import * as engineWrite from './engineWrite';
import * as payNote from './payNote';
import * as proofRule from './proofRule';
import { parseProofReply } from './watchSupervisor';
import { isFormerBuilder } from './sources';
import * as slack from './slack';
import * as timers from './timers';

type Obj = Record<string, unknown>;
type Block = Obj & { type?: string; block_id?: string };

export const RULE = {
  from: '2026-12-01',
  every_minutes: 5,
  cards_per_pass: 15,
  nudge_reply_days: 7,
  weekly_hour_utc: 7,
  weeks: 4,
  stale_quiet_days: 14,
  clean_marks: [2, 4],
  lane_health_misses: 2,
};
export const PREFIX = 'PTN-';
const MISSING_ID = 'proof_type_missing';
const NUDGE_ID = 'proof_type_nudge';
const PUBLIC = (process.env.PUBLIC_DASHBOARD_URL?.trim() || 'https://dashboard.bhanetwork.org').replace(/\/$/, '');
const DESTINY = 'U0AEW3TBYH1';
const str = (v: unknown) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const permalink = (ch: string, ts: string) => `https://bayshorizonnetwork.slack.com/archives/${ch}/p${ts.replace('.', '')}`;
const logUrl = (f: Obj) => `${PUBLIC}/codex/${encodeURIComponent(str(f['Codex Entry ID']) || str(f['Submission ID']))}`;

export const isNudgeId = (id: string) => /^PTN-\d+$/.test(id);

/* ------------------------------------------------------------- the card (pure) */

/** The card with our blocks taken off and, where the log still has no proof type, put back on. Pure. */
export function markCard(blocks: Block[], rowId: string, proofType: string | null, nudged: { by: string; at: string } | null = null): Block[] {
  // Slack reads a card back with ">" as "&gt;", so a section that fit when posted can come back past 3,000 characters
  // and the update is refused invalid_blocks (reviewCard.rebuild holds every section to the limit for the same reason).
  const base = blocks
    .filter((b) => b.block_id !== MISSING_ID && b.block_id !== NUDGE_ID)
    .map((b) => {
      const t = (b as { text?: { text?: unknown } }).text;
      if (b.type === 'section' && t && typeof t.text === 'string' && t.text.length > 3000) return { ...b, text: { ...t, text: `${t.text.slice(0, 2990)}…` } };
      return b;
    });
  if (proofType) {
    return [...base, { type: 'context', block_id: MISSING_ID, elements: [{ type: 'mrkdwn', text: `Proof type on record: ${proofType.slice(0, 200)}` }] }];
  }
  const note = nudged ? ` Nudged by ${payNote.DECIDERS[nudged.by] ?? nudged.by} at ${nudged.at.slice(0, 16).replace('T', ' ')} UTC; the builder's reply in their log channel is written onto the log.` : '';
  return [
    ...base,
    { type: 'section', block_id: MISSING_ID, text: { type: 'mrkdwn', text: `*Proof type missing for this log.* It names neither test_forced nor live_natural on the record. Answer shape asked of the builder: \`proof type: live_natural\` or \`proof type: test_forced\`, plus the EV- or PR id that backs it. Earlier work (new or relog, and the earlier Codex id) is asked separately.${note}` } },
    { type: 'actions', block_id: NUDGE_ID, elements: [{ type: 'button', action_id: 'engine_approval_approve', text: { type: 'plain_text', text: nudged ? 'Nudge again' : 'Nudge for proof type' }, value: `${PREFIX}${rowId}` }] },
  ];
}

/** What a card says now about the proof type, read back from its blocks. Pure. */
export function cardState(blocks: Block[]): 'missing' | 'on_record' | 'none' {
  const b = blocks.find((x) => x.block_id === MISSING_ID);
  if (!b) return 'none';
  return b.type === 'context' ? 'on_record' : 'missing';
}

/* ------------------------------------------------------------- the card sweep */

interface LogRow { id: string; fields: Obj }

async function pendingLogs(): Promise<LogRow[]> {
  const r = await query<LogRow>(
    `SELECT id::text AS id, fields FROM engine_codex_submissions
      WHERE coalesce(nullif(fields->>'Jason Status',''),'Pending') = 'Pending'
        AND coalesce(fields->>'Review Card TS','') <> '' AND coalesce(fields->>'Review Card Channel','') <> ''
        AND coalesce(fields->>'Log Kind','') <> 'Report'
        AND left(coalesce(nullif(fields->>'Timestamp',''), created_time::text, ''), 10) >= $1
      ORDER BY id DESC LIMIT 200`,
    [RULE.from],
  );
  return r.rows.filter((x) => !isFormerBuilder(str(x.fields['Builder User ID'])));
}

async function readCard(channel: string, ts: string): Promise<{ blocks: Block[]; text: string } | string> {
  const h = await slack.botCall('conversations.history', { channel, latest: ts, inclusive: true, limit: 1 }, 'form');
  if (!h.ok) return `Slack would not read the card: ${String(h.error)}`;
  const m = ((h.messages as { ts?: string; text?: string; blocks?: Block[] }[]) ?? [])[0];
  if (!m || m.ts !== ts || !Array.isArray(m.blocks)) return 'no card at that place';
  return { blocks: m.blocks, text: String(m.text ?? '') };
}

async function latestNudge(rowId: string): Promise<{ by: string; at: string } | null> {
  const r = await query<{ actor: string; at: string }>(`SELECT actor, at::text AS at FROM engine_events WHERE event_type = 'proof_type_nudged' AND subject_id = $1 ORDER BY id DESC LIMIT 1`, [`codex-row-${rowId}`]);
  return r.rows[0] ? { by: r.rows[0].actor, at: new Date(r.rows[0].at).toISOString() } : null;
}

export interface CardPass { checked: number; marked: string[]; cleared: string[]; failed: { id: string; error: string }[] }

export async function cardSweep(opts: { dry?: boolean } = {}): Promise<CardPass> {
  const out: CardPass = { checked: 0, marked: [], cleared: [], failed: [] };
  let touched = 0;
  for (const row of await pendingLogs()) {
    if (touched >= RULE.cards_per_pass) break;
    out.checked++;
    const f = row.fields;
    const pt = proofRule.codexProofType(f);
    const id = str(f['Codex Entry ID']) || str(f['Submission ID']) || row.id;
    // The row remembers the state the card was last drawn in, so a settled card is not read again every pass.
    const want = pt ? 'on_record' : 'missing';
    const seen = await query(`SELECT 1 FROM engine_events WHERE event_type = 'proof_type_card_marked' AND dedupe_key = $1`, [`ptcard:${row.id}:${want}`]);
    if (seen.rows.length) continue;
    // A log that never lacked a proof type keeps its card as it is.
    if (pt) {
      const was = await query(`SELECT 1 FROM engine_events WHERE event_type = 'proof_type_card_marked' AND dedupe_key = $1`, [`ptcard:${row.id}:missing`]);
      if (!was.rows.length) continue;
    }
    touched++;
    const channel = str(f['Review Card Channel']);
    const ts = str(f['Review Card TS']);
    const card = await readCard(channel, ts);
    if (typeof card === 'string') { out.failed.push({ id, error: card }); continue; }
    const blocks = markCard(card.blocks, row.id, pt, pt ? null : await latestNudge(row.id));
    if (blocks.length > 50) { out.failed.push({ id, error: 'the card would pass Slack\'s 50 blocks' }); continue; }
    if (opts.dry) { (pt ? out.cleared : out.marked).push(id); continue; }
    const u = await slack.botCall('chat.update', { channel, ts, text: card.text.slice(0, 300) || 'Builder log review', blocks });
    if (!u.ok) { out.failed.push({ id, error: `Slack refused the update: ${String(u.error)}${(u.response_metadata as { messages?: string[] } | undefined)?.messages?.length ? ` (${(u.response_metadata as { messages: string[] }).messages.slice(0, 3).join('; ')})` : ''}` }); continue; }
    await record({ event_type: 'proof_type_card_marked', subject_id: `codex-row-${row.id}`, lane: 'BAYS', actor: 'proof-watch', source_ref: permalink(channel, ts), detail: { codex: id, state: want, proof_type: pt }, dedupe_key: `ptcard:${row.id}:${want}` });
    (pt ? out.cleared : out.marked).push(id);
  }
  return out;
}

/* ------------------------------------------------------------- the nudge */

export function sessionLabel(f: Obj): string {
  const d = str(f['Timestamp']) || str(f['Processed At']);
  return /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : 'date not recorded';
}

export function nudgeText(builder: string, f: Obj): string {
  const id = str(f['Codex Entry ID']) || str(f['Submission ID']);
  return [
    `<@${builder}> Jason is reviewing your log ${id} (${logUrl(f)}) for the session on ${sessionLabel(f)}, and it has no proof type on the record yet.`,
    `Reply in this thread in this shape: \`proof type for ${id} (session ${sessionLabel(f)}): live_natural\` or \`test_forced\`, then the EV- or PR id that backs it. If the log has several claims, give one line per claim.`,
    'live_natural is a real run on the production path; test_forced is a test you set up. Not sure which? Say what you ran and where. Bays writes your answer onto the log.',
    `Earlier work is asked separately: say \`new\` or \`relog\`, and for a relog the earlier Codex id.`,
  ].join('\n\n');
}

export async function decide(input: { id: string; decision: 'approve' | 'deny'; user_id: string; channel_id?: string | null }): Promise<{ status: number; body: Obj }> {
  const rowId = input.id.slice(PREFIX.length);
  const r = await query<LogRow>('SELECT id::text AS id, fields FROM engine_codex_submissions WHERE id = $1', [rowId]);
  const row = r.rows[0];
  if (!row) return { status: 404, body: { ok: false, reason: 'not_found', raise: false, message: `No Codex row ${rowId}.` } };
  const f = row.fields;
  const cardChannel = str(f['Review Card Channel']) || input.channel_id || '';
  const tell = async (text: string) => {
    if (!cardChannel) return;
    const t = await slack.botCall('chat.postEphemeral', { channel: cardChannel, user: input.user_id, text });
    if (!t.ok) console.error(`[proof-watch] could not tell ${input.user_id}: ${String(t.error)}`);
  };
  if (!payNote.DECIDERS[input.user_id]) {
    await tell('Only Jason or Destiny can nudge a builder for the proof type. Nothing was sent.');
    return { status: 200, body: { ok: false, reason: 'not_allowed', raise: false, message: `${input.user_id} may not nudge. Nothing was sent.` } };
  }
  const pt = proofRule.codexProofType(f);
  if (pt) {
    await tell(`This log already carries a proof type (${pt.slice(0, 80)}). Nothing was sent.`);
    return { status: 200, body: { ok: true, done: true, reason: 'already_on_record', message: 'Already on the record. Nothing was sent.' } };
  }
  const builder = str(f['Builder User ID']);
  const channel = str(f['Builder Channel ID']);
  const id = str(f['Codex Entry ID']) || str(f['Submission ID']);
  if (!/^[UW][A-Z0-9]{6,}$/.test(builder) || !channel) {
    await tell(`${id} names no builder or log channel, so nobody can be nudged from here.`);
    return { status: 200, body: { ok: false, reason: 'no_builder', raise: true, message: `${id} carries no Builder User ID or Builder Channel ID.` } };
  }
  const day = new Date().toISOString().slice(0, 10);
  const claim = await record({ event_type: 'proof_type_nudged', subject_id: `codex-row-${row.id}`, lane: 'BAYS', actor: input.user_id, detail: { codex: id, builder, channel }, dedupe_key: `ptnudge:${row.id}:${day}` });
  if (!claim.recorded || claim.id == null) {
    await tell(`${id} was already nudged today. Nothing more was sent.`);
    return { status: 200, body: { ok: true, done: true, reason: 'already_nudged_today', message: 'Already nudged today.' } };
  }
  const post = await slack.botCall('chat.postMessage', { channel, text: nudgeText(builder, f), unfurl_links: false });
  if (!post.ok) {
    await query('DELETE FROM engine_events WHERE id = $1', [claim.id]);
    await tell(`Slack refused the post in the builder's log channel (${String(post.error)}). Nothing was sent; try again.`);
    return { status: 200, body: { ok: false, reason: 'slack_refused', raise: true, message: `Post refused: ${String(post.error)}` } };
  }
  const link = permalink(channel, String(post.ts));
  const dm = await slack.dm(builder, `Jason needs the proof type on your log ${id} (session ${sessionLabel(f)}): live_natural or test_forced plus the EV- or PR id. Answer in your log channel's thread: ${link}`);
  await query(`UPDATE engine_events SET detail = detail || $2::jsonb, source_ref = $3 WHERE id = $1`, [claim.id, JSON.stringify({ ts: String(post.ts), dm: dm.ok ? 'sent' : dm.detail }), link]);
  // Redraw the card so Jason sees the nudge went.
  const ts = str(f['Review Card TS']);
  if (cardChannel && ts) {
    const card = await readCard(cardChannel, ts);
    if (typeof card !== 'string') {
      const u = await slack.botCall('chat.update', { channel: cardChannel, ts, text: card.text.slice(0, 300) || 'Builder log review', blocks: markCard(card.blocks, row.id, null, { by: input.user_id, at: new Date().toISOString() }) });
      if (!u.ok) console.error(`[proof-watch] card for ${id} not redrawn: ${String(u.error)}`);
    }
  }
  return { status: 200, body: { ok: true, done: true, nudged: true, link, dm: dm.ok, message: `Nudged <@${builder}> in their log channel${dm.ok ? ' and by DM' : `; the DM was refused (${dm.detail})`}.` } };
}

/** A builder's answer in the nudge thread: "proof type: …", or any message naming test_forced or live_natural. Pure. */
export function answerOf(text: string): string | null {
  const t = text.replace(/<@[A-Z0-9]+>/g, '').trim();
  return parseProofReply(t) ?? (proofRule.hasProofType(t) ? t.slice(0, 1500) : null);
}

export async function readReplies(): Promise<{ answered: string[] }> {
  const out = { answered: [] as string[] };
  const r = await query<{ id: number; subject_id: string; detail: Obj }>(
    `SELECT id, subject_id, detail FROM engine_events WHERE event_type = 'proof_type_nudged' AND at > now() - ($1 || ' days')::interval AND NOT (detail ? 'answered') AND detail ? 'ts' ORDER BY id`,
    [String(RULE.nudge_reply_days)],
  );
  for (const n of r.rows) {
    const rowId = n.subject_id.replace('codex-row-', '');
    const channel = str(n.detail.channel);
    const ts = str(n.detail.ts);
    const builder = str(n.detail.builder);
    const row = (await query<LogRow>('SELECT id::text AS id, fields FROM engine_codex_submissions WHERE id = $1', [rowId])).rows[0];
    if (!row) continue;
    if (proofRule.codexProofType(row.fields)) {
      await query(`UPDATE engine_events SET detail = detail || '{"answered": "already on record"}'::jsonb WHERE id = $1`, [n.id]);
      continue;
    }
    const rep = await slack.botCall('conversations.replies', { channel, ts, limit: 100 }, 'form');
    if (!rep.ok) continue;
    const msg = ((rep.messages as Obj[]) ?? []).find((m) => str(m.user) === builder && str(m.ts) !== ts && answerOf(str(m.text)));
    if (!msg) continue;
    const answer = answerOf(str(msg.text)) as string;
    const link = permalink(channel, str(msg.ts));
    const at = new Date(Number(str(msg.ts).split('.')[0]) * 1000).toISOString();
    await engineWrite.patchRecord('codex', row.id, { 'Proof Type Answer': answer, 'Proof Type Answered At': at, 'Proof Type Answer Link': link }, { endpoint: 'proof-watch', method: 'PATCH', key_label: 'server', note: 'the builder answered the proof type nudge', t0: Date.now() });
    await query(`UPDATE engine_events SET detail = detail || $2::jsonb WHERE id = $1`, [n.id, JSON.stringify({ answered: link })]);
    await record({ event_type: 'proof_type_answered', subject_id: n.subject_id, lane: 'BAYS', actor: builder, source_ref: link, detail: { codex: n.detail.codex, answer: answer.slice(0, 600) }, dedupe_key: `ptanswer:${rowId}:${str(msg.ts)}` });
    const ok = await slack.botCall('chat.postMessage', { channel, thread_ts: ts, text: `Thanks <@${builder}>. Written onto ${str(n.detail.codex)} as the proof type: ${answer.slice(0, 300)}` });
    if (!ok.ok) console.error(`[proof-watch] thanks not posted for ${str(n.detail.codex)}: ${String(ok.error)}`);
    out.answered.push(str(n.detail.codex));
  }
  return out;
}

/* ------------------------------------------------------------- the weekly DM */

export interface WeekCounts {
  week: string; // Monday, YYYY-MM-DD
  logs: number;
  logs_missing: string[];
  loops_closed: number;
  loops_without_proof: string[];
  watches_escalated: string[];
  watches_stale: string[];
}
export interface BuilderWeeks { user_id: string; name: string; weeks: WeekCounts[]; clean_streak: number; misses: number; lane_health: boolean }

/** Monday 00:00 UTC of the week holding `d`. Pure. */
export function mondayOf(d: Date): Date {
  const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  m.setUTCDate(m.getUTCDate() - ((m.getUTCDay() + 6) % 7));
  return m;
}

export const isClean = (w: WeekCounts) => !w.logs_missing.length && !w.loops_without_proof.length && !w.watches_escalated.length && !w.watches_stale.length;

/** Streak, misses and lane-health flag from weeks newest first. Pure. */
export function judge(weeks: WeekCounts[]): { clean_streak: number; misses: number; lane_health: boolean } {
  let streak = 0;
  for (const w of weeks) { if (isClean(w)) streak++; else break; }
  const misses = weeks.filter((w) => !isClean(w)).length;
  return { clean_streak: streak, misses, lane_health: misses >= RULE.lane_health_misses };
}

/** A closed loop's text for the rule, with its own id taken out so the id never counts as its proof. Pure. */
export function loopHasProof(f: Obj): boolean {
  const own = str(f.loop_id);
  const t = JSON.stringify(f).split(own).join('');
  return proofRule.hasProofType(t) && proofRule.hasProof(t);
}

async function weekFor(builder: string, from: Date, to: Date, current: boolean): Promise<WeekCounts> {
  const week = from.toISOString().slice(0, 10);
  const logs = await query<{ fields: Obj }>(
    `SELECT fields FROM engine_codex_submissions WHERE fields->>'Builder User ID' = $1 AND coalesce(fields->>'Log Kind','') <> 'Report'
       AND coalesce(fields->>'Jason Status','') <> 'Rejected'
       AND coalesce(nullif(fields->>'Timestamp',''), created_time::text) >= $2 AND coalesce(nullif(fields->>'Timestamp',''), created_time::text) < $3`,
    [builder, from.toISOString(), to.toISOString()],
  );
  // The status ledger keys a loop by "row-<id>" (engine writes) or its Airtable record id (older writes). Closes are
  // picked from the ledger first and the loops read by their own keys: a join on a built string was a full scan
  // (5 Dec 2026, the first live pass never finished).
  const loops = await query<{ fields: Obj }>(
    `WITH c AS (SELECT DISTINCT record_id FROM events WHERE kind = 'loops' AND lower(to_status) = 'closed' AND at >= $2 AND at < $3)
     SELECT DISTINCT ON (l.natural_id) l.fields FROM engine_loops l
      WHERE (l.id IN (SELECT substring(record_id from 5)::bigint FROM c WHERE record_id ~ '^row-[0-9]+$')
             OR l.airtable_record_id IN (SELECT record_id FROM c WHERE record_id LIKE 'rec%'))
        AND coalesce(nullif(l.fields->>'working_builder',''), l.fields->>'Assignee Slack User ID') = $1
      ORDER BY l.natural_id, l.id DESC`,
    [builder, from.toISOString(), to.toISOString()],
  );
  const esc = await query<{ subject_id: string }>(
    `SELECT DISTINCT e.subject_id FROM engine_events e JOIN engine_decision_watches w ON w.watch_id = e.subject_id
      WHERE e.event_type = 'decision_watch_escalated' AND w.owner_user_id = $1 AND e.at >= $2 AND e.at < $3`,
    [builder, from.toISOString(), to.toISOString()],
  );
  const stale = current
    ? await query<{ watch_id: string }>(
        `SELECT watch_id FROM engine_decision_watches WHERE owner_user_id = $1 AND status = 'watching' AND fixture = false
           AND quiet_since < now() - ($2 || ' days')::interval AND (snoozed_until IS NULL OR snoozed_until < now())`,
        [builder, String(RULE.stale_quiet_days)],
      )
    : { rows: [] as { watch_id: string }[] };
  const closed = loops.rows.map((r) => r.fields);
  return {
    week,
    logs: logs.rows.length,
    logs_missing: logs.rows.filter((r) => !proofRule.codexProofType(r.fields)).map((r) => str(r.fields['Codex Entry ID']) || str(r.fields['Submission ID'])),
    loops_closed: closed.length,
    loops_without_proof: closed.filter((f) => !loopHasProof(f)).map((f) => str(f.loop_id)),
    watches_escalated: esc.rows.map((r) => r.subject_id),
    watches_stale: stale.rows.map((r) => r.watch_id),
  };
}

export async function weekly(now = new Date()): Promise<{ week_of: string; builders: BuilderWeeks[] }> {
  const thisMonday = mondayOf(now);
  const out: BuilderWeeks[] = [];
  for (const [user_id, name] of Object.entries(proofRule.WATCHED)) {
    const weeks: WeekCounts[] = [];
    for (let i = 1; i <= RULE.weeks; i++) {
      const from = new Date(thisMonday.getTime() - i * 7 * 86_400_000);
      const to = new Date(from.getTime() + 7 * 86_400_000);
      weeks.push(await weekFor(user_id, from, to, i === 1));
    }
    out.push({ user_id, name, weeks, ...judge(weeks) });
  }
  return { week_of: new Date(thisMonday.getTime() - 7 * 86_400_000).toISOString().slice(0, 10), builders: out };
}

const list = (ids: string[], n = 6) => (ids.length ? `${ids.slice(0, n).join(', ')}${ids.length > n ? ` and ${ids.length - n} more` : ''}` : 'none');

/** The Monday DM. Pure. */
export function weeklyText(r: { week_of: string; builders: BuilderWeeks[] }): string {
  const lines = [`*Proof type watch, week of ${r.week_of}* (Jason's rule of 5 Dec 2026: proof type and proof on the record, not in Slack; tracked for 2 to 4 weeks, no penalty)`];
  for (const b of r.builders) {
    const w = b.weeks[0];
    lines.push('');
    lines.push(`*${b.name}*: ${isClean(w) ? 'clean week' : 'misses this week'}`);
    lines.push(`• Logs with no proof type: ${w.logs_missing.length} of ${w.logs} (${list(w.logs_missing)})`);
    lines.push(`• Loops closed without proof type and proof: ${w.loops_without_proof.length} of ${w.loops_closed} (${list(w.loops_without_proof)})`);
    lines.push(`• Watches escalated this week: ${w.watches_escalated.length} (${list(w.watches_escalated)}); open and quiet ${RULE.stale_quiet_days} days: ${w.watches_stale.length} (${list(w.watches_stale)})`);
    lines.push(`• Last ${b.weeks.length} weeks, newest first: ${b.weeks.map((x) => (isClean(x) ? 'clean' : 'miss')).join(', ')}`);
    const mark = [...RULE.clean_marks].reverse().find((m) => b.clean_streak >= m);
    if (mark) lines.push(`• ${b.clean_streak} clean weeks in a row: the ${mark}-week mark is reached.`);
    else lines.push(`• Clean weeks in a row: ${b.clean_streak}.`);
    if (b.lane_health) lines.push(`• Repeated misses (${b.misses} of ${b.weeks.length} weeks): flag this as a lane-health matter for ${b.name}'s lane.`);
  }
  return lines.join('\n');
}

export async function sendWeekly(now = new Date(), opts: { dry?: boolean } = {}): Promise<Obj> {
  if (!opts.dry) {
    if (now.getUTCDay() !== 1 || now.getUTCHours() < RULE.weekly_hour_utc) return { ok: true, sent: false, reason: 'not_monday_morning' };
    const done = await query(`SELECT 1 FROM engine_events WHERE event_type = 'proof_watch_weekly_sent' AND dedupe_key = $1`, [`ptweek:${new Date(mondayOf(now).getTime() - 7 * 86_400_000).toISOString().slice(0, 10)}`]);
    if (done.rows.length) return { ok: true, sent: false, reason: 'already_sent' };
  }
  const r = await weekly(now);
  const text = weeklyText(r);
  if (opts.dry) return { ok: true, dry_run: true, ...r, text };
  const claim = await record({ event_type: 'proof_watch_weekly_sent', subject_id: `week-${r.week_of}`, lane: 'BAYS', actor: 'proof-watch', detail: { builders: r.builders.map((b) => ({ name: b.name, clean: isClean(b.weeks[0]), streak: b.clean_streak, lane_health: b.lane_health })) }, dedupe_key: `ptweek:${r.week_of}` });
  if (!claim.recorded || claim.id == null) return { ok: true, sent: false, reason: 'already_sent' };
  const d = await slack.dm(DESTINY, text);
  if (!d.ok) {
    await query('DELETE FROM engine_events WHERE id = $1', [claim.id]);
    return { ok: false, sent: false, reason: 'dm_refused', message: d.detail };
  }
  return { ok: true, sent: true, week_of: r.week_of };
}

/** Everything the page and a dry run read: the weekly report as it stands, and the cards that would change. */
export async function read(now = new Date()): Promise<Obj> {
  const [report, cards] = await Promise.all([sendWeekly(now, { dry: true }), cardSweep({ dry: true })]);
  return { rule: RULE, watched: proofRule.WATCHED, report, cards };
}

export function startSweeping(): void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    timers.beat('proof watch');
    try {
      const safe = async <T>(name: string, fn: () => Promise<T>, empty: T): Promise<T> => {
        try { return await fn(); } catch (e) { console.error(`[proof-watch] ${name} failed: ${e instanceof Error ? e.message : String(e)}`); return empty; }
      };
      const c = await safe('card sweep', () => cardSweep(), { checked: 0, marked: [], cleared: [], failed: [] } as CardPass);
      const a = await safe('replies', () => readReplies(), { answered: [] as string[] });
      const w = await safe('weekly', () => sendWeekly(), { sent: false } as Obj);
      if (c.marked.length || c.cleared.length || c.failed.length || a.answered.length || w.sent) {
        console.log(`[proof-watch] cards marked ${c.marked.length}, cleared ${c.cleared.length}, failed ${c.failed.length}${c.failed[0] ? ` (${c.failed[0].id}: ${c.failed[0].error})` : ''}; answers ${a.answered.length}; weekly ${w.sent ? 'sent' : String(w.reason ?? '')}`);
      }
    } catch (e) {
      console.error(`[proof-watch] pass failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 60_000).unref?.();
  // One dry run of the Monday DM per boot, to the log only, so the report can be read on production any day.
  setTimeout(() => {
    weekly()
      .then((r) => console.log(`[proof-watch] weekly dry run, week of ${r.week_of}: ${r.builders.map((b) => `${b.name} ${b.weeks.map((w) => `${w.week} logs ${w.logs_missing.length}/${w.logs} loops ${w.loops_without_proof.length}/${w.loops_closed} esc ${w.watches_escalated.length} stale ${w.watches_stale.length}`).join('; ')} streak ${b.clean_streak} lane_health ${b.lane_health}`).join(' | ')}`))
      .catch((e) => console.error(`[proof-watch] weekly dry run failed: ${e instanceof Error ? e.message : String(e)}`));
  }, 120_000).unref?.();
  timers.every(() => void tick(), RULE.every_minutes * 60_000).unref?.();
}
