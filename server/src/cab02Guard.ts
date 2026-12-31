/**
 * The CAB-02 fuse doctrine guard (29 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798565794.286989 and C0BN30RU3UK
 * 1798567630.636719, decision watch DW-1798567678491-L9LT, SOP ce26b795).
 *
 * While F2 and F3 are not logged fitted, CAB-02 on the rack is fully unpowered. So any reading or hardware event a
 * cab02* device sends is a safety violation (`fuse_doctrine_violation`): posted in the QA64 thread, written on QA64,
 * MX6S and 940Q, and recorded as one engine event. The board going offline is planned in the same period, so the
 * guard keeps a planned window on those devices (the twin then posts no offline card and counts no downtime).
 * vFarm's own "device silent" alerts are vFarm's and still fire.
 *
 * Two fields on MX6S lift it, both set by update_record:
 *   cab02_f2_f3_fitted  a Slack message link or EV id showing both fuses fitted. The guard stops.
 *   cab02_dry_bench     "<Slack link to the post made before plug-in> until <ISO time>". Reports between the
 *                       post's own time and that time are bench work, only if that post carries a photo (Jason,
 *                       30 Dec, C0BN30RU3UK 1798648069.166589). Anything else is "on the rack". The guard checks
 *                       that a picture is attached, never what it shows. A post it cannot read lifts nothing.
 *
 * It reads what arrived since the last pass (by arrival time, so a late snapshot is not missed). One alert per
 * power episode (a gap of 30 minutes starts a new one), and one more every 6 hours while it goes on. A pass whose
 * post or loop write fails does not move its mark, so the next pass tries again.
 */
import { query } from './pg';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import { postAsGenie } from './genieSlack';
import * as slack from './slack';
import { appendTo } from './mcp/writeTools';
import * as windows from './monitoringWindows';
import * as timers from './timers';

export const RULE = {
  class: 'fuse_doctrine_violation',
  /** Kavin's power-off post. Everything before it is already on the loops by hand. */
  from: '2026-12-29T16:45:22Z',
  qa: 'LOOP-1798138947922-QA64',
  fitLoop: 'LOOP-1797968491655-MX6S',
  loops: ['LOOP-1798138947922-QA64', 'LOOP-1797968491655-MX6S', 'LOOP-1795726507423-940Q'],
  channel: 'C0BN30RU3UK',
  thread: '1798138948.183249',
  tag: ['U0BNQGG020Y', 'U0AEW3TBYH1'],
  gapMs: 30 * 60_000,
  remindMs: 6 * 3600_000,
  windowMs: 30 * 24 * 3600_000,
} as const;

const STATE_KEY = 'cab02_guard.state';
const SET_BY = 'cab02-guard';
const CTX = { endpoint: 'timer:cab02_guard', method: 'TIMER', key_label: 'in-process' };

export type Report = { device_id: string; at: string };
export type Episode = { first: string; last: string; alerted: string };
export type Verdict = { violating: Report[]; first: string | null; last: string | null; alert: 'new' | 'reminder' | null; episode: Episode | null };

const PROOF = /https?:\/\/\S+\/archives\/[A-Z0-9]+\/p\d{16}\S*|\bEV-\d{10,}-[A-Z0-9]{4}\b/;

/** Pure: is the fit on record? Words alone ("not yet") never count. */
export function fitted(v: unknown): boolean {
  const s = typeof v === 'string' ? v.trim() : '';
  return !!s && PROOF.test(s) && !/\b(?:not|no|pending|planned|due)\b/i.test(s.replace(PROOF, ''));
}

/** Pure: the span a dry-bench declaration covers, from the post's own time to the time it names. Null if it is not one. */
export function benchSpan(v: unknown): { from: number; to: number } | null {
  const m = /\/archives\/[A-Z0-9]+\/p(\d{10})\d{6}\S*\s+until\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2}))/i.exec(typeof v === 'string' ? v : '');
  if (!m) return null;
  const from = Number(m[1]) * 1000;
  const to = Date.parse(m[2]);
  return Number.isFinite(to) && to > from ? { from, to } : null;
}

type Span = { from: number; to: number };
const covered = (span: Span, at: string) => Date.parse(at) >= span.from && Date.parse(at) <= span.to;

