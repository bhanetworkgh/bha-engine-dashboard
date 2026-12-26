/**
 * A record's own name sent where its row number goes (26 Dec 2026, Destiny: 8 saves in a day were refused as
 * "not a row id"). `id` is this table's number; a value like LOOP-… is the record's natural id, so it is read as
 * natural_id. It is done where a call arrives, before the approval, protected-record and intent checks, so each of
 * them sees the same record the write will change. Pure.
 */
const TOOLS = new Set(['update_record', 'archive_record', 'delete_record']);
const NAMED = /^(?:LOOP|CAND|TASK|BP|CARD|CODEX|DW|JOB)-[A-Z0-9][A-Za-z0-9._-]+$/i;

export function namedId(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const id = typeof args.id === 'string' ? args.id.trim() : '';
  if (!TOOLS.has(tool) || !NAMED.test(id)) return args;
  const natural = typeof args.natural_id === 'string' ? args.natural_id.trim() : '';
  // Two different records named is a mistake to refuse, not to pick between.
  if (natural && natural !== id) return args;
  const { id: _id, ...rest } = args;
  void _id;
  return { ...rest, natural_id: id };
}
