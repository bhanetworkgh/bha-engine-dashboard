/**
 * Slack writes for the Bays agent (2026-09-24, Destiny): the last two things it
 * did through the retired `Bays — Tools Router` (`WjWzhVRq566A60fJ`), ported
 * from that workflow's Code and HTTP nodes rather than rewritten.
 *
 *   `send_nudge` — one DM per person named, the fan-out done **here, in code**
 *                  (`SNG - Build Recipients` / `SNG - Send DM` /
 *                  `SNG - Format Result`). A nudge "to Jegan, cc Kavin" once
 *                  went out as one Slack call; a DM has exactly one recipient,
 *                  so the cc got nothing and nobody knew (16 Sep). Anything
 *                  that is not a Slack user id is reported back by name,
 *                  never dropped.
 *   `post_file`  — Markdown uploaded as a `.md` file into any channel or DM
 *                  (the `PRF -` branch): files.getUploadURLExternal, the bytes,
 *                  files.completeUploadExternal, with conversations.open first
 *                  when the target is a user id.
 *
 * Both as the Bays bot, `SLACK_BAYS_BOT_TOKEN`. Both are write tools: only on
 * the write connection, every call — refused and dry-run ones included — on
 * `engine_mcp_writes`, opened before the first Slack call and closed after the
 * last, like the record and Drive tools.
 */
import * as droppedByRuling from '../droppedByRuling';
import * as slack from '../slack';
import { query } from '../pg';
import * as approvals from '../approvals';
import { isFormerBuilder } from '../sources';
import * as nudges from '../nudges';
import * as p1NudgeFlow from '../p1NudgeFlow';
import * as sopRules from '../sopRules';
import { recordRuling } from '../sopRuleEvents';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition, ToolDeps } from './tools';

const WRITE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const DRY = { dry_run: { type: 'boolean', description: 'Check the call and say what would be sent, without calling Slack.' } };
const REQUESTER = { requester_user_id: { type: 'string', description: 'Slack id of the person asking, for the audit line.' } };

function str(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  return typeof v === 'string' ? v.trim() : '';
}

function notConfigured(): Record<string, unknown> {
  return { ok: false, reason: 'not_configured', message: `${slack.SLACK_TOKEN_VAR} is not set on this server, so nothing can be sent to Slack.` };
}

export async function audited(
  tool: string,
  args: Record<string, unknown>,
  deps: ToolDeps,
  run: () => Promise<{ outcome: string; detail: string | null; answer: Record<string, unknown>; target?: string | null }>,
): Promise<Record<string, unknown>> {
  const dry = args.dry_run === true;
  const requester = str(args, 'requester_user_id') || null;
  const audit = await auditOpen({ tool, args, access: deps.access, kind: 'slack', requester, dry_run: dry });
  try {
    const r = await run();
    await auditClose(audit, { outcome: r.outcome, detail: r.detail, natural_id: r.target ?? null, after: r.answer });
    return { ...r.answer, audit_id: audit };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await auditClose(audit, { outcome: 'failed', detail: message });
    return { ok: false, reason: 'error', message, audit_id: audit };
  }
}

/**
 * The destination guard (2026-10-10, agent maturity re-score: outbound Slack
 * had no guard at all). A DM to a person with a Builder Profile, or to one of
 * the two approvers, goes straight out: that is every nudge Bays sends day to
 * day. A DM to anyone else is held for a person, on an agent token only, on
 * the card share_doc uses. Decided here, in code, never by the prompt.
 */
export async function unknownRecipients(ids: string[]): Promise<string[]> {
  const want = [...new Set(ids)].filter((u) => !approvals.APPROVERS.includes(u));
  if (!want.length) return [];
  const r = await query<{ natural_id: string }>(`SELECT natural_id FROM engine_builder_profiles WHERE natural_id = ANY($1)`, [want]);
  // A builder who has left BHA still has a profile on record, but is never a destination an agent may DM unasked.
  const known = new Set(r.rows.map((x) => x.natural_id).filter((u) => !isFormerBuilder(u)));
  return want.filter((u) => !known.has(u));
}

/* ------------------------------------------------------------- send_nudge */

export type Recipients = { valid: string[]; invalid: string[]; total: number };

/**
 * `SNG - Build Recipients`, as written. An array, a JSON-encoded array, or a
 * string split on whitespace, commas and semicolons; each token's first
 * `U…`/`W…` id is taken (so `<@U0AEW3TBYH1>` and `U0AEW3TBYH1` are the same
 * person, sent once), and a token carrying none is kept, by name, as invalid.
 */
export function parseRecipients(raw: unknown): Recipients {
  let r = raw;
  if (typeof r === 'string') {
    try {
      const p = JSON.parse(r);
      if (Array.isArray(p)) r = p;
    } catch {
      /* a plain string */
    }
  }
  const tokens = (Array.isArray(r) ? r : String(r ?? '').split(/[\s,;]+/)).map((x) => String(x ?? '').trim()).filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const tok of tokens) {
    const m = tok.match(/\b([UW][A-Z0-9]{6,})\b/);
    if (m) {
      if (!valid.includes(m[1])) valid.push(m[1]);
    } else invalid.push(tok);
  }
  return { valid, invalid, total: tokens.length };
}

/** The link is appended after a blank line, and only where the text does not already carry it. */
export function nudgeText(text: string, link: string): string {
  const body = text.trim();
  const l = link.trim();
  return body && l && !body.includes(l) ? `${body}\n\n${l}` : body;
}

type NudgeLine = { recipient: string; user_id: string; role?: 'recipient' | 'cc'; ok: boolean; ts: string; channel: string; error: string };

