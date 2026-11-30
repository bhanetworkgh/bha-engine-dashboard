/**
 * Tagged links on every Media Twin post (28 Nov 2026, Destiny — Jason's locked Media Twin v1 order, step 1, in
 * #bha-media-twin 1794945605.309419). Every post linked to plain bhanetwork.org/vfarm, so a signup could not say which
 * post brought it (1 of 6 Early Access leads carried a source). Now each platform's text carries its own link:
 *
 *   https://bhanetwork.org/vfarm?utm_source=<platform>&utm_medium=social&utm_campaign=<MTP id>&utm_content=<format>
 *
 * source = platform, campaign = the draft's MTP id, content = text, image or video, exactly as Jason set them. The
 * website's /vfarm form already sends its utm_* tags with a signup, and the dashboard keeps them on the lead
 * (engine_vfarm_lead_attribution, form_a.utm, utm_campaign), so a lead now names the post it came from.
 *
 * Instagram captions do not make links clickable, so its text is left as written and the tagged link is only stored
 * on the platform (for the bio link); every other platform's text has its vFarm link replaced. A text with no vFarm
 * link gets none added: the link is the CTA the draft chose, and adding words to approved copy is not this code's job.
 * Pure.
 */

export const LINK_BASE = 'https://bhanetwork.org/vfarm';
export const FORMATS = ['text', 'image', 'video'] as const;
export type Format = (typeof FORMATS)[number];

/** Platforms whose text gets the tagged link in place of the plain one. */
export const TAG_IN_TEXT = ['linkedin', 'x', 'facebook'] as const;

/** Any link to the vFarm page, with or without scheme, www, a trailing slash or an earlier query string. */
const VFARM_LINK = /(?:https?:\/\/)?(?:www\.)?bhanetwork\.org\/vfarm\/?(?:\?[^\s)\]>"']*)?(?![\w/-])/gi;

export function taggedLink(platform: string, postId: string, format: Format): string {
  const q = new URLSearchParams({ utm_source: platform, utm_medium: 'social', utm_campaign: postId, utm_content: format });
  return `${LINK_BASE}?${q.toString()}`;
}

/** The format a draft goes out as: what it says, else image when it carries a card, else text. */
export function formatOf(given: unknown, card: Record<string, unknown> | null | undefined): Format {
  const g = String(given ?? '').trim().toLowerCase();
  if ((FORMATS as readonly string[]).includes(g)) return g as Format;
  return card && String(card.headline ?? '').trim() ? 'image' : 'text';
}

/** Replaces every vFarm link in one platform's text with its tagged link. Returns the text and how many it tagged. */
export function tagText(text: string, platform: string, postId: string, format: Format): { text: string; tagged: number; link: string } {
  const link = taggedLink(platform, postId, format);
  if (!(TAG_IN_TEXT as readonly string[]).includes(platform)) return { text, tagged: 0, link };
  let tagged = 0;
  const out = String(text ?? '').replace(VFARM_LINK, () => {
    tagged++;
    return link;
  });
  return { text: out, tagged, link };
}

/** The vFarm links in a text that do not name the given draft (a plain link, or one tagged for another draft). */
export function untaggedLinks(text: string, postId: string): string[] {
  return (String(text ?? '').match(VFARM_LINK) ?? []).filter((l) => campaignOf(l) !== postId);
}

/**
 * A vFarm address written into a platform whose text is never tagged (Instagram), tagged or not (30 Nov 2026, Destiny —
 * Jason's lock in #bha-media-twin 1794945605.309419: "no plain /vfarm CTAs"). A caption link is not clickable, so a reader
 * types the address and lands untagged; the tagged link goes in the bio, and the caption says "link in bio". Approve
 * refuses a caption that still names the page.
 */
export function addressesInCaption(text: string, platform: string): string[] {
  if ((TAG_IN_TEXT as readonly string[]).includes(platform)) return [];
  return String(text ?? '').match(VFARM_LINK) ?? [];
}

/** The MTP id a tagged link carries, or null. */
export function campaignOf(url: string): string | null {
  const m = String(url ?? '').match(/[?&]utm_campaign=(MTP-\d+-[A-Z0-9]{4})/);
  return m ? m[1] : null;
}
