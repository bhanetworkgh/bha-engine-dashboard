/**
 * BHARAG2 database alarm (30 Nov 2026, Destiny — LOOP-1795444282603-V957).
 *
 * BHARAG2 holds the knowledge base, the SOPs, the Codex copies and the incident ledger itself, and nothing watched
 * its database: a paused or unreachable database showed up only as random 500s, empty answers and failed logins
 * in whatever app touched it. This watches it every minute and says so once.
 *
 * HOW IT IS READ. BHARAG2's own public `GET /ready` (rag.bhanetwork.org/ready, proxied by its nginx) runs
 * `SELECT 1` on its database and answers `checks.database`. The same route also makes a real OpenAI call, cached
 * for 60 seconds, so its total time is not the database's. So each look asks twice in a row: the first may refresh
 * the OpenAI cache, the second answers from it, and the faster of the two is the database latency. Only
 * `checks.database` and that latency are judged; an OpenAI failure (a 503 with database true) is not this alarm's.
 *
 * THE STATES, per look: ok; slow (the database answered but the faster read took over RULE.slow_ms); down (the
 * database check failed, or BHARAG2 did not answer at all, so its database cannot be checked either). An episode
 * opens after RULE.outage_after looks down in a row (DB_OUTAGE) or RULE.degraded_after looks slow in a row
 * (DB_DEGRADED), and ends after RULE.recover_after looks ok in a row. A degraded episode that goes down is upgraded
 * in place, never a second episode.
 *
 * WHAT AN EPISODE DOES, once:
 *   - one alert in the engine alerts channel as Bays, tagging QUOTA_ALERT_MENTIONS, saying what it means for CST and
 *     vFarm in plain words; an upgrade and the recovery are replies in that alert's thread, never new alerts;
 *   - one incident: written into Engine health at once (engine_incidents) and opened in BHARAG's ledger on the Bays
 *     lane, error class DB_OUTAGE or DB_DEGRADED. The ledger lives in the database that may be down, so its open is
 *     tried every look until it lands; until then the row is the dashboard's own, on lane `bharag2` so the ledger poll
 *     never closes it, and it is re-keyed onto the ledger's id the moment the ledger takes it. On recovery the ledger
 *     copy is closed self_healed (opened first if it never landed), so BHARAG's history has it too.
 *   - a `bharag_db_alarm` engine event, and a `bharag_db_recovered` one when it ends.
 * A post Slack refuses is kept as failed and tried again on the next look. Nothing here restarts, retries or changes
 * BHARAG2: it reads `/ready` and reports.
 *
 * `decide` is pure and holds every rule; `npm run test:bharag-db-watch` pins it. `check({ simulate, dry_run })` is
 * the forced path: a simulated read run through the same rules against a copy of the state, writing and posting
 * nothing, so the alarm can be proven in production without one.
 */
import { query } from './pg';
import { getMeta, setMeta } from './db';
import * as engineEvents from './engineEvents';
import * as slack from './slack';
import * as quota from './quota';
import * as timers from './timers';
import * as bharag from './bharag';
import * as mirror from './mirror';
import * as events from './events';

export const RULE = { tick_seconds: 60, timeout_ms: 10_000, slow_ms: 3_000, outage_after: 2, degraded_after: 3, recover_after: 2, history: 10 } as const;
export const STATE_KEY = 'bharag_db.state';
export const LEDGER_LANE = 'bays';
/** An existing BHARAG subsystem on the Bays lane: a new one would need registering in BHARAG first, and the alarm must not wait on that. */
export const LEDGER_SUBSYSTEM = 'PIPELINE';
/** Engine health's lane for a row the ledger has not taken yet; the ledger poll reads only the real lanes, so it never closes it. */
export const LOCAL_LANE = 'bharag2';
export const WORKFLOW = 'BHARAG2 database watch';

/** Where `/ready` is: BHARAG_DB_PROBE_URL, else BHARAG's API origin with /ready. */
export function probeUrl(): string {
  const set = process.env.BHARAG_DB_PROBE_URL?.trim();
  if (set) return set;
  return `${bharag.BHARAG_URL.replace(/\/api\/v\d+$/, '')}/ready`;
}

