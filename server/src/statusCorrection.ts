/**
 * Status correction, first version (1 Jan 2027, Destiny; Jason accepted the spec in C0ASMPYQLG3 1798813236.724589;
 * Genie Builder gate BG-1798755830789-YPI2). Jason or Destiny starts a line with "Correction:" and names the proof
 * (a loop, a record id or a link). The correction is written on that one P1 loop, added to its open watch, answered
 * with one line in the thread and logged as status_corrected. No proof, or no single loop, gets one question and
 * writes nothing. History is never rewritten: the earlier claim stays where it is and is linked.
 *
 * Read by the order-to-watch pass, so it watches the same channels. STATUS_CORRECTION=off stops it. Genie finding
 * its own wrong answers is not in this version.
 */
import * as decisionWatch from './decisionWatch';
import * as engineEvents from './engineEvents';
import * as engineWrite from './engineWrite';
import { query } from './pg';
import { GENIE_ID, ownWords, permalink } from './postingGuard';
import { scopeWhy } from './p1NudgeFlow';
import { appendTo } from './mcp/writeTools';

type Row = Record<string, unknown>;
type Loop = { id: string; row: string; fields: Row };

const off = (): boolean => process.env.STATUS_CORRECTION?.trim().toLowerCase() === 'off';

/* ------------------------------------------------------------------ reading a correction (pure) */

const HEAD = /^(?:(?:one|two|three|a|status)\s+)?corrections?\b[^:\n]{0,60}:(.*)$/i;
const BULLET = /^\s*(?:[•\-–]|\d+[.)])\s+/;
// Slack's bold and italic marks only: STAGE1_PASSED keeps its underscore.
const unmark = (l: string): string => l.replace(/\*|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '').trim();

/** Each correction in one message: the rest of a "Correction:" line, or each bullet under an empty one. */
export function parse(text: string): string[] {
  const lines = ownWords(text).split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = HEAD.exec(unmark(lines[i]));
    if (!m) continue;
    if (m[1].trim()) { out.push(m[1].trim()); continue; }
    for (let j = i + 1; j < lines.length && BULLET.test(lines[j]); j++) out.push(unmark(lines[j].replace(BULLET, '')));
  }
  return out.filter(Boolean).map((c) => c.slice(0, 900));
}

const REF = /\bLOOP-\d{10,}-[A-Z0-9]{4}\b|\b[A-Z0-9]{4}\b/g;
export const loopCodes = (s: string, known: ReadonlySet<string>): string[] =>
  [...new Set((s.replace(/https?:\/\/[^\s|>]+/g, ' ').match(REF) ?? []).map((r) => (r.startsWith('LOOP-') ? r.slice(-4) : r)).filter((r) => known.has(r)))];
export const proofIn = (s: string): string[] =>
  [...new Set([...(s.match(/\b(?:EV|INC|DW|CODEX|FA|REP|MS)-[A-Z0-9][A-Z0-9.-]*[A-Z0-9]\b/g) ?? []), ...(s.match(/https?:\/\/[^\s|>]+/g) ?? [])])];

/* ------------------------------------------------------------------ acting on it */

export interface Deps {
  replies: (channel: string, thread: string, oldest: string) => Promise<{ ok: true; messages: Row[] } | { ok: false; error: string }>;
  say: (channel: string, thread: string, text: string) => Promise<{ ok: boolean; error?: string }>;
}
export interface Where { channel: string; thread: string; ts: string; author: string; now: Date }

async function allLoops(): Promise<Map<string, Loop>> {
  const r = await query<Loop>(`SELECT DISTINCT ON (natural_id) natural_id AS id, id::text AS row, fields FROM engine_loops ORDER BY natural_id, updated_at DESC NULLS LAST`);
  const out = new Map<string, Loop>();
  const twice = new Set<string>();
  for (const l of r.rows) {
    const code = String(l.id).slice(-4);
    if (/^\d+$/.test(code)) continue;
    if (out.has(code)) twice.add(code);
    out.set(code, l);
  }
  for (const c of twice) out.delete(c);
  return out;
}

