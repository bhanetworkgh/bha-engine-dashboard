/**
 * `check_service_balances` (28 Oct 2026, Destiny): the OpenRouter and Twilio balances, read now.
 * Read only, both connections, in Bays' scope. The read and the floors are ../serviceBalances.ts.
 */
import * as balances from '../serviceBalances';
import * as rails from '../billingRails';
import * as mirror from '../mirror';
import * as firstBuyer from '../firstBuyerWatch';
import type { ToolDefinition } from './tools';

export const checkServiceBalances: ToolDefinition = {
  name: 'check_service_balances',
  description: `The two balances the engine pays to keep running, read now: OpenRouter (the model credit every agent runs on) and Twilio (vFarm Assist's calls and texts). Use it when someone asks how much credit is left, whether to top up, or why an agent or CST is failing on credit. Each comes back as status ok (above its floor), low (under it: say it needs a top-up) or unreadable (with the reason: say it could not be read, never guess a number). The floors are the SOP Critical Service Credits: OpenRouter $${balances.FLOORS_USD.openrouter}, Twilio $${balances.FLOORS_USD.twilio}. summary is one sentence per service, ready to quote. Both reads are free and spend nothing. Read only: it never tops anything up.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Check the OpenRouter and Twilio balances' },
  handler: async (_args, deps) => {
    const t0 = Date.now();
    const out = await balances.check();
    const fmt = (b: balances.ServiceBalance) => `${b.service} ${b.status}${b.remaining_usd !== null ? ` $${b.remaining_usd}` : ''}`;
    await mirror.logWrite({ endpoint: 'mcp:check_service_balances', kind: 'service_balances', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: `${fmt(out.openrouter)}, ${fmt(out.twilio)}${out.reason ? ` (${out.reason})` : ''}`, ms: Date.now() - t0 });
    return out;
  },
};

/**
 * `read_billing_rails` (6 Dec 2026, Destiny; LOOP-1796468670117-GG96, Jason 3 Dec): which card each
 * service bills, whether that is a BHA rail under SOP Core Infra Billing Rails, the live OpenRouter and
 * Twilio balances, the monthly run rate, and one proposed action per service. Read only; it proposes,
 * a person approves. The rules are ../billingRails.ts.
 */
export const readBillingRails: ToolDefinition = {
  name: 'read_billing_rails',
  description: `Which card or account each service BHA pays for bills on, read as data from the System Registry with the live OpenRouter and Twilio balances. Each service gets its rail (bha_card, personal, moving, unknown), whether it meets the rule (${rails.RULE}), and at most one proposed action with an urgency: now (a balance under its floor or unreadable, or a personal card renewing within 7 days), before_renewal (a core service still on a personal or temporary card), tidy (a missing card or cost on the row). Also the monthly run rate per currency and what it leaves out. Use it when someone asks which card pays for a tool, whether a bill is at risk, what infra costs a month, or what to top up or move. Read only: it never tops up, moves a card or pays; a person approves each proposal.`,
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: 'Read the billing rails and their proposals' },
  handler: async (_args, deps) => {
    const t0 = Date.now();
    const out = await rails.read();
    await mirror.logWrite({ endpoint: 'mcp:read_billing_rails', kind: 'billing_rails', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: out.summary.slice(0, 300), ms: Date.now() - t0 });
    return out;
  },
};


/**
 * `read_first_buyer_watch` (9 Dec 2026, Destiny — Jason in C0AFPJ5S1C1 1794334139.739009, the RAEI supporting build
 * v0). Read only, both connections, in Bays' and so Genie's scope. The read is ../firstBuyerWatch.ts.
 */
export const readFirstBuyerWatch: ToolDefinition = {
  name: 'read_first_buyer_watch',
  description: `Where the first real buyer through a tagged Media Twin /vfarm link stands (watch ${'DW-1796531742682-QI6J'}, loop LOOP-1796531433685-RAEI), in one read: counts (posts with a tagged link, posts that went live untagged, non-team signups with and without a campaign tag), every Media Twin post with its tagged and untagged platforms and live links (paged: offset, limit up to 100), every non-team signup whose campaign names a draft with the watch's seven fields filled from the records and what is still missing, and the seven-field checklist itself. Use it when someone asks how close the first tagged buyer is, which posts carry tagged links, or what to record when a buyer lands. Read only: it closes no watch, writes no Codex record and never decides a signup qualifies; a person confirms.`,
  inputSchema: { type: 'object', properties: { offset: { type: 'number' }, limit: { type: 'number' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Read the first tagged buyer watch' },
  handler: async (args, deps) => {
    const t0 = Date.now();
    const out = await firstBuyer.read({ offset: Number((args as { offset?: unknown }).offset ?? 0), limit: Number((args as { limit?: unknown }).limit ?? 25) });
    await mirror.logWrite({ endpoint: 'mcp:read_first_buyer_watch', kind: 'media_measure', method: 'MCP', key_label: deps.access === 'write' ? 'MCP_WRITE_TOKEN' : 'MCP_SECRET', outcome: 'read', detail: out.summary.slice(0, 300), ms: Date.now() - t0 });
    return out;
  },
};

export const BALANCE_READ_TOOLS: ToolDefinition[] = [checkServiceBalances, readBillingRails, readFirstBuyerWatch];
