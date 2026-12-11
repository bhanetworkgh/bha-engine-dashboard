/**
 * Every changed file of a pull request, whole, for Genie's review_pr_checks (11 Dec 2026, Destiny; Genie on PR #125
 * head 889444d said "no diff came back" for all 19 files). The check never fetched anything: the model had to pass each
 * diff in, the file list was over 40,000 characters, and Genie's tools cut it. So the dashboard reads the files with its
 * own GitHub read token and hands them back whole; the model passes only the repo and the pull number.
 * Reads only. A page GitHub refuses is a named failure, never a short list that looks complete.
 */
import * as serviceReads from './serviceReads';

type Fetcher = typeof fetch;
const MAX_PAGES = 30;
const PER_PAGE = 100;

export type PrFile = { filename: string; status: string | null; additions: number | null; patch: string | null };

export async function readPrFiles(repo: string, pull: number, fetcher: Fetcher = fetch): Promise<Record<string, unknown>> {
  if (!/^[A-Za-z0-9._-]+$/.test(repo)) return { ok: false, reason: 'bad_repo', message: 'repo is the repository name only, for example bha_cst.' };
  if (!Number.isInteger(pull) || pull < 1) return { ok: false, reason: 'bad_pull', message: 'pull_number is the pull request number.' };
  const org = serviceReads.GITHUB_ORG;
  const get = async (path: string, query: Record<string, string>): Promise<{ ok: true; body: unknown } | { ok: false; out: Record<string, unknown> }> => {
    const no = serviceReads.refusal('github', path, query);
    if (no) return { ok: false, out: no as unknown as Record<string, unknown> };
    const t = serviceReads.target('github', path);
    if ('missing' in t) return { ok: false, out: { ok: false, reason: 'not_configured', message: `${t.missing} is not set on this service.` } };
    const qs = new URLSearchParams(query).toString();
    try {
      const r = await fetcher(qs ? `${t.url}?${qs}` : t.url, { method: 'GET', headers: t.headers, signal: AbortSignal.timeout(30_000) });
      const raw = await r.text();
      if (!r.ok) return { ok: false, out: { ok: false, reason: r.status === 401 || r.status === 403 ? 'not_authorised' : r.status === 404 ? 'not_found' : 'upstream_error', status: r.status, message: `GitHub answered ${r.status} for ${path}${qs ? '?' + qs : ''}.`, raise: true } };
      return { ok: true, body: JSON.parse(raw) };
    } catch (e) {
      return { ok: false, out: { ok: false, reason: 'unreachable', message: `GitHub could not be read: ${e instanceof Error ? e.message : String(e)}`, raise: true } };
    }
  };

  const meta = await get(`/repos/${org}/${repo}/pulls/${pull}`, {});
  if (!meta.ok) return meta.out;
  const m = (meta.body ?? {}) as { changed_files?: number; head?: { sha?: string } };
  const files: PrFile[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await get(`/repos/${org}/${repo}/pulls/${pull}/files`, { per_page: String(PER_PAGE), page: String(page) });
    if (!r.ok) return { ...r.out, page, got_so_far: files.length };
    const rows = Array.isArray(r.body) ? (r.body as Array<Record<string, unknown>>) : [];
    for (const f of rows) {
      files.push({
        filename: String(f.filename ?? ''),
        status: typeof f.status === 'string' ? f.status : null,
        additions: typeof f.additions === 'number' ? f.additions : null,
        patch: typeof f.patch === 'string' ? f.patch : null,
      });
    }
    if (rows.length < PER_PAGE) break;
  }
  const expected = typeof m.changed_files === 'number' ? m.changed_files : null;
  const noPatch = files.filter((f) => f.patch === null).map((f) => f.filename);
  const complete = expected === null ? true : files.length === expected;
  return {
    ok: true,
    repo,
    pull_number: pull,
    head_sha: m.head?.sha ?? null,
    changed_files: expected,
    files_returned: files.length,
    complete,
    ...(complete ? {} : { note: `GitHub says ${expected} files changed and ${files.length} came back, so the list is short.` }),
    no_patch: noPatch,
    ...(noPatch.length ? { no_patch_note: 'These files came back with no patch (binary or too large): read each with get_file_contents at the head sha and pass it as content.' } : {}),
    files,
  };
}