/** The claim being corrected: Genie's latest earlier message in the thread, one naming the loop first. */
async function earlierClaim(deps: Deps, w: Where, code: string): Promise<{ link: string; text: string } | null> {
  if (w.thread === w.ts) return null;
  const got = await deps.replies(w.channel, w.thread, '0');
  if (!got.ok) return null;
  const genie = got.messages.filter((m) => (m.user === GENIE_ID || m.bot_id) && Number(m.ts) < Number(w.ts)).sort((a, b) => Number(b.ts) - Number(a.ts));
  const m = genie.find((x) => String(x.text ?? '').includes(code)) ?? genie[0];
  return m ? { link: permalink(w.channel, String(m.ts), w.thread), text: String(m.text ?? '').slice(0, 600) } : null;
}

export async function handle(deps: Deps, w: Where, text: string): Promise<{ corrected: number; asked: number; failed: string[] }> {
  const out = { corrected: 0, asked: 0, failed: [] as string[] };
  if (off()) return out;
  const found = parse(text);
  if (!found.length) return out;
  const source = permalink(w.channel, w.ts, w.thread);
  const claimed = await engineEvents.record({ event_type: 'status_correction_read', subject_id: `${w.channel}/${w.ts}`, lane: 'GENIE', actor: w.author, source_ref: source, dedupe_key: `status_correction:${w.channel}:${w.ts}`, detail: { corrections: found.length } });
  if (!claimed.recorded) return out;
  const loops = await allLoops();
  const known = new Set(loops.keys());
  const lines: string[] = [];
  const ask = (why: string, c: string) => { out.asked++; lines.push(`I have not recorded the correction "${c.slice(0, 140)}": ${why}.`); };
  for (const [i, correction] of found.entries()) {
    const named = loopCodes(correction, known);
    const proof = proofIn(correction);
    if (!named.length && !proof.length) { ask('it names no proof. Post it again with a loop, a record id or a link', correction); continue; }
    const codes = named.length ? named : loopCodes(ownWords(text), known);
    if (codes.length !== 1) { ask(codes.length ? `say which one loop it corrects (${codes.join(', ')})` : 'say which loop it corrects', correction); continue; }
    const loop = loops.get(codes[0]) as Loop;
    if (!scopeWhy(loop.fields)) { ask(`${codes[0]} is not a P1 loop, and this version records P1 corrections only`, correction); continue; }
    const claim = await earlierClaim(deps, w, codes[0]);
    const day = w.now.toISOString().slice(0, 10);
    const line = `${day} (engine): STATUS CORRECTED by <@${w.author}>: ${correction} Proof: ${proof.join(', ') || loop.id}. Correction: ${source}.${claim ? ` Earlier claim: ${claim.link}` : ' No earlier claim found in the thread.'}`;
    try {
      const log = appendTo(loop.fields.decision_log, [line]);
      if (!log.ok) throw new Error(log.message);
      await engineWrite.patchRecord('loops', loop.row, { decision_log: log.value }, { endpoint: 'timer:status_correction', method: 'TIMER', key_label: 'in-process', t0: Date.now() }, loop.id);
      loop.fields = { ...loop.fields, decision_log: log.value };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      out.failed.push(`${source}: ${error}`);
      lines.push(`I could not record the correction on ${codes[0]}: ${error}`);
      continue;
    }
    const watches = (await query<{ watch_id: string }>(`SELECT watch_id FROM engine_decision_watches WHERE status = 'watching' AND NOT fixture AND record_id = $1`, [loop.id])).rows;
    const updated: string[] = [];
    const missed: string[] = [];
    for (const x of watches) {
      const u = await decisionWatch.update(x.watch_id, w.author, { next_step: `Status correction ${day}: ${correction}`.slice(0, 900) }, { append: true }, w.now);
      (u.ok ? updated : missed).push(x.watch_id);
    }
    await engineEvents.record({ event_type: 'status_corrected', subject_id: loop.id, lane: 'GENIE', actor: w.author, source_ref: source, dedupe_key: `status_corrected:${w.channel}:${w.ts}:${i}`, detail: { correction, proof, claim, thread: permalink(w.channel, w.thread), watches: updated } });
    out.corrected++;
    lines.push(`Status corrected on ${codes[0]}: ${correction}${updated.length ? ` (also on ${updated.join(', ')})` : ''}${missed.length ? ` I could not add it to ${missed.join(', ')}.` : ''}`);
  }
  const said = await deps.say(w.channel, w.thread, lines.join('\n'));
  if (!said.ok) out.failed.push(`${source}: reply not posted: ${said.error}`);
  return out;
}
