# feat/acp-in-process — `tentacle acp --local`: an ACP editor session in this process, saved on the laptop (v2a)

> **Status:** execution (built; live use in Zed pending, see Execution)
> **Branch:** `feat/acp-in-process`
> **Size:** M · **Blast:** load-bearing · **Suited:** strong model executes (it touches persistence ownership, the single broker and the `createOneshotSession` seam) + mandatory fresh-context Review
> **Changelog:** `changelog.d/acp-in-process.added.md`

Design source: `docs/eval/acp-adapter.md`: Option B (the diagram's v2a branch, `:198-201`, and the persistence bullet, `:216-220`), phasing row **v2a** (`:396`), F1–F18 (`:319-388`), "Tests v1 needs" (`:414-426`) and owner decisions D1–D5 (`:541-583`), all taken as recommended. v1a is `docs/feat/acp-adapter-daemon.md`; v1b is `docs/feat/acp-sessions-resume.md`. Both are merged (`589f83af2`). None of them is restated here.

## Context

*— claude-opus-5-5, 2026-12-15*

Owner approval 15/12 («completiamo anche il lavoro su acp v1 e acp v2»). Today `tentacle acp` has exactly one place: the project's `serve` daemon. If no daemon runs, it starts one with `--no-relay` (D3 (a), `packages/cli/src/acp.ts:289-310`). That leaves two gaps the eval assigned to v2a:

1. **No background service.** A person who does not want a resident daemon has no way to use tentacle from Zed. D3 (c) was deferred to v2a, not refused (eval `:568-575`).
2. **The editor's `mcpServers` are ignored.** The daemon owns MCP, so `session/new` only says "the editor's N MCP servers are not attached in this place" (`acp.ts:153-160`). This is a known ACP spec deviation: stdio MCP "MUST be supported" (eval F16, `:381-384`). v2a is where the eval says they are honoured.

The pieces already exist. The one-shot run is an in-process stack: channel pair → `SessionHost` → `Connection` → `SessionSaver` → `createLocalRuntime`. It leaves an ordinary laptop `<uid>.jsonl` (`packages/cli/src/oneshot-session.ts:74-135`). Spike A ran `tentacle acp` in exactly that shape, compiled, with a full permission round-trip (eval `:273-287`). What is missing is the wiring: a `--local` flag, a second place behind `acp.ts`, laptop list/resume, flush on EOF, and per-session MCP.

**Spike B (Zed capture):** `.tentacle/tmp/acp-adapter/zed-capture.jsonl` does **not** exist (checked 2026-12-15). The permission design therefore stays v1a's F-list defaults ("match" + the "inline" fallback, F1). This slice reuses that code unchanged. Zed-dependent behaviour is recorded as **unverified** in Execution.

**Repro** (for the executor, on `589f83af2`, before any edit). `acp` accepts no flags (`packages/cli/src/flags.ts:332-334`), so:

```
$ HOME=<scratch> bun packages/cli/src/main.ts acp --local </dev/null; echo "exit=$?"
```

Expected on `main`: the strict-args usage refusal and exit 2 (`EXIT.usage`). The planner could not run it, because the sandbox refused the command. Observed by the executor, through the spawned `acp-main.test.ts` row: exit 2, stderr `Error · unknown option --local\nusage: tentacle acp`. The journey test below is also red on `main` (the `local` place does not exist).

## Implementation

*— claude-opus-5-5, 2026-12-15* · **APPROVED.** The owner delegated the details (15/12). No choice below weakens an AGENTS §7 trust rule: the editor is the person's own local process, no pod is involved, and every write goes through the laptop store's existing lock and owner checks.

### Load-bearing assumption

**`acp.ts`'s session code needs only a small "place" seam to run on an in-process `SessionHost` instead of the daemon: open / list / resume / close / release. The prompt, the pump and the ONE broker's requester stay as they are. The in-process stack built by the one-shot persists each turn to the laptop log with no extra code.**

Proof:
- Static, session code. The prompt path only uses `session.controller` (`send`, `watch`) and the session map (`acp.ts:529-588`, `:419-426`). The requester only uses the session map and the outbound queue (`acp.ts:243-287`). Only five call sites touch the daemon runtime. They are `runtimeFor` → `dialFor` (`:289-347`), `runtime.createSession` (`:431`), `runtime.sessionList` (`:452`), `runtime.attachTo` + `createSession` (`:479-480`), `runtime.detachSession` (`:525`), and `release` at EOF (`:611-615`). Those five are the seam.
- Static, persistence. `createOneshotSession` gives `createLocalRuntime` a real `SessionSaver` over `laptopSessionStore` and no `persist: false` (`oneshot-session.ts:108-134`). A runtime without `persist: false` saves at every committed round and at turn end (`local-runtime.ts:1297-1307`).
- Empirical: Spike A, in-process place, compiled binary. Initialize → new → prompt → `session/request_permission` → `tool_call` → completed → `end_turn`, then EOF, exit 0 (eval `:273-287`).

The executor re-proves the persistence half first, as a failing test. A `--local` session prompted once leaves `<configDir>/sessions/<projectKey(cwd)>/<uid>.jsonl`, and the ACP `sessionId` equals that `<uid>`.

### Preconditions

- **One-shot stack (the factory to generalise).** It wires `SessionHost{defaultCwd, identity kind "worker", createAgent → buildAgent + registerMcpTools(mcp?.())}`, then `Connection`, then `laptopSessionStore(sessionStoreDir(configDir, cwd), {keepSuperseded})`, then `SessionSaver`, then `createLocalRuntime({permissions, saver, resume: null, interactive: false, modelScope: "laptop", sessionId})` (`oneshot-session.ts:77-134`). Its broker is a fresh allow-all `new PermissionBroker()` (`:126`). That is right for the one-shot and wrong for ACP: `--local` passes the ACP process's ONE held broker instead.
- **Resume reuses uid + history.** `LocalRuntimeDeps.resume: SessionRecord | null` gives "a session to resume (its uid + history are reused)" (`local-runtime.ts:1310-1311`). `readSessionRecord({root, cwd}, uid)` returns `null` when absent and rejects when unusable (`packages/cli/src/tui-sessions.ts:205-220`).
- **The laptop store enforces ownership.** `laptopSessionStore` sets `laptop: true`, which re-reads each sidecar and refuses to write or offer a daemon-hosted session (`packages/cli/src/session-dirs.ts:28-39`). `load` of a daemon-owned id is `unreadable` with the reason "hosted by tentacle daemon — open it with `tentacle attach <id>`" (`packages/daemon/src/session-log-store.ts:1402-1411`). `list()` goes through `summarize`, which does **not** check the owner (`:1696-1721`, `:1793-1800`). So a list must filter by `ownerOf(id)` (`:510-515`; `SessionOwner = "daemon" | "laptop"`, `packages/daemon/src/daemon-state-file.ts:156`). Otherwise Zed would offer sessions that `--local` cannot resume.
- **Flush on exit.** `FLUSH_ON_EXIT_TIMEOUT_MS = 3000` (`local-runtime.ts:361`). Release/dispose already wait `bounded(flushed(), FLUSH_ON_EXIT_TIMEOUT_MS)` (`local-runtime.ts:801`, `:995`). `SessionSaver.drain({timeoutMs})` returns the "not saved" lines (`oneshot-session.ts:185`).
- **Hooks trust (D2 (a)).** With `interactive: false`, a project-hooks trust ask is declined with a notice. A `hooksTrustStore` is honoured only without a `modelProvider` (`local-runtime.ts:1430-1432`). The TUI's worker passes `fileTrustStore(config.configDir, …)` (`packages/cli/src/main.ts:2209`). So a project the person already trusted in the TUI runs its hooks, and nothing is ever asked in Zed.
- **MCP.** `connectMcpServers(servers, {onStderr, createTransport, …})`: per-server failures are isolated into `errors`. `onStderr` routes the lines; omitted, they are dropped, never inherited (`packages/mcp/src/connect.ts:74-93, 198-215`). The config shape is `{type:"stdio", command, args?, env?: Record, cwd?}` or `{type:"http", url, headers?: Record}` (`packages/config/src/schema.ts:252-299`). The one-shot connects `config.mcpServers` itself (`main.ts:3790-3799`).
- **ACP MCP shapes (SDK 2.12.1).** `McpServer` = stdio `{name, command, args, env: EnvVariable[]}` | `{type:"http", name, url, headers: HttpHeader[]}` | `{type:"sse", …}` (`packages/cli/node_modules/@agentclientprotocol/sdk/dist/v1/schema/types.gen.d.ts:3862-3960`). `McpCapabilities{http?, sse?}` (`:1500`). The agent advertises none today, only `loadSession`/`promptCapabilities` (`packages/cli/src/acp-map.ts:59-61`).
- **Dispatch.** `acp` runs before config, model, terminal and Ink, with stdout owned by `acp.ts` (`main.ts:1139-1155`). Its arg spec has no flags (`flags.ts:332-334`). `USES_MODEL.acp = false` (`flags.ts:978-980`) does not matter here: `acp` returns before main's `loadConfig`. `acp.ts` loads its own config with `podDaemon: true`, so no key command runs (`acp.ts:170-173`).
- **`apiKeyCommand` stdio.** It is spawned with `stdout`/`stderr` piped and no `stdin` set (`packages/config/src/load.ts:828-833`). **Not yet verified:** that Bun's default stdin there cannot read the editor's frames. The executor pins it (Tests, F-K).
- **Single broker (§7).** The in-process `SessionHost` has no broker of its own. Asks travel over the RPC to the runtime's `permissions` (Spike A: the ask reached the ACP requester, eval `:279`).

### Design

The pure decisions go in `acp-map.ts`. `acp.ts` stays wiring. The local place is a new wiring module (§7 "logic in pure modules").

1. **`tentacle acp --local`.** `flags.ts`: `acp: { bools: { local: {} }, positional: {min:0, max:0} }`. `main.ts` passes `place: parsed.local ? "local" : "daemon"` to `acpMain`. Nothing else in the dispatch moves (F6 unchanged).
2. **Place seam in `acp.ts`.** Introduce `interface AcpPlace { open(config, mcpServers); list(cwd, cursor?); resume(config, id, mcpServers); close(session); release() }`, each returning the controller-level handles `acp.ts` already uses. `daemonPlace` is today's code, moved and unchanged: `dialFor`, `serializedOpen`, `attachTo{reopen}`, `detachSession`, `release`. `acpMain` picks it by `deps.place` (default `"daemon"`, so every v1a/v1b test runs unchanged). The requester, queue, pump, prompt, cancel, `awaitAnnounce` and F1/F3/F11/F12 handling are not touched.
3. **The generalised factory (`in-process-runtime.ts`, extracted from `oneshot-session.ts:77-134`).** `createInProcessRuntime({config, permissions, saver, mcp, err, interactive, hooksTrustStore?, resume, sessionId?, autoTitle})` returns `{runtime, disposeHost}`. `createOneshotSession` calls it with exactly today's arguments: allow-all broker, `autoTitle: false`, no trust store. Its behaviour must not change; `oneshot-session.test.ts` must pass unchanged.
4. **`localPlace` (`acp-local.ts`).** One in-process stack **per ACP session**, so each session has its own `createAgent` closure and therefore its own MCP set. All stacks share THE broker (§7).
   - Config: `loadConfigOf({cwd, scaffold: false})`, **without** `podDaemon`, because the model runs here and the key commands must run.
   - Saver: one `SessionSaver(laptopSessionStore(sessionStoreDir(configDir, cwd), {keepSuperseded}), onFailure → deps.err)` per project dir, cached.
   - `open`: connect the session's MCP (item 5). Then `createInProcessRuntime({…, resume: null, interactive: false, hooksTrustStore: fileTrustStore(configDir), autoTitle: config.autoTitle})` and `runtime.createSession()`. The ACP `sessionId` = the controller's uid (v1b OD1, `acp.ts:349-356`).
   - `list(cwd)`: `store.list()` → keep only `ownerOf(id) === "laptop"` → `acp-map.localSessionInfoOf(summary)`. That gives `{sessionId, cwd, title: untrustedText, updatedAt: ISO}`, with no `nextCursor` (the list is one page). `skipped` files are not offered; one stderr line counts them.
   - `resume(id)`: `readSessionRecord`. If it returns `null`, answer `sessionNotFound`. If it rejects (unreadable, or daemon-owned), answer `-32603` with the store's reason through `untrustedText`. That reason already says "open it with `tentacle attach`". Otherwise build a stack with `resume: record`. A uid this process already holds → `{}`, same as v1b.
   - `close(session)`: abort this editor's own turn (the existing `awaitTurnEnd`), then `bounded(controller.flushed(), FLUSH_ON_EXIT_TIMEOUT_MS)`, `runtime.dispose()`, `disposeHost()`, then close that session's MCP. Nothing keeps a local session alive, so close **ends** it here. The file stays; nothing is archived or deleted.
   - `release` (EOF, F13): `close` every session concurrently, then `saver.drain({timeoutMs: 10_000})` per saver. Each returned "not saved" line goes to `deps.err`. Never stdout.
5. **Editor `mcpServers`, per session (eval F16).**
   - `acp-map.mcpServersOf(acpServers)` (pure) maps stdio → `{type:"stdio", command, args, env: Object.fromEntries(name→value)}` and http → `{type:"http", url, headers: …}`. It returns `{servers, refused: [{name, why}]}`. `sse` is refused (tentacle has no SSE transport). So is a name that collides with a `config.mcpServers` entry: the config wins, and the editor's entry is reported.
   - The session connects `{...config.mcpServers, ...mapped}` with `onStderr → deps.err` (never inherited: stdout is the frame channel, §7). Each `errors[name]` and each `refused` entry is one `outOfTurn` line on that session. Nothing is dropped in silence (F12 rule).
   - `agentInfo(version, place)`: `local` adds `mcpCapabilities: {http: true, sse: false}`. `daemon` is unchanged. `sessionInfoLine` for `local` says "runs in this editor's process, saved on this computer", and no longer reports the MCP servers as not attached.
   - MCP connects while `session/new` is in flight. That costs latency, not correctness: a slow server is bounded by its own `startupTimeoutMs`, and a failed one leaves the session running without it.
6. **No trust bits.** `sharedAutoAccept`, `daemonWakes` and `hostDesktop` stay unset, exactly as in the one-shot (`oneshot-session.ts:121-134`). They fail closed (`local-runtime.ts:1340-1366`). Widening them is a later, separate decision.

#### Orchestrator decisions

- **OD1 — one in-process stack per ACP session**, not one shared `SessionHost`. That gives per-session MCP for free, and it is literally "the one-shot factory generalised". Every stack shares THE one broker. Not chosen: one host routing `createAgent` by session id, which needs a new `ctx` field in `@tentacle/daemon` for no gain.
- **OD2 — `--local` is an explicit flag; the default stays the daemon place (D3 (a)).** No auto-fallback when a daemon start fails. A silent switch of the session's place would also switch who owns the file.
- **OD3 — the list offers laptop-owned sessions only.** Daemon-owned ones are filtered out by `ownerOf`. A resume by id of one is refused with the store's own wording. §7: the laptop resumes a daemon session only by attaching to the daemon, which is the default place.
- **OD4 — close ends the local session; its file stays.** There is no daemon to keep it, so "detach" has nothing to detach from. The file is resumable from Zed (`--local`), from `tentacle --resume <uid>` and from the TUI's `/sessions`.
- **OD5 — editor MCP: the config's servers win on a name collision; SSE is refused with a line.** Not chosen: renaming the editor's server, because the model would see a tool name nobody configured.
- **OD6 — `autoTitle` follows the config, as the TUI's worker does.** The one-shot turns it off (`oneshot-session.ts:90`), but Zed's history needs titles. The extra call is the person's own setting.
- **OD7 — project hooks: `fileTrustStore` + `interactive: false`.** A project trusted in the TUI runs its hooks; an untrusted one is declined with a notice (D2 (a)). Never asked in Zed.
- **OD8 — Windows stdio**: the same path as v1a. The agent cannot run it, so it is recorded as unverified.

### Files (dependency order)

1. `packages/cli/src/in-process-runtime.ts` (new, ~70 lines, moved from `oneshot-session.ts:77-134`), then `oneshot-session.ts` calls it (net ~−50).
2. `packages/cli/src/acp-map.ts`: `agentInfo(version, place)`, `mcpServersOf`, `localSessionInfoOf` (~60 lines).
3. `packages/cli/src/acp-local.ts` (new, ~180 lines): `localPlace`.
4. `packages/cli/src/acp.ts`: the `AcpPlace` seam, `daemonPlace` (moved code), `deps.place` and `deps.localDeps` test seams (store root, MCP `createTransport`, `loadConfig`) (~+60/−40).
5. `packages/cli/src/flags.ts` (the `local` bool, usage line) and `packages/cli/src/main.ts:1143-1155` (pass `place`).
6. Tests: `packages/cli/test/acp-local.test.ts` (new), rows in `acp-map.test.ts`, and a `--local` arg row in `acp-main.test.ts`. The `acp-rig.ts` helper gets a `place: "local"` variant over a temp config dir and a scripted model provider. No new fakes.
7. `changelog.d/acp-in-process.added.md`, and one sentence in the README's `tentacle acp` paragraph: `--local` means no background service, sessions saved on this computer, and the editor's MCP servers attached.

No protocol, daemon or agent-loop change, so no `protocol.d/` note. No on-disk format change.

### Failure modes (how each converges)

- **A failed save** (disk, lock, a daemon took the uid over) → the saver's notifier writes one stderr line. At EOF, `drain` prints the "not saved" lines. The live turn is unaffected. Never stdout.
- **Zed is killed (SIGKILL) mid-turn** → whatever the saver had written at the last committed round is on disk. The log's turn markers close the cut turn **when it is loaded** (§7), so a later resume sees an honestly closed turn.
- **EOF during a turn** (F13) → `release` aborts the own turn, flushes for at most 3 s per session, then drains. What did not land is reported on stderr.
- **The same uid is open in the TUI and in `--local`** → two laptop writers of one session. The store's lock + "append only what the file lacks / rewrite with set-aside" rule converges without loss (§7). Divergent content is set aside, never spliced. Documented; not prevented (no "in use" probe exists for laptop sessions).
- **Resume of a daemon-owned id** → `-32603` with "hosted by tentacle daemon — open it with `tentacle attach <id>`". Nothing is loaded or written. **Unknown id** → `sessionNotFound`. **Unreadable / unknown schema** → `-32603`; the file is untouched (the store sets it aside only on a write).
- **An editor MCP server fails or hangs** → bounded by its startup timeout. One line on the session, and the session runs without it. **A malformed ACP `mcpServers` entry** is refused by the SDK's schema before it reaches us (`InvalidParams`).
- **An MCP server writes to stdout** → its stdout is its own pipe (the MCP transport), never ours. Its stderr → `deps.err`.
- **`apiKeyCommand` fails** → `loadConfig` rejects, and `session/new` returns `-32603` "Couldn't load the config…" (`acp.ts:328-337`). **A key command that reads stdin** → must not see the editor's frames (F-K test).
- **Two `session/new` racing** → no shared slot in the local place (one runtime per session), so no open chain is needed. The v1b chain stays in `daemonPlace` only.
- **Asks** → the same requester. F1 (announce-before-ask, inline fallback), F2 (route by uid), F3 (`cancelled` → the turn ends) and F4 apply unchanged. In-process, the announce/ask order is still a race (Spike A saw ask-first in-process, eval `:279`), and F1's wait covers it.
- **Version skew** → none on our wire (both ends are this build). ACP: a client that sends no `mcpServers` is unaffected.

### Tests (red before green; `until`-style polling, no sleeps; scripted model as `cli/test/main.test.ts:46-71`)

- **Journey** (core: *a person adds `tentacle acp --local` to Zed → opens a thread in a project and asks for a file → approves the write in Zed → the file is written → quits Zed → the session is on the laptop → a new `--local` process lists it, resumes it and continues with the earlier turn in context*), in `acp-local.test.ts`:
  - The fake editor sends raw NDJSON with real `initialize` capabilities. `initialize` advertises `mcpCapabilities.http`. `session/new{cwd: tmp project}` → prompt → `fs_write` ask → `selected once` → `end_turn`. `out.txt` exists.
  - EOF. Then `<configDir>/sessions/<projectKey>/<uid>.jsonl` exists and its id == the ACP `sessionId`.
  - Process B: `session/list` contains that uid (title, ISO time) → `session/resume` → `{}` with no replayed chunks → prompt → the scripted model's request contains turn 1's messages.
  - Crosses: single broker (mutation: give `createInProcessRuntime` an allow-all broker ⇒ no `session/request_permission` frame ⇒ red), persistence ownership (mutation: `persist: false` ⇒ no file ⇒ red).
  - RED on `main`: `place` is not accepted / no file is written.
- **Editor MCP**: `session/new{mcpServers:[stdio "fake"]}` with an injected in-memory `createTransport` → the model's tool list contains the fake server's tool, and a scripted call reaches it. A second session without it does not see the tool (per-session). An `sse` entry and a name colliding with `config.mcpServers` → one line each, never silent. A failing server → a line, and the session still prompts.
- **Ownership**: a daemon-owned session in the same dir (sidecar written with the existing helpers) is absent from `session/list`, and `session/resume` of it → error with "tentacle attach"; the file's bytes are unchanged.
- **EOF flush**: a prompt mid-turn, then EOF → exit 0, and the file holds the committed rounds. A saver whose store rejects → the "not saved" line on stderr, stdout carries only frames (F6).
- **One-shot unchanged**: `oneshot-session.test.ts` and the `main.test.ts` one-shot cases pass unchanged (the extraction is behaviour-free).
- **Daemon place unchanged**: `acp-journey`, `acp-sessions`, `acp-start` and `acp-main` tests pass unchanged with the default place.
- **F-K (key command vs. stdin)**: a config whose `apiKeyCommand` is `cat >/dev/null; echo k` must not block or eat ACP frames. Either Bun's spawn default is `ignore` (pin it), or the place passes `stdin: "ignore"` through the existing `runKeyCommand` seam (`load.ts:182`). Shown red first if it is red.
- **Unit** (`acp-map.test.ts`): `mcpServersOf` (env/header arrays → records, sse refused, collision refused, unknown ACP fields ignored); `localSessionInfoOf` (ISO time, control characters stripped from the title); `agentInfo` per place.
- **`--local` dispatch** (`acp-main.test.ts`): `acp --local` is accepted, `acp --bogus` is still refused, and stdout carries only frames.

## Execution

*— claude-opus-5-5, 2026-12-15*

**Repro (before any edit, on `ff7707b26`).** The sandbox refused a bare shell run, so the repro is the new dispatch rows in `acp-main.test.ts`, run on the unchanged code: `acp --local` → exit 2, stderr `Error · unknown option --local\nusage: tentacle acp`. `acp --local --bogus` → the same refusal (names `--local`). Both RED, as Context expected.

**Load-bearing check.** The persistence half was re-proved as a failing test first: the journey's `<uid>.jsonl` assertion (`acp-local.test.ts`) is red with `persist: false` in the factory (M2) and red with no local place (M3).

**As built (dependency order):**
1. `packages/cli/src/in-process-runtime.ts` (new): `createInProcessRuntime`, moved verbatim from `oneshot-session.ts` (host, `Connection`, `createLocalRuntime`), with `permissions`, `autoTitle`, `resume`, `sessionId`, `hooksTrustStore`, `onTurnError` as parameters. `oneshot-session.ts` calls it with today's values (allow-all broker, `autoTitle: false`, no trust store). `oneshot-session.test.ts` (14) and `main.test.ts` (138) pass unchanged.
2. `acp-map.ts`: `agentInfo(version, place)` (`local` adds `mcpCapabilities {http: true, sse: false}`), `AcpPlaceKind`, `mcpServersOf`, `localSessionInfoOf`.
3. `acp-local.ts` (new): `localPlace`. One in-process stack per session over THE broker; one `SessionSaver` per project dir (notifier → stderr); per-session MCP (`config ∪ editor`, `onStderr` → stderr, each refusal and failure one line); `fileTrustStore` + `interactive: false`; `autoTitle` from the config; close = bounded flush → `dispose` → MCP dispose; `release` = close all, then `drain`, each line → stderr.
4. `acp.ts`: the `AcpPlace` seam (`open` / `list` / `resume` / `release`, plus a per-session `close`). `daemonPlace` holds the moved v1a/v1b code unchanged (dial, `serializedOpen`, `attachTo{reopen}`, detach, release). `localPlaceOf` adapts `localPlace`. `deps.place` / `deps.local` select it. The requester, queue, pump, prompt and cancel are untouched. `loadConfig` drops `podDaemon` only for `local`. `sessionInfoLine` has a `local` wording.
5. `flags.ts` (`acp: { bools: { local } }`, usage `tentacle acp [--local]`) and `main.ts` (`place: parsed.bools.has("local") ? "local" : "daemon"`).
6. Tests: `acp-local.test.ts` (new, 7), 3 rows in `acp-map.test.ts`, 3 in `acp-main.test.ts`. `acp-rig.ts`: its stdio/frame half extracted as `fakeEditor` (the daemon rig uses it unchanged).
7. README paragraph and `changelog.d/acp-in-process.added.md`.

**Drift from Implementation (and why):**
- **Precondition wrong — the laptop list already filters by owner.** `LogSessionStore.scan()` in the laptop view skips a daemon-owned id by its sidecar (`packages/daemon/src/session-log-store.ts:1740-1742`). The planned `ownerOf` filter was redundant: mutation M6 (removing it) stayed green. It was dropped. The ownership test is pinned instead by M6′ (the store built without the laptop view → red).
- `createInProcessRuntime` returns the `LocalRuntime` only, with no `disposeHost`. `SessionHost` has no host-wide teardown, and `runtime.dispose()` already closes the sessions and the transport.
- Test seams: `local.model` (scripted model → `buildAgent`'s `modelOverride`) and `local.saveTarget` (a store that rejects) instead of a "store root" seam. The root comes from the loaded config's `configDir`.
- `localPlaceOf` holds a `claimed` set, so two racing `session/resume` of one id build one stack (the local counterpart of v1b's chain; not in the plan).
- At EOF, `--local` first aborts each own turn and waits for its end (bounded, `TURN_END_WAIT_MS`), then calls `release`. A daemon EOF is unchanged (it only detaches).
- `mcpServersOf` also refuses a name the editor sent twice. `localSessionInfoOf` leaves out an empty title.
- `uidOf`'s error now says "the session has no id" (it was "the daemon session…"). No test cites it.
- A title with a control character cannot be put in a log fixture: the log refuses it as a "malformed title entry". So the stripping is pinned in the `localSessionInfoOf` unit row.

**Mutations (each run, then reverted; `git diff packages/config` empty after M8):**

| # | Mutation | Result |
|---|---|---|
| M1 | `acp-local.ts` passes `new PermissionBroker()` (allow-all) to the factory | RED: journey times out waiting for `session/request_permission` (the write ran unasked) |
| M2 | `persist: false` in `createInProcessRuntime` | RED: journey, `ENOENT` on the sessions dir |
| M3 | the place selector never picks `local` (= `main`) | RED: 2/2 (no `mcpCapabilities`; journey) |
| M4 | connect only `config.mcpServers` | RED: both MCP tests |
| M5 | drop the `refused` lines | RED: the sse/clash/failing test |
| M6 | drop the `ownerOf` filter | GREEN → the filter was redundant, removed (see drift) |
| M6′ | `new LogSessionStore` instead of `laptopSessionStore` | RED: the ownership test |
| M7 | drop the drain's lines in `release` | RED: the failed-save test (after it was tightened to the drain's own `Session <short>` line; the first version passed on the live notice alone) |
| M8 | `stdin: "inherit"` in `@tentacle/config`'s `defaultRunner` | RED: F-K, no answer to `session/new` + `session/list` (`cat` ate the frames). Bun's default (`ignore`) is safe and now pinned |

**Narrow runs (final):** `acp-local`, `acp-main`, `acp-map`, `acp-journey`, `acp-sessions`, `acp-start`, `oneshot-session`: 55 pass, 0 fail. `main.test.ts`: 138 pass. `biome check` on the 13 changed files: clean. `tsc -p packages/cli` shows no error in the changed files (its other errors are pre-existing, outside this diff). The full gate is the orchestrator's.

**Unverified:**
- **Live use (not reachable by the agent):** `tentacle acp --local` from Zed on the owner's machine (journey: ask → approve → file → quit → resume). Until it is recorded, the task stays in `execution`.
- How Zed renders the updates and asks (Spike B not run).
- Windows stdio (the Windows test PC).
- The compiled-binary `--local` handshake: re-run eval F7 on the `scripts/build.ts` output.

## Review

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM finding.

- **Gate (scoped as briefed, not full `check`):** the 7 ACP/one-shot test files 55 pass / 0 fail; `main.test.ts` + `packages/config/test` 846 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean.
- **Mutations (each reverted; `git status` clean after):**
  - **M1** a fresh allow-all broker per session (`acp-local.ts` `permissions`) → JOURNEY + EOF red.
  - **M2** `persist: false` in `in-process-runtime.ts` → JOURNEY, EOF and failed-save red.
  - **M5** the editor MCP not merged → both MCP tests red.
  - **M6** `laptop: false` in `laptopSessionStore` → ownership red.
  - **M4** the local EOF turn-abort disabled (`acp.ts` `place.kind === "local"` block) → still green, even with the model gate never released. `runtime.dispose` → `closeSessions` ends the turn anyway, and it is bounded. So the convergence holds, but the block is redundant and the test name's "own turn is cancelled" is not pinned (nit 1).
- **Attacks tried:**
  1. **Single broker across N runtimes.** `RemoteClient` and `createLocalRuntime` register nothing per runtime on the broker (grep `client/src`, `local-runtime.ts:1429-1459`). Holds.
  2. **Daemon-place double resume** after the move: `held` is now read inside the chain, with extra async hops before `sessions.set`. A scratch race test (two resumes of one id, 5 runs) attached once every time. Holds.
  3. **Local close leaks the host.** `dispose` runs `closeSessions`, then `disposeTransport`. Holds; the plan's `disposeHost` is not needed.
  4. **Privacy scan** of the diff (IPs, user/host names, key paths): only `127.0.0.1:1`. Clean.
- **Premise drift:** the plan said `list()` does not check the owner. In fact the laptop store's list skips daemon-owned sessions itself (M6 proves it). The code relies on that, with no explicit `ownerOf` filter. This is fine, but the plan premise is stale.
- **Nits:**
  1. The EOF test does not pin cancellation (M4).
  2. Out-of-scope SKILL.md wording edit ("registration line" → "that line").
  3. `session/list` in local mode runs `loadConfig`, so the key commands run on every list.
- **Live use in Zed:** still pending (owner).
- **Executor:** the plan was followed, the tests are non-vacuous on the load-bearing properties, and the tree came back clean.
- **Reviewer vs. executor:** different model family from the DeepSeek executor; same model as the plan author.

*— claude-opus-5-5, 2026-12-15*
