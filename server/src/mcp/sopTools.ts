/**
 * Log and remove SOPs in BHARAG over MCP (2026-10-13, Destiny).
 *
 *   log_sop    — write one SOP into the workspace Bays writes SOPs into
 *                (BHARAG_SOPS_KEY), through the write guard, then read it back
 *                and compare the stored text with what was sent.
 *   delete_sop — remove one SOP from that workspace, by BHARAG id.
 *
 * Built because the SOPs tab showed three superseded copies of one SOP still
 * in BHARAG after their removal was planned by hand and missed, and because an
 * SOP Jason approves should be loggable without retyping it to Bays.
 *
 * Both are a person's tools: write connection only, in no agent's scope, and
 * only Destiny or Jason may call them (requester_user_id). Every call is
 * audited on engine_mcp_writes, refused and dry-run ones included; a delete
 * keeps the SOP's whole text on its audit line ("before"), so a removed SOP
 * can still be read. Only a document whose title starts "SOP" can be touched.
 */
import * as bharag from '../bharag';
import * as mirror from '../mirror';
import * as sops from '../sops';
import * as evidenceMode from '../p1EvidenceMode';
import * as p1Guards from '../p1Guards';
import { ADMIN_IDS } from '../writeGuards';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

/**
 * Read-back equality for text stored in BHARAG (9 Nov 2026, Jason in #bha-media-twin 1794226794.039769: "Leading
 * indentation on sub-bullets may be stripped or normalized by BHARAG storage. Read-back verification should compare
 * text tokens and punctuation, not raw whitespace, when assessing equality."). Every word and punctuation mark must
 * match in order; only the whitespace between them may differ. Returns how it matched, so the answer can say so.
 */
export function sameStoredText(stored: string | null | undefined, sent: string): 'exact' | 'whitespace_only' | 'differs' {
  if (stored === null || stored === undefined) return 'differs';
  if (stored === sent) return 'exact';
  const tokens = (t: string) => t.split(/\s+/).filter(Boolean).join(' ');
  return tokens(stored) === tokens(sent) ? 'whitespace_only' : 'differs';
}

const READ_BACK = {
  exact: 'stored text matches',
  whitespace_only: 'stored text matches word for word; BHARAG normalised some whitespace (indentation or blank lines), which the check ignores',
  differs: 'stored text differs from what was sent',
} as const;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** BHARAG's own rule for a contract key. */
const CONTRACT_KEY = /^[a-z0-9][a-z0-9/_-]{1,127}$/;
const isRetired = (s: { lifecycle?: string | null }) => s.lifecycle === 'superseded' || s.lifecycle === 'archived';

/**
 * The Slack link an SOP came from, in the one shape it is stored in (23 Nov 2026, Destiny: Genie's
 * Claude Team SOP was refused twice, sent as slack://channel?id=…&thread_ts=… and as
 * https://slack.com/archives/… with no workspace, both naming the right thread).
 * Accepts a workspace link as it is, a link without the workspace, the desktop app's slack:// link,
 * or "<channel id> <ts>", and answers https://bayshorizonnetwork.slack.com/archives/<channel>/p<ts>
 * (with ?thread_ts= when it names a reply). Anything else is null.
 */
