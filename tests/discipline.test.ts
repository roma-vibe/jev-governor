import { describe, expect, it } from 'vitest';

import { DEFAULT_CONFIG, resolveConfig } from '../hooks/lib/config.ts';
import { afterCall, newDiscipline, onOwnerMessage, onStop, resetDiscipline, type Discipline, type DisciplineConfig } from '../hooks/lib/discipline.ts';
import { MAX_NOTES } from '../hooks/lib/reqnote.ts';
import { T3 } from './fixtures/abtasks.ts';

const ON: DisciplineConfig = { requirements: true, pendingRun: true };
const TASK = 'Rename the flag to `--quiet`.\n1. Keep the old alias working\n2. Document it in README.md\nAdd tests: empty input, a missing key.';

const edit = { tool: 'Edit', input: { file_path: '/repo/src/a.ts' }, output: 'ok', failed: false };
const commit = { tool: 'Bash', input: { command: 'git add -A && git commit -qm x' }, output: '[main abc] x', failed: false };

function task(text = TASK, cfg: DisciplineConfig = ON): Discipline {
  const d = newDiscipline();
  onOwnerMessage(d, cfg, text, false, DEFAULT_CONFIG);
  return d;
}

describe('the owner task turn fills the list', () => {
  it('lists the requirements of a first request and says so for the ledger', () => {
    const d = newDiscipline();
    const logged = onOwnerMessage(d, ON, TASK, false, DEFAULT_CONFIG);
    expect(logged).toBe(`requirements: ${d.reqs.items.length} listed from the task`);
    expect(d.reqs.items).toContain('Keep the old alias working');
    expect(d.reqs.items).toContain('test: empty input');
  });

  it('lists nothing for chatter, a status ask or a message with no requirements, and keeps the old list', () => {
    const d = task();
    const before = [...d.reqs.items];
    expect(onOwnerMessage(d, ON, 'как дела?', true, DEFAULT_CONFIG)).toBeUndefined();
    expect(onOwnerMessage(d, ON, 'ok thanks', true, DEFAULT_CONFIG)).toBeUndefined();
    expect(d.reqs.items).toEqual(before);
  });

  it('a new task replaces the list and starts the reminders over', () => {
    const d = task();
    afterCall(d, ON, 'main', edit);
    afterCall(d, ON, 'main', commit);
    expect(d.reqs.notes).toBe(1);
    onOwnerMessage(d, ON, '1. Remove the legacy route\n2. Never touch the lockfile', true, DEFAULT_CONFIG);
    expect(d.reqs.items).toContain('Remove the legacy route');
    expect(d.reqs.notes).toBe(0);
  });

  it('does nothing when the guard is off', () => {
    const d = newDiscipline();
    expect(onOwnerMessage(d, { requirements: false, pendingRun: true }, TASK, false, DEFAULT_CONFIG)).toBeUndefined();
    expect(d.reqs.items).toEqual([]);
  });

  it('lists the T3 task with its keep-every-requirement line', () => {
    const d = newDiscipline();
    onOwnerMessage(d, ON, T3, false, DEFAULT_CONFIG);
    expect(d.reqs.items).toContain('Keep every requirement the rule has now');
  });
});

