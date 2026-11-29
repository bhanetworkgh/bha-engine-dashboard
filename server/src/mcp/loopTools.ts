/**
 * Move a loop to another builder over MCP (9 Oct 2026, Destiny).
 *
 *   move_loop — write connection only. The Open loops page's own builder
 *               change (store.editLoop, the function the page's save calls),
 *               so the rules are the page's: the builder is which table a row
 *               sits in, the loop_id travels unchanged, the assignee is set
 *               from the destination, and the status events, note and write
 *               log follow the row.
 *
 * Built because six loops sat on Destiny's table while naming Jason or Jegan
 * as the person responsible, and the only way to move one was a person
 * clicking the page: update_record changes fields, and the builder is not a
 * field. Asking Bays to do it re-created the loop under a new id.
 *
 * Who may move a loop: Destiny or Jason, the builder whose table it sits on,
 * or its current assignee. A loop held more than once under one loop_id (a
 * copy left behind by an earlier move) is refused and both rows are named,
 * never picked between. Every call is audited on engine_mcp_writes, refused
 * and dry-run ones included.
 */
import { query } from '../pg';
import * as store from '../store';
import * as loops from '../loops';
import * as engineWrite from '../engineWrite';
import * as handover from '../loopHandover';
import { LOOP_TABLES } from '../sources';
import { ADMIN_IDS } from '../writeGuards';
import { appendTo, auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const OWNERS = LOOP_TABLES.map((t) => t.owner);

export const moveLoopTool: ToolDefinition = {
  name: 'move_loop',
  description:
    `Move one open loop to another builder's table — the Open loops page's own builder change, through the same function. The builder IS the table a loop sits on, so this is a move, not a field edit: the loop_id stays the same, the assignee becomes the new owner, and the loop's history follows it. loop_id: the loop (LOOP-…). to_builder: one of ${OWNERS.join(', ')}. requester_user_id: the Slack id of the person asking (required); Destiny or Jason may move any loop, anyone else only a loop on their own table or assigned to them. reason: why it is moving (kept on the audit line). dry_run: say what would happen without moving it. Refused when the loop is not held, is already on that table, or is held twice under one loop_id (both rows are named). Returns {ok, loop_id, from_builder, to_builder, assignee}. Audited on engine_mcp_writes.`,
  inputSchema: {
    type: 'object',
    properties: {
      loop_id: { type: 'string', description: 'The loop to move, e.g. LOOP-1788818316100-4QA2.' },
      to_builder: { type: 'string', description: `The builder whose table it moves to: ${OWNERS.join(', ')}.` },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking. Required.' },
      reason: { type: 'string', description: 'Why it is moving, for the audit line.' },
      dry_run: { type: 'boolean', description: 'Check the call and say what would move, without moving it.' },
    },
    required: ['loop_id', 'to_builder', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Move a loop to another builder' },
  handler: async (args, deps) => {
    const loopId = typeof args.loop_id === 'string' ? args.loop_id.trim() : '';
    const to = typeof args.to_builder === 'string' ? args.to_builder.trim().toLowerCase() : '';
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() || null : null;
    const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 300) : '';
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'move_loop', args, access: deps.access, kind: 'loops', requester, dry_run: dry });
    const refuse = async (why: string, message: string, extra: Record<string, unknown> = {}) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, natural_id: loopId || null, guard_result: { reason: why, ...extra } });
      return { ok: false, moved: false, reason: why, message: `${message} Nothing was moved.`, ...extra, audit_id: audit };
    };

    if (!loopId) return refuse('bad_argument', 'Send loop_id: the loop to move.');
    if (!requester) return refuse('who_is_required', 'Send requester_user_id: the Slack id of the person asking. Every move names who asked for it.');
    if (!OWNERS.includes(to)) return refuse('unknown_builder', `"${String(args.to_builder ?? '')}" is not a builder with a loop table. One of: ${OWNERS.join(', ')}.`, { builders: OWNERS });

    const held = await query<{ id: string; builder_id: string | null; status: string | null; assignee: string | null; what: string | null }>(
      `SELECT id, builder_id, fields->>'Status' AS status, fields->>'Assignee Slack User ID' AS assignee, left(fields->>'What', 160) AS what
         FROM engine_loops WHERE natural_id = $1 ORDER BY id`,
      [loopId],
    );
    if (!held.rows.length) return refuse('not_found', `No loop "${loopId}" is held.`);
    if (held.rows.length > 1) {
      return refuse('held_twice', `${loopId} is held ${held.rows.length} times (rows ${held.rows.map((r) => `${r.id} on ${r.builder_id ?? 'no table'}`).join(', ')}): a copy was left behind by an earlier move. Remove the copy first; this will not pick one.`, {
        rows: held.rows.map((r) => ({ id: r.id, builder: r.builder_id, status: r.status })),
      });
    }
    const row = held.rows[0];
    const from = row.builder_id;
    if (from === to) return refuse('already_there', `${loopId} is already on ${to}'s table.`, { from_builder: from });

    const ownTable = LOOP_TABLES.find((t) => t.owner === from);
    const requesterBuilder = store.builderForSlackId(requester);
    const allowed = ADMIN_IDS.includes(requester) || row.assignee === requester || (requesterBuilder !== null && ownTable !== undefined && requesterBuilder === from);
    if (!allowed) return refuse('not_permitted', `${loopId} sits on ${from ?? 'no'}'s table and is assigned to ${row.assignee ?? 'nobody'}. Only Destiny, Jason, that builder or the assignee can move it.`, { from_builder: from });

    const plan = { loop_id: loopId, from_builder: from, to_builder: to, status: row.status, what: row.what, assignee_becomes: store.slackIdForBuilder(to) };
    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would move ${loopId} from ${from} to ${to}`, record_id: row.id, natural_id: loopId, guard_result: plan });
      return { ok: true, moved: false, dry_run: true, ...plan, message: `Dry run: nothing was moved. This would move ${loopId} from ${from}'s table to ${to}'s, and the assignee would become ${plan.assignee_becomes ?? 'unset'}.`, audit_id: audit };
    }

    try {
      const actor = `mcp:${deps.access} (${requester})${reason ? ` — ${reason}` : ''}`;
      await store.editLoop(`row-${row.id}`, { builder: to }, actor);
      const after = await query<{ id: string; builder_id: string | null; assignee: string | null }>(`SELECT id, builder_id, fields->>'Assignee Slack User ID' AS assignee FROM engine_loops WHERE natural_id = $1 ORDER BY id`, [loopId]);
      const now = after.rows.find((r) => r.builder_id === to);
      if (!now || after.rows.length !== 1) {
        const message = `The move was asked for, but ${loopId} now reads ${after.rows.map((r) => `row ${r.id} on ${r.builder_id ?? 'no table'}`).join(', ') || 'no row'}. Check the loop on the Open loops page.`;
        await auditClose(audit, { outcome: 'failed', detail: message, record_id: row.id, natural_id: loopId, before: plan, after: after.rows });
        return { ok: false, moved: false, reason: 'not_moved', message, raise: true, audit_id: audit };
      }
      await auditClose(audit, { outcome: 'updated', detail: `moved ${loopId} from ${from} to ${to}${reason ? ` (${reason})` : ''}`, record_id: now.id, natural_id: loopId, before: { builder: from, assignee: row.assignee }, after: { builder: now.builder_id, assignee: now.assignee } });
      return { ok: true, moved: true, loop_id: loopId, from_builder: from, to_builder: now.builder_id, assignee: now.assignee, message: `Moved ${loopId} from ${from}'s table to ${to}'s. The loop id is unchanged.`, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const refusal = e instanceof loops.LoopError || e instanceof store.StoreError;
      await auditClose(audit, { outcome: refusal ? 'refused' : 'failed', detail: message, record_id: row.id, natural_id: loopId });
      return { ok: false, moved: false, reason: refusal ? 'refused' : 'error', message: `${message} Nothing was moved.`, ...(refusal ? {} : { raise: true }), audit_id: audit };
    }
  },
};

/**
 * reassign_loops (29 Nov 2026, Destiny, LOOP-1795831817336-S0AD): every open loop on a leaver's table
 * goes to an active owner in one confirmed call. Which loops and to whom is loopHandover.plan (pure);
 * each move is store.editLoop, the function move_loop and the page use, so the loop_id, the assignee,
 * the status events, the note and the write log follow the row. One loop that fails never stops the
 * rest, and every outcome is listed on the answer and on the audit line.
 */
const LABEL = (owner: string): string => LOOP_TABLES.find((t) => t.owner === owner)?.label ?? owner;
const NAME_OF: Record<string, string> = { U0AEW3TBYH1: 'Destiny', U0A9V97949F: 'Jason' };

export const reassignLoopsTool: ToolDefinition = {
  name: 'reassign_loops',
  description:
    `Hand every open loop on the table of someone who has left BHA to an active owner, so reminders, digests and the blocker round reach a person who can act. from_builder: the leaver's builder table (${OWNERS.filter((o) => handover.isLeaverTable(o)).join(', ')}). Every loop on it whose status is Open or In Progress moves; a closed loop is history and stays. Each goes to its lane's owner when that person is still at BHA (the Decision Watch heir rule), else Destiny; to_builder names one destination for all of them instead (one of ${OWNERS.filter((o) => !handover.isLeaverTable(o)).join(', ')}). Destiny or Jason only, never on an agent token. reason: why, in a sentence (written on each loop). Without confirm it is a preview: counts by new owner and by lane, and each loop with where it would go. It moves them only with confirm "REASSIGN <n>", n the number the preview found now. Each move is the Open loops page's own builder change (the same function as move_loop): the loop_id is unchanged, the assignee becomes the new owner, the history follows, and one dated line is added to the loop's Progress Note. A loop held twice under one loop_id is never picked between: it is listed under not_moved with its rows. One loop that fails never stops the rest; every outcome is listed (moved, failed with the reason). Returns {ok, moved, handed, failed, not_moved}. Audited on engine_mcp_writes.`,
  inputSchema: {
    type: 'object',
    properties: {
      from_builder: { type: 'string', description: 'The builder table of the person who has left, e.g. hardik.' },
      to_builder: { type: 'string', description: 'One new owner for all of them. Left out: each goes to its lane owner, else Destiny.' },
      reason: { type: 'string', description: 'Why, in a sentence. Written on each moved loop.' },
      requester_user_id: { type: 'string', description: 'Slack id of the person asking: Destiny or Jason.' },
      confirm: { type: 'string', description: '"REASSIGN <n>", n the number the preview found.' },
    },
    required: ['from_builder', 'reason', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Hand a leaver\'s open loops over' },
  handler: async (args, deps) => {
    const text = (k: string) => (typeof args[k] === 'string' ? (args[k] as string).trim() : '');
    const from = text('from_builder').toLowerCase();
    const to = text('to_builder').toLowerCase() || null;
    const requester = text('requester_user_id').replace(/^<@|>$/g, '') || null;
    const reason = text('reason');
    const confirm = text('confirm');
    const audit = await auditOpen({ tool: 'reassign_loops', args, access: deps.access, kind: 'loops', requester, dry_run: !confirm });
    const refuse = async (why: string, message: string, extra: Record<string, unknown> = {}) => {
      await auditClose(audit, { outcome: 'refused', detail: `${why}: ${message}`, guard_result: { reason: why, ...extra } });
      return { ok: false, moved: 0, reason: why, message: `${message} Nothing was moved.`, ...extra, audit_id: audit };
    };
    try {
      if (deps.agent) return await refuse('not_permitted', 'Handing a leaver\'s loops over is a person\'s call, through the connector.');
      if (!requester || !ADMIN_IDS.includes(requester)) return await refuse('not_permitted', 'Only Destiny or Jason can hand a leaver\'s loops over. Send requester_user_id.');
      if (reason.length < 3) return await refuse('reason_required', 'Say why, in a sentence.');
      if (!OWNERS.includes(from)) return await refuse('unknown_builder', `"${text('from_builder')}" is not a builder with a loop table. One of: ${OWNERS.join(', ')}.`, { builders: OWNERS });
      if (!handover.isLeaverTable(from)) return await refuse('owner_active', `${LABEL(from)} is still at BHA. Only a leaver's loops are handed over here; use move_loop for one loop.`);
      if (to && !OWNERS.includes(to)) return await refuse('unknown_builder', `"${text('to_builder')}" is not a builder with a loop table. One of: ${OWNERS.join(', ')}.`, { builders: OWNERS });
      if (to && handover.isLeaverTable(to)) return await refuse('owner_former', `${LABEL(to)} has left BHA too.`);

      const held = await query<handover.HandoverRow>(
        `SELECT id, natural_id, builder_id, fields->>'Status' AS status, fields->>'lane_tag' AS lane, left(fields->>'What', 160) AS what
           FROM engine_loops
          WHERE builder_id = $1
             OR natural_id IN (SELECT natural_id FROM engine_loops WHERE builder_id = $1 AND natural_id IS NOT NULL AND natural_id <> '')
          ORDER BY id`,
        [from],
      );
      const p = handover.plan(held.rows, from, to);
      const confirmWith = `REASSIGN ${p.moves.length}`;
      if (confirm !== confirmWith) {
        const wrong = confirm ? ` The confirm sent ("${confirm}") does not match what is there now.` : '';
        const answer = { ok: true, preview: true, found: p.moves.length, by_new_owner: p.by_new_owner, by_lane: p.by_lane, loops: p.moves, not_moved: p.not_moved, confirm_with: confirmWith, message: `Nothing moved.${wrong} ${p.moves.length} open loop${p.moves.length === 1 ? '' : 's'} on ${LABEL(from)}'s table would be handed over${p.not_moved.length ? `, and ${p.not_moved.length} would not (see not_moved)` : ''}; call again with confirm "${confirmWith}".` };
        await auditClose(audit, { outcome: 'dry_run', detail: `${p.moves.length} would move, ${p.not_moved.length} would not`, natural_id: from, guard_result: { by_new_owner: p.by_new_owner, by_lane: p.by_lane, not_moved: p.not_moved.map((x) => ({ loop_id: x.loop_id, reason: x.reason })) } });
        return { ...answer, audit_id: audit };
      }

      const byName = NAME_OF[requester] ?? requester;
      const actor = `mcp:${deps.access} reassign_loops (${requester}) — ${reason.slice(0, 300)}`;
      const ctx: engineWrite.WriteCtx = { endpoint: 'mcp:reassign_loops', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', t0: Date.now(), note: 'via MCP reassign_loops' };
      const moved: Array<{ loop_id: string; to: string; assignee: string | null; note_added: boolean; note_error?: string }> = [];
      const failed: Array<{ loop_id: string; to: string; reason: string; message: string }> = [];
      for (const m of p.moves) {
        try {
          await store.editLoop(`row-${m.row_id}`, { builder: m.to }, actor);
          const after = await query<{ id: string; builder_id: string | null; assignee: string | null; note: unknown }>(
            `SELECT id, builder_id, fields->>'Assignee Slack User ID' AS assignee, fields->'Progress Note' AS note FROM engine_loops WHERE natural_id = $1 ORDER BY id`,
            [m.loop_id],
          );
          const now = after.rows.length === 1 && after.rows[0].builder_id === m.to ? after.rows[0] : null;
          if (!now) {
            failed.push({ loop_id: m.loop_id, to: m.to, reason: 'not_moved', message: `The move was asked for, but ${m.loop_id} now reads ${after.rows.map((r) => `row ${r.id} on ${r.builder_id ?? 'no table'}`).join(', ') || 'no row'}.` });
            continue;
          }
          // The dated line. It never undoes the move: a note that does not land is said beside it.
          let noteAdded = false;
          let noteError: string | undefined;
          try {
            const next = appendTo(now.note, [handover.handoverLine(LABEL(from), LABEL(m.to), byName, reason)]);
            if (next.ok) {
              await engineWrite.patchRecord('loops', String(now.id), { 'Progress Note': next.value }, ctx);
              noteAdded = true;
            } else noteError = next.message;
          } catch (e) {
            noteError = e instanceof Error ? e.message : String(e);
          }
          moved.push({ loop_id: m.loop_id, to: m.to, assignee: now.assignee, note_added: noteAdded, ...(noteError ? { note_error: noteError } : {}) });
        } catch (e) {
          const refusal = e instanceof loops.LoopError || e instanceof store.StoreError;
          failed.push({ loop_id: m.loop_id, to: m.to, reason: refusal ? 'refused' : 'error', message: e instanceof Error ? e.message : String(e) });
        }
      }
      const byTo: Record<string, number> = {};
      for (const x of moved) byTo[x.to] = (byTo[x.to] ?? 0) + 1;
      const noNote = moved.filter((x) => !x.note_added).length;
      const ok = failed.length === 0 && noNote === 0;
      const message = `${moved.length} loop${moved.length === 1 ? '' : 's'} handed over from ${LABEL(from)}'s table${failed.length ? `, ${failed.length} not (see failed)` : ''}${noNote ? `; ${noNote} moved without their dated line (see note_error)` : ''}${p.not_moved.length ? `; ${p.not_moved.length} were never tried (see not_moved)` : ''}. Each loop id is unchanged.`;
      await auditClose(audit, {
        outcome: moved.length ? 'updated' : failed.length ? 'failed' : 'refused',
        detail: `${moved.length} handed over, ${failed.length} failed, ${p.not_moved.length} not tried: ${reason.slice(0, 200)}`,
        natural_id: from,
        before: { builder: from, found: p.moves.length },
        after: { by_new_owner: byTo, handed: moved, failed, not_moved: p.not_moved.map((x) => ({ loop_id: x.loop_id, reason: x.reason })) },
      });
      return { ok, moved: moved.length, by_new_owner: byTo, handed: moved, failed, not_moved: p.not_moved, message, ...(failed.length ? { raise: true } : {}), audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message });
      return { ok: false, moved: 0, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

export const LOOP_WRITE_TOOLS: ToolDefinition[] = [moveLoopTool, reassignLoopsTool];
