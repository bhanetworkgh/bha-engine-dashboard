/**
 * The Pilot Resonance Stream, v1 (22 Dec 2026, Destiny; Jason's approval in C0AFR4BH9UH 1797967748.754029; spec
 * BHARAG 03417d33): short, regular updates to a pilot or early vFarm buyer, each resting on one real change.
 *
 * - **Enrolment** needs all four: Form 2 (Intake 2) in, a pilot flag on the lead set by Jason or Destiny, the lead
 *   open and not a team test, and no stop from the buyer. A team test lead joins only as a dry run (`pilot_test_run`).
 * - **Nothing is sent without** the buyer's recorded consent, `BHA_POSTAL_ADDRESS`, a clean claim check at the moment
 *   of sending, and a person's click on the exact text. Jason alone approves a buyer's first four sends.
 * - **The words are assembled, never written by a model**: an anchor is a change, why it matters and what is next, put
 *   on record by Jason or Destiny with its loop and evidence record. The draft is those lines, one public post and the
 *   stop link. The n8n workflow lays them out and adds nothing.
 * - **Never an offer**: no price, date, promise or availability. Soil, monitoring and Assist lines are held (HELD).
 * - **Late**: 24 hours past due with no send and no skip tells Destiny, 72 hours tells Jason. A failed email is an
 *   incident and is never retried by itself, because a timed-out send may have gone.
 * - Every touch is one immutable row in `engine_pilot_touches`, a run of one Build Pattern (PATTERN).
 *
 * The timer and the sender are the Form 2 follow-ups' own (intake2.sendEmail, the same mailbox).
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { query, withTransaction } from './pg';
import * as approvals from './approvals';
import * as bharag from './bharag';
import * as engineEvents from './engineEvents';
import * as events from './events';
import * as intake2 from './intake2';
import * as mediaPosts from './mediaPosts';
import * as p1Claims from './mediaP1Claims';
import * as p1EmailGate from './p1EmailGate';
import * as p1Guards from './p1Guards';
import * as consentRequest from './pilotConsentRequest';
import * as mirror from './mirror';
import * as slack from './slack';
import * as timers from './timers';
import { callerStore } from './mcp/caller';
import { brandedPage, escapeHtml as esc, notValidPage } from './intake2Page';

export const JASON = 'U0A9V97949F';
export const DESTINY = 'U0AEW3TBYH1';
export const PATTERN = 'Resonance: Pilot vFarm Touch';
export const FLAGS = ['P1', 'P2', 'EARLY_BUYER'] as const;
/** The numbers of the lane, here and nowhere else. */
export const RULE = { draft_days_before: 2, before_install_days: 7, after_install_days: 30, jason_first: 4, late_destiny_h: 24, late_jason_h: 72, max_words: 120, tick_minutes: 15, stuck_sending_minutes: 10 } as const;
export const CHANNEL = () => process.env.INTAKE2_ALERT_CHANNEL?.trim() || 'C0C36GPEB3L';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export class PilotError extends Error {
  constructor(public status: number, public reason: string, message: string) {
    super(message);
  }
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const base = () => (process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/+$/, '');
const suffix = (buyer: string) => buyer.replace(/^VFBUYER-/, '');
export const address = (): string | null => process.env.BHA_POSTAL_ADDRESS?.trim() || null;

/** The buyer's updates page, made like the Form 2 link: an HMAC of the buyer id, only its hash stored. */
export function tokenFor(buyer: string): string {
  const s = process.env[intake2.SECRET_VAR]?.trim();
  if (!s) throw new PilotError(503, 'not_configured', `${intake2.SECRET_VAR} is not set on this server, so no updates link can be made.`);
  return createHmac('sha256', s).update(`pilot-updates:${buyer}`).digest('base64url');
}
export const linkFor = (token: string) => `${base()}/updates/${token}`;

/* ------------------------------------------------------------------ claims */

/** Lines Jason has not allowed yet, and this lane's own bans. A held line is lifted by changing this list, on his word. */
export const HELD: { id: string; re: RegExp; why: string }[] = [
  { id: 'soil_rule', re: /\bsoil\b/i, why: 'The soil safety line is held until rule 129d8d8d has a real read-back on 7UW6 and doctrine allows it (Jason, 22 Dec 2026).' },
  { id: 'monitored', re: /\bmonitor(s|ed|ing)?\b/i, why: '"Monitored" is held until doctrine explicitly allows it (Jason, 22 Dec 2026).' },
  { id: 'assist', re: /\bassist\b|\bSTOP\s*(\/|and|or)\s*START\b/i, why: 'Assist lines are held until ZDF5 and 0SNO close on real calls and Assist is open for use (Jason, 22 Dec 2026).' },
  { id: 'offer', re: /\b(price[ds]?|pricing|quot(e|es|ed)|discount|offer(s|ed)?|deposit|invoice|reserv(e|ed|ation)|subscri(be|ption)|buy|purchase|pay|payment|for sale|available)\b|[$€£₦]\s?\d/i, why: 'This lane never carries a price or an offer.' },
  { id: 'date_or_promise', re: /\b(guarantee[ds]?|promise[ds]?|we will (ship|install|deliver|have)|ready by|(ships?|delivered|installed|live|done|ready) (by|on|in|next|this)\b)|\b(jan(uary)?|feb(ruary)?|march|april|june|july|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)\s+\d|\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\b(next|this) (week|month|quarter)\b/i, why: 'This lane never gives a date or makes a promise.' },
  { id: 'pilot_running', re: /\bpilot\b[^.!?]{0,40}\b(running|started|under\s*way|live|open|begun)\b/i, why: 'Never say a pilot is running or open (doctrine EA-3).' },
  { id: 'test_rack', re: /\btest\s+(rack|run)\b/i, why: 'A test-rack result needs Jason\'s copy sign-off (his 8 Dec rule), so it is not used here.' },
];

export interface Finding { rule: string; why: string; text: string }
export interface Check { result: 'clean' | 'blocked'; at: string; findings: Finding[] }

/** The words-only half of the check. Pure. */
export function heldFindings(text: string): Finding[] {
  const words = text.replace(/https?:\/\/\S+/gi, ' ');
  return HELD.flatMap((h) => {
    const m = words.match(h.re);
    return m ? [{ rule: h.id, why: h.why, text: m[0] }] : [];
  });
}

const PUBLIC_HOSTS = /^(www\.)?(linkedin\.com|x\.com|facebook\.com|instagram\.com|youtube\.com|bhanetwork\.org)$/i;
/** Only a public page: never the dashboard, never a tagged Early Access link (it could count as a first outside buyer). Pure. */
export function linkProblem(link: string): string | null {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return 'The link is not a web address.';
  }
  if (u.protocol !== 'https:' || !PUBLIC_HOSTS.test(u.hostname)) return `${u.hostname || link} is not a public BHA page or post. An internal link never goes to a client.`;
  if (/[?&]utm_/i.test(u.search)) return 'A tagged signup link never goes in a pilot update.';
  return null;
}

export interface Anchor { anchor_id: string; buyer_intake_id: string; change_line: string; why_line: string; next_line: string; loop_id: string; proof_id: string; media_post_id: string | null; cleared_by: string; retired_at: string | null }

/** The whole check, run on the draft and again at the moment of sending: words, engine claim rules, the P1 board, the proof and the link. */
export async function claimCheck(a: Anchor, link: string, test: boolean): Promise<Check> {
  const text = [a.change_line, a.why_line, a.next_line].join('\n');
  const findings = heldFindings(text);
  const media = await mediaPosts.settleClaims(mediaPosts.claimCheck(text).findings);
  for (const f of media.findings) findings.push({ rule: f.rule, why: f.why, text: f.text });
  const p1 = p1Claims.check([text], p1Claims.claimsIn([text]).length ? await p1Claims.readSnapshot() : null);
  for (const f of p1.findings) findings.push({ rule: f.rule, why: f.why, text: f.claim });
  const bad = linkProblem(link);
  if (bad) findings.push({ rule: 'link', why: bad, text: link });
  const live = await query<{ retired: boolean }>(`SELECT retired_at IS NOT NULL AS retired FROM engine_pilot_anchors WHERE anchor_id = $1`, [a.anchor_id]);
  if (!live.rows[0] || live.rows[0].retired) findings.push({ rule: 'anchor', why: 'This line was retired, so it is no longer used.', text: a.anchor_id });
  findings.push(...(await proofFindings(a.loop_id, a.proof_id, test)));
  return { result: findings.length ? 'blocked' : 'clean', at: new Date().toISOString(), findings };
}

