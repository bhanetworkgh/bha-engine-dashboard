/**
 * Condition-sliced pay holds (31 Dec 2026, Destiny; Jason in #bha-pay-reviews C0C24D5PZQE 1798623819.582959).
 *
 * A held share that waits on several things is one `pay_hold` with `pay_hold_conditions`, each an exact fraction of
 * it, proved on its own. `pay_hold_transitions` is the append-only record of every change.
 *
 * Two modes. **shadow** (the default) marks each condition OPEN / MET / AWAITING_DECISION / UNKNOWN and moves no
 * balance. **writer on** releases a MET or WAIVED condition's tranche through payNote.release, the one door money
 * already goes through, in the same transaction as the condition's own row. Only a Slack message Jason wrote turns
 * the writer on; this server reads the message itself.
 *
 * A condition is never MET on a loop's status. It is MET on a named evidence record this module reads.
 */
import { query, withTransaction, type Queryable } from './pg';
import { getMeta, setMeta } from './db';
import * as payNote from './payNote';
import * as heldPay from './heldPay';
import * as engineEvents from './engineEvents';
import * as slack from './slack';
import * as timers from './timers';
import { readThreadAsGenie } from './genieSlack';

export const PROOF_TYPES = ['EV', 'test_forced', 'live_natural', 'hw_event', 'doc_link', 'other'] as const;
export type ProofType = (typeof PROOF_TYPES)[number];
export type State = 'OPEN' | 'MET' | 'AWAITING_DECISION' | 'WAIVED' | 'UNKNOWN';

const JASON = 'U0A9V97949F';
const MODE_KEY = 'pay_hold.writer';
export const ON_LINE = 'PAY HOLD WRITER ON';
export const OFF_LINE = 'PAY HOLD WRITER OFF';
/** Reason tags that are a judgement about behaviour, never cleared by a document. */
const DOCTRINE_REASONS = ['WATCH_PENALTY', 'P1P2_SILENT_MISS', 'P1_NO_MOVEMENT', 'EXTRA_LOG'];
const DOCTRINE_WORDS: Array<[RegExp, string]> = [
  [/\battendance\b/i, 'attendance'],
  [/missed narration/i, 'missed_narration'],
  [/\bhero\b/i, 'hero_behaviour'],
  [/policy violation/i, 'policy_violation'],
  [/\bdispute\b|structural correction/i, 'dispute'],
];

export class PayHoldError extends Error {
  constructor(public reason: string, message: string) {
    super(message);
  }
}

type Obj = Record<string, unknown>;
const s = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const pct = (n: number): string => `${round3(n * 100)}%`;

export interface Linkage {
  /** Any one of these records, held and passing, meets the condition. */
  evidence_ids?: string[];
  /** Words the record's text or proves line must all carry: the event and the date the hold was tied to. */
  must_mention?: string[];
  loop_id?: string;
  /** The held part of the pay note this condition pays, by its own name. */
  part: string;
  /** The key of a condition that must be MET or WAIVED first. */
  depends_on?: string;
}

export interface ConditionSpec {
  key: string;
  description: string;
  num: number;
  den: number;
  required_proof_type: ProofType;
  linkage: Linkage;
  doctrine_tags?: string[];
}

export interface Condition extends ConditionSpec {
  id: number;
  doctrine_tags: string[];
  state: State;
  state_why: string | null;
  proof_ref: string | null;
  released_share: number | null;
  released_at: string | null;
}

export interface Hold {
  id: string;
  submission_id: string;
  codex_entry_id: string | null;
  builder_slack_id: string | null;
  held_share: number;
  reason_code: string | null;
  release_text: string | null;
  created_at: string;
  conditions: Condition[];
}

/** The tags a condition carries: those given, plus what its own words and the hold's reason say. Pure. */
export function doctrineTags(c: ConditionSpec, reason: string | null): string[] {
  const tags = new Set((c.doctrine_tags ?? []).map((t) => s(t, 60)).filter(Boolean));
  if (reason && DOCTRINE_REASONS.includes(reason)) tags.add(reason);
  for (const [re, tag] of DOCTRINE_WORDS) if (re.test(c.description)) tags.add(tag);
  return [...tags];
}

