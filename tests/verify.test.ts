import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../hooks/lib/config.ts';
import { parseVerifyArg, VERIFY_MARK, verifyBlock, withVerify } from '../hooks/lib/verify.ts';

describe('verification rules', () => {
  it('are off by default and switch on from the settings', () => {
    expect(resolveConfig({}).verification).toEqual({ enabled: false, standard: 'lean-verification' });
    expect(resolveConfig({ verification: { enabled: true } }).verification.enabled).toBe(true);
    expect(resolveConfig({ verification: { enabled: 'yes', standard: 'Bad Slug!' } }).verification).toEqual({ enabled: false, standard: 'lean-verification' });
  });

  it('give no block while off and one block, once, while on', () => {
    expect(verifyBlock({ enabled: false, standard: 'lean-verification' })).toBeUndefined();
    expect(withVerify('task', { enabled: false, standard: 'x' })).toBe('task');
    const on = { enabled: true, standard: 'lean-verification' };
    const once = withVerify('task', on);
    expect(once.startsWith('task\n\n')).toBe(true);
    expect(once).toContain(VERIFY_MARK);
    expect(once).toContain('`lean-verification`');
    expect(withVerify(once, on)).toBe(once);
    expect(verifyBlock({ enabled: true, standard: '' })).not.toContain('standard_get');
  });

  it('read the command argument', () => {
    expect(parseVerifyArg('')).toBe('show');
    expect(parseVerifyArg(' ON ')).toBe('on');
    expect(parseVerifyArg('off')).toBe('off');
    expect(parseVerifyArg('maybe')).toBeUndefined();
  });
});
