import { describe, expect, it } from 'vitest';
import { AGENT_TOOLS, agentCap, runningAgents } from '../hooks/lib/agentcap.ts';

describe('agent limit', () => {
  const cfg = { warnAt: 6, max: 30 };

  it('counts live agents of the list plus calls not listed yet; without a list, the agents seen', () => {
    const listed = ['running', 'waiting', 'pending', 'idle', 'completed', 'failed', 'killed'].map((status, i) => ({ id: `a${i}`, status }));
    expect(runningAgents({ listed, starting: 2, seen: 99 })).toBe(5);
    expect(runningAgents({ starting: 1, seen: 4 })).toBe(5);
    // A state name the mod does not know counts as running; ended ones in any case do not.
    const odd = ['working', 'Held', 'COMPLETED', 'cancelled'].map((status, i) => ({ id: `b${i}`, status }));
    expect(runningAgents({ listed: odd, starting: 0, seen: 0 })).toBe(2);
  });

  it('lets a call through below warnAt, with the owner\'s note from warnAt, refuses it at max', () => {
    expect(agentCap(5, cfg)).toEqual({ action: 'allow' });
    const warn = agentCap(6, cfg);
    expect(warn).toEqual({ action: 'warn', note: 'More than 6 agents running: the owner wants any run above 6 agents agreed with him in the plan before starting.' });
    expect(agentCap(29, cfg).action).toBe('warn');
    const deny = agentCap(30, cfg);
    expect(deny.action).toBe('deny');
    expect(deny.action === 'deny' && deny.reason).toContain('30 agents are already running');
  });

  it('a limit of 0 is off', () => {
    expect(agentCap(100, { warnAt: 0, max: 0 })).toEqual({ action: 'allow' });
    expect(agentCap(100, { warnAt: 0, max: 200 })).toEqual({ action: 'allow' });
  });

  it('knows both names of the tool', () => {
    expect(AGENT_TOOLS.has('Agent') && AGENT_TOOLS.has('Task')).toBe(true);
  });
});
