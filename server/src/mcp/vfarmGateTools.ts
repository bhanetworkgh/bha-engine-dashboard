/**
 * The vFarm stage gates and 5-rack offer over MCP (2026-10-09, Destiny —
 * LOOP-1791479575963-7S0O). The store, the two hard gates, the events and the
 * alerts are all in ../vfarmGates.ts; these tools only carry a call to it.
 *
 *   `get_vfarm_gates`             — read. Every record, the last events, and which checks a person records.
 *   `write_vfarm_gate`            — create or update one record. Refused, with nothing written, when the
 *                                   contract or the order says no.
 *   `delete_vfarm_gate_fixtures`  — removes test fixtures and nothing else.
 *
 * Every write call is on engine_mcp_writes, kind vfarm_gates, refused ones included.
 */
import * as gates from '../vfarmGates';
import * as stage1Digest from '../stage1Digest';
import * as gateAuto from '../vfarmGateAuto';
import { auditClose, auditOpen } from './writeTools';
import { query } from '../pg';
import type { ToolDefinition } from './tools';

const str = (args: Record<string, unknown>, key: string): string => (typeof args[key] === 'string' ? (args[key] as string).trim() : '');
const bare = (v: string) => v.replace(/^<@?([A-Z0-9]+)(\|[^>]*)?>$/, '$1');

