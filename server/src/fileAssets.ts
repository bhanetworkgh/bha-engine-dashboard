/**
 * File records: Media / Evidence Ingestion v1 (7 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796658701.755099;
 * build gate BG-1796664542787-SWEM). A photo, video or document file posted for the engine, described once.
 * Migration 232, `engine_file_assets` and `engine_file_asset_history`.
 *
 * The rules Jason accepted:
 *   - One record per file, keyed by its Slack file id, Drive file id or EV- record. The same file twice is refused.
 *   - loop_ids is a list, so one file sits on several loops; a loop is added or taken off by name, never re-bound.
 *     Taking one off needs a reason, and a file always keeps at least one loop.
 *   - rack_id, plant_ids (A, B, ... or unknown), captured date and where it came from (stated, camera, filename),
 *     vantage, uploader, a note, and label_status: unlabelled, labelled_by_uploader, verified_by_witness.
 *   - Plants and vantage are labels, set only by the person who posted the file (or relayed from their own message,
 *     named by link). Nothing infers them. A witness who is not the uploader may verify a labelled file.
 *   - Every change is a line in the history, which can only be added to (a trigger refuses an edit or a delete).
 *     A record is never deleted, and the file it points to is never changed: an EV- record stays exactly as it was.
 *   - The text is the proof: a picture or a video counts as proof only with a caption written by a person, or a
 *     mirror EV- record holding its text. A file record is a descriptor; the EV- text record is canonical.
 *   - A Drive folder is a container, not a file: registering one makes one unlabelled record per file inside it,
 *     plants unknown, dated from the camera's own metadata or the file name.
 */
import { query, withTransaction } from './pg';
import { changed } from './events';
import * as ev from './evidence';
import * as google from './google';
import * as slack from './slack';

export const DESTINY = 'U0AEW3TBYH1';
export const JASON = 'U0A9V97949F';

export const SOURCE_KINDS = ['slack_file', 'drive_file', 'evidence'] as const;
export const VANTAGES = ['rack_overview', 'plant_closeup', 'wiring', 'sensor_location', 'fruit_or_disease', 'other'] as const;
export const LABEL_STATUSES = ['unlabelled', 'labelled_by_uploader', 'verified_by_witness'] as const;
export const CAPTURED_SOURCES = ['stated', 'camera', 'filename', 'unknown'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export type Vantage = (typeof VANTAGES)[number];
export type LabelStatus = (typeof LABEL_STATUSES)[number];
export type CapturedSource = (typeof CAPTURED_SOURCES)[number];
export type MediaKind = 'image' | 'video' | 'document';

export const RULE = {
  caption_min: 20,
  caption_max: 4000,
  note_max: 1000,
  reason_min: 8,
  rack_max: 60,
  plants_max: 26,
  folder_max: 200,
  find_default: 50,
  find_max: 200,
};

export const RULES = [
  'A file record describes a file; it is not the proof. The text is the proof: the EV- record holding the text, or the caption a person wrote.',
  'A picture or a video counts as proof only with a caption written by a person, or a mirror EV- record holding its text (counts_as_proof).',
  'Plant ids and vantage are what the uploader said. Quote them as theirs; never infer which plant a photo shows.',
  'From a folder listing: that a file exists, its name and how many. From a file name: a date at most, marked filename. Nothing else.',
  'The original file is never changed. A placeholder in a document is fixed by its owner saving a new version.',
];

export class AssetError extends Error {
  constructor(public reason: string, message: string, public status = 422, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export interface FileAsset {
  asset_id: string;
  source_kind: SourceKind;
  source_ref: string;
  file_name: string | null;
  content_type: string | null;
  media_kind: MediaKind;
  url: string | null;
  slack_channel: string | null;
  slack_ts: string | null;
  drive_folder_id: string | null;
  loop_ids: string[];
  rack_id: string | null;
  plant_ids: string[];
  captured_on: string | null;
  captured_at: string | null;
  captured_local_time: string | null;
  captured_source: CapturedSource;
  vantage: Vantage | null;
  uploader_id: string;
  uploader_name: string | null;
  note: string | null;
  caption: string | null;
  mirror_evidence_id: string | null;
  label_status: LabelStatus;
  labelled_by: string | null;
  label_message_link: string | null;
  witness_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  test: boolean;
  counts_as_proof: boolean;
  proof_note: string;
}

/* --------------------------------------------------------------------------------------------- pure */

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : '');
export const slackId = (v: unknown): string => clean(v, 40).replace(/^<@?([A-Z0-9]+)(\|[^>]*)?>$/, '$1');
const isSlackUser = (s: string) => /^[UW][A-Z0-9]{6,}$/.test(s);
export const LOOP_ID = /^LOOP-\d{10,}-[A-Z0-9]{4}$/;
export const ASSET_ID = /^FA-\d{10,}-[A-Z0-9]{4}$/;

/** The date a camera wrote into a file name: IMG_20261207_210059_300.jpg, PXL_20261207_..., VID-20261207-WA0001. Pure. */
export function dateFromFilename(name: string | null | undefined): { on: string; local_time: string | null } | null {
  const n = String(name ?? '');
  const m = n.match(/(?:^|[^0-9])(20\d{2})[-_]?(\d{2})[-_]?(\d{2})(?:[_\-T ](\d{2})[-_:.]?(\d{2})[-_:.]?(\d{2}))?(?![0-9])/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const mm = Number(mo);
  const dd = Number(d);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const on = `${y}-${mo}-${d}`;
  if (Number.isNaN(Date.parse(`${on}T00:00:00Z`)) || new Date(`${on}T00:00:00Z`).getUTCDate() !== dd) return null;
  const time = h && Number(h) < 24 && Number(mi) < 60 && Number(s) < 60 ? `${h}:${mi}:${s}` : null;
  return { on, local_time: time };
}

/** Drive's camera time, "2026:12:07 21:00:59". Pure. */
export function dateFromCamera(raw: string | null | undefined): { on: string; local_time: string | null } | null {
  const m = String(raw ?? '').match(/^(20\d{2})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/);
  if (!m) return null;
  return { on: `${m[1]}-${m[2]}-${m[3]}`, local_time: m[4] ? `${m[4]}:${m[5]}:${m[6]}` : null };
}

/** Plant ids: "unknown" alone, or single letters A to Z. Pure. */
export function normPlants(raw: unknown): string[] {
  if (raw == null || raw === '') return ['unknown'];
  const list = Array.isArray(raw) ? raw : String(raw).replace(/plant[\s_-]*/gi, '').split(/[\s,;]+/);
  const out = new Set<string>();
  for (const p of list) {
    const v = String(p ?? '').trim();
    if (!v) continue;
    if (/^unknown$/i.test(v)) {
      out.add('unknown');
      continue;
    }
    const x = v.replace(/^plant[\s_-]*/i, '').toUpperCase();
    if (!/^[A-Z]$/.test(x)) throw new AssetError('bad_plant_id', `A plant id is one letter (A, B, C, D ...) or "unknown"; "${v}" is neither.`);
    out.add(x);
  }
  if (!out.size) return ['unknown'];
  if (out.has('unknown') && out.size > 1) throw new AssetError('bad_plant_id', 'A file is either "unknown" or names its plants; not both.');
  if (out.size > RULE.plants_max) throw new AssetError('bad_plant_id', `At most ${RULE.plants_max} plants.`);
  return [...out].sort();
}

export function normVantage(raw: unknown): Vantage | null {
  if (raw == null || raw === '') return null;
  const v = String(raw).trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/^plant_close_up$/, 'plant_closeup').replace(/^fruit_disease$/, 'fruit_or_disease');
  if (!(VANTAGES as readonly string[]).includes(v)) throw new AssetError('bad_vantage', `vantage is one of ${VANTAGES.join(', ')}; "${String(raw)}" is not.`);
  return v as Vantage;
}

export function normLoops(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,;]+/) : [];
  const out = new Set<string>();
  for (const l of list) {
    const v = String(l ?? '').trim();
    if (!v) continue;
    if (!LOOP_ID.test(v)) throw new AssetError('bad_loop_id', `"${v}" is not a loop id (LOOP-<ms>-<4>).`);
    out.add(v);
  }
  return [...out];
}

