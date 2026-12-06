import { describe, expect, it } from 'vitest';

import { VIBE_CODER_MODEL, VIBE_FALLBACK_MODEL, type Provider } from '../hooks/lib/contractors.ts';
import {
  escalationNote,
  ladderRungs,
  nextRung,
  noteFailures,
  parseFailures,
  recheckNote,
  rungOfCoder,
  rungLabel,
  suspectCases,
  type CaseTrack,
} from '../hooks/lib/ladder.ts';

const av = (vibe: boolean, grok: boolean, codex: boolean) => ({ vibe, grok, codex });
const ALL = av(true, true, true);
const NONE = av(false, false, false);

describe('ladderRungs', () => {
  it('all providers available: both Vibe rungs, Codex Sol, then Opus', () => {
    expect(ladderRungs(ALL)).toEqual(['vibe-deepseek', 'vibe-glm', 'codex-sol', 'claude-opus']);
  });

  it('Grok stands in for Vibe when Vibe is out', () => {
    expect(ladderRungs(av(false, true, true))).toEqual(['grok', 'codex-sol', 'claude-opus']);
    expect(ladderRungs(av(false, true, false))).toEqual(['grok', 'claude-opus']);
  });

  it('Grok is skipped while Vibe is available', () => {
    expect(ladderRungs(av(true, true, false))).toEqual(['vibe-deepseek', 'vibe-glm', 'claude-opus']);
  });

  it('Codex Sol is skipped when Codex is out', () => {
    expect(ladderRungs(av(true, false, false))).toEqual(['vibe-deepseek', 'vibe-glm', 'claude-opus']);
  });

  it('only Opus is left when every contractor is out', () => {
    expect(ladderRungs(NONE)).toEqual(['claude-opus']);
  });

  it('only Codex Sol and Opus when Vibe and Grok are out', () => {
    expect(ladderRungs(av(false, false, true))).toEqual(['codex-sol', 'claude-opus']);
  });
});

describe('nextRung', () => {
  it('no current rung gives the first rung of the ladder', () => {
    expect(nextRung(ALL, undefined)).toBe('vibe-deepseek');
    expect(nextRung(av(false, true, true), undefined)).toBe('grok');
    expect(nextRung(NONE, undefined)).toBe('claude-opus');
  });

  it('walks the ladder one rung at a time', () => {
    expect(nextRung(ALL, 'vibe-deepseek')).toBe('vibe-glm');
    expect(nextRung(ALL, 'vibe-glm')).toBe('codex-sol');
    expect(nextRung(ALL, 'codex-sol')).toBe('claude-opus');
  });

  it('nothing comes after Opus', () => {
    expect(nextRung(ALL, 'claude-opus')).toBeUndefined();
    expect(nextRung(NONE, 'claude-opus')).toBeUndefined();
  });

  it('current provider ran out: the first available rung after it in the full order (spec example)', () => {
    expect(nextRung(av(false, false, true), 'vibe-deepseek')).toBe('codex-sol');
  });

  it('Vibe ran out mid-ladder: Grok comes next when it is available', () => {
    expect(nextRung(av(false, true, true), 'vibe-glm')).toBe('grok');
    expect(nextRung(av(false, true, false), 'vibe-deepseek')).toBe('grok');
  });

  it('a current rung not on the ladder skips to what follows it in the full order', () => {
    expect(nextRung(ALL, 'grok')).toBe('codex-sol');
    expect(nextRung(NONE, 'codex-sol')).toBe('claude-opus');
    expect(nextRung(av(true, false, false), 'codex-sol')).toBe('claude-opus');
  });

  it('skips Codex Sol from the GLM rung when Codex is out', () => {
    expect(nextRung(av(true, false, false), 'vibe-glm')).toBe('claude-opus');
  });
});

