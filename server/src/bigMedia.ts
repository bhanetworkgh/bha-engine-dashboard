/**
 * Big media: files over 25 MB, held as bytes in a private S3-compatible bucket (Cloudflare R2, Backblaze B2 as the
 * fallback) with a dashboard record for every object.
 *
 * Jason, 15 Dec 2026 (Slack 1797361923.016159, DW-1797354599510-7AJX): Postgres stays the record and the bucket holds
 * bytes only; up to 25 MB goes to the evidence store, over 25 MB and up to 500 MB here by multipart upload, over
 * 500 MB is refused with a reason; a signed link lasts about 5 minutes; an upload nobody linked is removed after 30
 * days (replaced on 23 Dec 2026, Jason in 1796385562.991359: a finished upload is kept, only one that never finished is
 * cleared after 30 days); a video counts as proof only with the uploader's caption and a text EV, and once linked it is immutable. Keys
 * live in the environment (Render) and nowhere in this repository.
 *
 * No SDK (CLAUDE.md rule 5, `pg` is the ceiling): requests are signed with AWS Signature V4 using Node's own crypto
 * and sent with fetch. `signV4` and `presignV4` are pure and checked against AWS's published test vector.
 *
 * `engine_media_objects` (migration 246) is the record of each object. A linked object cannot be changed and no row
 * is ever deleted (a trigger says so). Linking sets `engine_file_assets.bucket_object_id`, so the asset the rest of
 * the engine already reads (find_assets, countsAsProof) points at the bytes.
 */
import { createHash, createHmac, randomBytes } from 'crypto';
import { query, withTransaction } from './pg';
import { changed } from './events';
import * as slack from './slack';
import * as fileAssets from './fileAssets';

export const RULE = {
  /** At or under this the evidence store takes it. */
  evidence_store_max_bytes: 25 * 1024 * 1024,
  /** Over this is refused. */
  max_bytes: 500 * 1024 * 1024,
  /** Multipart part size (S3 needs 5 MiB or more except for the last). */
  part_size: 16 * 1024 * 1024,
  /** A signed link never lasts longer than this. */
  link_ttl_s: 300,
  /** An upload that never finished is cleared after this many days. A finished one is kept (Jason, 23 Dec 2026). */
  unfinished_days: 30,
  /** Presigned part URLs for a resumable upload. */
  part_url_ttl_s: 3600,
  caption_min: 20,
} as const;

export class BigMediaError extends Error {
  constructor(public reason: string, message: string, public status = 422, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/* ------------------------------------------------------------------------------------------------ SigV4 */

const sha256hex = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const hmac = (key: Buffer | string, data: string): Buffer => createHmac('sha256', key).update(data).digest();
const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p: string): string => p.split('/').map(enc).join('/');

export interface Creds { keyId: string; secret: string; region: string; service?: string }

function stamp(now: Date): { amz: string; day: string } {
  const amz = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  return { amz, day: amz.slice(0, 8) };
}

function signingKey(secret: string, day: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac('AWS4' + secret, day), region), service), 'aws4_request');
}