export const getVfarmGates: ToolDefinition = {
  name: 'get_vfarm_gates',
  description:
    'Read the vFarm stage gates and the 5-rack pilot offer: every VFARM_STAGE1_LAB_VALIDATION_v1, VFARM_STAGE2_PILOT_CHECKLIST_v1 and VFARM_5RACK_PILOT_OFFER_v1 record with its status, its four checks (who checked, when, manual or sensor), the Early Access leads tied to each offer, and the latest VFARM_* events. Use it to answer "where does Stage 1 stand", "can Stage 2 start", "is the offer tied to a pilot". Rows with fixture: true are test records, never real state: say so or leave them out. Three checks (root-zone moisture, airflow velocity, early disease detection) are recorded by a person, not a sensor; never describe them as automated detection. Also the scoreboard: `pipeline` (the three steps from the newest real record of each), `boards` (per record: checks passed of four, days to target, days in status, who was asked, uptime and incidents against the Stage 2 budgets) and `prompts_waiting` (cards sent and not yet answered). Sensor-fed checks and the growth stage fill themselves from the Monitoring Twin when the record names its farm (monitoring_farm_id); a Stage 1 record that also names one rack (monitoring_cabinet_id) is never judged by the twin, a person decides every check, and `boards[id].sources` lists which farm, rack and sensors feed each field, what is left out and what is blind. The owner is sent Passed/Failed cards for the rest and Jason a card when all four have passed, so do not chase people for those. Also `pilot1_go_no_go`: whether the four Pilot 1 go/no-go gates (LOOP-FVA9) are still a proposal awaiting Jason; when asked if Pilot 1 is ready, say its `say` line too. `stage1_digest` is the daily Stage 1 evidence digest as it would read now for the last full India day, with whether Genie would post it and why not; it passes nothing. Returns {stage1, stage2, offers, pipeline, boards, prompts_waiting, automation, fixtures, checks, gates, events, note, pilot1_go_no_go, stage1_digest}.',
  inputSchema: {
    type: 'object',
    properties: { events: { type: 'number', description: 'How many of the latest events to include. Default 20, at most 500.' } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read the vFarm stage gates and pilot offer' },
  handler: async (args) => ({ ok: true, ...(await gateAuto.scoreboard({ events: typeof args.events === 'number' ? args.events : 20 })), pilot1_go_no_go: await pilot1GoNoGo(), stage1_digest: await stage1Digest.preview().catch((e) => ({ error: e instanceof Error ? e.message : String(e) })) }),
};

/**
 * Where the Pilot 1 go/no-go criteria stand (24 Oct 2026, D6). Genie answered "is Pilot 1 ready?"
 * from the Stage 1 record alone and left out that the four gates are still Destiny's proposal on
 * LOOP-FVA9, which the answer contract (SOP 78478299) asks it to say. Read from the loop itself;
 * a loop that cannot be read is "unknown", never "accepted".
 */
export const FVA9 = 'LOOP-1792528168754-FVA9';
async function pilot1GoNoGo() {
  try {
    const r = await query<{ status: string | null; updated_at: string | null }>(
      `SELECT fields->>'Status' AS status, updated_at
         FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`,
      [FVA9],
    );
    const row = r.rows[0];
    if (!row) return { loop_id: FVA9, state: 'unknown', say: 'The Pilot 1 go/no-go loop could not be found, so whether the gates are accepted is not known.' };
    const closed = (row.status ?? '').toLowerCase() === 'closed';
    return {
      loop_id: FVA9,
      loop_status: row.status,
      updated_at: row.updated_at,
      state: closed ? 'loop_closed_check_sop' : 'proposal_awaiting_jason',
      say: closed
        ? 'The go/no-go loop is closed; read the SOP with read_sop before saying the gates are accepted, and quote which pass.'
        : 'The four Pilot 1 go/no-go gates are written as a proposal on LOOP-FVA9 and are waiting on Jason\'s sign-off; they are not yet a rule.',
    };
  } catch (e) {
    return { loop_id: FVA9, state: 'unknown', say: 'The go/no-go loop could not be read just now, so whether the gates are accepted is not known.', error: e instanceof Error ? e.message : String(e) };
  }
}

export const writeVfarmGate: ToolDefinition = {
  name: 'write_vfarm_gate',
  description:
    'Create or update ONE vFarm gate record. kind: "stage1" (VFARM_STAGE1_LAB_VALIDATION_v1), "stage2" (VFARM_STAGE2_PILOT_CHECKLIST_v1) or "offer" (VFARM_5RACK_PILOT_OFFER_v1). Leave object_id out to create; send it to update (only the fields you send change; null clears one). fields uses the v1 contract\'s own names, status included; a name the contract does not have is refused (unknown_field). THE ORDER IS ENFORCED HERE AND CANNOT BE OVERRIDDEN: a stage2 needs stage1_ref and stays "planned" until that Stage 1 is "passed" (stage1_not_passed); an offer cannot be "offered" or "signed" without stage2_ref to a Stage 2 record (stage2_required). A check is {status: pending|passed|failed, thresholds, notes, value, source: manual|sensor, checked_by, checked_at, evidence_ref}; source "sensor" is refused for root_zone_moisture_check, airflow_velocity_check and early_disease_detection_check (no_sensor_yet). An offer\'s linked_lead_ids ties Early Access leads to it (lead id or buyer_intake_id); only clear 5-rack or pilot enquiries, never a home sign-up. Every change writes a structured event (VFARM_STAGE1_STATE_CHANGED, VFARM_STAGE2_STATE_CHANGED, VFARM_CHECK_UPDATED, VFARM_OFFER_STATE_CHANGED) and a status change or a failed check posts a Slack alert. EVERY WRITE NEEDS reason (10+ characters), kept on the record\'s history with who and when (reason_required). Gates, thresholds and prices are Jason\'s: write only what a person gave you, never a value you worked out. A refusal writes nothing: report its message as it is. If the answer carries raise: true an alert did not go out: say so. STAGE 1 IS PASSED ONLY WHEN ALL FOUR CHECKS ARE PASSED: status "passed" while any check is pending or failed is refused (checks_not_passed), on every path. ALERTS: a real write posts them and lists them in alerts; a dry run posts nothing, so alerts is empty and alerts_would_send lists what a real write would post. Returns {ok, written, record, status_change, checks_updated, events, alerts, alerts_would_send, message}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: ['stage1', 'stage2', 'offer'] },
      object_id: { type: 'string', description: 'The record to update, e.g. VFS1-1791500000000-AB12. Leave out to create a new record.' },
      fields: {
        type: 'object',
        description: `The contract's fields by their own names. stage1: ${gates.fieldNames('stage1').join(', ')}. stage2: ${gates.fieldNames('stage2').join(', ')}. offer: ${gates.fieldNames('offer').join(', ')}.`,
      },
      fixture: { type: 'boolean', description: 'On create only: true marks a TEST record. It is labelled everywhere and can be deleted. Never set it on a real record.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person making the change. Required: every change names its author.' },
      reason: { type: 'string', description: 'Why this change is made, at least 10 characters, in the asker\'s words. Required: gate records are protected (SOP 69519f83, no silent edits); the reason is kept on the record\'s history with who and when.' },
      dry_run: { type: 'boolean', description: 'Check the call and say what would be written, without writing, sending an event or posting an alert. Every refusal still applies. alerts comes back empty; alerts_would_send lists the alerts a real write would post.' },
    },
    required: ['kind', 'fields', 'requester_user_id', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Create or update a vFarm gate record' },
  handler: async (args, deps) => {
    const requester = bare(str(args, 'requester_user_id')) || null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'write_vfarm_gate', args, access: deps.access, kind: 'vfarm_gates', requester, dry_run: dry });
    try {
      const r = await gates.writeGate({
        kind: str(args, 'kind'),
        object_id: str(args, 'object_id') || null,
        fields: (args.fields ?? {}) as Record<string, unknown>,
        fixture: typeof args.fixture === 'boolean' ? args.fixture : undefined,
        by: requester ?? '',
        reason: str(args, 'reason'),
        via: `mcp${deps.agent ? `:${deps.agent}` : ''}`,
        dry_run: dry,
      });
      await auditClose(audit, {
        outcome: dry ? 'dry_run' : !r.written ? 'unchanged' : r.raise ? 'written_alert_failed' : r.created ? 'inserted' : 'updated',
        detail: r.message,
        natural_id: r.created && dry ? null : r.record.id,
        after: r.record,
        guard_result: { status_change: r.status_change, events: r.events, alerts: r.alerts },
      });
      return { ...r, audit_id: audit };
    } catch (e) {
      if (e instanceof gates.GateRefused) {
        await auditClose(audit, { outcome: 'refused', detail: `${e.reason}: ${e.message}`, natural_id: str(args, 'object_id') || null, guard_result: { reason: e.reason, ...e.extra } });
        return { ok: false, written: false, reason: e.reason, message: `${e.message} Nothing was written.`, ...e.extra, audit_id: audit };
      }
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, written: false, reason: 'error', message: `${message} Nothing was written.`, raise: true, audit_id: audit };
    }
  },
};

