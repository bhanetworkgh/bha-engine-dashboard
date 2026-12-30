import * as engineEvents from './engineEvents';
import * as infraEvidence from './infraEvidence';
import * as ciGate from './ciGate';
import { MirrorError } from './mirror';
import * as usMains from './usMainsGuard';
import * as usMainsLabels from './usMainsLabels';
import { query } from './pg';

/**
 * SOP 56c788ee on every door: an infrastructure close with no engine-readable row is refused, or in the warn week lands
 * with the warning on the loop and one event. A close that passes gets the rows read written on the loop.
 */
async function infraOnly(via: string, before: Record<string, unknown> | null, fields: Record<string, unknown>, id: string): Promise<{ fields: Record<string, unknown>; warning?: string }> {
  const v = await infraEvidence.judge(before, fields);
  if (!v.applies) return { fields };
  if (!v.ok) {
    await engineEvents.record({
      event_type: v.mode === 'refuse' ? 'infra_close_refused' : 'infra_close_warned',
      subject_id: id,
      lane: String(fields.lane_tag ?? (before ?? {}).lane_tag ?? '') || null,
      actor: 'engine',
      detail: { sop: infraEvidence.SOP, via, missing: v.missing },
      dedupe_key: `infra_close:${v.mode}:${id}:${new Date().toISOString().slice(0, 13)}`,
    }).catch((e) => console.error(`[infraEvidence] event not recorded: ${e instanceof Error ? e.message : String(e)}`));
    if (v.mode === 'refuse') throw new MirrorError(`infra_evidence_missing: ${v.message}`, 422);
  }
  let out = infraEvidence.withLine(before, fields, v.line);
  // The page's close is a person's. The MCP door labels its own (writeGuards), where the caller is known.
  if (v.ok && v.refused_at && via.startsWith('ui:')) {
    out = infraEvidence.withLine(before, out, infraEvidence.overrideLine('a person', 'the dashboard page', v.refused_at));
  }
  return { fields: out, ...(v.ok || !v.message ? {} : { warning: v.message }) };
}

/** The US mains gate as held, where a spec change has to be on record. */
export async function usMainsGate(loopId: string, before: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
  if (loopId === usMains.GATE_LOOP) return before;
  const r = await query<{ fields: Record<string, unknown> }>(`SELECT fields FROM engine_loops WHERE natural_id = $1 ORDER BY updated_at DESC LIMIT 1`, [usMains.GATE_LOOP]);
  return r.rows[0]?.fields ?? null;
}

/** The US mains guard on every door that reaches here (usMainsGuard.ts). */
async function mainsOnly(before: Record<string, unknown> | null, fields: Record<string, unknown>, id: string): Promise<void> {
  const loopId = String(fields.loop_id ?? before?.loop_id ?? id);
  if (usMains.FIELD in fields || (loopId === usMains.GATE_LOOP && fields.Status === 'Closed')) {
    const v = usMains.judge(loopId, before, fields, await usMainsGate(loopId, before));
    if (!v.ok) throw new MirrorError(`${v.reason}: ${v.message}`, 422);
  }
  const labels = await usMainsLabels.check(loopId, before, fields);
  if (!labels.ok) throw new MirrorError(`${labels.reason}: ${labels.message}`, 422);
}

/** The rules every closing door meets: the US mains guard, the infrastructure rows, then the CI gate (SOP 081b6e04, ciGate.ts). */
export async function infraGate(via: string, before: Record<string, unknown> | null, fields: Record<string, unknown>, id: string): Promise<{ fields: Record<string, unknown>; warning?: string }> {
  await mainsOnly(before, fields, id);
  const a = await infraOnly(via, before, fields, id);
  const b = await ciGate.closeDoor(via, before, a.fields, id);
  if (b.refusal) throw new MirrorError(b.refusal, 422);
  const warning = [a.warning, b.warning].filter(Boolean).join(' ');
  return { fields: b.fields, ...(warning ? { warning } : {}) };
}
