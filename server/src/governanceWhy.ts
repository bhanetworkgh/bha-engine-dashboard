/**
 * A reason before approval for P1, governance and VFARM_HARDWARE changes (19 Dec 2026, Destiny — Jason in the
 * Jegan liveness thread, C0A90TS44T1 1793394257.722039: two GAP approvals of the PR #170 merge went straight to the
 * "useful / partly useful" prompt with no rationale box; loop LOOP-1797623981983-3H8B).
 *
 * `requires_why` used to be set only when the dashboard's protected-record preview held a call, so a GitHub, Render
 * or n8n change on a Pilot 1 or hardware build never asked for a reason. This is the second way a request is held for
 * a why. Pure: no database, no network. The words are Jason's own: P1, Pilot 1, VFARM_HARDWARE, governance.
 */
export type WhyHold = { held_because: string; kinds: string[] };

const KINDS: Array<[string, RegExp]> = [
  ['p1', /\bP1(\.\d)?\b|\bpilot[\s_-]*1\b|\bstage[\s_-]*1\b|\bBLOCKS_PILOT_1\b/i],
  ['vfarm_hardware', /\bVFARM_HARDWARE\b|\bbhavfarm\b|\bvfarm-edge\b|\bNFT rack\b|\bcad_revision\b|\bburn[\s_-]?in\b/i],
  ['governance', /\bgovernance\b|\bcharge[\s_-]?gate\b|\bCHARGE_GATE_OPEN\b|\bSTAGE1_PASSED\b|\bacceptance (pass|gate)\b/i],
];

/** Read from the call and its summary only, never the ask: 24 Dec 2026, Jason (spec 8f363082): pilot, consent and pricing actions. */
const ACTION_KINDS: Array<[string, RegExp]> = [
  ['pilot', /\bpilot\b|\bPSTREAM-|\bVFBUYER-|\bclient 2\b/i],
  ['consent', /\bconsent\b/i],
  ['pricing', /\bpric(e|es|ed|ing)\b|\boffer_approval\b/i],
];
const NAMES: Record<string, string> = { p1: 'Pilot 1', vfarm_hardware: 'VFARM_HARDWARE', governance: 'governance', pilot: 'pilot', consent: 'consent', pricing: 'pricing' };

/** Does this request touch Pilot 1, a governance gate or VFARM_HARDWARE work? Reads the ask, the change and the call. */
export function governanceWhy(input: { goal?: string; summary?: string; args?: unknown; tool?: string; gate?: { in_scope?: unknown; scope_why?: unknown } | null; build_lanes?: Array<{ lane?: string }> | null }): WhyHold | null {
  let args = '';
  try { args = JSON.stringify(input.args ?? {}).slice(0, 20000); } catch { args = ''; }
  const text = [input.goal, input.summary, input.tool, args, typeof input.gate?.scope_why === 'string' ? input.gate.scope_why : ''].filter(Boolean).join('\n');
  const kinds = KINDS.filter(([, re]) => re.test(text)).map(([k]) => k);
  const call = [input.summary, input.tool, args].filter(Boolean).join('\n');
  for (const [k, re] of ACTION_KINDS) if (re.test(call) && !(k === 'pilot' && kinds.includes('p1'))) kinds.push(k);
  if ((input.build_lanes ?? []).some((l) => l.lane === 'VFARM_HARDWARE') && !kinds.includes('vfarm_hardware')) kinds.push('vfarm_hardware');
  if (!kinds.length) return null;
  const names = kinds.map((k) => NAMES[k]).join(', ');
  return { held_because: `${names} change: approving it needs an explicit reason on the record.`, kinds };
}