export function mediaKindOf(contentType: string | null, fileName: string | null, sourceKind: SourceKind): MediaKind {
  if (sourceKind === 'evidence') return ev.mediaKind(contentType ?? '', fileName ?? '') ?? 'document';
  return ev.mediaKind(contentType ?? '', fileName ?? '') ?? 'document';
}

/**
 * Whether a file counts as proof on its own (Jason, 7 Dec: "images/video never counted without a text caption or
 * mirror"). A picture or video needs a person's caption or a mirror EV- record; a document counts only as an EV-
 * record (its text is held) or with a mirror. Pure.
 */
export function countsAsProof(a: { media_kind: MediaKind; source_kind: SourceKind; caption: string | null; mirror_evidence_id: string | null }): { counts: boolean; why: string } {
  if (a.mirror_evidence_id) return { counts: true, why: `Its text is held in ${a.mirror_evidence_id}.` };
  if (a.media_kind === 'document') {
    return a.source_kind === 'evidence'
      ? { counts: true, why: 'It is an evidence record; its text is held.' }
      : { counts: false, why: 'A document counts once its text is saved as an evidence record (mirror_evidence_id).' };
  }
  if ((a.caption ?? '').trim().length >= RULE.caption_min) return { counts: true, why: 'A person wrote what it shows (caption).' };
  return { counts: false, why: `A ${a.media_kind} counts as proof only with a caption written by a person (${RULE.caption_min}+ characters) or a mirror evidence record. It stays context until then.` };
}

