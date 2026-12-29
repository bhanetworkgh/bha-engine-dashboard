/**
 * P1 milestone coverage (29 Dec 2026, Destiny — Jason's ask in C0ASMPYQLG3 1798494549.265149,
 * LOOP-1798496735295-OH6X). `list_milestones` answered `gaps: []` while P1 loops had no date, because its gap
 * list only looked at gates. This reads every open loop and says which ones marked P1 have neither a live
 * milestone nor a `milestone_exemption`. Read only; it writes and refuses nothing.
 *
 * Marked (Priority or p1) is kept apart from loops that only mention P1 in their words: those are counted for
 * triage and never listed as gaps. Their ids are kept (LOOP-1798574508836-32P5), so each can be decided.
 */
import { query, type Queryable } from './pg';
import { isMarkedP1, isP1 } from './buildRecordGates';

export type LoopRow = { loop_id: string; fields: Record<string, unknown> };
export type Coverage = {
  marked: number;
  covered: string[];
  exempt: string[];
  uncovered: { loop_id: string; due: string | null; assignee: string | null }[];
  text_only: { open: number; uncovered: number; open_ids: string[]; uncovered_ids: string[] };
};

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

/** Pure. `linked` is every loop on a milestone that is not missed or dropped. */
export function coverage(rows: LoopRow[], linked: ReadonlySet<string>): Coverage {
  const out: Coverage = { marked: 0, covered: [], exempt: [], uncovered: [], text_only: { open: 0, uncovered: 0, open_ids: [], uncovered_ids: [] } };
  for (const { loop_id, fields } of rows) {
    if (!['Open', 'In Progress'].includes(str(fields.Status))) continue;
    const exempt = Boolean(str(fields.milestone_exemption));
    if (isMarkedP1(fields)) {
      out.marked += 1;
      if (linked.has(loop_id)) out.covered.push(loop_id);
      else if (exempt) out.exempt.push(loop_id);
      else out.uncovered.push({ loop_id, due: str(fields['Due Date']) || null, assignee: str(fields['Assignee Slack User ID']) || null });
    } else if (isP1(fields)) {
      out.text_only.open += 1;
      out.text_only.open_ids.push(loop_id);
      if (!linked.has(loop_id) && !exempt) {
        out.text_only.uncovered += 1;
        out.text_only.uncovered_ids.push(loop_id);
      }
    }
  }
  return out;
}

/** Pure: the uncovered loops in the shape of the milestone gap list. */
export function gapsFor(c: Coverage): { kind: 'p1_loop_without_milestone'; ref: string; message: string }[] {
  return c.uncovered.map((u) => ({
    kind: 'p1_loop_without_milestone',
    ref: u.loop_id,
    message: `${u.loop_id} is marked P1 and has no live milestone and no milestone_exemption${u.due ? ` (loop due ${u.due})` : ''}.`,
  }));
}

export async function read(q: Queryable['query'] = query): Promise<Coverage> {
  const loops = await q<LoopRow>(
    `SELECT DISTINCT ON (natural_id) natural_id AS loop_id,
            jsonb_build_object('Status', fields->'Status', 'Priority', fields->'Priority', 'p1', fields->'p1', 'What', fields->'What',
              'lane_tag', fields->'lane_tag', 'milestone_exemption', fields->'milestone_exemption', 'Due Date', fields->'Due Date',
              'Assignee Slack User ID', fields->'Assignee Slack User ID') AS fields
       FROM engine_loops WHERE natural_id IS NOT NULL ORDER BY natural_id, updated_at DESC NULLS LAST, id DESC`,
  );
  const ms = await q<{ loop_id: string }>(`SELECT DISTINCT unnest(linked_loops) AS loop_id FROM engine_milestones WHERE status NOT IN ('missed','dropped')`);
  return coverage(loops.rows, new Set(ms.rows.map((r) => r.loop_id)));
}
