/**
 * `read_genie_builder` (9 Nov 2026, Destiny — the Logstream side of the genie-slack-n8n rail,
 * #bha-coordination 1793566544.600759). Every Genie Builder interaction Genie has reported, one row
 * per interaction_id with its four stages, and the figures the rev 5 proof is read from: how often
 * Genie's work was accepted, modified or rejected, the average usefulness rating, how many were left
 * unreviewed, and test_forced kept apart from live_natural. genieBuilder.read holds the rules. A read.
 */
import * as mirror from '../mirror';
import * as genieBuilder from '../genieBuilder';
import * as buildGate from '../buildGate';
import * as builderTrail from '../builderTrail';
import { ADMIN_IDS } from '../writeGuards';
import type { ToolDefinition } from './tools';
import { auditClose, auditOpen, WRITE_TOOLS } from './writeTools';
import * as debrief from '../debrief';
import { EvidenceError } from '../evidence';
import { FeedError } from '../systemFeeds';

/**
 * 1 Jan 2027 (C0AESH975CY): asked for Genie Builder's state, Genie quoted the 25-row interaction record as "the
 * logging" and said the reuse check does not block. The few facts such a read needs, in one place, first in the answer.
 */
export function builderState(r: { build_gates?: unknown; build_trail?: unknown; held?: unknown }) {
  const gates = (r.build_gates as { summary?: Record<string, unknown> } | undefined)?.summary ?? {};
  return {
    how_it_is_called: 'There is no Slack command or mode called Genie Builder. A build starts at a build gate (BG-...): Genie opens one on a change request in Slack or the chat app, a Codex submit logs one, and Claude Code opens one with start_build.',
    reuse_check: `Runs first, over patterns, pattern candidates, loops, backlog, Codex logs, SOPs, n8n workflow names and past builds. It does block: at a match of ${Math.round(buildGate.RULE.strong * 100)}% or more, "new" is refused unless the build extends or forks a match with a reason, or Destiny or Jason exempt it in writing.`,
    outside_sources: 'The reuse check reads no outside feed (RSS, LinkedIn, web docs). The outside digest is a separate read (read_outside_digest), and which feed influenced a build is not recorded.',
    counts: {
      build_gates: gates.gates ?? null,
      gates_awaiting_choice: gates.awaiting_choice ?? null,
      gates_by_choice: gates.by_choice ?? null,
      gates_used: gates.used ?? null,
      gates_not_used: gates.not_used ?? null,
      went_against_the_counter_proposal: gates.ns_overridden ?? null,
      approval_card_builds: (r.build_trail as { builds?: unknown } | undefined)?.builds ?? null,
      interaction_records: r.held ?? null,
    },
    counts_mean: 'build_gates is the log of builds asked for. approval_card_builds are the changes Genie made behind an Approve card. interaction_records is a separate, narrower record and is never the measure of how much is logged. These counts are over every row, so a paged or timed-out list does not make them partial.',
  };
}

