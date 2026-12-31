/**
 * Decision Watch over MCP (2026-10-11, Destiny — LOOP-1791743584778-5YQA).
 *
 *   `open_decision_watch`   — Bays, when a decision is put to a named person in
 *                             a thread it is already in, or when somebody says
 *                             "Bays, watch this".
 *   `list_decision_watches` — what is being watched and what happened to the rest.
 *   `close_decision_watch`  — the requester, the owner, Destiny or Jason.
 *   `update_decision_watch` — attach an SOP or North Star reference to a watch
 *                             opened before the rule existed (in Bays' scope).
 *   `snooze_decision_watch` — pause its reminders until a date, at most 14 days
 *                             ahead; the watch stays open (in Bays' scope).
 *   `run_decision_watch`    — the sweep on demand, for a person on the
 *                             connector. In no agent's scope.
 *
 * All four are on the write connection; the first three are in Bays' scope.
 * Every call is on `engine_mcp_writes` (kind `decision_watch`), refusals and
 * dry runs included. The rules live in `decisionWatch.ts`.
 */
import * as dw from '../decisionWatch';
import { destinationVerdict } from './slackTools';
import * as channelRegister from '../channelRegister';
import * as proofRule from '../proofRule';
import { query } from '../pg';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition, ToolDeps } from './tools';

