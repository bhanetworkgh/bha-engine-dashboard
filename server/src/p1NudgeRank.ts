/**
 * P1 nudge ranking (Jason, 20 Dec 2026, #bha-coordination nudge tests). A P1 nudge that names no loop is ranked against the
 * open P1 loops by topic words and by who it is going to; one clear best match is attached by the server and the nudge is
 * sent once. Several close matches, or none, are never guessed: the call is refused with the candidates offered.
 * Pure: the caller reads the loops. Nothing here writes.
 */
export type P1Loop = { loop_id: string; what: string; assignee?: string | null; working_builder?: string | null };
export type P1Ranked = { loop_id: string; what: string; score: number; topic: number; owner_match: boolean };

const STOP = new Set(['this', 'that', 'with', 'nudge', 'gently', 'please', 'genie', 'pilot', 'send', 'text', 'recipients', 'from', 'about', 'have', 'will', 'your', 'check', 'remind']);
export const RANK = { min_topic: 2, margin: 1, owner_bonus: 1 } as const;

const words = (s: string): Set<string> => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !STOP.has(w)));

/** Slack ids in a recipients value (array, JSON array or free text). */
export function slackIdsIn(v: unknown): string[] {
  const s = Array.isArray(v) ? v.join(' ') : String(v ?? '');
  return [...new Set(s.match(/\b[UW][A-Z0-9]{8,}\b/g) ?? [])];
}

export function rankP1Loops(loops: P1Loop[], text: string, people: string[]): P1Ranked[] {
  const ask = words(text);
  const who = new Set(people);
  return loops
    .map((l) => {
      const w = words(l.what);
      let topic = 0;
      for (const t of ask) if (w.has(t)) topic++;
      const owner_match = [l.assignee, l.working_builder].some((x) => !!x && who.has(String(x)));
      return { loop_id: l.loop_id, what: l.what, topic, owner_match, score: topic + (topic >= RANK.min_topic && owner_match ? RANK.owner_bonus : 0) };
    })
    .filter((x) => x.topic >= RANK.min_topic)
    .sort((a, b) => b.score - a.score || a.loop_id.localeCompare(b.loop_id));
}

/** The one loop to attach, or why none: a clear best match needs a margin over the runner-up. */
export function pickP1Loop(ranked: P1Ranked[]): { pick: P1Ranked | null; why: 'none' | 'ambiguous' | 'clear' } {
  if (!ranked.length) return { pick: null, why: 'none' };
  if (ranked.length === 1 || ranked[0].score - ranked[1].score >= RANK.margin) return { pick: ranked[0], why: 'clear' };
  return { pick: null, why: 'ambiguous' };
}

/** LOOP- ids anywhere in text that the dashboard does not hold. Pure given the held set. */
export function unknownLoopIds(ids: string[], held: Set<string>): string[] {
  return ids.filter((i) => !held.has(i));
}
