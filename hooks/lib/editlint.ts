// Lint-after-edit, the pure part: which check fits an edited file and how to read its output.
// No I/O here; scripts/edit-lint.ts gathers the facts, runs the check and prints the answer.

export type ProjectFacts = {
  /** Absolute project root: the nearest ancestor of the file (or the file's dir) holding one of the markers. */
  root: string;
  /** Marker files present at `root`, by base name (see MARKERS). */
  markers: ReadonlySet<string>;
  /** Executables found: in `<root>/node_modules/.bin/` (eslint, tsc, vue-tsc) and on PATH (ruff, cargo, bash, python3). */
  bins: ReadonlySet<string>;
};

export type LintPlan =
  | { kind: 'json' }
  | { kind: 'exec'; tool: string; argv: string[]; cwd: string };

/** Markers to look for, in order of the walk up from the file's directory. */
export const MARKERS: readonly string[] = [
  'package.json',
  'tsconfig.json',
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.ts',
  '.eslintrc.json',
  '.eslintrc.cjs',
  '.eslintrc.js',
  'Cargo.toml',
  'pyproject.toml',
  'ruff.toml',
];

const ESLINT_CONFIGS = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.ts', '.eslintrc.json', '.eslintrc.cjs', '.eslintrc.js'];
const SCRIPT_EXT = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue']);
const TS_EXT = new Set(['.ts', '.tsx', '.mts', '.cts']);
const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', '.git']);
const LINE_CLIP = 300;

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function extname(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot) : '';
}

/** The file's path under `root`, or undefined when it lies elsewhere. */
function under(root: string, filePath: string): string | undefined {
  const base = root.replace(/\/+$/, '');
  return filePath.startsWith(`${base}/`) ? filePath.slice(base.length + 1) : undefined;
}

function inSkippedDir(filePath: string, root: string): boolean {
  const where = under(root, filePath) ?? filePath;
  return where.split('/').slice(0, -1).some((part) => SKIP_DIRS.has(part));
}

function isCheckedJson(name: string): boolean {
  return name.endsWith('.json') && name !== 'package-lock.json' && !/^tsconfig.*\.json$/.test(name);
}

function typeCheck(tool: 'tsc' | 'vue-tsc', f: ProjectFacts): LintPlan {
  return {
    kind: 'exec',
    tool,
    argv: [`${f.root}/node_modules/.bin/${tool}`, '--noEmit', '-p', `${f.root}/tsconfig.json`, '--pretty', 'false'],
    cwd: f.root,
  };
}

function run(tool: string, argv: string[], cwd: string): LintPlan {
  return { kind: 'exec', tool, argv, cwd };
}

/** The check for one edited file, or undefined when none fits (never guess a tool that is absent). */
export function planLint(filePath: string, facts: ProjectFacts): LintPlan | undefined {
  const { root, markers, bins } = facts;
  if (inSkippedDir(filePath, root)) return undefined;
  const name = basename(filePath);
  const ext = extname(name).toLowerCase();
  if (isCheckedJson(name)) return { kind: 'json' };
  if (SCRIPT_EXT.has(ext)) {
    if (ESLINT_CONFIGS.some((m) => markers.has(m)) && bins.has('eslint')) {
      return run('eslint', [`${root}/node_modules/.bin/eslint`, '--format', 'json', '--no-warn-ignored', filePath], root);
    }
    if (markers.has('tsconfig.json')) {
      if (TS_EXT.has(ext) && bins.has('tsc')) return typeCheck('tsc', facts);
      if (ext === '.vue' && bins.has('vue-tsc')) return typeCheck('vue-tsc', facts);
    }
    return undefined;
  }
  if (ext === '.rs') {
    return markers.has('Cargo.toml') && bins.has('cargo') ? run('cargo', ['cargo', 'check', '--quiet', '--message-format', 'short'], root) : undefined;
  }
  if (ext === '.py') {
    if (bins.has('ruff')) return run('ruff', ['ruff', 'check', '--output-format', 'concise', filePath], root);
    return bins.has('python3') ? run('python3', ['python3', '-m', 'py_compile', filePath], root) : undefined;
  }
  if (ext === '.sh' || ext === '.bash') return bins.has('bash') ? run('bash', ['bash', '-n', filePath], root) : undefined;
  return undefined;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A regex for `path` inside a tool's line: not the tail of a longer path, not the head of a longer name. */
function mention(path: string, anchored: boolean): RegExp {
  const lead = anchored ? '(?:^|[\\s(\'"\\[:=]|\\./)' : '';
  return new RegExp(`${lead}${escapeRe(path)}(?![\\w-]|\\.\\w)`);
}

const WHOLE_OUTPUT_TOOLS = new Set(['python3', 'bash', 'json']);

/**
 * ESLint's built-in `json` report as `file:line:col: message [Error/rule]` lines (the old `unix` shape,
 * which ESLint 9+ no longer ships). Output that is not the json report is returned unchanged.
 */
export function eslintJsonToLines(output: string): string {
  const start = output.indexOf('[');
  if (start < 0) return output;
  let report: unknown;
  try {
    report = JSON.parse(output.slice(start, output.lastIndexOf(']') + 1));
  } catch {
    return output;
  }
  if (!Array.isArray(report)) return output;
  const lines: string[] = [];
  for (const file of report) {
    if (typeof file !== 'object' || file === null) continue;
    const { filePath, messages } = file as { filePath?: unknown; messages?: unknown };
    if (typeof filePath !== 'string' || !Array.isArray(messages)) continue;
    for (const m of messages) {
      if (typeof m !== 'object' || m === null) continue;
      const { line, column, message, severity, ruleId } = m as Record<string, unknown>;
      const level = severity === 2 ? 'Error' : 'Warning';
      const rule = typeof ruleId === 'string' ? `/${ruleId}` : '';
      lines.push(`${filePath}:${typeof line === 'number' ? line : 0}:${typeof column === 'number' ? column : 0}: ${String(message ?? '')} [${level}${rule}]`);
    }
  }
  return lines.join('\n');
}

/** Lines of a check's output about this file, at most `maxLines`, each clipped to 300 chars. */
export function relevantLines(tool: string, output: string, filePath: string, root: string, maxLines: number): string[] {
  if (tool === 'eslint') output = eslintJsonToLines(output);
  const rel = under(root, filePath);
  const patterns = [mention(filePath, false)];
  if (rel !== undefined) patterns.push(mention(rel, true));
  const all = WHOLE_OUTPUT_TOOLS.has(tool);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of output.split('\n')) {
    if (out.length >= maxLines) break;
    const line = raw.replace(/\r$/, '').trimEnd();
    if (line.trim() === '') continue;
    if (tool === 'eslint' && /^\s*\d+ problems?\b/.test(line)) continue;
    if (!all && !patterns.some((p) => p.test(line))) continue;
    const clipped = line.length > LINE_CLIP ? line.slice(0, LINE_CLIP) : line;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
  }
  return out;
}

/** The text added to the edit's result, or undefined when the file is clean. */
export function renderLintNote(tool: string, filePath: string, lines: readonly string[], exitCode: number): string | undefined {
  if (lines.length === 0) return undefined;
  void exitCode; // a project-wide failure that names no line of this file says nothing about this edit
  const head = `<lint-note>Check after this edit (${tool}, ${basename(filePath)}): ${lines.length} problem line(s). Fix them before running tests.`;
  return `${head}\n${lines.join('\n')}\n</lint-note>`;
}
