import { describe, expect, it } from 'vitest';

import { capBlocks, injectKind } from '../hooks/lib/injectcap.ts';

const mem = `<memory source="earlier sessions">${'m'.repeat(3000)}</memory>`;
const corp = `<corporation source="corpags">${'c'.repeat(6000)}</corporation>`;
const other = `note ${'o'.repeat(1000)}`;

describe('injectKind', () => {
  it('reads the kind from the start', () => {
    expect(injectKind(mem)).toBe('memory');
    expect(injectKind(`  ${corp}`)).toBe('corp');
    expect(injectKind(other)).toBe('other');
  });
});

describe('capBlocks', () => {
  it('measures and keeps everything without a cap', () => {
    const r = capBlocks([mem, corp], 0);
    expect(r.blocks).toEqual([mem, corp]);
    expect(r.sizes).toEqual({ memory: mem.length, corp: corp.length });
    expect(r.total).toBe(mem.length + corp.length);
    expect(r.cut).toBe(0);
  });

  it('keeps everything under the cap', () => {
    expect(capBlocks([mem], 100_000).cut).toBe(0);
  });

  it('cuts other blocks first, then the corporation, and leaves the memory while others can give', () => {
    const r = capBlocks([mem, corp, other], mem.length + 4000);
    expect(r.blocks[0]).toBe(mem);
    const total = r.blocks.reduce((s, b) => s + b.length, 0);
    expect(total).toBeLessThanOrEqual(mem.length + 4000);
    expect(r.blocks.some((b) => b.startsWith('note'))).toBe(false);
    const c = r.blocks.find((b) => b.startsWith('<corporation'));
    expect(c).toBeDefined();
    expect(c).toContain('cut by');
    expect(r.cut).toBe(r.total - total);
  });

  it('drops a block that would keep under 200 characters', () => {
    const r = capBlocks([mem, other], mem.length + 50);
    expect(r.blocks).toEqual([mem]);
  });

  it('cuts the memory last, when it alone is over', () => {
    const r = capBlocks([mem], 1000);
    expect(r.blocks).toHaveLength(1);
    expect(r.blocks[0]?.length ?? 0).toBeLessThanOrEqual(1000);
    expect(r.blocks[0]?.startsWith('<memory')).toBe(true);
  });
});
