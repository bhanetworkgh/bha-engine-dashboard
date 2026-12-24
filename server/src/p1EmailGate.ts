/**
 * The P1 client email gate (23 Dec 2026, LOOP-1798055378398-GZ9J; Jason in C0AFR4BH9UH 1798054825.561189; SOP 4dc711f9).
 *
 * No email reaches a P1 pilot buyer unless all three are true at the moment of sending:
 *   (a) the buyer's yes is on record for that address, with its source;
 *   (b) the BHA postal address is set and the email carries it, with the buyer's own stop link;
 *   (c) an approval card for this exact send was approved by someone allowed to, and the words being sent are the words on it.
 *
 * - It sits inside `intake2.sendEmail`, the one function here that emails a buyer, so no caller can skip it. n8n's
 *   own senders ask the same question on `POST /api/engine/p1-email-gate` before Gmail. A gate that cannot answer is a no.
 * - A pilot update is always gated, whatever the flag. Any other email to a P1 buyer has no approval card, so (c) refuses it.
 * - Every refusal is one `p1_email_blocked` event, and one immutable `blocked` row in the touch log where the buyer has a stream.
 * - One exception (SOP 3255c0a9, Jason 23 Dec): the one email that asks for the yes. It needs no yes first, and everything
 *   else still. Only a card of type CONSENT_REQUEST makes it that email; what the sender calls it changes nothing.
 * - What it cannot see: a person writing from their own mailbox.
 */
import { createHash, randomBytes } from 'node:crypto';
import { query, withTransaction } from './pg';
import * as engineEvents from './engineEvents';
import * as pilot from './pilotStream';
import { MIN_WHY } from './approvals';
import * as ask from './pilotConsentRequest';
import type { PilotUpdateMail } from './intake2';

export const SOP = '4dc711f9-7097-4e3b-b1f2-ba309eee5349';
export const PREFIX = 'Blocked by the P1 client email gate: ';

export interface Outgoing { kind: string; send_id: string; to: string; link?: string; update?: PilotUpdateMail | null }
export interface Verdict { allow: boolean; applies: boolean; buyer_intake_id: string | null; reasons: string[] }

/** The kinds that have an approval card. */
const CARDED = ['pilot_update', 'consent_request'];
const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

type LeadRow = { id: string; buyer: string | null };
/** The P1 lead this address belongs to: the address it holds now, the one on its form, or one it was corrected from. */
async function p1Lead(to: string): Promise<LeadRow | null> {
  const r = await query<LeadRow>(
    `SELECT id::text AS id, form_a->>'buyer_intake_id' AS buyer FROM engine_vfarm_leads
      WHERE pilot_flag = 'P1' AND (lower(trim(coalesce(email, ''))) = $1 OR lower(trim(coalesce(form_a->'answers'->>'Email address', ''))) = $1
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(form_a->'email_corrections') = 'array' THEN form_a->'email_corrections' ELSE '[]'::jsonb END) c WHERE lower(trim(coalesce(c->>'from', ''))) = $1))
      ORDER BY created_at LIMIT 1`,
    [norm(to)],
  );
  return r.rows[0] ?? null;
}

/** Reads the records and decides. Writes nothing. */
export async function check(m: Outgoing): Promise<Verdict> {
  const isUpdate = CARDED.includes(m.kind);
  const field = m.kind === 'consent_request' ? 'consent_request' : 'draft';
  const lead = await p1Lead(m.to);
  const byDraft = isUpdate ? (await query<{ buyer_intake_id: string }>(`SELECT buyer_intake_id FROM engine_pilot_streams WHERE ${field}->>'touch_id' = $1`, [m.send_id])).rows[0]?.buyer_intake_id : undefined;
  const buyer = byDraft ?? lead?.buyer ?? null;
  if (!isUpdate && !lead) return { allow: true, applies: false, buyer_intake_id: null, reasons: [] };

  const reasons: string[] = [];
  const s = buyer ? await pilot.streamFor(buyer) : null;
  const d = m.kind === 'consent_request' ? s?.consent_request : s?.draft;
  const card = d?.touch_id === m.send_id && d.approval_id ? ((await query<Card>(`SELECT tool, status, decided_by, decision_why AS why, arguments AS args FROM engine_approvals WHERE approval_id = $1`, [d.approval_id])).rows[0] ?? null) : null;
  const isAsk = m.kind === 'consent_request' && card?.args?.card_type === ask.CARD_TYPE;

  // (a) consent, for the address this email is going to; or, for the one email that asks for it, that it may be asked
  if (!s || norm(s.email) !== norm(m.to)) reasons.push('(a) no pilot stream holds a yes for this address');
  else if (isAsk) {
    const no = await ask.askProblem(s, s.consent_request?.after_failure ?? null);
    if (no) reasons.push(`(a) ${no}`);
    if (!m.update?.before?.includes(ask.NOT_SUBSCRIBED)) reasons.push('(a) the email does not say the buyer is not subscribed yet');
    if (m.link !== pilot.linkFor(pilot.tokenFor(s.buyer_intake_id))) reasons.push("(a) the email does not open the buyer's own yes or no page");
  }
  else {
    const c = await pilot.consentOf(s.lead_id, m.to);
    if (c.state !== 'granted' || !c.source?.trim()) reasons.push(c.state === 'stopped' ? '(a) the buyer asked to stop' : "(a) the buyer's yes to these emails is not on record");
  }

  // (b) postal address and stop link, in the email itself
  const address = pilot.address();
  if (!address) reasons.push('(b) BHA_POSTAL_ADDRESS is not set');
  else if (m.update?.address !== address) reasons.push('(b) this email does not carry the BHA postal address');
  if (!buyer || m.update?.stop_link !== pilot.linkFor(pilot.tokenFor(buyer))) reasons.push("(b) this email does not carry the buyer's own stop link");

  // (c) the card, and the words on it
  const why = await cardProblem(m, d ?? null, card);
  if (why) reasons.push(`(c) ${why}`);
  return { allow: reasons.length === 0, applies: true, buyer_intake_id: buyer, reasons };
}

