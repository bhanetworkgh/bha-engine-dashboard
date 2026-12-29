/**
 * A list of loop ids as a call sends it (29 Dec 2026, INC-BAYS.AGENT-391): a list, the list as JSON text, or ids
 * separated by commas or spaces. Genie sent natural_ids as JSON text; the intent check read only a real list, was
 * shown "the same change on 0 loops" and refused Jason's CAB-02 safety rule twice, and the writer refused the text
 * too. The check, the writer and the write replay all read it here, so they cannot differ. Pure.
 */
export function loopList(raw: unknown): string[] {
  let v = raw;
  if (typeof v === 'string' && v.trim().startsWith('[')) {
    try {
      v = JSON.parse(v);
    } catch {
      // Not JSON after all: split below, and the writer refuses what is not a loop id.
    }
  }
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : [];
  return list.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
}
