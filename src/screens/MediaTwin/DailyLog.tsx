import { useState } from 'react';
import { useData } from '../../app/useData';
import { getMediaLog, type MediaLogData } from '../../data';
import { Card, CardHeader, EmptyState, FigureCell, LoadFailed, Loading, StatStrip } from '../../components/ui';

/**
 * Daily log (30 Nov 2026, Destiny — Jason's ask of 27 Nov, LOOP-1795814597682-Y31Y): one New York day, each draft
 * platform by platform, with the text the Media Twin wrote, every human edit, every decision with its reason, and
 * the final text that went out with its link. Above it, that week's counts: drafts, posts blocked by a person,
 * human edits before approval, approvals and what went live. Read from server/src/mediaLog.ts; it only reads.
 * The AI reviewer path Jason also named is not here: the second review was retired on 26 Nov, and the page says so.
 */

const PLATFORM: Record<string, string> = { linkedin: 'LinkedIn', x: 'X', facebook: 'Facebook', instagram: 'Instagram' };
const when = (iso: string | null) => (iso ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : '');
const nyToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

export function DailyLog() {
  const [day, setDay] = useState(nyToday());
  const { status, data, error } = useData(() => getMediaLog(day), [day], { kinds: ['media_posts'] });
  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-6 pb-6 md:px-8">
      <div className="flex flex-wrap items-center gap-3 text-[12px] text-dim">
        <label className="flex items-center gap-2">
          Day (New York)
          <input type="date" value={day} onChange={(e: { target: { value: string } }) => e.target.value && setDay(e.target.value)} className="rounded-md bg-panel px-2 py-1 text-ink ring-1 ring-line" />
        </label>
        {data && <span>Approvers: {data.approvers.map((a) => `${a.name}${a.backup ? ' (backup)' : ''}`).join(', ')}.</span>}
      </div>
      {status === 'error' && !data ? <LoadFailed error={error} /> : !data ? <Loading /> : <Body data={data} />}
    </div>
  );
}

function Body({ data }: { data: MediaLogData }) {
  const w = data.week;
  return (
    <>
      <StatStrip cols={5} flush>
        <FigureCell label="Drafts this week" value={w.drafts} caption={`${w.rewrites} rewrites`} note={`Written ${w.from} to ${w.to}, New York. ${w.test_drafts_left_out} test drafts left out.`} />
        <FigureCell label="Blocked by a person" value={w.blocked_by_human} caption="platform rejects" note="A Reject by Jason, Destiny or Ahad, one per platform." />
        <FigureCell label="Human edits" value={w.human_edits_before_approval} caption={`on ${w.platforms_edited_before_approval} platforms`} note="Words changed by a person before the decision. The engine's link tagging is not counted." />
        <FigureCell label="Approved" value={w.approved_by_human} caption="platform approvals" note="An Approve by a person." />
        <FigureCell label="Went live" value={w.went_live} caption="platforms" note="Platforms posted in the week, with a live link." />
      </StatStrip>
      <p className="text-[12px] text-faint">
        {Object.entries(w.by_approver).length ? `By approver this week: ${Object.entries(w.by_approver).map(([n, v]) => `${n} ${v.approved} approved, ${v.blocked} blocked`).join('; ')}. ` : 'No decision by a person this week. '}
        {data.reviewer_note}
        {w.by_reviewer_retired ? ` ${w.by_reviewer_retired} reviewer decision(s) in this week.` : ''}
      </p>
      {!data.drafts.length ? (
        <EmptyState>{data.note}</EmptyState>
      ) : (
        data.drafts.map((d) => (
          <Card key={d.post_id} className="pb-3">
            <CardHeader title={d.headline || d.post_id} right={<span className="tabular text-[11.5px] text-faint">{d.post_id} · revision {d.revision}{d.replaces ? ` · replaces ${d.replaces}` : ''}</span>} />
            <div className="flex flex-col gap-4 px-5">
              {d.platforms.map((p) => (
                <div key={p.platform} className="border-t border-line pt-3 text-[12.5px] leading-snug">
                  <p className="font-medium text-ink">{PLATFORM[p.platform] ?? p.platform} · <span className="font-normal text-dim">{p.state}</span></p>
                  <p className="mt-2 text-faint">What the Media Twin wrote</p>
                  <p className="whitespace-pre-wrap text-dim">{p.draft_text}</p>
                  {p.edits.map((e, i) => (
                    <p key={i} className="mt-1 text-dim">Edited by {e.by_name}{e.human ? '' : ' (engine)'}, {when(e.at)}: {e.reason}</p>
                  ))}
                  {p.decisions.length ? (
                    p.decisions.map((x, i) => (
                      <p key={i} className="mt-1 text-dim">
                        {x.decision === 'approve' ? 'Approved' : 'Rejected'} by {x.by_name}, {when(x.at)}. Reason: {x.reason}
                      </p>
                    ))
                  ) : (
                    <p className="mt-1 text-faint">No decision yet.</p>
                  )}
                  {p.final_text != null && (
                    <>
                      <p className="mt-2 text-faint">What went out{p.posted_at ? `, ${when(p.posted_at)}` : ''}</p>
                      <p className="whitespace-pre-wrap text-dim">{p.final_text}</p>
                      {p.posted_url && <a className="text-accent-ink underline" href={p.posted_url} target="_blank" rel="noreferrer">{p.posted_url}</a>}
                    </>
                  )}
                </div>
              ))}
            </div>
          </Card>
        ))
      )}
    </>
  );
}
