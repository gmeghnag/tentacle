# feat/model-providers-s3 — First-run file, port check, local queue, docs

> **Status:** implementation (APPROVED: the owner delegated the details; no choice weakens an AGENTS §7 trust rule)
> **Type:** feat · **Branch:** `feat/model-providers-s3`
> **Size:** L · **Blast:** load-bearing (every model request, the config file) · **Suited:** strong model; fresh-context Opus review
> **Changelog:** extend the one bullet in `changelog.d/model-providers.changed.md` (still unreleased: `CHANGELOG.md` does not contain it)

## Context

*— claude-opus-5-5, 2026-12-02*

S1 is merged (`afc55cb0`). It added the new config shape: `providers`, and one
short name (alias) per model. The parent doc is `docs/feat/model-providers.md`;
its D9, D10 and D11 describe this slice. Owner answers P1–P9 are in
`extras/model-providers.txt`. S2 and S4 (the pickers) wait for the owner's
mockup choice and are **not** built here.

This slice builds four things:

1. **A queue for local servers.** One request at a time.
2. **A short first-run config file.**
3. **A port check** that finds a model server on this computer.
4. **`tentacle config docs`.**

### The plan and the code disagree

**The planned first-run file does not load.** It uses `home`, a provider name,
as a model. S1 refuses that until S2 (D5 of the parent doc,
`config/src/providers.ts:155-178`). The `local` profile is checked too, so even
`"model": "sonnet"` fails.

**Fix:** the part of S2 that turns a provider name into a real model moves here
(S3-A below). It needs no mockup: it runs at start, and has no picker and no
protocol change.

**Repro** (2026-12-02, this branch; scripts in
`.tentacle/tmp/model-providers-s3/`). `repro.ts` parses the planned file with
`FileConfigSchema.safeParse`. `overlap.ts` sends three requests through
`createModelProvider` to `http://127.0.0.1:11434/v1` with a fake `fetch` that
takes 50 ms. It also pauses a generator at `yield`, then aborts its signal.

```text
template model=sonnet: [ "profiles.local: \"home\" is a provider: name one of its aliases (it defines none)" ]
template model=home:   [ "\"home\" is a provider: name one of its aliases (it defines none)" ]
requests open at once, same local server: 3
paused reader, signal aborted, finally ran: false
```

The last line matters: `finally` alone is **not** enough to free a queue slot.

## Implementation

*— claude-opus-5-5, 2026-12-02*

**APPROVED.**

### Load-bearing assumption

**Every model request to a server is made by a provider from
`createModelProvider`, so one queue there covers them all.**

- It is the only place that builds a provider class
  (`providers/src/select-provider.ts:61-84`).
- Its callers are `cli/src/model-provider.ts` (main, aliases, titles,
  sub-agents) and `cli/src/engine-runtime.ts:121-137` (the pod tunnel).
- All `.stream(` calls end there: `agent/src/agent.ts:1854` and `:2255`,
  `agent/src/compact.ts:71`, `daemon/src/hosted-session.ts:5507`,
  `client/src/remote-client.ts:5350` and `:5562`.

### Preconditions

1. **No deadlock with sub-agents.** A round reads the whole answer before tools
   run (`agent.ts:1854` collects the calls). Nothing holds a slot while it waits
   for another request.
2. **The retry wrapper is outermost** (`select-provider.ts:83`). Its wait comes
   after the inner stream has failed (`retry.ts:199-250`). A queue inside it is
   therefore free during that wait.
3. **The retry wrapper passes unknown errors through** (`retry.ts:205-212`).
4. **Pod input is filtered.** The peer parses every request with the schema
   (`transport/src/peer.ts:341`). `WireChatRequestSchema` has no priority
   (`protocol/src/model.ts:88-104`), so a pod's value is dropped.
5. **A lost link aborts its requests** (`peer.ts:259-262`). The chunked path
   passes that signal on (`remote-client.ts:5562-5565`). **The batch path does
   not** (`remote-client.ts:3968`, `:5344-5352`).