function canonicalQuery(params: Array<[string, string]>): string {
  return params.map(([k, v]) => [enc(k), enc(v)] as [string, string]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
}

/** A presigned URL (query-string signing). `url` must not already carry a query string of its own beyond `extra`. */
export function presignV4(method: string, url: string, creds: Creds, expires: number, now: Date, extra: Array<[string, string]> = []): string {
  const u = new URL(url);
  const service = creds.service ?? 's3';
  const { amz, day } = stamp(now);
  const scope = `${day}/${creds.region}/${service}/aws4_request`;
  const params: Array<[string, string]> = [
    ...extra,
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${creds.keyId}/${scope}`],
    ['X-Amz-Date', amz],
    ['X-Amz-Expires', String(expires)],
    ['X-Amz-SignedHeaders', 'host'],
  ];
  const cq = canonicalQuery(params);
  const canonical = [method, encPath(u.pathname), cq, `host:${u.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const sts = ['AWS4-HMAC-SHA256', amz, scope, sha256hex(canonical)].join('\n');
  const sig = createHmac('sha256', signingKey(creds.secret, day, creds.region, service)).update(sts).digest('hex');
  return `${u.origin}${encPath(u.pathname)}?${cq}&X-Amz-Signature=${sig}`;
}

/** Headers for a header-signed request. `payloadHash` is the hex sha256 of the body (empty body: sha256 of ""). */
export function signV4(method: string, url: string, creds: Creds, payloadHash: string, now: Date, extraHeaders: Record<string, string> = {}): Record<string, string> {
  const u = new URL(url);
  const service = creds.service ?? 's3';
  const { amz, day } = stamp(now);
  const scope = `${day}/${creds.region}/${service}/aws4_request`;
  const headers: Record<string, string> = { ...extraHeaders, host: u.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amz };
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ');
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join('');
  const cq = canonicalQuery([...u.searchParams.entries()]);
  const canonical = [method, encPath(u.pathname), cq, canonicalHeaders, names.join(';'), payloadHash].join('\n');
  const sts = ['AWS4-HMAC-SHA256', amz, scope, sha256hex(canonical)].join('\n');
  const sig = createHmac('sha256', signingKey(creds.secret, day, creds.region, service)).update(sts).digest('hex');
  const out: Record<string, string> = { ...extraHeaders, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amz };
  out.Authorization = `AWS4-HMAC-SHA256 Credential=${creds.keyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}`;
  return out;
}

/* ------------------------------------------------------------------------------------------------ providers */

export interface Provider extends Creds {
  provider: 'r2' | 'b2' | 'test';
  endpoint: string;
  bucket: string;
}

const env = (n: string): string | null => process.env[n]?.trim() || null;

/** The configured providers, primary first. Keys come from the environment only. */
export function providers(): Provider[] {
  const out: Provider[] = [];
  const key = env('R2_ACCESS_KEY_ID');
  const secret = env('R2_SECRET_ACCESS_KEY');
  const bucket = env('R2_BUCKET');
  const override = env('R2_ENDPOINT');
  const account = env('R2_ACCOUNT_ID');
  if (key && secret && bucket && (override || account)) {
    const endpoint = (override ?? `https://${account}.r2.cloudflarestorage.com`).replace(/\/+$/, '');
    const local = /^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(endpoint);
    if (!endpoint.startsWith('https://') && !local) throw new BigMediaError('bad_endpoint', 'R2_ENDPOINT must be https.', 500);
    out.push({ provider: local ? 'test' : 'r2', endpoint, bucket, keyId: key, secret, region: 'auto' });
  }
  const bk = env('B2_KEY_ID');
  const bs = env('B2_APP_KEY');
  const bb = env('B2_BUCKET');
  const be = env('B2_ENDPOINT');
  if (bk && bs && bb && be) out.push({ provider: 'b2', endpoint: be.replace(/\/+$/, ''), bucket: bb, keyId: bk, secret: bs, region: env('B2_REGION') ?? 'us-west-004' });
  return out;
}

export function configured(): { configured: boolean; providers: string[]; missing: string[] } {
  const ps = providers();
  const missing = ps.length ? [] : ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'].filter((n) => !env(n));
  return { configured: ps.length > 0, providers: ps.map((p) => p.provider), missing };
}

function providerFor(name: string): Provider {
  const p = providers().find((x) => x.provider === name);
  if (!p) throw new BigMediaError('provider_not_configured', `The ${name} bucket is not configured on this server (keys are environment variables on Render).`, 503);
  return p;
}

const objUrl = (p: Provider, key: string, q = ''): string => `${p.endpoint}/${enc(p.bucket)}/${encPath(key)}${q}`;

let clock = (): Date => new Date();
/** Tests move the clock. */
export function setClock(fn: (() => Date) | null): void {
  clock = fn ?? (() => new Date());
}

async function s3(p: Provider, method: string, key: string, q: string, body?: Buffer): Promise<Response> {
  const url = objUrl(p, key, q);
  const hash = sha256hex(body ?? '');
  const headers = signV4(method, url, p, hash, clock(), body ? { 'content-length': String(body.length) } : {});
  return fetch(url, { method, headers, body: body ? new Uint8Array(body) : undefined });
}

async function must(r: Response, what: string): Promise<string> {
  const t = await r.text();
  if (!r.ok) throw new BigMediaError('bucket_refused', `The bucket refused ${what}: ${r.status} ${t.replace(/\s+/g, ' ').slice(0, 300)}`, 502, { http_status: r.status });
  return t;
}

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return m ? m[1] : null;
};

async function createMultipart(p: Provider, key: string, contentType: string): Promise<string> {
  const url = objUrl(p, key, '?uploads');
  const hash = sha256hex('');
  const headers = signV4('POST', url, p, hash, clock(), { 'content-type': contentType });
  const t = await must(await fetch(url, { method: 'POST', headers }), 'starting the upload');
  const id = tag(t, 'UploadId');
  if (!id) throw new BigMediaError('bucket_refused', 'The bucket did not return an upload id.', 502);
  return id;
}

async function putPart(p: Provider, key: string, uploadId: string, n: number, bytes: Buffer): Promise<string> {
  const r = await s3(p, 'PUT', key, `?partNumber=${n}&uploadId=${enc(uploadId)}`, bytes);
  await must(r, `part ${n}`);
  const etag = r.headers.get('etag');
  if (!etag) throw new BigMediaError('bucket_refused', `The bucket gave no ETag for part ${n}.`, 502);
  return etag;
}

async function listParts(p: Provider, key: string, uploadId: string): Promise<Array<{ n: number; etag: string; size: number }>> {
  const out: Array<{ n: number; etag: string; size: number }> = [];
  let marker = '0';
  for (let guard = 0; guard < 20; guard++) {
    const t = await must(await s3(p, 'GET', key, `?part-number-marker=${marker}&uploadId=${enc(uploadId)}`), 'listing the parts');
    for (const m of t.matchAll(/<Part>([\s\S]*?)<\/Part>/g)) {
      const n = Number(tag(m[1], 'PartNumber'));
      const etag = tag(m[1], 'ETag') ?? '';
      const size = Number(tag(m[1], 'Size'));
      if (n) out.push({ n, etag: etag.startsWith('&quot;') ? etag.replace(/&quot;/g, '"') : etag, size });
    }
    if (tag(t, 'IsTruncated') !== 'true') break;
    marker = tag(t, 'NextPartNumberMarker') ?? marker;
  }
  return out.sort((a, b) => a.n - b.n);
}

async function completeMultipart(p: Provider, key: string, uploadId: string, parts: Array<{ n: number; etag: string }>): Promise<void> {
  const xml = `<CompleteMultipartUpload>${parts.map((x) => `<Part><PartNumber>${x.n}</PartNumber><ETag>${x.etag}</ETag></Part>`).join('')}</CompleteMultipartUpload>`;
  const body = Buffer.from(xml, 'utf8');
  const url = objUrl(p, key, `?uploadId=${enc(uploadId)}`);
  const headers = signV4('POST', url, p, sha256hex(body), clock(), { 'content-type': 'application/xml', 'content-length': String(body.length) });
  const t = await must(await fetch(url, { method: 'POST', headers, body: new Uint8Array(body) }), 'completing the upload');
  if (/<Error>/.test(t)) throw new BigMediaError('bucket_refused', `The bucket refused completing the upload: ${t.slice(0, 300)}`, 502);
}

async function abortMultipart(p: Provider, key: string, uploadId: string): Promise<void> {
  await s3(p, 'DELETE', key, `?uploadId=${enc(uploadId)}`).catch(() => undefined);
}

async function headSize(p: Provider, key: string): Promise<number | null> {
  const r = await s3(p, 'HEAD', key, '');
  if (r.status === 404) return null;
  if (!r.ok) throw new BigMediaError('bucket_refused', `The bucket refused a size check: ${r.status}`, 502);
  return Number(r.headers.get('content-length') ?? NaN);
}

/** Read the object back out of the bucket and hash it as it streams. Nothing is buffered whole. */
async function hashObject(p: Provider, key: string): Promise<{ sha256: string; bytes: number }> {
  const r = await s3(p, 'GET', key, '');
  if (!r.ok || !r.body) throw new BigMediaError('bucket_refused', `The bucket refused reading the object back: ${r.status}`, 502);
  const h = createHash('sha256');
  let bytes = 0;
  const reader = r.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    h.update(value);
    bytes += value.length;
  }
  return { sha256: h.digest('hex'), bytes };
}

async function deleteObject(p: Provider, key: string): Promise<void> {
  await s3(p, 'DELETE', key, '').catch(() => undefined);
}

/* ------------------------------------------------------------------------------------------------ the record */

export interface MediaObject {
  object_id: string;
  provider: string;
  bucket: string;
  object_key: string;
  file_name: string;
  content_type: string;
  size_bytes: number;
  declared_sha256: string | null;
  verified_sha256: string | null;
  upload_id: string | null;
  part_size: number;
  status: 'pending' | 'uploaded' | 'linked' | 'expired' | 'rejected';
  uploader_id: string;
  asset_id: string | null;
  evidence_id: string | null;
  created_at: string;
  uploaded_at: string | null;
  linked_at: string | null;
  linked_by: string | null;
  expired_at: string | null;
  reject_reason: string | null;
}

const COLS = `object_id, provider, bucket, object_key, file_name, content_type, size_bytes, declared_sha256, verified_sha256, upload_id, part_size,
  status, uploader_id, asset_id, evidence_id, created_at, uploaded_at, linked_at, linked_by, expired_at, reject_reason`;

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);

