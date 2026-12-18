/**
 * Media intake: every image and video a person posts in a watched channel goes straight to the bucket.
 *
 * Destiny, 17 Dec 2026 (LOOP-1797511169586-S2ZV, gate BG-1797511226989-O2X9; Jason approved the bucket on 15 Dec): when
 * a builder sends pictures and videos he wants all of them in the bucket, so the Media Twin can read them and use them
 * in posts, rendered videos and generated images, with nobody tagging anyone.
 *
 * How it runs: n8n's `Bays — Front Door` already receives every Slack event and checks Slack's signature, which this
 * server cannot (it has no Slack signing secret). Front Door forwards a `file_shared` or file-carrying message event
 * here with `x-dashboard-key`, and this module does the rest. Nothing here is awaited by Slack's reply.
 *
 * What it does, in order, and what it never does:
 *  - Only a channel on the watch list: every builder's log channel (read from their own logs' Builder Channel ID), the
 *    rows in `engine_media_intake_channels` (vFarm, Media, any other), and #bha-builder-sandbox, always.
 *  - Only `image/*` and `video/*`. Anything else is left alone.
 *  - Each Slack file once. A repeat event, or two events for one file, stores it once (unique index plus an in-flight
 *    guard), and a file already stored answers with its object.
 *  - The uploader must be Destiny, Jason or someone with a Builder Profile (the file-record rule); anyone else is
 *    skipped and said so, never stored under a guess.
 *  - The file gets a file record (FA-) on the loop its message names (a LOOP- id that is held), else on the catch-all
 *    intake loop, so a file is never loose.
 *  - The object stays `uploaded`: STORED, readable by the Media Twin's own door, never proof and never approved for a
 *    post. Linking (caption of 20+ characters from the uploader and a text EV) is still `bigMedia.link`'s rule; this
 *    module never calls it. An object nobody links is removed after 30 days by the existing sweep.
 *  - A failure is an answer, never silence: `ok: false` with the reason, and one event.
 */
import { query } from './pg';
import * as slack from './slack';
import * as fileAssets from './fileAssets';
import * as bigMedia from './bigMedia';
import * as engineEvents from './engineEvents';

/** The loop a file lands on when its message names none (Destiny owns it). */
export const CATCH_ALL_LOOP = 'LOOP-1797511169586-S2ZV';
/** #bha-builder-sandbox: testing is always allowed there (Destiny, standing rule). */
export const SANDBOX_CHANNEL = 'C0ATTFED35E';
const LOOP_IN_TEXT = /LOOP-\d{10,}-[A-Z0-9]{4}/g;
const MEDIA = /^(image|video)\//i;

export type Kind = 'builder_log' | 'vfarm' | 'media' | 'sandbox' | 'other';

export interface IntakeInput {
  slack_file: string;
  channel: string;
  /** The message the file came with, for a LOOP- id. */
  text?: string;
  ts?: string;
  /** Slack's own user id of the poster. */
  user: string;
  dry_run?: boolean;
}

const inFlight = new Map<string, Promise<Record<string, unknown>>>();

/** Which kind of channel this is; null only for a non-channel id or one switched off. */
export async function watchedKind(channel: string): Promise<Kind | null> {
  if (!/^[CG][A-Z0-9]{6,}$/.test(channel)) return null;
  if (channel === SANDBOX_CHANNEL) return 'sandbox';
  const row = await query<{ kind: Kind; active: boolean }>(`SELECT kind, active FROM engine_media_intake_channels WHERE channel_id = $1`, [channel]);
  if (row.rows[0]) return row.rows[0].active ? row.rows[0].kind : null; // a channel switched off stays off
  const log = await query(`SELECT 1 FROM engine_codex_submissions WHERE fields->>'Builder Channel ID' = $1 LIMIT 1`, [channel]).catch(() => ({ rows: [] as unknown[] }));
  // Any channel the Bays bot is in (it only receives events for those); DMs (D…) stay out.
  return log.rows.length ? 'builder_log' : 'other';
}

