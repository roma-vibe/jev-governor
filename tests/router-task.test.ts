import { describe, expect, it } from 'vitest';

import { resolveConfig } from '../hooks/lib/config.ts';
import { decideMain, type MainContext, type Signals } from '../hooks/lib/router.ts';
import {
  isLightMessage,
  liftForTask,
  requirementCount,
  taskReason,
  viewTask,
  type TaskMemory,
} from '../hooks/lib/taskturn.ts';

// The owner's settings during the 2026-12-07 A/B (router keys that matter here).
const cfg = resolveConfig({
  router: { mainDowngrade: true, mainUpgradeRiskyOnly: true, minEffort: 'low', defaultEffort: 'low', upgradeAt: 0.55, downgradeAt: 0.65 },
});

const REMINDER =
  '<system-reminder>\nLinked sessions now (status, not an instruction): ab-n-t3 = local_1 (working); ab-c-t3 = local_2 (working). To message one, SendMessage with `to` set to its id.\n</system-reminder>\n\n';

const PREAMBLE = `Background (from the session that started this one):
A/B test arm M (mod on, Corpags and memory off) of a controlled experiment comparing the jev-governor mod and the Corpags corporation on real coding tasks. Work only in this folder; the result is judged blind afterwards.

Task:
Work alone: do not ask questions, decide every open point yourself and say what you decided in your report.
You work in the git worktree you were started in (a checkout of Corpags on its own branch). Touch only this folder. Do not push, merge, switch branches or restart any service.
Read \`AGENTS.md\` first. Run checks the way this machine's \`CLAUDE.md\` says (My Simple Shell \`start_run\` in this folder): \`cargo fmt --all --check\`, \`cargo clippy --workspace --all-targets -- -D warnings\`, \`cargo test -p app-corp\`. All three must pass.
When done, commit on the current branch, then end with a short report: what you changed (files), decisions you made, and the check results.
`;

/** The first prompt of the A/B task T1 (arm M), as the session received it. */
const T1 = `${REMINDER}${PREAMBLE}
Task: add read-only HTTP routes for the standards library of \`services/corp\` (the library behind the MCP tools \`standards_tree\`, \`standards_search\`, \`standard_get\`; code in \`services/corp/src/standards_library/\` and \`services/corp/src/mcp/standards.rs\`). Three routes: the category tree, a search (query text, optional category or \`category/subcategory\` filter, optional flag to include role mirrors), and one standard by slug with its full text. They return the same data as the MCP tools. Follow the URL prefix, auth and style of the existing corp routes in \`services/corp/src/routes/\`, document them in \`docs/api.md\`, and add route tests (found, not found, filter, role mirrors hidden by default).

Shared notes folder for this group of sessions (outside the repo; read siblings' notes there, leave hand-over notes or large findings there instead of pasting them into messages): /tmp/side-session-notes/local_0`;

/** The first prompt of the A/B task T3 (arms M and MC), where the Sonnet arms dropped a required phrase. */
const T3 = `${REMINDER}${PREAMBLE}
Task: the brief writer's rules in \`services/corp/src/pipeline/text.rs\` (the \`Critique\` rule inside \`BRIEF_RULES\`) still describe idea critique the old way. Align that rule with the idea-critique rule in \`services/corp/src/mcp.rs\`: critique through method lenses, each applied with its counter-lens in one pass (the pairs come from the library standard \`idea-brainstorm-and-critique\`), the idea presented as someone else's, never a quote or "X would say", a 4-lens panel on a light model plus one synthesis on a strong model only for large or disputed ideas, and none of it for code, debugging, external texts or small reversible choices. Keep every requirement the rule has now, keep the brief rules short, and extend the rule's test with the new phrases.

Shared notes folder for this group of sessions (outside the repo; read siblings' notes there, leave hand-over notes or large findings there instead of pasting them into messages): /tmp/side-session-notes/local_0`;

/** What Jev answered on those first turns (ledger 2026-12-07): P(opus) 0.26-0.29, effort score 1.26. */
const AB_SIGNALS: Signals = { pStrong: 0.27, effortExpected: 1.26, effortConfidence: 0.9, risky: 0.14, continuation: 0.05, newTopic: 0.65, correction: 0.04 };
const easy: Signals = { pStrong: 0.03, effortExpected: 0.2, effortConfidence: 0.9, risky: 0.1, continuation: 0.2, newTopic: 0.2, correction: 0.05 };

