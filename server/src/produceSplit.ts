/**
 * The produce split on a pilot buyer's lead (24 Dec 2026, Destiny — W7H3; Jason in C0ASMPYQLG3
 * 1797554868.072899: "the P2 label and 65/35 split are fields on VFBUYER-WEB-1BBGLD0"). How produce
 * revenue is shared: a share to the BHA waterfall and a share to the buyer, together 100.
 *
 * It sits beside the pilot label (`pilot_flag`, set by pilotStream.setFlag), so it needs one: a split on a
 * buyer nobody has put in a pilot is refused. Only Jason or Destiny set it, with a reason and where it was
 * agreed. A new split replaces the old one, whose figures stay on the `pilot_produce_split_set` event.
 * It is a recorded term, never an offer, an agreement or a payment: it moves no stage and sends nothing.
 */
import { query, withTransaction } from './pg';
import * as engineEvents from './engineEvents';
import * as events from './events';
import { ADMIN_IDS } from './writeGuards';

export interface ProduceSplit { waterfall_pct: number; buyer_pct: number; set_at: string; set_by: string; reason: string; source: string }

export class SplitError extends Error {
  constructor(public status: number, public reason: string, message: string) {
    super(message);
  }
}

const COLS = `produce_waterfall_pct::float8 AS waterfall_pct, produce_buyer_pct::float8 AS buyer_pct, produce_split_at AS set_at, produce_split_by AS set_by, produce_split_reason AS reason, produce_split_source AS source`;

/** The columns as one object, or null where no split is recorded. */
export function fromRow(r: { waterfall_pct: number | null; buyer_pct: number | null; set_at: Date | null; set_by: string | null; reason: string | null; source: string | null } | undefined): ProduceSplit | null {
  if (!r || r.waterfall_pct == null || r.buyer_pct == null || !r.set_at) return null;
  return { waterfall_pct: r.waterfall_pct, buyer_pct: r.buyer_pct, set_at: r.set_at.toISOString(), set_by: r.set_by as string, reason: r.reason as string, source: r.source as string };
}

/** Pure. Two numbers above or at nought that make exactly 100, to two decimals; anything else says why. */
export function checkSplit(waterfall: unknown, buyer: unknown): { waterfall_pct: number; buyer_pct: number } {
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100 && Math.abs(n * 100 - Math.round(n * 100)) < 1e-6;
  if (!ok(waterfall) || !ok(buyer)) throw new SplitError(422, 'bad_split', 'Send waterfall_pct and buyer_pct as numbers from 0 to 100, at most two decimals.');
  if (Math.round(waterfall * 100) + Math.round(buyer * 100) !== 10_000) throw new SplitError(422, 'not_100', `The two shares must make 100; ${waterfall} and ${buyer} do not.`);
  return { waterfall_pct: waterfall, buyer_pct: buyer };
}

export async function setSplit(leadId: string, a: { waterfall_pct: unknown; buyer_pct: unknown; reason: string; source: string; by: string }, opts: { dry_run?: boolean } = {}): Promise<{ before: ProduceSplit | null; after: Omit<ProduceSplit, 'set_at'> }> {
  if (!ADMIN_IDS.includes(a.by)) throw new SplitError(403, 'not_permitted', 'Only Jason or Destiny set the produce split.');
  const pct = checkSplit(a.waterfall_pct, a.buyer_pct);
  if (a.reason.trim().length < 3) throw new SplitError(422, 'reason_required', 'Say why.');
  const source = a.source.trim();
  if (!/^https:\/\/\S+$/.test(source) && !/^(LOOP|EV|DW|CODEX)-\S+$/.test(source)) throw new SplitError(422, 'source_required', 'Send source: the link or record id where the split was agreed.');
  const after = { ...pct, set_by: a.by, reason: a.reason.trim(), source };
  const before = await withTransaction(async (db) => {
    const r = await db.query<Parameters<typeof fromRow>[0] & { buyer: string | null; pilot_flag: string | null; closed: boolean }>(
      `SELECT form_a->>'buyer_intake_id' AS buyer, pilot_flag, closed_at IS NOT NULL AS closed, ${COLS} FROM engine_vfarm_leads WHERE id::text = $1 FOR UPDATE`, [leadId]);
    const lead = r.rows[0];
    if (!lead) throw new SplitError(404, 'not_found', 'No such lead.');
    if (lead.closed) throw new SplitError(409, 'closed', 'That lead is closed.');
    if (!lead.pilot_flag) throw new SplitError(409, 'no_pilot_label', 'That lead has no pilot label. Set it first with pilot_stream (set_flag).');
    const old = fromRow(lead);
    if (opts.dry_run) return old;
    await db.query(
      `UPDATE engine_vfarm_leads SET produce_waterfall_pct = $2, produce_buyer_pct = $3, produce_split_at = now(), produce_split_by = $4, produce_split_reason = $5, produce_split_source = $6 WHERE id::text = $1`,
      [leadId, pct.waterfall_pct, pct.buyer_pct, a.by, after.reason, source]);
    await engineEvents.record({ event_type: 'pilot_produce_split_set', subject_id: lead.buyer ?? leadId, lane: 'VFARM', actor: a.by, source_ref: source, detail: { pilot_flag: lead.pilot_flag, ...pct, reason: after.reason, before: old } }, db);
    return old;
  });
  if (!opts.dry_run) events.changed('vfarm_leads', leadId);
  return { before, after };
}

/** Every lead's split, keyed by lead id, for the Early Access page. */
export async function all(): Promise<Map<string, ProduceSplit>> {
  const r = await query<Parameters<typeof fromRow>[0] & { id: string }>(`SELECT id::text AS id, ${COLS} FROM engine_vfarm_leads WHERE produce_waterfall_pct IS NOT NULL`);
  return new Map(r.rows.map((x) => [x.id, fromRow(x) as ProduceSplit]));
}
