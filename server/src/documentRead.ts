/**
 * The document read: a builder's file whole, its scanned pages and photos included (24 Dec 2026, Destiny —
 * LOOP-1798118651445-ERC2; Jason in C0ASMPYQLG3 1798119672.505189: Genie must reliably read what builders
 * produce, and fail loudly and precisely when it truly cannot).
 *
 * `extractFileText` reads what is typed. This adds what is pictured: each photo or scan in a PDF, or a picture
 * file itself, is shown to a vision model **on its own**, never with the page's typed words beside it. That is
 * what makes it worth checking a builder's typed copy against: the model cannot copy what it was not shown.
 *
 * **What a model read is a candidate, never proof** (SOP 21eba8a7). It is labelled so wherever it appears, and
 * `documentCheck.ts` is the separate check that decides.
 *
 * **Three kinds of "could not read", never mixed**, because each wants a different person:
 *   - `picture_unreadable`: the photo itself cannot be made out. The builder sends a clearer one.
 *   - `picture_format`: a picture format this reader does not open. The builder sends a JPG or PNG.
 *   - `reader_failed`: the model or its account failed. Ours to fix; the builder does nothing.
 */
import { createHash } from 'node:crypto';
import * as media from './mediaRead';
import { extractPdfPictures, extractPdfText, type PdfPicture } from './pdf';
import { extractFileText, type FileText } from './mcp/docTools';

export const RULE = { max_pictures: 16, at_once: 4, model_timeout_ms: 60_000 } as const;
export const CANDIDATE = 'Read from a picture by a model: a candidate, not proof.';

export interface DocLine {
  n: number | null;
  description: string;
  qty: number | null;
  rate: number | null;
  tax_percent: number | null;
  amount: number | null;
}

/** What one picture says, as the model read it. */
export interface PictureRead {
  page: number;
  sha256: string;
  model: string;
  text: string;
  kind: string;
  vendor: string | null;
  number: string | null;
  date: string | null;
  tax_percent: number | null;
  total: number | null;
  lines: DocLine[];
  /** What the model says it could not make out. */
  unclear: string[];
}

export interface PictureFailure {
  page: number;
  reason: 'picture_unreadable' | 'picture_format' | 'reader_failed' | 'not_read';
  message: string;
  /** Whose move it is. */
  fix_by: 'builder' | 'engine';
}

export type PictureResult = { ok: true; read: PictureRead } | { ok: false; failure: PictureFailure };

const PROMPT = `Copy out what this picture shows. It may be a photo or a scan of an invoice, a receipt, a table, a form or a label, or a photo of equipment, and it may be tilted.

Answer with one JSON object and nothing else:
{"kind": "invoice" | "receipt" | "table" | "document" | "photo",
 "text": "every word and number printed or written on it, in reading order, one line per line, each table row as one line with its cells joined by ' | '. For a photo with little or no text, say plainly what is visible, in under 100 words.",
 "vendor": "who issued it, or null",
 "number": "its invoice, bill or receipt number exactly as printed, or null",
 "date": "its date exactly as printed, or null",
 "tax_percent": the tax rate as a number, or null,
 "total": the final total as a number, or null,
 "lines": [{"n": the printed line number or null, "description": "...", "qty": number or null, "rate": the unit price or null, "tax_percent": number or null, "amount": the amount printed at the end of that line, or null}],
 "unclear": ["each thing you could not make out, naming the field"]}

Copy, never work out: a figure that is not printed is null. Never guess a character you cannot read: put the field in "unclear" and use null. Numbers have no commas or currency signs. Labels, boxes and highlights somebody added on top of the picture are not part of the document: leave them out of every field except "text". If nothing can be made out, answer with an empty "text" and say why in "unclear".`;

const num = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v.replace(/[^\d.-]/g, '')) : NaN;
  return Number.isFinite(n) ? n : null;
};
const word = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : typeof v === 'number' ? String(v) : null);

/** The model's answer as a read, or null when it is not the JSON it was asked for. Pure. */
export function parseRead(raw: string, page: number, sha256: string, model: string): PictureRead | null {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof j.text !== 'string') return null;
  const lines = (Array.isArray(j.lines) ? j.lines : [])
    .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object')
    .slice(0, 300)
    .map((l) => ({ n: num(l.n), description: word(l.description) ?? '', qty: num(l.qty), rate: num(l.rate), tax_percent: num(l.tax_percent), amount: num(l.amount) }));
  return {
    page,
    sha256,
    model,
    text: j.text.trim().slice(0, 20_000),
    kind: word(j.kind) ?? 'document',
    vendor: word(j.vendor),
    number: word(j.number),
    date: word(j.date),
    tax_percent: num(j.tax_percent),
    total: num(j.total),
    lines,
    unclear: (Array.isArray(j.unclear) ? j.unclear : []).map(word).filter((x): x is string => !!x).slice(0, 20),
  };
}

export type Asker = (model: string, mime: string, bytes: Buffer) => Promise<media.Seen | media.Fail>;
const askModel: Asker = (model, mime, bytes) =>
  media.ask(model, [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: media.dataUrl(mime, bytes) } }], { response_format: { type: 'json_object' } }, RULE.model_timeout_ms);

/** One read per picture and model for the life of the process: the same proof is read by several people. */
const held = new Map<string, PictureRead>();

