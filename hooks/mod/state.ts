// The session state of the mod (`S`), its types, and the helpers that need
// no engine interface. They live apart from register.ts only so far as the
// engine allows: `$` may be passed only to functions declared in the same
// file as the hook, never across an import, so everything that does I/O
// through `$` stays in register.ts (see docs/ARCHITECTURE.md).

import { callLabel, prunedCalls, rerunKey, type PrunedCall } from '../lib/archive.ts';
import type { Areas } from '../lib/area.ts';
import type { BriefSignals, BriefVerdict, RoleChange } from '../lib/brief.ts';
import type { Pressure } from '../lib/budget.ts';
import type { CheckTrack } from '../lib/advisor.ts';
import { newCheckpoint } from '../lib/checkpoint.ts';
import { newOwnerRules } from '../lib/ownerrules.ts';
import type { CapsuleMeta } from '../lib/capsule.ts';
import { collectToolCalls } from '../lib/compaction/state.ts';
import type { CallDecision, Message } from '../lib/compaction/types.ts';
import { isCorpServer } from '../lib/corpoff.ts';
import { executorsOf } from '../lib/executors.ts';
import { DEFAULT_CONFIG, isExcluded, isShadow, withChatFable } from '../lib/config.ts';
import type { Lang } from '../lib/lang.ts';
import { displayModel } from '../lib/providers.ts';
import { DEFAULT_TURN, type Decision, type EffortCap, type Signals, type TurnProfile } from '../lib/router.ts';
import type { McpCatalog } from '../lib/mcp.ts';
import type { ReadMark } from '../lib/readmark.ts';
import type { TaskHold } from '../lib/taskturn.ts';
import { newCorpMemory } from '../lib/corpturn.ts';
import { newCriticState } from '../lib/critic.ts';
import { freshRequests } from '../lib/request.ts';
import type { ToolUse } from '../lib/tools.ts';
import type { AgentRecord, ChatExecutors, ChatFable, Effort, Executors, GovernorConfig, LedgerEntry, SkillRecord, Tier } from '../lib/types.ts';

export type Route = {
  /** The model id the main loop last sent. */
  lastModel?: string;
  /** The session's own model as of the last step (detects /model changes). */
  lastSessionModel?: string;
  lastRequestAt?: number;
  /** No warm cache to lose on the next main request. */
  freeSwitch: boolean;
  previous?: { tier: Tier; effort: Effort };
  /** Context tokens right after our last compaction or skipped attempt (hysteresis). */
  compactedAt?: number;
  /** rerunKey → label of the calls compactions pruned, until the model runs one again. */
  pruned?: Record<string, string>;
  /** What a main turn of this session usually spends (running average), for the cost of a model switch. */
  turnProfile?: TurnProfile;
  /** The session's own effort at the last main turn (detects the person changing it). */
  lastBaseEffort?: string;
  /** Main turns run since the main model last changed tier (absent: none seen yet). */
  turnsOnModel?: number;
  /** The task in progress (lib/taskturn.ts): the main chat is not moved down while it holds. */
  task?: TaskHold;
  /** The owner has written in this session (the next owner message is not the first). */
  ownerSeen?: boolean;
};

export type Rate = { fiveHour?: number; sevenDay?: number; /** Any other window the engine reports, by its name: percent used. */ other?: Record<string, number> };

export type MainOutcome = {
  decision: Decision;
  signals?: Signals;
  pressure: Pressure;
  pressureText: string;
  rate: Rate;
  contextTokens?: number;
  jevMs?: number;
  jevCost?: number;
  /** Decided without Jev (a short follow-up). */
  local?: boolean;
  /** The prompt cache had expired (idle past the TTL): the next step re-writes the whole context. */
  cacheCold?: boolean;
  /** The person changed the model with /model since the last turn: kept, not overridden. */
  manual?: boolean;
};

