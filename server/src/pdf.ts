/**
 * Text out of a PDF, with Node's own zlib and nothing else (2026-09-24).
 *
 * `read_slack_file` needs a PDF's text. The brief allowed "pdf-parse or
 * equivalent"; CLAUDE.md section 2 rule 5 makes `pg` the ceiling on
 * dependencies, so this is the equivalent, and it is deliberately small: it
 * reads what a text layer is — the strings a page's content stream shows with
 * `Tj`, `TJ`, `'` and `"` — decoded through each font's `ToUnicode` map where
 * the font has one, which every PDF a browser, Word, Google Docs or LaTeX
 * writes does.
 *
 * What it does not do, and says so rather than guessing:
 *   - **encrypted** PDFs are not decrypted (`encrypted: true`, no text);
 *   - **scanned** pages are images and have no text layer. `extractPdfPictures`
 *     hands each page's pictures over as JPEG or PNG, and `documentRead.ts` has a
 *     model read them; nothing here does;
 *   - a page stored in a compression this file does not know is named in
 *     `undecoded`, so it is never mistaken for a page with no text;
 *   - a CID font with no `ToUnicode` has no mapping to read, so its strings
 *     are skipped rather than emitted as mojibake (counted in `unmapped`).
 *
 * 24 Dec 2026 (ERC2): Jegan's invoice PDF was refused twice as having no text layer. It had one. ReportLab
 * wraps every stream in ASCII85, which this file did not decode, and an undecoded page looked like an empty
 * one. ASCII85 and hex are decoded now, and text inside a form XObject is followed.
 */
import { constants, deflateSync, inflateSync } from 'node:zlib';

interface Obj {
  dict: string;
  stream: Buffer | null;
  /** The stream's bytes as they sit in the file, for pictures and for naming what could not be decoded. */
  raw: Buffer | null;
}

export interface PdfText {
  text: string;
  pages: number;
  encrypted: boolean;
  /** Strings skipped because their font had no way to Unicode. */
  unmapped: number;
  /** Each page's text, in page order. */
  page_texts: string[];
  /** Compressions met on a page's own text that this reader does not know. Not "no text": not read. */
  undecoded: string[];
}

/** One picture placed on a page, as a file a model can be shown, or why it cannot be. */
export interface PdfPicture {
  page: number;
  width: number;
  height: number;
  mime: 'image/jpeg' | 'image/png' | null;
  bytes: Buffer | null;
  /** Set when bytes is null: the format, in words. */
  unreadable: string | null;
}

function inflate(raw: Buffer): Buffer | null {
  try {
    return inflateSync(raw);
  } catch {
    try {
      // A stream with a damaged tail still yields everything before the damage.
      return inflateSync(raw, { finishFlush: constants.Z_SYNC_FLUSH });
    } catch {
      return null;
    }
  }
}

