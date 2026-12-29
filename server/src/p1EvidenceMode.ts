/**
 * P1-EVID-1, the P1 claim guard (29 Dec 2026, Destiny; Jason's ruling in C0ASMPYQLG3 1798559540.137539, spec BHARAG
 * d299d2da, "spec/p1-evidence-mode v1.0"): while the mode is SENSOR_ONLY, P1 text that presents plant vision as live
 * evidence is blocked unless the sentence says "experimental, not P1 claim".
 *
 * The mode is held here, not read from a loop field, so no record edit can switch it: SENSOR_PLUS_VISION needs a future
 * decision line with Jason's name on it, and there is no behaviour for it. Everything here is pure.
 */
export const P1_EVIDENCE = {
  mode: 'SENSOR_ONLY' as const,
  decision_ref: 'https://bayshorizonnetwork.slack.com/archives/C0ASMPYQLG3/p1798559540137539?thread_ts=1797592608.196679',
  label: 'experimental, not P1 claim',
};

const P1_MARK = /\b(?:P1(?:\.0)?|VFARM_P1|Pilot[ -]?1|v-?farm|racks?|farm|grow(?:s|ing)?|plants?|crops?|tomato(?:es)?|greens|leaves|flowers?)\b/i;
const VISION = /\b(?:camera(?![ -]ready)s?|computer vision|plant vision|vision (?:model|check|system|detector)s?|(?:flower|disease|pest) detector|detector results?|plant (?:image|photo|frame)s?)\b/i;
const LIVE = /\b(?:see(?:s|ing)?|watch(?:es|ing)?|monitor(?:s|ed|ing)?|track(?:s|ed|ing)?|detect(?:s|ed|ing)?|spot(?:s|ted|ting)?|catch(?:es|ing)?|caught|check(?:s|ed|ing)?|confirm(?:s|ed|ing)?|verif(?:y|ies|ied|ying)|flag(?:s|ged|ging)?|show(?:s|ed|ing)?|report(?:s|ed|ing)?|identif(?:y|ies|ied)|measur(?:es|ed|ing)|live)\b/i;
/** A sentence that says it is not live evidence: the label, a negation, or a plan. */
const NOT_LIVE = /(?:experimental|\bnot\b|n['’]t\b|\bnever\b|\byet\b|\bwill\b|\bplan(?:s|ned|ning)?\b|\bgoal\b|\baim(?:s|ing)?\b|\buntil\b|\broadmap\b|\bfuture\b|\boffline\b|\bbuilding\b|\bdesigned to\b|\bgoing to\b|\bworking (?:on|towards?)\b|\bno (?:plant |live )?(?:camera|vision)|\bsensors?[ -]only\b|\bon camera\b)/i;

/** The sentences that present plant vision as live evidence, in P1-marked text. Empty when there are none. */
export function visionAsLive(texts: string[]): string[] {
  const all = texts.map((t) => String(t ?? '').replace(/https?:\/\/\S+/gi, ' '));
  if (!all.some((t) => P1_MARK.test(t))) return [];
  return all
    .flatMap((t) => t.split(/(?<=[.!?])\s+|\n+/))
    .filter((s) => VISION.test(s) && LIVE.test(s) && !NOT_LIVE.test(s))
    .map((s) => s.trim().slice(0, 240));
}

export const WHY = `P1 evidence mode is ${P1_EVIDENCE.mode} (P1-EVID-1): no P1 claim may rest on a plant camera or vision check. Take the line out, or mark that sentence "${P1_EVIDENCE.label}".`;
