/**
 * The daily check of what skills the live agents really have (6 Nov 2026, Destiny).
 *
 * In n8n an agent's published version is its own snapshot, and a snapshot can
 * hold fewer skills than the draft. From 1 Nov the agents ran on versions with
 * no skills for days and nothing said so: `record_agent_inventory` reads the
 * draft, and only when somebody records it. This reads each active version.
 *
 * The baseline is what that agent held **live** on the last read, kept in
 * `meta`, never the inventory row: the row is the draft, so a skill added and
 * not yet published would read as a loss.
 *
 * It reads and alerts. It never changes an agent.
 */

import { getMeta, setMeta } from './db';
import * as engineEvents from './engineEvents';
import * as modelKeys from './modelKeys';
import * as n8nMcp from './n8nMcp';
import { query } from './pg';
import * as publishGate from './publishGate';
import * as timers from './timers';

export const RULE = { tick_minutes: 60, every_hours: 24, first_look_minutes: 3 };

type Dict = Record<string, unknown>;
type Read = (id: string, versionId?: string) => Promise<Dict>;
type Baseline = { version: string | null; skills: string[] };

const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const KEY = (id: string) => `skill_watch.live.${id}`;

/**
 * A skill's name without the suffix n8n's 14 Nov 2026 update added when it moved
 * every skill into one project library with unique names: a backup's copy became
 * "Open loops (Bays (OpenRouter backup))". Compared by this, a rename is not a loss. Pure.
 */
export function baseName(name: string, agentName: string): string {
  const suffix = ` (${agentName})`;
  return name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
}

/**
 * What one read says against the baseline. Pure.
 * - `lost`: skills the baseline held that this read does not, by base name.
 * - `same_version`: the active version did not change. A published version is
 *   immutable, so a loss on the same version is n8n reading it differently (as
 *   its 14 Nov update did), not a publish; the alert says so.
 * - `keep_baseline`: on a loss without a new publish the baseline is kept, so a
 *   bad read never becomes the new normal and the next pass says it again.
 *   (On 14 Nov the watch saved the empty read and forgot what was there.)
 */
export function judge(before: Baseline | null, version: string, skills: string[], agentName: string): { lost: string[]; same_version: boolean; keep_baseline: boolean; baseline: Baseline } {
  const now = skills.map((n) => baseName(n, agentName));
  if (!before) return { lost: [], same_version: false, keep_baseline: false, baseline: { version, skills: now } };
  const had = before.skills.map((n) => baseName(n, agentName));
  const lost = had.filter((n) => !now.includes(n));
  const same_version = before.version === version;
  const keep_baseline = lost.length > 0 && same_version;
  return { lost, same_version, keep_baseline, baseline: keep_baseline ? before : { version, skills: now } };
}

/** The skills one get_agent answer lists, by name, falling back to the id. Pure. */
export function liveSkills(result: Dict): string[] {
  const config = isDict(result.config) ? result.config : {};
  const bodies = isDict(result.skills) ? result.skills : {};
  const listed = Array.isArray(config.skills) ? config.skills.filter(isDict) : [];
  return listed.map((s) => {
    const id = String(s.id ?? '');
    const body = bodies[id];
    return String((isDict(body) && body.name) || id);
  });
}

/** n8n's answer for an agent that has been archived: retired, not unread. Pure. */
export function isArchived(message: string): boolean {
  return /\bis archived\b/i.test(message);
}