function ascii85(raw: Buffer): Buffer {
  const out: number[] = [];
  let group: number[] = [];
  let i = raw[0] === 0x3c && raw[1] === 0x7e ? 2 : 0; // an optional "<~"
  for (; i < raw.length; i++) {
    const c = raw[i];
    if (c === 0x7e) break; // "~>" ends the data
    if (c === 0x7a && !group.length) out.push(0, 0, 0, 0); // "z" is four zero bytes
    if (c < 0x21 || c > 0x75) continue; // white space
    group.push(c - 0x21);
    if (group.length < 5) continue;
    const n = group.reduce((a, d) => a * 85 + d, 0);
    out.push((n / 0x1000000) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
    group = [];
  }
  if (group.length > 1) {
    const keep = group.length - 1;
    while (group.length < 5) group.push(84);
    const n = group.reduce((a, d) => a * 85 + d, 0);
    out.push(...[(n / 0x1000000) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff].slice(0, keep));
  }
  return Buffer.from(out);
}

function asciiHex(raw: Buffer): Buffer {
  const hex = raw.toString('latin1').split('>')[0].replace(/[^0-9a-fA-F]/g, '');
  return Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex');
}

function filtersOf(dict: string): string[] {
  const f = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(dict)?.[1] ?? '';
  return (f.match(/\/\w+/g) ?? []).map((x) => x.slice(1));
}

/** The text wrappers taken off, and the filters still to run. */
function unwrap(dict: string, raw: Buffer): { data: Buffer; left: string[] } {
  const left = filtersOf(dict);
  let data = raw;
  while (left.length) {
    if (left[0] === 'ASCII85Decode' || left[0] === 'A85') data = ascii85(data);
    else if (left[0] === 'ASCIIHexDecode' || left[0] === 'AHx') data = asciiHex(data);
    else break;
    left.shift();
  }
  return { data, left };
}

const isFlate = (name: string) => name === 'FlateDecode' || name === 'Fl';

function decodeStream(dict: string, raw: Buffer): Buffer | null {
  const filters = filtersOf(dict);
  // A picture is decoded only when it is asked for: a photo is megabytes and is never text.
  if (/\/Subtype\s*\/Image/.test(dict) || filters.some((f) => !isFlate(f) && !/^(ASCII85Decode|A85|ASCIIHexDecode|AHx)$/.test(f))) return null;
  const { data, left } = unwrap(dict, raw);
  return left.reduce<Buffer | null>((d) => d && inflate(d), data);
}

/** Every indirect object, with its stream decoded where it is Flate or unfiltered. */
function objects(buf: Buffer): Map<number, Obj> {
  const src = buf.toString('latin1');
  const out = new Map<number, Obj>();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const end = src.indexOf('endobj', start);
    if (end < 0) break;
    let body = src.slice(start, end);
    let stream: Buffer | null = null;
    let raw: Buffer | null = null;
    const si = body.search(/\bstream(\r\n|\n|\r)/);
    if (si >= 0) {
      const nl = body.slice(si).match(/^stream(\r\n|\n|\r)/)![0].length;
      const dataStart = start + si + nl;
      const dict = body.slice(0, si);
      const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
      let dataEnd = len ? dataStart + Number(len[1]) : -1;
      if (dataEnd < 0 || src.slice(dataEnd, dataEnd + 20).indexOf('endstream') < 0) dataEnd = src.indexOf('endstream', dataStart);
      if (dataEnd > dataStart) {
        raw = buf.subarray(dataStart, dataEnd);
        stream = decodeStream(dict, raw);
      }
      body = dict;
      re.lastIndex = end;
    }
    out.set(num, { dict: body, stream, raw });
  }
  // Objects packed inside object streams: dictionaries only, never streams.
  for (const o of [...out.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const s = o.stream.toString('latin1');
    const n = Number(/\/N\s+(\d+)/.exec(o.dict)?.[1] ?? 0);
    const first = Number(/\/First\s+(\d+)/.exec(o.dict)?.[1] ?? 0);
    const head = s.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = head[i * 2];
      const off = head[i * 2 + 1];
      const next = i + 1 < n ? head[(i + 1) * 2 + 1] : s.length - first;
      if (!out.has(num)) out.set(num, { dict: s.slice(first + off, first + next), stream: null, raw: null });
    }
  }
  return out;
}

function refs(s: string): number[] {
  return [...s.matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => Number(x[1]));
}

/** The value of `/Key` in a dictionary: `n 0 R`, an inline `<<…>>`, or `[…]`. */
function entry(dict: string, key: string): string | null {
  const i = dict.search(new RegExp(`/${key}(?![A-Za-z0-9])`));
  if (i < 0) return null;
  let j = i + key.length + 1;
  while (/\s/.test(dict[j] ?? '')) j++;
  if (dict.startsWith('<<', j)) {
    let depth = 0;
    for (let k = j; k < dict.length; k++) {
      if (dict.startsWith('<<', k)) {
        depth++;
        k++;
      } else if (dict.startsWith('>>', k)) {
        depth--;
        k++;
        if (!depth) return dict.slice(j, k + 1);
      }
    }
    return dict.slice(j);
  }
  if (dict[j] === '[') return dict.slice(j, dict.indexOf(']', j) + 1);
  const r = /^(\d+\s+\d+\s+R|\/[^\s/<>[\]()]+|[\d.+-]+)/.exec(dict.slice(j));
  return r ? r[1] : null;
}

function resolve(objs: Map<number, Obj>, v: string | null): string | null {
  if (!v) return null;
  const r = /^(\d+)\s+\d+\s+R$/.exec(v.trim());
  return r ? (objs.get(Number(r[1]))?.dict ?? null) : v;
}

/* ------------------------------------------------------------- ToUnicode */

interface CMap {
  map: Map<string, string>;
  bytes: number;
}

function utf16(hex: string): string {
  let s = '';
  for (let i = 0; i + 4 <= hex.length; i += 4) s += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  if (hex.length === 2) s = String.fromCharCode(parseInt(hex, 16));
  return s;
}

