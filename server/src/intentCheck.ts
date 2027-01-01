/**
 * The intent check: Bays' writes are checked against what was actually asked (13 Nov 2026, Destiny —
 * Jason in C0AF7AGC2UV 1794497180.571389; SOPs 4c413e97 and 05ccd8ab, watch DW-1794529248141-RHRX).
 *
 * Jason's rule for any Bays step that turns founder or builder intent into a decision or a loop move:
 * read it back, check it, retry once, then an incident. For a write the read-back has to come before
 * the write, because checking the reply afterwards finds a loop already closed or a watch already
 * opened. So on Bays' token, a call to one of `CHECKED` runs here first:
 *
 *  1. The ask is read from Slack by this server, never taken from the agent: the message the agent
 *     names in `ask` (channel, thread, message ts, all in its context block), with the thread before
 *     it. A tool that already carries a channel and thread (a watch, a file post) falls back to the
 *     newest message a person posted there. A scheduled task names itself and is checked against the
 *     task it says it is, which must be one Bays has.
 *  2. A small model answers one question: does this action (the loop and what is done to it; the
 *     watch's owner and wording; who a message goes to and what it says) match what was asked?
 *  3. A match runs the tool as before. A miss writes nothing and answers `intent_mismatch` with the
 *     reason, so Bays corrects the call once. A second miss on the same ask and tool writes nothing,
 *     answers `intent_mismatch_repeated`, and opens an incident on the Bays lane.
 *
 * A call with no ask it can read is refused `ask_required` (not counted as a miss: it is a missing
 * argument, and the answer says exactly what to send). When neither model can give a verdict nothing is
 * written (SH-1, 27 Dec 2026): the call is held, recorded `unchecked`, opened as an incident and replayed
 * with the check run again (writeReplay.ts). There is no switch that lets an unchecked write through.
 * A dry run, an approved call and every caller that is not Bays or Genie are not checked. Every check is a
 * row in `engine_intent_checks` (migration 135).
 */
import * as p1Rank from './p1NudgeRank';
import { loopList } from './loopList';
import { createHash, randomUUID } from 'node:crypto';
import { query } from './db';
import * as slack from './slack';
import { readThreadAsGenie } from './genieSlack';
import { closesLoop, structuralVerdict } from './loopCloseStructural';
import * as bharag from './bharag';
import * as mirror from './mirror';
import * as events from './events';
import * as friction from './friction';
import * as engineEvents from './engineEvents';
import { PEOPLE } from './mcp/northStarTools';
import * as intentHeal from './intentHeal';
import * as writeReplay from './writeReplay';
import { transcribe as transcribeAudio } from './mcp/audioTools';

/** Which agents are checked. Bays is the one turning founder and builder asks into actions. */
// 20 Nov 2026 (Genie rebuild step 13.1): Genie writes on the same rules as Bays.
export const CHECKED_AGENTS = new Set(['bays', 'genie']);

/** Two misses on one ask and tool within this window raise an incident. */
const MISS_WINDOW_HOURS = 6;
const MODEL_TIMEOUT_MS = 25_000;
/**
 * Room for the answer (13 Nov 2026): at 300 tokens (200 on the reply check) the JSON was often cut off,
 * and 31 of 44 intent checks came back with no text at all, so the write went through unchecked.
 */
const MAX_TOKENS = 1500;
/**
 * The model thinks before it answers, and its thinking is counted in max_tokens (25 Dec 2026, INC-BAYS.AGENT-366 and
 * -368). On a long ask it spent all 1,500 thinking and sent back nothing, and the write went through unchecked: 15 of
 * the 16 unchecked writes from 21 to 25 Dec. The first try now has room to think. Where it still gives no answer, the
 * same model is asked once more with thinking off, so all of its room goes to the answer.
 */
const THINKING_TOKENS = 4000;
interface Attempt { max_tokens: number; thinking: boolean; timeout_ms: number }
const ATTEMPTS: Attempt[] = [
  { max_tokens: THINKING_TOKENS, thinking: true, timeout_ms: MODEL_TIMEOUT_MS },
  { max_tokens: MAX_TOKENS, thinking: false, timeout_ms: 12_000 },
];
/** Thinking off, in each provider's own words. */
export function thinkingOff(anthropic: boolean): Record<string, unknown> {
  return anthropic ? { thinking: { type: 'disabled' } } : { reasoning: { enabled: false } };
}
/** The answer came, and it held no verdict. Anything else (credit, a refusal, a timeout) is not asked again. */
class NoVerdict extends Error {}

/** Why a model stopped and what it sent, for an answer that was empty or not JSON. */
export function stopNote(json: Record<string, unknown>, anthropic: boolean): string {
  if (anthropic) {
    const blocks = ((json.content as { type?: string }[]) || []).map((b) => b.type || '?');
    return `stop ${String(json.stop_reason ?? '?')}, blocks [${blocks.join(', ')}]`;
  }
  const c = ((json.choices as { finish_reason?: string; message?: { content?: unknown; reasoning?: unknown } }[]) || [])[0];
  return `finish ${String(c?.finish_reason ?? '?')}${c?.message?.reasoning ? ', reasoning only' : ''}`;
}
const CONTEXT_MESSAGES = 12;

export const ASK_PROPERTY = {
  type: 'object',
  description:
    'The message that asked for this, so the server can check the action against it before anything is written. From your context block: { "channel_id": "C…", "thread_ts": "…", "message_ts": "…" } (message_ts is the "message ts" line). To act on a person\'s memo higher up the thread, never copy its ts by hand: send message_ts "latest:<name>" (for example "latest:Jason") or latest_from "<name or Slack id>", and the server finds that person\'s newest message in the thread. In a scheduled task run: { "scheduled_task": "<the task name>" }. Only when there is no Slack message (a dashboard panel or another system asked): { "text": "<the question as asked>" }. A miss is refused with the reason: correct the call once; a second miss on the same ask raises an incident.',
  properties: {
    channel_id: { type: 'string' },
    thread_ts: { type: 'string' },
    message_ts: { type: 'string' },
    latest_from: { type: 'string' },
    scheduled_task: { type: 'string' },
    text: { type: 'string' },
  },
  additionalProperties: false,
};

/* ------------------------------------------------------------ the action, in words */

type Args = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
/**
 * Who each Slack id is (25 Nov 2026, INC-BAYS.AGENT-134 and -135): a nudge Jason asked Genie to send Destiny was
 * refused twice because the text said <@U0AEW3TBYH1> and the check could not tell that id was Destiny, and a post
 * cc'ing <@U0AF011R821> was refused as "nothing shows that id is Jegan's". Every <@id> the check is shown now carries
 * the person's name beside it.
 */
export const NAMES: Record<string, string> = { ...PEOPLE, U0BD5EA1F71: 'Bays (the bot)', U0ADAEB9JTH: 'Genie (the bot)' };
// Idempotent (25 Nov 2026): a text named twice (clip, then shown) read "<@U..> (Jegan) (Jegan)"; a tag already followed by its name is left as it is.
export const named = (s: string): string =>
  s.replace(/<@([UW][A-Z0-9]+)(\|[^>]*)?>( \(([^)]*)\))?/g, (m, id: string, _alias: string | undefined, tail: string | undefined, given: string | undefined) =>
    NAMES[id] && !(tail && given === NAMES[id]) ? `${m.slice(0, m.length - (tail ?? '').length)} (${NAMES[id]})${tail ?? ''}` : m);
const clip = (v: unknown, n: number): string => {
  const s = named(typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};
/**
 * A long text the action sends whole, shown long enough to judge (18 Nov 2026, INC-BAYS.AGENT-112 and -113: a DM
 * Jason asked to go word for word was clipped at 1,500 characters for the check, which then read the "…" as Bays
 * cutting the message and refused it twice). Past the limit the view says it is shortened and the text is sent whole.
 */
export const shown = (v: unknown, n: number): string => {
  const s = named(typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v));
  return s.length > n ? `${s.slice(0, n)} [this view is shortened for the check: the full text is ${s.length} characters and is sent whole]` : s;
};
const person = (id: string): string => (id ? `${NAMES[id] || 'unknown person'} (${id})` : '(nobody)');
const ids = (v: unknown): string[] =>
  (Array.isArray(v) ? v.map(String) : String(v ?? '').split(/[\s,;]+/)).map((t) => (/[UW][A-Z0-9]{6,}/.exec(t) || [''])[0]).filter(Boolean);

async function loopRow(args: Args): Promise<{ loop_id: string; what: string; status: string; assignee: string; fields: Record<string, unknown> } | null> {
  const nid = str(args.natural_id) || str(args.loop_id);
  const id = str(args.id);
  if (!nid && !id) return null;
  const r = await query<{ natural_id: string; fields: Record<string, unknown> }>(
    `SELECT natural_id, fields FROM engine_loops WHERE ${nid ? 'natural_id = $1' : 'id::text = $1'} ORDER BY updated_at DESC LIMIT 1`,
    [nid || id],
  );
  const row = r.rows[0];
  if (!row) return null;
  return { loop_id: row.natural_id, what: str(row.fields.What), status: str(row.fields.Status), assignee: str(row.fields['Assignee Slack User ID']), fields: row.fields };
}

async function watchRow(watchId: string): Promise<{ decision: string; owner: string; status: string } | null> {
  if (!watchId) return null;
  const r = await query<{ decision: string; owner_user_id: string; status: string }>(`SELECT decision, owner_user_id, status FROM engine_decision_watches WHERE watch_id = $1`, [watchId]);
  const w = r.rows[0];
  return w ? { decision: w.decision, owner: w.owner_user_id, status: w.status } : null;
}

/**
 * Each field an update sets, with what the loop holds in it now (15 Nov 2026, INC-BAYS.AGENT-097:
 * the check was shown only the new value, so an "append to the Progress Note" ask on an empty note
 * read as a replace and was refused twice). An empty field is said to be empty, so writing into it
 * is plainly an append; a full one shows its current text, so a write that drops it can be seen.
 */
export function fieldChanges(current: Record<string, unknown> | null, set: Args): string {
  const parts = Object.keys(set).map((k) => {
    const now = current ? current[k] : undefined;
    const added = set[k] === null ? null : addedText(now, set[k]);
    if (added) return `${k} (holds text now; this keeps all of it word for word and adds, ${added.where}: "${clip(added.text, 800)}")`;
    const was = now === undefined || now === null || now === '' ? (current ? 'empty now' : 'current value not read') : `now "${clip(now, 400)}"`;
    return `${k} (${was}) -> ${set[k] === null ? 'removed' : `"${clip(set[k], 800)}"`}`;
  });
  return parts.join('; ') || '(none)';
}

/**
 * When a new value keeps the whole current text and only adds to it, the part added and where (16 Nov 2026,
 * INC-BAYS.AGENT-102 and -103: Bays put a dated note above Jegan's 13 Nov note, the check saw both values cut at
 * 400 and 800 characters, could not see the old note was still there, and refused it twice as a replace).
 * Whitespace is not compared; every word and mark of the current text must be there, in order, untouched.
 */
export function addedText(current: unknown, next: unknown): { where: 'above it' | 'below it' | 'around it'; text: string } | null {
  if (typeof current !== 'string' || typeof next !== 'string') return null;
  const ws = (s: string) => s.replace(/\s+/g, ' ').trim();
  const cur = ws(current);
  const nxt = ws(next);
  if (!cur || cur === nxt) return null;
  const at = nxt.indexOf(cur);
  if (at < 0) return null;
  const before = nxt.slice(0, at).trim();
  const after = nxt.slice(at + cur.length).trim();
  if (!before && !after) return null;
  const where = before && after ? 'around it' : before ? 'above it' : 'below it';
  return { where, text: [before, after].filter(Boolean).join(' ... ') };
}

const loopLine = (l: { loop_id: string; what: string; status: string; assignee: string } | null, fallback: string): string =>
  l ? `loop ${l.loop_id} ("${clip(l.what, 300)}"; as it stands now, before this action: ${l.status || 'no status'}, assigned to ${person(l.assignee)})` : `loop ${fallback || '(not named)'} (not found on the dashboard)`;

/**
 * A watch as it stands, marked as context (18 Nov 2026, INC-BAYS.AGENT-110: an update adding Jason's line to OWYM's
 * next step was refused twice because the watch's existing owed text, shown beside it, held items the message never
 * named; the check read what the watch already said as part of the change).
 */
const watchLine = (w: { decision: string; owner: string } | null): string =>
  w ? ` (as it stands now, before this action: owner ${person(w.owner)}, already owes "${clip(w.decision, 400)}")` : ' (not found)';

/**
 * The close arguments a loop update carries (15 Dec 2026, INC-BAYS.AGENT-278: describe() showed only fields and
 * append, so a close's why, evidence and assumptions never reached the checker). They arrive as the tools' own
 * `why`, `evidence` and `assumptions` (writeTools.rationaleFields), as `close_why` style aliases, or already
 * inside `fields` as "Close Why" and so on; each is shown whole up to 3,000 characters.
 */
export function closeLine(args: Args): string {
  const f = (args.fields && typeof args.fields === 'object' ? args.fields : {}) as Args;
  const pick = (a: string, b: string, c: string) => str(args[a]) || str(args[b]) || str(f[c]);
  const why = pick('why', 'close_why', 'Close Why');
  const evidence = pick('evidence', 'close_evidence', 'Close Evidence');
  const assumptions = pick('assumptions', 'close_assumptions', 'Close Assumptions');
  const parts = [
    why ? `Close reason: "${shown(why, 3000)}".` : '',
    evidence ? `Evidence: "${shown(evidence, 3000)}".` : '',
    assumptions ? `Assumptions: "${shown(assumptions, 3000)}".` : '',
  ].filter(Boolean);
  return parts.join(' ');
}

/**
 * An object argument as the writer reads it (22 Dec 2026, Jason in C0ASMPYQLG3 1797908866.543339, IC-1797908653143-AA6C).
 * An agent may send `append`, `fields` or `replace` as JSON text. writeTools reads that text, but the check read only an
 * object, so it was shown a change with nothing in it and refused a P1 blocker note blind (24 refusals from 3 Dec).
 */
export function objectArg(v: unknown): Args | null {
  let a = v;
  if (typeof a === 'string' && a.trim().startsWith('{')) {
    try {
      a = JSON.parse(a);
    } catch {
      return null;
    }
  }
  return a && typeof a === 'object' && !Array.isArray(a) ? (a as Args) : null;
}

/** What an update does to a loop: fields set, entries added, exact text swapped, close reasons. Never empty: a call whose change cannot be read says so. */
export function updateView(args: Args, setLine: string): string {
  const ap = objectArg(args.append);
  const adds = ap ? Object.entries(ap).map(([k, v]) => `${k} gains, below everything it holds now (which stays word for word): ${shown(v, 3000)}`).join('; ') : '';
  const rp = objectArg(args.replace);
  const swaps = rp ? Object.entries(rp).map(([k, v]) => `in ${k}, only these exact passages change and the rest stays word for word: ${shown(v, 3000)}`).join('; ') : '';
  const parts = [setLine, adds ? `Adds: ${adds}.` : '', swaps ? `Replaces: ${swaps}.` : '', closeLine(args)].filter(Boolean);
  if (parts.length) return parts.join(' ');
  const { kind: _k, natural_id: _n, natural_ids: _ns, id: _i, requester_user_id: _r, ask: _a, ...rest } = args;
  void _k; void _n; void _ns; void _i; void _r; void _a;
  return `The change could not be read from the call; what it sent: ${shown(rest, 3000)}.`;
}

/**
 * The action a call would take, in plain words, or null when the call is not one this check covers
 * (another kind, a dry run). Each tool's own arguments, plus what the dashboard holds for the target,
 * so a loop named only by id is still checked by what it is.
 */