export const readGenieBuilder: ToolDefinition = {
  name: 'read_genie_builder',
  description:
    'How much the Genie Builder has done, in one read: build_trail (every change Genie made behind an Approve card, with plan, decision, what it built and the asker\'s rating; this is the count of Genie builds), reuse_check (live on every Genie build and every submitted Codex log, with how many found a match and whether pattern-trust ranking has data yet), and the Genie Builder interactions as Genie reported them (rail genie-slack-n8n first): one row per interaction_id with what was asked and by whom, whether it touched anything live and why, who approved and the two-builder check, what n8n built and its debrief, live_effect, and the builder\'s decision and 1 to 5 rating; plus the summary the proof is read from (accepted / modified / rejected, average rating, awaiting review, failed feedback loops), split into live_natural and test_forced. Only a reviewed interaction counts toward the proof, and a test_forced one is never real use. Since 22 Nov 2026 every build is a record, with Genie or without: surface (slack, web_chat, claude_code), tools invoked, the reuse check (reused / extended / forked / built_new and what was found), a not_used record with its reason when Genie was not used, and whether it is marked production. Read this before planning a build and cite a past one by its interaction_id. Filter by rail_id, interaction_id, surface, used_genie, requester_id or words (search). gate_id (BG-...) returns that one start-a-build gate whole instead (its choice, outcome, exemption, North Star counter-proposal and debrief), so a gate is checked by its id, never by whether it showed up in a list. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      rail_id: { type: 'string', description: 'e.g. genie-slack-n8n.' },
      interaction_id: { type: 'string', description: 'One interaction, Genie\'s request_id.' },
      surface: { type: 'string', enum: ['slack', 'web_chat', 'claude_code', 'other'] },
      used_genie: { type: 'boolean', description: 'false: only builds done without Genie, with their reasons.' },
      requester_id: { type: 'string', description: 'Slack id of who asked for the build.' },
      search: { type: 'string', description: 'Words in the id, plan, build_ref, reason or reuse check.' },
      gate_id: { type: 'string', description: 'One start-a-build gate, BG-...: returned whole, and nothing else.' },
      lane: { type: 'string', description: 'Build gates in this lane only (e.g. SELF_IMPROVEMENT), with their feedback: used / not used, reasons, not_used_category, choice, builder_decision and usefulness ratings. Answers the gates view, not the interactions.' },
      proposal_ref: { type: 'string', description: 'Build gates answering this proposal: "SIT-SELF-003:LOOP-..." or just its start, "SIT-SELF-003". With or without lane.' },
      part: { type: 'string', enum: ['build_trail', 'reuse_check', 'builder_trail', 'build_gates', 'summary', 'interactions'], description: 'One part of the answer only, so a large read fits: interactions is paged with offset and limit.' },
      offset: { type: 'number', description: 'Where the page starts (the last answer\'s next_offset). For interactions, or the gates view.' },
      limit: { type: 'number', description: 'Rows to return, newest first. Default 50, at most 200 (the gates view: 20, at most 100). The summary is always over every row.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Genie Builder interactions and their proof figures' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    // 7 Dec 2026 (Genie on the Genie Builder Phase 1 thread, C0ASMPYQLG3 1796140937.447999): Genie could not
    // confirm BG-1796244489976-3E8K because a gate could only be seen in a cut list. One gate is read by its id.
    const gateId = typeof args.gate_id === 'string' ? args.gate_id.trim() : '';
    if (gateId) {
      const gate = await buildGate.get(gateId);
      await mirror.logWrite({
        endpoint: 'mcp:read_genie_builder', kind: 'genie_builder', method: 'MCP',
        key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read',
        detail: `gate ${gateId}: ${gate ? 'held' : 'not held'}`, ms: Date.now() - t0,
      });
      if (!gate) return { ok: false, reason: 'gate_not_found', message: `No build gate ${gateId} is held. Gate ids look like BG-1796244489976-3E8K.` };
      return { ok: true, gate, how_to_answer: 'This is the gate as the table holds it now: quote its choice, outcome, exempt and status from here.' };
    }
    // The SELF_IMPROVEMENT feedback view (8 Dec 2026, Jason's v1 contract, C0CMPB01EQN 1796687221.467579).
    const laneArg = typeof args.lane === 'string' ? args.lane.trim() : '';
    const refArg = typeof args.proposal_ref === 'string' ? args.proposal_ref.trim() : '';
    if (laneArg || refArg) {
      const f = await buildGate.feedback({ lane: laneArg || null, proposal_ref: refArg || null, offset: args.offset as number, limit: args.limit as number });
      await mirror.logWrite({
        endpoint: 'mcp:read_genie_builder', kind: 'genie_builder', method: 'MCP',
        key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read',
        detail: `gates lane=${laneArg || '-'} proposal_ref=${refArg || '-'}: ${String(f.total)} held`, ms: Date.now() - t0,
      });
      return {
        ok: true,
        view: 'build_gates_feedback',
        ...f,
        next_call: f.next_offset === null ? null : `read_genie_builder ${JSON.stringify({ ...(laneArg ? { lane: laneArg } : {}), ...(refArg ? { proposal_ref: refArg } : {}), offset: f.next_offset })}`,
        how_to_answer: 'Quote feedback.line first, then used / not used, the not_used_category and choice counts, the reasons and the ratings. Zero gates means none carries this lane or proposal_ref yet, not that no builds happened. Never fill this from the generic build_trail.',
      };
    }
    const part = typeof args.part === 'string' ? args.part : '';
    const limit = Number(args.limit) > 0 ? Math.max(1, Math.min(200, Math.floor(Number(args.limit)))) : 50;
    const offset = Number(args.offset) > 0 ? Math.floor(Number(args.offset)) : 0;
    const r = await genieBuilder.read({
      rail_id: typeof args.rail_id === 'string' ? args.rail_id.trim() || null : null,
      interaction_id: typeof args.interaction_id === 'string' ? args.interaction_id.trim() || null : null,
      surface: typeof args.surface === 'string' ? args.surface.trim() || null : null,
      used_genie: typeof args.used_genie === 'boolean' ? args.used_genie : null,
      requester_id: typeof args.requester_id === 'string' ? args.requester_id.trim() || null : null,
      search: typeof args.search === 'string' ? args.search.trim() || null : null,
      limit: 500,
    });
    const { rows: interactions, ...page } = buildGate.pageList(r.interactions as unknown[], offset, limit, 50, 200);
    const filterArgs = Object.fromEntries(['rail_id', 'interaction_id', 'surface', 'used_genie', 'requester_id', 'search'].filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
    const nextCall = page.next_offset === null ? null : `read_genie_builder ${JSON.stringify({ ...filterArgs, part: 'interactions', offset: page.next_offset, limit })}`;
    const partsIndex = (['build_trail', 'reuse_check', 'builder_trail', 'build_gates', 'summary'] as const).map((k) => ({ part: k, chars: JSON.stringify((r as Record<string, unknown>)[k] ?? null).length }));
    await mirror.logWrite({
      endpoint: 'mcp:read_genie_builder', kind: 'genie_builder', method: 'MCP',
      key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read',
      detail: `${r.returned} of ${r.held} interaction(s); ${r.summary.all.counted_toward_proof} counted toward the proof`, ms: Date.now() - t0,
    });
    if (part === 'build_gates') {
      // The gates part is paged on its own (42,904 characters for 20 gates on 8 Dec 2026, over Genie's 40,000).
      const rec = (await buildGate.record(500)) as Record<string, unknown>;
      const { rows: gates, ...gp } = buildGate.pageList((rec.gates as unknown[]) ?? [], args.offset, args.limit, 10, 50);
      const next_call = gp.next_offset === null ? null : `read_genie_builder ${JSON.stringify({ part: 'build_gates', offset: gp.next_offset, limit: gp.returned || 10 })}`;
      return { ok: true, part, state: builderState(r), build_gates: { ...rec, gates }, gates_page: { ...gp, next_call }, parts: partsIndex, held: r.held };
    }
    if (part) {
      const body = part === 'interactions' ? { interactions, interactions_page: { ...page, next_call: nextCall } } : { [part]: (r as Record<string, unknown>)[part] };
      return { ok: true, part, state: builderState(r), ...body, parts: partsIndex, held: r.held };
    }
    return {
      ok: true,
      state: builderState(r),
      ...r,
      interactions,
      returned: page.returned,
      interactions_page: { ...page, next_call: nextCall },
      parts: partsIndex,
      paging: 'Too large to read whole? Ask one part at a time (part: build_trail, reuse_check, builder_trail, build_gates, summary or interactions); interactions is paged with offset and limit, and next_call names the next page.',
      how_to_answer: 'For the state of Genie Builder (surface, whether the reuse check blocks, what is logged, outside sources), quote state. To say how many builds Genie has done, quote build_trail.builds and its ratings. To say whether the reuse check runs, quote reuse_check. interactions and summary are the separate Genie Builder record; an empty or filtered read of them never means no builds.',
    };
  },
};

/**
 * `record_genie_build` (22 Nov 2026, Destiny; Jason in #bha-coordination 1795291672.614769 and 1795291916.233199).
 * The same store POST /api/engine/genie-builder uses, as a tool, so Genie (on its own key), Bays and a person on
 * the connector record a build from wherever it happened without a code change on their side. Each call is one
 * message, or up to 50, each one stage. Refused messages write nothing; every call is on engine_mcp_writes.
 */
export const recordGenieBuild: ToolDefinition = {
  name: 'record_genie_build',
  description:
    'Record one stage of a build in the Genie Builder record (genie.builder.interaction.v1), one row per interaction_id. Every build is recorded, with Genie or without. Stages: queued (requester_id, intent, live_touching and reason, genie_plan_id, plan_summary, context_sources, surface slack|web_chat|claude_code|other, and reuse_check {result: reused|extended|forked|built_new, matches:[...], justification} — required, and built_new needs the justification; build_ref names the loop, PR, workflow or Codex id); approval; terminal (status, live_effect, backend_debrief or error_or_stop_reason, submission, tools_invoked: tool names); review (rater_id, builder_decision accepted|modified|rejected, usefulness_rating 1 to 5); not_used (a build done without Genie: requester_id, surface, build_ref, plan_summary of what was built, not_used_category missing_tool|trust|too_slow|ux|not_applicable|other, not_used_reason, reuse_check); sop_check (from 1 Dec 2026, SOP 0e0128ce rule 3: sop_checks, one per SOP that applies to the area of the build, each {sop: BHARAG id or exact title, result: satisfied|violated|not_applicable, reason (required unless satisfied)}; sop_override {by: Destiny or Jason, reason} only for a violated one; sop_checks may also ride on terminal); production (marked_by: marks the build production, refused unless its reuse check is logged, its SOP check is logged (builds queued from 1 Dec 2026) with no violation left unoverridden, and it was reviewed accepted or modified, or Genie was not used with a reason; a CST build (vFarm Assist, the 971 line, pilots, jobs) also needs evidence_id, an EV- record at trace level held in the evidence store, SOP cf2845c5). Every message carries interaction_id, rail_id (e.g. genie-web-chat, genie-slack, claude-code), stage and proof_type test_forced|live_natural. Read read_genie_builder first to reuse or cite a past build. dry_run checks and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      message: { type: 'object', description: 'One stage message.' },
      messages: { type: 'array', items: { type: 'object' }, description: 'Up to 50 stage messages, in order.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking for this record.' },
      thread_ref: { type: 'string', description: 'The chat conversation id or Slack channel:thread the build was asked in. Genie\'s chat app fills it in. Every approved change Genie makes there is then added to this build by itself.' },
      dry_run: { type: 'boolean' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Record a build in the Genie Builder record' },
  handler: async (args, deps) => {
    const dry = args.dry_run === true;
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : null;
    const audit = await auditOpen({ tool: 'record_genie_build', args, access: deps.access, kind: 'genie_builder', requester, dry_run: dry });
    const ref = typeof args.thread_ref === 'string' && args.thread_ref.trim() ? args.thread_ref.trim().slice(0, 120) : null;
    const raw = Array.isArray(args.messages) ? args.messages : args.message !== undefined ? [args.message] : [];
    const list = ref ? raw.map((m) => (m && typeof m === 'object' && !Array.isArray(m) && !(m as Record<string, unknown>).thread_ref ? { ...(m as Record<string, unknown>), thread_ref: ref } : m)) : raw;
    if (!list.length) {
      await auditClose(audit, { outcome: 'refused', detail: 'no message', guard_result: { reason: 'no_message' } });
      return { ok: false, written: false, reason: 'no_message', message: 'Send message (one stage) or messages (up to 50). Nothing was written.', audit_id: audit };
    }
    try {
      const r = await genieBuilder.store({ messages: list, dry_run: dry });
      const ids = r.interaction_ids.join(', ');
      await auditClose(audit, { outcome: dry ? 'dry_run' : r.inserted ? 'created' : 'updated', detail: `${r.received} message(s): ${ids}`, natural_id: r.interaction_ids[0] ?? null, after: list });
      return { ok: true, written: !dry, ...r, page: 'https://dashboard.bhanetwork.org/genie?tab=builder', message: dry ? `Checked ${r.received} message(s); nothing was written.` : `Recorded ${r.received} message(s) for ${ids}.`, audit_id: audit };
    } catch (e) {
      const status = e instanceof FeedError ? e.status : 500;
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: status < 500 ? 'refused' : 'failed', detail: message, guard_result: { reason: 'refused', status } });
      return { ok: false, written: false, reason: status < 500 ? 'refused' : 'error', message: `${message} Nothing was written.`, ...(status >= 500 ? { raise: true } : {}), audit_id: audit };
    }
  },
};

