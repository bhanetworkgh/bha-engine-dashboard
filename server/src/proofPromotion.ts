/**
 * Evidence Promotion (11 Dec 2026, Destiny; Jason in #workflow-logs-kavin 1797009232.545659 and 1797009689.842149,
 * watch DW-1797009280287-BN98; SOP 8800e110 section 9). The bar a P1-critical proof pack must meet before it is tagged
 * engine-accepted without Jason, and the one path that writes the tag.
 *
 * `evaluate` is the bar, in code: every required field, every EV held and not a test, CI green for each named head by
 * the dashboard's own read, every PR resolving, no contradiction listed, every open gap named with an owner and a loop.
 * What only a reader can see (two records disagreeing) is listed by the caller as a contradiction; the server settles
 * everything it can read itself and never guesses a missing field. `promote` writes Engine Accepted At / Rule / By
 * (new field names) on the Codex row only when the bar is met. It changes no pay and no loop status.
 */
import { query } from './pg';
import * as ciStatus from './ciStatus';
import * as serviceReads from './serviceReads';
import * as engineWrite from './engineWrite';
import * as engineEvents from './engineEvents';
import * as mirror from './mirror';

export const RULE = 'SOP 8800e110 section 9 (Evidence Promotion)';
export const PROOF_TYPES = ['live_natural', 'test_forced'] as const;

export type PackInput = {
  submission_id: string;
  /** What the pack proves and no more (section 9: a claim is scoped to its proof). Written into the Summary. */
  scope?: string;
  evs: string[];
  ci: Array<{ repo: string; sha: string }>;
  prs?: Array<{ repo: string; number: number }>;
  loops: string[];
  proof_types: Array<{ part: string; type: string }>;
  contradictions?: string[];
  gaps?: Array<{ text: string; owner: string; loop_id: string }>;
};

export type Blocker = { code: string; detail: string; owner: 'builder' | 'jason' };
export type Deps = {
  evidence: (ids: string[]) => Promise<Array<{ evidence_id: string; test: boolean }>>;
  ci: (repo: string, sha: string) => Promise<{ verdict: string; says: string }>;
  pr: (repo: string, number: number) => Promise<{ found: boolean; reason?: string }>;
};

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Pure given its reads: what blocks promotion, and what was checked. */
export async function evaluate(input: PackInput, deps: Deps): Promise<{ promotable: boolean; blockers: Blocker[]; checked: Record<string, unknown> }> {
  const b: Blocker[] = [];
  const add = (code: string, detail: string, owner: Blocker['owner'] = 'builder') => b.push({ code, detail, owner });
  if (!str(input.submission_id)) add('missing_field', 'submission_id (the Codex log) is required.');
  if (!input.evs?.length) add('missing_field', 'at least one EV id is required.');
  if (!input.ci?.length) add('missing_field', 'at least one CI run for a named head (repo and sha) is required.');
  if (!input.loops?.length) add('missing_field', 'at least one loop id the pack touches is required.');
  if (!input.proof_types?.length) add('missing_field', 'a proof type for each part is required.');
  if (!str(input.scope)) add('missing_field', 'scope is required: one line saying what the pack proves and no more (it goes onto the Summary).');
  for (const p of input.proof_types ?? []) if (!(PROOF_TYPES as readonly string[]).includes(p.type)) add('bad_proof_type', `part "${p.part}" says "${p.type}"; the only types are ${PROOF_TYPES.join(' and ')}.`);
  for (const l of input.loops ?? []) if (!/^LOOP-\d{10,}-[A-Z0-9]{4}$/.test(l)) add('bad_loop_id', `${l} is not a loop id.`);
  for (const c of input.contradictions ?? []) if (str(c)) add('contradiction', c, 'jason');
  for (const g of input.gaps ?? []) if (!str(g.text) || !str(g.owner) || !/^LOOP-\d{10,}-[A-Z0-9]{4}$/.test(str(g.loop_id))) add('gap_not_documented', `a documented gap needs its text, an owner and a loop id: ${JSON.stringify(g).slice(0, 160)}`);

  const evRows = input.evs?.length ? await deps.evidence(input.evs) : [];
  const held = new Map(evRows.map((r) => [r.evidence_id, r]));
  for (const id of input.evs ?? []) {
    const r = held.get(id);
    if (!r) add('ev_not_held', `${id} is not on the evidence record.`);
    else if (r.test) add('ev_is_test', `${id} is a test record and cannot back a promotion.`);
  }
  const ciOut: Array<Record<string, unknown>> = [];
  for (const c of input.ci ?? []) {
    const r = await deps.ci(c.repo, c.sha);
    ciOut.push({ repo: c.repo, sha: c.sha, verdict: r.verdict });
    if (r.verdict !== 'green') add('ci_not_green', `${c.repo}@${c.sha.slice(0, 7)}: ${r.says}`);
  }
  const prOut: Array<Record<string, unknown>> = [];
  for (const p of input.prs ?? []) {
    const r = await deps.pr(p.repo, p.number);
    prOut.push({ repo: p.repo, number: p.number, found: r.found });
    if (!r.found) add('pr_not_found', `${p.repo} PR #${p.number} does not resolve${r.reason ? ` (${r.reason})` : ''}.`);
  }
  return { promotable: b.length === 0, blockers: b, checked: { evs: (input.evs ?? []).length, ci: ciOut, prs: prOut, gaps_documented: (input.gaps ?? []).length } };
}