/** Pure: does this message carry a picture? */
export function hasPhoto(message: unknown): boolean {
  const files = (message as { files?: Array<{ mimetype?: string }> } | null)?.files;
  return Array.isArray(files) && files.some((f) => String(f?.mimetype ?? '').startsWith('image/'));
}

/** The declared span, only if the post it names can be read and carries a photo. Asked only when a report falls inside it. */
async function benchWithPhoto(v: unknown, reports: Report[]): Promise<{ span: Span | null; why: string | null }> {
  const span = benchSpan(v);
  if (!span || !reports.some((r) => covered(span, r.at))) return { span, why: null };
  const m = /\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})(\S*)/.exec(String(v))!;
  const ts = `${m[2]}.${m[3]}`;
  const thread = /[?&]thread_ts=(\d{10}\.\d{6})/.exec(m[4])?.[1] ?? ts;
  const tokens: Array<string | undefined> = [undefined];
  const ns = slack.northStarToken();
  if (ns) tokens.push(ns);
  let error = '';
  for (const token of tokens) {
    const r = await slack.botCall('conversations.replies', { channel: m[1], ts: thread, oldest: ts, latest: ts, inclusive: true, limit: 50 }, 'form', token);
    if (!r.ok) {
      error = String(r.error);
      continue;
    }
    const post = ((r.messages as Array<{ ts?: string }>) ?? []).find((x) => x.ts === ts);
    return hasPhoto(post) ? { span, why: null } : { span: null, why: post ? 'The declared dry-bench post has no photo.' : 'The declared dry-bench post is not in Slack.' };
  }
  return { span: null, why: `The declared dry-bench post could not be read (${error}).` };
}

/** Pure: what the newly arrived reports mean. */
export function judge(reports: Report[], bench: { from: number; to: number } | null, held: Episode | null): Verdict {
  const violating = reports
    .filter((r) => {
      const t = Date.parse(r.at);
      return t > Date.parse(RULE.from) && !(bench && t >= bench.from && t <= bench.to);
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!violating.length) return { violating, first: null, last: null, alert: null, episode: held };
  const first = violating[0].at;
  const last = violating[violating.length - 1].at;
  if (!held || Date.parse(first) - Date.parse(held.last) > RULE.gapMs) return { violating, first, last, alert: 'new', episode: { first, last, alerted: last } };
  const latest = Date.parse(last) > Date.parse(held.last) ? last : held.last;
  const remind = Date.parse(latest) - Date.parse(held.alerted) >= RULE.remindMs;
  return { violating, first, last, alert: remind ? 'reminder' : null, episode: { first: held.first, last: latest, alerted: remind ? latest : held.alerted } };
}

const ist = (iso: string) => `${new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso))} IST`;

/** Pure: the words posted and written. */
export function words(v: Verdict, why: string | null = null): { post: string; line: string } {
  const devices = [...new Set(v.violating.map((r) => r.device_id))].sort();
  const named = devices.length > 6 ? `${devices.slice(0, 6).join(', ')} and ${devices.length - 6} more` : devices.join(', ');
  const since = v.episode?.first ?? v.first!;
  const what = `CAB-02 is reporting while F2/F3 are not logged fitted and no dry-bench post covers it: ${named}. ${v.alert === 'reminder' ? `Still reporting at ${ist(v.last!)}, since ${ist(since)}.` : `First report ${ist(v.first!)}, latest ${ist(v.last!)}.`}${why ? ` ${why}` : ''}`;
  return {
    post: `${RULE.tag.map((u) => `<@${u}>`).join(' ')} *CAB-02 safety violation* (${RULE.class}). ${what} Disconnect 240 V, 12 V and USB now and post the time here. If it is on the dry bench, post that with a photo of it off the rack before the next plug-in.`,
    line: `(engine, ${RULE.class}): SAFETY VIOLATION. ${what}`,
  };
}

async function loopFields(loopId: string): Promise<{ id: string; fields: Record<string, unknown> } | null> {
  const r = await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id::text AS id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [loopId]);
  return r.rows[0] ?? null;
}

