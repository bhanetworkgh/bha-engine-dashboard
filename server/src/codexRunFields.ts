/**
 * Codex fields rebuilt from a failed Bays — Submit Actions run (16 Dec 2026, Destiny — LOOP-1797426292773-4BEE; SOP
 * d4db78f8). The Error Handler knows only that "Write to BHA Submissions (Airtable) · POST" failed; the review output
 * the write was built from sits in that run's own data. This is a port of that node's body expression, applied to the
 * run's recorded node outputs, so the replay writes what the first write would have written. Pure: it reads no
 * network. A node that did not run reads as not executed, as `$('X').isExecuted` does in the workflow.
 * If the node's expression changes, change this too: `WRITE_NODE` is the one name both share.
 */
export const WRITE_NODE = 'Write to BHA Submissions (Airtable) · POST';
export const WORKFLOW_NAME = 'Bays — Submit Actions';

type Json = Record<string, unknown>;
export interface RunNodes { [node: string]: Json[] | undefined }

/** First item json of a node's first run, or undefined when it did not run. */
export function firstJson(runData: Record<string, unknown>, node: string): Json | undefined {
  const runs = runData[node] as Array<{ data?: { main?: Array<Array<{ json?: Json }> | null> } }> | undefined;
  const item = runs?.[0]?.data?.main?.[0]?.[0]?.json;
  return item;
}

export interface Rebuilt {
  ok: boolean;
  reason?: string;
  submission_id?: string;
  builder_user_id?: string | null;
  fields?: Json;
  table_id?: string | null;
  review_at?: string | null;
  transcript_at?: string | null;
}

export function rebuild(runData: Record<string, unknown>, nowIso: string): Rebuilt {
  const s = firstJson(runData, 'Map Builder Table (Submit)');
  if (!s) return { ok: false, reason: 'Map Builder Table (Submit) did not run in that execution, so there is no preserved review output.' };
  const findRows = ((firstJson(runData, 'Find Existing Codex Row · GET')?.rows as Array<{ fields?: Json }> | undefined) ?? []);
  const prev: Json = findRows[0]?.fields ?? {};
  const gate = firstJson(runData, 'Evaluate Layer 0 Gate');
  const gateRan = gate !== undefined;
  const incomplete = gateRan && gate!.layer0Passed !== true;
  const merge = firstJson(runData, 'Merge for Jason DM');
  if (!merge) return { ok: false, reason: 'Merge for Jason DM did not run: the AI review output was not preserved.' };
  const genie = firstJson(runData, 'Genie Review As Layer 1');
  const fetched = firstJson(runData, 'Fetch Layer 0 Row On Resubmit');
  const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
  const fresh: Json = {
    'Builder Channel ID': s['Builder Channel ID'], 'Builder Name': s['Builder Name'], 'Builder User ID': s['Builder User ID'],
    'Jason Notes': s['Jason Notes'], 'Jason Status': s['Jason Status'], 'Layer1 Review ': s['Layer1 Review '],
    'Narration Quality': s['Narration Quality'],
    'Layer 1 Reviewed By': genie ? genie.reviewedBy : 'n8n Layer 1 (Claude Sonnet 5)',
    'Red Flag Name': str(merge.redFlagName).trim(),
    'Log Class': str(merge.logClass), 'Relog Of': str(merge.relogOf), 'Relog Delta': str(merge.relogDelta),
    'Work Parts': merge.workParts || '[]', 'Releases': merge.releases || '[]',
    'Session Description': s['Session Description'], 'Session Type': s['Session Type'], 'Session Url': s['Session Url'],
    'Sheet Name': s['Sheet Name'], 'Submission ID': s['Submission ID'], 'Submission Source': s['Submission Source'],
    'Summary': s['Summary'], 'Timestamp': prev['Timestamp'] || s['Timestamp'], 'Transcript': s['Transcript'],
    'Layer0 Flagged': gateRan ? incomplete : true,
    'Layer0 Missing': gateRan ? JSON.stringify(gate!.missingFields || []) : (fetched ? ((fetched.fields as Json | undefined)?.['Missing Fields'] || '[]') : '[]'),
    'Codex Incomplete': incomplete,
    'Paid': prev['Paid'] || 'No',
  };
  if (firstJson(runData, 'Build Merged Submission For Layer 1')) fresh['Completed By Builder At'] = nowIso;
  const cr = firstJson(runData, 'Code Review Result');
  if (cr && cr.codeReview) { fresh['Code Review'] = JSON.stringify(cr.codeReview); fresh['Code Review At'] = nowIso; }
  if (['Approved', 'Input Added'].includes(str(prev['Jason Status']))) { fresh['Jason Status'] = prev['Jason Status']; fresh['Jason Notes'] = prev['Jason Notes']; }
  const fields: Json = Object.assign({}, prev, fresh);
  const sub = str(fields['Submission ID']);
  if (!sub) return { ok: false, reason: 'The preserved review output carries no Submission ID.' };
  return {
    ok: true, submission_id: sub, builder_user_id: str(fields['Builder User ID']) || null, fields,
    table_id: typeof s.tableId === 'string' ? s.tableId : null,
    review_at: nowIso, transcript_at: typeof s['Timestamp'] === 'string' ? (s['Timestamp'] as string) : null,
  };
}

/** The failure the write node recorded: HTTP status and message, from the run's error. */
export function failureOf(runData: Record<string, unknown>, resultError: unknown): { status: number | null; message: string | null } {
  const runs = runData[WRITE_NODE] as Array<{ error?: Json }> | undefined;
  const err = (runs?.[0]?.error ?? (resultError as Json | undefined) ?? {}) as Json;
  const code = Number(err.httpCode ?? (err.cause as Json | undefined)?.status ?? (err.cause as Json | undefined)?.statusCode);
  const msg = [err.message, err.description].filter((x) => typeof x === 'string' && x).join(' — ');
  return { status: Number.isFinite(code) && code > 0 ? code : null, message: msg || null };
}
