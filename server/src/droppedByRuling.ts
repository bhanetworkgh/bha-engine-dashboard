/**
 * Dropped by ruling (11 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796929741.917869, thread WDOE: "once we kill a loop
 * by ruling, the autonomous engine must not resurrect it by accident later").
 *
 * One list of work Jason ruled dropped. A new loop that matches an item is refused on the MCP rail, naming the
 * ruling, and is written Closed and tagged `dropped_by_ruling` on the log door (which cannot refuse, because
 * refusing would drop every log's loops). Genie and the other agents read the same list with
 * `read_dropped_by_ruling` before they suggest a loop or write a nudge, so nobody is asked to recreate an item on it.
 *
 * Bringing an item back is a new decision from Jason: Destiny or Jason send `ruling_override` (a reason of 20
 * characters or more) with the new loop. Adding an item is an edit to `DROPPED`, a BUILD_LOG line and Jason's ruling.
 * Pure except `flaggedEvent`.
 */
import * as engineEvents from './engineEvents';
import type { ToolDefinition } from './mcp/tools';

export interface Dropped {
  key: string;
  title: string;
  ruling: string;
  by: string;
  at: string;
  /** Closed loops that came out of it, kept so nobody reopens them. */
  loops: string[];
  /** A new loop matches when its text matches every pattern in one of these groups. */
  match: RegExp[][];
}

export const DROPPED: Dropped[] = [
  {
    key: 'supertest-127-helper',
    title: 'Bind the test server to 127.0.0.1 in a shared supertest helper (optional CST test hardening)',
    ruling:
      'Jason, #bha-coordination 10 Dec 2026 (1796909864.663189, 1796929741.917869): WDOE is closed on diagnosis, the hardening loop and its helper path are dropped for now, not pending. No loop is created for it by any route and no work is routed unless Jason re-commissions it under a new loop id.',
    by: 'Jason Bays',
    at: '2026-12-10',
    loops: ['LOOP-1796753727220-WDOE', 'LOOP-1796850927616-MTSR', 'LOOP-1796849949823-RPF4'],
    match: [
      [/127\.0\.0\.1/i, /(shared|helper|supertest|bind\w*)/i],
      [/supertest/i, /(helper|bind\w*|port)/i],
      [/(capture|record)\w*\s+(the\s+)?colliding listener/i],
    ],
  },
];

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

/** The text a loop is judged on: what it says and any title. Pure. */
export function textOf(f: Record<string, unknown>): string {
  return [f.What, f.title, f.net_new_reason].map(str).filter(Boolean).join(' ');
}

/** The dropped item a new loop matches, or null. Pure. */
export function matchDropped(f: Record<string, unknown>): Dropped | null {
  const text = textOf(f);
  if (!text) return null;
  for (const d of DROPPED) {
    for (const group of d.match) if (group.every((re) => re.test(text))) return d;
  }
  return null;
}

/** True when Destiny or Jason bring an item back with a written reason. Pure. */
export function overridden(f: Record<string, unknown>, requester: string): boolean {
  return ['U0AEW3TBYH1', 'U0A9V97949F'].includes(requester) && str(f.ruling_override).length >= 20;
}

export interface Refusal { ok: false; reason: 'dropped_by_ruling'; message: string; dropped: string; ruling: string }

/** The MCP create rail: refuse a match, naming the ruling. Pure. */
export function judgeCreate(f: Record<string, unknown>, requester: string): { ok: true } | Refusal {
  const hit = matchDropped(f);
  if (!hit || overridden(f, requester)) return { ok: true };
  return {
    ok: false,
    reason: 'dropped_by_ruling',
    dropped: hit.key,
    ruling: hit.ruling,
    message: `Not created: this matches work dropped by ruling (${hit.title}). ${hit.ruling} Do not ask a builder to create or work on it. To bring it back, Destiny or Jason send ruling_override with a reason of 20 characters or more and a new loop.`,
  };
}

/**
 * The nudge rail (13 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796837098.525319, 13 Dec 01:43 CET: "Genie must check the
 * dropped-by-ruling list before nudging and refuse to push on dropped items, with an explicit refusal reason").
 * A nudge is judged on its loop ids (a closed loop that came out of a ruling) and on its text, one line at a time,
 * so a long digest cannot match by two unrelated lines. Pure.
 */
export function judgeNudge(a: { text?: unknown; loop_ids?: unknown; checklist?: unknown; ruling_override?: unknown }, requester: string): { ok: true } | Refusal {
  const ids = (Array.isArray(a.loop_ids) ? a.loop_ids : typeof a.loop_ids === 'string' ? a.loop_ids.split(/[\s,;]+/) : []).map(str).filter(Boolean);
  const lines = [...str(a.text).split(/\n+/), str(a.checklist)].filter(Boolean);
  let hit: Dropped | null = null;
  for (const d of DROPPED) {
    if (ids.some((i) => d.loops.includes(i))) { hit = d; break; }
    if (lines.some((l) => d.match.some((g) => g.every((re) => re.test(l))))) { hit = d; break; }
  }
  if (!hit || overridden({ ruling_override: a.ruling_override }, requester)) return { ok: true };
  return {
    ok: false,
    reason: 'dropped_by_ruling',
    dropped: hit.key,
    ruling: hit.ruling,
    message: `Not sent: this nudge is about work dropped by ruling (${hit.title}). ${hit.ruling} Nobody is nudged to create, work on or follow up this item. To bring it back, Destiny or Jason send ruling_override with a reason of 20 characters or more.`,
  };
}

/** The log door: write the loop Closed and tagged, never active, never nudged. Pure. */
export function tagFromLog(f: Record<string, unknown>): Record<string, unknown> | null {
  if (str(f.ruling_override)) return null;
  const hit = matchDropped(f);
  if (!hit) return null;
  return {
    ...f,
    Status: 'Closed',
    dropped_by_ruling: hit.key,
    decision_log: [...(Array.isArray(f.decision_log) ? (f.decision_log as unknown[]) : []), `2026-12-11 (engine): Written Closed on arrival. This loop matches work dropped by ruling (${hit.title}). ${hit.ruling}`],
  };
}

export async function flaggedEvent(loopId: string, key: string): Promise<void> {
  await engineEvents
    .record({ event_type: 'loop_dropped_by_ruling', subject_id: loopId || 'new-loop', lane: 'GENIE', actor: 'engine', source_ref: '/api/engine/loops', detail: { dropped: key } })
    .catch((e) => console.error(`[droppedByRuling] could not record loop_dropped_by_ruling: ${e instanceof Error ? e.message : e}`));
}

/** The read every agent makes before it suggests a loop or writes a nudge. */
export const readDroppedByRuling: ToolDefinition = {
  name: 'read_dropped_by_ruling',
  description:
    'The work Jason ruled dropped. Read it before you suggest a loop, draft a nudge or ask a builder to create anything: if the work matches an item, do not suggest it and do not nudge anyone about it. Each item has its key, title, the ruling in Jason\'s words with the thread it came from, the closed loops that came out of it, and what the engine does to a matching new loop (refuses it on the MCP rail; writes it Closed and tagged on the log door). Bringing an item back is a new decision from Jason. Read only.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read work dropped by ruling' },
  handler: async () => ({
    ok: true,
    rule: 'Do not suggest, create or nudge about anything on this list. A new loop that matches is refused or written Closed.',
    count: DROPPED.length,
    items: DROPPED.map((d) => ({ key: d.key, title: d.title, ruling: d.ruling, ruled_by: d.by, ruled_on: d.at, closed_loops: d.loops })),
  }),
};
