import { describe, expect, it } from 'vitest';

import { careWord, liftForCare } from '../hooks/lib/care.ts';
import { resolveConfig } from '../hooks/lib/config.ts';
import { chooseEffort, decideMain, type Signals } from '../hooks/lib/router.ts';

const cfg = resolveConfig({ router: { mainDowngrade: true, minEffort: 'low' } });
const ladder = resolveConfig({ router: { mainDowngrade: true, mainUpgradeRiskyOnly: true, minEffort: 'low' } });

function signals(over: Partial<Signals> = {}): Signals {
  return { pStrong: 0.5, effortExpected: 0, effortConfidence: 0.9, risky: 0, continuation: 0, newTopic: 0, ...over };
}

const warmOpus = { freeSwitch: false, contextTokens: 60_000, pressure: 0 as const, currentTier: 'strong' as const };
const warmSonnet = { ...warmOpus, currentTier: 'standard' as const, contextTokens: 120_000 };

describe('care words', () => {
  it('finds Russian and English care words from a word start', () => {
    for (const t of ['Проверь все очень внимательно', 'ты ошибаешься', 'это не то, что я просил', 'do an analysis', 'be careful', 'please double-check it']) {
      expect(careWord(t), t).toBeDefined();
    }
  });

  it('does not fire on ordinary text, or on "не только"', () => {
    for (const t of ['добавь кнопку', 'не только это', 'rename the variable', 'go on']) expect(careWord(t), t).toBeUndefined();
  });

  it('lifts a kept decision only for a care word, and never lowers it', () => {
    expect(liftForCare({ effort: 'low' as const }, 'проверь', cfg).effort).toBe('high');
    expect(liftForCare({ effort: 'low' as const }, 'добавь кнопку', cfg).effort).toBe('low');
    expect(liftForCare({ effort: 'max' as const }, 'проверь', cfg).effort).toBe('max');
  });
});

describe('a care turn is never moved down', () => {
  const easy = signals({ pStrong: 0.05 });

  it('moves down on an easy turn when nothing asks for care (control)', () => {
    const d = decideMain(easy, { ...warmOpus, text: 'rename the variable' }, cfg);
    expect(d.tier).toBe('standard');
  });

  it('stays on opus when the correction signal is 0.6 or more', () => {
    const d = decideMain(signals({ pStrong: 0.05, correction: 0.6 }), { ...warmOpus, text: 'rename' }, cfg);
    expect(d).toMatchObject({ tier: 'strong', switched: false });
    expect(d.reasons.join()).toContain('care turn (correction 0.60)');
    expect(decideMain(signals({ pStrong: 0.05, correction: 0.59 }), warmOpus, cfg).tier).toBe('standard');
  });

  it('stays on opus on a care word, even on a cold cache', () => {
    for (const text of ['Проверь все очень внимательно', 'careful please', 'сделай анализ', 'double-check this']) {
      const d = decideMain(easy, { ...warmOpus, freeSwitch: true, text }, cfg);
      expect(d.tier, text).toBe('strong');
      expect(d.reasons.join(), text).toContain('care word');
    }
  });

  it('is not a follow-up even if Jev calls it a continuation', () => {
    const d = decideMain(signals({ pStrong: 0.05, continuation: 0.9 }), { ...warmOpus, previous: { tier: 'standard', effort: 'low' }, text: 'проверь' }, cfg);
    expect(d.reasons.join()).not.toContain('follow-up');
    expect(d.effort).toBe('high');
  });

  it('the thresholds are config values', () => {
    const strict = resolveConfig({ router: { mainDowngrade: true, careCorrectionAt: 0.9, careWords: ['xyzzy'] } });
    expect(decideMain(signals({ pStrong: 0.05, correction: 0.7 }), { ...warmOpus, text: 'проверь' }, strict).tier).toBe('standard');
    expect(decideMain(signals({ pStrong: 0.05 }), { ...warmOpus, text: 'xyzzy' }, strict).tier).toBe('strong');
  });
});

describe('warm-cache keep does not hold a weaker model', () => {
  it('upgrades at P(opus) 0.7 or more with the model ladder on', () => {
    const d = decideMain(signals({ pStrong: 0.85 }), warmSonnet, ladder);
    expect(d).toMatchObject({ tier: 'strong', switched: true });
    expect(d).not.toHaveProperty('ladderHint');
    expect(decideMain(signals({ pStrong: 0.7 }), warmSonnet, ladder).tier).toBe('strong');
  });

  it('still keeps below 0.7, and the threshold is a config value', () => {
    expect(decideMain(signals({ pStrong: 0.65 }), warmSonnet, ladder).tier).toBe('standard');
    const high = resolveConfig({ router: { mainUpgradeRiskyOnly: true, warmUpgradeAt: 0.9 } });
    expect(decideMain(signals({ pStrong: 0.85 }), warmSonnet, high)).toMatchObject({ tier: 'standard', ladderHint: true });
  });

  it('upgrades through the settle wait too', () => {
    const settling = { ...warmSonnet, contextTokens: 10_000, turnsSinceSwitch: 1 };
    expect(decideMain(signals({ pStrong: 0.65 }), settling, cfg).tier).toBe('standard');
    expect(decideMain(signals({ pStrong: 0.75 }), settling, cfg).tier).toBe('strong');
  });

  it('a budget pressure raises the bar', () => {
    expect(decideMain(signals({ pStrong: 0.75 }), { ...warmSonnet, pressure: 2 }, ladder).tier).toBe('standard');
  });
});

describe('effort floor', () => {
  it('a correction or care word gives at least high', () => {
    const d = decideMain(signals({ correction: 0.82, effortExpected: 0 }), { ...warmOpus, text: 'не то' }, cfg);
    expect(d.effort).toBe('high');
    expect(d.reasons.join()).toContain('care (');
    expect(decideMain(signals({ effortExpected: 0 }), { ...warmOpus, text: 'be careful' }, cfg).effort).toBe('high');
    expect(decideMain(signals({ effortExpected: 0 }), { ...warmOpus, text: 'be quick' }, cfg).effort).toBe('low');
  });

  it('keeps a higher chosen effort', () => {
    expect(decideMain(signals({ correction: 0.9, effortExpected: 3 }), warmOpus, cfg).effort).toBe('xhigh');
  });

  it('"Jev unsure" falls back to baseEffort, not to a low earlier effort', () => {
    const unsure = signals({ effortConfidence: 0.1 });
    const d = decideMain(unsure, { ...warmOpus, previous: { tier: 'strong', effort: 'low' }, text: 'rename' }, cfg);
    expect(d.effort).toBe('medium');
    expect(d.reasons.join()).toContain('Jev unsure');
    // A higher earlier effort is still carried over.
    expect(decideMain(unsure, { ...warmOpus, previous: { tier: 'strong', effort: 'xhigh' } }, cfg).effort).toBe('xhigh');
    const base = resolveConfig({ router: { baseEffort: 'high', minEffort: 'low' } });
    expect(decideMain(unsure, { ...warmOpus, previous: { tier: 'strong', effort: 'low' } }, base).effort).toBe('high');
  });

  it('a care turn with Jev unsure is at least high', () => {
    const d = decideMain(signals({ effortConfidence: 0.1, correction: 0.82 }), { ...warmOpus, previous: { tier: 'strong', effort: 'low' } }, cfg);
    expect(d.effort).toBe('high');
  });

  it('chooseEffort without care is unchanged', () => {
    expect(chooseEffort(signals({ effortExpected: 0 }), 0, cfg, [])).toBe('low');
  });
});
