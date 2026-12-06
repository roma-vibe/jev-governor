import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../hooks/lib/config.ts';
import {
  available,
  limitNote,
  noteLimits,
  notePipelineCall,
  noteVibeRun,
  PIPELINE_RECIPE,
  pipelineGuide,
  pipelineNote,
  pipelineOn,
  route,
  VIBE_CODER_MODEL,
  VIBE_FALLBACK_MODEL,
  vibeModel,
  vibeNote,
  type LimitTrack,
  type PipeTrack,
  type VibeChains,
} from '../hooks/lib/contractors.ts';

describe('contractor pipeline', () => {
  it('is off by default and read from the settings', () => {
    const off = resolveConfig({});
    expect(off.contractors).toEqual({ pipeline: false, executors: 'providers', noteAtEdits: 3, ladder: false, recheckAfterCoders: 2 });
    expect(off.claimCheck).toEqual({ enabled: true });
    expect(off.agents.hardStopAt).toBe(450);
    expect(off.router.mainUpgradeRiskyOnly).toBe(false);
    expect(pipelineOn(off)).toBe(false);
    const on = resolveConfig({ contractors: { pipeline: true, noteAtEdits: 5 } });
    expect(pipelineOn(on)).toBe(true);
    expect(on.contractors.noteAtEdits).toBe(5);
  });

  it('keeps a bad value in bounds', () => {
    expect(resolveConfig({ contractors: { pipeline: 'yes', noteAtEdits: -4, ladder: 1, recheckAfterCoders: 0 } }).contractors).toEqual({ pipeline: false, executors: 'providers', noteAtEdits: 0, ladder: false, recheckAfterCoders: 1 });
    expect(resolveConfig({ agents: { hardStopAt: -3 } }).agents.hardStopAt).toBe(0);
    expect(resolveConfig({ contractors: { noteAtEdits: 2.6 } }).contractors.noteAtEdits).toBe(3);
  });

  it('notes the main chat at its third code edit, once per turn', () => {
    const turn: PipeTrack = {};
    const due: number[] = [];
    for (let i = 1; i <= 6; i++) if (notePipelineCall(turn, { tool: 'Edit', edit: true, filePath: `/p/src/m${i}.ts` }, 3)) due.push(i);
    expect(due).toEqual([3]);
    expect(turn.codeEdits).toBe(6);
  });

  it('counts only code files, and shell edits without a path', () => {
    const turn: PipeTrack = {};
    for (const f of ['/p/README.md', '/p/package.json', '/p/docs/a.txt']) expect(notePipelineCall(turn, { tool: 'Write', edit: true, filePath: f }, 2)).toBe(false);
    expect(turn.codeEdits).toBeUndefined();
    expect(notePipelineCall(turn, { tool: 'Bash', edit: true }, 2)).toBe(false);
    expect(notePipelineCall(turn, { tool: 'Edit', edit: true, filePath: '/p/src/lib.rs' }, 2)).toBe(true);
  });

  it('stays quiet once the turn has delegated to a contractor, or with noteAtEdits 0', () => {
    const delegated: PipeTrack = {};
    notePipelineCall(delegated, { tool: 'mcp__corpags__delegate', edit: false }, 2);
    for (let i = 0; i < 5; i++) expect(notePipelineCall(delegated, { tool: 'Edit', edit: true, filePath: '/p/a.vue' }, 2)).toBe(false);
    const never: PipeTrack = {};
    for (let i = 0; i < 5; i++) expect(notePipelineCall(never, { tool: 'Edit', edit: true, filePath: '/p/a.py' }, 0)).toBe(false);
  });

  it('ignores calls that change nothing', () => {
    const turn: PipeTrack = {};
    for (let i = 0; i < 5; i++) expect(notePipelineCall(turn, { tool: 'Read', edit: false, filePath: '/p/a.ts' }, 1)).toBe(false);
    expect(turn.codeEdits).toBeUndefined();
  });

  it('carries the measured recipe: strong-model tests, Vibe on its cheap model, the lead runs the tests, Sol as fallback', () => {
    expect(PIPELINE_RECIPE).toContain(VIBE_CODER_MODEL);
    expect(PIPELINE_RECIPE).toContain('Never Vibe or Grok');
    expect(PIPELINE_RECIPE).toContain('you run the tests');
    expect(PIPELINE_RECIPE).toContain(VIBE_FALLBACK_MODEL);
    expect(PIPELINE_RECIPE).toContain('then a Sonnet subagent');
    expect(pipelineGuide()).toBe(`\n\n${PIPELINE_RECIPE}`);
    expect(pipelineNote(4)).toMatch(/^<contractor-note>You have edited code 4 times/);
    expect(pipelineNote(4)).toContain(PIPELINE_RECIPE);
  });

  const H = 3_600_000;
  const LIMITS = (vibe: string, codex: string, grok = '[unknown]: no reading.'): string =>
    `Limits of the owner's providers (used so far):\n- Claude [ok]: 7 days 88%, resets in 9 h 19 min\n- ChatGPT / Codex ${codex}\n- Mistral Vibe ${vibe}\n- Grok (xAI) ${grok}\n`;

  it('reads a provider at its limit from Corpags `limits`, until its full window resets', () => {
    const t: LimitTrack = {};
    const now = 1_000_000;
    const changed = noteLimits(t, LIMITS('[limit]: this month (estimate) 100% ($255.00 of $255.00), resets in 110 h 19 min.', '[ok]: 5 hours 0%, resets in 4 h 59 min'), now);
    expect(changed).toEqual(['vibe']);
    expect(t.vibe).toBe(now + (110 * 60 + 19) * 60_000);
    expect(available(t, now)).toEqual({ codex: true, vibe: false, grok: true });
    expect(available(t, now + 111 * H)).toEqual({ codex: true, vibe: true, grok: true });
    // The 5-hour window is full, the weekly one is not: out until the 5-hour reset.
    expect(noteLimits(t, LIMITS('[limit]: x', '[limit]: 5 hours 100%, resets in 2 h 0 min; 7 days 64%, resets in 25 h 58 min'), now)).toEqual(['codex']);
    expect(t.codex).toBe(now + 2 * H);
    // Shown ok again: back at once. Unknown (Grok has no reading): no change.
    expect(noteLimits(t, LIMITS('[ok]: this month 3%', '[ok]: 5 hours 0%'), now)).toEqual(['vibe', 'codex']);
    expect(t).toEqual({});
  });

  it('reads a delegation that ended on the limit, and one that ran again', () => {
    const t: LimitTrack = {};
    expect(noteLimits(t, 'Delegation `01a2-x` to Grok: limit in 2 min (mode write)\n…', 0)).toEqual(['grok']);
    expect(t.grok).toBe(5 * H);
    expect(noteLimits(t, '{"id":"01a2-y","contractor":"Grok","state":"done"}', H)).toEqual(['grok']);
    expect(noteLimits(t, 'Delegation `01a2-z` to Codex: done in 2 min (mode write)', H)).toEqual([]);
  });

  it('routes the work by the contractors with limit left, down to Claude alone with Haiku coding and Sonnet tests', () => {
    const all = route({}, 0);
    expect(all.code).toBe(`Vibe on ${VIBE_CODER_MODEL}, then on ${VIBE_FALLBACK_MODEL}, then Grok, then Codex Sol, then a Sonnet subagent`);
    expect(all.tests).toContain('Codex Sol');
    expect(all.review).toContain('Codex Sol');
    expect(route({ vibe: H }, 0).code).toBe('Grok, then Codex Sol, then a Sonnet subagent');
    const noCodex = route({ codex: H }, 0);
    expect(noCodex.tests).toBe('a Haiku subagent');
    expect(noCodex.review).toMatch(/^a Sonnet subagent/);
    expect(route({ codex: H, vibe: H, grok: H }, 0)).toEqual({
      tests: 'a Sonnet subagent',
      code: 'a Haiku subagent (failures back to it once), then a Sonnet subagent',
      review: 'a Sonnet subagent (an Opus subagent for money, sign-in, data or security code)',
    });
    const note = limitNote({ codex: H, vibe: H, grok: 2 * H }, ['grok'], 0);
    expect(note).toContain('Grok is at its plan limit for about 2 h 0 min.');
    expect(note).toContain('runs on our Claude limits alone');
    expect(note).toContain('code by a Haiku subagent');
    expect(limitNote({}, ['vibe'], 0)).toContain('Mistral Vibe has limit again.');
  });

  it('runs a new Vibe module on DeepSeek, moves it to GLM after two DeepSeek rounds, and starts the next module on DeepSeek again', () => {
    const chains: VibeChains = new Map();
    const run = (id: string, input: { model?: string; previous?: string }) => {
      const v = vibeModel(chains, input);
      noteVibeRun(chains, `Delegation \`${id}\` to Mistral Vibe: done in 3 min (mode write)`, input, v.model);
      return v;
    };
    expect(run('a1', {})).toEqual({ model: VIBE_CODER_MODEL, switched: false, rounds: 1 });
    expect(run('a2', { previous: 'a1' }).model).toBe(VIBE_CODER_MODEL);
    const a3 = run('a3', { previous: 'a2', model: VIBE_CODER_MODEL });
    expect(a3).toEqual({ model: VIBE_FALLBACK_MODEL, switched: true, rounds: 3 });
    expect(vibeNote(a3)).toContain(`ran this round on ${VIBE_FALLBACK_MODEL}`);
    const a4 = run('a4', { previous: 'a3' });
    expect(a4.model).toBe(VIBE_FALLBACK_MODEL);
    expect(vibeNote(a4)).toBeUndefined();
    expect(vibeNote(run('a5', { previous: 'a4' }))).toContain('5 Vibe rounds');
    // A new module (no `previous`) is back on DeepSeek; a model the caller named is kept.
    expect(run('b1', {}).model).toBe(VIBE_CODER_MODEL);
    expect(run('c1', { model: 'mistral-medium-4' }).model).toBe('mistral-medium-4');
    // An unknown previous id (a run from before a restart) counts as a first round.
    expect(vibeModel(chains, { previous: 'gone' })).toEqual({ model: VIBE_CODER_MODEL, switched: false, rounds: 1 });
  });

  it('names the current route in the edit note when a contractor is out', () => {
    expect(pipelineNote(3, 'Contractors out of limit now: vibe.')).toContain('\nContractors out of limit now: vibe.');
    expect(pipelineNote(3)).not.toContain('out of limit');
  });
});

describe('model ladder route', () => {
  it('with the ladder on, tests go to Opus and code climbs the rungs with limit left', () => {
    const r = route({}, 0, true);
    expect(r.tests).toContain('Opus subagent');
    expect(r.code.indexOf('Vibe')).toBeLessThan(r.code.indexOf('Codex'));
    expect(r.code.endsWith('Opus subagent') || r.code.includes('Opus')).toBe(true);
    expect(r.code).not.toContain('Haiku');
    expect(pipelineGuide(true)).toContain('Model ladder');
    expect(pipelineGuide(false)).toBe(`\n\n${PIPELINE_RECIPE}`);
  });

  it('a contractor at its limit drops out of the ladder route', () => {
    const now = 1_000_000;
    const r = route({ codex: now + 3_600_000 }, now, true);
    expect(r.code).not.toContain('Codex');
    expect(r.review).toBe('an Opus subagent');
  });
});
