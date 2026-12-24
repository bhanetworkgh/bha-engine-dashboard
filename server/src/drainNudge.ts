/**
 * Drain rule owner nudges, sent by themselves (16 Dec 2026, Destiny, LOOP-1797431247466-K8U0).
 * Reads the drain rules, and for each open rule that has a recorded owner sends the owner the fixed
 * `ownerNudge` text as Bays, once per rule per UTC day. A rule with no owner on record is not sent to anyone:
 * it escalates to Destiny and Jason, the same way.
 *
 * It sends nothing until a tray is operational (drainRules marks `operational` false from code alone, per Jason's
 * 8 Dec ruling: program fdbc4719 enabled and several days of 17:00 drains with no false alarm). So wiring it
 * changes nothing today; it starts the day that flag is true. Each send is claimed by one engine event before the
 * DM and the claim is given back if Slack refuses.
 */
import { query } from './pg';
import { record } from './engineEvents';
import * as drain from './drainRules';
import { dm } from './slack';
import * as timers from './timers';

type Sent = { rule: string; to: string[]; ok: boolean; detail?: string };

export function pending(read: any): Array<{ rule: string; nudge: ReturnType<typeof drain.ownerNudge> }> {
  const out: Array<{ rule: string; nudge: ReturnType<typeof drain.ownerNudge> }> = [];
  for (const tray of read?.trays ?? []) {
    if (!tray?.operational || !tray.rules) continue;
    for (const [id, rule] of Object.entries<any>(tray.rules)) {
      if (!rule?.open) continue;
      const nudge = drain.ownerNudge(id, rule);
      if (nudge.routed || nudge.reason === 'no_owner') out.push({ rule: id, nudge });
    }
  }
  return out;
}

export async function run(now = Date.now()): Promise<{ sent: Sent[] }> {
  const read = await drain.read(undefined, now);
  const day = new Date(now).toISOString().slice(0, 10);
  const sent: Sent[] = [];
  for (const { rule, nudge } of pending(read)) {
    const to: string[] = ((nudge.routed ? (nudge as any).recipients : (nudge as any).escalate_to) ?? []) as string[];
    const key = `drain_nudge:${rule}:${day}`;
    const claim = await record({ event_type: 'drain_nudge_sent', subject_id: rule, lane: 'VFARM', actor: 'drain-nudge', dedupe_key: key, detail: { to, reason: nudge.reason, text: (nudge as any).text } } as any);
    if (!claim.recorded) continue;
    let failure = '';
    for (const u of to) {
      if (!u) continue;
      const r = await dm(u, String((nudge as any).text));
      if (!r.ok) failure = r.detail || 'refused';
      sent.push({ rule, to: [u], ok: r.ok, detail: r.detail });
    }
    if (failure) await query('DELETE FROM engine_events WHERE dedupe_key = $1', [key]);
  }
  return { sent };
}

let timer: NodeJS.Timeout | null = null;
let busy = false;
export function startSweeping(): void {
  if (timer) return;
  const tick = () => {
    timers.beat('drain nudge');
    if (busy) return;
    busy = true;
    run().then((r) => { if (r.sent.length) console.log(`[drain-nudge] ${r.sent.length} sent`); })
      .catch((e) => console.error(`[drain-nudge] pass failed: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => (busy = false));
  };
  setTimeout(tick, 90_000).unref();
  timer = timers.every(tick, 15 * 60 * 1000);
  timer.unref();
}