6. **A title has 30 s and two tries** (`session-title.ts:25-29`). The clock
   starts before the request (`hosted-session.ts:5500-5503`), so queue time
   counts against it today.
7. **`isLocalURL` exists** (`config/src/providers.ts:551-567`). It is already the D9 address
   list. `providers` must not import `config`: today config depends only on
   `core` and `exec`.
8. **The first-run file is written by every command** except pod daemons, `ps`
   included (`main.ts:1378`, `load.ts:860-868`).
9. **Key order.** `apiKeyCommand` runs after `resolveConfig` (`load.ts:~986`).
10. **`--model <text>` reads alias, provider, then server id**
    (`providers.ts:588-603`). `run` and `attach` refuse an alias because their
    record holds only a server id (`main.ts:1400-1418`).
11. **Test safety.** The test guard removes `TENTACLE_*` but not
    `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (`scripts/test-env-guard.ts`).

### Design

Build in this order: S3-A, S3-B, S3-C, S3-D. Each step ends green.

#### Orchestrator decision O-split (2026-12-02 16:40) — this branch is S3-B only

Review round 1 F1 (S3-A/C/D not built) is resolved by a SPLIT, as the review offered: this
branch ships **S3-B (local queue, D9) only**. S3-A, S3-C and S3-D move unchanged to
`feat/model-providers-s3b`, queued after this merge; their plan text below stays as the
source for that task. A reviewer judges this branch against S3-B alone; F1 is closed by
this decision, not by code.

*— claude-opus-5-5 (orchestrator), 2026-12-02*

#### S3-A — A provider name as the main model

Allowed only for the main model: `model` in the file or a profile, `--model`, and
`TENTACLE_MODEL`. `titleModel` and sub-agent settings still need an alias.

**Ask the server.** New `providers/src/list-models.ts`:
`listModels({ kind, baseURL, apiKey?, fetch?, signal? })` calls `GET <baseURL>/models`.

- 2 s limit and 1 MiB limit. Redirects are refused, so the key cannot follow one.
- At most 500 ids, cut at 256 characters, control characters removed.
- Anthropic servers get their own key and version headers.
- Answer: `{ kind: "ok", ids }` or `{ kind: "unreachable" }`. Never an error
  text, URL or key. A list of nothing is `ok` with no ids.
- With several ids on a **local** OpenAI-type server, ask `<root>/api/ps` too and
  take the first loaded model that is in the list. Otherwise take the first id.
- S2 extends this file. Do not write a second one.

**When.** `loadConfig` gets an injected `resolveModel` option (the CLI passes
`listModels`; `config` does not import `providers`). It runs only for commands
that use a model. Pod and no-model loads never ask.

- The key comes first. Run the provider's `apiKeyCommand` through a copy of
  `runCommand` that remembers its answer, so it still runs once.
- A missing `${VAR}` gives S1's line: `openai needs OPENAI_API_KEY`. Extend
  `missingProviderKeyIssue` and `profileWithKey` (`load.ts:1232-1300`): today
  both know aliases only, so `--profile local` would never be suggested.
- If the id belongs to one of that provider's aliases, the run uses that alias
  and its limits. Else it uses the provider's shared limits.
- If `TENTACLE_PROVIDER` or `TENTACLE_MODEL_BASE_URL` is set and no model id is
  given, refuse: `"home" is a provider name, and <VARIABLE> changes its server:
  set TENTACLE_MODEL too`. Never send a key to a changed server to ask.
- New in-memory field `mainProvider: "home"`. An unknown model has `model: ""`
  with the full connection kept. `withRunModel` clears this state.

**When the server does not answer:**

| Start | What happens |
| --- | --- |
| Terminal screen (TUI), `--plain`, `daemon` | Starts and shows the warning. Each message asks again. |
| `-p`, `run` | One line, exit 1: `home (127.0.0.1:11434) does not answer` |
| `attach` and the relay | Use the server id in their record. No record: the line above |
| Moving a session to a pod (hop) | Ask again first; no answer: refuse the move with the line above |

**Asking again** is a small provider in `cli/src/model-provider.ts`
(`configuredModelProvider` returns it when `model` is empty). One question at a
time is shared by all callers; a failure is not remembered. Once it has an id it
builds the normal provider and keeps it. An empty id is never sent to a server.

**On screen.** `modelLabel` shows the alias, else the server id, else the address
(`127.0.0.1:11434`). The address stays true after a late answer; S2 will refresh
it. Never the word `home` (P6). With several models, one grey line:
`○ home has N models · using <id>`. S2 adds `/model to change` when that works.

**Do not reach the wrong server** (the fault S1 fixed twice):

- `serve-start.ts` `daemonModel` passes the alias, else **the provider name**. It
  never passes the discovered id, which the daemon would look up on its own main
  provider. If `TENTACLE_MODEL` chose the name, it passes nothing, as for an alias.
- `run` and `attach` refuse `--model home` and `TENTACLE_MODEL=home`, with
  today's alias message (`main.ts:1407-1418`). In a profile or the base file it
  works.

#### S3-B — Local queue (D9)

New `providers/src/local-gate.ts`, used in `createModelProvider` **inside** the
retry wrapper, only for a local address. It forwards `id`, `countTokens`,
`maxOutputTokens` and `serverContextWindow`; those do not queue.

Move the address check to `core` so `config` and `providers` share it; `config`
re-exports it. Same address list as S1. A form it misses (`0.0.0.0`,
`name.local`) only means "no queue".

**Rules**

- One request at a time per server in one JavaScript thread. The key is host and
  port. `localhost`, `127/8` and `::1` on one port are the **same** server.
- First come, first served. A low-priority request goes last.
- **A slot is freed once, at the first of:** end, error, early stop by the
  reader, **or abort**. The abort listener frees it directly, because a paused
  reader never reaches `finally` (see the repro).
- Waiting ends at once on abort, with the signal's reason. A request that is
  already aborted never joins the line.
- When the slot is free there is no wait at all.
- The connect timeout starts after the wait, because the wait is before `fetch`.

**Titles are low priority**

- New optional `ChatRequest.priority: "low"` in `core`. `titleRequest`
  (`session-title.ts:87`) sets it. Providers never send it.
- A normal request that arrives while a title runs cancels it: abort, free the
  slot, then throw `ModelYieldError` (new, in `core`) to the title's reader. Check
  this after the loop too, since a provider may end quietly on an abort.
- A title aborted **before it got a slot** also throws `ModelYieldError`.
- `generateTitle`: `ModelYieldError` is not a failure. Keep the wish, call
  `gate.wake()`, return. The title waits again, last in line. So a long
  sub-agent run cannot use up a title's two tries.

**Pod tunnel.** The laptop decides the priority. `laptopRequest` drops any
priority in the request, then sets `low` only for the `titleModelProvider` path.
A pod that says "title" can only lower itself. The batch path must pass
`context.signal` too, else a dead pod keeps its place in the line.
A pod's title that gives way counts as one failed try there: its daemon only
sees an RPC error. At two, the session keeps its first message as the title.

**A pod can delay only its own run.** The tunnel runs in the main thread or the
relay; local sessions run in the worker thread (`local-runtime.ts:1997`), which
has its own queue. Reading slowly does not hold the slot: the laptop reads at the
server's speed and only queues frames (`remote-client.ts:5520-5566`).

#### S3-C — First-run file and port check (D10)

The text is **exactly** the one in the parent doc (`model-providers.md:340-358`),
with two values filled in: the home port and `model`.

- **Port:** ask `127.0.0.1` on 11434, 8080, 1234, 8000 and 30000 together.
  300 ms each, no key, no redirect. The first **in that order** with a valid list
  wins. A valid list is JSON with a `data` array, or `object: "list"` (some
  servers send `data: null` when empty). None: 11434.
- **Model:** `ANTHROPIC_API_KEY` set and not empty: `sonnet`. Else `home`.
- **When:** only a model command with no config file. A no-model command
  (`ps`, `rm`, `status`) no longer writes `config.jsonc`, or the port check would
  never run. `PROMPT.md` stays as today.
- **Two first starts at once:** write a temp file, then `link` it into place
  (fails if the name exists; never shows half a file). Where links do not work,
  use the `wx` flag. The loser deletes its temp file and reads the winner's.
- **Tests and the port check:** `loadConfig` probes only through an injected
  option. The CLI reads the ports from `TENTACLE_HOME_PORTS` (comma list; not
  documented), and the fallback is its first port. The test guard sets it to `1`
  and deletes `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`.

**Warning**, through `configNotices` (terminal screen and daemon log only):

```text
○ Warning · No model is reachable
  ⎿ "home" (127.0.0.1:11434) does not answer and no provider has a key — start a local model server, or add an API key: tentacle config docs providers
