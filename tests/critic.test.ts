import { describe, expect, it } from 'vitest';

import {
  afterGateCall,
  CRITIC_TITLE,
  criticBlock,
  criticRecord,
  DECIDED_NOTE,
  decideKind,
  gateDenies,
  HOLD_NOTE,
  isSkipPhrase,
  isSummonPhrase,
  kindQuestion,
  newCriticState,
  onOwnerPrompt,
  parseCriticArg,
  pollAnswer,
  readCriticState,
  REPLY_QUESTION,
  shellWrites,
  summonOnly,
  TASK_QUESTION,
  type Ask,
  type CriticConfig,
  type CriticState,
} from '../hooks/lib/critic.ts';
import { DEFAULT_CONFIG, resolveConfig } from '../hooks/lib/config.ts';
import type { JevAnswer } from '../hooks/lib/jev.ts';

const CFG: CriticConfig = { enabled: true, at: 0.6, gate: true, model: 'opus' };
const NOW = 1_700_000_000_000;

/** A Jev that answers every question it is asked with `pick` at `p`, and counts the requests. */
function jev(pick: string, p: number): Ask & { calls: string[][] } {
  const calls: string[][] = [];
  const ask = (async (_state: object, questions: Record<string, unknown>) => {
    calls.push(Object.keys(questions));
    const answers: Record<string, JevAnswer> = {};
    for (const name of Object.keys(questions)) answers[name] = { choice: pick, confidence: p, probabilities: { [pick]: p } };
    return answers;
  }) as Ask & { calls: string[][] };
  ask.calls = calls;
  return ask;
}
const noJev: Ask = async () => undefined;

const IDEA = 'Хочу сделать новый сервис: маркетплейс промптов для агентов, с оплатой и рейтингом авторов';

describe('critic: config', () => {
  it('has defaults and reads the file', () => {
    expect(DEFAULT_CONFIG.critic).toEqual({ enabled: true, at: 0.6, gate: true, model: 'opus' });
    expect(resolveConfig({ critic: { enabled: false, at: 2, gate: false, model: 'sonnet' } }).critic).toEqual({ enabled: false, at: 1, gate: false, model: 'sonnet' });
    expect(resolveConfig({ critic: { model: 'bad model; rm -rf' } }).critic.model).toBe('opus');
  });
});

describe('critic: phrases', () => {
  it('summon fires on asks to the critic (ru + en)', () => {
    for (const t of [
      'Уточни у критика',
      'спроси критика, стоит ли это делать',
      'Позови критика',
      'Что скажет критик?',
      'а мнение критика по этому плану?',
      'пусть критик посмотрит этот план',
      'Прогони идею через критика',
      'ask the critic',
      "What's the critic's view on this?",
      'I want the critic’s opinion first'.replace('’', "'"),
      'What would the critic say?',
      'call the critic before you plan',
    ]) {
      expect(isSummonPhrase(t), t).toBe(true);
    }
  });

  it('a bare mention of the critic does not fire', () => {
    for (const t of [
      'критик нашёл баг в парсере, поправь его',
      'в модуле critic.ts тест падает',
      'Критика у нас в коде слишком длинная функция',
      'the critic module is slow, profile it',
      'critic found a bug in the parser',
      'я вчера спросил критика, он ответил, что всё ок, теперь чини тест',
    ]) {
      expect(isSummonPhrase(t), t).toBe(false);
    }
  });

  it('skip phrases (ru + en), and no skip on other text', () => {
    for (const t of ['Делай без критика', 'не надо критика, просто сделай', 'не нужен критик', 'skip the critic', 'no critic, just go', 'do it without the critic']) {
      expect(isSkipPhrase(t), t).toBe(true);
    }
    for (const t of ['спроси критика', 'критик нашёл баг', 'the critic found a bug', 'критически важно: без багов']) {
      expect(isSkipPhrase(t), t).toBe(false);
    }
  });

  it('a message that is only the summon is told apart from one with an idea', () => {
    expect(summonOnly('Спроси критика')).toBe(true);
    expect(summonOnly('Уточни у критика, пожалуйста')).toBe(true);
    expect(summonOnly('ask the critic')).toBe(true);
    expect(summonOnly('Спроси критика: стоит ли переписать роутер на Rust и выкинуть старый кэш')).toBe(false);
  });
});

