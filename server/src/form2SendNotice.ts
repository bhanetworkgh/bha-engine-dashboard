/**
 * The #vfarm-early-access post for a Form 2 (Intake-2) email send (10 Dec 2026, Destiny).
 * Pure: the text and the rules, no database or network. `intake2.noticeSend` posts it.
 *
 * Never carries the buyer's link or token: the text is built from fields that cannot hold one,
 * and any error text is scrubbed of intake, proposal and agreement links before it is shown.
 */

export type NoticeKind = 'invite' | 'followup_1' | 'followup_2';

export interface NoticeSend {
  send_id: string;
  at: string;
  to: string;
  outcome: 'sent' | 'failed';
  gmail_message_id: string | null;
  error: string | null;
}

export interface NoticeInput {
  kind: NoticeKind;
  name: string;
  buyer: string;
  send: NoticeSend;
  /** 1 for the first invite; 2 and up is a resend. */
  sendNumber?: number;
  leadUrl: string;
}

/** Posts are only made for sends from this time on, and only while they are this young (retries included). */
export const NOTICE_SINCE = '2026-12-10T00:00:00Z';
export const NOTICE_MAX_AGE_MS = 24 * 3_600_000;
export const NOTICE_MAX_TRIES = 3;

export const noticeKey = (sendId: string): string => `form2_send_notice:${sendId}`;

/** The kind of mail a send id names. The receipt (RCV) and proposal sends are not announced here. */
export function kindOfSendId(sendId: string): NoticeKind | null {
  if (/^VFINT2-SEND-/.test(sendId)) return 'invite';
  if (/^VFINT2-FU1-/.test(sendId)) return 'followup_1';
  if (/^VFINT2-FU2-/.test(sendId)) return 'followup_2';
  return null;
}

/** Whether a send is one a post is still owed for (young enough, after the start, not at the try limit). */
export function noticeDue(send: Pick<NoticeSend, 'send_id' | 'at'>, held: { ts?: string | null; attempts?: number } | undefined, now = Date.now()): boolean {
  if (!kindOfSendId(send.send_id)) return false;
  const t = Date.parse(send.at);
  if (!Number.isFinite(t) || t < Date.parse(NOTICE_SINCE) || now - t > NOTICE_MAX_AGE_MS) return false;
  if (held?.ts) return false;
  return (held?.attempts ?? 0) < NOTICE_MAX_TRIES;
}

/** Takes any link out of an error line: a buyer's Form 2 link must never be shown. */
export function scrub(s: string): string {
  return s
    .replace(/https?:\/\/\S*\/(intake|proposal|agreement)\/\S+/gi, '[link removed]')
    .replace(/\/(intake|proposal|agreement)\/[A-Za-z0-9_-]{20,}/g, '[link removed]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 300);
}

const utc = (iso: string): string => (Number.isFinite(Date.parse(iso)) ? `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'unknown time');

export function noticeText(i: NoticeInput): string {
  const s = i.send;
  const label = i.kind === 'invite' ? 'invite' : i.kind === 'followup_1' ? 'reminder 1' : 'reminder 2';
  if (s.outcome === 'sent') {
    if (i.kind !== 'invite') {
      return [`*Form 2 ${label} sent*`, `*Name:* ${i.name}  *Buyer:* ${i.buyer}`, `*To:* ${s.to}  *Send:* ${s.send_id}  *Gmail:* ${s.gmail_message_id ?? 'none'}  *At:* ${utc(s.at)}`, `Interest only. Lead: ${i.leadUrl}`].join('\n');
    }
    return [
      (i.sendNumber ?? 1) > 1 ? '*Form 2 invite sent again*' : '*Form 2 invite sent*',
      `*Name:* ${i.name}`,
      `*Buyer:* ${i.buyer}`,
      `*Sent to:* ${s.to}`,
      `*Send id:* ${s.send_id}`,
      `*Gmail message id:* ${s.gmail_message_id ?? 'none'}`,
      `*Time:* ${utc(s.at)}`,
      '',
      'Interest only. This is the invite email; it confirms no feasibility, pricing, ownership, licensing or food-safety check.',
      `Lead: ${i.leadUrl}`,
    ].join('\n');
  }
  const why = scrub(s.error ?? 'no reason given');
  return [
    `*Form 2 ${i.kind === 'invite' ? 'invite' : label} NOT delivered*`,
    `*Name:* ${i.name}`,
    `*Buyer:* ${i.buyer}`,
    `*Address:* ${s.to}`,
    `*Send id:* ${s.send_id}`,
    `*Time:* ${utc(s.at)}`,
    `*Reason:* ${why}`,
    '',
    i.kind === 'invite' ? 'The buyer has not been emailed. Check the reason, then use Send invite on the lead to try again.' : 'The reminder did not reach the buyer; it is tried again on the next pass, up to the limit.',
    `Interest only. Lead: ${i.leadUrl}`,
  ].join('\n');
}
