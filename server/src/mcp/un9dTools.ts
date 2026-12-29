/**
 * check_un9d_acceptance (2026-10-15, Destiny — D3). Write connection only, in
 * no agent's scope: it records its result as one `un9d_acceptance_checked`
 * event, and changes nothing else. Runs Hardik's two UN9D tests against what
 * the dashboard holds for one farm (server/src/un9d.ts). Audited on
 * engine_mcp_writes, kind `vfarm`.
 */
import * as un9d from '../un9d';
import * as stressTest from '../stressTest';
import * as twin from '../monitoringTwin';
import * as mw from '../monitoringWindows';
import * as th from '../monitoringThresholds';
import { query } from '../pg';
import { ADMIN_IDS } from '../writeGuards';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

export const checkUn9dAcceptanceTool: ToolDefinition = {
  name: 'check_un9d_acceptance',
  description:
    "Run Hardik's two UN9D acceptance tests against what the dashboard holds for one vFarm farm. Test 1 (canonical sensor-state read): every device has identity, placement, signal type, observed time; the received time is held; the evidence flag says real or simulated; stale data is never shown as live; the Monitoring Twin read and the stored feed agree. Test 2 (silent device to incident and back): a silent device opened an incident, it has one canonical ledger id, it recovered without a duplicate, and Engine health holds the same incident open or closed as the twin says. Every condition is pass, fail or not_yet_possible with the reason; a test passes only when every condition does. A simulated farm (SIM-TOMATO-01) can be checked and the answer says simulated: it proves the path, never the rack. record: false checks without writing the event. Changes no farm, device or incident.",
  inputSchema: {
    type: 'object',
    properties: {
      farm_id: { type: 'string', description: 'The farm id as vFarm sends it, e.g. SIM-TOMATO-01.' },
      record: { type: 'boolean', description: 'Write the result as an un9d_acceptance_checked event (default true).' },
    },
    required: ['farm_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Check UN9D acceptance' },
  handler: async (args, deps) => {
    const farmId = typeof args.farm_id === 'string' ? args.farm_id.trim() : '';
    const record = args.record !== false;
    const audit = await auditOpen({ tool: 'check_un9d_acceptance', args, access: deps.access, kind: 'vfarm', requester: null, dry_run: !record });
    try {
      if (!farmId) throw new un9d.CheckError(422, 'farm_id is required.');
      const r = await un9d.check(farmId, { record, actor: `mcp:${deps.access}` });
      await auditClose(audit, { outcome: record ? 'applied' : 'dry_run', detail: `${farmId}${r.simulated ? ' (simulated)' : ''}: ${r.verdict} (test 1 ${r.tests[0].verdict}, test 2 ${r.tests[1].verdict})`, natural_id: farmId, after: { verdict: r.verdict, event_id: r.event_id } });
      return { ok: true, ...r, audit_id: audit };
    } catch (e) {
      if (e instanceof un9d.CheckError) {
        await auditClose(audit, { outcome: 'refused', detail: e.message });
        return { ok: false, reason: e.status === 404 ? 'farm_not_held' : 'bad_request', message: e.message, audit_id: audit };
      }
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};

/**
 * run_stress_test (10 Nov 2026, Destiny — LOOP-1794168643405-SK22): the engine half of the vFarm
 * stress test, one fixed checklist so every run is the same (server/src/stressTest.ts). Write
 * connection only, no agent's scope; records one `stress_test_engine_checked` event and changes
 * nothing else. Audited on engine_mcp_writes, kind `vfarm`.
 */
export const runStressTestTool: ToolDefinition = {
  name: 'run_stress_test',
  description:
    "Run the engine half of the vFarm stress test (LOOP-1794168643405-SK22) against one farm, over the last window_minutes (60 by default, 5 to 1440). Four fixed checks, each pass, fail or not_yet_possible with its reason: (1) on_time: snapshots arrive with no gap over 600 s, 95% within 60 s of being taken, and stored readings land within 300 s (p95) and never over 900 s; (2) state_correct: the Monitoring Twin read agrees with the stored feed for every device; (3) one_alert: a quiet sensor opened an incident, it closed on recovery with no duplicate, and Engine health holds it the same; (4) nothing_old_live: no device is shown LIVE on old data. Checks 2 to 4 are UN9D's own conditions on the same rows. The run passes only when all four do. label names the run (e.g. 'Fri 13 Nov run 1'). record: false checks without writing the event. Jegan's front half (LOOP-1794168643166-RS77) is not judged here. Changes no farm, device or incident.",
  inputSchema: {
    type: 'object',
    properties: {
      farm_id: { type: 'string', description: 'The farm id as vFarm sends it (the real farm is 21dde23e-f7f6-46bc-9b54-e97fabaaafd7).' },
      window_minutes: { type: 'number', description: 'How far back to judge, in minutes. Default 60, 5 to 1440.' },
      label: { type: 'string', description: "A name for this run, kept on the event, e.g. 'Fri 13 Nov run 1'." },
      record: { type: 'boolean', description: 'Write the result as a stress_test_engine_checked event (default true).' },
    },
    required: ['farm_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Run the engine-side stress test' },
  handler: async (args, deps) => {
    const farmId = typeof args.farm_id === 'string' ? args.farm_id.trim() : '';
    const record = args.record !== false;
    const audit = await auditOpen({ tool: 'run_stress_test', args, access: deps.access, kind: 'vfarm', requester: null, dry_run: !record });
    try {
      if (!farmId) throw new un9d.CheckError(422, 'farm_id is required.');
      const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim().slice(0, 120) : null;
      const r = await stressTest.run(farmId, { windowMin: typeof args.window_minutes === 'number' ? args.window_minutes : undefined, label, record, actor: `mcp:${deps.access}` });
      await auditClose(audit, { outcome: record ? 'applied' : 'dry_run', detail: `${farmId}${r.simulated ? ' (simulated)' : ''} ${r.window_min} min${label ? ` (${label})` : ''}: ${r.verdict} (${r.checks.map((c) => `${c.id} ${c.verdict}`).join(', ')})`, natural_id: farmId, after: { verdict: r.verdict, event_id: r.event_id } });
      return { ok: true, ...r, audit_id: audit };
    } catch (e) {
      if (e instanceof un9d.CheckError) {
        await auditClose(audit, { outcome: 'refused', detail: e.message });
        return { ok: false, reason: e.status === 404 ? 'farm_not_held' : 'bad_request', message: e.message, audit_id: audit };
      }
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};


/**
 * set_crop_cycle (1 Dec 2026, Destiny). Sets which crop a farm is growing and the day it went in,
 * so the Monitoring Twin judges its live readings against the right stage of the crop profile.
 * The same function as POST /api/engine/monitoring-cycle (monitoringTwin.storeCycle), which until
 * now only a holder of the inbound key could reach. Write connection only, no agent's scope,
 * refused on any agent token, Destiny or Jason, a reason, dry_run. Audited on engine_mcp_writes,
 * kind `vfarm`, with the cycle it replaced.
 */
/** Slack id of the builder who watches the real rack (Jegan), allowed to record a first flower. */
const FIRST_FLOWER_RECORDERS = { jegan: 'U0AF011R821' };

export const setCropCycleTool: ToolDefinition = {
  name: 'set_crop_cycle',
  description:
    "Set the crop cycle on one vFarm farm: which crop profile (and version) its readings are judged against, and day 0 of the cycle (transplanted_at). The Monitoring Twin then reads the crop day and stage from it, checks every live reading against that stage's target ranges, and the doubtful-reading path (NJP4) can fire. One cycle per farm: a new one replaces the old, and the old one is kept on the audit line. A real farm runs in real time; time_scale is only for a simulated farm. Read the profile's day0 before choosing a version (read_monitoring_twin, profiles): a version whose day0 is first_flower_entry counts from first flower, not planting. Destiny or Jason only, refused on any agent token, a reason of 3 to 1,000 characters. dry_run shows the cycle now, the cycle it would set, and the crop day and stage it would give today, and writes nothing.",
  inputSchema: {
    type: 'object',
    properties: {
      farm_id: { type: 'string', description: 'The farm id as vFarm sends it (the real rack is 21dde23e-f7f6-46bc-9b54-e97fabaaafd7).' },
      profile_id: { type: 'string', description: 'A crop profile held, e.g. tomato-dwarf-determinate.' },
      profile_version: { type: 'number', description: 'Which version of the profile. Default: the newest.' },
      transplanted_at: { type: 'string', description: 'Day 0 of the cycle, ISO 8601, e.g. 2026-10-29T00:00:00Z.' },
      note: { type: 'string', description: 'Where the date came from (kept on the cycle).' },
      reason: { type: 'string', description: 'Why, 3 to 1,000 characters.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny or Jason.' },
      dry_run: { type: 'boolean', description: 'Show what would be set, write nothing.' },
    },
    required: ['farm_id', 'profile_id', 'transplanted_at', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Set a farm\'s crop cycle' },
  handler: async (args, deps) => {
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const farmId = s(args.farm_id);
    const requester = s(args.requester_user_id);
    const reason = s(args.reason);
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'set_crop_cycle', args, access: deps.access, kind: 'vfarm', requester: requester || null, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: message });
      return { ok: false, reason: why, message, audit_id: audit };
    };
    if (deps.agent) return refuse('not_permitted', 'A crop cycle is set by a person on the connector, never on an agent token.');
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can set a crop cycle.');
    if (reason.length < 3 || reason.length > 1000) return refuse('bad_request', 'reason is required, 3 to 1,000 characters.');
    try {
      const farm = await query<{ farm_id: string; synthetic: boolean }>(`SELECT farm_id, coalesce((fields->>'synthetic')::boolean, false) AS synthetic FROM engine_vfarm_farms WHERE farm_id = $1`, [farmId]);
      if (!farm.rows[0]) return refuse('farm_not_held', `No farm ${farmId} is held. Use the id vFarm sends in its snapshot.`);
      const synthetic = farm.rows[0].synthetic === true;
      const before = (await query(`SELECT profile_id, profile_version, transplanted_at, time_scale::float8 AS time_scale, synthetic, note FROM engine_monitoring_cycles WHERE farm_id = $1`, [farmId])).rows[0] ?? null;
      const profileId = s(args.profile_id);
      const prof = await query<{ version: number; content: { day0?: string; stages: twin.Stage[] } }>(`SELECT version, content FROM engine_monitoring_profiles WHERE profile_id = $1 ORDER BY version DESC`, [profileId]);
      if (!prof.rows.length) return refuse('profile_not_held', `No profile ${profileId} is held.`);
      const version = typeof args.profile_version === 'number' ? args.profile_version : prof.rows[0].version;
      const chosen = prof.rows.find((r) => r.version === version);
      if (!chosen) return refuse('bad_request', `profile_version must be one of ${prof.rows.map((r) => r.version).join(', ')}.`);
      const at = s(args.transplanted_at);
      if (Number.isNaN(Date.parse(at))) return refuse('bad_request', 'transplanted_at must be an ISO 8601 time.');
      const today = twin.stageAt(chosen.content.stages, new Date(Date.parse(at)).toISOString(), 1);
      const would = { farm_id: farmId, profile_id: profileId, profile_version: version, day0: chosen.content.day0 ?? 'transplant', transplanted_at: new Date(Date.parse(at)).toISOString(), synthetic, crop_day_today: today.crop_day, stage_today: today.stage?.stage ?? null };
      if (dry) {
        await auditClose(audit, { outcome: 'dry_run', detail: `${farmId}: would set ${profileId} v${version} from ${would.transplanted_at} (day ${today.crop_day}, ${would.stage_today ?? 'no stage'})`, natural_id: farmId, before, after: would });
        return { ok: true, dry_run: true, before, would_set: would, audit_id: audit };
      }
      const r = await twin.storeCycle({ farm_id: farmId, profile_id: profileId, profile_version: version, transplanted_at: at, synthetic, note: s(args.note) || null });
      await auditClose(audit, { outcome: 'applied', detail: `${farmId}: ${profileId} v${version} from ${r.transplanted_at} (day ${today.crop_day}, ${would.stage_today ?? 'no stage'}). ${reason}`, natural_id: farmId, before, after: { ...r, crop_day_today: today.crop_day, stage_today: would.stage_today } });
      return { ok: true, set: { ...r, crop_day_today: today.crop_day, stage_today: would.stage_today }, before, audit_id: audit };
    } catch (e) {
      if (e instanceof twin.TwinError) return refuse('bad_request', e.message);
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};

/**
 * record_first_flower (13 Dec 2026, Destiny; LOOP-1796714600427-E2BV, Jason's 7 Dec lock). Records the day the first flower
 * showed on a farm's cycle. The Monitoring Twin holds the stage before flowering until this is set, then runs flowering,
 * fruit set and harvest from that date. Day 0 and the rack-day count are untouched. Jegan (who watches the rack), Destiny or
 * Jason; write connection, refused on any agent token, a reason, dry_run, audited on engine_mcp_writes kind `vfarm`.
 */
export const recordFirstFlowerTool: ToolDefinition = {
  name: 'record_first_flower',
  description:
    "Record the day the first flower showed on a vFarm farm's crop cycle (a milestone inside the rack-day count, never a new day 0). Until it is recorded, the Monitoring Twin holds the stage before flowering (vegetative on tomato-dwarf-determinate v1), whatever the rack day; once it is, flowering, fruit set and harvest run from that date for the length the profile gives each. Pass first_flower_at null to clear a wrong entry. Not in the future, not before transplant. Jegan, Destiny or Jason only, refused on any agent token, a reason of 3 to 1,000 characters (say what was seen and where it is logged). dry_run shows today's stage with and without the milestone and writes nothing.",
  inputSchema: {
    type: 'object',
    properties: {
      farm_id: { type: 'string', description: 'The farm id as vFarm sends it (the real rack is 21dde23e-f7f6-46bc-9b54-e97fabaaafd7).' },
      first_flower_at: { type: ['string', 'null'], description: 'ISO 8601 time the first flower showed, or null to clear.' },
      note: { type: 'string', description: 'Where it was logged (growth log, photo, EV id).' },
      reason: { type: 'string', description: 'Why, 3 to 1,000 characters.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Jegan, Destiny or Jason.' },
      dry_run: { type: 'boolean', description: 'Show the effect, write nothing.' },
    },
    required: ['farm_id', 'first_flower_at', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Record first flower' },
  handler: async (args, deps) => {
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const farmId = s(args.farm_id);
    const requester = s(args.requester_user_id);
    const reason = s(args.reason);
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'record_first_flower', args, access: deps.access, kind: 'vfarm', requester: requester || null, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: message });
      return { ok: false, reason: why, message, audit_id: audit };
    };
    if (deps.agent) return refuse('not_permitted', 'A first flower is recorded by a person on the connector, never on an agent token.');
    if (!requester || ![...ADMIN_IDS, FIRST_FLOWER_RECORDERS.jegan].includes(requester)) return refuse('not_permitted', 'Only Jegan, Destiny or Jason can record a first flower.');
    if (reason.length < 3 || reason.length > 1000) return refuse('bad_request', 'reason is required, 3 to 1,000 characters.');
    if (args.first_flower_at !== null && typeof args.first_flower_at !== 'string') return refuse('bad_request', 'first_flower_at is an ISO 8601 time, or null to clear it.');
    try {
      const cyc = (await query<{ transplanted_at: string; time_scale: number; first_flower_at: string | null; content: { stages: twin.Stage[]; day0?: string } }>(
        `SELECT to_char(c.transplanted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS transplanted_at, c.time_scale::float8 AS time_scale,
                to_char(c.first_flower_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first_flower_at, p.content
           FROM engine_monitoring_cycles c JOIN engine_monitoring_profiles p ON p.profile_id = c.profile_id AND p.version = c.profile_version WHERE c.farm_id = $1`, [farmId])).rows[0];
      if (!cyc) return refuse('cycle_not_set', `No crop cycle is set for farm ${farmId}. Set one first (set_crop_cycle).`);
      const at = args.first_flower_at === null ? null : s(args.first_flower_at);
      const stageOf = (ff: string | null) => twin.stageAt(cyc.content.stages, cyc.transplanted_at, cyc.time_scale, Date.now(), ff, cyc.content.day0 ?? null);
      const now = stageOf(cyc.first_flower_at);
      const would = stageOf(at && !Number.isNaN(Date.parse(at)) ? new Date(Date.parse(at)).toISOString() : null);
      const view = { farm_id: farmId, first_flower_at: at, crop_day_today: would.crop_day, stage_now: now.stage?.stage ?? null, stage_after: would.stage?.stage ?? null };
      if (dry) {
        await auditClose(audit, { outcome: 'dry_run', detail: `${farmId}: first flower ${at ?? 'cleared'}: stage ${view.stage_now} -> ${view.stage_after}`, natural_id: farmId, before: { first_flower_at: cyc.first_flower_at }, after: view });
        return { ok: true, dry_run: true, would_set: view, audit_id: audit };
      }
      const r = await twin.recordFirstFlower({ farm_id: farmId, first_flower_at: at, by: requester, note: s(args.note) || null });
      await auditClose(audit, { outcome: 'applied', detail: `${farmId}: first flower ${r.first_flower_at ?? 'cleared'} (was ${r.previous ?? 'not recorded'}); stage ${view.stage_now} -> ${view.stage_after}. ${reason}`, natural_id: farmId, before: { first_flower_at: r.previous }, after: view });
      return { ok: true, set: r, view, audit_id: audit };
    } catch (e) {
      if (e instanceof twin.TwinError) return refuse('bad_request', e.message);
      await auditClose(audit, { outcome: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};

/**
 * set_monitoring_window (4 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796409571.836749). Sets, moves or ends a planned
 * maintenance window on a farm (monitoringWindows.ts): inside it, the named devices' offline incidents are not posted,
 * are tagged planned_maintenance in the ledger and left out of uptime. Write connection, no agent's scope, refused on
 * any agent token, Destiny or Jason, a reason, dry_run. Audited on engine_mcp_writes, kind `vfarm`.
 */
export const setMonitoringWindowTool: ToolDefinition = {
  name: 'set_monitoring_window',
  description:
    "Set, move or end a planned maintenance window on one vFarm farm. Inside a window the devices it names (an entry ending in * is a prefix, so relay* is every relay) can go offline without it being an outage: their offline incidents are still opened and kept, but never posted to the monitoring channel, go to the ledger tagged planned_maintenance (Logstream and the self-healing scorecard count them apart), and are left out of the farm's uptime. covers_feed: true also covers the farm's feed going silent (use it when the gateway is in the window). Out-of-range readings are never covered. must_stay_off: true on a new window also flags any reading from a covered device inside it as a safety violation, in the loop's thread and on its decision_log; end the window when the devices may be powered again. action set makes a new window (or, with window_id, moves an existing window's end); action end ends one now. A window should rest on a loop (loop_id). Setting one marks the covered incidents that already opened inside it. Destiny or Jason only, refused on any agent token, a reason of 3 to 1,000 characters. dry_run shows the window and the incidents it would mark, and writes nothing.",
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['set', 'end'] },
      window_id: { type: 'string', description: 'An existing window (MW-...): with set, its end moves to ends_at; with end, it ends now.' },
      farm_id: { type: 'string', description: 'The farm id as vFarm sends it (the real rack is 21dde23e-f7f6-46bc-9b54-e97fabaaafd7).' },
      devices: { type: 'array', items: { type: 'string' }, description: 'Device ids; an entry ending in * is a prefix.' },
      covers_feed: { type: 'boolean', description: 'Also cover the farm feed going silent.' },
      must_stay_off: { type: 'boolean', description: 'New window only: the named devices must be unpowered; a reading from one is flagged as a safety violation. Needs loop_id.' },
      starts_at: { type: 'string', description: 'ISO 8601. Default now.' },
      ends_at: { type: 'string', description: 'ISO 8601, after starts_at, at most 30 days ahead.' },
      loop_id: { type: 'string', description: 'The LOOP- the window rests on.' },
      reason: { type: 'string', description: 'Why, 3 to 1,000 characters.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny or Jason.' },
      dry_run: { type: 'boolean' },
    },
    required: ['action', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Set a planned maintenance window' },
  handler: async (args, deps) => {
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const requester = s(args.requester_user_id);
    const reason = s(args.reason);
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'set_monitoring_window', args, access: deps.access, kind: 'vfarm', requester: requester || null, dry_run: dry });
    const refuse = async (why: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: message });
      return { ok: false, reason: why, message, audit_id: audit };
    };
    if (deps.agent) return refuse('not_permitted', 'A maintenance window is set by a person on the connector, never on an agent token.');
    if (!requester || !ADMIN_IDS.includes(requester)) return refuse('not_permitted', 'Only Destiny or Jason can set a maintenance window.');
    if (reason.length < 3 || reason.length > 1000) return refuse('bad_request', 'reason is required, 3 to 1,000 characters.');
    const action = s(args.action);
    const windowId = s(args.window_id);
    const held = windowId ? (await mw.recent(500)).find((w) => w.window_id === windowId) ?? null : null;
    if (windowId && !held) return refuse('not_found', `No window ${windowId} is held.`);
    if (action === 'end') {
      if (!held) return refuse('bad_request', 'end needs window_id.');
      if (held.ended_at) return refuse('already_ended', `${windowId} already ended at ${held.ended_at}.`);
      if (dry) {
        await auditClose(audit, { outcome: 'dry_run', detail: `would end ${windowId} now`, natural_id: windowId, before: held });
        return { ok: true, dry_run: true, would_end: held, audit_id: audit };
      }
      await query(`UPDATE engine_monitoring_windows SET ended_at = now(), ended_by = $2, end_reason = $3 WHERE window_id = $1`, [windowId, requester, reason]);
      await auditClose(audit, { outcome: 'applied', detail: `ended ${windowId}. ${reason}`, natural_id: windowId, before: held });
      return { ok: true, ended: windowId, audit_id: audit };
    }
    if (action !== 'set') return refuse('bad_request', 'action is set or end.');
    const ends = Date.parse(s(args.ends_at));
    if (Number.isNaN(ends)) return refuse('bad_request', 'ends_at must be an ISO 8601 time.');
    if (ends > Date.now() + 30 * 86_400_000) return refuse('bad_request', 'ends_at is at most 30 days ahead; set a new window after that.');
    if (held) {
      if (held.ended_at) return refuse('already_ended', `${windowId} already ended; set a new window.`);
      if (ends <= Date.parse(held.starts_at)) return refuse('bad_request', 'ends_at must be after the window starts.');
      const after = { ...held, ends_at: new Date(ends).toISOString() };
      if (dry) {
        await auditClose(audit, { outcome: 'dry_run', detail: `would move ${windowId} end to ${after.ends_at}`, natural_id: windowId, before: held, after });
        return { ok: true, dry_run: true, before: held, would_set: after, audit_id: audit };
      }
      await query(`UPDATE engine_monitoring_windows SET ends_at = $2 WHERE window_id = $1`, [windowId, after.ends_at]);
      const marked = await mw.backfill(after);
      await auditClose(audit, { outcome: 'applied', detail: `${windowId} now ends ${after.ends_at}; ${marked.length} incident(s) marked. ${reason}`, natural_id: windowId, before: held, after: { ...after, marked } });
      return { ok: true, window: after, marked, audit_id: audit };
    }
    const farmId = s(args.farm_id);
    const farm = await query<{ farm_id: string }>(`SELECT farm_id FROM engine_vfarm_farms WHERE farm_id = $1`, [farmId]);
    if (!farm.rows[0]) return refuse('farm_not_held', `No farm ${farmId} is held. Use the id vFarm sends in its snapshot.`);
    const devices = Array.isArray(args.devices) ? (args.devices as unknown[]).map(s).filter(Boolean) : [];
    const coversFeed = args.covers_feed === true;
    if (!devices.length && !coversFeed) return refuse('bad_request', 'Name at least one device, or covers_feed: true.');
    const starts = s(args.starts_at) ? Date.parse(s(args.starts_at)) : Date.now();
    if (Number.isNaN(starts) || ends <= starts) return refuse('bad_request', 'starts_at must be an ISO 8601 time before ends_at.');
    const loopId = s(args.loop_id) || null;
    const mustStayOff = args.must_stay_off === true;
    if (mustStayOff && (!loopId || !devices.length)) return refuse('bad_request', 'must_stay_off needs loop_id and at least one device.');
    const w: mw.MonitoringWindow = { must_stay_off: mustStayOff, window_id: mw.newWindowId(), farm_id: farmId, devices, covers_feed: coversFeed, starts_at: new Date(starts).toISOString(), ends_at: new Date(ends).toISOString(), loop_id: loopId, reason, set_by: requester, ended_at: null };
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would set a window on ${farmId} ${w.starts_at} to ${w.ends_at}`, natural_id: w.window_id, after: w });
      return { ok: true, dry_run: true, would_set: w, audit_id: audit };
    }
    await query(
      `INSERT INTO engine_monitoring_windows (window_id, farm_id, devices, covers_feed, starts_at, ends_at, loop_id, reason, set_by, must_stay_off) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [w.window_id, w.farm_id, w.devices, w.covers_feed, w.starts_at, w.ends_at, w.loop_id, w.reason, w.set_by, mustStayOff],
    );
    const marked = await mw.backfill(w);
    await auditClose(audit, { outcome: 'applied', detail: `${w.window_id} on ${farmId} ${w.starts_at} to ${w.ends_at}; ${marked.length} incident(s) marked. ${reason}`, natural_id: w.window_id, after: { ...w, marked } });
    return { ok: true, window: w, marked, audit_id: audit };
  },
};


/**
 * set_monitoring_threshold (8 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796657547.133819, DW-1796658247253-80B4).
 * Sets a threshold record (monitoringThresholds.ts): one device and metric judged on its own warning and critical
 * bands instead of the crop profile's stage range. A new version supersedes the active one; nothing is edited.
 * Write connection, no agent's scope, refused on any agent token, Destiny or Jason, a reason, dry_run. Audited kind `vfarm`.
 */
export const setMonitoringThresholdTool: ToolDefinition = {
  name: 'set_monitoring_threshold',
  description:
    "Set a threshold record for one device and metric on a vFarm farm: its own warning and critical bands, owned by a named person, with an id agents and alerts cite. While a record is active the Monitoring Twin judges that metric on it (a reading in the warning band opens a warning incident, in the critical band a critical one, and the incident carries the threshold id) instead of the crop profile's stage range. A change is a new version that supersedes the active one; nothing is edited or deleted. Destiny or Jason only, refused on any agent token, a reason of 8 characters or more. dry_run shows the record and the sentence agents will say.",
  inputSchema: {
    type: 'object',
    properties: {
      farm_id: { type: 'string' },
      device_id: { type: 'string', description: 'e.g. RACK1_WTEMP' },
      metric: { type: 'string', description: 'The reading key as vFarm sends it, e.g. temperature.' },
      unit: { type: 'string' },
      warning_high: { type: 'number' },
      critical_high: { type: 'number' },
      warning_low: { type: 'number' },
      critical_low: { type: 'number' },
      owner_id: { type: 'string', description: 'Slack id of the person who owns the bands.' },
      note: { type: 'string' },
      reason: { type: 'string' },
      source_link: { type: 'string' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['farm_id', 'device_id', 'metric', 'owner_id', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Set a monitoring threshold record' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'set_monitoring_threshold', args, access: deps.access, kind: 'vfarm', requester: requester || null, dry_run: dry });
    if (deps.agent) {
      await auditClose(audit, { outcome: 'refused', detail: 'agent token' });
      return { ok: false, reason: 'not_permitted', message: 'A threshold record is set by a person on the connector, never on an agent token.', audit_id: audit };
    }
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const r = await th.set({
      farm_id: String(args.farm_id ?? ''), device_id: String(args.device_id ?? ''), metric: String(args.metric ?? ''),
      unit: typeof args.unit === 'string' ? args.unit : null, warning_high: num(args.warning_high), critical_high: num(args.critical_high),
      warning_low: num(args.warning_low), critical_low: num(args.critical_low), owner_id: String(args.owner_id ?? ''),
      note: typeof args.note === 'string' ? args.note : null, requester_user_id: requester, reason: typeof args.reason === 'string' ? args.reason : '',
      source_link: typeof args.source_link === 'string' ? args.source_link : undefined, dry_run: dry,
    });
    if (!r.ok) {
      await auditClose(audit, { outcome: 'refused', detail: r.message });
      return { ...r, audit_id: audit };
    }
    const id = 'threshold' in r && r.threshold ? r.threshold.threshold_id : 'would_write' in r && r.would_write ? r.would_write.threshold_id : null;
    await auditClose(audit, { outcome: dry ? 'dry_run' : 'applied', detail: `${id}${r.supersedes ? ` supersedes ${r.supersedes}` : ''}`, natural_id: id ?? undefined, after: r });
    return { ...r, audit_id: audit };
  },
};

/**
 * read_monitoring_threshold (13 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796657547.133819, DW-1796658247253-80B4).
 * The small read for threshold records. The only other place they showed was read_monitoring_twin, a 299,000
 * character answer that Genie's run cut, which is how Genie reported "no threshold read" while the record was held.
 * Read only, both connections, in Bays' and so Genie's scope. By id, or by farm, or every active record.
 */
export const readMonitoringThresholdTool: ToolDefinition = {
  name: 'read_monitoring_threshold',
  description:
    'Read Monitoring Twin threshold records: the warning and critical bands a device and metric are judged on, who owns them, the version, whether the record is active or superseded, and the sentence to say about it ("Per threshold record <id>, ..."). By threshold_id (e.g. TH-21dde23e-RACK1_WTEMP-temperature-v1), or farm_id, or neither for every record. A record that is not held answers found:false, never an invented limit. A record being held is not the same as the 8 Dec gate (fan design and alert action path) being passed: say what the record says and what the gate says separately. Small answer; use this instead of read_monitoring_twin for a threshold.',
  inputSchema: {
    type: 'object',
    properties: {
      threshold_id: { type: 'string', description: 'e.g. TH-21dde23e-RACK1_WTEMP-temperature-v1' },
      farm_id: { type: 'string', description: 'The full farm id.' },
      active_only: { type: 'boolean', description: 'Leave out superseded versions.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read monitoring threshold records' },
  handler: async (args) => {
    const id = typeof args.threshold_id === 'string' && args.threshold_id.trim() ? args.threshold_id.trim() : undefined;
    const farm = typeof args.farm_id === 'string' && args.farm_id.trim() ? args.farm_id.trim() : undefined;
    let rows = await th.list({ threshold_id: id, farm_id: farm });
    if (args.active_only === true) rows = rows.filter((r) => r.status === 'active');
    if (id && rows.length === 0) return { ok: true, found: false, threshold_id: id, note: 'No threshold record has this id. Say so; do not quote a limit.' };
    return { ok: true, found: rows.length > 0, count: rows.length, records: rows };
  },
};

export const UN9D_WRITE_TOOLS: ToolDefinition[] = [checkUn9dAcceptanceTool, runStressTestTool, setCropCycleTool, recordFirstFlowerTool, setMonitoringWindowTool, setMonitoringThresholdTool];

export const UN9D_READ_TOOLS: ToolDefinition[] = [readMonitoringThresholdTool];