```

Shown when the main model is unknown. If some provider has a key, the second line
says so instead, for example `… does not answer; openai has a key, but no model is
set for it: tentacle config docs providers`. If the server answered with no
models, it says `lists no model` instead of `does not answer`.

**Migrate.** An untouched old first-run file is offered the new one. Untouched
means: text equal to a former default. Keep the SHA-256 of each (11 different
texts from v0.1.0 to today; `formers.ts` prints them). Skip the offer when any
`TENTACLE_MODEL*` or `TENTACLE_PROVIDER` variable is set: the file would then
change which server is used. The old = new safety check does not apply here, so
the preview says: `this changes the model server from http://localhost:8080/v1`.
Asking first, backup and `--yes` stay the same.

#### S3-D — `tentacle config docs [key|providers]` (D11)

- `docs` prints what `explain` prints, and like it runs before `loadConfig`, so it
  works with a broken file. `--json` works too.
- `docs providers` adds one page: local servers with ports (Ollama 11434,
  llama.cpp 8080, LM Studio 1234, vLLM 8000, SGLang 30000) beside cloud
  providers, as equals; the port check; how the first model is chosen; keys; a
  provider name as a model; the queue and its cost (a fast local server or local
  proxy is slowed to one request at a time).
- Update `key-docs.ts`, `docs/guide/configuration.md` and the README table. Run
  `bun run docs:config` **and** `bun run skills:gen` (S1 forgot the second).