/** A Slack file id from a link or an id. A Drive file or folder id from a link or an id. Pure. */
export function slackFileId(raw: string): string | null {
  const s = raw.trim();
  if (/^F[A-Z0-9]{6,}$/.test(s)) return s;
  const m = s.match(/\/(F[A-Z0-9]{6,})(?:[/?]|$)/) || s.match(/files\/[A-Z0-9]+\/(F[A-Z0-9]{6,})/);
  return m ? m[1] : null;
}
export function driveId(raw: string): string | null {
  const s = raw.trim();
  const m = s.match(/\/(?:file\/d|folders|document\/d|d)\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{15,}$/.test(s) ? s : null;
}

function newId(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 4; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `FA-${Date.now()}-${s}`;
}

/* --------------------------------------------------------------------------------------------- people and loops */

async function personName(id: string): Promise<string | null> {
  if (id === DESTINY) return 'Destiny Arupi';
  if (id === JASON) return 'Jason Bays';
  const r = await query<{ name: string | null }>(`SELECT fields->>'name' AS name FROM engine_builder_profiles WHERE natural_id = $1 ORDER BY id DESC LIMIT 1`, [id]).catch(() => ({ rows: [] as Array<{ name: string | null }> }));
  return r.rows[0]?.name ?? null;
}

export async function mustBePerson(id: string, role: string): Promise<string> {
  if (!isSlackUser(id)) throw new AssetError(`${role}_required`, `${role} must be a Slack user id (U...).`);
  const name = await personName(id);
  if (id !== DESTINY && id !== JASON && !name) throw new AssetError('not_permitted', `Only Destiny, Jason or someone with a Builder Profile may be the ${role}; ${id} has none.`, 403);
  return name ?? id;
}

async function heldLoops(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const r = await query<{ natural_id: string }>(`SELECT DISTINCT natural_id FROM engine_loops WHERE natural_id = ANY($1::text[])`, [ids]);
  const held = new Set(r.rows.map((x) => x.natural_id));
  const missing = ids.filter((i) => !held.has(i));
  if (missing.length) throw new AssetError('unknown_loop', `No loop is held with id ${missing.join(', ')}. A file is linked only to a loop that exists.`, 404, { missing });
}

/* --------------------------------------------------------------------------------------------- rows */

const COLS = `asset_id, source_kind, source_ref, file_name, content_type, media_kind, url, slack_channel, slack_ts, drive_folder_id,
  loop_ids, rack_id, plant_ids, captured_on, captured_at, captured_local_time, captured_source, vantage, uploader_id, uploader_name,
  note, caption, mirror_evidence_id, label_status, labelled_by, label_message_link, witness_id, created_by, created_at, updated_at, test`;

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);
const dayOf = (v: unknown): string | null => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.slice(0, 10) : null);

function mapRow(r: Record<string, unknown>): FileAsset {
  const base = {
    asset_id: r.asset_id as string,
    source_kind: r.source_kind as SourceKind,
    source_ref: r.source_ref as string,
    file_name: (r.file_name as string) ?? null,
    content_type: (r.content_type as string) ?? null,
    media_kind: r.media_kind as MediaKind,
    url: (r.url as string) ?? null,
    slack_channel: (r.slack_channel as string) ?? null,
    slack_ts: (r.slack_ts as string) ?? null,
    drive_folder_id: (r.drive_folder_id as string) ?? null,
    loop_ids: (r.loop_ids as string[]) ?? [],
    rack_id: (r.rack_id as string) ?? null,
    plant_ids: (r.plant_ids as string[]) ?? ['unknown'],
    captured_on: dayOf(r.captured_on),
    captured_at: iso(r.captured_at),
    captured_local_time: (r.captured_local_time as string) ?? null,
    captured_source: (r.captured_source as CapturedSource) ?? 'unknown',
    vantage: (r.vantage as Vantage) ?? null,
    uploader_id: r.uploader_id as string,
    uploader_name: (r.uploader_name as string) ?? null,
    note: (r.note as string) ?? null,
    caption: (r.caption as string) ?? null,
    mirror_evidence_id: (r.mirror_evidence_id as string) ?? null,
    label_status: r.label_status as LabelStatus,
    labelled_by: (r.labelled_by as string) ?? null,
    label_message_link: (r.label_message_link as string) ?? null,
    witness_id: (r.witness_id as string) ?? null,
    created_by: r.created_by as string,
    created_at: iso(r.created_at) as string,
    updated_at: iso(r.updated_at) as string,
    test: r.test === true,
  };
  const p = countsAsProof(base);
  return { ...base, counts_as_proof: p.counts, proof_note: p.why };
}

/** The fields a history line keeps, as they stood. */
const snapshot = (a: FileAsset | null) =>
  a && {
    loop_ids: a.loop_ids,
    rack_id: a.rack_id,
    plant_ids: a.plant_ids,
    captured_on: a.captured_on,
    captured_at: a.captured_at,
    captured_source: a.captured_source,
    vantage: a.vantage,
    note: a.note,
    caption: a.caption,
    mirror_evidence_id: a.mirror_evidence_id,
    label_status: a.label_status,
    labelled_by: a.labelled_by,
    label_message_link: a.label_message_link,
    witness_id: a.witness_id,
  };

function changedKeys(before: Record<string, unknown> | null, after: Record<string, unknown> | null): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((k) => JSON.stringify((before ?? {})[k] ?? null) !== JSON.stringify((after ?? {})[k] ?? null)).sort();
}

type Db = { query: typeof query };

export async function writeHistory(db: Db, asset_id: string, op: string, before: FileAsset | null, after: FileAsset | null, actor: string, via: string, reason: string | null) {
  const b = snapshot(before);
  const a = snapshot(after);
  await db.query(
    `INSERT INTO engine_file_asset_history (asset_id, op, before, after, changed_keys, reason, actor, via) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::text[], $6, $7, $8)`,
    [asset_id, op, b ? JSON.stringify(b) : null, a ? JSON.stringify(a) : null, changedKeys(b, a), reason, actor, via],
  );
}

export async function get(assetId: string): Promise<FileAsset | null> {
  const r = await query(`SELECT ${COLS} FROM engine_file_assets WHERE asset_id = $1`, [assetId]);
  return r.rows[0] ? mapRow(r.rows[0]) : null;
}

export async function history(assetId: string): Promise<Array<Record<string, unknown>>> {
  const r = await query(`SELECT id, op, before, after, changed_keys, reason, actor, via, at FROM engine_file_asset_history WHERE asset_id = $1 ORDER BY id`, [assetId]);
  return r.rows.map((x) => ({ ...x, at: iso(x.at) }));
}