/* ------------------------------------------------- the start-a-build gate (2 Dec 2026, Phase 1, M7V3) */

const sv = (v: unknown, n = 4000) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

async function gateCall(tool: string, args: Record<string, unknown>, deps: { access: string }, requester: string | null, dry: boolean, fn: () => Promise<Record<string, unknown>>) {
  const audit = await auditOpen({ tool, args, access: deps.access as never, kind: 'build_gate', requester, dry_run: dry });
  try {
    const r = await fn();
    const refused = r.ok === false;
    await auditClose(audit, { outcome: dry ? 'dry_run' : refused ? 'refused' : 'created', detail: String(r.message ?? r.next ?? r.status ?? '').slice(0, 500), natural_id: (r.gate_id as string | null) ?? null, after: r, guard_result: refused ? { reason: r.reason } : null });
    return { ...r, audit_id: audit };
  } catch (e) {
    const known = e instanceof buildGate.GateError || e instanceof debrief.DebriefError || e instanceof EvidenceError;
    const status = e instanceof buildGate.GateError ? e.status : known ? 422 : 500;
    const reason = known ? (e as { reason: string }).reason : 'error';
    const message = e instanceof Error ? e.message : String(e);
    await auditClose(audit, { outcome: status < 500 ? 'refused' : 'failed', detail: message, guard_result: { reason } });
    return { ok: false, reason, message: `${message} Nothing was written.`, ...(e instanceof debrief.DebriefError && e.missing.length ? { missing: e.missing } : {}), ...(status >= 500 ? { raise: true } : {}), audit_id: audit };
  }
}

