import { CARE_WORDS } from './care.ts';
import { EFFORTS, type ChatFable, type Effort, type GovernorConfig, type PathOverride } from './types.ts';

export const DEFAULT_CONFIG: GovernorConfig = {
  version: 1,
  enabled: true,
  mode: 'active',
  shadowPaths: [],
  activePaths: [],
  excludeProjects: [],
  pathOverrides: [],
  jev: {
    model: 'jev-latest',
    endpoint: 'https://openrouter.ai/api/v1/systemone',
    keyFile: '~/.claude/jev-governor/openrouter.key',
    timeoutMs: 2500,
    subagentTimeoutMs: 8000,
  },
  models: { standard: 'claude-sonnet-5-6', strong: 'claude-opus-5-6', light: 'claude-haiku-5-5' },
  fable: { enabled: false, advisor: false, model: 'claude-fable-5-2', maxEffort: 'max', helpers: 'routed' },
  router: {
    mainModel: true,
    mainDowngrade: false,
    mainUpgradeRiskyOnly: false,
    mainEffort: true,
    subagents: true,
    respectExplicitModel: true,
    upgradeAt: 0.55,
    forceUpgradeAt: 0.8,
    downgradeAt: 0.65,
    subagentStrongAt: 0.5,
    // Haiku 5.5 (2026-10): 20× cheaper than Sonnet 5.6 under a 100K prompt, 4× above, 1M window, effort levels.
    lightSubagents: 'on',
    lightBelow: 0.25,
    lightMaxSteps: 80,
    roles: 'shadow',
    // A comparison first: nobody has measured what `high` instead of `xhigh` costs a worker's result.
    subagentEffortCap: 'ab',
    subagentMaxEffort: 'high',
    roleAt: 0.5,
    roleBriefOk: 0.5,
    rolePStrongMax: 0.9,
    cheapSwitchTokens: 30_000,
    expectedTurns: 4,
    settleTurns: 3,
    standardMaxContextTokens: 180_000,
    cacheTtlMinutes: 60,
    minEffort: 'medium',
    maxEffort: 'max',
    defaultEffort: 'medium',
    baseEffort: 'medium',
    careCorrectionAt: 0.6,
    careWords: CARE_WORDS,
    careMinEffort: 'high',
    taskTurns: true,
    taskMinChars: 400,
    taskMinRequirements: 2,
    taskMinEffort: 'high',
    taskHoldTurns: 10,
    warmUpgradeAt: 0.7,
    fallbackEffort: 'high',
    fallbackReadOnlyStandard: true,
    effortConfidenceAt: 0.5,
    escalateAfterErrors: 2,
    errorWindow: 6,
    riskyAt: 0.7,
    continuationAt: 0.6,
    budgetAware: true,
  },
  agents: {
    enabled: true,
    autoCreate: true,
    remapFrom: ['general-purpose'],
    matchAt: 0.6,
    exposeToModel: false,
    draftModel: 'claude-sonnet-5-6',
    draftTimeoutMs: 30_000,
    autoMergeHours: 24,
    waitHint: true,
    scopeNote: true,
    setup: true,
    fileLines: 300,
    delegationGuide: true,
    brief: 'shadow',
    briefWeakAt: 0.35,
    // 0.95, not 0.6: over 20 October – 19 November, 88% of the tasks at or above it ran past 150 steps
    // (22 of 25); at 0.6 only 35% did (108 of 311), and a refusal there would mostly be wrong.
    tooBigAt: 0.95,
    bigSteps: 150,
    // 22% of subagents ran past 200 tool calls (9–23 November), against ~100 the guide asks for.
    splitAt: 150,
    // Three times splitAt: the second split note has had its chance by then.
    hardStopAt: 450,
    soloEditsAt: 20,
    // The owner wants a run above 6 agents agreed in the plan, and never more than 30 at once.
    warnAt: 6,
    max: 30,
  },
  compaction: {
    enabled: true,
    compactAtTokens: 200_000,
    compactAtPercent: 0,
    recompactAfterTokens: 60_000,
    thresholdMinReduction: 0.4,
    minReductionRatio: 0.25,
    keepThreshold: 0.5,
    preserveRecentMessages: 6,
    evidenceChars: 24_000,
    truncateHeadChars: 300,
    maxStateTokens: 25_000,
    maxRequestTokens: 30_000,
    onReturn: false,
    onReturnMinTokens: 60_000,
    onReturnMinReduction: 0.15,
    archive: true,
    maxPruneRatio: 0.8,
    resultPreviewChars: 150,
    autoWindowTokens: 250_000,
    fold: true,
    foldKeepTurns: 2,
  },
  handoff: {
    enabled: true,
    maxTokens: 14_000,
    brief: 'auto',
    briefVia: 'fork',
    briefWords: 350,
    useJev: true,
    suggestAtTokens: 150_000,
    suggestAt: 0.8,
    // Off: nobody asked for it (and compaction after a pause is off by default, compaction.onReturn); on 2026-10-06 none of the hints was taken.
    suggestColdAtTokens: 0,
    // On: the owner asked for it (2026-11-23). Only after a pause (cache cold), so the clear costs nothing.
    autoFresh: true,
    autoFreshAtTokens: 150_000,
    autoFreshAt: 0.85,
    keepDays: 30,
  },
  trim: {
    enabled: true,
    minChars: 6_000,
    hugeChars: 40_000,
    listChars: 6_000,
    briefChars: 2_000,
    logs: 'shadow',
    logChars: 3_000,
    // Measured 2026-10-07: 29 real script/report outputs ≤ 0.29, realistic logs (push, deploy, compose, dev server) 0.55–0.73.
    logAt: 0.5,
    headLines: 30,
    tailLines: 100,
    contextLines: 3,
    maxChars: 16_000,
    useJev: true,
    jevKeepAt: 0.35,
    keepDays: 7,
    maxStorageMb: 200,
    // 2026-12-03: one 1.6 MB Bash result entered a chat (810k tokens, then a compaction).
    outputCapChars: 60_000,
  },
  projects: {
    enabled: true,
    descriptionLanguage: 'en',
    learnFromClaude: true,
    minSuccesses: 2,
    describeWithClaude: true,
    showWorktrees: false,
  },
  memory: {
    // On by default: with no memory service to be found (no key, nobody answering) nothing is
    // used and nothing is asked of the model, and the day the service is there it works.
    enabled: true,
    url: '',
    keyFile: '~/.config/mnema-mcp/config.toml',
    personal: '',
    server: 'mnema-memory',
    autoStart: true,
    startCommand: '',
    recallOnStart: true,
    recallForSubagents: true,
    subagentMinChars: 200,
    saveOnHandoff: true,
    autoSave: true,
    autoSaveModel: 'claude-haiku-5-5',
    autoSaveCheck: 'jev',
    autoSaveKeepAt: 0.6,
    autoSaveCheckModel: 'claude-haiku-5-5',
    sessionNotes: true,
    areaCards: true,
    // Off by default: in the measured run (10 sessions, 2026-12-08) the entry points did not shorten the
    // reading before the first edit and the sessions cost more; see "Entry points" in docs/ARCHITECTURE.md.
    areaEntries: false,
    maxPersonal: 6,
    related: true,
    relatedMax: 2,
    relatedAt: 0.6,
    autoSaveEveryTurns: 6,
    autoSaveIdleMinutes: 3,
    autoSaveMaxFacts: 3,
    modelTools: true,
    modelRecall: false,
    maxChars: 3_000,
    maxFacts: 14,
    // Several reads go out at once (the person's memory, the project's, its older ids, related projects); the slowest seen took 3 s.
    timeoutMs: 4_000,
  },
  tools: {
    deferIdle: true,
    // Measured over 97 chats (2026-10-01..10): each called at most a few times, each long.
    deferAlso: [
      'Artifact',
      'Workflow',
      'ReportFindings',
      'ScheduleWakeup',
      'SearchPlugins',
      'SuggestPluginInstall',
      'SuggestSkills',
      'mcp__Claude_Code_iOS_Simulator__*',
      'mcp__visualize__*',
      'mcp__ccd_session__spawn_task',
      'mcp__ccd_session__dismiss_task',
      'mcp__ccd_session__read_widget_context',
    ],
    keep: [],
    idleDays: 14,
    minChars: 800,
    mcpOnDemand: true,
    // The memory, the process manager and the corporations serve every task; the host app's own
    // servers are listed too in case it raises them as configured ones.
    // mcp-recipes runs tested chains of calls on the other servers, so it stays in every chat too.
    mcpPinned: ['mnema-memory', 'my-simple-shell', 'corpags', 'mcp-recipes', 'ccd_*', 'Claude_Browser', 'terminal', 'scheduled-tasks', 'mcp-registry', 'visualize'],
    mcpNotes: {},
    mcpRecipes: '~/Documents/mcp-recipes/servers/catalog.json',
  },
  ui: { port: 4777, language: 'auto', showStatus: true, nodePath: 'node', terminal: 'Terminal' },
  corp: { enabled: false, url: 'http://127.0.0.1:8784', depth: 'light', timeoutMs: 20_000, maxChars: 12_000, laterTasks: true, gapMinutes: 120, minTurns: 6, maxPerSession: 8, spend: true },
  codex: { enabled: false },
  contractors: { pipeline: false, executors: 'providers', noteAtEdits: 3, ladder: false, recheckAfterCoders: 2 },
  claimCheck: { enabled: true },
  claimVerify: { enabled: true },
  discipline: { requirements: true, pendingRun: true },
  critic: { enabled: true, at: 0.6, gate: true, model: 'opus' },
  verification: { enabled: false, standard: 'lean-verification' },
  checkpoint: { enabled: true, afterMinutes: 60, afterSpawns: 20, repeatMinutes: 180, spawnQuietMinutes: 15, awayHours: 12 },
  ownerRules: { enabled: true, maxLines: 5, maxChars: 600, maxAgeHours: 6, maxMessages: 8 },
  loops: { enabled: true, escalate: true, repeatAt: 3, testsAt: 2, window: 8, cycleAt: 4, cooldown: 5 },
  editLint: { enabled: true, timeoutMs: 15_000, maxLines: 20 },
  inject: { maxChars: 0 },
  bench: { hideServers: [] },
};

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

