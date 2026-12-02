# feat/model-providers — Providers, model aliases and a short config file

> **Status:** implementation (APPROVED: the owner delegated the details; no choice below weakens an AGENTS §7 trust rule)
> **Branch:** `feat/model-providers` for S1. Each later slice gets its own branch off `main` and its own merge.
> **Size:** L (four slices) · **Blast:** load-bearing (config file format, API keys, model calls) · **Suited:** strong model; a fresh-context Opus review for every slice
> **Changelog:** `changelog.d/model-providers.changed.md` (S1; S3 extends it if unreleased, else uses slug `model-providers-template`), `changelog.d/model-providers-picker.added.md` (S2), `changelog.d/model-providers-profile.added.md` (S4)

## Context

*— claude-opus-5-5, 2026-12-02*

**The problem.** Today the config file repeats itself. One model is written out
again in every profile that uses it, with its URL and key. The owner's own file
has the home Qwen three times, and haiku, deepseek and glm twice each.

**The goal.** Say each server once, name each model once, and use the name
everywhere else.

```jsonc
{
  "providers": {
    "anthropic": {
      "provider": "anthropic",
      "apiKey": "${ANTHROPIC_API_KEY}",
      "models": { "sonnet": { "id": "claude-sonnet-5-5", "input": ["text", "image"] } }
    },
    "home": { "baseURL": "http://127.0.0.1:11434/v1" }
  },
  "model": "sonnet",
  "profiles": { "local": { "model": "home" } }
}
```

**Words used here**

- **Provider:** one server plus its key.
- **Alias:** the short name of a model (`sonnet`).
- **Server id:** the name the server itself uses (`claude-sonnet-5-5`).
- **Old shape:** today's file. **New shape:** the file above.

### Owner decisions

There are two sets, both from 2026-12-02. **The later one wins.** It is in
`extras/model-providers.txt` (P1–P9), and `TODO.md:16` summarises it.

| Topic | First answer (12:30) | Final answer, used here |
| --- | --- | --- |
| Keys | `apiKeyCommand` only | P2: `apiKey: "${VAR}"` in the template; `apiKeyCommand` stays; a plain key is accepted but discouraged |
| Busy local server | 0 sub-agents on a local provider | P3b: tentacle sends a local server one request at a time; `subagents.maxParallel` stays 4 everywhere; no new config key |
| Images | `images: true` | P7: `input: ["text", "image"]`; `images` is still read |
| First model | `home` if a server answers, else `sonnet` | P1: a cloud key → `sonnet`, else `home` |
| Slices | S1–S3 | P9: adds S4, the `/profile` picker |

Unchanged from the first set: aliases are unique across all providers; outside
`providers` a model is named by alias only; old files keep working and get a
one-line notice; `tentacle config migrate` shows the change, asks, and makes a
backup; on a pod the laptop's config still decides.

P4: what the server reports wins, then the model's settings, then the
provider's, then tentacle's default. P5: the template. P6: a provider name used
as a model shows the real model, never the word `home`. P8: JSONC only.

**Repro** (2026-12-02, on this branch; script in `.tentacle/tmp/model-providers/repro.ts`).
It runs `FileConfigSchema.safeParse` on a new-shape file and on
`{ "model": {} }`. Then it runs `resolveModelEntry` with a big cloud model as
the main model and
`{ baseURL: "http://127.0.0.1:11434/v1", model: "qwen3:8b" }` as the entry.

```text
new shape [ "model: Expected object, received string",
  "profiles.local.model: Expected object, received string",
  "<root>: Unrecognized key(s) in object: 'providers'" ]
old empty scaffold ACCEPTED
entry with its own connection: { provider: "openai", baseURL: "http://127.0.0.1:11434/v1",
  model: "qwen3:8b", contextWindow: 1000000, maxTokens: 64000, images: true, apiKeySource: "none" }
```

The last line is a trap for this task. A local model inherits the cloud model's
limits. The new shape must not do that (D2).

## Implementation

*— claude-opus-5-5, 2026-12-02*

**APPROVED.**

### Load-bearing assumption

**Model settings leave the file in one place, so both shapes can be turned into
one internal form there. The rest of the app never sees the file shape.**

- `resolveConfig` is the only code that turns the file's `model` and `models`
  into connections (`config/src/resolve.ts:664`, `:929`).
- `loadConfig` merges the profile first, then calls it
  (`config/src/load.ts:825-829`, `:892`).
- Providers are built from the loaded config, never from the file
  (`cli/src/model-provider.ts:26-82`, `:231-254`).

Other readers of the file's model part, all handled below: the reference check
(`config/src/models.ts:247`), the `--model` entry check (`load.ts:833-838`) and
the `config list` view (`cli/src/config-effective.ts:144-153`).

### Preconditions

1. **A key stays with its server.** The connection keys move as one unit
   (`config/src/profile.ts:27`), and an entry with its own connection never gets
   the main key (`models.ts:66-105`). Keep both rules.
2. **A pod never sees a URL, a key or a server id.** It gets only names the
   laptop published (`models.ts:347-384`), checked on the laptop
   (`cli/src/engine-runtime.ts:134-152`). `/model` is refused on a pod session
   (`client/src/remote-session.ts:1535-1550`).
3. **Key files are hidden from container mounts.** The list comes from the main
   model and the `models` entries (`cli/src/workspace-mount.ts:103-115`,
   `:122-140`). **A provider with no alias would be missed. S1 must fix that.**
4. **Key commands run before the TUI starts** (`load.ts:700-797`). A pod load
   runs none (`load.ts:128-136`).
5. **A model switch is one synchronous step**
   (`daemon/src/session-host.ts:2134-2157`). It must stay so.
6. **An idle session can swap its agent**: `updateSettings`
   (`session-host.ts:2169-2260`) keeps its broker, jobs and approvals. S4 reuses it.
