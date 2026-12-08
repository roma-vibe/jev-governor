import { describe, expect, it } from 'vitest';

import { parseChatFable, readChatFable, resolveConfig, withChatFable } from '../hooks/lib/config.ts';
import { modelLabel } from '../hooks/lib/providers.ts';
import { addStepUsage, archiveOf, learnTurn, noteToolResult, S, stepKey, turnUsageParts } from '../hooks/mod/state.ts';
import {
  abHalf,
  capEffort,
  capSubagentEffort,
  chooseEffort,
  decideMain,
  decideSubagent,
  escalate,
  fallbackDecision,
  fixedModel,
  looksLikeReading,
  isShortFollowUp,
  LADDER_HINT,
  mainQuestions,
  readSignals,
  subagentQuestions,
  switchEconomics,
  tierOf,
  type Signals,
} from '../hooks/lib/router.ts';

/** The defaults, with the main chat's move down to Sonnet switched on (off by default since 0.3.18). */
const cfg = resolveConfig({ router: { mainDowngrade: true } });

function signals(over: Partial<Signals> = {}): Signals {
  return { pStrong: 0.5, effortExpected: 1, effortConfidence: 0.9, risky: 0, continuation: 0, newTopic: 0, ...over };
}

describe('readSignals', () => {
  it('averages P(strong) over both option orders and reads the effort score', () => {
    const s = readSignals({
      tier_a: { choice: 'standard', confidence: 0.6, probabilities: { standard: 0.7, strong: 0.3 } },
      tier_b: { choice: 'strong', confidence: 0.6, probabilities: { strong: 0.5, standard: 0.5 } },
      effort: { score: 2, confidence: 0.9, probabilities: { '1': 0.2, '2': 0.8 } },
      risky: { noul: 0.1 },
      continuation: { noul: 0.05 },
      new_topic: { noul: 0.85 },
    });
    expect(s?.pStrong).toBeCloseTo(0.4);
    expect(s?.effortExpected).toBeCloseTo(1.8);
    expect(s?.risky).toBe(0.1);
    expect(s?.newTopic).toBe(0.85);
  });

  it('reads a missing new_topic answer as 0', () => {
    const s = readSignals({ tier_a: { choice: 'strong', confidence: 0.6, probabilities: { strong: 0.6, standard: 0.4 } } });
    expect(s?.newTopic).toBe(0);
  });

  it('is undefined without tier answers', () => {
    expect(readSignals({ risky: { noul: 0.2 } })).toBeUndefined();
  });
});

