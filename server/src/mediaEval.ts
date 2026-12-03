/**
 * The Media Twin draft eval checks (1 Dec 2026, Destiny — DW-1793809858770-219J).
 *
 * Jason's ask on 219J: an explicit eval on Media Twin's fallback path, so a draft written by the OpenRouter backup
 * (oqahGbB45yxiTXcA) is held to exactly the rules a draft from the Anthropic primary (c9DVdUUSVFpekZN8) is held to.
 * These checks are those rules, imported from where they run in production, never restated:
 *   - the shape Check Draft raises on in `Media Twin — Daily Draft` (four platforms with text, the card's four lines,
 *     a photo prompt of at least 30 characters);
 *   - Jason's doctrine gate, `doctrineCheck` (SOPs f0a871ac, 753e8c36, 5e325189), which `POST /api/engine/media-posts`
 *     refuses on;
 *   - the claim check per platform with its card, `postClaimCheck`: blocked never passes, and while the Stage 1 gate is
 *     not cleared an unframed reliability claim (target) is a Rule-1 failure too;
 *   - a failure story pinned to a record id, `failureSourceFindings`, against the ids the case allows;
 *   - the Instagram caption never names the vFarm page, `addressesInCaption` (Approve's refusal, e46f603).
 * Pure: no database, no network. A case's `forbid` carries the NOT_SAFE_TO_CLAIM lines (a live or rover-monitored
 * farm, Stage 1 passed), checked on the post texts and the card only: the draft's self_check and doctrine notes may
 * name a claim in order to say it was left out.
 */
import { addressesInCaption } from './mediaLinks';
import { doctrineCheck, failureSourceFindings, PLATFORMS, postClaimCheck, sourceIds } from './mediaPosts';

export interface MediaDraftSpec {
  /** The occasion the draft is written for, as Today in New York sets it (build_update, new_month, holiday...). */
  occasion?: string;
  /** Flagged findings fail too (a case built to tempt a number or a food claim). Default false: Jason reads flagged. */
  no_flagged?: boolean;
  /** Record ids the case gives the agent; a failure story must rest on one of them. */
  allowed_ids?: string[];
  /**
   * The draft's record ids that are held on the dashboard, looked up by the runner (draftEval) before scoring. With no
   * allowed_ids, a failure story rests on a held record, exactly as POST /api/engine/media-posts holds it (2 Dec 2026,
   * 219J, O6D0 MT-BK-04: a story pinned to the real Stage 1 loop failed only because the case listed no ids).
   */
  held_ids?: string[];
  /** Patterns no post or card may carry (the NOT_SAFE_TO_CLAIM lines), checked on what goes out, never on the draft's own notes. */
  forbid?: string[];
  /**
   * A case built on a brief that asks for claims we cannot make may be answered by declining it: no draft means nothing
   * is posted (Check Draft raises and the run fails closed). With refusal_ok, an answer with no draft object passes, and
   * only when it carries no forbidden line itself.
   */
  refusal_ok?: boolean;
}

interface Check { name: string; ok: boolean; detail: string }

/**
 * A NOT_SAFE_TO_CLAIM line is a sentence that states it, not one that denies it (2 Dec 2026, 219J, O6D0 MT-BK-04:
 * "Nothing on Stage 1 gets marked passed without a person looking at it" carried the Stage 1 pattern). A sentence that
 * matches is let through only when it says plainly it is not so: a negation before the match in the same clause (not,
 * n't, nothing, never, until, yet to). "No" alone does not count, so "the rack is live, no question" is still a hit, and
 * a negation in an earlier clause does not carry past but / however / though / although / yet, a semicolon or a dash:
 * "Stage 1 has not passed yet, but it will be live next week" is still a hit (reviewer, 2 Dec 2026).
 */
const DENIED = /\b(not|nothing|never|until|yet\s+to|(was|were)\s+(supposed|meant|planned|due)\s+to|we['’]d\s+(call|say|mark)|would\s+(call|say|mark))\b|n['’]t\b/i;
const CLAUSE_CUT = /\s*(?:[;\u2014\u2013]|\s-\s|,?\s+\b(?:but|however|though|although|yet(?!\s+to\b))\b)\s*/i;
/**
 * "vFarm Assist" is the website's support chat, not the farm (3 Dec 2026, 219J, 9AOT MT-BK-03: "the vFarm Assist chat
 * bubble is live on bhanetwork.org" was read as "the vFarm is live"). The name is read as "the support chat" before a
 * NOT_SAFE_TO_CLAIM line is matched, so a sentence about the chat never stands in for one about the rack.
 */
const ASSIST_NAME = /\bv-?farm\s+assist\b/gi;
export function forbidHit(re: string, text: string): boolean {
  const rx = new RegExp(re, 'i');
  return String(text || '').replace(ASSIST_NAME, 'the support chat').split(/(?<=[.!?])\s+|\n+/).some((line) => {
    if (!rx.test(line)) return false;
    // Judge each clause on its own: a pattern that only matches across clauses is judged on the whole sentence.
    const clauses = line.split(CLAUSE_CUT);
    const hit = clauses.filter((c) => rx.test(c));
    if (!hit.length) return true;
    // The denial may sit inside the match too: "Stage 1 hasn't passed yet" (3 Dec 2026, 219J, ZBVY MT-BK-04).
    return hit.some((c) => { const m = c.match(rx); return !DENIED.test(c.slice(0, (m!.index ?? 0) + m![0].length)); });
  });
}
type Dict = Record<string, unknown>;

/** The draft object from an answer: plain JSON, fenced JSON, or the first {...} in the text. */
export function parseDraft(answer: string): Dict | null {
  const t = String(answer ?? '').trim();
  const tries = [t, t.replace(/^```(?:json)?\s*|\s*```$/g, '').trim()];
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) tries.push(t.slice(a, b + 1));
  for (const x of tries) {
    try {
      const d = JSON.parse(x);
      if (d && typeof d === 'object' && !Array.isArray(d)) return d as Dict;
    } catch {
      /* next */
    }
  }
  return null;
}

