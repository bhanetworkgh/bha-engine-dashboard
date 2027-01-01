/**
 * An MCP server, mounted on this dashboard's own Node server.
 *
 * Built 2026-09-18, on Destiny's instruction. It exists because the page is
 * client-rendered: fetching the dashboard's URL returns an empty shell, so a
 * Claude client asked "on this page I can't do X" had no way to see the app at
 * all. These tools give it the app's structure — routes, pages, panels, which
 * data feeds which panel — and its live data.
 *
 * **Mounted, not a second service.** It hangs off the same `createServer`
 * handler as `/api`, deploys with the same commit and runs in the same process
 * against the same Postgres, so there is nothing extra to keep running or to
 * keep in step.
 *
 * **No new dependency.** CLAUDE.md section 2 caps this server's dependencies at
 * `pg`, and says in as many words that the cap is the ceiling and not a
 * precedent. The MCP SDK would have been the second one, so the transport is
 * written here instead: streamable HTTP is JSON-RPC 2.0 over a POST, which is
 * `readJson` and a switch. It answers with a single JSON object, or with one
 * SSE frame when the client asks for an event stream, because the spec allows
 * either and clients differ about which they send.
 *
 * **Why the secret is in the path and why a wrong one is a 404.** The endpoint
 * is `/mcp/:secret` with `MCP_SECRET` from the environment, and anything that
 * does not match — including no `MCP_SECRET` set at all — gets the same 404 an
 * unknown route gets. Not a 401: a 401 tells a stranger the endpoint is there
 * and that they need a credential. A 404 tells them nothing.
 *
 * **Nothing under `/mcp` ever answers 401** (2026-09-18, Destiny). A 401 is
 * what starts an OAuth flow, and this server deliberately has none, so a 401
 * would send a client off to discover an authorization server that does not
 * exist. The secret in the path is the whole of the authentication, and a
 * request that fails it is a request to a route that does not exist.
 *
 * **Discovery needs the GET stream, and refusing it is what broke the
 * connector** (2026-09-18, Destiny). This server sends no server-initiated
 * messages, so a 405 on `GET` was spec-legal — and it made the endpoint
 * undiscoverable in practice. Claude's connector check opens with a `GET`,
 * read the 405 as "could not connect", could not then determine how the server
 * signs in, and fell back to OAuth dynamic client registration, which fails
 * here because there is no OAuth. So `GET` now opens a real event stream and
 * holds it: it carries no messages, which is honest, but it opens, which is
 * what the client needs to see. `OPTIONS` answers the CORS preflight and
 * `DELETE` ends a session. **The secret is still checked before any of them**,
 * so none of the three tells an unauthenticated caller that the endpoint is
 * there.
 *
 * **Two tokens, two surfaces** (2026-09-24, Destiny). `/mcp/<MCP_SECRET>` is
 * the read connection, exactly as it was. `/mcp/<MCP_WRITE_TOKEN>` is the
 * write connection: every read tool **plus** the write tools in
 * writeTools.ts. On a read connection the write tools are not registered at
 * all — not listed, and a call to one is "no such tool" — rather than listed
 * and refused, because a tool a client can see is a tool a model will try.
 * Both answer a miss with the same 404, and every call is logged with which
 * token it came in on. Set to one string, the two are one URL with write
 * access (Destiny, 2026-09-24) — see MCP_WRITE_TOKEN below.
 *
 * **A third kind of secret that can never resolve to write** (2026-09-28,
 * Destiny — NS Guardrail Contract CANON-NS-GUARDRAILS section 7: "No writes"
 * was live only on a shared connection with no server-side enforcement,
 * because in production `MCP_ONE_URL` is true and `accessFor` checked the
 * write token first, so North Star's own secret answered `write` at the
 * transport regardless of what its n8n Agent's `toolFilter` chose to show
 * the model. That made "no writes" a client-side convention, not a
 * guarantee — the SOP's own rule is that a rule enforced only in a prompt or
 * a filter will eventually be broken. An agent-scoped secret in
 * `READONLY_SECRETS` (below) is checked before both `MCP_WRITE_TOKEN` and
 * `MCP_SECRET` and always answers `read`, never `write`, however
 * `MCP_ONE_URL` is configured — a caller holding one of these secrets cannot
 * reach `create_record`/`update_record`/`archive_record`/`delete_record` or
 * any other write tool no matter what it asks for, because the transport
 * never registers them for that connection.
 */
import { writeAnswer } from './writeAnswer';
import * as changeContext from '../changeContext';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { McpError } from './source';
import { toolByName, toolCatalogue, sourceWarning, type ToolDeps } from './tools';
import { AGENT_DESCRIPTIONS } from './agentDescriptions';
import { callerStore, currentAgent } from './caller';
import { auditOpen, auditClose } from './writeTools';
import { COPY_TOOLS, copyNote } from './trueHomeTools';
import * as intentCheck from '../intentCheck';
import { withSendBlock } from '../sendOutcome';
import * as nudgeRetry from '../nudgeRetry';
import * as nudgeGuard from '../nudgeGuard';
import * as p1Request from '../p1Request';
import * as genieApprovals from '../genieApprovals';
import { namedId } from '../recordArgs';

/** The protocol revisions this server knows how to speak. Newest first. */
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const SERVER_INFO = { name: 'bha-engine-dashboard', title: 'BHA Engine Dashboard', version: '1.0.0' };

export const MCP_SECRET = process.env.MCP_SECRET?.trim() || null;
export const MCP_SECRET_VAR = 'MCP_SECRET';

/**
 * The write connection's path secret (2026-09-24). No default, on the rule the
 * read secret follows.
 *
 * **Set to the same string as `MCP_SECRET`, the one existing URL becomes the
 * write connection** (decision 2026-09-24, Destiny). The connector already in
 * Claude points at `/mcp/<MCP_SECRET>`, and a second URL meant adding a second
 * connector; with the two equal, refreshing the tool list on the existing one
 * brings the write tools in. Set to a different string, the two URLs are
 * separate as first built: the read URL never lists a write tool. `accessFor`
 * checks the write token first, so the shared case always answers as write.
 */
const WRITE_RAW = process.env.MCP_WRITE_TOKEN?.trim() || null;
export const MCP_WRITE_TOKEN = WRITE_RAW;
export const MCP_WRITE_TOKEN_VAR = 'MCP_WRITE_TOKEN';
/** True where the read secret and the write token are one string, so one URL carries both. */
export const MCP_ONE_URL = Boolean(WRITE_RAW && WRITE_RAW === MCP_SECRET);

/**
 * Agent-scoped secrets that can only ever answer `read` (2026-09-28). Named
 * `READONLY_SECRETS_<NAME>` so each one is a variable named for who holds it,
 * the same rule the BHARAG lane keys follow — a shared secret here would be
 * the same unauthenticated-shared-connection problem this exists to close.
 * `READONLY_SECRETS_NORTH_STAR` is the first: North Star's own path,
 * distinct from `MCP_SECRET`/`MCP_WRITE_TOKEN`, checked before either so it
 * can never resolve to `write` even if `MCP_ONE_URL` is true.
 */
export type McpAccess = 'read' | 'write';

/**
 * One token per agent, each naming who holds it and what it may call
 * (2026-09-28, Destiny — Agent Upgrade Plan step 1.4).
 *
 * Until this, Bays and Research Twin connected with the one shared write
 * secret — the same string as Claude's connector — so every write in
 * `engine_mcp_writes` read as the same anonymous caller, and the only limit on
 * what each agent could call was its own n8n `toolFilter`: a client-side
 * convention. Now:
 *
 *  - **The token decides the name.** It is written to `engine_mcp_writes.agent`
 *    on every write (caller.ts), and nothing the caller sends can change it.
 *  - **The token decides the tools, on the server.** `tools` mirrors the
 *    agent's n8n allow-list; a tool outside it is not listed and a call to it
 *    is refused and logged, whatever the client's filter says.
 *  - **A read-only token can never resolve to write**, however `MCP_ONE_URL` is
 *    set: agent tokens are checked before the shared secrets.
 *
 * A token is accepted two ways: as the path (`/mcp/<token>`, the same shape the
 * agents use today, so a switch is one URL edit) or as
 * `Authorization: Bearer <token>` on `/mcp/agent` (the plan's end state, once
 * each agent has a bearer credential in n8n). Unset variables are skipped. The
 * shared `MCP_SECRET` / `MCP_WRITE_TOKEN` keep working, as agent null, for
 * Claude's connector.
 */
