// PostToolUse command hook (matcher `Edit|Write|MultiEdit`): lint the file Claude just edited and hand the
// problems back in the same turn. Run with `node scripts/edit-lint.ts`. It never fails the edit: every
// path ends in exit 0, and the only thing it ever prints is the single hook answer JSON.
import { spawnSync } from 'node:child_process';
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

import { resolveConfig, withPathOverrides } from '../hooks/lib/config.ts';
import { MARKERS, planLint, relevantLines, renderLintNote, type ProjectFacts } from '../hooks/lib/editlint.ts';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);
const NODE_BINS = ['eslint', 'tsc', 'vue-tsc'];
const PATH_BINS = ['ruff', 'cargo', 'bash', 'python3'];
const MAX_BUFFER = 4 * 1024 * 1024;
const MAX_JSON_BYTES = 5 * 1024 * 1024;

type HookInput = { tool: string; file: string; cwd: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

function parseInput(text: string): HookInput | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(data) || typeof data.tool_name !== 'string' || !EDIT_TOOLS.has(data.tool_name) || typeof data.cwd !== 'string') return undefined;
  const input = data.tool_input;
  if (!isObject(input) || typeof input.file_path !== 'string' || input.file_path === '') return undefined;
  return { tool: data.tool_name, file: resolve(data.cwd, input.file_path), cwd: data.cwd };
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The nearest ancestor of the file that holds a marker; the file's own folder when none does. HOME and above are not searched. */
function findRoot(file: string, home: string): string {
  const start = dirname(file);
  for (let dir = start; ; dir = dirname(dir)) {
    if (dir === home || dir === dirname(dir)) return start;
    if (MARKERS.some((m) => existsSync(join(dir, m)))) return dir;
  }
}

function gatherFacts(file: string, home: string): ProjectFacts {
  const root = findRoot(file, home);
  const markers = new Set(MARKERS.filter((m) => existsSync(join(root, m))));
  const bins = new Set<string>(NODE_BINS.filter((b) => existsSync(join(root, 'node_modules', '.bin', b))));
  const dirs = (process.env.PATH ?? '').split(delimiter).filter((d) => d !== '');
  for (const b of PATH_BINS) if (dirs.some((d) => executable(join(d, b)))) bins.add(b);
  return { root, markers, bins };
}

type Outcome = { tool: string; output: string; exit: number };

function checkJson(file: string): Outcome | undefined {
  try {
    if (statSync(file).size > MAX_JSON_BYTES) return undefined;
    JSON.parse(readFileSync(file, 'utf8'));
    return { tool: 'json', output: '', exit: 0 };
  } catch (e) {
    if (e instanceof SyntaxError) return { tool: 'json', output: e.message, exit: 1 };
    return undefined;
  }
}

function checkExec(tool: string, argv: string[], cwd: string, timeoutMs: number): Outcome | undefined {
  const [cmd, ...args] = argv;
  if (cmd === undefined) return undefined;
  const r = spawnSync(cmd, args, { cwd, timeout: timeoutMs, encoding: 'utf8', maxBuffer: MAX_BUFFER });
  if (r.error !== undefined || r.status === null) return undefined;
  return { tool, output: `${r.stdout}\n${r.stderr}`, exit: r.status };
}

function writeLog(dataDir: string, entry: Record<string, unknown>): void {
  try {
    mkdirSync(dataDir, { recursive: true });
    appendFileSync(join(dataDir, 'editlint.jsonl'), `${JSON.stringify(entry)}\n`);
  } catch {
    // the log is a convenience
  }
}

function main(): void {
  let text = '';
  try {
    text = readFileSync(0, 'utf8');
  } catch {
    return;
  }
  const input = parseInput(text);
  if (input === undefined) return;

  const home = process.env.HOME ?? homedir();
  const dataDir = join(home, '.claude', 'jev-governor');
  const config = resolveConfig(withPathOverrides(readJson(join(dataDir, 'config.json')), input.cwd, home));
  if (config.enabled === false || !config.editLint.enabled) return;

  const started = Date.now();
  const facts = gatherFacts(input.file, home);
  const plan = planLint(input.file, facts);
  if (plan === undefined) return;

  const outcome = plan.kind === 'json' ? checkJson(input.file) : checkExec(plan.tool, plan.argv, plan.cwd, config.editLint.timeoutMs);
  const tool = plan.kind === 'json' ? 'json' : plan.tool;
  let noted = false;
  let lines: string[] = [];
  if (outcome !== undefined) {
    lines = relevantLines(tool, outcome.output, input.file, facts.root, config.editLint.maxLines);
    const note = renderLintNote(tool, input.file, lines, outcome.exit);
    if (note !== undefined) {
      process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: note } })}\n`);
      noted = true;
    }
  }
  writeLog(dataDir, {
    ts: new Date().toISOString(),
    cwd: input.cwd,
    file: input.file,
    tool,
    ms: Date.now() - started,
    exit: outcome?.exit ?? -1,
    lines: lines.length,
    noted,
  });
}

try {
  main();
} catch {
  // never fail the edit
}
process.exitCode = 0;