/** `SNG - Format Result`: one line per recipient, sent first-named first, the invalid ones after. */
function summarise(results: NudgeLine[]): string {
  const sent = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);
  const parts: string[] = [];
  if (sent.length) parts.push(`Sent to ${sent.map((r) => `${r.recipient}${r.role === 'cc' ? ' (copy)' : ''} (ts ${r.ts})`).join(', ')}.`);
  if (failed.length) parts.push(`Couldn't send to ${failed.map((r) => `${r.recipient}: ${r.error}`).join('; ')}.`);
  return parts.join(' ');
}

export const sendNudge: ToolDefinition = {
  name: 'send_nudge',
  description:
    'DM each person being nudged, one Slack DM each, and send a marked copy to everyone cc\'d. recipients: only the people the message is written to (U…/W… ids or <@U…> mentions, an array or one string separated by spaces or commas). cc: people who should see it but are not being asked anything (e.g. "cc Jason"); each gets the same text under a line saying who it was sent to, so a message written to Hardik never lands in Jason\'s DM looking like it was meant for him. Pass requester_user_id: if the person asking is also in recipients beside others, they are moved to cc and the answer says so (moved_to_cc). Anything that is not a Slack user id comes back as not_a_slack_user_id, never dropped. thread_link is appended to the text unless already in it. Returns {ok (every DM sent), sent_count, failed_count, results: [{recipient, user_id, role, ok, ts, error}], summary}; when any DM fails, reason is slack_refused and message carries Slack\'s own error for each. Empty text or no valid recipient: ok:false and nothing is sent. A builder who has left BHA is skipped (skipped_left_bha) and the rest still go. On an agent token, everyone the engine knows is sent to at once; only a person with no Builder Profile waits on an Approve card, and the answer is ok:false, reason awaiting_approval, naming waiting_for (say so, do not retry). As the Bays bot, or as Genie\'s own bot when Genie calls it (no Bays in it); audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      recipients: {
        description: 'Slack user ids or <@U…> mentions — an array, or one string separated by spaces, commas or semicolons.',
        anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
      },
      text: { type: 'string', description: 'The message. Slack mrkdwn.' },
      thread_link: { type: 'string', description: 'Optional permalink to the thread this is about; appended after a blank line unless the text already has it.' },
      resend: { type: 'boolean', description: 'Only when the person asked for the same nudge again: lets an identical nudge to the same person within 30 minutes through. Never lifts the one-open-nudge rule on a tracked nudge.' },
      loop_ids: { description: 'Tracked nudge (SOP 38e146fc): the LOOP- ids this nudge is about, an array or one string. A checklist left out is read from the first sentence of the text (the answer says checklist_from_text). A recipient who already has an open nudge on the same checklist for any of these loops is skipped, not sent a second; so is one sent the same ask in other words in the last 30 minutes, unless due_date moves the need-by, which goes onto the open nudge.', anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      checklist: { type: 'string', description: 'Tracked nudge: the checklist this nudge carries, by name. Left out, it is read from the text. Given without loop_ids, the LOOP- ids in the text are used, or the nudge is sent untracked and the answer says so (tracking_note).' },
      due_date: { type: 'string', description: 'Tracked nudge: when the work is due (YYYY-MM-DD or a timestamp with its zone). The 24, 72 and 168 hour cadence counts from it. On a P1, vFarm hardware or waterfall loop it is the need-by; left out, 12:00 UTC on the next weekday is set and written in the DM.' },
      owner: { type: 'string', description: 'Tracked nudge: the builder id who owns the work.' },
      escalation_target: { type: 'string', description: 'Tracked nudge: Slack id told if it stays open at 168 hours. Defaults to Jason.' },
      cc: {
        description: 'People to copy, not ask: Slack user ids or <@U…> mentions, an array or one string. Each gets the text under "Copy for you: Bays sent this to …".',
        anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }],
      },
      relay_of: { type: 'string', description: 'Set when this DM relays a short directive of Jason\'s or Destiny\'s: the directive as written (or its Slack link text). On an agent token the text must then carry the directive as written, with its ids, and add no deadline, reminder or watch it lacks (SOP-WFJO-PR68).' },
      ruling_override: { type: 'string', description: 'Destiny or Jason only: why work dropped by ruling may be nudged again (20 characters or more).' },
      ...DRY,
      ...REQUESTER,
    },
    required: ['recipients', 'text'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'DM each person named, one message each' },
  handler: (args, deps) =>
    audited('send_nudge', args, deps, async () => {
      const parsed = parseRecipients(args.recipients);
      const ccParsed = args.cc === undefined || args.cc === null || args.cc === '' ? { valid: [] as string[], invalid: [] as string[], total: 0 } : parseRecipients(args.cc);
      const requester = str(args, 'requester_user_id').toUpperCase();
      // 18 Oct 2026 (DW-1792267745984-UBCR): "cc Jason" used to mean Jason in recipients, so he
      // got a DM written to Hardik. The person asking is never a recipient beside others: they
      // are copied, and the answer says so.
      const movedToCc = requester && parsed.valid.includes(requester) && parsed.valid.length > 1 ? [requester] : [];
      const valid = parsed.valid.filter((u) => !movedToCc.includes(u));
      const ccIds = [...new Set([...ccParsed.valid, ...movedToCc])].filter((u) => !valid.includes(u));
      const invalid = [...parsed.invalid, ...ccParsed.invalid];
      const total = parsed.total + ccParsed.total;
      const body = typeof args.text === 'string' ? args.text.trim() : '';
      let text = nudgeText(body, str(args, 'thread_link'));
      // 20 Nov 2026 (Destiny): on Genie's token the DM is Genie's, made by Genie's own bot, with no Bays in it.
      const asGenie = deps.agent === 'genie';
      const sender = asGenie ? 'Genie' : 'Bays';
      const invalidLines: NudgeLine[] = invalid.map((x) => ({ recipient: x, user_id: '', ok: false, ts: '', channel: '', error: 'not_a_slack_user_id' }));

      if (!body || !valid.length) {
        const summary = !body
          ? 'No message text was supplied, so nothing was sent.'
          : 'None of the recipients was a Slack user ID, so nothing was sent. Look each person up and pass their user ID.';
        return {
          outcome: 'refused',
          detail: !body ? 'no_message_text' : `no_valid_recipients (${invalid.length} invalid of ${total})`,
          answer: { ok: false, reason: !body ? 'no_message_text' : 'no_valid_recipients', sent_count: 0, failed_count: invalidLines.length, results: invalidLines, summary },
        };
      }
      // 16 Dec 2026 (NV64, WFJO): a relayed directive goes as written. Opt-in by relay_of; agents only.
      if (typeof args.relay_of === 'string' && args.relay_of.trim()) {
        const rv = sopRules.checkDirectiveRelay(deps.agent ?? null, args.relay_of, body);
        if (rv.applies && args.dry_run !== true) {
          await recordRuling({ outcome: rv.allowed ? 'allowed' : 'refused', rule: rv.rule, sources: rv.sources, subject: valid.join(','), tool: 'send_nudge', agent: deps.agent, requester, detail: { added: rv.added, dropped_ids: rv.dropped_ids } });
        }
        if (!rv.allowed) {
          return { outcome: 'refused', detail: `sop_rule_refused ${rv.rule}`, target: valid.join(','), answer: { ok: false, reason: 'sop_rule_refused', rule: rv.rule, added: rv.added, dropped_ids: rv.dropped_ids, message: rv.message, sent_count: 0, failed_count: 0, summary: rv.message } };
        }
      }
      // 13 Dec 2026 (Jason, C0ASMPYQLG3 1796837098.525319): a nudge about work dropped by ruling is refused, naming the ruling.
      const dropped = droppedByRuling.judgeNudge({ text: body, loop_ids: args.loop_ids, checklist: args.checklist, ruling_override: args.ruling_override }, requester);
      if (!dropped.ok) {
        return { outcome: 'refused', detail: `dropped_by_ruling (${dropped.dropped})`, target: valid.join(','), answer: { ...dropped, sent_count: 0, failed_count: 0, summary: dropped.message } };
      }
      // 27 Nov 2026 (Jason, C0AFR4BH9UH 1795808630.957169: "when I ask you to nudge, just do it"):
      // a nudge that named one person off the team used to hold everyone's DM on one card. Now
      // a builder who has left BHA is skipped and said so, the team gets theirs at once, and only
      // a person the engine does not know waits on the card.
      const former = [...valid, ...ccIds].filter((u) => isFormerBuilder(u));
      let sendTo = valid.filter((u) => !former.includes(u));
      let copyTo = ccIds.filter((u) => !former.includes(u));
      const skippedLines: NudgeLine[] = former.map((u) => ({ recipient: `<@${u}>`, user_id: u, role: valid.includes(u) ? 'recipient' : 'cc', ok: false, ts: '', channel: '', error: 'no_longer_with_bha' }));
      let unknown = await unknownRecipients([...sendTo, ...copyTo]);
      // 30 Dec 2026 (APR-1798652277326-EAF3): an id no Slack user has was held on a card, approved, then failed at
      // Slack. It is refused now, before anyone is asked to approve it. Only Slack's own "user_not_found" counts.
      const ghosts: string[] = [];
      if (slack.slackConfigured()) {
        for (const u of unknown) {
          const r = await slack.botCall('users.info', { user: u }, 'form');
          if (!r.ok && r.error === 'user_not_found') ghosts.push(u);
        }
      }
      if (ghosts.length) {
        unknown = unknown.filter((u) => !ghosts.includes(u));
        sendTo = sendTo.filter((u) => !ghosts.includes(u));
        copyTo = copyTo.filter((u) => !ghosts.includes(u));
        invalidLines.push(...ghosts.map((u) => ({ recipient: `<@${u}>`, user_id: u, ok: false, ts: '', channel: '', error: 'no_such_slack_user' })));
        if (!sendTo.length && !copyTo.length) {
          const summary = `Nothing was sent: no Slack user has the id ${ghosts.join(', ')}. The id is wrong, including where a message tagged it, so that tag reached nobody. Say so, and ask who was meant.`;
          return { outcome: 'refused', detail: `no_such_slack_user (${ghosts.join(',')})`, target: valid.join(','), answer: { ok: false, reason: 'no_such_slack_user', sent_count: 0, failed_count: invalidLines.length, results: invalidLines, summary } };
        }
      }
      const held = unknown.length && approvals.needsApproval() ? unknown : [];
      const nowToAll = sendTo.filter((u) => !held.includes(u));
      // 11 Dec 2026 (SOP 38e146fc): a tracked nudge names its loops and checklist; one open nudge per recipient and
      // checklist for any of those loops, so a second send is skipped and names the open one.
      const trackedIn = nudges.trackedFrom(args);
      if (trackedIn.error) {
        // 12 Dec 2026: the audit line carries the reason itself, never the bare code (audit 13391 read only "bad_tracked_nudge").
        return { outcome: 'refused', detail: `bad_tracked_nudge: ${trackedIn.error}`, target: valid.join(','), answer: { ok: false, reason: 'bad_tracked_nudge', sent_count: 0, failed_count: 0, results: invalidLines, summary: trackedIn.error } };
      }
      const tracked = trackedIn.tracked;
      // 23 Dec 2026 (Jason, SOP e8688a56 step 2): a P1 or waterfall nudge always carries a need-by. A relayed directive
      // goes as written, so nothing is added to one.
      if (tracked && !tracked.due_date && !str(args, 'relay_of')) {
        const need = await p1NudgeFlow.defaultNeedBy(tracked.loop_ids, nowToAll).catch(() => null);
        if (need) { tracked.due_date = need.due; text = nudgeText(`${body}\n\n${need.line}`, str(args, 'thread_link')); }
      }
      const openNudges = tracked ? await nudges.openFor(nowToAll, tracked) : new Map<string, nudges.OpenNudge>();
      // 24 Dec 2026 (XE9Z): the same ask reworded within minutes is not sent again, whatever `resend` says. Only a need-by
      // the caller moved goes out, and it goes onto the nudge already open.
      const moved = new Map<string, nudges.OpenNudge>();
      for (const [u, o] of openNudges) if (o.reworded && nudges.needByMoved(args.due_date, o.due_date)) { moved.set(u, o); openNudges.delete(u); }
      const nowTo = nowToAll.filter((u) => !openNudges.has(u));
      const skippedOpen = [...openNudges.entries()].map(([u, o]) => ({ recipient: `<@${u}>`, user_id: u, nudge_id: o.nudge_id, status: o.status, loop_ids: o.loop_ids, ...(o.reworded ? { reworded: true } : {}) }));
      const nowCc = copyTo.filter((u) => !held.includes(u));
      // Only people actually sent the DM are named: a recipient who has left BHA is skipped, so the copy must not say they got it.
      const ccNames = nowTo.length ? nowTo.map((u) => `<@${u}>`).join(', ') : 'no one on the list';
      const ccText = `_Copy for you: ${sender} sent this to ${ccNames}._\n\n${text}`;
      if (args.dry_run === true) {
        return {
          outcome: 'dry_run',
          detail: `${valid.length} valid, ${invalid.length} invalid`,
          target: valid.join(','),
          answer: {
            ok: invalid.length === 0,
            dry_run: true,
            would_send_to: nowTo,
            would_copy: nowCc,
            moved_to_cc: movedToCc,
            skipped_left_bha: former,
            skipped_open_nudge: skippedOpen,
            tracked: !!tracked,
            ...(tracked ? { checklist: tracked.checklist, loop_ids: tracked.loop_ids, ...(tracked.checklist_from_text ? { checklist_from_text: true } : {}) } : {}),
            ...(trackedIn.note ? { tracking_note: trackedIn.note } : {}),
            not_in_builder_profiles: unknown,
            would_wait_for_approval: held.length > 0,
            would_wait_for: held,
            not_a_slack_user_id: invalid,
            text,
            slack_configured: slack.slackConfigured(),
            summary: `Would send ${nowTo.length} DM${nowTo.length === 1 ? '' : 's'}${nowCc.length ? ` and ${nowCc.length} marked cop${nowCc.length === 1 ? 'y' : 'ies'}` : ''}${former.length ? `; ${former.length} skipped, no longer with BHA` : ''}${held.length ? `; ${held.length} would wait for Approve` : ''}${invalid.length ? `; ${invalid.length} recipient${invalid.length === 1 ? ' is' : 's are'} not a Slack user id` : ''}.`,
          },
        };
      }
      if (!nowTo.length && !nowCc.length && !held.length && skippedOpen.length) {
        return {
          outcome: 'refused',
          detail: `open_nudge_exists (${skippedOpen.map((x) => x.nudge_id).join(',')})`,
          target: valid.join(','),
          answer: { ok: false, reason: 'open_nudge_exists', sent_count: 0, failed_count: 0, skipped_open_nudge: skippedOpen, results: invalidLines, summary: `Nothing was sent: ${skippedOpen.map((x) => `${x.recipient} already has open nudge ${x.nudge_id} (${x.status}) ${x.reworded ? 'asking the same thing in other words, sent in the last 30 minutes' : 'on this checklist'}`).join('; ')}. One open nudge per recipient and checklist.` },
        };
      }
      if (!nowTo.length && !nowCc.length && !held.length) {
        return {
          outcome: 'refused',
          detail: `no_one_left_to_nudge (${former.length} no longer with BHA)`,
          target: valid.join(','),
          answer: { ok: false, reason: 'no_longer_with_bha', sent_count: 0, failed_count: 0, skipped_left_bha: former, results: [...skippedLines, ...invalidLines], summary: `Nothing was sent: ${former.map((u) => `<@${u}>`).join(', ')} ${former.length === 1 ? 'is' : 'are'} no longer with BHA.` },
        };
      }
      if (!asGenie && !slack.slackConfigured()) return { outcome: 'refused', detail: 'not configured', target: valid.join(','), answer: notConfigured() };

      // One post per recipient, in order. A refusal for one never stops the rest.
      const results: NudgeLine[] = [];
      const sends: Array<[string, 'recipient' | 'cc']> = [...nowTo.map((u) => [u, 'recipient'] as [string, 'recipient']), ...nowCc.map((u) => [u, 'cc'] as [string, 'cc'])];
      for (const [u, role] of sends) {
        const msg = role === 'cc' ? ccText : text;
        const r: { ok: boolean; ts?: unknown; channel?: unknown; error?: unknown } = asGenie
          ? await (async () => {
              const { postAsGenie } = await import('../rssReports');
              const g = await postAsGenie(u, msg, [], undefined, { guarded: true });
              return g.ok ? { ok: true, ts: g.ts, channel: g.channel ?? '' } : { ok: false, error: g.error };
            })()
          : await slack.botCall('chat.postMessage', { channel: u, text: msg, unfurl_links: false });
        results.push({
          recipient: `<@${u}>`,
          user_id: u,
          role,
          ok: r.ok,
          ts: r.ok ? String(r.ts ?? '') : '',
          channel: r.ok ? String(r.channel ?? '') : '',
          error: r.ok ? '' : String(r.error || 'no confirmation from Slack'),
        });
      }
      // Only the people the engine does not know wait on a card; it carries just them.
      let asked: { outcome: string; detail: string; answer: Record<string, unknown> } | null = null;
      if (held.length) {
        const heldTo = held.filter((u) => sendTo.includes(u));
        const heldCc = held.filter((u) => copyTo.includes(u));
        asked = approvals.pendingAnswer(
          await approvals.request({
            tool: 'send_nudge',
            args: { ...args, recipients: heldTo.length ? heldTo : heldCc, cc: heldTo.length && heldCc.length ? heldCc : undefined, destination: held.join(',') },
            target: held.join(','),
            summary: `send a DM as ${sender} to ${held.map((u) => `<@${u}>`).join(', ')}, who ${held.length === 1 ? 'has' : 'have'} no Builder Profile${sends.length ? ` (the ${sends.length} known team member${sends.length === 1 ? ' was' : 's were'} sent it already)` : ''}. Message: "${text.slice(0, 400)}"`,
          }),
        );
      }
      // A nudge is recorded only for a DM Slack confirmed; a failed DM leaves no record that says it was sent.
      const recorded: Array<{ recipient: string; nudge_id: string }> = [];
      const recordErrors: string[] = [];
      if (tracked) {
        for (const r of results) {
          if (!r.ok || r.role !== 'recipient') continue;
          try {
            const open = moved.get(r.user_id);
            if (open && (await nudges.moveNeedBy(open, { recipient: r.user_id, t: tracked, slackTs: r.ts, channel: r.channel }))) { recorded.push({ recipient: r.recipient, nudge_id: open.nudge_id }); continue; }
            recorded.push({ recipient: r.recipient, nudge_id: await nudges.record({ recipient: r.user_id, t: tracked, slackTs: r.ts, channel: r.channel, auditId: null, sentBy: str(args, 'requester_user_id').toUpperCase() || (asGenie ? 'genie' : 'bays') }) });
          } catch (e) {
            recordErrors.push(`${r.recipient}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      }
      results.push(...skippedLines, ...invalidLines);
      const sent = results.filter((r) => r.ok).length;
      const failed = results.filter((r) => !r.ok && r.error !== 'no_longer_with_bha').length;
      const lines = summarise(results.filter((r) => r.error !== 'no_longer_with_bha'));
      const summary = [
        lines,
        former.length ? `Skipped ${former.map((u) => `<@${u}>`).join(', ')}: no longer with BHA.` : '',
        held.length ? `${held.map((u) => `<@${u}>`).join(', ')} ${held.length === 1 ? 'waits' : 'wait'} on an Approve card${asked?.answer.card_link ? ` (${asked.answer.card_link})` : ''}.` : '',
      ].filter(Boolean).join(' ');
      return {
        outcome: sent ? 'applied' : asked ? asked.outcome : 'failed',
        detail: `${sent} sent, ${failed} failed${failed ? `: ${results.filter((r) => !r.ok && r.error !== 'no_longer_with_bha').map((r) => `${r.user_id || r.recipient} ${r.error}`).join('; ')}` : ''}${former.length ? `; skipped ${former.join(',')} (left BHA)` : ''}${asked ? `; held ${held.join(',')}: ${asked.detail}` : ''}`,
        target: valid.join(','),
        answer: {
          ...(asked ? asked.answer : {}),
          ok: failed === 0 && !asked,
          ...(failed ? { reason: 'slack_refused', message: lines } : asked ? { reason: 'awaiting_approval', waiting_for: held } : {}),
          sent_count: sent,
          failed_count: failed,
          posted_as: sender,
          ...(former.length ? { skipped_left_bha: former } : {}),
          ...(skippedOpen.length ? { skipped_open_nudge: skippedOpen } : {}),
          ...(tracked ? { nudges: recorded, ...(tracked.checklist_from_text ? { checklist: tracked.checklist, checklist_from_text: true } : {}), ...(recordErrors.length ? { nudge_record_errors: recordErrors, raise: true } : {}) } : {}),
          ...(trackedIn.note ? { tracking_note: trackedIn.note } : {}),
          ...(movedToCc.length ? { moved_to_cc: movedToCc, note: `${movedToCc.map((u) => `<@${u}>`).join(', ')} asked for this nudge, so they got a marked copy rather than a DM written to someone else.` } : {}),
          results,
          summary,
        },
      };
    }),
};

/* -------------------------------------------------------------- post_file */

/** A channel (C…), a DM (D…), a private channel or group DM (G…), or a user (U…/W…), whose DM is opened first. */
const CHANNEL_RE = /^[CDGUW][A-Z0-9]{6,}$/;

export const postFile: ToolDefinition = {
  name: 'post_file',
  description:
    'Upload Markdown as a .md file into any channel or DM, as the Bays bot. channel_id: a channel (C…), a DM (D…), a private channel (G…), or a user id (U…) — a user id has its DM opened first (conversations.open). The file is <title>.md. Steps: files.getUploadURLExternal → upload the bytes → files.completeUploadExternal with initial_comment and thread_ts. Returns {ok, file_id, channel_id, permalink}, or ok:false naming the step that failed and Slack\'s own error. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      channel_id: { type: 'string', description: 'C…, D…, G…, or a U… user id (its DM is opened).' },
      title: { type: 'string', description: 'The file title; the filename is <title>.md.' },
      content: { type: 'string', description: 'The Markdown to upload.' },
      initial_comment: { type: 'string', description: 'Optional message posted with the file.' },
      thread_ts: { type: 'string', description: 'Optional thread to post the file into.' },
      ...DRY,
      ...REQUESTER,
    },
    required: ['channel_id', 'title', 'content'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Post a Markdown file to a channel or DM' },
  handler: (args, deps) =>
    audited('post_file', args, deps, async () => {
      const target = str(args, 'channel_id').replace(/^<[@#]?([A-Z0-9]+)(\|[^>]*)?>$/, '$1');
      const title = str(args, 'title');
      const content = typeof args.content === 'string' ? args.content : '';
      const initialComment = str(args, 'initial_comment') || undefined;
      const threadTs = str(args, 'thread_ts') || undefined;
      const bytes = Buffer.from(content, 'utf8');
      const filename = `${title}.md`;
      const isUser = /^[UW]/.test(target);

      if (!target || !title || !content.trim()) {
        return { outcome: 'refused', detail: 'missing channel_id, title or content', answer: { ok: false, reason: 'bad_argument', message: '"channel_id", "title" and a non-empty "content" are all required. Nothing was uploaded.' } };
      }
      if (!CHANNEL_RE.test(target)) {
        return { outcome: 'refused', detail: `bad channel_id ${target}`, target, answer: { ok: false, reason: 'not_a_slack_channel_id', message: `"${target}" is not a Slack channel (C…, D…, G…) or user (U…) id. Nothing was uploaded.` } };
      }
      if (args.dry_run === true) {
        return {
          outcome: 'dry_run',
          detail: null,
          target,
          answer: { ok: true, dry_run: true, would: { channel_id: target, opens_dm_first: isUser, filename, length: bytes.length, initial_comment: initialComment ?? null, thread_ts: threadTs ?? null }, slack_configured: slack.slackConfigured() },
        };
      }
      if (!slack.slackConfigured()) return { outcome: 'refused', detail: 'not configured', target, answer: notConfigured() };
      if (isUser && approvals.needsApproval() && (await unknownRecipients([target])).length) {
        const asked = approvals.pendingAnswer(
          await approvals.request({
            tool: 'post_file',
            args: { ...args, destination: target },
            target,
            summary: `send the file "${filename}" (${bytes.length} bytes) as Bays in a DM to <@${target}>, who has no Builder Profile`,
          }),
        );
        return { ...asked, target };
      }

      const fail = (step: string, error: string, extra: Record<string, unknown> = {}) => ({
        outcome: 'failed',
        detail: `${step}: ${error}`,
        target,
        answer: { ok: false, step, error, message: `Slack refused at ${step}: ${error}. ${extra.file_id ? 'The bytes were uploaded but the file was not shared.' : 'Nothing was posted.'}`, ...extra },
      });

      // A user id → its DM channel. Done before the upload (the n8n branch did it
      // after), so a user the bot cannot DM leaves no orphaned upload behind.
      let channelId = target;
      if (isUser) {
        const o = await slack.botCall('conversations.open', { users: target }, 'form');
        const ch = (o.channel as { id?: string } | undefined)?.id;
        if (!o.ok || !ch) return fail('conversations.open', o.error || 'no channel id in the answer', { user_id: target });
        channelId = ch;
      }

      const g = await slack.botCall('files.getUploadURLExternal', { filename, length: bytes.length }, 'form');
      const uploadUrl = typeof g.upload_url === 'string' ? g.upload_url : '';
      const fileId = typeof g.file_id === 'string' ? g.file_id : '';
      if (!g.ok || !uploadUrl || !fileId) return fail('files.getUploadURLExternal', g.error || 'no upload_url or file_id in the answer', { channel_id: channelId });

      const up = await slack.uploadBytes(uploadUrl, bytes, 'text/markdown');
      if (!up.ok) return fail('upload', up.error || `http_${up.status}`, { channel_id: channelId, file_id: fileId });

      const c = await slack.botCall('files.completeUploadExternal', {
        files: [{ id: fileId, title }],
        channel_id: channelId,
        initial_comment: initialComment,
        thread_ts: threadTs,
      });
      if (!c.ok) return fail('files.completeUploadExternal', c.error || 'no confirmation from Slack', { channel_id: channelId, file_id: fileId });

      // completeUploadExternal answers {id, title} per file. The permalink is
      // on files.info; a failure there does not undo a file that was posted.
      const done = Array.isArray(c.files) ? (c.files[0] as { permalink?: string } | undefined) : undefined;
      let permalink: string | null = done?.permalink ?? null;
      let permalinkError: string | undefined;
      if (!permalink) {
        const info = await slack.botCall('files.info', { file: fileId }, 'form');
        permalink = info.ok ? ((info.file as { permalink?: string } | undefined)?.permalink ?? null) : null;
        if (!permalink) permalinkError = info.error || 'files.info carried no permalink';
      }
      return {
        outcome: 'applied',
        detail: `${filename} (${bytes.length} bytes) → ${channelId}${isUser ? ` (DM with ${target})` : ''} as ${fileId}`,
        target: channelId,
        answer: { ok: true, file_id: fileId, channel_id: channelId, permalink, ...(permalinkError ? { permalink_error: permalinkError } : {}), ...(isUser ? { user_id: target } : {}), filename, length: bytes.length },
      };
    }),
};

/* ------------------------------------------------- post_channel_message */

/**
 * The channel-post guard (2026-10-11, Destiny — agent maturity). n8n's
 * `Bays — Slack Send` is the tool Bays posts digests and messages with, and it
 * posted wherever the agent named. It now asks here first.
 *
 * A destination is known when it is: a channel in channel_tracking (every
 * channel Bays captures), one of the engine's own channels below, a channel a
 * person has already approved a post into, a person with a Builder Profile or
 * an approver, or a DM (D…) Slack says is with such a person. Anything else is
 * held on the Approve / Deny card and posted by `post_channel_message` only
 * once Destiny or Jason approves. A DM Slack cannot tell us about is held:
 * unknown is never read as known.
 */
export const ENGINE_CHANNELS: ReadonlyArray<string> = ['C0C534NQ0HG', 'C0BDD5TSDQV', 'C0ASVQQ8CH3', 'C0B0668PRNW', 'C0B9LKU7DQV'];
const DEST_RE = /^[CDGUW][A-Z0-9]{6,}$/;

export type DestinationVerdict = { known: boolean; kind: 'channel' | 'user' | 'dm'; why: string };

/**
 * The person a DM channel is with, from the DMs Bays has already sent there by user id:
 * send_nudge stores each recipient's user id beside the D… channel Slack answered with.
 * Only a post Slack confirmed counts. Null when Bays has never DM'd anyone there.
 */
export async function dmPersonFromHistory(dmChannel: string): Promise<string | null> {
  if (!/^D[A-Z0-9]{6,}$/.test(dmChannel)) return null;
  const r = await query<{ user_id: string }>(
    `SELECT x->>'user_id' AS user_id
       FROM engine_mcp_writes w, jsonb_array_elements(CASE WHEN jsonb_typeof(w.after->'results') = 'array' THEN w.after->'results' ELSE '[]'::jsonb END) x
      WHERE w.tool = 'send_nudge' AND w.outcome = 'applied' AND x->>'channel' = $1 AND x->>'ok' = 'true' AND coalesce(x->>'user_id', '') ~ '^[UW][A-Z0-9]+$'
      ORDER BY w.id DESC LIMIT 1`,
    [dmChannel],
  ).catch(() => ({ rows: [] as Array<{ user_id: string }> }));
  return r.rows[0]?.user_id ?? null;
}

export async function destinationVerdict(dest: string): Promise<DestinationVerdict> {
  if (/^[UW]/.test(dest)) {
    const unknown = await unknownRecipients([dest]);
    return { known: unknown.length === 0, kind: 'user', why: unknown.length ? 'this person has no Builder Profile and is not an approver' : 'a person with a Builder Profile, or an approver' };
  }
  if (dest.startsWith('D')) {
    const info = await slack.botCall('conversations.info', { channel: dest }, 'form');
    const user = (info.channel as { user?: string } | undefined)?.user;
    if (!info.ok || typeof user !== 'string') {
      // 14 Oct 2026: Bays' token cannot read DM details (missing_scope), so a post into
      // Jegan's DM by its D… id was held for approval although Bays had DM'd him there by
      // user id that day. The DM's person is read back from Bays' own successful DMs.
      const earlier = await dmPersonFromHistory(dest);
      if (earlier) {
        const unknownEarlier = await unknownRecipients([earlier]);
        return {
          known: unknownEarlier.length === 0,
          kind: 'dm',
          why: unknownEarlier.length
            ? `a DM with ${earlier} (from Bays' earlier DMs there), who has no Builder Profile and is not an approver`
            : `a DM with ${earlier} (from Bays' earlier DMs there; Slack itself could not say: ${String(info.error ?? 'no user in the answer')}), who has a Builder Profile or is an approver`,
        };
      }
      return { known: false, kind: 'dm', why: `Slack could not say who this DM is with (${String(info.error ?? 'no user in the answer')}), and Bays has never DM'd anyone there by user id` };
    }
    const unknown = await unknownRecipients([user]);
    return { known: unknown.length === 0, kind: 'dm', why: unknown.length ? `a DM with ${user}, who has no Builder Profile and is not an approver` : `a DM with ${user}, who has a Builder Profile or is an approver` };
  }
  const extra = (process.env.SLACK_KNOWN_CHANNELS || '').split(',').map((x) => x.trim()).filter(Boolean);
  const alerts = process.env.QUOTA_ALERT_CHANNEL?.trim();
  if (ENGINE_CHANNELS.includes(dest) || extra.includes(dest) || dest === alerts) return { known: true, kind: 'channel', why: 'one of the engine\'s own channels' };
  const tracked = await query(`SELECT 1 FROM engine_channel_tracking WHERE natural_id = $1 LIMIT 1`, [dest]);
  if (tracked.rows.length) return { known: true, kind: 'channel', why: 'a channel Bays captures (channel_tracking)' };
  const approved = await query(`SELECT 1 FROM engine_approvals WHERE tool = 'post_channel_message' AND status = 'approved' AND result_ok IS TRUE AND target = $1 LIMIT 1`, [dest]);
  if (approved.rows.length) return { known: true, kind: 'channel', why: 'a channel a person has already approved a post into' };
  return { known: false, kind: 'channel', why: 'a channel the engine does not capture and has never been approved to post into' };
}

type Part = unknown[];
function partsOf(args: Record<string, unknown>): Part[] {
  const raw = Array.isArray(args.parts) ? args.parts : [];
  return raw.filter((p): p is Part => Array.isArray(p) && p.length > 0).slice(0, 40);
}

async function postParts(dest: string, text: string, parts: Part[], threadTs: string | undefined) {
  let channel = dest;
  if (/^[UW]/.test(dest)) {
    const o = await slack.botCall('conversations.open', { users: dest }, 'form');
    const ch = (o.channel as { id?: string } | undefined)?.id;
    if (!o.ok || !ch) return { ok: false as const, step: 'conversations.open', error: String(o.error ?? 'no channel id in the answer') };
    channel = ch;
  }
  const fallback = text.replace(/\s+/g, ' ').trim().slice(0, 280) || 'Bays message';
  const bodies = parts.length ? parts : [null];
  let firstTs = '';
  const failed: { part: number; error: string }[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const r = await slack.botCall('chat.postMessage', {
      channel,
      text: bodies[i] ? (i ? `${fallback} (part ${i + 1} of ${bodies.length})` : fallback) : text.slice(0, 39000),
      blocks: bodies[i] ?? undefined,
      thread_ts: i ? threadTs || firstTs : threadTs,
      unfurl_links: false,
    });
    if (i === 0) {
      if (!r.ok || typeof r.ts !== 'string') return { ok: false as const, step: `part 1 of ${bodies.length}`, error: String(r.error ?? 'no ts in the answer') };
      firstTs = r.ts;
      if (typeof r.channel === 'string') channel = r.channel;
    } else if (!r.ok) failed.push({ part: i + 1, error: String(r.error ?? 'unknown_error') });
  }
  return { ok: failed.length === 0, channel, ts: firstTs, parts: bodies.length, failed_parts: failed, permalink: `https://bayshorizonnetwork.slack.com/archives/${channel}/p${firstTs.replace('.', '')}` };
}

/** The same post as postParts, made by Genie's bot (it holds its own token; this server holds none of Genie's). */
async function postPartsAsGenie(dest: string, text: string, parts: Part[], threadTs: string | undefined) {
  const { postAsGenie } = await import('../rssReports');
  const fallback = text.replace(/\s+/g, ' ').trim().slice(0, 280) || 'Genie message';
  const bodies = parts.length ? parts : [null];
  let firstTs = '';
  let channel = dest;
  const failed: { part: number; error: string }[] = [];
  for (let i = 0; i < bodies.length; i++) {
    const t = bodies[i] ? (i ? `${fallback} (part ${i + 1} of ${bodies.length})` : fallback) : text.slice(0, 39000);
    const r = await postAsGenie(channel, t, (bodies[i] as unknown[] | null) ?? [], undefined, { thread_ts: i ? threadTs || firstTs : threadTs, guarded: true });
    if (i === 0) {
      if (!r.ok) return { ok: false as const, step: `part 1 of ${bodies.length}`, error: r.error };
      firstTs = r.ts;
      if (r.channel) channel = r.channel;
    } else if (!r.ok) failed.push({ part: i + 1, error: r.error });
  }
  return { ok: failed.length === 0, channel, ts: firstTs, parts: bodies.length, failed_parts: failed, posted_as: 'Genie', permalink: `https://bayshorizonnetwork.slack.com/archives/${channel}/p${firstTs.replace('.', '')}` };
}

export const postChannelMessage: ToolDefinition = {
  name: 'post_channel_message',
  description:
    'Post a message into a channel, DM or to a person: as the Bays bot, or as Genie when Genie calls it (20 Nov 2026). Use it only to post somewhere other than the thread you are answering in. This is the tool an approved "Bays — Slack Send" post runs through: on an agent token a destination the engine does not know (not in channel_tracking, not an engine channel, never approved before; or a person with no Builder Profile) is not posted and waits on an Approve / Deny card. destination: C…, G…, D… or a U… user id. text: the message (used as the notification text when parts are given). parts: optional array of Slack block arrays; part 1 posts at the destination and the rest as replies in its thread. Every post is checked for Slack\'s ok:false. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      destination: { type: 'string', description: 'C…, G…, D… or a U… user id.' },
      text: { type: 'string', description: 'The message text.' },
      parts: { type: 'array', description: 'Optional: Slack block arrays, one per message part.', items: { type: 'array', items: {} } },
      thread_ts: { type: 'string', description: 'Optional thread to post into.' },
      ...DRY,
      ...REQUESTER,
    },
    required: ['destination', 'text'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Post a message as Bays' },
  handler: (args, deps) =>
    audited('post_channel_message', args, deps, async () => {
      const dest = str(args, 'destination');
      const text = typeof args.text === 'string' ? args.text : '';
      const threadTs = str(args, 'thread_ts') || undefined;
      const parts = partsOf(args);
      if (!DEST_RE.test(dest) || !text.trim()) {
        return { outcome: 'refused', detail: 'bad destination or empty text', answer: { ok: false, reason: 'bad_argument', message: '"destination" (C…, G…, D… or U…) and a non-empty "text" are required. Nothing was posted.' } };
      }
      const verdict = await destinationVerdict(dest);
      const held = !verdict.known && approvals.needsApproval();
      if (args.dry_run === true) {
        return { outcome: 'dry_run', detail: verdict.why, target: dest, answer: { ok: true, dry_run: true, destination: dest, known: verdict.known, why: verdict.why, would_wait_for_approval: held, parts: parts.length || 1 } };
      }
      if (!slack.slackConfigured()) return { outcome: 'refused', detail: 'not configured', target: dest, answer: notConfigured() };
      if (held) {
        const where = verdict.kind === 'channel' ? `<#${dest}>` : verdict.kind === 'user' ? `a DM to <@${dest}>` : `the DM ${dest}`;
        const asked = approvals.pendingAnswer(
          await approvals.request({
            tool: 'post_channel_message',
            args: { destination: dest, text, parts, ...(threadTs ? { thread_ts: threadTs } : {}) },
            target: dest,
            summary: `post a message as Bays in ${where} (${verdict.why}): "${text.replace(/\s+/g, ' ').trim().slice(0, 300)}"`,
          }),
        );
        return { ...asked, target: dest };
      }
      // 20 Nov 2026 (Destiny, Genie rebuild step 13): on Genie's token the post is Genie's, made by Genie's own bot
      // through its post-card route; the destination guard above is the same for both.
      const r = deps.agent === 'genie' ? await postPartsAsGenie(dest, text, parts, threadTs) : await postParts(dest, text, parts, threadTs);
      if (!r.ok) {
        return { outcome: 'failed', detail: `${'step' in r ? r.step : 'some parts'}: ${'error' in r ? r.error : 'some_parts_failed'}`, target: dest, answer: { ...r, ok: false, error: 'error' in r ? r.error : 'some_parts_failed', message: 'Slack refused the post, or part of it. See error.' } };
      }
      return { outcome: 'applied', detail: `${r.parts} part(s) → ${r.channel}`, target: dest, answer: { ...r } };
    }),
};

export const SLACK_WRITE_TOOLS: ToolDefinition[] = [sendNudge, postFile, postChannelMessage];
