/**
 * An Excel workbook's cells as text (24 Dec 2026, Destiny — Jason's ERC2: Genie must read the tables builders
 * send). Each sheet in order, each row one line, cells joined by " | " with blanks kept so columns line up.
 * No dependency: it is a zip of XML, read with docx.ts's own zip reader.
 *
 * Excel stores a date as a day count and only its cell style says it is a date. Styles are not read, so the
 * answer says dates may show as numbers rather than guessing which numbers they are.
 */
import { entries, readEntry, unescapeXml } from './docx';

export interface XlsxText {
  text: string;
  sheets: number;
  rows: number;
}

const MAX_COLUMNS = 200;

const runs = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join('');

/** "C7" to 2. */
function columnOf(ref: string): number {
  return [...(/^[A-Z]+/.exec(ref)?.[0] ?? 'A')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
}

export function extractXlsxText(b: Buffer): XlsxText {
  const files = entries(b);
  const part = (name: string): string => {
    const e = files.get(name);
    return e ? readEntry(b, e, name).toString('utf8') : '';
  };
  const shared = [...part('xl/sharedStrings.xml').matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1].replace(/<rPh[\s\S]*?<\/rPh>/g, '')));
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? '';
  const targets = new Map([...part('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)].map((m): [string, string] => [attr(m[0], 'Id'), attr(m[0], 'Target').replace(/^\/?(xl\/)?/, 'xl/')]));
  const sheets = [...part('xl/workbook.xml').matchAll(/<sheet\s[^>]*>/g)].map((m) => ({ name: unescapeXml(attr(m[0], 'name')), file: targets.get(attr(m[0], 'r:id')) ?? '' }));

  let rows = 0;
  const out = sheets.map((sheet) => {
    const lines: string[] = [];
    for (const row of part(sheet.file).matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
      const cells: string[] = [];
      for (const c of row[1].matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const tag = c[1] ?? '';
        const at = attr(tag, 'r') ? columnOf(attr(tag, 'r')) : cells.length;
        if (at >= MAX_COLUMNS) continue;
        const type = attr(tag, 't');
        const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(c[2] ?? '')?.[1] ?? '';
        const value = type === 's' ? (shared[Number(raw)] ?? '') : type === 'inlineStr' ? runs(c[2] ?? '') : type === 'b' ? (raw === '1' ? 'TRUE' : 'FALSE') : unescapeXml(raw);
        while (cells.length < at) cells.push('');
        cells[at] = value.replace(/\s+/g, ' ').trim();
      }
      if (cells.some(Boolean)) lines.push(cells.join(' | '));
    }
    rows += lines.length;
    return lines.length ? `Sheet: ${sheet.name}\n${lines.join('\n')}` : '';
  });
  return { text: out.filter(Boolean).join('\n\n'), sheets: sheets.length, rows };
}
