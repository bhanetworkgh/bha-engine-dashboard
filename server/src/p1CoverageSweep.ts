/**
 * The daily P1 coverage sweep (31 Dec 2026, Destiny, with Ahad as architect; LOOP-1798572193294-BKZY, watch
 * DW-1798575878228-EESN; Jason in C0ASMPYQLG3 1798494549.265149, 29 Dec 2026).
 *
 * Once per UTC day it reads p1_coverage (p1Coverage.ts). Every loop marked P1 with no live milestone and no
 * milestone_exemption gets one governance-failure watch on its owner (auto_key p1gov:<loop_id>), and one short
 * summary goes to the coordination channel, clean days included.
 *
 * The day is recorded (`p1_coverage_sweep`) only when the read, every watch and the post all worked. Anything that
 * failed is said once that day in the engine alerts channel and tried again; a watch already open is never doubled.
 */
import * as decisionWatch from './decisionWatch';
import * as engineEvents from './engineEvents';
import { PEOPLE } from './mcp/northStarTools';
import * as p1Coverage from './p1Coverage';
import { query } from './pg';
import * as slack from './slack';
import { isFormerBuilder } from './sources';
import * as timers from './timers';

export const RULE = {
  /** The day is swept from this many minutes past midnight UTC. */
  after_minutes: 30,
  every_minutes: 10,
  /** Who owes a loop with no assignee, or one whose assignee has left. */
  steward: 'U0AEW3TBYH1',
  listed: 15,
} as const;

export const VIA = 'p1-coverage-sweep';
const CHANNEL = () => process.env.P1_COVERAGE_CHANNEL?.trim() || 'C0ASMPYQLG3'; // #bha-coordination

export interface Flagged { loop_id: string; owner: string; watch_id: string; created: boolean }
export interface Swept {
  ok: boolean;
  day: string;
  dry_run: boolean;
  marked: number;
  uncovered: string[];
  watches: Flagged[];
  already?: boolean;
  reason?: string;
}

export const ownerOf = (assignee: string | null): string =>
  assignee && /^[UW][A-Z0-9]{6,}$/.test(assignee) && !isFormerBuilder(assignee) ? assignee : RULE.steward;

const nameOf = (id: string) => PEOPLE[id] ?? id;

/** Pure. The day's post. */
export function summaryText(r: { day: string; marked: number; watches: Flagged[] }): string {
  const head = `*P1 coverage, ${r.day} (UTC)*: ${r.marked} loop${r.marked === 1 ? '' : 's'} marked P1, ${r.watches.length} with no milestone or exemption.`;
  if (!r.watches.length) return `${head} Nothing to flag.`;
  const lines = r.watches.slice(0, RULE.listed).map((w) => `• ${w.loop_id}: ${nameOf(w.owner)}, governance watch ${w.watch_id}${w.created ? ' (opened today)' : ' (already open)'}`);
  if (r.watches.length > RULE.listed) lines.push(`• and ${r.watches.length - RULE.listed} more`);
  return [head, ...lines].join('\n');
}

/** The open sweep watch on this loop, or a new one. A closed one never stops a later gap being watched. */
async function watchFor(loop: string, owner: string, day: string): Promise<Flagged> {
  const held = await query<{ watch_id: string; owner_user_id: string; status: string; auto_key: string }>(
    `SELECT watch_id, owner_user_id, status, auto_key FROM engine_decision_watches WHERE auto_key = $1 OR auto_key LIKE $1 || ':%' ORDER BY created_at DESC`,
    [`p1gov:${loop}`],
  );
  const live = held.rows.find((w) => w.status === 'watching' || w.status === 'escalated');
  if (live) return { loop_id: loop, owner: live.owner_user_id, watch_id: live.watch_id, created: false };
  const r = await decisionWatch.open({
    decision: `P1 governance failure: ${loop} is marked P1 and has no live milestone and no milestone_exemption.`,
    owner_user_id: owner,
    lane: 'SELF_IMPROVEMENT',
    next_step: 'Put the loop on a dated milestone, or write its milestone_exemption with the reason, then close this watch on that proof.',
    record_kind: 'loops',
    record_id: loop,
    created_via: VIA,
    auto_key: held.rows.length ? `p1gov:${loop}:${day}` : `p1gov:${loop}`,
  });
  if (!r.ok) throw new Error(`no watch on ${loop}: ${r.message}`);
  return { loop_id: loop, owner: r.watch.owner_user_id, watch_id: r.watch.watch_id, created: r.created };
}