function mapRow(r: Record<string, unknown>): MediaObject {
  return { ...(r as unknown as MediaObject), size_bytes: Number(r.size_bytes), created_at: iso(r.created_at) as string, uploaded_at: iso(r.uploaded_at), linked_at: iso(r.linked_at), expired_at: iso(r.expired_at) };
}

export async function get(objectId: string): Promise<MediaObject | null> {
  const r = await query(`SELECT ${COLS} FROM engine_media_objects WHERE object_id = $1`, [objectId]);
  return r.rows[0] ? mapRow(r.rows[0]) : null;
}

async function must_get(objectId: string): Promise<MediaObject> {
  const o = await get(objectId);
  if (!o) throw new BigMediaError('not_found', `No media object ${objectId}.`, 404);
  return o;
}

const safeName = (n: string): string => n.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 120) || 'file';
const newId = (): string => `MO-${Date.now()}-${randomBytes(2).toString('hex').toUpperCase()}`;

export function sizeRefusal(size: number, intake = false): BigMediaError | null {
  if (!Number.isFinite(size) || size <= 0) return new BigMediaError('bad_size', 'size_bytes must be a positive number.');
  // Every photo and video goes to the bucket whatever its size (Destiny, 18 Dec 2026); only 500 MB is a ceiling.
  void intake;
  if (size > RULE.max_bytes) {
    return new BigMediaError('too_large', `${size} bytes is over the 500 MB limit for big media. Cut or compress it; nothing was uploaded.`, 413, { max_bytes: RULE.max_bytes });
  }
  return null;
}

