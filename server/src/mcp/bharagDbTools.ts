/**
 * `read_bharag_db` (30 Nov 2026, Destiny — V957). BHARAG2's database state as the watcher last read it, what it
 * means for CST and vFarm, and the last episodes. `look: true` reads /ready now (a dry run: nothing written or
 * posted). `simulate` (outage, slow, ok) runs made-up reads through the alarm's own rules against a copy of the
 * state and answers the alert and the ledger body an episode would send: the forced path, never an alert.
 */
import * as mirror from '../mirror';
import * as dbWatch from '../bharagDbWatch';
import type { ToolDefinition } from './tools';

export const readBharagDb: ToolDefinition = {
  name: 'read_bharag_db',
  description:
    "Is BHARAG2's database up? The watcher reads BHARAG2's /ready every minute and alarms once when its database is down (DB_OUTAGE) or slow (DB_DEGRADED). Returns status (ok, watching, degraded, down, not_read), a headline, what it means for CST and for vFarm in plain words, the last read, the open episode with its incident id, and the last episodes. look: true reads /ready now as well (writes nothing). simulate (outage, slow or ok) with streak (1 to 5) runs made-up reads through the alarm's rules on a copy of the state and returns the alert and incident it would send: a test, nothing is written or posted. Read only.",
  inputSchema: {
    type: 'object',
    properties: {
      look: { type: 'boolean', description: 'Read /ready now as well. Writes nothing.' },
      simulate: { type: 'string', enum: ['outage', 'slow', 'ok'], description: 'A made-up read through the alarm rules, dry run only.' },
      streak: { type: 'number', description: 'With simulate: that many made-up reads in a row, 1 to 5.' },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: "BHARAG2's database state" },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const sim = args.simulate === 'outage' || args.simulate === 'slow' || args.simulate === 'ok' ? args.simulate : undefined;
    const held = await dbWatch.read();
    const now = sim || args.look === true ? await dbWatch.check({ simulate: sim, dry_run: true, streak: Number(args.streak) || undefined }) : null;
    await mirror.logWrite({
      endpoint: 'mcp:read_bharag_db', kind: 'incidents', method: 'MCP',
      key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read',
      detail: `${held.status}${now ? `; ${now.forced ? `forced ${sim}` : 'look'} → ${now.read.health}${now.opened ? ', would open an episode' : ''}` : ''}`.slice(0, 400), ms: Date.now() - t0,
    });
    return { ok: true, held, ...(now ? { look: now } : {}) };
  },
};

export const BHARAG_DB_READ_TOOLS: ToolDefinition[] = [readBharagDb];
