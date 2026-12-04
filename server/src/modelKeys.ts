/**
 * Which model key each engine agent runs on, and whose it is (4 Dec 2026, Destiny — Jason in
 * C0A90TS44T1 1796360085.353149, 219J pattern).
 *
 * On 3 Dec Bays, North Star, Research Twin and Media Twin were found running on an Anthropic key
 * from an organisation other than BHA's, which ran out of credit and put every agent on the backup
 * with nothing saying why. Jason's standard: every engine surface declares which org and key it
 * uses, defaults to BHA-owned keys, and any switch away from a BHA key is an explicit event, never a
 * silent swap.
 *
 * - `BHA_MODEL_KEYS` is the one list of BHA-owned model credentials (n8n credential ids). Adding a
 *   key is an edit here and a BUILD_LOG line, never a setting.
 * - `check` runs inside the daily skill watch, on each agent's LIVE published version (not the
 *   draft). It declares the key (meta `model_key.live.<agent>`), writes `agent_model_key_changed`
 *   when the live key differs from the last read, and `agent_model_key_not_bha` (one alert in the
 *   engine alerts channel) when the live key is not on the list.
 * - `declarations` answers, per agent, the key it was last read on and whose it is, for
 *   `read_providers`. An agent never read is said so, never filled in.
 *
 * It reads and alerts. It never changes an agent or a key.
 */
import { getMeta, setMeta } from './db';
import * as engineEvents from './engineEvents';
import { query } from './pg';
import * as publishGate from './publishGate';

export interface ModelKey { provider: string; org: string; label: string }

/** BHA-owned model credentials in n8n, by credential id. The only place they are listed. */
export const BHA_MODEL_KEYS: Record<string, ModelKey> = {
  Azyh6tmDAXXTUdPz: { provider: 'Anthropic', org: 'BHA (Bays Horizon Network)', label: 'Anthropic, BHA organisation (moved to it 3 Dec 2026)' },
  obXfGhI1zrHGWcKo: { provider: 'OpenRouter', org: 'BHA (Bays Horizon Network)', label: 'OpenRouter, BHA account (the backups)' },
};

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const KEY = (id: string) => `model_key.live.${id}`;

export interface Held { credential: string | null; version: string | null; at: string }

/** The model credential a get_agent answer names (config.credential), or null. Pure. */
export function credentialOf(result: Dict): string | null {
  const config = isDict(result.config) ? result.config : {};
  return typeof config.credential === 'string' && config.credential ? config.credential : null;
}

/** Whose a credential is. Pure. */
export function whose(credential: string | null): { bha: boolean; provider: string | null; org: string; label: string } {
  if (!credential) return { bha: false, provider: null, org: 'none declared', label: 'the live version names no model credential' };
  const k = BHA_MODEL_KEYS[credential];
  return k ? { bha: true, ...k } : { bha: false, provider: null, org: 'not BHA (not on the BHA key list)', label: `credential ${credential}, not on the BHA key list` };
}

/** What one live read means against the last one. Pure. */
export function judge(before: Held | null, credential: string | null): { changed: boolean; not_bha: boolean } {
  return { changed: !!before && before.credential !== credential, not_bha: !whose(credential).bha };
}

/**
 * Called by the skill watch with each agent's live version answer. Never throws: a failure is
 * logged and the next pass tries again (the declaration is only stored once every event landed).
 */
export async function check(agent: { agent_id: string; name: string; version: string }, live: Dict): Promise<{ credential: string | null; bha: boolean; changed: boolean; alerted: boolean }> {
  const credential = credentialOf(live);
  const w = whose(credential);
  let alerted = false;
  try {
    const raw = await getMeta(KEY(agent.agent_id));
    const before: Held | null = raw ? JSON.parse(raw) : null;
    const j = judge(before, credential);
    if (j.changed) {
      await engineEvents.record({
        event_type: 'agent_model_key_changed', subject_id: agent.agent_id, lane: 'ENGINE', actor: 'skill watch',
        detail: {
          name: agent.name, version: agent.version,
          from: before?.credential ?? null, from_bha: whose(before?.credential ?? null).bha,
          to: credential, to_bha: w.bha, to_label: w.label,
        },
        dedupe_key: `agent_model_key_changed:${agent.agent_id}:${before?.credential ?? 'none'}:${credential ?? 'none'}:${agent.version}`,
      });
    }
    if (j.not_bha) {
      const claim = await engineEvents.record({
        event_type: 'agent_model_key_not_bha', subject_id: agent.agent_id, lane: 'ENGINE', actor: 'skill watch',
        detail: { name: agent.name, version: agent.version, credential, label: w.label },
        dedupe_key: `agent_model_key_not_bha:${agent.agent_id}:${credential ?? 'none'}`,
      });
      if (claim.recorded) {
        const sent = await publishGate.post(publishGate.message('failure', `${agent.name} is not running on a BHA model key`, [
          `Its live version \`${agent.version.slice(0, 8)}\` uses ${w.label}.`,
          `BHA's keys: ${Object.values(BHA_MODEL_KEYS).map((k) => k.label).join('; ')}.`,
          'Point the agent at a BHA key and publish again, or add the key to the BHA list in server/src/modelKeys.ts if it is BHA\'s. Nothing was changed automatically.',
        ]));
        if (!sent.ok) {
          console.error(`[model-keys] ${agent.name}: the not-BHA alert did not post: ${sent.error}`);
          await query(`DELETE FROM engine_events WHERE id = $1`, [claim.id]);
          return { credential, bha: false, changed: j.changed, alerted: false };
        }
        alerted = true;
      }
    }
    await setMeta(KEY(agent.agent_id), JSON.stringify({ credential, version: agent.version, at: new Date().toISOString() } satisfies Held));
    return { credential, bha: w.bha, changed: j.changed, alerted };
  } catch (e) {
    console.error(`[model-keys] ${agent.name}: ${e instanceof Error ? e.message : String(e)}`);
    return { credential, bha: w.bha, changed: false, alerted };
  }
}

/** Each live agent's declared model key, as the skill watch last read it. */
export async function declarations(): Promise<Record<string, { credential: string | null; bha: boolean; provider: string | null; org: string; label: string; version: string | null; read_at: string | null }>> {
  const rows = (await query<{ agent_id: string }>(`SELECT agent_id FROM engine_agent_inventory WHERE retired_at IS NULL`)).rows;
  const out: Awaited<ReturnType<typeof declarations>> = {};
  for (const r of rows) {
    const raw = await getMeta(KEY(r.agent_id));
    if (!raw) {
      out[r.agent_id] = { credential: null, bha: false, provider: null, org: 'not read yet', label: 'the daily skill watch has not read this agent\'s live key yet', version: null, read_at: null };
      continue;
    }
    const h: Held = JSON.parse(raw);
    out[r.agent_id] = { ...whose(h.credential), credential: h.credential, version: h.version, read_at: h.at };
  }
  return out;
}
