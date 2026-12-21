// Shared data contract of jev-governor: the mod (hooks/) and the settings UI
// (ui/) both read and write these shapes under the data directory
// (~/.claude/jev-governor by default). Keep docs/DATA.md in sync.

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

/** The two model tiers the router chooses between. */
export type Tier = 'standard' | 'strong';

export type PathOverride = { path: string; set: Record<string, unknown> };

/**
 * A chat's own Fable choice, over the settings whatever they say (`/jevg chat fable`, `fable:<effort>`,
 * `default`): the mode on, with its own maximum effort when one is given, or off as if the setting were.
 */
/** Who plays the Corpags contractors (lib/executors.ts). */
export type Executors = 'providers' | 'claude' | 'fable';
/** Fable mode's subagents: routed as usual (`routed`) or pinned to Fable like the main chat (`fable`). */
export type FableHelpers = 'routed' | 'fable';
/** A chat's own choice; `fable` comes only with the Fable mode itself. */
export type ChatExecutors = 'providers' | 'claude';

export type ChatFable = { on: boolean; maxEffort?: Effort; advisor?: boolean };

export type GovernorConfig = {
  version: 1;
  /** Master switch: off, the mod changes nothing. */
  enabled: boolean;
  /** `shadow`: decide and log what would be done, change nothing (for evaluation). */
  mode: 'active' | 'shadow';
  /** Sessions whose working directory starts with one of these run in shadow mode. */
  shadowPaths: string[];
  /** Sessions under these paths are active even in shadow mode (and win over shadowPaths). */
  activePaths: string[];
  /**
   * Settings that differ under a path (for A/B runs): `set` is merged over the file's own settings for
   * sessions whose project root is `path` or inside it, e.g. `{"path":"~/ab/fastdev-A","set":{"agents":{"brief":"off"}}}`.
   */
  pathOverrides: PathOverride[];
  /** Projects whose work never goes to Jev (someone else's or work code): no routing, compaction or trimming by Jev there. */
  excludeProjects: string[];
  jev: {
    /** Jev model id as the System One API takes it. */
    model: string;
    /** TypeSafe-compatible System One endpoint (OpenRouter by default). */
    endpoint: string;
    /** File holding the OpenRouter key; `~` is the home directory. Env OPENROUTER_API_KEY wins. */
    keyFile: string;
    /** A decision that takes longer is abandoned and nothing changes. */
    timeoutMs: number;
    /**
     * The same for a subagent spawn: rare, and followed by minutes of work, so it can wait longer.
     * A spawn also retries once when Jev failed just before (an outage hits the spawns too).
     */
    subagentTimeoutMs: number;
  };
  models: Record<Tier, string> & {
    /** The light model read-only subagents may run on (`router.lightSubagents`). */
    light: string;
  };
  /**
   * Fable mode: every turn and every subagent runs on this one model and Jev picks only the
   * effort. The tier is not asked; nothing switches the model (no tiers, no light model, no
   * roles), and a model named in an Agent call or pinned by a specialist gives way to it.
   * `maxEffort` is the highest effort a request of the mode may carry: Jev's choice, an
   * escalation, a specialist's pinned effort and the session's own effort all stop at it
   * (`max`: no limit beyond `router.maxEffort`).
   *
   * `advisor` (Fable on call): the models stay as routed, and Fable is one read-only agent
   * (`jev-governor:fable-advisor`) the model calls at the moments that matter, with notes from the
   * mod when Jev reads a task as risky or hard and when a check keeps failing. No cap: the calls
   * are counted in the journal. Ignored while `enabled` is on (everything is Fable then).
   *
   * `helpers`: what the mode pins besides the main chat. `routed` (default): only the main chat,
   * its forks and the handoff brief run on Fable; ordinary subagents are routed as without the
   * mode (tiers, the light model, roles), their effort still capped by `maxEffort`, and contractor
   * stand-ins are Claude subagents. `fable`: every subagent and stand-in runs on Fable too.
   */
  fable: { enabled: boolean; advisor: boolean; model: string; maxEffort: Effort; helpers: FableHelpers };
  router: {
    /** Choose the main conversation's model (only where the prompt cache allows). */
    mainModel: boolean;
    /**
     * Move the main conversation from the strong model down to the standard one where that pays.
     * Off by default (0.3.18): in a month of use the answers given on Sonnet to tasks Jev judged
     * easy were corrected twice as often as Opus's, which ate what the cheaper output saved. Off,
     * a chat that is on the standard model by the person's own choice still moves up to the strong
     * one; subagents are not affected.
     */
    mainDowngrade: boolean;
    /**
     * Move the main conversation up to the strong model on a warm cache only for a risky turn; a hard
     * but not risky turn stays on its model and gets a note to hand the hard piece to a strong
     * subagent (the model ladder). Off: the 0.3.x behaviour, a warm upgrade at `forceUpgradeAt`.
     */
    mainUpgradeRiskyOnly: boolean;
    /** Choose the main conversation's effort every turn (cache-safe on Opus/Sonnet 5.6). */
    mainEffort: boolean;
    /** Choose model and effort for every subagent at spawn. */
    subagents: boolean;
    /** A model named in the Agent call (by the person or the parent) is kept; only effort and the rest are routed. */
    respectExplicitModel: boolean;
    /** P(strong) to move standard → strong where a switch is free or cheap. */
    upgradeAt: number;
    /** P(strong) to move standard → strong even with a warm cache. */
    forceUpgradeAt: number;
    /** P(standard) to move strong → standard where a switch is free or cheap. */
    downgradeAt: number;
    /** P(strong) for a subagent to run on the strong tier. */
    subagentStrongAt: number;
    /**
     * Read-only subagents with an easy task on the light model (Haiku 5.5): $0.10/$0.50 per MTok and
     * cache reads at $0.01 under a 100K-token prompt (5× that above), against Sonnet 5.6's $2/$10 and
     * $0.10. `shadow` only records what it would have chosen.
     */
    lightSubagents: 'off' | 'shadow' | 'on';
    /** A subagent goes light only when P(strong) is below this. */
    lightBelow: number;
    /** A light subagent moves to the standard tier after this many steps (a task that grew past searching) or after failed tool calls. */
    lightMaxSteps: number;
    /**
     * Model by the kind of work, with a complete brief: planning/review/security on the strong tier,
     * implementing on the standard tier, docs and simple tests on the light model. `shadow` only records.
     */
    roles: 'off' | 'shadow' | 'on';
    /**
     * A subagent's effort above `subagentMaxEffort` is lowered to it, unless the task is risky or the
     * agent's definition pins the effort. `ab`: half of such subagents are lowered and the other half
     * left as chosen, both marked in the ledger (`effortCap`), to compare cost and outcome.
     */
    subagentEffortCap: 'off' | 'ab' | 'on';
    subagentMaxEffort: Effort;
    /** The role is used only when its probability reaches this. */
    roleAt: number;
    /** A role lowers the tier only when P(brief complete) reaches this. */
    roleBriefOk: number;
    /** A role does not lower the tier when Jev's P(opus) is at or above this. */
    rolePStrongMax: number;
    /** Context below this many tokens makes a model switch cheap (for upgrades; downgrades weigh dollars). */
    cheapSwitchTokens: number;
    /** Turns a downgrade is expected to last: its per-turn gain times this must beat the cache re-write it costs. */
    expectedTurns: number;
    /**
     * Turns after a model switch before the next one (warm cache): another switch would rewrite the
     * cache again and drop the reasoning of the turns between (Sonnet 5.6 cannot read
     * the thinking of Opus 5.6; on 5.5 neither reads the other's). A clear upgrade, a risky task or a critical budget still switch.
     */
    settleTurns: number;
    /** Never move to the standard tier when the context is larger than this. */
    standardMaxContextTokens: number;
    /** Idle minutes after which the prompt cache is assumed cold. */
    cacheTtlMinutes: number;
    minEffort: Effort;
    maxEffort: Effort;
    /** Effort used when Jev is not confident. */
    defaultEffort: Effort;
    /**
     * The least effort a main turn falls back to when Jev is not confident about the effort: a
     * lower earlier effort is not carried over (it kept a correction at `low`).
     */
    baseEffort: Effort;
    /**
     * Care turns: the person corrects the previous answer (`correction` at or above this) or writes a
     * care word (`careWords`). Such a turn is never moved down to a weaker model and gets at least
     * `careMinEffort`.
     */
    careCorrectionAt: number;
    careWords: string[];
    careMinEffort: Effort;
    /**
     * Task turns (lib/taskturn.ts): an owner message that sets new work (the session's first, one of
     * `taskMinChars` or more, or one with `taskMinRequirements` explicit requirements) runs on the
     * strong model at `taskMinEffort` or more; for `taskHoldTurns` main turns after it the main chat
     * is not moved down by the cost model, except on a clearly light message.
     */
    taskTurns: boolean;
    taskMinChars: number;
    taskMinRequirements: number;
    taskMinEffort: Effort;
    taskHoldTurns: number;
    /**
     * P(strong) at or above which a chat on the standard model moves up even with a warm cache
     * (the model ladder's keep and the settle wait no longer hold it).
     */
    warmUpgradeAt: number;
    /** Effort when Jev cannot be reached and there is no earlier decision (a chat's or a subagent's first turn). */
    fallbackEffort: Effort;
    /**
     * Jev unreachable at a subagent spawn: a task that reads like research (description starts with
     * research / explore / find / audit / review ...) runs on the standard model at medium effort
     * instead of keeping the parent's tier. On 8 October a Jev outage left twenty such "Research X API"
     * subagents on Opus.
     */
    fallbackReadOnlyStandard: boolean;
    /** Jev confidence below which its effort score is ignored. */
    effortConfidenceAt: number;
    /** Failed tool calls in one turn before effort goes up one level (0 = never). */
    escalateAfterErrors: number;
    /**
     * Errors are counted among this many latest tool results (0 = the whole turn). A long turn
     * collects scattered failures (a grep with no match, a stale browser ref) that are not the
     * model being stuck: over the whole turn they raised 71 turns (13 to max), within 6 results 29 (none to max).
     */
    errorWindow: number;
    /** `risky` probability that forces at least `high` effort and the strong tier. */
    riskyAt: number;
    /** `continuation` probability that reuses the previous turn's decision. */
    continuationAt: number;
    /** Spend less when the 5-hour / weekly windows run ahead of pace. */
    budgetAware: boolean;
  };
  agents: {
    /** Map generic subagent spawns onto registry specialists. */
    enabled: boolean;
    /** Create a specialist when none fits (drafted by `draftModel`). */
    autoCreate: boolean;
    /** Subagent types eligible for remapping onto specialists. */
    remapFrom: string[];
    /** Jev probability for an existing specialist to be chosen. */
    matchAt: number;
    /** List specialists to the model (costs context); hidden by default. */
    exposeToModel: boolean;
    draftModel: string;
    draftTimeoutMs: number;
    /** Fold near-copy specialists in the background at most this often (hours); 0 is off. Runs only when a specialist was drafted since the last pass. */
    autoMergeHours: number;
    /** Ask every subagent to keep each wait under 4 minutes: its prompt cache lives 5 (WAIT_NOTE). */
    waitHint: boolean;
    /** Tell every writing subagent to stay narrow, keep files small and read ranges (SCOPE_NOTE). */
    scopeNote: boolean;
    /** The file size (lines) the scope note asks for. */
    fileLines: number;
    /**
     * Agent setup on request: when the person asks to set agents up ("давай настроим агентов"),
     * every spawn is held once and the parent asks the person which agent, for what, and on which
     * model (with the recommended one). Off by default for every other chat; `/jevg agents setup off` ends it.
     */
    setup: boolean;
    /** Add the brief template to the Agent tool's description, so the parent writes complete briefs. */
    delegationGuide: boolean;
    /**
     * Judge every subagent brief (complete? too big for one worker?). `shadow` only records;
     * `on` refuses a too-big task, or a thin brief headed for a lighter model, once, with the
     * template and what to change (the same task spawned again goes through).
     */
    brief: 'off' | 'shadow' | 'on';
    /** A brief below this P(complete) is thin for a lighter model. */
    briefWeakAt: number;
    /** A task at or above this P(too big) and `bigSteps` expected steps is too big for one worker. */
    tooBigAt: number;
    /** Expected tool calls at which a too-big task is refused. */
    bigSteps: number;
    /**
     * A subagent past this many tool calls is told (once, and again at three times as many) to stop
     * at a clean point and report the rest as parts its lead can run in parallel (0: off).
     */
    splitAt: number;
    /**
     * Hard budget: a subagent past this many tool calls has every further tool call denied with an
     * order to answer now with what is done and what is left (0: off). Above `splitAt`.
     */
    hardStopAt: number;
    /** The main chat, after this many file edits of its own in a turn with no subagent, is told once to split the rest (0: off). */
    soloEditsAt: number;
    /** Agents running at once in a session (subagents' own included) above which a new Agent call carries a note to agree the run in the plan (0: off). */
    warnAt: number;
    /** Agents running at once at which a new Agent call is refused (0: off). */
    max: number;
  };
  compaction: {
    /** Replace the compaction summary with Jev pruning of stale tool calls. */
    enabled: boolean;
    /** Compact when the context reaches this many tokens (0 = off). */
    compactAtTokens: number;
    /** Or at this context percentage (0 = off). */
    compactAtPercent: number;
    /** Not again until the context grew this much since the last compaction (or skipped attempt). */
    recompactAfterTokens: number;
    /** Our size-triggered compaction runs only if Jev removes at least this share; otherwise it is skipped. */
    thresholdMinReduction: number;
    /** When Claude Code compacts (window limit, /compact): below this share, fall back to its own summary. */
    minReductionRatio: number;
    keepThreshold: number;
    preserveRecentMessages: number;
    /** Intact short observations to protect in the active turn (input and output). */
    evidenceChars: number;
    truncateHeadChars: number;
    maxStateTokens: number;
    maxRequestTokens: number;
    /** Back after the prompt cache expired: compact first, so the unavoidable re-write is smaller. */
    onReturn: boolean;
    /** Only when the context is at least this large. */
    onReturnMinTokens: number;
    /** On return any reduction is pure gain; below this share nothing is done. */
    onReturnMinReduction: number;
    /** Pruned calls are saved to files and the history points at them instead of losing them. */
    archive: boolean;
    /** Most of the history one compaction may remove; above it the calls Jev was least sure about are put back (1 = no cap). */
    maxPruneRatio: number;
    /** Characters of each tool output's start and end Jev sees when deciding (0 = only its size). */
    resultPreviewChars: number;
    /**
     * Claude Code's auto-compaction window, set through CLAUDE_CODE_AUTO_COMPACT_WINDOW for this
     * process (0 = Claude Code's own). The only way to compact in the middle of a turn and inside
     * subagents: the mod cannot start a compaction while a turn runs. Set by you in the
     * environment, your value wins.
     */
    autoWindowTokens: number;
    /**
     * Fold old dialog text at every compaction: earlier answers, agent results, monitor events and
     * long pastes keep their first lines and point at their archived full text (outputs/<session>/
     * folded/). Jev keeps what the work still depends on.
     */
    fold: boolean;
    /** The newest prompts whose turns are never folded. */
    foldKeepTurns: number;
  };
  /** Moving the work to a new chat with a compact capsule instead of the whole history. */
  handoff: {
    enabled: boolean;
    /** Capsule budget in estimated tokens. */
    maxTokens: number;
    /** A brief written by the original chat's model: `auto` only while its prompt cache is warm. */
    brief: 'auto' | 'always' | 'never';
    /**
     * How the brief is asked: `fork` a tool-less question over this chat's own context, served from its
     * prompt cache and never added to the chat (`$.model.fork`); `turn` a visible turn of the chat.
     */
    briefVia: 'fork' | 'turn';
    briefWords: number;
    /** Ask Jev which older turns the capsule keeps; otherwise newest first. */
    useJev: boolean;
    /** Suggest a new chat when Jev sees a new topic on a context at least this large (0 = never). */
    suggestAtTokens: number;
    /** `new_topic` probability for that suggestion. */
    suggestAt: number;
    /** Also suggest it when the cache of a context at least this large went cold (0 = never). */
    suggestColdAtTokens: number;
    /**
     * Do `/jevg fresh` by itself: a message on a chat of at least `autoFreshAtTokens` whose cache went
     * cold, judged a new task by Jev (`autoFreshAt`), clears the chat and goes in with a capsule.
     */
    autoFresh: boolean;
    autoFreshAtTokens: number;
    autoFreshAt: number;
    /** Days to keep capsules. */
    keepDays: number;
  };
  /** Large tool outputs trimmed before they enter the history (full output saved to a file). */
  trim: {
    enabled: boolean;
    /** Test / build / install output shorter than this stays whole. */
    minChars: number;
    /** Any other output longer than this is trimmed too. */
    hugeChars: number;
    /** A listing (ls, du, ps, find… with filters) longer than this is shortened to its first and last rows; 0 = never. */
    listChars: number;
    /** A successful test / build / install run between this and minChars is cut to its outcome, summary and warnings (no Jev); 0 = never. */
    briefChars: number;
    /**
     * Other command outputs (a script, a server, a deploy, git push, a polling loop) from logChars up:
     * Jev judges whether it is a log or data the assistant asked for, and a log is trimmed.
     * `shadow`: Jev is asked and its verdict logged, nothing is cut.
     */
    logs: 'off' | 'shadow' | 'on';
    logChars: number;
    /** Jev probability of "a log" from which it is trimmed (high = trims less). */
    logAt: number;
    headLines: number;
    tailLines: number;
    /** Lines kept around each error / warning / failure line. */
    contextLines: number;
    /** Soft budget for the kept text; error and summary lines are never dropped for it. */
    maxChars: number;
    /** Ask Jev which omitted middle parts are still needed for the task. */
    useJev: boolean;
    /** Jev probability at which an omitted part is put back (low = keep more). */
    jevKeepAt: number;
    /** Days to keep the saved full outputs. */
    keepDays: number;
    /** Cap on all saved outputs together, in MB; the oldest sessions go first. */
    maxStorageMb: number;
    /** A tool result still longer than this after any trim keeps its head and tail with a note (full output saved); 0 = never. */
    outputCapChars: number;
  };
  /** Project pages of the settings UI: discovered and learned commands. */
  projects: {
    /** The whole project panel (UI tab, learned commands, descriptions); off, the mod and the UI leave projects alone. */
    enabled: boolean;
    /** Language of the generated command descriptions. */
    descriptionLanguage: 'ru' | 'en';
    /** Remember commands Claude runs successfully, per project. */
    learnFromClaude: boolean;
    /** Successful runs before a learned command is listed. */
    minSuccesses: number;
    /** Write missing descriptions with Claude (Sonnet, low effort) through an open session. */
    describeWithClaude: boolean;
    /** List git worktrees (…/.claude/worktrees/…) as projects too. */
    showWorktrees: boolean;
  };
  /**
   * Long-term memory through an MCP memory server (Mnema): what earlier sessions decided and learned,
   * recalled into a new conversation and into subagents so they do not rediscover it by reading.
   */
  memory: {
    /**
     * The whole option; off, the mod never touches the memory service (no recall, no saving) and
     * refuses the server's tools to the model. On with no service to be found, the memory is simply
     * not used; the switch stays as it is, so it works as soon as the service is there.
     */
    enabled: boolean;
    /**
     * The memory service's address. Empty: `base_url` of the mnema-mcp config file (`keyFile`), else
     * http://127.0.0.1:8787. The mod speaks to the service directly (lib/mnema.ts), not through MCP.
     */
    url: string;
    /** The file holding the service's key: the mnema-mcp config (`api_key = "…"`) or a file with the bare key. */
    keyFile: string;
    /** The person's memory is `dev.<this>`; empty: the login name (as the mnema-mcp server names it). */
    personal: string;
    /** The MCP server's name as /mcp lists it (`claude mcp add <name> ...`): the tools the model itself may call. */
    server: string;
    /** Start the local memory server (`startCommand`) when it does not answer; tried at most once in 10 minutes. */
    autoStart: boolean;
    /** Command that starts the local server; empty: the mod's scripts/mnema-local.sh start. */
    startCommand: string;
    /** The first prompt of a conversation gets the notes relevant to it, as context. */
    recallOnStart: boolean;
    /** A subagent's task gets the notes relevant to it, prepended to its prompt. */
    recallForSubagents: boolean;
    /** A subagent prompt shorter than this gets no recall (a one-line errand needs none). */
    subagentMinChars: number;
    /** The brief of `/jevg getctx` / `/jevg fresh` is saved as a session summary. */
    saveOnHandoff: boolean;
    /**
     * Facts are saved from the dialog without the model being asked: every `autoSaveEveryTurns`
     * turns and after `autoSaveIdleMinutes` of quiet, `autoSaveModel` reads what the person typed
     * and what the model answered (not tool output) and gives at most `autoSaveMaxFacts` durable
     * facts, usually none. Needs a memory that answers; not in excluded projects or shadow mode.
     */
    autoSave: boolean;
    /** Reads the dialog and offers the facts and the chat's note (Haiku 5.5). */
    autoSaveModel: string;
    /** Who checks the offered facts: `jev` (one yes/no per fact, kept at `autoSaveKeepAt`) or `model` (`autoSaveCheckModel`); Jev unavailable falls back to the model. */
    autoSaveCheck: 'jev' | 'model';
    autoSaveKeepAt: number;
    autoSaveCheckModel: string;
    /** Each chat keeps one short note in the project's memory (what it did, decided and left open); the next chats on the project read the last few. */
    sessionNotes: boolean;
    /**
     * Area knowledge (Corpags roles that own paths): autosave tags facts with the touched area's role and
     * keeps a state note per area, saves also at a commit and before a compaction, and a consult names
     * the files and areas of the task. Needs `corp.enabled`; off: none of it.
     */
    areaCards: boolean;
    /**
     * Entry points of an area (needs `areaCards`): autosave also keeps the places that are easy to miss
     * when the area changes (a file and why, `area-entry` facts, only files found on disk), and the
     * area card of a consult prints them as "Start at". Off (the default, see docs/ARCHITECTURE.md for
     * the measurement behind it): none are saved and a consult asks the service to leave them out of
     * the card.
     */
    areaEntries: boolean;
    /** Most notes about the person a prompt gets. */
    maxPersonal: number;
    /**
     * A task that names another project the memory knows, or is in a project related to others,
     * gets those projects' relevant facts too (at most `relatedMax` projects). A relation is made
     * when a chat names the other project, or by hand in the UI; with a Jev key, a related project
     * that the task does not name is read only when Jev is `relatedAt` sure the task needs it.
     */
    related: boolean;
    relatedMax: number;
    relatedAt: number;
    autoSaveEveryTurns: number;
    autoSaveIdleMinutes: number;
    autoSaveMaxFacts: number;
    /** The model may call the memory's tools itself (save_fact, recall, ...); off, those calls are refused. */
    modelTools: boolean;
    /**
     * The model may call `recall` itself. Off (default), that one call is refused while its other
     * tools (save_fact, search, ...) stay: the mod already recalls at the start of a chat and for
     * subagents, and the server's own instruction makes every subagent recall again, a step over
     * the whole context that mostly returns nothing.
     */
    modelRecall: boolean;
    /** Most characters of notes added to one prompt. */
    maxChars: number;
    /** Most facts added to one prompt. */
    maxFacts: number;
    /** A recall that takes longer is dropped and the prompt goes without it. */
    timeoutMs: number;
  };
  /** Long tool descriptions nobody uses, moved behind ToolSearch (lib/tools.ts). */
  tools: {
    deferIdle: boolean;
    deferAlso: string[];
    keep: string[];
    idleDays: number;
    minChars: number;
    /** MCP servers held back at a chat's start and connected on demand (lib/mcp.ts). */
    mcpOnDemand: boolean;
    mcpPinned: string[];
    mcpNotes: Record<string, string>;
    /** mcp-recipes' `servers/catalog.json`: `mcp_servers list` marks the servers that have recipes; '' turns it off. */
    mcpRecipes: string;
  };
  ui: {
    port: number;
    /** Language of the settings page (the page itself is translated in ui/src/i18n). */
    language: 'auto' | 'en' | 'ru';
    /** Terminal used by "run in terminal" (only Terminal.app for now). */
    terminal: 'Terminal';
    /** Show the current routing in the status line. */
    showStatus: boolean;
    /** Node binary used by `/jevg ui` (PATH lookup when bare). */
    nodePath: string;
  };
  /**
   * Corpags: the owner's corporations of memory roles. On, the first task of a chat is put to the
   * service (`/api/corp/consult`) and its packet or brief is added as context after the memory's notes.
   */
  corp: {
    /** Off by default: the service is a separate app. */
    enabled: boolean;
    url: string;
    /** `light`: one short pass. `deep`: the advisor asks roles one by one (slower, costs more). */
    depth: 'light' | 'deep';
    /** A service that does not answer in this time is skipped for the prompt. */
    timeoutMs: number;
    maxChars: number;
    /**
     * A new task of the owner later in a chat is put to the service too (lib/corpturn.ts), not only
     * the chat's first message: after a pause of `gapMinutes`, or when its text shares little with
     * the last consulted task. At most once in `minTurns` main turns and `maxPerSession` times a chat.
     */
    laterTasks: boolean;
    gapMinutes: number;
    minTurns: number;
    maxPerSession: number;
    /**
     * Send per-session spend rows from the ledger to the service (`/api/corp/spend`, its spend
     * page): at startup and at a main turn's end, at most once in 10 minutes. On by default.
     */
    spend: boolean;
  };
  /** Reserved for the Codex provider (not in v1). */
  codex: { enabled: boolean };
  /** Contractor pipeline (lib/contractors.ts): code by Vibe or Grok behind a test gate. */
  contractors: {
    /** The recipe in the Agent tool's description and the note to the main chat. Off by default. */
    pipeline: boolean;
    /**
     * `providers` (default): the contractors are agents of other providers. `claude`: Claude
     * subagents play them, the model by how hard the work is. The full Fable mode overrides it: Fable
     * subagents play them. Corpags reads it in the file too (its goal loop).
     */
    executors: 'providers' | 'claude';
    /** The main chat's own code edits in a turn before the note; 0 = never. */
    noteAtEdits: number;
    /**
     * The model ladder (lib/ladder.ts): tests by the strong model, code from the cheapest coder up
     * (Vibe DeepSeek, Vibe GLM or Grok at Vibe's limit, Codex Sol, then a strong Claude subagent),
     * a rung climbed only after its fix round fails the tests. Off: the 0.3.34 recipe.
     */
    ladder: boolean;
    /** Coders that failed the same test cases before the test author is told to recheck those tests. */
    recheckAfterCoders: number;
  };
  /**
   * Claim check (lib/claimcheck.ts): an answer that says the tests or checks pass, from an agent that
   * edited files after its last successful check run (or ran none), gets a note appended to it.
   */
  claimCheck: { enabled: boolean };
  /**
   * Claim check, firm form (lib/claimverify.ts): an answer that says "verified", "проверено" or
   * "работает" after the agent edited files, with no successful check run or browser read since, gets
   * a `<claim-note>` that quotes the claim and asks to verify it or call it unverified. Needs `claimCheck`.
   */
  claimVerify: { enabled: boolean };
  /**
   * Discipline guards (lib/discipline.ts). `requirements`: on the owner's task turn the explicit
   * requirements of the message are listed, and once per commit (and once before a final answer that
   * follows edits) the agent is told to check each against its diff. `pendingRun`: a check run started
   * through My Simple Shell (or Bash in the background) and still going holds the end of the turn once
   * per run while edits are uncommitted, and a `git commit` while it goes gets a note to read its result first.
   */
  discipline: { requirements: boolean; pendingRun: boolean };
  /**
   * The critic (lib/critic.ts): before a plan or any work on a new project or idea, a big task or a
   * strong turn (Jev decides, at `at` confidence or more), the main agent starts a separate critic
   * subagent (model `model`, a fresh context) and the owner decides through a poll; the owner can summon
   * it on any task or skip it. `gate`: until he decides, the main chat's plans, edits and work agents are refused.
   */
  critic: { enabled: boolean; at: number; gate: boolean; model: string };
  /**
   * Verification rules (lib/verify.ts): a short standing rule on how much checking a project keeps,
   * added to the owner's tasks and to the main chat's subagents while `enabled`. `standard` names the
   * Corpags standard with the full text ('' for none). `/jevg verify on|off` switches it for every session.
   */
  verification: { enabled: boolean; standard: string };
  /**
   * Long-run checkpoint (lib/checkpoint.ts): `afterMinutes` of wall time or `afterSpawns` subagent
   * launches since the owner last wrote (0: that limit is off; launches within `spawnQuietMinutes` of his
   * message do not count) put a `<checkpoint-note>` on the main chat's next tool result: stop starting
   * work, show a result he can try, ask if the direction is right. Later notes of the same silent
   * stretch come `repeatMinutes` apart (0: none). For `awayHours` after a message that says he is away
   * the note asks for an interim result and a hand-over instead of waiting for him.
   */
  checkpoint: { enabled: boolean; afterMinutes: number; afterSpawns: number; repeatMinutes: number; spawnQuietMinutes: number; awayHours: number };
  /**
   * Owner rules for subagents (lib/ownerrules.ts): up to `maxLines` sentences (`maxChars` in all) of
   * the owner's messages that hold "только", "не нужно", "нельзя", "never", "only" or "do not", added
   * to the prompt of every subagent the main chat starts; only from his last `maxMessages` messages and
   * last `maxAgeHours` (0: that limit is off).
   */
  ownerRules: { enabled: boolean; maxLines: number; maxChars: number; maxAgeHours: number; maxMessages: number };
  /**
   * Loop guard (lib/loopguard.ts): the same call again and again, or a test run repeated with no
   * edit between, gets a `<loop-note>` appended to its result; `escalate` also raises that loop's
   * effort one level, as failed calls do.
   */
  loops: { enabled: boolean; escalate: boolean; repeatAt: number; testsAt: number; window: number; cycleAt: number; cooldown: number };
  /**
   * Lint after edit (scripts/edit-lint.ts, a PostToolUse command hook in the user's settings): a
   * fast check of the edited file, its errors added to the edit's result. The script reads this
   * setting with `pathOverrides`, so it is on or off per folder like the rest.
   */
  editLint: { enabled: boolean; timeoutMs: number; maxLines: number };
  /**
   * Context the mod adds to a prompt (memory notes, the corporation's brief, notes): each addition is
   * measured in the ledger (`inject`), and above `maxChars` (0 = no cap) the lowest-priority parts are cut.
   */
  inject: { maxChars: number };
  /**
   * Benchmark baseline: MCP servers hidden from chats in this folder (tools, instructions), even with
   * the mod off (`enabled: false`), so a control arm runs without the corporation. Empty by default.
   */
  bench: { hideServers: string[] };
};

