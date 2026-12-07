/**
 * Files: the file records (7 Dec 2026, Destiny — Media / Evidence Ingestion v1, Jason in C0ASMPYQLG3 1796658701.755099).
 * Every photo, video or document registered for the engine, filtered by loop, rack, plant, date and vantage. Read only:
 * a file is registered and labelled through Genie or the dashboard connection (register_asset, label_asset), never here.
 * A file record describes a file; the evidence record holding its text is the proof.
 */
import { useState } from 'react';
import { useData } from '../app/useData';
import { getFileAssets } from '../data';
import type { FileAssetRecord } from '../data';
import { LoadFailed, Loading, Pagination, Pill, RecordTable, usePaged, type RecordColumn } from '../components/ui';

const VANTAGES = ['rack_overview', 'plant_closeup', 'wiring', 'sensor_location', 'fruit_or_disease', 'other'];
const words = (s: string) => s.replace(/_/g, ' ');
const STATUS: Record<FileAssetRecord['label_status'], string> = { unlabelled: 'unlabelled', labelled_by_uploader: 'labelled by uploader', verified_by_witness: 'verified by a witness' };

function columns(): RecordColumn<FileAssetRecord>[] {
  return [
    {
      key: 'day',
      header: 'captured',
      className: 'tabular',
      cell: (r) =>
        r.captured_on ? (
          <span title={`From ${r.captured_source}${r.captured_local_time ? `, ${r.captured_local_time} camera time` : ''}`}>
            {r.captured_on}
            <span className="ml-1 text-faint">{r.captured_source === 'stated' ? '' : r.captured_source}</span>
          </span>
        ) : (
          <span className="text-faint">not dated</span>
        ),
    },
    {
      key: 'file',
      header: 'file',
      card: 'title',
      width: '36ch',
      clip: true,
      title: (r) => r.file_name ?? r.source_ref,
      cell: (r) =>
        r.url ? (
          <a className="text-accent hover:underline" href={r.url} target="_blank" rel="noreferrer">
            {r.file_name ?? r.source_ref}
          </a>
        ) : (
          <span>{r.file_name ?? r.source_ref}</span>
        ),
    },
    { key: 'kind', header: 'kind', card: 'meta', cell: (r) => r.media_kind },
    { key: 'rack', header: 'rack', card: 'meta', cell: (r) => r.rack_id ?? <span className="text-faint">none</span> },
    { key: 'plants', header: 'plants', card: 'meta', cell: (r) => (r.plant_ids[0] === 'unknown' ? <span className="text-faint">unknown</span> : r.plant_ids.join(', ')) },
    { key: 'vantage', header: 'vantage', card: 'meta', cell: (r) => (r.vantage ? words(r.vantage) : <span className="text-faint">not set</span>) },
    { key: 'status', header: 'labels', card: 'meta', cell: (r) => <Pill>{STATUS[r.label_status]}</Pill> },
    { key: 'proof', header: 'counts as proof', card: 'meta', title: (r) => r.proof_note, cell: (r) => (r.counts_as_proof ? 'yes' : <span className="text-faint">no, context only</span>) },
    { key: 'loops', header: 'loops', className: 'tabular text-faint', cell: (r) => r.loop_ids.map((l) => l.slice(-4)).join(', ') },
    { key: 'by', header: 'uploaded by', card: 'meta', cell: (r) => r.uploader_name ?? r.uploader_id },
    { key: 'id', header: 'id', className: 'tabular text-faint', cell: (r) => r.asset_id },
  ];
}

const input = 'h-8 rounded-[10px] bg-panel px-2.5 text-[13px] ring-1 ring-line focus:outline-none focus:ring-2 focus:ring-accent';

export default function EvidenceFiles() {
  const [f, setF] = useState({ loop: '', rack: '', plant: '', date: '', vantage: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value.trim() }));
  const { status, data, error } = useData(() => getFileAssets(f), [f.loop, f.rack, f.plant, f.date, f.vantage], { kinds: ['file_assets'] });
  const paged = usePaged(data?.assets ?? [], JSON.stringify(f));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-6 pb-3 md:px-8">
        <div className="flex flex-wrap items-center gap-2">
          <input className={input} placeholder="Loop, LOOP-…" value={f.loop} onChange={set('loop')} aria-label="Loop" />
          <input className={input} placeholder="Rack" value={f.rack} onChange={set('rack')} aria-label="Rack" />
          <input className={`${input} w-[90px]`} placeholder="Plant" value={f.plant} onChange={set('plant')} aria-label="Plant" />
          <input className={input} type="date" value={f.date} onChange={set('date')} aria-label="Captured on" />
          <select className={input} value={f.vantage} onChange={set('vantage')} aria-label="Vantage">
            <option value="">Any vantage</option>
            {VANTAGES.map((v) => (
              <option key={v} value={v}>
                {words(v)}
              </option>
            ))}
          </select>
        </div>
        <p className="mt-2 text-[12px] text-faint">
          {data ? <span className="text-ink">{data.total}</span> : '…'} file records. A record describes a file; the evidence record holding its text is the proof, and a picture or video counts only with a caption a person wrote. Plants and vantage are the uploader&rsquo;s words. Registered and labelled through Genie.
        </p>
      </div>
      {status === 'error' && !data ? (
        <LoadFailed error={error ?? 'The file records could not be read.'} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          <RecordTable columns={columns()} rows={paged.rows} rowKey={(r) => r.asset_id} label="File records" empty={Object.values(f).some(Boolean) ? 'No file record matches these filters.' : 'No file has been registered yet.'} />
          {data.assets.length > 0 && <Pagination paged={paged} unit="files" />}
        </>
      )}
    </div>
  );
}
