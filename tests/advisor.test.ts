import { describe, expect, it } from 'vitest';

import {
  ADVISOR,
  advisorOn,
  agentGuide,
  checkSignature,
  coreAgentOf,
  coreAgentSpecs,
  FAIL_NUDGE_AT,
  isEditCall,
  noteCheckFailure,
  noteEdit,
  runFailed,
  SCOUT,
  scoutOn,
  shouldNudgeFailure,
  turnNudge,
  CHECK_STALE_MS,
  type CheckTrack,
} from '../hooks/lib/advisor.ts';
import { resolveConfig } from '../hooks/lib/config.ts';

describe('the mod\'s own agents', () => {
  it('knows its two agent types and nothing else', () => {
    expect(coreAgentOf('jev-governor:fable-advisor')).toBe(ADVISOR);
    expect(coreAgentOf('jev-governor:scout')).toBe(SCOUT);
    expect(coreAgentOf('jev-governor:reviewer')).toBeUndefined();
    expect(coreAgentOf('scout')).toBeUndefined();
    expect(coreAgentOf('Explore')).toBeUndefined();
  });

  it('pins the advisor to the Fable model and the scout to the light one, both read-only', () => {
    const cfg = resolveConfig({ fable: { model: 'claude-fable-5-1' }, models: { light: 'claude-haiku-5-5' } });
    const [advisor, scout] = coreAgentSpecs(cfg);
    expect(advisor).toMatchObject({ name: ADVISOR, model: 'claude-fable-5-1' });
    expect(scout).toMatchObject({ name: SCOUT, model: 'claude-haiku-5-5' });
    for (const spec of [advisor!, scout!]) {
      expect(spec.tools).not.toContain('Edit');
      expect(spec.tools).not.toContain('Write');
      expect(spec.tools).not.toContain('Bash');
    }
  });

  it('offers the advisor only on call, never next to the full Fable mode', () => {
    expect(advisorOn(resolveConfig({}))).toBe(false);
    expect(advisorOn(resolveConfig({ fable: { advisor: true } }))).toBe(true);
    expect(advisorOn(resolveConfig({ fable: { advisor: true, enabled: true } }))).toBe(false);
    expect(scoutOn(resolveConfig({}))).toBe(true);
    expect(scoutOn(resolveConfig({ router: { lightSubagents: 'off' } }))).toBe(false);
    expect(scoutOn(resolveConfig({ fable: { enabled: true, helpers: 'fable' } }))).toBe(false);
  });

  it('names the advisor in the Agent guide only while it is on call', () => {
    expect(agentGuide(true, true)).toContain('jev-governor:fable-advisor');
    expect(agentGuide(false, true)).not.toContain('fable-advisor');
    expect(agentGuide(false, true)).toContain('jev-governor:scout');
    expect(agentGuide(false, false)).toContain('Leave `model` out');
  });
});

describe('the turn\'s note', () => {
  it('fires for a risky or hard task and stays quiet otherwise', () => {
    expect(turnNudge(undefined)).toBeUndefined();
    expect(turnNudge({ risky: 0.3, pStrong: 0.5 })).toBeUndefined();
    expect(turnNudge({ risky: 0.65, pStrong: 0.2 })).toContain('risky (0.65)');
    expect(turnNudge({ risky: 0.1, pStrong: 0.9 })).toContain('hard (0.90)');
    // In the full Fable mode pStrong is not asked and means nothing.
    expect(turnNudge({ risky: 0.1, pStrong: 0.9, effortOnly: true })).toBeUndefined();
  });
});

describe('the check that keeps failing', () => {
  it('names a build or test command by its runner and subcommand', () => {
    expect(checkSignature('npm test')).toBe('npm test');
    expect(checkSignature('npm run check 2>&1 | tail -20')).toBe('npm run check');
    expect(checkSignature('cd crates/app && cargo test --all')).toBe('cargo test');
    expect(checkSignature('CI=1 npx vitest run tests/a.test.ts')).toBe('npx vitest');
    expect(checkSignature('python -m pytest -q')).toBe('python -m pytest');
    expect(checkSignature('sh scripts/check.sh')).toBe('sh check.sh');
    expect(checkSignature('/usr/local/bin/go test ./...')).toBe('go test');
    expect(checkSignature('npx prettier --write src >/dev/null; npx tsc 2>&1 | tail -5')).toBe('npx tsc');
  });

  it('leaves out commands that are no check', () => {
    expect(checkSignature('grep -rn foo src')).toBeUndefined();
    expect(checkSignature('ls -la && cat README.md')).toBeUndefined();
    expect(checkSignature('git status')).toBeUndefined();
  });

  it('reads a My Simple Shell run\'s exit code', () => {
    const block = (text: string) => [{ type: 'text', text }];
    expect(runFailed(block('{"run": {"exitCode": 1, "state": "failed"}}'))).toBe(true);
    expect(runFailed(block('{"run": {"exitCode": 0, "state": "succeeded"}}'))).toBe(false);
    expect(runFailed(block('{"run": {"exitCode": null, "state": "running"}}'))).toBeUndefined();
    expect(runFailed({ content: block('{\n  "exitCode": 2\n}') })).toBe(true);
    expect(runFailed('no run here')).toBeUndefined();
  });

  it('counts file changes as fix attempts', () => {
    expect(isEditCall('Edit')).toBe(true);
    expect(isEditCall('Write')).toBe(true);
    expect(isEditCall('Bash', "sed -i '' 's/a/b/' x.ts")).toBe(true);
    expect(isEditCall('Bash', 'git apply fix.patch')).toBe(true);
    expect(isEditCall('Bash', 'npm test')).toBe(false);
    expect(isEditCall('Read')).toBe(false);
  });

  it('nudges once after the third failure with a fix between each, not after plain retries', () => {
    const checks = new Map<string, CheckTrack>();
    let now = 1_000;
    const fail = () => noteCheckFailure(checks, 'npm test', (now += 1000));
    // Retries with nothing changed stay one failure.
    fail();
    fail();
    expect(checks.get('npm test')!.fails).toBe(1);
    noteEdit(checks);
    expect(shouldNudgeFailure(fail(), 0)).toBe(false);
    noteEdit(checks);
    const c = fail();
    expect(c.fails).toBe(FAIL_NUDGE_AT);
    expect(shouldNudgeFailure(c, 0)).toBe(true);
    c.nudged = true;
    noteEdit(checks);
    expect(shouldNudgeFailure(fail(), 0)).toBe(false);
  });

  it('stays quiet when the advisor was asked during the streak, and starts over after a pause', () => {
    const checks = new Map<string, CheckTrack>();
    const first = noteCheckFailure(checks, 'cargo test', 10_000);
    noteEdit(checks);
    noteCheckFailure(checks, 'cargo test', 11_000);
    noteEdit(checks);
    const c = noteCheckFailure(checks, 'cargo test', 12_000);
    expect(shouldNudgeFailure(c, first.firstAt + 500)).toBe(false);
    expect(shouldNudgeFailure(c, first.firstAt - 500)).toBe(true);
    const later = noteCheckFailure(checks, 'cargo test', 12_000 + CHECK_STALE_MS + 1);
    expect(later.fails).toBe(1);
  });
});
