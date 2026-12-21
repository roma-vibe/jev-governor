import { expect, it } from 'vitest';
import { runCompaction, type EngineMessage } from '../hooks/lib/compaction/adapter.ts';
import type { JevAsker } from '../hooks/lib/compaction/types.ts';

const discard: JevAsker = {
  ask: async (_, qs) => ({ answers: Object.fromEntries(Object.keys(qs).map(name => [name, { noul: 0 }])) }),
};

function probe(id: string, text: string): EngineMessage[] {
  return [
    { role: 'assistant', handle: 'call-' + id, toolUses: [{ tool_use_id: id, tool: 'Bash',
      input: { command: 'probe ' + id, description: 'Check the ' + id + ' hypothesis' } }], text: '' },
    { role: 'user', handle: 'result-' + id, toolUses: [], toolResults: [{ tool_use_id: id, text }], text: '' },
  ];
}

it('keeps bounded first-hand findings and negative results across repeated pruning until a new prompt', async () => {
  const task: EngineMessage = { role: 'user', text: 'trace the flicker', toolUses: [] };
  const observations = [...probe('SDK', 'NSScrollEdgeEffect.h'), ...probe('WebKit', '_topScrollPocket: nil')];
  let messages = [task, ...observations];
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 0; i < 50; i++) messages.push(...probe(pass + '-' + i, 'x'.repeat(1000)));
    const output = await runCompaction(messages, discard, { preserveRecentMessages: 0 });
    for (const row of observations) expect(output.messages.includes(row)).toBe(true);
    expect(output.result.stats.charsAfter).toBeLessThan(25_000);
    messages = output.messages;
  }
  messages.push({ role: 'user', toolUses: [], text: 'new task' });
  expect((await runCompaction(messages, discard, { preserveRecentMessages: 0 })).messages).toHaveLength(2);
});

it('retains a handled parallel call instead of giving surviving tools a fresh assistant row', async () => {
  const [first, a] = probe('a', 'one');
  const [second, b] = probe('b', 'two');
  const group = { ...first!, toolUses: [...first!.toolUses, ...second!.toolUses] };
  const task: EngineMessage = { role: 'user', text: 'trace the flicker', toolUses: [] };
  const output = await runCompaction([task, group, a!, b!], discard, { preserveRecentMessages: 1, evidenceChars: 0 });
  expect(output.messages[1]).toBe(group);
  expect(output.messages).toContain(a);
});

it('a hidden earlier conversation excerpt cannot reset the evidence boundary', async () => {
  const task: EngineMessage = { role: 'user', text: 'trace the flicker', toolUses: [] };
  const note: EngineMessage = { role: 'user', text: 'Earlier conversation excerpts in order, for reference only.\nassistant: earlier message', toolUses: [] };
  const rows = probe('SDK', 'NSScrollEdgeEffect.h');
  const output = await runCompaction([task, ...rows, note], discard, { preserveRecentMessages: 0 });
  expect(output.messages).toContain(rows[1]);
});
