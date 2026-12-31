import { useSearchParams } from 'react-router-dom';
import { useCallback, useState } from 'react';
import { useData } from '../../app/useData';
import { getEngineHealth, resyncHealth, type HealthData } from '../../data';
import { useReplayKey, LoadFailed, Loading, PageHeader, ResyncButton, Tabs, Toast, useResync, useToast } from '../../components/ui';
import LaneView from './LaneView';
import PostingGuard from './PostingGuard';
import McpWrites from './McpWrites';
import { SelfHealing } from './SelfHealing';
import { BharagDbLine, StrainLine } from './StrainLine';
import Approvals from './Approvals';
import Recovery from './Recovery';
import Repairs from './Repairs';
import Retries from './Retries';
import { HEALTH_KINDS } from './kinds';

/**
 * Engine Health — built 2026-09-17, where a "coming soon" page stood.
 *
 * It answers one question: **is the engine actually working right now, and if
 * not, what broke, was it fixed by itself, and does anyone need to do
 * something?** Everything on it is read from three sources that were already
 * being written and had never been read — the BHARAG incident ledger, and
 * `error_counts` and `retry_attempts` in Airtable.
 *
 * **The three lane tabs are one component with a different `lane`.** The
 * handlers are deliberately identical, and a per-lane copy would drift the
 * first time one of them changed.
 *
 * The rule the whole page is built around: **no incidents and no reporting look
 * identical from the outside**, and only one of them is good news. Every tab
 * leads with which lanes answered — each lane needs its own BHARAG credential,
 * so an unkeyed or refused lane is a real and common state — and no figure is
 * allowed to imply an answer a lane never gave.
 */
/**
 * Eight tabs. **MCP writes** (2026-09-24) is every create, update, archive
 * and delete made over the MCP write connection, refusals included.
 * **Recovery** (2026-09-23) is the third thing that can happen
 * after a failure: it waited on a dependency that was down, and was re-run once
 * that dependency answered again. It reads its own route, like Repairs.
 *
 * **Repairs follows Retries because it is the newest half of the same
 * question** (2026-09-20): Retries is what the healer did on its own, and
 * Repairs is what the bridge changed in a workflow. A failure ends as retried,
 * repaired, or waiting on a person, and those two tabs are where the last two
 * of those are read.
 */
const TABS = ['All systems', 'Bays', 'North Star', 'Research Twin', 'Genie', 'vFarm', 'Self-healing', 'Retries', 'Repairs', 'Recovery', 'MCP writes', 'Approvals', 'Posting guard'] as const;
type Tab = (typeof TABS)[number];

/** Which lane each tab reads. All systems and Retries read every lane. */
const LANE_OF: Partial<Record<Tab, string>> = {
  Bays: 'bays',
  'North Star': 'north_star',
  'Research Twin': 'research_twin',
  Genie: 'genie',
  vFarm: 'vfarm',
};

export default function EngineHealth() {
  // `?incident=<id>` opens an incident on All systems, `?tab=retries` lands on
  // Retries — Home's "What broke" links here (2026-09-23).
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => (params.get('tab') === 'self-healing' ? 'Self-healing' : params.get('tab') === 'retries' ? 'Retries' : params.get('tab') === 'repairs' ? 'Repairs' : params.get('tab') === 'recovery' ? 'Recovery' : params.get('tab') === 'mcp-writes' ? 'MCP writes' : params.get('tab') === 'approvals' ? 'Approvals' : params.get('tab') === 'posting-guard' ? 'Posting guard' : 'All systems'));
  /* Switching any of these re-runs the page's count-ups and bars (27 Sep 2026). */
  useReplayKey(`${tab}`);
  const [tick, setTick] = useState(0);
  const [held, setHeld] = useState<HealthData | null>(null);
  const { toast, setToast } = useToast();
  const { status, data: loaded, error } = useData(getEngineHealth, [tick === -1], { kinds: HEALTH_KINDS });

  const data = held ?? loaded;

  /** Re-reads the rows and re-runs every figure, after a resync or a retry. */
  const reload = useCallback(async () => {
    setTick((n) => n + 1);
    setHeld(await getEngineHealth());
  }, []);

  const resync = useResync({ run: resyncHealth, reload, setToast });

  if (status === 'loading' && !data) return <Loading />;
  if (status === 'error' && !data) return <LoadFailed error={error} />;
  if (!data) return <Loading />;

  const openNow = data.incidents.filter((i) => i.open_now).length;
  const exhausted = data.retries.filter((r) => r.status === 'Exhausted').length;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <PageHeader
        title="Engine health"
        subtitle="What broke, whether it healed itself, and what is waiting on a person"
        right={<ResyncButton busy={resync.busy} onClick={resync.start} alsoReads="BHARAG" />}
        below={
          <Tabs
            tabs={TABS}
            value={tab}
            onChange={setTab}
            /*
              Counts on the two tabs where a number above nought is genuinely
              bad. Nothing else carries one: a count on every tab is decoration,
              and decoration that looks like a warning is worse than none.
            */
            counts={{
              'All systems': openNow ? { n: openNow, tone: 'degraded' } : undefined,
              Retries: exhausted ? { n: exhausted, tone: 'failing' } : undefined,
            }}
          />
        }
      />

      {/* Engine strain, above every tab (27 Oct 2026, 7RZT): short of AI credit or answering on the backup. */}
      <StrainLine />
      <BharagDbLine />

      {tab === 'Self-healing' ? (
        <SelfHealing />
      ) : tab === 'Approvals' ? (
        <Approvals />
      ) : tab === 'Posting guard' ? (
        <PostingGuard />
      ) : tab === 'MCP writes' ? (
        <McpWrites />
      ) : tab === 'Recovery' ? (
        <Recovery />
      ) : tab === 'Repairs' ? (
        /*
          Repairs reads its own route rather than the health payload: the rows
          come from this engine's repair loop, not from the three lanes, and
          folding them into a payload keyed on lanes would put them behind the
          lane reads they have nothing to do with.
        */
        <Repairs />
      ) : tab === 'Retries' ? (
        <Retries data={data} tick={tick} onChanged={() => void reload()} />
      ) : (
        <LaneView data={data} lane={LANE_OF[tab] ?? null} tick={tick} onChanged={reload} initialOpen={tab === 'All systems' ? params.get('incident') : null} />
      )}

      {/*
        Nothing below the table on All systems (2026-09-22, Destiny): the
        table is the page. The final-import panel that stood here was already
        off the page once Airtable was retired; it is no longer mounted at all.
      */}

      <Toast toast={toast} />
    </div>
  );
}
