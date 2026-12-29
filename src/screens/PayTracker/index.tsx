import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useData } from '../../app/useData';
import { getCodeChecks, getPay, getPayMetrics, getPayNotes } from '../../data';
import { useReplayKey, LiveIndicator, LoadFailed, Loading, MonthPicker, monthLabel, monthsFrom, PageHeader, RowsLine, Tabs, thisMonth } from '../../components/ui';
import Owed from './Owed';
import Statements from './Statements';
import Sessions from './Sessions';
import Statistics from './Statistics';
import CodeChecks from './CodeChecks';
import Held from './Held';
import Expenses from './Expenses';

/**
 * Pay Tracker — built 2026-09-17, against a ledger created the same day.
 *
 * One question: **who is owed money, for what work, and what has already been
 * paid?** Before this, pay was a tick on a Slack card, which meant answering
 * "what do I owe Hardik for September" was a scroll back through weeks of
 * messages.
 *
 * Four things hold across every tab, and they are what the page is for:
 *
 * **It counts work, not money.** There are no rates in this system and none
 * appear here. The one amount is an expense owed back, copied from its receipt
 * (29 Dec 2026, Expenses.tsx). If a rate is ever added it belongs in the Builders table first;
 * until then, any figure with a currency sign on it would be invented.
 *
 * **It is read-only.** Paid status is set by the Slack card or by a monthly
 * statement closing. Two places to change the same fact is how records drift,
 * so there is no write path from this page and no button that would make one.
 *
 * **Monthly and daily are never summed into one rate.** They are different
 * agreements — a monthly builder is expected to wait until the 1st — so a
 * blended figure describes nobody.
 *
 * **The ledger is written in the same request as the session log** (2026-09-23):
 * an approval or a Paid tick changes the log, and the log's write brings the
 * ledger into line before it returns. The page is live — it re-reads the
 * moment either is written — and says so, beside the month picker, going grey
 * when the stream drops. The ledger's own age is still on the Owed tab and in
 * the line under the header, because an empty ledger and nothing owed still
 * look alike.
 */
/**
 * The kinds this page is built from. A session log is one of them: marking a
 * log paid changes the ledger in the same write, and an approval creates a
 * session, so both are announced and both re-read this page.
 */
const PAY_KINDS = ['pay_sessions', 'pay_statements', 'pay_builders', 'codex'] as const;

const TABS = ['Owed', 'Held', 'Statements', 'Sessions', 'Statistics', 'Code checks'] as const;
type Tab = (typeof TABS)[number];
/**
 * Code checks (29 Oct 2026): Destiny's second review of every approved log, and November's outputs
 * for Jason. Its own address (`/pay?tab=code-checks`) so read_code_checks can link to it. It is not
 * cut to the month picker: a check owed is owed whatever month is showing.
 */
const CODE_CHECKS: Tab = 'Code checks';
const CODE_CHECK_KINDS = ['code_checks', 'pay_sessions'] as const;
/**
 * Held (9 Nov 2026): every share of a day held until its condition is met, with Release. Its own address
 * (`/pay?tab=held`) so the pay note tools can link to it, and never cut to the month: a held share is
 * owed whatever month is showing.
 */
const HELD: Tab = 'Held';