export const startBuild: ToolDefinition = {
  name: 'start_build',
  description:
    'The start-a-build gate (Genie Builder Phase 1): every build starts here, from any surface (claude_code for a build done through this connector; Genie\'s Slack and chat builds and Codex submit go through it on their own). Runs the sovereign reuse check FIRST (ids named, build patterns, open candidates, open loops, the lane backlog, the SOPs in BHARAG, the n8n workflows and past Genie builds, then approved Codex logs of 90 days), stores every match with its score, says whether the build is in Jason\'s mandatory scope (P1 / an Income Board item, BHARAG, CST, Genie, dashboard or RAG production code, vFarm Twin PCB or hardware, reusable media) and returns a gate_id. Nothing is accepted until choose_build_path logs the choice. dry_run checks and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'What the build is: its goal and the change.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person starting the build.' },
      surface: { type: 'string', enum: ['claude_code', 'genie_slack', 'genie_chat', 'other'], description: 'Default claude_code.' },
      build_ref: { type: 'string', description: 'The loop, PR, workflow or Codex id the build is for.' },
      lane: { type: 'string', description: 'The lane the build serves, e.g. SELF_IMPROVEMENT. A SIT-SELF proposal_ref sets it to SELF_IMPROVEMENT.' },
      proposal_ref: { type: 'string', description: 'The proposal this build answers, "<proposal id>:<loop id>", e.g. SIT-SELF-003:LOOP-1796547660588-094C. The loop must be held. Its used / not used answer is the feedback read_genie_builder shows by lane and proposal_ref.' },
      route: { type: 'string', description: 'The debrief route: the n8n workflow, tool or code path this build uses or proposes (e.g. "n8n workflow lON0a0xdXze2GaxK", "dashboard tool update_record", "bha_cst PR on engine/src/...").' },
      proposal: {
        type: 'object',
        description: 'Required with a SIT-SELF proposal_ref: the proposal as it is checked before a gate is opened. A failed check names the items and creates nothing.',
        properties: {
          target_record_id: { type: 'string', description: 'The record the proposal changes. The loop in proposal_ref when left out.' },
          evidence_ids: { type: 'array', items: { type: 'string' }, description: 'Every one must resolve on the dashboard.' },
          done_test: { type: 'string', description: 'A command (npm, node, pytest, ...) or a path under test/, tests/ or fixtures/.' },
          executor: { type: 'string', description: 'Who builds it: Slack id or name. Not the lane owner unless executor_note says why.' },
          executor_note: { type: 'string' },
        },
        additionalProperties: false,
      },
      outside_sources: { type: 'array', items: { type: 'string' }, description: 'The debrief\'s outside sources: each outside or public source read for this build (an outside digest item, a web page, a vendor doc, an RSS feed). An empty list says none was read.' },
      dry_run: { type: 'boolean' },
    },
    required: ['text', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Start a build through the gate' },
  handler: async (args, deps) => {
    const requester = sv(args.requester_user_id, 40) || null;
    const dry = args.dry_run === true;
    return gateCall('start_build', args, deps, requester, dry, () => buildGate.start({ surface: sv(args.surface, 20) || 'claude_code', requester: requester ?? '', text: sv(args.text, 6000), build_ref: sv(args.build_ref, 200) || null, lane: sv(args.lane, 40) || null, proposal_ref: sv(args.proposal_ref, 80) || null, route: sv(args.route, 600) || null, outside_sources: args.outside_sources, proposal: (args.proposal ?? null) as never, dry_run: dry }));
  },
};