/* --------------------------------------------------------------------------------------------- the source */

export interface SourceInfo {
  file_name: string | null;
  content_type: string | null;
  url: string | null;
  camera_time: string | null;
  created_time: string | null;
  slack_channel?: string | null;
  slack_ts?: string | null;
}

/** What the file is, read from where it lives. Injectable so the tests need no Slack or Google. */
export type Describe = (kind: SourceKind, ref: string) => Promise<SourceInfo>;

export const describeSource: Describe = async (kind, ref) => {
  if (kind === 'evidence') {
    const r = await ev.get(ref);
    if (!r) throw new AssetError('evidence_not_found', `No evidence record ${ref} is held.`, 404);
    return { file_name: r.file_name, content_type: r.content_type, url: ev.pageUrl(r.evidence_id), camera_time: null, created_time: r.written_at ?? r.saved_at };
  }
  if (kind === 'drive_file') {
    if (!google.googleConfigured()) throw new AssetError('not_configured', 'No Google credential is set on this server, so the Drive file cannot be read.', 503);
    const m = await google.fileInfo(ref).catch((e: unknown) => {
      throw new AssetError('drive_unreadable', `Drive would not describe file ${ref}: ${e instanceof Error ? e.message : String(e)}`, 404);
    });
    if (m.mimeType === 'application/vnd.google-apps.folder') throw new AssetError('is_a_folder', 'That is a Drive folder: a folder is a container, not a file. Use register_drive_folder.');
    return { file_name: m.name, content_type: m.mimeType, url: m.webViewLink, camera_time: m.cameraTime, created_time: m.createdTime };
  }
  if (!slack.slackConfigured()) throw new AssetError('not_configured', `${slack.SLACK_TOKEN_VAR} is not set on this server, so the Slack file cannot be read.`, 503);
  const r = await slack.botCall('files.info', { file: ref }, 'form');
  if (!r.ok || !r.file || typeof r.file !== 'object') throw new AssetError('slack_file_unreadable', `Slack would not describe file ${ref}: ${String(r.error ?? 'unknown')}.`, 404);
  const f = r.file as Record<string, unknown>;
  const shares = (f.shares ?? {}) as Record<string, Record<string, Array<{ ts?: string }>>>;
  let channel: string | null = null;
  let ts: string | null = null;
  for (const scope of Object.values(shares)) {
    for (const [ch, list] of Object.entries(scope ?? {})) {
      if (!channel && list?.[0]?.ts) {
        channel = ch;
        ts = list[0].ts ?? null;
      }
    }
  }
  return {
    file_name: typeof f.name === 'string' ? f.name : null,
    content_type: typeof f.mimetype === 'string' ? f.mimetype : null,
    url: typeof f.permalink === 'string' ? f.permalink : null,
    camera_time: null,
    created_time: typeof f.created === 'number' ? new Date(f.created * 1000).toISOString() : null,
    slack_channel: channel,
    slack_ts: ts,
  };
};

/* --------------------------------------------------------------------------------------------- register */

export interface RegisterInput {
  source_kind?: unknown;
  source_ref?: unknown;
  slack_file?: unknown;
  drive_file?: unknown;
  evidence_id?: unknown;
  loop_ids: unknown;
  rack_id?: unknown;
  plant_ids?: unknown;
  vantage?: unknown;
  captured_on?: unknown;
  captured_at?: unknown;
  note?: unknown;
  caption?: unknown;
  mirror_evidence_id?: unknown;
  uploader_id: unknown;
  requester_user_id: unknown;
  label_message_link?: unknown;
  slack_channel?: unknown;
  slack_ts?: unknown;
  drive_folder_id?: unknown;
  test?: unknown;
}

export interface WriteOpts {
  via: string;
  /** The agent whose token made the call; an agent labels only by relaying the uploader's message. */
  agent?: string | null;
  dry_run?: boolean;
  describe?: Describe;
}

function resolveSource(i: RegisterInput): { kind: SourceKind; ref: string } {
  const sk = clean(i.source_kind, 20);
  const sr = clean(i.source_ref, 400);
  const sf = clean(i.slack_file, 400);
  const df = clean(i.drive_file, 400);
  const ei = clean(i.evidence_id, 60);
  const given = [sf && 'slack_file', df && 'drive_file', ei && 'evidence', sk && sr && 'source'].filter(Boolean);
  if (given.length !== 1) throw new AssetError('source_required', 'Name exactly one file: slack_file (F... or its link), drive_file (a Drive file link or id) or evidence_id (EV-...).');
  if (sf || sk === 'slack_file') {
    const id = slackFileId(sf || sr);
    if (!id) throw new AssetError('bad_source', 'slack_file is a Slack file id (F...) or a link to the file.');
    return { kind: 'slack_file', ref: id };
  }
  if (df || sk === 'drive_file') {
    const id = driveId(df || sr);
    if (!id) throw new AssetError('bad_source', 'drive_file is a Drive file link or id.');
    return { kind: 'drive_file', ref: id };
  }
  const e = ei || sr;
  if (!ev.EV_ID.test(e)) throw new AssetError('bad_source', 'evidence_id is EV-<ms>-<4>.');
  return { kind: 'evidence', ref: e };
}

const slackLink = (s: string) => /^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[CDG][A-Z0-9]+\/p\d{16}/.test(s);

