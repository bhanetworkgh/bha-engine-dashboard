/**
 * Farm status for vFarm Assist's call line (3 Dec 2026, Destiny — D5; LOOP-1790682740121-9YQU).
 *
 * `GET /api/public/cst-farm-status?caller_id=+E164` with `x-cst-farm-key`. The ElevenLabs voice agent's
 * `get_farm_status` webhook tool calls it mid-call, sending `{{system__caller_id}}`. It reads the same
 * data the Engine Health and Monitoring Twin pages read (`monitoringTwin.monitoringData` and
 * `vfarmEvidence.evidenceStatus`), never a separate path into vFarm: Jason, 2 Dec, C0ASMPYQLG3
 * 1796225708.845059, SOP 64a268b0 ("no farm data is returned unless the user is authenticated and mapped
 * to their customer record, and any owner rack-status question must use the Engine Health data path").
 *
 * Who may hear a farm is decided here, by which key called and who is calling, never by the agent:
 *
 *   CST_FARM_STATUS_KEY          live calls. A caller gets a farm only through their own record in the
 *                                customer database that signup writes (A7LA, 1FU2, PV5C). That database
 *                                is not live yet, so every live call is answered not_mapped and the agent
 *                                offers a person. When it lands, `liveMapping` is the one function to fill.
 *   CST_FARM_STATUS_PREVIEW_KEY  the agent while we test it. A caller gets a farm only when their number is
 *                                in CST_FARM_STATUS_TEST_CALLERS ("+E164=farm ref, ..."), the team's own
 *                                test lines. Every answer says TEST MODE.
 *
 * What the agent may say is built here, from the evidence rules (BP-INFRA-002): live, degraded, absent or
 * simulated, the devices that may be reported, and a plain sentence. Jason's minimum rack profile (rack id,
 * location and timezone, health and last seen, last completed cycle, open incidents) is answered field by
 * field; a field vFarm does not send yet, or that Jegan has not confirmed (DW-1796236287861-YVIB), says so
 * and is never filled in. No default for either key: unset, the route answers 503 and names the variable.
 */
import { timingSafeEqual } from 'node:crypto';
import { evidenceStatus, matchFarms, type EvidenceStatus, type FarmLike } from './vfarmEvidence';

export const KEY_VARS = { live: 'CST_FARM_STATUS_KEY', preview: 'CST_FARM_STATUS_PREVIEW_KEY' } as const;
export const TEST_CALLERS_VAR = 'CST_FARM_STATUS_TEST_CALLERS';
export type Mode = keyof typeof KEY_VARS;

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Which mode a key opens, or why none. */
export function modeFor(key: string | undefined, env: Record<string, string | undefined> = process.env): { ok: true; mode: Mode } | { ok: false; status: 401 | 503; reason: string } {
  const live = env[KEY_VARS.live]?.trim();
  const preview = env[KEY_VARS.preview]?.trim();
  if (!live && !preview) return { ok: false, status: 503, reason: `not_configured: set ${KEY_VARS.live} (live) or ${KEY_VARS.preview} (testing)` };
  const k = (key ?? '').trim();
  if (k && live && same(k, live)) return { ok: true, mode: 'live' };
  if (k && preview && same(k, preview)) return { ok: true, mode: 'preview' };
  return { ok: false, status: 401, reason: 'unauthorised' };
}

/** A caller id as E.164, or null. Spaces, dashes and brackets are dropped; nothing else is guessed. */
export function e164(raw: string | undefined | null): string | null {
  const s = String(raw ?? '').replace(/[\s\-().]/g, '');
  return /^\+[1-9]\d{6,14}$/.test(s) ? s : null;
}

/** The team's test lines: "+E164=farm ref, +E164=farm ref". A malformed entry is skipped, never guessed. */
export function testCallers(env: Record<string, string | undefined> = process.env): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of String(env[TEST_CALLERS_VAR] ?? '').split(',')) {
    const [num, ref] = part.split('=').map((x) => x?.trim());
    const n = e164(num);
    if (n && ref) out.set(n, ref);
  }
  return out;
}

