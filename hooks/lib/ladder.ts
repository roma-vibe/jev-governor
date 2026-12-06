// Model ladder: code with a testable spec is written from the cheapest coder up, and a rung is
// climbed only after its fix round fails the tests. Tests are always written by the strong model.
// When two different coders fail the same cases, the tests themselves are suspect: the note sends
// the test author back to recheck those cases before a third coder tries. Pure: no engine, no I/O,
// no clock; the track is plain data and the failure parser only reads a test run's output.

import { VIBE_CODER_MODEL, VIBE_FALLBACK_MODEL } from './contractors.ts';
import type { Provider } from './contractors.ts';

export type Rung = 'vibe-deepseek' | 'vibe-glm' | 'grok' | 'codex-sol' | 'claude-opus';

/** Every rung in the order they are tried, whatever the limits say; a ladder is a subset of it. */
const ORDER: readonly Rung[] = ['vibe-deepseek', 'vibe-glm', 'grok', 'codex-sol', 'claude-opus'];

/** The code rungs in order, skipping providers without limit; Opus is always last. */
export function ladderRungs(avail: Record<Provider, boolean>): Rung[] {
  const rungs: Rung[] = [];
  if (avail.vibe) rungs.push('vibe-deepseek', 'vibe-glm');
  else if (avail.grok) rungs.push('grok'); // Grok stands in for Vibe at Vibe's limit
  if (avail.codex) rungs.push('codex-sol');
  rungs.push('claude-opus');
  return rungs;
}

/**
 * The rung after `current` on the current ladder, or its first rung when there is no current one.
 * A `current` that is no longer on the ladder (its provider ran out since) gives the first rung
 * after it in the full order. Nothing comes after Opus.
 */
export function nextRung(avail: Record<Provider, boolean>, current: Rung | undefined): Rung | undefined {
  const rungs = ladderRungs(avail);
  if (current === undefined) return rungs[0];
  const after = ORDER.indexOf(current);
  return rungs.find((r) => ORDER.indexOf(r) > after);
}

/** The rung a coder tag of the mod (`vibe:<model>`, `codex`, `claude:opus`, …) stands on, if any. */
export function rungOfCoder(coder: string): Rung | undefined {
  const [who, model = ''] = coder.split(/:(.*)/s);
  if (who === 'vibe') return model.includes('glm') ? 'vibe-glm' : 'vibe-deepseek';
  if (who === 'grok') return 'grok';
  if (who === 'codex') return model.includes('astra') ? undefined : 'codex-sol';
  if (who === 'claude') return model.includes('opus') ? 'claude-opus' : undefined;
  return undefined;
}

/**
 * What the lead does after a coder's check run failed: `fails` is how many failing runs this coder
 * has had on the module in hand. The first failure goes back to the same coder once; the second
 * climbs to the next rung at once (never waiting on the coder), and when the last rung fails the
 * lead asks the two advisors. Undefined for a coder that is not on the ladder or past the note.
 */
export function escalationNote(avail: Record<Provider, boolean>, coder: string, fails: number): string | undefined {
  const rung = rungOfCoder(coder);
  if (rung === undefined) return undefined;
  if (fails === 1) {
    return '<ladder-note>The check failed after this coder. Send the failing lines back to the same coder once (Corpags `delegate` with `previous` = its run id, or the same subagent). Do not wait for more code from it after that.</ladder-note>';
  }
  if (fails !== 2) return undefined;
  const next = nextRung(avail, rung);
  if (next === undefined) {
    return '<ladder-note>The last coder rung failed its fix round. Stop coding by rung: ask the `fable-advisor` and Codex `gpt-6.2-astra` (`kind: discuss`) what is wrong with the spec, the tests or the approach, then decide and take the work yourself.</ladder-note>';
  }
  return `<ladder-note>The fix round failed. Climb now, do not wait for this coder: give the module to ${rungLabel(next)}, with the spec, the tests and the failing lines.</ladder-note>`;
}