describe('decideMain', () => {
  const base = { freeSwitch: false, contextTokens: 120_000, pressure: 0 as const };

  it('downgrades opus to sonnet only where the cache is cold or small', () => {
    const easy = signals({ pStrong: 0.05 });
    expect(decideMain(easy, { ...base, currentTier: 'strong' }, cfg).tier).toBe('strong');
    expect(decideMain(easy, { ...base, currentTier: 'strong', freeSwitch: true }, cfg).tier).toBe('standard');
    expect(decideMain(easy, { ...base, currentTier: 'strong', contextTokens: 10_000 }, cfg).tier).toBe('standard');
  });

  it('upgrades a hard task to opus even with a warm cache when confident', () => {
    const hard = signals({ pStrong: 0.95 });
    const d = decideMain(hard, { ...base, currentTier: 'standard' }, cfg);
    expect(d.tier).toBe('strong');
    expect(d.switched).toBe(true);
  });

  it('needs a cold or small cache for a moderate upgrade', () => {
    const mid = signals({ pStrong: 0.65 });
    expect(decideMain(mid, { ...base, currentTier: 'standard' }, cfg).tier).toBe('standard');
    expect(decideMain(mid, { ...base, currentTier: 'standard', freeSwitch: true }, cfg).tier).toBe('strong');
  });

  it('settles after a switch: no switch back on a warm cache for settleTurns turns, unless clear or risky', () => {
    const easy = signals({ pStrong: 0.05 });
    const small = { ...base, contextTokens: 10_000 };
    const settling = decideMain(easy, { ...small, currentTier: 'strong', turnsSinceSwitch: 1 }, cfg);
    expect(settling.tier).toBe('strong');
    expect(settling.reasons.join()).toContain('settling');
    expect(decideMain(easy, { ...small, currentTier: 'strong', turnsSinceSwitch: 3 }, cfg).tier).toBe('standard');
    // After a compaction (cache cold, reasoning summarized) there is nothing to lose.
    expect(decideMain(easy, { ...small, currentTier: 'strong', turnsSinceSwitch: 0, freeSwitch: true }, cfg).tier).toBe('standard');
    // A moderate upgrade waits; a clear one or a risky task does not.
    expect(decideMain(signals({ pStrong: 0.65 }), { ...small, currentTier: 'standard', turnsSinceSwitch: 1 }, cfg).tier).toBe('standard');
    expect(decideMain(signals({ pStrong: 0.97 }), { ...small, currentTier: 'standard', turnsSinceSwitch: 1 }, cfg).tier).toBe('strong');
    expect(decideMain(signals({ pStrong: 0.65, risky: 0.9 }), { ...small, currentTier: 'standard', turnsSinceSwitch: 1 }, cfg).tier).toBe('strong');
  });

  it('never moves a context too large for sonnet', () => {
    const easy = signals({ pStrong: 0.0 });
    const d = decideMain(easy, { ...base, currentTier: 'strong', freeSwitch: true, contextTokens: 400_000 }, cfg);
    expect(d.tier).toBe('strong');
  });

  it('keeps the previous decision for a follow-up', () => {
    const d = decideMain(
      signals({ continuation: 0.9, pStrong: 0.0 }),
      { ...base, currentTier: 'strong', freeSwitch: true, previous: { tier: 'strong', effort: 'xhigh' } },
      cfg,
    );
    expect(d).toMatchObject({ tier: 'strong', effort: 'xhigh', switched: false });
  });

  it('changes nothing for a bare follow-up without a previous decision', () => {
    const d = decideMain(signals({ continuation: 0.97, pStrong: 0.0, effortExpected: 0 }), { ...base, currentTier: 'strong', freeSwitch: true }, cfg);
    expect(d).toMatchObject({ tier: 'strong', keepEffort: true, switched: false });
  });

  it('says why it keeps opus', () => {
    const d = decideMain(signals({ pStrong: 0.57, risky: 0.75 }), { ...base, currentTier: 'strong', freeSwitch: true }, cfg);
    expect(d.reasons.join()).toContain('kept opus: risky');
    const e = decideMain(signals({ pStrong: 0.5 }), { ...base, currentTier: 'strong', freeSwitch: true }, cfg);
    expect(e.reasons.join()).toContain('kept opus: P(sonnet)=0.50');
  });

  it('risky work goes to opus with at least high effort', () => {
    const d = decideMain(
      signals({ pStrong: 0.56, risky: 0.9, effortExpected: 0 }),
      { ...base, currentTier: 'standard' },
      cfg,
    );
    expect(d.tier).toBe('strong');
    expect(d.effort).toBe('high');
  });

  it('budget pressure raises the upgrade bar and eases downgrades', () => {
    const mid = signals({ pStrong: 0.6 });
    expect(decideMain(mid, { ...base, currentTier: 'standard', freeSwitch: true }, cfg).tier).toBe('strong');
    expect(decideMain(mid, { ...base, currentTier: 'standard', freeSwitch: true, pressure: 2 }, cfg).tier).toBe(
      'standard',
    );
    const lean = signals({ pStrong: 0.4 });
    expect(decideMain(lean, { ...base, currentTier: 'strong', freeSwitch: true }, cfg).tier).toBe('strong');
    expect(decideMain(lean, { ...base, currentTier: 'strong', pressure: 3, contextTokens: 100_000 }, cfg).tier).toBe(
      'standard',
    );
    // Critical pressure lowers the bar on P(sonnet), not on money: a rewrite that does not pay back
    // spends the very limit that is short.
    const costly = decideMain(lean, { ...base, currentTier: 'strong', pressure: 3, contextTokens: 170_000 }, cfg);
    expect(costly.tier).toBe('strong');
    expect(costly.reasons.join(' ')).toContain('kept opus');
  });

  it('by default never moves the main chat down to sonnet, and still moves it up to opus', () => {
    const plain = resolveConfig(undefined);
    expect(plain.router.mainDowngrade).toBe(false);
    const easy = signals({ pStrong: 0.05 });
    for (const ctx of [{ freeSwitch: true }, { contextTokens: 10_000 }, { pressure: 3 as const, contextTokens: 100_000 }]) {
      const d = decideMain(easy, { ...base, currentTier: 'strong', ...ctx }, plain);
      expect(d).toMatchObject({ tier: 'strong', switched: false });
      expect(d.reasons.join()).toContain('moving the main chat to sonnet is off');
    }
    // A chat the person started on Sonnet stays there for easy work and goes up for hard work.
    expect(decideMain(easy, { ...base, currentTier: 'standard', freeSwitch: true }, plain).tier).toBe('standard');
    expect(decideMain(signals({ pStrong: 0.95 }), { ...base, currentTier: 'standard' }, plain).tier).toBe('strong');
    // The effort is still chosen.
    expect(decideMain(signals({ pStrong: 0.05, effortExpected: 3 }), { ...base, currentTier: 'strong', freeSwitch: true }, plain).effort).toBe('xhigh');
  });

  it('leaves the model alone when model routing is off', () => {
    const off = resolveConfig({ router: { mainModel: false } });
    const d = decideMain(signals({ pStrong: 0.0 }), { ...base, currentTier: 'strong', freeSwitch: true }, off);
    expect(d.tier).toBe('strong');
  });
});

