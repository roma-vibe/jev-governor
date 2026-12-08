import { describe, expect, it } from 'vitest';
import { extractSystem, parseCandidates, type Candidate } from '../hooks/lib/autosave.ts';
import { hasVerbatimRun, isMeasurement, ownerBacked, ownerWords, proven } from '../hooks/lib/factproof.ts';

const clean = (t: string): string => t;
const OWNER = [
  'Никогда не спрашивай перед коммитом, просто делай коммит и скажи мне',
  'Run the checks yourself and do not hand me commands to run',
];
const fact = (over: Partial<Candidate>): Candidate => ({ text: 'The owner wants commits made without asking first, then reported.', type: 'preference', scope: 'personal', importance: 'normal', ...over });

describe('autosave proof: the owner words rule', () => {
  it('asks the reading model for a quote and a source', () => {
    const system = extractSystem(3);
    expect(system).toContain('"quote"');
    expect(system).toContain('"source"');
    expect(system).toContain('at least 4 consecutive words');
  });

  it('reads quote and source from the model answer', () => {
    const reply = JSON.stringify({ facts: [{ text: fact({}).text, type: 'preference', scope: 'personal', quote: '  не спрашивай перед коммитом ', source: 'developer' }] });
    const [c] = parseCandidates(reply, [], 3, clean);
    expect(c?.quote).toBe('не спрашивай перед коммитом');
    expect(c?.source).toBe('developer');
    const bad = parseCandidates(JSON.stringify({ facts: [{ text: fact({}).text, source: 'oracle' }] }), [], 3, clean);
    expect(bad[0]?.source).toBeUndefined();
  });

  it('a quote backs only as a verbatim run of 4+ words of an owner message, in any language', () => {
    expect(ownerBacked(fact({ quote: 'не спрашивай перед коммитом' }), OWNER)).toBe(true);
    expect(ownerBacked(fact({ quote: 'Не спрашивай, перед   коммитом!' }), OWNER)).toBe(true);
    // Three words are not enough; reworded words are no quote.
    expect(ownerBacked(fact({ quote: 'перед коммитом просто' }), OWNER)).toBe(false);
    expect(ownerBacked(fact({ quote: 'не надо спрашивать перед коммитом' }), OWNER)).toBe(false);
    // The fact text itself may carry the owner's words (an English-speaking owner).
    expect(ownerBacked(fact({ text: 'The owner said: run the checks yourself, never hand over commands.' }), OWNER)).toBe(true);
  });

  it('words a hook or the harness put into a user message are not the owner\'s', () => {
    const injected = 'ok\n<memory source="earlier sessions">Goal loop idle runs still cost tokens every hour.</memory>\n> idle runs still cost tokens quoted';
    expect(ownerWords(injected).trim()).toBe('ok');
    expect(hasVerbatimRun('Goal loop idle runs still cost tokens', [injected])).toBe(false);
  });

  it('an unbacked preference becomes unconfirmed context in the project and is dropped from the personal layer', () => {
    const ctx = { owner: OWNER, toolRan: false };
    expect(proven(fact({ quote: 'не спрашивай перед коммитом', source: 'developer', importance: 'high' }), ctx)).toEqual({
      text: fact({}).text,
      type: 'preference',
      scope: 'personal',
      importance: 'high',
    });
    expect(proven(fact({ quote: 'always squash before merge' }), ctx)).toBeUndefined();
    expect(proven(fact({ scope: 'project', importance: 'high' }), ctx)).toEqual({ text: fact({}).text, type: 'context', scope: 'project', importance: 'normal', unconfirmed: true });
  });

  it('never saves an assistant claim of a cost or a measurement (2026-12-04)', () => {
    const claim: Candidate = { text: 'Goal loop idle runs still cost tokens on every scheduled wake-up of the corporation.', type: 'gotcha', scope: 'project', importance: 'normal', source: 'assistant' };
    expect(isMeasurement(claim.text)).toBe(true);
    expect(proven(claim, { owner: OWNER, toolRan: true })).toBeUndefined();
    // Said to come from a tool, but no tool ran in the part read.
    expect(proven({ ...claim, source: 'tool' }, { owner: OWNER, toolRan: false })).toBeUndefined();
    // A tool ran: kept, but only as unconfirmed context.
    expect(proven({ ...claim, source: 'tool' }, { owner: OWNER, toolRan: true })).toMatchObject({ type: 'context', unconfirmed: true });
    // The owner said it: kept as it is.
    expect(proven({ ...claim, quote: 'idle runs still cost tokens' }, { owner: ['I think idle runs still cost tokens here'], toolRan: false })).toMatchObject({ type: 'gotcha' });
  });

  it('retires a stored fact only when the owner backs the replacement', () => {
    const ctx = { owner: OWNER, toolRan: true };
    const contra: Candidate = { text: 'The corporation hourly goal check runs inside the Corpags service ticker, not as a chat.', type: 'architecture', scope: 'project', importance: 'normal', replaces: 'f9' };
    const out = proven(contra, ctx);
    expect(out?.replaces).toBeUndefined();
    expect(out).toMatchObject({ type: 'context', unconfirmed: true });
    expect(proven({ ...contra, quote: 'run the checks yourself and do not' }, ctx)?.replaces).toBe('f9');
  });

  it('keeps an unbacked project fact that is no preference, but never as a firm rule', () => {
    const trap: Candidate = { text: 'Vitest in this repo needs the --pool=forks flag because the engine stubs share globals.', type: 'gotcha', scope: 'project', importance: 'high', source: 'tool' };
    expect(proven(trap, { owner: OWNER, toolRan: true })).toEqual({ text: trap.text, type: 'gotcha', scope: 'project', importance: 'normal' });
  });

  it('does not take ordinary words for a measurement', () => {
    expect(isMeasurement('The router keeps its state per chat in route.json because a resume must not lose it.')).toBe(false);
    expect(isMeasurement('The deploy key lives in the macOS keychain under the jev-governor service name.')).toBe(false);
    expect(isMeasurement('A trim saves the full output to outputs/ before it cuts anything.')).toBe(false);
    expect(isMeasurement('Haiku answers the autosave check in about 900ms.')).toBe(true);
    expect(isMeasurement('The precompute cut the bill by 40% on long chats.')).toBe(true);
  });
});
