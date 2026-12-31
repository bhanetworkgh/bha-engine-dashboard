/**
 * check_document_evidence and check_media_evidence (24 Dec 2026, Destiny — LOOP-1798118651445-ERC2, SOP 21eba8a7). Read, both connections,
 * in Bays' and so Genie's scope: each changes no record, and logs its result as one event. ../documentCheck.ts and
 * ../mediaCheck.ts hold the rules.
 */
import * as check from '../documentCheck';
import * as mediaCheck from '../mediaCheck';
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
  description: `Check a builder's invoice or receipt proof, against a parts list where the loop has one: does each figure they typed match the invoice picture itself, and does each parts-list row add up? Use it whenever a loop's proof is a PDF or photo of invoices. First read the file (read_slack_file, or slack_file_read) and the parts list, then pass every figure the builder claims, exactly as they typed it: never fill a claim in from the picture's own text, or the check compares the picture with itself. The invoice pictures are read here by a model shown only the picture; the rules then decide in code, and a second model reads again before anything fails. Outcomes: pass (every claim and row backed); gaps (each named in next with who owes it); unreadable (the page and the fix, for the builder); not_checked (our reader or access failed: tell nobody to send the file again, it is ours to fix). Answer with the outcome, rows_backed, the check_id and the lines of next, as given. It closes no loop, and a loop whose newest check is not pass cannot be closed by an agent. ${check.DOES_NOT_PROVE} Every run is one ${check.RULE.event} event on the loop (recorded: true), and changes no loop; leave dry_run out unless asked not to record it.`,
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
      no_parts_list: { type: 'string', description: 'Only for a loop that asks for no parts list (e.g. one board’s invoice and return date): why none applies. Send bom_rows as []. Refused where the loop speaks of a parts list or payment.' },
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
    return check.run({ loop_id: String(args.loop_id ?? '').trim(), file_id: String(args.file_id ?? '').trim(), claims, bom_rows, bom_source: text(args.bom_source), expected_total: num(args.expected_total), no_parts_list: text(args.no_parts_list), actor: text(args.requester_user_id), dry_run: args.dry_run === true });
  },
};

export const checkMediaEvidence: ToolDefinition = {
  name: 'check_media_evidence',
  description: `Check whether a builder's photo, video or scan shows what they say it shows, and what the loop asked for. Use it for every "review my work" ask, and before closing any loop, whose proof is a picture or video (for invoices and receipts use check_document_evidence). Run it in the same reply, never as a next step: describing a photo is not the check. Pass loop_asks: each thing the loop asks to be seen, from its own What or Done Definition, leaving out things a picture cannot show (a date, a note, a repost: judge those from the records). Then statements: what the builder says each file shows, in their own words, tied to one ask. Leave says out and the caption the builder gave the file, held on its record, is used: do that unless you have their words in front of you. Never write a statement from what you saw in the file, and never soften one to make it pass. Put all of the loop's proof files in one run. Two models are each shown the file and the rules decide in code. Outcomes: pass (everything asked for is shown); gaps (each named in next with who owes it); unreadable (the file and the fix); not_checked (our access or reader failed: ours to fix, so tell nobody to send the file again). Answer with the outcome, shown, the check_id and the lines of next, as given. It closes no loop, and an agent cannot close a loop whose proof pictures have not passed. A loop with a View Check field (view drain_rules, program, expect) also gets a view_value row read from vFarm data in code: the value is proved there, so a statement says only what the picture shows. prior_overrides lists any person's earlier overrule on the loop. ${mediaCheck.DOES_NOT_PROVE} Every run is one ${mediaCheck.RULE.event} event on the loop and changes no loop.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'LOOP-… the proof is for.' },
      loop_asks: {
        type: 'array',
        description: 'Each thing the loop asks to be seen, including any the builder sent nothing for.',
        items: { type: 'object', properties: { id: { type: 'string', description: 'A short id of your own, e.g. a1.' }, ask: { type: 'string', description: "The loop's own words." } }, required: ['id', 'ask'] },
      },
      statements: {
        type: 'array',
        description: 'One per thing the builder says one file shows.',
        items: {
          type: 'object',
          properties: {
            file: { type: 'string', description: 'The Slack file id (F…), file record (FA-…) or evidence record (EV-…).' },
            ask_id: { type: 'string', description: 'The loop_asks id it is offered for.' },
            says: { type: 'string', description: "The builder's own words, one thing at a time. Leave out to use the caption held on the file's record." },
          },
          required: ['file', 'ask_id'],
        },
      },
      requester_user_id: { type: 'string', description: 'Slack id of who asked.' },
    },
    required: ['loop_id', 'loop_asks', 'statements'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Check photo or video proof against a loop' },
  handler: async (args) => {
    const bad = (message: string) => ({ ok: false, reason: 'invalid_value', message });
    const asks: mediaCheck.Ask[] = [];
    for (const [i, a] of list(args.loop_asks).entries()) {
      const [id, ask] = [text(a.id), text(a.ask)];
      if (!id || !ask) return bad(`loop_asks ${i + 1} needs an id and an ask.`);
      if (asks.some((x) => x.id === id)) return bad(`loop_asks id "${id}" is used twice.`);
      asks.push({ id, ask });
    }
    const statements: mediaCheck.Statement[] = [];
    for (const [i, s] of list(args.statements).entries()) {
      const [file, ask_id] = [text(s.file), text(s.ask_id)];
      if (!file || !ask_id) return bad(`Statement ${i + 1} needs a file and an ask_id.`);
      if (!/^(F[A-Z0-9]{6,}|FA-[A-Z0-9-]+|EV-[A-Z0-9-]+)$/.test(file)) return bad(`Statement ${i + 1}: "${file}" is not a Slack file id (F…), a file record (FA-…) or an evidence record (EV-…).`);
      if (!asks.some((a) => a.id === ask_id)) return bad(`Statement ${i + 1} names ask "${ask_id}", which is not in loop_asks.`);
      const given = text(s.says);
      const says = given ?? (await mediaCheck.heldWords(file));
      if (!says) return bad(`Statement ${i + 1}: no words of the builder's are held for ${file}. Pass says from what they wrote when they posted it. If they wrote nothing, leave the file out: its ask is then a named gap.`);
      statements.push({ file, ask_id, says, words_from: given ? 'caller' : 'held_caption' });
    }
    if (!asks.length || statements.length > mediaCheck.RULE.max_statements) return bad(`Pass at least one loop_asks and at most ${mediaCheck.RULE.max_statements} statements.`);
    const loop_id = String(args.loop_id ?? '').trim();
    if (!statements.length) {
      const files = await mediaCheck.filesOn(loop_id);
      if (files.length) return { ok: false, reason: 'statements_missing', message: 'Nothing was checked. These photos and videos are on the loop with the builder\'s own captions: call again now with one statement for each that is offered as proof (file and ask_id; says may be left out).', files };
    }
    if (new Set(statements.map((s) => s.file)).size > mediaCheck.RULE.max_files) return bad(`At most ${mediaCheck.RULE.max_files} files are checked in one run. Pass the ones that show the proof.`);
    return mediaCheck.run({ loop_id, asks, statements, actor: text(args.requester_user_id) });
  },
};

export const DOCUMENT_CHECK_READ_TOOLS: ToolDefinition[] = [checkDocumentEvidence, checkMediaEvidence];