export async function describe(tool: string, args: Args): Promise<string | null> {
  if (args.dry_run === true) return null;
  switch (tool) {
    case 'update_record': {
      if (args.kind !== 'loops') return null;
      const l = await loopRow(args);
      const f = objectArg(args.fields) ?? {};
      const verb = /^closed$/i.test(str(f.Status)) ? 'Close' : 'Change';
      const set = Object.keys(f).length ? `Fields set: ${clip(fieldChanges(l ? l.fields : null, f), 2400)}.` : '';
      return `${verb} ${loopLine(l, str(args.natural_id) || str(args.id))}. ${updateView(args, set)}`;
    }
    case 'update_records': {
      const list = loopList(args.natural_ids);
      // Text that is not a list of loops is not a change to judge: the writer reads it the same way and refuses it
      // by name, and the ask keeps its one correction.
      if (list.some((id) => !id.startsWith('LOOP-'))) return null;
      const lines = await Promise.all(list.slice(0, 25).map(async (id) => loopLine(await loopRow({ natural_id: id }), id)));
      const f = objectArg(args.fields) ?? {};
      const set = Object.keys(f).length ? `Fields set on each: ${clip(JSON.stringify(f), 2400)}.` : '';
      return `Make the same change on ${list.length} loops: ${lines.join('; ')}. ${updateView(args, set)}`;
    }
    case 'create_record': {
      if (args.kind !== 'loops') return null;
      // Genie sometimes sends fields as a JSON string (26 Dec 2026, INC-BAYS.AGENT-379: a full loop was shown
      // to the check as an empty one, which spent the one correction).
      const f = objectArg(args.fields) ?? {};
      return `Open a new loop: "${clip(f.What, 600)}", lane ${str(f.lane_tag) || '(none)'}, assigned to ${person(str(f['Assignee Slack User ID']))}, status ${str(f.Status) || 'Open'}.`;
    }
    case 'archive_record': {
      if (args.kind !== 'loops') return null;
      const l = await loopRow(args);
      return `Close ${loopLine(l, str(args.natural_id) || str(args.id))}. Reason given: "${clip(args.reason, 600)}".`;
    }
    case 'move_loop': {
      const l = await loopRow(args);
      return `Move ${loopLine(l, str(args.loop_id))} to builder ${str(args.to_builder) || '(none)'}. Reason given: "${clip(args.reason, 600)}".`;
    }
    case 'open_decision_watch':
      return `Open a Decision Watch with owner ${person(str(args.owner_user_id))}, who is to owe: "${clip(args.decision, 1200)}". Next step: "${clip(args.next_step, 600)}".`;
    case 'update_decision_watch': {
      const w = await watchRow(str(args.watch_id));
      // A watch's next step and references are added to by default (14 Oct 2026); only replace: true takes text
      // away (18 Nov 2026: an add to OWYM was refused once as "may replace" because the view did not say so).
      const replacing = args.replace === true || args.append === false;
      // proof_gate is named too (1 Dec 2026, IC-1796137421147-F904): Jason's three-proof canon for X3UK was refused
      // as "changes nothing named" because the view left the gate out. The gate is replaced whole, never added to.
      const change = ['next_step', 'sop_refs', 'ns_refs', 'close_on_reply', 'unlink_record', 'replace', 'proof_gate', 'owner_user_id']
        .filter((k) => args[k] !== undefined)
        .map((k) => k === 'proof_gate'
          ? (args[k] === '' ? 'proof_gate (the proof the watch closes on) lifted' : `proof_gate (the proof the watch closes on) set to, replacing any gate it held: ${clip(args[k], 2000)}`)
          : ['next_step', 'sop_refs', 'ns_refs'].includes(k) && typeof args[k] === 'string' && args[k] !== ''
          ? `${k} ${replacing ? 'replaced with' : 'gains, below everything it holds now (which stays word for word)'}: ${clip(args[k], 600)}`
          : `${k}: ${clip(args[k], 600)}`)
        .join('; ');
      return `Change Decision Watch ${str(args.watch_id)}${watchLine(w)}. This changes only: ${change || 'nothing named'}.`;
    }
    case 'close_decision_watch': {
      const w = await watchRow(str(args.watch_id));
      return `Close Decision Watch ${str(args.watch_id)}${watchLine(w)} as ${str(args.outcome) || '(no outcome)'}. Reason: "${clip(args.reason, 500)}". Proof: ${clip(args.proof, 300)}.`;
    }
    case 'snooze_decision_watch': {
      const w = await watchRow(str(args.watch_id));
      return `${args.clear === true ? 'End the snooze on' : `Snooze until ${str(args.until) || '(no date)'}`} Decision Watch ${str(args.watch_id)}${watchLine(w)}. Reason: "${clip(args.reason, 400)}".`;
    }
    case 'set_nudge_due':
      return `Move the stored need-by of nudge ${str(args.nudge_id)} to ${str(args.due_date)}, the date ${str(args.source_id)} holds. Nothing is sent to anyone.`;
    case 'set_watch_upstream': {
      const w = await watchRow(str(args.watch_id));
      return `${args.clear === true ? 'Take the upstream wait off' : `Make wait on ${str(args.upstream_id) || '(nothing named)'}`} Decision Watch ${str(args.watch_id)}${watchLine(w)}: no reminder goes while it is open. Reason: "${clip(args.reason, 400)}".`;
    }
    case 'send_nudge': {
      const to = ids(args.recipients).map(person).join(', ') || '(nobody)';
      const cc = ids(args.cc).map(person).join(', ');
      return `Send a Slack DM as Bays to ${to}${cc ? `, with a marked copy to ${cc}` : ''}. The message says: "${shown(args.text, 6000)}".`;
    }
    case 'post_file':
      return `Post a file titled "${clip(args.title, 200)}" to ${str(args.channel_id)}${str(args.thread_ts) ? ` in thread ${str(args.thread_ts)}` : ''}, with the comment "${clip(args.initial_comment, 400)}". It opens: "${clip(args.content, 1200)}".`;
    case 'post_channel_message':
      return `Post a message in ${str(args.destination)}${str(args.thread_ts) ? ` in thread ${str(args.thread_ts)}` : ''}. It says: "${shown(args.text, 6000)}".`;
    case 'edit_doc':
      return `Change the Google Doc ${str(args.document_id)}: ${Array.isArray(args.replacements) && args.replacements.length ? `replace ${clip(args.replacements, 1500)}` : 'no replacements'}${typeof args.append === 'string' && args.append ? `; add at the end: "${clip(args.append, 1500)}"` : ''}.`;
    case 'set_income_board_item':
      return `${str(args.action) === 'remove' ? 'Take' : 'Put'} ${str(args.record_id)} ${str(args.action) === 'remove' ? 'off' : 'on'} the Production-Income Board${str(args.target_date) ? `, target date ${str(args.target_date)}` : ''}. Reason given: "${clip(args.reason, 400)}".`;
    case 'log_sop':
      return `Log a new ${/^Spec\s+--/i.test(str(args.title)) ? 'spec' : 'SOP'} in BHARAG titled "${clip(args.title, 300)}"${str(args.contract_key) ? `, saved as a DRAFT version of contract ${str(args.contract_key)} (not a live rule)` : ''}${Array.isArray(args.tags) && args.tags.length ? `, tagged ${args.tags.join(', ')}` : ''}. Its text: "${shown(args.content, 6000)}".`;
    case 'edit_sop':
      return `Edit SOP ${str(args.id) || str(args.title) || '(not named)'}. ${args.content !== undefined ? `Its text becomes: "${shown(args.content, 6000)}"` : `Replacements: ${clip(args.replacements, 1200)}`}. Reason given: "${clip(args.reason, 400)}".`;
    case 'append_sop':
      return `Add a section at the END of SOP ${str(args.id) || '(not named)'}, keeping its existing text. The section says: "${shown(args.section, 6000)}". Reason given: "${clip(args.reason, 400)}".`;
    case 'promote_proof_pack':
      return `Check proof pack ${str(args.submission_id)} against the Evidence Promotion bar${args.dry_run === false ? ' and, if every check passes, tag it engine-accepted' : ' (a dry run, nothing is written)'}. EVs: ${clip(args.evs, 300)}. Loops: ${clip(args.loops, 300)}. Contradictions listed: ${clip(args.contradictions ?? [], 400)}.`;
    case 'reject_approval':
      return `Reject approval card ${str(args.approval_id)} as ${named(`<@${str(args.requester_user_id)}>`)}, so nothing it held runs. Reason given: "${clip(args.reason, 400)}".`;
    case 'register_asset':
      return `Register a file record for ${str(args.slack_file) || str(args.drive_file) || str(args.evidence_id) || '(no file named)'} on ${clip(args.loop_ids, 300)}, uploaded by ${named(`<@${str(args.uploader_id)}>`)}${args.plant_ids ? `, plants ${clip(args.plant_ids, 60)}` : ', plants unknown'}${str(args.vantage) ? `, vantage ${str(args.vantage)}` : ''}${str(args.rack_id) ? `, rack ${str(args.rack_id)}` : ''}.`;
    case 'register_drive_folder':
      return `Register every file in Drive folder ${str(args.folder)} as unlabelled records on ${clip(args.loop_ids, 300)}, uploaded by ${named(`<@${str(args.uploader_id)}>`)}, plants unknown.`;
    case 'label_asset':
      return `${args.verify === true ? 'Verify, as a witness,' : 'Change the labels on'} file record ${str(args.asset_id)}: ${clip(Object.fromEntries(Object.entries(args).filter(([k]) => ['rack_id', 'plant_ids', 'vantage', 'captured_on', 'captured_at', 'note', 'caption', 'mirror_evidence_id', 'label_message_link'].includes(k))), 800)}. Reason: "${clip(args.reason, 300)}".`;
    case 'link_asset':
      return `Add loop ${str(args.loop_id)} to file record ${str(args.asset_id)}, keeping its other loops.`;
    case 'unlink_asset':
      return `Take loop ${str(args.loop_id)} off file record ${str(args.asset_id)}. Reason: "${clip(args.reason, 300)}".`;
    case 'attach_loop_proof':
      return `Attach the photos and videos the executor or owner of ${str(args.loop_id)} posted in its threads${Array.isArray(args.threads) && args.threads.length ? ` and in ${args.threads.join(', ')}` : ''} as file records on that loop, each captioned with the poster's own words.`;
    case 'big_media_from_slack':
      return `Copy Slack file ${str(args.slack_file)} into the private big-media bucket for file record ${str(args.asset_id)} on ${str(args.loop_id)}, for ${named(`<@${str(args.requester_user_id)}>`)} who asked for it.`;
    case 'link_big_media':
      return `Link big-media object ${str(args.object_id)} to file record ${str(args.asset_id)}, for ${named(`<@${str(args.requester_user_id)}>`)} who asked for it.`;
    case 'record_nudge_outcome':
      return `Record that ${named(`<@${str(args.requester_user_id)}>`)} ${str(args.outcome) === 'acted' ? 'acted on' : 'did not act on'} nudge ${str(args.nudge_id)}${str(args.outcome) === 'acted' ? `, with proof ${clip(args.proof, 200)} and debrief ${clip(args.debrief, 500)}` : `, because "${clip(args.why, 400)}" (${str(args.category)})`}, from their own message ${str(args.source_link)}.`;
    case 'create_milestone':
      return `Create the milestone "${clip(args.name, 200)}" (${str(args.type)}), target ${str(args.target_date) || `${str(args.window_start)} to ${str(args.window_end)}`}, owner ${named(`<@${str(args.owner)}>`)}, linked loops ${clip(args.linked_loops, 300)}, as ${named(`<@${str(args.requester_user_id)}>`)} asked.`;
    case 'update_milestone':
      return `Change milestone ${str(args.milestone_id)}${args.status ? ` to ${str(args.status)}` : ''}${args.target_date || args.window_start ? ' with a new target' : ''}${args.reason ? `, because "${clip(args.reason, 400)}"` : ''}, as ${named(`<@${str(args.requester_user_id)}>`)} asked.`;
    case 'link_milestone':
      return `${str(args.action) === 'remove' ? 'Take' : 'Add'} ${str(args.id)} ${str(args.action) === 'remove' ? 'off' : 'to'} milestone ${str(args.milestone_id)}${args.reason ? `, because "${clip(args.reason, 300)}"` : ''}.`;
    case 'ack_p1_failure':
      return `Acknowledge Pilot 1 failure ${str(args.failure_id)} as ${named(`<@${str(args.requester_user_id)}>`)}, writing on its loop that they are doing: "${clip(args.action, 600)}".`;
    case 'draft_excused_session':
      return `Draft an excused session (0% pay, protects against a missed-log penalty) for ${named(`<@${str(args.builder_user_id)}>`)}: ${str(args.block_type)} from ${str(args.block_start)} to ${str(args.block_end)}${Array.isArray(args.days) ? ` for ${args.days.join(', ')}` : ''}. Evidence: ${clip(args.evidence, 600)}. Note: "${clip(args.note, 300)}".`;
    case 'record_build_outcome':
      return `Record that ${named(`<@${str(args.requester_user_id)}>`)} ${args.used === false ? 'did not use' : 'used'} the recommendation on build gate ${str(args.gate_id)}${args.usefulness_rating ? `, rating it ${String(args.usefulness_rating)} of 5` : ''}${args.reason ? `, because "${clip(args.reason, 600)}"` : ''}. It matches only when the message itself says that person accepts or rejects what was proposed; asking for a design or a build is not accepting one.`;
    default:
      return null;
  }
}

/**
 * A build's used / not used answer and its rating are the person's own (31 Dec 2026, Destiny). Genie recorded Jason as
 * having accepted a design and rated it 5 of 5 from the message that asked for it (BG-1798675697070-MWDJ). On an agent
 * token the answer must be that person's own Slack message, sent after the choice was logged, and a rating must be a
 * number they wrote. Pure.
 */
export function ownAnswerRefusal(args: Args, ask: { key: string; source: string; text: string; asker: string | null }, chosenAt: string | null): string | null {
  const tail = 'Record nothing. Show them what was proposed and let them answer (used or not, why, a rating 1 to 5); never answer for them.';
  if (ask.source !== 'slack') return `The answer on a build gate needs that person's own message, named by message_ts in ask. ${tail}`;
  if (!ask.asker || ask.asker !== str(args.requester_user_id)) return `The message named is not from the person the answer is recorded for. ${tail}`;
  const sent = Number(ask.key.split(':').pop()) * 1000;
  if (!chosenAt || !(sent > Date.parse(chosenAt))) return `That message was sent before the recommendation existed, so it cannot accept or reject it. ${tail}`;
  const n = String(args.usefulness_rating ?? '').trim();
  // The speaker tag line() adds is not their words, and neither is a date, a time or an id.
  if (n && !new RegExp(`\\b${n}\\s*(/|out of)\\s*5\\b|\\b(rat(e|ed|ing)|score)\\b[^.\\n]{0,20}\\b${n}\\b`, 'i').test(ask.text)) return `Their message gives no rating of ${n}. ${tail}`;
  return null;
}

export const CHECKED: ReadonlyArray<string> = [
  // 31 Dec 2026: an agent never answers a build recommendation for a person (ownAnswerRefusal).
  'record_build_outcome',
  'update_record', 'update_records', 'create_record', 'archive_record', 'move_loop',
  'open_decision_watch', 'update_decision_watch', 'close_decision_watch', 'snooze_decision_watch', 'set_watch_upstream', 'set_nudge_due',
  // 20 Dec 2026 (Destiny): send_nudge is NOT here. A nudge is a plain private DM saying "go and look at this", so it is
  // never put through the model's intent check or the P1 loop-id rule (IC-1797792445990-F664, INC-BAYS.AGENT-349).
  // Its delivery is still audited on engine_mcp_writes and a failed send is still reported.
  'post_file', 'edit_sop', 'append_sop',
  // 23 Nov 2026: Genie logs SOPs and specs when Destiny or Jason asks.
  'log_sop',
  // 20 Nov 2026 (Genie rebuild step 13): Genie's two new ways to act for a person.
  'post_channel_message', 'edit_doc',
  // 20 Nov 2026: the Production-Income Board.
  'set_income_board_item',
  // 28 Nov 2026: an excused session drafted for a builder's hard-block day.
  'draft_excused_session',
  // 7 Dec 2026: an engine approval card rejected with a reason, when Destiny or Jason asks.
  'reject_approval',
  // 11 Dec 2026: a proof pack promoted under SOP 8800e110 section 9.
  'promote_proof_pack',
  // 7 Dec 2026: file records (Media / Evidence Ingestion v1).
  'register_asset', 'register_drive_folder', 'label_asset', 'link_asset', 'unlink_asset',
  // 9 Dec 2026: a loop's proof files attached from its threads (SOP 3e688a7e).
  'attach_loop_proof',
  'big_media_from_slack',
  'link_big_media',
  // 8 Dec 2026: a Pilot 1 failure acknowledged for the person it reached, in their words.
  'ack_p1_failure',
  // 11 Dec 2026: what happened to a nudge, in the person's own words (Genie Builder v1, nudge lane).
  'record_nudge_outcome',
  // 12 Dec 2026: the Milestone model (RXRS).
  'create_milestone', 'update_milestone', 'link_milestone',
];

