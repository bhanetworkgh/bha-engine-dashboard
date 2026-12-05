/**
 * Parameters set on the simulate_conversation approval card (5 Dec 2026, Destiny — LOOP-1796320122196-7J09; Jason
 * denied GAP-1796319662472-NT1A as "approval UX too rigid; parameters not adjustable"). The approver picks the
 * channels (voice, WhatsApp), the persona, the opening line and the run limits (runs per channel, turns per run,
 * minutes in all) and approves in one step. This file turns the stored request plus those choices into the exact
 * list of simulate_conversation calls Genie makes, so what runs is what was approved and is on the record. Pure.
 */

type Row = Record<string, unknown>;

/** The live vFarm Assist agents a simulation may reach. Adding a channel is an edit here and a BUILD_LOG line. */
export const SIM_CHANNELS: Record<string, { agent_id: string; label: string }> = {
  voice: { agent_id: 'agent_5701m66tmyfseeyt84r3rcwrg3b7', label: 'Voice (971 line)' },
  whatsapp: { agent_id: 'agent_4001m6xekyhzfs4vek064jvr8c8j', label: 'WhatsApp' },
};

/** The limits an approver can set, and their ceilings. */
export const RULE = {
  runs_max: 5,
  turns_max: 20,
  minutes_max: 30,
  persona_min: 20,
  persona_max: 4000,
  first_message_max: 1000,
};

export interface SimParams {
  channels: string[];
  persona: string;
  first_message: string;
  runs_per_channel: number;
  max_turns: number;
  max_minutes: number;
}

export interface SimPlan {
  params: SimParams;
  /** The calls Genie makes, in order: one simulate_conversation each. */
  runs: Array<{ channel: string; run: number; args: Row }>;
  summary: string;
}

export class SimParamsError extends Error {
  constructor(public reason: string, message: string) {
    super(message);
  }
}

const int = (v: unknown, lo: number, hi: number, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new SimParamsError('bad_limit', `${name} is a whole number from ${lo} to ${hi}.`);
  return n;
};

/** Is this request the kind whose parameters can be set on the card? */
export function isSimulate(row: { server?: unknown; tool?: unknown }): boolean {
  return String(row.server ?? '') === 'elevenlabs' && String(row.tool ?? '') === 'simulate_conversation';
}

/** The defaults the card opens with, read from what Genie asked for. */
export function defaultsFor(args: Row): SimParams {
  const agent = String(args.agent_id ?? '');
  const channel = Object.entries(SIM_CHANNELS).find(([, c]) => c.agent_id === agent)?.[0] ?? 'voice';
  const turns = Number(args.max_turns);
  return {
    channels: [channel],
    persona: String(args.simulated_user_prompt ?? ''),
    first_message: String(args.first_message ?? ''),
    runs_per_channel: 1,
    max_turns: Number.isInteger(turns) && turns >= 1 && turns <= RULE.turns_max ? turns : 10,
    max_minutes: 10,
  };
}

/**
 * The approver's choices, checked, and the calls they make. Everything else Genie asked for (the evaluation
 * criteria, for one) is kept on every call; only the agent, persona, opening line and turns change.
 */
export function planFor(args: Row, raw: Row): SimPlan {
  const chans = Array.isArray(raw.channels) ? raw.channels.map((c) => String(c).trim().toLowerCase()) : [];
  const channels = [...new Set(chans)].filter(Boolean);
  if (!channels.length) throw new SimParamsError('no_channel', 'Pick at least one channel: voice, WhatsApp or both.');
  const unknown = channels.filter((c) => !SIM_CHANNELS[c]);
  if (unknown.length) throw new SimParamsError('unknown_channel', `${unknown.join(', ')} is not a channel; use ${Object.keys(SIM_CHANNELS).join(' or ')}.`);
  const persona = String(raw.persona ?? '').trim();
  if (persona.length < RULE.persona_min || persona.length > RULE.persona_max) {
    throw new SimParamsError('bad_persona', `The persona is ${RULE.persona_min} to ${RULE.persona_max} characters: who the simulated customer is and what they ask.`);
  }
  const first = String(raw.first_message ?? '').trim();
  if (first.length > RULE.first_message_max) throw new SimParamsError('bad_first_message', `The opening line is ${RULE.first_message_max} characters at most.`);
  const params: SimParams = {
    channels,
    persona,
    first_message: first,
    runs_per_channel: int(raw.runs_per_channel, 1, RULE.runs_max, 'Runs per channel'),
    max_turns: int(raw.max_turns, 1, RULE.turns_max, 'Turns per run'),
    max_minutes: int(raw.max_minutes, 1, RULE.minutes_max, 'Minutes in all'),
  };
  const runs: SimPlan['runs'] = [];
  for (let n = 1; n <= params.runs_per_channel; n += 1) {
    for (const c of channels) {
      const a: Row = { ...args, agent_id: SIM_CHANNELS[c].agent_id, simulated_user_prompt: persona, max_turns: params.max_turns };
      if (first) a.first_message = first;
      else delete a.first_message;
      runs.push({ channel: c, run: n, args: a });
    }
  }
  const summary = `${runs.length} simulated conversation${runs.length === 1 ? '' : 's'}: ${channels.map((c) => SIM_CHANNELS[c].label).join(' and ')}, ${params.runs_per_channel} per channel, up to ${params.max_turns} turns each, ${params.max_minutes} minutes in all.`;
  return { params, runs, summary };
}
