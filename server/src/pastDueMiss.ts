/**
 * The past-due miss path (31 Dec 2026, Destiny; Jason's build ticket in C0ASMPYQLG3 1798742938.680929,
 * gate BG-1798742417959-4PAW). On 30 Dec a CAB-02 reminder on MX6S was refused (time_in_the_past) and
 * nothing recorded that a need-by had been missed.
 *
 * A failed `schedule_reminder` (read from its own audit line) becomes one row in engine_past_due_misses,
 * a PAST-DUE MISS line on its loop and one steward card in the reminder's thread. Destiny or Jason decide
 * it with a written why: close as satisfied-late (with a proof link), re-date, or escalate. The linked
 * watch is closed only on satisfied-late, only when the proof link is on the loop, and only through
 * decisionWatch.close, so no close rule changes. A service path, not an n8n workflow: the reminders, the
 * loops, the watches and the card buttons are all here already.
 */
import { query } from './pg';
import * as slack from './slack';
import * as approvals from './approvals';
import * as decisionWatch from './decisionWatch';
import * as engineWrite from './engineWrite';
import * as engineEvents from './engineEvents';
import * as timers from './timers';
import { appendTo } from './mcp/writeTools';

export const RULE = {
  /** The sweep looks at failures from here on; older ones are logged by hand with log_past_due_miss. */
  since: '2026-12-31T18:00:00Z',
  /** A need-by already older than this when the reminder was attempted was a wrong date, not a moment just passed. */
  misdate_after_h: 24,
  min_why: 10,
  /** Learning: the last N decisions on the same kind of miss; a different action chosen this often replaces the default. */
  learn_window: 5,
  learn_min: 3,
  /** Self-diagnosis: a failure still unlogged or a card still unposted after this long is a fault in this path. */
  fault_after_min: 15,
  stale_after_h: 24,
  repeat_days: 7,
};
export const DECIDERS: ReadonlyArray<string> = ['U0AEW3TBYH1', 'U0A9V97949F'];
export const DECISIONS = ['close_satisfied_late', 're_date', 'escalate'] as const;
export type Decision = (typeof DECISIONS)[number];
export type Classification = 'true_miss' | 'misdate' | 'superseded';
const WORDS: Record<Decision, string> = { close_satisfied_late: 'Close as satisfied-late', re_date: 'Re-date', escalate: 'Escalate' };
const CLASS_WORDS: Record<Classification, string> = { true_miss: 'a true miss', misdate: 'a wrong date on the reminder', superseded: 'superseded by a later reminder' };
const SLACK_LINK = /https:\/\/[a-z0-9.-]*slack\.com\/archives\/[A-Z0-9]+\/p\d+(\?thread_ts=[0-9.]+)?/i;
const ANY_LINK = /https:\/\/[^\s)>|]+/i;

export interface Miss {
  miss_id: string;
  source_write_id: string;
  loop_id: string | null;
  watch_id: string | null;
  need_by: string | null;
  missed_at: string;
  owner: string | null;
  scope: string | null;
  status: 'open' | 'resolved' | 'snoozed';
  reason: string;
  reminder_text: string;
  channel_id: string | null;
  thread_ts: string | null;
  requested_by: string | null;
}
export interface Card {
  proposal_id: string;
  miss_id: string;
  classification: Classification;
  recommended: Decision;
  proposed_proof: string | null;
  card_channel: string | null;
  card_ts: string | null;
  card_error: string | null;
  basis: string | null;
  decision: Decision | null;
  why: string | null;
  decided_by: string | null;
  decided_at: string | null;
  proof_link: string | null;
  new_need_by: string | null;
  new_owner: string | null;
  watch_result: string | null;
}

