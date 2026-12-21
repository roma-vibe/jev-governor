# jev-governor data directory

Everything the mod and the settings UI share lives in one directory:
`~/.claude/jev-governor/` (override with the `JEV_GOVERNOR_HOME` environment
variable, or `--data` for the UI server). The TypeScript source of truth for
every shape is `hooks/lib/types.ts`; validation is `hooks/lib/config.ts`
(`resolveConfig`) and `hooks/lib/registry.ts` (`sanitizeAgent`,
`sanitizeSkill`).

```
config.json                 GovernorConfig — written with defaults on first run
openrouter.key              default key file (config.jev.keyFile); env OPENROUTER_API_KEY wins
agents/<name>.json          AgentRecord, one file per specialist subagent (uses, lastUsedAt;
                            retiredAt when an older mod's size cap turned it off;
                            mergedInto when it was folded into a near-copy, enabled false)
skills/<name>.json          SkillRecord, one file per skill (mergedInto likewise)
drafts/<id>.json            DraftRecord: the UI asks, an open Claude Code session drafts
merge.json                  MergeRequest: the UI asks, an open session folds near-copy agents
merge-auto.json             the last background fold (agents.autoMergeHours)
projects/<id>.json          ProjectRecord: a project page's commands (written by the UI server)
describe/<id>.json          DescribeRequest: command descriptions an open session writes
outputs/<session>/<id>.txt  full tool outputs that were trimmed (7 days / 200 MB)
outputs/<session>/pruned/<tool_use_id>.txt   calls a compaction pruned: input + full output (same caps)
outputs/<session>/folded/<hash>-<chars>.md   old dialog messages a compaction folded: full text
outputs/<session>/memory-read.json   turns already read for facts (memory.autoSave), so a resumed chat does not read them again
memory/projects.json                 the projects the memory knows: memory id, name, folders, older ids (aliases), related projects
outputs/<session>/pruned/index.md            one line per pruned call of the chat, newest last (file names relative to it)
outputs/<session>/pruned/index-<agentId>.md  the same for one subagent
handoffs/<id>.md            a capsule for a new chat (/jevg getctx, /jevg fresh); kept handoff.keepDays (30)
handoffs/<id>.json          its record: id, cwd, session, title, focus, tokens, sourceTokens, turns, brief, jev, path, attached[]
ledger/<YYYY-MM-DD>/<session>.jsonl   LedgerEntry per line, written by the mod only (`v`: mod version, since 0.3.2)
spend-sync.json             the spend sync's cursor (corp.spend, 0.3.30): ledger files sent, transcript folders found
ui.pid                      pid of a detached UI server
```

## Who writes what

| File | Mod | UI |
|---|---|---|
| `config.json` | first run (defaults), `/jevg on|off` | Settings page |
| `agents/*`, `skills/*` | auto-created specialists | create, edit, delete |
| `drafts/*` | `pending` → `working` → `done`/`error` | creates `pending`, accepts or deletes |
| `merge.json` | `pending` → `working` → `done`/`error` | creates `pending`, reads the result |
| `projects/*` | — | scans, merges learned commands, edits |
| `describe/*` | `pending` → `working` → `done`/`error` | creates, merges `done` into `projects/`, deletes |
| `ledger/**` | append | read only |
| `spend-sync.json` | after a spend sync | — |

The mod re-reads `config.json` at the start of every turn (by mtime) and
re-reads the registry before every subagent spawn (by directory mtimes), so UI
edits take effect without a restart.

## Names

Agent and skill names match `^[a-z][a-z0-9-]{1,39}$` and are the file names.
An agent is registered in Claude Code as `jev-governor:<name>`.

## Agents and skills

An agent's system prompt is its `prompt` followed by each of its `skills`
as `## Skill: <name>\n<body>` sections (`composePrompt`). Skills are shared:
one skill can serve several agents. Limits: description 200 chars, prompt
1500, skill body 2000, 4 skills per agent.

`tier`/`effort` set to anything but `auto` pin that agent's model tier
(`standard` = Sonnet 5.6, `strong` = Opus 5.6) or effort; otherwise Jev
decides per task.

## Drafts

1. UI writes `drafts/<id>.json` with `status: "pending"` and
   `request.description`.
2. Any Claude Code session running the mod picks it up within ~8 s, sets
   `working`, drafts with `$.model.complete` (Sonnet 5.6, low effort) and
   writes `done` with `result: { agent, skills }`, or `error`.
3. The UI shows the result for review; accepting saves `agents/` and
   `skills/` files and deletes the draft. When an existing agent already
   covers the description, the draft ends in `error` naming it.

## Merging near-copies

Parallel spawns of one task used to draft near-copies (`judge-packet-v2-grader`
and `-grader-2`), and Jev's vote then split between them. Now:

- A spawn's draft sees every enabled specialist and may answer `{"reuse": name}`;
  a draft under an existing name is that specialist, never a `-2` copy, and a
  "new" skill under an existing skill's name is that skill.
- Jev's pick counts when the likeliest specialist reaches `agents.matchAt`, or
  the specialists together do (near-copies split the vote) and `none` is not the pick.
- The registry has no size cap and nothing is turned off for being idle: a
  specialist drafted once stays available however rarely its kind of task comes.
- `/jevg agents merge`, or the "Merge near-copies" button (`merge.json`), folds
  them on demand with the draft model. The kept specialist takes the group's
  skills, tools, runs and last run, and may get a wider description; the others
  get `enabled: false` and `mergedInto`, and a spawn that names them gets the
  kept one. Nothing is deleted; manual agents and skills are never folded away.
  Turning a merged agent back on in the UI clears `mergedInto`.