- `configPromptHint` (`main.ts:824-836`) must not suggest a prompt for `docs`.
- `subagents.maxParallel` stays 4 and is not in the first-run file.

#### Orchestrator decisions

- **S3-OD1** Move the start-time half of "provider name as model" from S2 to S3.
  *Other option: a first-run file without `home` as a model. Refused: the owner
  fixed the template (P5).*
- **S3-OD2** Show the address, not `no model`, while the model is unknown.
- **S3-OD3** Unattended starts fail with one line; interactive ones start.
- **S3-OD4** No-model commands do not write `config.jsonc`.
- **S3-OD5** The queue is per thread, and joins all loopback names.
- **S3-OD6** A pod's title that gives way counts as a failed try. Fixing it needs
  a protocol change for a cosmetic gain.
- **S3-OD7** No limit on waiting and no "waiting" line on screen. Cancel (Esc)
  frees the line. A line on screen needs a mockup.
- **S3-OD8** `/model` is not mentioned in new text until S2 makes it true.
- **S3-OD9** Execution and Review go in this doc. The parent gets one link line.

No owner questions: no choice weakens an AGENTS §7 trust rule.

### Files

Smallest diff, in this order:

- `core/src/model.ts` (`priority`, `ModelYieldError`), `core` address helper.
- `providers/src/list-models.ts` (new), `local-gate.ts` (new),
  `select-provider.ts`, `index.ts`.