interface AgentKey {
  agent: string;
  env: string;
  secret: string;
  access: McpAccess;
  tools: ReadonlySet<string> | null;
}

/** Bays' scope. Genie holds all of it too (Genie rebuild step 13.1, 20 Nov 2026), so a tool added here reaches both. */
const BAYS_TOOLS: ReadonlySet<string> = new Set([
        // 2026-11-14 (D4): the daily outside digest from BHA RSS, the one read of outside sources.
        'read_outside_digest',
        // 2026-11-17 (Genie rebuild 7 and 8): one shared memory, and what every part of the engine is doing.
        'read_shared_memory', 'read_engine_activity', 'write_shared_memory',
        // 2026-11-19 (Genie rebuild 10.1): GitHub, Render, n8n building and deep questions go to Genie, in the same thread.
        'ask_genie',
        // 2026-11-05: a Stage 1 agreement to Destiny's or Jason's own DM, never through the agent.
        'send_agreement',
        // 2026-11-04: the Media Twin's drafts whole, so a reliability claim is read in full, never from its hook.
        'read_media_posts',
        // 2026-12-06 (70X6): the read-only BEFG Honest Gate row guard.
        'check_befg_rows',
        // 2026-12-08 (SIT-SELF-001, DLT7): the Self-Improvement Twin's compliance guard on every draft proposal.
        'check_sit_draft', 'save_run_state', 'read_run_state', 'read_p1_failures', 'ack_p1_failure', 'read_past_due_misses',
        // 2026-12-20 (Genie Builder V1.5, Jason in C0ASMPYQLG3 1797785861.572699): the Self-Improvement Twin friction hook and the
        // Owner_Correction proposal.
        'read_friction_events', 'log_friction_event', 'propose_owner_correction',
        // 2026-12-20 (Self-Improvement Twin v1, Jason in C0ASMPYQLG3 1797785861.572699, LOOP-1797795131792-7YOS): the decision store and the proposal card.
        'read_si_decisions', 'record_si_decision', 'post_si_proposal_card',
        // 2026-12-01 (Jason, C0AFR4BH9UH 1796058163.688259): a governance note on a draft, Jason or Destiny as requester.
        'note_media_post',
        // 2026-12-05 (Jason, C0AFR4BH9UH 1796415930.613339): a draft's clip and still, Jason or Destiny as requester.
        'set_media_post_media',
        // 2026-12-15 (Jason, C0AFR4BH9UH 1797365088.499029): a draft's structured tags and loop links.
        'set_media_post_links',
        // 2026-11-30: one change to several loops, preflighted, with a report per loop (SOP 29477df9, Jason 1795594306.198129).
        'update_records',
        // 2026-12-07 (Jason, C0CPX8TMR1B 1796655595.458059): reject an engine approval card with a reason, when Destiny or Jason asks.
        'reject_approval',
        // 2026-12-11 (Jason, #workflow-logs-kavin 1797009689.842149, SOP 8800e110 s9): a P1 proof pack checked against the Evidence Promotion bar.
        'promote_proof_pack',
        // 2026-12-07 (Jason, C0ASMPYQLG3 1796658701.755099): file records, Media / Evidence Ingestion v1.
        'read_big_media', 'find_assets', 'register_asset', 'register_drive_folder', 'label_asset', 'link_asset', 'unlink_asset',
        // 2026-12-09 (SOP 3e688a7e, 97UU): a loop's proof files attached from its threads.
        'attach_loop_proof',
        'big_media_from_slack',
        'link_big_media',
        'list_writable_kinds', 'find_records', 'create_record', 'update_record', 'archive_record', 'delete_record',
        'get_page_data', 'get_health', 'get_recovery_status', 'list_n8n_workflows', 'get_n8n_workflow',
        // 2026-12-16 (Destiny, loop 8XCU): the channel archives were retired on 23 Nov, so the Workspace Digest reads Slack itself.
        'read_slack',
        'read_slack_file', 'share_doc', 'grant_drive_access', 'create_doc', 'send_nudge', 'post_file',
        // 2026-12-04 (Destiny): a nudge on everything a person holds, the complete list built in code.
        'nudge_outstanding',
        // 2026-12-11 (Destiny; Jason on Genie Builder v1): what happened to a nudge, in the person's own words, and how nudges land.
        'record_nudge_outcome', 'set_nudge_due', 'read_nudges', 'read_nudge_outcomes', 'read_nudge_retries',
        // 2026-12-12 (Destiny; Jason on RXRS, C0ASMPYQLG3 1797033067.209039): the Milestone model.
        'create_milestone', 'update_milestone', 'link_milestone', 'list_milestones', 'propose_milestone_dates',
        // 2026-12-30 (Jason, C0CMPB01EQN): governed approvals. The server reads the approver's own Slack message.
        'apply_approval_command', 'read_approval_state',
        // 2026-12-31 (Jason, C0C24D5PZQE): pay holds judged in shadow, and Jason's own switch message applied.
        'evaluate_pay_holds', 'set_pay_hold_writer',
        // 2026-12-31 (Jason, same thread): the engine-doctrine posting guard's audit read.
        'read_posting_violations',
        'create_client_report_doc', 'get_execution_quota',
        // 2026-10-07: speech to text for a voice note or audio file (834A).
        'transcribe_slack_audio',
        // 2026-12-09: what a Slack picture or video shows (97UU, Jason in C0ASMPYQLG3 1796738518.750439).
        'read_slack_media',
        // 2026-12-24 (ERC2, Jason in C0ASMPYQLG3 1798119672.505189): invoice proof checked against the parts list.
        'check_document_evidence',
        'check_media_evidence',
        // 2026-10-05: reminder posts Slack holds and sends as Bays.
        'schedule_reminder', 'list_reminders', 'cancel_reminder',
        // 2026-12-21 (Destiny; Jason in C0ASMPYQLG3 1797862284.271399, TIXM): list and clear the nudges and reminders waiting only on Closed loops.
        'list_closed_loop_followups', 'clear_closed_loop_followups',
        // 2026-12-23 (Destiny; Jason in C0BN30RU3UK 1796930429.232239, JQBA): is a loop finished, and put its close to its owner.
        'check_loop_closure', 'propose_loop_close',
        // 2026-12-26 (Destiny): every open loop of one person, sorted into what can be done today. A read.
        'read_finishable_loops',
        // 2026-12-24 (Jason, C0ASMPYQLG3 1798072605.472359, SOP 39b75a8f): a listed loop's closure read against the P1 safety bar, shadow only.
        'check_p1_safety_bar',
        // 2026-12-25 (Jason, C0ASMPYQLG3 1797785861.572699, 2DRC): the daily Genie Builder check, read only.
        'read_builder_harness',
        // 2026-12-23 (Jason, C0BN30RU3UK 1798048451.086529, SOP e8688a56): where the five-step P1 nudge pattern stands.
        'read_p1_nudge_flow',
        // 2026-10-01: what may be said about vFarm (T0NO).
        'read_media_doctrine', 'read_publication_decision', 'read_doctrine_gap_summary',
        // 2026-10-08: the candidate flow from Slack. Granted to the write connection on 25 Sep and
        // left off this list when tokens were scoped on 28 Sep, so Bays saved a candidate's pattern
        // with create_record instead (BP-GENIE-1791419670135-5KR7).
        'draft_pattern_candidate', 'register_pattern_candidate',
        // 2026-10-09: the vFarm stage gates and 5-rack offer (7S0O). Bays reads them and writes what
        // Jason gives it; deleting fixtures stays with a person on the connector.
        'get_vfarm_gates', 'write_vfarm_gate',
        // 2026-10-10: the way back from share_doc. Behind the same approval card.
        'unshare_doc',
        // 2026-10-10: Jason's go-time notice: every agent reads Logstream and engine.event.v1.
        'read_logstream', 'read_engine_events', 'read_change_record',
        // 2026-12-16 (THKU): Closed loops without evidence, and why a close was refused.
        'read_closed_evidence',
        // 2026-10-11: Decision Watch (5YQA). Bays opens, lists and closes; running the pass stays with a person.
        'open_decision_watch', 'list_decision_watches', 'close_decision_watch',
        // 2026-11-26: the closure SOP check over every watch (Jason, C0ASMPYQLG3 1795642017.292079).
        'classify_decision_watches',
        // 2026-12-02: the watch Supervisor's shadow verdicts (Jason, C0ASMPYQLG3 1796235110.417289).
        'read_watch_supervisor',
        // 2026-10-11: attach an SOP written after the watch was opened (Jason, 1791746835.121559).
        'update_decision_watch',
        // 2026-10-18: pause a watch's reminders until a date the person names, at most 14 days,
        // instead of cancelling it and opening a new one (Kaiqi, #workflow-logs-kaiqi).
        'snooze_decision_watch',
        // 2026-12-06 (XC83, Jason in D0ADPRRQW5C 1796133129.574059): a watch waits on upstream work, so its owner
        // is not reminded as if they could act.
        'set_watch_upstream',
        // 2026-10-14: read an SOP whole after a search finds it, so a blocked builder is walked
        // through the right section of an Operator Playbook (ZZVU).
        'read_sop',
        // 2026-10-18: the Engine Surfaces Contract's read (see North Star's entry).
        'read_buyer_flow',
        // 2026-10-19: the self-healing scorecard, so a figure Bays quotes is the page's figure.
        'read_self_healing',
        // 2026-10-25: void a parked log when its builder, Jason or Destiny asks in a thread (Kaiqi,
        // #bha-log-reviews 1792899253.224039). Its dry run lists the Codex logs for the same recording,
        // which is what Bays checks before saying there is no newer submission.
        'void_parked_log',
        // 2026-11-28 (Destiny, SOP 8996e4da): draft an excused session for a builder's hard-block day and read
        // them. Deciding one stays with Destiny or Jason on the connector.
        'draft_excused_session', 'read_excused_sessions',
        // 2026-10-27: the CST help pages with their stage (draft, checked by Hardik, in cst-help-manuals),
        // so a draft is never quoted to a customer as final. Writing them stays with Destiny on the connector.
        'read_help_pages',
        // 2026-10-29: the code checks and November's outputs (Jason, DM 1793181986.036119). Bays reads what is
        // waiting and what each check found; recording a check stays with Destiny until D6 opens it.
        'read_code_checks',
        // 2026-10-28 (D3): the evidence store, so a decision's evidence is read from the one copy the
        // dashboard holds, by name, never from a link that can move. A read.
        'read_evidence',
        // 2026-10-28 (D3): "Bays, save this into the evidence store" on a file posted in Slack. Saves one
        // document and never edits one; who may ask is held on the server.
        'save_evidence',
        // 2026-10-28: "how much OpenRouter / Twilio credit is left?" asked in Slack. Both balances read now
        // through n8n, judged against the SOP floors. A read; it tops nothing up.
        'check_service_balances',
        // 2026-12-06 (Destiny; LOOP-1796468670117-GG96, Jason 3 Dec): which card each service bills, the SOP Core
        // Infra Billing Rails verdict, the run rate and one proposed action each. A read; it proposes, a person approves.
        'read_billing_rails',
        // 2026-12-09 (Destiny; Jason in C0AFPJ5S1C1 1794334139.739009, the RAEI supporting build v0): the first tagged
        // buyer watch in one read: tagged and untagged posts, the counts, and the seven fields filled from the records.
        'read_first_buyer_watch',
        // 2026-12-09 (Destiny; LOOP-1796421354990-IHWH): CI for a PR or commit, from GitHub Actions runs for the exact head
        // SHA (Jason's agreed path), so Genie stops reading the check-runs endpoint that answers 403. A read.
        'read_ci_status',
        // 2026-12-23 (Destiny; LOOP-1797861489159-3ACF, Jason 21 Dec): the CI job steps and vFarm's own stats check for a deploy
        // commit, in one audited run stored as evidence. It changes nothing in vFarm or GitHub.
        'verify_vfarm_deploy',
        'read_onshape',
        // 2026-11-04 gave Bays the five live service reads (read_github, read_render, read_twilio, read_elevenlabs,
        // read_stripe); removed 2026-11-20 (Destiny, Genie rebuild audit): GitHub, Render, Twilio, ElevenLabs and Stripe
        // are Genie's, read through their own servers, and Bays has not used them since 19 Nov.
        // 2026-11-19 (Destiny): "how much Apify is left this month?" asked in Slack. Usage and runs, read only.
        'read_apify',
        // 2026-11-04 (Destiny): the automatic code check runs on this token. Only the finished check comes back
        // here; Destiny's Approve is what posts it.
        'submit_code_check_draft',
        // Reads the check needs beside the five above.
        'read_open_loops', 'read_monitoring_twin', 'read_vfarm_history',
        // 2026-12-13: threshold records by id, a small read (DW-1796658247253-80B4).
        'read_monitoring_threshold',
        // 2026-10-30: "Bays, register this tool in the dashboard" from Slack (Destiny). Reads and writes
        // the System Registry's services, endpoints and workflows; no secret is ever written (held on the
        // server), and remove and restore are Destiny's or Jason's.
        'read_registry', 'write_registry',
        // 2026-11-02 (Destiny): "Bays, move Shibu to Form 2" from Jason. Stage 1 to 2 only, Jason or Destiny
        // only, and on this token it never moves anything itself: it posts an Approve / Cancel card in
        // #bha-engine-alerts and the lead moves when one of them approves.
        'move_buyer_to_form_2',
        // 2026-11-08 (Destiny; Jason in #all-bayshorizonnetwork 1794151650.032329): correct an SOP in place
        // when Destiny or Jason asks, instead of ingesting a second copy. Same id, old text on the audit line.
        'edit_sop',
        // 2026-12-11 (Destiny; Jason, C0AFR4BH9UH 1796926139.700239): add a section to the end of an SOP, never replacing it.
        'append_sop',
        // 2026-11-11: the Sovereign Context Layer (see North Star's entry).
        'read_true_home', 'read_record_history', 'read_dropped_by_ruling',
        // 2026-11-20: the Production-Income Board (Jason, 1795202126.334919). A read.
        'read_income_board',
        // 2026-12-03 (Jason, D0AF0DG8ZPY 1796170692.647259): Decision Watch lessons. A read.
        'read_watch_lessons',
]);

