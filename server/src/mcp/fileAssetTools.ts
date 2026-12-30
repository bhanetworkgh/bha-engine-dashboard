/**
 * File records over MCP (7 Dec 2026, Destiny — Media / Evidence Ingestion v1, Jason in C0ASMPYQLG3 1796658701.755099).
 * ../fileAssets.ts holds the rules.
 *
 *   find_assets            read, both connections; Bays', Genie's and the Media Twin's scopes.
 *   register_asset         write; Bays' and so Genie's scope. One record per Slack file, Drive file or EV- record.
 *   register_drive_folder  write; one unlabelled record per file in a Drive folder, plants unknown.
 *   label_asset            write; the uploader's labels, or a witness's verification (never on an agent token).
 *   link_asset / unlink_asset  write; a loop added, or taken off with a reason.
 * Every write is audited on engine_mcp_writes (kind file_assets), refused and dry-run calls included, and the
 * label, link and unlink tools are intent-checked on Genie's and Bays' tokens.
 */
import * as fa from '../fileAssets';
import * as hardwarePay from '../hardwarePaySop';
import { auditClose, auditOpen } from './writeTools';
import { currentAgent } from './caller';
import type { ToolDefinition } from './tools';

const str = (args: Record<string, unknown>, k: string): string => (typeof args[k] === 'string' ? (args[k] as string).trim() : '');

const short = (a: fa.FileAsset) => ({
  asset_id: a.asset_id,
  file: a.file_name,
  media_kind: a.media_kind,
  source: `${a.source_kind}:${a.source_ref}`,
  url: a.url,
  loop_ids: a.loop_ids,
  rack_id: a.rack_id,
  plant_ids: a.plant_ids,
  captured_on: a.captured_on,
  captured_local_time: a.captured_local_time,
  captured_source: a.captured_source,
  vantage: a.vantage,
  uploader: a.uploader_name ?? a.uploader_id,
  label_status: a.label_status,
  witness_id: a.witness_id,
  note: a.note,
  caption: a.caption,
  mirror_evidence_id: a.mirror_evidence_id,
  counts_as_proof: a.counts_as_proof,
  proof_note: a.proof_note,
  test: a.test,
});

async function guarded(tool: string, args: Record<string, unknown>, deps: { access: string; agent?: string | null }, run: (agent: string | null) => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const dry = args.dry_run === true;
  const agent = deps.agent ?? currentAgent() ?? null;
  const audit = await auditOpen({ tool, args, access: deps.access as never, kind: 'file_assets', requester: str(args, 'requester_user_id') || null, dry_run: dry });
  try {
    const r = await run(agent);
    const a = (r.asset as fa.FileAsset | undefined) ?? null;
    await auditClose(audit, { outcome: dry ? 'dry_run' : 'applied', detail: String(r.message ?? '').slice(0, 400), natural_id: a?.asset_id ?? null, after: a ? short(a) : undefined });
    return { ...r, ...(a ? { asset: short(a) } : {}), audit_id: audit };
  } catch (e) {
    if (e instanceof fa.AssetError) {
      await auditClose(audit, { outcome: 'refused', detail: `${e.reason}: ${e.message}`.slice(0, 400) });
      return { ok: false, reason: e.reason, message: e.message, ...e.extra, audit_id: audit };
    }
    await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message.slice(0, 400) : String(e) });
    throw e;
  }
}

const RULES_LINE = 'A file record describes a file; the EV- text record is the proof. A picture or video counts only with a person\'s caption or a mirror EV- record. Plant ids and vantage are the uploader\'s words, never inferred.';