async function proofFindings(loopId: string, proofId: string, test: boolean): Promise<Finding[]> {
  const out: Finding[] = [];
  const loop = await query(`SELECT 1 FROM engine_loops WHERE natural_id = $1 LIMIT 1`, [loopId]);
  if (!loop.rows.length) out.push({ rule: 'loop', why: `No loop is held as ${loopId}.`, text: loopId });
  const ev = await query<{ test: boolean; newer: string | null }>(`SELECT e.test, (SELECT n.evidence_id FROM engine_evidence n WHERE n.supersedes = e.evidence_id LIMIT 1) AS newer FROM engine_evidence e WHERE e.evidence_id = $1`, [proofId]);
  if (!ev.rows[0]) out.push({ rule: 'proof', why: `No evidence record is held as ${proofId}.`, text: proofId });
  else if (ev.rows[0].test && !test) out.push({ rule: 'proof', why: `${proofId} is a test record, so it proves nothing to a buyer.`, text: proofId });
  else if (ev.rows[0].newer) out.push({ rule: 'proof', why: `${proofId} was replaced by ${ev.rows[0].newer}. Put the line on record again against the newer one.`, text: proofId });
  return out;
}

/* --------------------------------------------------------------- the words */

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const first = (name: string) => name.trim().split(/\s+/)[0] || 'there';

/** The exact text a person approves, logged and sent, from the email's own parts. The P1 email gate works it out again from what is about to leave. */
export const textOf = (m: intake2.PilotUpdateMail, link: string): string =>
  [`Subject: ${m.subject}`, ...m.before, `${m.button}: ${link}`, ...m.after, `${m.stop_label ?? 'Stop these updates'}: ${m.stop_link}`, `Bays Horizon Network, ${m.address}`].join('\n\n');

/** The email, assembled from cleared lines. `text` is the exact text approved, logged and sent. Pure. */
export function compose(a: { name: string; anchor: Pick<Anchor, 'change_line' | 'why_line' | 'next_line'>; link: string; stop_link: string; address: string; test: boolean }): { mail: intake2.PilotUpdateMail; text: string; words: number } {
  const mail: intake2.PilotUpdateMail = {
    subject: `${a.test ? '[Test] ' : ''}A vFarm progress update`,
    before: [`Hi ${first(a.name)},`, a.anchor.change_line, a.anchor.why_line],
    button: 'See our post',
    after: [`What we are working on next: ${a.anchor.next_line}`, 'You asked for these updates. To stop them, use the link below or reply to this email.'],
    stop_link: a.stop_link,
    address: a.address,
  };
  const body = [...mail.before, `${mail.button}: ${a.link}`, ...mail.after, `Stop these updates: ${a.stop_link}`];
  return { mail, text: textOf(mail, a.link), words: words(body.join(' ')) };
}

/* -------------------------------------------------------------------- rows */

interface Draft { touch_id: string; touch_number: number; state: 'preparing' | 'waiting' | 'approved' | 'sending' | 'blocked' | 'failed' | 'denied'; at: string; anchor: Anchor; media_post_id: string | null; link: string; text: string; sha: string; check: Check; approval_id?: string | null; approved_by?: string; note?: string }
/** The one email that asks for the buyer's yes, apart from the update draft (pilotConsentRequest.ts). */
export interface ConsentRequest { touch_id: string; state: 'preparing' | 'waiting' | 'approved' | 'sending' | 'sent' | 'blocked' | 'failed'; at: string; mail: intake2.PilotUpdateMail; link: string; text: string; sha: string; approval_id?: string | null; approved_by?: string; note?: string | null; after_failure?: string | null }
export interface Stream {
  stream_id: string; lead_id: string; buyer_intake_id: string; pilot_flag: string; status: 'active' | 'stopped'; stopped_reason: string | null; stage: 'before_install' | 'after_install'; next_due: Date; draft: Draft | null; consent_request: ConsentRequest | null; alerts: Record<string, string>; message_app: string | null; test: boolean; enrolled_at: Date;
  full_name: string | null; email: string | null; organization_name: string | null; closed_at: Date | null; lead_flag: string | null; lead_there: boolean;
}
const STREAM = `SELECT s.*, coalesce(s.greeting, l.full_name) AS full_name, l.email, l.organization_name, l.closed_at, l.pilot_flag AS lead_flag, l.id IS NOT NULL AS lead_there
  FROM engine_pilot_streams s LEFT JOIN engine_vfarm_leads l ON l.id::text = s.lead_id`;

export async function streamFor(buyer: string): Promise<Stream | null> {
  return (await query<Stream>(`${STREAM} WHERE s.buyer_intake_id = $1`, [buyer])).rows[0] ?? null;
}
async function mustStream(buyer: string): Promise<Stream> {
  const s = await streamFor(buyer);
  if (!s) throw new PilotError(404, 'not_enrolled', `${buyer} is not in the pilot stream.`);
  return s;
}

const event = (type: string, s: { buyer_intake_id: string; stream_id: string; test: boolean }, actor: string, detail: Record<string, unknown>, key: string | null) =>
  engineEvents.record({ event_type: type, subject_id: s.buyer_intake_id, lane: 'VFARM', actor, source_ref: s.stream_id, detail: { stream_id: s.stream_id, test: s.test, ...detail }, dedupe_key: key });

/** The newest consent line for the address the lead holds now. A corrected address needs its own yes; a stop holds whatever the address. */
export async function consentOf(leadId: string, email: string | null): Promise<{ state: 'granted' | 'stopped' | 'none'; at: string | null; source: string | null }> {
  const r = await query<{ state: 'granted' | 'stopped'; email: string; at: Date; source: string }>(`SELECT state, email, at, source FROM engine_pilot_consents WHERE lead_id = $1 ORDER BY id DESC LIMIT 1`, [leadId]);
  const c = r.rows[0];
  if (!c || (c.state === 'granted' && c.email !== (email ?? '').trim().toLowerCase())) return { state: 'none', at: null, source: null };
  return { state: c.state, at: c.at.toISOString(), source: c.source };
}

/* ------------------------------------------------------------ flag, enrol */

export async function setFlag(buyer: string, a: { flag: string; reason: string; by: string; first_due?: string | null; test_run?: boolean }): Promise<Stream | null> {
  if (!(FLAGS as readonly string[]).includes(a.flag)) throw new PilotError(422, 'flag', `flag is one of ${FLAGS.join(', ')}.`);
  if (![JASON, DESTINY].includes(a.by)) throw new PilotError(403, 'not_permitted', 'Only Jason or Destiny set the pilot flag.');
  const reason = clean(a.reason, 1000);
  if (reason.length < 3) throw new PilotError(422, 'reason', 'Say why this buyer is flagged.');
  const due = a.first_due ? new Date(a.first_due) : new Date(Date.now() + RULE.before_install_days * DAY);
  if (Number.isNaN(due.getTime())) throw new PilotError(422, 'first_due', 'first_due must be a date, such as 2027-01-08T15:00:00Z.');
  const id = await intake2.leadIdByBuyer(buyer);
  const lead = (await query<{ test: boolean; closed: boolean }>(`SELECT lower(coalesce(email, '')) LIKE '%@bhanetwork.org' AS test, closed_at IS NOT NULL AS closed FROM engine_vfarm_leads WHERE id = $1`, [id])).rows[0];
  if (lead.closed) throw new PilotError(409, 'closed', 'That lead is closed.');
  if (lead.test && !a.test_run) throw new PilotError(409, 'team_test', 'That is a team test lead. It joins only as a dry run: send test_run true.');
  if (!lead.test && a.test_run) throw new PilotError(409, 'real_buyer', 'A dry run is only for a team test lead, never a real buyer.');
  await query(`UPDATE engine_vfarm_leads SET pilot_flag = $2, pilot_flag_at = now(), pilot_flag_by = $3, pilot_flag_reason = $4, pilot_first_due = $5, pilot_test_run = $6 WHERE id = $1`, [id, a.flag, a.by, reason, due.toISOString(), a.test_run === true]);
  await engineEvents.record({ event_type: 'pilot_flag_set', subject_id: buyer, lane: 'VFARM', actor: a.by, detail: { flag: a.flag, reason, first_due: due.toISOString(), test: lead.test } });
  events.changed('vfarm_leads', id);
  await enrol();
  return streamFor(buyer);
}