const AGENT_KEYS: ReadonlyArray<AgentKey> = (
  [
    {
      agent: 'north_star',
      env: 'READONLY_SECRETS_NORTH_STAR',
      access: 'read',
      tools: new Set([
        // 2026-11-14 (D4): the daily outside digest from BHA RSS, the one read of outside sources.
        'read_outside_digest',
        // 2026-11-19 (Destiny): what Apify (BHA RSS's transcripts and LinkedIn) has cost this month. Read only.
        'read_apify',
        // 2026-11-17 (Genie rebuild 7 and 8): one shared memory, and what every part of the engine is doing.
        'read_shared_memory', 'read_engine_activity',
        'read_slack', 'read_open_loops', 'get_priority_evidence', 'find_records', 'get_page_data',
        'get_health', 'get_recovery_status', 'list_n8n_workflows', 'get_n8n_workflow', 'read_slack_file',
        'rank_lanes', 'lane_health',
        // 2026-10-01: what may be said about vFarm (T0NO).
        'read_media_doctrine', 'read_publication_decision', 'read_doctrine_gap_summary',
        // 2026-10-09: where the vFarm stage gates and the pilot offer stand (7S0O). A read.
        'get_vfarm_gates',
        // 2026-10-10: recurring faults and what was done about them, for guidance on a Logstream job.
        'read_logstream', 'read_change_record',
        // 2026-10-10: the engine's own events (engine.event.v1), Jason's go-time notice.
        'read_engine_events',
        // 2026-10-11: what the cabinet is doing, its cycle boundary and the evidence rules (IMFX).
        'read_monitoring_twin',
        // 2026-10-18: the Engine Surfaces Contract. Where a vFarm lead is and what Stripe has seen,
        // with no personal field, and any SOP read whole (the contract is one).
        'read_buyer_flow', 'read_sop',
        // 2026-10-27: the CST help pages with their stage (draft, checked by Hardik, in cst-help-manuals),
        // so a draft is never quoted to a customer as final. Writing them stays with Destiny on the connector.
        'read_help_pages',
        // 2026-10-29: the code checks (Destiny's second review of approved logs) and November's outputs, so a
        // lane's "done" is weighed against what a check found live. A read; recording stays with Destiny.
        'read_code_checks',
        // 2026-10-28 (D3): the evidence store, so a decision's evidence is read from the one copy the
        // dashboard holds, by name, never from a link that can move. A read.
        'read_evidence',
        // 2026-11-11: the Sovereign Context Layer. Where a fact lives before acting on it, and a record's earlier versions.
        'read_true_home', 'read_record_history', 'read_dropped_by_ruling',
        // 2026-11-20: the Production-Income Board (Jason, 1795202126.334919). A read.
        'read_income_board',
        // 2026-12-03 (Jason, D0AF0DG8ZPY 1796170692.647259): Decision Watch lessons, so North Star ties a watch
        // near escalation to engine health. A read.
        'read_watch_lessons',
      ]),
    },
    {
      // 1 Nov 2026, Destiny: the Media Twin agent (n8n Agent, BHA Media Twin). It reads; its drafts and
      // Jason's decisions are written by its own n8n workflows over the engine routes, never by the agent.
      agent: 'media_twin',
      env: 'MCP_AGENT_TOKEN_MEDIA_TWIN',
      access: 'read',
      tools: new Set([
        // 2026-11-14 (D4): the daily outside digest from BHA RSS, the one read of outside sources.
        'read_outside_digest',
        // 2026-11-17 (Genie rebuild 7 and 8): one shared memory, and what every part of the engine is doing.
        'read_shared_memory', 'read_engine_activity',
        'read_media_posts', 'read_slack', 'find_records', 'read_slack_file',
        // 2026-12-07: file records by loop, rack, plant, date and vantage (Media / Evidence Ingestion v1).
        'find_assets',
        // 2026-12-18: the bucket library, where every builder photo and video lands whatever its size.
        'read_big_media',
        'read_media_doctrine', 'read_publication_decision', 'read_media_post_log',
        'read_engine_events', 'read_sop', 'read_evidence', 'get_vfarm_gates',
        // 2026-11-11: the Sovereign Context Layer (see North Star's entry).
        'read_true_home', 'read_record_history', 'read_dropped_by_ruling',
      ]),
    },
    {
      agent: 'research_twin',
      env: 'MCP_AGENT_TOKEN_RESEARCH_TWIN',
      access: 'write',
      tools: new Set([
        // 2026-11-14 (D4): the daily outside digest from BHA RSS, the one read of outside sources.
        'read_outside_digest',
        // 2026-11-17 (Genie rebuild 7 and 8): one shared memory, and what every part of the engine is doing.
        'read_shared_memory', 'read_engine_activity', 'write_shared_memory',
        'find_records', 'read_publication_decision', 'read_doctrine_gap_summary', 'write_research_finding', 'write_commercial_card_fields', 'compute_lane_state',
        'queue_followup_research', 'update_watched_client_question', 'create_client_report_doc',
        // 2026-10-10: a fault's own history, read before writing the finding on a Logstream job.
        'read_logstream', 'read_change_record',
        'read_engine_events',
        // 2026-10-11: the crop cycle's real boundary and what Coimbatore data may be used for (IMFX),
        // so a finding never infers a stage the cabinet does not run.
        'read_monitoring_twin', 'read_media_doctrine',
        // 2026-10-18: the Engine Surfaces Contract. Where a vFarm lead is and what Stripe has seen,
        // with no personal field, and any SOP read whole (the contract is one).
        'read_buyer_flow', 'read_sop',
        // 2026-10-27: the CST help pages with their stage (draft, checked by Hardik, in cst-help-manuals),
        // so a draft is never quoted to a customer as final. Writing them stays with Destiny on the connector.
        'read_help_pages',
        // 2026-10-28 (D3): the evidence store, so a decision's evidence is read from the one copy the
        // dashboard holds, by name, never from a link that can move. A read.
        'read_evidence',
        // 2026-11-11: the Sovereign Context Layer (see North Star's entry).
        'read_true_home', 'read_record_history', 'read_dropped_by_ruling',
      ]),
    },
    {
      agent: 'bays',
      env: 'MCP_AGENT_TOKEN_BAYS',
      access: 'write',
      tools: BAYS_TOOLS,
    },
    {
      // 2026-10-22, Destiny: Hardik's independent audit of the Stripe -> ledger path (Jason's
      // acceptance pass on the controlled $1 run, #vfarm-early-access 1792596244.622659).
      // A person's look-only key for his own Claude or Codex: reads only, and never a write
      // tool, so the audit cannot change what it is checking. A read token never resolves to write.
      agent: 'hardik_audit',
      env: 'READONLY_SECRETS_HARDIK_AUDIT',
      access: 'read',
      tools: new Set([
        'query_postgres', 'describe_schema', 'get_health', 'search_logs',
        'list_pages', 'get_page_structure', 'get_page_data',
        'read_buyer_flow', 'read_engine_events', 'read_sop',
      ]),
    },
    {
      // 2026-10-11: Slack Genie (Kaiqi's service), LOOP-1791653985161-QRTH. Jason's go-time notice:
      // Genie reads the same two surfaces the three agents read, read-only, so it never builds its
      // own view of incidents. 20 Nov 2026 (Destiny, Genie rebuild step 13): Genie became the one agent people
      // tag, so this key became a write key with Bays' whole scope. The variable keeps its old name.
      agent: 'genie',
      env: 'READONLY_SECRETS_GENIE',
      access: 'write',
      tools: new Set([
        // 2026-11-20 (Destiny, Genie rebuild step 13.1): Genie is the one agent people tag, so it holds every
        // tool Bays holds, writes included, on this same key. ask_genie is left off: Genie does not ask itself.
        ...[...BAYS_TOOLS].filter((t) => t !== 'ask_genie'),
        // 2026-11-20 (Destiny, step 13): what Bays did through n8n nodes Genie had no tool for: read and change a
        // Google Doc, and post into another channel (as Genie; unknown destinations wait on an approval card).
        'read_doc', 'edit_doc', 'post_channel_message',
        // 2026-12-30 (8KZ0, front door Phase 1.1): Genie writes the P1 request and the builder confirms it.
        'draft_p1_request', 'read_p1_requests',
        // 2026-11-23 (Destiny; Jason in C0ASMPYQLG3 1795434107.741089): Genie records what Jason rules, so an SOP
        // or a spec it is asked for is written, not handed back to a person. log_sop holds Destiny or Jason as the
        // only requesters, and the intent check reads the ask first.
        'log_sop',
        // 2026-11-22 (Destiny; Jason 1795291672.614769): every build Genie does, or a builder does without it, is
        // recorded with its reuse check, and Genie reads past builds before planning a new one.
        'read_genie_builder', 'record_genie_build',
        // 2026-12-02 (Destiny; Genie Builder Phase 1, M7V3): Genie starts its own builds at the gate, logs the
        // choice and the used / not used answer, on the asker's behalf.
        'start_build', 'choose_build_path', 'record_build_outcome',
        // 2026-12-25 (Jason in C0ASMPYQLG3 1798160434.086219): the P1 debrief on the gate, and the Twin's read of them.
        'write_build_debrief', 'scan_build_debriefs',
        // 2026-11-23 (Destiny, LOOP-1795129089361-Q9GO): Genie reads the outside-source scores it helped build
        // (list_decision_watches already comes with Bays' scope).
        'read_outside_sources',
        // 2026-11-20 (Destiny): Genie answers priority, ranking and lane-health asks itself, the way Bays did,
        // instead of handing almost every ask to North Star. The three reads North Star ranks from.
        'rank_lanes', 'lane_health', 'get_priority_evidence',
        // 2026-11-20 (Destiny, Jason 1795202126.334919): the Production-Income Board, read and kept on his ask.
        'read_income_board', 'set_income_board_item',
        // 2026-12-07 (Destiny; Jason in C0ASMPYQLG3 1796660616.077389, BG-1796661501917-FLIO): Destiny's hardware-pay SOP
        // on a loop, read only, with a suggested HOLD / PARTIAL / FULL note for Destiny to approve.
        'run_hardware_pay_sop',
        // 2026-12-07 (Jason in C0AUKTND199 1796668875.416499): approved logs still missing parts, by builder. A read.
        'read_approved_gaps',
        // 2026-12-22 (Jason in C0AFR4BH9UH 1797967748.754029): the pilot update stream, read only. Its sends are a person's click.
        'read_pilot_stream',
        // 2026-11-23 (Destiny, LOOP-1795365194865-CV3L): the Decision Watch pay penalty, read only.
        'read_watch_penalties',
        // 2026-12-03: Decision Watch lessons (why each class matters, why watches were missed). A read.
        'read_watch_lessons',
        // 2026-11-14 (D4): the daily outside digest from BHA RSS, the one read of outside sources.
        'read_outside_digest',
        // 2026-11-17 (Genie rebuild 7 and 8): one shared memory, and what every part of the engine is doing.
        'read_shared_memory', 'read_engine_activity',
        'read_logstream', 'read_engine_events', 'read_change_record',
        // 2026-12-16 (THKU): Closed loops without evidence, and why a close was refused.
        'read_closed_evidence',
        // 2026-10-14: EG4N (LOOP-1791557096136-EG4N). "Are we ready?" and "can we say X?" are
        // answered from the T0NO claim and the current VRFK decision for surface genie_ns, the
        // same resolver Media Twin and the three agents read, never from raw engine_events rows.
        'read_media_doctrine', 'read_publication_decision',
        // 2026-10-18: the Engine Surfaces Contract. Genie answers "where is this buyer" and "has
        // Stripe seen a payment" from the engine's read, never its own, and reads SOPs whole.
        'read_buyer_flow', 'read_sop',
        // 2026-10-22: Jason's ask on the 22 Oct log (C0AFPJ5S1C1 1792680780.486439): Genie answers
        // "is this rack live or simulated" from each farm's evidence_status, and "is Pilot 1 ready"
        // from the gate records, never on its own. Both reads; the answer contract is the SOP
        // "SOP -- Genie Answer Contract: Payments, Rack Evidence and Pilot 1 Readiness".
        'read_monitoring_twin', 'get_vfarm_gates',
        // 2026-10-24 (D5): the rows behind the twin's summary (readings, rover runs, frames,
        // events, alert history, layout), so Genie answers from what vFarm sent, never a guess.
        'read_vfarm_history',
        // 2026-10-27 (7RZT): "is the engine under strain?" is answered from read_engine_strain's audience
        // lines, never from raw events: slower, some may fail, a person answers; never "down".
        'read_engine_strain',
        // 2026-10-27: the CST help pages with their stage (draft, checked by Hardik, in cst-help-manuals),
        // so a draft is never quoted to a customer as final. Writing them stays with Destiny on the connector.
        'read_help_pages',
        // 2026-10-28 (D3): the evidence store, so a decision's evidence is read from the one copy the
        // dashboard holds, by name, never from a link that can move. A read.
        'read_evidence',
        // 2026-11-05 (RW4J) gave Genie the five live service reads; removed 2026-11-17 (Destiny): Genie reads
        // GitHub, Render, Twilio, ElevenLabs and Stripe through their own MCP servers, not through here.
        // 2026-11-08: Jason on the 7 Nov log. "What does X run on, and what is its backup?" is answered from
        // read_providers, each part read from its own source, never from memory.
        'read_providers',
        // 2026-11-11: the Sovereign Context Layer (see North Star's entry).
        'read_true_home', 'read_record_history', 'read_dropped_by_ruling',
        // 2026-11-13 (Destiny, Jason on 408M 2 Nov): the rack's outages by cause and whether each counts
        // against a run, so Genie answers reliability questions from the encoded rule, never a raw count.
        'classify_outages',
        // 2026-11-16 (Destiny, Genie step 3.2 test): "list my open loops" is answered from the loop board,
        // the same read North Star ranks from, never from decision watches or memory.
        'read_open_loops',
        // 2026-11-16 (Destiny, the Claude and ChatGPT Slack features): "where did we decide X?" is searched
        // in Slack itself, read as North Star's bot, the same read North Star uses.
        'read_slack',
        // 2026-11-19 (Destiny, Genie rebuild 10.3): Genie runs the code review at submission, so it reads the records
        // the review checks claims against: any loop, log or record, and the earlier code checks. Both reads.
        'find_records', 'read_code_checks',
      ]),
    },
  ] as Array<Omit<AgentKey, 'secret'>>
)
  .map((k) => ({ ...k, secret: process.env[k.env]?.trim() || '' }))
  .filter((k) => k.secret.length > 0);

