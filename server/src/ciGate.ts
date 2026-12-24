/**
 * The CI gate for a close that rests on a pull request: SOP 081b6e04, as code (24 Dec 2026, Jason in C0BN30RU3UK
 * 1798131707.687139: "the 7-step check must block at the first missing proof and name it … We should not have two
 * different CI rulebooks. This SOP is now the bar"). One rule for the close helper (loopClosure.ts) and for every door
 * that closes a loop (infraGate.ts).
 *
 *   1  the pull request is read: its head, its merge commit
 *   2  CI green on the head satisfies the gate
 *   3  otherwise a commit C that contains the head or the merge commit
 *   4  with CI green on C (ciStatus.judge)
 *   5  and C in the deployed chain: a live Render deploy of C or a later commit, or a dated evidence record showing the
 *      version C carries (or C itself) running on the device
 *   6  all three: satisfied, and the line saying so goes on the loop
 *   7  otherwise blocked, naming the first proof missing
 *
 * What the loop says (ci_run_ids, "CI GATE:" lines, a commit in a line naming the pull request) only tells the check
 * where to look first. Every step is read from GitHub, Render or the evidence store, never from the loop's words.
 * CI_CLOSE_GUARD=warn or off is the rollback for the doors; the helper always applies the rule.
 */
import * as sr from './serviceReads';
import * as ciStatus from './ciStatus';
import * as engineEvents from './engineEvents';
import { query } from './pg';

type Obj = Record<string, unknown>;
export const SOP = '081b6e04';
export interface PrRef { repo: string; number: number }
export interface Ci { verdict: ciStatus.Verdict | 'unread'; says: string; runs: Array<{ id: number; conclusion: string | null }> }
export interface Pr { head: string; merge: string | null; merged: boolean; merged_at: string | null; base: string; state: string }
export interface LiveDeploy { service: string; deploy: string; commit: string; at: string }
/** An evidence record on the loop: held, not a test, not replaced. */
export interface DeviceRecord { id: string; date: string; text: string }

/** Everything the check reads from outside, so a test can stand in for it. A string is why it could not be read. */
export interface Reader {
  pr: (p: PrRef) => Promise<Pr | string>;
  ci: (repo: string, sha: string) => Promise<Ci>;
  /** Is `inner` in the history of `outer`? null when that could not be read. */
  contains: (repo: string, inner: string, outer: string) => Promise<boolean | null>;
  /** A short or full commit id as the full one, or null. */
  commit: (repo: string, sha: string) => Promise<string | null>;
  runCommit: (repo: string, run: number) => Promise<string | null>;
  /** Commits on `branch` that GitHub Actions ran on since `since`, oldest first. */
  later: (repo: string, branch: string, since: string) => Promise<string[]>;
  deploys: (repo: string) => Promise<LiveDeploy[] | string>;
  /** The files the pull request changed; empty when they could not be read. */
  files: (p: PrRef) => Promise<string[]>;
  /** The VERSION, as of `sha`, of each component the pull request changed. */
  versions: (p: PrRef, sha: string) => Promise<Array<{ component: string; version: string }>>;
}

export interface GateResult {
  ok: boolean;
  pr: PrRef;
  read: boolean;
  merged: boolean;
  state: string;
  /** 'head' when CI on the head was enough, 'commit' when it rests on C, 'documents' when it changed no code. */
  by: 'head' | 'commit' | 'documents' | null;
  head: string | null;
  merge: string | null;
  commit: string | null;
  runs: number[];
  deployed: string | null;
  /** The first proof missing, in the SOP's words, or null. */
  missing: string | null;
  notes: string[];
  /** The SOP's record line. */
  line: string | null;
}

const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const lines = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : str(v) ? [str(v)] : []);
const s7 = (sha: string): string => sha.slice(0, 7);
/** Commits tried for one pull request. Each costs a handful of reads. */
export const MAX_COMMITS = 15;
/** A close waits on this, so the search stops here. */
export const SEARCH_MS = 20_000;