export type TurnState = {
  id: string;
  text: string;
  /** Where the turn's prompt came from (the engine's PromptOrigin kind), for the journal. */
  origin?: string;
  decision: Promise<MainOutcome | undefined>;
  /** The most failed tool calls seen within `router.errorWindow` latest results (noteToolResult). */
  errors: number;
  /** The latest tool results, true for a failure (last `errorWindow`). */
  recent?: boolean[];
  /** Successful tool results in a row since the last failure (noteToolResult). */
  calm?: number;
  logged: boolean;
  /** Model requests so far; the request's own model / effort before any rewrite. */
  steps: number;
  baseModel?: string;
  baseEffort?: Effort;
  /** What was sent, when the mod changed it. */
  sentEffort?: Effort;
  /** Effort levels added after failed tool calls. */
  escalated?: number;
  /** Its first request wrote the whole context to the cache (model switch, cold cache, after a compaction). */
  rewroteCache?: boolean;
  /** Model ladder: the router kept this hard turn on its model; the hint goes after the first tool result. */
  ladderPending?: boolean;
  /** Fable on call: the advisor was asked in this turn; the turn's note was considered (once). */
  advised?: boolean;
  nudgeChecked?: boolean;
};

export type SubState = {
  tier: Tier;
  /** Running on the light model: no effort is sent (it has none), and it moves up when the task grows. */
  light?: boolean;
  /** The model every step runs on after a light subagent moved up (the engine keeps asking for the spawn's). */
  model?: string;
  effort: Effort;
  agent?: string;
  /** As TurnState's. */
  errors: number;
  recent?: boolean[];
  calm?: number;
  steps: number;
  escalated?: number;
  /** Budget pressure at the spawn: escalation stops at its effort cap. */
  pressure?: Pressure;
  /** What the subagent would have run on without the mod. */
  baseModel?: string;
  baseEffort?: Effort;
  /** Its task (clipped): what Jev is told the subagent is doing when it judges one of its outputs. */
  task?: string;
};

/** A spawn whose subagent id is not known yet (its first steps can run before `next` resolves). */
export type PendingSpawn = { promptKey: string; sub: SubState; at: number };