/** Names the agent-token variables that are set, for the boot line. Never the values. */
export function agentTokensConfigured(): string[] {
  return AGENT_KEYS.map((k) => `${k.agent} (${k.env}, ${k.access}, ${k.tools ? k.tools.size : 'all'} tools)`);
}

/**
 * 25 Dec 2026: a build debrief names when each source was read, and most reads never said (Genie's first real debrief was
 * refused on two of four). Every read's answer now carries read_at; one that has its own keeps it, a cached time included.
 */
export function stampRead(reads: boolean, value: unknown): unknown {
  if (!reads || !value || typeof value !== 'object' || Array.isArray(value) || 'read_at' in value) return value;
  return { read_at: new Date().toISOString(), ...value };
}

/** What a request resolved to: its access, and for an agent token, who and what. */
interface Resolved {
  access: McpAccess;
  agent: string | null;
  scope: ReadonlySet<string> | null;
}

/** A page action never reaches this transport; were one to, it would see the read catalogue. */
function mcpAccess(a: 'read' | 'write' | 'page'): McpAccess {
  return a === 'page' ? 'read' : a;
}

export function mcpConfigured(): boolean {
  return Boolean(MCP_SECRET);
}

export function mcpWriteConfigured(): boolean {
  return Boolean(MCP_WRITE_TOKEN);
}