const ISO = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ${c}`;
const MISS_COLS = `miss_id, source_write_id::text AS source_write_id, loop_id, watch_id, ${ISO('need_by')}, ${ISO('missed_at')}, owner, scope, status, reason, reminder_text, channel_id, thread_ts, requested_by`;
const CARD_COLS = `proposal_id, miss_id, classification, recommended, proposed_proof, card_channel, card_ts, card_error, basis, decision, why, decided_by, ${ISO('decided_at')}, proof_link, ${ISO('new_need_by')}, new_owner, watch_result`;

/** Which failures are a reminder that did not happen: the time had passed, or Slack or the record refused it. */
export function failedReminder(w: { outcome: string; detail: string | null; dry_run: boolean }): boolean {
  if (w.dry_run) return false;
  const d = w.detail ?? '';
  return (w.outcome === 'refused' && d === 'time_in_the_past') || (w.outcome === 'failed' && /^(chat\.scheduleMessage|record):/.test(d));
}

export function classify(a: { need_by: string | null; missed_at: string; later_reminder: boolean; proof: string | null }): { classification: Classification; recommended: Decision } {
  if (a.later_reminder) return { classification: 'superseded', recommended: a.proof ? 'close_satisfied_late' : 're_date' };
  if (a.need_by && Date.parse(a.missed_at) - Date.parse(a.need_by) > RULE.misdate_after_h * 3_600_000) return { classification: 'misdate', recommended: 're_date' };
  return { classification: 'true_miss', recommended: a.proof ? 'close_satisfied_late' : 'escalate' };
}

/**
 * What Destiny and Jason have actually chosen on this kind of miss. When they keep choosing something other
 * than the default, the next card recommends their choice and says what it learned it from.
 */
export function learnt(base: Decision, past: ReadonlyArray<Decision>): { recommended: Decision; basis: string | null } {
  const last = past.slice(0, RULE.learn_window);
  for (const d of DECISIONS) {
    const n = last.filter((x) => x === d).length;
    if (d !== base && n >= RULE.learn_min && n * 2 > last.length) return { recommended: d, basis: `${n} of the last ${last.length} decisions on this kind of miss chose ${WORDS[d].toLowerCase()}, not the usual ${WORDS[base].toLowerCase()}.` };
  }
  return { recommended: base, basis: null };
}

const decisionsFor = async (classification: Classification): Promise<Decision[]> =>
  (await query<{ decision: Decision }>(`SELECT decision FROM engine_past_due_cards WHERE classification = $1 AND decision IS NOT NULL ORDER BY engine_past_due_cards.decided_at DESC LIMIT $2`, [classification, RULE.learn_window])).rows.map((r) => r.decision);

export type FaultKind = 'unlogged_miss' | 'card_not_posted' | 'loop_not_identified' | 'undecided_too_long' | 'misdated_ask' | 'repeat_on_loop';
export interface Fault { kind: FaultKind; subject: string; says: string }

/** The path looking at itself: what misfired, went stale or was asked wrongly. Read from the records, never guessed. */
export async function diagnose(now = new Date()): Promise<Fault[]> {
  const before = new Date(now.getTime() - RULE.fault_after_min * 60_000).toISOString();
  const faults: Fault[] = [];
  const unlogged = await query<{ id: string; outcome: string; detail: string | null; dry_run: boolean }>(
    `SELECT w.id::text AS id, w.outcome, w.detail, w.dry_run FROM engine_mcp_writes w
      WHERE w.tool = 'schedule_reminder' AND w.outcome IN ('refused', 'failed') AND w.at >= $1 AND w.at < $2
        AND NOT EXISTS (SELECT 1 FROM engine_past_due_misses m WHERE m.source_write_id = w.id) ORDER BY w.id LIMIT 20`,
    [RULE.since, before],
  );
  for (const w of unlogged.rows) if (failedReminder(w)) faults.push({ kind: 'unlogged_miss', subject: `write ${w.id}`, says: `A reminder failed (audit ${w.id}) and no miss was logged.` });
  const rows = await query<{ miss_id: string; loop_id: string | null; card_ts: string | null; card_error: string | null; classification: Classification | null; decision: Decision | null; created_at: string }>(
    `SELECT m.miss_id, m.loop_id, c.card_ts, c.card_error, c.classification, c.decision, to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM engine_past_due_misses m LEFT JOIN engine_past_due_cards c ON c.miss_id = m.miss_id
      WHERE m.status = 'open' ORDER BY m.created_at DESC LIMIT 100`,
  );
  const age = (m: { created_at: string }) => now.getTime() - Date.parse(m.created_at);
  for (const m of rows.rows) {
    if (!m.card_ts && !m.decision && age(m) > RULE.fault_after_min * 60_000) faults.push({ kind: 'card_not_posted', subject: m.miss_id, says: `${m.miss_id} has no steward card${m.card_error ? ` (${m.card_error})` : ''}.` });
    if (!m.loop_id) faults.push({ kind: 'loop_not_identified', subject: m.miss_id, says: `${m.miss_id}: the reminder names no loop that could be identified, so nothing was written on one.` });
    if (m.classification === 'misdate' && !m.decision) faults.push({ kind: 'misdated_ask', subject: m.miss_id, says: `${m.miss_id}: the reminder was asked for a date already well past.` });
    if ((!m.decision || m.decision === 'escalate') && age(m) > RULE.stale_after_h * 3_600_000) faults.push({ kind: 'undecided_too_long', subject: m.miss_id, says: `${m.miss_id} has been open more than ${RULE.stale_after_h} hours with no settling decision.` });
  }
  const repeats = await query<{ loop_id: string; n: string }>(
    `SELECT loop_id, count(*)::text AS n FROM engine_past_due_misses WHERE loop_id IS NOT NULL AND missed_at > $1 GROUP BY loop_id HAVING count(*) > 1`,
    [new Date(now.getTime() - RULE.repeat_days * 86_400_000).toISOString()],
  );
  for (const r of repeats.rows) faults.push({ kind: 'repeat_on_loop', subject: r.loop_id, says: `${r.loop_id} has ${r.n} past-due misses in ${RULE.repeat_days} days.` });
  return faults;
}

/** What the decisions so far say about the defaults. A proposal only: an SOP or a rule changes when a person says so. */
export async function learning() {
  const r = await query<{ classification: Classification; recommended: Decision; decision: Decision }>(`SELECT classification, recommended, decision FROM engine_past_due_cards WHERE decision IS NOT NULL ORDER BY engine_past_due_cards.decided_at DESC`);
  const kinds = [...new Set(r.rows.map((x) => x.classification))].map((classification) => {
    const mine = r.rows.filter((x) => x.classification === classification);
    const k = learnt(classify({ need_by: null, missed_at: new Date(0).toISOString(), later_reminder: classification === 'superseded', proof: null }).recommended, mine.map((x) => x.decision));
    return { classification, decided: mine.length, followed_the_recommendation: mine.filter((x) => x.recommended === x.decision).length, proposal: k.basis ? `For ${CLASS_WORDS[classification]}: ${k.basis} Propose making ${WORDS[k.recommended].toLowerCase()} the written default. Genie records it in the SOP only once Destiny or Jason say so.` : null };
  });
  return { decided: r.rows.length, followed_the_recommendation: r.rows.filter((x) => x.recommended === x.decision).length, by_kind: kinds };
}

/**
 * The likely answer: the newest loop log line the owner signed, "(Kavin G N)", dated on or after the miss and
 * carrying a Slack link. Someone else's line is not the owner's answer (31 Dec: the first real card proposed
 * Jason's doctrine message), so with no owner named nothing is proposed.
 */
export function proofOnLog(log: unknown, missedAt: string, owner: string | null): string | null {
  if (!owner) return null;
  const who = owner.trim().split(/\s+/)[0].toLowerCase();
  const day = missedAt.slice(0, 10);
  const lines = Array.isArray(log) ? log.map(String) : [];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].slice(0, 10) < day || /PAST-DUE MISS/.test(lines[i])) continue;
    if (!(/^\d{4}-\d{2}-\d{2} \(([^),]+)[),]/.exec(lines[i])?.[1] ?? '').toLowerCase().startsWith(who)) continue;
    const m = SLACK_LINK.exec(lines[i]);
    if (m) return m[0];
  }
  return null;
}

interface LoopRow { id: string; natural_id: string; fields: Record<string, unknown> }
async function loopRow(loopId: string): Promise<LoopRow | null> {
  const r = await query<LoopRow>(`SELECT id::text AS id, natural_id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [loopId]);
  return r.rows[0] ?? null;
}

