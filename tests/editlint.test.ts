/// <reference types="node" />
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MARKERS, eslintJsonToLines, planLint, relevantLines, renderLintNote, type LintPlan, type ProjectFacts } from '../hooks/lib/editlint.ts';

const ROOT = '/work/app';

function facts(markers: string[], bins: string[], root = ROOT): ProjectFacts {
  return { root, markers: new Set(markers), bins: new Set(bins) };
}

function exec(plan: LintPlan | undefined): { tool: string; argv: string[]; cwd: string } {
  if (plan === undefined || plan.kind !== 'exec') throw new Error(`expected an exec plan, got ${JSON.stringify(plan)}`);
  return plan;
}

describe('MARKERS', () => {
  it('lists every project marker once', () => {
    for (const m of ['package.json', 'tsconfig.json', 'eslint.config.js', 'eslint.config.mjs', 'eslint.config.ts', '.eslintrc.json', '.eslintrc.cjs', '.eslintrc.js', 'Cargo.toml', 'pyproject.toml', 'ruff.toml']) {
      expect(MARKERS).toContain(m);
    }
    expect(new Set(MARKERS).size).toBe(MARKERS.length);
  });
});

describe('planLint: json', () => {
  const none = facts([], []);
  it('checks plain .json in-process, with no tools needed', () => {
    expect(planLint(`${ROOT}/data/a.json`, none)).toEqual({ kind: 'json' });
    expect(planLint(`${ROOT}/package.json`, none)).toEqual({ kind: 'json' });
    expect(planLint(`${ROOT}/.eslintrc.json`, none)).toEqual({ kind: 'json' });
  });
  it('skips lockfiles, jsonc and tsconfig files', () => {
    expect(planLint(`${ROOT}/package-lock.json`, none)).toBeUndefined();
    expect(planLint(`${ROOT}/x.jsonc`, none)).toBeUndefined();
    expect(planLint(`${ROOT}/tsconfig.json`, none)).toBeUndefined();
    expect(planLint(`${ROOT}/tsconfig.base.json`, none)).toBeUndefined();
    expect(planLint(`${ROOT}/sub/tsconfig.app.json`, none)).toBeUndefined();
  });
});

describe('planLint: eslint', () => {
  const eslint = facts(['package.json', 'eslint.config.js', 'tsconfig.json'], ['eslint', 'tsc', 'vue-tsc']);
  it('runs the local eslint on every script extension, preferred over tsc', () => {
    for (const ext of ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue']) {
      const file = `${ROOT}/src/a.${ext}`;
      const p = exec(planLint(file, eslint));
      expect(p.tool).toBe('eslint');
      expect(p.argv).toEqual([`${ROOT}/node_modules/.bin/eslint`, '--format', 'json', '--no-warn-ignored', file]);
      expect(p.cwd).toBe(ROOT);
    }
  });
  it('accepts each eslint config marker', () => {
    for (const m of ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.ts', '.eslintrc.json', '.eslintrc.cjs', '.eslintrc.js']) {
      expect(exec(planLint(`${ROOT}/a.js`, facts([m], ['eslint']))).tool).toBe('eslint');
    }
  });
  it('does not guess: no eslint binary, or no config, means no eslint', () => {
    expect(planLint(`${ROOT}/a.js`, facts(['eslint.config.js'], []))).toBeUndefined();
    expect(planLint(`${ROOT}/a.js`, facts(['package.json'], ['eslint']))).toBeUndefined();
    expect(exec(planLint(`${ROOT}/a.ts`, facts(['eslint.config.js', 'tsconfig.json'], ['tsc']))).tool).toBe('tsc');
  });
});

