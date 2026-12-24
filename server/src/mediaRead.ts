/**
 * The media read: what a proof picture or video shows (9 Dec 2026, Destiny — Jason in C0ASMPYQLG3
 * 1796738518.750439: 97UU's valve video and UNO box photos sat unread because Genie refused pictures and
 * anything over 15 MB, so a loop with its proof posted could not be closed or paid by the engine).
 *
 * One place reads media for everyone: `read_slack_media` (the MCP tool), `POST /api/engine/media-read` (Genie
 * sends the bytes it downloaded with its own token) and the hardware-pay SOP run. All of it through OpenRouter
 * (`OPENROUTER_API_KEY`, the account the audio transcriber already uses), no new service.
 *
 * - **A picture** goes to a vision model (`OPENROUTER_VISION_MODEL`, Gemini Flash by default, a second model if
 *   the first fails) with an instruction to say only what is visible: no guess at what a part does, no claim it
 *   works. A picture over 8 MB is read from Slack's own 1024 px copy.
 * - **A video** goes to the same model as a video. If the model will not take it, the sound is transcribed
 *   with the speech models (`audioTools.viaModel`) and Slack's frame of it is described, and the answer says
 *   exactly that: `watched: false`, one frame and the sound. Never "watched" when it was not.
 * - **A recording** is transcribed.
 *
 * **A description is not proof.** Under the evidence rules a person's caption is the proof; this is what a
 * model saw, said as such on every answer, and never written as a caption. It reads only; the same file is
 * described once per process (`cached: true`).
 */
import * as slack from './slack';
import { viaModel } from './mcp/audioTools';