describe('decideMain with mainUpgradeRiskyOnly (model ladder)', () => {
  const base = { freeSwitch: false, contextTokens: 120_000, pressure: 0 as const, currentTier: 'standard' as const };
  const ladder = resolveConfig({ router: { mainDowngrade: true, mainUpgradeRiskyOnly: true, warmUpgradeAt: 1 } });
  const hard = signals({ pStrong: 0.95 });

  it('keeps the old rule with the key off: a hard turn moves up on a warm cache, no hint', () => {
    expect(cfg.router.mainUpgradeRiskyOnly).toBe(false);
    const d = decideMain(hard, base, cfg);
    expect(d).toMatchObject({ tier: 'strong', switched: true });
    expect(d).not.toHaveProperty('ladderHint');
    expect(decideMain(hard, base, resolveConfig({ router: { mainUpgradeRiskyOnly: false } })).tier).toBe('strong');
  });

  it('on a warm cache a hard but not risky turn stays on sonnet and carries the hint', () => {
    const d = decideMain(hard, base, ladder);
    expect(d).toMatchObject({ tier: 'standard', switched: false, ladderHint: true });
    expect(d.reasons.join()).toContain('model ladder');
  });

  it('on a warm cache a risky turn still moves up, without the hint', () => {
    const d = decideMain(signals({ pStrong: 0.7, risky: 0.9 }), base, ladder);
    expect(d).toMatchObject({ tier: 'strong', switched: true });
    expect(d).not.toHaveProperty('ladderHint');
    // Risky, but P(strong) below upgradeAt: not enough to move.
    expect(decideMain(signals({ pStrong: 0.2, risky: 0.9 }), base, ladder)).toMatchObject({ tier: 'standard' });
  });

  it('gives no hint for an easy turn, or when the chat is already on opus', () => {
    expect(decideMain(signals({ pStrong: 0.3 }), base, ladder)).not.toHaveProperty('ladderHint');
    expect(decideMain(hard, { ...base, currentTier: 'strong' }, ladder)).not.toHaveProperty('ladderHint');
  });

  it('at a cheap switch point (cold cache, small context) behaves as before: hard turns move up, no hint', () => {
    for (const ctx of [{ freeSwitch: true }, { contextTokens: 10_000 }]) {
      const d = decideMain(hard, { ...base, ...ctx }, ladder);
      expect(d).toMatchObject({ tier: 'strong', switched: true });
      expect(d).not.toHaveProperty('ladderHint');
    }
    const mid = signals({ pStrong: 0.65 });
    expect(decideMain(mid, { ...base, freeSwitch: true }, ladder).tier).toBe('strong');
    expect(decideMain(mid, base, ladder)).toMatchObject({ tier: 'standard' });
    expect(decideMain(mid, base, ladder)).not.toHaveProperty('ladderHint');
  });

  it('exports the hint text', () => {
    expect(LADDER_HINT.startsWith('<ladder-note>This turn looks hard. Stay on this model')).toBe(true);
    expect(LADDER_HINT.endsWith('would throw away its prompt cache.</ladder-note>')).toBe(true);
    expect(LADDER_HINT).toContain('(Agent with model "opus")');
  });
});

describe('effort', () => {
  it('follows a confident score, falls back when unsure, caps under pressure', () => {
    expect(chooseEffort(signals({ effortExpected: 3.2 }), 0, cfg, [])).toBe('xhigh');
    expect(chooseEffort(signals({ effortExpected: 3.2, effortConfidence: 0.2 }), 0, cfg, [])).toBe('medium');
    expect(chooseEffort(signals({ effortExpected: 4 }), 2, cfg, [])).toBe('high');
    expect(chooseEffort(signals({ effortExpected: 4 }), 3, cfg, [])).toBe('medium');
    expect(chooseEffort(signals({ effortExpected: 0, risky: 0.95 }), 3, cfg, [])).toBe('high');
  });

  it('rounds up between levels and never goes below medium by default', () => {
    expect(chooseEffort(signals({ effortExpected: 1.4 }), 0, cfg, [])).toBe('high');
    expect(chooseEffort(signals({ effortExpected: 0.1 }), 0, cfg, [])).toBe('medium');
    const lowAllowed = resolveConfig({ router: { minEffort: 'low' } });
    expect(chooseEffort(signals({ effortExpected: 0.1 }), 0, lowAllowed, [])).toBe('low');
  });

  it('respects configured bounds and escalates within them', () => {
    const bounded = resolveConfig({ router: { minEffort: 'medium', maxEffort: 'high' } });
    expect(chooseEffort(signals({ effortExpected: 0 }), 0, bounded, [])).toBe('medium');
    expect(chooseEffort(signals({ effortExpected: 4 }), 0, bounded, [])).toBe('high');
    expect(escalate('medium', 1, cfg)).toBe('high');
    expect(escalate('max', 2, cfg)).toBe('max');
    // Budget pressure caps the raise at its own cap, never below the chosen effort.
    expect(escalate('high', 2, cfg, 2)).toBe('high');
    expect(escalate('medium', 2, cfg, 2)).toBe('high');
    expect(escalate('high', 2, cfg, 3)).toBe('high');
    expect(escalate('high', 2, cfg, 1)).toBe('max');
  });
});