/** Refuses a split whose fractions miss 1, or whose links are missing or name a part twice or not at all. Pure. */
export function checkSpec(conditions: ConditionSpec[], heldParts: string[]): void {
  if (!Array.isArray(conditions) || conditions.length < 2) throw new PayHoldError('too_few_conditions', 'A sliced hold has at least two conditions.');
  const keys = new Set<string>();
  const parts = new Set<string>();
  let num = 0n;
  let den = 1n;
  for (const c of conditions) {
    if (!/^[a-z0-9_]{2,40}$/.test(c.key ?? '') || keys.has(c.key)) throw new PayHoldError('bad_key', `Each condition needs its own short key; "${c.key}" is missing or repeated.`);
    keys.add(c.key);
    if (!Number.isInteger(c.num) || !Number.isInteger(c.den) || c.num <= 0 || c.den <= 0) throw new PayHoldError('bad_fraction', `${c.key}: the fraction is num/den in whole numbers above 0.`);
    num = num * BigInt(c.den) + BigInt(c.num) * den;
    den *= BigInt(c.den);
    if (!PROOF_TYPES.includes(c.required_proof_type)) throw new PayHoldError('bad_proof_type', `${c.key}: required_proof_type is one of ${PROOF_TYPES.join(', ')}.`);
    const ids = c.linkage?.evidence_ids ?? [];
    if (!ids.length || !ids.every((i) => /^EV-\d{10,}-[A-Z0-9]{4}$/.test(i))) throw new PayHoldError('ambiguous_link', `${c.key}: name the evidence record(s) that prove it, by EV- id.`);
    const part = s(c.linkage?.part, 200);
    if (!heldParts.includes(part) || parts.has(part)) throw new PayHoldError('ambiguous_link', `${c.key}: linkage.part must be one held part of the pay note, used once; got "${part}".`);
    parts.add(part);
  }
  if (num !== den) throw new PayHoldError('fractions_not_one', `The fractions add to ${num}/${den}, not 1.`);
  if (parts.size !== heldParts.length) throw new PayHoldError('part_uncovered', `The pay note holds ${heldParts.length} parts; ${parts.size} are covered.`);
  for (const c of conditions) if (c.linkage.depends_on && (!keys.has(c.linkage.depends_on) || c.linkage.depends_on === c.key)) throw new PayHoldError('bad_dependency', `${c.key} depends on "${c.linkage.depends_on}", which is not another condition.`);
}

export interface Proof {
  evidence_id: string;
  test: boolean;
  proof_type: string | null;
  loop_id: string | null;
  author_id: string | null;
  superseded_by: string | null;
  text: string;
}

/** Whether one evidence record meets one condition. Pure. */
export function proofMeets(c: ConditionSpec, p: Proof, builder: string | null): { ok: boolean; why: string } {
  const no = (why: string) => ({ ok: false, why: `${p.evidence_id} ${why}` });
  if (p.test) return no('is a test record');
  if (p.superseded_by) return no(`was replaced by ${p.superseded_by}`);
  if ((c.required_proof_type === 'live_natural' || c.required_proof_type === 'test_forced') && p.proof_type !== c.required_proof_type) return no(`is ${p.proof_type ?? 'of no stated proof type'}, not ${c.required_proof_type}`);
  if (c.linkage.loop_id && p.loop_id !== c.linkage.loop_id) return no(`is not on ${c.linkage.loop_id}`);
  if (p.author_id !== builder && !payNote.DECIDERS[String(p.author_id)]) return no('was written by neither the builder nor Destiny or Jason');
  const missing = (c.linkage.must_mention ?? []).filter((w) => !p.text.toLowerCase().includes(w.toLowerCase()));
  if (missing.length) return no(`does not mention ${missing.join(', ')}`);
  return { ok: true, why: `${p.evidence_id} matches (${p.proof_type ?? 'document'})` };
}

export interface NoteFacts {
  held_share: number;
  released_parts: string[];
}

export interface Verdict {
  key: string;
  state: State;
  why: string;
  proof_ref: string | null;
}

const partKey = (hold: string, key: string): string => `pay_hold:${hold}:${key}`;

/**
 * Every condition's state, from the pay note and the evidence records. `proofs` answers null for a record it could not
 * read, which is UNKNOWN and never a pass. Pure.
 */
