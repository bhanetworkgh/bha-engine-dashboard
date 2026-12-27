/**
 * delete_slack_messages (10 Nov 2026, Destiny). Takes down the engine's own Slack posts: test cards, notices and
 * confirmations left in real channels (slackDelete.ts). A person's tool: write connection only, in no agent's scope,
 * refused on any agent token, Destiny or Jason. Without `confirm` it is a preview; with `confirm: "DELETE <n>"`, n the
 * number the preview found, it deletes. Every post's text is kept on the audit line (kind slack) before it goes.
 */
import * as del from '../slackDelete';
import { postAsGenie, readThreadAsGenie } from '../genieSlack';
import { applyEdits, type Edit } from '../genieEdit';
import * as engineEvents from '../engineEvents';
import { ADMIN_IDS } from '../writeGuards';
import { currentAgent } from './caller';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export const deleteSlackMessagesTool: ToolDefinition = {
  name: 'delete_slack_messages',
  description:
    'Delete the engine\'s own Slack messages: test cards, parked-log notices, test confirmations and the like. Only posts by an engine bot (Bays, North Star, Research Twin, or Genie, which is asked to delete its own post) can go, each deleted as the bot that posted it; a person\'s message is never touched. Name them by messages (permalinks, or {channel, ts}) or by a search: channel, contains (3 or more characters the post must include, matched case-blind over its text and blocks, thread replies included) and since_hours (24 by default, 168 at most). with_replies also takes the engine bots\' replies under each post. Without confirm it is a preview: what would go, with each post\'s text, and confirm_with. With confirm exactly "DELETE <n>", n the number found, it deletes; 50 at most a call. Each post\'s full text is kept on the audit line first. requester_user_id: Destiny or Jason.',
  inputSchema: {
    type: 'object',
    properties: {
      messages: { type: 'array', items: {}, description: 'Slack message links, or {channel, ts} (add thread_ts for a reply).' },
      channel: { type: 'string', description: 'For a search: the channel id.' },
      contains: { type: 'string', description: 'For a search: words the post must include, 3 characters at least.' },
      since_hours: { type: 'number', description: 'For a search: how far back. 24 by default, 168 at most.' },
      with_replies: { type: 'boolean', description: 'Also delete the engine bots\' replies in each found post\'s thread.' },
      confirm: { type: 'string', description: '"DELETE <n>", n the number the preview found. Leave out for a preview.' },
      reason: { type: 'string', description: 'Why, for the audit line.' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason.' },
    },
    required: ['requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true, title: 'Delete the engine\'s own Slack messages' },
  handler: async (args, deps) => {
    const requester = str(args.requester_user_id) || null;
    const confirm = str(args.confirm);
    const preview = !confirm;
    const audit = await auditOpen({ tool: 'delete_slack_messages', args, access: deps.access, kind: 'slack', requester, dry_run: preview });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, guard_result: { reason: why } });
      return { ok: false, reason: why, message: `${message} Nothing was deleted.`, audit_id: audit };
    };
    if (currentAgent()) return refuse('agent_token', 'This is a person\'s tool and is refused on an agent token.');
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can delete Slack messages.');
    const messages = Array.isArray(args.messages) ? args.messages : [];
    if (!messages.length && !str(args.channel)) return refuse('nothing_named', 'Name the posts: messages (links), or a search with channel and contains.');
    if (messages.length > del.MAX_DELETE) return refuse('too_many', `At most ${del.MAX_DELETE} messages a call.`);
    try {
      const f = await del.find({ messages, channel: str(args.channel), contains: str(args.contains), since_hours: Number(args.since_hours) || undefined, with_replies: args.with_replies === true });
      const n = f.found.length;
      const listed = f.found.map(({ text, ...rest }) => ({ ...rest, text: text.slice(0, 300) }));
      if (preview) {
        await auditClose(audit, { outcome: 'dry_run', detail: `${n} found, ${f.skipped.length} skipped`, after: { found: listed, skipped: f.skipped } });
        return {
          ok: true,
          preview: true,
          found_count: n,
          found: listed,
          skipped: f.skipped,
          confirm_with: n ? `DELETE ${n}` : null,
          message: n ? `Nothing was deleted. Call again with confirm "DELETE ${n}" to delete these ${n}.` : 'Nothing to delete.',
          audit_id: audit,
        };
      }
      if (n === 0) return refuse('nothing_found', 'No engine post matches.');
      if (n > del.MAX_DELETE) return refuse('too_many', `${n} posts match; at most ${del.MAX_DELETE} a call. Narrow the search.`);
      if (confirm !== `DELETE ${n}`) return refuse('confirm_mismatch', `confirm must be exactly "DELETE ${n}": ${n} posts match now. Preview again if that is not what you expected.`);
      const r = await del.remove(f.found);
      const out = { ok: r.failed.length === 0, deleted_count: r.deleted.length, deleted: r.deleted.map((x) => ({ link: x.link, posted_by: x.posted_by })), failed: r.failed.map((x) => ({ link: x.link, error: x.error })), skipped: f.skipped, raise: r.failed.length > 0 };
      // The audit line keeps every post whole: once Slack lets go this is the only place it can be read.
      await auditClose(audit, { outcome: r.failed.length ? 'failed' : 'applied', detail: `deleted ${r.deleted.length} of ${n}${str(args.reason) ? `: ${str(args.reason)}` : ''}`, before: f.found, after: out });
      await engineEvents
        .record({ event_type: 'slack_messages_deleted', subject_id: `audit:${audit}`, actor: requester, detail: { deleted: r.deleted.length, failed: r.failed.length, reason: str(args.reason) || null, links: r.deleted.map((x) => x.link).slice(0, 50) } })
        .catch((e) => console.error(`[slack-delete] event not recorded: ${e instanceof Error ? e.message : String(e)}`));
      return { ...out, audit_id: audit };
    } catch (e) {
      const reason = e instanceof del.DeleteError ? e.reason : 'failed';
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: e instanceof del.DeleteError ? 'refused' : 'failed', detail: `${reason}: ${message}`, guard_result: { reason } });
      return { ok: false, reason, message, raise: !(e instanceof del.DeleteError), audit_id: audit };
    }
  },
};