describe('decideSubagent', () => {
  it('chooses by P(strong) with a higher bar for search agents', () => {
    expect(decideSubagent(signals({ pStrong: 0.6 }), { pressure: 0, subagentType: 'general-purpose' }, cfg).tier).toBe(
      'strong',
    );
    expect(decideSubagent(signals({ pStrong: 0.6 }), { pressure: 0, subagentType: 'Explore' }, cfg).tier).toBe(
      'standard',
    );
  });

  it('does not send a read-only subagent to opus just because the task is risky', () => {
    const risky = signals({ pStrong: 0.15, risky: 0.81, effortExpected: 1 });
    const explore = decideSubagent(risky, { pressure: 0, subagentType: 'Explore' }, cfg);
    expect(explore).toMatchObject({ tier: 'standard', effort: 'high' });
    const reviewer = decideSubagent(risky, { pressure: 0, subagentType: 'general-purpose', readOnly: true }, cfg);
    expect(reviewer.tier).toBe('standard');
    const writer = decideSubagent(risky, { pressure: 0, subagentType: 'general-purpose' }, cfg);
    expect(writer.tier).toBe('strong');
  });

  it('sends an easy read-only subagent to the light model, but never a writer or a risky or harder task', () => {
    const on = resolveConfig({ router: { lightSubagents: 'on' } });
    const easy = signals({ pStrong: 0.05, effortExpected: 0 });
    const explore = decideSubagent(easy, { pressure: 0, subagentType: 'Explore' }, on);
    expect(explore).toMatchObject({ tier: 'standard', light: true });
    expect(explore.reasons.join(' ')).toContain('light model (used)');
    expect(decideSubagent(easy, { pressure: 0, subagentType: 'general-purpose', readOnly: true }, on).light).toBe(true);
    // It can edit: reading is not all it does.
    expect(decideSubagent(easy, { pressure: 0, subagentType: 'general-purpose' }, on).light).toBeUndefined();
    // Opus may be needed, the task is risky, or it needs real thinking.
    expect(decideSubagent(signals({ pStrong: 0.3 }), { pressure: 0, subagentType: 'Explore' }, on).light).toBeUndefined();
    expect(decideSubagent(signals({ pStrong: 0.05, risky: 0.9 }), { pressure: 0, subagentType: 'Explore' }, on).light).toBeUndefined();
    expect(decideSubagent(signals({ pStrong: 0.05, effortExpected: 3 }), { pressure: 0, subagentType: 'Explore' }, on).light).toBeUndefined();
    // An agent that pins its tier keeps it; off never marks one.
    expect(decideSubagent(easy, { pressure: 0, subagentType: 'Explore', pinnedTier: 'standard' }, on).light).toBeUndefined();
    const off = resolveConfig({ router: { lightSubagents: 'off' } });
    expect(decideSubagent(easy, { pressure: 0, subagentType: 'Explore' }, off).light).toBeUndefined();
  });

  it('honours an agent pinned tier and effort', () => {
    const d = decideSubagent(
      signals({ pStrong: 0.0 }),
      { pressure: 0, subagentType: 'jev-governor:x', pinnedTier: 'strong', pinnedEffort: 'low' },
      cfg,
    );
    expect(d).toMatchObject({ tier: 'strong', effort: 'low' });
  });
});

