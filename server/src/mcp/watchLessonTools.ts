/**
 * Decision Watch lessons over MCP (3 Dec 2026, Destiny — Jason in D0AF0DG8ZPY 1796170692.647259). ../watchLessons.ts holds it.
 *   read_watch_lessons   read, both connections, Bays' (so Genie's) and North Star's scopes: the class notes (why each
 *                        class of watch helps the engine and what ignoring it costs), the stored "why I missed this"
 *                        reasons from escalated watches with counts by class and category, and, for one watch_id,
 *                        its class, note and whether it is near escalation.
 *   set_watch_lesson     write connection, no agent's scope: Destiny or Jason rewrite one class's note; the old text
 *                        stays in its history.
 */
import * as wl from '../watchLessons';
import * as mirror from '../mirror';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const readWatchLessons: ToolDefinition = {
  name: 'read_watch_lessons',
  description: "Decision Watch lessons: an escalation is a training event. Returns the class notes (vFarm, CST, Engine, Media, Capital, General: why answering that class of watch helps the engine and what ignoring it costs, in Destiny's words), the reasons owners gave for missing escalated watches (forgot, didnt_see, unclear, blocked, other, with their own words and link), counted by class and category. With watch_id: that watch's class, its note, and near_escalation (on its last reminder). Use the note when a watch nears escalation (reminder 2 or 3): tie the consequence to engine health, never a generic nag. None of this changes the pay penalty. Read only.",
  inputSchema: { type: 'object', properties: { watch_id: { type: 'string' }, owner_user_id: { type: 'string' }, class: { type: 'string', enum: [...wl.CLASSES] }, limit: { type: 'number', description: 'Reasons returned, 30 by default, 200 at most.' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read Decision Watch lessons' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const r = await wl.read({ watch_id: typeof args.watch_id === 'string' ? args.watch_id.trim() : undefined, owner_user_id: typeof args.owner_user_id === 'string' ? args.owner_user_id.trim() : undefined, class: typeof args.class === 'string' ? args.class : undefined, limit: Number(args.limit) || undefined });
    await mirror.logWrite({ endpoint: 'mcp:read_watch_lessons', kind: 'watch_lessons', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: `reasons=${(r.reasons as unknown[]).length}`, ms: Date.now() - t0 }).catch(() => undefined);
    return { ok: true, ...r };
  },
};

export const setWatchLesson: ToolDefinition = {
  name: 'set_watch_lesson',
  description: 'Rewrite one Decision Watch class note: why answering that class of watch helps the engine (helps) and what ignoring it costs (harms), each 20 to 800 characters. Reminders 2 and 3 and the escalation acknowledgement quote it, and Genie and North Star read it. Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) only, as requester_user_id; the old text stays in the note\'s history. Audited on engine_mcp_writes (kind watch_lessons).',
  inputSchema: { type: 'object', properties: { class: { type: 'string', enum: [...wl.CLASSES] }, helps: { type: 'string' }, harms: { type: 'string' }, requester_user_id: { type: 'string' } }, required: ['class', 'helps', 'harms', 'requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Rewrite a Decision Watch class note' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : null;
    if (deps.agent) return { ok: false, reason: 'not_on_agent_token', message: 'A person writes a class note, never an agent.' };
    const audit = await auditOpen({ tool: 'set_watch_lesson', args, access: deps.access, kind: 'watch_lessons', requester, dry_run: false });
    const r = await wl.setNote(String(args.class ?? ''), String(args.helps ?? ''), String(args.harms ?? ''), requester);
    await auditClose(audit, { outcome: r.ok ? 'applied' : 'refused', detail: r.ok ? `${r.class} ${r.changed ? 'changed' : 'unchanged'}` : r.reason });
    return { ...r, audit_id: audit };
  },
};

export const WATCH_LESSON_READ_TOOLS: ToolDefinition[] = [readWatchLessons];
export const WATCH_LESSON_WRITE_TOOLS: ToolDefinition[] = [setWatchLesson];