/**
 * Who set the labels, and the status that gives. The uploader labels their own file; anyone else (an agent
 * included) only relays it, with a link to the uploader's own message saying it. Pure.
 */
export function labelStatusFor(a: { requester: string; uploader: string; agent: string | null; message_link: string | null; labelling: boolean }): { status: LabelStatus | null; labelled_by: string | null } {
  if (!a.labelling) return { status: null, labelled_by: null };
  if (a.message_link && slackLink(a.message_link)) return { status: 'labelled_by_uploader', labelled_by: a.uploader };
  if (!a.agent && a.requester === a.uploader) return { status: 'labelled_by_uploader', labelled_by: a.uploader };
  throw new AssetError(
    'labels_need_uploader',
    'Plant ids, vantage and a caption are the uploader\'s words. Set them as the uploader, or pass label_message_link: the link to the uploader\'s own Slack message saying it. Nothing is inferred.',
  );
}

function captionOf(raw: unknown): string | null {
  const c = clean(raw, RULE.caption_max + 1);
  if (!c) return null;
  if (c.length < RULE.caption_min) throw new AssetError('caption_too_short', `A caption says what the file shows in at least ${RULE.caption_min} characters.`);
  if (c.length > RULE.caption_max) throw new AssetError('caption_too_long', `A caption is ${RULE.caption_max} characters at most.`);
  return c;
}

async function mirrorOf(raw: unknown): Promise<string | null> {
  const m = clean(raw, 60);
  if (!m) return null;
  if (!ev.EV_ID.test(m)) throw new AssetError('bad_mirror', 'mirror_evidence_id is an EV- id.');
  const r = await ev.get(m);
  if (!r) throw new AssetError('mirror_not_found', `No evidence record ${m} is held.`, 404);
  return m;
}

function capturedOf(i: { captured_on?: unknown; captured_at?: unknown }): { on: string | null; at: string | null } {
  const at = clean(i.captured_at, 40);
  const on = clean(i.captured_on, 20);
  if (at) {
    if (!/[zZ]|[+-]\d{2}:?\d{2}$/.test(at) || Number.isNaN(Date.parse(at))) throw new AssetError('bad_captured_at', 'captured_at is an ISO time with its zone, e.g. 2026-12-07T15:30:00Z.');
    return { on: new Date(at).toISOString().slice(0, 10), at: new Date(at).toISOString() };
  }
  if (on) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(on) || Number.isNaN(Date.parse(`${on}T00:00:00Z`))) throw new AssetError('bad_captured_on', 'captured_on is YYYY-MM-DD.');
    return { on, at: null };
  }
  return { on: null, at: null };
}

export async function register(i: RegisterInput, opts: WriteOpts): Promise<{ ok: true; written: boolean; asset: FileAsset; message: string }> {
  const requester = slackId(i.requester_user_id);
  await mustBePerson(requester, 'requester');
  const uploader = slackId(i.uploader_id);
  const uploaderName = await mustBePerson(uploader, 'uploader');
  const src = resolveSource(i);
  const loops = normLoops(i.loop_ids);
  if (!loops.length) throw new AssetError('loop_required', 'A file belongs to at least one loop: give loop_ids.');
  await heldLoops(loops);

  const held = await query<{ asset_id: string }>(`SELECT asset_id FROM engine_file_assets WHERE source_kind = $1 AND source_ref = $2`, [src.kind, src.ref]);
  if (held.rows[0]) throw new AssetError('already_registered', `That file already has a record, ${held.rows[0].asset_id}. One file, one record: add a loop with link_asset or change labels with label_asset.`, 409, { asset_id: held.rows[0].asset_id });

  const plants = normPlants(i.plant_ids);
  const vantage = normVantage(i.vantage);
  const caption = captionOf(i.caption);
  const link = clean(i.label_message_link, 300) || null;
  const labelling = plants[0] !== 'unknown' || !!vantage || !!caption;
  const lab = labelStatusFor({ requester, uploader, agent: opts.agent ?? null, message_link: link, labelling });
  const mirror = await mirrorOf(i.mirror_evidence_id);
  const rack = clean(i.rack_id, RULE.rack_max) || null;
  const note = clean(i.note, RULE.note_max) || null;

  const info = await (opts.describe ?? describeSource)(src.kind, src.ref);
  let captured = capturedOf(i);
  let capturedSource: CapturedSource = captured.on ? 'stated' : 'unknown';
  let localTime: string | null = null;
  if (!captured.on) {
    const cam = dateFromCamera(info.camera_time);
    const fn = dateFromFilename(info.file_name);
    if (cam) {
      captured = { on: cam.on, at: null };
      localTime = cam.local_time;
      capturedSource = 'camera';
    } else if (fn) {
      captured = { on: fn.on, at: null };
      localTime = fn.local_time;
      capturedSource = 'filename';
    }
  }
  const media = mediaKindOf(info.content_type, info.file_name, src.kind);
  const row: FileAsset = mapRow({
    asset_id: newId(),
    source_kind: src.kind,
    source_ref: src.ref,
    file_name: info.file_name,
    content_type: info.content_type,
    media_kind: media,
    url: info.url,
    slack_channel: clean(i.slack_channel, 20) || info.slack_channel || null,
    slack_ts: clean(i.slack_ts, 30) || info.slack_ts || null,
    drive_folder_id: clean(i.drive_folder_id, 80) || null,
    loop_ids: loops,
    rack_id: rack,
    plant_ids: plants,
    captured_on: captured.on,
    captured_at: captured.at,
    captured_local_time: localTime,
    captured_source: capturedSource,
    vantage,
    uploader_id: uploader,
    uploader_name: uploaderName,
    note,
    caption,
    mirror_evidence_id: mirror,
    label_status: lab.status ?? 'unlabelled',
    labelled_by: lab.labelled_by,
    label_message_link: lab.status ? link : null,
    witness_id: null,
    created_by: requester,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    test: i.test === true,
  });
  if (opts.dry_run) return { ok: true, written: false, asset: row, message: `Would register ${row.file_name ?? src.ref} as ${row.asset_id} on ${loops.join(', ')}. Nothing was written.` };

  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO engine_file_assets (asset_id, source_kind, source_ref, file_name, content_type, media_kind, url, slack_channel, slack_ts, drive_folder_id,
         loop_ids, rack_id, plant_ids, captured_on, captured_at, captured_local_time, captured_source, vantage, uploader_id, uploader_name,
         note, caption, mirror_evidence_id, label_status, labelled_by, label_message_link, created_by, test)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text[],$12,$13::text[],$14::date,$15::timestamptz,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
      [row.asset_id, row.source_kind, row.source_ref, row.file_name, row.content_type, row.media_kind, row.url, row.slack_channel, row.slack_ts, row.drive_folder_id,
        row.loop_ids, row.rack_id, row.plant_ids, row.captured_on, row.captured_at, row.captured_local_time, row.captured_source, row.vantage, row.uploader_id, row.uploader_name,
        row.note, row.caption, row.mirror_evidence_id, row.label_status, row.labelled_by, row.label_message_link, row.created_by, row.test],
    );
    await writeHistory(db, row.asset_id, 'create', null, row, requester, opts.via, null);
    changed('file_assets', row.asset_id, db);
  });
  const saved = (await get(row.asset_id)) as FileAsset;
  return { ok: true, written: true, asset: saved, message: `Registered ${saved.file_name ?? src.ref} as ${saved.asset_id} on ${loops.join(', ')}, ${saved.label_status}.` };
}

