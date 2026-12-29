/**
 * Proof type on every close (5 Dec 2026, Destiny — Jason in DM D0AF0DG8ZPY 1796405808.603679: loops, watches and
 * Codex logs all carry the proof type and the proof on the record, not in Slack; Kavin and Jegan are watched on it
 * for 2 to 4 weeks, without penalty). Pure, so the guards, the weekly check and the review card read one rule.
 *
 *   proof type   test_forced or live_natural (SOP "Proof Type: Test Forced vs Live Natural"), the words in proofType.ts.
 *   proof        something another person can open: a link, or a record id (LOOP-, EV-, CODEX-, INC-, REP-, TASK-,
 *                DW-, a BHARAG id), or a commit sha.
 *
 * WATCHED are the builders Jason named. On an agent token (Genie, Bays) a close of a loop or watch they own is
 * refused without both; a person on the connector is told and not refused.
 */
export const WATCHED: Record<string, string> = { U0BNQGG020Y: 'Kavin', U0AF011R821: 'Jegan' };

export const PROOF_WORD = /\b(test_forced|live_natural|test[ -]forced|live[ -]natural)\b/i;
export const PROOF_RE =
  /https?:\/\/\S+|\b(?:LOOP|TASK|DW|INC|REP|CODEX|CAND|BP|EV)-[A-Z0-9.-]+\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{7,40}\b/i;

const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));

export function hasProofType(text: string | null | undefined): boolean {
  return PROOF_WORD.test(str(text));
}
export function hasProof(text: string | null | undefined): boolean {
  return PROOF_RE.test(str(text));
}

/** The proof type a Codex row carries, or null. Pure. */
export function codexProofType(f: Record<string, unknown>): string | null {
  for (const k of ['proof_type', 'Proof Type', 'Proof Type Answer']) {
    const v = str(f[k]).trim();
    if (v && PROOF_WORD.test(v)) return v;
  }
  return null;
}

/** Who a loop belongs to for this rule: its working builder, else its assignee. Pure. */
export function loopOwner(f: Record<string, unknown>): string {
  return str(f.working_builder).trim() || str(f['Assignee Slack User ID']).trim();
}

/**
 * A close of a watched builder's loop, or null when the rule does not apply or is met. `fields` is the write;
 * `extra` is text that travels with it (an archive reason). Pure.
 */
export function loopCloseGap(before: Record<string, unknown>, fields: Record<string, unknown>, extra = ''): string | null {
  const closing = str(fields.Status).toLowerCase() === 'closed' && str(before.Status).toLowerCase() !== 'closed';
  if (!closing) return null;
  const owner = loopOwner({ ...before, ...fields });
  const who = WATCHED[owner];
  if (!who) return null;
  const write = `${str(fields)} ${extra}`;
  const typed = hasProofType(write) || hasProofType(str(before.proof_type)) || hasProofType(str(before['Proof Type']));
  const proved = hasProof(write);
  if (typed && proved) return null;
  const missing = [typed ? null : 'the proof type (test_forced or live_natural)', proved ? null : 'the proof (a link or a record id: EV-, CODEX-, a commit, a PR)'].filter(Boolean).join(' and ');
  return `This is ${who}'s loop, and Jason's rule (5 Dec 2026) is that it can't be closed until the proof type and the proof are on the record, not in Slack. Missing: ${missing}. Put them in the closing write (for example in decision_log or Closure Bar Change) and close again. Nothing was written.`;
}

/*
 * proof_id (29 Dec 2026, Jason in C0AFEAEHWR2 1798557864.138769, after PUD6 was closed live_natural on a Slack
 * statement): a loop that carries a proof type closes only with `proof_id`, something that can be opened: an EV-,
 * CODEX- or FA- (file asset) id, or a link to the media. A Slack message link is a statement, not proof; a Slack
 * file link is the file. Every door and every closer meets it, not only the watched builders.
 */
export const PROOF_ID_FIELD = 'proof_id';
const PROOF_ID_RE = /^(?:EV-\d{6,}-[A-Z0-9]{4}|FA-\d{10,}-[A-Z0-9]{4}|CODEX-[\w-]*\d[\w-]*|https?:\/\/[^\s<>]+\.[^\s<>]+)$/i;
const SLACK_MESSAGE_LINK = /slack\.com\/archives\//i;

/** True when every reference in the value can be opened. A placeholder or a sentence is not one. Pure. */
export function isProofId(value: unknown): boolean {
  const refs = (Array.isArray(value) ? value.map(str) : str(value).split(/[\s,;]+/)).map((r) => r.trim()).filter(Boolean);
  return refs.length > 0 && refs.every((r) => PROOF_ID_RE.test(r) && !SLACK_MESSAGE_LINK.test(r));
}

/** Whether this write closes a loop that carries a proof type. Pure. */
export function closesWithProofType(before: Record<string, unknown>, fields: Record<string, unknown>): boolean {
  if (str(fields.Status).toLowerCase() !== 'closed' || str(before.Status).toLowerCase() === 'closed') return false;
  const after: Record<string, unknown> = { ...before, ...fields };
  return hasProofType(str(after['Proof Type'])) || hasProofType(str(after.proof_type));
}

/** A close of a loop with a proof type and no proof_id, or null. `fields` is the write. Pure. */
export function proofIdGap(before: Record<string, unknown>, fields: Record<string, unknown>): string | null {
  if (!closesWithProofType(before, fields)) return null;
  const after: Record<string, unknown> = { ...before, ...fields };
  if (isProofId(after[PROOF_ID_FIELD])) return null;
  const sent = str(after[PROOF_ID_FIELD]).trim();
  return `This loop carries a proof type, so it closes only with "proof_id" (Jason, 29 Dec 2026): an EV-, CODEX- or FA- id, or a link to the media itself. A Slack message is a statement, not proof. ${sent ? `"${sent.slice(0, 200)}" is not one.` : '"proof_id" is empty.'} Save the file as evidence, send its id as "proof_id" in the closing write and close again. Nothing was written.`;
}

/** A close of a watched builder's watch, or null. Pure. */
export function watchCloseGap(ownerUserId: string, proof: string, reason: string): string | null {
  const who = WATCHED[ownerUserId];
  if (!who) return null;
  if (hasProofType(`${proof} ${reason}`)) return null;
  return `This is ${who}'s watch, and Jason's rule (5 Dec 2026) is that it can't be closed until the proof type is on the record with the proof. Say test_forced or live_natural in the reason, next to the proof. Nothing was changed.`;
}