function effort(value: unknown, fallback: Effort): Effort {
  return typeof value === 'string' && (EFFORTS as readonly string[]).includes(value)
    ? (value as Effort)
    : fallback;
}

function strings(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
    ? (value as string[])
    : fallback;
}

/**
 * Merges a stored (possibly partial or hand-edited) config over the defaults,
 * clamping every number to a sane range; unknown keys are dropped.
 */
function overrides(value: unknown): PathOverride[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isObject(item) || typeof item.path !== 'string' || !item.path.trim() || !isObject(item.set)) return [];
    return [{ path: item.path.trim(), set: item.set }];
  });
}

function merge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out = { ...base };
  for (const [key, value] of Object.entries(over)) {
    if (key === 'pathOverrides') continue;
    const had = out[key];
    out[key] = isObject(value) && isObject(had) ? merge(had, value) : value;
  }
  return out;
}

/** The file's settings with the `pathOverrides` that apply to a session in `cwd` merged over them, in file order. */
export function withPathOverrides(raw: unknown, cwd: string, home: string): unknown {
  if (!isObject(raw) || cwd === '') return raw;
  return overrides(raw.pathOverrides)
    .filter((o) => under(o.path, cwd, home))
    .reduce<Record<string, unknown>>((acc, o) => merge(acc, o.set), raw);
}

