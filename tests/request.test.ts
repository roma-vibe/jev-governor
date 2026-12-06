import { describe, expect, it } from 'vitest';

import { AGENT_REQUESTS_MAX, consultedRequest, currentRequest, freshRequests, isConsultTool, rememberAgent, requestId, requestOf, setRequest } from '../hooks/lib/request.ts';

const A = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const B = '1b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const X = '2c3d4e5f-6a7b-4c8d-ae9f-1a2b3c4d5e6f';

describe('Corpags requests of ledger entries', () => {
  it("a session has the last consult's request; a failed consult leaves none", () => {
    const r = freshRequests();
    setRequest(r, 's1', A);
    setRequest(r, 's2', X);
    expect(currentRequest(r, 's1')).toBe(A);
    setRequest(r, 's1', B);
    expect(currentRequest(r, 's1')).toBe(B);
    setRequest(r, 's1', undefined);
    expect([currentRequest(r, 's1'), currentRequest(r, 's2'), currentRequest(r, undefined)]).toEqual([undefined, X, undefined]);
  });

  it('a subagent keeps the request of its spawn; others take the current one; non-spend kinds none', () => {
    const r = freshRequests();
    setRequest(r, 's1', A);
    rememberAgent(r, 'agent-1', currentRequest(r, 's1'));
    setRequest(r, 's1', B);
    rememberAgent(r, 'agent-1', B);
    expect(requestOf(r, 's1', 'usage', 'agent-1')).toBe(A);
    expect(requestOf(r, 's1', 'usage', 'agent-2')).toBe(B);
    expect(requestOf(r, 's1', 'turn', undefined)).toBe(B);
    expect(requestOf(r, 's1', 'mod-call', undefined)).toBe(B);
    expect(requestOf(r, 's1', 'memory', undefined)).toBeUndefined();
    expect(requestOf(r, 's2', 'usage', undefined)).toBeUndefined();
  });

  it("takes only the service's shape, a lowercase UUID, and forgets the oldest agents past the cap", () => {
    expect(requestId(A)).toBe(A);
    for (const bad of ['req-a', 'r1', A.toUpperCase(), `${A}x`, ` ${A}`, A.replace(/-/g, ''), '../etc', '', 7, undefined]) expect(requestId(bad)).toBeUndefined();
    const r = freshRequests();
    setRequest(r, 's1', 'req-a');
    expect(currentRequest(r, 's1')).toBeUndefined();
    for (let i = 0; i <= AGENT_REQUESTS_MAX; i++) rememberAgent(r, `a${i}`, A);
    expect(r.agents.size).toBe(AGENT_REQUESTS_MAX);
    expect(r.agents.has('a0')).toBe(false);
  });

  it("finds the request a model's own consult call opened, in the service's shape only", () => {
    expect([isConsultTool('mcp__corpags__consult'), isConsultTool('mcp__Corpags__consult'), isConsultTool('mcp__corpags__report'), isConsultTool('mcp__other__consult'), isConsultTool('consult')]).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    const reply = JSON.stringify({ requestId: B, status: 'brief', text: 'Brief.' });
    expect(consultedRequest(reply)).toBe(B);
    expect(consultedRequest([{ type: 'text', text: reply }])).toBe(B);
    expect(consultedRequest({ content: [{ type: 'text', text: JSON.stringify(reply) }] })).toBe(B);
    expect(consultedRequest({ structuredContent: { requestId: A } })).toBe(A);
    expect(consultedRequest(JSON.stringify({ requestId: 'req-a', text: 'x' }))).toBeUndefined();
    expect(consultedRequest('no request here')).toBeUndefined();
    expect(consultedRequest(undefined)).toBeUndefined();
  });

  it('reads the request from the heading Corpags puts on a brief or a work packet', () => {
    // Exactly as services/corp/src/pipeline/text.rs writes them (brief :529, packet :281); the MCP
    // `consult` returns only this text.
    const brief = '# Brief from Shop (request `01a2135b-ca0a-719d-8074-8cc667592bd5`)\nThe owner\'s rules.\n\n## What the staff know\n- Payments go through Stripe.';
    const packet =
      '# Corpags work packet (request `4e5f6a7b-8c9d-4eaf-8b1c-3d4e5f6a7b8c`)\n\nYou now speak for the staff of the corporations below. The roles do no work: each answers only from its facts.';
    expect(consultedRequest(brief)).toBe('01a2135b-ca0a-719d-8074-8cc667592bd5');
    expect(consultedRequest(packet)).toBe('4e5f6a7b-8c9d-4eaf-8b1c-3d4e5f6a7b8c');
    // The engine's two shapes of an MCP result: the joined text, or the content array.
    expect(consultedRequest([{ type: 'text', text: brief }])).toBe('01a2135b-ca0a-719d-8074-8cc667592bd5');
    expect(consultedRequest({ content: [{ type: 'text', text: packet }], isError: false })).toBe('4e5f6a7b-8c9d-4eaf-8b1c-3d4e5f6a7b8c');
    // Not the service's shape, or not on a heading line: nothing.
    expect(consultedRequest('# Brief from Shop (request `REQ-1`)\n')).toBeUndefined();
    expect(consultedRequest('# Brief from Shop (request `01A2135B-CA0A-719D-8074-8CC667592BD5`)\n')).toBeUndefined();
    expect(consultedRequest('The earlier task (request `01a2135b-ca0a-719d-8074-8cc667592bd5`) is closed.')).toBeUndefined();
  });
});