export const chooseBuildPath: ToolDefinition = {
  name: 'choose_build_path',
  description:
    'Log the builder\'s choice on a start-a-build gate, before the work proceeds: new, extend <target>, fork <target> or use_existing <target>, the target being one of the gate\'s matches. On a match at 70% or more, new is refused unless the build extends or forks with a reason (10 characters or more), or Destiny or Jason exempt it with a written reason. When the gate\'s North Star counter-proposal says the build does not serve a top-3 lane, the WHY is required (why_required): why {north_star, problem, alternative_rejected}, each 5 characters or more, or the same three labelled lines in reason. exploration: true marks an experiment judged on its upside: it needs upside and the WHY, is not refused over a strong match, casts no vote against the match, and is counted on its own track (Jason\'s 5 to 10%). SOP 5e8ecd30: when the WHY is asked or the build is exploration, the WHY must name a revenue path (early vFarm signups, 971 calls or a named pilot) and asset_plan {pieces, lanes, used_in} is required (or the same labelled lines in reason); refused as revenue_path_required or asset_plan_required. A refusal is kept on the gate (attempts) and accepts nothing. dry_run checks and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      gate_id: { type: 'string' },
      choice: { type: 'string', enum: ['new', 'extend', 'fork', 'use_existing'] },
      target: { type: 'string', description: 'The match id it builds on (extend, fork, use_existing).' },
      reason: { type: 'string', description: 'The justification. Required for extend and fork, and for an exemption.' },
      why: {
        type: 'object',
        description: 'Jason\'s WHY, three parts, required when the build does not follow North Star\'s counter-proposal and for an exploration build.',
        properties: {
          north_star: { type: 'string', description: 'The North Star dimension it serves.' },
          problem: { type: 'string', description: 'The problem it solves.' },
          alternative_rejected: { type: 'string', description: 'The alternative considered and why it was rejected.' },
        },
        additionalProperties: false,
      },
      exploration: { type: 'boolean', description: 'An experiment, judged on its upside, on its own track.' },
      upside: { type: 'string', description: 'With exploration: what it could unlock if it works (10 characters or more).' },
      asset_plan: {
        type: 'object',
        additionalProperties: false,
        description: 'SOP 5e8ecd30: the reusable-asset plan, required off the top-3 lanes and for exploration.',
        properties: { pieces: { type: 'integer', description: 'How many reusable pieces.' }, lanes: { type: 'array', items: { type: 'string' }, description: 'The lanes they serve.' }, used_in: { type: 'string', description: 'Where each piece will be used (10 characters or more).' } },
      },
      route: { type: 'string', description: 'The debrief route: the n8n workflow, tool or code path this build uses or proposes (e.g. "n8n workflow lON0a0xdXze2GaxK", "dashboard tool update_record", "bha_cst PR on engine/src/...").' },
      outside_sources: { type: 'array', items: { type: 'string' }, description: 'The debrief\'s outside sources: each outside or public source read for this build (an outside digest item, a web page, a vendor doc, an RSS feed). An empty list says none was read.' },
      requester_user_id: { type: 'string', description: 'Slack id of who chose.' },
      dry_run: { type: 'boolean' },
    },
    required: ['gate_id', 'choice', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Log the choice on a build gate' },
  handler: async (args, deps) => {
    const requester = sv(args.requester_user_id, 40) || null;
    const dry = args.dry_run === true;
    return gateCall('choose_build_path', args, deps, requester, dry, () => buildGate.choose({ gate_id: sv(args.gate_id, 40), choice: sv(args.choice, 20), target: sv(args.target, 80) || null, reason: sv(args.reason, 2000) || null, why: args.why, exploration: args.exploration === true, upside: sv(args.upside, 1000) || null, asset_plan: args.asset_plan, route: sv(args.route, 600) || null, outside_sources: args.outside_sources, by: requester ?? '', dry_run: dry }));
  },
};

