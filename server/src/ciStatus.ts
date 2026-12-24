/**
 * CI status, read the agreed way (9 Dec 2026, Destiny — LOOP-1796421354990-IHWH; Jason in C0AD3PM603T 1796738966.516699
 * and his IHWH ruling of 8 Dec: CI is read from GitHub Actions runs for the exact head SHA, and it is green only when runs
 * exist for that SHA and their conclusion is success). Genie's own GitHub read answers 403 on check-runs; this reads
 * /actions/runs through the dashboard's GitHub read key, so Genie and the PR page read the same runs.
 *
 * `judge` is pure and is the rule: no run for the SHA is not green; any run still going is pending; every workflow's
 * newest run must be success. Read only: it re-runs nothing and merges nothing.
 */
import * as sr from './serviceReads';

export interface Run { id: number; name: string; head_sha: string; status: string; conclusion: string | null; run_attempt?: number; created_at: string; html_url: string; workflow_id: number; event?: string }
export type Verdict = 'green' | 'red' | 'pending' | 'no_runs';

/** Pure: the newest run of each workflow for the SHA decides; green only when every one concluded success. */
export function judge(sha: string, runs: Run[]): { verdict: Verdict; says: string; runs: Array<Pick<Run, 'id' | 'name' | 'status' | 'conclusion' | 'html_url' | 'created_at'>> } {
  const mine = runs.filter((r) => r.head_sha === sha);
  const newest = new Map<number, Run>();
  for (const r of mine) {
    const held = newest.get(r.workflow_id);
    if (!held || r.created_at > held.created_at || (r.created_at === held.created_at && (r.run_attempt ?? 1) > (held.run_attempt ?? 1))) newest.set(r.workflow_id, r);
  }
  const list = [...newest.values()].sort((a, b) => a.name.localeCompare(b.name));
  const out = list.map((r) => ({ id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, html_url: r.html_url, created_at: r.created_at }));
  const short = sha.slice(0, 7);
  if (!list.length) return { verdict: 'no_runs', says: `No GitHub Actions run is recorded for ${short}, so CI is not green for it.`, runs: out };
  const going = list.filter((r) => r.status !== 'completed');
  if (going.length) return { verdict: 'pending', says: `${going.length} of ${list.length} workflow run(s) on ${short} have not finished (${going.map((r) => r.name).join(', ')}), so CI is not green yet.`, runs: out };
  const bad = list.filter((r) => r.conclusion !== 'success');
  if (bad.length) return { verdict: 'red', says: `CI is not green on ${short}: ${bad.map((r) => `${r.name} ${r.conclusion ?? 'no conclusion'} (run ${r.id})`).join('; ')}.`, runs: out };
  return { verdict: 'green', says: `CI is green on ${short}: ${list.map((r) => `${r.name} success (run ${r.id})`).join('; ')}.`, runs: out };
}

/** Read one repository's CI for a pull request (its current head) or a commit SHA. */
export async function read(input: { repo: string; pr?: number; sha?: string }, fetcher?: sr.Fetcher): Promise<Record<string, unknown>> {
  const repo = String(input.repo ?? '').trim();
  if (!/^[A-Za-z0-9._-]+$/.test(repo)) return { ok: false, reason: 'bad_repo', message: 'repo is a bhanetworkgh repository name, e.g. bha_cst.' };
  const base = `/repos/${sr.GITHUB_ORG}/${repo}`;
  let sha = String(input.sha ?? '').trim();
  let pr: Record<string, unknown> | null = null;
  if (input.pr) {
    const p = await sr.readJson('github', `${base}/pulls/${Number(input.pr)}`, {}, fetcher);
    if (!p.ok) return { ...p, step: 'pull request' };
    pr = p.body as Record<string, unknown>;
    sha = String(((pr?.head as Record<string, unknown>) ?? {}).sha ?? '');
  }
  if (sha && !/^[0-9a-f]{40}$/i.test(sha)) {
    // Page 2 leaves out the changed files, which can be very long.
    const c = await sr.readJson('github', `${base}/commits/${sha}`, { page: '2', per_page: '1' }, fetcher);
    if (!c.ok) return { ...c, step: 'commit' };
    sha = String((c.body as Record<string, unknown>).sha ?? '');
  }
  if (!/^[0-9a-f]{40}$/i.test(sha)) return { ok: false, reason: 'no_sha', message: 'Give pr (a pull request number) or sha (a commit, short or full).' };
  // Read whole: a commit with several runs is past the 30,000 characters a cut read returns.
  const r = await sr.readJson('github', `${base}/actions/runs`, { head_sha: sha, per_page: '100' }, fetcher);
  if (!r.ok) return { ...r, step: 'actions runs', note: 'A 403 or 404 here is the read key, not CI: say CI could not be read, never that it is red.' };
  const body = r.body as Record<string, unknown>;
  const j = judge(sha, (body.workflow_runs as Run[]) ?? []);
  return {
    ok: true,
    repo: `${sr.GITHUB_ORG}/${repo}`,
    ...(pr ? { pr: Number(input.pr), pr_state: pr.state, merged: pr.merged, draft: pr.draft } : {}),
    head_sha: sha,
    ...j,
    rule: 'Read from GitHub Actions runs for the exact head SHA (Jason, IHWH, 8 Dec 2026): green only when runs exist for it and the newest run of every workflow concluded success.',
  };
}
