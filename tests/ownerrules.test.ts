import { describe, expect, it } from 'vitest';

import { addRules, extractRules, newOwnerRules, pickRules, RULES_MARK, withOwnerRules, type OwnerRulesConfig, type OwnerRulesState } from '../hooks/lib/ownerrules.ts';
import { isRule, ownWords } from '../hooks/lib/ownerrulesfilter.ts';

const HOUR = 3_600_000;
const rules: OwnerRulesConfig = { enabled: true, maxLines: 5, maxChars: 600, maxAgeHours: 6, maxMessages: 8 };
const texts = (s: OwnerRulesState): string[] => s.rules.map((r) => r.text);

describe('owner rules: what is taken', () => {
  it('takes the sentences with a constraint word, Russian and English', () => {
    const ru = 'Сделай лендинг. Только на React, без Next. Не нужно тестов для моков. Нельзя трогать backend.';
    expect(extractRules(ru)).toEqual(['Только на React, без Next.', 'Не нужно тестов для моков.', 'Нельзя трогать backend.']);
    const en = 'Never push to main. Use only the API we agreed on. Please do not install packages. Looks good.';
    expect(extractRules(en)).toEqual(['Never push to main.', 'Use only the API we agreed on.', 'Please do not install packages.']);
  });

  it('keeps the real constraints of the replay', () => {
    const real = [
      'Обучение нам не нужно!',
      'Нужно работать только через конструктор!',
      'Только тесты запускать не нужно так часто, запускай именно когда есть большой прогресс и нужно проверить.',
      'Ничего менять или исправлять не нужно',
      'Делать ui для тех у которых его нету не нужно',
      'Код анализировать не нужно, только именно работу и тд.',
      'Если это какой-то обход то не нужно его делать',
      'Только полный отчет пришли после поверок',
      'Картинки и начальные сцены генерировать не нужно, просто дай промпт и я его передам чату.',
      'Если ты сейчас исследуешь qwen, чтобы что-то узнать, то хорошо, но развивать не нужно.',
    ];
    for (const t of real) expect(extractRules(t), t).toEqual([t]);
  });

  it('drops the noise of the replay: questions, "не только", "только что", "только начал", "то, что не нужно"', () => {
    const noise = [
      'Работа идет только для скелетона?',
      'Это относится не только к fable режиму?',
      'Хорошо, ты же понимаешь, что qwen дальше развивать не нужно?',
      'Я только начал тест.',
      'Так же когда появляется в кадре, то он только начинает походку, а не уже набрал разгон и идет.',
      'Нам нужно использовать не только codex как подрядчика.',
      'Это нужно и тебе тоже, а не только мне.',
      'Я только что проверил, всё открылось.',
      'Останови то что не нужно!',
      'И закрой то что не нужно',
      'Проверь что еще нужно, а что нет и закрой/останови то что не нужно',
      'И так же проверь скриншот, тебе нужно не забывать все это останавливать когда оно не нужно',
    ];
    for (const t of noise) expect(extractRules(t), t).toEqual([]);
  });

  it('keeps a sentence whose other marker still holds after a cut phrase', () => {
    expect(isRule('Не только тесты: никогда не пушь, только локально.', true)).toBe(true);
  });

  it('drops English lines when the owner writes Russian, and lines over 140 characters', () => {
    expect(extractRules('Сделай так. Do not commit, push, switch branches or stash in either one unless the owner asks.')).toEqual([]);
    const long = `Только ${'очень '.repeat(30)}длинное предложение.`;
    expect(long.length).toBeGreaterThan(140);
    expect(extractRules(long)).toEqual([]);
  });

  it('reads past pasted, injected and code blocks, and skips the rest of a long message', () => {
    const pasted = 'Продолжай. Только выставлять веса без градиента. Вот еще раз!\n<pasted_content id="c628">\nТолько так и никак иначе. Never use a database.\n</pasted_content id="c628">';
    expect(extractRules(pasted)).toEqual(['Только выставлять веса без градиента.']);
    expect(extractRules('Отлично, вот:\n<pasted_content id="b4f4">\nОни сделаны только на безлимите.\n</pasted_content id="b4f4">\nСделай видео.')).toEqual([]);
    expect(extractRules('<system-reminder>Only use X.</system-reminder> Нельзя трогать main.')).toEqual(['Нельзя трогать main.']);
    expect(extractRules('Смотри:\n```\n// only here\n```\nНельзя менять API.')).toEqual(['Нельзя менять API.']);
    expect(extractRules(`Только React. ${'Текст спецификации. '.repeat(90)}`)).toEqual([]);
  });

  it('takes nothing from a task notification or hook text', () => {
    expect(ownWords('<task-notification><summary>Agent done</summary>Only the API changed.</task-notification>')).toBeUndefined();
    expect(extractRules('[jev-governor:getctx-brief] Only this.')).toEqual([]);
    expect(extractRules('<system-reminder>never stop</system-reminder>')).toEqual([]);
  });

  it('ignores words that only contain a marker and system text', () => {
    expect(extractRules('Это ответственность разработчика. <system>never</system> Lonely planet and nevertheless fine.')).toEqual([]);
  });
});

