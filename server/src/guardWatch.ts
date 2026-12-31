/**
 * Genie-first for guard families, held by the engine (31 Dec 2026; Jason in C0AFEAEHWR2 1798493864.365959,
 * SOP 82e1109d section 12: "no new guard is done until it went through Genie first pre-merge, or, if it landed
 * first, Genie has retrofitted SOP + memory + loop with a proof-pack and closed the corrective watch").
 *
 * Every pass reads the merged pull requests of the repos that hold guards. For one that changes guard or
 * close-check code:
 *   - "through Genie first" is Genie's own SOP, shared memory and loop writes naming the pull request, all
 *     before the merge. Nothing else is needed;
 *   - otherwise it is flagged: one post in the loop-updates channel and one Decision Watch on that thread;
 *   - the watch closes only here, when all three of Genie's writes exist and a non-test EV record names the
 *     pull request. Its proof gate is Destiny's, so a reply or a link never closes it.
 *
 * OFF unless GUARD_WATCH=on. Read only towards GitHub. It blocks no merge and reverts nothing. Pull requests merged before SINCE are not
 * judged.
 */
import * as dw from './decisionWatch';
import * as engineEvents from './engineEvents';
import { postAsGenie } from './genieSlack';
import { query } from './pg';
import * as sr from './serviceReads';
import * as sops from './sops';
import * as timers from './timers';

/** When Jason set the rule. */
export const SINCE = '2026-12-31T19:30:00Z';
export const REPOS = ['bha-engine-dashboard', 'genie'] as const;
const CHANNEL = () => process.env.GUARD_WATCH_CHANNEL?.trim() || 'C0CJUTHBBH8';
const DESTINY = 'U0AEW3TBYH1';
const MAX_NEW = 5;
export const PROOF_GATE = 'Genie SOP, shared memory and loop entries naming the pull request, and a non-test EV record naming it (SOP 82e1109d section 12). The dashboard closes it when all four are on record.';

export interface Changed { filename: string; patch?: string }
export interface Merged { repo: string; number: number; title: string; merged_at: string; created_at: string }