describe('Fable mode', () => {
  // Helpers pinned too: the mode as it was before `fable.helpers` (tests/fablehelpers.test.ts has the routed default).
  const fable = resolveConfig({ fable: { enabled: true, helpers: 'fable' } });
  const effort = (score: number) => ({ score, confidence: 0.9, probabilities: { [String(score)]: 1 } });

  it('is off by default, names Fable 5.2 and keeps a model set by hand', () => {
    expect(cfg.fable).toEqual({ enabled: false, advisor: false, model: 'claude-fable-5-2', maxEffort: 'max', helpers: 'routed' });
    expect(fixedModel(cfg)).toBeUndefined();
    expect(fixedModel(fable)).toBe('claude-fable-5-2');
    expect(fixedModel(resolveConfig({ fable: { enabled: true, model: ' claude-fable-5-3 ' } }))).toBe('claude-fable-5-3');
    expect(resolveConfig({ fable: { enabled: 'yes', model: '', maxEffort: 'huge' } }).fable).toEqual({ enabled: false, advisor: false, model: 'claude-fable-5-2', maxEffort: 'max', helpers: 'routed' });
  });

  it('stops every effort at the mode\'s maximum, and only while the mode is on', () => {
    const ctx = { currentTier: 'strong' as const, freeSwitch: true, contextTokens: 10_000, pressure: 0 as const };
    const capped = resolveConfig({ fable: { enabled: true, maxEffort: 'high' } });
    // Jev's choice, the risk floor, an escalation and the fallback.
    expect(decideMain(signals({ effortExpected: 4, effortOnly: true }), ctx, capped).effort).toBe('high');
    expect(decideMain(signals({ effortExpected: 1, effortOnly: true }), ctx, capped).effort).toBe('medium');
    expect(escalate('high', 2, capped)).toBe('high');
    const medium = resolveConfig({ fable: { enabled: true, maxEffort: 'medium' } });
    expect(decideMain(signals({ effortExpected: 0, risky: 0.9, effortOnly: true }), ctx, medium).effort).toBe('medium');
    expect(fallbackDecision('strong', 'Jev unavailable', medium).effort).toBe('medium');
    // A specialist's pinned effort, and an effort nobody routed.
    const pinned = decideSubagent(signals({ effortOnly: true }), { pressure: 0, subagentType: 'jev-governor:x', pinnedEffort: 'max' }, capped);
    expect(pinned.effort).toBe('high');
    expect(pinned.reasons.join(' ')).toContain('maximum');
    expect(capEffort('xhigh', capped)).toBe('high');
    expect(capEffort('low', capped)).toBe('low');
    expect(capEffort(undefined, capped)).toBeUndefined();
    // Below router.minEffort (medium) the maximum wins.
    const low = resolveConfig({ fable: { enabled: true, maxEffort: 'low' } });
    expect(decideMain(signals({ effortExpected: 3, effortOnly: true }), ctx, low).effort).toBe('low');
    // router.maxEffort still holds when it is the lower one.
    const both = resolveConfig({ fable: { enabled: true, maxEffort: 'xhigh' }, router: { maxEffort: 'high' } });
    expect(decideMain(signals({ effortExpected: 4, effortOnly: true }), ctx, both).effort).toBe('high');
    // Mode off: the setting does nothing.
    const off = resolveConfig({ fable: { enabled: false, maxEffort: 'low' } });
    expect(decideMain(signals({ pStrong: 0.9, effortExpected: 3 }), ctx, off).effort).toBe('xhigh');
    expect(capEffort('xhigh', off)).toBe('xhigh');
  });

  it('asks Jev for the effort and not for the tier', () => {
    expect(Object.keys(mainQuestions(true))).toEqual(['effort', 'risky', 'continuation', 'new_topic', 'correction']);
    expect(Object.keys(subagentQuestions(true))).toEqual(['effort', 'risky']);
    expect(Object.keys(mainQuestions())).toContain('tier_a');
    const read = readSignals({ effort: effort(3), risky: { noul: 0.1 }, new_topic: { noul: 0.9 } }, true);
    expect(read).toMatchObject({ effortOnly: true, effortExpected: 3, risky: 0.1, newTopic: 0.9 });
    expect(readSignals({}, true)).toBeUndefined();
    // Without the mode the same answers decide nothing: the tier is missing.
    expect(readSignals({ effort: effort(3) })).toBeUndefined();
  });

  it('keeps the main chat where it is and lets only the effort follow the task', () => {
    const ctx = { currentTier: 'strong' as const, freeSwitch: true, contextTokens: 10_000, pressure: 0 as const };
    const easy = decideMain(signals({ pStrong: 0, effortExpected: 1, effortOnly: true }), ctx, fable);
    expect(easy).toMatchObject({ tier: 'strong', effort: 'medium', switched: false });
    expect(easy.reasons.join(' ')).toContain('Fable mode');
    expect(decideMain(signals({ pStrong: 0, effortExpected: 3, effortOnly: true }), ctx, fable).effort).toBe('xhigh');
    // The risk floor and the budget cap still apply.
    expect(decideMain(signals({ effortExpected: 0, risky: 0.9, effortOnly: true }), ctx, fable).effort).toBe('high');
    expect(decideMain(signals({ effortExpected: 4, effortOnly: true }), { ...ctx, pressure: 3 }, fable).effort).toBe('medium');
  });

  it('gives a subagent the effort only: no light model, a pinned effort kept', () => {
    const reader = decideSubagent(signals({ pStrong: 0, effortExpected: 1, effortOnly: true }), { pressure: 0, subagentType: 'Explore' }, fable);
    expect(reader).toMatchObject({ effort: 'medium', switched: false });
    expect(reader.light).toBeUndefined();
    const pinned = decideSubagent(signals({ effortExpected: 3, effortOnly: true }), { pressure: 0, subagentType: 'jev-governor:x', pinnedTier: 'standard', pinnedEffort: 'low' }, fable);
    expect(pinned).toMatchObject({ tier: 'standard', effort: 'low' });
  });
});

