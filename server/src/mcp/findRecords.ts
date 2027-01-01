/**
 * `find_records` — one structured read for every writable kind (2026-09-24,
 * Destiny).
 *
 * The Bays agent read loops, the lane backlog, commercial cards, research jobs
 * and pattern candidates through six separate n8n tools, and the only generic
 * read on this MCP server was raw SQL, which an agent should not be writing.
 * This is the one read that replaces them: filters, a word search, an
 * open-only switch, three orders, and counts over the whole filtered set.
 *
 * **Read only, on both connections.** It is registered with the read tools, so
 * a client already connected — read URL or write URL — picks it up on its next
 * tool refresh without reconnecting.
 *
 * **The search is n8n's, not a new one.** Tokens and stopwords are
 * `RML - Format My Loops`' own (Bays — Tools Router): lower-case, anything but
 * `[a-z0-9 _-]` to a space, split on spaces, underscores and hyphens, words
 * over two characters that are not stopwords. A row scores the share of the
 * search's words found in its text (`match_score`, 0–1), rows with no word
 * found are dropped, best first. That is deliberately a different measure from
 * the duplicate gate's: a search asks "does this row mention what I asked",
 * the gate asks "is this the same work".
 *
 * **Loops are one row per `loop_id`**, the most recently written — the rule
 * `store.countOpenLoops()` follows — so a copy left behind by a move neither
 * counts twice nor answers a search with the stale copy, and the counts here
 * agree with the Open loops page.
 *
 * **Nothing is silently ignored.** A filter naming a field no row of that kind
 * carries, or a value outside a field's fixed vocabulary, is still applied —
 * it will likely match nothing — and comes back as a warning naming what was
 * expected, because a filter that quietly vanished answers a different
 * question confidently.
 *
 * Every call is logged to `engine_writes` as `read`, endpoint
 * `mcp:find_records` — the log n8n's own lookups land on — and not to
 * `engine_mcp_writes`, which is the record of changes and would bury them
 * under reads.
 */
import { query } from '../pg';
import * as mirror from '../mirror';
import * as guards from '../writeGuards';
import { SLACK_TO_BUILDER } from '../sources';
import { McpError } from './source';

const LIMIT_DEFAULT = 20;

const SLACK_ID = /^[UW][A-Z0-9]{8,}$/;

/**
 * A Slack user id in a `builder_id` filter (4 Nov 2026, Destiny). Loops and Codex hold one of the
 * seven names, so a filter on Kavin's Slack id matched nothing and read as a person with no loops.
 * The value sent stays beside the name, because a profile builder and a candidate or digest row
 * hold the Slack id itself. `check` lists the Slack ids that have no name, for the warning.
 */
export function builderIdValues(values: string[]): { values: string[]; check: string[] } {
  const out = new Set(values);
  const check: string[] = [];
  for (const v of values) {
    const name = SLACK_TO_BUILDER[v];
    if (name) out.add(name);
    else if (SLACK_ID.test(v)) check.push(v);
  }
  return { values: [...out], check };
}
/**
 * How long one field's text may be before it is cut (2 Nov 2026, Destiny — agent upgrade). A
 * Codex row carries the whole transcript and both reviews; twenty of them came back on every
 * search and rode along on every later step of the agent's run. A list cuts a long field at
 * CLIP_LIST, one row at CLIP_ONE; `fields` names the fields wanted whole, `full: true` returns
 * every field whole. A cut field says how much was cut, so it never reads as the whole.
 */
const CLIP_LIST = 400;
const CLIP_ONE = 4000;

