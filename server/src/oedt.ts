/**
 * `oedt-digest/v1`, the Outside Engine Digest Twin's daily object (26 Dec 2026, Destiny — LOOP-1798306150450-6G8T,
 * contract approved by Jason). Made from the BHA RSS digest as it lands: its bullets and the items it was compiled
 * from. **The flags are keyword rules, not a model**, and say so: hints, never a hard filter (Jason, 26 Dec; SOP
 * 877d1d4b: theme tags and how the flags were made travel with every item). Pure.
 */
import crypto from 'node:crypto';

export const THEMES = ['vfarm_cea', 'autonomous_infra', 'ai_infra_capital', 'builder_patterns'] as const;
export type Theme = (typeof THEMES)[number];
export type Section = 'what_moved' | 'post_idea' | 'question' | 'signal' | 'context';
export const TOP_N = 10;

export interface OedtItem {
  item_id: string;
  title: string;
  link: string;
  source_name: string;
  source_kind: string;
  published_at: string | null;
  section: Section | null;
  tags: string[];
  themes: Theme[];
  has_build_logic: 'y' | 'n';
  is_vfarm_relevant: number;
  summary: string;
  used_by: string[];
}
export interface Oedt {
  schema: 'oedt-digest/v1';
  digest_date: string;
  read_at: string;
  sources_read: number;
  items_read: number;
  top_n: number;
  flags_by: 'keywords';
  items: OedtItem[];
}

/** The contract's feed list, matched on the source's name or address, or the item's own address. */
const FEEDS: Record<Theme, RegExp> = {
  vfarm_cea: /igrownews|igrow news|greenhousegrower|greenhouse grower|agritecture|ucaqbo5iafuxqpjrmyr4ldrq|indooragcenter|indoor farmer|agfundernews/i,
  autonomous_infra: /techcrunch|theverge|the verge|technologyreview|mit technology|wired\.com|^wired|singularityhub|singularity hub|ibm technology|uckwaez|nvidia|uchuiy8|ai news|ucdzfn935/i,
  ai_infra_capital: /cnbc|bloomberg|theblock|the block|exponentialview|exponential view/i,
  builder_patterns: /simonwillison|simon willison|blog\.n8n\.io|n8n blog|langchain/i,
};
const WORDS: Record<Theme, RegExp> = {
  vfarm_cea: /vertical farm|indoor farm|greenhouse|hydroponic|controlled.environment|horticultur|garden|irrigation|\bcea\b|grower/i,
  autonomous_infra: /\bagents?\b|autonom|orchestrat|robot/i,
  ai_infra_capital: /capex|funding|raises?\b|valuation|data cent(er|re)|\bchips?\b|\bipo\b|investor/i,
  builder_patterns: /workflow|automation|pipeline|\bmcp\b|\bapi\b|\bsdk\b|open.source/i,
};
/** The contract's keyword fallback for build logic. */
export const BUILD_WORDS = /\b(agents?|workflows?|automat(e|es|ed|ing|ion)|pipelines?|mcp|apis?|orchestrat\w*)\b/i;

const SECTIONS: Array<[RegExp, Section, string[]]> = [
  [/what moved/i, 'what_moved', ['genie_builder', 'media_twin', 'research_twin', 'self_improvement', 'north_star']],
  [/post ideas/i, 'post_idea', ['media_twin']],
  [/questions for research/i, 'question', ['research_twin', 'self_improvement']],
  [/signals for north/i, 'signal', ['north_star']],
  [/context for genie/i, 'context', ['genie_builder']],
];

interface Bullet { section: Section; readers: string[]; link: string; linkTitle: string; tags: string[]; text: string; order: number }