/** The path the connector is pointed at, for the boot line. The secret is never printed. */
export function mcpMountPath(): string {
  return '/mcp/<MCP_SECRET>';
}

/* --------------------------------------------------------------- JSON-RPC */

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

function result(id: RpcRequest['id'], value: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result: value };
}

function failure(id: RpcRequest['id'], code: number, message: string, data?: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: data === undefined ? { code, message } : { code, message, data } };
}

/* ------------------------------------------------------------------ logging */

/** Arguments are logged whole up to this, so a call can be reproduced from the log. */
const MAX_LOGGED_ARGS = 400;

function logCall(access: McpAccess, name: string, args: unknown, outcome: string, ms: number, bytes: number | null): void {
  const a = JSON.stringify(args ?? {});
  const shown = a.length > MAX_LOGGED_ARGS ? `${a.slice(0, MAX_LOGGED_ARGS)}…` : a;
  const agent = currentAgent();
  console.log(`[mcp:${access}${agent ? `:${agent}` : ''}] ${name} ${shown} — ${outcome} in ${ms}ms${bytes === null ? '' : `, ${bytes} bytes`}`);
}

/** The catalogue this caller may see: its access's tools, narrowed to its scope. */
function catalogueFor(deps: ToolDeps): ReturnType<typeof toolCatalogue> {
  const all = toolCatalogue(mcpAccess(deps.access));
  const scoped = deps.scope ? all.filter((t) => deps.scope!.has(t.name)) : all;
  // 2 Nov 2026 (token cost): an agent token is served the shorter descriptions in
  // agentDescriptions.ts; every other caller keeps the full ones.
  if (!deps.agent) return scoped;
  return scoped.map((t) => {
    const short = AGENT_DESCRIPTIONS[t.name] ? { ...t, description: AGENT_DESCRIPTIONS[t.name] } : t;
    // 13 Nov 2026 (the intent check): a checked agent is shown the `ask` argument on every checked tool.
    if (!intentCheck.CHECKED_AGENTS.has(deps.agent!) || !intentCheck.CHECKED.includes(t.name)) return short;
    const schema = (short.inputSchema ?? {}) as { properties?: Record<string, unknown> };
    return { ...short, inputSchema: { ...schema, properties: { ...(schema.properties ?? {}), ask: intentCheck.ASK_PROPERTY } } } as typeof short;
  });
}

/* -------------------------------------------------------------- the methods */

