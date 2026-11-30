/**
 * Where a website signup arrived from, as one label (30 Nov 2026, Destiny: "we should probably add
 * a label to website signups"). Pure.
 *
 * The /vfarm form sends `arrival` beside its utm tags: the referring site's host name as the
 * browser reported it on the visitor's first page, the kind of referrer, and that first page.
 * A tagged link always wins, because it names the post. Without one the label says only what the
 * browser told us, never a guess:
 *
 *   tagged:<utm_source>   the link carried utm tags (a Media Twin link names its draft there)
 *   search:<engine>       google, bing, duckduckgo, yahoo, ecosia, brave, yandex, baidu
 *   social:<network>      linkedin, x, facebook, instagram, tiktok, youtube, reddit, threads, whatsapp, telegram
 *   referral:<host>       any other site
 *   direct                the browser sent no referrer: typed in, a bookmark, or an app that hides it
 *   same_site             a full reload from another of our own pages, so the outside source is lost
 *   not_recorded          the site sent no arrival at all (a build from before 30 Nov 2026)
 */

export type ArrivalKind = 'external' | 'none' | 'same_site';
export interface Arrival { referrer: string; referrer_kind: ArrivalKind; landing_page: string | null }

const SEARCH: Array<[RegExp, string]> = [
  [/(^|\.)google\.[a-z.]+$/, 'google'],
  [/(^|\.)bing\.com$/, 'bing'],
  [/(^|\.)duckduckgo\.com$/, 'duckduckgo'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'yahoo'],
  [/(^|\.)ecosia\.org$/, 'ecosia'],
  [/(^|\.)search\.brave\.com$/, 'brave'],
  [/(^|\.)yandex\.[a-z.]+$/, 'yandex'],
  [/(^|\.)baidu\.com$/, 'baidu'],
];

const SOCIAL: Array<[RegExp, string]> = [
  [/(^|\.)(linkedin\.com|lnkd\.in)$|^com\.linkedin\.android$/, 'linkedin'],
  [/(^|\.)(x\.com|twitter\.com|t\.co)$/, 'x'],
  [/(^|\.)(facebook\.com|fb\.me|fb\.com)$|^com\.facebook\.katana$/, 'facebook'],
  [/(^|\.)instagram\.com$|^com\.instagram\.android$/, 'instagram'],
  [/(^|\.)tiktok\.com$|^com\.zhiliaoapp\.musically$/, 'tiktok'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'],
  [/(^|\.)reddit\.com$/, 'reddit'],
  [/(^|\.)threads\.net$/, 'threads'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, 'whatsapp'],
  [/(^|\.)(telegram\.org|t\.me)$/, 'telegram'],
];

const KINDS: readonly string[] = ['external', 'none', 'same_site'];
const MAX = 200;

/** The arrival as the form sent it, cleaned; null when the site sent none. */
export function readArrival(raw: unknown): Arrival | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const kind = typeof r.referrer_kind === 'string' && KINDS.includes(r.referrer_kind) ? (r.referrer_kind as ArrivalKind) : null;
  if (!kind) return null;
  const host = typeof r.referrer === 'string' ? r.referrer.trim().toLowerCase().replace(/[^a-z0-9.\-]/g, '').slice(0, MAX) : '';
  const page = typeof r.landing_page === 'string' && r.landing_page.trim() ? r.landing_page.trim().slice(0, MAX) : null;
  if (kind === 'external' && !host) return { referrer: '', referrer_kind: 'none', landing_page: page };
  return { referrer: kind === 'external' ? host : '', referrer_kind: kind, landing_page: page };
}

/** One label for a signup, from its utm tags and its arrival. */
export function arrivalLabel(utm: Record<string, string> | null | undefined, arrival: Arrival | null): string {
  const src = utm?.utm_source?.trim();
  if (src) return `tagged:${src.toLowerCase().slice(0, 60)}`;
  if (!arrival) return 'not_recorded';
  if (arrival.referrer_kind === 'none') return 'direct';
  if (arrival.referrer_kind === 'same_site') return 'same_site';
  const host = arrival.referrer.replace(/^www\./, '');
  for (const [re, name] of SEARCH) if (re.test(host)) return `search:${name}`;
  for (const [re, name] of SOCIAL) if (re.test(host)) return `social:${name}`;
  return `referral:${host}`;
}

/** The label in plain words, for the page and for agents. */
export function arrivalWords(label: string): string {
  if (label === 'direct') return 'Came straight to the site (typed in, a bookmark, or an app that hides where it came from)';
  if (label === 'same_site') return 'Reloaded from another of our pages, so the outside source is not known';
  if (label === 'not_recorded') return 'Not recorded (signed up before arrival labels existed)';
  const [kind, rest] = [label.slice(0, label.indexOf(':')), label.slice(label.indexOf(':') + 1)];
  if (kind === 'tagged') return `Tagged link (${rest})`;
  if (kind === 'search') return `Search (${rest})`;
  if (kind === 'social') return `Social, plain link (${rest})`;
  if (kind === 'referral') return `Another website (${rest})`;
  return label;
}