/** The loop a reminder is about: a full id in the text, else one four-character code that names exactly one loop. */
export async function loopNamedIn(text: string): Promise<string | null> {
  const full = [...new Set(text.match(/LOOP-\d+-[A-Z0-9]{4}/g) ?? [])];
  if (full.length) return full.length === 1 ? full[0] : null;
  const codes = [...new Set(text.match(/\b[A-Z0-9]{4}\b/g) ?? [])];
  if (!codes.length) return null;
  const r = await query<{ natural_id: string }>(`SELECT DISTINCT natural_id FROM engine_loops WHERE right(natural_id, 4) = ANY($1) AND natural_id LIKE 'LOOP-%'`, [codes]);
  return r.rows.length === 1 ? r.rows[0].natural_id : null;
}

async function watchFor(named: string | null, loopId: string | null, thread: string | null): Promise<{ watch_id: string; owner_user_id: string; record_id: string | null } | null> {
  const cols = 'watch_id, owner_user_id, record_id';
  if (named) return (await query<{ watch_id: string; owner_user_id: string; record_id: string | null }>(`SELECT ${cols} FROM engine_decision_watches WHERE watch_id = $1`, [named])).rows[0] ?? null;
  if (!loopId || !thread) return null;
  const r = await query<{ watch_id: string; owner_user_id: string; record_id: string | null }>(`SELECT ${cols} FROM engine_decision_watches WHERE record_id = $1 AND thread_ts = $2 AND status IN ('watching', 'escalated')`, [loopId, thread]);
  return r.rows.length === 1 ? r.rows[0] : null;
}

