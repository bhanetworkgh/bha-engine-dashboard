/**
 * One audited check of a vFarm deploy (23 Dec 2026, Destiny — LOOP-1797861489159-3ACF; Jason's ruling of 21 Dec in
 * C0AFEAEHWR2 1795565723.267269, boundary on the loop's decision log). Two legs, read by this server, never pasted:
 *
 *   Leg A  the CI job steps for a deploy commit: GitHub Actions runs whose head_sha is that commit, with every job and
 *          step. Read by merge commit, never by PR number: the production deploy is not attached to the PR.
 *   Leg B  vFarm's own GET /api/v1/ops/verify/stats (bhavfarm PR 179): freshness of sensor_stats_daily, the 30d and 90d
 *          sweep, its run id and audit id. The stored run is read back and must be the same JSON.
 *
 * `combine` is pure and is the rule:
 *   verified          both legs were read and both passed
 *   failed            both legs were read and something in them did not pass
 *   builder_verified  a leg could not be read; the answer names it. Never called verified.
 *
 * Leg B checks the data as it is now, on the build running now. That build is normally later than the commit asked about,
 * so `commit_matches` false is not a fault; what matters is that the running build contains the commit, which is read
 * from GitHub and reported as `running_build`.
 *
 * VFARM_VERIFY_KEY is vFarm's `dashboard-verify` service key: read only, v-farm only, no default. It is sent to vFarm and
 * nowhere else and is never in an answer.
 */
import { isDeepStrictEqual } from 'node:util';
import * as sr from './serviceReads';
import { judge, type Run } from './ciStatus';

export const KEY_VAR = 'VFARM_VERIFY_KEY';
export const REPO = `/repos/${sr.GITHUB_ORG}/bhavfarm`;
/** The sweep is at most 10 sensors, 2 windows, 10 s each, one at a time; three sensors finish in under a second. */
export const LEG_B_TIMEOUT_MS = 90_000;
const MAX_PAGES = 20;

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);

export interface Unread { readable: false; reason: string; message: string; last_run_id?: string }
export interface LegA {
  readable: true; passed: boolean; commit: string; verdict: string; says: string;
  runs: Array<{ run_id: number; workflow: string; conclusion: string | null; url: string; created_at: string; jobs: Array<{ name: string; conclusion: unknown; started_at: unknown; completed_at: unknown; steps: Array<{ name: unknown; conclusion: unknown }> }> }>;
}
export interface LegB { readable: true; passed: boolean; read_back: 'same'; run: Obj }
export interface RunningBuild { running_sha: string | null; contains_commit: boolean | null; note: string }

const unread = (reason: string, message: string): Unread => ({ readable: false, reason, message });

/** A GitHub answer whole: serviceReads cuts at 30,000 characters and a deploy's jobs run past that. */
async function github(path: string, query: Record<string, string>, fetcher?: sr.Fetcher): Promise<{ ok: true; body: Obj } | { ok: false; reason: string; message: string }> {
  let text = '';
  let offset = 0;
  for (let i = 0; i < MAX_PAGES; i++) {
    const r = await sr.read('github', path, query, { offset, fetcher });
    if (!r.ok) return { ok: false, reason: String(r.reason), message: String(r.message) };
    text += String(r.text);
    if (r.next_offset === null) {
      try { return { ok: true, body: obj(JSON.parse(text)) }; } catch { return { ok: false, reason: 'unreadable_answer', message: `GitHub's answer to ${path} was not readable JSON.` }; }
    }
    offset = Number(r.next_offset);
  }
  return { ok: false, reason: 'answer_too_long', message: `GitHub's answer to ${path} is longer than this check reads.` };
}

/** The full commit id for a short or full one. */
export async function fullSha(sha: string, fetcher?: sr.Fetcher): Promise<{ ok: true; sha: string } | { ok: false; reason: string; message: string }> {
  if (/^[0-9a-f]{40}$/.test(sha)) return { ok: true, sha };
  // page 2 leaves out the changed files, which can be very long.
  const c = await github(`${REPO}/commits/${sha}`, { page: '2', per_page: '1' }, fetcher);
  if (!c.ok) return c;
  const full = String(c.body.sha ?? '');
  return /^[0-9a-f]{40}$/.test(full) ? { ok: true, sha: full } : { ok: false, reason: 'no_such_commit', message: `GitHub gave no commit for ${sha}.` };
}