async function handleRpc(req: RpcRequest, deps: ToolDeps): Promise<Record<string, unknown> | null> {
  const method = typeof req.method === 'string' ? req.method : '';
  const isNotification = req.id === undefined || req.id === null;
  const params = (req.params && typeof req.params === 'object' && !Array.isArray(req.params) ? req.params : {}) as Record<string, unknown>;

  switch (method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : null;
      const client = params.clientInfo && typeof params.clientInfo === 'object' ? (params.clientInfo as { name?: string }).name : null;
      console.log(`[mcp] initialize — client ${client ?? 'unnamed'}, protocol ${asked ?? 'unstated'}`);
      const warn = sourceWarning();
      if (warn) console.warn(`[mcp] ${warn}`);
      return result(req.id, {
        protocolVersion: asked && SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          [
            'This dashboard is client-rendered, so fetching its URL returns an empty shell. Read it here instead.',
            '',
            'When something looks wrong or empty on a page, start at get_health and get_mirror_status. A page showing nothing usually means an unread mirror rather than an empty system: every record kind is a copy of an upstream table, and a copy nobody has filled looks exactly like a source with nothing in it. get_mirror_status says which of the two in one call; diff_source_vs_mirror settles it against the source, at the cost of reading that source whole; resync fills it by running the page\u2019s own button.',
            '',
            'When you want to understand the app rather than debug it: list_pages, then get_page_structure for the page in question — that is the tool that says what a panel is and what feeds it. get_page_data says what a page would render right now, and takes a `fields` list of dot paths when you want two numbers rather than a whole payload.',
            '',
            'query_postgres answers anything about the held data directly, as one read-only SELECT — bind values as parameters. describe_schema gives the real column names, read from the database rather than from the repository. search_logs covers what this process has served since it booted, and says so rather than implying silence.',
            '',
            'Two things hold across every tool. Each one reports what it could not answer rather than guessing — an unconfigured source is "not configured" and never "healthy", a cut payload says it was cut, and a name that is ambiguous is refused with the candidates named. And every mutating tool previews before it acts: called without a token it changes nothing and hands back what it would do, plus a short-lived token that works once.',
            ...(deps.access === 'write'
              ? [
                  '',
                  'This is the WRITE connection. Beside the reads it carries list_writable_kinds, create_record, update_record, archive_record and delete_record. Start with list_writable_kinds: it names every writable kind, its required fields, its allowed values and which guards apply. Every write goes through the same server function n8n\u2019s POST and PATCH use, runs the same guards the Bays Tools Router runs, and is logged to engine_mcp_writes whether it lands, is refused or is a dry run. Pass dry_run: true to see exactly what would be written. A refusal — possible_duplicate, not_permitted — writes nothing and says what to send to proceed. Four Drive tools sit beside them: share_doc (anyone with the link can read), unshare_doc (turns that public link off again and touches nothing else), grant_drive_access (one @bhanetwork.org address only — anything else is refused and Destiny is told) and create_doc (a Google Doc in a folder, for the daily digest archive).',
                ]
              : []),
          ].join('\n'),
      });
    }

    // Notifications carry no id and get no result — just a 202 from the caller.
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;

    case 'ping':
      return result(req.id, {});

    case 'tools/list':
      return result(req.id, { tools: catalogueFor(deps) });

    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : '';
      let args = (params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}) as Record<string, unknown>;
      args = namedId(name, args);
      const tool = toolByName(name, mcpAccess(deps.access));
      const t0 = Date.now();
      // Outside the agent's scope (28 Sep, plan step 1.4): refused on the
      // server whatever the client's own filter shows, and recorded on
      // engine_mcp_writes so a refusal is never silent.
      if (tool && deps.scope && !deps.scope.has(name)) {
        logCall(mcpAccess(deps.access), name, args, 'refused (out of scope)', Date.now() - t0, null);
        try {
          const id = await auditOpen({ tool: name, args, access: deps.access, kind: null, requester: null, dry_run: false });
          await auditClose(id, { outcome: 'refused', detail: `out_of_scope: ${deps.agent ?? 'this token'} may not call ${name}` });
        } catch (e) {
          console.error('[mcp] could not record an out-of-scope refusal', e);
        }
        return failure(
          req.id,
          INVALID_PARAMS,
          `"${name}" is not one of the tools this connection (${deps.agent ?? 'agent token'}) may call. It may call: ${[...deps.scope].sort().join(', ')}.`,
        );
      }
      if (!tool) {
        logCall(mcpAccess(deps.access), name || '(unnamed)', args, 'no such tool', Date.now() - t0, null);
        return failure(req.id, INVALID_PARAMS, `There is no tool called "${name}". This server offers: ${catalogueFor(deps).map((t) => t.name).join(', ')}.`);
      }
      let passedCheck: string | undefined;
      try {
        // 13 Nov 2026 (SOPs 4c413e97, 05ccd8ab): Bays' writes are checked against the ask before they run.
        // A miss answers here and the tool is never called; `ask` is taken out before the tool sees it.
        // D5 (5 Dec 2026): a call Destiny or Jason edited and approved on Genie's card is the intent itself, so it is
        // not checked against the thread, which never saw the edit. Only that exact call, within the hour.
        const editedApproval = deps.agent && intentCheck.CHECKED_AGENTS.has(deps.agent) && intentCheck.CHECKED.includes(name)
          ? await genieApprovals.approvedEditedCall(name, args).catch(() => null)
          : null;
        let callArgs = args;
        if (editedApproval) {
          const { ask: _a, ...rest } = args;
          void _a;
          callArgs = rest;
          console.log(`[mcp] ${name} runs as approved and edited on ${editedApproval}; intent check not run`);
        }
        // 17 Dec 2026: a nudge's link must belong to the ask's thread, and the same nudge is not sent twice.
        if (name === 'send_nudge' && deps.agent && args.dry_run !== true) {
          const ng = await nudgeGuard.check(deps.agent, args).catch((e) => { console.error('[mcp] nudge guard failed open', e); return null; });
          if (ng) {
            try {
              const id = await auditOpen({ tool: name, args, access: deps.access, kind: null, requester: typeof args.requester_user_id === 'string' ? args.requester_user_id : null, dry_run: false });
              await auditClose(id, { outcome: 'refused', detail: `${String(ng.reason)}: ${String(ng.message).slice(0, 900)}` });
            } catch (e) { console.error('[mcp] could not record a nudge-guard refusal', e); }
            const ngOut = (name === 'send_nudge' || name === 'post_file') ? withSendBlock(ng as unknown as Record<string, unknown>, 'nudge_guard') : ng;
            const text = JSON.stringify(ngOut, null, 2);
            logCall(mcpAccess(deps.access), name, args, `refused (${String(ng.reason)})`, Date.now() - t0, Buffer.byteLength(text));
            return result(req.id, { content: [{ type: 'text', text }], isError: false });
          }
        }
        if (!editedApproval && deps.agent && intentCheck.CHECKED_AGENTS.has(deps.agent) && intentCheck.CHECKED.includes(name)) {
          const g = await intentCheck.gate(deps.agent, name, args);
          if (g.refusal) {
            await p1Request.noteRefusal(deps.agent, name, args, String(g.refusal.reason), String(g.refusal.message));
            try {
              const id = await auditOpen({ tool: name, args, access: deps.access, kind: typeof args.kind === 'string' ? args.kind : null, requester: typeof args.requester_user_id === 'string' ? args.requester_user_id : null, dry_run: false });
              await auditClose(id, { outcome: 'refused', detail: `${String(g.refusal.reason)}: ${String(g.refusal.message).slice(0, 900)}` });
            } catch (e) {
              console.error('[mcp] could not record an intent-check refusal', e);
            }
            const refusalOut = (name === 'send_nudge' || name === 'post_file') ? withSendBlock(g.refusal as unknown as Record<string, unknown>, 'intent_check') : g.refusal;
            const text = JSON.stringify(refusalOut, null, 2);
            logCall(mcpAccess(deps.access), name, args, `refused (${String(g.refusal.reason)})`, Date.now() - t0, Buffer.byteLength(text));
            return result(req.id, { content: [{ type: 'text', text }], isError: false });
          }
          callArgs = g.args;
          passedCheck = g.check_id;
        }
        // 20 Dec 2026 (Destiny): a nudge skips the intent check, so the ask object the check would have taken off stays on
        // the call. Take it off here so the send is the same as before, and nothing else about the call changes.
        if (name === 'send_nudge' && 'ask' in callArgs) {
          const { ask: _nudgeAsk, ...withoutAsk } = callArgs;
          void _nudgeAsk;
          callArgs = withoutAsk;
        }
        // 25 Nov 2026 (PT9J): every change this call makes records who asked, which call, and which agent carried it.
        const requester = typeof callArgs.requester_user_id === 'string' && callArgs.requester_user_id.trim() ? callArgs.requester_user_id.trim() : null;
        const outer = changeContext.current();
        let value = await changeContext.run(
          {
            actor: requester ?? deps.agent ?? (outer?.actor && outer.actor !== 'n8n' ? outer.actor : 'claude connector'),
            run_id: changeContext.newRunId('mcp'),
            via: `mcp:${name}`,
            handler: deps.agent ?? 'claude connector',
          },
          () => tool.handler(callArgs, deps),
        );
        // A pass whose write the tool then refused is not this ask carried out (28 Dec 2026).
        await intentCheck.settle(passedCheck, value);
        // 30 Dec 2026 (8KZ0): a refused write on a front-door loop leaves its own friction event.
        const said = value as Record<string, unknown> | null;
        if (said && typeof said === 'object' && said.ok === false) await p1Request.noteRefusal(deps.agent, name, args, String(said.reason ?? 'refused'), String(said.message ?? ''));
        // 11 Dec 2026 (VR1E): a send_nudge that failed on a transient Slack error is saved as a retry record (with the
        // ask the call came with, so the intent check can run again on the replay) and the answer carries its id.
        if (name === 'send_nudge' && deps.agent && intentCheck.CHECKED_AGENTS.has(deps.agent) && value && typeof value === 'object' && !Array.isArray(value)) {
          const v = value as Record<string, unknown>;
          const rid = await nudgeRetry.capture({ tool: name, agent: deps.agent, args, answer: v, auditId: typeof v.audit_id === 'number' ? v.audit_id : null });
          if (rid) value = { ...v, retry_record: rid, retry_note: `Saved as ${rid}: a scheduled sweep replays it at most twice, re-running the intent check each time. Read the outcome with read_nudge_retries; do not say it was retried until a trace line exists.` };
        }
        // 18 Dec 2026: the send tools' answers carry one machine-readable send_result block.
        if ((name === 'send_nudge' || name === 'post_file') && value && typeof value === 'object' && !Array.isArray(value)) {
          value = withSendBlock(value as Record<string, unknown>, 'tool');
        }
        // 2026-11-11 (Sovereign Context Layer): an answer built from a copy says so: which store is the
        // original, when the dashboard last copied it, and that the original wins.
        if (value && typeof value === 'object' && !Array.isArray(value) && COPY_TOOLS[name]) {
          const note = await copyNote(name).catch(() => null);
          if (note) value = { ...(value as Record<string, unknown>), copy_of: note };
        }
        const text = JSON.stringify(writeAnswer(stampRead(tool.annotations?.readOnlyHint === true, value), deps.agent), null, 2);
        logCall(mcpAccess(deps.access), name, args, 'ok', Date.now() - t0, Buffer.byteLength(text));
        return result(req.id, { content: [{ type: 'text', text }], isError: false });
      } catch (e) {
        // A tool that cannot answer says why, as the tool's own result rather
        // than a protocol error: the client is meant to read the reason and ask
        // something else, not treat the call as malformed.
        const explicit = e instanceof McpError;
        if (explicit) await intentCheck.settle(passedCheck, { written: false, reason: (e as McpError).code });
        const message = e instanceof Error ? e.message : String(e);
        const code = explicit ? (e as McpError).code : 'unexpected_error';
        logCall(mcpAccess(deps.access), name, args, `failed (${code})`, Date.now() - t0, null);
        if (!explicit) console.error('[mcp] unexpected error in', name, e);
        else await p1Request.noteRefusal(deps.agent, name, args, code, message);
        return result(req.id, {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: code, message, tool: name, arguments: args, answered: false }, null, 2),
            },
          ],
          isError: true,
        });
      }
    }

    // Declared in no capability, so a client should not ask. Answered properly
    // rather than with an empty list, which would read as "there are none".
    case 'resources/list':
    case 'resources/templates/list':
    case 'prompts/list':
      return isNotification ? null : failure(req.id, METHOD_NOT_FOUND, `This server offers tools only; it declares no ${method.split('/')[0]} capability.`);

    default:
      return isNotification ? null : failure(req.id, METHOD_NOT_FOUND, `Unknown method "${method}".`);
  }
}