const lineOnLoop = async (loopId: string, line: string): Promise<void> => {
  const row = await loopRow(loopId);
  if (!row) return;
  const next = appendTo(row.fields.decision_log, [line]);
  if (!next.ok) throw new Error(`decision_log on ${loopId}: ${next.message}`);
  await engineWrite.patchRecord('loops', row.id, { decision_log: next.value }, { endpoint: 'engine:past_due_miss', method: 'ENGINE', key_label: 'in-process', t0: Date.now() }, loopId);
};

const event = (type: string, subject: string, detail: Record<string, unknown>, key: string) =>
  engineEvents.record({ event_type: type, subject_id: subject, lane: 'GENIE', actor: 'dashboard', detail, dedupe_key: key });

export async function read(a: { status?: string | null; loop_id?: string | null; miss_id?: string | null; limit?: number } = {}) {
  const misses = await query<Miss>(
    `SELECT ${MISS_COLS} FROM engine_past_due_misses
      WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR loop_id = $2) AND ($3::text IS NULL OR miss_id = $3)
      ORDER BY engine_past_due_misses.missed_at DESC LIMIT $4`,
    [a.status ?? null, a.loop_id ?? null, a.miss_id ?? null, Math.min(100, a.limit ?? 30)],
  );
  const cards = await query<Card>(`SELECT ${CARD_COLS} FROM engine_past_due_cards WHERE miss_id = ANY($1)`, [misses.rows.map((m) => m.miss_id)]);
  return { ok: true as const, count: misses.rows.length, path_faults: await diagnose(), learning: await learning(), misses: misses.rows.map((m) => ({ ...m, card: cards.rows.find((c) => c.miss_id === m.miss_id) ?? null })) };
}

export function cardBlocks(m: Miss, c: Card): unknown[] {
  const facts = [`*Loop:* ${m.loop_id ?? 'not identified'}`, `*Watch:* ${m.watch_id ?? 'none'}`, `*Owner:* ${m.owner ? `<@${m.owner}>` : 'not on record'}`, `*Need-by:* ${m.need_by ?? 'not stated'}`, `*Missed at:* ${m.missed_at}`, `*Why it failed:* ${m.reason}`];
  const head = [
    { type: 'header', text: { type: 'plain_text', text: 'Past-due miss: a reminder did not go out' } },
    { type: 'section', text: { type: 'mrkdwn', text: `${facts.join('\n')}\n*Reminder:* ${m.reminder_text.slice(0, 1500)}` } },
    { type: 'section', text: { type: 'mrkdwn', text: `This reads as ${CLASS_WORDS[c.classification]}. Recommended: *${WORDS[c.recommended]}*.${c.basis ? `\n_Learned: ${c.basis}_` : ''}${c.proposed_proof ? `\nLikely proof on the loop: <${c.proposed_proof}|Slack message>` : ''}` } },
  ];
  if (c.decision) {
    return [...head, { type: 'context', elements: [{ type: 'mrkdwn', text: `${WORDS[c.decision]} by <@${c.decided_by}> at ${c.decided_at}. Why: ${c.why}${c.watch_result ? ` ${c.watch_result}` : ''}` }] }];
  }
  const button = (d: Decision) => ({ type: 'actions', block_id: `pdm_${d}`, elements: [{ type: 'button', action_id: approvals.ACTION_APPROVE, value: `${c.proposal_id}:${d}`, text: { type: 'plain_text', text: WORDS[d] }, ...(d === c.recommended ? { style: 'primary' } : {}) }] });
  return [
    ...head,
    approvals.whyInput(`${RULE.min_why} characters or more. Satisfied-late: add the proof link. Re-date: add the new date (2027-01-08).`),
    ...DECISIONS.map(button),
    { type: 'context', elements: [{ type: 'mrkdwn', text: `Destiny or Jason decide. ${c.proposal_id} · ${m.miss_id}` }] },
  ];
}