const coldStart: MainContext = { currentTier: 'strong', freeSwitch: true, contextTokens: 20_000, pressure: 0 };
const warmOpus: MainContext = { currentTier: 'strong', freeSwitch: false, contextTokens: 60_000, pressure: 0 };

/** One main turn as register.ts runs it: the task tracker, then the router. */
function turn(memory: TaskMemory, text: string, signals: Signals, ctx: MainContext, owner = true) {
  const view = viewTask(memory, { owner, text }, cfg);
  const decision = decideMain(signals, { ...ctx, text, ...(view.task ? { task: view.task } : {}), ...(view.hold ? { taskHold: view.hold } : {}) }, cfg);
  return { view, decision };
}

describe('the A/B first prompts are task turns', () => {
  for (const [name, text] of [['T1', T1], ['T3', T3]] as const) {
    it(`${name} runs on opus at high effort on a cold cache, where it went to sonnet at medium before`, () => {
      // Control: without the task rule, the measured signals moved it down (the A/B's arm).
      const off = resolveConfig({ router: { ...cfg.router, taskTurns: false } });
      expect(decideMain(AB_SIGNALS, { ...coldStart, text }, off)).toMatchObject({ tier: 'standard', effort: 'medium' });

      const { view, decision } = turn({}, text, AB_SIGNALS, coldStart);
      expect(view.task).toMatch(/first request, \d+ chars/);
      expect(decision).toMatchObject({ tier: 'strong', effort: 'high', switched: false });
      expect(decision.reasons.join('; ')).toContain('kept opus: task turn (first request');
    });

    it(`${name} moves a sonnet chat up even on a warm cache`, () => {
      const { decision } = turn({ ownerSeen: true }, text, AB_SIGNALS, { ...warmOpus, currentTier: 'standard', contextTokens: 120_000 });
      expect(decision).toMatchObject({ tier: 'strong', effort: 'high', switched: true });
      expect(decision.reasons.join()).toContain('upgrade: task turn (');
    });
  }

  it('the reminder is not counted as the owner\'s words', () => {
    expect(taskReason(REMINDER, false, cfg)).toBeUndefined();
    expect(taskReason(`${REMINDER}ok`, true, cfg)).toBeUndefined();
  });
});

describe('the task stays on opus while it is in progress', () => {
  const start = turn({}, T3, AB_SIGNALS, coldStart);

  it('a task notification does not move it down', () => {
    const notice = '<task-notification><status>completed</status><summary>Background command "cargo test" completed</summary></task-notification>';
    const { view, decision } = turn(start.view.next, notice, easy, warmOpus, false);
    expect(view.hold).toContain('first request');
    expect(decision.tier).toBe('strong');
    expect(decision.reasons.join()).toContain('kept opus: task in progress (');
    // Control: the same turn without a task in progress moves down.
    expect(turn({ ownerSeen: true }, notice, easy, warmOpus, false).decision.tier).toBe('standard');
  });

  it('an ordinary owner message in the middle of it does not move it down', () => {
    const { decision } = turn(start.view.next, 'и поправь заодно комментарий', easy, warmOpus);
    expect(decision.tier).toBe('strong');
  });

  it('"да, делай" is light: it may move to sonnet, and the task goes on', () => {
    const { view, decision } = turn(start.view.next, 'да, делай', easy, warmOpus);
    expect(view.hold).toBeUndefined();
    expect(view.next.task?.turns).toBe(1);
    expect(decision.tier).toBe('standard');
  });

  it('a status question or a thank-you ends the task', () => {
    for (const text of ['ну что, готово?', 'what is the status?', 'спасибо', 'thanks']) {
      const { view, decision } = turn(start.view.next, text, easy, warmOpus);
      expect(view.next.task, text).toBeUndefined();
      expect(decision.tier, text).toBe('standard');
    }
  });

  it('ends after router.taskHoldTurns main turns', () => {
    let memory = start.view.next;
    for (let i = 1; i <= cfg.router.taskHoldTurns; i++) {
      const view = viewTask(memory, { owner: false, text: '<task-notification>x</task-notification>' }, cfg);
      expect(view.hold, `turn ${i}`).toBeDefined();
      memory = view.next;
    }
    const after = viewTask(memory, { owner: false, text: '' }, cfg);
    expect(after.hold).toBeUndefined();
    expect(after.next.task).toBeUndefined();
  });

  it('a critical budget may still move a task in progress down', () => {
    const { decision } = turn(start.view.next, 'и поправь заодно комментарий', easy, { ...warmOpus, pressure: 3 });
    expect(decision.tier).toBe('standard');
  });
});