- `config/src/providers.ts`, `load.ts`, `models.ts` (`modelLabel`,
  `modelCatalogue`, `withRunModel`), `resolve.ts`, `defaults.ts`,
  `home-probe.ts` (new, pure choice and template text), `migrate.ts`,
  `key-docs.ts`.
- `daemon/src/session-title.ts`, `hosted-session.ts` (title only).
- `client/src/remote-client.ts` (priority, batch signal).
- `cli/src/model-provider.ts`, `main.ts`, `relay.ts`, `serve-start.ts`,
  `hop-targets.ts`, `config-notices.ts`, `config-effective.ts`,
  `config-args.ts`, `config-run.ts`.
- `scripts/test-env-guard.ts`, `docs/guide/configuration.md`, README,
  `changelog.d/model-providers.changed.md`, one link line in
  `docs/feat/model-providers.md`.

No protocol change, so no `protocol.d` note.

### Failure modes

| What goes wrong | What happens |
| --- | --- |
| Abort while waiting | Leaves the line at once; the next one is not delayed |
| Abort while the reader is paused | The listener frees the slot |
| Reader stops early, or the server fails | `finally` frees the slot |
| Two free signals for one slot | Counted once; never two requests at a time |
| Retry wait | Holds no slot; joins the line again at the end |
| A title waits for minutes | Not a failure; it tries again |
| Many normal requests in a row | The title waits; it is never half-done |
| Local server hangs | The line waits; cancelling the stuck request frees it |
| Pod sends `priority`, or floods | Dropped; only its own run is delayed |
| Pod link dies while queued | Both tunnel paths abort and leave the line |
| `home` down at start, up later | The next message works |
| `home` answers junk, a redirect, or too much | Treated as not answering |
| `home` lists no model | Says `lists no model`; nothing is sent |
| Loaded model changes later | This run keeps its id; the next start asks again |
| Another program uses port 8080 or 8000 | Not a valid list, so not chosen |
| Two first starts | One file; both read it |
| Config folder is read-only | Same error as today |
| Older tentacle reads the new file | Refuses it with a validation error |
| Two tentacle processes, one server | Not queued together (parent OD12) |

### Tests

Red first, each one. Iterate on one file; `bun run check` at the end. Never a
fixed sleep: use gates the test opens, and `until`.

- **Queue** (`providers/test/local-gate.test.ts`, fake `fetch`): three requests,
  at most one open (the repro: 3 today); other ports and cloud overlap;
  `localhost` and `127.0.0.1` do not; abort while waiting; **abort with a paused
  reader** (mutation: remove the abort listener); throw; early `break`; a retry
  wait lets another through (mutation: put the gate outside the retry); order;
  double release.
- **Title:** a normal request cancels a running title and runs next; a title
  aborted while waiting is not counted, and later succeeds (mutation: count it);
  a stream that ends quietly after the cancel still gives way.
- **Pod:** a request with `priority` in both directions reaches the provider with
  the laptop's choice (call `laptopRequest`'s path directly **and** through the
  schema); a batch call whose link closes leaves the line.
- **Addresses:** `172.15`, `172.16`, `172.31`, `172.32`, `fc00::`, `fd00::`,
  `localhost.example.com`, `10.example.com`.
- **Provider name:** loaded, first, alias match with its limits, none, down then
  up; an empty id and the word `home` never reach a server; key order, key
  command runs once, key not sent to a changed server or through a redirect;
  missing key names the variable and `--profile local`; `titleModel: "home"`
  still refused; no-model and pod loads ask nothing.
- **Wrong server:** `ensureDaemon` with a fake spawn, started by `--model home`
  over a cloud main. Load the config with what the daemon gets and compare the
  server (mutation: pass the id). `run --model home` is refused.
