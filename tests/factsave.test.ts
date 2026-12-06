import { describe, expect, it } from 'vitest';
import { planSave, retirable } from '../hooks/lib/factsave.ts';

const PROJECT = 'repo.acme.app';
const ME = 'dev.r';

describe('factsave: what a save does with a candidate', () => {
  const shown = [
    { id: 'p1', memory: PROJECT },
    { id: 'me-pinned', memory: ME, pinned: true },
    { id: 'me-core', memory: ME, importance: 'core' },
    { id: 'me-1', memory: ME, importance: 'high' },
  ];

  it('retires only a shown fact of the same memory that is neither pinned nor core', () => {
    expect(retirable('p1', PROJECT, shown)).toBe('p1');
    expect(retirable('me-1', ME, shown)).toBe('me-1');
    // A project fact never retires a personal one, and the other way round.
    expect(retirable('me-1', PROJECT, shown)).toBeUndefined();
    expect(retirable('p1', ME, shown)).toBeUndefined();
    // Pinned or core: the person's own rule stays.
    expect(retirable('me-pinned', ME, shown)).toBeUndefined();
    expect(retirable('me-core', ME, shown)).toBeUndefined();
    // Not shown to the model (beyond the list, or invented).
    expect(retirable('p99', PROJECT, shown)).toBeUndefined();
    expect(retirable(undefined, PROJECT, shown)).toBeUndefined();
  });

  it('a replacement the rules refuse is saved as new, nothing retired', () => {
    const text = 'The developer wants every answer in Russian, code comments and commit messages in English.';
    expect(planSave({ text, replaces: 'me-pinned' }, PROJECT, shown, [])).toEqual({ add: true });
  });

  it('a copy the destination holds is not added again; its retirement is still done', () => {
    const text = 'Translation calls translate.googleapis.com/translate_a/single with client=gtx, which needs no key.';
    const held = [
      { id: 'p1', text: 'Translation must use another endpoint than the Google Translate web address.' },
      { id: 'p2', text },
    ];
    expect(planSave({ text, replaces: 'p1' }, PROJECT, shown, held)).toEqual({ add: false, retire: 'p1' });
    expect(planSave({ text }, PROJECT, shown, held)).toEqual({ add: false });
    // The fact it retires is not a copy of it, however close.
    expect(planSave({ text, replaces: 'p1' }, PROJECT, shown, [{ id: 'p1', text }])).toEqual({ add: true, retire: 'p1' });
  });
});