function parseCMap(text: string): CMap {
  const map = new Map<string, string>();
  let bytes = 1;
  for (const block of text.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    const h = /<([0-9a-fA-F]+)>/.exec(block[1]);
    if (h) bytes = Math.max(1, h[1].length / 2);
  }
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(p[1].toLowerCase(), utf16(p[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(p[1], 16);
      const hi = parseInt(p[2], 16);
      const width = p[1].length;
      if (hi - lo > 65_535) continue;
      if (p[3].startsWith('[')) {
        const list = [...p[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => utf16(x[1]));
        list.forEach((d, i) => map.set((lo + i).toString(16).padStart(width, '0'), d));
      } else {
        const dst = p[3].slice(1, -1);
        const base = parseInt(dst.slice(-4) || '0', 16);
        const prefix = utf16(dst.slice(0, -4));
        for (let c = lo; c <= hi; c++) map.set(c.toString(16).padStart(width, '0'), prefix + String.fromCharCode(base + (c - lo)));
      }
    }
  }
  return { map, bytes };
}

interface Font {
  cmap: CMap | null;
  /** A two-byte CID font: without a cmap its codes mean nothing readable. */
  cid: boolean;
}

function fontFrom(objs: Map<number, Obj>, dict: string | null, cache: Map<string, Font>): Font {
  const key = dict ?? '';
  const hit = cache.get(key);
  if (hit) return hit;
  let cmap: CMap | null = null;
  const tu = dict ? entry(dict, 'ToUnicode') : null;
  const tuRef = tu ? /^(\d+)\s+\d+\s+R$/.exec(tu.trim()) : null;
  const stream = tuRef ? objs.get(Number(tuRef[1]))?.stream : null;
  if (stream) cmap = parseCMap(stream.toString('latin1'));
  const font = { cmap, cid: Boolean(dict && /\/Subtype\s*\/Type0/.test(dict)) };
  cache.set(key, font);
  return font;
}

/* --------------------------------------------------------- content streams */

type Tok = { t: 'str'; v: string } | { t: 'num'; v: number } | { t: 'name'; v: string } | { t: 'arr'; v: Tok[] } | { t: 'op'; v: string } | { t: 'dict' };

function literal(s: string, i: number): [string, number] {
  let out = '';
  let depth = 1;
  i++;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const n = s[i + 1];
      const esc: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
      if (n in esc) {
        out += esc[n];
        i += 2;
      } else if (/[0-7]/.test(n)) {
        const oct = /^[0-7]{1,3}/.exec(s.slice(i + 1))![0];
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        i += 1 + oct.length;
      } else if (n === '\r' || n === '\n') {
        i += n === '\r' && s[i + 2] === '\n' ? 3 : 2;
      } else {
        out += n ?? '';
        i += 2;
      }
      continue;
    }
    if (c === '(') depth++;
    if (c === ')' && --depth === 0) return [out, i + 1];
    out += c;
    i++;
  }
  return [out, i];
}

function tokens(s: string): Tok[] {
  const out: Tok[] = [];
  const stack: Tok[][] = [out];
  const push = (t: Tok) => stack[stack.length - 1].push(t);
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '%') {
      while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++;
    } else if (c === '(') {
      const [v, j] = literal(s, i);
      push({ t: 'str', v });
      i = j;
    } else if (s.startsWith('<<', i)) {
      // Marked-content property lists: skipped whole.
      let depth = 0;
      for (; i < s.length; i++) {
        if (s.startsWith('<<', i)) {
          depth++;
          i++;
        } else if (s.startsWith('>>', i)) {
          depth--;
          i++;
          if (!depth) {
            i++;
            break;
          }
        }
      }
      push({ t: 'dict' });
    } else if (c === '<') {
      const j = s.indexOf('>', i);
      const hex = s.slice(i + 1, j < 0 ? s.length : j).replace(/[^0-9a-fA-F]/g, '');
      const even = hex.length % 2 ? `${hex}0` : hex;
      push({ t: 'str', v: Buffer.from(even, 'hex').toString('latin1') });
      i = j < 0 ? s.length : j + 1;
    } else if (c === '[') {
      const arr: Tok[] = [];
      push({ t: 'arr', v: arr });
      stack.push(arr);
      i++;
    } else if (c === ']') {
      if (stack.length > 1) stack.pop();
      i++;
    } else if (c === '/') {
      const m = /^\/[^\s/<>[\]()%{}]*/.exec(s.slice(i, i + 128))![0];
      push({ t: 'name', v: m.slice(1) });
      i += m.length;
    } else if (/[-+.\d]/.test(c)) {
      const m = /^[-+]?\d*\.?\d*/.exec(s.slice(i, i + 32))![0] || c;
      push({ t: 'num', v: Number(m) || 0 });
      i += m.length;
    } else {
      const m = /^[^\s/<>[\]()%{}]+/.exec(s.slice(i, i + 32))?.[0] ?? c;
      i += m.length;
      if (m === 'BI') {
        // An inline image: its data is binary and runs to EI.
        const e = s.slice(i).search(/\sEI(\s|$)/);
        i = e < 0 ? s.length : i + e + 3;
        continue;
      }
      push({ t: 'op', v: m });
    }
  }
  return out;
}