/* --------------------------------------------------------------------------------------------- label */

export interface LabelInput {
  asset_id: unknown;
  requester_user_id: unknown;
  rack_id?: unknown;
  plant_ids?: unknown;
  vantage?: unknown;
  captured_on?: unknown;
  captured_at?: unknown;
  note?: unknown;
  caption?: unknown;
  mirror_evidence_id?: unknown;
  label_message_link?: unknown;
  /** The requester saw the rack and confirms the uploader's labels. */
  verify?: unknown;
  reason?: unknown;
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k) && (o as Record<string, unknown>)[k] !== undefined;

export async function label(i: LabelInput, opts: WriteOpts): Promise<{ ok: true; written: boolean; asset: FileAsset; changed: string[]; message: string }> {
  const id = clean(i.asset_id, 40);
  if (!ASSET_ID.test(id)) throw new AssetError('bad_asset_id', 'asset_id is FA-<ms>-<4>.');
  const requester = slackId(i.requester_user_id);
  await mustBePerson(requester, 'requester');
  const before = await get(id);
  if (!before) throw new AssetError('not_found', `No file record ${id} is held.`, 404);
  const next: FileAsset = { ...before };
  const reason = clean(i.reason, 500) || null;

  if (i.verify === true) {
    if (opts.agent) throw new AssetError('witness_must_be_a_person', 'A witness verifies on their own account, never through an agent.', 403);
    if (requester === before.uploader_id) throw new AssetError('witness_is_uploader', 'A witness is a second person who saw the rack, not the uploader.', 403);
    if (before.label_status !== 'labelled_by_uploader') throw new AssetError('nothing_to_verify', `Only labels the uploader set can be verified; ${id} is ${before.label_status}.`);
    next.label_status = 'verified_by_witness';
    next.witness_id = requester;
  }

  const labelKeys = ['plant_ids', 'vantage', 'caption'].filter((k) => has(i, k));
  if (has(i, 'plant_ids')) next.plant_ids = normPlants(i.plant_ids);
  if (has(i, 'vantage')) next.vantage = normVantage(i.vantage);
  if (has(i, 'caption')) next.caption = captionOf(i.caption);
  if (labelKeys.length) {
    const link = clean(i.label_message_link, 300) || null;
    const lab = labelStatusFor({ requester, uploader: before.uploader_id, agent: opts.agent ?? null, message_link: link, labelling: true });
    next.label_status = lab.status as LabelStatus;
    next.labelled_by = lab.labelled_by;
    next.label_message_link = link;
    next.witness_id = null;
    if (next.plant_ids[0] === 'unknown' && !next.vantage && !next.caption) {
      next.label_status = 'unlabelled';
      next.labelled_by = null;
    }
  }
  if (has(i, 'rack_id')) next.rack_id = clean(i.rack_id, RULE.rack_max) || null;
  if (has(i, 'note')) next.note = clean(i.note, RULE.note_max) || null;
  if (has(i, 'mirror_evidence_id')) next.mirror_evidence_id = await mirrorOf(i.mirror_evidence_id);
  if (has(i, 'captured_on') || has(i, 'captured_at')) {
    const c = capturedOf(i);
    next.captured_on = c.on;
    next.captured_at = c.at;
    next.captured_local_time = null;
    next.captured_source = c.on ? 'stated' : 'unknown';
  }
  const diff = changedKeys(snapshot(before), snapshot(next));
  if (!diff.length) throw new AssetError('no_change', 'Nothing in that call changes the record.');
  const p = countsAsProof(next);
  const out = { ...next, counts_as_proof: p.counts, proof_note: p.why };
  if (opts.dry_run) return { ok: true, written: false, asset: out, changed: diff, message: `Would change ${diff.join(', ')} on ${id}. Nothing was written.` };

  await withTransaction(async (db) => {
    await db.query(
      `UPDATE engine_file_assets SET rack_id = $2, plant_ids = $3::text[], vantage = $4, captured_on = $5::date, captured_at = $6::timestamptz, captured_local_time = $7,
         captured_source = $8, note = $9, caption = $10, mirror_evidence_id = $11, label_status = $12, labelled_by = $13, label_message_link = $14, witness_id = $15, updated_at = now()
       WHERE asset_id = $1`,
      [id, next.rack_id, next.plant_ids, next.vantage, next.captured_on, next.captured_at, next.captured_local_time, next.captured_source, next.note, next.caption, next.mirror_evidence_id,
        next.label_status, next.labelled_by, next.label_message_link, next.witness_id],
    );
    await writeHistory(db, id, i.verify === true ? 'verify' : 'label', before, out, requester, opts.via, reason);
    changed('file_assets', id, db);
  });
  const saved = (await get(id)) as FileAsset;
  return { ok: true, written: true, asset: saved, changed: diff, message: `${id}: ${diff.join(', ')} changed, now ${saved.label_status}.` };
}