const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const USER_RE = /^[UW][A-Z0-9]{6,}$/;
const str = (args: Record<string, unknown>, key: string): string => (typeof args[key] === 'string' ? (args[key] as string).trim() : '');
const bare = (v: string) => v.replace(/^<[@#]?([A-Z0-9]+)(\|[^>]*)?>$/, '$1');

async function audited(
  tool: string,
  args: Record<string, unknown>,
  deps: ToolDeps,
  run: () => Promise<{ outcome: string; detail: string | null; answer: Record<string, unknown>; target?: string | null }>,
): Promise<Record<string, unknown>> {
  const audit = await auditOpen({ tool, args, access: deps.access, kind: 'decision_watch', requester: bare(str(args, 'requester_user_id')) || null, dry_run: args.dry_run === true });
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

export const openDecisionWatch: ToolDefinition = {
  name: 'open_decision_watch',
  description:
    `Start watching one decision that is waiting on one named person, so it cannot be forgotten. Use it (a) when you are already in a thread and a decision, question or lane step is put to a named person and not answered there and then, or (b) when somebody says "Bays, watch this". Never to watch a thread nobody asked a named person anything in. The dashboard then checks every few minutes: any reply, the owner's included, or a change to the linked loop or task restarts the wait, and NO reply closes a watch (it closes only on proof, with close_decision_watch, or when its linked loop or task closes), and after ${dw.RULE.wait_hours} quiet hours a reminder is posted in the thread as Bays, up to ${dw.RULE.max_reminders}, then one escalation to Jason and Destiny and it stops. Pass the thread as thread_link (a Slack message link) or channel_id + thread_ts; a watch with no thread needs record_id (a LOOP-… or TASK-… id) and reminds the owner by DM. sop_refs and ns_refs are the SOP title and id and the North Star position the decision ties to: look them up first and pass what you found, or leave them out; never invent one. A second call for the same thread and owner while the first is open answers the first and makes no duplicate. The answer lists owner_other_open, the owner's other open watches in any thread: if one of them is already waiting on the same ask, do not keep two, because both would remind the same person (add what is new to the older one with update_decision_watch and close this one with close_decision_watch, cancelled). However many watches a person has, they get at most one reminder per ${dw.RULE.owner_gap_hours} hours, and a snooze that ends (or is cleared) starts a fresh full wait rather than reminding at once. The thread is checked first: a ts Slack has no message for is refused (thread_not_found), a place no bot can read is refused (thread_not_readable), and a reply's ts is turned into its thread, so pass the link of the message the ask was made in. A channel you are in that the engine never set up is set up on this call (Drive folder, daily doc, tracking, the same setup as when you join), and channel_setup says so: tell the person it was set up. A channel you are not in (bays_not_in_channel), one kept out on purpose or a test channel (channel_excluded), or a setup that failed (register_failed) is refused with numbered steps: pass those steps to the person as they are. Returns {ok, watch_id, created, next_action_at, channel_setup}. Audited on engine_mcp_writes.`,
  inputSchema: {
    type: 'object',
    properties: {
      decision: { type: 'string', description: 'What is being waited on, in one or two plain sentences, as the person who asked put it.' },
      owner_user_id: { type: 'string', description: 'Slack id (U…) of the one person who owes the answer.' },
      thread_link: { type: 'string', description: 'A Slack link to the thread, or to any message in it.' },
      channel_id: { type: 'string', description: 'With thread_ts, instead of thread_link: the channel or DM id (C…, G…, D…).' },
      thread_ts: { type: 'string', description: 'The thread\'s parent message ts, e.g. 1791733223.226019.' },
      record_id: { type: 'string', description: 'Optional. The loop (LOOP-…) or backlog task (TASK-…) that tracks this. Closing it closes the watch. Never a DW- id (SOP 5a501f7c): a DW- id is resolved to its one open evidence loop (a loop whose Parent names it), and refused with the create_record call to make one when it has none.' },
      sop_refs: { type: 'string', description: 'Optional. The SOP it ties to: title and BHARAG id.' },
      ns_refs: { type: 'string', description: 'Optional. The North Star position or lane ranking it ties to.' },
      next_step: { type: 'string', description: 'Optional. The next logged step expected of the owner, in a sentence.' },
      lane: { type: 'string', description: 'Optional. The lane tag, e.g. BAYS, CAPITAL.' },
      wait_hours: { type: 'number', description: `Optional. Quiet hours before a reminder. Default ${dw.RULE.wait_hours}; ${dw.RULE.min_wait_hours} to ${dw.RULE.max_wait_hours}. Change it only when the person asking names a different wait.` },
      requester_user_id: { type: 'string', description: 'Slack id of the person who asked for the watch, or whose message put the decision. Required.' },
      fixture: { type: 'boolean', description: 'A marked test watch. Refused on an agent token. Its posts start with TEST and it may wait as little as one minute (wait_minutes).' },
      wait_minutes: { type: 'number', description: 'Fixture only: the wait in minutes.' },
      close_on_reply: { type: 'boolean', description: 'No longer used (26 Oct 2026): no reply closes a watch, whatever is sent here. Leave it out.' },
      dry_run: { type: 'boolean', description: 'Check the call and say what would be watched, without recording it.' },
    },
    required: ['decision', 'owner_user_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Watch a decision until it is answered' },
  handler: (args, deps) =>
    audited('open_decision_watch', args, deps, async () => {
      const refuse = (reason: string, message: string) => ({ outcome: 'refused', detail: reason, answer: { ok: false, reason, message: `${message} Nothing is being watched.` } });
      const requester = bare(str(args, 'requester_user_id'));
      if (!USER_RE.test(requester)) return refuse('requester_required', '"requester_user_id" must be the Slack id (U…) of the person asking.');
      const fixture = args.fixture === true;
      if (fixture && deps.agent) return refuse('fixture_not_for_agents', 'A test watch can only be opened by a person on the connector.');
      let channel = bare(str(args, 'channel_id')) || null;
      let thread = str(args, 'thread_ts') || null;
      const link = str(args, 'thread_link');
      if (link) {
        const at = dw.parseThreadLink(link);
        if (!at) return refuse('bad_thread_link', `"${link.slice(0, 120)}" is not a Slack message link.`);
        channel = at.channel;
        thread = at.ts;
      }
      if ((channel && !thread) || (!channel && thread)) return refuse('bad_thread', 'A thread needs both channel_id and thread_ts, or one thread_link.');
      if (thread && !/^\d{9,11}\.\d{1,6}$/.test(thread)) return refuse('bad_thread_ts', `"${thread}" is not a Slack message ts.`);
      // Who it may remind and where: the destination guard every other Slack write here answers to.
      // A reminder is text an agent wrote, posted later with nobody watching, so it only ever goes to
      // a person with a Builder Profile (or an approver), and from an agent only into a known channel.
      const owner = bare(str(args, 'owner_user_id'));
      if (USER_RE.test(owner)) {
        const who = await destinationVerdict(owner);
        if (!who.known) return refuse('unknown_owner', `<@${owner}> cannot be watched: ${who.why}.`);
      }
      // A channel Bays is in but the engine never set up is set up here, on the first watch, by the
      // same setup a Bays join runs (14 Oct 2026, Jason's ask 1). Anything else is refused with steps.
      let registered: { channel_id: string; message: string; dry_run: boolean } | null = null;
      if (channel && deps.agent) {
        const where = await destinationVerdict(channel);
        if (!where.known && where.kind === 'channel') {
          const reg = await channelRegister.register(channel, { dry_run: args.dry_run === true, requested_by: requester });
          if (!reg.ok) return refuse(reg.reason === 'channel_unreadable' ? 'unknown_destination' : reg.reason, reg.message);
          registered = { channel_id: reg.channel_id, message: reg.message, dry_run: reg.dry_run };
        } else if (!where.known) {
          return refuse('unknown_destination', `Bays cannot post reminders there: ${where.why}. A person can open this watch through the connector.`);
        }
      } else if (channel && /^[CG]/.test(channel)) {
        // A person on the connector may watch anywhere, but a channel the engine never set up is still
        // set up, so it is captured like every other. Here a refusal does not stop the watch: it is said.
        const where = await destinationVerdict(channel);
        if (!where.known) {
          const reg = await channelRegister.register(channel, { dry_run: args.dry_run === true, requested_by: requester });
          registered = { channel_id: channel, message: reg.message, dry_run: reg.ok ? reg.dry_run : args.dry_run === true };
        }
      }
      // The thread must exist and be readable, and a reply's ts becomes its thread's root,
      // however the place was given (14 Oct 2026: a watch on a ts no message carried, DW-…-OSK0).
      // A dry run checks too: it is a read, and "would watch" a thread that is not there is a false answer.
      let threadCheck: dw.ThreadCheck | null = null;
      if (channel && thread) {
        threadCheck = await dw.checkThread(channel, thread);
        if (!threadCheck.ok) return refuse(threadCheck.reason, threadCheck.message);
        thread = threadCheck.root;
      }
      let recordId = str(args, 'record_id') || null;
      // SOP 5a501f7c (Decision Watch Record Binding, Jason 1 Dec 2026): record_id is always a LOOP- or TASK- id, never a
      // DW- id. A DW- id is resolved to that decision's evidence loop (an open loop whose Parent names it) when there is
      // exactly one, and refused otherwise with the call that makes one (2 Dec 2026, Destiny — 219J).
      let fromParent: string | null = null;
      if (recordId && /^DW-/i.test(recordId)) {
        const ev = await dw.evidenceLoopsFor(recordId);
        if (ev.length === 1) {
          fromParent = recordId;
          recordId = ev[0];
        } else if (ev.length > 1) {
          return refuse('dw_record_id', `record_id must be a LOOP- or TASK- id, never a DW- id (SOP 5a501f7c, Decision Watch Record Binding). ${recordId} has ${ev.length} open evidence loops (${ev.join(', ')}): pass the one this watch tracks as record_id.`);
        } else {
          return refuse('dw_record_id', `record_id must be a LOOP- or TASK- id, never a DW- id (SOP 5a501f7c, Decision Watch Record Binding). ${recordId} has no open evidence loop yet: create one first with create_record kind "loops" (its owner, lane, what closes it, and Parent: "${recordId}"), then open this watch with that LOOP- id as record_id.`);
        }
      }
      const recordKind = recordId ? (recordId.startsWith('LOOP-') ? 'loops' : recordId.startsWith('TASK-') ? 'lane_backlog' : null) : null;
      if (recordId && !recordKind) return refuse('bad_record_id', `"${recordId}" is not a loop id (LOOP-…) or a backlog task id (TASK-…). A Decision Watch's record_id is always one of those (SOP 5a501f7c).`);
      const waitMinutes = fixture && typeof args.wait_minutes === 'number' ? args.wait_minutes : typeof args.wait_hours === 'number' ? args.wait_hours * 60 : undefined;
      const input: dw.OpenInput = {
        decision: str(args, 'decision'),
        owner_user_id: bare(str(args, 'owner_user_id')),
        lane: str(args, 'lane') || null,
        sop_refs: str(args, 'sop_refs') || null,
        ns_refs: str(args, 'ns_refs') || null,
        next_step: str(args, 'next_step') || null,
        channel_id: channel,
        thread_ts: thread,
        record_kind: recordKind,
        record_id: recordId,
        wait_minutes: waitMinutes,
        created_by: requester,
        created_via: deps.agent ?? 'the shared connector',
        fixture,
        close_on_reply: false,
      };
      if (args.dry_run === true) {
        return { outcome: 'dry_run', detail: null, answer: { ok: true, dry_run: true, record_from_parent: fromParent ? { parent: fromParent, evidence_loop: recordId } : null, thread_checked: threadCheck?.ok ? threadCheck.checked : null, channel_setup: registered?.message ?? null, would_watch: { ...input, wait_minutes: input.wait_minutes ?? dw.RULE.wait_hours * 60, max_reminders: dw.RULE.max_reminders } } };
      }
      const r = await dw.open(input);
      if (!r.ok) return refuse(r.reason, r.message);
      const shown = dw.show(r.watch);
      return {
        outcome: r.created ? 'applied' : 'unchanged',
        detail: `${r.watch.watch_id} ${r.created ? 'opened' : 'already open'} for ${r.watch.owner_user_id}${registered ? `; ${registered.channel_id} set up first` : ''}`,
        target: r.watch.watch_id,
        answer: {
          ok: true,
          created: r.created,
          watch_id: r.watch.watch_id,
          record_from_parent: fromParent ? { parent: fromParent, evidence_loop: recordId, note: `record_id ${fromParent} is a watch, so its evidence loop ${recordId} is tracked instead (SOP 5a501f7c).` } : null,
          channel_setup: registered?.message ?? null,
          next_action: shown.next_action,
          next_action_at: shown.next_action_at,
          watch: shown,
          owner_other_open: r.others,
          pay_penalty_warning: r.penalty_warning ?? null,
          message: r.created
            ? `${registered ? `${registered.message} ` : ''}Watching. If <@${r.watch.owner_user_id}> has not replied and nothing has moved in ${shown.wait}, a reminder is posted as Bays. A reply from the owner restarts the wait and does not close it; close it with close_decision_watch, with proof, once what is owed is done. Say this plainly to the person; do not promise anything more than that.${r.others.length ? ` <@${r.watch.owner_user_id}> already has ${r.others.length} other open watch${r.others.length === 1 ? '' : 'es'} (owner_other_open): if one is the same ask, keep one, not both.` : ''}`
            : `This decision is already being watched as ${r.watch.watch_id}; no second watch was made, and nothing on it was changed. To attach an SOP or North Star reference to it, call update_decision_watch.`,
        },
      };
    }),
};

/** Keep the head of a long text, saying how much was cut. */
function clipHead(v: unknown, n: number): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v);
  return t.length <= n ? t : `${t.slice(0, n)}… [+${t.length - n} chars]`;
}

/** Keep the end of a long text (a next step grows by dated lines at the end), saying how much was cut. */
function clipTail(v: unknown, n: number): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v);
  return t.length <= n ? t : `[${t.length - n} earlier chars cut] …${t.slice(t.length - n)}`;
}

/**
 * One watch, short, for the list (2 Nov 2026, Destiny — agent upgrade). The whole row with its
 * history and how_it_moves is ~3k characters, and Bays listed forty at a time hundreds of times a
 * week, every one re-sent on each later step of the run. The list keeps what tells watches apart;
 * watch_id returns one whole.
 */
function compactWatch(w: ReturnType<typeof dw.show>) {
  return {
    watch_id: w.watch_id,
    state: w.state,
    decision: clipHead(w.decision, 240),
    owner_name: w.owner_name,
    owner_user_id: w.owner_user_id,
    lane: w.lane,
    thread_link: w.thread_link,
    record: w.record,
    next_step_latest: clipTail(w.next_step, 280),
    next_action: w.next_action,
    next_action_when: w.next_action_when,
    overdue: w.overdue,
    snoozed_until: w.snoozed_until,
    waits_on: w.waits_on,
    problem: clipHead(w.problem, 200),
    closed_at: w.closed_at,
    close_reason: clipHead(w.close_reason, 160),
  };
}

