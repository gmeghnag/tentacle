# feat/acp-sessions-resume — `tentacle acp` v1b: list, resume and close daemon sessions from an ACP editor

> **Status:** implementation (APPROVED)
> **Branch:** `feat/acp-sessions-resume`
> **Size:** S–M · **Blast:** cross-module · **Suited:** strong model executes (it edits the `LocalRuntime` seam shared by every runtime) + fresh-context Review
> **Changelog:** `changelog.d/acp-sessions-resume.added.md`

Design source: `docs/eval/acp-adapter.md` (Option B, phasing row **v1b**, F1–F18,
"Tests v1 needs", owner decisions D1–D5 taken as recommended). v1a is
`docs/feat/acp-adapter-daemon.md` (merged, `33fdae489`). Neither is restated here.

## Context

*— claude-opus-5-5, 2026-12-15*

Owner approval 15/12 («completiamo anche il lavoro su acp v1 e acp v2»). v1a
made `tentacle acp` drive the project's `serve` daemon from Zed, but only for
sessions the editor creates in that process. The editor cannot see or reopen a
daemon session: the agent advertises no `sessionCapabilities`
(`packages/cli/src/acp-map.ts:51-63`, comment "v1b adds …"), and `acp.ts`
registers only `initialize`, `session/new`, `session/prompt` and
`session/cancel` (`packages/cli/src/acp.ts:377-390`).

v1b is the eval's "remote-control sessions in Zed" (D5 yes): a session started
in the TUI or on the phone is listed in Zed and continues there, and a Zed
thread can be reopened after Zed restarts.

v1a left one debt that v1b must pay (v1a doc, "Design drift" 1): the adapter
answers `session/new` with a minted `acp-N` id (`acp.ts:301`), not the
tentacle uid. That id means nothing to a later process, so Zed could never
resume its own thread after a restart. Foreign-turn updates also could not be
routed before the first send. v1a's stated reason was "the uid exists only once
the daemon opened it". **That reason is false**; see the Repro.

**Repro** (2026-12-15, on `33fdae489`): `.tentacle/tmp/acp-sessions-resume/uid-probe.test.ts`

```ts
// createLocalRuntime over createChannelPair + Connection(SessionHost), as acp-rig.ts:134-212
const a = rt.createSession();
const b = rt.createSession();
console.log("A", a.sessionId, "opened", a.opened(), "B", b.sessionId);
expect(typeof a.sessionId).toBe("string");
expect(a.sessionId).not.toBe(b.sessionId);
console.log("runtime.sessionList exists:", (rt as { sessionList?: unknown }).sessionList !== undefined);
```

```
A 499dbb24-b613-445c-abe3-5f59c6509e6d opened false B 6065fa91-962a-4e2b-9757-2b8fdde1209c
runtime.sessionList exists: false
 1 pass
```

The uid is known at `createSession`, before any open. `LocalRuntime` exposes no
list. Capability-missing repro for the executor: the journey test below fails
on `main` with `-32601` for `session/list`.

Zed-dependent facts: `zed-capture.jsonl` (Spike B) does **not** exist in
`.tentacle/tmp/acp-adapter/`. So the permission design stays v1a's F-list
defaults ("match" + "inline"), unchanged by this slice. Whether Zed calls
`session/list`/`session/resume` at all, and whether it renders updates that
arrive outside a prompt, is **unverified** and recorded so in Execution.

## Implementation

*— claude-opus-5-5, 2026-12-15* · **APPROVED** (owner delegated the details, 15/12; no choice below weakens an AGENTS §7 trust rule)

### Load-bearing assumption

**A tentacle session's uid is fixed when `createSession()` runs, and the
daemon opens it under that uid.** So the ACP `sessionId` can be the tentacle
uid from `session/new` on: `session/list` → `resume` → `prompt` map 1:1, and
the broker's `options.sessionId` routes without a table (v1a OD1, restored).