export async function clearFlag(buyer: string, by: string, reason: string): Promise<void> {
  if (![JASON, DESTINY].includes(by)) throw new PilotError(403, 'not_permitted', 'Only Jason or Destiny clear the pilot flag.');
  const id = await intake2.leadIdByBuyer(buyer);
  await query(`UPDATE engine_vfarm_leads SET pilot_flag = NULL, pilot_flag_at = NULL, pilot_flag_by = NULL, pilot_flag_reason = NULL, pilot_first_due = NULL, pilot_test_run = false WHERE id = $1`, [id]);
  await engineEvents.record({ event_type: 'pilot_flag_cleared', subject_id: buyer, lane: 'VFARM', actor: by, detail: { reason } });
  const s = await streamFor(buyer);
  if (s) await stopStream(s, 'the pilot flag was cleared', by);
  events.changed('vfarm_leads', id);
}

/** Every lead that meets the four conditions and is not in the stream yet, or is back after a stop it has since undone. */
export async function enrol(): Promise<string[]> {
  if (!intake2.configured()) return [];
  const r = await query<{ id: string; buyer: string; pilot_flag: string; pilot_first_due: Date; pilot_test_run: boolean; status: string | null; stopped_reason: string | null }>(
    `SELECT l.id::text AS id, l.form_a->>'buyer_intake_id' AS buyer, l.pilot_flag, l.pilot_first_due, l.pilot_test_run, s.status, s.stopped_reason
       FROM engine_vfarm_leads l LEFT JOIN engine_pilot_streams s ON s.lead_id = l.id::text
      WHERE l.pilot_flag IS NOT NULL AND l.intake_2_completed_at IS NOT NULL AND l.closed_at IS NULL AND l.form_a->>'buyer_intake_id' IS NOT NULL
        AND (lower(coalesce(l.email, '')) LIKE '%@bhanetwork.org') = l.pilot_test_run
        AND (s.stream_id IS NULL OR s.status = 'stopped')
        AND coalesce((SELECT c.state FROM engine_pilot_consents c WHERE c.lead_id = l.id::text ORDER BY c.id DESC LIMIT 1), 'none') <> 'stopped'`,
  );
  const out: string[] = [];
  for (const l of r.rows) {
    const id = `PSTREAM-${suffix(l.buyer)}`;
    const due = new Date(Math.max(l.pilot_first_due.getTime(), l.status ? Date.now() : 0));
    const u = await query(
      `INSERT INTO engine_pilot_streams (stream_id, lead_id, buyer_intake_id, pilot_flag, next_due, token_sha256, test) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (lead_id) DO UPDATE SET status = 'active', stopped_reason = NULL, pilot_flag = EXCLUDED.pilot_flag, next_due = EXCLUDED.next_due, draft = NULL, alerts = '{}'::jsonb, updated_at = now()
         WHERE engine_pilot_streams.status = 'stopped' RETURNING stream_id`,
      [id, l.id, l.buyer, l.pilot_flag, due.toISOString(), sha(tokenFor(l.buyer)), l.pilot_test_run],
    );
    if (!u.rowCount) continue;
    await event('pilot_stream_enrolled', { buyer_intake_id: l.buyer, stream_id: id, test: l.pilot_test_run }, 'pilot stream', { pilot_flag: l.pilot_flag, next_due: due.toISOString(), again: l.status === 'stopped' }, null);
    out.push(l.buyer);
    const p = await slack.botCall('chat.postMessage', { channel: CHANNEL(), unfurl_links: false, text: `${l.pilot_test_run ? '*[Test]* ' : ''}\`${l.buyer}\` is in the pilot update stream (${l.pilot_flag}). First update due ${due.toISOString().slice(0, 10)}. Nothing goes without the buyer's yes and an approval.` });
    if (!p.ok) console.error(`[pilot-stream] ${l.buyer}: the enrolment line was not posted: ${String(p.error)}`);
  }
  return out;
}

async function stopStream(s: Stream, reason: string, actor: string): Promise<void> {
  const u = await query(`UPDATE engine_pilot_streams SET status = 'stopped', stopped_reason = $2, draft = CASE WHEN draft->>'state' = 'sending' THEN draft ELSE NULL END, updated_at = now() WHERE stream_id = $1 AND status = 'active' RETURNING stream_id`, [s.stream_id, reason]);
  if (u.rowCount) await event('pilot_stream_stopped', s, actor, { reason }, null);
}

/* ---------------------------------------------------------------- consent */

export async function recordConsent(buyer: string, state: 'granted' | 'stopped', source: string, by: string): Promise<void> {
  const s = await mustStream(buyer);
  const email = (s.email ?? '').trim().toLowerCase();
  if (!email) throw new PilotError(409, 'no_email', 'That lead has no email address.');
  const why = clean(source, 1000);
  if (why.length < 10) throw new PilotError(422, 'source', 'Say how the buyer said it and where it can be seen (10 characters or more).');
  await query(`INSERT INTO engine_pilot_consents (lead_id, buyer_intake_id, email, state, source, recorded_by) VALUES ($1, $2, $3, $4, $5, $6)`, [s.lead_id, buyer, email, state, why, by]);
  await engineEvents.record({ event_type: 'pilot_consent_recorded', subject_id: buyer, lane: 'VFARM', actor: by, source_ref: s.stream_id, detail: { state, source: why, test: s.test } });
  if (state === 'stopped') await stopStream(s, 'the buyer asked to stop', by);
  else await enrol();
}

async function byToken(token: string): Promise<Stream | null> {
  if (!/^[A-Za-z0-9_-]{30,60}$/.test(token)) return null;
  const s = (await query<Stream>(`${STREAM} WHERE s.token_sha256 = $1`, [sha(token)])).rows[0];
  if (!s || !s.lead_there || !intake2.configured()) return null;
  const want = Buffer.from(tokenFor(s.buyer_intake_id));
  const got = Buffer.from(token);
  return want.length === got.length && timingSafeEqual(want, got) ? s : null;
}

export const APPS = ['Email only', 'WhatsApp', 'Signal'] as const;

