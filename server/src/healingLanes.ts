/**
 * The self-healing lanes, each with its state said plainly (12 Dec 2026, Destiny; Jason in #workflow-logs-kavin
 * 1797034841.479829: "expose an explicit enabled/disabled flag and a replay allowlist ... not 'unknown'").
 *
 *   A  the nudge-lane retry (this server, dashboard commit 9a8c07b): on whenever this process runs; the numbers are the code's.
 *   B  Genie's tool retry (Genie commit 58ff6a3): on unless GENIE_TOOL_RETRY=off in Genie; read from Genie's /health.
 *   C  Genie's incident retry scanner: GENIE_INCIDENT_SCANNER_ENABLED and its allowlist, read from Genie's /health.
 *
 * B and C live in Genie, so their state is read from Genie, never guessed. A Genie that cannot be reached, or one still
 * on a build that has no `lanes` block, is said to be exactly that, and the lane is "unknown", never "enabled".
 * The lane map (which lanes are builder-autonomous and which wait for Jason) is Jason's, 11 Dec 2026: A to C are internal
 * and bounded; D (drain and hardware fixes) and E (charge gate, buyer intake, payment, P1 gating) stay Jason-gated.
 */
import * as nudgeRetry from './nudgeRetry';

export const GENIE_BASE = (process.env.GENIE_BASE_URL || 'https://genie-v3-migration-u82u.onrender.com').replace(/\/+$/, '');

export const MAP = {
  autonomous: ['A', 'B', 'C'],
  jason_gated: ['D', 'E'],
  rule: 'Lanes touching external clients, money, safety or hardware, or P1 gating stay Jason-gated; every other bounded internal lane is builder-autonomous and does not wait for a toggle (Jason, 11 Dec 2026).',
} as const;

export type LaneState = 'enabled' | 'disabled' | 'unknown';

export interface GenieLanes {
  tool_retry?: { enabled?: boolean; tries?: number; scope?: string };
  incident_scanner?: { enabled?: boolean; configured?: boolean; allowlist?: string[]; scan_interval_ms?: number; run_on_startup?: boolean; scanner_built?: boolean };
}

/** Pure: what a Genie /health answer says about lanes B and C. */
export function fromGenieHealth(h: unknown): { commit: string | null; lanes: GenieLanes | null } {
  const o = (h && typeof h === 'object' ? h : {}) as { commit?: unknown; lanes?: unknown };
  const lanes = o.lanes && typeof o.lanes === 'object' ? (o.lanes as GenieLanes) : null;
  return { commit: typeof o.commit === 'string' ? o.commit : null, lanes };
}

export function stateOf(enabled: boolean | undefined): LaneState {
  return enabled === true ? 'enabled' : enabled === false ? 'disabled' : 'unknown';
}

export async function read(fetchImpl: typeof fetch = fetch) {
  let genie: { reachable: boolean; commit: string | null; lanes: GenieLanes | null; error: string | null } = { reachable: false, commit: null, lanes: null, error: null };
  try {
    const r = await fetchImpl(`${GENIE_BASE}/health`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Genie /health answered ${r.status}`);
    const g = fromGenieHealth(await r.json());
    genie = { reachable: true, commit: g.commit, lanes: g.lanes, error: g.lanes ? null : 'Genie answered but its build has no lanes block yet (older than the 12 Dec change)' };
  } catch (e) {
    genie = { reachable: false, commit: null, lanes: null, error: e instanceof Error ? e.message : String(e) };
  }
  const tr = genie.lanes?.tool_retry;
  const sc = genie.lanes?.incident_scanner;
  const nudge = (await nudgeRetry.read(1).catch(() => null)) as { counts?: Record<string, number> } | null;
  const scannerState = stateOf(sc?.enabled);
  return {
    map: MAP,
    A: {
      name: 'Nudge-lane transient retry', commit: '9a8c07b', state: 'enabled' as LaneState, owner: 'builder-autonomous',
      scope: `send_nudge only, transient Slack errors only, at most ${nudgeRetry.MAX_RETRIES} replays (${nudgeRetry.BACKOFF_MIN.join(' then ')} minutes), the intent check on every replay, replays to Jegan or Kavin held for a person`,
      allowlist: [...nudgeRetry.ALLOWLIST], real_retries: nudge?.counts ?? null,
      note: 'On whenever the dashboard process runs (a sweep every minute); there is no switch to flip.',
    },
    B: {
      name: 'Genie tool retry', commit: '58ff6a3', state: stateOf(tr?.enabled), owner: 'builder-autonomous',
      scope: tr?.scope ?? null, tries: tr?.tries ?? null, source: 'Genie /health',
    },
    C: {
      name: 'Incident retry scanner', state: scannerState, configured: sc?.configured ?? null, owner: 'builder-autonomous',
      allowlist: sc?.allowlist ?? null, scan_interval_ms: sc?.scan_interval_ms ?? null, run_on_startup: sc?.run_on_startup ?? null,
      source: 'Genie /health', note: scannerState === 'enabled' && sc?.configured === false ? 'Switched on but not configured (no allowlist or no incident key): it will not run.' : null,
    },
    genie,
  };
}
