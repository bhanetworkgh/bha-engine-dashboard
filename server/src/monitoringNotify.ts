/**
 * The Monitoring Twin tells a person, and keeps what they did (3 Dec 2026, Destiny — LOOP-1796244662836-V9JB,
 * gap 2 of SOP 369ba36e "vFarm P1 Monitoring Twin (Tomatoes)": one verified channel and one documented chain
 * signal -> incident -> notification -> action). Until this the twin opened an incident and mirrored it to the
 * ledger, and nobody was told: INC-BAYS.MONITORING-1301 and -1302 opened and cleared overnight with no one asked.
 *
 * - A real-farm incident still open RULE.after_min after it opened is posted once, as Genie, in
 *   #bha-vfarm-monitoring-twin (moved there from #vfarm-alerts the same day, Destiny: vFarm's own alerts stay in
 *   #vfarm-alerts, the engine's here), tagging the VFARM_HARDWARE lane owner, as a Block Kit card.
 *   Waiting keeps the faults that clear on their own (most of them) from becoming noise.
 * - Each card carries a colour label (Destiny, 3 Dec 2026): red when a device or feed is down or the fault is
 *   critical, yellow for a warning. When it clears, one green line goes in that post's thread and the card itself
 *   is redrawn green.
 * - A person's reply in the thread is a `monitoring_alert_action` event; the first reply from the tagged owner
 *   (notify_to) is the action taken and is written on the incident (action_by, _text, _at, _link). Anyone else's
 *   reply, a nudge asking the owner what they did included, is kept as an event and never as the action
 *   (9 Dec 2026, Destiny: on IRIG his own ask to Jegan had been saved as the operator's action).
 * An incident inside a planned maintenance window (monitoringWindows, 4 Dec 2026) is never posted.
 * The post is claimed on the row before it goes to Slack and given back if Genie cannot post, so an alert is never
 * sent twice and never silently skipped. A simulated farm is never posted. Never throws.
 */
import { query } from './pg';
import { record } from './engineEvents';
import { postAsGenie, readThreadAsGenie } from './genieSlack';
import { LANE_OWNERS } from './writeGuards';
import { getMeta, setMeta } from './db';
import { recordUse, MONITORING_CLAIM } from './doctrineConsumer';

export const RULE = {
  /** Minutes an incident must stay open before anyone is told. */
  after_min: 15,
  /** Posts a pass may make, so a farm-wide drop cannot flood the channel. */
  max_per_pass: 5,
  /** This many devices on one farm due at once is one farm alert, never one each (Logstream's farm event rule). */
  farm_event_devices: 5,
  /** Tries before an alert is left with its error for a person. */
  max_attempts: 5,
  /** Replies are read for this long after the alert. */
  reply_window_h: 72,
} as const;

export const CHANNEL = () => process.env.MONITORING_ALERT_CHANNEL || 'C0B8JTE51PG'; // #bha-vfarm-monitoring-twin
const OWNER = () => LANE_OWNERS.VFARM_HARDWARE;
const PAGE = () => `${(process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/+$/, '')}/monitoring-twin`;
const WORKSPACE = 'https://bayshorizonnetwork.slack.com';

export interface AlertRow {
  incident_id: string;
  farm_id: string;
  device_id: string | null;
  kind: string;
  metric: string | null;
  severity: string;
  detail: string;
  last_value: number | null;
  range_min: number | null;
  range_max: number | null;
  stage: string | null;
  ledger_id: string | null;
  opened_at: string;
  farm_name?: string | null;
}

