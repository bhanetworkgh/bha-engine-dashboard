/**
 * What happens after a P1 guard ships, run by the engine (29 Dec 2026; Jason's standard in C0ASMPYQLG3
 * 1798568136.990049 on PR 209: "adjust Genie so this sequence becomes default engine behavior, not manual patching").
 *
 * Every P1 guard is listed in GUARDS. For each, a pass:
 *   1. confirms from GitHub and Render that the pull request is merged, CI is green on its head and a live deploy holds it;
 *   2. unless the loop already carries the DEPLOY EVIDENCE line, drafts it and asks once on an approval card. Approve
 *      writes it to the loop; a deny or an expiry is never asked again;
 *   3. opens one watch, "guard live and exercised once on each surface";
 *   4. closes that watch when a real run has hit the guard on every surface (`hit`, called by the guarded code; a test
 *      record or a dry run never counts).
 *
 * A new guard is an entry here plus a `hit` call on each surface. A new p1_ refusal code that no entry names fails
 * server/test/p1-guards.test.cjs.
 */
import * as approvals from './approvals';
import * as ciGate from './ciGate';
import * as dw from './decisionWatch';
import * as engineEvents from './engineEvents';
import { query } from './pg';
import * as timers from './timers';

export interface Guard {
  key: string;
  name: string;
  repo: string;
  pr: number;
  loop: string;
  /** Where the ask and the watch live. */
  channel: string;
  thread: string;
  /** Surface id to what a person calls it. The watch closes when each has a real hit. */
  surfaces: Record<string, string>;
  /** The refusal codes this guard answers with. */
  codes: string[];
  limits: string;
  /** A watch opened by hand before this file existed: tracked, not opened again. */
  watch_id?: string;
}

export const GUARDS: Guard[] = [
  {
    key: 'p1_vision_claim',
    name: 'P1 vision claim guard',
    repo: 'bha-engine-dashboard',
    pr: 209,
    loop: 'LOOP-1798496735295-OH6X',
    channel: 'C0ASMPYQLG3',
    thread: '1797592608.196679',
    surfaces: { media_post: 'Media Twin Approve and send', pilot_email: 'pilot emails', sop_spec: 'P1-tagged SOPs and specs' },
    codes: ['p1_vision_sensor_only'],
    limits: 'A word check. Loop notes and Slack are not guarded.',
    watch_id: 'DW-1798568140037-25R6',
  },
  {
    key: 'p1_claim_change',
    name: 'P1 claim-change guard',
    repo: 'bha-engine-dashboard',
    pr: 238,
    loop: 'LOOP-1798496735295-OH6X',
    channel: 'C0B8JTE51PG',
    thread: '1797905032.141179',
    surfaces: { loop_write: 'every loop write (MCP, n8n and the page)' },
    codes: ['p1_claim_change'],
    limits: 'Who wrote a spec-change line is what the line says. It does not judge whether the new wording moves the claim.',
    watch_id: 'DW-1798577849589-FQ01',
  },
];

const DESTINY = 'U0AEW3TBYH1';

export type Verdict = 'blocked' | 'allowed';

