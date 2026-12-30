/**
 * The Decision Watch Supervisor, in shadow mode (2 Dec 2026, Destiny — Jason in #bha-coordination
 * C0ASMPYQLG3 1796235110.417289, after Kavin's "Fix hardware issues" watch DW-1795199802687-ISHV: "when someone
 * does the actual work and fills the log correctly, the system closes the loop without extra manual steps").
 *
 * Jason's rules, as he set them in that thread:
 *   - Scope: session-log, CST and safety watches.
 *   - "Would close" only when the Codex record the watch points at has a proof type set, its evidence fields
 *     are filled, and the commits or logs it links resolve.
 *   - Anything not satisfied gets a precise "still missing X" reply in the watch's own thread, instead of a wait
 *     for Jason.
 *   - Auto-close stays OFF. This module never closes, snoozes or edits a watch. A real close is still
 *     close_decision_watch by Destiny or Jason until the shadow verdicts match the real closes, which
 *     `read()` compares.
 *
 * How a watch finds its Codex record, in this order: the watch's thread is that log's review card (Review Card
 * Channel and TS: Jason's card thread, where watches like ISHV are opened); the watch names a CODEX- id or a
 * Submission ID; else the owner's newest Codex log written after the watch opened with a WORK PART, with its
 * evidence stated, that names the watch or its linked record. A log that only mentions it is not its record (29 Dec
 * 2026, DW-1798123025827-0DWP: a log saying all three items were still silent was taken as the proof). None found
 * is itself what is missing.
 *
 * The proof type is set the way complete_parked_log sets it (`Proof Type Answer`, new 20 Nov), naming test_forced
 * or live_natural (SOP "Proof Type: Test Forced vs Live Natural"). After approval a builder had no way to set it,
 * which is how ISHV stood for twelve days, so the log's own builder can now reply in the watch thread
 * "proof type: live_natural, …" and the Supervisor writes that answer onto the log (`Proof Type Answer`,
 * `Proof Type Answered At`, `Proof Type Answer Link`; new field names). That is the builder's own answer on their
 * own log, not a close.
 *
 * Every verdict change is one `watch_supervisor_shadow` event; every "still missing" post is one
 * `watch_supervisor_still_missing` event, claimed before the post and given back if it is refused. Numbers in RULE.
 */
import { query } from './pg';
import * as slack from './slack';
import * as genieSlack from './genieSlack';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import * as serviceReads from './serviceReads';
import * as timers from './timers';
import { artefactIds } from './paySuggest';
import { isFormerBuilder } from './sources';
import { createHash } from 'node:crypto';

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

type Obj = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

export const RULE = {
  /** Shadow: verdicts and "still missing" posts only. A real close is a person's, until Jason says otherwise. */
  auto_close: false,
  every_ms: 15 * 60_000,
  /** At most this many "still missing" posts a UTC day, across all watches. */
  daily_posts: 12,
  /** Jason's own watches are decisions he owes, not logs, so they are not supervised. */
  skip_owners: ['U0A9V97949F'],
  scopes: ['session_log', 'cst', 'safety'] as const,
  SOP: 'SOP -- Decision Watch closure standard (81cd9c04-98fa-4f75-94a9-fed445fcce4e)',
  since: '2026-12-02T00:00:00Z',
};
export type Scope = (typeof RULE.scopes)[number];

// Narrow on purpose (review, 2 Dec): "burn" matched burn-in, "leak" matched an auth leak and "fire" an alert that
// fires, which put spec and contract watches in scope. A watch counts as safety only on these words.
const SAFETY = /\b(safety (?:check|test|risk|issue|hazard|incident)|unsafe|hazard(?:ous)?|electrical (?:fault|hazard|safety)|electrocution|electric(?:al)? shock|water leak|food[- ]safety)\b/i;
const NONE = /^\s*(none( stated)?|n\/?a|-|no evidence|not stated)\b/i;
const PROOF_WORD = /\b(test_forced|live_natural|test forced|live natural)\b/i;