/** A field's value with long text cut, saying how much was cut and how to get it whole. */
function clipValue(v: unknown, n: number): unknown {
  if (typeof v === 'string') return v.length <= n ? v : `${v.slice(0, n)}… [cut: ${v.length - n} more chars; ask with fields: [this field] or full: true]`;
  if (v && typeof v === 'object') {
    const t = JSON.stringify(v);
    if (t.length <= n) return v;
    return `[${Array.isArray(v) ? 'list' : 'object'} of ${t.length} chars cut; ask with fields: [this field] or full: true]`;
  }
  return v;
}
/**
 * The newest decision lines of a loop, newest first, set ahead of `fields` on a one-row answer
 * (1 Jan 2027, Destiny). `decision_log` is oldest first and long (PKU3: 100,000 characters), so a
 * reader that keeps the head of an answer loses exactly what was decided last: Genie answered that
 * Jason's 31 Dec decision was not there. Five lines, 600 characters each. Pure.
 */
export function latestDecisions(log: unknown): string[] {
  if (!Array.isArray(log)) return [];
  return log.slice(-5).reverse().map((e) => {
    const s = typeof e === 'string' ? e : JSON.stringify(e);
    return s.length > 600 ? `${s.slice(0, 600)}… [cut: ${s.length - 600} more chars]` : s;
  });
}

const LIMIT_MAX = 100;
/** Top-level columns a filter may name directly; each only where that kind's table has it. */
const COLUMNS = ['id', 'natural_id', 'builder_id', 'lane_id', 'table_id'] as const;

/** `RML - Format My Loops`' stopwords, verbatim. */
const STOP = new Set(['the','and','for','that','this','with','from','into','not','are','was','were','has','have','had','can','should','need','needs','via','per','you','your','our','all','any','but','its','who','how','why','what','when','then','than','also','been','will','would','each','other','same','only','over','more','some','such','they','them','their','there','here','which','while','after','before','loop','loops','open','work']);

/** `RML - Format My Loops`' `toks`, verbatim in behaviour. */
export function searchTokens(s: string): string[] {
  return [...new Set(String(s || '').toLowerCase().replace(/[^a-z0-9\s_-]/g, ' ').split(/[\s_-]+/).filter((t) => t.length > 2 && !STOP.has(t)))];
}

interface KindShape {
  /** Where a search looks, besides the natural id. */
  search: string[];
  status: string | null;
  lane: string | null;
  /** When the thing happened, for newest/oldest and within-status age. */
  date: string | null;
  page: string | null;
}

/**
 * Per kind: what a search reads, which field is the status and the lane, which
 * date orders it, and where the page is. Loops search What, loop_id and
 * lane_tag, as the router does; the other kinds their title field and the one
 * beside it that carries the substance, plus their natural id.
 */
const SHAPE: Record<string, KindShape> = {
  loops: { search: ['What', 'lane_tag'], status: 'Status', lane: 'lane_tag', date: 'Date Raised', page: '/open-loops' },
  codex: { search: ['Builder Name', 'Summary', 'Session Description'], status: 'Jason Status', lane: null, date: 'Timestamp', page: '/codex' },
  layer0: { search: ['Builder Username', 'Session Description'], status: 'Status', lane: null, date: 'Created At', page: '/codex' },
  patterns: { search: ['pattern_name', 'problem'], status: null, lane: null, date: 'created_at', page: '/build-patterns' },
  pattern_candidates: { search: ['Candidate', 'Summary'], status: 'Status', lane: 'Lane', date: 'Date Flagged', page: '/build-patterns?view=candidates' },
  commercial: { search: ['opportunity_title', 'pain_point'], status: null, lane: 'lane_id', date: 'created_at', page: '/commercial' },
  'rt-jobs': { search: ['Question', 'Context'], status: 'Status', lane: 'Lane', date: 'Opened At', page: '/research-twin' },
  lane_backlog: { search: ['task'], status: 'status', lane: 'lane', date: null, page: null },
  builder_profiles: { search: ['name', 'role', 'lane'], status: null, lane: 'lane', date: null, page: null },
  // Read only (2026-09-24): which capture doc each Slack channel writes into
  // now, and the one before it — the Daily Doc Rotator and the digest read it.
  channel_tracking: { search: ['channel_name', 'channel_id'], status: null, lane: null, date: 'date', page: null },
};

/** Every kind find_records reads. The last two are read only: nothing on MCP writes them. */
export const READABLE_KINDS = [...guards.WRITABLE_KINDS, 'layer0', 'channel_tracking'];