export type AgentRecord = {
  /** kebab-case, unique; registered as `jev-governor:<name>`. */
  name: string;
  /** When to use it: one line. */
  description: string;
  /** Concise English system prompt (role, approach, output). */
  prompt: string;
  /** Allowed tools; absent = everything the parent has. */
  tools?: string[];
  /** Skill names composed into the prompt. */
  skills: string[];
  /** Pin a tier, or let the router decide. */
  tier: Tier | 'auto';
  /** Pin an effort, or let the router decide. */
  effort: Effort | 'auto';
  enabled: boolean;
  origin: 'auto' | 'manual';
  /** Spawns it ran (since 0.3.2), and the last one. */
  uses?: number;
  lastUsedAt?: string;
  /** Turned off by an older mod's size cap (`enabled` false); a draft that reuses it turns it back on. */
  retiredAt?: string;
  /** Folded into this specialist as a near-copy of it (`enabled` false): a spawn that picks or redrafts it gets that one. */
  mergedInto?: string;
  createdAt: string;
  updatedAt: string;
};

export type SkillRecord = {
  name: string;
  description: string;
  /** Concrete reusable know-how (commands, conventions, pitfalls). */
  body: string;
  origin: 'auto' | 'manual';
  /** Folded into this skill as a near-copy of it: agents list that one instead. */
  mergedInto?: string;
  createdAt: string;
  updatedAt: string;
};

