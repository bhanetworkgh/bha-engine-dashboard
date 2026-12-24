/**
 * Slack, as the Bays bot, for two things only (2026-09-24, Destiny):
 * downloading a file somebody shared with Bays (`read_slack_file`) and the DM
 * `grant_drive_access` sends Destiny when it refuses an address outside
 * bhanetwork.org.
 *
 * **`SLACK_BAYS_BOT_TOKEN`**, the Bays app's bot token (`xoxb-`), with no
 * default. Unset, both answer not-configured and name the variable. The
 * browser never sees it; like every other credential here it is only in the
 * server's environment.
 *
 * From 2026-09-24 it also carries `send_nudge` (one DM per recipient) and
 * `post_file` (a Markdown file into a channel or DM), ported from the retired
 * Bays Tools Router's SNG and PRF branches — see `mcp/slackTools.ts`.
 */
import { createHash } from 'node:crypto';
export const SLACK_TOKEN_VAR = 'SLACK_BAYS_BOT_TOKEN';
const TIMEOUT_MS = 20_000;
/** A file past this is refused rather than pulled whole into a 512 MB process. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/**
 * Optional, and only for a local stand-in (the tests): `SLACK_API_URL` replaces
 * https://slack.com/api and `SLACK_FILES_ORIGIN` the origin a file is fetched
 * from. The **check** on the caller's url never moves — it must still be
 * https://files.slack.com/ — only where the download is sent.
 */
const API = process.env.SLACK_API_URL?.trim().replace(/\/+$/, '') || 'https://slack.com/api';
const FILES_ORIGIN = process.env.SLACK_FILES_ORIGIN?.trim().replace(/\/+$/, '') || null;

function token(): string | null {
  return process.env[SLACK_TOKEN_VAR]?.trim() || null;
}

export function slackConfigured(): boolean {
  return token() !== null;
}

/** The one host a Slack file is served from. Checked on the parsed URL, not a prefix. */
export function isSlackFileUrl(raw: string): boolean {
  if (typeof raw !== 'string' || !raw.startsWith('https://files.slack.com/')) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && u.hostname === 'files.slack.com' && !u.username && !u.password && (u.port === '' || u.port === '443');
  } catch {
    return false;
  }
}

export type DownloadResult =
  | { ok: true; bytes: Buffer; content_type: string; status: number }
  | { ok: false; outcome: 'file_not_found' | 'not_authorised' | 'error'; status: number; message: string };

/**
 * GET the file with the bot token. Redirects are **not** followed: an
 * unauthorised request to files.slack.com is redirected to a sign-in page that
 * answers 200 with HTML, and following it would hand the caller a login page
 * as the file's text.
 */