/* ------------------------------------------------------------------------------------------------ upload */

export interface BeginInput {
  file_name: string;
  content_type?: string;
  size_bytes: number;
  sha256?: string;
  requester_user_id: string;
  /** Set only by automatic intake: a file under 25 MB is accepted too. */
  intake?: boolean;
}

const partCount = (size: number, part: number): number => Math.ceil(size / part);

function partUrls(p: Provider, o: { object_key: string; upload_id: string | null; size_bytes: number; part_size: number }, skip: Set<number>): Array<{ part: number; url: string; bytes: number }> {
  const n = partCount(o.size_bytes, o.part_size);
  const out: Array<{ part: number; url: string; bytes: number }> = [];
  for (let i = 1; i <= n; i++) {
    if (skip.has(i)) continue;
    const bytes = i < n ? o.part_size : o.size_bytes - o.part_size * (n - 1);
    const url = presignV4('PUT', objUrl(p, o.object_key), p, RULE.part_url_ttl_s, clock(), [['partNumber', String(i)], ['uploadId', o.upload_id as string]]);
    out.push({ part: i, url, bytes });
  }
  return out;
}

/** Start a resumable upload: a pending record, and a presigned URL per part the client PUTs straight to the bucket. */
export async function begin(input: BeginInput): Promise<Record<string, unknown>> {
  const refusal = sizeRefusal(Number(input.size_bytes), input.intake === true);
  if (refusal) throw refusal;
  if (!input.file_name?.trim()) throw new BigMediaError('file_name_required', 'file_name is required.');
  if (input.sha256 && !/^[0-9a-f]{64}$/i.test(input.sha256)) throw new BigMediaError('bad_sha256', 'sha256 must be 64 hex characters.');
  await fileAssets.mustBePerson(input.requester_user_id, 'requester');
  const ps = providers();
  if (!ps.length) throw new BigMediaError('not_configured', 'No bucket is configured on this server. R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET are environment variables on Render.', 503, configured());
  const object_id = newId();
  const key = `media/${object_id}/${safeName(input.file_name)}`;
  const ctype = input.content_type?.trim() || 'application/octet-stream';
  let used: Provider | null = null;
  let uploadId = '';
  const errors: string[] = [];
  for (const p of ps) {
    try {
      uploadId = await createMultipart(p, key, ctype);
      used = p;
      break;
    } catch (e) {
      errors.push(`${p.provider}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!used) throw new BigMediaError('bucket_unavailable', `No bucket would start the upload. ${errors.join(' | ')}`, 502);
  await query(
    `INSERT INTO engine_media_objects (object_id, provider, bucket, object_key, file_name, content_type, size_bytes, declared_sha256, upload_id, part_size, status, uploader_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending',$11)`,
    [object_id, used.provider, used.bucket, key, input.file_name.trim(), ctype, input.size_bytes, input.sha256?.toLowerCase() ?? null, uploadId, RULE.part_size, input.requester_user_id],
  );
  const o = (await get(object_id)) as MediaObject;
  return { ok: true, object: o, fell_back_to: errors.length ? used.provider : undefined, parts: partUrls(used, o, new Set()), part_url_expires_in: RULE.part_url_ttl_s, next: 'PUT each part to its url, then call complete.' };
}

/** A pending upload's remaining part URLs (resume). */
export async function resume(objectId: string): Promise<Record<string, unknown>> {
  const o = await must_get(objectId);
  if (o.status !== 'pending') throw new BigMediaError('not_pending', `${objectId} is ${o.status}; only a pending upload can be resumed.`, 409);
  const p = providerFor(o.provider);
  const done = await listParts(p, o.object_key, o.upload_id as string);
  return { ok: true, object: o, parts_done: done.map((x) => x.n), parts: partUrls(p, o, new Set(done.map((x) => x.n))), part_url_expires_in: RULE.part_url_ttl_s };
}

async function reject(o: MediaObject, reason: string, p: Provider): Promise<never> {
  await deleteObject(p, o.object_key);
  await query(`UPDATE engine_media_objects SET status = 'rejected', reject_reason = $2 WHERE object_id = $1 AND status = 'pending'`, [o.object_id, reason]);
  throw new BigMediaError('rejected', `${reason} The object was removed from the bucket.`, 422, { object_id: o.object_id });
}

/** Finish an upload: join the parts, check the size, read the object back and compare its checksum. */
export async function complete(objectId: string, opts: { computed_sha256?: string } = {}): Promise<Record<string, unknown>> {
  const o = await must_get(objectId);
  if (o.status === 'uploaded') return { ok: true, already: true, object: o };
  if (o.status !== 'pending') throw new BigMediaError('not_pending', `${objectId} is ${o.status}.`, 409);
  const p = providerFor(o.provider);
  const want = partCount(o.size_bytes, o.part_size);
  const parts = await listParts(p, o.object_key, o.upload_id as string);
  if (parts.length !== want) throw new BigMediaError('parts_missing', `${parts.length} of ${want} parts are in the bucket. Call resume for the rest.`, 409, { parts_done: parts.map((x) => x.n) });
  await completeMultipart(p, o.object_key, o.upload_id as string, parts);
  const size = await headSize(p, o.object_key);
  if (size !== o.size_bytes) return reject(o, `The bucket holds ${size} bytes, not the ${o.size_bytes} declared.`, p);
  const back = await hashObject(p, o.object_key);
  const expected = (opts.computed_sha256 ?? o.declared_sha256)?.toLowerCase();
  if (expected && expected !== back.sha256) return reject(o, `Checksum mismatch: the bucket's copy hashes to ${back.sha256}, not the ${expected} declared.`, p);
  await query(`UPDATE engine_media_objects SET status = 'uploaded', verified_sha256 = $2, uploaded_at = now(), upload_id = NULL WHERE object_id = $1 AND status = 'pending'`, [o.object_id, back.sha256]);
  return { ok: true, object: await get(objectId), checksum: { verified_sha256: back.sha256, matched_declared: Boolean(expected) } };
}

export interface FromSlackInput {
  /** The Slack file id (F...). */
  slack_file: string;
  requester_user_id: string;
  /** Set only by the agent door (Genie). Then asset_id and loop_id are required and the limits below hold. */
  by_agent?: boolean;
  asset_id?: string;
  loop_id?: string;
  /** Set only by automatic intake (mediaIntake.ts): a file under 25 MB is copied too. Never by the agent door. */
  intake?: boolean;
}

/**
 * The limits on an agent's copy (17 Dec 2026, Destiny: "Genie moves the video to the dashboard"). Genie may copy a Slack
 * file only into a file record that already exists for that very file, sits on a loop that was named, and has no bucket
 * copy yet; the file must have been posted by the person asking (or Destiny or Jason asking) in a Slack channel.
 */
async function agentChecks(input: FromSlackInput, f: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const asset_id = (input.asset_id ?? '').trim();
  const loop_id = (input.loop_id ?? '').trim();
  if (!asset_id || !loop_id) throw new BigMediaError('agent_needs_record', 'An agent copies a Slack file only into an existing file record: pass asset_id (FA-...) and loop_id (LOOP-...). Register the file on its loop first (register_asset or attach_loop_proof).', 422);
  const a = await fileAssets.get(asset_id);
  if (!a) throw new BigMediaError('asset_not_found', `No file record ${asset_id}.`, 404);
  if (a.source_kind !== 'slack_file' || a.source_ref !== input.slack_file) throw new BigMediaError('asset_mismatch', `${asset_id} is not the file record of Slack file ${input.slack_file}.`, 409);
  if (!(a.loop_ids ?? []).includes(loop_id)) throw new BigMediaError('loop_mismatch', `${asset_id} is not on ${loop_id}.`, 409);
  const isBoss = input.requester_user_id === fileAssets.DESTINY || input.requester_user_id === fileAssets.JASON;
  if (!isBoss && String(f.user ?? '') !== input.requester_user_id) throw new BigMediaError('not_the_poster', 'Only the person who posted the file, Destiny or Jason can have it copied.', 403);
  const shares = f.shares as Record<string, unknown> | undefined;
  const shared = shares && typeof shares === 'object' && (Object.keys((shares.public as object) ?? {}).length || Object.keys((shares.private as object) ?? {}).length);
  if (!shared) throw new BigMediaError('not_shared', 'The Slack file is not shared in a channel; only a file posted in a channel is copied.', 403);
  const had = await query(`SELECT bucket_object_id FROM engine_file_assets WHERE asset_id = $1`, [asset_id]);
  if (had.rows[0]?.bucket_object_id) {
    const o = await get(String(had.rows[0].bucket_object_id));
    return { ok: true, already: true, object: o, note: `${asset_id} already has its bucket copy.` };
  }
  const dup = await query(`SELECT object_id FROM engine_media_objects WHERE file_name = $1 AND size_bytes = $2 AND status IN ('uploaded','linked') ORDER BY created_at DESC LIMIT 1`, [String(f.name ?? input.slack_file), Number(f.size)]);
  if (dup.rows[0]) return { ok: true, already: true, object: await get(String(dup.rows[0].object_id)), note: 'The same file (name and size) is already in the bucket; nothing was copied again.' };
  return null;
}

/**
 * The server-side path: stream a Slack file into the bucket a part at a time, hashing as it goes, so nobody downloads
 * and uploads by hand. The Slack file's own address is read from files.info with the Bays bot token.
 */
export async function fromSlack(input: FromSlackInput): Promise<Record<string, unknown>> {
  await fileAssets.mustBePerson(input.requester_user_id, 'requester');
  if (!/^F[A-Z0-9]{6,}$/.test(input.slack_file)) throw new BigMediaError('bad_slack_file', 'slack_file must be a Slack file id (F...).');
  if (!slack.slackConfigured()) throw new BigMediaError('not_configured', `${slack.SLACK_TOKEN_VAR} is not set on this server.`, 503);
  const info = await slack.botCall('files.info', { file: input.slack_file }, 'form');
  if (!info.ok || !info.file || typeof info.file !== 'object') throw new BigMediaError('slack_file_unreadable', `Slack would not describe ${input.slack_file}: ${String(info.error ?? 'unknown')}.`, 404);
  const f = info.file as Record<string, unknown>;
  const url = String(f.url_private_download ?? f.url_private ?? '');
  const size = Number(f.size);
  if (input.by_agent) {
    const earlier = await agentChecks(input, f);
    if (earlier) return earlier;
  }
  const refusal = sizeRefusal(size, input.intake === true && !input.by_agent);
  if (refusal) throw refusal;
  const dl = await slack.downloadStream(url);
  if (!dl.ok) throw new BigMediaError(dl.outcome, dl.message, 502);
  const started = await begin({ file_name: String(f.name ?? input.slack_file), content_type: String(f.mimetype ?? dl.content_type ?? 'application/octet-stream'), size_bytes: size, requester_user_id: input.requester_user_id, intake: input.intake === true && !input.by_agent });
  const o = started.object as MediaObject;
  const p = providerFor(o.provider);
  const hash = createHash('sha256');
  const etags: Array<{ n: number; etag: string }> = [];
  let buf: Buffer[] = [];
  let buffered = 0;
  let total = 0;
  let n = 0;
  const flush = async (last: boolean): Promise<void> => {
    while (buffered >= o.part_size || (last && buffered > 0)) {
      const whole = Buffer.concat(buf);
      const take = Math.min(o.part_size, whole.length);
      const chunk = whole.subarray(0, take);
      const rest = whole.subarray(take);
      buf = rest.length ? [rest] : [];
      buffered = rest.length;
      n++;
      etags.push({ n, etag: await putPart(p, o.object_key, o.upload_id as string, n, Buffer.from(chunk)) });
    }
  };
  try {
    const reader = dl.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const b = Buffer.from(value);
      hash.update(b);
      total += b.length;
      buf.push(b);
      buffered += b.length;
      await flush(false);
    }
    await flush(true);
  } catch (e) {
    await abortMultipart(p, o.object_key, o.upload_id as string);
    await query(`UPDATE engine_media_objects SET status = 'rejected', reject_reason = $2 WHERE object_id = $1 AND status = 'pending'`, [o.object_id, `The Slack download failed part-way: ${e instanceof Error ? e.message : String(e)}`]);
    throw e instanceof BigMediaError ? e : new BigMediaError('upload_failed', `Streaming the Slack file failed: ${e instanceof Error ? e.message : String(e)}`, 502);
  }
  if (total !== size) {
    await abortMultipart(p, o.object_key, o.upload_id as string);
    await query(`UPDATE engine_media_objects SET status = 'rejected', reject_reason = $2 WHERE object_id = $1 AND status = 'pending'`, [o.object_id, `Slack sent ${total} bytes, not the ${size} it declared.`]);
    throw new BigMediaError('size_mismatch', `Slack sent ${total} bytes, not the ${size} it declared; nothing was kept.`, 502);
  }
  const done = await complete(o.object_id, { computed_sha256: hash.digest('hex') });
  return { ...done, source: { slack_file: input.slack_file, name: f.name, bytes: total } };
}

/* ------------------------------------------------------------------------------------------------ read and link */

/** A signed read link. At most 5 minutes, whatever is asked for. */
export async function signedLink(objectId: string, ttl?: number): Promise<Record<string, unknown>> {
  const o = await must_get(objectId);
  if (o.status !== 'uploaded' && o.status !== 'linked') throw new BigMediaError('not_readable', `${objectId} is ${o.status}; only an uploaded or linked object has a link.`, 409);
  const p = providerFor(o.provider);
  const seconds = Math.max(1, Math.min(Math.floor(ttl ?? RULE.link_ttl_s), RULE.link_ttl_s));
  const url = presignV4('GET', objUrl(p, o.object_key), p, seconds, clock());
  return { ok: true, object_id: objectId, url, expires_in: seconds, expires_at: new Date(clock().getTime() + seconds * 1000).toISOString(), note: 'Anyone with this address can read the file until it expires. It is a read link only.' };
}

export interface LinkInput {
  object_id: string;
  asset_id: string;
  requester_user_id: string;
  /** Agent door: only the file record's own uploader (or Destiny or Jason) may have it linked. */
  by_agent?: boolean;
}

/**
 * Tie an uploaded object to its file record. The record must carry the uploader's own caption (20+ characters) and a
 * mirror EV- text record (Jason: a video counts as proof only with both). From then on the object is immutable.
 */
export async function link(input: LinkInput): Promise<Record<string, unknown>> {
  const who = await fileAssets.mustBePerson(input.requester_user_id, 'requester');
  const o = await must_get(input.object_id);
  if (o.status === 'linked') {
    if (o.asset_id === input.asset_id) return { ok: true, already: true, object: o };
    throw new BigMediaError('already_linked', `${o.object_id} is linked to ${o.asset_id} and cannot be moved (a linked object is immutable).`, 409);
  }
  if (o.status !== 'uploaded') throw new BigMediaError('not_uploaded', `${o.object_id} is ${o.status}; only an uploaded, verified object can be linked.`, 409);
  const a = await fileAssets.get(input.asset_id);
  if (!a) throw new BigMediaError('asset_not_found', `No file record ${input.asset_id}.`, 404);
  if (input.by_agent && input.requester_user_id !== a.uploader_id && input.requester_user_id !== fileAssets.DESTINY && input.requester_user_id !== fileAssets.JASON) {
    throw new BigMediaError('not_the_uploader', 'Only the uploader of the file record, Destiny or Jason can have it linked.', 403);
  }
  const problems: string[] = [];
  if ((a.caption ?? '').trim().length < RULE.caption_min) problems.push(`the file record needs the uploader's caption (${RULE.caption_min}+ characters) saying what it shows`);
  if (!a.mirror_evidence_id) problems.push('the file record needs a mirror EV- record holding its text');
  const taken = await query(`SELECT object_id FROM engine_media_objects WHERE asset_id = $1 AND status = 'linked'`, [a.asset_id]);
  if (taken.rows.length) problems.push(`the file record already has ${taken.rows[0].object_id}`);
  if (problems.length) throw new BigMediaError('not_proof', `Not linked: ${problems.join('; ')}. A video counts as proof only with both.`, 422, { problems });
  await withTransaction(async (db) => {
    const r = await db.query(
      `UPDATE engine_media_objects SET status = 'linked', asset_id = $2, evidence_id = $3, linked_at = now(), linked_by = $4 WHERE object_id = $1 AND status = 'uploaded'`,
      [o.object_id, a.asset_id, a.mirror_evidence_id, input.requester_user_id],
    );
    if (r.rowCount !== 1) throw new BigMediaError('not_uploaded', `${o.object_id} changed while linking; read it again.`, 409);
    await db.query(`UPDATE engine_file_assets SET bucket_object_id = $2 WHERE asset_id = $1`, [a.asset_id, o.object_id]);
    await fileAssets.writeHistory(db, a.asset_id, 'link', a, a, input.requester_user_id, 'bigMedia.link', `Bytes linked: bucket object ${o.object_id} (${o.size_bytes} bytes, sha256 ${o.verified_sha256}) by ${who}.`);
  });
  changed('file_assets', a.asset_id);
  return { ok: true, object: await get(o.object_id), asset_id: a.asset_id, evidence_id: a.mirror_evidence_id };
}

/* ------------------------------------------------------------------------------------------------ the sweep */

/**
 * Clear uploads that never finished within 30 days. A finished upload is kept, linked or not (23 Dec 2026):
 * every Slack photo and video goes to the bucket for the Media Twin to read, and a copy made by hand does not
 * record that it came from Slack, so there is no safe way to tell which finished ones to delete.
 */
export async function sweep(now: Date = clock()): Promise<{ checked: number; expired: string[]; failed: Array<{ object_id: string; error: string }> }> {
  const cutoff = new Date(now.getTime() - RULE.unfinished_days * 86_400_000);
  const r = await query(`SELECT ${COLS} FROM engine_media_objects WHERE status = 'pending' AND created_at < $1 ORDER BY created_at`, [cutoff.toISOString()]);
  const expired: string[] = [];
  const failed: Array<{ object_id: string; error: string }> = [];
  for (const row of r.rows) {
    const o = mapRow(row);
    try {
      const p = providerFor(o.provider);
      if (o.upload_id) await abortMultipart(p, o.object_key, o.upload_id);
      await deleteObject(p, o.object_key);
      const gone = await headSize(p, o.object_key);
      if (gone !== null) throw new Error('the object is still in the bucket after the delete');
      await query(`UPDATE engine_media_objects SET status = 'expired', expired_at = $2, upload_id = NULL WHERE object_id = $1 AND status = 'pending'`, [o.object_id, now.toISOString()]);
      expired.push(o.object_id);
    } catch (e) {
      failed.push({ object_id: o.object_id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { checked: r.rows.length, expired, failed };
}

/** The bucket library for readers that pick content (Media Twin): each stored object with what its file record says. */
export async function library(status?: string, limit = 50): Promise<Record<string, unknown>[]> {
  const lim = Math.min(Math.max(limit, 1), 200);
  const statuses = status ? [status] : ['uploaded', 'linked'];
  const r = await query(
    `SELECT o.object_id, o.status, o.file_name, o.content_type, o.size_bytes, o.slack_channel, o.uploader_id, o.created_at, o.asset_id,
            a.uploader_name, a.loop_ids, a.caption, a.note, a.vantage, a.rack_id, a.captured_on, a.label_status, a.mirror_evidence_id
       FROM engine_media_objects o LEFT JOIN engine_file_assets a ON a.asset_id = o.asset_id
      WHERE o.status = ANY($1) ORDER BY o.created_at DESC LIMIT $2`, [statuses, lim]);
  return r.rows.map((x) => ({
    ...x,
    kind: String(x.content_type ?? '').startsWith('video/') ? 'video' : 'picture',
    approved_for_posts: x.status === 'linked',
    how_to_fetch: 'POST /api/engine/media-upload/signed-link (n8n, a link good for 5 minutes at most)',
  }));
}

export async function list(status?: string, limit = 50): Promise<MediaObject[]> {
  const r = status
    ? await query(`SELECT ${COLS} FROM engine_media_objects WHERE status = $1 ORDER BY created_at DESC LIMIT $2`, [status, limit])
    : await query(`SELECT ${COLS} FROM engine_media_objects ORDER BY created_at DESC LIMIT $1`, [limit]);
  return r.rows.map(mapRow);
}
