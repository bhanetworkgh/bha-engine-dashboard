/**
 * Posting to Slack as Genie (23 Nov 2026, Destiny: "let's use Genie's Slack id for sending the reminders").
 * This dashboard holds no Genie bot token, so it asks Genie to post on POST /api/genie/post-card with the
 * inbound key Genie already holds. Moved here from rssReports.ts so the Decision Watch reminders, escalations
 * and combined DMs can use it too.
 */
/**
 * The BHA RSS cards are Genie's (16 Nov 2026, Destiny: "Bays posted it instead of Genie"; RSS is a
 * Genie subsystem): this dashboard holds no Genie bot token, so it asks Genie to post them, on POST /api/genie/post-card with the inbound key
 * Genie already holds. A post Genie cannot make is a failure, never handed to Bays instead.
 */
export async function postAsGenie(channel: string, text: string, blocks: unknown[], updateTs?: string, extra?: { thread_ts?: string; guarded?: boolean }): Promise<{ ok: true; ts: string; channel?: string } | { ok: false; error: string }> {
  const key = process.env.DASHBOARD_INBOUND_KEY?.trim();
  if (!key) return { ok: false, error: 'DASHBOARD_INBOUND_KEY is not set, so Genie cannot be asked to post' };
  const url = `${(process.env.GENIE_URL || 'https://genie-v3-migration-u82u.onrender.com').replace(/\/+$/, '')}/api/genie/post-card`;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-key': key }, body: JSON.stringify({ channel, text, blocks, ...(updateTs ? { update_ts: updateTs } : {}), ...(extra?.thread_ts ? { thread_ts: extra.thread_ts } : {}), ...(extra?.guarded ? { guarded: true } : {}) }), signal: AbortSignal.timeout(20_000) });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; ts?: string; channel?: string; error?: string };
    if (res.ok && j.ok && typeof j.ts === 'string') return { ok: true, ts: j.ts, ...(typeof j.channel === 'string' ? { channel: j.channel } : {}) };
    return { ok: false, error: `Genie did not post it (HTTP ${res.status}): ${String(j.error ?? 'no reason given')}` };
  } catch (e) {
    return { ok: false, error: `Genie could not be reached: ${e instanceof Error ? e.message : String(e)}` };
  }
}


/**
 * Reading a thread as Genie (25 Nov 2026, Destiny): a person's DM with Genie is a thread only Genie is in, so the
 * intent check could not read the ask with Bays' or North Star's token and refused every write Genie made from a
 * DM (ask_not_found). Genie reads it for us on POST /api/genie/read-thread with the same inbound key. Read only.
 */
export async function readThreadAsGenie(channel: string, ts: string): Promise<{ ok: true; messages: unknown[] } | { ok: false; error: string }> {
  const key = process.env.DASHBOARD_INBOUND_KEY?.trim();
  if (!key) return { ok: false, error: 'DASHBOARD_INBOUND_KEY is not set, so Genie cannot be asked to read' };
  const url = `${(process.env.GENIE_URL || 'https://genie-v3-migration-u82u.onrender.com').replace(/\/+$/, '')}/api/genie/read-thread`;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-key': key }, body: JSON.stringify({ channel, ts }), signal: AbortSignal.timeout(20_000) });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; messages?: unknown[]; error?: string };
    if (res.ok && j.ok && Array.isArray(j.messages)) return { ok: true, messages: j.messages };
    return { ok: false, error: `Genie could not read it (HTTP ${res.status}): ${String(j.error ?? 'no reason given')}` };
  } catch (e) {
    return { ok: false, error: `Genie could not be reached: ${e instanceof Error ? e.message : String(e)}` };
  }
}


/**
 * A fresh approval card for a request whose pop-up failed (P0L0, 19 Dec 2026, Jason: the 15-minute sweep must repost a
 * fresh card). Genie builds the same card from what is sent here, posts it in the thread and rewrites the old one without
 * buttons, on POST /api/genie/repost-approval-card with the inbound key. Approves nothing.
 */
export async function repostApprovalCard(input: { id: string; server: string; tool: string; args: unknown; requester?: string | null; plan?: unknown; channel: string; thread_ts?: string; old_ts?: string | null }): Promise<{ ok: true; ts: string; old_rewritten: boolean } | { ok: false; error: string }> {
  const key = process.env.DASHBOARD_INBOUND_KEY?.trim();
  if (!key) return { ok: false, error: 'DASHBOARD_INBOUND_KEY is not set, so Genie cannot be asked to repost' };
  const url = `${(process.env.GENIE_URL || 'https://genie-v3-migration-u82u.onrender.com').replace(/\/+$/, '')}/api/genie/repost-approval-card`;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-key': key }, body: JSON.stringify({ id: input.id, server: input.server, tool: input.tool, args: input.args ?? {}, requester: input.requester ?? undefined, plan: input.plan ?? undefined, channel: input.channel, thread_ts: input.thread_ts, old_ts: input.old_ts ?? undefined }), signal: AbortSignal.timeout(20_000) });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; ts?: string; old_rewritten?: boolean; error?: string };
    if (res.ok && j.ok && typeof j.ts === 'string') return { ok: true, ts: j.ts, old_rewritten: j.old_rewritten === true };
    return { ok: false, error: `Genie did not repost it (HTTP ${res.status}): ${String(j.error ?? 'no reason given')}` };
  } catch (e) {
    return { ok: false, error: `Genie could not be reached: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export type HandedOver = { ok: boolean; decided: boolean | null; decision?: string; reason?: string; message?: string; result?: string };

/**
 * Hands Genie one card decision to carry out without a click (25 Dec 2026, Destiny). Genie takes the button's own path:
 * it asks this dashboard to decide, runs an approved call once and rewrites the card. `decided: null` means Genie could
 * not be heard back from, so the request's own row says what happened; it is never sent again from here.
 */
export async function decideApprovalAsGenie(input: { id: string; decider: string; decision: 'approve' | 'deny'; choice?: string; why?: string; close_why?: string; close_evidence?: string; close_assumptions?: string; channel?: string | null; card_ts?: string | null }): Promise<HandedOver> {
  const key = process.env.DASHBOARD_INBOUND_KEY?.trim();
  if (!key) return { ok: false, decided: false, reason: 'not_configured', message: 'DASHBOARD_INBOUND_KEY is not set, so Genie cannot be asked to decide it.' };
  const url = `${(process.env.GENIE_URL || 'https://genie-v3-migration-u82u.onrender.com').replace(/\/+$/, '')}/api/genie/decide-approval`;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dashboard-key': key }, body: JSON.stringify(input), signal: AbortSignal.timeout(100_000) });
    const j = (await res.json().catch(() => null)) as HandedOver | null;
    if (res.status === 404) return { ok: false, decided: false, reason: 'genie_route_missing', message: 'This Genie does not take a decision from the dashboard yet (HTTP 404). Nothing was decided.' };
    if (j && typeof j.ok === 'boolean' && typeof j.decided === 'boolean') return j;
    return { ok: false, decided: null, reason: 'genie_no_answer', message: `Genie answered HTTP ${res.status} without an outcome.` };
  } catch (e) {
    return { ok: false, decided: null, reason: 'genie_no_answer', message: `Genie could not be heard back from: ${e instanceof Error ? e.message : String(e)}` };
  }
}