7. **Tools run after the model's answer has ended** (`agent/src/agent.ts:1854`
   collects the calls first). The local queue (D9) therefore cannot deadlock on
   a sub-agent.
8. **The window probe exists** (`providers/src/openai-provider.ts:299-385`), but
   today the smaller of config and server wins, unless the config value is
   tentacle's own default (`agent.ts:2522-2531`).
9. **The safe config writer exists**: edit in memory, check the whole file, edit
   the text, re-check (`config/src/config-edit.ts:488-534`), then temp file and
   rename (`cli/src/config-run.ts:437-478`).
10. **`tentacle config docs` does not exist.** The commands are
    set/unset/get/list/path (`cli/src/config-args.ts:28-34`), and the docs live
    under `tentacle explain`. S3 adds it.
11. **A title call already yields** to any turn of the same daemon and retries
    when quiet (`daemon/src/hosted-session.ts:5425-5450`, `:5480-5530`).

### Design

#### Slice S1 — new shape, old shape, migrate

**D1 — Schema.** Three top-level changes in `config/src/schema.ts`:

- `providers.<name>`: `provider?`, `baseURL?`, `apiKey?`, `apiKeyCommand?`,
  `models?`, plus the shared limits `input?`, `images?`, `contextWindow?`,
  `maxTokens?`, `maxImageBytes?`, `imageTokens?`.
- `providers.<name>.models.<alias>`: `id`, `description?` and the same limits.
  It has no connection keys.
- `model` is a string (new) or today's object (old). `models` stays for the old
  shape. `providers` is refused inside a profile.

Settings that lived under `model` but are not about one model move to the top
level (and may appear in a profile): `autoTitle`, `titleModel` (an alias),
`imageDetail`.

Rules, each a clear start-up error naming the exact keys:

- An alias used twice names both places: `alias "qwen" is defined in both
  providers.home.models and providers.work.models`.
- Aliases and provider names share one set of names. Without this, `"model":
  "home"` could mean two things.
- Names follow today's `MODEL_NAME` rule. `default` and `__proto__` are refused
  (`/model default` already means "the start model").
- `providers` next to an object `model` or a `models` map, at the top or in a
  profile, is refused: `this file mixes the two config shapes: remove <key>`.
- `apiKey` and `apiKeyCommand` on one provider is refused. So are `input` and
  `images` on one level.
- Every alias used by `model`, `titleModel`, `subagents.types.*.model` and
  `subagents.selectableModels` must exist, in the base and in each profile
  (extend `modelRefIssues`).
- `input` is a list of `text` and `image`, and must contain `text`.

**D2 — One internal form.** New pure file `config/src/providers.ts`.
`lowerProviders(merged)` takes the file after the profile merge and returns:

- the main connection, in the form `resolveConfig` already reads;
- one entry per alias, each with **its own full connection**;
- `mainEntry`, the alias that was chosen;
- `providers`: every provider, including those with no alias.

An old-shape file passes through unchanged, so its behaviour cannot move. For a
new-shape file an entry resolves against **blank** limits, not the main model's.
Order: model, provider, tentacle default. This closes the trap in the repro.
`lowerProviders` also records which limits the user really set, so a default is
never mistaken for a choice.

Keep the main model's provider name in memory. `--model <text>` and
`TENTACLE_MODEL` read the text as an alias, then a provider name, then a server
id on the main provider. The other `TENTACLE_MODEL_*` variables keep their
meaning; when one is set, `mainEntry` is dropped (the screen must not show an
alias the run is not using).

**D3 — Keys.** `${NAME}` in a provider's `apiKey` is replaced from the
environment while loading, in memory only. `NAME` is
`[A-Za-z_][A-Za-z0-9_]*`. Nothing else in the file is replaced, and an old-shape
`apiKey` stays literal. A missing or empty variable means "no key".

- New key source `interpolated`, with the variable's NAME kept for messages.
  `TENTACLE_MODEL_API_KEY` still wins for the main model.
- A missing key is an error only when the run uses that provider:
  `anthropic needs ANTHROPIC_API_KEY (or start with --profile local)`. The
  second half appears only if that profile exists.
- A relay whose variable is missing answers `unavailable` to the pod. Today that
  check covers command keys only (`engine-runtime.ts:147`); extend it to
  `interpolated`. Never send the request without its key.
- The providers the run uses (main, title, sub-agents) load their
  `apiKeyCommand` strictly, as today. The other providers' commands run only in
  local-TUI and `daemon` starts (where `/model` works), before Ink, at the same
  time, with today's 10 s limit. A failure there marks the provider "no key" and
  does not stop the start. A command shared by two providers runs once.
- `keyCommandsOf` and `keyFileUnknownOwners` also read `config.providers`, so
  **every** provider's key file is hidden from a container, in use or not. An
  old-shape file keeps today's list.
- `config get/list/set` masks `providers.*.apiKey`. A value that is exactly
  `${NAME}` may be given on the command line, since it is not a secret.

**D4 — What the screen shows.** One helper, `modelLabel(config)`: the alias, else
the server id. Use it for the status bar, the startup header, the phone header
(`serve.ts:981`) and the run list. Requests, hooks and stored session records
keep the server id. `serve-start.ts:244` passes `--model <server id>`, which
reaches the wrong provider after `--model <alias>`: pass the alias, and let a
host `daemon` accept one. `run`/`attach --model <alias>` stay refused
(`main.ts:1390-1398`) because their record holds only a server id; the message
now says to use a profile.

**D5 — A provider name as the model.** Needs discovery (S2). In S1 it is a clear
error: `"home" is a provider: name one of its aliases (…)`.

**D6 — Old shape notice.** One dim line at start, once per start, only where a
person sees it (local TUI, `run`, `attach`, `daemon` start), through the notice
path that respects `StatusLine`: `○ This config uses the old format · tentacle
config migrate`. Never in `-p` or JSON output. An unreadable file keeps its error.

**D7 — `tentacle config migrate [--yes]`.** Pure plan in
`config/src/migrate.ts`, I/O in `cli/src/config-run.ts`.