- **First run:** the file parses and has one comment line; both models; port order
  with a slow first port; empty-list shapes; two starts at once; `ps` writes no
  config; warning texts, and never in `-p` or JSON.
- **Migrate:** each former default is offered; one changed byte is not; a
  connection variable stops it.
- **Docs:** every template key has an entry; `config docs` works on a broken file;
  generated files are current.
- **Expected edits to existing tests:** about ten `config/test` files check
  comments in `DEFAULT_CONFIG_JSONC` (`engine`, `keep`, `mount`, `network`,
  `title-model`, `tui-theme`, and others). Move each check to `key-docs`. List
  every one, and any test that relied on overlap on a loopback server, in
  Execution. Never edit one quietly.

### Not verified

- The two Claude ids were not called live. Before merge, check them against
  `/v1/models` (parent doc, Notes).
- A real Ollama or llama.cpp `/v1/models` answer was not read. The rules above
  accept both shapes known to us.
- Pre-existing, not part of this slice: a session started with `--model <alias>`
  and moved to a pod records only the server id (`hop-targets.ts:394`). A later
  `attach` may ask the wrong server. Found by reading, not run.

## Execution

*— claude-sonnet-5-5, 2026-12-02* · **PARTIAL: S3-B done; S3-A, S3-C, S3-D not started.**

**Load-bearing check re-run: holds.** `createModelProvider` (`select-provider.ts:61`) is the only
place a provider class is built (`rg "new (Anthropic|OpenAI)Provider("` → one hit, line 82).

**Order drift.** The plan says A, B, C, D. I built **S3-B first** (it needs nothing from A) and
stopped there: A, C and D touch `config/load.ts`, `cli/main.ts` and the migrate path, and need
their own context. Nothing in B depends on them.

### S3-B — local queue (done)

- `core/src/local-url.ts` (new): `isLocalURL` moved here, plus `localServerKey` (`localhost`,
  `127/8`, `::1` on one port → one key). `config/src/providers.ts` re-exports `isLocalURL`.
  `core/src/model.ts`: `ChatRequest.priority?: "low"`, `ModelYieldError`.
- `providers/src/local-gate.ts` (new), wired in `select-provider.ts` **inside** the retry
  wrapper. A slot is freed once (idempotent `release`) at end, error, early stop or abort (the
  abort listener frees it; a paused reader never reaches `finally`). Low requests go last. A
  normal arrival cancels a running title (own `AbortController`, slot freed, then
  `ModelYieldError`, also when the stream ends quietly). A low request aborted while waiting
  throws `ModelYieldError`. `yieldRequested` covers a normal arrival between grant and listener.
- `daemon/session-title.ts`: `titleRequest` sets `priority: "low"`.
  `hosted-session.ts` `generateTitle`: `ModelYieldError` is not a failure and is not counted; the
  wish is kept and `gate.wake()` is called (not when the slot aborted it, as before).
- `client/remote-client.ts`: `laptopRequest(request, purpose)` drops any priority, sets `low`
  only for `purpose: "title"`; the batch path (`onModelStream`) now passes `context.signal`.
- Changelog: `changelog.d/model-providers-s3.added.md` (the plan said to extend
  `model-providers.changed.md`; the task brief asks for one fragment of its own, so I did that).

**Tests (all green, run per file):** `providers/test/local-gate.test.ts` (16),
`core/test/local-url.test.ts` (18), `client/test/model-priority.test.ts` (7),
`daemon/test/session-titles.test.ts` (+1). Neighbouring suites (providers, config
`providers.test.ts`, `named-models`) 405 pass. **No existing test was edited** besides adding a
`yields` step to the title test's fake. Red-before-green: the repro showed 3 open requests; the
`createModelProvider` tests assert 1 and fail without the gate.

**Mutations (each made red, then reverted):**
1. Remove the abort listener → 10 tests fail, including "abort with a PAUSED reader".
2. Gate outside the retry wrapper (`select-provider.ts`) → "a retrying request lets another
   through during its backoff" fails (plus the cascade on the shared line).