async function loopFor(text: string | undefined): Promise<{ loop: string; named: boolean }> {
  const ids = [...new Set((text ?? '').match(LOOP_IN_TEXT) ?? [])];
  if (ids.length) {
    const held = await query<{ natural_id: string }>(`SELECT DISTINCT natural_id FROM engine_loops WHERE natural_id = ANY($1::text[])`, [ids]);
    const first = ids.find((i) => held.rows.some((r) => r.natural_id === i));
    if (first) return { loop: first, named: true };
  }
  return { loop: CATCH_ALL_LOOP, named: false };
}

async function say(type: string, file: string, detail: Record<string, unknown>): Promise<void> {
  await engineEvents.record({ event_type: type, subject_id: file, lane: 'MEDIA', actor: 'media-intake', detail }).catch((e) => console.error(`[media-intake] event ${type} not written: ${e instanceof Error ? e.message : String(e)}`));
}

async function run(i: IntakeInput): Promise<Record<string, unknown>> {
  const file = String(i.slack_file ?? '').trim();
  if (!/^F[A-Z0-9]{6,}$/.test(file)) return { ok: false, reason: 'bad_slack_file', message: 'slack_file must be a Slack file id (F...).' };
  const channel = String(i.channel ?? '').trim();
  const kind = await watchedKind(channel);
  if (!kind) return { ok: true, stored: false, skipped: 'channel_not_watched', channel };

  const held = await query<{ object_id: string; status: string }>(`SELECT object_id, status FROM engine_media_objects WHERE slack_file = $1 AND status IN ('pending','uploaded','linked') ORDER BY created_at DESC LIMIT 1`, [file]);
  if (held.rows[0]) return { ok: true, stored: true, already: true, object_id: held.rows[0].object_id, status: held.rows[0].status };

  if (!slack.slackConfigured()) return { ok: false, reason: 'not_configured', message: `${slack.SLACK_TOKEN_VAR} is not set on this server.` };
  const info = await slack.botCall('files.info', { file }, 'form');
  if (!info.ok || !info.file || typeof info.file !== 'object') return { ok: false, reason: 'slack_file_unreadable', message: `Slack would not describe ${file}: ${String(info.error ?? 'unknown')}.` };
  const f = info.file as Record<string, unknown>;
  const mime = String(f.mimetype ?? '');
  if (!MEDIA.test(mime)) return { ok: true, stored: false, skipped: 'not_image_or_video', mimetype: mime };

  const uploader = String(f.user ?? i.user ?? '').trim();
  try {
    await fileAssets.mustBePerson(uploader, 'uploader');
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    await say('media_intake_skipped', file, { reason: 'uploader_not_a_person', uploader, channel, why });
    return { ok: true, stored: false, skipped: 'uploader_not_a_person', uploader, message: why };
  }
  const { loop, named } = await loopFor(i.text);
  if (i.dry_run) return { ok: true, stored: false, dry_run: true, would_store: { slack_file: file, channel, kind, mimetype: mime, size: Number(f.size), uploader, loop, loop_named_in_message: named } };

  // The file record first (one per file), then the bytes.
  let assetId: string | null = null;
  try {
    const reg = await fileAssets.register(
      { slack_file: file, loop_ids: [loop], uploader_id: uploader, requester_user_id: uploader, slack_channel: channel, slack_ts: i.ts },
      { via: 'media-intake' },
    );
    assetId = reg.asset.asset_id;
  } catch (e) {
    const x = e as { reason?: string; extra?: { asset_id?: string } };
    if (x.reason === 'already_registered' && x.extra?.asset_id) assetId = x.extra.asset_id;
    else {
      await say('media_intake_failed', file, { step: 'file_record', channel, error: e instanceof Error ? e.message : String(e) });
      return { ok: false, reason: x.reason ?? 'file_record_failed', message: e instanceof Error ? e.message : String(e) };
    }
  }
  try {
    // Slack sometimes answers a fresh file with 0 bytes (seen 17 Dec); wait and ask again before giving up.
    let copied: Awaited<ReturnType<typeof bigMedia.fromSlack>> | undefined;
    for (let attempt = 1; ; attempt++) {
      try { copied = await bigMedia.fromSlack({ slack_file: file, requester_user_id: uploader, intake: true }); break; }
      catch (err) {
        const r = (err as { reason?: string }).reason;
        if (attempt >= 3 || (r !== 'size_mismatch' && r !== 'upload_failed')) throw err;
        await new Promise((res) => setTimeout(res, 2000 * attempt));
      }
    }
    const objectId = String((copied.object as { object_id?: string } | undefined)?.object_id ?? '');
    await query(`UPDATE engine_media_objects SET slack_file = $2, slack_channel = $3, intake = true, asset_id = $4 WHERE object_id = $1 AND status = 'uploaded'`, [objectId, file, channel, assetId]);
    await say('media_intake_stored', file, { object_id: objectId, asset_id: assetId, loop, loop_named_in_message: named, channel, kind, mimetype: mime, bytes: Number(f.size), checksum: (copied.checksum as { verified_sha256?: string } | undefined)?.verified_sha256 ?? null });
    return { ok: true, stored: true, object_id: objectId, asset_id: assetId, loop, loop_named_in_message: named, state: 'stored (not approved for posts)', checksum: copied.checksum };
  } catch (e) {
    const x = e as { reason?: string; message?: string };
    await say('media_intake_failed', file, { step: 'bucket_copy', channel, reason: x.reason, error: x.message ?? String(e) });
    return { ok: false, reason: x.reason ?? 'bucket_copy_failed', message: x.message ?? String(e), asset_id: assetId };
  }
}