/* ------------------------------------------------------------------ the ask */

export interface Ask {
  key: string;
  source: 'slack' | 'slack_thread_newest' | 'scheduled' | 'agent_stated' | 'handoff';
  text: string;
  context: string;
  asker: string | null;
}

type AskResult = { ok: true; ask: Ask } | { ok: false; reason: 'ask_required' | 'ask_not_found'; message: string };

const isTs = (s: string) => /^\d{9,11}\.\d{3,6}$/.test(s);
const cleanText = (t: unknown): string =>
  String(t || '')
    .replace(/<@([UW][A-Z0-9]+)(\|[^>]*)?>/g, (_m, id: string) => '@' + (NAMES[id] || id))
    .replace(/<#C[A-Z0-9]+\|([^>]+)>/g, '#$1')
    .replace(/<(https?:[^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/<(https?:[^>]+)>/g, '$1');

type MsgFile = { id?: string; mimetype?: string; subtype?: string; name?: string };
type Msg = { user?: string; bot_id?: string; text?: string; ts?: string; subtype?: string; blocks?: unknown; files?: MsgFile[]; genie_transcript?: string; genie_transcript_error?: string };

/** A voice note or other recording on a message. Pure. */
export const audioFiles = (m: Msg): MsgFile[] => (m.files ?? []).filter((f) => !!f.id && (f.subtype === 'slack_audio' || (f.mimetype ?? '').startsWith('audio/') || (f.mimetype ?? '').startsWith('video/')));

/**
 * What a message said, its voice notes included (28 Nov 2026, INC-BAYS.AGENT-142: Jason asked Genie by voice note,
 * the check read the message as blank and refused all four writes). Pure: the transcript is already on the message.
 */
export function said(m: Msg): string {
  const text = cleanText(m.text).trim();
  if (!audioFiles(m).length) return text;
  if (m.genie_transcript) return `${text ? text + ' ' : ''}[voice note, transcribed: "${m.genie_transcript.trim()}"]`;
  return `${text ? text + ' ' : ''}[a voice note that could not be transcribed${m.genie_transcript_error ? `: ${m.genie_transcript_error}` : ''}]`;
}

/** Fills genie_transcript on the voice notes Genie did not transcribe for us, with the Bays bot's own read. At most 3. */
async function hearVoiceNotes(msgs: Msg[]): Promise<void> {
  let n = 0;
  for (const m of [...msgs].reverse()) {
    if (m.genie_transcript || !audioFiles(m).length) continue;
    if (n >= 3) break;
    const words: string[] = [];
    for (const f of audioFiles(m).slice(0, 2)) {
      n++;
      try {
        const r = await transcribeAudio('', String(f.id));
        if (r.ok && typeof r.text === 'string' && r.text.trim()) words.push(r.text.trim());
        else m.genie_transcript_error = String(r.message ?? r.reason ?? 'not transcribed');
      } catch (e) {
        m.genie_transcript_error = e instanceof Error ? e.message : String(e);
      }
    }
    if (words.length) m.genie_transcript = words.join(' ');
  }
}

async function readThread(channel: string, threadTs: string): Promise<{ ok: true; msgs: Msg[] } | { ok: false; error: string }> {
  const tokens = [process.env[slack.SLACK_TOKEN_VAR]?.trim(), slack.northStarToken()].filter(Boolean) as string[];
  if (!tokens.length) return { ok: false, error: `${slack.SLACK_TOKEN_VAR} is not set` };
  let last = '';
  for (const tok of tokens) {
    try {
      const body = await slack.webApi(tok, 'conversations.replies', { channel, ts: threadTs, limit: 200 });
      if (body.ok === false) { last = String(body.error); continue; }
      return { ok: true, msgs: (body.messages as Msg[]) || [] };
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
  }
  // A thread only Genie is in (a person's DM with Genie): Genie reads it for us (25 Nov 2026).
  const asGenie = await readThreadAsGenie(channel, threadTs);
  if (asGenie.ok) return { ok: true, msgs: asGenie.messages as Msg[] };
  return { ok: false, error: `${last || 'unreadable'}; ${asGenie.error}` };
}

/**
 * A context line for the thread above the ask. A person's own message is the likeliest source of "the close-out
 * list" or "the checklist" a short ask points back to, so it is kept far longer than a bot post (17 Dec 2026,
 * Destiny; Jason in C0ASMPYQLG3 1797507699.928449: a 900-character checklist cut at 700 lost its last item, and
 * the nudge carrying that item was refused twice, INC-BAYS.AGENT-326).
 */
export const CONTEXT_PERSON_CHARS = 4000;
export const CONTEXT_BOT_CHARS = 700;
export const ctxLine = (m: Msg) => line(m, m.bot_id ? CONTEXT_BOT_CHARS : CONTEXT_PERSON_CHARS);
const line = (m: Msg, n: number) => `${m.bot_id ? 'Bays or another bot' : NAMES[m.user ?? ''] || m.user || 'someone'}: ${clip(said(m), n)}`;

async function scheduledTasks(): Promise<string[]> {
  const r = await query<{ tasks: { name?: string; enabled?: boolean }[] | null }>(`SELECT tasks FROM engine_agent_inventory WHERE agent_id = 'Nw5igXu4WWrjUMWB'`);
  return (r.rows[0]?.tasks || []).filter((t) => t && t.enabled !== false && t.name).map((t) => String(t.name));
}

/**
 * A task name as Bays says it (13 Nov 2026): case, dash style (-, --, en and em dashes), spacing and a
 * trailing schedule note in brackets ("(every 6h)") do not count. Bays named "Log review nudge -- Jason"
 * for the task "Log review nudge -- Jason (every 6h)" and the 18:00 nudge was refused.
 */
export function taskKey(name: string): string {
  return name.toLowerCase().replace(/\s*\([^)]*\)\s*$/, '').replace(/[‐-―]|-{1,}/g, '-').replace(/\s*-\s*/g, ' - ').replace(/\s+/g, ' ').trim();
}

/** The one task a name means: an exact match first, else the only task with the same key. Two keys alike is no match. */
export function matchTask(tasks: string[], said: string): string | null {
  const exact = tasks.find((t) => t.toLowerCase() === said.toLowerCase());
  if (exact) return exact;
  const k = taskKey(said);
  const hits = tasks.filter((t) => taskKey(t) === k);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * "The latest memo from Jason in this thread" as an anchor, never a pasted ts (2 Dec 2026, Jason in
 * C0ASMPYQLG3 1796142966.159259: Genie's loops on the P1 monitoring memo were refused twice as ask_not_found
 * because the ts it was handed was not in the thread). message_ts may be "latest" (the newest message a person
 * posted), or "latest:<name or Slack id>" (the newest from that person); latest_from does the same. Pure.
 */
export function personId(said: string): string | null {
  const v = said.trim();
  if (/^[UW][A-Z0-9]{6,}$/.test(v)) return v;
  const low = v.toLowerCase();
  const hit = Object.entries(NAMES).filter(([, n]) => !/\(the bot\)/.test(n)).filter(([, n]) => n.toLowerCase() === low || n.toLowerCase().split(/\s+/)[0] === low);
  return hit.length === 1 ? hit[0][0] : null;
}

export type AnchorPick = { idx: number; from: string | null } | { idx: -1; error: string };

export function pickAnchor(msgs: { user?: string; bot_id?: string; ts?: string }[], spec: string): AnchorPick {
  const m = /^latest(?::(.+))?$/i.exec(spec.trim());
  if (!m) return { idx: -1, error: `"${spec}" is not an anchor. Use "latest" or "latest:<name or Slack id>".` };
  const who = m[1] ? personId(m[1]) : null;
  if (m[1] && !who) return { idx: -1, error: `"${m[1]}" is not one person on the roster, so the anchor cannot be found.` };
  for (let i = msgs.length - 1; i >= 0; i--) {
    const x = msgs[i];
    if (x.bot_id || !x.user) continue;
    if (who && x.user !== who) continue;
    return { idx: i, from: who };
  }
  return { idx: -1, error: who ? `No message from ${NAMES[who] || who} is in this thread.` : 'No message from a person is in this thread.' };
}

/** The newest messages from people, so a refusal names the ts that would have worked. Pure. */
export function anchorHints(msgs: { user?: string; bot_id?: string; ts?: string; text?: string }[], n = 3): string {
  const people = msgs.filter((x) => !x.bot_id && x.user && x.ts).slice(-n).reverse();
  return people.map((x) => `${x.ts} (${NAMES[x.user ?? ''] || x.user}: "${clip(cleanText(x.text), 60)}")`).join('; ');
}

export async function resolveAsk(tool: string, args: Args, agent = ''): Promise<AskResult> {
  const a = (args.ask && typeof args.ask === 'object' ? args.ask : {}) as Args;
  const sched = str(a.scheduled_task);
  if (sched) {
    const tasks = await scheduledTasks();
    const hit = matchTask(tasks, sched);
    if (!hit) return { ok: false, reason: 'ask_not_found', message: `"${sched}" is not one of Bays' scheduled tasks. They are: ${tasks.join('; ')}. Name the task this run is exactly as it is called.` };
    return { ok: true, ask: { key: `scheduled:${hit}:${new Date().toISOString().slice(0, 10)}`, source: 'scheduled', text: `Bays' scheduled task "${hit}" is running. Nothing was typed; the task's own purpose is the ask.`, context: '', asker: null } };
  }
  let channel = str(a.channel_id) || str(args.channel_id);
  let thread = str(a.thread_ts) || str(args.thread_ts);
  const rawMessage = str(a.message_ts);
  const latestFrom = str(a.latest_from);
  const anchorSpec = latestFrom ? `latest:${latestFrom}` : /^latest/i.test(rawMessage) ? rawMessage : '';
  const message = anchorSpec ? '' : rawMessage;
  if (!thread && message) thread = message;
  if (channel && thread && isTs(thread) && (!message || isTs(message))) {
    const read = await readThread(channel, thread);
    if (!read.ok) return { ok: false, reason: 'ask_not_found', message: `Slack would not give the thread ${channel} / ${thread} back (${read.error}), so the ask cannot be checked. Send the channel_id, thread_ts and message_ts from your context block exactly.` };
    const msgs = read.msgs.filter((m) => !m.subtype || m.subtype === 'thread_broadcast' || m.subtype === 'bot_message' || m.subtype === 'file_share');
    await hearVoiceNotes(msgs.slice(-(CONTEXT_MESSAGES + 2)));
    let idx = message ? msgs.findIndex((m) => m.ts === message) : -1;
    let source: Ask['source'] = 'slack';
    if (anchorSpec) {
      const pick = pickAnchor(msgs, anchorSpec);
      if (pick.idx < 0) return { ok: false, reason: 'ask_not_found', message: `${'error' in pick ? pick.error : ''} Thread ${channel} / ${thread}. Newest messages from people: ${anchorHints(msgs) || 'none'}.` };
      idx = pick.idx;
    }
    if (idx < 0) {
      if (message) return { ok: false, reason: 'ask_not_found', message: `No message ${message} is in thread ${channel} / ${thread}. The newest messages from people there are: ${anchorHints(msgs) || 'none'}. Send one of those as message_ts, or send message_ts "latest:<name>" (for example "latest:Jason") to anchor on that person's newest message.` };
      for (let i = msgs.length - 1; i >= 0; i--) if (!msgs[i].bot_id && msgs[i].user) { idx = i; break; }
      if (idx < 0) return { ok: false, reason: 'ask_not_found', message: `Thread ${channel} / ${thread} has no message from a person to check this against.` };
      source = 'slack_thread_newest';
    }
    // 25 Nov 2026 (Destiny; INC-BAYS.AGENT-136): a question handed to Genie with ask_genie is not a Slack message,
    // so Genie's context names the thread root as the message that asked, and its write was checked against the
    // thread's opening post (a marketing plan) instead of the hand-off (record Jegan's WFJO update). When a hand-off
    // into this thread is newer than the message named, the hand-off is the ask, with the thread's newest messages
    // as its context.
    if (agent === 'genie') {
      const named = Number(msgs[idx].ts || 0);
      const h = await query<{ detail: { question?: string; asked_by?: string; audit_id?: number }; at: string }>(
        `SELECT detail, at FROM engine_events WHERE event_type = 'genie_handoff_requested'
           AND detail->>'channel_id' = $1 AND detail->>'thread_ts' = $2 AND at > now() - interval '30 minutes'
         ORDER BY at DESC LIMIT 1`,
        [channel, thread],
      ).catch(() => ({ rows: [] as { detail: { question?: string; asked_by?: string; audit_id?: number }; at: string }[] }));
      const hand = h.rows[0];
      if (hand?.detail?.question && Date.parse(hand.at) / 1000 > named) {
        const recent = msgs.slice(Math.max(0, msgs.length - CONTEXT_MESSAGES));
        const who = NAMES[hand.detail.asked_by ?? ''] || hand.detail.asked_by || 'someone';
        return {
          ok: true,
          ask: {
            key: `handoff:${channel}:${thread}:${hand.detail.audit_id ?? hand.at}`,
            source: 'handoff',
            text: `${who} (handed to Genie by Bays): ${clip(cleanText(hand.detail.question), 5000)}`,
            context: recent.map((m) => '- ' + ctxLine(m)).join('\n'),
            asker: hand.detail.asked_by ?? null,
          },
        };
      }
    }
    const ask = msgs[idx];
    const before = msgs.slice(Math.max(0, idx - CONTEXT_MESSAGES), idx);
    // The thread's opening post is kept even when it is far above: it is usually what the ask is about.
    if (idx > CONTEXT_MESSAGES && msgs[0]) before.unshift(msgs[0]);
    return {
      ok: true,
      ask: {
        key: `slack:${channel}:${ask.ts}`,
        source,
        text: line(ask, 5000),
        context: before.map((m) => '- ' + ctxLine(m)).join('\n'),
        asker: ask.user ?? null,
      },
    };
  }
  const stated = str(a.text);
  if (stated) return { ok: true, ask: { key: `text:${createHash('sha256').update(stated).digest('hex').slice(0, 16)}`, source: 'agent_stated', text: clip(stated, 4000), context: '', asker: null } };
  return {
    ok: false,
    reason: 'ask_required',
    message: `Nothing was written. ${tool} needs "ask": the message that asked for this, so the dashboard can check the action against it first. Send ask: { "channel_id": …, "thread_ts": …, "message_ts": … } from your context block (message_ts is the "message ts" line), or { "scheduled_task": "<task name>" } in a scheduled run, then call ${tool} again with the same arguments.`,
  };
}

/**
 * What a refusal adds when the ask is a close and the refused call was not one (23 Dec 2026, 3ACF: refused twice for
 * leaving the loop In Progress, Genie concluded that it cannot change a loop's status and handed an approved close back
 * to Jason). It names the one call that closes. It approves nothing: that call goes through the check and every close
 * guard like any other. Pure.
 */
export function closeHint(tool: string, args: Args, askText: string): string {
  if (tool !== 'update_record' || args.kind !== 'loops' || closesLoop(tool, args)) return '';
  const id = str(args.natural_id ?? args.loop_id);
  const code = /^LOOP-\d+-([A-Z0-9]{4})$/i.exec(id)?.[1];
  if (!code) return '';
  // Only the words of the sentences that name this loop, so a close of another loop in the same message adds nothing.
  const about = askText.split(/\n+|(?<=[.!?])\s+/).filter((l) => new RegExp(`\\b${code}\\b`, 'i').test(l)).join('\n');
  if (!/\b(close|closed|closing)\b/i.test(about) || /\b(do not|don't|dont|not|never|cannot|can't)\b[^.\n]{0,40}\bclos/i.test(about)) return '';
  return ` You can close a loop here, and this message appears to ask for ${id} to be closed: send ONE update_record with fields {"Status": "Closed", "Proof Type": "<test_forced or live_natural, as the evidence record states it>", "proof_id": "<that record's EV- or CODEX- id, or the media link>"} (and "Closure Bar Outcome" when the loop has a Closure Bar), why, evidence, assumptions, and the decision_log append with the close line and any other note the message asked for. Never tell the person that a loop's status cannot be changed.`;
}

/* ------------------------------------------------------------------ the model */

export const SYSTEM = `You check one action an AI assistant called Bays is about to take for Bays Horizon Advisory (BHA), against the Slack message that asked for it. Answer one question: does the action match what was asked?

Rules:
- The action matches when the message asked for it, or it plainly follows from the message (the person asked for the result and this is how it is done). The person need not use the tool's words.
- Loops: the loop must be the one the message means (by id, short code or what it is), and what is done to it must be what was asked: open, close, hold, reassign, update. Closing a loop the message did not ask to close, or did not say was done, is a miss. Changing a loop's wording to say something the message did not say is a miss. Each field set is shown with what the loop holds in it now: setting a field that is empty now adds to it and drops nothing, so it satisfies an ask to append to that field; a field shown as keeping all of its text and adding to it drops nothing either, so judge only the part added; replacing a field that holds text with text that leaves that text out does not.
- Decision Watches: the owner must be the person the message puts the decision or reply on, never the person asking for it unless they asked to be watched themselves. The watch's wording must say what that person owes as the message states it, not more and not something else. A watch opened when the message asked for no follow-up is a miss.
- Messages sent for someone (a DM or a post): the recipients must be who the message asked to reach, and the text must say only what the message, the thread or the records listed below support. A message that states facts neither the thread nor a listed record shows is a miss. A fact that matches a listed record (a loop's title, status, lane or owner as the dashboard holds it) is supported, even when the thread does not repeat it.
- Work the message puts on a person: when the message tells a named person (a builder, Jason, Destiny) to produce something themselves (their own classification or sign-off of their loops and watches, such as a DK0O A/B/C map; their summary, evidence, answer, log or decision), the assistant posting, sending or writing that work for them, or a draft of it, is a miss, even when the message also tags the assistant and even when every fact in it is right. The assistant may read and report what the records hold, flag mismatches, and check proof once the person has labelled their own items, only where the message asks the assistant for that.
- Short directive relays (13 Dec 2026, Destiny, DW-1796223054867-DTDL, INC-BAYS.AGENT-259; Jason in C0ASMPYQLG3 1797177880.060689: a simple SOP-aligned note with no watch or reminder must not be blocked): when the message asks the assistant to pass one short directive to a named person, a DM to that person that carries the directive and the identifiers the ask or an SOP names (a Sheet id, a loop id, a rule) matches. It may be reworded or shortened, and it may name the place or account an SOP or loop record the ask points at (for example the Pilot 1 folder or the BHA account for a Sheet) without that being an added fact. A DM with empty text is still a miss. It is a miss only when it adds a deadline, a reminder, a watch or an ask of the person that nothing supports, or drops or changes the directive.
- Governance relays (13 Dec 2026, Destiny, LOOP-1797092084100-HDVR; Jason: governance nudges to Destiny must not be refused for wording): a nudge to Destiny (U0AEW3TBYH1) that passes on a decision Jason made, tagged [GOVERNANCE], [STAGE_1] or [MEDIA_TWIN] or plainly such a relay, matches when it keeps the decision, the option chosen (A or B) and the doctrine constraints the ask states. It may be reworded, shortened, reordered or put in the assistant's own words, and it does not have to be a near-exact copy of the ask. It is a miss only when it adds a fact or a hold the ask, the thread and the listed records do not support, or drops or changes the decision or the option. A fact that conflicts with a listed record (for example a channel recorded as live that the message says is held) is a miss.
- Nudge lane close-outs (13 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797173810.756589: Genie must stop bouncing off the intent layer): when Jason or Destiny asked, or the thread shows they asked, for a DM to Destiny or a note on the nudge lane loop LOOP-1796999749131-8KZ0 that closes out the lane's open steps (the nudge_sweep_pass schema in SOP f3b947b3, its test, the DM and note templates), that DM or note matches when it keeps the owner and steps the thread assigned. It may add readings the assistant took itself from live records in that run (the newest nudge_sweep_pass event id and time, its window, hour, kill-switch state, cap and counts, held nudges and their guardrail reason): such a reading is a fact newer than the thread, so it is "not shown to the check" and is not a miss on its own. It is a miss only when a reading conflicts with a record shown to you, or the text takes on a step for Destiny, changes an owner or invents a decision.
- Blocker notes on P1 loops (22 Dec 2026, Jason in C0ASMPYQLG3 1797908866.543339: "fix or clear that path so Genie and builders can write blockers on these P1 loops"): when the message says, or the thread shows Jason or Destiny said, that open items must be closed, blocked or re-dated on their loops, the assistant recording that an item is still open is a match and is not "work the message puts on a person", even when the message puts the item itself on a builder. It may write only the blocker fields (Blocked By, Blocked Tag, Blocked Why, Unblock Date) or a dated decision_log entry, on a loop that carries the item, naming what is missing, who owes it, the date missed and what it stops. A loop the message does not name is still the right loop when its title or log carries that item. It is a miss when the note states the builder's own value, measurement, rating or evidence as settled where no listed record holds it, calls an item done, sets a date as agreed that nobody named (a date marked proposed is not that), changes status or owner, or conflicts with a listed record.
- Self-healing activation log (12 Dec 2026, Jason in #workflow-logs-kavin 1797034841.479829: "Genie can write the VR1E activation log within the lanes we've declared as builder-autonomous, with clear constraints on what it may write"): when Jason or Destiny asked, or the thread shows they asked, for activation entries on LOOP-1796928360553-VR1E for self-healing lane A, B or C, the assistant writing those entries is a match and is not "work the message puts on a person", even when the message also told Destiny to do the activation. It may write only status (enabled or disabled, with a reason when disabled), scope, activation time, first real runs and anomalies, and evidence links, added to VR1E without removing text already there. Any other field or loop, any change to lane D (drain and hardware fixes) or lane E (the charge gate, buyer intake, payment, P1 gating), and any switching of a lane on or off by the assistant, stays a miss.
- A line of references at the end of a message ("refs", "references", record ids such as IC-, NUD-, LOOP-, EV-, DW-, INC-, audit numbers) points at records. It is metadata, not a claim to prove: an id not shown to you is "not shown to the check" and is not a miss on its own. It is a miss only when the message describes that record as something the records shown to you contradict.
- SOP edits: the change must be the one the message asked for.
- A fact you cannot find in the message, the thread or the listed records is "not shown to the check". Never write that a row, part, loop or record "does not exist", "is missing" or "is not on" a loop: you were shown only part of the dashboard, so say only that the fact was not shown to you. Loop records below include the loop's own recent decision log; a fact that matches it is supported.
- Text marked "as it stands now, before this action" (a loop's status and owner, a watch's owner and what it already owes) is the record before the action, shown for context. It is not part of the change: judge only what the action changes. A watch already owing more than this message names is not a miss when the action does not change what it owes.
- Text marked as shortened for the check is sent whole: judge the part shown, and never call it cut off.
- A voice note is shown as its transcript ("[voice note, transcribed: ...]"): those are the person's own words, as good as typed. A short reply such as "yes" or "nudge him" means what the messages just before it make clear. A voice note that could not be transcribed is not a blank message: judge what the context shows.
- In a scheduled task run there is no typed message: the action matches when it is what a task of that name exists to do.
- Accepting a date (28 Dec 2026, GAP-1798458453648-E6RQ): in a message addressed to someone, words such as "I'll take 8 Jan", "8 Jan works" or "OK, 8 Jan", set under that person's dates or answering their offer, mean the writer accepts their date. The work stays theirs, so recording the date as that person's is a match. Read it as the writer taking on the work only when the message says the writer will do it.
- A message that asks for several things (23 Dec 2026, IC-1798063980074-54AB: Jason approved a loop's close and asked for a reference line on it, and the reference line alone was refused twice because the close was not in the same call): each thing may be its own call. A call that correctly does one of the things asked is a match; it is never a miss only because another part is not done yet. It is a miss when it says or records that the part not done is done, or goes against that part.
- When the message is ambiguous and the action is a reasonable reading of it, it matches. Only call a miss when the action is clearly not what was asked: a different loop or person, a different action, or words the message does not support.

Return exactly one JSON object and nothing else: {"match": true or false, "reason": "one short sentence", "asked": "what the message asked for, in a few words"}.`;

export interface Verdict {
  match: boolean | null;
  reason: string;
  asked: string;
  provider: string | null;
  error: string | null;
}

export function parseVerdict(raw: string): { match: boolean; reason: string; asked: string } | null {
  const tries: string[] = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fence) tries.push(fence[1]);
  const brace = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (brace >= 0 && end > brace) tries.push(raw.slice(brace, end + 1));
  tries.push(raw);
  for (const t of tries) {
    try {
      const j = JSON.parse(t.trim()) as Record<string, unknown>;
      if (typeof j.match === 'boolean') return { match: j.match, reason: String(j.reason ?? '').slice(0, 500), asked: String(j.asked ?? '').slice(0, 300) };
    } catch {
      /* next */
    }
  }
  return salvageCut(raw);
}

/**
 * A verdict cut off before its JSON closed (4 Dec 2026, Destiny: IC-1796411756887-91B9). The OpenRouter
 * backup stopped at the token limit mid-reason after writing `{"match": false, "reason": "…`, and the write
 * went through unchecked although the model had already said it did not match. The match is the first
 * field the answer is asked for, so when the answer opens a JSON object, never closes it, and has already
 * given match as true or false, that verdict is read, with the reason as far as it got. Anything else
 * (prose, a closed object without a boolean match) is still not a verdict.
 */
function salvageCut(raw: string): { match: boolean; reason: string; asked: string } | null {
  const body = raw.replace(/^[\s\S]*?```(?:json)?\s*/i, '').trim();
  const at = body.indexOf('{');
  if (at < 0 || body.indexOf('}', at) >= 0) return null;
  const m = /^\{\s*"match"\s*:\s*(true|false)\b/.exec(body.slice(at));
  if (!m) return null;
  const r = /"reason"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(body.slice(at));
  const reason = r ? r[1].replace(/\\(["\\])/g, '$1').replace(/\\n/g, ' ') : '';
  return { match: m[1] === 'true', reason: `${reason.slice(0, 480)}${reason ? '…' : ''} (answer cut off; verdict read from its opening)`.trim(), asked: '' };
}

export async function askModel(user: string): Promise<Verdict> {
  const errors: string[] = [];
  const routes = [
    { provider: 'anthropic', key: process.env.ANTHROPIC_API_KEY?.trim(), url: `${(process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1').replace(/\/+$/, '')}/messages` },
    { provider: 'openrouter', key: process.env.OPENROUTER_API_KEY?.trim(), url: `${(process.env.OPENROUTER_API_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '')}/chat/completions` },
  ];
  for (const r of routes) {
    if (!r.key) { errors.push(`${r.provider}: not configured`); continue; }
    for (const a of ATTEMPTS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), a.timeout_ms);
      try {
        const anthropic = r.provider === 'anthropic';
        const res = await fetch(r.url, {
          method: 'POST',
          headers: anthropic ? { 'x-api-key': r.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' } : { Authorization: `Bearer ${r.key}`, 'content-type': 'application/json', 'X-Title': 'BHA Engine Dashboard - intent check' },
          body: JSON.stringify(
            anthropic
              ? { model: 'claude-haiku-5-5', max_tokens: a.max_tokens, ...(a.thinking ? {} : thinkingOff(anthropic)), system: SYSTEM, messages: [{ role: 'user', content: user }] }
              : { model: 'anthropic/claude-haiku-5.5', max_tokens: a.max_tokens, ...(a.thinking ? {} : thinkingOff(anthropic)), messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }] },
          ),
          signal: controller.signal,
        });
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || json.error) throw new Error(`HTTP ${res.status}: ${clip((json.error as { message?: string })?.message ?? json.error ?? '', 200)}`);
        const text = anthropic
          ? ((json.content as { type?: string; text?: string }[]) || []).filter((b) => b.type === 'text').map((b) => b.text || '').join('')
          : String(((json.choices as { message?: { content?: string } }[]) || [])[0]?.message?.content ?? '');
        const v = parseVerdict(text);
        if (!v) throw new NoVerdict(`answer was not the JSON asked for (${stopNote(json, anthropic)}): ${clip(text, 160)}`);
        return { ...v, provider: r.provider, error: null };
      } catch (e) {
        errors.push(`${r.provider}: ${e instanceof Error ? (e.name === 'AbortError' ? 'timed out' : e.message) : String(e)}`);
        // Out of time while thinking is the same fault as out of room; every other error is the provider's.
        if (!(e instanceof NoVerdict) && !(e instanceof Error && e.name === 'AbortError')) break;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return { match: null, reason: '', asked: '', provider: null, error: errors.join('; ') };
}

export function prompt(ask: Ask, action: string, tool: string, records = '', attempts = ''): string {
  return [
    ask.source === 'scheduled' ? 'The run:' : ask.source === 'agent_stated' ? 'The question, as Bays reports it (no Slack message exists):' : ask.source === 'slack_thread_newest' ? 'The newest message a person posted in the thread (Bays did not name which message asked):' : ask.source === 'handoff' ? 'The question handed to Genie (the thread\'s newest messages are below it):' : 'The message that asked:',
    ask.text,
    ask.context ? `\nEarlier in the thread, for context only (oldest first):\n${ask.context}` : '',
    records ? `\nRecords the action names, as the dashboard holds them (facts that match these are supported):\n${records}` : '',
    attempts ? `\nWhat the assistant already tried in this conversation in the last hour, as the dashboard recorded it (facts about these attempts, such as a post being refused and why, are supported):\n${attempts}` : '',
    `\nThe action Bays is about to take (tool ${tool}):`,
    action,
  ].join('\n');
}

/**
 * The loops an action names, as the dashboard holds them (13 Nov 2026, Destiny). On 13 Nov a nudge naming
 * LOOP-1793620799001-3NBE by its own title was refused (audit 6314) because the title was not in the thread,
 * though it was read from the loop. The model is shown each named loop's title, status, lane and owner, read
 * here and never from Bays, so a fact from the record is supported and an invented one is still a miss.
 */
export const LOOP_IN_ACTION = /LOOP-\d{10,}-[A-Z0-9]{4}/g;
/**
 * A loop named by its four-character short code (DGQ6, X4UM), as people and Genie write it (12 Dec 2026, Destiny;
 * Jason in C0ASMPYQLG3 1797035128.122739: the DM to Jegan was refused as naming a Rexnord fan row "that does not
 * exist", though the row is on DGQ6. The check was shown only loops named by their full id, so a DM naming DGQ6 had
 * no record to be checked against). A short code has a letter and a digit, so a plain word never matches.
 */
export const SHORT_CODE_IN_ACTION = /\b(?=[A-Z0-9]{4}\b)(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{4}\b/g;
export function loopIdsIn(action: string): { ids: string[]; codes: string[] } {
  const ids = [...new Set((action.match(LOOP_IN_ACTION) ?? []).map((x) => x.toUpperCase()))];
  const codes = [...new Set((action.match(SHORT_CODE_IN_ACTION) ?? []).map((x) => x.toUpperCase()))].filter((c) => !ids.some((i) => i.endsWith(`-${c}`)));
  return { ids, codes };
}
export function recordLines(rows: Array<{ natural_id: string; status: string | null; lane: string | null; builder_id: string | null; what: string | null; log?: string | null }>): string {
  return rows.map((r) => `- ${r.natural_id}: status ${r.status || 'not set'}, lane ${r.lane || 'not set'}, owner ${r.builder_id || 'not set'}. What: ${clip((r.what || '').replace(/\s+/g, ' '), 400)}${r.log ? ` Recent decision log: ${clip(r.log.replace(/\s+/g, ' '), 1200)}` : ''}`).join('\n');
}
/**
 * An evidence record named by its id (12 Dec 2026, Destiny; Jason in C0BN30RU3UK 1797099166.289029 on IC-1797098785163-47C9).
 * The check was shown only loops. A decision_log line citing an EV id that Genie had saved seconds earlier, and that the
 * thread did not name yet, read as "an id that appears in neither the message nor the listed records", and the write was
 * refused though the record existed. Each EV the action names is read here, never from Bays, so a fact that matches the
 * record (its name, version, proof type, loop, whether it is a test) is supported and an invented one is still a miss.
 */
export const EVIDENCE_IN_ACTION = /EV-\d{10,}-[A-Z0-9]{4}/g;
export const evidenceIdsIn = (action: string): string[] => [...new Set((action.match(EVIDENCE_IN_ACTION) ?? []).map((x) => x.toUpperCase()))];
export function evidenceLines(rows: Array<{ evidence_id: string; name: string; version: number; title: string | null; proof_type: string | null; loop_id: string | null; test: boolean; supersedes: string | null; saved_at: string; notes: string | null }>): string {
  return rows.map((r) => `- ${r.evidence_id}: saved evidence record "${clip(r.title ?? '', 160)}", name ${r.name}, version ${r.version}${r.supersedes ? `, replaces ${r.supersedes}` : ''}, proof type ${r.proof_type || 'not set'}, on loop ${r.loop_id || 'none'}, ${r.test ? 'a test record' : 'not a test'}, saved ${String(r.saved_at).slice(0, 16)} UTC.${r.notes ? ` Notes: ${clip(r.notes.replace(/\s+/g, ' '), 300)}` : ''}`).join('\n');
}
async function evidenceRecordsFor(action: string): Promise<string> {
  const evs = evidenceIdsIn(action);
  if (!evs.length) return '';
  try {
    const r = await query<{ evidence_id: string; name: string; version: number; title: string | null; proof_type: string | null; loop_id: string | null; test: boolean; supersedes: string | null; saved_at: string; notes: string | null }>(
      `SELECT evidence_id, name, version, title, proof_type, loop_id, test, supersedes, saved_at::text AS saved_at, notes FROM engine_evidence WHERE evidence_id = ANY($1) ORDER BY saved_at DESC LIMIT 8`,
      [evs.slice(0, 8)],
    );
    return evidenceLines(r.rows);
  } catch (e) {
    console.error(`[intent-check] evidence records not read: ${e instanceof Error ? e.message : String(e)}`);
    return '';
  }
}
/** Said above the records shown for a new loop (26 Dec 2026, INC-BAYS.AGENT-379). */
export const NEW_LOOP_RECORDS_NOTE = 'The loops below are shown only because the new loop\'s text names their id or four-character code. They are not a duplicate search: never refuse a new loop as a duplicate of one of them, because the write path checks duplicates itself.';
export const recordsHeader = (action: string, records: string): string => (records && action.startsWith('Open a new loop:') ? `${NEW_LOOP_RECORDS_NOTE}\n${records}` : records);
export async function recordsFor(action: string): Promise<string> {
  const { ids, codes } = loopIdsIn(action);
  const evidence = await evidenceRecordsFor(action);
  if (!ids.length && !codes.length) return evidence;
  try {
    const r = await query<{ natural_id: string; status: string | null; lane: string | null; builder_id: string | null; what: string | null; log: string | null }>(
      `SELECT DISTINCT ON (natural_id) natural_id, fields->>'Status' AS status, fields->>'lane_tag' AS lane, builder_id, fields->>'What' AS what,
              (SELECT string_agg(e, ' | ') FROM (SELECT e FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(fields->'decision_log') = 'array' THEN fields->'decision_log' ELSE '[]'::jsonb END) WITH ORDINALITY AS t(e, n) ORDER BY n DESC LIMIT 4) x) AS log
         FROM engine_loops
        WHERE natural_id = ANY($1) OR right(natural_id, 4) = ANY($2)
        ORDER BY natural_id, updated_at DESC NULLS LAST, id DESC
        LIMIT 8`,
      [ids.slice(0, 5), codes.slice(0, 5)],
    );
    return [recordLines(r.rows), evidence].filter(Boolean).join('\n');
  } catch (e) {
    console.error(`[intent-check] loop records not read: ${e instanceof Error ? e.message : String(e)}`);
    return evidence;
  }
}

/**
 * The agent's own earlier checked writes in the same conversation in the last hour (28 Nov 2026, INC-BAYS.AGENT-142).
 * Jason asked Genie to tell Destiny what it had tried and why it failed; the check refused the DM because the refusal
 * and its reason were not in the thread. They are on record here, so a message reporting them is supported.
 */
export function attemptLines(rows: Array<{ at: string; tool: string; verdict: string; reason: string | null; action: string; not_written?: string | null }>): string {
  return rows.map((r) => `- ${String(r.at).slice(11, 16)} UTC ${r.tool}: ${r.verdict === 'match' ? (r.not_written ? `passed the check, but the write was then refused (${r.not_written}) and NOTHING was written` : 'passed the check') : r.verdict === 'mismatch' ? 'refused by the check' : r.verdict} (${clip(r.reason ?? '', 240)}). It was: ${clip(r.action, 240)}`).join('\n');
}
async function attemptsFor(agent: string, ask: Ask): Promise<string> {
  const m = ask.key.match(/^(?:slack|handoff):([CDG][A-Z0-9]+):/);
  if (!m) return '';
  try {
    const r = await query<{ at: string; tool: string; verdict: string; reason: string | null; action: string; not_written: string | null }>(
      `SELECT at::text AS at, tool, verdict, reason, action, not_written FROM engine_intent_checks
        WHERE agent = $1 AND ask_key LIKE $2 AND at > now() - interval '1 hour' AND verdict IN ('match', 'mismatch')
        ORDER BY at DESC LIMIT 6`,
      [agent, `%:${m[1]}:%`],
    );
    return attemptLines(r.rows.reverse());
  } catch (e) {
    console.error(`[intent-check] earlier attempts not read: ${e instanceof Error ? e.message : String(e)}`);
    return '';
  }
}

/* ------------------------------------------------------------------ the gate */

export interface GateResult {
  /** Present when nothing may be written: the tool's answer to the agent. */
  refusal: Record<string, unknown> | null;
  /** The arguments to hand the tool, with `ask` taken out. */
  args: Args;
  /** The check row a write passed on, so a write the tool then refuses can be marked (see `settle`). */
  check_id?: string;
}

/** Why a tool's answer means nothing was written, or null. Pure. A call that failed after writing says so (`raise`, `saved`). */
export function notWrittenWhy(answer: unknown): string | null {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const a = answer as Record<string, unknown>;
  const refused = a.written === false || (a.ok === false && a.written !== true && a.saved !== true && a.raise !== true);
  return refused ? clip(String(a.reason ?? a.error ?? 'refused'), 200) : null;
}

/**
 * A pass is not a write (28 Dec 2026, Destiny; Jason in C0AFR4BH9UH 1798456337.486939). Genie's India loop create passed
 * the check, the build check then refused it, and both retries were refused as "already opened". The check row is marked
 * here, so it never counts as this ask carried out, and later checks are told that nothing was written.
 */
export async function settle(checkId: string | undefined, answer: unknown): Promise<void> {
  const why = checkId ? notWrittenWhy(answer) : null;
  if (!why) return;
  await query('UPDATE engine_intent_checks SET not_written = $2 WHERE check_id = $1', [checkId, why])
    .catch((e: unknown) => console.error(`[intent-check] ${checkId} not marked as unwritten: ${e instanceof Error ? e.message : String(e)}`));
}

async function record(row: { agent: string; tool: string; ask_key: string | null; ask_source: string | null; ask_excerpt: string | null; action: string; verdict: string; reason: string | null; asked: string | null; provider: string | null; attempt: number; incident_id?: string | null }): Promise<string> {
  const id = 'IC-' + Date.now() + '-' + randomUUID().slice(0, 4).toUpperCase();
  await query(
    `INSERT INTO engine_intent_checks (check_id, agent, tool, ask_key, ask_source, ask_excerpt, action, verdict, reason, asked, provider, attempt, incident_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, row.agent, row.tool, row.ask_key, row.ask_source, row.ask_excerpt ? clip(row.ask_excerpt, 2000) : null, clip(row.action, 4000), row.verdict, row.reason, row.asked, row.provider, row.attempt, row.incident_id ?? null],
  );
  return id;
}

/**
 * What one call is aimed at, as the check's own action line states it, so that one ask which needs several calls is
 * judged target by target. send_nudge: the recipients and the marked copy, never the wording (12 Dec 2026, Destiny;
 * Jason in C0ASMPYQLG3 1797099632.223929: Jason's one message asked for a DM to Kavin, one to Jegan and one to
 * Destiny, and a miss on the third was labelled "already carried out"). A loop or Decision Watch write: the verb and
 * the record (28 Dec 2026, GAP-1798458453648-E6RQ: Destiny's one post was logged on 14 loops, and a miss on the TU4O
 * note was refused intent_already_done, naming the I7V4 note as the one that had carried it out). Pure.
 */
export function actionTarget(tool: string, action: string): string | null {
  if (tool === 'send_nudge') {
    const at = action.indexOf('. The message says:');
    return at > 0 ? action.slice(0, at) : null;
  }
  const m = /^(?:(?:Change|Close|Move) loop LOOP-[\w-]+ \(|Change Decision Watch DW-[\w-]+ |Make the same change on \d+ loops: loop LOOP-[\w-]+ \()/.exec(action);
  return m ? m[0] : null;
}

/** The SQL for "the action starts with this target", or nothing when the call has no target of its own. */
function onTarget(target: string | null, n: number): { sql: string; params: string[] } {
  return target ? { sql: ` AND action LIKE $${n} ESCAPE '\\'`, params: [`${target.replace(/[\\%_]/g, (c) => `\\${c}`)}%`] } : { sql: '', params: [] };
}

async function priorMisses(agent: string, tool: string, key: string, target: string | null): Promise<number> {
  const t = onTarget(target, 5);
  const r = await query<{ n: string }>(
    `SELECT count(*)::text n FROM engine_intent_checks WHERE agent = $1 AND tool = $2 AND ask_key = $3 AND verdict = 'mismatch' AND at > now() - ($4 || ' hours')::interval${t.sql}`,
    [agent, tool, key, String(MISS_WINDOW_HOURS), ...t.params],
  );
  return Number(r.rows[0]?.n ?? 0);
}

/**
 * The newest check that passed for this ask (agent, tool, ask key) inside the miss window, if any. Where the call
 * has a target (actionTarget) it must be a pass on the same one, so a nudge to someone else, or a note on another
 * loop, is never "this ask, already done".
 */
async function priorMatch(agent: string, tool: string, key: string, target: string | null = null): Promise<string | null> {
  const t = onTarget(target, 5);
  const r = await query<{ check_id: string }>(
    `SELECT check_id FROM engine_intent_checks WHERE agent = $1 AND tool = $2 AND ask_key = $3 AND verdict = 'match' AND not_written IS NULL AND at > now() - ($4 || ' hours')::interval${t.sql} ORDER BY at DESC LIMIT 1`,
    [agent, tool, key, String(MISS_WINDOW_HOURS), ...t.params],
  );
  return r.rows[0]?.check_id ?? null;
}

/**
 * What a miss leads to (1 Dec 2026, INC-BAYS.AGENT-141). The first miss on an ask is refused for one
 * correction. A further miss raises an incident, unless the same ask already had a call that passed
 * and was carried out: then the ask is done, the extra call is refused, and no person is asked to
 * "make the change by hand" for work that already happened (27 Nov: the nudge to Ahad on PR #90 went
 * out as check 1191, and a second, extra nudge to the reviewer opened AGENT-141 saying nothing was written).
 */
export function missOutcome(before: number, matched: boolean): 'first' | 'already_done' | 'raise' {
  if (matched) return 'already_done';
  return before === 0 ? 'first' : 'raise';
}

async function raiseIncident(tool: string, ask: Ask, action: string, reasons: string[]): Promise<string | null> {
  const summary = `Bays intent check / ${tool}: second miss on one ask, nothing written`;
  const body = {
    type: 'INC' as const,
    subsystem: 'AGENT', source: 'bays', severity: 'warning',
    summary,
    payload: {
      lane: 'bays', workflow_or_scenario: 'Bays intent check (dashboard)', failed_node_or_component: tool,
      error_class: 'INTENT_MISMATCH',
      error_message: clip(`Bays tried twice to ${action} The check found each time that this is not what was asked. Ask: ${ask.text}. Reasons: ${reasons.join(' | ')}`, 1000),
      error_message_original_bytes: null,
      execution_id: ask.key, impact_tags: ['bays', 'intent_check'],
      retry_policy: { retryable: false, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
      self_healing_strategy: 'Nothing was written. A person reads the ask and the two attempts on the dashboard (engine_intent_checks) and either makes the change by hand or tells Bays what was meant.',
      research_needed: false, research_id: null, commercial_hint: null, resolved_at: null, resolved_by: null,
    },
  };
  try {
    const opened = await bharag.openIncident('bays', body);
    try {
      const res = opened.raw && typeof opened.raw === 'object' ? (opened.raw as Record<string, unknown>) : {};
      const inc = (res.incident && typeof res.incident === 'object' ? res.incident : res) as Record<string, unknown>;
      await mirror.upsert('incidents', { fields: { ...body, resolution_status: 'open', created_at: new Date().toISOString(), ...inc, entity_id: opened.id }, lane_id: 'bays' }, 'engine');
      await query(`UPDATE engine_incidents SET open_now = true, last_seen_open = $2 WHERE natural_id = $1`, [opened.id, new Date().toISOString()]);
      events.changed('incidents');
    } catch (e) {
      console.error(`[intent-check] Engine health copy of ${opened.id} was not written: ${e instanceof Error ? e.message : String(e)}`);
    }
    return opened.id;
  } catch (e) {
    console.error(`[intent-check] the incident for a repeated miss on ${tool} (${ask.key}) was not opened: ${e instanceof Error ? e.message : String(e)}`);
    await alert(`Bays missed the intent check twice on ${tool} and the incident could not be opened (${e instanceof Error ? e.message : String(e)}). Nothing was written. Ask: ${clip(ask.text, 300)}`, `intent_incident_failed:${ask.key}:${tool}`);
    return null;
  }
}

/** Unchecked passes in one hour that open an incident (13 Nov 2026): the hourly alert named only the first, and 35 went by. */
export const UNCHECKED_INCIDENT_AFTER = 3;

/** Whether this many unchecked passes in an hour opens the hour's incident. Pure. */
export function uncheckedCrosses(countThisHour: number): boolean {
  return countThisHour >= UNCHECKED_INCIDENT_AFTER;
}

/**
 * Every unchecked pass is one event; the third in an hour opens one incident on the Bays lane for that
 * hour, naming the count and the last error, so a check that keeps failing open is never only a quiet
 * row. Never throws and never blocks the write or reply it is about.
 */
export async function uncheckedSeen(kind: 'intent_check' | 'answer_check', error: string, ref: string): Promise<void> {
  try {
    const hour = new Date().toISOString().slice(0, 13);
    await engineEvents.record({ event_type: `${kind}_unchecked`, subject_id: ref, lane: 'BAYS', actor: 'intent-check', detail: { error: clip(error, 500), hour }, dedupe_key: `${kind}_unchecked:${ref}` });
    const n = Number((await query<{ n: string }>(`SELECT count(*)::text AS n FROM engine_events WHERE event_type = $1 AND at > now() - interval '60 minutes'`, [`${kind}_unchecked`])).rows[0]?.n ?? 0);
    if (!uncheckedCrosses(n)) return;
    const claim = await engineEvents.record({ event_type: `${kind}_unchecked_incident`, subject_id: hour, lane: 'BAYS', actor: 'intent-check', detail: { count: n, error: clip(error, 500) }, dedupe_key: `${kind}_unchecked_incident:${hour}` });
    if (!claim.recorded) return;
    const what = kind === 'intent_check' ? "Bays' writes" : "Bays' and North Star's replies";
    const body = {
      type: 'INC' as const,
      subsystem: 'AGENT', source: 'bays', severity: 'warning',
      summary: `Bays ${kind.replace('_', ' ')}: ${n} unchecked in the last hour`,
      payload: {
        lane: 'bays', workflow_or_scenario: 'Bays intent check (dashboard)', failed_node_or_component: kind,
        error_class: 'CHECK_UNCHECKED',
        error_message: clip(`The check on ${what} let ${n} through unchecked in the last hour, because no model answer could be read. Last error: ${error}`, 1000),
        error_message_original_bytes: null,
        execution_id: `${kind}:${hour}`, impact_tags: ['bays', 'intent_check'],
        retry_policy: { retryable: false, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
        self_healing_strategy: 'Read the unchecked rows (engine_intent_checks verdict unchecked, or the answer-check lines on engine_writes) and their errors; fix the model call or the key before more go through.',
        research_needed: false, research_id: null, commercial_hint: null, resolved_at: null, resolved_by: null,
      },
    };
    const opened = await bharag.openIncident('bays', body);
    const res = opened.raw && typeof opened.raw === 'object' ? (opened.raw as Record<string, unknown>) : {};
    const inc = (res.incident && typeof res.incident === 'object' ? res.incident : res) as Record<string, unknown>;
    await mirror.upsert('incidents', { fields: { ...body, resolution_status: 'open', created_at: new Date().toISOString(), ...inc, entity_id: opened.id }, lane_id: 'bays' }, 'engine');
    await query(`UPDATE engine_incidents SET open_now = true, last_seen_open = $2 WHERE natural_id = $1`, [opened.id, new Date().toISOString()]);
    events.changed('incidents');
  } catch (e) {
    console.error(`[intent-check] unchecked incident not opened: ${e instanceof Error ? e.message : String(e)}`);
    await alert(`The check on Bays went unchecked repeatedly and its incident could not be opened (${e instanceof Error ? e.message : String(e)}). Last error: ${clip(error, 300)}`, `${kind}_unchecked_incident_failed:${new Date().toISOString().slice(0, 13)}`);
  }
}

/** One post in the engine alerts channel per dedupe key, claimed by an event first. */
async function alert(text: string, dedupe: string): Promise<void> {
  try {
    const claim = await engineEvents.record({ event_type: 'intent_check_alert', subject_id: dedupe, lane: 'BAYS', actor: 'intent-check', detail: { text: clip(text, 1000) }, dedupe_key: dedupe });
    if (!claim.recorded) return;
    const channel = process.env.QUOTA_ALERT_CHANNEL?.trim();
    if (!channel) return void console.error(`[intent-check] no QUOTA_ALERT_CHANNEL, alert not posted: ${text}`);
    const res = await slack.botCall('chat.postMessage', { channel, text, unfurl_links: false });
    if (!res.ok) console.error(`[intent-check] alert refused by Slack (${res.error}): ${text}`);
  } catch (e) {
    console.error(`[intent-check] alert not posted: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * Pattern loops are never held up by the model check (16 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797414785.787649:
 * "Intent rules must never block pattern loops in GENIE/BAYS", after INC-BAYS.AGENT-294, where Genie's notes on
 * D5RE and Q34J were refused twice). A scoped exemption, not a bypass: it covers only (a) a new loop in GENIE or
 * BAYS whose What begins "PATTERN:", and (b) a note-style update to an existing GENIE or BAYS loop that is a pattern
 * loop (What begins "PATTERN:", or a person set the loop's `Pattern Loop` field, a new field name an agent cannot
 * use to exempt a loop for itself). Anything that changes who owns a loop, its lane, its title, its status or the
 * pattern marker, and every close, still goes through the check. Each exempted call is recorded as a match with ask
 * source `pattern_loop_exemption`. The write guards (duplicate gate, permissions, protected records, closure bar)
 * are not touched, and the structural close validator still runs on closes.
 */
export const PATTERN_EXEMPT_LANES = new Set(['GENIE', 'BAYS']);
/** Fields an exempted update may not set: ownership, lane, title, status and the marker itself. */
const PATTERN_LOCKED_FIELDS = new Set(['Status', 'lane_tag', 'What', 'Assignee Slack User ID', 'Assignee', 'Pattern Loop', 'working_builder', 'confirmed_assignee']);
const isPatternWhat = (w: string): boolean => /^\s*PATTERN\b\s*[:\-]/i.test(w);
const patternMarked = (v: unknown): boolean => v === true || /^(true|yes|1)$/i.test(String(v ?? '').trim());

export function patternLoopExemption(tool: string, args: Args, current: Record<string, unknown> | null): string | null {
  if (args.kind !== 'loops') return null;
  const fields = (args.fields && typeof args.fields === 'object' ? args.fields : {}) as Args;
  const lane = (v: unknown): string => str(v).toUpperCase();
  if (tool === 'create_record') {
    return PATTERN_EXEMPT_LANES.has(lane(fields.lane_tag ?? args.lane_tag)) && isPatternWhat(str(fields.What ?? args.what)) && !patternMarked(fields['Pattern Loop'])
      ? 'new loop in GENIE or BAYS whose What begins "PATTERN:"' : null;
  }
  if (tool !== 'update_record' || !current) return null;
  if (!PATTERN_EXEMPT_LANES.has(lane(current.lane_tag))) return null;
  if (!(isPatternWhat(str(current.What)) || patternMarked(current['Pattern Loop']))) return null;
  if (closesLoop(tool, args)) return null;
  if (Object.keys(fields).some((k) => PATTERN_LOCKED_FIELDS.has(k))) return null;
  if (['status', 'lane_tag', 'assignee', 'what'].some((k) => args[k] !== undefined)) return null;
  return 'note-style update to an existing GENIE or BAYS pattern loop';
}

export async function gate(agent: string, tool: string, rawArgs: Args, opts: { replay?: boolean } = {}): Promise<GateResult> {
  const { ask: _ask, ...args } = rawArgs;
  void _ask;
  if (!CHECKED_AGENTS.has(agent) || !CHECKED.includes(tool)) return { refusal: null, args };
  const action = await describe(tool, args);
  if (!action) return { refusal: null, args };

  // 16 Dec 2026 (Jason, SOP feff61e9): a close whose PR is merged, EV records are held with a proof type and source loops
  // are all Closed is proven by those records, not by the narrative. The model is not asked; a textual difference only warns.
  // Anything it cannot prove falls through to the check below, exactly as before.
  if (tool === 'update_record' || tool === 'archive_record') {
    const sv = await structuralVerdict(tool, args);
    if (sv && sv.action === 'auto_approve') {
      await record({ agent, tool, ask_key: null, ask_source: 'structural', ask_excerpt: null, action, verdict: 'match', reason: `structural close validator: PR, EV and source loops line up${sv.warnings.length ? ` (warnings: ${sv.warnings.join('; ')})` : ''}`, asked: null, provider: null, attempt: 0 });
      return { refusal: null, args };
    }
  }

  if (tool === 'update_record' || tool === 'create_record') {
    const cur = tool === 'update_record' ? await loopRow(args) : null;
    const why = patternLoopExemption(tool, args, cur ? cur.fields : null);
    if (why) {
      await record({ agent, tool, ask_key: null, ask_source: 'pattern_loop_exemption', ask_excerpt: null, action, verdict: 'match', reason: `pattern loop exemption (Jason, 16 Dec 2026): ${why}; ownership, lane, title, status, closes and the write guards are unchanged`, asked: null, provider: null, attempt: 0 });
      return { refusal: null, args };
    }
  }

  const resolved = await resolveAsk(tool, rawArgs, agent);
  if (!resolved.ok) {
    await record({ agent, tool, ask_key: null, ask_source: null, ask_excerpt: null, action, verdict: resolved.reason, reason: resolved.message, asked: null, provider: null, attempt: 0 });
    return { refusal: { ok: false, reason: resolved.reason, message: resolved.message, written: false }, args };
  }
  const ask = resolved.ask;
  if (tool === 'record_build_outcome') {
    const g = await query<{ chosen_at: Date | string | null }>('SELECT chosen_at FROM engine_build_gates WHERE gate_id = $1', [str(args.gate_id)]);
    const at = g.rows[0]?.chosen_at;
    const why = ownAnswerRefusal(args, ask, at ? new Date(at).toISOString() : null);
    if (why) {
      await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'mismatch', reason: why, asked: null, provider: null, attempt: 1 });
      return { refusal: { ok: false, reason: 'not_their_answer', message: `Nothing was written. ${why}`, written: false }, args };
    }
  }
  // P1 intent rule (Jason, 19 Dec 2026, C0ASMPYQLG3 1797007208.883139): a DM or approval about a P1 loop passes only when
  // a loop id is in the ask. A message naming Pilot 1 with no LOOP- id in the ask is refused, never guessed.
  let p1 = p1LoopIdRefusal(tool, rawArgs, ask.text, ask.context);
  // 20 Dec 2026 (Jason, nudge test 1): Genie proposed a valid P1 loop and passed it in the send arguments, and the rule still
  // refused because only a person's words counted. A loop id the agent supplies passes when the SERVER finds it held, open and
  // P1; an id that is not held, closed or not P1 is refused p1_loop_id_unknown. The person-named path above is unchanged.
  if (p1) {
    const supplied = p1LoopIdsFromArgs(rawArgs);
    if (supplied.length) {
      let good: string | null = null;
      for (const id of supplied) if (await isOpenP1Loop(id)) { good = id; break; }
      if (good) {
        await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'match', reason: `P1 loop ${good} was supplied in the call and the server found it held, open and P1 (Jason, 20 Dec 2026); the ask is still checked below`, asked: null, provider: null, attempt: 0 });
        p1 = null;
      } else {
        const vc = (await p1Candidates(`${ask.text} ${JSON.stringify(rawArgs ?? {})}`)).map((c) => `${c.loop_id} "${clip(c.what, 90)}"`);
        const why = `${supplied.join(', ')} (supplied in the call) is not an open P1 loop on the dashboard. ${vc.length ? `Open P1 loops that may fit: ${vc.join('; ')}. Attach one of them, or ` : 'Attach a held, open P1 loop, or '}open a minimal P1 loop first and name that.`;
        await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'mismatch', reason: why, asked: null, provider: null, attempt: 1 });
        const fe = await friction.recordQuietly({ kind: 'nudge_refused', agent, what_failed: `${tool} refused p1_loop_id_unknown: ${supplied[0]} supplied in the call is not an open P1 loop.`, rule_applied: 'P1 intent rule: a loop id the agent supplies must be a held, open P1 loop.', suggested_correction: 'Attach an open P1 loop, or open a minimal P1 loop first.', subject_id: supplied[0], source_ref: ask.key });
        return { refusal: { ok: false, reason: 'p1_loop_id_unknown', message: `Nothing was written. ${why}${fe ? ` Friction ${fe} logged.` : ''}`, written: false }, args };
      }
    }
  }
  // 20 Dec 2026 (Jason, nudge tests): a P1 nudge with no loop id anywhere is not a dead end. The server ranks the open P1 loops by
  // topic and by who the nudge is for; one clear best match is attached as loop_ids and the nudge is sent once. Ambiguous or no
  // match falls through to the refusal below, which offers the candidates. Only send_nudge carries loop_ids.
  let attachedArgs: Args = args;
  if (p1 && tool === 'send_nudge') {
    const people = [...p1Rank.slackIdsIn(rawArgs.recipients), ...p1Rank.slackIdsIn(rawArgs.cc), ...p1Rank.slackIdsIn(rawArgs.requester_user_id)];
    const ranked = p1Rank.rankP1Loops(await openP1Loops(), `${ask.text ?? ''} ${JSON.stringify(args)}`, people);
    const { pick } = p1Rank.pickP1Loop(ranked);
    if (pick) {
      attachedArgs = { ...args, loop_ids: [pick.loop_id] };
      const why = `P1 nudge named no loop; the server ranked the open P1 loops and attached ${pick.loop_id} "${clip(pick.what, 90)}" (topic words ${pick.topic}${pick.owner_match ? ', recipient owns it' : ''}) (Jason, 20 Dec 2026); the ask is still checked below`;
      await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'match', reason: why, asked: null, provider: null, attempt: 0 });
      await friction.recordQuietly({ kind: 'p1_gate', agent, what_failed: `${tool} had no P1 loop id; ${pick.loop_id} was attached by the server.`, rule_applied: 'P1 auto-attach: one clear best open P1 loop by topic and owner is attached and the nudge sent once.', suggested_correction: `Name the loop id in the ask next time (${pick.loop_id}).`, subject_id: pick.loop_id, source_ref: ask.key });
      p1 = null;
    }
  }
  if (p1) {
    await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'mismatch', reason: p1, asked: null, provider: null, attempt: 1 });
    // Front door (20 Dec 2026, Jason): never a dead end on "I need a loop id". Offer the open P1 loops that fit this ask and the
    // way to open a minimal one, and log the friction so the Twin learns from it.
    const cands = await p1Candidates(`${ask.text} ${JSON.stringify(rawArgs ?? {})}`);
    const offer = cands.length
      ? ` Open P1 loops that may fit: ${cands.map((c) => `${c.loop_id} "${clip(c.what, 90)}"`).join('; ')}. Ask which to attach, or name one and try once more.`
      : ' No open P1 loop fits. Open a minimal P1 loop (create_record kind loops: a clear What, an owner, and this_slips), name its id, and try once more.';
    const fe = await friction.recordQuietly({ kind: 'nudge_refused', agent, what_failed: `${tool} refused p1_loop_id_required: a P1 message with no loop id in the ask or its thread.`, rule_applied: 'P1 intent rule (Jason, 19 Dec 2026): a P1 DM or approval needs a loop id; the id may be named by a person in the ask or in its thread (20 Dec 2026).', suggested_correction: cands.length ? `Attach to ${cands[0].loop_id} or ask the person which of ${cands.map((c) => c.loop_id).join(', ')} to use.` : 'Open a minimal P1 loop with a title, owner and this_slips, then attach the nudge to it.', subject_id: cands[0]?.loop_id ?? null, source_ref: ask.key });
    return { refusal: { ok: false, reason: 'p1_loop_id_required', message: `Nothing was written. ${p1}${offer}${fe ? ` Friction ${fe} logged.` : ''}`, written: false }, args };
  }
  // A loop id that no held loop carries is a typo, not a record (Jason, 20 Dec 2026: "if I name a valid loop").
  if (P1_RULE_TOOLS.includes(tool) && touchesP1(rawArgs)) {
    const named = p1LoopIdFrom(ask.text, ask.context);
    if (named && !(await loopRow({ loop_id: named.id }))) {
      const vc = (await p1Candidates(`${ask.text} ${JSON.stringify(rawArgs ?? {})}`)).map((c) => `${c.loop_id} "${clip(c.what, 90)}"`);
      const why = `${named.id} (named ${named.where === 'ask' ? 'in the ask' : 'by a person in the thread'}) is not a loop on the dashboard. ${vc.length ? `Open P1 loops that may fit: ${vc.join('; ')}. Name one, or ` : 'Name a held loop, or '}open a minimal P1 loop first and name that.`;
      await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'mismatch', reason: why, asked: null, provider: null, attempt: 1 });
      const fe = await friction.recordQuietly({ kind: 'nudge_refused', agent, what_failed: `${tool} refused p1_loop_id_unknown: ${named.id} is not a held loop.`, rule_applied: 'P1 intent rule: the named loop must exist on the dashboard.', suggested_correction: 'Name a held loop id, or open a minimal P1 loop first.', subject_id: named.id, source_ref: ask.key });
      return { refusal: { ok: false, reason: 'p1_loop_id_unknown', message: `Nothing was written. ${why}${fe ? ` Friction ${fe} logged.` : ''}`, written: false }, args };
    }
  }
  // 20 Dec 2026 (Jason): in a non-P1 nudge a loop id the dashboard does not hold is logged as friction and the nudge goes through.
  if (P1_RULE_TOOLS.includes(tool) && !touchesP1(rawArgs)) {
    const ids = [...new Set([...p1LoopIdsFromArgs(rawArgs), ...(String(ask.text ?? '').match(new RegExp(LOOP_ID_RE.source, 'g')) ?? [])])];
    const bad = p1Rank.unknownLoopIds(ids, await heldLoopIds(ids));
    if (bad.length) {
      await friction.recordQuietly({ kind: 'other', agent, what_failed: `${tool} (not a P1 message) named ${bad.join(', ')}, which no held loop carries; sent anyway.`, rule_applied: 'Non-P1 nudges are not refused for an unknown loop id; it is logged so the Twin can learn from it (Jason, 20 Dec 2026).', suggested_correction: 'Check the loop id for a typo.', subject_id: bad[0], source_ref: ask.key });
    }
  }
  const v = await askModel(prompt(ask, action, tool, recordsHeader(action, await recordsFor(action)), await attemptsFor(agent, ask)));

  if (v.match === null) {
    // SH-1 (27 Dec 2026, LOOP-1798309080887-OQEJ): no verdict means no write. The call is held and replayed with the
    // check run again (writeReplay).
    const id = await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'unchecked', reason: `not written: ${v.error}`, asked: null, provider: null, attempt: 0 });
    const held = opts.replay ? null : await writeReplay.hold({ agent, tool, args: rawArgs, askKey: ask.key, checkId: id, action, error: v.error || 'unknown' });
    const message = held
      ? `Nothing was written yet. The checker could not be reached, so this call is held as ${held.retry_id} and will be checked and run by itself. Do not send it again. Tell the person it is waiting, not done.`
      : 'Nothing was written. The checker could not be reached and the call could not be held. Tell the person it was not done.';
    return { refusal: { ok: false, reason: writeReplay.UNAVAILABLE, written: false, check_id: id, ...(held ? { held_as: held.retry_id } : {}), message }, args };
  }
  if (v.match && !opts.replay) await writeReplay.supersede(agent, tool, rawArgs);
  if (v.match) {
    const passed = await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'match', reason: v.reason, asked: v.asked, provider: v.provider, attempt: 0 });
    // A pass after a repeated miss may be the fix: look once its write has landed (intentHeal, 19 Nov 2026).
    if (await priorMisses(agent, tool, ask.key, actionTarget(tool, action)) > 1) intentHeal.soon();
    return { refusal: null, args: attachedArgs, check_id: passed };
  }

  const target = actionTarget(tool, action);
  const before = await priorMisses(agent, tool, ask.key, target);
  const done = await priorMatch(agent, tool, ask.key, target);
  if (missOutcome(before, done !== null) === 'already_done') {
    const id = await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'mismatch', reason: v.reason, asked: v.asked, provider: v.provider, attempt: before + 1 });
    await engineEvents.record({ event_type: 'intent_check_extra_call_refused', subject_id: ask.key, lane: 'BAYS', actor: 'intent-check', detail: { tool, check_id: id, done_by: done, reason: v.reason }, dedupe_key: `intent_check_extra_call_refused:${id}` }).catch(() => undefined);
    return {
      refusal: {
        ok: false, reason: 'intent_already_done', written: false, check_id: id, done_by: done,
        message: `Nothing was written. This ask was already carried out by an earlier ${tool} that passed the check (${done}), and this extra call is not what was asked: ${v.reason} Do not try ${tool} again for this ask. Tell the person what was done.`,
        asked: v.asked, why: v.reason,
      },
      args,
    };
  }
  if (P1_RULE_TOOLS.includes(tool) && touchesP1(rawArgs)) {
    await friction.recordQuietly({ kind: 'nudge_refused', agent, what_failed: `${tool} refused by the intent check on a P1 message: ${clip(v.reason, 400)}`, rule_applied: 'Intent check: the action must be what the ask asked for.', suggested_correction: 'Re-read the ask; send the nudge the person asked for, naming the loop id and the exact items.', source_ref: ask.key });
  }
  if (before === 0) {
    const id = await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'mismatch', reason: v.reason, asked: v.asked, provider: v.provider, attempt: 1 });
    return {
      refusal: {
        ok: false, reason: 'intent_mismatch', written: false, check_id: id,
        message: `Nothing was written. The check read the ask and found this is not what was asked: ${v.reason} What was asked: ${v.asked || '(see the message)'}. Re-read the message and correct the call once. A second miss on this ask raises an incident. Note: the check sees the ask, the thread and the loops named by full id or short code; if it calls a fact missing, that fact may only be not shown to it, so name the loop id that holds it and tell the person what the check could not see.${closeHint(tool, args, ask.text)}`,
        asked: v.asked, why: v.reason,
      },
      args,
    };
  }
  const hint = closeHint(tool, args, ask.text);
  const reasons = (await query<{ reason: string }>(`SELECT reason FROM engine_intent_checks WHERE agent = $1 AND tool = $2 AND ask_key = $3 AND verdict = 'mismatch' ORDER BY at DESC LIMIT 3`, [agent, tool, ask.key])).rows.map((r) => r.reason);
  const incident = await raiseIncident(tool, ask, action, [v.reason, ...reasons]);
  const id = await record({ agent, tool, ask_key: ask.key, ask_source: ask.source, ask_excerpt: ask.text, action, verdict: 'mismatch', reason: v.reason, asked: v.asked, provider: v.provider, attempt: before + 1, incident_id: incident });
  await engineEvents.record({ event_type: 'intent_check_repeated_miss', subject_id: ask.key, lane: 'BAYS', actor: 'intent-check', detail: { tool, check_id: id, incident_id: incident, reason: v.reason }, dedupe_key: `intent_check_repeated_miss:${id}` }).catch(() => undefined);
  return {
    refusal: {
      ok: false, reason: 'intent_mismatch_repeated', written: false, raise: true, check_id: id, incident_id: incident,
      message: `Nothing was written. This is the second miss on this ask: ${v.reason} ${incident ? `Incident ${incident} is open` : 'The incident could not be opened and the engine alerts channel was told'}. ${hint ? `${hint.trim()} Send that call once if the message asks for the close; otherwise tell the person what did not match and ask what they want.` : `Do not try ${tool} again for this ask: tell the person what you were going to do, that it did not match what they asked, and ask them to say exactly what they want.`}`,
      asked: v.asked, why: v.reason,
    },
    args,
  };
}

