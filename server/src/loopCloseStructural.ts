/**
 * The loop-close validator's I/O half (16 Dec 2026, Destiny; Jason in C0BN30RU3UK 1797426327.400399, SOP feff61e9).
 * `loopCloseValidator.ts` is pure; this reads what it needs (the PR from GitHub, the EV records and source loops
 * from this database) and asks it. It is used by the intent check: a close whose PR, EV records and source loops
 * all line up is not held up by a model reading the narrative. Anything it cannot prove is not approved here and
 * goes on to the intent check as before. It never writes.
 */
import { query } from './db';
import * as serviceReads from './serviceReads';
import { claimFromText, hasStructure, validateClose, type Reads, type Verdict } from './loopCloseValidator';

type Args = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The text of a close, wherever the call carries it. */
export function closeText(args: Args): string {
  const f = (args.fields && typeof args.fields === 'object' ? args.fields : {}) as Args;
  return [args.why, args.evidence, args.assumptions, args.reason, f['Close Why'], f['Close Evidence'], f['Close Assumptions']].map(str).join('\n');
}

/** Whether a call closes a loop: update_record with Status Closed, or archive_record. */
export function closesLoop(tool: string, args: Args): boolean {
  if (args.kind !== 'loops') return false;
  if (tool === 'archive_record') return true;
  const f = (args.fields && typeof args.fields === 'object' ? args.fields : {}) as Args;
  return tool === 'update_record' && /^closed$/i.test(str(f.Status));
}

async function readPr(repo: string, n: string): Promise<{ id: string; merged: boolean } | null> {
  const r = await serviceReads.read('github', `/repos/${serviceReads.GITHUB_ORG}/${repo}/pulls/${n}`);
  if (r.ok !== true) return null;
  const text = str(r.text);
  try {
    const j = JSON.parse(text) as { merged?: boolean };
    if (typeof j.merged === 'boolean') return { id: n, merged: j.merged };
  } catch { /* a long answer is cut: fall back to the one field */ }
  const m = /"merged"\s*:\s*(true|false)/.exec(text);
  return m ? { id: n, merged: m[1] === 'true' } : null;
}

/** The verdict for a close call, or null when the call is not a close or names no PR or EV to judge. */
export async function structuralVerdict(tool: string, args: Args): Promise<Verdict | null> {
  if (!closesLoop(tool, args)) return null;
  const loopId = str(args.natural_id) || str(args.loop_id);
  if (!loopId) return null;
  const { claim, repo, prNumber } = claimFromText(loopId, closeText(args));
  if (!hasStructure(claim)) return null;
  try {
    const reads: Reads = { evs: {}, loops: {}, pr: null, closingLoop: { id: loopId } };
    const closing = await query<{ natural_id: string }>(`SELECT natural_id FROM engine_loops WHERE natural_id = $1 LIMIT 1`, [loopId]);
    reads.closingLoop = closing.rows[0] ? { id: closing.rows[0].natural_id } : { id: '(not held)' };
    if (repo && prNumber) reads.pr = await readPr(repo, prNumber);
    if (claim.evIds.length) {
      const r = await query<{ evidence_id: string; proof_type: string | null; test: boolean }>(
        `SELECT evidence_id, proof_type, test FROM engine_evidence WHERE evidence_id = ANY($1)`, [claim.evIds]);
      for (const row of r.rows) if (!row.test) reads.evs[row.evidence_id] = { id: row.evidence_id, proofType: row.proof_type ?? undefined };
    }
    if (claim.sourceLoopIds.length) {
      const r = await query<{ natural_id: string; status: string | null }>(
        `SELECT DISTINCT ON (natural_id) natural_id, fields->>'Status' AS status FROM engine_loops WHERE natural_id = ANY($1) ORDER BY natural_id, updated_at DESC`, [claim.sourceLoopIds]);
      for (const row of r.rows) reads.loops[row.natural_id] = { id: row.natural_id, status: row.status ?? undefined };
    }
    return validateClose(claim, reads);
  } catch (e) {
    console.error(`[loop-close] structural read failed, leaving it to the intent check: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
