// Which Corpags request a ledger entry belongs to (`req`, 0.3.32): the session's current request is
// the last consult's `requestId`, the mod's own at a chat's first task or the main chat's `consult`
// tool call at any later one; a subagent keeps the request that was current when it was spawned,
// so its usage still counts for that request after the next consult. Pure; the maps live in
// mod/state.ts (S.requests) and register.ts stamps `req` in `ledger()`. docs/DATA.md, "Spend sync".

import { isCorpServer } from './corpoff.ts';
import { toolServer } from './mcp.ts';
import type { LedgerKind } from './types.ts';

/**
 * Request ids exactly as Corpags issues and accepts them: a lowercase UUID. Nothing else is stamped
 * or sent (the service refuses a whole spend batch on a bad id).
 */
export const REQUEST_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Subagents remembered with their request; the oldest goes first past this. */
export const AGENT_REQUESTS_MAX = 500;
/** The ledger entries stamped with `req`: what a request's spend is counted from. */
export const REQUEST_KINDS: ReadonlySet<LedgerKind> = new Set<LedgerKind>(['usage', 'turn', 'subagent', 'mod-call']);

export type Requests = {
  /** The last consult's request per session (session id → request id). */
  current: Map<string, string>;
  /** Subagent id → the request current when it was spawned. */
  agents: Map<string, string>;
};

export function freshRequests(): Requests {
  return { current: new Map(), agents: new Map() };
}

/** A request id the mod may keep, or undefined. */
export function requestId(x: unknown): string | undefined {
  return typeof x === 'string' && REQUEST_ID_RE.test(x) ? x : undefined;
}

/** The session's current request, if a consult opened one. */
export function currentRequest(r: Requests, session: string | undefined): string | undefined {
  return session ? r.current.get(session) : undefined;
}

/**
 * The session's request after a consult: its id when it answered, none when it failed (the task it
 * was asked for has no request; the earlier one is over).
 */
export function setRequest(r: Requests, session: string | undefined, id: string | undefined): void {
  if (!session) return;
  const valid = requestId(id);
  if (valid) r.current.set(session, valid);
  else r.current.delete(session);
  if (r.current.size > AGENT_REQUESTS_MAX) r.current.delete(r.current.keys().next().value as string);
}

/** Remembers the request a subagent was spawned under (the first one seen for it stays). */
export function rememberAgent(r: Requests, agentId: string | undefined, req: string | undefined): void {
  if (!agentId || !req || r.agents.has(agentId)) return;
  r.agents.set(agentId, req);
  if (r.agents.size > AGENT_REQUESTS_MAX) r.agents.delete(r.agents.keys().next().value as string);
}

/**
 * The `req` of a ledger entry: none for kinds that carry no spend; for a subagent's entry the request
 * it was spawned under, else the session's current one.
 */
export function requestOf(r: Requests, session: string | undefined, kind: LedgerKind, agentId: string | undefined): string | undefined {
  if (!REQUEST_KINDS.has(kind)) return undefined;
  return (agentId ? r.agents.get(agentId) : undefined) ?? currentRequest(r, session);
}

/** Corpags' `consult` tool (`mcp__<corpags>__consult`, any spelling of the server). */
export function isConsultTool(tool: string): boolean {
  return tool.endsWith('__consult') && isCorpServer(toolServer(tool) ?? '');
}

const REQUEST_IN_JSON = /\\?"requestId\\?"\s*:\s*\\?"([^"\\]{1,80})\\?"/;
/**
 * How Corpags' MCP `consult` names the request in the text it returns (the only place it does): the
 * heading of a brief, ``# Brief from <corp> (request `<id>`)``, or of a work packet,
 * ``# Corpags work packet (request `<id>`)``.
 */
const REQUEST_IN_HEADING = /^#[^\n]*\(request `([^`\n]{1,80})`\)/m;

/** The request a text names: the brief or packet heading, else a JSON `requestId`. */
function requestInText(text: string): string | undefined {
  return requestId(REQUEST_IN_HEADING.exec(text)?.[1]) ?? requestId(REQUEST_IN_JSON.exec(text)?.[1]);
}

/**
 * The request a `consult` tool result opened, only in the service's shape; undefined when it names
 * none. The result is the text the model read (core's `text`, blocks joined) or the tool's record (a
 * string, a content array of text items, an object with `requestId`): every string in it is searched.
 */
export function consultedRequest(result: unknown, depth = 0): string | undefined {
  if (typeof result === 'string') return requestInText(result);
  if (depth > 5 || typeof result !== 'object' || result === null) return undefined;
  const own = Array.isArray(result) ? undefined : requestId((result as { requestId?: unknown }).requestId);
  if (own) return own;
  for (const v of Array.isArray(result) ? result : Object.values(result)) {
    const found = consultedRequest(v, depth + 1);
    if (found) return found;
  }
  return undefined;
}