Proof:
- Static: `createSession` builds with `uid = record?.id ?? firstId ?? crypto.randomUUID()` (`packages/cli/src/local-runtime.ts:1694-1705`). That uid is passed to `client.newSession(…, uid, …)` (`local-runtime.ts:1571-1574`), then becomes `RemoteSession.desiredId` (`packages/client/src/remote-client.ts:1800-1811`, `packages/client/src/remote-session.ts:505`). `sessionId` returns `this.id ?? this.desiredId` (`remote-session.ts:2061-2063`). The controller passes it through (`local-runtime.ts:1178-1180`). The open uses `desiredId` (`remote-session.ts:933`).
- Empirical: the Repro above (two distinct uids, `opened false`).

### Preconditions

- **List.** `RemoteClient.sessionList(params)` → `session/list`
  (`remote-client.ts:1639-1646`). The entry carries `sessionId`, `title`
  (one line, control-free), `cwd`, `updatedAt` in ms, and `archived`. The
  result carries `cursor`, with `pinned` on the first page only
  (`packages/protocol/src/session.ts:2856-2923`). `LocalRuntime` does not
  expose it; it reads it only internally (`local-runtime.ts:1902-1945`).
- **Resume = attach, with no messages.** `LocalRuntime.attachTo(id, record,
  {reopen})` opens a LIVE session with no `create` and no messages. It
  resolves `false` on `UnknownSession`, and the next `createSession` hands
  out that controller (`local-runtime.ts:124-144, 1768-1795`).
  `attachSession` rejects `SessionArchived` unless `reopen` is set
  (`remote-client.ts:1814-1826`). Precedent for an explicit full-id resume:
  `connect --resume <id>` always opens with `reopen: true`, which a live
  session ignores (`packages/cli/src/connect-resume.ts:103-107`).
- **The attach slot is a single slot.** `attachTo` sets `attached =
  controller`, then awaits `written()`; `createSession` takes `attached` if
  set (`local-runtime.ts:1548, 1694-1699, 1790-1793`). So two concurrent
  attaches, or a `createSession` running during an attach, can take the wrong
  controller. The adapter must serialize opens per runtime (Design 4).
- **No replay arrives as events.** An attach delivers its history as a
  `history` activity, via `watch`, not as `send` events
  (`remote-session.ts:255-301, 845-855`). A turn already running when the
  session was attached arrives as a `turn` activity with its own events
  (`remote-session.ts:256-268`). `job_end` and `closed` are the other kinds.
- **Detach one session.** `RemoteClient.detachSession(id)` sends
  `session/detach`; the session keeps running daemon-side
  (`remote-client.ts:2860-2869`). `RemoteSession.close()` instead ENDS it
  daemon-side (`remote-session.ts:2028-2050`). That is the wrong verb for ACP
  `close`, which must stay a detach (eval F13, D3 (a)). `LocalRuntime` has
  only the all-sessions `detachAll`, inside `release` (`local-runtime.ts:1720-1731, 1757-1767`).
- **ACP shapes (SDK 2.12.1, stable v1).** `sessionCapabilities{list, resume,
  close}`, where `{}` means supported
  (`…/sdk/dist/v1/schema/types.gen.d.ts:1531-1578`).
  `ListSessionsRequest{cwd?, cursor?}` → `{sessions: SessionInfo[],
  nextCursor?}`, and `SessionInfo{sessionId, cwd, title?, updatedAt?
  (ISO 8601)}` (`:4077-4096, :2191-2250`). `ResumeSessionRequest{sessionId,
  cwd, mcpServers?}` → `{}`, and resume returns no previous messages
  (`:4118-4168, :2269-2290`). `CloseSessionRequest{sessionId}`: the agent
  "must cancel any ongoing work related to the session … then free up any
  resources" (`:4169-4193`). Method constants: `methods.agent.session.list`,
  `.resume` and `.close` (`…/sdk/dist/v1/methods.js:25,33-34`).
- **Single broker (§7).** Every session, new or resumed, shares the ONE
  broker and the runtime cached per daemon (`acp.ts:120, 261-282`). The
  requester routes by `options.sessionId` (`acp.ts:214-259`).
- **Persistence (§7).** The adapter's runtime is `persist: false` with a
  saver that refuses to write (`acp.ts:91-97`). The daemon owns the file, and
  a laptop-owned uid is refused by the daemon (it never creates under a
  laptop id, AGENTS §7 "One writer class per session"). So `resume` of a
  laptop session is the daemon's `UnknownSession`, never an adoption.