const fallback = (m: Miss) => `Past-due miss ${m.miss_id}: a reminder for ${m.loop_id ?? 'an unnamed item'} did not go out (${m.reason}).`;

/** Posted as Bays, in the reminder's thread: its buttons reach Bays' front door. Claimed first, given back if refused. */
async function postCard(m: Miss, c: Card): Promise<void> {
  if (!m.channel_id || !/^[CG]/.test(m.channel_id)) return;
  const claim = await query(`UPDATE engine_past_due_cards SET card_channel = $2, card_error = NULL WHERE proposal_id = $1 AND card_channel IS NULL`, [c.proposal_id, m.channel_id]);
  if (!claim.rowCount) return;
  const r = await slack.botCall('chat.postMessage', { channel: m.channel_id, thread_ts: m.thread_ts ?? undefined, text: fallback(m), blocks: cardBlocks(m, c), unfurl_links: false });
  if (r.ok && typeof r.ts === 'string') await query(`UPDATE engine_past_due_cards SET card_ts = $2 WHERE proposal_id = $1`, [c.proposal_id, r.ts]);
  else await query(`UPDATE engine_past_due_cards SET card_channel = NULL, card_error = $2 WHERE proposal_id = $1`, [c.proposal_id, String(r.error ?? 'no ts in the answer')]);
}

interface WriteRow { id: string; at: string; outcome: string; detail: string | null; dry_run: boolean; arguments: Record<string, unknown> | null; requester_user_id: string | null }

export type Logged = { ok: true; miss_id: string; created: boolean; card_posted: boolean; card_error: string | null } | { ok: false; reason: string; message: string };