const SEARCH_STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'watch', 'decision']);

/** Word search over a watch's own text: share of the search's words each watch contains, best first, none dropped silently. */
export function searchWatches<W extends { watch_id: string; decision?: string | null; next_step?: string | null; sop_refs?: string | null; ns_refs?: string | null }>(rows: W[], search: string): W[] {
  const words = [...new Set(search.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !SEARCH_STOP.has(t)))];
  if (!words.length) return rows;
  const scored = rows.map((w) => {
    const text = [w.watch_id, w.decision, w.next_step, w.sop_refs, w.ns_refs].filter(Boolean).join(' ').toLowerCase();
    const hit = words.filter((t) => text.includes(t)).length;
    return { w, score: hit / words.length };
  });
  return scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.w);
}

export const listDecisionWatches: ToolDefinition = {
  name: 'list_decision_watches',
  description:
    'List the decisions being watched: open ones first (soonest reminder first), then the closed ones. Every watch is read, however many are held. status is watching, answered (the owner replied), moved (the linked loop or task was closed), escalated (the reminders ran out and Jason and Destiny were told) or cancelled. "problem" is a real fault, e.g. a thread no bot can read; "held" is only the daily pacing (one reminder per person per 12 hours), not a fault. Filter with owner_user_id, status or open_only (an owner read, which is what my watches means, leads with that person\'s score against the closure SOP, sop: total, open, breaking_sop, stale_open, follows_sop and the watches they need to act on; say that first, never a bare open count), a list of watch_ids, or find a watch by what it is about with search (best match first). Page with limit (default 15, at most 100) and offset: the answer gives count (every watch the filters matched), returned and next_offset, so read on with next_offset until it is null. Each watch comes back short (decision and next step clipped, no history); full: true returns each whole except its history, and watch_id returns one watch whole, with how_it_moves and its history. To check watches against the closure SOP (closed with proof, superseded, or open, and which are stale), use classify_decision_watches. Before telling anyone what a watch will do, read its how_it_moves and say it as written.',
  inputSchema: {
    type: 'object',
    properties: {
      watch_id: { type: 'string', description: 'One watch (DW-…), returned whole: how_it_moves, full next step and history.' },
      watch_ids: { description: 'Several watches by id, a list or a comma-separated string, at most 50.', anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      open_only: { type: 'boolean', description: 'Only watches still open.' },
      status: { type: 'string', enum: ['watching', 'answered', 'moved', 'escalated', 'cancelled'], description: 'Only watches at this status.' },
      limit: { type: 'number', description: 'Watches to return. Default 15, at most 100.' },
      offset: { type: 'number', description: 'Watches to skip, for the next page: the last answer\'s next_offset.' },
      full: { type: 'boolean', description: 'Each watch whole (decision, next step, how_it_moves, close reason) instead of shortened. History is left out; ask with watch_id for that.' },
      owner_user_id: { type: 'string', description: 'Only watches waiting on this person.' },
      include_fixtures: { type: 'boolean', description: 'Include marked test watches.' },
      search: { type: 'string', description: 'Words to find a watch by, e.g. "monitoring twin gating checklist". Best match first; watches matching no word are left out.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'List watched decisions' },
  handler: async (args) => {
    const all = await dw.read({ fixtures: args.include_fixtures === true });
    const who = bare(str(args, 'owner_user_id'));
    let rows = all.watches;
    if (args.open_only === true) rows = rows.filter((w) => w.status === 'watching');
    const status = str(args, 'status');
    if (status) rows = rows.filter((w) => w.status === status);
    if (who) rows = rows.filter((w) => w.owner_user_id === who);
    const ids = idList(args.watch_ids);
    if (ids.length > 50) return { ok: false, reason: 'too_many_ids', message: `watch_ids takes at most 50; ${ids.length} were sent. Ask in batches of 50.` };
    let missing: string[] = [];
    if (ids.length) {
      const held = new Set(rows.map((w) => w.watch_id));
      missing = ids.filter((id) => !held.has(id));
      rows = rows.filter((w) => ids.includes(w.watch_id));
    }
    const search = str(args, 'search');
    if (search) rows = searchWatches(rows, search);
    const one = str(args, 'watch_id');
    if (one) {
      const w = rows.find((x) => x.watch_id === one);
      if (!w) return { ok: false, reason: 'not_found', message: `No watch ${one} matches (with the other filters given).` };
      return { ok: true, rule: all.rule.in_words, watch: w };
    }
    const limit = Math.min(Math.max(Math.floor(Number(args.limit) || 15), 1), 100);
    const offset = Math.max(Math.floor(Number(args.offset) || 0), 0);
    const page = rows.slice(offset, offset + limit);
    const next = offset + page.length < rows.length ? offset + page.length : null;
    // 28 Nov 2026 (Jason, SOP b2f660ab): an owner read shows the SOP classification and the action list, not a raw count.
    const sop = who ? await ownerSop(who) : null;
    return {
      ok: true,
      ...(sop ? { sop } : {}),
      counts: all.counts,
      posted_today: all.posted_today,
      count: rows.length,
      offset,
      returned: page.length,
      next_offset: next,
      ...(missing.length ? { not_found: missing } : {}),
      watches: page.map((w) => (args.full === true ? wholeWatch(w) : compactWatch(w))),
      truncated: next !== null,
      note: next !== null
        ? `${rows.length} matched; this is ${offset + 1} to ${offset + page.length}. Ask again with offset ${next} for the next page.`
        : args.full === true ? 'Every watch that matched is here.' : 'Every watch that matched is here, each shortened. Ask with full: true, or watch_id for one whole with its history.',
    };
  },
};

/** One owner's score against the closure SOP and the watches they need to act on, short enough to say first. */
async function ownerSop(owner: string) {
  const { classifyAll } = await import('../watchClassify');
  const r = await classifyAll({ owner_user_id: owner });
  const o = r.summary.owners[0];
  const needs = r.rows.filter((x) => !x.compliant || x.stale.length);
  return {
    rule: 'SOP -- Decision Watch closure standard (81cd9c04); owner reads per SOP b2f660ab',
    owner: o?.owner_name ?? owner,
    total: r.summary.total,
    open: r.summary.counts.open,
    breaking_sop: r.summary.breaking_sop,
    stale_open: r.summary.stale_open,
    follows_sop: !!o && o.follows_sop,
    in_words: r.summary.total
      ? `${o?.owner_name ?? owner} has ${r.summary.breaking_sop} breaking the closure SOP and ${r.summary.stale_open} stale, of ${r.summary.total} watches (${r.summary.counts.open} open).`
      : `${owner} has no watches.`,
    needs_action: needs.slice(0, 60).map((x) => ({ id: x.watch_id, state: x.state, lane: x.lane_group, ...(x.stale.length ? { stale: x.stale } : {}), what: x.decision.length > 90 ? `${x.decision.slice(0, 89)}…` : x.decision })),
    ...(needs.length > 60 ? { more: `${needs.length - 60} more; classify_decision_watches with owner_user_id lists them all.` } : {}),
  };
}

/** A list of watch ids from an array or a comma- or space-separated string. Pure. */
export function idList(v: unknown): string[] {
  const parts = Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/[\s,]+/) : [];
  return [...new Set(parts.map((x) => x.trim()).filter(Boolean))];
}

function wholeWatch(w: ReturnType<typeof dw.show>) {
  const { history: _history, ...rest } = w;
  return rest;
}

export const classifyDecisionWatches: ToolDefinition = {
  name: 'classify_decision_watches',
  description:
    'Check every Decision Watch against the closure SOP (SOP 81cd9c04-98fa-4f75-94a9-fed445fcce4e): each watch is closed_with_proof (its close names a link or a record id), superseded (folded into another DW-, named as successor), or open; closed_without_proof and escalated (the reminders ran out and nobody closed or superseded it) break the SOP. An open watch is also flagged stale when its linked loop or task is closed, its owner has left BHA, or nothing has moved for 14 days. Reads every watch, not a sample. Returns the counts per state, a summary per owner (follows_sop is true only with nothing breaking the SOP and nothing stale), and the watches that need action: stale open ones and the ones breaking the SOP, each with the reason, at most item_limit (default 150, enough for every one today) with next_offset to page; open a watch whole with list_decision_watches watch_id. lanes is the aggregate by lane group (Engine, vFarm, Media, CST, Capital): total, open, breaking_sop and stale_open, with the lane tags inside each; the lane of a watch is its own, else the lane of its linked loop or task, and one with neither is counted as unrouted, never guessed. owner_user_id scopes it to one person. include_compliant lists the compliant watches too. Read only: it changes no watch.',
  inputSchema: {
    type: 'object',
    properties: {
      owner_user_id: { type: 'string', description: 'Only this person\'s watches (Slack id).' },
      item_limit: { type: 'number', description: 'Watches listed in items. Default 150, at most 200.' },
      offset: { type: 'number', description: 'Items to skip: the last answer\'s next_offset.' },
      include_compliant: { type: 'boolean', description: 'List every watch, not only the ones that need action.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Check watches against the closure SOP' },
  handler: async (args) => {
    const { classifyAll } = await import('../watchClassify');
    const who = bare(str(args, 'owner_user_id')) || null;
    const r = await classifyAll({ owner_user_id: who });
    const needs = args.include_compliant === true ? r.rows : r.rows.filter((x) => !x.compliant || x.stale.length);
    const limit = Math.min(Math.max(Math.floor(Number(args.item_limit) || 150), 1), 200);
    const offset = Math.max(Math.floor(Number(args.offset) || 0), 0);
    const page = needs.slice(offset, offset + limit);
    const next = offset + page.length < needs.length ? offset + page.length : null;
    return {
      ok: true,
      sop: 'SOP -- Decision Watch closure standard (81cd9c04-98fa-4f75-94a9-fed445fcce4e)',
      read_at: r.read_at,
      scope: who ? `watches owned by ${who}` : 'every watch',
      ...r.summary,
      items_count: needs.length,
      offset,
      next_offset: next,
      // 26 Nov 2026: kept short (no link, the decision to 90 characters, one proof) so the whole needs-action list,
      // about 110 watches, fits one page: Genie's first run saw items 1 to 40 and lost 40 to 89 to its own cut.
      items: page.map((x) => ({
        id: x.watch_id,
        owner: x.owner_name ?? x.owner_user_id,
        state: x.state,
        lane: x.lane_group,
        ...(x.stale.length ? { stale: x.stale } : {}),
        ...(x.successor ? { successor: x.successor } : {}),
        ...(args.include_compliant === true && x.proof.length ? { proof: x.proof[0] } : {}),
        what: x.decision.length > 90 ? `${x.decision.slice(0, 89)}…` : x.decision,
      })),
      note: next !== null ? `${needs.length} listed; ask again with offset ${next} for the rest.` : `Every watch ${args.include_compliant === true ? '' : 'needing action '}is listed.`,
    };
  },
};

export const closeDecisionWatch: ToolDefinition = {
  name: 'close_decision_watch',
  description:
    'Close a watch that is still open, by its watch_id (DW-…). A watch closes ONLY on proof (26 Oct 2026, Destiny): a reply, a promise ("will run it this week"), a plan or a timeline is never a reason to close; the watch stays open and keeps reminding, or is snoozed to the date the person named (snooze_decision_watch). Close it when (a) what was owed is shown done: outcome "answered", proof the link to where it was shown (the Slack message with the result, a PR, a dashboard page) or the id of the record that settles it; (b) the owner, Destiny or Jason says to close it: outcome "cancelled" (or "answered" if they say it is done), proof the link to that message; or (c) it was folded into another watch on the same ask: outcome "cancelled", proof the DW-… it was folded into. Without proof the close is refused (proof_required). On an agent\'s call, a watch owned by Kavin or Jegan also needs the reason or the proof to say test_forced or live_natural, or it is refused proof_type_required: ask which it was before calling, never pick one. A duplicate or folded close must leave the other watch open: it is refused survivor_not_open when the named watch is not watching, and survivor_required when a duplicate names no DW- id (one watch, never zero). When a watch has several parts, every part must be shown done. Only the person who asked for the watch, its owner, Destiny or Jason may close it, except a watch gated on proof (proof_gate set): only the person who set the gate closes it, and a close by anyone else, the owner included, is refused proof_gated (SOP 88f178e6). An escalated watch has gone to Jason and Destiny: only they close it, on the same proof, once they have ruled (anyone else is refused escalated_needs_ruling). Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      watch_id: { type: 'string', description: 'DW-…' },
      outcome: { type: 'string', enum: ['answered', 'cancelled'] },
      reason: { type: 'string', description: 'Why, in a sentence: what was shown done, or who said to close it. For Kavin\'s or Jegan\'s watch, include test_forced or live_natural.' },
      proof: { type: 'string', description: 'Required. A link to where it was shown done or where the owner said to close it (Slack message, PR, dashboard page), or the id of the record that settles it (EV-…, LOOP-…, TASK-…, the DW-… it was folded into).' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking. Required.' },
      dry_run: { type: 'boolean' },
    },
    required: ['watch_id', 'outcome', 'reason', 'proof', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Close a watched decision' },
  handler: (args, deps) =>
    audited('close_decision_watch', args, deps, async () => {
      const id = str(args, 'watch_id');
      const refuse = (reason: string, message: string) => ({ outcome: 'refused', detail: reason, target: id || null, answer: { ok: false, reason, message: `${message} Nothing was changed.` } });
      const requester = bare(str(args, 'requester_user_id'));
      if (!USER_RE.test(requester)) return refuse('requester_required', '"requester_user_id" must be the Slack id (U…) of the person asking.');
      const outcome = str(args, 'outcome');
      if (outcome !== 'answered' && outcome !== 'cancelled') return refuse('bad_outcome', 'outcome is "answered" or "cancelled".');
      const reason = str(args, 'reason');
      if (reason.length < 3) return refuse('reason_required', 'Say why in a sentence.');
      const proof = str(args, 'proof');
      if (!dw.hasProof(proof)) return refuse('proof_required', `${id} is closed only on proof: pass proof as a link to where it was shown done or where the owner said to close it, or the id of the record that settles it (EV-…, LOOP-…, TASK-…, the DW-… it was folded into). A reply or a promise to do it is not proof: leave it open, or snooze it to the date it is due.`);
      if (deps.agent) {
        const held = (await query<{ owner_user_id: string }>('SELECT owner_user_id FROM engine_decision_watches WHERE watch_id = $1', [id])).rows[0];
        const gap = held ? proofRule.watchCloseGap(held.owner_user_id, proof, reason) : null;
        if (gap) return refuse('proof_type_required', gap);
      }
      if (args.dry_run === true) {
        const orphan = await dw.duplicateGap(id, outcome, reason, proof);
        if (orphan) return refuse(orphan.reason, orphan.message);
      }
      if (args.dry_run === true) return { outcome: 'dry_run', detail: null, target: id, answer: { ok: true, dry_run: true, would_close: { watch_id: id, outcome, reason, proof } } };
      const r = await dw.close(id, requester, outcome, reason, new Date(), proof);
      if (!r.ok) return refuse(r.reason, r.message);
      return { outcome: 'applied', detail: `${id} ${outcome} by ${requester}${deps.agent ? ` through ${deps.agent}` : ''}`, target: id, answer: { ok: true, watch_id: id, status: r.status, message: `${id} is closed (${outcome}). No more reminders will be posted for it.` } };
    }),
};

export const updateDecisionWatch: ToolDefinition = {
  name: 'update_decision_watch',
  description:
    'Set or add to the references on a watch that is still open, by its watch_id (DW-…): sop_refs (the SOP title and BHARAG id its reminders point to), ns_refs (the North Star position) and next_step. Use it when an SOP is written, or found, after the watch was opened, so the next reminder names the rule and not only that the thread is quiet. Send only the fields to change. A field sent is ADDED to what the watch already holds (next_step as a new dated "Update" line under the old text, the references separated by "; "), so nothing already owed is lost; pass replace: true only when the old text must go, and then send the whole of what is still owed. An empty string clears a field. decision rewrites what is being waited on, in place (Destiny or Jason only, a whole replacement, 3,000 characters at most): use it when a new branch of the same decision arrives, instead of opening a second watch or keeping the decision only in next_step, and keep next_step as the literal next action. The thread cannot be changed (that is a different watch). owner_user_id hands the watch to the person who actually closes it (Owner_Correction: Destiny or Jason only, an active builder, refused if that person already holds an open watch on the same thread and record), keeping its id, thread and history. unlink_record: true takes the linked loop or task off the watch, so it stops closing with that record and closes on proof alone: only Destiny or Jason may ask for that, and a watch with no thread is refused. proof_gate sets the proof the watch closes on (SOP 88f178e6: behaviour watches gated on proof are not cancelled silently): only Destiny or Jason may set it, and once set only the person who set it may close the watch, cancelled or answered, or change or lift the gate (an empty string lifts it); a linked record closing no longer moves it. Otherwise only the person who asked for the watch, its owner, Destiny or Jason may change it. Every change is a dated line in the watch\'s history and a decision_watch_updated engine event carrying the old and new value. Returns {ok, changed, watch}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      watch_id: { type: 'string', description: 'DW-…' },
      sop_refs: { type: 'string', description: 'The SOP it ties to: title and BHARAG id. Never invent one.' },
      ns_refs: { type: 'string', description: 'The North Star position or lane ranking it ties to.' },
      next_step: { type: 'string', description: 'The next logged step expected of the owner.' },
      decision: { type: 'string', description: 'The whole new text of what is being waited on, replacing the old (Destiny or Jason only). For a new branch of the same decision.' },
      append: { type: 'boolean', description: 'Kept for older callers: adding is the default now. append: false is the same as replace: true.' },
      replace: { type: 'boolean', description: 'Replace what is held instead of adding to it. Only when the old text must go; send everything still owed.' },
      close_on_reply: { type: 'boolean', description: 'No longer used (26 Oct 2026): no reply closes a watch. Leave it out.' },
      owner_user_id: { type: 'string', description: 'Slack id (U…) of the new owner, when the owner is not the person who closes the watch. Destiny or Jason only as requester_user_id.' },
      unlink_record: { type: 'boolean', description: 'true takes the linked loop or task off the watch, so it closes on proof alone. Only when Destiny or Jason asked.' },
      proof_gate: { type: 'string', description: 'The proof this watch closes on, in the words of the Destiny or Jason who set it; from then on only they close it. Empty string lifts it (only its setter). requester_user_id must be the person setting it.' },
      checkpoints: { type: 'array', description: 'Dated checkpoints (Destiny or Jason only), replacing the whole list; an empty list clears it. While set, the watch posts no wait-based reminder and never escalates: each checkpoint gets at most one reminder before due_at (remind_before_h) and, if not met at due_at, one miss under its miss_code, written on the linked loop. check is how it is judged on the linked loop: order_ids, label_photos, mains_gate, or manual (met only through checkpoint_met). already_surfaced records a past miss that was already said, with where, so it is not posted again.', items: { type: 'object', properties: { key: { type: 'string' }, label: { type: 'string' }, due_at: { type: 'string' }, check: { type: 'string', enum: ['order_ids', 'label_photos', 'mains_gate', 'manual'] }, miss_code: { type: 'string' }, remind_before_h: { type: 'number' }, names: { type: 'string' }, already_surfaced: { type: 'string' } }, required: ['key', 'label', 'due_at', 'check', 'miss_code'] } },
      checkpoint_met: { type: 'object', description: 'Mark one checkpoint met, on proof (a link or a record id).', properties: { key: { type: 'string' }, proof: { type: 'string' } }, required: ['key', 'proof'] },
      link_record: { type: 'object', description: 'Link an open watch to a loop or backlog task it was not opened on (Destiny or Jason only). It then restarts on changes to it and closes when it closes.', properties: { kind: { type: 'string', enum: ['loops', 'lane_backlog'] }, id: { type: 'string' } }, required: ['kind', 'id'] },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking. Required.' },
      dry_run: { type: 'boolean' },
    },
    required: ['watch_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Attach an SOP or North Star reference to a watched decision' },
  handler: (args, deps) =>
    audited('update_decision_watch', args, deps, async () => {
      const id = str(args, 'watch_id');
      const refuse = (reason: string, message: string) => ({ outcome: 'refused', detail: reason, target: id || null, answer: { ok: false, reason, message: `${message} Nothing was changed.` } });
      const requester = bare(str(args, 'requester_user_id'));
      if (!USER_RE.test(requester)) return refuse('requester_required', '"requester_user_id" must be the Slack id (U…) of the person asking.');
      const changes: Partial<Record<dw.Updatable, string | null>> = {};
      for (const f of dw.UPDATABLE) if (typeof args[f] === 'string') changes[f] = args[f] as string;
      const unlinkRecord = args.unlink_record === true;
      const proofGate = typeof args.proof_gate === 'string' ? (args.proof_gate as string) : undefined;
      const decision = typeof args.decision === 'string' ? (args.decision as string) : undefined;
      const ownerUserId = typeof args.owner_user_id === 'string' ? bare(args.owner_user_id as string) : undefined;
      // A client whose tool list predates these three fields sends each as a JSON string (31 Dec 2026,
      // audits 25506 and 25507: both refused "nothing_to_change" with the checkpoints sent).
      const given = { checkpoints: jsonArg(args.checkpoints), met: jsonArg(args.checkpoint_met), link: jsonArg(args.link_record) };
      if (given.checkpoints !== undefined && !Array.isArray(given.checkpoints)) return refuse('bad_checkpoints', 'checkpoints is a list (or the same list as a JSON string).');
      if ([given.met, given.link].some((v) => v !== undefined && (typeof v !== 'object' || v === null))) return refuse('bad_json', 'checkpoint_met and link_record are objects (or the same object as a JSON string).');
      const checkpoints = given.checkpoints as unknown[] | undefined;
      const met = given.met as { key?: unknown; proof?: unknown } | undefined;
      const link = given.link as { kind?: unknown; id?: unknown } | undefined;
      const checkpointMet = met ? { key: String(met.key ?? ''), proof: String(met.proof ?? '') } : undefined;
      if (link && link.kind !== 'loops' && link.kind !== 'lane_backlog') return refuse('bad_record', 'link_record.kind is "loops" or "lane_backlog".');
      const linkRecord = link ? { kind: link.kind as 'loops' | 'lane_backlog', id: String(link.id ?? '').trim() } : undefined;
      if (!Object.keys(changes).length && !unlinkRecord && proofGate === undefined && decision === undefined && ownerUserId === undefined && !checkpoints && !checkpointMet && !linkRecord) return refuse('nothing_to_change', 'Send at least one of decision, sop_refs, ns_refs, next_step, owner_user_id, unlink_record or proof_gate. (close_on_reply is no longer used: no reply closes a watch.)');
      const closeOnReply = undefined;
      const replace = args.replace === true || args.append === false;
      if (args.dry_run === true) return { outcome: 'dry_run', detail: null, target: id, answer: { ok: true, dry_run: true, would_change: { watch_id: id, ...changes, mode: replace ? 'replace' : 'add', ...(decision !== undefined ? { decision } : {}), ...(ownerUserId !== undefined ? { owner_user_id: ownerUserId } : {}), ...(unlinkRecord ? { unlink_record: true } : {}), ...(proofGate !== undefined ? { proof_gate: proofGate } : {}), ...(checkpoints ? { checkpoints } : {}), ...(checkpointMet ? { checkpoint_met: checkpointMet } : {}), ...(linkRecord ? { link_record: linkRecord } : {}), ...(closeOnReply !== undefined ? { close_on_reply: closeOnReply } : {}) } } };
      const r = await dw.update(id, requester, changes, { replace, closeOnReply, unlinkRecord, proofGate, decision, ownerUserId, checkpoints, checkpointMet, linkRecord });
      if (!r.ok) return refuse(r.reason, r.message);
      const gated = r.gate !== undefined;
      return {
        outcome: r.changed.length || r.flipped || r.unlinked || gated || r.owner || r.dated ? 'applied' : 'unchanged',
        detail: r.dated && !r.changed.length ? `${id}: checkpoints or linked record updated by ${requester}${deps.agent ? ` through ${deps.agent}` : ''}` : r.changed.length || r.flipped || r.unlinked ? `${id}: ${[...r.changed.map((c) => c.field), ...(r.flipped ? ['close_on_reply'] : []), ...(r.unlinked ? [`unlinked ${r.unlinked}`] : []), ...(gated ? [r.gate ? 'proof_gate set' : 'proof_gate lifted'] : []), ...(r.owner ? [`owner -> ${r.owner}`] : [])].join(', ')} ${replace ? 'replaced' : 'updated'} by ${requester}${deps.agent ? ` through ${deps.agent}` : ''}` : `${id}: already holds this`,
        target: id,
        answer: { ok: true, watch_id: id, changed: r.changed, watch: dw.show(r.watch), message: gated ? (r.gate ? `${id} is gated on proof: only ${requester} can close it now, on what was set.` : `${id}'s proof gate is lifted.`) : r.unlinked ? `${id} is no longer linked to ${r.unlinked}: it no longer closes with it, and closes on proof alone.` : r.dated ? `${id} updated: ${r.watch.checkpoints ? 'it now runs on its dated checkpoints' : 'saved'}.` : r.changed.length || r.flipped ? `${id} updated${replace ? ' (replaced)' : ', added to what it held'}. Its next reminder will carry this.` : `${id} already holds exactly this; nothing was changed.` },
      };
    }),
};

/** An argument that may arrive as a JSON string. A string that is not JSON is returned as it is, to be refused. */
function jsonArg(v: unknown): unknown {
  if (typeof v !== 'string') return v ?? undefined;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** A date to snooze until: an ISO time with its zone, or a bare day (YYYY-MM-DD, read as 00:00 UTC that day). */
export function parseUntil(raw: string): Date | null {
  const v = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const snoozeDecisionWatch: ToolDefinition = {
  name: 'snooze_decision_watch',
  description:
    `Pause a watch's reminders until a date, by its watch_id (DW-…). Use it when the person a watch is waiting on, whoever asked for it, Destiny or Jason asks not to be reminded for a while ("snooze it until the 30th", "don't remind me till after 10/31"). Never cancel a watch and open a new one to get a longer wait: that loses its history. The watch stays open: its thread is still read, the owner's reply still counts, a linked loop closing still closes it, and nothing is posted until the date; after it, or when clear: true ends it early, the full wait starts again from then, so no reminder goes the moment a snooze lifts. until is the date the person named: a day as YYYY-MM-DD (read as 00:00 UTC that day) or an ISO time with its zone. At most ${dw.RULE.max_snooze_days} days from now; a later date is refused (too_long) and the answer says the latest date allowed, so ask the person to pick one. Ask the person for the date when they did not name one; never pick it for them. A snooze already running is replaced by the new date. clear: true ends a snooze early. Only the watch's owner, the person who asked for it, Destiny or Jason may snooze it. Returns {ok, snoozed_until, watch}. Audited on engine_mcp_writes.`,
  inputSchema: {
    type: 'object',
    properties: {
      watch_id: { type: 'string', description: 'DW-…' },
      until: { type: 'string', description: 'The date the person named: YYYY-MM-DD, or an ISO time with its zone (e.g. 2026-10-30T09:00:00+01:00). Required unless clear is true.' },
      clear: { type: 'boolean', description: 'true ends a running snooze now.' },
      reason: { type: 'string', description: 'Optional. Why, in the person\'s words.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking. Required.' },
      dry_run: { type: 'boolean' },
    },
    required: ['watch_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Snooze a watched decision until a date' },
  handler: (args, deps) =>
    audited('snooze_decision_watch', args, deps, async () => {
      const id = str(args, 'watch_id');
      const refuse = (reason: string, message: string) => ({ outcome: 'refused', detail: reason, target: id || null, answer: { ok: false, reason, message: `${message} Nothing was changed.` } });
      const requester = bare(str(args, 'requester_user_id'));
      if (!USER_RE.test(requester)) return refuse('requester_required', '"requester_user_id" must be the Slack id (U…) of the person asking.');
      const clear = args.clear === true;
      const raw = str(args, 'until');
      if (clear && raw) return refuse('until_and_clear', 'Send until to snooze, or clear: true to end a snooze, not both.');
      if (!clear && !raw) return refuse('until_required', 'Say until when: a day as YYYY-MM-DD, or an ISO time with its zone. Ask the person for the date if they did not name one.');
      const until = clear ? null : parseUntil(raw);
      if (!clear && !until) return refuse('bad_until', `"${raw.slice(0, 60)}" is not a date this can read. Send YYYY-MM-DD, or an ISO time with its zone.`);
      const reason = str(args, 'reason') || null;
      if (args.dry_run === true) {
        const now = Date.now();
        const latest = new Date(now + dw.RULE.max_snooze_days * 86_400_000);
        const problem = until && until.getTime() <= now ? 'not_in_future' : until && until.getTime() > latest.getTime() ? 'too_long' : null;
        return { outcome: 'dry_run', detail: problem, target: id, answer: { ok: !problem, dry_run: true, would_snooze: { watch_id: id, until: until ? until.toISOString() : null, clear }, ...(problem ? { reason: problem, latest_allowed: latest.toISOString() } : {}) } };
      }
      const r = await dw.snooze(id, requester, until, reason);
      if (!r.ok) return refuse(r.reason, r.message);
      const shown = dw.show(r.watch);
      return {
        outcome: r.changed ? 'applied' : 'unchanged',
        detail: r.changed ? `${id} ${until ? `snoozed until ${until.toISOString()}` : 'snooze ended'} by ${requester}${deps.agent ? ` through ${deps.agent}` : ''}` : `${id}: already ${until ? 'snoozed until that date' : 'not snoozed'}`,
        target: id,
        answer: {
          ok: true,
          watch_id: id,
          changed: r.changed,
          snoozed_until: r.snoozed_until ? r.snoozed_until.toISOString() : null,
          next_action_at: shown.next_action_at,
          watch: shown,
          message: until
            ? `${id} is snoozed until ${until.toISOString()}. It stays open: a reply in the thread still counts, and nothing is posted before that date. After it, the full wait starts again from that date before any reminder. Say this plainly to the person.`
            : r.changed
              ? `${id}'s snooze is over. It is watching again, and the full wait starts again from now, so no reminder goes straight away.`
              : `${id} was not snoozed; nothing was changed.`,
        },
      };
    }),
};

export const runDecisionWatch: ToolDefinition = {
  name: 'run_decision_watch',
  description:
    'Run the Decision Watch pass now, the same one the timer runs every five minutes: the in-thread reminders (24 hours, then 72 hours, then 7 days quiet) and the combined DM (one per person per 12 hours, every open watch listed). dry_run defaults to TRUE: nothing is posted or changed and the answer lists what each open watch and each person would get. With dry_run false it reads the threads, closes what its linked loop or task settled and posts whatever is due (no reply closes a watch). watch_id narrows it to one watch. For a person on the connector; in no agent\'s scope.',
  inputSchema: {
    type: 'object',
    properties: {
      dry_run: { type: 'boolean', description: 'Default true.' },
      watch_id: { type: 'string', description: 'Optional. Only this watch (the combined DM pass is skipped).' },
      digest_for: { type: 'string', description: 'Optional Slack id: only this person\'s combined DM. With dry_run true the answer carries the DM\'s text as preview.' },
      digest_now: { type: 'boolean', description: 'Send digest_for\'s combined DM now, whatever the 12-hour gap. Only for the requester\'s own list (digest_for must be requester_user_id).' },
      requester_user_id: { type: 'string' },
    },
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Run the Decision Watch pass' },
  handler: (args, deps) => {
    const dry = args.dry_run !== false;
    return audited('run_decision_watch', { ...args, dry_run: dry }, deps, async () => {
      const digestFor = bare(str(args, 'digest_for')) || undefined;
      const now = args.digest_now === true;
      if (now && (dry || !digestFor || digestFor !== bare(str(args, 'requester_user_id')))) {
        return { outcome: 'refused', detail: 'digest_now', answer: { ok: false, reason: 'digest_now_own_list_only', message: 'digest_now sends a combined DM at once, so it needs dry_run false and digest_for equal to requester_user_id: a person may push only their own list. Nothing was sent.' } };
      }
      const watchId = str(args, 'watch_id') || undefined;
      const r = digestFor && !watchId ? null : await dw.sweep(new Date(), { dry, only: watchId });
      const d = watchId ? null : await dw.digestSweep(new Date(), { dry, only: digestFor, force: now });
      const detail = [
        r ? `${r.looked_at} looked at, ${r.reminded.length} reminded, ${r.closed.length} closed, ${r.escalated.length} escalated, ${r.failed.length} failed` : null,
        d ? `combined DM: ${dry ? `${d.would?.filter((w) => w.action.startsWith('send')).length ?? 0} would send` : `${d.sent.length} sent`}, ${d.held_gap.length} held, ${d.failed.length} failed` : null,
      ].filter(Boolean).join('; ');
      return { outcome: dry ? 'dry_run' : 'applied', detail, answer: { ok: !(d?.failed.length), dry_run: dry, ...(r ?? {}), ...(d ? { digest: d } : {}) } };
    });
  },
};

export const reopenDecisionWatch: ToolDefinition = {
  name: 'reopen_decision_watch',
  description:
    'Open a closed watch again, by its watch_id (DW-…), when it was closed before what it waited on was done (26 Oct 2026, Destiny: a watch closes only on proof). Same id, thread and owner; its reminders count from nothing again and the wait starts now; the old close stays in its history. Refused when another watch on the same thread and person is already open (add to that one instead). Destiny or Jason only; in no agent\'s scope. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      watch_id: { type: 'string', description: 'DW-…' },
      reason: { type: 'string', description: 'Why it is being reopened: what is still owed.' },
      requester_user_id: { type: 'string', description: 'Slack id of Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['watch_id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Reopen a watched decision' },
  handler: (args, deps) =>
    audited('reopen_decision_watch', args, deps, async () => {
      const id = str(args, 'watch_id');
      const refuse = (reason: string, message: string) => ({ outcome: 'refused', detail: reason, target: id || null, answer: { ok: false, reason, message: `${message} Nothing was changed.` } });
      if (deps.agent) return refuse('not_permitted', 'Reopening a watch is a person\'s call, through the connector.');
      const requester = bare(str(args, 'requester_user_id'));
      if (!(dw.APPROVERS as readonly string[]).includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can reopen a watch.');
      const reason = str(args, 'reason');
      if (reason.length < 3) return refuse('reason_required', 'Say what is still owed.');
      if (args.dry_run === true) return { outcome: 'dry_run', detail: null, target: id, answer: { ok: true, dry_run: true, would_reopen: { watch_id: id, reason } } };
      const r = await dw.reopen(id, requester, reason);
      if (!r.ok) return refuse(r.reason, r.message);
      return { outcome: 'applied', detail: `${id} reopened by ${requester}`, target: id, answer: { ok: true, watch_id: id, status: r.watch.status, next_action_at: dw.dueAt(r.watch).toISOString(), message: `${id} is open again. The wait starts now; the first reminder is due ${dw.dueAt(r.watch).toISOString()} if nothing moves.` } };
    }),
};

export const reassignDecisionWatches: ToolDefinition = {
  name: 'reassign_decision_watches',
  description:
    'Hand the watches of someone who has left BHA to an active owner, so they count under that person and they can close them (Jason, C0ASMPYQLG3 1795642017.292079). from_owner_user_id takes every watch of that leaver that needs action (open, or breaking the closure SOP: closed without proof or escalated); watch_ids names them instead. Each goes to to_owner_user_id, or by default to its lane\'s owner (writeGuards LANE_OWNERS), else Destiny. A compliant closed watch is history and stays under its old owner. Same id, thread and history; an open one gets the full wait again under its new owner. Destiny or Jason only, never on an agent token. Without confirm it is a preview listing each watch and where it would go; it moves them only with confirm "REASSIGN <n>", n the number found now. Each move is a history line and a decision_watch_reassigned event. An open watch whose new owner already holds an open watch on the same thread and record is not moved (failed, new_owner_holds_one, naming the held watch): add its ask to that watch and close it as folded into it. One watch that fails never stops the rest, and every outcome is listed. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      from_owner_user_id: { type: 'string', description: 'The leaver (Slack id) whose watches move.' },
      watch_ids: { description: 'Instead, these watches (a list or a comma string, at most 100), each owned by a leaver.', anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      to_owner_user_id: { type: 'string', description: 'One new owner for all of them. Left out: each goes to its lane owner, else Destiny.' },
      reason: { type: 'string', description: 'Why, in a sentence.' },
      confirm: { type: 'string', description: '"REASSIGN <n>", n the number the preview found.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny or Jason.' },
    },
    required: ['reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Hand a leaver\'s watches over' },
  handler: (args, deps) =>
    audited('reassign_decision_watches', args, deps, async () => {
      const { classifyAll, heirFor, needsOwner } = await import('../watchClassify');
      const { isFormerBuilder } = await import('../sources');
      const refuse = (reason: string, message: string) => ({ outcome: 'refused', detail: reason, target: null, answer: { ok: false, reason, message: `${message} Nothing was moved.` } });
      if (deps.agent) return refuse('not_permitted', 'Handing watches over is a person\'s call, through the connector.');
      const by = bare(str(args, 'requester_user_id'));
      if (!(dw.APPROVERS as readonly string[]).includes(by)) return refuse('not_permitted', 'Only Destiny or Jason can hand watches over.');
      const reason = str(args, 'reason').trim();
      if (reason.length < 3) return refuse('reason_required', 'Say why, in a sentence.');
      const from = bare(str(args, 'from_owner_user_id'));
      const ids = idList(args.watch_ids);
      if (!from && !ids.length) return refuse('nothing_named', 'Name the leaver (from_owner_user_id) or the watches (watch_ids).');
      if (ids.length > 100) return refuse('too_many_ids', 'At most 100 watch_ids a call.');
      if (from && !isFormerBuilder(from)) return refuse('owner_active', `<@${from}> is still at BHA. Only a leaver's watches are handed over here.`);
      const to = bare(str(args, 'to_owner_user_id')) || null;
      if (to && isFormerBuilder(to)) return refuse('owner_former', `<@${to}> has left BHA too.`);
      const r = await classifyAll(from ? { owner_user_id: from } : {});
      const picked = r.rows.filter((x) => isFormerBuilder(x.owner_user_id) && (ids.length ? ids.includes(x.watch_id) : needsOwner(x.state)));
      const notMovable = ids.filter((id) => !picked.some((x) => x.watch_id === id));
      const plan = picked.map((x) => ({ id: x.watch_id, from: x.owner_name ?? x.owner_user_id, state: x.state, lane: x.lane, to: to ?? heirFor(x.lane) }));
      const confirmWith = `REASSIGN ${plan.length}`;
      if (str(args, 'confirm') !== confirmWith) {
        const byTo: Record<string, number> = {};
        for (const p of plan) byTo[p.to] = (byTo[p.to] ?? 0) + 1;
        return { outcome: 'dry_run', detail: `${plan.length} would move`, target: from || null, answer: { ok: true, preview: true, found: plan.length, by_new_owner: byTo, ...(notMovable.length ? { not_movable: notMovable } : {}), watches: plan, confirm_with: confirmWith, message: `Nothing moved. ${plan.length} watch${plan.length === 1 ? '' : 'es'} would be handed over; call again with confirm "${confirmWith}".` } };
      }
      const moved: Array<{ id: string; to: string }> = [];
      const failed: Array<{ id: string; reason: string; message: string; held?: string }> = [];
      // One watch that throws never ends the run: on 29 Nov the fifth of 36 threw and the audit line read
      // "error" with eleven already moved and none of them named. Each is tried, and each outcome is listed.
      for (const p of plan) {
        try {
          const x = await dw.reassign(p.id, p.to, by, reason);
          if (x.ok) moved.push({ id: p.id, to: x.to });
          else failed.push({ id: p.id, reason: x.reason, message: x.message, ...(x.held ? { held: x.held } : {}) });
        } catch (e) {
          failed.push({ id: p.id, reason: 'error', message: `${p.id} was not handed over: ${(e as Error).message}` });
        }
      }
      return {
        outcome: moved.length ? 'applied' : 'refused',
        detail: `${moved.length} handed over, ${failed.length} not: ${reason}`,
        target: from || null,
        answer: { ok: failed.length === 0, moved: moved.length, handed: moved, failed, ...(notMovable.length ? { not_movable: notMovable } : {}), message: `${moved.length} handed over${failed.length ? `, ${failed.length} not (see failed)` : ''}.` },
      };
    }),
};


export const readWatchSupervisor: ToolDefinition = {
  name: 'read_watch_supervisor',
  description:
    'The Decision Watch Supervisor in shadow mode (Jason, 2 Dec 2026, C0ASMPYQLG3 1796235110.417289): for every supervised watch (session logs, CST and safety) its latest verdict, would_close only when the Codex record the watch points at has a proof type (test_forced or live_natural), its evidence filled and its linked commits, executions or evidence records resolving, otherwise would_not_close with exactly what is missing (posted once in the watch thread as "still missing"); and how those verdicts compare with the real closes people made. The Supervisor closes nothing; a real close stays close_decision_watch by Destiny or Jason until the comparison holds. Read only.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read the watch Supervisor (shadow)' },
  handler: async () => {
    const sup = await import('../watchSupervisor');
    return sup.read();
  },
};

export const runWatchSupervisor: ToolDefinition = {
  name: 'run_watch_supervisor',
  description:
    'Run the Decision Watch Supervisor pass now, the one its timer runs every 15 minutes, in shadow mode: judge each session-log, CST and safety watch against its Codex record, record the verdict, write a builder\'s "proof type:" reply in the watch thread onto their log, and post one "still missing" reply per new set of gaps (at most 12 a day). It never closes a watch. dry_run defaults to TRUE: nothing is written or posted and the answer lists each verdict. watch_id narrows it to one watch; post: false records verdicts without posting. For a person on the connector; in no agent\'s scope.',
  inputSchema: {
    type: 'object',
    properties: {
      dry_run: { type: 'boolean', description: 'Default true.' },
      watch_id: { type: 'string', description: 'Optional. Only this watch.' },
      post: { type: 'boolean', description: 'Default true. False records verdicts and posts nothing.' },
      requester_user_id: { type: 'string' },
    },
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Run the watch Supervisor (shadow)' },
  handler: (args, deps) => {
    const dry = args.dry_run !== false;
    return audited('run_watch_supervisor', { ...args, dry_run: dry }, deps, async () => {
      if (deps.agent) return { outcome: 'refused', detail: 'agent token', answer: { ok: false, reason: 'not_for_agents', message: 'run_watch_supervisor is a person\'s tool; its timer runs it every 15 minutes.' } };
      const sup = await import('../watchSupervisor');
      const r = await sup.run({ dry_run: dry, watch_id: str(args, 'watch_id') || null, post: args.post !== false });
      const posted = r.checked.filter((c) => c.posted).length;
      const detail = `${r.checked.length} supervised, ${r.checked.filter((c) => c.verdict === 'would_close').length} would close, ${posted} still-missing posted, ${r.skipped_out_of_scope} out of scope`;
      return { outcome: dry ? 'dry_run' : 'applied', detail, answer: { ok: true, dry_run: dry, mode: 'shadow', ...r } };
    });
  },
};

/**
 * `set_watch_upstream` (6 Dec 2026, Destiny; LOOP-1796135243687-XC83): the one upstream item a watch waits on,
 * so an owner waiting on someone else's work is not reminded as if they could act.
 */
export const setWatchUpstream: ToolDefinition = {
  name: 'set_watch_upstream',
  description:
    'Say that an open watch waits on upstream work, by its watch_id (DW-…) and the upstream id: another watch (DW-…), a loop (LOOP-…) or a backlog task (TASK-…). Use it when the owner cannot act until that item is done (for example Destiny can only post the rover pack after Jegan\'s pass watch closes). While the upstream is open no reminder or escalation is posted for this watch and it is not overdue; its thread is still read and a reply still counts. When the upstream closes, the sweep releases the watch and the full wait starts again from then, so nobody is reminded the moment it lands. clear: true takes the upstream off by hand and also restarts the wait from now. Refused: an id that is not found (upstream_not_found), already closed (upstream_closed: the owner can act now), the watch itself (self), or a watch that already waits on this one (cycle). Only the watch\'s owner, the person who asked for it, Destiny or Jason may set it. Returns {ok, waits_on, watch}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      watch_id: { type: 'string', description: 'DW-…' },
      upstream_id: { type: 'string', description: 'The item it waits on: DW-…, LOOP-… or TASK-….' },
      clear: { type: 'boolean', description: 'true takes the upstream off now; the full wait starts again from now.' },
      reason: { type: 'string', description: 'Why, in a line. Kept in the watch history.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking. Required.' },
      dry_run: { type: 'boolean' },
    },
    required: ['watch_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE, title: 'Make a watch wait on upstream work' },
  handler: (args, deps) =>
    audited('set_watch_upstream', args, deps, async () => {
      const id = str(args, 'watch_id');
      const refuse = (reason: string, message: string) => ({ outcome: 'refused', detail: reason, target: id || null, answer: { ok: false, reason, message: `${message} Nothing was changed.` } });
      const requester = bare(str(args, 'requester_user_id'));
      if (!USER_RE.test(requester)) return refuse('requester_required', '"requester_user_id" must be the Slack id (U…) of the person asking.');
      const up = typeof args.upstream_id === 'string' ? (args.upstream_id as string).trim() : '';
      const clear = args.clear === true;
      if (clear && up) return refuse('upstream_and_clear', 'Send upstream_id to set it, or clear: true to take it off, not both.');
      if (!clear && !up) return refuse('nothing_to_change', 'Send upstream_id (DW-…, LOOP-… or TASK-…), or clear: true.');
      const reason = typeof args.reason === 'string' ? (args.reason as string) : null;
      if (args.dry_run === true) {
        const st = up ? await dw.upstreamState(up.toUpperCase()) : null;
        return { outcome: 'dry_run', detail: null, target: id, answer: { ok: true, dry_run: true, would_set: { watch_id: id, waits_on: clear ? null : up.toUpperCase() }, ...(st ? { upstream: st } : {}) } };
      }
      const r = await dw.setUpstream(id, requester, clear ? null : up, reason);
      if (!r.ok) return refuse(r.reason, r.message);
      return {
        outcome: r.changed ? 'applied' : 'unchanged',
        detail: r.changed ? `${id} ${r.waits_on ? `waits on ${r.waits_on}` : 'upstream cleared'} by ${requester}${deps.agent ? ` through ${deps.agent}` : ''}` : `${id}: already so`,
        target: id,
        answer: {
          ok: true,
          watch_id: id,
          waits_on: r.waits_on,
          watch: dw.show(r.watch),
          message: !r.changed
            ? `${id} already ${r.waits_on ? `waits on ${r.waits_on}` : 'waits on nothing upstream'}; nothing was changed.`
            : r.waits_on
              ? `${id} now waits on ${r.upstream_label ?? r.waits_on}. No reminder goes while that is open; when it closes the full wait starts again from then.`
              : `${id} no longer waits on anything upstream. It is watching again, and the full wait starts again from now.`,
        },
      };
    }),
};

export const DECISION_WATCH_WRITE_TOOLS: ToolDefinition[] = [readWatchSupervisor, runWatchSupervisor, reassignDecisionWatches, openDecisionWatch, listDecisionWatches, classifyDecisionWatches, closeDecisionWatch, updateDecisionWatch, snoozeDecisionWatch, runDecisionWatch, reopenDecisionWatch, setWatchUpstream];
