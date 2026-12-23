/**
 * The one email a P1 buyer may get before their yes: the one that asks for it (23 Dec 2026, LOOP-1798055378398-GZ9J;
 * Jason in C0AFR4BH9UH 1798061920.754429 and 1798062163.495709; SOP 3255c0a9, under 4dc711f9).
 *
 * - It still needs the postal address, the buyer's own stop link, and an approved card holding the exact words. Only
 *   the yes is not required first. The card carries `card_type: CONSENT_REQUEST`, and the P1 email gate reads the type
 *   from the card, never from the sender.
 * - It says the buyer is not subscribed yet and opens the page with a yes and a no.
 * - Once per buyer. Jason approves a real buyer's; on a team test lead Destiny can.
 * - It goes on the approve click. Its touch row is `touch_kind = consent_request`, with the card and the stop link's id.
 */
import { createHash } from 'node:crypto';
import { query, withTransaction } from './pg';
import * as approvals from './approvals';
import * as engineEvents from './engineEvents';
import * as intake2 from './intake2';
import * as mediaPosts from './mediaPosts';
import * as p1EmailGate from './p1EmailGate';
import * as pilot from './pilotStream';
import { callerStore } from './mcp/caller';

export const CARD_TYPE = 'CONSENT_REQUEST';
export const SOP = '3255c0a9-c97b-4739-a9c0-27ff6a09dee6';
/** Every consent request carries this line word for word; the gate refuses one without it. */
export const NOT_SUBSCRIBED = 'You are not subscribed yet. We will only send you updates if you say yes.';
const CHOICE = 'The button opens your own page. Press "Yes, email me updates" if you would like them, or "No, thank you" if not. You can change your mind there at any time.';
const NEVER_AN_OFFER = 'They are progress updates only, never an offer.';
const INTRO = ["I'm Destiny. I work with Jason at Bays Horizon Network on vFarm.", `We would like to send you short emails on how the vFarm work is going, about one a week for now. ${NEVER_AN_OFFER}`];

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
type Result = { ok: boolean; reason: string; message: string; text?: string; card?: string; touch_id?: string };

/** The email, whole. Pure. `intro` replaces the two opening paragraphs and nothing else. */
export function compose(a: { name: string; page: string; address: string; test: boolean; intro?: string[] }): { mail: intake2.PilotUpdateMail; text: string } {
  const mail: intake2.PilotUpdateMail = {
    subject: `${a.test ? '[Test] ' : ''}vFarm progress updates`,
    before: [`Hi ${a.name.trim().split(/\s+/)[0] || 'there'},`, ...(a.intro?.length ? a.intro : INTRO), NOT_SUBSCRIBED],
    button: 'Choose yes or no',
    after: [CHOICE, 'Destiny Arupi'],
    stop_link: a.page,
    stop_label: 'Do not email me about these updates',
    address: a.address,
  };
  return { mail, text: pilot.textOf(mail, a.page) };
}

/** The same word rules as an update. The fixed "never an offer" sentence is not itself an offer. */
async function problems(text: string): Promise<string[]> {
  const body = text.split(NEVER_AN_OFFER).join('');
  const media = await mediaPosts.settleClaims(mediaPosts.claimCheck(body).findings);
  return [...pilot.heldFindings(body).map((f) => f.why), ...media.findings.map((f) => f.why)];
}

/** Why this buyer cannot be asked now, apart from the card and the address. Null when they can. */
export async function askProblem(s: pilot.Stream, afterFailure: string | null): Promise<string | null> {
  const c = await pilot.consentOf(s.lead_id, s.email);
  if (c.state === 'granted') return 'the buyer has already said yes, so there is nothing to ask';
  const stop = await query(`SELECT 1 FROM engine_pilot_consents WHERE lead_id = $1 AND state = 'stopped' LIMIT 1`, [s.lead_id]);
  if (c.state === 'stopped' || stop.rows.length) return 'the buyer asked to stop';
  const r = await query<{ outcome: string }>(`SELECT outcome FROM engine_pilot_touches WHERE buyer_intake_id = $1 AND touch_kind = 'consent_request' AND outcome IN ('sent', 'failed') ORDER BY (outcome = 'sent') DESC LIMIT 1`, [s.buyer_intake_id]);
  if (r.rows[0]?.outcome === 'sent') return 'the one consent request for this buyer has already been sent';
  if (r.rows[0] && !afterFailure) return "an earlier consent request failed and may still have gone: check admin@bhanetwork.org's Sent folder, then ask again with reason saying what you saw";
  return null;
}