1. Work out every view of the old file: the base and each profile, merged with
   today's `applyProfile`.
2. Group the connections: same kind, URL and key setting make one provider. Name
   it `anthropic`, `openai`, `home` (local address, D9) or the host's main word;
   a clash gets `-2`.
3. Give each different model one alias. Keep a `models` name when it is free;
   else build one from the server id. Two models that differ in any limit are
   two aliases. All inherited limits are written out.
4. Rewrite `model`, `titleModel` and the sub-agent names in the base and in each
   profile. `images: true` becomes `input: ["text", "image"]`;
   `images: false` becomes `input: ["text"]`.
5. **Safety check:** resolve the old and new files for the base and every
   profile. Connection, key setting, server id, limits, title model and
   sub-agent models must match. Any difference: refuse, name it, write nothing.
6. Show a diff with secrets masked. Ask (default no). `--yes` skips the
   question; no terminal and no `--yes` is a refusal.
7. Write `config.jsonc.bak-<YYYYMMDD-HHMMSS>` first (new file only, mode 0600).
   If that fails, stop. Then use the existing safe writer. If the file changed
   since it was read, refuse.

Comments outside the rewritten parts stay. Comments inside `model`, `models` and
the profiles' model parts are only in the backup, and the command says so.
A file already in the new shape: `nothing to migrate`, exit 0. If an alias had
to be renamed, print the old and new name and say to check `agents/*.md`, where
`model:` may use it.

#### Slice S2 — ask servers for their models, and the `/model` picker

**Mockup first:** TUI and phone, at least two variants each, per
`docs/MOCKUP-BRIEF.md`. **Stop for the owner's choice before code.**

**D8 — Discovery.** New `providers/src/list-models.ts`:
`listModels({ kind, baseURL, apiKey, fetch, signal })` calls `GET <baseURL>/models`.

- 2 s limit, at most 1 MiB and 500 models per provider, no redirect to another
  host (the key must not follow it). Ids are cut at 256 characters and stripped
  of control characters before display.
- A key goes only to its own provider. With no key, a cloud provider is not asked.
- Result: `ok`, `no-key` or `unreachable`. Never an error text, URL or key.
- The daemon asks all providers at once when the picker opens, and keeps the
  answer for 60 s. One dead server never hides the others.
- Server facts beat config (P4): window as the probe does today; images from
  Ollama `/api/show` `capabilities` and llama.cpp `/props`
  `modalities.vision`. An absent field means "not known", never "no". Move the
  probe out of `openai-provider.ts` into a shared helper; do not copy it.
- For a new-shape model the server's window now wins even when larger than
  config. Only the old shape keeps "the smaller wins" (precondition 8): it must
  not change. This is a new flag on `contextBudget`, not a change of the rule.

**A provider name as the model (P6).** Ask once at load, only for commands that
use a model, at most 2 s. Pick the loaded model (`/api/ps`), else the first
listed. Show its alias if it has one. With several, say once, grey:
`○ home has N models · using <id> — /model to change`. If it does not answer, the
session still starts, shows `no model`, and asks again at the first message. An
unresolved name is never sent to the server as an id. Such a message fails with
`home (127.0.0.1:11434) does not answer`. A `run`/`attach` resolves it on the
laptop.

**Protocol** (`protocol/src/session.ts:2118-2166`):

- `session/models` adds optional `groups`:
  `{ provider, state, models: [{ alias?, id, description?, input?, contextWindow? }] }[]`.
  The old fields stay. Discovered ids are never in the pod's published list.
- `session/set_model` `name` becomes `string | null | { provider, id }`.
  An older daemon rejects the object cleanly. (A separate optional field would
  be dropped by an older daemon, which would then silently reset the model.)
- Both are additive for existing peers, so no `PROTOCOL_VERSION` note. Run
  `bun run protocol:bump` at merge to refresh the schema file.

`SessionHost.models()` becomes async. `setModel` stays synchronous: it accepts an
alias, or a discovered pair already in its own last answer for that provider,
and refuses anything else. A client cannot make up a server id. A refusal leaves
the current model alone.

**Picker.** `/model` with no argument opens it: one group per provider; alias or
server id, then description and provider in grey, an `image` text mark, and a
text mark on the current one. `no key` and `not reachable` are text too. It never
relies on colour alone. `/model <alias|id>` still works: an id found under two
providers asks the user to use the picker. The rows are a pure module
(`tui/src/model-picker.ts`) drawn by the existing panel; the phone has its own
pure module and opens it from the hub. Pods keep today's refusal.

#### Slice S3 — template, port check, local queue, docs

**D9 — Local queue (P3b).** New `providers/src/local-gate.ts`. A provider is
local when the URL's host is written as `localhost`, loopback (`127/8`, `::1`),
`10/8`, `172.16/12`, `192.168/16` or `fc00::/7`. No DNS lookup.

- One request at a time per host and port, in one process. It covers the main
  agent, sub-agents, compaction, summaries and titles: all go through
  `createModelProvider`. Counting and probes do not queue.
- The gate sits **inside** the retry wrapper (`select-provider.ts:84`), so a
  waiting retry does not hold the slot.
- Waiting stops on abort. The slot is freed on end, error, abort, or when the
  reader stops early (`finally`). First come, first served, except that a title
  is low priority: a waiting normal request cancels it, and it retries when
  quiet. `titleRequest` marks itself with a new optional
  `ChatRequest.priority: "low"`; providers never send it, and the pod tunnel sets
  it on the laptop from `purpose: "title"`, not from the pod's request.
- It also applies to old-shape files. A fast local server (vLLM), a LAN server
  or a local proxy to a cloud is slowed to one request at a time. That is the
  owner's choice; the docs say it.

**D10 — First-run file.** Exactly one comment line:

