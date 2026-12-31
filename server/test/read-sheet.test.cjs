/* read_doc reads a Google Sheet as well as a Doc (31 Dec 2026). Google is stood in; no database, no network. */
const assert = require('node:assert');
const http = require('node:http');
const zlib = require('node:zlib');

function zip(files) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), raw = Buffer.from(text), data = zlib.deflateRawSync(raw);
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    locals.push(l, n, data); central.push(c, n); offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const XLSX = zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="BOM" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Pump AAPW400</t></is></c><c r="B1"><v>30.15</v></c></row></sheetData></worksheet>',
});

(async () => {
  const server = http.createServer((req, res) => {
    const json = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/token') return json(200, { access_token: 't', expires_in: 3600 });
    if (req.url.startsWith('/v1/documents/')) return json(404, { error: { message: 'Requested entity was not found.' } });
    if (req.url.includes('/export?')) { res.writeHead(200); return res.end(XLSX); }
    if (req.url.startsWith('/drive/v3/files/sheet1')) return json(200, { id: 'sheet1', name: 'US BOM', mimeType: 'application/vnd.google-apps.spreadsheet' });
    if (req.url.startsWith('/drive/v3/files/pdf1')) return json(200, { id: 'pdf1', name: 'a.pdf', mimeType: 'application/pdf' });
    return json(404, { error: { message: 'File not found' } });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.GOOGLE_API_URL = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { GOOGLE_OAUTH_CLIENT_ID: 'a', GOOGLE_OAUTH_CLIENT_SECRET: 'b', GOOGLE_OAUTH_REFRESH_TOKEN: 'c' });
  const { readDoc } = require('../../server-dist/server/src/mcp/docTools');

  const sheet = await readDoc.handler({ document_id: 'sheet1' });
  assert.equal(sheet.ok, true);
  assert.equal(sheet.kind, 'spreadsheet');
  assert.equal(sheet.text, 'Sheet: BOM\nPump AAPW400 | 30.15');
  for (const id of ['pdf1', 'gone']) {
    const r = await readDoc.handler({ document_id: id });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'doc_not_found');
  }
  server.close();
  console.log('read_doc reads a Sheet; other files and missing ids still refuse');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
