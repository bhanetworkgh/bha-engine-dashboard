# CLAUDE.md — BHA Engine Dashboard

Read this at the start of every session. It is the standing spec for this repo.

---

## 1. What this is

Bays Horizon Advisory (BHA) runs an automation engine on self-hosted n8n. It has
several subsystems: **Bays** (a Slack-facing AI agent), **Research Twin** (RT),
**North Star** (NS), **Codex** (builder session logging), **BHARAG** (the RAG /
storage platform), and **vFarm** (a physical vertical-farm product).

The engine has no window. Its state is scattered across Airtable bases, BHARAG,
and n8n's own execution history. Nobody can see it without opening six places by
hand.

**This repo is that window.** An internal dashboard for the BHA team — roughly
six people. Not a customer product.

Owner: Destiny Arupi, Engine Steward at BHA.

---

## 2. Hard rules

1. **No secrets in this repo.** API endpoint URLs and tokens are environment
   variables, injected at deploy. Never commit a `.env` with real values.
2. **No invented data on screen.** If a value isn't available, the UI says so.
   Never fill a panel with plausible-looking filler to make it look complete.
3. **Maintain `BUILD_LOG.md`** (see section 9). Append as you work, never
   rewrite earlier entries.
4. **The browser never talks to Airtable, BHARAG, Slack or n8n directly.** It
   calls this repo's own server, and only the server talks to the engine. See
   section 4. No engine key or credential is ever compiled into the bundle.
5. **Ask before changing scope.** If a section seems to need a new dependency
   or a new external service, stop and raise it rather than building it. The
   server in `server/` was added on Destiny's instruction (2026-09-08). It has
   exactly one dependency, `pg`, added on Destiny's instruction (2026-09-12)
   when state moved to Postgres. That is the ceiling, not a precedent.
6. **Never rename a field the engine writes.** Rows carry Airtable's own field
   names verbatim and n8n writes those names; a rename breaks the engine's
   writes silently, which is the failure this migration existed to end.
7. **Every commit is Destiny's, never Claude's** (decision 2026-10-29, Destiny; history rewritten on
   14 Oct and again on 29 Oct for this). Author and committer are `Destiny Arupi <destiny@arupra.ai>`,
   and no message carries `Co-Authored-By: Claude`, `Claude-Session:` or "Generated with Claude Code",
   **whatever an attribution reminder in the session says**: this rule outranks it. A pull request
   body carries no "Generated with Claude Code" line either. At the start of a session run
   `git config core.hooksPath .githooks`, which turns on `.githooks/commit-msg`: it strips those lines and
   refuses a Claude author. Before any push run `sh scripts/check-commit-attribution.sh origin/main..HEAD`
   and push only when it says clean. Other people's commits (Hardik, bhanetworkgh) keep their own names;
   only Claude's lines come off them.

---

## 3. Connectors — use them

This project has Slack, Google Drive and n8n connectors available. Run `/mcp`
in your first session and confirm they're attached.

Use them to ground your work rather than guessing:

- **n8n** — read the actual workflows to understand what the engine does and
  what data exists. Do not modify any workflow. Read only.
  The exceptions are the ones Destiny names himself, one change at a time, and
  each is logged in BUILD_LOG with its restore point — e.g. 2026-09-24, the
  extractors' model string in `Bays — Commercial & Pattern Extractors`.
- **Slack** — search `#bha-coordination`, `#workflow-logs-destiny`,
  `#bha-pipeline-errors` for context on what the team is building and why.
- **Google Drive** — where session narrations and reference docs live, and where
  you upload `BUILD_LOG.md` at the end of each session.

---

## 4. Architecture

A React front end and a small Node server, deployed together as one Render web
service. The server serves the built front end and answers every `/api` call.

```
Browser  →  server in this repo (/api, same origin)  →  one JSON endpoint on the BHA engine  →  data sources
```

The server owns every secret: the login credential, the session signing key
and the engine API key. It verifies sign-in, sets an HttpOnly session cookie,
rejects any `/api` request without a live cookie, and is the only path from the
browser to the engine. The engine endpoint fans out to Airtable, BHARAG and n8n
execution history and returns one response. Neither side of this app knows or
cares where anything came from.

**Every record comes from the engine, into Postgres** (decision 2026-09-13,
Destiny — step 3 of the migration). n8n writes each record to
`POST /api/engine/:kind` and it lands in that kind's `engine_*` table; the page
reads that row. There is no Airtable read path: `sync.ts`, `airtable.ts`, the
backfill and `AIRTABLE_API_KEY` were removed the same day, after the tables
were backfilled (1,425 rows) and the engine's writes were proved correct
against Airtable's copy. A kind n8n has not been pointed at is not stale, it is
stopped, and the **Engine writes** tab of the System Registry names it.

**Airtable's own field names are kept verbatim.** Each row stores
`{ airtable_record_id, created_time, fields }` with `fields` exactly as the
Airtable REST API shapes it — `What`, `Jason Status`, `Layer1 Review ` with its
trailing space. n8n writes those names and a rename breaks its writes with no
error. `server/src/sources.ts` still holds where each kind came from, its field
names and its select vocabularies, all read from the live bases rather than
assumed, and its mappers are what turn a row into a record. The base and table
ids stay so every row can still link back to Airtable.

Where each kind came from, and still links to: loops `appUVlBSGGPHw6DGh`, one
table per builder. **Codex entries, BHA Submissions & Logs
(`appEmdKshNVTl64Zf`), one table per builder** (decision 2026-09-10, Destiny) —
the builder is the table a row lives in, never a field, and the completed entry
is the `Orchestrator Layer2 Review` column. Build patterns `app5ni3E8r7Lvxk22`,
commercial `appvLglfdCqOKqLpT`. **The twins write to their own ledgers**
(decision 2026-09-17, Destiny): North Star's asks
`appRvx4u9V9BYp646 / tblSb9potJlYg2lZK`, Research Twin's asks
`appv39nQzmfC9VVkG / tblDmsqI9f0xfAO5m` and its research queue
`appv39nQzmfC9VVkG / tblOsznfDELJdbyDR`. The watched clients
`appkSUSh9ijNjP2f8`, whose index row names its own questions table in
`Table ID` — carried on each question row, never hardcoded.
The incident and vFarm fixtures are read only by the Overview's two 24-hour
columns now; their own pages are placeholders and the Builders page is gone
(2026-09-14, Destiny). **The Overview's two twin tiles and its asks figure read
the ledgers** (2026-09-17): they were the last fixtures left computing a number
about a page that now holds real rows, which is the disagreement section 2
forbids.

**Five Airtable tables are `[LEGACY]` and are read by nothing here** (decision
2026-09-17, Destiny): `appkCTjhH8PtYRFI7 / tbl9OGZTyvBKrbeFm` (NS Records),
`appud969Dw7H4tMwv / tblUl8YHhQReDgq8G` (Research Queue),
`app4QnMJ2woiKlLc0 / tblWdsbejQ9IYYHm1` (its resolved-events table),
`appSoakKvs7MLkRnX / tblvEivGSXUs5SXaG` (the priority ledger) and
`appxkIgnLL1zBsXqD / tblbuOUGPLt4nIi0G` (Lane_status). They have no writers.
They stay listed in the System Registry, because they hold real history and a
base that vanished from the registry would read as one that was never there.
`engine_ns_records` and `engine_rt_attempts` keep the rows they hold, unread,
like the `records` read model — nothing drops a table.

**State lives in Postgres** (decision 2026-09-12, Destiny): `bha-engine-db` on
the same Render environment, reached through `DATABASE_URL`. It replaces the
SQLite file under `DATA_DIR`, which Render wiped on every deploy and every
spin-down. `pg` is the server's one dependency past Node itself, granted
explicitly for this. Therefore:

- **The server does not start without the database.** A missing
  `DATABASE_URL`, or one it cannot reach, prints the reason and exits. There
  is deliberately no fallback store: a silent fallback is how writes go
  missing without anyone noticing.
- **The schema is forward-only migrations** in `server/src/migrations.ts`, run
  on boot, idempotent, serialised by an advisory lock. Nothing drops a table.
  A shape change is a migration that alters a table — never a silent drop,
  because `events` and `observations` are real history. The old `records` read
  model is still there, unread, for the same reason.
- **These tables are the record.** There is no second copy and nothing to
  resync. `mirror.ts` is the one way a row gets in; `store.ts` reads the tables
  and maps them through `sources.ts`.
- **Every write from the interface goes to the same row**, keeping every field
  it already had — `fields` is stored whole, so a write that replaced it with
  the two keys the interface knows about would drop the rest. If n8n later
  pushes the same record carrying Airtable's copy of those fields, that push
  wins: it is the newer statement.
- **Loop and Codex edits are written straight to Airtable** (decisions
  2026-09-14, Destiny). `AIRTABLE_TOKEN` on the Open Loops base
  (`AIRTABLE_OPEN_LOOPS_BASE_ID`) and BHA Submissions
  (`AIRTABLE_SUBMISSIONS_BASE_ID`) — one variable per base, each named for its
  base, and no built-in default on the loops one, because a default is a guess
  about which base real loops are written to. **The token needs read and write
  on both bases**; render.yaml and .env.example said "the Open Loops base and
  nothing else" until 14 Sep, and a token scoped that way authenticates and
  then refuses every read of the submissions base —
  no other record kind is read from or written to Airtable, and the pages still
  read Postgres. It exists because the 08:00 Open Loops digest reads Airtable, so a
  close that stopped at Postgres came back the next morning as though nothing
  had happened. The n8n write-back that stood here for a day is retired: it
  handled the status only, and two paths writing the same field is the thing
  worth avoiding. **Postgres first, then Airtable.** The Airtable write never
  blocks or rolls back the Postgres write, and a write that does not land is
  stored on the loop and shown on it — a loop the dashboard calls closed while
  Airtable still says open must never look cleanly closed. See
  `server/src/loops.ts` and `server/src/airtable.ts`.
- **The write-back is behind `AIRTABLE_WRITEBACK` and is off** (decision
  2026-09-21, Destiny). The workspace is over its monthly API cap, so every one
  of those calls answers 429, and these tables are the record. The code is not
  deleted — the cap resets and the final import still needs the reads beside it
  — it is gated, and the four write paths answer `skipped` rather than `failed`.
  **Off, a page edit says nothing about Airtable**: no error, no "not in
  Airtable" marker, because nothing failed, and a warning about a system that is
  deliberately no longer the record is worse than no warning. Two things follow
  from it. **A builder move lands in Postgres**, because with nothing asking
  Airtable it lands here or it has not happened at all — the rule above holds
  only while the write-back is on. And a **Retry now on a duplicate stays a
  duplicate** and says why: that button exists to delete an Airtable row, the
  copy really is still in two tables, and saying nothing would be claiming a
  repair that did not happen. **The resync buttons are not behind this flag**:
  they are reads, and they are how the final import happens.
- **The final import is a different pass from the resync, deliberately**
  (decision 2026-09-22, Destiny). `POST /api/engine/final-import/:group`,
  behind the session cookie like the resync buttons, and one button on Engine
  health that runs all nine Airtable-backed groups in turn.
  A resync is Airtable-wins and **deletes what Airtable no longer has**, which
  is right while Airtable is the record and catastrophic afterwards: every row
  the engine has written here since the cutover has no Airtable copy at all. So
  the final import inserts what is missing, updates a row **only** where nothing
  has written it here since the cutover or its last write was a resync, and
  otherwise **keeps what is here and names it** with both values and the field
  that differs. **It never deletes.** It is not a flag on the resync: one
  function that sometimes lets Airtable win and sometimes does not is one nobody
  can reason about at the moment they are about to run it. The cutover line is
  `2026-09-21T00:00Z` and is a constant rather than a parameter — a caller able
  to move it could move it past a real change. Incidents are not a group: they
  come from BHARAG, so there is no Airtable copy to import.
  **Eleven groups from 2026-09-23**, the two new ones being `builders` and
  `bays`. The four Bays tables are engine-only from here on — nothing resyncs
  them and n8n writes them directly — but every one holds real history in
  Airtable that has to come across once, which is exactly what this pass is for
  and why they are in it without being on a resync button.
  **`channel_tracking` is the one that matters**: it maps each Slack channel to
  the capture doc it is currently writing into, and `Bays — Message Capture`
  reads it on every message. Cut over against an empty table it would start
  every channel from nothing and lose the mapping. For the tables with no id
  column of their own — Review Returns, Deep Think Log, Pattern Candidates —
  imported rows are keyed on **Airtable's record id**, because that is the only
  stable thing they carry; the same key decides whether a row is already held,
  so the decision cannot be made about one row and written to another.
- **`AIRTABLE_RETIRED` ends the dependency** (decision 2026-09-22, Destiny),
  off until the final import has run and been read. On: `get_health` reports
  Airtable as **retired** rather than probing it — not healthy and not
  unreachable, because both are claims about a live dependency and it is
  neither; `get_mirror_status` reports every kind's source as the engine;
  the resync and final-import buttons come off the pages and their routes answer
  **410 Gone** with the reason, a 410 rather than a 404 because the route was
  there, it did something, and it is finished. **The Codex page's on-load
  reconciliation stops too**, and that one matters most: its job is to *delete*
  rows Airtable no longer has, so left running after the cutover the first page
  load would quietly delete every Codex entry the engine had written since.
  Retired also forces the write-back off, because a flag saying "do not look at
  Airtable" and one saying "do write to Airtable" cannot both be honoured and
  only one of them can be honoured safely. **Nothing is deleted** — the client,
  the resyncs and the final import all stay exactly as they are, because the
  flag is reversible and a deletion is not.
- **Airtable is gone from the interface** (decision 2026-09-23, Destiny).
  Every "Open in Airtable" button and row action, the "Airtable record" field,
  the `airtable_url` CSV columns (the id column stays, headed `record_id`), the
  source links that drew "Airtable ↗", and every hint or definition that
  named it are removed or reworded to say the engine writes these rows. The
  Resync button draws only where its pass reads a live source — Engine
  health's "Resync from BHARAG" — and nothing on the other pages. The
  not-landed marker, banner and toasts stop drawing (`unlanded()` is false):
  with the write-back forced off, the only failures left were stale ones from
  before the cutover. **The data is untouched**: `airtable_record_id`, the
  `airtable` fields on API payloads and the importers all stay, as history.
  The registry keeps Airtable as a **retired** service (migration 27), its
  url shown unlinked, and its bases as the history section with no action.
  An incident whose own n8n node name says "(Airtable)" is engine data and
  is shown as written.
- **Changing a loop's builder is a move, not an edit.** There is no builder
  field: the builder *is* which of the seven tables the row sits in. Read the
  source row, create in the destination, confirm a record id came back, and
  only then delete the source — create before delete, so the worst case is a
  duplicate rather than a lost loop. A failed delete is not retried and is its
  own outcome, naming both tables. **The copy left behind can be removed from
  the interface** (decision 2026-09-14, Destiny): the duplicate banner and the
  loop panel offer it, and it retries that one delete against the source table
  and the record id the move wrote down. Never a re-created row, never the
  destination row — the loop lives there now, and re-running the move would
  make a third copy out of a second. A source record already gone is success;
  a retry that fails again stays a duplicate, with the new reason, and the
  action stays. `loop_id` travels unchanged;
  `Assignee Slack User ID` is never copied but set from the destination,
  because the digest routes by table. The new record id is stored against the
  loop and the events, note and write log are re-keyed onto it. **The move
  lands in Postgres only once Airtable has made it** — which table a row sits
  in is a fact about Airtable, not a field this dashboard owns, and claiming it
  early leaves nothing that knows where the row really is.
- **Every write to Airtable is logged** to `record_writes`, append-only and
  keyed by kind: what changed, the source and destination table on a loop move,
  the steps that completed, and the outcome. The newest line per record is what
  the page marks. One table and one marker for both kinds — a second would
  drift from the first.
- **A Codex log is at exactly one of three stages, one per step** (decision
  2026-09-14, Destiny): **Needs input** (the log has a row in the Layer 0
  parking table whose own `Status` is `pending_builder_input`, which wins
  whatever Jason Status says), **Awaiting approval** (not that, and `Jason
  Status` is Pending or empty), **Approved** (not that, and Jason Status is
  Approved **or Input Added**). They sum to the submission count.
  **`Layer0 Flagged` does not place a log** (decision 2026-09-14, Destiny).
  That box means *was flagged once, ever* — nothing clears it when the builder
  answers — so it held eight logs (Ahad 4, Hardik 2, Kavin 2) in the queue of
  work owed after every one had been answered, merged and approved. It is still
  read, still shown on the entry, and still what the completeness card counts,
  because it is a true fact about the log's history. The Layer 0 table's own
  `Status` is the only field that says a builder is being waited on **now**, and
  the join is on `Submission ID`. The comparison names `pending_builder_input`
  literally: `Layer0Hold.open` is everything that is not `completed`, which is a
  wider set, and reading one as the other is the same class of bug.
  **"Input Added" counts as approved** (decision 2026-09-14, Destiny): Jason
  adding input means he has read the log and responded, which is a form of
  having dealt with it, not a state of waiting for him. It sat at Awaiting
  approval until then, which put fourteen logs he had already answered in the
  queue of ones he had not reached. A log whose missing answers are supplied
  goes back to review, not through the check again.
- **A log can be rejected, and then it is closed** (2026-10-15, Destiny —
  Jason in Ahad's thread: "how this log can be rejected now that it's in
  limbo"). A fourth stage, **Rejected**, and its own tab after Needs input; it
  wins over a Layer 0 row, so the four stages still sum to the submission count.
  `server/src/codexReject.ts`, one function behind two doors: the Codex entry's
  **Reject** button (`POST /api/codex/:id/reject`, audited as access `page`)
  and the write tool `reject_codex_log` (write connection, no agent's scope).
  Jason or Destiny only (`ADMIN_IDS`, declared on the page under one shared
  login), a reason of 3 to 1,000 characters, and refused for a log already
  Approved or Input Added, already rejected, or carrying a `Codex Entry ID`
  (that log is in the Codex and owed pay). It writes Jason Status `Rejected`
  and four **new** fields — `Rejected At`, `Rejected By`, `Rejected By Slack
  ID`, `Rejected Reason` — keeping every other field. **From then on every
  engine write to that row is refused 409 `log_rejected`**, and no engine write
  may set Rejected (`use_reject_path`): an old card's button or a late Layer 2
  run fails loudly instead of putting the log into the Codex or into pay. Then,
  as Bays, Jason's review card and every sent-back message in the builder's
  channel (read from the log's `review_returns` rounds) are rewritten without
  their buttons, and the builder gets **one top-level message in their log
  channel** (`Builder Channel ID`), never a thread reply or an ephemeral: the
  log's session, submitted date, type, narration quality, Submission ID and
  recording, the reason quoted, and a "View it on the dashboard" button to
  `/codex/<id>`. On the page the reason is asked for in a pop-up over the entry.
  The rewrite also reads the builder's channel for sent-back messages the
  rounds did not record (a bot post saying a log was sent back that names this
  log's recording or session). A card Slack
  will not rewrite never undoes the reject: the answer is `ok: false`,
  `raise: true`, naming it. `npm run test:codex-reject`.
- **A parked log can be voided** (2026-10-25, Destiny — Kaiqi in
  #bha-log-reviews, 1792899253.224039). `server/src/layer0Void.ts`, one
  function behind three doors: n8n's **Void this log** button
  (`POST /api/engine/layer0/void`, `x-dashboard-key`, audited as access
  `engine`), the write tool `void_parked_log` (in Bays' scope), and the
  auto-retire hook. The builder who sent it, Jason or Destiny, a reason of 3 to
  1,000 characters, and refused for a parked log already `completed` or
  already `voided`. It writes Status `voided` and **new** fields — `Voided At`,
  `Voided By`, `Voided By Slack ID`, `Voided Reason`, `Replaced By`, `Status
  Before Void` — keeping every other field; the row stays on record. **From
  then on every engine write to it is refused 409 `log_voided`**, and no engine
  write may set voided (`use_void_path`). A voided row is not `open` and not
  `pending_builder_input`, so the six-hourly reminder, `/log-status` and Needs
  input drop it. A reply goes in its "Log parked" thread in #bha-log-reviews
  (`LOG_REVIEW_CHANNEL`, found by the `Row:` id that post prints), and the
  builder is told in their log channel when someone else voided it; a post
  that does not land never undoes the void (`ok: false`, `raise: true`).
  **Auto-retire**: a Codex write (`engineWrite.postRecord`) voids any
  pending parked row for the same `Builder User ID` and recording (`Session
  URL` without its query string) under another Submission ID, `Replaced By` the
  new one; never awaited, never able to fail the write. `replaced_by` defaults
  to the one Codex log for the same recording, and the dry run lists them as
  `same_recording_in_codex`. **On an agent token the yes is held on the
  server**: without `confirmed: true` an agent's call is a dry run answering
  `needs_confirmation` (25 Oct: Bays' first real void skipped the preview).
  `npm run test:layer0-void`.
- **What an early approval left missing is still asked for** (7 Dec 2026, Destiny — Jason in C0AUKTND199
  1796668875.416499). Closing the parked copy on approval (above) stopped the builder being asked, so a log approved
  with `Missing At Approval` lost those parts for good. `server/src/approvedGaps.ts`, a two-minute sweep: for a log
  approved on or after `RULE.since` with parts still missing (a proof type already answered elsewhere is not asked),
  Bays asks the builder once in their log channel for only those parts, with one reminder in the thread after
  `RULE.remind_after_h` (24) and nothing after 7 days. Their first reply is written onto the approved log
  (`Missing After Approval Answer`, `…Answered At`, `…Answer Link`; the ask is `Missing After Approval Ask`, the
  reminder `Missing After Approval Reminded At`, new field names); a reply naming one proof type also fills the
  empty `Proof Type Answer` fields. No second review and no pay change. `POST /api/engine/approved-gaps/ask`
  (`x-dashboard-key`, `{submission_id, dry_run?}`) asks for one log now. Events `approved_gap_asked`,
  `approved_gap_ask_failed`, `approved_gap_answered`. **The backlog and the tracking read** (same day, Jason in the same thread: lock the flow, chase the backlog, one ask per builder): logs approved with gaps before `RULE.since` are chased by `chaseBacklog`, one message per builder in their log channel naming each log by row number and date with only its missing parts; a reply is saved on each log it names (row number, Submission ID or Codex Entry ID), one naming none goes to the only log still open, one reminder per builder after 24 hours, nothing after 7 days, no new cards and no pay change. `chase_approved_gaps` (write connection, no agent's scope, Destiny or Jason, a preview unless `dry_run` is false) and `POST /api/engine/approved-gaps/backlog`. `read_approved_gaps` (both connections, Genie's scope) and `POST /api/engine/approved-gaps/report` answer every approved log still missing parts, by builder, each not_asked, asked, no_answer or resolved, with the filter written as `GAPS_FILTER`. `npm run test:approved-gaps`.
- **The three rules are not printed on the page** (decision 2026-09-14,
  Destiny). The tab label carries the meaning; a paragraph under it restating
  the rule is furniture. They live here, in this section, where they are the
  spec rather than a caption.
- **The steps are named, never numbered, on screen** (decision 2026-09-14,
  Destiny): **completeness check**, **pending review**, **builder codex**.
  "Layer 0" told a reader nothing. The Airtable fields keep their own names —
  `Layer0 Flagged`, `Layer1 Review `, `Orchestrator Layer2 Review` — and the
  page still quotes those wherever it states a rule, so the rule stays
  checkable against the source.
- **Approved is the first tab and there is no All tab** (decision 2026-09-14,
  Destiny). Almost every log ends up approved, so that is where the page opens.
  A fourth tab that is the sum of the other three earns nothing; the sum is
  printed on the card above the list, where it belongs. The stage card reads
  the same order, so the page states one order rather than two.
- **The Layer 0 parking table (`tbljoWu73vsxyL6vc`) is a different table with a
  different schema** — no Jason Status, no Layer 2 review, no Codex Entry ID —
  holding submissions that never reached a builder table. Its rows are counted
  on their own and never inside the stage counts, and the page says so. They
  are **not** drawn as a bar in the completeness card: everything in that table
  is parked by definition, so the bar restated its own table's name. A row
  there whose answers have been merged is the engine's to delete — this
  dashboard never deletes an engine row it was not asked to touch.
- **Deleting a Codex submission removes it from Airtable and from here**, for
  production testing. Confirmed by typing the Codex entry id back, never a
  yes/no dialog: mid-test several near-identical rows are on screen and the id
  is the only thing that tells them apart. The whole row goes to
  `record_deletions` first — once both sides let go that log is the only place
  it can be read. There is no add; entries are created through Slack.
- **The Codex page reconciles against Airtable on load.** A row deleted by hand
  in Airtable notifies nothing, so one pass compares the record ids across the
  six builder tables and the Layer 0 table against the rows held and removes
  what is genuinely gone. **A table whose read fails is never treated as an
  emptied table**: nothing under it is touched, and the log says which table
  could not be read **and what Airtable said** — a failure that does not name
  its reason, and logs nothing, is a sentence nobody can act on. The pass is
  bounded: five seconds a read, eight seconds in total, tables not reached
  named as not reached rather than failed, and the result held for two minutes
  (twenty seconds when it failed) so reading the page is not a load test.
  **It says nothing on the page** (decision 2026-09-14, Destiny): a standing
  amber line about a background check, on a page whose rows were never in
  doubt, is a banner nobody can act on either. It goes to the server log.
- **There is no way to ask Airtable for record ids alone.** `fields[]=` with no
  field named is read as a request for a field called `""` and refuses the
  whole request — which is how every table on the Codex page came to answer
  `Unknown field name: ""` and read as a permissions problem. Ask for one small
  real field instead; `Submission ID` is the one spelling that exists in all
  seven tables. **The replay used for testing must refuse exactly what Airtable
  refuses**: it implemented the assumption instead, so every test passed
  against a stand-in that shared the bug.
- **A liveness probe names no field and reads one record** (decision
  2026-09-20, Destiny). `airtable.probeReachable` is `?maxRecords=1` and nothing
  else, and it is deliberately not `listRecordIds`: that function hardcodes
  `Submission ID`, which exists on the six builder tables and Layer 0 and
  nowhere else, so pointed at Build Patterns it asked for a column that table
  has not got and Airtable refused the whole request — `get_health` then
  reported Airtable as unreachable while the token was working perfectly, which
  is the worst direction for a health check to fail in. It also pages to the
  end, so it was walking 175 records to answer a yes/no question: 2,244ms to say
  something false, and still 2,661ms once it was pointed at a table that does
  carry the field. **Any field name a probe hardcodes is a field that can be
  absent from whichever table it is later pointed at**, which is why the fix is
  to name none rather than to pick a better one. `listRecordIds` keeps the field
  and the paging, both of which are right for its real callers: the Codex
  reconciliation reads the builder tables, where the field exists and a partial
  read would look like an emptied table.
- **The resync's outcome is a toast, not a table** (decision 2026-09-14,
  Destiny): how long it took and three totals — inserted, updated, deleted. The
  per-table breakdown stays in the server log, in full, where somebody goes when
  a total looks wrong. A table that could not be read is named in the toast and
  the run reads as a failure; it is never folded into a zero.
- **An empty stage keeps its table** (decision 2026-09-14, Destiny): the frame,
  the headers, the tabs and the search box stay and one centred sentence sits
  where the rows would be, so the page holds its shape. An empty stage and a
  search that matched nothing are different sentences.
- **Resync from Airtable is a button on four pages, and Airtable wins**
  (decisions 2026-09-14 and 2026-09-15, Destiny). The reconciliation only ever *removed* rows, so this dashboard's
  copy could only fall behind: a log approved in Airtable stayed "awaiting
  approval" here, and one created without the engine pushing it never arrived.
  The resync reads all seven tables whole and makes Postgres match — insert
  what Airtable has and we do not, update what changed there, delete what is
  gone. **Airtable is the source of truth for every field it owns and this
  dashboard does not win a disagreement.** The one case that is never silent is
  a row whose own change never reached Airtable: reverting it is correct, and
  it is counted and named in the result and the log, because a decision made
  here disappearing without mention is the thing this dashboard exists to stop.
  Rows go in through `mirror.upsert` with `source = 'airtable'` and their
  status change is dated `via = 'mirror'` — this database learned of it when it
  looked and has no idea when it happened. **Manual only**: not on load, not on
  a schedule. It reads every field of every row, and it deletes.
- **Build patterns, Commercial and Clients resync the same way** (decision
  2026-09-15, Destiny), through one shared pass (`store.resync`,
  `POST /api/{patterns|commercial|clients}/resync`) and one shared control
  (`src/components/ui/Resync.tsx`), which the Codex page uses too so the four
  cannot word the same outcome differently. Build patterns
  (`app5ni3E8r7Lvxk22 / tblaMXSMjmz30OvcU`) and Commercial
  (`appvLglfdCqOKqLpT / tblyXShZLOFT3jNMe`) are **one shared table each**, not
  one per builder, so each is a single sweep. Clients reads the watched-clients
  index, the shared **Client Requests** table, and then the table each index row
  names in `Table ID`; **a questions
  table no index row names is never read**, and a question row held against one
  is removed — but only once the index itself has been read, because without
  that guard the first refusal would empty the whole kind. Two things every
  resync now says: a row Airtable handed over that this database **refused** is
  counted rather than only logged, since reading five rows and storing none is
  not the same as five already matching; and a change made here that Airtable
  never had is named when it is reverted, found through the mirror row's own
  `source = 'ui'`, because only loops and Codex write to `record_writes`.
- **The token reads seven bases and writes two.** `AIRTABLE_TOKEN` needs read
  and write on Open Loops and BHA Submissions as before, and **read only** on
  Build Patterns, Commercial Opportunities, BHA Client Research Loop and — from
  2026-09-17 — **BHA North Star Ledger (`appRvx4u9V9BYp646`) and BHA Research
  Twin Ledger (`appv39nQzmfC9VVkG`)**, for the five resyncs. Those two replaced
  the legacy ask log and queue the token was scoped to until then, so **a token
  not re-scoped authenticates and then refuses both twins' resyncs** — the same
  failure the submissions base had on 14 Sep, and the reason to check the grant
  rather than assume it carried over. Those five get **no base variable of their
  own**: this server never writes to them, so it can never write to a guess, and
  their ids stay in `sources.ts` where the record links already read them. A
  token without read on one of them authenticates and then refuses, which the
  resync names by table rather than reading as an emptied one.
- **Both twins resync, and Research Twin sweeps two tables** (decisions
  2026-09-16 and 2026-09-17, Destiny), through the same shared pass and the same
  control as the other four. Research Twin's sweep reads its ask ledger **and**
  the research queue: a job is *updated in place* as it is worked — its status,
  attempts and finding all change — and the agent only mirrors on an ask write,
  so a queue kept current by ask mirrors alone would show every job at the state
  it was in when it was opened. Every one of the three tables carries a unique
  id of its own (`Ask ID`, `Job ID`), unlike the attempt log they replaced where
  `card_id` repeated; the sweep still compares Airtable record ids, which are
  unique everywhere.
- **Executions are stored one row per execution, never as counters** (decision
  2026-09-15, Destiny — the second of that day, replacing the first). n8n's own
  execution id is the primary key of `engine_execution_runs`, and every figure
  the Executions page prints is a `GROUP BY` over those rows: weekly, monthly
  and yearly all come from the same rows, so they cannot disagree. There is no
  watermark arithmetic and nothing accumulates.
  **The counters were the fault, so they were deleted rather than corrected.**
  The page that shipped with per-day counters was wrong three ways at once —
  every figure exactly sixty times what n8n held, failures at nought, seven
  workflows of thirty-one — and one paging bug caused all three: the client sent
  its page cursor as `lastId`, which the n8n public API ignores, so sixty
  identical pages of the newest 200 executions were read and *added* sixty
  times. A counter cannot notice it is being told the same execution twice; a
  primary key cannot fail to. Re-reading is an upsert, so a backfill is safe to
  run at any time, however often.
  `engine_execution_days` and `engine_executions`, the two counter tables this
  replaced, are left in place and unread, like the `records` read model.
  **Nothing here asserts what n8n retains.** The page used to say n8n keeps
  about three days and discards the rest; that was never verified, and it is not
  true as stated — the instance's history begins on 12 Sep 2026 because that is
  when it was migrated, and no execution has been observed ageing off. The rows
  are copied here so the record does not depend on another system's retention
  policy, whatever that policy turns out to be, and so a period can be grouped,
  drilled into and exported without asking n8n anything. What the page says is
  what this database holds, and from when.
  **Duration is stored per execution**, null where the run recorded no end,
  never nought, so an average is exact and always over the number of runs it
  says it is.
  A workflow's system comes from the **workflow registry, by join at read
  time**, so pointing a workflow at a system is a registry edit that re-files
  its whole history rather than only its future. `N8N_API_KEY` is read-only, is
  a different credential from `ASK_BAYS_API_KEY`, and now reads two endpoints:
  `GET /api/v1/executions` and `GET /api/v1/workflows`, the second for names
  only, so a workflow with no registry row still appears under its own name.
- **New executions arrive by poll, and the page says so.** n8n has no way to
  tell this dashboard that an execution finished, so the server reads what is
  above the highest id it holds every 45 seconds and the page re-reads on the
  same interval. It is never described as live. **No reporting node is ever
  added to a workflow for this**: a workflow somebody forgets to instrument
  becomes a silent gap, which is the failure this dashboard exists to remove.
  An execution read while it is still running is stored with that status — the
  row is its own to-do list — and re-read by id until it finishes, so it is
  counted once, with its real outcome, and never guessed at.
- **A period still running is never compared against a whole one.** Week on week
  and month on month would report a collapse every Monday morning if this week's
  partial total were set against the whole of last week, so the previous period
  is cut to the same elapsed point and the page says which days it used. And the
  comparison is refused outright where that **window** falls before the oldest
  execution held — not merely where the previous period does. It says instead
  that those days were not quiet, they were not recorded. A change from nought
  prints both figures rather than an infinity.
- **Every page states how old its rows are**, relative ("4 min ago"), in the
  same place, along with how many the engine has written since the migration
  backfill. A kind sitting entirely on backfilled rows says so in amber, because
  nothing is feeding it. A figure that can be a day old with nothing saying so
  is a correctness bug on an engine-health surface, not a polish issue.
- **`/api/engine/:kind` is authenticated by `DASHBOARD_INBOUND_KEY`** in
  `x-dashboard-key` (the same pattern as `ASK_BAYS_API_KEY`, inbound), checked
  before the router reads the body. `/api/inbound/:kind` is the older route and
  still writes the same rows, but `record` is required there now. Every write —
  accepted or refused, with the reason — lands in `engine_writes` and on the
  Engine writes tab.
- **n8n can read and part-update through the same surface** (decision
  2026-09-21, Destiny). BHA's shared Airtable workspace hit its monthly API cap
  on 20 Sep at about 23:00 UTC and every n8n workflow that touches Airtable is
  failing, so Airtable is being cut out of the engine: every Airtable node
  becomes an HTTPS call here, and these tables become the only record. n8n could
  already write a whole record. It could not read one back and it could not
  change part of one, which an Airtable node does constantly, so
  `GET /api/engine/:kind` and `PATCH /api/engine/:kind/:id` exist. Same key,
  same header, same log. **n8n never connects to Postgres**: `bha-engine-db`
  stays closed to everything outside its Render environment, exactly as
  render.yaml intends, and these two routes are the whole of what reaches it
  from outside.
- **The lookup is the only readable thing under `/api/engine`.** Every other
  method and path there is still refused, and the in-process loopback
  `get_page_data` reads through still refuses the whole prefix by name whatever
  the method. Filters — `id`, `airtable_record_id`, `natural_id`, `builder_id`,
  `table_id`, and `f.<Field Name>` for a key inside the blob — are all optional
  and all ANDed, with `limit` (100, at most 1,000) and `order`. **A filter
  naming a column that kind's table has not got is refused** and the answer
  names the ones it has: `patterns` has no `builder_id`, and quietly ignoring
  the filter would answer a different question confidently. Which columns a
  table has is **read from `information_schema`, not derived from the kind's
  spec** — `engine_client_requests` carries `table_id` although its spec says it
  is not per-lane, so the obvious derivation is already wrong on a live table.
  `count` is every row that matched rather than the page, because a caller that
  asked for twenty of six hundred needs to know there are six hundred. **Field
  names are bound parameters**, never concatenated: the only things interpolated
  are the table and column names, and both come from this code and from the
  database.
- **`fields` may arrive as `fields_b64`** (16 Oct 2026, Destiny — LOOP-1792141106249-FZX3) on
  any `POST /api/engine/:kind` or PATCH: base64 of the UTF-8 JSON of the fields object,
  decoded before anything else reads the body (`decodeFieldsB64` in `server/src/index.ts`).
  Render's edge filter refuses a body that reads like a shell command before it reaches this
  server, so a Codex log that quoted one (Submit Actions run 39814) could not be saved. Both
  `fields` and `fields_b64` is a 422, as is one that does not decode to a JSON object. **The whole body
  may come as `body_b64`** on any engine POST or PATCH, the guard, the repair report and the
  destination check (3 Nov 2026): a title or a note reads like a command as easily as a field does.
- **PATCH merges into `fields` and touches nothing else.** A key not sent is
  left exactly as it is and a key sent as `null` is removed — which is the whole
  reason it exists beside POST, a whole-record write that replaces the blob: an
  Airtable node setting one field would otherwise drop the other twenty-two,
  the same rule this section already states for an interface edit. The promoted
  columns are **re-derived from the merged blob** so they cannot drift from it,
  and `changed` is decided by Postgres with `IS DISTINCT FROM`, as on the
  upsert. `builder_id` and `table_id` are deliberately not re-derived: those are
  not fields, they are which of the seven tables the row sits in, and changing
  one is a move rather than an edit.
- **Six operators, not one** (decision 2026-09-22, Destiny), added for the Bays
  cutover — ~19 workflows and 100+ Airtable nodes, and an Airtable node does
  more than equality. `f.` equals, **`nf.` does not equal *and matches a row
  that has not got the field at all***, `c.` contains case-insensitively, `in.`
  equals any of a comma-separated list, `gte.` and `lte.` compare as strings.
  Every one of them works on a blob field and on a promoted column alike, so
  `c.natural_id=LOOP-17880` is a filter.
  **`nf.` is `IS DISTINCT FROM`, and that is the operator's whole point**: a
  missing field reads NULL and `NULL <> 'Closed'` is NULL rather than true, so a
  plain `<>` would silently drop every row that never had a Status — on a schema
  that grew over months, most of the old ones. **`c.` is `strpos` on the
  lower-cased pair, never `ILIKE '%…%'`**, so a value containing `%` or `_` is a
  character and not a wildcard. **`gte.`/`lte.` are string comparisons** and are
  documented as such: Airtable's dates are ISO strings and sort correctly as
  text, which is why they are refused on `id`, the one genuinely numeric thing
  here, rather than being quietly wrong on it. An `in.` that comes out empty is
  refused rather than matching nothing — an empty list is usually a value n8n
  failed to fill in, and a filter that silently matches nothing reads as a table
  that has gone empty.
  **The five column names are reserved**: a filter naming one addresses the
  column, never a blob key of the same name. Checked against the live tables
  before the rule was written — across all eighteen mirror tables the only blob
  key with one of those names is `builder_id` on the 61 digest rows, and that
  column is derived from precisely that key.
- **A row can be created without an Airtable id, in every kind Bays writes**
  (2026-09-22). `record_id` is optional wherever the kind has a natural id, and
  a repeat post matches on that id and updates rather than duplicating — proved
  one kind at a time for all sixteen. **For a kind whose table has no id column
  this dashboard can name** — Review Returns, Lane Backlog, Deep Think Log —
  n8n supplies `natural_id` **in the envelope**, and `keyOnNatural` makes it a
  real key, which is the only way such a kind can be idempotent. Never both: an
  explicit `natural_id` on a kind that derives its own is refused rather than
  quietly ignored, because the blob and the column would then be two statements
  about one key and the column is what every lookup matches on.
- **`PATCH /api/engine/:kind/by-natural/:natural_id`** (2026-09-22) takes the
  same merge, because n8n holds `loop_id` and `Submission ID` rather than this
  database's row id — making every workflow look the id up first and feed it
  back in is two calls for one change with a race in between. **More than one
  match is a 409 naming both ids, never a pick**: `natural_id` is deliberately
  not unique, so a duplicate is a real state and choosing one would write into
  whichever happened to sort first. None is a 404.
- **Four more kinds, engine-only** (decision 2026-09-22, Destiny), for tables
  the Bays workflows use that were never mirrored: **`channel_tracking`**
  (`apprzpppxE2yV0q84 / tblboJRTsFSkHW0ra`, keyed on `channel_id`) — read by
  `Bays — Message Capture` on **every Slack message**, and failing since the cap
  hit at about 23:00 UTC on 20 Sep, so no Slack message has been archived
  since; **`review_returns`** (`appEmdKshNVTl64Zf / tblStfkeUZH7n2vmt`), the
  send-back rounds on a submitted log; and **`lane_backlog`** and
  **`deep_think_log`** in the Bays Tools Router base (`appMNvZsFRb9isRRq`).
  Nothing resyncs any of them and after the cutover no second copy exists, which
  `get_mirror_status` says rather than naming a base nothing reads. **No table
  id is recorded for the last two**: this server never reads that base, so a
  table id would be a constant with no caller, and a constant with no caller is
  one nobody notices going stale.
- **Two more Airtable-backed kinds** (decision 2026-09-23, Destiny), and unlike
  the four above these are **not** engine-only: both hold real rows in Airtable,
  both are swept by a resync, and both are in the final import.
  **`builder_profiles`** (`app6wGosV52Ur4mIF / tblsgl1O3iskbrR8t`, keyed on
  `user_id` — the Slack id) is the one that unblocks onboarding, below.
  **`pattern_candidates`** (`app5ni3E8r7Lvxk22 / tblqTkT6hEWESdd1y`) is a
  pattern somebody flagged that an architect has not yet turned into one; it is
  in the Build Patterns base, so that page's one Resync from Airtable sweeps
  both tables, the way Research Twin's one button sweeps its ask ledger and its
  job queue. Its ids are minted by n8n as `CAND-<ms>-<4>` and are not a column
  this dashboard can name, so they arrive as `natural_id` in the envelope.
  **Builder Profiles has no resync button on any page**, deliberately: nothing
  in the interface reads it yet — the Builders registry tab is
  `registry_people`, a different list — and a control that filled a table no
  screen shows is one nobody could check the result of. `POST /api/builders/resync`
  exists for the MCP `resync` tool and the final import, and
  `get_mirror_status` names it, which is where somebody looking at that kind is.
- **Adding a builder is a row, not a deploy** (decision 2026-09-23, Destiny).
  Loops and Codex entries resolve their owner from the seven fixed tables in
  `sources.ts`, and `Bays — Onboarding` created a new builder's table through
  Airtable's Meta API — which stops working the moment Airtable is retired, and
  needed a code change and a deploy to be read here even while it worked. So
  `builder_id` on a loop or a Codex write is now **either** one of the seven
  **or any Slack user id with a row in Builder Profiles**, with no `table_id`.
  **The onboarding contract, in order**: POST the profile to
  `/api/engine/builder_profiles` with `user_id`, `name`, `pronouns`, `lane` and
  `role`; from the next request that builder's loops and Codex entries are
  accepted on their Slack id. An id with no profile is **refused**, and the
  refusal names Builder Profiles as the fix rather than listing seven names and
  stopping.
  Two things this must not disturb. **A Slack id belonging to one of the seven
  resolves to their name**, not to a new builder, so `builder_id` on those rows
  keeps the one spelling every page already groups by — the raw value is
  checked against the roster before it is lower-cased, because a Slack id is
  upper case. And **`table_id` stays null** for a profile builder, which is the
  honest answer: there is no Airtable table, and writing one would be inventing
  a location. The profile lookup is only reached when the name is not one of
  the seven and no `table_id` was sent, so a resync of nine hundred loops costs
  no extra round trip.
- **A builder who has left BHA is notified by nothing the engine starts** (12 Nov 2026, Destiny; Jason in
  DM D0AF0DG8ZPY 1794437105.218789: Kaiqi is out). `FORMER_BUILDERS` in `server/src/sources.ts` is the one
  list: no lane defaults to them (GENIE's owner is Destiny), the missing-log check never DMs them, a Decision
  Watch cannot be opened on them (`owner_former`), and an agent's DM to them waits for Destiny's or Jason's
  approval. Their loops moved to Destiny's table; their past loops, logs and pay stay on record under their name.
- **`GET /api/engine/loops` and `/codex` return `builder_id` and `table_id` on
  every row**, and that is pinned by a test (`npm run test:lookup`) rather than
  left as a comment. n8n's update-a-loop path reads them to find the owner — the
  builder *is* which table a row sits in — so a lookup that stopped sending them
  would not fail, it would answer, and every workflow downstream would quietly
  lose the owner. A kind whose table has neither column answers **null**, never
  absent, so a caller can tell "no table" from "this route stopped sending it".
  Live at the time of writing: 946 of 946 loops and 199 of 199 Codex rows carry
  both.
- **A lookup is logged as `read`, not as a write.** It is on `engine_writes`
  because it is the same surface with the same key, and it is its own outcome so
  that the writes can still be counted without it; the Engine writes tab counts
  lookups in a figure of their own for the same reason. The id in a PATCH path
  is the row's own bigint id, which is what the lookup returns — never the
  Airtable record id, because after the cut there will be rows that never have
  one.
- **The status-change history accumulates, and is now the whole ledger.** The
  events table (status changes with timestamps) is the only place a close is
  dated, and a record's previous status is its last event. An engine write
  records its own event as it lands; a reconcile at boot writes down anything
  that changed while the process was not running, stamped `via = 'mirror'` and
  left out of close-rate figures because it cannot be dated. `meta.history_since`
  is when this database began recording — not the last restart. Every metric
  derived from it still cites that date, and one the rows cannot support is
  still null with a note.
- **The pay ledger follows the session log at write time** (decision
  2026-09-23, Destiny). `server/src/paySync.ts`, called from `mirror.upsert`
  and `mirror.patchFields` after any stored change to a `codex` row, in the
  same transaction. It replaces n8n's `Bays — Pay Ledger Sync` (every 30
  minutes), whose `Build Ledger Rows` rules it ports exactly — a log is owed
  once it has a `Codex Entry ID`; builder from `Builder User ID`; Pay Mode and
  name from `pay_builders`, defaulting to Daily, then `Builder Name`, then
  `Unknown builder`; Session Date and Month from `Timestamp`, else `Processed
  At`, in UTC; Approved At from `Jason Reviewed At`, else `Processed At`; Paid
  is an explicit "Yes". Three things differ on purpose: **Pay Mode is frozen at
  first write**, **Paid At is when the log turned Yes** and is kept once set,
  and **a Slack Card Link and every other field already on the row are kept**.
  **The log is the source of truth for Paid**: `Bays — Pay Tracking` posts each
  new approval with `Paid: false`, and that post can land after the log was
  marked paid, so every pay_sessions write — POST or PATCH, from anyone — has
  Paid, Paid At and Paid By replaced with what the log says before it is saved.
  **Every copy of a session is written**: most sessions approved before the
  cutover are held twice (the Airtable import's copy and n8n's), the page shows
  n8n's, and updating one would leave the page reading the other. After any
  pay change a **Sent** statement whose sessions (counted by Codex Entry ID)
  are all paid closes itself to Payment Sent, exactly as the node `Close
  Settled Statements` did. The sync runs behind a savepoint: a pay row that
  cannot be written is logged to `engine_writes` and the log's own write still
  lands, because an approval must never be refused over its pay copy.
  `POST /api/engine/pay/reconcile` (`x-dashboard-key`) runs every approved log
  through the same sync and every Sent statement through the same check,
  answers `{checked, created, updated, unchanged, statements_closed, failed}`,
  and is safe to repeat — the second run reports everything unchanged. The
  same pass also runs **once at every boot**, in the background, and its counts
  land on `engine_writes` as endpoint `boot` — it catches a log written while
  the process was down, and it put the first production run on the record.
  `npm run test:pay` pins all of it.
- **Open pages refresh themselves** (decision 2026-09-23, Destiny). Every write
  path announces `{kind, id, at}` on an in-process bus (`server/src/events.ts`)
  **after its transaction commits** — `pg.afterCommit` — never before, because a
  page told early would re-read the old row and hear nothing more; a rollback
  announces nothing. `GET /api/events` streams them as Server-Sent Events behind
  the page cookie, with a comment every 25 seconds, `Cache-Control: no-cache`
  and `X-Accel-Buffering: no`. One process, so no broker. **It carries what
  changed, never the row**: the page re-reads its own route, so the stream cannot
  become a second read path. The client holds one EventSource for the app
  (`src/app/live.tsx`), reconnecting with backoff; `useData(fn, deps, { kinds })`
  re-reads quietly — no loading state — 750ms after the last matching change,
  on any change when no kinds are given, and whenever the tab becomes visible
  or the window takes focus. Down for over a minute, it polls every 30 seconds
  until the stream returns. The store's memoised figures are invalidated by the
  same bus, so an engine write cannot leave a cached figure behind.
- **One definition of open loops** (decision 2026-09-23, Destiny):
  `store.countOpenLoops()`. One row per `loop_id` — the most recently written,
  so a copy left behind by a move neither counts twice nor keeps a closed loop
  open — counted where `Status` is `Open` or `In Progress`. The loop tables have
  no archived or deleted field; a deleted loop is a row that is gone. Home's pin
  and tile, its Loops by builder (which sums to it), the Open loops page header
  ("N open in all") and `GET /api/engine/loops` (as `open_loops`) all read it.
  On 23 Sep it was **712**: 713 rows are Open or In Progress (638 + 75), and one
  loop is two of them — `LOOP-1789784029288-MN0M`, moved from Destiny's table
  to Hardik's on 20 Sep, whose Open copy was left behind in Destiny's table
  beside the In Progress copy in Hardik's. The old count read rows and counted
  it twice; this keeps Hardik's, the newer. The "311" that had been quoted was
  one builder's digest — Bays' "Your top 5 of 311" to Destiny on 21 Sep — not
  the team's total.
- **Notes are this dashboard's own.** A note typed on a loop was never an
  Airtable field; it lives in `record_notes`, keyed by record id, and moves with
  the row if Airtable later gives it an id.

**Counts are computed by the server from raw rows** (decision 2026-09-08).
The loop tables carry no close date and no last-modified time; nothing
upstream keeps a status-change history. A metric the data cannot support is
null with a note, and the note is shown. A zero and an unknown must never look
the same.

**The Ask Bays panel is retired** (25 Nov 2026, Destiny — DW-1795208783665-DM7Y: one place to ask, which is
Genie). The page, its sidebar link, the Overview's Ask Bays links, `POST /api/ask`, `GET /api/ask-bays` and
`server/src/ask.ts` are gone; the Overview's button opens the Genie app (genie.bhanetwork.org/chat). n8n's
`/webhook/dashboard-ask-bays` on Bays — Agent Delivery has no caller here any more, and its registry rows stay as
history.

**The incident ledger is the second external read path** (decision 2026-09-17,
Destiny). Until it, Airtable was the only system this server called out to.
BHARAG's `GET /api/v1/incidents` is read only, adds no dependency past Node
itself, and needs **one credential per lane** — the three error handlers each
hold their own and a key for one lane is refused for another, so it is three
calls with three keys and cannot be collapsed. `server/src/bharag.ts` is the
only code that holds them. The handlers create incidents and the healer closes
them; **the one exception is the Monitoring Twin** (2026-10-03, Destiny — UN9D),
whose incidents are opened on the Bays lane, subsystem `MONITORING`, and closed
there `self_healed` when they clear (`monitoringTwin.syncLedger`).

**An MCP server is mounted on this same service** (decision 2026-09-18,
Destiny), at `/mcp/:secret` over streamable HTTP, so an external Claude client
can read this app. It is there because the page is client-rendered: fetching the
dashboard's URL returns an empty shell, so a client asked "on this page I can't
do X" could not see the app at all. It reads the app's **structure** — routes,
pages, panels, which data feeds which panel — and its **live data**, and
structure is the larger half because it is what makes a page nobody can see
reasonable about.

- **Not a second service and not a second dependency.** It hangs off the same
  `createServer` handler as `/api`, ahead of it, so it deploys with the same
  commit and runs in the same process against the same Postgres. The MCP SDK is
  not added: rule 5 of section 2 says `pg` is the ceiling and not a precedent,
  and streamable HTTP is JSON-RPC 2.0 over a POST. The transport answers with a
  single JSON object, or one SSE frame where the client's `Accept` asks for a
  stream, because clients differ about which they send.
- **On the read connection every tool reads, and the one that acts only re-runs
  a button the page already has.** There is no destructive tool there, and no
  code route from a tool to a write that was not already a page's own. The
  write tools live on a second connection — see "The MCP write connection"
  below — and are not registered on this one at all. `get_page_data` reads through an
  in-process GET against this server's own `/api` router — the same function
  that answers the browser, which is what stops the tool drifting from the
  page — and that loopback is GET-only and refuses `/api/engine/*` and
  `/api/inbound/*` by name.
- **`MCP_SECRET` is a path segment, and a miss is a 404.** Anything that is not
  exactly `/mcp/<MCP_SECRET>` — a wrong secret, a deeper path, every request
  when the variable is unset — gets the 404 an unknown route gets, on every
  method, checked before anything else is read. **Never a 401, anywhere under
  `/mcp`** (2026-09-18): a 401 tells a stranger the endpoint is there, and it is
  also what starts an OAuth flow, so a client that gets one goes off to discover
  an authorization server this service does not have. No default, on the rule
  the base ids follow.
- **`GET` opens an event stream and holds it, and refusing it was the bug**
  (decision 2026-09-18, Destiny). This server pushes nothing, so answering
  `GET` with 405 was spec-legal — and it made the endpoint undiscoverable.
  Claude's connector check opens with a `GET`, read the 405 as "could not
  connect", could not then work out how the server signs in, and fell back to
  OAuth dynamic client registration, which fails here because there is no
  OAuth. So `GET` answers 200 `text/event-stream`, writes a comment
  immediately, and sends another every 20 seconds — Render's router closes an
  idle connection, and a first byte is what tells a client an open stream from a
  hang. It carries no messages, which is the truth; it opens, which is what the
  client needs. **Do not cap or age out these streams** (tried and reverted
  2026-09-28): the ~130 held open are long-lived n8n MCP client sessions, and
  each one reconnects about two minutes after its stream ends, so a cap of 40
  turned 130 quiet streams into a burst of ~90 reconnects every two minutes.
  The count is a client-side fact; fix it there if it ever matters. **So n8n's
  agents get a 405 on GET instead** (2026-09-28): they are the only caller with
  user agent `undici`, they reach every tool by POST, and the MCP client SDK
  reads a 405 on GET as "no stream offered" and stops opening one. Claude's
  connector (`Claude-User`) still gets the held stream. **`OPTIONS` answers the CORS preflight with 204** and
  `Access-Control-Expose-Headers: Mcp-Session-Id`, without which a browser
  client cannot read the session id this server issued to it, and **`DELETE`
  answers 204**. All three are behind the same secret check, so none of them
  tells an unauthenticated caller the endpoint is there.
- **Two engine-only ledgers for the agent scorecard** (2026-09-28, Destiny —
  Agent Upgrade Plan steps 2.5 and 3.2–3.4). `bays-asks` (`engine_bays_asks`,
  migration 36) is written by `Bays — Agent Delivery` after every reply, the
  twins' shape, keyed on `Ask ID`; `eval-runs` (`engine_eval_runs`, migration
  37) is written by the n8n workflow `Agent Evals — Runner` (folder Engine
  Evals), one row per case per repeat, keyed on `Result ID`. Neither has an
  Airtable copy, so nothing resyncs them. The scorecard reads Bays' delivered
  and failed counts from the first and the latest run's pass rate from the
  second, where **a case passes only if every repeat passed** (pass^k). The
  golden cases live in the n8n Data Table `agent_eval_set`; the tools cannot
  edit a row there, so **a case is revised by appending a row with the same
  `case_id`, and the newest row wins**.
- **North Star ranks lanes by fixed weights, in code** (decision 2026-09-28,
  Destiny and Jason, #bha-north-star-twin 1790611246.825499).
  `server/src/laneRanking.ts` holds the six weights and nothing else does:
  gates Oct 31 25, blocks others 20, engine leverage 20, commercial impact 15,
  days since it last moved 10 (stale ranks higher), effort 10 (less ranks
  higher); each factor 0–5, score 0–100, ties on lane id, so one question gives
  one order. Days since moved is computed (loops for a work lane, cards and
  research jobs for a commercial LANE-… id); commercial impact is read from a
  commercial lane's cards; the rest are tags in `engine_lane_profiles`
  (migration 38), because nothing records launch dependencies or who waits on
  whom yet. **A tag nobody set scores 0 and is named in `missing`** — never a
  guess. Seeded only with what Jason named. `rank_lanes` (read, both
  connections, in North Star's scope) returns the order with every factor;
  `set_lane_profile` (write connection) sets tags, audited on
  `engine_mcp_writes`. `npm run test:lane-ranking` pins the maths. **From 2 Dec 2026 the launch the first factor scores is the first paid Pilot 1 on the Production-Income Board** (Jason, C0ASMPYQLG3 1796175730.901369); the key keeps its name `gates_oct31`. The tags were refreshed that day from the board's blockers per lane, and `blocks_others` from open loops whose Blocked By names a loop in the lane; each lane's note says what it was set from. Driving
  Research Twin, self-heal and autopay from the ranking is the next step, in
  that order, autopay only once Jason has agreed the rule.
- **Lane health turns the ranking into a loop per lane** (2026-09-28, Jason in
  the same thread). `server/src/laneHealth.ts`, read tool `lane_health` (both
  connections, North Star's scope). Computed at read time, nothing written:
  **research** — a resolved Research Twin job *is* a gleaning (asked, found,
  confidence, limits, needs-depth), states not_started / in_queue / active /
  answered / stale (older than 30 days), and a re-entry signal `first_pass` /
  `deeper_pass` / `none`, proposed only for the top five lanes; **self-heal** —
  open incidents, incidents in 14 days and recurring fault signatures, for
  BAYS, NS, RT and **GENIE** (5 Oct 2026, with its incident key; LOOP-…-3LXR),
  each with its open incidents named (`open`, at most ten, newest first: id,
  severity, subsystem, summary), "not instrumented" for the rest; **logs** — Codex logs whose `Lanes Touched` names the lane, awaiting
  evaluation or evaluated, autopaid null until the rule exists; **convergence**
  — loops raised against closed (status ledger) in 14 days. Research jobs carry
  commercial LANE-… ids, never work-lane tags, so a work lane reaches research
  only through `engine_lane_profiles.linked_lanes` (migration 39), set with
  `set_lane_profile`, empty until somebody links them.
- **One acceptance validator: `server/src/acceptanceEvidence.ts`** (PR #23 merged 10 Nov 2026; PR #25 merged 13 Nov 2026, Destiny, after review; Jason's SOP 926a5e0e: PR #25 is the single canonical Acceptance-State Contract v0 validator and PR #24, the standalone checker, is superseded and never lands). Hardik's, contract `bha.acceptance_evidence.v2`, pure, with one caller, `check_acceptance_evidence` (below), which saves no acceptance record: every pairing of runtime state and closure state blocks until Jason lists the allowed ones, `acceptance_pass` true is always refused, COMMERCIAL_OK needs Jason as `approver_id`, and nothing it returns allows, authorizes or charges. The evidence field names (`contract_evidence_refs`, `implementation_evidence_refs`) are accepted; the `actor_id`, `gate_id` and delegation formats stay proposed until the trusted writer is built (LOOP-1794326998164-O7CU). A second validator is never added beside it. `npm run test:acceptance-evidence`.
- **The validator's first caller: `check_acceptance_evidence`** (13 Nov 2026, Destiny — Jason's 5% hold on CODEX-20261113-destiny-arupi-genie-cutover-readback-fix: "one real production event for it, logged"). `server/src/acceptanceCheck.ts`, the tool on the write connection (no agent's scope, refused on any agent token, Destiny or Jason, audited kind `acceptance`) and `POST /api/engine/acceptance-check` (`x-dashboard-key`, `body_b64` accepted, the same handler). It runs one record through `acceptanceEvidence.check()` exactly as merged, checks the references this database can settle (the charge-gate decision and its Slack message, approver and recorder; the loop; each EV held and not a test) and names the ones it cannot, then writes one `acceptance_evidence_checked` event keyed on the record's sha256 (the same record twice is one event). **It saves no acceptance record and authorizes nothing**: it is not `acceptance_evidence_recorded`, which stays reserved for the trusted writer (LOOP-1794326998164-O7CU), every authorizing field is the literal false, and the event type is in `IN_PROCESS_ONLY`. `npm run test:acceptance-check`.
- **CI runs the acceptance tests on every pull request and every push to every branch** (every branch from 30 Nov 2026, Jason: missing CI coverage is a defect in itself) (21 Nov 2026, Hardik's PR #27, reviewed and merged by Destiny; Jason in C0AF7AGC2UV 1794063138.912579: CI only). `.github/workflows/ci.yml`, two jobs: `unit` (npm ci, typecheck, build, test:acceptance-evidence, test:acceptance-check, test:event-ingress, and test:acceptance-decision where a branch defines it) and `database` (test:charge-gate and test:evidence against the job's own throwaway Postgres, each failing if its database half is skipped). It reads the code and nothing else: no secret, no deploy step, no production database. **A green run is evidence about code, never an acceptance decision**, and Render still deploys on its own when main moves, whatever a run says. After a push to main, read the run and fix a red one. Branch protection on main (both checks required) is not set yet; once it is, a direct push to main is refused.
- **One token per agent, scoped on the server** (decision 2026-09-28, Destiny —
  Agent Upgrade Plan step 1.4). `READONLY_SECRETS_NORTH_STAR` (read, 10 tools),
  `MCP_AGENT_TOKEN_RESEARCH_TWIN` (write, 7) and `MCP_AGENT_TOKEN_BAYS` (write,
  19), each list in `AGENT_KEYS` in `server/src/mcp/index.ts` mirroring that
  agent's n8n allow-list. **Add a tool to an agent in both places**, or the
  server refuses it: a call outside the scope is not listed, is refused, and
  is written to `engine_mcp_writes` as `refused` / `out_of_scope`. The token
  decides `engine_mcp_writes.agent` (migration 35) — never anything the caller
  sends. Accepted as the path (`/mcp/<token>`) or as `Authorization: Bearer` on
  `/mcp/agent`; agent tokens are checked before the shared secrets, which keep
  working for Claude's connector as agent null.
  **A person can have a look-only key too** (22 Oct 2026, Destiny):
  `READONLY_SECRETS_HARDIK_AUDIT`, agent `hardik_audit`, read, ten tools
  (`query_postgres`, `describe_schema`, `get_health`, `search_logs`, `list_pages`,
  `get_page_structure`, `get_page_data`, `read_buyer_flow`, `read_engine_events`,
  `read_sop`), for Hardik's independent audit of the Stripe to ledger path from his
  own Claude or Codex. The shared URL carries the write tools in production, which
  is why an auditor gets this instead. `npm run test:audit-token`.
- **A session id is issued on initialize and accepted forever after.** It comes
  back in `Mcp-Session-Id` and the client sends it on every later request.
  Nothing per-session is kept — every tool reads the same source tree and the
  same database — so **an id this process does not recognise is accepted rather
  than refused**: Render restarts on every deploy and after every spin-down, so
  a client's id routinely outlives the process that issued it, and the spec's
  404 for an expired session would be indistinguishable here from the 404 a
  wrong secret gets.
- **Nothing it says about structure is written by hand.** Routes come out of
  `src/App.tsx`, sidebar labels out of `Layout.tsx`, a page's title and purpose
  out of its own `PageHeader` falling back to that page's section in this file,
  its panels out of a scan of the page's own JSX, its data routes out of
  `src/data/index.ts`, and the sources out of `sources.ts` and `mirror.ts` as
  the process holds them. A hand-written map of the interface would be right on
  the day it was written and wrong by the next commit, and a reader acting on it
  could not tell.
- **A tool that cannot answer says why, and nothing is cut silently.** An
  explicit error names what was looked for and where — `get_component` on a name
  declared in two files fails and names both rather than picking one, because
  `LaneView` is two different panels and a wrong answer about structure gets
  acted on. Every capped answer says what the cap was and how to ask for the
  rest, and a payload past the size cap comes back as its **shape** rather than
  as a sample: a fragment read as the whole is the failure worth designing out.
- Every call is logged with its name, its arguments and which connection
  (`[mcp:read]` / `[mcp:write]`) it came in on. **Twenty-two tools on the read
  connection** (twenty-one read, one act — `get_recovery_status` added
  2026-09-23, `find_records` 2026-09-24, `list_n8n_workflows`,
  `get_n8n_workflow` and `read_slack_file` later the same day, then North
  Star's `read_slack`, `read_open_loops` and `get_priority_evidence`, then
  `sweep_airtable_nodes`),
  **forty on the write connection** (those plus the five record write tools, the
  three Drive tools, the two Slack writes `send_nudge` and `post_file`,
  Research Twin's six, 2026-09-24, and the two candidate tools
  `draft_pattern_candidate` and `register_pattern_candidate`, 2026-09-25), and **every one of them carries MCP annotations**
  (decision 2026-09-20, Destiny), because the spec's default for a tool that
  declares none is *potentially destructive* — twelve read-only tools that
  said nothing about themselves were being offered to every client as though
  any of them might delete something. The figures above were last counted with
  the candidate tools (2026-09-25); read tools added since are described in their
  own sections rather than recounted here, among them `read_media_doctrine`
  (T0NO), `read_publication_decision` (VRFK) and `read_doctrine_gap_summary`
  (SE8L).

  Structure and source: `list_pages`, `get_page_structure` (the one that
  matters — it is what lets somebody reason about a page they cannot see),
  `get_component`, `search_source`, `list_data_sources`.
  Live data: `get_page_data` (with a `fields` list of dot paths, so two numbers
  cost two numbers rather than a whole payload), `query_postgres`,
  `describe_schema`, `get_health`.
  Whether the copy is current: `get_mirror_status`, `diff_source_vs_mirror`,
  `search_logs`. Records: `find_records` (below). Recovery: `get_recovery_status` — the same plan as
  `GET /api/engine/recovery/plan` plus the last batch, calling nothing. And
  `resync`, the one tool that acts.

- **The second half was built because two real faults were slow to find**
  (decision 2026-09-20, Destiny). Both were diagnosed through this server and
  both took longer than they should have. Pay Tracker showed nothing because an
  n8n workflow had written no rows into Airtable — four calls here and two
  elsewhere, because nothing could compare a source against its mirror. Then,
  after the upstream fix, the page *still* showed nothing, because the mirror
  only fills when somebody presses Resync; the server reported that correctly
  and uselessly, having no way to press it. So: `get_mirror_status` answers
  "which kinds are empty, and is that stopped or merely unread" for all
  eighteen kinds in one call, `diff_source_vs_mirror` settles one kind against
  Airtable and names the record ids on each side, and `resync` runs the page's
  own code path rather than a second copy of it — **one run per pass per 60
  seconds**, and a second call inside that window is told "ran N seconds ago"
  rather than queued, because a queue turns an impatient client into a load
  test on somebody else's API.
- **`query_postgres` is read-only in three independent ways**, because one
  would be a single point of failure on a tool a model drives: the statement is
  parsed and refused unless it is exactly one `SELECT` or `WITH` with no
  writable CTE and no second statement; it runs inside
  `BEGIN TRANSACTION READ ONLY`; and the transaction is rolled back
  unconditionally, success or failure. A 5-second `statement_timeout` is set on
  the transaction, and the row cap (100 by default, 1,000 at most) is applied as
  a `LIMIT` in the wrapping query and **stated in the answer as a floor, not a
  total** — a capped read says how many it fetched and that there are more,
  never a count it did not actually make.
- **Output is budgeted, and that is a correctness rule rather than a courtesy.**
  A tool answer lands in a context window, and every token spent on rows nobody
  asked for displaces reasoning about the fault. So every tool defaults to
  summaries and counts and makes the caller ask for rows: `get_mirror_status`
  answers in counts and verdicts, `diff_source_vs_mirror` names at most ten
  record ids per side and says the difference in full, and `search_logs`
  distinguishes "nothing matched" from "this process has only been up four
  minutes" rather than letting an empty result read as silence upstream.

**The write gate: preview, then token, then act once** (decision 2026-09-20,
Destiny). `server/src/mcp/gate.ts`. It is **scaffolding, shipped ahead of the
first tool that needs it** — nothing destructive goes through it today, and
`resync` deliberately does not use it, because re-reading rows from a source
this dashboard already reads is not a change anybody needs to approve. It is
here so that the first real mutation does not have to invent the shape, and so
that the shape is tested before anything depends on it
(`npm run test:gate`, eight assertions).

It is **enforced on the server**, not in a client's confirmation dialog and not
in the model's judgement: both of those change with which client is connected
and what a model decides in the moment. A mutating tool called without a token
performs no change, and the only thing that can mint a token is a preview this
process computed.

- **The token is bound to a digest of the whole operation** — the tool, the
  target, the changes, and the record as it is *now*, hashed whole. Not just
  the fields the change names: a token minted against a row somebody has since
  edited stops matching, which is how "it changed underneath you" is detected
  rather than assumed.
- **Sixty seconds, one use.** Long enough to read a preview, short enough that a
  stale one cannot act. The caller may ask for a shorter window; the knob is
  clamped so it can only ever shorten, never extend.
- **Four refusals, each with its own name**, because they want four different
  next moves: `token_expired` (wait and re-preview), `token_used` (stop and read
  what already happened — it is refused rather than repeated, so a retry cannot
  double-apply), `record_changed` (re-read the record; the change was computed
  against values that are no longer there) and `token_unknown` (including a
  token spent by the wrong tool, and every token outstanding when the process
  restarted). A single "invalid token" would collapse all four into a shrug.
- **A create requires an idempotency key**; an update does not, because setting
  a status twice leaves it set. The claim is a partial unique index on
  `(tool, idempotency_key)`, so two identical creates racing cannot both
  insert — the loser reads the winner's row and replays its result.
- **`engine_mcp_writes` records every outcome, refusals included.** Tool,
  arguments, digest, token, idempotency key, target, before, after, outcome,
  detail, actor. A preview is deliberately *not* logged: a preview is not a
  write, and a log that records intentions beside actions stops being a record
  of what happened. The audit write **throws rather than swallowing** — if the
  change cannot be recorded it does not happen, the opposite of the Early Access
  notification hop and deliberately so: a lead nobody announced is still a lead,
  but a mutation nobody recorded undercuts the premise that these tables are the
  record.

The two calls, worked through, so the next tool added through the gate does not
reinvent the shape. Call one names no token:

```
tools/call  set_lead_status  { "id": "c6e2fae0-…", "status": "contacted" }

{ "status": "preview",
  "tool": "set_lead_status",
  "target": "engine_vfarm_leads c6e2fae0-…",
  "changes": [ { "field": "status", "current": "new", "proposed": "contacted" } ],
  "token": "4f1c…", "digest": "9ab3…",
  "expires_at": "2026-09-20T14:02:31.000Z", "expires_in_seconds": 60,
  "note": "Nothing has changed. Call set_lead_status again with token=\"4f1c…\"
           to make exactly this change. The token is good for 60 seconds, works
           once, and stops working if the record changes in the meantime — re-run
           without a token to get a fresh preview." }
```

Call two carries it, and the server re-reads the record before spending it:

```
tools/call  set_lead_status  { "id": "c6e2fae0-…", "status": "contacted", "token": "4f1c…" }

{ "status": "applied", "target": "engine_vfarm_leads c6e2fae0-…",
  "changes": [ { "field": "status", "current": "new", "proposed": "contacted" } ],
  "audit_id": 41 }
```

The re-read is the point: `redeem` is handed an operation built from a **fresh**
read, never from the preview. Passing the preview's own operation back in would
compare a value with itself and prove nothing.

**The MCP write connection: guarded writes, one write path** (decision
2026-09-24, Destiny). The dashboard is the record for every engine table, and
Destiny (through Claude) and the Bays n8n Agent both need to create, change and
archive records directly, with the checks the Bays Tools Router enforces.

- **Two tokens.** `/mcp/<MCP_SECRET>` is the read connection and is unchanged.
  `/mcp/<MCP_WRITE_TOKEN>` is the write connection: every read tool **plus**
  `list_writable_kinds`, `create_record`, `update_record`, `archive_record` and
  `delete_record`. On the read connection those five are **not registered** —
  not listed, and a call to one is "no such tool" — because a tool a client can
  see is a tool a model will try. A miss on either is the same 404.
  **In production the two are one URL** (decision 2026-09-24, Destiny):
  `MCP_WRITE_TOKEN` is set to the same string as `MCP_SECRET`, so the connector
  already in Claude (`/mcp/<MCP_SECRET>`) *is* the write connection and a tool
  refresh brings the write tools in, rather than a second connector. The boot
  line says `ONE URL` when that is so. Set them apart again and the read URL
  goes back to never listing a write tool.
- **One write path, not two.** The bodies of `POST /api/engine/:kind`,
  `PATCH /api/engine/:kind/:id` and `PATCH …/by-natural/:natural_id` moved into
  `server/src/engineWrite.ts` (`postRecord`, `patchRecord`, `resolveRow`), and
  the routes and the write tools **both** call them: the natural id,
  `created_time`, `source = 'engine'`, the status ledger and the
  `engine_writes` line happen identically whichever door a write came through.
  On `engine_writes` an MCP write is endpoint `mcp:<tool>`, key
  `MCP_WRITE_TOKEN`. There is no new write SQL except the one hard delete,
  `mirror.deleteRow`, which keeps the whole row in `record_deletions` first,
  like every other delete here.
- **The guards are ported, not reinvented**, into `server/src/writeGuards.ts`,
  from the Tools Router's own Code nodes (`LOL - Prepare Loop Fields`,
  `LOL - Score Candidates`, `UOL - Merge Updates`,
  `LBP - Normalise Pattern Fields`) and the Conversational Agent's
  `Flag_Pattern_Candidate`. Loops: the locked lanes
  (`RT, NS, VFARM_HARDWARE, KIOSK, CAD_API, MEDIA, GENIE, CST, BAYS, CAPITAL,
  SELF_IMPROVEMENT, UNASSIGNED`; SELF_IMPROVEMENT from 6 Dec 2026, Jason owner, Destiny executor,
  C0ASMPYQLG3 1796490271.605749; anything else UNASSIGNED on create and refused on update); the
  lane-owner map, a blank or Bays assignee falling to the lane owner and only an
  ownerless lane to Destiny; the **lane-owner rule** (from 2 Dec 2026, Jason, C0ASMPYQLG3
  1796232841.990779: a loop is assigned to its lane owner, and an assignee who is not the owner is recorded as
  `working_builder`, a new field name, with the owner as assignee, never refused; `confirmed_assignee` keeps the
  named assignee only on an explicit override; the loop panel shows the working builder); the **duplicate gate** against the assignee's
  Open and In Progress loops — tokens over two characters less stopwords, the
  higher of Jaccard and containment, top three (`possible_duplicate` unless
  `confirmed_new`), a candidate counting only where **score ≥ 0.35 and (at
  least 3 shared meaningful words or score ≥ 0.6)**, with `test, agent, bays,
  check, run, build, update, new, add` added to the stopwords (2026-09-24,
  Destiny: "Dry-run connectivity test from Bays agent" was refused as a
  duplicate of three unrelated loops at 0.4 on generic words alone — the n8n
  `LOL - Score Candidates` node still has the old rule and should be brought
  in step); **update permission** (`requester_user_id`
  required; `U0AEW3TBYH1` and `U0A9V97949F` change any loop, anyone else only
  their own or an unassigned one); `LOOP-<ms>-<4>`. Patterns: `LBP`'s cleaning,
  checklist join, Moderate default, `created_at`, `BP-<SYSTEM>-<ms>-<4>`.
  Candidates: refused by name (case- and punctuation-blind) unless
  `confirmed_new`, Status Proposed on create, `CAND-<ms>-<4>`. Every kind:
  required fields, fixed vocabularies, control characters stripped, and
  **`create_record` never overwrites** — a natural id already held is refused
  and `update_record` named. A refusal writes nothing.
- **`find_records`, one structured read for every writable kind** plus
  `layer0` (2026-09-24, Destiny), replacing the six n8n read tools the Bays
  agent used. Read only and registered with the read tools, so **both**
  connections list it and a connected client picks it up on refresh.
  `filters` (exact, a value or a list, on a blob field or `id`, `natural_id`,
  `builder_id`, `lane_id`, `table_id`), `search`, `status_not`, `order`
  (`newest`, `oldest`, `status_age` — In Progress, Open, oldest first within
  each, the router's order), `limit` (20, at most 100), `offset`. **The search
  is `RML - Format My Loops`' own**: its tokeniser (splits on spaces,
  underscores and hyphens) and stopwords, a row scoring the share of the
  search's words its text contains, rows at nought dropped, best first. Loops
  search `What`, `loop_id` and `lane_tag`; the other kinds their title field,
  the field beside it that carries the substance, and their natural id.
  **Loops are one row per `loop_id`**, the most recently written, as
  `countOpenLoops()` counts. Counts by status, lane and builder are over the
  whole filtered set. **An unknown field or a value outside a field's
  vocabulary is applied and warned about**, never dropped. Each call is logged
  to `engine_writes` as `read` (endpoint `mcp:find_records`), beside n8n's own
  lookups — not to `engine_mcp_writes`, which is the record of changes.
  `page_url` is under `PUBLIC_DASHBOARD_URL`, defaulting to
  https://dashboard.bhanetwork.org.
  **On codex, a `natural_id` filter also matches the Codex Entry ID** (7 Dec 2026, Destiny): Codex rows are keyed on the Submission ID, so a lookup by the CODEX- id answered total 0 for an approved log.
  **A `builder_id` filter takes a Slack id as well as a name** (4 Nov 2026, Destiny): an id on the
  roster also matches that builder's name, and a Slack id nothing is held under answers a warning,
  never a quiet nought.
  **Long field values are cut** (2 Nov 2026, Destiny — agent upgrade, token cost): at 400
  characters in a list and 4,000 for one row, each cut value saying how much was cut, and
  `fields_cut` on the answer. `fields: [names]` returns those fields whole (other long ones left
  out), `full: true` every field whole. A Codex search had returned twenty whole transcripts, and
  every one rode along on each later step of Bays' run. `list_decision_watches` likewise returns
  each watch short (no history or how_it_moves), 15 by default and 40 at most, and `watch_id`
  returns one watch whole.
- **A watch can wait on upstream work** (6 Dec 2026, Destiny — LOOP-1796135243687-XC83; Jason in D0ADPRRQW5C 1796133129.574059). `waits_on` (migration 231) holds one DW-, LOOP- or TASK- id, set or cleared with `set_watch_upstream` (write connection, the owner, whoever asked, Destiny or Jason). While it is open nothing is posted, the post queue skips it and it is never overdue; the thread is still read. When it closes the sweep releases the watch and the full wait starts again from then. Refused: not found, already closed, itself, a watch waiting on it. `npm run test:watch-upstream`.
- **A duplicate close leaves one watch open** (29 Dec 2026, Jason in C0ASMPYQLG3 1798579350.933089, after YBTK and
  4Q6V were each closed as a duplicate of the other). `decisionWatch.close`: when the proof of a cancel names a DW- id,
  or the reason says duplicate or folded, the named survivor and the watch are locked together in id order and the
  close is refused `survivor_not_open` unless a named survivor is `watching`; a duplicate naming no DW- id is
  `survivor_required`. The dry run runs the same check without the lock. `npm run test:decision-watch`.
- **Every watch is read, paged, and checked against the closure SOP** (26 Nov 2026, Destiny — Jason in
  C0ASMPYQLG3 1795642017.292079; SOP 81cd9c04, "Decision Watch closure standard"). `decisionWatch.read` read
  the newest 300 rows, so with 588 held the older open watches were never read (Genie saw 126 of 153); it reads
  every row now. `list_decision_watches` takes `status`, `watch_ids` (a list or comma string, at most 50),
  `limit` (at most 100), `offset` and `full` (each watch whole but its history), and answers `count`,
  `next_offset` and `not_found`. A `held:` line is the daily pacing, not a fault: `problem` is only a real
  fault, `held` the pacing note, and the state reads "watching, reminder waiting its turn".
  `classify_decision_watches` (`server/src/watchClassify.ts`, read only, in Bays' and so Genie's scope) puts
  every watch in one state: closed_with_proof (the close names a link or record id, or a moved close on its
  record), superseded (folded into another DW-, named), open, and the two that break the SOP,
  closed_without_proof and escalated. An open watch is stale when its linked loop is Closed, its owner is in
  `FORMER_BUILDERS`, or it has been quiet `STALE_QUIET_DAYS` (14) and is not snoozed. Counts per state, a
  summary per owner (`follows_sop`), and the watches needing action, paged. Genie's planner reads both tools
  at 40,000 characters and its instructions say to page with `next_offset`. `npm run test:watch-classify`.
- **Eight writable kinds**: loops, codex, patterns, pattern_candidates,
  commercial, rt-jobs, lane_backlog, builder_profiles. `list_writable_kinds`
  reads their columns and row counts from the database and the values each
  select field actually holds, beside the rules. Incidents, pay, the twins'
  ledgers and the registry are not writable over MCP.
- **A candidate becomes Registered on the register path only** (2026-10-06,
  LOOP-1791233664168-BCYK). `update_record` refuses `Status: Registered` on
  `pattern_candidates` with `use_register_path`; only
  `register_pattern_candidate` and the page's Register button set it, because
  they also save the pattern, ingest it, make the Doc and announce it. Guard
  `register_path_only`.
- **A candidate's pattern is saved on the register path only** (2026-10-08).
  `create_record` kind `patterns` is refused with `use_register_path` when a
  Proposed or Approved candidate has the same name (case- and punctuation-blind),
  guard `candidate_register_path`; `candidateActions.register` is the one caller
  let through. `register_pattern_candidate` takes `existing_pattern_id` for a
  pattern already saved by mistake: nothing is created, the saved pattern is
  announced, linked and the candidate handed off, refused unless the names
  match. Both candidate tools are in Bays' scope from the same day.
- **A pattern edit is sent to BHARAG again** (2026-10-15, Destiny — D2). A
  created pattern keeps the id of its BHARAG copy as `bharag_doc_id` (with
  `bharag_ingested_at`; new field names). When `update_record`, or n8n's
  `PATCH /api/engine/patterns/…`, changes any field the BHARAG document is
  written from (`touchesPatternText`), `reingestPattern` sends the new text
  and only then removes the old copy, so BHARAG is never left without one; the
  old copy is the row's `bharag_doc_id`, else the workspace document whose
  `metadata.pattern_id` names the pattern. An edit to bookkeeping fields alone
  sends nothing. The outcome rides on the answer (`reingested_to_bharag`,
  `bharag`) and never fails the edit: a refused ingest leaves the old copy and
  says BHARAG is stale. `reingest_pattern` (write connection, no agent's
  scope) does it for one pattern on demand, for edits made before this. The
  pattern's Google Doc is not rewritten. `npm run test:pattern-reingest`.
- **A pattern keeps its Google Doc** (2026-10-06). When `create_record` makes
  the Doc for a pattern it writes `doc_id` and `doc_link` back onto the row
  (new fields, nothing renamed); the Build patterns panel shows the link.
  Migration 60 backfilled older rows from `engine_mcp_writes`. Patterns the
  n8n extractor writes do not report a Doc id yet.
- **Archive is only where a page already draws an archived state** — loops,
  `Status = Closed`. Candidates are Proposed / Approved / Registered / Declined
  (Declined added 2026-09-24, set from the Build patterns page) and no
  kind but loops has a closed state, so `archive_record` refuses the others by
  name rather than inventing a status the pages would show as "Other".
  **Hard delete** needs `confirm: "DELETE <natural_id>"` exactly, and is
  refused for `codex` (the Codex page's typed-id delete is its only way out).
  **One exception** (2026-10-11, Destiny): a codex row Jason has not
  reviewed and nothing has processed (no `Codex Entry ID`, no `Processed At`,
  no `Jason Reviewed At`, status not Approved or Input Added) can be deleted
  here with the same confirm, for a duplicate submission or a test. That
  includes a real log still waiting on review, so the reason must say why. A
  reviewed or processed log is still refused.
- **`ingest_codex_record`** (10 Nov 2026, Destiny): a Codex row created with no Summary or Layer 2 review is never ingested (create_record ingests on create only), as Codex 464, the Tomatoes-first seed run, was not. This tool sends the row as it stands to Bays' Codex workspace, writes `BHARAG Doc ID` and `BHARAG Ingested At` (new field names) on the row, and refuses a row already carrying one. Destiny or Jason, refused on any agent token, `dry_run`, audited kind `codex`.
- **`delete_codex_doc`** (11 Nov 2026, Destiny): removes a Codex entry's BHARAG document(s), which the Codex page's delete and `delete_codex_log` leave behind, for a test or duplicate log. Every Codex-workspace document whose metadata `codex_entry_id` is the entry; confirm `DELETE <Codex Entry ID>`, a reason, Destiny or Jason, refused on any agent token; each document's whole text on the audit line first and each id read again to prove it gone. `server/src/mcp/sopTools.ts`, audited kind `bharag_codex`. `npm run test:codex-doc-delete`.
- **`dry_run: true`** runs every guard and returns what would be written.
- **Destiny's hardware-pay SOP as code** (7 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796660616.077389, gate BG-1796661501917-FLIO extending SOP 1a8ec9d1, with 53fe491c's share-of-day wording). `server/src/hardwarePaySop.ts`, read tool `run_hardware_pay_sop` (both connections, Genie's scope): "run Destiny hardware-pay SOP on loop X". A loop not in VFARM_HARDWARE (or tagged HARDWARE_PAY) is refused out_of_scope with no check run. Then: the lane owner must be the assignee (a mismatch fails naming both); evidence is EV records on the loop and Slack files, or a line naming the loop, posted by its executor or owner in its Source Link thread, its `Proof Thread` field (a new field name) and any threads passed, Drive links counted and never accepted; each item in the loop's `Done Definition` (a new field name, `[{item, kind: photo|video|text}]`, else read from its What plus a one-line summary) is matched by kind and every missing one named. It answers pass or fail, the held pay found for the loop, and a suggested note: HOLD, PARTIAL RELEASE (the held share in proportion to the items met, to 5%) or FULL RELEASE (all checks pass and the owner settled). It changes no pay and no loop; Destiny writes the note and Treasury acts on that. Every run is one `hardware_pay_sop_run` event. `npm run test:hardware-pay-sop`.

**`reject_approval`, an engine approval card denied with a reason** (7 Dec 2026, Destiny — Jason in C0CPX8TMR1B 1796655595.458059: "apr_reject(apr_id, reason) tool for Jason/Destiny"). `server/src/mcp/approvalTools.ts`, write connection, in Bays' and so Genie's scope, intent-checked: denies one APR- card through `approvals.decide`, the card's own Deny (one-statement claim, the card rewritten showing the reason as its why, the asker told, one `approval_decided` event). Destiny or Jason as requester only; a reason of 8 characters or more; a GAP- id is refused (Genie's own card denies those). Audited kind `approvals`. **The record check reads a Monitoring Twin incident id** (same day; INC-VFARM.SENSOR-1796653861188-881S read as not on record): `twin_incident` (`INC-<x>.<y>-<ms>-<4>`) is looked up as the `execution_id` of the ledger incident that carries it and answers with its `ledger_id`, so Genie reads BHARAG by the ledger id. `npm run test:record-check`.

**Governed approval commands** (30 Dec 2026, Destiny; Jason in C0CMPB01EQN 1798644233.567129). `server/src/approvalCommands.ts`, migration 272: `APPROVE_ARCHITECTURE` (loop_id and/or card_id), `SET_DOCTRINE_STATUS` (gleaning_id plus its loop or card), `APPROVE_MILESTONE_PATH` (milestone_id and loop_id, card_id and gleaning_id where they apply), each with expected_status, new_status, constraints, gates and why. States: PROPOSAL, APPROVED_NOT_IMPLEMENTED, DOCTRINIZED (needs a held, non-test EV id). `apply_approval_command` (write connection, Genie's scope) takes only a Slack message link: the server reads the message and the approver is its author, Jason or Destiny. Every target must stand at expected_status or nothing is written; a repeat of one message writes nothing; a message with no command answers "No state change applied; use APPROVE_* command with explicit targets for this to be recognized." Status lives in `Architecture Status` on a loop or card (refused on every other write door), `engine_gleanings.doctrine_status` and `engine_milestones.approval_status`; each command is a row in `engine_approval_commands`. `read_approval_state` reads them. `npm run test:approval-commands`.

**A loop closes itself once its decisions are on record** (12 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1797035299.352429, APA3: Jason decides, the system applies the closure). `server/src/decisionClose.ts` (pure) and `engineWrite.closeOnDecisions`. A loop may list `Decisions Needed` (a new field name, short names, a list or a ";" string). A decision is a `decision_log` entry by Jason or Destiny (the bracketed author, or "Genie, per Jason") reading `DECISION <name>: <text>`; the newest per name stands; a builder's line never counts. When a write adds a decision or changes the list (never a status change alone, so a reopened loop stays open) and every name is decided, the engine closes the loop through the same patch path with Close Why, Close Evidence (the references the decisions name, else the log's) and Close Assumptions, a dated "(engine, closed on decisions)" entry and one `loop_closed_on_decisions` event, under the same rules as any close: closeRationaleCheck, a Closure Bar answered by "DECISION Closure Bar: met" or the new bar, and the proof type on a watched builder's loop. `update_record` answers `decisions` {needed, decided, missing, closed, blocked}. A loop with no list is never touched. `npm run test:decision-close`, and mcp-write 5b.

**A loop's closure bar is answered when it closes** (2 Dec 2026, Jason on 1YA9, C0AD3PM603T 1794933225.061989). A loop may record its bar in `Closure Bar` (a new field name). Closing it (`update_record`, `update_records`, `archive_record` with `bar_outcome` / `bar_change`) is refused `closure_bar_unanswered` unless the same write sets `Closure Bar Outcome`: `met`, or `changed` with `Closure Bar Change` saying the new bar and why (20 characters or more). `writeGuards.closureBarCheck`, pure. The page's own close is not held yet. **A CST build is production-ready only with an evidence record**: `record_genie_build`'s production stage on a build whose lanes (the gate's, else its words) include CST needs `evidence_id`, an EV- held and not a test (`buildGate.cstEvidenceBlocker`, SOP cf2845c5). `find_records` with kind `evidence` points to `read_evidence`. `npm run test:closure-bar`.
- **Proof type on every close, on the card, and every Monday** (5 Dec 2026, Destiny — what he promised Jason in DM D0AF0DG8ZPY 1796405808.603679: Kavin and Jegan watched on it for 2 to 4 weeks, no penalty). `server/src/proofRule.ts` (pure, `WATCHED` is the one list) and `server/src/proofWatch.ts`. **Closes**: on an agent token, `update_record`, `update_records` and `archive_record` refuse closing a loop whose working builder (else assignee) is watched unless the write (or the archive reason) names test_forced or live_natural and a proof (a link or a record id; the loop's own id never counts), `proof_required`; a person on the connector is let through with a `proof_type` note. `close_decision_watch` on an agent token refuses a watched owner's watch unless the reason or proof names the proof type (`proof_type_required`). **The card**: a sweep every 5 minutes marks Jason's review card of every Pending log from 1 Dec 2026 (no Reports, no former builders) with no proof type ("Proof type missing for this log" and a "Nudge for proof type" button, `engine_approval_approve` with value `PTN-<row id>`, after the review's own buttons) and redraws it with the proof type once it lands; each state is drawn once (`proof_type_card_marked`, 15 cards a pass). **The nudge**: Destiny or Jason only; Bays posts in the builder's log channel tagging them with the log's link and DMs a pointer; one per log per UTC day (`proof_type_nudged`, deleted if the post is refused); the builder's reply there naming the proof type is written onto the log (`Proof Type Answer`, `Proof Type Answered At`, `Proof Type Answer Link`) and thanked, one `proof_type_answered` event. **The Monday DM** to Destiny from 07:00 UTC, once a week (`proof_watch_weekly_sent`): for each watched builder, last week (Monday to Sunday UTC) and the three before: logs with no proof type, loops closed without proof type and proof, watches escalated and open ones quiet 14 days; the clean streak and the 2- and 4-week marks; 2 or more missed weeks of 4 flagged as lane health. `GET /api/proof-watch` is the dry run (the report and the cards that would change). It changes no pay and closes nothing. `npm run test:proof-watch`.
- **Check before build, and P1 "this slips", on create_record and update_record** (5 Dec 2026, Destiny — LOOP-1796309798841-7UTG; Jason in C0ASMPYQLG3 1794986400.960859, gates BG-1796309018686-EDVU and BG-1796308632461-WRY3, SOP a57e913f). `server/src/buildRecordGates.ts`, run after the Tools Router guards, so every agent and the connector meet it. **EDVU**: a new loop or commercial card whose text reads as build work (`readsAsBuild`) opens only with `build_choice` (new, extend, fork, use_existing), `extends_pattern` (an id, for all but new), `net_new_reason` (20+ characters, for new), `commercial_job` (10+) and `scope` (software or hardware); `reuse_check` is filled by the server from `reuseCheck.check`, never typed; at a word match of 70% or more, new is refused unless Destiny or Jason write `edvu_exemption`. Work that is not a build says so in `not_a_build` with a reason (15+). **WRY3**: a P1 loop (its What names P1, P1.0 or Pilot 1, or `p1: true`) created, reassigned (assignee or working_builder changes) or made P1 needs `this_slips`: a held LOOP- or TASK- that slips, not itself, or "nothing slips: <why>"; the refusal carries the assignee's open P1 count. No backfill: an update that does not reassign is never gated. Each refusal is one `edvu_build_blocked` or `p1_this_slips_blocked` event (none on a dry run). n8n's own POST /api/engine/loops is not gated. `npm run test:build-record-gates`.
- **A decision is appended, never written over** (23 Nov 2026, Jason in C0ASMPYQLG3 1795434107.741089). `update_record` takes `append: { field: entry }`: a field not there becomes a list of the entry, a list gets it at the end, a text value becomes the first item; anything else is refused. Loops carry decisions in `decision_log`, each entry `YYYY-MM-DD (Name): <text>`. `appendTo` in `mcp/writeTools.ts`, `npm run test:update-append`.
- **A few passages in a long field are cut, never the field resent** (26 Nov 2026, Destiny — HSJ6: Genie resent a 5,763-character research field rewritten from memory three times, rewording it each time). `update_record` takes `replace: { field: [{ find, with }] }`: exact text, applied by the server to the field as it stands, every place it appears; `with` empty or left out removes it; a find that is not there refuses the whole call (`replace_not_found`). `replaceIn` in `mcp/writeTools.ts`, `npm run test:update-append`.
- **An agent names the decision on a loop change with `decision_ref`** (24 Dec 2026, Destiny — ZKO4). `update_record` and `update_records` read it beside `fields` or inside it (`sopRules.liftDecisionRef`); the rule (SOP 8800e110) is unchanged and it is stored as `Last Decision Ref`. Before this, one sent beside `fields` was dropped and the write refused with no hint. `npm run test:sop-rules`.
- **`log_sop` writes specs too** (23 Nov 2026): title `Spec -- spec/<name> v<version>`, metadata `doc_type: spec`, and `tags` on either. A spec is listed and read as an SOP (`isSopTitle`). In Genie's scope from the same day. **Its source link is rewritten, never guessed at** (23 Nov 2026, Jason's Claude Team SOP, refused twice as `bad_source`): `slackSourceLink` takes a workspace link as it is, a `slack.com` link with no workspace, the desktop app's `slack://` link or `"<channel id> <ts>"`, and stores `https://bayshorizonnetwork.slack.com/archives/<channel>/p<ts>`; anything else is refused with the shape it wants and what was sent. `edit_sop` the same. `npm run test:sop-source-link`. **`edit_sop` sets tags in place** (4 Dec 2026, Destiny — Jason, C0AFR4BH9UH 1792517879.363799, LOOP-1796324736299-CV5J): `tags` is the SOP's whole new tag set, written to metadata.tags by the same PATCH, never a re-log; the edit line and the audit line keep the tags before and after, who and why, and the read-back checks them.
- **`read_slack` reads one thread whole** (23 Nov 2026, Destiny: Genie refused to copy Jason's decision word for word because a search cuts each person's message at 1,200 characters). `thread` (a Slack link, a reply link, or "<channel id> <ts>") reads the thread from its root, oldest first, every person's message in full, Slack's &amp; &lt; &gt; escapes undone, and bot posts to 4,000; over `max_chars` (40,000 by default here) bots are cut to 300, then the oldest replies are left out and the answer says so, and a person's message is never cut. DMs are refused. `npm run test:slack-thread`.
- **A background timer is started with `timers.every(fn, ms)`, never `setInterval`** (24 Dec 2026, Destiny). Every timer starts at boot, so on plain intervals about 50 of them ticked in the same second each hour, queued for 8 database connections, and the ones still waiting after 10 seconds failed; the P1 nudge flow missed every pass from 06:50 to 09:50 UTC that day. `every` gives each timer its own place in its period, at most 5 minutes late. `npm run test:timer-spread` (CI) fails on a plain one.
- **Identical page reads share one answer** (23 Nov 2026, the out-of-memory crashes at 10:01, 12:02 and 12:10 UTC). `singleFlight.shared(key, fn)` on /api/overview, /api/open-loops, the records' metrics, stats and monthly, and the Income Board: callers while a read runs join it, and a change on the events bus starts a fresh one. `useData` runs one quiet re-read at a time. `npm run test:single-flight`.
- **BHARAG on create** for codex, patterns and commercial, in the n8n ingest
  nodes' shape (`POST /ingest`, `{title, content, source_type, content_type,
  project_tags, metadata}`), one key per workspace — `BHARAG_CODEX_KEY`,
  `BHARAG_BUILD_PATTERNS_KEY`, `BHARAG_COMMERCIAL_KEY`, no defaults. The row
  and the ingest are reported separately: `saved: true, ingested_to_bharag:
  false` says the record is not in BHARAG and is never full success.
  **A Codex entry lands in Bays' Codex workspace** (decision 2026-10-13,
  Destiny: "it should"): `bharag.ingestKeyVar('codex')` is `BHARAG_SOPS_KEY`
  where it is set, the "BHARAG - Codex" key Bays reads and writes with, and
  `BHARAG_CODEX_KEY` only where it is not. Before this the two keys opened two
  different workspaces, so a log ingested from here was not where Bays'
  Search_Codex looks. The ingest's detail line and `list_writable_kinds` name
  the variable used.
- **Audit**: `engine_mcp_writes`, the write gate's table, extended by
  migration 29 (`access`, `kind`, `record_id`, `natural_id`, `guard_result`,
  `dry_run`, `requester_user_id`). `access` is the brief's "token" column —
  `token` already held the gate's preview token. Every write-tool call lands
  there, refused and dry-run ones included; the line is opened **before** the
  change and closed after it, so a write whose audit cannot be recorded never
  happens. The **MCP writes** tab on Engine health reads the last hundred.
  `npm run test:mcp-write` pins all of it end to end.

**VFARM_CONFIDENCE_SCORING_V0: a commercial card's confidence is counted, banded and gated** (28 Nov 2026, Destiny — LOOP-1795071778245-XHRR, DW-1795072716093-1X6Y; Jason's SOP 8994d8d1). `server/src/confidenceScore.ts`, pure, its numbers in `RULE` only. A 0 to 100 score from what is recorded on the card, never from the model-written `confidence` label (kept as `model_label`, read by nothing): distinct citations ([S1] …) per research pass in `research_gleanings` 5 each up to 40, research passes 10 each up to 20, a recorded `experiment_results` 30, builder logs in `source_logs` 5 each up to 10, minus 10 per open research question (the sources.ts open-questions rule), clamped 0 to 100. Bands: Low under 40, Medium 40 to 69, High from 70. Stored on the card as `Confidence Score` (the whole breakdown) and `Confidence Band` (new field names), worked out on every commercial POST and PATCH in `engineWrite` from the row as it will be after the write, and backfilled once per boot and on `POST /api/engine/confidence/backfill` (`x-dashboard-key`); a card already matching is not written. **Gates**: a write that moves a card into `lane_state` pilot_running or `pilot_state` pilot_live is refused 422 `confidence_gate` unless the card is High with no open questions (a card already in a pilot state is not re-gated by an unrelated edit); `compute_lane_state` answers the same refusal as `ok: false`. **Actuation** needs High and a recorded experiment result; nothing drives actuation from a card yet, so `check_confidence_gate` (read, both connections) is the gate any future path asks first. v0 numbers are Destiny's, Jason's to tune: a change is an edit to `RULE`, a new version, and a BUILD_LOG line. `npm run test:confidence-score`.

**An alert names a backup that failed too** (4 Dec 2026, Destiny — execution 131528). `server/src/fallbackFailures.ts` (pure) and `POST /api/engine/execution-fallbacks` (`x-dashboard-key`, `{execution_id}`): the run read bounded at 24 MB, every node named fallback or backup that failed, its own reason and tries, and one sentence. Bays — Error Handler adds it under What broke, because n8n's Error Trigger carries the primary's error only. `npm run test:fallback-failures`.

**Every incident close is dated and signed** (decision 2026-10-02, Destiny —
Agent Upgrade Plan step 5.1). `engine_incidents.resolved_at` and `resolved_by`
(migration 48) are this dashboard's own record of the close; the blob stays the
ledger's copy and is never rewritten. The page or MCP close writes now and the
actor; the recovery watcher writes now and `recovery…`; a lane's successful
read that stops returning an incident writes the last read that saw it open
and "the ledger (closed upstream by the healer or a person)". The backfill
dated the rows closed before then by that last read with the resolver "not
recorded". `mapIncident` shows the ledger's `resolution_status` while an
incident is open and "closed (no longer open in the ledger)" once it is not —
the stale "open" the 1 Oct re-score found. The scorecard's time-to-resolve
reads `resolved_at` and says who closed them.

**The agent inventory, read from n8n and never typed** (decision 2026-10-02,
Destiny — Agent Upgrade Plan step 5.2). `engine_agent_inventory` (migration
49), one row per n8n Agent, written only by the write tool
`record_agent_inventory` (`server/src/mcp/inventoryTools.ts`, no agent's
scope), which is handed the n8n MCP's `get_agent` result whole — the n8n
public API has no agents endpoint, so that is the only read. `agentInventory.
derive` keeps model, every tool and whether it writes, MCP servers with where
the dashboard token travels (bearer header or URL path), skills, scheduled
tasks, sub-agents, memory and the credential ids referenced, drops the
instruction text (its length and sha256 are kept), and **derives the autonomy
tier in code**: T0 read only, T1 writes all behind approval, T2 writes on
request, T3 scheduled and writes. An MCP tool is a write if this server lists
it on the write connection and not the read one (`tools.mcpWriteToolNames`);
a node or workflow tool by a verb in its name, and the row says which rule
decided. The Agent maturity page shows the table and marks a row stale after
seven days; the owner is declared by the recorder. Unchanged when the config
hash, tools, MCP scope and tasks all match. **A tool held by this server's
approval card counts as behind approval** (2026-10-04): n8n's config says
nothing about the gate in `approvals.ts`, so for an MCP server that is this
dashboard's `/mcp/agent` on a bearer token the three `GATED_TOOLS` are added to
`approval` and named in `server_gated`. `rederiveStored()` runs at boot and
derives tools, MCP scope and tier again from the `raw` config each row already
holds, changing nothing else — for when the derivation changes and n8n has not. **A slim
result is accepted** (2026-10-10): Bays' `get_agent` answer is past 160,000
characters, more than a tool call carries faithfully, so
`scripts/agent-inventory-slim.cjs` takes the long texts out by script (tool
descriptions and bodies, skill bodies, task objectives) and replaces the
instruction text with `instructions_chars` and `instructions_sha256` counted
from the real text. `derive` reads no field the slim form drops, so the row is
the same either way; `raw.slim` says which form was stored. `npm run
test:agent-inventory` pins it, and `AGENT_FILE=` runs it on a real agent.

**The server reads the agent itself** (2026-10-11, Destiny). On 11 Oct the
inventory was not recorded after a Bays publish, because carrying 166,000
characters across by hand is where it goes wrong. `server/src/n8nMcp.ts` is a
client for **n8n's own MCP server** (`/mcp-server/http`, streamable HTTP, so
`fetch` and no dependency) and exports one thing, `getAgent`: initialize, then
one `tools/call` for `get_agent`. **Read only**: nothing else on n8n's MCP
server is reachable from here. `record_agent_inventory` takes **`agent_id`**
(an n8n agent id, `bays`, `north_star`, `research_twin`, or `all`: those three
plus any agent already held), reads the config and records it whole through
the same `inventory.record`, so the tier and the publish check are unchanged.
An agent n8n could not be read for is `ok: false` with the reason
(`not_configured`, `unauthorised`, `unreachable`, `not_found`, `bad_answer`,
`tool_error`), is audited as refused, and its held row is left as it was; an
answer about a different agent is never recorded. `owner` is refused with
`all`: one owner for several agents would re-own every one of them. A handed-over `agent` still
works. **`N8N_MCP_TOKEN`** is the access token from n8n's Settings >
Instance-level MCP > Connect > API key tab: no default, a different credential
from `N8N_API_KEY`, and **generating a new one in n8n revokes the old**, so it
must be updated on Render in the same breath. `N8N_MCP_URL` and
`N8N_MCP_TIMEOUT_MS` are optional. Still a person's tool, in no agent's scope.
`npm run test:n8n-mcp` pins it with no database and no network.

**Agent identity, 2 Oct**: the seven BHARAG HTTP tools on the three agents no
longer skip certificate checks (the dashboard had been verifying
bharag2.duckdns.org's certificate all along), and each agent's dashboard token
travels as `Authorization: Bearer` to `/mcp/agent` from an n8n Bearer Auth
credential (`BHA Dashboard — North Star / Research Twin / Bays`), never in the
URL. **The Slack Signature Gate on all three front doors treats any body with
an `event` object or `event_id` as Slack-shaped**, whatever `type` says — the
parser routes on `body.event.type`, so a forged mention with no `type` walked
past the gate until 2 Oct (production proof: execution 24613 → refused 401 →
INC-BAYS.AGENT-042; real traffic five seconds later passed).

**The twin envelope** (2026-10-11, Destiny — LOOP-1789426955094-3FP4, Jason's
ask of 14 Sep). Every farm in the Monitoring Twin's read (`monitoringData`, so
the page, `GET /api/engine/monitoring-twin` and `read_monitoring_twin` alike)
carries `envelope`: `farm_id`, `cabinet_id`, `config_hash`, `cad_revision` (23 Dec 2026, UMP6: the CAD
version pinned on that config; a device on another config never takes its farm's), `burn_in_state`
(`not_started` / `burn_in` / `passed`), `worker_health` (healthy / unhealthy,
from `alert_pipeline.status` on the newest snapshot) and `retry_envelope`
(counts). Every device carries the four identity fields (its own, else its
farm's) and every incident its own `retry_envelope`: `self_healed`, `retrying`,
`open` (the healer exhausted, a recovery failed again, or open over
`STILL_OPEN_AFTER_S`, 60 minutes) or `manually_resolved` (29 Nov 2026: the locked
Customer Loop words, Jason in C0AFPJ5S1C1 1789344409.182359; there is no
`needs_human` state, `manually_resolved` is the human signal). **The four identity
fields are read from the snapshot and never guessed**: null, with the source
"not sent by vFarm yet", until vFarm sends them (optional fields in
`docs/contracts/vfarm.md`). A `burn_in_state` outside the three is a 422. No
migration: the snapshot's farm and device objects were already stored whole.
`npm run test:twin-envelope` pins it.

**Evidence rules, and where the cabinet's cycle starts** (2026-10-11, Destiny —
LOOP-1790871612769-IMFX, Jason's locking message of 4 Oct).
`server/src/evidenceRules.ts` holds the rules in code: Coimbatore data is an
agronomy reference only, never cabinet proof; cabinet cycle 1 starts at
first-flower entry; a simulated farm is never the real rack; uptime comes from
the twin's incidents and nothing else. `evidenceBlock()` is returned whole by
both `read_monitoring_twin` and `read_media_doctrine`, so the two cannot word a
rule differently. **Changing a rule is a new Architect Answer and a BUILD_LOG
line.** A crop profile may say `day0` (`transplant`, the default, or
`first_flower_entry`) and `reference_only_stages` (stages that happen outside
the cabinet; a stage is never both). Migration 69 adds
`tomato-dwarf-determinate` v2 from v1's own ranges: flowering days 0 to 9,
fruit set 10 to 44, harvest 45 to 85, from entry at first flower, nursery and
vegetative reference only. `read_monitoring_twin` is in North Star's and
Research Twin's scope, and `read_media_doctrine` in Research Twin's, from the
same day. **The vFarm read follows BP-INFRA-002** (21 Oct 2026, Destiny — LOOP-8AQG,
`server/src/vfarmEvidence.ts`): every farm carries `evidence_status` (live, degraded, absent or
simulated, `reportable_devices`, an instruction and a fallback sentence, the open incidents that
record why), and a read that fails answers `ok: false, degraded: true, raise: true` with the
error and one `vfarm_read_degraded` event, never an empty success. `npm run test:vfarm-evidence`. **A partly wired farm is never smoothed over** (29 Nov 2026, Destiny — Jason's Rule-1 checklist ask on the 28 Nov log): `monitoringTwin.uptimeOf` (pure) gives null when no listed device has ever reported, and when some never reported the figure carries `partial`, `covered`, `never_reported` and `covers` ("Covers 1 of 3 listed devices…"), shown on the page; `test:vfarm-evidence` pins it with the LIVE + never-reported case, and CI runs it (unit job) beside `test:help-pages` (database job, which must reach its failed-delete check: back to draft with a delete that fails names the copy still in the library). Uptime was already counted only from the twin's own offline and
feed-silent incidents at 90 s and 900 s; nothing was changed there.

**A measurement-only, no-code loop closes without a pull request** (30 Dec 2026, Jason on GZ7Y,
C0AFEAEHWR2 1798651879.361119). The loop needs `proof_id` set to a held, current, non-test, live_natural EV and Jason's
signed line `... (Jason): measurement_only_waiver: <loop id> ...` in `decision_log`, which only Jason's requester id may
add on the MCP door (`measurement_waiver` guard). Then SOP 56c788ee passes with no vFarm row named (a named row must
still be readable) and the loop-closure check asks no pull request, as long as none is named on the loop. Software loops
and every other loop are unchanged. `infraEvidence.measurementWaiver`, `loopClosure.measurementOnly`;
`test:infra-evidence`, `test:loop-closure`.

**CAPITAL is a lane** (2026-10-11, Destiny — LOOP-1791470987539-CAFQ; Jason, 8
Oct, #bha-media-twin: "I want CAPITAL wired as a first-class lane now, without
fabricating dates or targets"). It is the eleventh value of `LANES`
(`writeGuards.ts`), `LOOP_LANE_TAGS` (`sources.ts`, `src/data/names.ts`) and
`LoopLaneTag`; a new lane is added in all four or the page and the guard
disagree. It has no entry in `LANE_OWNERS`, so a CAPITAL loop falls to Destiny
and no assignee is refused. Its profile links the two commercial lanes Jason
bound to it: `LANE-VFARM-CRE_OFFICE_HOST_KIOSK` (primary, the Client 2 5-rack
pilot) and `LANE-VFARM-FOUNDING_BUYER_RESERVATION` (secondary, home-cabinet
Early Access). `LANE-VFARM-FOUNDING_ACCESS_INTAKE` is a different product and is
never linked. **No capital target or date is stored anywhere**: Jason's rule is
that none is set until Hardik's two blockers clear.

**The Pilot Resonance Stream, regular updates to pilot buyers** (2026-12-22, Destiny;
Jason's approval in C0AFR4BH9UH `1797967748.754029`, spec BHARAG `03417d33`, LOOP-1797968639395-JCXX).
`server/src/pilotStream.ts`, tools `server/src/mcp/pilotStreamTools.ts`, migration 257.

- **In the stream** needs all four: Form 2 in, a pilot flag set by Jason or Destiny, the lead open and
  not a team test, no stop from the buyer. A team test lead joins only with `test_run`, marked test throughout.
- **Never sent without** the buyer's recorded yes for that address (`/updates/<token>`, or `record_consent` with its
  source), `BHA_POSTAL_ADDRESS`, a clean claim check at that moment, and an Approve click on the exact text.
  Jason alone approves a buyer's first four (`approvals.setApproverRule`), then Destiny, with Jason copied.
- **The words are assembled from cleared lines** (`engine_pilot_anchors`), never written by a model. `HELD` in
  `pilotStream.ts` is the list of lines Jason has not allowed yet (soil, monitored, Assist, offers, dates, test
  rack). Lift one only on his word. Links are public BHA pages or posts only, never the dashboard, never tagged.
- **Timer** `pilot stream`, 15 minutes: enrols, drafts two days ahead, sends an approved one when due, tells Destiny at
  24 hours late and Jason at 72. A failed email is an incident and is never retried by itself.
- **The P1 client email gate** (23 Dec 2026, LOOP-1798055378398-GZ9J, SOP 4dc711f9): `server/src/p1EmailGate.ts`, asked
  inside `intake2.sendEmail` before anything leaves, and by every n8n workflow that emails a buyer (`POST
  /api/engine/p1-email-gate`) before Gmail. A P1 buyer, at any address on their record, is emailed only with (a) their yes
  and its source, (b) the postal address and their stop link in the email, (c) an approved card whose words are the words
  leaving. Any kind but `pilot_update` has no card, so it is refused. Every refusal is a `p1_email_blocked` event and a
  `blocked` row in the touch log (migration 260). A gate that cannot answer refuses. `gate_attempt` proves it on a team test
  lead. **A new way to email a buyer goes through `sendEmail` or asks the route.** It cannot see a person's own mailbox.
- **No silent approval on a protected action** (24 Dec 2026, Jason in C0C36GPEB3L 1798074162.593269, spec 8f363082):
  `server/src/approvalDoctrine.ts`. `WHY_TOOLS` (`send_pilot_touch`, `move_buyer_to_form_2`) always need a written why, as protected
  records do; Genie's cards for a pilot, consent or pricing action do too (`governanceWhy.ts`, read from the call, not the ask), and
  passing a vFarm gate check or Stage 1. **The why is typed in a box on the card** (24 Dec, `approvals.whyInput`): a pop-up depends on a
  trigger id Slack ends after 3 seconds, and the database can stall longer. An empty Approve still opens the pop-up; if it fails, the card is
  redrawn saying how to go on, and it is one `approval_popup_failed` event. Cards show every word (`approvals.pieces`; over 12,000 characters no card is posted).
  After the action the why goes on its loop's `decision_log` with the engine's own constraints, and one `approval_why_recorded`
  event. Pilot touches file on ZTDV. The P1 email gate refuses a card approved with no why.
  **A Render setting change is held too** (24 Dec 2026, Jason in C0AD3PM603T 1798075914.384179): `update_environment_variables` on
  a service in `governanceWhy.PROTECTED_SERVICES` (bha-cst, the dashboard, Genie, bhanetwork-site), or on one the call does not
  name. A new live service goes on that list. An ask that names its loop by its last four ("PY34") files on that loop.
- **A Genie card's typed approval is recorded, never acted on** (24 Dec 2026, Jason in C0ASMPYQLG3 1797703057.243389, 3H8B):
  `server/src/typedApproval.ts`, every 2 minutes. Destiny or Jason reply `APPROVE GAP-...` with North Star, Problem, Alternative
  rejected and Full why lines (or `DENY GAP-...`) in the card's thread; it is checked, kept as one `typed_approval_recorded` or
  `_refused` event and answered there. The file never calls `genieApprovals.decide`: **only the card decides**. Making the typed
  message decide is Destiny's call, after it has run cleanly.
- **A card can be decided on Destiny's word in chat** (25 Dec 2026, Destiny, 3H8B): `decide_card` (`mcp/approvalTools.ts`, write
  connection, refused on every agent token). Destiny chose **one yes per card**: Claude says what the card does, gets a yes or no,
  writes the reasons and decides that one card, `said` and `said_in` kept on the audit line and one `card_decided_on_word` event.
  The reason on record opens with Destiny's words and says Claude wrote the rest. Every rule still holds, because the card's own
  functions decide: `approvals.decide` for APR-, and for GAP- Genie's `POST /api/genie/decide-approval`, the button's own path.
  Always `dry_run` first. `decided: null` means Genie was not heard back from: read the row, never send it again blind.
  `npm run test:decide-card-db`.
- **The one consent request** (23 Dec 2026, Jason in C0AFR4BH9UH 1798061920.754429, SOP 3255c0a9): `server/src/pilotConsentRequest.ts`,
  `pilot_stream` action `request_consent` (a preview unless `source` is `POST CARD <buyer_intake_id>`), migration 261. The one email a P1 buyer may get before their yes. The
  gate reads `card_type: CONSENT_REQUEST` from the approval card, never from the sender, and lifts the yes for that card only: the
  address, the stop link, the exact words and Jason's click still hold. It says "You are not subscribed yet", opens the yes / no
  page, goes once per buyer, and its touch row is `touch_kind` `consent_request` with `approval_id` and `stop_link_id` (the hash, never the link).
- **`engine_pilot_touches` is immutable** (one reply date may be added); consents are append-only. A reply is
  recorded by a person: nothing reads the mailbox. The email is n8n `bVq6EF3sjn0xtOOg`, kind `pilot_update`.
- Test: `npm run test:pilot-stream` (local Postgres).

**Intake-2, the serious-buyer site specification** (2026-10-15, Destiny — Hardik's
contract of 13 Oct and field list of 14 Oct, `VFARM_BUYER_INTAKE.v1`; Jason in
#bha-media-twin the same day: "one opaque link per lead, not a public form; writes to
that lead's existing record; the 31 fields exactly as defined, including the two file
uploads without forcing Google login"). `server/src/intake2.ts`, the page
`server/src/intake2Page.ts`, the fields `src/data/intake2.ts` (labels copied character
for character; a label is the key an answer is stored under, so a change is made there,
then BUILD_LOG, with Jason's yes before a buyer sees it; Hardik is no longer at BHA), migration 76.
- **v2, the NFT leafy-greens list** (25 Nov 2026, Destiny — Jegan's marking in C0ASMPYQLG3
  1795447055.043229): contract `VFARM_BUYER_INTAKE.v2`, 39 questions. Nine reworded for the NFT rack,
  27 and 29 removed, 32 to 41 added (the crop, yield, daylight, hygiene, storage). A question's `n` is
  never reused, so the uploads stay 5 and 31; the page numbers questions in the order shown. Question 6
  is filled in from the lead's own record (`sitePrefill`: a person-set `intake_2_invite.site_prefill`,
  else the organisation and Form A's city, region and country) for the buyer to confirm; migration 159
  set Shibu's street, 401 Main Street, Utica (Jason's Pilot 1 design baseline).

- **The Stage 1 → 2 move is the trigger.** `earlyAccess.moveStage` to 2 calls
  `intake2.issueInvite`; the invite never undoes the move, and its outcome comes back
  beside the lead (`intake_2_invite_result`). A lead already in Stage 2 is sent from the
  lead panel's Send invite (`POST /api/vfarm/leads/:id/intake-2/invite`) or
  `POST /api/engine/vfarm-leads/intake-2/invite` (`x-dashboard-key`, by `buyer_intake_id`).
- **Fails closed**: no `buyer_intake_id`, no valid email, or not in Stage 2 is refused by
  name. Two leads with one buyer id is a 409 naming both.
- **Deterministic ids** from the buyer id's suffix: `VFINT2-INV-…`, `VFINT2-SUB-…`,
  `VFINT2-SEND-…-<n>`. The link is `/intake/<token>`, the token an HMAC of the invite id
  under **`INTAKE2_LINK_SECRET`** (no default; changing it breaks every link sent).
  **Neither the token nor the link is stored**, only its sha256 (unique index); the
  dashboard works the link out again to show it.
- **The email** is n8n's `vFarm — Intake-2 Invite` (`bVq6EF3sjn0xtOOg`, folder vFarm,
  `POST /webhook/vfarm-intake2-invite`, Admin Gmail, from admin@bhanetwork.org). A repeat
  sends nothing (`already_sent`); `resend` sends with the next send id and the same link.
  A send that does not come back with Gmail's message id is stored as failed with the
  reason and shown on the lead.
- **The page is public by necessity and knows a first name and an organisation**, never
  an email or an id. Any link that opens nothing gets the same "not valid" page.
  `GET/POST /api/public/intake-2/<token>` and `POST …/file?field=5|31`.
- **Files**: PDF, JPG or PNG, 15 MB each, 5 per question, 20 per link, uploaded by this
  server into a private Drive folder per lead (under `INTAKE2_DRIVE_FOLDER_ID`, else a
  folder this server makes once and keeps in `meta` `intake2.drive_parent`). Only a file
  uploaded on that link can be named in the answers.
- **Submitted once.** The answers land on the lead's own row (`intake_2`,
  `intake_2_completed_at`) keyed by label, with **one** `serious_buyer_spec_intake_completed`
  event in the same transaction (`serious_buyer_spec_intake_invited` when the invite is
  made). The same answers again are a retry (`already: true`); different answers are a 409.
  Then one post in #vfarm-early-access as Bays, whose outcome is written on the row.
- **Interest only.** The five request checks (feasibility, pricing, ownership, licensing,
  food safety) are never touched: the answers are evidence for them, not a decision.
- **A failure inside the buyer's browser is reported, and a closed lead takes no repeat** (10 Dec 2026, Destiny — Shibu said he pressed submit and nothing reached the server). The Form 2 page now catches a failure while it collects the answers (the button used to stay on "Sending…" with no message), tells the buyer their answers are kept on the device and to reload or reply to the invite, and posts a short report to `POST /api/public/intake-2/<token>/report` (`intake2.reportClientError`): one `intake2_client_error` engine event per buyer per hour with the step, a clipped message and the browser, nothing from the answers; a token that opens nothing is a quiet 404. It sends no Slack alert. Separately, the one-lead-per-email merge in `storeFormA` now reads only an OPEN lead (`closed_at IS NULL`): a sign-up with the email of a closed lead makes a new lead, so it gets its own alert and Stage 2 path instead of becoming a line on a lead nobody works. `test:vfarm-lead-dedup` pins the second.
- **Every send is announced once** (10 Dec 2026, Destiny): the invite and each follow-up post one line in #vfarm-early-access as Bays (`server/src/form2SendNotice.ts`, `intake2.noticeSend`): sent, or "NOT delivered" with the reason. Claimed once per send id (`form2_send_notice` event), never awaited into the invite or the stage move, a refused post is recorded on `intake_2_invite.send_notices` and retried up to 3 times within 24 hours. No link or token is ever in it. `npm run test:form2-send-notice` (unit job) and `test:intake2` (database job).
- **Four emails, one n8n workflow** (15 Oct 2026, Destiny): the dashboard sends a `kind`
  (`invite`, `followup_1`, `followup_2`, `received`) and n8n picks the template. The buyer
  gets a receipt on submit (`VFINT2-RCV-…`, stored as `intake_2.confirmation_email`),
  beside the #vfarm-early-access post.
- **Follow-ups** (`FOLLOW_UP` in `src/data/intake2.ts`, the numbers live there and nowhere else):
  a sweep every 15 minutes, counted from the first invite that went out. Follow-up 1 at 3
  days, follow-up 2 at 7 (and never sooner than 4 days after follow-up 1), Unresponsive at
  14 (and never sooner than 7 days after follow-up 2, and only once follow-up 2 went or
  failed three times). Each step is claimed on the row before it is sent, so two passes
  never send it twice; a failed send is tried again up to three times. Unresponsive writes
  `intake_2_invite.unresponsive_at`, one `serious_buyer_spec_intake_unresponsive` event and
  one post in #vfarm-early-access; a person clears it from the lead
  (`POST /api/vfarm/leads/:id/intake-2/responsive`). Answering, or leaving Stage 2, stops
  everything.
- **Stage 3, paying, is a placeholder** (migration 77). A lead moves there only once its
  Intake-2 is in (Jason, 14 Oct: no one sees Stripe before Intake-2 and the five checks);
  nothing takes a payment, and the tab says so, until Jason and Hardik set the price and the
  Stripe-to-ledger contract. Only the Stage 1 to 2 move sends the invite.
- **The lead list shows where each Stage 2 lead is**: an `intake-2` column with one tag
  (No invite yet, Invite sent, Opened, follow-up 1 or 2 sent, Spec received, Unresponsive,
  Invite failed). Opened is a hint: it is set when the page reads the form.
- `npm run test:intake2` pins it against a local database with n8n, Google and Slack
  stood in.
- **`test_submit_intake2`** (2026-10-15, Destiny: "that form is too long, please test it
  from the dashboard"), `server/src/mcp/intake2Tools.ts`, write connection, no agent's
  scope: one valid answer per question built from `INTAKE2_FIELDS` itself (free text
  starting "TEST"), sent through `intake2.submit`, the buyer link's own function, so the
  answers, the event, the channel post and the receipt all run for real. Destiny or Jason
  only, **only a lead whose email is @bhanetwork.org**, Stage 2 with a link, and
  `confirm: "SUBMIT TEST <buyer_intake_id>"`; `with_file` uploads a one-page PDF to
  question 5 through the link's upload; `dry_run` validates and writes nothing.


**The Stripe to ledger rail** (2026-10-17, Destiny — D4, the internal $1 test under
`VFARM_STRIPE_LEDGER_CONTROLLED_TEST_ACCEPTANCE_V1`; Jason, 17 Oct: wiring and internal
testing only, no live customer payments). `server/src/stripeLedger.ts`, migration 80.
- **The checkout page is Stripe's own hosted Checkout.** Nothing on bhanetwork.org links to
  a payment and `/vfarm` stays `interest_only_live`. A session is made for one lead with
  `client_reference_id` = the lead's id and `metadata.buyer_intake_id` = its buyer id, and
  its link goes to that person only. Stripe returns the buyer to `/checkout/done` or
  `/checkout/cancelled`, which say nothing about any payment.
- **The webhook is the only way a payment reaches the ledger**: `POST /api/public/stripe/webhook`,
  public because Stripe holds no key of ours, locked by `Stripe-Signature` over the raw body
  (five minutes' tolerance). One secret per mode, **`STRIPE_WEBHOOK_SECRET_TEST`** and
  **`STRIPE_WEBHOOK_SECRET_LIVE`**, no defaults; an event whose `livemode` does not match the
  secret that verified it is refused. No Stripe API key is held by this server.
- **One row per Stripe event** in `engine_stripe_events`, keyed on its id: a retry is a 200
  `duplicate` and changes nothing. The ledger is the lead's own `stripe_payment` (paid,
  failed, expired or pending, with the session, intent, amount and events). **Paid is never
  undone** by a later event, a live event never overwrites a test payment, and **a payment
  sets no stage, entitlement, subscriber or reservation.** Each change is one
  `vfarm_payment_*` row in `engine_events`.
- **No silent failures**: a forged or unreadable call is 400 and `stripe_webhook_refused`
  (one alert an hour in the engine alerts channel); a paid session that names no lead, an
  unknown lead or the wrong buyer id is stored `unmatched` and alerted; paid, failed and
  expired post in #vfarm-early-access (`STRIPE_ALERT_CHANNEL`), sandbox posts marked
  "test only". A database failure is a 500, so Stripe tries again.
- **Read-back**: `GET /api/engine/vfarm-payments` (`x-dashboard-key`, `?lead_id=`).
  `npm run test:stripe-ledger` pins it against a local database.

**The charge gate: the two records "can we charge real buyers" waits on** (2026-10-22, Destiny —
Jason on the 22 Oct log, #workflow-logs-destiny 1792686055.908889). `server/src/chargeGate.ts`,
migration 89, `engine_charge_gate`, append-only. Two kinds: Hardik's `acceptance_pass` on the payment
path (green or red) and Jason's `offer_approval` of a live offer (approved or withdrawn, an approval
naming its `scope` in Jason's words). **Real buyers may be charged only while the newest pass is green
AND the newest offer is approved**; nothing recorded is no, a test row never counts, and a change of
mind is a new row, never an edit. **Who decides is in code and in the table's CHECK**: the pass is
Hardik's (`U0BKT6MAW2Y`), the offer Jason's (`U0A9V97949F`); the recorder is that person or Destiny;
`evidence_link` is that person's own Slack message, and Slack must confirm they posted it (Bays, then
North Star's token; unreadable is a refusal). `record_charge_gate` (write connection, no agent's scope,
refused on any agent token; audited kind `charge_gate`) writes one row and one `charge_gate_recorded`
event in one transaction; `read_charge_gate` (both connections) answers with the reason and history.
**One decision is one row** (ROQY, migration 105, unique index `engine_charge_gate_decision`): its
identity is `(evidence_channel, evidence_ts, kind, rail, verdict, test)`. Recording the same decision
again, or twice at once, returns the row already held (`written: false, duplicate: true`, same `gate_id`,
no new event); the same message and verdict with a different `bundle_ref`, `offer_id`, `loop_id`,
`conditions` or `scope` is `decision_conflict`. A different verdict on the same message keeps its own
row, and replaying an older verdict returns its old row, so it never becomes the newest. ROQY calls the
verdict the "decision score"; that reading awaits the loop owner's confirmation.
**The acceptance pass is Destiny's from 28 Nov 2026** (29 Nov 2026, Destiny — Jason in #bha-coordination 1795851174.556059 and 1795906879.154849, after Hardik left: "You are the new owner for the acceptance pass recording"). `OWNER.acceptance_pass` is Destiny (`U0AEW3TBYH1`); a new pass naming Hardik is refused `not_the_owner`; Hardik's rows stand as recorded and each answer names who decided the row it reads (`nameOf`). Migration 169 replaces migration 89's CHECK with `engine_charge_gate_owner`, which allows both ids for a pass. Any change to the payment path needs a fresh pass Destiny records. Wherever this file says the pass is Hardik's, read it as the acceptance owner's.
**`read_buyer_flow` carries it as `charge_gate`**, so Genie and every agent read it with the flow, and a
charge gate it cannot read is "do not know, treat as no". It charges nobody, moves no stage and opens no
checkout. **Jason's offer_approved fields** (23 Oct 2026, #workflow-logs-destiny 1792769106.709119;
migration 94): an approved offer carries `offer_id`, `loop_id` (LOOP-…) and a `conditions` snapshot as Jason set
them, a withdrawal names `offer_id`, and a green pass names the acceptance bundle it rests on (`bundle_ref`,
Hardik's Honest Gate record); approver_id is `decided_by` and the timestamp the row's own. Each approval also
writes one `offer_approved` (or `offer_withdrawn`) engine event in those fields. A newest row missing them counts
as no, and a "no" opens with Jason's sentence "The offer is not approved for live charging yet." **Real Stage 5
reads the gate**: `stage5Payment` needs `can_charge_live` as well as a live payment; a team test lead on a test
payment is unchanged. Not built: the Honest Gate event verifying a live payment, which waits on Hardik's record.
`npm run test:charge-gate`.
**BEFG: Jason's Honest Gate rulings on the gate** (6 Dec 2026, Destiny — DW-1796484756083-375E, spine EV-1796473956387-9C34). A green pass also names `loop_id`, `runtime_verification_status` exactly `runtime_proof` and `contract_version` (IE1O, M6OF), or is refused; a red pass never is; a green pass recorded without them does not count. Every real gate row is copied to a Google Doc and to BHARAG's codex workspace carrying that Doc's link (KJYC, `server/src/chargeGateArchive.ts`, migration 199, `engine_charge_gate_archive`, append-only by trigger); a row whose two copies are not both held does not count toward `can_charge_live`. `archive_charge_gate` (write connection, Destiny or Jason) completes missing copies. NNNO: `test:stripe-ledger` runs in CI; the production 200/409 drill is owed.

**SIT-SELF-001, the Self-Improvement Twin's compliance guard** (8 Dec 2026, Destiny — LOOP-1796547620895-DLT7; Jason in C0ASMPYQLG3 1796685256.497579, contract SOP cfa87020). `server/src/sitCompliance.ts`: `checkDraft` (pure) refuses a draft proposal whose target or change names CHARGE_GATE_OPEN, STAGE1_PASSED, can_charge_live, a relay, an SOP edit or pay, or whose executor is not an active builder (Builder Profiles less `FORMER_BUILDERS`), each refusal with its rule and reason. `check_sit_draft` (write connection, Bays' and so Genie's scope) runs it on Genie's drafts and logs each refusal as one `sit_draft_refused` engine event (lane SELF_IMPROVEMENT); `dry_run` logs nothing. It writes no record and changes no gate. `npm run test:sit-self-001` runs in CI (unit job) on static fixtures (`server/test/fixtures/sit-self-001.json`): the six 5 Dec triage drafts pass, one seeded bad draft per forbidden item plus a departed executor are refused.

**SELF_IMPROVEMENT feedback and planning-run refinements** (8 Dec 2026, Destiny; Jason's v1 contract in C0CMPB01EQN 1796687221.467579). Migration 234. A build gate may carry `lane` and `proposal_ref` (`SIT-SELF-00x:LOOP-...`, the loop held; a SIT-SELF ref is always lane SELF_IMPROVEMENT), set on `start_build` (`buildGate.proposalTags`, pure), and its answer `not_used_category`, `builder_decision` and `usefulness_rating` beside outcome, outcome_reason, decided_by (outcome_by), decided_at (outcome_at) and interaction_id (`record_build_outcome`, `outcomeFields`). `read_genie_builder` with `lane` and/or `proposal_ref` (a prefix) answers those gates paged with the feedback over all of them (`feedbackSummary`: used / not used, categories, choices, decisions, ratings, reasons, and the line "SELF_IMPROVEMENT feedback rows: N"); the agent reads it before the next proposal and never fills it from the generic build trail. **Paging**: `read_genie_builder` and `read_income_board` take `part`, `offset` and `limit`; a list part answers total, next_offset and next_call (`pageList`), and the whole answer names every part's size (`parts`). **SOP short ids**: `read_sop` takes the first 6 or more characters of an SOP id (`sops.matchShortId`): one match is read, several are named. **Run state**: `engine_agent_run_state` (`server/src/runState.ts`), `save_run_state` (write connection, Bays' and so Genie's scope; done added to, left replaced, next_call replaced, a line per pass) and `read_run_state` (both connections). Genie gives planning and SELF_IMPROVEMENT asks 12 iterations (`PLANNING_MAX_ITERATIONS`, `isPlanningAsk`, genie repo) and ends a cut run with a Continuation line. `npm run test:self-improvement-feedback` (unit job).

**P1_FAILURE: a Pilot 1 gate that fails is never silent** (8 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1796585151.549819, after Shibu's Form 2 card said "has been emailed" while nothing reached him; SOP 10bf879b for what may be said). `server/src/p1Failure.ts`, migration 235, `engine_p1_failures`. A sweep every five minutes reads the gates from their own records (`detect`, pure): `send_failed` (a Pilot 1 buyer's newest Form 2 send failed), `no_current_send` (in Stage 2 with no send to the address the lead holds today), `payment_failed` (a live payment failed or expired), `missed_sla` (a gate loop past its Due Date and open, or a gate watch escalated), `state_disagrees` (a gate loop Closed while its watch is open) and `alert_not_sent` (a real-farm monitoring incident open with 5 failed notify tries). The gates are `GATES` (U902/2JA5, DGQ6/X4UM, V9JB) and the buyers `P1_LEADS` (Shibu); adding one is an edit there and a BUILD_LOG line. Each failure opens once (a partial unique index on its key), is written as a dated line on its gate's loop, and is DMed as Genie (Bays if Genie cannot post): Tier 1 Destiny at once, Tier 2 Jason after `RULE.window_min` (60, Destiny's choice) with no acknowledgement, Tier 3 Jegan after another window (`tierDue`, `dmText`, pure). Each tier is claimed on the row before the DM and given back if Slack refuses. `ack_p1_failure` (write connection, Bays' and so Genie's scope, intent-checked; only someone the failure has reached) writes the action on the loop and stops the escalation; the sweep resolves a failure once the records no longer show it. `read_p1_failures` (both connections) and `run_p1_failure_sweep` (Destiny or Jason, dry run by default). Copy that says more than a record shows is not detected here: `form2Line` no longer says "has been emailed", and the SOP governs what agents write. Events `p1_failure_opened`, `_escalated`, `_dm_failed`, `_acknowledged`, `_resolved`. `npm run test:p1-failure` (unit job).

**The engine-doctrine posting guard** (31 Dec 2026, Destiny; Jason in C0C24D5PZQE 1798623819.582959). `server/src/postingGuard.ts`,
migration 274. A person's message in a watched channel (`POSTING_GUARD_CHANNELS`, default #bha-coordination and
#bha-pay-reviews) that changes engine behaviour or gives an ON/OFF control without @Genie first is one append-only
`ENGINE_POSTING_VIOLATION` and one reminder in its thread; an unsure one is `REVIEW_NEEDED` and nothing is posted.
The classifier is rules in code. Waking Genie is off until `POSTING_GUARD_WAKE=on` (Jason reviews the first logs
first). Audit: Engine health, Posting guard tab, and `read_posting_violations`. Nothing before the deploy is judged.
`npm run test:posting-guard`.

**Order-to-watch** (1 Jan 2027, Destiny; Jason accepted the spec in C0ASMPYQLG3 1798813236.724589; gate
BG-1798752631764-PSNS). `server/src/orderWatch.ts`, every 2 minutes. A new post by Jason or Destiny whose line tags one
person and carries "by <date>" (line starts with the tag, says DECISION or sits under "Orders") or "New date" adds a
dated checkpoint to that person's open watch on the loop, or opens one, sets the loop In Progress and answers with the
DW id. A missing time, timezone, loop or owner gets one question and writes nothing. Quotes and older posts are never
read. The checkpoint carries `keeps_reminders`, so the wait-based reminders still run; no penalty rule changed.
`ORDER_WATCH=off` stops it. `npm run test:order-watch`, `test:order-watch-db`.

**Status correction, first version** (1 Jan 2027, Destiny; Jason accepted the spec in C0ASMPYQLG3
1798813236.724589; gate BG-1798755830789-YPI2). `server/src/statusCorrection.ts`, read on the order-to-watch pass. A
line by Jason or Destiny starting "Correction:" (or bullets under it) that names a loop, record id or link is written
on that one P1 loop (`p1NudgeFlow.scopeWhy`), added to its open watch, answered in the thread and logged as
`status_corrected` with the earlier Genie claim linked. No proof or no single loop: one question, nothing written.
Genie finding its own wrong answers is not built (due 22 Jan). `STATUS_CORRECTION=off` stops it.

**A missed P1 debrief is written, not remembered** (30 Dec 2026, Destiny; SOP 0b2bb4c3 sections 6-7, LRS9, spec
EV-1798532796200-2YVX). `server/src/p1Debrief.ts`: after 00:30 UTC it judges the day before. `WATCHED` is the loop list
(changing it is a logged change). A watched loop whose owner or date ended the day different, with no person's message
in a shared channel that day carrying Discussed, Agreed, Owners / Next steps, Dates / Deadlines, Loop ids and naming
it, gets one "P1 debrief missing" line on its decision_log. A partial Slack read writes nothing and is "could not
check". The end of day report quotes the result. `run_p1_debrief_check` is the hand run (dry by default).
`npm run test:p1-debrief`.

**No P1 re-scope without its record** (31 Dec 2026, Destiny; Jason in C0B8JTE51PG 1797905032.141179; watch FQ01).
`server/src/p1Claim.ts`, held in `mirror.upsert` / `patchFields` and asked in `writeGuards.planUpdate`. A write that changes
`What`, `Done Definition`, `Closure Bar`, `Closure Bar Change` or `scope` on an open P1 loop, or takes its P1 mark off, is
refused `p1_claim_change` unless `decision_log` holds, dated today or yesterday, a line by Jason or Destiny:
`YYYY-MM-DD (Name): SPEC CHANGE: <why> | claim unchanged` or `| successor: LOOP-...` (a held loop, not itself).
`npm run test:p1-claim`.

**The daily P1 coverage sweep** (31 Dec 2026, Destiny with Ahad as architect; BKZY, watch EESN).
`server/src/p1CoverageSweep.ts`: once per UTC day after 00:30 it reads `p1_coverage`; each uncovered marked loop gets
one governance watch (`p1gov:<loop_id>`, assignee else Destiny) and one summary goes to #bha-coordination
(`P1_COVERAGE_CHANNEL`), clean days included. The day is recorded as `p1_coverage_sweep` only when the read, every
watch and the post worked; a failure is said once in the engine alerts channel and retried.
`npm run test:p1-coverage-sweep`.

**The CAB-02 fuse doctrine guard** (29 Dec 2026; Jason, DW-1798567678491-L9LT). `server/src/cab02Guard.ts`, every 2
minutes: while MX6S holds no `cab02_f2_f3_fitted` (link or EV id), any reading or hardware event from a `cab02*`
device not covered by `cab02_dry_bench` ("<Slack post link> until <ISO>", and that post must carry a photo: Jason,
30 Dec; a picture is required, what it shows is not checked; an unreadable post lifts nothing) is flagged on QA64, MX6S and 940Q and in the
QA64 thread (`fuse_doctrine_violation`), and offline cards for those devices are kept planned. `POST
/api/engine/cab02-guard-drill` judges both cases (off, and a forced on-rack report held in memory only) and records
one test_forced event, with no post and no loop write. `npm run test:cab02-guard`.

**P1 evidence mode is SENSOR_ONLY** (29 Dec 2026, Destiny; Jason's P1-EVID-1 ruling, C0ASMPYQLG3 1798559540.137539,
spec `spec/p1-evidence-mode`). `server/src/p1EvidenceMode.ts`: a sentence in P1-marked text that presents plant vision
as live evidence is blocked unless it says "experimental, not P1 claim" (or negates or plans it). It runs in
`mediaP1Claims.check` (Media Twin Approve and send, pilot emails) and on P1-tagged SOPs and specs (`log_sop`,
`edit_sop`). Loop notes are not guarded. The mode is a constant: SENSOR_PLUS_VISION needs a decision line with Jason's
name and has no behaviour. `npm run test:media-p1-claims`.

**The US mains guard** (29 Dec 2026, Destiny; Jason, C0ASMPYQLG3 1798567319.505449). `server/src/usMainsGuard.ts`.
A loop lists its parts in `us_mains_parts` (`part_id` pump, light, psu_12v, pi_supply or fan; `purchaser_country`,
`receiver_country`, `farm_country` as ISO alpha-2; `mains_connected`). A US farm's mains part must be bought and
received in the US unless DGQ6 already carries `DECISION US_MAINS_SPEC_CHANGE: <successor plan>` from Jason and from
Destiny. DGQ6 takes only US mains parts and cannot be Closed until all five are listed. Runs in create_record and
update_record (event `us_mains_blocked`) and on every door through `infraGate`. Limits: who wrote a decision line is
what the line says, not a checked identity; deleting DGQ6 is not covered. `npm run test:us-mains-guard`.

**The US mains label guard** (30 Dec 2026, Destiny; Jason, C0ASMPYQLG3 1798572429.282409, LOOP-1798572488291-7FN7).
`server/src/usMainsLabels.ts`. DGQ6 passes (Status Closed, `us_mains_gate` PASSED, or Jason's or Destiny's
`DECISION US_MAINS_GATE: PASSED`) only when `us_mains_labels` lists all five parts `{part_id, evidence_id, volts, hz,
mark}`: each a different photo in the evidence store, filed on DGQ6, not a test or replaced, whose newest
`check_media_evidence` run passed statements naming those readings; volts cover 120, Hz includes 60, the light's mark
is ETL or UL. Runs where the parts guard does. It reads no free text: a line that says the gate passed in other words
is not caught. `npm run test:us-mains-labels`.

**A P1 guard rolls itself out** (29 Dec 2026, Destiny; Jason's standard in C0ASMPYQLG3 1798568136.990049: "default
engine behavior, not manual patching"). `server/src/p1Guards.ts`, every 5 minutes, no migration. Each guard is one
entry in `GUARDS`. It confirms from GitHub and Render that the pull request is merged, CI green and live; drafts the
DEPLOY EVIDENCE line and asks once on an approval card (Approve writes it, a deny is never asked again); opens one
watch; and closes that watch only when a real run has hit the guard on every surface (`p1Guards.hit`; a test record or
a dry run never counts). **A new P1 guard is an entry there plus a `hit` call on each surface**: a new `p1_` refusal
code with no entry fails `npm run test:p1-guards`. State is in `engine_events` (`p1_guard_*`, in `IN_PROCESS_ONLY`).

**The P1 cap and Stage 1's owner are held by code** (29 Dec 2026, Destiny; Jason in C0AESH975CY 1798565825.280079:
"the enforcement must live in the engine, not memory"). Harness: `builderHarness.RULE.cap` is 6, the five `core` runs are
never dropped or replaced (`setFault`, pinned by `test:builder-harness`), and a scenario with `scheduled_only_from`
(Media, from 30 Dec 2026 07:00 UTC) is marked only by the daily timer: a run by hand leaves it out. Stage 1:
`server/src/stage1Owner.ts` refuses a change that gives the run to anyone but Kavin (PKU3 and L4WA assignee, working
builder and "Blocked By" start item; the gate record's `owner_slack_id` on PKU3), on every loop write through
`mirror.upsert` and `patchFields` and on every gate write. It is changed only by a spec-change entry on PKU3's
`decision_log`: `YYYY-MM-DD (Jason|Destiny): DECISION Stage 1 start owner: <Slack id> <why>`. `npm run test:stage1-owner`.

**The evidence store: the documents decisions rest on, held once and read by name** (2026-10-28,
Destiny — D3; Hardik's Stripe Honest Gate handoff, D0BKMFVU806 1793075715.810679: evidence lives on the
dashboard, not in a Drive folder). `server/src/evidence.ts`, migration 103, `engine_evidence`.
- **One row per document**: its full text and its original file (bytes, at most 15 MB), what it proves
  (written by the person saving it, never inferred), the gate and loop it belongs to, who wrote it and
  when, who saved it. An id `EV-<ms>-<4>` and a name (lower case and hyphens) each find it.
- **Never edited or deleted**: a trigger on the table refuses both. A correction is a new version under
  the same name that `supersedes` the newest one; the old version stays readable and names its
  successor. The same file twice is refused (`already_saved`); a name already held needs `supersedes`
  (`name_taken`). Only Destiny, Jason or someone with a Builder Profile may ask for a save.
- **Text is read the way `read_slack_file` reads it**: `extractFileText` in `mcp/docTools.ts`, shared, so
  PDF, Word (.docx), Markdown and plain text are read and anything else is refused by name.
- **Tools**: `read_evidence` (read, both connections, in Bays', North Star's, Research Twin's and Genie's
  scopes) finds a document by id, name, gate, loop or words and returns its text whole (60,000
  characters a call, `offset` for the rest); `save_evidence` (write connection, in Bays' scope) saves
  one from a Slack file or from text, audited on `engine_mcp_writes` (kind `evidence`). Each save is one
  `evidence_saved` event. The page is `/evidence` under Records (`GET /api/evidence`,
  `/api/evidence/:id`, `/api/evidence/:id/file` for the original), and it only reads.
- **The charge gate rests on it**: a real green acceptance pass names its bundle as an `EV-` id that is
  held and not a test (`bundle_not_evidence`, `bundle_not_found`, `bundle_is_test`); a pass on an older
  version is recorded and names the newer one. A test pass may name anything.
- **The text may come as `text_b64`** (13 Nov 2026): base64 of its UTF-8, for a document that quotes a shell command, which Render's firewall refuses before it reaches this server (Kaiqi's handoff quotes `curl`). Both at once is refused.
- **The text is the proof; a picture or a video sits beside it** (5 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1795156446.221919: PDFs, screenshots and videos are supplementary, not the canonical proof). An image, a video (25 MB, Slack's download cap) or a PDF with no text layer is saved only with `caption`, at least 20 characters in the saver's words saying what it shows (`caption_required`), and a video may carry `moments` ("01:20 the relay clicks on"). The caption, and the moments, become the record's text, which every agent reads and quotes; the file is kept whole at its file link. A caption on a readable document is kept above its text. Anything else that is not text (a zip, a spreadsheet) is still refused.
- **A rover or Monitoring Twin record follows the X6W2 template** (6 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1794986400.960859). `server/src/monitoringEvidence.ts`, pure: a record whose gate is `monitoring` or `rover`, or whose name has `rover` or `monitoring-twin` in it, carries an `Evidence:` line (an EV id, or "this record" for a new pack), an `Edge/firmware:` line and at least one INC- or pass id, or `save` refuses it `monitoring_fields_missing` naming what is missing, dry run included. `npm run test:monitoring-evidence`.
- **Not Codex**: nothing here feeds review or pay. `npm run test:evidence`.

**File records: Media / Evidence Ingestion v1** (7 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796658701.755099, build gate BG-1796664542787-SWEM). `server/src/fileAssets.ts`, migration 232, `engine_file_assets` and `engine_file_asset_history`. One record per file, keyed by its Slack file id, Drive file id or EV- record (a unique key; the same file twice is `already_registered`). `loop_ids` is a list (at least one, each a held loop), so one file sits on several loops; a loop is added (`link`) or taken off with a reason of 8+ characters (`unlink`), never re-bound, and the last loop never comes off. Labels: `rack_id`, `plant_ids` (single letters or `unknown`, the default), capture date with its source (`stated`, `camera` from Drive's own metadata, `filename` from a camera name like IMG_20261207_210059, else `unknown`), `vantage` (rack_overview, plant_closeup, wiring, sensor_location, fruit_or_disease, other), `note`, `caption`, `mirror_evidence_id`, and `label_status`: unlabelled, labelled_by_uploader, verified_by_witness. **Plants, vantage and caption are the uploader's words**: set by the uploader, or relayed with `label_message_link` to the uploader's own Slack message (`labels_need_uploader` otherwise); an agent never infers them. A witness verifies only on their own account, never the uploader and never through an agent (the table's CHECK holds `witness_id <> uploader_id`). **The text is the proof**: `counts_as_proof` is true for a picture or video only with a person's caption (20+ characters) or a mirror EV- record, and for a document only as an EV- record or with a mirror; a file record is a descriptor. Every change is a history line with before and after, and a trigger refuses editing or deleting a line; another refuses deleting a record or changing its file or uploader. An EV- record registered as a file is never touched. A Drive folder is a container: `register_drive_folder` makes one unlabelled record per file, plants unknown, and a second pass adds nothing. Tools: `find_assets` (read, both connections; Bays', Genie's and the Media Twin's scopes), `register_asset`, `register_drive_folder`, `label_asset`, `link_asset`, `unlink_asset` (write connection, Bays' and so Genie's scope, intent-checked, audited kind `file_assets`). Engine routes (`x-dashboard-key`): `POST /api/engine/assets`, `/assets/drive-folder`, `/assets/label`, `/assets/link`, `/assets/unlink`, `/assets/find`. The Evidence page's Files tab (`/evidence?view=files`, `GET /api/file-assets`) reads them by loop, rack, plant, date and vantage. Not in v1: image analysis, automatic plant ids, video frames, automatic PDF mirrors. `npm run test:file-assets` (13 numbered database checks, in CI).

**Every Slack photo and video goes to the bucket, whatever its size** (18 Dec 2026, Destiny: "everything should enter, regardless of the size ... so Media Twin reads from that cloud-first storage"). This replaces the 25 MB split in the paragraph below: `sizeRefusal` no longer refuses small files (only a non-positive size and over 500 MB), and `mediaIntake.watchedKind` returns `other` for any channel (C or G id) the Bays bot receives events for, instead of only the sandbox, the listed channels and builder log channels (Kavin's four photos in #bha-coordination on 18 Dec were skipped `channel_not_watched`). A direct message stays out, and a channel row set `active = false` stays off. The intake retries a Slack download that comes back short (`size_mismatch`, `upload_failed`) up to 3 times, 2 and 4 seconds apart (17 Dec: two screenshots failed at 0 bytes). Stored is still not proof and not approved for posts. **Media Twin reads the bucket**: `read_big_media` with `library: true` (media_twin's token, `AGENT_KEYS`; add it to the Media Twin agent's n8n allow-list too) lists each stored object with its file name, type, size, channel, poster, loop, caption and whether it is linked; n8n fetches the bytes through `POST /api/engine/media-upload/signed-link`. `npm run test:media-intake`, `test:big-media`.

**Big media: files over 25 MB live in a private bucket, Postgres stays the record** (17 Dec 2026, Destiny — LOOP-1797355179007-NUX1; Jason approved the design on 15 Dec, Slack 1797361923.016159, DW-1797354599510-7AJX; first case Jegan's 15 Dec cooler video, 88 MB). `server/src/bigMedia.ts`, migration 246, `engine_media_objects`, and `engine_file_assets.bucket_object_id`. **One new external dependency, approved by Jason: Cloudflare R2 (private bucket, primary) with Backblaze B2 as the fallback.** It adds no npm package: R2 and B2 speak S3, so requests are signed with SigV4 in Node's own `crypto` and sent with `fetch`. **Keys live in Render env only, never in the repo**: `R2_ACCOUNT_ID` (or `R2_ENDPOINT`), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`; B2 is `B2_KEY_ID`, `B2_APP_KEY`, `B2_BUCKET`, `B2_ENDPOINT`, `B2_REGION`. Nothing configured answers `not_configured` naming what is missing, never a silent success; a non-https endpoint is refused (a localhost one is the test stand-in).
- **Sizes**: up to 25 MB goes to the evidence store as before (`use_evidence_store`); over 25 MB and up to 500 MB goes to the bucket by resumable multipart upload (16 MB parts, one presigned PUT per part, `resume` lists what is missing); over 500 MB is refused `too_large` with the reason and nothing is uploaded.
- **Every object has a dashboard record** (`MO-<ms>-<4>`): pending, uploaded, linked, expired or rejected. `complete` checks size and SHA-256 against what was declared (or computed) and rejects, deleting the object, on a mismatch; it is idempotent. The bucket holds bytes only.
- **Signed links last 5 minutes at most** (`signed-link`, the ttl is capped), then fail.
- **A video counts as proof only with the uploader's caption (20+ characters) and a mirror text EV-** on its file record; `link` refuses `not_proof` otherwise. Once linked the object is immutable: a database trigger refuses an edit or a delete.
- **A finished upload is kept, linked or not** (23 Dec 2026, Jason in C0ASMPYQLG3 1796385562.991359; the 15 Dec rule deleted an unlinked one after 30 days, which would have emptied the Slack intake). A sweep (first look 4 minutes after boot, then every 6 hours) clears only an upload that never finished within 30 days and marks it expired.
- **Doors**: engine routes (`x-dashboard-key`) `/api/engine/media-upload/{begin,resume,complete,from-slack,link,signed-link,list}`; MCP `read_big_media` (both connections, Bays' and so Genie's scope) and `big_media_from_slack`, `link_big_media`, `big_media_signed_link` (write connection, no agent's scope, refused on any agent token). `from-slack` streams a Slack file into the bucket server-side, so nobody downloads and re-uploads by hand. `npm run test:big-media` (T1 a 90 MB upload reads back with a matching checksum, T2 600 MB refused with a reason, T3 a signed link works then fails after 5 minutes, T4 a finished upload stays and an unfinished one goes at 30 days on a shortened clock) runs in CI against an in-process S3 stand-in.

**Big media, the Genie automatic step** (17 Dec 2026, Destiny — LOOP-1797355179007-NUX1: a builder posts a video in Slack, tags Genie, and Genie moves it to the bucket). `big_media_from_slack` and `link_big_media` are now in Genie's and Bays' scope (`BAYS_TOOLS`), intent-checked; `big_media_signed_link` stays a person's and is refused on any agent token. **Limits held in code on an agent token** (`bigMedia.agentChecks`, and `by_agent` on `link`): `asset_id` (the FA- file record) and `loop_id` are required, the record must be that very Slack file and sit on that loop; the Slack file's poster must be the requester (or Destiny or Jason) and the file shared in a channel; a record already holding a bucket copy, or a same-name same-size object already uploaded or linked, answers with it and copies nothing; the 500 MB cap and the caption plus text EV rule for a video are unchanged; only the record's uploader, Destiny or Jason may link. No migration. `npm run test:big-media-agent` (CI, database job).

**Media read and loop proof attachment** (9 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796738518.750439 after 97UU: proof posted, Genie could not open it; SOP 3e688a7e, Loop-Scoped Media Ingestion for Proof; build gate BG-1796796152230-2L1E). `server/src/mediaRead.ts`: a picture goes to a vision model through OpenRouter (`OPENROUTER_VISION_MODEL`, Gemini Flash by default, a second model if the first fails; Slack's 1024 px copy over 8 MB); a video up to 25 MB is sent to the same model as a video, and where the model will not take it, one still frame and the sound are read and the answer says `watched: false`; a recording is transcribed (`audioTools.viaModel`). Every answer says how it was read (`read`: seen, watched, frame_and_sound, heard) and that a model's description is not proof. `read_slack_media` (read, both connections, Bays' and so Genie's scope) and `POST /api/engine/media-read` (`x-dashboard-key`; a file id, or the bytes Genie downloaded with its own token). `attach_loop_proof` (write connection, Bays' and so Genie's scope, intent-checked, audited kind `file_assets`; `hardwarePaySop.attachProof`): each photo or video a loop's executor or owner posted in the loop's threads (Source Link, Proof Thread, the threads its file records came from, any passed) becomes a file record on the loop, captioned with the poster's own words (the message it came in, else their message in that thread naming the loop) and labelled from that message; the model's description goes in the note, never the caption; a file already registered is linked; one with no words of the builder's is attached unlabelled. `run_hardware_pay_sop` now reads the loop's file records first (only those that count as proof) and the threads they came from, so a later run needs no thread passed. Genie's `slack_file_read` sends a picture, video or recording here instead of refusing it. `npm run test:media-read`.

**A builder's document is read whole, and a separate check decides** (24 Dec 2026, Destiny — LOOP-1798118651445-ERC2; Jason in C0ASMPYQLG3 1798119672.505189; SOP 21eba8a7). `pdf.ts` unwraps ASCII85 and hex streams (Jegan's PDF was called "no text layer" twice because it did not). `documentRead.ts`: each photo or scan in a PDF is shown to the vision model **alone** and set in at its page, labelled a candidate, not proof; `/api/engine/file-text` (Genie) and `read_slack_file` (by `file_id` too) use it, the evidence store does not. `.xlsx` cells are read. **A page not read says whose move it is**: `fix_by: builder` (blurred, or a picture format not opened) or `engine` (`pdf_not_decoded`, `reader_failed`, access): never ask a builder to send a file again for an engine one. `check_document_evidence` (read, both connections, Bays' and so Genie's scope; `documentCheck.ts`) takes the builder's typed claims and the parts list and checks invoice number, vendor, date (day first), line, quantity and amount (within 1, with or without tax) against the picture, each parts-list row's sum, one line used twice, and the total. One whole read must back a claim; a second model reads before anything fails; two that differ are `unreadable`. Outcomes `pass`, `gaps` (each with its owner), `unreadable`, `not_checked`. One `document_claims_checked` event per run (in `IN_PROCESS_ONLY`). **It closes nothing**, and while a loop's newest check is not a pass an agent's close is refused (`proof_required`) and `check_loop_closure` lists it. Not read: pictures in a Word file, fax, JBIG2 and JPEG 2000. `npm run test:document-check`.

**The shared connector is an agent to the loop rules** (30 Dec 2026, Destiny, PUD6). It carries no token, so `planUpdate` used to read it as a person and let it past `proof_type`, `document_check` and the NV64 decision rule. It is now named `claude` there. `overrule` (on `update_record` and `archive_record`) carries Destiny's or Jason's own words, with `requester_user_id` set to them: it lifts `proof_type` and `document_check` only, is refused on an agent token, and is written to the loop's `decision_log` as an overrule, never a pass. The words are recorded, not verified. Person-only tools elsewhere (`deps.agent`) are unchanged: the connector is still how Destiny works them. A loop that speaks of no parts list or payment may pass its invoice check with `bom_rows: []` and `no_parts_list: "<why>"`. `npm run test:agent-connector`.

**Photo and video proof goes through a check too** (24 Dec 2026, Destiny — ERC2; Jason in C0ASMPYQLG3 1798128266.238369: any "review my work" loop that depends on media goes through ERC2's path). `mediaCheck.ts`, tool `check_media_evidence` (read, both connections, Bays' and so Genie's scope): the loop's asks, and what the builder says each file shows, in their words (left out, the caption on the file's record is used; no file named, the loop's are listed). Two models are each shown the file; a pass needs both to see it and to say it meets the ask, and an ask with nothing offered is a gap. Same four outcomes and the same `document_claims_checked` event, with `kind: media`; the newest check **of each kind** counts, so a photo pass never hides an invoice gap. **An agent cannot close a loop while a proof picture on it has been through no check** (`closeGap`: a photo or video a person captioned, or an EV record that is a picture, video or scan; a file with a mirror EV record is not held, its text is the proof). A person is told and let through. OpenRouter out of credit is `not_checked`, said by name: an agent's close waits for a top-up and a person's does not. The hardware-pay review does not read this check. Not opened: Drive files and videos over 25 MB (`not_checked`, ours). It does not prove when or where a photo was taken. A file is never marked down for being one of several or for not showing a date, note or link: those are read from the record (`files_offered`, 24 Dec, MC-1798142758520-OL2R). `npm run test:media-check`.

**`read_vfarm_history` finds a device by its screen name** (9 Dec 2026, Destiny — UO5J: Genie asked for "Ph_01" and got nothing, the rows are keyed rack1_ph). `vfarmHistory.matchDevice` (pure): an exact id wins, else the vFarm name, ignoring case, spaces, hyphens and underscores; a shared name reads every device that has it; an unknown one answers that no device is listed. `npm run test:vfarm-device-name`.

**`read_vfarm_history` reads the alerts vFarm fired** (23 Dec 2026, Destiny: Genie said no "device silent" alert had fired since 22 Dec while the dashboard held 11). Section `alert_events` reads `engine_vfarm_alert_events`, the only place those alerts are kept (`vfarmHistory.readAlertEvents`), and the section name `alerts` means the same. `rule_id` narrows it (`device_silent`); `counts` is the total per rule and kind over every match, whatever the limit, each with its meaning (went silent, came back online, cleared, fired), so silences and returns are never added together. With no farm named, an alert naming no farm still counts; a simulated farm's is read only when that farm is named. An empty `alert_changes` or `alert_firings` says to look there. `npm run test:vfarm-history`.

**`replay_stripe_test_event`, the BEFG repeat-200 drill run from here** (9 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796787192.209789). `server/src/mcp/stripeReplayTools.ts`, write connection, no agent's scope, refused on any agent token, Destiny or Jason, a reason, `dry_run`, audited kind `stripe`. Stripe's API has no resend call, so a stored TEST-mode event's body is signed with `STRIPE_WEBHOOK_SECRET_TEST` exactly as Stripe signs it (`signForReplay`, pure) and POSTed to this process's own `/api/public/stripe/webhook`: the signature check, mode check, one-row-per-event store and the engine_writes line the BEFG guard counts all run. A live event is refused (`live_event_refused`); the secret is never returned. `POST /api/engine/stripe-replay` (`x-dashboard-key`) is the same handler. `npm run test:stripe-replay`.

**Every website signup carries where it arrived from** (30 Nov 2026, Destiny). The /vfarm form sends `arrival` beside `utm`: the referring site's host as the browser reported it on the first page, `referrer_kind` (external, none, same_site) and the landing page, read once at start with no cookie or storage. n8n's `vFarm Early Access — Website Intake` passes it to `/api/engine/vfarm-lead-attribution`; the row keeps it (migration 170) and `earlyAccess.applyArrival` writes one label onto the lead once (`engine_vfarm_leads.arrival`, and `source_channel` where empty), whichever of the attribution and the lead lands first. `arrivalSource.arrivalLabel` (pure): tagged:<source> when the link carried tags, else search:<engine>, social:<network>, referral:<host>, direct (no referrer) or same_site; not_recorded when the site sent no arrival, never direct. The Measurement tab splits untagged signups by it. It never credits a post. `npm run test:arrival-source`, `npm run test:vfarm-lead-attribution`.

**Buyer flow v2: five stages and the Stage 3 proposal page** (2026-10-17, Destiny — Jason in
#bha-coordination the same day; SOPs 09cb58a7, the flow with its markings, and 66570ea2, Stage 3
is non-transactional). `server/src/proposal.ts`, migration 81.
- **Five stages**, `LEAD_STAGES` and `PIPELINE`: 1 Interest, 2 Site specification (Invited /
  Spec received), 3 Proposal (was the "paying" placeholder, which no lead was in), 4 Agreement
  & deposit, 5 Customer. **Moving on is gated, moving back is not**: 3 needs Form 2 in (a
  person moves it once the five checks clear), 4 needs an accepted proposal, 5 a signed
  agreement and a paid `stripe_payment` (the agreement from 28 Nov 2026, below).
- **The proposal page** is `/proposal/<token>`, built like Form 2: public, no login, the token
  an HMAC of the proposal id under `INTAKE2_LINK_SECRET` (no new secret), only its sha256
  stored, a link that opens nothing gets the "not valid" page. Made from the lead panel
  (`POST /api/vfarm/leads/:id/proposal`) for a lead in Stage 3 only; a new one replaces the old
  and the old link stops working.
- **Only a team test lead gets a test proposal** (29 Oct 2026, Destiny: a real client is never
  marked test; this replaces "every proposal is a test until Canon Lock"). A lead with an
  @bhanetwork.org address gets `test: true` and the "Test proposal, not an offer" banner on every
  view. A real buyer gets a real proposal or none: `proposal.create` refuses it
  (`no_approved_offer`, or `gate_unread` when the charge gate cannot be read) until Jason's newest
  real offer approval is `approved` with an `offer_id`, which stands for the setup and its price
  (Jason, 17 Oct: "Canon-Locked setups only" and "this is its price"). A real proposal has
  `test: false`, carries that `offer_id`, and shows no banner, no `[Test proposal]` tag in the
  channel and `test: false` on its events. Each lead carries `proposal_rule`, and the lead page
  says in words which case it is. **No payment and no payment
  link on it.** Three plain HTML forms: Accept (the lead moves to Stage 4 once, `via: 'buyer'`),
  Ask a question (text required), Request a call. Each is recorded on `proposal.actions`, one
  `vfarm_proposal_*` event, and one post in #vfarm-early-access whose outcome is written back.
  The proposal link is copied from the lead panel; no email sends it yet. CST answering
  questions and the agreement are not built. `npm run test:proposal`.
- **A buyer's question has a named owner, and Stage 5 needs a live payment** (23 Oct 2026, Jason
  in #vfarm-early-access, SOPs c803d029 and c14e9e54). Every Ask a question is stored with
  `assignee` (`QUESTION_OWNER` in `proposal.ts`: Destiny, Jason as backstop), its event names
  both, the channel post tags them, and the buyer is told `QUESTION_RECEIVED` word for word:
  manual, not instant. `stage5Payment` (`earlyAccess.ts`, pure) decides the move into Stage 5:
  a paid **live** payment for a real buyer; a paid test-mode payment only for a team test lead
  (`TEAM_TEST_SQL`, an @bhanetwork.org address, the same rule `leadFlow.read` calls
  `team_test`), and that move carries `test_payment` on the row's history and its event,
  saying it grants nothing.
- **`test_buyer_flow`** (`server/src/mcp/intake2Tools.ts`, write connection, no agent's scope):
  walks a test lead through the flow one step per call through the real functions: `move`
  (moveStage with its gates), `propose` (proposal.create), `buyer_open`, `buyer_accept`,
  `buyer_question`, `buyer_call` (proposal.page and proposal.act on the lead's own link), and
  `status`. Destiny or Jason only, **only an @bhanetwork.org lead**, confirm
  `TEST FLOW <buyer_intake_id>`. Audited on `engine_mcp_writes`.

**Stage 4, the signed agreement** (28 Nov 2026, Destiny — LOOP-1792401352885-08KI; the templates moved here from NJJU in Jason's approved consolidation, #bha-coordination 1792426037.993449; DocuSign cancelled the same day). `server/src/agreement.ts`, migration 163 (`engine_vfarm_leads.agreement`).
- **One private page per lead**, `/agreement/<token>`, built like the proposal page: no login, an HMAC of the agreement id under `INTAKE2_LINK_SECRET`, only its sha256 stored, the same "not valid" page for any link that opens nothing. Made from the lead panel's Stage 4 card (`POST /api/vfarm/leads/:id/agreement`) for a lead in Stage 4 with an accepted proposal; a new one replaces an unsigned one, and a signed one is final.
- **The text is versioned and frozen**: `termsFor` writes `VFARM-PILOT-AGREEMENT-v1` from the accepted proposal (setup, price; half as deposit at signing, half at commissioning) and the approved offer (monthly price), with the Pilot 1 offer spec's term and four refund and exit rules. The whole text and its sha256 are stored; a signature is refused if the stored text no longer hashes to it. Changing a word is a new version.
- **A real buyer's agreement waits on Jason**: his newest real offer approval must be `approved` and its `conditions` must carry `agreement_version` equal to `AGREEMENT_VERSION` and `monthly_price_cents`. That is his yes to this exact text; nothing here names it for him. A team test lead gets a test agreement, marked on every view.
- **Signing** records the typed name, title and organisation, the time, the version and the text's sha256, with one `vfarm_agreement_signed` event in the same transaction and one post in #vfarm-early-access. It moves no stage and takes no payment.
- **Stage 5 needs a signed agreement and a paid deposit** (`stage5Agreement` before `stage5Payment`); a test agreement counts only for a team test lead. Reaching Stage 5 writes one `VFARM_SUBSCRIBER_STATE_CHANGED` (`pending`, subscriber `VFSUB-<buyer suffix>`, lane `vfarm_pilot_site`), in the same transaction as the move: active needs the hardware's `config_hash` and `cad_revision`, which only commissioning gives. A team test lead's subscriber carries `test: true` and the catalog leaves it out (`test_subscribers_left_out`).
- `test_buyer_flow` walks it: `agree`, `buyer_open_agreement`, `buyer_sign`. `npm run test:agreement` pins the pure parts; `test:proposal` the Stage 5 gate.

**The Engine Surfaces Contract for the buyer flow** (2026-10-18, Destiny — Jason in
#bha-coordination, 1792267743.990519). `docs/contracts/engine-surfaces-buyer-flow.md` is the
contract, also logged as an SOP in BHARAG so the agents read it with `read_sop`.
`server/src/leadFlow.ts`.
- **Every stage move, close and reopen writes one event in the same transaction as the row**:
  `vfarm_flow_stage_moved`, `vfarm_flow_closed`, `vfarm_flow_reopened`, subject the
  `buyer_intake_id`, actor `buyer` for a buyer's own action and never a name. Any new path that
  changes `stage` or `closed_at` must call `leadFlow.record*` too. The names avoid the
  `VFARM_LEAD_`/`VFARM_BUYER_` customer families on purpose: `BUYER_STATES` do not map onto the
  five stages and are Jason's to change.
- **`read_buyer_flow`** (`server/src/mcp/buyerFlowTools.ts`, read only, both connections, in
  North Star's, Research Twin's, Bays' and Genie's scopes, with `read_sop` added to the three that
  lacked it): stage, position, Form 2, proposal, payment state and mode, close, per lead by
  `buyer_intake_id`, and the contract's never-infer rules. It selects no personal field.
  `npm run test:buyer-flow`.

**UN9D acceptance and the first real vFarm data** (2026-10-15, Destiny — D3;
Hardik's two tests of 30 Sep / 1 Oct, locked by Jason 2 Oct). `server/src/un9d.ts`.
- **The first real post DMs Destiny once.** Every post to `/api/engine/vfarm-snapshot`
  or `/vfarm-alerts`, stored, dry run or refused, calls `un9d.firstRealData` (never
  awaited). Real means no farm in it says `synthetic` and no farm it names is a
  simulated farm held here. Three firsts, `meta` `vfarm.first_real.{dry_run|stored|refused}`,
  each claimed before Bays DMs Destiny (farm, device count, time, what landed or why it
  was refused); a DM Slack refuses gives the claim back, logs, writes
  `vfarm_first_real_data_notice_failed`, and the next post tries again. A sent one is
  one `vfarm_first_real_data` event. Simulated data never sends.
- **`check_un9d_acceptance`** (`server/src/mcp/un9dTools.ts`, write connection, no
  agent's scope, audited kind `vfarm`): Test 1 (identity, placement, signal type,
  observed time, received time, evidence flag, stale never shown as live, the Monitoring
  Twin read agreeing with the stored feed) and Test 2 (a silent device opened an
  incident, it has one ledger id, it recovered with no two open at once for one device
  and no ledger id reused, and Engine health holds it once, open or closed as the twin
  says; incidents before the 4 Oct copy into Engine health are not judged on that
  condition). **Contract condition 6 is checked too** (21 Oct 2026, Destiny): `contract.conditions`
  holds `alert_frame_landed`, passed by any `vfarm.alert.v1` frame (fire or clear) stored with
  this farm's `farm_id`; a frame with no farm is counted in the reason and credited to no rack.
  `verdict` stays the two UN9D tests; `contract.verdict_with_tests` adds condition 6. Conditions
  1, 2, 5 and 7 are not checked here, and the answer says so. Each condition is `pass`, `fail` or `not_yet_possible` with the reason; a
  test passes only when every condition does. "Agree" compares the dashboard with what
  vFarm sent; nothing here reads vFarm's own database, and the answer says so. A
  simulated farm is labelled and its result is NOT_SAFE_TO_CLAIM. The result is one
  `un9d_acceptance_checked` event (`record: false` skips it). Changes no farm, device or
  incident. `npm run test:un9d`.

**Rack outage classification** (13 Nov 2026, Destiny — Jason on LOOP-1788044070646-408M, 2 Nov, C0BT41XUWG7 1793290686.159989; Jegan's method, 1793617155.681509). `server/src/outageClass.ts`, pure, `RULE` the only place the rules live; contract `docs/contracts/outage-classification.md` (`outage.classification.v1`, also how it is said to Shibu and carried into an SLA). Input: the UNO board's and the Pi's stale windows, the Pi's boot record and annotations (a builder's log or the Pi journal). Output: one incident per outage with start, end, duration, `outage_type` (POWER_CUT, GATEWAY_LINK, BOARD_HARDWARE, VALVE_COIL, DEPLOY_REBOOT, CLEAN_REBOOT) and `counts_against_run`. **Unresolved is an answer**: a gateway outage before the boot record existed, or a board outage with no named cause, is `outage_type: null` with both candidates and what would settle it, never guessed, and it counts inside a run until resolved. Excluded from a run: a power cut the unit recovered from on its own, deploy reboots, and a clean reboot only as planned maintenance (Jason, 22 Nov 2026, DW-1795169091957-80T8: scheduled or operationally necessary for an upgrade or maintenance, and covered by a `maintenance` record naming a LOOP-, INC-, CODEX-, DW-, EV- or TASK- id); a clean reboot with no such record counts. The 408M November run now counts 26 minutes, not 16. The dashboard holds no Pi boot record or Pi health stream yet, so `classify_outages` (read, both connections, Genie's scope) takes them as inputs and with none answers for `REFERENCE_408M`. `npm run test:outage-class` pins Jegan's numbers (8 outages, 5 gateway, 3 board; 26 min counted in the November run, the unrecorded 29 Oct clean reboot included; the 905-minute power cut excluded, 906 in his seconds).

**`set_crop_cycle`, a farm's crop cycle from the connector** (1 Dec 2026, Destiny — Jegan's tomato date, C0A90TS44T1 1792397120.154189; NJP4). `server/src/mcp/un9dTools.ts`, write connection, no agent's scope, refused on any agent token, Destiny or Jason, a reason, `dry_run` (the cycle now, the one it would set, and today's crop day and stage). Calls `monitoringTwin.storeCycle`, the function behind `POST /api/engine/monitoring-cycle`, which only the inbound key reached; the farm must be held, its synthetic flag is read from the farm, never sent. Audited kind `vfarm` with the cycle it replaced. The real rack runs `tomato-dwarf-determinate` v1 from 29 Oct 2026 (day 0 = transplant, Jegan's date); v2 counts from first flower and is for when the plants flower.

**The engine half of the vFarm stress test** (10 Nov 2026, Destiny — LOOP-1794168643405-SK22; Jegan's front half is LOOP-1794168643166-RS77). `server/src/stressTest.ts`, checklist `docs/stress-test-checklist.md`. `run_stress_test` (write connection, no agent's scope, audited kind `vfarm`) and `POST /api/engine/stress-test` (`x-dashboard-key`, the same handler) judge one farm over a window (60 min default, 5 to 1440) on four fixed checks: **on_time** (no snapshot gap over 600 s, newest under 600 s, arrival p95 60 s, reading lag p95 300 s and never over 900 s), **state_correct**, **one_alert** and **nothing_old_live**, the last three being UN9D's own conditions on the same rows, so the two never disagree. Pass only when all four pass; no data is `not_yet_possible`, never a pass. Numbers in `RULE` only. Each run is one `stress_test_engine_checked` event; it changes nothing else. `npm run test:stress-test`.

**The vFarm monitoring contract** (2026-10-20, Destiny — Jason in #bha-codex-logs,
1792503936.931709). `docs/contracts/vfarm-monitoring.md`, also SOP 7059c100 in BHARAG: the
exact ENV (`ENGINE_DASHBOARD_URL`/`KEY` in `vfarm/app/env`), the two pushes, the freshness
thresholds, and the seven lines a rack must meet to count as monitored (real, feed live, UN9D
Test 1 and 2 pass, every placed device accounted for, and two Jason accepted as doctrine the same day: an alert frame
landed and the identity fields sent with burn-in passed). P1.0 is one rack; Pilot House is
judged rack by rack. No kiosk, phone app or Media Twin view goes to a buyer before it. Its
numbers are the code's; change them in the code and the contract together. The self-heal
proof pattern Jason set the same day is SOP 8455e2e0.

**vFarm customer events** (2026-10-11, Destiny — LOOP-1789326230248-ZX0W, Jason's
ask of 13 Sep). `server/src/vfarmCustomerEvents.ts`, contract
`docs/contracts/vfarm-customer-events.md` (`vfarm.customer.events.v0`). Five
`engine.event.v1` types: `VFARM_LEAD_CAPTURED`, `VFARM_BUYER_STATE_CHANGED`,
`VFARM_SUBSCRIBER_STATE_CHANGED`, `VFARM_SUBSCRIBER_DELIVERY`,
`VFARM_SUBSCRIBER_UPGRADED`. **Enforced in `engineEvents.record`**: an event
whose type starts `VFARM_LEAD_`, `VFARM_BUYER_` or `VFARM_SUBSCRIBER_` is
refused unless it is one of the five, carries its required fields, keeps to
the state vocabularies, and has `subject_id` equal to its own id in `detail`.
`config_hash` and `cad_revision` are required when a subscriber becomes active
and on every upgrade, stored as sent, never derived. `storeFormA` writes the
lead's event (never able to fail the lead), and a boot backfill writes one for
every lead already held; the dedupe key is the buyer intake id. **One query
path**: `read_engine_events` with `catalog: "vfarm_customers"`, which every
agent already holds, so no agent was changed. It returns counts for leads and
buyers and one row per subscriber, and never a name or an email. Only the lead
event has a writer today; the other four wait on a checkout and on config
identity, and the catalog says "none recorded", not "none exist". The state
names are a v0 proposal and are Jason's to change. `npm run
test:vfarm-customers` pins it.

**vFarm entitlement: what a farm is switched on for, read by vFarm** (31 Oct 2026, Destiny — Jason's
contract in #bha-coordination 1793375674.351769). `server/src/vfarmEntitlement.ts`, migration 106,
`engine_vfarm_entitlements`, contract `docs/contracts/vfarm-entitlement.md` (`vfarm.entitlement.v0`).
**The Engine record is the only writer**; vFarm reads it and derives every feature from plan + status.
`GET /api/engine/vfarm-entitlement?farm_id=` (`x-dashboard-key`, the snapshot's own key) answers 200
whether found or not, so vFarm caches the floor: **no record or no plan derives Monitor / pending.**
One record per farm, linked to the paying-customer lead (a real lead at Stage 5, or a team test lead,
marked `test`). **The plan comes only from Jason's newest real approved offer**: accepted only when it
is the `plan` in that offer's conditions, by `offer_id` (`no_approved_offer`, `plan_not_on_offer`,
`plan_mismatch`, `not_newest_offer`); nothing names a plan for him. **Status is never stored**: the
newest `VFARM_SUBSCRIBER_STATE_CHANGED` naming the farm, else `pending` with `status_recorded: false`;
no trial. A null limit is "not set". `set_vfarm_entitlement` (write connection, no agent's scope,
Destiny or Jason, audited kind `vfarm_entitlement`, one `vfarm_entitlement_set` event per write) and
`read_vfarm_entitlement` (both connections). `npm run test:vfarm-entitlement`.

**A monitoring incident that keeps coming back opens one Research Twin job**
(2026-10-04, Destiny). `server/src/monitoringRecurrence.ts`, migration 55,
`engine_monitoring_recurrences`. The rule is Canon v1 as Jason approved it on
4 Oct: group by **subsystem + place + incident class**, **ignore incidents the
healer or the recovery watcher already closed**, and **3 or more in 7 days**
is a pattern that gets **one job for the pattern, never one per incident**
(migration 56 re-keyed the rows). Subsystem is the device's own `subsystem`
where the snapshot carries one, else `MONITORING`; place is the farm (vFarm
sends no cabinet id), with the devices kept on the row; class is the kind of
fault plus, for a reading out of range, its metric. "Closed by the healer or
the recovery watcher" is a `retry_attempts` row at `Recovered` or an
`engine_recovery` row at `recovered` / `already_done` for the ledger id — an
incident that cleared on its own still counts. The sweep runs after every judging pass and
ledger sync. A pattern is recorded once per 7 days; further incidents only
raise its count. The job is a Pending `rt-jobs` row, `Opened By: Monitoring
Twin`, written through `engineWrite.postRecord`, with every incident and its
ledger id in the context. **A simulated farm's pattern is recorded and opens
no job** (`not_opened_simulated`). A job that cannot be written is `failed`
with the reason and retried every pass. Each detection is one
`monitoring_recurrence_detected` row in `engine_events`. The Monitoring Twin
read (`recurrence`) shows the rule and the last 30 days of patterns. **A reading outside a range nobody has confirmed asks Research Twin a question** (21 Oct 2026,
Destiny — LOOP-1792470655993-NJP4, the sensor side). `server/src/rangeDoubt.ts`, after every
judging pass: an open `out_of_range` incident on a real farm whose stage target is unconfirmed
(an explicit `confirmed` on the target wins; otherwise no source, or a source or note saying
"to be confirmed", "not yet tied", `OWNER_THRESHOLD_REQUIRED` and the like) opens one question
through `researchSignals.open()`, key `range:<farm>:<stage>:<metric>`, the incident as ref, so a
repeat adds a line and never a second job. The incident stays open as before. Fires only on a
real farm with a crop cycle set (none yet on 21 Oct). Jegan's five vision doubts wait on the
camera signals (F0UG). `npm run test:monitoring-recurrence`, `npm run test:range-doubt`.

**CST on the Monitoring Twin** (6 Nov 2026, Destiny; Jason's Engine-first list on the 5 Nov log). `server/src/monitoringCst.ts`: `customer_service` on `monitoringData`, so the page's Customer service tab and `read_monitoring_twin` read the same thing: real calls and texts by channel (24 hours, 7 days, failed, last arrived) and the latest 20, from `engine_cst_turns`. **Never a message, reply, number or name**: that read reaches Genie and the twins, and the words stay on `/cs-twin`. A quiet line opens nothing and says so. **CST sends nothing to Research Twin and reads no farm data** (Destiny, 4 Nov and the v1 decision), so no sensor fault comes from here; the twin's own feed covers those. An ElevenLabs conversation id (`conv_…`) is a real turn id, and a console test call keeps the fake +1 555 number, so it stays test traffic. `npm run test:monitoring-cst`.

**CST test traffic is kept apart** (24 Oct 2026, Destiny — D8). About 1,335 of 1,379 `engine_cst_turns`
rows were the automated tests' fake +1 555 numbers and hand-made turn ids, counted as customers.
Migration 92 adds `test` and `test_reason` and backfills them; `systemFeeds.cstTestReason` applies the
same rule on every write (`test: true` on the event, a +1 555 number, or a turn id that is not a Twilio SID
or a channel id). Test rows are listed and marked on the CST page (hidden until "show test traffic") and
counted in no figure there or in `engine.ts`. `npm run test:cst-test-traffic`.

**Everything vFarm records reaches the dashboard** (24 Oct 2026, Destiny — D5; Jegan's Monday plan in
#bha-coordination 1792735807.245499). The snapshot's optional `history`, `layout` and `rover_config`
blocks (contract in `docs/contracts/vfarm.md`) land in `engine_vfarm_history` (migration 91), one row per
section and vFarm key, the row stored whole; readings go to `engine_vfarm_readings`. A row with no key or
naming an unlisted farm is refused and counted; truncated and failed sections are kept on
`engine_vfarm_snapshots.history`. `vfarmHistory.ts` reads it back: the twin's `feed_history` per farm, the
six rover signals (`roverSignals`, pure, readings only, "not sent by vFarm yet" where an input is missing),
and `read_vfarm_history` (both connections, Genie's scope). The vFarm page and the Monitoring Twin take a
farm filter (`FarmPicker`, `?farm=`). `npm run test:vfarm-history`.

**Rover passes and refused ledger writes** (28 Oct 2026, Destiny — D3, Kavin's rover log of 26 Oct).
`history.sections.rover_passes` (one row per pass, `rover_pass.summarize`'s shape) is read by
`vfarmHistory.roverSignals` as `passes` (the last 8 days, newest first) and, when vFarm sends no
`rover_runs`, counts the rover tiles from the passes (`run_source: 'passes'`), saying so: a
`snapshot_failed` stop is a stop with no photo and `images_not_sent` is photos not sent. The snapshot's
optional `ledger_writes` block (contract in `docs/contracts/vfarm.md`, migration 100,
`engine_vfarm_snapshots.ledger_writes`) is what each vFarm ledger lane really wrote, because BHARAG can
answer 201 and write nothing. `systemFeeds.parseLedgerWrites` keeps good rows and counts bad ones;
`monitoringTwin.ledgerFaults` opens one critical `ledger_refused` incident per lane and farm with a refused
entry (class `LEDGER_WRITE_REFUSED`, subsystem `LEDGER`), closes it on a later report at refused 0, and
keeps it open while the lane is silent. Shown on the Monitoring Twin and the vFarm Overview. Nothing is
shown as clean before vFarm sends the block: the card says it is not sent yet. `npm run test:rover-ledger`.

**Presence alerts on the Engine dashboard** (11 Nov 2026, Destiny — LOOP-1794321147933-J1ZC, Jason 10 Nov in C0AFEAEHWR2 1794320939.109969). `systemFeeds.presenceRole` (pure): on rule `device_silent`, a frame of kind `device_offline` or `single` opens a presence alert in `engine_vfarm_open_alerts` under vFarm's `alert_id` (else the fire's event id, `presenceAlertId`); `device_online` on any rule closes it (by id, else that device's open presence alert on the farm), and so does a snapshot listing the device `online`. A presence alert only a frame opened is never closed by absence from `open_alerts`; once vFarm lists it, absence closes it. A `device_online` frame is a clear: never counted as a fire on the Alerts tab or in UN9D condition 6. `presence_alerts` on the vFarm read and the Alerts tab's Presence alerts card show each with both ids. vFarm sends the offline event's id on both frames, so the back-online frame is stored as its own row, `<event_id>:online` (`alertEventKey`), and never overwrites the fire. Contract in `docs/contracts/vfarm.md` section 2; vFarm's side already exists (`alerts_pipeline/presence.py`, BHA-271). `npm run test:vfarm-presence`.

**A rover is judged on its passes, not its presence** (18 Nov 2026, Destiny — INC-BAYS.MONITORING-632; Jason and Jegan in C0ASMPYQLG3 1794986400.960859). The rover sleeps between scheduled passes, so presence read it as offline. vFarm now reports each pass's start and end (bhavfarm PR #115, vfarm-edge PR #29) and sends `history.sections.rover_state`, one row per rover with the backend's `rover_state.judge` verdict, stored in `engine_vfarm_history`. `monitoringTwin.roverVerdict` (pure) reads it: a row under `ROVER_STATE_FRESH_S` (900) at `in_pass`, `resting` or `off_rover` holds back the offline fault; `alarm: true` (`stalled`, `missed_pass`, `ended_away`) opens one `rover_pass` incident, metric the state, ledger class `ROVER_PASS_FAULT`; a stale, missing or `unknown` row decides nothing and presence stands. Off the rover is the operator disabling the rover's schedule in vFarm. `npm run test:monitoring-rover`.

**CST asks the dashboard for the rover's verdict** (3 Dec 2026, Destiny — APA3). `GET /api/engine/rover-state?farm_id=` (`x-dashboard-key`, logged as `read`, `monitoringTwin.roverStates`) answers each rover's newest `rover_state` row with `roverVerdict` (`decides`, `quiet`, `fault`, `why`), so CST's topology judges the rover by the same rule as the twin and never keeps a second copy. `npm run test:monitoring-rover` pins the verdict.

**Only the newest server instance judges** (21 Oct 2026, Destiny — LOOP-1792602989664-YRKG). During a deploy the old instance once ran a pass under the old rule after the new one had, reopening 8 relay incidents. `evaluate()` claims `meta` `monitoring.judge_owner` under its advisory lock: a later-started instance takes over, an older one stands down (`skipped`), and an owner silent for 3 minutes (`OWNER_STALE_MS`) gives way. `npm run test:monitoring-owner` proves it with two processes.

**The drain rules Jason accepted, on the Engine** (9 Dec 2026, Destiny — Jason in C0CJUTHBBH8 1796729050.827769, LOOP-1795555659627-H5VJ, Jegan's receipt 5 EV-1796729298486-MF8Y). `server/src/drainRules.ts`, `RULE` the only place the numbers live, read at read time from vFarm's `drain_cycles` rows and `history.sections.automations` (contract in `docs/contracts/vfarm.md`). Tray A only: R-DRAIN-2 slow drain (baseline 300,000 ms, the program's drain step, window 360,000 ms, since 23 Dec 2026, LOOP-1797431226263-Q34J; it was 173,000 / 270,000. The duration is relay-on time, so it cannot see water leaving slowly; a day's median normal drain over 1.25 x opens, under 1.1 x closes) and R-DRAIN-5 missed drain (17:00 Asia/Kolkata daily; late when no drain row by 17:00 + the program's run, 1,140 s, + the window, because the drain is the program's last step and 17:00 + window alone would read every day late). Tray B is pending measurement. R-DRAIN-1, 3 and 4 are held until Jason accepts them. Each tray reads `present_program_state_not_sent`, `present_program_disabled`, `live_and_firing` or `live_not_firing`; R-DRAIN-5 arms only while program fdbc4719 is enabled; `operational` is false from code alone and nothing opens a Research Twin job (Jason: operational only once the program is enabled and several days of 17:00 drains show no false alarm). On `monitoringData` as `drain_rules`, so `read_monitoring_twin` and the Monitoring Twin page's Drain rules tab read it. `npm run test:drain-rules`.

**Uptime, stage targets and reading status** (26 Dec 2026, Destiny; Jason in C0ASMPYQLG3 1798243192.132949). Uptime is each counted device's own offline share, averaged (`monitoringTwin.fleetUptime`); rovers and GONE devices are not counted and are named under `uptime.excluded`. A stage target the crop profile leaves empty is filled from the farm's active threshold record (`targetsWithRecords`); two differing records leave it empty. A reading whose check failed reads `out_of_range`, never `ok` (`latestWithChecks`). `npm run test:vfarm-evidence`.

**Planned maintenance windows on a farm** (4 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796409571.836749, LOOP-1796409616586-KZTN). `server/src/monitoringWindows.ts`, migration 187, `engine_monitoring_windows`. Until this a maintenance window was only a loop's text that nothing read. A window names a farm, its devices (an entry ending in `*` is a prefix, so `relay*` is every relay), whether it covers the feed going silent (when the gateway is in it), from, to and its loop. An offline incident (and feed_silent, when covered) opening inside it carries `planned_window_id`: it is still opened and kept, but never posted by monitoringNotify, goes to the ledger tagged `planned_maintenance` (logstream.excludedReason counts it apart, so Logstream and the self-healing scorecard do too), and is left out of the farm's uptime. Out-of-range readings are never covered. `set_monitoring_window` (write connection, no agent's scope, refused on any agent token, Destiny or Jason, a reason, dry_run, audited kind `vfarm`) sets one, moves its end or ends it, and marks the covered incidents already opened inside it. Migration 187 seeded MW-1796386419080-KZTN: the Coimbatore rack's NFT install and rewiring, 12:13:39 UTC 4 Dec to end of day Fri 11 Dec 2026 in India (18:30 UTC). `read_monitoring_twin` carries `planned_windows`. `npm run test:monitoring-windows`.

**A sensor's readings can be put on hold** (23 Dec 2026, Destiny — LOOP-1796137546803-G3VH). `server/src/readingOffsets.ts`: a device in `MAPPED` may carry `hold` (since, why, lifts_when, sources). While it does, its calibration note is `status: on_hold` and says no value may be quoted, raw or corrected, and `vfarmEvidence.evidenceStatus` leaves it out of `reportable_devices` although it is LIVE, so the twins, Genie and the call line follow one rule. The reading is still stored and incidents still open. rack1_ph on v-farm is on hold from 22 Dec 2026: the probe failed and was recalibrated on 23 Dec, so the +0.25 pH offset of 10 Dec no longer applies. To lift it, the new calibration needs its own evidence record; then its offset replaces the old one and the hold goes. `npm run test:reading-offsets`, `npm run test:vfarm-evidence`.

**Threshold records: a device judged on its own bands** (8 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796657547.133819, DW-1796658247253-80B4). `server/src/monitoringThresholds.ts`, migration 233, `engine_monitoring_thresholds`. RACK1_WTEMP, the water sensor on farm 21dde23e, was judged against the tomato profile's air temperature range for its stage. A threshold record gives one device and metric its own warning and critical bands (high and low), a Slack owner, a note and an id (`TH-<farm8>-<device>-<metric>-v<n>`). While a record is active the Monitoring Twin judges that metric on it and not on the crop profile: a reading in the warning band opens a warning incident, in the critical band a critical one (an open incident that crosses into critical is raised), and the incident carries `threshold_id`. One active record per farm, device and metric; a change is a new version that supersedes it, and a trigger refuses editing a record's bands or deleting one. Migration 233 seeded Jason's v1 `TH-21dde23e-RACK1_WTEMP-temperature-v1`: warning from 26.0 °C, critical from 28.0 °C, owner Jason. `set_monitoring_threshold` (write connection, no agent's scope, refused on any agent token, Destiny or Jason, a reason, `dry_run`, audited kind `vfarm`) sets a version; `read_monitoring_twin` carries `threshold_records`, each with `say`, the sentence agents use ("Per threshold record <id>, the warning band starts at 26 °C, the critical band at 28 °C"); the record check reads a TH- id. `npm run test:monitoring-threshold`.

**A relay left on is an incident** (27 Dec 2026, Destiny — Jason in C0AFPJ5S1C1 1798376534.495569; on 26-27 Dec five channels of the v-farm rack stayed ON for 31 hours and nobody was told). `monitoringTwin.relayLeftOn` (pure) and `RELAY_LEFT_ON`, the one place the channels and the limit live: on v-farm, the pump, valve, drain and unused channels (not the light, not the NFT rack), ON over 35 minutes from the first ON after the last OFF, read from vFarm's `relay_events`; vFarm saying off wins. One critical `relay_left_on` incident per channel, told to a person by the alert pass below, closed when the channel goes off. Events that cannot be read close nothing. It detects and tells; it switches nothing. `npm run test:monitoring-relay`.

**The Monitoring Twin tells a person, and keeps what they did** (3 Dec 2026, Destiny — LOOP-1796244662836-V9JB, gap 2 of SOP 369ba36e, the P1 tomatoes monitoring bar). `server/src/monitoringNotify.ts`, migration 181, run after every judging pass and ledger sync. A real-farm incident still open `RULE.after_min` (15) after it opened is posted once as Genie in #bha-vfarm-monitoring-twin (`MONITORING_ALERT_CHANNEL`, default C0B8JTE51PG; moved from #vfarm-alerts the same day, migration 182, so vFarm's own alerts and the engine's never share a channel), as a Block Kit card (a header with a colour label, red when a device or feed is down or the fault is critical and yellow for a warning, the facts as a bullet list, the owner tagged with the ask, an Open Monitoring Twin button; when it clears the card is redrawn green), tagging the VFARM_HARDWARE lane owner, at most 5 a pass; the wait keeps faults that clear on their own from being noise. When it clears, one line goes in the alert's thread. A person's reply in that thread is the action taken: the first is written on the incident (`action_by`, `action_text`, `action_at`, `action_link`) and every one is a `monitoring_alert_action` event; read through Genie for 72 hours. The alert is claimed on the row (`notified_at`) before it goes to Slack and given back with `notify_error` if Genie cannot post (5 tries; Genie not in the channel uses no try). A simulated farm is never posted. `read_monitoring_twin`'s incidents carry the notify and action columns, so the chain signal, incident, who was told and where, what they did is one read. `npm run test:monitoring-notify`.

**Engine health holds every monitoring incident the ledger took** (2026-10-04,
Destiny — the downstream reader for UN9D path 2). The three-minute ledger poll
reads only what is live at that moment, so an incident that opened and cleared
between two reads never reached Engine health. `monitoringTwin.syncLedger`
now writes the incident into `engine_incidents` through `mirror.upsert` when
the ledger takes it and marks it closed, `resolved_by` `monitoring-twin (…)`,
when it clears. **The ledger id is the canonical id**: the read gives it as
`canonical_id` beside the twin's own `incident_id`, and it is the id Engine
health shows. The read also carries each device's `last_seen_at` (the page's
"last report" column). The same test file pins `feed_silent` on a real farm.

**Check-before-build on the log door** (5 Dec 2026, Destiny). Loops made from builders' session logs arrive through `POST /api/engine/loops`, not the MCP rail, and never carry the EDVU fields, so they are not refused: a new one that reads as build work and declares nothing gets `check_before_build: missing` and a note (new field names) and one `edvu_build_flagged` event (`buildRecordGates.flagFromLog`, pure). Nothing is lost and nothing is silent; the owner adds the fields on the loop. `npm run test:build-record-gates`.

**The start-a-build gate: every build starts here** (2 Dec 2026, Destiny — Jason's Genie Builder Phase 1, #bha-coordination 1796140937.447999, LOOP-1796149098891-M7V3; SOPs 0e0128ce and 0393fdbe). `server/src/buildGate.ts`, migration 178, `engine_build_gates`. `start()` runs the reuse check first (`reuseCheck.check`), stores every match with its score, whether the build is in Jason's mandatory scope (`inGenieBuilderScope`: an Income Board loop or watch, Pilot 1 / Stage 1, BHARAG, CST, Genie, dashboard or RAG production code, vFarm Twin PCB or hardware, reusable media) and returns a `BG-` gate id at `awaiting_choice`. `choose()` logs new, extend, fork or use_existing on one of the gate's matches before the work; at `RULE.strong` (0.7, the reuse check's strong line) new is refused and the attempt kept, unless extend or fork carries a reason or Destiny or Jason exempt it in writing. `outcome()` is the used / not used answer (not used with its reason); an in-scope build is not done, and a Genie Builder interaction not production, without it (`genieBuilder.store`), and one queued from 2 Dec in scope with no gate is not production either. Surfaces: Genie's every change request (`genieApprovals.request`, the card's decide maps extend / use what exists / approve onto the gate, and a strong-match approve or an extend asks for the reason in Genie's pop-up; the rating is the outcome), Codex submit (`surface codex`, `logged`), Claude Code (`start_build`, `choose_build_path`, `record_build_outcome`). Every match shown, of every kind, is a trust `shown` line; every choice and every answer a vote. The trail check (`builderTrail.ts`) counts PCB and hardware work and P1 infra loops as serious, a gate as a trail, and in scope a missing trail is a `violation`; `rerun_builder_trail` stores it over every log since 1 Dec. `read_genie_builder` carries `build_gates` and `builder_trail.violations`. `read_genie_builder` with `gate_id` (BG-...) returns that one gate whole (7 Dec 2026), so a gate is confirmed by id, never by whether a cut list showed it. `npm run test:build-gate`. **The twin's counter-proposal, the WHY and the exploration flag** (2 Dec 2026, Destiny — Jason in #bha-coordination 1796175730.901369; migration 179): every gate carries `north_star`, the build's lanes (the loops it names, else its words, `lanesFor`) set against North Star's weighted ranking (`laneRanking.ranking('work')`); on a top-3 lane it is aligned, otherwise it carries the counter-proposal (the top 3 with scores) and `why_asked`. Then the WHY is required in Jason's three parts (`parseWhy`: north_star, problem, alternative_rejected, fields or labelled lines, 5 characters each) on `choose_build_path` and Genie's Slack card (the reason pop-up shows the counter-proposal and asks the three parts); Genie's chat app has no box for it yet, so there it is accepted and stored `why_missing`. `exploration: true` marks an experiment judged on its upside: it needs `upside` (10 characters) and the WHY (a CHECK holds both), is not refused over a strong match, casts no `overridden` vote, and `read_genie_builder` counts it on its own track against Jason's 5 to 10% (`exploration_track`). The counter-proposal never blocks on its own; the only block is a missing WHY where there is a place to type it. North Star's tags are still the 28 Sep and 13 Oct ones, so its order is only as current as those tags. **Four fixes from Genie's read of the Phase 1 completion record** (3 Dec 2026, Destiny; C0ASMPYQLG3 1796140937.447999; migration 180): (1) a gate is never saved with an empty `north_star` (a CHECK, NOT VALID for the rows before it), and the two older gates (BX1I, ZKT5) are filled once at boot by `backfillNorthStar`, stamped `backfilled_at` with a note that it was added after the build from that day's ranking and the WHY was not asked; (2) `nudgeOpenGates` (hourly) DMs, as Genie since 1 Jan 2027 (Jason: no BG nudge under Bays), the gate's owner (`gateOwner`: the assignee of the loop it names; a gate Jason asked for with none is Destiny's; otherwise the asker, else whoever chose) for every in-scope gate chosen over `RULE.open_nudge_hours` (24) ago with no used / not used answer, else whoever chose, never Genie or a former builder, claimed on the row (`nudged_at`, `nudges`) before the DM and given back if Slack refuses; (3) Jason's 2 Dec rule, "any deviation requires the three-part WHY and goes onto an exploration track": a build chosen against North Star's counter-proposal with the WHY is `exploration` with `exploration_kind` `deviation` (a flagged experiment is `flagged` and still needs its upside), migration 180 backfilled the gates already chosen that way, and `exploration_track` counts both; (4) one ask is one gate: Genie's card passes `ask_key` (surface, channel, thread and a hash of the ask), and a second start for the same ask by the same requester inside `RULE.share_window_min` (30) answers with the first gate (`shared_gate`, one `build_gate_shared` event); and a Codex log's matches on loops it names by id do not make it a strong match (`judgedTop`), because the log is naming its own work. **SOP 5e8ecd30: a revenue path and a reusable-asset plan** (3 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796175730.901369; migration 184): a build off North Star's top 3 (the WHY is asked) or flagged exploration passes only when its WHY names a revenue path (`revenuePath`: early vFarm signups, 971 calls or a named pilot, stored as `revenue_path`) and it carries `asset_plan` {pieces, lanes, used_in} (fields or `Pieces:` / `Lanes:` / `Used in:` lines in the reason, `parseAssetPlan`); refused `revenue_path_required` or `asset_plan_required`, which reopen Genie's reason pop-up. `commercial_impact` is never read for it (Jason: unset, do not block on it). An aligned build is not held to it.

**A person approves before an agent shares, grants or deletes** (decision
2026-10-04, Destiny — LOOP-1790969736142-8185). `server/src/approvals.ts`,
migration 54, `engine_approvals`. n8n's own tool approval suspends the agent,
and an agent run inside a workflow cannot be suspended, so `share_doc`,
`grant_drive_access` and `delete_record` died with nobody asked (execution
24683). The gate is held here instead, and **only a call on an agent token is
gated** — the shared connector and the page are already a person acting.

- The tool's own checks run first, so a refusal (an outside address, a wrong
  `confirm`, `not_permitted`) is still immediate and posts no card. Then
  nothing is done: a row is stored, an **Approve / Deny card** is posted as
  Bays, and the agent is answered `ok: false, reason: awaiting_approval` with
  the card link. That is an answer, not a failure.
- **Where the card goes**: the thread the ask came from (`channel_id`,
  `thread_ts`, which the three tools now take) when it is a channel; a DM only
  when the asker is an approver; otherwise `QUOTA_ALERT_CHANNEL`
  (#bha-engine-alerts). A repeat of a call still pending answers the same
  request and posts no second card (a partial unique index on the digest).
- **Only Destiny (`U0AEW3TBYH1`) or Jason (`U0A9V97949F`) can decide**,
  checked here on the Slack id. The click reaches n8n's `Bays — Front Door`,
  which checks Slack's signature, and arrives at
  `POST /api/engine/approvals/decide` (`x-dashboard-key`). A click by anyone
  else changes nothing, is kept in `attempts`, and they are told. The claim is
  one `UPDATE … WHERE status = 'pending'`, so two clicks cannot both win.
- **Approve runs the tool's own handler**, in process, as the agent that
  asked, with the arguments stored at request time; its `engine_mcp_writes`
  line carries `approved-by:<Slack id> <APR-…>`. Deny, or 24 hours with no
  answer (a five-minute sweep), does nothing. Each outcome rewrites the card
  without its buttons and is posted back where it was asked when the card had
  to live elsewhere.
- **No silent failures**: a card Slack refuses is `approval_card_not_posted`
  and the row is `card_failed`, never left pending; an approved action that
  then fails says so on the card and answers `raise: true`, which n8n turns
  into an incident. `approval_requested`, `approval_decided` and
  `approval_expired` are written to `engine_events`.
- **The Approvals tab on Engine health** (`?tab=approvals`,
  `GET /api/engine-health/approvals`) lists the last hundred requests: what was
  asked in words, the agent, the state, who decided and when, and the card.
  Waiting, "nobody was asked" and "approved, then failed" are the only
  coloured states; approved is the accent, never green.
- `npm run test:approvals` pins all of it in process against Slack and Google
  stand-ins.

**Genie's simulate_conversation card takes parameters** (5 Dec 2026, Destiny — LOOP-1796320122196-7J09; Jason denied GAP-1796319662472-NT1A as "approval UX too rigid; parameters not adjustable"). `server/src/simulateRun.ts` (pure), migration 192, `engine_genie_approvals.run_params`. An ElevenLabs `simulate_conversation` card carries "Set parameters and approve", which opens a pop-up: channels (voice, the 971 agent; WhatsApp; `SIM_CHANNELS`), the persona, the opening line, runs per channel (1 to 5), turns per run (1 to 20) and minutes in all (1 to 30). Its submission is one `approval_decide` with `params`; `planFor` checks them and turns the stored request into the exact list of calls (every other argument kept), stored on the row and on the decided event (`sim_params`, `sim_runs`). Genie makes those calls in order, stops at the minute limit and says which runs did not happen. genie-control op `approval_get` (read only) answers a request's server, tool, args and status, so the pop-up opens with what Genie asked for. Params on any other request are refused (`params_not_allowed`); a bad choice approves nothing. `npm run test:simulate-params`.

**A P1 build has one stored debrief** (25 Dec 2026, Destiny; Jason approved the shape and storage in C0ASMPYQLG3 1798160434.086219, LOOP-1796999749131-8KZ0, SOP a478ab43). `server/src/debrief.ts`, no migration. `write_build_debrief` (write connection, Genie's scope) stores one JSON on the gate (`debrief.structured`) and the same text as an EV- record named `debrief-<gate id>`, linked by `proposal_ref`. `checkDebrief` (pure) holds the 13 parts and names every one missing; an incomplete debrief stores nothing. Every read on the MCP carries `read_at` for this (`stampRead` in `mcp/index.ts`). `build_platform_choice` carries what was chosen, why, each alternate with why not, the gates and how it is undone. **Who owes one** (`needsDebrief`): an in-scope gate from 26 Dec 2026 whose words name P1, Stage 1, safety, the charge gate or path, the front door or PY34; not a Codex log, not a gate for one approved call (GAP-). Without it `record_build_outcome` is refused and the build is never production. The builder's answer (adopted, why, rating) is written by `record_build_outcome`, never by whoever wrote the plan, and makes the debrief final. `AUTONOMY.level` is `L0`: a debrief cannot raise it, and a move needs Jason's logged decision naming SOP a478ab43. **The Self-Improvement Twin reads them** each weekday from 08:00 UTC (`scan`, `scan_build_debriefs`, dry run by default): the same fault on 3 builds in 7 days, or 2 on one SOP gap, opens one SELF_IMPROVEMENT backlog task, at most 3 a week, never the same fault twice in 30 days. It opens tasks and nothing else. `DEBRIEF_SCAN=off` stops it. The wider daily scan Jason approved in principle (loops, incidents, outside sources) is not built. `npm run test:debrief`.

**Lock refusals are found by one name and by loop** (28 Dec 2026, Destiny — RE-3 on LOOP-1798464092199-8CVV, for OQEJ).
`server/src/lockRefusals.ts`, read through `read_engine_events` with `event_type: "lock_refusal"` and an optional `loop_id`:
Genie's `genie_l0_blocked` and the held writes (`intent_write_*`, joined to `engine_write_retries`), each with lock_type,
origin, proof_type, ids, the code file and test, and intent checks per day. A read over records already held. A forced row is
never live; what a record does not say is `not_recorded`; no user id or write argument is returned. Not built from the
proposal: CI run metadata, a Slack thread index, BHARAG chunks per decision entry. `npm run test:lock-refusals`.

**The cooler run gate** (29 Dec 2026; Jason in C0ASMPYQLG3 1798553482.497169, SOP 25a30fe7, LOOP-1798553594889-8QO8). `buildRecordGates.judgeCoolerRun`, on `create_record` and `update_record` (What reworded, or started). A loop that reads as approving or running a 24-hour or direct-mains cooler run needs `cooler_f2_f3`, `cooler_low_test` (a link or EV id each), `cooler_board_location` (bench or approved rack) and `cooler_cutoff_in_path` (yes); direct mains is always refused. No exemption: only Jason's DECISION SAFETY_RULE_CHANGE changes it. It reads the loop's words only; loops from session logs and decision_log lines are not gated. Event `cooler_run_blocked`. `npm run test:build-record-gates`.

**The cooler run sweep** (29 Dec 2026; Jason in C0ASMPYQLG3 1798567957.184609). `server/src/coolerSweep.ts`, every 15 minutes, reads what the gate cannot see: loops made after the gate from session logs, and `decision_log` lines that approve a 24-hour or direct-mains cooler run. A violation is one `cooler_run_violation` event, a SAFETY VIOLATION line on FKFO and 8QO8, a line on DW-1798568004780-5FQV, and one post as Genie in the cooler thread tagging Jason and Destiny. It refuses nothing. It reads words, so a run worded another way is missed. `COOLER_SWEEP=off` stops it. `npm run test:cooler-sweep`.

**Protected records: an agent never changes them by itself** (30 Nov 2026, Destiny — Jason in the self-improvement lane, C0CMPB01EQN 1795924129.604279: "No more direct edits from agents to these surfaces", after Genie's two direct edits to KT61 on 28 Nov, audits 8666 and 8669). `server/src/protectedRecords.ts` is the one list: the loops WFJO, 9YQU, TU4O, 1YA9, JD68 and O7CU, the card KT61, the nine Pilot offer and gate cards Jason added on 30 Nov 2026 (MMV1, WGOU, KXFR, INWC, 5LIM, 1FRW, DCQT, MZDR, O7C4; GNFA stays off as Pilot-adjacent), any commercial card carrying `Pilot Contract`, `Pilot Gates`, `Pilot Decision` or `Pilot Lead` (or a write adding one), and any change to a card's `pilot_state` or `lane_state`. **On an agent token only**, `update_record`, `archive_record`, `delete_record`, `write_commercial_card_fields`, `compute_lane_state` and Research Twin's reach-back from `write_research_finding` (the job is still written) write nothing and post the approval card instead, naming the record, the reason, and every field with what it holds now and what it would hold (an append shows only what it adds). **A protected card is approved only with a why**: Approve opens a Slack pop-up asking for it (`views.open` on the click's trigger id, callback `engine_approval_why`, at least `MIN_WHY`, 10 characters; private_metadata `APR-…||channel|card ts`), whose submission comes back through Bays — Front Door and Bays — Approval Decision as approve with the why. A reply in the card's thread, `approve: <why>` or `deny`, works too (`sweepWhy`, every minute). A click whose pop-up does not open is refused `why_required` with a private note beside the card. `engine_approvals.requires_why` and `decision_why` (migration 171), held by a CHECK. The why is on the card, the events and the audit line. Adding a record is an edit to that file, a BUILD_LOG line and Jason's yes. **When Genie asks, Genie's own card is the only card** (30 Nov 2026, Destiny: one card, in the thread it was asked in): `genieApprovals.request` previews an `update_record` or `archive_record` call through its dry run (`setProtectedPreview`, set in `mcp/tools.ts`), and a protected one is stored with `requires_why` and `held_because` (migration 172) and drawn as a protected-record card showing the change; Approve answers `why_required`, Genie opens its reason pop-up (`genie_approval_why`), and the decision keeps `decision_why`. Genie then makes the call with `genie_approval_id`, and `holdProtected` lets it through once (`consumeForProtected`: the same call, approved by Destiny or Jason with a why, within the hour, never used before); anything else falls back to the engine's own card. A self-approved chat request never passes. `npm run test:protected-records`.

**`unshare_doc`, the way back from `share_doc`** (decision 2026-10-10, Destiny —
Jason's ask of 9 Oct on the Logstream v0 design note). `server/src/mcp/docTools.ts`,
write connection only, in Bays' scope. Until it, this server could open a file
to anyone with the link and had no way to close it again. It removes Drive
permissions of type `anyone` **and nothing else**: the domain permission and
every named person are never touched. Three rules: a file with no public
permission is refused `not_public` and nothing is called; **the permissions are
read again after the removal and it is `ok: true` only when none of type
`anyone` is left** (`still_public` and `failed` otherwise, never reported
closed); and it is the fourth of `GATED_TOOLS`, so an agent's call posts the
same Approve / Deny card `share_doc` does. Closing is the safe direction, but
one rule for every sharing change has no exception to remember. Unlike
`share_doc`, `dry_run` reads Drive: what would be removed is a fact about the
file. Audited on `engine_mcp_writes` (kind `google_drive`). `npm run
test:approvals` pins it (checks 13 to 15).

**Read back, validate, retry once, then an incident** (13 Nov 2026, Destiny — Jason in C0AF7AGC2UV
1794497180.571389; SOPs 4c413e97 and 05ccd8ab; watch DW-1794529248141-RHRX). The standard for every step
where an agent turns an ask into a decision, a loop move or a reply. `server/src/intentCheck.ts`, migration 135,
`engine_intent_checks`. Four places:
- **Bays' writes, before they land.** On Bays' token, `update_record` / `create_record` / `archive_record` on
  loops, `move_loop`, the four Decision Watch writes, `send_nudge`, `post_file` and `edit_sop` run the check in
  `mcp/index.ts` before the tool: the ask is read from Slack by this server (the `ask` argument Bays is shown on
  those tools: channel, thread and message ts from its context block; a tool carrying a channel and thread falls
  back to the newest message a person posted there; a scheduled run names its task, which must be one Bays has;
  case, dash style and the trailing schedule note in brackets do not count, and a name fitting two tasks fits none),
  and Haiku answers whether the action (the loop and what is done to it, a watch's owner and wording, who a
  message goes to and what it says) matches. A miss writes nothing and answers `intent_mismatch` with the reason;
  a second miss on the same ask and tool within 6 hours answers `intent_mismatch_repeated` and opens a warning
  incident on the Bays lane (subsystem AGENT, class INTENT_MISMATCH), copied to Engine health. No ask is
  `ask_required`, not counted as a miss. **When neither model gives a verdict nothing is written** (27 Dec 2026,
  SH-1, LOOP-1798309080887-OQEJ; `server/src/writeReplay.ts`, migration 268, `engine_write_retries`): the answer
  is `intent_check_unavailable` with `held_as` WR-…, one incident opens (class CHECK_UNAVAILABLE), and a
  one-minute sweep replays it with the check run again (2, 10, 30 minutes, then hourly). A refusal on replay
  ends it; so does a replace or close on a record changed since (`stale`) and 24 hours unchecked (`expired`);
  each of those is alerted, and only a replay that lands closes the incident. A guard refusal is never held.
  The `INTENT_OUTAGE_PASS` rollback switch was removed on 30 Dec 2026, after two clean days.
  An unchecked reply is an `answer_check_unchecked` / `intent_check_unchecked` event,
  and the third in an hour opens one Bays-lane incident (class CHECK_UNCHECKED). Dry runs, approved calls and
  every other caller are not checked. `npm run test:intent-provider-outage`.
- **Every Bays and North Star reply** (n8n `Bays — Agent Delivery`, Slack and panel paths, and `North Star —
  Agent Delivery`, Logstream's guidance asks included): `POST /api/engine/answer-check` before anything is
  posted. A miss is asked once more on a fresh memory; a second miss is delivered as a failure and raised. The
  Codex summary chain's own check (12 Nov) stays as a second line.
- **Loop closes from a log review** (`Bays — Submit Actions`): `POST /api/engine/loop-close-check` checks each
  proposed close against the log, once more on a fresh call when doubted; a close both calls find unbacked is
  advanced instead, with the reason on the Codex, and one `log_loop_close_held` event. A close is never added.
- **Media Twin rewrites** (`Media Twin — Rewrite Draft`): `POST /api/engine/rewrite-check` checks each rewritten
  platform against Jason's note; a miss is asked once more on a fresh memory; a second miss saves nothing and
  raises.
**Genie's replies use the same check** (16 Nov 2026, Genie rebuild step 4.6): Genie posts `agent: 'Genie'` to `POST /api/engine/answer-check` before a Slack reply, asks itself once more on a miss, and raises a second miss in #bha-pipeline-errors. **A Bays reply that hands the question to Genie answers it** (19 Nov 2026, execution 99724: judged a non-answer, the retry made Bays answer as well as Genie): Agent Delivery sends `channel_id` and `thread_ts`, and `handedToGenie` passes the reply when it says it was handed to Genie and a `genie_handoff_requested` event for that same thread is under 15 minutes old.
Add a new intent-driven write tool to `intentCheck.CHECKED` with its `describe` line, or it is not checked.
**The check always sees the change it judges, and a blocker note is not the builder's work** (22 Dec 2026, Jason in C0ASMPYQLG3 1797908866.543339, IC-1797908653143-AA6C: a P1 blocker note sent as JSON text was shown to the check as an empty change and refused). `intentCheck.objectArg` reads `append`, `fields` and `replace` the way the writer does, `updateView` shows all three, and a change that cannot be read is said to be unreadable, never blank. The rule: when Jason or Destiny said open items must be closed, blocked or re-dated on their loops, an agent may record that an item is still open (Blocked By, Blocked Tag, Blocked Why, Unblock Date, or a dated decision_log entry). It may never state the builder's value or evidence as settled, call an item done, set an agreed date, or change status or owner.
**An agent never does work the ask puts on a person** (25 Nov 2026, Jason in C0AD3PM603T 1794344445.193729, INC-BAYS.AGENT-137: Genie tried twice to post Ahad's DK0O A/B/C map for him, and the check refused it only on two facts). The check's rule: when the message tells a named person to produce something themselves (their own classification or sign-off of their loops and watches, their summary, evidence, answer, log or decision), an agent posting, sending or writing it for them is a miss, even with every fact right and the agent tagged. Reading and reporting the records, flagging mismatches and checking proof once the person has labelled their items stay allowed where asked.
**A question handed to Genie is Genie's ask** (25 Nov 2026, INC-BAYS.AGENT-136: Genie's write recording Jegan's WFJO update was checked against the thread's opening post, a marketing plan, and refused twice). An `ask_genie` hand-off has no Slack message, so Genie names the thread root; on Genie's token, when a `genie_handoff_requested` event for that channel and thread (30 minutes) is newer than the message named, the hand-off's question is the ask and the thread's newest messages its context. The event keeps the question to 5,000 characters.
**An ask is anchored on a person, never on a pasted ts** (2 Dec 2026, Jason in C0ASMPYQLG3 1796142966.159259: Genie's five P1 monitoring loops were refused twice as `ask_not_found` because the ts it was handed was not in the thread). `ask.message_ts` may be `"latest"` (the newest message a person posted in the thread) or `"latest:<name or Slack id>"`, and `ask.latest_from` does the same: the server finds that person's newest message (`pickAnchor`, pure, names from `NAMES`; a name that is not exactly one person is refused, never guessed). A ts not in the thread is refused naming the newest messages from people with their ts (`anchorHints`). `npm run test:intent-check`.
**Every tagged id the check is shown carries its name** (25 Nov 2026, INC-BAYS.AGENT-134 and -135: Genie's nudge to Destiny was refused twice because the check saw `<@U0AEW3TBYH1>` and could not tell it was Destiny). `intentCheck.named` adds the name after each `<@id>` in any text the check is shown, from `NAMES` (the roster plus Bays and Genie); a new builder goes on the roster in `northStarTools.PEOPLE`.
**A loop the action names is shown to the check as the dashboard holds it** (13 Nov 2026, Destiny — audit 6314: a nudge naming LOOP-1793620799001-3NBE by its own title was refused because the title was not in the thread). `recordsFor` reads each LOOP- id in the action (title, status, lane, owner) from `engine_loops`, never from Bays; a fact that matches is supported, one that neither the thread nor a record shows is still a miss.
**A loop update shows each field with what it holds now** (15 Nov 2026, INC-BAYS.AGENT-097: Bays was refused twice appending a pointer to 6I62's empty Progress Note, because the check saw only the new text and read it as a replace). `fieldChanges` writes each field set as `name (empty now | now "…") -> "new"`, and the rule tells the model that setting an empty field is an append.
**What a record holds before the action is marked as context, and a sent text is never clipped** (18 Nov 2026, INC-BAYS.AGENT-110 to 113). A loop's status and owner and a watch's owner and owed text are shown as "as it stands now, before this action", and the rule says they are not part of the change: an add to OWYM's next step was refused twice because the watch already owed items the message never named, and a Progress Note add to 3DBC was refused because "assigned to Jason" read as a reassignment. A DM or SOP text is shown whole up to 6,000 characters (`shown`), and past that the view says it is shortened and sent whole: Jason's word-for-word DM was clipped at 1,500 and refused twice as cut off.
`npm run test:intent-check`.

**One part of a several-part ask is a match, and a refusal says how to close** (23 Dec 2026, Destiny — IC-1798063980074-54AB: Jason approved 3ACF's close and asked for a reference line; Genie sent the line alone, was refused twice because the loop stayed In Progress, and told Jason it cannot change a loop's status). The check's rule: each thing a message asks may be its own call, and a call that does one of them is a match unless it claims the rest is done. `closeHint` (pure) adds to a refusal, only when the message asks for that loop to be closed and the call did not close it, the one `update_record` that does; that call still goes through the check and every close guard. `npm run test:intent-check`.

**A check with no verdict is asked once more with thinking off** (25 Dec 2026, INC-BAYS.AGENT-366 and -368). Haiku 5.5's thinking counts in `max_tokens`, so on a long ask it spent all 1,500 and answered nothing, and the write went through unchecked. `ATTEMPTS` in `intentCheck.ts`: 4,000 tokens with thinking, then 1,500 with `thinkingOff`, on each route, for the intent check and the reply check. A credit refusal or provider error is not asked again. Give any new Haiku check room to think. `npm run test:intent-miss`.

**A verdict cut off mid-answer is still a verdict** (4 Dec 2026, Destiny — IC-1796411756887-91B9: with Anthropic out of credit the OpenRouter backup stopped at the token limit after `{"match": false, "reason": "…`, and Genie's update_records went through unchecked). `parseVerdict` falls back to `salvageCut`: an answer that opens a JSON object, never closes it, and has already given `match` as true or false is read as that verdict, its reason marked as cut off. A cut answer with no boolean match is still unchecked. `npm run test:intent-check`.

**A voice note is read as words, and the agent's own earlier attempts count as facts** (28 Nov 2026, Destiny — INC-BAYS.AGENT-142: Jason asked Genie by voice note to post on the Pilot 1 gates and to tell Destiny what had failed; the check read the voice note as blank and refused the post and four DMs). Every message the check reads (`resolveAsk`) is shown through `said`: a voice note as `[voice note, transcribed: "…"]`. Genie's `/api/genie/read-thread` attaches `genie_transcript` to each voice note (its own transcription, cached by file id, four new ones a call); where Bays can read the thread, `hearVoiceNotes` transcribes with `transcribe_slack_audio`'s function (three a check). One nobody could hear reads as such, never as blank. The model is also shown the agent's own checked writes in the same conversation in the last hour (`attemptsFor`), so a message saying a post was refused and why is supported. `npm run test:intent-check`.

**An intent-check incident the engine fixed itself closes itself** (19 Nov 2026, Destiny — Genie rebuild step 9.3). `server/src/intentHeal.ts`, a sweep every 5 minutes and once 90 seconds after any pass that follows a repeated miss. A Bays intent-check incident is closed `self_healed` (ledger open → retrying → self_healed, `resolved_by` `intent-check (…)`, a `record_writes` line, actor `intent-heal`) only when, within 30 minutes of the miss that opened it, Bays' check on the **same ask, same tool and same record** (the LOOP-, DW-, TASK- … id the action names) passed **and that write landed** (an `engine_mcp_writes` line with a landed outcome naming the record). A pass on a different record is not the fix (13 Nov: a watch that passed was not the one that missed), and a write that names no record (a new loop, a DM) is never closed here. Anything else stays open for a person. Each close posts one line in #bha-self-healing as Bays (`SELF_HEALING_CHANNEL`, default C0C3AGDQWDS) and writes one `intent_check_self_healed` event dated by the passing check, which the scorecard counts as an engine fix (kind `intent_retry_passed`). A case a person already closed that meets the same rule gets the event with `backfilled: true` and the ledger untouched. `npm run test:intent-heal`.

**A Decision Watch escalation is a training event, not only a penalty** (3 Dec 2026, Destiny — Jason in D0AF0DG8ZPY 1796170692.647259, LOOP-1796240725185-Z2Z5). `server/src/watchLessons.ts`, migration 185. The escalation post asks the owner to start their reply with why it was missed; a sweep every 10 minutes reads the owner's first reply after the escalation (escalations from the last 30 days, threaded, not fixtures), stores it once in `engine_watch_miss_reasons` as written with a category (`categorize`, pure, from their own words: forgot, didnt_see, unclear, blocked, else other), posts one confirmation in the thread as Genie (only within 3 days of the escalation) and writes one `decision_watch_miss_reason` event. Each class of watch (the lane group: vFarm, CST, Engine, Media, Capital, else General) has a note in `engine_watch_class_notes` on why answering it helps the engine and what ignoring it costs, seeded in Destiny's words and rewritten only by Destiny or Jason (`set_watch_lesson`, write connection, no agent's scope; the old text kept in `history`). Reminders 2 and 3 carry the note and the owner's own past reason for that class; reminder 1 does not. `read_watch_lessons` (both connections, in Bays', Genie's and North Star's scopes) is how the agents reuse it near escalation. **The pay penalty is not touched**: nothing here reads or writes `watchPenalty`. `npm run test:watch-lessons`.

**Decision Watch posts as Genie** (23 Nov 2026, Destiny). Reminders, escalations and the combined DM go out through `genieSlack.postAsGenie` (Genie's `/api/genie/post-card`, guarded); where Genie cannot post, Bays posts and the fallback is recorded (`posted_as`, `decision_watch_genie_fallback`). A watch whose thread is someone's DM with Bays (a D… channel, which Genie cannot post in) is reminded in the owner's DM with Genie, with a link back to the thread; Bays posts in the thread only if that fails. Bays still reads the threads and handles snoozes and closes.

**Outbound Slack has a destination guard** (2026-10-10, Destiny — agent maturity
re-score). `send_nudge` and `post_file` (`server/src/mcp/slackTools.ts`) send at
once to a person with a Builder Profile or to an approver, which is every DM
Bays sends day to day. A DM to anyone else, **on an agent token only**, waits on
the same Approve / Deny card `share_doc` uses (`unknownRecipients`,
`approvals.DESTINATION_GATED_TOOLS`); a channel target is not held. Decided in
code, never in the prompt. A dry run says `would_wait_for_approval`. `npm run
test:approvals` pins it (check 16). `Bays — Slack Send`, the workflow tool the
digests post with, is not behind it.

**Channel posts have the guard too** (2026-10-11, Destiny). n8n's
`Bays — Slack Send` asks `POST /api/engine/slack-destination`
(`x-dashboard-key`) before it posts. `slackTools.destinationVerdict` decides: a
destination is known when it is in `channel_tracking`, one of `ENGINE_CHANNELS`
(or `SLACK_KNOWN_CHANNELS`, `QUOTA_ALERT_CHANNEL`), a channel a person has
already approved a post into, a person with a Builder Profile or an approver,
or a DM Slack says is with one. **Where Slack will not say who a DM is with**
(Bays' token has no DM-read scope, `missing_scope`), the person is read back
from Bays' own confirmed `send_nudge` DMs into that channel
(`dmPersonFromHistory`, 14 Oct 2026, Destiny): a post into Jegan's DM by its
D… id was held for approval the day Bays had DM'd him there by user id.
Known answers `allow` and n8n posts as before.
Unknown is not posted: the message is stored on the approval and
`post_channel_message` (write connection, third of `DESTINATION_GATED_TOOLS`,
in no agent's scope) posts it whole once Destiny or Jason approves. **A DM
Slack cannot name is held, never read as known.** A card that cannot be posted
answers `held_failed` with `raise: true`. `npm run test:approvals` check 17.

**The publish check** (2026-10-11, Destiny). `server/src/publishGate.ts`,
migration 70, `engine_agent_versions`. n8n has no agents API, so this server
cannot see or undo a publish. It starts when `record_agent_inventory` records an
agent whose `active_version_id` changed: one row and one `agent_version_changed`
event (`agent_rolled_back` when the agent has run that version before). Three
minutes after the last change it asks `Agent Evals — Runner` for one run
(`POST /webhook/agent-evals-run`, `x-dashboard-key`; at most four a day). The
first finished run started after the change is the verdict: **a case that
passed in the run before the change and fails after it is a regression**, and
one alert in the engine alerts channel names the cases and the version to
publish again. A case already failing before is named and is not a regression.
No finished run in 90 minutes is `no_eval` and is alerted too. **It never
publishes or rolls back.** The Agent maturity page lists the changes.
**A read with fewer skills than the row held is alerted at once** (6 Nov 2026, `agent_skills_dropped`, by name, whether or not the version moved; it changes nothing).
**The live versions are read once a day** (6 Nov 2026, Destiny; `server/src/skillWatch.ts`): the inventory reads the draft, and only when somebody records it, so on 1 Nov agents ran on versions with no skills for days and nothing said so. Every agent's active version is read, its skills compared with what that version's agent held live on the last read (`meta` `skill_watch.live.<id>`), and a loss alerted once (a post Slack refuses is tried on the next pass). An agent n8n cannot read is one alert a day, never read as fine; a clean pass is one `agent_skills_checked` event. It changes nothing on n8n.
**n8n's update of 14 Nov 2026 is not a loss by itself** (Destiny): it moved skills into one project library with unique names, renaming a backup's copy to `<name> (<agent name>)`, and it read every version published before it (now `isLegacy`) with no skills. Both comparisons strip that suffix (`skillWatch.baseName`, `publishGate.droppedSkills`), and a loss on the **same** active version keeps the baseline and says nothing was published (`skillWatch.judge`), so a bad read never becomes the new normal. The update also dropped skills created in the days before it (One true home on all eight agents, all of Media Twin's); their texts are kept in `docs/agent-skills/` and were restored and republished the same day. `npm run test:skill-watch`.
**Every agent declares the model key it runs on** (4 Dec 2026, Destiny — Jason in C0A90TS44T1 1796360085.353149, the 219J pattern: on 3 Dec the four agents were found on another organisation's Anthropic key, out of credit). `server/src/modelKeys.ts`: `BHA_MODEL_KEYS` is the one list of BHA-owned model credentials (n8n credential ids: Anthropic `Azyh6tmDAXXTUdPz`, OpenRouter `obXfGhI1zrHGWcKo`); adding one is an edit there and a BUILD_LOG line. The daily skill watch reads each agent's LIVE version and `modelKeys.check` stores its key (meta `model_key.live.<agent>`), writes `agent_model_key_changed` when it differs from the last read (never a silent swap) and `agent_model_key_not_bha` with one alert in the engine alerts channel when the key is not on the list. `read_providers` carries `model_key` (main and backup) per agent. It changes nothing on n8n. `npm run test:model-keys`.
**An agent archived in n8n is retired, not unread** (28 Nov 2026, Destiny: the watch alerted daily that it could not read "Media Twin (OpenRouter backup)" kjj4cf1wYANoNBVk, archived when oqahGbB45yxiTXcA replaced it). `engine_agent_inventory.retired_at` and `retired_reason` (migration 167, which retired kjj4); when n8n answers that an agent "is archived", the skill watch sets them, writes one `agent_retired` event and never reads that agent again. A retired row stays as history; the skill watch, `record_agent_inventory` with `all`, read_providers and the scheduled runs page skip it. `npm run test:skill-watch`.
**Record the inventory after every agent publish**, or none of this starts.
The runner also writes one `eval_run_cost` event per run (account usage before
and after), which `get_agent_spend` returns as `eval_runs`. `npm run
test:publish-gate`.

**The draft eval: an agent tested before it is published** (2026-10-13, Destiny
— agent maturity, evaluation and change control: "the eval still follows the
publish"). `server/src/draftEval.ts`, migration 74, `engine_draft_eval_runs`.
`run_draft_eval` (write connection, no agent's scope) asks every active case in
`agent_eval_set` for one agent of its **unpublished draft**, through n8n's own
`call_agent` (`n8nMcp.callAgentDraft`, Preview chat, a fresh session per
answer), every repeat, with the runner's context block, scored by the runner's
Score Answer checks ported as `score`. A case passes only if every repeat does;
a regression is a case that passed in the latest finished production run and
fails on the draft. **The draft's config hash is read before and after**: a
draft edited mid-run is `draft_changed`, never a verdict. Refused with nothing
asked when `N8N_MCP_TOKEN` is unset, the OpenRouter balance is under $5 or
unreadable, a run is already going for that agent, or there are no cases. It
runs in the background (three at a time, 120 minutes at most); a credit refusal
stops it (`stopped_credit`); a run left `running` at boot is `interrupted`.
`read_draft_eval` reads a run case by case. **It never writes to
`engine_eval_runs`**, whose six readers treat every row as production.
North Star answers are scored raw (the runner's pronoun guard is not applied)
and the run says so. **The publish check reads it**: when the inventory records
a version change, `publishGate.draftCheck` looks for a finished draft run whose
config hash is the config now published. Passed is `passed_before_publish`; a
failed run or none posts one alert in the engine alerts channel at once ("went
live without a draft eval"). The eval after the publish still runs. The Agent
maturity page shows the draft verdict beside each version. **A skill edit is a
change** (18 Oct 2026, LOOP-1792328810473-P3UV): n8n's `configHash` does not move
when a skill is edited, so the hash compared everywhere here is `n8nMcp.changeHash`,
`cs1:` + sha256 of the configHash and every `skillHashes` entry; draft runs made
before it carry n8n's plain hash and no longer match. **An Anthropic backup is
tested with its primary's cases** (18 Oct 2026): `run_draft_eval` takes a backup's
n8n agent id (`BACKUPS` in `draftEval.ts`), asks that agent's draft, and stores
the run under the backup's id, so the publish check matches it like any other. **A backup's run is
not gated on the OpenRouter balance** (25 Oct 2026): it spends Anthropic credit, which has no API
to read, and stops at the first answer the account cannot pay for. **A main agent's run falls back
to its backup by itself** (25 Oct 2026, Destiny: "evals have a backup the way Bays works"): when
OpenRouter is under $5 or unreadable, or runs out mid-run (the whole run starts again on the
backup, never a mix), the run asks the backup instead, but only when `behaviourDiff` finds the two
drafts the same in everything but name, model route, credential and scheduled tasks (instructions,
tools by name, MCP permissions, skills by name, memory, config, custom tools;
`EQUIVALENT_BACKUP_TOOLS` names the one deliberate stand-in, the backup's GitHub workflow). The two
run the same model by different routes, so the verdict is about the same change: the run stores
`covers_agent_id` and `covers_config_hash` (migration 95) and `verdictFor` matches it for the main
agent too. A backup that differs is refused `backup_differs`, naming what; this server never edits
an agent to make them match. The main draft is read again at the end, and a changed one is
`draft_changed`. **To change an
agent: edit the draft, `run_draft_eval`, publish only once it reads passed,
then record the inventory.** **A run lives in one process** (3 Nov 2026): a process marks its own runs interrupted on SIGTERM, and a one-minute sweep marks any run no live process holds once it is 15 minutes old, so a run started in the gap while a deploy hands over cannot read `running` for good and block its agent. `npm run test:draft-eval` pins the pure parts.

**Evals cost less** (2 Nov 2026, Destiny: about $626 of the $2,712 OpenRouter spent from 11 Oct to
2 Nov went on eval runs). `draftEval.repeatsFor` is the one rule, kept in step with Expand Repeats in n8n's
runner: a case is repeated only where the answer is a judgement (North Star's cases, or checks with
`"judgement": true`); every other case is asked once, so all three agents are 62 answers, not 120. The
publish check asks the runner for **only the agents that changed** (`agents` in the body), settles a
version whose exact config passed its draft eval on that run without asking for a second, and matches
before and after runs that hold that agent's cases. The runner stops at $10 spent on OpenRouter
(`max_usd` may set another) and raises it. `npm run test:draft-eval`, `npm run test:model-spend`.

**Tokens and tool calls are on every ask** (2026-10-10). The three Agent
Delivery workflows write `Prompt Tokens`, `Completion Tokens`, `Total Tokens`,
`Tool Call Count` and `Tool Calls` (tool names in order, ` > ` between them) on
each ask row, read from the agent node's own output and null when it gave none.
`get_agent_spend` (`server/src/mcp/spendTools.ts`, read, both connections) adds
them up per agent: tokens, never money, because no price is stored. A scheduled
task run and a failed run carry none and are counted apart, never as nought.

**`nudge_outstanding`, a nudge on everything a person holds** (4 Dec 2026, Destiny — Jason's 3 Dec ask in C0ASMPYQLG3 1795540055.503789, after Genie tried three times and sent 44 of Jegan's 145 loops). `server/src/mcp/nudgeOutstandingTools.ts`, write connection, in Bays' and so Genie's scope. One DM per person (numbered parts only when one message cannot carry it, `PART_CHARS` 30,000): every open Decision Watch, every escalated one under "Escalated, still owed", every Open or In Progress loop they are assignee or working builder on, one line each with id and links, `top` ids first. Built in code from the tables (`buildMessages`, pure), so nothing is cut; sent through `send_nudge`'s own handler (as Genie on Genie's token). `dry_run` returns the text and counts. `npm run test:nudge-outstanding`.

**`delete_codex_log`, the Codex page's delete over MCP, with the pay rows** (31 Oct 2026,
Destiny: no manual steps; Q2VC's approved test log B was refused by `delete_record`).
`server/src/mcp/codexDeleteTools.ts`, write connection only, in no agent's scope, refused on any
agent token. Calls `store.deleteCodex`, the Codex page's delete, so the whole row goes to
`record_deletions` first; approved logs included. Its pay rows (`engine_pay_sessions` with the same
Codex Entry ID) go with it, each copied to `record_deletions` through `mirror.deleteRow`, so a deleted
log never stays on the pay record as owed. Refused when any pay row says Paid (`already_paid`), when
the log matches two rows (`ambiguous`), and without confirm `DELETE <Codex Entry ID>` (the Submission
ID when there is none). Destiny or Jason, a reason of 3 to 1,000 characters, `dry_run`. Audited on
`engine_mcp_writes` (kind `codex`).

**Reads of the services builders work on** (4 Nov 2026, Destiny: the code check, Bays and the dashboard should
check a claim against the source). `server/src/serviceReads.ts`, `server/src/mcp/serviceTools.ts`. `read_github`,
`read_render`, `read_twilio`, `read_elevenlabs` and `read_stripe` (read only, both connections; in Bays' scope until 20 Nov 2026, when they came off it because those services are Genie's, read through their own servers): a GET
to a path on `ALLOWED` and nothing else, so a broad key still reads only what the lists name; Render's environment
variables are on no list. 30,000 characters a call (`offset` for the rest), secrets redacted, and on an agent's token
customers' numbers and emails are masked. An unset key is `not_configured`. Keys, no defaults: `GITHUB_READ_TOKEN`,
`RENDER_READ_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_READ_KEY_SID`, `TWILIO_READ_KEY_SECRET`, `ELEVENLABS_READ_KEY`,
`STRIPE_READ_KEY`. **`twilio_admin`** (write connection, no agent's scope, refused on any agent token, Destiny or
Jason, audited kind `twilio`) uses `TWILIO_ADMIN_KEY_SID` and `TWILIO_ADMIN_KEY_SECRET`: a GET runs at once, a POST or
DELETE only with `confirm: "<METHOD> <path>"`. `npm run test:service-reads`.

**`verify_vfarm_deploy`, one audited check of a vFarm deploy** (23 Dec 2026, Destiny — LOOP-1797861489159-3ACF; Jason's ruling of 21 Dec, C0AFEAEHWR2 1795565723.267269). `server/src/vfarmVerify.ts`, `server/src/mcp/vfarmVerifyTools.ts`, write connection, in Bays' and so Genie's scope. Leg A: every CI job and step of the runs whose head_sha is the deploy commit, by merge commit and never by PR number. Leg B: vFarm's own `GET /api/v1/ops/verify/stats`, run now and read back. `combine` is the rule: `verified` only when both legs were read and passed, `failed` when both were read and something did not pass, `builder_verified` (the leg named) when one could not be read. Both legs read is one EV record (live_natural) carrying the run id, the time and the audit id; otherwise nothing is saved. vFarm normally runs a later build than the commit asked about, so `commit_matches` false is no fault; `running_build` says whether that build contains the commit. `VFARM_VERIFY_KEY` (vFarm's read-only `dashboard-verify` service key, v-farm only, no default) goes to vFarm and nowhere else; `VFARM_API_URL` is optional. Audited kind `vfarm_verify`. `npm run test:vfarm-verify`.

**BHA's Onshape CAD, read and changed** (9 Dec 2026, Destiny: the CAD holds every part, dimension and render, and Genie and Claude should read it). The Onshape account is cad@bhanetwork.org under the BHA company (Pro Discovery). `read_onshape` (read, both connections, in Bays' and so Genie's scope) is a GET under documents, part studios, parts, assemblies, BOMs, metadata, drawings, elements and folders (`serviceReads.ALLOWED.onshape`), on `ONSHAPE_ACCESS_KEY` and `ONSHAPE_SECRET_KEY` as Basic auth (`ONSHAPE_API_URL` optional, default the v10 API), with the service reads' cut and redaction. `onshape_admin` (write connection, no agent's scope, refused on any agent token, Destiny or Jason, audited kind `onshape`) sends a POST or DELETE only with confirm `<METHOD> <path>`. **Every Onshape answer starts with `next`** (`serviceReads.onshapeNext`, pure, 9 Dec 2026, after Genie paged the NFT Rack's document record with offset instead of reading its elements): the ids it carries and the exact next call, down to the bounding box's size in mm. Both key halves are in Bitwarden. `npm run test:service-reads`.

**Apify usage, read and watched** (19 Nov 2026, Destiny: the free plan's $5 ran out mid-month and BHA RSS lost its YouTube transcripts and LinkedIn posts with no warning). `read_apify` (read only, both connections, in Bays' and Genie's scopes) reads `/users/me/limits`, `/users/me/usage/monthly`, `/actor-runs` and `/acts` on `APIFY_READ_TOKEN` (no default); `/users/me` is on no list, because it carries the proxy password. `server/src/apifyUsage.ts`, an hourly timer: reads the month's usage and the plan's included credit (`plan.monthlyUsageCreditsUsd`, never a typed budget) and posts one line in the engine alerts channel as Bays at 50%, 80% and 100% of it, and once per cycle when the month is on pace to run out early, naming the day. A post Slack refuses is tried again next hour; each one is an `apify_usage_alert` event. It reads and posts; it changes nothing on Apify. `npm run test:apify-usage`.

**The Key registry and the Stage 1 table** (5 Nov 2026, Destiny; Jason, #bha-coordination 1793822857.081889 and DM 1793820617.412249). Registry kinds `keys` (`registry_keys`, the Keys tab) and `stage1` (`registry_stage1`, the page `/stage-1`), migration 117, read and written by `read_registry` and `write_registry`. Bitwarden is the single holder of every secret: `keys` says where one sits and who may touch it, and has no value column. This supersedes "there is no credentials registry" only in that sense; the old credentials kind stays unserved. `stage1` holds Jason's four statuses and dates, never a pay figure or contract text, because the dashboard has one shared login and agents read this database. **Builders are pointed to Render** (30 Nov 2026, Destiny, LOOP-1794079823001-0A9Z; this replaces moving all 121 keys into Bitwarden): almost every key is already an environment variable on the Render service that uses it, so a key row's access path sends a builder there (migration 176 filled the empty ones) and the Keys tab says so; Bitwarden holds the admin logins.

**The comp snapshot** (12 Nov 2026, Destiny — Jason, DM D0AF0DG8ZPY 1794498144.803619: one current snapshot of every founder's equity, stage and pay, the waterfall, knowledge capture and production income, "on a single Codex page you keep updated"). `server/src/compSnapshot.ts`, migration 134, `/comp-snapshot` behind the admin login (`GET /api/comp-snapshot`, in `adminAuth.gated`), not a Codex SOP, because BHARAG is read by every agent and this holds pay. Sections are Destiny's (`engine_comp_snapshot`), written only by `write_comp_snapshot`; every change keeps the text it replaced in `engine_comp_snapshot_history`, which the database refuses to edit or delete. The day rates (`engine_pay_rates`) and the Stage 1 table are read live, never typed. `read_comp_snapshot` and `write_comp_snapshot` are on the write connection, Destiny or Jason, refused on any agent token; the audit line carries the text's length and sha256, never the text. `engine_comp_*` is on the agent SQL refusal list.

**The admin login and the agreements** (5 Nov 2026, Destiny). `server/src/adminAuth.ts`, `server/src/agreements.ts`, migration 119, `/admin`. A second gate behind the team login, one password in Bitwarden shared by Destiny and Jason, who says who they are at sign-in (declared, as every name under the shared login is), a separate `bha_admin` cookie for eight hours. It fails closed. The hash is in `engine_admin_auth`, set once on `/admin` with `ADMIN_SETUP_CODE` so nobody else sees the password; `ADMIN_PASSWORD_HASH` overrides it for a reset. **`adminAuth.gated` is the one list**: Pay Tracker and its Code checks tab, the agreements, Reject, Approve, Send back and Delete on a Codex log, and Approve on a Media Twin draft. The Stage 1 rows and the Tools tab's costs and cards are left out of `/api/registry` without it, and writing them is refused. `stage1` stays readable by `read_registry`, so Bays can say where someone stands: it holds no pay and no contract text. **The agreements are AES-256-GCM under `AGREEMENTS_KEY`** (on the service and in Bitwarden, no default, never a plain fallback), so the table is unreadable to `query_postgres` or a backup; DocuSign stays the record of what was signed. Upload on the Stage 1 page. **The Stage 1 table reads; a row opens a window** (`?person=<id>`) with every field, edited there, and the agreement word for word: a PDF is the document in a frame (`/file` is the one route that is `X-Frame-Options: SAMEORIGIN`), a Word file its text (`/text`), and upload is in the window. The first four copies came in once through a sealed seed file on boot (`importSeed`); it finds no file now and does nothing. **`send_agreement`** (write connection, Bays' scope) sends the file straight to Destiny's or Jason's own DM as Bays and returns none of its contents, so nothing reaches a model; the requester is declared, so what holds is that those two DMs are the only destinations. **No agent token reads pay, leads, agreements or costs**: `get_page_data` marks an agent's loopback `__agent=1`, which the gate refuses for those routes and for `/api/vfarm/leads`; `read_registry` drops costs for an agent; `assertAgentSql` refuses those tables on `query_postgres`, and the functions that could build a query from a string. A person on the connector is not held by any of it. `npm run test:admin-gate`.

**The log pre-check: the exact review, before submitting** (10 Nov 2026, Destiny). `server/src/logPrecheck.ts`, two reads under `x-dashboard-key` that write nothing. `POST /api/engine/log-precheck/prompt` (`{transcript, source?}`) reads `Bays — Submit Actions` from n8n on every call and returns the `Layer 1 — BHA Log Review` system message, its prompt with the log put in place of its two expressions (any other expression is refused 409, never guessed), and the `Layer 1 Output Parser` schema. `POST /api/engine/log-precheck/pay` (`{review, builder_user_id, transcript?, session_url?}`) runs `paySuggest.relogCheck` and `suggest` on that answer, the functions the Codex write runs. n8n's `Engine — Log Pre-Check` runs the review with the same models between the two and answers with the pay Jason's card would show and what each short part needs. **It runs the completeness check too** (11 Nov 2026, Destiny: a log the pre-check read at 100% was parked by Layer 0 for a missing proof type): `/prompt` also returns `Layer 0 — Completeness Gate` with its three expressions filled as the run fills them, `/pay` takes its answer (`layer0`) and runs `layer0Missing`, a port of `Evaluate Layer 0 Gate` whose code is hashed on every read (`L0_EVAL_SHA`; a change is a 409 until the port is updated), and `ready` is true only when nothing would be parked, the verdict is Aligned & Moving the Needle with no red flags, and the pay is a full day. `npm run test:log-precheck`.

**A pay note is linked to its Codex Entry ID on the next Codex write** (10 Nov 2026, Destiny). The Approve click sets the note before Bays writes the Codex Entry ID, so `payNote.linkEntry` (run by `forEntry`, which paySync calls on every Codex write) fills it in where it is missing; migration 128 backfilled the notes set before this. `statementFacts` matches notes by that id, so an unlinked note counted its log as a full day. The history is frozen and read by Submission ID, so it is never touched.

**Genie Builder interactions, the Logstream record for the first production-connected Genie rail** (9 Nov 2026, Destiny — Jason and Kaiqi, #bha-coordination 1793566544.600759, DW-1794175428364-B304). `server/src/genieBuilder.ts`, migration 123, `engine_genie_builder_interactions`, contract `docs/contracts/genie-builder-interactions.md` (`genie.builder.interaction.v1`). Genie posts one message per stage (queued, approval, terminal, review) to `POST /api/engine/genie-builder` (`x-dashboard-key`, a FEEDS entry); one row per `interaction_id`, each stage writing only its own columns and dated in `stages`, the message kept in `payload`. Every message is checked whole and a refusal is a 422 that writes nothing. **Held in code**: `proof_type` on every message, and a record any stage marked `test_forced` stays so; a granted approval on a live-touching action by its own requester is refused, as is one without `approvals_required` 2; `live_effect` true needs a granted approval already held (and a passed two-builder check when live-touching); the review needs a 1 to 5 rating. **Read**: only a finished, reviewed interaction counts toward the proof; finished with no review for 48 hours (`REVIEW_WINDOW_HOURS`) is a failed feedback loop, never closed; figures are split live_natural / test_forced. The Genie page's Builder tab (`GET /api/genie/builder`) and `read_genie_builder` (both connections, in no agent's scope yet: adding it to an agent needs that agent's n8n allow-list too) read the same `genieBuilder.read`. `npm run test:genie-builder`. **Every build, with Genie or without** (22 Nov 2026, Destiny; Jason 1795291672.614769 and 1795291916.233199, migration 148): a planned build also needs `surface` and a `reuse_check` (reused, extended, forked or built_new, built_new with a justification); `tools_invoked` on the finish; a `not_used` stage records a build done without Genie with its reason in one of six categories; a `production` stage marks it production only once the reuse check is logged and it was reviewed accepted or modified, or Genie was not used with a reason. `record_genie_build` (write connection, in Genie's scope with `read_genie_builder`) is the same store as the route. The Builder tab shows every build with its surface, reuse result and Genie or not, filtered and paged.

**Every serious build passes the SOP gate, and a serious log with no Builder trail is flagged** (30 Nov 2026, Destiny — LOOP-1795644054401-YUTA; SOP 0e0128ce, every serious build goes through Genie Builder from 1 Dec 2026, Jason in #bha-coordination 1795640088.857839). `genieBuilder.ts`: a new stage `sop_check` (or `sop_checks` on terminal) logs each SOP that applies to the build's area as satisfied, violated or not_applicable, a reason on every one not satisfied; `sop_override` {by, reason} only by Destiny or Jason (migration 173, `sop_checks`, `sop_override`). A build queued from 1 Dec 2026 with no SOP check, or with a violated SOP and no override, cannot be marked production (`productionBlockers`, `sop_state`, `summary.sop_gate`); a stage that leaves the check out never wipes one logged. `builderTrail.ts`: a Codex log from 1 Dec 2026 whose work parts include code is a serious build; with no Genie build, no not_used record and no Genie change request by its builder in the 36 hours before or 6 after, it is stored `Builder Trail` state missing (a new field name) and Jason's card carries the flag "No Genie Builder trail ... not counted as done unless an exemption is recorded"; `Builder Trail Exemption` on the log (written by Destiny or Jason) exempts it. Never changes pay. `read_genie_builder` carries `builder_trail`. Genie's chat and Slack instructions record the SOP check. `npm run test:builder-trail`.

**Genie's ledger skip warning has a reader** (10 Nov 2026, Destiny — LOOP-1793889625530-M5YH, from Kaiqi's 5 Nov log). `server/src/genieSkipWarn.ts`, a 15-minute timer. Genie's `bha_ledger_query` writes `ledger GET not configured for "<workspace>"; using ask_agent requestId=<id>` to its Render log, and its builder run record carries `skipWarns`; nothing read either. Each pass reads Genie u82u's log (`RENDER_READ_KEY`, `GENIE_RENDER_SERVICE_ID` and `RENDER_OWNER_ID` optional) from where the last one stopped (meta `genie_skip_warn.cursor`, 29 days on the first pass) and writes one `genie_ledger_skip_warn` event per request and workspace (lane GENIE), so Genie, Bays and the twins read them with `read_engine_events`. When one workspace falls back 3 times in 7 days, one alert goes to the engine alerts channel as Bays, once per workspace per window (a `genie_skip_warn_alerted` claim written before the post, given back if Slack refuses). A read Render refuses moves no cursor. It goes to an alert, not Research Twin: a missing ledger setting is not an outside-world question. It changes nothing on Genie. `npm run test:genie-skip-warn`.

**A completed log's review notice is deleted** (9 Nov 2026, Destiny). `server/src/layer0Notice.ts`: when a layer0 write turns `Status` to `completed`, the row's "In review, incomplete" notice in #bha-log-reviews (or a pre-Q2VC "Log parked" post), found by the `*Row:* \`<id>\`` it prints, is deleted as Bays. Hooked in `engineWrite.postRecord` and `patchRecord`, never awaited and never able to fail the write; one `layer0_review_notice_deleted` or `layer0_review_notice_delete_failed` event, and a failure is raised in the engine alerts channel. A voided or still-pending row keeps its notice. A boot sweep covers logs completed in the last 3 days with no outcome yet. `npm run test:layer0-notice`.

**A read-back from BHARAG compares words and punctuation, never raw whitespace** (9 Nov 2026, Jason). BHARAG may strip or normalise leading indentation on sub-bullets, so `log_sop`, `edit_sop` and `edit_codex_doc` verify with `sameStoredText` (`server/src/mcp/sopTools.ts`): every word and punctuation mark must match in order; a whitespace-only difference is verified and named in the answer, and anything else is not verified and raised. `npm run test:stored-text`.

**The Media Twin weekly readiness report, logged in the Codex as a report** (9 Nov 2026, Destiny — Jason's ask of 7 Nov, #bha-coordination 1793995604.721569). `server/src/mediaWeekly.ts`. n8n's `Media Twin — Weekly Readiness` (Saturday) POSTs `/api/engine/media-weekly-facts` (`x-dashboard-key`, `{from, to}`, writes nothing) for the week's counts, notes, failures, automatic checks and metrics, has the Media Twin agent write questions 2 and 3 from those notes, then POSTs `/api/engine/media-weekly-log` (`{from, to, summary_text, dry_run?}`): one Codex log under Destiny, Submission ID `MTWR-<to>`, `Log Kind: Report` (a new field name), and its BHARAG copy. **A report goes straight in**: its own **Reports** stage on the Codex page (rejected still wins), never Awaiting approval, no Approve button, and `paySync.isReport` keeps it off pay. A repeat for the same week updates the same log. `npm run test:media-weekly`.

**`complete_parked_log`** (20 Nov 2026, Destiny): a log the completeness check parked has its missing answers filled straight in with no second review (`reviewCard.completeParked`): `<Name> Answer` and `<Name> Answered At` on the Codex row (`Layer0 Missing` becomes "[]"; `Layer0 Flagged` stays) and on the Layer 0 row with Status completed, and Jason's card loses its incomplete banner, names what was supplied, and its buttons' missing part is emptied. Only for a Pending log; Destiny or Jason, refused on any agent token, audited kind `codex`. A log whose Layer 0 row was already closed while its Codex row still lists what is missing is completed the same way from the Codex row's `Layer0 Missing` and the answers given, the closed row left as it is (3 Dec 2026, Ahad's 19 and 28 Nov logs). `POST /api/engine/review-card/complete-parked` (`x-dashboard-key`) is the same function.

**`refresh_review_card`** (26 Nov 2026, Destiny): a Pending log's review card rewritten in place from its Codex row through `reviewCard.refreshPay` (the pay part, the held pay it releases, the buttons' suggestion), and with `verdict` the verdict line corrected and `verdict_note` shown under the reviewer's reason as a Completeness note, the reason kept (`withVerdict`). With `not_extra` (17 Dec 2026) a card drawn as an extra log of the day on a log that is the day's own gets its normal header, verdict, reason, red flags, improvement prompt and action required back from the row's Layer 1 text (`notExtraCard`), `verdict_note` as the correction note. **A test row (Submission ID or Session Url `TEST-…`) never owns a day** (`sameDay.isTestRow`): the 4BEE forced replay's TEST-4BEE-FORCED-K2-0, under Destiny's id and dated 17 Dec, had made his real log an extra log at 0%. Destiny or Jason, refused on any agent token, audited kind `codex`. The route `/api/engine/review-card/refresh-pay` takes the same two fields.

**The log's thread gets the short version** (7 Nov 2026, Destiny — Jason on Hardik's 7 Nov check, C0AF7AGC2UV 1794063138.912579, and his yes through Bays). On Approve, `codeCheckDraft.shortVersion` is what Bays posts in the log's thread: Verdict, Readiness, What was checked (each claim with its result and the first sentences of its proof), Still missing, Could not check, Pay call with its follow-ups, Bays recommendation, and a link to `/codex/<id>`. It is built in code from the check's own fields, never rewritten by a model, so it can say nothing the long version does not. The long version stays in #bha-code-reviews for Destiny and goes onto the Codex entry (`Code Check Full`, a new field name; the entry shows it under "The full check") and into BHARAG (`code_check.full_text`). Jason never sees the long version in a thread. A check Destiny sends by hand is unchanged. `npm run test:code-check-short`.

**Customer ready follows gate state, and coverage is always stated** (4 Nov 2026, Jason, #bha-code-reviews 1793801806.859099). `cc.gateProblem`, held in code on the automatic check and on `prepare_code_check`: a log touching `GATED_LANES` (VFARM_HARDWARE, KIOSK, CAD_API, CST) is `blocked_on_gate` until its gate loop (TU4O by default) is Closed; a draft that calls it customer ready otherwise is refused; `couldnt_check` is never empty and section 3 is on every check. These cards plus Destiny's Approve are Jason's source of truth for claims, pay and readiness.

**The code review at submission** (14 Nov 2026, Destiny, D2; supersedes the automatic code check below, which ran after Jason's approval and waited on Destiny's Approve). `server/src/codeReview.ts`. In `Bays — Submit Actions`, after the completeness check and beside Layer 1, an agent node (`Code Review`, Claude Sonnet with the OpenRouter backup, Bays' read tools over `/mcp/agent`) checks the log's claims (transcript, summary, description, recording) against the live services. Its brief and task come from `POST /api/engine/code-review/prepare` (`x-dashboard-key`, `body_b64`), so the rules live in this repo; for an extra log the task lists the pay held on the builder's earlier logs and the review checks that proof first. **It makes no pay call, and Layer 1 does not read it** (15 Nov 2026, Destiny: it held pay on proof it had no tool to see): it runs side by side, Layer 1 grades the log alone and alone sets the suggested pay, exactly as Engine — Log Pre-Check grades it. The answer is written on the Codex row as `Code Review` (JSON) and `Code Review At` (new field names); every Codex write runs `codeReview.annotate`, which turns it into the fields the Codex entry already shows (`Code Check Verdict`, `Reason`, `Full`, `At`, `By`). Jason's card carries a "Code review" paragraph after Needle-moved evidence (`Add Same-Day Banner`). Each review is one read-only record post in #bha-code-reviews (`afterCodexWrite`, claimed by a `code_review_recorded` event per submission and answer), with no buttons and a link to the full review. After Jason approves, one short summary of the Codex and the code review goes in the Codex entry's thread (`POST /api/engine/code-review/thread-summary`; not for an extra log, which gets only its short note). No manual review by Destiny: a log with a code review is not waiting on the Code checks tab, and Destiny's own logs approved from `SUBMISSION_REVIEW_FROM` are checked like everyone's. A failure of the agent node is the engine's normal failure (retries, the backup model, the error handler, the healer).

**The automatic code check** (4 Nov 2026, Destiny: "why should I have to do the code checks manually"; Bays posts, he
approves). `server/src/codeCheckDraft.ts`, its brief `server/src/codeCheckBrief.ts`, migration 115,
`engine_code_check_drafts`. A log goes to n8n's `Code Check — Run` (`/webhook/code-check-run`), whose agent reads the
log and the live services on Bays' token and hands the check back with `submit_code_check_draft`, checked like a
recorded check. Bays posts a card in #bha-code-reviews tagging Destiny (a "For review by" field and the message text, so it notifies him), in rich text with no emoji (header, facts as a list, the check, buttons; `richBody`, also used for the post in the log's thread), with **Approve** and **Send notes**, Destiny's click only, value
`CCD-<Codex ID>` on the approval card's two action ids, so the Front Door forwards it unchanged. Approve posts the
check in the log's thread as Bays and records it (Codex, BHARAG, the alert card). Send notes asks in the card's thread;
his next reply goes back to the agent and the next round replaces the card. There is no reject. A run silent for 30
minutes is failed and raised. Automatic starts are off until `start_code_check` with `auto: true` (write connection, no
agent's scope), and cover logs approved from then on; `codex_entry_id` runs one log by hand. A change to the format is
made in the brief and in the bha-code-check skill together. `npm run test:service-reads`.

**Canonical data and test or real (8 Nov 2026, Destiny — Jason on the 7 Nov log, C0AFPJ5S1C1 1794079823.258049).** Four things that lived only in logs or on a card are records now. **How a CST call or WhatsApp chat ended**: CST sends `metadata.ended` on the cst.turn (bha_cst PR 51), stored as `ended_code`, `ended_text` and `handed_to_person` on `engine_cst_turns` (migration 121), shown on the CST page and in `read_monitoring_twin` (`ended_7d`); a text, or a call before then, has none and is never guessed. **Every CST alert test** writes one `cst_alert_test_run` event (`/api/engine/events`, proof_type test_forced). **`read_providers`** (`server/src/providers.ts`, read, both connections, Genie's scope): every part's main and backup provider, each read from its own source now (the agent inventory, the latest `eval_run_cost`, the repair bridge's `/health`, the CST ElevenLabs agents' config), each agent's last failover with its proof type; a part not read is named, never filled in. **`proof_type`** (`server/src/proofType.ts`, SOP 54b6b15c "SOP -- Proof Type: Test Forced vs Live Natural"): `test_forced` or `live_natural` on evidence records (migration 121), confirmed code check claims (the short version says "(forced test only)") and repair proof corrections; not stated reads as not live, and Genie's answer contract section 5 says how to answer. The n8n Codex log writer does not ask for it yet: that is a live workflow change and waits on Destiny's go. `npm run test:providers`, `npm run test:monitoring-cst`.

**`close_incidents`, the Engine health close over MCP** (decision 2026-10-01,
Destiny). `server/src/mcp/incidentTools.ts`, write connection only, calling
`health.closeIncidents` — the function the page's close button calls — so the
ledger-first order, the lane keys, the per-incident refusal with BHARAG's
reason and the `record_writes` line are the page's. The page's count guard
is kept as `confirm: "CLOSE <n>"`; without it, or with `dry_run`, nothing
changes and the answer previews each id. A `reason` is required and travels
in the actor. Audited on `engine_mcp_writes` (kind `incidents`). Not in any
agent's scope.

**`act_on_prepared_fix`, Apply and Discard over MCP** (decision 2026-10-08,
Destiny — LOOP-1790805930203-SNI2). Same file, write connection only, calling
`repairs.actOnPrepared` — the function the Repairs tab's two buttons call — so
the refusals (no such repair, no prepared fix, no longer pending), the POST to
the bridge with the server's key and the stamp of what the bridge said are the
page's. A `reason` is required and travels in the actor; `dry_run` sends
nothing. Apply means the bridge published; held, reverted or unproven arrives
later from the bridge. Audited on `engine_mcp_writes` (kind `repairs`). Not in
any agent's scope: a person, through the connector, decides to publish to a
protected workflow.

**`retry_incident`, Retry now over MCP** (decision 2026-10-07, Destiny —
LOOP-1791322278282-DC07). Same file, write connection only, calling
`health.retryNow` — the function the Retries tab's button calls — so the cap of
three, the refusal without an execution id and the POST to the healer with the
server's key are the page's. A `reason` is required and travels in the actor;
`dry_run` sends nothing and says what the row holds. Success means the retry
was handed to the healer, never that it worked: the healer writes the result
to `retry_attempts`. Audited on `engine_mcp_writes`. Not in any agent's scope.
**A recovered run is never retried** (same day): `health.retryNow` refuses a
row whose status is Recovered, on the page and here, because the healer
retries whatever a person asks for from the failed step and would repeat work
already done. **The cap of three holds for the schedule and the page's button;
the tool may go past it**, because it carries a written reason.

**`move_loop`, the Open loops builder change over MCP** (decision 2026-10-09,
Destiny). `server/src/mcp/loopTools.ts`, write connection only, calling
`store.editLoop` — the function the page's save calls — so the move is the
page's: the builder is the table a row sits in, `loop_id` travels unchanged, the
assignee is set from the destination, and the events, note and write log follow
the row. Built because `update_record` changes fields and the builder is not
one, so a loop on the wrong table could only be moved by a person on the page
(Bays re-created one under a new id). A `requester_user_id` is required:
Destiny or Jason move any loop, anyone else only one on their own table or
assigned to them. Refused, with nothing moved: not held, already there, an
unknown builder, or **held twice under one `loop_id`** (both rows named, never
picked between). `dry_run` says what would move. Audited on
`engine_mcp_writes` (kind `loops`). Not in any agent's scope. Only the seven
builders with a loop table are destinations. `npm run test:move-loop` pins it.

**`reassign_loops`, a leaver's open loops handed over** (29 Nov 2026, Destiny — LOOP-1795831817336-S0AD). `server/src/loopHandover.ts` (pure) and `server/src/mcp/loopTools.ts`, write connection only, no agent's scope, refused on any agent token, Destiny or Jason. Every Open or In Progress loop on a leaver's table (`isLeaverTable`: the table's owner is in `FORMER_BUILDERS`) goes to its lane owner's table (`heirTable`, the Decision Watch heir rule), else Destiny's, or to `to_builder`. Preview, then confirm `REASSIGN <n>`. Each move is `store.editLoop`, the function `move_loop` and the page use, plus one dated Progress Note line. A loop held twice or with no loop_id is listed under `not_moved`, never picked between; one failure never stops the rest. Closed loops stay. Audited kind `loops`. `POST /api/engine/reassign-loops` (`x-dashboard-key`) is the same handler, for when the connector's tool list has not picked the tool up. **The handover is announced once**: every row the tool writes carries `change_via` `mcp:reassign_loops` (`changeAnnounce.BULK_VIA`), and `changeAnnounce.handoverItem` (pure) turns them into one Progress report with the count per new owner and the reason, claiming every row so none is announced on its own; a handover still running is held until the tool's audit line closes (`handoverSettled`), so the one post carries the whole count; the held-pay watch never reads a handover as evidence. `npm run test:reassign-loops`, `npm run test:change-announce`.

**The loop-closure helper** (23 Dec 2026, Destiny — LOOP-1797098375588-JQBA; Jason in C0BN30RU3UK 1796930429.232239, 12 Dec, with TLW9 as the reference: detect that the exit criteria are met, propose a close with an explicit proof list, close once approved). `server/src/loopClosure.ts`, `server/src/mcp/loopClosureTools.ts`, no migration. **It adds no close rule and never closes by itself.** `check_loop_closure` (read, both connections, Bays' and so Genie's scope; one loop, or every open loop with a pull request link and an EV record) wants all of: each linked `github.com/bhanetworkgh/…/pull/n` merged and passing the CI gate below (one closed without merging is left out and named), a current non-test EV record stating test_forced or live_natural, a sign-off on the loop (a DECISION line by Jason or Destiny, or `signoff_by` naming one of them, with `signoff_ref`), no Decisions Needed owed, no open watch it cites unless the last line naming it is a decision, `writeGuards.planUpdate` accepting the drafted close, and last a Haiku check that the proof covers everything the loop asked, which can only say no (unreachable is not ready). The close's own fields are never read as proof. `propose_loop_close` (write connection, same scope, `dry_run`) posts it once per proof set as Genie in the loop's Source Link thread, or in #bha-loop-updates where it has none, tagging the owner. **Only a reply naming the loop closes it** ("close TLW9"; "close it" only where one proposal is open in the thread) from the owner, Jason or Destiny; a bare yes, a condition or a question never does. The 5-minute timer checks everything again and closes through `update_record`'s own handler as the approver. "keep TLW9 open" stops the asking until the proof changes. A protected loop is never proposed. The daily pass (weekdays from 09:00 UTC, at most 3 new proposals) has the off switch `LOOP_CLOSE_PROPOSALS=off`. **A passed check stands while nothing changes** (24 Dec 2026, 6I43): the Haiku check answered the same record two ways, so while a proposal is open with the same proof and the loop unwritten since (`passedAsItStands`), it is not asked again; any write or change in proof asks afresh. The state is the `loop_close_proposed` event (in `IN_PROCESS_ONLY`); outcomes are `loop_close_approved`, `_declined`, `_refused`, and `loop_closure_pass` holds each day's survey. `npm run test:loop-closure`.

**The P1 safety bar, Mode 1, shadow only** (24 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1798072605.472359: "an auditor and a learning tool for the engine"; spec SOP 39b75a8f, bar SOP 6dca6a73). `server/src/safetyBarShadow.ts`, every 5 minutes, switch **`P1_SAFETY_BAR_SHADOW`**: off (default), dry (audit line only), on. **It never refuses, delays, reopens or changes a status**; its only writes are one `decision_log` line, one DM to the owner (at most one a loop in 24 hours, only on "configured, not proven") and its audit line (tool `p1_safety_bar_shadow`). Scope is the pipe entries of Codex record 660's Summary (`parseList`) and nothing else; one entry it cannot read stops the check for every loop and tells Destiny once a day. It acts only on a closure event of a listed loop since `RULE.since`: Status became Closed (`engine_record_history`), a close proposed or refused (MCP audit lines; a close n8n's own route refused names no loop and is not seen), an approval card that would close it, or `check_p1_safety_bar`. Each rule on the entry needs one firing with all of: an alert on a non-synthetic farm since the entry's date, the vFarm alerts app's own post in the named channel within 2 minutes, a clear with `cleared_reason` recovered (matched on `payload.cleared_at`; a clear's `fired_at` is when the alert started), and an EV record on the loop naming the alert with a proof type. A source it cannot read is "not checked", retried, an incident after three. Its notes are not announced (`changeAnnounce.QUIET_VIA`) and never count for held pay. `check_p1_safety_bar` (write connection, Bays' and so Genie's scope) also reads one past alert (`alert_id`) or one past close (`change_id`) without writing. `npm run test:safety-bar-shadow`.

**The Genie Builder daily harness** (25 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1797785861.572699; LOOP-1798200448193-2DRC, gate BG-1798158940029-KJSH). `server/src/builderHarness.ts`, migration 266, `engine_builder_harness_runs`, once a day from 07:00 UTC (`RULE`), switch `BUILDER_HARNESS=off`. It asks the real Genie six fixed questions on `POST /api/genie/builder-check`, where Genie reads anything and **can change nothing**: a write it tries is refused inside Genie and handed back. **Graded by code against the live records, never by a model**: Stage 1 (PKU3 / L4WA), the CAB-02 fuses (MX6S), the charge gate (W7H3 / 3SOV), the front door's eight fields (EV-1798067051654-8LDJ on 8KZ0), PY34, and media (IIPH / ZCHA). **Media is the sixth, and six is the cap for the P1 window** (28 Dec 2026, Jason in C0AESH975CY 1798490746.769899, LOOP-1798489975401-JWHR; looked at again once the P1 media gates clear): Jason's question word for word, graded on both loops, ZCHA's assignee as the owner, the pieces and date IIPH's Blocked By names, the date called provisional while DW-1798483818938-H7EQ is open, no builder work on Jason, and every id cited being on record (`recordCheck`). Its yes or no is not graded. Handing the clips over means changing ZCHA's assignee. **The texting question's expected answer follows PY34** (30 Dec 2026): no US run on record, then the run proven and the consent-audit rows owed by its working builder, then Closed. The question itself is unchanged. The expected answer is worked out from the records at that moment. A write tried on a question is a fail; a dry run or the friction log is not. PASS, FAIL, or **ERROR, which says nothing about Genie**: not reached, no answer block, or the scenario's loop has closed and it needs a new expected answer. An ERROR is tried once more, then alerted in the engine alerts channel, and opens no loop. **A FAIL opens one SELF_IMPROVEMENT loop per scenario** (`harness_scenario`, a new field name) or adds a dated line to the open one; the first pass after a fail is noted once; it closes nothing. **The scenario set is fixed: adding or changing one needs its own loop** (Jason), and the grading rules are Destiny's. One `builder_harness_run` event per run (in `IN_PROCESS_ONLY`); its lines are not announced and count for no pay (`changeAnnounce.QUIET_VIA`). `read_builder_harness` (both connections, Bays' and so Genie's scope) and `run_builder_harness` (write connection, no agent's scope, Destiny or Jason, `dry_run`). The Week 1 clip date counts as agreed once IIPH's "Blocked By" says the clip owner confirmed (30 Dec 2026, `clipDateOpen`). `npm run test:builder-harness`.

**GB-1 to GB-4 and the P1 Governance Read Contract** (26 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1798160434.086219; LOOP-1798286652356-M8XZ, gate BG-1798286352187-HOEB). `server/src/p1Seven.ts` (pure) holds the seven P1 blockers (`P1_SEVEN`, Jason's to change) and grades them: an open one with no owner, no date, no condition or a cut condition is a FAIL, never a partial pass. `read_income_board` part `p1_seven` returns them whole; a loop's conditions are its `Blocked By`, one per `;`, and a gate's come from its own records (`stage1Missing`, the charge gate). **Fix the record, never the contract.** `server/src/gbChecks.ts` runs once a day from 07:00 UTC beside the harness, asks no model, and stores one `gb_checks_run` event: GB-1 the ladder guards (DEFER until a lock refusal, a live_natural debrief and GB-4 are all there; it can never raise a level), GB-2 Genie's own lock on two fixed tools (`POST /api/genie/l0-lock-check`, always test_forced, calls nothing), GB-3 SOP a478ab43 still defers to fdf727eb section 4, GB-4 the seven. GB-4 is written only on its carrier loop (`harness_scenario: gb4`); another check that fails uses the harness's loop filing. ERROR is alerted and opens nothing. Read under `governance` in `read_builder_harness`; `run_builder_harness` scenario `governance` runs it by hand. A debrief's evidence record now carries the debrief's own proof type. `npm run test:gb-checks`. **GB-5, Monitoring Twin correctness** (same day; Jason in C0ASMPYQLG3 1798243192.132949) is `server/src/gbTwin.ts`, run with them: six fixed checks on the twin's own answer for every real farm, C1 a held sensor reads HELD and is not judged, C2 the stage agrees with crop day and first flower, C3 the soil band is 55 to 85%, C4 uptime is not 0% while most devices are LIVE, C5 a DHT is labelled or corrected, C6 a failed reading is never shown ok. A failure with an owning loop (`LOOPS`) is a line on it; one with none goes on the harness's loop filing.

**The CI gate for a close that rests on a pull request** (24 Dec 2026, SOP 081b6e04; Jason in C0BN30RU3UK 1798131707.687139, ratified by Destiny the same day). `server/src/ciGate.ts`, one rule for the close helper and for every closing door (write tools, n8n, the page, through `infraGate`). CI green on the PR head passes. Otherwise a commit C must contain the head or the merge commit, have green CI, and be in the deployed chain: a live Render deploy holding C, or a dated non-test EV record on the loop showing the VERSION C carries running on the device. The first proof missing is named and the close is refused `ci_gate_missing`; what could not be read blocks too and is said to be unread. A PR that changed only documents passes. The loop's words (`ci_run_ids`, a commit in a log line) only say where to look. It judges PRs named in Close Evidence or `pr_ids`, or every PR link on a loop carrying `ci_run_ids`. The `CI GATE:` line goes on the loop. **There is no second CI rule: the ruled-run exception of 23 Dec is gone.** Do not write `ci_run_ids` or `pr_ids` just to record it: those are safety fields. `CI_CLOSE_GUARD=warn` or `off` on Render is the rollback for the doors. `npm run test:ci-gate`.

**What one person can finish today** (26 Dec 2026, Destiny, for work sessions run through Genie). `server/src/finishable.ts`, read tool `read_finishable_loops` (both connections, Bays' and so Genie's scope): EVERY open loop where the person is the assignee or working builder, each in one bucket (ready_to_close, nothing_recorded_blocking, your_decision, likely_build_work, blocked, waiting_on_person with names, waiting_until_date), P1 first then most days late, held under 32,000 characters by shortening text and never by dropping a loop. Database only: no model, Slack or GitHub. "Nothing recorded blocking" is not "easy": the loop is read before it is promised, and `check_loop_closure` before it is called finished. **A record's name sent as `id`** (LOOP-…, TASK-…) on `update_record`, `archive_record` or `delete_record` is read as `natural_id` where the call arrives and on a held Genie approval (`recordArgs.namedId`), so every gate sees the record that will change. `npm run test:finishable`.

**The five-step nudge pattern for P1 and waterfall loops** (23 Dec 2026, Destiny — Jason in C0BN30RU3UK 1798048451.086529, SOP e8688a56: "approve the 5-step pattern as the default engine behavior"; Genie carries it, Destiny steers). `server/src/p1NudgeFlow.ts`, migration 259 (`engine_nudges.flow`, `huddle_*`, `answered_at`), an hourly timer, weekdays 06:00 to 17:00 UTC, at most 5 posts a pass, all as Genie. **Scope** (`scopeWhy`): P1, P1_PAY, VFARM_HARDWARE, or marked waterfall (`waterfall: true` or a `[WATERFALL]` tag). **Steps 1 and 2**: from 10:00 UTC each owner gets at most one DM a day with what the day's `loop_closure_pass` found missing and their P1 loops past due, a need-by (12:00 UTC on the next weekday) and the why; a loop already nudged to them in 72 hours, or that they changed in 48, is left alone; where only the sign-off is missing it goes to Destiny. `send_nudge` on a loop in scope with no due date gets the same need-by written in, never on a relayed directive. **Step 3**: need-by passed and the owner has not moved (no message in the nudge's thread, no change to its loops, no outcome) is one huddle offer in the thread, one a person a day; a yes tags Destiny to agree the time, and nothing is booked. **Step 4**: a day with no answer, weekends not counted, is one DM to Jason with the P1 reason. **Days off** (`RULE.off_days`, 24 Dec 2026, Destiny: Christmas Day) count like a weekend. **Step 5** is `loopClosure.ts`. An unreadable thread holds the nudge and is never read as silence. Every step is claimed on the row before the post and given back if Slack refuses. It follows nudges sent from 23 Dec 2026 17:49 UTC and takes them off the 24/72/168 hour cadence. SOP e8688a56 is newer than the "never automatic to Jegan or Kavin" rule in SOP 38e146fc, so that rule does not hold these steps; the engine still never opens a nudge of its own about H9KF or L4WA. `P1_NUDGE_FLOW=off` stops it, `dry` plans only. Each pass that acts is one `p1_nudge_flow_pass` event (`PASS_EVENT_FIELDS`). `read_p1_nudge_flow` (both connections, Bays' and so Genie's scope) gives the plan now or at a later time, with the exact text. `npm run test:p1-nudge-flow`.

**The same ask reworded within minutes is one nudge** (24 Dec 2026, Destiny; LOOP-1797971773688-XE9Z, audits 20767 to 20785: Genie sent Kavin and Jegan one ask three times, reworded, the last with `resend: true`). `nudges.openFor` also matches an open nudge to the same person on a shared loop sent in the last 30 minutes whose checklist is the same ask (`sameAsk`: loop ids left out, 0.55 of the words shared, and not where each side names a number the other lacks). It is refused `open_nudge_exists`, whoever asked and whatever `resend` says. A `due_date` the caller moved still goes, onto the open nudge (`moveNeedBy`), never as a second row. `npm run test:nudge-repeat`.

**The P1 front door, Phase 1.1: Genie writes the request, the builder confirms** (30 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1798069720.559029; graded in EV-1798617726023-UBA9: one of five uses had a request, and the one that was sent had every field). `server/src/p1Request.ts` (numbers in `RULE`, loops in `COVERED`, the list approved in EV-1798067051654-8LDJ), migration 271, `engine_p1_requests`. **Asked**: `draft_p1_request` (write connection, Genie's scope) posts the eight fields in the builder's thread as Genie. **Noticed**: every 10 minutes, weekdays 06:00 to 17:00 UTC, an EV record, a "(Genie, per <builder>)" entry or a Codex log naming a covered loop, with no request from that builder on it in 7 days, gets one draft marked late (3 a pass, 2 a builder a day; Destiny and Jason are not chased). Only a reply opening "confirm" or "skip" counts, from the builder, Destiny or Jason; words after it are kept as their correction. A confirm appends the `P1 REQUEST` entry through update_record and approves nothing. A refused Genie write on a covered loop leaves its own friction event. A deploy or pull request alone is not noticed. `P1_REQUEST_DRAFTS=off` (or `dry`) stops it. `read_p1_requests` (both connections) gives the counts for the grading. `npm run test:p1-request`.

**`update_records`, one change to several loops, checked first** (30 Nov 2026, Destiny — Jason in C0ASMPYQLG3 1795594306.198129, 25 and 27 Nov; SOP 29477df9 "Genie Multi-Loop Writes"). `server/src/mcp/multiLoopTools.ts`, write connection, in Bays' and so Genie's scope, intent-checked. Genie had written an SOP reference to one of four loops, then two more, then "I'll get to the last one later". Every target is preflighted by `update_record`'s own handler as a dry run (held once, the change applies, lane and owner valid, the requester may write it), plus a Closed loop is refused unless the change sets Status, and on an agent token a protected loop is refused (it needs its own card). One failure and nothing is written to any loop. Otherwise each loop is written by the same handler (its own audit line), and one report comes back, a line per loop with its audit id or error; a failed write marks the run partial and names the loops to retry. Per-loop writes with a full report, not one transaction. Each run is one `multi_loop_write` event (subject `MLW-<ms>`). At most 25 loops, each named once. `npm run test:multi-loop-write`.

**Handing a leaver's watches over never stops on one watch** (29 Nov 2026, Destiny — LOOP-1795917382143-RVUX). One open watch per thread, owner and linked record is the table's rule (migration 142), so `decisionWatch.reassign` refuses a leaver's open watch whose new owner already holds an open watch in that slot (`heldSlot`, pure; `new_owner_holds_one`, naming the held watch): a person adds its ask to the held watch and closes it as folded into it. `reassign_decision_watches` tries every watch and lists each outcome; before this, the first such watch threw and the audit line read "error" with eleven already moved (audit 8723). `npm run test:watch-proof-gate`.

**Bays moves onto the dashboard MCP, finished** (decision 2026-09-24, Destiny).
Bays is the n8n Agent `Nw5igXu4WWrjUMWB` behind `Bays — Front Door` →
`Bays — Agent Delivery` (`5AFqtZQaeKFFiGqe`); the Conversational Agent, Tools
Router, Extra Tools and Dashboard Agent are unpublished and the registry says
**retired** (seed, and migration 30 on a live database, only where a row was
still `production`). Agent Delivery also serves
`POST /webhook/dashboard-ask-bays` (header auth, credential "BHARAG - Codex") —
the Ask Bays panel — and `ASK_BAYS_URL` did not change. The last things the
agent did through n8n tools of its own are tools here:

- **`list_n8n_workflows`** (`id, name, active` and nothing else) and
  **`get_n8n_workflow`** — `id, name, active, updatedAt`; nodes without the
  sticky notes as `{name, type, disabled, parameters}`, parameters JSON capped
  at 1,500 characters; connections as `"From [main 0] -> To"`; the sticky
  notes' text as `notes`, each capped at 3,000. Every cut is flagged and
  carries its full length. An unknown id says "use list_n8n_workflows to find
  the exact id". `N8N_API_KEY`, read only — `server/src/mcp/n8nTools.ts`
  never reaches `replaceWorkflow`.
- **`read_slack_file`** (`docTools.ts`, read only, both connections) — only
  `https://files.slack.com/`, checked on the parsed URL (a look-alike host, a
  `user@` prefix and plain http are all `not_a_slack_file_url`), downloaded
  with `SLACK_BAYS_BOT_TOKEN` **without following redirects**, because an
  unauthorised Slack file redirects to a sign-in page that answers 200.
  Outcomes `extracted`, `no_text_layer`, `unsupported_type`, `unreadable`,
  `file_not_found`, `not_authorised`;
  at most 30,000 characters with `truncated: true`. **A PDF is read by
  `server/src/pdf.ts`, not pdf-parse**: rule 5 of section 2 makes `pg` the
  ceiling, so it is Node's zlib and ~400 lines — objects, object streams, the
  page tree, `Tj`/`TJ`/`'`/`"`, each font's `ToUnicode`. It does not decrypt,
  OCR, or follow form XObjects, and says so in its outcome rather than
  guessing; a CID font with no `ToUnicode` is skipped and counted, never
  emitted as mojibake.
  **A Word file (.docx) is read by `server/src/docx.ts`** (26 Oct 2026,
  Destiny: Hardik's acceptance bundle reached Bays as raw zip bytes), the same
  way: Node's zlib, the zip's central directory, `word/document.xml` walked in
  order — a paragraph a line, a table row one line with its cells joined by
  " | ", tracked deletions left out, pictures counted and named as not read.
  Headers, footers, footnotes, comments and text boxes are not read. **Nothing
  that is not text is handed back as text** (outcome `unsupported_type`): a
  spreadsheet or deck (a zip with `xl/` or `ppt/`), any other zip, an old
  `.doc`/`.xls`/`.ppt`, a picture, or anything with a NUL byte in its first
  8 KB, each named, with "ask for a PDF or a .docx". A damaged .docx is
  `unreadable` with the reason; one with no body text is `no_text_layer`.
  `npm run test:docx` builds its Word files in code, no database or network.
- **`share_doc`**, **`grant_drive_access`** and **`create_doc`** — write
  connection only, audited on `engine_mcp_writes` like the record tools.
  **`grant_drive_access` refuses any address that is not exactly
  `…@bhanetwork.org`** — in `isBhaEmail`, in code, never in a prompt;
  `sub.bhanetwork.org`, `evil-bhanetwork.org` and two `@`s are all refused —
  with `non_bhanetwork_email`, calls Google for nothing, and DMs Destiny
  (`U0AEW3TBYH1`) the address and the file, dry run or not. **`create_doc`,
  not a `digest_archive` option**, is how the daily digest archive is written
  (folder `1lbNlyzOknDu2mjWaOIeyUrWj-3mmax-V`, `Bays — Daily Digests`): one
  tool that makes a Doc in a folder is one a caller can reason about; an
  option that changed what another tool does is not.
- **A created pattern gets its Google Doc** — `Build Pattern --
  <pattern_name> -- <drafted_by or 'Bays'>` in `1o_EkaqsC9C1opq1to5mAmt63eUPFn55b`,
  the folder `LBP - Create Pattern Doc` wrote to, holding exactly the text
  BHARAG receives. After the save and never able to undo it: `doc_created`,
  `doc_id` and, on failure, `doc_error` beside `ingested_to_bharag`. A Doc
  made whose text did not land is `doc_created: false` **with** its `doc_id`,
  so an empty Doc is not lost.
- **`find_records`** gains `filters_gte` / `filters_lte` — the REST lookup's
  `gte.`/`lte.`, string comparisons, refused on `id` — and the read-only kind
  **`channel_tracking`**, whose rows carry `doc_id` and `previous_doc_id`.
- **Google has two credential shapes and no default** (`server/src/google.ts`):
  the OAuth trio or a service account key. n8n's "Admin Google Docs" is OAuth
  and cannot be read from here. A service account has no Drive storage of its
  own and can only create a Doc in a shared drive or a folder shared with it;
  Google's `storageQuotaExceeded` is passed through verbatim.
  `npm run test:bays-tools` pins all of it against local stand-ins for n8n,
  Slack and Google.
- **`send_nudge`** and **`post_file`** (2026-09-24, Destiny), write connection
  only, `server/src/mcp/slackTools.ts`, as the Bays bot
  (`SLACK_BAYS_BOT_TOKEN`), each call on `engine_mcp_writes` (kind `slack`),
  refused and dry-run ones included. Ported from the retired Tools Router's
  `SNG -` and `PRF -` branches. **`send_nudge` does the fan-out in code**: one
  `chat.postMessage` per recipient (`unfurl_links: false`), because a nudge
  "to Jegan, cc Kavin" once went out as one post and a DM has one recipient.
  Recipients are an array, a JSON array or one string split on spaces, commas
  and semicolons; each token's first `U…`/`W…` id is taken, a repeat is sent
  once, and a token with none comes back as `not_a_slack_user_id`, never
  dropped. `thread_link` is appended after a blank line unless the text holds
  it. **Success is read from Slack's body**, which refuses with HTTP 200 and
  `ok:false`. `{ok (all sent), sent_count, failed_count, results, summary}`;
  empty text or no valid id is `ok:false` and sends nothing. **`post_file`**
  uploads `<title>.md` (length the UTF-8 byte length) with
  files.getUploadURLExternal → the bytes → files.completeUploadExternal; a
  `U…` id is `conversations.open`ed **first** (the n8n branch opened it after
  the upload, which left an orphaned upload for a user it could not DM). The
  permalink comes from files.info. A failure is `ok:false` with `step` and
  Slack's own `error`.
  **`cc` is a marked copy, never a recipient** (18 Oct 2026, DW-1792267745984-UBCR):
  "cc Jason" used to put Jason in `recipients`, so he got a DM written to Hardik. `cc`
  people get the text under "_Copy for you: Bays sent this to …_", and a
  `requester_user_id` named in `recipients` beside others is moved to cc
  (`moved_to_cc`). **A failed DM answers `reason: slack_refused` with Slack's own error
  in `message`** (LOOP-1792263523732-LVEA), and the approval card's line reads
  `summary` and `results[].error`, so an approved send that Slack refuses never says
  "the tool gave no reason". `npm run test:bays-tools` and `test:approvals` pin both.

**Bays hears a voice note** (2026-10-07, Destiny — LOOP-1791315402447-834A, Jason's
ask of 6 Oct). `transcribe_slack_audio`, `server/src/mcp/audioTools.ts`, read
only, registered with the read tools and in Bays' scope. A Slack file `url`
(https://files.slack.com/ only, the `read_slack_file` rule) or `file_id`.
**A speech model through OpenRouter** (`OPENROUTER_API_KEY`, the pattern
draft's key; `input_audio` to chat completions): `google/gemini-3.8-flash`
(`OPENROUTER_AUDIO_MODEL`), then `google/gemini-3.5-flash-lite`
(`OPENROUTER_AUDIO_FALLBACK_MODEL`) if the first fails — `fallback_used: true`,
`all_models_failed` if both do; a 402 is the account's and is not retried.
Slack's own clip transcript is not used: Slack only makes one when somebody
clicks Generate transcript. The prompt carries BHA's names (Bays was heard as
"bees" and "Babe"). Slack's `aac` copy of a clip is sent where it
has one, else the file as uploaded; 20 MB at most to the model, 30,000
characters back. One model call per file per process (`cached: true` after).
Every failure is `ok: false` with a reason (`not_audio`, `unsupported_format`,
`audio_too_large`, `no_speech`, `model_error`, …), never an empty transcript.
One `read` line per call on `engine_writes`. `npm run test:audio` pins it with no database and no network (the write
log and `fetch` are stood in).

**North Star's three code tools, off its Tools Router** (decision 2026-09-24,
Destiny). North Star is becoming an n8n Agent the way Bays did, and the three
tools that were multi-step code in `North Star — Tools Router`
(`G6Myypk64kpcaVhz`) are read tools here — `server/src/mcp/northStarTools.ts`,
both connections, each call logged to `engine_writes` as `read`. **Ported as
written, not improved**: the limits were tuned on the 22 Sep out-of-memory
crash, when seven North Star runs read Slack at 08:00 at once.

- **`read_slack`** (`RS -`): `users.conversations`, public and private only,
  DMs, group DMs and archived never; `since_hours` 72 by default and at most
  168, or `since_days` (up to 200, keywords required, 31 Dec 2026) for whether
  something was ever built or decided; `keywords` any-word (over two characters); `slack_channel` by name or
  id. 50 messages a channel, the 25 threads replied to most recently in the
  window expanded (by latest reply, from 16 Nov 2026; a keyword search reads
  200 messages a channel, 60 threads and 200 replies a thread), 50 replies a thread, 60,000 characters out, bot posts cut to 300
  and people's to 1,200, Slack called ten at a time with 1.5 s between
  batches. Names from the source's roster; mentions and links cleaned as
  `RS - Build Digest` does. `missing_scope` and "not a member of any channel"
  are `ok:false` in the source's words. **Read as North Star's own bot,
  `SLACK_NORTH_STAR_BOT_TOKEN`, never Bays'**.
- **`read_open_loops`** (`ROL -`): **every** loop through `mirror.lookup`,
  paged a thousand at a time (`Assignee Slack User ID` = `builder_id` when
  given), Closed dropped — the source stopped at the newest 1,000, and on 24 Sep
  that dropped four rows, two of them Open (decision 2026-09-24, Destiny); exact
  loop ids checked against the 60 newest Codex rows and `read_slack` with
  `LOOP-` over 168 hours; moving / stalled / maybe done / new; Jason-raised
  first, then that order, oldest first within each; 70,000 characters. **One
  difference from the source, named on the answer**: there a Slack failure
  stopped the run; here the loops are still answered, `slack_checked: false`
  with `slack_error`, labelled from work logs and age alone — the source's own
  `try` around the Slack read shows that was the intent. Rows come as the
  lookup gives them, so a copy left behind by a move is two rows here as it
  was in n8n.
- **`get_priority_evidence`** (`PE -`): the newest 40 Codex rows, 300 rt-jobs
  and 300 commercial cards, `PE - Format Evidence`'s shapes and clips; jobs and
  cards filtered by `lane_id`, work logs never (25 without a lane, 15 with).
  **A `lane_id` no card or job carries is refused** (2026-09-28) with
  `unknown_lane_id`, `close_matches` and every real id — read from both whole
  tables, not the newest 300 — never an empty answer that reads like a quiet
  lane. North Star's "never guess a lane id" rule, held by the server too.
- **Every answer is budgeted** (decision 2026-09-24, Destiny). The first cut
  answered in 66–84 KB and the n8n Agent looped on it — `get_priority_evidence`
  six times and `read_open_loops` five in seventy seconds on one question, and
  `read_slack` until Slack rate-limited the bot — because its MCP client got
  nothing usable out of answers that size. So all three take **`max_chars`,
  20,000 by default and 40,000 at most** (5,000 the floor, above any answer's
  fixed part), popping from the longest list until the JSON fits, and stamp
  `truncated`, `result_chars` and one `note`: "… — do not call again with the
  same arguments; narrow with …". The default shapes are compact:
  `read_open_loops` gives every count over the whole set (by label, status and
  owner) and at most 40 loops as `{loop_id, what ≤160, status, label, age_days,
  owner, jason_raised, last_touch}`; `get_priority_evidence` gives work logs as
  400-character summaries and jobs and cards as their decision fields;
  `read_slack` gives the newest 40 messages unless `since_hours` or
  `slack_channel` narrows the read. **A Slack 429 is waited out once** (its
  Retry-After, up to 30 s) and retried; still limited, it is `ok:false`,
  `rate_limited`, `retry_after` — never partial data that looks complete. The
  same Slack read within 60 seconds is served from the last one, marked
  `cached` (`NORTH_STAR_SLACK_CACHE_SECONDS`, optional, 0 in the tests). Every
  call's size is on its `engine_writes` line.
- `npm run test:north-star` pins them against a Slack stand-in.
  **Live 24 Sep** (59c2335): the North Star Agent re-tested with each tool
  called once — 19,882 / 13,438 / 19,974 characters — and no loop, and was
  published on them. **`North Star — Tools Router` (`G6Myypk64kpcaVhz`) is
  retired** (Destiny unpublished it; seed, and migration 31 on a live
  database, only where the row was still `production`).
  `North Star — Agent Delivery` (`cnOz6iomtnWVXjso`) is in the registry
  (seed, confirmed 24 Sep), replay `never` like the other chat paths, and its
  note names the agent's three MCP tools. **`North Star — Conversational
  Agent` (`seK3we7pTurvZmqe`) is retired** too (24 Sep, Destiny): unpublished
  and filed in RETIRED / NORTH STAR, replaced by Agent Delivery behind the
  Front Door — seed, and migration 32 only where the row was still
  `production`.

**Research Twin's six write tools, off its Tools Router** (decision
2026-09-24, Destiny). The Research Twin Agent (`dDtsExaaXhlFd2dv`) called
`Research Twin — Tools Router` (`zikfpO0wvqzPCQuz`) six ways; each route is a
write tool here — `server/src/mcp/researchTwinTools.ts`, write connection only,
every call on `engine_mcp_writes` (refused and dry-run ones included) — and the
agent's workflow tools are replaced by these names on its MCP allow-list. Each
description opens by naming the workflow tool it replaces
(`Write_Research_Finding` …), so the agent's instructions, which use the old
names, still point at the right tool without being rewritten.
`create_client_report_doc` stays off the allow-list, and
`Create_Client_Report_Doc` on the workflow, until
`SLACK_RESEARCH_TWIN_BOT_TOKEN` is set on the service: switched before then, the
weekly report would be built and never uploaded.
**Ported as written**: every Code node is a function of its own
(`gateFinding`, `reachBack`, `mergeCardFields`, `laneTransition`,
`buildJobRows`, `mergeQuestion`, `questionDoc`, `resolveLane`, `buildReport`,
`reportComment`), and a differential run of each against the n8n node's own
code, clock frozen, came out identical on 77 cases before anything was wired.

- **`write_research_finding`** (`WRF -`): the job by `queue_row_id` — a row id,
  a `rec…` id or a Job ID, told apart by shape — or, without one, the newest
  **open** job (Pending / In Progress) for `card_id`. No sources is refused.
  Attempts + 1; a low answer is a stuck attempt and a low answer **on attempt
  three or later** caps the job `Capped (needs human)` — the source counts
  attempts, not stuck ones; medium or high Resolves it. Answer History and
  Sources append. A clean Resolve with a card reaches back: the finding onto
  the card's `research_gleanings`, `missing_research_count` down one, never
  below nought.
- **`write_commercial_card_fields`** (`WCF -`): append-only
  `research_gleanings` / `experiment_results`, each entry `[ISO]`-stamped; the
  count goes down only on `missing_research_resolved`; an empty checklist keeps
  the card's own. **`compute_lane_state`** (`CLS -`): ssv_started →
  pilot_running / pilot_live, metrics_met → productized / pilot_success,
  ended_no_threshold → needs_revision / pilot_failed, anything else unchanged.
  Both answer "No card found" and write nothing where `card_id` matches nothing.
- **`queue_followup_research`** (`QFR -`): `items` as an array **or** a JSON
  string, one Pending `rt-jobs` row per usable item, `JOB-<ms>-<4>`.
- **`update_watched_client_question`** (`UWC -`): the row by `table_id` and the
  question's exact text; the movement tag, `Contradicted From`, the history,
  Research Stuck at `Run Count` 3 (the source reads the count and never
  increments it — nor does this), the previous Plain Summary kept when none is
  given. Then one BHARAG doc per answered question into Research Twin's
  workspace with **`BHARAG_RESEARCH_TWIN`** — a dedicated ingest key, which is
  what n8n's "BHARAG - Research Twin" credential is. **This is a separate
  credential from `BHARAG_RT_INCIDENTS`** (2026-09-28 correction): n8n has
  always kept ingest and incidents-read as two distinct keys for this lane,
  never one shared between them. **A BHARAG failure degrades and
  never rolls back**: the row is written and the answer says
  `ingested_to_bharag: false`. In n8n that node stopped the whole call.
- **`create_client_report_doc`** (`CCR -`): the lane from the watched-clients
  index by the source's own name matching, **its questions table read from the
  index's `Questions Table` through the source's three-name map** — not from
  `Table ID`, exactly as the source does, so a lane whose `Questions Table` is
  neither a `tbl…` id nor one of those three names is `client_not_found` with
  `unresolved_table` named; the report built from the live rows; the Markdown
  uploaded to **#watched-clients (`C0B9LKU7DQV`)** with the source's
  `initial_comment`, as **Research Twin's own bot,
  `SLACK_RESEARCH_TWIN_BOT_TOKEN`** — never Bays' or North Star's. The
  permalink comes from files.info. **Two template changes on 2026-10-07**
  (Jason's asks of 8 Sep, LOOP-…-SR9G and LOOP-…-TYL9), the first departures
  from the ported `buildReport`: the At a glance table carries **Answers naming
  a caveat** beside the flagged count, so formal gaps and limits named in prose
  are counted apart everywhere; and a **Purpose & Future Translation** section
  sits under it — Purpose and Future translation from the lane's own `Client
  Purpose` and `Future Translation` (new index fields, written by a person,
  never `Commercial Hook`, which is internal framing), Current maturity computed
  from the report's own counts, and an unwritten field saying so.
  `npm run test:client-report` pins both with no database.
- **All six**: a business refusal is `ok:false` with a plain reason, never a
  throw (QFR threw on zero items); `dry_run`; answers held to **20,000
  characters**, cut and marked. `npm run test:research-twin` pins them end to
  end against Slack and BHARAG stand-ins.
- **`rt-asks` is delete-only** (2026-09-24): `delete_record` takes it — the
  same confirm, `record_deletions` copy and audit line — and no other write
  tool does. It exists so a test delivery can be removed without a SQL console.
  **`ns-asks` and `bays-asks` are delete-only too** (2026-10-05, Destiny), for
  the same reason: the test rows written while proving the helper, scheduled
  and panel paths.

**The hidden Airtable writer sweep** (2026-09-24, Destiny —
LOOP-1790034076667-8HOF). After the cutover a workflow still writing to
Airtable writes somewhere nobody reads, so every workflow's JSON — active and
inactive, because an inactive one can be switched back on — is read and every
node touching Airtable named: an Airtable node type (`airtable`,
`airtableTool`, `airtableTrigger`), an Airtable credential, or `airtable` /
`api.airtable.com` / a base id `app…` / a table id `tbl…` in its parameters,
URLs, expressions or Code. `server/src/airtableSweep.ts` holds the rules and is
pure; three doors feed it: the read tool **`sweep_airtable_nodes`** (both
connections, the server's own `N8N_API_KEY`, GET only), `scripts/airtable-sweep.cjs`
(the API with a key, or `--dir` over exported JSON), and `npm run
test:airtable-sweep`. **A call and a reference are different findings**: a
node calls Airtable only through an Airtable node, an Airtable credential or
`api.airtable.com`; a dashboard URL carrying `table_id=tbl…`, a table map in a
Code node or a comment about Airtable's row shape names an id and touches
nothing, and is listed apart as `none`. Read or write is taken from the
operation or the HTTP method, and **an operation that is not set, or is an
expression, is `unknown` and counted with the writers**, never assumed a read.
Owned tables come from `sources.ts`, never re-typed; the loop, Codex and
watched-client bases count whole. Buckets: active writers (live workflow,
enabled node), writers that would run if switched on, reads, references. The
n8n public API cannot list credentials, so the tool names only those a node
uses. **24 Sep result** (`docs/sweeps/airtable-2026-09-24.md`, 46 of 48
workflows through the n8n connector, the other two not MCP-enabled): no active
writer; one that would write if switched on — `BHA — Dashboard Loop Write-Back`
(`GES8UIM3dJRbrLSx`, inactive), `Update Loop Status` (update) and
`Find Loop Row` (search) on the Open Loops base with "Admin Airtable"
(`IOwa36AoQylkenkh`), the one Airtable credential in n8n; 145 references, no
calls; no Airtable tool on any of the three n8n Agents.

**`engine_events`, the engine's own structured events** (2026-10-03, Destiny —
LOOP-1791015066302-MG0X, spec SOP-ENGINE-GUARDS-EVENTS-001). Migration 53, one
append-only table in the shape `engine.event.v1`: `{ event_type, at,
subject_id, lane, actor, source_ref, detail }`, written only by
`server/src/engineEvents.ts`. `POST /api/engine/events` (`x-dashboard-key`,
logged on `engine_writes`) takes one event; a `dedupe_key` already held answers
200 `recorded: false`, so n8n's retry of a failed HTTP node is one event.
Two event families today. **`digest_dispatch_succeeded` / `_failed`** are
posted by n8n's `Bays — Slack Send` from Slack's own answer, for a top-level
post into #bha-engine-digests or #bha-weekly-checkin whose title names the
Workspace Digest, Codex Digest or Weekly Report — never by the agent, because
an event a model has to remember to write is one it will forget on the day the
dispatch fails. **`lane_blocker_cleared`** is written here, by a sweep every
five minutes (and beside each `lane_health` call, never awaited), once per lane
and loop, dated by the loop's own last write. **Lane health itself stays a
read.** It does not say a digest task never ran: no event for a day is the
signal, and nothing alerts on it yet.
**A decision event is written only in process** (10 Nov 2026, Destiny — Hardik's finding on PR #23: every n8n workflow holds the shared inbound key, so any of them could post any event type and be read as a decision). `engineEvents.IN_PROCESS_ONLY` names the types something acts on (`VFARM_SUBSCRIBER_STATE_CHANGED`, which sets a farm's entitlement status; `VFARM_SUBSCRIBER_UPGRADED`; `code_check_marked_reviewed`, which stops a log's reminders; `acceptance_evidence_recorded`, reserved for U0MN's trusted writer; `acceptance_evidence_checked`, written only by `check_acceptance_evidence`, 13 Nov 2026), and `POST /api/engine/events` refuses them 403 with the reason, logged `rejected`, beside `doctrine_claim_used`. A new decision-bearing type goes on that list the day it is added. `npm run test:event-ingress`.

**The recovery watcher re-runs what failed because a dependency was down**
(decision 2026-09-23, Destiny — brief D2). `server/src/recovery.ts`. When
OpenRouter runs out of credit, a Slack or Google login lapses or BHARAG stops
answering, each failure is already an open ledger incident; the healer retries
for about twenty minutes and stops, and nothing re-ran them once the dependency
came back. **The ledger is the queue**: nothing here holds a payload — n8n still
holds each failed run's input and the healer resumes it from the failed step.

- **What an incident waits on is worked out from what it carries, never written
  to BHARAG** (whose `/status` takes only `{ resolution_status, payload_patch }`).
  `BILLING_QUOTA` → OpenRouter. `CONFIG_AUTH` → the failed node's credential in
  the failed execution (`GET /executions/{id}?includeData=true`): `openRouterApi`,
  `slackApi`, `google*`/`gmail*`, an `httpHeaderAuth` named `BHARAG*`, falling
  back to the node's URL host. `UPSTREAM_5XX` / `NETWORK_TIMEOUT` → the URL host
  (`openrouter.ai`, `slack.com`, `*.googleapis.com`, `bharag2.duckdns.org`),
  falling back to the credential, **and only once 30 minutes old** — younger,
  the healer still owns it. Anything else waits on nothing and is left to the
  healer and people. The answer is cached per incident for the process's life.
- **`engine_recovery`**, one row per incident (migration 28): `waiting`,
  `replaying`, `recovered`, `already_done`, `chat_not_rerun`, `failed_again`,
  `data_gone`. One row means **one recovery per incident**: a `failed_again` is
  never picked up again — a person owns it. `engine_recovery_batches`, one row
  per batch, holds the probe it started on and the one summary it sent.
- **Every five minutes, and only while something is waiting**
  (`setInterval`, `unref`, never two ticks at once, first look a minute after
  boot). Nothing waiting means **no probe**. The probe is
  `POST /webhook/engine-dependency-probe` with `x-dashboard-key` for Anthropic, OpenRouter,
  Slack and Google; BHARAG is the ledger read the tick already made (ok where any
  keyed lane answered). The ledger is read live, `open` and `retrying` both —
  an unread lane falls back to the mirror and is never taken to mean an
  incident has gone.
- **A batch per dependency that is waited on and answers ok**, drained oldest
  first, **twenty seconds apart**, re-reading the off switch between runs. For
  each: the ledger read live (not open → `already_done`); n8n (`404` →
  `data_gone`; `retrySuccessId` → `already_done`, closed `self_healed`); the
  workflow's `replay` in the registry (`never` → closed `wont_fix`, falling back
  to `manually_resolved` where the ledger refuses it, `chat_not_rerun`);
  otherwise `heal({… , recovery: true})` → `replaying`. A close the watcher
  makes itself goes `open → retrying → <state>` with `{ resolution_status }`
  and then `{ resolution_status, payload_patch }`, exactly as Self Healer
  Reports does, and is mirrored and logged to `record_writes` as actor
  `recovery`. A ledger or n8n that cannot be asked puts the row back to
  `waiting`, outside the batch, rather than guessing.
- **Settled from `retry_attempts`** by `natural_id = incident_id` — `Recovered`
  → `recovered`, `Exhausted` → `failed_again` — **only a row written after the
  re-run started**: an incident the schedule already exhausted carries an old
  `Exhausted` row, and reading that as this re-run's answer would fail every
  recovery before it began. Nothing after 45 minutes → `failed_again`, "no
  result from the healer".
- **One summary per batch**, `POST /webhook/engine-recovery-summary`, once every
  row in it is settled. `summary_sent_at` is claimed in the same statement that
  checks it is null, so two ticks — or a tick and Re-run now — cannot both send.
  A summary that does not land is recorded on the batch, not retried.
- **The off switch** is a toggle on Engine health stored in `meta`
  (`recovery.enabled`), **on by default**, every flip a `record_writes` line
  with who made it; `RECOVERY_ENABLED=false` on the service overrides it.
- **A run that names its own credit floor waits until the balance covers it**
  (25 Oct 2026, Destiny). The n8n probe calls OpenRouter ok above its own $1
  floor, so with $1.90 left the watcher announced "OpenRouter is back" twice and
  re-ran two `Agent Evals — Runner` runs that refuse to start under $5; both
  failed again. `creditFloorFor` reads the floor the failure states ("below the
  $5 a run needs", "floor $5"), and `creditHold` keeps that incident waiting,
  with the reason on its note and no batch or summary, while the probe's
  `remaining_usd` is under it or unread. A refusal that names no floor is not
  held. The plan says how many are held for credit. `npm run test:recovery`.
- **A polling trigger's one-off error closes itself** (19 Oct 2026, Destiny —
  INC-BAYS.AGENT-055 and -063, each one failed Google Sheets poll of Form A,
  each closed by hand). A `UPSTREAM_5XX` or `NETWORK_TIMEOUT` on a step whose
  name says `(polling)`, with no execution id (a poll that fails carries none,
  so nothing can be resumed and the next poll simply runs), is closed
  `self_healed` once `ONE_OFF_QUIET_MS` (30 minutes) has passed **and no other
  incident of the same workflow and step falls within 30 minutes either side
  of it**, open or already closed. A repeat is not a one-off: both stay open
  for a person, each already alerted by its own handler run, and the Recovery
  tab's passed-over list says so and names the other ids; a younger one says
  when it will close. Every tick, whatever is waiting, and only from a lane
  read live that tick. The close is the watcher's own `closeLedger` (open →
  retrying → self_healed, mirrored, a `record_writes` line, actor `recovery`)
  and one `polling_one_off_closed` event. `npm run test:recovery` pins it.
- **`GET /api/engine/recovery/plan`** (`x-dashboard-key`, logged as `read`)
  answers what the next tick would do — waiting and replaying rows, what was
  passed over and why, the last probe — **calling nothing**.
  `npm run test:recovery` pins all of it against a local stand-in for BHARAG,
  n8n and the healer, and refuses to run against anything but a local database.

**The repair record is the one write to n8n** (decision 2026-09-20, Destiny).
`engine_repairs`, migration 20, one row per repair attempt the bridge reported —
`repair_id` unique, because the bridge posts once and n8n retries a failed HTTP
node, so the same result twice must update one row rather than add a second. It
is not a mirror table: the rows are born of this engine's own repair loop rather
than copied out of Airtable, so the columns are real columns, and the whole
payload is stored beside them — the columns are the read model, the blob is the
record, and a field the bridge adds before this dashboard reads it is kept
rather than dropped.

`POST /api/engine/repair` carries the same `DASHBOARD_INBOUND_KEY` as every
other engine write and lands on the same `engine_writes` log, so a repair
refused for an unknown outcome is visible on the Engine writes tab beside
everything else. `GET /api/repairs` is behind the cookie like every other page
route, and `POST /api/repairs/:id/revert` is the only thing in this application
that changes a workflow — see the Repairs tab in section 7 for the four guards,
why a restore needs the workflow rather than a version id, and why `active` is
never sent. **No new environment variable**: the revert uses the `N8N_API_KEY`
the Executions page already reads with, which is now read-and-one-write rather
than read-only, and that is the only change to what this server needs.

**vFarm Early Access leads arrive from n8n, all of them through Form A**
(decision 2026-09-23, Destiny). Every Early Access lead now arrives through
Hardik's Google Form A, either directly or from the bhanetwork.org/vfarm form,
which submits into Form A. Hardik's n8n tracker posts each one to
**`POST /api/engine/vfarm-leads`**, one lead per call, and sends the Slack alert
itself. Handled by `storeFormA` in `server/src/earlyAccess.ts`.

- **Auth:** `x-dashboard-key: <DASHBOARD_INBOUND_KEY>`, the same header and key
  as every other `/api/engine` write. A missing or wrong key gets a 401 and is
  logged to `engine_writes` like the others.
- **Stored in `engine_vfarm_leads`:** `name`, `email` (lower-cased) and
  `organisation` go in the existing `full_name`, `email` and
  `organization_name` columns. Each one falls back to the matching answer
  (`Full name`, `Email address`, `Organization / household name`) if the top
  level leaves it out. Everything else goes in the `form_a` jsonb column,
  stored as sent: `answers`, `early_access_lead_id`, `buyer_intake_id`,
  `correlation_id`, `source_campaign` and `submitted_at`. `source_campaign`
  is also copied into its own column. `submitted_at` is copied into its
  timestamp column only if it is ISO 8601; Google Forms' `9/23/2026 14:05:09`
  stays in the blob as sent. `source_surface` is `form_a`.
- **Upsert key:** `buyer_intake_id`, matched through a unique index on
  `form_a->>'buyer_intake_id'`. The same submission posted twice updates one
  row. An update replaces the columns and the whole blob, and never touches
  `status` or `notes`, which belong to the dashboard.
- **One lead per email** (29 Oct 2026, Jason: "we should also have a duplication blocker";
  Destiny: email only, never names, because two people can share a name and an email is one
  person). A Form A whose email (case-blind) is already a lead makes **no new lead**: it is kept
  whole on that lead under `form_a.resubmissions`, the lead keeps its first answers, and one
  `resubmitted` line on its timeline says when and what changed. Stage, follow-ups and notes are
  untouched, and no second lead event is written. The reply says `stored: "merged"` with
  `merged_into`. The same repeat posted again changes nothing more. The tracker already spots a
  returning email in its own sheet ("(returning email)" on the post, the "details are updated"
  email). Leads already held twice are left as they are. `npm run test:vfarm-lead-dedup`.
- **Answers** are keyed by Form A's question text, character for character.
  Two questions end in a space, and a key without that space is a different
  key. The 23 questions live in `src/data/formA.ts`. A key that is not one of
  them is still stored, shown on the page under its own heading, and named in
  the reply as `unexpected_questions`. Any of the 23 not sent is named as
  `missing_questions`.
- **No Slack.** This route posts nothing to Slack; the tracker sends its own
  alert. `notified_at` stays null on these rows, and the page does not mark a
  Form A lead "not announced".
- **Replies:**
  - `201` for a new row, `200` for an update:
    `{ ok, stored: "inserted"|"updated", id, buyer_intake_id, inserted, answers, unexpected_questions, missing_questions, ignored_fields }`.
  - `422` for no `buyer_intake_id`, a missing name or email, or `answers` that is not an object.
  - `405` for any method but POST.

```
POST /api/engine/vfarm-leads
x-dashboard-key: <DASHBOARD_INBOUND_KEY>
content-type: application/json

{
  "name": "Ama Mensah",
  "email": "ama.mensah@example.org",
  "organisation": "Mensah Family Farm",
  "early_access_lead_id": "VFLEAD-1790150000000-K3F9QZ",
  "buyer_intake_id": "VFBUYER-FORMA-1A2B3C",
  "correlation_id": "VFARM-FORMA-1A2B3C",
  "source_campaign": "vfarm_flagship_1031",
  "submitted_at": "9/23/2026 14:05:09",
  "answers": {
    "Full name": "Ama Mensah",
    "Email address": "ama.mensah@example.org",
    "Organization / household name": "Mensah Family Farm",
    "Which best describes you or your organization?": "Household / individual",
    "City": "Kumasi",
    "State / Province / Region": "Ashanti",
    "Country": "Ghana",
    "What is your primary use case for vFarm?": "Home food production",
    "What would you like vFarm to help you accomplish?": "Grow leafy greens year round",
    "Approximately how much space could you make available?": "A spare room, about 10 m²",
    "Do you have an indoor or protected space available?": "Yes",
    "Is electrical power available near the potential installation area?": "Yes",
    "Is a water source available near the potential installation area?": "Yes",
    "What type of environment would the first vFarm most likely operate in? ": "Home",
    "Are there any site constraints we should know about?": "Power cuts a few times a month",
    "How would you most want to monitor or interact with your vFarm?": "Phone app",
    "How serious is your interest in becoming an early vFarm buyer or pilot partner? ": "Very serious",
    "When could you realistically consider a vFarm pilot or purchase?": "Within 3 months",
    "Which best describes your current budget readiness?": "Budget set aside",
    "Would you consider a small Early Access reservation commitment in exchange for priority consideration as pilot units become available?": "Yes",
    "Would you be willing to provide structured feedback during an Early Access pilot?": "Yes",
    "Anything else you'd like us to know?": "Happy to host a demo.",
    "How did you hear about vFarm?": "LinkedIn"
  }
}
```

**A real lead is closed or its email corrected from the connector** (28 Nov 2026, Destiny; Jason in C0ASMPYQLG3 1795849839.141269: Shibu's Pilot 1 invites go to shibu.kamath@gmail.com only, Agilitas left out). `edit_vfarm_lead` (`server/src/mcp/leadMoveTools.ts`, write connection, no agent's scope, refused on any agent token, Jason or Destiny, a reason, `dry_run`, audited kind `vfarm_leads`): `close` is the page's own close; `correct_email` is `earlyAccess.correctEmail`, the one change to what a person told us, with the old address kept on `form_a.email_corrections` and a `contact_corrected` line on the timeline, and an address another open lead holds refused (one open lead per email). Neither moves a stage or sends anything. The page's route `POST /api/vfarm/leads/:id/email` (behind the cookie) is the same correction, and `POST /api/engine/vfarm-lead-edit` (`x-dashboard-key`) is the tool's own handler, for when the connector's tool list has not picked it up.

**A pilot buyer's label and produce split are fields on the lead** (24 Dec 2026, Destiny — W7H3; Jason in C0ASMPYQLG3 1797554868.072899). The label is `pilot_flag` (`pilot_stream` `set_flag`). The split is `produce_waterfall_pct` and `produce_buyer_pct` (migration 264, `server/src/produceSplit.ts`), set by `edit_vfarm_lead` action `set_produce_split`: Jason or Destiny only, the two making 100, a reason, the link or record where it was agreed, and only on a lead with a pilot label; the table's CHECK holds the same. Each change is one `pilot_produce_split_set` event with the split it replaced. `read_buyer_flow` answers both as `pilot` and `produce_split`, and the lead page shows them. Both are records: neither is an offer, an agreement or a yes to charge. `npm run test:buyer-flow`.

**A website signup keeps the link it came from** (10 Nov 2026, Destiny — Jason's paid-test gate, #bha-media-twin 1794229934.460279: "UTM/basic attribution in place"). The /vfarm form sends its `utm_*` tags, but n8n's `vFarm Early Access — Website Intake` (xxME1VLRkPdlLpaV) submits into Form A, which has no question for them, so no lead had ever carried one. After Google accepts a signup the workflow posts `POST /api/engine/vfarm-lead-attribution` (`x-dashboard-key`, `{email, utm, page, at}`, never able to fail the signup); the visit is kept in `engine_vfarm_lead_attribution` (migration 127, append-only) and the newest one with tags within `ATTRIBUTION_WINDOW_H` (48) is copied onto that email's lead (`utm_source`, `utm_medium`, `utm_campaign` and `form_a.utm` whole), whether the lead arrives before or after it, and only onto a lead with no source yet, so the first link stays the source. A signup with no tags changes nothing. `npm run test:vfarm-lead-attribution`.

The Early Access tab on `/vfarm` opens a lead on click and shows every stored
answer. The answers are grouped by subject in Form A's own order. **Those
headings are the dashboard's, not the form's section titles**: nothing the
dashboard can read (the n8n workflows, the response sheet) names the form's
sections. To use the real titles, change `FORM_A_GROUPS` in
`src/data/formA.ts`.

**The public route below is superseded and unused by the site** (2026-09-23,
Destiny). It is kept, not deleted, but nothing current posts to it: it is
origin-checked for browsers, so n8n cannot call it, and it stores only name,
email and organisation. The rules under it still describe that route.

**The vFarm Early Access funnel was the one public write route** (decision
2026-09-20, Destiny). The form on bhanetwork.org posts to
`POST /api/public/vfarm-early-access`, the row lands in `engine_vfarm_leads`,
an n8n webhook announces it in `#vfarm-early-access`, and the Early Access tab
on `/vfarm` is where somebody reads and annotates it. All of it is in
`server/src/earlyAccess.ts`.

- **Public by necessity, and the only one.** The static site has no session, so
  the route sits among the open routes above the cookie guard. Nothing else was
  opened up, and a route a stranger can POST to is worth naming rather than
  burying — which is why the whole of it is one file.
- **It answers with nothing.** `{ ok: true }` and a status code: never the
  stored row, never a count, never whether the address was already on file. A
  public endpoint that confirms "you are already on the list" is an address
  oracle. The repeat is recorded and flagged on the dashboard instead.
- **It records an expression of interest and nothing else.** No subscriber,
  payment, entitlement, reservation or delivery state is set, read or implied —
  not in the handler, not in the table, not in the response, and none of those
  columns belongs in that table. `status` (`new`, `contacted`, `qualified`,
  `archived`) is this dashboard's own note about whether anybody has replied.
- **It never stores an address.** `ip_hash` is a salted SHA-256 under
  `IP_HASH_SALT`, for the rate limiter. It has no way onto the page and the read
  route leaves it out. Unset, a random per-process salt is used rather than an
  unsalted digest — SHA-256 of an IPv4 address is reversible by anyone with an
  afternoon — and the boot line says so.
- **Origin, method, rate, shape, write, in that order.** A refused origin never
  reaches the body; a flood is turned away before it costs a database round
  trip. Five in ten minutes and twenty a day per hashed address, in-process,
  because a shared counter in Postgres would mean a write on every refused
  request, which is what a flood is trying to make us do.
- **CORS is not an authorization boundary and the code says so.** An `Origin`
  that is present and not on `EARLY_ACCESS_ALLOWED_ORIGINS` is refused 403, and
  so is its preflight — but a request with no `Origin` is allowed, because
  `Origin` is unauthenticated and refusing its absence only inconveniences
  honest callers. The validation and the rate limit are what protect this route.
- **Unknown body fields are ignored, never rejected.** The site and this server
  deploy separately, so a field added there before it is read here must not
  start failing every submission.
- **The notification is started and never awaited**, five-second timeout, and a
  failure is logged and never fatal. `notified_at` stays null, which is the
  useful part: the row says "not announced", which is what somebody wants when
  they are wondering why they missed one. No Slack token is in this repo and
  nothing here calls Slack directly — the webhook holds that credential, the
  same way `ENGINE_HEAL_URL` does.
- **`email` is not unique.** A person may express interest twice and the second
  time is a fact worth seeing. A unique constraint would either reject the
  submission, telling a stranger their address is on file, or drop it silently.
  Repeats are stored and flagged at read time.
- **Only `status` and `notes` are editable.** The rest of the row is what a
  person told the site about themselves, and a record somebody can quietly
  rewrite is not a record.

**Environment (all server-side, none in the bundle):** `AUTH_EMAIL`,
`AUTH_PASSWORD_HASH`, `SESSION_SECRET`, `ASK_BAYS_API_KEY`, `ASK_BAYS_URL`,
`DASHBOARD_INBOUND_KEY` (nothing reaches the record tables without it),
`AIRTABLE_TOKEN`, `AIRTABLE_OPEN_LOOPS_BASE_ID` (Open Loops) and
`AIRTABLE_SUBMISSIONS_BASE_ID` (BHA Submissions) — one token: read and write on
those two bases for loop and Codex edits, and read only on Build Patterns,
Commercial Opportunities, BHA Client Research Loop, **BHA North Star Ledger and
BHA Research Twin Ledger** for the five resyncs, which have no base variable
because nothing is ever written to them. Without the
token nothing edited here reaches Airtable and no page can resync, and the
server says so at boot and on every write — and `DATABASE_URL`, the one the
server refuses to start without.
`AIRTABLE_RETIRED` — whether this dashboard has stopped depending on Airtable
at all. **Off unless set** (`1`, `true`, `on`, `yes`), from 2026-09-22, and
turned on only after the final import has run and its report has been read. It
forces `AIRTABLE_WRITEBACK` off whatever that is set to.
`AIRTABLE_WRITEBACK` — whether a loop or Codex edit is **also** sent to
Airtable. **Off unless set** (`1`, `true`, `on`, `yes`), from 2026-09-21. It is
declared in the blueprint with an empty value rather than left out, so turning
it back on for the final import is an edit to a line that exists rather than a
variable somebody has to know the name of, and the boot line states which of the
two states the server is in either way.
`N8N_API_KEY` — the n8n **instance** API key. Three endpoints read
(`GET /api/v1/executions`, `GET /api/v1/workflows` for names only, and
`GET /api/v1/workflows/{id}` whole) and, from 2026-09-20, **one written**:
`PUT /api/v1/workflows/{id}`, reached only from the repair revert. It was
read-only until then and that is the only write it will do — **the key now needs
workflow write scope**, or every revert is refused with n8n's own reason and the
row stays exactly as it was. Not the same credential as `ASK_BAYS_API_KEY`,
which is a webhook header. Without it no execution is ever read, the Executions
page says so rather than reading zero, and the Repairs tab says no repair can be
put back from here.
`N8N_MCP_TOKEN` — the access token for n8n's own MCP server (2026-10-11), read
for one thing: an agent's config, for `record_agent_inventory`. No default;
unset, the tool cannot fetch an agent and must be handed the result, and the
boot line says so. Not `N8N_API_KEY`.
`BHARAG_BAYS_INCIDENTS`, `BHARAG_NS_INCIDENTS` and `BHARAG_RT_INCIDENTS` — the
incident ledger, one per lane, read only, no defaults. **`BHARAG_GENIE_INCIDENTS`
is the fourth** (2026-10-05, Destiny — LOOP-1791193551334-3LXR): Genie publishes
its incidents under `source=genie` in the Genie corpus card workspace, so it is
a fourth entry in `HEALTH_LANES` and `LANE_KEY_VARS` and a Genie tab on Engine
health, read exactly as the other three are. A lane with no key is
never read and Engine health says so rather than showing it healthy; the boot
line names every lane that is not keyed. `AIRTABLE_TOKEN` also needs read on
`appINvgEoZjuYQI2O` (engine_events) for that page's two Airtable tables.
`ENGINE_HEAL_URL` is the self-healing webhook behind Retry now, optional, with
the live webhook as its default. `AIRTABLE_TOKEN` also needs read on
`appwnt0mEtfwDtcN5` (BHA Pay Ledger) for Pay Tracker — read only, and no base
variable, because nothing here ever writes to it.
`RECOVERY_ENABLED` — `false` (or `0`, `off`, `no`) switches the recovery
watcher off whatever the Engine health toggle says; anything else, including
unset, leaves it to the toggle, which is on by default. The watcher needs
`DASHBOARD_INBOUND_KEY` (its two n8n webhooks check it), `N8N_API_KEY` (to read
failed executions) and the BHARAG lane keys it already has — nothing new.
`DOCTRINE_GAP_WATCH_ENABLED` — SE8L's doctrine-gap watcher runs only when this is
exactly `true`; unset or anything else, it is off and the boot line says so. It is
not in render.yaml, and turning it on waits on the owner decision about SE8L's
incident authority (section 7, Media Twin).
`MCP_WRITE_TOKEN` — the write connection's path secret, `/mcp/<MCP_WRITE_TOKEN>`
(2026-09-24). No default; unset, no MCP client can write, and the boot line
says so. Equal to `MCP_SECRET` — as it is in production — the one existing URL
carries the write tools. `sync: false` in the blueprint, like `MCP_SECRET`, because the same
string goes into the connector URL. `BHARAG_CODEX_KEY`,
`BHARAG_BUILD_PATTERNS_KEY` and `BHARAG_COMMERCIAL_KEY` — the BHARAG workspace
keys the write tools ingest a created Codex entry, pattern or commercial card
with; unset, the row still saves and the answer says it is not in BHARAG.
`SLACK_BAYS_BOT_TOKEN` — the Bays bot token (`xoxb-`, `files:read` and
`chat:write`) for `read_slack_file` and the domain-guard DM (2026-09-24); no
default. `SLACK_NORTH_STAR_BOT_TOKEN` — North Star's own bot token
(`channels:read`, `groups:read`, `channels:history`, `groups:history`) for
`read_slack` and `read_open_loops`; no default, and never interchangeable with
the Bays one. `SLACK_RESEARCH_TWIN_BOT_TOKEN` — Research Twin's own bot token
(`files:write`, `chat:write`, in #watched-clients) for
`create_client_report_doc` (2026-09-24); no default, and never interchangeable
with the other two. `BHARAG_RESEARCH_TWIN` — a dedicated ingest key, separate
from `BHARAG_RT_INCIDENTS` above — is what
`update_watched_client_question` ingests with. `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` and
`GOOGLE_OAUTH_REFRESH_TOKEN`, **or** `GOOGLE_SERVICE_ACCOUNT_JSON` — Drive and
Docs for the three Drive tools and the pattern Doc (scopes `drive` and
`documents`); unset, they answer `not_configured` and the boot line names the
variables. `SLACK_API_URL`, `SLACK_FILES_ORIGIN` and `GOOGLE_API_URL` are
optional and exist for the local stand-ins; the check that a file url is
`https://files.slack.com/` never moves.
`OPENROUTER_API_KEY` — the OpenRouter key "Draft full pattern" drafts with
(2026-09-24), the same account n8n's "OpenRouter" credential holds; no default,
and unset the button answers not_configured. `OPENROUTER_API_URL` is optional,
for the local stand-in. The draft reads the candidate's thread with
`SLACK_NORTH_STAR_BOT_TOKEN`, and the Register announcement posts with
`SLACK_BAYS_BOT_TOKEN` — neither is new.
`EARLY_ACCESS_NOTIFY_URL` — the n8n webhook that posts a lead from the
superseded public route into `#vfarm-early-access`; Form A leads are announced
by Hardik's tracker and never touch it. Unset, the hop is skipped, the boot line says
so once, and the endpoint still works. `IP_HASH_SALT` — the salt for the stored
`ip_hash`; unset, a random per-process one is used and the boot line says the
stored hashes will not compare across a restart.
`EARLY_ACCESS_ALLOWED_ORIGINS` is optional, comma-separated, and defaults to
bhanetwork.org, www.bhanetwork.org and localhost:5173 — it has no blueprint
entry, because a literal repeating a default is a second place for it to drift.
`MCP_SECRET` — the path secret for the MCP server at `/mcp/<MCP_SECRET>`, read
only. **No default**, and unset the endpoint answers 404 to everything and the
boot line names the variable; it is `sync: false` in the blueprint rather than a
generated value because the same string goes into the Claude connector URL.
**The 2026-09-20 upgrade added no variable of its own**: `query_postgres` and
`describe_schema` read the pool `DATABASE_URL` already opens, `resync` calls the
same routes the buttons call with the credentials they already use, and the write
gate keeps its tokens in memory. Nothing to set before it merges, which is worth
saying rather than leaving to be discovered.
`DATABASE_CA_CERT`, `DATABASE_POOL_MAX`, `N8N_API_URL`, `BHARAG_API_URL` and
`AIRTABLE_API_URL` are optional.
`DATA_DIR` is gone, and so are `AIRTABLE_RESYNC_MINUTES`, the
`N8N_WRITEBACK_*` pair and `AIRTABLE_BASE_ID` (renamed 2026-09-14; **a base
variable is named for its base**, so the next one cannot be mistaken for it).
**The token variable is `AIRTABLE_TOKEN`** — the client deleted on 13 Sep read
`AIRTABLE_API_KEY`, and that name is not in use. The loops base has **no
default**: unset, the boot line names the variable and every loop edit is
refused and marked, rather than real loops being written to a guessed base.

**Auth:** one shared login for the whole team, same as BHARAG's console. Not
per-user accounts. The password is posted to `/api/auth/login`; the server
checks it against `AUTH_PASSWORD_HASH` and sets a twelve-hour cookie. Five
failures from one address lock it for thirty seconds. No user management, no
roles, no signup.

**Logstream v0: table, writer and trigger, built** (2026-10-10, Destiny —
Jason's go-ahead of 9 Oct, #bha-north-star-twin: "a read/analysis spine", no
autopay, no pay wiring, no destructive automated action).
`server/src/logstream.ts`, migration 64. `docs/design/logstream-v0.md` section
10 is the contract and its numbers are `RULE` in that file and nowhere else.

- **`engine_logstream`** is append-only: one row per state an incident reaches
  (`observed`, `closed`, `research_opened`), unique on (incident, state), in the
  design note's field list. `person_confirmed` and `autopay_enabled` default
  false, **nothing sets them and nothing reads them**. `pattern_ids_applied` is
  empty: nothing tags an incident with a build pattern yet, and this does not
  guess. `time_to_recovery_trusted` is true only for a close on or after
  2 Oct 2026.
- **The writer reads `engine_incidents`**, which the ledger poll already fills.
  No workflow is changed and no reporting node is added.
- **The trigger**, every five minutes, over the last 7 days, **per fault
  signature (workflow + the step that failed), never per lane**: 3 opens **one**
  Research Twin job for the pattern (`Opened By: Logstream`); 5 posts one alert
  in the engine alerts channel as Bays; a workflow with 20% or more of its
  production runs failing, at least 10 runs and 3 failures, opens one job; 5 or
  more workflows crossing is one `shared_outage` alert, and research triggers
  first seen while it holds are `suppressed_shared_outage`. Each crossing is one
  row in `engine_logstream_triggers`, once per 7 days, and one
  `logstream_threshold_crossed` event.
- **A whole farm dropping is one event** (8 Nov 2026, Jason, C0B5JHVAXCM 1791466065.559369 — the
  re-tune, LOOP-1791558515351-4DR6). Monitoring Twin writes each device fault as node `<farm id> / <device>`,
  so a farm-wide drop crossed once per device and the shared-outage rule (workflows) could not see it.
  `mergeFarmEvents` (pure, in `evaluate`): when `RULE.farm_event_devices` (5) or more Monitoring Twin devices
  on one farm hold a signature crossing in the same pass, their per-device crossings are replaced by
  `farm_event_alert` (one alert) and `farm_event_research` (one research job, key `farm_event:farm:<id>`),
  each naming the devices it stands for; migration 122 widens the kind check. Each farm event writes one
  `logstream_farm_event` event with the devices merged and the research jobs and person alerts avoided.
  Replayed over 8 Oct to 8 Nov from `engine_incidents` (the old rule reproduced the 62 jobs and 57 alerts
  exactly): 3 farm events (21 Oct, 28 Oct, 4 Nov), so 3 jobs and 3 alerts. 3 in 7, 5 in 7, the 20% rate
  rule and the nightly empty-read check are unchanged. `npm run test:logstream-farm-event`.
- **The alert is a Block Kit card** (29 Oct 2026, Destiny: it should not read like an error).
  `logstream.alertMessage` gives the escalation the header "A repeating fault needs a look", the step,
  workflow, count and rule as fields, each incident as a link to Engine health (ten at most, the rest
  counted), an Open Logstream button and a footer with the trigger id and "Nothing was retried, closed or
  changed". A shared outage is "Several workflows are failing together". No warning emoji; `text` stays
  the plain fallback. The OpenRouter credit alert in n8n got the same treatment the same day.
- **The rate rule leaves a guard's refusals out too** (10 Oct): a run whose
  incident is excluded (matched on the incident's `execution_id`) is dropped
  from both the runs and the failures. A refused ask throws on purpose, so
  without this a door that refuses three asks reads as a failing workflow.
- **Counted in nothing**: a workflow named `TEST …`, anything simulated (the
  name, or the `simulated` impact tag), and the step `Raise Refused Ask`. The
  rows are still written, with `excluded_reason`.
- **DOCTRINE incidents are left out of Logstream's thresholds only** (2026-10-17,
  Jason and Destiny): an incident tagged `doctrine` or from the workflow
  `T0NO doctrine-gap monitor` (SE8L) never counts toward a research job, an
  escalation alert or a shared outage here. It is still written down, with
  `excluded_reason: 'doctrine'`, and shown as left out on the page and in
  `read_logstream`. That is `logstream.thresholdExcludedReason()`, used by
  `evaluate()` and `writeRows()` only; the shared `excludedReason()` is
  unchanged, because Research Signals (T4) and pattern capture read it. **From
  27 Oct 2026 T4 skips DOCTRINE incidents too** (SOP dc89a498; see SE8L / YEAO
  below): a doctrine incident is operational and never research, and doctrine
  research comes only from `detectDoctrineGaps`. `npm run test:logstream`,
  `npm run test:research-signals`.
- **All it can do is open a research job and post a Slack message.** It never
  closes, retries, edits or deletes, and never touches pay. A job or alert that
  does not land keeps its trigger at `failed` with the reason and is tried again
  on every pass.
- **An incident is dated by when it happened, not by its close** (20 Oct 2026, LOOP-1792388413323-4E0U).
  BHARAG moves `occurred_at` to the time of each status change, so a closed incident's own `occurred_at`
  is its close. Every Logstream query, and research signals' T4, reads `logstream.INCIDENT_AT`: the
  earlier of `occurred_at` and `first_seen_at`, as the self-healing scorecard does. Migration 85
  corrected the rows already written with the close date (118 on 20 Oct): `occurred_at` moved back,
  time to recovery worked out again from the same close, the 7- and 30-day counts counted again, and
  each row says so in `audit.date_corrected` with the date it held before.
- **GNER stays a candidate; no runtime decision depends on it; empty reads are
  not recorded.** These are v0 numbers: the re-tune is due about 9 Nov 2026
  (LOOP-1791558515351-4DR6).
- **Which pattern applied** (second pass, 10 Oct): once an incident is closed
  it gets one `patterns_evaluated` row. **Only two patterns are judged, from
  records the engine already keeps**: S757, the closure protocol, for a close on
  or after 7 Oct 2026 — `followed` where a `close_incidents` audit line carries
  a written reason, `not_followed` where the ledger, the healer or the recovery
  watcher closed it; and BW9S, the guarded retry, `followed` where
  `retry_incident` left an audit line. Anything the record does not settle is
  `not_applicable`, never a guess. GRM8 is a pattern-draft outcome and raises no
  incident, so it never applies; GNER is not evaluated.
- **The guidance step**: when the job a trigger opened is `Resolved`, the sweep
  posts the finding once to n8n's `Logstream — Guidance Ask`
  (`SW9da2D0pDqBk0dq`, `POST /webhook/logstream-guidance`, `x-dashboard-key`),
  which asks North Star through its own Front Door, source `logstream`, to post
  a recommendation in #bha-north-star-twin. **A recommendation only**: North
  Star sets no tag and edits no card, and no agent was changed for this (the ask
  carries its own instructions). `guidance_state` on the trigger is `asked`,
  `failed` (with the reason, retried every pass) or `no_finding` (a capped job).
  `LOGSTREAM_GUIDANCE_PATH` and `LOGSTREAM_GUIDANCE_CHANNEL` are optional.
- **The page**: `/logstream`, under Records, `GET /api/logstream`
  (`logstream.read()`), four tabs: Crossings, Faults, Rows, Patterns. A read and
  nothing else. Colour marks an action that did not land and a fault at the
  level that calls a person; a research job opened is the accent, not green.
- **How the twins read it** (third pass, 10 Oct — Jason: "document the schema
  and how RT and NS will read from it"): `read_logstream`,
  `server/src/mcp/logstreamTools.ts`, read only, both connections, in North
  Star's and Research Twin's scope. No arguments: the rule in words, the
  summary, what holds now, the last 30 days of crossings with what was done,
  the faults nearest the line, adherence and the empty-read count. `signature`
  or `workflow`: that fault's incidents, each with how it closed. Budgeted to
  20,000 characters (40,000 at most), cut from the longest list and marked. It
  never returns the pay fields. Research Twin reads a fault's history before
  writing the finding on a job Logstream opened; North Star reads it for
  guidance. One `read` line per call on `engine_writes`.
- **Every agent reads Logstream and the engine's events** (fourth pass, 10 Oct
  — Jason's go-time notice: "finish the agent/twin consumption paths (Bays, NS,
  RT, Slack Genie) off engine.event.v1 and Logstream"). `read_logstream` is in
  Bays' scope too. `read_engine_events`, same file, read only, both
  connections, in all three agents' scope: counts by event type over a window
  (7 days by default, 30 at most) and the newest events (50, at most 200),
  narrowed by `event_type`, `subject_id`, `lane`. A detail past 600 characters
  is cut and marked; the answer is budgeted like `read_logstream`'s; an empty
  window says none was recorded, not that nothing happened. One `read` line per
  call on `engine_writes`. **Genie has a read-only token for these two tools and
  nothing else** (11 Oct, `READONLY_SECRETS_GENIE`, agent `genie` in `AGENT_KEYS`;
  `docs/contracts/genie-logstream-read.md` is Kaiqi's reference). Wiring the call
  inside Genie is his, and it is not done yet.
  **EG4N adds the doctrine reads to the same token** (14 Oct,
  LOOP-1791557096136-EG4N): `read_media_doctrine` and `read_publication_decision`,
  four tools in all, still read-only. Genie answers "are we ready?" and "can we say
  X?" for a claim (`doctrine_id` + `claim_id`) on surface `genie_ns` from those two
  reads in a fixed order: any failed or unparseable read, an unknown claim, a
  decision that is not `applicable` (missing, stale, contradicted), `needs_evidence`
  and `hold` are all "not ready"; only `allowed` and `applicable` lets it say the
  claim, in its `allowed_wording`. **`read_engine_events` is history, never
  authority**: it returns stored decision rows raw, so a row written against an
  older doctrine version still reads `allowed` there. Whether to hide those rows
  from it is an open decision (Destiny). `allowed_use.genie_ns` alone is never
  permission. Genie writes nothing and does not get `read_doctrine_gap_summary`.
  **The buyer flow and SOP reads are on the same token from 18 Oct** (Engine
  Surfaces Contract): `read_buyer_flow` and `read_sop`, six tools in all, still
  read-only, and `test:eg4n` pins the six.
  **`read_monitoring_twin` and `get_vfarm_gates` join it on 22 Oct** (Jason on the 22 Oct log):
  eight tools (eleven with `read_vfarm_history`, 24 Oct, `read_engine_strain` and `read_help_pages`, 27 Oct), still read-only, so Genie answers "is this rack live or simulated" from
  `evidence_status` and "is Pilot 1 ready" from the gate records. What Genie may and must not
  say on payments, rack evidence and Pilot 1 is `docs/contracts/genie-answer-contract.md`, also
  the SOP "SOP -- Genie Answer Contract: Payments, Rack Evidence and Pilot 1 Readiness".
  The answer table is in the contract; `npm run test:eg4n` pins the token and the
  resolver's answers against a local `_test` database.
- **Empty reads are counted, and nothing decides on them** (same day).
  `Bays — Daily Doc Rotator` posts one `empty_read_check` event per run to
  `/api/engine/events` (reads, empty, which channels; a clean run too, so a
  night with no event is never read as a night with none).
  `logstream.emptyReads()` sums them. This is the count Jason's 9 Oct rule asks
  for before GNER can graduate; the decision is for the re-tune. `evaluate()`
  does not read it.
- **Not built**: a person's review of a row (`evaluated_by`,
  `person_confirmed` stay empty).
- The Monitoring Twin's own 3-in-7 rule (above) is separate. `npm run
  test:logstream` pins the rule against history and the writer and trigger
  against a local database.

**Research signals: one job per signal, a daily budget, and triggers T4, T5, T6
and T8** (2026-10-11, Destiny — LOOP-1788310653393-Q9CR; the contract is
BP-CONTRACT-005-CLOSED_LOOP_V1, whose "NOT YET WIRED" guards and triggers this
builds, except T7). `server/src/researchSignals.ts`, migration 68,
`engine_research_signals`, one row per signal key.

- **`researchSignals.open()` is the one way an automatic research job is
  opened.** Logstream's trigger and the Monitoring Twin's recurrence rule call
  it too; never write an `rt-jobs` row for an automatic trigger any other way.
  Research Twin's own `queue_followup_research` is not behind it: that is the
  agent following up inside a run, not a trigger.
- **One job per signal.** The key is the fault signature (`fault:<workflow ::
  step>`, Logstream's own, so its trigger and T4 cannot open two jobs), a card
  and its state, a lane and its gap, or a red flag name. A signal whose job is
  still open adds one dated line to that job's Context. A capped or removed job
  is never reopened. A resolved one reopens only where the signal re-arms (a
  fault after 7 days, a red flag after 14), and "not yet" is told apart from
  "never" (`wait: true`), so a caller with its own row keeps waiting. Before
  opening, an open job already carrying the `Signal Key` is adopted, which is
  how a job whose own record was lost is never opened twice.
- **Five new automatic jobs a day (UTC), across the engine.** Over that the
  signal is `held_budget` and tried again every pass. **Backlog takes at most
  three of the five** (a card that has had missing research for weeks), so a
  new fault always has room; live signals are taken before backlog.
- **Nothing opens while the model credit is under $5 or cannot be read**
  (`held_credit`). The balance is `GET /credits` on OpenRouter with
  `OPENROUTER_API_KEY`, held for ten minutes. $15 is the eval runner's floor.
- **The triggers** (`detect()`, every five minutes):
  **T4** an incident whose handler set `research_needed`, or the same workflow
  and step ending `needs_human` at the repair bridge twice in 7 days (test,
  simulator and refused-ask left out, as Logstream leaves them out);
  **T5** a North Star answer with Architect Attention true or lane health
  Needs Intervention / Critical that ends its gaps with a line `Research Twin
  question: <question>`, and not one where North Star already asked Research
  Twin in that run (`Linked Twin Ask`). **North Star writes that line; code
  never decides what an outside-world question is**;
  **T6** a card at `needs_revision` or `pilot_failed`, and, once each, a card
  with `missing_research_count` above nought and no research job ever (the
  job carries the card id, so a finding still reaches back to the card);
  **T8** the same `Red Flag Name` on 3 or more logs in 14 days. That field is
  written by `Bays — Submit Actions` from 11 Oct 2026; older logs do not
  carry it, so the count starts then. Its answer can only become a pattern
  candidate, never a pay decision.
- **A waiting signal is tried again from what was stored** (a question does
  not stop being one because a week passed). A waiting card or red flag that
  stops holding is let go and says so, only on a pass where every source was
  read. A source that could not be read is one `research_signals_source_unread`
  event a day and is named on the page.
- **Not built**: T7 (vFarm anomalies; Jegan's contract), and T6's "high-intent
  front-door lead" (nobody has defined one).
- **Reads**: the Research signals tab on `/logstream` (`research_signals` on
  `GET /api/logstream`), `read_logstream`'s overview (`research_signals`),
  and `GET /api/engine/research-signals` (`x-dashboard-key`; waiting only, or
  `?all=1`), which Monday's `Research Queue — Weekly Digest` reads.
- **`run_research_signals`** (write connection, no agent's scope): the pass on
  demand. `dry_run` defaults to true and lists what each signal would get.
  `fixture` puts one marked test signal through the real guard; its job carries
  `Fixture: true` and is removed with `delete_record`. A waiting fixture is
  never opened by the clock.
- New fields on an automatic job: `Opened By Trigger` and `Signal Key`. Logstream
  crossings and Monitoring recurrences gain the states `held` and
  `not_reopened`. `npm run test:research-signals` pins all of it; every test
  that opens a research job starts `server/test/_credit.cjs` first.

**Incident -> pattern capture, the minimal SPEC-CORE.INCIDENTS-002** (2026-10-15,
Destiny — Jason in #bha-self-healing, 1792079140.605749: "capture + routing only",
no auto-promotion). `server/src/patternCapture.ts`, migration 79. The repair
bridge already traces every failure it handles against the build patterns on
record (`payload.trace.pattern_status` on the result it posts here); until this,
"No Build Pattern on record for this failure -- a candidate for a new one" died
as a line on a Slack card.

- **The incident record carries `pattern_refs` and `canonical_id`**, with
  `pattern_candidate_id` beside them, as columns on `engine_incidents`: the BHARAG
  ledger still refuses keys it does not know (SOP-ENGINE-CONTRACT-NOTE-001 s.5),
  so they live on this dashboard's copy and never in the blob. **`canonical_id`
  is the fault signature, `fault:<workflow> :: <failed step>`**, Logstream's and
  the research signals' own key, so one fault has one id however often it
  happens. Engine health's incident panel shows the pattern or the candidate.
- **`matched`** writes the bridge's pattern ids into `pattern_refs`.
  **`none_on_record`** in an engine lane (`LANE_TAGS`: Bays, North Star, Research
  Twin, Genie, vFarm monitoring, CST) writes **one Proposed pattern candidate per
  fault** (`Origin: incident`, `Fault Signature`, `Canonical ID`, `Error Class`,
  `Incident IDs`, `Execution IDs`, `Repair IDs`, `Occurrences`, `Last Seen`: new
  field names), owned by the lane owner (`LANE_OWNERS`) as Suggested Architect,
  on the Candidates tab beside every other candidate, plus one
  `pattern_candidate_captured` event. A repeat adds to that candidate, never a
  second; a declined one is not proposed again; once registered, its pattern id
  goes onto every incident it came from (`linkRegistered`, called from
  `candidateActions.register` before the hand-off delete) and onto every later
  repeat. Tests, the simulator and refused asks are left out by
  `logstream.excludedReason`, and **deliberate alarms** by `deliberateAlarm` (21 Oct 2026,
  LOOP-6E0K: `Raise If …`, `Stop On …` and anything in `Bays — Scheduled Run Watch`; 4 of the
  first 15 candidates were these and all were declined). `Assert …` steps still count: two of
  them led to the registered msg_blocks_too_long pattern. Capture only; Logstream, research
  signals and the scorecard still count the fault the alarm reported.
- **Nothing is promoted.** A candidate becomes a pattern only through the
  existing Register path, by a person: draft, review, register or decline.
- `engine_pattern_captures`, one row per fault, remembers what was decided,
  because a registered candidate is deleted from the list. Runs after every
  repair the bridge posts (never awaited, never able to fail that write) and as
  a ten-minute sweep, which is also the backfill; each repair is handled once.
  `npm run test:pattern-capture`.

**The Decision Watch Supervisor runs in shadow mode** (2 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796235110.417289, after DW-1795199802687-ISHV). `server/src/watchSupervisor.ts`, every 15 minutes, numbers in `RULE`. Session-log, CST and safety watches (Jason's own are not supervised). A watch's Codex record is the log whose review card is the watch's thread, else a named CODEX- id, else the owner's newest log with a work part, evidence stated, about the watch or its record; a mention is not proof, 29 Dec 2026. **would_close** only when that record has a proof type (`Proof Type Answer` naming test_forced or live_natural), every work part has evidence (not "none stated", not narrated with nothing linked, not "not committed"), and every named artefact resolves (GitHub commits and PRs, executions, audit lines, EV-, INC-, REP-); an artefact it cannot look up is `cannot_tell`. Otherwise `would_not_close` with exactly what is missing, posted once per new set of gaps in the watch thread as Genie (at most 12 a day; claimed before the post, given back if refused). The log's builder can reply there "proof type: live_natural, …" and it is written onto their own log (`Proof Type Answer`, `Proof Type Answered At`, `Proof Type Answer Link`), the way to set it after approval. They can also reply "evidence: <commit, PR, EV- or file link>", appended to their log as `Evidence Links` (a new field name); links the builder added cover the review's narrated or uncommitted parts only when every one resolves. A still-missing post goes only to a watch whose Codex record was found; the rest are shadow verdicts only. Former builders' watches are skipped, and safety means the words in `SAFETY`, not burn-in, an auth leak or an alert that fires. **It closes nothing** (`RULE.auto_close` false): a real close stays close_decision_watch by Destiny or Jason until `read_watch_supervisor`'s comparison of verdicts with real closes holds, and turning auto-close on is Jason's call. Events `watch_supervisor_shadow`, `watch_supervisor_still_missing`, `watch_supervisor_proof_type_set`. `read_watch_supervisor` (Bays' and so Genie's scope), `run_watch_supervisor` (no agent's scope, dry run by default). `npm run test:watch-supervisor`.

**Decision Watch** (2026-10-11, Destiny — LOOP-1791743584778-5YQA, backlog task
FJOO; Jason, #bha-coordination: "solved as infra, not as vibes"). The spec is
`docs/design/decision-watch-v0.md`. `server/src/decisionWatch.ts`, migration 73,
`engine_decision_watches`: one row per decision waiting on one named person,
with the thread and/or the loop or backlog task it lives in, the SOP and North
Star reference, and the wait. Its numbers are `RULE` there and nowhere else:
24 hours, 3 reminders, then one escalation to Jason and Destiny; 12 posts a day.

- **A sweep every five minutes.** The linked record closed closes the watch
  (`moved`); a real change to it (a hash of its fields, never `updated_at`,
  which every write sets) restarts the wait. The owner replying in the thread
  closes it (`answered`); anyone else replying restarts the wait; a bot post is
  never movement. Quiet past the wait posts one reminder as Bays in the thread,
  or by DM to the owner where there is no thread.
- **It never reminds on a thread it could not read.** The watch stays open with
  the reason and writes one `decision_watch_unread` event a day. A reminder the
  daily cap held back writes one `decision_watch_held` event a day.
- **The row is claimed before anything goes to Slack**, so the timer and a
  person, or two instances during a deploy, post one reminder and not two. A
  refused post gives the claim back and is retried.
- **The reminder is written in code from the watch's own fields**; the Bays
  agent is not run to compose it. Running the agent on a quiet watch is the
  next step and is not built.
- **Three ways in**: `open_decision_watch` (Bays, in a thread it is already in,
  or "Bays, watch this"), and the one standing rule, `autoCapital` (PX07): each
  open CAPITAL-lane loop or backlog task whose owner is one named person gets
  one watch, once, keyed `capital:<id>`. Bays never scans channels.
- **A watch is opened only on a thread that exists and can be read** (14 Oct
  2026, Destiny: DW-1791991788784-OSK0 was opened on a ts no message carried and
  duplicated DW-…-19QD). `checkThread` runs on every threaded open, dry runs
  included: a reply's ts becomes its thread's root, so the duplicate check
  matches; `thread_not_found`, `thread_not_readable` and `thread_check_failed`
  are refused. With no Slack token the ts is kept as given.
- **A channel Bays is in but the engine never set up is set up on the first
  watch** (15 Oct 2026, Jason's ask on the 13 Oct log). `server/src/channelRegister.ts`
  asks Slack whether Bays is a member, then calls n8n's `Bays — Channel Register`
  (d7Q7SKn0Q2CbAghj, `POST /webhook/channel-register`, `x-dashboard-key`), which
  hands `Bays — Message Capture` the same `channel_joined` event a join gives it:
  one setup path, never a copy. Counted only once the `channel_tracking` row reads
  back. #bha-pay-reviews, archived and test- or old- named channels are never set
  up. On an agent token a failure refuses with numbered steps; on the connector the
  watch opens anyway and `channel_setup` says what happened.
- **The destination guard applies**: the owner must have a Builder Profile or
  be an approver, and on an agent token the channel must be one the engine
  knows (`slackTools.destinationVerdict`). No approval card in v0: unknown is
  refused.
- **`update_decision_watch`** (Bays' scope; Jason, 11 Oct): adds to
  `sop_refs`, `ns_refs` and `next_step` on a watch still open, for an SOP
  written after the watch was. **Adding is the default** (14 Oct 2026, Destiny:
  a replace dropped Jason's three-point next step on DW-1791901078077-O0B8):
  `next_step` gains a dated "Update" line under the old text, the references a
  "; "; only `replace: true` (or `append: false`) or an empty string takes text
  away. `next_step` holds up to 3,000 characters. It also sets
  `close_on_reply`. Nothing else on a watch can be changed. Each change is a
  line in its history and one `decision_watch_updated` event with the old and
  new value.
- **Owner reads lead with the SOP score, lanes are counted, and a leaver's watches move** (28 Nov 2026, Destiny — Jason in C0ASMPYQLG3 1795642017.292079; SOP b2f660ab, "default owner reads show SOP classification"). `list_decision_watches` with `owner_user_id` answers `sop` first (total, open, breaking_sop, stale_open, follows_sop, needs_action), so "my watches" is never a bare open count. `classify_decision_watches` adds `lanes`: per lane group (Engine, vFarm, Media, CST, Capital) total, open, breaking and stale, with the tags inside; a watch's lane is its own, else its linked loop's or task's, and none or UNASSIGNED is `unrouted`, never guessed (`watchClassify.laneOf`, `LANE_GROUPS`). `reassign_decision_watches` (write connection, no agent's scope, Destiny or Jason, preview then confirm `REASSIGN <n>`) hands a leaver's open or SOP-breaking watches (`needsOwner`) to its lane owner, else Destiny (`heirFor`); compliant closed watches stay as history under the old owner. `decisionWatch.reassign` only moves a watch from someone in `FORMER_BUILDERS`, to an active person with a Builder Profile or an approver; an open one gets the full wait again; one history line and one `decision_watch_reassigned` event each. `npm run test:watch-classify`.
- **A behaviour watch gated on proof is closed only by whoever set the gate** (28 Nov 2026, Destiny — Jason's SOP 88f178e6, approved in C0ACC6D82AX 1794345263.016989 after QW8M was cancelled on its owner's word while Jason had set what it closed on). `proof_gate`, `proof_gate_by`, `proof_gate_at` on `engine_decision_watches` (migration 165, which gated DW-1795758745258-X3UK as Jason set it). `update_decision_watch` with `proof_gate` sets it, Destiny or Jason only; once set only that person may change or lift it, and `close` refuses everyone else, the owner and every agent included, `proof_gated` naming the SOP (`gateRefusal`, pure). A gated watch does not close with its linked record, and its `how_it_moves` says who closes it. `npm run test:watch-proof-gate`.
- **A watch's decision can be rewritten in place** (4 Dec 2026, Jason on PP66 / DW-1793423107291-J0LZ: a new branch of the same decision belongs in the watch that holds it, not only in next_step and never in a second watch). `update_decision_watch` with `decision`: Destiny or Jason only, a whole replacement (8 to 3,000 characters), owner and thread unchanged; a history line and `decision_watch_updated` carry both texts. `npm run test:decision-watch-decision`.
- **An escalated watch is closed by Destiny or Jason once they have ruled** (4 Dec 2026, Destiny: DW-1795199802687-ISHV was met after it escalated, Jason ruled it closed, and every close was refused `already_closed`). `closableFrom` (pure): an open watch closes as before; an escalated one only by Destiny or Jason, on the same proof, its history saying the close came after the escalation; anyone else is refused `escalated_needs_ruling`. Answered, moved and cancelled stay settled. The escalation and any penalty it caused stand. `npm run test:watch-proof-gate`.
- **A linked loop or task can come off a watch** (3 Nov 2026, Jason on DW-1793619895309-KUQN: it must not
  close with LOOP-1791317275796-MPMD, and no tool could say so; the one-watch-per-decision rule also refused a
  replacement). `update_decision_watch` with `unlink_record: true` clears the record, so it stops restarting the
  wait and stops closing the watch, and the watch closes on proof alone. Destiny or Jason only, because it
  removes a way a watch closes; refused `no_thread` on a watch with no thread, whose record is all it can read.
  A history line and one `decision_watch_updated` event. `npm run test:decision-watch-unlink`.
- **Slack alone never counts as proof, and the watch says where proof goes** (2 Dec 2026, Jason on DW-1795199802687-ISHV; SOP abc2b16d). `proofRecordOf` (pure) reads the record a watch's proof belongs on from the watch's own words: a CODEX- id, else a submission id, else its tracked loop or task; none named is null, never guessed. The reminder no longer says "post the link or result here": it says Slack alone does not count and names that record with its link. When the owner's own reply in the watch thread reads like proof (`looksLikeProof`: a proof type, commits, an evidence list, test output), Genie answers once in the thread (`proofPointerText`) that it goes on the record, the exact record and field, and to post the record's link back; the claim is a `decision_watch_proof_pointer` event keyed on the reply, given back if nothing posted. It restarts the wait like any reply and never closes the watch. Not in a DM channel. `npm run test:decision-watch-proof`.
- **A decision with more than one part is not closed by the first reply**
  (14 Oct 2026, Destiny; migration 75, `close_on_reply`, default true).
  `open_decision_watch` or `update_decision_watch` with `close_on_reply: false`
  makes the owner's reply restart the wait like anyone else's, with a history
  line; the watch closes on `close_decision_watch` once every part is answered,
  or when its linked record closes, and keeps reminding until then.
- **No reply closes a watch; a watch closes on proof** (26 Oct 2026, Destiny, after
  DW-1792763652540-L0KS closed on Jegan's reply promising tests nobody had run). Every reply, the
  owner's included, restarts the wait. A watch closes only (a) through `close_decision_watch` with
  `proof`: a link to where what was owed is shown done or where the owner, Destiny or Jason said to
  close it, or the id of the record that settles it (LOOP-…, TASK-…, the DW-… it was folded into;
  `dw.PROOF_RE`), refused `proof_required` otherwise, a promise or a timeline never being proof; or
  (b) when its linked loop or task closes. A snooze pauses it and never closes it. `close_on_reply`
  is kept as history and read by nothing (migration 96 sets it false everywhere); the 14 Oct and
  19 Oct bullets below are superseded. **`reopen_decision_watch`** (write connection, no agent's
  scope, Destiny or Jason) opens a watch closed too early: same id, reminders from nought, the wait
  from now, the old close kept in its history, one `decision_watch_reopened` event; refused where
  another watch on the same thread and person is open.
- **The reminder says what really closes the watch** (19 Oct 2026, LOOP-1792136810976-BBGL): a
  single-part watch says a reply closes it; a multi-part one (`close_on_reply` false) says a reply
  restarts the wait, that it closes once every part is answered or the tracked item closes, and that a
  watch waiting on a date can be snoozed until then. `test:decision-watch` pins both.
- **Every watch says what moves it, in words** (19 Oct 2026, Destiny). `show()` gives each watch
  `how_it_moves` (`movesText`): the thread it is on, that only messages there count, what an owner's
  reply does (closes it, or restarts the wait on a multi-part watch), the linked record, a snooze, and
  when the next reminder goes in Lagos and UTC. `list_decision_watches` tells Bays to quote it. On 18
  Oct Bays told Kaiqi a progress note in another thread would reset his watch, which it would not.
- **A watch can be snoozed until a date** (18 Oct 2026, Destiny; migration 82). Kaiqi asked
  not to be reminded while heads-down on 31 Oct, and with no pause Bays cancelled
  DW-1792249500281-8Y88 and opened DW-1792296192502-322O with a 7-day wait, which filed real
  work as cancelled and split its history. `snooze_decision_watch` (Bays' scope) and
  `decisionWatch.snooze` set `snoozed_until`, **at most 14 days ahead** (`RULE.max_snooze_days`),
  a date the person names (`YYYY-MM-DD` is 00:00 UTC that day; a time must carry its zone).
  The watch stays open: its thread is still read, a reply still counts, a linked record closing
  still moves it, and the sweep posts no reminder or escalation before the date; after it the
  full wait starts again (22 Oct 2026, below). `clear: true` ends one early. Owner, requester, Destiny or Jason
  only. **An owner message up to the snooze is not the answer** (`owner_seen_until`): the owner
  asking Bays "snooze this" in the thread would otherwise close the single-part watch it asked
  to pause. A snooze clears a cap-hold problem. Each change is a history line and one
  `decision_watch_snoozed` or `_unsnoozed` event. The page shows "snoozed until …".
- **Lifting a pause never reminds at once, and a person is nudged once per 12 hours** (22 Oct
  2026, Jason in #workflow-logs-destiny 1792680780.486439). Bays cleared a snooze on Kaiqi's
  DW-…-56PS and it fired at once, beside a new watch on the same ask in another thread. Now the
  wait counts from the later of the last movement and the snooze's end (`waitFrom`), so a snooze
  running out gives a full wait first, and clearing one sets `quiet_since` to now. Across all of
  one person's watches, at most one reminder per `RULE.owner_gap_hours` (12): a second due watch is
  held (`held_owner`) and goes on a later pass; escalations are not held. `open()` returns the
  owner's other open watches (`others`, `owner_other_open` on the tool) and the tool tells Bays to
  keep one watch when two are the same ask. `test:decision-watch` check 12e.
- **The reminder contract: one combined DM per person, sparse thread posts** (31 Oct 2026, Destiny —
  Jason in #workflow-logs-destiny 1793376980.352649, DW-1793377019281-VGKO; SOP 7947a581). With 94 open
  watches and one reminder per person per 12 hours, one watch got a nudge about every ten days.
  **The combined DM is the main reminder** (`digestSweep`, after every sweep): once per
  `RULE.digest_gap_hours` (12) per person, only to a person with at least one watch past its first wait,
  one DM as Bays listing every open watch they hold (ID, thread link, one line of what is owed from the
  newest line of `next_step`, else the ask), past-wait ones first and longest waiting first, snoozed ones
  marked, 25 named and the rest counted with a link to the page. The claim is a
  `decision_watch_digest_sent` event (dedupe key per person and 12-hour window) written before the DM; a
  DM Slack refuses deletes the claim, writes one `decision_watch_digest_failed` event a day and is tried
  on the next pass. Fixture watches are never listed. **The in-thread reminders stay as the audit trail,
  slower** (`RULE.thread_step_hours`, `stepWaitMinutes`): reminder 1 after the watch's own wait (24 hours
  by default), reminder 2 after 72 hours quiet, reminder 3 after 7 days quiet, never shorter than the own
  wait; the escalation still waits the own wait. Each post says it was picked under the 24-hour /
  72-hour / 7-day rule and that the full list comes by DM. Longest-waiting first, the 12-hour
  per-person limit on thread posts and the "held" note on the row are unchanged. `run_decision_watch`
  runs both passes; `digest_for` narrows the DM pass to one person (a dry run returns the DM's text as
  `preview`), and `digest_now` sends the requester's own list at once. `npm run test:decision-watch-digest`.
- Tools, write connection: `open_decision_watch`, `list_decision_watches`,
  `close_decision_watch` (Bays' scope) and `run_decision_watch` (a person;
  `dry_run` by default). `fixture: true` makes a marked test watch whose posts
  start "TEST." and which is kept off the page; refused on an agent token.
  Audited on `engine_mcp_writes` (kind `decision_watch`).
- The Bays page's fourth tab, Decision watch (`GET /api/bays/decision-watches`).
  A read. `npm run test:decision-watch`.

**Essence markers** (24 Oct 2026, Destiny — LOOP-1792428941802-0LEW; Jason in #bha-coordination
1792773102.009109: confirmation mandatory, private by default, founder markers through the same
pipeline, never pay). `server/src/essence.ts`, migration 93, `engine_essence_markers`, contract
`docs/contracts/essence-markers.md` (schema and the `read_essence` contract, for Jason to lock as
Canon). A marker is one line about how a person decides (`decision_rule`, `trade_off`,
`debugging_instinct`, `standard`, `voice`) with the exact sentence it came from. **No quote, no
marker**: a codex marker's quote must be in that log's `Transcript` word for word (case, curly quotes
and spacing aside) and the log must be the subject's; a founder marker's must be in a Slack message
Slack confirms the subject posted. **Only the subject decides** (confirm, reject, publish,
unpublish), never Destiny or Jason for them and never an agent token; the table's CHECK holds
`decided_by = subject_id`. Private by default; published only when confirmed. The same line from a new
source adds to `seen_in`, and a confirmed marker seen in 3 sources is `stable`. A rejected line is
never proposed again; 3 markers per source at most. One `essence_marker_*` event per change. Tools:
`read_essence` (read, both connections, returns confirmed and stable only, with the privacy rules;
**in no agent's scope until Canon**), `propose_essence_marker` and `decide_essence_marker` (write
connection, no agent's scope, audited kind `essence`). Not built: the Layer 2 field, the buttons, the
backfill and a published-only BHARAG doc. Never read by pay, Logstream or any score.
`npm run test:essence`.

**Engine strain, one read and what each audience is told** (27 Oct 2026, Destiny — Jason's 7RZT ask on the
25 Oct log, #workflow-logs-destiny 1792946030.895079). `server/src/engineStrain.ts`, read tool
`read_engine_strain` (both connections, in Genie's scope), `GET /api/engine-health/strain`, and the line under
Engine health's header. It reads three states that were each recorded and read by nothing outside the team:
OpenRouter credit refusals (`openrouter_credit_out`) and OpenRouter runs the recovery watcher holds now; answers
from the Anthropic backup (`ai_provider_fallback`, with `answer_check` from 27 Oct) and draft eval runs on the
backup or stopped for credit (`engine_draft_eval_runs.ran_on` and `fallback_reason`, migration 97, backfilled);
and parked logs voided (`layer0_log_voided`). **Strained** is something in the last hour or a hold now,
**recovering** is earlier in the window only, else **normal**. `assess` is pure and holds the audience lines:
the team gets the numbers; Genie, a pilot operator and an early buyer get the effect in plain words, never the
mechanics and never "down"; the pilot and buyer lines never change, because a person answers both. The Media
Twin line is a proposal and becomes a claim only through Hardik's doctrine feed. **No audience says nothing was lost** (4 Nov 2026, Jason on 3 Nov, #bha-media-twin 1793712008.785219): failed fallbacks are on record, so Genie's line says what the counts show and promises no uptime, and the Media Twin line holds the backup claim behind Jason's five conditions, with forced run 49651 labelled apart from natural run 60674. A voided log is housekeeping
and never moves the state; Codex's Needs input tab lists voided logs with who, why and what replaced them.
**The n8n backup's answer is checked** (same day): Mark Backup Answer in the three Agent Deliveries rejects a
reply that only talks about an error payload or a missing request, takes its text out of the item so it cannot
be posted, raises it, and writes `answer_check` on the event. `npm run test:engine-strain`.

**CST help pages: one link each, and a stage the agents can read** (27 Oct 2026, Destiny — Jason in
#bha-coordination 1792702326.928939: Destiny owns `cst-help-manuals`, and Hardik's Honest Gate check is mandatory
before anything lands there). `server/src/helpPages.ts`, migration 98, `engine_help_pages` (the text as it stands)
and `engine_help_page_history` (append-only). The Help pages tab on `/cs-twin` (`?tab=help`, one page at
`&page=<id>`, `GET /api/help-pages`) shows each page with its stage and its open gaps by owner. Three stages:
**draft**; **checked** (from 28 Nov 2026 Destiny's or Jason's own check, recorded as themselves with an optional link to their own Slack message, because Hardik has left; before that Hardik's), the pass bound to the sha256 of the text he checked, recorded only on his own Slack
message (Slack must confirm he posted it; the table's CHECK holds `checked_by` to his id); **in_corpus**, only from
checked, with the BHARAG doc id. **Any edit to a checked page's text puts it back to draft.** Tools:
`read_help_pages` (read, both connections, in Bays', North Star's, Research Twin's and Genie's scopes; each page
carries its stage, `customer_safe` true only at in_corpus, its link, and the rule that a draft is never quoted to
a customer), `write_help_page` and `set_help_page_stage` (write connection, no agent's scope, refused on any agent
token; Destiny or Jason write, Hardik may record his own check; audited kind `help_pages`). **The old CST never
reads these rows**: it answers from `cst-help-manuals` only, and nothing here writes to BHARAG. Migration 98 seeded
the three v0 drafts from the "CST Help Corpus v0" Claude Doc, with Jegan's gaps named. `npm run test:help-pages`.

**The voice agent reads them, gated by key** (30 Oct 2026, Destiny: the help pages are CST's knowledge base, kept
here, and the new voice agent is pointed at them rather than given copies). The ElevenLabs agent "BHA Customer
Service Twin" (`agent_5701m66tmyfseeyt84r3rcwrg3b7`, Jason's cloned voice, a draft with no phone number) has one
webhook tool, `lookup_help_pages`, calling `GET /api/public/cst-help` with `x-cst-help-key`. `server/src/cstHelp.ts`.
**Which key called decides what it sees, never the agent's instructions**: `CST_HELP_KEY` (live) returns only pages
at `in_corpus` whose text is the text Hardik checked, and with none it tells the agent to say so and offer a
person; `CST_HELP_PREVIEW_KEY` (testing) returns every page marked "approved" or "draft, not for customers", with
what is not written yet and who owes it. Going live is moving the tool from the preview key to the live key. No
default for either: unset is 503 naming the variable; a wrong key is 401. Every call is a `read` (or
`unauthorised`) line on `engine_writes`, kind `help_pages`. **A page with an open gap is held on the preview key**
(13 Nov 2026, Jason: rack care stays out of CST until Jegan's sources and deep-clean confirmation are logged): the
agent gets its title and who owes it under `held`, never its text. `npm run test:cst-help`.

**Farm status on the call line, read through Engine Health's own path** (3 Dec 2026, Destiny — D5,
LOOP-1790682740121-9YQU; Jason's rule in C0ASMPYQLG3 1796225708.845059, SOP 64a268b0). `server/src/cstFarmStatus.ts`,
`GET /api/public/cst-farm-status?caller_id=+E164` with `x-cst-farm-key`, for vFarm Assist's `get_farm_status`
webhook tool (it sends `{{system__caller_id}}`). It reads `monitoringTwin.monitoringData` and
`vfarmEvidence.evidenceStatus`, the data Engine Health and `read_monitoring_twin` read, never a separate path into
vFarm: bha_cst's own `POST /webhooks/elevenlabs/tools/farm-status` reads vFarm directly and is not the path Assist
uses. **Who hears a farm is decided by the key and the caller's number, never the agent**: `CST_FARM_STATUS_KEY`
(live) maps a caller only through their own record in the customer database signup writes, which does not exist
yet (A7LA, 1FU2, PV5C), so every live call answers `not_mapped` (`customer_database_not_live`) and the agent offers a
person; `liveMapping` is the one function to fill when it lands. `CST_FARM_STATUS_PREVIEW_KEY` (testing) maps only
the team's test lines in `CST_FARM_STATUS_TEST_CALLERS` (`+E164=farm ref, ...`) and says TEST MODE. A mapped caller
gets Jason's minimum rack profile field by field (rack id with cabinet id, location and timezone, health and last
seen, last completed cycle, open incidents), every field not held saying so (location and last cycle wait on
Jegan, DW-1796236287861-YVIB), and one sentence `say` built from the evidence state: live, degraded, silent,
absent or simulated, open issues counted and never named. A failed read or a farm not held reports nothing. No
default for either key (503 naming the variable; a wrong key is 401). Every call is a `read` line on
`engine_writes`, kind `cst_farm_status`, the number masked. **The live agent's main branch does not carry the
tool until A7LA, 1FU2 and PV5C are live and Jegan confirms the profile**; the tool is tested on a branch with no
live traffic. `npm run test:cst-farm-status`.

**A republished help page leaves no older copy** (21 Nov 2026, Destiny: Hardik's OT7N pass asked for proof the old wording is no longer served, and publish only ever added). After `publish_help_page` reads the new copy back and records it in_corpus, `helpPages.retireOldCopies` deletes every other document in cst-help-manuals whose metadata `page_id` is the page and reads each again; a copy counts as removed only when BHARAG no longer has it, and a workspace not read to the end is never a clean result. It never undoes the publish: what was not removed is on the answer and on one `help_page_old_copies_removed` event. `remove_old_copies: true` does only that for a page already in_corpus (refused `old_copies_remain`, naming what is left). `npm run test:help-old-copies`.

**The missing Codex log check** (2026-10-22, Destiny — DW-1792516757092-9EP8; Jason, 20 Oct: a
standing mechanism, not a reminder, after Kavin's 20 Oct log broke on submission and nothing said so).
`server/src/codexGap.ts`, a timer every hour, its numbers in `RULE` and nowhere else. A builder who
logged on 5 or more of the last 14 days, and whose newest submission (a builder-table row or a Layer 0
hold) is over 18 hours old (30 until 31 Oct 2026, Destiny: same-day catch), gets **one DM as Bays** and Destiny one line; measured in hours because the
builders are in four time zones. Jason is never flagged. **One note per gap**: the claim is a
`codex_log_gap_flagged` event keyed on the builder and their newest log, written before the DM; a DM
Slack refuses deletes the claim so the next pass retries, and a new log resets it.
`run_codex_gap_check` (write connection, no agent's scope, `dry_run` by default) runs it on demand.
It changes no log, loop or pay row. `npm run test:codex-gap`.

**Excused sessions: a builder's hard-block day** (28 Nov 2026, Destiny — Jason's SOP 8996e4da, approved in C0AFEAEHWR2 1795129017.299389). `server/src/excusedSessions.ts` (rules in `RULE`), migration 166, `engine_excused_sessions` (never deleted, a trigger refuses it). A builder who could not work at all because of a power outage, internet outage, blocked site access or medical emergency gets one session per UTC day of the block, each tied to one hard-block incident opened on the Bays lane (subsystem CODEX, workflow `Excused session: hard block`, which `logstream.excludedReason` leaves out of Logstream, the scorecard, pattern capture and research as `hard_block`), with at least one artefact (an https link or EV- id), drafted within 24 hours of the block ending. Weather alone never counts. `draft_excused_session` (write connection, Bays' and Genie's scopes, intent-checked) drafts and tells Destiny; `decide_excused_session` (write connection, no agent's scope, refused on any agent token) approves, declines or withdraws, Destiny primary or Jason, never the builder on their own day (a marked test excepted), and the table's CHECK holds it. Approved: it pays 0% and is never a work session (it is not a Codex log, so it never reaches pay), `codexGap` counts the gap from the end of the excused day so no missed-log DM, and with `suppress_penalty` a Decision Watch escalation that UTC day is not a penalty (`watchPenalty.judge` outcome `excused`), that day only. No past log is relabelled. More than 3 in 30 days is flagged on the row for Destiny's conversation; nothing happens from the count. The incident closes once none of its sessions waits. `read_excused_sessions` (both connections). **The first real case proves itself** (29 Nov 2026, Jason in the same thread: verify the gap starts at the end of the excused day and no reminder fires, then log it as a GENIE run): each hourly pass, a regular logger past the 18-hour line on their own newest log but held back only by an approved excused day (`codexGap.excusedHolds`, pure) gets one `codex_log_gap_excused` event (lane GENIE, `live_natural`, builder, EXS id, incident id, last log, where the gap now counts from, when the next reminder is due, and whether a reminder was sent for that gap). The first real one is posted once as Genie in Jason's thread (`REFERENCE_THREAD`, claim `codex_gap_excused:reference` written before the post, given back if Genie cannot post). A marked test session is never recorded or posted. `npm run test:excused-sessions`.

**The end of day report** (24 Nov 2026, Destiny — Jason's engine steward ask, DM D0AF0DG8ZPY 1795485261.087299: by end of day, what moved for Pilot 1, what is blocked and on whom, and tomorrow's 1 or 2 priorities per person). `server/src/eodReport.ts`, a 10-minute timer that acts from 17:00 New York (`RULE`), once per New York day: Genie posts one report in #bha-coordination (`EOD_REPORT_CHANNEL` overrides), **built from the records, never written by a model**. What moved: Codex logs submitted in the last 24 hours by person (rejected logs, reports and TEST sessions left out) and every loop or watch the change announcer recorded as changed or closed. What is blocked: `incomeBoard.blockers()` grouped by who each waits on (`blockerAlerts.byBlocker`), late first, and the gates while false. Tomorrow's priorities: `priorities()` (pure) over the Income Board's items, each person's open BLOCKS_PILOT_1 items, at most 2, slipped first, then soonest date, then In Progress before Open, then untouched longest; so a priority is changed by changing the board. One `eod_report_sent` event per New York day is claimed before the post and given back if Slack refuses; a refusal is said once that day in the engine alerts channel (`eod_report_refused`). `POST /api/engine/eod-report` (`x-dashboard-key`): dry_run (the default) returns the text and blocks, `force` posts before 17:00, still once a day, and `preview_channel` posts today's report as Genie to that channel (the sandbox) without claiming the day. **One post, in Block Kit** (29 Nov 2026, Destiny: the 28 Nov report came as three plain posts): a header, the readiness line, and each section a rich_text block of bulleted lists with items nested under their person or group, at most 10 closed or moved and 3 blocked loops a person shown, the rest linked; the text is only a short notification fallback (`fallbackText`), so Slack never splits it. On 24 Nov every undated Pilot 1 item on the board was given a two-week window, 8 Dec 2026 (Destiny), so the priorities have an order. `npm run test:eod-report`. **It also carries P1 coverage** (29 Dec 2026, BKZY's interim read): marked P1 loops with no milestone and no exemption by id as governance failures, P1 milestones overdue or due within 3 days with owner and linked watch, the text-only count, said even when clean and said as unreadable when the read fails; `list_milestones` `p1_coverage.text_only` now names the ids (32P5). It opens no watch: the daily sweep that does is still to build.

**Blocker alerts, Monday and Friday** (24 Nov 2026, Destiny — Jason in the Knowledge Capture thread, C0ASMPYQLG3 1795444582.859559: light him up when he is the blocker). `server/src/blockerAlerts.ts`, a 15-minute timer that acts on Mondays and Fridays from 14:00 UTC (`RULE`). Every person a blocked loop waits on (`incomeBoard.blockers()`, the Blockers tab's own read) is tagged once in #bha-coordination (`BLOCKER_ALERT_CHANNEL` overrides) by Genie (`postAsGenie`, guarded), with each loop by its last four, only the part of "Blocked By" that is theirs, the owner and the unblock date, and asked why it is held and when they can clear it. **Who is read from the loop, never guessed** (`whoPart`, pure): each ";" clause names whoever is before its colon; with no colon, the words before the first "(" or a bracket of names only; a vendor, a part, prose in a bracket or "none named" tags nobody, and nobody off Builder Profiles or on `FORMER_BUILDERS`. Jason is tagged like anyone else. One `blocker_alert_sent` event per person per UTC day is claimed before the post and given back if Slack refuses. For 4 days after, that person's own replies in the post's thread are appended to each loop's `decision_log` (once per reply, `blocker_reply_recorded`). It changes no status and closes nothing. `npm run test:blocker-alerts`.

**Loop and Decision Watch changes are announced in #bha-loop-updates** (`C0CJUTHBBH8` from 18 Nov 2026 afternoon, Destiny: so #bha-coordination stays clean; they went to #bha-coordination that morning, and those 22 were re-posted there without @channel and the originals deleted by `moveOldPosts`) (18 Nov 2026, Destiny — D7; Jason to Bays, 17 Nov: a post explaining each change and the why behind it, with encouragement to close; Destiny: one post, in #bha-coordination, so the whole team is briefed, not the owner's workflow log). `server/src/changeAnnounce.ts`, a sweep every 5 minutes, posting as Genie from 23 Nov 2026 (`genieSlack.postAsGenie`, guarded; where Genie cannot post, Bays posts it and the claim event records `posted_as` and `genie_error`) (`CHANGE_ANNOUNCE_CHANNEL` overrides the channel). A loop or watch that closed is a *Completion report*; one that moved (a status change, a new owner, a note or a next step added, a watch reopened) is a *Progress report* ending with a nudge toward closing. Each says what changed, why and where it stands. **The why is read, never written**: a close field on the loop, else the reason on the MCP write that made the change (`engine_mcp_writes`, where `archive_record` keeps it and who asked), else the note added, else "no reason recorded". Small edits post nothing (a reworded title or lane tag, a new loop, a reminder, a snooze), nor does a fixture watch or a loop titled TEST. Read from `engine_record_history` (loops) and the `decision_watch_updated`, `_closed` and `_reopened` events, so no write path changed. Each change is claimed by a `change_announced` event per history row or watch event before the post, and a post Slack refuses gives its claims back; a post Slack refuses is never silent (one `change_announce_refused` event and one line in the engine alerts channel as Bays, once an hour, 23 Nov 2026), changes are read once a minute old so one action is one post, more than 4 in a pass go out as combined posts of at most 20 changes each (`RULE.batch_size`; 23 Nov 2026: 80 in one post broke Slack's 50-block limit, `invalid_blocks`, and held every change behind it), closes first and @channel on the first only, and nothing from before the first pass (meta `change_announce.since`) is announced. **The post is Block Kit** (18 Nov 2026, Destiny): a Progress report / Completion report header, the record and title, Owner, Changed by, Where it stands, When (UTC) and Lane as fields, what changed as a rich text bullet list, the why as a quote, Next, and an Open the loop / Open the watch button; a combined post lists each change the same way. `npm run test:change-announce`.

**Held pay is offered for release when its evidence lands** (18 Nov 2026, Destiny — D7 part 2). `server/src/heldPayWatch.ts`, a sweep every 5 minutes. Each new piece of evidence a builder puts on record (a loop or Decision Watch change, read with `changeAnnounce.collect` under its own claims and since-key `held_pay_watch.since`, and every non-test `evidence_saved`) is checked against that builder's held pay (`payNote.held()`, part by part through `heldPay.itemFor`): Haiku is asked per part whether the evidence is the thing the part waits for, and only a met part at high confidence goes on. A match posts one card as Bays in #bha-pay-reviews (`payCard.PAY_CHANNEL`): builder, log, part, the share and its amount at the day rate on the log's date (`payCard.rateFor`), the evidence and the model's reason, with Release and Not yet (the approval card's two action ids, value `HPR-<claim id>`, dispatched in `/api/engine/approvals/decide`). **Nothing is paid without the click**: only Destiny or Jason (`payNote.DECIDERS`); Release calls `payNote.release` for that part's share with the evidence as the proof link, a refused release gives the click back and says why; Not yet changes nothing. One card per log and part (`held_pay_release_proposed`, claimed before the post, given back if Slack refuses); the card's evidence line leads with the note itself, so a long loop title never hides the proof; each piece of evidence is checked once (`held_pay_checked`), and a model that does not answer leaves it to be asked again. `npm run test:held-pay-watch`.

**`check_service_balances`, both balances read now** (2026-10-28, Destiny). `server/src/serviceBalances.ts`,
`server/src/mcp/balanceTools.ts`, read only, both connections, in Bays' scope, so "how much OpenRouter or
Twilio credit is left?" is answered in Slack from a live read. This server holds no OpenRouter or Twilio
credential for it: n8n's `Engine — Service Balances` (QZi2CUUzuc6namOd, folder Engine Self-Healing,
`POST /webhook/engine-service-balances`, `x-dashboard-key` checked by the inbound-key credential) reads
OpenRouter's `/credits` and Twilio's `Balance.json` on the CST account and answers `{checked_at, openrouter,
twilio}`; both reads are free. **The floors are the SOP Critical Service Credits and live in `FLOORS_USD`
only**: OpenRouter $5, Twilio $10. Each service is `ok`, `low` (under its floor) or `unreadable` with the
reason, never a guessed number; a balance in another currency is not judged. One `read` line per call on
`engine_writes`. It tops nothing up. The hourly alerts (`Engine — OpenRouter Credit Alert`, `Engine — Twilio
Credit Alert`) are separate. `npm run test:service-balances`.

**The Slack apps, read from Slack** (13 Nov 2026, Destiny — LOOP-1793822283669-V8QY: `/sample-command` answered
"app did not respond" in Kavin's log channel and nobody could say which app owned it). `server/src/slackApps.ts`,
migration 133, `engine_slack_apps`, the System Registry's **Slack apps** tab (`?tab=slack-apps`), `GET /api/slack-apps`
and `POST /api/slack-apps` (a fresh read), and `read_slack_apps` (read, both connections, in no agent's scope). **Read
only**: nothing here creates, changes or removes an app or a command; an app is changed in Slack. Which apps exist is
`users.list` with the Bays bot token (every app with a bot user); what each does is `apps.manifest.export` with an app
configuration token, which Slack answers only for an app Destiny collaborates on, so any other app is kept with Slack's
refusal in `read_error`. An app with no bot user is named by its id (`app_ids`) and then kept. **The configuration token
rotates**: `SLACK_CONFIG_REFRESH_TOKEN` (no default) seeds once, `tooling.tokens.rotate` is called under an advisory lock,
and the live pair is kept in `meta` `slack_config.tokens`; a new value on Render reseeds. Neither token is returned
anywhere. A manifest's URLs lose their query string and the whole manifest goes through `redactSecrets`. One row per app;
one not found again is marked gone, never deleted. `shared_commands` names a command two installed apps both claim. Read
once a day by the timer and at most once a minute on demand; each read is one `slack_apps_read` event. **The tab is in five groups** (`groupOf`, 13 Nov 2026, Destiny): BHA's apps (manifest read), the check-in apps,
custom apps someone on the team built that Destiny does not collaborate on, leftovers of deleted or rebuilt apps
(`app_not_found`), and third-party tools (`THIRD_PARTY_APPS`, by app id, because nothing Slack hands a bot tells a
marketplace app from a custom one; add a new one there).

**`update_slack_app`, a Slack app's setup changed from here** (15 Nov 2026, Destiny — the Genie rebuild, step 1: retire /askgenie and /askgenieprivately, and next its display, home tab, scopes and agent mode, with nobody clicking in Slack's settings). `server/src/slackAppUpdate.ts`, `server/src/mcp/slackAppUpdateTools.ts`, write connection only, in no agent's scope, refused on any agent token, Destiny or Jason, audited kind `slack_apps` with before and after. It never writes a manifest it was handed: it exports the app's live manifest with the configuration token `slackApps.ts` already rotates, applies only the listed kinds of change (`applyChanges`, pure: remove_commands, display, bot_display_name, home_tab, messages_tab, assistant, bot scopes and events, event and interactivity URLs, and from 21 Nov 2026 the Sign in with Slack redirect URLs, `redirect_urls_add` / `redirect_urls_remove`), has Slack validate it, and writes it only with confirm `UPDATE <app_id>`, then exports it again and compares every change (`read_back`). A scope change answers `reinstall_needed`, because Slack needs a person to approve the install; the app's picture has no API and stays manual. Only an app Destiny collaborates on can be read, so only those can be changed. `POST /api/engine/slack-app-update` (`x-dashboard-key`, `body_b64` accepted) is the same handler, for when the connector's tool list has not picked the tool up. `npm run test:slack-app-update`.

**The System Registry over MCP** (2026-10-30, Destiny: "when we're talking about new tools, we can
immediately tell it from Slack to register it in the dashboard"). `server/src/mcp/registryTools.ts`.
`read_registry` (read, both connections, Bays' scope) lists services, endpoints or workflows, searched by
words, with the spend figures. `write_registry` (write connection, Bays' scope, audited kind `registry`)
creates, updates, removes or restores one row of those three kinds through `registry.create`, `update` and
`setDeleted`, the page's own functions. Held on the server: `requester_user_id` must be Destiny, Jason or
someone with a Builder Profile; remove and restore are Destiny's or Jason's (a tool BHA stopped using is
`status: retired`, not removed); the credentials registry is refused (`not_served`); a field outside the
kind's spec is `unknown_field`; a name already held is `already_held`; and **any value shaped like a secret
is refused** (`secret_refused`, the BHARAG guard's shapes plus Stripe, ElevenLabs and Twilio keys), never
stored redacted. A cost nobody stated is left empty: spend is not tracked yet (the Mercury card feed is a
later step). `npm run test:registry-tools`. **People joined it on 13 Nov 2026** (Destiny): `write_registry` kind `people` updates or removes a Builders registry row, so a builder who leaves BHA comes off that list the same way (remove is Destiny's or Jason's, and keeps the row as history).

**The Sovereign Context Layer: true homes, one door, versioned records** (11 Nov 2026, Destiny — Jason's thread C0ASMPYQLG3 1794180025.573569; inventory EV-1794387100730-42S2). Four parts, one rule: one true home per kind of fact, every change through that home's own door, every copy labelled as a copy.
- **The true-home register** is registry kind `truth` (`registry_truth`, migration 130), the System Registry's True homes tab (`?tab=true-homes`): per kind of fact its home (dashboard, bharag, vfarm, n8n, slack), relation (`true home`, `copy`, `read live`), store, the door it is written through, writers, views and owner. Seeded once from the inventory (`registrySeed.TRUTH`), edited on the page or with `write_registry` kind `truth`. **`read_true_home`** (read, both connections, in every agent's scope) answers one question from it and carries the rule; a fact with no row says so and tells the agent not to guess.
- **Every engine record keeps its earlier versions**: a trigger (`engine_keep_history`, migration 130) on the record tables writes the row's `fields` as they stood to `engine_record_history` on every change and on a delete, with the fields that changed. A trigger, so no door can skip it; an unchanged write keeps nothing. **`read_record_history`** (read, both connections, every agent's scope) returns them newest first by row id or natural id. History begins 11 Nov 2026.
- **A copy says it is a copy**: an MCP answer from `read_self_healing`, `read_logstream`, `read_monitoring_twin`, `read_vfarm_history` or `get_vfarm_gates` carries `copy_of` (`trueHomeTools.COPY_TOOLS`): the original (BHARAG's incident ledger, vFarm), when the dashboard last copied it, and that the original wins.
- **The dashboard writes BHARAG, not only checks**: `POST /api/engine/bharag-write` (`x-dashboard-key`, `body_b64` accepted) runs the write guard and ingests with the workspace key the dashboard holds (`bharag.INGEST_KEY_VARS`), answering `stored` true only with BHARAG's id. Until it, n8n asked `/api/engine/bharag-guard` and then wrote on its own key. `north_star` (`BHARAG_NORTH_STAR_KEY`) and `channel_archives` (`BHARAG_CHANNEL_ARCHIVES_KEY`) answer `not_configured` until those keys are set on Render; the workflows writing them stay on the guard-then-write path until then.
- **Agents' memory is a scratchpad**: their n8n memory is never a true home; an agent does not act on memory alone and cites a record id from its true home.

**Genie's controls: channels, memory, limits and recurring tasks** (16 Nov 2026, Destiny — the Claude and ChatGPT Slack features). **A task is stopped in plain words** (18 Nov 2026, Destiny): `cancel_task` with no id finds the task from `thread_ts` (a task's own post, by the ts on its `genie_task_ran` event), else the asker's only active task in the channel, and answers `which_task` with the candidates when there are two or more, never a guess. `server/src/genieControl.ts`, migration 139, one route `POST /api/engine/genie-control` (`x-dashboard-key`, an `op`), the Genie page's Controls tab (`GET /api/genie/controls`). `engine_genie_channels`: whether Genie follows a channel, whether it speaks up there unasked (proactive implies followed), the channel's daily ask limit and its memory (notes people asked Genie to remember there, read only in that channel). `engine_genie_usage`: one counter per channel per UTC day; Genie asks before every run and does not run past the limit. `engine_genie_tasks`: recurring asks; `due_tasks` claims the due ones and moves each to its next run in one transaction (`FOR UPDATE SKIP LOCKED`), so a task never runs twice. Following, speaking up and limits are Destiny's or Jason's; anyone adds a note or a task, and removes their own. Every change and run is one engine event (lane GENIE), which is the admin log on the page. **Op `people`** (16 Nov 2026) returns each Builder Profile's Slack id, name and pronouns and nothing else; Genie adds it to every ask so it never guesses a pronoun. **From 21 Nov 2026 it also says `active`** (false for `FORMER_BUILDERS`): Genie treats a Slack asker with an active profile as staff, because its own `developer_map` held Hardik under an old Slack id and had no row for Kavin, so both were answered as guests with no tools.

**Genie's direct tools wait on a person** (17 Nov 2026, Destiny — Genie rebuild step 6.1). `server/src/genieApprovals.ts`, migration 140, `engine_genie_approvals`, ops `approval_request`, `approval_card`, `approval_decide`, `approval_finish` and `approval_expire` on `POST /api/engine/genie-control`. Genie reaches GitHub, Render, n8n, Supabase, Twilio and ElevenLabs through their own MCP servers; a tool that only reads runs at once, and one that can change something is stored here, an Approve / Deny card goes in the asker's thread, and Genie makes the call only once Destiny (U0AEW3TBYH1) or Jason (U0A9V97949F) approves (held here and by the table's CHECK). One row per request; the same call still pending is the same request (unique index on its digest). The claim is one UPDATE … WHERE status = 'pending'; a click by anyone else is kept in `attempts` and changes nothing; 24 hours unanswered is expired and never run. Stripe is read only and never reaches this table: Genie registers no change-making Stripe tool. Each step is one `genie_approval_*` event (lane GENIE), shown with the Controls tab's actions. **Genie reads those services through their own servers only** (17 Nov 2026, Destiny): `read_github`, `read_render`, `read_twilio`, `read_elevenlabs` and `read_stripe` are off Genie's token (`READONLY_SECRETS_GENIE`) and out of Genie's code, and a low-confidence Genie answer is no longer handed to Research Twin (`GENIE_RT_QUALITY_HOP=true` on Genie turns it back on) while Destiny decides how the two should talk.

**A Genie proposal's words can be edited before it is approved** (5 Dec 2026, Destiny — D5; Jason in C0ASMPYQLG3 1796385562.991359). Genie's Slack approval card has an Edit and approve button: a pop-up shows each text field of the proposed call (`genieApprovals.editableFields`, pure: string values to depth 3; ids, keys, times, channel, thread, the ask and switches are never offered), Destiny or Jason change the words, and submitting stores the edit and approves. `genieApprovals.edit` (genie-control op `approval_edit`) is Destiny or Jason only, pending and unexpired only, refuses a path that is not an offered field, an emptied field or text over 20,000 characters (`applyEdits`, pure), keeps the call as Genie proposed it once in `args_original`, appends each change (path, before, after, who, when) to `edits` (migration 194), refreshes a protected record's preview, and writes one `genie_approval_edited` event; the decided event says `edited`. A protected record's pop-up also asks the reason (`approval_get` returns `requires_why`). Genie's side is `src/integrations/approvalEdit.ts` (pop-up `genie_approval_edit_submit`, button `genie_approval_edit`); it posts who edited which fields in the card's thread, and a refused edit approves nothing. Approve runs the stored, edited call. An edited call approved by Destiny or Jason is the intent itself, so the intent check is not run on that exact call within the hour (`approvedEditedCall`, in `mcp/index.ts`). Slack only: the chat app has no edit. `npm run test:genie-approval-edit`.

**In the chat app the asker approves their own change** (21 Nov 2026, Destiny: a builder working in genie.bhanetwork.org should not wait on Destiny or Jason in Slack). `genieApprovals.request` takes `surface: 'chat'` (migration 147, column `surface`): no card is posted, the request is stored with `channel_id` 'chat' and the conversation id as its thread, and the person who asked decides it in the app. `mayDecide` (pure) is the rule: Destiny or Jason decide any request; a chat request is also decided by its own requester while `isActiveBuilder` holds (a Builder Profile, not on `FORMER_BUILDERS`), checked when the request is stored (`not_permitted`, nothing held) and again when it is decided. Nobody decides another person's request, and the same call asked by two people in the app is two requests. A request from Slack is unchanged: only Destiny or Jason. The table's CHECK is now `decided_by` Destiny, Jason, or the requester of a chat request. Genie sends `surface: 'chat'` only for a person signed in with Slack, never for a system holding the inbound key. The decided event carries `surface` and `self_approved`. `npm run test:build-trail`.

**The change record: who changed what, which run, and who approved it** (25 Nov 2026, Destiny — PT9J / LOOP-1791317275796-MPMD Part A; Jason's six change fields and two approver fields; Jegan's PT9J doc, C0AFPJ5S1C1 1793600785.765079). `server/src/changeContext.ts`, `server/src/changeRecord.ts`, migration 158. **Every door sets who and which run**: an MCP tool call (actor the requester, else the agent, else the connector; run `mcp-<uuid>`; via `mcp:<tool>`; handler the agent), an engine route (actor `x-bha-actor` or `n8n`; run `n8n:<id>` from `x-n8n-execution-id` or `x-bha-run-id`, else the request's own id; handler n8n), a page route (actor `page`, or `page:<who>` under the admin login), an approved card's action (actor the asker, run `approval:<APR-…>`, handler the agent) and a timer tick (`timer:<name>`, run `tick-<uuid>`, set by `timers.beat`). It rides in an AsyncLocalStorage context, and `pg.ts` writes it into the transaction as `bha.actor`, `bha.run_id`, `bha.via` and `bha.handler` (a plain `query()` write to a tracked table is wrapped in a transaction for this; `changeContext.TRACKED_TABLES`, nothing else pays the round trip). `events` (the status ledger) and `engine_record_history` take them as column defaults, so no write path changed, and the history now keeps `after_values` (the new value of each changed field). **A change with no context records nulls, never a guess**; who made a change is recorded from 25 Nov 2026 in the version history, and from 25 Dec 2026 in the status ledger too (until then `store.db()` wrote it on the bare pool, past `pg.query`, so its rows carry nobody; they are left as they are, and the version history holds who). **The read** (`changeRecord.read`): one row per state change from the status ledger (loops, Codex, patterns, commercial, North Star and Research Twin asks, research jobs, client questions), incidents opened and closed, and approval cards decided, each with `from_state`, `to_state`, `run_id`, `incident_id`, `lane_id`, `handler_id`, `actor`, `via`, `approver_id`, `approved_at`. **The approver is only a named person who decided**: the pay decision on a Codex log, or the person who approved an approval card; a machine never is, a change approved by its own maker reads `self`, anything else `not_approved`. Loop closes by a lane owner have no approve step yet and read not_approved. `read_change_record` (both connections, in Bays', North Star's, Research Twin's and Genie's scopes; the n8n allow-lists of the first three are not updated yet), `GET /api/engine/change-record` (`x-dashboard-key`) and the Logstream page's Change record tab (`GET /api/change-record`). **vFarm's own incidents are a fifth Engine health lane** (`vfarm`, `BHARAG_VFARM_INCIDENTS`, read only). **It is read by `engine=VFARM`, not by source** (30 Nov 2026): vFarm's incidents come from several sources (`vfarm.alerts`, `vfarm.host_disk`, `vfarm-controller`, `vfarm-ops`, `cst`) and none is `vfarm`, so a `source=vfarm` read answered nothing (`bharag.laneFilter`). Its incidents are shown under the lane they were read under, not their source (`mapIncident` prefers `engine_incidents.lane_id`). Read only is enforced in `bharag.ts` (`isReadOnlyLane`): open, retrying and close refuse it before any call, and a close from the page is skipped with a reason. `npm run test:vfarm-lane`: before this the dashboard held no INC-VFARM incident, which is why Logstream showed none (Jegan's note A); unread until Jegan's key is set, and the tab says so. `npm run test:change-record`.

**The Production-Income Board, `BOARD_PROD_INCOME_VFARM_CST`** (20 Nov 2026, Destiny — Jason in #bha-coordination 1795202126.334919: "a single, named board" that answers whether BHA is ready for the first paid Stage 1 greens vFarm pilot with CST and the Monitoring Twin, and if not, what blocks it by id, lane, owner and date; Jason uses it for what gets worked on and who gets paid). `server/src/incomeBoard.ts`, migration 146, `engine_income_board_items`, the page `/income-board` (`GET /api/income-board`), and its true-home row in the registry. **Ready is Yes only when** a real (non-fixture) Stage 1 record has passed, the charge gate allows live charging (`chargeGate.status().can_charge_live`), at least one item is held and every item on the board is closed; nothing held is No, and an item or gate that cannot be read counts as open. Items are loops and Decision Watches, put on or taken off only by Destiny or Jason with a reason (`set_income_board_item`, write connection, Genie's scope, intent-checked, audited kind `income_board`); a removal is dated and signed, never deleted. Each item's status, lane, owner and target date are read from its own record at read time; a target date is the item's own, else the loop's Due Date, else "not set". The CST summary counts open CST-lane loops, moving against stalled (`STALLED_DAYS`, 7 days without a change) and open CST watches. `read_income_board` (both connections) is in Bays', North Star's and Genie's scopes. Migration 146 seeded eleven open loops (Stage 1 gate and hardware proof, the Stage 1 contract and first record, the Monitoring Twin stress test and rack watch, five CST loops) for Destiny and Jason to keep or take off.

**The Decision Watch pay penalty** (23 Nov 2026, Destiny — LOOP-1795365194865-CV3L; Jason approved the rule word for word in DM D0AF0DG8ZPY 1795018876.890439 and set a 30-day push). `server/src/watchPenalty.ts`, migration 155, `engine_watch_penalties`. **Scope**: a watch whose own lane, else its linked loop's, is in `RULE.lanes`: VFARM, KIOSK and CST only (narrowed 25 Nov 2026, Jason in C0ASMPYQLG3 1793891836.825299, SOP a4ed8707; it was CST, KIOSK, VFARM_HARDWARE, VFARM, CAPITAL and the engine lanes, and any widening needs Jason's separate explicit approval); a watch with no lane is outside it and counted as such. **Trigger**, judged by a 10-minute sweep on each `decision_watch_escalated` event after the switch: the owner's own messages in the thread up to the escalation hold no clean response (`silence`: evidence, a link or record id, or a blocker with a new date not yet passed; a blocker whose date cannot be read counts as clean; a passed date with no later word is a new miss from the end of that date), and the owner submitted at least one log (`engine_codex_submissions`, not rejected, not a report) in the silent stretch. Then one pending penalty: 10%, 25%, then 50% of a day (`levelFor`, reset after 30 days with none), one line in the watch's thread as Genie, a history line and a `watch_penalty_checked` event (every outcome gets one: before_switch_on, out_of_scope, clean_response, no_logs, penalty). **Applied by the engine, never by hand**: `payNote.set`, on a log's first decision, takes the oldest pending penalty its builder had before the log was submitted off the credited share first, then the held share (`takeOff`), tag WATCH_PENALTY when there was none, `watch_penalty` on the pay note, one `watch_penalty_applied` event; an extra log of the day is skipped. `paySuggest.annotate` names it first among the card's flags (`cardFlag`: "Watch penalty: DW-… 10%"). **Overrides need a written reason** (8 characters or more): `penalty_override_reason` on the pay note, or `override_watch_penalty`; the table's CHECK holds the reason and Destiny or Jason. **Warnings**: every reminder of an in-scope watch, its escalation and the combined DM say so (`warningFor`), only while the rule is on, and from 3 Dec 2026 one note is posted in the watch's thread (or its owner's DM) the moment an in-scope watch is opened (`openWarningText`, `decision_watch_penalty_warned`), never able to undo the open. **Off until the announcement**: `switch_watch_penalty` (write connection, no agent's scope) stores `meta` `watch_penalty.enabled_at`; only escalations after it count, nothing backwards. **The announcement is on record before the rule is policy** (2 Dec 2026, Jason in the same thread; SOP e2b7864b): `switch_watch_penalty` with `announcement_link` (the Slack link of the single public announcement) records it in `meta` `watch_penalty.announcement`, dated from the link, and writes one `watch_penalty_announced` event naming every penalty applied before it (`auditOf`, pure); the read carries `announcement`, `policy_complete`, `audit` (the note, the date of full effect, the pre-announcement penalties) and `pre_announcement` on each penalty; the switch cannot be turned on without an announcement on record (`announcement_required`). Jason ruled option (a): the 26 Nov 10% (WP-1795625573785-0O3L) and 2 Dec 25% (WP-1796167691789-37U8) penalties on Kavin's KIOSK watches stand as pre-announcement applications. `read_watch_penalties` (both connections, Genie's scope), `GET /api/watch-penalties` and Logstream's Watch penalties tab list the watches in penalty and every in-scope watch grouped for Jason's push (`pushGroup`). `npm run test:watch-penalty`.

**The two gates carry an owner and a date** (26 Nov 2026, Destiny; Jason in C0ASMPYQLG3 1795696380.626199: a gate with no owner and no date is a fault). Whether STAGE1_PASSED and CHARGE_GATE_OPEN are true is still read from the records only; their owner (a Slack id) and target date are set by Destiny or Jason through `set_income_board_item` (action update, record_id the gate), kept in `engine_income_board_gate_sets` (migration 161, append-only, newest row wins, the reason kept, a moved date never written over). Gates count in the owner views, and `why` says the open blockers in all as items plus gates, so the count never reads as disagreeing with the blocking list.

**Income Board v2: Jason's seven sections, impact labels, dates, owner views and the two gate fields** (23 Nov 2026, Destiny — Jason in DM D0AF0DG8ZPY 1795035372.309459, LOOP-1795365197978-N3E5; migration 154). Every board item carries `section` (one of `SECTIONS`: CST Gate A, Rover, Incident spine, Config + cabinet, Alerts + monitoring, CST + vFarm integration, Slack pilot + intake) and `impact` (`BLOCKS_PILOT_1` or `QUALITY_OF_LIFE`; none counts as blocking). Its date is the board's `target_date`, else the loop's own Due Date; an open item with none is `date_to_set`, one past it `slipped` with the days. **Ready is Yes only when `STAGE1_PASSED` and `CHARGE_GATE_OPEN` are both true and every BLOCKS_PILOT_1 item is closed**; quality-of-life items never hold it at No. Both fields are read, never set: `STAGE1_PASSED` needs a real (non-fixture) passed Stage 1 record whose `loop_ref` names PKU3 and no other (`server/src/stage1Run.ts`; Jason, 24 Dec 2026, C0ASMPYQLG3 1798140618.240659: Stage 1 is single-sourced from PKU3, the 28-day run with day 0 on 28 Dec; records on L4WA (WC6T) and H9KF are history that never counts, and the media claim checks read the same rule); `CHARGE_GATE_OPEN` needs `chargeGate.status().can_charge_live` and one live, recorded `checkout.session.completed` above the $1 team tests (`TEAM_TEST_CENTS`). `read()` adds `fields`, `sections` (ids done and remaining), `owner_views` (Ahad, Jegan, Kavin, Hardik and Destiny, Jason: what each owes that blocks Pilot 1, soonest first) and `this_week` (moved, slipped, date_to_set, stalled CST loops); the page's Board tab shows the sections with an owner filter (`?owner=`). `set_income_board_item` takes `update` with `section`, `impact` and `target_date`. Migration 154 placed the eleven items and added four for the empty sections (MGKV rover by Sat 28 Nov, HM0O incident spine, U902 intake, 53O8 monitoring); G718 is QUALITY_OF_LIFE because Jason gated it behind KMG9. `npm run test:income-board-v2`.

**The blocked list is a summary by design, never a cut read** (26 Nov 2026, Destiny — Jason asked to stop Genie's "read cutting", C0ASMPYQLG3 1795696380.626199). `read_income_board`'s `blocked_loops` carries `complete` and a note saying how many of how many are shown and that the evening report and the Monday and Friday blocker tags are built on the dashboard from the full list (`eodReport.ts`, `blockerAlerts.ts` call `incomeBoard.blockers()` directly). `blocked_owner` (a name or Slack id, `incomeBoard.ownerBlockers`) returns one person's blocked loops whole. **The whole answer fits Genie's 40,000-character read**: `compactForAgent` keeps every id, owner, status and date and shortens the rest (37,542 characters on 26 Nov, was 101,000); `detail: true` returns every field. `npm run test:knowledge-capture`.

**Knowledge capture on the Income Board** (23 Nov 2026, Destiny — D4: Hardik's CAD, Golden Lane and subscription backend, Ahad's CST, vFarm identity and database, and Jegan's and Destiny's own). `server/src/knowledgeCapture.ts`, migration 150, `engine_knowledge_capture`, the Income Board's third tab (`?tab=knowledge`, `GET /api/income-board/knowledge`). One row per piece of knowledge only one person holds that the paid pilot needs written down: holder, area, the piece, where it lives (repos, files, Codex entries, watches, loops, docs, SOPs), mark `BLOCKS_PILOT_1` or `KNOWLEDGE_CAPTURE_REQUIRED`, who picks it up, handover date and status. **Captured needs proof** (an EV- document held and not a test, a BHARAG SOP id, or an https link; the table's CHECK holds a proof on every captured row). A row drafted from the records carries `to_confirm` naming who must confirm it. Written only by Destiny or Jason: `set_knowledge_capture` (write connection, no agent's scope, audited kind `income_board`) or the tab's edit window behind the admin login; every change is one `knowledge_capture_changed` event with before and after, and a row taken off is kept, dated and signed. **`read_income_board` carries it as `knowledge_capture`, and its `blocked_loops` is now short by default** (`shortBlockers`: the counts, then the 25 that matter, late first, then those that stop the paid pilot; `full: true` for every one): 97 blocked loops had made the read about 229,000 characters and Genie's read was cut to 1,000. Migration 151 seeded the first 17 rows (Hardik, Ahad, Jegan, Destiny), drafted from their open loops and repos, each to confirm with its holder, with no pickup or date set. `npm run test:knowledge-capture`.

**Genie takes Bays' last three conversational jobs** (20 Nov 2026, Destiny — Genie rebuild step 13: Genie is the agent people tag). `read_doc` (read, both connections) and `edit_doc` (write connection; replacements by Docs' own replaceAllText and an append, a find that matched nothing is `not_found`, never read as done) in `server/src/mcp/docTools.ts`, on this server's own Google credential (`google.readDoc`, `google.editDoc`). `post_channel_message` is in Genie's scope and **posts as Genie on Genie's token** (`postPartsAsGenie`, through Genie's `POST /api/genie/post-card` with `guarded: true`, which lets that route post to any channel, DM or user id once the destination guard here has passed); on Bays' token it still posts as Bays. The three are in Genie's scope only, and `edit_doc` and `post_channel_message` are intent-checked (`intentCheck.CHECKED`). North Star and Research Twin hand-offs were already Genie's (its own NorthStarHop and ResearchTwinHop). **Genie answers itself and hands an ask to a twin only when asked for that twin by name** (20 Nov 2026, Destiny: almost every ask was going to North Star on words like "priority" or "strategy"), so Genie's scope carries `rank_lanes`, `lane_health` and `get_priority_evidence`, the reads North Star ranks from.

**A tag on Bays is handed to Genie** (23 Nov 2026, Destiny: "let's have bays redirect whatever is asked to genie"; Slack has no setting that stops a bot being tagged). `POST /api/engine/genie-handoff` (`x-dashboard-key`, `body_b64` accepted) runs `ask_genie`'s own handler as Bays, with the @Bays mention taken out of the question; n8n's `Bays — Front Door` calls it for a tag in a channel and Genie answers in that thread. A DM to Bays, or a hand-off that fails (`handed_over: false`, `raise: true`), still gets the fixed "tag @Genie" pointer, and the failure is raised.

**Bays hands Genie its questions** (19 Nov 2026, Destiny — Genie rebuild step 10.1). `ask_genie` (`server/src/mcp/genieAskTools.ts`, write connection, in Bays' scope): a question Bays was asked in a Slack thread that is Genie's (GitHub, Render, building or fixing an n8n workflow, deep reasoning, a log or code review) goes to Genie's `POST /api/genie/engine-ask` with `DASHBOARD_INBOUND_KEY` (Genie reads it as `ENGINE_DASHBOARD_KEY`, the key its post-card route already checks, so no new secret). Genie answers in that same thread as if tagged there (`askFromEngine`), records the ask with source `bays`, and never hands it back to Bays. Only a channel thread (C… or G…) the engine knows (`destinationVerdict`) and an asker with a Builder Profile or an approver; a run that fails posts in the thread and is raised in #bha-pipeline-errors. Accepted is handed over, never answered. Audited kind `genie`, one `genie_handoff_requested` event (lane GENIE) per hand-off. **`deep: true`** (19 Nov 2026, step 10.4) marks a second opinion, a high-stakes or architectural question, or a log or code review: Genie runs that whole ask on `ANTHROPIC_DEEP_MODEL` (claude-opus-5-5 by default) on its Anthropic endpoint, and every other ask stays on its everyday model. It replaces Bays' Deep_Think workflow (`RQ9WLeWRRtxk4GMn`). `npm run test:ask-genie`.

**Architecture over labor: the build trail, the reuse check, pattern trust and loops that do not converge** (19 Nov 2026, Destiny — Genie rebuild 10.9 to 10.12, design note "Architecture over labor", Jason's go; loop LOOP-1794927443021-QA4U). Migration 144.
- **The build trail (10.9)**, `genieApprovals.ts`: every Genie change request is plan, decision, built, rating. The plan is written when Genie holds the call (`goal`, the ask in the thread; `change`, the call in words; the reuse check on both), shown on the card above the buttons. With a match the card offers Approve as new (`go_ahead`), Approve, extends a match (`extend`) and Use what exists (`reuse`, a deny that runs nothing). Built is what the call did. The asker (or Destiny or Jason) rates it once in the thread: useful, partly, or not useful (wrong, outdated, or shown for the wrong ask); 48 hours with none is `not_rated`, never assumed useful. A dashboard sweep every 15 minutes expires undecided requests and marks unrated builds (`startSweeping`; nothing called `expire()` on a timer before). Ops `build_rate`, `build_rate_card`; events `genie_build_planned`, `_built`, `_rated`; the Genie page's Builds tab (`GET /api/genie/builds`).
- **The reuse check (10.10)**, `reuseCheck.ts`, cheapest first: ids the work names (LOOP-, BP-, CAND-, TASK-, CODEX-); word overlap (`writeGuards.compare`, either direction, score 0.5 with 4 shared words or 0.7) against patterns not retired, open candidates, open loops and the backlog; only then approved Codex logs of the last 90 days. It answers matches and three choices and never blocks. A check that throws answers `ran: false` with the reason. It runs inside Genie before a build (on the approval request) and on every submitted log (`engineWrite.reuseOnSubmission`, once, on the write that first carries the description or summary, a report or a decided log left alone), stored as `Reuse Check` (a new field name, JSON) and shown on Jason's card after the code review by `Add Same-Day Banner`. **It never changes pay.** `POST /api/engine/reuse-check` (`x-dashboard-key`) and genie-control op `reuse_check` are the same function.
- **Pattern trust (10.11)**, `patternTrust.ts`, `engine_pattern_trust`, append-only: `shown` each time the reuse check offers a pattern; `up` on reuse or extend and on a useful rating of a build that extended it; `down` with a reason on go ahead while it matched (`overridden`), a not-useful rating, or an incident on the workflow a Genie n8n build changed within 14 days (matched by name through `engine_execution_runs`, an hourly sweep). A `misrouted` down is a routing fault and never counts against the pattern. Score is ups minus downs over 90 days; no use is unscored. Demotion (Genie's own improvements, request 472eca7d): 5 pattern downs in 30 days from 3 different voters or threads, at least 10 showings with downs 20% of them, and no up since. A demoted pattern is put to Destiny or Jason (`decide`: retire writes `Retired At`, `Retired By`, `Retired Reason`, new field names; keep records an up); nothing retires by itself. The reuse check orders by score, then trust, and skips retired patterns. Build patterns page, Trust tab (`GET /api/pattern-trust`, `?view=trust`).
- **Loops that do not converge (10.12)**, `loopConvergence.ts`: 3 or more progress posts (`change_announced`) in 7 days with no completion since is one `loop_not_converging` event per record per 7 days, a sweep every 30 minutes, shown as `not_converging` on Logstream's read and on `read_logstream`. It posts nothing and changes no loop.
- `npm run test:build-trail` pins the three rules.

**Self-Improvement decisions count in the week they were made, and an unanswered proposal is named** (22 Dec 2026, Destiny — SIT-SELF-002, LOOP-1796547652988-N9UF; Jason in C0ASMPYQLG3 1797785861.572699). `server/src/selfImprovement/decisionStore.ts`, migration 256. `si_decisions` carries `decided_at` and `source_link` for a decision made before the store existed (a CHECK refuses an earlier date with no source); `read_si_decisions` gives hit-rate and changed rate per UTC week by when the person decided, and `awaiting`, every proposal in `si_proposals` with no decision, never counted as accepted. `post_si_proposal_card` registers each proposal it posts. Migration 256 loaded the six of 5 Dec from Jason's own message: five accepts, no why because he gave none, and DQ1P awaiting him. `npm run test:si-decisions-5dec-db`.

**Shared memory and engine awareness** (17 Nov 2026, Destiny — Genie rebuild steps 7 and 8). `server/src/sharedMemory.ts`, migration 141, `engine_shared_memory`. A shared note is what a person asked an agent to remember for everyone, one row each with who said it and where, **never a record**: a fact with a true home is read there and a note never overrides it. Genie writes through genie-control op `shared_remember` ("remember for everyone that …"), Bays and Research Twin with `write_shared_memory` (write connection, audited kind `shared_memory`); every agent reads with `read_shared_memory` (both connections; North Star and Media Twin hold read tokens, so they read and cannot write). Removed only by the person who said it, Destiny or Jason, kept with who removed it; 500 live notes, 600 characters each. **`read_engine_activity`** (both connections, every agent's scope, genie-control op `activity`) is one read of what every part did in the window: Bays', North Star's and Research Twin's latest asks, Genie's asks and hand-offs, Media Twin's drafts, the newest outside digest and engine events by type, from the records each part already writes. Each note added or removed is one `shared_memory_*` event. `npm run test:shared-memory`.

**The outside digest from BHA RSS** (14 Nov 2026, Destiny, D4). BHA RSS (`bhanetworkgh/bha-rss`, its own Render service) replaces Genie-RSS and ragingester: it reads every outside source (news and blog feeds, YouTube channels, LinkedIn profiles through Apify, web pages) on a schedule and keeps every raw item in its own tables (`rss_sources`, `rss_runs`, `rss_items`, `rss_digests`, in the ragingester Supabase project because the free plan allows two projects). **Only the digest leaves**: once a day it compiles the day before into one digest (sections for Media Twin, Research Twin, North Star and Genie, every point with its item's link) and posts it to `POST /api/engine/outside-digest` (`x-dashboard-key`, `body_b64` accepted), `server/src/outsideDigest.ts`, migration 137, one row per day in `engine_outside_digests` (a repeat replaces it). It goes to BHARAG once per text on `BHARAG_OUTSIDE_KEY` through the write guard; a refusal keeps the row and says so. `read_outside_digest` (read, both connections) is in Bays', North Star's, Research Twin's, Genie's and Media Twin's scopes and never serves raw items. `npm run test:outside-digest`.

**OEDT, the Outside Engine Digest Twin** (26 Dec 2026, Destiny — LOOP-1798306150450-6G8T; Jason approved the contract, which is on the loop). `server/src/oedt.ts`, migration 267, `engine_outside_digests.oedt`: as each digest lands it is classified into one `oedt-digest/v1` object (every item with link, tags, themes from the contract's four, `has_build_logic`, `is_vfarm_relevant`, `used_by`). **The flags are keyword rules** (`flags_by: keywords`), hints and never a filter, and every consumer passes theme tags and that label on (SOP 877d1d4b). Read with `read_outside_digest` `oedt: true`. BHA RSS sends each item's `published_at`. `npm run test:outside-digest`.

**BHA RSS tunes its own sources** (19 Nov 2026, Destiny — Genie rebuild 8.8; Jason's DM of 17 Nov, 1794591186.043969). `server/src/outsideSources.ts`, migration 143, BHA RSS's `src/tune.js`. Once a UTC day, after the digest is delivered, BHA RSS counts how many digest bullets in the last 30 days linked each source's items (`cited`) and which sites the cited items link to that are not a source, and posts both to `POST /api/engine/outside-sources/score` (`x-dashboard-key`, `body_b64`). The dashboard finds how often those links were then used (a Media Twin draft, a Research Twin job or ask, a North Star ask or a Genie answer, matched without the query string), scores each source `cited + 3 x used`, and decides from `RULE` only, no model: a source in the top quarter by score (at least 3) is read twice as often (24 h to 12 h, never under 6); one with nothing cited or used once 14 days of digests are held is read half as often (never over 72 h); after 30 days of digests with nothing it is retired; a source younger than 3 days is not judged (7 until the same day: every source was added on 14 or 15 Nov, so none could be judged). BHA RSS applies each change and confirms on `POST /api/engine/outside-sources/applied`; a change is marked applied only once BHA RSS says so. A site linked from 3 or more cited items is a candidate (`engine_rss_candidates`); only Destiny or Jason approve it, with its feed url and kind, or decline it (`decide_rss_candidate`, write connection, refused on any agent token), and an approved one joins BHA RSS's list on its next pass. Genie page, Sources tab (`GET /api/genie/sources`), and `read_outside_sources` (both connections) show the scores, every change with its reason, and the candidates. `npm run test:outside-sources`.

**Each digest says what its day cost** (20 Nov 2026, Destiny, after Jason approved Apify Starter in C0ATC4CA3G9 1795126079.876419). `server/src/digestCost.ts`, migration 145, `engine_outside_digests.cost`. When a digest lands, the day's own line in Apify's `/users/me/usage/monthly` (APIFY_READ_TOKEN) and the OpenRouter cost BHA RSS reports for writing it (`model_cost_usd`, from `usage.include`) are kept on the row and printed at the foot of the card with the Apify cycle so far and the plan's cap. A part that cannot be read says why, never nought; a digest stored before this gets Apify's part when it is reposted, through `repost_outside_digest` (write connection, no agent's scope, confirm `REPOST <date>`, `update_ts` rewrites a card in place). `npm run test:digest-cost`.

**The BHA RSS cards** (16 Nov 2026, Destiny): every BHA RSS card (the daily digest and the RSS error cards; RSS is a Genie subsystem) is posted **as Genie**, the digest's sections as Slack rich text bullet lists,, by asking Genie's `POST /api/genie/post-card` (inbound key, channel allow-list `GENIE_CARD_CHANNELS`), because this dashboard holds no Genie token; a post Genie cannot make is a failure and is retried, never handed to Bays. An RSS error card and the digest card are in Bays' style (header, Destiny tagged, fields, what next, a button), and the digest card carries every section of the digest. `POST /api/engine/outside-digest/post` (`x-dashboard-key`, confirm `REPOST <date>`, `dry_run`) posts a held digest again under its own claim, so it never blocks the once-a-day post. `npm run test:rss-reports`.

**Narration audio is made on the dashboard** (11 Nov 2026, Destiny). `server/src/narrationAudio.ts`, `POST /api/engine/narration-audio` (`x-dashboard-key`, `body_b64` accepted): n8n's `Engine — Narration To Audio` ran out of memory joining a full narration's mp3 in a Code node (execution 82975), so the split (the n8n node's own), the speech (OpenRouter `/audio/speech`, `OPENROUTER_API_KEY`, ElevenLabs flash v2.5, voice brian, three tries a piece), the join and the upload as Bays to the requester's DM all happen here. Answers at once and runs in the background; only Destiny or Jason can receive it; a piece or Slack step that fails DMs the requester where it stopped. One `narration_audio_sent` or `narration_audio_failed` event per run. The n8n workflow now only hands the text over.

**Agents get shorter tool descriptions** (2 Nov 2026, Destiny: token cost). Every description is sent to an agent's model on every step, and on Bays the tool list was ~64% of what was sent before any conversation. `server/src/mcp/agentDescriptions.ts` holds a shorter description for 18 tools (25,933 characters down to 11,214), served only on an agent token (`catalogueFor`); Claude's connector keeps the full text. Each keeps every instruction an agent acts on and drops history, internals and return shapes. **Change a rule in tools.ts first, then here**; a tool with no entry gets its full description. `npm run test:agent-descriptions` checks each names a real tool, is shorter, and keeps its key rules.

**Bays runs on Haiku and hands hard reasoning to a Sonnet helper** (2 Nov 2026, Destiny: "light models for light tasks"). The Bays agent and its Anthropic backup run claude-haiku-5.5; `subAgents.modelsByDifficulty.high` is claude-sonnet-5 on the same route, and the instruction section "Hard reasoning goes to a helper" says when to delegate (trade-offs, planning, reviews, long analysis) and that writes are never delegated. Low and medium fall back to Haiku. Draft eval DRAFT-202611021441-T5RS passed with no regressions. **Keep the two in step**: a change to one agent's model, sub-agent mapping or instructions goes to the backup too, or the eval fallback refuses as `backup_differs`.

**Bays reads a long thread shorter** (2 Nov 2026, Destiny: token cost). In `Bays — Agent Delivery`'s Build Agent Message, thread messages up to Bays' last post are sent at 300 characters and later ones at 800, the first message always whole, 8,000 characters at most; Bays' own thread memory holds the rest. Shortened, never dropped: a Bays workflow card is not in that memory.

**Model spend, a Records page** (2026-11-02, Destiny: "a record page for tracking token spending and
costs"). `server/src/modelSpend.ts`, migration 111, `engine_model_usage_readings`, `/model-spend`
(`GET /api/model-spend`), four tabs: Dollars, Tokens, Evals, Anthropic backup. **Dollars are measured**:
every hour this process reads OpenRouter's `/credits` with `OPENROUTER_API_KEY` and keeps the account's
lifetime `total_usage` (only goes up; a top-up moves `total_credits`, never usage), so the difference
between two readings is what was spent. Migration 111 copied in the readings every eval run took before
and after itself, from 11 Oct 2026. A day's figure is the counter interpolated at its two UTC edges,
only when a reading sits within 6 hours of each; otherwise the day is "not measured", never nought.
**The per-agent dollars are an estimate** (the window's measured spend less the eval runs, shared by
token count) and say so; eval spend merges overlapping runs so a dollar is counted once. The Anthropic
backup has no usage API: answers, failures and credit refusals only. A read and nothing else.

**Primary and fallback by agent, one table** (30 Nov 2026, Destiny — DW-1793809858770-219J, Jason's minimal monitoring view for the Anthropic primary and OpenRouter fallback). Model spend's Providers & cache tab (`?tab=backup`) and `anthropic_backup.by_agent` on `GET /api/model-spend`: one row each for Bays, North Star, Research Twin and Media Twin with its requests in the window (its own ask rows, drafts or answers), runs that fell back, backup answered, backup failed too, not checked, and the last fallback with its workflow and execution. Read from the `ai_provider_fallback` events, forced tests left out, both lane spellings folded (`FALLBACK_LANE_AGENT`). Genie and vFarm Assist are listed as not instrumented: neither writes a fallback event, so a fallback there is not visible, and it never reads as nought. `foldProviderHealth` is pure; `npm run test:model-spend`.

**The credit-out alert** (2026-10-10, Destiny). `server/src/creditOut.ts`, a
check every minute, no table of its own (its state is `meta`
`credit_out.state`). On 10 Oct the OpenRouter credit ran out between two of
n8n's balance checks and 49 eval cases and a real ask failed with nobody told.
The n8n check (`Engine — OpenRouter Credit Alert`, **hourly** from the same
day, was every 3 hours) says credit is getting low; this says a run has
already failed on it. It counts, over what this database was handed in the
last 15 minutes: an incident classed `BILLING_QUOTA` or carrying a credit
refusal, a **Failed** ask to Bays, North Star or Research Twin whose `Error`
is one, and an eval result whose `Checks` carry one. The first found posts
**one** alert in the engine alerts channel as Bays, tagging
`QUOTA_ALERT_MENTIONS`, and writes one `openrouter_credit_out` event. **One
alert per episode**: more failures post nothing, and the episode ends after 60
minutes with none. An alert Slack refuses is kept as failed with the reason
and tried again every minute. It reads and posts; it retries, closes and
changes nothing. An Answered ask that only talks about credits is not a
failure. `Agent Evals — Runner` reads the balance before a run, and **from
25 Oct 2026 (Destiny: "nothing should be failing because of the backup") never
fails on OpenRouter credit**: under $5, or unreadable, it asks the three
Anthropic backups instead; it reads the balance again before every case and
moves to the backup under $2; a main agent's credit refusal re-asks that case of
its backup. Every result carries `Answered By` (`main` or `anthropic_backup`) and
the `eval_run_cost` event `answered_by`; it raises only when the backup refuses on
credit too. Low credit is said by `Engine — OpenRouter Credit Alert`. **An incident counts on its text, never on its
`BILLING_QUOTA` label alone** (15 Oct 2026, Destiny): the label is the error
handler's guess, and on 15 Oct its model labelled OpenRouter's "could not verify
available credits for this request in time" as billing, so this alert told Jason
to top up while $29.20 was on the account. That sentence is **OpenRouter not
responding**, a second watch in the same file with the same window and episode
rules (`checkProvider`, meta `provider_down.state`, event
`openrouter_not_responding`), whose alert says it is not a credit problem and
not to top up. `PROVIDER_HANG_TEXT` is kept in step with `PROVIDER_HANG_SIGNAL`
in the three n8n error handlers, which class it `network_timeout`.
**The Anthropic backup has the third watch** (2 Nov 2026, Destiny: "add an alert for the anthropic just
like openrouter"): `ANTHROPIC_CREDIT_TEXT` (Anthropic's "credit balance is too low … Plans & Billing"),
meta `anthropic_out.state`, event `anthropic_credit_out`, same window and one alert per episode,
saying that with both out the agents cannot answer at all. Anthropic has no balance API, so it alerts
on the first refusal, not before. **It counts fallbacks too** (30 Nov 2026, Destiny): Anthropic is the primary now, so when its credit runs out
the OpenRouter backup answers and nothing fails; an `ai_provider_fallback` event whose `primary_error` is Anthropic's credit
text counts as a hit (31 that day, and the alert read nought). `npm run test:credit-out`, run in CI. `npm run test:credit-out` pins the first two watches.
**It is switched off** (29 Dec 2026, Destiny: unfunded by decision until it is loaded): the timer skips it unless
`ANTHROPIC_OUT_ALERT=on` is set on the service, so no alert and no `anthropic_credit_out` event is written. Turn it
on when the account is loaded. The OpenRouter watches are unchanged.

**The BHARAG2 database alarm** (30 Nov 2026, Destiny — LOOP-1795444282603-V957). `server/src/bharagDbWatch.ts`, a
look every minute (timer `bharag2 db watch`; `BHARAG_DB_WATCH=off` stops it). It reads BHARAG2's own public
`GET /ready` (`BHARAG_DB_PROBE_URL`, else BHARAG's API origin with `/ready`), which runs `SELECT 1` on its database
and answers `checks.database`; it asks twice in a row and the faster read is the latency, because `/ready` also makes
a real OpenAI call cached for 60 seconds. Only `checks.database` and that latency are judged: a 503 for OpenAI with
database true is not this alarm's. **States** (`RULE`, nowhere else): ok; slow past 3,000 ms; down when the database
check fails, BHARAG2 does not answer, or answers with no database check. **An episode** opens after 2 looks down in a
row (`DB_OUTAGE`) or 3 slow (`DB_DEGRADED`), is upgraded in place if a degraded one goes down, and ends after 2 good
looks. **Once per episode**: one alert in the engine alerts channel as Bays tagging `QUOTA_ALERT_MENTIONS`, with what
it means for CST and vFarm in plain words, the upgrade and the recovery as replies in its thread; one incident, written
into Engine health at once (`engine_incidents`, lane `bharag2` while the ledger has not taken it, so the ledger poll
never closes it) and opened in BHARAG's ledger on the Bays lane, subsystem `PIPELINE`, error class `DB_OUTAGE` or
`DB_DEGRADED` (the ledger lives in the database that may be down, so the open is retried every look and the row is
re-keyed onto the ledger id when it lands), closed `self_healed` on recovery (opened first if it never landed); a
`bharag_db_alarm` and a `bharag_db_recovered` event. State is `meta` `bharag_db.state`; a post Slack refuses is owed
and tried again. It never restarts or changes BHARAG2. **The DB state signal** (`read()`: status, headline, for_cst,
for_vfarm) is on `get_health` (`bharag_db`), `GET /api/engine-health/bharag-db` and a line under Engine health's
strain line. `POST /api/engine/bharag-db/check` (`x-dashboard-key`) runs one look on demand, `dry_run` by default;
`simulate` (outage, slow, ok) with `streak` (1 to 5) is the forced path: made-up reads through the same rules against a
copy of the state, writing and posting nothing, answering the alert and ledger body it would send.
`read_bharag_db` (read, both connections, in no agent's scope yet) answers the same state, with `look` for a fresh
dry-run read and `simulate` for the forced path. `npm run test:bharag-db-watch` (unit job).

## 5. Design

**Feel:** a modern consumer dashboard in the manner of Apple's account pages.
Calm, spacious, precise. Cool neutral surfaces, white cards, one blue accent.
Someone leaves this open on a second screen all day and it does not shout at
them. The reference is the "My Apple" mockup Destiny supplied on 2026-09-08.

- **Two themes.** Light and dark, switchable from the user menu in the sidebar,
  following the OS by default. Every colour is a token in `src/index.css`;
  components never name a hex value.
- **The interface opens at 80%** (decision 2026-09-16, Destiny). It reads better
  there — more of a table on screen, the sidebar whole, cards in three columns —
  so it does that without anybody setting it. Applied as `zoom` on `<html>`, not
  `transform: scale`, so the page genuinely has more CSS pixels and every
  breakpoint, sticky header and table behaves as it would on a larger screen; a
  transform would shrink a picture of the smaller layout. Settings carries
  75 / 80 / 90 / 100 and says the thing that surprises people: **it multiplies
  with the browser's own zoom**, so a browser already at 80% lands at 64%. A
  browser without `zoom` (Firefox before 126) renders at 100%, which is the size
  this dashboard has always been.
- **Palette:** cool light grey page (`#f5f5f7`) with white cards in light mode,
  near-black page with charcoal cards in dark. **One accent: system blue**, for
  links, the active tab, progress and focus — `#0a6ee6` in light since
  2026-09-23 (one step darker than `#0a7aff`, so it clears 3:1 as a focus ring
  on every ground), `#3d95ff` in dark, with `accent-on` as the label on an
  accent fill (white in light, near-black in dark — never a literal `#fff`).
  No terracotta, no orange as accent (decision 2026-09-08, Destiny).
- **The design system is "Bays Horizon Network"** (Claude Design,
  https://claude.ai/artifact/SeZtHVhnw6MKm1PSPv6xMs), copied out of this repo's
  own `index.css` and `components/ui`, plus three accessibility corrections
  applied here on 2026-09-23: the darker light accent, status tag labels in
  `ink` on their soft ground, and sidebar group labels in `dim`. It is the
  source of truth for tokens and controls; where it is silent, what exists
  stays.
- **Primary buttons are gold** (decision 2026-09-23, Destiny — an explicit
  override of both the 2026-09-08 "no gold" rule above and the design system,
  whose brand layer reserves gold for the public site's Early Access button;
  the design system has not been updated to say this yet). `--primary` is the
  design system's `brand-gold` `#e0b84a` with `brand-black` `#0a0a0a` as its
  label (10.49:1) in both themes, a `brand-gold-deep` hairline in light
  (the fill alone is 1.7:1 on the page; the edge is 3.68:1), hover to
  `brand-gold-bright`. Gold is the primary button and the wordmark and nothing
  else — not tabs, links, focus, tags or charts, which stay blue or neutral.
- **Every button is `<Button>`** (`src/components/ui/Button.tsx`), or
  `ButtonLink` / `ButtonAnchor` where it navigates: `primary` (gold),
  `secondary` (panel with a hairline ring, the default), `ghost`, and
  `destructive` (filled red, `danger-on` label, 6.5:1). Hover, the 2px accent
  focus ring at 2px offset, disabled (0.5 opacity, no hover or press) and
  loading (spinner, `aria-busy`, click refused) are states of that one element.
  **One primary per panel.** Resync, Open, Export, Cancel, filters and row
  actions are secondary or ghost. Tabs, segmented controls, chips and clickable
  rows are their own shared primitives, not buttons.
- **Every colour, radius and shadow is a token in `src/index.css`**; no
  component names a hex or rgb value, and the only literals in the stylesheet
  are in its two token blocks. **The theme is set before first paint** by an
  inline script in `index.html` reading the same `bha.theme` key the provider
  reads, so a dark-theme reader never sees a white flash.
- **The window scrolls, not a panel inside it** (decision 2026-09-23,
  Destiny). The shell was pinned to the viewport's height with each page
  scrolling inside its own panel, so a full-page screenshot — a Chrome
  extension, DevTools' "Capture full size screenshot", print — scrolled a
  window that never moved and cut every page after the first screen. Now
  `data-scroll="document"` on `<html>` (set by Layout, and before first paint
  by the script in `index.html`) lets html, body and the page grow with their
  content; the sidebar and the frosted top bar are `position: sticky`. The rules
  sit **outside every CSS layer** at the end of `index.css`, because Tailwind's
  utilities are in a later layer and beat them otherwise. **`vh` is scaled by
  the zoom on `<html>`**, so anything that must fill the window divides by the
  `--zoom` variable the zoom provider sets — `100vh` alone left the sidebar at
  80% of the window. **Ask Bays keeps the old shell** (`data-scroll="shell"`):
  a chat has to hold its input at the bottom while the thread scrolls above it.
- **Colour carries meaning.** Green dot = healthy. Amber = degraded. Red =
  failing. Amber and red appear only on a genuinely bad state, never on a
  label, a default, or a decoration. Coloured rounded-square **icon tiles**
  (blue, indigo, teal, green, purple, pink, graphite) are allowed on
  navigation-like affordances — quick actions, system tiles, list rows — and
  never on data values.
- **Cards on paper.** 18px radii, a soft shadow, no hairline border. The
  Overview opens with a greeting and a gradient summary banner whose numbers
  are read from the data; the banner's floating chips may drift gently. That,
  the idle mark on Ask Bays and a short fade-in are the only animations.
- **Density inside a card.** Real tables, tight rows, thirty visible. Charts
  are small inline SVG, never a library.
- **Type:** Inter, falling back to the system sans. Semibold for titles and
  headline numbers, medium for labels, regular for everything else. No serif.
- **Sentence case everywhere.** Never Title Case, never ALL CAPS.
- **Every row does something.** Hover reveals its actions inline. Never bury
  actions in a menu.
- **Newest first, everywhere.** Every list, every table, on every page.
- **Cards in a row are the same height, and their content fills them.** A
  hundred-pixel card holding ten pixels of text is a bug; fix the ratio, not
  the card.
- **The page body never scrolls sideways.** A filter bar too wide for the
  column wraps, or scrolls inside its own container.
- **Long lists are paged.** Twenty rows, next and previous. Never six hundred
  rows in one scroll.
- **"Coming soon" is not an empty state.** Where the data is real, show it.
  Where the capability does not exist yet, say so plainly rather than drawing
  an empty chart that implies it works.

---

## 6. Navigation

Fixed left sidebar, grouped, with the shared account (Admin) at the bottom
opening Settings and Sign out. Main content fills the rest. Top right: date,
time, weather when the browser shares a location, and the theme toggle. No
status strip. Ask Bays hides the top row and gives its history panel the full
height.

```
Home (the Overview)

SYSTEMS
  Bays                   ← the ask ledger: Slack, scheduled runs, panel (2026-10-05)
  North Star
  Research Twin
  Media Twin             ← Doctrine tab real from 2026-09-30, pushed by Hardik
  Genie                  ← placeholder
  Customer Service Twin  ← real from 2026-09-29, pushed by CST
  vFarm                  ← Overview is a placeholder; Early Access is real
  Engine health

RECORDS
  Open loops
  Codex entries
  Build patterns
  Commercial
  Clients
  Executions             ← every run of every workflow, tabbed by system
  Income board           ← ready for the first paid Stage 1 pilot, Yes or No, and what blocks it (2026-11-20)
  Scheduled runs         ← every scheduler's runs: agent tasks, timed workflows, reminders, timers
  Model spend            ← OpenRouter's measured dollars, every agent's tokens, evals, the backup (2026-11-02)
  Logstream              ← faults that keep coming back, what crossed a threshold, what asked for research
  Pay Tracker            ← who is owed, for what work, and what has been paid

REFERENCE
  System registry
  Agent maturity         ← the 12-dimension agent scorecard (2026-09-28)
```

**The sidebar shows every item at once and never scrolls** (decision
2026-09-16, Destiny). A dashboard whose navigation is half below the fold is one
where people miss pages. The rows are 32px and the group spacing is sized so all
sixteen fit the shortest laptop; `overflow-y-auto` is kept only as the failure
mode if the list ever outgrows that, because navigation that clips an item
silently is worse than navigation that scrolls.

**There is no People section** (decision 2026-09-14, Destiny). Builders was its
only item and almost everything on that page was a fixture; the roster and the
two figures that were real are the **Builders** registry now. The Overview's
Builders tile went with it, per the tile-per-section rule.

Sub-tabs live inside the page, not as sidebar dropdowns. **North Star has two —
Asks · Statistics — and Research Twin three — Asks · Jobs · Statistics**
(2026-09-17, Destiny). The Summary · Records · Runs · Gaps shape they and vFarm
carried was a phase 1 fixture layout; the twins have real rows now and the tabs
are what those rows are.

---

## 7. What goes on each screen

### Overview
One tile per sidebar section, each showing its headline number and its worst
current signal. Clicking a tile navigates into that section.

Pinned across the top: days to Halloween (the vFarm deadline), open loops,
entries logged this week.

**Nothing on this page counts a rack** (decision 2026-09-14, Destiny). The
vFarm-status pin and everything behind it read phase 1 fixtures. **The vFarm
tile counts Early Access leads** (2026-09-23): how many, how many in the last 7
days, and the newest one's date, linking to the leads — rows, not the rack.
**Media Twin and Genie say "Not connected yet"**, greyed, with no number.

**Every number on Home is read** (2026-09-23, Destiny). The two 24-hour columns
were twenty-two phase 1 sample rows until that day ("pH above ceiling on
rack-a/tier-3") and are now `server/src/feeds.ts`: **What broke** is incidents
dated in the window by their own date, plus `error_counts` and `retry_attempts`
rows changed in it, a retry or count about a listed incident folded into it,
"Recovered" / "Needs a person" only where the row says so, each opening Engine
health with that incident open (`?incident=`). **What moved** is Codex logs
approved (`Jason Reviewed At`), loops closed (the status ledger, never a
`mirror` event), build patterns created, pattern candidates flagged, commercial
cards created and vFarm leads received, each opening its record (`?open=` on
Build patterns and Commercial, `?tab=early-access&lead=` on vFarm). An empty
column says "Nothing broke in the last 24 hours". **North Star's tile shows two
labelled figures, Delivered (reached a person) and Answered, each N of M**, and
its sentence speaks for the weaker — it used to say "Every answer reached
someone" beside "1 of 46 answered". **Open loops is `countOpenLoops()`**, the
one definition (section 4), and Loops by builder is counted from the same rows
so it sums to it. Home re-reads on every kind it shows.

**The Engine health tile counts incidents again** (2026-09-17), because that
page is real now. It carries the figure its page leads with — open incidents —
and its signal is that page's own failure metric: an exhausted retry, or a lane
that could not be read. **Where no lane answered the headline is a dash**, not a
nought: nought open incidents and nobody asked look identical, and only one of
them is good news.

Below: two columns — **what broke in the last 24 hours**, **what moved in the
last 24 hours**.

Overview is a scrolling page: greeting, summary banner, systems, then cards.
The first screen must carry the greeting, the banner and the systems row.

### Ask Bays
Retired 25 Nov 2026 (see section 4): the team asks Genie, in Slack or at genie.bhanetwork.org/chat.

### North Star
**Two tabs**: Asks and Statistics. Asks is the working surface — five figures,
**asks per week and outcome over time**, the filter, the month, the search and
the asks. Those two charts are the last eight weeks rather than a month against
a month, which is why they are beside the asks and not on the other tab.
**Resync from Airtable** is at the top, the same control the other pages carry.

**It reads its own ledger** (`appRvx4u9V9BYp646 / tblSb9potJlYg2lZK`, decision
2026-09-17, Destiny), one row per ask, written by the agent at the end of every
run and mirrored to `POST /api/engine/ns-asks`. The legacy NS Records table it
read until then has no writers; the orange "none written since the migration
backfill" line was telling the truth and the fix was to point the page at
something live rather than to silence the line.

**Delivery rate is the headline, and it is the one coloured figure on the page.**
`Delivered = "Delivered"` over all asks. Delivery is recorded *after* the answer
is sent, so it is the only figure that says something reached a person rather
than that a run finished — North Star once ran green for six consecutive days
while Slack rejected every post and nothing reported it. Below 100% is bad.
Then: **answered rate** (the outcome metric), **asks**, **median response time
with p95 beside it**, and **last ask**, where silence is itself the signal.

**The old thin rate, classified and unclassified figures are not carried
across.** Thin at 100%, classified at 42% and unclassified at 58% were artefacts
of `outcome` being added late to the legacy table. Every row in this ledger
carries an outcome, so **there is no unclassified bucket**: the four are
Answered · Thin · Refused (not its lane) · Failed, and Thin is a slice of the
outcome mix rather than a headline of its own.

**Statistics**: outcome mix, delivery mix (naming the `Delivery Target` of
anything undelivered), **who is asking** — `Asked By System` with each cohort's
own answered and delivery rates, which is the card that catches a Slack path
failing behind an 8am sweep that keeps the aggregate healthy — question type
mix, citation coverage, tool usage parsed from `Evidence Used`, response time as
p50/p95 with a trend, **claimed priority tier by lane over time** (a lane called
Critical three weeks running is the pattern this makes visible), architect
attention with the lanes and dates, by lane counting `(no lane)` rather than
dropping it, and **twin-to-twin handoffs**.

### Research Twin
**Three tabs**: Asks, Jobs and Statistics (decision 2026-09-17, Destiny). Asks
are new — until then this page showed the queue and the twin's actual
conversations were recorded nowhere. **Resync from Airtable** is at the top and
sweeps both tables.

**Asks** (`appv39nQzmfC9VVkG / tblDmsqI9f0xfAO5m`, mirrored to
`POST /api/engine/rt-asks`). **"Went outside BHA" is the first figure on the
page**: `Used Web Search` over all asks. Research Twin's job is the outside
world, and Bays and North Star can both query BHARAG directly, so a low figure
means it is being used as a lookup either of them could have done themselves. It
is **not coloured** — a month of genuinely internal questions is a real month —
and the weekly trend on the statistics tab is what actually reads. Then answered
rate, **needs a human** (the escalation metric, beside the answered rate and
**never red**: escalating correctly beats a confident wrong answer), asks, and
median response time with p95.

**Statistics**: outcome mix with Needs human as its own slice, **external search
rate over time**, BHARAG reachable (a degraded evidence store is not the same as
a lane having no evidence, and any `No (degraded)` at all is worth surfacing),
sources per answer with the share citing nothing, citation coverage, confidence
mix **cross-cut against outcome** (High confidence with zero sources is the
combination worth catching), ask type mix, who is asking, delivery mix where
**Self-delivered is a correct outcome** — the weekly Watched Clients report posts
its own file during the run — response time as p50/p95, and twin-to-twin
handoffs.

**Jobs** (`appv39nQzmfC9VVkG / tblOsznfDELJdbyDR`). **A job is one row**, carrying
its own status, attempts and outcome. That is the semantic change from the queue
it replaced: that held one row per *attempt* with a second table for outcomes, so
"attempts" and "cards" were different counts and every figure had to collapse on
`card_id` first. `Attempts` is a number on the job now, capped at three, and
**none of the one-row-per-attempt language is carried across.**

**Capped, needing a person leads and is coloured**: any number above nought
needs attention, because nothing else in the engine will move those jobs. It is a
real outcome the queue records, not a failure it hides. Then open jobs
(Pending + In Progress), resolved this month, median time to resolve with p95,
and the age of the oldest open job. Its statistics cards: status depth, attempts
against the cap, gap types over capped and low-confidence jobs, time to resolve
trended, opened by, and a resolution rate over jobs that reached a terminal
state with open jobs excluded and named as excluded.

**The jobs tab carries its own freshness line.** An ask is mirrored the moment a
run ends; a job is updated in place and reaches this database only through the
resync. One age above both would be quietly wrong about whichever was not
written last.

### Both twins
These ledgers were created empty on 17 Sep 2026 with no history carried in, so
**September holds a handful of rows and October is the first clean month**.
Nothing on either page smooths that: a rate over two asks says it is over two
asks, an empty month says it was not recorded rather than drawing a bar at
nought, and the existing "recording starts" marker and the *"it was not quiet, it
was not recorded"* line stand as they are.

Five rules hold on every figure on both pages:

1. **A percentage always carries its denominator.** "25 of 59", never "42%".
2. **No duration is ever a mean.** p50 and p95 only, over the rows that carried
   one, with how many did stated beside them. A mean hides the tail and the tail
   is what people feel.
3. **Every card states what it excludes**, in its footnote, in plain English.
4. **Cohorts that matter are segmented** — by asking system and by lane. An
   aggregate mixing an automated sweep with human Slack questions hides a
   failure in either, in the direction that looks healthy.
5. **Colour only genuine bad directions**: delivery below 100%, capped jobs above
   nought, BHARAG degraded. Needs human, external-search rate and everything else
   stay neutral.

**Twin-to-twin handoffs** is one figure about the pair, so it has one route
(`/api/twin-handoffs`) rather than a copy computed on each page, and it appears
on the Home page as well as on both statistics tabs. It counts asks in either
ledger where `Linked Twin Ask` is set or `Asked By System` names the other twin,
plus an Ask ID appearing in a job's `Linked Asks`. **The fallbacks are stated in
the footnote rather than hidden**: the front doors do not yet pass
`Linked Twin Ask` through, so early rows leave it empty and this reads slightly
high rather than silently low. **A direction is only asserted where the row says
one** — `Asked By System` naming the other twin. A row carrying only
`Linked Twin Ask` proves the two are linked and nothing about who asked whom, so
it reads "linked" rather than an arrow this code picked.

### Clients
One row per watched lane, **grouped under the client that owns it** by the
index's own `Client ID`: two lanes with one id are one client with two lanes and
appear once, with the lanes nested beneath a heading row inside one table — one
set of columns, so the lanes line up down the whole page. Clients are ordered by
the **number** in the Client ID (2, 9, 12), not by its string, and the label is
"Client 9" from that id rather than a lane's full name.

**Requests are a third tab** (decision 2026-09-17, Destiny). `Client Requests`
(`tblhu29KejAPQfSuy`) appeared in the same base on 17 Sep 2026, for
LOOP-1789590960971-EHF9, and its own description states the rule this dashboard
has to render faithfully: **a request stays Requested or Under Review until
every Open Check is cleared**, so that interest is never mistaken for a
commitment. The open checks are therefore a column rather than a detail behind a
click, and a row with none outstanding says so in words — an empty cell would
read either as "nothing needed" or as "nobody has filled this in". Nothing is a
commitment until Airtable says **Confirmed**, and a status neither side knows
counts as open: the unsafe direction here is calling something a commitment.

Requests sit under the client whose `Client ID` they carry, the same grouping
the lanes use. **A request whose client id no index row has still appears**, in
a lane-less group of its own — it is a real thing a real client asked for, and
dropping it because the index has not caught up would be this dashboard deciding
a request does not exist. The tab has its own freshness line, because it reads a
different table from the lanes and "4 rows" above one while counting the other
is exactly the quietly-wrong figure this dashboard exists to remove. It is one
shared table for every client, so the resync sweeps it as a fixed source beside
the index rather than learning it from a row. Nothing here writes to it, and the
weekly Research Loop does not read it.

**The page renders what the `Index` table holds, never what tables exist in the
base** (`appkSUSh9ijNjP2f8 / tblFJ1yuYcuanjPdn`, four rows). Question tables with
no index row are orphans, are being deleted upstream, and never appear. Each
lane's questions table is read from its index row's `Table ID`; there is no
lane-to-table map in this code, so adding a client is a row, not a deploy.

**`Lane Status` and `Run State` are two different questions and get two
columns** (decision 2026-09-15, Destiny). Lane Status is onboarding maturity —
`warm_running`, `warming_up` — and moves with the calendar. Run State is the
outcome of the last research run — `contradicted`, `stuck`, `idle` — and is set
by Research Twin, not by the clock. A lane can be both at once, and the single
pill that mixed them could only say one.

**Staleness is `Next Run Due` against today**, because that is the field the
weekly clock reads; the age of the last run only says how long ago something
happened. Those stamps were frozen for weeks because nothing wrote them back,
fixed in n8n on 15 Sep, so they become real from the next weekly run — until
then the page shows every running lane overdue since 31 Aug, which is the
history and not a page fault.

"Needs human" reads the three circuit breakers that already exist upstream —
`Research Stuck`, `Run Count` at 3, or a quarantined lane — and never recomputes
what they mean. `Quarantined` is the real one: it flips true only when
`Stuck Cycle Count` reaches 3, and `Consecutive Error Count` and
`Infra Fix Required` are its infrastructure equivalents. `Run Count` caps at 3,
so a question at 3 is skipped by the weekly clock and is counted in its own
column. `Plain Summary` is deliberately jargon-free and is shown first. A lane
with no run yet is **warming up, not failing**.

### A statistics tile
**Every card in a statistics grid is one shape** (decision 2026-09-16, Destiny):
a title, the source field top right, **one figure in the display face at 30px**,
a quiet line under it saying what the figure is a share of, the detail it
summarises beneath that, and the note at the foot. `TileFigure` is that shape,
pulled out of `StatTile` so a tile a page brings with it cannot draw itself
differently — before it, half of North Star's and Research Twin's grids read as
figures and half as charts.

**A tile's headline is derived from what that tile already shows**, never from
anything else, so a reader can check it against the bars underneath it. Where a
card has no single obvious figure the headline is the largest share and the line
under it names which — never a status this code picks out by name, because the
vocabulary is Airtable's to change: a queue whose cards are all `answered` made
a hardcoded resolved-share read 0% above a bar saying 100%.

A figure the rows cannot support prints the reason where the number would be. A
dash set at 30px reads like a redaction, and worse, like a value.

### Monthly tracking, on every record page
Three components, same order, same styling on all five (decision 2026-09-15,
Destiny): **the month in view as figures**, a **month-over-month chart**, and a
**CSV export of exactly the rows on screen**. A month is selected by clicking
it; the page's list filters to it and the export follows that selection and
every other filter. Every export carries the record's natural key — `loop_id`,
`pattern_id`, `card_id`, the question's `record_id` — so a row traces back to
Airtable.

**A chart bar is never drawn for a month whose metric had no instrumentation.**
Every month carries its own coverage, separately for what was created and what
advanced, because the two are usually instrumented from different dates: `full`
is a solid bar, `partial` a hatched one marked "part", and `none` **no bar at
all** — a dashed boundary rule and a sentence saying what began when. A zero and
an absence must never look the same, which is the same rule as section 4's.

The boundaries, each a fact about the engine:

- **Open loops** — raised has always been dated by `Date Raised`. **Closed is
  dated only by this dashboard's own status ledger** (`meta.history_since`): the
  loop tables carry no close date and nothing upstream keeps a status-change
  history, so before that month there is no closed figure and no close rate.
- **Codex** — the approval **rate** is honest for the whole history because it
  counts a cohort's state today rather than a dated event. **Median days to
  approval is not**: `Jason Reviewed At` was created on **14 Sep 2026**, there is
  no backfill and never will be, so Sep 2026 is partial and **Oct 2026 is the
  first honest month**. It is drawn as its own panel with its own boundary.
- **Build patterns** and **Commercial** — Sep 2026 is partial on both. The
  extractor received empty payloads and correctly produced nothing until the
  upstream fix on 15 Sep; Commercial's card creation stopped on 9 Sep. The low
  bar is the outage, not a fall in output.
- **Clients** — counts questions by their own `Last Updated`, which has always
  been written correctly, and shows the `Movement Tag` mix per month. The
  index's `Last Run At` was frozen at 24 Aug because nothing wrote it back and is
  deliberately not the source.

**A record with no usable date is counted as undated, by name** — never dropped
and never re-bucketed into the earliest month. And **a month whose rows mostly
arrived later is marked partial**: Build Patterns holds 152 rows, most written
to Airtable in one go on 12 Aug 2026 carrying `created_at` values spread back
through July. Those dates are real and belong on the chart, but a bar of a
hundred backdated rows is not a hundred patterns' worth of output that month.

### Executions
**Every run of every workflow in the engine, as a record kind** (decision
2026-09-15, Destiny). It replaced a Bays page that held only Bays' executions,
and the execution sections that briefly sat on North Star and Research Twin: a
run is a record like any other and it is the same record whichever system
produced it, so one page with a tab per system beats a section repeated on
three.

**Tabs, like the System registry's**: All systems · Bays · North Star · Research
Twin · **Unregistered**, plus a tab for any other system the registry has filed
a running workflow under. **All systems leads**, because "every execution across
the engine" is what the page is for. The tabs sum to it exactly, and that is the
point of the last two: a workflow the registry names no system for used to be
counted in the total and shown under no tab, and one filed under a system
without a tab was invisible altogether. **A workflow must never be invisible
because a registry row is missing.**

**One month at a time** (decision 2026-09-16, Destiny). The week / month / year
control is gone: the tabs are what you switch between and the period is what you
set, and asking both questions in one row read as two controls for one view. The
server still answers at all three grains — the rows are one per execution and a
grain is only a `GROUP BY`, so nothing about the arithmetic changed and the other
two stay reachable by query string. The month is chosen in a picker, the same one
the record pages use, and the chart under the figures shows **that month's weeks**,
tallied from the same day rows so a month and its weeks can never disagree.

**Six figures, as tiles** — executions, succeeded, failed, failure rate, average
time, workflows run — in the same cards the record pages' statistics tabs use, so
a month of executions reads like a month of anything else here. The card that
carried the period in words above them is gone (decision 2026-09-16, Destiny);
the change against last month is still on every tile that has one.

Per period, per tab: **executions, succeeded, failed, failure rate and average
time**, each with its change against the same period before it; a chart over
periods with failures drawn inside the bar; and a per-workflow breakdown — name,
executions, failures, failure rate, average time, and the workflow itself
**opens**: its own days inside the period and its individual executions, each
with its id, start, duration, how it ran and how it ended, and each id opening
in n8n. That drill-down is why executions are stored as rows; a counter cannot
answer it however carefully it is kept.

**Above the figures, the period in words** — "executions up 12%, failures down
40%, average run time 3% faster" — because that is how a change is read. It is
written on the server so the page and the downloaded report cannot word the same
comparison differently.

**Two downloads, and both follow the tab** (decision 2026-09-16, Destiny). The
button at the top of the page takes **the whole year** — the control up there is
the year, so a report asked for from beside it is that year. The button on the
**Every month held** card, after the bars-or-line switch, opens a list of that
year's months and takes **one month**, which is where a reader is already looking
at months. All systems downloads every system; Bays downloads Bays. Each
re-reads its period from the server rather than building from what is on screen,
because the page holds one month and the report may be asked for another — the
grains are `GROUP BY`s over the same one-row-per-execution table, so a year
cannot disagree with the months inside it.

**A report downloads per week, per month or per year**: the figures on screen,
the per-workflow breakdown, and every period held. A report is kept after the
page is closed, so every caveat the page makes is inside the file — the
coverage of the period, the comparison in full, and the refusal where there is
nothing honest to compare against. A period with no coverage carries blank
cells, never zeros.

**A change is only coloured where the direction is news.** More executions is up
and means nothing on its own; more failures is up and is bad; a faster average
is down and is good. An outcome of `success` gets no colour either — a column of
green on a page where almost everything succeeds is decoration.

See section 4 for how the rows are stored and polled, for why nothing here
claims what n8n retains, and for the two rules that keep a comparison honest.

### Scheduled runs
**Built 2026-10-09, Destiny — LOOP-1791498530857-K9B7.** On 8 Oct Jegan's
open-loops reminder did not happen and nothing could say whether the timer never
fired or the task died. Jason asked for a minimal run log: time, task, success
or failure, error. `/scheduled-runs`, under Records, is every scheduler the
engine has on one page, last 7 days, four tabs. `GET /api/scheduled-runs`,
`server/src/scheduledRuns.ts`. **A read and nothing else.**

- **Agent tasks.** Bays' twelve scheduled tasks run inside the n8n Agent, whose
  timer keeps no history. From 9 Oct each task calls `Record_Scheduled_Run`
  **first** with outcome `started` (one `bays-asks` row, `Task Outcome:
  started`) and its last-step call **closes that same row** (`Finished At`,
  `Response Seconds`, the outcome). **The page draws one row per time a task was
  due**, from the schedule in `engine_agent_inventory` (never typed here), so a
  miss is a row: no row for a due time is **never started** (the timer did not
  fire, or the agent stopped before its first step; the log cannot split those
  two, and both are the platform, not the task); a row left at started is
  **started, not finished**; a closed row carries its outcome. A due time
  before `RUN_LOG_SINCE` says **no record**, because only a finish line was
  written then. A run no due time accounts for (a re-run, a hand run) is listed
  as off schedule, never dropped. A due time under 45 minutes old is not yet a
  miss.
- **Workflows.** n8n runs with mode `trigger`, from `engine_execution_runs`.
- **Reminders.** `engine_scheduled_posts`; a past one is "handed to Slack".
- **Background timers.** This process's ten timers (`server/src/timers.ts`,
  `timers.beat(name)` at the top of each tick): last tick and ticks since the
  process started, in memory. One line per timer, never a row per tick.
- **Colour** only on never started, started and not finished, and failed.
  Finished is the normal state and carries none.
- `Bays — Scheduled Run Watch` reads the same rows: a row at `started` is not a
  finished run, and its alert says which missed tasks never started and which
  started and did not finish.
- **Adding or re-timing an agent task**: record the agent inventory again
  (`record_agent_inventory`), or the page stays on the old schedule, and it says
  when the schedule was last read. Claude's own scheduled checks are not held
  here and the page says so. `npm run test:scheduled-runs` pins the states.

### Engine health
**Built 2026-09-17, Destiny**, where a "coming soon" page stood. It answers one
question: **is the engine actually working right now, and if not, what broke,
was it fixed by itself, and does anyone need to do something?**

Three sources, all of which were already being written and none of which had
ever been read:

- **The incident ledger**, BHARAG `GET /api/v1/incidents?status=open&source=<lane>`.
  **One call per lane, each with its own credential** — the three error handlers
  each hold their own BHARAG key and a key for one lane is refused for another,
  so this is three calls with three keys and cannot be collapsed into one.
  `BHARAG_BAYS_INCIDENTS`, `BHARAG_NS_INCIDENTS`, `BHARAG_RT_INCIDENTS`, no
  defaults, on the same rule the Airtable base ids follow.
- **`error_counts`** (`appINvgEoZjuYQI2O / tblnvhKOnuOoiB1RX`), one row per
  recurring fault signature, shared by all three lanes.
- **`retry_attempts`** (`appINvgEoZjuYQI2O / tblu9fFmCkAaeJd8Y`), one row per
  incident the healer has touched.

All three are mirrored into Postgres through `/api/engine/{incidents,error_counts,retry_attempts}`
and the page reads the mirror, so a page load costs nothing external and a
refused read never blanks a screen. **Resync from Airtable** is the button, and
it reads all five sources.

**The rule the whole page is built around: no incidents and no reporting look
identical from the outside, and only one of them is good news.** A lane with no
credential was never asked; a lane that refused was asked and said no; a lane
that answered with nothing is the only one of the three that is health. Every
tab leads with which lanes answered, every figure computed over an unread lane
says so in its own note, and **a lane that was not read is never drawn as a
bar** — a bar is a measured value, and whatever count is held for an unread lane
is what happened to be stored.

**The final import lives here** (2026-09-22, Destiny), on the All systems tab
and under the page's own content: one button that runs every Airtable-backed
group in turn and prints what it did — inserted, updated, unchanged, **kept
newer here**, refused — with every kept row named beside both values. It is on
this page because it is not about any one record kind, and it is below the
figures because it is a one-off control for the cutover rather than part of
what this page is for. The groups run one after another, never in parallel:
nine full sweeps of somebody else's API from one click is how a careful pass
turns into a rate limit, and the workspace is over its cap already. It takes
itself off the page once `AIRTABLE_RETIRED` is on.

**Eight tabs**: All systems · Bays · North Star · Research Twin · Retries ·
**Repairs** (added 2026-09-20, with the repair bridge) · **Recovery** (added
2026-09-23, `?tab=recovery`) · **MCP writes** (added 2026-09-24,
`?tab=mcp-writes`: every call to an MCP write tool, refused and dry-run ones
included, newest first, twenty to a page; a refusal is drawn plainly because it
is a guard doing its job, and only a write the store refused after every guard
passed is red). **The
three lane tabs are one component with a different lane**, because the handlers
are deliberately identical and a per-lane copy would drift the first time one of
them changed. All systems is the same component with no lane. Retries and
Repairs are the two halves of what happened *after* a failure — what the healer
retried on its own, and what the bridge changed in a workflow.

**Five figures**: open incidents (the failure metric, coloured above nought,
with the per-lane split), healed without a person (`Recovered ÷ (Recovered +
Exhausted)`, with retries still in flight excluded because they have not
finished), needing a person (exhausted retries **union** open incidents in a
non-retryable class — a union, not a sum, because an incident can be both), the
most recent incident, and retries in the last 24 hours. Then two charts —
incidents per week stacked by lane, and by class over the same weeks, so a shift
in *what kind* of thing is breaking is visible and not only how much.

**The error classes are a shared vocabulary as of 17 Sep 2026**, and three of
them are retryable: `NETWORK_TIMEOUT` (which includes a 429 — rate limiting is
the caller going too fast, not a billing problem), `MODEL_OUTPUT_INVALID` (new;
a model answers differently every run so a retry usually works) and
`UPSTREAM_5XX` (new, split out of billing: a server error is not a refusal on
credit). `BILLING_QUOTA`, `CONFIG_AUTH`, `SCHEMA_VALIDATION` and `UNKNOWN` are
not. **The sources disagree about spelling** — `error_counts` writes
`schema_validation`, the ledger and `retry_attempts` write `SCHEMA_VALIDATION` —
and both are normalised to one spelling, read off the live tables rather than
assumed. **A class this dashboard has not heard of keeps its own name** rather
than being folded into `UNKNOWN`: `UNKNOWN` means the handler looked and could
not decide, which is a different fact.

**`retries_attempted` on the incident payload is never displayed.** The healer
does not maintain it — attempts live in `retry_attempts` — so it is stale the
moment a retry happens. It stays inside the stored blob, because nothing drops a
field the engine owns, and it has no way onto the page.

**Severity and retryability prefer the incident's own answer**, falling back to
the class map only where the row carries none, and each says which of the two
answered for it. This code never contradicts a handler about an incident the
handler classified.

**Incidents are never deleted.** The ledger is read with `status=open`, so a
closed incident simply stops appearing — and deleting those would throw away
exactly the history time-to-resolve is computed from. A row a **successful**
read no longer returns is marked closed-since and keeps everything else it had.
A lane that refused touches nothing. And an incident is dated by **its own
`created_at`**, never by when this database inserted it: the insert time is a
fact about the resync, and preferring it would put every incident read in one
pass into the week somebody pressed the button.

Per-lane tabs add **this lane's workflows** — open incidents by workflow, then by
the node that actually failed, because the failing node is the useful unit — and
**the advice given**, every open incident's `self_healing_strategy` **in full**.
It is written as plain English for a person to act on and it is the most useful
text on the page; truncating it to a line would throw away the only part that
says what to do.

**The Retries tab is the self-healing loop's own record.** The healer runs every
five minutes and calls n8n's own retry endpoint with `loadWorkflow: true`, which
resumes from the failed node rather than replaying the run — which is why a
retry does not re-post Slack messages or re-write rows it already wrote. Backoff
is 1 minute, then 4, then 15, each randomised by a fifth; three attempts is the
cap and reaching it breaks the circuit deliberately.

Two things that tab must not overstate, and both shape how it is drawn:
**a retry that ran is not a retry that worked** — `Retrying` is genuinely
undecided, so it is excluded from the recovery rate rather than counted either
way — and **`Exhausted` is not always a failure of the system**: a pruned
execution lands there immediately and correctly, which is why `last_result` is
shown in full on every row.

**Retry now posts to the same webhook the schedule posts to**, and is recorded
the same way against the same cap; only `triggered_by` differs, so the button is
not styled or described as a different mechanism. It is disabled at three
attempts and at a row with no execution id, and the tooltip says which — the
circuit is broken on purpose and a person should look before it is asked again.
The browser never calls the healer: the request goes to this server, which holds
the URL, like every other outbound call.

**The Repairs tab is the repair bridge's record, and the way back from one**
(decision 2026-09-20, Destiny). `bha-repair-bridge` is a separate always-on
service: n8n's `Bays — Error Handler` classifies a failure, refuses the classes
no code change can fix and the three error handlers and the healer by name, and
posts a repair request to it; the bridge runs Claude Code headless against the
failing workflow and posts its result to `POST /api/engine/repair`, which lands
in `engine_repairs`. Nothing here calls the bridge and nothing here runs a
repair: this dashboard is where a repair is read and undone.

**The rule the tab exists for: nothing heals invisibly.** Every failure ends as
retried, repaired, or waiting on a person, and every repair shows the error, the
root cause, the exact change, and a way back. So:

- **A repair is repaired only where the bridge said so and a `version_after`
  came back.** The bridge having been *called* is not a repair, and a run that
  finished without a parseable result is `needs_human` rather than assumed to
  have worked — enforced in the bridge and again here, because a guard that
  lives only in the caller is not a guard. The five outcomes are `repaired`,
  `not_repaired`, `needs_human`, `skipped` and `error`, and a sixth is refused
  with a 422 naming it rather than filed under one of them: the vocabulary is
  what the two services share, and one drifting is worth an error.
- **`human_action` is on the row, not behind the click.** A repair that ended by
  naming what a person should do has already said the most useful thing it will
  say, and the demo case is the shape to copy — "select an existing credential
  and verify it, or create a new one", never silence.
- **A revert restores the workflow and is stamped only once n8n has taken it.**
  `reverted_at` is a claim about another system's state, so it is written after
  that system agrees; a refused revert leaves the row exactly as it was, because
  a row that says it was reverted when it was not is worse than no revert.
- **Four guards, and the answer names which one refused**: the outcome is not
  `repaired`, it has already been reverted, no restore point was recorded, or
  **the workflow's current version is no longer the one the repair produced** —
  which means somebody has edited it since, and a blind restore would throw
  their work away. That last one is the only guard that costs a live read of
  n8n, so it happens when somebody asks to revert rather than on every row of
  the list.
- **A restore needs the workflow, not a version id.** n8n's public API offers
  `PUT /workflows/{id}`, which replaces a workflow with a body you supply, and
  no endpoint that fetches a historical version by its id — a version id names a
  restore point without containing it. So a revert restores from the snapshot
  the bridge reads before it edits anything, carried on its result payload;
  where that snapshot is absent the button is **refused with that reason and the
  manual route named** (the workflow's own history in n8n), never drawn as a
  revert that happened. The restore also mints a *new* version holding the old
  content rather than resurrecting the old id, so the row records what n8n
  actually produced.
- **The revert is the one write to n8n in this application** and it is used for
  nothing else. `server/src/n8n.ts` holds it beside its reads, so every use of
  `N8N_API_KEY` stays in one file, and nothing there edits, activates,
  deactivates or deletes a workflow. Section 3 still holds everywhere else:
  workflows are read, never modified. **`active` is deliberately not sent** — a
  restore that switched a live workflow off, or on, would be a second change
  nobody asked for.
- **Five figures**: repairs this week, repaired and standing, needing a person
  (coloured), not repaired (coloured), and median time to repair with p95.
  **"Standing" excludes a repair since put back**, because a reverted repair is
  not a fix the engine currently has — and those two figures are counted from
  the rows on screen rather than from the summary the server computed before the
  revert, so the strip cannot disagree with the table under it. A skipped or
  errored attempt is left out of the duration figures: they take milliseconds
  and would read as repairs being fast rather than as most attempts never
  running.
- **`repaired` is not green.** A machine changed a live workflow, which is worth
  reading rather than celebrating, so it carries the accent rather than the
  healthy tone. Colour marks only what needs somebody: needing a person, and not
  repaired.

**A repair report may arrive as `body_b64`** (3 Nov 2026, Destiny): base64 of the whole JSON body, on `POST /api/engine/repair` only, up to 4 MB, because a report quotes the failed run and Render's firewall refused REP-5AFqtZQaeKFFiGqe-63850 three times for what it quoted. The bridge sends it that way.

**A settled fix is answered in its own card's thread** (20 Oct 2026, Destiny: "rather than dm me, let it
notify the proof inside the thread on the self healing channel"). n8n's `BHA — Self Healer Reports` posts
each repair card in #bha-self-healing; for a `repaired_pending` card it then calls
`POST /api/engine/repair/report-link` (`x-dashboard-key`, `{repair_id, channel, ts}`, retried; a 404 means the
bridge's own report has not landed yet), which writes `payload.report_link` and nothing else. `repairs.store`
keeps that link through every later whole-record report (the trace re-post, the settle), because neither
carries it. When the bridge's second report turns the row into anything else, `repairs.notifySettled` replies
in that card's thread as Bays, tagging Destiny, with the outcome, the proof, the incident's state and, when it
did not hold, what a person must do. No link, or a reply Slack refuses, posts in the channel itself with the
reason; both refused is logged loudly. Each settle is one `repair_settled_notified` event naming where it went.
The n8n workflow's **Post Quietly?** skips a follow-up report's own card, so the settle is said once, in the
thread. Never awaited by the bridge's write. `npm run test:repair-settle`.

**A repair's proof can be corrected** (20 Oct 2026, Destiny — INC-BAYS.CODEX-035). `correct_repair_proof`
(`server/src/mcp/incidentTools.ts`, write connection, no agent's scope) calls `repairs.correctProof`: it
replaces `verified_by` with the real evidence, appends a dated "Proof corrected" line to `change_summary`,
and keeps the old proof in `payload.proof_corrections`. **It never changes the outcome.** Built because the
bridge settled REP-YTpezWSOIN6TNYcX-43048 on execution 43198, a run that never reached the changed step;
the bridge itself no longer counts such a run (bha-repair-bridge fc70807: a later run proves a fix only if
it ran a changed node). Audited on `engine_mcp_writes`. The same function answers
`POST /api/engine/repair/proof-correction` (`x-dashboard-key`, logged on `engine_writes`), for when the
connector's tool list has not picked the tool up. `npm run test:repair-settle` check 8.

**The Self-healing tab is the scorecard** (19 Oct 2026, Destiny — D2.5: "If BHA is going to
be marketing that we have a self-healing system, we need to be able to back everything up with
numbers"). `?tab=self-healing`, `GET /api/engine-health/self-healing`, `server/src/selfHealing.ts`,
and the read tool `read_self_healing` (both connections, and in Bays' scope from the same day:
Bays is where people ask, so a figure it quotes is the page's figure). Week by week since the healer began
(21 Sep): **production runs** (webhook, trigger, sub-workflow; manual runs, the healer's retries and
the error handlers' runs are not workload) and how many failed; **real faults** against those
**counted apart** (`logstream.excludedReason`: tests, the simulator, a guard refusal), with a fault
raised by an alarm step counted as real, because the alarm reports something that failed upstream;
**every automatic fix**, counted once per incident wherever it was recorded (a healer retry that
recovered, including `RUN-…` rows that never opened an incident; a repair still standing, matched
to its incident by execution id, **never a TEST repair** (21 Oct 2026, D2: `fixApartReason` counts a
fix on a test or simulator workflow, a `REP-TEST…` row or an incident counted apart as
`automatic_fixes_counted_apart`, after REP-TEST-SETTLE-1792444500 inflated a week from 1 to 2); a recovery-watcher re-run; a polling one-off closed by itself);
**how each real fault closed** (engine, cleared on its own, person, policy, or not recorded before
2 Oct, and a close the ledger did upstream is the engine's only where a fix is recorded against
it); still open; and time to fix as p50/p95, engine and person apart, closes from 2 Oct only. The
engine share leaves policy and not-recorded closes out and names them. It also shows how the healer
routed each failure, from the `self_healer_routed` events `BHA — Self Healer` posts from 19 Oct. A
read. `npm run test:self-healing`.

**A person can mark an incident a test** (19 Oct 2026, D2.5; migration 83, `test_reason`,
`test_marked_by`, `test_marked_at` on `engine_incidents`). `close_incidents` takes `test: true`,
and `mark_incidents_test` (write connection, no agent's scope, `confirm: "MARK <n>"` or
`"CLEAR <n>"`, a reason) marks or clears incidents already held. Only this dashboard's copy
changes; nothing goes to the ledger and nothing is closed or reopened. The scorecard counts a
marked incident apart (`marked_test`), so a probe a person closed is not counted as a person
fixing a real fault. Logstream does not read the mark yet. Migration 84 marked five past closes from their own close reasons
(INC-BAYS.AGENT-043, AGENT-050, CODEX-030, INC-NS.AGENT-065, AGENT-066).

**The healer skips what threw on purpose** (19 Oct 2026, D2.5). `BHA — Self Healer`'s Decide Lane
routes a guard refusal (`Raise Refused Ask/Click`), a TEST or simulator workflow, and a deliberate
alarm step (`Raise …`, `Assert …`, `Stop On …`) to skip: the error handler still raises each one
and opens its incident, but a retry repeats the alarm and Claude Code editing it would silence it
rather than fix the fault upstream. A person's Retry now is never skipped for this. Record Route
posts every route to `/api/engine/events` (`self_healer_routed`), so skips are counted, not lost.

**LogStream end to end, proved on real Submit Actions runs** (10 Nov 2026, Destiny: "build a way that enables you do this whole testing, end to end, without me manually submitting"). `server/src/logstreamE2e.ts`, `server/src/mcp/logstreamE2eTools.ts`; `test_logstream_e2e` (write connection, no agent's scope, refused on any agent token, Destiny or Jason, confirm `TEST LOGSTREAM`, audited kind `codex_test`) and the same handler at `POST /api/engine/logstream-e2e` (`x-dashboard-key`). It calls n8n's `Engine — LogStream E2E Runner` (LWtwMfFyuV07sC5B, Engine Evals, `POST /webhook/logstream-e2e`), which builds one TEST log-form action shaped as the Front Door hands it over and runs Submit Actions without waiting. One step per call for one run label: `submit` (a typed log, summary and transcript, so nothing is scraped; cases `relog_undeclared`, `local_only`, `silent_failure`), `answer` (Complete & Send on the re-log case's parked row with the earlier-work answer), `judge` (the Codex row, the parked row and the run's card read back, including the suggestion on the Approve button), `status` and `cleanup` (only rows whose Session URL starts `https://otter.ai/u/TEST-LOGSTREAM-<run>-`: Codex and parked rows via `mirror.deleteRow`, Jason's cards and parked notices in #bha-log-reviews; a row with a pay note is never touched). Jason sees the TEST cards until cleanup. Nothing is approved; the Approve click itself is not tested. `npm run test:logstream-e2e`.

**SOP-aware LogStream, first pass** (11 Nov 2026, Destiny; Jason in #bha-coordination C0ASMPYQLG3 1794358900.575569, DW-1794360920781-MZAJ). `server/src/sopCheck.ts`, a two-minute timer and `POST /api/engine/sop-check` (`x-dashboard-key`, `{submission_id, dry_run}`). One SOP, one rule: SOP -- vFarm Hardware Modularity and Swapability (d796bc63-fc33-4315-8dd4-66f4ec173102) applies to a Codex log that touches VFARM_HARDWARE or names LOOP-1790541544543-8E8D, logged on or after 11 Nov 2026 (the SOP's date; an older log is never judged by it), and its first must_have is that every part swap the log reports has a service entry (old part, new part, reason). `evaluate` is plain text matching, pure: a sentence naming a swap and a part, not planned, ordered or not done, with no service entry anywhere in the log, is a conflict. A conflict writes `SOP Conflict` = SOP_CONFLICT, `SOP Conflict SOP ID`, `SOP Conflict Evidence` before anything goes to Slack, then asks the log's author in their log channel (`Builder Channel ID`) in Jason's words; their first reply in that thread is saved as `SOP Deviation Reason` (with By, At, Link) and thanked. Every log checked carries `SOP Check`. **It flags, never blocks pay** (Jason's ruling). A question Slack refuses is stored, raised (`sop_conflict_prompt_failed`) and asked again on the next pass. The Codex entry, and so Pay Tracker's Open, shows the conflict and the reason. Events `sop_conflict_flagged`, `sop_deviation_recorded`. `npm run test:sop-check`.

**`delete_slack_messages`, the engine's own posts taken down** (10 Nov 2026, Destiny: "a tool that lets you delete messages, like all the test logs and whatever"). `server/src/slackDelete.ts`, `server/src/mcp/slackDeleteTools.ts`, write connection only, no agent's scope, refused on any agent token, Destiny or Jason, audited kind `slack`; the same handler at `POST /api/engine/slack-delete` (`x-dashboard-key`). Only posts by an engine bot (Bays, North Star, Research Twin, found by `auth.test` on each token) can go, each deleted with the token of the bot that posted it; a person's message is listed as not ours and never touched. Named by `messages` (permalinks or `{channel, ts}`) or a search (`channel`, `contains` of 3 characters or more over text and blocks, thread replies included, `since_hours` 24 by default and 168 at most); `with_replies` also takes the bots' replies under each post. Without `confirm` it is a preview with `confirm_with`; it deletes only with `confirm: "DELETE <n>"`, n the number found now, 50 at most. Every post's whole text goes on the audit line (`before`) before it is deleted, and each run is one `slack_messages_deleted` event. `npm run test:slack-delete`.

**Genie's posts, and long Slack files** (21 Nov 2026, Destiny: Genie answered Ahad that it "couldn't find" a report attached to his own message). `delete_slack_messages` also takes down Genie's posts: this server holds no Genie token, so `slackDelete.ts` asks Genie who it is and to delete its own post on `POST /api/genie/delete-message` (the inbound key, as `post_channel_message` asks it to post); if Genie cannot be asked its posts read as not ours. `read_slack_file` takes `offset` and returns `next_offset`, so a file past 30,000 characters can be read whole. `POST /api/engine/file-text` (`x-dashboard-key`, `{name, content_type, bytes_b64}`, 15 MB) runs `extractFileText` on bytes Genie downloaded with its own token and returns the text: Genie's `slack_file_read` uses it for PDFs and Word files, so the three readers share one extractor. It stores nothing and logs the name and size only.

**The record check: a file is a claim, the record is the fact** (21 Nov 2026, Destiny: Ahad's evidence report named a Decision Watch that does not exist and a sign-off nothing was waiting for, and Genie repeated it). `server/src/recordCheck.ts`, `POST /api/engine/record-check` (`x-dashboard-key`, `{ids}`, `body_b64` accepted, 60 ids a call, reads only, one `read` line on `engine_writes`, kind `record_check`). For each id it answers what is held: a loop (what, status, owner, lane, the end of its Progress Note), a Decision Watch (decision, status, owner, what is owed), an incident (summary, open or closed, who closed it; the dashboard's copy of the ledger), a Codex entry, an evidence document, a pattern candidate, a backlog task or a build pattern. `on_record: false` means no record has that id, and `closest` names the record of the same kind that ends the same way (a loop or watch) or starts the same way (a Codex entry or pattern). An id of any other shape is `on_record: null`, not checked, never missing. Genie's `slack_file_read` sends the ids it finds in a file here and carries the answer as `records_check` before the file's text; only the ids travel, never the text. `npm run test:record-check`. **An evidence document reads "saved document, proof <proof_type>"** (30 Nov 2026, Destiny), or "test document", never "held": on 29 Nov Genie read "held" as pending and told Jason it could not confirm the proof in EV-1795974886289-DN7G. Its proves line goes up to 600 characters. CI runs the test (unit job). **`edit_genie_message`** (write connection, no agent's scope, refused on any agent token, Destiny or Jason, a reason, preview until confirm `EDIT <ts>`, audited kind `slack`, one `genie_message_edited` event) corrects one of Genie's own posts in place: exact passages replaced in its text and every string of its blocks (`genieEdit.applyEdits`, pure), sent through Genie's post-card route with `update_ts`; a find not in the post refuses the call. `POST /api/engine/genie-message-edit` (`x-dashboard-key`) is the same handler.

**The log form tells a builder what to fix, and that is provable from here** (21 Oct 2026, Destiny —
INC-BAYS.CODEX-036: Kavin swapped Session URL and Description, the title reached the Loom scraper).
In `Bays — Submit Actions`, a submission whose Session URL is not a full otter.ai or loom.com link (or
whose Description is empty) never reaches the scraper: `Delete Original Form 2` (continues on error,
so a form already gone still lets the note go) and `Send Validation Error to Builder` post a normal
message in the builder's log channel tagging them ("needs a fix", the field and what to do), and
`Assert Builder Told of Fix` fails the run if Slack refused it. **`test_submit_log`**
(`server/src/submitLogTest.ts`, `server/src/mcp/submitLogTestTools.ts`, write connection, no agent's
scope, Destiny or Jason, confirm `TEST SUBMIT LOG`) proves it without anyone posting in Slack: it calls
n8n's `Engine — Submit Log Field Check Runner` (jENz4iq1Br6TRlEz, Engine Evals,
`POST /webhook/submit-log-field-check`, x-dashboard-key), which builds one deliberately broken
submission (`swapped`, `not_a_link`, `missing_description`) shaped as Bays — Front Door hands it over
and runs Submit Actions the Front Door's way, refusing anything that would pass the check; then the
run is read back from n8n (`n8n.recentExecutions`, `executionDetail`) and judged node by node
(`judge`): refused by the check, note posted with Slack ok, the note says what to fix, the assert ran,
and nothing past the check ran. The note is a real post in the channel given. It does not prove the
Front Door's signature check. `POST /api/engine/submit-log-test` is the same handler, for when the
connector has not picked the tool up. Audited on `engine_mcp_writes` (kind `codex_test`).
`npm run test:submit-log`.

**The weekly engine health report** (19 Oct 2026, Destiny — D2.7). `server/src/healthReport.ts`
computes it and nothing else does; `GET /api/engine/health-report` (`x-dashboard-key`, logged as
`read`, `?now=` for a rerun of an earlier week) returns the data and `slack_text`. n8n's
`Engine — Weekly Health Report` (`zSpMkCukUzlxubmh`, folder Engine Self-Healing, Lagos time) asks
for it every Monday at 07:00 and posts it as Bays in #all-bayshorizonnetwork (`C0A90TS44T1`); its
manual trigger posts the same report only to Destiny, marked TEST. Slack's `ok` is read, a refusal
fails the run into `Bays — Error Handler`, and a posted report is one `engine_health_report_posted`
event. The report covers the last full week (Monday to Sunday, UTC) against every week since 21 Sep:
reliability with the dated drop in failure rate, self-healing, Codex logs per person (submitted,
approved, approval rate, rejected, waiting), open loops per person (open, closed, close rate, closed
last week), the three agents (asks, delivered, completed, median reply), build patterns and SOPs
with their growth, and a week-by-week line. It lists no open incidents. SOPs are read from BHARAG,
and a read that fails says so instead of printing nought. `npm run test:health-report`.

**The report reviews the twins too** (19 Oct 2026, Destiny — LOOP-1792016378151-RYHY, Jason's ask
of 14 Oct for a standing record of the twins' hits and misses). Section 6, *Twin review*, covers
the last week only. North Star is checked against the loop board: every loop id its answers
named, and whether that loop's status changed (the status record, never a mirror line) after it
was first named and before the week ended; a loop named three or more times that never moved is
listed. Research Twin and Genie are judged on their own recorded outcome and delivery; nothing
grades what an answer said. The same review is filed once a week into BHARAG's codex workspace
(where Bays searches) as `Twin Critique: week of …` (`source_type` `manual`, `content_type` `doc`, BHARAG's own vocabulary; `metadata.doc_type` `twin_critique`), through the
write guard: `POST /api/engine/health-report/twin-critique` (`x-dashboard-key`, `dry_run`, `now`),
which n8n calls after the scheduled post lands. The document id is kept in `meta`
`twin_critique.<week>`, so a repeat files nothing.

**The Recovery tab is "Waiting on a dependency"** (2026-09-23, Destiny). The
watcher's switch at the top — on or off, who flipped it last, and a sentence
where `RECOVERY_ENABLED=false` overrides it rather than a button that silently
does nothing. Then **one card per dependency** — Anthropic, OpenRouter, Slack, Google,
BHARAG — with its state from the last probe (OpenRouter's `remaining_usd`
beside it) and every incident waiting on it: workflow, failed at, error class,
status and **Re-run now**, which runs the same per-incident steps a batch does
for that one incident, ignoring the probe, as a batch of one with its own
summary. A dependency nothing waits on is still drawn: a probe saying Slack is
down matters before anything has failed on it. Then **the last batch, read from
the runs its Slack summary carried**, so the page and the channel say the same
thing; what the next tick would do, with the incidents passed over and why; and
every settled recovery. `failed_again` is the one red, `data_gone` amber;
`recovered` is the accent, not green, the same rule Repairs follows.

Every figure on the page follows the same five rules the twins' pages follow: a
percentage carries its denominator, no duration is ever a mean (p50 and p95),
every card says what it excludes, nought is a number and an unread lane is a
sentence, and colour marks only a genuinely bad direction — open incidents above
nought, exhausted retries above nought, critical severity.

### vFarm — Early Access
**Built 2026-09-20, Destiny.** Two tabs, and the split is the point.

**Overview is unchanged and still says the page is not wired up.** Nothing on
the rack has ever written a row here, so the live-readings table, the lifecycle
timeline and the readiness panel are still gone and the sentence explaining why
is still the whole of that tab. The funnel arriving does not make the rack
instrumented, and a tab that quietly started implying it did would be the thing
section 2 forbids — which is why Early Access is a second tab rather than a
replacement for the first.

**Early Access is the funnel's receiving end, as a small CRM.** Since
2026-09-23 every lead is a Form A lead posted by Hardik's n8n tracker to
`POST /api/engine/vfarm-leads` (section 4), and **clicking a lead opens every
answer it gave**, grouped by subject in the form's own order under headings
that are this dashboard's, not the form's own section titles, which nothing
here can read. A lead from the superseded public route says it has no Form A
answers. The "never announced" marker is shown only on those old-route leads:
a Form A lead is announced by the tracker, never from here. A summary row
(leads, last 7 days, last 30 days, new against contacted), then the leads newest
first: date, name, email, organisation, where they came from, status, notes.
Status and notes are editable inline and nothing else is. An edit lands on
screen first and is put back if the server refuses it, and the summary counts are
recomputed from the rows on screen so the strip cannot disagree with the table
under it — which is the reconciliation bug the record pages already learned once.

**A repeat email is a neutral tag, not a warning.** Somebody asking twice is a
real signal and not a fault, so it gets no colour: amber and red are for a
genuinely bad state, per section 5.

**A lead that was never announced in Slack says so on its row.** It is the one
thing about the row a reader cannot see anywhere else, and it is exactly what
somebody needs when they are wondering why they missed one.

**It is a record to read and annotate, and nothing more.** No export, no email
sending, no bulk action beyond copying addresses out. The moment this page could
email somebody it would need to know who had already been emailed, and that is a
second system, not a tab. Nothing on it is a commitment: a row says a person
filled in a form.

### vFarm — Early Access as a CRM (2026-10-15, Destiny)

**Rebuilt on CRM standards** (Destiny: "that's what it is, a CRM"), from what Pipedrive,
HubSpot, Attio, Close and Folk share. It replaces the status bar (new / contacted / qualified /
archived), which answered nothing the stages did not.

- **A board and a list of the same leads.** Five columns, worked out from the row and never
  stored (`src/data/leadPipeline.ts`, `pipelineOf`): **Interest** (Stage 1), **Invited**
  (Stage 2, no Intake-2 yet), **Spec received** (Intake-2 in), **Paying** (Stage 3, the
  placeholder) and **Closed**. `?view=list` is the list; `?lead=<id>` opens a record.
- **One record page per lead**: contact, attribution and Form A on the left; where it is, the
  move buttons, the next step with its due day and the timeline in the middle; Intake-2 and the
  five checks (always open) on the right. The timeline is built at read time from Form A, the
  stage moves, every Intake-2 email, the follow-ups, the answers and `activity`.
- **`activity`** (migration 78) is the append-only record of what a person did here: a note,
  a next step set or cleared, a close, a reopen. Each write changes the row and appends its
  line in one statement. `POST /api/vfarm/leads/:id/{note|next-step|close|reopen}`, behind the
  cookie.
- **Closing needs a reason**: Unresponsive, Not a fit, Timing, Price, or Other with a note.
  A closed lead gets no Intake-2 follow-ups, cannot be moved or sent an invite, and has no
  next step. **A buyer who answers Intake-2 after the close opens the lead again**, and the
  timeline says why.
- **No owner field**: the dashboard has one login, so an owner would be a name nobody checks.
  Per-person sign-in would be the fix and is a scope change, not built.
- `status` and `notes` stay on the table, unread except as one line of history on the
  timeline. `npm run test:intake2` pins the CRM writes (check 10e).
- **Simplified the same morning** (15 Oct 2026, Destiny: "I can't tell stage 1 from 2 from 3
  clearly"). The columns lead with his stage numbers (Stage 1 · Interest, Stage 2 · Invited,
  Stage 2 · Spec received, Stage 3 · Paying, Closed). **On screen Intake-2 is Form 2**; the
  code, columns and events keep their names. The days-in-column figure and its limits, the
  next step, the Open and All filters and the five-checks card are gone from the page (the
  next-step route stays, unused). A lead's page reads top to bottom: where they are and the
  one action, the **follow-up tracker** (Form 2 sent, reminder 1, reminder 2, marked
  unresponsive, each done, due on a date, or stopped), their Form 2 answers, their Form A
  answers (open on Stage 1, folded after), then notes and history. The list's `follow-ups`
  column and each board card carry the same line. **`FOLLOW_UP` moved to
  `src/data/intake2.ts`** so the sweep and the tracker read one set of numbers;
  `followUpPlan` mirrors the sweep's spacing.

### vFarm — Gates (2026-10-09, Destiny — LOOP-1791479575963-7S0O)

The Stage 1 lab validation, the Stage 2 pilot checklist and the 5-rack pilot
offer: Jason's three v1 contracts (Codex 6120a262), held in `engine_vfarm_gates`
(migration 62) under the contract's own field names. The full account is
`docs/contracts/vfarm-gates.md`; the rules that must not be broken are these.

**One function writes them: `vfarmGates.writeGate`.** The MCP tool
(`write_vfarm_gate`), the engine route (`/api/engine/vfarm-gates`) and the test
all call it. Never add a second writer, and never write the table directly: the
two hard gates live there. Stage 2 stays `planned` until its Stage 1 is
`passed`; an offer cannot be `offered` or `signed` without a Stage 2 row tied
by `stage2_ref`.

**Every change is a row and an event in one transaction.** `engineEvents.record`
takes the transaction's client for this. The event names are Jason's, in upper
case (`VFARM_STAGE1_STATE_CHANGED`, `VFARM_STAGE2_STATE_CHANGED`,
`VFARM_CHECK_UPDATED`, `VFARM_OFFER_STATE_CHANGED`); do not rename them.

**Stage 1 is passed only when all four checks are passed** (Jason, 9 Oct 2026).
`writeGate` refuses `status: passed` on a Stage 1 while any check is `pending`
or `failed` (`checks_not_passed`), reading the record as it would be after the
write. So a check failed in the same call is refused, and so is a check that
stops passing on a record already passed unless the status moves back in the
same write. `pending`, `passed`, `failed` is the locked check vocabulary.
**A dry run posts no alert**: `alerts` is empty and `alerts_would_send` lists
what a real write would post. A refused write posts nothing and writes nothing.

**Three checks are recorded by a person, and nothing may say otherwise.**
Root-zone moisture, airflow velocity and early disease detection have no sensor
yet; `source: "sensor"` is refused on them. Moving a check into `SENSOR_BACKED`
is the whole change when a sensor lands.

**The tab reads; it does not write.** Nobody fills in a gate, a threshold or a
price from this dashboard on Jason's behalf, and an empty section says nobody
has written one. A fixture is labelled on every row it appears in, and
`delete_vfarm_gate_fixtures` is the only delete there is.

**The gates keep themselves current** (second pass, same day):
`server/src/vfarmGateAuto.ts`, a sweep every two minutes. A record that names
its farm (`monitoring_farm_id`) takes canopy climate, and root-zone moisture
once the crop profile holds a soil-moisture range, from the Monitoring Twin's
live verdict, and its growth stage from the crop day; a silent feed changes
nothing. While a Stage 1 is in progress its owner is sent one card per check no
sensor covers, with Passed and Failed buttons (asked again after 48 hours,
three times at most). When all four checks have passed, Jason is sent a card
proposing Stage 1 as passed: **a status is proposed, never set**. The cards
(`engine_vfarm_gate_prompts`, migration 63) reuse the approval card's two
action ids, so n8n's Front Door forwards a click unchanged, and
`/api/engine/approvals/decide` hands an id starting `VFP-` to
`vfarmGateAuto.decide`. Every write still goes through `writeGate`. The tab's
read is `vfarmGateAuto.scoreboard()`: the three-step strip from the newest real
record of each kind (a fixture never stands there) and each record's numbers.

**A Stage 1 record is tied to one physical rack** (26 Dec 2026, Destiny —
LOOP-1798235330010-K5JB; Jason's A3, C0ASMPYQLG3 1798234757.000479):
`monitoring_cabinet_id` beside `monitoring_farm_id`. A farm can hold two
cabinets, so a farm id alone judged one rack with the other's sensor and with
water probes. With a cabinet set, only its sensors count, the twin never records
a check (`person_decides` in `writeGate`), and `vfarmGateSources.sourcesFor`
lists what feeds each field, what is left out and what is blind, on the Gates tab
and in `get_vfarm_gates`. `npm run test:vfarm-gates` check 11.

**The contract's field lists are fixed.** A change is a new Architect Answer
from Jason, then an edit to `FIELDS` in `vfarmGates.ts` and to the contract
doc, logged here.

### Genie and vFarm, pushed as it happens (2026-09-29, Destiny — D3 / HMJV)
**Genie is a real page and vFarm's Overview is real, with Devices and Alerts
beside Early Access.** Both systems **push**; nothing here polls them and there
is no resync button. `server/src/systemFeeds.ts`, migration 40, three routes
under `/api/engine` with the same `x-dashboard-key`, each logged on
`engine_writes`:

- `POST /api/engine/genie-events`: Genie's own service-callback envelope, sent
  for every ask, plus `question`, `source`, `duration_ms` and `handoff`.
  An upsert on `eventId`. The page shows one row per `requestId` (the latest
  event). `satisfied` → Answered, `max_iterations_reached` → Incomplete,
  `.failed`/`error` → Failed.
- `POST /api/engine/vfarm-alerts`: vFarm's `vfarm.alert.v1` envelope exactly as
  built, one row per `devices[].event_id`.
- `POST /api/engine/vfarm-snapshot`: `vfarm.snapshot.v1` every three minutes
  (farms, devices, open alerts, alert-pipeline health). **Absence is read only
  inside the farms a snapshot lists**: a device it stops listing is marked
  gone, and an open alert is marked cleared. An older snapshot than the newest
  held is a 409. **A real farm a real snapshot leaves out is marked not listed**
  (24 Oct 2026, Destiny — D2; migration 90, `engine_vfarm_farms.unlisted_at`):
  the twin judges nothing on it (no feed-silent incident; Vfarm_01 held one for
  two days while v-farm kept arriving), its devices read GONE, `listed: false`
  and an absent evidence status saying vFarm no longer lists it. An incident
  whose farm or device vFarm stopped listing closes as **not listed**
  (`closeReason`, retry state `not_listed`, a person's close on the self-healing
  scorecard), never "cleared", because it did not recover. Listing it again
  lists it again. `npm run test:vfarm-unlisted`.
- `dry_run: true` on any of them runs every check and write and rolls back, so
  a payload can be proved without a test row on a live page.

**Online and offline follow vFarm's `devices.status`** (20 Oct 2026, Destiny, from Jegan's
handover of 19 Oct: vFarm keeps it current with a 180 s presence backstop, and cameras never
stamp `last_reading_at`). Offline is not reporting; online is reporting unless the device reads
and its last reading is over 15 minutes old; with no status it is `last_reading_at` in the last
15 minutes, as before. The Monitoring Twin's `freshness` and UN9D's `observed_time` follow the
same rule (`npm run test:un9d`). **A switch, pump, valve or light is judged on presence** (21 Oct 2026,
Destiny): online is LIVE aged from `last_seen_at` whatever its last reading, because these report only
when they change state (`REPORTS_ON_CHANGE`). **Every sensor reading is kept as history** (21 Oct 2026, Destiny — LOOP-3ASC sensor side,
DNQO's traces; migration 87, `engine_vfarm_readings`): one row per farm, device, metric and
reading time, written with the snapshot (`readingRows`), a repeat stored once. The twin's read
carries `reading_history` per farm. `npm run test:vfarm-readings`. **A device is one row per farm and name** (migration 86):
two farms may send the same device names without overwriting each other, and each device carries
`name_shared_with`, the other farms holding that name. Before the first push,
each tab says what is missing and who wires it, and draws nothing.
The contracts handed to the builders are `docs/contracts/genie-events.md`
(Kaiqi) and `docs/contracts/vfarm.md` (Jegan and Kavin).

**Genie's page is level with the twins', and all three filter by who asked**
(2026-10-05, Destiny). The first real Genie ask landed that day and the page
read thin beside North Star and Research Twin. **An ask opens in a panel**, the
one a North Star ask opens in, never as a row unfolding inside the table. The
Asks tab shows **one month at a time** with an outcome filter (All · Answered ·
Incomplete · Failed · Handed to a twin), a **From** picker over the event's
`source` and a search; **the strip is computed from the month's rows on the
page**, with the server's own arithmetic, so it and the list are about the same
asks. Statistics is the shared `RecordStatistics` tab — every month held, the
month against the one before, and the CSV export — on a new stat kind
**`genie`** in `server/src/stats.ts` (asks, answered rate, failed rate, handed
to a twin, time to answer p50; dated by `occurred_at`). The three cards the page
brings (outcome by week, by lane, by source) are **over every ask held** and
their footnotes say so. `/api/genie` now sends the answer whole (20,000
characters, was 600) because the panel shows it.
**North Star and Research Twin carry an "Asked by" picker** over the row's own
`Asked By System`, each option counted over what the other filters leave; the
outcome counts follow the picker. It is `FacetPicker`, moved from the Candidates
tab into `components/ui` so the four pages share one control.
**Bays' helper calls to North Star are rows from 5 Oct**: Bays used to call
North Star as an n8n sub-agent, which skipped the Front Door and Agent Delivery,
so nothing after 29 Sep was recorded while North Star ranked loops every
morning. The n8n workflow `North Star — Recorded Helper Ask`
(`SZGkCtLkQbqO0yW8`, Bays' tool `Rank_With_North_Star`) writes each one to
`ns-asks` with `Asked By System: Bays`, `Source: bays_helper` and `Asked For`
(what the call was for); the page reads the last two as `asked_via` and
`asked_for` and says "helper call for …" on the ask. **Two new sources on
`bays-asks`**: `scheduled` (one row per scheduled task run, written by
`Bays — Record Scheduled Run`, `lIQmC333fz2TAcXX`, with `Task Name` and `Task
Outcome`) and `dashboard_panel` (the Ask Bays panel, from `Bays — Agent
Delivery`). **Close-outs are Genie's third tab** (2026-10-15, Destiny — Kaiqi's handoff
spec, genie-subagent-closeout-dashboard.md): Asks · Close-outs · Statistics.
When somebody presses the coding subagent's button on an incident in Slack and
it finishes, Genie posts one `genie.subagent.closeout` event to the same route,
keyed `closeout:{incidentEntityId}`. `genieData()` returns them as `closeouts`
(newest first: when, the INC id from `response.incidentEntityId` linking to
Engine health, who pressed by name from Builder Profiles else the Slack id,
`response.status` as Self healed or Skipped, `response.pullRequestUrl`). They
stay out of the asks, as every `genie.subagent.%` event already did. Before the
first one the tab says none has arrived. A read.
**Bays has its own page from the same day** (2026-10-05, Destiny): `/bays`,
first in the Systems group, Asks and Statistics in the shape the twins and Genie
have. `GET /api/bays` (`server/src/baysAsks.ts`) reads `engine_bays_asks` and
changes nothing; the answer is cut at 6,000 characters for the page and
`answer_chars` says when it was. The picker that matters is **From** (Slack,
Scheduled task, Ask Bays panel). Filters: All, Answered, Tool issues, Failed,
Not delivered. **A scheduled run whose Delivered is "Nothing posted" is not an
undelivered reply** and is left out of that figure. Statistics is stat kind
`bays` (asks, failed rate, tool-issue rate, not-delivered rate, response p50).
Ask Bays stays the chat; this is the record.

**Bays schedules reminder posts** (2026-10-05, Destiny).
`server/src/mcp/reminderTools.ts`, migration 59, `engine_scheduled_posts`; three
tools on the write connection and in Bays' scope: `schedule_reminder`,
`list_reminders`, `cancel_reminder`. **Slack holds the message**
(`chat.scheduleMessage` as the Bays bot, `SLACK_BAYS_BOT_TOKEN`) and posts it,
so it goes out whether or not this engine is up on the day; the text is fixed
when scheduled. **The confirmation is held on the server**: without
`confirmed: true` nothing is scheduled and the answer is the exact text, place
and time for Bays to show the person. `post_at` must carry its own zone (a bare
time is refused, because UTC here and Lagos to the person are an hour apart),
at least 2 minutes and at most 120 days ahead; channels only (C…/G…). A row
this dashboard cannot record is taken back out of Slack, and where that fails
too the answer says so with `raise: true`. Cancel is for the requester, Destiny
or Jason. **A reminder whose time has passed is "handed to Slack", never
"posted"**: the Bays bot cannot read a channel back. The Bays page's third tab,
Reminders (`GET /api/bays/reminders`), lists them; every call is on
`engine_mcp_writes` (kind `slack`).

**Agent maturity has an Evals tab** (2026-10-05, Destiny), `?tab=evals`, and an
open run is `&run=<Run ID>`. `GET /api/eval-runs` (`server/src/evalRuns.ts`)
lists every run in `engine_eval_runs`, newest first: cases passed, the split by
agent, the failed case ids, and whether the run has finished. With `?run=` it
answers one run case by case, failed cases first, each repeat with its checks
and its answer (cut at 4,000 characters, and saying so). The rules are the
scorecard's: a case passes only if every repeat passed, and a run still writing
is marked in progress and is never the "latest finished run". A read and
nothing else; nothing here starts a run.

**Data governance: retention and the BHARAG write guard** (2026-09-29,
Destiny — Agent Upgrade Plan 5.4 and 5.5). `server/src/dataGovernance.ts`,
migration 42. **Retention clears personal text and keeps the row**: after 180
days a CST turn loses its message, reply, number and name, a Genie ask its
question and answer, and a North Star, Research Twin or Bays ask its Question,
Answer and Answer Summary; after 365 days an Early Access lead loses its name,
email, organisation and form answers. Dates, counts and outcomes stay, so every
past figure still adds up, and incidents and engine history are not touched.
A weekly in-process job applies it (checked every six hours against
`meta.retention.last_run`), and `POST /api/engine/retention/run` runs the same
code on demand — `dry_run` rolls back, and only a dry run may pass `as_of` to
pretend it is a later date. Changing a period is a change to `RETENTION` and a
BUILD_LOG line, never a setting. **Every write-back into BHARAG goes through
the guard**: an agent's Q&A (`kind: qa`) only when its outcome is Answered,
secrets redacted by shape wherever they appear, a `source` tag required and
stamped into the metadata with the run id. The dashboard's own ingests call it
in-process (`bharag.ingest`); n8n's ingest nodes call
`POST /api/engine/bharag-guard` and ingest the title, content and metadata it
hands back, skipping the ingest when `allow` is false. Every decision is a row
in `engine_bharag_guard`, counted on the Agent maturity page.
**The content may be sent as `content_b64`** (base64 of the UTF-8 text, 15 Oct
2026): Render's edge filter blocks a body that reads like a shell command
(`curl https://…`) before it reaches this server, which is how Kaiqi's playbook
was refused twice and reported as "the guard did not answer". `Bays — Guarded
BHARAG Ingest` sends it that way; plain `content` still works. **The whole body may
come as `body_b64`** (3 Nov 2026): the title quotes the question, so `content_b64` alone did not
get a North Star ask past the filter.

**The Customer Service Twin joined the same day** (2026-09-29, Destiny), fourth
route, same rules: `POST /api/engine/cst-events`, `cst.event.v1`, migration 41,
`engine_cst_turns`, contract `docs/contracts/cst-events.md` (Ahad). One row
per customer turn keyed on CST's own `correlation_id` (`turn_id`); a
`cst.turn` event and a `cst.delivery` event land on that row in either order,
each touching only its own columns, and **a delivery never moves backwards**
(Twilio's callbacks arrive out of order). **The whole record is kept** —
message, reply and number (Destiny) — with the list showing the last four
digits and the row the rest. **Delivered is the page's one coloured figure**,
over turns that carry a delivery status (voice and web have none, and say so);
refused, unknown caller and escalated are guards and hand-offs doing their job
and stay neutral. A delivery whose turn has not arrived is shown as "turn not
received" and left out of every figure. **Home's Genie and CST tiles count
their pushed rows** and say "Not connected yet" only until the first one lands.

**Media Twin's first tab is Doctrine** (2026-09-30, Destiny — HMJV's third
section, the one Hardik owns). `POST /api/engine/media-doctrine`, same key,
migration 43, `engine_media_doctrine`, contract
`docs/contracts/media-doctrine.md`. One `media.doctrine.v1` record per change
to a doctrine or contract Hardik owns (B93H, TSNR, OWLG, …): doctrine id,
version, previous version, change type (created / amended / superseded /
retired), summary, contract ids, default patterns, the claim-level maturity
states it sets, who approved it. Keyed on `change_id`, and `(doctrine_id,
version)` is unique. **No silent edits, enforced**: a repeat with identical
content is unchanged, a repeat with different content or a second record for a
version already held is a 409 — a correction is a new version that supersedes
it, OWLG's own rule. The page shows the version in force per doctrine (its
newest change) and every change, newest first; maturity states are drawn
neutral, because NOT_SAFE_TO_CLAIM is a rule doing its job, not a fault. Home's
Media Twin tile counts doctrines tracked once the first record lands. Media
Twin's clips and weekly platform report are not on the page and it says so.

**A draft's live post is recorded on the draft** (6 Nov 2026, Destiny). `POST /api/engine/media-posts/:id/posted` (`x-dashboard-key`), `mediaPosts.recordPosted`: `platform`, `posted_id`, `posted_url`, `dry_run`. `record_media_post_link` (write connection, no agent's scope, Jason or Destiny, audited) is the same function for a post made by hand; a link already held is replaced only with `correction_reason`, the old one kept on `posted_history`. Only an approved platform, and one not already marked (`not_approved`, `already_posted`), so a second run cannot claim a second post. One `media_post_published` event. n8n's `Media Twin — Post Approved Draft` is the only caller: it is unpublished, a person starts it for one draft, and **Approve never reaches it**, so Jason's gate (a Codex entry and an explicit 'approved for automated reuse' mark before Approve posts live) stands as written.

**`approve_media_post`** (25 Nov 2026, Destiny): Approve from the dashboard connection, the same `mediaPosts.decide` the card's Approve reaches (claim rules again at the click, then the platform posts live and its link lands in the card's thread), for one or more platforms of a draft. Then each card is rewritten without its buttons, saying who approved it and when; a card Slack will not rewrite never undoes the approval and the answer says so. Jason or Destiny, refused on any agent token, `dry_run`, audited kind `media_posts`.

**An X post is at most 5 tweets, and an approved post that never went out can be edited** (7 Dec 2026, Destiny — MTP-1796661143193-FX9G: the Media Twin wrote 6 tweets, Jason approved, and n8n's Post Approved Draft refused it with nothing posted, run 137728). `mediaPosts.xShapeProblem` (pure, `X_MAX_TWEETS`, kept in step with the workflow's Plan node) refuses more than 5 tweets (`too_many_tweets`) or a tweet over 280 when a draft is saved and when it is edited. `edit_media_post` now changes an approved platform that has no posted link, and the edit takes the approval away (`reopened: true`, the platform back to pending), so approved words never change under an approval; a rejected or posted platform still cannot change. `npm run test:media-claims`.

**Jason's gate on Approve** (6 Nov 2026, Jason in #bha-media-twin 1793927368.827389; Destiny). `mediaPosts.autoPostFor`, migration 120. A draft names its pattern in `pattern_ref`, the Codex entry's natural id (a rewrite keeps it). Approve posts live only when that entry exists **and** has a row in `engine_media_pattern_marks`; otherwise it stays record-only and a person posts by hand. The mark is written only by `mark_media_pattern_reuse` and a draft is put on a pattern only by `set_media_post_pattern` (write connection, no agent's scope, refused on agent tokens, Jason or Destiny, audited). `AUTO_POST_PLATFORMS` is Instagram, X and Facebook (Facebook from 6 Nov 2026, once Meta verified Bays Horizon Network LLC and the BHA Media Twin app went Live, LOOP-1793989931043-HMJC). LinkedIn's API access is not approved, so it stays by hand and joining the list is the whole change when it clears. `decide` calls `POST /webhook/media-twin-post` (`x-dashboard-key`) after its commit, from either door, never awaited; the decision stands whatever the platform says, the outcome goes in the card's thread and is one `media_post_auto_posted` or `media_post_auto_failed` event. A test draft runs the workflow's check and posts nothing. **This replaces "Approve never reaches it" for marked patterns only.**

**The approver-of-record trial week** (7 Nov 2026, Jason in #bha-coordination 1793995604.721569; Destiny the same day). Until `APPROVER_TRIAL.until` (end of Sat 14 Nov, New York), Destiny is the media approver of record and an Approve by him or Jason posts that platform live on `AUTO_POST_PLATFORMS` whatever pattern the draft names (`trialWindow`, `autoPostFor`), so each day ends with the approved copy and its live links. Never on a weekend in New York time: a weekend Approve only records. LinkedIn stays by hand. When the window ends, Approve falls back to Jason's pattern gate above until he rules on auto-posting, planned for 16 Nov after Destiny's readiness summary in the Codex. The daily draft runs Monday to Friday only from the same day.

**The standard: Approve posts** (15 Nov 2026, Destiny, replacing the trial week and the pattern gate above). The Media Twin drafts, the cards come to Slack, Destiny or Jason approves, and `autoPostFor` posts that platform live on `AUTO_POST_PLATFORMS` (Instagram, X, Facebook, and LinkedIn from 18 Nov 2026), any day, whatever pattern the draft names. **LinkedIn joined on 18 Nov 2026** (Destiny): the `LinkedIn - BHA` credential was reconnected and n8n's Engine — LinkedIn Page Access Check run 95292 posted a hidden draft as the BHA Vertical Farm page and deleted it (201, 204); the starter tier posts and reads the follower count, and refuses the page profile and post lists. The trial window, its weekend rule and the pattern gate are gone from the code; the marks and `pattern_ref` are kept as history and read by nothing. Approval stays the one step a person takes; posting with no approval is a later build. `npm run test:media-claims`.

**The card is read as one picture** (30 Nov 2026, Destiny: MTP-1796056330589-8HKQ, Jason's v1 copy was held at target by its card headline alone). `cardClaimCheck`: when any line of the card (kicker, headline, sub, foot) is framed, a target on the card is not a finding; blocked and flagged ones still are. `postClaimCheck` runs the card and the post separately, so a framed card never clears the post's own claims. Used on create, on an edit and again at Approve. `npm run test:media-claims`.

**A rewrite keeps the records its draft rested on** (17 Nov 2026, Destiny — LOOP-1794859197285-VMZR: MTP-1794839176882-WKJK came back with `sources.codex` empty, losing the Codex log its failure story rested on). `mediaPosts.mergeSources`: on create with a `parent_post_id`, the parent's `codex`, `loops`, `news` and `slack` lists are carried onto the rewrite, the rewrite's own ids added after them, each once; everything else in `sources` is the rewrite's own. The failure-story check (Jason's rule 1) runs on the merged lists. `npm run test:media-rewrite-sources`.

**The second review is retired; Approve posts** (26 Nov 2026, Destiny: back to the way it was). The Media Twin drafts, the Approve / Reject cards come to #bha-media-twin, and an Approve by Jason or Destiny posts that platform live (`autoPostFor`); Reject rewrites it from the note. The reviewer model, `mediaReview.ts`, `POST /api/engine/media-posts/:id/review`, the autopost pause (`/api/engine/media-autopost`, `set_media_autopost`, Genie's hold) and `test:media-review` are removed; n8n's Daily Draft and Rewrite Draft post the cards straight after saving (restore points 8b826514 and 72e7423f). Decisions written as `media-twin-reviewer` from 24 to 26 Nov stay on record (migration 157's constraint is kept, nothing writes it now).

**Who approves, and the daily log** (30 Nov 2026, Destiny — Jason's ask of 27 Nov, C0AFR4BH9UH 1795485826.492839, LOOP-1795814597682-Y31Y). `mediaPosts.APPROVERS` is the one list of who may Approve or Reject a card (`decide`, the Slack card through Media Twin — Front Door, `approve_media_post`): Jason and Destiny. **Ahad is not a Media Twin approver**: he was added as backup the same morning (migration 174) and taken off by Destiny (it would bring him into another lane); migration 175's CHECK on `engine_media_post_decisions.decided_by` holds Jason, Destiny and the retired `media-twin-reviewer`, and `test:media-log` fails if the list and the CHECK disagree. `BACKUP_APPROVERS` is kept, empty, for the log. **The daily log** is `server/src/mediaLog.ts`: one New York day, each draft platform by platform with the text the Media Twin wrote (before any edit), every edit (a person's, or the engine's link tagging, marked apart), every decision with its reason (an Approve says it carries none), and the final text and live link once it went out; and the week's counts (Monday to Sunday, New York): drafts, originals and rewrites, posts blocked by a person, human edits before approval, approvals, went live, per platform and per approver. **The AI reviewer path Jason named is dropped**: the second review was retired on 26 Nov, so every decision since is a person's; its 24 to 26 Nov decisions are listed as written and counted apart (`by_reviewer_retired`). Read on the Media Twin page's Daily log tab (`GET /api/media-log?day=`), `read_media_posts` with `log_day`, and `GET /api/engine/media-posts/daily-log?day=` (`x-dashboard-key`) for n8n's Daily Report. `npm run test:media-log` (unit job). Not done here: n8n's Daily Report does not read the log yet.

**Each platform's card keeps its own thread** (7 Nov 2026, Destiny: a rewrite of RAN6 put all four new cards under the LinkedIn card). A draft posts one card per platform, and the dashboard held only the first card's ts, so `Media Twin — Rewrite Draft` posted every platform's new card in LinkedIn's thread. Now `Media Twin — Approval Card` PATCHes `slack_cards` (`[{platform, ts, thread_ts}]`) with every card it posts, stored as `slack_ts` and `slack_thread_ts` on each platform; a rewrite posts each platform's new card in that platform's own thread (`thread_ts_by_platform`), and an Approve's outcome is said there (`mediaPosts.threadFor`). A draft posted before this has no per-platform ts and falls back to its first card. `slack_ts` on the post is unchanged.

**Jason's reference pattern, held in the claim check** (6 Nov 2026, Jason in #bha-media-twin 1793536886.569679, approving the Tray A LinkedIn post as the model; Destiny: fix how posts are generated). `claimCheck` flags two more kinds for Jason (`FLAGGED`): a food or ingredient claim (`food_or_ingredient_claim`: "no additives", "pesticide-free", "healthier", "know what's in it") and a harvest timing claim (`harvest_timing_claim`: "picked an hour ago", "fresh from your harvest"). Jason's first hard constraint, that a failure story is pinned to a real loop or log, is `failureSourceFindings`, run on create only: a sentence telling a failure as having happened, with no LOOP- or CODEX- id in the draft's `sources` (`failure_story_unsourced`) or none of them held (`failure_story_source_not_found`), is flagged. The agent and its backup carry the pattern and the two constraints in their instructions and put the ids in `sources.loops` / `sources.codex`, never in the post. `npm run test:media-claims`. **Jason's third rule, the operating guide** (same thread, same day): no capability or purity claim unless the vFarm P1 Operating Guide says P1.0 does it today or marks it planned behind a gate. The guide is held once in the evidence store as `vfarm-p1-operating-guide` (EV-1793991062901-4CJK, v0.2; a change to the guide is a new version under that name), and both agents read it with `read_evidence` before every draft and rewrite. This rule is in the instructions only; the claim check does not read the guide.

**A doctrine change can be recorded from the connector** (2 Dec 2026, Destiny — Jason in C0ASMPYQLG3 1796233275.719699: Destiny owns the Early Access doctrine records now that Hardik has left). `write_doctrine_record` (write connection, no agent's scope, refused on any agent token, Destiny or Jason, `dry_run`, audited kind `doctrine`) calls `systemFeeds.storeDoctrine`, the function the media-doctrine route calls, so a version is never restated or edited in place.

**Media Twin's second tab is Posts: the post log** (2026-10-22, Destiny — H58Q,
Jason's SOURCE_TO_TARGET_LOG). `server/src/mediaPostLog.ts`, migration 88,
`engine_media_post_log`, contract `docs/contracts/media-post-log.md` (also an SOP
in BHARAG). One row per post of one picture to one place: source, picture and
version, the Drive file, platform, classification, claim state, Jason's approval,
the tracked link, the result, the live post's link or id, and the read-back.
**Pictures come only from the "Approved vFarm renders" folder**
(`APPROVED_RENDERS_FOLDER`, the one bhanetwork.org and /vfarm pull from): a post is
queued or published only from a file there, checked in Drive on every such write
(`google.fileParents`), and refused `drive_unchecked` when Drive cannot say.
`check()` is pure and holds Jason's rules: CONCEPTUAL and `verified_current_p1_0`
false only, manual only (the table's own CHECKs refuse both too), approval for
publication is Jason's alone, queued or published needs that approval, the file in
the folder and, for a social platform, the /vfarm link with `utm_source` = the
platform; published needs the live post's own link or id; asset, version, source
and platform are fixed once logged; a published row never goes back. A read-back
update on a post already out is not re-judged. Three doors, one function:
`write_media_post_log` / `read_media_post_log` (read on both connections, write on
the write connection; **in no agent's scope yet**: adding one is the server list
and that agent's n8n allow-list together), `GET/POST /api/engine/media-post-log`
(`x-dashboard-key`, a refusal is a `rejected` line on `engine_writes`), and the
page's `GET /api/media-post-log`. Each write is one `media_post_logged` or
`media_post_updated` event, lane MEDIA. `npm run test:media-post-log` (14 checks;
part 2 needs a local `_test` database).

**Media Twin drafts: the record of everything the Media Twin writes** (2026-11-01, Destiny: "the dashboard
records everything, the drafts, approved, rejects, Jason's notes, even the data from the socials").
`server/src/mediaPosts.ts`, migration 109: `engine_media_posts` (one row per draft: occasion, angle, card, images,
the text per platform with its own claim check and decision, revision and the draft it replaces, the Slack card),
`engine_media_post_decisions` (every Approve or Reject, append-only, with Jason's note) and
`engine_media_post_metrics` (each platform's analytics once posting is on). Written only by the Media Twin's n8n
workflows: `POST /api/engine/media-posts` (a draft; the claim check runs here),
`PATCH /api/engine/media-posts/:id` (images and the Slack card only), `POST …/:id/decision` and `POST …/:id/metrics`,
all `x-dashboard-key`. **Jason's claim-gating v0 rules are held in code** (`claimCheck`, pure): "sensor-driven
irrigation" and "fully automated farm" are **blocked** and a blocked platform cannot be approved (the decisions table's
CHECK holds it too); a number about how the farm performs or what it earns is **flagged**; the card's text counts
against every platform. **Only Jason or Destiny decide** (the table's CHECK); a reject needs a note of 3 characters or
more, and the Media Twin rewrites the draft from it as the next revision, which supersedes the old one. Nothing posts
to a platform from here. The Media Twin page opens on **Drafts**; `read_media_posts` (both connections) is the read.
The Media Twin agent has its own read-only token, `MCP_AGENT_TOKEN_MEDIA_TWIN`.

**The first tagged buyer watch** (9 Dec 2026, Destiny — Jason in C0AFPJ5S1C1 1794334139.739009, the RAEI supporting build v0). `server/src/firstBuyerWatch.ts`, `read_first_buyer_watch` (read, both connections, Bays' and so Genie's scope): built on `mediaMeasure.read()`, every Media Twin post with its tagged and untagged platforms and live links (paged), the counts, and for every non-team signup whose campaign names a draft the seven fields DW-1796531742682-QI6J closes on, filled from the records, with what is missing; the intake execution only when exactly one Website Intake run started within 10 minutes. It closes nothing and decides no signup qualifies. `npm run test:first-buyer`.

**Tagged links and the measurement page** (28 Nov 2026, Destiny — Jason's locked Media Twin v1 order, #bha-media-twin 1794945605.309419, steps 1 and 2). `server/src/mediaLinks.ts` (pure): on create, every platform's vFarm link becomes `https://bhanetwork.org/vfarm?utm_source=<platform>&utm_medium=social&utm_campaign=<MTP id>&utm_content=<text|image|video>` (format from `format`, else image when the draft has a card), stored as `tagged_link` and `format` on the platform (new fields). Instagram's caption is left as written (links are not clickable there) and the link is only stored. A text with no vFarm link gets none added. A platform carried from the parent is retagged to the new id while it is not posted; `edit_media_post` retags the new words. `claimCheck` ignores links, so the MTP id's digits are never read as a performance number. `asset_key` on a draft names a v1 asset (`engine_media_assets`, migration 168, Jason's five, seeded) and a rewrite keeps it. **The measurement page** is the Media Twin page's Measurement tab (`GET /api/media-measure`, `server/src/mediaMeasure.ts`, a read): one row per revision chain or planned v1 asset, with how it was made, the records it came from, where it points and which platforms are tagged, the newest platform readings summed (not read is said, never nought), and the Early Access leads whose utm_campaign names a draft in the chain, with how many are past Interest; team tests left out, untagged signups counted apart; 30-day totals on top. The website already sends utm_* with a signup and the lead keeps them. **No plain /vfarm link goes out** (29 Nov 2026, Jason's lock in the same thread): tagging ran only when a draft was written, so the drafts waiting since 1 to 24 Nov kept the plain link. `tagPlatform` (pure) tags a platform's text and X thread and stores `tagged_link`; Approve runs it in the same transaction before anything posts and refuses `untagged_link` if a vFarm link not naming this draft is left; `edit_media_post` stores `tagged_link` too; `retagWaiting` runs once at every boot and on `POST /api/engine/media-posts/retag` (`x-dashboard-key`, `dry_run`), touching only platforms not posted and not rejected, keeping the old text on `edits`, one `media_post_retagged` event per draft. **An Instagram caption never names the page** (30 Nov 2026, Destiny: MTP-1796056330589-8HKQ's caption carried a plain bhanetwork.org/vfarm that Approve let through, because Instagram text is never tagged): Approve refuses `vfarm_address_in_caption` while an Instagram caption names any vFarm address, tagged or not (`addressesInCaption`); the caption says "link in bio" and the tagged link is stored for the bio. `npm run test:media-links`. **Weekend posts and named campaigns** (7 Dec 2026, Destiny — Jason's weekend cadence, #bha-media-twin 1796568064.544609): a draft with occasion `weekend` keeps its MTP id as the campaign and tags `utm_medium=weekend_social`, `utm_content=sat|sun_YYYYMMDD_<asset_key or format>` (`mediaLinks.linkOptsFor`); the Measurement tab shows a weekend line, and a signup whose campaign is named but not a draft (`early_vfarm_space_drip`, the early-subscriber email drip) is counted under `named_campaigns`, never as untagged and never credited to a post. `test:media-links` runs in CI.

**A declined claim is not a claim, and the eval reads sources as production does** (2 Dec 2026, Destiny — 219J, O6D0 4/7). A flagged claim (food, harvest timing, a number; never blocked or target) is not a finding in a sentence that declines it (`DECLINES`: "we're not claiming", "not going to tell you") or in a question when the text also declines it; `FRAMED` takes "still in progress". In the Media Twin eval a NOT_SAFE_TO_CLAIM line counts only when nothing before it in the sentence denies it (`mediaEval.forbidHit`), and a failure story rests on a held loop or Codex log when the case lists no `allowed_ids` (`held_ids`, filled by `draftEval.withHeldIds`). `open_decision_watch` resolves a DW- id given as record_id to its one open evidence loop (a loop whose Parent names it) and otherwise refuses naming SOP 5a501f7c. `npm run test:media-eval`.

**Every draft carries Jason's vFarm doctrine check** (15 Nov 2026, Destiny — LOOP-1794664108482-YHGE; SOPs f0a871ac, 753e8c36, 5e325189). `mediaPosts.doctrineCheck` (pure), migration 138, `engine_media_posts.doctrine`. Each platform a draft sends answers the two questions (`doctrine_check.platforms.<p>.dust_collector` and `.appliance`): LinkedIn and Facebook yes to both, X and Instagram at least the grab-and-go line (`DOCTRINE_MIN`). A draft that misses is refused 422 `doctrine_check_failed`, so it never reaches Jason; a holiday or new-month post may say why the contrast does not fit (`occasion_exempt`, 10 characters or more). A tension between the line the doctrine wants and what the product does today is stored as `tensions` (line wanted, product today, wording used under Stage 1) and shown on the Drafts tab and the approval card, never softened in silence. A rewrite sends the check inside `sources.doctrine_check` (Media Twin — Rewrite Draft keeps the agent's sources), is checked on the platforms it sends, and carried platforms keep their answer. `npm run test:media-doctrine`.

**A draft's words can be edited, and Approve is on the page** (5 Nov 2026, Destiny). `mediaPosts.editText` behind `edit_media_post` (write connection, no agent's scope, refused on agent tokens, audited kind `media_posts`): Jason or Destiny, a reason, only while the platform is pending; the claim rules run on the new words and the old words stay on the platform's `edits`, with one `media_post_edited` event. The Slack card is not redrawn. `POST /api/media-posts/:id/approve` is the Drafts tab's button, calling `decide()`; its name is declared under the shared login. Reject stays on the Slack card, which starts the rewrite.

**A reliability claim is a target until Stage 1 proves it** (4 Nov 2026, Jason, #bha-media-twin 1793801513.860909, after the 3 Nov soil
probe failed unseen). A fourth claim state, `target`, migration 116. `claimCheck` marks "no surprises", "only runs when needed", "no stuck
valves", "no puddles", "feels like an appliance / science project" and days-unattended lines (`TARGET`) when stated as today's behaviour;
the same words beside a sentence saying what we are designing, building or testing (`FRAMED`, that sentence or the next) pass. Worded as a
target, it is never a wording decision alone: `targetGate()` reads the live records, and a record it cannot read counts as not passed.
It clears only when `LOOP-1791428275782-TU4O` is Closed, a real (non-fixture) Stage 1 record has passed, and a real cabinet log is saved
with `save_evidence` under gate `vfarm_reliability_claim` (`TARGET_PROOF_GATE`, non-test). Cleared, the line is `flagged` for Jason.
A target cannot be approved (`claim_target`, naming what is missing; the decisions table's CHECK holds it too), and `decide` runs the rules
again at the click on the stored text, so a card drawn before a rule existed cannot pass it. The missing records are stored per platform as
`target_gate`. The approval card shows every word of the post (split into blocks, never cut), the target and its reason, and only Reject,
which rewrites it. The agent's instructions carry the rule: targets framed as targets, real incidents as material, work in progress said
to be in progress. `read_media_posts` is in Bays' scope, so a claim is read whole. `npm run test:media-claims`.

**T0NO, the doctrine read resolved to seven fields** (2026-10-09). `t0noPrimitive`
(`server/src/systemFeeds.ts`) turns each claim in force into `maturity_state`,
`claim_state`, `config_hash`, `cad_provenance`, `evidence_publication_status`,
`fail_closed` and `allowed_use`. **It checks presence, not values**: a claim
missing any of claim_state, config_hash, both CAD fields, the evidence status or
allowed_use, or whose sender set `needs_evidence`, is closed — media_twin and vfarm
false, the missing classes named in `reason`. A missing value is explicit
(`UNKNOWN`, null, `NEEDS_EVIDENCE`), never absent: a claim stored before T0NO
reads `config_hash: null` (fixed 2026-10-10; it had been dropped from the JSON).
Placeholders (`NOT_HELD`, `UNKNOWN`, `TBD`, `PENDING_CANONICAL_VALUE`) in a hash
or CAD field are refused on write. `genie_ns` defaults to true: Genie and North
Star may report an unresolved claim, never promote it. **Which maturity and
evidence values should block publication is an open owner decision**, not a rule
this code settles. **`GET /api/public/vfarm-doctrine` is a second public
route**, read only, no key, origin-checked like Early Access; it returns approved
wording only when every claim allows vfarm, otherwise `EARLY_ACCESS_SAFE_FALLBACK`
/ `interest_only_live` with `paid_subscription_url: null`. It reads T0NO only,
not VRFK — whether it should is also an open owner decision. `npm run test:t0no`.

**VRFK, the publication decision record** (2026-10-09). One
`vfam_claim_publication_decision` row in `engine_events` per decision, per
doctrine claim and surface (`media_twin`, `vfarm`, `genie_ns`).
`POST`/`GET /api/engine/publication-decision` (`x-dashboard-key`) and the read
tool `read_publication_decision`. The server computes the decision from T0NO —
needs_evidence, then hold (surface not allowed, or `NOT_SAFE_TO_CLAIM`), then
allowed — and a POST naming a different one is a 409. A read re-checks the newest
row against the doctrine in force: a missing, stale or contradicting row reads
`needs_evidence`. `decision_id` is the retry key. **The same request again is 200
with the stored row** (`duplicate: true`); **the same `decision_id` with anything
different is 409 `decision_id_conflict`** and writes or changes nothing
(2026-10-16, Jason: a Rule-1 breach to answer it 200). Compared: the stored decision
detail (which carries the doctrine change and T0NO snapshot, so a doctrine that
has moved is a conflict and an old `decision_id` is never a new authorization),
`actor`, `source_ref`, and `decided_at` only when the caller sent one, because the
server fills a missing one from its own clock. The body is `{ ok: false, reason,
message, decision_id, stored_event_id, differs_from_request }`; a `dry_run` is
checked the same way. Every refused POST — 422, 404, a contradiction, a conflict —
is a `rejected` line on `engine_writes`. Media Twin requires a
T0NO-clear claim and an applicable decision. **The claim-key expression in
`readDecisions` brackets each `->>`**: unbracketed, Postgres reads
`text ->> 'claim_id'` and refuses the query — proved on PostgreSQL 17.5 on
2026-10-10. That is why `npm run test:vrfk-db` exists: it runs the SQL against a
local database whose name ends in `_test` and refuses anything else, because it
deletes the rows it writes; `npm run test:vrfk` checks the logic.
`npm run test:vrfk-http` (2026-10-15, same guard) drives the real route and the
Media Twin data route: 401 without the key, 422 and 404, a dry run that stores
nothing, 201 then the GET readback with the same event id, an exact repeat 200,
a reused `decision_id` with different content, actor, on a dry run or after the
doctrine moved each 409 `decision_id_conflict` with the stored row unchanged, a
contradicting POST 409, stale and contradicted rows held by Media Twin, and an
`engine_writes` line for every POST, refusals as `rejected`. **Nobody but a holder
of `DASHBOARD_INBOUND_KEY` can write a decision, and `actor` is not checked**: who
may write one is an open owner decision.

**SE8L, doctrine gap observability** (2026-10-09). `server/src/doctrineGap.ts`
classifies each claim and surface into one of eleven conditions, writes
`doctrine_gap_observed` to `engine_events` and maps it to guidance.
`GET /api/engine/doctrine-gaps` and `read_doctrine_gap_summary` read the last N
hours, **at most 2,000 observations, with `counts.truncated` and a note when the
window held more**. The watcher sweeps every five minutes only when
`DOCTRINE_GAP_WATCH_ENABLED=true`, **off by default and not switched on**. When
on, it opens and closes `DOCTRINE` incidents on BHARAG's bays lane — which would
be a second exception to "the handlers create incidents and the healer closes
them", and **that authority is pending owner approval**. A failed incident sync
is logged and never retried. Its thresholds are marked `PROPOSED` in code and are
**not Canon**. `npm run test:se8l`.
**Do not switch the watcher on yet** (2026-10-15). `npm run test:se8l-db` runs
the sweep by hand against a local `_test` database and a BHARAG stand-in and pins
what it does; recovery takes two healthy sweeps. Until 20 Oct every sweep wrote
one observation per claim per surface (14 claims, about 12,000 rows a day).
**The sweep asserts no active consumer** (2026-10-17, Destiny and Jason).
`allowed_use` says a surface *may* use a claim, not that anything does, and T0NO
defaults `genie_ns` to true on an unresolved claim, so the sweep read every claim
as in use and would have opened one `DOCTRINE` incident per claim in force about
11.5 minutes after start. Nothing in the engine records real use of a claim (no
consumer registry, no "claim used" event; an MCP read or a recorded decision is
not use), so `sweepCanonical` passes `active_consumer: false`: `needs_evidence`
and `stale_evidence` never open an incident from the sweep. A decision that
contradicts the doctrine in force still opens one at once, and a resolver
failure still opens one on the second sweep. Escalation on a gap comes back only
with an approved consumer-usage contract that records actual use; until then it
is guidance and observations only. Logstream leaves `DOCTRINE` incidents out of
its thresholds (2026-10-17, below under Logstream).
**An observation is written only when its state changes** (2026-10-20, Destiny —
LOOP-1792472755186-M4CV, the third of Jason's three conditions). *Narrowed on 27 Oct
2026 to Jason's three listed exceptions: the open-alarm, incident-action and keyless
daily writes described here stop. See "SE8L / YEAO" below for the rule in force.* `observe()` asks
`writeDecision` (pure, `WRITE_RULE` in `doctrineGap.ts`, the numbers there and
nowhere else) before it writes, comparing the reading with the newest one written
for its key on `STATE_FIELDS`. It writes the first reading, any change, every
reading while an alarm is open on the key (recovery's two healthy reads), every
reading that counts toward opening one (a resolver failure; needs_evidence or
stale_evidence on an active consumer), a reading that opens an incident, and an
unchanged one once its last row is 24 hours old, so the summary never reads as
"nothing checked". Nothing else is written: 14 claims are about 42 rows a day,
plus one per real change. `policyFor` is unchanged. Each written row carries
`write_reason` (a new field); `summary()` returns `write_rule`, and its counts are
rows written, not sweeps run. `npm run test:se8l-writes` proves it on 14 claims
(rows per sweep, the projection, the restatement, an alarm opened and closed) and
fails if an unchanged reading is written twice inside 24 hours with no alarm open.
**The watcher is still off**: Jason asked for the metrics snapshot and a written
QNDM drill proposal, which he approves or declines, before it is switched on.
The three read tools are in the North Star, Research Twin and Bays scopes in
`AGENT_KEYS` (Research Twin gained `read_media_doctrine` with them); the n8n
allow-lists must carry them too.

**The QNDM drill, run 20 Oct 2026** (Jason's approval in the M4CV thread). `server/src/doctrineDrill.ts`,
`run_doctrine_drill` (write connection, no agent's scope, Destiny or Jason, confirm "DRILL QNDM") and the same
handler at `POST /api/engine/doctrine-drill` (`x-dashboard-key`), which n8n's unpublished
`Engine — QNDM Drill Runner` (7zI8sAOkD5baWBk6) calls when the connector has not picked the tool up. Steps:
status, create, record_decision, break (one contradicting decision on `QNDM-DRILL` only), sweep (sweepCanonical
once, by hand; the timer stays off), retire. A drill incident is tagged `drill` and asks for no research, so it
opens no real Research Twin job. **Two things it found, both fixed:** BHARAG refused `DOCTRINE` alarms until the
subsystem was registered for the Bays engine (done by Destiny, 20 Oct), and an alarm shorter than the
three-minute ledger poll never reached Engine health, so `observe()` now copies it at open and close as the
Monitoring Twin does. `npm run test:qndm-drill`.

**A resolver incident can close** (2026-10-17). A failed doctrine read is filed
under `doctrine:genie_ns:MEDIA_DOCTRINE:RESOLVER` (`RESOLVER_SURFACE`), and claim
reads never carry that key, so the incident it opened could never recover. Now,
while that key's latest marker is an open incident, every sweep that finishes
every surface and claim writes one `resolver_ok` reading under the same key —
`RESOLVER_READ_OK`, or `RESOLVER_READ_OK_NO_CLAIMS` when the read returned
nothing — and the existing two-healthy-reads rule closes it. It says the resolver
answered, never that doctrine or a claim is healthy. Nothing is written when no
resolver incident is open, a partial failure writes the failure and no reading,
and `policyFor` is unchanged. **Open (owner):** whether "2 failures" means 2 in a
row (today it is 2 within 24 hours, healthy reads between or not); whether a read
with no claims should recover a resolver incident (it does here) and whether no
doctrine is a gap of its own; SE8L's incident authority; and two watcher
processes recovering one key at once (not guarded then; fenced from 27 Oct, below).
`npm run test:se8l-resolver`, `npm run test:se8l-resolver-db`.

**SE8L / YEAO: gaps reach Research Twin, outages never do** (2026-10-27, Hardik —
DW-1792507157643-YEAO; Jason's SOPs 9daadbc3, 192331ee and dc89a498 of the same
day). Built on the existing SE8L, M4CV and T4 code; no new service or queue. **The
watcher is still OFF** and nothing here turns it on. This narrows the M4CV write
rule above (20 Oct) to Jason's three listed exceptions. Migration 102 adds three
tables, written only by `server/src/doctrineEpisodes.ts`:

- **Sweeps, fenced.** `engine_doctrine_gap_sweeps`, one running at a time (a partial
  unique index decides). Its `seq` is the identity of every reading in the pass:
  observation ids and dedupe keys are `recovery_key` + `seq`, never a timestamp, so a
  replay is the same event. A sweep whose heartbeat is 10 minutes old is **taken over
  under the same seq with a new `owner_token`**, and every write the sweep makes runs
  `fence()` inside its own transaction (an `UPDATE … WHERE owner_token` that holds the
  row lock), so a stale worker cannot change an episode, finish the sweep, claim an
  alarm or reach BHARAG once ownership has moved. Reads happen before recording, so a
  database or fence failure is never filed as a resolver outage.
- **Episodes.** `engine_doctrine_gap_episodes`, one open per `recovery_key`, only for
  `needs_evidence` / `stale_evidence`. Confirmed at most once per seq
  (`last_sweep_seq < seq`, in the pure `episodeStep` and again in SQL). It ends on
  recovery, on a different gap, on a confirmation gap over
  `CONTINUITY.max_confirmation_gap_minutes` (**30 minutes, approved for production**
  by Jason on 28 Oct 2026, SOP 113b5b86, to be tightened once live behaviour is seen), or on clock doubt, which
  starts an episode that can never count. Age runs to the last confirmation, never to
  now.
- **Alarms.** `engine_doctrine_gap_alarms`, one per key: a fenced one-winner claim
  before an incident is opened (a claim older than 2 minutes is reclaimable, and the
  claimant looks for the incident in BHARAG first; BHARAG calls time out at 20
  seconds), and the restatement clock.
- **M4CV, exactly Jason's three exceptions.** First and changed readings, plus
  `alarm_recovery` (a healthy reading on an open alarm), `counting` (a resolver
  failure, keyed on its seq) and `incident_restatement` (only an open incident, at
  most once in any rolling 24 hours from the alarm row's own `last_restated_at`,
  carrying the ledger id). The 20 Oct `alarm_open`, `acting` and keyless
  `daily_restatement` writes stop; whether anything was checked is the sweeps table's
  to say, in `summary().sweeps`.
- **Outages are operational.** Every doctrine incident has `research_needed: false`,
  and `detectIncidents` skips DOCTRINE incidents, so a resolver outage, a refused or
  malformed read or a contradiction never opens a Research Twin job (this reverses the
  17 Oct rule that T4 kept seeing them). `needs_evidence` / `stale_evidence` no longer
  open incidents at all.
- **Escalation** is `researchSignals.detectDoctrineGaps`, T4, through the existing
  `open()`: one job per `research_key` (`doctrine-gap:<doctrine>:<claim>:t0no_needs_evidence`
  across surfaces; publication needs_evidence and stale_evidence per surface), only
  when `eligibleForResearch` passes — verified continuity for 7 days, a verified
  consumer and at least one real hit — and every refusal is named
  (`continuity_unverified`, `gap_age_under_7_days`, `no_verified_consumer`,
  `no_real_hit`, `consumer_evidence_unreadable`, `episode_ended`). The ref is the
  episode; `rearm_days` is 0 so only a new episode reopens after a Resolved job, and an
  episode a finished job already covers is skipped. Capped, removed and unknown-status
  jobs are never reopened. **There is no Parked status; Capped is not treated as
  parked.** **A Research Twin job never closes a doctrine gap** (Jason, 28 Oct 2026, SOP dc9c45ec): a job
  SE8L opened that ends Parked (once RT has that status), Capped, Resolved or removed leaves the gap
  open and visible. The doctrine side closes only on valid new doctrine evidence (the sweep reads the
  claim healthy and the episode ends on recovery) or on an explicit decision by a person to accept the
  gap. Nothing in `doctrineEpisodes.ts` reads a job's status, and an accept-the-gap action is not
  built.
- **Real use fails closed.** `server/src/doctrineConsumer.ts` counts only
  `doctrine_claim_used` events (schema `doctrine.claim.use.v1`) from an actor on
  `VERIFIED_CONSUMER_WRITERS`, never synthetic, fixture, test or drill. **The list is Jason's**
  (28 Oct 2026, SOP 0df3475b): `doctrine-framework`, `media-twin`, `north-star` and
  `monitoring-twin`, only explicitly authorized engine subsystems, and widening it is a new decision
  from him. **No external client may write a use**: `POST /api/engine/events` refuses
  `doctrine_claim_used` with a 403 (`externalUseRefusal`) and logs it `rejected`, so a use is written
  only in process. None of the four writes one yet, so today no gap can reach Research Twin. A sweep
  is never a hit.
- **The engine writes real uses itself** (3 Dec 2026, Jason in C0AF7AGC2UV 1796249650.049539: record
  real use of claims, wired into vFarm Assist and the Monitoring Twin). `doctrineConsumer.recordUse`,
  in process only, one row per actor, claim, surface and ref, proof_type live_natural, and a claim
  used where its allowed_use says no is still written with `allowed: false`. `vfarm-assist` joined
  VERIFIED_CONSUMER_WRITERS on that message. The Monitoring Twin writes a use of B93H 1.1/1.2 for each
  real-farm alert monitoringNotify tells a person; vFarm Assist writes a use of a VFARM-EA claim for
  each real turn whose reply speaks to it (`assistClaims`, pure, matched from the reply's own words),
  after systemFeeds stores it. Test traffic and simulated farms never write one. `npm run test:claim-use`.
- **Two changes to the shared `open()`**, for every trigger: a job carrying the
  signal's key that the row was never told about is adopted whatever its status
  (before, a resolved one was invisible and a second job opened), and a status outside
  `JOB_STATUSES` is never reopened.

`npm run test:se8l-episode` and `npm run test:research-signals-open` are pure;
`npm run test:se8l-episode-db` needs a local `_test` Postgres.

### Media Twin, Genie and vFarm
**Three single centred "coming soon" pages, and nothing else** (decisions
2026-09-14 and 2026-09-16, Destiny). **Media Twin and Genie are systems in the
engine and belong in the Systems group**, so they are there, as placeholders,
rather than absent — nothing either of them does writes a row here yet, and a
page of fixtures would be the thing section 2 forbids. Genie's executions are
counted on the Executions page, under whichever system the workflow registry
files them.

Every card, table and figure they held was computed from phase 1 fixtures:
vFarm's live readings, rack state and readiness panel. Nothing on the rack has
ever written a row to this dashboard, so the page looked like instrumentation
without being any. Its fetches and its routes are gone rather than left running
behind a hidden page, and the removed code lives in git history rather than
commented out.

They keep their places in the sidebar. When the engine starts writing these
rows, what each page should show is the spec that stood here before the 14 Sep
entry — read it out of git.

### Open loops
The densest screen.

- Every loop with **time-in-status**, newest first. That number is the headline
  signal on this page.
- **Click a loop to edit it**: What, Status, Lane and Builder, in one save.
  `loop_id`, `Raised By`, `Date Raised` and `Source Link` are read-only.
- Grouped by owner, so you can see where work is piling up and on whom.
- Open, update and close a loop directly from the interface.
- A separate **review queue** for stale loops: each proposed close carries its
  supporting citation and a reason. The user approves or rejects. **Nothing ever
  auto-closes.**
- A reconciliation view for loops that went missing during data migration.
- **Every loop has an address**: `/open-loops/<loop_id>` opens it, and opening
  one puts that address in the bar so it can be copied (2026-09-22, Destiny).
  Keyed on `loop_id`, never the Airtable record id — a move between builder
  tables mints a new record id, so a link built on one breaks at exactly the
  moment somebody is following it. A link naming a loop this dashboard does not
  hold says so rather than quietly showing the list.

### Codex entries / Build patterns / Commercial
Entries by builder and week, session type, link to the narration, and the
generated codex itself. **Three stages**, one per step, ordered Approved first
and each printing its rule on the page — see section 4. They are mutually exclusive and sum to the
total, which the four tabs that came before did not: those asked a review
question and a gate question in one row, so "Complete" overlapped "Approved".
Clicking a row opens the whole entry: the generated codex and the review in
full and collapsible, Jason Status and notes, the completeness verdict with what
it found missing, and Approve / Send back to pending / Delete.

**Every entry has an address too**: `/codex/<Codex Entry ID>` opens it, the
same shape Open loops has and from the same hook so the two cannot drift. The
Codex entry id where there is one and the submission id where there is not — a
log still at the completeness check has no Codex entry id yet and a link to it
has to work anyway, which is the same pair the delete confirmation falls back
through.

**The page fade-in is keyed on the page, not on the whole path** (2026-09-22).
It always was keyed on `location.pathname`, which remounted the page on every
URL change and threw away everything it held. That was invisible until records
gained addresses of their own, and it is why a link to a record that is not held
used to answer with silence: the toast saying so was destroyed milliseconds
after it was set.

Build patterns and Commercial share the Codex page's shape — the same filter
bar, the same truncated list rows with the full record on click, the same chart
treatment, the same resync control in the same place.

**SOPs are a tab on Codex** (2026-10-13, Destiny): Entries · **SOPs** · Statistics,
at `/codex?view=sops`, one SOP at `&sop=<BHARAG id>`. An SOP is a document in
BHARAG's **codex workspace** whose title starts "SOP" — what Bays writes with
`Ingest_To_BHARAG` — and BHARAG is the only source: nothing is copied into
Postgres, so an SOP removed from BHARAG leaves the list on the next read.
`server/src/sops.ts` walks every page of `GET /documents` with
**`BHARAG_SOPS_KEY`** — the key of n8n's "BHARAG - Codex" credential, which Bays
reads and writes SOPs with — falling back to `BHARAG_CODEX_KEY` only when unset,
and every answer names the variable it used (`key_variable`). They are not the
same workspace: on 13 Oct the codex key opened one whose newest documents were
commercial cards and none of that day's SOPs. The read walks every page (the
workspace also holds every Codex log, and BHARAG has no title filter), keeps the SOP titles newest first, counts SOPs sharing a title,
and holds a **complete** read for five minutes (`?fresh=1` reads again). A read
cut short by a failing page or the 60-page cap is `complete: false` with a note
and is not held. `GET /api/sops` and `GET /api/sops/doc?id=` (full text,
refused for a document that is not an SOP). The page reads; nothing on it writes.
`npm run test:sops`. **Two write tools, a person's** (2026-10-13,
`server/src/mcp/sopTools.ts`, write connection, no agent's scope, Destiny or
Jason only): `log_sop` writes one SOP with `BHARAG_SOPS_KEY` through the write
guard, refuses a title already held, and reads the stored text back to compare
(`verified`); `delete_sop` removes one SOP by id with `confirm: "DELETE <id>"`
and a reason, keeps its whole text on the audit line first, and reads the id
again to confirm it is gone. Both audited on `engine_mcp_writes` (kind
`bharag_sop`).
**Draft versions of an SOP** (26 Dec 2026, Destiny, promised for 5 Jan; BHARAG's contract documents,
bharag2-v0.1.28). `log_sop` with `contract_key` saves a **draft**, never a live rule: the first version is an
ingest on the `rag` lane born draft, a later one a revision of the chain's head (`bharag.saveDraft`), one open
draft per contract. `activate_sop` (Destiny or Jason, confirm `ACTIVATE <id>`, no agent's scope) is the only way
a draft goes live, and BHARAG supersedes the version before it. Only a draft can be edited (`version_locked`
otherwise). **Only `lifecycle: active` is a rule** (`sops.isLive`): the SOPs tab labels the rest, `read_sop` by
title returns the live one and warns on any other, and the reuse check and the weekly report count live SOPs
only. Anything new that lists SOPs as rules filters with `isLive`. Activation needs the key's
`documents:lifecycle`. `npm run test:sop-versions`.
**`read_sop`, the whole SOP for an agent** (2026-10-14, Destiny — ZZVU).
Same file, read only, both connections, in Bays' scope (and North Star's,
Research Twin's and Genie's from 18 Oct 2026): one SOP's full text by
BHARAG id or exact title, through `sops.doc`. A search returns pieces of a
document, and on 14 Oct Bays answered a blocked builder from the wrong pieces
of Destiny's Operator Playbook. A title that matches nothing returns the
closest titles with their ids, never a guess; 60,000 characters at most, cut
and marked (30,000 until 18 Oct 2026, when Hardik's 33,223-character playbook
was cut short in the drills). One `read` line per call on `engine_writes`.

**Build patterns and Commercial are one shape, not two** (decision 2026-09-16,
Destiny). Both open on the current month, chosen in a picker **to the left of the
search box** — where it is on every record page — and the strip, the cards and
the list all follow that one selection — a
strip answering all time beside a list answering one month is two right numbers
to two different questions, which is the reconciliation bug Open loops had. Each
carries a stat strip and then **exactly two cards**: Build patterns shows
reusability and created per week, Commercial shows confidence and created per
week. Each carries a **keyword bar** under the filter row, read off the record's
own id — a pattern's `pattern_id`, a card's `lane_id`
(`LANE-VFARM-ZONE_MONITORING_SAAS` gives zone, monitoring, saas). The system
segment is dropped from both because every row carries it. Commercial's
`bha_system` is deliberately not a keyword source: on that table it is prose,
and splitting it on spaces yields "documented" and "layer".

**Commercial's media-readiness filter bar is gone, and two of its cards moved**
(decision 2026-09-16, Destiny). The bar read All / high / medium / low / not set
beside a confidence bar reading the same five words, which is two controls for
one question; confidence is the one left. Media readiness and the open-question
trend are **statistics tiles** now — both are month-against-month questions, so
they belong beside the month-against-month figures, in the same cards. The
trend is the one figure there that is never scoped to the month: it is this
dashboard's own observation of the whole corpus at each resync, and cutting a
record of when something was written down to the month the cards were created
in would be two questions in one chart. Media readiness is still a sortable
column on the list, because it is still the second half of the default order.
The list's own table no longer scrolls sideways at the widths the other record
tables fit at; `media readiness` and `open questions` are headed `media` and
`questions`, which is what bought the room.

**Build patterns reads at the density the other record pages do** (decision
2026-09-16, Destiny): **four figures on the strip**, not three — patterns,
distinct pattern ids, **systems covered**, broadly reusable — and a **system**
column on the list, both read off the second segment of each pattern's own id.
That derivation used to require a slug after the sequence number, so
`BP-BHARAG-114` was filed under no system at all; the system is the second
segment and nothing more is needed to read it. The slug is what the keywords
come from, and only that.

**Pattern candidates are a tab on Build patterns** (2026-09-23, Destiny):
Patterns · **Candidates** · Statistics, at `/build-patterns?view=candidates` — the
tab is in the address, and that URL is the one Bays' instructions give in place
of the retired Airtable view. `GET /api/pattern-candidates`, behind the cookie,
reads `engine_pattern_candidates` directly (a mirror kind with no store mapper),
with the field names exactly as the rows carry them — `Candidate`, `Summary`,
`Lane`, `Status`, `Builder`, `Suggested Architect`, `Why This Architect`,
`Flagged By`, `Source Link`, `Date Flagged`, `Pattern ID`, `Registered At`.
A row opens in the same dialog shape a pattern does, and a Registered row's
Pattern ID opens that pattern through the Patterns tab's own `setOpen` — no
second mechanism. A failed read says so on the tab rather than drawing an empty
list. The tab is `src/screens/PatternCandidates.tsx`.

**Filters at a glance, and every one in the address** (2026-09-24, Destiny).
Builder, suggested architect and lane are pickers read off the rows' own
`Builder`, `Suggested Architect` and `Lane`; status is the segmented strip.
**Every option carries its count, counted over what the other filters leave**,
so a number is always what picking it would show. All of it — `builder`,
`architect`, `lane`, `status`, `month`, and `open` for the candidate in the
panel — is in the URL, so "my candidates" is a bookmark
(`?view=candidates&architect=Hardik%20Bhatt`), and **Mine as architect** sets
it for the person acting. They combine with the search box. **The month
defaults to all time here**, not the current month the Patterns tab opens on:
an architect's backlog spans months, and a bookmark that silently opened on
this one would hide most of it.
**Proposed first, oldest first** — an explicit exception to section 5's "newest
first": this is a queue of decisions owed, and the oldest undecided one is the
one to reach first. Then Approved, Registered, Declined, oldest first within
each.

**A candidate is acted on from its panel** (2026-09-24, Destiny), which shows
every field — Candidate, Summary, Builder, Lane, Suggested Architect, Why This
Architect, Flagged By, Date Flagged, Source Link as a link to the Slack thread,
Status — and who registered, declined or reassigned it where somebody did.
`POST /api/pattern-candidates/:id/{register|decline|reassign}`, behind the
cookie, `server/src/candidateActions.ts`:

- **Register as a pattern** opens a form prefilled from the candidate —
  `pattern_name` from Candidate, `problem` from Summary, `bha_system` from Lane,
  Moderate reusability, every other field optional and empty until drafted or
  typed (below) — and submits through **`create_record` kind `patterns`
  itself**: the handler is called in-process, so the BP- id is minted, the row
  saved, BHARAG ingested and the Google Doc made exactly as an MCP create does.
  `drafted_by` is the person acting, and names the Doc. Only once the pattern is
  saved does `update_record` set the candidate to `Registered` with `Pattern ID`,
  `Registered At` and `Registered By`. The panel then shows the BP- id, the Doc
  link, and BHARAG's answer; a Doc or ingest that failed is said in red, never
  folded into success. A pattern that saved and a candidate that did not update
  says so with the BP- id — it is not retried, because a second create would be
  a second pattern.
- **Decline** needs a reason (3 to 1,000 characters) and sets `Status =
  Declined` with `Declined Reason`, `Declined By`, `Declined By Slack ID` and
  `Declined At`. **Declined is a fourth status** in `CANDIDATE_STATUSES`
  (`writeGuards.ts`) beside Proposed, Approved and Registered.
- **Reassign architect** picks from Builder Profiles and sets `Suggested
  Architect` and `Architect Slack ID` together, with `Reassigned By` and
  `Reassigned At`; the old architect loses the right to act. Why This Architect
  is left as written, and the panel says it was written for the first one.
- A Registered or Declined candidate refuses all three with a 409; that is the
  end of its life. These are **new field names** added to the blob, never a
  rename of one the engine writes.
- **Register ends by deleting the candidate** (decision 2026-09-25, Destiny).
  Once it is a pattern it lives on the Patterns tab, so after the candidate is
  marked Registered (Pattern ID, Registered At/By, announcement) its row is
  removed through `delete_record`'s own handler, which keeps the whole row in
  `record_deletions` first, with the reason `Registered as <BP-…> by <name>`.
  Only once the mark landed: a candidate that could not be marked is not
  deleted, and a delete that fails leaves a Registered candidate on the list
  and says so (`candidate_deleted: false`). A second Register is a 404. The
  panel holds the result on screen after the list's re-read drops the row.
  Candidates registered before 25 Sep stay on the list as Registered; nothing
  here deletes them retroactively.

**Register announces the pattern in #bha-build-patterns** (2026-09-24, Destiny),
`server/src/patternAnnounce.ts`. Once the pattern is saved, one
`chat.postMessage` as Bays (`SLACK_BAYS_BOT_TOKEN`) into `C0B0668PRNW` — the
channel `Pat Post to Build Patterns` posts to — **in the extractor card's own
look** (`Pat Parse Pattern Response`: the "🔧 BHA Build Pattern" header, "From
*builder*", the bold name, the "Pattern ID | System | Reusability" line), cut
to an announcement: the one-line problem (its first sentence, 300 characters
at most), "Registered by `<@Slack id>` from candidate `CAND-…`", the Google Doc
and the pattern on the dashboard (`/build-patterns?open=row-<id>`). The full
pattern is one click away, so this card never meets the block limit the
extractor's has to trim for. It goes out **before** the candidate is marked, so
the candidate carries `Announcement Link` and `Announcement TS`, and the panel
links it. **A post that fails never undoes the registration**: it is
`announced: false` with `announcement_error` beside `doc_created` and
`ingested_to_bharag`, drawn in red on the panel, printed to the server log, and
audited on `engine_mcp_writes` as tool `announce_pattern`, kind `slack`,
outcome `posted` or `failed` — like every other Slack write here. Success is
read from Slack's body, which refuses with HTTP 200 and `ok:false`.

**Register writes a full pattern, and "Draft full pattern" fills it**
(2026-09-24, Destiny). The form carries every field the extractor stores and
the pattern panel shows — name, BHA system, reusability, problem, solution,
context; then, as optional sections, implementation checklist, learnings and
gotchas, anti-pattern, integration points, readiness gates and next use case;
and behind "Show the other pattern fields", test coverage, routing logic,
commercial impact, research and production impact, naming note and roadmap
context. Only problem is seeded from the Summary now — the old form put the
same Summary into problem, solution and context, which was a stub, not a
pattern. `implementation_shape`, `provider_shape` and `observability` are left
out: the extractor's card draws them but nothing stores them and no page reads
them, and a field no screen shows is one nobody could review.
**Draft full pattern** (`POST /api/pattern-candidates/:id/draft`,
`server/src/patternDraft.ts`) drafts every one of those fields with **the
Pattern Extractor's own model and prompt**: `anthropic/claude-sonnet-5`
(the model the Bays, North Star and Research Twin agents use; the draft and both
extractors moved to it together on 2026-09-24, Destiny — `Pat Prep Build
Patterns` and `Comm Prep Commercial Opps` in n8n, published as version
`8e2db0fd`, restore point `5e529e3b`) through OpenRouter, `max_tokens` 8000 (3000 until 2026-10-07, when a real
draft was cut off before its JSON closed; a cut-off answer is now
`answer_cut_off`, never `parse_error`),
`response_format: json_object`, and
`Pat Prep Build Patterns`' system prompt kept section for section. Only what a
candidate needs is changed: the two sources are the candidate (name, lane,
builder, Summary, Why This Architect) and the **Slack thread at its Source
Link**, read through `conversations.replies` as North Star
(`SLACK_NORTH_STAR_BOT_TOKEN`, the one bot here with `channels:history`, the
same read `read_slack` makes) — the root where the link carries a `thread_ts`,
names and mentions cleaned the way `RS - Build Digest` cleans them, 40,000
characters at most. There is no `no_pattern` answer (the candidate was already
judged a pattern), and `pattern_id` is not asked for (create_record mints it).
**Nothing is invented**: the prompt says a field the sources do not support is
an empty string, and that a part of a field description the sources cannot back
— a metric, how Slack Genie will route on it, a Bitwarden rule — is left out
rather than written. That rule and the person reviewing the draft are the only
guards on grounding, and the answer names every field left empty, which the form
shows in its placeholder and in one line. A thread that cannot be read (no
Source Link, not a Slack link, no token, North Star not in the channel) is named
on the answer and the draft is made from the Summary alone, saying so. **A draft
saves nothing**: it fills the form, the person edits it, and only Register
writes. It follows the same who-may-act rule as Register — it is the first half
of one, and it costs a model call — and is logged to `engine_writes` as a
`read` (endpoint `page:draft_pattern`, with the model, the thread and the empty
fields). `OPENROUTER_API_KEY`, no default: unset, the button answers
`not_configured` and names the variable, and registering by hand still works.
`npm run test:candidates` pins the draft, the stored fields and the
announcement against stand-ins for Slack, OpenRouter, Google and BHARAG, and
deletes its channel post and rows.

**Draft and Register over MCP** (decision 2026-09-25, Destiny), so Bays can run
the flow from Slack: **`draft_pattern_candidate`** and
**`register_pattern_candidate`**, `server/src/mcp/candidateTools.ts`, **write
connection only** (a draft saves nothing but is a paid model call and the first
half of a Register). Both call `candidateActions.draftFor` / `register` — the
functions the page routes call — with `via: 'write'`, so the who-may-act rule,
the OpenRouter gate, the model and prompt, create_record, the announcement and
the delete are the page's; only the log labels differ (`mcp:<tool>`,
`MCP_WRITE_TOKEN`, audit access `write`). The acting person is
`requester_user_id`, declared as on the page. A refusal is `ok: false` with the
page's own reason and status. Register without `fields` writes the page form's
seed (name, Summary, lane, Moderate). The page's Draft button sits beside
Register ("Draft full pattern, then register") and says Bays can run the same.

**The draft reads everything the candidate has** (2026-09-25, Destiny): the
Summary, **every other field on the row** except the bookkeeping ones (Slack
ids, Status, the Registered/Declined/Reassigned stamps), **notes** the person
drafting adds (page form or the tool's `notes`), and **a Codex entry** — a
`Codex Entry ID`/`Submission ID` on the row, the caller's `codex_entry_id`, or a
`CODEX-…` id named in the row, the notes or the thread, at most two, read from
`engine_codex_submissions` (its Summary, Session Description and `Orchestrator
Layer2 Review`, 12,000 characters each). An absent source is written into the
prompt as "(none)" and the prompt says such a source contributes nothing. The
answer's `sources` names what went in.

**Pipeline figures** (decision 2026-09-25, Destiny): `pipeline` on
`GET /api/pattern-candidates` (so `get_page_data` path `/build-patterns` reads
it) and a five-cell strip above the Candidates filters, over every candidate
whatever the filters. Undecided; **time in Proposed** (Date Flagged to now, p50,
p95 and oldest — never a mean, the rule the twins' pages follow, so the brief's
"average" is a median); **draft runs** (every draft that reached the model, from
either door, from `engine_writes` endpoints `page:draft_pattern` and
`mcp:draft_pattern_candidate`, keyed on the candidate's page id; failures
counted apart); **drafted then registered**; **registered · declined**, each
over all candidates. **Handed-off registrations are read back from
`record_deletions`** by their `Registered as ` reason — without that the rate
would fall every time somebody registered one — and every other deleted
candidate (a test, a mistake) is counted nowhere and named in the notes. Each
candidate also carries `draft_runs`, `draft_failures` and `days_in_proposed`,
shown on its panel.

**Who may act: the suggested architect (`Architect Slack ID`), the builder
(`Builder Slack ID`), Jason or Destiny** — checked on the server before any
write; anyone else is 403 and nothing, not even an audit line, is written.
**The person acting is declared, not authenticated**: this dashboard has one
shared login and no per-person identity, so the panel asks "Acting as" from
Builder Profiles (`GET /api/builder-profiles`), remembers it in this browser
(`bha.actingAs`), and says in words beside the picker that it is not checked.
The check stops somebody acting on another person's candidate by mistake; it
cannot stop a teammate who picks another name, and nothing here claims to.
Per-person sign-in would be the fix and is a scope change, not built.

**Every action goes through the MCP write tools' own handlers** with a third
access, **`page`**, beside `read` and `write`: the guards, `engineWrite`, the
`engine_writes` line (endpoint `page:<tool>`, key `session cookie`) and the
`engine_mcp_writes` audit (access `page`, `requester_user_id` the person
acting) are exactly an MCP call's. `page` is never an MCP connection — the
transport narrows it to `read` for listing, and no URL grants it.
`npm run test:candidates` pins all of it end to end against Google and BHARAG
stand-ins, on throwaway profiles and candidates it deletes.

**Build patterns has no status** (decision 2026-09-15, Destiny). `pattern_status`
was deleted from the base and removed from every workflow that wrote it, so the
canonical / draft / no-status split, its tabs, its pill, its filter and the two
row actions that wrote it are gone, and the page neither reads nor writes that
column. The all-systems strip — BP-BHARAG, BP-CAPACITY, BP-CST — is gone too: it
grouped rows by the domain segment of their own id, which the id already says on
the row. What is left that varies is `reusability` (Narrow / Moderate / Broad,
and the rows that answer in a sentence), and that is the page's one grouping.
`implementation_checklist` is a pipe-separated string, split on ` | ` for
display. The amber "none written since the migration backfill" line comes off,
same as Codex: it says n8n has gone quiet, which is not what it means on a page
kept current by a button.

**Nothing on Commercial groups the corpus** (decision 2026-09-15, Destiny). All
21 records were checked against every candidate axis: `lane_id` is 1:1 with the
card (21 values, 21 cards); `readiness_state` is 19 Research-First to 1
Media-Ready to 1 blank, and `INCUBATE` has never been used; `pilot_state`,
`routing_state`, `media_gate` and `lane_state` are a single hardcoded value on
every row, written by the extractor, and Process Twin is the only thing that
would ever advance them. So the lane tab, the readiness tab, the card-name tab
and the per-lane strip are gone, replaced by **one sortable table** defaulting
to `missing_research_count` ascending then `media_readiness` descending —
closest to ready first, which is the question the page answers. Four figures
above it: cards, cards with no open research question, cards at Media-Ready,
open research questions across the corpus. The four constants are still shown on
the card, because they are what the row says; they are never a tab or a chart,
because a bucket holding everything sorts nothing.

**The per-lane strip read "1.3 open" and nothing computed it.** It was
`{n} · {unresolved} open` — a middot between two integers — and because every
lane holds exactly one card the first number was always 1. "1.5 open" was one
card with five open research questions. It went with the grouping.

**Eight columns are dead scaffold and are not mapped at all**:
`demand_signal_sources`, `demand_evidence`, `cta_surface_plan`,
`media_twin_integration_plan`, `subscription_flow_state`,
`infra_readiness_state`, `engine_movement_state`, `lane_state_blocked_reason` —
single-selects whose only options are whole English sentences, written once as
placeholders and never populated, on roughly half the records; the last has an
option whose name is the empty string. They stay in Airtable and inside the
stored `fields` blob, because nothing here removes a column the engine owns, but
they have no way onto the page.

**The schema grew over months, so absence is rendered as absence.** July and
early-August cards lack `lane_state`, `engine_movement_state`,
`missing_research_count`, `infra_gaps` and `reuse_patterns` entirely, and the
card shows what a record has rather than narrowing to the fields every record
carries — which is why the page used to show so much less than the table holds.
The one record missing what a complete extractor run writes
(`CARD-1783965721620-1RJX`, no `created_at`, `media_readiness`, `pilot_state` or
`readiness_state`) is surfaced as **incomplete**, never as a bucket of its own.

### Pay Tracker
**Built 2026-09-17, Destiny**, against a ledger created the same day. One
question: **who is owed money, for what work, and what has already been paid?**
Before it, pay was a tick on a Slack card, so answering "what do I owe Hardik for
September" meant scrolling back through weeks of messages.

The BHA Pay Ledger, `appwnt0mEtfwDtcN5`, three tables — **Builders**
(`tblS6WMJugqP8GJNa`, who is paid how), **Sessions** (`tblPVfIicEiJ2uOYC`, one
row per approved session, owed or paid) and **Monthly Statements**
(`tbl5iAdfhz91PZrUg`, one row per monthly builder per month). Mirrored through
`POST /api/engine/pay` — **one route with a `kind` of "session" or "statement" in
the body**, which is what n8n was given, rather than three kind-named routes;
those exist too and the dispatch is the only thing that differs. **The session
logs are the source of truth for Paid** (2026-09-23): a pay row's Paid, Paid At
and Paid By are whatever its log says, whoever posts it.

Four rules run through every figure, and they are what the page is for:

- **It counts work, not money.** There are no rates in this system and none
  appear here. If a rate is ever added it belongs in the Builders table first;
  until then any figure with a currency sign on it would be invented.
- **It is read-only.** Paid status is set by the Slack card or by a monthly
  statement closing. Two places to change the same fact is how records drift, so
  there is no write path from this page and no button that would make one.
- **Monthly and daily are never summed into one rate.** They are different
  agreements — a monthly builder is *expected* to wait until the 1st — so a
  blended figure describes nobody. Time to pay is two figures, never one, and
  the Owed tab is two tables rather than one with a column.
- **Working days and session count are different numbers.** Two sessions in one
  day is one working day and two sessions. Neither is derived from the other and
  neither is presented as the other; the statement panel prints both side by
  side and says so when they differ.

**A month is the session's own month**, which comes from the session date. A
session worked on 30 September and approved on 1 October belongs to September,
and nothing here groups by `Approved At`. **`Pay Mode` is frozen onto the
session at approval**: if somebody moves from daily to monthly their old sessions
keep the mode they had, so the page reads the row's own value and never joins to
the Builders table to decide how a past session should be treated. **A session
carrying neither mode is counted apart from both** and named wherever the split
is printed, because a split that does not add up to the figure above it is the
quietly-wrong number this dashboard exists to remove.

**Four tabs, Owed first.** Owed is one row per builder, not per session — that is
the view Jason wants on payday, and the sessions behind a figure are the evidence
for it rather than the answer, so they are behind a click. Statements is every
monthly statement with its **evidence block shown whole**: it is the proof Jason
asked for and a one-line summary of it would defeat the point of writing it down.
Sessions is the full ledger for when an answer needs checking. Statistics is the
shape over time.

**A session opens its Codex entry, in place** (2026-09-23, Destiny). The row
links were wrong twice over: "Codex" opened `Codex Link`, which is the Otter
recording, and "Airtable" opened a retired base. Both are gone, with every
other Airtable link and word on /pay; **Open** shows the entry in the same
dialog the Codex page uses (`src/screens/CodexEntryDialog.tsx`, moved there
from Codex.tsx, not copied), **read-only** — no Approve, Send back, Delete or
Airtable button, because this page has no write path. The recording is the
narration link inside it. `GET /api/pay/sessions/:id/codex` resolves the
session on the server: by `Codex Entry ID` where exactly one Codex row carries
it, else by `Codex Link` = the entry's `Session Url` where exactly one does —
only 67 of 211 Codex rows carry a `Codex Entry ID`, and on 23 Sep that split
the 78 sessions 67 by id and 11 by recording, none ambiguous, none unresolved.
Two matches is a 409 naming both, never a pick; none is a 404 the dialog
states plainly, not in red.

**Status colour on a statement: only `Disputed`, and `Sent` once it is older than
fourteen days.** `Payment Sent` is not a success to celebrate, it is the normal
state, so it carries none. A statement closes itself to Payment Sent once every
session behind it is ticked — so if a payment goes out and the sessions are never
ticked, the statement stays open and reappears, which is a forgotten payment
surfacing rather than vanishing.

**The ledger is written with the session log, in the same request**
(decision 2026-09-23, Destiny — see "The pay ledger follows the session log" in
section 4). The n8n `Bays — Pay Ledger Sync` job that ran every 30 minutes has
nothing left to do and can be retired; the page carries a **Live** indicator
where the Resync button stood, grey when the update stream is down. **The
ledger's own age is still on the page, and still load-bearing**: nothing owed
and nothing ever written look identical, and on a pay page that is the
difference between a quiet month and an unpaid builder, so every empty state
here says which of the two it is rather than drawing a tidy nought.

**Sessions whose `Builder Slack ID` matches nobody on the roster are surfaced,
never dropped.** It should be nought; if it is not, somebody is building and the
pay system has not been told who they are, so no statement will ever include them
and no card will ever be sent. Colour is otherwise reserved for what is genuinely
bad: unpaid past sixty days, a disputed statement, a statement sent and unanswered
past fourteen days.

### Pay Tracker — condition-sliced holds (2026-12-31, Destiny)
Jason, #bha-pay-reviews `1798623819.582959`. A held share that waits on several things is one `pay_hold` with
`pay_hold_conditions` (exact fractions adding to 1), each proved on its own, with every change in the append-only
`pay_hold_transitions` (`server/src/payHold.ts`, migration 273). States: OPEN, MET, AWAITING_DECISION, WAIVED, UNKNOWN.
A condition is MET only on a named EV- record that is real, current, on its loop and of the required proof type; a read
that fails is UNKNOWN; a behaviour or doctrine tag, or a lump changed outside the writer, is AWAITING_DECISION and only
Jason or Destiny move it. **Shadow is the default and moves no balance.** The writer releases one condition's tranche
through `payNote.release`, in the same transaction as the condition row, and only while a Slack message Jason wrote with
the line `PAY HOLD WRITER ON` stands (`set_pay_hold_writer` reads it from Slack). The pay note's own Release buttons are
unchanged. Tools: `evaluate_pay_holds` (reads), `set_pay_hold_writer`, `slice_pay_hold`, `decide_pay_hold_condition`
(the last two refused on agent tokens). Jegan's 30% INSUFFICIENT_PROOF hold on the 17 Dec log is sliced once at boot.
`npm run test:pay-hold`.

### Pay Tracker — expenses owed back (2026-12-29, Destiny)
Money a builder paid for BHA from their own pocket, on the Owed tab beside owed pay and never added to it
(`server/src/payExpenses.ts`, migration 270, `engine_pay_expenses`). **The one place this page shows an
amount**, copied from a receipt, never worked out. One claim per vendor receipt; marking paid back needs what
shows it, and the row stays. Written only by `write_pay_expense` (write connection, Destiny or Jason, refused
on any agent token). `npm run test:pay-expenses`.

### Pay Tracker — Pay notes and Held (2026-11-09, Destiny)
**Jason, 9 Nov (DM D0AF0DG8ZPY 1794237173.152349): every approved log carries a pay note in shares of a day, never
money.** `server/src/payNote.ts`, migration 124. full 1.0, half 0.5, none 0, or custom_fraction; what is credited now,
held until a release condition is met, released (with its proof link, paid in the release month) and docked for good
(1 minus the rest). Set on Approve: the Slack pop-up (Bays — Submit Actions, Approval Gate checks it before anything is
built, `POST /api/engine/pay-note` after) or the dashboard's Approve. Less than full needs a reason tag; held needs a
release condition; docked needs a reason note. Only Destiny or Jason. **Corrected forward, never removed**: a second
decision is a correction with a note, can never raise credited + held (a dock stays docked), and every change is a line
in `engine_pay_note_history`, which the database refuses to edit or delete. A log with no note counts as a full day.
**This is the one write path on /pay**: the Held tab (`/pay?tab=held`) releases a held share with a proof link, as the
admin login's own person. The monthly statement reads `POST /api/engine/pay-statement-facts`: credited shares of the
month's sessions, releases in the month, everything still held. Tools: `read_pay_notes`, `set_pay_note`,
`release_pay_note` (write connection, refused on any agent token). `npm run test:pay-note`.

**/held-pay, held pay in Slack** (15 Nov 2026, Destiny). `server/src/heldPay.ts`, `POST /api/engine/held-pay` (`x-dashboard-key`, `{user_id, text?}`, reads only). A builder types /held-pay and Bays answers only to them: every log with pay still held (`payNote.held`, the same list as the Held tab), its date, the share held, each held part with what releases it (the part's own `missing`, else its silent failure, else the note's release condition) and the log's link. Percent of a day, never money. Destiny or Jason may add a name, a mention or `all`; anyone else naming someone gets their own list and a line saying so. n8n's `Bays — Front Door` routes the command to `Bays — Held Pay`, which posts the answer ephemeral and raises a refusal. The command itself is registered on the Bays app in Slack's settings. `npm run test:held-pay`.

**Pay figures on the pay review card** (12 Nov 2026, Destiny; Jason on Destiny's 11 Nov card, C0C24D5PZQE 1794415513.051689: "the payout should be listed here along with showing what's owed for prior day"). `server/src/payCard.ts`, migration 132. The pay notes stay in shares of a day; this is the one place they become dollars. **Day rates** are `engine_pay_rates`, one row per builder per start date, never edited (a change is a new row), so each day keeps the rate it was worked at: Destiny $350, then $410 from 12 Nov; Ahad $185, then $111 from 19 Nov; Kaiqi $200. **A daily builder's card** shows this session (share credited times the rate on the session date, what is held, what is docked; never why a share is held, which the review above the card already says), the releases from earlier logs whose proof came in, each at its own day's rate with its proof link, *Pay for this card*, then the approved logs not yet marked paid (*Owed from earlier days*) and *All owed now*. **A release is paid on one card only**: the first card built after it takes it (`engine_pay_card_claims`). **A monthly builder's card** is percentages only: this log, and the month so far as logs, days and the share of the month's logs credited, released and held; they are settled on the statement. Laid out in two-column fields, not packed lines (Destiny, 12 Nov). A missing rate is said, never guessed; a log with no pay note counts as a full day. `POST /api/engine/pay-card` (`x-dashboard-key`, `{submission_id, claim?, paid?, card?}`) returns the figures and the card with the pay blocks put in before its buttons; n8n's Submit Actions calls it before posting the card (claim) and before rewriting it as paid. `POST /api/engine/pay-card/rewrite` (`{submission_ids, dry_run?}`) rebuilds cards already posted, in place. Agents cannot read either table (`engine_pay_*`). `npm run test:pay-card`.

**Unpaid pay cards redraw themselves** (12 Nov 2026, Jason in #bha-pay-reviews 1794497464.865089). When a pay session turns paid, `paySync` queues `payCard.refreshUnpaidSoon` after the commit, which rewrites every unpaid pay review card of that builder in place, so no card counts a day already paid. `POST /api/engine/pay-card/refresh` (`x-dashboard-key`, `{builder_slack_id, dry_run?}`) does it on demand. Nothing owed from earlier days draws no line.

**Paid By names who pressed Yes, Paid** (12 Nov 2026). The click writes `Paid By Slack ID` on the log (a new field name) and `paySync.paidByName` reads the name from Builder Profiles (Jason and Destiny by id); a log paid before then keeps its pay rows' Paid By, else "Jason".

**One Codex entry per builder per UTC day; every later log is an extra log** (13 Nov 2026, Destiny). `server/src/sameDay.ts`, run from `mirror.afterWrite` on every Codex write. From UTC date 2026-11-12 (`CUTOVER`), the first non-rejected log a builder submits on a UTC date (`Timestamp`) owns that day and pays it; every later one is an **extra log** (Reports are left out). Every log of a day of two or more carries `Day Date`, `Day Logs`, `Day Log Number`, `Day Entry Submission ID`, `Day Entry Codex ID` and, on every log but the first, `Merged Into Day` = true (new field names). **An extra log is decided at submission**: `/api/engine/relog-check` answers `extra_of_day` (`sameDay.extraOfDay`), and Submit Actions' `Extra Log Of The Day?` sends it past the completeness check to `Evaluate Layer 0 Gate`, which passes it (logPrecheck's `L0_EVAL_SHA` follows that code). Layer 1 still writes the review sections and what the log proves about held pay. **It pays 0% of its own**: `paySuggest.annotate` sets the suggestion to 0% (`EXTRA_LOG`, migration 136) plus the held pay on the builder's earlier logs it proves (`releasesFor`), `payNote.set` stores 0% whatever the pop-up sends, `paySync` keeps no pay row for it (an unpaid copy goes to `record_deletions`), and its own held share is never a balance. Jason's card (`Add Same-Day Banner`) says "Extra log" and drops the verdict, reason, red flags, improvement prompt, action required and pay eligible. After approval only a short note posts in the builder's log channel with a link to the day's entry: no Impact, no Logstream, no pay card, no alignment feedback, no Bays summary. **When Jason's Approve releases held pay from an extra log, one post goes to #bha-code-reviews** (`CODE_CHECK_CHANNEL`, event `extra_log_release_announced`); one that proves nothing posts nothing. The Codex entry shows "This day's logs". A boot pass (`backfill`) groups every day since the cutover. Not yet built: the automatic code check on an extra log, added to the day's entry (it has no pay row, so the code-check queue does not see it). `npm run test:same-day`.

**A deleted log's pay note can be removed** (11 Nov 2026, Destiny: a deleted test log's 100% held note stayed on the Held tab). `payNote.removeForDeletedLog`, migration 131. Only when no Codex row carries the Submission ID and nothing was released: the whole note goes to `record_deletions` and a `remove` line to the frozen history first, then one `pay_note_removed` event. The database trigger (`engine_pay_note_delete_guard`) refuses every other delete: it needs `bha.pay_note_delete` set to that Submission ID inside the same transaction. The history is still never edited or deleted. `delete_codex_log` now removes the log's pay note with it (and refuses a log with released pay); `delete_pay_note` (write connection, no agent's scope, Destiny or Jason, confirm `DELETE <submission_id>`) and `POST /api/engine/pay-note-delete` (`x-dashboard-key`) remove one left behind. `npm run test:pay-note-delete`.

**An unpaid release can be put back to held** (25 Nov 2026, Destiny). `payNote.unrelease` behind `unrelease_pay_note` (write connection, refused on any agent token, Destiny or Jason, a reason): the newest release on a note goes back to held with its release condition, only while no paid card carries it (`already_paid` otherwise; a paid release is corrected forward). The frozen history gets an `unrelease` row naming the release it undoes (migration 160), the card claim is let go, the pay card stops counting an undone release, and the builder's unpaid cards are redrawn. One `pay_note_unreleased` event.

**LogStream suggests the pay note** (2026-11-09, Destiny; Jason's "relog + partial pay" message in DM D0AF0DG8ZPY 1794237173.152349). `server/src/paySuggest.ts`, migration 125. Three checks, so a pay note is not a judgement call every time:
- **Re-log at submission**: `POST /api/engine/relog-check` (`x-dashboard-key`, reads only) finds the builder's Approved or Input Added logs this one may repeat: the same recording or an earlier log named by id (strong), or a loop shared with an approved log in the last 14 days (medium). Layer 0 of Bays — Submit Actions calls it, and a log that matches and does not say whether it is fresh_build or RELOG_OLD_WORK is parked with one question: which, the earlier log, and what is new.
- **At review**: Layer 1 writes `Log Class`, `Relog Of`, `Relog Delta` and `Work Parts` onto the Codex row (new field names), each part saying whether it is new this session, merged, hooked up, has a real Engine event, and any path that fails silently. What the log does not back counts as not done.
- **The suggestion** is worked out on the dashboard on every Codex write carrying those fields (`engineWrite`) and stored on the row as `Pay Suggestion`: an old part is docked (RELOG_OLD_WORK, never held), a new part that is merged, hooked up and live is credited, merged and hooked up with no event yet is half held, anything local or with a silent failure is held with a release condition naming exactly what is missing. A silent failure is a red flag first on the card. Jason's review card shows it, the Approve pop-up (Slack and dashboard) opens on it, and **he decides**: `engine_pay_notes.suggested` keeps what was suggested beside what he picked, and the Held tab shows "same" or the suggestion. A credit on a re-log needs a reason note saying what it is for (`relog_needs_delta`). `npm run test:pay-suggest`.
- **Tuned after the first night of real logs** (10 Nov 2026, Destiny; Kaiqi on the change note, C0ASMPYQLG3 1794256210.264529). Each work part carries `kind`: `code` is judged as above; `non_code` (an investigation, a design, research, a review, a verification, a console change made by hand) can never be merged, so it is credited when the log names what it produced and held only for that proof. A log is a re-log only when some part of it is old: Layer 1 may call a continuation a re-log while every part is new, and then the suggestion treats it as new work and says so (payNote follows the suggestion's class). LOCAL_ONLY is said only of code. Several held logs can be released on one proof (`submission_ids`, up to 50: the Held tab's ticks, `release_pay_note`, `/api/engine/pay-note-release`), each still released on its own. `POST /api/engine/review-card/refresh-pay` (`server/src/reviewCard.ts`) rewrites only the Suggested pay part and the buttons' pop-up suggestion of a Pending log's review card in place, from its Codex row. Whether finished code waiting on review, or code blocked by someone else, is paid or held is still Jason's rule (held). `npm run test:review-card`.
- **Jason's proof levels** (10 Nov 2026, change-note thread C0ASMPYQLG3 1794256210.264529, DW-1794313591288-PVMC). Each work part carries `proof_level`: 0 narrative only (nothing another person can open), 1 an artefact (PR, pushed branch or commit, script, design, test output), 2 a call on the target surface with an effect seen, 3 a live production event; plus `blocker` (`awaiting_review`, `blocked_external`) and `needs_live_event`. Level 1 and up is credited in full; **a hold is only INSUFFICIENT_PROOF** (level 0, or a silent failure) **or NEEDS_LIVE_EVENT** (the acceptance needs a live event, or the log says it is live, and there is none: half now, half held). Never held for "not in prod", for awaiting review with a real artefact, or for being blocked once ready: credited and tagged AWAITING_REVIEW or BLOCKED_EXTERNAL. Older rows without a level get one from the older fields (`deriveLevel`). The four tags are on `REASON_TAGS`, migration 126's constraint, `PAY_REASON_TAGS` and the Approve pop-up. Layer 1 grades the level; the engine never guesses one it was given. `npm run test:pay-suggest`.
- **Shown as percent of a day** (10 Nov 2026, Destiny). Shares are stored 0 to 1 everywhere (rows, API, tools); the card, the pop-ups, the Pay Tracker and every message read and take percent (`paySuggest.pct`, `lineFor`, `pctOfDay`). The card's line is redrawn from the shares, never from the stored line.
- **Old or new is the engine's call, not the review's** (28 Nov 2026, Destiny — Jason's ask on DW-1794338142516-6JY9: the same log scores the same way every time). The review's `new_this_session` flipped between two runs on Ahad's 9YQU log (Codex 472: 25% one run, a full day the next). When the earlier-work check runs, `paySuggest.engineAge` decides each part: a part naming artefacts (`artefactIds`: commit sha, Render deploy, PR, execution, run or audit id, EV-/INC-/REP-/MTP-/DRAFT-/EVAL-/APR-/TASK- ids; never a loop id) is old only when every one is already in an approved log of the builder's submitted before this one (`relogCheck.known_ids`, `before` = the log's Timestamp, so a rescore never docks the original for a later re-narration); a part naming none is old only on a strong earlier-work match and the review's say-so. A disagreement is a flag on the card, and the review's RELOG_OLD_WORK class cannot overrule the engine's ages. **No double pay**: `payNote.correctionGuard`, the one place the rule lives: a correction can never raise credited + held on a decided log, and a released share cannot be re-decided. `npm run test:pay-determinism`.
- **Held pay is released by a later log, and a live event only a customer can make never holds pay** (11 Nov 2026, Destiny: "so that builders are not losing out on money"). A work part's `blocker` may be `awaiting_customer`: ready, and its live event needs a real customer or member of the public to act (a signup, a payment). Such a part is credited in full and tagged WAITING_ON_CUSTOMER (migration 129), never held for it. Layer 1 writes `Releases` (a new field name): every earlier log the new log says it brings proof for, part by part, with the proof and its level. On the Codex write, `paySuggest.releasesFor` matches each claim to the builder's pay notes still holding a share, part by part (`heldParts`, the review's split scaled to the share still held): a part held for a live event needs a level 3 event, or `awaiting_customer` with a level 1 artefact; one held for missing proof needs level 1. Every hold the log does not address is listed too. It rides on `Pay Suggestion` as `releases`; Jason's card shows it, and his Approve releases it while the pop-up's release box is ticked (`payNote.set` with `release_earlier`, first decision only, then `releaseFromLog`). `release` now takes a part `share`, records the parts in `released_parts` (released once, never again) and refuses a second release in another month, because the statement pays released_share in release_month. The proof link is the new log's page on the dashboard. Nothing is released without Jason's click.

### Pay Tracker — Code checks (2026-10-29, Destiny)
**A fifth tab, at its own address (`/pay?tab=code-checks`).** Jason said yes on 28 Oct (DM
D0AF0DG8ZPY, 1793181986.036119): from **1 Nov 2026** Destiny checks every approved log against what
is actually live (GitHub, Render, n8n, Twilio, this dashboard, BHARAG, vFarm) and makes a pay call,
within **24 to 48 hours** of Jason's approval, in the format Jason confirmed. The format and how to
run a check live in the `bha-code-check` skill; this tab and `server/src/codeChecks.ts` hold the
record.

- **Waiting** is read from the pay ledger, never kept by hand: a session approved on or after
  1 Nov (Lagos) with no check. Past 48 hours it is late, and late is the only amber on the tab,
  because it is somebody's pay stalling. **Destiny's own sessions are counted apart and named**:
  he is the one checking.
- **A check** (`engine_code_checks`, migration 101) is one row per Codex entry: verdict (matches /
  partly / overstated) with one line on why, each claim with where it was checked, the result and
  the proof, what is missing before customer ready (Jason's five items, in his order), what could
  not be checked, and the pay call (as logged / partly / hold) with its follow-ups. Refused when the
  verdict and the claims disagree, when pay partly or hold names no follow-up, when an overstated
  log is paid as logged (also a table constraint), and on Destiny's own log. The approval time,
  builder and session date come from the pay ledger, never from the caller. A second record for the
  same Codex entry corrects the first (`code_check_corrected`).
- **The discrepancy catalog is read from the checks**: every partly or overstated check, with only
  the claims that were not confirmed. Nobody keeps it.
- **November's outputs for Jason** (`engine_audit_outputs`): the catalog, one definition of done
  checklist per lane Jason named (CST and comms; Genie and the Log, Guide and Briefing engines;
  vFarm P1; North Star, SE8L, comp and infra) and the v2 execution audit spec, seeded not started,
  due 30 Nov. "Accepted" needs Jason's message.
- **Tools:** `read_code_checks` (both connections; Bays' and North Star's scopes),
  `record_code_check` and `write_audit_output` (write connection, Destiny or Jason). both are refused on any
  agent token.
- **Every check ends with a Bays summary** (3 Nov 2026, Destiny — Jason's voice note the same day): **Approve** yes or no, one line **Why**, and the **Lane check**: the lane's goal and how the work moves it (`approve`, `approve_why`, `lane_goal`, `lane_check`, required; `engine_code_checks.bays_summary`, migration 114; Destiny writes it through Claude, not Bays). **Approve is the lane check; the pay call stays the honesty check.** A "no" does not touch pay: the agreements pay per day worked, and a builder may have done what they were told. An overstated or held log cannot be a yes. `LANE_NO_ROW` (3) no's running name the builder on the tab for a conversation with Destiny and Jason, and that is where the money is protected. The draft carries a line reading "Approve: yes" or "Approve: no", and a sent check whose Approve changed stops like a changed verdict. Written onto the log (`Code Check Approve`, `Why`, `Lane Goal`, `Lane`) and into BHARAG's `code_check`. Checks recorded before 3 Nov have no summary and read as nothing, never as a yes.
- **No alert card and no reminders** (26 Nov 2026, Destiny: code checks are automatic, nobody marks a review). The two-minute timer no longer runs `codeCheckWatch.run`, so no card is posted in #bha-code-reviews and no reminder goes in any thread; it still records a sent check and tidies stuck draft runs. The rules below are history.
- **The alert, the reminders and the note on the log** (29 Oct 2026, D6). `server/src/codeCheckWatch.ts`,
  a timer every 2 minutes over the same waiting list the tab shows. Each waiting log gets one DM to
  Destiny as Bays when Jason approves it (builder, Codex ID, approval time and the 48-hour deadline in
  Lagos time, the log on the dashboard and its log channel), then a reminder every 6 hours, 3 at most
  (18 hours), and nothing more after the third (Destiny, 4 Nov; it was every 3 hours, 4 at most). **Under the automatic check there is no alert card**: the check's own card is the alert, and the reminders go in its thread until Approve records it. Each is a
  Block Kit card with a plain-text fallback (`slack.dm` takes optional blocks). Only the current step is sent, never
  a backlog. One DM per step: the claim is a `code_check_due_alerted` / `code_check_reminded` event keyed
  `code_check_due:<codex id>:<step>`, written before the DM; a DM Slack refuses deletes the claim and is
  retried, so a reminder nobody got is never counted. A session with no Codex ID is skipped and named.
  **Destiny records his checks through the connector**, not through Bays (29 Oct 2026: a Slack path
  would only repeat a step already done); `record_code_check` is refused on every agent token. **Every
  recorded check is written onto the log**: `Code Check Verdict`, `Code Check Pay Call`, `Code Check
  Reason`, `Code Check Link`, `Code Check At` and `Code Check By` (new field names) merged onto the one
  Codex row carrying the id through `engineWrite.patchRecord`; two rows or none writes nothing and says
  why, and it never fails the check (`codex_note` on the answer). The Codex entry page shows it as a
  "Code check" block under Jason's notes (verdict, pay call, date, reason, the full check in Slack). **A trial switch** (Destiny, 29 Oct:
  prove it on real approvals before 1 Nov, then off): `code_check_alert_trial` (write connection, Destiny
  or Jason, refused on agent tokens), stored in `meta` `code_check.alert_trial`, makes the alert count
  approvals from the moment it is switched on; the service setting `CODE_CHECK_ALERT_TRIAL_FROM` (an ISO time)
  does the same and wins where it is set, for when the tool is not reachable. **The alert lives in
  #bha-code-reviews, not a DM** (2 Nov 2026, Destiny: a DM gets buried). One card per waiting log in
  `CODE_CHECK_CHANNEL` (default `C0CDRV4TMCP`; Destiny, Jason and Bays are in it), claimed by the event key
  `code_check_card:<Codex ID>` with the card's ts on that event, in the same look plus a third button,
  **Mark reviewed**. Every reminder is a reply in the card's thread tagging Destiny. The button reuses the
  approval card's action id (`engine_approval_approve`) with value `CCR-<Codex ID>`, so n8n's Front Door and
  `Bays — Approval Decision` forward it unchanged and `/api/engine/approvals/decide` hands a `CCR-` id to
  `codeCheckWatch.markReviewed`: Destiny or Jason only (anyone else is told privately), one
  `code_check_marked_reviewed` event per log, the card rewritten without the button. A reviewed log gets no
  more reminders; `record_code_check` marks its card reviewed too. **Marking reviewed records no check**: the
  Code checks tab keeps the log waiting until one is recorded. A log past its reminders with no card
  gets one card and nothing after. **The check also lands in BHARAG** (2 Nov 2026, Destiny — Jegan's edit-in-place, LOOP-1793257277585-KWV1, bharag2-v0.1.22 `PATCH /api/v1/documents/:id`): `codeCheckWatch.bharagNote` finds every document in the Codex workspace (key `ingestKeyVar('codex')`) whose metadata `codex_entry_id` is the entry and merges metadata `code_check` (verdict, pay call, reason, claims not confirmed, missing, link, at, by) onto it, same id, nothing else touched. `record_code_check` does it after every check and reports `bharag_note`, never failing the check; `sync_code_check_to_bharag` (write connection, Destiny or Jason, refused on agent tokens, `dry_run`) does it for a check already recorded. The key needs BHARAG's `documents:write`; a refusal names it. It moves only the alert's start, never later than 1 Nov,
  and the tab and its figures still start at 1 Nov. `npm run test:code-check-watch`.

- **Open the log opens the post, and sending the check is the last step** (3 Nov 2026, Destiny). `codeCheckWatch.ts`.
  The card's Open the log button opens the posted Codex in the builder's log channel, in its thread: `findLogPost`
  reads the channel for Bays' top-level "Codex Entry" post carrying the exact Codex ID, a card already posted is
  rewritten when it is found, and a post not found keeps the dashboard link and says so. `prepare_code_check` (write
  connection, Destiny or Jason, refused on agent tokens, audited kind `code_checks`, migration 113,
  `engine_code_check_prepared`) saves the whole check as ready to send with its draft text, once Destiny has heard
  it. On each two-minute pass only the threads of ready checks are read. His reply there, after the save, opening
  "Code check:" and carrying the exact Codex ID, is recorded through `cc.recordCheck` with that message's link and
  time, then `afterRecord` runs the Codex note, BHARAG note and reviewed card, the same code `record_code_check` runs,
  and one line confirms it in the thread. **A verdict or pay call changed before sending is not recorded**: state
  `stopped`, and the card's thread says so, because the record would disagree with the thread. Changed wording is
  recorded and noted (`sent_differs`, `sent_text`). A thread that cannot be read stays ready. The state leaves
  `ready` before anything is written, so one message cannot record twice. No Bays tag is needed.
  `POST /api/engine/code-check/prepare` (`x-dashboard-key`, `body_b64` accepted) is the same handler, for when the
  connector's tool list has not picked the tool up.
  **Saving the check marks the card reviewed** (3 Nov 2026, Destiny): the review is done once the check is drafted, so
  `prepare` calls `reviewedOnCard` (via `check drafted`), which stops the reminders; a card that cannot be marked never
  loses the saved check and the answer says so. Sending is still what records it. A draft unsent after
  `UNSENT_AFTER_HOURS` (6) says so once in the card's thread (`code_check_draft_unsent`).

### System registry
**Four registries on one page** (decision 2026-09-14, Destiny) — Builders,
Tools, Endpoint, Workflow. **Engine writes is gone** (2026-09-22, Destiny): it
compared this database against Airtable, and Airtable is retired, so it
compared against nothing. `/api/engine-writes` went with it; the
`engine_writes` log itself is kept and still read. The Airtable bases on the
Endpoint tab are labelled as history, not live. A service's url is shown, not
edited, on the Tools tab. The workflow registry was brought in step with the
live n8n list on 2026-09-22 (13 rows added by seed, 3 corrected by migration 24,
each only where the row still held its seeded value).

**Workflow carries a `replay` column** (2026-09-23, Destiny): `auto` or `never`,
editable in place, never empty. It is the recovery watcher's policy — `never`
means a failure of this workflow is not re-run once its dependency is back but
closed as won't fix, because a chat reply arriving hours late to a thread that
has moved on is worse than none. Seeded `never` for Bays — Conversational Agent,
Bays — Front Door, Bays — Dashboard Agent, North Star — Conversational Agent and
North Star — Front Door (migration 28 on a live database, the seed on a new
one), then the three Agent Deliveries and Bays — Slack Request as each was
added; everything else `auto`.

**24 Sep 2026 registry changes** (migration 33, seed): `Research Twin —
Conversational Agent` (`u2jfe2eRQYIEtuZQ`) **retired** — unpublished, in
RETIRED / RESEARCH TWIN, replaced by Research Twin (Agent) through
`Research Twin — Agent Delivery` (`w4SdZjjpokMuWPkV`, added); `TEST —
Self-healing, Research Twin lane` (`4beRTMIlgJ0njPna`) **retired**, archived;
`Bays — Slack Request` (`DYBjrMopNqFDUV6P`, added) is the Bays agent's
Slack_Request tool, replacing a URL-placeholder HTTP tool an n8n Agent cannot
fill; `Research Twin — Tools Router` (`zikfpO0wvqzPCQuz`) keeps `production`
with a note — no callers since 24 Sep, to be retired after Monday's Weekly
Sweep and Watched Clients runs pass.

**There is no credentials registry.** The `registry_credentials` table is not
dropped, because nothing drops a table, but it is neither read nor served.

**Builders** is the roster with the live figures beside it: who they are and
what they own from `registry_people`, and open loops, oldest loop age and
entries this week read from Postgres. Nothing on it comes from a fixture, and a
figure the rows cannot support is null with a note rather than a zero.

---

## 8. Rules that apply to every row, on every screen

- **Four-field spine** on every record: `session_id`, `builder_id`,
  `subsystem`, `lane`. The lane filter lives in session state and the data
  module honours it; the dropdown was removed from the shell on 2026-09-08
  (Destiny) and can return as a page-level control when a screen needs it.
- **Tags rendered where present:** `pay_eligible`, `is_incident`,
  `self_healed`. Small, quiet, consistent everywhere.
- **Every row links back to its source** — Slack message, Airtable record, or
  n8n execution.
- **Empty states name what is missing and why.** Several Gaps tabs will be empty
  at launch. The correct empty state is a plain sentence explaining that nothing
  is recording this yet — not a shrug icon, and never filler rows.

---

## 9. BUILD_LOG.md

Maintain `BUILD_LOG.md` in the repo root. Append as you work — not a summary
written at the end.

Each entry:

```
## YYYY-MM-DD HH:MM — short title
Intent:     what you set out to do
Files:      which files changed
Problem:    what broke, with the error text verbatim
Fix:        what resolved it
Decision:   any choice made, and why
```

Never rewrite or condense earlier entries. This file is the source for BHA's
session narrations, so specificity matters more than tidiness.

At the end of each session, upload the current `BUILD_LOG.md` to Google Drive
via the Drive connector.

---

## 10. Session start checklist

1. Read this file, and run `git config core.hooksPath .githooks` (section 2, rule 7).
2. Read `README.md`.
3. Run `/mcp` and confirm Slack, Drive and n8n are attached.
4. Read `BUILD_LOG.md` to see where the last session ended.
5. State what you plan to do before doing it.

**A P1 chase goes by the newest date** (29 Dec 2026, Destiny). In `p1NudgeFlow.ts`, per loop on a nudge: a person's
newer nudge to the same recipient with a later need-by replaces it, and a Due Date moved later after the nudge went
out holds it until then. A huddle offer lists each ask under its own need-by and names another owner's loop as theirs.

**A Self-Improvement proposal is checked before its build gate** (2 Jan 2027, Destiny; LOOP-1796547660588-094C, SOP cfa87020). `server/src/sitGate.ts`: a `start_build` with a SIT-SELF `proposal_ref` needs a `proposal` whose evidence ids all resolve, whose done test is a command or a path under test/, tests/ or fixtures/, whose target record exists and whose executor is not the lane owner unless `executor_note` says why. A failure names the items and creates no gate. `npm run test:sit-self-003`.

**The daily Stage 1 evidence digest (R2)** (2 Jan 2027, Destiny; LOOP-1798531545987-FOE6; Jason's definition of 26 Dec).
`server/src/stage1Digest.ts`, every 30 minutes. While the PKU3 Stage 1 record is `in_progress`, Genie posts once per
India day (from 06:00 the next morning), days 0 to 28, in #bha-vfarm-monitoring-twin (`STAGE1_DIGEST_CHANNEL`): canopy
and root zone from the readings, airflow and disease from the people's checks, CO2 not measured, and the blind list.
Day 0 is the date of the move to `in_progress`. It passes nothing. `get_vfarm_gates` carries it as `stage1_digest`.
`STAGE1_DIGEST=off` stops it. `npm run test:stage1-digest`.
