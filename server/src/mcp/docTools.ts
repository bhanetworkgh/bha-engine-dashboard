/**
 * Files and documents for the Bays agent (2026-09-24, Destiny): the last
 * things it did through n8n tools of its own.
 *
 *   `read_slack_file`     — read only, on both connections. A file somebody
 *                            shared with Bays, as text; a PDF has its text
 *                            layer extracted (`../pdf.ts`, no dependency).
 *   `share_doc`           — anyone with the link can read.
 *   `unshare_doc`         — the way back from that (2026-10-10): the public
 *                            link is turned off and nothing else is touched.
 *   `grant_drive_access`  — one person, **@bhanetwork.org only**, enforced
 *                            here in code and never left to a prompt.
 *   `create_doc`          — a Google Doc in a folder, for the daily digest
 *                            archive (`Bays — Daily Digests`). Chosen over a
 *                            `digest_archive` option on another tool: a Doc in
 *                            a folder is one thing, and one tool that does one
 *                            thing is one a caller can reason about.
 *
 * The four that change Drive are write tools: only on the write connection,
 * every call — refused and dry-run ones included — on `engine_mcp_writes`,
 * opened before the call and closed after it, like the record tools.
 *
 * From 2026-10-04 (8185) `share_doc` and `grant_drive_access` (and
 * `unshare_doc` from the day it was added) do not act when
 * an **agent** calls them: every check below still runs first, and then a
 * person is asked in Slack (`../approvals.ts`). The agent is answered
 * `awaiting_approval`; the real call happens only when Destiny or Jason
 * approves, through this same handler.
 */
import * as google from '../google';
import * as slack from '../slack';
import * as mirror from '../mirror';
import * as approvals from '../approvals';
import { extractPdfText } from '../pdf';
import { extractDocxText, isZip, zipNames } from '../docx';
import { extractXlsxText } from '../xlsx';
import { readDocument } from '../documentRead';
import * as sopRules from '../sopRules';
import { recordRuling } from '../sopRuleEvents';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition, ToolDeps } from './tools';

/** The cap on text handed back, in characters. */
export const TEXT_CAP = 30_000;
/** Who is told when an address outside the domain is refused: Destiny. */
export const DOMAIN_GUARD_DM = 'U0AEW3TBYH1';
export const ALLOWED_DOMAIN = 'bhanetwork.org';
const ROLES = ['reader', 'commenter', 'writer'] as const;
type Role = (typeof ROLES)[number];

const WRITE_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

/**
 * The domain rule, in one function so it cannot be spelled two ways. Exactly
 * one `@`, a non-empty local part with no whitespace, and a domain that **is**
 * bhanetwork.org — so `x@evil-bhanetwork.org`, `x@bhanetwork.org.evil.com` and
 * `x@sub.bhanetwork.org` are all refused.
 */
export function isBhaEmail(raw: string): boolean {
  const e = raw.trim().toLowerCase();
  return /^[^@\s]+@bhanetwork\.org$/.test(e);
}

function str(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  return typeof v === 'string' ? v.trim() : '';
}

function errorOf(e: unknown): { step: string | null; status: number | null; message: string } {
  if (e instanceof google.GoogleError) return { step: e.step, status: e.status, message: e.message };
  return { step: null, status: null, message: e instanceof Error ? e.message : String(e) };
}

/* ------------------------------------------------------- read_slack_file */

/**
 * Not text: a NUL byte in the first 8 KB, or a known picture signature. Text
 * files never carry NUL; UTF-16 text would, and is not something Slack users
 * share, so it is named rather than misread.
 */
export function isBinary(b: Buffer): boolean {
  const head = b.subarray(0, 8192);
  if (head.includes(0)) return true;
  const sig = head.subarray(0, 4).toString('hex');
  return sig.startsWith('89504e47') || sig.startsWith('ffd8ff') || sig.startsWith('47494638');
}

/**
 * A downloaded file as text, by what it is: a PDF's text layer, a Word file's body, plain text.
 * Anything else is named and refused, never returned as bytes read as text. Shared by
 * read_slack_file and the evidence store (28 Oct 2026), so the two read a file the same way.
 */