export const findAssets: ToolDefinition = {
  name: 'find_assets',
  description: `File records (photos, videos and documents posted for the engine), filtered by loop, rack, plant, date and vantage: "show me assets for rack X, plant A, on 7 Dec, plant closeups". All filters are optional and combine. plant_id matches files labelled with that plant; files whose plants are unknown match only plant_id "unknown". date is the capture day (YYYY-MM-DD), from the uploader, the camera or the file name (captured_source says which). proof_only keeps only files that count as proof. ${RULES_LINE} Quote a file by its asset_id; a filename date is marked "filename", never a fact about the plant. Reads only.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string' },
      rack_id: { type: 'string' },
      plant_id: { type: 'string', description: 'One letter (A, B, C, D) or "unknown".' },
      date: { type: 'string', description: 'Capture day, YYYY-MM-DD.' },
      date_from: { type: 'string' },
      date_to: { type: 'string' },
      vantage: { type: 'string', enum: [...fa.VANTAGES] },
      label_status: { type: 'string', enum: [...fa.LABEL_STATUSES] },
      media_kind: { type: 'string', enum: ['image', 'video', 'document'] },
      proof_only: { type: 'boolean' },
      asset_id: { type: 'string', description: 'One record, FA-... ; with history: true, its change history too.' },
      history: { type: 'boolean' },
      limit: { type: 'number' },
      offset: { type: 'number' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Find file records' },
  handler: async (args) => {
    try {
      const r = await fa.find(args);
      const out: Record<string, unknown> = { ...r, assets: r.assets.map(short) };
      if (args.history === true && str(args, 'asset_id')) out.history = await fa.history(str(args, 'asset_id'));
      return out;
    } catch (e) {
      if (e instanceof fa.AssetError) return { ok: false, reason: e.reason, message: e.message };
      throw e;
    }
  },
};

const common = {
  requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny, Jason or someone with a Builder Profile.' },
  dry_run: { type: 'boolean' },
};

export const registerAsset: ToolDefinition = {
  name: 'register_asset',
  description: `Register ONE file as a record: a Slack file (slack_file: F... or its link), a Drive file (drive_file: link or id) or an evidence record (evidence_id: EV-...). Exactly one. loop_ids lists the loops it belongs to (one or more, each held). uploader_id is the Slack id of the person who posted the file. One file, one record: a file already registered is refused (already_registered, naming it); add a loop with link_asset instead. Plants default to unknown. Plant ids, vantage and a caption are the uploader's words: set them only as the uploader, or with label_message_link, the link to the uploader's own Slack message saying it (labels_need_uploader otherwise). rack_id, a note and mirror_evidence_id (an EV- record holding the file's text) anyone may set. The capture date comes from captured_on/captured_at if stated, else the camera's own metadata, else the file name. The file itself is never changed. ${RULES_LINE} dry_run checks everything and writes nothing.`,
  inputSchema: {
    type: 'object',
    properties: {
      slack_file: { type: 'string' },
      drive_file: { type: 'string' },
      evidence_id: { type: 'string' },
      loop_ids: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      uploader_id: { type: 'string' },
      rack_id: { type: 'string' },
      plant_ids: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      vantage: { type: 'string', enum: [...fa.VANTAGES] },
      captured_on: { type: 'string', description: 'YYYY-MM-DD, as the uploader stated it.' },
      captured_at: { type: 'string', description: 'ISO time with its zone, as the uploader stated it.' },
      note: { type: 'string' },
      caption: { type: 'string', description: `What the file shows, in the uploader's words, ${fa.RULE.caption_min}+ characters.` },
      mirror_evidence_id: { type: 'string' },
      label_message_link: { type: 'string', description: 'The uploader\'s own Slack message giving the labels.' },
      slack_channel: { type: 'string' },
      slack_ts: { type: 'string' },
      test: { type: 'boolean' },
      ...common,
    },
    required: ['loop_ids', 'uploader_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Register a file record' },
  handler: (args, deps) => guarded('register_asset', args, deps, (agent) => fa.register(args as unknown as fa.RegisterInput, { via: 'mcp:register_asset', agent, dry_run: args.dry_run === true })),
};

