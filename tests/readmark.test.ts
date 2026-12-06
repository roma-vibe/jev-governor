import { describe, expect, it } from 'vitest';
import { turnKey } from '../hooks/lib/autosave.ts';
import { markOf, readMark, turnsToRead } from '../hooks/lib/readmark.ts';

const turn = (user: string, answer: string, edited: string[] = []) => ({ user, answer, edited });

describe('readmark: which turns a memory reading takes', () => {
  const a = turn('почему мы храним состояние роутера на чат?', 'Потому что возобновлённый чат не должен терять план кэша.');
  const b = turn('добавь перевод и проверь в браузере', 'Запустил двух агентов, жду их.');

  it('takes the unread turns first', () => {
    const read = new Set([turnKey(a)]);
    expect(turnsToRead([a, b], read, markOf(a))).toEqual({ turns: [b] });
  });

  it('reads the newest turn again when it went on since its reading, and only then', () => {
    const read = new Set([turnKey(a), turnKey(b)]);
    const mark = markOf(b);
    expect(turnsToRead([a, b], read, mark)).toEqual({ turns: [] });
    const later = { ...b, answer: 'Оба агента закончили, всё проверено в браузере.' };
    expect(turnsToRead([a, later], read, mark)).toEqual({ turns: [later], again: mark.key });
    // Files changed since count as going on too.
    const edited = { ...b, edited: ['web/src/App.vue'] };
    expect(turnsToRead([a, edited], read, mark).again).toBe(mark.key);
    // The mark of another turn, or none (an older state file): nothing to read again.
    expect(turnsToRead([a, later], read, markOf(a)).turns).toEqual([]);
    expect(turnsToRead([a, later], read, undefined).turns).toEqual([]);
  });

  it('a short final answer is read again: the floor for unread turns does not hold it back', () => {
    const read = new Set([turnKey(a), turnKey(b)]);
    const worth = (t: { answer: string }) => t.answer.trim().length >= 40;
    const shipped = { ...b, answer: 'Both passed. Shipped.' };
    expect(turnsToRead([a, shipped], read, markOf(b), worth)).toEqual({ turns: [shipped], again: turnKey(b) });
    // An empty answer is no end state: nothing to read yet.
    expect(turnsToRead([a, { ...b, answer: '' }], read, markOf(b), worth).turns).toEqual([]);
  });

  it('the changed turn is read beside a new turn that came after it, in order', () => {
    const read = new Set([turnKey(a), turnKey(b)]);
    const later = { ...b, answer: 'Both passed. Shipped.' };
    const c = turn('теперь добавь кнопку повторного воспроизведения', 'Добавил кнопку повтора, она проигрывает последнее слово ещё раз.');
    const worth = (t: { answer: string }) => t.answer.trim().length >= 40;
    expect(turnsToRead([a, later, c], read, markOf(b), worth)).toEqual({ turns: [later, c], again: turnKey(b) });
    // Unchanged: only the new turn.
    expect(turnsToRead([a, b, c], read, markOf(b), worth)).toEqual({ turns: [c] });
  });

  it('reads a saved mark back only when it is one', () => {
    expect(readMark(markOf(a))).toEqual(markOf(a));
    expect(readMark({ key: 1 })).toBeUndefined();
    expect(readMark(undefined)).toBeUndefined();
  });
});