export const S = {
  /** When each tool was last called (store `tool-use`, shared by all chats); loaded on first need. */
  toolUse: undefined as ToolUse | undefined,
  /**
   * Each tool's placement as first answered in this process, never changed after: a tool list that
   * changes mid-chat rewrites the prompt cache and drops the reasoning kept so far.
   */
  toolDefer: new Map<string, { defer: boolean; chars: number }>(),
  toolDeferLogged: false,
  /**
   * MCP servers on demand (lib/mcp.ts), for this process: the engine's connects held back, the ones
   * let through, the ones the model connected, and the catalog (store `mcp-catalog`, all chats).
   */
  mcp: {
    held: new Set<string>(),
    passed: new Set<string>(),
    connected: new Set<string>(),
    /** Host servers held by taking their tools out of the pool, and every server `tool.list` showed. */
    hostHeld: new Set<string>(),
    known: new Set<string>(),
    /** Instructions taken out of the prompt for a held host server, handed over when it is connected. */
    instructions: new Map<string, string>(),
    catalog: undefined as McpCatalog | undefined,
    logged: false,
  },
  cfg: DEFAULT_CONFIG as GovernorConfig,
  cfgMtime: -1,
  /** The config file as read, before `pathOverrides` for this session's folder were merged in. */
  cfgRaw: undefined as unknown,
  /** Language of the mod's messages (`ui.language`, 'auto' resolved). */
  lang: 'en' as Lang,
  data: '',
  home: '',
  key: undefined as string | undefined,
  session: 'unknown',
  project: '',
  /** The session's project root (`$.session.root()`), not the shell's current folder. */
  cwd: '',
  route: { freeSwitch: true } as Route,
  /**
   * Per chat, kept in the store: `off` — the mod does nothing here; `idle` — compact after a pause
   * here; `fable` — this chat's own Fable mode, over the settings (absent: the chat follows them);
   * `corpOff` — the owner's corporations (Corpags) are left out of this chat entirely.
   */
  chat: { off: false, idle: false } as ChatState,
  /** The settings' own `fable` block: `cfg.fable` is this with the chat's choice over it. */
  fileFable: DEFAULT_CONFIG.fable as GovernorConfig['fable'],
  turn: undefined as TurnState | undefined,
  /** Where the prompt being submitted came from (PromptOrigin kind), until its turn starts. */
  promptOrigin: undefined as string | undefined,
  /** What each running turn's steps cost so far (`stepKey` → model → totals); see turnUsageParts. */
  stepUsage: new Map<string, Map<string, StepTotals>>(),
  subs: new Map<string, SubState>(),
  /** Subagents spawned without a plan (no fork): Fable mode leaves their model alone with routed helpers. */
  helpers: new Set<string>(),
  /** The agent limit (lib/agentlive.ts): Agent calls under way (tool_use_id → the agent once started), and agents seen start and not end (id → when). */
  agentCalls: new Map<string, string | undefined>(),
  agentsLive: new Map<string, number>(),
  agents: new Map<string, AgentRecord>(),
  skills: new Map<string, SkillRecord>(),
  registrySig: '',
  pending: [] as PendingSpawn[],
  ledgerLines: new Map<string, string[]>(),
  ledgerChain: Promise.resolve() as Promise<void>,
  compacting: false,
  draftsBusy: false,
  describeBusy: false,
  /** Drafting a specialist, one at a time: parallel spawns wait and may reuse what was just drafted. */
  draftLock: Promise.resolve() as Promise<void>,
  /** Tasks whose brief was refused once (`agents.brief` on): the same task again goes through. */
  briefAsked: new Set<string>(),
  /** The person asked to set agents up: every spawn is held once for their choice of agent and model (agents.setup). */
  agentSetup: false,
  /** Tasks already held in agent setup: the same task again goes through. */
  setupAsked: new Set<string>(),
  mergeBusy: false,
  /** When this session last looked whether a background merge is due (`agents.autoMergeHours`). */
  autoMergeCheckedAt: 0,
  /** tool_use_id → the call, so a result row knows its tool and command. */
  /** Tool calls by id; `persisted` is where Claude Code saved a Bash output too big to inline. */
  calls: new Map<string, { tool: string; command?: string; agentId?: string; persisted?: string }>(),
  /** Fires when the prompt cache would expire while the session is idle. */
  idleTimer: undefined as { cancel: () => void } | undefined,
  /** Why the compaction in flight was started by us (`return`: after the cache expired). */
  compactReason: undefined as 'threshold' | 'return' | undefined,
  /** The auto-compaction window the mod set for this process (`compaction.autoWindowTokens`); undefined when it did not. */
  autoWindow: undefined as number | undefined,
  /** `<session>@<version>` whose window was logged (once per session and loaded version). */
  autoWindowLogged: undefined as string | undefined,
  /** How it was started: the API, or `/compact` where the API is unavailable (the desktop app). */
  compactVia: undefined as 'api' | 'command' | undefined,
  /** When the main loop last sent a request (prompt cache warmth for the handoff brief). */
  lastMainStepAt: undefined as number | undefined,
  /** `/jevg getctx` waiting for the brief turn it submitted. */
  handoff: undefined as Handoff | undefined,
  /** `/jevg ctx`: the capsule to attach to the next prompt. */
  attachNext: undefined as string | undefined,
  /** `/jevg fresh` between the capsule and the cleared chat (`from`: the chat being cleared). */
  clearing: undefined as { id: string; from: string } | undefined,
  /** Prompts the person typed while `/jevg fresh` was under way: they go in after it. */
  held: [] as string[],
  /** Auto fresh: building its capsule now; when the last one started; `/clear` failed once (stop trying). */
  autoFreshing: false,
  autoFreshAt: undefined as number | undefined,
  autoFreshBroken: false,
  /**
   * Fable on call: the checks that failed lately (by `checkSignature`), when the advisor was last
   * asked, and the main turn that last got the turn's note.
   */
  checks: new Map<string, CheckTrack>(),
  advisedAt: 0,
  nudgedTurn: -Infinity,
  /** Main turns so far, and the one that last showed the new-topic hint. */
  mainTurns: 0,
  hintTurn: -Infinity,
  /** Long-run checkpoint: time and subagent launches since the owner last wrote, and the notes given. */
  checkpoint: newCheckpoint(Date.now()),
  /** The owner's constraint sentences of this conversation, oldest first (lib/ownerrules.ts). */
  ownerRules: newOwnerRules(),
  /** The binding to the session in flight (session.start, or the first hook after a hot reload). */
  initializing: undefined as Promise<void> | undefined,
  /** Jev requests that failed in a row (`jev ✕` in the status line from JEV_FAILS_SHOWN). */
  jevFailures: 0,
  /**
   * The spend sync to Corpags (`corp.spend`), per process: when the last run started, when the one
   * under way started (0: none), and whether a failure went to the ledger (once).
   */
  spendSync: { at: 0, runningSince: 0, logged: false },
  /**
   * Corpags requests (lib/request.ts): each session's current one (the last consult's) and the one
   * each subagent was spawned under. Not cleared with the conversation: a subagent spawned before a
   * /clear still counts for its request.
   */
  requests: freshRequests(),
  /** What the corporations gave this chat and when they were last asked (lib/corpturn.ts; stored as `corp-state:<session>`). */
  corp: newCorpMemory(),
  /** The prompt text the first-task path of `withCorp` already handled this turn (so the later-task path does not ask twice). */
  corpTried: undefined as string | undefined,
  /** The critic in this chat (lib/critic.ts; stored as `critic-state:<session>`): whether its gate holds. */
  critic: newCriticState(),
  /** The Corpags areas of this session's folder (lib/area.ts), cached `AREAS_TTL_MS` per session and folder; `value` undefined: none or no answer. */
  areas: undefined as { at: number; key: string; value: Areas | undefined } | undefined,
  /** The conversation ended (`/clear`, a resume) and the process goes on under another session id. */
  sessionEnded: false,
  /**
   * The memory server (`memory.*`): the conversation whose first prompt was given a recall,
   * until when calls are skipped after a failure, when the mod last tried to start the server.
   */
  memory: {
    recalledFor: undefined as string | undefined,
    /** The chat's recall reached the memory (so the model's own recall is the same notes again). */
    recalledOk: false,
    lastRecall: undefined as { at: number; facts: number; error?: string } | undefined,
    /** The chat and the reason the journal was last told the memory is not there (told once). */
    absentSaid: '',
    /** The service's address and key, and the settings they were read for. */
    conn: undefined as { base: string; key: string } | undefined,
    connFor: '',
    /** The memories of this session's folder, and what they were worked out for. */
    scope: undefined as MemoryScope | undefined,
    scopeFor: '',
    /** When the service's list of memories was last read into the registry. */
    syncedAt: 0,
    downUntil: 0,
    startedAt: 0,
    lastError: undefined as string | undefined,
    /** Saving from the dialog: one at a time; turns finished since the last reading; when the last one ended. */
    saving: false,
    /** A turns or quiet-stretch reading was skipped while one ran: the quiet-stretch one is set again after it. */
    missed: false,
    turnsSince: 0,
    lastTurnAt: 0,
    saveFailUntil: 0,
    idleSave: undefined as { cancel: () => void } | undefined,
    /** Turns already read for facts (keys, newest last), and the summary text already read; saved beside the chat's outputs. */
    readKeys: [] as string[],
    readSummary: '',
    /** The last turn read and what it said then: a turn that went on since is read again (lib/readmark.ts). */
    readLast: undefined as ReadMark | undefined,
    readLoaded: false,
    /** The session the fields above belong to (a /clear or resume in the same process starts afresh). */
    readFor: '',
  },
};