export interface WatchLike {
  watch_id: string;
  decision: string;
  next_step: string | null;
  lane: string | null;
  owner_user_id: string;
  channel_id: string | null;
  thread_ts: string | null;
  record_kind: string | null;
  record_id: string | null;
  created_at: string | Date;
}

/** Which of Jason's three scopes a watch is in, or null. `codexLinked` is true when a Codex row was found for it. Pure. */
export function scopeOf(w: WatchLike, codexLinked: boolean, recordLane: string | null): Scope | null {
  if (RULE.skip_owners.includes(w.owner_user_id) || isFormerBuilder(w.owner_user_id)) return null;
  const text = `${w.decision} ${w.next_step ?? ''}`;
  if (codexLinked || /\bCODEX-\d/.test(text)) return 'session_log';
  if ((w.lane ?? '').toUpperCase() === 'CST' || (recordLane ?? '').toUpperCase() === 'CST') return 'cst';
  if (SAFETY.test(text)) return 'safety';
  return null;
}

/** The proof type set on a Codex row, or null. Pure. */
export function proofTypeOf(f: Obj): string | null {
  for (const k of ['proof_type', 'Proof Type', 'Proof Type Answer']) {
    const v = str(f[k]).trim();
    if (v && PROOF_WORD.test(v)) return v;
  }
  return null;
}

export interface Artefact { id: string; resolved: boolean | null; how: string }
export interface Judgement {
  verdict: 'would_close' | 'would_not_close' | 'cannot_tell';
  missing: string[];
  could_not_check: string[];
  proof_type: string | null;
  artefacts: Artefact[];
}