export const SLACK_ARCHIVES = 'https://bayshorizonnetwork.slack.com/archives/';
export function slackSourceLink(raw: string): string | null {
  const s = raw.trim();
  if (/^https:\/\/(?!app\.)[a-z0-9-]+\.slack\.com\//i.test(s)) return s;
  const build = (channel: string, ts: string, thread?: string | null) =>
    `${SLACK_ARCHIVES}${channel}/p${ts.replace('.', '')}${thread && thread !== ts ? `?thread_ts=${thread}` : ''}`;
  const bare = /^https:\/\/(?:app\.)?slack\.com\/archives\/([CGD][A-Z0-9]+)\/p(\d{10})(\d{6})(?:\?(?:.*&)?thread_ts=(\d+\.\d+))?/i.exec(s);
  if (bare) return build(bare[1], `${bare[2]}.${bare[3]}`, bare[4]);
  const app = /^slack:\/\/channel\?(.+)$/i.exec(s);
  if (app) {
    const q = new URLSearchParams(app[1]);
    const ch = q.get('id') ?? '';
    const ts = q.get('message') ?? q.get('thread_ts') ?? '';
    if (/^[CGD][A-Z0-9]+$/.test(ch) && /^\d+\.\d+$/.test(ts)) return build(ch, ts, q.get('thread_ts'));
    return null;
  }
  const pair = /^([CG][A-Z0-9]+)[\s:/,]+(\d+\.\d+)$/.exec(s);
  return pair ? build(pair[1], pair[2]) : null;
}
const SOURCE_LINK_RULE = 'source_link must be the Slack thread the SOP came from: its link from Copy link, e.g. https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1795439220538429, or "<channel id> <ts>" such as "C0ASMPYQLG3 1795439220.538429".';

export const logSopTool: ToolDefinition = {
  name: 'log_sop',
  description:
    'Write one SOP or spec into BHARAG, in the workspace Bays writes and reads SOPs in (BHARAG_SOPS_KEY), through the write guard. title must start "SOP -- ", or "Spec -- " for a spec (e.g. "Spec -- spec/vfarm-land-rover v0.1"). tags: labels such as VFARM_P1, stored on the document and searchable. content is stored as sent. source_link: the Slack thread the SOP came from (required): its Copy link URL, or "<channel id> <ts>"; stored as https://bayshorizonnetwork.slack.com/archives/<channel>/p<ts>. supersedes: BHARAG ids of SOPs this one replaces, recorded on it (they are not removed; use delete_sop). requester_user_id: Destiny or Jason. Refused when an SOP with the same title is already held. To save a DRAFT VERSION that is not yet a rule, send contract_key, the stable name shared by every version of one document (lower case, e.g. "sop/sovereign-context-layer"): the first is saved as draft version 1, a later one as the next draft of the same contract, and nothing goes live until a person runs activate_sop. One open draft per contract: correct it with edit_sop. After the ingest the SOP is read back and its stored text compared with what was sent: verified true only when every word and punctuation mark matches; whitespace BHARAG normalises, such as sub-bullet indentation, is ignored and reported. dry_run checks everything and writes nothing. Returns {ok, id, verified}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Starts "SOP -- ", or "Spec -- " for a spec.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Labels for the document, e.g. ["VFARM_P1", "PILOT_1"]: upper case, digits and underscores.' },
      content: { type: 'string', description: 'The SOP text, stored as sent.' },
      source_link: { type: 'string', description: 'The Slack thread it came from: its Copy link URL (https://bayshorizonnetwork.slack.com/archives/C…/p…), or "<channel id> <ts>". A slack:// app link or a slack.com link without the workspace is rewritten to the workspace link.' },
      supersedes: { type: 'array', items: { type: 'string' }, description: 'BHARAG ids of SOPs this replaces.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny or Jason.' },
      contract_key: { type: 'string', description: 'Saves this as a draft version of the named contract, not as a live rule. 2 to 128 lower case letters, digits, "/", "_" or "-".' },
      draft: { type: 'boolean', description: 'Say true when a draft is asked for; it needs contract_key. With a contract_key the document is always a draft.' },
      dry_run: { type: 'boolean' },
    },
    required: ['title', 'content', 'source_link', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Log an SOP into BHARAG' },
  handler: async (args, deps) => {
    const title = str(args.title);
    const content = typeof args.content === 'string' ? args.content : '';
    const linkRaw = str(args.source_link);
    const link = slackSourceLink(linkRaw) ?? linkRaw;
    const requester = str(args.requester_user_id) || null;
    const supersedes = Array.isArray(args.supersedes) ? args.supersedes.map(str).filter(Boolean) : [];
    const tags = Array.isArray(args.tags) ? [...new Set(args.tags.map((t) => str(t).toUpperCase()).filter(Boolean))] : [];
    const isSpec = /^Spec\s+--\s+/i.test(title);
    const dry = args.dry_run === true;
    const contractKey = str(args.contract_key);
    const audit = await auditOpen({ tool: 'log_sop', args: { ...args, content: `${content.length} characters` }, access: deps.access, kind: 'bharag_sop', requester, dry_run: dry });
    const refuse = async (why: string, message: string, extra: Record<string, unknown> = {}) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, guard_result: { reason: why, ...extra } });
      return { ok: false, logged: false, reason: why, message: `${message} Nothing was written.`, ...extra, audit_id: audit };
    };
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can log an SOP with this tool. Send requester_user_id.');
    if (!/^(SOP|Spec)\s+--\s+\S/.test(title)) return refuse('bad_title', 'title must start "SOP -- " followed by the rule\'s name, or "Spec -- " followed by the spec\'s path and version.');
    const badTag = tags.find((t) => !/^[A-Z0-9_]{2,40}$/.test(t));
    if (badTag) return refuse('bad_tag', `A tag is upper case letters, digits and underscores, 2 to 40 characters: "${badTag}" is not.`);
    if (!content.trim()) return refuse('empty', 'content is empty.');
    // P1-EVID-1: a P1-tagged SOP or spec may not present plant vision as live evidence.
    const p1Tagged = tags.some((t) => /^(?:P1|VFARM_P1)(?:_|$)/.test(t));
    const vision = p1Tagged ? evidenceMode.visionAsLive([title, content]) : [];
    if (p1Tagged && !dry) await p1Guards.hit('p1_vision_claim', 'sop_spec', vision.length ? 'blocked' : 'allowed', `log_sop:audit ${audit}`);
    if (vision.length) return refuse('p1_vision_sensor_only', `${evidenceMode.WHY} Lines: ${vision.slice(0, 3).join(' | ')}`, { lines: vision });
    if (!slackSourceLink(linkRaw)) return refuse('bad_source', SOURCE_LINK_RULE, { sent: linkRaw.slice(0, 200) });
    if (contractKey && !CONTRACT_KEY.test(contractKey)) return refuse('bad_contract_key', 'contract_key is 2 to 128 lower case letters, digits, "/", "_" or "-", starting with a letter or digit.');
    if (args.draft === true && !contractKey) return refuse('contract_key_required', 'A draft needs a contract_key, the stable name its versions share (e.g. "sop/sovereign-context-layer").');
    if (args.draft === false && contractKey) return refuse('draft_only', 'A version is always saved as a draft. Make it live with activate_sop.');
    const now = await sops.read({ fresh: true });
    if (!now.ok || !now.complete) return refuse('cannot_check_duplicates', `The SOP list could not be read whole (${now.error ?? now.note ?? 'incomplete'}), so a duplicate cannot be ruled out.`);
    const same = now.sops.find((s) => s.title.toLowerCase() === title.toLowerCase() && !isRetired(s) && !(contractKey && s.contract_key === contractKey));
    if (same) return refuse('already_held', `An SOP titled "${title}" is already held (${same.id}).`, { existing_id: same.id });
    const missing = supersedes.filter((id) => !now.sops.some((s) => s.id === id));
    if (missing.length) return refuse('unknown_supersedes', `supersedes names ids that are not SOPs held: ${missing.join(', ')}.`, { missing });
    const doc = {
      title,
      content,
      source_type: 'manual',
      content_type: 'doc',
      project_tags: [isSpec ? 'spec' : 'sop', ...tags.map((t) => t.toLowerCase())],
      metadata: { doc_type: isSpec ? 'spec' : 'sop', tags, source_link: link, requested_by: requester, supersedes, logged_via: 'mcp:log_sop' },
    };
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would log "${title}" (${content.length} characters)`, guard_result: { key_variable: sops.keyVar(), supersedes } });
      return { ok: true, logged: false, dry_run: true, title, doc_type: isSpec ? 'spec' : 'sop', ...(contractKey ? { lifecycle: 'draft', contract_key: contractKey } : {}), tags, characters: content.length, key_variable: sops.keyVar(), supersedes, message: 'Dry run: nothing was written.', audit_id: audit };
    }
    const r = contractKey
      ? await bharag.saveDraft(sops.keyVar(), doc, contractKey, 'mcp:log_sop')
      : { ...(await bharag.ingestWithKey(sops.keyVar(), doc, 'mcp:log_sop')), revision: null };
    if (!r.ok || !r.id) {
      await auditClose(audit, { outcome: 'failed', detail: r.detail });
      return { ok: false, logged: false, reason: 'ingest_failed', message: `Not stored in BHARAG: ${r.detail}`, raise: true, audit_id: audit };
    }
    sops.forget();
    let verified = false;
    let readBack = 'not read';
    try {
      const back = await bharag.getDocument('codex', r.id, sops.keyVar());
      const m = back ? sameStoredText(back.raw_content ?? '', content) : 'differs';
      const stateOk = !contractKey || back?.lifecycle === 'draft';
      verified = !!back && back.title?.trim() === title && m !== 'differs' && stateOk;
      readBack = !back ? 'not found on read-back' : !stateOk ? `read back as ${back.lifecycle ?? 'no lifecycle'}, not draft` : verified ? READ_BACK[m] : 'stored text differs from what was sent (the guard may have redacted something)';
    } catch (e) {
      readBack = `read-back failed: ${e instanceof Error ? e.message : String(e)}`;
    }
    await auditClose(audit, { outcome: 'created', detail: `logged ${r.id}; ${readBack}`, natural_id: r.id, after: { id: r.id, title, verified } });
    const draftNote = contractKey ? { lifecycle: 'draft', contract_key: contractKey, revision: r.revision, message: `Saved as a draft. It is not a rule until activate_sop is run on ${r.id}.` } : {};
    return { ok: true, logged: true, id: r.id, title, doc_type: isSpec ? 'spec' : 'sop', ...draftNote, tags, verified, read_back: readBack, key_variable: sops.keyVar(), supersedes, audit_id: audit };
  },
};

export const deleteSopTool: ToolDefinition = {
  name: 'delete_sop',
  description:
    'Remove one SOP from BHARAG (the workspace BHARAG_SOPS_KEY opens), by BHARAG document id. Only a document whose title starts "SOP". confirm must be exactly "DELETE <id>". reason is required (e.g. "superseded by <id>"). requester_user_id: Destiny or Jason. The SOP\'s whole text is kept on the audit line before it is removed, and the removal is checked by reading the id again. dry_run says what would be removed. Returns {ok, deleted, verified_gone}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The SOP\'s BHARAG document id.' },
      confirm: { type: 'string', description: 'Exactly "DELETE <id>".' },
      reason: { type: 'string' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true, title: 'Remove an SOP from BHARAG' },
  handler: async (args, deps) => {
    const id = str(args.id);
    const reason = str(args.reason).slice(0, 300);
    const requester = str(args.requester_user_id) || null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'delete_sop', args, access: deps.access, kind: 'bharag_sop', requester, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, natural_id: id || null, guard_result: { reason: why } });
      return { ok: false, deleted: false, reason: why, message: `${message} Nothing was removed.`, audit_id: audit };
    };
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can remove an SOP with this tool.');
    if (!reason) return refuse('reason_required', 'Send a reason, e.g. "superseded by <id>".');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return refuse('bad_id', 'id must be a BHARAG document id.');
    const d = await sops.doc(id);
    if (!d.ok) return refuse('not_an_sop', d.reason);
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would remove ${id} "${d.sop.title}"`, natural_id: id });
      return { ok: true, deleted: false, dry_run: true, id, title: d.sop.title, message: 'Dry run: nothing was removed.', audit_id: audit };
    }
    if (str(args.confirm) !== `DELETE ${id}`) return refuse('confirm_required', `confirm must be exactly "DELETE ${id}".`);
    const r = await bharag.deleteDocument(sops.keyVar(), id);
    if (!r.ok) {
      await auditClose(audit, { outcome: 'failed', detail: r.detail, natural_id: id, before: d.sop });
      return { ok: false, deleted: false, reason: 'delete_failed', message: `BHARAG did not remove it: ${r.detail}`, raise: true, audit_id: audit };
    }
    sops.forget();
    const after = await sops.doc(id);
    const gone = !after.ok && after.status === 404;
    await auditClose(audit, { outcome: gone ? 'deleted' : 'failed', detail: `${gone ? 'removed' : 'asked to remove, but it still reads'} ${id} "${d.sop.title}" — ${reason}`, natural_id: id, before: d.sop });
    return gone
      ? { ok: true, deleted: true, verified_gone: true, id, title: d.sop.title, message: `Removed "${d.sop.title}". Its text is kept on audit line ${audit}.`, audit_id: audit }
      : { ok: false, deleted: false, verified_gone: false, id, reason: 'still_there', message: 'BHARAG answered the delete, but the SOP still reads.', raise: true, audit_id: audit };
  },
};