/** The buyer's page. A GET changes nothing (mail scanners open links); only the buttons do. */
export async function page(token: string, flash: string | null = null): Promise<string | null> {
  const s = await byToken(token);
  if (!s) return null;
  const c = await consentOf(s.lead_id, s.email);
  const on = c.state === 'granted';
  const btn = (action: string, label: string, plain = false) => `<button class="btn" type="submit" name="action" value="${action}"${plain ? ' style="background:#fff;border-color:#c9c4b4"' : ''}>${label}</button>`;
  const ask = !on && !s.message_app ? `<p><label>If we ever message you elsewhere, what do you prefer?<br><select name="app">${APPS.map((a) => `<option>${a}</option>`).join('')}</select></label></p>` : '';
  const body = `${s.test ? '<div class="banner bad"><strong>Test page.</strong> An internal test, not a real buyer.</div>' : ''}${flash ? `<div class="note">${esc(flash)}</div>` : ''}
<section class="card"><h2>${on ? 'Your updates are on' : c.state === 'stopped' ? 'Your updates are off' : 'Would you like progress updates?'}</h2>
<p>These are short emails about real progress on vFarm that matters to the setup you told us about: about one a week for now, and less often later. They are never an offer or a request for payment.</p>
<form method="post">${ask}${on ? btn('stop', 'Stop these updates') : `${btn('yes', 'Yes, email me updates')} ${c.state === 'none' ? btn('stop', 'No, thank you', true) : ''}`}</form></section>
<footer><strong>Bays Horizon Network</strong>${address() ? ` · ${esc(address()!)}` : ''} · questions: <a href="mailto:admin@bhanetwork.org">admin@bhanetwork.org</a></footer>`;
  return brandedPage('Progress updates', `vFarm progress updates, ${first(s.full_name ?? '')}`, 'You choose whether we send these, and you can change it here at any time.', body);
}
export const notValid = notValidPage;

export async function act(token: string, action: unknown, app: unknown): Promise<string | null> {
  const s = await byToken(token);
  if (!s) return null;
  if (action !== 'yes' && action !== 'stop') throw new PilotError(422, 'action', 'Choose yes or stop.');
  if (action === 'yes' && !s.message_app && (APPS as readonly unknown[]).includes(app)) await query(`UPDATE engine_pilot_streams SET message_app = $2 WHERE stream_id = $1`, [s.stream_id, app]);
  await recordConsent(s.buyer_intake_id, action === 'yes' ? 'granted' : 'stopped', 'The buyer pressed the button on their own updates page', 'buyer');
  return action === 'yes' ? 'Thank you. We will email you when there is real progress to share.' : 'Done. We will not send you any more of these updates.';
}

/* ---------------------------------------------------------------- anchors */

export async function addAnchor(buyer: string, a: { change: string; why: string; next: string; loop_id: string; proof_id: string; media_post_id?: string | null; source: string; by: string }): Promise<Anchor> {
  const s = await mustStream(buyer);
  if (![JASON, DESTINY].includes(a.by)) throw new PilotError(403, 'not_permitted', 'Only Jason or Destiny put a line on record.');
  const v = { change: clean(a.change, 300), why: clean(a.why, 300), next: clean(a.next, 200), source: clean(a.source, 500) };
  if (v.change.length < 10 || v.why.length < 10 || v.next.length < 10) throw new PilotError(422, 'lines', 'change, why and next each need 10 characters or more.');
  if (v.source.length < 3) throw new PilotError(422, 'source', 'Say where this line was cleared.');
  const held = [...heldFindings([v.change, v.why, v.next].join('\n')), ...(await proofFindings(a.loop_id, a.proof_id, s.test))];
  if (held.length) throw new PilotError(409, 'not_allowed', held.map((h) => h.why).join(' '));
  const id = `PANCHOR-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  await query(`INSERT INTO engine_pilot_anchors (anchor_id, buyer_intake_id, change_line, why_line, next_line, loop_id, proof_id, media_post_id, cleared_by, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, buyer, v.change, v.why, v.next, a.loop_id, a.proof_id, a.media_post_id || null, a.by, v.source]);
  return (await query<Anchor>(`SELECT * FROM engine_pilot_anchors WHERE anchor_id = $1`, [id])).rows[0];
}

/** The oldest cleared line this buyer has not had yet. */
async function nextAnchor(s: Stream): Promise<Anchor | null> {
  const r = await query<Anchor>(
    `SELECT a.* FROM engine_pilot_anchors a WHERE a.buyer_intake_id = $1 AND a.retired_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM engine_pilot_touches t WHERE t.outcome = 'sent' AND t.anchor->>'anchor_id' = a.anchor_id) ORDER BY a.cleared_at LIMIT 1`,
    [s.buyer_intake_id],
  );
  return r.rows[0] ?? null;
}

type PostRow = { post_id: string; card: Record<string, unknown>; platforms: Record<string, { text?: string; thread?: string[]; posted_url?: string | null; decision?: string }> };
/** A live, approved public post whose words still pass today. The one the anchor names, else the newest one this buyer has not had. */
async function pickPost(s: Stream, named: string | null): Promise<{ post_id: string; link: string } | null> {
  const r = await query<PostRow>(
    `SELECT post_id, card, platforms FROM engine_media_posts p WHERE test = false AND platforms::text LIKE '%"posted_url": "http%' AND ($1::text IS NULL OR post_id = $1)
       AND NOT EXISTS (SELECT 1 FROM engine_pilot_touches t WHERE t.stream_id = $2 AND t.outcome = 'sent' AND t.media_twin_post_id = p.post_id) AND ($1::text IS NOT NULL OR occasion = 'build_update') ORDER BY created_at DESC LIMIT 40`,
    [named, s.stream_id],
  );
  for (const p of r.rows) {
    for (const k of ['linkedin', 'x', 'facebook', 'instagram']) {
      const d = p.platforms[k];
      if (!d?.posted_url || d.decision !== 'approved' || linkProblem(d.posted_url)) continue;
      const all = [d.text ?? '', ...(d.thread ?? [])];
      // A post carrying the tagged sign-up link is never used: a pilot who follows it could be counted as the first outside buyer (QI6J).
      if (all.some((t) => /[?&]utm_/i.test(t))) continue;
      // The public post is judged by the public rules. Without a named post only a build update is picked. A test-rack or system-test post is only ever used when a person names it.
      if (!named && /\btest\s+(rack|run)\b|SYSTEM TEST/i.test(all.join(' '))) break;
      const c = await mediaPosts.settleClaims(mediaPosts.postClaimCheck(p.card, d.text ?? '', d.thread ?? []).findings);
      const p1 = p1Claims.claimsIn(all).length ? p1Claims.check(all, await p1Claims.readSnapshot()) : { ok: true };
      if (c.status === 'clean' && p1.ok) return { post_id: p.post_id, link: d.posted_url };
    }
  }
  return null;
}

/* ------------------------------------------------------- draft and approve */

export async function deciders(touchId: unknown): Promise<string[]> {
  // The one email that asks for a yes is Jason's, always, on a real buyer (SOP 3255c0a9).
  const ask = await query<{ test: boolean }>(`SELECT test FROM engine_pilot_streams WHERE consent_request->>'touch_id' = $1`, [String(touchId ?? '')]);
  if (ask.rows[0]) return ask.rows[0].test ? [DESTINY, JASON] : [JASON];
  const r = await query<{ test: boolean; n: number }>(`SELECT test, (draft->>'touch_number')::int AS n FROM engine_pilot_streams WHERE draft->>'touch_id' = $1`, [String(touchId ?? '')]);
  const d = r.rows[0];
  // A draft that is gone can no longer be sent by anyone (`approve` refuses it), so its old card may be cleared by either.
  return !d || d.test || d.n > RULE.jason_first ? [DESTINY, JASON] : [JASON];
}
approvals.setApproverRule('send_pilot_touch', (args) => deciders(args.touch_id));

/** What stands between this stream and a send, in words. Empty when nothing does. */
export async function missing(s: Stream): Promise<string[]> {
  const out: string[] = [];
  if (!s.lead_there) return ['the lead no longer exists'];
  if (s.status !== 'active') out.push(`the stream is stopped: ${s.stopped_reason}`);
  if (s.closed_at) out.push('the lead is closed');
  if (!s.lead_flag) out.push('the lead has no pilot flag');
  const c = await consentOf(s.lead_id, s.email);
  if (c.state !== 'granted') out.push(c.state === 'stopped' ? 'the buyer asked to stop' : "the buyer's yes to these emails is not on record");
  if (!address()) out.push('BHA_POSTAL_ADDRESS is not set, and every update must carry it');
  return out;
}

