# Agent Skills in tentacle

How tentacle finds, offers, loads and keeps [Agent Skills](https://agentskills.io/specification)
(`SKILL.md`). This page is the reference for how the feature behaves today. The
decisions, and the reasons behind them, are in the task docs listed at the end.

Status (2026-10-21): discovery, catalog and the `skill` tool
(`feat/skills-core`), skills kept across `/compact` (`feat/skills-compaction`)
and `/skill-name` typed by the user (`feat/skills-slash`) are built. Sub-agents
launched with a skill are not built yet (see [Not supported yet](#not-supported-yet)).

## The short version

1. At start, tentacle scans a few folders for `<name>/SKILL.md`.
2. Each skill's **name and description** go into the system prompt, under `# Skills`.
3. When a task matches, the **model** calls the `skill` tool with the name, and
   gets the full instructions back as a tool result.
4. A skill already loaded is not loaded twice.
5. On `/compact`, the active skills are **read again from disk** and put back
   after the summary, so the model keeps following them.
6. The **user** can load one too: `/skill-name [what to do]` in the TUI
   (autocompleted from the daemon's list).

## What a skill is

A folder holding a `SKILL.md`: YAML frontmatter, then a Markdown body. It may
also hold other files (`scripts/`, `references/`, …), which the model reads on
demand with `fs_read`.

```markdown
---
name: deploy-app
description: Deploy this project to staging or production. Use when the user asks to deploy, ship or release.
---
# Deploy
1. Run `make build`.
2. Run `./scripts/deploy.sh <env>`.
```

| Field | Use in tentacle |
|---|---|
| `name` | The skill's name. It should equal the folder name. |
| `description` | Required. Goes into the catalog: it is what the model matches tasks against. |
| `disable-model-invocation: true` | Hidden from the model (catalog and tool). The user can still load it with `/skill-name`. |
| `user-invocable: false` | Not offered as `/skill-name` (the model can still load it). With both, the skill is unreachable (a warning says so). |
| `allowed-tools` | **Ignored**, with a warning. Tools keep their normal permission prompts. |
| `license`, `compatibility`, `metadata` | Parsed, not used. |

## Where tentacle looks

The folders below, in precedence order. **The first skill found with a given
name wins**; a later one with the same name is *shadowed*, and a startup
diagnostic names both.

1. **Project:** `.agents/skills/` in the launch folder, then in each parent
   folder. The walk stops after the folder that has `.git` (the repo root), at
   the filesystem root, or just before your home folder. The nearest folder wins.
2. **User (tentacle):** `<configDir>/skills/` (by default `~/.config/tentacle/skills/`).
3. **User (cross-client):** `~/.agents/skills/`.
4. **Installed packages:** each package's `skills/` folder.
5. **Built-in:** the skills that ship inside tentacle (below), always last.

Details:

- The search starts from the **launch folder**, the same rule as AGENTS.md.
- `~/.agents/skills` is only ever the user scope, never a "project" one, even
  when you launch from inside your home folder.
- Only one level is scanned: `<root>/<name>/SKILL.md`. Symlinked skill folders
  are followed.
- `.claude/skills/` is **not** scanned (owner decision: those skills are
  written for another harness and may name tools tentacle does not have).
- A folder reached twice (same real path) is scanned once.

## Parsing: lenient

tentacle parses the frontmatter with `Bun.YAML` and follows the agentskills.io
client guide: problems warn, and only a skill that cannot be used is skipped.

| Case | Result |
|---|---|
| No frontmatter, YAML that does not parse, or not a key/value map | Skipped, with a diagnostic |
| No `description` (or empty) | Skipped, with a diagnostic |
| No `name` | Loaded under the folder name, with a warning |
| `name` ≠ folder name | Loaded, with a warning |
| `name` not lowercase letters, digits and single hyphens, or over 64 chars | Loaded, with a warning |
| `description` over 1024 chars | Loaded, cut to 1024, with a warning |
| `allowed-tools` present | Loaded, field ignored, with a warning |

## The catalog (system prompt)

The offered skills go at the end of the system prompt, after AGENTS.md:

```
# Skills

Skills are packaged instructions for specific tasks. When a task matches a skill's description, call the `skill` tool with its name to load the full instructions BEFORE doing the task, then follow them.

<available_skills>
<skill>
<name>deploy-app</name>
<description>Deploy this project to …</description>
</skill>
</available_skills>
```

- **No skills → nothing is added**: the prompt is byte-identical to a tentacle
  without skills.
- At most **100** skills are offered (in precedence order); a diagnostic says
  how many were left out.
- The system prompt is built **once, at start**. A new or renamed skill needs a
  restart. An edit to an existing skill's body does not (see below).
- The catalog is in the system prompt, so compaction never drops it.

## Loading a skill: the `skill` tool

The tool exists only when at least one skill is offered. Its input is
`{ name }`, and `name` is an **enum** of exactly the offered skills (the same
list as the catalog), so a model cannot invent a name or a path. It needs no
permission (`permission: "none"`), like `fs_read`.

What it returns:

```
<skill_content name="deploy-app">
# Deploy
1. Run `make build`.
…

Skill directory: /repo/.agents/skills/deploy-app
Relative paths in this skill resolve against that directory. Read bundled files with fs_read only when the instructions call for them.
<skill_resources>
<file>scripts/deploy.sh</file>
</skill_resources>
</skill_content>
```

- **The body is read when the skill is activated**, not at start, so an edit
  to `SKILL.md` is picked up without a restart. The bundled-file list comes
  from the scan at start.
- **Body cap: 50 000 characters**, cut at a line boundary. A cut body ends with
  the exact `fs_read <path>:<line>` to read the rest.
- **Already loaded → not loaded again.** The tool answers with a short note
  saying the skill is already in the conversation.
- **Read failure** (file deleted, unreadable) → an error result that names the
  file. The model is told; nothing crashes.

### What counts as "active"

There is **no separate state**. A skill is active when the history contains a
`skill` tool call whose result starts with `<skill_content name="…">`.
Consequences:

- It stays right after resume, re-attach and a daemon restart, because it is
  read from the history every time.
- An error result, a "already loaded" note, the marker typed by the user, or
  the marker inside another tool's output never count.
- A result is paired only with a call of the assistant message just before it.
  This matters for servers that reuse call ids (`call_0` on every response).

Code: `skillActivations` / `activeSkillNames` in `packages/tools/src/skill.ts`.

### The result pipeline: what happens to the skill's text

Every tool result passes through the result transforms before the model sees
it. For the `skill` result:

| Transform | Applied to `skill`? | Why |
|---|---|---|
| Secret redaction | **Yes** | Security: a key in a `SKILL.md` must not reach the model or the session file. |
| Collapse repeated lines (`dedupOutput`) | No | The instructions must arrive verbatim. |
| JSON as a table (`tabulateJson`) | No | Same. |
| Large-output spill / LLM summary (`maxInlineOutputChars`, `summarizeLargeOutput`) | No | A 32 KB skill would otherwise arrive as a head/tail preview, so it would silently not load. The tool bounds itself (50 000 chars). |

**Secret redaction is ON by default** (`tools.redactSecrets`, default `true`).
You only set it to turn it **off**: `"tools": { "redactSecrets": false }` in the
config, or the env `TENTACLE_REDACT_SECRETS=false` (the env wins over the file).
It masks private keys, JWTs, GitHub/Slack/AWS/Google/OpenAI-style keys,
`Bearer` tokens and `KEY=value` secrets (`packages/agent/src/redact.ts`).

## Compaction (`/compact`)

Without special care, compaction would throw away a loaded skill: it rebuilds
the history as the system prompt plus a summary, and the skill lives in a
tool result. tentacle keeps the active skills instead.

### What happens, in order (`Session.compact`)

1. **Re-read.** Each active skill is **activated again** through the skill
   activator (the path every activation takes: the model's tool, the user's
   `/name`) and the result transforms (so redaction too). The empty history it
   is given means the dedup does not stop it. An edit made to `SKILL.md` since
   activation is picked up, and a skill the user loaded that is hidden from the
   model is re-read like any other.
2. **Budget.** At most **100 000 characters** of skill content are kept (two
   bodies at the 50 000 cap, or about 20 typical skills). Going from the most
   recent activation backwards, the first skill that does not fit, and every
   older one, is **dropped**.
3. **Summary.** The model writes the summary. The bodies of the skills being
   kept are **not** sent to it: each is replaced by
   `[skill "<name>" — its instructions are re-loaded after compaction]`.
   Dropped skills are sent in full, so the summary keeps their gist.
4. **Rebuild.** The new history is: the system prompt, the summary, then **one
   `skill` round per kept skill** (the original call, then its content). This
   is exactly the shape an activation leaves, so the skill reads as active and
   the next `/compact` finds it again (no duplicates).
5. Only now is the history replaced, all at once.

The summary ends with a note for the model, only when there is something to say:

- `The skills active before compaction are loaded again below; their instructions still apply: "a", "b".`
- `SKILL.md could not be read again for "b": the earlier copy is loaded instead.`
- `No longer in the Skills list: "c". The earlier copy is loaded instead.`
- `Not loaded again (too much skill content to keep): "z". Load one again with the skill tool if it is still needed.`

### Where the content comes from

| Situation | Content kept | `source` |
|---|---|---|
| `SKILL.md` read again | The fresh body | `fresh` |
| The read fails (file deleted, unreadable), or a transform reshaped the result | The copy already in the history | `unreadable` |
| The skill can no longer be activated (removed, renamed, or skills disabled): nothing is read | The copy already in the history | `unavailable` |

An active skill is **never dropped silently**: it is either kept (fresh or from
the earlier copy) or named as dropped.

**Known consequence:** a skill that is no longer offered keeps being carried
over from its copy at every compaction. Only `/clear` (a new conversation)
removes it.

### Edge cases that are handled

- **No active skill** → compaction is exactly what it was before skills existed.
- **Summary fails, is empty, or is cancelled** → the history is not touched.
- **Cancel during the re-read** → compaction stops at once and the history is
  not touched. A read that hangs (a pod's exec, a stuck mount) cannot keep the
  session busy: the hung read is left behind, and it only reads.
- **Daemon restart after a compaction** → the skill rounds are fully answered,
  so the reload does not treat them as an interrupted turn.
- **Providers** → the rebuilt shape (`user` summary, `assistant` with a
  `skill` call, `tool` result, then the next `user` prompt) is valid for the
  Anthropic and OpenAI-compatible encoders, and was accepted by a local
  llama.cpp server.
- The TUI prints `Context compacted — N → M messages`: M now counts the skill
  rounds (2 messages per kept skill).

## The user's `/skill-name`

The daemon sends the skills the user can load in its `initialize` answer
(`skills: [{ name, description }]`, protocol version 7): the user-invocable
ones (hidden-from-the-model ones included) whose name follows the spec, at most
200. The TUI merges them with its built-in commands:

- Typing `/de…` shows `/deploy-app` in the palette (at most 8 rows, scrolling
  with the selection). Tab completes, Enter runs it with no extra words.
- `/deploy-app to staging` is sent as the prompt text **plus** a structured
  `skill: "deploy-app"` on `session/prompt`. Only an exact first token picks a
  skill; the daemon never parses the text. `/tmp/x`, `/deploy-app/x` or
  `/Deploy-App` stay `Unknown command`, as before.
- The daemon checks the name (unknown or not user-invocable → `InvalidParams`,
  nothing starts). Then, right after the user's message and **before the
  model's first round**, the agent writes a `skill` round — the call, then the
  content — exactly as if the model had called the tool. So it shows as
  `Skill deploy-app`, counts as active, is not loaded twice (a second
  `/deploy-app` gets the "already loaded" note) and survives `/compact`.
- A built-in wins over a skill of the same name (`help`, `clear`, `compact`,
  `model`, `retry`, `copy`, `save`, `tokens`, `exit`, `quit`); `/help` names
  the hidden skill.
- Mid-turn, `/skill-name` is refused (it is a round, not a steering message).
  `/retry` repeats the activation; ↑ recalls it.
- After a reconnect the list is refreshed (a restarted daemon may have other
  skills). Pods and `connect` show the daemon host's skills, as everywhere.
- A pod is not trusted: the laptop validates the list (names in the spec
  pattern, descriptions without control characters, at most 200) before the
  TUI shows it.

## Built-in skills (off by default)

Three skills ship inside tentacle (`docs/feat/builtin-skills.md`):

| Name | About |
|---|---|
| `tentacle` | The essential commands, the slash commands, settings, how-to recipes |
| `tentacle-a2a` | A2A both ways; writing and validating an Agent Card (`references/agent-card.md`) |
| `tentacle-workflows` | Writing, approving, running and scheduling a workflow |

- **Delivery.** Their sources (`packages/config/builtin-skills/`) are embedded
  in the build. At each discovery they are written to
  `<configDir>/builtin-skills/<hash of the text>/<name>/` (each file compared,
  and rewritten atomically when missing or edited) and that folder is scanned
  like any other. If it cannot be written: one diagnostic, no built-ins. Old
  hash folders are not pruned.
- **Off.** A new session starts with each one in its disabled skills, so it costs
  the model nothing: not in the catalog, not in the `skill` tool. `/skills`
  switches one on for the session; `/<name>` loads it once.
- **On for good.** `skills.builtin: { "tentacle": true }`
  (`tentacle config set skills.builtin.tentacle true`), per profile too; a
  profile's map merges per name. An unknown name is a config error.
- **`tentacle daemon` restart.** A reloaded session gets a built-in off again unless the
  config turns it on, whatever its record says: a record cannot tell "turned
  on" from "written before the skill existed".
- **Shadowing.** A skill of yours (or of a repository, or a package) with the
  same name wins, with the usual diagnostic, and is not turned off.
- **Pods.** The pod's daemon writes them in the pod's config folder; the pod's
  own config decides. The laptop sends no skill state.
- **Generated text.** The blocks between `<!-- generated:… -->` markers come
  from the code (commands, slash commands, config keys, `daemon` A2A flags,
  workflow fields and limits): `bun run skills:gen`; a test fails while one is
  stale.

## Where it runs

Discovery runs inside the process that **builds the agent**, on that machine's
filesystem:

| Mode | Whose skills |
|---|---|
| TUI, plain, one-shot (in-process worker) | The laptop's |
| `daemon` / `connect` | The daemon host's |
| Pod (`run` / `attach`) | The pod's only: `.agents/skills` under the container's working folder (if the repo is there), and the container user's folders. **Laptop skills are never sent to a pod.** |

Reading a body (at activation and at compaction) goes through the session's
execution environment, so in a pod it reads the pod's files.

**Sub-agents:** they do not get the catalog (their system prompt is their own
definition). A sub-agent type allowed `all` tools does get the `skill` tool.
How sub-agents should use skills is the open sub-task `skills-subagent`.

## Configuration and diagnostics

| Setting | Effect |
|---|---|
| `loadSkills: false` (config, also per profile) | No scan, no catalog, no tool, nothing written (built-ins included). Default: on. |
| `TENTACLE_NO_SKILLS=1` | Same; the env wins over the config. |
| `skills.builtin.<name>: true` | That built-in skill starts on. Default: off. |

Startup diagnostics (skipped or shadowed skills, warnings, caps reached) are
printed as `[skills] …` lines on **stderr**, right after the config loads,
before the TUI takes the screen. In the TUI you therefore see them after you
quit. They are printed for the modes that build the agent locally (TUI, plain,
one-shot, `daemon`), not for `run`/`attach`/`connect`.

## All limits

| Limit | Value | Where |
|---|---|---|
| Skills offered (catalog and enum) | 100 | `MAX_CATALOG_SKILLS`, `config/src/skills.ts` |
| Skills offered as `/name` | 200 | `MAX_SLASH_SKILLS`, `config/src/skills.ts`; `MAX_SKILL_CATALOG`, `protocol/src/session.ts` |
| Palette rows shown | 8 | `PALETTE_MAX_ROWS`, `tui/src/commands.ts` |
| Name length | 64 chars (warning) | `config/src/skills.ts` |
| Description length | 1024 chars (cut, warning) | `config/src/skills.ts` |
| Folders scanned per root | 200 | `config/src/skills-scan.ts` |
| Bundled files listed per skill | 50 (then "more files not listed") | `config/src/skills-scan.ts` |
| Bundled-file depth / entries visited | 4 levels / 1000 | `config/src/skills-scan.ts` |
| Parent folders walked (project scope) | 40 | `config/src/skills-scan.ts` |
| Body returned by `skill` | 50 000 chars | `MAX_SKILL_BODY_CHARS`, `tools/src/skill.ts` |
| Skill content kept by `/compact` | 100 000 chars | `MAX_KEPT_SKILL_CHARS`, `agent/src/compact.ts` |

## Not supported yet

- **`/skill-name` in the plain REPL** (`--plain`): TUI only.
- **Launching a sub-agent with a skill** (sub-task `skills-subagent`).
- **`allowed-tools`**: ignored on purpose. Honouring it would let a cloned
  repo, or a pod, pre-approve shell commands.
- **Trust gate for project skills**: a project skill is repo-supplied text,
  like AGENTS.md, which is also loaded without a gate today. Both will fall
  under the same future folder-trust gate (open TODO).
- **Picking up a new skill without a restart.**

## Where it is in the code

| Piece | File |
|---|---|
| Parse, precedence, catalog (pure) | `packages/config/src/skills.ts` |
| Folder scan (I/O), built-in materialization | `packages/config/src/skills-scan.ts` |
| Built-in skills: text, embedding; names and the off rule | `packages/config/{builtin-skills/,src/builtin-skills.ts}`, `packages/core/src/builtin-skills.ts`, `scripts/builtin-skills-gen.ts` |
| Config switch, diagnostics, catalog in the prompt | `packages/config/src/{schema,resolve,load}.ts` |
| `skill` tool, activator, "active" derivation | `packages/tools/src/skill.ts` |
| The user's `skill` round | `Agent.runUserSkill`, `packages/agent/src/agent.ts` |
| Wire catalog, `prompt{skill}` check | `packages/daemon/src/{mapping,session-host,connection,hosted-session}.ts` |
| `/name` resolution, palette, `/help` (pure) | `packages/tui/src/commands.ts` |
| Tool registration, transform exemption | `packages/cli/src/wiring.ts` |
| Re-read at compaction | `Agent.reloadSkills`, `packages/agent/src/agent.ts` |
| Budget, summary note, rebuilt history | `packages/agent/src/compact.ts` |
| Compaction order | `Session.compact`, `packages/agent/src/session.ts` |
| Startup `[skills]` lines | `packages/cli/src/main.ts` |
| TUI label (`Skill <name>`) | `packages/tui/src/render-lines.ts` |

## Design records

- `docs/eval/agent-skills.md`: the decision record (owner decisions Q1–Q8,
  split into four sub-tasks).
- `docs/feat/skills-core.md`: discovery, catalog, the `skill` tool.
- `docs/feat/skills-compaction.md`: keeping skills across `/compact`.
- `docs/feat/skills-slash.md`: `/skill-name`.