describe('rungLabel', () => {
  it('the exact label of every rung', () => {
    expect(rungLabel('vibe-deepseek')).toBe('Vibe (Corpags `delegate` to `vibe`, mode `write`, model `deepseek-v4-1-flash-1017`)');
    expect(rungLabel('vibe-glm')).toBe('Vibe on `zai-glm-5-3`');
    expect(rungLabel('grok')).toBe('Grok (Corpags `delegate` to `grok`, mode `write`; slow, one module)');
    expect(rungLabel('codex-sol')).toBe('Codex Sol (Corpags `delegate` to `codex`, model `gpt-6.2-sol`, mode `write`)');
    expect(rungLabel('claude-opus')).toBe('an Opus subagent (Agent with `model: "opus"`)');
  });

  it('the Vibe labels carry the model constants of contractors.ts', () => {
    expect(rungLabel('vibe-deepseek')).toContain(`\`${VIBE_CODER_MODEL}\``);
    expect(rungLabel('vibe-glm')).toBe(`Vibe on \`${VIBE_FALLBACK_MODEL}\``);
  });
});

describe('parseFailures', () => {
  it('reads FAIL <label> — expected (em dash) lines', () => {
    expect(parseFailures('FAIL parses a date — expected 3 got 4')).toEqual(['parses a date']);
  });

  it('reads FAIL <label> - expected (hyphen) lines', () => {
    expect(parseFailures('FAIL parses a date - expected 3 got 4')).toEqual(['parses a date']);
  });

  it('trims the label of a FAIL — expected line', () => {
    expect(parseFailures('FAIL   spaced label   — expected x')).toEqual(['spaced label']);
  });

  it('reads Vitest FAIL lines as everything after the first " > "', () => {
    expect(parseFailures(' FAIL  tests/a.test.ts > ladder > walks the ladder')).toEqual(['ladder > walks the ladder']);
    expect(parseFailures('FAIL tests/b.test.ts > one case ')).toEqual(['one case']);
  });

  it('ignores Vitest file summary lines without " > "', () => {
    expect(parseFailures(' FAIL  tests/a.test.ts')).toEqual([]);
  });

  it('reads ×, ✗ and ✕ lines with leading spaces', () => {
    expect(parseFailures('   × suite > adds two')).toEqual(['suite > adds two']);
    expect(parseFailures('✗ adds two')).toEqual(['adds two']);
    expect(parseFailures('  ✕ adds two')).toEqual(['adds two']);
  });

  it('drops a trailing duration like " 12ms" or " (12 ms)"', () => {
    expect(parseFailures('  × suite > adds two 12ms')).toEqual(['suite > adds two']);
    expect(parseFailures('  ✕ adds two (12 ms)')).toEqual(['adds two']);
  });

  it('reads cargo "test <path> ... FAILED" lines and ignores ok ones', () => {
    const out = 'test parser::tests::ok ... ok\ntest parser::tests::empty ... FAILED';
    expect(parseFailures(out)).toEqual(['parser::tests::empty']);
  });

  it('ignores passing and summary lines', () => {
    const out = ' ✓ tests/a.test.ts > s > passes 3ms\n Test Files  1 failed | 2 passed\n      Tests  2 failed | 9 passed\nPASS tests/c.test.ts\n';
    expect(parseFailures(out)).toEqual([]);
    expect(parseFailures('')).toEqual([]);
  });

  it('keeps the order of first appearance and drops duplicates', () => {
    const out = [
      ' FAIL  tests/a.test.ts',
      '   × s > b 4ms',
      '   × s > a 2ms',
      ' FAIL  tests/a.test.ts > s > b',
      ' FAIL  tests/a.test.ts > s > a',
      'FAIL c — expected 1 got 2',
      'FAIL c — expected 1 got 2',
    ].join('\n');
    expect(parseFailures(out)).toEqual(['s > b', 's > a', 'c']);
  });
});

