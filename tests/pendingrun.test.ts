import { describe, expect, it } from 'vitest';

import { afterCall, newDiscipline, onStop, type Discipline, type DisciplineConfig } from '../hooks/lib/discipline.ts';
import { isCommitCommand, workEvent } from '../hooks/lib/workcalls.ts';
import { parseRuns } from '../hooks/lib/runrecords.ts';
import { findTranscript, replaySteps } from './helpers/replay.ts';

const ON: DisciplineConfig = { requirements: true, pendingRun: true };
const START = 'mcp__my-simple-shell__start_run';
const GET = 'mcp__my-simple-shell__get_run';
const RECIPE = 'mcp__mcp-recipes__run';
const CHECK = 'cargo test -p app-corp';

const rec = (id: number, state: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ logs: ['[app] $ x'], run: { id, state, command: CHECK, label: 'tests', exitCode: state === 'running' ? null : 0, ...extra } });

type Call = { tool: string; input: Record<string, unknown>; output?: string; failed?: boolean };

function feed(d: Discipline, calls: Call[], loop = 'main', cfg = ON): { notes: string[]; log: string[] } {
  const all = { notes: [] as string[], log: [] as string[] };
  for (const c of calls) {
    const out = afterCall(d, cfg, loop, { tool: c.tool, input: c.input, output: c.output ?? '', failed: c.failed ?? false });
    all.notes.push(...out.notes);
    all.log.push(...out.log);
  }
  return all;
}