export function resolveConfig(raw: unknown): GovernorConfig {
  const d = DEFAULT_CONFIG;
  const c = isObject(raw) ? raw : {};
  const jev = isObject(c.jev) ? c.jev : {};
  const models = isObject(c.models) ? c.models : {};
  const fable = isObject(c.fable) ? c.fable : {};
  const r =isObject(c.router) ? c.router : {};
  const a = isObject(c.agents) ? c.agents : {};
  const k = isObject(c.compaction) ? c.compaction : {};
  const t = isObject(c.trim) ? c.trim : {};
  const h = isObject(c.handoff) ? c.handoff : {};
  const ui = isObject(c.ui) ? c.ui : {};
  const pr = isObject(c.projects) ? c.projects : {};
  const me = isObject(c.memory) ? c.memory : {};
  const tl = isObject(c.tools) ? c.tools : {};
  const codex = isObject(c.codex) ? c.codex : {};
  const ct = isObject(c.contractors) ? c.contractors : {};
  const cc = isObject(c.claimCheck) ? c.claimCheck : {};
  const cv = isObject(c.claimVerify) ? c.claimVerify : {};
  const dc = isObject(c.discipline) ? c.discipline : {};
  const cr = isObject(c.critic) ? c.critic : {};
  const vf = isObject(c.verification) ? c.verification : {};
  const cp =isObject(c.checkpoint) ? c.checkpoint : {};
  const orl = isObject(c.ownerRules) ? c.ownerRules : {};
  const corp = isObject(c.corp) ? c.corp : {};
  const lp = isObject(c.loops) ? c.loops : {};
  const el = isObject(c.editLint) ? c.editLint : {};
  const inj = isObject(c.inject) ? c.inject : {};
  const bench = isObject(c.bench) ? c.bench : {};
  const minEffort = effort(r.minEffort, d.router.minEffort);
  let maxEffort = effort(r.maxEffort, d.router.maxEffort);
  if (EFFORTS.indexOf(maxEffort) < EFFORTS.indexOf(minEffort)) maxEffort = minEffort;
  return {
    version: 1,
    enabled: bool(c.enabled, d.enabled),
    mode: c.mode === 'shadow' ? 'shadow' : 'active',
    shadowPaths: strings(c.shadowPaths, d.shadowPaths).map((p) => p.trim()).filter(Boolean),
    activePaths: strings(c.activePaths, d.activePaths).map((p) => p.trim()).filter(Boolean),
    excludeProjects: strings(c.excludeProjects, d.excludeProjects).map((p) => p.trim()).filter(Boolean),
    pathOverrides: overrides(c.pathOverrides),
    jev: {
      model: str(jev.model, d.jev.model),
      endpoint: str(jev.endpoint, d.jev.endpoint),
      keyFile: str(jev.keyFile, d.jev.keyFile),
      timeoutMs: num(jev.timeoutMs, d.jev.timeoutMs, 300, 20_000),
      subagentTimeoutMs: num(jev.subagentTimeoutMs, d.jev.subagentTimeoutMs, 300, 60_000),
    },
    models: {
      standard: str(models.standard, d.models.standard),
      strong: str(models.strong, d.models.strong),
      // Haiku 4.5 named in an older config: Haiku 5.5 replaces it (cheaper, effort levels, 1M window).
      light: /haiku-4|3(-5)?-haiku/i.test(str(models.light, d.models.light)) ? d.models.light : str(models.light, d.models.light),
    },
    fable: { enabled: bool(fable.enabled, d.fable.enabled), advisor: bool(fable.advisor, d.fable.advisor), model: str(fable.model, d.fable.model), maxEffort: effort(fable.maxEffort, d.fable.maxEffort), helpers: fable.helpers === 'fable' || fable.helpers === 'routed' ? fable.helpers : d.fable.helpers },
    router: {
      mainModel: bool(r.mainModel, d.router.mainModel),
      mainDowngrade: bool(r.mainDowngrade, d.router.mainDowngrade),
      mainUpgradeRiskyOnly: bool(r.mainUpgradeRiskyOnly, d.router.mainUpgradeRiskyOnly),
      mainEffort: bool(r.mainEffort, d.router.mainEffort),
      subagents: bool(r.subagents, d.router.subagents),
      respectExplicitModel: bool(r.respectExplicitModel, d.router.respectExplicitModel),
      upgradeAt: num(r.upgradeAt, d.router.upgradeAt, 0, 1),
      forceUpgradeAt: num(r.forceUpgradeAt, d.router.forceUpgradeAt, 0, 1),
      downgradeAt: num(r.downgradeAt, d.router.downgradeAt, 0, 1),
      subagentStrongAt: num(r.subagentStrongAt, d.router.subagentStrongAt, 0, 1),
      lightSubagents: r.lightSubagents === 'shadow' || r.lightSubagents === 'off' || r.lightSubagents === 'on' ? r.lightSubagents : d.router.lightSubagents,
      lightBelow: num(r.lightBelow, d.router.lightBelow, 0, 1),
      lightMaxSteps: num(r.lightMaxSteps, d.router.lightMaxSteps, 1, 500),
      roles: r.roles === 'shadow' || r.roles === 'off' || r.roles === 'on' ? r.roles : d.router.roles,
      subagentEffortCap: r.subagentEffortCap === 'off' || r.subagentEffortCap === 'ab' || r.subagentEffortCap === 'on' ? r.subagentEffortCap : d.router.subagentEffortCap,
      subagentMaxEffort: effort(r.subagentMaxEffort, d.router.subagentMaxEffort),
      roleAt: num(r.roleAt, d.router.roleAt, 0, 1),
      roleBriefOk: num(r.roleBriefOk, d.router.roleBriefOk, 0, 1),
      rolePStrongMax: num(r.rolePStrongMax, d.router.rolePStrongMax, 0, 1),
      cheapSwitchTokens: num(r.cheapSwitchTokens, d.router.cheapSwitchTokens, 0, 2_000_000),
      expectedTurns: num(r.expectedTurns, d.router.expectedTurns, 1, 100),
      settleTurns: num(r.settleTurns, d.router.settleTurns, 0, 50),
      standardMaxContextTokens: num(
        r.standardMaxContextTokens,
        d.router.standardMaxContextTokens,
        10_000,
        2_000_000,
      ),
      cacheTtlMinutes: num(r.cacheTtlMinutes, d.router.cacheTtlMinutes, 1, 24 * 60),
      minEffort,
      maxEffort,
      defaultEffort: effort(r.defaultEffort, d.router.defaultEffort),
      baseEffort: effort(r.baseEffort, d.router.baseEffort),
      careCorrectionAt: num(r.careCorrectionAt, d.router.careCorrectionAt, 0, 1),
      careWords: strings(r.careWords, d.router.careWords),
      careMinEffort: effort(r.careMinEffort, d.router.careMinEffort),
      taskTurns: bool(r.taskTurns, d.router.taskTurns),
      taskMinChars: Math.round(num(r.taskMinChars, d.router.taskMinChars, 50, 100_000)),
      taskMinRequirements: Math.round(num(r.taskMinRequirements, d.router.taskMinRequirements, 1, 50)),
      taskMinEffort: effort(r.taskMinEffort, d.router.taskMinEffort),
      taskHoldTurns: Math.round(num(r.taskHoldTurns, d.router.taskHoldTurns, 0, 200)),
      warmUpgradeAt: num(r.warmUpgradeAt, d.router.warmUpgradeAt, 0, 1),
      fallbackEffort: effort(r.fallbackEffort, d.router.fallbackEffort),
      fallbackReadOnlyStandard: bool(r.fallbackReadOnlyStandard, d.router.fallbackReadOnlyStandard),
      effortConfidenceAt: num(r.effortConfidenceAt, d.router.effortConfidenceAt, 0, 1),
      escalateAfterErrors: num(r.escalateAfterErrors, d.router.escalateAfterErrors, 0, 20),
      errorWindow: Math.round(num(r.errorWindow, d.router.errorWindow, 0, 100)),
      riskyAt: num(r.riskyAt, d.router.riskyAt, 0, 1),
      continuationAt: num(r.continuationAt, d.router.continuationAt, 0, 1),
      budgetAware: bool(r.budgetAware, d.router.budgetAware),
    },
    agents: {
      enabled: bool(a.enabled, d.agents.enabled),
      autoCreate: bool(a.autoCreate, d.agents.autoCreate),
      remapFrom: strings(a.remapFrom, d.agents.remapFrom),
      matchAt: num(a.matchAt, d.agents.matchAt, 0, 1),
      exposeToModel: bool(a.exposeToModel, d.agents.exposeToModel),
      draftModel: str(a.draftModel, d.agents.draftModel),
      draftTimeoutMs: num(a.draftTimeoutMs, d.agents.draftTimeoutMs, 5_000, 120_000),
      autoMergeHours: num(a.autoMergeHours, d.agents.autoMergeHours, 0, 24 * 30),
      waitHint: bool(a.waitHint, d.agents.waitHint),
      scopeNote: bool(a.scopeNote, d.agents.scopeNote),
      setup: bool(a.setup, d.agents.setup),
      fileLines: num(a.fileLines, d.agents.fileLines, 50, 2000),
      delegationGuide: bool(a.delegationGuide, d.agents.delegationGuide),
      brief: a.brief === 'shadow' || a.brief === 'off' || a.brief === 'on' ? a.brief : d.agents.brief,
      briefWeakAt: num(a.briefWeakAt, d.agents.briefWeakAt, 0, 1),
      tooBigAt: num(a.tooBigAt, d.agents.tooBigAt, 0, 1),
      bigSteps: num(a.bigSteps, d.agents.bigSteps, 10, 2000),
      splitAt: num(a.splitAt, d.agents.splitAt, 0, 5000),
      hardStopAt: Math.round(num(a.hardStopAt, d.agents.hardStopAt, 0, 20_000)),
      soloEditsAt: num(a.soloEditsAt, d.agents.soloEditsAt, 0, 1000),
      warnAt: num(a.warnAt, d.agents.warnAt, 0, 1000),
      max: num(a.max, d.agents.max, 0, 1000),
    },
    compaction: {
      enabled: bool(k.enabled, d.compaction.enabled),
      compactAtTokens: num(k.compactAtTokens, d.compaction.compactAtTokens, 0, 2_000_000),
      compactAtPercent: num(k.compactAtPercent, d.compaction.compactAtPercent, 0, 95),
      recompactAfterTokens: num(k.recompactAfterTokens, d.compaction.recompactAfterTokens, 0, 2_000_000),
      thresholdMinReduction: num(k.thresholdMinReduction, d.compaction.thresholdMinReduction, 0, 1),
      minReductionRatio: num(k.minReductionRatio, d.compaction.minReductionRatio, 0, 1),
      keepThreshold: num(k.keepThreshold, d.compaction.keepThreshold, 0, 1),
      evidenceChars: num(k.evidenceChars, d.compaction.evidenceChars, 0, 100_000),
      preserveRecentMessages: num(
        k.preserveRecentMessages,
        d.compaction.preserveRecentMessages,
        0,
        100,
      ),
      truncateHeadChars: num(k.truncateHeadChars, d.compaction.truncateHeadChars, 0, 5_000),
      maxStateTokens: num(k.maxStateTokens, d.compaction.maxStateTokens, 2_000, 30_000),
      maxRequestTokens: num(k.maxRequestTokens, d.compaction.maxRequestTokens, 3_000, 31_000),
      onReturn: bool(k.onReturn, d.compaction.onReturn),
      onReturnMinTokens: num(k.onReturnMinTokens, d.compaction.onReturnMinTokens, 0, 2_000_000),
      onReturnMinReduction: num(k.onReturnMinReduction, d.compaction.onReturnMinReduction, 0, 1),
      archive: bool(k.archive, d.compaction.archive),
      // Below ~0.5 a capped compaction falls under the minimum reductions and is skipped every time.
      maxPruneRatio: num(k.maxPruneRatio, d.compaction.maxPruneRatio, 0.5, 1),
      resultPreviewChars: num(k.resultPreviewChars, d.compaction.resultPreviewChars, 0, 1_000),
      // Under ~100k the engine would compact every few steps.
      autoWindowTokens: Math.round(num(k.autoWindowTokens, d.compaction.autoWindowTokens, 0, 2_000_000)),
      fold: bool(k.fold, d.compaction.fold),
      foldKeepTurns: Math.round(num(k.foldKeepTurns, d.compaction.foldKeepTurns, 1, 50)),
    },
    handoff: {
      enabled: bool(h.enabled, d.handoff.enabled),
      maxTokens: num(h.maxTokens, d.handoff.maxTokens, 2_000, 60_000),
      brief: h.brief === 'always' || h.brief === 'never' ? h.brief : 'auto',
      briefVia: h.briefVia === 'turn' ? 'turn' : 'fork',
      briefWords: num(h.briefWords, d.handoff.briefWords, 100, 1_500),
      useJev: bool(h.useJev, d.handoff.useJev),
      suggestAtTokens: num(h.suggestAtTokens, d.handoff.suggestAtTokens, 0, 2_000_000),
      suggestAt: num(h.suggestAt, d.handoff.suggestAt, 0, 1),
      suggestColdAtTokens: num(h.suggestColdAtTokens, d.handoff.suggestColdAtTokens, 0, 2_000_000),
      autoFresh: bool(h.autoFresh, d.handoff.autoFresh),
      autoFreshAtTokens: num(h.autoFreshAtTokens, d.handoff.autoFreshAtTokens, 20_000, 2_000_000),
      autoFreshAt: num(h.autoFreshAt, d.handoff.autoFreshAt, 0.5, 1),
      keepDays: num(h.keepDays, d.handoff.keepDays, 1, 365),
    },
    trim: {
      enabled: bool(t.enabled, d.trim.enabled),
      minChars: num(t.minChars, d.trim.minChars, 1_000, 1_000_000),
      hugeChars: num(t.hugeChars, d.trim.hugeChars, 5_000, 4_000_000),
      listChars: t.listChars === 0 ? 0 : num(t.listChars, d.trim.listChars, 1_000, 1_000_000),
      briefChars: t.briefChars === 0 ? 0 : num(t.briefChars, d.trim.briefChars, 1_000, 1_000_000),
      logs: t.logs === 'off' || t.logs === 'shadow' || t.logs === 'on' ? t.logs : d.trim.logs,
      logChars: num(t.logChars, d.trim.logChars, 1_000, 1_000_000),
      logAt: num(t.logAt, d.trim.logAt, 0.5, 1),
      headLines: num(t.headLines, d.trim.headLines, 0, 1_000),
      tailLines: num(t.tailLines, d.trim.tailLines, 0, 2_000),
      contextLines: num(t.contextLines, d.trim.contextLines, 0, 50),
      maxChars: num(t.maxChars, d.trim.maxChars, 2_000, 200_000),
      useJev: bool(t.useJev, d.trim.useJev),
      jevKeepAt: num(t.jevKeepAt, d.trim.jevKeepAt, 0, 1),
      keepDays: num(t.keepDays, d.trim.keepDays, 1, 90),
      maxStorageMb: num(t.maxStorageMb, d.trim.maxStorageMb, 10, 10_000),
      outputCapChars: t.outputCapChars === 0 ? 0 : num(t.outputCapChars, d.trim.outputCapChars, 10_000, 4_000_000),
    },
    projects: {
      enabled: bool(pr.enabled, d.projects.enabled),
      descriptionLanguage: pr.descriptionLanguage === 'ru' ? 'ru' : 'en',
      learnFromClaude: bool(pr.learnFromClaude, d.projects.learnFromClaude),
      minSuccesses: num(pr.minSuccesses, d.projects.minSuccesses, 1, 50),
      describeWithClaude: bool(pr.describeWithClaude, d.projects.describeWithClaude),
      showWorktrees: bool(pr.showWorktrees, d.projects.showWorktrees),
    },
    memory: {
      enabled: bool(me.enabled, d.memory.enabled),
      url: typeof me.url === 'string' ? me.url.trim() : d.memory.url,
      keyFile: str(me.keyFile, d.memory.keyFile),
      personal: typeof me.personal === 'string' && /^[A-Za-z0-9_@-][A-Za-z0-9._@-]{0,99}$/.test(me.personal.trim()) ? me.personal.trim() : d.memory.personal,
      server: str(me.server, d.memory.server),
      autoStart: bool(me.autoStart, d.memory.autoStart),
      startCommand: typeof me.startCommand === 'string' ? me.startCommand : d.memory.startCommand,
      recallOnStart: bool(me.recallOnStart, d.memory.recallOnStart),
      recallForSubagents: bool(me.recallForSubagents, d.memory.recallForSubagents),
      subagentMinChars: num(me.subagentMinChars, d.memory.subagentMinChars, 0, 100_000),
      saveOnHandoff: bool(me.saveOnHandoff, d.memory.saveOnHandoff),
      autoSave: bool(me.autoSave, d.memory.autoSave),
      autoSaveModel: str(me.autoSaveModel, d.memory.autoSaveModel),
      autoSaveCheck: me.autoSaveCheck === 'model' ? 'model' : 'jev',
      autoSaveKeepAt: num(me.autoSaveKeepAt, d.memory.autoSaveKeepAt, 0, 1),
      // Sonnet 5.5 was the default until 0.3.16 and the settings page wrote defaults into the file: it is
      // read as "not chosen". The check is Jev's now, and Haiku 5.5 stands in when Jev is away.
      autoSaveCheckModel: me.autoSaveCheckModel === 'claude-sonnet-5-5' ? d.memory.autoSaveCheckModel : str(me.autoSaveCheckModel, d.memory.autoSaveCheckModel),
      sessionNotes: bool(me.sessionNotes, d.memory.sessionNotes),
      areaCards: bool(me.areaCards, d.memory.areaCards),
      areaEntries: bool(me.areaEntries, d.memory.areaEntries),
      maxPersonal: Math.round(num(me.maxPersonal, d.memory.maxPersonal, 0, 20)),
      related: bool(me.related, d.memory.related),
      relatedMax: Math.round(num(me.relatedMax, d.memory.relatedMax, 0, 6)),
      relatedAt: num(me.relatedAt, d.memory.relatedAt, 0, 1),
      autoSaveEveryTurns: num(me.autoSaveEveryTurns, d.memory.autoSaveEveryTurns, 2, 100),
      autoSaveIdleMinutes: num(me.autoSaveIdleMinutes, d.memory.autoSaveIdleMinutes, 1, 120),
      autoSaveMaxFacts: num(me.autoSaveMaxFacts, d.memory.autoSaveMaxFacts, 1, 10),
      modelTools: bool(me.modelTools, d.memory.modelTools),
      modelRecall: bool(me.modelRecall, d.memory.modelRecall),
      // The earlier defaults (2500 chars, 12 facts, 2.5 s), written into the file by the settings page,
      // are read as "not chosen" too: two layers and several reads at once need the new ones.
      maxChars: me.maxChars === 2_500 ? d.memory.maxChars : num(me.maxChars, d.memory.maxChars, 200, 20_000),
      maxFacts: me.maxFacts === 12 ? d.memory.maxFacts : num(me.maxFacts, d.memory.maxFacts, 1, 50),
      timeoutMs: me.timeoutMs === 2_500 ? d.memory.timeoutMs : num(me.timeoutMs, d.memory.timeoutMs, 200, 30_000),
    },
    tools: {
      deferIdle: bool(tl.deferIdle, d.tools.deferIdle),
      deferAlso: strings(tl.deferAlso, d.tools.deferAlso),
      keep: strings(tl.keep, d.tools.keep),
      idleDays: num(tl.idleDays, d.tools.idleDays, 1, 365),
      minChars: num(tl.minChars, d.tools.minChars, 0, 100_000),
      mcpOnDemand: bool(tl.mcpOnDemand, d.tools.mcpOnDemand),
      mcpPinned: strings(tl.mcpPinned, d.tools.mcpPinned),
      mcpNotes: isObject(tl.mcpNotes)
        ? Object.fromEntries(Object.entries(tl.mcpNotes).filter((kv): kv is [string, string] => typeof kv[1] === 'string' && kv[1].trim() !== ''))
        : d.tools.mcpNotes,
      // An empty string is a choice here (off), unlike `str`.
      mcpRecipes: typeof tl.mcpRecipes === 'string' ? tl.mcpRecipes.trim() : d.tools.mcpRecipes,
    },
    ui: {
      terminal: 'Terminal',
      port: num(ui.port, d.ui.port, 1024, 65_535),
      language: ui.language === 'ru' || ui.language === 'en' ? ui.language : 'auto',
      showStatus: bool(ui.showStatus, d.ui.showStatus),
      nodePath: str(ui.nodePath, d.ui.nodePath),
    },
    corp: {
      enabled: bool(corp.enabled, d.corp.enabled),
      url: typeof corp.url === 'string' && /^https?:\/\/\S+$/.test(corp.url.trim()) ? corp.url.trim().replace(/\/+$/, '') : d.corp.url,
      depth: corp.depth === 'deep' ? 'deep' : 'light',
      timeoutMs: num(corp.timeoutMs, d.corp.timeoutMs, 500, 300_000),
      maxChars: num(corp.maxChars, d.corp.maxChars, 500, 60_000),
      laterTasks: bool(corp.laterTasks, d.corp.laterTasks),
      gapMinutes: num(corp.gapMinutes, d.corp.gapMinutes, 1, 100_000),
      minTurns: Math.round(num(corp.minTurns, d.corp.minTurns, 0, 1_000)),
      maxPerSession: Math.round(num(corp.maxPerSession, d.corp.maxPerSession, 1, 1_000)),
      spend: bool(corp.spend, d.corp.spend),
    },
    codex: { enabled: bool(codex.enabled, d.codex.enabled) },
    contractors: {
      pipeline: bool(ct.pipeline, d.contractors.pipeline),
      executors: ct.executors === 'claude' || ct.executors === 'providers' ? ct.executors : d.contractors.executors,
      noteAtEdits: Math.round(num(ct.noteAtEdits, d.contractors.noteAtEdits, 0, 100)),
      ladder: bool(ct.ladder, d.contractors.ladder),
      recheckAfterCoders: Math.round(num(ct.recheckAfterCoders, d.contractors.recheckAfterCoders, 1, 10)),
    },
    claimCheck: { enabled: bool(cc.enabled, d.claimCheck.enabled) },
    claimVerify: { enabled: bool(cv.enabled, d.claimVerify.enabled) },
    discipline: { requirements: bool(dc.requirements, d.discipline.requirements), pendingRun: bool(dc.pendingRun, d.discipline.pendingRun) },
    critic: {
      enabled: bool(cr.enabled, d.critic.enabled),
      at: num(cr.at, d.critic.at, 0, 1),
      gate: bool(cr.gate, d.critic.gate),
      model: typeof cr.model === 'string' && /^[\w.:[\]-]{1,80}$/.test(cr.model.trim()) ? cr.model.trim() : d.critic.model,
    },
    verification: {
      enabled: bool(vf.enabled, d.verification.enabled),
      standard: typeof vf.standard === 'string' && /^[a-z0-9-]{0,80}$/.test(vf.standard.trim()) ? vf.standard.trim() : d.verification.standard,
    },
    checkpoint: {
      enabled: bool(cp.enabled, d.checkpoint.enabled),
      afterMinutes: Math.round(num(cp.afterMinutes, d.checkpoint.afterMinutes, 0, 1440)),
      afterSpawns: Math.round(num(cp.afterSpawns, d.checkpoint.afterSpawns, 0, 500)),
      repeatMinutes: Math.round(num(cp.repeatMinutes, d.checkpoint.repeatMinutes, 0, 2880)),
      spawnQuietMinutes: Math.round(num(cp.spawnQuietMinutes, d.checkpoint.spawnQuietMinutes, 0, 1440)),
      awayHours: num(cp.awayHours, d.checkpoint.awayHours, 0, 72),
    },
    ownerRules: {
      enabled: bool(orl.enabled, d.ownerRules.enabled),
      maxLines: Math.round(num(orl.maxLines, d.ownerRules.maxLines, 0, 20)),
      maxChars: Math.round(num(orl.maxChars, d.ownerRules.maxChars, 100, 4000)),
      maxAgeHours: num(orl.maxAgeHours, d.ownerRules.maxAgeHours, 0, 168),
      maxMessages: Math.round(num(orl.maxMessages, d.ownerRules.maxMessages, 0, 200)),
    },
    loops: {
      enabled: bool(lp.enabled, d.loops.enabled),
      escalate: bool(lp.escalate, d.loops.escalate),
      repeatAt: Math.round(num(lp.repeatAt, d.loops.repeatAt, 2, 50)),
      testsAt: Math.round(num(lp.testsAt, d.loops.testsAt, 2, 50)),
      window: Math.round(num(lp.window, d.loops.window, 4, 100)),
      cycleAt: Math.round(num(lp.cycleAt, d.loops.cycleAt, 2, 50)),
      cooldown: Math.round(num(lp.cooldown, d.loops.cooldown, 0, 100)),
    },
    editLint: {
      enabled: bool(el.enabled, d.editLint.enabled),
      timeoutMs: num(el.timeoutMs, d.editLint.timeoutMs, 1000, 120_000),
      maxLines: Math.round(num(el.maxLines, d.editLint.maxLines, 1, 200)),
    },
    inject: { maxChars: Math.round(num(inj.maxChars, d.inject.maxChars, 0, 200_000)) },
    bench: { hideServers: strings(bench.hideServers, d.bench.hideServers).map((x) => x.trim()).filter((x) => x !== '') },
  };
}