describe('a chat\'s own Fable mode (/jevg chat …)', () => {
  it('reads fable, fable:<effort>, default and auto, and nothing else', () => {
    expect(parseChatFable('fable')).toEqual({ on: true });
    expect(parseChatFable('fable:max')).toEqual({ on: true, maxEffort: 'max' });
    expect(parseChatFable(' Fable:High ')).toEqual({ on: true, maxEffort: 'high' });
    expect(parseChatFable('fable low')).toEqual({ on: true, maxEffort: 'low' });
    expect(parseChatFable('default')).toEqual({ on: false, advisor: false });
    expect(parseChatFable('fable:call')).toEqual({ on: false, advisor: true });
    expect(parseChatFable('fable advisor')).toEqual({ on: false, advisor: true });
    expect(parseChatFable('auto')).toBe('auto');
    for (const bad of ['fable:huge', 'fable:', 'fables', 'on', 'off', '']) expect([bad, parseChatFable(bad)]).toEqual([bad, undefined]);
  });

  it('goes over the settings whatever they say, and leaves them alone without a choice', () => {
    const off = resolveConfig({ fable: { maxEffort: 'high' } });
    const on = resolveConfig({ fable: { enabled: true, maxEffort: 'high' } });
    expect(withChatFable(off, undefined)).toBe(off);
    expect(withChatFable(off, { on: true }).fable).toEqual({ enabled: true, advisor: false, model: 'claude-fable-5-2', maxEffort: 'high', helpers: 'routed' });
    expect(withChatFable(off, { on: true, maxEffort: 'max' }).fable.maxEffort).toBe('max');
    expect(withChatFable(on, { on: false }).fable).toEqual({ enabled: false, advisor: false, model: 'claude-fable-5-2', maxEffort: 'high', helpers: 'routed' });
    // Only the fable block differs; the given settings are not changed.
    expect(withChatFable(off, { on: true }).router).toBe(off.router);
    expect(off.fable.enabled).toBe(false);
    expect(fixedModel(withChatFable(off, { on: true }))).toBe('claude-fable-5-2');
    expect(fixedModel(withChatFable(on, { on: false }))).toBeUndefined();
  });

  it('turns Fable on call on or off for the chat, over the settings', () => {
    const call = resolveConfig({ fable: { advisor: true } });
    const off = resolveConfig({});
    expect(off.fable.advisor).toBe(false);
    expect(call.fable.advisor).toBe(true);
    expect(withChatFable(off, { on: false, advisor: true }).fable).toMatchObject({ enabled: false, advisor: true });
    // `default`, and a chat's "off" stored before on call existed, mean no Fable at all.
    expect(withChatFable(call, { on: false, advisor: false }).fable.advisor).toBe(false);
    expect(withChatFable(call, { on: false }).fable.advisor).toBe(false);
    // Everything on Fable keeps the settings' on-call choice for later; it is not used meanwhile.
    expect(withChatFable(call, { on: true }).fable).toMatchObject({ enabled: true, advisor: true });
  });

  it('reads a stored choice back and drops a malformed one', () => {
    expect(readChatFable({ on: true, maxEffort: 'xhigh' })).toEqual({ on: true, maxEffort: 'xhigh' });
    expect(readChatFable({ on: false, maxEffort: 'xhigh' })).toEqual({ on: false });
    expect(readChatFable({ on: false, advisor: true })).toEqual({ on: false, advisor: true });
    expect(readChatFable({ on: true, advisor: true })).toEqual({ on: true });
    expect(readChatFable({ on: true, maxEffort: 'huge' })).toEqual({ on: true });
    expect(readChatFable({ on: 'yes' })).toBeUndefined();
    expect(readChatFable(undefined)).toBeUndefined();
  });
});

describe('memory settings written by an older settings page', () => {
  it('reads the earlier defaults as not chosen, and keeps a value that was set by hand', () => {
    const old = resolveConfig({ memory: { enabled: true, autoSaveCheckModel: 'claude-sonnet-5-5', maxChars: 2500, maxFacts: 12, timeoutMs: 2500 } }).memory;
    expect(old).toMatchObject({ enabled: true, autoSaveCheckModel: 'claude-haiku-5-5', maxChars: 3000, maxFacts: 14, timeoutMs: 4000, autoSaveCheck: 'jev', keyFile: '~/.config/mnema-mcp/config.toml' });
    const own = resolveConfig({ memory: { autoSaveCheckModel: 'claude-opus-5-5', maxChars: 1800, maxFacts: 8, timeoutMs: 6000, personal: 'anna', url: ' http://10.0.0.5:8787 ' } }).memory;
    expect(own).toMatchObject({ autoSaveCheckModel: 'claude-opus-5-5', maxChars: 1800, maxFacts: 8, timeoutMs: 6000, personal: 'anna', url: 'http://10.0.0.5:8787' });
    expect(resolveConfig({ memory: { personal: '../x' } }).memory.personal).toBe('');
    // On unless switched off: without a service it is simply not used.
    expect(resolveConfig(undefined).memory.enabled).toBe(true);
    expect(resolveConfig({ memory: { enabled: false } }).memory.enabled).toBe(false);
  });
});

describe('modelLabel', () => {
  it('names a model id the way people do', () => {
    expect(modelLabel('claude-fable-5-2')).toBe('Fable 5.2');
    expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelLabel('claude-fable-5')).toBe('Fable 5');
    expect(modelLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5');
    expect(modelLabel('fable')).toBe('fable');
  });
});

describe('fallbackDecision', () => {
  it('keeps the tier and takes fallbackEffort within the effort bounds; a pinned effort wins', () => {
    expect(fallbackDecision('strong', 'Jev unavailable', cfg)).toMatchObject({ tier: 'strong', effort: 'high', switched: false });
    expect(fallbackDecision('standard', 'x', cfg, 'low')).toMatchObject({ tier: 'standard', effort: 'low' });
    const capped = resolveConfig({ router: { fallbackEffort: 'xhigh', maxEffort: 'high' } });
    expect(fallbackDecision('strong', 'x', capped).effort).toBe('high');
    expect(fallbackDecision('strong', 'Jev unavailable', cfg).reasons[0]).toContain('(fallback)');
  });
});

describe('looksLikeReading', () => {
  it('matches research-like titles, not build tasks', () => {
    for (const t of ['Research FLUX API', 'Explore the repo', 'Audit auth flow', ' review PR', '#12 Find callers', 'Look up the docs']) expect(looksLikeReading(t)).toBe(true);
    for (const t of ['#4 AI providers+ connectors', 'Wave 0 frontend shell', 'Fix the parser', 'Researcher agent scaffold']) expect(looksLikeReading(t)).toBe(false);
  });
});