describe('planLint: tsc and vue-tsc', () => {
  it('runs project-wide tsc for ts files when eslint is not set up', () => {
    for (const ext of ['ts', 'tsx', 'mts', 'cts']) {
      const p = exec(planLint(`${ROOT}/src/a.${ext}`, facts(['tsconfig.json', 'package.json'], ['tsc'])));
      expect(p.tool).toBe('tsc');
      expect(p.argv).toEqual([`${ROOT}/node_modules/.bin/tsc`, '--noEmit', '-p', `${ROOT}/tsconfig.json`, '--pretty', 'false']);
      expect(p.cwd).toBe(ROOT);
    }
  });
  it('needs the tsconfig marker and the local tsc', () => {
    expect(planLint(`${ROOT}/a.ts`, facts(['package.json'], ['tsc']))).toBeUndefined();
    expect(planLint(`${ROOT}/a.ts`, facts(['tsconfig.json'], []))).toBeUndefined();
  });
  it('never runs tsc for plain js', () => {
    expect(planLint(`${ROOT}/a.js`, facts(['tsconfig.json'], ['tsc']))).toBeUndefined();
  });
  it('runs vue-tsc for .vue without eslint, same argv shape', () => {
    const p = exec(planLint(`${ROOT}/src/A.vue`, facts(['tsconfig.json'], ['vue-tsc', 'tsc'])));
    expect(p.tool).toBe('vue-tsc');
    expect(p.argv).toEqual([`${ROOT}/node_modules/.bin/vue-tsc`, '--noEmit', '-p', `${ROOT}/tsconfig.json`, '--pretty', 'false']);
  });
  it('vue-tsc needs the binary and the tsconfig; tsc does not take .vue', () => {
    expect(planLint(`${ROOT}/A.vue`, facts(['tsconfig.json'], ['tsc']))).toBeUndefined();
    expect(planLint(`${ROOT}/A.vue`, facts(['package.json'], ['vue-tsc']))).toBeUndefined();
  });
});

describe('planLint: rust, python, shell', () => {
  it('cargo check for .rs with a Cargo.toml', () => {
    const p = exec(planLint(`${ROOT}/src/main.rs`, facts(['Cargo.toml'], ['cargo'])));
    expect(p.tool).toBe('cargo');
    expect(p.argv).toEqual(['cargo', 'check', '--quiet', '--message-format', 'short']);
    expect(p.cwd).toBe(ROOT);
    expect(planLint(`${ROOT}/src/main.rs`, facts([], ['cargo']))).toBeUndefined();
    expect(planLint(`${ROOT}/src/main.rs`, facts(['Cargo.toml'], []))).toBeUndefined();
  });
  it('ruff for .py when present, else py_compile via python3', () => {
    const file = `${ROOT}/pkg/m.py`;
    const r = exec(planLint(file, facts(['pyproject.toml'], ['ruff', 'python3'])));
    expect(r.tool).toBe('ruff');
    expect(r.argv).toEqual(['ruff', 'check', '--output-format', 'concise', file]);
    const p = exec(planLint(file, facts([], ['python3'])));
    expect(p.tool).toBe('python3');
    expect(p.argv).toEqual(['python3', '-m', 'py_compile', file]);
    expect(planLint(file, facts([], []))).toBeUndefined();
  });
  it('bash -n for .sh and .bash', () => {
    for (const ext of ['sh', 'bash']) {
      const file = `${ROOT}/run.${ext}`;
      const p = exec(planLint(file, facts([], ['bash'])));
      expect(p.tool).toBe('bash');
      expect(p.argv).toEqual(['bash', '-n', file]);
      expect(p.cwd).toBe(ROOT);
    }
    expect(planLint(`${ROOT}/run.sh`, facts([], []))).toBeUndefined();
  });
});

describe('planLint: nothing to check', () => {
  const all = facts(['package.json', 'tsconfig.json', 'eslint.config.js', 'Cargo.toml', 'pyproject.toml'], ['eslint', 'tsc', 'vue-tsc', 'ruff', 'cargo', 'bash', 'python3']);
  it('gives undefined for docs, styles, markup, configs and lockfiles', () => {
    for (const f of ['README.md', 'a.css', 'index.html', 'notes.txt', 'ci.yaml', 'ci.yml', 'Cargo.toml', 'pyproject.toml', 'Cargo.lock', 'yarn.lock', 'noext']) {
      expect(planLint(`${ROOT}/${f}`, all), f).toBeUndefined();
    }
  });
  it('gives undefined for files inside node_modules, target, dist and .git', () => {
    for (const d of ['node_modules/x', 'target/debug', 'dist', '.git/hooks', 'a/node_modules/pkg']) {
      expect(planLint(`${ROOT}/${d}/f.ts`, all), d).toBeUndefined();
      expect(planLint(`${ROOT}/${d}/f.json`, all), d).toBeUndefined();
      expect(planLint(`${ROOT}/${d}/f.sh`, all), d).toBeUndefined();
    }
  });
  it('does not mistake a similarly named file or folder for an excluded one', () => {
    expect(planLint(`${ROOT}/distance/f.json`, all)).toEqual({ kind: 'json' });
    expect(planLint(`${ROOT}/src/target.json`, all)).toEqual({ kind: 'json' });
  });
});