export type Health = 'ok' | 'slow' | 'down';
export type Reason = 'ok' | 'slow' | 'database_unreachable' | 'service_unreachable' | 'bad_answer';
export type Kind = 'DB_OUTAGE' | 'DB_DEGRADED';

export interface Read {
  at: string;
  health: Health;
  reason: Reason;
  /** BHARAG2's own `checks.database`; null when it did not say. */
  database: boolean | null;
  /** The faster of the two reads, in ms: the database latency. Null when nothing answered. */
  ms: number | null;
  http: number | null;
  detail: string;
  /** A simulated read from the forced path. Never stored. */
  forced?: boolean;
}

export interface Episode {
  id: string;
  kind: Kind;
  started_at: string;
  upgraded_at: string | null;
  last_bad_at: string;
  ended_at: string | null;
  bad_reads: number;
  first_reason: Reason;
  first_detail: string;
  alert: { status: 'pending' | 'posted' | 'failed'; channel: string | null; ts: string | null; error: string | null; posted_at: string | null; upgrade: 'none' | 'owed' | 'posted'; recovered: 'none' | 'owed' | 'posted' | 'failed' };
  incident: { local_id: string; ledger_id: string | null; ledger: 'pending' | 'open' | 'closed' | 'abandoned'; error: string | null; health_row: boolean; health_closed: boolean };
}

export interface State {
  down_streak: number;
  slow_streak: number;
  ok_streak: number;
  last_read: Read | null;
  episode: Episode | null;
  history: Episode[];
}

export const EMPTY: State = { down_streak: 0, slow_streak: 0, ok_streak: 0, last_read: null, episode: null, history: [] };

/* ------------------------------------------------------------------ pure */

/** What one pair of `/ready` answers says. Pure. */
export function classify(
  reads: Array<{ ok: boolean; http: number | null; ms: number; body: unknown; error?: string | null }>,
  at: string,
): Read {
  const answered = reads.filter((r) => r.ok);
  if (!answered.length) {
    const last = reads[reads.length - 1];
    return { at, health: 'down', reason: 'service_unreachable', database: null, ms: null, http: last?.http ?? null, detail: `BHARAG2 did not answer /ready: ${last?.error ?? 'no answer'}` };
  }
  const latest = answered[answered.length - 1];
  const b = latest.body && typeof latest.body === 'object' ? (latest.body as Record<string, unknown>) : null;
  const checks = b && b.checks && typeof b.checks === 'object' ? (b.checks as Record<string, unknown>) : null;
  if (!checks || typeof checks.database !== 'boolean') {
    return { at, health: 'down', reason: 'bad_answer', database: null, ms: null, http: latest.http, detail: `BHARAG2 answered /ready with HTTP ${latest.http} but no database check, so its database cannot be judged` };
  }
  const ms = Math.min(...answered.map((r) => r.ms));
  if (checks.database === false) {
    const why = b && b.reasons && typeof b.reasons === 'object' ? String((b.reasons as Record<string, unknown>).database ?? 'unreachable') : 'unreachable';
    return { at, health: 'down', reason: 'database_unreachable', database: false, ms, http: latest.http, detail: `BHARAG2 says its database is ${why}` };
  }
  if (ms > RULE.slow_ms) return { at, health: 'slow', reason: 'slow', database: true, ms, http: latest.http, detail: `BHARAG2's database answered, but the faster read took ${ms} ms (the line is ${RULE.slow_ms} ms)` };
  return { at, health: 'ok', reason: 'ok', database: true, ms, http: latest.http, detail: `BHARAG2's database answered in ${ms} ms` };
}

const compact = (iso: string) => iso.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

function newEpisode(kind: Kind, read: Read, now: string): Episode {
  return {
    id: `BHARAG2-DB-${compact(now)}`,
    kind,
    started_at: now,
    upgraded_at: null,
    last_bad_at: now,
    ended_at: null,
    bad_reads: 1,
    first_reason: read.reason,
    first_detail: read.detail,
    alert: { status: 'pending', channel: null, ts: null, error: null, posted_at: null, upgrade: 'none', recovered: 'none' },
    incident: { local_id: `INC-BHARAG2.DB-${compact(now)}`, ledger_id: null, ledger: 'pending', error: null, health_row: false, health_closed: false },
  };
}