function show(raw: string, font: Font | null, counter: { unmapped: number }): string {
  if (font?.cmap && font.cmap.map.size) {
    const { map, bytes } = font.cmap;
    let out = '';
    for (let i = 0; i < raw.length; i += bytes) {
      let code = '';
      for (let k = 0; k < bytes; k++) code += (raw.charCodeAt(i + k) || 0).toString(16).padStart(2, '0');
      out += map.get(code) ?? '';
    }
    return out;
  }
  if (font?.cid) {
    counter.unmapped++;
    return '';
  }
  // A simple font with no cmap: its codes are close enough to Latin-1 to read.
  return raw.replace(/[^\x20-\x7e\xa0-\xff\t]/g, '');
}

function pageText(content: string, fonts: Map<string, Font>, counter: { unmapped: number }, placed: (name: string) => string): string {
  let out = '';
  let font: Font | null = null;
  let ops: Tok[] = [];
  let lastY: number | null = null;
  const nl = () => {
    if (out && !out.endsWith('\n')) out += '\n';
  };
  for (const tok of tokens(content)) {
    if (tok.t !== 'op') {
      ops.push(tok);
      continue;
    }
    const a = ops;
    ops = [];
    switch (tok.v) {
      case 'Tf': {
        const name = a.find((x) => x.t === 'name') as { v: string } | undefined;
        font = name ? (fonts.get(name.v) ?? null) : null;
        break;
      }
      case 'Tj':
      case "'":
      case '"': {
        if (tok.v !== 'Tj') nl();
        const s = [...a].reverse().find((x) => x.t === 'str') as { v: string } | undefined;
        if (s) out += show(s.v, font, counter);
        break;
      }
      case 'TJ': {
        const arr = a.find((x) => x.t === 'arr') as { v: Tok[] } | undefined;
        for (const x of arr?.v ?? []) {
          if (x.t === 'str') out += show(x.v, font, counter);
          else if (x.t === 'num' && x.v < -250 && !out.endsWith(' ')) out += ' ';
        }
        break;
      }
      case 'Td':
      case 'TD': {
        const nums = a.filter((x) => x.t === 'num') as { v: number }[];
        // A move down starts a line. A move along the same line is the next
        // run of the same text — browsers split a line at every kerning pair
        // this way — so it adds nothing; a real word gap is a space glyph.
        if (nums.length >= 2 && nums[1].v !== 0) nl();
        break;
      }
      case 'T*':
        nl();
        break;
      case 'Do': {
        const name = a.find((x) => x.t === 'name') as { v: string } | undefined;
        const inner = name ? placed(name.v) : '';
        if (inner.trim()) {
          nl();
          out += inner;
          nl();
        }
        break;
      }
      case 'Tm': {
        const nums = a.filter((x) => x.t === 'num') as { v: number }[];
        const y = nums.length >= 6 ? nums[5].v : null;
        if (y !== null && lastY !== null && Math.abs(y - lastY) > 1) nl();
        lastY = y;
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/* ----------------------------------------------------------------- pages */

function pageOrder(objs: Map<number, Obj>): number[] {
  const isPage = (d: string) => /\/Type\s*\/Page(?![a-zA-Z])/.test(d);
  const all = [...objs.entries()].filter(([, o]) => isPage(o.dict)).map(([n]) => n);
  const root = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  const pagesRef = root ? entry(root.dict, 'Pages') : null;
  const start = pagesRef ? /^(\d+)/.exec(pagesRef)?.[1] : null;
  if (!start) return all.sort((x, y) => x - y);
  const out: number[] = [];
  const seen = new Set<number>();
  const walk = (n: number) => {
    if (seen.has(n) || seen.size > 100_000) return;
    seen.add(n);
    const o = objs.get(n);
    if (!o) return;
    if (isPage(o.dict)) out.push(n);
    else for (const k of refs(entry(o.dict, 'Kids') ?? '')) walk(k);
  };
  walk(Number(start));
  return out.length ? out : all.sort((x, y) => x - y);
}

/** A page's /Resources, looked up the /Parent chain where the page inherits it. */
function resourcesOf(objs: Map<number, Obj>, dict: string): string | null {
  let d: string | null = dict;
  for (let depth = 0; d && depth < 32; depth++) {
    const r = resolve(objs, entry(d, 'Resources'));
    if (r) return r;
    d = resolve(objs, entry(d, 'Parent'));
  }
  return null;
}

/** Everything drawn on one page: its text, and the pictures placed on it, form XObjects followed. */
function walkPage(objs: Map<number, Obj>, pageDict: string, cache: Map<string, Font>, counter: { unmapped: number }, undecoded: Set<string>): { text: string; pictures: number[] } {
  const pictures: number[] = [];
  const draw = (content: string, res: string | null, depth: number): string => {
    const fonts = new Map<string, Font>();
    const fontDict = res ? resolve(objs, entry(res, 'Font')) : null;
    for (const m of (fontDict ?? '').matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) fonts.set(m[1], fontFrom(objs, objs.get(Number(m[2]))?.dict ?? null, cache));
    const xDict = res ? resolve(objs, entry(res, 'XObject')) : null;
    const placed = new Map([...(xDict ?? '').matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)].map((m): [string, number] => [m[1], Number(m[2])]));
    return pageText(content, fonts, counter, (name) => {
      const id = placed.get(name);
      const o = id === undefined ? undefined : objs.get(id);
      if (id === undefined || !o) return '';
      if (/\/Subtype\s*\/Image/.test(o.dict)) {
        if (!pictures.includes(id)) pictures.push(id);
        return '';
      }
      if (!/\/Subtype\s*\/Form/.test(o.dict) || depth >= 8) return '';
      return draw(streamText(o, undecoded), resolve(objs, entry(o.dict, 'Resources')) ?? res, depth + 1);
    });
  };
  const contents = entry(pageDict, 'Contents');
  let ids = refs(contents ?? '');
  // /Contents may point at an array object rather than a stream.
  if (ids.length === 1 && !objs.get(ids[0])?.raw) ids = refs(objs.get(ids[0])?.dict ?? '');
  const content = ids.map((id) => streamText(objs.get(id), undecoded)).join('\n');
  return { text: draw(content, resourcesOf(objs, pageDict), 0), pictures };
}

function streamText(o: Obj | undefined, undecoded: Set<string>): string {
  if (o?.raw && !o.stream) undecoded.add(filtersOf(o.dict).join(' + ') || 'an unreadable stream');
  return o?.stream?.toString('latin1') ?? '';
}

const tidy = (s: string) =>
  s
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

function isEncrypted(buf: Buffer, objs: Map<number, Obj>): boolean {
  return /\/Encrypt\s+(\d+\s+\d+\s+R|<<)/.test(buf.subarray(Math.max(0, buf.length - 4096)).toString('latin1')) || [...objs.values()].some((o) => /\/Type\s*\/XRef/.test(o.dict) && /\/Encrypt\s/.test(o.dict));
}

export function extractPdfText(buf: Buffer): PdfText {
  const objs = objects(buf);
  const pages = pageOrder(objs);
  if (isEncrypted(buf, objs)) return { text: '', pages: pages.length, encrypted: true, unmapped: 0, page_texts: [], undecoded: [] };
  const cache = new Map<string, Font>();
  const counter = { unmapped: 0 };
  const undecoded = new Set<string>();
  const parts = pages.map((n) => walkPage(objs, objs.get(n)!.dict, cache, counter, undecoded).text);
  return { text: tidy(parts.join('\n\n')), pages: pages.length, encrypted: false, unmapped: counter.unmapped, page_texts: parts.map(tidy), undecoded: [...undecoded] };
}

/* -------------------------------------------------------------- pictures */

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  return c >>> 0;
});

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  let crc = ~0;
  for (const b of body) crc = CRC[(crc ^ b) & 0xff] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(~crc >>> 0, body.length + 4);
  return out;
}