export default function PayTracker() {
  const [params, setParams] = useSearchParams();
  const [plainTab, setPlainTab] = useState<Tab>('Owed');
  const tab: Tab = params.get('tab') === 'code-checks' ? CODE_CHECKS : params.get('tab') === 'held' ? HELD : plainTab;
  const setTab = (t: Tab) => {
    if (t === CODE_CHECKS) setParams({ tab: 'code-checks' });
    else if (t === HELD) setParams({ tab: 'held' });
    else {
      if (params.get('tab')) setParams({});
      setPlainTab(t);
    }
  };
  /**
   * One month for the whole page (2026-09-22, Destiny's brief): Owed,
   * Statements, Sessions and Statistics all answer for the same month, so a
   * figure on one tab cannot be about a different period from its neighbour.
   * It opens on the current month like every record page; `null` is every
   * month. What is outstanding in *other* months is never scoped away — the
   * Owed tab names it — because on the 1st the month just ended is the one
   * being paid.
   */
  const [month, setMonth] = useState<string | null>(thisMonth());
  /* Switching any of these re-runs the page's count-ups and bars (27 Sep 2026). */
  useReplayKey(`${tab}|${month}`);
  const { status, data: loaded, error } = useData(getPay, [], { kinds: PAY_KINDS });
  const metrics = useData(() => getPayMetrics(month), [month], { kinds: PAY_KINDS });
  const checks = useData(getCodeChecks, [], { kinds: CODE_CHECK_KINDS });
  const [notesTick, setNotesTick] = useState(0);
  const notes = useData(getPayNotes, [notesTick], { kinds: PAY_KINDS });

  const all = loaded;
  const months = useMemo(
    () => (all ? monthsFrom([...all.sessions.map((s) => s.month), ...all.statements.map((s) => s.month)].map((m) => (m ? `${m}-01` : null))) : [thisMonth()]),
    [all],
  );
  /** The rows the tabs list, cut to the month by each row's own Month. */
  const data = useMemo(
    () =>
      all && month
        ? { ...all, sessions: all.sessions.filter((s) => s.month === month), statements: all.statements.filter((s) => s.month === month) }
        : all,
    [all, month],
  );


  if (status === 'loading' && !data) return <Loading />;
  if (status === 'error' && !data) return <LoadFailed error={error} />;
  if (!data || !all) return <Loading />;

  // Owed is an explicit Paid = false; a row with no Paid is not known either way.
  const unpaid = data.sessions.filter((s) => s.paid === false).length;
  const openStatements = data.statements.filter((s) => s.open).length;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <PageHeader
        title="Pay Tracker"
        subtitle="Who is owed, for what work, and what has already been paid"
        right={
          <div className="flex flex-wrap items-center justify-end gap-3">
            <MonthPicker months={months} value={month} onChange={setMonth} />
            <LiveIndicator />
          </div>
        }
        below={
          <Tabs
            tabs={TABS}
            value={tab}
            onChange={setTab}
            /*
              Counts only where a number above nought is something to act on.
              Sessions and Statistics carry none: a count on every tab is
              decoration, and decoration that looks like a warning is worse.
            */
            counts={{
              Owed: unpaid ? { n: unpaid, tone: 'degraded' } : undefined,
              Statements: openStatements ? { n: openStatements } : undefined,
              // Only a late check is worth a count in amber: it is somebody's pay stalling.
              Held: notes.data?.held.length ? { n: notes.data.held.length } : undefined,
              'Code checks': checks.data?.counts.late ? { n: checks.data.counts.late, tone: 'degraded' } : checks.data?.counts.waiting ? { n: checks.data.counts.waiting } : undefined,
            }}
          />
        }
      />

      {/*
        The row count and the ledger's age, in the same line every other page
        uses. On this page it is load-bearing rather than polish: an empty Owed
        tab means either nothing is owed or nobody has read the ledger, and this
        is what tells them apart.
      */}
      <div className="shrink-0 px-6 pb-3 md:px-8">
        <RowsLine freshness={tab === 'Statements' ? data.statements_freshness : data.freshness} />
        <div className="mt-1 text-[12px] text-dim">
          {/* Which month every figure below is for, said once in words. */}
          Showing {month ? monthLabel(month) : 'every month'}
          {month ? ` · ${data.sessions.length} of ${all.sessions.length} sessions held` : ` · ${all.sessions.length} sessions held`}
        </div>
      </div>

      {tab === 'Owed' && <Expenses expenses={all.expenses} />}

      {tab === HELD ? (
        notes.status === 'loading' && !notes.data ? (
          <Loading />
        ) : !notes.data ? (
          <LoadFailed error={notes.error} />
        ) : (
          <Held notes={notes.data.notes} held={notes.data.held} reload={() => setNotesTick((n) => n + 1)} />
        )
      ) : tab === CODE_CHECKS ? (
        checks.status === 'loading' && !checks.data ? (
          <Loading />
        ) : !checks.data ? (
          <LoadFailed error={checks.error} />
        ) : (
          <CodeChecks data={checks.data} />
        )
      ) : metrics.error ? (
        <div className="card mx-6 mb-4 px-5 py-4 text-[12.5px] text-failing md:mx-8">Figures unavailable: {metrics.error}</div>
      ) : !metrics.data ? (
        <Loading />
      ) : tab === 'Owed' ? (
        <Owed data={data} m={metrics.data} held={all.sessions.length} showAll={() => setMonth(null)} />
      ) : tab === 'Statements' ? (
        <Statements data={data} m={metrics.data} />
      ) : tab === 'Sessions' ? (
        <Sessions data={data} />
      ) : (
        <Statistics m={metrics.data} />
      )}

    </div>
  );
}
