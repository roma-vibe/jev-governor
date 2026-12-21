import { describe, expect, it } from 'vitest';
import { limitsBody, parseConsult, shownIds } from '../hooks/lib/corp.ts';

describe('corp', () => {
  it('keeps the degradation reason without an echoed provider error body', () => {
    const reply = parseConsult(JSON.stringify({
      requestId: 'r', status: 'packet', text: 'data',
      degraded: 'model provider 401 Unauthorized: {"message":"private-provider-body"}',
    }));
    expect(reply?.degraded).toContain('401');
    expect(JSON.stringify(reply)).not.toContain('private-provider-body');
  });

  it("limitsBody: Claude's windows in the shape the corporations' limits list takes", () => {
    const resetsAt = '2026-11-20T15:00:00.000Z';
    expect(
      limitsBody([
        { kind: 'five_hour', percentUsed: 41.26, resetsAt },
        { kind: 'seven_day', percentUsed: 12 },
        { kind: 'seven_day_opus', percentUsed: -3, resetsAt: 'not a date' },
        { kind: 'broken', percentUsed: Number.NaN },
      ]),
    ).toEqual({
      windows: [
        { id: '5h', usedPercent: 41.3, resetsAt: Date.parse(resetsAt) },
        { id: '7d', usedPercent: 12 },
        { id: 'seven_day_opus', label: 'seven day opus', usedPercent: 0 },
      ],
    });
    expect(limitsBody([])).toBeUndefined();
  });

  it('shownIds and parseConsult read what the chat and the service gave', () => {
    expect(shownIds('- a rule (id 20261118-213455-sbqfq5)\n- again (id 20261118-213455-sbqfq5)')).toEqual(['20261118-213455-sbqfq5']);
    expect(parseConsult('{"requestId":"r","status":"brief","text":"hi","facts":[1,2]}')).toEqual({ requestId: 'r', status: 'brief', text: 'hi', facts: 2 });
    expect(parseConsult('nope')).toBeUndefined();
    expect(parseConsult(JSON.stringify({ requestId: 'r', status: 'packet', text: 'data', degraded: 'model pass failed' })))
      .toMatchObject({ status: 'packet', degraded: 'model pass failed' });
  });
});