export const recordBuildOutcome: ToolDefinition = {
  name: 'record_build_outcome',
  description:
    'The used / not used answer on a gate\'s recommendation, after the build: used true ("I used this recommendation") or false with its reason ("I did not use it, because ..."). Required for a build in Jason\'s mandatory scope before it is done or marked production. From 6 Dec 2026 an in-scope gate also needs its debrief first: route (the n8n workflow, tool or code path) and outside_sources (a list, [] when none was read), passed here or on start_build / choose_build_path; refused as debrief_required otherwise. Each answer is a trust vote on what was recommended. An agent records it only from that person\'s own message sent after the choice, with a rating only if they wrote one: never answer for them. interaction_id links the gate to its Genie Builder record. dry_run checks and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      gate_id: { type: 'string' },
      used: { type: 'boolean' },
      reason: { type: 'string', description: 'outcome_reason: why. Required (10 characters or more) when used is false.' },
      not_used_category: { type: 'string', enum: ['missing_tool', 'trust', 'too_slow', 'ux', 'not_applicable', 'other'], description: 'With used false: what kind of reason.' },
      builder_decision: { type: 'string', enum: ['accepted', 'modified', 'rejected'], description: 'What the builder did with the plan.' },
      usefulness_rating: { type: 'integer', minimum: 1, maximum: 5, description: 'How useful the recommendation was, 1 to 5.' },
      interaction_id: { type: 'string' },
      route: { type: 'string', description: 'The debrief route: the n8n workflow, tool or code path this build uses or proposes (e.g. "n8n workflow lON0a0xdXze2GaxK", "dashboard tool update_record", "bha_cst PR on engine/src/...").' },
      outside_sources: { type: 'array', items: { type: 'string' }, description: 'The debrief\'s outside sources: each outside or public source read for this build (an outside digest item, a web page, a vendor doc, an RSS feed). An empty list says none was read.' },
      requester_user_id: { type: 'string' },
      dry_run: { type: 'boolean' },
    },
    required: ['gate_id', 'used', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false, title: 'Record used / not used on a build gate' },
  handler: async (args, deps) => {
    const requester = sv(args.requester_user_id, 40) || null;
    const dry = args.dry_run === true;
    return gateCall('record_build_outcome', args, deps, requester, dry, () => buildGate.outcome({ gate_id: sv(args.gate_id, 40), used: args.used, reason: sv(args.reason, 2000) || null, not_used_category: args.not_used_category, builder_decision: args.builder_decision, usefulness_rating: args.usefulness_rating, route: sv(args.route, 600) || null, outside_sources: args.outside_sources, by: requester ?? '', interaction_id: sv(args.interaction_id, 80) || null, dry_run: dry }));
  },
};