/**
 * The canonical Summary an accepted pack carries (12 Dec 2026, Jason, #workflow-logs-kavin 1797087101.317429): when it
 * was accepted, the scope, the proof type of each part, the evidence, and every documented gap with its owner and loop.
 * Pure: built only from the pack, so it states nothing the caller did not list.
 */
export function canonicalSummary(input: PackInput, at: string, requester: string): string {
  const types = (input.proof_types ?? []).map((p) => `${str(p.part)}: ${p.type}`).join('; ');
  const ci = (input.ci ?? []).map((c) => `${c.repo}@${c.sha.slice(0, 10)}`).join(', ');
  const prs = (input.prs ?? []).map((p) => `${p.repo}#${p.number}`).join(', ');
  const gaps = (input.gaps ?? []).map((g) => `${str(g.text)} (owner ${str(g.owner)}, ${str(g.loop_id)})`);
  return [
    `Engine-accepted ${at} by ${requester} under ${RULE}, through promote_proof_pack.`,
    `Scope: ${str(input.scope)}`,
    `Proof types: ${types}.`,
    `Evidence: ${(input.evs ?? []).join(', ')}.${ci ? ` CI green for ${ci}.` : ''}${prs ? ` PRs ${prs}.` : ''}`,
    gaps.length ? `Documented gaps, non-blocking: ${gaps.join('; ')}.` : 'Documented gaps: none.',
    'Not claimed: anything beyond the scope above. No pay or loop status was changed by the acceptance.',
  ].join('\n');
}

/** The note a dependent loop carries for an accepted pack. Its author is the engine, never a decider, so it closes nothing. */
export function gapNote(sid: string, input: PackInput, at: string, loopId: string): string {
  const mine = (input.gaps ?? []).filter((g) => str(g.loop_id) === loopId);
  const items = mine.map((g) => `${str(g.text)} (owner ${str(g.owner)})`).join('; ');
  return `${at.slice(0, 10)} (engine, promote_proof_pack): documented gap, non-blocking for pack ${sid} (engine-accepted ${at} under ${RULE}). Scope of the pack: ${str(input.scope)} Open item: ${items}. This loop stays open until its own evidence is recorded; it is not closed by this entry.`;
}

/** The reads the server can make itself. */
export const liveDeps: Deps = {
  async evidence(ids) {
    const r = await query<{ evidence_id: string; test: boolean }>(`SELECT evidence_id, test FROM engine_evidence WHERE evidence_id = ANY($1::text[])`, [ids]);
    return r.rows;
  },
  async ci(repo, sha) {
    const out = (await ciStatus.read({ repo, sha })) as { ok?: boolean; verdict?: string; says?: string; message?: string; reason?: string };
    if (out.ok === false) return { verdict: 'unreadable', says: `CI could not be read (${out.reason ?? 'error'}: ${out.message ?? ''})`.trim() };
    return { verdict: String(out.verdict ?? 'unreadable'), says: String(out.says ?? '') };
  },
  async pr(repo, number) {
    const out = (await serviceReads.read('github', `/repos/${serviceReads.GITHUB_ORG}/${repo}/pulls/${number}`)) as { ok?: boolean; reason?: string };
    return out.ok ? { found: true } : { found: false, reason: String(out.reason ?? 'unreadable') };
  },
};

