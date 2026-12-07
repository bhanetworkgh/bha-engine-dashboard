/**
 * The Media Twin measurement page (28 Nov 2026, Destiny — Jason's locked v1 order, step 2, #bha-media-twin
 * 1794945605.309419). One row per asset, live, from what is already stored: what it is, how it was made, where it
 * came from, where it points, what it did and what it brought in, with 30-day totals at the top.
 *
 * - An asset is a Media Twin draft and its revisions (one row per revision chain, named by its newest draft), or a
 *   registered v1 asset (engine_media_assets) that no draft has made yet, shown as planned with nothing to count.
 * - What it did: the newest platform reading per draft and platform (engine_media_post_metrics), summed.
 * - What it brought in: Early Access leads whose utm_campaign names a draft in the chain (the tagged links,
 *   mediaLinks.ts). Team test leads (@bhanetwork.org) are left out of every figure. A lead past Interest (stage 2 or
 *   more) has moved toward Pilot 1.
 * - Untagged signups are counted on their own, so the page says how much is still unattributed rather than hiding it.
 *
 * A read and nothing else. Jason's evaluation rule is printed with it: an asset is working only when it brings
 * tagged clicks and tagged signups, and some of those signups move toward Pilot 1.
 */
import { arrivalWords } from './arrivalSource';
import { query } from './pg';

const DAY = 86_400_000;
const TEAM = `email ILIKE '%@bhanetwork.org'`;

interface PostRow {
  post_id: string;
  parent_post_id: string | null;
  run_date: string;
  occasion: string;
  angle: string | null;
  status: string;
  card: Record<string, unknown> | null;
  platforms: Record<string, Record<string, unknown> | undefined>;
  sources: Record<string, unknown> | null;
  drafted_by: string;
  created_at: Date;
}

interface Totals { impressions: number; reach: number; likes: number; comments: number; shares: number; saves: number; clicks: number }
const zero = (): Totals => ({ impressions: 0, reach: 0, likes: 0, comments: 0, shares: 0, saves: 0, clicks: 0 });

/** Groups drafts into revision chains and names each by its newest draft. Pure. */
export function chains(posts: { post_id: string; parent_post_id: string | null; created_at: Date | string }[]): Map<string, string[]> {
  const byId = new Map(posts.map((p) => [p.post_id, p]));
  const rootOf = (id: string): string => {
    const seen = new Set<string>();
    let cur = id;
    while (byId.get(cur)?.parent_post_id && byId.has(byId.get(cur)!.parent_post_id!) && !seen.has(cur)) {
      seen.add(cur);
      cur = byId.get(cur)!.parent_post_id!;
    }
    return cur;
  };
  const groups = new Map<string, string[]>();
  for (const p of posts) {
    const r = rootOf(p.post_id);
    groups.set(r, [...(groups.get(r) ?? []), p.post_id]);
  }
  const out = new Map<string, string[]>();
  for (const ids of groups.values()) {
    const newest = [...ids].sort((a, b) => new Date(byId.get(b)!.created_at).getTime() - new Date(byId.get(a)!.created_at).getTime())[0];
    out.set(newest, ids);
  }
  return out;
}

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));
const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : String((x as Record<string, unknown>)?.id ?? JSON.stringify(x)))) : []);

