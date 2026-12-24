/**
 * ERC2 (24 Dec 2026): Genie reads what builders send, and the check decides.
 *
 * 1. A PDF whose text is wrapped in ASCII85 (how ReportLab writes) is read: Jegan's W7JF proof was called
 *    "no text layer" twice because it was not. 2. Its photos are read as candidates, at their page. 3. A
 *    workbook is read. 4. What failed is named with whose move it is. 5. The check passes a true claim and
 *    fails a changed one, on every field. 6. It is put on record, and holds an agent's close.
 * No network, no model, no database: the model and pg are stood in. Every figure here is made up.
 * Run with: npm run test:document-check
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const zlib = require('node:zlib');
const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const load = (f) => require(path.join(DIST, 'server/src', f));
const pdf = load('pdf.js');
const read = load('documentRead.js');
const check = load('documentCheck.js');
const { extractFileText } = load('mcp/docTools.js');
let n = 0;
const ok = (msg) => { n += 1; console.log('  ok  ' + msg); };

/* ---- fixtures, built here: no builder's file is in this repository */
function a85(buf) {
  let out = '';
  for (let i = 0; i < buf.length; i += 4) {
    const part = buf.subarray(i, i + 4);
    let v = 0;
    for (let k = 0; k < 4; k++) v = v * 256 + (part[k] ?? 0);
    const c = [];
    for (let k = 0; k < 5; k++) { c.unshift(String.fromCharCode(33 + (v % 85))); v = Math.floor(v / 85); }
    out += part.length === 4 && c.join('') === '!!!!!' ? 'z' : c.slice(0, part.length + 1).join('');
  }
  return Buffer.from(out + '~>');
}
const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream')]);
const typed = (lines) => stream('/Filter [ /ASCII85Decode /FlateDecode ]', a85(zlib.deflateSync(Buffer.from(`BT /F1 12 Tf 50 700 Td ${lines.map((l) => `(${l}) Tj 0 -14 Td`).join(' ')} ET`))));
/** One page per entry: {text?: string[], photo?: Buffer, filter?: string}. */
function makePdf(pages) {
  const objs = [];
  const add = (b) => { objs.push(Buffer.isBuffer(b) ? b : Buffer.from(b)); return objs.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>'); add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const kids = pages.map((p) => {
    const img = p.photo ? add(stream(`/Type /XObject /Subtype /Image /Width 1500 /Height 2000 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /${p.filter || 'DCTDecode'}`, p.photo)) : null;
    const body = add(p.text ? typed(p.text) : stream('', Buffer.from('q 500 0 0 700 0 0 cm /Im1 Do Q')));
    const both = p.text && img ? add(stream('', Buffer.from('q 500 0 0 700 0 0 cm /Im1 Do Q'))) : null;
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> ${img ? `/XObject << /Im1 ${img} 0 R >>` : ''} >> /Contents ${both ? `[${body} 0 R ${both} 0 R]` : `${body} 0 R`} >>`);
  });
  objs[1] = Buffer.from(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`);
  const out = [Buffer.from('%PDF-1.4\n')];
  const at = [];
  let len = out[0].length;
  objs.forEach((o, i) => { const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]); at.push(len); len += b.length; out.push(b); });
  out.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((x) => `${String(x).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF`));
  return Buffer.concat(out);
}
const jpeg = (tag) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(tag), Buffer.from([0xff, 0xd9])]);
function zip(files) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = zlib.deflateRawSync(raw), nm = Buffer.from(name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(zlib.crc32(raw), 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nm.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(zlib.crc32(raw), 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, nm, data); dir.push(c, nm); at += 30 + nm.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}

/** What each picture "says", by the tag in its bytes. */
const INVOICES = {
  A: { kind: 'invoice', text: 'NORTH METAL\nInv NM/26-27/310', vendor: 'NORTH METAL PVT LTD', number: 'NM/26-27/310', date: '03/12/2026', tax_percent: 18, total: 14337, lines: [{ n: 1, description: 'Profile 30X30', qty: 30, rate: 405, tax_percent: 18, amount: 12150 }], unclear: [] },
  B: { kind: 'invoice', text: 'COOL PADS & CO', vendor: 'Cool Pads & Co', number: 'CP-41/26', date: '10-Dec-26', tax_percent: 18, total: 1534, lines: [{ n: 1, description: 'Pump', qty: 1, rate: 750, amount: 750 }, { n: 2, description: 'Pad', qty: 1, rate: 550, amount: 550 }], unclear: [] },
};
const tagOf = (bytes) => bytes.subarray(4, 5).toString();
const asker = (over = {}) => {
  const calls = [];
  const f = async (model, mime, bytes) => {
    const t = tagOf(bytes);
    calls.push([model, t]);
    const o = over[`${calls.filter((c) => c[1] === t).length}:${t}`] ?? over[t];
    if (typeof o === 'string') return { ok: false, reason: 'model_unreachable', message: o };
    return { ok: true, model, text: JSON.stringify(o ?? INVOICES[t]) };
  };
  f.calls = calls;
  return f;
};
let salt = 0;
/** A fresh picture each time, because one read per picture is held for the life of the process. */
const file = () => { salt += 1; return makePdf([{ text: ['Proof for the cooler', 'Frame 7.6 m'] }, { photo: jpeg(`A${salt}`) }, { text: ['Pump and pad'], photo: jpeg(`B${salt}`) }]); };

const CLAIMS = [
  { bom_row: '1', part: 'Frame', vendor: 'North Metal', invoice_no: 'NM/26-27/310', date: '2026-12-03', line_no: 1, qty: 7.6, amount: 3632.04 },
  { bom_row: '2', part: 'Pad', vendor: 'Cool Pads and Co.', invoice_no: 'CP-41/26', date: '10 Dec 2026', line_no: 2, qty: 1, amount: 649 },
  { bom_row: '3', part: 'Pump', vendor: 'Cool Pads', invoice_no: 'CP-41/26', line_no: 1, qty: 1, amount: 885 },
];
const BOM = [{ row: '1', item: 'Frame', amount: 3632.04 }, { row: '2', item: 'Cooling pad', amount: 649 }, { row: '3', item: 'Pump', amount: 885 }];
const run = (o = {}, ask = asker()) => check.checkBytes({ bytes: file(), content_type: 'application/pdf', name: 'proof.pdf', claims: CLAIMS, bom_rows: BOM, expected_total: 5166.04, ...o }, ask);
const change = (i, x) => CLAIMS.map((c, k) => (k === i ? { ...c, ...x } : c));

(async () => {
  // 1. The fault itself.
  const plain = extractFileText(file(), 'application/pdf');
  assert.equal(plain.ok, true);
  assert.match(plain.text, /Proof for the cooler/);
  assert.match(plain.text, /Pump and pad/);
  const pics = pdf.extractPdfPictures(file());
  assert.deepEqual(pics.map((p) => [p.page, p.mime]), [[2, 'image/jpeg'], [3, 'image/jpeg']]);
  ok('a PDF with ASCII85-wrapped text is read, and its photos are found on their pages');

  // 2. The read: candidates, in place, and the model is shown the picture alone.
  const ask = asker();
  const doc = await read.readDocument(file(), 'application/pdf', 'proof.pdf', ask);
  assert.equal(doc.ok, true);
  assert.ok(doc.text.indexOf('Proof for the cooler') < doc.text.indexOf('NORTH METAL') && doc.text.indexOf('NORTH METAL') < doc.text.indexOf('Pump and pad'));
  assert.match(doc.text, /\[Page 2, picture\. Read from a picture by a model: a candidate, not proof\.\]/);
  assert.equal(doc.extra.pictures_read.length, 2);
  assert.equal(ask.calls.length, 2);
  ok('what a photo says is set in at its page and labelled a candidate, not proof');

  // 3. A workbook.
  const book = zip({ 'xl/workbook.xml': '<workbook><sheets><sheet name="BOM &amp; costs" sheetId="1" r:id="rId1"/></sheets></workbook>', 'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>', 'xl/sharedStrings.xml': '<sst><si><t>Frame</t></si><si><r><t>Co</t></r><r><t>st</t></r></si></sst>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"/><row r="3"><c r="A3"><v>3632.04</v></c><c r="B3" t="inlineStr"><is><t>paid</t></is></c></row></sheetData></worksheet>' });
  const x = extractFileText(book, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(x.ok, true);
  assert.equal(x.text, 'Sheet: BOM & costs\nFrame |  | Cost\n3632.04 | paid');
  ok('a workbook is read a row per line, blanks kept so the columns line up');

  // 4. Failures say what and whose.
  const down = await read.readDocument(file(), 'application/pdf', 'p.pdf', asker({ A: 'OpenRouter answered 402: no credit' }));
  assert.equal(down.ok, true);
  assert.deepEqual(down.extra.pages_not_read.map((f) => [f.page, f.reason, f.fix_by]), [[2, 'reader_failed', 'engine']]);
  assert.match(down.text, /Page 2, picture NOT read/);
  const blur = await read.readDocument(makePdf([{ photo: jpeg('Zblur') }]), 'application/pdf', 'p.pdf', asker({ Z: { text: '', unclear: ['too dark'] } }));
  assert.deepEqual([blur.ok, blur.reason, blur.fix_by], [false, 'no_text_layer', 'builder']);
  assert.match(blur.message, /too dark.*clearer photo of that page/);
  const allDown = await read.readDocument(makePdf([{ photo: jpeg('Zdown') }]), 'application/pdf', 'p.pdf', asker({ Z: 'timeout' }));
  assert.deepEqual([allDown.ok, allDown.reason, allDown.fix_by], [false, 'reader_failed', 'engine']);
  const fax = await read.readDocument(makePdf([{ photo: Buffer.from('fax'), filter: 'CCITTFaxDecode' }]), 'application/pdf', 'p.pdf', asker());
  assert.equal(fax.pages_not_read[0].reason, 'picture_format');
  assert.match(fax.message, /JPG or PNG/);
  ok('a blurred photo is the builder\'s to redo; a reader that failed is ours, and never theirs');

  const odd = makePdf([{ text: ['x'] }]).toString('latin1').replace('/ASCII85Decode /FlateDecode', '/LZWDecode     /LZWDecode ');
  const lzw = extractFileText(Buffer.from(odd, 'latin1'), 'application/pdf');
  assert.deepEqual([lzw.ok, lzw.reason, lzw.fix_by], [false, 'pdf_not_decoded', 'engine']);
  assert.match(lzw.message, /do not ask the builder/);
  ok('a page this reader cannot unpack is never called a page with no text');

  // 5. The check: a true set passes on one read each.
  const askOnce = asker();
  const good = await run({}, askOnce);
  assert.equal(good.outcome, 'pass', JSON.stringify(good.claims.map((c) => c.why)));
  assert.equal(good.second_read, false);
  assert.equal(askOnce.calls.length, 2);
  assert.equal(good.claims[0].read.matched_as, '7.6 x 405 with 18% tax');
  ok('true claims pass: a part of a line, tax added, and each parts-list row');

  // One change at a time fails, each named.
  for (const [what, claims, says] of [
    ['amount', change(0, { amount: 3732.04 }), /does not give 3732\.04/],
    ['invoice number', change(0, { invoice_no: 'NM/26-27/301' }), /no picture of invoice NM\/26-27\/301.*NM\/26-27\/310/],
    ['vendor', change(1, { vendor: 'South Pumps' }), /vendor reads/],
    ['date', change(0, { date: '2026-12-04' }), /date reads/],
    ['line', change(1, { line_no: 5 }), /line 5 is not on the invoice/],
    ['quantity over the line', change(2, { qty: 2, amount: 1770 }), /2 is claimed and the line sold 1/],
  ]) {
    const r = await run({ claims, expected_total: null });
    assert.equal(r.outcome, 'gaps', what);
    assert.equal(r.second_read, true, what);
    assert.match(r.claims.flatMap((c) => c.why).join(' '), says, what);
  }
  ok('a wrong amount, number, vendor, date, line or quantity fails, named, after a second model has looked');

  const row = await run({ bom_rows: [...BOM, { row: '5', item: 'Plumbing', amount: 1156.4 }] });
  assert.equal(row.outcome, 'gaps');
  assert.deepEqual(row.rows.map((r) => r.outcome), ['pass', 'pass', 'pass', 'gaps']);
  assert.deepEqual(check.nextSteps(row, 'U0TEST'), ['<@U0TEST>: row 5, no invoice is claimed for row 5 (Plumbing, 1156.4)']);
  assert.equal((await run({ bom_rows: [] })).outcome, 'gaps');
  // The whole list's total given with a row already named as a gap is not a second fault.
  assert.deepEqual((await run({ bom_rows: row.rows, expected_total: 6322.44 })).problems, []);
  assert.match((await run({ expected_total: 6000 })).problems.join(), /add up to 5166\.04, not 6000/);
  const twice = await run({ claims: [...CLAIMS, { ...CLAIMS[2], bom_row: '4' }], bom_rows: [...BOM, { row: '4', item: 'Pump 2', amount: 885 }], expected_total: null });
  assert.match(twice.problems.join(), /sold 1 and the claims use 2/);
  ok('a parts-list row with no invoice, a wrong total and one invoice line used twice are each a named gap');

  // 6. Reads that slip, disagree or fail.
  const slip = await run({}, asker({ '1:A': { ...INVOICES.A, number: 'NM/26-27/319' } }));
  assert.equal(slip.outcome, 'pass');
  assert.equal(slip.second_read, true);
  const torn = await run({}, asker({ '1:A': { ...INVOICES.A, lines: [{ ...INVOICES.A.lines[0], rate: 465, amount: 13950 }] }, '2:A': { ...INVOICES.A, lines: [{ ...INVOICES.A.lines[0], rate: 495, amount: 14850 }] } }));
  assert.equal(torn.outcome, 'unreadable');
  assert.match(torn.claims[0].why[0], /two reads of page 2 give different figures/);
  const dead = await run({}, asker({ A: 'timeout' }));
  assert.equal(dead.outcome, 'not_checked');
  assert.match(check.nextSteps(dead, 'U0TEST')[0], /^Engine \(Destiny\)/);
  const words = await run({ bytes: makePdf([{ text: ['Invoice NM/26-27/310 total 3632.04'] }]) });
  assert.equal(words.outcome, 'gaps');
  assert.match(words.claims[0].why[0], /typed words are the claim, not the proof/);
  ok('one slipped read is caught by the second; two that differ are unclear; ours failing is not checked; typed words prove nothing');

  assert.deepEqual(['03/12/2026', '9-Dec-26', '10 Dec 2026', '2026-12-14', '14.12.26', 'soon'].map(check.dateOf), ['2026-12-03', '2026-12-09', '2026-12-10', '2026-12-14', '2026-12-14', null]);
  assert.equal(check.vendorMatches('R.K. Electronics', 'RK ELECTRONICS'), true);
  assert.equal(check.vendorMatches('& Co', 'Any Co'), false);
  ok('dates are read day first, and a vendor is matched on its own words');

  // 7. On record, and holding the close.
  const pg = load('pg.js');
  const slack = load('slack.js');
  const events = [];
  pg.query = async (sql, p) => {
    if (/INSERT INTO engine_events/.test(sql)) { const d = p.find((v) => typeof v === 'string' && v.startsWith('{')); events.push(JSON.parse(d)); return { rows: [{ id: events.length }], rowCount: 1 }; }
    if (/FROM engine_loops/.test(sql)) return { rows: [{ fields: { working_builder: 'U0TEST', lane_tag: 'KIOSK' } }] };
    if (/FROM engine_events/.test(sql)) return { rows: events.length ? [{ detail: events[events.length - 1] }] : [] };
    if (/FROM engine_file_assets/.test(sql)) return { rows: [] };
    throw new Error('unexpected sql: ' + sql);
  };
  slack.fetchFile = async () => ({ ok: true, bytes: file(), content_type: 'application/pdf', name: 'proof.pdf', permalink: 'https://x.slack.com/files/1', sha256: 'abc' });
  const input = { loop_id: 'LOOP-1', file_id: 'F0TEST0001', claims: CLAIMS, bom_rows: [...BOM, { row: '5', item: 'Plumbing', amount: 10 }], expected_total: null, bom_source: null, actor: null };
  assert.equal(await check.closeGap('LOOP-1'), null);
  const first = await check.run(input, asker());
  assert.deepEqual([first.ok, first.outcome, first.rows_backed, first.closes_loop], [true, 'gaps', '3 of 4', false]);
  assert.equal(first.recorded, true);
  assert.equal((await check.run({ ...input, dry_run: true }, asker())).recorded, false);
  assert.equal(events.length, 1);
  assert.equal(events[0].file.sha256, 'abc');
  assert.equal(events[0].claims[0].read.line.rate, 405);
  assert.match(await check.closeGap('LOOP-1'), /reads gaps, not pass.*row 5/);
  assert.equal((await check.run({ ...input, bom_rows: BOM }, asker())).outcome, 'pass');
  assert.equal(await check.closeGap('LOOP-1'), null);
  slack.fetchFile = async () => ({ ok: false, reason: 'not_authorised', fix_by: 'engine', message: 'no' });
  const shut = await check.run(input, asker());
  assert.deepEqual([shut.ok, shut.outcome, shut.fix_by], [false, 'not_checked', 'engine']);
  assert.match(load('engineEvents.js').externalRefusal('document_claims_checked'), /cannot be posted from outside/);
  ok('each check is one event with the fields as read, and the newest one that is not a pass holds the close');

  console.log(`\n${n} checks passed.`);
})().catch((e) => { console.error(e); process.exit(1); });
