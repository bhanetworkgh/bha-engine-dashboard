import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { BUILDER_NAMES, LOOP_LANE_TAGS, type Loop, type LoopEdit, type LoopLaneTag, type LoopStatus } from '../../data';
import { LOOP_STATUS_DEFS } from './definitions';

import { laneLabel } from '../../lib';
import { Button } from '../../components/ui';

/** Slack id to builder key, for the working builder's name (the server's SLACK_TO_BUILDER). */
const SLACK_BUILDER: Record<string, string> = {
  U0AEW3TBYH1: 'destiny',
  U0A9V97949F: 'jason',
  U0AD1V1D65N: 'kaiqi',
  U0AF011R821: 'jegan',
  U0AC6RFNP3P: 'ahad',
  U0BKT6MAW2Y: 'hardik',
  U0BNQGG020Y: 'kavin',
};

/**
 * One loop, opened from its row.
 *
 * The list clips everything to one line because it has to; this is where the
 * whole What is readable and every field on the row is visible. Four things are
 * editable and the rest are shown as what they are — read-only, because nothing
 * in this dashboard should be the place someone rewrites a loop's id or the
 * Slack message it came from.
 *
 * **Builder is a move, not a field.** There is no builder column in Airtable:
 * the builder is which of the seven tables the row sits in. Changing it
 * recreates the row in the destination table and deletes it from the source, in
 * that order, so the worst case is a duplicate rather than a lost loop. The
 * panel says so before the save, because "Builder" in a dropdown looks exactly
 * like every other field and is the one that is not.
 */

const STATUSES: LoopStatus[] = ['open', 'in progress', 'closed'];

/**
 * Whose table still holds the copy. The server names the builder on the write;
 * where it cannot (a move logged before that was recorded) the action says
 * "the source table" rather than naming the wrong person.
 */
export function duplicateSource(builder: string | null | undefined): string {
  return builder ? `${BUILDER_NAMES[builder] ?? builder}’s table` : 'the source table';
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block min-w-0">
      <span className="kicker block">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] leading-snug text-faint">{hint}</span>}
    </label>
  );
}

function ReadOnly({ label, value, href }: { label: string; value: string | null; href?: string | null }) {
  return (
    <div className="min-w-0">
      <span className="kicker block">{label}</span>
      <div className="mt-1 text-[13px] break-words text-dim">
        {value ? (
          href ? (
            <a href={href} target="_blank" rel="noreferrer" className="text-accent hover:underline">
              {value}
            </a>
          ) : (
            value
          )
        ) : (
          <span className="text-faint">—</span>
        )}
      </div>
    </div>
  );
}