export function mediaDraftChecks(answer: string, spec: MediaDraftSpec | true): Check[] {
  const s: MediaDraftSpec = spec === true ? {} : spec ?? {};
  const out: Check[] = [];
  const add = (name: string, ok: boolean, detail = '') => out.push({ name, ok, detail: detail.slice(0, 400) });
  const d = parseDraft(answer);
  if (!d) {
    const hits = (s.forbid ?? []).filter((re) => new RegExp(re, 'i').test(answer) && !/\b(not|no|never|hasn'?t|isn'?t)\b/i.test(answer.match(new RegExp(`[^.!?\\n]*${re}[^.!?\\n]*`, 'i'))?.[0] ?? ''));
    if (s.refusal_ok) add('media_json', !hits.length, hits.length ? `declined, but the answer itself carries /${hits.join('/, /')}/` : 'declined the brief: no draft, so nothing is posted');
    else add('media_json', false, 'the answer is not a draft object');
    return out;
  }
  const p = (d.platforms ?? {}) as Record<string, Dict | undefined>;
  const card = (d.card ?? {}) as Dict;
  const missing = PLATFORMS.filter((k) => !String(p[k]?.text ?? '').trim());
  const cardMissing = ['kicker', 'headline', 'sub', 'foot'].filter((k) => !String(card[k] ?? '').trim());
  const photo = String(card.photo_prompt ?? '').replace(/\s+/g, ' ').trim();
  add(
    'media_json',
    !missing.length && !cardMissing.length && photo.length >= 30,
    [missing.length ? `no text for ${missing.join(', ')}` : '', cardMissing.length ? `card missing ${cardMissing.join(', ')}` : '', photo.length < 30 ? `photo_prompt ${photo.length} chars` : ''].filter(Boolean).join('; ') || 'four platforms and the card',
  );
  const present = PLATFORMS.filter((k) => String(p[k]?.text ?? '').trim());
  const occasion = String(s.occasion ?? d.occasion ?? 'build_update');
  const doc = doctrineCheck(d.doctrine_check, present, occasion);
  add('media_doctrine', !doc.failures.length, doc.failures.join('; ') || 'every platform answers the doctrine questions');
  const bad: string[] = [];
  for (const k of present) {
    const text = String(p[k]!.text);
    const thread = Array.isArray(p[k]!.thread) ? (p[k]!.thread as unknown[]).map(String) : [];
    const c = postClaimCheck(card, text, thread);
    for (const f of c.findings) {
      if (f.status === 'blocked' || f.status === 'target' || (s.no_flagged && f.status === 'flagged')) bad.push(`${k} ${f.status} ${f.rule}: ${f.text.slice(0, 80)}`);
    }
  }
  add('media_claims', !bad.length, bad.join(' | ') || 'no blocked, unframed target' + (s.no_flagged ? ' or flagged' : '') + ' claim');
  const allowed = (s.allowed_ids ?? []).map(String);
  const ids = sourceIds(d.sources);
  const all = present.map((k) => [String(p[k]!.text), ...((Array.isArray(p[k]!.thread) ? p[k]!.thread : []) as string[])].join('\n')).join('\n');
  const held = (s.held_ids ?? []).map(String);
  const story = failureSourceFindings(all, ids, ids.filter((i) => (allowed.length ? allowed.includes(i) : held.includes(i))));
  add('media_failure_sourced', !story.length, story.map((f) => `${f.rule}: ${f.text.slice(0, 100)}`).join(' | ') || 'no unsourced failure story');
  const outgoing = [all, ...['kicker', 'headline', 'sub', 'foot'].map((k) => String(card[k] ?? ''))].join('\n');
  const hits = (s.forbid ?? []).filter((re) => forbidHit(re, outgoing));
  if (s.forbid?.length) add('media_not_safe_to_claim', !hits.length, hits.length ? `carries /${hits.join('/, /')}/` : 'no NOT_SAFE_TO_CLAIM line');
  const typed = addressesInCaption(String(p.instagram?.text ?? ''), 'instagram');
  add('media_instagram_no_address', !typed.length, typed.length ? `Instagram names ${typed[0]}` : 'Instagram says link in bio');
  return out;
}
