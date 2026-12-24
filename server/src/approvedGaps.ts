/**
 * What an early approval left missing is still asked for (7 Dec 2026, Destiny — Jason in C0AUKTND199 1796668875.416499:
 * "ensure we are not going to miss vital information for these early log approval").
 *
 * When Jason approves a log before its builder fills in what the completeness check found missing, the parked copy is
 * closed (layer0Void.retireOnApproval, 27 Nov 2026) so no second review card follows. That also stopped the builder
 * being asked, so the missing parts were never collected (Kavin's 7 Dec log: proof type and repeat-work answer).
 *
 * Now, for a log approved with `Missing At Approval` on or after SINCE: Bays asks the builder once, in their log
 * channel, for only the missing parts, with one reminder in the same thread after REMIND_AFTER_H. The builder's first
 * reply there is written onto the approved log. No second review, no change to pay, and the approval stands.
 *
 * Fields written on the Codex row (new names, nothing renamed): `Missing After Approval Ask` (where it was asked, or
 * why it could not be), `Missing After Approval Reminded At`, and once answered `Missing After Approval Answer`,
 * `Missing After Approval Answered At`, `Missing After Approval Answer Link`. A reply naming a proof type also fills
 * `Proof Type Answer`, `Proof Type Answered At` and `Proof Type Answer Link`, the fields the proof watch already reads,
 * when they are empty. Events: approved_gap_asked, approved_gap_ask_failed, approved_gap_answered.
 */
import { query } from './pg';
import * as slack from './slack';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import * as timers from './timers';
import { isFormerBuilder } from './sources';

type Obj = Record<string, unknown>;

export const RULE = {
  /** Logs approved before this are not asked (the date this was built). */
  since: '2026-12-07T00:00:00Z',
  /** One reminder in the same thread, this many hours after the ask. Nothing after it. */
  remind_after_h: 24,
  /** Asks are not chased after this many days. */
  give_up_after_d: 7,
};

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** Each missing part and the plain question for it. */
export const QUESTIONS: Record<string, string> = {
  proof_type: 'Proof type: write `proof type: live_natural` (real use) or `proof type: test_forced` (a test you set off yourself), then the EV- or PR id that backs it. One line per claim if there are several.',
  relog: 'Earlier work: write `new` if all of this is new work, or `relog` if it repeats work you already logged, and for a relog the earlier Codex id and what is new.',
  error_fix: 'Error or blocker, and the fix: what broke and how you fixed it.',
  next_step: 'Next step: what you do next on this.',
  mission_fit: 'Mission fit: which part of the mission this moves.',
  commercial: 'Commercial: what this means for a paying customer.',
};

