/**
 * The document check: a builder's invoice figures against the invoices themselves (24 Dec 2026, Destiny —
 * LOOP-1798118651445-ERC2; Jason in C0ASMPYQLG3 1798119672.505189; SOP 21eba8a7, OCR and Multimodal Evidence
 * Rule Set). `documentRead.ts` proposes what a picture says. This decides, in code, whether it backs the claim.
 *
 * **What is compared with what.** The claim is what the builder typed: this part, this invoice, this line, this
 * much. The other side is the picture of the invoice, read by a model that was shown the picture and nothing
 * else, so it cannot repeat the builder's figure back. A claim is checked field by field: the invoice number,
 * the vendor, the date, the line, the quantity and the amount; then each parts-list row against the sum of its
 * claims; then the total.
 *
 * **One whole read must back the whole claim.** Where the first model's read does not, a second model reads the
 * same picture. Fields are never picked from two reads to make one pass, and where the two read a figure
 * differently the picture is called unclear, never the claim wrong.
 *
 * **Four outcomes**, so a review always ends somewhere (Jason: converge, not stall):
 *   - `pass`: every claim and every parts-list row is backed. The next move is the close.
 *   - `gaps`: something is missing or does not match. Each is named with who owes it.
 *   - `unreadable`: a picture cannot be made out. The exact page and the fix are named.
 *   - `not_checked`: our reader failed. Ours to fix; the builder is asked for nothing.
 *
 * It closes nothing and changes no loop. It does not prove an invoice is genuine, that the part was fitted, or
 * that the parts list it was handed is the right one; `does_not_prove` says so on every answer.
 */
import { query } from './pg';
import * as slack from './slack';
import * as engineEvents from './engineEvents';
import * as media from './mediaRead';
import { uncovered } from './mediaCheck';
import { picturesIn, readPictures, type Asker, type DocLine, type PictureFailure, type PictureRead } from './documentRead';

export const RULE = { tolerance: 1, max_claims: 100, contract: 'bha.document_check.v1', event: 'document_claims_checked' } as const;
export const DOES_NOT_PROVE = 'It does not prove the invoice is genuine, that the part was fitted, or that the parts list it was given is right.';

export interface Claim {
  /** The parts-list row this claim pays for. */
  bom_row?: string | null;
  part: string;
  vendor: string;
  invoice_no: string;
  date?: string | null;
  line_no?: number | null;
  qty?: number | null;
  amount: number;
}
export interface BomRow {
  row: string;
  item: string;
  amount: number;
}
export type Outcome = 'pass' | 'gaps' | 'unreadable' | 'not_checked';

export interface ClaimResult {
  claim: Claim;
  outcome: Outcome;
  /** What failed, in words. Empty on a pass. */
  why: string[];
  /** What the picture says, as read: a candidate until this claim's outcome is pass. */
  read: null | { page: number; model: string; vendor: string | null; number: string | null; date: string | null; line: DocLine | null; matched_as: string | null };
}

const clean = (s: unknown) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const near = (a: number, b: number) => Math.abs(a - b) <= RULE.tolerance;
const money = (n: number) => String(Math.round(n * 100) / 100);

const FILLER = new Set(['AND', 'THE', 'CO', 'COMPANY', 'LTD', 'LIMITED', 'PVT', 'PRIVATE', 'LLP', 'INC', 'MS', 'M']);
const words = (s: unknown) => String(s ?? '').toUpperCase().replace(/\./g, '').split(/[^A-Z0-9]+/).filter((w) => w && !FILLER.has(w));

