/**
 * The first real tagged buyer, made visible (9 Dec 2026, Destiny — Jason in C0AFPJ5S1C1 1794334139.739009: the RAEI
 * supporting build, v0). Watch DW-1796531742682-QI6J, loop LOOP-1796531433685-RAEI, Codex record
 * CODEX-20261206-mediatwin-first-real-buyer-live-natural.
 *
 * One read, so nobody checks by hand: every Media Twin post with which platforms carry a tagged /vfarm link and which
 * went live untagged, the counts, every non-team signup with or without a campaign tag, and the seven-field checklist
 * the watch closes on, filled from the records for any non-team signup that named a draft. Read only: it never closes
 * the watch, writes the Codex record or decides that a signup qualifies; a person does, with this in hand.
 *
 * Built on mediaMeasure.read() (the Measurement tab's own read), so the two can never count a post differently.
 * `build` is pure and is what the test pins.
 */
import { query } from './pg';
import * as mediaMeasure from './mediaMeasure';

export const WATCH_ID = 'DW-1796531742682-QI6J';
export const LOOP_ID = 'LOOP-1796531433685-RAEI';
export const CODEX_ID = 'CODEX-20261206-mediatwin-first-real-buyer-live-natural';
/** n8n's vFarm Early Access — Website Intake, the run that takes a website signup into Form A. */
export const INTAKE_WORKFLOW_ID = 'xxME1VLRkPdlLpaV';
const DASH = process.env.PUBLIC_DASHBOARD_URL || 'https://dashboard.bhanetwork.org';
const MEASUREMENT_URL = `${DASH}/media-twin`;
const TEAM = `email ILIKE '%@bhanetwork.org'`;

/** The seven items the watch closes on, in the watch's own order (Jason, 6 Dec; the watch's next step). */
export const FIELDS = [
  { key: 'asset', label: 'Media Twin asset id and platform', from: 'the lead\'s utm_campaign (the MTP id) and utm_source (the platform)' },
  { key: 'tagged_url', label: 'The exact tagged URL', from: 'the tagged_link stored on that draft\'s platform' },
  { key: 'intake_execution', label: 'The intake execution id', from: `the run of vFarm Early Access — Website Intake (${INTAKE_WORKFLOW_ID}) that took the signup` },
  { key: 'lead_id', label: 'The lead id on the dashboard', from: 'the lead\'s buyer_intake_id' },
  { key: 'attribution_label', label: 'The attribution label as recorded', from: 'the lead\'s arrival label (tagged:<source> for a tagged link)' },
  { key: 'measurement_link', label: 'The Measurement page link showing the lead against the asset row', from: 'the Media Twin page, Measurement tab' },
  { key: 'pilot_1_state', label: 'The Pilot 1 progress state for that lead', from: 'the lead\'s stage (past Interest is stage 2 or more)' },
] as const;

type Row = Record<string, unknown>;
export interface Lead { buyer_intake_id: string | null; created_at: string; stage: number; closed: boolean; campaign: string | null; source: string | null; content: string | null; arrival_label: string | null }
export interface Run { execution_id: string; started_at: string; status: string }
export interface Watch { watch_id: string; status: string; owner: string | null; snoozed_until: string | null }

const STAGES: Record<number, string> = { 1: 'Interest', 2: 'Site specification', 3: 'Proposal', 4: 'Agreement and deposit', 5: 'Customer' };

