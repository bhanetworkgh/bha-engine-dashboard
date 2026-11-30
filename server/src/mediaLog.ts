/**
 * The Media Twin daily log and weekly counts (30 Nov 2026, Destiny — Jason's ask of 27 Nov, C0AFR4BH9UH
 * 1795485826.492839, LOOP-1795814597682-Y31Y).
 *
 * Per day, per draft, per platform: the text the Media Twin wrote, every human edit before the decision (who, why,
 * when), every human decision with its reason, and the final text that went out with its live link. Per week
 * (Monday to Sunday, New York): drafts written, posts blocked by a person (a Reject), human edits before approval,
 * approvals, and posts that went live, each counted per platform and per approver.
 *
 * Jason's ask also named "the AI reviewer path". That part is dropped: the second review was retired on 26 Nov 2026
 * (CLAUDE.md, "The second review is retired; Approve posts"), so every decision since is a person's. Decisions the
 * retired reviewer wrote between 24 and 26 Nov are still listed as written, under `media-twin-reviewer`, and are
 * counted apart from a person's (`by_reviewer_retired`), never as a person's.
 *
 * Read only. The days are New York days, the Media Twin's own calendar (its draft runs at 6am New York). Test drafts
 * are left out and counted. `dailyLog` and `weekly` read the rows; `shape` and `count` are pure and pinned by
 * `npm run test:media-log`.
 */
import { query } from './pg';
import { APPROVERS, BACKUP_APPROVERS, PLATFORMS, REVIEWER_ID, type MediaPost, type Platform, type PlatformDraft } from './mediaPosts';

export const TZ = 'America/New_York';
export const REVIEWER_NOTE =
  'The AI reviewer path is not on this log: the second review was retired on 26 Nov 2026, so every decision since is a person’s. The reviewer’s own decisions from 24 to 26 Nov are listed as written and counted apart.';

export interface Decision {
  post_id: string;
  platform: string;
  decision: string;
  decided_by: string;
  note: string | null;
  via: string | null;
  at: string;
}

const nyDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const human = (by: string) => by !== REVIEWER_ID && by !== 'engine';
const nameOf = (by: string) => (APPROVERS[by] ? `${APPROVERS[by]}${BACKUP_APPROVERS.includes(by) ? ' (backup approver)' : ''}` : by === REVIEWER_ID ? 'the second review (retired 26 Nov)' : by);
const join = (text: string, thread: string[] | undefined) => [text, ...(thread ?? [])].join('\n\n');