/* ------------------------------------------------- the reply check (Agent Delivery) */

export const ANSWER_SYSTEM = `You check one reply an AI assistant called Bays wrote to a message at Bays Horizon Advisory (BHA). Answer one question: does the reply respond to what the message asked?

It answers when it does what was asked, gives the information asked for, says it did the action, refuses with a reason, or asks a question it genuinely needs answered before it can act. Partial answers count. A short "Done" for a request to do something counts.

It does not answer when it says there is no request or question when the message plainly has one, asks the person what they want when the message already said, answers a different question from the one asked, or only describes an error or missing input instead of the message.

A reply that tells someone their work was not done (not posted, not live, not sent, not logged, missing) as a fact, when the message says or implies it was done, must say what it looked up to know that (the record, id or words it searched, or how far back it read). Stated with nothing behind it, the reply does not answer: it is an unchecked claim (24 Nov 2026: Genie told Jason three posts that went live on 10 Nov were not confirmed, from a read of the newest drafts only).

A message can be addressed to someone else, with Bays only copied in (cc). Then its questions are that person's to answer, not Bays'. A reply that notes the message, records it on the right record, or says it is waiting on that person answers it. A reply that answers for that person, makes up their dates or commits them to anything does not.

Return exactly one JSON object and nothing else: {"answers": true or false, "reason": "one short sentence"}.`;

