/*
 * Draft versions of an SOP (26 Dec 2026, Destiny): contract_key and lifecycle through log_sop, activate_sop,
 * edit_sop and read_sop. No database and no BHARAG: the guard, the audit lines and the write log are stood in,
 * and BHARAG is a local stand-in that keeps the rules this code relies on (rag lane for a contract, 409 on an
 * existing chain, one open draft, activation supersedes).
 * Run with:  npm run test:sop-versions
 */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const DIST = process.env.SERVER_DIST || path.join(__dirname, '../../server-dist');
const stub = (rel, exports) => {
  const p = require.resolve(path.join(DIST, rel));
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub('server/src/dataGovernance.js', { guard: async (i) => ({ allow: true, title: i.title, content: i.content, metadata: i.metadata }) });
stub('server/src/mcp/writeTools.js', { auditOpen: async () => 1, auditClose: async () => {} });
stub('server/src/mirror.js', { logWrite: async () => {} });

const docs = [];
let n = 0;
const uuid = () => `00000000-0000-0000-0000-${String(++n).padStart(12, '0')}`;
const add = (b, extra) => {
  const d = { id: uuid(), title: b.title, raw_content: b.content, metadata: b.metadata ?? {}, lifecycle: 'active', contract_key: null, revision: 1, created_at: new Date(Date.UTC(2026, 11, 26, 0, n)).toISOString(), ...extra };
  docs.push(d);
  return d;
};
const srv = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    const u = new URL(req.url, 'http://x');
    const send = (code, j) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(j)); };
    const fail = (code, c, details) => send(code, { error: { message: c, code: c, details } });
    const m = u.pathname.match(/^\/api\/v1\/documents\/([^/]+)(\/revisions|\/activate)?$/);
    if (u.pathname === '/api/v1/ingest') {
      if (body.contract_key && req.headers['payload-type'] !== 'rag') return fail(400, 'VALIDATION_ERROR');
      const head = body.contract_key && docs.filter((d) => d.contract_key === body.contract_key).at(-1);
      if (head) return fail(409, 'CONTRACT_REVISION_REQUIRED', { document_id: head.id });
      return send(201, { document: add(body, { lifecycle: body.lifecycle ?? 'active', contract_key: body.contract_key ?? null }) });
    }
    if (u.pathname === '/api/v1/documents') return send(200, { documents: [...docs].reverse(), pagination: { hasMore: false } });
    const d = m && docs.find((x) => x.id === m[1]);
    if (!d) return fail(404, 'NOT_FOUND');
    if (m[2] === '/revisions') {
      const chain = docs.filter((x) => x.contract_key === d.contract_key);
      if (chain.some((x) => x.lifecycle === 'draft')) return fail(409, 'CONTRACT_DRAFT_EXISTS');
      return send(201, { document: add(body, { lifecycle: 'draft', contract_key: d.contract_key, revision: chain.length + 1 }) });
    }
    if (m[2] === '/activate') {
      const old = docs.find((x) => x.contract_key === d.contract_key && x.lifecycle === 'active');
      if (old) old.lifecycle = 'superseded';
      d.lifecycle = 'active';
      return send(200, { document: d, superseded: old ? { document_id: old.id } : null });
    }
    if (req.method === 'PATCH') { if (body.content) d.raw_content = body.content; Object.assign(d.metadata, body.metadata ?? {}); return send(200, {}); }
    return send(200, { document: d });
  });
});

srv.listen(0, async () => {
  process.env.BHARAG_API_URL = `http://127.0.0.1:${srv.address().port}/api/v1`;
  process.env.BHARAG_SOPS_KEY = 'k';
  const tools = require(path.join(DIST, 'server/src/mcp/sopTools.js'));
  const sops = require(path.join(DIST, 'server/src/sops.js'));
  const tool = (name, args, deps = { access: 'write' }) => [...tools.SOP_READ_TOOLS, ...tools.SOP_WRITE_TOOLS].find((t) => t.name === name).handler(args, deps);
  const who = { requester_user_id: 'U0AEW3TBYH1', source_link: 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1795439220538429' };
  const title = 'SOP -- Sovereign Context Layer';
  const key = 'sop/sovereign-context-layer';

  assert.equal((await tool('log_sop', { ...who, title, content: 'v1 text', draft: true })).reason, 'contract_key_required');
  assert.equal((await tool('log_sop', { ...who, title, content: 'v1 text', contract_key: 'Bad Key' })).reason, 'bad_contract_key');
  assert.equal((await tool('log_sop', { ...who, title, content: 'v1 text', contract_key: key, draft: false })).reason, 'draft_only');
  assert.equal(docs.length, 0, 'a refusal writes nothing');

  const v1 = await tool('log_sop', { ...who, title, content: 'v1 text', contract_key: key });
  assert.equal(v1.ok, true); assert.equal(v1.verified, true); assert.equal(v1.lifecycle, 'draft'); assert.equal(docs[0].lifecycle, 'draft');
  let read = await tool('read_sop', { title });
  assert.match(read.warning, /^DRAFT/, 'a draft is never read as a rule');
  const second = await tool('log_sop', { ...who, title, content: 'v2 text', contract_key: key });
  assert.equal(second.ok, false); assert.match(second.message, /One open draft/);

  assert.equal((await tool('activate_sop', { id: v1.id, reason: 'agreed', requester_user_id: who.requester_user_id })).reason, 'confirm_required');
  assert.equal((await tool('activate_sop', { id: v1.id, confirm: `ACTIVATE ${v1.id}`, reason: 'agreed', requester_user_id: who.requester_user_id }, { access: 'write', agent: 'genie' })).reason, 'agent_not_permitted');
  const a1 = await tool('activate_sop', { id: v1.id, confirm: `ACTIVATE ${v1.id}`, reason: 'agreed', requester_user_id: who.requester_user_id });
  assert.equal(a1.ok, true); assert.equal(docs[0].lifecycle, 'active');

  const locked = await tool('edit_sop', { id: v1.id, content: 'changed', reason: 'x', requester_user_id: who.requester_user_id });
  assert.equal(locked.reason, 'version_locked'); assert.equal(docs[0].raw_content, 'v1 text');

  const v2 = await tool('log_sop', { ...who, title, content: 'v2 text', contract_key: key });
  assert.equal(v2.ok, true); assert.equal(v2.revision, 2);
  read = await tool('read_sop', { title });
  assert.equal(read.id, v1.id, 'by title, the live version is read, not the newer draft'); assert.equal(read.warning, undefined);
  let list = await sops.read({ fresh: true });
  assert.equal(list.sops.filter(sops.isLive).length, 1);
  assert.ok(list.sops.every((s) => s.same_title === 1), 'a draft of a contract is not a copy');

  await tool('activate_sop', { id: v2.id, confirm: `ACTIVATE ${v2.id}`, reason: 'agreed', requester_user_id: who.requester_user_id });
  assert.equal(docs[0].lifecycle, 'superseded');
  read = await tool('read_sop', { id: v1.id });
  assert.match(read.warning, /^SUPERSEDED/);
  read = await tool('read_sop', { title });
  assert.equal(read.id, v2.id);

  // An ordinary SOP (no contract_key) is saved live, as before, and a draft cannot take its title.
  const plain = await tool('log_sop', { ...who, title: 'SOP -- Plain rule', content: 'text' });
  assert.equal(plain.ok, true); assert.equal(plain.lifecycle, undefined);
  assert.equal((await tool('log_sop', { ...who, title: 'SOP -- Plain rule', content: 'other', contract_key: 'sop/plain' })).reason, 'already_held');
  console.log('sop-versions: all checks passed');
  srv.close();
});
