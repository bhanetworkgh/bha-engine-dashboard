import { Card, CardHeader, EmptyState, FigureCell, Pagination, Pill, RecordId, StatStrip, TableFrame, Th, relativeTime, usePaged } from '../../components/ui';
import type { MeasureData, MeasureRow } from '../../data';

/**
 * Measurement (2026-11-28, Destiny — Jason's Media Twin v1 order, step 2): one row per asset, live. What it is, how
 * it was made, where it came from, where it points, what it did and what it brought in, with 30-day totals on top.
 * Rules and arithmetic are in server/src/mediaMeasure.ts. A read; nothing here posts or tags anything.
 * Colour only where something is wrong: an asset that went live with no tagged link. Working is the accent.
 */

const n = (v: number) => v.toLocaleString('en-US');
const PLATFORM: Record<string, string> = { linkedin: 'LinkedIn', x: 'X', facebook: 'Facebook', instagram: 'Instagram' };

export function Measurement({ data }: { data: MeasureData }) {
  const t = data.totals_30d;
  const paged = usePaged(data.rows, 'all');
  const made = data.registered_assets.filter((a) => a.made).length;
  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-6 pb-6 md:px-8">
      <p className="text-[12px] text-dim">
        Every asset and what it brought in, read live from the drafts, the platform readings and the Early Access leads.{' '}
        {data.tagged_links_since ? `Tagged links since ${data.tagged_links_since.slice(0, 10)}.` : 'No draft carries a tagged link yet: the first one written after 28 Nov does.'}
      </p>
      <StatStrip cols={5} flush>
        <FigureCell label="Assets posted" value={t.assets_posted} caption="last 30 days" note="Assets with at least one platform live in the window." />
        <FigureCell label="Clicks" value={t.clicks} caption={`${n(t.impressions)} impressions`} note="Newest platform reading per draft and platform, summed." />
        <FigureCell label="Tagged signups" value={t.signups_tagged} caption={`${t.signups_untagged} untagged`} note="Early Access signups whose link names a Media Twin draft. Team tests left out." />
        <FigureCell label="Toward Pilot 1" value={t.toward_pilot_1} caption={`of ${t.signups_tagged} tagged`} note="Tagged signups past Interest: Form 2, proposal or further." />
        <FigureCell label="v1 assets made" value={made} caption={`of ${data.registered_assets.length} registered`} note="Jason's locked v1 set; a planned one has no draft yet." />
      </StatStrip>
      {data.untagged_by_source && data.untagged_by_source.length > 0 && (
        <p className="text-[12px] text-dim">
          <span className="text-faint">Untagged signups by where they arrived from, last 30 days: </span>
          {data.untagged_by_source.map((u, i) => (
            <span key={u.label} title={u.label}>
              {i > 0 ? ' · ' : ''}
              {u.words} <span className="tabular">{u.signups}</span>
            </span>
          ))}
          <span className="text-faint">. A fact about the visit, never credited to a post.</span>
        </p>
      )}
      {data.weekend_cadence && (
        <p className="text-[12px] text-dim">
          <span className="text-faint">Weekend cadence: </span>
          <span className="tabular">{data.weekend_cadence.drafts}</span> drafts · <span className="tabular">{data.weekend_cadence.live}</span> live · <span className="tabular">{data.weekend_cadence.signups}</span> signups ·{' '}
          <span className="tabular">{data.weekend_cadence.toward_pilot_1}</span> toward Pilot 1
          {data.named_campaigns && data.named_campaigns.length > 0 && (
            <>
              <span className="text-faint">. Named campaigns: </span>
              {data.named_campaigns.map((c, i) => (
                <span key={c.campaign}>
                  {i > 0 ? ' · ' : ''}
                  {c.campaign} <span className="tabular">{c.signups}</span>
                </span>
              ))}
            </>
          )}
          <span className="text-faint">. Weekend posts carry utm_medium=weekend_social; the email drip carries utm_campaign=early_vfarm_space_drip.</span>
        </p>
      )}
      {data.rows.length === 0 ? (
        <EmptyState>No asset yet. Each Media Twin draft becomes a row here the moment it is written.</EmptyState>
      ) : (
        <>
          <Card className="pb-3">
            <CardHeader title="Every asset" right={<span className="tabular text-[11.5px] text-faint">newest live first · read {relativeTime(data.read_at) ?? data.read_at}</span>} />
            <TableFrame flat grow={false} label="Media Twin assets">
              <thead>
                <tr>
                  <Th>what it is</Th>
                  <Th>how it was made</Th>
                  <Th>where it came from</Th>
                  <Th>where it points</Th>
                  <Th>what it did</Th>
                  <Th>what it brought in</Th>
                </tr>
              </thead>
              <tbody>
                {paged.rows.map((r) => (
                  <AssetRow key={r.asset} r={r} />
                ))}
              </tbody>
            </TableFrame>
          </Card>
          <Pagination paged={paged} unit="assets" />
        </>
      )}
      <Card className="pb-3">
        <CardHeader title="How an asset is judged" right={<span className="tabular text-[11.5px] text-faint">{data.schema}</span>} />
        <ul className="list-disc space-y-1 px-8 pb-3 text-[12px] text-dim">
          {data.rules.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function AssetRow({ r }: { r: MeasureRow }) {
  const planned = r.what.status === 'planned';
  const liveUntagged = r.did.live.length > 0 && r.points_to.tagged_platforms.length === 0;
  return (
    <tr>
      <td className="td align-top" style={{ maxWidth: '28ch' }}>
        <span className="font-medium text-ink">{r.what.title}</span>
        <div className="mt-1 flex flex-wrap gap-1">
          {r.registered_asset ? <Pill>{r.registered_asset.set}</Pill> : <Pill>{r.what.occasion.replace(/_/g, ' ')}</Pill>}
          {r.what.format ? <Pill>{r.what.format}</Pill> : null}
          <Pill tone={r.working ? 'accent' : 'default'}>{r.working ? 'working' : planned ? 'planned' : r.what.status.replace(/_/g, ' ')}</Pill>
        </div>
        <div className="mt-1 text-[11px] text-faint">{planned ? r.asset : <RecordId>{r.asset}</RecordId>}{r.revisions > 1 ? ` · ${r.revisions} revisions` : ''}</div>
      </td>
      <td className="td align-top text-[12px] text-dim" style={{ maxWidth: '24ch' }}>
        {planned ? (
          <>
            {r.how_made.made_from}
            {r.how_made.needs ? <div className="text-faint">needs: {r.how_made.needs}</div> : null}
          </>
        ) : (
          <>
            {r.how_made.drafted_by === 'media_twin' ? 'Media Twin draft' : r.how_made.drafted_by}
            {r.how_made.execution ? <div className="text-faint">run {String(r.how_made.execution)}</div> : null}
          </>
        )}
      </td>
      <td className="td align-top text-[12px] text-dim" style={{ maxWidth: '22ch' }}>
        {r.came_from.codex.length || r.came_from.loops.length || r.came_from.news ? (
          <>
            {[...r.came_from.codex, ...r.came_from.loops].slice(0, 3).map((id) => (
              <div key={id} className="td-clip">{id}</div>
            ))}
            {r.came_from.news ? <div className="text-faint">{r.came_from.news} news item{r.came_from.news === 1 ? '' : 's'}</div> : null}
          </>
        ) : (
          <span className="text-faint">no record named</span>
        )}
      </td>
      <td className={`td align-top text-[12px] ${liveUntagged ? 'text-degraded' : 'text-dim'}`} style={{ maxWidth: '22ch' }}>
        {r.points_to.offer}
        <div className={liveUntagged ? '' : 'text-faint'}>
          {r.points_to.tagged_platforms.length ? `tagged: ${r.points_to.tagged_platforms.map((p) => PLATFORM[p] ?? p).join(', ')}` : r.points_to.untagged}
        </div>
      </td>
      <td className="td align-top text-[12px] text-dim">
        {planned ? (
          <span className="text-faint">not drafted</span>
        ) : !r.did.read ? (
          <span className="text-faint">{r.did.live.length ? `${r.did.live.length} live, not read yet` : 'not live'}</span>
        ) : (
          <>
            <span className="tabular text-ink">{n(r.did.clicks)}</span> clicks · <span className="tabular">{n(r.did.impressions)}</span> impressions
            <div className="text-faint">
              {r.did.live.map((l) =>
                l.posted_url ? (
                  <a key={`${l.post_id}-${l.platform}`} className="link mr-2" href={l.posted_url} target="_blank" rel="noreferrer">
                    {PLATFORM[l.platform] ?? l.platform} ↗
                  </a>
                ) : (
                  <span key={`${l.post_id}-${l.platform}`} className="mr-2">{PLATFORM[l.platform] ?? l.platform}</span>
                ),
              )}
            </div>
          </>
        )}
      </td>
      <td className="td align-top text-[12px] text-dim">
        <span className="tabular text-ink">{r.brought_in.signups}</span> signup{r.brought_in.signups === 1 ? '' : 's'}
        <div className="text-faint">{r.brought_in.toward_pilot_1} toward Pilot 1</div>
      </td>
    </tr>
  );
}