export const registerDriveFolder: ToolDefinition = {
  name: 'register_drive_folder',
  description: `Register every file in a Drive folder as its own record, unlabelled, plants unknown, dated from the camera's own metadata or the file name (captured_source says which). The folder is a container, not a record. Files already registered are listed, not registered twice; folders inside are skipped and named. Say only what the listing shows: that files exist, their names and how many. Labels come later from the uploader (label_asset). ${RULES_LINE} dry_run lists what would be registered.`,
  inputSchema: {
    type: 'object',
    properties: {
      folder: { type: 'string', description: 'A Drive folder link or id.' },
      loop_ids: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      uploader_id: { type: 'string', description: 'Slack id of the person who shared the folder.' },
      rack_id: { type: 'string' },
      note: { type: 'string' },
      test: { type: 'boolean' },
      ...common,
    },
    required: ['folder', 'loop_ids', 'uploader_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Register the files in a Drive folder' },
  handler: (args, deps) =>
    guarded('register_drive_folder', args, deps, async (agent) => {
      const r = await fa.registerDriveFolder(args as never, { via: 'mcp:register_drive_folder', agent, dry_run: args.dry_run === true });
      return { ...r, registered: r.registered.map(short) };
    }),
};

export const labelAsset: ToolDefinition = {
  name: 'label_asset',
  description: `Change one file record's labels, never the file. plant_ids, vantage and caption are the uploader's words: set them as the uploader, or with label_message_link to the uploader's own Slack message saying it; that makes the record labelled_by_uploader. rack_id, captured_on/captured_at, note and mirror_evidence_id anyone may correct. verify: true is a second person who saw the rack confirming the uploader's labels (verified_by_witness): never the uploader, never through an agent. Changing labels after a verification takes it back to labelled_by_uploader. Every change is a line in the record's history, which is never edited. reason says why.`,
  inputSchema: {
    type: 'object',
    properties: {
      asset_id: { type: 'string' },
      rack_id: { type: 'string' },
      plant_ids: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      vantage: { type: 'string', enum: [...fa.VANTAGES] },
      captured_on: { type: 'string' },
      captured_at: { type: 'string' },
      note: { type: 'string' },
      caption: { type: 'string' },
      mirror_evidence_id: { type: 'string' },
      label_message_link: { type: 'string' },
      verify: { type: 'boolean' },
      reason: { type: 'string' },
      ...common,
    },
    required: ['asset_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Label a file record' },
  handler: (args, deps) => guarded('label_asset', args, deps, (agent) => fa.label(args as unknown as fa.LabelInput, { via: 'mcp:label_asset', agent, dry_run: args.dry_run === true })),
};

const linkSchema = (unlink: boolean) => ({
  type: 'object' as const,
  properties: {
    asset_id: { type: 'string' },
    loop_id: { type: 'string' },
    reason: { type: 'string', description: unlink ? `Why it comes off, ${fa.RULE.reason_min}+ characters.` : 'Optional.' },
    ...common,
  },
  required: unlink ? ['asset_id', 'loop_id', 'reason', 'requester_user_id'] : ['asset_id', 'loop_id', 'requester_user_id'],
  additionalProperties: false,
});

export const linkAsset: ToolDefinition = {
  name: 'link_asset',
  description: 'Add one loop to a file record\'s loops, so one file sits on several loops (e.g. the 30 Nov PDF on L4WA and G3VH). The loop must be held. Nothing is re-bound: the file keeps every loop it had. A history line is kept.',
  inputSchema: linkSchema(false),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Add a loop to a file record' },
  handler: (args, deps) => guarded('link_asset', args, deps, (agent) => fa.relink(args as never, 'link', { via: 'mcp:link_asset', agent, dry_run: args.dry_run === true })),
};

export const unlinkAsset: ToolDefinition = {
  name: 'unlink_asset',
  description: `Take one loop off a file record, with a reason (${fa.RULE.reason_min}+ characters). A file always keeps at least one loop (last_loop). A history line is kept.`,
  inputSchema: linkSchema(true),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Take a loop off a file record' },
  handler: (args, deps) => guarded('unlink_asset', args, deps, (agent) => fa.relink(args as never, 'unlink', { via: 'mcp:unlink_asset', agent, dry_run: args.dry_run === true })),
};

/**
 * attach_loop_proof (9 Dec 2026, Destiny — SOP 3e688a7e, Loop-Scoped Media Ingestion for Proof; Jason in
 * C0ASMPYQLG3 1796738518.750439 after 97UU): hardwarePaySop.attachProof does the work.
 */
export const attachLoopProof: ToolDefinition = {
  name: 'attach_loop_proof',
  description: `Attach a loop's proof files (photos and videos posted in Slack) as file records on the loop, so the loop can be closed and hardware pay run without anyone pointing at a thread. Reads the loop's Source Link, its Proof Thread, the threads of files already on it and any threads you pass; each photo or video its executor or owner posted there becomes a record on the loop, captioned with the poster's own words (the message it came in, else their message in that thread naming the loop) and labelled from that message. With describe (default true) a vision or video model's description goes in the record's note, marked not proof. A file already registered is linked to the loop. A file posted with no words of the builder's is attached unlabelled and does not count until captioned. ${RULES_LINE} dry_run lists what would be attached and asks no model. It does not attach a saved evidence record: to name an EV- as a loop's proof, call update_record with proof_id.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'LOOP-...' },
      threads: { type: 'array', items: { type: 'string' }, description: 'Slack thread links where proof was posted, beside the loop\'s own.' },
      describe: { type: 'boolean', description: 'Put a model\'s description of each picture or video in its note. Default true.' },
      ...common,
    },
    required: ['loop_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: "Attach a loop's proof files" },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const agent = deps.agent ?? currentAgent() ?? null;
    const audit = await auditOpen({ tool: 'attach_loop_proof', args, access: deps.access as never, kind: 'file_assets', requester: str(args, 'requester_user_id') || null, dry_run: dry });
    try {
      const r = (await hardwarePay.attachProof({ loop_id: str(args, 'loop_id'), threads: Array.isArray(args.threads) ? args.threads.map(String) : [], requester_user_id: str(args, 'requester_user_id'), describe: args.describe !== false, dry_run: dry, agent })) as Record<string, unknown>;
      await auditClose(audit, { outcome: r.ok === false ? 'refused' : dry ? 'dry_run' : 'applied', detail: r.ok === false ? String(r.message) : `${r.found} found: ${r.attached} attached, ${r.linked} linked, ${r.already_on_loop} already on it, ${r.refused} refused`, natural_id: str(args, 'loop_id') || null });
      return { ...r, audit_id: audit };
    } catch (e) {
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message.slice(0, 400) : String(e) });
      throw e;
    }
  },
};

export const FILE_ASSET_READ_TOOLS: ToolDefinition[] = [findAssets];
export const FILE_ASSET_WRITE_TOOLS: ToolDefinition[] = [registerAsset, registerDriveFolder, labelAsset, linkAsset, unlinkAsset, attachLoopProof];