describe('relevantLines', () => {
  const file = `${ROOT}/src/a.ts`;
  const tsc = [
    'src/a.ts(3,5): error TS2322: Type string is not assignable to type number.',
    'src/other.ts(1,1): error TS2304: Cannot find name x.',
    `${file}(9,1): error TS1005: ';' expected.`,
    'src/a.tsx(1,1): error TS1: another file with a longer name',
    'Found 3 errors.',
  ];
  it('keeps only lines that mention the file, by relative or absolute path', () => {
    expect(relevantLines('tsc', tsc.join('\n'), file, ROOT, 20)).toEqual([tsc[0], tsc[2]]);
  });
  it('does not take another file whose path merely ends the same way', () => {
    const out = 'lib/src/a.ts(1,1): error TS1: not ours\nsrc/a.ts(2,2): error TS2: ours';
    expect(relevantLines('tsc', out, file, ROOT, 20)).toEqual(['src/a.ts(2,2): error TS2: ours']);
  });
  it('handles windows line endings', () => {
    expect(relevantLines('tsc', 'src/a.ts(1,1): bad\r\nsrc/b.ts(1,1): bad\r\n', file, ROOT, 20)).toEqual(['src/a.ts(1,1): bad']);
  });
  it('drops the eslint summary line', () => {
    const out = [`${file}:1:1: Unexpected var [Error/no-var]`, `${file}:2:1: Missing semi [Warning/semi]`, '', '2 problems'].join('\n');
    expect(relevantLines('eslint', out, file, ROOT, 20)).toEqual([`${file}:1:1: Unexpected var [Error/no-var]`, `${file}:2:1: Missing semi [Warning/semi]`]);
    expect(relevantLines('eslint', `${file}:1:1: x\n1 problem`, file, ROOT, 20)).toEqual([`${file}:1:1: x`]);
  });
  it('keeps every non-empty line for python3, bash and json', () => {
    const out = 'Traceback (most recent call last):\n\n  File "x.py", line 1\n    def (\n         ^\nSyntaxError: invalid syntax\n';
    expect(relevantLines('python3', out, '/p/x.py', '/p', 20)).toEqual(['Traceback (most recent call last):', '  File "x.py", line 1', '    def (', '         ^', 'SyntaxError: invalid syntax']);
    expect(relevantLines('bash', 'run.sh: line 3: syntax error near unexpected token `fi\'\n', '/p/run.sh', '/p', 20)).toEqual(["run.sh: line 3: syntax error near unexpected token `fi'"]);
    expect(relevantLines('json', 'Unexpected token } in JSON at position 7', '/p/a.json', '/p', 20)).toEqual(['Unexpected token } in JSON at position 7']);
  });
  it('cuts at maxLines, keeping order', () => {
    const out = Array.from({ length: 10 }, (_, i) => `src/a.ts(${i},1): error TS${i}`).join('\n');
    expect(relevantLines('tsc', out, file, ROOT, 3)).toEqual(['src/a.ts(0,1): error TS0', 'src/a.ts(1,1): error TS1', 'src/a.ts(2,1): error TS2']);
  });
  it('de-duplicates before cutting', () => {
    const out = 'src/a.ts(1,1): same\nsrc/a.ts(1,1): same\nsrc/a.ts(2,1): other\nsrc/a.ts(3,1): third';
    expect(relevantLines('tsc', out, file, ROOT, 2)).toEqual(['src/a.ts(1,1): same', 'src/a.ts(2,1): other']);
  });
  it('clips each line to 300 characters', () => {
    const long = `src/a.ts(1,1): ${'x'.repeat(500)}`;
    const [line] = relevantLines('tsc', long, file, ROOT, 5);
    expect(line?.length).toBe(300);
    expect(line?.startsWith('src/a.ts(1,1): xxx')).toBe(true);
  });
  it('gives nothing for empty output, a clean run or a file nobody mentions', () => {
    expect(relevantLines('tsc', '', file, ROOT, 5)).toEqual([]);
    expect(relevantLines('tsc', 'src/b.ts(1,1): error\n', file, ROOT, 5)).toEqual([]);
    expect(relevantLines('bash', '\n\n', '/p/x.sh', '/p', 5)).toEqual([]);
  });
  it('reads cargo short output relative to the root', () => {
    const out = 'src/main.rs:3:5: error[E0425]: cannot find value `x` in this scope\nsrc/lib.rs:1:1: warning: unused\nerror: could not compile `app`';
    expect(relevantLines('cargo', out, `${ROOT}/src/main.rs`, ROOT, 5)).toEqual(['src/main.rs:3:5: error[E0425]: cannot find value `x` in this scope']);
  });
});

