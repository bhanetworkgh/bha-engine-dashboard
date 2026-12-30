/**
 * The Pilot Resonance Stream's tools (22 Dec 2026, Destiny; Jason in C0AFR4BH9UH 1797967748.754029). `read_pilot_stream`
 * is a read, in Genie's scope. `pilot_stream` is a person's, on the write connection only. `send_pilot_touch` runs only
 * from an Approve click: called any other way it refuses.
 */
import * as approvals from '../approvals';
import * as pilot from '../pilotStream';
import * as consentRequest from '../pilotConsentRequest';
import { ADMIN_IDS } from '../writeGuards';
import { auditClose, auditOpen } from './writeTools';
import type { ToolDefinition } from './tools';

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const readPilotStreamTool: ToolDefinition = {
  name: 'read_pilot_stream',
  description:
    'The Pilot Resonance Stream: which pilot or early vFarm buyers get progress updates, whether their yes is on record, when the next one is due, what stops it from going (missing_before_a_send), the true lines on record, the draft waiting, and every touch sent, failed or skipped. Without buyer_intake_id, every stream. test: true is a dry run on a team lead, never a buyer. Returns no name, email or stop link. An update never carries a price, a date or an offer. A touch with outcome blocked is history: an email the gate refused, which never left. It needs no clearing and stops nothing; only missing_before_a_send and draft say what stops the next send.',
  inputSchema: { type: 'object', properties: { buyer_intake_id: { type: 'string', description: 'One buyer, e.g. VFBUYER-FORMA-1A2B3C.' } }, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false, title: 'Pilot update stream' },
  handler: async (args) => {
    const buyer = str(args.buyer_intake_id) || null;
    const streams = await pilot.read(buyer);
    return { ok: true, streams, postal_address_set: pilot.address() !== null, rules: pilot.RULE, pattern_ref: pilot.PATTERN, note: buyer && !streams.length ? `${buyer} is not in the stream.` : null };
  },
};

const ACTIONS = ['set_flag', 'clear_flag', 'updates_link', 'request_consent', 'withdraw_consent_request', 'record_consent', 'add_anchor', 'retire_anchor', 'draft', 'skip', 'record_reply', 'schedule', 'run_sweep', 'gate_attempt'] as const;

