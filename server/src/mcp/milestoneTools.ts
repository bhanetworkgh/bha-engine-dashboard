/**
 * The Milestone model's tools (12 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1797033067.209039, LOOP-1796928375588-RXRS).
 *   create_milestone, update_milestone, link_milestone   write connection, in Bays' and so Genie's scope, intent-checked,
 *                    audited kind `milestones`. Destiny, Jason or the milestone's own owner as requester.
 *   list_milestones  read, both connections: pilot gates first, each with its date, whether it is on pace or at risk
 *                    (derived now from its linked loops, never stored) and the gap list.
 * The rules are in ../milestones.ts and are pure.
 */
import * as ms from '../milestones';
import * as p1Coverage from '../p1Coverage';
import * as dates from '../milestoneDates';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const ANN = (title: string) => ({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title });
const requesterOf = (args: Record<string, unknown>): string => (typeof args.requester_user_id === 'string' ? args.requester_user_id.trim().toUpperCase() : '');
const noRequester = { ok: false, reason: 'requester_required', message: 'requester_user_id is the Slack id of the person asking (Destiny, Jason or the milestone\'s owner).' };

export const createMilestone: ToolDefinition = {
  name: 'create_milestone',
  description: 'Create one milestone: name, type (pilot_gate, external_commitment, runway_deliverable), a target (target_date, or window_start and window_end), owner (Slack id) and optional linked_loops (LOOP- ids), linked_watches (DW- ids) and gate_id (STAGE1_PASSED or CHARGE_GATE_OPEN). It starts planned, with proposed_ns true until a person confirms the date (proposed_ns: false only for a date a person has confirmed). A pilot gate or external commitment cannot be created without a target and an owner. Every loop and watch must exist. proof_condition is required (20+ characters): what has to be on record for it to be met. A pilot gate takes one target_date, never a window. For a default date read propose_milestone_dates first. requester_user_id is Destiny, Jason or the owner. dry_run checks and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string' }, type: { type: 'string', enum: [...ms.TYPES] }, owner: { type: 'string' },
      target_date: { type: 'string', description: 'YYYY-MM-DD' }, window_start: { type: 'string' }, window_end: { type: 'string' },
      linked_loops: { type: 'array', items: { type: 'string' } }, linked_watches: { type: 'array', items: { type: 'string' } },
      gate_id: { type: 'string', enum: ['STAGE1_PASSED', 'CHARGE_GATE_OPEN'] }, proposed_ns: { type: 'boolean' }, proof_condition: { type: 'string' },
      requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' },
    },
    required: ['name', 'type', 'owner', 'proof_condition', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: ANN('Create a milestone'),
  handler: async (args, deps) => {
    const requester = requesterOf(args);
    if (!requester) return noRequester;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'create_milestone', args, access: deps.access, kind: 'milestones', requester, dry_run: dry });
    const c = ms.checkCreate(args);
    if (!c.ok) {
      await auditClose(audit, { outcome: 'refused', detail: c.reason });
      return { ...c, written: false, audit_id: audit };
    }
    if (!ms.mayChange(requester, c.value.owner)) {
      await auditClose(audit, { outcome: 'refused', detail: 'not_permitted' });
      return { ok: false, reason: 'not_permitted', message: 'Only Destiny, Jason or the milestone\'s own owner can create it.', written: false, audit_id: audit };
    }
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would create ${c.value.type} ${c.value.name}` });
      return { ok: true, dry_run: true, would_create: c.value, written: false };
    }
    const r = await ms.create({ checked: c.value, by: requester, auditId: audit });
    await auditClose(audit, { outcome: r.ok ? 'created' : 'refused', detail: r.ok ? r.milestone.milestone_id : r.reason, natural_id: r.ok ? r.milestone.milestone_id : undefined });
    return { ...r, written: r.ok, audit_id: audit };
  },
};

export const updateMilestone: ToolDefinition = {
  name: 'update_milestone',
  description: 'Change one milestone (milestone_id MS-...). status is one of planned, at_risk, met, missed, dropped: at_risk, missed and dropped need a reason (15+ characters); met is refused unless every linked loop is Closed with evidence and a proof_type on record; missed is for a person to set, never inferred; a dropped milestone is final. A changed target (target_date, or window_start and window_end) is a slip and needs a reason, and is kept in date history. Also name, owner, proof_condition and proposed_ns (false = a person confirmed the date). A milestone with no proof_condition cannot be changed, except to missed or dropped, until one is sent. The Income Board reads the owner and date of a gate from its milestone, so changing them here changes the board. on_pace and overdue are never stored. requester_user_id is Destiny, Jason or the owner. dry_run is not offered: read list_milestones first.',
  inputSchema: {
    type: 'object',
    properties: {
      milestone_id: { type: 'string' }, status: { type: 'string', enum: [...ms.STATUSES] }, reason: { type: 'string' },
      target_date: { type: 'string' }, window_start: { type: 'string' }, window_end: { type: 'string' },
      name: { type: 'string' }, owner: { type: 'string' }, proposed_ns: { type: 'boolean' }, proof_condition: { type: 'string' }, requester_user_id: { type: 'string' },
    },
    required: ['milestone_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: ANN('Update a milestone'),
  handler: async (args, deps) => {
    const requester = requesterOf(args);
    if (!requester) return noRequester;
    const id = String(args.milestone_id ?? '').trim();
    const audit = await auditOpen({ tool: 'update_milestone', args, access: deps.access, kind: 'milestones', requester, dry_run: false });
    const r = await ms.update({ milestone_id: id, by: requester, auditId: audit, status: args.status, reason: args.reason, name: args.name, owner: args.owner, proposed_ns: args.proposed_ns, proof_condition: args.proof_condition, target_date: args.target_date, window_start: args.window_start, window_end: args.window_end });
    await auditClose(audit, { outcome: r.ok ? 'updated' : 'refused', detail: r.ok ? r.changes.join('; ') : r.reason, natural_id: id });
    return { ...r, written: r.ok, audit_id: audit };
  },
};

export const linkMilestone: ToolDefinition = {
  name: 'link_milestone',
  description: 'Add or remove one LOOP- or DW- id on a milestone (action add or remove). Each id added must exist; taking one off needs a reason (15+ characters) and is kept in history. requester_user_id is Destiny, Jason or the owner.',
  inputSchema: {
    type: 'object',
    properties: { milestone_id: { type: 'string' }, id: { type: 'string' }, action: { type: 'string', enum: ['add', 'remove'] }, reason: { type: 'string' }, requester_user_id: { type: 'string' } },
    required: ['milestone_id', 'id', 'action', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: ANN('Link a loop to a milestone'),
  handler: async (args, deps) => {
    const requester = requesterOf(args);
    if (!requester) return noRequester;
    const id = String(args.milestone_id ?? '').trim();
    const action = args.action === 'remove' ? 'remove' : 'add';
    const audit = await auditOpen({ tool: 'link_milestone', args, access: deps.access, kind: 'milestones', requester, dry_run: false });
    const r = await ms.link({ milestone_id: id, id: String(args.id ?? ''), action, by: requester, auditId: audit, reason: typeof args.reason === 'string' ? args.reason : null });
    await auditClose(audit, { outcome: r.ok ? 'updated' : 'refused', detail: r.ok ? `${action} ${String(args.id)}` : r.reason, natural_id: id });
    return { ...r, written: r.ok, audit_id: audit };
  },
};

export const listMilestones: ToolDefinition = {
  name: 'list_milestones',
  description: 'The milestones on record: pilot gates first, then external commitments and runway deliverables by date, each with its target, owner, linked loops, stored status and the position DERIVED now (on_pace, at_risk, overdue, done or ended, with the stalled linked loops named). proposed_ns true means the date is a proposal, not a calendar fact. The gap list says which Income Board gate has no milestone which pilot gate or external commitment has no owner or no linked loop, and which open loop marked P1 (Priority or p1) has neither a live milestone nor a milestone_exemption (p1_loop_without_milestone). p1_coverage counts those, and apart from them the open loops that only mention P1 or Pilot 1 in their words. By default met, missed and dropped are left out (include_ended: true, or ask by status or id; with_history for one id returns its date and status history). Read only.',
  inputSchema: { type: 'object', properties: { milestone_id: { type: 'string' }, status: { type: 'string', enum: [...ms.STATUSES] }, type: { type: 'string', enum: [...ms.TYPES] }, include_ended: { type: 'boolean' }, with_history: { type: 'boolean' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'List milestones' },
  handler: async (args) => {
    const [listed, p1_coverage] = await Promise.all([
      ms.list({
        id: typeof args.milestone_id === 'string' ? args.milestone_id.trim() : null,
        status: typeof args.status === 'string' ? args.status : null,
        type: typeof args.type === 'string' ? args.type : null,
        include_ended: args.include_ended === true,
        with_history: args.with_history === true,
      }),
      p1Coverage.read(),
    ]);
    return { ...listed, gaps: [...listed.gaps, ...p1Coverage.gapsFor(p1_coverage)], p1_coverage };
  },
};

export const proposeMilestoneDates: ToolDefinition = {
  name: 'propose_milestone_dates',
  description: 'The date engine: default target dates for the P1 goals, worked out now and written nowhere. It reads the goals (goals_read: the Production-Income Board question, its gates STAGE1_PASSED and CHARGE_GATE_OPEN, the open loops that block Pilot 1, and North Star\'s top 3 lanes) and answers, for each gate and each blocking loop, the milestone that stands for it (or none), its current date, the proposed_date and the basis: the loops it waits on with the day used for each and why. Pass loop_ids to ask about other loops. A P1 safety fix (p1_safety: true on the loop, or "P1 safety" in its What or the name of its milestone) is proposed one working day out; for one not logged yet use p1_safety_default. A date a person confirmed and still ahead is given back as it stands. When Jason or Destiny decides a P1 safety fix, log the decision once and open the fix as its own loop with p1_safety: true and its own milestone (owner, this date, proof_condition), never on a loop that carries other work. A proposed date is a proposal, never a calendar fact: to use one, call create_milestone or update_milestone with it (proposed_ns stays true until a person confirms). Read only.',
  inputSchema: { type: 'object', properties: { loop_ids: { type: 'array', items: { type: 'string' }, description: 'Other loops to propose a date for, LOOP-... (at most 20).' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Propose milestone dates' },
  handler: async (args) => dates.propose({ loop_ids: Array.isArray(args.loop_ids) ? args.loop_ids.map(String).slice(0, 20) : [] }),
};

export const MILESTONE_WRITE_TOOLS: ToolDefinition[] = [createMilestone, updateMilestone, linkMilestone];
export const MILESTONE_READ_TOOLS: ToolDefinition[] = [listMilestones, proposeMilestoneDates];