/** Turn one failed schedule_reminder, by its audit id, into a miss, a loop line and a card. Safe to repeat. */
export async function fromWrite(writeId: number): Promise<Logged> {
  const w = (await query<WriteRow>(`SELECT id::text AS id, ${ISO('at')}, outcome, detail, dry_run, arguments, requester_user_id FROM engine_mcp_writes WHERE id = $1 AND tool = 'schedule_reminder'`, [writeId])).rows[0];
  if (!w) return { ok: false, reason: 'not_found', message: `No schedule_reminder call has the audit id ${writeId}.` };
  if (!failedReminder(w)) return { ok: false, reason: 'not_a_failed_reminder', message: `Audit line ${writeId} is ${w.outcome} (${w.detail ?? 'no detail'}), not a reminder that failed.` };
  const a = w.arguments ?? {};
  const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');
  const text = s('text');
  const thread = s('thread_ts') || null;
  const channel = s('channel_id') || null;
  const loopId = s('loop_id') || (await loopNamedIn(text));
  const watch = await watchFor(s('watch_id') || /DW-\d+-[A-Z0-9]{4}/.exec(text)?.[0] || null, loopId, thread);
  const loop = loopId ? await loopRow(loopId) : null;
  const needBy = [s('need_by'), s('post_at')].find((t) => t && !Number.isNaN(Date.parse(t))) ?? null;
  const owner = watch?.owner_user_id || String(loop?.fields['Assignee Slack User ID'] ?? '') || /<@([UW][A-Z0-9]+)/.exec(text)?.[1] || null;
  const missId = `MISS-${writeId}`;
  const ins = await query(
    `INSERT INTO engine_past_due_misses (miss_id, source_write_id, loop_id, watch_id, need_by, missed_at, owner, scope, reason, reminder_text, channel_id, thread_ts, requested_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (source_write_id) DO NOTHING`,
    [missId, writeId, loop?.natural_id ?? loopId, watch?.watch_id ?? null, needBy, w.at, owner, String(loop?.fields.lane_tag ?? '') || null, w.detail, text, channel, thread, w.requester_user_id || s('requester_user_id') || null],
  );
  const created = (ins.rowCount ?? 0) > 0;
  const miss = (await query<Miss>(`SELECT ${MISS_COLS} FROM engine_past_due_misses WHERE source_write_id = $1`, [writeId])).rows[0];

  if (!(await query(`SELECT 1 FROM engine_past_due_cards WHERE miss_id = $1`, [miss.miss_id])).rowCount) {
    const later = await query(
      `SELECT 1 FROM engine_mcp_writes WHERE tool = 'schedule_reminder' AND outcome = 'applied' AND id > $1 AND arguments->>'thread_ts' = $2 AND ($3::text IS NULL OR position(right($3, 4) in arguments->>'text') > 0) LIMIT 1`,
      [writeId, thread, miss.loop_id],
    );
    const ownerName = miss.owner ? (await query<{ n: string | null }>(`SELECT coalesce((SELECT fields->>'name' FROM engine_builder_profiles WHERE natural_id = $1 LIMIT 1), (SELECT owner_name FROM engine_decision_watches WHERE owner_user_id = $1 AND owner_name IS NOT NULL LIMIT 1)) AS n`, [miss.owner])).rows[0]?.n ?? null : null;
    const proof = proofOnLog(loop?.fields.decision_log, miss.missed_at, ownerName);
    const k = classify({ need_by: miss.need_by, missed_at: miss.missed_at, later_reminder: (later.rowCount ?? 0) > 0, proof });
    const l = learnt(k.recommended, await decisionsFor(k.classification));
    await query(`INSERT INTO engine_past_due_cards (proposal_id, miss_id, classification, recommended, proposed_proof, basis) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (miss_id) DO NOTHING`, [`PDM-${writeId}`, miss.miss_id, k.classification, l.recommended, proof, l.basis]);
  }
  if (created) {
    await event('past_due_miss_logged', miss.miss_id, { loop_id: miss.loop_id, watch_id: miss.watch_id, need_by: miss.need_by, owner: miss.owner, scope: miss.scope, reason: miss.reason, write_id: writeId }, `pdm:${writeId}`);
    if (miss.loop_id) await lineOnLoop(miss.loop_id, `${miss.missed_at.slice(0, 10)} (engine, ${miss.miss_id}): PAST-DUE MISS. A reminder${miss.need_by ? ` for ${miss.need_by}` : ''} did not go out (${miss.reason})${miss.watch_id ? `, watch ${miss.watch_id}` : ''}. Open until Destiny or Jason decide it on the steward card.`);
  }
  const card = (await query<Card>(`SELECT ${CARD_COLS} FROM engine_past_due_cards WHERE miss_id = $1`, [miss.miss_id])).rows[0];
  if (!card.card_ts && !card.decision) await postCard(miss, card);
  const after = (await query<Card>(`SELECT ${CARD_COLS} FROM engine_past_due_cards WHERE miss_id = $1`, [miss.miss_id])).rows[0];
  return { ok: true, miss_id: miss.miss_id, created, card_posted: !!after.card_ts, card_error: after.card_error };
}

export type Decided = { ok: true; miss_id: string; decision: Decision; status: Miss['status']; watch_result: string | null; dry_run?: boolean } | { ok: false; reason: string; message: string };