/** Whether an ended episode still has work owed: an alert reply, a ledger close, the Engine health close. */
export function settled(e: Episode): boolean {
  if (!e.ended_at) return false;
  const alertDone = e.alert.status !== 'posted' || e.alert.recovered === 'posted' || e.alert.recovered === 'failed';
  const ledgerDone = e.incident.ledger === 'closed' || e.incident.ledger === 'abandoned';
  return alertDone && ledgerDone && (!e.incident.health_row || e.incident.health_closed);
}

/**
 * One look, judged. Pure: the next state, and what it opened or ended. The effects (posting, the incident) are
 * worked from the state's own owed flags by `settle`, so a refused post or a ledger that will not answer is simply
 * still owed on the next look.
 */
export function decide(prev: State, read: Read): { state: State; opened: boolean; upgraded: boolean; ended: boolean } {
  const s: State = { ...prev, history: [...prev.history], episode: prev.episode ? { ...prev.episode, alert: { ...prev.episode.alert }, incident: { ...prev.episode.incident } } : null };
  if (read.health === 'down') {
    s.down_streak += 1;
    s.slow_streak = 0;
    s.ok_streak = 0;
  } else if (read.health === 'slow') {
    s.slow_streak += 1;
    s.down_streak = 0;
    s.ok_streak = 0;
  } else {
    s.ok_streak += 1;
    s.down_streak = 0;
    s.slow_streak = 0;
  }
  s.last_read = read;
  let opened = false;
  let upgraded = false;
  let ended = false;
  const live = s.episode && !s.episode.ended_at ? s.episode : null;
  if (!live) {
    const kind: Kind | null = s.down_streak >= RULE.outage_after ? 'DB_OUTAGE' : s.slow_streak >= RULE.degraded_after ? 'DB_DEGRADED' : null;
    if (kind) {
      // An earlier episode with work still owed is kept in the history as it is; its ledger copy is left for a person.
      if (s.episode) {
        const old = s.episode;
        if (old.incident.ledger === 'pending' || old.incident.ledger === 'open') {
          old.incident.ledger = 'abandoned';
          old.incident.error = `A new episode began at ${read.at} before this one's ledger copy was settled; close it by hand if the ledger still holds it open.`;
        }
        s.history = [old, ...s.history].slice(0, RULE.history);
      }
      s.episode = newEpisode(kind, read, read.at);
      opened = true;
    } else if (s.episode && settled(s.episode)) {
      s.history = [s.episode, ...s.history].slice(0, RULE.history);
      s.episode = null;
    }
  } else if (read.health !== 'ok') {
    live.last_bad_at = read.at;
    live.bad_reads += 1;
    if (live.kind === 'DB_DEGRADED' && read.health === 'down' && s.down_streak >= RULE.outage_after) {
      live.kind = 'DB_OUTAGE';
      live.upgraded_at = read.at;
      if (live.alert.status === 'posted') live.alert.upgrade = 'owed';
      upgraded = true;
    }
  } else if (s.ok_streak >= RULE.recover_after) {
    live.ended_at = read.at;
    if (live.alert.status === 'posted') live.alert.recovered = 'owed';
    ended = true;
  }
  return { state: s, opened, upgraded, ended };
}