/** Pure: the posts, the counts, the signups and the checklist, from the Measurement read, the leads and the intake runs. */
export function build(measure: { rows: Row[] }, leads: Lead[], runs: Run[], watch: Watch | null, opts: { offset?: number; limit?: number } = {}) {
  const posts = measure.rows
    .filter((r) => Number(r.revisions) > 0)
    .map((r) => {
      const what = r.what as Row;
      const to = r.points_to as { tagged_platforms: string[]; tagged_in_text: string[] };
      const live = ((r.did as Row).live as { post_id: string; platform: string; posted_url: string | null }[]) ?? [];
      const platforms = (what.platforms as string[]) ?? [];
      const liveP = [...new Set(live.map((l) => l.platform))];
      return {
        post_id: String(r.asset),
        title: String(what.title ?? ''),
        status: String(what.status ?? ''),
        platforms,
        tagged: to.tagged_platforms,
        untagged: platforms.filter((p) => !to.tagged_platforms.includes(p)),
        live: live.map((l) => ({ platform: l.platform, url: l.posted_url, tagged: to.tagged_platforms.includes(l.platform) })),
        live_untagged: liveP.filter((p) => !to.tagged_platforms.includes(p)),
        signups: Number((r.brought_in as Row).signups ?? 0),
      };
    });
  const nonTeam = leads;
  const tagged = nonTeam.filter((l) => l.campaign && /^MTP-/.test(l.campaign));
  const counts = {
    posts: posts.length,
    posts_with_tagged_link: posts.filter((p) => p.tagged.length > 0).length,
    posts_live: posts.filter((p) => p.live.length > 0).length,
    posts_live_tagged: posts.filter((p) => p.live.some((l) => l.tagged)).length,
    posts_live_untagged: posts.filter((p) => p.live_untagged.length > 0).length,
    posts_waiting_untagged: posts.filter((p) => !p.live.length && p.untagged.length > 0 && p.status !== 'superseded').length,
    signups_non_team: nonTeam.length,
    signups_tagged_by_a_post: tagged.length,
    signups_named_campaign: nonTeam.filter((l) => l.campaign && !/^MTP-/.test(l.campaign)).length,
    signups_no_campaign: nonTeam.filter((l) => !l.campaign).length,
  };
  const byPost = new Map(measure.rows.map((r) => [String(r.asset), r]));
  // A revision chain is keyed on its newest draft; the Measurement read already credits each lead to its chain.
  const chainOf = (buyer: string | null) => measure.rows.find((r) => (((r.brought_in as Row).leads as { buyer_intake_id: string | null }[] | undefined) ?? []).some((x) => x.buyer_intake_id === buyer));
  const candidates = tagged.map((l) => {
    const chain = byPost.get(l.campaign!) ?? chainOf(l.buyer_intake_id);
    const tl = chain ? (((chain as Row).points_to as Row) ?? {}) : {};
    const near = runs.filter((r) => Math.abs(new Date(r.started_at).getTime() - new Date(l.created_at).getTime()) <= 10 * 60_000);
    const moved = Number(l.stage) >= 2;
    const filled = {
      asset: `${l.campaign} on ${l.source ?? 'a platform the link did not name'}`,
      tagged_url: (tl.tagged_platforms as string[] | undefined)?.length ? `stored on ${l.campaign} (${l.source ?? '?'}); read it with read_media_posts` : null,
      intake_execution: near.length === 1 ? near[0].execution_id : null,
      lead_id: l.buyer_intake_id,
      attribution_label: l.arrival_label,
      measurement_link: MEASUREMENT_URL,
      pilot_1_state: `Stage ${l.stage}, ${STAGES[Number(l.stage)] ?? 'unknown'}${l.closed ? ' (closed)' : ''}`,
    };
    const missing = FIELDS.filter((f) => !filled[f.key]).map((f) => f.label);
    return {
      lead_id: l.buyer_intake_id,
      signed_up_at: l.created_at,
      campaign: l.campaign,
      moved_past_interest: moved,
      fields: filled,
      intake_runs_near: near.map((r) => r.execution_id),
      missing,
      meets_bar_on_record: moved && missing.length === 0,
      note: moved
        ? 'Every field the records can give is filled. A person confirms it is a real buyer, puts the seven on the Codex record as live_natural, and closes the watch.'
        : 'Tagged and real, but still at Interest: the watch also needs it to move along the Pilot 1 path.',
    };
  });
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  const limit = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 25)));
  const page = posts.slice(offset, offset + limit);
  return {
    watch: watch ?? { watch_id: WATCH_ID, status: 'not found', owner: null, snoozed_until: null },
    loop_id: LOOP_ID,
    codex_id: CODEX_ID,
    counts,
    candidates,
    first_tagged_buyer: candidates.find((c) => c.meets_bar_on_record) ?? null,
    posts: page,
    posts_page: { total: posts.length, offset, returned: page.length, next_offset: offset + page.length < posts.length ? offset + page.length : null },
    checklist: FIELDS,
    summary: `${counts.posts_with_tagged_link} of ${counts.posts} Media Twin posts carry a tagged /vfarm link; ${counts.posts_live_untagged} went live on a platform with no tagged link. ${counts.signups_tagged_by_a_post} of ${counts.signups_non_team} non-team signups came through a tagged post link${candidates.some((c) => c.meets_bar_on_record) ? '; one meets the bar on record and waits for a person to confirm it' : ', so the watch is still waiting on a real event'}.`,
    rules: [
      'Read only. It closes nothing and writes no Codex record; a person confirms a real buyer and records the seven fields.',
      'Team test leads (@bhanetwork.org) are left out of every figure, as on the Measurement page.',
      'A signup counts as tagged by a post only when its utm_campaign is a draft id (MTP-…); a named campaign (the email drip) is counted apart and never credited to a post.',
      'The intake execution is filled only when exactly one Website Intake run started within 10 minutes of the signup; otherwise the runs near it are listed for a person to pick.',
    ],
  };
}