describe('owner rules: the session list', () => {
  it('keeps the newest, without repeats, at most 20', () => {
    const s = newOwnerRules();
    for (let i = 0; i < 25; i++) addRules(s, `Only rule number ${i} please.`, i);
    expect(s.rules).toHaveLength(20);
    expect(texts(s)[19]).toBe('Only rule number 24 please.');
    addRules(s, 'Only rule number 10 please.', 30);
    expect(s.rules).toHaveLength(20);
    expect(texts(s)[19]).toBe('Only rule number 10 please.');
    expect(s.messages).toBe(26);
  });

  it('drops English lines of an English message once most of the session is Russian', () => {
    const s = newOwnerRules();
    addRules(s, 'Нельзя трогать backend.', 0);
    addRules(s, 'Сделай форму входа.', 0);
    addRules(s, 'Never push to main.', 0);
    expect(texts(s)).toEqual(['Нельзя трогать backend.']);
    const en = newOwnerRules();
    addRules(en, 'Never push to main.', 0);
    expect(texts(en)).toEqual(['Never push to main.']);
  });

  it('hands on the newest 5 lines in 600 characters, in the order said', () => {
    const s = newOwnerRules();
    for (let i = 0; i < 8; i++) addRules(s, `Only rule ${i}.`, 0);
    expect(pickRules(s, rules, 0)).toEqual(texts(s).slice(3));
    const big = newOwnerRules();
    addRules(big, 'Only aa.', 0);
    addRules(big, `Only ${'b'.repeat(130)}.`, 0);
    addRules(big, `Only ${'c'.repeat(130)}.`, 0);
    expect(pickRules(big, { ...rules, maxChars: 200 }, 0)).toEqual([texts(big)[2]]);
  });

  it('carries only rules of the last 8 owner messages and the last 6 hours, whichever is fewer', () => {
    const s = newOwnerRules();
    addRules(s, 'Нельзя трогать backend.', 0);
    for (let i = 0; i < 7; i++) addRules(s, 'Сделай следующий шаг.', HOUR);
    expect(pickRules(s, rules, HOUR)).toEqual(['Нельзя трогать backend.']);
    addRules(s, 'Дальше.', HOUR);
    expect(pickRules(s, rules, HOUR)).toEqual([]);
    const t = newOwnerRules();
    addRules(t, 'Нельзя трогать backend.', 0);
    expect(pickRules(t, rules, 6 * HOUR)).toEqual(['Нельзя трогать backend.']);
    expect(pickRules(t, rules, 6 * HOUR + 1)).toEqual([]);
    expect(pickRules(t, { ...rules, maxAgeHours: 0, maxMessages: 0 }, 99 * HOUR)).toEqual(['Нельзя трогать backend.']);
  });

  it('appends the rules after the prompt, once', () => {
    const s = newOwnerRules();
    addRules(s, 'Только React. Никогда не трогай backend, нельзя.', 0);
    const out = withOwnerRules('Build the page.', s, rules, 0);
    expect(out.startsWith('Build the page.')).toBe(true);
    expect(out).toContain(RULES_MARK);
    expect(out).toContain('- Только React.\n- Никогда не трогай backend, нельзя.');
    expect(withOwnerRules(out, s, rules, 0)).toBe(out);
  });

  it('leaves the prompt alone with no rules, when off, at zero lines or when stale', () => {
    const s = newOwnerRules();
    expect(withOwnerRules('Task', s, rules, 0)).toBe('Task');
    addRules(s, 'Only a here.', 0);
    expect(withOwnerRules('Task', s, { ...rules, enabled: false }, 0)).toBe('Task');
    expect(withOwnerRules('Task', s, { ...rules, maxLines: 0 }, 0)).toBe('Task');
    expect(withOwnerRules('Task', s, rules, 7 * HOUR)).toBe('Task');
  });
});