/** `Missing At Approval` ("proof_type, relog", or a label like "Error / blocker + fix") as known keys. Pure. */
export function parseMissing(v: unknown): string[] {
  const raw = Array.isArray(v) ? v.map(str) : str(v).replace(/^\[|\]$/g, '').split(',');
  const out: string[] = [];
  for (const piece of raw) {
    const p = piece.replace(/["']/g, '').trim().toLowerCase();
    if (!p) continue;
    const key = /proof/.test(p) ? 'proof_type' : /relog|repeat/.test(p) ? 'relog' : /error|blocker|fix/.test(p) ? 'error_fix'
      : /next/.test(p) ? 'next_step' : /mission/.test(p) ? 'mission_fit' : /commercial/.test(p) ? 'commercial' : p;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/** What is still missing on the row: a proof type already answered another way is not asked again. Pure. */
export function stillMissing(f: Obj): string[] {
  return parseMissing(f['Missing At Approval']).filter((k) => !(k === 'proof_type' && str(f['Proof Type Answer']).trim()));
}

/** The proof type a reply names, if it names one. Pure. */
export function proofTypeIn(text: string): 'test_forced' | 'live_natural' | null {
  const t = text.toLowerCase();
  const forced = /test[_\s-]?forced|forced[_\s-]?test/.test(t);
  const live = /live[_\s-]?natural|real (use|run|production)|natural(ly)? live/.test(t);
  if (forced && !live) return 'test_forced';
  if (live && !forced) return 'live_natural';
  return null;
}

/** The ask. Pure. */
export function askText(f: Obj, missing: string[], link: string): string {
  const who = str(f['Builder User ID']);
  const sd = str(f['Timestamp']) || str(f['Processed At']);
  const desc = `${str(f['Codex Entry ID']) || str(f['Submission ID'])} (session ${/^\d{4}-\d{2}-\d{2}/.test(sd) ? sd.slice(0, 10) : 'date not recorded'}) ${str(f['Session Description']).slice(0, 120)}`.trim();
  return [
    `${who ? `<@${who}> ` : ''}Your log was approved, and two minutes of your time keeps it complete. It went to review before ${missing.length === 1 ? 'one part was' : 'these parts were'} filled in:`,
    `*Log:* ${desc}`,
    ...missing.map((k) => `• ${QUESTIONS[k] ?? k}`),
    'Reply in this thread and your answer is saved on the approved log. The approval and your pay stay as they are.',
    link,
  ].join('\n');
}

const PUBLIC = (process.env.PUBLIC_DASHBOARD_URL?.trim() || 'https://dashboard.bhanetwork.org').replace(/\/$/, '');
const linkFor = (f: Obj) => `${PUBLIC}/codex/${encodeURIComponent(str(f['Codex Entry ID']) || str(f['Submission ID']))}`;
const permalink = (ch: string, ts: string) => `https://bayshorizonnetwork.slack.com/archives/${ch}/p${ts.replace('.', '')}`;
const CTX = { endpoint: 'approved-gaps', method: 'PATCH', key_label: 'server', note: 'missing parts asked after an early approval' };

async function patch(id: string, fields: Obj): Promise<void> {
  await engineWrite.patchRecord('codex', id, fields, { ...CTX, t0: Date.now() });
}

async function event(type: string, subject: string, detail: Obj, dedupe: string): Promise<void> {
  await engineEvents.record({ event_type: type, subject_id: subject, lane: 'BAYS', actor: 'approved-gaps', source_ref: subject, detail, dedupe_key: dedupe })
    .catch((e) => console.error(`[approved-gaps] event ${type} not written: ${e instanceof Error ? e.message : String(e)}`));
}

/** Ask once. The ask is stored before anything else, so two passes never ask twice; a refused post is tried again. */
async function ask(id: string, f: Obj, opts: { dry_run?: boolean } = {}): Promise<Obj> {
  const sid = str(f['Submission ID']);
  const missing = stillMissing(f);
  if (!missing.length) return { ok: true, submission_id: sid, nothing_missing: true };
  const channel = str(f['Builder Channel ID']);
  const text = askText(f, missing, linkFor(f));
  if (opts.dry_run) return { ok: true, dry_run: true, submission_id: sid, missing, channel: channel || null, text };
  const day = new Date().toISOString().slice(0, 10);
  if (!channel) {
    const why = 'the log carries no Builder Channel ID, so there is no log channel to ask in';
    await patch(id, { 'Missing After Approval Ask': { ok: false, error: why, missing, at: new Date().toISOString() } });
    await event('approved_gap_ask_failed', sid, { reason: why, missing }, `approved_gap_ask_failed:${sid}:${day}`);
    return { ok: false, submission_id: sid, error: why };
  }
  const r = await slack.botCall('chat.postMessage', { channel, text, unfurl_links: false, unfurl_media: false });
  if (!r.ok || !r.ts) {
    const why = `Slack refused the ask: ${str(r.error) || 'no ts'}`;
    await patch(id, { 'Missing After Approval Ask': { ok: false, channel, error: why, missing, at: new Date().toISOString() } });
    await event('approved_gap_ask_failed', sid, { channel, reason: why, missing }, `approved_gap_ask_failed:${sid}:${day}`);
    console.error(`[approved-gaps] ${sid}: ${why}`);
    return { ok: false, submission_id: sid, error: why };
  }
  const prompt = { ok: true, channel, ts: String(r.ts), link: permalink(channel, String(r.ts)), missing, at: new Date().toISOString() };
  await patch(id, { 'Missing After Approval Ask': prompt });
  await event('approved_gap_asked', sid, { builder: str(f['Builder User ID']), missing, link: prompt.link }, `approved_gap_asked:${sid}`);
  return { ok: true, submission_id: sid, asked: true, prompt };
}

/** The builder's first reply in the ask's thread is written onto the log; one reminder if quiet. */
async function collect(id: string, f: Obj): Promise<'answered' | 'reminded' | 'waiting'> {
  const p = (f['Missing After Approval Ask'] ?? {}) as Obj;
  const channel = str(p.channel);
  const ts = str(p.ts);
  const author = str(f['Builder User ID']);
  const sid = str(f['Submission ID']);
  if (!channel || !ts || !author) return 'waiting';
  const r = await slack.botCall('conversations.replies', { channel, ts, limit: 50 }, 'form');
  if (!r.ok) {
    console.error(`[approved-gaps] ${sid}: the ask's thread could not be read: ${str(r.error)}`);
    return 'waiting';
  }
  const msg = ((r.messages as Obj[]) ?? []).find((m) => str(m.ts) !== ts && str(m.user) === author && str(m.text).trim().length >= 3);
  if (msg) {
    const answer = str(msg.text).trim().slice(0, 4000);
    const link = permalink(channel, str(msg.ts));
    const when = new Date(Number(str(msg.ts).split('.')[0]) * 1000).toISOString();
    const fields: Obj = { 'Missing After Approval Answer': answer, 'Missing After Approval Answered At': when, 'Missing After Approval Answer Link': link };
    const pt = proofTypeIn(answer);
    if (pt && !str(f['Proof Type Answer']).trim()) Object.assign(fields, { 'Proof Type Answer': answer, 'Proof Type Answered At': when, 'Proof Type Answer Link': link });
    await patch(id, fields);
    await event('approved_gap_answered', sid, { by: author, link, missing: p.missing ?? null, proof_type: pt }, `approved_gap_answered:${sid}`);
    const ack = await slack.botCall('chat.postMessage', { channel, thread_ts: ts, text: `Thank you. Your answer is saved on the approved log: ${linkFor(f)}`, unfurl_links: false });
    if (!ack.ok) console.error(`[approved-gaps] ${sid}: the answer is saved, but the thank-you was refused: ${str(ack.error)}`);
    return 'answered';
  }
  const age = Date.now() - new Date(str(p.at)).getTime();
  if (!str(f['Missing After Approval Reminded At']) && age >= RULE.remind_after_h * 3_600_000) {
    // Claimed on the row first, so a second pass never reminds twice.
    await patch(id, { 'Missing After Approval Reminded At': new Date().toISOString() });
    const rem = await slack.botCall('chat.postMessage', { channel, thread_ts: ts, text: `<@${author}> a reminder: the parts above are still missing on your approved log. A reply here is all it takes.`, unfurl_links: false });
    if (!rem.ok) console.error(`[approved-gaps] ${sid}: the reminder was refused: ${str(rem.error)}`);
    return 'reminded';
  }
  return 'waiting';
}

const APPROVED_SQL = `lower(coalesce(fields->>'Jason Status', '')) IN ('approved', 'input added')
  AND coalesce(fields->>'Missing At Approval', '') <> '' AND coalesce(fields->>'Jason Reviewed At', '') >= $1`;

/** One pass: ask where nobody has asked (or the ask failed), collect answers and remind once. */
export async function sweep(): Promise<{ asked: number; answered: number; reminded: number }> {
  const out = { asked: 0, answered: 0, reminded: 0 };
  const due = await query<{ id: string; fields: Obj }>(
    `SELECT id::text, fields FROM engine_codex_submissions WHERE ${APPROVED_SQL}
        AND coalesce((fields->'Missing After Approval Ask'->>'ok')::boolean, false) = false ORDER BY id LIMIT 20`,
    [RULE.since],
  );
  for (const r of due.rows) {
    const x = await ask(r.id, r.fields).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }) as Obj);
    if (x.asked) out.asked++;
  }
  const open = await query<{ id: string; fields: Obj }>(
    `SELECT id::text, fields FROM engine_codex_submissions WHERE ${APPROVED_SQL}
        AND (fields->'Missing After Approval Ask'->>'ok')::boolean = true AND NOT (fields ? 'Missing After Approval Answer')
        AND coalesce((fields->'Missing After Approval Ask'->>'batch')::boolean, false) = false
        AND (fields->'Missing After Approval Ask'->>'at')::timestamptz > now() - ($2 || ' days')::interval ORDER BY id LIMIT 30`,
    [RULE.since, String(RULE.give_up_after_d)],
  );
  const b = await collectBatches().catch((e) => { console.error(`[approved-gaps] backlog pass failed: ${e instanceof Error ? e.message : String(e)}`); return { answered: 0, reminded: 0 }; });
  out.answered += b.answered;
  out.reminded += b.reminded;
  for (const r of open.rows) {
    const s = await collect(r.id, r.fields).catch(() => 'waiting' as const);
    if (s === 'answered') out.answered++;
    if (s === 'reminded') out.reminded++;
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  timer = timers.every(() => {
    timers.beat('approved gaps');
    if (busy) return;
    busy = true;
    sweep()
      .then((r) => { if (r.asked || r.answered || r.reminded) console.log(`[approved-gaps] asked ${r.asked}, answered ${r.answered}, reminded ${r.reminded}`); })
      .catch((e) => console.error(`[approved-gaps] pass failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  }, 120_000);
  timer.unref();
}

/** The engine door: ask for one approved log now (`dry_run` shows the ask and posts nothing). */
export async function askBySubmission(b: Obj): Promise<Obj> {
  const sid = str(b.submission_id).trim();
  if (!sid) return { ok: false, reason: 'submission_id_required' };
  const r = await query<{ id: string; fields: Obj }>(`SELECT id::text, fields FROM engine_codex_submissions WHERE natural_id = $1 OR fields->>'Submission ID' = $1 LIMIT 2`, [sid]);
  if (r.rows.length !== 1) return { ok: false, reason: r.rows.length ? 'ambiguous' : 'not_found', message: `${sid} matches ${r.rows.length} Codex rows.` };
  const f = r.rows[0].fields;
  if (!['approved', 'input added'].includes(str(f['Jason Status']).trim().toLowerCase())) return { ok: false, reason: 'not_approved', message: `${sid} is not approved.` };
  if ((f['Missing After Approval Ask'] as Obj | undefined)?.ok === true) return { ok: false, reason: 'already_asked', message: `${sid} was already asked: ${str((f['Missing After Approval Ask'] as Obj).link)}` };
  return ask(r.rows[0].id, f, { dry_run: b.dry_run === true });
}

/* ------------------------------------------------------------------ the backlog (7 Dec 2026, Jason in C0AUKTND199) */
/*
 * Logs approved with gaps before RULE.since were never asked. Jason: one targeted ask per builder, batched by person,
 * listing only that builder's missing parts by log, one reminder at most after 24 hours, replies appended to the
 * original approved logs, no new cards and no pay changes. One message per builder in their log channel, every log in
 * it named by its row number and date; a reply is saved on each log it names (by row number, Submission ID or Codex
 * Entry ID), and a reply naming none goes to the one log still open, if only one is. Each log carries the same
 * `Missing After Approval Ask` with batch: true and its own label, so the tracking read sees it like any other ask.
 */

/** The tracking filter Jason asked to have written down: an approved log whose Missing At Approval is not empty. */
export const GAPS_FILTER =
  "engine_codex_submissions where lower(fields->>'Jason Status') in ('approved','input added') and fields->>'Missing At Approval' is not empty, less a proof type already answered (Proof Type Answer set); open until Missing After Approval Answer is written";

const dateOf = (f: Obj) => (str(f.Timestamp) || str(f['Jason Reviewed At'])).slice(0, 10) || 'undated';
const labelOf = (id: string, f: Obj) => `Log ${id} (${dateOf(f)})`;

/** One builder's ask. Pure. */
export function backlogText(builder: string, logs: { id: string; f: Obj; missing: string[] }[]): string {
  const lines = [
    `<@${builder}> ${logs.length === 1 ? 'one of your approved logs is' : `${logs.length} of your approved logs are`} missing parts. They were approved before these were filled in; two minutes keeps your record complete.`,
    '',
  ];
  for (const l of logs) {
    lines.push(`*${labelOf(l.id, l.f)}:* ${str(l.f['Session Description']).slice(0, 140) || str(l.f['Submission ID'])}`);
    lines.push(...l.missing.map((k) => `   • ${QUESTIONS[k] ?? k}`));
    lines.push(`   ${linkFor(l.f)}`);
  }
  lines.push('', `Reply in this thread and start each answer with the log number (for example "${logs[0].id}: live_natural, run 1234"). Each answer is saved on that approved log. The approvals and your pay stay as they are.`);
  return lines.join('\n');
}

/** Which logs of a batch a reply answers. Pure. */
export function logsNamed(text: string, logs: { id: string; f: Obj }[]): string[] {
  const t = ` ${text} `;
  return logs
    .filter((l) => new RegExp(`(^|[^0-9])${l.id}([^0-9]|$)`).test(t)
      || (str(l.f['Submission ID']) && t.includes(str(l.f['Submission ID'])))
      || (str(l.f['Codex Entry ID']) && t.includes(str(l.f['Codex Entry ID']))))
    .map((l) => l.id);
}

async function backlogRows(builder?: string): Promise<{ id: string; f: Obj; missing: string[] }[]> {
  const r = await query<{ id: string; fields: Obj }>(
    `SELECT id::text, fields FROM engine_codex_submissions
      WHERE lower(coalesce(fields->>'Jason Status', '')) IN ('approved', 'input added')
        AND coalesce(fields->>'Missing At Approval', '') NOT IN ('', '[]')
        AND coalesce(fields->>'Jason Reviewed At', '') < $1
        AND coalesce((fields->'Missing After Approval Ask'->>'ok')::boolean, false) = false
        AND NOT (fields ? 'Missing After Approval Answer')
        AND ($2 = '' OR fields->>'Builder User ID' = $2)
      ORDER BY id`,
    [RULE.since, builder ?? ''],
  );
  return r.rows
    .map((x) => ({ id: x.id, f: x.fields, missing: stillMissing(x.fields) }))
    .filter((x) => x.missing.length && str(x.f['Builder User ID']) && !isFormerBuilder(str(x.f['Builder User ID'])));
}

/** Send the backlog asks: one per builder. `dry_run` returns each message and posts nothing. */
export async function chaseBacklog(b: Obj): Promise<Obj> {
  const rows = await backlogRows(str(b.builder_user_id).trim() || undefined);
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(str(r.f['Builder User ID']), [...(by.get(str(r.f['Builder User ID'])) ?? []), r]);
  const results: Obj[] = [];
  for (const [builder, logs] of by) {
    const channel = str([...logs].reverse().find((l) => str(l.f['Builder Channel ID']))?.f['Builder Channel ID']);
    const text = backlogText(builder, logs);
    const name = str(logs[0].f['Builder Name']) || builder;
    if (b.dry_run !== false) { results.push({ builder, name, channel: channel || null, logs: logs.map((l) => ({ id: l.id, missing: l.missing })), text }); continue; }
    if (!channel) { results.push({ builder, name, ok: false, error: 'no Builder Channel ID on any of their logs' }); continue; }
    const r = await slack.botCall('chat.postMessage', { channel, text, unfurl_links: false, unfurl_media: false });
    if (!r.ok || !r.ts) {
      const why = `Slack refused the ask: ${str(r.error) || 'no ts'}`;
      await event('approved_gap_ask_failed', `backlog:${builder}`, { reason: why, logs: logs.map((l) => l.id) }, `approved_gap_backlog_failed:${builder}:${new Date().toISOString().slice(0, 10)}`);
      results.push({ builder, name, ok: false, error: why });
      continue;
    }
    const ts = String(r.ts);
    const link = permalink(channel, ts);
    const at = new Date().toISOString();
    for (const l of logs) await patch(l.id, { 'Missing After Approval Ask': { ok: true, batch: true, channel, ts, link, missing: l.missing, label: labelOf(l.id, l.f), at } });
    await event('approved_gap_asked', `backlog:${builder}`, { builder, batch: true, logs: logs.map((l) => ({ id: l.id, missing: l.missing })), link }, `approved_gap_backlog:${builder}:${ts}`);
    results.push({ builder, name, ok: true, channel, ts, link, logs: logs.map((l) => ({ id: l.id, missing: l.missing })) });
  }
  return { ok: results.every((x) => x.ok !== false), dry_run: b.dry_run !== false, builders: results.length, logs: rows.length, results };
}

/** Collect the batch asks: save each reply on the logs it names, and remind each builder once. */
async function collectBatches(): Promise<{ answered: number; reminded: number }> {
  const out = { answered: 0, reminded: 0 };
  const r = await query<{ id: string; fields: Obj }>(
    `SELECT id::text, fields FROM engine_codex_submissions
      WHERE (fields->'Missing After Approval Ask'->>'batch')::boolean = true AND NOT (fields ? 'Missing After Approval Answer')
        AND (fields->'Missing After Approval Ask'->>'at')::timestamptz > now() - ($1 || ' days')::interval ORDER BY id LIMIT 60`,
    [String(RULE.give_up_after_d)],
  );
  const batches = new Map<string, { id: string; f: Obj }[]>();
  for (const x of r.rows) {
    const p = x.fields['Missing After Approval Ask'] as Obj;
    const key = `${str(p.channel)}|${str(p.ts)}`;
    batches.set(key, [...(batches.get(key) ?? []), { id: x.id, f: x.fields }]);
  }
  for (const [key, open] of batches) {
    const [channel, ts] = key.split('|');
    const author = str(open[0].f['Builder User ID']);
    const rep = await slack.botCall('conversations.replies', { channel, ts, limit: 200 }, 'form');
    if (!rep.ok) { console.error(`[approved-gaps] backlog thread ${key} could not be read: ${str(rep.error)}`); continue; }
    const mine = ((rep.messages as Obj[]) ?? []).filter((m) => str(m.ts) !== ts && str(m.user) === author && str(m.text).trim().length >= 3);
    let still = [...open];
    for (const m of mine) {
      const text = str(m.text).trim();
      let named = logsNamed(text, still);
      if (!named.length && !logsNamed(text, open).length && still.length === 1) named = [still[0].id];
      if (!named.length) continue;
      const link = permalink(channel, str(m.ts));
      const when = new Date(Number(str(m.ts).split('.')[0]) * 1000).toISOString();
      const pt = proofTypeIn(text);
      for (const id of named) {
        const l = still.find((x) => x.id === id)!;
        const fields: Obj = { 'Missing After Approval Answer': text.slice(0, 4000), 'Missing After Approval Answered At': when, 'Missing After Approval Answer Link': link };
        if (pt && !str(l.f['Proof Type Answer']).trim()) Object.assign(fields, { 'Proof Type Answer': text.slice(0, 4000), 'Proof Type Answered At': when, 'Proof Type Answer Link': link });
        await patch(id, fields);
        await event('approved_gap_answered', str(l.f['Submission ID']), { by: author, link, batch: true, log: id, proof_type: pt }, `approved_gap_answered:${str(l.f['Submission ID'])}`);
        out.answered++;
      }
      still = still.filter((x) => !named.includes(x.id));
      const ack = await slack.botCall('chat.postMessage', { channel, thread_ts: ts, text: `Thank you. Saved on ${named.map((id) => `log ${id}`).join(', ')}.${still.length ? ` Still open: ${still.map((x) => `log ${x.id}`).join(', ')}.` : ' All done.'}`, unfurl_links: false });
      if (!ack.ok) console.error(`[approved-gaps] backlog answer saved, thank-you refused: ${str(ack.error)}`);
    }
    if (!still.length) continue;
    const askedAt = new Date(str((still[0].f['Missing After Approval Ask'] as Obj).at)).getTime();
    const reminded = open.some((x) => str(x.f['Missing After Approval Reminded At']));
    if (!reminded && Date.now() - askedAt >= RULE.remind_after_h * 3_600_000) {
      // Claimed on every open log first, so a second pass never reminds twice.
      const now = new Date().toISOString();
      for (const x of still) await patch(x.id, { 'Missing After Approval Reminded At': now });
      const rem = await slack.botCall('chat.postMessage', { channel, thread_ts: ts, text: `<@${author}> a reminder: ${still.map((x) => `log ${x.id}`).join(', ')} ${still.length === 1 ? 'is' : 'are'} still missing the parts above. A reply here, starting with the log number, is all it takes.`, unfurl_links: false });
      if (!rem.ok) console.error(`[approved-gaps] backlog reminder refused: ${str(rem.error)}`);
      out.reminded++;
    }
  }
  return out;
}

/** The tracking read: every approved log still missing parts, by builder, and where its ask stands. */
export async function report(): Promise<Obj> {
  const r = await query<{ id: string; fields: Obj }>(
    `SELECT id::text, jsonb_build_object('Builder User ID', fields->'Builder User ID', 'Builder Name', fields->'Builder Name',
              'Missing At Approval', fields->'Missing At Approval', 'Proof Type Answer', left(coalesce(fields->>'Proof Type Answer', ''), 40),
              'Missing After Approval Ask', fields->'Missing After Approval Ask', 'Missing After Approval Answer', left(coalesce(fields->>'Missing After Approval Answer', ''), 40),
              'Missing After Approval Reminded At', fields->'Missing After Approval Reminded At', 'Timestamp', fields->'Timestamp', 'Submission ID', fields->'Submission ID') AS fields
       FROM engine_codex_submissions
      WHERE lower(coalesce(fields->>'Jason Status', '')) IN ('approved', 'input added') AND coalesce(fields->>'Missing At Approval', '') NOT IN ('', '[]')
      ORDER BY id`,
  );
  const rows = r.rows.map((x) => {
    const f = x.fields;
    const p = (f['Missing After Approval Ask'] ?? {}) as Obj;
    const answered = !!str(f['Missing After Approval Answer']);
    const missing = stillMissing(f);
    const asked = p.ok === true;
    const expired = asked && !answered && Date.now() - new Date(str(p.at)).getTime() > RULE.give_up_after_d * 86_400_000;
    const state = answered || !missing.length ? 'resolved' : expired ? 'no_answer' : asked ? 'asked' : 'not_asked';
    return { id: x.id, submission_id: str(f['Submission ID']), builder: str(f['Builder Name']) || str(f['Builder User ID']), date: dateOf(f), missing, state, ask: str(p.link) || null, reminded: !!str(f['Missing After Approval Reminded At']) };
  });
  const open = rows.filter((x) => x.state !== 'resolved');
  const by: Record<string, Record<string, number>> = {};
  for (const x of rows) { by[x.builder] ??= { open: 0, not_asked: 0, asked: 0, no_answer: 0, resolved: 0 }; by[x.builder][x.state]++; if (x.state !== 'resolved') by[x.builder].open++; }
  return { filter: GAPS_FILTER, total_open: open.length, by_builder: by, open };
}