/** A request from the UI for the mod to fold near-copy specialists together (merge.json). */
export type MergeRequest = {
  status: 'pending' | 'working' | 'done' | 'error';
  /** What was folded: each kept specialist with the ones merged into it, and skills likewise. */
  result?: { agents: { keep: string; merged: string[] }[]; skills: { keep: string; merged: string[] }[] };
  error?: string;
  createdAt: string;
  updatedAt: string;
};

/** A request from the UI for the mod to draft an agent with Claude. */
export type DraftRecord = {
  id: string;
  status: 'pending' | 'working' | 'done' | 'error';
  request: { description: string };
  result?: { agent: AgentRecord; skills: SkillRecord[] };
  error?: string;
  createdAt: string;
  updatedAt: string;
};

export type LedgerKind =
  | 'turn'
  | 'subagent'
  | 'usage'
  | 'compact'
  | 'agent-created'
  | 'trim'
  | 'output-read'
  | 'command'
  | 'handoff'
  | 'hint'
  | 'redacted'
  | 'rerun-after-prune'
  | 'override'
  | 'light-up'
  | 'chat'
  | 'window'
  | 'memory'
  | 'tools'
  | 'mcp'
  | 'brief'
  | 'mod-call'
  | 'agent-limit'
  | 'fable-nudge'
  | 'parallel-note'
  | 'loop'
  | 'inject'
  | 'critic'
  | 'error';