export const OPENROUTER_KEY_VAR = 'OPENROUTER_API_KEY';
const OPENROUTER_URL = (process.env.OPENROUTER_API_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
export const VISION_MODEL = process.env.OPENROUTER_VISION_MODEL?.trim() || 'google/gemini-3.8-flash';
export const VISION_FALLBACK_MODEL = process.env.OPENROUTER_VISION_FALLBACK_MODEL?.trim() || 'google/gemini-3.5-flash-lite';
/** The largest file read whole: a picture, or a video sent to the model as a video. */
export const MEDIA_MAX_BYTES = 25 * 1024 * 1024;
/** Past this a picture is read from Slack's 1024 px copy. */
export const IMAGE_WHOLE_MAX_BYTES = 8 * 1024 * 1024;
const MODEL_TIMEOUT_MS = 180_000;
export const NOT_PROOF = "A model's description of the file, not proof: under the evidence rules a person's caption is the proof. Never quote it as what the builder said. If this file is a builder's proof for a loop, run check_media_evidence now, before you answer: a description is not the check, and it is never left as a next step.";

export type MediaKind = 'image' | 'video' | 'audio';

/** Picture, video, recording, or null for anything else. Pure. */
export function mediaKindOf(contentType: string | null | undefined, name: string | null | undefined): MediaKind | null {
  const t = String(contentType ?? '').toLowerCase().split(';')[0].trim();
  const ext = String(name ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (t.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif'].includes(ext)) return 'image';
  if (t.startsWith('video/') || ['mp4', 'mov', 'webm', 'm4v', 'avi', 'mkv'].includes(ext)) return 'video';
  if (t.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'oga', 'flac', 'aiff', 'aif'].includes(ext)) return 'audio';
  return null;
}

/** The mime type to send a picture or video as. Pure. */
export function mimeFor(kind: MediaKind, contentType: string | null | undefined, name: string | null | undefined): string {
  const t = String(contentType ?? '').toLowerCase().split(';')[0].trim();
  if (t && t !== 'application/octet-stream' && t.startsWith(kind === 'image' ? 'image/' : kind === 'video' ? 'video/' : 'audio/')) return t;
  const ext = String(name ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  const by: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };
  return by[ext] ?? (kind === 'image' ? 'image/jpeg' : 'video/mp4');
}

/** The instruction to the model: what is visible, nothing more. Pure. */
export function promptFor(kind: 'image' | 'video', question?: string | null): string {
  const what = kind === 'image' ? 'this photo' : 'this video, from start to end, including what is said in it';
  const q = question && question.trim() ? ` The person reading your answer wants to know: "${question.trim().slice(0, 300)}". Answer that only from what is visible${kind === 'video' ? ' or audible' : ''}; if it cannot be told from the ${kind === 'image' ? 'photo' : 'video'}, say so.` : '';
  return (
    `Describe ${what} plainly, for a person who cannot see it. Say only what is actually visible${kind === 'video' ? ' or audible' : ''}: the objects, parts, wiring, labels and any text you can read, where things are, and${kind === 'video' ? ' what moves or changes and when (with rough times),' : ''} the setting. ` +
    `Do not guess what a part is for, do not say something works or is finished unless that is plainly shown, and do not name a brand or model unless it is written on it. If something is unclear, say it is unclear. ` +
    `Keep it under 200 words, in short sentences.${q}`
  );
}

export type Fail = { ok: false; reason: string; message: string; [k: string]: unknown };
export type Seen = { ok: true; text: string; model: string };

export async function ask(model: string, parts: unknown[], extra: Record<string, unknown> = {}, timeoutMs = MODEL_TIMEOUT_MS): Promise<Seen | Fail> {
  const key = process.env[OPENROUTER_KEY_VAR]?.trim();
  if (!key) return { ok: false, reason: 'not_configured', message: `${OPENROUTER_KEY_VAR} is not set on this server, so no picture or video can be read.` };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  let raw: string;
  try {
    res = await fetch(`${OPENROUTER_URL}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'BHA Engine Dashboard - Media read' },
      body: JSON.stringify({ model, temperature: 0, messages: [{ role: 'user', content: parts }], ...extra }),
      signal: controller.signal,
    });
    raw = await res.text();
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    return { ok: false, reason: 'model_unreachable', model, message: timedOut ? `The model did not answer within ${timeoutMs / 1000} seconds.` : `Could not reach OpenRouter: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    /* below */
  }
  const errMsg = (json?.error as { message?: string } | undefined)?.message;
  if (!res.ok || !json || errMsg) return { ok: false, reason: res.status === 402 ? 'model_billing' : 'model_error', status: res.status, model, message: `OpenRouter answered ${res.status}: ${(errMsg ?? raw).slice(0, 300)}` };
  const content = (json.choices as { message?: { content?: unknown } }[] | undefined)?.[0]?.message?.content;
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) return { ok: false, reason: 'model_empty', model, message: 'The model answered with nothing.' };
  return { ok: true, text, model };
}

/** The first model, then the second if the first could not do it (a billing refusal is the account's, not retried). */
async function askBoth(parts: unknown[]): Promise<(Seen | Fail) & { tried?: string[] }> {
  const first = await ask(VISION_MODEL, parts);
  if (first.ok || first.reason === 'not_configured' || first.reason === 'model_billing' || VISION_FALLBACK_MODEL === VISION_MODEL) return first;
  const second = await ask(VISION_FALLBACK_MODEL, parts);
  if (second.ok) return { ...second, tried: [VISION_MODEL, VISION_FALLBACK_MODEL] };
  return { ok: false, reason: 'all_models_failed', tried: [VISION_MODEL, VISION_FALLBACK_MODEL], message: `Both models failed. ${VISION_MODEL}: ${first.message} | ${VISION_FALLBACK_MODEL}: ${second.message}`.slice(0, 900) };
}

export const dataUrl = (mime: string, bytes: Buffer) => `data:${mime};base64,${bytes.toString('base64')}`;

export interface DescribeInput {
  bytes: Buffer;
  content_type?: string | null;
  name?: string | null;
  question?: string | null;
  /** A still of the video (Slack's frame), used when the model cannot take the video itself. */
  frame?: { bytes: Buffer; content_type?: string | null } | null;
}

/** Describe a picture or a video, or transcribe a recording, from its bytes. */
export async function describeBytes(i: DescribeInput): Promise<Record<string, unknown>> {
  const kind = mediaKindOf(i.content_type, i.name);
  const base = { name: i.name ?? null, bytes: i.bytes.length };
  if (!kind) return { ok: false, reason: 'not_media', ...base, message: `${i.name ?? 'That file'} is not a picture, video or recording. Use read_slack_file for documents.` };
  if (i.bytes.length > MEDIA_MAX_BYTES && kind !== 'image') return { ok: false, reason: 'too_large', kind, ...base, limit: MEDIA_MAX_BYTES, message: `${i.name ?? 'The file'} is ${Math.round(i.bytes.length / 1048576)} MB, over the ${MEDIA_MAX_BYTES / 1048576} MB that can be read.` };

  if (kind === 'audio') {
    const t = await viaModel(i.bytes, (i.name ?? '').toLowerCase().endsWith('.mp3') ? 'mp3' : 'm4a');
    if (!t.ok) return { ...t, kind, ...base };
    return { ok: true, kind, ...base, read: 'heard', transcript: t.text, model: t.model, watched: false, note: 'A recording: transcribed by a model, so names and unusual words may be misheard.' };
  }

  if (kind === 'image') {
    if (i.bytes.length > MEDIA_MAX_BYTES) return { ok: false, reason: 'too_large', kind, ...base, message: `${i.name ?? 'The picture'} is over ${MEDIA_MAX_BYTES / 1048576} MB and no smaller copy was given.` };
    const seen = await askBoth([{ type: 'text', text: promptFor('image', i.question) }, { type: 'image_url', image_url: { url: dataUrl(mimeFor('image', i.content_type, i.name), i.bytes) } }]);
    if (!seen.ok) return { ...seen, kind, ...base };
    return { ok: true, kind, ...base, read: 'seen', description: seen.text, model: seen.model, ...(seen.tried ? { fallback_used: true } : {}), note: NOT_PROOF };
  }

  // A video: watched whole where the model takes it.
  const watched = await askBoth([{ type: 'text', text: promptFor('video', i.question) }, { type: 'video_url', video_url: { url: dataUrl(mimeFor('video', i.content_type, i.name), i.bytes) } }]);
  if (watched.ok) return { ok: true, kind, ...base, read: 'watched', watched: true, description: watched.text, model: watched.model, ...(watched.tried ? { fallback_used: true } : {}), note: NOT_PROOF };

  // Else one frame and the sound, and the answer says so.
  const frame = i.frame?.bytes?.length
    ? await askBoth([{ type: 'text', text: promptFor('image', i.question) }, { type: 'image_url', image_url: { url: dataUrl(mimeFor('image', i.frame.content_type, 'frame.jpg'), i.frame.bytes) } }])
    : null;
  const heard = i.bytes.length <= 20 * 1024 * 1024 ? await viaModel(i.bytes, 'm4a') : null;
  const frameText = frame && frame.ok ? frame.text : null;
  const heardText = heard && heard.ok ? heard.text : null;
  const noSpeech = !!heard && !heard.ok && heard.reason === 'no_speech';
  if (!frameText && !heardText && !noSpeech) {
    return { ok: false, reason: 'not_read', kind, ...base, watch_error: watched.message, message: `The video could not be watched (${watched.reason}), and no frame or sound could be read either.` };
  }
  return {
    ok: true,
    kind,
    ...base,
    read: 'frame_and_sound',
    watched: false,
    watch_error: watched.message.slice(0, 300),
    frame_description: frameText,
    transcript: heardText,
    ...(noSpeech ? { sound: 'no speech in it' } : {}),
    model: (frame && frame.ok ? frame.model : null) ?? (heard && heard.ok ? heard.model : null),
    note: `The video itself was not watched: only ${frameText ? 'one still frame' : 'no frame'} and ${heardText || noSpeech ? 'the sound' : 'no sound'} were read. ${NOT_PROOF}`,
  };
}

/** One answer per file and question for the life of the process. */
const done = new Map<string, Record<string, unknown>>();

/** Read a Slack file by id with the Bays token: files.info, then the file (or Slack's smaller copy), then describe it. */
export async function readSlackMedia(fileId: string, question?: string | null): Promise<Record<string, unknown>> {
  if (!/^F[A-Z0-9]{6,}$/.test(fileId)) return { ok: false, reason: 'not_a_slack_file_id', message: 'file_id must be a Slack file id, e.g. F0ABC123DEF.' };
  if (!slack.slackConfigured()) return { ok: false, reason: 'not_configured', message: `${slack.SLACK_TOKEN_VAR} is not set on this server, so no Slack file can be read.` };
  const key = `${fileId}|${question ?? ''}`;
  const hit = done.get(key);
  if (hit) return { ...hit, cached: true };

  const r = await slack.botCall('files.info', { file: fileId }, 'form');
  if (!r.ok || !r.file) {
    const err = String(r.error ?? 'unknown');
    return { ok: false, reason: err === 'file_not_found' || err === 'file_deleted' ? 'file_not_found' : 'not_authorised', file_id: fileId, message: `Slack would not describe file ${fileId}: ${err}.` };
  }
  const f = r.file as Record<string, unknown>;
  const s = (k: string) => (typeof f[k] === 'string' ? (f[k] as string) : '');
  const name = s('name') || s('title') || fileId;
  const mime = s('mimetype');
  const size = typeof f.size === 'number' ? (f.size as number) : null;
  const kind = mediaKindOf(mime, name);
  if (!kind) return { ok: false, reason: 'not_media', file_id: fileId, name, message: `${name} is ${mime || 'not a picture, video or recording'}. Use read_slack_file for documents.` };

  let url = s('url_private_download') || s('url_private');
  let fromCopy: string | null = null;
  if (kind === 'image' && size !== null && size > IMAGE_WHOLE_MAX_BYTES) {
    const thumb = s('thumb_1024') || s('thumb_960') || s('thumb_720');
    if (thumb) {
      url = thumb;
      fromCopy = "Slack's 1024 px copy";
    }
  }
  let frame: DescribeInput['frame'] = null;
  if (kind === 'video') {
    const still = s('thumb_video');
    if (still && slack.isSlackFileUrl(still)) {
      const d = await slack.download(still);
      if (d.ok) frame = { bytes: d.bytes, content_type: d.content_type };
    }
    if (size !== null && size > MEDIA_MAX_BYTES) {
      // Too large to send whole: the frame, and the sound from Slack's own aac copy where it has one.
      const aac = s('aac');
      const sound = aac && slack.isSlackFileUrl(aac) ? await slack.download(aac) : null;
      const heard = sound && sound.ok ? await viaModel(sound.bytes, 'aac') : null;
      const seen = frame ? await describeBytes({ bytes: frame.bytes, content_type: frame.content_type, name: 'frame.jpg', question }) : null;
      const out = {
        ok: !!((seen && seen.ok) || (heard && heard.ok)),
        kind,
        file_id: fileId,
        name,
        bytes: size,
        read: 'frame_and_sound',
        watched: false,
        frame_description: seen && seen.ok ? seen.description : null,
        transcript: heard && heard.ok ? heard.text : null,
        reason: (seen && seen.ok) || (heard && heard.ok) ? undefined : 'too_large',
        note: `${name} is over ${MEDIA_MAX_BYTES / 1048576} MB, so the video itself was not watched: only ${seen && seen.ok ? 'one still frame' : 'no frame'} and ${heard && heard.ok ? 'the sound' : 'no sound'} were read. ${NOT_PROOF}`,
      };
      if (out.ok) done.set(key, out);
      return out;
    }
  }
  if (!url || !slack.isSlackFileUrl(url)) return { ok: false, reason: 'not_authorised', file_id: fileId, name, message: 'Slack gave no address the file can be downloaded from.' };
  const d = await slack.download(url);
  if (!d.ok) return { ok: false, reason: d.outcome, file_id: fileId, name, message: d.message };
  const out = await describeBytes({ bytes: d.bytes, content_type: fromCopy ? 'image/jpeg' : mime || d.content_type, name, question, frame });
  const answer: Record<string, unknown> = { ...out, file_id: fileId, name, ...(fromCopy ? { read_from: fromCopy } : {}), ...(typeof f.permalink === 'string' ? { permalink: f.permalink } : {}) };
  if (answer.ok === true) {
    if (done.size >= 200) done.delete(done.keys().next().value as string);
    done.set(key, answer);
  }
  return answer;
}