export function judge(hold: Hold, note: NoteFacts | null, proofs: Map<string, Proof | null | 'missing'>): Verdict[] {
  const released = round3(hold.conditions.reduce((a, c) => a + (c.released_share ?? 0), 0));
  const drift = !note ? 'the pay note could not be read' : Math.abs(round3(hold.held_share - released) - note.held_share) > 0.0005
    ? `the note holds ${pct(note.held_share)}, but this hold expects ${pct(round3(hold.held_share - released))}: something was released or changed outside the writer`
    : null;
  const done = new Map<string, Verdict>();
  const one = (c: Condition, seen: Set<string>): Verdict => {
    const have = done.get(c.key);
    if (have) return have;
    const v = (state: State, why: string, proof_ref: string | null = c.proof_ref): Verdict => ({ key: c.key, state, why, proof_ref });
    let out: Verdict;
    if (c.released_at) {
      out = note && !note.released_parts.includes(partKey(hold.id, c.key))
        ? v('AWAITING_DECISION', 'it was released and then put back to held; a person decides what happens next')
        : v(c.state === 'WAIVED' ? 'WAIVED' : 'MET', `released ${pct(c.released_share ?? 0)}`);
    } else if (!note) out = v('UNKNOWN', drift!);
    else if (drift) out = v('AWAITING_DECISION', drift);
    else if (c.doctrine_tags.length) out = v('AWAITING_DECISION', `behaviour or doctrine hold (${c.doctrine_tags.join(', ')}): Jason or Destiny decides`);
    else if (c.state === 'WAIVED') out = v('WAIVED', c.state_why ?? 'waived');
    else {
      const dep = c.linkage.depends_on ? hold.conditions.find((x) => x.key === c.linkage.depends_on) : undefined;
      const depState = dep && !seen.has(dep.key) ? one(dep, new Set([...seen, c.key])).state : null;
      if (dep && depState !== 'MET' && depState !== 'WAIVED') out = v('OPEN', `waits on ${dep.key} first`, null);
      else {
        let unread: string | null = null;
        const whys: string[] = [];
        let met: { id: string; why: string } | null = null;
        for (const id of c.linkage.evidence_ids ?? []) {
          const p = proofs.get(id);
          if (p === undefined || p === null) unread = id;
          else if (p === 'missing') whys.push(`${id} is not in the evidence store`);
          else {
            const m = proofMeets(c, p, hold.builder_slack_id);
            if (m.ok) { met = { id, why: m.why }; break; }
            whys.push(m.why);
          }
        }
        out = met ? v('MET', met.why, met.id) : unread ? v('UNKNOWN', `${unread} could not be read`, null) : v('OPEN', whys.join('; ') || 'no proof named', null);
      }
    }
    done.set(c.key, out);
    return out;
  };
  return hold.conditions.map((c) => one(c, new Set()));
}

/** A condition's tranche of the hold. The last one released takes what is left, so rounding never loses a mill. Pure. */
export function tranche(hold: Hold, c: Condition): number {
  const others = hold.conditions.filter((x) => x.id !== c.id && !x.released_at);
  const already = round3(hold.conditions.reduce((a, x) => a + (x.released_share ?? 0), 0));
  return others.length ? round3((hold.held_share * c.num) / c.den) : round3(hold.held_share - already);
}

const HOLD_COLS = `id, submission_id, codex_entry_id, builder_slack_id, held_share::float8 AS held_share, reason_code, release_text,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at`;
const COND_COLS = `id::int AS id, key, description, num, den, required_proof_type, linkage, doctrine_tags, state, state_why, proof_ref,
  released_share::float8 AS released_share, to_char(released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS released_at`;

export async function holds(db: Queryable = { query } as Queryable, lock = false): Promise<Hold[]> {
  const h = await db.query<Omit<Hold, 'conditions'>>(`SELECT ${HOLD_COLS} FROM pay_hold ORDER BY created_at, id${lock ? ' FOR UPDATE' : ''}`);
  const out: Hold[] = [];
  for (const row of h.rows) {
    const c = await db.query<Condition>(`SELECT ${COND_COLS} FROM pay_hold_conditions WHERE hold_id = $1 ORDER BY id`, [row.id]);
    out.push({ ...row, conditions: c.rows });
  }
  return out;
}