/* --------------------------------------------------------------------------------------------- loops */

export async function relink(i: { asset_id: unknown; loop_id: unknown; requester_user_id: unknown; reason?: unknown }, op: 'link' | 'unlink', opts: WriteOpts): Promise<{ ok: true; written: boolean; asset: FileAsset; message: string }> {
  const id = clean(i.asset_id, 40);
  if (!ASSET_ID.test(id)) throw new AssetError('bad_asset_id', 'asset_id is FA-<ms>-<4>.');
  const requester = slackId(i.requester_user_id);
  await mustBePerson(requester, 'requester');
  const [loop] = normLoops([i.loop_id]);
  if (!loop) throw new AssetError('loop_required', 'Name the loop, LOOP-<ms>-<4>.');
  const reason = clean(i.reason, 500);
  const before = await get(id);
  if (!before) throw new AssetError('not_found', `No file record ${id} is held.`, 404);
  const next = { ...before };
  if (op === 'link') {
    await heldLoops([loop]);
    if (before.loop_ids.includes(loop)) throw new AssetError('already_linked', `${id} is already on ${loop}.`, 409);
    next.loop_ids = [...before.loop_ids, loop];
  } else {
    if (reason.length < RULE.reason_min) throw new AssetError('reason_required', `Taking a file off a loop needs a reason of at least ${RULE.reason_min} characters.`);
    if (!before.loop_ids.includes(loop)) throw new AssetError('not_linked', `${id} is not on ${loop}.`, 404);
    if (before.loop_ids.length === 1) throw new AssetError('last_loop', `${loop} is the only loop ${id} is on; link it to another loop first. A file always belongs to at least one.`);
    next.loop_ids = before.loop_ids.filter((l) => l !== loop);
  }
  if (opts.dry_run) return { ok: true, written: false, asset: next, message: `Would ${op} ${id} ${op === 'link' ? 'to' : 'from'} ${loop}. Nothing was written.` };
  await withTransaction(async (db) => {
    await db.query(`UPDATE engine_file_assets SET loop_ids = $2::text[], updated_at = now() WHERE asset_id = $1`, [id, next.loop_ids]);
    await writeHistory(db, id, op, before, next, requester, opts.via, reason || null);
    changed('file_assets', id, db);
  });
  const saved = (await get(id)) as FileAsset;
  return { ok: true, written: true, asset: saved, message: `${id} is now on ${saved.loop_ids.join(', ')}.` };
}

/* --------------------------------------------------------------------------------------------- find */

export interface FindFilter {
  loop_id?: unknown;
  rack_id?: unknown;
  plant_id?: unknown;
  date?: unknown;
  date_from?: unknown;
  date_to?: unknown;
  vantage?: unknown;
  label_status?: unknown;
  media_kind?: unknown;
  proof_only?: unknown;
  asset_id?: unknown;
  include_test?: unknown;
  limit?: unknown;
  offset?: unknown;
}

const dateArg = (v: unknown, name: string): string | null => {
  const s = clean(v, 20);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new AssetError('bad_date', `${name} is YYYY-MM-DD.`);
  return s;
};

