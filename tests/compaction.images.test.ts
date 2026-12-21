import { describe, expect, it } from 'vitest';
import { runCompaction, type EngineMessage } from '../hooks/lib/compaction/adapter.ts';
import { indexImages, UNKNOWN_IMAGE_TOKENS } from '../hooks/lib/compaction/images.ts';
import { messageChars, questionsFor } from '../hooks/lib/compaction/compact.ts';
import { collectToolCalls, resultNote } from '../hooks/lib/compaction/state.ts';
import type { JevAsker } from '../hooks/lib/compaction/types.ts';

const discard: JevAsker = {
  ask: async (_, qs) => ({ answers: Object.fromEntries(Object.keys(qs).map(name => [name, { noul: 0 }])) }),
};

function imageTurn(): EngineMessage[] {
  const result = { type: 'image', file: { type: 'image/png', base64: 'private-frame', dimensions: {
    originalWidth: 2940, originalHeight: 1912, displayWidth: 1470, displayHeight: 956,
  } } };
  return [
    { role: 'user', text: 'locate a flicker', toolUses: [] },
    { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'pic', tool: 'Read', input: { file_path: '/frames/frame.png' } }] },
    { role: 'user', text: '', toolUses: [], handle: 'media', toolResults: [{ tool_use_id: 'pic', text: '', result }] },
  ];
}

describe('image-bearing results in session.compact', () => {
  it('counts displayed pixels once and describes them to Jev without any bytes', () => {
    const turn = imageTurn();
    const [call] = collectToolCalls(turn, 0);
    expect(messageChars(turn[2]!)).toBe(Math.ceil(1874 * 3.5));
    const note = resultNote(call!);
    expect(note).toContain('1 image');
    expect(note).toContain('1874 tokens');
    expect(JSON.stringify(questionsFor(call!))).toContain('1874 tokens');
    expect(JSON.stringify(call)).not.toContain('private-frame');
  });

  it('preserves the original image handle beyond the tail and across owner reminders', async () => {
    const turn = imageTurn();
    turn.push({ role: 'user', toolUses: [], text: '<system-reminder>The user sent a new message while you were working:\nkeep going</system-reminder>' });
    const output = await runCompaction(turn, discard, { preserveRecentMessages: 0 });
    expect(output.messages[2]).toBe(turn[2]);
    expect(output.result.stats.charsBefore).toBe(output.result.stats.charsAfter);
  });

  it('charges old image results against the prune cap even with no text', async () => {
    const turn = imageTurn();
    turn.push({ role: 'user', text: 'a different task', toolUses: [] });
    const output = await runCompaction(turn, discard, { preserveRecentMessages: 0, maxPruneRatio: 0.8 });
    expect(output.result.stats.restored).toBe(1);
    expect(output.messages[2]).toBe(turn[2]);
    expect(output.ratio).toBeLessThanOrEqual(0.8);
    const uncapped = await runCompaction(turn, discard, { preserveRecentMessages: 0 });
    expect(uncapped.ratio).toBeGreaterThan(0.95);
  });
});

it('indexes multiple API-only image blocks and protects the whole handled mixed row', async () => {
  const turn = imageTurn();
  const host = turn[2]!;
  host.toolResults = [{ tool_use_id: 'pic', text: '' }, { tool_use_id: 'other', text: 'a sibling' }];
  turn[1]!.toolUses.push({ tool_use_id: 'other', tool: 'Bash', input: {} });
  Object.freeze(host.toolResults[0]);
  indexImages(turn, [{ role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'pic', content: [{ type: 'image' }, { type: 'text', text: '' }, { type: 'image' }] },
  ] }]);
  expect(collectToolCalls(turn, 0)[0]?.images).toEqual({ count: 2, tokens: 2 * UNKNOWN_IMAGE_TOKENS });
  expect((await runCompaction(turn, discard, { preserveRecentMessages: 0 })).messages[2]).toBe(host);
});
