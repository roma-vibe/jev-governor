import { describe, expect, it } from 'vitest';
import { DELEGATION_GUIDE } from '../hooks/lib/brief.ts';
import { noteMainCall, noteSubCall, PARALLEL_RECIPE, soloNote, splitNote, type SoloTrack, type SplitTrack } from '../hooks/lib/parallel.ts';

describe('parallel work', () => {
  it('tells a subagent to split at splitAt and once more at three times as many, never again', () => {
    const sub: SplitTrack = {};
    const due: number[] = [];
    for (let i = 1; i <= 1000; i++) if (noteSubCall(sub, 150)) due.push(i);
    expect(due).toEqual([150, 450]);
    expect(sub.calls).toBe(1000);
  });

  it('never tells a subagent when splitAt is 0', () => {
    const sub: SplitTrack = {};
    for (let i = 0; i < 500; i++) expect(noteSubCall(sub, 0)).toBe(false);
  });

  it('tells the main chat once, after soloEditsAt own edits in a turn with no Agent call', () => {
    const turn: SoloTrack = {};
    const due: number[] = [];
    for (let i = 1; i <= 60; i++) {
      noteMainCall(turn, 'other', 20);
      if (noteMainCall(turn, 'edit', 20)) due.push(i);
    }
    expect(due).toEqual([20]);
  });

  it('says nothing to a main chat that already spawned a subagent in the turn', () => {
    const turn: SoloTrack = {};
    expect(noteMainCall(turn, 'spawn', 20)).toBe(false);
    for (let i = 0; i < 50; i++) expect(noteMainCall(turn, 'edit', 20)).toBe(false);
    expect(turn.ownEdits).toBe(50);
  });

  it('never tells the main chat when soloEditsAt is 0', () => {
    const turn: SoloTrack = {};
    for (let i = 0; i < 50; i++) expect(noteMainCall(turn, 'edit', 0)).toBe(false);
  });

  it('writes notes that name the count and how to hand the rest back', () => {
    expect(splitNote(150)).toContain('150 tool calls');
    expect(splitNote(150)).toContain('the files it alone would change');
    expect(soloNote(20)).toContain('20 times');
    expect(soloNote(20)).toContain(PARALLEL_RECIPE);
  });

  it('puts the recipe into the Agent tool guide', () => {
    expect(DELEGATION_GUIDE).toContain(PARALLEL_RECIPE);
    expect(PARALLEL_RECIPE).toContain('isolation: "worktree"');
    expect(PARALLEL_RECIPE).toContain('in one message');
  });
});
