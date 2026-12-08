import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../hooks/lib/config.ts';
import { capLine, capOutput, cutNote, MAX_LINE_CHARS } from '../hooks/lib/outputcap.ts';
import { planTrim, renderTrim, type TrimSettings } from '../hooks/lib/trim.ts';

const BRIEF: TrimSettings = { minChars: 6000, hugeChars: 40000, headLines: 5, tailLines: 15, contextLines: 1, maxChars: 3000 };

describe('output cap', () => {
  it('defaults to 60 000 characters and can be switched off', () => {
    expect(resolveConfig({}).trim.outputCapChars).toBe(60_000);
    expect(resolveConfig({ trim: { outputCapChars: 0 } }).trim.outputCapChars).toBe(0);
    expect(resolveConfig({ trim: { outputCapChars: 5 } }).trim.outputCapChars).toBe(10_000);
  });

  it('leaves a result within the cap alone', () => {
    expect(capOutput('x'.repeat(60_000), 60_000)).toBeUndefined();
    expect(capOutput('x'.repeat(900_000), 0)).toBeUndefined();
  });

  it('cuts a huge result to its head and tail with a note, within the cap', () => {
    const lines = Array.from({ length: 40_000 }, (_, i) => `line ${i} ${'.'.repeat(30)}`);
    const text = lines.join('\n');
    const capped = capOutput(text, 60_000, '/data/outputs/s/t1.txt')!;
    expect(capped.text.length).toBeLessThanOrEqual(60_000);
    expect(capped.text.startsWith('line 0 ')).toBe(true);
    expect(capped.text.endsWith(lines.at(-1)!)).toBe(true);
    expect(capped.text).toContain(`[cut ${capped.cut} chars: rerun with a filter, or grep /data/outputs/s/t1.txt]`);
    expect(capped.cut).toBe(text.length - capped.text.length + `\n${cutNote(capped.cut, '/data/outputs/s/t1.txt')}\n`.length);
  });

  it('cuts a single 1.6 MB line too (cargo metadata, 2026-12-03)', () => {
    const json = `{"packages":[${'{"name":"crate","version":"1.0.0"},'.repeat(48_000)}{}]}`;
    const capped = capOutput(`rc=0\n${json}\nrc=0`, 60_000)!;
    expect(capped.text.length).toBeLessThanOrEqual(60_000);
    expect(capped.text).toMatch(/\[cut \d+ chars: rerun with a filter\]/);
  });
});

describe('a trim keeps no monster line', () => {
  it('shortens a kept line past MAX_LINE_CHARS to its head and tail', () => {
    const line = `HEAD${'a'.repeat(50_000)}TAIL`;
    const out = capLine(line);
    expect(out.length).toBeLessThanOrEqual(MAX_LINE_CHARS + 60);
    expect(out.startsWith('HEAD')).toBe(true);
    expect(out.endsWith('TAIL')).toBe(true);
    expect(out).toContain('rerun with a filter');
    expect(capLine('short')).toBe('short');
  });

  it('a six-line output with a 1.6 MB line renders small, not whole (the ledger row of 2026-12-03)', () => {
    const json = `{"packages":[${'{"name":"crate"},'.repeat(100_000)}{}]}`;
    const text = ['warning: unused manifest key', json, 'rc=0', '    Checking m-billing v0.1.0', '    Finished `dev` profile in 2.1s', ''].join('\n');
    const plan = planTrim(text, false, BRIEF);
    const out = renderTrim(plan, { settings: BRIEF, originalChars: text.length });
    expect(out.charsAfter).toBeLessThan(6_000);
    expect(out.charsAfter).toBeLessThan(out.charsBefore);
    expect(out.text).toContain('Finished `dev` profile');
  });
});