describe('critic: the owner turn', () => {
  it('fires on each kind at or above the threshold, with the block, and sets the gate', async () => {
    for (const kind of ['new_project', 'big_task', 'pivot'] as const) {
      const s = newCriticState('s1');
      const turn = await onOwnerPrompt(s, IDEA, CFG, jev(kind, 0.8), NOW);
      expect(turn.fired).toBe(kind);
      expect(turn.inject).toContain(CRITIC_TITLE);
      expect(turn.log).toMatchObject({ event: 'fired', why: kind });
      expect(turn.changed).toBe(true);
      expect(s).toMatchObject({ pending: true, why: kind, since: NOW, criticRan: false, decided: false });
      expect(s.task).toBe(IDEA);
      expect(s.lastTask).toBe(IDEA);
    }
  });

  it('does not fire on routine, low confidence, an unknown choice or no Jev', async () => {
    const cases: [Ask, string][] = [
      [jev('routine', 0.95), 'skipped:routine'],
      [jev('new_project', 0.5), 'skipped:low-confidence'],
      [jev('none', 0.9), 'skipped:routine'],
      [noJev, 'skipped:no-jev'],
    ];
    for (const [ask, why] of cases) {
      const s = newCriticState('s1');
      const turn = await onOwnerPrompt(s, IDEA, CFG, ask, NOW);
      expect(turn.fired, why).toBeUndefined();
      expect(turn.inject).toBeUndefined();
      expect(turn.log?.event).toBe(why);
      expect(s.pending).toBe(false);
    }
  });

  it('light messages never fire and ask nothing', async () => {
    const ask = jev('new_project', 0.99);
    for (const t of ['ок', 'да, делай', 'спасибо', 'статус?']) {
      const turn = await onOwnerPrompt(newCriticState('s1'), t, CFG, ask, NOW);
      expect(turn.fired).toBeUndefined();
      expect(turn.log).toBeUndefined();
    }
    expect(ask.calls).toHaveLength(0);
  });

  it('skips a continuation of a task the owner already decided on, but not a pivot', async () => {
    const s = newCriticState('s1');
    s.lastTask = IDEA;
    s.decided = true;
    const more = 'Для маркетплейса промптов агентов добавь оплату и рейтинг авторов в первую версию сервиса';
    const same = await onOwnerPrompt(s, more, CFG, jev('big_task', 0.9), NOW);
    expect(same.fired).toBeUndefined();
    expect(same.log?.event).toBe('skipped:same-task');
    const pivot = await onOwnerPrompt(s, more, CFG, jev('pivot', 0.9), NOW);
    expect(pivot.fired).toBe('pivot');
    // A new idea that shares words with the decided one still reaches the critic.
    const u = newCriticState('s1');
    u.lastTask = IDEA;
    u.decided = true;
    expect((await onOwnerPrompt(u, more, CFG, jev('new_project', 0.9), NOW)).fired).toBe('new_project');
    // A big task that only shares a few words with it is not its continuation.
    const far = 'Сделай в сервисе большую новую подсистему уведомлений с очередями и повторными попытками доставки';
    const v = newCriticState('s1');
    v.lastTask = IDEA;
    v.decided = true;
    expect((await onOwnerPrompt(v, far, CFG, jev('big_task', 0.9), NOW)).fired).toBe('big_task');
    // Not decided (skipped or switched off): the same text fires again.
    const t = newCriticState('s1');
    t.lastTask = IDEA;
    t.decided = false;
    expect((await onOwnerPrompt(t, more, CFG, jev('big_task', 0.9), NOW)).fired).toBe('big_task');
  });

  it('decideKind is the decision table', () => {
    const s = newCriticState();
    expect(decideKind(s, IDEA, undefined, CFG)).toMatchObject({ fire: false, why: 'skipped:no-jev' });
    expect(decideKind(s, IDEA, { choice: 'routine', confidence: 0.9, probabilities: {} }, CFG)).toMatchObject({ fire: false, why: 'skipped:routine' });
    expect(decideKind(s, IDEA, { choice: 'big_task', confidence: 0.59, probabilities: {} }, CFG)).toMatchObject({ fire: false, why: 'skipped:low-confidence' });
    expect(decideKind(s, IDEA, { choice: 'big_task', confidence: 0.6, probabilities: {} }, CFG)).toMatchObject({ fire: true, kind: 'big_task' });
    // The firing kinds overlap, so their weight counts together: a top kind under the bar still fires when routine is nearly excluded
    // (seen live: "turn this script into a new product" came back as new_project 0.48 and the critic stayed silent).
    expect(decideKind(s, IDEA, { choice: 'new_project', confidence: 0.48, probabilities: { new_project: 0.48, big_task: 0.3, pivot: 0.17, routine: 0.05 } }, CFG)).toMatchObject({ fire: true, kind: 'new_project', detail: 'new_project 0.48, not routine 0.95' });
    expect(decideKind(s, IDEA, { choice: 'new_project', confidence: 0.48, probabilities: { new_project: 0.48, routine: 0.52 } }, CFG)).toMatchObject({ fire: false, why: 'skipped:low-confidence' });
    // Routine on top, yet the three firing kinds hold the bar together: the strongest of them fires.
    expect(decideKind(s, IDEA, { choice: 'routine', confidence: 0.4, probabilities: { routine: 0.4, big_task: 0.35, pivot: 0.25 } }, CFG)).toMatchObject({ fire: true, kind: 'big_task' });
    expect(decideKind(s, IDEA, { choice: 'routine', confidence: 0.55, probabilities: { routine: 0.55, big_task: 0.3, pivot: 0.15 } }, CFG)).toMatchObject({ fire: false, why: 'skipped:routine' });
    // A reply as short as a button ("Отдельный worktree" answered the agent's own question and reached the critic
    // with pivot 0.41 of 0.7 together): only Jev's own choice counts, the kinds are not summed.
    const split = { pivot: 0.41, big_task: 0.2, new_project: 0.09, routine: 0.3 };
    expect(decideKind(s, 'Отдельный worktree', { choice: 'pivot', confidence: 0.41, probabilities: split }, CFG)).toMatchObject({ fire: false, why: 'skipped:low-confidence', detail: 'pivot 0.41, short message' });
    expect(decideKind(s, 'Тогда делаем это в отдельном worktree и на новой ветке', { choice: 'pivot', confidence: 0.41, probabilities: split }, CFG)).toMatchObject({ fire: true, kind: 'pivot' });
    expect(decideKind(s, 'Перепиши всё на Rust', { choice: 'pivot', confidence: 0.87, probabilities: { pivot: 0.87, big_task: 0.1, routine: 0.03 } }, CFG)).toMatchObject({ fire: true, kind: 'pivot' });
    expect(decideKind(s, 'Отдельный worktree', { choice: 'routine', confidence: 0.4, probabilities: { routine: 0.4, big_task: 0.35, pivot: 0.25 } }, CFG)).toMatchObject({ fire: false, why: 'skipped:routine' });
  });

  it('the skip phrase clears the gate, logs skipped:owner and injects nothing', async () => {
    const s = newCriticState('s1');
    await onOwnerPrompt(s, IDEA, CFG, jev('new_project', 0.9), NOW);
    const ask = jev('decision', 0.9);
    const turn = await onOwnerPrompt(s, 'давай без критика, делай', CFG, ask, NOW);
    expect(turn.inject).toBeUndefined();
    expect(turn.log?.event).toBe('skipped:owner');
    expect(turn.released).toBe(true);
    expect(s.pending).toBe(false);
    expect(s.decided).toBe(false);
    expect(ask.calls).toHaveLength(0);
    // A skip with nothing pending is logged too, and stops the classification.
    const again = await onOwnerPrompt(s, `${IDEA}, без критика`, CFG, ask, NOW);
    expect(again).toMatchObject({ log: { event: 'skipped:owner' }, changed: false });
    expect(ask.calls).toHaveLength(0);
  });

  it('the summon fires without Jev; a bare summon critiques the task under discussion', async () => {
    const s = newCriticState('s1');
    const withIdea = await onOwnerPrompt(s, 'Спроси критика: стоит ли переписать роутер на Rust', CFG, noJev, NOW);
    expect(withIdea.fired).toBe('asked');
    expect(withIdea.inject).toContain("the owner's message, word for word");
    expect(s.task).toContain('роутер на Rust');

    const t = newCriticState('s1');
    t.lastTask = IDEA;
    const bare = await onOwnerPrompt(t, 'Уточни у критика', CFG, noJev, NOW);
    expect(bare.fired).toBe('asked');
    expect(bare.inject).toContain('the idea or plan under discussion in this chat');
    expect(t.pending).toBe(true);
    expect(t.task).toBe(IDEA);
  });

  it("the owner's reply while pending: decision releases, discussion holds, no Jev releases", async () => {
    const fired = async (): Promise<CriticState> => {
      const s = newCriticState('s1');
      await onOwnerPrompt(s, IDEA, CFG, jev('new_project', 0.9), NOW);
      return s;
    };
    const a = await fired();
    const ask = jev('decision', 0.8);
    const decided = await onOwnerPrompt(a, 'Берём линию критика, делаем без оплаты', CFG, ask, NOW);
    expect(ask.calls[0]).toEqual([REPLY_QUESTION]);
    expect(decided).toMatchObject({ released: true, inject: DECIDED_NOTE, log: { event: 'released', why: 'decision' } });
    expect(a).toMatchObject({ pending: false, decided: true });
    expect(DECIDED_NOTE).toContain('Corpags `report`, role director');

    const b = await fired();
    const held = await onOwnerPrompt(b, 'А почему ты думаешь, что конкуренты сильнее?', CFG, jev('discussion', 0.9), NOW);
    expect(held).toMatchObject({ inject: HOLD_NOTE, log: { event: 'held', why: 'discussion' } });
    expect(b.pending).toBe(true);

    const c = await fired();
    const unsure = await onOwnerPrompt(c, 'ну может быть', CFG, jev('decision', 0.4), NOW);
    expect(unsure.log).toMatchObject({ event: 'held', why: 'low-confidence' });
    expect(c.pending).toBe(true);

    const d = await fired();
    const down = await onOwnerPrompt(d, 'Оставляем мою идею', CFG, noJev, NOW);
    expect(down).toMatchObject({ released: true, log: { event: 'released', why: 'no-jev' } });
    expect(d.pending).toBe(false);
  });

  it('the kind question names the four kinds and the state carries the last task', () => {
    const q = kindQuestion()[TASK_QUESTION] as { type: string; criteria: Record<string, string> };
    expect(q.type).toBe('choice');
    expect(Object.keys(q.criteria)).toEqual(['new_project', 'big_task', 'pivot', 'routine']);
  });
});