export async function pass(read: Read = n8nMcp.getAgent): Promise<{ checked: number; lost: string[]; unread: string[]; retired: string[] }> {
  const rows = (await query<{ agent_id: string; name: string }>(`SELECT agent_id, name FROM engine_agent_inventory WHERE retired_at IS NULL ORDER BY name`)).rows;
  const out = { checked: 0, lost: [] as string[], unread: [] as string[], retired: [] as string[] };

  for (const row of rows) {
    try {
      const draft = await read(row.agent_id);
      const meta = isDict(draft.agent) ? draft.agent : {};
      const version = typeof meta.activeVersionId === 'string' ? meta.activeVersionId : null;
      if (!version) continue; // not published: nothing is live to check
      const live = await read(row.agent_id, version);
      const skills = liveSkills(live);
      out.checked += 1;
      // 4 Dec 2026 (219J): the live model key is declared, and a key that is not BHA's is said.
      await modelKeys.check({ agent_id: row.agent_id, name: row.name, version }, live);

      const held = await getMeta(KEY(row.agent_id));
      const before: Baseline | null = held ? JSON.parse(held) : null;
      const j = judge(before, version, skills, row.name);
      if (j.lost.length) {
        const why = j.same_version ? ' (same published version: n8n now reads it differently; nothing was published)' : '';
        out.lost.push(`${row.name}: ${j.lost.join(', ')}${why}`);
        const said = await publishGate.onSkillsDropped({ agent_id: row.agent_id, name: row.name, version, from: before?.version ?? null, lost: j.lost, left: skills.length, same_version: j.same_version });
        if (said === 'failed') continue; // baseline kept, so the next pass says it again
      }
      if (!j.keep_baseline) await setMeta(KEY(row.agent_id), JSON.stringify(j.baseline satisfies Baseline));
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (isArchived(message)) {
        // Archived in n8n: nothing runs on it, so it is retired here and never read again. Said once.
        await query(
          `UPDATE engine_agent_inventory SET retired_at = now(), retired_reason = $2 WHERE agent_id = $1 AND retired_at IS NULL`,
          [row.agent_id, `archived in n8n (skill watch, ${new Date().toISOString().slice(0, 10)})`],
        );
        await engineEvents.record({
          event_type: 'agent_retired', subject_id: row.agent_id, lane: 'ENGINE', actor: 'skill watch',
          detail: { name: row.name, reason: message.slice(0, 300) }, dedupe_key: `agent_retired:${row.agent_id}`,
        });
        out.retired.push(row.name);
        continue;
      }
      out.unread.push(`${row.name}: ${message}`.slice(0, 300));
    }
  }

  const day = new Date().toISOString().slice(0, 10);
  if (out.unread.length) {
    const claim = await engineEvents.record({
      event_type: 'agent_skills_unread', subject_id: 'skill watch', lane: 'ENGINE', actor: 'skill watch',
      detail: { unread: out.unread }, dedupe_key: `agent_skills_unread:${day}`,
    });
    if (claim.recorded) {
      const sent = await publishGate.post(publishGate.message('failure', `Could not read the skills of ${out.unread.length} live agent${out.unread.length === 1 ? '' : 's'}`, [...out.unread, 'These were not checked today. That is not the same as fine.']));
      if (!sent.ok) {
        console.error(`[skill-watch] the unread alert did not post: ${sent.error}`);
        await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]);
      }
    }
  }
  await engineEvents.record({
    event_type: 'agent_skills_checked', subject_id: 'skill watch', lane: 'ENGINE', actor: 'skill watch',
    detail: { agents: rows.length, ...out }, dedupe_key: `agent_skills_checked:${day}`,
  });
  return out;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;

async function tick(): Promise<void> {
  timers.beat('skill watch');
  if (busy) return;
  busy = true;
  try {
    const last = await getMeta('skill_watch.last_run');
    if (last && Date.now() - new Date(last).getTime() < RULE.every_hours * 3_600_000) return;
    const r = await pass();
    if (!r.unread.length) await setMeta('skill_watch.last_run', new Date().toISOString());
    console.log(`[skill-watch] ${r.checked} checked, ${r.lost.length} lost, ${r.unread.length} unread, ${r.retired.length} retired`);
  } catch (e) {
    console.error(`[skill-watch] pass failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    busy = false;
  }
}

/** A first look soon after boot: deploys can come more often than the hourly tick. */
export function startSweeping(): void {
  if (timer) return;
  setTimeout(() => void tick(), RULE.first_look_minutes * 60_000).unref();
  timer = timers.every(() => void tick(), RULE.tick_minutes * 60_000);
  timer.unref();
}