/** The one signal other surfaces read: what state BHARAG2's database is in, and what that means in plain words. Pure. */
export function signal(s: State, now = new Date()): {
  status: 'ok' | 'degraded' | 'down' | 'watching' | 'not_read';
  headline: string;
  for_cst: string;
  for_vfarm: string;
  last_read: Read | null;
  stale: boolean;
  episode: Episode | null;
} {
  const r = s.last_read;
  const stale = !r || now.getTime() - new Date(r.at).getTime() > RULE.tick_seconds * 5 * 1000;
  const live = s.episode && !s.episode.ended_at ? s.episode : null;
  const now_ = r && r.health === 'ok' ? `It answered on the last look (${r.ms} ms); the alarm ends after ${RULE.recover_after} good looks in a row.` : r?.detail ?? '';
  if (!r) return { status: 'not_read', headline: 'BHARAG2’s database has not been read since this process started.', for_cst: 'Not known yet.', for_vfarm: 'Not known yet.', last_read: null, stale: true, episode: live };
  if (live?.kind === 'DB_OUTAGE')
    return {
      status: 'down',
      headline: `BHARAG2’s database is down since ${live.started_at.slice(0, 16).replace('T', ' ')} UTC. ${now_.replace(/\.$/, '')}.`,
      for_cst: 'Answers that search the help manuals and SOPs in BHARAG2 can fail or come back empty. Tell the customer a person will follow up rather than guessing.',
      for_vfarm: 'Readings still reach the dashboard and the Monitoring Twin. vFarm’s own ledger writes into BHARAG2 can be refused or parked until it is back, so a ledger gap in this window is the outage, not the rack.',
      last_read: r,
      stale,
      episode: live,
    };
  if (live?.kind === 'DB_DEGRADED')
    return {
      status: 'degraded',
      headline: `BHARAG2’s database is slow since ${live.started_at.slice(0, 16).replace('T', ' ')} UTC. ${now_.replace(/\.$/, '')}.`,
      for_cst: 'Answers that search BHARAG2 may be slow or time out. A slow answer is the database, not the customer’s question.',
      for_vfarm: 'Readings are unaffected. vFarm’s ledger writes into BHARAG2 may be slow or time out.',
      last_read: r,
      stale,
      episode: live,
    };
  if (r.health !== 'ok')
    return { status: 'watching', headline: `One look found BHARAG2’s database ${r.health === 'slow' ? 'slow' : 'not answering'}: ${r.detail}. It alarms only if the next looks agree.`, for_cst: 'Nothing to tell a customer yet.', for_vfarm: 'Nothing changes for vFarm yet.', last_read: r, stale, episode: null };
  return { status: 'ok', headline: `BHARAG2’s database is answering (${r.ms} ms at ${r.at.slice(11, 16)} UTC).`, for_cst: 'Nothing to tell a customer.', for_vfarm: 'Nothing changes for vFarm.', last_read: r, stale, episode: null };
}

const minutes = (a: string, b: string) => Math.max(1, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000));

/** The alert, once per episode. Pure. */
export function alertText(e: Episode, r: Read): string {
  const tag = quota.mentions();
  const down = e.kind === 'DB_OUTAGE';
  const sig = signal({ ...EMPTY, last_read: r, episode: e }, new Date(r.at));
  return [
    `${down ? ':rotating_light:' : ':warning:'} *BHARAG2’s database is ${down ? 'down' : 'slow'}* ${tag}`.trim(),
    `${r.detail}. First seen ${e.started_at.slice(0, 16).replace('T', ' ')} UTC, after ${down ? RULE.outage_after : RULE.degraded_after} looks a minute apart.`,
    'Anything that reads or writes BHARAG2 can fail until it is back: the agents’ knowledge searches and SOP reads, Codex and pattern ingests, and the incident ledger itself.',
    `For CST: ${sig.for_cst}`,
    `For vFarm: ${sig.for_vfarm}`,
    `Recorded as incident ${e.incident.local_id} (${e.kind}) on Engine health. Nothing here restarts BHARAG2: the host is checked by hand.`,
    'This is posted once. If it gets worse, and when it recovers, it is said in this thread.',
  ].join('\n');
}

/** The ledger body. `payload` carries only the keys the error handlers send, because the ledger refuses any other. Pure. */
export function ledgerBody(e: Episode) {
  const down = e.kind === 'DB_OUTAGE';
  return {
    type: 'INC' as const,
    subsystem: LEDGER_SUBSYSTEM,
    source: LEDGER_LANE,
    severity: down ? 'critical' : 'warning',
    summary: `${WORKFLOW}: BHARAG2 database ${down ? 'down' : 'slow'}`.slice(0, 200),
    payload: {
      lane: LEDGER_LANE,
      workflow_or_scenario: WORKFLOW,
      failed_node_or_component: 'BHARAG2 database (GET /ready)',
      error_class: e.kind,
      error_message: `${e.first_detail}. Dashboard episode ${e.id}, Engine health row ${e.incident.local_id}.`,
      error_message_original_bytes: null,
      execution_id: e.id,
      impact_tags: ['bharag2', 'database', down ? 'outage' : 'degraded'],
      retry_policy: { retryable: false, max_retries: 0, retry_interval: '5m', retries_attempted: 0 },
      self_healing_strategy: 'Raised by the BHARAG2 database watch on the BHA Engine Dashboard, which reads BHARAG2’s /ready every minute. It closes itself here when the database answers again on two looks in a row. Nothing restarts BHARAG2 automatically: check the host and its Postgres by hand.',
      research_needed: false,
      research_id: null,
      commercial_hint: null,
      resolved_at: null,
      resolved_by: null,
    },
  };
}

