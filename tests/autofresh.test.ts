import { describe, expect, it } from 'vitest';

import { AUTO_FRESH_COOLDOWN_MS, autoFreshGo, autoFreshSkip, type AutoFreshFacts, type AutoFreshSettings } from '../hooks/lib/autofresh.ts';

const on: AutoFreshSettings = { enabled: true, atTokens: 150_000, at: 0.85 };
const facts = (patch: Partial<AutoFreshFacts> = {}): AutoFreshFacts => ({
  typed: true,
  text: 'Сделай новый экран настроек',
  attachments: false,
  active: true,
  busy: false,
  cacheWarm: false,
  contextTokens: 300_000,
  sinceLast: Infinity,
  clearBroken: false,
  followUp: false,
  handoffText: false,
  ...patch,
});

describe('auto fresh gate', () => {
  it('a typed new message on a large cold chat is a candidate', () => {
    expect(autoFreshSkip(on, facts())).toBeUndefined();
  });

  it('off', () => {
    expect(autoFreshSkip({ ...on, enabled: false }, facts())).toBe('off');
  });

  it.each([
    ['mod inactive', { active: false }],
    ['not typed by the person', { typed: false }],
    ['handoff under way', { busy: true }],
    ['/clear unavailable', { clearBroken: true }],
    ['empty', { text: '   ' }],
    ['command', { text: '/jevg status' }],
    ['handoff text', { handoffText: true }],
    ['attachments', { attachments: true }],
    ['short follow-up', { followUp: true }],
    ['cache warm', { cacheWarm: true }],
    ['cooldown', { sinceLast: AUTO_FRESH_COOLDOWN_MS - 1 }],
    ['context small', { contextTokens: 149_999 }],
    ['context small', { contextTokens: undefined }],
  ] as [string, Partial<AutoFreshFacts>][])('skips: %s', (reason, patch) => {
    expect(autoFreshSkip(on, facts(patch))).toBe(reason);
  });

  it('Jev decides at the configured confidence', () => {
    expect(autoFreshGo(on, 0.85)).toBe(true);
    expect(autoFreshGo(on, 0.84)).toBe(false);
    expect(autoFreshGo(on, undefined)).toBe(false);
    expect(autoFreshGo(on, Number.NaN)).toBe(false);
  });
});