/** Pure: every pull request a text names in full, or as "repo #12" in pr_ids. */
export function prsIn(text: string, ids: unknown = null): PrRef[] {
  const out = new Map<string, PrRef>();
  const add = (repo: string, n: string) => { const k = `${repo.toLowerCase()}#${n}`; if (!out.has(k)) out.set(k, { repo, number: Number(n) }); };
  for (const m of text.matchAll(/github\.com\/bhanetworkgh\/([A-Za-z0-9._-]+)\/pull\/(\d+)/gi)) add(m[1], m[2]);
  for (const m of lines(ids).join(' ').matchAll(/([A-Za-z][A-Za-z0-9._-]*)\s*#\s*(\d+)\b/g)) add(m[1], m[2]);
  return [...out.values()];
}

/** Pure: where the loop says to look. Nothing here is believed; it is read first. */
export function hintsOf(fields: Obj, p: PrRef): { shas: string[]; runs: number[] } {
  const runs = [...new Set(lines(fields.ci_run_ids).join(' ').match(/\b\d{8,}\b/g) ?? [])].map(Number);
  const text = [...lines(fields.decision_log), str(fields['Close Evidence'])];
  const names = new RegExp(`\\b(?:PR\\s*#?\\s*|pull/|#)${p.number}\\b`, 'i');
  const near = text.filter((l) => names.test(l) || runs.some((r) => l.includes(String(r))));
  const shas = near.flatMap((l) => l.match(/\b[0-9a-f]{7,40}\b/g) ?? []).filter((x) => /[a-f]/.test(x) && /\d/.test(x));
  // Newest lines first: a later ruling names the commit that counts.
  return { shas: [...new Set(shas.reverse())].slice(0, 8), runs: runs.slice(0, 5) };
}

const DOCUMENT = /\.(?:mdx?|txt|rst|pdf|png|jpe?g|svg)$/i;
const DEVICE = /\b(?:vfarm-pi|raspberry|pi(?!\/)|rack|deploy(?:ed)?|service active)\b/i;
const esc = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Pure: the record that shows this version, or this commit, on the device. */
export function deviceProof(records: DeviceRecord[], sha: string, versions: Array<{ component: string; version: string }>): { text: string; components: string[] } | null {
  const usable = records.filter((r) => r.date && DEVICE.test(r.text));
  const shown = versions.flatMap((v) => {
    const r = usable.find((x) => new RegExp(`(?<![\\d.])${esc(v.version)}(?![\\d]|\\.\\d)`).test(x.text));
    return r ? [{ component: v.component, text: `${r.id}, ${r.date.slice(0, 10)}, shows ${v.component} ${v.version} running, the VERSION at ${s7(sha)}` }] : [];
  });
  if (shown.length) return { text: shown.map((x) => x.text).join('; '), components: shown.map((x) => x.component) };
  const named = usable.find((x) => new RegExp(`\\b${s7(sha)}[0-9a-f]*\\b`).test(x.text) && /\b(?:deployed|live|running)\b/i.test(x.text));
  return named ? { text: `${named.id}, ${named.date.slice(0, 10)}, names ${s7(sha)} as deployed`, components: versions.map((v) => v.component) } : null;
}

/** The seven steps for one pull request. */
export async function gate(p: PrRef, hints: { shas: string[]; runs: number[] }, records: DeviceRecord[], r: Reader): Promise<GateResult> {
  const out: GateResult = { ok: false, pr: p, read: false, merged: false, state: 'unknown', by: null, head: null, merge: null, commit: null, runs: [], deployed: null, missing: null, notes: [], line: null };
  const block = (missing: string): GateResult => ({ ...out, missing });

  // 1
  const pr = await r.pr(p);
  if (typeof pr === 'string') return block(`the pull request could not be read (${pr}), so nothing is claimed about it`);
  Object.assign(out, { read: true, merged: pr.merged, state: pr.state, head: pr.head, merge: pr.merged ? pr.merge : null });

  // 2
  const head = await r.ci(p.repo, pr.head);
  if (head.verdict === 'green') {
    const runs = head.runs.map((x) => x.id);
    return { ...out, ok: true, by: 'head', commit: pr.head, runs, line: `CI GATE: ${p.repo} PR ${p.number}, CI green on its head ${s7(pr.head)}; CI run ${runs.join(', ')}.` };
  }
  if (head.verdict === 'unread') return block(`CI could not be read (${head.says}), so nothing is claimed about it`);
  const none = `no green CI on head or on any containing commit (head ${s7(pr.head)}: ${head.says})`;
  if (!pr.merged || !pr.merge) return block(none);

  // The SOP is about a pull request's code being live. One that changed only documents has none.
  const files = await r.files(p);
  if (files.length && files.every((f) => DOCUMENT.test(f))) return { ...out, ok: true, by: 'documents', commit: pr.merge, line: `CI GATE: ${p.repo} PR ${p.number} changed documents only (${files.length} file${files.length === 1 ? '' : 's'}), merged as ${s7(pr.merge)}; no code to test or deploy.` };

  // 3 to 5, one commit at a time: what the loop names, then the merge commit, then what CI ran on after it.
  const tried = new Set<string>();
  const until = Date.now() + SEARCH_MS;
  let undeployed: string | null = null;
  let red: string | null = null;
  let outside: string | null = null;
  let unread: string | null = null;
  const tryOne = async (c: string, named: boolean): Promise<GateResult | null> => {
    if (tried.has(c) || tried.size >= MAX_COMMITS) return null;
    tried.add(c);
    if (c === pr.head) return null;
    const viaMerge = c === pr.merge ? true : await r.contains(p.repo, pr.merge!, c);
    const viaHead = viaMerge ? null : await r.contains(p.repo, pr.head, c);
    const holds = viaMerge || viaHead ? true : viaMerge === null || viaHead === null ? null : false;
    if (holds === null) { unread ??= `whether ${s7(c)} contains the pull request could not be read from GitHub`; return null; }
    if (!holds) { if (named) outside ??= `no containment proof for PR head ${s7(pr.head)} in commit ${s7(c)}`; return null; }
    const ci = await r.ci(p.repo, c);
    if (ci.verdict === 'unread') { unread ??= `CI on ${s7(c)} could not be read (${ci.says})`; return null; }
    if (ci.verdict !== 'green') {
      const bad = ci.runs.find((x) => x.conclusion !== 'success');
      if (bad) red ??= `CI on ${s7(c)} not green (run ${bad.id}, ${bad.conclusion ?? 'not finished'})`;
      return null;
    }
    const live = await r.deploys(p.repo);
    let deployed: string | null = null;
    if (typeof live !== 'string') {
      for (const d of live) {
        if (d.commit !== c && !(await r.contains(p.repo, c, d.commit))) continue;
        deployed = `Render deploy ${d.deploy} (${d.service}), live since ${d.at.slice(0, 10)} on ${s7(d.commit)}`;
        break;
      }
    }
    const notes: string[] = [];
    if (!deployed) {
      const versions = records.length ? await r.versions(p, c) : [];
      const shown = deviceProof(records, c, versions);
      deployed = shown?.text ?? null;
      const rest = shown ? versions.filter((v) => !shown.components.includes(v.component)) : [];
      if (rest.length) notes.push(`${p.repo} PR ${p.number} also changed ${rest.map((v) => `${v.component} (${v.version} at ${s7(c)})`).join(', ')}, which no record on the loop shows running`);
    }
    if (!deployed) {
      undeployed ??= `no deployed-chain proof for commit ${s7(c)} (need deploy or VERSION record with date)${typeof live === 'string' ? `; Render could not be read (${live})` : ''}`;
      return null;
    }
    // 6
    const runs = ci.runs.map((x) => x.id);
    return {
      ...out, ok: true, by: 'commit', commit: c, runs, deployed, notes,
      line: `CI GATE: ${p.repo} PR ${p.number} head ${s7(pr.head)}${c === pr.merge ? ` merged as ${s7(c)}` : ` (merged as ${s7(pr.merge!)}) contained in ${s7(c)}`}; CI run ${runs.join(', ')} green on ${s7(c)}; deployed: ${deployed}.`,
    };
  };

  for (const run of hints.runs) { const c = await r.runCommit(p.repo, run); const hit = c && (await tryOne(c, true)); if (hit) return hit; }
  for (const x of hints.shas) { const c = await r.commit(p.repo, x); const hit = c && (await tryOne(c, false)); if (hit) return hit; }
  const own = await tryOne(pr.merge, false);
  if (own) return own;
  // Searching on is pointless once a green commit is held and nothing could show any commit deployed.
  const live = await r.deploys(p.repo);
  const provable = (typeof live !== 'string' && live.length > 0) || records.some((x) => x.date && DEVICE.test(x.text));
  let cut = false;
  if (provable || !undeployed) {
    for (const c of await r.later(p.repo, pr.base, pr.merged_at ?? '')) {
      cut = tried.size >= MAX_COMMITS || Date.now() > until || Boolean(undeployed && !provable);
      if (cut) break;
      const hit = await tryOne(c, false);
      if (hit) return hit;
    }
  }

  // 7: the proof that failed furthest along is the one to go and get.
  return block(`${undeployed ?? red ?? unread ?? outside ?? none}${cut && provable ? `; ${tried.size} commits were read, so name the commit on the loop if it is a later one` : ''}`);
}

/* ------------------------------------------------------------- live reads */

const at = (v: unknown, k: string): unknown => (v && typeof v === 'object' ? (v as Obj)[k] : undefined);
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);

/** Reads GitHub and Render, each thing once. */
export function liveReader(fetcher?: sr.Fetcher): Reader {
  const memo = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, f: () => Promise<T>): Promise<T> => { if (!memo.has(key)) memo.set(key, f()); return memo.get(key) as Promise<T>; };
  const gh = (repo: string, path: string, q: Record<string, string> = {}) => sr.readJson('github', `/repos/${sr.GITHUB_ORG}/${repo}${path}`, q, fetcher);
  const versionAt = (repo: string, dir: string, sha: string): Promise<string | null> => once(`v:${repo}:${dir}:${sha}`, async () => {
    const f = await gh(repo, `/contents/${[...dir.split('/').filter(Boolean), 'VERSION'].map(encodeURIComponent).join('/')}`, { ref: sha });
    const t = f.ok ? str(at(f.body, 'content')) : '';
    return (/^\s*version:\s*v?(\d+\.\d+\.\d+[\w.+-]*)/im.exec(t) ?? /^\s*v?(\d+\.\d+\.\d+[\w.+-]*)\s*$/m.exec(t))?.[1] ?? null;
  });
  const filesOf = (p: PrRef): Promise<string[]> => once(`f:${p.repo}:${p.number}`, async () => {
    const r = await gh(p.repo, `/pulls/${p.number}/files`, { per_page: '100' });
    return r.ok ? arr(r.body).map((x) => str(x.filename)) : [];
  });
  return {
    pr: (p) => once(`pr:${p.repo}:${p.number}`, async () => {
      const r = await gh(p.repo, `/pulls/${p.number}`);
      if (!r.ok) return r.message;
      const b = r.body as Obj;
      return { head: str(at(b.head, 'sha')), merge: str(b.merge_commit_sha) || null, merged: b.merged === true, merged_at: str(b.merged_at) || null, base: str(at(b.base, 'ref')), state: str(b.state) };
    }),
    ci: (repo, sha) => once(`ci:${repo}:${sha}`, async () => {
      const r = await ciStatus.read({ repo, sha }, fetcher);
      return r.ok === true ? { verdict: r.verdict as ciStatus.Verdict, says: str(r.says), runs: (r.runs as Ci['runs']) ?? [] } : { verdict: 'unread', says: str(r.message ?? r.reason), runs: [] };
    }),
    contains: (repo, inner, outer) => once(`in:${repo}:${inner}:${outer}`, async () => {
      if (inner === outer) return true;
      // Page 2 leaves out the changed files. Whole, a long compare answers 422 "diff is taking too long".
      const r = await gh(repo, `/compare/${inner}...${outer}`, { page: '2', per_page: '1' });
      if (!r.ok) return r.reason === 'not_found' ? false : null;
      const s = str(at(r.body, 'status'));
      return s === 'ahead' || s === 'identical' ? true : s ? false : null;
    }),
    commit: (repo, sha) => once(`c:${repo}:${sha}`, async () => {
      const r = await gh(repo, `/commits/${sha}`, { page: '2', per_page: '1' });
      return r.ok ? str(at(r.body, 'sha')) || null : null;
    }),
    runCommit: (repo, run) => once(`run:${repo}:${run}`, async () => {
      const r = await gh(repo, `/actions/runs/${run}`);
      return r.ok ? str(at(r.body, 'head_sha')) || null : null;
    }),
    later: (repo, branch, since) => once(`l:${repo}:${branch}:${since}`, async () => {
      const r = await gh(repo, '/actions/runs', { branch, event: 'push', per_page: '100', ...(since ? { created: `>=${since}` } : {}) });
      return r.ok ? [...new Set(arr(at(r.body, 'workflow_runs')).filter((x) => x.conclusion === 'success').map((x) => str(x.head_sha)).reverse())] : [];
    }),
    deploys: (repo) => once(`d:${repo}`, async () => {
      const r = await sr.readJson('render', '/services', { limit: '100' }, fetcher);
      if (!r.ok) return r.message;
      const mine = arr(r.body).map((x) => (x.service ?? {}) as Obj).filter((x) => str(x.repo).toLowerCase().replace(/\.git$/, '').endsWith(`/${sr.GITHUB_ORG}/${repo}`.toLowerCase()) && x.suspended !== 'suspended' && !/preview/i.test(str(x.name)));
      const out: LiveDeploy[] = [];
      for (const x of mine) {
        const d = await sr.readJson('render', `/services/${str(x.id)}/deploys`, { limit: '20' }, fetcher);
        if (!d.ok) return d.message;
        const live = arr(d.body).map((y) => (y.deploy ?? {}) as Obj).find((y) => y.status === 'live');
        if (live && str(at(live.commit, 'id'))) out.push({ service: str(x.name), deploy: str(live.id), commit: str(at(live.commit, 'id')), at: str(live.finishedAt ?? live.createdAt) });
      }
      return out;
    }),
    files: filesOf,
    versions: async (p, sha) => {
      const files = await filesOf(p);
      const found = new Map<string, string>();
      for (const dir of [...new Set(files.map((f) => f.split('/').slice(0, -1).join('/')))].slice(0, 20)) {
        // The nearest VERSION above the file is the component's.
        for (let d = dir; ; d = d.split('/').slice(0, -1).join('/')) {
          const v = await versionAt(p.repo, d, sha);
          if (v) { found.set(d || p.repo, v); break; }
          if (!d) break;
        }
      }
      return [...found].map(([component, version]) => ({ component, version }));
    },
  };
}