const edit: Call = { tool: 'Edit', input: { file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' }, output: 'ok' };
const startRunning: Call = { tool: START, input: { command: CHECK, path: '/repo' }, output: rec(7, 'running') };
const commit: Call = { tool: 'Bash', input: { command: 'git add -A && git commit -qm "x"' }, output: '[main abc] x' };

describe('commit and edit detection', () => {
  it('sees git commit in a chain, with -C, and not --dry-run or a plain log', () => {
    expect(isCommitCommand('cd /repo && git add -A && git commit -m x')).toBe(true);
    expect(isCommitCommand('git -C /repo commit -m x')).toBe(true);
    expect(isCommitCommand('git commit --dry-run')).toBe(false);
    expect(isCommitCommand('git log --oneline')).toBe(false);
    expect(isCommitCommand('echo "git commit"')).toBe(false);
  });

  it('counts a commit run through My Simple Shell or the recipe, and ignores scratch edits and failed commits', () => {
    expect(workEvent(START, { command: 'git commit -am x', path: '/r' }, rec(1, 'succeeded'))).toBe('commit');
    expect(workEvent(RECIPE, { recipe: 'my-simple-shell/run', args: { command: 'git commit -am x', path: '/r' } }, '{}')).toBe('commit');
    expect(workEvent('Write', { file_path: '/private/tmp/claude-501/s/1/scratchpad/n.txt' }, 'ok')).toBeUndefined();
    expect(workEvent('Bash', { command: 'git commit -m x' }, 'Exit code 1\nnothing to commit')).toBeUndefined();
    expect(workEvent('Edit', { file_path: '/repo/a.ts' }, 'ok')).toBe('edit');
  });
});

describe('parseRuns', () => {
  it('reads start_run, a list, a flat recipe record and a cut result', () => {
    expect(parseRuns(rec(3, 'running')).records[0]).toMatchObject({ id: 3, state: 'running' });
    expect(parseRuns(JSON.stringify([{ id: 1, state: 'failed', command: 'x' }, { id: 2, state: 'running', command: 'y' }]))).toMatchObject({ list: true });
    expect(parseRuns('{"id":9,"label":"t","state":"running","took":"2m"}').records[0]).toMatchObject({ id: 9, state: 'running' });
    expect(parseRuns('{"logs":["a","b"],"run":{"command":"x","id":4,"state":"running","star').records[0]).toMatchObject({ id: 4 });
    expect(parseRuns('plain text').records).toEqual([]);
  });
});

describe('a commit while a check run is pending', () => {
  it('adds a run note once per run and nothing when the run has ended', () => {
    const d = newDiscipline();
    d.reqs.items = [];
    const first = feed(d, [edit, startRunning, commit]);
    expect(first.notes).toHaveLength(1);
    expect(first.notes[0]).toContain('check run is still going (7)');
    expect(first.notes[0]).toContain('read its result before committing');
    const second = feed(d, [edit, commit]);
    expect(second.notes).toEqual([]);

    const e = newDiscipline();
    const none = feed(e, [edit, startRunning, { tool: GET, input: { run: 7 }, output: rec(7, 'succeeded') }, commit]);
    expect(none.notes).toEqual([]);
  });

  it('does not track a dev server (a run with a port) or a command that is not a check', () => {
    const d = newDiscipline();
    const out = feed(d, [
      edit,
      { tool: START, input: { command: 'npm run dev', port: 4100, path: '/r' }, output: rec(8, 'running', { port: 4100 }) },
      { tool: START, input: { command: 'sleep 100', path: '/r' }, output: rec(9, 'running') },
      commit,
    ]);
    expect(out.notes).toEqual([]);
  });

  it('is switched off by the config', () => {
    const d = newDiscipline();
    const out = feed(d, [edit, startRunning, commit], 'main', { requirements: false, pendingRun: false });
    expect(out.notes).toEqual([]);
    expect(onStop(d, { requirements: false, pendingRun: false }, {})).toBeUndefined();
  });
});

describe('a Stop while a check run is pending', () => {
  it('holds once per run, with the reason of the task', () => {
    const d = newDiscipline();
    feed(d, [edit, startRunning]);
    const hold = onStop(d, ON, {});
    expect(hold?.reason).toBe('check run 7 is still going: wait for it (get_run with waitSeconds), fix what fails, commit, then report');
    expect(hold?.log).toContain('7');
    expect(onStop(d, ON, {})).toBeUndefined();
  });

  it('holds again for a different run', () => {
    const d = newDiscipline();
    feed(d, [edit, startRunning]);
    expect(onStop(d, ON, {})).toBeDefined();
    feed(d, [{ tool: START, input: { command: 'npm run typecheck', path: '/r' }, output: rec(8, 'running') }]);
    expect(onStop(d, ON, {})?.reason).toContain('check run 8 ');
  });

  it('does not hold when the run finished, when nothing was edited since the commit, or for a subagent', () => {
    const done = newDiscipline();
    feed(done, [edit, startRunning, { tool: GET, input: { run: 7 }, output: rec(7, 'failed') }]);
    expect(onStop(done, ON, {})).toBeUndefined();

    const committed = newDiscipline();
    feed(committed, [edit, commit, startRunning]);
    expect(onStop(committed, ON, {})).toBeUndefined();

    const noEdit = newDiscipline();
    feed(noEdit, [startRunning]);
    expect(onStop(noEdit, ON, {})).toBeUndefined();

    const sub = newDiscipline();
    feed(sub, [edit, startRunning]);
    expect(onStop(sub, ON, { agentId: 'a1' })).toBeUndefined();
  });

  it('follows a run through the recipe: started running, finished by wait', () => {
    const d = newDiscipline();
    feed(d, [
      edit,
      { tool: RECIPE, input: { recipe: 'my-simple-shell/run', args: { command: CHECK, path: '/r' } }, output: '{"id":11,"label":"t","state":"running","took":"45s"}' },
    ]);
    expect(onStop(d, ON, {})?.reason).toContain('check run 11 ');
    const d2 = newDiscipline();
    feed(d2, [
      edit,
      { tool: RECIPE, input: { recipe: 'my-simple-shell/run', args: { command: CHECK, path: '/r' } }, output: '{"id":11,"label":"t","state":"running","took":"45s"}' },
      { tool: RECIPE, input: { recipe: 'my-simple-shell/wait', args: { run: 11 } }, output: '{"id":11,"label":"t","state":"succeeded","exitCode":0,"took":"2m"}' },
    ]);
    expect(onStop(d2, ON, {})).toBeUndefined();
  });

  it('keeps a run whose start timed out, and drops it when a list does not show it', () => {
    const d = newDiscipline();
    feed(d, [edit, { tool: START, input: { command: CHECK, path: '/r' }, output: 'The operation timed out.', failed: true }]);
    expect(onStop(d, ON, {})?.reason).toContain('check run "cargo test -p app-corp" is still going');
    const d2 = newDiscipline();
    feed(d2, [
      edit,
      { tool: START, input: { command: CHECK, path: '/r' }, output: 'The operation timed out.', failed: true },
      { tool: 'mcp__my-simple-shell__list_runs', input: {}, output: JSON.stringify([{ id: 1, state: 'succeeded', command: 'other' }]) },
    ]);
    expect(onStop(d2, ON, {})).toBeUndefined();
  });

  it('finds its own run among other sessions\' runs of the same command by label', () => {
    const list = JSON.stringify([
      { id: 12, state: 'running', command: CHECK, label: 'other session' },
      { id: 11, state: 'running', command: CHECK, label: 'mine' },
    ]);
    const d = newDiscipline();
    feed(d, [
      edit,
      { tool: START, input: { command: CHECK, path: '/r', label: 'mine' }, output: 'The operation timed out.', failed: true },
      { tool: 'mcp__my-simple-shell__list_runs', input: {}, output: list },
      { tool: RECIPE, input: { recipe: 'my-simple-shell/wait', args: { run: 11 } }, output: '{"id":11,"label":"mine","state":"succeeded","exitCode":0}' },
    ]);
    expect(onStop(d, ON, {})).toBeUndefined();
  });

  it('tracks a background Bash check until its output shows it ended', () => {
    const d = newDiscipline();
    feed(d, [edit, { tool: 'Bash', input: { command: 'npm test', run_in_background: true }, output: 'Command running in background with ID: bx1. Output is being written to: /tmp/x' }]);
    expect(onStop(d, ON, {})?.reason).toContain('background shell bx1');
    const d2 = newDiscipline();
    feed(d2, [
      edit,
      { tool: 'Bash', input: { command: 'npm test', run_in_background: true }, output: 'Command running in background with ID: bx1.' },
      { tool: 'TaskOutput', input: { task_id: 'bx1' }, output: '<status>completed</status> exit_code 0' },
    ]);
    expect(onStop(d2, ON, {})).toBeUndefined();
  });

  it('forgets a background shell the harness no longer lists', () => {
    const d = newDiscipline();
    feed(d, [edit, { tool: 'Bash', input: { command: 'npm test', run_in_background: true }, output: 'Command running in background with ID: bx1.' }]);
    expect(onStop(d, ON, { background: [] })).toBeUndefined();
  });

  it('keeps subagents apart: a subagent run never holds the main chat', () => {
    const d = newDiscipline();
    feed(d, [edit]);
    feed(d, [startRunning], 'agent-9');
    expect(onStop(d, ON, {})).toBeUndefined();
  });
});

const M_T3_R2 = findTranscript('-ab3-M-T3-r2');
const MC_T2_R2 = findTranscript('-ab3-MC-T2-r2');

describe.skipIf(!M_T3_R2)('replay of M-T3-r2 (committed 9 minutes before its test result arrived)', () => {
  it('adds the run note at the commit, once', () => {
    const d = newDiscipline();
    const notes: string[] = [];
    for (const step of replaySteps(M_T3_R2!)) {
      if (step.kind === 'call') notes.push(...afterCall(d, ON, 'main', step).notes);
    }
    const runNotes = notes.filter((n) => n.includes('<run-note>'));
    expect(runNotes.length).toBeGreaterThanOrEqual(1);
    expect(runNotes[0]).toContain('3777');
    expect(runNotes[0]).toContain('read its result before committing');
    expect(new Set(runNotes).size).toBe(runNotes.length);
  });
});

describe.skipIf(!MC_T2_R2)('replay of MC-T2-r2 (ended its turn while a run was going)', () => {
  it('holds the first stop for the pending run, once per run', () => {
    const d = newDiscipline();
    const holds: string[] = [];
    for (const step of replaySteps(MC_T2_R2!)) {
      if (step.kind === 'call') afterCall(d, ON, 'main', step);
      else {
        const hold = onStop(d, ON, {});
        if (hold && hold.reason.startsWith('check run')) holds.push(hold.reason);
      }
    }
    expect(holds.length).toBeGreaterThanOrEqual(1);
    expect(holds[0]).toMatch(/^check run \d+ is still going/);
    expect(new Set(holds).size).toBe(holds.length);
  });
});