/**
 * edit_sop (8 Nov 2026, Destiny — Jason in #all-bayshorizonnetwork 1794151650.032329). Edit one SOP in
 * BHARAG in place, through Jegan's PATCH /documents/:id (bharag.patchDocument), so the id and every link
 * to it stay the same. Built because Bays logged an SOP with the wrong date in its text, Jason asked for
 * the date fixed on the same record with no second SOP, and the only write anyone had was an ingest.
 *
 * Send the whole new text (`content`), or `replacements`: each `find` must occur exactly once in the
 * text as it is now, so a small fix never needs the rule retyped. A new `title` must still start
 * "SOP -- " and must not be another SOP's title. Only Destiny or Jason may ask (requester_user_id);
 * it is in Bays' scope so Bays can make the fix when one of them asks in Slack. The text before the
 * edit is kept whole on the audit line ("before"), and the edit is read back: verified only when the
 * stored title and text are what was sent.
 *
 * Tags (4 Dec 2026, Destiny — Jason in C0AFR4BH9UH 1792517879.363799: "I don't want duplicate SOPs just to
 * fix tags"). `tags` sets the SOP's whole tag set in place (metadata.tags, where log_sop stores them), upper
 * case, digits and underscores, the same rule as log_sop. The edit line on the SOP and the audit line keep
 * the tags before and after, who asked and why; the read-back checks the stored set. The ingest's
 * project_tags are BHARAG's own and are not changed by a PATCH.
 */
type Replacement = { find: string; replace: string };

export function applyReplacements(text: string, reps: Replacement[]): { ok: true; text: string } | { ok: false; reason: string } {
  let out = text;
  for (const [i, r] of reps.entries()) {
    if (!r.find) return { ok: false, reason: `replacements[${i}].find is empty.` };
    const first = out.indexOf(r.find);
    if (first < 0) return { ok: false, reason: `replacements[${i}].find does not occur in the SOP's text as it is now: "${r.find.slice(0, 80)}".` };
    if (out.indexOf(r.find, first + 1) >= 0) return { ok: false, reason: `replacements[${i}].find occurs more than once; widen it until it is unique: "${r.find.slice(0, 80)}".` };
    out = out.slice(0, first) + r.replace + out.slice(first + r.find.length);
  }
  return { ok: true, text: out };
}

