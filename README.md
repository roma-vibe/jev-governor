# jev-governor

[English](README.md) · [Русский](README.ru.md)

![version](https://img.shields.io/badge/version-0.3.49-blue)
![Claude Code](https://img.shields.io/badge/Claude_Code-%E2%89%A5%202.1.287-D97757)
![license](https://img.shields.io/badge/license-MIT-green)
![ToS](https://img.shields.io/badge/ToS-white%20zone%20only-brightgreen)
![no proxy](https://img.shields.io/badge/proxy-none-brightgreen)
![no OAuth](https://img.shields.io/badge/OAuth%20tokens-never%20touched-brightgreen)
![platform](https://img.shields.io/badge/platform-macOS-lightgrey)
![node](https://img.shields.io/badge/node-26-339933)
![savings](https://img.shields.io/badge/measured%20saving-17%25%20net%20(real%20use)-orange)

> **White-zone methods only.** This mod uses nothing but the official Claude Code mod mechanism (function hooks inside the unmodified client). No proxy, no `ANTHROPIC_BASE_URL` override, no OAuth token handling, no `claude -p` over a subscription, and nothing that works around a limit or a terms-of-service rule. Every test in this repository, A/B runs included, follows the same rule.

A mod for Claude Code that cuts what a long session costs without lowering the quality of the work. It uses **Jev**, a fast judge model on OpenRouter ($0.042 per million input tokens, ~300 ms), to decide per step how much model each step needs, and to prune old context verbatim instead of summarising it.

Mods shipped in Claude Code 2.1.287. This one uses only that official mechanism: function hooks inside the unmodified client. No proxy, no `ANTHROPIC_BASE_URL`, no OAuth token handling (the mods API has no access to it). Jev is called with your own OpenRouter key.

## What it does

- **Model and effort per turn.** Effort (`low`…`max`) is picked on every turn. The main chat moves up to Opus 5.6 when a task needs it. Moving it down to Sonnet 5.6 is off by default since 0.3.18 (`router.mainDowngrade`, the switch under Models in the settings): over a month, answers on Sonnet to equally easy tasks were corrected about twice as often as on Opus. Switched on, the move is priced in dollars: rewriting the context into the other model's cache against what Sonnet saves on output over the next turns (cache reads cost the same on both). Short continuations ("yes", "go on") are decided locally, without asking Jev.
- **Subagents.** Model and effort are chosen per task at spawn. Read-only subagents with an easy task run on Haiku 5.5 (a twentieth of Sonnet's price under a 100K-token prompt, a quarter above) and move up to Sonnet when the task grows or tools keep failing. Generic subagents get the role of a matching specialist; if none exists, one is created (short English prompt and skills, drafted by Sonnet 5.6). Near-copies are not drafted, and existing ones are folded into one once a day in the background, or now with `/jevg agents merge` (or the UI button).
- **Your choice of agent model.** A model named in the Agent call is kept; only the effort is chosen. Say "set up the agents" and every spawn first asks you which agent it is, what for and on which model, with a recommendation (`/jevg agents setup off` ends it).
- **Fable mode (optional, `fable.enabled`).** One switch at the top of the settings page: every turn and every subagent runs on Fable (5.2 by default; 5 or 5.1 can be chosen on the same card), and Jev picks only the effort for each task and agent. Nothing switches the model, so the chat keeps one prompt cache; the Sonnet/Opus tiers, the light model and roles rest while it is on. A dropdown on the same card sets the highest effort the mode may use (`fable.maxEffort`). Compaction, trimming and memory work as before.
- **Fable on call (optional, `fable.advisor`, 0.3.29).** The same card has three states: Never, On call, Always (the mode above). On call, the models stay as Jev routes them and Fable is one read-only agent, `jev-governor:fable-advisor` (effort `xhigh`), that the model calls at the key moments: before a consequential plan locks, when the same check still fails after two different fixes, before a risky change is called done. It answers GO, CHANGE or STOP. The mod adds a note after a tool result when a build or test check has failed three times with a file change between the failures, and on the first tool result of a turn Jev reads as risky or hard. There is no cap on calls; each is in the journal (`agent: "fable-advisor"`, nudges as `fable-nudge`). The mod also registers `jev-governor:scout`, a read-only lookup agent on the light model that reports `path:line`, while light subagents are allowed and the full Fable mode is off. The Agent tool's description tells the model to leave `model` out unless you asked, to use the scout for lookups and the advisor at key moments.
- **Compaction without a summary.** Jev removes stale tool calls and results; the remaining text stays verbatim. It runs when the context reaches 200k (Jev can remove ≥40%), and whenever Claude Code compacts itself. Optionally (off by default, `compaction.onReturn`) also while you are away, once the cache has expired, so that the rewrite on your return is smaller. The mod also sets Claude Code's auto-compact window (`compaction.autoWindowTokens`, 250k) so the engine starts a compaction in the middle of a long turn and inside subagents; those go through Jev too.
- **Evidence during a task.** Compaction keeps the original images from this turn, the owner’s mid-turn messages and a bounded set of short observations from described commands (`compaction.evidenceChars`, 24,000 by default). Image token estimates count toward the pruning limits.
- **Earlier dialog.** When the mod knows when an old standalone message arrived, it can send a dated excerpt and its archive path to the model as hidden context (`compaction.fold`). Otherwise it keeps the original. Pruned tool calls have a text archive with the inputs and image metadata. A shortened result can carry the archive index.
- **Corporation health.** A degraded or unanswered consult triggers one warning per session. The ledger records the outcome of every consult.
- **Large output trimming.** Test, build and install output is cut before it enters history: the outcome, every error line with context, and the summary lines. File reads are left alone.
- **Escalation on facts.** When tool calls fail close together (by default 2 of the last 6 results), the effort goes up for the rest of the turn; scattered failures over a long turn do not count.
- **Limits-aware.** If the 5-hour or weekly window is burning faster than normal, thresholds shift toward saving.
- **Agent limit (`agents.warnAt` 6, `agents.max` 30).** When a new subagent would start with 6 or more of the session's agents already running (background ones and the ones subagents start included), the model is reminded that a run above 6 agents must be agreed with you in the plan first; at 30 the call is refused.
- **Short waits in subagents.** Each subagent task asks to wait for builds no longer than 4 minutes per call: its cache lives 5 minutes, and a longer pause rewrites its whole context.
- **Long-term memory (`memory.*`, used when a Mnema service is there).** Two layers in the [Mnema](#long-term-memory) service: what it knows about you goes into every chat in every project, and each project keeps its own decisions, traps and a note of every chat; a task that reaches into another project gets that project's notes too. Haiku 5.5 saves what is durable in a dialog, Jev checks it. A Memory tab shows and edits all of it. `/jevg memory on|off|test`.
- **MCP servers on demand (`tools.mcpOnDemand`, on).** Every connected MCP server costs context in every request, even unused: the names of all its tools and its instructions (about 10k tokens for 8 servers, half of it one media server with 183 tools). At a chat's start the mod holds back every configured server except the pinned ones (`tools.mcpPinned`: memory, My Simple Shell, Corpags, mcp-recipes and the host app's own) and gives the model one small tool, `mcp_servers`: `list` reads the held servers with a line each, `connect` brings one in at once without asking (you configured it, which is the approval), `describe` keeps its line (`tools.mcpNotes` in the settings file goes first). The servers the host app runs itself (its claude.ai connectors, Roblox Studio, Claude in Chrome, the iOS simulator) are held too unless pinned: their tools leave the session and their instructions leave the prompt, and `connect` brings both back. A connected server stays for the rest of the chat, since its tool names already sent stay in the history; the next chat starts without it. A server that is not configured is new, and the model asks you before adding it. When the separate mcp-recipes server is installed, `list` and `connect` also say which servers have ready recipes there (tested chains of calls that return only what a task needs), read from its `servers/catalog.json` (`tools.mcpRecipes`, `""` turns it off), so the model runs those instead of connecting the whole server.
- **Spend to Corpags (`corp.spend`, on, 0.3.30).** While `corp.enabled` is on, the mod sends each chat's cost per day from its ledger (main chat, subagents, its own calls, Corpags briefs; API-equivalent dollars, no text) to Corpags' spend page, at startup and at most every 10 minutes after a turn; `node scripts/spend-sync.ts --dry` shows the totals, without `--dry` it sends everything again. Since 0.3.32 each row is also split per Corpags request: the ledger stamps every usage, turn, subagent spawn and mod call with the request it belongs to (a subagent keeps the one it was spawned under), so the corporation reads a request's real cost instead of the agent's own account.
- **Corpags at a new task (`corp.laterTasks`, on, 0.3.39).** With `corp.enabled`, the corporations' brief no longer comes only at a chat's first message: a new task of yours later in the same chat (after a pause of `corp.gapMinutes`, 120, or when its text shares little with the last consulted task) is put to them again, so rules you gave earlier keep reaching the agent. Not on "да, делай", thanks, status questions, subagents or notifications; at most once in `corp.minTurns` (6) turns and `corp.maxPerSession` (8) times a chat. What the chat already has (memory notes, earlier briefs) is named by id and cut from the brief, and the brief says not to call `consult` again for the task. The ledger says on each of your prompts whether they were asked and why.
- **Parallel work (`agents.splitAt`, `agents.soloEditsAt`, 0.3.31).** Big work (a new project, a large feature) goes faster as several agents running at once, and you accept the extra cost for it. From 9 to 23 November 2026, 22% of 676 subagents made over 200 tool calls and 56 made over 400, against the guide's ~100; 13 main-chat turns changed files 30 or more times themselves with no subagent. So a subagent past `agents.splitAt` tool calls (150; 0 is off) gets a `<parallel-note>` after a tool result: stop at a clean point, leave the code building, and report what is done and the rest as separate parts (goal, files it alone changes, how to check) for the lead to run in parallel; again once at three times as many. The main chat gets the same note once per turn after `agents.soloEditsAt` file edits of its own (20; 0 is off) with no Agent call in the turn. A six-point recipe for parallel parts (contract first, files per part, isolation worktrees, one wave per message, a check per part, the lead merges) is also in the Agent tool's description (`agents.delegationGuide`). Only while the mod is active, not in shadow mode; each note is a `parallel-note` in the journal.
- **Contractor pipeline (optional, `contractors.pipeline`, off, 0.3.33).** Code with a clear spec is written by the paid-for contractors of other providers instead of Claude: Haiku or Codex Sol writes the unit tests, Mistral Vibe on DeepSeek V4.1 Flash (Grok second) writes code that must pass them, the lead runs the tests, one cheap review (Haiku or Sol in read mode) checks the passing code against the spec, and every failure or finding goes back to the same contractor; Vibe starts each new module on DeepSeek and the mod switches it to GLM 5.3 after two DeepSeek rounds on that module (0.3.34); then Grok, then Codex Sol. The mod reads the contractors' limits from Corpags results and says once when one runs out or comes back, with the route left; with every contractor out the pipeline runs on Claude alone (Sonnet tests, Haiku code with one fix round, Sonnet review; our limits are about ten times theirs). Measured on two hard specs with hidden tests (cron with L/W/#, a spreadsheet evaluator): Opus alone 100% for $0.38 and $0.77; DeepSeek 7 of 8 runs at 100% for ~$0.10 each, the other bugs caught by the gate or the review and fixed in one round for $0.03; the whole pipeline ~$0.2-0.3 a spec, Claude's share ~$0.11. Vibe on its default model without tests was broken in 2 of 4 runs that passed every public example, so the gate is not optional. The recipe goes into the Agent tool's description, and the main chat gets a `<contractor-note>` once per turn after `contractors.noteAtEdits` (3; 0 is off) code edits of its own with no contractor delegation. Needs Corpags with its contractors.
- **Move to a new chat.** `/jevg getctx` builds a compact "capsule" of the chat (brief, work steps, changed files, latest checks); `/jevg fresh` does it in the same window: capsule, `/clear`, capsule attached to your next message. After a pause on a chat of 150k+, a message Jev judges a new task does this by itself (`handoff.autoFresh`).
- **Settings UI.** Vue 3 + Tailwind 4: cost overview with exact and estimated savings, settings, agents, skills, journal, a projects board. English by default, Russian available.
- **Shadow mode.** Decisions are only logged, nothing changes. Use it for an honest with/without comparison.
- **Privacy.** What goes to Jev: the request, a shortened recent history, commands and parts of outputs. Keys, tokens, passwords, private keys and similar strings are replaced with `[secret]` before every request. Projects in the "Projects without Jev" list (`excludeProjects`) send nothing.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DATA.md](docs/DATA.md), [docs/CONTEXT.md](docs/CONTEXT.md), [docs/MONITORING.md](docs/MONITORING.md) (the last two are in Russian).

## How much it saves, honestly

All figures are API-equivalent dollars (list prices, cache reads and writes priced separately) recomputed from Claude Code's own transcripts, not from the mod's journal. They say nothing about your Max/Pro limits, which are not measured.

| Where measured | Without the mod | With the mod | Change | What produced it |
|---|---|---|---|---|
| **Real use, 2026-09-23…10-13** (main chat, cost per step; before/after periods, not a controlled test) | $0.14–0.20 | $0.06–0.075 | **about −50%** | Median context 430k → ~150k. Almost all from the lowered auto-compact window (250k) plus Jev's pruning |
| **Real use, mod's own ledger** (net of Jev and its model calls) | — | $3,599 spent | **$604 saved, 17% of spend** | $601 compaction; trimming $2.6, deferred tools $0.7, folded dialog ≈ 0 |
| **A/B, six small tasks T1–T6** (fastDev, 2026-10-05, one run per arm) | $5.01 | $2.35 | **−53%**, 6 of 6 solved in both arms | Mostly routing easy tasks to Sonnet 5.5 (T1–T3, T5). T4 −5%, T6 +18% |
| **A/B, W1 three-module job via subagents** (2026-10-13) | $4.32 | $3.42 brief / $3.10 brief + roles | **−21% / −28%**, hidden tests pass in all | Shorter workers (median 5 steps, 47k context vs 9 steps, 83k); with roles two of three on Sonnet |
| **A/B, W2 three-library job via subagents** (2026-10-13) | $1.93 | $2.27 brief / $2.09 brief + roles | **+17% / +8%**, hidden tests pass in all | None: the control run already chose Sonnet for two of three workers, and the brief cost the parent extra steps |
| **A/B, W3 five injected bugs via subagents** (2026-10-15) | $2.26 | $1.86 brief / $2.10 brief + roles | **−18% / −7%**, hidden tests pass in all | Control and roles used 5 Sonnet workers; the brief run merged three bugs into one Haiku worker. Sum of W1–W3: $8.51 → $7.55 / $7.29 (**−11% / −14%**) |

How to read it:

- **One mechanism does nearly all of the saving: smaller contexts.** Cache reads are about 61% of the bill, so keeping the context near 150k instead of 430k is what counts. Per-step trimming of tool output, deferring unused tools, folding old dialog and the memory notes together add up to well under 1%.
- **Choosing a cheaper model is a given, not a saving.** You could pick Sonnet yourself, so the UI no longer counts it. The T1–T6 and W1 rows include it, which is why they look larger than the ledger.
- **The subagent changes of 0.3.13 (brief template, size note, roles) are only weakly supported.** One run per arm, three tasks: −11% to −14% in total, but W2 went the other way and the three results are within noise. No worker went past 150 steps, which is the case they target (29% of 226 real workers, 84% of subagent spend). Do not expect a gain from them yet.
- **Not measured:** the effect of the lowered window alone (a plain `CLAUDE_CODE_AUTO_COMPACT_WINDOW` against Jev's pruning), quality over weeks (14–17% of turns are user corrections with or without it), and real limit use.

Run an A/B on one of your own tasks, with and without the mod, before trusting any of these numbers. The plan and scripts are in [docs/AB-WORKERS.md](docs/AB-WORKERS.md).

## Install

Requires Claude Code 2.1.287 or newer (2.1.286 with `CLAUDE_CODE_ENABLE_FUNCTION_HOOKS=1`). A recent Node (it runs the TypeScript files directly; developed on Node 26) for the UI and scripts. macOS only for now: the projects board opens Terminal.app and uses `pbcopy`/`osascript`; the core (routing, compaction, trimming) does not depend on the OS but is untested elsewhere.

```bash
git clone https://github.com/roma-vibe/jev-governor.git
cd jev-governor
npm install
```

1. Put your OpenRouter key in `~/.claude/jev-governor/openrouter.key`, or in `OPENROUTER_API_KEY`, or save it from the UI (Settings).
2. Load the mod in every session through `env` in `~/.claude/settings.json`:

   ```json
   {
     "env": {
       "CLAUDE_CODE_PLUGIN_DIRS": "/absolute/path/to/jev-governor"
     }
   }
   ```

   For a one-off check: `claude --plugin-dir /absolute/path/to/jev-governor`.
3. Start a new session. After the first reply the status line shows `jev ▸ model·effort │ 5h N% · 7d M%`. No such line means the mod did not load; `npm run validate` shows why. `jev ✕` means Jev has not answered several times in a row; the mod then changes nothing and Claude Code behaves as without it.

Mods run with your permissions and are not sandboxed: read the code before you enable one. Everything this mod sends out goes to `openrouter.ai` with your key.

## Commands

- `/jevg`: status (key, last decision, limits, agents)
- `/jevg on` / `/jevg off`: enable or disable the mod
- `/jevg chat on|off`: switch the mod off (or back on) for this chat only; nothing is routed, trimmed, compacted or sent to Jev there. Remembered for the chat, also after a restart or resume
- `/jevg chat fable`, `/jevg chat fable:<effort>`, `/jevg chat fable:call`, `/jevg chat default`, `/jevg chat auto`: Fable for this chat only, whatever the settings say. `fable` turns the full mode on, on the Fable version chosen in the settings (also while the mode is off there) and with their maximum effort, `fable:max` (or `fable:high`, …) with the chat's own maximum, `fable:call` puts Fable on call (the advisor agent only), `default` turns Fable off as if both settings were off, `auto` follows the settings again. Remembered for the chat; the settings file is not changed.
- `/jevg chat contractors claude|providers|auto`: who does the contractors' work in this chat: `claude` Claude agents on your subscription, `providers` the agents of other providers, `auto` follows the settings. In the full Fable mode it is always Fable agents.
- `/jevg corp on|off`: leave your corporations (the Corpags MCP server) out of this chat entirely, or bring them back; `/jevg corp` shows the state. Off: no brief at the first task, no Corpags tools for the model or its subagents, no Corpags instructions in the prompt. Remembered for the chat, also after a restart or resume; the setting `corp.enabled` is not touched
- `/jevg critic on|off`: the critic in this chat, or not; `/jevg critic` shows the state and whether a critique waits for your decision. On a new project or idea, a big task or a strong turn (or when you write «спроси критика» / "ask the critic") a separate critic subagent reviews your idea and you decide through a poll; until then plans, edits and work agents are held. «без критика» / "no critic" skips it for one message; off clears a pending critique. Remembered for the chat; the setting `critic.enabled` is not touched
- `/jevg idle on|off`: compact this chat after a pause (cache expired) even though the setting `compaction.onReturn` is off
- `/jevg ui`: start the settings UI in the background (http://127.0.0.1:4777)
- `/jevg reload`: re-read config, key and the agent registry
- `/jevg fresh [--brief|--nobrief] [focus]`: continue in this window with a clean chat
- `/jevg getctx [--brief|--nobrief] [focus]`: a compact context of this chat for a new one (prompt copied to the clipboard)
- `/jevg ctx [list|<id>]`: in a new chat, attach a project capsule to the next message
- `/jevg agents [merge]`: the specialists (on, merged, retired, most used); `merge` folds near-copies into one now
- `/jevg memory [on|off|start]`: long-term memory: its state and the server's, switch it, start the local server

The mod's own messages (chat notices, toasts, command replies) and the UI come in English and Russian. Setting `ui.language`: `auto` (default) follows the language set in Claude Code (`language` in `~/.claude/settings.json`), then the system language; `en` or `ru` forces one.

## Long-term memory

On by default; with no Mnema service to be found (no key, nobody answering) it is simply not used, and it starts working by itself the day the service is there. The switch is at the top of the Memory tab (or `/jevg memory on|off`); off, the mod does not touch the service at all. The mod reads and writes the service itself, over its HTTP API. Two layers, kept apart:

- **About you** (`dev.<login>`): who you are and how you want to be worked with. It follows you into every project: what is pinned or marked important always, then what the task brings up, then your newest preferences (`memory.maxPersonal`, 6).
- **A project's memory** (`repo.<host>.<owner>.<name>` from the git remote, so every checkout and worktree shares it; `repo.local.<folder>-<hash>` without a remote): its decisions and their reasons, conventions, traps, how it is built and run, and one short note per chat on it (what the chat did, decided and left open). A project that got its remote later still reads its older memory.
- **Related projects:** a task that names another project the memory knows gets that project's relevant notes too, and the two become related. A related project the task does not name is read only when Jev is sure the task needs it (`memory.related`, `relatedMax` 2, `relatedAt` 0.6). Relations are shown and edited on the Memory tab.

What happens in a chat:

- **First task of a chat:** the notes are added as hidden context (a few hundred tokens): about you, the project's facts for the task, the last three chats' notes, related projects. Not when a capsule is attached, which already carries the context.
- **Subagents:** a subagent with a real task (`memory.subagentMinChars`) gets the project's facts for its task appended to its prompt; nothing at all when there are none.
- **Saving (`memory.autoSave`, on):** every `memory.autoSaveEveryTurns` (6) finished turns, after `memory.autoSaveIdleMinutes` (3) of quiet and at a handoff, Haiku 5.5 reads the turns not read yet (what you typed and the model's last message of each turn, never tool output; secrets masked) and offers at most `memory.autoSaveMaxFacts` (3) facts, each for its layer: about you, about this project, or about another known project. Jev checks each one (a yes/no, kept at `memory.autoSaveKeepAt` 0.6; without Jev the checking model does it), a fact a memory already has is not saved twice, a more precise fact replaces the stored one on the same topic (the old one is retired), and the chat's note is brought up to date, also when the last turn went on after it was read (an agent finishing in the background). `/jevg memory save` does it now.
- **The model's own calls** through the memory MCP server (`save_fact`, `search`): allowed (`memory.modelTools`), except `recall` once the mod has recalled for the chat (`memory.modelRecall`, off).
- **Failures cost one timeout:** `memory.timeoutMs` (4 s), then the memory is left alone for a minute. A service that does not answer is started (`scripts/mnema-local.sh start`, at most every 10 minutes).

Check it: `/jevg memory` shows both layers for the chat's folder, `/jevg memory test [task]` shows what a chat about that task would get. The **Memory** tab of the UI lists "About me" and every project's memory: facts by type, importance and date, the chats' notes, older memories of a project, related projects; a fact can be added, edited, pinned, moved to another memory or removed there.

Why directly and not through MCP: until 0.3.16 the mod called the MCP server's tools through the engine. In auto permission mode the classifier refused a third of those calls, and in four weeks not one recall the mod made that way brought a fact into a chat, though the memory held them.

Set up locally (once):

```bash
scripts/mnema-local.sh start
```

```bash
~/Documents/mnema-mcp/.venv/bin/mnema-mcp configure --api-key "$(scripts/mnema-local.sh key claude-code)" --base-url http://127.0.0.1:8787
```

```bash
claude mcp add mnema-memory --scope user -- ~/Documents/mnema-mcp/.venv/bin/mnema-mcp
```

To keep the service under a process manager instead (it owns the process, restarts it and shows its log), make `scripts/mnema-local.sh run` the command of a project there, port 8787: `run` stays in the foreground, takes over from a server started in the background, and from then on `start` leaves the server to the manager. The port is `MNEMA_PORT` (8787): when the manager gives the service another one, `run` writes the new address into the mnema-mcp config file (`base_url`), and the mod reads the file again in every new chat and after a refused connection, so its UI, the mod and the `mnema-mcp` server follow. An address set in the settings (`memory.url`) or one that is not this machine's is left alone.

The second command writes the key file the mod reads too (`memory.keyFile`, `~/.config/mnema-mcp/config.toml`); the third gives the model its own memory tools and is optional. `scripts/mnema-local.sh` runs the service on real embeddings through OpenRouter when `.openrouter_key` (or `OPENROUTER_API_KEY`) is present, else offline.

## UI

```bash
npm run ui:install
npm run ui:build
npm run ui
```

## Data

`~/.claude/jev-governor/` (override with `JEV_GOVERNOR_HOME`): `config.json`, `agents/`, `skills/`, `drafts/`, `ledger/` (decisions and token usage), archives of removed output. Formats: [docs/DATA.md](docs/DATA.md).

## Monitoring

```bash
node scripts/monitor.mjs --since v0.2.6
```

Prints a report from the mod's journal and Claude Code's transcripts: context per step, compaction counts and how often the model needed something that was removed, routing, cost, and what to change. See [docs/MONITORING.md](docs/MONITORING.md).

## Development

```bash
npm test
npm run typecheck
npm run validate
sh scripts/install-hooks.sh
```

The pre-commit hook checks, on what is staged, that the engine loads the mod, the types and the tests.

## Limits

- Claude only; a provider abstraction for Codex exists (`hooks/lib/providers.ts`) but is not implemented.
- Function hooks are new and the API may change between versions; types were checked against 2.1.286/2.1.287.
- A specialist agent reaches the subagent as a role at the start of its task; the tool restriction on the agent card is not applied.
- Each subagent costs about 45k tokens of cache write at start: small tasks are cheaper without one.

## Credits and license

MIT. The compaction library is adapted from [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) (MIT).