/**
 * What `/jevg chat <arg>` says about Fable in this chat: `fable` (everything on Fable, the settings'
 * maximum effort), `fable:<effort>` (the same with that maximum), `fable:call` (Fable on call: the
 * advisor agent only), `default` (no Fable at all, as if both settings were off), `auto` (the chat
 * follows the settings again). Undefined for anything else.
 */
export function parseChatFable(arg: string): ChatFable | 'auto' | undefined {
  const a = arg.trim().toLowerCase();
  if (a === 'auto') return 'auto';
  if (a === 'default') return { on: false, advisor: false };
  const m = /^fable(?:\s*[:\s]\s*([a-z]+))?$/.exec(a);
  if (!m) return undefined;
  if (m[1] === undefined) return { on: true };
  if (m[1] === 'call' || m[1] === 'advisor') return { on: false, advisor: true };
  return (EFFORTS as readonly string[]).includes(m[1]) ? { on: true, maxEffort: m[1] as Effort } : undefined;
}

/** A chat's choice read back from the engine store; anything malformed is no choice. */
export function readChatFable(value: unknown): ChatFable | undefined {
  if (!isObject(value) || typeof value.on !== 'boolean') return undefined;
  const max = value.on && typeof value.maxEffort === 'string' && (EFFORTS as readonly string[]).includes(value.maxEffort) ? (value.maxEffort as Effort) : undefined;
  return { on: value.on, ...(max ? { maxEffort: max } : {}), ...(!value.on && value.advisor === true ? { advisor: true } : {}) };
}

