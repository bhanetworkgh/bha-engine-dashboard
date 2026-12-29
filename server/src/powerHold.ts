/**
 * A device that must stay off (29 Dec 2026, Destiny — Jason's CAB-02 fuse doctrine, C0BN30RU3UK 1798567630.636719,
 * LOOP-1798138947922-QA64: while F2 and F3 are not fitted, CAB-02 on the rack is fully unpowered; any reporting
 * device is a safety violation). A planned window with `must_stay_off` says so. Its offline incidents are planned,
 * as in any window; a reading from a covered device inside it is flagged here: one post in the loop's own thread
 * (Source Link) and one line on the loop's decision_log, once when power appears and again every REPEAT_H while it
 * stays. vFarm cannot say rack or dry bench, so the flag says to answer if it is on the bench. The window ends when
 * the fuses are logged fitted (set_monitoring_window, action end).
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import { postAsGenie } from './genieSlack';
import * as slack from './slack';
import { appendTo } from './mcp/writeTools';
import { deviceMatches, type MonitoringWindow } from './monitoringWindows';

/** Readings this long after the window starts are flagged; a gap this long is a new power-on; a continuing one repeats. */
export const RULE = { grace_min: 2, gap_min: 15, repeat_h: 6 } as const;
const DESTINY = 'U0AEW3TBYH1';

export type Held = MonitoringWindow & { flagged_at: string | null; power_seen_at: string | null };
export type Reading = { device_id: string; read_at: string };

/** What the readings show for one window: the covered devices powered, the newest reading, and whether to flag now. Pure. */
export function judge(w: Held, readings: Reading[], now: number): { devices: string[]; newest: string; flag: boolean } | null {
  const from = Date.parse(w.starts_at) + RULE.grace_min * 60_000;
  const to = Math.min(Date.parse(w.ends_at), w.ended_at ? Date.parse(w.ended_at) : Infinity);
  const hit = readings.filter((r) => {
    const t = Date.parse(r.read_at);
    return t >= from && t < to && deviceMatches(w.devices, r.device_id);
  });
  if (!hit.length) return null;
  const newest = hit.reduce((a, b) => (Date.parse(b.read_at) > Date.parse(a.read_at) ? b : a)).read_at;
  const seen = w.power_seen_at ? Date.parse(w.power_seen_at) : null;
  if (seen !== null && Date.parse(newest) <= seen) return null;
  // A new power-on: nothing flagged yet, or the first reading since the last one seen is more than the gap later.
  const first = Math.min(...hit.map((r) => Date.parse(r.read_at)).filter((t) => seen === null || t > seen));
  const again = seen === null || !w.flagged_at || first - seen > RULE.gap_min * 60_000 || now - Date.parse(w.flagged_at) >= RULE.repeat_h * 3_600_000;
  return { devices: [...new Set(hit.map((r) => r.device_id))].sort(), newest, flag: again };
}

const at = (iso: string) => `${new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} IST`;

/** The words of one flag. Pure. */
export function flagText(w: Pick<Held, 'window_id' | 'loop_id' | 'reason'>, devices: string[], newest: string): string {
  const named = devices.slice(0, 6).join(', ') + (devices.length > 6 ? ` and ${devices.length - 6} more` : '');
  return `SAFETY VIOLATION (fuse_doctrine_violation)${w.loop_id ? ` on ${w.loop_id}` : ''}: ${devices.length} device(s) that must be unpowered reported at ${at(newest)}: ${named}. Rule (${w.window_id}): ${w.reason} Unplug every supply and post the time it went off. If it is on the dry bench and you posted before plugging in, say so here.`;
}

/** The channel and thread of a Slack message link, or null. Pure. */
export function threadOf(link: unknown): { channel: string; ts: string } | null {
  const m = String(link ?? '').match(/\/archives\/([CG][A-Z0-9]+)\/p(\d{10})(\d{6})/);
  if (!m) return null;
  const parent = String(link).match(/[?&]thread_ts=(\d+\.\d+)/);
  return { channel: m[1], ts: parent ? parent[1] : `${m[2]}.${m[3]}` };
}