async function transition(db: Queryable, t: { hold_id: string | null; condition_id?: number | null; from?: string | null; to: string; actor: string; reason: string; proof_ref?: string | null; released_share?: number | null }): Promise<void> {
  await db.query(
    `INSERT INTO pay_hold_transitions (hold_id, condition_id, from_state, to_state, actor, reason, proof_ref, released_share) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [t.hold_id, t.condition_id ?? null, t.from ?? null, t.to, t.actor, t.reason, t.proof_ref ?? null, t.released_share ?? null],
  );
}

const PROOF_SQL = `SELECT e.evidence_id, e.test, e.proof_type, e.loop_id, e.author_id,
    (SELECT n.evidence_id FROM engine_evidence n WHERE n.supersedes = e.evidence_id LIMIT 1) AS superseded_by,
    coalesce(e.proves,'') || ' ' || coalesce(e.title,'') || ' ' || coalesce(e.text,'') AS text
  FROM engine_evidence e WHERE e.evidence_id = ANY($1::text[])`;

async function factsFor(hold: Hold): Promise<{ note: NoteFacts | null; proofs: Map<string, Proof | null | 'missing'> }> {
  const ids = [...new Set(hold.conditions.flatMap((c) => c.linkage.evidence_ids ?? []))];
  const proofs = new Map<string, Proof | null | 'missing'>();
  try {
    const r = await query<Proof>(PROOF_SQL, [ids]);
    for (const id of ids) proofs.set(id, r.rows.find((p) => p.evidence_id === id) ?? 'missing');
  } catch (e) {
    console.error(`[pay-hold] evidence not read for ${hold.id}: ${(e as Error).message}`);
    for (const id of ids) proofs.set(id, null);
  }
  let note: NoteFacts | null = null;
  try {
    const n = await query<{ held_share: number; released_parts: string[] | null }>(`SELECT held_share::float8 AS held_share, released_parts FROM engine_pay_notes WHERE submission_id = $1`, [hold.submission_id]);
    if (n.rows[0]) note = { held_share: n.rows[0].held_share, released_parts: n.rows[0].released_parts ?? [] };
  } catch (e) {
    console.error(`[pay-hold] pay note not read for ${hold.id}: ${(e as Error).message}`);
  }
  return { note, proofs };
}

export interface Line {
  key: string;
  description: string;
  fraction: string;
  share: number;
  state: State;
  why: string;
  proof_ref: string | null;
  released_share: number | null;
}
export interface HoldReport {
  hold_id: string;
  log: string;
  builder_slack_id: string | null;
  lump_snapshot: number;
  note_holds_now: number | null;
  releasable_now: number;
  missing: string[];
  conditions: Line[];
}

function reportOf(hold: Hold, note: NoteFacts | null, verdicts: Verdict[]): HoldReport {
  const conditions = hold.conditions.map((c) => {
    const v = verdicts.find((x) => x.key === c.key)!;
    return { key: c.key, description: c.description, fraction: `${c.num}/${c.den}`, share: round3((hold.held_share * c.num) / c.den), state: v.state, why: v.why, proof_ref: v.proof_ref, released_share: c.released_share };
  });
  const releasable = conditions.filter((c) => (c.state === 'MET' || c.state === 'WAIVED') && c.released_share === null);
  const sum = releasable.length && releasable.length === conditions.filter((c) => c.released_share === null).length ? note?.held_share ?? 0 : releasable.reduce((a, c) => a + c.share, 0);
  return {
    hold_id: hold.id,
    log: hold.codex_entry_id ?? hold.submission_id,
    builder_slack_id: hold.builder_slack_id,
    lump_snapshot: hold.held_share,
    note_holds_now: note?.held_share ?? null,
    releasable_now: round3(sum),
    missing: conditions.filter((c) => c.state !== 'MET' && c.state !== 'WAIVED').map((c) => `${c.key}: ${c.why}`),
    conditions,
  };
}

export async function writerMode(): Promise<{ on: boolean; by: string | null; at: string | null; source: string | null }> {
  const raw = await getMeta(MODE_KEY);
  if (!raw) return { on: false, by: null, at: null, source: null };
  const m = JSON.parse(raw) as { on?: boolean; by?: string; at?: string; source?: string };
  return { on: m.on === true, by: m.by ?? null, at: m.at ?? null, source: m.source ?? null };
}

/** The shadow read: every sliced hold judged now, and every composite hold not yet sliced. Writes nothing. */
export async function evaluate(): Promise<Obj> {
  const mode = await writerMode();
  const sliced = await holds();
  const reports: HoldReport[] = [];
  for (const h of sliced) {
    const { note, proofs } = await factsFor(h);
    reports.push(reportOf(h, note, judge(h, note, proofs)));
  }
  const have = new Set(sliced.map((h) => h.submission_id));
  const unsliced = (await payNote.held())
    .filter((n) => !have.has(n.submission_id))
    .map((n) => heldPay.itemFor(n))
    .filter((i) => i.parts.length > 1)
    .map((i) => ({ log: i.codex_entry_id ?? i.submission_id, held_share: i.held_share, parts: i.parts.map((p) => ({ what: p.what, share_on_review_weighting: p.share, needs: p.needs })) }));
  const firstBatch = reports.flatMap((r) => r.conditions.filter((c) => (c.state === 'MET' || c.state === 'WAIVED') && c.released_share === null).map((c) => ({ log: r.log, condition: c.key, share: c.share, proof_ref: c.proof_ref })));
  return {
    mode: mode.on ? 'writer_on' : 'shadow',
    writer: mode,
    sliced_holds: reports,
    met_but_still_held: firstBatch,
    composite_holds_not_sliced: unsliced,
    how_to_switch: `Jason writes a Slack message with the line ${ON_LINE}; Jason or Destiny writes ${OFF_LINE}. Apply it with set_pay_hold_writer and the message's link.`,
  };
}

