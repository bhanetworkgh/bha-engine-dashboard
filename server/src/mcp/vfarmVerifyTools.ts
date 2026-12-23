/**
 * `verify_vfarm_deploy` (23 Dec 2026, Destiny — LOOP-1797861489159-3ACF). The rule and the reads are ../vfarmVerify.ts.
 * Write connection, in Bays' and so Genie's scope: it changes nothing in vFarm or GitHub, and its writes are one audit
 * line (engine_mcp_writes, kind vfarm_verify) and one evidence record, saved only when both legs were read.
 */
import * as ev from '../evidence';
import * as vv from '../vfarmVerify';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const str = (a: Record<string, unknown>, k: string): string => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');

export const verifyVfarmDeploy: ToolDefinition = {
  name: 'verify_vfarm_deploy',
  description: `Check one vFarm deploy independently, in one audited call, and store the result as evidence. Give sha (the merge commit on develop, short or full, never a PR number) and farm_id (a farm code such as v-farm, or its uuid). Leg A reads the GitHub Actions job steps for that commit. Leg B runs vFarm's own stats check now: when sensor_stats_daily was last updated, missing days in the last 30, and the 30-day and 90-day stats call for each sensor with its status and latency (rack1_ph, drain_pump_01 and led_light_01 unless sensors names up to 10 others), then reads the run back. verification is verified only when both legs were read and passed; failed when both were read and something did not pass; builder_verified when a leg could not be read, with unread_legs naming it: never call that verified. Quote says. When both legs were read the whole result is saved as one EV record (evidence_id, proof type live_natural) with the run id, the time and the audit id; otherwise nothing is saved. commit_matches false in Leg B is normal: vFarm runs a later build, and running_build says whether that build contains the commit. One run per farm per minute (rate_limited: wait a minute). loop_id files the record on a loop. dry_run reads Leg A only, runs nothing on vFarm and saves nothing. requester_user_id is the Slack id of the person asking. It changes no loop and no pay.`,
  inputSchema: {
    type: 'object',
    properties: {
      sha: { type: 'string', description: 'The deploy commit, 7 to 40 hex characters, e.g. 0d6f3197.' },
      farm_id: { type: 'string', description: 'Farm code or uuid, e.g. v-farm.' },
      sensors: { type: 'array', items: { type: 'string' }, description: 'Up to 10 sensor ids to sweep instead of the default three.' },
      loop_id: { type: 'string', description: 'The loop the evidence belongs to, LOOP-...' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking.' },
      dry_run: { type: 'boolean' },
    },
    required: ['sha', 'farm_id', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Verify a vFarm deploy' },
  handler: async (args, deps) => {
    const requester = str(args, 'requester_user_id');
    const farm = str(args, 'farm_id');
    const loop = str(args, 'loop_id') || null;
    const asked = str(args, 'sha').toLowerCase();
    const sensors = Array.isArray(args.sensors) ? args.sensors.map((s) => String(s).trim()).filter(Boolean) : [];
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'verify_vfarm_deploy', args, access: deps.access, kind: 'vfarm_verify', requester: requester || null, dry_run: dry });
    const refuse = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}`, guard_result: { reason } });
      return { ok: false, reason, message: `${message} Nothing was checked.`, audit_id: audit };
    };
    try {
      if (!/^[UW][A-Z0-9]{6,}$/.test(requester)) return await refuse('requester_required', 'requester_user_id must be the Slack id of the person asking.');
      if (!/^[0-9a-f]{7,40}$/.test(asked)) return await refuse('bad_sha', 'sha is a commit, 7 to 40 hex characters, not a PR number.');
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(farm)) return await refuse('bad_farm', 'farm_id is a farm code or uuid.');
      if (sensors.length > 10 || !sensors.every((s) => /^[A-Za-z0-9_.:-]{1,64}$/.test(s))) return await refuse('bad_sensors', 'sensors is up to 10 sensor ids.');
      if (loop && !/^LOOP-\d{10,}-[A-Z0-9]{4}$/.test(loop)) return await refuse('bad_loop_id', 'loop_id is LOOP-<ms>-<4>.');

      const full = await vv.fullSha(asked);
      if (!full.ok) return await refuse(full.reason, `The commit could not be read from GitHub. ${full.message}`);
      const checked_at = new Date().toISOString();
      const a = await vv.readLegA(full.sha);
      if (dry) {
        await auditClose(audit, { outcome: 'dry_run', detail: a.readable ? a.says : a.message });
        return { ok: true, dry_run: true, commit: full.sha, key_configured: !!process.env[vv.KEY_VAR]?.trim(), leg_a: a, message: 'Dry run: Leg A was read. Leg B was not run and nothing was saved.', audit_id: audit };
      }
      const b = await vv.readLegB({ sha: full.sha, farm, sensors, on_behalf_of: requester });
      const build = b.readable ? await vv.runningBuild(full.sha, b.run.running_sha) : null;
      const c = vv.combine(a, b, build);
      const result = {
        schema: 'bha.vfarm_deploy_check.v1', ...c, commit: full.sha, farm_id: farm, checked_at, audit_id: audit,
        run_id: b.readable ? String(b.run.run_id) : null, running_build: build, leg_a: a, leg_b: b,
      };
      if (c.unread_legs.length) {
        await auditClose(audit, { outcome: 'failed', detail: c.says, natural_id: result.run_id, guard_result: { verification: c.verification, unread_legs: c.unread_legs } });
        return { ok: false, reason: 'leg_unread', evidence_id: null, message: 'No evidence was saved, because a leg could not be read.', ...result };
      }
      let saved: Awaited<ReturnType<typeof ev.save>>;
      try {
        saved = await ev.save({
          name: `vfarm-deploy-check-${full.sha.slice(0, 8)}-${audit}`,
          title: `vFarm deploy check: ${full.sha.slice(0, 8)} on ${farm}, ${c.verification}`,
          proves: `The dashboard itself read the CI job steps for commit ${full.sha.slice(0, 8)} and ran vFarm's stats check on ${farm} at ${checked_at}. Result: ${c.verification}.`,
          loop_id: loop, author_id: requester, requester_user_id: requester, written_at: checked_at, proof_type: 'live_natural',
          notes: `Written by verify_vfarm_deploy, audit ${audit}, vFarm run ${result.run_id}. The author is the person who asked for the run.`,
          text: JSON.stringify(result, null, 2), file_name: `vfarm-deploy-check-${full.sha.slice(0, 8)}-${audit}.json`,
        }, { via: deps.agent ? `mcp:${deps.agent}` : `mcp:${deps.access}` });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await auditClose(audit, { outcome: 'failed', detail: `${c.verification}, but the evidence was not saved: ${message}`, natural_id: result.run_id });
        return { ok: false, reason: e instanceof ev.EvidenceError ? e.reason : 'evidence_not_saved', raise: true, evidence_id: null, message: `The check ran but its evidence was not saved: ${message}`, ...result };
      }
      const id = saved.record.evidence_id;
      const answer = { ok: true, evidence_id: id, evidence_url: saved.url, ...result };
      // The evidence is held by now, so a slow audit close is said as a warning, never as a failed check.
      try {
        await auditClose(audit, { outcome: 'created', detail: `${c.verification}: ${c.says}`, natural_id: id, after: { evidence_id: id, verification: c.verification, run_id: result.run_id, commit: full.sha, farm_id: farm } });
      } catch (e) {
        return { ...answer, warning: `The evidence was saved. Closing its audit line failed: ${e instanceof Error ? e.message : String(e)}` };
      }
      return answer;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, reason: 'error', raise: true, message, audit_id: audit };
    }
  },
};

export const VFARM_VERIFY_WRITE_TOOLS: ToolDefinition[] = [verifyVfarmDeploy];
