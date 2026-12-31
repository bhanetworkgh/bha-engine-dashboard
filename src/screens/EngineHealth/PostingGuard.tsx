import { useData } from '../../app/useData';
import { getPostingGuard } from '../../data';
import { Card, CardHeader, EmptyState, LoadFailed, Loading, Pill, TableFrame, Th } from '../../components/ui';
import { when } from './parts';

/** The engine-doctrine posting guard (31 Dec 2026): per-person counts, then each logged message. */
export default function PostingGuard() {
  const { status, data, error } = useData(getPostingGuard, []);
  if (status === 'error' && !data) return <LoadFailed error={error} />;
  if (!data) return <Loading />;
  const unread = data.channels.filter((c) => c.ok === false);

  return (
    <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto px-6 pb-6 md:px-8">
      <Card className="pb-3">
        <CardHeader title="Posted without @Genie first" right={<span className="text-[11.5px] text-faint">Waking Genie is {data.wake}</span>} />
        <p className="px-5 pb-2 text-[12px] text-dim">
          Engine instructions in the watched channels that did not open with @Genie. No penalty and no pay effect.
          {unread.length > 0 ? ` Not read at the last pass: ${unread.map((c) => `${c.channel} (${c.error})`).join('; ')}.` : ''}
        </p>
        {data.counts.length === 0 ? (
          <EmptyState compact>Nothing has been logged yet.</EmptyState>
        ) : (
          <TableFrame flat grow={false} label="Violations per person">
            <thead>
              <tr><Th>person</Th><Th>violations</Th><Th>last 7 days</Th><Th>to review</Th></tr>
            </thead>
            <tbody>
              {data.counts.map((c) => (
                <tr key={c.author}>
                  <td className="td">{c.name}</td>
                  <td className="td tabular">{c.violations}</td>
                  <td className="td tabular">{c.violations_7d}</td>
                  <td className="td tabular">{c.review_needed}</td>
                </tr>
              ))}
            </tbody>
          </TableFrame>
        )}
      </Card>
      {data.events.length > 0 && (
        <Card className="pb-3">
          <CardHeader title="Logged messages" right={<span className="tabular text-[11.5px] text-faint">newest first</span>} />
          <TableFrame flat grow={false} label="Logged messages">
            <thead>
              <tr><Th>when</Th><Th>person</Th><Th>outcome</Th><Th>Genie</Th><Th>lines</Th></tr>
            </thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.id}>
                  <td className="td tabular whitespace-nowrap text-faint">{when(e.at)}</td>
                  <td className="td whitespace-nowrap">{e.name}</td>
                  <td className="td"><Pill>{e.outcome === 'ENGINE_POSTING_VIOLATION' ? 'violation' : 'to review'}</Pill></td>
                  <td className="td text-dim">{e.routing}</td>
                  <td className="td td-clip text-dim" style={{ maxWidth: '64ch' }} title={e.span}>
                    <a href={e.permalink} target="_blank" rel="noreferrer">{e.span}</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableFrame>
        </Card>
      )}
    </div>
  );
}