- The same fold runs in the background at most every `agents.autoMergeHours`
  (24; 0 is off), and only when a specialist was drafted since the last pass.
  One open session does it: it claims `merge-auto.json` (`at`, `worker`,
  `status`, `result`/`error`); the folds are in the ledger as `agent-created`
  with `change: "merged"`.

## Checkpoint and owner rules (0.3.37, tuned in the next version)

- `checkpoint`: `enabled` (true), `afterMinutes` (60: the first note of a stretch the owner is silent),
  `afterSpawns` (20; 8 in 0.3.37: launches since he wrote), `repeatMinutes` (180: a later note of the same
  stretch, by the clock only; 0 is none), `spawnQuietMinutes` (15: launches within this of his message bring
  no note), `awayHours` (12: after a message that says he is away, the note asks for an interim result and a
  hand-over instead of an answer; 0 is never). Why: a replay of 22 owner sessions (1,444 answers, 377
  launches) gave 82 notes, 41 of them repeats, 9 after "я спать… меня не спрашивай" told the chat to wait for
  him, and about 5 of 9 launch notes right after he asked for agents. With these values: 49 notes, 40 first
  notes, 9 repeats, none within 15 minutes of his message, the 4 after an away message in the away wording.
- `ownerRules`: `enabled` (true), `maxLines` (5), `maxChars` (600), `maxAgeHours` (6), `maxMessages` (8): lines
  only from his last 8 messages and last 6 hours, whichever leaves fewer (0 turns that limit off). Read from a
  message (`hooks/lib/ownerrulesfilter.ts`): pasted, injected and code blocks are cut out; a task
  notification, a `[jev-governor:` text, or more than 1,500 characters of his own words give nothing. A
  sentence is dropped when it ends in "?", is over 140 characters, has no Cyrillic while he writes Russian
  (this message, or most of the session's), or keeps no marker once "не только", "только что", "только
  начал…" and "что/когда … не нужно" are cut out. Replay: 76 lines (36% real constraints) to 32 (72%);
  lines added to subagent prompts 632 (30%, 215 English-only) to 72 (72%, none English-only).

## Ledger entries (`kind`)

- `turn` — main-loop decision at the first request of a turn: `model`,
  `prevModel`, `effort`, `switched`, `pStrong`, `effortScore`, `risky`,
  `continuation`, `pressure`, `reasons`, `jevMs`, `jevCost`.
- `subagent` — spawn decision: `subagentType`, `agent`, `created`, `model`,
  `effort`, `pStrong`, `reasons`, `jevMs`, `jevCost`.
- `usage` — tokens of a finished turn (`scope` main/subagent):
  `usage: { model, input, output, cacheRead, cacheWrite }`, plus `steps` (model
  requests in the turn), `effort` (what the mod sent) and `baseModel` /
  `baseEffort` (what the turn would have run on without the mod) — the inputs
  of the savings report (`hooks/lib/savings.ts`). Since 0.3.4 the tokens are the
  turn's steps summed (`usageFrom: steps`): the figure Claude Code reports at the
  end of a turn starts over at a compaction inside it, so earlier entries of
  long turns (`usageFrom` absent or `turn`) hold only what came after the last
  one. A turn that ran on more than one model (a light subagent moved up) gets
  one entry per model, each with its own `steps`.
- `compact` — Jev compaction: `compaction: { charsBefore, charsAfter, ratio,
  requests, fallback?, reason }` (`reason`: engine / threshold / return / window), `jevCost`, `model`
  (in a subagent: `scope: subagent`, its `agentId` and the model it was routed to).
- `window` — once per session: Claude Code's auto-compaction window
  (`compaction.autoWindowTokens`): `autoWindow: { by: mod | user | none, wanted?, tokens?, source? }`;
  `tokens`/`source` are what the engine measures against (`source: env` when the variable took).
- `agent-created` — a specialist was drafted: `agent`, `reasons` (new skills);
  with `change: "merged"` (`mergedInto`) it was folded instead (`retired`: an older mod's size cap).
- `trim` — a trimmed tool output: `trim: { tool, command, charsBefore, charsAfter, outcome, jevChunks, path }`.
- `output-read` — the model opened a saved full output or a pruned call (`text` names the tool and path;
  `archive`: pruned / folded / trim / tool-results / other, since 0.3.4).
- `compact` also carries `compaction.archived`: pruned calls saved to files,
  and `compaction.folded: { candidates, folded, chars, requests, byKind, keeps }`: old
  dialog messages Jev was asked about, folded, net characters saved after the
  hidden reminder, and counts per kind (answer / paste / agent / monitor / task).
  `keeps` (0.3.4) lists each
  candidate as `kind:keep:chars:turnsAgo`, Jev's probability that it must stay.
- `handoff` — a capsule made in the old chat (`action: create`) or attached in a new one (`attach`): `handoff: { id, tokens, sourceTokens, turns, brief, jev, path }`.
- `hint` — the new-chat suggestion was shown: `newTopic`, `reasons` (context size).
- `turn` also carries `newTopic`: Jev's P(the request starts a new task).
- `command` — a command Claude ran in a project, normalized (`| tail`, `2>&1`, a leading `cd x &&` removed; exploratory, compound and secret-looking commands are never recorded): `cwd`, `command`, `dir?`, `success`.
- `turn` also carries `correction` (Jev's P(the request corrects the previous
  answer)) and `local: true` when it was decided without Jev (a short
  follow-up such as «да», «давай», "go on").
- `usage` also carries `escalated`: effort levels added after failed tool calls
  (counted among the `router.errorWindow` latest tool results since 0.3.4).
  Since 0.3.8 the raise ends after `5 × errorWindow` successful results in a
  row, and under budget pressure it stops at that pressure's effort cap.
- `override` — the person disagreed with the router: a `/model` change
  (`model`, `prevModel`) or a change of the session's own effort (`effort`);
  `reasons` says which.
- `subagent` also carries `light: true` when the task qualified for the light model
  (read-only, not risky, P(strong) below `router.lightBelow`, effort `high` or less; before 0.3.5 `medium`) and
  `lightApplied` (whether it ran there: `router.lightSubagents` `on` or `shadow`).
- `chat` — `/jevg chat on|off`, `/jevg chat fable|fable:<effort>|fable:call|default|auto`, `/jevg idle on|off` or
  `/jevg corp on|off` in a chat (`text`, `reasons` give the state after). The switches themselves live in the
  engine store under `chat:<session>` (`off`, `idle`, `fable`: `{ on, maxEffort?, advisor? }` when the chat made its own
  choice (`fable:call` stores `{ on: false, advisor: true }`, `default` `{ on: false, advisor: false }`, 0.3.29), and `corpOff: true` when Corpags is left out of the chat, 0.3.26).
- `light-up` — a light subagent moved to the standard model after
  `router.lightMaxSteps` steps or failed tool calls (`reasons` says which).
- `fable-nudge` (0.3.29) — Fable on call: a note added after a tool result of the main chat that sends the
  model to the advisor. `scope: main`, `text`: for a check that keeps failing `failure: <check> (<n> fails)`
  (for example `failure: npm run check (3 fails)`), for a turn Jev read as risky or hard the start of the
  request; the turn's note also carries `risky` and `pStrong`. See docs/ARCHITECTURE.md, "Fable on call".
- `parallel-note` (0.3.31) — a note added after a tool result that asks for work to be split into parallel parts.
  `scope: subagent` with `agentId` and `text: split: <n> tool calls` (a subagent past `agents.splitAt`;
  again at three times as many), or `scope: main` with `text: solo: <n> edits, no subagent: <start of the turn's
  request>` (the main chat after `agents.soloEditsAt` file edits of its own in a turn with no Agent call).
  See docs/ARCHITECTURE.md, "Parallel work". With `contractors.pipeline` on (0.3.33) also `scope: main`
  with `text: pipeline: <n> code edits, no contractor: <start of the turn's request>`: the main chat
  after `contractors.noteAtEdits` code edits of its own in a turn with no contractor delegation.
  0.3.34 adds `text: limits: <provider> out|back, …` (a Corpags result changed a contractor's limit
  state) and `text: vibe model: zai-glm-5-3 (round <n>)` (a Vibe round the mod moved to GLM).
  Discipline guards (`discipline`, see docs/ARCHITECTURE.md, "Discipline guards") write `parallel-note` entries too,
  all `scope: main` unless a subagent's commit got the run note (`scope: subagent`, `agentId`):
  `text: requirements: <n> listed from the task` (an owner task turn filled the checklist; no note yet, `applied` absent),
  `text: requirements: checklist of <n> at commit` / `... at the final answer` (the checklist was added to a commit result
  or held a Stop), `text: pending-run: commit while <n> check run(s) pending` (the run note), and
  `text: pending-run: stop held for check run <id>` (a Stop was blocked once for that run). `applied` is false in shadow mode.
- `subagent` entries of the mod's own agents (0.3.29) carry `agent: "fable-advisor"` or `agent: "scout"` and
  `subagentType` `jev-governor:fable-advisor` / `jev-governor:scout`. The advisor's `reasons` start with
  "Fable on call: the advisor" (or "the advisor while Fable on call is off: the strong model"); the scout's with
  "scout: the light model" (`light: true`, `lightApplied: true`) or "scout: model kept, named in the request (<model>)".
  Their `model` and `effort` are set by the mod, not by Jev: no `pStrong`. Every advisor call is one entry; there is no cap.
- `rerun-after-prune` — after a compaction the model ran a pruned command or
  read a pruned file again (`text` names the call). With `output-read` of
  `pruned/` files, the measure of how often pruned content is needed.
- `redacted` — secrets replaced in one request to Jev: `count`, `text` (what
  the request was for: decision, subagent, trim, handoff, compaction).
- `compact` also carries `compaction.restored` (calls put back because Jev
  would have removed more than `compaction.maxPruneRatio`) and
  `compaction.via` (`api` / `command`: how our own compaction was started).
  `compaction.images` holds `before` and `after` counts and estimated tokens
  (`{ count, tokens }`) if images were present. All compaction sizes count
  3.5 character equivalents per image token. Read reports display dimensions,
  falling back to original dimensions. The estimate is pixels divided by 750,
  rounded up, or 1,500 tokens for an image with unknown dimensions. The mod
  counts additional API image blocks without retaining their payloads.
  `compaction.owner` (`{ polls, carried }`, when either is above 0): poll calls
  (AskUserQuestion) kept whole without asking Jev, and messages the owner typed
  mid-turn carried into Jev's view. The engine keeps their original result
  row including its attachments. Main tracks deliveries in memory for the turn
  in case the API read fails. A failed or denied read writes an `error` row
  without the payload. Owner text over 4000 characters keeps its head and tail
  in Jev's view.
- `handoff` also has `action: clear` (the chat cleared by `/jevg fresh`) and
  `handoff.fresh` on a capsule `/jevg fresh` made; `handoff.auto` and
  `handoff.newTopic` when auto fresh made it (0.3.28).
- `trim` also carries `trim.persisted` and `trim.fullChars` when Claude Code
  had already saved a big Bash output to a file and left a 2KB preview: the
  mod trimmed that file instead (`charsBefore` is then the preview). Since
  2026-12-06 an applied trim never has `charsAfter` above `charsBefore`: one that
  would is logged `applied: false`, `skipped: "longer than what it replaced"`.
  `trim.kind: "cap"` with `trim.cut`: a result over `trim.outputCapChars` cut
  to its head and tail (`trim.cut` also on a trim row the cap shortened further).
  `trim.kind: "list"` marks a long listing (ls, du, ps, find…) shortened to
  its first and last rows. `trim.skipped` (with `applied: false`): the output
  qualified, but the trim would have removed under 15%, so it stayed whole.
- `turn` / `subagent` reasons end in `(fallback)` when Jev could not be
  reached and there was no earlier decision: the model stayed, the effort is
  `router.fallbackEffort`. A routing request Jev dropped once is retried (a subagent spawn always, waiting `jev.subagentTimeoutMs`, 8000; with Jev still down, a research-like spawn (`router.fallbackReadOnlyStandard`) goes to the standard model at medium effort); the
  first failure is logged as an `error` ending in `(retrying)`.
- A `subagent` reason `wait note added`: the task got the `<cache-note>`
  (`agents.waitHint`) asking it to keep every wait under 4 minutes.
- `memory` — what the mod did with the long-term memory (the Mnema service, spoken to over HTTP since 0.3.16):
  `memory: { action, for, ok, facts?, personal?, project?, sessions?, related?, relatedProjects?, memory?, offered?, turns?, chars?, ms?, error? }`.
  `action`: `recall` (notes for a prompt: `facts` in all, by layer `personal` / `project` / `sessions` (chats' notes) /
  `related`, with the related projects' names), `extract` (a reading of the dialog: `facts` saved of `offered`, by
  layer; `sessions: 1` when the chat's note was written; `text` holds what was saved), `save` (a failed write, or the
  model's own save call; 0.3.40: `areas` = area state notes written), `start` (the mod started the local service), `refuse` (a model's memory tool refused).
  `for`: `prompt` (first task of a chat), `subagent`, `turns` / `idle` / `manual` / `handoff` / `commit` / `compact` (what set a reading off),
  `model` (the model's own call through MCP). `memory` is the project memory id used. `applied: false` in shadow mode
  (asked, nothing added). A `subagent` entry may carry the same `memory` object.
- `usage` also carries `long` (0.3.5): the part of the turn from steps with a prompt over 100K tokens
  (`input`, `output`, `cacheRead`, `cacheWrite`, `steps`), priced on Haiku 5.5's long rate card.
- Corpags at a later task (0.3.39, `hooks/lib/corpturn.ts`): `memory` entries with `action: "corp"` carry `consulted`
  (the corporations were asked on this turn), `why` (`first`, `new-task`, or `skipped:<reason>`: `off`, `not-owner`,
  `notification`, `subagent`, `light`, `not-task`, `same-task`, `rate`, `cap`), `detail` (what decided it: `pause 5h`,
  `pause unknown`, `topic 0.08`, `overlap 0.6`), `given` (fact ids sent as `shownFactIds`: already in the chat), `dropped`
  (owner rules cut from the brief because the chat has them), `files` / `areas` (0.3.40: how many the consult named) and `chars` (the block injected, 0 when skipped). A consult
  has `applied`/`ok` as before (a failed one: `ok: false`, `error`, nothing injected); a skip has `applied: false`,
  `ok: true`, no `requestId`. From the first task on, each owner prompt gets one such row. Kept in the store as
  `corp-state:<session>`: `{ given, consults, lastAt, lastTask, ownerAt, warned? }` (ids, count, time of the last consult, its task
  text cut to 1,500 chars, when the owner last wrote), so a resumed chat does not repeat what it has.
- From 0.3.48 an attempted consult also records `memory.status` (e.g. `brief`, `packet`,
  `unknown`, or `unavailable` for no usable response) and `memory.degraded`
  (a filtered reason or the empty string). `warned` marks a warning already shown this session.
- Corpags requests (0.3.32, `hooks/lib/request.ts`): the consult's `memory` entry (`action: "corp"`, `ok`)
  carries `requestId`, and `usage`, `turn`, `subagent` and `mod-call` entries carry `req`, the request
  they belong to. A session's current request is its last consult's: the mod's own at the chat's first
  task (a failed one leaves none) or, at any later task, the request named in the result of the main
  chat's own Corpags `consult` tool call (`mcp__corpags__consult`; a subagent's or an errored call
  changes nothing). That tool returns only text: the id is read from its heading, ``# Brief from <corp>
  (request `<id>`)`` or ``# Corpags work packet (request `<id>`)``, else from a JSON `requestId`. Kept in the store as `corp-request:<session>`, so a resumed chat goes on with the
  latest. A subagent's entries
  carry the request current when it was spawned (remembered per agent id, the last 500, not cleared by
  `/clear`), so a subagent spawned under request A whose usage arrives after request B's consult still
  counts for A. No current request, no `req`. Only the service's shape, a lowercase UUID, is kept, stamped or sent.
- `error` — `error` text (Jev timeouts, drafting failures …).

## Projects

The UI lists projects from Claude Code's own session history
(`~/.claude/projects/*/*.jsonl`, the `cwd` of the newest session). A project
page's commands come from the project's files (package.json scripts, Makefile
targets, Cargo crates, justfile, pyproject, compose, `.claude/launch.json`,
shell blocks in README / AGENTS / CLAUDE docs) and from `command` ledger
entries with at least `projects.minSuccesses` successful runs. Project folders
are only read. Descriptions are written in `projects.descriptionLanguage` by
an open Claude Code session with the mod (Sonnet, low effort), only for
commands that lack one; a description the person edits is never replaced.
"Run" opens Terminal.app with `cd <dir> && <stored command>`.

## Savings

`computeSavings` (hooks/lib/savings.ts) turns the ledger into API-equivalent
dollars. Since 0.3.12 the model and effort a turn ran on are taken as given:
the person could have chosen them, so the choice is neither a saving nor a
cost, and every amount is priced on the model that actually ran. `routing`
lists the models and efforts with their turns and cost, for orientation only.

Saved, exact: trimmed and compacted tokens × the later requests that would
have re-read them (minus a size-triggered compaction's re-write); a compaction
Claude Code started at the mod's window (`window`, mid-turn or in a subagent)
is priced like a threshold one in its own loop. Tools behind ToolSearch
(`tools` entries: definitions removed from the prefix, `chars`) × the later
requests of that chat until the next set. Saved, estimated: Claude Code
compactions answered by Jev (the summary call avoided).

Spent: Jev's own cost and the mod's own model calls (`call` entries: purpose,
model, usage — drafts, merges, autosave and its check, command descriptions,
handoff briefs). Spending is counted in any mode; shadow-mode sessions are not
part of the savings or `actual`. `withoutMod` = `actual` + saved. `totals.cost`
splits the managed turns' cost into input, output, cache reads and cache writes.

## Spend sync (`corp.spend`, 0.3.30)

The ledger's spend goes to Corpags' spend page, one row per ledger file (`<day>/<session>`):
`POST <corp.url>/api/corp/spend` with `{ "items": [SpendRow, …] }`, JSON, at most 200 rows a batch,
15 s per batch. The service upserts by (session, day), so a row sent again replaces the stored one.
Only numbers and labels leave the machine: the session id, the day, the project's folder name and
path, first and last entry time, the mod version, counts and dollar sums; no prompt or answer text.

- When: `corp.enabled` and `corp.spend`, at the process's start (not waited for) and at the end of a
  main turn, at most once in 10 minutes per process, one run at a time. Not gated on the mod being on
  in the chat, on shadow mode or on `/jevg corp off`: the page compares those chats too.
- Cursor, `spend-sync.json`: `{ "v": 1, "files": { "<day>/<session>": mtimeMs }, "cwds": { "<session>": cwd } }`.
  Only a ledger file whose mtime differs is read (by 2 MiB ranges); a file enters `files` once its
  batch got a 2xx, or at once when it has nothing to send (no `usage`, `turn` or `mod-call`). The first
  failed batch stops the run; the next run sends the rest. A failure is one `error` ledger line per
  process (`spend sync: …`). A batch the service refuses as invalid (HTTP 400 with
  `{"error":{"code":"bad_request","message":…}}`, Corpags' validation error, 0.3.32) is sent again row by row; a row refused on its own is passed over for good
  (its file enters the cursor) and said in an `error` line (`spend sync: N row(s) refused as invalid,
  passed over: …`), counted as it is passed over even when a later row's post fails. Network errors,
  5xx and any other status or body never move the cursor. A stored batch's answer
  (`{ok, stored, droppedSlices, dropped}`) with `droppedSlices` > 0 (request slices Corpags dropped and
  the row kept) gives an `error` line `spend sync: N request slice(s) dropped by Corpags: <first 3 reasons>`.
- Row (`hooks/lib/spend.ts`), every cost at list prices with `usageCost`: `mainUsd` (main `usage`,
  1-hour cache writes), `subUsd` (subagent `usage`, 5-minute writes), `packetUsd` (the part of it whose
  `agent` matches `/packet/i`), `modUsd` (`mod-call`, a handoff on 1-hour writes), `tokensIn`,
  `tokensOut`, `cacheRead`, `cacheWrite` (all `usage`), `turns` (main `turn`), `subagents`, `briefs` and
  `briefChars` (`memory` with `action: "corp"`, `ok`), `briefTaxUsd` (an upper-bound estimate: the
  briefs' tokens so far, chars / 3.5, re-read by every later main request × its `steps` at the cache
  read price, plus one 1-hour write per brief), `scheduled` (a main turn with `origin:
  "scheduled-trigger"`), `loop` (such a turn whose text names `corpags-loop`), `corpOff` (a `chat` line
  with the reason `corpags off`), `firstAt` / `lastAt` (ms), `modVersion` (the last entry's `v`).
- `requests` (0.3.32, `hooks/lib/spendreq.ts`), on every row, the service's contract (optional there; a
  row sent again replaces its slices): `[{ requestId, firstAt, lastAt, turns, subagents, mainUsd,
  subUsd, packetUsd, modUsd, activeMs }]`, one per request named in the file (an entry's `req`, or a consult's
  `memory.requestId`, which opens the slice and sets its `firstAt`), in the order the requests began.
  Each entry is priced once and the same figure goes to the row and to its slice, so the slices never
  sum above the row; an entry without `req` is in no slice. A file written before 0.3.32 sends `[]`
  and the same totals. `activeMs` (whole ms, ≥ 0) is the sum of the gaps between the request's
  consecutive `usage` entries in the row, main and subagent alike, counting only gaps ≤ 5 min (300 000 ms); 0 with one entry.
- Folder: `project` is the last ledger `project` that is not `spare-*`; `cwd` is the session's root for
  the current session. A row with no project gets the first `cwd` of its transcript
  (`~/.claude/projects/<dir>/<session>.jsonl`, the first 64 KiB; the folders are listed once a run and
  only when needed, the answer cached in `cwds`, a miss as `""`) and its basename as `project` unless it
  is a `spare-*` folder.
- Backfill by hand: `node scripts/spend-sync.ts [--url http://127.0.0.1:8784] [--from YYYY-MM-DD] [--dry]
  [--data DIR] [--projects DIR]` sends every file from `--from` on (default all) and neither reads nor
  writes the cursor; `--dry` prints rows, sessions, the dollar sums, briefs and loop rows and sends nothing.

## Settings added after the first review

- `excludeProjects` — paths whose sessions send nothing to Jev.
- `corp.spend` (true, 0.3.30) — per-session spend rows to Corpags while `corp.enabled` is on (see "Spend sync").
- `corp.laterTasks` (true, 0.3.39), `corp.gapMinutes` (120), `corp.minTurns` (6), `corp.maxPerSession` (8) — a new task of
  the owner later in a chat is put to Corpags again (see "Corpags at a later task" in ARCHITECTURE.md): after a pause of
  `gapMinutes` or when its text shares little with the last consulted task, at most once in `minTurns` main turns and
  `maxPerSession` times a chat. Needs `corp.enabled`.
- `critic.enabled` (true), `critic.at` (0.6), `critic.gate` (true), `critic.model` (`opus`) — the critic (see "The
  critic" in ARCHITECTURE.md): on a new project or idea, a big task or a strong turn (Jev's choice at `at` or more), or
  when the owner asks for it, the main agent starts a separate critic subagent on `model` and the owner decides through
  a poll; with `gate` the main chat's plans, edits and work agents are refused until he does. Per chat:
  `/jevg critic on|off` (kept in `chat:<session>` as `criticOff`); the pending critique is kept as `critic-state:<session>`.
  Journal entries: `kind: 'critic'`.
- `compaction.maxPruneRatio` (0.8), `compaction.resultPreviewChars` (150).
- `router.expectedTurns` (4) — turns a move to Sonnet must pay back within.
- `router.mainDowngrade` (false, 0.3.18) — whether the main chat may be moved from Opus down to Sonnet at
  all. Off, `downgradeAt`, `expectedTurns` and `standardMaxContextTokens` have nothing to act on; a chat
  on Sonnet by the person's choice stays there and still moves up; subagents are routed as before. It
  was on until 0.3.17. Why off: over 2026-10-13…11-10 the turn after an answer on Sonnet was a
  correction 25% of the time against 14% on Opus for tasks Jev judged equally easy (P(opus) < 0.3),
  and the extra turns cost about what Sonnet's cheaper output saved.
- `router.settleTurns` (3, 0.3.11) — after a model switch on a warm cache, no switch back for this many
  turns: each switch rewrites the cache and drops the reasoning kept so far (Sonnet 5.6 cannot read
  the thinking of Opus 5.6; on 5.5 neither reads the other's). A clear upgrade (P ≥ 0.8), a risky task, a critical budget or a
  cold cache still switch.
- Care turns and the warm-cache keep (next version). Evidence: in one session the owner asked for a careful
  analysis, the chat went Opus → Sonnet, then "проверь все очень внимательно" was answered on Sonnet at
  P(opus) 0.85 ("kept sonnet … model ladder (warm cache)") and 6 of 8 turns ran at `low` effort,
  including a correction (0.82) logged as "Jev unsure, default".
  - `router.careCorrectionAt` (0.6), `router.careWords` (внимательн, проверь, перепровер, ошибаешься,
    ошибся, не то, анализ, analy, careful, double-check, double check; matched from a word start, an
    entry with a space as whole words), `router.careMinEffort` (high): a turn with `correction` at or
    above the first or a care word is never moved down to Sonnet (`kept opus: care turn (…)`), is not
    taken for a follow-up, and gets at least `careMinEffort`. A kept decision (Jev down) with a care word
    gets the effort floor too.
  - `router.warmUpgradeAt` (0.7): a chat on Sonnet moves up at P(opus) at or above this (plus the
    budget-pressure penalty) even on a warm cache, past the ladder keep and the settle wait.
  - `router.baseEffort` (medium): "Jev unsure, default" takes the earlier effort but never one below this.
  The reason stays in the ledger entry's `reasons`.
- Task turns (next version, `hooks/lib/taskturn.ts`). Evidence: in the 2026-12-07 A/B the same written
  Rust specs (~2k chars, "keep every requirement", "extend the test") got P(opus) 0.26-0.29 from Jev on
  the first turn; the cold cache made the move to Sonnet pay (`downgrade: P(sonnet)=0.73 (cache cold; …)`),
  the whole task ran on Sonnet at medium, and a blind judge ranked those arms last for dropping a required
  phrase. The owner's words are the message without tagged insertions (`<system-reminder>`, notifications)
  and quoted lines.
  - `router.taskTurns` (true): off, none of the below applies.
  - A task turn is an owner message (typed: terminal, desktop app, Remote Control; not a notification) that
    is not clearly light and is the session's first, or has `router.taskMinChars` (400) characters or more,
    or `router.taskMinRequirements` (2) explicit requirements (list items, or sentences with must / should /
    keep / add / fix / добавь / сделай / исправь / нужно … about something code-like: a path, a file name,
    an identifier, a backtick span, a code noun). It runs on Opus (a chat on Sonnet moves up even on a warm
    cache: `upgrade: task turn (…)`; on Opus `kept opus: task turn (…)`), is not taken for a follow-up, and
    gets at least `router.taskMinEffort` (high). A decision kept without Jev on a task turn is lifted the same way.
  - For `router.taskHoldTurns` (10) main turns after it (notifications count), the cost model does not move
    the main chat down (`kept opus: task in progress (…)`); a critical budget (pressure 3) still may. A clearly
    light message (a bare "да, делай", thanks, a short status question) is not held; thanks or a status
    question ends the task, a bare "go on" carries it on. Clearly light: `isShortFollowUp`, up to six words of
    acknowledgement or greeting, or a status question of at most 120 characters with nothing code-like.
  - Replay over 2026-12-01…12-07 (607 main turns, 207 on Sonnet): 59 turns (9.7% of all, 28.5% of the Sonnet
    ones) would have run on Opus instead, 10 as task turns and 49 held; at API list prices that is about $12
    more on $308 of main-chat spend (+4%). The route keeps `task` and `ownerSeen`.
- `tools` (0.3.11): `deferIdle` (true), `deferAlso` (Artifact, Workflow, ReportFindings, ScheduleWakeup,
  the plugin/skill suggestion tools, the iOS simulator, visualize, spawn/dismiss task), `keep` ([]),
  `idleDays` (14), `minChars` (800). Every request carries the full text of each listed tool; one used
  once in a hundred chats (Artifact's alone is ~5k tokens) is read from the cache at every step for
  nothing. Such a tool goes behind ToolSearch; one called within `idleDays` stays listed. Calls are
  counted in the store (`tool-use`, shared by all chats); placements are decided once per process,
  never mid-chat (that would rewrite the cache). The `tools` ledger line lists what was deferred.
- `handoff.suggestColdAtTokens` (300k) — suggest `/jevg fresh` when the cache
  of a context this large went cold.
- `handoff.autoFresh` (on), `handoff.autoFreshAtTokens` (150k), `handoff.autoFreshAt`
  (0.85) — do `/jevg fresh` by itself on a typed new task when the chat is this
  large and its cache went cold (docs/CONTEXT.md §4).
- `projects.enabled` — the whole project panel.
- `pathOverrides` (0.3.14) — `[{"path": "~/ab/fastdev-B", "set": {"agents": {"brief": "on"}}}]`: settings merged
  over the file for sessions whose project root is `path` or inside it (key by key, in file order; for A/B
  runs where two folders need different settings while the mod stays active in both).
- Short-lived workers (0.3.13) — a subagent's cost is its context carried over its steps (84 writing
  subagents: 479 steps at ~217k on average; 29% of agents ran over 150 steps and made 84% of subagent
  cost), so the mod pushes work toward several narrow workers on complete briefs:
  - `agents.delegationGuide` (true) — a brief template (goal, files, what it cannot guess, done-when,
    report; prefer several narrow subagents) appended to the Agent tool's description.
  - `agents.splitAt` (150, 0.3.31; 0 is off) — a subagent past this many tool calls gets a `<parallel-note>`: stop at a clean
    point and report the rest as separate parts; again once at three times as many.
  - `agents.soloEditsAt` (20, 0.3.31; 0 is off) — the main chat gets a `<parallel-note>` once per turn after this many file
    edits of its own with no Agent call in the turn. The recipe for parallel parts is also appended to the
    `agents.delegationGuide` text. See "Parallel work" in docs/ARCHITECTURE.md.
  - `agents.scopeNote` (true), `agents.fileLines` (300) — a `<scope-note>` on every writing worker's
    task: touch only what the task names, small files of one responsibility, read ranges not whole files.
  - `agents.brief` (`shadow` | `on` | `off`, default `shadow`), `briefWeakAt` (0.35), `tooBigAt` (0.95;
    0.6 before 0.3.20), `bigSteps` (150) — Jev judges each brief (complete? too big for one worker? expected
    tool calls). In `shadow` it only records; in `on` the parent is refused once per task when it is too
    big, or too thin for a lighter model (the retry of the same task goes through). Read-only agents are
    never refused. Over 2026-10-20…11-19, 88% of the tasks at P(too big) ≥ 0.95 ran past 150 steps (22 of
    25) and 35% of those at ≥ 0.6 (108 of 311): only the higher threshold is safe to refuse on.
  - `router.subagentEffortCap` (`off` | `ab` | `on`, default `ab`), `router.subagentMaxEffort` (`high`) — a
    subagent's effort above the ceiling is lowered to it, never for a risky task (`router.riskyAt`) or an
    effort the agent's definition pins. `ab`: half of such tasks (by a hash of the task's text) are lowered,
    the other half left as chosen; the ledger's `subagent` entry carries `effortCap` (`group`: `capped` |
    `control`, `from`, `to`) and `node scripts/monitor.mjs` §4 compares the two groups.
  - `router.roles` (`shadow` | `on` | `off`, default `shadow`), `roleAt` (0.5), `roleBriefOk` (0.5),
    `rolePStrongMax` (0.9) — model by kind of work: planning/review/security stay strong, implementing a
    complete brief goes to the standard tier, documentation and simple tests to the light model; never when
    risky, with a thin brief, or when Jev is sure Opus is needed. Ledger `brief` carries `roleWould`.
  - `node scripts/monitor.mjs` §4b prints verdicts, roles, steps/context/cost per worker and the share of
    cost in workers over 150 steps.
- Contractor pipeline (0.3.33, off by default; see docs/ARCHITECTURE.md, "Contractor pipeline"):
  - `contractors.pipeline` (false) — the recipe for code by Mistral Vibe or Grok behind unit tests by Haiku
    or Codex Sol, the lead's test run and one cheap review is appended to the Agent tool's description.
  - `contractors.executors` (`providers`, 0.3.35) — who plays the Corpags contractors: `providers` or
    `claude`; the full Fable mode (`fable.enabled`) makes it `fable` whatever this says. Corpags reads
    both in this file too. A chat's own choice is `executors` in `chat:<session>`.
  - `contractors.noteAtEdits` (3; 0 is off) — while the pipeline is on, the main chat gets a `<contractor-note>`
    once per turn after this many code-file edits of its own with no `mcp__corpags__delegate` call in the turn.
- `router.lightSubagents` (`shadow` | `on` | `off`, default `on` since 0.3.5), `router.lightBelow` (0.25),
  `router.lightMaxSteps` (80), `models.light` (`claude-haiku-5-5`; a config naming Haiku 4.5 is moved to it) —
  read-only subagents with an easy task on the light model: Haiku 5.5 costs $0.10/$0.50 per MTok with cache
  reads at $0.01 under a 100K-token prompt and $0.50/$2.50, $0.05 above (Sonnet 5.6: $2/$10, $0.10), and
  reading is where subagents spend. It takes the chosen effort. In `shadow` the mod only records what it
  would have chosen (`light`, `lightApplied: false`); `node scripts/monitor.mjs` prints what those
  subagents would have cost on Haiku.
- `agents` (0.3.25 adds): `warnAt` (6: from this many running agents a new Agent call goes through with
  a note to the model that the owner wants such a run agreed in the plan), `max` (30: from this many it is
  refused); 0 turns either off. Counted over the whole session (background agents and subagents' own
  agents included); ledger kind `agent-limit` (`count`, the verdict in `text`).
- `memory` (0.3.16 adds): `url` (empty: the key file's `base_url`, else http://127.0.0.1:8787), `keyFile`
  (`~/.config/mnema-mcp/config.toml`), `personal` (empty: the login), `maxPersonal` (6), `sessionNotes` (true), `areaCards` (0.3.40, true), `areaEntries` (0.3.47, false),
  `related` (true), `relatedMax` (2), `relatedAt` (0.6), `autoSaveCheck` (`jev` | `model`), `autoSaveKeepAt` (0.6);
  `autoSaveCheckModel` is `claude-haiku-5-5`, `maxFacts` 14, `maxChars` 3000, `timeoutMs` 4000.
- `memory` (0.3.5): `enabled` (true since 0.3.17; with no service to be found the memory is simply not used), `server` (`mnema-memory`, the MCP server's name), `autoStart` (true),
  `startCommand` (empty: `scripts/mnema-local.sh start`), `recallOnStart` (true), `recallForSubagents` (true),
  `subagentMinChars` (200), `saveOnHandoff` (true), `autoSave` (true, 0.3.10), `autoSaveModel` (`claude-haiku-5-5`, reads the dialog), `autoSaveCheckModel` (`claude-sonnet-5-5`, checks the few candidates), `autoSaveEveryTurns` (6), `autoSaveIdleMinutes` (3), `autoSaveMaxFacts` (3), `modelTools` (true), `modelRecall` (false), `maxChars` (2500), `maxFacts` (12),
  `timeoutMs` (2500). See README, "Long-term memory".
- `discipline` (0.3.39): `requirements` (true: list the owner's explicit requirements on his task turn, and say them back once per
  commit and once before a final answer that follows edits), `pendingRun` (true: hold a Stop once per check run still going while
  edits are uncommitted, and note a commit made while one is going). See docs/ARCHITECTURE.md, "Discipline guards".
- `fable` (Fable mode): `enabled` (false), `advisor` (false, 0.3.29: Fable on call), `model` (`claude-fable-5-2`), `maxEffort` (`max`: the highest effort a request of the mode carries). On: every turn and subagent runs on `model`, Jev is
  asked only for the effort (no tier questions; turn and subagent entries carry no `pStrong`). See
  docs/ARCHITECTURE.md, "Fable mode". `advisor` on (with `enabled` off; ignored while `enabled` is on): the models stay as routed, the
  mod's agent `jev-governor:fable-advisor` (read-only, `model`, effort `xhigh`) is offered to the model, and notes after a tool result send it there when a check keeps failing
  or Jev reads a turn as risky or hard; no cap on calls. See "Fable on call". The scout agent has no setting of its own: it is offered while `router.lightSubagents` is not `off` and `enabled` is off. Priced in `hooks/lib/savings.ts` as family `fable` (Fable 5.2 and later:
  $8 / $40 per MTok; cache read $0.20 and writes $10 / $16, the published figures as of 2026-11-19); Fable 5 / 5.1 stay on `fable5` ($10 / $50).