/** The records a device proof may rest on: held, not a test, not replaced, named on the loop or filed under it. */
export async function recordsFor(loopId: string, text: string): Promise<DeviceRecord[]> {
  const ids = [...new Set(text.match(/\bEV-\d{6,}-[A-Z0-9]{3,6}\b/g) ?? [])];
  const r = await query<{ id: string; date: string | null; text: string }>(
    `SELECT e.evidence_id AS id, to_char(coalesce(e.written_at, e.saved_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, concat_ws(E'\\n', e.title, e.proves, e.text) AS text
       FROM engine_evidence e
      WHERE (e.evidence_id = ANY($1) OR e.loop_id = $2) AND e.test = false
        AND NOT EXISTS (SELECT 1 FROM engine_evidence n WHERE n.supersedes = e.evidence_id)
      ORDER BY e.evidence_id DESC LIMIT 60`,
    [ids, loopId],
  );
  return r.rows.map((x) => ({ id: x.id, date: x.date ?? '', text: x.text }));
}

/* -------------------------------------------------------- the closing doors */

export type Mode = 'refuse' | 'warn' | 'off';
export const mode = (env: NodeJS.ProcessEnv = process.env): Mode => {
  const m = str(env.CI_CLOSE_GUARD).trim().toLowerCase();
  return m === 'warn' || m === 'off' ? m : 'refuse';
};

