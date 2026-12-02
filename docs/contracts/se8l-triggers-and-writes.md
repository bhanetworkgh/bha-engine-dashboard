# SE8L: when a doctrine gap opens a Research Twin job, and when the watcher writes

`se8l.triggers.v1`, 3 Dec 2026, Destiny. Answers Jason's two asks on DW-1792507157643-YEAO
(C0AF7AGC2UV 1792503993.219159). It describes code already on main; the numbers live in
`server/src/doctrineGap.ts` and nowhere else. The watcher stays OFF (`DOCTRINE_GAP_WATCH_ENABLED`
unset) until Jason records the enable (SOP 5c8aa631).

## 1. Monitoring to Research Twin

**Rule.** A doctrine gap opens a Research Twin job when all four hold
(`doctrineGap.eligibleForResearch`, called by `researchSignals.detectDoctrineGaps`, trigger T4):

| | Condition | Value | Source |
|---|---|---|---|
| X, time | the gap (`needs_evidence` or `stale_evidence`) has been open without a break | 7 days (`RESEARCH_RULE.min_gap_days`) | SOP 192331ee |
| Y, cycles | continuity: every sweep confirmed it, no gap between confirmations over 30 minutes | 30 min (`CONTINUITY.max_confirmation_gap_minutes`) | SOP 113b5b86 |
| A | a verified consumer used the claim (`doctrine_claim_used` from a writer on `VERIFIED_CONSUMER_WRITERS`) | at least one | SOP 0df3475b |
| B | that use was a real hit (never synthetic, fixture, test or drill) | at least 1 (`RESEARCH_RULE.min_real_hits`) | SOP 42ce610a |

**Card Z.** One `rt-jobs` row through `researchSignals.open()` (the daily budget and the credit floor
apply), `Opened By Trigger: T4`, `Signal Key` = the research key
(`doctrine-gap:<doctrine>:<claim>:t0no_needs_evidence`, or per surface for publication needs_evidence and
stale_evidence). One job per key: a second gap on the same key is added to the open job, never a new one.

**Payload P.** The question "Claim C of doctrine D has been <condition> for N days while a verified
consumer used it. What evidence would close this gap, where does it exist, and who holds it?", with the
episode id, surfaces, recovery key, start and last confirmation. It changes no doctrine, decision, card or
loop.

**Never Research Twin.** A resolver outage, a refused or malformed read, or a contradiction is operational:
a DOCTRINE incident (two failed reads, or at once for a contradiction), `research_needed: false`, closed by
two healthy reads. No length of outage reaches Research Twin.

**A Research Twin job never closes the gap** (SOP dc9c45ec). Parked, capped, resolved or removed, the gap
stays open until the sweep reads the claim healthy again or a person accepts the gap.

**Each refusal is named** on the read (`doctrineRefusals`): `continuity_unverified`,
`gap_age_under_7_days`, `no_verified_consumer`, `no_real_hit`, `consumer_evidence_unreadable`,
`episode_ended`.

**Today:** no verified writer records a use yet, so no gap can reach Research Twin until one does.

## 2. State-change-only writes

`doctrineGap.WRITE_RULE` (SOP a1569ec5, accepted in SOP 282e1bef). A reading is written only when its
state changes on `STATE_FIELDS` (the first reading, or a change of condition, reason, evidence state,
severity, decision and the rest). The only other writes are Jason's three exceptions: `alarm_recovery`
(a healthy read on an open alarm), `counting` (a resolver failure, once per sweep) and
`incident_restatement` (an open incident, at most once in any rolling 24 hours). An unchanged reading is
never written twice. Sweeps are fenced (one running at a time, a stale worker cannot write), so a retry or
replay is the same event, never a second.

## 3. Evidence checklist

| Requirement | Proof |
|---|---|
| The rule above is the code | `server/src/doctrineGap.ts` (`RESEARCH_RULE`, `CONTINUITY`, `eligibleForResearch`), `server/src/researchSignals.ts` (`detectDoctrineGaps`) |
| One gap opens exactly one job, three passes at once | `test:se8l-episode-db`: "seven verified days, a verified writer's use and a real hit open exactly one Research Twin job through open(), even with three passes at once" |
| No duplicate under retry or replay | `test:se8l-episode-db`: "a replayed reading changes nothing", "a resolved job for the same episode is never reopened", "a lost bookkeeping write never opens a third" |
| An outage never reaches Research Twin | `test:se8l-episode-db`: "a resolver outage starts no episode" |
| Writes only on a state change | `test:se8l-writes` (14 claims, rows per sweep, the 24-hour restatement, an alarm opened and closed) |
| Pure rule checks | `test:se8l-episode`, `test:research-signals-open` |
| All of the above run in CI on every push | `.github/workflows/ci.yml` (unit and database jobs), run linked on DW-1792507157643-YEAO |
| Watcher off until enabled | SOP 5c8aa631; boot line names `DOCTRINE_GAP_WATCH_ENABLED` |

The enable is Jason's to record. Switching it on is setting `DOCTRINE_GAP_WATCH_ENABLED=true` on Render.