export async function readLegA(sha: string, fetcher?: sr.Fetcher): Promise<LegA | Unread> {
  const r = await github(`${REPO}/actions/runs`, { head_sha: sha, per_page: '100' }, fetcher);
  if (!r.ok) return unread(r.reason, r.message);
  const j = judge(sha, list(r.body.workflow_runs) as unknown as Run[]);
  const runs: LegA['runs'] = [];
  for (const run of j.runs) {
    const a = await github(`${REPO}/actions/runs/${run.id}/jobs`, { per_page: '100' }, fetcher);
    if (!a.ok) return unread(a.reason, `The job steps of run ${run.id} could not be read. ${a.message}`);
    const jobs = list(a.body.jobs);
    if (!jobs.length || jobs.length < Number(a.body.total_count ?? 0)) return unread('jobs_incomplete', `GitHub returned ${jobs.length} of ${String(a.body.total_count ?? 'an unknown number of')} jobs for run ${run.id}.`);
    runs.push({
      run_id: run.id, workflow: run.name, conclusion: run.conclusion, url: run.html_url, created_at: run.created_at,
      jobs: jobs.map((x) => ({ name: String(x.name), conclusion: x.conclusion ?? null, started_at: x.started_at ?? null, completed_at: x.completed_at ?? null, steps: list(x.steps).map((s) => ({ name: s.name, conclusion: s.conclusion ?? null })) })),
    });
  }
  return { readable: true, passed: j.verdict === 'green', commit: sha, verdict: j.verdict, says: j.says, runs };
}

const base = (): string => (process.env.VFARM_API_URL?.trim() || 'https://vfarm.bhanetwork.org').replace(/\/+$/, '');

async function vfarm(path: string, key: string, onBehalfOf: string, fetcher: sr.Fetcher): Promise<{ status: number; body: Obj } | { status: null; message: string }> {
  try {
    const r = await fetcher(`${base()}${path}`, {
      method: 'GET',
      headers: { 'x-farm-key': key, 'x-on-behalf-of': onBehalfOf, accept: 'application/json' },
      // The key goes to vFarm and is never carried to wherever a redirect points.
      redirect: 'error',
      signal: AbortSignal.timeout(LEG_B_TIMEOUT_MS),
    });
    let body: Obj = {};
    try { body = obj(JSON.parse(await r.text())); } catch { /* not JSON: the caller sees no run in it */ }
    return { status: r.status, body };
  } catch (e) {
    return { status: null, message: e instanceof Error ? e.message : String(e) };
  }
}

export async function readLegB(a: { sha: string; farm: string; sensors: string[]; on_behalf_of: string }, fetcher: sr.Fetcher = fetch): Promise<LegB | Unread> {
  const key = process.env[KEY_VAR]?.trim();
  if (!key) return unread('not_configured', `${KEY_VAR} is not set on this server, so vFarm's check cannot be run. This says nothing about vFarm itself.`);
  const q = new URLSearchParams({ farm_id: a.farm, commit: a.sha, ...(a.sensors.length ? { sensors: a.sensors.join(',') } : {}) });
  const r = await vfarm(`/api/v1/ops/verify/stats?${q}`, key, a.on_behalf_of, fetcher);
  if (r.status === null) return unread('unreachable', `vFarm could not be reached: ${r.message}`);
  if (r.status === 429) return { ...unread('rate_limited', 'vFarm runs this check once a minute per farm. Call again in a minute.'), last_run_id: String(r.body.last_run_id ?? '') };
  if (r.status !== 200) return unread(r.status === 401 || r.status === 403 ? 'not_authorised' : r.status === 404 ? 'not_found' : r.status === 422 ? 'bad_request' : 'upstream_error', `vFarm answered ${r.status}${typeof r.body.detail === 'string' ? `: ${r.body.detail.slice(0, 300)}` : ''}.`);
  const run = r.body;
  if (typeof run.run_id !== 'string' || typeof run.audit_id !== 'number' || typeof run.ok !== 'boolean' || !run.freshness || !Array.isArray(run.sweep)) return unread('unexpected_answer', 'vFarm answered 200 without a run id, an audit id, the freshness or the sweep.');
  if (run.commit !== a.sha) return unread('wrong_commit', `vFarm recorded commit ${String(run.commit)}, not the one asked about.`);
  const back = await vfarm(`/api/v1/ops/verify/stats/runs/${encodeURIComponent(run.run_id)}`, key, a.on_behalf_of, fetcher);
  if (back.status !== 200) return unread('read_back_failed', `Run ${run.run_id} was made but reading it back answered ${back.status ?? 'nothing'}.`);
  if (!isDeepStrictEqual(back.body, run)) return unread('read_back_differs', `Run ${run.run_id} read back different from what vFarm first answered.`);
  return { readable: true, passed: run.ok, read_back: 'same', run };
}