/** Said once a day in the engine alerts channel. Never throws. */
async function alertFailed(day: string, reason: string): Promise<void> {
  try {
    const claim = await engineEvents.record({ event_type: 'p1_coverage_sweep_failed', subject_id: day, lane: 'ENGINE', actor: VIA, detail: { reason }, dedupe_key: `p1_coverage_sweep_failed:${day}` });
    if (!claim.recorded) return;
    const channel = process.env.QUOTA_ALERT_CHANNEL?.trim();
    const res = channel ? await slack.botCall('chat.postMessage', { channel, text: `P1 coverage sweep failed for ${day}: ${reason}. It is tried again every ${RULE.every_minutes} minutes.`, unfurl_links: false }) : { ok: false, error: 'QUOTA_ALERT_CHANNEL is not set' };
    if (!res.ok) console.error(`[p1-coverage-sweep] failure alert for ${day} not posted (${res.error}): ${reason}`);
  } catch (e) {
    console.error(`[p1-coverage-sweep] failure alert for ${day} failed: ${e instanceof Error ? e.message : String(e)} (${reason})`);
  }
}

export type Post = (channel: string, text: string) => Promise<{ ok: boolean; error?: string }>;
const postSlack: Post = (channel, text) => slack.botCall('chat.postMessage', { channel, text, unfurl_links: false });

export async function run(now = new Date(), opts: { dry_run?: boolean; post?: Post; read?: typeof p1Coverage.read } = {}): Promise<Swept> {
  const day = now.toISOString().slice(0, 10);
  const out: Swept = { ok: false, day, dry_run: opts.dry_run === true, marked: 0, uncovered: [], watches: [] };
  const key = `p1_coverage_sweep:${day}`;
  try {
    if (!out.dry_run && (await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [key])).rows.length) return { ...out, ok: true, already: true };
    const c = await (opts.read ?? p1Coverage.read)();
    out.marked = c.marked;
    out.uncovered = c.uncovered.map((u) => u.loop_id);
    if (out.dry_run) return { ...out, ok: true };
    for (const u of c.uncovered) out.watches.push(await watchFor(u.loop_id, ownerOf(u.assignee), day));
    const claim = await engineEvents.record({ event_type: 'p1_coverage_sweep', subject_id: day, lane: 'ENGINE', actor: VIA, detail: { marked: c.marked, covered: c.covered.length, exempt: c.exempt.length, uncovered: out.uncovered, watches: out.watches, text_only_uncovered: c.text_only.uncovered }, dedupe_key: key });
    if (!claim.recorded) return { ...out, ok: true, already: true };
    let posted: { ok: boolean; error?: string };
    try {
      posted = await (opts.post ?? postSlack)(CHANNEL(), summaryText({ day, marked: c.marked, watches: out.watches }));
    } catch (e) {
      posted = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (!posted.ok) {
      await query(`DELETE FROM engine_events WHERE dedupe_key = $1`, [key]);
      throw new Error(`the summary was not posted: ${posted.error}`);
    }
    return { ...out, ok: true };
  } catch (e) {
    const reason = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    console.error(`[p1-coverage-sweep] ${day} not swept: ${reason}`);
    if (!out.dry_run) await alertFailed(day, reason);
    return { ...out, reason };
  }
}

let started = false;
let busy = false;

export function startSweeping(): void {
  if (started) return;
  started = true;
  const tick = () => {
    timers.beat('p1 coverage sweep');
    const now = new Date();
    if (busy || now.getTime() - Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`) < RULE.after_minutes * 60_000) return;
    busy = true;
    run(now)
      .then((r) => { if (r.ok && !r.already) console.log(`[p1-coverage-sweep] ${r.day}: ${r.marked} marked, ${r.uncovered.length} uncovered`); })
      .catch((e) => console.error(`[p1-coverage-sweep] pass failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  };
  setTimeout(tick, 150_000).unref();
  timers.every(tick, RULE.every_minutes * 60_000).unref();
}
