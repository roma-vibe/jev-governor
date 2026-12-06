/**
 * A limit on the subagents a session runs at once (`agents.warnAt`, `agents.max`). Counted over the
 * whole session: the main conversation's agents, background ones, and the agents subagents start.
 * Above `warnAt` a new Agent call goes through with a note to the model (the owner wants such a
 * run agreed in the plan first); at `max` it is refused. Pure; register.ts reads the engine's list.
 */

/** The tools that start a subagent (`Task` is the older name of `Agent`). */
export const AGENT_TOOLS: ReadonlySet<string> = new Set(['Agent', 'Task']);

/**
 * States in which an agent no longer counts. Everything else counts as running (pending, running,
 * working, waiting, held, ...), so an engine state name the mod does not know errs toward counting.
 */
const ENDED: ReadonlySet<string> = new Set([
  'idle', 'done', 'completed', 'complete', 'finished', 'succeeded', 'success',
  'failed', 'error', 'errored', 'killed', 'stopped', 'cancelled', 'canceled', 'aborted', 'timeout', 'timed_out',
]);

export type AgentCapConfig = { warnAt: number; max: number };

/**
 * Agents running now: the engine's list of the session's agents in a live state, plus Agent calls
 * that are under way and whose agent is not in that list yet (calls of one message run side by side).
 * Without the list (an older engine, an error): the agents the mod saw start and not finish.
 */
export function runningAgents(input: { listed?: readonly { id: string; status: string }[]; starting: number; seen: number }): number {
  if (!input.listed) return input.seen + input.starting;
  return input.listed.filter((a) => !ENDED.has(String(a.status ?? '').toLowerCase())).length + input.starting;
}

export type CapVerdict = { action: 'allow' } | { action: 'warn'; note: string } | { action: 'deny'; reason: string };

/** What a new Agent call meets with `running` agents already running. A limit of 0 is off. */
export function agentCap(running: number, cfg: AgentCapConfig): CapVerdict {
  if (cfg.max > 0 && running >= cfg.max) {
    return {
      action: 'deny',
      reason: `Refused by the agent limit: ${running} agents are already running in this session, and the most allowed at once is ${cfg.max} (agents.max). Wait for some of them to finish, or stop the ones no longer needed, before starting another.`,
    };
  }
  if (cfg.warnAt > 0 && running >= cfg.warnAt) {
    return {
      action: 'warn',
      note: `More than ${cfg.warnAt} agents running: the owner wants any run above ${cfg.warnAt} agents agreed with him in the plan before starting.`,
    };
  }
  return { action: 'allow' };
}