### Design

All shape decisions go in `acp-map.ts` (pure); `acp.ts` only wires them (§7).

1. **ACP id = tentacle uid (pays v1a's OD1 drift).** `session/new` answers
   `{sessionId: controller.sessionId}`. The `acp-N` mint (`acp.ts:301`) and
   `bindUids`/`sessionByUid` (`acp.ts:175-190`) go away: the session map is
   keyed by uid, and the requester's lookup becomes `sessions.get(options.sessionId)`.
   The existing F2 test must stay green unchanged.
2. **`initialize`.** `agentInfo` adds `sessionCapabilities: {list: {}, resume:
   {}, close: {}}`. `loadSession` stays `false` (`load` with replay is v2e).
3. **`session/list{cwd?, cursor?}`.** The cwd is `params.cwd ?? deps.cwd`
   (new seam, production `process.cwd()`). Then `loadConfig` → `dialFor`
   (the same cached dial; it starts a `--no-relay` daemon if none runs, D3 (a))
   → `runtime.sessionList({cursor})` → `acp-map.sessionInfoOf(entry)` per
   entry: `{sessionId, cwd, title: untrustedText(title), updatedAt: ISO}`.
   `nextCursor` is the daemon's `cursor`. `pinned` is ignored (those entries
   are also in `sessions`). Archived entries are listed: resume reopens them
   (item 4). Entries are not filtered by `cwd` beyond the daemon pick: the
   daemon is chosen by the cwd's project, and each entry reports its own `cwd`.
4. **`session/resume{sessionId, cwd, mcpServers}`.**
   - If this process already holds that uid: answer `{}` (no second attach).
   - Otherwise: `loadConfig(cwd)` → `dialFor`, then, inside the per-runtime
     open chain (item 6), `runtime.attachTo(id, null, {reopen: true})` and
     then `runtime.createSession()`, which hands out the attached controller.
   - `false` → `RequestError.resourceNotFound`-style error: "no session
     <id> on this project's daemon". This covers a never-prompted id, a
     deleted one, and a laptop-owned one (the daemon refuses those). Any
     other rejection (`AttachTimeoutError`, link) → `-32603`, text through
     `untrustedText`.
   - On success: register the session, subscribe `watch` (item 7), send the
     same one-line place notice as `session/new` (`sessionInfoLine`, F12/F16
     rule), answer `{}`.
   - **No replay**: the attach's `history` activity is dropped by design.
5. **`session/close{sessionId}`.** Abort this adapter's own running turn, if
   any (`session.turn.abort`, the existing cancel path → `session/cancel`).
   A turn another client started is **not** cancelled. Then unsubscribe
   `watch` and `runtime.detachSession(uid)`, drop it from the map, and answer
   `{}`. An unknown id → `-32602`, as `prompt` does (`acp.ts:320-322`).
6. **Per-runtime open chain.** A promise chain per dialled runtime around
   every `createSession` (`session/new`) and every `attachTo + createSession`
   (`session/resume`). This closes the single-slot race (Preconditions). It
   serializes only those local opens: not prompts, not the RPC peer (§7
   "Don't serialize the RPC peer" concerns `transport/peer.ts` handlers,
   which are untouched).