/** Files that are a guard or a close check, by name. */
const DEDICATED: Record<string, RegExp> = {
  'bha-engine-dashboard': /^server\/src\/(?:mcp\/)?(?:\w*(?:Guard|Guards|Gate|Gates|guardWatch)\w*|loopClosure|sopRules|proofRule|p1Claim|p1EvidenceMode|stage1Owner|protectedRecords|decisionClose|infraEvidence|approvalDoctrine)\.ts$/,
  genie: /^src\/(?:.*\/)?[\w.-]*(?:guard|gate|lock|approval)[\w.-]*\.ts$/i,
};
/** Files that hold refusals among other things: only a changed refusal line counts. */
const SHARED = /^server\/src\/(?:decisionWatch|intentCheck|engineWrite|mirror|mcp\/writeTools)\.ts$/;
const REFUSAL_LINE = /^[+-](?![+-]).*(?:refus|reason: '|proof_required|_blocked|closable|gateRefusal)/im;

/** Pure: the changed files that make a pull request a guard change. */
export function guardFiles(repo: string, files: Changed[]): string[] {
  const own = DEDICATED[repo];
  return files
    .filter((f) => !/(^|\/)(test|tests|__tests__)\/|\.test\./.test(f.filename))
    .filter((f) => Boolean(own?.test(f.filename)) || (repo === 'bha-engine-dashboard' && SHARED.test(f.filename) && REFUSAL_LINE.test(f.patch ?? '')))
    .map((f) => f.filename);
}

/** Pure: does a text name this pull request? "PR 242" means the dashboard's unless it says genie. */
export function namesPr(text: string, repo: string, n: number): boolean {
  if (new RegExp(`\\b${repo}/pull/${n}(?!\\d)`, 'i').test(text)) return true;
  if (repo === 'genie') return new RegExp(`\\bgenie\\s+PR\\s*#?${n}(?!\\d)`, 'i').test(text);
  return [...text.matchAll(new RegExp(`\\bPRs?\\s*#?${n}(?!\\d)`, 'gi'))].some((m) => !/genie\s+$/i.test(text.slice(Math.max(0, m.index - 12), m.index)));
}

export interface Records { sop: Date | null; memory: Date | null; loop: Date | null; proof: string | null; loop_id: string | null; sop_id?: string | null; mem_id?: string | null }

/** The fields Jason listed for each guard change (C0AFEAEHWR2 1798750189.860869). */
export function changeFields(p: { repo: string; number: number }, r: Records, reviewed: boolean, without: boolean): Record<string, unknown> {
  return { guard_id: `${p.repo}#${p.number}`, pr: p.number, loop_ids: r.loop_id ? [r.loop_id] : [], sop_ids: r.sop_id ? [r.sop_id] : [], mem_ids: r.mem_id ? [r.mem_id] : [], ev_ids: r.proof ? [r.proof] : [], proof_pack_status: r.proof ? 'done' : reviewed && !without ? 'not_required' : 'pending', genie_reviewed: reviewed, merged_without_genie: without };
}

/** Pure: what a pull request still owes. Through Genie first needs the three writes before the merge. */
export function judge(r: Records, mergedAt: string): { first: boolean; missing: string[] } {
  const merged = new Date(mergedAt).getTime();
  const before = (d: Date | null): boolean => d !== null && d.getTime() <= merged;
  if (before(r.sop) && before(r.memory) && before(r.loop)) return { first: true, missing: [] };
  const missing = [!r.sop && 'Genie SOP entry', !r.memory && 'Genie shared memory note', !r.loop && 'Genie loop entry', !r.proof && 'proof-pack EV record'].filter((x): x is string => Boolean(x));
  return { first: false, missing };
}

export interface Deps {
  merged: (repo: string) => Promise<Merged[] | string>;
  files: (repo: string, n: number) => Promise<Changed[] | string>;
  sopText: (id: string) => Promise<string | null>;
  post: typeof postAsGenie;
}

const LIVE: Deps = {
  merged: async (repo) => {
    const r = await sr.readJson('github', `/repos/${sr.GITHUB_ORG}/${repo}/pulls`, { state: 'closed', sort: 'updated', direction: 'desc', per_page: '50' });
    if (!r.ok) return r.message;
    return (r.body as Array<Record<string, unknown>>)
      .filter((p) => typeof p.merged_at === 'string')
      .map((p) => ({ repo, number: Number(p.number), title: String(p.title ?? ''), merged_at: String(p.merged_at), created_at: String(p.created_at) }));
  },
  files: async (repo, n) => {
    const r = await sr.readJson('github', `/repos/${sr.GITHUB_ORG}/${repo}/pulls/${n}/files`, { per_page: '100' });
    return r.ok ? (r.body as Changed[]) : r.message;
  },
  sopText: async (id) => {
    const d = await sops.doc(id);
    return d.ok ? (d.sop.content ?? '') : null;
  },
  post: postAsGenie,
};

/** Genie's own writes and the evidence store. Null where an SOP Genie wrote could not be read. */
export async function records(p: Merged, deps: Deps = LIVE): Promise<Records | null> {
  const n = `%${p.number}%`;
  const writes = await query<{ tool: string; natural_id: string | null; at: Date; text: string }>(
    `SELECT tool, natural_id, at, arguments::text AS text FROM engine_mcp_writes
      WHERE agent = 'genie' AND outcome IN ('created', 'updated') AND dry_run = false
        AND at >= $1::timestamptz - interval '24 hours'
        AND (tool IN ('log_sop', 'edit_sop', 'append_sop') OR (tool IN ('create_record', 'update_record') AND arguments::text LIKE $2))
      ORDER BY at`,
    [p.created_at, n],
  );
  const out: Records = { sop: null, memory: null, loop: null, proof: null, loop_id: null };
  const sopIds = new Map<string, Date>();
  for (const w of writes.rows) {
    if (w.tool.endsWith('_sop')) {
      if (w.natural_id && !sopIds.has(w.natural_id)) sopIds.set(w.natural_id, w.at);
    } else if (!out.loop && w.natural_id?.startsWith('LOOP-') && namesPr(w.text, p.repo, p.number)) {
      out.loop = w.at;
      out.loop_id = w.natural_id;
    }
  }
  let unread = false;
  for (const [id, at] of sopIds) {
    if (out.sop && out.sop <= at) continue;
    const text = await deps.sopText(id);
    if (text === null) unread = true;
    else if (namesPr(text, p.repo, p.number)) {
      out.sop = at;
      out.sop_id = id;
    }
  }
  if (!out.sop && unread) return null;
  const mem = await query<{ id: string; note: string; created_at: Date }>(`SELECT id, note, created_at FROM engine_shared_memory WHERE written_by = 'genie' AND removed_at IS NULL AND note LIKE $1 ORDER BY created_at`, [n]);
  const note = mem.rows.find((m) => namesPr(m.note, p.repo, p.number));
  out.memory = note?.created_at ?? null;
  out.mem_id = note?.id ?? null;
  const ev = await query<{ evidence_id: string; text: string }>(`SELECT evidence_id, concat_ws(' ', name, title, proves, text) AS text FROM engine_evidence WHERE test = false AND concat_ws(' ', name, title, proves, text) LIKE $1 ORDER BY saved_at`, [n]);
  out.proof = ev.rows.find((e) => namesPr(e.text, p.repo, p.number))?.evidence_id ?? null;
  return out;
}

const key = (p: { repo: string; number: number }, step: string): string => `guard_watch:${p.repo}#${p.number}:${step}`;
const url = (p: Merged): string => `https://github.com/bhanetworkgh/${p.repo}/pull/${p.number}`;

async function held(k: string): Promise<Record<string, unknown> | null> {
  const r = await query<{ detail: Record<string, unknown> }>(`SELECT detail FROM engine_events WHERE dedupe_key = $1`, [k]);
  return r.rows[0]?.detail ?? null;
}
async function write(p: Merged, type: 'guard_change_claimed' | 'guard_change_flagged' | 'guard_change_encoded', step: string, detail: Record<string, unknown>): Promise<boolean> {
  const r = await engineEvents.record({ event_type: type, subject_id: `${p.repo}#${p.number}`, lane: 'GENIE', actor: 'guard watch', source_ref: url(p), detail, dedupe_key: key(p, step) });
  return r.recorded;
}

/** The post that flags a guard change. */
export function flagText(p: Merged, files: string[], missing: string[]): string {
  return [
    `Guard change merged without going through Genie first: <${url(p)}|${p.repo} PR ${p.number}>, ${p.title}`,
    `Files: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`,
    `Owed: ${missing.join(', ')}. Each must name ${p.repo === 'genie' ? `genie PR ${p.number}` : `PR ${p.number}`}.`,
    `This guard is not done until they are on record (SOP 82e1109d section 12). The watch on this thread closes by itself when they are.`,
  ].join('\n');
}

/** One pass. Returns what it did, in words. */
export async function run(deps: Deps = LIVE, now = new Date()): Promise<string[]> {
  const did: string[] = [];
  let flagged = 0;
  for (const repo of REPOS) {
    const list = await deps.merged(repo);
    if (typeof list === 'string') {
      did.push(`${repo} could not be read: ${list}`);
      continue;
    }
    for (const p of list.filter((x) => Date.parse(x.merged_at) >= Date.parse(SINCE)).sort((a, b) => a.merged_at.localeCompare(b.merged_at))) {
      const name = `${repo}#${p.number}`;
      if (await held(key(p, 'done'))) continue;
      const flag = await held(key(p, 'flagged'));
      let files: string[] = [];
      if (!flag) {
        const changed = await deps.files(repo, p.number);
        if (typeof changed === 'string') {
          did.push(`${name} files could not be read: ${changed}`);
          continue;
        }
        files = guardFiles(repo, changed);
        if (!files.length) continue;
      }
      const r = await records(p, deps);
      if (!r) {
        did.push(`${name} not judged: an SOP could not be read`);
        continue;
      }
      const v = judge(r, p.merged_at);
      if (!flag) {
        if (v.first) {
          await write(p, 'guard_change_encoded', 'done', { through: 'genie_first', ...changeFields(p, r, true, false) });
          did.push(`${name} went through Genie first`);
          continue;
        }
        if (flagged >= MAX_NEW) continue;
        // Claimed before the post, so two instances during a deploy post once.
        if (!(await write(p, 'guard_change_claimed', 'claim', {}))) continue;
        const text = flagText(p, files, v.missing);
        const sent = await deps.post(CHANNEL(), text, [{ type: 'section', text: { type: 'mrkdwn', text } }], undefined, { guarded: true });
        if (!sent.ok) {
          await query(`DELETE FROM engine_events WHERE dedupe_key = $1`, [key(p, 'claim')]);
          did.push(`${name} not flagged: ${sent.error}`);
          continue;
        }
        const channel = sent.channel ?? CHANNEL();
        const w = await dw.open({
          decision: `Guard change ${repo} PR ${p.number} merged without going through Genie first. Retrofit it: SOP, shared memory, loop entry and a proof-pack EV record, each naming the PR.`,
          owner_user_id: DESTINY,
          lane: 'GENIE',
          sop_refs: '82e1109d section 12',
          next_step: `Ask Genie to record ${repo} PR ${p.number}, then save the proof run as an EV record.`,
          channel_id: channel,
          thread_ts: sent.ts,
          created_by: DESTINY,
          created_via: 'guard watch',
          auto_key: `guard_watch:${name}`,
        });
        const watchId = w.ok ? w.watch.watch_id : null;
        if (watchId) {
          const g = await dw.update(watchId, DESTINY, {}, { proofGate: PROOF_GATE }, now);
          if (!g.ok) did.push(`${name}: ${watchId} has no proof gate: ${g.message}`);
        }
        await write(p, 'guard_change_flagged', 'flagged', { title: p.title, merged_at: p.merged_at, created_at: p.created_at, files, missing: v.missing, watch_id: watchId, channel, ts: sent.ts, ...changeFields(p, r, false, true) });
        flagged++;
        did.push(`${name} flagged${watchId ? `, watch ${watchId}` : `, no watch: ${w.ok ? '' : w.message}`}`);
        continue;
      }
      // Flagged: a retrofit needs all four, whenever they were written.
      if (!r.sop || !r.memory || !r.loop || !r.proof) continue;
      const watchId = typeof flag.watch_id === 'string' ? flag.watch_id : null;
      if (watchId) {
        const c = await dw.close(watchId, DESTINY, 'answered', `Retrofitted: SOP, shared memory, loop ${r.loop_id} and proof ${r.proof} name the pull request.`, now, `${r.proof} ${url(p)}`);
        if (!c.ok && c.reason !== 'already_closed') {
          did.push(`${name}: ${watchId} not closed: ${c.message}`);
          continue;
        }
      }
      await write(p, 'guard_change_encoded', 'done', { through: 'retrofit', watch_id: watchId, ...changeFields(p, r, true, true) });
      did.push(`${name} retrofitted${watchId ? `, ${watchId} closed` : ''}`);
    }
  }
  return did;
}

export async function sweep(): Promise<void> {
  try {
    for (const line of await run()) console.log(`[guardWatch] ${line}`);
  } catch (e) {
    console.error(`[guardWatch] pass failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function startSweeping(): void {
  // Off until asked for (31 Dec 2026, Jason: design-only, not switched on, until its safety path and tests are on record).
  if (process.env.GUARD_WATCH !== 'on') return;
  timers.every(() => void sweep(), 10 * 60_000).unref?.();
}