/**
 * The live mapping, caller to farm, through the customer database signup writes. That database does not
 * exist yet (A7LA, 1FU2 and PV5C, due 8 to 11 Dec), so nobody is mapped and the reason says why.
 */
export function liveMapping(_caller: string): { farm_ref: string | null; reason: string } {
  return { farm_ref: null, reason: 'customer_database_not_live' };
}

/** The farm reference a caller is mapped to, or why none. Decided before anything is read, so an unmapped
 * caller costs no monitoring read at all. */
export function mappingFor(mode: Mode, callerRaw: string | undefined, env: Record<string, string | undefined> = process.env): { caller: string | null; farm_ref: string | null; reason: string | null } {
  const caller = e164(callerRaw);
  if (!caller) return { caller: null, farm_ref: null, reason: 'no_caller_id' };
  if (mode === 'live') {
    const m = liveMapping(caller);
    return { caller, farm_ref: m.farm_ref, reason: m.farm_ref ? null : m.reason };
  }
  const ref = testCallers(env).get(caller) ?? null;
  return { caller, farm_ref: ref, reason: ref ? null : 'not_a_team_test_line' };
}

/** How long one Monitoring Twin read is reused, and how long a caller waits for a fresh one. The twin's read
 * whole read took 80 to 90 s on 3 Dec 2026, so the call line reads one farm lean (monitoringTwin.farmForStatus); a
 * voice call still never waits longer than this. */
export const READ = { reuse_ms: 60_000, wait_ms: 9_000 } as const;

const held = new Map<string, { at: number; farms: unknown[] }>();
const running = new Map<string, Promise<unknown[]>>();

/**
 * The Monitoring Twin's farms, read through the same function Engine Health reads, reused for READ.reuse_ms.
 * One read at a time; a caller waits at most READ.wait_ms and then gets null (the agent says it could not
 * look), while the read carries on and fills the cache for the next ask. A failed read is never cached.
 */
