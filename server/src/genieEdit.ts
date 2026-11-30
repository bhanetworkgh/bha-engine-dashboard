/** The pure half of edit_genie_message (30 Nov 2026): exact passages replaced in a Slack post. No imports, so it tests alone. */
export type Edit = { find: string; with: string };

/** Applies exact replacements to a post's text and every string in its blocks. Pure. */
export function applyEdits(text: string, blocks: unknown, edits: Edit[]): { text: string; blocks: unknown; counts: number[] } {
  const counts = edits.map(() => 0);
  const swap = (v: string): string => {
    let out = v;
    edits.forEach((e, i) => {
      if (!e.find) return;
      const n = out.split(e.find).length - 1;
      if (n) {
        counts[i] += n;
        out = out.split(e.find).join(e.with);
      }
    });
    return out;
  };
  const walk = (v: unknown): unknown => (typeof v === 'string' ? swap(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)])) : v);
  return { text: swap(text), blocks: blocks === undefined ? undefined : walk(blocks), counts };
}