export const rerunBuilderTrail: ToolDefinition = {
  name: 'rerun_builder_trail',
  description:
    'Run the Builder trail check again over every Codex log from 1 Dec 2026 (or since), with the Phase 1 rules: PCB and hardware work and P1 infra loops count as serious builds, a start-a-build gate counts as a trail, and in Jason\'s mandatory scope a missing trail is a violation. Stores the result on each log as Builder Trail (a check result; it never changes pay). Destiny or Jason, not on an agent token. dry_run computes and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: { since: { type: 'string', description: 'ISO date; default 2026-12-01.' }, requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' } },
    required: ['requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Re-run the Builder trail check over Codex logs' },
  handler: async (args, deps) => {
    const requester = sv(args.requester_user_id, 40) || null;
    const dry = args.dry_run === true;
    if (deps.agent) return { ok: false, reason: 'agent_not_permitted', message: `An agent (${deps.agent}) may not re-run the trail check: Destiny or Jason does.` };
    if (!requester || !ADMIN_IDS.includes(requester)) return { ok: false, reason: 'not_permitted', message: 'Only Destiny or Jason can re-run the Builder trail check.' };
    return gateCall('rerun_builder_trail', args, deps, requester, dry, async () => ({ ok: true, ...(await builderTrail.rerun({ since: sv(args.since, 30) || undefined, dry_run: dry })) }));
  },
};

export const GENIE_BUILDER_READ_TOOLS: ToolDefinition[] = [readGenieBuilder];
const items = (properties: Record<string, unknown>, description: string) => ({ type: 'array', description, items: { type: 'object', properties, required: Object.keys(properties).filter((k) => k !== 'note') } });
const text = { type: 'string' };