describe('renderLintNote', () => {
  it('is undefined when the file is clean or nothing concerns it', () => {
    expect(renderLintNote('tsc', `${ROOT}/a.ts`, [], 0)).toBeUndefined();
    expect(renderLintNote('tsc', `${ROOT}/a.ts`, [], 2)).toBeUndefined();
  });
  it('writes the header, the count and the lines', () => {
    const note = renderLintNote('tsc', `${ROOT}/src/a.ts`, ['src/a.ts(1,1): error TS1', 'src/a.ts(2,1): error TS2'], 2);
    expect(note).toBe(
      '<lint-note>Check after this edit (tsc, a.ts): 2 problem line(s). Fix them before running tests.\nsrc/a.ts(1,1): error TS1\nsrc/a.ts(2,1): error TS2\n</lint-note>',
    );
  });
  it('still reports lines when the tool exited 0 (warnings)', () => {
    expect(renderLintNote('eslint', `${ROOT}/a.js`, ['a.js:1:1: warn'], 0)).toContain('1 problem line(s)');
  });
});

// ---- end to end: the real script, a temp HOME and a temp project ----

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'edit-lint.ts');

type Run = { code: number | null; out: string; err: string };

describe('scripts/edit-lint.ts end to end', () => {
  let base = '';
  let home = '';
  let project = '';
  const dataDir = () => join(home, '.claude', 'jev-governor');

  function setConfig(config: unknown): void {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(join(dataDir(), 'config.json'), JSON.stringify(config));
  }

  function run(stdin: string): Run {
    const r = spawnSync(process.execPath, [SCRIPT], { input: stdin, encoding: 'utf8', env: { ...process.env, HOME: home }, timeout: 30_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  }

  function edit(file: string, cwd = project): Run {
    return run(JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file }, cwd }));
  }

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'editlint-')));
    home = join(base, 'home');
    project = join(base, 'proj');
    mkdirSync(home, { recursive: true });
    mkdirSync(join(project, 'src'), { recursive: true });
    writeFileSync(join(project, 'package.json'), '{"name":"t"}');
    writeFileSync(join(project, 'broken.json'), '{"a": 1,, }');
    writeFileSync(join(project, 'good.json'), '{"a": 1}');
    writeFileSync(join(project, 'src', 'broken.sh'), 'if true; then\n  echo hi\n');
    writeFileSync(join(project, 'src', 'good.sh'), 'echo hi\n');
    writeFileSync(join(project, 'notes.md'), '# hi');
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('prints the hook answer for a broken .json, with the default settings (no config file)', () => {
    const r = edit(join(project, 'broken.json'));
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    const answer: unknown = JSON.parse(r.out);
    expect(answer).toEqual({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: expect.stringContaining('<lint-note>Check after this edit (json, broken.json)') } });
    expect(r.out.trim().split('\n')).toHaveLength(1);
  });

  it('prints the hook answer for a broken .sh found by bash -n', () => {
    setConfig({ editLint: { enabled: true } });
    const r = edit(join(project, 'src', 'broken.sh'));
    expect(r.code).toBe(0);
    const answer: { hookSpecificOutput: { hookEventName: string; additionalContext: string } } = JSON.parse(r.out);
    expect(answer.hookSpecificOutput.hookEventName).toBe('PostToolUse');
    expect(answer.hookSpecificOutput.additionalContext).toContain('(bash, broken.sh)');
    expect(answer.hookSpecificOutput.additionalContext).toContain('</lint-note>');
  });

  it('resolves a relative file_path against cwd', () => {
    const r = run(JSON.stringify({ tool_name: 'Write', tool_input: { file_path: 'broken.json' }, cwd: project }));
    expect(r.code).toBe(0);
    expect(r.out).toContain('json, broken.json');
  });

  it('prints nothing for clean files and for files with no check', () => {
    for (const f of ['good.json', 'src/good.sh', 'notes.md', 'missing.json']) {
      const r = edit(join(project, f));
      expect(r.code, f).toBe(0);
      expect(r.out, f).toBe('');
    }
  });

  it('prints nothing for tools that are not edits', () => {
    const r = run(JSON.stringify({ tool_name: 'Read', tool_input: { file_path: join(project, 'broken.json') }, cwd: project }));
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
  });

  it('prints nothing when editLint.enabled is false, or the whole mod is off', () => {
    setConfig({ editLint: { enabled: false } });
    let r = edit(join(project, 'broken.json'));
    expect([r.code, r.out]).toEqual([0, '']);
    setConfig({ enabled: false });
    r = edit(join(project, 'broken.json'));
    expect([r.code, r.out]).toEqual([0, '']);
    setConfig({ editLint: { enabled: true } });
  });

  it('honours a pathOverrides entry for the project folder, and only for it', () => {
    setConfig({ editLint: { enabled: true }, pathOverrides: [{ path: project, set: { editLint: { enabled: false } } }] });
    let r = edit(join(project, 'broken.json'));
    expect([r.code, r.out]).toEqual([0, '']);
    r = edit(join(project, 'broken.json'), join(base, 'elsewhere'));
    expect(r.code).toBe(0);
    expect(r.out).toContain('<lint-note>');
  });

  it('survives a garbage config file (defaults apply)', () => {
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(join(dataDir(), 'config.json'), '{not json');
    const r = edit(join(project, 'broken.json'));
    expect(r.code).toBe(0);
    expect(r.out).toContain('<lint-note>');
  });

  it('exits 0 and prints nothing on garbage or incomplete stdin', () => {
    setConfig({});
    for (const input of ['', 'not json', '[]', 'null', '{}', '{"tool_name":"Edit"}', '{"tool_name":"Edit","tool_input":{},"cwd":"/x"}', '{"tool_name":"Edit","tool_input":{"file_path":5},"cwd":"/x"}']) {
      const r = run(input);
      expect(r.code, input).toBe(0);
      expect(r.out, input).toBe('');
    }
  });

  it('logs one line per check, without the file contents', () => {
    setConfig({});
    rmSync(join(dataDir(), 'editlint.jsonl'), { force: true });
    edit(join(project, 'broken.json'));
    edit(join(project, 'good.json'));
    const lines = readFileSync(join(dataDir(), 'editlint.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    const parsed: Array<Record<string, unknown>> = lines.map((l: string) => JSON.parse(l));
    const [bad, good] = parsed;
    expect(bad).toMatchObject({ cwd: project, file: join(project, 'broken.json'), tool: 'json', noted: true });
    expect(good).toMatchObject({ file: join(project, 'good.json'), tool: 'json', noted: false, lines: 0, exit: 0 });
    expect(typeof bad?.ts).toBe('string');
    expect(typeof bad?.ms).toBe('number');
    expect(lines[0]).not.toContain('1,,');
  });
});

describe('eslint json report', () => {
  const file = '/work/p/src/a.ts';
  const report = JSON.stringify([
    { filePath: file, messages: [{ line: 3, column: 7, severity: 2, ruleId: 'no-unused-vars', message: "'x' is unused." }, { line: 9, column: 1, severity: 1, ruleId: null, message: 'Parsing hint' }] },
    { filePath: '/work/p/src/b.ts', messages: [] },
  ]);
  it('turns the report into file:line:col lines', () => {
    expect(eslintJsonToLines(report).split('\n')).toEqual([`${file}:3:7: 'x' is unused. [Error/no-unused-vars]`, `${file}:9:1: Parsing hint [Warning]`]);
  });
  it('keeps a crash message that is not a report', () => {
    expect(eslintJsonToLines('Oops! Something went wrong')).toBe('Oops! Something went wrong');
  });
  it('relevantLines reads the json report for eslint', () => {
    expect(relevantLines('eslint', report, file, '/work/p', 20)).toEqual([`${file}:3:7: 'x' is unused. [Error/no-unused-vars]`, `${file}:9:1: Parsing hint [Warning]`]);
  });
});