/** The next touch: anchor, post, words, claim check, and the approval card. Never sends. */
export async function draft(buyer: string): Promise<{ ok: boolean; reason: string; message: string; draft?: Draft; card?: string }> {
  const s = await mustStream(buyer);
  const gaps = await missing(s);
  if (gaps.length) return { ok: false, reason: 'not_ready', message: `No draft was made: ${gaps.join('; ')}.` };
  if (s.draft && ['approved', 'sending'].includes(s.draft.state)) return { ok: false, reason: 'already', message: `${s.draft.touch_id} is already ${s.draft.state}.` };
  const anchor = await nextAnchor(s);
  if (!anchor) return { ok: false, reason: 'no_anchor', message: 'No draft was made: there is no unused true line on record for this buyer.' };
  const post = await pickPost(s, anchor.media_post_id);
  if (!post) return { ok: false, reason: 'no_post', message: 'No draft was made: no live public post passes the claim check today.' };
  const seq = (await query<{ sent: string; rows: string }>(`SELECT count(*) FILTER (WHERE outcome = 'sent' AND touch_kind = 'update') AS sent, count(*) AS rows FROM engine_pilot_touches WHERE stream_id = $1`, [s.stream_id])).rows[0];
  const n = Number(seq.sent) + 1;
  const mail = compose({ name: s.full_name ?? '', anchor, link: post.link, stop_link: linkFor(tokenFor(buyer)), address: address() ?? 'postal address not set (test)', test: s.test });
  const check = await claimCheck(anchor, post.link, s.test);
  if (mail.words >= RULE.max_words) check.findings.push({ rule: 'length', why: `The email is ${mail.words} words; it must be under ${RULE.max_words}.`, text: '' });
  if (check.findings.length) check.result = 'blocked';
  const d: Draft = { touch_id: `PTOUCH-${suffix(buyer)}-${n}-${Date.now().toString(36).toUpperCase()}`, touch_number: n, state: check.result === 'clean' ? 'preparing' : 'blocked', at: new Date().toISOString(), anchor, media_post_id: post.post_id, link: post.link, text: mail.text, sha: sha(mail.text), check, note: check.findings.map((f) => f.why).join(' ') || undefined };
  const u = await query(`UPDATE engine_pilot_streams SET draft = $2::jsonb, updated_at = now() WHERE stream_id = $1 AND status = 'active' AND draft IS NOT DISTINCT FROM $3::jsonb RETURNING stream_id`, [s.stream_id, JSON.stringify(d), s.draft ? JSON.stringify(s.draft) : null]);
  if (!u.rowCount) return { ok: false, reason: 'already', message: 'Another pass is drafting this one.' };
  if (d.state === 'blocked') return { ok: false, reason: 'claim_check', message: `The claim check stopped the draft: ${d.note}`, draft: d };
  return ask(s, d);
}

async function ask(s: Stream, d: Draft): Promise<{ ok: boolean; reason: string; message: string; draft: Draft; card?: string }> {
  const who = s.test ? 'Team test, nothing goes to a buyer. Destiny or Jason can approve.' : d.touch_number <= RULE.jason_first ? `Send ${d.touch_number} of the first ${RULE.jason_first}, so only Jason can approve the exact text.` : 'Destiny approves; Jason gets a copy.';
  const r = await callerStore.run({ agent: 'genie' }, () =>
    approvals.request({
      tool: 'send_pilot_touch',
      args: { touch_id: d.touch_id, text_sha256: d.sha, channel_id: CHANNEL() },
      target: d.touch_id,
      summary: `${s.test ? '[Test] ' : ''}send this update to ${s.buyer_intake_id}, due ${new Date(s.next_due).toISOString().slice(0, 16).replace('T', ' ')} UTC. ${who}\n\n${d.text}\n\nRests on ${d.anchor.proof_id} (${d.anchor.loop_id}). Claim check clean; it runs again just before the email goes.`,
    }),
  );
  const next: Draft = { ...d, state: r.posted ? 'waiting' : 'preparing', approval_id: r.posted ? r.row.approval_id : null, note: r.posted ? undefined : r.error };
  await query(`UPDATE engine_pilot_streams SET draft = $2::jsonb, updated_at = now() WHERE stream_id = $1 AND draft->>'touch_id' = $3 AND draft->>'state' IN ('preparing', 'waiting')`, [s.stream_id, JSON.stringify(next), d.touch_id]);
  if (!r.posted) return { ok: false, reason: 'card_not_posted', message: `The draft is ready but its approval card was not posted: ${r.error}`, draft: next };
  return { ok: true, reason: 'waiting', message: `Drafted, and waiting for approval: ${r.link}`, draft: next, card: r.link };
}

/** The approve click. Before its due time the email waits; at or after it, it goes now. */
export async function approve(touchId: string, textSha: string, approver: string): Promise<{ ok: boolean; reason: string; message: string }> {
  const allowed = await deciders(touchId);
  if (!allowed.includes(approver)) return { ok: false, reason: 'not_permitted', message: 'Only Jason can approve this one.' };
  const u = await query<{ buyer_intake_id: string; next_due: Date; test: boolean }>(
    `UPDATE engine_pilot_streams SET draft = draft || jsonb_build_object('state', 'approved', 'approved_by', $3::text), updated_at = now()
      WHERE draft->>'touch_id' = $1 AND draft->>'sha' = $2 AND draft->>'state' = 'waiting' AND status = 'active' RETURNING buyer_intake_id, next_due, test`,
    [touchId, textSha, approver],
  );
  const s = u.rows[0];
  if (!s) return { ok: false, reason: 'changed', message: 'This draft is no longer waiting: it was replaced, stopped or already decided.' };
  if (s.next_due.getTime() > Date.now()) return { ok: true, reason: 'scheduled', message: `Approved. It goes out on ${s.next_due.toISOString().slice(0, 16).replace('T', ' ')} UTC if the claim check still passes then.` };
  return sendApproved(s.buyer_intake_id);
}

/* ------------------------------------------------------------------- send */