/** How long, in words a person reads at a glance. Pure. */
export function openFor(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 120) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hours`;
  return `${Math.round(h / 24)} days`;
}

const KIND_WORDS: Record<string, string> = {
  out_of_range: 'out of range',
  offline: 'offline',
  feed_silent: 'feed silent',
  ledger_refused: 'ledger refused writes',
  rover_pass: 'rover pass fault',
  relay_left_on: 'relay left on',
};

/** What the alert says. Pure. */
export function alertText(r: AlertRow, owner: string): string {
  const what = r.kind === 'out_of_range' ? `${r.metric ?? 'reading'} out of range` : KIND_WORDS[r.kind] ?? r.kind.replace(/_/g, ' ');
  const farm = r.farm_name || r.farm_id;
  const where = r.device_id ? `${r.device_id} on ${farm}` : farm;
  const lines = [`*Monitoring Twin: ${what}* (${r.severity})`, `${where}`];
  if (r.kind === 'out_of_range' && r.last_value != null) {
    const range = r.range_min != null || r.range_max != null ? ` against ${r.range_min ?? '?'} to ${r.range_max ?? '?'}` : '';
    lines.push(`Reading ${r.last_value}${range}${r.stage ? `, stage ${r.stage}` : ''}.`);
  } else if (r.detail) lines.push(r.detail.slice(0, 400));
  lines.push(`Open ${openFor(Date.now() - Date.parse(r.opened_at))}. Incident ${r.ledger_id ?? r.incident_id}. <${PAGE()}|Monitoring Twin>`);
  lines.push(`<@${owner}> please reply in this thread with what you checked or changed. Your reply is saved on the incident as the action taken.`);
  return lines.join('\n');
}

type Inline = { type: 'text'; text: string; style?: { bold?: boolean } } | { type: 'user'; user_id: string };
const t = (text: string, bold = false): Inline => (bold ? { type: 'text', text, style: { bold: true } } : { type: 'text', text });
const item = (label: string, value: string) => ({ type: 'rich_text_section', elements: [t(`${label}: `, true), t(value)] });
const list = (items: unknown[]) => ({ type: 'rich_text_list', style: 'bullet', indent: 0, elements: items });
const header = (text: string) => ({ type: 'header', text: { type: 'plain_text', text: text.length > 150 ? `${text.slice(0, 147)}...` : text, emoji: true } });

/** Colour labels (Destiny, 3 Dec 2026): red when something is down, yellow for a warning, green once it is back. */
export type Tone = 'red' | 'yellow' | 'green';
const DOT: Record<Tone, string> = { red: ':red_circle:', yellow: ':large_yellow_circle:', green: ':large_green_circle:' };
const DOWN = new Set(['offline', 'feed_silent', 'ledger_refused']);
/** Red for a device or feed that is down or a critical fault, yellow otherwise. Pure. */
export function toneOf(r: Pick<AlertRow, 'kind' | 'severity'>): Tone {
  return DOWN.has(r.kind) || r.severity === 'critical' ? 'red' : 'yellow';
}
export interface Cleared { at: string; reason: string | null }
const clearedLine = (c: Cleared, each = false) => ({
  type: 'rich_text',
  elements: [{ type: 'rich_text_section', elements: [t(`Back to normal${each ? ' on every device' : ''}: `, true), t(`cleared ${c.at.slice(0, 16).replace('T', ' ')} UTC${c.reason ? ` (${c.reason})` : ''}.`)] }],
});
const ask = (owner: string, each = false) => ({
  type: 'rich_text',
  elements: [{ type: 'rich_text_section', elements: [{ type: 'user', user_id: owner }, t(` please reply in this thread with what you checked or changed. Your reply is saved on ${each ? 'each incident' : 'the incident'} as the action taken.`)] }],
});
const button = () => ({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open Monitoring Twin', emoji: false }, url: PAGE() }] });

function what(r: AlertRow): string {
  const w = r.kind === 'out_of_range' ? `${r.metric ?? 'reading'} out of range` : KIND_WORDS[r.kind] ?? r.kind.replace(/_/g, ' ');
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** The alert as a Block Kit card: a header, the facts as a list, the ask with the owner tagged, a button. Pure. */
export function alertBlocks(r: AlertRow, owner: string, cleared?: Cleared): unknown[] {
  const farm = r.farm_name || r.farm_id;
  const items = [item('Where', r.device_id ? `${r.device_id} on ${farm}` : farm)];
  if (r.kind === 'out_of_range' && r.last_value != null) {
    items.push(item('Reading', `${r.last_value}${r.range_min != null || r.range_max != null ? `, range ${r.range_min ?? '?'} to ${r.range_max ?? '?'}` : ''}`));
    if (r.stage) items.push(item('Stage', r.stage));
  } else if (r.detail) items.push(item('Detail', r.detail.slice(0, 400)));
  items.push(item('Severity', r.severity));
  items.push(item('Open for', openFor(Date.now() - Date.parse(r.opened_at))));
  items.push(item('Incident', r.ledger_id ?? r.incident_id));
  const tone: Tone = cleared ? 'green' : toneOf(r);
  return [header(`${DOT[tone]} Monitoring Twin: ${what(r)}${cleared ? ' (cleared)' : ''}`), { type: 'rich_text', elements: [list(items)] }, cleared ? clearedLine(cleared) : ask(owner), button()];
}

/** A whole farm dropping as one card: every device as a list item. Pure. */
export function farmBlocks(farm: string, rows: AlertRow[], owner: string, cleared?: Cleared): unknown[] {
  const kinds = [...new Set(rows.map((r) => KIND_WORDS[r.kind] ?? r.kind))].join(', ');
  const devices = rows.map((r) => `${r.device_id ?? r.farm_id}${r.ledger_id ? ` (${r.ledger_id})` : ''}`);
  const shown = devices.slice(0, 30).map((d) => ({ type: 'rich_text_section', elements: [t(d)] }));
  if (devices.length > 30) shown.push({ type: 'rich_text_section', elements: [t(`and ${devices.length - 30} more`)] });
  return [
    header(`${DOT[cleared ? 'green' : rows.some((r) => toneOf(r) === 'red') ? 'red' : 'yellow']} Monitoring Twin: ${rows.length} devices ${kinds} on ${farm}${cleared ? ' (cleared)' : ''}`),
    { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [t('One alert for the whole farm, so it reads as one event.')] }, list(shown)] },
    cleared ? clearedLine(cleared, true) : ask(owner, true),
    button(),
  ];
}

/** The clear reply as a small card. Pure. */
export function clearBlocks(closedAt: string, reason: string | null): unknown[] {
  return [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'emoji', name: 'large_green_circle' }, t(' Back to normal: ', true), t(`cleared ${closedAt.slice(0, 16).replace('T', ' ')} UTC${reason ? ` (${reason})` : ''}.`)] }] }];
}

/** The thread line when it clears. Pure. */
export function clearText(closedAt: string, reason: string | null): string {
  return `Cleared ${closedAt.slice(0, 16).replace('T', ' ')} UTC${reason ? ` (${reason})` : ''}.`;
}

export interface SlackMsg { ts?: string; user?: string; bot_id?: string; subtype?: string; text?: string }

/** Replies a person posted in the alert's thread: not the alert, not a bot, not a system message. Pure. */
export function personReplies(messages: SlackMsg[], alertTs: string): SlackMsg[] {
  return messages.filter((m) => m.ts && m.ts !== alertTs && !m.bot_id && !m.subtype && m.user && m.text?.trim());
}

/** Whether a reply is the action taken: only the tagged owner's; with no owner recorded, any person's. Pure. */
export function isOwnerAction(user: string | undefined, owner: string | null): boolean {
  return !!user && (!owner || user === owner);
}

/** One alert for a whole farm dropping: every device named, one thread. Pure. */
export function farmText(farm: string, rows: AlertRow[], owner: string): string {
  const kinds = [...new Set(rows.map((r) => KIND_WORDS[r.kind] ?? r.kind))].join(', ');
  const devices = rows.map((r) => r.device_id ?? r.farm_id);
  const shown = devices.slice(0, 30).join(', ') + (devices.length > 30 ? ` and ${devices.length - 30} more` : '');
  return [
    `*Monitoring Twin: ${rows.length} devices ${kinds} on ${farm}*`,
    shown,
    `One alert for the whole farm, so it reads as one event. <${PAGE()}|Monitoring Twin>`,
    `<@${owner}> please reply in this thread with what you checked or changed. Your reply is saved on each incident as the action taken.`,
  ].join('\n');
}

/** Split what is due into farm events and single alerts. Pure. */
export function groupDue(rows: AlertRow[]): { farms: { farm: string; rows: AlertRow[] }[]; singles: AlertRow[] } {
  const byFarm = new Map<string, AlertRow[]>();
  for (const r of rows) byFarm.set(r.farm_id, [...(byFarm.get(r.farm_id) ?? []), r]);
  const farms: { farm: string; rows: AlertRow[] }[] = [];
  const singles: AlertRow[] = [];
  for (const [farm, list] of byFarm) {
    if (list.filter((r) => r.device_id).length >= RULE.farm_event_devices) farms.push({ farm, rows: list });
    else singles.push(...list);
  }
  return { farms, singles };
}

const link = (channel: string, ts: string, thread?: string) =>
  `${WORKSPACE}/archives/${channel}/p${ts.replace('.', '')}${thread && thread !== ts ? `?thread_ts=${thread}&cid=${channel}` : ''}`;

async function postFor(rows: AlertRow[], text: string, blocks: unknown[], failed: string[]): Promise<boolean> {
  const ids = rows.map((r) => r.incident_id);
  const claim = await query<{ incident_id: string }>(`UPDATE engine_monitoring_incidents SET notified_at = now() WHERE incident_id = ANY($1) AND notified_at IS NULL RETURNING incident_id`, [ids]);
  if (!claim.rowCount) return false;
  const claimed = claim.rows.map((x) => x.incident_id);
  const owner = OWNER();
  const res = await postAsGenie(CHANNEL(), text, blocks, undefined, { guarded: true });
  if (!res.ok) {
    // Genie not yet in the channel is a setup step a person takes, not a try used up.
    const setup = /not_in_channel|channel_not_found/.test(res.error);
    await query(`UPDATE engine_monitoring_incidents SET notified_at = NULL, notify_error = $2, notify_attempts = notify_attempts + $3 WHERE incident_id = ANY($1)`, [claimed, res.error.slice(0, 500), setup ? 0 : 1]);
    failed.push(`${claimed.join(', ')}: ${res.error}`);
    return false;
  }
  const channel = res.channel ?? CHANNEL();
  await query(
    `UPDATE engine_monitoring_incidents SET notify_channel = $2, notify_ts = $3, notify_to = $4, notify_error = NULL, notify_attempts = notify_attempts + 1 WHERE incident_id = ANY($1)`,
    [claimed, channel, res.ts, owner],
  );
  for (const r of rows.filter((x) => claimed.includes(x.incident_id))) {
    await record({ event_type: 'monitoring_alert_notified', subject_id: r.ledger_id ?? r.incident_id, lane: 'VFARM_HARDWARE', actor: 'monitoring-twin', detail: { incident_id: r.incident_id, ledger_id: r.ledger_id, channel, ts: res.ts, told: owner, via: 'slack', shared_with: claimed.length, link: link(channel, res.ts) }, dedupe_key: `monitoring_alert_notified:${r.incident_id}:${channel}` }).catch(() => undefined);
    // A real-farm alert told to a person is a real use of B93H 1.1/1.2 (SE8L consumer evidence, Jason 3 Dec 2026).
    await recordUse({ actor: 'monitoring-twin', ...MONITORING_CLAIM, surface: 'vfarm', ref: r.incident_id, lane: 'VFARM_HARDWARE', context: { farm_id: r.farm_id, ledger_id: r.ledger_id, kind: r.kind, link: link(channel, res.ts) } });
  }
  return true;
}

async function notifyDue(): Promise<{ posted: number; failed: string[] }> {
  const due = await query<AlertRow>(
    `SELECT i.incident_id, i.farm_id, i.device_id, i.kind, i.metric, i.severity, i.detail, i.last_value, i.range_min, i.range_max, i.stage, i.ledger_id,
            to_char(i.opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS opened_at,
            (SELECT f.name FROM engine_vfarm_farms f WHERE f.farm_id = i.farm_id) AS farm_name
       FROM engine_monitoring_incidents i
      WHERE NOT synthetic AND closed_at IS NULL AND notified_at IS NULL AND notify_attempts < $1 AND planned_window_id IS NULL
        AND opened_at <= now() - make_interval(mins => $2)
      ORDER BY i.opened_at LIMIT 200`,
    [RULE.max_attempts, RULE.after_min],
  );
  let posted = 0;
  const failed: string[] = [];
  const { farms, singles } = groupDue(due.rows);
  for (const f of farms) {
    if (posted >= RULE.max_per_pass) break;
    const name = f.rows[0].farm_name || f.farm;
    if (await postFor(f.rows, farmText(name, f.rows, OWNER()), farmBlocks(name, f.rows, OWNER()), failed)) posted++;
  }
  for (const r of singles) {
    if (posted >= RULE.max_per_pass) break;
    if (await postFor([r], alertText(r, OWNER()), alertBlocks(r, OWNER()), failed)) posted++;
  }
  return { posted, failed };
}

async function clearDue(): Promise<number> {
  const due = await query<{ notify_channel: string; notify_ts: string; closed_at: string; close_reason: string | null; n: number }>(
    `SELECT notify_channel, notify_ts,
            to_char(max(closed_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS closed_at,
            min(close_reason) AS close_reason, count(*)::int AS n
       FROM engine_monitoring_incidents
      WHERE notify_ts IS NOT NULL AND cleared_posted_at IS NULL
      GROUP BY notify_channel, notify_ts
     HAVING bool_and(closed_at IS NOT NULL) LIMIT 20`,
  );
  let n = 0;
  for (const r of due.rows) {
    const claim = await query(`UPDATE engine_monitoring_incidents SET cleared_posted_at = now() WHERE notify_ts = $1 AND cleared_posted_at IS NULL RETURNING incident_id`, [r.notify_ts]);
    if (!claim.rowCount) continue;
    const reason = r.n > 1 ? `all ${r.n} cleared` : r.close_reason;
    const res = await postAsGenie(r.notify_channel, clearText(r.closed_at, reason), clearBlocks(r.closed_at, reason), undefined, { thread_ts: r.notify_ts, guarded: true });
    if (!res.ok) {
      await query(`UPDATE engine_monitoring_incidents SET cleared_posted_at = NULL, notify_error = $2 WHERE notify_ts = $1`, [r.notify_ts, `clear not posted: ${res.error}`.slice(0, 500)]);
      continue;
    }
    n++;
    await redraw(r.notify_channel, r.notify_ts, { at: r.closed_at, reason }).catch(() => undefined);
  }
  return n;
}

async function readActions(): Promise<{ written: number; errors: string[] }> {
  const rows = await query<{ incident_id: string; ledger_id: string | null; notify_channel: string; notify_ts: string; notify_to: string | null; action_at: string | null }>(
    `SELECT incident_id, ledger_id, notify_channel, notify_ts, notify_to, action_at FROM engine_monitoring_incidents
      WHERE notify_ts IS NOT NULL AND notified_at > now() - make_interval(hours => $1) ORDER BY notify_ts`,
    [RULE.reply_window_h],
  );
  let written = 0;
  const errors: string[] = [];
  const threads = new Map<string, { ok: true; messages: unknown[] } | { ok: false; error: string }>();
  for (const r of rows.rows) {
    if (!threads.has(r.notify_ts)) threads.set(r.notify_ts, await readThreadAsGenie(r.notify_channel, r.notify_ts));
    const read = threads.get(r.notify_ts)!;
    if (!read.ok) { errors.push(read.error); continue; }
    for (const m of personReplies(read.messages as SlackMsg[], r.notify_ts)) {
      const at = new Date(parseFloat(m.ts!) * 1000).toISOString();
      const href = link(r.notify_channel, m.ts!, r.notify_ts);
      const owner = isOwnerAction(m.user, r.notify_to);
      const ev = await record({ event_type: 'monitoring_alert_action', subject_id: r.ledger_id ?? r.incident_id, lane: 'VFARM_HARDWARE', actor: m.user!, detail: { incident_id: r.incident_id, by: m.user, owner_reply: owner, text: m.text!.slice(0, 2000), at, link: href }, dedupe_key: `monitoring_alert_action:${r.incident_id}:${m.ts}` }).catch(() => ({ recorded: false }));
      if (!ev.recorded || !owner) continue;
      await query(
        `UPDATE engine_monitoring_incidents SET action_by = $2, action_text = $3, action_at = $4, action_link = $5 WHERE incident_id = $1 AND action_at IS NULL`,
        [r.incident_id, m.user, m.text!.slice(0, 2000), at, href],
      );
      written++;
    }
  }
  return { written, errors };
}

const ROW_SQL = `SELECT i.incident_id, i.farm_id, i.device_id, i.kind, i.metric, i.severity, i.detail, i.last_value, i.range_min, i.range_max, i.stage, i.ledger_id,
            to_char(i.opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS opened_at,
            (SELECT f.name FROM engine_vfarm_farms f WHERE f.farm_id = i.farm_id) AS farm_name
       FROM engine_monitoring_incidents i`;

/** Rewrite one alert card in place: its colour and, once cleared, its last line. A card Slack will not rewrite stays as it was. */
async function redraw(channel: string, ts: string, cleared?: Cleared): Promise<boolean> {
  const rows = (await query<AlertRow>(`${ROW_SQL} WHERE i.notify_ts = $1 ORDER BY i.opened_at`, [ts])).rows;
  if (!rows.length) return false;
  const owner = OWNER();
  const farm = rows.length > 1;
  const name = rows[0].farm_name || rows[0].farm_id;
  const blocks = farm ? farmBlocks(name, rows, owner, cleared) : alertBlocks(rows[0], owner, cleared);
  const text = farm ? farmText(name, rows, owner) : alertText(rows[0], owner);
  const res = await postAsGenie(channel, text, blocks, ts, { guarded: true });
  return res.ok;
}

/** Cards posted before the colour labels are drawn again once (meta monitoring_notify.cards). */
const CARDS_VERSION = '2';
async function redrawOld(): Promise<void> {
  if ((await getMeta('monitoring_notify.cards')) === CARDS_VERSION) return;
  const cards = await query<{ notify_channel: string; notify_ts: string; closed_at: string | null; close_reason: string | null; all_closed: boolean }>(
    `SELECT notify_channel, notify_ts, to_char(max(closed_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS closed_at,
            min(close_reason) AS close_reason, bool_and(closed_at IS NOT NULL) AS all_closed
       FROM engine_monitoring_incidents WHERE notify_ts IS NOT NULL GROUP BY notify_channel, notify_ts`,
  );
  for (const r of cards.rows) await redraw(r.notify_channel, r.notify_ts, r.all_closed && r.closed_at ? { at: r.closed_at, reason: r.close_reason } : undefined).catch(() => undefined);
  await setMeta('monitoring_notify.cards', CARDS_VERSION);
}

let busy = false;

/** One pass: alerts due, clears due, replies read. Never throws. */
export async function pass(): Promise<{ posted: number; cleared: number; actions: number; failed: string[] }> {
  if (busy) return { posted: 0, cleared: 0, actions: 0, failed: [] };
  busy = true;
  try {
    await redrawOld().catch((e) => console.error(`[monitoring-notify] redraw failed: ${e instanceof Error ? e.message : String(e)}`));
    const n = await notifyDue();
    const cleared = await clearDue();
    const a = await readActions();
    if (n.posted || cleared || a.written || n.failed.length) console.log(`[monitoring-notify] ${n.posted} alerted, ${cleared} cleared, ${a.written} actions${n.failed.length ? `, refused: ${n.failed.slice(0, 3).join('; ')}` : ''}`);
    return { posted: n.posted, cleared, actions: a.written, failed: n.failed };
  } catch (e) {
    console.error(`[monitoring-notify] pass failed: ${e instanceof Error ? e.message : String(e)}`);
    return { posted: 0, cleared: 0, actions: 0, failed: [e instanceof Error ? e.message : String(e)] };
  } finally {
    busy = false;
  }
}