type Card = { tool: string; status: string; decided_by: string | null; why: string | null; args: Record<string, unknown> };
async function cardProblem(m: Outgoing, d: { touch_id: string; state: string; approval_id?: string | null } | null, card: Card | null): Promise<string | null> {
  if (!CARDED.includes(m.kind)) return `a "${m.kind}" email has no approval card, so it cannot go to a P1 buyer`;
  if (!d || d.touch_id !== m.send_id || d.state !== 'sending') return 'no approved draft is being sent under this id';
  if (!d.approval_id) return 'the draft names no approval card';
  if (!card || card.tool !== 'send_pilot_touch' || card.args?.touch_id !== m.send_id) return `${d.approval_id} is not the approval card for this email`;
  if ((m.kind === 'consent_request') !== (card.args.card_type === ask.CARD_TYPE)) return `the card ${d.approval_id} is not for this type of email`;
  if (card.status !== 'approved' || !card.decided_by) return `the approval card ${d.approval_id} is ${card.status}, not approved`;
  if ((card.why ?? '').trim().length < MIN_WHY) return `the approval card ${d.approval_id} was approved with no why`;
  if (!(await pilot.deciders(m.send_id)).includes(card.decided_by)) return `${card.decided_by} cannot approve this email`;
  if (!m.update || !m.link || sha(pilot.textOf(m.update, m.link)) !== card.args.text_sha256) return `the words are not the ones approved on ${d.approval_id}`;
  return null;
}

/** One refused attempt on the record: always an event, and an immutable touch row where there is a stream. Returns the touch id. */
export async function recordBlock(m: Pick<Outgoing, 'kind' | 'send_id'>, buyer: string | null, reasons: string[], where: string, text: string | null): Promise<string | null> {
  const s = buyer ? await pilot.streamFor(buyer) : null;
  const id = s ? `PTOUCH-${s.buyer_intake_id.replace(/^VFBUYER-/, '')}-BLOCKED-${Date.now().toString(36).toUpperCase()}${randomBytes(2).toString('hex').toUpperCase()}` : null;
  await withTransaction(async (db) => {
    if (s) {
      await db.query(
        `INSERT INTO engine_pilot_touches (touch_id, stream_id, buyer_intake_id, pilot_flag, touch_number, stage, due_at, exact_text_sent, outcome, outcome_reason, next_due, pattern_ref, test, touch_kind)
         VALUES ($1, $2, $3, $4, (SELECT count(*) + 1 FROM engine_pilot_touches WHERE stream_id = $2 AND outcome = 'sent' AND touch_kind = 'update'), $5, $6, NULL, 'blocked', $7, $6, $8, $9, $10)`,
        [id, s.stream_id, s.buyer_intake_id, s.pilot_flag, s.stage, s.next_due.toISOString(), `${reasons.join('; ')} [${m.kind} ${m.send_id}, stopped at ${where}]`, pilot.PATTERN, s.test, m.kind === 'consent_request' ? 'consent_request' : 'update'],
      );
    }
    await engineEvents.record(
      { event_type: 'p1_email_blocked', subject_id: buyer ?? m.send_id, lane: 'VFARM', actor: 'p1 email gate', source_ref: id ?? m.send_id, detail: { kind: m.kind, send_id: m.send_id, reasons, where, touch_id: id, test: s?.test ?? null, text_sha256: text ? sha(text) : null, sop: m.kind === 'consent_request' ? ask.SOP : SOP } },
      db,
    );
  });
  return id;
}

/** The question every sender asks. A refusal is recorded before it is answered; a gate that cannot read or record refuses. */
export async function guard(m: Outgoing, where: string): Promise<Verdict & { touch_id: string | null }> {
  try {
    const v = await check(m);
    if (v.allow) return { ...v, touch_id: null };
    const text = m.update && m.link ? pilot.textOf(m.update, m.link) : null;
    const touch_id = await recordBlock(m, v.buyer_intake_id, v.reasons, where, text);
    console.warn(`[p1-email-gate] blocked ${m.kind} ${m.send_id} at ${where}: ${v.reasons.join('; ')}`);
    return { ...v, touch_id };
  } catch (e) {
    const why = `the gate could not check this email: ${e instanceof Error ? e.message : String(e)}`;
    console.error(`[p1-email-gate] ${m.kind} ${m.send_id} at ${where}: ${why}`);
    return { allow: false, applies: true, buyer_intake_id: null, reasons: [why], touch_id: null };
  }
}