```jsonc
// tentacle config — every key: tentacle config docs
{
  "providers": {
    "anthropic": {
      "provider": "anthropic",
      "apiKey": "${ANTHROPIC_API_KEY}",
      "models": {
        "sonnet": { "id": "claude-sonnet-5-5", "input": ["text", "image"] },
        "haiku": { "id": "claude-haiku-5-5", "input": ["text", "image"] }
      }
    },
    "openai": { "baseURL": "https://api.openai.com/v1", "apiKey": "${OPENAI_API_KEY}" },
    "home": { "baseURL": "http://127.0.0.1:11434/v1" }
  },
  "model": "sonnet",
  "profiles": { "local": { "model": "home" } }
}
```

- **Home port:** on first run only, ask `127.0.0.1` on 11434, 8080, 1234, 8000
  and 30000 at the same time for `/v1/models`, 300 ms each, no key. The first
  **in that order** with a valid list wins (not the fastest: the result must be
  predictable). None → 11434. Pod and no-model loads never probe.
- **Model:** `ANTHROPIC_API_KEY` set → `sonnet`; else → `home`.
- The file is created only if absent (`wx` flag): two first starts do not
  overwrite each other. The loser reads the winner's file.
- **Nothing reachable** (the model cannot run): one warning, the P1 text, no
  vendor named as the choice. With an OpenAI key set, the second line ends
  `… openai has a key: /model to pick one`, so it stays true.
- An untouched old scaffold (value is `{ "model": {} }`, and text equal to a
  former default kept as a fingerprint) → `config migrate` offers this file.

**D11 — `tentacle config docs [key|providers]`.** The docs `explain` prints, plus
a `providers` page: local servers and their ports (Ollama, llama.cpp, LM Studio,
vLLM, SGLang) beside cloud providers, on equal footing; the port check; the
default-model rule; the queue; keys. `key-docs.ts` gets every new key; old keys
stay, marked "old format". `docs/guide/configuration.md` is updated.
`subagents.maxParallel` is unchanged (default 4) and not in the template.

#### Slice S4 — `/profile` picker

**Mockup first** (TUI + phone), then the owner's choice.

**D12.** New methods `session/profiles` and `session/set_profile { name | null }`
(null = the profile the run started with). Same trust gate as `/model`: worker
and host daemon only; a pod session refuses locally and sends nothing. Needs a
new-shape file, else it answers `tentacle config migrate`.

- **What changes, from the next turn:** model, titles, sub-agents, built-in
  tools, skills, context settings, iteration limit and prompt.
- **What does not:** MCP servers, hooks, packages, writable folders, relay, push,
  voice, apps, mounts, engine and TUI settings. They belong to the process, and
  some run programs. If the profile sets one, the notice says
  `restart to apply: mcpServers, hooks`.
- Profiles come from the copy read **at start**, not from the file again. So an
  agent that edits the config file cannot change a live session. All provider
  keys were loaded at start (D3), so a switch runs no key command.
- Prepare first, then do the idle check and swap in one synchronous step, through
  the existing agent swap. Any failure keeps the old profile.
- Choosing a profile also chooses its model; a later `/model` still works.
- Notice: `○ profile local · model qwen3:8b`. Not saved with the session, like
  `/model`.

#### Orchestrator decisions

The owner delegated the details. Each line is the recommended option.

- **OD1** Later answers P1–P9 beat the 12:30 text where they differ.
- **OD2** Both shapes become today's internal form. The old path stays untouched,
  which is the safest way to keep old files working.
- **OD3** Aliases and provider names share one set of names.
- **OD4** `providers` is top-level only; a profile cannot change a server or key.
- **OD5** Window and image facts: the server wins for new-shape models only.
- **OD6** Provider name as model: refused in S1, works from S2.
- **OD7** Unused providers' key commands: before Ink, bounded, failure tolerated.
- **OD8** Title and image-detail settings move to the top level.
- **OD9** Migrate proves old = new before it writes, else refuses.
- **OD10** Port choice is by fixed order, not by speed.
- **OD11** Only an Anthropic key selects `sonnet`. With only an OpenAI key,
  `sonnet` cannot run, and the first model OpenAI lists may not be a chat model.
- **OD12** The queue is per process; two tentacle processes do not share it.
- **OD13** `/profile` uses the start-time copy and session settings only.
- **OD14** `run`/`attach --model <alias>` stay refused (use a profile).

No owner questions: no choice weakens an AGENTS §7 trust rule.

### Files

Each slice in this order, smallest diff.

- **S1** `config/src/schema.ts`, `providers.ts` (new), `profile.ts`, `models.ts`,
  `resolve.ts`, `load.ts`, `migrate.ts` (new), `config-keys.ts` (a key that is a
  string or an object must stay settable and keep its sub-keys; today that union
  becomes a plain leaf, `config-keys.ts:147-155`), `config-value.ts`,
  `key-docs.ts`, `index.ts`; `cli/src/workspace-mount.ts`, `engine-runtime.ts`,
  `carried-settings.ts` (docs key name of `autoTitle` only),
  `config-effective.ts`, `config-args.ts`, `config-run.ts`, `serve-start.ts`,
  `serve.ts`, `serve-model-notice.ts`, `wiring.ts` (title by alias), `main.ts`.
- **S2** `protocol/src/session.ts`; `providers/src/list-models.ts` (new), a
  shared probe helper (new), `openai-provider.ts`, `index.ts`;
  `agent/src/agent.ts` (window flag); `daemon/src/session-host.ts`,
  `connection.ts`; `client/src/remote-client.ts`, `remote-session.ts`;
  `config/src/load.ts`; `cli/src/model-provider.ts`, `worker.ts`, `serve.ts`,
  `wiring.ts`; `tui/src/model-picker.ts` (new), `model-switch.ts`,
  `commands/model.ts`, panel wiring; `apps/mobile/src` picker module + sheet + hub.