describe('tierOf', () => {
  it('classifies model ids and aliases', () => {
    expect(tierOf('claude-opus-5-5[1m]', cfg)).toBe('strong');
    expect(tierOf('sonnet', cfg)).toBe('standard');
    expect(tierOf('claude-haiku-4-5', cfg)).toBeUndefined();
  });
});

describe('short follow-ups', () => {
  it('recognizes a bare go-on in Russian and English', () => {
    for (const t of ['да', 'Ок!', 'давай', 'да, давай', 'продолжай.', 'го', 'go on', 'Do it', 'yes please', 'ну давай дальше']) {
      expect(isShortFollowUp(t), t).toBe(true);
    }
  });

  it('leaves anything with content of its own to Jev', () => {
    for (const t of ['нет', 'да, но поправь тесты', 'continue with the migration', 'давай сделаем деплой', '', 'ок, а почему упал CI?', 'да?', 'ok?', 'it', 'do', 'on']) {
      expect(isShortFollowUp(t), t).toBe(false);
    }
  });
});

describe('switchEconomics', () => {
  const ctx = { freeSwitch: false, contextTokens: 430_000 };

  it('a warm 430k context costs more to move than Sonnet saves in a few turns', () => {
    const m = switchEconomics('strong', 'standard', ctx, cfg);
    expect(m.cost).toBeCloseTo((430_000 * (4 - 0.2)) / 1e6);
    expect(m.gain).toBeCloseTo(((4_000 * 10 + 15_000 * 4) / 1e6) * cfg.router.expectedTurns);
    expect(m.gain).toBeLessThan(m.cost);
  });

  it('a cold cache makes moving to Sonnet pay at once', () => {
    const m = switchEconomics('strong', 'standard', { ...ctx, freeSwitch: true }, cfg);
    expect(m.cost).toBeLessThan(0);
  });

  it('uses the learned turn profile and says why in the decision', () => {
    const heavy = { output: 40_000, cacheWrite: 120_000 };
    const d = decideMain(
      signals({ pStrong: 0.05 }),
      { currentTier: 'strong', freeSwitch: false, contextTokens: 150_000, pressure: 0, turnProfile: heavy },
      cfg,
    );
    expect(d.tier).toBe('standard');
    expect(d.reasons.join()).toMatch(/switch \$0\.57 vs gain \$\d/);
    const light = decideMain(
      signals({ pStrong: 0.05 }),
      { currentTier: 'strong', freeSwitch: false, contextTokens: 150_000, pressure: 0 },
      cfg,
    );
    expect(light.tier).toBe('strong');
    expect(light.reasons.join()).toContain('kept opus: switch $0.57 vs gain $0.40 over 4 turns');
  });

  it('a turn that re-wrote the whole cache does not inflate the learned profile', () => {
    S.route = { freeSwitch: false, turnProfile: { output: 4_000, cacheWrite: 15_000 } };
    learnTurn({ output_tokens: 4_000, cache_creation_input_tokens: 150_000 }, true);
    expect(S.route.turnProfile).toEqual({ output: 4_000, cacheWrite: 15_000 });
    const warm = { currentTier: 'strong' as const, freeSwitch: false, contextTokens: 150_000, pressure: 0 as const };
    expect(decideMain(signals({ pStrong: 0.05 }), { ...warm, turnProfile: S.route.turnProfile }, cfg).tier).toBe('strong');
    // The same turn on a warm cache is real per-turn writing and counts, as at most 3× the
    // profile: one very long turn does not make every switch after it look worth it.
    learnTurn({ output_tokens: 4_000, cache_creation_input_tokens: 150_000 });
    expect(S.route.turnProfile?.cacheWrite).toBe(15_000 * 0.7 + 45_000 * 0.3);
  });
});

describe('correction signal', () => {
  it('is asked every turn and read as a probability', () => {
    expect(Object.keys(mainQuestions())).toContain('correction');
    const s = readSignals({
      tier_a: { choice: 'strong', confidence: 0.6, probabilities: { strong: 0.6, standard: 0.4 } },
      correction: { noul: 0.8 },
    });
    expect(s?.correction).toBe(0.8);
  });
});

