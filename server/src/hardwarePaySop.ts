/**
 * Destiny's hardware-pay SOP as code (7 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796660616.077389, gate
 * BG-1796661501917-FLIO: extend SOP 1a8ec9d1, with 53fe491c's share-of-day note wording).
 *
 * "Run Destiny hardware-pay SOP on loop X" for a VFARM_HARDWARE (or HARDWARE_PAY) loop, read only:
 *   1. scope   a loop in neither is refused, no check run.
 *   2. lane    the lane owner against the loop's assignee: a mismatch fails, naming both. The lane-owner rule
 *              makes the owner the assignee and the one doing the work the working builder.
 *   3. evidence EV records on the loop, and Slack files in the loop's proof threads posted by its executor or
 *              owner. A Drive link is counted and named, never accepted.
 *   4. done    each item the loop says it needs (its `Done Definition`, else read from its What: a video, a
 *              photo, and always a one-line text summary) against that evidence, each missing item by name.
 * Output: pass or fail, and a suggested note: HOLD (what is missing), PARTIAL RELEASE (a share of a day, in
 * proportion to the items met), FULL RELEASE (every check passes and the owner is settled). It changes no pay
 * and no loop; Destiny or Treasury approves and applies. Every run is one `hardware_pay_sop_run` event.
 *
 * Matching is by kind: a photo counts toward a photo item, never which photo is which. That is for the reviewer.
 */
import { query } from './pg';
import * as slack from './slack';
import * as engineEvents from './engineEvents';
import { LANE_OWNERS } from './writeGuards';
import { parseLink } from './chargeGate';

export const SCOPE_TAGS = ['VFARM_HARDWARE', 'HARDWARE_PAY'] as const;
export type ArtifactKind = 'photo' | 'video' | 'text';
export interface DoneItem { item: string; kind: ArtifactKind }
export interface Artifact { source: 'ev' | 'slack'; id: string; kind: ArtifactKind | 'other'; name: string; link: string | null; by: string | null }
export interface HeldPay { submission_id: string; codex_entry_id: string | null; held_share: number }
export interface LoopFacts {
  loop_id: string;
  lane_tag: string | null;
  tags: string[];
  assignee: string | null;
  working_builder: string | null;
  what: string;
  done_definition: unknown;
}
export type NoteType = 'HOLD' | 'PARTIAL RELEASE' | 'FULL RELEASE';

const KINDS: ArtifactKind[] = ['photo', 'video', 'text'];
const NAME: Record<string, string> = { U0AEW3TBYH1: 'Destiny', U0A9V97949F: 'Jason', U0AF011R821: 'Jegan', U0BNQGG020Y: 'Kavin' };
const who = (id: string | null) => (id ? `${NAME[id] ?? id} (${id})` : 'nobody');
const pct = (share: number) => `${Math.round(share * 100)}%`;

/** The loop's own list, else read from its What. Pure. */
export function doneItems(loop: Pick<LoopFacts, 'what' | 'done_definition'>): { items: DoneItem[]; from: 'done_definition' | 'what' } {
  let raw = loop.done_definition;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = null;
    }
  }
  if (Array.isArray(raw)) {
    const items = raw
      .map((x: any) => ({ item: String(x?.item ?? x?.name ?? '').trim(), kind: String(x?.kind ?? x?.type ?? '').trim().toLowerCase() as ArtifactKind }))
      .filter((x) => x.item && KINDS.includes(x.kind));
    if (items.length) return { items, from: 'done_definition' };
  }
  const w = loop.what || '';
  const items: DoneItem[] = [];
  if (/\b(video|clip|recording)\b/i.test(w)) items.push({ item: 'a video named in the loop', kind: 'video' });
  if (/\b(photos?|pictures?|images?|pics?)\b/i.test(w)) items.push({ item: 'photos named in the loop', kind: 'photo' });
  items.push({ item: 'a one-line text summary of the proof', kind: 'text' });
  return { items, from: 'what' };
}

/** A file's kind from its type and name. Pure. */
export function kindOf(mimetype: string | null | undefined, name: string | null | undefined): Artifact['kind'] {
  const m = (mimetype || '').toLowerCase();
  const n = (name || '').toLowerCase();
  if (m.startsWith('image/') || /\.(jpe?g|png|heic|webp|gif)$/.test(n)) return 'photo';
  if (m.startsWith('video/') || /\.(mp4|mov|m4v|webm|avi)$/.test(n)) return 'video';
  return 'other';
}