/** The public address the pages are served at, for links in replies. */
function pageUrl(kind: string): string | null {
  const path = SHAPE[kind]?.page;
  if (!path) return null;
  const base = (process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/+$/, '');
  return `${base}${path}`;
}

interface Row {
  id: number;
  natural_id: string | null;
  builder_id: string | null;
  lane_id: string | null;
  table_id: string | null;
  created_time: string | null;
  updated_at: string;
  fields: Record<string, unknown>;
}

function str(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && !Array.isArray(v) && 'name' in (v as object)) return String((v as { name: unknown }).name ?? '');
  return Array.isArray(v) ? v.map(str).join(' ') : String(v);
}

function list(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  return (Array.isArray(v) ? v : [v]).map((x) => String(x));
}

/**
 * An object argument that arrived as a JSON string. A client holding a tool
 * list from before an argument existed sends it as text, and n8n's agent
 * nodes do the same with a tool parameter typed as a string; refusing it would
 * fail a request whose meaning is unambiguous. Anything that does not parse to
 * an object is left as it came, and refused below with the usual message.
 */
function objectArg(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    const parsed = JSON.parse(v);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : v;
  } catch {
    return v;
  }
}

export async function findRecords(input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const args: Record<string, unknown> = { ...input };
  for (const k of ['filters', 'filters_gte', 'filters_lte']) if (args[k] !== undefined) args[k] = objectArg(args[k]);
  const kind = typeof args.kind === 'string' ? args.kind.trim() : '';
  // A Decision Watch is not a record kind (25 Nov 2026, Destiny: Genie asked find_records for kind
  // "decision_watch" and reported the watches as unread). The refusal names the tool that reads them.
  if (/decision.?watch|^watch(es)?$|^dw$/i.test(kind)) throw new McpError('bad_argument', `Decision Watches are read with list_decision_watches, not find_records: pass watch_id ("DW-...") for one watch whole, or owner_user_id, open_only or search for a list.`);
  // 2 Dec 2026 (Jason on 1YA9): Genie asked find_records for kind "evidence" and could not read EV bodies.
  if (/^(evidence|ev|evidence[_ -]?store)$/i.test(kind)) throw new McpError('bad_argument', `Evidence records (EV-...) are read with read_evidence, not find_records: pass id ("EV-...") or name for one record whole, its text included, or loop_id, gate or search for a list.`);
  if (!READABLE_KINDS.includes(kind)) throw new McpError('bad_argument', `"kind" must be one of: ${READABLE_KINDS.join(', ')}. A Decision Watch (DW-...) is read with list_decision_watches.`);
  const mk = kind as mirror.MirrorKind;
  const spec = mirror.KINDS[mk];
  const shape = SHAPE[kind];
  const selects = guards.writable(kind)?.selects ?? (kind === 'layer0' ? { Status: ['pending_builder_input', 'completed', 'voided'] } : {});
  const warnings: string[] = [];

  const limitRaw = args.limit === undefined ? LIMIT_DEFAULT : Number(args.limit);
  if (!Number.isInteger(limitRaw) || limitRaw < 1) throw new McpError('bad_argument', `"limit" must be a whole number from 1 to ${LIMIT_MAX}.`);
  const limit = Math.min(limitRaw, LIMIT_MAX);
  if (limitRaw > LIMIT_MAX) warnings.push(`"limit" ${limitRaw} is over the maximum; ${LIMIT_MAX} were asked for instead.`);
  const offset = args.offset === undefined ? 0 : Number(args.offset);
  if (!Number.isInteger(offset) || offset < 0) throw new McpError('bad_argument', '"offset" must be a whole number, 0 or more.');
  const order = args.order === undefined ? (typeof args.search === 'string' && args.search.trim() ? 'relevance' : 'newest') : String(args.order);
  if (!['newest', 'oldest', 'status_age', 'relevance'].includes(order)) throw new McpError('bad_argument', '"order" must be newest, oldest or status_age.');

  /* ---- the filters, as SQL: every value a bound parameter ---- */
  const cols = await mirror.columnsOf(mk);
  const where: string[] = [];
  const params: unknown[] = [];
  const filters = args.filters && typeof args.filters === 'object' && !Array.isArray(args.filters) ? (args.filters as Record<string, unknown>) : {};
  if (args.filters !== undefined && !(args.filters && typeof args.filters === 'object' && !Array.isArray(args.filters))) {
    throw new McpError('bad_argument', '"filters" must be an object: { "<field>": value or [values] }.');
  }
  for (const [name, raw] of Object.entries(filters)) {
    let values = list(raw);
    if (!values.length) {
      warnings.push(`Filter "${name}" had no value and was not applied.`);
      continue;
    }
    const isColumn = (COLUMNS as readonly string[]).includes(name);
    if (isColumn && !cols.has(name)) {
      // 13 Oct 2026: this pushed the value as a parameter and then wrote a bare
      // `false` that never used it, so Postgres refused the whole read ("bind
      // message supplies 1 parameters, but prepared statement requires 0") and
      // North Star's builder_profiles lookup by builder_id raised an incident
      // (NS Agent Delivery execution 35051). A missing column matches nothing,
      // with no parameter, and the warning names the column to use instead.
      const hint = kind === 'builder_profiles' && name === 'builder_id' ? ' A builder profile is keyed on its Slack user id: filter on natural_id (or the user_id field) instead.' : '';
      warnings.push(`"${name}" is not a column ${spec.table} has (it has ${COLUMNS.filter((c) => cols.has(c)).join(', ')}), so this filter matches nothing.${hint}`);
      where.push('false');
      continue;
    }
    if (!isColumn) {
      const seen = await query(`SELECT 1 FROM ${spec.table} WHERE fields ? $1 LIMIT 1`, [name]);
      if (!seen.rowCount) warnings.push(`No ${kind} row carries a field called "${name}" (field names are case- and space-exact), so this filter matches nothing.`);
      const allowed = selects[name];
      if (allowed) {
        values = values.map((v) => allowed.find((a) => a.toLowerCase() === v.toLowerCase()) ?? v);
        const bad = values.filter((v) => !allowed.includes(v));
        if (bad.length) warnings.push(`"${name}" ${bad.map((b) => `"${b}"`).join(', ')} is not one of ${allowed.join(', ')}.`);
      }
    }
    if (name === 'builder_id') {
      const resolved = builderIdValues(values);
      values = resolved.values;
      for (const id of resolved.check) {
        const held = await query(`SELECT 1 FROM ${spec.table} WHERE builder_id = $1 LIMIT 1`, [id]);
        if (!held.rowCount) warnings.push(`"builder_id" ${id} is a Slack id no ${kind} row is held under and no builder name matches, so it finds nothing. That does not mean this person has no ${kind}: try lane_id or search.`);
      }
    }
    params.push(values);
    const p = `$${params.length}::text[]`;
    // 7 Dec 2026 (Genie on the Genie Builder thread): a Codex row is keyed on its Submission ID, so a
    // natural_id lookup by the CODEX- id everyone quotes found nothing and read as "total 0" for an
    // approved log. On codex, natural_id also matches the Codex Entry ID.
    if (isColumn && kind === 'codex' && name === 'natural_id') where.push(`(natural_id::text = ANY(${p}) OR fields->>'Codex Entry ID' = ANY(${p}))`);
    else if (isColumn) where.push(cols.has(name) ? `${name}::text = ANY(${p})` : 'false');
    else {
      params.push(name);
      where.push(`fields->>$${params.length} = ANY(${p})`);
    }
  }

  /*
   * filters_gte / filters_lte (2026-09-24): the REST lookup's gte. and lte.,
   * and the same rule — a **string** comparison, so ISO dates compare
   * correctly as text, and refused on `id`, the one numeric thing here, rather
   * than being quietly wrong on it. A column name addresses the column
   * (created_time and updated_at included); anything else is a blob field.
   */
  const RANGE_COLUMNS = ['natural_id', 'builder_id', 'lane_id', 'table_id', 'created_time', 'updated_at'];
  for (const [arg, op] of [['filters_gte', '>='], ['filters_lte', '<=']] as const) {
    const raw = args[arg];
    if (raw === undefined) continue;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new McpError('bad_argument', `"${arg}" must be an object: { "<field>": "<value>" }.`);
    for (const [name, v] of Object.entries(raw as Record<string, unknown>)) {
      if (name === 'id') throw new McpError('bad_argument', `"${arg}" compares as text and is refused on "id", which is a number — filter on "id" exactly, or on created_time / a date field.`);
      if (v === null || v === undefined || typeof v === 'object') throw new McpError('bad_argument', `"${arg}.${name}" must be one value, compared as text (e.g. "2026-09-23").`);
      const value = String(v);
      if (RANGE_COLUMNS.includes(name)) {
        if (name !== 'created_time' && name !== 'updated_at' && !cols.has(name)) {
          warnings.push(`"${name}" is not a column ${spec.table} has, so this ${arg} filter matches nothing.`);
          where.push('false');
          continue;
        }
        params.push(value);
        where.push(`${name}::text ${op} $${params.length}`);
      } else {
        const seen = await query(`SELECT 1 FROM ${spec.table} WHERE fields ? $1 LIMIT 1`, [name]);
        if (!seen.rowCount) warnings.push(`No ${kind} row carries a field called "${name}" (field names are case- and space-exact), so this ${arg} filter matches nothing.`);
        params.push(name, value);
        where.push(`fields->>$${params.length - 1} ${op} $${params.length}`);
      }
    }
  }

  const statusNot = list(args.status_not);
  if (statusNot.length) {
    if (!shape.status) warnings.push(`${kind} has no status field, so "status_not" was not applied.`);
    else {
      params.push(statusNot, shape.status);
      // IS DISTINCT FROM, so a row that never had a status still counts as not-closed.
      where.push(`NOT (fields->>$${params.length} = ANY($${params.length - 1}::text[]) AND fields->>$${params.length} IS NOT NULL)`);
    }
  }

  const colList = ['id', 'natural_id', ...['builder_id', 'lane_id', 'table_id'].map((c) => (cols.has(c) ? c : `NULL::text AS ${c}`)), 'created_time', 'updated_at', 'fields'].join(', ');
  const base =
    kind === 'loops'
      ? `SELECT * FROM (SELECT DISTINCT ON (COALESCE(natural_id, 'row:' || id)) ${colList} FROM ${spec.table}
           ORDER BY COALESCE(natural_id, 'row:' || id), updated_at DESC, id DESC) one`
      : `SELECT ${colList} FROM ${spec.table}`;
  const r = await query<Row>(`${base}${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, params);
  let rows = r.rows.map((x) => ({ ...x, id: Number(x.id) })) as (Row & { match_score?: number; matched_terms?: string[] })[];

  /* ---- the search ---- */
  const search = typeof args.search === 'string' ? args.search.trim() : '';
  const words = searchTokens(search);
  if (search && !words.length) warnings.push(`"${search}" has no word over two characters that is not a stopword, so nothing was searched for.`);
  if (words.length) {
    rows = rows
      .map((row) => {
        const hay = [...shape.search.map((f) => str(row.fields[f])), str(row.natural_id)].join(' ').toLowerCase();
        const hits = words.filter((w) => hay.includes(w));
        return { ...row, match_score: Math.round((hits.length / words.length) * 100) / 100, matched_terms: hits };
      })
      .filter((row) => row.match_score > 0);
  }

  /* ---- the order ---- */
  const dateOf = (row: Row) => (shape.date ? str(row.fields[shape.date]) : '') || row.created_time || row.updated_at || '';
  const RANK: Record<string, number> = { 'In Progress': 0, Open: 1, Closed: 2 };
  const byNewest = (a: Row, b: Row) => dateOf(b).localeCompare(dateOf(a)) || b.id - a.id;
  if (order === 'relevance' && words.length) rows.sort((a, b) => (b.match_score! - a.match_score!) || byNewest(a, b));
  else if (order === 'oldest') rows.sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || a.id - b.id);
  else if (order === 'status_age') {
    // The router's order: In Progress, then Open, oldest first within each.
    const rank = (row: Row) => (shape.status ? RANK[str(row.fields[shape.status]) || 'Open'] ?? 9 : 9);
    rows.sort((a, b) => rank(a) - rank(b) || dateOf(a).localeCompare(dateOf(b)) || a.id - b.id);
  } else rows.sort(byNewest);

  /* ---- counts over the whole filtered set ---- */
  const tally = (get: (row: Row) => string) => {
    const m: Record<string, number> = {};
    for (const row of rows) {
      const k = get(row) || '(none)';
      m[k] = (m[k] ?? 0) + 1;
    }
    return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]));
  };
  const counts: Record<string, Record<string, number>> = {};
  if (shape.status) counts.by_status = tally((row) => str(row.fields[shape.status!]));
  if (shape.lane) counts.by_lane = tally((row) => str(row.fields[shape.lane!]) || (row.lane_id ?? ''));
  if (cols.has('builder_id')) counts.by_builder = tally((row) => row.builder_id ?? '');

  let fieldsArg: unknown = args.fields;
  if (typeof fieldsArg === 'string' && fieldsArg.trim().startsWith('[')) {
    try { fieldsArg = JSON.parse(fieldsArg); } catch { /* left as one name */ }
  }
  const wanted = Array.isArray(fieldsArg) ? (fieldsArg as unknown[]).map(String) : typeof fieldsArg === 'string' && fieldsArg ? [fieldsArg] : [];
  const full = args.full === true;
  const pageCount = Math.max(0, Math.min(limit, rows.length - offset));
  const clipAt = pageCount <= 1 ? CLIP_ONE : CLIP_LIST;
  let clipped = 0;
  const shapeFields = (f: Record<string, unknown>): Record<string, unknown> => {
    if (full) return f;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(f)) {
      if (wanted.length && !wanted.includes(k)) {
        // Named fields only: the others are left out, except the short ones that identify the row.
        if (typeof v === 'string' && v.length <= 80) out[k] = v;
        continue;
      }
      const c = wanted.includes(k) ? v : clipValue(v, clipAt);
      if (c !== v) clipped += 1;
      out[k] = c;
    }
    return out;
  };
  const pageRows = rows.slice(offset, offset + limit).map((row) => ({
    id: row.id,
    natural_id: row.natural_id,
    ...(cols.has('builder_id') ? { builder_id: row.builder_id } : {}),
    ...(cols.has('lane_id') ? { lane_id: row.lane_id } : {}),
    ...(cols.has('table_id') ? { table_id: row.table_id } : {}),
    created_time: row.created_time,
    updated_at: row.updated_at,
    ...(row.match_score !== undefined ? { match_score: row.match_score, matched_terms: row.matched_terms } : {}),
    ...(pageCount <= 1 && latestDecisions(row.fields.decision_log).length ? { latest_decisions: latestDecisions(row.fields.decision_log) } : {}),
    fields: shapeFields(row.fields),
  }));

  return {
    kind,
    total: rows.length,
    returned: pageRows.length,
    offset,
    truncated: offset + pageRows.length < rows.length,
    order: order === 'relevance' ? 'best match first, then newest' : order,
    ...(words.length ? { searched_words: words } : {}),
    counts,
    rows: pageRows,
    page_url: pageUrl(kind),
    ...(kind === 'loops' ? { note: 'One row per loop_id, the most recently written — the rule the Open loops page counts by.' } : {}),
    ...(clipped ? { fields_cut: `${clipped} long field value(s) were cut at ${clipAt} characters to keep this answer small. Ask again with fields: ["Field Name"] for those fields whole, or full: true for every field whole (one row at a time).` } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}