export async function read(opts: { offset?: number; limit?: number } = {}) {
  const [measure, leadsR, runsR, watchR] = await Promise.all([
    mediaMeasure.read(),
    query<Row>(
      `SELECT form_a->>'buyer_intake_id' AS buyer_intake_id, created_at, stage, closed_at IS NOT NULL AS closed,
              arrival->>'label' AS arrival_label,
              coalesce(nullif(utm_campaign, ''), form_a->'utm'->>'utm_campaign') AS campaign,
              coalesce(nullif(utm_source, ''), form_a->'utm'->>'utm_source') AS source,
              form_a->'utm'->>'utm_content' AS content
         FROM engine_vfarm_leads WHERE NOT (${TEAM}) ORDER BY created_at DESC`,
    ),
    query<Row>(`SELECT execution_id::text AS execution_id, started_at, status FROM engine_execution_runs WHERE workflow_id = $1 ORDER BY started_at DESC LIMIT 500`, [INTAKE_WORKFLOW_ID]).catch(() => ({ rows: [] as Row[] })),
    query<Row>(`SELECT watch_id, status, owner_user_id, snoozed_until FROM engine_decision_watches WHERE watch_id = $1`, [WATCH_ID]),
  ]);
  const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : String(d));
  const leads: Lead[] = leadsR.rows.map((l) => ({ buyer_intake_id: (l.buyer_intake_id as string) ?? null, created_at: iso(l.created_at), stage: Number(l.stage), closed: Boolean(l.closed), campaign: (l.campaign as string) ?? null, source: (l.source as string) ?? null, content: (l.content as string) ?? null, arrival_label: (l.arrival_label as string) ?? null }));
  const runs: Run[] = runsR.rows.map((r) => ({ execution_id: String(r.execution_id), started_at: iso(r.started_at), status: String(r.status) }));
  const w = watchR.rows[0];
  const watch: Watch | null = w ? { watch_id: String(w.watch_id), status: String(w.status), owner: (w.owner_user_id as string) ?? null, snoozed_until: w.snoozed_until ? iso(w.snoozed_until) : null } : null;
  return { ok: true, schema: 'raei.first_buyer.v0', read_at: new Date().toISOString(), ...build(measure as unknown as { rows: Row[] }, leads, runs, watch, opts) };
}