/** Pure: the pull requests a close rests on, or none when this write is not a close or names no pull request. */
export function restsOn(before: Obj | null, fields: Obj): PrRef[] {
  if (str(fields.Status).toLowerCase() !== 'closed' || str((before ?? {}).Status).toLowerCase() === 'closed') return [];
  const after = { ...(before ?? {}), ...fields } as Obj;
  const named = prsIn(str(after['Close Evidence']), after.pr_ids);
  return named.length || !/\d{8,}/.test(str(after.ci_run_ids)) ? named : prsIn(JSON.stringify(after));
}

export interface CloseVerdict { applies: boolean; ok: boolean; mode: Mode; message: string | null; missing: string[]; lines: string[] }

/** One close is judged twice in a second, by the write guards and by the write; the second takes the first's answer. */
const held = new Map<string, { at: number; v: Promise<CloseVerdict> }>();
const HOLD_MS = 60_000;

export async function judgeClose(loopId: string, before: Obj | null, fields: Obj, o: { reader?: Reader; records?: DeviceRecord[]; mode?: Mode } = {}): Promise<CloseVerdict> {
  const m = o.mode ?? mode();
  const prs = m === 'off' ? [] : restsOn(before, fields);
  if (!prs.length) return { applies: false, ok: true, mode: m, message: null, missing: [], lines: [] };
  const after = { ...(before ?? {}), ...fields } as Obj;
  const run = async (): Promise<CloseVerdict> => {
    const reader = o.reader ?? liveReader();
    const records = o.records ?? (await recordsFor(loopId, JSON.stringify(after)));
    const missing: string[] = [];
    const said: string[] = [];
    for (const p of prs) {
      const g = await gate(p, hintsOf(after, p), records, reader);
      if (g.ok && g.line) said.push(g.line);
      else if (g.read && !g.merged && g.state === 'closed') said.push(`${p.repo} PR ${p.number} was closed without merging, so it is not counted.`);
      else missing.push(`${p.repo} PR ${p.number}: ${g.missing}`);
    }
    if (!missing.length) return { applies: true, ok: true, mode: m, message: null, missing, lines: said };
    const gap = missing.join('; ');
    return {
      applies: true, ok: false, mode: m, missing, lines: said,
      message: m === 'refuse'
        ? `A close that rests on a pull request needs its CI proof (SOP ${SOP}). Missing: ${gap}. Add the missing proof to the loop, for example the evidence record showing the version running, and close again. Nothing was written.`
        : `Warning (SOP ${SOP}): this close rests on a pull request and is missing: ${gap}.`,
    };
  };
  if (o.reader || o.records) return run();
  const key = JSON.stringify([loopId, m, prs, after.ci_run_ids, after.decision_log, after['Close Evidence']]);
  const now = Date.now();
  for (const [k, x] of held) if (now - x.at > HOLD_MS) held.delete(k);
  const hit = held.get(key);
  if (hit) return hit.v;
  const v = run();
  held.set(key, { at: now, v });
  v.catch(() => held.delete(key));
  return v;
}