/**
 * The settings as one chat sees them: its own Fable choice, when it made one, replaces the file's.
 * A chat's "off" (`default`, or a choice stored before Fable on call existed) is off for both.
 */
export function withChatFable(config: GovernorConfig, chat: ChatFable | undefined): GovernorConfig {
  if (!chat) return config;
  return {
    ...config,
    fable: {
      ...config.fable,
      enabled: chat.on,
      advisor: chat.on ? config.fable.advisor : chat.advisor === true,
      ...(chat.on && chat.maxEffort ? { maxEffort: chat.maxEffort } : {}),
    },
  };
}

/** `cwd` is `path` or inside it (`~` expanded). */
function under(path: string, cwd: string, home: string): boolean {
  const root = expandHome(path, home).replace(/\/+$/, '');
  return root.length > 0 && (cwd === root || cwd.startsWith(`${root}/`));
}

/** Whether a session in `cwd` only observes (shadow mode). */
export function isShadow(config: GovernorConfig, cwd: string, home: string): boolean {
  if (config.activePaths.some((p) => under(p, cwd, home))) return false;
  return config.mode === 'shadow' || config.shadowPaths.some((p) => under(p, cwd, home));
}

/** Whether a session in `cwd` must not send anything to Jev (`excludeProjects`). */
export function isExcluded(config: GovernorConfig, cwd: string, home: string): boolean {
  return config.excludeProjects.some((p) => under(p, cwd, home));
}

/** Expands a leading `~` against the home directory. */
export function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? `${home}/${path.slice(2)}` : path;
}
