import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../../components/ui';

/**
 * Closing a loop from the page asks for its reason (OERU, SOP 8800e110 section 10, Jason 11 Dec 2026): why it is
 * closed, the evidence someone can open, and what the close rests on. The server refuses a close without them,
 * with the same rule the write tools hold; this asks for them first so a close is never a bare click.
 */
export interface CloseReason { close_why: string; close_evidence: string; close_assumptions: string }

const EVIDENCE = /(\bEV-\d{6,}|\bINC-[A-Z0-9][A-Z0-9.\-]*|\bLOOP-\d+|\bDW-\d+|\bCODEX-[\w-]+|\b(?:audit|execution|exec|run|PR|pull request)\s*#?\d+|#\d{2,}|\bpull\/\d+|\b[0-9a-f]{7,40}\b|https?:\/\/\S+)/i;

export function CloseWhy({ title, busy, onCancel, onConfirm }: { title: string; busy: boolean; onCancel: () => void; onConfirm: (r: CloseReason) => void }) {
  const [why, setWhy] = useState('');
  const [evidence, setEvidence] = useState('');
  const [assumptions, setAssumptions] = useState('');
  const gaps = [
    why.trim().length < 20 ? 'Why: 20 characters or more' : null,
    !EVIDENCE.test(evidence) ? 'Evidence: an EV, INC, LOOP, DW or CODEX id, an audit, execution or run number, a PR, a commit or a link' : null,
    assumptions.trim().length < 4 ? 'Assumptions: what the close rests on, or "none"' : null,
  ].filter(Boolean) as string[];
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/30 p-4 md:p-10" onClick={onCancel}>
      <div className="card fade-up w-full max-w-[560px] px-6 py-5" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Close this loop">
        <h2 className="text-lg font-semibold">Close this loop</h2>
        <p className="mt-1 text-sm text-dim">{title}</p>
        <label className="mt-4 block text-sm font-medium">Why it is closed
          <textarea className="input mt-1.5 min-h-[72px]" value={why} onChange={(e) => setWhy(e.target.value)} />
        </label>
        <label className="mt-3 block text-sm font-medium">Evidence someone can open
          <input className="input mt-1.5" value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="EV-…, PR #…, audit …, execution …, a link" />
        </label>
        <label className="mt-3 block text-sm font-medium">What the close rests on and was not re-read (or none)
          <textarea className="input mt-1.5 min-h-[56px]" value={assumptions} onChange={(e) => setAssumptions(e.target.value)} />
        </label>
        {gaps.length > 0 && <p className="mt-3 text-xs text-dim">Still needed. {gaps.join('. ')}.</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={gaps.length > 0} onClick={() => onConfirm({ close_why: why.trim(), close_evidence: evidence.trim(), close_assumptions: assumptions.trim() })}>Close loop</Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