export async function download(url: string): Promise<DownloadResult> {
  const t = token();
  if (!t) return { ok: false, outcome: 'error', status: 0, message: `${SLACK_TOKEN_VAR} is not set on this server, so no Slack file can be downloaded.` };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const target = FILES_ORIGIN ? `${FILES_ORIGIN}${new URL(url).pathname}${new URL(url).search}` : url;
    const res = await fetch(target, { headers: { Authorization: `Bearer ${t}` }, redirect: 'manual', signal: controller.signal });
    const type = res.headers.get('content-type') ?? '';
    if (res.status === 404 || res.status === 410) return { ok: false, outcome: 'file_not_found', status: res.status, message: `Slack answered ${res.status}: no file at that address, or it has been deleted.` };
    if (res.status === 401 || res.status === 403) return { ok: false, outcome: 'not_authorised', status: res.status, message: `Slack answered ${res.status}: the Bays bot cannot read this file (it needs files:read, and to be in the channel the file was shared in).` };
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get('location') ?? '';
      return { ok: false, outcome: 'not_authorised', status: res.status, message: `Slack redirected (${res.status}) to ${to.split('?')[0] || 'another page'} instead of serving the file — the Bays bot is not allowed to read it.` };
    }
    if (!res.ok) return { ok: false, outcome: 'error', status: res.status, message: `Slack answered ${res.status}: ${(await res.text()).slice(0, 300)}` };
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > MAX_FILE_BYTES) return { ok: false, outcome: 'error', status: res.status, message: `The file is ${len} bytes, over the ${MAX_FILE_BYTES}-byte limit.` };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_FILE_BYTES) return { ok: false, outcome: 'error', status: res.status, message: `The file is ${bytes.length} bytes, over the ${MAX_FILE_BYTES}-byte limit.` };
    // A sign-in page served as 200 is Slack refusing, not a file.
    if (type.startsWith('text/html') && /<title>[^<]*(sign in|slack)[^<]*<\/title>/i.test(bytes.subarray(0, 4096).toString('utf8'))) {
      return { ok: false, outcome: 'not_authorised', status: res.status, message: 'Slack served its sign-in page instead of the file — the Bays bot is not allowed to read it.' };
    }
    return { ok: true, bytes, content_type: type, status: res.status };
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    return { ok: false, outcome: 'error', status: 0, message: timedOut ? `Slack did not answer within ${TIMEOUT_MS / 1000} seconds.` : `Could not reach Slack: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
}

/** A Slack file by its id: files.info, then the bytes. One failure shape, naming the step Slack refused. */
export type FetchedFile =
  | { ok: true; bytes: Buffer; content_type: string; name: string; permalink: string | null; sha256: string }
  | { ok: false; reason: string; fix_by: 'builder' | 'engine'; message: string };

export async function fetchFile(fileId: string): Promise<FetchedFile> {
  if (!/^F[A-Z0-9]{6,}$/.test(fileId)) return { ok: false, reason: 'not_a_slack_file_id', fix_by: 'engine', message: 'file_id must be a Slack file id, e.g. F0ABC123DEF.' };
  if (!slackConfigured()) return { ok: false, reason: 'not_configured', fix_by: 'engine', message: `${SLACK_TOKEN_VAR} is not set on this server, so no Slack file can be read.` };
  const r = await botCall('files.info', { file: fileId }, 'form');
  const f = (r.file ?? {}) as Record<string, unknown>;
  const url = String(f.url_private_download ?? f.url_private ?? '');
  if (!r.ok || !isSlackFileUrl(url)) {
    const err = String(r.error ?? 'Slack gave no address for it');
    const gone = err === 'file_deleted';
    return { ok: false, reason: gone ? 'file_deleted' : 'not_authorised', fix_by: gone ? 'builder' : 'engine', message: gone ? `File ${fileId} was deleted from Slack: it has to be shared again.` : `Slack would not hand over file ${fileId}: ${err}. That is about what this bot may see, not a fault in the file.` };
  }
  const d = await download(url);
  if (!d.ok) return { ok: false, reason: d.outcome, fix_by: 'engine', message: d.message };
  return { ok: true, bytes: d.bytes, content_type: String(f.mimetype ?? '') || d.content_type, name: String(f.name ?? f.title ?? fileId), permalink: typeof f.permalink === 'string' ? f.permalink : null, sha256: createHash('sha256').update(d.bytes).digest('hex') };
}

/**
 * A Slack file as a stream, for files past MAX_FILE_BYTES (big media). Same rules as `download`: the url must be a
 * files.slack.com address, redirects are never followed, and an HTML sign-in page is a refusal. Nothing is buffered
 * here; the caller reads `body` a chunk at a time.
 */
export type StreamResult =
  | { ok: true; body: ReadableStream<Uint8Array>; content_type: string; size: number | null }
  | { ok: false; outcome: string; status: number; message: string };

export async function downloadStream(url: string): Promise<StreamResult> {
  const t = token();
  if (!t) return { ok: false, outcome: 'error', status: 0, message: `${SLACK_TOKEN_VAR} is not set on this server, so no Slack file can be downloaded.` };
  if (!isSlackFileUrl(url)) return { ok: false, outcome: 'not_a_slack_file_url', status: 0, message: 'Only https://files.slack.com/ addresses can be downloaded.' };
  try {
    const target = FILES_ORIGIN ? `${FILES_ORIGIN}${new URL(url).pathname}${new URL(url).search}` : url;
    const res = await fetch(target, { headers: { Authorization: `Bearer ${t}` }, redirect: 'manual' });
    const type = res.headers.get('content-type') ?? '';
    if (res.status === 404 || res.status === 410) return { ok: false, outcome: 'file_not_found', status: res.status, message: `Slack answered ${res.status}: no file at that address.` };
    if (res.status >= 300 && res.status < 400) return { ok: false, outcome: 'not_authorised', status: res.status, message: `Slack redirected (${res.status}) instead of serving the file: the Bays bot is not allowed to read it.` };
    if (res.status === 401 || res.status === 403) return { ok: false, outcome: 'not_authorised', status: res.status, message: `Slack answered ${res.status}: the Bays bot cannot read this file.` };
    if (!res.ok || !res.body) return { ok: false, outcome: 'error', status: res.status, message: `Slack answered ${res.status}.` };
    if (type.startsWith('text/html')) return { ok: false, outcome: 'not_authorised', status: res.status, message: 'Slack served an HTML page instead of the file: the Bays bot is not allowed to read it.' };
    const len = Number(res.headers.get('content-length') ?? 0);
    return { ok: true, body: res.body, content_type: type, size: len > 0 ? len : null };
  } catch (e) {
    return { ok: false, outcome: 'error', status: 0, message: `Could not reach Slack: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** A DM from Bays to one person, by Slack user id. chat.postMessage opens the IM itself. */
export async function dm(userId: string, text: string, blocks?: unknown[]): Promise<{ ok: boolean; detail: string; ts?: string }> {
  const t = token();
  if (!t) return { ok: false, detail: `${SLACK_TOKEN_VAR} is not set on this server, so the DM was not sent.` };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API}/chat.postMessage`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(blocks?.length ? { channel: userId, text, blocks } : { channel: userId, text }),
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; ts?: string } | null;
    if (!res.ok || !body?.ok) return { ok: false, detail: `Slack chat.postMessage answered ${res.status}${body?.error ? `: ${body.error}` : ''}.` };
    return { ok: true, detail: `sent to ${userId}`, ts: body.ts };
  } catch (e) {
    return { ok: false, detail: `Could not reach Slack: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
}

