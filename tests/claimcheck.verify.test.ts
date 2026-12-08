import { describe, expect, it } from 'vitest';

import { claimNote, newClaimTrack, noteToolCall, type ClaimTrack } from '../hooks/lib/claimcheck.ts';
import { isLookCall, verifyClaim } from '../hooks/lib/claimverify.ts';

const READ = 'mcp__Claude_Browser__read_page';
const SHOT = 'mcp__Claude_Browser__computer';

function track(...calls: Array<[string, Record<string, unknown>, string]>): ClaimTrack {
  const t = newClaimTrack();
  for (const [tool, input, result] of calls) noteToolCall(t, tool, input, result);
  return t;
}
const EDIT: [string, Record<string, unknown>, string] = ['Edit', { file_path: 'a.ts' }, 'ok'];

describe('isLookCall', () => {
  it('is true for page reads and screenshots of browser and screen tools', () => {
    expect(isLookCall(READ, {})).toBe(true);
    expect(isLookCall('mcp__Claude_Browser__get_page_text', {})).toBe(true);
    expect(isLookCall('mcp__claude-in-chrome__read_page', {})).toBe(true);
    expect(isLookCall('mcp__remote-devices__Claude_Browser__find', {})).toBe(true);
    expect(isLookCall(SHOT, { action: 'screenshot' })).toBe(true);
    expect(isLookCall(SHOT, { action: 'zoom' })).toBe(true);
    expect(isLookCall('mcp__playwright__browser_snapshot', {})).toBe(true);
  });

  it('is false for clicks, navigation and other tools', () => {
    expect(isLookCall(SHOT, { action: 'left_click' })).toBe(false);
    expect(isLookCall('mcp__Claude_Browser__navigate', {})).toBe(false);
    expect(isLookCall('Read', {})).toBe(false);
    expect(isLookCall('mcp__other__read_page', {})).toBe(false);
  });
});

describe('verifyClaim', () => {
  it('finds verified, проверено and работает claims and quotes the sentence', () => {
    expect(verifyClaim('Done. Everything is verified.')?.quote).toBe('Everything is verified.');
    expect(verifyClaim('Готово. Проверено, всё работает.')?.quote).toBe('Проверено, всё работает.');
    expect(verifyClaim('Кнопка работает.')).toBeDefined();
    expect(verifyClaim('It works as expected now.')).toBeDefined();
  });

  it('does not count negated claims or other words', () => {
    expect(verifyClaim('Это не проверено.')).toBeUndefined();
    expect(verifyClaim('The result is unverified.')).toBeUndefined();
    expect(verifyClaim('Not verified yet.')).toBeUndefined();
    expect(verifyClaim('Это не работает.')).toBeUndefined();
    expect(verifyClaim('Нужна проверка, непроверенное остаётся.')).toBeUndefined();
    expect(verifyClaim('')).toBeUndefined();
  });

  it('marks a claim about the running app as live', () => {
    expect(verifyClaim('Проверено в живом приложении.')?.live).toBe(true);
    expect(verifyClaim('Verified in the browser.')?.live).toBe(true);
    expect(verifyClaim('Verified with the unit tests.')?.live).toBe(false);
  });
});

describe('claimNote, firm form', () => {
  it('is firm when the claim comes after an edit with nothing run or read since', () => {
    const note = claimNote(track(EDIT), 'Всё проверено в живом приложении.');
    expect(note).toContain('<claim-note>Not verified: the answer claims "Всё проверено в живом приложении."');
    expect(note).toContain('read no page and took no screenshot');
    expect(note).toContain('after its last edit (step 1)');
    expect(note).toContain('rewrite the claim as unverified');
  });

  it('names the missing check for a plain claim', () => {
    const note = claimNote(track(EDIT), 'Фича работает.');
    expect(note).toContain('ran no successful check, test run or browser read');
  });

  it('is quiet when a check passed or a page was read after the edit', () => {
    expect(claimNote(track(EDIT, ['Bash', { command: 'npm test' }, 'ok']), 'Фича работает.')).toBeUndefined();
    expect(claimNote(track(EDIT, [READ, {}, '<html>']), 'Фича работает.')).toBeUndefined();
    expect(claimNote(track(EDIT, [SHOT, { action: 'screenshot' }, 'img']), 'Проверено в браузере.')).toBeUndefined();
  });

  it('wants a look at the app for a live claim: a passing test run is not enough', () => {
    const t = track(EDIT, ['Bash', { command: 'npm test' }, 'ok']);
    expect(claimNote(t, 'Проверено в живом приложении.')).toContain('<claim-note>Not verified');
  });

  it('is firm again for an edit after the look', () => {
    const t = track([READ, {}, 'page'], EDIT);
    expect(claimNote(t, 'Verified in the browser.')).toContain('after its last edit (step 2)');
  });

  it('leaves a plain claim of an agent that edited nothing, but not a live one', () => {
    const t = track(['Read', { file_path: 'a.ts' }, 'x']);
    expect(claimNote(t, 'The parser works as expected.')).toBeUndefined();
    expect(claimNote(t, 'Verified in the live app.')).toContain('in this loop');
  });

  it('keeps the old pass note first and can be switched off', () => {
    expect(claimNote(track(EDIT), 'All tests pass and verified.')).toContain('This answer says the checks pass');
    expect(claimNote(track(EDIT), 'Фича работает.', false)).toBeUndefined();
  });

  it('does not block an answer with no claim', () => {
    expect(claimNote(track(EDIT), 'Changed the parser. Please check.')).toBeUndefined();
  });
});
