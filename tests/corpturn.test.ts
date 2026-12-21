import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../hooks/lib/config.ts';
import { corpBlock, NO_RECONSULT } from '../hooks/lib/corp.ts';
import { corpMemoryRecord, decideLater, dropGiven, forgetGiven, idsIn, newCorpMemory, noteGiven, readCorpMemory, recordConsult, textOverlap, type CorpMemory } from '../hooks/lib/corpturn.ts';
import type { GovernorConfig } from '../hooks/lib/types.ts';

const cfg = (corp: Partial<GovernorConfig['corp']> = {}): GovernorConfig => ({ ...DEFAULT_CONFIG, corp: { ...DEFAULT_CONFIG.corp, enabled: true, ...corp } });

const H = 3_600_000;
const NOW = 1_800_000_000_000;
const FIRST = 'почини падающую проверку в модуле оплаты, добавь повтор платежа и тест в `src/pay/retry.ts`';
const OTHER = 'Теперь сделай интро для видео: анимация логотипа в `intro.tsx`, добавь звук и титры, обнови сценарий монтажа и отрендери ролик. '.repeat(3);

/** A chat that was consulted for FIRST `ago` ms before NOW, at main turn `turn`. */
function chat(ago: number, turn = 0): CorpMemory {
  const mem = newCorpMemory('s1');
  recordConsult(mem, { now: NOW - ago, mainTurns: turn, task: FIRST, ids: [], text: '' });
  mem.ownerAt = NOW - ago;
  return mem;
}

const ask = (mem: CorpMemory, text: string, over: { origin?: string; mainTurns?: number; now?: number } = {}, config = cfg()) =>
  decideLater(mem, { text, now: over.now ?? NOW, mainTurns: over.mainTurns ?? 20, ...(over.origin ? { origin: over.origin } : {}) }, config);

describe('corp on a later message: the decision table', () => {
  it('a new topic after a few minutes is a new task', () => {
    const d = ask(chat(10 * 60_000), OTHER);
    expect(d).toMatchObject({ consult: true, why: 'new-task' });
    expect(d.detail).toMatch(/^topic /);
  });

  it('the first task after a pause of 2+ hours is a new task, even about the same thing', () => {
    expect(ask(chat(3 * H), FIRST.repeat(5))).toMatchObject({ consult: true, why: 'new-task', detail: 'pause 3h' });
    // Short, but a pause and more than a word: still new work.
    expect(ask(chat(5 * H), 'сделай экспорт отчётов в формате csv для бухгалтерии и выложи его на общий диск компании').consult).toBe(true);
  });

  it('a continuation of the same task is skipped', () => {
    const same = `${FIRST} и ещё проверь повтор платежа в модуле оплаты, тест на повтор. `.repeat(5);
    expect(ask(chat(10 * 60_000), same)).toMatchObject({ consult: false, why: 'skipped:same-task' });
  });

  it('acknowledgements, thanks and status questions are skipped, also after a pause', () => {
    for (const t of ['да, делай', 'спасибо', 'ok', 'что там по статусу?', 'how is it going?']) {
      expect(ask(chat(30 * H), t)).toMatchObject({ consult: false, why: 'skipped:light' });
    }
  });

  it('a short message without requirements, soon after the last one, is not a task', () => {
    expect(ask(chat(10 * 60_000), 'посмотри, как выглядит страница сейчас')).toMatchObject({ consult: false, why: 'skipped:not-task' });
  });

  it('notifications, subagents and prompts that are not the owner\'s are skipped', () => {
    const mem = chat(30 * H);
    expect(ask(mem, OTHER, { origin: 'task-notification' }).why).toBe('skipped:notification');
    expect(ask(mem, `<task-notification>\n<status>completed</status>\n</task-notification>`).why).toBe('skipped:notification');
    expect(ask(mem, OTHER, { origin: 'subagent' }).why).toBe('skipped:subagent');
    expect(ask(mem, OTHER, { origin: 'scheduled-trigger' }).why).toBe('skipped:not-owner');
    expect(ask(mem, OTHER, { origin: 'sdk' }).consult).toBe(true);
    expect(ask(mem, OTHER, { origin: 'composer' }).consult).toBe(true);
  });

  it('the switches: corp off, or later tasks off', () => {
    expect(ask(chat(30 * H), OTHER, {}, cfg({ enabled: false })).why).toBe('skipped:off');
    expect(ask(chat(30 * H), OTHER, {}, cfg({ laterTasks: false })).why).toBe('skipped:off');
  });

  it('a chat with no memory of its own (resumed, or the first task never consulted) asks on its first task', () => {
    expect(ask(newCorpMemory('s2'), OTHER)).toMatchObject({ consult: true, why: 'new-task', detail: 'pause unknown' });
  });
});

describe('corp on a later message: the rate limit', () => {
  it('at most once in minTurns main turns, and maxPerSession times', () => {
    const mem = chat(10 * H, 10);
    expect(ask(mem, OTHER, { mainTurns: 12 }).why).toBe('skipped:rate');
    expect(ask(mem, OTHER, { mainTurns: 16 }).consult).toBe(true);
    expect(ask(mem, OTHER, { mainTurns: 12 }, cfg({ minTurns: 0 })).consult).toBe(true);
    mem.consults = 8;
    expect(ask(mem, OTHER, { mainTurns: 99 })).toMatchObject({ consult: false, why: 'skipped:cap' });
    expect(ask(mem, OTHER, { mainTurns: 99 }, cfg({ maxPerSession: 9 })).consult).toBe(true);
  });

  it('a process that did not make the consult (resumed) counts no turns against it', () => {
    const mem = readCorpMemory(corpMemoryRecord(chat(10 * H, 100)), 's1');
    expect(mem.lastTurn).toBe(-Infinity);
    expect(ask(mem, OTHER, { mainTurns: 1 }).consult).toBe(true);
  });
});