/** On every door, after the other close rules: refuses, or writes the gate's line on the loop. */
export async function closeDoor(via: string, before: Obj | null, fields: Obj, id: string): Promise<{ fields: Obj; warning?: string; refusal?: string }> {
  const v = await judgeClose(id, before, fields);
  if (!v.applies) return { fields };
  const day = new Date().toISOString().slice(0, 10);
  if (!v.ok) {
    await engineEvents.record({
      event_type: v.mode === 'refuse' ? 'ci_close_refused' : 'ci_close_warned',
      subject_id: id, lane: str(fields.lane_tag ?? (before ?? {}).lane_tag) || null, actor: 'engine',
      detail: { sop: SOP, via, missing: v.missing },
      dedupe_key: `ci_close:${v.mode}:${id}:${new Date().toISOString().slice(0, 13)}`,
    }).catch((e) => console.error(`[ciGate] event not recorded: ${e instanceof Error ? e.message : String(e)}`));
    if (v.mode === 'refuse') return { fields, refusal: `ci_gate_missing: ${v.message}` };
  }
  const add = [...v.lines, ...(v.ok ? [] : [`closed without its CI proof. Missing: ${v.missing.join('; ')}.`])].map((l) => `${day} (engine, SOP ${SOP}): ${l}`);
  return { fields: { ...fields, decision_log: [...lines('decision_log' in fields ? fields.decision_log : (before ?? {}).decision_log), ...add] }, ...(v.message ? { warning: v.message } : {}) };
}