7. **Out-of-turn activity (F12; every session, new or resumed).**
   `controller.watch(activity => …)`:
   - `turn` (another client's turn, or one already running at the attach):
     first one `outOfTurn` line ("a turn started on another client is
     running"). Then its events go through the same `eventToUpdates` path
     as a prompt's, in the one outbound queue. It is tracked as
     `session.foreign: Turn`, so F1's `awaitAnnounce` waits on
     `session.turn ?? session.foreign`. A Zed `session/prompt` meanwhile
     still gets F11's error.
   - `job_end` and `closed` → one `outOfTurn` line each
     (`acp-map.activityLine`, untrusted-safe). `closed` also drops the
     session from the map, so a later prompt is an unknown-session error.
   - `history` → ignored (it is the replay ACP `resume` must not send; a
     compaction changes nothing in Zed's transcript).
   - Never dropped silently. Whether Zed renders updates outside a prompt is
     Spike B, unverified.
8. **`LocalRuntime` pass-throughs** (`local-runtime.ts`):
   - `sessionList(params?)` → `client.sessionList(params)`; it rejects as
     the client does.
   - `detachSession(id)`: for each controller with that `sessionId`, `seal()`
     it and remove it from `controllers`; clear `attached` if it is that
     one; then `client.detachSession(id)`. A rejection
     (`MethodNotFound`, older daemon) propagates to the caller, which
     answers the ACP close with an error.

#### Orchestrator decisions

- **OD1 — ACP `sessionId` = tentacle uid from `session/new`.** It is proven
  (Load-bearing). This is the only shape where Zed can resume its own thread
  after a restart.
- **OD2 — `resume` always attaches with `reopen: true`.** Zed's resume names
  a full id the person picked, which is the `connect --resume <id>` precedent
  (`connect-resume.ts:103-107`). It is not "a reconnect", which §7 forbids
  from reviving an archive. Not chosen: refusing archived sessions, which
  would hide Zed's own older threads after the daemon's idle archive.
- **OD3 — `close` cancels only this editor's own turn, then detaches.** ACP's
  "cancel ongoing work" is read as the work this client asked for. Another
  device's turn belongs to that device. Never `session/close` daemon-side
  (eval F13, D3 (a)).
- **OD4 — `list` and `resume` use the same daemon dial as `new`, including
  the `--no-relay` start when none runs.** This is D3 (a): configuring
  `tentacle acp` is the consent. Starting the daemon reloads its own sessions
  (§7), so the editor's list works after a reboot.
- **OD5 — `list` is not filtered by `cwd` beyond the per-project daemon
  pick.** Each entry reports its own `cwd`.
- **OD6 — no `session/delete` and no `session/load`.** `delete` is a
  destructive verb that the eval did not approve for v1. `load` (replay) is
  v2e.
- **OD7 — Windows stdio**: the same code path as v1a. Not runnable by the
  agent, so it is recorded as unverified.

### Files (dependency order)

1. `packages/cli/src/local-runtime.ts`: add `sessionList` and `detachSession`
   to `LocalRuntime` and its returned object (~25 lines). Update the typed
   test literals that must implement the interface:
   `packages/cli/test/resume-hosted.test.ts:376`,
   `packages/cli/test/session-hop.test.ts:516, 943`. The `as LocalRuntime` /
   `as unknown as` casts are unaffected.
2. `packages/cli/src/acp-map.ts`: `agentInfo` capabilities, `sessionInfoOf`,
   `activityLine` (~40 lines).
3. `packages/cli/src/acp.ts`: uid-keyed map, `list`/`resume`/`close`
   handlers, the open chain, `watch` with the `foreign` turn, and the `cwd`
   seam (~130 lines net).
4. Tests: `packages/cli/test/acp-rig.ts` (expose the `SessionHost`, a
   second-client helper, and a second `acpMain` on the same host), plus
   `packages/cli/test/acp-sessions.test.ts` (new) and
   `packages/cli/test/acp-map.test.ts` (rows).
5. `changelog.d/acp-sessions-resume.added.md`, and one sentence in the
   README's `tentacle acp` paragraph (`README.md:71`): sessions from the TUI
   and the phone show up in the editor's history.

No protocol, daemon or agent-loop change, so no `protocol.d/` note.

### Failure modes (how each converges)

- **Resume of an unknown, deleted, never-prompted or laptop-owned id** →
  `attachTo` returns `false` → JSON-RPC error and nothing registered. The
  runtime's seed is intact (`local-runtime.ts:127-130`).
- **Resume of an archived session** → `reopen` revives it (OD2), the same
  as `connect --resume`.
- **Resume twice / of a held id** → `{}` and no second attach. **Resume
  racing a `new`** → serialized by the open chain. Without the chain, `new`
  could take the resumed controller; the test pins this.
- **Attach timeout or link down during resume** → `-32603`. The controller
  is dropped by `attachTo` (`local-runtime.ts:1776-1788`), and a retry is a
  fresh resume.
- **Resume while another client's turn runs** → a `turn` activity is pumped
  (item 7), and a Zed prompt gets F11's error until it ends. Its asks route
  to Zed through the one broker, by uid (permission routing). The phone and
  the TUI may answer first (F4, unchanged).
- **Close during this editor's turn** → the turn is cancelled, then
  detached. The pending `session/prompt` resolves `cancelled` (the existing
  path, `acp.ts:339-374`).
- **Close of an unknown id** → `-32602`. **Close on an older daemon**
  (`MethodNotFound` on detach) → an error, and the session stays followed
  (`remote-client.ts:2864-2866`).
- **Session ended elsewhere** (`closed` activity) → a line, then dropped from
  the map. A later prompt gets an unknown-session error, never a hang.
- **List with no daemon and a start that fails** → the `session/new` error
  path (F8), as a JSON-RPC error. **An empty daemon** → `{sessions: []}`.
  **Paging** → `cursor` ⇄ `nextCursor`, opaque.
- **Hostile strings** (`title`, `cwd`, a job's command) pass through
  `untrustedText` before Zed sees them.
- **Version skew**: none on our wire. ACP: a client that never calls the
  new methods is unaffected.
- **EOF** (F13) → `release` detaches every session, unchanged.

### Tests (red before green; rig = `acp-rig.ts` with a real `SessionHost`; `until`-style polling, no sleeps)

- **Journey** (core: *a person starts a session in the TUI/phone → opens Zed → picks it from Zed's history → continues it → closes the thread → the session is still live for the phone*), in `acp-sessions.test.ts`:
  - Setup: a second client (a `RemoteClient` over its own channel pair to the same `SessionHost`, `clientInfo` as the TUI declares) creates a session and runs one turn.
  - Then the fake editor (raw NDJSON, real `initialize` capabilities) sends `initialize` and checks `sessionCapabilities` has list/resume/close; `session/list` contains that uid with its title; `session/resume` → `{}` with **no** `user_message_chunk`/`agent_message_chunk` of the old turn (no replay); `session/prompt` → the scripted model's request contains the earlier turn's messages (continuity), with an `fs_write` ask answered through the ONE broker (daemon-side `SpyBroker` never consulted); `session/close` → `{}`.
  - Afterwards the daemon's `session/list` still shows the session, `archived: false`, and its `attached` count has dropped by one.
  - Crosses: single broker, permission routing by uid, persistence ownership (the adapter's saver is never asked to write).
  - RED on `main`: `-32601` for `session/list`.
- **Restart** (pins OD1): process A sends `session/new`, prompts, then EOF. Process B, a new `acpMain` on the same host, finds A's `sessionId` in `session/list`, resumes it and prompts. Mutation: restore the `acp-N` mint, and the test must go red.
- **No replay**, mutation-checked: forward `history` activities as message chunks ⇒ red.
- **Close detaches, never ends**, mutation-checked: call `controller.close()` instead of `detachSession` ⇒ the session ends or is archived ⇒ red.
- **Open-chain race**: concurrent `session/resume` and `session/new` → each gets its own uid (resume = the target, new ≠ target). Mutation: drop the chain ⇒ red (drive the interleaving deterministically by gating the rig saver's `drain`/`written` step).
- **Failure modes**: resume of an unknown uid → error, map unchanged; resume of a held uid → `{}` with exactly one attach; close of an unknown id → `-32602`; a `closed` activity → one line, then prompt → error; a foreign turn while attached → its `tool_call` precedes its ask (F1 on `foreign`).
- **Unit** (`acp-map.test.ts`): `agentInfo` capabilities; `sessionInfoOf` (ISO time, control characters stripped from the title, `cwd` kept); `activityLine` for `job_end` and the three `closed` reasons.
- `LocalRuntime.detachSession`: the controller is sealed, `holdsSession(id)` is false afterwards, and the daemon reports the session still live.

## Execution

*(empty — the executor fills this)*

Must record: the Repro re-run on `main`; the gate (`bun run check`); the unverified items:
- Zed's actual use of list/resume/close and its rendering of out-of-turn updates (Spike B not run);
- Windows stdio (OD7);
- the live-use entry (AGENTS §10): one real Zed resume of a TUI-started session on the owner's machine, or "not reachable by the agent".

## Review

*(empty — fresh-context reviewer)*
