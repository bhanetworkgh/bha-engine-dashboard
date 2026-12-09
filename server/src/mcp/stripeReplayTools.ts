/**
 * Replay one stored Stripe TEST-mode event to this dashboard's own webhook (9 Dec 2026, Destiny —
 * the BEFG repeat-200 drill, Jason in C0ASMPYQLG3 1796787192.209789: "replay a saved Stripe test-mode
 * checkout.session.completed with the same event id ... expect 200 + duplicate flag, and no change").
 *
 *   replay_stripe_test_event — write connection only, in no agent's scope, refused on any agent token.
 *
 * Stripe's API has no "resend this event" call (only the dashboard button and the CLI), so the drill is
 * run here: the event body already stored in engine_stripe_events is signed with the TEST webhook secret
 * (STRIPE_WEBHOOK_SECRET_TEST, held only on this server, never returned) exactly as Stripe signs it, and
 * POSTed over HTTP to this process's own /api/public/stripe/webhook. So the whole public path runs: the
 * signature check, the mode check, the ledger's one-row-per-event store, and the engine_writes line the
 * BEFG guard counts. A live event is refused by name: this never touches a live payment. Destiny or
 * Jason, a reason, dry_run. Audited on engine_mcp_writes (kind stripe).
 */
import { createHmac } from 'crypto';
import { query } from '../pg';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const ALLOWED = new Set(['U0AEW3TBYH1', 'U0A9V97949F']);

/** Stripe's header for a body: `t=<unix>,v1=HMAC-SHA256(secret, "<t>.<body>")`. Pure. */
export function signForReplay(body: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

export const replayStripeTestEventTool: ToolDefinition = {
  name: 'replay_stripe_test_event',
  description:
    'Replay one Stripe TEST-mode event already stored here to this dashboard\'s own Stripe webhook, signed with the test webhook secret exactly as Stripe signs it, so the public path runs end to end (signature, mode check, one-row-per-event store, engine_writes line). Built for the BEFG repeat-200 drill: the same event id again must answer 200 duplicate and change nothing. Stripe\'s API has no resend call. A live event is refused (live_event_refused). Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) only, never an agent. event_id: the evt_ id held in engine_stripe_events. reason: why, 3 to 1,000 characters. dry_run: check the event and the secret, send nothing. Returns the webhook\'s HTTP status and answer. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      event_id: { type: 'string', description: 'The stored test-mode Stripe event id (evt_...).' },
      requester_user_id: { type: 'string', description: 'Slack id of the person running it: Destiny or Jason.' },
      reason: { type: 'string', description: 'Why, 3 to 1,000 characters.' },
      dry_run: { type: 'boolean' },
    },
    required: ['event_id', 'requester_user_id', 'reason'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Replay a stored Stripe test event to the webhook' },
  handler: async (args, deps) => {
    const requester = typeof args.requester_user_id === 'string' ? args.requester_user_id.trim() : '';
    const eventId = typeof args.event_id === 'string' ? args.event_id.trim() : '';
    const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
    const dry = args.dry_run === true;
    const audit = await auditOpen({ tool: 'replay_stripe_test_event', args, access: deps.access, kind: 'stripe', requester: requester || null, dry_run: dry });
    const refuse = async (r: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: message, natural_id: eventId || null, guard_result: { reason: r } });
      return { ok: false, sent: false, reason: r, message, audit_id: audit };
    };
    if (deps.agent) return refuse('agent_not_permitted', `An agent (${deps.agent}) may not replay a Stripe event: Destiny or Jason does, through the connector.`);
    if (!ALLOWED.has(requester)) return refuse('not_permitted', 'Only Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) can replay a Stripe event.');
    if (!/^evt_[A-Za-z0-9]+$/.test(eventId)) return refuse('event_id_required', 'Name a stored Stripe event id (evt_...).');
    if (reason.length < 3 || reason.length > 1000) return refuse('reason_required', 'A reason of 3 to 1,000 characters is required.');

    const r = await query<{ livemode: boolean; type: string; raw: unknown }>(`SELECT livemode, type, raw FROM engine_stripe_events WHERE event_id = $1`, [eventId]);
    const row = r.rows[0];
    if (!row) return refuse('not_found', `No Stripe event ${eventId} is stored here; only an event already held can be replayed.`);
    if (row.livemode) return refuse('live_event_refused', `${eventId} is a live-mode event. Only test-mode events are replayed.`);
    if (!row.raw) return refuse('no_raw_body', `${eventId} has no stored body to replay.`);
    const secret = process.env.STRIPE_WEBHOOK_SECRET_TEST?.trim();
    if (!secret) return refuse('not_configured', 'STRIPE_WEBHOOK_SECRET_TEST is not set on this service, so a test event cannot be signed.');

    const body = typeof row.raw === 'string' ? row.raw : JSON.stringify(row.raw);
    const parsed = (() => { try { return JSON.parse(body) as { id?: string; livemode?: boolean }; } catch { return null; } })();
    if (!parsed || parsed.id !== eventId || parsed.livemode !== false) return refuse('body_mismatch', `The stored body of ${eventId} does not name it as a test-mode event.`);

    if (dry) {
      await auditClose(audit, { outcome: 'dry_run', detail: `would replay ${eventId} (${row.type}, test mode)`, natural_id: eventId });
      return { ok: true, sent: false, dry_run: true, event_id: eventId, type: row.type, message: `Dry run: ${eventId} (${row.type}, test mode) would be signed with the test secret and sent to /api/public/stripe/webhook. Nothing was sent.`, audit_id: audit };
    }

    const port = Number(process.env.PORT || 8787);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/public/stripe/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': signForReplay(body, secret) },
        body,
        signal: AbortSignal.timeout(20_000),
      });
      const answer = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      const outcome = answer && typeof answer.outcome === 'string' ? answer.outcome : null;
      const detail = `replayed ${eventId}: HTTP ${res.status}${outcome ? `, ${outcome}` : ''}`;
      await auditClose(audit, { outcome: res.ok ? 'sent' : 'failed', detail, natural_id: eventId, after: { status: res.status, answer } });
      return { ok: res.ok, sent: true, event_id: eventId, type: row.type, http_status: res.status, answer, duplicate: outcome === 'duplicate', message: detail, audit_id: audit };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await auditClose(audit, { outcome: 'failed', detail: message, natural_id: eventId });
      return { ok: false, sent: false, reason: 'error', message, raise: true, audit_id: audit };
    }
  },
};

export const STRIPE_REPLAY_WRITE_TOOLS: ToolDefinition[] = [replayStripeTestEventTool];