/** Makes the one consent request and posts its card. With `preview`, returns the exact words (link masked) and stores nothing. */
export async function request(buyer: string, a: { intro?: string; reason?: string; preview?: boolean }): Promise<Result> {
  const s = await pilot.streamFor(buyer);
  if (!s) return { ok: false, reason: 'not_enrolled', message: `${buyer} is not in the pilot stream.` };
  const intro = (a.intro ?? '').split(/\n+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (intro.some((x) => x.length > 600) || intro.length > 4) return { ok: false, reason: 'intro', message: 'intro is at most 4 paragraphs of 600 characters.' };
  const address = pilot.address();
  const page = pilot.linkFor(pilot.tokenFor(buyer));
  const m = compose({ name: s.full_name ?? '', page, address: address ?? '[postal address not set]', test: s.test, intro });
  const masked = m.text.split(page).join('[their private page]');
  const afterFailure = (a.reason ?? '').trim().length >= 10 ? (a.reason ?? '').trim() : null;
  const gaps = await problems(m.text);
  const no = await askProblem(s, afterFailure);
  if (no) gaps.push(no);
  if (!address) gaps.push('BHA_POSTAL_ADDRESS is not set');
  if (s.status !== 'active' || !s.lead_there || s.closed_at || !s.lead_flag) gaps.push('the buyer is not in an active stream');
  if (!(s.email ?? '').trim()) gaps.push('the lead has no email address');
  const live = s.consent_request;
  if (live && ['approved', 'sending'].includes(live.state) && Date.now() - Date.parse(live.at) < pilot.RULE.stuck_sending_minutes * 60_000) gaps.push(`${live.touch_id} is being sent now`);
  if (gaps.length) return { ok: false, reason: 'not_ready', message: `No consent request was made: ${gaps.join('; ')}.`, text: masked };
  if (a.preview) return { ok: true, reason: 'preview', message: 'Nothing was stored, no card was posted and nothing was sent.', text: masked };

  const touch = `PTOUCH-${buyer.replace(/^VFBUYER-/, '')}-ASK-${Date.now().toString(36).toUpperCase()}`;
  const d: pilot.ConsentRequest = { touch_id: touch, state: 'preparing', at: new Date().toISOString(), mail: m.mail, link: page, text: m.text, sha: sha(m.text), after_failure: afterFailure };
  const u = await query(`UPDATE engine_pilot_streams SET consent_request = $2::jsonb, updated_at = now() WHERE stream_id = $1 AND consent_request IS NOT DISTINCT FROM $3::jsonb RETURNING stream_id`, [s.stream_id, JSON.stringify(d), live ? JSON.stringify(live) : null]);
  if (!u.rowCount) return { ok: false, reason: 'already', message: 'Another consent request is being made for this buyer.' };
  const r = await callerStore.run({ agent: 'genie' }, () =>
    approvals.request({
      tool: 'send_pilot_touch',
      args: { touch_id: touch, text_sha256: d.sha, card_type: CARD_TYPE, channel_id: pilot.CHANNEL() },
      target: touch,
      summary: `${s.test ? '[Test] ' : ''}CONSENT REQUEST: send the one email that asks ${buyer} for their yes. They have not said yes yet, and it goes once only, as soon as it is approved. ${s.test ? 'Team test, nothing goes to a buyer. Destiny or Jason can approve.' : 'Only Jason can approve the exact text.'}\n\n${m.text}`,
    }),
  );
  await query(`UPDATE engine_pilot_streams SET consent_request = $2::jsonb, updated_at = now() WHERE stream_id = $1 AND consent_request->>'touch_id' = $3 AND consent_request->>'state' = 'preparing'`, [s.stream_id, JSON.stringify({ ...d, ...(r.posted ? { state: 'waiting', approval_id: r.row.approval_id } : { state: 'failed', note: r.error }) }), touch]);
  if (!r.posted) return { ok: false, reason: 'card_not_posted', message: `The approval card was not posted: ${r.error}`, text: masked };
  return { ok: true, reason: 'waiting', message: `Waiting for approval: ${r.link}`, text: masked, card: r.link, touch_id: touch };
}

/** Takes back a consent request nobody has decided. Its card can then send nothing, and either approver may clear it. */
export async function withdraw(buyer: string, reason: string, by: string): Promise<Result> {
  const why = reason.replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (why.length < 3) return { ok: false, reason: 'reason', message: 'Say why it is withdrawn.' };
  const u = await query<{ stream_id: string; test: boolean; was: pilot.ConsentRequest }>(
    `WITH old AS (SELECT stream_id, consent_request AS was FROM engine_pilot_streams WHERE buyer_intake_id = $1 AND consent_request->>'state' = 'waiting' FOR UPDATE)
     UPDATE engine_pilot_streams s SET consent_request = NULL, updated_at = now() FROM old WHERE s.stream_id = old.stream_id RETURNING s.stream_id, s.test, old.was`,
    [buyer],
  );
  const s = u.rows[0];
  if (!s) return { ok: false, reason: 'nothing_waiting', message: 'No consent request is waiting for this buyer.' };
  await engineEvents.record({ event_type: 'pilot_consent_request_withdrawn', subject_id: buyer, lane: 'VFARM', actor: by, source_ref: s.was.touch_id, detail: { touch_id: s.was.touch_id, approval_id: s.was.approval_id ?? null, reason: why, test: s.test, sop: SOP } });
  return { ok: true, reason: 'withdrawn', message: `Withdrawn. ${s.was.approval_id} can no longer send anything; deny it to clear its buttons.`, touch_id: s.was.touch_id };
}

const setState = (streamId: string, touch: string, from: string, patch: Record<string, unknown>) =>
  query(`UPDATE engine_pilot_streams SET consent_request = consent_request || $4::jsonb, updated_at = now() WHERE stream_id = $1 AND consent_request->>'touch_id' = $2 AND consent_request->>'state' = $3 RETURNING stream_id`, [streamId, touch, from, JSON.stringify(patch)]);

/** The approve click on the card. It sends at once, through the one door and its gate. */
export async function approve(touchId: string, textSha: string, approver: string): Promise<Result> {
  if (!(await pilot.deciders(touchId)).includes(approver)) return { ok: false, reason: 'not_permitted', message: 'Only Jason can approve this one.' };
  const u = await query<{ buyer_intake_id: string }>(
    `UPDATE engine_pilot_streams SET consent_request = consent_request || jsonb_build_object('state', 'sending', 'approved_by', $3::text, 'at', $4::text), updated_at = now()
      WHERE consent_request->>'touch_id' = $1 AND consent_request->>'sha' = $2 AND consent_request->>'state' = 'waiting' AND status = 'active' RETURNING buyer_intake_id`,
    [touchId, textSha, approver, new Date().toISOString()],
  );
  const s = u.rows[0] ? await pilot.streamFor(u.rows[0].buyer_intake_id) : null;
  const d = s?.consent_request;
  if (!s || !d) return { ok: false, reason: 'changed', message: 'This consent request is no longer waiting: it was replaced, stopped or already decided.' };
  const r = await intake2.sendEmail({ kind: 'consent_request', send_id: touchId, invite_id: s.stream_id, to: (s.email ?? '').trim(), name: s.full_name ?? '', organisation: s.organization_name, link: d.link, by: approver, test: s.test, update: d.mail });
  if (r.error?.startsWith(p1EmailGate.PREFIX)) {
    await setState(s.stream_id, touchId, 'sending', { state: 'blocked', note: r.error });
    await pilot.tell(pilot.DESTINY, s, `(the consent request) was not sent. ${r.error}`);
    return { ok: false, reason: 'held', message: `Not sent. ${r.error}` };
  }
  if (r.outcome !== 'sent') return failed(s, d, r.error ?? 'no reason given');
  await writeTouch(s, d, 'sent', r.gmail_message_id, null);
  return { ok: true, reason: 'sent', message: `Sent (${touchId}, Gmail ${r.gmail_message_id}). It was the one consent request for this buyer. Updates start only if they press yes.` };
}

/** Failed is never retried by itself: it may have gone. */
export async function failed(s: pilot.Stream, d: pilot.ConsentRequest, error: string): Promise<Result> {
  await writeTouch(s, d, 'failed', null, error);
  const inc = await pilot.openIncident(s, d, error);
  await pilot.tell(pilot.DESTINY, s, `(the consent request) did not go out: ${error}. ${inc ? `Incident ${inc}. ` : 'The incident could not be opened either. '}Check admin@bhanetwork.org's Sent folder before asking again.`);
  return { ok: false, reason: 'send_failed', message: `The email did not go: ${error}` };
}

async function writeTouch(s: pilot.Stream, d: pilot.ConsentRequest, outcome: 'sent' | 'failed', gmail: string | null, reason: string | null): Promise<void> {
  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO engine_pilot_touches (touch_id, stream_id, buyer_intake_id, pilot_flag, touch_number, stage, due_at, sent_at, exact_text_sent, claim_check_result, claim_check_at, approved_by, provider_message_id, outcome, outcome_reason, next_due, pattern_ref, test, touch_kind, approval_id, stop_link_id)
       VALUES ($1, $2, $3, $4, 0, $5, $6, $7, $8, 'clean', $6, $9, $10, $11, $12, $13, $14, $15, 'consent_request', $16, (SELECT token_sha256 FROM engine_pilot_streams WHERE stream_id = $2))`,
      [d.touch_id, s.stream_id, s.buyer_intake_id, s.pilot_flag, s.stage, d.at, outcome === 'sent' ? new Date().toISOString() : null, d.text, d.approved_by ?? null, gmail, outcome, reason, s.next_due.toISOString(), pilot.PATTERN, s.test, d.approval_id ?? null],
    );
    await db.query(`UPDATE engine_pilot_streams SET consent_request = consent_request || jsonb_build_object('state', $3::text, 'note', $4::text), updated_at = now() WHERE stream_id = $1 AND consent_request->>'touch_id' = $2`, [s.stream_id, d.touch_id, outcome, reason]);
    await engineEvents.record({ event_type: `pilot_consent_request_${outcome}`, subject_id: s.buyer_intake_id, lane: 'VFARM', actor: d.approved_by ?? 'pilot stream', source_ref: d.touch_id, detail: { touch_id: d.touch_id, touch_kind: 'consent_request', stream_id: s.stream_id, test: s.test, approval_id: d.approval_id ?? null, gmail_message_id: gmail, reason, sop: SOP }, dedupe_key: `pilot_touch:${d.touch_id}` }, db);
  });
}

/** Controlled attempts to send one past the gate, for proof. Team test leads only (checked by pilotStream.attempt). */
export async function attemptMail(s: pilot.Stream, how: string): Promise<{ send_id: string; link: string; mail: intake2.PilotUpdateMail }> {
  const page = pilot.linkFor(pilot.tokenFor(s.buyer_intake_id));
  const mail = s.consent_request?.mail ?? compose({ name: s.full_name ?? '', page, address: pilot.address() ?? '', test: true }).mail;
  return { send_id: s.consent_request?.touch_id ?? `PTOUCH-${s.buyer_intake_id.replace(/^VFBUYER-/, '')}-ATTEMPT`, link: page, mail: { ...mail, ...(how === 'consent_no_address' ? { address: '' } : {}), ...(how === 'consent_no_stop_link' ? { stop_link: '' } : {}) } };
}