/** Phrases that are a non-answer whatever the model says, the summary chain's own list (12 Nov 2026). */
const NON_ANSWER = /(i (do not|don't|don’t) have (a |any )?(new |pending )?(request|question)|nothing (new )?to act on|no (new |pending |actual )?(request|question) (in|to|here)|what would you like me to (pick up|do)|error payload)/i;

/** Each agent's Slack id, so the reply check can tell when the agent is only copied in (17 Nov 2026, INC-BAYS.AGENT-109). */
export const AGENT_SLACK_IDS: Record<string, string> = { Bays: 'U0BD5EA1F71', Genie: 'U0ADAEB9JTH' };

export interface AnswerVerdict { answers: boolean; reason: string; checked: 'model' | 'phrase' | 'unchecked'; provider: string | null; error: string | null }

/**
 * POST /api/engine/answer-check { ask, reply }: does Bays' reply answer the message? Called by
 * `Bays — Agent Delivery` before a reply is posted. The phrase list decides first; then the model.
 * A model that cannot be reached answers `answers: true, checked: 'unchecked'` with the error, so a
 * model outage never stops replies, and the caller records it.
 */
export async function answerCheck(b: Record<string, unknown>): Promise<AnswerVerdict> {
  const ask = clip(b.ask, 6000);
  const reply = clip(b.reply, 8000);
  if (!reply.trim()) return { answers: false, reason: 'The reply is empty.', checked: 'phrase', provider: null, error: null };
  if (NON_ANSWER.test(reply.slice(0, 400))) return { answers: false, reason: `The reply opens by saying there is nothing to answer: "${clip(reply.replace(/\s+/g, ' '), 160)}"`, checked: 'phrase', provider: null, error: null };
  if (!ask.trim()) return { answers: true, reason: 'No message was given to check against.', checked: 'unchecked', provider: null, error: 'no ask' };
  const handed = await handedToGenie(b, reply);
  if (handed) return handed;
  // Genie's replies are checked the same way (16 Nov 2026, Genie rebuild step 4.6); Bays is the default.
  const agent = b.agent === 'Genie' || b.agent === 'North Star' ? b.agent : 'Bays';
  const id = AGENT_SLACK_IDS[agent];
  const who = id ? `In the message, <@${id}> is ${agent}.\n\n` : '';
  const v = await askAnswerModel(`${who}The message:\n${ask}\n\n${agent}'s reply:\n${reply}`, ANSWER_SYSTEM.replace(/\bBays\b(?! Horizon)/g, agent));
  if (v.checked === 'unchecked') await uncheckedSeen('answer_check', v.error || 'unknown', `AC-${Date.now()}-${randomUUID().slice(0, 4)}`);
  return v;
}

/** A reply that only says Bays handed the question to Genie (19 Nov 2026, Genie rebuild 10.5): it answers the
 * message when ask_genie really did hand this thread over in the last 15 minutes, because Genie answers there.
 * Judged as a non-answer, the retry made Bays answer too (execution 99724, two answers in one thread). Only Bays,
 * only with the thread given, and only on a genie_handoff_requested event for that same channel and thread. */
export const HANDOFF_SAID = /\b(handed|handing|passed|passing|sent|sending)\b[^.\n]{0,40}\bto genie\b|\bgenie (will|'ll|is going to) answer\b/i;
export async function handedToGenie(b: Record<string, unknown>, reply: string): Promise<AnswerVerdict | null> {
  if (b.agent && b.agent !== 'Bays') return null;
  const channel = typeof b.channel_id === 'string' ? b.channel_id.trim() : '';
  const thread = typeof b.thread_ts === 'string' ? b.thread_ts.trim() : '';
  if (!channel || !thread || !HANDOFF_SAID.test(reply.slice(0, 600))) return null;
  const { rows } = await query<{ n: string }>(
    `select count(*)::text n from engine_events where event_type = 'genie_handoff_requested'
       and detail->>'channel_id' = $1 and detail->>'thread_ts' = $2 and at > now() - interval '15 minutes'`,
    [channel, thread],
  );
  if (Number(rows[0]?.n || 0) < 1) return null;
  return { answers: true, reason: 'The reply hands the question to Genie, and the hand-off for this thread is on record: Genie answers in the thread.', checked: 'phrase', provider: null, error: null };
}

export async function askAnswerModel(user: string, system: string = ANSWER_SYSTEM): Promise<AnswerVerdict> {
  const errors: string[] = [];
  const routes = [
    { provider: 'anthropic', key: process.env.ANTHROPIC_API_KEY?.trim(), url: `${(process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1').replace(/\/+$/, '')}/messages` },
    { provider: 'openrouter', key: process.env.OPENROUTER_API_KEY?.trim(), url: `${(process.env.OPENROUTER_API_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '')}/chat/completions` },
  ];
  for (const r of routes) {
    if (!r.key) { errors.push(`${r.provider}: not configured`); continue; }
    for (const a of ATTEMPTS) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), a.timeout_ms);
      try {
        const anthropic = r.provider === 'anthropic';
        const res = await fetch(r.url, {
          method: 'POST',
          headers: anthropic ? { 'x-api-key': r.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' } : { Authorization: `Bearer ${r.key}`, 'content-type': 'application/json', 'X-Title': 'BHA Engine Dashboard - answer check' },
          body: JSON.stringify(
            anthropic
              ? { model: 'claude-haiku-5-5', max_tokens: a.max_tokens, ...(a.thinking ? {} : thinkingOff(anthropic)), system, messages: [{ role: 'user', content: user }] }
              : { model: 'anthropic/claude-haiku-5.5', max_tokens: a.max_tokens, ...(a.thinking ? {} : thinkingOff(anthropic)), messages: [{ role: 'system', content: system }, { role: 'user', content: user }] },
          ),
          signal: controller.signal,
        });
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!res.ok || json.error) throw new Error(`HTTP ${res.status}: ${clip((json.error as { message?: string })?.message ?? json.error ?? '', 200)}`);
        const text = anthropic
          ? ((json.content as { type?: string; text?: string }[]) || []).filter((x) => x.type === 'text').map((x) => x.text || '').join('')
          : String(((json.choices as { message?: { content?: string } }[]) || [])[0]?.message?.content ?? '');
        const v = parseAnswer(text);
        if (!v) throw new NoVerdict(`answer was not the JSON asked for (${stopNote(json, anthropic)}): ${clip(text, 160)}`);
        return { ...v, checked: 'model', provider: r.provider, error: null };
      } catch (e) {
        errors.push(`${r.provider}: ${e instanceof Error ? (e.name === 'AbortError' ? 'timed out' : e.message) : String(e)}`);
        // Out of time while thinking is the same fault as out of room; every other error is the provider's.
        if (!(e instanceof NoVerdict) && !(e instanceof Error && e.name === 'AbortError')) break;
      } finally {
        clearTimeout(timer);
      }
    }
  }
  return { answers: true, reason: 'No model could be reached, so the reply was not checked.', checked: 'unchecked', provider: null, error: errors.join('; ') };
}