describe('the checklist at a commit', () => {
  it('is added to the commit result once per commit, after edits', () => {
    const d = task();
    expect(afterCall(d, ON, 'main', commit).notes).toEqual([]);
    afterCall(d, ON, 'main', edit);
    const out = afterCall(d, ON, 'main', commit);
    expect(out.notes).toHaveLength(1);
    expect(out.notes[0]).toMatch(/^<requirements-note>Before you finish, check each requirement of the task against your diff and say which is met: 1\) "/);
    expect(out.notes[0]).toContain('3) "Document it in README.md"');
    expect(out.log).toEqual([`requirements: checklist of ${d.reqs.items.length} at commit`]);
    expect(afterCall(d, ON, 'main', commit).notes).toEqual([]);
    afterCall(d, ON, 'main', edit);
    expect(afterCall(d, ON, 'main', commit).notes).toHaveLength(1);
  });

  it('is not said for a failed commit, a scratch edit, a subagent commit, or with no list', () => {
    const d = task();
    afterCall(d, ON, 'main', edit);
    expect(afterCall(d, ON, 'main', { ...commit, failed: true }).notes).toEqual([]);
    const s = task();
    afterCall(s, ON, 'main', { ...edit, input: { file_path: '/private/tmp/claude-501/s/1/scratchpad/x.md' } });
    expect(afterCall(s, ON, 'main', commit).notes).toEqual([]);
    const a = task();
    afterCall(a, ON, 'agent-1', edit);
    expect(afterCall(a, ON, 'agent-1', commit).notes).toEqual([]);
    const none = newDiscipline();
    afterCall(none, ON, 'main', edit);
    expect(afterCall(none, ON, 'main', commit).notes).toEqual([]);
  });

  it('is capped per task', () => {
    const d = task();
    let said = 0;
    for (let i = 0; i < MAX_NOTES + 3; i++) {
      afterCall(d, ON, 'main', edit);
      said += afterCall(d, ON, 'main', commit).notes.length;
    }
    expect(said).toBe(MAX_NOTES);
  });

  it('says both notes at one commit when a check run is pending too', () => {
    const d = task();
    afterCall(d, ON, 'main', edit);
    afterCall(d, ON, 'main', {
      tool: 'mcp__my-simple-shell__start_run',
      input: { command: 'npm test', path: '/r' },
      output: JSON.stringify({ run: { id: 5, state: 'running', command: 'npm test' } }),
      failed: false,
    });
    const out = afterCall(d, ON, 'main', commit);
    expect(out.notes).toHaveLength(2);
    expect(out.notes.some((n) => n.startsWith('<run-note>'))).toBe(true);
    expect(out.notes.some((n) => n.startsWith('<requirements-note>'))).toBe(true);
  });
});

describe('the checklist before a final answer', () => {
  it('holds the Stop once after edits, with the checklist as the reason', () => {
    const d = task();
    afterCall(d, ON, 'main', edit);
    const hold = onStop(d, ON, {});
    expect(hold?.reason).toMatch(/^<requirements-note>Before you finish, check each requirement/);
    expect(hold?.log).toContain('requirements');
    expect(onStop(d, ON, {})).toBeUndefined();
  });

  it('does not hold without edits, after a commit that already said it, for a subagent, or while background work runs', () => {
    expect(onStop(task(), ON, {})).toBeUndefined();
    const c = task();
    afterCall(c, ON, 'main', edit);
    afterCall(c, ON, 'main', commit);
    expect(onStop(c, ON, {})).toBeUndefined();
    const s = task();
    afterCall(s, ON, 'main', edit);
    expect(onStop(s, ON, { agentId: 'a1' })).toBeUndefined();
    const b = task();
    afterCall(b, ON, 'main', edit);
    expect(onStop(b, ON, { background: [{ id: 'x', status: 'running' }] })).toBeUndefined();
    expect(onStop(b, ON, { crons: 1 })).toBeUndefined();
    expect(onStop(b, ON, {})).toBeDefined();
  });

  it('puts the run hold before the checklist, and the checklist after the run ended', () => {
    const d = task();
    afterCall(d, ON, 'main', edit);
    afterCall(d, ON, 'main', {
      tool: 'mcp__my-simple-shell__start_run',
      input: { command: 'npm test', path: '/r' },
      output: JSON.stringify({ run: { id: 5, state: 'running', command: 'npm test' } }),
      failed: false,
    });
    expect(onStop(d, ON, {})?.reason).toContain('check run 5 is still going');
    expect(onStop(d, ON, {})?.reason).toMatch(/^<requirements-note>/);
    expect(onStop(d, ON, {})).toBeUndefined();
  });
});

describe('reset and config', () => {
  it('a new chat forgets the list and the runs', () => {
    const d = task();
    afterCall(d, ON, 'main', edit);
    resetDiscipline(d);
    expect(d.reqs.items).toEqual([]);
    expect(onStop(d, ON, {})).toBeUndefined();
  });

  it('both switches are on by default and can be turned off', () => {
    expect(DEFAULT_CONFIG.discipline).toEqual({ requirements: true, pendingRun: true });
    expect(resolveConfig({}).discipline).toEqual({ requirements: true, pendingRun: true });
    expect(resolveConfig({ discipline: { requirements: false } }).discipline).toEqual({ requirements: false, pendingRun: true });
    expect(resolveConfig({ discipline: { pendingRun: false } }).discipline).toEqual({ requirements: true, pendingRun: false });
  });
});