/** The four checks and the suggested note. Pure. */
export function assess(loop: LoopFacts, artifacts: Artifact[], held: HeldPay[], driveLinks = 0) {
  const lane = (loop.lane_tag || '').toUpperCase();
  const inScope = SCOPE_TAGS.includes(lane as any) || loop.tags.some((t) => SCOPE_TAGS.includes(String(t).toUpperCase() as any));
  if (!inScope) {
    return { in_scope: false as const, result: 'out_of_scope' as const, message: `${loop.loop_id} is in lane ${loop.lane_tag || 'none'}, not ${SCOPE_TAGS.join(' or ')}. This SOP covers hardware-pay loops only, so no check was run.` };
  }
  const owner = LANE_OWNERS.VFARM_HARDWARE;
  const executor = loop.working_builder || loop.assignee;
  const laneOk = loop.assignee === owner;
  const laneCheck = {
    pass: laneOk,
    lane_owner: who(owner),
    assignee: who(loop.assignee),
    executor: who(executor),
    detail: laneOk
      ? `Lane owner ${who(owner)} is the assignee; ${who(executor)} does the work.`
      : `Lane owner is ${who(owner)} but the loop is assigned to ${who(loop.assignee)}. Settle it: the owner as assignee and the one doing the work as working builder, or change the owner.`,
  };

  const { items, from } = doneItems(loop);
  const pool: Record<string, Artifact[]> = { photo: [], video: [], text: [] };
  for (const a of artifacts) if (a.kind !== 'other') pool[a.kind].push(a);
  const met: Array<DoneItem & { by: Artifact }> = [];
  const missing: DoneItem[] = [];
  for (const it of items) {
    const a = pool[it.kind].shift();
    if (a) met.push({ ...it, by: a });
    else missing.push(it);
  }
  const evidenceCheck = {
    pass: artifacts.some((a) => a.kind !== 'other'),
    counted: artifacts.filter((a) => a.kind !== 'other').map((a) => ({ source: a.source, id: a.id, kind: a.kind, name: a.name, link: a.link })),
    drive_links_not_counted: driveLinks,
    detail: `${artifacts.filter((a) => a.kind !== 'other').length} artifact(s) on record${driveLinks ? `; ${driveLinks} Drive link(s) seen and not counted (Drive alone is not proof)` : ''}.`,
  };
  const doneCheck = {
    pass: missing.length === 0,
    from,
    required: items.map((i) => `${i.item} (${i.kind})`),
    met: met.map((m) => `${m.item}: ${m.by.source === 'ev' ? m.by.id : m.by.name}`),
    missing: missing.map((m) => `${m.item} (${m.kind})`),
  };

  const totalHeld = held.reduce((s, h) => s + h.held_share, 0);
  const heldLine = held.length ? held.map((h) => `${pct(h.held_share)} of a day on ${h.codex_entry_id ?? h.submission_id}`).join(', ') : null;
  const fraction = items.length ? met.length / items.length : 0;
  let note_type: NoteType;
  if (!laneOk || met.length === 0) note_type = 'HOLD';
  else if (missing.length) note_type = 'PARTIAL RELEASE';
  else note_type = 'FULL RELEASE';
  const missingText = missing.map((m) => m.item).join('; ');
  const date = new Date().toISOString().slice(0, 10);
  let note: string;
  if (note_type === 'FULL RELEASE') {
    note = `${date} (Destiny): FULL RELEASE. Proof is sufficient against ${loop.loop_id}'s done definition (${doneCheck.met.join('; ')}). Release ${heldLine ?? 'the held share (no held pay found on record for this loop)'}.`;
  } else if (note_type === 'PARTIAL RELEASE') {
    const release = Math.round((totalHeld * fraction) * 20) / 20;
    note = `${date} (Destiny): PARTIAL RELEASE. ${met.length} of ${items.length} required items are on record (${doneCheck.met.join('; ')}). Release ${heldLine ? `${pct(release)} of a day of the ${pct(totalHeld)} held (${heldLine})` : 'a share of the held pay (no held pay found on record for this loop)'}; ${heldLine ? `${pct(Math.max(0, totalHeld - release))} of a day stays` : 'the rest stays'} held until ${missingText} is on record.`;
  } else {
    const why = !laneOk ? `the owner is not settled (${laneCheck.detail})${missing.length ? ` and ${missingText} is not on record` : ''}` : `${missingText} is not on record`;
    note = `${date} (Destiny): HOLD. ${heldLine ? `${heldLine} stays held` : 'Pay stays held'} because ${why}. Post them as Slack files in the loop's thread or save them as EV records on ${loop.loop_id}${driveLinks ? '; Drive links alone do not count' : ''}.`;
  }
  const pass = laneOk && missing.length === 0;
  return {
    in_scope: true as const,
    result: pass ? ('pass' as const) : ('fail' as const),
    checks: { scope: { pass: true, lane: lane || loop.tags.join(',') }, lane: laneCheck, evidence: evidenceCheck, done: doneCheck },
    missing: doneCheck.missing,
    held_pay: held.map((h) => ({ submission_id: h.submission_id, codex_entry_id: h.codex_entry_id, held: pct(h.held_share) })),
    suggested_note: { type: note_type, text: note },
  };
}

/** A message's text names this loop: its id or its last four. Pure. */
export function namesLoop(text: string, loopId: string): boolean {
  const tail = loopId.slice(-4);
  return text.includes(loopId) || new RegExp(`\\b${tail}\\b`).test(text);
}