/** Slices one held pay note into conditions. The note is not changed: its snapshot is kept on the hold. */
export async function slice(input: { codex_entry_id?: string; submission_id?: string; conditions: ConditionSpec[]; by: string; reason: string }, opts: { dry_run?: boolean } = {}): Promise<{ written: boolean; hold_id: string; message: string }> {
  if (!payNote.DECIDERS[input.by]) throw new PayHoldError('not_permitted', 'Only Destiny or Jason slice a hold.');
  const note = await payNote.get({ submission_id: input.submission_id ?? '', codex_entry_id: input.codex_entry_id ?? '' });
  if (!note) throw new PayHoldError('no_pay_note', 'That log has no pay note.');
  const id = `PH-${note.submission_id}`;
  if ((await query(`SELECT 1 FROM pay_hold WHERE submission_id = $1`, [note.submission_id])).rows.length) return { written: false, hold_id: id, message: `${id} is already sliced.` };
  if (!(note.held_share > 0) || note.released_share > 0) throw new PayHoldError('not_a_clean_lump', `${note.codex_entry_id} holds ${pct(note.held_share)} and has ${pct(note.released_share)} released; only an untouched hold is sliced.`);
  const conditions = input.conditions.map((c) => ({ ...c, description: s(c.description, 300) }));
  checkSpec(conditions, heldPay.itemFor(note).parts.map((p) => p.what));
  const ids = [...new Set(conditions.flatMap((c) => c.linkage.evidence_ids ?? []))];
  const found = new Set((await query<{ evidence_id: string }>(`SELECT evidence_id FROM engine_evidence WHERE evidence_id = ANY($1::text[]) AND test = false`, [ids])).rows.map((r) => r.evidence_id));
  const lost = ids.filter((i) => !found.has(i));
  if (lost.length) throw new PayHoldError('ambiguous_link', `Not held as real evidence: ${lost.join(', ')}.`);
  if (opts.dry_run) return { written: false, hold_id: id, message: `Dry run: ${id} would hold ${pct(note.held_share)} in ${conditions.length} conditions.` };
  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO pay_hold (id, submission_id, codex_entry_id, builder_slack_id, held_share, reason_code, release_text, snapshot, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, note.submission_id, note.codex_entry_id, note.builder_slack_id, note.held_share, note.reason_tag, note.release_condition, JSON.stringify(note), input.by],
    );
    for (const c of conditions) {
      await db.query(
        `INSERT INTO pay_hold_conditions (hold_id, key, description, num, den, required_proof_type, linkage, doctrine_tags) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id, c.key, c.description, c.num, c.den, c.required_proof_type, JSON.stringify(c.linkage), doctrineTags(c, note.reason_tag)],
      );
    }
    await transition(db, { hold_id: id, to: 'SLICED', actor: input.by, reason: s(input.reason, 600) });
    await engineEvents.record({ event_type: 'pay_hold_sliced', subject_id: note.codex_entry_id ?? note.submission_id, lane: 'BAYS', actor: payNote.DECIDERS[input.by], detail: { hold_id: id, held_share: note.held_share, conditions: conditions.length } }, db);
  });
  return { written: true, hold_id: id, message: `${id}: ${pct(note.held_share)} sliced into ${conditions.length} conditions. No balance moved.` };
}

type Poster = (text: string) => Promise<{ ok?: boolean; error?: string }>;
const post: Poster = (text) => slack.botCall('chat.postMessage', { channel: process.env.PAY_HOLD_CHANNEL?.trim() || 'C0C24D5PZQE', text, unfurl_links: false });

/**
 * One pass: states are judged and written down, and only with the writer on are tranches released. Each release and
 * its condition row commit together; payNote refuses a part twice, so a rerun cannot pay twice.
 */
export async function run(opts: { say?: Poster } = {}): Promise<{ changed: number; released: number; failed: string[] }> {
  const out = { changed: 0, released: 0, failed: [] as string[] };
  for (const h of await holds()) {
    const { note, proofs } = await factsFor(h);
    for (const v of judge(h, note, proofs)) {
      const c = h.conditions.find((x) => x.key === v.key)!;
      if (v.state === c.state && v.proof_ref === c.proof_ref) continue;
      await withTransaction(async (db) => {
        await db.query(`UPDATE pay_hold_conditions SET state = $2, state_why = $3, proof_ref = $4 WHERE id = $1`, [c.id, v.state, v.why, v.proof_ref]);
        await transition(db, { hold_id: h.id, condition_id: c.id, from: c.state, to: v.state, actor: 'pay-hold', reason: v.why, proof_ref: v.proof_ref });
      });
      out.changed++;
    }
  }
  const mode = await writerMode();
  if (!mode.on) return out;
  for (const id of (await holds()).map((h) => h.id)) {
    for (;;) {
      let line: string | null = null;
      try {
        line = await withTransaction(async (db) => {
          // Locked and read again inside the transaction, with the switch: two passes cannot release one tranche.
          const hold = (await holds(db, true)).find((h) => h.id === id)!;
          const m = await getMeta(MODE_KEY, db);
          if (!m || JSON.parse(m).on !== true) return null;
          const { note, proofs } = await factsFor(hold);
          const v = judge(hold, note, proofs);
          const c = hold.conditions.find((x) => !x.released_at && ['MET', 'WAIVED'].includes(v.find((y) => y.key === x.key)!.state));
          if (!c) return null;
          const share = tranche(hold, c);
          const ref = v.find((y) => y.key === c.key)!.proof_ref ?? c.proof_ref;
          const link = ref?.startsWith('EV-') ? `${(process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/+$/, '')}/evidence?doc=${ref}` : ref ?? '';
          await payNote.release(
            { submission_id: hold.submission_id, released_by: mode.by, proof_link: link, share, parts: [c.linkage.part, partKey(hold.id, c.key)], via: 'pay_hold_writer', note: `Pay hold ${hold.id}, condition ${c.key} (${c.num}/${c.den}), satisfied by ${ref}. Writer authorised: ${mode.source}` },
            { db },
          );
          await db.query(`UPDATE pay_hold_conditions SET released_share = $2, released_at = now() WHERE id = $1`, [c.id, share]);
          await transition(db, { hold_id: hold.id, condition_id: c.id, from: c.state, to: 'RELEASED', actor: 'pay-hold', reason: `writer on (${mode.source})`, proof_ref: ref, released_share: share });
          return `*Held pay released* · <@${hold.builder_slack_id}> · ${hold.codex_entry_id ?? hold.submission_id}\n${pct(share)} of a day for "${c.description}", proved by <${link}|${ref}>.`;
        });
      } catch (e) {
        out.failed.push(`${id}: ${(e as Error).message}`);
        await engineEvents.record({ event_type: 'pay_hold_release_refused', subject_id: id, lane: 'BAYS', actor: 'pay-hold', detail: { error: (e as Error).message }, dedupe_key: `pay_hold_refused:${id}:${new Date().toISOString().slice(0, 10)}` }).catch(() => undefined);
        break;
      }
      if (!line) break;
      out.released++;
      const r = await (opts.say ?? post)(line);
      if (!r.ok) out.failed.push(`${id}: released, but Slack refused the post: ${r.error}`);
    }
  }
  if (out.released) {
    const pc = await import('./payCard');
    for (const h of await holds()) if (h.builder_slack_id) pc.refreshUnpaidSoon(h.builder_slack_id);
  }
  return out;
}

/** A person's call on one condition: waive it (its share then releases like a met one) or clear its doctrine tags. */
export async function decide(input: { hold_id: string; key: string; decision: 'waive' | 'clear_doctrine'; by: string; reason: string; proof_link: string }): Promise<{ message: string }> {
  if (!payNote.DECIDERS[input.by]) throw new PayHoldError('not_permitted', 'Only Destiny or Jason decide a condition.');
  if (s(input.reason).length < 8) throw new PayHoldError('missing_reason', 'Say why, in 8 characters or more.');
  if (!/^https:\/\/\S+$/.test(input.proof_link)) throw new PayHoldError('missing_proof', 'proof_link is the https link of the message that records the decision.');
  if (input.decision !== 'waive' && input.decision !== 'clear_doctrine') throw new PayHoldError('bad_decision', 'decision is waive or clear_doctrine.');
  return withTransaction(async (db) => {
    const hold = (await holds(db, true)).find((h) => h.id === input.hold_id);
    const c = hold?.conditions.find((x) => x.key === input.key);
    if (!hold || !c) throw new PayHoldError('not_found', `No condition ${input.key} on ${input.hold_id}.`);
    if (c.released_at) throw new PayHoldError('already_released', `${input.key} was already released.`);
    const to: State = input.decision === 'waive' ? 'WAIVED' : 'OPEN';
    await db.query(`UPDATE pay_hold_conditions SET state = $2, state_why = $3, proof_ref = $4, doctrine_tags = '{}' WHERE id = $1`, [c.id, to, s(input.reason, 600), input.decision === 'waive' ? input.proof_link : null]);
    await transition(db, { hold_id: hold.id, condition_id: c.id, from: c.state, to, actor: input.by, reason: s(input.reason, 600), proof_ref: input.proof_link });
    return { message: `${input.key} on ${hold.id} is ${to}.` };
  });
}

export type ReadMessage = (channel: string, thread: string) => Promise<{ ok: true; messages: Array<{ ts?: string; user?: string; bot_id?: string; text?: string }> } | { ok: false; error: string }>;
const readSlack: ReadMessage = async (channel, thread) => {
  const bays = await slack.botCall('conversations.replies', { channel, ts: thread, limit: 200 }, 'form');
  if (bays.ok && Array.isArray(bays.messages)) return { ok: true, messages: bays.messages as never };
  const genie = await readThreadAsGenie(channel, thread);
  return genie.ok ? { ok: true, messages: genie.messages as never } : { ok: false, error: `Bays: ${String(bays.error)}; ${genie.error}` };
};

/** 'on' or 'off' when one whole line of the message is the switch line, else null. Pure. */
export function switchIn(text: string): 'on' | 'off' | null {
  const lines = text.split('\n').map((l) => l.replace(/<@[^>]+>/g, ' ').replace(/[*_`>.]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase());
  if (lines.includes(OFF_LINE)) return 'off';
  return lines.includes(ON_LINE) ? 'on' : null;
}