export const editSopTool: ToolDefinition = {
  name: 'edit_sop',
  description:
    'Edit one SOP in BHARAG in place, by its BHARAG id: the id and every link to it stay the same, and no second SOP is made. Use it when Destiny or Jason asks for an SOP to be corrected (a wrong date, a wrong name, a changed rule) or tagged, never log_sop or an ingest, which make a duplicate. Send `replacements` ([{find, replace}], each find occurring exactly once in the text as it is now) for a small fix, or `content` for the whole new text, and/or a new `title` (still "SOP -- ..."), and/or a new `source_link`, and/or `tags`, the SOP\'s whole new tag set (e.g. ["MEDIA_TWIN", "VFARM_P1"]; the tags before and after are kept on the SOP and the audit line). reason is required. requester_user_id: Destiny or Jason only. The old text is kept on the audit line and the edit is read back (verified true only when the stored text matches word for word and punctuation for punctuation; whitespace BHARAG normalises, such as sub-bullet indentation, is ignored and reported). dry_run shows the change and writes nothing. Returns {ok, edited, verified, id, changed}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: "The SOP's BHARAG document id (a UUID)." },
      replacements: {
        type: 'array',
        items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'], additionalProperties: false },
        description: 'Exact text to find (once) and what to put in its place, applied in order.',
      },
      content: { type: 'string', description: 'The whole new text. Not with replacements.' },
      title: { type: 'string', description: 'A new title, starting "SOP -- ".' },
      source_link: { type: 'string', description: 'A new source link: the Slack message the rule came from.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'The SOP\'s whole new tag set, e.g. ["MEDIA_TWIN", "VFARM_P1"]: upper case, digits and underscores. Replaces the tags it has; send [] to clear them.' },
      reason: { type: 'string', description: 'Why, in a sentence, e.g. "date was 2 Nov, Jason stated it 8 Nov".' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Edit an SOP in place' },
  handler: async (args, deps) => {
    const id = str(args.id);
    const reason = str(args.reason).slice(0, 300);
    const requester = str(args.requester_user_id) || null;
    const dry = args.dry_run === true;
    const reps: Replacement[] = Array.isArray(args.replacements)
      ? (args.replacements as unknown[]).map((r) => ({ find: typeof (r as Replacement)?.find === 'string' ? (r as Replacement).find : '', replace: typeof (r as Replacement)?.replace === 'string' ? (r as Replacement).replace : '' }))
      : [];
    const newContent = typeof args.content === 'string' ? args.content : null;
    const newTitle = typeof args.title === 'string' ? args.title.trim() : null;
    const newLinkRaw = typeof args.source_link === 'string' ? args.source_link.trim() : null;
    const newLink = newLinkRaw === null ? null : (slackSourceLink(newLinkRaw) ?? newLinkRaw);
    const newTags = Array.isArray(args.tags) ? [...new Set((args.tags as unknown[]).map((t) => str(t).toUpperCase()).filter(Boolean))] : null;
    const audit = await auditOpen({ tool: 'edit_sop', args: { ...args, ...(newContent !== null ? { content: `${newContent.length} characters` } : {}) }, access: deps.access, kind: 'bharag_sop', requester, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, natural_id: id || null, guard_result: { reason: why } });
      return { ok: false, edited: false, reason: why, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can have an SOP edited. Send requester_user_id.');
    if (!reason) return refuse('reason_required', 'Send a reason, e.g. "date was 2 Nov, Jason stated it 8 Nov".');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return refuse('bad_id', 'id must be a BHARAG document id.');
    if (newContent !== null && reps.length) return refuse('content_and_replacements', 'Send content or replacements, not both.');
    if (newContent === null && !reps.length && newTitle === null && newLink === null && newTags === null) return refuse('nothing_to_change', 'Send replacements, content, title, source_link or tags.');
    if (newTags !== null) {
      const badTag = newTags.find((t) => !/^[A-Z0-9_]{2,40}$/.test(t));
      if (badTag) return refuse('bad_tag', `Tag "${badTag}" is not upper case, digits and underscores (2 to 40 characters).`);
    }
    if (newContent !== null && !newContent.trim()) return refuse('empty', 'content is empty.');
    if (newTitle !== null && !/^SOP\s+--\s+\S/.test(newTitle)) return refuse('bad_title', 'title must start "SOP -- " followed by the rule\'s name.');
    if (newLinkRaw !== null && !slackSourceLink(newLinkRaw)) return refuse('bad_source', `${SOURCE_LINK_RULE} Sent: ${newLinkRaw.slice(0, 200)}`);
    const d = await sops.doc(id);
    if (!d.ok) return refuse('not_an_sop', d.reason);
    if (d.sop.contract_key && d.sop.lifecycle !== 'draft') return refuse('version_locked', `This is a ${d.sop.lifecycle} version of contract "${d.sop.contract_key}", and only a draft can be edited. Save the new text with log_sop and the same contract_key, then run activate_sop.`);
    const oldText = d.sop.content ?? '';
    let text = oldText;
    if (newContent !== null) text = newContent;
    else if (reps.length) {
      if (d.sop.content === null) return refuse('no_text', 'BHARAG returned no text for this SOP, so a replacement cannot be checked against it.');
      const r = applyReplacements(oldText, reps);
      if (!r.ok) return refuse('replacement_not_found', r.reason);
      text = r.text;
    }
    if (newTitle !== null && newTitle.toLowerCase() !== d.sop.title.toLowerCase()) {
      const all = await sops.read({ fresh: true });
      if (!all.ok || !all.complete) return refuse('cannot_check_duplicates', `The SOP list could not be read whole (${all.error ?? all.note ?? 'incomplete'}), so a title clash cannot be ruled out.`);
      const clash = all.sops.find((s) => s.id !== id && s.title.toLowerCase() === newTitle.toLowerCase() && !isRetired(s) && !(s.contract_key && s.contract_key === d.sop.contract_key));
      if (clash) return refuse('title_taken', `Another SOP already has that title (${clash.id}).`);
    }
    // P1-EVID-1: an edit may not add a line that presents plant vision as live evidence to a P1-tagged SOP or spec.
    const heldTags = (d.sop.metadata as Record<string, unknown> | null)?.tags;
    const tagsAfter = newTags ?? (Array.isArray(heldTags) ? heldTags.map((t) => str(t).toUpperCase()) : []);
    if (tagsAfter.some((t) => /^(?:P1|VFARM_P1)(?:_|$)/.test(t))) {
      const had = new Set(evidenceMode.visionAsLive([d.sop.title, oldText]));
      const added = evidenceMode.visionAsLive([newTitle ?? d.sop.title, text]).filter((l) => !had.has(l));
      if (args.dry_run !== true) await p1Guards.hit('p1_vision_claim', 'sop_spec', added.length ? 'blocked' : 'allowed', `edit_sop:audit ${audit}`);
      if (added.length) return refuse('p1_vision_sensor_only', `${evidenceMode.WHY} Lines: ${added.slice(0, 3).join(' | ')}`);
    }
    const changes: { title?: string; content?: string; metadata?: Record<string, unknown> } = {};
    const changed: string[] = [];
    if (text !== oldText) { changes.content = text; changed.push('content'); }
    if (newTitle !== null && newTitle !== d.sop.title) { changes.title = newTitle; changed.push('title'); }
    const prevMeta = (d.sop.metadata ?? {}) as Record<string, unknown>;
    const edits = Array.isArray(prevMeta.edits) ? (prevMeta.edits as unknown[]) : [];
    const oldTags = Array.isArray(prevMeta.tags) ? (prevMeta.tags as unknown[]).map((t) => str(t)).filter(Boolean) : [];
    const tagsChange = newTags !== null && [...newTags].sort().join(',') !== [...oldTags].sort().join(',');
    if (newLink !== null && newLink !== d.sop.source_link) { changed.push('source_link'); }
    if (tagsChange) changed.push('tags');
    const edit = { at: new Date().toISOString(), by: requester, reason, changed: [...changed], via: 'mcp:edit_sop', ...(tagsChange ? { tags_before: oldTags, tags_after: newTags } : {}) };
    if (!changed.length) return refuse('no_change', 'What was sent is what the SOP already says.');
    changes.metadata = { ...(newLink !== null && newLink !== d.sop.source_link ? { source_link: newLink } : {}), ...(tagsChange ? { tags: newTags } : {}), edits: [...edits, edit].slice(-20) };
    const before = { id, title: d.sop.title, source_link: d.sop.source_link, tags: oldTags, content: oldText };
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would edit ${id} "${d.sop.title}" (${changed.join(', ')})`, natural_id: id });
      return { ok: true, edited: false, dry_run: true, id, title: changes.title ?? d.sop.title, changed, ...(tagsChange ? { tags_before: oldTags, tags_after: newTags } : {}), new_content: changes.content, message: 'Dry run: nothing was changed.', audit_id: audit };
    }
    const r = await bharag.patchDocument(sops.keyVar(), id, changes);
    if (!r.ok) {
      await auditClose(audit, { outcome: 'failed', detail: r.detail, natural_id: id, before });
      return { ok: false, edited: false, reason: 'edit_failed', message: `BHARAG did not take the edit: ${r.detail}`, raise: true, audit_id: audit };
    }
    sops.forget();
    let verified = false;
    let readBack = 'not read';
    const after = await sops.doc(id);
    if (!after.ok) readBack = `read-back failed: ${after.reason}`;
    else {
      const m = changes.content === undefined ? 'exact' : sameStoredText(after.sop.content, changes.content);
      const storedTags = Array.isArray((after.sop.metadata as Record<string, unknown> | null)?.tags) ? ((after.sop.metadata as Record<string, unknown>).tags as unknown[]).map((t) => str(t)) : [];
      const tagsOk = !tagsChange || [...storedTags].sort().join(',') === [...(newTags ?? [])].sort().join(',');
      verified = after.sop.title === (changes.title ?? d.sop.title) && m !== 'differs' && tagsOk;
      readBack = tagsOk ? READ_BACK[verified ? m : 'differs'] : `stored tags read back as [${storedTags.join(', ')}], not what was sent`;
    }
    await auditClose(audit, { outcome: verified ? 'updated' : 'failed', detail: `edited ${id} in place (${changed.join(', ')}): ${readBack} — ${reason}`, natural_id: id, before, after: { id, title: changes.title ?? d.sop.title, changed, verified } });
    return verified
      ? { ok: true, edited: true, verified: true, id, title: changes.title ?? d.sop.title, changed, ...(tagsChange ? { tags_before: oldTags, tags_after: newTags } : {}), read_back: readBack, message: `Edited "${changes.title ?? d.sop.title}" in place; same id, so every link still works. The old text is kept on audit line ${audit}.`, audit_id: audit }
      : { ok: false, edited: true, verified: false, id, changed, read_back: readBack, reason: 'not_verified', message: 'BHARAG took the edit, but reading it back does not show what was sent.', raise: true, audit_id: audit };
  },
};

/**
 * append_sop (11 Dec 2026, Destiny; Jason in C0AFR4BH9UH 1796926139.700239: "for this ask, edit_sop is forbidden; you must use
 * append_sop"). Genie's calls to edit_sop with a placeholder would have replaced a whole SOP and were blocked three times.
 * An append has no replace path: it reads the SOP's text as it is, adds the new section after it with a blank line between,
 * and sends that through edit_sop's own handler (same audit line with the old text, same in-place PATCH, same read-back).
 * The existing text can never be shortened by this tool, a placeholder is refused, and the same section appended twice is
 * "already there" rather than a second copy.
 */
const PLACEHOLDER = /^\s*(?:\[[^\]]{0,40}\]|\.{2,}|…|todo|tbd|text|section|the approved (?:text|section))\s*$/i;

export function buildAppend(oldText: string, section: string): { ok: true; text: string } | { ok: false; reason: string; message: string } {
  const add = section.replace(/\r\n/g, '\n').trim();
  if (add.length < 20) return { ok: false, reason: 'section_too_short', message: 'The section to append must be at least 20 characters: send the approved text word for word, not a placeholder.' };
  if (PLACEHOLDER.test(add) || /\[(?:text|section|full text|approved text|content)[^\]]*\]/i.test(add) || /(?:^|\s)\.\.\.(?:\s|$)/.test(add)) {
    return { ok: false, reason: 'placeholder', message: 'That looks like a placeholder, not the section. Send the approved text word for word.' };
  }
  const old = oldText.replace(/\s+$/, '');
  if (!old) return { ok: false, reason: 'no_text', message: 'BHARAG returned no text for this SOP, so there is nothing to append to.' };
  if (old.includes(add)) return { ok: false, reason: 'already_there', message: 'This section is already in the SOP, so it was not added a second time.' };
  return { ok: true, text: `${old}\n\n${add}\n` };
}

export const appendSopTool: ToolDefinition = {
  name: 'append_sop',
  description:
    'Add one section to the END of an SOP in BHARAG, by its BHARAG id. The existing text is kept exactly and cannot be shortened by this tool; the section goes after it with a blank line between. Use it, never edit_sop, whenever the ask is to append, add or log a section to an existing SOP. Send `section`: the approved text, word for word (not a placeholder, at least 20 characters), `reason`, and requester_user_id (Destiny or Jason). The same section already in the SOP is refused as already_there. The result is read back: verified true only when the stored text is the old text plus the section. dry_run shows the result and writes nothing. Returns {ok, appended, verified, id, stored_section, audit_id}; on a failure it returns one clear error and stops.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: "The SOP's BHARAG document id (a UUID)." },
      section: { type: 'string', description: 'The section to add at the end, word for word.' },
      reason: { type: 'string', description: 'Why, in a sentence.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['id', 'section', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Append a section to an SOP' },
  handler: async (args, deps) => {
    const id = str(args.id);
    const requester = str(args.requester_user_id) || null;
    const refuse = async (reason: string, message: string) => {
      const audit = await auditOpen({ tool: 'append_sop', args: { ...args, section: `${str(args.section).length} characters` }, access: deps.access, kind: 'bharag_sop', requester, dry_run: args.dry_run === true });
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}`, natural_id: id || null, guard_result: { reason } });
      return { ok: false, appended: false, reason, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can have a section appended. Send requester_user_id.');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return refuse('bad_id', 'id must be a BHARAG document id.');
    const d = await sops.doc(id);
    if (!d.ok) return refuse('not_an_sop', d.reason);
    const built = buildAppend(d.sop.content ?? '', str(args.section));
    if (!built.ok) return refuse(built.reason, built.message);
    const r = (await editSopTool.handler({ id, content: built.text, reason: str(args.reason) || 'append a section', requester_user_id: requester, ...(args.dry_run === true ? { dry_run: true } : {}) }, deps)) as Record<string, unknown>;
    const section = str(args.section).replace(/\r\n/g, '\n').trim();
    if (r.ok === true && r.verified === true) return { ...r, appended: true, stored_section: section, message: `Appended the section to "${String(r.title ?? d.sop.title)}"; same id. The text before it is kept on audit line ${String(r.audit_id)}.` };
    if (r.ok === true && r.dry_run === true) return { ...r, appended: false, message: 'Dry run: nothing was changed.' };
    return { ...r, appended: r.edited === true };
  },
};

/**
 * read_sop (2026-10-14, Destiny — LOOP-1791848474713-ZZVU). One SOP's whole text, by BHARAG id
 * or by exact title, the same read the Codex page's SOPs tab makes (sops.doc).
 *
 * Built because a search returns pieces of a document, not the document. On 14 Oct Bays was
 * asked to walk a blocked builder through Destiny's Operator Playbook and its three searches
 * returned the playbook's top, its Twilio part and its escalation order, but not the section
 * that covered the error, so it answered with general advice and named the wrong second. An
 * agent that has found an SOP reads it whole with this before it tells anyone what to do.
 *
 * Read only, both connections, in Bays' scope. Only a document whose title starts "SOP" can be
 * read. A title that matches nothing returns the closest titles with their ids, never a guess.
 * One `read` line per call on engine_writes.
 */
const MAX_SOP_CHARS = 60000;
const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export const readSopTool: ToolDefinition = {
  name: 'read_sop',
  description:
    'Read one SOP in full: its whole text, title, id, dates, tags and source link. Use it after a search finds an SOP, because a search returns pieces of a document and the piece you need may not be among them. Before telling a blocked person how to clear something from a builder\'s Operator Playbook ("SOP -- Operator Playbook: <name>"), read that playbook whole with this tool and answer from the section that matches. Name the SOP by id (the BHARAG document id a search returns) or by its exact title. A title that matches nothing returns the closest SOP titles and their ids; nothing is guessed. Only an SOP whose lifecycle is active is a rule: a draft, superseded or archived version comes with a warning, and must never be acted on or quoted as a rule. Read by title, the live version is the one returned. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The SOP\'s BHARAG document id (a UUID), or its first 6 or more characters (e.g. 0e0128ce): one match is read, several are named.' },
      title: { type: 'string', description: 'The SOP\'s exact title, e.g. "SOP -- Operator Playbook: Destiny Arupi (Engine Steward)". Case and punctuation do not matter.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Read one SOP in full' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const keyLabel = deps.access === 'read' ? 'MCP_SECRET' : 'MCP_WRITE_TOKEN';
    const log = (detail: string) => mirror.logWrite({ endpoint: 'mcp:read_sop', kind: 'bharag_sop', method: 'MCP', key_label: keyLabel, outcome: 'read', detail: detail.slice(0, 400), ms: Date.now() - t0 });
    let id = str(args.id);
    const title = str(args.title);
    if (!id && !title) return { ok: false, reason: 'no_sop_named', message: 'Send id (the BHARAG document id) or title (the SOP\'s exact title).' };
    let listServed: 'not_used' | 'held' | 'fresh' = 'not_used';
    if (!id) {
      let list = await sops.read();
      listServed = 'held';
      if (!list.ok) {
        await log(`title "${title}" → list unreadable: ${list.error ?? 'unknown'}`);
        return { ok: false, reason: 'sops_unreadable', message: `The SOP list could not be read from BHARAG: ${list.error ?? 'unknown error'}. Nothing was guessed.` };
      }
      const want = normTitle(title);
      let exact = list.sops.filter((s) => normTitle(s.title) === want);
      // NR36 (9 Dec 2026, Jason in C0AFR4BH9UH 1796755164.113219): a title missing from the list held for up to
      // five minutes is looked up again in BHARAG before it is called missing.
      if (exact.length === 0) {
        const again = await sops.read({ fresh: true });
        listServed = 'fresh';
        if (!again.ok) {
          await log(`title "${title}" → fresh list unreadable: ${again.error ?? 'unknown'}`);
          return { ok: false, reason: 'sops_unreadable', message: `The SOP list could not be read again from BHARAG: ${again.error ?? 'unknown error'}. Nothing was guessed.` };
        }
        list = again;
        exact = list.sops.filter((s) => normTitle(s.title) === want);
      }
      if (exact.length === 0) {
        const words = want.split(' ').filter((w) => w.length > 2 && w !== 'sop');
        const close = list.sops
          .map((s) => ({ s, hits: words.filter((w) => normTitle(s.title).includes(w)).length }))
          .filter((x) => x.hits > 0)
          .sort((a, b) => b.hits - a.hits)
          .slice(0, 10)
          .map((x) => ({ id: x.s.id, title: x.s.title }));
        await log(`title "${title}" → no exact match, ${close.length} close`);
        return { ok: false, reason: 'no_such_title', message: `No SOP is titled "${title}". The closest titles are listed; read one by its id.${list.complete ? '' : ' The SOP list was read only in part, so one may be missing from it.'}`, close_matches: close };
      }
      // Newest first, so a repeated title reads its newest live copy; a draft is read only when nothing is live.
      id = (exact.find(sops.isLive) ?? exact.find((s) => s.lifecycle === 'draft') ?? exact[0]).id;
    }
    const d = await sops.doc(id);
    if (!d.ok) {
      await log(`${id} → ${d.status} ${d.reason}`);
      return { ok: false, reason: d.status === 404 ? 'not_found' : 'unreadable', message: d.reason };
    }
    const content = d.sop.content ?? '';
    const truncated = content.length > MAX_SOP_CHARS;
    await log(`${id} "${d.sop.title}" → ${content.length} chars${truncated ? ' (cut)' : ''}`);
    return {
      ok: true,
      // NR36: what this answer was served from. The text is always read live from BHARAG; nothing here is cached.
      served: {
        text: 'read live from BHARAG on this call',
        read_at: new Date().toISOString(),
        title_lookup: listServed === 'not_used' ? 'not used (read by id)' : listServed === 'fresh' ? 'SOP list read fresh from BHARAG' : `SOP list held ${sops.heldAgeSeconds() ?? 0}s (at most 300s)`,
      },
      id: d.sop.id,
      title: d.sop.title,
      lifecycle: d.sop.lifecycle,
      ...(d.sop.contract_key ? { contract_key: d.sop.contract_key, revision: d.sop.revision } : {}),
      ...(sops.notLiveWarning(d.sop) ? { warning: sops.notLiveWarning(d.sop) } : {}),
      created_at: d.sop.created_at,
      updated_at: d.sop.updated_at,
      source_link: d.sop.source_link,
      tags: Array.isArray((d.sop.metadata as Record<string, unknown> | null)?.tags) ? ((d.sop.metadata as Record<string, unknown>).tags as unknown[]).map((t) => String(t)) : [],
      same_title: d.sop.same_title,
      content: truncated ? content.slice(0, MAX_SOP_CHARS) : content,
      content_chars: content.length,
      truncated,
      ...(d.sop.content === null ? { note: 'BHARAG returned no text for this SOP.' } : {}),
      ...(truncated ? { note: `Cut at ${MAX_SOP_CHARS} of ${content.length} characters.` } : {}),
    };
  },
};