describe('text overlap', () => {
  it('shares words across endings and ignores short ones', () => {
    expect(textOverlap('починить проверку оплаты', 'почини проверка оплата в модуле')).toBeGreaterThan(0.9);
    expect(textOverlap('анимация логотипа интро', FIRST)).toBe(0);
    expect(textOverlap('', FIRST)).toBe(0);
  });
});

describe('what the chat already has is not repeated', () => {
  const brief = [
    '# Brief',
    "## Owner's rules",
    'They hold over everything below.',
    '### In his own words (each rests on a quote of his messages)',
    '- [f:rule-aaa111] Drive the avatar only through the motion constructor',
    '- [f:rule-bbb222] Stop helper processes when done',
    '### From the owner\'s memory (notes of what he wants, not his own words)',
    '- [f:rule-ccc333] Answer in Russian, short and plain',
    'Advice: use the queue.',
  ].join('\n');

  it('ids are read from the memory\'s and the corporations\' notation', () => {
    expect(idsIn('- a (id 20261122-151651-0f3v2n)\n- [f:rule-aaa111] x [f:rule-aaa111]')).toEqual(['20261122-151651-0f3v2n', 'rule-aaa111']);
    expect(idsIn(undefined)).toEqual([]);
  });

  it('a rule given earlier becomes an id in one line; the rest stays', () => {
    const r = dropGiven(brief, ['rule-aaa111', 'rule-bbb222']);
    expect(r.dropped).toBe(2);
    expect(r.text).not.toContain('motion constructor');
    expect(r.text).not.toContain('Stop helper');
    expect(r.text).toContain('Also in force, given to you earlier in this session: [f:rule-aaa111], [f:rule-bbb222].');
    expect(r.text).toContain('[f:rule-ccc333] Answer in Russian');
    // The heading that has nothing left under it goes.
    expect(r.text).not.toContain('### In his own words');
    expect(r.text).toContain("### From the owner's memory");
    expect(r.text).toContain('Advice: use the queue.');
  });

  it('a rule whose words stand in the memory block of the same turn is dropped even under another id', () => {
    const memory = '<memory source="earlier sessions">\nAbout the user:\n- Answer in Russian,   short and plain\n</memory>';
    const r = dropGiven(brief, [], memory);
    expect(r.dropped).toBe(1);
    expect(r.text).not.toContain('Answer in Russian');
    expect(r.text).toContain('[f:rule-ccc333].');
    expect(r.text).toContain('motion constructor');
  });

  it('the service\'s own "Also in force" line is merged into, not doubled', () => {
    const withLine = `${brief}\nAlso in force, given to you earlier in this session: [f:rule-zzz999].`;
    const r = dropGiven(withLine, ['rule-aaa111']);
    expect(r.text.match(/Also in force/g)).toHaveLength(1);
    expect(r.text).toContain('[f:rule-zzz999], [f:rule-aaa111].');
  });

  it('nothing given, nothing changed', () => {
    expect(dropGiven(brief, [])).toEqual({ text: brief, dropped: 0 });
    expect(dropGiven('No rules here', ['rule-aaa111'])).toEqual({ text: 'No rules here', dropped: 0 });
  });

  it('given ids pile up across consults, are bounded, and are forgotten after a compaction', () => {
    const mem = newCorpMemory('s1');
    noteGiven(mem, ['a1a', 'b2b'], 'first block');
    noteGiven(mem, ['b2b', 'c3c']);
    expect(mem.given).toEqual(['a1a', 'b2b', 'c3c']);
    noteGiven(mem, Array.from({ length: 400 }, (_, i) => `id-${i}`));
    expect(mem.given).toHaveLength(300);
    forgetGiven(mem);
    expect(mem.given).toEqual([]);
    expect(mem.shownText).toBe('');
  });

  it('the store keeps ids, counters and clock, never the shown text or the turn count', () => {
    const mem = chat(H);
    noteGiven(mem, ['a1a'], 'secret text');
    const kept = corpMemoryRecord(mem);
    expect(Object.keys(kept).sort()).toEqual(['consults', 'given', 'lastAt', 'lastTask', 'ownerAt']);
    expect(readCorpMemory(JSON.parse(JSON.stringify(kept)), 's1')).toMatchObject({ given: ['a1a'], consults: 1, lastAt: NOW - H });
    mem.warned = true;
    expect(readCorpMemory(corpMemoryRecord(mem), 's1').warned).toBe(true);
    expect(readCorpMemory('garbage', 's1')).toEqual(newCorpMemory('s1'));
  });
});

describe('the brief says the agent need not consult again', () => {
  it('has one line saying so, inside the block', () => {
    const block = corpBlock({ requestId: 'r1', status: 'brief', text: 'Advice.', facts: 0 }, 1_000);
    expect(block).toContain(NO_RECONSULT);
    expect(block.split('\n').filter((l) => l.includes('do not call `consult` again'))).toHaveLength(1);
  });
});