describe('turn usage and tool errors (0.3.4)', () => {
  const u = (model: string, read: number) => ({ model, input_tokens: 1, output_tokens: 10, cache_read_input_tokens: read, cache_creation_input_tokens: 5 });

  it('sums step usage per model, the model the turn ended on last; the turn figure only when larger', () => {
    S.stepUsage.clear();
    const key = stepKey('t1', 'sub');
    addStepUsage(key, u('haiku', 100));
    addStepUsage(key, u('sonnet', 300));
    addStepUsage(key, u('haiku', 100));
    addStepUsage(key, null);
    const parts = turnUsageParts(u('sonnet', 300), S.stepUsage.get(key));
    expect(parts.map((p) => [p.model, p.usage.cache_read_input_tokens, p.steps, p.from])).toEqual([
      ['haiku', 200, 2, 'steps'],
      ['sonnet', 300, 1, 'steps'],
    ]);
    // One model: no per-part steps (the turn's own step count stands).
    expect(turnUsageParts(u('x', 1), new Map([['x', { steps: 3, input_tokens: 3, output_tokens: 30, cache_read_input_tokens: 900, cache_creation_input_tokens: 15 }]]))[0]).toMatchObject({ from: 'steps', usage: { cache_read_input_tokens: 900 } });
    expect(turnUsageParts(u('x', 5000), new Map([['x', { steps: 1, input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 }]]))[0]).toMatchObject({ from: 'turn', usage: { cache_read_input_tokens: 5000 } });
    expect(turnUsageParts(undefined, undefined)).toEqual([]);
  });

  it('counts failures within the window and never lowers the count', () => {
    const t = { errors: 0 };
    for (const failed of [true, false, false, false, false, false, false, true]) noteToolResult(t, failed, 6);
    expect(t.errors).toBe(1);
    for (const failed of [true, false, true]) noteToolResult(t, failed, 6);
    expect(t.errors).toBe(3);
    for (let i = 0; i < 10; i++) noteToolResult(t, false, 6);
    expect(t.errors).toBe(3);
    // Five windows in a row without a failure end the raise; a new cluster raises again.
    for (let i = 0; i < 19; i++) noteToolResult(t, false, 6);
    expect(t.errors).toBe(3);
    noteToolResult(t, false, 6);
    expect(t.errors).toBe(0);
    for (const failed of [true, true]) noteToolResult(t, failed, 6);
    expect(t.errors).toBe(2);
    const whole = { errors: 0 };
    for (const failed of [true, false, false, false, false, false, false, true]) noteToolResult(whole, failed, 0);
    expect(whole.errors).toBe(2);
  });

  it('tells which saved text a read goes to', () => {
    const d = '/h/.claude/jev-governor';
    expect(archiveOf(`D=${d}/outputs/s-1/pruned; cat $D/toolu_1.txt`, d)).toBe('pruned');
    expect(archiveOf(`cat ${d}/outputs/s-1/folded/a.md`, d)).toBe('folded');
    expect(archiveOf(`cat ${d}/outputs/s-1/toolu_1.txt`, d)).toBe('trim');
    expect(archiveOf('/p/s/tool-results/x.txt', d)).toBe('tool-results');
  });
});

describe('capSubagentEffort', () => {
  const xhigh = { tier: 'strong' as const, effort: 'xhigh' as const, switched: false, reasons: [] };
  const on = resolveConfig({ router: { subagentEffortCap: 'on' } });
  const off = resolveConfig({ router: { subagentEffortCap: 'off' } });
  const about = { risky: 0.1, pinned: false, key: 'Build the export page' };

  it('is a comparison by default, with high as the ceiling', () => {
    expect(resolveConfig({}).router).toMatchObject({ subagentEffortCap: 'ab', subagentMaxEffort: 'high' });
    expect(resolveConfig({ router: { subagentEffortCap: 'nonsense', subagentMaxEffort: 'medium' } }).router).toMatchObject({ subagentEffortCap: 'ab', subagentMaxEffort: 'medium' });
  });

  it('lowers an effort above the ceiling and says so', () => {
    const { decision, cap } = capSubagentEffort(xhigh, about, on);
    expect(decision.effort).toBe('high');
    expect(cap).toEqual({ group: 'capped', from: 'xhigh', to: 'high' });
    expect(decision.reasons.join(' ')).toContain('xhigh → high');
    expect(xhigh.reasons).toEqual([]);
  });

  it('leaves alone what is at or below the ceiling, risky tasks, pinned efforts, and everything when off', () => {
    expect(capSubagentEffort({ ...xhigh, effort: 'high' }, about, on)).toEqual({ decision: { ...xhigh, effort: 'high' } });
    const risky = capSubagentEffort(xhigh, { ...about, risky: 0.9 }, on);
    expect(risky.decision.effort).toBe('xhigh');
    expect(risky.cap).toBeUndefined();
    expect(capSubagentEffort(xhigh, { ...about, pinned: true }, on).decision).toBe(xhigh);
    expect(capSubagentEffort(xhigh, about, off).decision).toBe(xhigh);
  });

  it('in the comparison lowers one half and marks the other as control; the same task always lands in the same half', () => {
    const ab = resolveConfig({});
    const keys = Array.from({ length: 200 }, (_, i) => `Task number ${i}: implement module ${i * 7}`);
    const groups = keys.map((key) => capSubagentEffort(xhigh, { ...about, key }, ab));
    const capped = groups.filter((g) => g.cap?.group === 'capped');
    const control = groups.filter((g) => g.cap?.group === 'control');
    expect(capped.length + control.length).toBe(200);
    expect(capped.length).toBeGreaterThan(70);
    expect(control.length).toBeGreaterThan(70);
    expect(capped.every((g) => g.decision.effort === 'high')).toBe(true);
    expect(control.every((g) => g.decision.effort === 'xhigh' && g.cap!.to === 'xhigh')).toBe(true);
    expect(abHalf(keys[5]!)).toBe(abHalf(keys[5]!));
  });
});
