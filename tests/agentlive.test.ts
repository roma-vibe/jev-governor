import { describe, expect, it } from 'vitest';
import { dropStale, LIVE_STALE_MS, observable, startingCalls } from '../hooks/lib/agentlive.ts';

describe('agent limit: what the mod knows beside the engine\'s list', () => {
  it('counts the calls before this one, less those whose agent is counted already', () => {
    const calls = new Map<string, string | undefined>([
      ['c1', undefined],
      ['c2', 'a2'],
      ['c3', 'a3'],
      ['c4', undefined],
    ]);
    // c2's agent is listed: counted there, not again; c3's is not listed yet: it counts here.
    expect(startingCalls(calls, 'c4', new Set(['a2']))).toBe(2);
    expect(startingCalls(calls, 'c1', new Set())).toBe(0);
    // A call not reserved (no tool_use_id) counts all of them.
    expect(startingCalls(calls, undefined, new Set(['a2', 'a3']))).toBe(2);
  });

  it('holds only agents whose end the mod sees', () => {
    expect(observable({}, {})).toBe(true);
    expect(observable({ isTeammate: true }, { teammateId: 'scout@team' })).toBe(false);
    expect(observable({}, { teammateId: 'scout@team' })).toBe(false);
    expect(observable({ workflow: { runId: 'wf_1' } }, {})).toBe(false);
  });

  it('lets go of an agent seen start more than an hour ago', () => {
    const now = 10 * LIVE_STALE_MS;
    const live = new Map([
      ['old', now - LIVE_STALE_MS - 1],
      ['new', now - 60_000],
    ]);
    dropStale(live, now);
    expect([...live.keys()]).toEqual(['new']);
  });
});
