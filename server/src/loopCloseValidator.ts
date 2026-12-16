/**
 * Loop-close validator for closes that cite a PR, EV records and/or source loops.
 * Doctrine: SOP -- Loop close doctrine (id feff61e9-45f2-406d-a3eb-84e5457a522b).
 * Refusal is the default. Only structural proofs can auto-approve. Pure: no I/O; the caller supplies the reads.
 */

export type ProofType = 'live_natural' | 'test_forced';

export interface PrFact { id: string; merged: boolean; headSha?: string; mergeSha?: string }
export interface EvFact { id: string; proofType?: string; sha256Stated?: string; sha256Computed?: string }
export interface LoopFact { id: string; status?: string }

export interface CloseClaim {
  loopId: string;
  prId?: string;
  commit?: string;
  evIds: string[];
  sourceLoopIds: string[];
  narrative?: Record<string, string>;
}

export interface Reads {
  pr?: PrFact | null;
  evs: Record<string, EvFact | null>;
  loops: Record<string, LoopFact | null>;
  closingLoop?: LoopFact | null;
}

export type Verdict =
  | { action: 'auto_approve'; warnings: string[] }
  | { action: 'refuse_escalate'; structural: string[]; warnings: string[] };

export function validateClose(claim: CloseClaim, reads: Reads): Verdict {
  const structural: string[] = [];
  const warnings: string[] = [];

  // Intent guard: wrong-loop close. Only the loop named by the claim may close.
  if (reads.closingLoop && reads.closingLoop.id !== claim.loopId) {
    structural.push(`wrong loop: claim ${claim.loopId}, record ${reads.closingLoop.id}`);
  }

  if (claim.prId) {
    const pr = reads.pr;
    if (!pr) structural.push(`PR ${claim.prId}: unreadable (unknown, refuse)`);
    else {
      if (!pr.merged) structural.push(`PR ${claim.prId}: not merged`);
      if (claim.commit && pr.headSha && claim.commit !== pr.headSha && claim.commit !== pr.mergeSha)
        structural.push(`commit ${claim.commit} is neither head nor merge commit of PR ${claim.prId}`);
    }
  }

  for (const id of claim.evIds) {
    const ev = reads.evs[id];
    if (!ev) { structural.push(`EV ${id}: missing or unreadable`); continue; }
    if (ev.proofType !== 'live_natural' && ev.proofType !== 'test_forced')
      structural.push(`EV ${id}: proof_type ${ev.proofType ?? 'absent'} is not live_natural or test_forced`);
    if (ev.sha256Stated) {
      if (!ev.sha256Computed) structural.push(`EV ${id}: sha256 stated but not recomputed (unknown, refuse)`);
      else if (ev.sha256Computed.toLowerCase() !== ev.sha256Stated.toLowerCase())
        structural.push(`EV ${id}: sha256 mismatch`);
    }
  }

  for (const id of claim.sourceLoopIds) {
    const l = reads.loops[id];
    if (!l) structural.push(`source loop ${id}: missing or unreadable`);
    else if (l.status !== 'Closed') structural.push(`source loop ${id}: status ${l.status ?? 'unknown'}, not Closed`);
  }

  // Narrative checks are optional: a mismatch warns only.
  for (const [k, v] of Object.entries(claim.narrative ?? {})) {
    if (v === 'mismatch') warnings.push(`narrative ${k} differs (textual, does not change closure truth)`);
  }

  return structural.length
    ? { action: 'refuse_escalate', structural, warnings }
    : { action: 'auto_approve', warnings };
}

/* ---------------------------------------------------------------- claim extraction (pure) */

const PR_URL = /github\.com\/bhanetworkgh\/([A-Za-z0-9._-]+)\/pull\/(\d+)/i;
const EV_ID = /\bEV-\d{6,}-[A-Z0-9]{3,6}\b/g;
const LOOP_ID = /\bLOOP-\d+-[A-Z0-9]{4}\b/g;

export interface ParsedClaim { claim: CloseClaim; repo?: string; prNumber?: string }

/**
 * Reads a close's own text (why, evidence, assumptions) into a claim. Only things a machine can check are
 * taken: a full PR link (repo and number), EV ids and LOOP ids other than the closing loop. A bare "PR 90"
 * names no repository, so it is not a structural reference and is left to the intent check.
 */
export function claimFromText(loopId: string, text: string): ParsedClaim {
  const pr = PR_URL.exec(text);
  const evIds = [...new Set(text.match(EV_ID) ?? [])];
  const sourceLoopIds = [...new Set(text.match(LOOP_ID) ?? [])].filter((l) => l !== loopId);
  return {
    claim: { loopId, prId: pr ? pr[2] : undefined, evIds, sourceLoopIds },
    repo: pr ? pr[1] : undefined,
    prNumber: pr ? pr[2] : undefined,
  };
}

/** A claim carries enough structure to be judged only when it names at least one PR or EV record. */
export const hasStructure = (c: CloseClaim): boolean => !!c.prId || c.evIds.length > 0;