export async function read(now: Date = new Date()) {
  const [postsR, metricsR, leadsR, assetsR] = await Promise.all([
    query<PostRow>(
      `SELECT post_id, parent_post_id, run_date::text, occasion, angle, status, card, platforms, sources, drafted_by, created_at
         FROM engine_media_posts WHERE test = false ORDER BY created_at DESC`,
    ),
    query<{ post_id: string; platform: string; read_at: Date } & Record<keyof Totals, number | null>>(
      `SELECT DISTINCT ON (post_id, platform) post_id, platform, read_at, impressions, reach, likes, comments, shares, saves, clicks
         FROM engine_media_post_metrics ORDER BY post_id, platform, read_at DESC`,
    ),
    query<{ lead_id: string; buyer_intake_id: string | null; created_at: Date; stage: number; closed_at: Date | null; campaign: string | null; source: string | null; content: string | null; arrival_label: string | null }>(
      `SELECT id::text AS lead_id, form_a->>'buyer_intake_id' AS buyer_intake_id, created_at, stage, closed_at,
              arrival->>'label' AS arrival_label,
              coalesce(nullif(utm_campaign, ''), form_a->'utm'->>'utm_campaign') AS campaign,
              coalesce(nullif(utm_source, ''), form_a->'utm'->>'utm_source') AS source,
              form_a->'utm'->>'utm_content' AS content
         FROM engine_vfarm_leads WHERE NOT (${TEAM}) ORDER BY created_at DESC`,
    ),
    query<{ asset_key: string; set_label: string; title: string; format: string; what: string; made_from: string; offer: string; needs: string | null; registered_at: Date }>(
      `SELECT asset_key, set_label, title, format, what, made_from, offer, needs, registered_at FROM engine_media_assets WHERE retired_at IS NULL ORDER BY set_label, asset_key`,
    ),
  ]);
  const posts = postsR.rows;
  const byId = new Map(posts.map((p) => [p.post_id, p]));
  const metricsBy = new Map<string, typeof metricsR.rows>();
  for (const m of metricsR.rows) metricsBy.set(m.post_id, [...(metricsBy.get(m.post_id) ?? []), m]);
  const leadsBy = new Map<string, typeof leadsR.rows>();
  for (const l of leadsR.rows) if (l.campaign && /^MTP-/.test(l.campaign)) leadsBy.set(l.campaign, [...(leadsBy.get(l.campaign) ?? []), l]);

  const since30 = now.getTime() - 30 * DAY;
  const rows: Record<string, unknown>[] = [];
  const usedAssets = new Set<string>();
  const t30 = { assets_posted: 0, ...zero(), signups_tagged: 0, signups_untagged: 0, toward_pilot_1: 0 };

  for (const [head, ids] of chains(posts)) {
    const p = byId.get(head)!;
    const platforms = Object.entries(p.platforms ?? {});
    const live = ids.flatMap((id) => Object.entries(byId.get(id)!.platforms ?? {}).filter(([, v]) => v?.posted_at).map(([k, v]) => ({ post_id: id, platform: k, posted_at: String(v!.posted_at), posted_url: (v!.posted_url as string) ?? null })));
    const did = zero();
    const perPlatform: Record<string, Totals & { read_at: string | null }> = {};
    for (const id of ids) {
      for (const m of metricsBy.get(id) ?? []) {
        const pp = (perPlatform[m.platform] ??= { ...zero(), read_at: null });
        for (const k of Object.keys(did) as (keyof Totals)[]) {
          did[k] += Number(m[k] ?? 0);
          pp[k] += Number(m[k] ?? 0);
        }
        pp.read_at = iso(m.read_at);
      }
    }
    const leads = ids.flatMap((id) => leadsBy.get(id) ?? []);
    const toward = leads.filter((l) => Number(l.stage) >= 2);
    const assetKey = (p.sources?.asset_key as string | undefined) ?? null;
    if (assetKey) usedAssets.add(assetKey);
    const asset = assetKey ? assetsR.rows.find((a) => a.asset_key === assetKey) : undefined;
    const tagged = platforms.filter(([, v]) => v?.tagged_link);
    const inText = platforms.filter(([, v]) => v?.tagged_link && String(v?.text ?? '').includes(String(v.tagged_link)));
    const firstLive = live.map((x) => x.posted_at).sort()[0] ?? null;
    if (firstLive && new Date(firstLive).getTime() >= since30) t30.assets_posted++;
    if (firstLive && new Date(firstLive).getTime() >= since30) for (const k of Object.keys(did) as (keyof Totals)[]) t30[k] += did[k];
    rows.push({
      asset: head,
      revisions: ids.length,
      registered_asset: asset ? { asset_key: asset.asset_key, set: asset.set_label, title: asset.title } : null,
      what: {
        title: asset?.title ?? (String(p.card?.headline ?? '').replace(/\*/g, '') || p.angle || p.post_id),
        occasion: p.occasion,
        format: (platforms.find(([, v]) => v?.format)?.[1]?.format as string) ?? null,
        platforms: platforms.map(([k]) => k),
        status: p.status,
        run_date: p.run_date,
      },
      how_made: {
        drafted_by: p.drafted_by,
        execution: p.sources?.execution ?? null,
        clip: p.sources?.clip ?? null,
      },
      came_from: { codex: list(p.sources?.codex), loops: list(p.sources?.loops), news: list(p.sources?.news).length },
      points_to: {
        offer: asset?.offer ?? 'vFarm Early Access',
        tagged_platforms: tagged.map(([k]) => k),
        tagged_in_text: inText.map(([k]) => k),
        untagged: tagged.length ? null : 'Drafted before tagged links (28 Nov 2026): its link was plain bhanetwork.org/vfarm, so no signup can name it.',
      },
      did: { ...did, read: Object.keys(perPlatform).length > 0, per_platform: perPlatform, live },
      brought_in: {
        signups: leads.length,
        toward_pilot_1: toward.length,
        leads: leads.map((l) => ({ buyer_intake_id: l.buyer_intake_id, created_at: iso(l.created_at), stage: Number(l.stage), source: l.source, closed: Boolean(l.closed_at) })),
      },
      working: leads.length > 0 && did.clicks > 0 && toward.length > 0,
      first_live_at: firstLive,
    });
  }

  for (const a of assetsR.rows) {
    if (usedAssets.has(a.asset_key)) continue;
    rows.push({
      asset: a.asset_key,
      revisions: 0,
      registered_asset: { asset_key: a.asset_key, set: a.set_label, title: a.title },
      what: { title: a.title, occasion: 'v1 asset', format: a.format, platforms: [], status: 'planned', run_date: null, description: a.what },
      how_made: { made_from: a.made_from, needs: a.needs },
      came_from: { codex: [], loops: [], news: 0 },
      points_to: { offer: a.offer, tagged_platforms: [], tagged_in_text: [], untagged: 'Planned: its tagged links are made when the Media Twin drafts it with this asset_key.' },
      did: { ...zero(), read: false, per_platform: {}, live: [] },
      brought_in: { signups: 0, toward_pilot_1: 0, leads: [] },
      working: false,
      first_live_at: null,
    });
  }

  const recent = leadsR.rows.filter((l) => new Date(l.created_at).getTime() >= since30);
  t30.signups_tagged = recent.filter((l) => l.campaign && /^MTP-/.test(l.campaign)).length;
  // 7 Dec 2026 (Jason's weekend cadence and early-subscriber drip, #bha-media-twin 1796568064.544609): a signup whose
  // campaign is a named one (early_vfarm_space_drip, any other non-MTP campaign) is counted under its campaign, never as
  // untagged and never credited to a post.
  const named = new Map<string, { signups: number; toward_pilot_1: number }>();
  for (const l of leadsR.rows) {
    if (!l.campaign || /^MTP-/.test(l.campaign)) continue;
    const n = named.get(l.campaign) ?? { signups: 0, toward_pilot_1: 0 };
    n.signups++;
    if (Number(l.stage) >= 2) n.toward_pilot_1++;
    named.set(l.campaign, n);
  }
  t30.signups_untagged = recent.filter((l) => !l.campaign).length;
  const signupsNamed30 = recent.filter((l) => l.campaign && !/^MTP-/.test(l.campaign)).length;
  t30.toward_pilot_1 = recent.filter((l) => l.campaign && /^MTP-/.test(l.campaign) && Number(l.stage) >= 2).length;
  // 30 Nov 2026: untagged signups split by where the browser said they arrived from (arrivalSource.ts).
  const bySource = new Map<string, number>();
  for (const l of recent) {
    if (l.campaign) continue;
    const label = l.arrival_label || 'not_recorded';
    bySource.set(label, (bySource.get(label) ?? 0) + 1);
  }
  const untaggedBySource = [...bySource.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([label, signups]) => ({ label, words: arrivalWords(label), signups }));

  rows.sort((a, b) => String(b.first_live_at ?? (b.what as Record<string, unknown>).run_date ?? '').localeCompare(String(a.first_live_at ?? (a.what as Record<string, unknown>).run_date ?? '')));
  const tagStart = posts.filter((p) => Object.values(p.platforms ?? {}).some((v) => v?.tagged_link)).map((p) => iso(p.created_at)!).sort()[0] ?? null;
  return {
    schema: 'media.measure.v1',
    read_at: now.toISOString(),
    window_days: 30,
    totals_30d: t30,
    untagged_by_source: untaggedBySource,
    signups_named_campaign_30d: signupsNamed30,
    weekend_cadence: (() => {
      const wk = rows.filter((r) => (r.what as Record<string, unknown>).occasion === 'weekend');
      const bi = (r: Record<string, unknown>) => r.brought_in as { signups: number; toward_pilot_1: number };
      return {
        drafts: wk.length,
        live: wk.filter((r) => ((r.did as { live: unknown[] }).live ?? []).length > 0).length,
        signups: wk.reduce((n, r) => n + bi(r).signups, 0),
        toward_pilot_1: wk.reduce((n, r) => n + bi(r).toward_pilot_1, 0),
        how: 'Weekend posts are drafts with occasion weekend: utm_medium=weekend_social, utm_content=sat|sun_YYYYMMDD_<asset>, campaign the draft id, so each post is still credited on its own row.',
      };
    })(),
    named_campaigns: [...named.entries()].map(([campaign, n]) => ({ campaign, ...n })).sort((a, b) => b.signups - a.signups || a.campaign.localeCompare(b.campaign)),
    tagged_links_since: tagStart,
    registered_assets: assetsR.rows.map((a) => ({ asset_key: a.asset_key, set: a.set_label, title: a.title, format: a.format, made: usedAssets.has(a.asset_key), needs: a.needs })),
    rows,
    rules: [
      'Tagged link per platform: utm_source = platform, utm_campaign = the draft\'s MTP id, utm_content = text, image or video. Instagram keeps the link out of the caption (it is not clickable there) and stores it for the bio.',
      'An asset is working only when it brings tagged clicks and tagged signups, and some of those signups move toward Pilot 1 (past Interest).',
      'Team test leads (@bhanetwork.org) are left out of every figure. A signup with no campaign at all is counted as untagged; one with a named campaign that is not a draft (the early-subscriber email drip, early_vfarm_space_drip) is counted under that campaign. Neither is ever given to a post.',
      'An untagged signup is split by where the browser said the visitor arrived from (search, social on a plain link, another site, direct). That is a fact about the visit and never credits a post; signups from before 30 Nov 2026 read not recorded.',
      'Clicks, impressions and the rest are the newest platform reading per draft and platform. An asset with no reading says not read, never nought.',
    ],
  };
}