describe('noteFailures and suspectCases', () => {
  it('records the coder for every label of the module', () => {
    const t: CaseTrack = new Map();
    noteFailures(t, 'm', 'vibe', ['a', 'b']);
    expect([...(t.get('m')?.get('a') ?? [])]).toEqual(['vibe']);
    expect([...(t.get('m')?.get('b') ?? [])]).toEqual(['vibe']);
  });

  it('empty labels change nothing', () => {
    const t: CaseTrack = new Map();
    noteFailures(t, 'm', 'vibe', []);
    expect(t.size).toBe(0);
  });

  it('cases failed by two distinct coders are suspect', () => {
    const t: CaseTrack = new Map();
    noteFailures(t, 'm', 'vibe', ['a', 'b']);
    noteFailures(t, 'm', 'grok', ['b', 'c']);
    expect(suspectCases(t, 'm', 2)).toEqual(['b']);
  });

  it('the same coder failing twice counts once', () => {
    const t: CaseTrack = new Map();
    noteFailures(t, 'm', 'vibe', ['a']);
    noteFailures(t, 'm', 'vibe', ['a']);
    expect(suspectCases(t, 'm', 2)).toEqual([]);
    expect(suspectCases(t, 'm', 1)).toEqual(['a']);
  });

  it('suspect cases are sorted alphabetically', () => {
    const t: CaseTrack = new Map();
    noteFailures(t, 'm', 'vibe', ['zeta', 'alpha', 'mid']);
    noteFailures(t, 'm', 'codex', ['mid', 'zeta', 'alpha']);
    expect(suspectCases(t, 'm', 2)).toEqual(['alpha', 'mid', 'zeta']);
  });

  it('needs at least the given number of coders', () => {
    const t: CaseTrack = new Map();
    noteFailures(t, 'm', 'vibe', ['a', 'b']);
    noteFailures(t, 'm', 'grok', ['a', 'b']);
    noteFailures(t, 'm', 'codex', ['a']);
    expect(suspectCases(t, 'm', 3)).toEqual(['a']);
    expect(suspectCases(t, 'm', 4)).toEqual([]);
  });

  it('modules are kept apart and an unknown module gives []', () => {
    const t: CaseTrack = new Map();
    noteFailures(t, 'm1', 'vibe', ['a']);
    noteFailures(t, 'm2', 'grok', ['a']);
    expect(suspectCases(t, 'm1', 2)).toEqual([]);
    expect(suspectCases(t, 'nope', 1)).toEqual([]);
  });
});

describe('recheckNote', () => {
  it('the exact note with labels joined by "; "', () => {
    expect(recheckNote('hooks/lib/claimcheck.ts', ['claimsPass > negation', 'c'])).toBe(
      '<ladder-note>Two different coders failed the same cases of hooks/lib/claimcheck.ts: claimsPass > negation; c. Before a third coder, have the test author (the strong model that wrote the tests) recheck these cases against the spec, and fix the tests if they are wrong.</ladder-note>',
    );
  });

  it('a single label has no separator', () => {
    expect(recheckNote('m', ['only'])).toBe(
      '<ladder-note>Two different coders failed the same cases of m: only. Before a third coder, have the test author (the strong model that wrote the tests) recheck these cases against the spec, and fix the tests if they are wrong.</ladder-note>',
    );
  });
});

describe('parseFailures review fixes', () => {
  it('handles CRLF output', () => {
    expect(parseFailures('× suite > case 12ms\r\n FAIL  tests/a.test.ts > s > n\r\n')).toEqual(['suite > case', 's > n']);
  });

  it('cargo status must be exactly FAILED', () => {
    expect(parseFailures('test parser::case ... FAILEDISH\ntest parser::other ... FAILED')).toEqual(['parser::other']);
  });

  it('a vitest label containing "-expected" is not cut', () => {
    expect(parseFailures(' FAIL  tests/a.test.ts > suite > saves-with-expected defaults')).toEqual(['suite > saves-with-expected defaults']);
  });

  it('never throws and stays fast on huge or odd output', () => {
    expect(() => parseFailures(undefined as never)).not.toThrow();
    expect(() => parseFailures(null as never)).not.toThrow();
    const t0 = Date.now();
    parseFailures('FAIL ' + 'x'.repeat(3_000_000) + '\n× ok case');
    parseFailures(('× case 1ms\n').repeat(200_000));
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});
