// Verification rules (`verification` in the config): a short standing rule on how much checking a
// project keeps, put into the owner's tasks and into the prompts of the subagents the main chat
// starts. The full text lives in one place outside the mod (a Corpags standard, `standard`); the
// mod only switches it on and off for every session at once (`/jevg verify on|off`).

import type { GovernorConfig } from './types.ts';

export type VerifyConfig = GovernorConfig['verification'];

export const VERIFY_MARK = '## Verification rules (jev-governor)';

/** The block, or nothing when the rules are off. */
export function verifyBlock(cfg: VerifyConfig): string | undefined {
  if (!cfg.enabled) return undefined;
  const source = cfg.standard ? ` Full text: Corpags standard \`${cfg.standard}\` (standard_get).` : '';
  return [
    VERIFY_MARK,
    "- Run the project's `check` at the start of the work and before calling it done; a project without one gets one.",
    '- One source for every contract: data both sides need is sent or generated from one side; protocol codes in one module; one function for a rule enforced in several places.',
    '- No unit tests per function, no prose docs, no explanatory comments; one line at a non-obvious trap is allowed.',
    '- Kept checks only at seams and when a fact calls for one: a persisted format gets a version, a migration and a check that old data loads; a protocol gets a two-client check; a scratch driver that exercises a seam becomes a kept check in `check`; a defect seen twice becomes a wall. Other scratch is deleted.',
    `- A prototype (under a week, no persisted data, no protocol) keeps only \`check\`.${source}`,
  ].join('\n');
}

/** A subagent's prompt with the rules after it, once. */
export function withVerify(prompt: string, cfg: VerifyConfig): string {
  const block = verifyBlock(cfg);
  if (!block || prompt.includes(VERIFY_MARK)) return prompt;
  return `${prompt}\n\n${block}`;
}

/** `/jevg verify [on|off]`: the switch asked for, `show` for none, undefined for anything else. */
export function parseVerifyArg(arg: string): 'show' | 'on' | 'off' | undefined {
  const a = arg.trim().toLowerCase();
  if (a === '') return 'show';
  if (a === 'on' || a === 'off') return a;
  return undefined;
}
