/**
 * Big media over MCP (17 Dec 2026, Destiny — LOOP-1797355179007-NUX1; Jason approved the design on 15 Dec, DW-1797354599510-7AJX).
 * ../bigMedia.ts holds the rules: bytes over 25 MB and up to 500 MB live in a private bucket, Postgres stays the record.
 *
 *   read_big_media         read, both connections: one object by id, or the newest, with status and what it is linked to.
 *   big_media_from_slack   write, a person's, or Genie under limits (asset_id, loop_id, poster, shared, one copy): streams a Slack file into the bucket server-side, nobody uploads by hand.
 *   link_big_media         write, a person's, or Genie for the uploader: ties an uploaded object to its file record (caption + EV needed), then immutable.
 *   big_media_signed_link  write, a person's: a read link that lasts 5 minutes at most.
 * Every write is audited on engine_mcp_writes (kind file_assets); the signed link is refused on any agent token.
 */
import * as bm from '../bigMedia';
import { auditClose, auditOpen } from './writeTools';
import { currentAgent } from './caller';
import type { ToolDefinition } from './tools';

const str = (args: Record<string, unknown>, k: string): string => (typeof args[k] === 'string' ? (args[k] as string).trim() : '');

/** The two tools an agent (Genie) may use under limits (17 Dec 2026); the signed link stays a person's. */
const AGENT_OK = new Set(['big_media_from_slack', 'link_big_media']);

async function guarded(tool: string, args: Record<string, unknown>, deps: { access: string; agent?: string | null }, run: (byAgent: boolean) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const agent = deps.agent ?? currentAgent() ?? null;
  if (agent && !AGENT_OK.has(tool)) return { ok: false, reason: 'not_permitted', message: `${tool} is a person's tool (Destiny or Jason) and is refused on an agent token.` };
  const audit = await auditOpen({ tool, args, access: deps.access as never, kind: 'file_assets', requester: str(args, 'requester_user_id') || null, dry_run: false });
  try {
    const r = await run(Boolean(agent));
    await auditClose(audit, { outcome: 'applied', detail: JSON.stringify(r).slice(0, 400), natural_id: str(args, 'object_id') || null });
    return { ...r, audit_id: audit };
  } catch (e) {
    if (e instanceof bm.BigMediaError) {
      await auditClose(audit, { outcome: 'refused', detail: `${e.reason}: ${e.message}`.slice(0, 400) });
      return { ok: false, reason: e.reason, message: e.message, ...e.extra, audit_id: audit };
    }
    await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message.slice(0, 400) : String(e) });
    throw e;
  }
}

const who = { requester_user_id: { type: 'string', description: 'Slack id of Destiny or Jason.' } };

export const readBigMedia: ToolDefinition = {
  name: 'read_big_media',
  description: 'Big media (every photo and video, whatever its size, up to 500 MB) held in the private bucket. With object_id (MO-...) one object: status (pending, uploaded, linked, expired, rejected), size, checksum, and the file record and EV it is linked to. Without it, the newest. A video counts as proof only through its file record\'s caption and text EV, never by being here. Reads only.',
  inputSchema: { type: 'object', properties: { object_id: { type: 'string' }, status: { type: 'string' }, limit: { type: 'number' }, library: { type: 'boolean', description: 'true: stored pictures and videos with file name, type, size, channel, who posted, loop, caption and whether linked (for choosing content).' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read big media' },
  handler: async (args) => {
    const id = str(args, 'object_id');
    if (id) {
      const o = await bm.get(id);
      return o ? { ok: true, object: o } : { ok: false, reason: 'not_found', message: `No big-media object ${id}.` };
    }
    if (args.library === true) return { ok: true, configured: bm.configured(), library: await bm.library(str(args, 'status') || undefined, Number(args.limit) || 50), note: 'Every builder photo and video from Slack lands here. Stored is not approved: only linked items have the poster\'s caption and a text record. Use the poster\'s own words, never invent what a picture shows.' };
    return { ok: true, configured: bm.configured(), objects: await bm.list(str(args, 'status') || undefined, Number(args.limit) || 20) };
  },
};

export const bigMediaFromSlack: ToolDefinition = {
  name: 'big_media_from_slack',
  description: 'Stream a Slack file (F...) of any size up to 500 MB into the private bucket on the server, a part at a time, hashing as it goes, then verify size and checksum. Returns the object (MO-...). Link it to its file record with link_big_media. Destiny or Jason, or an agent for a person who posted the file: then asset_id and loop_id are required, the file must be shared in a channel, one copy per file. Over 500 MB is refused with the reason.',
  inputSchema: { type: 'object', properties: { slack_file: { type: 'string' }, asset_id: { type: 'string', description: 'Required for an agent: the file record (FA-...) of this Slack file.' }, loop_id: { type: 'string', description: 'Required for an agent: the loop the file record is on.' }, channel_id: { type: 'string' }, thread_ts: { type: 'string' }, ...who }, required: ['slack_file', 'requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Copy a Slack file into big media' },
  handler: (args, deps) => guarded('big_media_from_slack', args, deps, (by_agent) => bm.fromSlack({ slack_file: str(args, 'slack_file'), requester_user_id: str(args, 'requester_user_id'), by_agent, asset_id: str(args, 'asset_id') || undefined, loop_id: str(args, 'loop_id') || undefined })),
};

export const linkBigMedia: ToolDefinition = {
  name: 'link_big_media',
  description: 'Tie an uploaded big-media object (MO-...) to its file record (FA-...). Refused (not_proof) unless that record carries the uploader\'s own caption (20+ characters) and a mirror EV- text record. From then on the object is immutable. An agent may link only for the record\'s uploader, Destiny or Jason.',
  inputSchema: { type: 'object', properties: { object_id: { type: 'string' }, asset_id: { type: 'string' }, ...who }, required: ['object_id', 'asset_id', 'requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Link big media to its file record' },
  handler: (args, deps) => guarded('link_big_media', args, deps, (by_agent) => bm.link({ object_id: str(args, 'object_id'), asset_id: str(args, 'asset_id'), requester_user_id: str(args, 'requester_user_id'), by_agent })),
};

export const bigMediaSignedLink: ToolDefinition = {
  name: 'big_media_signed_link',
  description: 'A read link for one uploaded big-media object. It lasts 5 minutes at most and then fails. Destiny or Jason only; refused on an agent token.',
  inputSchema: { type: 'object', properties: { object_id: { type: 'string' }, ...who }, required: ['object_id', 'requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Signed link for big media' },
  handler: (args, deps) => guarded('big_media_signed_link', args, deps, () => bm.signedLink(str(args, 'object_id'))),
};

export const BIG_MEDIA_READ_TOOLS: ToolDefinition[] = [readBigMedia];
export const BIG_MEDIA_WRITE_TOOLS: ToolDefinition[] = [bigMediaFromSlack, linkBigMedia, bigMediaSignedLink];