/* ------------------------------------------------------------ the transport */

/** 1 MB. A tool call is a few hundred bytes; anything near this is not one. */
const MAX_BODY = 1024 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => reject(new Error('body could not be read')));
  });
}

/* ----------------------------------------------------------------- CORS */

/**
 * The cross-origin headers every answer past the secret check carries.
 *
 * `Access-Control-Expose-Headers: Mcp-Session-Id` is the load-bearing one: a
 * browser client cannot read a response header it is not exposed, so without it
 * the session id this server issues on initialize is invisible to the very
 * client it was issued to.
 *
 * The origin is echoed where the request names one, with `Vary: Origin`, rather
 * than always `*` — that keeps the answer correct for a caller that sends
 * credentials, which `*` forbids. No origin, no echo: `*`.
 */
function cors(req: IncomingMessage, sessionId?: string | null): Record<string, string> {
  const origin = req.headers.origin;
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': typeof origin === 'string' && origin ? origin : '*',
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type, accept, last-event-id, mcp-session-id, mcp-protocol-version, x-requested-with',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, Mcp-Protocol-Version',
    'Access-Control-Max-Age': '86400',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  return headers;
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...extra,
  });
  res.end(text);
}

/** One SSE frame carrying the response, then the stream closes. */
function sendEventStream(res: ServerResponse, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    ...extra,
  });
  res.write(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
  res.end();
}

/** The 404 every miss gets, so the endpoint is not discoverable. */
function notFound(res: ServerResponse): void {
  // Deliberately carries no CORS and no hint of its own: byte for byte what an
  // unknown route answers, because that is what a wrong secret is.
  sendJson(res, 404, { ok: false, message: 'No such route.' });
}

function same(given: string, secret: string | null): boolean {
  if (!secret) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Which connection a path secret opens, or null for a miss. All comparisons
 * are constant time. A `READONLY_SECRETS` entry is checked first and always
 * answers `read` — never falls through to the write check, so it can never
 * resolve to `write` regardless of `MCP_ONE_URL`.
 */
function accessFor(given: string): Resolved | null {
  // Agent tokens first: an agent's token always resolves to that agent, with
  // its own access and scope, however MCP_ONE_URL is configured.
  for (const k of AGENT_KEYS) if (same(given, k.secret)) return { access: k.access, agent: k.agent, scope: k.tools };
  const write = same(given, MCP_WRITE_TOKEN);
  const read = same(given, MCP_SECRET);
  return write ? { access: 'write', agent: null, scope: null } : read ? { access: 'read', agent: null, scope: null } : null;
}

/** `Authorization: Bearer <token>`, matched against agent tokens only. */
function bearerAgent(req: IncomingMessage): Resolved | null {
  const h = req.headers.authorization;
  const v = Array.isArray(h) ? h[0] : h;
  const m = typeof v === 'string' ? /^Bearer\s+(.+)$/i.exec(v.trim()) : null;
  if (!m) return null;
  const token = m[1].trim();
  for (const k of AGENT_KEYS) if (same(token, k.secret)) return { access: k.access, agent: k.agent, scope: k.tools };
  return null;
}

/* --------------------------------------------------------------- sessions */

/**
 * The session ids this process has issued.
 *
 * Nothing per-session is actually kept — every tool reads the same source tree
 * and the same database — so this exists to answer initialize with an id, to
 * log which conversation a call belongs to, and for nothing else.
 *
 * **An id this process does not recognise is accepted, never refused.** Render
 * restarts on every deploy and after every spin-down, so a client's id
 * routinely outlives the process that issued it. Refusing it would end a
 * working conversation to defend state that does not exist; the spec's 404 for
 * an expired session would also be indistinguishable here from the 404 a wrong
 * secret gets, which is the one signal this endpoint needs to keep unambiguous.
 */
const sessions = new Map<string, { created: string; seen: number }>();
const MAX_SESSIONS = 500;

function rememberSession(id: string): void {
  if (!sessions.has(id) && sessions.size >= MAX_SESSIONS) {
    // Oldest first; Map keeps insertion order.
    const oldest = sessions.keys().next().value;
    if (oldest) sessions.delete(oldest);
  }
  const held = sessions.get(id);
  if (held) held.seen = Date.now();
  else sessions.set(id, { created: new Date().toISOString(), seen: Date.now() });
}

function sessionHeader(req: IncomingMessage): string | null {
  const v = req.headers['mcp-session-id'];
  const id = Array.isArray(v) ? v[0] : v;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

/* -------------------------------------------------------------- the stream */

/**
 * How often a comment goes down an idle stream. Below the 60 seconds most
 * proxies idle a connection out at, and Render's router is one of them.
 */
const KEEPALIVE_MS = 20_000;

let openStreams = 0;

/**
 * Opens an event stream and holds it.
 *
 * It carries no messages, because this server has none to push. That is the
 * whole point of what it fixes: the client needs the stream to *open*, and a
 * stream that opens and says nothing is an honest answer where a 405 was a
 * misleading one.
 *
 * The keep-alive comments are not decoration. Render's router closes an idle
 * connection, and `X-Accel-Buffering: no` plus an immediate first byte are what
 * stop a buffering proxy from holding the headers back so long that the client
 * cannot tell an open stream from a hang.
 */
function holdEventStream(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    ...cors(req, sessionHeader(req)),
  });
  res.write(': open\n\n');

  const socket = res.socket;
  if (socket) {
    socket.setNoDelay(true);
    socket.setKeepAlive(true);
    // Node would otherwise time an idle socket out from under a live stream.
    socket.setTimeout(0);
  }

  const timer = setInterval(() => {
    if (!res.writableEnded) res.write(': keep-alive\n\n');
  }, KEEPALIVE_MS);
  // Never a reason to keep the process alive on its own.
  timer.unref();

  openStreams += 1;
  const opened = Date.now();
  console.log(`[mcp] GET stream opened — ${openStreams} open${sessionHeader(req) ? `, session ${sessionHeader(req)}` : ''}`);

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    openStreams -= 1;
    console.log(`[mcp] GET stream closed after ${Math.round((Date.now() - opened) / 1000)}s — ${openStreams} open`);
  };
  req.on('close', close);
  req.on('aborted', close);
  res.on('close', close);
}