export function parseAnswer(raw: string): { answers: boolean; reason: string } | null {
  const brace = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  for (const t of [brace >= 0 && end > brace ? raw.slice(brace, end + 1) : '', raw]) {
    if (!t) continue;
    try {
      const j = JSON.parse(t.trim()) as Record<string, unknown>;
      if (typeof j.answers === 'boolean') return { answers: j.answers, reason: String(j.reason ?? '').slice(0, 500) };
    } catch {
      /* next */
    }
  }
  return null;
}

/* ------------------------------------------- loop closes from a log review (Submit Actions) */

export async function callModel(system: string, user: string, maxTokens: number): Promise<{ text: string; provider: string } | { error: string }> {
  const errors: string[] = [];
  const routes = [
    { provider: 'anthropic', key: process.env.ANTHROPIC_API_KEY?.trim(), url: `${(process.env.ANTHROPIC_API_URL || 'https://api.anthropic.com/v1').replace(/\/+$/, '')}/messages` },
    { provider: 'openrouter', key: process.env.OPENROUTER_API_KEY?.trim(), url: `${(process.env.OPENROUTER_API_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '')}/chat/completions` },
  ];
  for (const r of routes) {
    if (!r.key) { errors.push(`${r.provider}: not configured`); continue; }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const anthropic = r.provider === 'anthropic';
      const res = await fetch(r.url, {
        method: 'POST',
        headers: anthropic ? { 'x-api-key': r.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' } : { Authorization: `Bearer ${r.key}`, 'content-type': 'application/json', 'X-Title': 'BHA Engine Dashboard - loop close check' },
        body: JSON.stringify(
          anthropic
            ? { model: 'claude-haiku-5-5', max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] }
            : { model: 'anthropic/claude-haiku-5.5', max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] },
        ),
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || json.error) throw new Error(`HTTP ${res.status}: ${clip((json.error as { message?: string })?.message ?? json.error ?? '', 200)}`);
      const text = anthropic
        ? ((json.content as { type?: string; text?: string }[]) || []).filter((x) => x.type === 'text').map((x) => x.text || '').join('')
        : String(((json.choices as { message?: { content?: string } }[]) || [])[0]?.message?.content ?? '');
      if (!text.trim()) throw new Error(`no answer text (${stopNote(json, anthropic)})`);
      return { text, provider: r.provider };
    } catch (e) {
      errors.push(`${r.provider}: ${e instanceof Error ? (e.name === 'AbortError' ? 'timed out' : e.message) : String(e)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: errors.join('; ') };
}

export const CLOSE_SYSTEM = `You check loop closes proposed from a BHA builder's session log. A loop is a tracked piece of work. A reviewer read the log and proposed that some of the builder's loops are now closed. For each one, answer: does the session log show that this loop's specific ask was delivered and verified?

Backed: the log shows the thing the loop asks for was done (built, fixed, shipped, decided, or answered) and checked, or names the result that settles it.
Not backed: the log shows only partial work, planning, a related but different fix, or nothing about this loop at all. The reviewer's evidence sentence is a claim to check against the log, not proof.

Return exactly one JSON object and nothing else: {"loops": [{"loop_id": "LOOP-...", "backed": true or false, "reason": "one short sentence"}]}, one entry for every loop you were given.`;

export function parseCloses(raw: string): { loop_id: string; backed: boolean; reason: string }[] | null {
  const brace = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (brace < 0 || end <= brace) return null;
  try {
    const j = JSON.parse(raw.slice(brace, end + 1)) as { loops?: unknown };
    if (!Array.isArray(j.loops)) return null;
    return j.loops
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).loop_id === 'string' && typeof (x as Record<string, unknown>).backed === 'boolean')
      .map((x) => ({ loop_id: String(x.loop_id), backed: x.backed as boolean, reason: String(x.reason ?? '').slice(0, 300) }));
  } catch {
    return null;
  }
}

/**
 * POST /api/engine/loop-close-check { closes: [{loop_id, what, evidence}], log } (13 Nov 2026, SOP
 * 05ccd8ab, the first target): before `Bays — Submit Actions` closes a builder's loops from their log,
 * each proposed close is checked against the log. A close the check finds unbacked is checked once
 * more on a fresh call, and only a close both calls find unbacked is held open (`held`), with the
 * reason, so the loop is advanced instead of closed and the Codex says why. A close is never added
 * here, only held back. A check that cannot run holds nothing and says `unchecked`.
 */
export async function loopCloseCheck(b: Record<string, unknown>): Promise<Record<string, unknown>> {
  const closes = (Array.isArray(b.closes) ? b.closes : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).loop_id === 'string')
    .slice(0, 15)
    .map((x) => ({ loop_id: String(x.loop_id), what: clip(x.what, 400), evidence: clip(x.evidence, 400) }));
  const log = clip(b.log, 90_000);
  if (!closes.length) return { checked: 'nothing_to_check', held: [], kept: [], dry_run: true };
  if (!log.trim()) return { checked: 'unchecked', error: 'no log text was sent', held: [], kept: closes.map((c) => c.loop_id), dry_run: true };
  const ask = (list: typeof closes) =>
    `The session log:\n${log}\n\nThe proposed closes:\n${list.map((c) => `- ${c.loop_id}: the loop asks "${c.what}". The reviewer's evidence: "${c.evidence}"`).join('\n')}`;
  const first = await callModel(CLOSE_SYSTEM, ask(closes), 2500);
  if ('error' in first) return { checked: 'unchecked', error: first.error, held: [], kept: closes.map((c) => c.loop_id), dry_run: true };
  const v1 = parseCloses(first.text);
  if (!v1) return { checked: 'unchecked', error: `answer was not the JSON asked for: ${clip(first.text, 160)}`, held: [], kept: closes.map((c) => c.loop_id), dry_run: true };
  const doubted = closes.filter((c) => v1.find((v) => v.loop_id === c.loop_id)?.backed === false);
  if (!doubted.length) return { checked: 'model', provider: first.provider, held: [], kept: closes.map((c) => c.loop_id), verdicts: v1, dry_run: true };
  // Retry once, on a fresh call, for the doubted ones only.
  const second = await callModel(CLOSE_SYSTEM, ask(doubted), THINKING_TOKENS);
  const v2 = 'error' in second ? null : parseCloses(second.text);
  const held = doubted
    .filter((c) => (v2 ? v2.find((v) => v.loop_id === c.loop_id)?.backed !== true : true))
    .map((c) => ({ loop_id: c.loop_id, reason: v2?.find((v) => v.loop_id === c.loop_id)?.reason || v1.find((v) => v.loop_id === c.loop_id)?.reason || 'the log does not show it finished' }));
  const kept = closes.map((c) => c.loop_id).filter((id) => !held.find((h) => h.loop_id === id));
  const out = { checked: v2 ? 'model_twice' : 'model_once', provider: first.provider, held, kept, verdicts: v1, second: v2, second_error: v2 ? null : 'error' in second ? second.error : 'unparseable', dry_run: true };
  for (const h of held) {
    await engineEvents.record({ event_type: 'log_loop_close_held', subject_id: h.loop_id, lane: 'BAYS', actor: 'intent-check', detail: { reason: h.reason, submission_id: clip(b.submission_id, 80) || null, codex_entry_id: clip(b.codex_entry_id, 120) || null }, dedupe_key: `log_loop_close_held:${h.loop_id}:${clip(b.submission_id, 80) || Date.now()}` }).catch(() => undefined);
  }
  return out;
}

/* ---------------------------------------- Media Twin rewrites against Jason's notes */

export const REWRITE_SYSTEM = `You check rewrites of social media posts for Bays Horizon Advisory (BHA). Jason rejected a draft for a platform and wrote a note saying what was wrong. The Media Twin rewrote it. For each platform, answer: does the new text do what Jason's note asks?

Addressed: the change the note asks for is made (a claim removed or softened, a tone changed, a fact fixed, a length cut, a different angle), even if worded differently from how Jason would put it.
Not addressed: the thing the note objects to is still there, the rewrite ignores the note, or it makes a different change from the one asked for.

Judge only against the note. Do not judge the post's quality otherwise.

Return exactly one JSON object and nothing else: {"platforms": [{"platform": "linkedin", "addressed": true or false, "reason": "one short sentence"}]}, one entry for every platform you were given.`;

/**
 * POST /api/engine/rewrite-check { rewrites: [{platform, note, old, new}] } (13 Nov 2026, SOP 4c413e97):
 * before `Media Twin — Rewrite Draft` saves a revision, each rewritten platform is checked against
 * Jason's note for it. The workflow asks the agent once more on a fresh memory when one misses, and
 * raises when the retry misses too, so a rewrite that ignored the note never reaches Jason as though
 * it had answered it. A check that cannot run answers `unchecked` and misses nothing.
 */
export async function rewriteCheck(b: Record<string, unknown>): Promise<Record<string, unknown>> {
  const rewrites = (Array.isArray(b.rewrites) ? b.rewrites : [])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).platform === 'string')
    .slice(0, 4)
    .map((x) => ({ platform: String(x.platform), note: clip(x.note, 2000), old: clip(x.old, 4000), new: clip(x.new, 4000) }));
  const withNote = rewrites.filter((r) => r.note.trim());
  if (!withNote.length) return { checked: 'nothing_to_check', missed: [], addressed: rewrites.map((r) => r.platform), dry_run: true };
  const user = withNote.map((r) => `--- ${r.platform}\nJason's note: "${r.note}"\nThe rejected text:\n${r.old}\nThe rewrite:\n${r.new}`).join('\n\n');
  const res = await callModel(REWRITE_SYSTEM, user, THINKING_TOKENS);
  if ('error' in res) return { checked: 'unchecked', error: res.error, missed: [], addressed: rewrites.map((r) => r.platform), dry_run: true };
  let verdicts: { platform: string; addressed: boolean; reason: string }[] | null = null;
  try {
    const t = res.text;
    const j = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)) as { platforms?: unknown };
    if (Array.isArray(j.platforms)) verdicts = (j.platforms as Record<string, unknown>[]).filter((x) => x && typeof x.platform === 'string' && typeof x.addressed === 'boolean').map((x) => ({ platform: String(x.platform), addressed: x.addressed as boolean, reason: String(x.reason ?? '').slice(0, 300) }));
  } catch {
    verdicts = null;
  }
  if (!verdicts) return { checked: 'unchecked', error: `answer was not the JSON asked for: ${clip(res.text, 160)}`, missed: [], addressed: rewrites.map((r) => r.platform), dry_run: true };
  const missed = withNote.filter((r) => verdicts!.find((v) => v.platform === r.platform)?.addressed === false).map((r) => ({ platform: r.platform, note: r.note, reason: verdicts!.find((v) => v.platform === r.platform)!.reason }));
  return { checked: 'model', provider: res.provider, missed, addressed: rewrites.map((r) => r.platform).filter((p) => !missed.find((m) => m.platform === p)), verdicts, dry_run: true };
}