/** The writer switch. The server reads the Slack message; its author is who decides. */
export async function setWriter(link: string, read: ReadMessage = readSlack): Promise<{ on: boolean; by: string; message: string }> {
  const m = /archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(?:[^ ]*?[?&]thread_ts=(\d{10}\.\d{6}))?/.exec(link);
  if (!m) throw new PayHoldError('bad_link', 'message_link is the Slack link of the message that turns the writer on or off.');
  const ts = `${m[2]}.${m[3]}`;
  const got = await read(m[1], m[4] ?? ts);
  if (!got.ok) throw new PayHoldError('unreadable', `The message could not be read from Slack: ${got.error}.`);
  const msg = got.messages.find((x) => x.ts === ts);
  if (!msg) throw new PayHoldError('not_found', 'Slack has no message at that link. A reply needs its link with thread_ts.');
  const want = switchIn(String(msg.text ?? ''));
  if (!want) throw new PayHoldError('no_switch_line', `That message has no line reading ${ON_LINE} or ${OFF_LINE}. Nothing changed.`);
  const by = String(msg.user ?? '');
  if (msg.bot_id || !(want === 'on' ? by === JASON : payNote.DECIDERS[by])) throw new PayHoldError('not_permitted', want === 'on' ? 'Only a message Jason wrote turns the writer on.' : 'Only Jason or Destiny turn the writer off.');
  const sent = new Date(Number(ts) * 1000).toISOString();
  await withTransaction(async (db) => {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [MODE_KEY]);
    const prior = await getMeta(MODE_KEY, db);
    const at = prior ? (JSON.parse(prior) as { at?: string }).at : null;
    // An old "on" must never undo a later "off".
    if (at && sent <= at) throw new PayHoldError('older_than_current', 'A newer switch message already stands. Nothing changed.');
    await setMeta(MODE_KEY, JSON.stringify({ on: want === 'on', by, at: sent, source: link }), db);
    await transition(db, { hold_id: null, to: want === 'on' ? 'WRITER_ON' : 'WRITER_OFF', actor: by, reason: 'switch message', proof_ref: link });
  });
  return { on: want === 'on', by, message: want === 'on' ? 'Writer is ON: met conditions are released on the next pass.' : 'Writer is OFF: shadow mode, no balance moves.' };
}