/**
 * activate_sop (26 Dec 2026, Destiny). The one way a draft becomes a rule. A person's tool: Destiny or Jason,
 * write connection, in no agent's scope, confirm "ACTIVATE <id>". BHARAG supersedes the version before it in
 * the same step, and the result is read back.
 */
export const activateSopTool: ToolDefinition = {
  name: 'activate_sop',
  description:
    'Make one DRAFT version of an SOP the live rule, by its BHARAG id. The version before it on the same contract becomes superseded in the same step. confirm must be exactly "ACTIVATE <id>"; reason is required; requester_user_id: Destiny or Jason only, and only on their yes to this exact text. dry_run says what would go live and changes nothing. Read back: verified true only when the document reads active. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: "The draft's BHARAG document id (a UUID)." },
      confirm: { type: 'string', description: 'Exactly "ACTIVATE <id>".' },
      reason: { type: 'string' },
      requester_user_id: { type: 'string', description: 'Slack id of the person deciding: Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Make a draft SOP the live rule' },
  handler: async (args, deps) => {
    const id = str(args.id);
    const reason = str(args.reason).slice(0, 300);
    const requester = str(args.requester_user_id) || null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'activate_sop', args, access: deps.access, kind: 'bharag_sop', requester, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, natural_id: id || null, guard_result: { reason: why } });
      return { ok: false, activated: false, reason: why, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not make a draft live.`);
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can make a draft live.');
    if (!reason) return refuse('reason_required', 'Send a reason.');
    if (!/^[0-9a-f-]{36}$/i.test(id)) return refuse('bad_id', 'id must be a BHARAG document id.');
    const d = await sops.doc(id);
    if (!d.ok) return refuse('not_an_sop', d.reason);
    if (d.sop.lifecycle !== 'draft') return refuse('not_a_draft', `"${d.sop.title}" is ${d.sop.lifecycle}, not a draft.`);
    const before = { id, title: d.sop.title, lifecycle: d.sop.lifecycle, contract_key: d.sop.contract_key, revision: d.sop.revision, content: d.sop.content };
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would make ${id} "${d.sop.title}" live`, natural_id: id });
      return { ok: true, activated: false, dry_run: true, id, title: d.sop.title, contract_key: d.sop.contract_key, revision: d.sop.revision, message: 'Dry run: nothing was changed.', audit_id: audit };
    }
    if (str(args.confirm) !== `ACTIVATE ${id}`) return refuse('confirm_required', `confirm must be exactly "ACTIVATE ${id}".`);
    const r = await bharag.activateDocument(sops.keyVar(), id);
    if (!r.ok) {
      await auditClose(audit, { outcome: 'failed', detail: r.detail, natural_id: id, before });
      return { ok: false, activated: false, reason: 'activate_failed', message: `BHARAG did not make it live: ${r.detail}`, raise: true, audit_id: audit };
    }
    sops.forget();
    const after = await sops.doc(id);
    const verified = after.ok && after.sop.lifecycle === 'active';
    await auditClose(audit, { outcome: verified ? 'updated' : 'failed', detail: `activated ${id} "${d.sop.title}"${r.superseded ? `, superseding ${r.superseded}` : ''} — ${reason}`, natural_id: id, before, after: { id, lifecycle: after.ok ? after.sop.lifecycle : null, superseded: r.superseded } });
    return verified
      ? { ok: true, activated: true, verified: true, id, title: d.sop.title, contract_key: d.sop.contract_key, revision: d.sop.revision, superseded_id: r.superseded, message: `"${d.sop.title}" is now the live rule.`, audit_id: audit }
      : { ok: false, activated: true, verified: false, id, reason: 'not_verified', message: 'BHARAG took the activation, but reading it back does not show it as active.', raise: true, audit_id: audit };
  },
};

