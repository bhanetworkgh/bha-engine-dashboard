/** The Genie Builder daily harness over MCP (25 Dec 2026, LOOP-1798200448193-2DRC). Rules: ../builderHarness.ts. */
import * as harness from '../builderHarness';
import * as gb from '../gbChecks';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export const readBuilderHarness: ToolDefinition = {
  name: 'read_builder_harness',
  description:
    'The Genie Builder daily harness: once a day six fixed P1 scenarios are asked of the real Genie, which can change nothing while it answers, and graded PASS or FAIL by code against the live records. Newest runs first, each with scenarios run, passes, fails, ones that could not be graded (ERROR, never a fault of Genie\'s) and the Self-Improvement loops opened or updated. run_id returns one run whole: each answer, every check with what was found and the fix, and the changes Genie tried. governance holds the newest GB-1 to GB-5 runs, graded by code each day: the ladder guards and what is still missing before L0 can move, the L0 lock\'s refusal (test_forced), the SOP wording, the seven P1 blockers, and Monitoring Twin correctness (GB-5: C1 pH hold, C2 stage, C3 soil band, C4 uptime, C5 biased sensors labelled, C6 failed reading never shown ok). Read only.',
  inputSchema: { type: 'object', properties: { run_id: { type: 'string', description: 'BHR-...: one run whole.' }, limit: { type: 'number', description: 'Runs to return. Default 7, at most 60.' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read the Genie Builder daily harness' },
  handler: async (args) => ({ ...(await harness.read({ run_id: s(args.run_id) || undefined, limit: Number(args.limit) || undefined })), ...(s(args.run_id) ? {} : { governance: await gb.read(Math.min(Math.max(Math.floor(Number(args.limit) || 3), 1), 14)) }) }),
};

export const runBuilderHarness: ToolDefinition = {
  name: 'run_builder_harness',
  description:
    'Run the Genie Builder daily harness now, beside the daily run: the five core scenarios, or one with scenario (stage1, cab02_safety, charge_gate, front_door, text_stop_start). Media is marked only by the scheduled daily run, so a run by hand leaves it out and scenario media is refused (its dry_run still works). It answers at once with a run_id and works in the background for several minutes; read it with read_builder_harness. A FAIL opens or updates its Self-Improvement loop, as the daily run does. dry_run shows the questions and whether each still fits the records, and asks Genie nothing. Each scenario is a paid Genie ask. scenario governance runs GB-1 to GB-5 instead, at once, asks Genie\'s model nothing, writes a failure on its loop, and answers with the results. Destiny or Jason only.',
  inputSchema: { type: 'object', properties: { requester_user_id: { type: 'string' }, scenario: { type: 'string', enum: [...harness.SCENARIOS.map((x) => x.id), 'governance'] }, dry_run: { type: 'boolean' } }, required: ['requester_user_id'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Run the Genie Builder harness' },
  handler: async (args, deps) => {
    const by = s(args.requester_user_id).toUpperCase();
    const only = s(args.scenario) || null;
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'run_builder_harness', args, access: deps.access, kind: 'builder_harness', requester: by || null, dry_run: dry });
    const refuse = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: reason });
      return { ok: false, reason, message, audit_id: audit };
    };
    if (deps.agent) return refuse('person_only', 'A person starts a run through the dashboard connection. The daily run needs nobody.');
    if (!['U0AEW3TBYH1', 'U0A9V97949F'].includes(by)) return refuse('not_permitted', 'Only Destiny or Jason can start a run.');
    if (only === 'governance') {
      if (dry) {
        const r = await gb.runAll();
        await auditClose(audit, { outcome: 'dry_run' });
        return { ok: true, dry_run: true, checks: r.checks, ladder: r.ladder, audit_id: audit };
      }
      const r = await gb.run('manual');
      await auditClose(audit, { outcome: 'applied', natural_id: String(r?.run_id ?? ''), detail: JSON.stringify(r?.results ?? {}) });
      return { ...r, audit_id: audit };
    }
    if (only && !harness.SCENARIOS.some((x) => x.id === only)) return refuse('unknown_scenario', `scenario is one of ${harness.SCENARIOS.map((x) => x.id).join(', ')}.`);
    if (dry) {
      const facts = await harness.readFacts();
      await auditClose(audit, { outcome: 'dry_run' });
      return { ok: true, dry_run: true, scenarios: harness.SCENARIOS.filter((x) => !only || x.id === only).map((x) => ({ id: x.id, title: x.title, rests_on: x.rests_on, question: x.question, cannot_be_graded_now: x.stale(facts) })), audit_id: audit };
    }
    const held = only ? harness.cannotMark(harness.SCENARIOS.find((x) => x.id === only)!, 'manual', new Date()) : null;
    if (held) return refuse('scheduled_only', held);
    const id = await harness.claim('manual', new Date(), by);
    if (!id) return refuse('already_running', 'A run is already going. Read it with read_builder_harness.');
    void harness.execute(id, only).catch((e) => console.error(`[builder-harness] ${id} failed: ${e instanceof Error ? e.message : String(e)}`));
    await auditClose(audit, { outcome: 'started', natural_id: id });
    return { ok: true, run_id: id, status: 'running', message: 'Started. Read it with read_builder_harness in a few minutes.', audit_id: audit };
  },
};

export const BUILDER_HARNESS_READ_TOOLS: ToolDefinition[] = [readBuilderHarness];
export const BUILDER_HARNESS_WRITE_TOOLS: ToolDefinition[] = [runBuilderHarness];