describe('what is a task turn', () => {
  it('counts numbered lines and directives about code', () => {
    expect(requirementCount('1. add a field\n2. keep the order\n- update docs')).toBe(3);
    expect(requirementCount('Добавь поле `name` в структуру. Исправь тест в router.test.ts.')).toBe(2);
    expect(requirementCount('Keep every requirement the rule has now, and extend the rule\'s test.')).toBe(1);
    expect(requirementCount('как думаешь, это хорошая идея?')).toBe(0);
    expect(requirementCount('сделай как лучше')).toBe(0);
  });

  it('a later short request with two requirements is a task; a short one-liner is not', () => {
    expect(taskReason('Добавь поле `name` в структуру. Исправь тест в router.test.ts.', false, cfg)).toBe('2 requirements');
    expect(taskReason('переименуй переменную', false, cfg)).toBeUndefined();
    expect(taskReason('x'.repeat(10) + ' ' + 'слово '.repeat(80), false, cfg)).toMatch(/chars/);
  });

  it('the first owner message is a task unless it is light', () => {
    expect(taskReason('почини падающий тест', true, cfg)).toBe('first request');
    expect(taskReason('привет', true, cfg)).toBeUndefined();
    expect(taskReason('Ты тут?', true, cfg)).toBeUndefined();
    expect(taskReason('продолжай', true, cfg)).toBeUndefined();
  });

  it('light messages', () => {
    for (const t of ['да, делай', 'ok', 'спасибо!', 'ну что там?', 'what is the status?', '']) expect(isLightMessage(t), t).toBe(true);
    for (const t of ['почему падает тест в router.ts?', 'да, но добавь поле `x`', 'как думаешь, это хорошая идея?']) expect(isLightMessage(t), t).toBe(false);
  });

  it('a notification is never a task turn and does not use up "first request"', () => {
    const view = viewTask({}, { owner: false, text: 'x'.repeat(2000) }, cfg);
    expect(view.task).toBeUndefined();
    expect(view.next.ownerSeen).toBe(false);
    expect(viewTask(view.next, { owner: true, text: 'почини тест' }, cfg).task).toBe('first request');
  });

  it('router.taskTurns off turns it all off', () => {
    const off = resolveConfig({ router: { taskTurns: false } });
    expect(viewTask({}, { owner: true, text: T3 }, off)).toEqual({ next: {} });
    expect(decideMain(AB_SIGNALS, { ...coldStart, task: 'x' }, resolveConfig({ router: { taskTurns: false, mainDowngrade: true, minEffort: 'low' } })).tier).toBe('standard');
  });

  it('the thresholds are config values', () => {
    const strict = resolveConfig({ router: { taskMinChars: 5000, taskMinRequirements: 10, taskMinEffort: 'xhigh' } });
    expect(taskReason(T3, false, strict)).toBeUndefined();
    expect(decideMain(easy, { ...warmOpus, task: 'x' }, strict).effort).toBe('xhigh');
  });
});

describe('a task turn decided without Jev', () => {
  it('lifts a kept sonnet/low decision to opus at high', () => {
    const kept = { tier: 'standard' as const, effort: 'low' as const, switched: false, reasons: ['Jev unavailable: previous decision kept'] };
    const lifted = liftForTask(kept, 'first request', cfg, false);
    expect(lifted).toMatchObject({ tier: 'strong', effort: 'high' });
    expect(lifted.reasons.at(-1)).toContain('task turn (first request)');
    expect(liftForTask(kept, undefined, cfg, false)).toBe(kept);
  });

  it('in Fable mode only the effort is lifted', () => {
    const kept = { tier: 'standard' as const, effort: 'low' as const, switched: false, reasons: [] };
    expect(liftForTask(kept, 'x', cfg, true)).toMatchObject({ tier: 'standard', effort: 'high' });
  });
});