/* ------------------------------------------------------------------ effects */

async function readState(): Promise<State> {
  const raw = await getMeta(STATE_KEY);
  if (!raw) return { ...EMPTY, history: [] };
  try {
    return { ...EMPTY, ...(JSON.parse(raw) as State) };
  } catch {
    return { ...EMPTY, history: [] };
  }
}

async function getOnce(url: string): Promise<{ ok: boolean; http: number | null; ms: number; body: unknown; error: string | null }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(RULE.timeout_ms) });
    const text = await res.text();
    const ms = Date.now() - t0;
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      return { ok: false, http: res.status, ms, body: null, error: `HTTP ${res.status}, not JSON: ${text.slice(0, 120).replace(/\s+/g, ' ')}` };
    }
    return { ok: true, http: res.status, ms, body, error: null };
  } catch (e) {
    return { ok: false, http: null, ms: Date.now() - t0, body: null, error: e instanceof Error ? (e.name === 'TimeoutError' ? `no answer in ${RULE.timeout_ms} ms` : e.message) : String(e) };
  }
}

/** One real read of BHARAG2's database: `/ready` twice in a row. */
export async function probe(): Promise<Read> {
  const url = probeUrl();
  const first = await getOnce(url);
  const reads = [first];
  if (first.ok) reads.push(await getOnce(url));
  return classify(reads, new Date().toISOString());
}

/** A read made up for the forced path. */
export function simulated(kind: 'outage' | 'slow' | 'ok', at = new Date().toISOString()): Read {
  if (kind === 'outage') return { at, health: 'down', reason: 'database_unreachable', database: false, ms: 12, http: 503, detail: 'BHARAG2 says its database is unreachable (simulated)', forced: true };
  if (kind === 'slow') return { at, health: 'slow', reason: 'slow', database: true, ms: RULE.slow_ms + 2_000, http: 200, detail: `BHARAG2's database answered, but the faster read took ${RULE.slow_ms + 2_000} ms (simulated)`, forced: true };
  return { at, health: 'ok', reason: 'ok', database: true, ms: 40, http: 200, detail: "BHARAG2's database answered in 40 ms (simulated)", forced: true };
}