export async function farmsFor(read: () => Promise<{ farms: unknown[] }>, now: () => number = Date.now, waitMs: number = READ.wait_ms, key = 'all'): Promise<unknown[] | null> {
  const h = held.get(key);
  if (h && now() - h.at < READ.reuse_ms) return h.farms;
  let run = running.get(key);
  if (!run) {
    const p = read().then((r) => { held.set(key, { at: now(), farms: r.farms }); return r.farms; });
    run = p;
    running.set(key, p);
    p.catch(() => undefined).finally(() => { if (running.get(key) === p) running.delete(key); });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  try {
    return await Promise.race([run, wait]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** For tests: forget the held read. */
export function _resetFarmsCache(): void { held.clear(); running.clear(); }

export type MonitoredFarm = FarmLike & {
  code?: string | null;
  name?: string | null;
  envelope?: { cabinet_id?: string | null; burn_in_state?: string | null } | null;
  cycle?: { crop?: string | null; crop_day?: number | null; stage?: { label?: string | null } | null } | null;
  open_incidents: Array<FarmLike['open_incidents'][number] & { summary?: string | null; kind?: string; opened_at?: string | null }>;
};

export interface RackProfile {
  rack_id: { value: string; cabinet_id: string | null; cabinet_id_note: string | null };
  location_timezone: { value: null; note: string };
  health: { state: EvidenceStatus['state']; last_seen_at: string | null; reportable_devices: number; devices: number };
  last_completed_cycle: { value: null; note: string };
  open_incidents: { count: number; ids: string[] };
}

export interface FarmStatusAnswer {
  ok: true;
  mode: Mode;
  caller_mapped: boolean;
  reason: string | null;
  /** The one sentence the agent may say about the farm, or what it must say instead. */
  say: string;
  rack: RackProfile | null;
  instruction: string;
}

const NOT_MAPPED_SAY = "I can't look at a farm on this line yet. I can pass your question to a person on the team.";
const HANDOFF = 'Say only the sentence in say, in your own words but adding nothing. Never quote a reading, a number of plants, a crop stage or a fix that is not in say. If the caller wants more, or you are unsure, offer to pass them to a person with request_person.';

/** Pure: what the agent is handed, for one caller, given the farms the Monitoring Twin holds. */
export function answer(mode: Mode, callerRaw: string | undefined, farms: MonitoredFarm[] | null, env: Record<string, string | undefined> = process.env): FarmStatusAnswer {
  const test = mode === 'preview' ? 'TEST MODE (team test line). ' : '';
  const notMapped = (reason: string): FarmStatusAnswer => ({
    ok: true, mode, caller_mapped: false, reason, say: NOT_MAPPED_SAY, rack: null,
    instruction: `${test}This caller is not mapped to a farm (${reason}). Give no farm information of any kind, not even whether a farm exists. Say the sentence in say and offer a person.`,
  });
  const m = mappingFor(mode, callerRaw, env);
  const ref = m.farm_ref;
  if (!ref) return notMapped(m.reason ?? 'not_mapped');
  if (!farms) {
    return {
      ok: true, mode, caller_mapped: true, reason: 'monitoring_read_failed',
      say: "I couldn't read your farm's monitoring data just now, so I can't tell you how it is doing. I can pass this to a person on the team.",
      rack: null,
      instruction: `${test}The dashboard could not read the monitoring data. This says nothing about the farm: report nothing, and do not say it is fine. Say the sentence in say and offer a person.`,
    };
  }
  const match = matchFarms(farms, ref).farms;
  if (match.length !== 1) {
    return {
      ok: true, mode, caller_mapped: true, reason: match.length ? 'farm_ambiguous' : 'farm_not_found',
      say: "I can't find the farm on your account in the monitoring data right now. I can pass this to a person on the team.",
      rack: null,
      instruction: `${test}The farm this caller is mapped to is not held by the Monitoring Twin. Report nothing about any farm. Say the sentence in say and offer a person.`,
    };
  }
  const f = match[0];
  const ev = evidenceStatus(f);
  const ids = ev.incidents;
  const label = f.name || f.code || f.farm_id;
  const cabinet = f.envelope?.cabinet_id ?? null;
  const rack: RackProfile = {
    rack_id: { value: label, cabinet_id: cabinet, cabinet_id_note: cabinet ? null : 'not sent by vFarm yet' },
    location_timezone: { value: null, note: 'not held: vFarm does not send a location or timezone yet, and the rack profile is waiting on Jegan (DW-1796236287861-YVIB)' },
    health: { state: ev.state, last_seen_at: f.feed.last_snapshot_at, reportable_devices: ev.reportable_devices.length, devices: f.devices.length },
    last_completed_cycle: { value: null, note: 'not held: no completed-cycle record is sent yet, waiting on Jegan (DW-1796236287861-YVIB)' },
    open_incidents: { count: ids.length, ids },
  };
  // Built from the evidence rules only. A simulated farm is never described as a rack; a farm that is not
  // fully live gets the evidence fallback and nothing more.
  let say: string;
  if (ev.state === 'simulated') {
    say = "The farm on this line is a test simulation, not a real rack, so there's nothing real to report on it.";
  } else if (ev.state === 'live') {
    say = `Your farm is reporting normally: all ${f.devices.length} of its devices are sending data, last heard from just now.`;
  } else {
    say = ev.fallback.replace(label, 'your farm').replace(`${label}'s`, "your farm's");
  }
  say = say.charAt(0).toUpperCase() + say.slice(1);
  if (ev.state !== 'simulated' && ids.length) {
    say += ` There ${ids.length === 1 ? 'is 1 open issue' : `are ${ids.length} open issues`} on it that the team is tracking.`;
  }
  const instruction = `${test}${HANDOFF} Location, timezone and the last completed cycle are not held: if asked, say the team has not set those up on this line yet. Never name an incident id or a device id to the caller.`;
  return { ok: true, mode, caller_mapped: true, reason: null, say, rack, instruction };
}
