import { describe, expect, it } from 'vitest';
import { resolveConfig, withChatFable } from '../hooks/lib/config.ts';
import { coderOf, executorsGuide, executorsInFile, executorsOf, modeToSend, parseChatExecutors, readChatExecutors, standInOf } from '../hooks/lib/executors.ts';

const marker = (contractor: string, model: string, effort: string, mode = 'claude', of = ''): string =>
  `<stand-in contractor="${contractor}" for="${of}" executors="${mode}" model="${model}" effort="${effort}"/>\nWrite the parser.`;

describe('who plays the contractors', () => {
  it('is the providers by default, and Fable whenever the full Fable mode is on', () => {
    expect(resolveConfig({}).contractors.executors).toBe('providers');
    expect(resolveConfig({ contractors: { executors: 'nonsense' } }).contractors.executors).toBe('providers');
    expect(executorsOf(resolveConfig({}))).toBe('providers');
    expect(executorsOf(resolveConfig({ contractors: { executors: 'claude' } }))).toBe('claude');
    expect(executorsOf(resolveConfig({ fable: { advisor: true } }))).toBe('providers');
    expect(executorsOf(resolveConfig({ fable: { enabled: true, helpers: 'fable' }, contractors: { executors: 'providers' } }))).toBe('fable');
  });

  it("follows the chat's own choice, under the Fable mode", () => {
    const cfg = resolveConfig({});
    expect(executorsOf(cfg, 'claude')).toBe('claude');
    expect(executorsOf(resolveConfig({ contractors: { executors: 'claude' } }), 'providers')).toBe('providers');
    expect(executorsOf(withChatFable(resolveConfig({ fable: { helpers: 'fable' } }), { on: true }), 'providers')).toBe('fable');
    expect(executorsOf(withChatFable(resolveConfig({ fable: { enabled: true } }), { on: false, advisor: false }))).toBe('providers');
  });

  it('reads the chat command and what the chat kept', () => {
    expect(parseChatExecutors('contractors claude')).toBe('claude');
    expect(parseChatExecutors(' Contractors:providers ')).toBe('providers');
    expect(parseChatExecutors('contractors auto')).toBe('auto');
    expect(parseChatExecutors('contractors fable')).toBeUndefined();
    expect(parseChatExecutors('fable')).toBeUndefined();
    expect(readChatExecutors('claude')).toBe('claude');
    expect(readChatExecutors({})).toBeUndefined();
  });

  it('reads the settings file as Corpags does', () => {
    expect(executorsInFile(undefined)).toBe('providers');
    expect(executorsInFile({ contractors: { executors: 'claude' } })).toBe('claude');
    expect(executorsInFile({ fable: { enabled: true } })).toBe('fable');
    expect(executorsInFile({ enabled: false, fable: { enabled: true } })).toBe('providers');
  });

  it('sends the mode only with the Corpags calls it matters to, and only when the file says another', () => {
    expect(modeToSend('mcp__corpags__delegate', 'claude', 'providers')).toBe('claude');
    expect(modeToSend('mcp__corpags__ladder', 'providers', 'fable')).toBe('providers');
    expect(modeToSend('mcp__corpags__delegate', 'fable', 'fable')).toBeUndefined();
    expect(modeToSend('mcp__corpags__delegate', 'providers', 'providers')).toBeUndefined();
    expect(modeToSend('mcp__corpags__report', 'claude', 'providers')).toBeUndefined();
    expect(modeToSend('Bash', 'claude', 'providers')).toBeUndefined();
  });

  it("pins a stand-in's model and effort by its marker", () => {
    const cfg = resolveConfig({});
    expect(standInOf(marker('codex', 'opus', 'high', 'claude', 'gpt-6.2-sol'), 'claude', cfg)).toEqual({ contractor: 'codex', for: 'gpt-6.2-sol', model: cfg.models.strong, effort: 'high' });
    expect(standInOf(marker('vibe', 'sonnet', 'medium'), 'claude', cfg)?.model).toBe(cfg.models.standard);
    expect(standInOf(marker('free', 'haiku', 'low'), 'claude', cfg)?.model).toBe(cfg.models.light);
    const fable = resolveConfig({ fable: { enabled: true, maxEffort: 'high' } });
    expect(standInOf(marker('codex', 'fable', 'xhigh', 'fable'), 'fable', fable)).toMatchObject({ model: fable.fable.model, effort: 'high' });
    expect(standInOf(marker('vibe', 'fable', 'low', 'fable'), 'fable', fable)).toMatchObject({ model: fable.fable.model, effort: 'low' });
  });

  it('ignores a marker of another mode, a malformed one and a plain prompt', () => {
    const cfg = resolveConfig({});
    expect(standInOf(marker('codex', 'opus', 'high'), 'providers', cfg)).toBeUndefined();
    expect(standInOf(marker('codex', 'opus', 'high'), 'fable', cfg)).toBeUndefined();
    expect(standInOf(marker('codex', 'opus', 'huge'), 'claude', cfg)).toBeUndefined();
    expect(standInOf(marker('codex', 'fable', 'high'), 'claude', cfg)).toBeUndefined();
    expect(standInOf(`Read this: ${marker('codex', 'opus', 'high')}`, 'claude', cfg)).toBeUndefined();
    expect(standInOf('Write the parser.', 'claude', cfg)).toBeUndefined();
    expect(coderOf(marker('vibe', 'sonnet', 'high', 'claude', 'zai-glm-5-3'))).toBe('vibe:zai-glm-5-3');
    expect(coderOf(marker('grok', 'sonnet', 'medium'))).toBe('grok');
    expect(coderOf('Write the parser.')).toBeUndefined();
  });

  it('says nothing in the default mode', () => {
    expect(executorsGuide('providers')).toBe('');
    expect(executorsGuide('claude')).toContain('Opus high');
    expect(executorsGuide('fable')).toContain('Fable subagents only');
  });
});