/** The Monday to Sunday (New York) week a day falls in. Pure. */
export function weekOf(day: string): { from: string; to: string } {
  const d = new Date(`${day}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday 0
  const from = new Date(d.getTime() - dow * 864e5).toISOString().slice(0, 10);
  const to = new Date(d.getTime() + (6 - dow) * 864e5).toISOString().slice(0, 10);
  return { from, to };
}

export interface PlatformLog {
  platform: Platform;
  draft_text: string;
  edits: Array<{ at: string; by: string; by_name: string; reason: string; human: boolean }>;
  decisions: Array<{ decision: string; by: string; by_name: string; human: boolean; reason: string; via: string | null; at: string }>;
  decision_now: string;
  final_text: string | null;
  posted_url: string | null;
  posted_at: string | null;
  state: string;
}

/** One draft's log, platform by platform. Pure. */
export function shape(p: Pick<MediaPost, 'post_id' | 'platforms'>, decisions: Decision[]): PlatformLog[] {
  const out: PlatformLog[] = [];
  for (const k of PLATFORMS) {
    const d = (p.platforms as Partial<Record<Platform, PlatformDraft>>)[k];
    if (!d) continue;
    const edits = d.edits ?? [];
    const first = edits[0];
    const drafted = first ? join(first.before_text, first.before_thread) : join(d.text, d.thread);
    const ds = decisions.filter((x) => x.post_id === p.post_id && x.platform === k).sort((a, b) => a.at.localeCompare(b.at));
    out.push({
      platform: k,
      draft_text: drafted,
      edits: edits.map((e) => ({ at: e.at, by: e.by, by_name: nameOf(e.by), reason: e.reason, human: human(e.by) })),
      decisions: ds.map((x) => ({
        decision: x.decision,
        by: x.decided_by,
        by_name: nameOf(x.decided_by),
        human: human(x.decided_by),
        reason: x.note?.trim() || (x.decision === 'approve' ? 'No reason given: Approve carries no note.' : 'No reason recorded.'),
        via: x.via,
        at: x.at,
      })),
      decision_now: d.decision,
      final_text: d.posted_url || d.posted_at ? join(d.text, d.thread) : null,
      posted_url: d.posted_url ?? null,
      posted_at: d.posted_at ?? null,
      state: d.posted_url ? 'live' : d.decision === 'approved' ? 'approved, not live yet' : d.decision === 'rejected' ? 'rejected, rewritten as the next revision' : ['blocked', 'target'].includes(d.claim_check_status) ? `held by the claim check (${d.claim_check_status})` : 'waiting on a decision',
    });
  }
  return out;
}

export interface WeekCounts {
  from: string;
  to: string;
  drafts: number;
  originals: number;
  rewrites: number;
  platform_drafts: number;
  blocked_by_human: number;
  approved_by_human: number;
  human_edits_before_approval: number;
  platforms_edited_before_approval: number;
  went_live: number;
  by_reviewer_retired: number;
  test_drafts_left_out: number;
  by_platform: Record<string, { drafts: number; blocked_by_human: number; human_edits: number; approved_by_human: number; went_live: number }>;
  by_approver: Record<string, { approved: number; blocked: number }>;
}

/** The week's counts from the drafts and decisions it touched. Pure. */
export function count(from: string, to: string, posts: MediaPost[], decisions: Decision[]): WeekCounts {
  const inWeek = (iso: string | null | undefined) => !!iso && nyDay(iso) >= from && nyDay(iso) <= to;
  const real = posts.filter((p) => !p.test);
  const c: WeekCounts = {
    from,
    to,
    drafts: 0,
    originals: 0,
    rewrites: 0,
    platform_drafts: 0,
    blocked_by_human: 0,
    approved_by_human: 0,
    human_edits_before_approval: 0,
    platforms_edited_before_approval: 0,
    went_live: 0,
    by_reviewer_retired: 0,
    test_drafts_left_out: posts.filter((p) => p.test && inWeek(p.created_at)).length,
    by_platform: Object.fromEntries(PLATFORMS.map((k) => [k, { drafts: 0, blocked_by_human: 0, human_edits: 0, approved_by_human: 0, went_live: 0 }])),
    by_approver: {},
  };
  const testIds = new Set(posts.filter((p) => p.test).map((p) => p.post_id));
  for (const p of real) {
    const plats = Object.entries(p.platforms ?? {}) as Array<[Platform, PlatformDraft]>;
    if (inWeek(p.created_at)) {
      c.drafts++;
      if (p.parent_post_id) c.rewrites++;
      else c.originals++;
      for (const [k] of plats) (c.platform_drafts++, c.by_platform[k] && c.by_platform[k].drafts++);
    }
    for (const [k, d] of plats) {
      const edits = (d.edits ?? []).filter((e) => human(e.by) && inWeek(e.at));
      if (edits.length) {
        c.human_edits_before_approval += edits.length;
        c.platforms_edited_before_approval++;
        if (c.by_platform[k]) c.by_platform[k].human_edits += edits.length;
      }
      if (d.posted_at && inWeek(d.posted_at)) (c.went_live++, c.by_platform[k] && c.by_platform[k].went_live++);
    }
  }
  for (const x of decisions) {
    if (testIds.has(x.post_id) || !inWeek(x.at)) continue;
    if (!human(x.decided_by)) {
      c.by_reviewer_retired++;
      continue;
    }
    const a = (c.by_approver[nameOf(x.decided_by)] ??= { approved: 0, blocked: 0 });
    const bp = c.by_platform[x.platform];
    if (x.decision === 'reject') (c.blocked_by_human++, a.blocked++, bp && bp.blocked_by_human++);
    else if (x.decision === 'approve') (c.approved_by_human++, a.approved++, bp && bp.approved_by_human++);
  }
  return c;
}

async function rows(fromIso: string, toIso: string): Promise<{ posts: MediaPost[]; decisions: Decision[] }> {
  // Every draft that could touch the window: written, edited, decided or posted in it. Edits and posts sit inside the
  // platforms blob, so the drafts are taken by their updated_at too.
  const r = await query<Record<string, unknown>>(
    `SELECT post_id, run_date, revision, parent_post_id, status, card, platforms, test, created_at, updated_at
       FROM engine_media_posts WHERE created_at < $2::timestamptz AND updated_at >= $1::timestamptz ORDER BY created_at`,
    [fromIso, toIso],
  );
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v ?? ''));
  const posts = r.rows.map((x) => ({ ...(x as unknown as MediaPost), run_date: (x.run_date instanceof Date ? x.run_date.toISOString() : String(x.run_date ?? '')).slice(0, 10), created_at: iso(x.created_at), updated_at: iso(x.updated_at) }));
  const d = await query<Record<string, unknown>>(
    `SELECT post_id, platform, decision, decided_by, note, via, at FROM engine_media_post_decisions WHERE at >= $1::timestamptz AND at < $2::timestamptz ORDER BY at`,
    [fromIso, toIso],
  );
  const decisions = d.rows.map((x) => ({ ...(x as unknown as Decision), at: iso(x.at) }));
  return { posts, decisions };
}

/** A New York day as a UTC window, padded a day either side so every hour of it is inside; callers filter by nyDay. */
const span = (from: string, to: string) => [new Date(`${from}T00:00:00Z`).getTime() - 864e5, new Date(`${to}T00:00:00Z`).getTime() + 2 * 864e5].map((t) => new Date(t).toISOString()) as [string, string];

const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

/** One New York day: every draft dated that day (its run date), platform by platform, and that day's week counts. */
export async function dailyLog(day?: string | null) {
  const d = isDay(day) ? day : nyDay(new Date().toISOString());
  const w = weekOf(d);
  const [fromIso, toIso] = span(w.from, w.to);
  const { posts, decisions } = await rows(fromIso, toIso);
  const allDecisions = await query<Record<string, unknown>>(
    `SELECT post_id, platform, decision, decided_by, note, via, at FROM engine_media_post_decisions WHERE post_id = ANY($1) ORDER BY at`,
    [posts.filter((p) => p.run_date === d).map((p) => p.post_id)],
  );
  const dayDecisions = allDecisions.rows.map((x) => ({ ...(x as unknown as Decision), at: x.at instanceof Date ? x.at.toISOString() : String(x.at) }));
  const drafts = posts
    .filter((p) => p.run_date === d && !p.test)
    .map((p) => ({
      post_id: p.post_id,
      revision: p.revision,
      replaces: p.parent_post_id ?? null,
      status: p.status,
      headline: String((p.card as Record<string, unknown> | null)?.headline ?? '').replace(/\*/g, ''),
      created_at: p.created_at,
      platforms: shape(p, dayDecisions),
    }));
  return {
    day: d,
    timezone: TZ,
    drafts,
    test_drafts_left_out: posts.filter((p) => p.run_date === d && p.test).length,
    week: count(w.from, w.to, posts, decisions),
    approvers: Object.entries(APPROVERS).map(([id, name]) => ({ id, name, backup: BACKUP_APPROVERS.includes(id) })),
    reviewer_note: REVIEWER_NOTE,
    note: drafts.length ? null : `No Media Twin draft is dated ${d}. The draft runs Monday to Friday at 6am New York.`,
  };
}

/** One week's counts (Monday to Sunday, New York, the week holding `day`). */
export async function weekly(day?: string | null): Promise<WeekCounts & { timezone: string; reviewer_note: string }> {
  const d = isDay(day) ? day : nyDay(new Date().toISOString());
  const w = weekOf(d);
  const [fromIso, toIso] = span(w.from, w.to);
  const { posts, decisions } = await rows(fromIso, toIso);
  return { ...count(w.from, w.to, posts, decisions), timezone: TZ, reviewer_note: REVIEWER_NOTE };
}