async function post(text: string, thread?: string | null): Promise<{ ok: true; channel: string; ts: string } | { ok: false; error: string }> {
  const channel = quota.channelId();
  if (!channel) return { ok: false, error: `${quota.CHANNEL_VAR} is not set, so there is nowhere to post the alert` };
  if (!slack.slackConfigured()) return { ok: false, error: `${slack.SLACK_TOKEN_VAR} is not set, so nothing can be posted` };
  let r: Awaited<ReturnType<typeof slack.botCall>>;
  try {
    r = await slack.botCall('chat.postMessage', { channel, text, unfurl_links: false, unfurl_media: false, ...(thread ? { thread_ts: thread } : {}) });
  } catch (e) {
    return { ok: false, error: `Slack could not be reached: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (r.ok && typeof r.ts === 'string') return { ok: true, channel: typeof r.channel === 'string' ? r.channel : channel, ts: r.ts };
  return { ok: false, error: `Slack refused the post: ${String(r.error ?? 'unknown error')}` };
}

async function writeHealthRow(e: Episode): Promise<void> {
  const fields = { ...ledgerBody(e), resolution_status: 'open', created_at: e.started_at, entity_id: e.incident.local_id };
  await mirror.upsert('incidents', { fields, lane_id: LOCAL_LANE }, 'engine');
  await query(`UPDATE engine_incidents SET open_now = true, last_seen_open = $2 WHERE natural_id = $1`, [e.incident.local_id, new Date().toISOString()]);
  e.incident.health_row = true;
  events.changed('incidents');
}

/** The row is the ledger's now: keyed on the ledger's id and lane, so the poll reads it as its own. */
async function rekey(e: Episode, ledgerId: string): Promise<void> {
  const held = await query<{ n: string }>(`SELECT count(*)::text AS n FROM engine_incidents WHERE natural_id = $1`, [ledgerId]);
  if (Number(held.rows[0]?.n ?? 0) > 0) {
    // The ledger poll got there first: keep its row, and close ours as the same incident.
    await query(`UPDATE engine_incidents SET open_now = false, resolved_at = now(), resolved_by = $2 WHERE natural_id = $1`, [e.incident.local_id, `bharag2 db watch (the same incident as ${ledgerId})`]);
  } else {
    await query(
      `UPDATE engine_incidents SET natural_id = $2, lane_id = $3, fields = fields || jsonb_build_object('entity_id', $2::text) WHERE natural_id = $1`,
      [e.incident.local_id, ledgerId, LEDGER_LANE],
    );
  }
  events.changed('incidents');
}

async function closeHealthRow(e: Episode): Promise<void> {
  const id = e.incident.ledger_id ?? e.incident.local_id;
  await query(
    `UPDATE engine_incidents SET open_now = false, resolved_at = COALESCE(resolved_at, $2), resolved_by = COALESCE(resolved_by, $3),
            fields = fields || jsonb_build_object('resolution_status', 'self_healed') WHERE natural_id = $1`,
    [id, e.ended_at, 'bharag2 db watch (the database answered again)'],
  );
  e.incident.health_closed = true;
  events.changed('incidents');
}

/** Works off everything an episode still owes. Each step is its own try, so one refusal never stops the rest. */
export async function settle(e: Episode, r: Read): Promise<string[]> {
  const done: string[] = [];
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[bharag-db] ${name} for ${e.id} failed: ${msg}`);
      if (name.startsWith('ledger')) e.incident.error = msg.slice(0, 400);
      done.push(`${name} failed: ${msg.slice(0, 160)}`);
    }
  };

  if (!e.incident.health_row) await step('engine health row', async () => (await writeHealthRow(e), void done.push('engine health row written')));

  if (e.alert.status !== 'posted') {
    const sent = await post(alertText(e, r));
    if (sent.ok) {
      Object.assign(e.alert, { status: 'posted', channel: sent.channel, ts: sent.ts, error: null, posted_at: new Date().toISOString() });
      done.push('alert posted');
      await engineEvents
        .record({ event_type: 'bharag_db_alarm', subject_id: e.id, lane: 'ENGINE', actor: 'bharag2 db watch', source_ref: `slack:${sent.channel}/${sent.ts}`, detail: { kind: e.kind, started_at: e.started_at, reason: e.first_reason, detail: e.first_detail, incident: e.incident.local_id }, dedupe_key: `bharag_db_alarm:${e.id}` })
        .catch((x) => console.error(`[bharag-db] the alarm event was not recorded: ${(x as Error).message}`));
      if (e.ended_at) e.alert.recovered = 'owed';
    } else {
      Object.assign(e.alert, { status: 'failed', error: sent.error });
      done.push(`alert not posted: ${sent.error}`);
      console.error(`[bharag-db] ALERT NOT POSTED, will try again next look: ${sent.error}`);
    }
  }

  if (e.alert.status === 'posted' && e.alert.upgrade === 'owed' && !e.ended_at) {
    const sent = await post(`:rotating_light: It is now *down*, not just slow: ${r.detail}. ${quota.mentions()}`.trim(), e.alert.ts);
    if (sent.ok) (e.alert.upgrade = 'posted'), done.push('upgrade posted');
  }

  if (e.incident.ledger === 'pending' && bharag.laneConfigured(LEDGER_LANE))
    await step('ledger open', async () => {
      const res = await bharag.openIncident(LEDGER_LANE, ledgerBody(e));
      e.incident.ledger_id = res.id;
      e.incident.ledger = 'open';
      e.incident.error = null;
      if (e.incident.health_row) await rekey(e, res.id);
      done.push(`ledger opened ${res.id}`);
    });

  if (e.ended_at) {
    if (e.incident.ledger === 'open' && e.incident.ledger_id)
      await step('ledger close', async () => {
        try {
          await bharag.markRetrying(LEDGER_LANE, e.incident.ledger_id!);
        } catch (x) {
          if (!(x instanceof bharag.BharagError) || !/retrying|transition/i.test(x.message)) throw x;
        }
        await bharag.closeIncident(LEDGER_LANE, e.incident.ledger_id!, 'bharag2 db watch', e.ended_at!, 'self_healed');
        e.incident.ledger = 'closed';
        e.incident.error = null;
        done.push(`ledger closed ${e.incident.ledger_id}`);
      });
    if (e.incident.health_row && !e.incident.health_closed) await step('engine health close', async () => (await closeHealthRow(e), void done.push('engine health row closed')));
    if (e.alert.status === 'posted' && e.alert.recovered === 'owed') {
      const sent = await post(`:white_check_mark: BHARAG2’s database is answering again (${r.detail}). The ${e.kind === 'DB_OUTAGE' ? 'outage' : 'slowdown'} lasted about ${minutes(e.started_at, e.ended_at)} minutes. ${e.incident.ledger_id ?? e.incident.local_id} is closed.`, e.alert.ts);
      if (sent.ok) {
        e.alert.recovered = 'posted';
        done.push('recovery posted');
        await engineEvents
          .record({ event_type: 'bharag_db_recovered', subject_id: e.id, lane: 'ENGINE', actor: 'bharag2 db watch', source_ref: `slack:${sent.channel}/${sent.ts}`, detail: { kind: e.kind, started_at: e.started_at, ended_at: e.ended_at, incident: e.incident.ledger_id ?? e.incident.local_id }, dedupe_key: `bharag_db_recovered:${e.id}` })
          .catch((x) => console.error(`[bharag-db] the recovery event was not recorded: ${(x as Error).message}`));
      }
    }
  }
  return done;
}

