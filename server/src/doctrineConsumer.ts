/**
 * SE8L: who has really used a doctrine claim, for the Research Twin escalation rule (SOP 192331ee,
 * Jason, 27 Oct 2026: "a verified active consumer" and "at least one real query or watcher behavior"
 * on the gap).
 *
 * A use counts only as an engine event of type doctrine_claim_used, schema doctrine.claim.use.v1, for
 * exactly this doctrine and claim, written by an actor on VERIFIED_CONSUMER_WRITERS, and not marked
 * synthetic, fixture, test or drill. The doctrine-gap sweep is never a use: it is the watcher looking,
 * not anything consuming the claim.
 *
 * VERIFIED_CONSUMER_WRITERS is Jason's explicit list (28 Oct 2026, SOP 0df3475b): the doctrine
 * framework, Media Twin, North Star and Monitoring Twin, named by the actor each writes under. No other
 * actor's use counts, and no ad-hoc or external client may write one: POST /api/engine/events refuses
 * doctrine_claim_used outright (externalUseRefusal), so a use can only be recorded in process by one of
 * these subsystems. Widening the list is a new decision from Jason.
 *
 * vfarm-assist joined the list on 3 Dec 2026 (Jason, C0AF7AGC2UV 1796249650.049539: "a clean,
 * engine-owned way to record real use of claims ... wired into the vFarm Assist and Monitoring Twin
 * surfaces that touch revenue lanes"). recordUse below is that path: the engine writes the use in
 * process when a real revenue surface acts on a claim, never because a caller said it did.
 * - Monitoring Twin: a real-farm alert told to a person is a use of B93H 1.1/1.2 (monitoring and
 *   alerts), written by monitoringNotify after Slack confirms the post.
 * - vFarm Assist: a real (non-test) turn whose reply says what a VFARM-EA claim covers is a use of that
 *   claim, matched in code from the reply's own words (assistClaims), written when systemFeeds stores it.
 */
import { query } from './pg';
import type { ConsumerEvidence } from './doctrineGap';

export const USE_EVENT = 'doctrine_claim_used';
export const USE_SCHEMA = 'doctrine.claim.use.v1';
export const VERIFIED_CONSUMER_WRITERS: readonly string[] = Object.freeze(['doctrine-framework', 'media-twin', 'north-star', 'monitoring-twin', 'vfarm-assist']);

/**
 * Why an event from outside this process is refused, or null. Consumer-use evidence is written only in
 * process by an authorized subsystem, never through the open event route (Jason, 28 Oct 2026: "No
 * ad-hoc or external clients should be allowed to write SE8L evidence"). Pure.
 */
export function externalUseRefusal(eventType: unknown): string | null {
  return typeof eventType === 'string' && eventType.trim() === USE_EVENT
    ? `${USE_EVENT} is SE8L consumer-use evidence and is written only in process by an authorized subsystem (${VERIFIED_CONSUMER_WRITERS.join(', ')}); no external client may post one (Jason, 28 Oct 2026, SOP 0df3475b).`
    : null;
}

const NOT_REAL = ['synthetic', 'fixture', 'test', 'drill'];

/**
 * Verified uses of one claim. `verified_consumer` is any verified use ever recorded for the claim;
 * `real_hits` are those at or after `since`, the episode's start, so a hit always falls inside the gap.
 */
