// Firm claim check, what a finished call means: edits (tools and shell), check runs, probes, looks.
import { describe, expect, it } from 'vitest';

import { isProbeCommand } from '../hooks/lib/claimcmd.ts';
import { callKind, recipeAsRun } from '../hooks/lib/claimevidence.ts';
import { isDocPath, isShellEdit } from '../hooks/lib/shelledit.ts';

describe('callKind', () => {
  it('an edit of code is an edit, of a doc none, a failed one none', () => {
    expect(callKind('Edit', { file_path: '/p/a.ts' }, 'ok')).toBe('edit');
    expect(callKind('Write', { file_path: '/p/notes.md' }, 'ok')).toBeUndefined();
    expect(callKind('Edit', { file_path: '/p/a.ts' }, 'error', true)).toBeUndefined();
  });

  it('checks pass or fail, probes back only when they succeed', () => {
    expect(callKind('Bash', { command: 'npm test' }, 'ok')).toBe('ok');
    expect(callKind('Bash', { command: 'npm test' }, 'Exit code 1')).toBe('fail');
    expect(callKind('Bash', { command: 'curl -s x' }, 'ok')).toBe('probe');
    expect(callKind('Bash', { command: 'curl -s x' }, 'Exit code 6')).toBeUndefined();
    expect(callKind('Bash', { command: 'ls -la' }, 'ok')).toBeUndefined();
  });

  it('My Simple Shell runs: a check by command, any other successful run a probe', () => {
    expect(callKind('mcp__my-simple-shell__start_run', { command: 'npx vitest run' }, '{"exitCode":0}')).toBe('ok');
    expect(callKind('mcp__my-simple-shell__start_run', { command: 'node x.mjs' }, '{"exitCode":0}')).toBe('probe');
    expect(callKind('mcp__my-simple-shell__get_run', { id: 3 }, '{"state":"failed"}')).toBe('fail');
    expect(callKind('mcp__my-simple-shell__get_project', { project: 'a' }, '{}')).toBe('probe');
  });

  it('mcp-recipes runs of my-simple-shell count as the run they stand for', () => {
    const run = { recipe: 'my-simple-shell/run', args: JSON.stringify({ command: 'npm run check' }) };
    expect(recipeAsRun('mcp__mcp-recipes__run', run)?.tool).toBe('mcp__my-simple-shell__start_run');
    expect(callKind('mcp__mcp-recipes__run', run, '{"exitCode":0}')).toBe('ok');
    expect(callKind('mcp__mcp-recipes__run', run, '{"exitCode":2}')).toBe('fail');
    expect(callKind('mcp__mcp-recipes__run', { recipe: 'my-simple-shell/wait', args: { id: 4 } }, '{"state":"succeeded"}')).toBe('ok');
    expect(callKind('mcp__mcp-recipes__run', { recipe: 'corpags/org' }, '{}')).toBeUndefined();
    expect(callKind('mcp__mcp-recipes__run', { recipe: 'fastdev/projects' }, '{}')).toBe('probe');
  });

  it('page reads, screenshots and image reads are looks; clicks and plain reads nothing', () => {
    expect(callKind('mcp__Claude_Browser__get_page_text', {}, 'text')).toBe('look');
    expect(callKind('Read', { file_path: '/p/a.JPG' }, '[image]')).toBe('look');
    expect(callKind('Read', { file_path: '/p/a.ts' }, 'x')).toBeUndefined();
    expect(callKind('mcp__Claude_Browser__navigate', { url: 'x' }, 'ok')).toBeUndefined();
  });

  it('desktop-app, corporation and memory tools are no evidence', () => {
    expect(callKind('mcp__ccd_session__mark_chapter', {}, 'ok')).toBeUndefined();
    expect(callKind('mcp__corpags__report', {}, 'ok')).toBeUndefined();
    expect(callKind('mcp__mnema-memory__save_fact', {}, 'ok')).toBeUndefined();
  });
});

describe('shell commands', () => {
  it('probes', () => {
    for (const c of ['curl -s x', 'ffprobe a.mp4', 'ffmpeg -i a.mp4 -f null -', 'wc -l a', 'diff a b', 'jq . a.json', 'sqlite3 d "select 1"', 'python3 x.py', 'node x.mjs', 'shasum -a 256 f', 'cargo run --bin x', 'npm ls', 'ps aux | grep vite'])
      expect(isProbeCommand(c), c).toBe(true);
    for (const c of ['ls', 'cat a.ts', 'git status', 'echo hi']) expect(isProbeCommand(c), c).toBe(false);
  });

  it('shell edits of code, not of docs', () => {
    expect(isShellEdit('git merge --no-ff feat/x')).toBe(true);
    expect(isShellEdit('git -C /p cherry-pick abc')).toBe(true);
    expect(isShellEdit('git merge --abort')).toBe(false);
    expect(isShellEdit("sed -i '' 's/a/b/' hooks/a.ts")).toBe(true);
    expect(isShellEdit("sed -i '' 's/a/b/' docs/notes.md")).toBe(false);
    expect(isShellEdit("python3 - <<'EOF'\np='episodes.py'; s=open(p).read(); open(p,'w').write(s)\nEOF")).toBe(true);
    expect(isShellEdit("python3 - <<'EOF'\nopen('/tmp/x/scratchpad/out.json','w').write('1')\nEOF")).toBe(false);
    expect(isShellEdit('git log --oneline')).toBe(false);
    expect(isProbeCommand("python3 - <<'EOF'\nopen('a.py','w').write('')\nEOF")).toBe(false);
  });

  it('doc paths', () => {
    expect(isDocPath('/p/README.md')).toBe(true);
    expect(isDocPath('/p/src/a.ts')).toBe(false);
    expect(isDocPath(undefined)).toBe(false);
  });
});