/** At least half the claimed vendor's words are on the invoice. Pure. */
export function vendorMatches(claimed: string, printed: string | null): boolean {
  const want = words(claimed);
  const have = new Set(words(printed));
  return want.length > 0 && want.filter((w) => have.has(w)).length * 2 >= want.length;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** A printed date as YYYY-MM-DD, day first (the invoices are Indian), or null when it cannot be told. Pure. */
export function dateOf(s: unknown): string | null {
  const t = String(s ?? '').trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  const m = iso ? [t, iso[3], iso[2], iso[1]] : /(\d{1,2})[\s./-]+(\d{1,2}|[A-Za-z]{3,9})[\s.,/-]+(\d{4}|\d{2})(?!\d)/.exec(t);
  if (!m) return null;
  const month = /^\d+$/.test(m[2]) ? Number(m[2]) : MONTHS.indexOf(m[2].slice(0, 3).toUpperCase()) + 1;
  const day = Number(m[1]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Which way of pricing this line gives the claimed amount, or null. Pure. */
export function priceMatch(line: DocLine, docTax: number | null, qty: number | null, amount: number): string | null {
  const tax = 1 + (line.tax_percent ?? docTax ?? 0) / 100;
  const units = line.qty ?? (line.rate && line.amount ? Math.round((line.amount / line.rate) * 1000) / 1000 : null);
  const ways: [string, number][] = [];
  if (qty !== null && line.rate !== null) ways.push([`${qty} x ${line.rate}`, qty * line.rate], [`${qty} x ${line.rate} with ${money((tax - 1) * 100)}% tax`, qty * line.rate * tax]);
  if (line.amount !== null) {
    const share = qty !== null && units ? qty / units : 1;
    const of = share === 1 ? 'the line amount' : `${qty} of ${units} at the line amount`;
    ways.push([of, line.amount * share]);
    // Only where the printed amount is not already with tax.
    const already = line.rate !== null && units !== null && tax > 1 && near(line.amount, line.rate * units * tax);
    if (!already) ways.push([`${of} with ${money((tax - 1) * 100)}% tax`, line.amount * share * tax]);
  }
  return ways.find(([, n]) => near(n, amount))?.[0] ?? null;
}

function lineFor(read: PictureRead, claim: Claim): DocLine | null {
  if (claim.line_no != null) return read.lines.find((l) => l.n === claim.line_no) ?? (read.lines.every((l) => l.n === null) ? (read.lines[claim.line_no - 1] ?? null) : null);
  if (read.lines.length === 1) return read.lines[0];
  const fits = read.lines.filter((l) => priceMatch(l, read.tax_percent, claim.qty ?? null, claim.amount));
  return fits.length === 1 ? fits[0] : null;
}

/** One claim against one read of its invoice. Pure. `figures` is what two reads are compared on. */
export function judgeClaim(claim: Claim, read: PictureRead): { why: string[]; read: NonNullable<ClaimResult['read']>; figures: string } {
  const why: string[] = [];
  const line = lineFor(read, claim);
  let matched_as: string | null = null;
  if (!vendorMatches(claim.vendor, read.vendor)) why.push(`the vendor reads "${read.vendor ?? 'nothing'}", not "${claim.vendor}"`);
  if (claim.date) {
    const want = dateOf(claim.date);
    const got = dateOf(read.date);
    if (!want) why.push(`the claimed date "${claim.date}" is not a date`);
    else if (want !== got) why.push(`the date reads "${read.date ?? 'nothing'}", not ${want}`);
  }
  if (!line) why.push(claim.line_no != null ? `line ${claim.line_no} is not on the invoice as read` : 'which line of the invoice this is cannot be told: give line_no');
  else {
    if (claim.qty != null && line.qty !== null && claim.qty > line.qty) why.push(`${claim.qty} is claimed and the line sold ${line.qty}`);
    matched_as = priceMatch(line, read.tax_percent, claim.qty ?? null, claim.amount);
    if (!matched_as) why.push(`the line reads quantity ${line.qty ?? 'none'}, rate ${line.rate ?? 'none'}, amount ${line.amount ?? 'none'}, tax ${line.tax_percent ?? read.tax_percent ?? 'none'}%, which does not give ${money(claim.amount)}${claim.qty != null ? ` for ${claim.qty}` : ''}`);
  }
  return {
    why,
    read: { page: read.page, model: read.model, vendor: read.vendor, number: read.number, date: read.date, line, matched_as },
    figures: JSON.stringify([dateOf(read.date), line && [line.qty, line.rate, line.amount], read.tax_percent]),
  };
}

const failOutcome = (fs: PictureFailure[]): Outcome => (fs.some((f) => f.fix_by === 'engine') ? 'not_checked' : 'unreadable');

/**
 * One claim against every read of the file's pictures. Pure.
 * `first` and `second` are the two models' reads; `second` is null until it has been asked.
 */
export function settleClaim(claim: Claim, first: PictureRead[], second: PictureRead[] | null, failures: PictureFailure[]): ClaimResult {
  const find = (rs: PictureRead[]) => rs.filter((r) => clean(r.number) && clean(r.number) === clean(claim.invoice_no));
  const tried = [...find(first), ...find(second ?? [])].map((r) => judgeClaim(claim, r));
  const good = tried.find((t) => !t.why.length);
  if (good) return { claim, outcome: 'pass', why: [], read: good.read };
  if (!tried.length) {
    if (failures.length) return { claim, outcome: failOutcome(failures), why: [`invoice ${claim.invoice_no} is not on any page that was read`, ...failures.map((f) => f.message)], read: null };
    const seen = [...new Set(first.map((r) => r.number).filter(Boolean))];
    return { claim, outcome: 'gaps', why: [`no picture of invoice ${claim.invoice_no} is in the file${seen.length ? `; the invoices in it read ${seen.join(', ')}` : ''}`], read: null };
  }
  if (new Set(tried.map((t) => t.figures)).size > 1) {
    return { claim, outcome: 'unreadable', why: [`two reads of page ${tried[0].read.page} give different figures, so a person must look at it or send a clearer photo`, ...tried.map((t) => `${t.read.model}: ${t.why.join('; ')}`)], read: tried[0].read };
  }
  return { claim, outcome: 'gaps', why: tried[0].why, read: tried[0].read };
}

export interface RowResult extends BomRow {
  outcome: Outcome;
  claimed: number;
  why: string[];
}

const worst = (os: Outcome[]): Outcome => (['not_checked', 'unreadable', 'gaps'] as const).find((o) => os.includes(o)) ?? 'pass';

/** The parts list against its claims, the same invoice line used twice, and the total. Pure. */
export function settleAll(claims: ClaimResult[], bom: BomRow[], expectedTotal: number | null, noList: string | null = null): { outcome: Outcome; rows: RowResult[]; problems: string[] } {
  const problems: string[] = [];
  const used = new Map<string, { qty: number; sold: number; where: string }>();
  for (const c of claims) {
    const line = c.read?.line;
    if (c.outcome !== 'pass' || !line || line.qty === null) continue;
    const key = `${clean(c.claim.invoice_no)}|${c.read!.page}|${line.n ?? line.description}`;
    const u = used.get(key) ?? { qty: 0, sold: line.qty, where: `${c.claim.invoice_no} "${line.description}"` };
    u.qty += c.claim.qty ?? line.qty;
    used.set(key, u);
  }
  for (const u of used.values()) if (u.qty > u.sold + 1e-6) problems.push(`${u.where} sold ${u.sold} and the claims use ${money(u.qty)}`);

  const rows = bom.map((b): RowResult => {
    const mine = claims.filter((c) => clean(c.claim.bom_row) === clean(b.row));
    const claimed = mine.reduce((n, c) => n + c.claim.amount, 0);
    if (!mine.length) return { ...b, claimed: 0, outcome: 'gaps', why: [`no invoice is claimed for row ${b.row} (${b.item}, ${money(b.amount)})`] };
    const why = mine.flatMap((c) => c.why.map((w) => `${c.claim.part}: ${w}`));
    const sumOff = !near(claimed, b.amount);
    if (sumOff) why.push(`the claims add up to ${money(claimed)} and the parts list says ${money(b.amount)}`);
    return { ...b, claimed, outcome: worst([...mine.map((c) => c.outcome), ...(sumOff ? (['gaps'] as const) : [])]), why };
  });
  if (bom.length) {
    for (const c of claims) if (!bom.some((b) => clean(b.row) === clean(c.claim.bom_row))) problems.push(`${c.claim.part} names parts-list row "${c.claim.bom_row ?? 'none'}", which is not on the list`);
  } else if (!noList) problems.push('no parts list was given, so nothing maps a claim to a parts-list row');
  const total = claims.reduce((n, c) => n + c.claim.amount, 0);
  // The whole list's total is often given: rows already named as having no invoice are not a second fault.
  const unclaimed = rows.filter((r) => r.claimed === 0).reduce((n, r) => n + r.amount, 0);
  if (expectedTotal !== null && !near(total, expectedTotal) && !near(total + unclaimed, expectedTotal)) problems.push(`the claims add up to ${money(total)}, not ${money(expectedTotal)}`);
  return { outcome: worst([...claims.map((c) => c.outcome), ...rows.map((r) => r.outcome), ...(problems.length ? (['gaps'] as const) : [])]), rows, problems };
}

export interface CheckInput {
  bytes: Buffer;
  content_type: string;
  name: string;
  claims: Claim[];
  bom_rows: BomRow[];
  expected_total: number | null;
  /** Why this loop has no parts list to map to. Accepted only where the loop asks for none (partsListRefusal). */
  no_parts_list?: string | null;
}

/**
 * 30 Dec 2026 (PUD6): a loop that is about one board's invoice and return date has no parts list, and could never pass.
 * The caller may say so, and code refuses it where the loop's own words speak of a parts list or of paying for parts. Pure.
 */
export function partsListRefusal(fields: Record<string, unknown>, bomRows: number, reason: string | null): string | null {
  if (!reason) return null;
  if (bomRows) return 'no_parts_list and bom_rows cannot both be given.';
  const text = ['What', 'Done Definition', 'Closure Bar'].map((k) => String(fields[k] ?? '')).join(' ');
  const hit = /parts?[- ]list|\bBOM\b|bill of materials|reimburs|\bpay(?:ment|able)?\b/i.exec(text);
  return hit ? `This loop speaks of "${hit[0]}", so it needs its parts list: pass every row in bom_rows.` : null;
}

/** The whole check on one file's bytes: read the pictures, settle, read again with the second model where needed. */
export async function checkBytes(i: CheckInput, ask?: Asker) {
  const pics = picturesIn(i.bytes, i.content_type, i.name);
  if (!pics.length) {
    const why = 'the file holds no picture of an invoice, only typed words, and typed words are the claim, not the proof';
    const claims = i.claims.map((claim): ClaimResult => ({ claim, outcome: 'gaps', why: [why], read: null }));
    return { ...settleAll(claims, i.bom_rows, i.expected_total, i.no_parts_list ?? null), claims, pictures: 0, pages_not_read: [] as PictureFailure[], candidates: [] as PictureRead[], second_read: false };
  }
  const split = (rs: Awaited<ReturnType<typeof readPictures>>) => ({ reads: rs.flatMap((r) => (r.ok ? [r.read] : [])), failures: rs.flatMap((r) => (r.ok ? [] : [r.failure])) });
  const one = split(await readPictures(pics, [media.VISION_MODEL], ask));
  let claims = i.claims.map((c) => settleClaim(c, one.reads, null, one.failures));
  let failures = one.failures;
  let second: PictureRead[] | null = null;
  if (claims.some((c) => c.outcome !== 'pass') && media.VISION_FALLBACK_MODEL !== media.VISION_MODEL) {
    const two = split(await readPictures(pics, [media.VISION_FALLBACK_MODEL], ask));
    second = two.reads;
    // A page either model read is a page that was read.
    failures = one.failures.filter((f) => two.failures.some((g) => g.page === f.page));
    claims = i.claims.map((c) => settleClaim(c, one.reads, two.reads, failures));
  }
  return { ...settleAll(claims, i.bom_rows, i.expected_total, i.no_parts_list ?? null), claims, pictures: pics.length, pages_not_read: failures, candidates: [...one.reads, ...(second ?? [])], second_read: second !== null };
}

/** Who owes what next, one line each, so nobody has to work out whose move it is. Pure. */
export function nextSteps(r: { outcome: Outcome; rows: RowResult[]; claims: ClaimResult[]; problems: string[] }, owner: string | null): string[] {
  const who = owner ? `<@${owner}>` : 'the builder';
  if (r.outcome === 'pass') return [r.rows.length ? 'Every claim and every parts-list row is backed. The loop can go to its close with this check id as proof.' : 'Every claim is backed by its invoice. No parts list applies. The loop can go to its close with this check id as proof.'];
  const out: string[] = [];
  for (const row of r.rows) for (const w of row.why) out.push(`${row.outcome === 'not_checked' ? 'Engine (Destiny)' : who}: row ${row.row}, ${w}`);
  if (!r.rows.length) for (const c of r.claims) for (const w of c.why) out.push(`${c.outcome === 'not_checked' ? 'Engine (Destiny)' : who}: ${c.claim.part}, ${w}`);
  for (const p of r.problems) out.push(`${who}: ${p}`);
  return out;
}

export interface RunInput extends Omit<CheckInput, 'bytes' | 'content_type' | 'name'> {
  loop_id: string;
  file_id: string;
  bom_source: string | null;
  actor: string | null;
  /** Check without putting the result on record. */
  dry_run?: boolean;
}

/** Fetch the Slack file, check it, and put the result on record as one event. */
export async function run(a: RunInput, ask?: Asker): Promise<Record<string, unknown>> {
  const loop = (await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [a.loop_id])).rows[0];
  if (!loop) return { ok: false, reason: 'loop_not_found', message: `No loop ${a.loop_id} is held here.` };
  const listRefusal = partsListRefusal(loop.fields, a.bom_rows.length, a.no_parts_list ?? null);
  if (listRefusal) return { ok: false, reason: 'parts_list_needed', message: listRefusal };
  const f = await slack.fetchFile(a.file_id);
  if (!f.ok) return { ...f, outcome: 'not_checked' };
  const r = await checkBytes({ ...a, bytes: f.bytes, content_type: f.content_type, name: f.name }, ask);
  const owner = String(loop.fields.working_builder ?? loop.fields['Assignee Slack User ID'] ?? '') || null;
  const next = nextSteps(r, owner);
  const check_id = `DC-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'X')}`;
  const detail = {
    contract: RULE.contract, check_id, outcome: r.outcome, next,
    file: { file_id: a.file_id, name: f.name, sha256: f.sha256, permalink: f.permalink },
    rows: r.rows, claims: r.claims, problems: r.problems, pages_not_read: r.pages_not_read,
    bom_source: a.bom_source, ...(a.no_parts_list ? { no_parts_list: a.no_parts_list } : {}), pictures: r.pictures, second_read: r.second_read,
  };
  if (!a.dry_run) await engineEvents.record({ event_type: RULE.event, subject_id: a.loop_id, lane: String(loop.fields.lane_tag ?? 'UNASSIGNED'), actor: a.actor ?? 'engine', source_ref: f.permalink ?? a.file_id, dedupe_key: check_id, detail });
  return {
    // What a reader needs first: an agent may see only the start of a long answer.
    ok: true, loop_id: a.loop_id, recorded: !a.dry_run,
    rows_backed: `${r.rows.filter((x) => x.outcome === 'pass').length} of ${r.rows.length}`,
    closes_loop: false, does_not_prove: a.no_parts_list ? `${DOES_NOT_PROVE} No parts list was mapped: ${a.no_parts_list}` : DOES_NOT_PROVE,
    ...detail,
  };
}

/** The newest check of each kind on a loop: invoices (this file) and photos or videos (mediaCheck.ts). One never hides the other. */
export async function newest(loopId: string): Promise<{ check_id: string; outcome: Outcome; next: string[] }[]> {
  const r = await query<{ detail: { check_id: string; outcome: Outcome; next?: string[] } }>(
    `SELECT DISTINCT ON (coalesce(detail->>'kind', 'invoice')) detail FROM engine_events WHERE event_type = $1 AND subject_id = $2 ORDER BY coalesce(detail->>'kind', 'invoice'), id DESC`,
    [RULE.event, loopId],
  );
  return r.rows.map(({ detail: d }) => ({ check_id: d.check_id, outcome: d.outcome, next: d.next ?? [] }));
}

/**
 * SOP 21eba8a7 rule 2: why a loop's document and media proof does not let it close yet, or null. A check that did
 * not pass holds it, and so does a proof picture nothing has checked (Jason, 1798128266.238369).
 */
export async function closeGap(loopId: string): Promise<string | null> {
  const parts = (await newest(loopId))
    .filter((n) => n.outcome !== 'pass')
    .map((n) => `The newest check of its kind on this loop, ${n.check_id}, reads ${n.outcome}, not pass (SOP 21eba8a7: a loop checked on documents or media closes only once the check passes). Still open: ${n.next.join(' | ').slice(0, 900)}`);
  const left = await uncovered(loopId);
  if (left.length) parts.push(`This loop's proof includes ${left.length} photo or video file${left.length === 1 ? '' : 's'} no check has looked at: ${left.slice(0, 8).map((f) => `${f.name} (${f.id})`).join(', ')}. Run check_media_evidence on all of the loop's proof files together, or check_document_evidence for an invoice, then close. This is the reviewer's step: ask the builder for nothing.`);
  return parts.length ? parts.join(' ') : null;
}
