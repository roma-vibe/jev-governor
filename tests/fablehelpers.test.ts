import { describe, expect, it } from 'vitest';
import { resolveConfig, withChatFable } from '../hooks/lib/config.ts';
import { advisorOn, scoutOn } from '../hooks/lib/advisor.ts';
import { executorsOf } from '../hooks/lib/executors.ts';
import { decideSubagent, fixedModel, type Signals } from '../hooks/lib/router.ts';

function signals(over: Partial<Signals> = {}): Signals {
  return { pStrong: 0.5, effortExpected: 1, effortConfidence: 0.9, risky: 0, continuation: 0, newTopic: 0, ...over };
}

const routed = resolveConfig({ fable: { enabled: true } });
const pinned = resolveConfig({ fable: { enabled: true, helpers: 'fable' } });

describe('fable.helpers: the setting', () => {
  it('is routed by default and reads routed or fable, anything else is the default', () => {
    expect(resolveConfig({}).fable.helpers).toBe('routed');
    expect(routed.fable.helpers).toBe('routed');
    expect(pinned.fable.helpers).toBe('fable');
    expect(resolveConfig({ fable: { helpers: 'routed' } }).fable.helpers).toBe('routed');
    for (const bad of ['Fable', 'opus', '', 1, true, null, ['fable']]) {
      expect([bad, resolveConfig({ fable: { helpers: bad } }).fable.helpers]).toEqual([bad, 'routed']);
    }
  });

  it("is kept by a chat's own Fable mode", () => {
    expect(withChatFable(resolveConfig({ fable: { helpers: 'fable' } }), { on: true }).fable).toMatchObject({ enabled: true, helpers: 'fable' });
    expect(withChatFable(resolveConfig({}), { on: true }).fable).toMatchObject({ enabled: true, helpers: 'routed' });
  });
});

describe('fixedModel: what Fable mode pins', () => {
  it('pins the main chat (and forks) whenever the mode is on', () => {
    expect(fixedModel(routed)).toBe('claude-fable-5-2');
    expect(fixedModel(routed, false)).toBe('claude-fable-5-2');
    expect(fixedModel(pinned, false)).toBe('claude-fable-5-2');
  });

  it('pins an ordinary subagent only with helpers fable', () => {
    expect(fixedModel(routed, true)).toBeUndefined();
    expect(fixedModel(pinned, true)).toBe('claude-fable-5-2');
    expect(fixedModel(resolveConfig({ fable: { enabled: true, helpers: 'fable', model: 'claude-fable-5-3' } }), true)).toBe('claude-fable-5-3');
  });

  it('pins nothing with the mode off', () => {
    const off = resolveConfig({ fable: { helpers: 'fable' } });
    expect(fixedModel(off)).toBeUndefined();
    expect(fixedModel(off, true)).toBeUndefined();
  });
});

describe('decideSubagent with routed helpers', () => {
  it('picks the tier by P(strong), as without the mode', () => {
    const hard = decideSubagent(signals({ pStrong: 0.95, effortExpected: 2 }), { pressure: 0, subagentType: 'general-purpose' }, routed);
    expect(hard.tier).toBe('strong');
    const easy = decideSubagent(signals({ pStrong: 0.05, effortExpected: 1 }), { pressure: 0, subagentType: 'general-purpose' }, routed);
    expect(easy.tier).toBe('standard');
    expect(easy.reasons.join(' ')).not.toContain('model fixed');
    expect(easy.reasons.join(' ')).toContain('helpers routed');
    // The same easy task with pinned helpers: the placeholder tier of the mode.
    expect(decideSubagent(signals({ pStrong: 0.05, effortExpected: 1 }), { pressure: 0, subagentType: 'general-purpose' }, pinned)).toMatchObject({ tier: 'strong' });
  });

  it('allows the light model for an easy read-only task', () => {
    const reader = decideSubagent(signals({ pStrong: 0, effortExpected: 1 }), { pressure: 0, subagentType: 'Explore' }, routed);
    expect(reader).toMatchObject({ tier: 'standard', light: true });
    expect(decideSubagent(signals({ pStrong: 0, effortExpected: 1, effortOnly: true }), { pressure: 0, subagentType: 'Explore' }, pinned).light).toBeUndefined();
  });

  it("caps the effort at the mode's maximum, a pinned effort too", () => {
    const capped = resolveConfig({ fable: { enabled: true, maxEffort: 'medium' } });
    const chosen = decideSubagent(signals({ pStrong: 0.95, effortExpected: 4 }), { pressure: 0, subagentType: 'general-purpose' }, capped);
    expect(chosen).toMatchObject({ tier: 'strong', effort: 'medium' });
    const pinnedEffort = decideSubagent(signals({ pStrong: 0.95 }), { pressure: 0, subagentType: 'jev-governor:x', pinnedEffort: 'max' }, capped);
    expect(pinnedEffort.effort).toBe('medium');
    expect(pinnedEffort.reasons.join(' ')).toContain("the mode's maximum");
    // Without the mode a pinned effort is kept as it is.
    expect(decideSubagent(signals({ pStrong: 0.95 }), { pressure: 0, subagentType: 'jev-governor:x', pinnedEffort: 'max' }, resolveConfig({ fable: { maxEffort: 'medium' } })).effort).toBe('max');
  });
});

describe('contractors and core agents with routed helpers', () => {
  it('plays the contractors with Claude subagents, Fable ones only with helpers fable', () => {
    expect(executorsOf(routed)).toBe('claude');
    expect(executorsOf(routed, 'providers')).toBe('claude');
    expect(executorsOf(pinned)).toBe('fable');
    expect(executorsOf(resolveConfig({ fable: { helpers: 'fable' } }))).toBe('providers');
  });

  it('keeps the advisor off (the main chat is Fable) and offers the scout', () => {
    expect(advisorOn(resolveConfig({ fable: { enabled: true, advisor: true } }))).toBe(false);
    expect(scoutOn(routed)).toBe(true);
    expect(scoutOn(pinned)).toBe(false);
    expect(scoutOn(resolveConfig({ fable: { enabled: true }, router: { lightSubagents: 'off' } }))).toBe(false);
  });
});