3. Drop `signal` from the batch tunnel path → "batch: the request's signal aborts when the link
   closes" fails.
4. Count `ModelYieldError` as a failure (`hosted-session.ts`) → the new title test fails.

**Not done / unverified.** S3-A (provider name as the main model, `listModels`, `resolveModel`),
S3-C (first-run file, port check, migrate), S3-D (`config docs`, `docs:config`, `skills:gen`,
README, `docs/guide/configuration.md`). The test-guard changes (`TENTACLE_HOME_PORTS`, key
deletion) belong to S3-C. Biome: clean on the files I touched. I ran `tsc --noEmit` once
repo-wide by mistake (against the budget rule); the only errors in the touched packages were
fixed (`local-url.ts` URL typing).

### Fix round 1

**F2 (MEDIUM) FIXED.** `ChatRequest.onSlot` (`core/model.ts`, laptop-only, not on the wire) is called by `LocalGateProvider.stream` right after the slot is granted; `generateTitle` re-arms its clock there (`hosted-session.ts` `restartClock`). A wait that outlasts the first clock still gives way, uncounted. Test: `session-titles.test.ts` "the clock starts at the slot" (150 ms line + 100 ms run, 200 ms clock); red with `onSlot` removed (1 fail), green with it. Gate test: `local-gate.test.ts` "onSlot fires once ... after its wait".

**F3 (MEDIUM) FIXED.** Four lines:
- `|| timedOut` in `generateTitle`: test "a wait that outlasts the clock gives way ... asked again by itself". Mutation (drop it) → 1 fail.
- `yieldRequested`: test "a normal request arriving the moment a title is granted the slot ...". Mutation (`if (false)`) → 1 fail.
- second `outer?.aborted` check in `stream`: test "aborted the moment it is granted the slot ...". Mutation → 1 fail.
- release after a late grant in `acquire`: a mutation left every test green, and it cannot matter (an abort after the grant is freed by the `stream` check above; an abort before it removes the waiter), so it is DELETED.

**F1 (HIGH) NOT FIXED — orchestrator/owner decision.** S3-A, S3-C, S3-D touch `config/load.ts`, `cli/main.ts` and migrate, outside a fix round; the review offers "split, cut this plan to S3-B". Not done here.