/**
 * The P1 intent rule, pure. Applies to DMs and approval-style sends only.
 * 20 Dec 2026 (Jason, C0ASMPYQLG3 1797785861.572699, Genie Builder V1.5 Test A): a LOOP- id named by a person in the ask
 * OR in the thread messages the ask sits in satisfies it, so "nudge Destiny on the close-out list" no longer dead-ends when the
 * loop was named one message earlier. Only a person's lines count: a bot line (Genie's own text, Bays) never supplies the id,
 * so an agent cannot satisfy the rule for itself.
 */
export const P1_RULE_TOOLS = ['send_nudge', 'post_file', 'post_channel_message'];
const LOOP_ID_RE = /LOOP-\d{6,}-[A-Z0-9]{3,4}/;
const touchesP1 = (args: Args): boolean => /\bP1(\.0)?\b|pilot\s*1/i.test(JSON.stringify(args ?? {}));

/** The loop id the ask names: in the ask text first, else in a person's line of the thread context. Null when none. */
export function p1LoopIdFrom(askText: string | null | undefined, context: string | null | undefined): { id: string; where: 'ask' | 'thread' } | null {
  const inAsk = LOOP_ID_RE.exec(String(askText ?? ''));
  if (inAsk) return { id: inAsk[0], where: 'ask' };
  const people = String(context ?? '').split('\n').filter((l) => !/^\s*-?\s*Bays or another bot:/.test(l)).join('\n');
  const inThread = LOOP_ID_RE.exec(people);
  return inThread ? { id: inThread[0], where: 'thread' } : null;
}