export async function decide(input: { id: string; decision: string; why: string; user_id: string; proof?: string | null; new_need_by?: string | null; new_owner?: string | null; dry_run?: boolean }, now = new Date()): Promise<Decided> {
  const no = (reason: string, message: string): Decided => ({ ok: false, reason, message: `${message} Nothing was changed.` });
  const card = (await query<Card>(`SELECT ${CARD_COLS} FROM engine_past_due_cards WHERE proposal_id = $1 OR miss_id = $1`, [input.id])).rows[0];
  if (!card) return no('not_found', `No past-due miss or steward card is called ${input.id}.`);
  const miss = (await query<Miss>(`SELECT ${MISS_COLS} FROM engine_past_due_misses WHERE miss_id = $1`, [card.miss_id])).rows[0];
  if (!DECIDERS.includes(input.user_id)) return no('not_permitted', 'Only Destiny or Jason decide a past-due miss.');
  if (!(DECISIONS as readonly string[]).includes(input.decision)) return no('bad_decision', `The decision is one of ${DECISIONS.join(', ')}.`);
  const decision = input.decision as Decision;
  if (card.decision && card.decision !== 'escalate') return no('already_decided', `${miss.miss_id} was already decided: ${WORDS[card.decision]} by <@${card.decided_by}>.`);
  const why = (input.why ?? '').trim();
  if (why.length < RULE.min_why) return no('why_required', `Say why, in ${RULE.min_why} characters or more.`);
  let proof: string | null = null;
  let newNeedBy: string | null = null;
  const newOwner = input.new_owner?.trim() || /<@([UW][A-Z0-9]+)/.exec(why)?.[1] || null;
  if (decision === 'close_satisfied_late') {
    proof = input.proof?.trim() || ANY_LINK.exec(why)?.[0] || card.proposed_proof;
    if (!proof || !ANY_LINK.test(proof)) return no('proof_required', 'Satisfied-late needs a link to the answer. Put it in the why.');
  }
  if (decision === 're_date') {
    const given = input.new_need_by?.trim() || /\d{4}-\d{2}-\d{2}(T[0-9:]+(Z|[+-]\d{2}:\d{2}))?/.exec(why)?.[0] || '';
    const at = Date.parse(given);
    if (Number.isNaN(at) || at <= now.getTime()) return no('new_date_required', 'Re-date needs a new date after now, like 2027-01-08.');
    newNeedBy = new Date(at).toISOString();
  }
  const status: Miss['status'] = decision === 'close_satisfied_late' ? 'resolved' : decision === 're_date' ? 'snoozed' : 'open';
  if (input.dry_run) return { ok: true, dry_run: true, miss_id: miss.miss_id, decision, status, watch_result: null };

  const claim = await query(
    `UPDATE engine_past_due_cards SET decision = $2, why = $3, decided_by = $4, decided_at = $5, proof_link = $6, new_need_by = $7, new_owner = $8
      WHERE proposal_id = $1 AND (decision IS NULL OR decision = 'escalate')`,
    [card.proposal_id, decision, why, input.user_id, now.toISOString(), proof, newNeedBy, newOwner],
  );
  if (!claim.rowCount) return no('already_decided', `${miss.miss_id} was decided a moment ago.`);
  await query(`UPDATE engine_past_due_misses SET status = $2 WHERE miss_id = $1`, [miss.miss_id, status]);
  const who = input.user_id === DECIDERS[0] ? 'Destiny' : 'Jason';
  if (miss.loop_id) {
    await lineOnLoop(miss.loop_id, `${now.toISOString().slice(0, 10)} (${who}, ${miss.miss_id}): PAST-DUE MISS DECIDED: ${WORDS[decision]}.${newNeedBy ? ` New need-by ${newNeedBy}.` : ''}${newOwner ? ` New owner <@${newOwner}>.` : ''}${proof ? ` Proof: ${proof}` : ''} Why: ${why}. The miss stays on record.`);
  }

  // The watch closes only on satisfied-late, only with the proof on the loop, and only through its own close.
  let watchResult: string | null = null;
  if (miss.watch_id && decision === 'close_satisfied_late') {
    const loop = miss.loop_id ? await loopRow(miss.loop_id) : null;
    if (!loop || !JSON.stringify(loop.fields).includes(proof!)) watchResult = `${miss.watch_id} stays open: the proof link is not on the loop.`;
    else {
      const c = await decisionWatch.close(miss.watch_id, input.user_id, 'answered', `Satisfied late (${miss.miss_id}): ${why}`, now, proof);
      watchResult = c.ok ? `${miss.watch_id} is closed with the proof.` : `${miss.watch_id} was not closed: ${c.message}`;
    }
  } else if (miss.watch_id && decision === 're_date') {
    const s = await decisionWatch.snooze(miss.watch_id, input.user_id, new Date(newNeedBy!), why, now);
    watchResult = s.ok ? `${miss.watch_id} is snoozed to ${newNeedBy}.` : `${miss.watch_id} was not snoozed: ${s.message}`;
  }
  if (watchResult) await query(`UPDATE engine_past_due_cards SET watch_result = $2 WHERE proposal_id = $1`, [card.proposal_id, watchResult]);
  await event('past_due_miss_decided', miss.miss_id, { decision, by: input.user_id, why, proof, new_need_by: newNeedBy, new_owner: newOwner, watch_id: miss.watch_id, watch_result: watchResult }, `pdm:${miss.miss_id}:${now.getTime()}`);

  if (card.card_ts && card.card_channel) {
    const next = (await query<Card>(`SELECT ${CARD_COLS} FROM engine_past_due_cards WHERE proposal_id = $1`, [card.proposal_id])).rows[0];
    // An escalated card keeps its buttons: the decision that settles it is still to come.
    const blocks = decision === 'escalate' ? cardBlocks(miss, { ...next, decision: null }) : cardBlocks(miss, next);
    const u = await slack.botCall('chat.update', { channel: card.card_channel, ts: card.card_ts, text: fallback(miss), blocks });
    const said = `${WORDS[decision]} by <@${input.user_id}>. Why: ${why}${decision === 'escalate' ? ` <@${DECIDERS[1]}> this needs your call.` : ''}${newNeedBy ? ` New need-by ${newNeedBy}.` : ''}${watchResult ? ` ${watchResult}` : ''}`;
    const p = await slack.botCall('chat.postMessage', { channel: card.card_channel, thread_ts: miss.thread_ts ?? card.card_ts, text: said, unfurl_links: false });
    if (!u.ok || !p.ok) await query(`UPDATE engine_past_due_cards SET card_error = $2 WHERE proposal_id = $1`, [card.proposal_id, `after the decision: update ${u.ok ? 'ok' : u.error}, post ${p.ok ? 'ok' : p.error}`]);
  }
  return { ok: true, miss_id: miss.miss_id, decision, status, watch_result: watchResult };
}