async function threadArtifacts(link: string, loop: LoopFacts, accept: Set<string>): Promise<{ artifacts: Artifact[]; drive: number; error: string | null }> {
  const l = parseLink(link);
  if (!l) return { artifacts: [], drive: 0, error: `not a Slack message link: ${link}` };
  const r = await slack.botCall('conversations.replies', { channel: l.channel, ts: l.thread_ts ?? l.ts, limit: 200 }, 'form');
  if (!r.ok) return { artifacts: [], drive: 0, error: `${l.channel} ${l.thread_ts ?? l.ts}: ${r.error}` };
  const out: Artifact[] = [];
  let drive = 0;
  for (const m of (r.messages as any[]) ?? []) {
    if (m.bot_id || !m.user || !accept.has(m.user)) continue;
    const text = String(m.text ?? '');
    if (/drive\.google\.com|docs\.google\.com/.test(text)) drive += 1;
    for (const f of (m.files as any[]) ?? []) {
      out.push({ source: 'slack', id: String(f.id), kind: kindOf(f.mimetype, f.name), name: String(f.name ?? f.title ?? f.id), link: f.permalink ?? null, by: m.user });
    }
    if (namesLoop(text, loop.loop_id) && text.replace(/<[^>]+>/g, '').trim().length >= 20) {
      out.push({ source: 'slack', id: String(m.ts), kind: 'text', name: text.slice(0, 120), link: `https://bayshorizonnetwork.slack.com/archives/${l.channel}/p${String(m.ts).replace('.', '')}`, by: m.user });
    }
  }
  return { artifacts: out, drive, error: null };
}

/** The tool's work: read the loop, its proof and held pay, assess, and log the run. */
export async function run(args: { loop_id: string; threads?: string[]; actor?: string | null }) {
  const loopId = String(args.loop_id || '').trim();
  const res = await query<any>(`SELECT natural_id, fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [loopId]);
  if (!res.rows[0]) return { ok: false, reason: 'not_found', message: `No loop ${loopId}.` };
  const f = res.rows[0].fields ?? {};
  const asList = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? v.split(/[,\s]+/).filter(Boolean) : []);
  const loop: LoopFacts = {
    loop_id: loopId,
    lane_tag: f.lane_tag ?? null,
    tags: asList(f.tags),
    assignee: f['Assignee Slack User ID'] ?? null,
    working_builder: f.working_builder ?? null,
    what: String(f.What ?? ''),
    done_definition: f['Done Definition'] ?? null,
  };
  const pre = assess(loop, [], []);
  if (!pre.in_scope) {
    await log(loopId, 'out_of_scope', null, [], args.actor);
    return { ok: false, reason: 'out_of_scope', message: pre.message };
  }
  const threads = [...new Set([f['Source Link'], ...asList(f['Proof Thread']), ...(args.threads ?? [])].filter((x): x is string => typeof x === 'string' && x.startsWith('https://')))];
  const accept = new Set([loop.assignee, loop.working_builder, LANE_OWNERS.VFARM_HARDWARE].filter((x): x is string => !!x));
  const artifacts: Artifact[] = [];
  const unread: string[] = [];
  let drive = 0;
  for (const t of threads) {
    const r = await threadArtifacts(t, loop, accept);
    artifacts.push(...r.artifacts);
    drive += r.drive;
    if (r.error) unread.push(r.error);
  }
  const ev = await query<any>(`SELECT evidence_id, title, content_type, file_name, text FROM engine_evidence WHERE loop_id = $1 AND NOT test ORDER BY saved_at`, [loopId]);
  for (const e of ev.rows) {
    const k = kindOf(e.content_type, e.file_name);
    artifacts.push({ source: 'ev', id: e.evidence_id, kind: k === 'other' ? 'text' : k, name: e.title, link: `https://dashboard.bhanetwork.org/evidence?id=${e.evidence_id}`, by: null });
  }
  const pay = await query<any>(
    `SELECT p.submission_id, p.codex_entry_id, p.held_share::float AS held_share FROM engine_pay_notes p
       LEFT JOIN engine_codex_submissions c ON c.natural_id = p.submission_id
      WHERE p.held_share > 0 AND (p.release_condition ILIKE $2 OR c.fields::text ILIKE $2 OR p.reason_note ILIKE $2)`,
    [loopId, `%${loopId}%`],
  );
  const out = assess(loop, artifacts, pay.rows as HeldPay[], drive);
  if (!out.in_scope) return { ok: false, reason: 'out_of_scope', message: out.message };
  const runId = await log(loopId, out.result, out.suggested_note.type, out.missing, args.actor);
  return {
    ok: true,
    loop_id: loopId,
    run_event_id: runId,
    ...out,
    threads_read: threads.length - unread.length,
    threads_unread: unread,
    writes: 'None. This changes no pay and no loop: Destiny or Treasury approves the note and applies it.',
  };
}

async function log(loopId: string, result: string, noteType: string | null, missing: string[], actor?: string | null): Promise<number | null> {
  try {
    const r = await engineEvents.record({ event_type: 'hardware_pay_sop_run', subject_id: loopId, lane: 'VFARM_HARDWARE', actor: actor ?? null, detail: { loop_id: loopId, result, note_type: noteType, missing, at: new Date().toISOString() } });
    return r.id;
  } catch {
    return null;
  }
}