/** Store one posted file. Two events for one file share one run. */
export async function ingest(i: IntakeInput): Promise<Record<string, unknown>> {
  const key = String(i.slack_file ?? '');
  const running = inFlight.get(key);
  if (running) return running;
  const p = run(i).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** The watch list: rows plus the builder log channels the logs themselves name. */
export async function channels(): Promise<Record<string, unknown>> {
  const rows = await query(`SELECT channel_id, label, kind, active, added_by, added_at FROM engine_media_intake_channels ORDER BY added_at DESC`);
  const logs = await query<{ ch: string }>(`SELECT DISTINCT fields->>'Builder Channel ID' AS ch FROM engine_codex_submissions WHERE NULLIF(fields->>'Builder Channel ID','') IS NOT NULL`).catch(() => ({ rows: [] as Array<{ ch: string }> }));
  return { ok: true, sandbox: SANDBOX_CHANNEL, rows: rows.rows, builder_log_channels: logs.rows.map((r) => r.ch), catch_all_loop: CATCH_ALL_LOOP };
}

export async function setChannel(i: { channel_id: string; kind?: Kind; label?: string; active?: boolean; requester_user_id: string }): Promise<Record<string, unknown>> {
  const who = i.requester_user_id;
  if (who !== fileAssets.DESTINY && who !== fileAssets.JASON) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason change the watch list.' };
  if (!/^[CG][A-Z0-9]{6,}$/.test(i.channel_id ?? '')) return { ok: false, reason: 'bad_channel', message: 'channel_id is a Slack channel id (C... or G...).' };
  const kind: Kind = (['builder_log', 'vfarm', 'media', 'sandbox', 'other'] as const).includes(i.kind as Kind) ? (i.kind as Kind) : 'other';
  await query(
    `INSERT INTO engine_media_intake_channels (channel_id, label, kind, active, added_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (channel_id) DO UPDATE SET label = COALESCE(EXCLUDED.label, engine_media_intake_channels.label), kind = EXCLUDED.kind, active = EXCLUDED.active`,
    [i.channel_id, i.label ?? null, kind, i.active !== false, who],
  );
  return { ok: true, channel_id: i.channel_id, kind, active: i.active !== false };
}