/**
 * The first migration (Jason, same thread): the 30% INSUFFICIENT_PROOF hold on Jegan's 17 Dec log, in equal thirds as
 * he accepted, RS77 gated by R7OT. Refused, and left as one lump, if the note or a linked record does not fit.
 */
export const JEGAN_30 = {
  codex_entry_id: 'CODEX-20261217-jeganathan-stage-one-stability-run',
  conditions: [
    { key: 'dsr_handover', description: 'Board components handed to DSR Systems for soldering', num: 1, den: 3, required_proof_type: 'EV' as ProofType,
      linkage: { part: 'Board components handed to DSR Systems for soldering', evidence_ids: ['EV-1798605953685-Q66H'], must_mention: ['DSR', '17 Dec 2026'] } },
    { key: 'r7ot_401_fix', description: 'R7OT snapshot 401 root cause (October dashboard key) and fix steps: one real production event', num: 1, den: 3, required_proof_type: 'live_natural' as ProofType,
      linkage: { part: 'R7OT snapshot 401 root cause (October dashboard key) and fix steps', evidence_ids: ['EV-1797614959509-JEDV', 'EV-1797659640489-FFLH', 'EV-1797577633990-YDAN'], loop_id: 'LOOP-1797361251290-R7OT' } },
    { key: 'rs77_60_min_run', description: 'RS77 front-half six-check checklist and 60-minute run: one real production event', num: 1, den: 3, required_proof_type: 'live_natural' as ProofType,
      linkage: { part: 'RS77 front-half six-check checklist and proposed 60-minute run on Sat 19 Dec', evidence_ids: ['EV-1798716933706-255H'], loop_id: 'LOOP-1794168643166-RS77', depends_on: 'r7ot_401_fix' } },
  ],
};

export async function boot(): Promise<void> {
  if (!(await payNote.get({ codex_entry_id: JEGAN_30.codex_entry_id }).catch(() => null))) return;
  const r = await slice({ ...JEGAN_30, by: 'U0AEW3TBYH1', reason: "Jason's migration order, C0C24D5PZQE 1798669940.507649: equal thirds, RS77 gated by R7OT" });
  if (r.written) console.log(`[pay-hold] ${r.message}`);
}

export function startSweeping(): void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    timers.beat('pay-hold');
    try {
      const r = await run();
      if (r.changed || r.released || r.failed.length) console.log(`[pay-hold] ${r.changed} state change(s), ${r.released} release(s)${r.failed.length ? `, failed: ${r.failed.join('; ')}` : ''}`);
    } catch (e) {
      console.error(`[pay-hold] pass failed: ${(e as Error).message}`);
    } finally {
      running = false;
    }
  };
  void boot().catch((e) => console.error(`[pay-hold] the first migration was refused: ${(e as Error).message}`)).finally(() => void tick());
  timers.every(() => void tick(), 30 * 60_000).unref();
}