export type FileText = { ok: true; text: string; extra: Record<string, unknown> } | ({ ok: false } & Record<string, unknown>);
export function extractFileText(bytes: Buffer, content_type: string): FileText {
  const isPdf = content_type.includes('application/pdf') || bytes.subarray(0, 5).toString('latin1') === '%PDF-';
  let text: string;
  let extra: Record<string, unknown> = {};
  if (isPdf) {
    let r;
    try {
      r = extractPdfText(bytes);
    } catch (e) {
      return { ok: false, outcome: 'no_text_layer', reason: 'no_text_layer', type: 'pdf', bytes: bytes.length, step: 'extract PDF text', message: `The PDF could not be read: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (r.encrypted) return { ok: false, outcome: 'no_text_layer', reason: 'no_text_layer', type: 'pdf', pages: r.pages, bytes: bytes.length, message: 'The PDF is encrypted, and encrypted PDFs are not decrypted here — no text was read.' };
    // 24 Dec 2026 (ERC2): a page this reader could not unpack is never called a page with no text.
    if (!r.text.replace(/\s/g, '') && r.undecoded.length) {
      return { ok: false, outcome: 'pdf_not_decoded', reason: 'pdf_not_decoded', type: 'pdf', pages: r.pages, bytes: bytes.length, fix_by: 'engine', message: `The PDF's text is stored as ${r.undecoded.join(', ')}, which this reader does not unpack. That is a gap in the reader, not a fault in the file: do not ask the builder to send it again.` };
    }
    if (!r.text.replace(/\s/g, '')) {
      return {
        ok: false,
        outcome: 'no_text_layer',
        reason: 'no_text_layer',
        type: 'pdf',
        pages: r.pages,
        bytes: bytes.length,
        message: `The PDF has ${r.pages} page${r.pages === 1 ? '' : 's'} and no text layer — it is scanned or made of images${r.unmapped ? `, or its ${r.unmapped} strings use a font with no Unicode map` : ''}.`,
      };
    }
    text = r.text;
    extra = { type: 'pdf', pages: r.pages, ...(r.undecoded.length ? { text_incomplete: `Part of the PDF is stored as ${r.undecoded.join(', ')}, which this reader does not unpack, so some of its text is missing here.` } : {}), ...(r.unmapped ? { unmapped_strings: r.unmapped, note: `${r.unmapped} strings used a font with no Unicode map and were left out.` } : {}) };
  } else if (isZip(bytes)) {
    // A .docx is a zip with word/document.xml (26 Oct 2026). Any other zip
    // (a spreadsheet, slides, an archive) is named and refused, never
    // handed back as bytes read as text.
    const names = zipNames(bytes);
    if (names.includes('xl/workbook.xml')) {
      try {
        const x = extractXlsxText(bytes);
        if (!x.text) return { ok: false, outcome: 'no_text_layer', reason: 'no_text_layer', type: 'xlsx', bytes: bytes.length, message: 'The spreadsheet has no filled cells.' };
        return { ok: true, text: x.text, extra: { type: 'xlsx', sheets: x.sheets, rows: x.rows, note: 'Cells are joined by " | ". A date may show as a number of days, which is how Excel stores it.' } };
      } catch (e) {
        return { ok: false, outcome: 'unreadable', reason: 'unreadable', type: 'xlsx', bytes: bytes.length, step: 'extract spreadsheet cells', message: `The spreadsheet could not be read: ${e instanceof Error ? e.message : String(e)}` };
      }
    }
    if (!names.includes('word/document.xml')) {
      const kind = names.some((n) => n.startsWith('xl/')) ? 'an Excel workbook in a form not read here (.xlsb, or damaged)' : names.some((n) => n.startsWith('ppt/')) ? 'a PowerPoint deck (.pptx)' : 'a zip archive';
      return { ok: false, outcome: 'unsupported_type', reason: 'unsupported_type', type: content_type.split(';')[0] || 'application/zip', bytes: bytes.length, message: `This file is ${kind}, which is not read here. PDFs, Word (.docx), Excel (.xlsx) and plain text files are. Ask for it as a PDF or a .docx.` };
    }
    let r;
    try {
      r = extractDocxText(bytes);
    } catch (e) {
      return { ok: false, outcome: 'unreadable', reason: 'unreadable', type: 'docx', bytes: bytes.length, step: 'extract Word text', message: `The Word file could not be read: ${e instanceof Error ? e.message : String(e)}` };
    }
    if (!r.text.replace(/\s/g, '')) {
      return { ok: false, outcome: 'no_text_layer', reason: 'no_text_layer', type: 'docx', bytes: bytes.length, images: r.images, message: `The Word file has no text in its body${r.images ? ` (it holds ${r.images} picture${r.images === 1 ? '' : 's'}, which are not read)` : ''}.` };
    }
    text = r.text;
    extra = { type: 'docx', paragraphs: r.paragraphs, tables: r.tables, ...(r.images ? { images_skipped: r.images, note: `${r.images} picture${r.images === 1 ? '' : 's'} in the document were not read.` } : {}) };
  } else if (isBinary(bytes)) {
    // An image, an old .doc, or anything else that is not text: named, never dumped.
    const old = bytes.length >= 4 && bytes.readUInt32LE(0) === 0xe011cfd0;
    return {
      ok: false,
      outcome: 'unsupported_type',
      reason: 'unsupported_type',
      type: content_type.split(';')[0] || 'unknown',
      bytes: bytes.length,
      message: old
        ? 'This is an old-format Office file (.doc, .xls or .ppt), which is not read here. Ask for it as a PDF or a .docx.'
        : `This file (${content_type.split(';')[0] || 'unknown type'}) is not text, so it is not read here. PDFs, Word (.docx) and plain text files are.`,
    };
  } else {
    text = bytes.toString('utf8');
    extra = { type: content_type.split(';')[0] || 'unknown' };
  }
  return { ok: true, text, extra };
}

export const readSlackFile: ToolDefinition = {
  name: 'read_slack_file',
  description: `Read a file somebody shared in Slack, as text, by file_id (F…) or url. Only https://files.slack.com/ addresses (url_private or url_private_download) — anything else is refused not_a_slack_file_url. Downloaded with the Bays bot token. A PDF has its typed text extracted, and each photo or scanned page in it is read by a vision model and set in at its page, labelled a candidate, not proof; a Word file (.docx) has its body read, paragraphs in order and each table row as one line with its cells joined by " | "; an Excel workbook (.xlsx) has its cells read, a row per line; a plain text file is returned as text. Anything else (slides, an image, which read_slack_media reads, an old .doc, a zip) is refused unsupported_type naming what it is, never returned as bytes: ask the person for a PDF or a .docx. At most ${TEXT_CAP} characters a call: when truncated is true, call again with offset = next_offset for the rest. pages_not_read names every page that was not read, why, and fix_by: builder (send a clearer photo or another format) or engine (our reader failed: never ask the builder to send it again). Outcomes: extracted, no_text_layer (nothing to read, or an encrypted PDF), pdf_not_decoded and reader_failed (ours to fix, not the builder's), unsupported_type, unreadable (a damaged Word file), file_not_found (404), not_authorised (401/403, or Slack redirecting to sign-in). Read only.`,
  inputSchema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The file’s url_private or url_private_download, e.g. https://files.slack.com/files-pri/T…/F…/report.pdf' },
      file_id: { type: 'string', description: 'The Slack file id, F…. Use this when you have no url; never build a url yourself.' },
      offset: { type: 'number', description: 'Character to start from, for a long file. Default 0.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Read a Slack file as text' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const url = str(args, 'url');
    const fileId = str(args, 'file_id');
    const answer = await (async (): Promise<Record<string, unknown>> => {
      if (!fileId && !slack.isSlackFileUrl(url)) return { ok: false, reason: 'not_a_slack_file_url', message: 'Only https://files.slack.com/ addresses are read. Pass the file’s url_private or url_private_download, or its file_id.' };
      if (!slack.slackConfigured()) return { ok: false, reason: 'not_configured', message: `${slack.SLACK_TOKEN_VAR} is not set on this server, so no Slack file can be downloaded.` };
      const byId = fileId ? await slack.fetchFile(fileId) : null;
      if (byId && !byId.ok) return { ...byId, outcome: byId.reason };
      const d = byId ?? (await slack.download(url));
      if (!d.ok) return { ok: false, outcome: d.outcome, reason: d.outcome, status: d.status || null, step: 'download from files.slack.com', message: d.message };
      const ft = await readDocument(d.bytes, d.content_type, byId ? byId.name : (url.split('?')[0].split('/').pop() ?? ''));
      if (!ft.ok) return ft;
      const { text, extra } = ft;
      // 21 Nov 2026: a long file is read on with offset. Until then anything past the cap could not be read at all
      // (Ahad's 63 KB evidence report would have been cut at 30,000 characters).
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
      const truncated = offset + TEXT_CAP < text.length;
      return { ok: true, outcome: 'extracted', ...extra, bytes: d.bytes.length, chars: text.length, offset, truncated, ...(truncated ? { cap: TEXT_CAP, next_offset: offset + TEXT_CAP } : {}), text: text.slice(offset, offset + TEXT_CAP) };
    })();
    await mirror.logWrite({
      endpoint: 'mcp:read_slack_file',
      kind: 'slack_file',
      method: 'MCP',
      key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET',
      outcome: 'read',
      // The path only: a Slack file url carries no secret, but its query can.
      detail: `${fileId || url.split('?')[0].slice(0, 200)} → ${String(answer.outcome ?? answer.reason)}${answer.chars !== undefined ? ` (${String(answer.chars)} chars)` : ''}`,
      ms: Date.now() - t0,
    });
    return answer;
  },
};

/* --------------------------------------------------------- the Drive writes */

async function audited(
  tool: string,
  args: Record<string, unknown>,
  deps: ToolDeps,
  run: () => Promise<{ outcome: string; detail: string | null; answer: Record<string, unknown>; target?: string | null }>,
): Promise<Record<string, unknown>> {
  const dry = args.dry_run === true;
  const requester = str(args, 'requester_user_id') || null;
  const audit = await auditOpen({ tool, args, access: deps.access, kind: 'google_drive', requester, dry_run: dry });
  try {
    const r = await run();
    await auditClose(audit, { outcome: r.outcome, detail: r.detail, natural_id: r.target ?? null, after: r.answer });
    return { ...r.answer, audit_id: audit };
  } catch (e) {
    const err = errorOf(e);
    await auditClose(audit, { outcome: 'failed', detail: err.message });
    return { ok: false, reason: 'google_error', step: err.step, status: err.status, message: err.message, audit_id: audit };
  }
}

const DRY = { dry_run: { type: 'boolean', description: 'Check the call and say what would happen, without calling Google.' } };
const REQUESTER = { requester_user_id: { type: 'string', description: 'Slack id of the person asking, for the audit line.' } };
/** Where the ask came from, so the approval card can be posted in the same thread. */
export const ORIGIN = {
  channel_id: { type: 'string', description: 'The Slack channel the ask came from (channel_id in the [Slack context] block). The approval card is posted there; leave it out when the ask did not come from Slack.' },
  thread_ts: { type: 'string', description: 'The Slack thread the ask came from (thread_ts in the [Slack context] block), so the approval card lands in that thread.' },
};
const APPROVAL_NOTE =
  ' Called by an agent, this does not act: a person is asked in Slack and the answer is ok:false, reason awaiting_approval, with the card link. Only Destiny or Jason can approve; the result is posted on the card. That answer is not a failure — say it is waiting and do not call again.';

/** A Drive file's name for the approval card, or nothing when it cannot be read. */
async function fileLabel(id: string): Promise<string> {
  try {
    const m = await google.fileMeta(id);
    return `"${m.name}" (${m.webViewLink ?? google.docLink(id)})`;
  } catch {
    return google.docLink(id);
  }
}

export const shareDoc: ToolDefinition = {
  name: 'share_doc',
  description:
    `Make a Google Doc (or any Drive file) readable by anyone with the link: Drive permission {role: reader, type: anyone}, supportsAllDrives. Returns {ok, document_id, permission_id, link}. Audited on engine_mcp_writes.${APPROVAL_NOTE}`,
  inputSchema: {
    type: 'object',
    properties: { document_id: { type: 'string', description: 'The Drive file id — the part of a Docs link after /d/.' }, ...DRY, ...REQUESTER, ...ORIGIN },
    required: ['document_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true, title: 'Share a Doc with anyone who has the link' },
  handler: (args, deps) =>
    audited('share_doc', args, deps, async () => {
      const id = str(args, 'document_id');
      if (!id) return { outcome: 'refused', detail: 'no document_id', answer: { ok: false, reason: 'bad_argument', message: '"document_id" is required.' } };
      if (args.dry_run === true) {
        return { outcome: 'dry_run', detail: null, target: id, answer: { ok: true, dry_run: true, would: { document_id: id, permission: { role: 'reader', type: 'anyone' } }, google_configured: google.googleConfigured() } };
      }
      if (!google.googleConfigured()) return { outcome: 'refused', detail: 'not configured', target: id, answer: { ok: false, reason: 'not_configured', message: google.notConfiguredMessage() } };
      if (approvals.needsApproval()) {
        const asked = approvals.pendingAnswer(await approvals.request({ tool: 'share_doc', args, target: id, summary: `make the file ${await fileLabel(id)} readable by anyone who has the link` }));
        return { ...asked, target: id };
      }
      const p = await google.shareAnyone(id);
      let link = google.docLink(id);
      try {
        link = (await google.fileMeta(id)).webViewLink ?? link;
      } catch {
        /* the share landed; the fallback link is the Docs one */
      }
      return { outcome: 'applied', detail: `anyone reader ${p.permission_id}`, target: id, answer: { ok: true, document_id: id, permission_id: p.permission_id, link } };
    }),
};

/** Who a permission is for, in words a person can check against Drive's own Share dialog. */
function whoOf(p: google.DrivePermission): string {
  if (p.type === 'anyone') return 'anyone with the link';
  if (p.type === 'domain') return `everyone at ${p.domain ?? 'the domain'}`;
  return p.emailAddress ?? `${p.type} ${p.id}`;
}
const accessOf = (p: google.DrivePermission) => ({ who: whoOf(p), type: p.type, role: p.role });

/**
 * The way back from `share_doc` (2026-10-10, Destiny — Jason's ask of 9 Oct on
 * the Logstream v0 design note: "turn off the public 'anyone with the link'
 * permission"). Until this, the server could open a file to the internet and
 * had no way to close it again; Bays said so twice in that thread.
 *
 * It removes Drive permissions of type `anyone` and nothing else. The domain
 * permission and every named person are never touched, so nobody at BHA loses
 * a file by it. Three things it must not do quietly:
 *
 *   - **say it closed a link that was never open** — a file with no public
 *     permission is refused `not_public`, and nothing is called;
 *   - **say it closed a link Drive kept** — the permissions are read again
 *     after the removal, and it is `ok: true` only when none of type `anyone`
 *     is left;
 *   - **act for an agent on its own** — the same approval card as `share_doc`.
 *     Closing is the safe direction, but one rule for every sharing change is
 *     a rule nobody has to remember the exceptions to.
 */
export const unshareDoc: ToolDefinition = {
  name: 'unshare_doc',
  description:
    `Turn off "anyone with the link" on a Google Doc or any Drive file — the opposite of share_doc. Removes every Drive permission of type anyone and nothing else: the ${ALLOWED_DOMAIN} domain and each named person keep exactly the access they have. The file's permissions are read first: a file with no public link is refused ok:false, reason not_public, and nothing is changed. They are read again afterwards, and the answer is ok:true only when no public permission is left. Returns {ok, document_id, public_link_removed, removed, still_has_access, link}. dry_run reads the permissions and says what would be removed, changing nothing. Audited on engine_mcp_writes.${APPROVAL_NOTE}`,
  inputSchema: {
    type: 'object',
    properties: { document_id: { type: 'string', description: 'The Drive file id — the part of a Docs link after /d/.' }, ...DRY, ...REQUESTER, ...ORIGIN },
    required: ['document_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, idempotentHint: true, title: 'Turn off a file’s public link' },
  handler: (args, deps) =>
    audited('unshare_doc', args, deps, async () => {
      const id = str(args, 'document_id');
      if (!id) return { outcome: 'refused', detail: 'no document_id', answer: { ok: false, reason: 'bad_argument', message: '"document_id" is required.' } };
      // Unlike share_doc, a dry run here reads Drive: what would be removed is a fact about the file, not about the call.
      if (!google.googleConfigured()) return { outcome: 'refused', detail: 'not configured', target: id, answer: { ok: false, reason: 'not_configured', message: google.notConfiguredMessage() } };
      const before = await google.listPermissions(id);
      const open = before.filter((p) => p.type === 'anyone');
      const kept = before.filter((p) => p.type !== 'anyone').map(accessOf);
      if (!open.length) {
        return {
          outcome: 'refused',
          detail: 'not_public: no permission of type anyone',
          target: id,
          answer: { ok: false, reason: 'not_public', document_id: id, message: 'This file has no "anyone with the link" access, so there is nothing to turn off. Nothing was changed.', still_has_access: kept },
        };
      }
      const would = open.map((p) => ({ permission_id: p.id, role: p.role }));
      if (args.dry_run === true) {
        return { outcome: 'dry_run', detail: `would remove ${open.length} anyone permission${open.length === 1 ? '' : 's'}`, target: id, answer: { ok: true, dry_run: true, would: { document_id: id, remove: would }, keeps: kept } };
      }
      if (approvals.needsApproval()) {
        const asked = approvals.pendingAnswer(
          await approvals.request({ tool: 'unshare_doc', args, target: id, summary: `turn off "anyone with the link" on the file ${await fileLabel(id)}, so only the people it is shared with by name or through ${ALLOWED_DOMAIN} can open it` }),
        );
        return { ...asked, target: id };
      }
      const removed: { permission_id: string; role: string }[] = [];
      try {
        for (const p of open) {
          await google.deletePermission(id, p.id);
          removed.push({ permission_id: p.id, role: p.role });
        }
      } catch (e) {
        const err = errorOf(e);
        return {
          outcome: 'failed',
          detail: `removed ${removed.length} of ${open.length}, then: ${err.message}`,
          target: id,
          answer: { ok: false, reason: 'google_error', step: err.step, status: err.status, document_id: id, public_link_removed: false, removed, message: `${removed.length ? `${removed.length} of ${open.length} public permissions were removed before this, and the file is still public. ` : 'Nothing was changed. '}${err.message}` },
        };
      }
      // The proof: Drive is asked again, and its answer is what this tool reports.
      const after = await google.listPermissions(id);
      const left = after.filter((p) => p.type === 'anyone');
      const still = after.filter((p) => p.type !== 'anyone').map(accessOf);
      if (left.length) {
        return {
          outcome: 'failed',
          detail: `still public after removing ${removed.length}: ${left.map((p) => p.id).join(', ')}`,
          target: id,
          answer: { ok: false, reason: 'still_public', document_id: id, public_link_removed: false, removed, message: `Drive took the removal and the file is still readable by anyone with the link (permission ${left.map((p) => p.id).join(', ')}). It is not closed.`, still_has_access: still },
        };
      }
      let link = google.docLink(id);
      try {
        link = (await google.fileMeta(id)).webViewLink ?? link;
      } catch {
        /* the link is closed; the fallback link is the Docs one */
      }
      return { outcome: 'applied', detail: `removed anyone ${removed.map((r) => r.permission_id).join(', ')}; read back, none left`, target: id, answer: { ok: true, document_id: id, public_link_removed: true, removed, still_has_access: still, link } };
    }),
};

export const grantDriveAccess: ToolDefinition = {
  name: 'grant_drive_access',
  description: `Give one person access to a Drive file: role reader (default), commenter or writer. **Only addresses ending @${ALLOWED_DOMAIN}** — enforced by the server, not the prompt. Anything else is refused ok:false, reason non_bhanetwork_email, nothing is shared, and Destiny is sent a Slack DM naming the address and the file. Audited on engine_mcp_writes.${APPROVAL_NOTE}`,
  inputSchema: {
    type: 'object',
    properties: {
      file_id: { type: 'string', description: 'The Drive file id.' },
      email: { type: 'string', description: `The person’s @${ALLOWED_DOMAIN} address.` },
      role: { type: 'string', enum: [...ROLES], description: 'Default reader.' },
      ...DRY,
      ...REQUESTER,
      ...ORIGIN,
    },
    required: ['file_id', 'email'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: `Grant one @${ALLOWED_DOMAIN} person access to a Drive file` },
  handler: (args, deps) =>
    audited('grant_drive_access', args, deps, async () => {
      const fileId = str(args, 'file_id');
      const email = str(args, 'email').toLowerCase();
      const role = (str(args, 'role') || 'reader') as Role;
      if (!fileId || !email) return { outcome: 'refused', detail: 'missing file_id or email', answer: { ok: false, reason: 'bad_argument', message: '"file_id" and "email" are both required.' } };
      if (!ROLES.includes(role)) return { outcome: 'refused', detail: `bad role ${role}`, target: fileId, answer: { ok: false, reason: 'bad_argument', message: `"role" must be one of ${ROLES.join(', ')}.` } };
      const access = sopRules.checkBuilderAccess(email, ALLOWED_DOMAIN);
      if (args.dry_run !== true) await recordRuling({ outcome: access.allowed ? 'allowed' : 'refused', rule: access.rule, sources: access.sources, subject: fileId, tool: 'grant_drive_access', agent: deps.agent, requester: str(args, 'requester_user_id') || null, detail: { email_domain: email.split('@')[1] ?? null, role } });
      if (!isBhaEmail(email)) {
        // The hard rule. Nothing is shared; Destiny is told, whether or not
        // this is a dry run, because somebody asked for it either way.
        const requester = str(args, 'requester_user_id');
        const sent = await slack.dm(
          DOMAIN_GUARD_DM,
          `:no_entry: grant_drive_access refused an address outside ${ALLOWED_DOMAIN}.\n• Email: ${email}\n• File: ${fileId}\n• Role asked for: ${role}${requester ? `\n• Asked by: <@${requester}>` : ''}\nNothing was shared.`,
        );
        return {
          outcome: 'refused',
          detail: `non_bhanetwork_email ${email}; DM ${sent.ok ? 'sent' : `not sent — ${sent.detail}`}`,
          target: fileId,
          answer: {
            ok: false,
            reason: 'non_bhanetwork_email',
            message: `Only @${ALLOWED_DOMAIN} addresses can be given access. Nothing was shared.`,
            email,
            file_id: fileId,
            destiny_notified: sent.ok,
            ...(sent.ok ? {} : { notify_error: sent.detail }),
          },
        };
      }
      if (args.dry_run === true) {
        return { outcome: 'dry_run', detail: null, target: fileId, answer: { ok: true, dry_run: true, would: { file_id: fileId, permission: { role, type: 'user', emailAddress: email } }, google_configured: google.googleConfigured() } };
      }
      if (!google.googleConfigured()) return { outcome: 'refused', detail: 'not configured', target: fileId, answer: { ok: false, reason: 'not_configured', message: google.notConfiguredMessage() } };
      if (approvals.needsApproval()) {
        const asked = approvals.pendingAnswer(await approvals.request({ tool: 'grant_drive_access', args: { ...args, email, role }, target: fileId, summary: `give ${email} ${role} access to the file ${await fileLabel(fileId)}` }));
        return { ...asked, target: fileId };
      }
      const p = await google.grantUser(fileId, email, role);
      return { outcome: 'applied', detail: `${email} ${role} ${p.permission_id}`, target: fileId, answer: { ok: true, file_id: fileId, email, role, permission_id: p.permission_id } };
    }),
};

export const createDoc: ToolDefinition = {
  name: 'create_doc',
  description:
    'Create a Google Doc in a Drive folder with the given text — used for the daily digest archive (folder "Bays — Daily Digests", 1lbNlyzOknDu2mjWaOIeyUrWj-3mmax-V). Returns {ok, doc_id, link}. If the Doc is made but its text is not written, answers ok:false with the doc_id so the empty Doc is not lost. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      folder_id: { type: 'string', description: 'The Drive folder id.' },
      title: { type: 'string' },
      content: { type: 'string', description: 'Plain text; line breaks are kept.' },
      ...DRY,
      ...REQUESTER,
    },
    required: ['folder_id', 'title', 'content'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Create a Google Doc in a folder' },
  handler: (args, deps) =>
    audited('create_doc', args, deps, async () => {
      const folder = str(args, 'folder_id');
      const title = str(args, 'title');
      const content = typeof args.content === 'string' ? args.content : '';
      if (!folder || !title) return { outcome: 'refused', detail: 'missing folder_id or title', answer: { ok: false, reason: 'bad_argument', message: '"folder_id" and "title" are required.' } };
      if (args.dry_run === true) {
        return { outcome: 'dry_run', detail: null, target: folder, answer: { ok: true, dry_run: true, would: { folder_id: folder, title, content_chars: content.length }, google_configured: google.googleConfigured() } };
      }
      if (!google.googleConfigured()) return { outcome: 'refused', detail: 'not configured', target: folder, answer: { ok: false, reason: 'not_configured', message: google.notConfiguredMessage() } };
      const d = await google.createDoc(folder, title, content);
      if (!d.content_written) {
        return {
          outcome: 'failed',
          detail: `doc ${d.doc_id} made, text not written: ${d.error}`,
          target: d.doc_id,
          answer: { ok: false, reason: 'content_not_written', step: 'write the Doc text (docs batchUpdate)', doc_id: d.doc_id, link: d.link, message: `The Doc exists but is empty: ${d.error}` },
        };
      }
      return { outcome: 'applied', detail: `doc ${d.doc_id} in ${folder}`, target: d.doc_id, answer: { ok: true, doc_id: d.doc_id, link: d.link, folder_id: folder, title } };
    }),
};


/* ------------------------------------------- read_doc and edit_doc (20 Nov 2026) */

/** A Docs link or a bare id, to the id. */
function docIdOf(v: string): string {
  const m = v.match(/\/d\/([A-Za-z0-9_-]{20,})/);
  return m ? m[1] : v.trim();
}

/**
 * Genie rebuild step 13 (20 Nov 2026, Destiny): Genie is the agent people tag, and Bays read and edited
 * Google Docs through n8n nodes Genie does not have. These are the same two jobs on this server's own
 * Google credential (google.ts), so the tool is one Genie and a person on the connector can both call.
 */
export const readDoc: ToolDefinition = {
  name: 'read_doc',
  description:
    'Read the full current text of a Google Doc, or the cells of a Google Sheet or .xlsx file in Drive, by its id or link: a Doc as paragraphs in order with a table row per line; a spreadsheet sheet by sheet, one row per line, cells joined by " | ". Use it whenever someone asks what a doc or sheet says, and before edit_doc so you copy the exact text to replace (edit_doc changes Docs only). Returns {ok, doc_id, kind (doc | spreadsheet), title, text, chars, truncated, link}; 30,000 characters at most, offset for the rest. Read only.',
  inputSchema: {
    type: 'object',
    properties: {
      document_id: { type: 'string', description: 'The Doc or Sheet id, or its link.' },
      offset: { type: 'number', description: 'Character to start from, for a long file. Default 0.' },
    },
    required: ['document_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: true, title: 'Read a Google Doc or Sheet' },
  handler: async (args) => {
    const id = docIdOf(str(args, 'document_id'));
    if (!id) return { ok: false, reason: 'bad_argument', message: '"document_id" is required.' };
    if (!google.googleConfigured()) return { ok: false, reason: 'not_configured', message: google.notConfiguredMessage() };
    const page = (title: string, all: string, link: string, extra: Record<string, unknown>) => {
      const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
      const truncated = offset + TEXT_CAP < all.length;
      return { ok: true, doc_id: id, ...extra, title, text: all.slice(offset, offset + TEXT_CAP), chars: all.length, offset, truncated, ...(truncated ? { next_offset: offset + TEXT_CAP } : {}), link };
    };
    const failed = (e: unknown) => {
      const status = e instanceof google.GoogleError ? e.status : 0;
      return { ok: false, reason: status === 404 ? 'doc_not_found' : status === 403 ? 'not_authorised' : 'unreadable', message: e instanceof Error ? e.message : String(e) };
    };
    try {
      const d = await google.readDoc(id);
      return page(d.title, d.text, google.docLink(id), { kind: 'doc' });
    } catch (docError) {
      // Docs refuses anything that is not a Doc (a Sheet answers 404 or 400), so ask Drive what the file is.
      let meta: Awaited<ReturnType<typeof google.fileMeta>>;
      try {
        meta = await google.fileMeta(id);
      } catch {
        return failed(docError);
      }
      if (meta.mimeType !== google.SHEET_MIME && meta.mimeType !== google.XLSX_MIME) return failed(docError);
      try {
        const x = extractXlsxText(await google.spreadsheetBytes(id, meta.mimeType));
        return page(meta.name, x.text, meta.webViewLink ?? `https://docs.google.com/spreadsheets/d/${id}/edit`, { kind: 'spreadsheet', sheets: x.sheets, rows: x.rows });
      } catch (e) {
        return failed(e);
      }
    }
  },
};

export const editDoc: ToolDefinition = {
  name: 'edit_doc',
  description:
    'Change a Google Doc\'s text: replacements (each {find, replace}, exact and case-sensitive, every place it appears; an empty replace deletes) and/or append (text added at the end). Read the Doc with read_doc first and copy the exact text. Only on an explicit ask. A find that matched nothing is ok:false, reason not_found, naming it; the other changes still landed and are listed. Formatting (headings, bold) is not changed. Returns {ok, doc_id, changed, appended, link}. dry_run says what would change and calls Google for nothing. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      document_id: { type: 'string', description: 'The Doc id, or a Docs link.' },
      replacements: { type: 'array', items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'], additionalProperties: false } },
      append: { type: 'string', description: 'Text to add at the end of the Doc.' },
      ...DRY,
      ...REQUESTER,
      ...ORIGIN,
    },
    required: ['document_id'],
    additionalProperties: false,
  },
  annotations: { ...WRITE_ANNOTATIONS, title: 'Change a Google Doc\'s text' },
  handler: (args, deps) =>
    audited('edit_doc', args, deps, async () => {
      const id = docIdOf(str(args, 'document_id'));
      const reps = (Array.isArray(args.replacements) ? args.replacements : [])
        .filter((x): x is { find: string; replace: string } => !!x && typeof (x as { find?: unknown }).find === 'string' && (x as { find: string }).find.length > 0 && typeof (x as { replace?: unknown }).replace === 'string')
        .slice(0, 50);
      const append = typeof args.append === 'string' && args.append.trim() ? args.append : '';
      if (!id || (!reps.length && !append)) return { outcome: 'refused', detail: 'nothing to change', answer: { ok: false, reason: 'bad_argument', message: '"document_id" and at least one replacement or "append" are required. Nothing was changed.' } };
      if (args.dry_run === true) return { outcome: 'dry_run', detail: null, target: id, answer: { ok: true, dry_run: true, would: { document_id: id, replacements: reps.length, append_chars: append.length }, google_configured: google.googleConfigured() } };
      if (!google.googleConfigured()) return { outcome: 'refused', detail: 'not configured', target: id, answer: { ok: false, reason: 'not_configured', message: google.notConfiguredMessage() } };
      const r = await google.editDoc(id, { replacements: reps, append });
      const missed = r.changed.filter((c) => c.occurrences === 0).map((c) => c.find);
      const detail = `${r.changed.reduce((n, c) => n + c.occurrences, 0)} replaced${r.appended ? `, ${r.appended} chars appended` : ''}${missed.length ? `, ${missed.length} not found` : ''}`;
      const answer = { ok: missed.length === 0, doc_id: id, changed: r.changed, appended: r.appended, link: google.docLink(id), ...(missed.length ? { reason: 'not_found', message: `Not found in the Doc, so not changed: ${missed.map((m) => JSON.stringify(m.slice(0, 80))).join(', ')}. Read it with read_doc and copy the text exactly.` } : {}) };
      return { outcome: missed.length && !r.appended && missed.length === reps.length ? 'failed' : 'applied', detail, target: id, answer };
    }),
};

export const DOC_WRITE_TOOLS: ToolDefinition[] = [shareDoc, unshareDoc, grantDriveAccess, createDoc, editDoc];