describe('critic: the gate', () => {
  it('denies plans, edits, work agents and handoffs', () => {
    for (const tool of ['Edit', 'Write', 'NotebookEdit', 'ExitPlanMode', 'Workflow', 'mcp__ccd_session__start_session', 'mcp__corpags__delegate', 'mcp__corpags__ladder']) {
      expect(gateDenies(tool, {}), tool).toBe(true);
    }
  });

  it('leaves reading, search, the web and questions open', () => {
    for (const tool of ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch', 'AskUserQuestion', 'ToolSearch', 'mcp__mnema-memory__recall', 'mcp__corpags__consult']) {
      expect(gateDenies(tool, {}), tool).toBe(false);
    }
  });

  it('lets the [critic] Agent and read-only agent types through, not work agents', () => {
    expect(gateDenies('Agent', { prompt: '[critic]\nThe idea: ...', subagent_type: 'general-purpose' })).toBe(false);
    expect(gateDenies('Agent', { prompt: '  [critic]  \nThe idea', subagent_type: 'general-purpose' })).toBe(false);
    expect(gateDenies('Task', { prompt: '[critic]\nx' })).toBe(false);
    expect(gateDenies('Agent', { prompt: 'Look around', subagent_type: 'Explore' })).toBe(false);
    expect(gateDenies('Agent', { prompt: 'Read this', subagent_type: 'web-fetch' })).toBe(false);
    expect(gateDenies('Agent', { prompt: 'How', subagent_type: 'claude-code-guide' })).toBe(false);
    expect(gateDenies('Agent', { prompt: 'Scout', subagent_type: 'myplugin:scout' })).toBe(false);
    expect(gateDenies('Agent', { prompt: 'Build the feature\n[critic]', subagent_type: 'general-purpose' })).toBe(true);
    expect(gateDenies('Agent', { prompt: 'Build the feature' })).toBe(true);
    expect(gateDenies('Agent', { prompt: 'Plan it', subagent_type: 'Plan' })).toBe(true);
  });

  it('Bash: reads pass, edits and commits are refused', () => {
    for (const cmd of ['ls -la', 'git status', 'git log --oneline -5', 'grep -rn foo hooks', 'cat a.ts | head', 'npm test 2>&1 | tail -20', 'ls > /dev/null', 'echo "a > b"', 'git diff main']) {
      expect(gateDenies('Bash', { command: cmd }), cmd).toBe(false);
    }
    for (const cmd of ["sed -i '' s/a/b/ hooks/x.ts", 'git commit -m x', 'git push', 'git merge main', 'echo hi > notes.md', 'cat a >> b.txt', 'rm -rf build', 'mv a.ts b.ts', 'tee out.txt', 'git -C /x commit -m y']) {
      expect(gateDenies('Bash', { command: cmd }), cmd).toBe(true);
    }
    expect(shellWrites('')).toBe(false);
  });

  it('a [critic] call marks the critic as run, then a poll answer releases', () => {
    const s = newCriticState('s1');
    s.pending = true;
    // A poll before the critic ran does not release.
    expect(afterGateCall(s, 'AskUserQuestion', {}, 'Оставить мою идею', false)).toBeUndefined();
    expect(afterGateCall(s, 'Agent', { prompt: 'work' }, '', false)).toBeUndefined();
    expect(afterGateCall(s, 'Agent', { prompt: '[critic]\nidea' }, 'remarks', true)).toBeUndefined();
    expect(afterGateCall(s, 'Agent', { prompt: '[critic]\nidea' }, 'remarks', false)).toBe('ran');
    expect(s.criticRan).toBe(true);
    expect(afterGateCall(s, 'AskUserQuestion', {}, 'Обсудить ещё', false)).toBeUndefined();
    expect(afterGateCall(s, 'AskUserQuestion', {}, 'Discuss more', false)).toBeUndefined();
    expect(afterGateCall(s, 'AskUserQuestion', {}, '', false)).toBeUndefined();
    expect(s.pending).toBe(true);
    expect(afterGateCall(s, 'AskUserQuestion', {}, 'Смешать', false)).toBe('released');
    expect(s).toMatchObject({ pending: false, decided: true, criticRan: false });
  });

  it("the poll's answer is read from answers and free text, never from the options", () => {
    const result = {
      questions: [{ question: 'Что делаем?', header: 'Критик', options: [{ label: 'Моя идея' }, { label: 'Обсудить ещё' }], multiSelect: false }],
      answers: { 'Что делаем?': 'Моя идея' },
    };
    expect(pollAnswer(result)).toBe('Моя идея');
    expect(pollAnswer({ ...result, answers: {}, response: 'давай смешаем' })).toBe('давай смешаем');
    expect(pollAnswer({ questions: result.questions, answers: {} })).toBe('');
  });
});

