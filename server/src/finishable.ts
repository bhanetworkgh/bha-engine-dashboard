/**
 * What one person can finish today (26 Dec 2026, Destiny): every open loop of theirs, each in exactly one bucket, so a
 * daily session never starts from the 40 oldest rows of read_open_loops. It reads the database only (no model, no
 * Slack, no GitHub), so it answers in one quick call, and it closes and changes nothing. "ready_to_close" is what the
 * loop-closure helper already found; check_loop_closure is still asked before anything is called closed.
 */
import { query } from './db';
import { blockersNamed, type Person } from './blockerAlerts';
import * as decisionClose from './decisionClose';
import { isP1, readsAsBuild } from './buildRecordGates';
import { ADMIN_IDS } from './writeGuards';
import { FORMER_BUILDERS } from './sources';

type Obj = Record<string, unknown>;
const str = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v));
const clip = (s: string, n: number): string => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

export const BUCKETS = ['ready_to_close', 'nothing_recorded_blocking', 'your_decision', 'likely_build_work', 'blocked', 'waiting_on_person', 'waiting_until_date'] as const;
export type Bucket = (typeof BUCKETS)[number];
/** Buckets the asker can act on today: their rows carry the next step. */
const ACTIONABLE: ReadonlySet<Bucket> = new Set(['ready_to_close', 'nothing_recorded_blocking', 'your_decision']);
/** The loops are held under this as the MCP sends them (indented), so a 40,000-character reader gets every one. */
export const MAX_CHARS = 36_000;
const sent = (v: unknown): number => JSON.stringify(v, null, 2).length;

export interface Extra {
  people: Person[];
  /** Open Decision Watches on the loop, by owner id. */
  watches: Array<{ id: string; owner: string }>;
  /** The closure helper found it finished; a link when its close is already proposed. */
  ready: { link?: string } | null;
  today: string;
}

export interface Item {
  loop_id: string;
  bucket: Bucket;
  what: string;
  status: string;
  lane: string;
  p1?: true;
  due?: string;
  days_late?: number;
  waiting_on?: string;
  next?: string;
  has_pr?: true;
  close_link?: string;
}

const dayOf = (v: unknown): string | null => /^\d{4}-\d{2}-\d{2}/.exec(str(v).trim())?.[0] ?? null;
const logOf = (f: Obj): string[] => (Array.isArray(f.decision_log) ? f.decision_log.map(str) : str(f.decision_log) ? [str(f.decision_log)] : []);
const EMPTY = /^(?:none|nothing|no|n\/a|-)?\.?$/i;