/** Colours per pixel for the colour spaces a PNG can hold as they are, else null. */
function coloursOf(objs: Map<number, Obj>, dict: string): 1 | 3 | null {
  const cs = resolve(objs, entry(dict, 'ColorSpace')) ?? '';
  if (/^\/?(DeviceRGB|RGB)\b|^\[\s*\/CalRGB/.test(cs)) return 3;
  if (/^\/?(DeviceGray|G)\b|^\[\s*\/CalGray/.test(cs)) return 1;
  if (/^\[\s*\/ICCBased/.test(cs)) {
    const n = Number(/\/N\s+(\d+)/.exec(objs.get(refs(cs)[0])?.dict ?? '')?.[1]);
    return n === 3 || n === 1 ? n : null;
  }
  return null;
}

const FORMAT_WORDS: Record<string, string> = {
  CCITTFaxDecode: 'fax-style black and white (CCITT)',
  CCF: 'fax-style black and white (CCITT)',
  JBIG2Decode: 'JBIG2 black and white',
  JPXDecode: 'JPEG 2000',
  LZWDecode: 'LZW',
  LZW: 'LZW',
};

function pictureOf(objs: Map<number, Obj>, o: Obj, page: number): PdfPicture {
  const num = (key: string) => {
    const v = entry(o.dict, key);
    return Number(v && /R$/.test(v) ? resolve(objs, v)?.trim() : v) || 0;
  };
  const base = { page, width: num('Width'), height: num('Height') };
  const no = (why: string): PdfPicture => ({ ...base, mime: null, bytes: null, unreadable: why });
  if (!o.raw) return no('missing from the file');
  const { data: wrapped, left } = unwrap(o.dict, o.raw);
  let data: Buffer | null = wrapped;
  while (data && left.length && isFlate(left[0]) && left.length > 1) {
    data = inflate(data);
    left.shift();
  }
  if (!data) return no('damaged');
  if (left[0] === 'DCTDecode' || left[0] === 'DCT') return { ...base, mime: 'image/jpeg', bytes: data, unreadable: null };
  if (left.length && !isFlate(left[0])) return no(FORMAT_WORDS[left[0]] ?? left[0]);
  const colours = coloursOf(objs, o.dict);
  const bits = num('BitsPerComponent') || 8;
  if (!colours || !(bits === 8 || (bits === 1 && colours === 1))) return no('a colour format this reader does not convert');
  let pixels = left.length ? inflate(data) : data;
  if (!pixels) return no('damaged');
  const row = Math.ceil((base.width * colours * bits) / 8);
  // Predictors 10 to 15 are PNG's own row filters, so those rows already are a PNG's.
  const predictor = Number(/\/Predictor\s+(\d+)/.exec(o.dict)?.[1] ?? 1);
  if (predictor === 2) return no('a colour format this reader does not convert');
  if (predictor < 10) {
    if (pixels.length < row * base.height) return no('damaged');
    const rows = Buffer.alloc((row + 1) * base.height);
    for (let y = 0; y < base.height; y++) pixels.copy(rows, y * (row + 1) + 1, y * row, (y + 1) * row);
    pixels = rows;
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(base.width, 0);
  head.writeUInt32BE(base.height, 4);
  head[8] = bits;
  head[9] = colours === 3 ? 2 : 0;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', head), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
  return { ...base, mime: 'image/png', bytes: png, unreadable: null };
}

/**
 * The pictures big enough to be a photo or a scan (logos and icons are left out), by page. A strip-scanned
 * page is many wide, short pictures, so the size asked for is the page's together, not each one's.
 */
export function extractPdfPictures(buf: Buffer, minPixels = 300_000): PdfPicture[] {
  const objs = objects(buf);
  if (isEncrypted(buf, objs)) return [];
  const cache = new Map<string, Font>();
  return pageOrder(objs).flatMap((n, i) => {
    const area = (id: number) => (Number(entry(objs.get(id)!.dict, 'Width')) || 0) * (Number(entry(objs.get(id)!.dict, 'Height')) || 0);
    const ids = walkPage(objs, objs.get(n)!.dict, cache, { unmapped: 0 }, new Set()).pictures.filter((id) => !/\/ImageMask\s+true/.test(objs.get(id)!.dict) || area(id) >= minPixels);
    const whole = ids.reduce((sum, id) => sum + area(id), 0);
    return ids.filter((id) => area(id) >= minPixels || (whole >= minPixels && area(id) >= minPixels / 20)).map((id) => pictureOf(objs, objs.get(id)!, i + 1));
  });
}