describe('critic: the block', () => {
  it('carries the key lines', () => {
    const b = criticBlock('new_project', 'opus', false);
    expect(b.startsWith(`${CRITIC_TITLE}\nWhy: the owner starts a new project or idea.`)).toBe(true);
    expect(b).toContain('start ONE subagent as the critic with the Agent tool (subagent_type general-purpose, model `opus`, a fresh context');
    expect(b).toContain('The FIRST line of its prompt must be exactly `[critic]`.');
    expect(b).toContain("presented as someone else's idea");
    expect(b).toContain('none of your own opinion');
    expect(b).toContain('- the real weak points (never invented ones);');
    expect(b).toContain('- whether anyone needs it;');
    expect(b).toContain('- for a new project or idea, 2-3 proven ready alternatives or strong competitors found on the web, with links (web search is mandatory there);');
    expect(b).toContain("- the owner's own overlapping projects");
    expect(b).toContain('- a verdict: support / strengthen / replace / drop.');
    expect(b).toContain('With no serious remarks it says so in one line.');
    expect(b).toContain('a block titled «Критик»');
    expect(b).toContain('marked as yours');
    expect(b).toContain("keep the owner's idea / take the critic's line / mix them / «Обсудить ещё» (Discuss more)");
    expect(b).toContain('plans, file edits and work agents are locked by the mod; reading, search and the web are open');
    expect(criticBlock('big_task', 'sonnet', false)).toContain('model `sonnet`');
  });

  it("asked: no new-project wording; a bare summon names the task under discussion", () => {
    const b = criticBlock('asked', 'opus', true);
    expect(b).toContain('Why: the owner asked for the critic.');
    expect(b).not.toContain('for a new project or idea');
    expect(b).toContain('the idea or plan under discussion in this chat');
  });
});

describe('critic: state and command', () => {
  it('round-trips through the store record', () => {
    const s = newCriticState('s1');
    Object.assign(s, { pending: true, why: 'pivot', task: 't', since: 5, criticRan: true, lastTask: 'l', decided: false, denyLogged: true });
    const back = readCriticState(JSON.parse(JSON.stringify(criticRecord(s))), 's1');
    expect(back).toEqual(s);
    expect(readCriticState({ why: 'bogus', pending: 'yes' }, 's2')).toEqual(newCriticState('s2'));
    expect(readCriticState(undefined, 's3').session).toBe('s3');
  });

  it('parses /jevg critic', () => {
    expect(parseCriticArg('')).toBe('show');
    expect(parseCriticArg('status')).toBe('show');
    expect(parseCriticArg('OFF')).toBe('off');
    expect(parseCriticArg('on')).toBe('on');
    expect(parseCriticArg('maybe')).toBeUndefined();
  });
});