export async function sendApproved(buyer: string): Promise<{ ok: boolean; reason: string; message: string }> {
  const s = await mustStream(buyer);
  const d = s.draft;
  if (!d || d.state !== 'approved' || !d.approved_by) return { ok: false, reason: 'not_approved', message: 'There is no approved draft to send.' };
  const gaps = await missing(s);
  const check = await claimCheck(d.anchor, d.link, s.test);
  if (!s.test) await p1Guards.hit('p1_vision_claim', 'pilot_email', check.findings.some((f) => f.rule === 'p1_vision_sensor_only') ? 'blocked' : 'allowed', d.touch_id);
  const mail = compose({ name: s.full_name ?? '', anchor: d.anchor, link: d.link, stop_link: linkFor(tokenFor(buyer)), address: address() ?? 'postal address not set (test)', test: s.test });
  if (sha(mail.text) !== d.sha) gaps.push('the email no longer matches the text that was approved');
  const why = [...gaps, ...check.findings.map((f) => f.why)].join('; ');
  if (why) {
    await query(`UPDATE engine_pilot_streams SET draft = $2::jsonb, updated_at = now() WHERE stream_id = $1 AND draft->>'state' = 'approved'`, [s.stream_id, JSON.stringify({ ...d, state: 'blocked', check, note: why })]);
    await p1EmailGate.recordBlock({ kind: 'pilot_update', send_id: d.touch_id }, buyer, [why], 'pilotStream.sendApproved', mail.text);
    await tell(DESTINY, s, `was approved but not sent: ${why}. Fix it, then draft it again.`);
    return { ok: false, reason: 'held', message: `Not sent: ${why}.` };
  }
  const claim = await query(`UPDATE engine_pilot_streams SET draft = $2::jsonb, updated_at = now() WHERE stream_id = $1 AND status = 'active' AND draft->>'touch_id' = $3 AND draft->>'state' = 'approved' RETURNING stream_id`, [s.stream_id, JSON.stringify({ ...d, state: 'sending', at: new Date().toISOString(), check }), d.touch_id]);
  if (!claim.rowCount) return { ok: false, reason: 'already', message: 'Another pass is already sending this one.' };
  const r = await intake2.sendEmail({ kind: 'pilot_update', send_id: d.touch_id, invite_id: s.stream_id, to: (s.email ?? '').trim(), name: s.full_name ?? '', organisation: s.organization_name, link: d.link, by: d.approved_by, test: s.test, update: mail.mail });
  if (r.error?.startsWith(p1EmailGate.PREFIX)) {
    // Nothing left the building, so this is a block and not a failed send: no incident, and the gate has written its row.
    await query(`UPDATE engine_pilot_streams SET draft = $2::jsonb, updated_at = now() WHERE stream_id = $1 AND draft->>'touch_id' = $3 AND draft->>'state' = 'sending'`, [s.stream_id, JSON.stringify({ ...d, state: 'blocked', check, note: r.error }), d.touch_id]);
    await tell(DESTINY, s, `was not sent. ${r.error} Fix it, then draft it again.`);
    return { ok: false, reason: 'held', message: `Not sent. ${r.error}` };
  }
  if (r.outcome !== 'sent') return failed(s, { ...d, check }, r.error ?? 'no reason given');
  const now = new Date();
  const next = new Date(Math.max(now.getTime(), s.next_due.getTime()) + (s.stage === 'after_install' ? RULE.after_install_days : RULE.before_install_days) * DAY);
  await writeTouch(s, { ...d, check }, { outcome: 'sent', sent_at: now, provider: r.gmail_message_id, reason: null, next });
  if (!s.test && d.touch_number > RULE.jason_first) await tell(JASON, s, `was sent, approved by <@${d.approved_by}>. Your copy:\n>>> ${d.text}`);
  return { ok: true, reason: 'sent', message: `Sent (${d.touch_id}, Gmail ${r.gmail_message_id}). The next one is due ${next.toISOString().slice(0, 10)}.` };
}

async function writeTouch(s: Stream, d: Draft | null, o: { outcome: 'sent' | 'failed' | 'skipped_with_reason'; sent_at?: Date; provider?: string | null; reason: string | null; next: Date; actor?: string }): Promise<string> {
  const sent = await query<{ n: string }>(`SELECT count(*) AS n FROM engine_pilot_touches WHERE stream_id = $1 AND outcome = 'sent' AND touch_kind = 'update'`, [s.stream_id]);
  const id = d?.touch_id ?? `PTOUCH-${suffix(s.buyer_intake_id)}-SKIP-${Date.now().toString(36).toUpperCase()}`;
  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO engine_pilot_touches (touch_id, stream_id, buyer_intake_id, pilot_flag, touch_number, stage, due_at, sent_at, anchor, media_twin_post_id, link, exact_text_sent, claim_check_result, claim_check_at, approved_by, provider_message_id, outcome, outcome_reason, next_due, pattern_ref, test, approval_id, stop_link_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,(SELECT token_sha256 FROM engine_pilot_streams WHERE stream_id = $2))`,
      [id, s.stream_id, s.buyer_intake_id, s.pilot_flag, d?.touch_number ?? Number(sent.rows[0].n) + 1, s.stage, s.next_due.toISOString(), o.sent_at?.toISOString() ?? null, d ? JSON.stringify({ anchor_id: d.anchor.anchor_id, change: d.anchor.change_line, loop: d.anchor.loop_id, proof_id: d.anchor.proof_id }) : null, d?.media_post_id ?? null, d?.link ?? null, d?.text ?? null, d?.check.result ?? null, d?.check.at ?? null, d?.approved_by ?? null, o.provider ?? null, o.outcome, o.reason, o.next.toISOString(), PATTERN, s.test, d?.approval_id ?? null],
    );
    if (o.outcome === 'failed') await db.query(`UPDATE engine_pilot_streams SET draft = $2::jsonb, updated_at = now() WHERE stream_id = $1`, [s.stream_id, JSON.stringify({ ...d, state: 'failed', note: o.reason })]);
    else await db.query(`UPDATE engine_pilot_streams SET draft = NULL, next_due = $2, alerts = '{}'::jsonb, updated_at = now() WHERE stream_id = $1`, [s.stream_id, o.next.toISOString()]);
    await engineEvents.record({ event_type: o.outcome === 'sent' ? 'pilot_touch_sent' : o.outcome === 'failed' ? 'pilot_touch_failed' : 'pilot_touch_skipped', subject_id: s.buyer_intake_id, lane: 'VFARM', actor: o.actor ?? d?.approved_by ?? 'pilot stream', source_ref: id, detail: { touch_id: id, stream_id: s.stream_id, test: s.test, gmail_message_id: o.provider ?? null, reason: o.reason, next_due: o.next.toISOString(), pattern_ref: PATTERN }, dedupe_key: `pilot_touch:${id}` }, db);
  });
  return id;
}

/** A failed email is always an incident, and nothing retries it: a person checks the Sent folder first. */
async function failed(s: Stream, d: Draft, error: string): Promise<{ ok: false; reason: string; message: string }> {
  await writeTouch(s, d, { outcome: 'failed', reason: error, next: s.next_due });
  const inc = await openIncident(s, d, error);
  await tell(DESTINY, s, `did not go out: ${error}. ${inc ? `Incident ${inc}. ` : 'The incident could not be opened either. '}Check admin@bhanetwork.org's Sent folder before drafting it again.`);
  return { ok: false, reason: 'send_failed', message: `The email did not go: ${error}` };
}