export type Handoff = {
  id: string;
  focus: string;
  turnId?: string;
  timer?: { cancel: () => void };
  /** `/jevg fresh`: clear this chat once the capsule is made and attach it to the next prompt. */
  fresh?: boolean;
};

/** What a capsule's sidecar file (handoffs/<id>.json) holds. */
export type CapsuleRecord = CapsuleMeta & {
  title: string;
  tokens: number;
  sourceTokens?: number;
  turns: number;
  brief: boolean;
  jev: boolean;
  path: string;
  /** Sessions it was attached to. */
  attached: string[];
};

export function nowIso(): string {
  return new Date().toISOString();
}

export function basename(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Whether the mod works in this chat: enabled in the config and not switched off for the chat (`/jevg chat off`). */
export type ChatState = { off: boolean; idle: boolean; fable?: ChatFable; executors?: ChatExecutors; corpOff?: true; criticOff?: true };

/** The memories a session works with: the person's, and the project's when its folder has one. */
export type MemoryScope = { personal: string; root: string; project?: string; source?: 'file' | 'remote' | 'local' };

/** Takes the settings as resolved from the file; the chat's own Fable choice goes over them. */
export function setConfig(config: GovernorConfig): void {
  S.fileFable = config.fable;
  S.cfg = withChatFable(config, S.chat.fable);
}

/** The chat's Fable choice changed, or another chat's state came in: the same settings, seen by this chat. */
export function applyChatFable(): void {
  S.cfg = withChatFable({ ...S.cfg, fable: S.fileFable }, S.chat.fable);
}

/** What goes to the config file: the chat's own Fable choice is the chat's, never the file's. */
export function configForFile(): GovernorConfig {
  return { ...S.cfg, fable: S.fileFable };
}

/** Who plays the Corpags contractors in this chat (lib/executors.ts); the mod off here: the providers. */
export function executors(): Executors {
  return executorsOf(S.cfg, S.chat.executors);
}

export function active(): boolean {
  return S.cfg.enabled && !S.chat.off;
}

/** Corpags left out of this chat (`/jevg corp off`): no brief, no tools, no instructions, for the chat's subagents too. */
export function corpOff(): boolean {
  // A benchmark's control arm hides Corpags with the mod off too (`bench.hideServers`).
  if (S.cfg.bench.hideServers.some((server) => isCorpServer(server))) return true;
  return active() && S.chat.corpOff === true;
}

/** The critic works in this chat: the mod active and not in shadow, `critic.enabled`, not `/jevg critic off`. */
export function criticOn(): boolean {
  return active() && !shadow() && S.cfg.critic.enabled && S.chat.criticOff !== true;
}

/** Compaction after a pause: the setting, or switched on for this chat (`/jevg idle on`). */
export function idleCompaction(): boolean {
  return S.cfg.compaction.onReturn || S.chat.idle;
}

/** Shadow mode: decide and log, change nothing. */
export function shadow(): boolean {
  return isShadow(S.cfg, S.cwd, S.home);
}

/** The OpenRouter key, unless this project is excluded from Jev (then nothing goes out). */
export function jevKey(): string | undefined {
  return S.key && !S.chat.off && !isExcluded(S.cfg, S.cwd, S.home) ? S.key : undefined;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * What a finished turn would have run on without the mod, for the savings report.
 * A turn the mod did not route (excluded project, no key, a /jevg fresh brief) ran
 * on its own model: `baseModel` is that model, so the report finds no saving in it
 * (an entry without any base reads as an old one and is compared with the assumed base).
 */
/** Token counts the API reported, as Claude Code passes them (`turn.step` and `turn.complete`). */
export type ModelTokens = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
};

/**
 * A turn's requests on one model, summed from its steps; `long` the same for the steps whose
 * prompt was over LONG_PROMPT_TOKENS (Haiku 5.5 bills those on its long rate card).
 */
export type StepTotals = ModelTokens & { steps: number; long?: ModelTokens & { steps: number } };

/** What a turn cost on one model: one `usage` ledger entry. `steps` only when the turn ran on more than one. */
export type UsagePart = { model: string; usage: ModelTokens; long?: ModelTokens & { steps: number }; steps?: number; from: 'steps' | 'turn' };

/** Prompt tokens above which a request is counted in `long` (savings.ts LONG_PROMPT_TOKENS). */
const LONG_PROMPT = 100_000;

const zero = (): ModelTokens & { steps: number } => ({ steps: 0, input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });

function addTokens(t: ModelTokens & { steps: number }, u: ModelTokens): void {
  t.steps++;
  t.input_tokens += u.input_tokens || 0;
  t.output_tokens += u.output_tokens || 0;
  t.cache_read_input_tokens += u.cache_read_input_tokens || 0;
  t.cache_creation_input_tokens += u.cache_creation_input_tokens || 0;
}

/** The key a running turn's step usage is kept under: a subagent's run is its own turn. */
export function stepKey(turnId: string, agentId: string | undefined): string {
  return `${agentId ?? 'main'}:${turnId}`;
}

const tokensOf = (u: ModelTokens): number => u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;

/** Adds one step's reported usage to its turn's totals (kept in `S.stepUsage`, oldest dropped past 200 turns). */
export function addStepUsage(key: string, usage: (ModelTokens & { model: string }) | null | undefined): void {
  if (!usage || typeof usage.model !== 'string') return;
  let byModel = S.stepUsage.get(key);
  if (!byModel) {
    S.stepUsage.set(key, (byModel = new Map()));
    if (S.stepUsage.size > 200) S.stepUsage.delete(S.stepUsage.keys().next().value as string);
  }
  const t: StepTotals = byModel.get(usage.model) ?? zero();
  addTokens(t, usage);
  const prompt = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
  if (prompt > LONG_PROMPT) addTokens((t.long ??= zero()), usage);
  byModel.set(usage.model, t);
}

/**
 * What a finished turn cost, per model. The usage `turn.complete` carries starts over at a
 * compaction inside the turn (measured 2026-10-07: a 488-step turn with 9 window compactions
 * reported 0.4M cache-read tokens of the 72M its steps read), so the steps' own usage, summed
 * as they ran, is used instead. The turn's figure wins only when it is the larger one (a step
 * the mod did not see: a response a hook below made up). The model the turn ended on goes last.
 */
export function turnUsageParts(reported: (ModelTokens & { model: string }) | undefined, counted: Map<string, StepTotals> | undefined): UsagePart[] {
  const parts = [...(counted ?? new Map<string, StepTotals>()).entries()];
  const sum = parts.reduce((a, [, t]) => a + tokensOf(t), 0);
  if (parts.length === 0 || (reported && tokensOf(reported) > sum)) {
    if (!reported) return [];
    const { model, ...usage } = reported;
    return [{ model, usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, cache_read_input_tokens: usage.cache_read_input_tokens, cache_creation_input_tokens: usage.cache_creation_input_tokens }, from: 'turn' }];
  }
  const last = reported?.model;
  parts.sort(([a], [b]) => (a === last ? 1 : 0) - (b === last ? 1 : 0));
  return parts.map(([model, { steps, long, ...usage }]) => ({ model, usage, ...(long ? { long } : {}), from: 'steps', ...(parts.length > 1 ? { steps } : {}) }));
}