/** The rule on one Codex row, once its artefacts have been looked up. Pure. */
export function judge(f: Obj | null, artefacts: Artefact[], noRowWhy: string | null = null, builderArtefacts: Artefact[] = []): Judgement {
  if (!f) return { verdict: 'would_not_close', missing: [noRowWhy ?? 'a Codex record this watch points at'], could_not_check: [], proof_type: null, artefacts: [] };
  const missing: string[] = [];
  const pt = proofTypeOf(f);
  if (!pt) missing.push('a proof type on the Codex record (test_forced or live_natural), set on the record itself, not only in the transcript');
  let parts: Obj[] = [];
  try { parts = Array.isArray(f['Work Parts']) ? (f['Work Parts'] as Obj[]) : JSON.parse(str(f['Work Parts']) || '[]'); } catch { parts = []; }
  if (!parts.length) missing.push('evidence on the record (the review lists no work parts with evidence)');
  // Jason (2 Dec): link the evidence, or commit the bench files and attach them. After approval the review's parts
  // cannot be edited, so artefacts the builder linked in the watch thread ("evidence: …", written onto the log)
  // cover the narrated and uncommitted parts, but only when every one of them resolves.
  const builderCovers = builderArtefacts.length > 0 && builderArtefacts.every((a) => a.resolved === true);
  for (const p of builderCovers ? [] : parts) {
    const ev = str(p.evidence).trim();
    if (!ev || NONE.test(ev)) missing.push(`evidence for "${str(p.what).slice(0, 120)}"`);
    else if (/\bnarrated\b/i.test(ev) && !artefactIds(ev).length && !/https?:\/\//.test(ev)) missing.push(`a linked output (commit, file or log) for "${str(p.what).slice(0, 120)}", which is narrated only`);
    if (/\bnot committed\b|\buncommitted\b/i.test(ev)) missing.push(`a commit for "${str(p.what).slice(0, 120)}" (the log says it is not committed)`);
  }
  artefacts = [...artefacts, ...builderArtefacts.filter((b) => !artefacts.some((a) => a.id === b.id))];
  const unresolved = artefacts.filter((a) => a.resolved === false);
  for (const a of unresolved) missing.push(`${a.id} to resolve (${a.how})`);
  if (!artefacts.length && parts.length) missing.push('at least one linked commit, PR, execution, evidence record or log the work can be checked against');
  const couldNot = artefacts.filter((a) => a.resolved === null).map((a) => `${a.id} (${a.how})`);
  const uniq = [...new Set(missing)];
  return { verdict: uniq.length ? 'would_not_close' : couldNot.length ? 'cannot_tell' : 'would_close', missing: uniq, could_not_check: couldNot, proof_type: pt, artefacts };
}

const clip = (t: string, n: number): string => {
  const s = t.replace(/<!(channel|here|everyone)>/g, '').replace(/<@[A-Z0-9|]+[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/** The "still missing" reply. Pure. */
export function missingText(w: WatchLike, codexId: string | null, j: Judgement, builderId: string | null): string {
  const who = builderId || w.owner_user_id;
  const lines = j.missing.slice(0, 8).map((m, i) => `${i + 1}. ${m}`);
  const proofHow = j.missing.some((m) => m.startsWith('a proof type'))
    ? `\nTo set the proof type, reply in this thread starting "proof type:" with test_forced or live_natural and one line on what proves it; it is written onto ${codexId ?? 'the log'} as your answer.`
    : '';
  const evHow = j.missing.some((m) => /narrated only|not committed|^evidence for|at least one linked/.test(m))
    ? `\nTo link evidence, reply in this thread starting "evidence:" with the commit, PR, EV- record or file link; it is added to ${codexId ?? 'the log'} and checked.`
    : '';
  return [
    `<@${who}> Supervisor check on ${w.watch_id} (shadow mode: it closes nothing, a person still closes the watch).`,
    `${codexId ? `Codex record ${codexId}` : 'This watch'} does not meet the closure rule yet. Still missing:`,
    ...lines,
    proofHow,
    evHow,
    // The gaps are the log's, and one log often covers many things: clearing them is not what the watch asked for.
    // (30 Dec 2026: on Z3VG, a basin-refill watch, the reply listed a fuse order and said "ready to close".)
    `These are gaps on the log. They do not show that the watch is done. The watch still asks: ${clip(w.decision, 300)}`,
    `${RULE.SOP}.`,
  ].filter(Boolean).join('\n');
}

/** A builder's "evidence: …" reply naming at least one artefact or link, or null. Pure. */
export function parseEvidenceReply(text: string): string | null {
  const t = text.replace(/<@[A-Z0-9]+>/g, '').trim();
  const m = t.match(/^\s*\*?evidence\*?\s*[:=-]\s*([\s\S]{3,1500})$/i);
  if (!m) return null;
  if (!artefactIds(m[1]).length && !/https?:\/\//.test(m[1])) return null;
  return m[1].trim();
}

/** The text a builder added on their own log from the watch thread: proof type answer and evidence links. Pure. */
export function builderText(f: Obj): string {
  const links = Array.isArray(f['Evidence Links']) ? (f['Evidence Links'] as unknown[]).map(str) : [str(f['Evidence Links'])];
  return [str(f['Proof Type Answer']), ...links].filter(Boolean).join('\n');
}

/**
 * A builder's "proof type: …" reply, or null. Pure. The "proof type:" line may sit anywhere in the message, after
 * tags, a cc or a "Loop:" line (9 Dec 2026: Kavin's G3VH reply opened with tags and was skipped); the answer runs
 * from it to the next blank line.
 */
export function parseProofReply(text: string): string | null {
  const t = text.replace(/<@[A-Z0-9|]+[^>]*>/g, '').replace(/\r/g, '');
  const m = t.match(/(?:^|\n)[ \t>*_]*proof[ _-]?type[*_]*\s*[:=-]\s*([\s\S]{3,1500}?)(?:\n\s*\n|$)/i);
  if (!m || !PROOF_WORD.test(m[1])) return null;
  return m[1].trim();
}

/* ------------------------------------------------------------- lookups */

const PUBLIC = (process.env.PUBLIC_DASHBOARD_URL?.trim() || 'https://dashboard.bhanetwork.org').replace(/\/$/, '');

async function one(sql: string, params: unknown[]): Promise<boolean> {
  const r = await query(sql, params);
  return r.rows.length > 0;
}

async function github(path: string, q: Record<string, string> = {}): Promise<boolean | null> {
  const r = await serviceReads.read('github', path, q);
  if (r.ok !== true) return r.reason === 'not_found' ? false : null;
  if (path.startsWith('/search/')) {
    const m = str(r.text).match(/"total_count"\s*:\s*(\d+)/);
    return m ? Number(m[1]) > 0 : null;
  }
  return true;
}

/** Look up one artefact where this dashboard can. null = it cannot be checked from here. */
export async function resolveArtefact(id: string): Promise<Artefact> {
  try {
    // GitHub's commit search is incomplete and flaps from pass to pass (5 Dec 2026: the same seven shas on
    // DW-1794506052139-1E74 came back found and not found on two passes minutes apart), so a bare sha it does not
    // find is "could not check", never "missing". A full commit URL is still read exactly (gh: below).
    if (id.startsWith('sha:')) { const found = await github('/search/commits', { q: `hash:${id.slice(4)} org:${serviceReads.GITHUB_ORG}` }); return { id, resolved: found === true ? true : null, how: 'a commit in bhanetworkgh (bare sha, searched)' }; }
    if (id.startsWith('gh:')) {
      const [, repo, kind, ref] = id.split(':');
      const p = kind === 'pull' ? `/repos/${serviceReads.GITHUB_ORG}/${repo}/pulls/${ref}` : `/repos/${serviceReads.GITHUB_ORG}/${repo}/commits/${ref}`;
      return { id, resolved: await github(p), how: `${kind === 'pull' ? 'a pull request' : 'a commit'} in ${repo}` };
    }
    if (id.startsWith('execution:')) return { id, resolved: await one(`SELECT 1 FROM engine_execution_runs WHERE execution_id::text = $1`, [id.slice(10)]), how: 'an n8n execution held here' };
    if (id.startsWith('audit:')) return { id, resolved: await one(`SELECT 1 FROM engine_mcp_writes WHERE id::text = $1`, [id.slice(6)]), how: 'an audit line held here' };
    if (id.startsWith('EV-')) return { id, resolved: await one(`SELECT 1 FROM engine_evidence WHERE evidence_id = $1 AND NOT test`, [id]), how: 'an evidence record, not a test' };
    if (id.startsWith('INC-')) return { id, resolved: await one(`SELECT 1 FROM engine_incidents WHERE natural_id = $1`, [id]), how: 'an incident held here' };
    if (id.startsWith('REP-')) return { id, resolved: await one(`SELECT 1 FROM engine_repairs WHERE repair_id = $1`, [id]), how: 'a repair held here' };
  } catch (e) {
    return { id, resolved: null, how: `the lookup failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { id, resolved: null, how: 'not a kind this dashboard can look up' };
}

/** The artefacts a Codex row names: its work parts' evidence, plus github.com commit and PR links. */
export function namedArtefacts(f: Obj): string[] {
  let parts: Obj[] = [];
  try { parts = Array.isArray(f['Work Parts']) ? (f['Work Parts'] as Obj[]) : JSON.parse(str(f['Work Parts']) || '[]'); } catch { parts = []; }
  return artefactsIn(parts.map((p) => str(p.evidence)).join('\n'));
}

/** The artefacts a piece of text names. Pure. */
export function artefactsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/github\.com\/bhanetworkgh\/([\w.-]+)\/(commit|pull)\/([0-9a-f]{7,40}|\d+)/gi)) out.add(`gh:${m[1]}:${m[2].toLowerCase()}:${m[3]}`);
  // A UUID, an SOP id ("SOP 9369a5a3", a dashboard ?sop= link) or a commit URL already read above is not a bare
  // commit sha (5 Dec 2026: the first live pass asked for "sha:578b08c" and "sha:2573ad6", which were an SOP id and
  // an n8n version id, and posted them as missing).
  const bare = text
    .replace(/https?:\/\/github\.com\/bhanetworkgh\/[\w.-]+\/(?:commit|pull)\/[0-9a-f]{7,40}/gi, ' ')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/\b(?:SOP|sop=)\s*[0-9a-f]{7,8}\b/gi, ' ');
  for (const a of artefactIds(bare)) if (!a.startsWith('pr:') && !a.startsWith('run:') && !a.startsWith('dep-')) out.add(a);
  return [...out].slice(0, 12);
}

interface Row { id: string; fields: Obj }

/**
 * Whether one of the log's work parts, with evidence stated, names the watch or its record: by full id or by the
 * last four characters people write ("LPS9"). The transcript is not read: saying a thing is still owed names it too.
 * Pure.
 */
export function reportsWorkOn(f: Obj, refs: string[]): boolean {
  let parts: Obj[] = [];
  try { parts = Array.isArray(f['Work Parts']) ? (f['Work Parts'] as Obj[]) : JSON.parse(str(f['Work Parts']) || '[]'); } catch { return false; }
  const words = refs.flatMap((r) => [r, r.split('-').pop() ?? r]).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return false;
  // The four-character form is matched as written, capitals and all, so it cannot be an ordinary word.
  const named = new RegExp(`(?<![A-Za-z0-9])(?:${words.join('|')})(?![A-Za-z0-9])`);
  return parts.some((p) => {
    const ev = str(p.evidence).trim();
    return Boolean(ev) && !NONE.test(ev) && named.test(`${str(p.what)}\n${ev}`);
  });
}

async function codexFor(w: WatchLike): Promise<{ row: Row | null; how: string | null }> {
  if (w.channel_id && w.thread_ts) {
    const r = await query<Row>(`SELECT id::text, fields FROM engine_codex_submissions WHERE fields->>'Review Card Channel' = $1 AND fields->>'Review Card TS' = $2 ORDER BY id DESC LIMIT 1`, [w.channel_id, w.thread_ts]);
    if (r.rows[0]) return { row: r.rows[0], how: 'the watch is on this log\'s review card' };
  }
  const text = `${w.decision} ${w.next_step ?? ''}`;
  const named = text.match(/\bCODEX-[A-Za-z0-9-]+/);
  if (named) {
    const r = await query<Row>(`SELECT id::text, fields FROM engine_codex_submissions WHERE fields->>'Codex Entry ID' = $1 ORDER BY id DESC LIMIT 1`, [named[0]]);
    if (r.rows[0]) return { row: r.rows[0], how: `the watch names ${named[0]}` };
  }
  const refs = [w.watch_id, w.record_id].filter(Boolean) as string[];
  const r = await query<Row>(
    `SELECT id::text, fields FROM engine_codex_submissions
      WHERE fields->>'Builder User ID' = $1
        -- created_time is text, sometimes null (G89F, 5 Dec 2026: comparing it with a timestamptz threw on every pass,
        -- so the Supervisor judged no watch at all). Read it, else the log's Timestamp, only when it is an ISO date.
        AND (CASE WHEN coalesce(created_time, fields->>'Timestamp') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' THEN coalesce(created_time, fields->>'Timestamp')::timestamptz END) >= $2::timestamptz
        AND coalesce(fields->>'Jason Status','') <> 'Rejected'
        AND EXISTS (SELECT 1 FROM unnest($3::text[]) ref WHERE fields::text LIKE '%' || ref || '%')
      ORDER BY id DESC LIMIT 20`,
    [w.owner_user_id, new Date(w.created_at).toISOString(), [...refs, ...refs.map((x) => x.split('-').pop() ?? x)]],
  );
  const hit = r.rows.find((x) => reportsWorkOn(x.fields, refs));
  return hit ? { row: hit, how: `${w.owner_user_id}'s newest log with a work part on ${refs.join(' or ')}` } : { row: null, how: null };
}

const permalink = (ch: string, ts: string) => `https://bayshorizonnetwork.slack.com/archives/${ch}/p${ts.replace('.', '')}`;

/**
 * The log's own builder's "proof type:" and "evidence:" replies in the watch thread, written onto their log. Only
 * the builder named on the log counts; each reply is written once (keyed on its ts). Returns the links of the
 * replies written this pass.
 */
async function collectBuilderReplies(w: WatchLike, row: Row): Promise<string[]> {
  const builder = str(row.fields['Builder User ID']);
  if (!w.channel_id || !w.thread_ts || !builder) return [];
  const r = await slack.botCall('conversations.replies', { channel: w.channel_id, ts: w.thread_ts, limit: 200 }, 'form');
  if (!r.ok) return [];
  const msgs = ((r.messages as Obj[]) ?? []).filter((m) => str(m.user) === builder);
  const written: string[] = [];
  const held = Array.isArray(row.fields['Evidence Links']) ? (row.fields['Evidence Links'] as unknown[]).map(str) : [];
  for (const m of msgs) {
    const ts = str(m.ts);
    const link = permalink(w.channel_id, ts);
    const at = new Date(Number(ts.split('.')[0]) * 1000).toISOString();
    const codex = str(row.fields['Codex Entry ID']) || str(row.fields['Submission ID']);
    const opts = { endpoint: 'watch-supervisor', method: 'PATCH', key_label: 'server', note: 'the log\'s builder answered in the watch thread', t0: Date.now() };
    const pt = proofTypeOf(row.fields) ? null : parseProofReply(str(m.text));
    if (pt) {
      await engineWrite.patchRecord('codex', row.id, { 'Proof Type Answer': pt, 'Proof Type Answered At': at, 'Proof Type Answer Link': link }, opts);
      row.fields['Proof Type Answer'] = pt;
      await engineEvents.record({ event_type: 'watch_supervisor_proof_type_set', subject_id: w.watch_id, lane: 'BAYS', actor: builder, source_ref: link, detail: { codex, answer: pt.slice(0, 600) }, dedupe_key: `watch_sup_pt:${row.id}:${ts}` }).catch(() => undefined);
      written.push(link);
    }
    const ev = parseEvidenceReply(str(m.text));
    if (ev && !held.some((h) => h.includes(link))) {
      const entry = `${at} ${link}: ${ev}`;
      held.push(entry);
      await engineWrite.patchRecord('codex', row.id, { 'Evidence Links': [...held] }, opts);
      row.fields['Evidence Links'] = [...held];
      await engineEvents.record({ event_type: 'watch_supervisor_evidence_linked', subject_id: w.watch_id, lane: 'BAYS', actor: builder, source_ref: link, detail: { codex, evidence: ev.slice(0, 600) }, dedupe_key: `watch_sup_ev:${row.id}:${ts}` }).catch(() => undefined);
      written.push(link);
    }
  }
  return written;
}

/* ---------------------------------------------------------------- the pass */

export interface Checked {
  watch_id: string;
  owner_user_id: string;
  scope: Scope;
  codex: string | null;
  found_by: string | null;
  verdict: Judgement['verdict'];
  missing: string[];
  could_not_check: string[];
  proof_type: string | null;
  proof_type_set_from: string | null;
  posted: string | null;
  post_error: string | null;
}

async function postedToday(): Promise<number> {
  const r = await query<{ n: string }>(`SELECT count(*)::text n FROM engine_events WHERE event_type = 'watch_supervisor_still_missing' AND at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`, []);
  return Number(r.rows[0]?.n ?? 0);
}

/** One pass over every open watch. dry_run judges and writes and posts nothing. */
export async function run(opts: { dry_run?: boolean; watch_id?: string | null; post?: boolean } = {}): Promise<{ checked: Checked[]; skipped_out_of_scope: number; posts_left_today: number }> {
  const dry = opts.dry_run === true;
  const post = opts.post !== false;
  const ws = await query<WatchLike & { record_lane: string | null }>(
    `SELECT w.watch_id, w.decision, w.next_step, w.lane, w.owner_user_id, w.channel_id, w.thread_ts, w.record_kind, w.record_id, w.created_at,
            (SELECT l.fields->>'lane_tag' FROM engine_loops l WHERE w.record_kind = 'loops' AND l.natural_id = w.record_id ORDER BY l.updated_at DESC LIMIT 1) AS record_lane
       FROM engine_decision_watches w
      WHERE w.status = 'watching' AND NOT w.fixture AND ($1::text IS NULL OR w.watch_id = $1)
      ORDER BY w.created_at`,
    [opts.watch_id ?? null],
  );
  let left = Math.max(RULE.daily_posts - (await postedToday()), 0);
  const out: Checked[] = [];
  let skipped = 0;
  for (const w of ws.rows) {
    const found = await codexFor(w);
    const scope = scopeOf(w, Boolean(found.row), w.record_lane);
    if (!scope) { skipped++; continue; }
    const setFrom = !dry && found.row ? (await collectBuilderReplies(w, found.row).catch(() => [] as string[])).join(' ') || null : null;
    const arts = found.row ? await Promise.all(namedArtefacts(found.row.fields).map(resolveArtefact)) : [];
    const noRow = scope === 'session_log' ? null : `a Codex log from <@${w.owner_user_id}> that names ${w.watch_id}${w.record_id ? ` or ${w.record_id}` : ''}, with its proof type and evidence`;
    const barts = found.row ? await Promise.all(artefactsIn(builderText(found.row.fields)).map(resolveArtefact)) : [];
    const j = judge(found.row?.fields ?? null, arts, noRow, barts);
    const codex = found.row ? str(found.row.fields['Codex Entry ID']) || str(found.row.fields['Submission ID']) || null : null;
    const c: Checked = { watch_id: w.watch_id, owner_user_id: w.owner_user_id, scope, codex, found_by: found.how, verdict: j.verdict, missing: j.missing, could_not_check: j.could_not_check, proof_type: j.proof_type, proof_type_set_from: setFrom, posted: null, post_error: null };
    if (!dry) {
      const vh = hash(JSON.stringify([j.verdict, j.missing, j.could_not_check]));
      await engineEvents.record({ event_type: 'watch_supervisor_shadow', subject_id: w.watch_id, lane: 'BAYS', actor: 'watch-supervisor', source_ref: codex, detail: { scope, codex, found_by: found.how, verdict: j.verdict, missing: j.missing, could_not_check: j.could_not_check, proof_type: j.proof_type, artefacts: j.artefacts, auto_close: RULE.auto_close }, dedupe_key: `watch_sup:${w.watch_id}:${vh}` });
      // A still-missing post is about a Codex record, so only a watch whose record was found gets one; the rest are
      // shadow verdicts only (review, 2 Dec: CST and safety watches about decisions would otherwise be told to write a log).
      if (post && found.row && j.verdict === 'would_not_close' && w.channel_id && w.thread_ts) {
        const mh = hash(JSON.stringify(j.missing));
        const key = `watch_sup_missing:${w.watch_id}:${mh}`;
        const held = await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [key]);
        if (!held.rows.length && left > 0) {
          const builder = found.row ? str(found.row.fields['Builder User ID']) || null : null;
          const text = missingText(w, codex, j, builder);
          const claim = await engineEvents.record({ event_type: 'watch_supervisor_still_missing', subject_id: w.watch_id, lane: 'BAYS', actor: 'watch-supervisor', source_ref: permalink(w.channel_id, w.thread_ts), detail: { codex, missing: j.missing }, dedupe_key: key });
          if (claim.recorded) {
            const sent = await genieSlack.postAsGenie(w.channel_id, text, [], undefined, { thread_ts: w.thread_ts, guarded: true });
            if (sent.ok) {
              left--;
              c.posted = permalink(w.channel_id, sent.ts);
              await query(`UPDATE engine_events SET detail = detail || $2::jsonb WHERE id = $1`, [claim.id, JSON.stringify({ link: c.posted })]);
            } else {
              await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]);
              c.post_error = sent.error;
              console.error(`[watch-supervisor] ${w.watch_id}: the still-missing post was refused: ${sent.error}`);
            }
          }
        }
      }
    }
    out.push(c);
  }
  return { checked: out, skipped_out_of_scope: skipped, posts_left_today: left };
}

/** Shadow against reality: each supervised watch's last verdict beside what people actually did. */
export async function read(): Promise<Obj> {
  const r = await query<{ watch_id: string; status: string; closed_at: Date | null; owner_user_id: string; verdict: string; at: Date; detail: Obj }>(
    `SELECT DISTINCT ON (e.subject_id) e.subject_id AS watch_id, w.status, w.closed_at, w.owner_user_id, e.detail->>'verdict' AS verdict, e.at, e.detail
       FROM engine_events e JOIN engine_decision_watches w ON w.watch_id = e.subject_id
      WHERE e.event_type = 'watch_supervisor_shadow'
      ORDER BY e.subject_id, e.at DESC`,
    [],
  );
  const rows = r.rows.map((x) => {
    const closed = x.status !== 'watching';
    const match = !closed ? (x.verdict === 'would_close' ? 'pending_person' : 'agree_open') : x.verdict === 'would_close' ? 'agree_closed' : 'closed_without_record';
    return { watch_id: x.watch_id, owner_user_id: x.owner_user_id, status: x.status, closed_at: x.closed_at, verdict: x.verdict, verdict_at: x.at, scope: x.detail.scope, codex: x.detail.codex, missing: x.detail.missing, match };
  });
  const n = (m: string) => rows.filter((x) => x.match === m).length;
  const closedRows = rows.filter((x) => x.status !== 'watching');
  return {
    ok: true,
    mode: RULE.auto_close ? 'auto_close' : 'shadow',
    rule: `Shadow mode (Jason, 2 Dec 2026, C0ASMPYQLG3 1796235110.417289). Session-log, CST and safety watches. "would_close" only when the Codex record the watch points at has a proof type, filled evidence and linked artefacts that resolve; otherwise a "still missing" reply in the watch thread. Nothing is closed by the Supervisor; a real close is Destiny's or Jason's until these verdicts match the real closes.`,
    supervised: rows.length,
    counts: { agree_closed: n('agree_closed'), closed_without_record: n('closed_without_record'), pending_person: n('pending_person'), agree_open: n('agree_open') },
    agreement_on_closes: closedRows.length ? `${n('agree_closed')} of ${closedRows.length} real closes had a would_close verdict first` : 'no supervised watch has been closed yet',
    posts_today: await postedToday(),
    watches: rows,
    link: `${PUBLIC}/bays?tab=decision-watch`,
  };
}

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    timers.beat('watch supervisor');
    if (busy) return;
    busy = true;
    run()
      .then((r) => { const p = r.checked.filter((c) => c.posted).length; if (p) console.log(`[watch-supervisor] checked ${r.checked.length}, posted ${p} still-missing`); })
      .catch((e) => {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`[watch-supervisor] pass failed: ${msg}`);
        // Never silent (G89F, 5 Dec 2026: every pass had failed on a type error for days with only a log line):
        // one event an hour, which read_engine_events and the agents see.
        const hour = new Date().toISOString().slice(0, 13);
        engineEvents.record({ event_type: 'watch_supervisor_failed', subject_id: 'watch-supervisor', lane: 'BAYS', actor: 'watch-supervisor', source_ref: null, detail: { error: msg.slice(0, 500) }, dedupe_key: `watch_sup_failed:${hour}` }).catch(() => undefined);
      })
      .finally(() => (busy = false));
  };
  setTimeout(tick, 90_000).unref();
  timer = timers.every(tick, RULE.every_ms);
  timer.unref();
}