/** Does the build vFarm runs now contain the commit asked about? */
export async function runningBuild(sha: string, running: unknown, fetcher?: sr.Fetcher): Promise<RunningBuild> {
  const now = typeof running === 'string' && /^[0-9a-f]{7,40}$/.test(running) ? running : null;
  if (!now) return { running_sha: null, contains_commit: null, note: 'vFarm did not say which commit it runs.' };
  if (sha.startsWith(now)) return { running_sha: now, contains_commit: true, note: 'vFarm runs this exact commit.' };
  const c = await github(`${REPO}/compare/${sha}...${now}`, { page: '2', per_page: '1' }, fetcher);
  if (!c.ok) return { running_sha: now, contains_commit: null, note: `Whether the running build contains the commit could not be read: ${c.message}` };
  const s = String(c.body.status ?? '');
  if (s === 'ahead' || s === 'identical') return { running_sha: now, contains_commit: true, note: `vFarm runs a later build, ${now.slice(0, 8)}, which contains ${sha.slice(0, 8)} (${String(c.body.ahead_by)} commits after it).` };
  return { running_sha: now, contains_commit: s ? false : null, note: `vFarm runs ${now.slice(0, 8)}, which GitHub compares to ${sha.slice(0, 8)} as "${s || 'unknown'}".` };
}

export type Verification = 'verified' | 'failed' | 'builder_verified';

/** Pure: the verdict and one sentence to quote. */
export function combine(a: LegA | Unread, b: LegB | Unread, build: RunningBuild | null): { verification: Verification; says: string; unread_legs: string[] } {
  const missing: string[] = [];
  if (!a.readable) missing.push(`Leg A, the CI job steps (${a.reason}): ${a.message}`);
  if (!b.readable) missing.push(`Leg B, vFarm's stats check (${b.reason}): ${b.message}`);
  if (!a.readable || !b.readable) {
    return { verification: 'builder_verified', unread_legs: [...(a.readable ? [] : ['A']), ...(b.readable ? [] : ['B'])], says: `Not independently verified. Could not be read: ${missing.join(' ')}` };
  }
  const f = obj(b.run.freshness);
  const sweep = list(b.run.sweep);
  const good = sweep.filter((s) => s.status === 200).length;
  const facts = `${a.says} vFarm run ${String(b.run.run_id)} (audit ${String(b.run.audit_id)}): stats last updated ${String(f.age_minutes)} minutes before the check, ${Array.isArray(f.missing_days) ? f.missing_days.length : 'an unknown number of'} missing days, ${good} of ${sweep.length} sweep calls answered 200.${build ? ` ${build.note}` : ''}`;
  const bad = [...(a.passed ? [] : ['CI']), ...(b.passed ? [] : ["vFarm's stats check"]), ...(build?.contains_commit === false ? ['the running build does not contain the commit'] : [])];
  return bad.length
    ? { verification: 'failed', unread_legs: [], says: `Both legs were read and did not pass (${bad.join('; ')}). ${facts}` }
    : { verification: 'verified', unread_legs: [], says: `Both legs were read and passed. ${facts}` };
}