/**
 * Counts a tool result toward effort escalation. `errors` is the most failures seen within the
 * `window` latest results (0: every failure of the turn), so a cluster of failures raises effort
 * and scattered ones over a long turn do not. The raise holds until `window × CALM_WINDOWS`
 * results in a row succeed, then ends: a subagent lives for thousands of steps, and one bad
 * stretch of tests kept 35k of 36k subagent steps escalated (effort changes keep the cache).
 */
export function noteToolResult(state: { errors: number; recent?: boolean[]; calm?: number }, isError: boolean, window: number): void {
  if (window <= 0) {
    if (isError) state.errors++;
    return;
  }
  const recent = (state.recent ??= []);
  recent.push(isError);
  if (recent.length > window) recent.splice(0, recent.length - window);
  state.calm = isError ? 0 : (state.calm ?? 0) + 1;
  if (state.calm >= window * CALM_WINDOWS) {
    state.errors = 0;
    return;
  }
  state.errors = Math.max(state.errors, recent.filter(Boolean).length);
}

/** Successful windows in a row that end an escalation. */
const CALM_WINDOWS = 5;

/**
 * Which of the mod's saved texts a read goes to: the compaction's archive (`pruned`), folded
 * dialog (`folded`), a trimmed output (`trim`), or Claude Code's own saved output (`tool-results`).
 * Read from the whole command: a `D=…/pruned; cat $D/x` names the folder without a slash after it.
 */
