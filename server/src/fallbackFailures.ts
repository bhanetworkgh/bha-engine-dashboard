/**
 * What the backup said when the primary failed (4 Dec 2026, Destiny).
 *
 * n8n's Error Trigger hands an error workflow the failed node's own error and nothing else. When an
 * AI Agent node with a fallback model fails, that error is the PRIMARY model's, so on 4 Dec execution
 * 131528 (Bays — Submit Actions, Code Review) read as "Anthropic is out of credit" while the OpenRouter
 * backup had been tried three times and refused with 402 too. The alert blamed one provider for an
 * outage of both. This reads the failed run and names every backup that failed in it.
 *
 * A node counts as a backup when its name says fallback or backup, which is how every model and HTTP
 * backup in BHA's workflows is named. Pure: the caller fetches the run.
 */
export interface FallbackFailure {
  node: string;
  message: string;
  runs: number;
}

const BACKUP_NAME = /fallback|backup/i;

function messageOf(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err ?? '').trim();
  const e = err as { description?: unknown; message?: unknown; cause?: { message?: unknown } };
  const parts = [e.description, e.cause?.message, e.message].map((v) => String(v ?? '').trim()).filter(Boolean);
  return parts[0] ?? '';
}

export function findFallbackFailures(execution: unknown): FallbackFailure[] {
  const runData = (execution as { data?: { resultData?: { runData?: Record<string, unknown> } } } | null)?.data?.resultData?.runData;
  if (!runData || typeof runData !== 'object') return [];
  const out: FallbackFailure[] = [];
  for (const [node, runs] of Object.entries(runData)) {
    if (!BACKUP_NAME.test(node) || !Array.isArray(runs)) continue;
    const failed = runs.filter((r) => r && typeof r === 'object' && ((r as { error?: unknown }).error || (r as { executionStatus?: unknown }).executionStatus === 'error'));
    if (!failed.length) continue;
    const last = failed[failed.length - 1] as { error?: unknown };
    out.push({ node, message: messageOf(last.error).slice(0, 600) || 'failed (n8n recorded no message)', runs: failed.length });
  }
  return out;
}

/** One line for an alert, or null when no backup failed. */
export function sentence(failures: FallbackFailure[]): string | null {
  if (!failures.length) return null;
  return failures
    .map((f) => `The backup also failed: ${f.node}${f.runs > 1 ? ` (${f.runs} tries)` : ''}: ${f.message}`)
    .join('\n');
}