export const pilotStreamTool: ToolDefinition = {
  name: 'pilot_stream',
  description:
    'Run the Pilot Resonance Stream (progress updates to pilot and early vFarm buyers). Jason or Destiny only; it never sends an email itself. Actions: set_flag (flag P1, P2 or EARLY_BUYER, reason, first_due; test_run true only for a team test lead) puts the flag on the lead and enrols it once Form 2 is in; clear_flag; updates_link (the buyer\'s own page, where they say yes or stop: a person sends it to them); request_consent makes the one email that asks a buyer for their yes and posts its CONSENT_REQUEST card (Jason approves it for a real buyer; once per buyer; without source exactly "POST CARD <buyer_intake_id>" it only returns the exact words and stores nothing; intro replaces the two opening paragraphs; reason only after a failed one, saying the Sent folder was checked); withdraw_consent_request (reason) takes back one nobody has decided, so its card can send nothing; record_consent (state granted or stopped, source: how they said it and where it can be seen); add_anchor (change, why, next, loop_id, proof_id as an EV- record, source, optional media_post_id) puts one true line on record; retire_anchor (anchor_id, reason); draft (make the next draft now and post its approval card); skip (reason); record_reply (touch_id, at); schedule (next_due, stage, or greeting: the name the buyer goes by, where it is not the first name on their form); run_sweep (one pass of the timer now); gate_attempt (attempt: unapproved, no_address, no_stop_link, edited_text, other_email, consent_no_card, consent_no_address or consent_no_stop_link) tries to send past the P1 email gate on a team test lead, for proof: each must be blocked and logged. Audited on engine_mcp_writes.',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...ACTIONS] },
      requester_user_id: { type: 'string', description: 'Jason or Destiny.' },
      buyer_intake_id: { type: 'string' },
      flag: { type: 'string', enum: [...pilot.FLAGS] },
      reason: { type: 'string' },
      first_due: { type: 'string', description: 'ISO time of the first update. Default 7 days from now.' },
      test_run: { type: 'boolean' },
      state: { type: 'string', enum: ['granted', 'stopped'] },
      source: { type: 'string' },
      preview: { type: 'boolean' },
      intro: { type: 'string' },
      change: { type: 'string' },
      why: { type: 'string' },
      next: { type: 'string' },
      loop_id: { type: 'string' },
      proof_id: { type: 'string' },
      media_post_id: { type: 'string' },
      anchor_id: { type: 'string' },
      touch_id: { type: 'string' },
      at: { type: 'string' },
      next_due: { type: 'string' },
      stage: { type: 'string', enum: ['before_install', 'after_install'] },
      greeting: { type: 'string' },
      attempt: { type: 'string', enum: [...pilot.ATTEMPTS] },
    },
    required: ['action', 'requester_user_id'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Run the pilot update stream' },
  handler: async (args, deps) => {
    const by = str(args.requester_user_id);
    const buyer = str(args.buyer_intake_id);
    const audit = await auditOpen({ tool: 'pilot_stream', args, access: deps.access, kind: 'vfarm_leads', requester: by || null, dry_run: false });
    const refuse = async (reason: string, message: string) => {
      await auditClose(audit, { outcome: 'refused', detail: `${reason}: ${message}`, natural_id: buyer || undefined });
      return { ok: false, reason, message, audit_id: audit };
    };
    if (!ADMIN_IDS.includes(by)) return refuse('not_permitted', 'Only Jason or Destiny run the pilot stream.');
    if (deps.agent) return refuse('not_permitted', 'A person runs this, never an agent token.');
    const a = str(args.action) as (typeof ACTIONS)[number];
    if (!ACTIONS.includes(a)) return refuse('action', `action is one of ${ACTIONS.join(', ')}.`);
    if (!buyer && !['retire_anchor', 'record_reply', 'run_sweep'].includes(a)) return refuse('buyer_intake_id', 'Name the buyer by buyer_intake_id.');
    try {
      let out: Record<string, unknown> = {};
      if (a === 'set_flag') {
        const s = await pilot.setFlag(buyer, { flag: str(args.flag), reason: str(args.reason), by, first_due: str(args.first_due) || null, test_run: args.test_run === true });
        out = { enrolled: s?.status === 'active', stream_id: s?.stream_id ?? null, next_due: s?.next_due ?? null };
      } else if (a === 'clear_flag') await pilot.clearFlag(buyer, by, str(args.reason));
      else if (a === 'updates_link') {
        if (!(await pilot.streamFor(buyer))) return refuse('not_enrolled', `${buyer} is not in the stream.`);
        out = { link: pilot.linkFor(pilot.tokenFor(buyer)), note: 'The buyer\'s own page. A person sends it to them; nothing was sent.' };
      } else if (a === 'request_consent') {
        const r = await consentRequest.request(buyer, { intro: str(args.intro), reason: str(args.reason), preview: args.preview === true || str(args.source) !== `POST CARD ${buyer}` });
        if (!r.ok) return refuse(r.reason, r.message);
        out = { ...r };
      } else if (a === 'withdraw_consent_request') {
        const r = await consentRequest.withdraw(buyer, str(args.reason), by);
        if (!r.ok) return refuse(r.reason, r.message);
        out = { ...r };
      } else if (a === 'record_consent') {
        if (args.state !== 'granted' && args.state !== 'stopped') return refuse('state', 'state is granted or stopped.');
        await pilot.recordConsent(buyer, args.state, str(args.source), by);
      } else if (a === 'add_anchor') out = { anchor: await pilot.addAnchor(buyer, { change: str(args.change), why: str(args.why), next: str(args.next), loop_id: str(args.loop_id), proof_id: str(args.proof_id), media_post_id: str(args.media_post_id) || null, source: str(args.source), by }) };
      else if (a === 'retire_anchor') await pilot.retireAnchor(str(args.anchor_id), str(args.reason));
      else if (a === 'draft') {
        const r = await pilot.draft(buyer);
        if (!r.ok) return refuse(r.reason, r.message);
        out = { touch_id: r.draft?.touch_id, text: r.draft?.text.replace(/\/updates\/\S+/, '/updates/…'), card: r.card, message: r.message };
      } else if (a === 'skip') out = { touch_id: await pilot.skip(buyer, str(args.reason), by) };
      else if (a === 'record_reply') await pilot.recordReply(str(args.touch_id), str(args.at) || null, by);
      else if (a === 'schedule') await pilot.schedule(buyer, { next_due: str(args.next_due) || null, stage: str(args.stage) || null, greeting: str(args.greeting) || null });
      else if (a === 'gate_attempt') {
        const how = str(args.attempt) as (typeof pilot.ATTEMPTS)[number];
        if (!pilot.ATTEMPTS.includes(how)) return refuse('attempt', `attempt is one of ${pilot.ATTEMPTS.join(', ')}.`);
        out = { attempt: how, ...(await pilot.attempt(buyer, how, by)) };
      } else out = { sweep: await pilot.sweep() };
      await auditClose(audit, { outcome: 'applied', detail: `${a} ${buyer}`.trim(), natural_id: buyer || undefined });
      return { ok: true, action: a, ...out, audit_id: audit };
    } catch (e) {
      const known = e instanceof pilot.PilotError || (e as { reason?: string }).reason;
      if (known) return refuse(String((e as { reason?: string }).reason), (e as Error).message);
      await auditClose(audit, { outcome: 'failed', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  },
};

export const sendPilotTouchTool: ToolDefinition = {
  name: 'send_pilot_touch',
  description: 'Send one approved pilot update. It runs only from the Approve button on its card, never from a call: any other call is refused and sends nothing.',
  inputSchema: { type: 'object', properties: { touch_id: { type: 'string' }, text_sha256: { type: 'string' } }, required: ['touch_id', 'text_sha256'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true, title: 'Send an approved pilot update' },
  handler: async (args, deps) => {
    const ap = approvals.currentApproval();
    const audit = await auditOpen({ tool: 'send_pilot_touch', args, access: deps.access, kind: 'vfarm_leads', requester: ap?.approver ?? null, dry_run: false });
    if (!ap) {
      await auditClose(audit, { outcome: 'refused', detail: 'not from an approval card' });
      return { ok: false, reason: 'needs_approval_card', message: 'A pilot update is sent only from the Approve button on its card. Nothing was sent.', audit_id: audit };
    }
    const r = await (args.card_type === consentRequest.CARD_TYPE ? consentRequest : pilot).approve(str(args.touch_id), str(args.text_sha256), ap.approver);
    await auditClose(audit, { outcome: r.ok ? 'applied' : 'refused', detail: r.message, natural_id: str(args.touch_id) });
    return { ...r, pilot_touch: true, audit_id: audit };
  },
};

export const PILOT_STREAM_TOOLS: ToolDefinition[] = [readPilotStreamTool];
export const PILOT_STREAM_WRITE_TOOLS: ToolDefinition[] = [pilotStreamTool, sendPilotTouchTool];