async function readWith(model: string, pic: { page: number; mime: string; bytes: Buffer }, ask: Asker): Promise<PictureRead | string> {
  const sha256 = createHash('sha256').update(pic.bytes).digest('hex');
  const key = `${model}|${sha256}`;
  const hit = held.get(key);
  if (hit) return { ...hit, page: pic.page };
  const said = await ask(model, pic.mime, pic.bytes);
  if (!said.ok) return said.message;
  const read = parseRead(said.text, pic.page, sha256, model);
  if (!read) return `${model} did not answer in the form asked for.`;
  if (held.size >= 200) held.delete(held.keys().next().value as string);
  held.set(key, read);
  return read;
}

/** Each picture read by the first of these models that manages it. */
export async function readPictures(pics: PdfPicture[], models: string[] = [media.VISION_MODEL, media.VISION_FALLBACK_MODEL], ask: Asker = askModel): Promise<PictureResult[]> {
  const one = async (pic: PdfPicture, i: number): Promise<PictureResult> => {
    const fail = (reason: PictureFailure['reason'], message: string, fix_by: PictureFailure['fix_by']): PictureResult => ({ ok: false, failure: { page: pic.page, reason, message, fix_by } });
    if (!pic.bytes || !pic.mime) return fail('picture_format', `The picture on page ${pic.page} is ${pic.unreadable}, which is not opened here. Send that page as a JPG or PNG photo.`, 'builder');
    if (i >= RULE.max_pictures) return fail('not_read', `Page ${pic.page} was not read: at most ${RULE.max_pictures} pictures are read from one file. Split the file.`, 'builder');
    const errors: string[] = [];
    for (const model of new Set(models)) {
      const read = await readWith(model, { page: pic.page, mime: pic.mime, bytes: pic.bytes }, ask);
      if (typeof read === 'string') {
        errors.push(read);
        continue;
      }
      if (!read.text) return fail('picture_unreadable', `The picture on page ${pic.page} could not be made out${read.unclear.length ? `: ${read.unclear.join('; ')}` : ''}. Send a clearer photo of that page.`, 'builder');
      return { ok: true, read };
    }
    return fail('reader_failed', `The picture on page ${pic.page} was not read because the picture reader failed, not because of the file: ${errors.join(' | ')}`.slice(0, 700), 'engine');
  };
  const out: PictureResult[] = new Array(pics.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(RULE.at_once, pics.length) }, async () => {
      while (next < pics.length) {
        const i = next++;
        out[i] = await one(pics[i], i);
      }
    }),
  );
  return out;
}

const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString('latin1') === '%PDF-';

/** The pictures a file holds: a PDF's photos and scans, or the picture itself. */
export function picturesIn(bytes: Buffer, content_type: string, name: string): PdfPicture[] {
  if (isPdf(bytes)) return extractPdfPictures(bytes);
  if (media.mediaKindOf(content_type, name) !== 'image') return [];
  return [{ page: 1, width: 0, height: 0, mime: media.mimeFor('image', content_type, name) as PdfPicture['mime'], bytes, unreadable: null }];
}

/**
 * A document's typed text with what its pictures say set in at their page. A file whose pictures could not be
 * read still returns its typed text, and names every page that was not read, why, and whose move it is.
 */
export async function readDocument(bytes: Buffer, content_type: string, name: string, ask?: Asker): Promise<FileText> {
  const typed = extractFileText(bytes, content_type);
  const pics = isPdf(bytes) ? picturesIn(bytes, content_type, name) : [];
  if (!pics.length) return typed;
  const results = await readPictures(pics, undefined, ask);
  const reads = results.flatMap((r) => (r.ok ? [r.read] : []));
  const failures = results.flatMap((r) => (r.ok ? [] : [r.failure]));
  if (!typed.ok && !reads.length) {
    const engine = failures.some((f) => f.fix_by === 'engine');
    return { ...typed, outcome: engine ? 'reader_failed' : 'no_text_layer', reason: engine ? 'reader_failed' : 'no_text_layer', fix_by: engine ? 'engine' : 'builder', pages_not_read: failures, message: failures.map((f) => f.message).join(' ') };
  }
  const pages = extractPdfText(bytes).page_texts;
  const text = pages
    .map((t, i) => {
      const seen = reads.filter((r) => r.page === i + 1).map((r) => `[Page ${r.page}, picture. ${CANDIDATE}]\n${r.text}\n[end of picture]`);
      const missed = failures.filter((f) => f.page === i + 1).map((f) => `[Page ${f.page}, picture NOT read: ${f.message}]`);
      return [t, ...seen, ...missed].filter(Boolean).join('\n');
    })
    .filter(Boolean)
    .join('\n\n');
  return {
    ok: true,
    text,
    extra: {
      ...(typed.ok ? typed.extra : { type: 'pdf', pages: pages.length }),
      typed_text: typed.ok,
      pictures_read: reads.map((r) => ({ page: r.page, model: r.model, ...(r.unclear.length ? { unclear: r.unclear } : {}) })),
      ...(failures.length ? { pages_not_read: failures } : {}),
      picture_note: `${CANDIDATE} If this file is a builder's invoice or receipt proof, run check_document_evidence now, before you answer: reading the pictures is not the check, and it is never left as a next step.`,
    },
  };
}