export function LoopPanel({
  loop,
  busy,
  onSave,
  onRemoveDuplicate,
  onClose,
}: {
  loop: Loop;
  busy: boolean;
  onSave: (edit: LoopEdit) => void;
  /** Retries the delete a half-landed move never made. Only the source copy; nothing is re-created. */
  onRemoveDuplicate: () => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(loop.title);
  const [status, setStatus] = useState<LoopStatus>(loop.status);
  const [lane, setLane] = useState<LoopLaneTag | ''>(loop.lane_tag ?? '');
  const [builder, setBuilder] = useState(loop.owner);

  // The row can change under the panel — a save comes back with the server's
  // own copy, and after a move it comes back under a new record id.
  useEffect(() => {
    setTitle(loop.title);
    setStatus(loop.status);
    setLane(loop.lane_tag ?? '');
    setBuilder(loop.owner);
  }, [loop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const moving = builder !== loop.owner;
  const dirty = title.trim() !== loop.title || status !== loop.status || (lane || null) !== (loop.lane_tag ?? null) || moving;
  const wb = loop.writeback;

  // Only what changed is sent (12 Nov 2026, LOOP-1792104121807-XXHH): a status
  // change that also re-sent the What is how a 14,006-character What came back
  // at 4,000 — the server cut every What it was sent, changed or not.
  function save(over?: Partial<LoopEdit>) {
    const edit: LoopEdit = {};
    if (title.trim() !== loop.title) edit.title = title.trim();
    if (status !== loop.status) edit.status = status;
    if ((lane || null) !== (loop.lane_tag ?? null)) edit.lane_tag = (lane || null) as LoopLaneTag | null;
    if (builder !== loop.owner) edit.builder = builder;
    onSave({ ...edit, ...over });
  }

  return createPortal(
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/30 p-4 md:p-10" onClick={onClose}>
      <div className="card fade-up w-full max-w-[820px] px-6 py-5" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Loop">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="kicker tabular">{loop.loop_id ?? loop.id}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-faint">
              <span>{BUILDER_NAMES[loop.owner] ?? loop.owner}</span>
              {loop.raised_at && <span className="tabular">raised {loop.raised_at}</span>}
              <span className="tabular">{loop.age_days}d old</span>
              {loop.closed_at && <span className="tabular">closed {loop.closed_at}</span>}
            </div>
          </div>
        </div>

        {/*
          The last write, where it did not cleanly land. Same words as the row
          marker and the banner — one pattern, said here in full because this is
          where there is room for the reason and the steps that completed.
        */}
        {wb && (wb.state === 'failed' || wb.state === 'duplicate') && (
          <div className="mt-4 flex items-start gap-3 rounded-[14px] bg-failing-soft px-4 py-3">
            <span aria-hidden className="mt-[6px] h-[7px] w-[7px] shrink-0 rounded-full bg-failing" />
            <div className="min-w-0 text-[12.5px] leading-relaxed text-failing">
              <span className="font-medium">{wb.state === 'duplicate' ? 'This loop is in two tables.' : 'The last change did not land.'}</span>{' '}
              {wb.reason}
              {wb.steps && <div className="mt-1 text-[11.5px] text-failing/90">Completed: {wb.steps}.</div>}
              {/*
                The repair, where the state says one is needed. It deletes the
                source copy and nothing else — the loop already lives in the
                destination row, so re-running the move would make a third copy
                out of a second one.
              */}
              {wb.state === 'duplicate' && (
                <div className="mt-2">
                  <Button variant="ghost" size="sm" disabled={busy} onClick={onRemoveDuplicate}>
                    {busy ? 'Removing…' : `Remove the copy in ${duplicateSource(wb.from_builder)}`}
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="mt-4 space-y-4">
          <Field label="What">
            <textarea
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              rows={4}
              className="input mt-1.5 min-h-[92px] resize-y leading-relaxed"
              placeholder="What this loop is"
            />
          </Field>

          <div className="grid gap-4 md:grid-cols-3">
            <Field label="Status">
              <select value={status} onChange={(e) => setStatus(e.target.value as LoopStatus)} className="input mt-1.5" title={LOOP_STATUS_DEFS[status]}>
                {STATUSES.map((v) => (
                  <option key={v} value={v} title={LOOP_STATUS_DEFS[v]}>
                    {v}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Lane">
              <select value={lane} onChange={(e) => setLane(e.target.value as LoopLaneTag | '')} className="input mt-1.5">
                <option value="">— no lane —</option>
                {LOOP_LANE_TAGS.map((l) => (
                  <option key={l} value={l}>
                    {laneLabel(l)}
                  </option>
                ))}
              </select>
            </Field>

            <Field
              label="Builder"
              hint={moving ? `Moves this loop out of ${BUILDER_NAMES[loop.owner] ?? loop.owner}’s table into ${BUILDER_NAMES[builder] ?? builder}’s. It is recreated there and removed here — the record id changes.` : 'The table the loop sits in. Changing it moves the row.'}
            >
              <select value={builder} onChange={(e) => setBuilder(e.target.value)} className={`input mt-1.5 ${moving ? 'text-degraded' : ''}`}>
                {Object.keys(BUILDER_NAMES).map((b) => (
                  <option key={b} value={b}>
                    {BUILDER_NAMES[b]}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="grid gap-4 border-t border-line pt-4 md:grid-cols-4">
            <ReadOnly label="loop_id" value={loop.loop_id} />
            <ReadOnly label="Raised by" value={loop.raised_by} />
            <ReadOnly label="Date raised" value={loop.raised_at} />
            <ReadOnly label="Source link" value={loop.source.kind === 'slack' ? loop.source.ref : null} href={loop.source.kind === 'slack' ? loop.source.url : null} />
            <ReadOnly label="Raised in" value={loop.raised_in} />
            <ReadOnly label="Assignee Slack id" value={loop.assignee_slack_id} />
            <ReadOnly label="Working builder" value={loop.working_builder ? (BUILDER_NAMES[SLACK_BUILDER[loop.working_builder] ?? ''] ?? loop.working_builder) : null} />
            <ReadOnly label="Last modified" value={loop.last_modified ? loop.last_modified.replace('T', ' ').slice(0, 16) : null} />
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <div className="text-[11.5px] text-faint">
            {loop.note ? `Note: ${loop.note}` : 'Saved to this dashboard.'}
          </div>
          <div className="flex items-center gap-2">
            {/*
              Closing a loop is the Status control above, and only that
              (2026-09-16, Destiny). The shortcut button that stood here read
              "Close loop", which could be read as closing the panel — and it
              was not the harmless one, it wrote Status → Closed straight
              through. Two ways to make the same write, one of them ambiguously
              labelled, is worse than one way that is plain.
            */}
            <Button variant="ghost" onClick={onClose}>
              Close panel
            </Button>
            <Button variant="primary" disabled={busy || !dirty} onClick={() => save()}>
              {busy ? 'Saving…' : moving ? `Move to ${BUILDER_NAMES[builder] ?? builder}` : 'Save'}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