const ISO = (c: string) => `to_char(${c} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** One pass over the must-stay-off windows. A flag that could not be delivered is left to the next pass. */
export async function sweep(now = Date.now()): Promise<{ checked: number; flagged: string[]; failed: string[] }> {
  const windows = (await query<Held>(
    `SELECT window_id, farm_id, devices, covers_feed, ${ISO('starts_at')} AS starts_at, ${ISO('ends_at')} AS ends_at, loop_id, reason, set_by,
            ${ISO('ended_at')} AS ended_at, ${ISO('flagged_at')} AS flagged_at, ${ISO('power_seen_at')} AS power_seen_at
       FROM engine_monitoring_windows WHERE must_stay_off AND ended_at IS NULL AND ends_at > now()`,
  )).rows;
  const flagged: string[] = [];
  const failed: string[] = [];
  for (const w of windows) {
    const readings = (await query<Reading>(
      `SELECT device_id, ${ISO('read_at')} AS read_at FROM engine_vfarm_readings
        WHERE farm_id = $1 AND NOT synthetic AND read_at >= $2 AND read_at > coalesce($3::timestamptz, '-infinity') AND read_at <= now() + interval '5 minutes'`,
      [w.farm_id, w.starts_at, w.power_seen_at],
    )).rows;
    const v = judge(w, readings, now);
    if (!v) continue;
    if (v.flag) {
      const text = flagText(w, v.devices, v.newest);
      const loop = w.loop_id
        ? (await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [w.loop_id])).rows[0]
        : undefined;
      const thread = threadOf(loop?.fields['Source Link']);
      let told = false;
      let why = 'no loop thread';
      if (thread) {
        const g = await postAsGenie(thread.channel, text, [], undefined, { thread_ts: thread.ts, guarded: true });
        told = g.ok;
        if (!g.ok) why = g.error;
      }
      if (!told) {
        // Never silent: the steward gets it from Bays, and the reason the thread did not.
        const d = await slack.dm(DESTINY, `${text}\n(Not posted in the loop's thread: ${why})`);
        told = d.ok;
        if (!d.ok) why = `${why}; ${d.detail}`;
      }
      if (!told) {
        console.error(`[power-hold] ${w.window_id} not delivered: ${why}`);
        failed.push(w.window_id);
        continue;
      }
      await query(`UPDATE engine_monitoring_windows SET flagged_at = now(), power_seen_at = $2 WHERE window_id = $1`, [w.window_id, v.newest]);
      flagged.push(w.window_id);
      await engineEvents.record({ event_type: 'fuse_doctrine_violation', subject_id: w.loop_id ?? w.window_id, lane: 'VFARM_HARDWARE', actor: 'power-hold', source_ref: w.window_id, detail: { devices: v.devices, newest_reading: v.newest } }).catch((e) => console.error(`[power-hold] event not recorded: ${(e as Error).message}`));
      if (loop && w.loop_id) {
        const next = appendTo(loop.fields.decision_log, [`${new Date(now).toISOString().slice(0, 10)} (engine, power hold ${w.window_id}): ${text}`]);
        if (next.ok) await engineWrite.patchRecord('loops', loop.id, { decision_log: next.value }, { endpoint: 'timer:power_hold', method: 'TIMER', key_label: 'in-process', t0: Date.now() }, w.loop_id).catch((e) => console.error(`[power-hold] ${w.loop_id} not written: ${(e as Error).message}`));
        else console.error(`[power-hold] ${w.loop_id} not written: ${next.message}`);
      }
    } else {
      await query(`UPDATE engine_monitoring_windows SET power_seen_at = $2 WHERE window_id = $1`, [w.window_id, v.newest]);
    }
  }
  return { checked: windows.length, flagged, failed };
}