/** How a rung is named to the owner; the Vibe model names are the constants of contractors.ts. */
export function rungLabel(r: Rung): string {
  switch (r) {
    case 'vibe-deepseek':
      return `Vibe (Corpags \`delegate\` to \`vibe\`, mode \`write\`, model \`${VIBE_CODER_MODEL}\`)`;
    case 'vibe-glm':
      return `Vibe on \`${VIBE_FALLBACK_MODEL}\``;
    case 'grok':
      return 'Grok (Corpags `delegate` to `grok`, mode `write`; slow, one module)';
    case 'codex-sol':
      return 'Codex Sol (Corpags `delegate` to `codex`, model `gpt-6.2-sol`, mode `write`)';
    case 'claude-opus':
      return 'an Opus subagent (Agent with `model: "opus"`)';
  }
}

/**
 * `FAIL <label> — expected …` / `FAIL <label> - expected …`: the label ends at the assertion. The
 * dash needs a space on both sides, so a case name like `saves-with-expected` is not cut.
 */
const EXPECTED_TAIL = / (?:—|-) expected(?= |$)/;
/** A Vitest header line, indented or not: ` FAIL  tests/a.test.ts > suite > case`. */
const VITEST_FAIL = /^\s*FAIL\s+(\S.*)$/;
/** A Vitest/Jest case line: `× suite > case 12ms`, `✗ case`, `✕ case`. */
const CASE_LINE = /^\s*[×✗✕]\s+(.*)$/;
/** Cargo's `test path::to::case ... FAILED`; the status is exactly that word (`FAILEDISH` is no failure). */
const CARGO_FAIL = /^test (\S+) \.\.\. FAILED$/;
/** A trailing duration a case line carries: ` 12ms`, ` (12 ms)`. */
const TRAILING_DURATION = /\s+(?:\(\d+(?:\.\d+)?\s*ms\)|\d+(?:\.\d+)?\s*ms)$/;

function failureOf(line: string): string | undefined {
  const cargo = CARGO_FAIL.exec(line);
  if (cargo) return cargo[1];

  const caseLine = CASE_LINE.exec(line);
  if (caseLine) {
    const label = (caseLine[1] ?? '').trim();
    return label.replace(TRAILING_DURATION, '').trim();
  }

  const rest = VITEST_FAIL.exec(line)?.[1];
  if (rest === undefined) return undefined;
  const expected = EXPECTED_TAIL.exec(rest);
  if (expected) return rest.slice(0, expected.index).trim();
  const arrow = rest.indexOf(' > ');
  // Without ` > ` it names the file, not a case, and is not a failure to track.
  return arrow === -1 ? undefined : rest.slice(arrow + 3).trim();
}

/** A log is read up to this many characters, and a line longer than that is skipped. */
const MAX_OUTPUT = 2_000_000;
const MAX_LINE = 4_000;

/** Failing case labels from a test run's output, in order of first appearance, without duplicates. */
export function parseFailures(output: string): string[] {
  const labels: string[] = [];
  if (typeof output !== 'string') return labels;
  const seen = new Set<string>();
  for (const raw of output.slice(0, MAX_OUTPUT).split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.length > MAX_LINE) continue;
    const label = failureOf(line);
    if (label === undefined || label === '' || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

/** module -> case label -> the coders that failed it. */
export type CaseTrack = Map<string, Map<string, Set<string>>>;

/** Records that `coder` failed each of `labels` of `module`; no labels changes nothing. */
export function noteFailures(track: CaseTrack, module: string, coder: string, labels: readonly string[]): void {
  if (labels.length === 0) return;
  const tracked = track.get(module);
  const cases = tracked ?? new Map<string, Set<string>>();
  track.set(module, cases);
  for (const label of labels) {
    const coders = cases.get(label);
    if (coders === undefined) cases.set(label, new Set([coder]));
    else coders.add(coder);
  }
}

/** Labels of `module` failed by at least `coders` distinct coders, alphabetically; unknown module gives none. */
export function suspectCases(track: CaseTrack, module: string, coders: number): string[] {
  const cases = track.get(module);
  if (cases === undefined) return [];
  return [...cases]
    .filter(([, who]) => who.size >= coders)
    .map(([label]) => label)
    .sort();
}

/** The note that sends the test author back to the suspect cases before a third coder tries. */
export function recheckNote(module: string, labels: readonly string[]): string {
  return `<ladder-note>Two different coders failed the same cases of ${module}: ${labels.join('; ')}. Before a third coder, have the test author (the strong model that wrote the tests) recheck these cases against the spec, and fix the tests if they are wrong.</ladder-note>`;
}
