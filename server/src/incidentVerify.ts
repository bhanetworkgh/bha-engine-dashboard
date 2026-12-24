/**
 * BHARAG decides an incident is closed (13 Dec 2026, Destiny — LOOP-1796974122089-OZDG; Jason's rule, relayed by the
 * coordinator: "go ahead with BHARAG as the place that decides an incident is closed").
 *
 * This dashboard marks an incident closed in several ways that never ask the ledger: `health.resync` closes any row a
 * read no longer lists as open, the Monitoring Twin writes its own `resolved_at`, and a BHARAG close that is refused
 * is only logged. So a row could read closed here while the ledger said open, or had no such incident at all
 * (INC-BAYS.MONITORING-1787, -1838 and -1839: INCIDENT_NOT_FOUND, retried 2,226 times). `engine_incidents.bharag_state`
 * is what the ledger itself says, read by ledger id:
 *   verified_closed   the ledger holds it in a terminal state (manually_resolved, self_healed, wont_fix)
 *   closed_unverified this dashboard says closed; the ledger holds it open or retrying
 *   not_in_bharag     the ledger has no incident with that id
 *   unknown           the ledger could not be asked (no key, timeout, refusal): the state is left as it was
 * Only verified_closed counts as closed in a figure that claims the engine fixed something. The ledger's blob and
 * `resolved_at` / `resolved_by` are never rewritten: they stay as the audit trace of who this dashboard believed.
 * It reads and records; it closes nothing in BHARAG and changes no incident's open or closed state here.
 */
import { nowIso, query } from './db';
import * as bharag from './bharag';
import * as events from './events';
import * as timers from './timers';

export type BharagState = 'verified_closed' | 'closed_unverified' | 'not_in_bharag' | 'unknown';

export const TERMINAL = ['manually_resolved', 'self_healed', 'wont_fix'];

export const RULE = {
  every_minutes: 10,
  per_pass: 30,
  /** A state other than verified_closed is read again after this long. */
  recheck_hours: 6,
};

/** Pure: what the ledger's answer (or refusal) means for one incident this dashboard calls closed. */
export function judge(answer: { incident?: Record<string, unknown> | null; error?: { status?: number; message?: string } | null }): { state: BharagState; detail: string } {
  if (answer.error) {
    const msg = answer.error.message ?? '';
    if (answer.error.status === 404 || /INCIDENT_NOT_FOUND|No incident/i.test(msg)) return { state: 'not_in_bharag', detail: 'BHARAG has no incident with this id.' };
    return { state: 'unknown', detail: `BHARAG could not be asked: ${msg.slice(0, 200)}` };
  }
  const raw = answer.incident ?? {};
  const inc = (raw.incident && typeof raw.incident === 'object' ? raw.incident : raw) as Record<string, unknown>;
  const status = typeof inc.resolution_status === 'string' ? inc.resolution_status : null;
  if (!status) return { state: 'unknown', detail: 'BHARAG answered with no resolution_status.' };
  if (TERMINAL.includes(status)) return { state: 'verified_closed', detail: `BHARAG holds it as ${status}.` };
  return { state: 'closed_unverified', detail: `This dashboard says closed; BHARAG holds it as ${status}.` };
}

/** Ask the ledger about one incident by its id and record what it says. Never throws. */
export async function verify(naturalId: string, lane: string | null): Promise<{ id: string; state: BharagState; detail: string; changed: boolean }> {
  let verdict: { state: BharagState; detail: string };
  if (!lane || !bharag.laneConfigured(lane)) {
    verdict = { state: 'unknown', detail: `No BHARAG key for lane ${lane ?? '(none)'}, so it was not asked.` };
  } else {
    try {
      const incident = (await bharag.getIncident(lane, naturalId)) as unknown as Record<string, unknown>;
      verdict = judge({ incident });
    } catch (e) {
      const err = e as { status?: number; message?: string };
      verdict = judge({ error: { status: e instanceof bharag.BharagError ? e.status : undefined, message: err.message } });
    }
  }
  const prev = await query<{ bharag_state: string | null }>(`SELECT bharag_state FROM engine_incidents WHERE natural_id = $1 LIMIT 1`, [naturalId]);
  const before = prev.rows[0]?.bharag_state ?? null;
  // An unanswered read never overwrites what the ledger last said.
  const next = verdict.state === 'unknown' && before ? before : verdict.state;
  await query(`UPDATE engine_incidents SET bharag_state = $2, bharag_checked_at = now(), bharag_detail = $3 WHERE natural_id = $1`, [naturalId, next, verdict.detail]);
  const changed = before !== next;
  if (changed) events.changed('incidents');
  return { id: naturalId, state: next as BharagState, detail: verdict.detail, changed };
}

/** Every incident this dashboard calls closed that the ledger has not yet confirmed, oldest check first. */
export async function sweep(limit: number = RULE.per_pass): Promise<{ checked: number; verified_closed: number; closed_unverified: number; not_in_bharag: number; unknown: number }> {
  const due = await query<{ natural_id: string; lane_id: string | null }>(
    `SELECT natural_id, lane_id FROM engine_incidents
      WHERE open_now = false AND natural_id IS NOT NULL
        AND (bharag_state IS NULL OR (bharag_state <> 'verified_closed' AND bharag_checked_at < now() - ($2 || ' hours')::interval))
      ORDER BY bharag_checked_at NULLS FIRST, id DESC
      LIMIT $1`,
    [limit, String(RULE.recheck_hours)],
  );
  const out = { checked: 0, verified_closed: 0, closed_unverified: 0, not_in_bharag: 0, unknown: 0 };
  for (const r of due.rows) {
    const v = await verify(r.natural_id, r.lane_id);
    out.checked++;
    out[v.state]++;
  }
  return out;
}

/** Counts for a page or a read: how the ledger sees what this dashboard calls closed. */
export async function summary(): Promise<{ closed_here: number; verified_closed: number; closed_unverified: number; not_in_bharag: number; unknown: number; not_yet_checked: number; as_of: string }> {
  const r = await query<{ s: string | null; n: string }>(`SELECT bharag_state AS s, count(*)::text AS n FROM engine_incidents WHERE open_now = false GROUP BY 1`);
  const by = new Map(r.rows.map((x) => [x.s ?? 'null', Number(x.n)]));
  const get = (k: string) => by.get(k) ?? 0;
  return {
    closed_here: r.rows.reduce((a, x) => a + Number(x.n), 0),
    verified_closed: get('verified_closed'),
    closed_unverified: get('closed_unverified'),
    not_in_bharag: get('not_in_bharag'),
    unknown: get('unknown'),
    not_yet_checked: get('null'),
    as_of: nowIso(),
  };
}

let timer: NodeJS.Timeout | null = null;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    timers.beat('incident verify');
    sweep()
      .then((r) => { if (r.checked) console.log(`[incident-verify] checked ${r.checked}: ${r.verified_closed} verified closed, ${r.closed_unverified} closed here but open in BHARAG, ${r.not_in_bharag} not in BHARAG, ${r.unknown} not answered`); })
      .catch((e) => console.error(`[incident-verify] sweep failed: ${e instanceof Error ? e.message : String(e)}`));
  };
  setTimeout(tick, 60_000).unref();
  timer = timers.every(tick, RULE.every_minutes * 60_000);
  timer.unref();
}