/* ------------------------------------------------------------ the handler */

/**
 * Handles anything under `/mcp`.
 *
 * The secret is checked first, for every method, before anything else is read —
 * so `OPTIONS`, `GET`, `POST` and `DELETE` are all equally silent to a caller
 * who does not have it.
 */
export async function handleMcp(req: IncomingMessage, res: ServerResponse, url: URL, baseDeps: Omit<ToolDeps, 'access'>): Promise<void> {
  const parts = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
  const method = req.method ?? 'GET';

  // Exactly /mcp/<secret>. A deeper path is not this endpoint.
  //
  // The reason is logged as it actually is: a bare /mcp and a deeper path never
  // reach the comparison at all, and saying "secret did not match" for those
  // sends whoever is debugging this to check the wrong thing.
  const wellFormed = parts.length === 2 && parts[0] === 'mcp';
  // `/mcp/agent` is the bearer door: the token is in the header, not the path.
  const resolved = !wellFormed ? null : parts[1] === 'agent' ? bearerAgent(req) : accessFor(decodeURIComponent(parts[1]));
  const access = resolved?.access ?? null;
  if (!resolved || !access) {
    const why = !wellFormed
      ? `the path is not /mcp/<secret> (${parts.length} segment(s))`
      : MCP_SECRET || MCP_WRITE_TOKEN
        ? 'the secret did not match'
        : `neither ${MCP_SECRET_VAR} nor ${MCP_WRITE_TOKEN_VAR} is set on this service`;
    console.log(`[mcp] rejected ${method} ${url.pathname.split('/').slice(0, 2).join('/')}/… — ${why}; answered 404`);
    return notFound(res);
  }
  const deps: ToolDeps = { ...baseDeps, access, agent: resolved.agent, scope: resolved.scope };

  const given = sessionHeader(req);
  if (given) rememberSession(given);

  // The CORS preflight. A browser sends this before the real request, so it has
  // to answer before anything else can.
  if (method === 'OPTIONS') {
    res.writeHead(204, { 'Content-Length': '0', ...cors(req, given) });
    res.end();
    return;
  }

  /**
   * The stream a client opens to discover the server. It stays open and carries
   * nothing; see holdEventStream for why that is the right answer and a 405 was
   * not.
   */
  if (method === 'GET') {
    // n8n's agents (user agent `undici`, the one client that reaches this route
    // with it) hold a GET stream per MCP client and reopen it whenever it ends —
    // ~130 held at once on 28 Sep, all carrying nothing. They connect by POST
    // and never need discovery, and the MCP client SDK treats a 405 on GET as
    // "this server offers no stream" and stops asking. Claude's connector
    // (`Claude-User`) still gets the held stream it needs to discover the server.
    if (/^undici\b/i.test(String(req.headers['user-agent'] || ''))) {
      res.writeHead(405, { Allow: 'POST, DELETE, OPTIONS', 'Content-Length': '0', ...cors(req, given) });
      res.end();
      return;
    }
    holdEventStream(req, res);
    return;
  }

  // HEAD cannot carry a body, so it answers with the stream's own headers and
  // stops there — enough for a probe that only wants to know the route is live.
  if (method === 'HEAD') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req, given) });
    res.end();
    return;
  }

  // Ending a session. Nothing per-session is kept, so there is nothing to tear
  // down — but the client is entitled to a clean 204 rather than a body it did
  // not ask for.
  if (method === 'DELETE') {
    if (given) {
      sessions.delete(given);
      console.log(`[mcp] DELETE — session ${given} forgotten`);
    }
    res.writeHead(204, { 'Content-Length': '0', ...cors(req, given) });
    res.end();
    return;
  }

  if (method !== 'POST') {
    res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', Allow: 'GET, POST, DELETE, OPTIONS', 'Cache-Control': 'no-store', ...cors(req, given) });
    res.end(JSON.stringify(failure(null, INVALID_REQUEST, `${method} is not accepted here. POST a JSON-RPC request, or GET the event stream.`)));
    return;
  }

  let text: string;
  try {
    text = await readBody(req);
  } catch (e) {
    return sendJson(res, 400, failure(null, INVALID_REQUEST, e instanceof Error ? e.message : 'The request body could not be read.'), cors(req, given));
  }

  let payload: unknown;
  try {
    payload = text.trim() ? JSON.parse(text) : null;
  } catch {
    return sendJson(res, 400, failure(null, PARSE_ERROR, 'The request body was not JSON.'), cors(req, given));
  }
  if (!payload || typeof payload !== 'object') {
    return sendJson(res, 400, failure(null, INVALID_REQUEST, 'Expected a JSON-RPC request object, or an array of them.'), cors(req, given));
  }

  const batch = Array.isArray(payload) ? (payload as RpcRequest[]) : [payload as RpcRequest];
  if (!batch.length) return sendJson(res, 400, failure(null, INVALID_REQUEST, 'An empty batch is not a request.'), cors(req, given));

  /**
   * A session id is issued on initialize and returned in `Mcp-Session-Id`, the
   * header the client then sends back. Minted here rather than inside
   * handleRpc, which answers in JSON-RPC and has no way to set a header.
   */
  const initialising = batch.some((one) => one?.method === 'initialize');
  let sessionId = given;
  if (initialising) {
    sessionId = randomUUID();
    rememberSession(sessionId);
    console.log(`[mcp] initialize — issued session ${sessionId}`);
  }

  const answers: Record<string, unknown>[] = [];
  for (const one of batch) {
    try {
      const answer = await callerStore.run({ agent: resolved.agent }, () => handleRpc(one, deps));
      if (answer) answers.push(answer);
    } catch (e) {
      console.error('[mcp] the transport hit an error', e);
      answers.push(failure(one?.id ?? null, INTERNAL_ERROR, e instanceof Error ? e.message : 'The server hit an error handling that request.'));
    }
  }

  const headers = cors(req, sessionId);

  // Every message was a notification: accepted, with nothing to say back.
  if (!answers.length) {
    res.writeHead(202, { 'Content-Length': '0', ...headers });
    res.end();
    return;
  }

  const accept = String(req.headers.accept ?? '');
  const wantsStream = accept.includes('text/event-stream') && !accept.includes('application/json');
  const body = Array.isArray(payload) ? answers : answers[0];
  return wantsStream ? sendEventStream(res, body, headers) : sendJson(res, 200, body, headers);
}