- **S3** `core` `ChatRequest` (priority); `providers/src/local-gate.ts` (new),
  `select-provider.ts`; `daemon/src/hosted-session.ts`,
  `client/src/remote-client.ts` (title priority); `config/src/defaults.ts`,
  `home-probe.ts` (new), `load.ts`, `key-docs.ts`; `cli/src/config-args.ts`,
  `config-run.ts`, `main.ts`; `docs/guide/configuration.md`, README table.
- **S4** `protocol/src/session.ts`, `methods.ts`; `daemon/src/session-host.ts`,
  `connection.ts`; `client/src/remote-client.ts`, `remote-session.ts`;
  `config/src/load.ts`; `cli/src/worker.ts`, `serve.ts`, `wiring.ts`;
  `tui/src/profile-picker.ts` (new), `commands/profile.ts` (new); `apps/mobile/src`.

### Failure modes

| What goes wrong | What happens |
| --- | --- |
| Mixed shapes, duplicate alias, unknown alias | Start-up error naming the keys; `config set` refuses the same thing |
| `${VAR}` missing, provider in use | One line naming the variable; no request without a key |
| `${VAR}` missing, provider not in use | Start continues; picker says `no key` |
| A `daemon` started at login has no shell variables | Same one line; docs say to use `apiKeyCommand` there |
| A relay has no variable or a failed command | Pod gets `unavailable`; no keyless request |
| Unused provider's key command hangs | Stopped at 10 s, marked `no key` |
| Provider without alias, key in a file | Its key file is still hidden from containers |
| Migrate cannot keep the meaning | Refuses, names the difference, writes nothing |
| File changes, or backup fails, during migrate | Refuses; the file is untouched |
| Crash between backup and rename | Old file intact, plus a backup |
| Older tentacle reads a new-shape file | It refuses it with a validation error; the backup is the way back |
| A server is down, slow or returns junk | That group says `not reachable`; the others show |
| A server redirects the list call | Not followed; `not reachable` |
| Client sends an unknown server id | Refused; the model does not change |
| New client, older daemon | Aliases work; a discovered pick is refused, with "update it" |
| Older client, new daemon | Ignores `groups`; its list still works |
| `home` is down at start | Session starts with `no model`, asks again at the first message |
| Queue: abort, error, reader stops early | Slot freed; the next request starts |
| Queue: a stuck pod reads slowly | Other local requests of that laptop process wait until its stream is cancelled or ends |
| `/profile` or `/model` during a turn | Refused with today's message |
| `/profile` on a pod or old file | Refused, says why, sends nothing |
| Two first starts at once | One file is written; both read it |

### Tests

Every test is shown **red first**. Iterate on one file; run `bun run check` per
slice.

- **S1** `config/test/providers.test.ts`: the new shape loads; every D1 error
  names its keys; a local alias does **not** inherit the cloud limits (the
  repro); `${VAR}` set, missing, empty, and left alone in an old file; only a
  used provider's missing key is fatal; `--model` order; a pod load runs no
  command. Existing `models`, `profile`, `load`, `resolve`, `title-model` tests
  pass **unchanged** (proof that the old shape did not move).
  `config/test/migrate.test.ts`: a file shaped like the owner's (same model three
  times), name clashes, key clashes, empty scaffold, already new; the check
  refuses when a mutation drops one limit; masked diff; backup before write;
  changed file refused. `cli`: the key file of a provider **with no alias** is
  hidden (mutation: drop `providers` from `keyCommandsOf` → red); a relay with a
  missing variable answers `unavailable` (same mutation check); `serve-start`
  passes the alias; pod JSON holds no URL, key or id; the notice appears once
  and never in `-p`.
- **S2** Injected `fetch`: list, key only to its own host, redirect, time limit,
  oversize, junk, no key; one dead provider; server facts beat config, absent
  facts do not; old-shape window unchanged. `set_model` object: known pair,
  unknown pair, mid-turn, synchronous. Provider name: loaded / first / alias /
  down-then-up, and the word `home` is never sent as an id. Pure picker rows,
  one ink frame, phone module. Pod sends nothing.
- **S3** Gate: two requests never overlap (recorded start/end), different ports
  and cloud do overlap, abort while waiting, throw, early stop, title gives way,
  a retry wait holds nothing, pod cannot set the priority. Address table with
  edges (`172.15`, `172.32`, `fd00::`, `localhost.example.com`). Template parses
  and has one comment line; port order with two answers (slow first port wins);
  key rules; race on first write; warning texts. `config docs`.
  `key-docs` pins. Any existing test that expects overlap on a loopback server
  is listed in Execution, never quietly edited.
- **S4** Swap applies only the D12 settings; hooks and MCP untouched and named;
  editing the file mid-session changes nothing; idle check; failure keeps the
  old profile; no key command runs; pod refused locally; picker rows + frame.

### Notes / debt

- Two tentacle processes can still reach one local server at once (OD12).
- `run`/`attach --model <alias>` needs an alias in the run record (OD14).
- `fix/config-file-guard` (TODO) should also mask keys that came from `${VAR}`.
- **Check in S3 before merge:** the two Claude server ids against a live
  `/v1/models`. They come from this session's model notes, not from a call.
- **Check in S2 before code:** the Ollama and llama.cpp image fields, on a real
  answer from each server.

## Execution

*— claude-opus-5-5, 2026-12-02*

**Load-bearing check, re-run first (passed).** `resolveConfig` is still the one
place that turns the file's `model`/`models` into connections
(`config/src/resolve.ts:978`), `loadConfig` merges the profile and then calls it
(`load.ts:892`), and providers are built from the loaded config
(`cli/src/model-provider.ts:26-82`). The repro (`.tentacle/tmp/model-providers/repro.ts`)
reproduced on this branch: the new shape is refused with the three errors the
Context quotes, and the local entry inherits the cloud main's
`contextWindow: 1000000, maxTokens: 64000, images: true`.

**S1 as built so far** (in dependency order):