/** One real run through a guard on one surface. Never throws: a count that cannot be written must not stop the guarded action. */
export async function hit(key: string, surface: string, verdict: Verdict, ref: string): Promise<void> {
  try {
    await engineEvents.record({ event_type: 'p1_guard_hit', subject_id: key, actor: 'p1 guard', source_ref: ref, detail: { surface, verdict }, dedupe_key: `p1_guard_hit:${key}:${surface}:${verdict}:${ref}` });
  } catch (e) {
    console.error(`[p1Guards] hit on ${key}/${surface} (${ref}) not recorded: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Pure: the surfaces no real run has reached yet. */
export function unhit(g: Guard, hits: Array<{ surface: string }>): string[] {
  return Object.keys(g.surfaces).filter((s) => !hits.some((h) => h.surface === s));
}

/** Pure: does the loop already say this pull request's deploy evidence? */
export function hasEvidence(fields: Record<string, unknown>, pr: number): boolean {
  const log = Array.isArray(fields.decision_log) ? fields.decision_log : [fields.decision_log];
  return log.some((l) => typeof l === 'string' && l.includes('DEPLOY EVIDENCE') && new RegExp(`\\bPR ${pr}\\b`).test(l));
}

export interface Live { merge: string; runs: number[]; deploy: string; service: string; at: string }

/** Merged, CI green on the head, and a live deploy that holds the merge commit: all three or a reason. */
export async function confirmLive(g: Guard, r: ciGate.Reader): Promise<Live | string> {
  const pr = await r.pr({ repo: g.repo, number: g.pr });
  if (typeof pr === 'string') return `PR ${g.pr} could not be read: ${pr}`;
  if (!pr.merged || !pr.merge) return `PR ${g.pr} is not merged`;
  const ci = await r.ci(g.repo, pr.head);
  if (ci.verdict !== 'green') return `CI on PR ${g.pr} head is ${ci.verdict}: ${ci.says}`;
  const live = await r.deploys(g.repo);
  if (typeof live === 'string') return `Render could not be read: ${live}`;
  for (const d of live) {
    if (d.commit !== pr.merge && !(await r.contains(g.repo, pr.merge, d.commit))) continue;
    return { merge: pr.merge, runs: ci.runs.map((x) => x.id), deploy: d.deploy, service: d.service, at: d.at };
  }
  return `no live deploy holds ${pr.merge.slice(0, 7)}`;
}

/** Pure: the line that goes on the loop. */
export function evidenceLine(g: Guard, l: Live, today: string): string {
  return `${today} (engine, approved on card): DEPLOY EVIDENCE, ${g.name} (PR ${g.pr}). https://github.com/bhanetworkgh/${g.repo}/pull/${g.pr} merged as ${l.merge.slice(0, 7)}, CI run ${l.runs.join(', ')} green, Render deploy ${l.deploy} (${l.service}) live at ${l.at}. Live on: ${Object.values(g.surfaces).join('; ')}. ${g.limits}`;
}

export interface Deps {
  reader: () => ciGate.Reader;
  ask: typeof approvals.request;
}
const LIVE: Deps = { reader: () => ciGate.liveReader(), ask: approvals.request };

async function done(g: Guard, step: string): Promise<boolean> {
  return (await query(`SELECT 1 FROM engine_events WHERE dedupe_key = $1`, [`p1_guard:${g.key}:${step}`])).rows.length > 0;
}
async function mark(g: Guard, step: string, detail: Record<string, unknown>): Promise<void> {
  await engineEvents.record({ event_type: `p1_guard_${step}`, subject_id: g.key, actor: 'p1 guards', source_ref: g.loop, detail, dedupe_key: `p1_guard:${g.key}:${step}` });
}

/** One guard, one pass. Returns what it did, in words. */
export async function run(g: Guard, deps: Deps = LIVE, now = new Date()): Promise<string[]> {
  const did: string[] = [];
  const loop = await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [g.loop]);
  if (!loop.rows[0]) return [`${g.loop} is not held, so nothing was done`];

  if (!(await done(g, 'evidence_held')) && hasEvidence(loop.rows[0].fields, g.pr)) {
    await mark(g, 'evidence_held', { pr: g.pr });
    did.push('evidence is on the loop');
  }
  const needAsk = !hasEvidence(loop.rows[0].fields, g.pr) && !(await done(g, 'evidence_asked')) && !(await done(g, 'evidence_held'));
  const needWatch = !g.watch_id && !(await done(g, 'watch_opened'));

  if (needAsk || needWatch) {
    const live = await confirmLive(g, deps.reader());
    if (typeof live === 'string') return [...did, `not live yet: ${live}`];
    if (needAsk) {
      const line = evidenceLine(g, live, now.toISOString().slice(0, 10));
      const r = await deps.ask({
        tool: 'update_record',
        args: { kind: 'loops', natural_id: g.loop, append: { decision_log: line }, requester_user_id: DESTINY, channel_id: g.channel, thread_ts: g.thread },
        target: g.loop,
        summary: `write the deploy evidence for the ${g.name} on ${g.loop}:\n${line}`,
      });
      if (r.posted) {
        await mark(g, 'evidence_asked', { pr: g.pr, approval_id: r.row.approval_id, card: r.link });
        did.push(`asked to write the evidence (${r.row.approval_id})`);
      } else did.push(`the ask did not post, so it is tried again: ${r.error}`);
    }
    if (needWatch) {
      const w = await dw.open({
        decision: `${g.name} (PR ${g.pr}) live and exercised once on: ${Object.values(g.surfaces).join(', ')}. Closes by itself when a real run has hit the guard on each.`,
        owner_user_id: DESTINY,
        next_step: `One real run through each: ${Object.values(g.surfaces).join(', ')}.`,
        channel_id: g.channel,
        thread_ts: g.thread,
        record_kind: 'loops',
        record_id: g.loop,
        created_by: DESTINY,
        created_via: 'p1 guards',
        auto_key: `p1_guard:${g.key}`,
      });
      // A second guard on the same thread and loop would be handed the first one's watch: say so, never adopt it.
      if (w.ok && (w.created || w.watch.auto_key === `p1_guard:${g.key}`)) {
        await mark(g, 'watch_opened', { watch_id: w.watch.watch_id });
        did.push(`watch ${w.watch.watch_id} opened`);
      } else did.push(`no watch was opened: ${w.ok ? `${w.watch.watch_id} already watches this thread and loop` : w.message}`);
    }
  }

  const opened = await query<{ watch_id: string | null }>(`SELECT detail->>'watch_id' AS watch_id FROM engine_events WHERE dedupe_key = $1`, [`p1_guard:${g.key}:watch_opened`]);
  const watch = g.watch_id ?? opened.rows[0]?.watch_id;
  if (watch && !(await done(g, 'watch_closed'))) {
    const hits = await query<{ surface: string; verdict: string; ref: string }>(`SELECT DISTINCT ON (detail->>'surface') detail->>'surface' AS surface, detail->>'verdict' AS verdict, source_ref AS ref FROM engine_events WHERE event_type = 'p1_guard_hit' AND subject_id = $1 ORDER BY detail->>'surface', at`, [g.key]);
    const left = unhit(g, hits.rows);
    if (!left.length) {
      const seen = hits.rows.map((h) => `${g.surfaces[h.surface] ?? h.surface}: ${h.verdict} (${h.ref})`).join('; ');
      const c = await dw.close(watch, DESTINY, 'answered', `Exercised on every surface. ${seen}`, now, `https://dashboard.bhanetwork.org/open-loops/${g.loop}`);
      if (c.ok || c.reason === 'already_closed') {
        await mark(g, 'watch_closed', { watch_id: watch, hits: hits.rows });
        did.push(`watch ${watch} closed`);
      } else did.push(`watch ${watch} not closed: ${c.message}`);
    } else did.push(`not yet hit: ${left.join(', ')}`);
  }
  return did;
}

export async function sweep(deps: Deps = LIVE): Promise<void> {
  for (const g of GUARDS) {
    try {
      const did = await run(g, deps);
      if (did.some((d) => /did not post|no watch was opened|not closed|not held/.test(d))) console.error(`[p1Guards] ${g.key}: ${did.join('; ')}`);
    } catch (e) {
      console.error(`[p1Guards] ${g.key} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

export function startSweeping(): void {
  timers.every(() => void sweep(), 5 * 60_000).unref?.();
}