export function archiveOf(target: string, data: string): NonNullable<LedgerEntry['archive']> {
  const at = target.indexOf(`${data}/outputs/`);
  if (at >= 0) {
    const m = /^[^/\s"']+\/(pruned|folded)\b/.exec(target.slice(at + data.length + 9));
    return m ? (m[1] as 'pruned' | 'folded') : 'trim';
  }
  return target.includes('/tool-results/') ? 'tool-results' : 'other';
}

export function usageBase(
  agentId: string | undefined,
  ranModel: string,
): Pick<LedgerEntry, 'baseModel' | 'baseEffort' | 'effort' | 'steps' | 'escalated' | 'unrouted'> {
  if (agentId !== undefined) {
    const sub = S.subs.get(agentId);
    return sub
      ? { baseModel: sub.baseModel ?? ranModel, baseEffort: sub.baseEffort, effort: sub.effort, steps: sub.steps || undefined, escalated: sub.escalated || undefined }
      : { baseModel: ranModel, unrouted: true };
  }
  const turn = S.turn;
  return turn
    ? { baseModel: turn.baseModel ?? ranModel, baseEffort: turn.baseEffort, effort: turn.sentEffort, steps: turn.steps || undefined, escalated: turn.escalated || undefined }
    : { baseModel: ranModel, unrouted: true };
}

/**
 * Folds a finished main turn into the session's running turn profile. The profile
 * is what every later turn costs (switchEconomics multiplies it by the turns ahead),
 * so a turn that re-wrote the whole context adds its output only: one cold return
 * at 150k would otherwise lift the cache write fourfold and make a downgrade on a
 * warm cache look worth it.
 */
export function learnTurn(usage: { output_tokens: number; cache_creation_input_tokens: number }, rewroteCache = false): void {
  const prev = S.route.turnProfile ?? (rewroteCache ? DEFAULT_TURN : undefined);
  const w = 0.3;
  const write = rewroteCache ? prev!.cacheWrite : usage.cache_creation_input_tokens;
  // One very long turn (a 159-step one wrote 404k) moves the profile at most to 3× where it was,
  // so it cannot make every switch look worth it for the turns after.
  const sample = (value: number, was: number): number => Math.min(value, was * 3);
  S.route.turnProfile = prev
    ? {
        output: Math.round(prev.output * (1 - w) + sample(usage.output_tokens, prev.output) * w),
        cacheWrite: Math.round(prev.cacheWrite * (1 - w) + sample(write, prev.cacheWrite) * w),
      }
    : { output: usage.output_tokens, cacheWrite: usage.cache_creation_input_tokens };
}

export function statusText(model: string, effort: string | undefined, pressureText: string): string {
  return `jev ▸ ${displayModel(model)}${effort ? `·${effort}` : ''}${pressureText ? ` │ ${pressureText}` : ''}`;
}

export type SpawnPlan = {
  rate: Rate;
  prompt: string;
  model?: string;
  decision?: Decision;
  agent?: AgentRecord;
  created: boolean;
  signals?: Signals;
  pressure: Pressure;
  jevMs?: number;
  jevCost?: number;
  /** How Jev judged the task's brief, and the role it read (agents.brief, router.roles). */
  brief?: BriefSignals;
  verdict?: BriefVerdict;
  role?: RoleChange;
  /** The worker got the scope note. */
  scoped?: boolean;
  /** The refusal text when the brief is refused (once per task). */
  deny?: string;
  /** The Agent call named its model and router.respectExplicitModel keeps it. */
  explicit?: boolean;
  /** The effort was above the subagents' ceiling: lowered, or left as the comparison's control. */
  effortCap?: EffortCap;
};

/** What identifies a spawn's task in its subagent's first message. */
export function promptKey(prompt: string): string {
  return prompt.trim().slice(0, 160);
}

// ------------------------------------------------------------- trimming --

export function outputsDir(): string {
  return `${S.data}/outputs/${S.session}`;
}

/** The calls a compaction's decisions drop or truncate. */
export function prunedOf(original: readonly Message[], decisions: readonly CallDecision[]): PrunedCall[] {
  const calls = collectToolCalls(original, Math.max(0, Math.floor(S.cfg.compaction.preserveRecentMessages)));
  return prunedCalls(original, decisions, calls);
}

/** Remembers what a main-loop compaction pruned, to notice when the model runs it again. */
export function rememberPruned(pruned: readonly PrunedCall[]): void {
  const keys = { ...(S.route.pruned ?? {}) };
  for (const call of pruned) {
    const key = rerunKey(call.tool, call.input);
    if (key) keys[key] = callLabel(call.tool, call.input, 160);
  }
  const entries = Object.entries(keys);
  S.route.pruned = Object.fromEntries(entries.slice(-500));
}

/** The text of a tool_result block, or undefined when it holds media (left alone). */
export function resultText(block: Record<string, unknown>): string | undefined {
  const content = block.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content as Record<string, unknown>[]) {
    if (item.type !== 'text' || typeof item.text !== 'string') return undefined;
    parts.push(item.text);
  }
  return parts.join('\n');
}

// ------------------------------------------------------------- handoff --

export function handoffDir(): string {
  return `${S.data}/handoffs`;
}

export function kTokens(tokens: number | undefined): string {
  return tokens === undefined ? '?' : `${Math.round(tokens / 100) / 10}k`;
}

/** The main loop sent a request recently enough that its prompt cache is still warm. */
export function cacheWarm(): boolean {
  return S.lastMainStepAt !== undefined && Date.now() - S.lastMainStepAt < (S.cfg.router.cacheTtlMinutes - 2) * 60_000;
}

/** A message of the mod in the language of this chat: `L('по-русски', 'in English')`. */
export const L = (ru: string, en: string): string => (S.lang === 'ru' ? ru : en);
