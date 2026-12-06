/**
 * What the agent limit (lib/agentcap.ts) knows of the session's agents beside the engine's list:
 * the Agent calls under way (tool_use_id → the agent they started, once it started), and, for when
 * there is no list, the agents seen start and not end (agent id → when it started). Pure helpers;
 * the two maps live in mod/state.ts and are cleared with the conversation.
 */

/** An agent the mod saw start and never saw end is let go after this long (a lost end must not block for good). */
export const LIVE_STALE_MS = 60 * 60_000;

/**
 * Agent calls under way that count beside the agents already listed: the ones before `toolUseId`
 * (calls of one message run side by side; all of them for a call not reserved), less those whose
 * agent started and is in `counted` already (the engine's list, or the agents seen).
 */
export function startingCalls(calls: ReadonlyMap<string, string | undefined>, toolUseId: string | undefined, counted: ReadonlySet<string>): number {
  let n = 0;
  for (const [id, agentId] of calls) {
    if (id === toolUseId) break;
    if (agentId === undefined || !counted.has(agentId)) n++;
  }
  return n;
}

/**
 * Whether the mod sees the agent end, so that the count without a list may hold it: a subagent ends
 * in its own `turn.complete`. A teammate does not (one in a terminal pane runs no loop here, one in
 * process rests between turns), nor a workflow's agent (a remote one has no loop here).
 */
export function observable(spawn: { isTeammate?: boolean; workflow?: unknown }, started: { teammateId?: string }): boolean {
  return spawn.isTeammate !== true && !started.teammateId && !spawn.workflow;
}

/** Lets go of the agents seen start longer than `LIVE_STALE_MS` ago. */
export function dropStale(live: Map<string, number>, now: number): void {
  for (const [id, at] of live) if (now - at > LIVE_STALE_MS) live.delete(id);
}