export async function promote(input: PackInput, requester: string, opts: { dry_run?: boolean; deps?: Deps } = {}): Promise<Record<string, unknown>> {
  const sid = str(input.submission_id);
  const row = sid ? (await query<{ id: string; fields: Record<string, unknown> }>(`SELECT id::text, fields FROM engine_codex_submissions WHERE fields->>'Submission ID' = $1 ORDER BY id DESC LIMIT 2`, [sid])).rows : [];
  if (sid && row.length === 0) return { ok: false, reason: 'log_not_found', message: `No Codex log has Submission ID ${sid}. Nothing was written.` };
  if (row.length > 1) return { ok: false, reason: 'ambiguous', message: `${sid} matches two rows. Nothing was written.` };
  const f = row[0]?.fields ?? {};
  const early: Blocker[] = [];
  if (str(f['Jason Status']) === 'Rejected') early.push({ code: 'log_rejected', detail: 'The log is rejected.', owner: 'jason' });
  if (!str(f['Proof Type Answer']) && !(input.proof_types ?? []).length) early.push({ code: 'missing_field', detail: 'the log has no proof type answer.', owner: 'builder' });
  const ev = await evaluate(input, opts.deps ?? liveDeps);
  const blockers = [...early, ...ev.blockers];
  if (blockers.length) return { ok: true, promoted: false, promotable: false, blockers, checked: ev.checked, rule: RULE, escalate: { to_builder: blockers.filter((x) => x.owner === 'builder').length, to_jason: blockers.filter((x) => x.owner === 'jason').length } };
  if (opts.dry_run) return { ok: true, promoted: false, promotable: true, dry_run: true, checked: ev.checked, rule: RULE, would: `tag ${sid} engine-accepted, write the canonical Summary, and add a documented-gap note to each gap loop` };
  if (str(f['Engine Accepted At'])) return { ok: true, promoted: false, already: true, engine_accepted_at: str(f['Engine Accepted At']), rule: RULE };
  const at = new Date().toISOString();
  await engineWrite.patchRecord('codex', row[0]!.id, { 'Engine Accepted At': at, 'Engine Accepted Rule': RULE, 'Engine Accepted By': requester }, { endpoint: 'mcp:promote_proof_pack', method: 'PATCH', key_label: 'MCP', t0: Date.now() });
  await engineEvents.record({ event_type: 'proof_pack_promoted', subject_id: sid, lane: null, actor: requester, source_ref: RULE, detail: { checked: ev.checked, proof_types: input.proof_types, loops: input.loops }, dedupe_key: `proof_pack_promoted:${sid}` }).catch((e) => console.error('[proofPromotion] event', e));
  // The write-back (Jason, 12 Dec 2026): the Summary and each gap loop's note are written by the engine, not left to a person.
  // Each is read back; a failure is reported in the answer and never undoes the acceptance tag.
  const wrote: Record<string, unknown> = {};
  const ctx = { endpoint: 'mcp:promote_proof_pack', method: 'PATCH', key_label: 'MCP', t0: Date.now() };
  try {
    await engineWrite.patchRecord('codex', row[0]!.id, { Summary: canonicalSummary(input, at, requester) }, ctx);
    const back = (await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM engine_codex_submissions WHERE id = $1`, [row[0]!.id])).rows[0]?.fields ?? {};
    wrote.summary = str(back['Summary']).includes(`Engine-accepted ${at}`) ? 'written and read back' : 'written, read-back did not match';
  } catch (e) { wrote.summary = `failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200); }
  const loopNotes: Record<string, string> = {};
  for (const loopId of [...new Set((input.gaps ?? []).map((g) => str(g.loop_id)))]) {
    try {
      const rid = await engineWrite.resolveRow('loops', loopId, ctx);
      const cur = (await mirror.readRow('loops', rid))?.fields as Record<string, unknown> | undefined;
      const log = Array.isArray(cur?.decision_log) ? (cur!.decision_log as unknown[]).map((x) => String(x)) : [];
      if (log.some((x) => x.includes(`documented gap, non-blocking for pack ${sid}`))) { loopNotes[loopId] = 'already on the loop'; continue; }
      await engineWrite.patchRecord('loops', rid, { decision_log: [...log, gapNote(sid, input, at, loopId)] }, ctx);
      const after = (await mirror.readRow('loops', rid))?.fields as Record<string, unknown> | undefined;
      loopNotes[loopId] = Array.isArray(after?.decision_log) && (after!.decision_log as unknown[]).some((x) => String(x).includes(`documented gap, non-blocking for pack ${sid}`)) ? 'written and read back' : 'written, read-back did not match';
    } catch (e) { loopNotes[loopId] = `failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200); }
  }
  return { ok: true, promoted: true, engine_accepted_at: at, rule: RULE, checked: ev.checked, wrote: { ...wrote, gap_loops: loopNotes } };
}