export async function consumerEvidence(doctrineId: string, claimId: string, since: string, writers: readonly string[] = VERIFIED_CONSUMER_WRITERS): Promise<ConsumerEvidence> {
  if (writers.length === 0)
    return { ok: true, verified_consumer: false, consumer: null, real_hits: 0, hit_refs: [], note: 'no authorized consumer-use writer exists, so no use can be verified; this fails closed' };
  try {
    const r = await query<{ id: string; actor: string; inside: boolean }>(
      `SELECT id::text, actor, (at >= $4::timestamptz) AS inside FROM engine_events
        WHERE event_type = $1 AND detail->>'schema' = $2 AND detail->>'doctrine_id' = $3 AND detail->>'claim_id' = $5 AND actor = ANY($6::text[])
          AND NOT EXISTS (SELECT 1 FROM unnest($7::text[]) AS k WHERE lower(coalesce(detail->>k, '')) IN ('true', 'yes', '1'))
        ORDER BY at DESC, id DESC LIMIT 200`,
      [USE_EVENT, USE_SCHEMA, doctrineId, since, claimId, [...writers], NOT_REAL],
    );
    const hits = r.rows.filter((x) => x.inside);
    return { ok: true, verified_consumer: r.rows.length > 0, consumer: r.rows[0]?.actor ?? null, real_hits: hits.length, hit_refs: hits.map((x) => x.id).slice(0, 50), note: null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** Jason's 3 Dec 2026 ask, the authority for vfarm-assist on the list and for recordUse. */
export const USE_AUTHORITY = 'https://bayshorizonnetwork.slack.com/archives/C0AF7AGC2UV/p1796249650049539';

/** The claim a Monitoring Twin alert to a person exercises: B93H monitoring and alerts. */
export const MONITORING_CLAIM = { doctrine_id: 'B93H', claim_id: '1.1/1.2' } as const;

/**
 * Which VFARM-EA claims a vFarm Assist reply speaks to, from its own words. Pure, so the same reply is
 * always the same uses. EA-1 is Early Access interest, EA-2 the two lanes (both named), EA-3 a Stage 1 or
 * pilot path. A reply naming none uses none.
 */
export function assistClaims(reply: unknown): string[] {
  const t = typeof reply === 'string' ? reply : '';
  if (!t.trim()) return [];
  const out: string[] = [];
  if (/\bearly access\b/i.test(t)) out.push('EA-1');
  if (/\bhousehold\b/i.test(t) && /\b(industrial|building owner)\b/i.test(t)) out.push('EA-2');
  if (/\bstage\s*1\b|\bpilot\b/i.test(t)) out.push('EA-3');
  return out;
}

export interface UseInput {
  actor: string;
  doctrine_id: string;
  claim_id: string;
  surface: 'vfarm' | 'media_twin' | 'genie_ns';
  ref: string;
  lane?: string;
  context?: Record<string, unknown>;
  at?: string;
}

/**
 * One verified use, written in process. Refused (written: false, with the reason) when the actor is not
 * on the list or the claim is not in force; a claim used on a surface its allowed_use does not permit is
 * still written, marked allowed: false, because a misuse is exactly what the gap watch needs to see. One
 * row per actor, claim, surface and ref (dedupe). Never throws: a use that cannot be written is logged.
 */
export async function recordUse(u: UseInput): Promise<{ written: boolean; id: number | null; reason: string | null }> {
  try {
    if (!VERIFIED_CONSUMER_WRITERS.includes(u.actor)) return { written: false, id: null, reason: `actor ${u.actor} is not on VERIFIED_CONSUMER_WRITERS` };
    // Loaded at call time: a static import here would close a require cycle through systemFeeds.
    const sf = await import('./systemFeeds');
    const { record } = await import('./engineEvents');
    const read = await sf.doctrineClaims({ doctrine_id: u.doctrine_id, claim_id: u.claim_id });
    const claim = read.claims.find((c) => c.doctrine_id === u.doctrine_id && c.claim_id === u.claim_id);
    if (!claim) return { written: false, id: null, reason: `${u.doctrine_id} ${u.claim_id} is not a claim in force` };
    const r = await record({
      event_type: USE_EVENT,
      subject_id: `${u.doctrine_id}:${u.claim_id}`,
      lane: u.lane ?? null,
      actor: u.actor,
      source_ref: u.ref,
      at: u.at,
      detail: {
        schema: USE_SCHEMA,
        doctrine_id: u.doctrine_id,
        doctrine_version: claim.doctrine_version,
        claim_id: u.claim_id,
        surface: u.surface,
        allowed: claim.allowed_use[u.surface] === true,
        maturity_state: claim.maturity_state,
        needs_evidence: claim.fail_closed.needs_evidence,
        ref: u.ref,
        proof_type: 'live_natural',
        authority: USE_AUTHORITY,
        ...(u.context ?? {}),
      },
      dedupe_key: `claim_use:${u.actor}:${u.doctrine_id}:${u.claim_id}:${u.surface}:${u.ref}`.slice(0, 300),
    });
    return { written: r.recorded, id: r.id, reason: r.recorded ? null : 'already recorded' };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[doctrine-use] ${u.actor} ${u.doctrine_id} ${u.claim_id} ${u.ref}: ${msg}`);
    return { written: false, id: null, reason: msg };
  }
}