async function arrivedSince(mark: string): Promise<Report[]> {
  const r = await query<{ device_id: string; at: Date }>(
    `SELECT device_id, read_at AS at FROM engine_vfarm_readings
       WHERE lower(device_id) LIKE 'cab02%' AND synthetic = false AND received_at > $1 AND read_at > $2
     UNION
     SELECT device_id, at FROM engine_vfarm_history
       WHERE section = 'hw_events' AND lower(device_id) LIKE 'cab02%' AND synthetic = false AND first_seen_at > $1 AND at > $2`,
    [mark, RULE.from],
  );
  return r.rows.map((x) => ({ device_id: x.device_id, at: new Date(x.at).toISOString() }));
}

/** The planned window that makes CAB-02 offline expected while the fuses are out; ended once they are in. */
async function keepWindow(isFitted: boolean): Promise<void> {
  if (isFitted) {
    await query(
      `UPDATE engine_monitoring_windows SET ended_at = now(), ended_by = $1, end_reason = 'F2 and F3 logged fitted'
        WHERE (set_by = $1 OR (loop_id = $2 AND 'cab02*' = ANY(devices))) AND ended_at IS NULL AND ends_at > now()`,
      [SET_BY, RULE.qa],
    );
    return;
  }
  const farms = await query<{ farm_id: string }>(`SELECT DISTINCT farm_id FROM engine_vfarm_devices WHERE lower(device_id) LIKE 'cab02%' AND farm_id IS NOT NULL`);
  for (const { farm_id } of farms.rows) {
    // A window somebody already set on these devices (set_monitoring_window) is the window; a second is never added.
    const held = await query(`SELECT 1 FROM engine_monitoring_windows WHERE farm_id = $1 AND 'cab02*' = ANY(devices) AND ended_at IS NULL AND ends_at > now() + interval '1 day'`, [farm_id]);
    if (held.rows.length) continue;
    const first = !(await query(`SELECT 1 FROM engine_monitoring_windows WHERE set_by = $1 AND farm_id = $2`, [SET_BY, farm_id])).rows.length;
    const starts = first ? RULE.from : new Date().toISOString();
    const w: windows.MonitoringWindow = {
      window_id: windows.newWindowId(), farm_id, devices: ['cab02*'], covers_feed: false, starts_at: starts,
      ends_at: new Date(Date.now() + RULE.windowMs).toISOString(), loop_id: RULE.qa,
      reason: 'CAB-02 fuse doctrine: unpowered until F2 and F3 are logged fitted, so offline is planned (Jason, 29 Dec 2026).', set_by: SET_BY,
    };
    await query(
      `INSERT INTO engine_monitoring_windows (window_id, farm_id, devices, covers_feed, starts_at, ends_at, loop_id, reason, set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [w.window_id, w.farm_id, w.devices, w.covers_feed, w.starts_at, w.ends_at, w.loop_id, w.reason, w.set_by],
    );
    await windows.backfill(w);
  }
}

/** Each step once per episode alert; a failed step gives its claim back so the next pass runs it again. */
async function once(key: string, step: () => Promise<string | null>): Promise<string | null> {
  const claim = await engineEvents.record({ event_type: 'cab02_guard_step', subject_id: key, lane: 'VFARM_HARDWARE', actor: SET_BY, dedupe_key: key });
  if (!claim.recorded) return null;
  let err: string | null;
  try {
    err = await step();
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }
  if (err) await query('DELETE FROM engine_events WHERE dedupe_key = $1', [key]);
  return err;
}

async function post(text: string): Promise<string | null> {
  const g = await postAsGenie(RULE.channel, text, [], undefined, { thread_ts: RULE.thread, guarded: true });
  if (g.ok) return null;
  const b = await slack.botCall('chat.postMessage', { channel: RULE.channel, thread_ts: RULE.thread, text });
  return b.ok ? null : `genie: ${g.error}; bays: ${b.error}`;
}

async function logOnLoop(loopId: string, line: string): Promise<string | null> {
  const row = await loopFields(loopId);
  if (!row) return `${loopId} is not held`;
  const next = appendTo(row.fields.decision_log, [line]);
  if (!next.ok) return next.message;
  await engineWrite.patchRecord('loops', row.id, { decision_log: next.value }, { ...CTX, t0: Date.now() }, loopId);
  return null;
}

export async function run(now = new Date()): Promise<{ state: 'fitted' | 'watching'; alert: Verdict['alert']; reports: number; errors: string[] }> {
  const fit = await loopFields(RULE.fitLoop);
  // Without the loop the guard cannot know the fuses are in, so it keeps watching.
  const isFitted = fitted(fit?.fields.cab02_f2_f3_fitted);
  await keepWindow(isFitted);
  const raw = await query<{ value: string }>('SELECT value FROM meta WHERE key = $1', [STATE_KEY]);
  const held = raw.rows[0] ? (JSON.parse(raw.rows[0].value) as { mark: string; episode: Episode | null }) : { mark: RULE.from as string, episode: null };
  // Taken before the read, less a minute for a snapshot still being written: a row may be judged twice, never skipped.
  const mark = new Date(now.getTime() - 60_000).toISOString();
  const reports = isFitted ? [] : await arrivedSince(held.mark);
  const bench = await benchWithPhoto(fit?.fields.cab02_dry_bench, reports);
  const v = judge(reports, bench.span, held.episode);
  const errors: string[] = [];
  if (v.alert) {
    const { post: text, line } = words(v, bench.why);
    const key = `cab02:${v.alert}:${v.alert === 'new' ? v.first : v.episode!.alerted}`;
    const posted = await once(`${key}:post`, () => post(text));
    if (posted) errors.push(`not posted: ${posted}`);
    for (const loop of RULE.loops) {
      const err = await once(`${key}:${loop}`, () => logOnLoop(loop, `${now.toISOString().slice(0, 10)} ${line}`));
      if (err) errors.push(`not written on ${loop}: ${err}`);
    }
    await engineEvents.record({ event_type: RULE.class, subject_id: RULE.qa, lane: 'VFARM_HARDWARE', actor: SET_BY, dedupe_key: key, detail: { alert: v.alert, first: v.first, last: v.last, reports: v.violating.length, errors } });
  }
  const next = { mark: errors.length ? held.mark : mark, episode: errors.length ? held.episode : v.episode, last_pass_at: now.toISOString(), fitted: isFitted, errors };
  await query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [STATE_KEY, JSON.stringify(next)]);
  return { state: isFitted ? 'fitted' : 'watching', alert: v.alert, reports: v.violating.length, errors };
}

/**
 * The drill (Jason's bar on DW-1798567678491-L9LT): both cases judged on the live records, without powering CAB-02.
 * "off" reads the real reports since the power-off. "on rack" is one made-up report held only in memory: nothing is
 * stored as a reading, nothing is posted and no loop is written. One event, marked test_forced.
 */
export async function drill(now = new Date()) {
  const fit = await loopFields(RULE.fitLoop);
  const isFitted = fitted(fit?.fields.cab02_f2_f3_fitted);
  const real = isFitted ? [] : await arrivedSince(RULE.from);
  const { span: bench } = await benchWithPhoto(fit?.fields.cab02_dry_bench, [...real, { device_id: 'cab02_esp32', at: now.toISOString() }]);
  const off = judge(real, bench, null);
  const forced = judge(isFitted ? [] : [{ device_id: 'cab02_esp32', at: now.toISOString() }], bench, null);
  const out = {
    fitted: isFitted,
    off: { proof_type: 'live_natural', reports_since_power_off: off.violating.length, violation: off.alert !== null },
    on_rack_forced: { proof_type: 'test_forced', violation: forced.alert !== null, would_write: forced.alert ? words(forced).line : null },
  };
  await engineEvents.record({ event_type: 'cab02_guard_drill', subject_id: RULE.qa, lane: 'VFARM_HARDWARE', actor: SET_BY, dedupe_key: `cab02:drill:${now.toISOString()}`, detail: { proof_type: 'test_forced', ...out } });
  return out;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    timers.beat('cab02 guard');
    if (busy) return;
    busy = true;
    run().then((r) => { if (r.errors.length) console.error(`[cab02-guard] ${r.errors.join('; ')}`); else if (r.alert) console.log(`[cab02-guard] ${r.alert} violation, ${r.reports} report(s)`); })
      .catch((e) => console.error(`[cab02-guard] pass failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  };
  setTimeout(tick, 60_000).unref();
  timer = timers.every(tick, 2 * 60_000);
  timer.unref();
}