export async function openIncident(s: Stream, d: Pick<Draft, 'touch_id'>, error: string): Promise<string | null> {
  const body = {
    type: 'INC' as const, subsystem: 'AGENT', source: 'bays', severity: 'warning', summary: `${s.test ? '[Test] ' : ''}Pilot update ${d.touch_id} was not sent`,
    payload: {
      lane: 'bays', workflow_or_scenario: 'Pilot Resonance Stream (dashboard)', failed_node_or_component: 'pilotStream.sendApproved', error_class: 'PILOT_TOUCH_FAILED', error_message: `${d.touch_id} for ${s.buyer_intake_id}: ${error}`,
      error_message_original_bytes: null, execution_id: d.touch_id, impact_tags: ['vfarm', 'pilot_stream'], retry_policy: { retryable: false, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
      self_healing_strategy: 'A person checks the Sent folder of admin@bhanetwork.org, then drafts the update again with pilot_stream action draft. It is never resent by itself.',
      research_needed: false, research_id: null, commercial_hint: null, resolved_at: null, resolved_by: null,
    },
  };
  try {
    const opened = await bharag.openIncident('bays', body);
    const raw = opened.raw && typeof opened.raw === 'object' ? (opened.raw as Record<string, unknown>) : {};
    const inc = raw.incident && typeof raw.incident === 'object' ? (raw.incident as Record<string, unknown>) : raw;
    await mirror.upsert('incidents', { fields: { ...body, resolution_status: 'open', created_at: new Date().toISOString(), ...inc, entity_id: opened.id }, lane_id: 'bays' }, 'engine').catch((e) => console.error(`[pilot-stream] Engine health copy of ${opened.id}: ${(e as Error).message}`));
    events.changed('incidents');
    return opened.id;
  } catch (e) {
    console.error(`[pilot-stream] incident for ${d.touch_id} not opened: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export async function tell(who: string, s: Stream, text: string): Promise<boolean> {
  // A dry run never troubles Jason.
  const r = await slack.dm(s.test ? DESTINY : who, `${s.test ? '*[Test]* ' : ''}*Pilot update* for \`${s.buyer_intake_id}\` ${text}`);
  if (!r.ok) console.error(`[pilot-stream] ${s.buyer_intake_id}: ${r.detail}`);
  return r.ok;
}

export async function skip(buyer: string, reason: string, by: string): Promise<string> {
  const s = await mustStream(buyer);
  const why = clean(reason, 1000);
  if (why.length < 3) throw new PilotError(422, 'reason', 'Say why this one is skipped.');
  if (s.status !== 'active') throw new PilotError(409, 'stopped', 'That stream is stopped.');
  if (s.draft?.state === 'sending') throw new PilotError(409, 'sending', 'That update is being sent right now.');
  const next = new Date(Math.max(Date.now(), s.next_due.getTime()) + (s.stage === 'after_install' ? RULE.after_install_days : RULE.before_install_days) * DAY);
  const last = await query<{ outcome: string }>(`SELECT outcome FROM engine_pilot_touches WHERE stream_id = $1 AND outcome <> 'blocked' ORDER BY created_at DESC LIMIT 1`, [s.stream_id]);
  const id = await writeTouch(s, null, { outcome: 'skipped_with_reason', reason: why, next, actor: by });
  // Spec 03417d33, cadence: two skips in a row go to Jason.
  if (last.rows[0]?.outcome === 'skipped_with_reason') await tell(JASON, s, `was skipped twice in a row. This time: ${why}. The next one is due ${next.toISOString().slice(0, 10)}.`);
  return id;
}

export async function recordReply(touchId: string, at: string | null, by: string): Promise<void> {
  const when = at ? new Date(at) : new Date();
  if (Number.isNaN(when.getTime())) throw new PilotError(422, 'at', 'at must be a date and time.');
  const u = await query<{ buyer_intake_id: string; stream_id: string; test: boolean }>(`UPDATE engine_pilot_touches SET reply_at = $2 WHERE touch_id = $1 AND outcome = 'sent' AND reply_at IS NULL RETURNING buyer_intake_id, stream_id, test`, [touchId, when.toISOString()]);
  if (!u.rows[0]) throw new PilotError(409, 'no_touch', 'No sent update with that id is waiting for a reply.');
  await event('pilot_touch_replied', u.rows[0], by, { touch_id: touchId, reply_at: when.toISOString() }, `pilot_touch_replied:${touchId}`);
}

export async function schedule(buyer: string, a: { next_due?: string | null; stage?: string | null; greeting?: string | null }): Promise<void> {
  const s = await mustStream(buyer);
  const due = a.next_due ? new Date(a.next_due) : s.next_due;
  if (Number.isNaN(due.getTime())) throw new PilotError(422, 'next_due', 'next_due must be a date and time.');
  const stage = a.stage || s.stage;
  if (stage !== 'before_install' && stage !== 'after_install') throw new PilotError(422, 'stage', 'stage is before_install or after_install.');
  await query(`UPDATE engine_pilot_streams SET next_due = $2, stage = $3, greeting = coalesce($4, greeting), alerts = CASE WHEN next_due = $2 AND stage = $3 THEN alerts ELSE '{}'::jsonb END, updated_at = now() WHERE stream_id = $1`, [s.stream_id, due.toISOString(), stage, clean(a.greeting, 40) || null]);
}

/** The next email as it would be drafted now, with the name and the stop link masked. Stores and sends nothing. */
async function nextText(s: Stream): Promise<{ text: string; words: number; media_post_id: string | null } | null> {
  const anchor = s.lead_there && s.status === 'active' ? await nextAnchor(s) : null;
  if (!anchor) return null;
  const post = await pickPost(s, anchor.media_post_id);
  const m = compose({ name: '[name]', anchor, link: post?.link ?? '[no post passes the claim check today]', stop_link: '[their private link]', address: address() ?? '[postal address not set]', test: s.test });
  return { text: m.text, words: m.words, media_post_id: post?.post_id ?? null };
}

/**
 * A controlled attempt to send past the gate, for proof (LOOP-1798055378398-GZ9J). Team test leads only. It takes the
 * waiting or approved draft (or, with none, the next text), spoils it as asked, and calls the real sender. It never
 * changes the draft, and `unapproved` is the honest state of anything not being sent under an approved card.
 */
export const ATTEMPTS = ['unapproved', 'no_address', 'no_stop_link', 'edited_text', 'other_email', 'consent_no_card', 'consent_no_address', 'consent_no_stop_link'] as const;
export async function attempt(buyer: string, how: (typeof ATTEMPTS)[number], by: string): Promise<{ sent: boolean; answer: string }> {
  const s = await mustStream(buyer);
  if (!s.test || !/@bhanetwork\.org$/i.test((s.email ?? '').trim())) throw new PilotError(403, 'real_buyer', 'A gate attempt runs only on a team test lead, never a real buyer.');
  if (how.startsWith('consent_')) {
    const c = await consentRequest.attemptMail(s, how);
    const r = await intake2.sendEmail({ kind: 'consent_request', send_id: c.send_id, invite_id: s.stream_id, to: (s.email ?? '').trim(), name: s.full_name ?? '', organisation: s.organization_name, link: c.link, by, test: true, update: c.mail });
    return { sent: r.outcome === 'sent', answer: r.error ?? `Gmail ${r.gmail_message_id}` };
  }
  const anchor = s.draft?.anchor ?? (await nextAnchor(s)) ?? { change_line: 'A gate attempt.', why_line: 'It must not arrive.', next_line: 'nothing.' };
  const link = s.draft?.link ?? 'https://bhanetwork.org/vfarm';
  const { mail } = compose({ name: s.full_name ?? '', anchor, link, stop_link: linkFor(tokenFor(buyer)), address: address() ?? '', test: true });
  if (how === 'no_address') mail.address = '';
  if (how === 'no_stop_link') mail.stop_link = '';
  if (how === 'edited_text') mail.before[1] += ' (changed after approval)';
  const r = await intake2.sendEmail({ kind: how === 'other_email' ? 'proposal' : 'pilot_update', send_id: s.draft?.touch_id ?? `PTOUCH-${suffix(buyer)}-ATTEMPT`, invite_id: s.stream_id, to: (s.email ?? '').trim(), name: s.full_name ?? '', organisation: s.organization_name, link, by, test: true, update: how === 'other_email' ? undefined : mail });
  return { sent: r.outcome === 'sent', answer: r.error ?? `Gmail ${r.gmail_message_id}` };
}

/* ------------------------------------------------------------------ sweep */

export interface SweepResult { enrolled: string[]; drafted: string[]; sent: string[]; failed: string[]; late: string[] }

export async function sweep(now = new Date()): Promise<SweepResult> {
  const out: SweepResult = { enrolled: await enrol(), drafted: [], sent: [], failed: [], late: [] };
  const r = await query<Stream>(`${STREAM} WHERE s.status = 'active' OR s.draft->>'state' = 'sending' OR s.consent_request->>'state' = 'sending'`);
  for (const s of r.rows) {
    try {
      await step(s, now, out);
    } catch (e) {
      // One buyer's trouble never stops the rest of the pass.
      console.error(`[pilot-stream] ${s.buyer_intake_id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

async function step(s: Stream, now: Date, out: SweepResult): Promise<void> {
  const q = s.consent_request;
  if (q?.state === 'sending' && now.getTime() - Date.parse(q.at) > RULE.stuck_sending_minutes * 60_000) {
    const c = await query(`UPDATE engine_pilot_streams SET consent_request = consent_request || '{"state":"failed"}'::jsonb WHERE stream_id = $1 AND consent_request->>'state' = 'sending' AND consent_request->>'touch_id' = $2 RETURNING stream_id`, [s.stream_id, q.touch_id]);
    if (c.rowCount) {
      await consentRequest.failed(s, q, 'the process stopped while sending, so the email may or may not have gone');
      out.failed.push(s.buyer_intake_id);
    }
  }
  if (s.status !== 'active' && s.draft?.state !== 'sending') return;
  const d = s.draft;
  if (d?.state === 'sending') {
    if (now.getTime() - Date.parse(d.at) > RULE.stuck_sending_minutes * 60_000) {
      const c = await query(`UPDATE engine_pilot_streams SET draft = draft || '{"state":"failed"}'::jsonb WHERE stream_id = $1 AND draft->>'state' = 'sending' AND draft->>'touch_id' = $2 RETURNING stream_id`, [s.stream_id, d.touch_id]);
      if (c.rowCount) {
        await failed(s, d, 'the process stopped while sending, so the email may or may not have gone');
        out.failed.push(s.buyer_intake_id);
      }
    }
    return;
  }
  if (!s.lead_there || s.closed_at || !s.lead_flag) return stopStream(s, !s.lead_there ? 'the lead was removed' : s.closed_at ? 'the lead was closed' : 'the pilot flag was cleared', 'pilot stream');

  if (d?.state === 'approved' && s.next_due <= now) {
    const r = await sendApproved(s.buyer_intake_id);
    (r.ok ? out.sent : out.failed).push(s.buyer_intake_id);
    if (r.ok) return;
  } else if (now.getTime() >= s.next_due.getTime() - RULE.draft_days_before * DAY) {
    if (!d) {
      const r = await draft(s.buyer_intake_id);
      if (r.ok) out.drafted.push(s.buyer_intake_id);
      // Said once, two days ahead, so what is missing can still be fixed in time.
      else if (!s.alerts.blocked) {
        const c = await query(`UPDATE engine_pilot_streams SET alerts = alerts || jsonb_build_object('blocked', $2::text) WHERE stream_id = $1 AND NOT alerts ? 'blocked' RETURNING stream_id`, [s.stream_id, now.toISOString()]);
        if (c.rowCount && !(await tell(DESTINY, s, `is due ${s.next_due.toISOString().slice(0, 16).replace('T', ' ')} UTC. ${r.message}`))) await query(`UPDATE engine_pilot_streams SET alerts = alerts - 'blocked' WHERE stream_id = $1`, [s.stream_id]);
      }
    } else if (d.state === 'preparing' && now.getTime() - Date.parse(d.at) > 2 * 60_000) await ask(s, d);
    else if (d.state === 'waiting') {
      const a = await query<{ status: string }>(`SELECT status FROM engine_approvals WHERE approval_id = $1`, [d.approval_id]);
      const st = a.rows[0]?.status;
      // A card nobody answered in 24 hours is asked again; a no stays a no until a person drafts another.
      if (st === 'expired' || st === 'card_failed') await ask(s, d);
      else if (st === 'denied') await query(`UPDATE engine_pilot_streams SET draft = draft || '{"state":"denied"}'::jsonb WHERE stream_id = $1 AND draft->>'touch_id' = $2 AND draft->>'state' = 'waiting'`, [s.stream_id, d.touch_id]);
    }
  }

  const late = now.getTime() - s.next_due.getTime();
  for (const [key, hours, who] of [['destiny', RULE.late_destiny_h, DESTINY], ['jason', RULE.late_jason_h, JASON]] as const) {
    if (late < hours * HOUR || s.alerts[key]) continue;
    const c = await query(`UPDATE engine_pilot_streams SET alerts = alerts || jsonb_build_object($2::text, $3::text) WHERE stream_id = $1 AND NOT alerts ? $2 RETURNING stream_id`, [s.stream_id, key, now.toISOString()]);
    if (!c.rowCount) continue;
    const fresh = await mustStream(s.buyer_intake_id);
    const gaps = await missing(fresh);
    const why = gaps.length ? gaps.join('; ') : fresh.draft ? `the draft is ${fresh.draft.state}${fresh.draft.note ? ` (${fresh.draft.note})` : ''}` : 'no draft could be made: there is no unused true line on record, or no public post that passes today';
    if (await tell(who, s, `is ${hours} hours late with no send and no skip on record. Why: ${why}.`)) out.late.push(`${s.buyer_intake_id} ${key}`);
    else await query(`UPDATE engine_pilot_streams SET alerts = alerts - $2::text WHERE stream_id = $1`, [s.stream_id, key]);
  }
}

/**
 * A blocked touch read as what it is (30 Dec 2026: Genie told people a gate check's blocked row had to be cleared
 * before the stream could go on). The row is left as written; the reader is told nothing left and nothing is owed.
 */
export function readTouch(t: Record<string, unknown>): Record<string, unknown> {
  if (t.outcome !== 'blocked') return t;
  return { ...t, email_sent: false, stops_next_send: false, means: 'History only: the send gate refused this email and it never left. There is nothing to clear; what stops the next send is in missing_before_a_send and draft.' };
}

/** One stream, or all of them, for a reader. No name, email, address or stop link. */
export async function read(buyer: string | null): Promise<Record<string, unknown>[]> {
  const r = await query<Stream>(`${STREAM} ${buyer ? 'WHERE s.buyer_intake_id = $1' : ''} ORDER BY s.enrolled_at`, buyer ? [buyer] : []);
  const out: Record<string, unknown>[] = [];
  for (const s of r.rows) {
    const touches = await query(`SELECT touch_id, touch_kind, approval_id, touch_number, stage, due_at, sent_at, anchor, media_twin_post_id, link, claim_check_result, claim_check_at, approved_by, channel, provider_message_id, outcome, outcome_reason, reply_at, next_due, pattern_ref, test FROM engine_pilot_touches WHERE stream_id = $1 ORDER BY created_at DESC LIMIT 50`, [s.stream_id]);
    const anchors = await query(`SELECT anchor_id, change_line, why_line, next_line, loop_id, proof_id, media_post_id, cleared_by, source, cleared_at, retired_at, retired_reason FROM engine_pilot_anchors WHERE buyer_intake_id = $1 ORDER BY cleared_at`, [s.buyer_intake_id]);
    const c = await consentOf(s.lead_id, s.email);
    out.push({ stream_id: s.stream_id, buyer_intake_id: s.buyer_intake_id, pilot_flag: s.pilot_flag, test: s.test, status: s.status, stopped_reason: s.stopped_reason, stage: s.stage, next_due: s.next_due, enrolled_at: s.enrolled_at, message_app: s.message_app, consent: c, missing_before_a_send: await missing(s), next_text: await nextText(s), consent_request: s.consent_request ? { touch_id: s.consent_request.touch_id, state: s.consent_request.state, note: s.consent_request.note ?? null, approval_id: s.consent_request.approval_id ?? null, approved_by: s.consent_request.approved_by ?? null, text: s.consent_request.text.split(s.consent_request.link).join('[their private page]').replace(/^Hi .*,$/m, 'Hi [name],') } : null, draft: s.draft ? { touch_id: s.draft.touch_id, touch_number: s.draft.touch_number, state: s.draft.state, note: s.draft.note ?? null, approval_id: s.draft.approval_id ?? null, approved_by: s.draft.approved_by ?? null, claim_check: s.draft.check, anchor_id: s.draft.anchor.anchor_id } : null, anchors: anchors.rows, touches: touches.rows.map(readTouch) });
  }
  return out;
}

export async function retireAnchor(anchorId: string, reason: string): Promise<void> {
  const why = clean(reason, 500);
  if (why.length < 3) throw new PilotError(422, 'reason', 'Say why this line is retired.');
  const u = await query(`UPDATE engine_pilot_anchors SET retired_at = now(), retired_reason = $2 WHERE anchor_id = $1 AND retired_at IS NULL RETURNING anchor_id`, [anchorId, why]);
  if (!u.rowCount) throw new PilotError(404, 'no_anchor', 'No line in use has that id.');
}

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  timer = timers.every(() => {
    timers.beat('pilot stream');
    if (busy) return;
    busy = true;
    sweep()
      .then((r) => {
        if (Object.values(r).some((x) => x.length)) console.log(`[pilot-stream] ${JSON.stringify(r)}`);
      })
      .catch((e) => console.error(`[pilot-stream] sweep failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  }, RULE.tick_minutes * 60_000);
  timer.unref();
}