export interface CheckResult {
  ok: true;
  dry_run: boolean;
  forced: boolean;
  probe_url: string;
  read: Read;
  opened: boolean;
  upgraded: boolean;
  ended: boolean;
  actions: string[];
  /** On a dry run: the alert and ledger body an episode opened by this read would send. Nothing was sent. */
  would_send: { alert: string; ledger: ReturnType<typeof ledgerBody> } | null;
  signal: ReturnType<typeof signal>;
}

let busy = false;

/**
 * One look. `simulate` replaces the real read with a made-up one and forces a dry run. `streak` (forced path only)
 * runs the made-up read that many times in a row, so one call can show an episode opening. A dry run judges against
 * a copy of the state and writes and posts nothing.
 */
export async function check(opts: { simulate?: 'outage' | 'slow' | 'ok'; dry_run?: boolean; streak?: number } = {}): Promise<CheckResult> {
  const forced = !!opts.simulate;
  const dry = forced || opts.dry_run === true;
  const prev = await readState();
  const reads = forced ? Array.from({ length: Math.min(Math.max(Number(opts.streak) || 1, 1), 5) }, () => simulated(opts.simulate!)) : [await probe()];
  let state = dry ? (JSON.parse(JSON.stringify(prev)) as State) : prev;
  let opened = false;
  let upgraded = false;
  let ended = false;
  for (const r of reads) {
    const d = decide(state, r);
    state = d.state;
    opened ||= d.opened;
    upgraded ||= d.upgraded;
    ended ||= d.ended;
  }
  const read = reads[reads.length - 1];
  let actions: string[] = [];
  let would_send: CheckResult['would_send'] = null;
  if (dry) {
    if (state.episode && !state.episode.ended_at && (opened || state.episode.alert.status !== 'posted')) would_send = { alert: alertText(state.episode, read), ledger: ledgerBody(state.episode) };
    actions = ['dry run: nothing written, nothing posted'];
  } else {
    if (state.episode) actions = await settle(state.episode, read);
    await setMeta(STATE_KEY, JSON.stringify(state));
  }
  return { ok: true, dry_run: dry, forced, probe_url: probeUrl(), read, opened, upgraded, ended, actions, would_send, signal: signal(state) };
}

/** What other surfaces show: the stored state, read and nothing else. */
export async function read(): Promise<ReturnType<typeof signal> & { rule: typeof RULE; probe_url: string; history: Episode[] }> {
  const s = await readState();
  return { ...signal(s), rule: RULE, probe_url: probeUrl(), history: s.history };
}

let timer: NodeJS.Timeout | null = null;
export function startWatching(): void {
  if (timer || process.env.BHARAG_DB_WATCH === 'off') return;
  timer = timers.every(() => {
    timers.beat('bharag2 db watch');
    if (busy) return;
    busy = true;
    check()
      .catch((e) => console.error(`[bharag-db] look failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  }, RULE.tick_seconds * 1000);
  timer.unref();
}