/**
 * edit_codex_doc (9 Nov 2026, Destiny — Hardik in D0BKMFVU806 1794143659.970809). Correct the text of a
 * Codex entry's own document in BHARAG in place, the way edit_sop corrects an SOP: same id, every link kept,
 * no second copy. Built because Hardik's 7 Nov log named execution 7653 where the run was 72653; the
 * dashboard row could be corrected with update_record, but the copy Genie and the twins search could not.
 * Finds every document in the Codex workspace whose metadata codex_entry_id is the entry (the lookup the
 * code check note uses), applies the same replacements to each, keeps the last 20 edits in metadata.edits,
 * and reads each one back. Each `find` must occur at least once; `all: true` replaces every occurrence,
 * otherwise it must occur exactly once. A person's tool: Destiny or Jason, refused on any agent token,
 * audited (kind bharag_codex) with each document's old text on the audit line.
 */
export const editCodexDocTool: ToolDefinition = {
  name: 'edit_codex_doc',
  description:
    "Correct the text of a Codex entry's document in BHARAG in place (same id, no second copy), for a wrong id, number or name the dashboard row has already been corrected for. Finds every Codex-workspace document whose metadata codex_entry_id is the entry. replacements: [{find, replace, all?}]; each find must occur, exactly once unless all is true. reason required; requester_user_id Destiny or Jason; refused on any agent token. Each document is read back (verified only when every word and punctuation mark matches; whitespace BHARAG normalises is ignored and reported). dry_run shows the documents and the change and writes nothing. Audited on engine_mcp_writes.",
  inputSchema: {
    type: 'object',
    properties: {
      codex_entry_id: { type: 'string', description: 'CODEX-...' },
      replacements: {
        type: 'array',
        items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' }, all: { type: 'boolean' } }, required: ['find', 'replace'], additionalProperties: false },
      },
      reason: { type: 'string' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['codex_entry_id', 'replacements', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Correct a Codex document in BHARAG' },
  handler: async (args, deps) => {
    const entry = str(args.codex_entry_id);
    const reason = str(args.reason).slice(0, 300);
    const requester = str(args.requester_user_id) || null;
    const dry = args.dry_run === true;
    const reps = Array.isArray(args.replacements)
      ? (args.replacements as unknown[]).map((r) => {
          const x = (r ?? {}) as { find?: unknown; replace?: unknown; all?: unknown };
          return { find: typeof x.find === 'string' ? x.find : '', replace: typeof x.replace === 'string' ? x.replace : '', all: x.all === true };
        })
      : [];
    const audit = await auditOpen({ tool: 'edit_codex_doc', args, access: deps.access, kind: 'bharag_codex', requester, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, natural_id: entry || null, guard_result: { reason: why } });
      return { ok: false, edited: false, reason: why, message: `${message} Nothing was changed.`, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not correct a Codex document: Destiny or Jason does, through the connector.`);
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can have a Codex document corrected. Send requester_user_id.');
    if (!reason) return refuse('reason_required', 'Send a reason.');
    if (!/^CODEX-/.test(entry)) return refuse('bad_entry', 'codex_entry_id must be a CODEX-... id.');
    if (!reps.length || reps.some((r) => !r.find)) return refuse('nothing_to_change', 'Send replacements, each with a find.');
    const keyVar = bharag.ingestKeyVar('codex');
    const found = await bharag.findByMetadata(keyVar, 'codex_entry_id', entry);
    if (!found.ids.length) return refuse('not_found', `No document in the Codex workspace carries ${entry} (${found.scanned} read${found.complete ? '' : ', stopped at the page cap'}).`);
    const plans: { id: string; before: string; after: string; meta: Record<string, unknown> }[] = [];
    for (const id of found.ids) {
      const doc = await bharag.getDocument('codex', id, keyVar);
      const text = doc?.raw_content ?? null;
      if (typeof text !== 'string') return refuse('no_text', `BHARAG returned no text for ${id}.`);
      let out = text;
      for (const [i, r] of reps.entries()) {
        const n = out.split(r.find).length - 1;
        if (n === 0) return refuse('replacement_not_found', `replacements[${i}].find does not occur in ${id}: "${r.find.slice(0, 80)}".`);
        if (n > 1 && !r.all) return refuse('replacement_not_unique', `replacements[${i}].find occurs ${n} times in ${id}; widen it or send all: true.`);
        out = out.split(r.find).join(r.replace);
      }
      if (out === text) return refuse('no_change', `What was sent is what ${id} already says.`);
      plans.push({ id, before: text, after: out, meta: ((doc?.metadata ?? {}) as Record<string, unknown>) });
    }
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would correct ${plans.length} document(s) for ${entry}: ${plans.map((p) => p.id).join(', ')}`, natural_id: entry });
      return { ok: true, edited: false, dry_run: true, documents: plans.map((p) => ({ id: p.id, characters_before: p.before.length, characters_after: p.after.length })), message: 'Dry run: nothing was changed.', audit_id: audit };
    }
    const results: { id: string; ok: boolean; verified: boolean; detail: string }[] = [];
    for (const p of plans) {
      const edits = Array.isArray(p.meta.edits) ? (p.meta.edits as unknown[]) : [];
      const edit = { at: new Date().toISOString(), by: requester, reason, changed: ['content'], via: 'mcp:edit_codex_doc' };
      const r = await bharag.patchDocument(keyVar, p.id, { content: p.after, metadata: { edits: [...edits, edit].slice(-20) } });
      if (!r.ok) { results.push({ id: p.id, ok: false, verified: false, detail: r.detail }); continue; }
      const back = await bharag.getDocument('codex', p.id, keyVar);
      const stored = back?.raw_content ?? null;
      const m = sameStoredText(stored, p.after);
      const verified = m !== 'differs';
      results.push({ id: p.id, ok: true, verified, detail: READ_BACK[m] });
    }
    const allGood = results.every((x) => x.ok && x.verified);
    await auditClose(audit, {
      outcome: allGood ? 'updated' : 'failed',
      detail: `corrected ${results.filter((x) => x.ok).length} of ${plans.length} document(s) for ${entry}: ${results.map((x) => `${x.id} ${x.detail}`).join('; ')} — ${reason}`,
      natural_id: entry,
      before: plans.map((p) => ({ id: p.id, content: p.before })),
      after: results,
    });
    return allGood
      ? { ok: true, edited: true, verified: true, documents: results, message: `Corrected ${results.length} document(s) for ${entry} in place; same ids. The old text is on audit line ${audit}.`, audit_id: audit }
      : { ok: false, edited: results.some((x) => x.ok), verified: false, documents: results, reason: 'not_all_verified', raise: true, message: 'Not every document took the edit or read back as sent.', audit_id: audit };
  },
};

/**
 * delete_codex_doc (11 Nov 2026, Destiny). Remove a Codex entry's document from BHARAG. The Codex page's delete and
 * delete_codex_log take the dashboard row and its pay rows only, so a test log approved to prove the write door left
 * its BHARAG copy behind with nothing able to remove it. Finds every Codex-workspace document whose metadata
 * codex_entry_id is the entry (edit_codex_doc's lookup), keeps each one's whole text on the audit line first, removes
 * them and reads each id again to prove it is gone. A person's tool: Destiny or Jason, refused on any agent token,
 * confirm "DELETE <Codex Entry ID>", a reason. Audited (kind bharag_codex).
 */
export const deleteCodexDocTool: ToolDefinition = {
  name: 'delete_codex_doc',
  description:
    "Remove a Codex entry's document(s) from BHARAG's Codex workspace, for a test or duplicate log whose dashboard row is deleted (the Codex page's delete and delete_codex_log do not touch BHARAG). Finds every document whose metadata codex_entry_id is the entry. confirm must be exactly \"DELETE <Codex Entry ID>\"; reason required; requester_user_id Destiny or Jason; refused on any agent token. Each document's whole text is kept on the audit line before it is removed, and each id is read again to prove it is gone. dry_run lists what would be removed. Audited on engine_mcp_writes.",
  inputSchema: {
    type: 'object',
    properties: {
      codex_entry_id: { type: 'string', description: 'CODEX-...' },
      confirm: { type: 'string', description: 'Exactly "DELETE <Codex Entry ID>".' },
      reason: { type: 'string' },
      requester_user_id: { type: 'string', description: 'Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['codex_entry_id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true, title: 'Remove a Codex document from BHARAG' },
  handler: async (args, deps) => {
    const entry = str(args.codex_entry_id);
    const reason = str(args.reason).slice(0, 300);
    const requester = str(args.requester_user_id) || null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'delete_codex_doc', args, access: deps.access, kind: 'bharag_codex', requester, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, natural_id: entry || null, guard_result: { reason: why } });
      return { ok: false, deleted: false, reason: why, message: `${message} Nothing was removed.`, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not remove a Codex document: Destiny or Jason does, through the connector.`);
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can remove a Codex document. Send requester_user_id.');
    if (!reason) return refuse('reason_required', 'Send a reason.');
    if (!/^CODEX-/.test(entry)) return refuse('bad_entry', 'codex_entry_id must be a CODEX-... id.');
    const keyVar = bharag.ingestKeyVar('codex');
    const found = await bharag.findByMetadata(keyVar, 'codex_entry_id', entry);
    if (!found.ids.length) return refuse('not_found', `No document in the Codex workspace carries ${entry} (${found.scanned} read${found.complete ? '' : ', stopped at the page cap'}).`);
    const docs: { id: string; title: string | null; content: string | null; metadata: unknown }[] = [];
    for (const id of found.ids) {
      const d = await bharag.getDocument('codex', id, keyVar);
      docs.push({ id, title: d?.title ?? null, content: d?.raw_content ?? null, metadata: d?.metadata ?? null });
    }
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would remove ${docs.length} document(s) for ${entry}: ${docs.map((d) => d.id).join(', ')}`, natural_id: entry });
      return { ok: true, deleted: false, dry_run: true, documents: docs.map((d) => ({ id: d.id, title: d.title, characters: d.content?.length ?? 0 })), message: 'Dry run: nothing was removed.', audit_id: audit };
    }
    if (str(args.confirm) !== `DELETE ${entry}`) return refuse('confirm_required', `confirm must be exactly "DELETE ${entry}".`);
    const results: { id: string; removed: boolean; detail: string }[] = [];
    for (const d of docs) {
      const r = await bharag.deleteDocument(keyVar, d.id);
      if (!r.ok) { results.push({ id: d.id, removed: false, detail: r.detail }); continue; }
      const back = await bharag.getDocument('codex', d.id, keyVar);
      results.push({ id: d.id, removed: back === null, detail: back === null ? 'gone' : 'still reads after the delete' });
    }
    const allGone = results.every((x) => x.removed);
    await auditClose(audit, {
      outcome: allGone ? 'deleted' : 'failed',
      detail: `removed ${results.filter((x) => x.removed).length} of ${docs.length} document(s) for ${entry}: ${results.map((x) => `${x.id} ${x.detail}`).join('; ')} — ${reason}`,
      natural_id: entry,
      before: docs,
      after: results,
    });
    return allGone
      ? { ok: true, deleted: true, verified_gone: true, documents: results, message: `Removed ${results.length} document(s) for ${entry} from BHARAG. Their text is kept on audit line ${audit}.`, audit_id: audit }
      : { ok: false, deleted: results.some((x) => x.removed), verified_gone: false, documents: results, reason: 'not_all_removed', raise: true, message: 'Not every document was removed.', audit_id: audit };
  },
};

export const SOP_READ_TOOLS: ToolDefinition[] = [readSopTool];

export const SOP_WRITE_TOOLS: ToolDefinition[] = [logSopTool, activateSopTool, deleteSopTool, editSopTool, appendSopTool, editCodexDocTool, deleteCodexDocTool];