/** One line of ledger/<YYYY-MM-DD>/<session>.jsonl. */
export type LedgerEntry = {
  ts: string;
  session: string;
  kind: LedgerKind;
  /** The mod version that wrote it (since 0.3.2). */
  v?: string;
  /**
   * `usage`, `turn`, `subagent`, `mod-call`: the Corpags request it belongs to (0.3.32): the session's
   * last consult, or for a subagent's entry the one current at its spawn. Absent when there was none.
   */
  req?: string;
  scope?: 'main' | 'subagent';
  agentId?: string;
  project?: string;
  /** `tools`: the tools this process put behind ToolSearch and their descriptions' characters. */
  tools?: { deferred: string[]; chars: number };
  /** `mcp`: the configured MCP servers held back at the chat's start, the ones let through, one connected on demand. */
  mcp?: { held: string[]; passed: string[]; connected?: string };
  /** First characters of the prompt or task. */
  text?: string;
  model?: string;
  prevModel?: string;
  effort?: Effort;
  switched?: boolean;
  /** `turn`: tokens the mod's own model switch on a warm cache rewrote (the context then). */
  rewrite?: number;
  /** `usage`: a turn the mod did not route (excluded project, no key, a /jevg fresh brief). */
  unrouted?: boolean;
  pStrong?: number;
  effortScore?: number;
  risky?: number;
  continuation?: number;
  pressure?: number;
  reasons?: string[];
  /** `subagent`: the effort was above `router.subagentMaxEffort`: lowered (`capped`) or, in the A/B, left as chosen (`control`). */
  effortCap?: { group: 'capped' | 'control'; from: Effort; to: Effort };
  /** `subagent`: the task qualified for the light model; `lightApplied` says whether it ran there. */
  light?: boolean;
  lightApplied?: boolean;
  /**
   * `subagent` / `brief`: how the task's brief was judged (Jev's P(complete) and P(too big), expected
   * tool calls, the likely role) and what the role would choose or chose; `denied` on a `brief` entry
   * the parent was refused (once per task); `scopeNote` says the worker got the scope note.
   */
  brief?: {
    mode: 'shadow' | 'on';
    complete?: number;
    tooBig?: number;
    steps?: number;
    role?: string;
    roleP?: number;
    roleMode?: 'shadow' | 'on';
    roleWould?: 'none' | 'strong' | 'standard' | 'light';
    verdict?: 'ok' | 'weak' | 'big';
    denied?: boolean;
    scopeNote?: boolean;
  };
  agent?: string;
  subagentType?: string;
  created?: boolean;
  /** `agent-created`: not a new specialist but one turned off (`retired`) or folded into `mergedInto` (`merged`). */
  change?: 'retired' | 'merged';
  mergedInto?: string;
  usage?: {
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    /** The part of the above from requests whose prompt was over 100K tokens (Haiku 5.5's long rate card); absent when none was. */
    long?: { input: number; output: number; cacheRead: number; cacheWrite: number; steps: number };
  };
  /**
   * `mod-call`: one model call the mod made itself and what it cost in tokens: a specialist draft
   * or merge, autosave of facts and its check, command descriptions, a handoff brief (a fork of
   * the main chat).
   */
  call?: {
    purpose: 'draft' | 'merge' | 'autosave' | 'autosave-check' | 'describe' | 'handoff';
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  /** `usage`: summed from the turn's steps (0.3.4 on), or the turn's own figure, which starts over at a compaction inside the turn. */
  usageFrom?: 'steps' | 'turn';
  /** `output-read`: whose saved text was read (archiveOf). */
  archive?: 'pruned' | 'folded' | 'trim' | 'tool-results' | 'other';
  jevCost?: number;
  jevMs?: number;
  /**
   * `window`: Claude Code's auto-compaction window at session start. `tokens` is what the
   * engine measures against (`rawMaxTokens`), `source` how it was settled (`env` when the
   * variable is set), `by` who set the variable.
   */
  autoWindow?: { tokens?: number; source?: string; by: 'mod' | 'user' | 'none'; wanted?: number };
  compaction?: {
    /** Image token estimates are included in both sizes at 3.5 character equivalents per token. */
    images?: { before: { count: number; tokens: number }; after: { count: number; tokens: number } };
    charsBefore: number;
    charsAfter: number;
    ratio: number;
    fallback?: string;
    requests: number;
    /**
     * Why it ran: Claude Code's own trigger, the size threshold, the return after the cache expired,
     * or Claude Code's trigger at the smaller window the mod set (`compaction.autoWindowTokens`).
     */
    reason?: 'engine' | 'threshold' | 'return' | 'window';
    /** Pruned calls saved to files (outputs/<session>/pruned/). */
    archived?: number;
    /** Calls put back because Jev would have removed more than `maxPruneRatio`. */
    restored?: number;
    /** The owner's words kept whole: poll calls (AskUserQuestion, never asked about) and mid-turn messages carried into the text. */
    owner?: { polls: number; carried: number };
    /** Old dialog messages folded (Jev asked about `candidates`; `chars` folded away; outputs/<session>/folded/). */
    folded?: {
      candidates: number;
      folded: number;
      chars: number;
      requests: number;
      byKind: Record<string, number>;
      /** Every candidate as `kind:keep:chars:turnsAgo` (keep = Jev's probability it must stay, 2 decimals): what keepAt is tuned on. */
      keeps?: string[];
    };
    /** How our own compaction was started: `$.session.compact` or the `/compact` command (the desktop app). */
    via?: 'api' | 'command';
    /** Claude Code's trigger; `precompute` installs nothing (computed ahead for the compaction that comes). */
    trigger?: 'manual' | 'auto' | 'plugin' | 'precompute';
  };
  /**
   * `handoff`: a capsule made (`create`), attached in a new chat (`attach`), this chat cleared
   * for it (`/jevg fresh`), or a `/jevg fresh` stopped before the clear (`cancel`, `tokens` 0).
   */
  /**
   * `memory`: a call to the memory server (`for`: the first prompt, a handoff, the model's own
   * call refused, the server started). On a `subagent` entry: the recall its prompt got.
   */
  /** A main turn: where its prompt came from (the engine's PromptOrigin kind: composer, sdk, coordinator, ...). */
  origin?: string;
  memory?: {
    action: 'recall' | 'save' | 'start' | 'refuse' | 'extract' | 'note' | 'corp';
    /** Recall: notes added by layer, and the related projects read. Extract: where the facts went. */
    personal?: number;
    project?: number;
    sessions?: number;
    related?: number;
    relatedProjects?: string[];
    /** The project memory the action used. */
    memory?: string;
    /** Recall for a prompt: where the prompt came from (the engine's PromptOrigin kind: composer, sdk, coordinator, ...). */
    origin?: string;
    for?: 'prompt' | 'subagent' | 'handoff' | 'model' | 'turns' | 'idle' | 'manual' | 'commit' | 'compact';
    ok: boolean;
    /** Facts added to the prompt (recall) or saved (extract). */
    facts?: number;
    /** Extract: facts the model offered; the filter or the server's duplicate check dropped the rest. */
    offered?: number;
    /** Extract: dialog turns read. */
    turns?: number;
    /** Characters added to the prompt (recall) or sent (save). */
    chars?: number;
    ms?: number;
    error?: string;
    /** `corp`: the Corpags request the consult opened (its `requestId`), when it answered (0.3.32). */
    requestId?: string;
    /**
     * `corp`, one row per owner turn once the chat has had its first task (0.3.39): whether the
     * corporations were asked on this turn (`consulted`) and why: `first`, `new-task`, or
     * `skipped:<reason>` (`off`, `not-owner`, `notification`, `subagent`, `light`, `not-task`,
     * `same-task`, `rate`, `cap`). `detail`: what decided it (`pause 5h`, `topic 0.08`).
     * `given`: fact ids sent as already in the chat; `dropped`: owner rules cut from the brief
     * because the chat already has them (named by id in one line instead).
     */
    consulted?: boolean;
    /** A consult's reply kind and its redacted degradation reason, if any. */
    status?: string;
    degraded?: string;
    why?: string;
    detail?: string;
    given?: number;
    dropped?: number;
    /** Extract: area state notes saved; `corp`: files and areas the consult named (0.3.40). */
    areas?: number;
    /** Extract: area edges notes saved. */
    edges?: number;
    /** Entry points of areas an extraction added (`memory.areaEntries`). */
    entries?: number;
    files?: number;
  };
  /**
   * `critic` (lib/critic.ts): what the critic did on an owner prompt (`for: 'prompt'`) or a main-chat
   * call while its gate held (`for: 'call'`). `event`: `fired`, `released`, `held`, `denied` (once per
   * pending period), `ran` (the critic subagent finished), `skipped:<reason>` (`owner`, `routine`,
   * `low-confidence`, `same-task`, `no-jev`); light messages are not logged. `why`: the kind
   * (`new_project`, `big_task`, `pivot`, `asked`) or the reason of a release or hold (`decision`,
   * `discussion`, `low-confidence`, `no-jev`, `poll`). `detail`: Jev's choice and confidence, or the tool refused.
   */
  critic?: { for: 'prompt' | 'call'; event: string; why?: string; detail?: string };
  handoff?: {
    action: 'create' | 'attach' | 'clear' | 'cancel';
    id: string;
    tokens: number;
    /** Context of the original chat when the capsule was made. */
    sourceTokens?: number;
    turns?: number;
    brief?: boolean;
    jev?: boolean;
    path?: string;
    /** Made by `/jevg fresh`: the chat is cleared and the capsule attached to the next prompt. */
    fresh?: boolean;
    /** Made and cleared by auto fresh (no command typed). */
    auto?: boolean;
    /** Auto fresh: Jev's `new_topic` probability that set it off. */
    newTopic?: number;
    /** How the brief was asked (`fork`: over the cached context, nothing added to the chat). */
    briefVia?: 'fork' | 'turn';
  };
  /** `turn`: Jev's probability that the request starts a new task. */
  newTopic?: number;
  /** `turn`: Jev's probability that the request corrects the previous answer (it was wrong or incomplete). */
  correction?: number;
  /** `turn`: decided locally, without Jev (a short follow-up). */
  local?: boolean;
  /** `usage`: effort levels added after failed tool calls in this turn. */
  escalated?: number;
  trim?: {
    tool: string;
    command?: string;
    charsBefore: number;
    charsAfter: number;
    linesBefore: number;
    linesAfter: number;
    outcome: string;
    jevChunks: number;
    path?: string;
    /** Claude Code had already saved the output to a file and left a preview (Bash over ~30k): trimmed from that file. */
    persisted?: boolean;
    /** The full output's size then (charsBefore is the preview that would have entered). */
    fullChars?: number;
    /** `list`: a long listing shortened to its first and last rows; `brief`: a successful test or build cut to its outcome; `log`: an output Jev judged to be a log. */
    kind?: 'list' | 'brief' | 'log' | 'cap';
    /** Characters cut from the middle by the output cap (`trim.outputCapChars`); `kind` is `cap` when nothing else trimmed it. */
    cut?: number;
    /** `log`: Jev's probability that the output is a log, not data. */
    logProb?: number;
    /** Why the output stayed whole although it qualified (the entry is then not applied). */
    skipped?: string;
  };
  error?: string;
  /** `redacted`: secrets replaced in one request to Jev; `agent-limit`: the agents running when the call came. */
  count?: number;
  /** False when the decision was only logged (shadow mode). */
  applied?: boolean;
  /** What would have run without the mod: the request's own model and effort before the rewrite. */
  baseModel?: string;
  baseEffort?: Effort;
  /** `usage`: model requests the turn made (each re-reads the whole context). */
  steps?: number;
  /** `command`: the session's working directory (the project), the normalized command, its subdir, how it ended. */
  cwd?: string;
  command?: string;
  dir?: string;
  success?: boolean;
  /** Rate-limit windows at the time, percent used. */
  rate?: { fiveHour?: number; sevenDay?: number; other?: Record<string, number> };
};

/** One command of a project page (projects/<id>.json, written by the UI server). */
export type ProjectCommandRecord = {
  id: string;
  command: string;
  /** Subdirectory relative to the project root; absent = root. */
  dir?: string;
  group: 'run' | 'build' | 'test' | 'check' | 'db' | 'deploy' | 'other';
  source: 'package.json' | 'Makefile' | 'Cargo.toml' | 'justfile' | 'pyproject' | 'compose' | 'launch.json' | 'docs' | 'claude' | 'manual';
  sourceDetail?: string;
  /** What the source says (comment, script body): shown until a description exists. */
  hint?: string;
  description?: string;
  descriptionLang?: 'ru' | 'en';
  /** `manual` descriptions are never regenerated. */
  descriptionSource?: 'auto' | 'manual';
  pinned?: boolean;
  hidden?: boolean;
  /** Shown in the project's «Избранные команды» section. */
  favorite?: boolean;
  /** The person changed the group of an auto-discovered command; scans keep it. */
  groupEdited?: boolean;
  /** No longer found by a scan (kept while pinned or edited). */
  stale?: boolean;
  /** Runs observed from Claude sessions. */
  uses?: number;
  successes?: number;
  lastUsedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type ProjectRecord = {
  id: string;
  name: string;
  path: string;
  /** Listed under «Избранные» on the projects tab. */
  favorite?: boolean;
  commands: ProjectCommandRecord[];
  scannedAt?: string;
  updatedAt: string;
};

/** describe/<id>.json: the UI asks, an open Claude Code session with the mod answers. */
export type DescribeRequest = {
  id: string;
  status: 'pending' | 'working' | 'done' | 'error';
  lang: 'ru' | 'en';
  project: { id: string; name: string; path: string };
  items: { id: string; command: string; dir?: string; hint?: string; source: string }[];
  results?: Record<string, string>;
  error?: string;
  worker?: string;
  createdAt: string;
  updatedAt: string;
};