/** The digest's bullets: section, lane tags, the sentence, and the item it cites. Pure. */
export function bullets(body: string): Bullet[] {
  const out: Bullet[] = [];
  let at: (typeof SECTIONS)[number] | undefined;
  for (const line of body.split('\n')) {
    if (/^##\s/.test(line)) {
      at = SECTIONS.find(([re]) => re.test(line));
      continue;
    }
    const m = /^\s*(?:[-*•]|\d+\.)\s+(.*)$/.exec(line);
    if (!at || !m) continue;
    const link = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)\s*$/.exec(m[1]) ?? /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/.exec(m[1]);
    if (!link) continue;
    const tags: string[] = [];
    let text = m[1];
    for (let t = /^\[([A-Z_]+)\]\s*/.exec(text); t; t = /^\[([A-Z_]+)\]\s*/.exec(text)) {
      tags.push(t[1]);
      text = text.slice(t[0].length);
    }
    out.push({ section: at[1], readers: at[2], link: link[2], linkTitle: link[1], tags, text: text.replace(link[0], '').replace(/\s+/g, ' ').trim(), order: out.length });
  }
  return out;
}

export interface SourceItem { title?: string; url?: string; kind?: string; source?: string; published_at?: string | null }
const bare = (u: string): string => u.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();

export function classify(d: { digest_date: string; body: string; items: SourceItem[]; sources_used: number; items_used: number }, readAt: string): Oedt {
  const cited = bullets(d.body);
  const held = new Map<string, SourceItem>();
  for (const it of d.items) if (it.url) held.set(bare(it.url), it);
  // A link the model mistyped still finds its item by the title it carries.
  const keyOf = (b: Bullet): string => {
    if (held.has(bare(b.link))) return bare(b.link);
    const byTitle = d.items.find((it) => it.url && it.title && it.title === b.linkTitle);
    return byTitle?.url ? bare(byTitle.url) : bare(b.link);
  };
  const mine = new Map<string, Bullet[]>();
  for (const b of cited) mine.set(keyOf(b), [...(mine.get(keyOf(b)) ?? []), b]);

  const make = (key: string, it: SourceItem | undefined, bs: Bullet[]): OedtItem => {
    const link = it?.url || bs[0].link;
    const title = it?.title || bs[0]?.linkTitle || link;
    const source = it?.source || '';
    const said = `${title} ${bs.map((b) => b.text).join(' ')}`;
    const tags = [...new Set(bs.flatMap((b) => b.tags))];
    const themes = THEMES.filter((t) => FEEDS[t].test(source) || FEEDS[t].test(link) || WORDS[t].test(said));
    const farmWords = (said.match(new RegExp(WORDS.vfarm_cea.source, 'gi')) ?? []).length;
    const relevant = tags.includes('VFARM') || FEEDS.vfarm_cea.test(`${source} ${link}`) ? 1 : Math.min(1, farmWords / 3);
    return {
      item_id: crypto.createHash('sha256').update(key).digest('hex').slice(0, 16),
      title,
      link,
      source_name: source,
      source_kind: it?.kind || '',
      published_at: it?.published_at || null,
      section: bs[0]?.section ?? null,
      tags,
      themes,
      has_build_logic: BUILD_WORDS.test(said) ? 'y' : 'n',
      is_vfarm_relevant: Math.round(relevant * 100) / 100,
      summary: (bs[0]?.text || title).slice(0, 240),
      used_by: [...new Set(bs.flatMap((b) => b.readers))],
    };
  };
  const first = [...mine].sort((a, b) => a[1][0].order - b[1][0].order).map(([k, bs]) => make(k, held.get(k), bs));
  const rest = [...held]
    .filter(([k]) => !mine.has(k))
    .map(([k, it]) => make(k, it, []))
    .sort((a, b) => (b.has_build_logic === 'y' ? 1 : 0) + b.is_vfarm_relevant - ((a.has_build_logic === 'y' ? 1 : 0) + a.is_vfarm_relevant));
  return { schema: 'oedt-digest/v1', digest_date: d.digest_date, read_at: readAt, sources_read: d.sources_used, items_read: d.items_used, top_n: TOP_N, flags_by: 'keywords', items: [...first, ...rest] };
}

/** The object as a reader asks for it: filtered, then cut to n, with how many matched. */
export function view(o: Oedt, opts: { theme?: string; build_logic?: boolean; top_n?: number }): Oedt & { matched: number } {
  const n = Math.min(Math.max(Math.floor(opts.top_n ?? TOP_N), 1), 100);
  const items = o.items.filter((i) => (!opts.theme || i.themes.includes(opts.theme as Theme)) && (!opts.build_logic || i.has_build_logic === 'y'));
  return { ...o, top_n: n, matched: items.length, items: items.slice(0, n) };
}