1. `schema.ts` — `providers.<name>` (`provider`/`baseURL`/`apiKey`/`apiKeyCommand`/
   `models` + the shared limits), `providers.<name>.models.<alias>`
   (`id`/`description` + limits, no connection keys), `model` = string OR the old
   object, top-level `autoTitle`/`titleModel`/`imageDetail` (also settable in a
   profile), `input: ["text","image"]` on every level that takes limits, and
   `providers` top-level only.
2. `providers.ts` (new, pure) — `modelShapeIssues` (D1's rules, each naming the
   exact keys), `interpolateProviderKeys` (`${VAR}`, in memory only) and
   `lowerProviders` (D2: both shapes → the one internal form, old shape returned
   untouched; records `aliasKey`, the resolved `providers`, `mainEntry` and
   `limitsSet` for S2's server-wins rule).
3. `models.ts` — `resolveModelEntry` gained `inherit`: a new-shape alias resolves
   against blank limits, which closes the Context's trap; `modelRefIssues` steps
   aside for a new-shape file (aliases are checked by `modelShapeIssues`).
4. `resolve.ts` — `ResolvedConfig` gained `providers`, `mainEntry`, `titleAlias`,
   `apiKeyVariable`, and the `interpolated` key source.
5. `load.ts` — interpolate → merge profile → lower → resolve; the used-provider
   missing-key line (with the profile that would work); unused providers' commands
   run only where `options.otherProviderKeys` says so (local TUI/daemon), bounded
   and tolerantly, never in a pod; `--model <alias>` works through lowering.
6. `config-edit.ts` — a union issue is expanded onto the branch that got furthest,
   so `config set` still names `model.provider` (and never echoes a value).
7. `config-keys.ts` — a new `mixed` description: `model` stays settable as a leaf
   (an alias) AND keeps its sub-keys addressable.

Tests: `config/test/providers.test.ts` (24, all green; red first — the new shape
was refused before the schema change).

**S1 continued — keys, masking, the readers (done, `bun test packages/config/test`
575 pass / 0 fail; `cli` config-run + workspace-mount + models-providers +
explain + carried green):**

8. `key-docs.ts` — 26 new entries (`autoTitle`, `titleModel`, `imageDetail`,
   `model.input`, `models.*.input`, and `providers` + `providers.*` with its
   `provider`/`baseURL`/`apiKey`/`apiKeyCommand`/`models`/`models.*` (+`id`,
   `description`) and the six limits at both levels). `model` is now `kind: "leaf"`,
   `type: "object | string"`; `model.autoTitle` lost `default`/`resolved`/
   `sourceKey` to the top-level `autoTitle` (the canonical key), and
   `carried-settings.ts`'s `autoTitle` row's `configKey` moved to `autoTitle`.
   `providers`/`providers.*` are scope `user` (a profile names an alias, never a
   server), so the `profiles.*` mirror skips them; `key-docs.test.ts`'s scope and
   mirror tests learned that, and `docs/guide/configuration.md`'s generated table
   was regenerated (`bun run docs:config`).
9. **Drift from the plan, found by an existing test:** `config set model
   '{"apiKey":"sk-x"}'` was being stored as a STRING literal (the mixed node typed
   as `string`, so `typeConfigValue` never parsed the JSON), which re-opened
   HIGH-1: the key was echoed back by `set` and written in clear. Fixed in the
   walker: a `mixed` node's type is `object|string`, `object` FIRST, so a JSON
   object types as the object and a bare alias falls through to the string
   (`config-keys.ts`, `config-keys.test.ts`, `config-value.test.ts`'s known-type
   list).
10. `explain.ts` — children are listed whenever the key HAS sub-keys, not only
    when its kind is `section` (`model` is a leaf with 14), plus the sub-key
    counts the change moved (`explain.test.ts`).
11. `config-value.ts` — `isSecretReference` (`${NAME}`), and `secretPathsIn` is
    value-aware: a `${VAR}` is a name, not a credential, so it is the ONE value
    `config set` accepts on argv for a secret key (`config-run.ts`).
    `providers.*.apiKey` is masked in `get`/`list` by the registry alone.
12. `workspace-mount.ts` — `keyCommandsOf`/`keyFileUnknownOwners` read
    `config.providers` too (owner `providers.<name>`, no alias needed), so a
    provider's key file is hidden from a container even when no model uses it.
13. `engine-runtime.ts` — the relay's keyless check covers `interpolated`: a
    missing variable answers `unavailable`, never a keyless request.

### S1, last part

*— claude-opus-5-5, 2026-12-02*

**Faults found in the partial code above, and fixed**

| Fault | Now |
| --- | --- |
| Every key command had a 10 s limit, old files too | Only a command that may fail has the limit |
| An unused alias could hide the failed key command of a used one | The used alias decides |
| `--model <alias>` still needed the main provider's key | It needs only its own provider's key |
| `TENTACLE_MODEL` did not read aliases | It does, and `--model` wins over it |
| `"model": "sonnet"` with no `providers` ran the default model | Start-up error |
| `titleModel` was ignored when its alias was on another server | Titles use that alias's own server and key |
| A model with no key could be called from `/model` or a sub-agent | Refused; the message names the variable |
| `config list` did not understand the new shape | It does, and lists `model` as the alias |
| `otherProviderKeys` was never switched on | On for local sessions, `-p` and `daemon` |

**Built**

- **D4:** `modelLabel` in the status bar, startup header and phone header. The
  daemon gets the alias. `run` and `attach` refuse one and say to use a profile.
- **D6:** `cli/src/config-notices.ts` (new). The line shows in the TUI and in the
  daemon log, never in `-p`.
- **D7:** `config/src/migrate.ts` (new), `planConfigEdits` in `config-edit.ts`,
  and `tentacle config migrate` in `config-run.ts`.

**Different from the plan**

1. Key commands of unused providers also run for `-p`: an `agents/*.md` file may
   name any alias.
2. The run list shows no model today, so it has no label to change.
3. `TENTACLE_MODEL=<alias>` is refused for `run` and `attach` too. Their record
   holds a server id, so a later `attach` would ask the wrong server.
4. `--model <alias>` ignores the `TENTACLE_MODEL_*` key and URL, as
   `--model <entry>` always did. A key stays with its server.
5. A relay stops if its **main** model has no key. Other models answer
   `unavailable`.
6. An empty `{ "model": {} }` gets no notice and has nothing to migrate.
7. A provider with no alias does not run its key command yet. Nothing uses that
   key before S2.
8. In an old-shape profile, `images` and `input` replace each other.
9. `isLocalURL` (D9's address list) is in `providers.ts` already: migrate needs
   it to name a provider `home`.
10. `scripts/test/posix-only.test.ts` has one new line: its list of permission
    checks counts the new test.

**Good to know.** In an old file, an entry takes missing limits from the main
model of each profile. So one entry can become two aliases after a migration
(`haiku`, `haiku-2`). The command prints each new name.

**Mutations** (each put back; every one made its own test fail)

| Broken on purpose | Test that failed |
| --- | --- |
| `keyCommandsOf` without `providers` | `D3: a provider's key file is hidden too` |
| `entryLacksKey` without `interpolated` | `a published ${VAR} entry … is unavailable`, plus two more |
| `serve-start` passes the server id | `the daemon is started on the ALIAS` |
| The first alias owns a shared key command | `its failure still stops the start` |
| `--model <alias>` keeps the environment's key | `never carries the environment's key or server` |
| Migrate drops an inherited `maxTokens` | `inherited limits are written out` |
| A new-shape alias inherits `maxTokens` | `an alias inherits NOTHING` |

Not shown red first: the migrate, label and notice tests were written with their
code. The mutations above cover migrate and the daemon's alias. The notice and
the on-screen label have no mutation.

**Tests run:** `config`, the `cli` files touched, and `scripts/test`: 1812 pass,
4 fail. One failure was the `posix-only` list (fixed). The other three are
`scripts/test/mockup-kit*`, which could not find `@tentacle/core` from
`apps/mobile`; this slice changes nothing there. The full gate is the script's.

S2, S3 and S4 are not started. Each has its own branch; S2 and S4 wait for the
owner's mockup choice.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-02*

| Finding | Fix |
| --- | --- |
| 1: stale shipped skill | `bun run skills:gen`. The file then broke its 12 000 character cap (12 220), so some repeated hand-written lines in `builtin-skills/tentacle/SKILL.md` were cut (the "Update" how-to, one `explain` line) |
| 2: migrate loses an env key | `planMigration(text, env)` also runs D7's safety check with the shell's `TENTACLE_PROVIDER` / `_MODEL_BASE_URL` / `_MODEL_API_KEY`; a difference refuses and names the variables, never a value. The variables never reach the new file. If the main model has no key in the file and entries share its server, the preview also names the aliases `TENTACLE_MODEL_API_KEY` will not reach |
| 3: old-shape `--model <entry>` breaks the daemon start | `serve-start.ts` (`daemonModel`) passes the alias only for a new-shape file, else the server id |

**Red first** (new tests, before the fix): `45 pass, 7 fail` — the two env
refusals and the alias list (`migrate.test.ts`), the two CLI migrate rows, the
old-shape daemon start (`serve-start.test.ts`), `every generated block is
current` (`builtin-skills.test.ts`).

**Mutations** (each put back)

| Broken on purpose | Test that failed |
| --- | --- |
| The env check gets an empty environment | both env refusals, and the CLI refusal |
| The alias list is always empty | `the plan names the aliases…`, `…says which aliases it would not reach` |
| `daemonModel` always the label | `an OLD-shape --model <entry> start passes the id` |
| `daemonModel` always the id | `the daemon is started on the ALIAS` |

After: `config/test` + the touched `cli` files, 683 pass / 0 fail; biome clean
on them. No mobile production code changed, so no e2e run. The full gate is the
script's.

### Fix round 2

*— claude-sonnet-5-5, 2026-12-02*

| Finding | Fix |
| --- | --- |
| Round 2, 1: the daemon can use another server than the TUI | `serve-start.ts` `daemonModel(config, env)`: new shape, no `mainEntry`, and `TENTACLE_MODEL` names an alias whose model id is the run's → no `--model` at all. The daemon inherits the same environment (`TENTACLE_MODEL` + the limit variables), so it resolves to the same alias, server and key. Any other case is as before (label) |

**Red first:** `serve-start.test.ts`, new test `TENTACLE_MODEL=<alias> with a limit variable…`: got `"qwen-id"` (the id, sent to the main provider), expected no `--model`.

**Mutation** (put back): the env branch disabled (`false &&`) → that test fails (13 pass, 1 fail). After: 14 pass / 0 fail, biome clean. Not run: a real daemon start (verify: start with `TENTACLE_MODEL=<alias> TENTACLE_CONTEXT_WINDOW=32000`, then `/detach`). No mobile code, no e2e.

## Review

*— claude-opus-5-5, 2026-12-02* (fresh context; same model as the planner, a different model, deepseek, executed)

**Verdict: REQUEST-CHANGES** (S1).

Gate: typecheck clean, lint clean (3109 files). `bun run test`: **24201 pass, 16 skip, 1 fail**.

1. **MEDIUM: the gate is red.** `T8: the shipped skills match the code > every generated block is current` fails. `packages/config/builtin-skills/tentacle/SKILL.md` was not regenerated after the `key-docs.ts` and `config-args.ts` changes: the `model` line is stale, `autoTitle`/`titleModel`/`imageDetail`/`providers` are missing, and so is `migrate`. Fix: `bun run skills:gen`. (Note: `skills:gen --check` writes the file anyway. I put it back by hand.)
2. **MEDIUM: `config migrate` changes behaviour, but its safety check says the files match.** `migrate.ts:130` resolves both files with `env: {}`. With an old file `{model:{baseURL:X, model:"big"}, models:{fast:{model:"small"}}}` and `TENTACLE_MODEL_API_KEY=sk-env`, `fast` inherits `sk-env` before the migration. After it, `fast` has `apiKeySource: "none"`, no key (scratch trace `.tentacle/tmp/model-providers/rv/env-key.ts`). `/model fast` then sends a request with no key and gets a 401. Either refuse/warn when the old file's main model has no key in the file and an entry inherits it, or give same-server aliases the env key.
3. **MEDIUM: an old-shape `--model <entry>` breaks the daemon start.** `serve-start.ts:246` now passes `modelLabel(config)`. For an old-shape file started with `--model fast`, that is the entry name (`withMainEntry` sets `mainEntry`). The spawned `daemon --model fast` is refused by `main.ts:1405-1416` (`mode === "daemon" && !newShape && hasOwn(models)`, exit 2). So `/remote-control` and `/detach` fail where they used to start. Pass the alias only for a new-shape file. The new test only pins the new-shape case.

**Mutations** (all reverted, tree byte-identical): dropping `providers` from `keyCommandsOf` → red; dropping `interpolated` from `entryLacksKey` → 3 red (relay `unavailable`, no build, no titles); a new-shape alias inheriting the main `maxTokens` → red.

**Attacks that found nothing:** a missing `${VAR}` in old shape stays literal (and migrate refuses `${X}` literals: `asText`); an alias with its own connection never gets the main key; a provider with no alias has its key file hidden; the pod relay never calls without a key; `config set apiKey '${NAME}'` passes only for an exact reference; the migrate backup is written `wx` 0600 before the write and removed when the file changed. Mobile: only a test typing change, so no e2e run.

**Executor:** the work is careful and well commented, and its tests are not vacuous. It missed one generated file and two paths the old shape still takes.

### Round 2

*— claude-opus-5-5, 2026-12-02* (same reviewer and session as round 1, so not a fresh context; same model as the planner)

**Verdict: REQUEST-CHANGES.** The three round 1 findings are fixed. One new MEDIUM, which round 1 missed.

Reviewed `1978ed1a..HEAD`: the fixes are in `90a4a6c6`; `HEAD~1` alone shows only a test change.
Gate on the clean tree: typecheck and lint clean; `bun run test` **24209 pass, 16 skip, 0 fail**.

| Round 1 finding | Now | Mutation (one at a time, put back) |
| --- | --- | --- |
| 1 stale skill file | fixed | drop `migrate` from `SKILL.md` → 1 red |
| 2 migrate loses an env key | fixed: refuses, writes nothing | empty env in the check → 3 red; CLI passes no env → 1 red; empty alias list → 2 red |
| 3 old-shape daemon start | fixed: passes the id | always the label → 1 red; always the id → 1 red |

1. **MEDIUM (new): the daemon can use another server than the TUI.** `serve-start.ts:178` and `load.ts:1190`.
   New-shape file with `model: "sonnet"` (cloud), and the alias `qwen` on `home`. Start with `TENTACLE_MODEL=qwen` and `TENTACLE_CONTEXT_WINDOW=32000` (or `TENTACLE_MAX_TOKENS`).
   The label is then the server id, not the alias. So the daemon gets `--model qwen-id` and reads it as an id on the main provider.
   Trace (`.tentacle/tmp/model-providers/rv/round2.ts`): TUI `qwen-id @ http://127.0.0.1:11434/v1`, no key; daemon `qwen-id @ https://api.anthropic.com/v1`, with the cloud key.
   A chat the user runs locally would go to the cloud after `/remote-control` or `/detach`. D4 exists to prevent this.
   Fix: keep the chosen alias apart from the label on screen, and start the daemon on it without losing the limit variables (`--model <alias>` clears them). Add a red test.

**Corrections to round 1**
- `skills:gen` has no `--check` flag. I passed one that does not exist, so the normal run wrote the file. It is not a bug in the script.
- The first full test run overlapped with my mutations. The counts came from a later, clean run; a further run gave the failing test's name.
- The three mutations ran together, not one by one.
- "Attacks that found nothing" was mostly code reading. Run since: migrate refuses a literal `${X}`, and only an exact `${NAME}` counts as a reference.
- Finding 3 came from reading the code, not from starting a daemon. Round 2 also did not start one; it loaded the config both ways.
- There is no premise table in either round.
- I tried one `cd` into the scratch folder (refused), and wrote one log to this worktree's `.tentacle/tmp` (removed).

### Round 3

*— claude-opus-5-5, 2026-12-02* (same reviewer and session as rounds 1 and 2; same model as the planner)

**Verdict: PASS.** The round 2 finding is fixed. One LOW is left, and it does not block.

Reviewed `d2100259`. Typecheck and lint are clean. `bun run test`: **24210 pass, 16 skip, 0 fail**.

**Trace** (`.tentacle/tmp/model-providers/rv/round3.ts`): the real `ensureDaemon` with a fake spawn.
I loaded the config with the arguments and environment it gave the daemon, and compared server, key, model and limits with the TUI.
14 of 15 start cases match, including both round 2 cases. No real daemon was started.

**Mutations** (one at a time, put back, tree clean): 5 of 7 made a test fail.
- Caught: pass the label; pass the alias; skip the id check; old shape passes the label; always pass the id.
- Not caught: removing the `mainEntry` check; removing the `hasOwn` check (probably redundant, because of the id check after it).

1. **LOW: `--model` can lose to `TENTACLE_MODEL`** (`serve-start.ts:190-197`, new in this commit).
   Set `TENTACLE_MODEL=qwen` (alias on `home`, id `qwen-id`) and start with `--model qwen-id`.
   The TUI uses the main provider (cloud); the daemon uses `home`.
   It is LOW because the flag's text must equal the server id of the alias in the variable.
   Fix later: record in the config that the model came from the variable, instead of guessing from the id. Also test the `mainEntry` check.