export const writeBuildDebrief: ToolDefinition = {
  name: 'write_build_debrief',
  description:
    'Store the debrief of a build on its start_build gate, and the same text as an evidence record (EV-), linked by proposal_ref. Required on every P1 build (Stage 1, safety, charge path, front door, PY34): without it the gate cannot be answered or marked production. Write it after start_build and before the work. Name only sources you read, with the time you read them (read_at on the answer); an empty list says there were none. Mark each automation node LIVE only when a record shows it running, else HYPOTHETICAL. Every caveat and open question has an owner. An incomplete debrief stores nothing and is refused with every missing field named. A changed debrief replaces the old one as a new version. The builder answers later with record_build_outcome (used, reason, usefulness_rating): never fill that answer in for them. dry_run checks and writes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      gate_id: { type: 'string', description: 'BG-... from start_build.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person whose build it is.' },
      proposal_ref: { type: 'string', description: 'Only when the gate has none: "<proposal id>:<loop id>", e.g. GENIE-DEBRIEF-001:LOOP-1796999749131-8KZ0.' },
      debrief: {
        type: 'object',
        properties: {
          request: { type: 'object', properties: { asker: text, lane: text, thread: text }, required: ['asker', 'lane', 'thread'] },
          internal_sources_used: items({ id: text, read_at: text, used_for: text }, 'Codex, SOPs, loops, EVs and dashboard reads. At least one.'),
          external_sources_used: items({ id: text, read_at: text, used_for: text }, 'Web, vendor docs, digests. [] when none was read.'),
          options: items({ option: text, summary: text, reason: text }, 'At least two, e.g. A, B and park, each with why it was or was not picked.'),
          reuse_check: { type: 'string', description: 'What the reuse check found and what was done with it.' },
          sop_gates: items({ sop: text, status: { type: 'string', enum: ['satisfied', 'pending', 'violated', 'missing', 'not_applicable'] }, note: text }, 'Each SOP that applies. pending: this build will meet it once it is live, and the note says what is left. missing: no SOP is on record for it.'),
          plan: items({ step: text, role: text, window: text }, 'Steps, each with its role and time window.'),
          automation_plan: items({ node: text, status: { type: 'string', enum: ['LIVE', 'HYPOTHETICAL'] }, detail: text }, 'Every automation node.'),
          proof_path: { type: 'object', properties: { evidence: text, proof_type: { type: 'string', enum: ['test_forced', 'live_natural'] }, run_time: text, pass: text, fail: text }, required: ['evidence', 'proof_type', 'run_time', 'pass', 'fail'] },
          build_platform_choice: { type: 'object', properties: { chosen: { type: 'string', enum: [...debrief.RULE.platforms] }, why: text, alternates: items({ platform: text, why_not: text }, 'At least one.'), gates_applied: { type: 'array', items: text }, reversibility: text }, required: ['chosen', 'why', 'alternates', 'gates_applied', 'reversibility'] },
          caveats: items({ text, owner: text }, '[] when none.'),
          open_questions: items({ text, owner: text }, '[] when none.'),
          autonomy_level: { type: 'string', description: 'Left out, the current level (L0) is written. A debrief cannot raise it.' },
          recommendation: { type: 'object', properties: { verdict: { type: 'string', enum: ['APPROVE', 'REJECT', 'DEFER'] }, because: text }, required: ['verdict', 'because'] },
        },
        required: ['request', 'internal_sources_used', 'external_sources_used', 'options', 'reuse_check', 'sop_gates', 'plan', 'automation_plan', 'proof_path', 'build_platform_choice', 'caveats', 'open_questions', 'recommendation'],
      },
      dry_run: { type: 'boolean' },
    },
    required: ['gate_id', 'requester_user_id', 'debrief'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Store a build debrief' },
  handler: async (args, deps) => {
    const by = sv(args.requester_user_id, 40);
    const dry = args.dry_run === true;
    return gateCall('write_build_debrief', args, deps, by || null, dry, () => debrief.write({ gate_id: sv(args.gate_id, 40), debrief: args.debrief, by, proposal_ref: sv(args.proposal_ref, 80) || null, via: 'mcp:write_build_debrief', dry_run: dry }, buildGate.proposalTags));
  },
};

/** The Self-Improvement Twin's task goes in through create_record, so it is guarded and audited like any other. */
export const openImprovementTask: debrief.OpenTask = async (fields) => {
  const create = WRITE_TOOLS.find((t) => t.name === 'create_record')!;
  const r = (await create.handler({ kind: 'lane_backlog', fields, requester_user_id: 'U0AEW3TBYH1', confirmed_new: true }, { access: 'write' } as never)) as { ok?: boolean; natural_id?: string | null; message?: string };
  const id = r.natural_id ?? null;
  return { ok: r.ok === true && Boolean(id), id, message: String(r.message ?? '') };
};

export const scanBuildDebriefs: ToolDefinition = {
  name: 'scan_build_debriefs',
  description: 'The Self-Improvement Twin\'s read of build debriefs over the last 7 days: how many gates, which P1 builds have no debrief, and which faults repeated (3 times, or twice for one SOP gap). dry_run (the default) only says what it would open. With dry_run false it opens a SELF_IMPROVEMENT backlog task per repeated fault, at most 3 a week and never the same fault twice in 30 days; the engine does this itself each weekday from 08:00 UTC.',
  inputSchema: { type: 'object', properties: { requester_user_id: { type: 'string' }, dry_run: { type: 'boolean' } }, additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Scan build debriefs' },
  handler: async (args, deps) => {
    const dry = args.dry_run !== false;
    return gateCall('scan_build_debriefs', args, deps, sv(args.requester_user_id, 40) || null, dry, () => debrief.scan({ open: openImprovementTask, dry_run: dry }));
  },
};

export const GENIE_BUILDER_WRITE_TOOLS: ToolDefinition[] = [recordGenieBuild, startBuild, chooseBuildPath, writeBuildDebrief, scanBuildDebriefs, recordBuildOutcome, rerunBuilderTrail];