export async function find(f: FindFilter = {}): Promise<{ ok: true; total: number; returned: number; offset: number; assets: FileAsset[]; filter: Record<string, unknown>; rules: string[]; note?: string }> {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('$?', `$${params.length}`));
  };
  const filter: Record<string, unknown> = {};
  const aid = clean(f.asset_id, 40);
  if (aid) add('asset_id = $?', (filter.asset_id = aid));
  const loop = clean(f.loop_id, 40);
  if (loop) {
    if (!LOOP_ID.test(loop)) throw new AssetError('bad_loop_id', 'loop_id is LOOP-<ms>-<4>.');
    add('$? = ANY(loop_ids)', (filter.loop_id = loop));
  }
  const rack = clean(f.rack_id, RULE.rack_max);
  if (rack) add('lower(rack_id) = lower($?)', (filter.rack_id = rack));
  if (f.plant_id != null && f.plant_id !== '') {
    const p = normPlants([f.plant_id]);
    add('$? = ANY(plant_ids)', (filter.plant_id = p[0]));
  }
  const day = dateArg(f.date, 'date');
  if (day) add('captured_on = $?::date', (filter.date = day));
  const from = dateArg(f.date_from, 'date_from');
  if (from) add('captured_on >= $?::date', (filter.date_from = from));
  const to = dateArg(f.date_to, 'date_to');
  if (to) add('captured_on <= $?::date', (filter.date_to = to));
  const v = normVantage(f.vantage);
  if (v) add('vantage = $?', (filter.vantage = v));
  const ls = clean(f.label_status, 30);
  if (ls) {
    if (!(LABEL_STATUSES as readonly string[]).includes(ls)) throw new AssetError('bad_label_status', `label_status is one of ${LABEL_STATUSES.join(', ')}.`);
    add('label_status = $?', (filter.label_status = ls));
  }
  const mk = clean(f.media_kind, 20);
  if (mk) add('media_kind = $?', (filter.media_kind = mk));
  if (f.include_test !== true) where.push('test = false');
  const limit = Math.min(Math.max(Math.floor(Number(f.limit) || RULE.find_default), 1), RULE.find_max);
  const offset = Math.max(Math.floor(Number(f.offset) || 0), 0);
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const r = await query(`SELECT ${COLS} FROM engine_file_assets ${w} ORDER BY captured_on DESC NULLS LAST, created_at DESC`, params);
  let all = r.rows.map(mapRow);
  if (f.proof_only === true) {
    all = all.filter((a) => a.counts_as_proof);
    filter.proof_only = true;
  }
  const assets = all.slice(offset, offset + limit);
  return {
    ok: true,
    total: all.length,
    returned: assets.length,
    offset,
    assets,
    filter,
    rules: RULES,
    ...(all.length === 0 ? { note: 'No file record matches. That means none is registered under these terms, not that no such photo exists.' } : {}),
  };
}

/* --------------------------------------------------------------------------------------------- a Drive folder */

export interface FolderFile {
  id: string;
  name: string;
  mimeType: string;
  cameraTime: string | null;
  createdTime: string | null;
  webViewLink: string | null;
}
export type ListFolder = (folderId: string) => Promise<FolderFile[]>;

export async function registerDriveFolder(
  i: { folder: unknown; loop_ids: unknown; rack_id?: unknown; uploader_id: unknown; requester_user_id: unknown; note?: unknown; test?: unknown },
  opts: WriteOpts & { list?: ListFolder },
): Promise<{ ok: true; written: boolean; folder_id: string; files_in_folder: number; registered: FileAsset[]; already: Array<{ file: string; asset_id: string }>; skipped: Array<{ file: string; why: string }>; message: string }> {
  const folder = driveId(clean(i.folder, 400));
  if (!folder) throw new AssetError('bad_folder', 'folder is a Drive folder link or id.');
  const loops = normLoops(i.loop_ids);
  if (!loops.length) throw new AssetError('loop_required', 'Give loop_ids: the loops the files belong to.');
  await heldLoops(loops);
  await mustBePerson(slackId(i.requester_user_id), 'requester');
  await mustBePerson(slackId(i.uploader_id), 'uploader');
  const lister: ListFolder =
    opts.list ??
    (async (id) => {
      if (!google.googleConfigured()) throw new AssetError('not_configured', 'No Google credential is set on this server, so the folder cannot be listed.', 503);
      return google.listFolder(id);
    });
  const files = await lister(folder);
  if (files.length > RULE.folder_max) throw new AssetError('folder_too_big', `The folder holds ${files.length} files; at most ${RULE.folder_max} are registered in one call.`);
  const byId = new Map(files.map((f) => [f.id, f]));
  const describe: Describe = async (_k, ref) => {
    const f = byId.get(ref) as FolderFile;
    return { file_name: f.name, content_type: f.mimeType, url: f.webViewLink, camera_time: f.cameraTime, created_time: f.createdTime };
  };
  const registered: FileAsset[] = [];
  const already: Array<{ file: string; asset_id: string }> = [];
  const skipped: Array<{ file: string; why: string }> = [];
  for (const f of files) {
    if (f.mimeType === 'application/vnd.google-apps.folder') {
      skipped.push({ file: f.name, why: 'a folder inside the folder; register it on its own' });
      continue;
    }
    try {
      const r = await register(
        { drive_file: f.id, loop_ids: loops, rack_id: i.rack_id, uploader_id: i.uploader_id, requester_user_id: i.requester_user_id, note: i.note, drive_folder_id: folder, test: i.test },
        { ...opts, describe },
      );
      registered.push(r.asset);
    } catch (e) {
      if (e instanceof AssetError && e.reason === 'already_registered') already.push({ file: f.name, asset_id: String(e.extra.asset_id) });
      else throw e;
    }
  }
  const verb = opts.dry_run ? 'Would register' : 'Registered';
  return {
    ok: true,
    written: !opts.dry_run && registered.length > 0,
    folder_id: folder,
    files_in_folder: files.length,
    registered,
    already,
    skipped,
    message: `${verb} ${registered.length} of ${files.length} file(s) in the folder, unlabelled with plants unknown${already.length ? `; ${already.length} already had a record` : ''}${skipped.length ? `; ${skipped.length} skipped` : ''}. The folder itself is not a record.`,
  };
}
