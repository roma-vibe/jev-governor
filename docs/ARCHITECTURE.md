# jev-governor: architecture

## Goal

Spend Claude subscription limits where they buy quality and save them
everywhere else, using Jev (TypeSafe's System One decision model, via
OpenRouter) to make the decisions. Only official Claude Code mechanisms are
used: a mod (plugin of function hooks) inside the unmodified client. No proxy,
no token handling (the hooks API cannot read the OAuth session at all).

## What it decides

| Where | Lever | When | Why there |
|---|---|---|---|
| Main conversation | effort (`low`…`max`) | every turn | Changing effort keeps the prompt cache on Opus 5.6 / Sonnet 5.6 |
| Main conversation | model (Sonnet 5.6 ↔ Opus 5.6) | to Sonnet only with `router.mainDowngrade` on (off by default), and then where it pays in dollars: the re-write of the context on Sonnet's cache against what Sonnet saves on output and new cache writes over `expectedTurns` turns; to Opus where the cache is cold or the context small, a confident upgrade (P ≥ 0.8) always | Each model has its own cache; cache reads cost the same on both, so only output and writes differ |
| In-turn | effort +1 per N failed tool calls (max +2) | during a turn | Evidence beats prediction; cache-safe |
| Subagents | model + effort | at spawn | A subagent starts with an empty context: switching costs nothing |
| Subagents | brief template in the Agent tool description, scope note on the task, brief judged by Jev (shadow/on), model by role (`router.roles`) | at spawn | Cost is context over steps, not model price; narrow workers (~100 steps) on complete briefs stay small. Refusal of a too-big or too-thin task happens once per task |
| Subagents | light model (Haiku 5.5) for read-only, easy tasks (P(opus) < `lightBelow`, not risky, effort ≤ high) | at spawn, `router.lightSubagents` (`on`) | Reading is where subagents spend, and Haiku 5.5 reads the cache at $0.01/MTok under a 100K prompt ($0.05 above) against Sonnet's $0.20; it takes the chosen effort; moves up after `lightMaxSteps` steps or tool errors |
| Subagents and first prompt | long-term memory notes (`memory.*`, MCP server Mnema) | first task of a chat; subagent spawn (recall runs alongside the plan) | A cold start finds again by reading what earlier chats decided; a few hundred tokens of recalled notes, fetched by the mod without a model step, replace some of those reads. The notes say the task is already recalled, so the model does not spend a step on its own recall |
| Subagents | specialist agent (reuse or create) | at spawn of a generic agent | Short, task-class-specific prompts instead of a generic one |
| Compaction | Jev prunes stale tool calls, text stays verbatim | at 200k tokens if Jev removes ≥ 40% (then not again before +60k); when the cache expired during idle (timer, or on resume) if ≥ 15%; when Claude Code compacts (≥ 25%, else its own summary) | No lossy summary; a rewrite of the cache pays back after (1−r)/r × 40 steps on Opus, so weak prunes are skipped |
| Pruned calls | every call the compaction drops or truncates is saved (input + full output) to `outputs/<session>/pruned/`; the truncated result names its file, an index lists calls removed whole | at compaction | Pruning becomes reversible: the model reads a detail back instead of re-running a tool, so pruning can be bolder; `output-read` entries measure how often that is needed |
| New chat | `/jevg fresh [focus]` makes a capsule, runs `/clear` and attaches it to the next prompt (same window); `/jevg getctx [focus]` makes a capsule (brief by the old chat's model while its cache is warm, turns: newest whole / Jev-picked condensed / one line, changed files, last checks); a `jev-ctx:<id>` reference in a new chat's prompt attaches it as hidden context | on request; a hint when Jev sees a new task on ≥ 150k, or the cache of ≥ 300k went cold | Each step of a new chat reads ~10–15k instead of the old 400k+; see docs/CONTEXT.md |
| Tool outputs | test/build/install output (and anything huge) trimmed before it enters the history: outcome line, every error/warning/failure line with context, summaries, head/tail, Jev-picked middle parts; full output saved and pointed at. A Bash output over ~30k never reaches the mod whole: Claude Code saves it and leaves a 2KB preview of its start; for a test or build run the mod trims the saved file instead, so the failures at its end are in the history, but never into something longer than that preview. No kept line is over 2,000 chars, and a result still over `trim.outputCapChars` (60k) after any trim keeps its head and tail with `[cut N chars: rerun with a filter]` (`hooks/lib/outputcap.ts`; full output saved; Read results exempt) | at append | Cheaper than compaction: nothing cached is rewritten; capped at 7 days / 200 MB |
| Data sent to Jev | secrets (known key formats, private keys, JWTs, `NAME_TOKEN=…`, quoted secret values, high-entropy strings) replaced with `[secret]` in every request; `excludeProjects` sends nothing at all | every request | Jev sees the conversation, commands and outputs; keys that slip into them must not reach OpenRouter |
| Budget | thresholds shift with 5-hour / weekly pace | every decision | Max 20x is large, not infinite |

## Flow of a main turn

```
turn.start ──► decideMainTurn (async, ≤ timeout)
                 ├─ $.session.usage()      → context tokens, rate-limit windows → pressure
                 ├─ $.session.messages()   → recent_conversation (≤ 3.5k tokens)
                 └─ Jev: tier_a, tier_b (both option orders), effort (score),
                         risky, continuation, new_topic, correction (noul)
turn.step #0 ──► await decision → decideMain(): tier + effort (+ reasons)
             └─► next({ ...e, model, effort })        (every step of the turn)
tool.call    ──► counts failures → effort escalation for the next steps
turn.complete ─► usage → ledger; maybe trigger compaction
```

`decideMain` (hooks/lib/router.ts):
- a short follow-up («да», «давай», "go on") is recognized locally
  (`isShortFollowUp`) and keeps the previous decision without asking Jev;
- follow-up (`continuation` ≥ 0.6) → previous decision unchanged;
- effort = Jev's expected level if confident, else default; capped by budget
  pressure (2 → `high`, 3 → `medium`); `risky` lifts it to at least `high`;
- on Sonnet: upgrade if P(opus) ≥ `forceUpgradeAt` (or risky), or ≥
  `upgradeAt` where the switch is free/cheap; with `router.mainUpgradeRiskyOnly`
  on (model ladder, off by default) a warm cache moves up only for a risky turn
  (P(opus) ≥ `upgradeAt`), and a hard non-risky turn stays on Sonnet with
  `ladderHint` set on the decision (`LADDER_HINT` in `lib/router.ts` is the note
  to hand the hard piece to a strong subagent); cheap switch points are unchanged;
- on Opus: no downgrade unless `router.mainDowngrade` is on (off by default,
  0.3.18; the reason says so); with it on, downgrade only where it pays (`switchEconomics`: the cache
  re-write against the per-turn gain × `expectedTurns`, the turn profile
  learned from the session), P(sonnet) ≥ `downgradeAt`, the context fits
  Sonnet, and the task is not risky; under critical pressure P(sonnet) ≥ 0.5
  suffices; both sums are in the decision's reasons;
- a `/model` change by the person is adopted, not overridden, for that turn.

## Flow of a subagent spawn

```
agent.spawn (not a fork)
  ├─ rank registry specialists by word overlap (≤ 12)
  ├─ Jev: tier_a, tier_b, effort, risky, agent (choice over candidates + none)
  ├─ specialist chosen (P ≥ matchAt)       → its role + skills are prepended to the task
  ├─ none fits & autoCreate                → $.model.complete (Sonnet 5.6, low effort)
  │                                          drafts {name, description, prompt, tools,
  │                                          reuse_skills, new_skills} → saved to the registry,
  │                                          used for this task and every similar one later;
  │                                          one draft at a time: a spawn that waited asks Jev
  │                                          whether the specialist drafted meanwhile fits first;
  │                                          no size cap: near-copies are kept out by the draft
  │                                          (`reuse`) and folded by `/jevg agents merge`
  └─ model = Sonnet/Opus by P(opus) vs bar (search agents +0.2), effort per step
```

A model named in the Agent call is kept (`router.respectExplicitModel`, on): only effort,
the specialist, the brief and the notes are routed. When the person asks to set agents up
("давай настроим агентов", "set up the agents") every spawn is held once with a refusal that
tells the parent to ask the person (AskUserQuestion) which agent, for what, on which model,
the recommended one first; the retry carries `model` and goes through. Ends with "хватит
спрашивать про агентов" / "stop asking about agents" or `/jevg agents setup off`; `/jevg agents
setup` starts it by command; `agents.setup: false` turns the whole thing off.

The agent limit (`agents.warnAt` 6, `agents.max` 30; 0 turns either off) is checked in `tool.call`
at every `Agent`/`Task` call, the main loop's and the subagents' alike, against the agents of the
whole session running now: the engine's `agent.list()` in a live state (pending, running, waiting:
background agents and the agents subagents start included) plus Agent calls under way whose agent
is not listed yet. A call is reserved from its `tool.call` until it ends, whichever way, and knows
its agent once `agent.spawn` started it: counted after the list is in, a call whose agent is listed
is not counted again (`lib/agentlive.ts`). Without the list (an older engine, a call that is missing
or throws) it counts the agents the mod saw start in `agent.spawn` and not end in `turn.complete`:
only those whose end it sees (no teammates, no workflow agents), each let go after an hour at the
most, and none from before a `/clear`. From `warnAt` the call goes through and the model reads the
owner's rule (a run above that many agents is agreed in the plan first) after its result; from
`max` it is refused with the reason. Each case is an `agent-limit` ledger line; in shadow mode the
line says `applied: false` and the call goes through as it is.

### Fable mode (`fable.enabled`)

One model for everything, Jev picks only the effort. With the switch at the top of the settings
page on, every step of the main chat and of every subagent runs on `fable.model`
(`claude-fable-5-2` by default; the card's dropdown offers Fable 5, 5.1 and 5.2), set in
`turn.step` and at `agent.spawn`:

- Jev is asked `effort`, `risky` (and, for the main chat, `continuation`, `new_topic`,
  `correction`), not `tier_a`/`tier_b`. The effort is chosen as before: Jev's score, the risk
  floor, the budget cap, escalation after tool errors, `router.minEffort`…`maxEffort`.
- Nothing moves the model: no Sonnet/Opus switch, no light model, no roles, no agent setup hold
  (one model, nothing to choose). A model named in the Agent call, a specialist's pinned tier and
  a `/model` change in the chat give way; a specialist's pinned effort is kept.
- `fable.maxEffort` (`max`, a dropdown on the mode's card) is the highest effort a request of the
  mode carries: Jev's choice, the risk floor, an escalation, the fallback, a pinned effort and the
  session's own effort on a step nobody routed all stop at it. It wins over `router.minEffort`;
  `router.maxEffort` holds too when it is the lower one.
- The model is set also where nothing was decided: no Jev key, Jev down, the handoff brief turn,
  a fork or another subagent the mod did not route. With `router.mainEffort` or
  `router.subagents` off the effort there is left alone, the model still set.
- Shadow mode records the decision (`model` = the Fable id, `applied: false`) and changes
  nothing; `/jevg chat off` and `enabled: false` leave the chat alone as always.
- The mod's own small calls (specialist drafts, autosave of facts, command descriptions) keep
  their models (`agents.draftModel`, `memory.autoSaveModel`…).

One model is one prompt cache, so the cache is rewritten once, on the turn the mode is switched
on (or off) in a running chat; that turn's ledger entry has `switched` and `rewrite`. Ledger
entries of the mode carry no `pStrong` and the reason `Fable mode: model fixed, effort only`.
`pathOverrides` can switch it per folder (`{"set":{"fable":{"enabled":true}}}`).

**Helpers (`fable.helpers`, default `routed`).** The rules above for subagents hold only with
`fable.helpers: 'fable'`. By default only the main chat, its forks (any subagent loop the mod did
not see spawned as an ordinary subagent, the engine's own forks too) and the handoff brief are
pinned to Fable; ordinary subagents are routed as without the mode (`fixedModel(cfg, true)` is
undefined): tier questions, the light model, roles, agent setup, a model named in the call kept,
their effort still capped by `fable.maxEffort`. Contractor stand-ins are Claude subagents
(`executorsOf` → `claude`); the scout is offered, the advisor is not (the main chat is Fable). A
real session in the old mode spent ~87% of its tokens in Fable subagents, hence the default.
Subagents spawned without a plan are remembered in `S.helpers` so `turn.step` tells them from forks.

A chat can choose for itself, whatever the settings say: `/jevg chat fable` (on, on the settings'
`fable.model` — also while the mode is off there — and with their maximum effort), `/jevg chat fable:<effort>` (on, with the chat's own maximum, e.g. `fable:max`),
`/jevg chat fable:call` (Fable on call in this chat only, see below),
`/jevg chat default` (no Fable at all, as if both settings were off), `/jevg chat auto` (the settings again).
The choice is kept with the chat's other switches in the engine store (`chat:<session>`), so it
survives a restart or resume and ends with the conversation. It is laid over the resolved
settings (`withChatFable`, `S.cfg.fable`); what the mod writes to `config.json` always carries
the file's own `fable` block (`S.fileFable`), never a chat's.

### Fable on call (`fable.advisor`, 0.3.29)

Fable as one read-only agent the model calls at the moments that matter, with the models routed
as before. The "Fable mode" card in the settings has three states: Never, On call
(`fable.advisor: true`) and Always (`fable.enabled: true`, the mode above). The advisor is not
offered in the full mode (`advisorOn`: `advisor` on and `enabled` off): everything is Fable there
already. Code: `hooks/lib/advisor.ts` (pure) and `advisorNudge`, `spawnCore` in `hooks/register.ts`.

The mod registers two agents of its own with `$.agent.register` (`registerCore`, at session start
and on `/jevg reload`), whatever `agents.exposeToModel` says. Both have the read-only tools Read,
Grep, Glob, WebSearch and WebFetch; the model and effort are set again at every spawn:

- `jev-governor:fable-advisor`: model `fable.model`, effort `xhigh`. Gives a second opinion
  and answers GO, CHANGE or STOP with at most five points, under 600 words. Offered by
  `agent.offer` only while on call. If the model calls it after on call went off, it runs on
  `models.strong` (reason "the advisor while Fable on call is off: the strong model").
- `jev-governor:scout`: model `models.light`, effort `medium`. Pure lookups (files, symbols, call
  sites, config values, public docs), reports `path:line`, under 400 words. Offered while
  `router.lightSubagents` is not `off` and the full Fable mode is off. A model named in the call
  is kept when `router.respectExplicitModel` is on; otherwise it is a light subagent and moves up
  to the standard model like any other (`router.lightMaxSteps`).

When the mod is active (not in shadow mode, not for a fork) it sets their model itself at the spawn
(`spawnCore`), without a routing question to Jev; the full Fable mode's fixed model takes the
normal path instead. There is no cap on advisor calls (large Fable limits,
the owner's decision). Every call is a `subagent` ledger entry with `agent: "fable-advisor"`
(or `"scout"`); the advisor's reason is "Fable on call: the advisor".

The Agent tool's description gets a "Choosing the agent (jev-governor)" paragraph (`agentGuide`):
leave `model` out unless the person asked; lookups go to the scout; key moments go to the advisor
(only while on call). It is added even when `agents.delegationGuide` is off; that flag controls only
the brief template. Not added in shadow mode.

Nudges, only while on call, in the main chat (not in a subagent), not in shadow mode. The note is
added as context after a tool result; each one is a `fable-nudge` ledger entry (`scope: main`):

1. A check that failed three times with a change to the files between each failure. A check is a
   Bash command or a My Simple Shell `start_run` whose last segment starts a build or test program
   (`checkSignature`: `npm run check`, `cargo test`, `sh check.sh`…). A change is an Edit, Write,
   MultiEdit, NotebookEdit, or a Bash `sed -i`, `perl -pi`, `git apply`, `patch -p`, `apply_patch`.
   A failing retry with nothing changed does not count; a pass resets the check; a failure more
   than 3 hours after the previous one starts the count over. Once per streak, and not when the
   advisor was asked after the streak began.
2. The first tool result of a turn that Jev reads as risky (`risky` of 0.6 or more) or hard
   (`pStrong` of 0.85 or more). Not when the advisor
   was asked in this turn, and not again for a continuation (`continuation` of 0.5 or more) within 3
   main turns of the last note. The thresholds come from 1176 main turns of 2026-11 (about 15% of
   turns).

`/jevg chat fable:call` (alias `fable:advisor`) puts Fable on call in this chat only. It is stored
in the chat's `fable` switch as `{ on: false, advisor: true }`, and `withChatFable` then sets
`advisor` for the chat whatever the file says. `/jevg chat default` stores `{ on: false, advisor: false }`:
off for both. `/jevg chat` answers "Fable: on call in this chat (...)", and `/jevg status` has a
"Fable on call: ..." line while it applies.

Verified against the engine (2.1.286): a spawn can only be rewritten to an
agent type that was offered to the model when the turn began; a hidden or
freshly registered type is refused, the Agent call fails, and the hook cannot
retry. So the spawn's type is never rewritten: the generic subagent runs with
the specialist's `<role>` (prompt + skills) in front of its `<task>`. The
model's agent listing, and with it the main prompt cache, never changes. With
`agents.exposeToModel` the specialists are also registered and listed, so the
model may call one by name (that call is routed like any other spawn).

Each subagent costs ~45k cache-write tokens just to start (system prompt and
tools, measured), so delegating tiny tasks is not free.

A subagent's first steps can run before its spawn resolves with an id, so
the per-step effort is matched to its spawn by the task text the subagent's
transcript opens with.

### Corpags per chat (`/jevg corp off`)

The owner's corporations (Corpags) can be left out of one chat entirely: `/jevg corp off` (back:
`/jevg corp on`, state: `/jevg corp`). The switch is the chat's own like `/jevg chat`, `corpOff: true`
in the store under `chat:<session>`, so it survives a restart and a resume and is a `chat` ledger line;
`corp.enabled` is not touched. While it holds (`corpOff()`: the mod is on in the chat) three things go:
the consult at the chat's first task (`withCorp`), the `corpags` server's tools from the session's tool
pool (`tool.list`, the main chat's and every subagent's pool, which is how a subagent gets no corporation;
the mod adds no brief of its own to a subagent), and the server's section from the prompt's MCP
instructions (the `mcp_instructions_delta` attachment, the engine's one carrier in 2.1.326, and an
`mcp_instructions` section; no other attachment or section is touched, so a mentioned README that quotes
them stays whole; answered with `breakPromptCache` so the change reaches a thread that sent the old text).
The server itself stays connected (the engine connects it before
the chat is known), so `/jevg corp on` brings the tools back at the next turn, the instructions at the
next compaction or new chat. A tool the thread declared already stays declared until a compaction, and
a call of it is refused. `mcp_servers` lists Corpags in neither list, says in one line that it is off and
does not connect it, also when asked by an abbreviation (`corp`): the resolved name decides. The limit
windows still go to the service: they are Claude's, not a chat's. Whatever moves the corp-off state (the
commands, a config load such as `/jevg reload` or the UI enabling the mod again, a folder's overrides, a
restored chat) asks the engine to read `tool.list` and the prompt's instructions again (`$.ui.invalidate`).
Corpags's section ends at the next heading of a server the engine showed (tool pool, or a connect raise for
one without tools); with no such heading after it the end is ambiguous, so it ends at the next `## `
heading at all, and never past the block (a top-level heading, or the delta's list of servers gone).
`lib/corpoff.ts` holds the pure parts.

### Corpags at a later task (`corp.laterTasks`, 0.3.39)

The corporations' brief used to come once, at the chat's first task. In two long chats (2026-12-04..06) the
owner gave a new task a day later in the same chat, nothing was consulted and rules of the old brief were
broken; nobody calls `consult` by hand (none of 12 sessions in an A/B did). So the mod asks again, on its own,
for a new task of the owner. `withLaterCorp` (register.ts, run in `prompt.submit` after the first-task path)
only wires; `lib/corpturn.ts` holds the pure parts. No LLM call of the mod's own: one HTTP consult, bounded by
`corp.timeoutMs` and `corp.maxChars` like the first one, and a failed or slow one adds nothing to the prompt.

Decision (`decideLater`, in this order; the first that applies wins): corp off or `corp.laterTasks` off, `skipped:off`;
a notification, `skipped:notification`; a subagent's or teammate's prompt, `skipped:subagent`; any prompt that is not
the owner's own (composer, bridge, sdk), `skipped:not-owner`; a light message (thanks, "да, делай", a status question,
lib/taskturn.ts `isLightMessage`), `skipped:light`; `corp.maxPerSession` consults made, `skipped:cap`; fewer than
`corp.minTurns` main turns since the last consult in this process, `skipped:rate`; not a task by lib/taskturn.ts
(`taskReason`: 400+ chars or 2+ requirements) unless the chat paused and the text is 80+ chars, `skipped:not-task`.
A task is then new (`new-task`) when the owner was silent for `corp.gapMinutes` (default 120; a chat the mod knows
nothing of counts as paused) or when the text shares under 25% of its words (first five letters) with the task last
consulted (`topic 0.08`); otherwise `skipped:same-task`. The first message of a chat is still `withRecall` -> `withCorp`
(`why: first`).

Not repeated: `S.corp` (`CorpMemory`, kept in the store as `corp-state:<session>`: ids, consult count, the last
consult's time and task text, when the owner last wrote) lists the fact ids the chat already has: the memory block's
`(id X)` and every `[f:X]` of earlier briefs. They go as `shownFactIds`, so Corpags names those owner rules by id in its
"Also in force, given to you earlier in this session" line. The mod also cuts from the brief any rule line
(`- [f:id] text`) whose id is given or whose words are in the memory block shown (or an earlier brief) and adds its id to
that line (`dropGiven`), which covers a service that did not know the ids. A main compaction forgets the list (the old
brief may be gone from the context), the counters stay. The block carries one line (`NO_RECONSULT`, lib/corp.ts): this
is the answer for the current task, do not call `consult` again for it.

Consult responses keep their `status` and a short filtered `degraded` reason.
A packet can be intentional. Only a degradation signal or an unanswered
request triggers the session’s warning toast. The `warned` bit persists with
`S.corp`, including across resume. A degraded reply remains usable context
with an explicit notice.

### The critic (`critic.*`)

The critique of the owner's idea used to be one sentence in a Corpags brief: not classified, not enforced, never seen
by the owner. Now, before a plan or any work on a new project or idea, a big task or a strong turn, the main agent is
told to start ONE separate critic subagent (Agent tool, general-purpose, model `critic.model`, a fresh context; the
prompt's first line exactly `[critic]`), post its remarks unsoftened in a «Критик» block and put a poll to the owner
(keep his idea / the critic's line / mix / «Обсудить ещё»). `lib/critic.ts` holds the pure parts (phrases, Jev
questions, the decision, the block, the gate); `criticTurn` (register.ts, in `prompt.submit` beside the recall, its
block added after `inject.maxChars` so it is never cut) and the `tool.check` / `tool.call` hooks only wire.

On each prompt the owner typed in the main chat (mod active, not shadow, not `/jevg chat off`, `critic.enabled`, not
`/jevg critic off`), in order: a skip phrase («без критика», «не надо критика», "skip the critic", "no critic") clears
a pending critique (`skipped:owner`); a summon phrase («спроси/уточни у/позови критика», «что скажет критик», «мнение
критика», "ask the critic", "the critic's view") fires with why `asked`, also without Jev (a message that is only the
summon critiques the task under discussion); while a critique is pending, one Jev choice question reads the owner's
reply as `decision` (at `critic.at` or more: the gate is released and the agent told to follow it and record it as a
Corpags decision fact) or `discussion` (the gate holds; a one-line reminder); Jev unavailable releases. Otherwise a
light message (lib/taskturn.ts) is left alone and one Jev choice question (`new_project`, `big_task`, `pivot`,
`routine`; state: the message cut to 2000 chars and the last critiqued task) fires when the three firing kinds
together weigh `critic.at` or more (`firingWeight`: the kinds overlap, so Jev splits its weight between them and the
top one alone can stay under the bar while `routine` is nearly excluded; live, "turn this script into a new product"
came back as `new_project 0.48`; without per-kind numbers the top choice's confidence counts; for a message of up to
4 words, `SHORT_WORDS`, only Jev's own choice counts, at `critic.at` alone: a reply button such as «Отдельный
worktree» answered the agent's own question and came back as `pivot 0.41` of 0.7 together), unless it is a
`big_task` that continues the last critiqued idea the owner decided on (word overlap ≥ 0.5, `SAME_TASK_OVERLAP`; a
`new_project` or a `pivot` fires even then). No key or Jev failing: no fire.

The gate (`critic.gate`), main chat only, never a subagent's own calls: `Edit`, `Write`, `NotebookEdit`,
`ExitPlanMode`, `Workflow`, `start_session`, Corpags `delegate`/`ladder`, a Bash call that writes files or
commits/pushes/merges, and an Agent call unless it is the `[critic]` one or a read-only type (`Explore`, `web-fetch`,
`claude-code-guide`, `*:scout`) are refused with one sentence. Released also when, after the `[critic]` Agent call
finished, a poll (`AskUserQuestion`) of the main chat is answered with anything but «Обсудить ещё» / "Discuss more"
(the answers and free text are read, never the option labels). State `CriticState` is kept in the store as
`critic-state:<session>`, so a resumed process keeps the gate. Journal: `kind: 'critic'` with `critic.event`
(`fired`, `released`, `held`, `denied` once per pending period, `ran`, `skipped:<reason>`); light messages are not logged.

### Spend sync to Corpags (`corp.spend`, 0.3.30)

Corpags' spend page needs what each chat cost, also the chats it was left out of. With `corp.enabled`
and `corp.spend` the mod sends one row per ledger file (`POST /api/corp/spend`) at the process's start
and at a main turn's end, at most once in 10 minutes per process and one run at a time, never waited
for. It is not gated on the mod being on in the chat, shadow mode or `/jevg corp off`. `lib/spend.ts`
builds a row from a file's text (costs with `usageCost`, not `computeSavings`, which leaves turns out);
`lib/spendsync.ts` is the sync over an injected I/O: a cursor of the files' mtimes (`spend-sync.json`),
batches of 200, the cursor moved only after a 2xx, a row without a project labelled from its
transcript's first `cwd`. `register.ts` hands it closures over `$.fs` and `$.http.fetch`;
`scripts/spend-sync.ts` hands it Node's fs and fetch for a backfill that ignores the cursor. Details:
docs/DATA.md, "Spend sync".

### Parallel work (`agents.splitAt`, `agents.soloEditsAt`, 0.3.31)

Big work (a new project, a large feature) is faster as several agents running at once, and the owner
accepts the extra cost for the speed. What the ledger showed, 9-23 November 2026: 22% of 676 subagents
made over 200 tool calls and 56 made over 400 (up to 5000 over 15 hours), against the delegation guide's
~100; 13 main-chat turns changed files 30 or more times themselves with no subagent. Spawning in
parallel was already normal (only 11 of 259 large agents ran alone), so the gap is work that grows in
one place. Code: `hooks/lib/parallel.ts` (pure) and `parallelNote` in `hooks/register.ts`.

Two notes, each a `<parallel-note>` added as context after a tool result, only while the mod is active
and not in shadow mode:

1. Split note, for a subagent. After `agents.splitAt` tool calls (150; 0 turns it off) it is told to
   stop at a clean point, leave the code building (commit if it works in a branch or worktree) and end
   with a report that lists what is done and the rest as separate parts: goal, the files each part alone
   changes, how to check it. The lead then runs the parts at the same time. If the agent is nearly done
   or what is left does not divide, it carries on. Sent once more at three times `splitAt` (450), never
   a third time. The calls are counted per `agentId` (`splitTracks`, the last 200 agents), whether or
   not the mod routed that subagent.
2. Solo note, for the main chat. After `agents.soloEditsAt` file edits of its own (20; 0 turns it off)
   in one turn with no Agent call in that turn, once per turn. An edit is an Edit, Write, MultiEdit or
   NotebookEdit, or a Bash `sed -i`, `perl -i`, `git apply` or `patch` (`isEditCall`, shared with the
   Fable nudges). The note tells the chat to split what is left into parallel subagents and keep the
   integration and the checks itself, and carries the recipe below; one coherent change near its end
   may carry on.

The recipe, `PARALLEL_RECIPE`, six points: fix the contract first (types, API, schema or file layout
the parts share); each part gets files it alone changes, and shared files (route lists, index files,
manifests, migration order) only the lead changes when it integrates; writers in one repository get
`isolation: "worktree"` or folders of their own; start every independent part in one message and a part
that needs another's result in the next wave; each part has a check of its own and reports what it
changed; the lead merges, runs the full check and fixes the seams. Up to 5-6 agents at once is
normal. It is in the solo note and is appended to the Agent tool's description after the brief
template (`agents.delegationGuide`, so with that flag off it is not added there).

Every note is a `parallel-note` ledger entry: `scope: subagent` with `agentId` and `text: split: <n>
tool calls`, or `scope: main` with `text: solo: <n> edits, no subagent: <the turn's text>`. The UI
Journal filter lists the kind. Details: docs/DATA.md.

### Long-run checkpoint, firm claim check, owner rules for subagents

Evidence: two sessions of one project (5-6 December 2026) ran about 36 hours with dozens of Opus subagents,
showed the owner nothing he could try, and ended on the wrong goal; agents wrote "проверено в живом
приложении" after looking at one screen or none. Three small additions, each a config key on by default:

1. Checkpoint (`checkpoint`: `afterMinutes` 60, `afterSpawns` 20, `repeatMinutes` 180, `spawnQuietMinutes` 15,
   `awayHours` 12; 0 turns a limit off). `hooks/lib/checkpoint.ts` (pure) counts, in `S.checkpoint`, the time
   and the subagent launches (`agent.spawn`, any loop) since the owner's last typed message (`prompt.submit`).
   Past either limit the main chat's next tool result carries a `<checkpoint-note>`: stop starting work, show
   one result he can open or run, ask if the direction is right. Launches within `spawnQuietMinutes` of his
   message bring no note (a fan-out he ordered); after the first note of a silent stretch only the clock
   brings the next, `repeatMinutes` later. A message with away words ("отойти", "спать", "не спрашивай",
   "без меня", "я тебе доверяю", "I'm away", "going to sleep", "don't ask") switches the note for
   `awayHours` to: do not wait for an answer, save an interim result with a short hand-over, keep to the
   agreed scope. Subagents never get it. Ledger: a `parallel-note` with `text: checkpoint: <n> (owner away)`
   or `(no owner message for the interval)`. Tuned in the next version on a replay of 22 owner sessions: 82 notes
   to 49 (first notes of a stretch 41 to 40, repeats 41 to 9, none within 15 minutes of his message, none
   after an away message that asks him to answer).
2. Firm claim check (`claimVerify`). `hooks/lib/claimverify.ts`: an answer that says "verified",
   "проверено", "работает" and the like, from an agent that edited files after its last successful check
   run and last browser or screen read (`lastLook`: read_page, get_page_text, find, screenshot, zoom, snapshot of
   the browser and computer-use tools), gets a `<claim-note>` that quotes the claim and says to verify it or
   state it as unverified. A claim about the running app ("в живом приложении", "in the browser") needs a
   look, a test run is not enough, and it needs one even from an agent that edited nothing (a lead relaying
   what its subagents said). Still a note: no tool call is blocked. The "tests pass" notes of 0.3.36 come first.
   Precision (replay of 22 owner sessions, 3-7 Dec 2026: 103 firm notes, about 3 right). Bare "работает" counts
   only in claim forms ("всё работает", "работает корректно", "Кнопка работает."), never as "is busy / runs on".
   A claim whose sentence names an agent, advisor, Fable or reviewer as the checker is relayed and skipped
   (`claimrelay.ts`), and so is a "tests pass" in an answer that opens with another agent's report ("Агент
   экзамена закончил", "W3 готов") or one that says what it did not check ("без запуска", "не проверял").
   Evidence (`claimevidence.ts`, `lastProbe`): a successful read-only Bash probe (curl, ffprobe, wc, jq, sqlite3,
   node, python3, cargo, npm, ps ... in `claimcmd.ts`), a My Simple Shell call, an mcp-recipes
   `my-simple-shell/run|wait` (counted as the run it stands for), any other MCP tool but the desktop app,
   Corpags and memory; a Read of a png/jpg/webp is a look. A failed call backs nothing. An edit of a doc or
   scratch file (.md .txt .json .toml .yml, /memory/ /scratchpad/ /briefs/ /docs/ /data/agent/) arms nothing;
   a shell edit of code (`git merge|cherry-pick|rebase|pull|apply|am`, `sed -i`, `perl -i`, a python file
   write; `shelledit.ts`) arms like an Edit. Result: firm notes 103 -> 11, "tests pass" notes 182 -> 112.
3. Owner rules (`ownerRules`: `maxLines` 5, `maxChars` 600, `maxAgeHours` 6, `maxMessages` 8). `hooks/lib/ownerrules.ts`:
   sentences of the owner's typed messages with "только", "не нужно", "нельзя", "never", "only" or "do not"
   are kept (newest 20; which sentences count: `hooks/lib/ownerrulesfilter.ts`, see docs/DATA.md), only those
   of his last `maxMessages` messages and last `maxAgeHours` are carried, and
   `agent.spawn` appends the newest ones to the prompt of a subagent the main chat starts (not a fork, a
   workflow agent, or a subagent's own child; not in shadow mode). The hook API lets `agent.spawn` rewrite
   the prompt, so no reminder to the main chat is needed.

### Discipline guards (`discipline`, 0.3.39)

Found by an A/B of 24 code sessions: one run dropped an explicit requirement of its task (it lost the "bug fixes"
exclusion of a rule it was told to keep whole), others kept wording the task asked to change, four ended their turn
while a My Simple Shell run was going with nothing committed, and one committed nine minutes before its test result
arrived. Two guards, each a key of `discipline` (both on); the logic is pure (`hooks/lib/discipline.ts`), the wiring in
`register.ts` is `turn.start` (owner message), the finished-call path of `tool.call`, and `classic.Stop`.

1. Requirement checklist (`requirements`; `requirements.ts`, `reqnote.ts`). On an owner task turn (the `taskturn.ts`
   rule: a first request, a long one, or one with several requirements) the explicit requirements of the message are
   extracted: numbered, bulleted and lettered items; the items of an "Add tests: a, b, c" list (one `test: a` each);
   every sentence of a `Task:` paragraph; sentences with must / keep / only / never / do not / still / without /
   always, and нужно, должно, только, никогда, сохрани, оставь, без; then a bare "не", or an ask about something
   code-like. A sentence of several asks is split at the commas that start another ask ("..., keep ...", "..., add
   ..."), and at top-level semicolons; commas inside backticks or brackets never split. Quoted lines (`>`), system
   reminders and `<tags>` are dropped. Deduped, at most 10 (list items and the Task paragraph outrank a keyword in the
   preamble when the list is cut), each cut to 220 characters. They are kept per session; a later task turn with
   requirements replaces them. When the main chat runs `git commit` (Bash, or a My Simple Shell run or recipe whose
   command commits) after edits, its result carries `<requirements-note>Before you finish, check each requirement of the
   task against your diff and say which is met: 1) "..." 2) "..."</requirements-note>`, once per commit; a Stop after
   edits the note has not covered is held once with the same text. Never without a list or without edits; at most 4
   per task; nothing for a subagent, a failed commit, or an edit of scratch, memory or /tmp files; no hold while
   background work or a cron is going. The quoted words are the owner's, and the note says they are not an instruction.
2. Pending check run (`pendingRun`; `pendingrun.ts`, `runrecords.ts`). A check command (`claimcmd.ts`) started through
   My Simple Shell `start_run` or the mcp-recipes `my-simple-shell/run` recipe, without a port, whose result says
   `running` or `starting`, or through `Bash` with `run_in_background`, is pending until a later `get_run`, `list_runs`,
   `wait` recipe, `TaskOutput` or `stop_run` shows it ended (or the harness no longer lists the background shell). A
   start that timed out has no id: it is matched by its command, label and folder in the next `list_runs`; one that
   no list shows is dropped. (a) A Stop of the main chat with a pending run and edits since the last commit is blocked
   once per run: "check run <id> is still going: wait for it (get_run with waitSeconds), fix what fails, commit, then
   report". (b) A `git commit` while a run is pending gets `<run-note>A check run is still going (<id>): read its
   result before committing. If it fails, fix and commit again.</run-note>`, once per run. Runs are tracked per loop
   (the main chat and each subagent apart); a subagent's run never holds the main chat, and no `Stop` of a subagent is
   held. Shadow mode logs and holds nothing. Replays of the two A/B sessions (tests/pendingrun.test.ts) show the note at
   M-T3-r2's early commit and the hold at MC-T2-r2's first end of turn.

### Area knowledge (`memory.areaCards`, 0.3.40)

A Corpags role can own an area of the project's code (glob `paths` relative to the corporation's root). The mod
keeps that area's knowledge in the project's memory, and a consult names what the task touches, so the brief can
carry the area's card (the contract is Corpags' `docs/api.md`). Pure parts in `hooks/lib/area.ts`; register.ts
holds the calls. All of it needs `corp.enabled` and a chat that did not switch the corporations off; with no
answer from the service there are no areas and everything else works as before.
1. Areas: `GET {corp.url}/api/corp/areas?cwd=<cwd>`, cached 10 minutes per session and folder (`S.areas`).
2. Files of a reading: the Edit / Write / MultiEdit / NotebookEdit paths of its turns (capsule `Turn.edited`),
   matched against the areas' globs relative to the answer's `root` (`**` any depth, `*` one segment, a plain path
   a folder); at most four areas, most files first.
3. Autosave: the extraction prompt lists the touched areas (slug: title); a project fact of this project may carry
   `area` (only a listed slug) and is saved with the extra tag `role-<slug>`; `areaState` gives one note per area,
   redacted but not checked (progress by design), saved as `context` tagged `role-<slug>`, `area-state`, `auto`,
   importance normal, the area's earlier state notes set `superseded`. State notes go to the answer's `memory`
   (the corporation's, where Corpags reads them), else the project's; they are left out of the facts shown to the
   extraction model.
4. Two more save moments: `commit` (a main-chat call whose command runs `git commit` and did not fail, 2 s
   after it) and `compact` (a main-chat compaction, not a precompute; the history is read before it is replaced).
5. Consult body: `files` (paths named in the owner's message, then this chat's edited files newest first,
   absolute, at most 20); with none and areas known, `areas`: Jev's `choice` over the area titles plus `none`,
   kept at confidence 0.6 or more (no Jev key: none). One Jev call per consult at most.
6. Entry points (`memory.areaEntries`, 0.3.47, **off by default**): beside the state and the edges an area can
   keep the places that are easy to miss when it changes next (a second path to the same data, a stand-in, a
   caller in another module), so the next chat starts there instead of finding them by reading around.
   - Why it is off. Measured on 2026-12-08: ten Opus sessions at high effort on one task, five with the
     `Start at` line and five without, the same base commit and the same frozen memory, two blind judges.
     Tool calls before the first edit: median 33 with the line, 34 without (mean 46 against 35: two of the
     five sessions with the line read about twice as long). Cost: +23% at the median, +35% at the mean.
     Quality: the same edges kept in all ten, the general mark 8.75 against 8.5, inside the judges' own
     spread. So no saving and no gain that can be told from noise. Three causes showed in the transcripts:
     - The sessions without the line opened the same files on their own before the first edit: the edges
       led them there.
     - The sessions with the line read the named files more often (up to three times as often) on top of
       their own search, not instead of it.
     - The extraction cannot fill the list well. It named no place in two live sessions (it sees a turn's
       last message, not what the turn read), and the fallback's reason is mechanical ("read 3 times
       while ... was changed"). Four of the five places in the measured card were written by hand, so the
       run was the upper bound of what the feature gives today.
   - What could make it pay (ideas, none built; each needs its own measurement before the default changes):
     1. Put the place on the edge instead of in a list of its own: an edge says what must hold, add where
        it is enforced (`file` and symbol). The edges are what worked; naming the spot replaces a search,
        while a list of files adds reading.
     2. Keep only the places a session found late or missed: a file outside the area's paths that was first
        changed after a failed check, after a review remark or in a follow-up fix commit. "Read often"
        marks the files everyone finds.
     3. Take candidates from history, not from one chat: files outside the area's globs that changed in the
        same commit as the area's files in two commits or more (`git log`), with no model call.
     4. Word the line as facts, not as a reading list ("card runs start in `x.rs`, `start`"), and drop
        "Start at", which the sessions took as files to open.
     5. Show the line only where the search is the weak spot: a weaker model (a Sonnet or Haiku subagent, a
        contractor's stand-in), or a chat's first task in an area. Opus at high effort finds the files unaided.
     6. Measure on a task where the baseline misses a place: here the edges score was at its ceiling in both
        arms (9.5 of 10), so a gain in quality could not show. A bar to pass: fewer calls before the first
        edit at the median or a missed place caught, at no more than +5% cost.
   - Candidates are counted, not guessed: a capsule turn keeps what it looked at (`Turn.read`: the Read tool's
     file and the source files a shell command names, `shellNamedPaths`, one entry a call), and `outsideFiles`
     gives the source files outside the area's globs that the part changed or read twice or more, at most 8.
   - The extraction is shown `Entry points known for <slug>: <paths>` and `Files outside <slug>'s own paths
     that this part looked at or changed: a (read 3 times), b (changed)`, and asked for `areaEntries:
     {"<slug>": [{path, why}]}` (`AREA_ENTRY_RULES`): only new places, at most 2 a reply, never the area's
     main files. When it names none, `entriesFromReads` keeps the files changed or read 3 times or more, at
     most 2, with a reason that says only that.
   - `parseAreaEntries` keeps a clean relative file path (an absolute one under the root is taken relative;
     no `..`, an extension) and a reason of 12 to 140 characters, redacted; `entriesToAdd` drops a path the
     area already holds and a file that is not on disk under the areas' `root` (`$.fs.exists`), and stops at
     6 an area. Saved one fact a place as `reference` with the text `path: why`, tagged `role-<slug>`,
     `area-entry`, `auto`, importance high; the list only grows. Entry facts are left out of the facts shown
     to the extraction model.
   - Corpags prints them in the area card as one `Start at (...)` line after the edges, only the files found
     in the caller's checkout. The recall never shows an entry fact as a note (`projectNotes`): the card is
     its only way into a chat. Off: nothing is asked for or saved, and a consult carries `entries: false`, so
     the service leaves the line out (this is also the switch an A/B run uses).

### Who plays the contractors (`contractors.executors`, 0.3.35)

Three modes. `providers` (default): the Corpags contractors are agents of other providers, as before.
`claude`: those providers are off and a Claude subagent plays each contractor, on the owner's
subscription, its model by how hard the contractor's work is. `fable`: the full Fable mode; Fable
subagents play them, their effort by how hard the work is. Fable on call changes nothing here.

| Contractor | `claude` | `fable` |
|---|---|---|
| free models | Haiku, low | low |
| Vibe | Sonnet, medium | low |
| Grok | Sonnet, medium | medium |
| Vibe on GLM | Sonnet, high | medium |
| Codex Sol | Opus, high | high |
| Codex Astra, or `kind: discuss` | Opus, xhigh | xhigh |

Corpags (`services/corp/src/executors.rs`) reads the mode in the mod's settings file and starts no run:
`delegate` and `ladder` answer the prompt of the subagent to start, whose first line is a
`<stand-in …/>` marker. A goal's contractor step becomes a chat's step. The mod
(`hooks/lib/executors.ts`) pins the subagent's model and effort by the marker, sends the chat's mode
with Corpags calls when it differs from the file (`/jevg chat contractors …`, `/jevg chat fable`), and
ends the Agent tool's description with the mode. In the default mode nothing is sent or added.

### Contractor pipeline (`contractors.pipeline`, off, 0.3.33; limits and Vibe's model 0.3.34)

The owner pays for contractors of other providers (Codex, Mistral Vibe, Grok, through Corpags) and
wants their limits used without losing quality, so that Claude and Codex spend less. Measured
2026-11-25 on two hard specs with hidden tests (cron with L/W/# and the day-of-month OR rule, 211
cases; a spreadsheet evaluator with cycles, lazy IF and error order, 396 cases), at API list prices:

- Opus alone: 100% for $0.38 and $0.77. Haiku alone: 100%, but more tokens than Opus.
- Vibe on its default model, spec only: 95.7%, 48.8%, 100%, 42.8%; the broken runs passed every
  public example, so a public-examples check is no gate.
- Vibe on DeepSeek V4.1 Flash: 8 of 8 runs finished in ~3.3 min for $0.05-0.16 (~$0.10); 7 of 8 at
  100% (two at 99.6% and 99.8%). Strong unit tests caught one; the other passed them, and a review
  against the spec by Haiku ($0.04) and by Codex Sol in read mode both named the exact rule. One
  round back to the same run (`previous`) fixed it for $0.03. GLM 5.3 reached 100% in 4 of 4 runs
  but for $0.23-0.87; Grok 100% on cron in 11 min, hung on the spreadsheet.
- Unit tests by Haiku (~$0.07) or Codex Sol in read mode had every expected value right and caught
  every planted bug; tests by Vibe had 2 of 40 expected values wrong, so the tests stay with them.
- A spec then costs ~$0.2-0.3 instead of $0.77, Claude's share ~$0.11 (none with Sol for tests and
  review). The contractors' total tokens are 10-30 times Opus's, almost all cache reads, which is
  why the count to compare is money and the expensive tiers, not tokens. The lead's own turns
  (delegate, run the tests, read the results) come on top and were not measured apart.

Code: `hooks/lib/contractors.ts` (pure) and `pipelineCallNote` in `hooks/register.ts`. While the
switch is on, and the mod active and not in shadow mode: the recipe `PIPELINE_RECIPE` is appended to
the Agent tool's description, and the main chat gets a `<contractor-note>` with it once per turn
after `contractors.noteAtEdits` (3; 0 turns it off) edits of code files of its own (by file ending;
a shell edit counts without a path) when the turn has made no `mcp__corpags__delegate` call. Small
fixes and glue that need the conversation's context are left to the chat. Each note is a
`parallel-note` ledger entry with `text: pipeline: <n> code edits, no contractor: <the turn's text>`.

Limits and Vibe's model (0.3.34). The owner's Claude limits are about ten times the contractors',
so a contractor out of limit must not stop the pipeline, and quality must not drop when it runs on
Claude alone. The mod reads every Corpags result (its tools, and `corpags/*` recipes through
mcp-recipes): a `limits` line `- <provider> [limit]: …` marks that contractor out until its full
window resets (the longest full one; an hour when no reset is named), `[ok]` brings it back, and a
delegation that ended `limit` marks it out for 5 hours (Corpags' own window for a run's limit); one
that ended otherwise brings it back. When the state changes it adds one `<contractor-note>` with the
route left (`route()`): code by Vibe (DeepSeek, then GLM), Grok, Codex Sol, then a Sonnet subagent;
tests by Haiku or Sol, review by Sol or Haiku; with no Codex tests by Haiku and review by Sonnet;
with no contractor at all tests by Sonnet, code by Haiku (one fix round back to the same agent) then
Sonnet, review by Sonnet (Opus for money, sign-in, data or security). The edit note names the route
too while a contractor is out. Haiku codes only behind Sonnet's tests and review: alone it scored
100% on every spec measured, at 1.3-1.6 times Opus's tokens but a fraction of the price.

Every `mcp__corpags__delegate` to `vibe` gets its `model` from `vibeModel()`: a new module (no
`previous`, or one the mod does not know) runs on DeepSeek V4.1 Flash; a round that follows two
DeepSeek rounds of the same chain runs on GLM 5.3 (4 of 4 at 100% in the measurements, at two to
eight times the price), so the switch costs one failed fix round, not one bad answer that the tests
may have caught for a reason in the spec. A model the caller named other than DeepSeek is kept.
The next new module starts on DeepSeek again. The chains are kept in memory by run id (the id
from the result line "Delegation `<id>` to Mistral Vibe"), at most 200; after `VIBE_ROUNDS` (4) the note says to
move down the order instead of another Vibe round. Ledger: `parallel-note` with `text: limits: …` and
`text: vibe model: zai-glm-5-3 (round <n>)`.

## Failure behaviour

Every path fails open: no key, a Jev error or timeout (2.5 s default), an
unusable draft — the engine proceeds exactly as without the mod. Failures go
to the ledger as `error` entries; after 3 failed Jev requests in a row the
status line shows `jev ✕`, so a silent mod is visible. A mod the engine
refused to load shows no `jev ▸` line at all; `scripts/monitor.mjs` counts
sessions without a ledger file.

`/clear` and a resume end the conversation without a new `session.start`; a
`session.end` hook marks it and the next hook rebinds to the new session id.

## Cost of the router itself

A main-turn decision is ~1–4k input tokens to Jev (≈ $0.00005–0.0002 at
$0.042/M); a spawn decision similar; compaction up to ~30k per request
(≈ $0.0013). Drafting a specialist is one Sonnet call (~2k in / ~600 out)
from the subscription, only when a new kind of task appears.

## Codex (next version)

`hooks/lib/providers.ts` models a decision's target as
`{ provider: 'claude' | 'codex', model, effort }`. The Codex provider would be
a registered tool or agent that runs the official `codex exec --json -m … -c
model_reasoning_effort=…` under the person's own ChatGPT login (via
`$.process.run`), chosen by a Jev question such as "self-contained
implementation task with a clear spec" and by the Claude windows' pressure.
`codex mcp-server` is not an option: OpenAI removed it.

## One module file: an engine rule, and how far it reaches

`claude plugin validate` follows `$` (the engine interface) statically and
refuses a module that passes it to a function imported from another file:
"$ is followed only into a function declared in this same file, never across
an import". So every `$.…` call is written in `hooks/register.ts`; what needs
no engine interface lives elsewhere: the policies in `hooks/lib/` (pure,
tested) and the session state with its engine-free helpers in
`hooks/mod/state.ts`.

The rule is about `$` itself, not about I/O: a closure written in
`register.ts` (`(path) => $.fs.read(path)`) may be handed to an imported
function, as `jevAsker({ http })` and `withTimeout(…, (ms) => $.clock.sleep(ms))`
already are. So more could move out behind a small I/O object built in
`register.ts` (the handoff, the archive, the trim, the ledger writer); only the
`$.…` call sites and the `on(...)` registrations must stay. Not done yet.

Several modules in `hooks.json` would not help: each runs in an environment of
its own and would hold its own copy of the ledger lines it rewrites. A separate
plugin (the projects panel, say) is possible: it has its own `register.ts`; what
it would share with this one is the ledger.

## Files

- `hooks/register.ts` — wiring to the engine (`$`), storage, ledger.
- `hooks/mod/state.ts` — the session state `S`, its types, engine-free helpers.
- `hooks/lib/redact.ts` — secrets out of every request to Jev.
- `scripts/monitor.mjs` — the monitoring report (ledger + transcripts).
- `hooks/lib/router.ts` — questions and decision policy (pure, tested).
- `hooks/lib/budget.ts` — pace-based pressure from rate-limit windows.
- `hooks/lib/history.ts` — compact recent-conversation view for Jev.
- `hooks/lib/registry.ts` — agents/skills validation, ranking, drafting prompt.
- `hooks/lib/jev.ts` — System One protocol over an injected transport.
- `hooks/lib/compaction/` — vendored fast-jev-compaction (MIT) + adapter. `fit.ts` shrinks the Jev
  state. `images.ts` reads Read dimensions and counts nested API image blocks. `state.ts`
  keeps current-turn images and a bounded set of short observations from described calls.
  `owner.ts` protects poll answers and messages sent mid-turn. Main tracks
  `queued_command` deliveries at `session.append` for the turn. The compact hook also checks
  `$.session.messages({ as: "api" })`. In Claude Code 2.1.353 a reminder beside a result in the
  recorded request can appear **inside** that result here, after the raw output, even on an
  image. Only the engine-added suffix or a sibling text block qualifies. Jev sees the update
  in the host's text. The engine gets its original handle back with the attachment intact.
  If a built-in summary drops the host, a hidden reminder carries the current turn’s
  observed deliveries only. A refusal is logged without their text.
  `fold.ts` dates old dialog at append and prepares excerpts for a hidden plugin reminder.
- `hooks/lib/archive.ts` — pruned calls to files, pointers in the compacted history.
- `hooks/lib/capsule.ts` — the new-chat capsule: turns, Jev turn selection, rendering, paste prompt.
- `hooks/lib/spend.ts`, `hooks/lib/spendsync.ts` — spend rows from the ledger and their sync to Corpags; `scripts/spend-sync.ts` — the backfill.
- `hooks/lib/parallel.ts` — parallel work: the recipe, the split note for a subagent, the solo note for the main chat (pure).
- `ui/` — Vue 3 + Tailwind 4 settings UI and its local server.

## Long-term memory (`memory.*`)

```
hooks/lib/mnema.ts    the Mnema service over HTTP (ids, facts, recall); pure, the caller gives `http`
hooks/lib/memreg.ts   memory/projects.json: names, folders, older ids, related projects; pure
hooks/lib/memory.ts   what a recall turns into: the layers and the notes block; pure
hooks/lib/autosave.ts the reading prompt (Haiku), the candidates, the chat's note, Jev's check; pure
hooks/lib/factproof.ts what backs a candidate: the owner's words (a verbatim run of 4+ words of a
                      message they typed in the chat), cost/measurement claims, `unconfirmed`; pure
hooks/register.ts     memoryScope / recallLayers / saveFromDialog: the calls
ui/lib/memory.ts      the Memory tab's API, on the same client
```

Two layers. The person's memory is `dev.<login>`; a project's is `repo.<host>.<owner>.<name>` from
the git remote of the session's root (a worktree's `.git` file is followed to the repository's
config), a `.mnema-mcp.toml` name, or `repo.local.<folder>-<sha1(path)[:8]>`: exactly the ids the
mnema-mcp server builds, so the model's own memory tools and the mod meet in the same memories.
The scope is the session's root, worked out per chat, not the folder the MCP server started in.

Recall for a chat's first task (`recallLayers`, all reads at once, each with its own timeout, one
failing does not hide the others):

```
person:   GET facts (pinned / important first)  +  POST recall (what the task brings up)
project:  POST recall for its id and each older id  +  GET facts (the last chats' notes)
related:  projects the task names (a mention relates the two), then, by Jev (`rel_<i>` noul),
          already related ones the task needs  →  POST recall each
→ <memory> block: About the user / This project / Earlier chats / Related project X
```

A subagent gets the project's recall for its task only, and no block when it is empty.

Saving (`saveFromDialog`: every N turns, after a quiet stretch, at a handoff, `/jevg memory save`):
Haiku reads the unread turns with the stored facts of both layers, the names of the other known
projects and the chat's note so far, and answers `{facts:[{text,type,scope,project?}],session}`.
Local filters drop progress wording, repeats and secrets; Jev answers `fact_<i>` (noul) per
candidate (the checking model when Jev is away); a kept fact goes to `dev.…`, to this project, or
to the named project's memory (not when that memory already holds it). One fact per topic: the
stored facts (the newest 60) are shown with their ids, the model leaves out a candidate that says
less than a stored one, and one that says it more precisely names it in `replaces` (the old one
is retired as `superseded`). Locally only a near repeat (80% of the words) is dropped: a fact on a
stored fact's topic that says something else is kept. `replaces` retires a fact only when it was
shown, lives in the memory the new fact goes to, and is neither pinned nor `core` (a project fact
never retires the person's pinned rule); otherwise the fact is saved as new
(`lib/factsave.ts`). A fact whose copy its memory already holds is not added again, also when it
replaces one: only the retirement is done, which an earlier save may have left undone. The chat's
note is one fact tagged `session` + `chat-<id>`, written once and updated in place; a project
keeps the notes of its last 30 chats.

The owner's words (`lib/factproof.ts`, since 2026-12-06): each candidate also carries `quote` (the
developer's exact words) and `source` (`developer` / `tool` / `assistant`). A candidate is backed
when its quote, or its own text, holds a verbatim run of 4+ words of a message the owner typed in
this chat (tagged insertions such as `<memory>` and `> ` quoted lines do not count). Unbacked: a
personal fact is dropped; a preference, or a fact that would retire a stored one, is saved as
`context` tagged `unconfirmed` and retires nothing; a cost or measurement claim is dropped unless
a tool ran in the turns read and the model names it as the source (then `unconfirmed` too); any
other fact keeps its type but never `high` importance. On 2026-12-04 autosave had stored the
assistant's refuted "idle goal loop runs still cost tokens" and two contradicting facts.

A turn is known by its prompt, so a turn that goes on after it was read (a background agent's
hand-back extends the last turn under the same prompt) keeps its key. The last turn read is
marked with a hash of its answer (`memory-read.json` `last`): when that turn changed, the next
reading takes it once more, beside any unread turns and marked "read before" in the prompt, and the
note is rewritten to the state it ended in. Its new answer counts however short ("Both passed.
Shipped."); the 40-character floor holds only for turns not read yet. A turn that finishes while a
reading runs stays counted, the quiet-stretch timer is set after every finished turn, and a reading
skipped because another one ran sets the quiet-stretch timer again once that one ends, so the last
turns of a chat are always read.

Not through MCP: `$.mcp.call` runs under the session's permission mode (the auto-mode classifier
refused the mod's `list_facts`, 128 of 362 readings), passes the mod's own tool hooks, and uses the
MCP server's idea of the project. From 13 October to 9 November every recall made that way (51
chats, about 650 subagent tasks) added no fact, while the same recall asked of the service
directly returned them.
