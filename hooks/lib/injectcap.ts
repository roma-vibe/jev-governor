// What the mod adds to a prompt (memory notes, the corporation's brief, other blocks), measured for
// the ledger and kept under `inject.maxChars`. Pure: no engine interface, no I/O.

export type InjectKind = 'memory' | 'corp' | 'capsule' | 'other';

/** The kind of one added block, by how it starts. */
export function injectKind(text: string): InjectKind {
  const head = text.trimStart().slice(0, 200);
  if (head.startsWith('<memory')) return 'memory';
  if (head.startsWith('<corporation')) return 'corp';
  if (head.includes('<capsule') || head.includes('context capsule')) return 'capsule';
  return 'other';
}

/** Cut order under the cap: the first kind loses its tail first. The memory carries the owner's rules, so it goes last. */
const CUT_ORDER: readonly InjectKind[] = ['other', 'capsule', 'corp', 'memory'];

export type CapResult = { blocks: string[]; sizes: Partial<Record<InjectKind, number>>; total: number; cut: number };

/**
 * Sizes of the added blocks by kind and, with `maxChars` > 0 and the total above it, the blocks with
 * tails cut in `CUT_ORDER` until the total fits. A cut block keeps its head and ends with a line
 * saying how much was left out; a block left with under 200 characters is dropped whole.
 */
export function capBlocks(blocks: readonly string[], maxChars: number): CapResult {
  const sizes: Partial<Record<InjectKind, number>> = {};
  for (const b of blocks) sizes[injectKind(b)] = (sizes[injectKind(b)] ?? 0) + b.length;
  const total = blocks.reduce((sum, b) => sum + b.length, 0);
  if (maxChars <= 0 || total <= maxChars) return { blocks: [...blocks], sizes, total, cut: 0 };
  const out: (string | undefined)[] = [...blocks];
  let over = total - maxChars;
  for (const kind of CUT_ORDER) {
    for (let i = out.length - 1; i >= 0 && over > 0; i--) {
      const b = out[i];
      if (b === undefined || injectKind(b) !== kind) continue;
      const note = `\n[jev-governor: ${kind} block cut by ${over} of ${b.length} chars to fit inject.maxChars]`;
      const keep = b.length - over - note.length;
      if (keep < 200) {
        out[i] = undefined;
        over -= b.length;
      } else {
        const cutText = b.slice(0, keep) + note;
        out[i] = cutText;
        over -= b.length - cutText.length;
      }
    }
  }
  const kept = out.filter((b): b is string => b !== undefined);
  return { blocks: kept, sizes, total, cut: total - kept.reduce((sum, b) => sum + b.length, 0) };
}