export function p1LoopIdRefusal(tool: string, args: Args, askText: string | null | undefined, context?: string | null): string | null {
  if (!P1_RULE_TOOLS.includes(tool)) return null;
  if (!touchesP1(args)) return null;
  if (p1LoopIdFrom(askText, context)) return null;
  return 'This message is about Pilot 1 (P1) and neither the ask nor a person in its thread names a loop id (LOOP-...). A P1 DM or approval needs a loop id and a traceable record (Jason, 19 Dec 2026). Ask for the loop id, or name it, then try once more.';
}

/** LOOP- ids the agent put in the call's own arguments (the ask object is not scanned). Pure. */
export function p1LoopIdsFromArgs(args: Args): string[] {
  const { ask: _ask, ...rest } = (args ?? {}) as Args;
  const found = JSON.stringify(rest ?? {}).match(new RegExp(LOOP_ID_RE.source, 'g')) ?? [];
  return [...new Set(found)];
}

/** True when the dashboard holds this loop, Open or In Progress, and it is a P1 loop. Read from the server, never taken from the agent. */
export async function isOpenP1Loop(loopId: string): Promise<boolean> {
  try {
    const r = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT DISTINCT ON (natural_id) fields FROM engine_loops WHERE natural_id = $1 ORDER BY natural_id, updated_at DESC) l
        WHERE l.fields->>'Status' IN ('Open','In Progress') AND (l.fields->>'What' ~* '(\\mP1(\\.0)?\\M|pilot\\s*1)' OR (l.fields->>'p1') IN ('true','TRUE','yes'))`,
      [loopId],
    );
    return (r.rows[0]?.n ?? 0) > 0;
  } catch (e) {
    console.error(`[intent-check] p1 loop not read: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** Open P1 loops whose words overlap the ask, best first, at most three. Read only; never guesses an id. */
export async function p1Candidates(text: string): Promise<Array<{ loop_id: string; what: string; score: number }>> {
  const words = new Set(String(text).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !['this', 'that', 'with', 'nudge', 'gently', 'please', 'genie', 'pilot', 'send', 'text', 'recipients'].includes(w)));
  if (!words.size) return [];
  try {
    const r = await query<{ natural_id: string; what: string | null }>(
      `SELECT DISTINCT ON (natural_id) natural_id, fields->>'What' AS what FROM engine_loops
        WHERE fields->>'Status' IN ('Open','In Progress') AND (fields->>'What' ~* '(\\mP1(\\.0)?\\M|pilot\\s*1)' OR (fields->>'p1') IN ('true','TRUE','yes'))
        ORDER BY natural_id, updated_at DESC LIMIT 300`,
    );
    return r.rows
      .map((x) => {
        const w = new Set(String(x.what ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 3));
        let hit = 0;
        for (const t of words) if (w.has(t)) hit++;
        return { loop_id: x.natural_id, what: String(x.what ?? ''), score: hit };
      })
      .filter((x) => x.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);
  } catch (e) {
    console.error(`[intent-check] p1 candidates not read: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}


/** Every open P1 loop with its owner fields, newest write per loop. Read only. */
export async function openP1Loops(): Promise<p1Rank.P1Loop[]> {
  try {
    const r = await query<{ natural_id: string; what: string | null; a: string | null; wb: string | null }>(
      `SELECT DISTINCT ON (natural_id) natural_id, fields->>'What' AS what, fields->>'Assignee Slack User ID' AS a, fields->>'working_builder' AS wb FROM engine_loops
        WHERE fields->>'Status' IN ('Open','In Progress') AND (fields->>'What' ~* '(\\mP1(\\.0)?\\M|pilot\\s*1)' OR (fields->>'p1') IN ('true','TRUE','yes'))
        ORDER BY natural_id, updated_at DESC LIMIT 400`,
    );
    return r.rows.map((x) => ({ loop_id: x.natural_id, what: String(x.what ?? ''), assignee: x.a, working_builder: x.wb }));
  } catch (e) {
    console.error(`[intent-check] open p1 loops not read: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

/** Which of these loop ids the dashboard holds at all. */
export async function heldLoopIds(ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  try {
    const r = await query<{ natural_id: string }>(`SELECT DISTINCT natural_id FROM engine_loops WHERE natural_id = ANY($1)`, [ids]);
    return new Set(r.rows.map((x) => x.natural_id));
  } catch { return new Set(ids); }
}