/**
 * edit_genie_message (30 Nov 2026, Destiny). Genie told Jason it could not confirm the proof in
 * EV-1795974886289-DN7G because the record check called a saved document "held" (C0ASMPYQLG3, Pilot 1 thread).
 * The record check now says what it means; this corrects the message itself. Genie rewrites its own post in place
 * through its post-card route (update_ts), so the thread carries one right answer rather than a wrong one and a
 * correction. Exact passages are replaced in the post's text and in every string of its blocks; nothing else in
 * the post changes. Only a post by Genie, a person's tool, Destiny or Jason, preview until confirm
 * "EDIT <ts>", and the post's whole text before and after kept on the audit line.
 */
type RawMsg = { ts?: string; text?: string; blocks?: unknown; user?: string; bot_id?: string };

export const editGenieMessageTool: ToolDefinition = {
  name: 'edit_genie_message',
  description:
    'Correct one of Genie\'s own Slack posts in place: Genie rewrites the post (chat.update as Genie), so the thread keeps one right answer instead of a wrong one plus a correction. Name the post by link (or channel, ts and thread_ts for a reply) and give edits: exact passages to find and what to put instead, applied to the post\'s text and its blocks; nothing else in the post changes, and a find that is not there refuses the whole call. To lay a post out again, send blocks (Block Kit) and text instead of edits. Only a post Genie made. Without confirm it is a preview with the new text; with confirm exactly "EDIT <ts>" it edits. The text before and after is kept on the audit line. A reason is required. requester_user_id: Destiny or Jason.',
  inputSchema: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'The Slack link of Genie\'s post (a reply link carries its thread).' },
      channel: { type: 'string' },
      ts: { type: 'string' },
      thread_ts: { type: 'string', description: 'The thread root, for a reply.' },
      edits: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, with: { type: 'string' } }, required: ['find', 'with'] }, description: 'Exact passages to replace, in order. 1 to 10.' },
      blocks: { type: 'array', items: { type: 'object' }, description: 'Lay the post out again: Slack Block Kit blocks (at most 50) that replace all of its blocks. Use instead of edits, with text.' },
      text: { type: 'string', description: 'With blocks: the plain text Slack shows in notifications.' },
      confirm: { type: 'string', description: '"EDIT <ts>". Leave out for a preview.' },
      reason: { type: 'string', description: 'Why, for the audit line. Required.' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason.' },
    },
    required: ['reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Correct one of Genie\'s own Slack posts' },
  handler: async (args, deps) => {
    const requester = str(args.requester_user_id) || null;
    const confirm = str(args.confirm);
    const preview = !confirm;
    const audit = await auditOpen({ tool: 'edit_genie_message', args, access: deps.access, kind: 'slack', requester, dry_run: preview });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, guard_result: { reason: why } });
      return { ok: false, reason: why, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (currentAgent()) return refuse('agent_token', 'This is a person\'s tool and is refused on an agent token.');
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can edit Genie\'s posts.');
    if (str(args.reason).length < 3) return refuse('reason_required', 'Say why, in a reason of 3 characters or more.');
    const ref = str(args.message) ? del.parseRef(str(args.message)) : str(args.channel) && str(args.ts) ? { channel: str(args.channel), ts: str(args.ts), thread_ts: str(args.thread_ts) || null } : null;
    if (!ref) return refuse('no_message', 'Name the post: message (its Slack link), or channel and ts.');
    const edits = (Array.isArray(args.edits) ? args.edits : []).map((e) => ({ find: typeof (e as Edit)?.find === 'string' ? (e as Edit).find : '', with: typeof (e as Edit)?.with === 'string' ? (e as Edit).with : '' }));
    // A whole new layout (27 Dec 2026, Destiny: a rewritten reply has to be a proper Block Kit card, which swapping
    // passages cannot do, because the old post's list and paragraphs stay).
    // A client holding an older tool list sends the new argument as JSON text.
    let given: unknown = args.blocks;
    if (typeof given === 'string') {
      try { given = JSON.parse(given); } catch { return refuse('bad_blocks', 'blocks is not valid JSON.'); }
    }
    const layout = Array.isArray(given) ? (given as unknown[]) : null;
    if (layout) {
      if (edits.length) return refuse('bad_edits', 'Send blocks or edits, not both.');
      if (!layout.length || layout.length > 50 || layout.some((b) => !b || typeof b !== 'object' || typeof (b as { type?: unknown }).type !== 'string')) return refuse('bad_blocks', 'blocks is 1 to 50 Block Kit blocks, each with a type.');
      if (!str(args.text)) return refuse('bad_blocks', 'text is required with blocks.');
    } else if (!edits.length || edits.length > 10 || edits.some((e) => !e.find)) return refuse('bad_edits', 'edits is 1 to 10 of {find, with}, each find not empty.');
    const thread = await readThreadAsGenie(ref.channel, ref.thread_ts || ref.ts);
    if (!thread.ok) return refuse('unreadable', thread.error);
    const msg = (thread.messages as RawMsg[]).find((m) => m.ts === ref.ts);
    if (!msg) return refuse('not_found', `No post ${ref.ts} in that thread.`);
    const genie = await del.genieIdentity();
    if (!genie) return refuse('genie_unknown', 'Genie could not be asked who it is, so the post cannot be checked as Genie\'s.');
    if (!((msg.bot_id && msg.bot_id === genie.bot_id) || (msg.user && msg.user === genie.user_id))) return refuse('not_genies', 'That post is not Genie\'s.');
    const before = { text: msg.text ?? '', blocks: msg.blocks };
    const after = layout ? { text: str(args.text), blocks: layout as unknown, counts: [] as number[] } : applyEdits(before.text, before.blocks, edits);
    const missing = edits.filter((_, i) => after.counts[i] === 0).map((e) => e.find.slice(0, 120));
    if (missing.length) return refuse('find_not_found', `Not in the post: ${missing.map((m) => `"${m}"`).join('; ')}.`);
    const link = del.permalink(ref.channel, ref.ts);
    if (preview) {
      await auditClose(audit, { outcome: 'dry_run', detail: `preview ${link}`, before, after: { text: after.text } });
      return { ok: true, preview: true, link, replaced: edits.map((e, i) => ({ find: e.find.slice(0, 200), count: after.counts[i] })), new_text: after.text, confirm_with: `EDIT ${ref.ts}`, message: `Nothing was changed. Call again with confirm "EDIT ${ref.ts}" to edit.`, audit_id: audit };
    }
    if (confirm !== `EDIT ${ref.ts}`) return refuse('confirm_mismatch', `confirm must be exactly "EDIT ${ref.ts}".`);
    const r = await postAsGenie(ref.channel, after.text, Array.isArray(after.blocks) ? after.blocks : [], ref.ts, { guarded: true });
    if (!r.ok) {
      await auditClose(audit, { outcome: 'failed', detail: `Genie could not edit ${link}: ${r.error}`, before });
      return { ok: false, reason: 'slack_refused', message: `Genie could not edit the post: ${r.error}`, raise: true, audit_id: audit };
    }
    await auditClose(audit, { outcome: 'applied', detail: `edited ${link}: ${str(args.reason)}`, before, after: { text: after.text, blocks: after.blocks } });
    await engineEvents
      .record({ event_type: 'genie_message_edited', subject_id: link, lane: 'GENIE', actor: requester, detail: { reason: str(args.reason), audit_id: audit, edits: edits.length, blocks: layout?.length ?? 0 } })
      .catch((e) => console.error(`[genie-edit] event not recorded: ${e instanceof Error ? e.message : String(e)}`));
    return { ok: true, edited: true, link, new_text: after.text, audit_id: audit };
  },
};

export const SLACK_DELETE_WRITE_TOOLS: ToolDefinition[] = [deleteSlackMessagesTool, editGenieMessageTool];