Checks: `bun test` on local-gate, session-titles, model-priority: 62 pass, 0 fail. Biome clean on touched files. Full gate not run (the script's).

*— claude-sonnet-5-5, 2026-12-02*

## Review

### Round 1

**Verdict: REQUEST-CHANGES.** The queue (S3-B) works, with one bug in how titles
are counted. The other three parts of the approved plan are not built.

**Findings**

1. **HIGH: S3-A, S3-C and S3-D are missing** (`model-providers-s3.md:384`). There
   is no `list-models.ts`, `home-probe.ts`, migrate change or `config docs`. If
   this merges as "S3 done", a new user still gets the old first-run file, and
   `"model": "home"` is still refused. Nobody approved splitting the plan. Build
   the rest here, or have the orchestrator split it and cut this plan to S3-B.
2. **MEDIUM: waiting in line can still use up a title's two tries**
   (`hosted-session.ts:5501`). The 30 s clock starts before the wait. A title that
   waits 25 s and needs 6 s is stopped by the clock and counted as a failure. Two
   of these and the session keeps its first message as its title. The plan says
   a long sub-agent run cannot cause this. Start the clock when the title gets
   its slot, or do not count a try that had to wait.
3. **MEDIUM: four safety lines have no test.** Each can be removed and the tests
   stay green:
   - `|| timedOut` in `hosted-session.ts` `generateTitle`. Without it, a title
     that waits too long does not ask again by itself. The plan lists this case.
   - `yieldRequested` (`local-gate.ts`). Without it, a title that has just been
     given the slot does not give way.
   - The release after a late grant in `acquire` (`local-gate.ts`).
   - The second `outer?.aborted` check in `stream` (`local-gate.ts`).

   Test each one, or delete it if it can never matter.

**Proof of finding 2** (`review-late.ts`: 300 ms clock, a title that needs 60 ms)

```text
line busy 100 ms: title ok
line busy 270 ms: FAILURE counted: AbortError
line busy 400 ms: gave way (not counted)
```

**Checks run.** Five test files: 107 pass, 0 fail. Lint and typecheck are clean.
The full suite was not run. 16 mutations: 12 caught, 4 not (finding 3). All were
reverted, and the code matches the commit.

**Premises checked**

| Premise | Result |
| --- | --- |
| Symptom: three requests at once | `overlap.ts` gives 1 here; the plan recorded 3. Not re-run on `main` |
| Retry wrapper is outermost; it passes unknown errors on | TRUE (`retry.ts:199-212`) |
| A round reads the whole answer before tools run | TRUE (`agent.ts:1854`) |
| The title clock starts before the request | TRUE, and still so (finding 2) |

**Attacks tried**

- Deadlock, with a request holding the slot while it waits for another: none
  found in the agent loop, the final report or compaction.
- A pod choosing its own priority: dropped on both tunnel paths.
- A dead pod link on the batch path: the request is now aborted.
- Freeing one slot twice: counted once.
- A title waiting near its time limit: finding 2.

**How the executor behaved.** It said openly that the work is partial and that it
changed the order. Its four claimed mutations match what I saw. The commit says
`deepseek` but the Execution is signed `claude-sonnet-5-5`; if the signature is
right, it is the same model family as this reviewer.

*— claude-opus-5-5, 2026-12-02*

### Round 2

**Verdict: PASS**, for S3-B only (decision O-split). The code fix is `e4447c8e`;
the last commit only records the split. I reviewed both.

**Round 1 findings**

| Finding | Result |
| --- | --- |
| 1. S3-A, S3-C, S3-D missing | Closed by O-split, not by code. The changelog claims only S3-B |
| 2. Waiting in line uses up a title's tries | Fixed. The clock restarts when the title gets its slot |
| 3. Four untested safety lines | Fixed. Three now have a test; the fourth was not needed and is gone |

**Proof of finding 2** (`review2-race.ts`, same numbers as round 1)

```text
line busy 100 ms: title ok
line busy 270 ms: title ok          (round 1: FAILURE counted)
line busy 400 ms: gave way (not counted)
```

**Is it safe to delete the fourth line?** Yes. An abort before the grant takes the
request out of the line. An abort after it is caught by the check in `stream`.
300 random rounds of mixed requests and aborts all finished, and never had two
requests open at once.

**Mutations.** 13 run, 12 caught, all reverted.

**Low, does not block**

- The surviving mutation: no test checks that the restarted clock still stops a
  title (`hosted-session.ts:5510`). The code does this correctly today.
- `onSlot` is documented as "called once" (`core/model.ts`), but each retry calls
  it again. A failing title can therefore run longer than 30 s in total. The
  number of retries is limited.

**Checks run.** 387 pass, 0 fail (all `providers` tests plus the four other test
files). Typecheck and lint are clean. The full suite was not run.

**Attacks tried**

- `onSlot` crossing the pod tunnel: it does not. `toWireRequest` copies only named
  fields.
- Losing a slot when the abort and the grant happen together: not possible to
  trigger.
- A late restart leaving a timer behind: `finally` clears the current one.

**How the executor behaved.** Its report matches the code. It gave its reason for
deleting a line, and it left finding 1 for the orchestrator.

*— claude-opus-5-5, 2026-12-02*

**S3-A, S3-C and S3-D:** built on `feat/model-providers-s3b`; their Execution and Review are in [`model-providers-s3b.md`](model-providers-s3b.md).