/** One open loop of `asker`, placed. Pure. */
export function classify(loopId: string, f: Obj, asker: string, x: Extra): Item {
  const due = dayOf(f['Due Date']);
  const late = due && due < x.today ? Math.round((Date.parse(x.today) - Date.parse(due)) / 86_400_000) : 0;
  const what = str(f.What);
  const base = { loop_id: loopId, what, status: str(f.Status), lane: str(f.lane_tag), ...(isP1(f) ? { p1: true as const } : {}), ...(due ? { due } : {}), ...(late ? { days_late: late } : {}), ...(/github\.com\/bhanetworkgh\/[^/\s"]+\/pull\/\d+/i.test(JSON.stringify(f)) ? { has_pr: true as const } : {}) };
  const next = str(f['Next Step']).trim() || logOf(f).slice(-1)[0] || '';
  const as = (bucket: Bucket, extra: Partial<Item> = {}): Item => ({ ...base, bucket, ...(next && ACTIONABLE.has(bucket) ? { next } : {}), ...extra });

  if (x.ready) return as('ready_to_close', x.ready.link ? { close_link: x.ready.link } : {});

  const blockedBy = str(f['Blocked By']).trim();
  const blocked = EMPTY.test(blockedBy) ? '' : blockedBy;
  const nameOf = (id: string) => x.people.find((p) => p.id === id)?.name ?? id;
  const others = new Set<string>();
  const doing = str(f.working_builder).trim();
  if (doing && doing !== asker && !FORMER_BUILDERS.includes(doing)) others.add(nameOf(doing));
  for (const p of blockersNamed(blocked, x.people)) if (p.id !== asker) others.add(p.name);
  for (const w of x.watches) if (w.owner !== asker && !FORMER_BUILDERS.includes(w.owner)) others.add(`${nameOf(w.owner)} (${w.id})`);

  const needed = decisionClose.neededOf(f);
  const have = new Set(decisionClose.decisionsOf(f).map((d) => d.name.toLowerCase()));
  const owed = needed.filter((n) => !have.has(n.toLowerCase()));
  if (owed.length && ADMIN_IDS.includes(asker)) return as('your_decision', { next: `Decide: ${owed.join('; ')}`, ...(others.size ? { waiting_on: [...others].join(', ') } : {}) });
  if (owed.length) others.add(`Jason or Destiny, to decide ${owed.join('; ')}`);

  if (others.size) return as('waiting_on_person', { waiting_on: [...others].join(', ') + (blocked ? `: ${blocked}` : '') });
  const until = dayOf(f['Unblock Date']);
  if (until && until > x.today) return as('waiting_until_date', { waiting_on: `${until}${blocked ? `: ${blocked}` : ''}` });
  // Named only the asker, or nobody (a part, a vendor, a condition): theirs to unblock, not to finish yet.
  if (blocked) return as('blocked', { waiting_on: blocked });
  return as(readsAsBuild(what) ? 'likely_build_work' : 'nothing_recorded_blocking');
}

/** P1 first, then most days late, then soonest due. Pure. */
export function order(a: Item, b: Item): number {
  return Number(!!b.p1) - Number(!!a.p1) || (b.days_late ?? 0) - (a.days_late ?? 0) || (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.loop_id.localeCompare(b.loop_id);
}

/** Every loop stays in the answer; the text shortens until it fits. Pure. */
export function fit(items: Item[]): Record<Bucket, Item[]> {
  const shape = (what: number, next: number, wait: number) => {
    const out = Object.fromEntries(BUCKETS.map((b) => [b, [] as Item[]])) as Record<Bucket, Item[]>;
    for (const i of [...items].sort(order)) {
      const act = ACTIONABLE.has(i.bucket);
      out[i.bucket].push({ ...i, what: clip(i.what, act ? what : Math.max(40, what / 2)), ...(i.next ? { next: clip(i.next, next) } : {}), ...(i.waiting_on ? { waiting_on: clip(i.waiting_on, wait) } : {}) });
    }
    return out;
  };
  for (const [what, next, wait] of [[110, 200, 160], [90, 120, 100], [70, 80, 70]] as const) {
    const out = shape(what, next, wait);
    if (sent(out) <= MAX_CHARS) return out;
  }
  // Still over: the buckets nobody can act on today give up their text, never a loop.
  const out = shape(50, 40, 50);
  for (const b of BUCKETS) if (!ACTIONABLE.has(b)) out[b] = out[b].map((i) => ({ loop_id: i.loop_id, bucket: i.bucket, what: '', status: '', lane: '', ...(i.p1 ? { p1: true as const } : {}), ...(i.days_late ? { days_late: i.days_late } : {}), ...(i.waiting_on ? { waiting_on: clip(i.waiting_on, 30) } : {}) }));
  for (const b of BUCKETS) if (!ACTIONABLE.has(b)) for (const i of out[b]) for (const k of ['what', 'status', 'lane'] as const) if (!i[k]) delete (i as Partial<Item>)[k];
  return out;
}

export async function read(asker: string, now = new Date()): Promise<Record<string, unknown>> {
  const [loops, people, watches, proposed, pass] = await Promise.all([
    query<{ natural_id: string; fields: Obj }>(
      `WITH l AS (SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id LIKE 'LOOP-%' ORDER BY natural_id, updated_at DESC)
       SELECT natural_id, fields FROM l
        WHERE coalesce(fields->>'Status', '') <> 'Closed' AND (fields->>'Assignee Slack User ID' = $1 OR fields->>'working_builder' = $1)`,
      [asker],
    ),
    query<{ id: string; name: string }>(`SELECT fields->>'user_id' AS id, fields->>'name' AS name FROM engine_builder_profiles WHERE coalesce(fields->>'user_id','') <> ''`),
    query<{ watch_id: string; owner_user_id: string; record_id: string }>(`SELECT watch_id, owner_user_id, record_id FROM engine_decision_watches WHERE status IN ('watching', 'escalated') AND fixture = false AND record_id LIKE 'LOOP-%'`),
    query<{ subject_id: string; link: string | null }>(`SELECT subject_id, detail->>'link' AS link FROM engine_events WHERE event_type = 'loop_close_proposed' AND detail->>'state' = 'open' AND at > now() - interval '14 days'`),
    query<{ at: string; ready: unknown }>(`SELECT at::text AS at, detail->'ready' AS ready FROM engine_events WHERE event_type = 'loop_closure_pass' AND detail->>'state' = 'finished' AND at > now() - interval '36 hours' ORDER BY at DESC LIMIT 1`),
  ]);
  const folks = people.rows.filter((p) => p.name && !FORMER_BUILDERS.includes(p.id));
  const ready = new Map<string, { link?: string }>();
  for (const id of (Array.isArray(pass.rows[0]?.ready) ? pass.rows[0].ready : []) as unknown[]) ready.set(str(id), {});
  for (const p of proposed.rows) ready.set(p.subject_id, p.link ? { link: p.link } : {});
  const today = now.toISOString().slice(0, 10);
  const items = loops.rows.map((l) => classify(l.natural_id, l.fields, asker, { people: folks, watches: watches.rows.filter((w) => w.record_id === l.natural_id).map((w) => ({ id: w.watch_id, owner: w.owner_user_id })), ready: ready.get(l.natural_id) ?? null, today }));
  const buckets = fit(items);
  return {
    ok: true,
    builder_id: asker,
    read_at: now.toISOString(),
    total_open_loops: items.length,
    counts: Object.fromEntries(BUCKETS.map((b) => [b, buckets[b].length])),
    rules: [
      'Every open loop of this person is listed once. Each bucket is sorted P1 first, then most days late.',
      'ready_to_close: the closure helper found the proof complete. Run check_loop_closure before saying it can close.',
      'nothing_recorded_blocking means the record names no blocker, not that the work is done or easy: read the loop before promising it.',
      'likely_build_work is judged from the loop\'s words: it needs code, config or hardware, which a person or Claude Code does.',
      'has_pr: closing it also needs that pull request\'s CI green, or a deploy record holding its commit.',
    ],
    ...buckets,
  };
}
