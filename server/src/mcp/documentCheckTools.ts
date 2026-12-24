/**
 * check_document_evidence (24 Dec 2026, Destiny — LOOP-1798118651445-ERC2, SOP 21eba8a7). Read, both connections,
 * in Bays' and so Genie's scope: it changes no record, and logs its result as one event. ../documentCheck.ts holds
 * the rules.
 */
import * as check from '../documentCheck';
import type { ToolDefinition } from './tools';

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(typeof v === 'string' ? v.replace(/,/g, '') : v);
  return Number.isFinite(n) ? n : null;
};
const text = (v: unknown): string | null => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim().slice(0, 300));
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

export const checkDocumentEvidence: ToolDefinition = {
  name: 'check_document_evidence',
  description: `Check a builder's invoice or receipt proof against a parts list: does each figure they typed match the invoice picture itself, and does each parts-list row add up? Use it whenever a loop's proof is a PDF or photo of invoices. First read the file (read_slack_file, or slack_file_read) and the parts list, then pass every figure the builder claims, exactly as they typed it: never fill a claim in from the picture's own text, or the check compares the picture with itself. The invoice pictures are read here by a model shown only the picture; the rules then decide in code, and a second model reads again before anything fails. Outcomes: pass (every claim and row backed); gaps (each named in next with who owes it); unreadable (the page and the fix, for the builder); not_checked (our reader or access failed: tell nobody to send the file again, it is ours to fix). Answer with the outcome, rows_backed, the check_id and the lines of next, as given. It closes no loop, and a loop whose newest check is not pass cannot be closed by an agent. ${check.DOES_NOT_PROVE} Every run is one ${check.RULE.event} event on the loop (recorded: true), and changes no loop; leave dry_run out unless asked not to record it.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'LOOP-… the proof is for.' },
      file_id: { type: 'string', description: 'The Slack file id, F….' },
      claims: {
        type: 'array',
        description: 'One per part per invoice line, as the builder typed it.',
        items: {
          type: 'object',
          properties: {
            bom_row: { type: 'string', description: 'The parts-list row it pays for.' },
            part: { type: 'string' },
            vendor: { type: 'string' },
            invoice_no: { type: 'string', description: 'The whole number, e.g. CB-4173/26-27.' },
            date: { type: 'string', description: 'YYYY-MM-DD, or as printed, day first.' },
            line_no: { type: 'number', description: 'The line on the invoice, when the builder gives it.' },
            qty: { type: 'number', description: 'How much of that line this claims, e.g. 7.6 of 30 m.' },
            amount: { type: 'number', description: 'The money claimed for that quantity.' },
          },
          required: ['part', 'vendor', 'invoice_no', 'amount'],
        },
      },
      bom_rows: {
        type: 'array',
        description: 'Every row of the parts list, rows with no invoice included.',
        items: { type: 'object', properties: { row: { type: 'string' }, item: { type: 'string' }, amount: { type: 'number' } }, required: ['row', 'item', 'amount'] },
      },
      bom_source: { type: 'string', description: 'Link to the parts list the rows came from.' },
      expected_total: { type: 'number', description: 'The total the builder states for these claims, if they state one.' },
      dry_run: { type: 'boolean', description: 'Check without recording the result. The check id is then not on record.' },
      requester_user_id: { type: 'string', description: 'Slack id of who asked.' },
    },
    required: ['loop_id', 'file_id', 'claims', 'bom_rows'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Check invoice proof against a parts list' },
  handler: async (args) => {
    const bad = (message: string) => ({ ok: false, reason: 'invalid_value', message });
    const claims: check.Claim[] = [];
    for (const [i, c] of list(args.claims).entries()) {
      const [part, vendor, invoice_no, amount] = [text(c.part), text(c.vendor), text(c.invoice_no), num(c.amount)];
      if (!part || !vendor || !invoice_no || amount === null || amount <= 0) return bad(`Claim ${i + 1} needs a part, a vendor, an invoice_no and an amount above 0.`);
      claims.push({ part, vendor, invoice_no, amount, bom_row: text(c.bom_row), date: text(c.date), line_no: num(c.line_no), qty: num(c.qty) });
    }
    if (!claims.length || claims.length > check.RULE.max_claims) return bad(`Pass 1 to ${check.RULE.max_claims} claims.`);
    const bom_rows: check.BomRow[] = [];
    for (const [i, b] of list(args.bom_rows).entries()) {
      const [row, item, amount] = [text(b.row), text(b.item), num(b.amount)];
      if (!row || !item || amount === null) return bad(`Parts-list row ${i + 1} needs a row, an item and an amount.`);
      bom_rows.push({ row, item, amount });
    }
    return check.run({ loop_id: String(args.loop_id ?? '').trim(), file_id: String(args.file_id ?? '').trim(), claims, bom_rows, bom_source: text(args.bom_source), expected_total: num(args.expected_total), actor: text(args.requester_user_id), dry_run: args.dry_run === true });
  },
};

export const DOCUMENT_CHECK_READ_TOOLS: ToolDefinition[] = [checkDocumentEvidence];