export const deleteVfarmGateFixtures: ToolDefinition = {
  name: 'delete_vfarm_gate_fixtures',
  description:
    'Delete every vFarm gate record marked as a test fixture, and nothing else: a real record cannot be removed by this tool. For cleaning up after a proof run so the Gates page starts clean. The events the fixtures produced stay in engine_events, marked fixture: true. Without confirm: true it deletes nothing and lists what it would remove. Returns {ok, deleted}. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      confirm: { type: 'boolean', description: 'true to delete. Without it nothing is removed.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking.' },
    },
    required: ['requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false, title: 'Delete vFarm gate test fixtures' },
  handler: async (args, deps) => {
    const requester = bare(str(args, 'requester_user_id')) || null;
    const go = args.confirm === true;
    const audit = await auditOpen({ tool: 'delete_vfarm_gate_fixtures', args, access: deps.access, kind: 'vfarm_gates', requester, dry_run: !go });
    try {
      if (!go) {
        const all = await gates.gates({ events: 0 });
        const would = [...all.stage1, ...all.stage2, ...all.offers].filter((r) => r.fixture).map((r) => r.id);
        await auditClose(audit, { outcome: 'dry_run', detail: `${would.length} fixture(s) would be deleted` });
        return { ok: true, deleted: [], would_delete: would, message: 'Nothing was deleted. Send confirm: true to remove these.', audit_id: audit };
      }
      const r = await gates.deleteFixtures(requester ?? 'delete_vfarm_gate_fixtures');
      await auditClose(audit, { outcome: 'deleted', detail: `${r.deleted.length} fixture(s): ${r.deleted.join(', ') || 'none'}`, before: r.deleted });
      return { ok: true, ...r, message: `${r.deleted.length} fixture record${r.deleted.length === 1 ? '' : 's'} deleted. Real records were not touched.`, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

export const VFARM_GATE_READ_TOOLS: ToolDefinition[] = [getVfarmGates];
export const VFARM_GATE_WRITE_TOOLS: ToolDefinition[] = [writeVfarmGate, deleteVfarmGateFixtures];
