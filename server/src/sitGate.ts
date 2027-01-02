/**
 * SIT-SELF-003 (2 Jan 2027, Destiny; LOOP-1796547660588-094C, contract SOP cfa87020): the start_build gate for
 * Self-Improvement Twin proposals. Before a gate is opened for a SIT-SELF proposal_ref: every evidence id resolves on
 * the dashboard, the done test is a command or a fixture path, the target record exists, and the executor differs
 * from the lane owner unless a note says why. A failure names the failed items; no gate and no loop is created.
 * `judge` is pure. Test: npm run test:sit-self-003.
 */
import { LANE_OWNERS } from './writeGuards';

export interface Proposal {
  target_record_id?: string | null;
  evidence_ids?: unknown;
  done_test?: string | null;
  executor?: string | null;
  executor_note?: string | null;
}
export interface Failure { check: 'evidence' | 'done_test' | 'target_record' | 'executor'; item: string; reason: string }
/** Which of these ids the dashboard holds. */
export type Lookup = (ids: string[]) => Promise<Set<string>>;

const LANE_OWNER_NAMES = ['jason', 'jason bays'];
const s = (v: unknown, n = 300) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

const COMMAND = /^(npm|npx|node|pytest|python3?|sh|bash|make)\s+\S.*$/;
const FIXTURE = /^[\w.-]+(\/[\w.-]+)*\/[\w.-]+\.(cjs|mjs|js|ts|py|sh|json|sql)$/;
export function isCommandOrFixturePath(done: string): boolean {
  const d = done.trim().replace(/^`+|`+$/g, '');
  if (!d || d.includes('\n')) return false;
  return COMMAND.test(d) || (FIXTURE.test(d) && /(^|\/)(test|tests|fixtures)\//.test(d));
}

export function evidenceIds(v: unknown): string[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,;]+/) : [];
  return [...new Set(raw.map((x) => s(x, 80)).filter(Boolean))];
}

export function judge(p: Proposal | null | undefined, target: string, held: Set<string>): Failure[] {
  const out: Failure[] = [];
  const evidence = evidenceIds(p?.evidence_ids);
  if (!evidence.length) out.push({ check: 'evidence', item: 'evidence_ids', reason: 'No evidence id was given.' });
  for (const id of evidence) if (!held.has(id)) out.push({ check: 'evidence', item: id, reason: `${id} does not resolve on the dashboard.` });
  const done = s(p?.done_test);
  if (!done) out.push({ check: 'done_test', item: 'done_test', reason: 'No done test was given.' });
  else if (!isCommandOrFixturePath(done)) out.push({ check: 'done_test', item: done.slice(0, 120), reason: 'The done test is not a command (npm, node, pytest, python, sh, bash, make) or a path under test/, tests/ or fixtures/.' });
  if (!held.has(target)) out.push({ check: 'target_record', item: target, reason: `${target} is not a record the dashboard holds.` });
  const executor = s(p?.executor, 60);
  const isOwner = executor === LANE_OWNERS.SELF_IMPROVEMENT || LANE_OWNER_NAMES.includes(executor.toLowerCase());
  if (!executor) out.push({ check: 'executor', item: 'executor', reason: 'No executor was named.' });
  else if (isOwner && s(p?.executor_note).length < 10) out.push({ check: 'executor', item: executor, reason: 'The executor is the lane owner. Add executor_note saying why (10 characters or more).' });
  return out;
}

/** A caller whose tool list predates `proposal` sends it as JSON text. Read it, never drop it. */
export function asProposal(p: unknown): Proposal | null {
  let v = p;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return null; }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Proposal) : null;
}

/** The failures for one proposal, reading the ids it names. `loopId` is the loop in its proposal_ref. */
export async function check(raw: unknown, loopId: string, lookup: Lookup): Promise<Failure[]> {
  const p = asProposal(raw);
  const target = s(p?.target_record_id, 80) || loopId;
  const held = await lookup([...evidenceIds(p?.evidence_ids), target]);
  return judge(p, target, held);
}

export const message = (failures: Failure[]) =>
  `The proposal is not ready to build, so no gate and no loop was created. ${failures.map((f) => `${f.check}: ${f.reason}`).join(' ')}`;
