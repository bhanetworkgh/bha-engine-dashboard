/**
 * `nudge_outstanding`: one DM per person listing EVERYTHING they hold (4 Dec 2026, Destiny).
 *
 * Jason asked on 3 Dec for Jegan and Kavin to be nudged "on all outstanding decision watches and loops". Genie
 * tried three times and never finished: Jegan holds 145 open loops and 39 watches, and a model reading those
 * through paged tool calls ran out of rounds, cut lists, and once sent a DM with 44 of 145 loops. A complete
 * list is not a judgement, so it is built here, in code, from the tables themselves: every open watch, every
 * escalated watch (still owed), every Open or In Progress loop the person is assignee or working builder on,
 * one line each with its id and a link. Nothing is cut; a list too long for one Slack message goes as numbered
 * parts. The DM itself goes through send_nudge's own handler, so it is sent as Genie on Genie's token and as
 * Bays otherwise, a builder who has left is skipped, and the send is audited exactly as a nudge is.
 */
import { query } from '../pg';
import { isFormerBuilder } from '../sources';
import { audited, sendNudge } from './slackTools';
import type { ToolDefinition } from './tools';

const DASHBOARD = (process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org').replace(/\/$/, '');
/** Slack takes 40,000 characters a message; parts stay well under it. */
export const PART_CHARS = 30_000;
const CLOSED_WATCH = ['answered', 'cancelled', 'moved'];

export interface WatchRow { watch_id: string; status: string; decision: string | null; next_step: string | null; thread_link: string | null; record_id: string | null }
export interface LoopRow { loop_id: string; status: string; what: string | null; source_link: string | null; role: 'assignee' | 'working_builder' }

const clip = (s: string | null | undefined, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
/** Slack link text must not carry its own angle brackets or pipes. */
const safe = (s: string) => s.replace(/[<>|]/g, ' ');

/** What a watch still owes, in a line: the newest line of its next step, else its decision. Pure. */
export function owedOf(w: WatchRow): string {
  const lines = String(w.next_step ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1]?.replace(/^Update \d{4}-\d{2}-\d{2}[^:]*:\s*/i, '');
  return clip(last || w.decision || '(no step written)', 110);
}

export function watchLine(w: WatchRow): string {
  const link = w.thread_link ? ` (<${w.thread_link}|thread>)` : '';
  return `• \`${w.watch_id}\` ${safe(owedOf(w))}${link}`;
}

export function loopLine(l: LoopRow): string {
  const links = [`<${DASHBOARD}/open-loops/${l.loop_id}|loop>`];
  if (l.source_link && /^https:\/\//.test(l.source_link)) links.push(`<${l.source_link}|thread>`);
  const role = l.role === 'working_builder' ? ', you are the working builder' : '';
  return `• \`${l.loop_id}\` [${l.status}${role}] ${safe(clip(l.what, 100))} (${links.join(' · ')})`;
}

/**
 * The whole DM for one person, as one or more parts. Items named in `top` come first under their own heading,
 * then open watches, escalated watches and loops, each in full. Pure.
 */
export function buildMessages(input: { intro: string; watches: WatchRow[]; loops: LoopRow[]; top?: string[] }): { parts: string[]; counts: Record<string, number> } {
  const top = new Set((input.top ?? []).map((x) => x.trim().toUpperCase()).filter(Boolean));
  const isTop = (id: string) => top.has(id.toUpperCase());
  const topLines = [
    ...input.watches.filter((w) => isTop(w.watch_id)).map(watchLine),
    ...input.loops.filter((l) => isTop(l.loop_id)).map(loopLine),
  ];
  const open = input.watches.filter((w) => w.status !== 'escalated' && !isTop(w.watch_id));
  const esc = input.watches.filter((w) => w.status === 'escalated' && !isTop(w.watch_id));
  const loops = input.loops.filter((l) => !isTop(l.loop_id));
  const counts = {
    open_watches: input.watches.filter((w) => w.status !== 'escalated').length,
    escalated_watches: input.watches.filter((w) => w.status === 'escalated').length,
    loops: input.loops.length,
  };
  const sections: Array<[string, string[]]> = [];
  if (topLines.length) sections.push(['*First, please*', topLines]);
  sections.push([`*Open decision watches (${open.length}${topLines.length && counts.open_watches !== open.length ? ' more' : ''})*`, open.length ? open.map(watchLine) : ['• none']]);
  sections.push([`*Escalated, still owed (${esc.length})*`, esc.length ? esc.map(watchLine) : ['• none']]);
  sections.push([`*Open and in progress loops (${loops.length})*`, loops.length ? loops.map(loopLine) : ['• none']]);
  const summary = `${counts.open_watches} open watch${counts.open_watches === 1 ? '' : 'es'}, ${counts.escalated_watches} escalated and ${counts.loops} loop${counts.loops === 1 ? '' : 's'}, every one listed.`;
  const head = `${input.intro.trim()}\n${summary}`;
  // Pack line by line so a part never breaks an item, and each part repeats its section heading.
  const parts: string[] = [];
  let cur = head;
  for (const [heading, lines] of sections) {
    let block = `\n\n${heading}`;
    for (const line of lines) {
      if ((cur + block + '\n' + line).length > PART_CHARS) {
        parts.push(cur + block);
        cur = '';
        block = `${heading} (continued)`;
      }
      block += `\n${line}`;
    }
    cur += block;
  }
  parts.push(cur);
  const n = parts.length;
  return { parts: n === 1 ? parts : parts.map((p, i) => `_Part ${i + 1} of ${n}_\n${p.replace(/^\n+/, '')}`), counts };
}

async function readFor(userId: string): Promise<{ watches: WatchRow[]; loops: LoopRow[] }> {
  const watches = (
    await query<WatchRow>(
      `SELECT watch_id, status, decision, next_step, thread_link, record_id FROM engine_decision_watches
        WHERE owner_user_id = $1 AND NOT fixture AND status <> ALL($2::text[]) ORDER BY created_at`,
      [userId, CLOSED_WATCH],
    )
  ).rows;
  const loops = (
    await query<{ loop_id: string; status: string; what: string | null; source_link: string | null; assignee: string | null; wb: string | null }>(
      `WITH l AS (SELECT DISTINCT ON (natural_id) natural_id, fields FROM engine_loops WHERE natural_id IS NOT NULL ORDER BY natural_id, updated_at DESC)
       SELECT natural_id AS loop_id, fields->>'Status' AS status, fields->>'What' AS what, fields->>'Source Link' AS source_link,
              fields->>'Assignee Slack User ID' AS assignee, fields->>'working_builder' AS wb
         FROM l WHERE fields->>'Status' IN ('Open', 'In Progress')
          AND (fields->>'Assignee Slack User ID' = $1 OR coalesce(fields->>'working_builder', '') ILIKE '%' || $1 || '%')
        ORDER BY (fields->>'Status' = 'In Progress') DESC, natural_id`,
      [userId],
    )
  ).rows;
  return {
    watches,
    loops: loops.map((r) => ({ loop_id: r.loop_id, status: r.status, what: r.what, source_link: r.source_link, role: (r.assignee === userId ? 'assignee' : 'working_builder') as LoopRow['role'] })),
  };
}

export const nudgeOutstanding: ToolDefinition = {
  name: 'nudge_outstanding',
  description:
    'Nudge a person on EVERYTHING they hold, in one DM each (more parts only if one message cannot carry it): every open Decision Watch, every escalated watch under "Escalated, still owed", and every Open or In Progress loop they are assignee or working builder on, one line each with its id and links. Built in code from the full tables, so nothing is cut or sampled. Use it for "nudge X on all outstanding watches and loops" instead of reading lists and writing the DM yourself. people: Slack ids. top: ids (DW-…, LOOP-…) to put first. intro: the opening line in your words (who asked and why). Sent through send_nudge (as Genie on Genie\'s token), audited; dry_run returns the exact text and counts without sending.',
  inputSchema: {
    type: 'object',
    properties: {
      people: { description: 'Slack user ids of the people to nudge.', anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'string' }] },
      intro: { type: 'string', description: 'Opening line, e.g. "Jason asked on 3 Dec for a nudge on everything you hold."' },
      top: { type: 'array', items: { type: 'string' }, description: 'Ids to list first, under "First, please".' },
      thread_link: { type: 'string', description: 'The thread the nudge was asked in.' },
      dry_run: { type: 'boolean' },
      requester_user_id: { type: 'string', description: 'Slack id of the person who asked.' },
    },
    required: ['people', 'intro', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'DM each person a complete list of what they hold' },
  handler: (args, deps) =>
    audited('nudge_outstanding', args, deps, async () => {
      const raw = Array.isArray(args.people) ? args.people : String(args.people ?? '').split(/[\s,;]+/);
      const people = [...new Set(raw.map((x) => String(x).match(/[UW][A-Z0-9]{6,}/)?.[0] ?? '').filter(Boolean))];
      const intro = typeof args.intro === 'string' ? args.intro.trim() : '';
      if (!people.length || !intro) {
        return { outcome: 'refused', detail: !people.length ? 'no_people' : 'no_intro', answer: { ok: false, reason: !people.length ? 'no_people' : 'no_intro', summary: !people.length ? 'Name at least one Slack user id.' : 'Write the opening line (intro).' } };
      }
      const top = Array.isArray(args.top) ? args.top.map(String) : [];
      const results: Record<string, unknown>[] = [];
      for (const userId of people) {
        if (isFormerBuilder(userId)) {
          results.push({ user_id: userId, ok: false, reason: 'no_longer_with_bha' });
          continue;
        }
        const data = await readFor(userId);
        const { parts, counts } = buildMessages({ intro: `<@${userId}>, ${intro}`, ...data, top });
        if (args.dry_run === true) {
          results.push({ user_id: userId, ok: true, dry_run: true, counts, parts: parts.length, text: parts });
          continue;
        }
        const sends: Record<string, unknown>[] = [];
        for (let i = 0; i < parts.length; i += 1) {
          const r = (await sendNudge.handler(
            { recipients: [userId], text: parts[i], thread_link: i === parts.length - 1 ? args.thread_link : undefined, requester_user_id: args.requester_user_id },
            deps,
          )) as Record<string, unknown>;
          sends.push({ part: i + 1, ok: r.ok === true, summary: r.summary, audit_id: r.audit_id, results: r.results });
          if (r.ok !== true) break;
        }
        results.push({ user_id: userId, ok: sends.length === parts.length && sends.every((s) => s.ok), counts, parts: parts.length, sends });
      }
      const ok = results.every((r) => r.ok === true);
      const summary = results
        .map((r) => {
          const c = r.counts as Record<string, number> | undefined;
          const what = c ? `${c.open_watches} open watches, ${c.escalated_watches} escalated, ${c.loops} loops` : '';
          return `<@${r.user_id}>: ${r.reason === 'no_longer_with_bha' ? 'skipped, no longer with BHA' : args.dry_run === true ? `would send ${r.parts} part(s), ${what}` : r.ok ? `sent in ${r.parts} part(s), ${what}` : `NOT fully sent (${what})`}`;
        })
        .join('; ');
      return { outcome: args.dry_run === true ? 'dry_run' : ok ? 'applied' : 'failed', detail: summary, target: people.join(','), answer: { ok, people: results, summary } };
    }),
};

export const NUDGE_OUTSTANDING_WRITE_TOOLS: ToolDefinition[] = [nudgeOutstanding];