/* -------------------------------------------- send_nudge and post_file (2026-09-24) */

/**
 * One Slack Web API write as the Bays bot. Answers Slack's own body — a
 * refusal is **HTTP 200 with `ok:false`**, so success is read from the body and
 * never from the status. A transport failure, a non-JSON body or a non-2xx is
 * folded into the same shape (`ok:false`, `error`) so a caller has one thing to
 * read; `http_status` says which it was.
 */
export type SlackBody = { ok: boolean; error?: string; http_status: number; [k: string]: unknown };

export async function botCall(method: string, body: Record<string, unknown>, as: 'json' | 'form' = 'json', tokenOverride?: string | null): Promise<SlackBody> {
  const t = tokenOverride === undefined ? token() : tokenOverride;
  if (!t) return { ok: false, error: 'not_configured', http_status: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const clean = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    const res = await fetch(`${API}/${method}`, {
      method: 'POST',
      headers:
        as === 'json'
          ? { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json; charset=utf-8' }
          : { Authorization: `Bearer ${t}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: as === 'json' ? JSON.stringify(clean) : new URLSearchParams(Object.entries(clean).map(([k, v]): [string, string] => [k, String(v)])).toString(),
      signal: controller.signal,
    });
    const text = await res.text();
    if (res.status === 429) return { ok: false, error: `rate_limited (retry after ${res.headers.get('retry-after') ?? '?'}s)`, http_status: 429 };
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* below */
    }
    if (!parsed) return { ok: false, error: `http_${res.status}: ${text.slice(0, 200) || 'empty body'}`, http_status: res.status };
    return { ...parsed, ok: parsed.ok === true, error: parsed.ok === true ? undefined : String(parsed.error ?? `http_${res.status}`), http_status: res.status };
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    return { ok: false, error: timedOut ? `timeout (${TIMEOUT_MS / 1000}s)` : `unreachable: ${e instanceof Error ? e.message : String(e)}`, http_status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST the file's bytes to the upload URL files.getUploadURLExternal handed
 * back. That URL carries its own signature, so no token is sent. It answers
 * 200 with "OK" as plain text rather than JSON.
 */
export async function uploadBytes(uploadUrl: string, bytes: Buffer, contentType: string): Promise<{ ok: boolean; status: number; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let target = uploadUrl;
    if (FILES_ORIGIN) {
      const u = new URL(uploadUrl);
      target = `${FILES_ORIGIN}${u.pathname}${u.search}`;
    }
    const res = await fetch(target, { method: 'POST', headers: { 'Content-Type': contentType }, body: bytes, signal: controller.signal });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, error: `http_${res.status}: ${text.slice(0, 200)}` };
    return { ok: true, status: res.status };
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    return { ok: false, status: 0, error: timedOut ? `timeout (${TIMEOUT_MS / 1000}s)` : `unreachable: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------ North Star, as its own bot */

/**
 * North Star reads Slack as **its own bot**, never as Bays (2026-09-24): its bot
 * was added to every channel on 21 Sep and reads with that access, and the two
 * apps carry different scopes. `SLACK_NORTH_STAR_BOT_TOKEN` is the bot token of
 * the app n8n's "North Star" credential holds — `channels:read`,
 * `groups:read`, `channels:history`, `groups:history`. No default.
 */
export const NS_TOKEN_VAR = 'SLACK_NORTH_STAR_BOT_TOKEN';

export function northStarToken(): string | null {
  return process.env[NS_TOKEN_VAR]?.trim() || null;
}

/**
 * One Slack Web API read. Answers Slack's own body, `ok:false` included, so
 * the caller decides what a refusal means exactly as the n8n Code nodes did; a
 * transport failure or a non-2xx (a 429 included) **throws**, as the n8n HTTP
 * node did with `onError: stopWorkflow`.
 */
/** Slack said 429. Carries its Retry-After, in seconds, so a caller can wait exactly that long once. */
export class SlackRateLimited extends Error {
  constructor(
    public method: string,
    public retryAfter: number,
  ) {
    super(`Slack ${method} answered 429 (rate limited, retry after ${retryAfter}s).`);
    this.name = 'SlackRateLimited';
  }
}

export async function webApi(tok: string, method: string, params: Record<string, string | number | boolean>): Promise<Record<string, unknown>> {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API}/${method}?${q.toString()}`, { headers: { Authorization: `Bearer ${tok}` }, signal: controller.signal });
    const text = await res.text();
    if (res.status === 429) throw new SlackRateLimited(method, Math.max(1, parseInt(res.headers.get('retry-after') ?? '', 10) || 30));
    if (!res.ok) throw new Error(`Slack ${method} answered ${res.status}${res.status === 429 ? ` (rate limited, retry after ${res.headers.get('retry-after') ?? '?'}s)` : ''}: ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`Slack ${method} answered ${res.status} with a body that was not JSON.`);
    }
  } catch (e) {
    if (e instanceof SlackRateLimited) throw e;
    if (e instanceof Error && e.name === 'AbortError') throw new Error(`Slack ${method} did not answer within ${TIMEOUT_MS / 1000} seconds.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------------------------- Research Twin, as its own bot */

/**
 * Research Twin posts its weekly watched-client report as **its own bot**
 * (2026-09-24), the app n8n's "Research Twin" Slack credential holds — never
 * Bays' or North Star's. `files:write` and `chat:write`, and a member of
 * #watched-clients (C0B9LKU7DQV). No default.
 */
export const RT_TOKEN_VAR = 'SLACK_RESEARCH_TWIN_BOT_TOKEN';

export function researchTwinToken(): string | null {
  return process.env[RT_TOKEN_VAR]?.trim() || null;
}