export const isCardId = (id: string) => /^PDM-\d+:[a-z_]+$/.test(id);

/** A button on the card, through the approval route n8n's front door already posts to. The why is the card's own box. */
export async function click(input: { id: string; user_id: string; why: string | null; channel_id: string | null }): Promise<{ status: number; body: Record<string, unknown> }> {
  const [proposal, decision] = input.id.split(':');
  const r = await decide({ id: proposal, decision, why: input.why ?? '', user_id: input.user_id });
  if (!r.ok && input.channel_id) await slack.botCall('chat.postEphemeral', { channel: input.channel_id, user: input.user_id, text: r.message });
  return { status: r.ok ? 200 : r.reason === 'not_found' ? 404 : 200, body: { ...r } };
}

/** Catches a failure whose immediate logging did not run, and a card Slack refused. */
export async function sweep(): Promise<void> {
  const missing = await query<{ id: string; outcome: string; detail: string | null; dry_run: boolean }>(
    `SELECT w.id::text AS id, w.outcome, w.detail, w.dry_run FROM engine_mcp_writes w
      WHERE w.tool = 'schedule_reminder' AND w.outcome IN ('refused', 'failed') AND w.at >= $1
        AND NOT EXISTS (SELECT 1 FROM engine_past_due_misses m JOIN engine_past_due_cards c USING (miss_id) WHERE m.source_write_id = w.id AND (c.card_ts IS NOT NULL OR c.decision IS NOT NULL))
      ORDER BY w.id LIMIT 20`,
    [RULE.since],
  );
  for (const w of missing.rows) if (failedReminder(w)) await fromWrite(Number(w.id));
  await report();
}

/** Each new fault is one engine event; a miss left too long is also said once in its card's thread. */
export async function report(now = new Date()): Promise<void> {
  for (const f of await diagnose(now)) {
    const first = await event('past_due_path_fault', f.subject, { kind: f.kind, says: f.says }, `pdm_fault:${f.kind}:${f.subject}`);
    if (!first.recorded || f.kind !== 'undecided_too_long') continue;
    const c = (await query<{ card_channel: string; card_ts: string; thread_ts: string | null }>(`SELECT c.card_channel, c.card_ts, m.thread_ts FROM engine_past_due_cards c JOIN engine_past_due_misses m ON m.miss_id = c.miss_id WHERE m.miss_id = $1 AND c.card_ts IS NOT NULL`, [f.subject])).rows[0];
    if (c) await slack.botCall('chat.postMessage', { channel: c.card_channel, thread_ts: c.thread_ts ?? c.card_ts, text: `${f.says} <@${DECIDERS[0]}> it still needs a decision on its card.`, unfurl_links: false });
  }
}

export function startSweeping(): void {
  timers.every(() => {
    timers.beat('past due misses');
    void sweep().catch((e) => console.error('[past-due miss] sweep failed:', e instanceof Error ? e.message : e));
  }, 5 * 60_000);
}
