# eval/remote-control — expose a live local session on the relay via `serve`

> **Command label (owner 2026-11-29):** `/remote-control` (renamed from the brief's `/remote-control` throughout; the file/slug stays `remote-access`).

> **Status:** context + review verdict — awaiting owner answers (Q1–Q5)
> **Branch:** none (an `eval` is committed directly to `main`, AGENTS §10). Promotion → `feat/remote-control`.
> **Type:** eval · **Size:** L (umbrella → 7 slices, below) · **Blast:** load-bearing (§7 one session path, single broker, persistence, protocol) · **Suited:** strong model executes RA2/RA3/RA6; mandatory fresh-context Review on every load-bearing slice
> **Changelog:** none for the eval; the feat names `changelog.d/remote-control.added.md`

## Context

*— claude-opus-5-5, 2026-11-29*

### The question

From a session opened **locally** (plain `tentacle`: the worker runtime), a TUI
command `/remote-control` exposes **that live session** on the relay, through a
`serve` daemon, so the phone app and other `connect` TUIs can follow and drive
it. `/remote-control off` stops. Which design does this without breaking an
AGENTS §7 invariant, and what does the user see at every step?

**Answer in one line:** `/remote-control` is a **`/move` hop whose target is the
project's local `serve`** (design A). It needs no new session path and no new
broker. It reuses the hop orchestrator and the `--resume` seed path. It needs
one daemon change (re-seeding an archived uid) and a detach-on-quit for the
serve place.

### Evidence: how things work today (cited)

**1. A local session.**
- One broker, created before the worker: `main.ts:2371`. The same broker is
  handed to the worker (`:2377`), the hop facade (`:2406`), the hop feed
  (`:2439`) and `startTui` (`:2470`).
- The worker is `startWorkerRuntime` (`local-runtime.ts:1782`), which runs
  `createLocalRuntime` over a worker channel (`:1863`). Its trust bits are
  `WORKER_TRUST = { sharedAutoAccept, daemonWakes }` (`:1780`, `:1886`).
- There is no in-process fallback any more: a worker that cannot start is a
  pre-mount error (`main.ts:2365-2393`). `remove-in-process`, recommended in
  `local-relay.md` §6, has landed.
- Persistence: the worker daemon has no persister. The main thread writes the
  laptop `<uid>.jsonl` through ONE `SessionSaver` (`main.ts:2363`, `:2378`),
  from `session/log` read-backs (AGENTS §7 persistence).

**2. `/move` (session-hop) already hands a live session to another runtime.**
- `main.ts:2394-2428` wraps the worker in `createHopRuntime` with
  `shared: { permissions, saver }`.
- The orchestrator is `session-hop.ts`. Every effect is injected; it opens the
  target BEFORE it seals the old runtime (`session-hop.ts:1-17`). A target
  factory returns `HopBuilt { runtime, place, preexisting, rollback }`
  (`:35-67`).
- D1 (`session-hop.md:158-223`) is prepare → freeze → open seeded → commit.
  Step 4(a): a target that existed before the hop (`preexisting`) is checked
  for our own uid through `session/list` first.
- D4: it runs only at a turn boundary. `hop-plan.ts:87-117` refuses on
  background jobs and sub-agents.
- D8: `connect` is not a hop-capable origin (`session-hop.md:296-299`).
- The load-bearing property, "the target opened from the laptop record with the
  same uid continues the log without loss", was proven at `session-hop.md:45-80`.

**3. How `serve` hosts, persists and exposes.**
- `startDaemon` (`serve.ts:584-731`) does these things in order:
  - takes the store lock: one daemon per `<configDir>/daemon/<projectKey(cwd)>/`
    (`serve.ts:605`; `acquireStoreLock`, `session-persister.ts:670-695`, which
    refuses a second live holder);
  - builds a `SessionPersister` over a `LogSessionStore` (log plus sidecar,
    `:646-663`);
  - builds one daemon-wide MCP hub (`:612`);
  - sets the trust bits `exposeTurnErrors`, `sharedAutoAccept` and
    `answersAutoAccept` (`:886-897`). With the last one, the daemon answers an
    auto-accepted ask itself, with nobody attached.
- Hooks trust is decided where the folder is: `serve` reads this host's
  `hooks-trust.json` (`serve-hooks-trust.ts:1-10`). That is the same file the
  worker TUI writes.
- Devices: one identity per computer, and a device opens only the project it
  was paired to (`serve.ts:768-775`). `pair` matches the live `serve` by
  `projectKey` (`pair.ts:181-227`) and refuses when none runs there
  (`pair.ts:65-67`).
- The relay link starts in `listen` (`serve.ts:1216`). The relay sees only
  Noise ciphertext plus metadata (`mobile-relay.md:362`, F4).
- The plain WebSocket route binds loopback-only unless a token is set, and a
  loopback bind needs no token (`ws-server.ts:298-330`).
- `serve` writes a sibling record `<configDir>/daemons/<pid>.json` with
  `{pid, host, port, tls, cwd, serveId}` (`device-store.ts:1356-1377`). That is
  how a local process finds a project's `serve` today. The record holds no
  token.

**4. A seeded open under a client-chosen uid.**
- `SessionHost.open` behaves as follows (`session-host.ts:1187-1266`):
  - a LIVE id is attached and the seed is ignored (`:1191-1195`);
  - an ARCHIVED id needs `reopen`, which restores the daemon's own record and
    ignores the seed (`:1196-1231`);
  - an unknown id with `messages` is created from the seed (`:1232-1265`).
- So a `connect`-shaped client can seed a `serve` session under the laptop's
  uid.

**5. `connect` behaviour (the place the TUI lands in).**
- It creates its own broker and one `RemoteClient` (`connect.ts:272`, `:297`),
  with `sharedAutoAccept` and `daemonWakes` set (`:308`, `:313`).
- Hooks trust is asked, never stored (`:301`).
- `detachOnQuit: true` (`:403`). Quitting closes the socket with no
  `session/close` (`:421-445`).
- `connect` keeps no laptop copy (AGENTS §7).
- `LocalRuntime` already has both exits: `dispose` closes the sessions
  (`local-runtime.ts:1524-1530`) and `release` detaches them (`:1531-1541`).
  `stopSaving` exists too (`:1619`).

**6. Prior decisions.**
- `local-relay.md` (NO-GO, 2026-11-14) rejected a per-session background relay
  for every `tentacle`:
  - 2 writers;
  - a second policy;
  - M1: the broker reachable over a socket;
  - leftovers.
  Its §5(b) recommended exactly this follow-up: "local `serve` as the
  detachable session", closing the store, `/move` and hooks-trust gaps.
  Hooks trust is already closed (point 3).
- `session-hop` D8 excluded `connect` as an ORIGIN. This eval adds `serve` as a
  TARGET, so D8 is extended, not overturned: the hop's origin is still the
  worker TUI.
- `connect-sessions` (decision 4): leaving detaches and ending is explicit.
  Reused for the serve place.
- `daemon-side-persistence`: the daemon's copy wins on re-attach. Reused.
- `suspended-turn-resume`: it does not apply. A hop never moves a turn, and a
  turn waiting on an ask is a running turn (`session-hop.md:409`).

### Repro (2026-11-29, current `main` 05194208)

This checks the load-bearing property for a `serve`-shaped target, and the one
gap. The script is `.tentacle/tmp/remote-control/expose-repro.ts`. It builds a real
`SessionHost` + `SessionPersister` on a temp `LogSessionStore` (the `serve`
store), a `Connection`, and a `RemoteClient`. It seeds the laptop's messages
under the laptop uid and runs one turn. It closes the session (the hop back),
then seeds the same uid again with a longer record (a second `/remote-control`).

```ts
const s = client.newSession(laptop /* sys, user, assistant */, uid);
for await (const _ of s.send("hello from serve")) {}
// …readdir(dir), parse <uid>.jsonl, session/list…
await client.closeSession(uid);                 // `/remote-control off`
const again = c2.newSession([...laptop, more, r2], uid);
for await (const _ of again.send("back on serve")) {}   // second `/remote-control`
```

```
serve uid == laptop uid: true
daemon store files: [ "03f56a90-….state.json", "03f56a90-….jsonl" ]
daemon log roles: system:sys | user:hello from local | assistant:reply-local | user:hello from serve | assistant:reply-on-serve
list: [{"id":true,"attached":1,"archived":false}]
re-seed of archived uid: REFUSED — session 03f56a90-… was ended and is archived: reopen it to resume it
```

**Proven:**
- A seeded open on a persisting host keeps the laptop uid and the whole
  history.
- The daemon store writes `<uid>.jsonl` plus the sidecar.
- `session/list` shows the session.

**Gap:**
- After `off`, the serve copy is archived. A second `/remote-control` of the same
  session is refused, because `reopen` would restore the serve's OLD copy.
  Slice RA2 closes this.

### Designs compared

**(A) Hop to the project's local `serve`.** The session moves to the daemon
store, and the TUI stays on it as a client.
- `/remote-control` is a `HopSpec {target: "serve"}` run by the existing
  orchestrator.
- The target factory finds the live `serve` for `projectKey(cwd)` from the
  sibling records, or starts one (Q2). It dials `ws://127.0.0.1:<port>`.
- It builds `createLocalRuntime` over that WebSocket channel, with the SAME
  broker and the SAME laptop saver. The trust bits are `connect`'s
  (`sharedAutoAccept`, `daemonWakes`). It sets `preexisting: true`, so step
  4(a) runs.
- `off` is a hop back to a fresh worker, seeded from the laptop record that the
  attached TUI kept current.
- Every §7 bullet holds (see the table below).

**(B) The worker itself registers with the relay.**
- The worker would need the device authority, Noise, pairing, push and the
  relay link: everything `serve.ts:584-1260` wires.
- That is a second exposure path, and its sessions die with the TUI process:
  the worker is a thread, and the phone could not continue after a quit.
- Two daemon kinds would then answer devices, so §7 "one session path" breaks
  in spirit: one more host with different trust bits. The worker never
  persists, so phone turns made while the TUI is away could not be saved by
  anyone.
- It re-opens `local-relay` M1, the local broker reachable from outside, with
  none of `serve`'s accepted framing.
- **Rejected.**

**(C) `serve` proxies to the worker.** The TUI dials `serve` and registers its
live session as a proxied `HostedSession`.
- That needs a `HostedSession` not backed by an agent: a second session path
  in the daemon, the exact thing §7 forbids.
- The session still dies with the TUI.
- Two hosts would mirror one conversation, so there are 2 writers of one
  logical session.
- **Rejected.**

**(D) Start every local session on `serve` (opt-in config `local.serve: true`).**
- Plain `tentacle` would become a `connect` to an auto-started local `serve`.
- Clean (one path, `connect`'s), but it does not answer the question. It is
  "every session, from the start", not "THIS live session, on demand".
- It is `local-relay`'s default flip by another name: it changes the most-used
  path.
- **Not now.** A later opt-in can reuse RA4 (auto-start) unchanged.

**(E) Per-session "visible to devices" flag on an always-running `serve`.** No
move at all.
- It assumes the session is already on `serve`, so it is not an answer for a
  worker session. It is Q4's alternative meaning of `off`.

| | one session path | single broker | log single writer | survives TUI quit | protocol | size |
|---|---|---|---|---|---|---|
| **A** | yes (hop = seed path) | yes (same instance through the facade) | yes per file (below) | yes | +1 optional field (RA2) | 7 slices |
| B | no (second exposure host) | broker reachable from the relay | none for phone turns | no | new device paths in the worker | L+ |
| C | no (proxy session) | 2 (daemon-side + TUI) | 2 writers | no | new methods | L+ |
| D | yes | yes | yes | yes | none | M, but changes every launch |

### Design A in detail

**What the user sees.** Mockup:

```
> /remote-control
  ⠋ exposing on serve 127.0.0.1:4100 — saving the session…
  ✓ on serve · devices paired to this project can follow and drive it
    (phone not paired yet? run: tentacle pair)            ← only when no device is paired
──────────────────────────────────────────── ⇄ remote · claude-…   ctx 12%
> /remote-control off
  ✓ back on this laptop · the serve copy is ended (phones see it as ended)
```

On the phone, the session appears in the project's list (it is a `serve`
session like any other), with its full history, live.

**Single writer of the session log.**

| when | laptop `<uid>.jsonl` | daemon `<configDir>/daemon/<key>/<uid>.jsonl` + `.state.json` |
|---|---|---|
| before | the TUI main thread (saver), from the worker's `session/log` | — |
| exposed, TUI attached | the SAME saver, from the serve's `session/log` read-backs (as a pod TUI does today: per own round, a foreign phone turn at its end) | the serve `SessionPersister` (trusted daemon also persists, §7) |
| TUI quit, still exposed | frozen at the last read-back (stale; RA6 routes `--resume` to the serve) | the serve, alone |
| after `off` | the saver, from the fresh worker | archived, never written again until RA2's re-seed |

Each file has exactly one writer process. Two files with one uid on one machine
is the deliberate cost. RA6 makes `--resume`/`/sessions` prefer the live serve
copy, so it can never be forked from the stale one.

Why keep the laptop copy (`connect` keeps none)? `off` then becomes the
existing hop: `freeze` → `store.load(uid)` → seed the worker. It is also
crash-safe: if `serve` dies, the laptop copy holds everything up to the last
read-back. §7 allows the main thread and a trusted daemon to both persist.

**Single broker.**
- The same instance throughout (the facade is its only holder, `main.ts:2406`).
- Exposed: `serve` streams each `permission_request` to every attached client,
  and the first valid `resolvePermission` wins (`hosted-session.ts:22-31`). So
  the laptop TUI and the phone both see it, and whoever answers first decides.
- With auto-accept on, `serve` answers by itself, even with nobody attached
  (`serve.ts:892-897`).
- `hooks_trust` is precomputed from this host's file, so it is the same
  decision as the worker. A new hooks file is asked of the prompting client
  (`connection.ts:1357`).
- `session_hop` prompts stay laptop-internal. `serve` never registers
  `move_session` (`session-hop.md:324-326`).

**In-flight turn and pending asks.**
- The hop starts only at a true idle (D4). `/remote-control` typed during a turn
  is queued until the turn ends (Q3). Queued daemon messages run first.
- A pending ask means the turn is running, so the hop waits (`session-hop.md:409`).
- Background shell jobs and sub-agents: refused, never killed
  (`hop-plan.ts:114-117`). Their processes belong to the worker and cannot be
  adopted by `serve`. The notice says so.

**MCP, hooks, model, schedules after the switch.**
- MCP: the worker's servers die with it, and `serve`'s daemon-wide hub
  (`serve.ts:612`) is used instead. They are the same set when `serve` runs
  this config. The hop's "moved" notice already names MCP resets
  (`session-hop.md:412`).
- Model: `serve` runs ITS config's model (`modelScope: "daemon"`). An
  auto-started `serve` gets the TUI's config, model and profile. A `serve` that
  was already running with another model is named in the outcome line
  (`on serve · model X`), not refused.
- Hook trust: the same file (point 3).
- Scheduled wakes: both daemons mint their own (`WORKER_TRUST`; `connect.ts:308`).
  **Unverified:** whether a session's schedules survive a seed. Check it in RA3
  with a test before claiming it.

**Quitting the TUI afterwards.**
- The facade's teardown calls `release()` (detach, `local-runtime.ts:1531`)
  when the current place is `serve`, and `dispose()` otherwise. The session, a
  running turn (the phone's too) and its jobs go on (connect-sessions decision 4).
- Exit line, after unmount: `[remote-access] left session ab12cd34 on serve —
  resume: tentacle --resume ab12cd34`. RA6 makes that command attach to the
  serve.
- `serve`'s idle TTL (24 h, `session-reaper.ts:19`) and its detached cap (16,
  `session-host.ts:113`) then apply, as for any `serve` session. Reaped means
  archived, never purged.
- Q1 decides whether this is the default.

**`/remote-control off`.**
- It is a hop back to a fresh worker: freeze (a read-back from `serve` makes
  the laptop copy current) → seed the worker → commit.
- The commit runs `session/close` on `serve`, which archives it. The phone
  sees "ended". The serve copy is kept, as AGENTS §7 says (nothing purged).
- If another client is attached to it (a phone or a `connect` TUI), the close
  is `ifLast`. The serve copy stays live for that client. The laptop then holds
  a second live copy, a fork the user did not ask for, so this case is
  **refused** instead: "a device is attached — it would keep a diverging copy;
  detach it, or quit (the session stays on serve)". This is the D7c rule turned
  around.

**Re-expose (RA2).**
- `session/open{sessionId, messages, supersede: true}` is accepted only for an
  ARCHIVED id (never a live one, never a deleted one) and only from a non-device
  principal (`token`; a phone cannot rewrite history).
- It re-builds the session from the seed. The store writes a restating segment
  under its existing rules: content it would drop is set aside first, never
  lost (AGENTS §7). The sidecar's `archivedAt` is cleared.
- Forward compat: a strip schema, so an older `serve` drops the field and
  answers `SessionArchived`. The client turns that into "update serve". No
  `PROTOCOL_VERSION` bump, no `protocol.d/` note (fields are free, §7).

**Security.**
- **Who can see the session:** only devices paired to THIS project
  (`serve.ts:768-775`). They see every `serve` session of the project, not just
  this one: exposing a session = giving it to all of them. The outcome line says
  "devices paired to this project".
- **The relay** sees only Noise ciphertext plus metadata (F4).
- **Local reach (honest):** a loopback `serve` with no token can be dialled by
  any same-uid process, which can then answer asks (`ws-server.ts:298-330`). This
  is `local-relay` M1, but in a regime the owner already accepted for `serve`,
  and only on explicit opt-in per session. Before `/remote-control` the
  session's broker is unreachable from outside, as today.
- **Auto-accept:** with it on, an exposed session keeps approving with no
  terminal and no phone attached (`answersAutoAccept`). The exit line repeats
  the auto-accept state.
- **Model key:** stays on this machine; `serve` reads its own config here.
- **Pod not trusted:** not involved. A TUI that is on a container (after
  `/move container`) is refused: "move back with /move local first".

**Failure modes and convergence.**

| case | convergence |
|---|---|
| no `serve` for this project | Q2: auto-start (RA4) or refuse with the `tentacle serve` hint. Auto-start: a detached `tentacle serve --host 127.0.0.1 --port 0` whose log is in the daemon store dir; the TUI waits for the sibling record by its pid (bounded, a few seconds); on timeout it kills its own child (pid + start time) and refuses. The old session is untouched. |
| store lock taken (a `serve` is starting / stale `.lock`) | `acquireStoreLock` refuses with its own text (`session-persister.ts:693-695`) → hop refused with that line; nothing moved |
| port taken | `--port 0`: the OS picks; the TUI reads the actual port from the sibling record, never probes (§9 port rule) |
| `serve` needs a token (non-loopback bind or `--token`) | the record has no token → refused: "serve requires a token — start it on loopback, or use tentacle connect"; no token is ever read from argv/`ps` |
| `serve` of another build | `initialize` `VersionMismatch` → step 2 fails, rolled back. Same protocol but a different `appVersion` → allowed, with `serve <v> differs from this tentacle <v>` in the outcome line (local-relay M6 lesson) |
| relay down / no device paired | the session still moves (local `connect` TUIs can join); outcome line `relay: off/unreachable` or `no device paired — tentacle pair`. Nothing to converge |
| our uid already live on `serve` (an earlier exposure from a TUI that crashed) | step 4(a): idle and unattached → close, then seed (RA2 supersede); attached/running/jobs → refused "this session is live on serve: tentacle --resume <uid>" |
| crash before commit | the worker is still live and saving (open-new-then-close-old, `session-hop.ts:8-12`); a seeded serve copy (if any) is an orphan live session → reaped by TTL, or replaced next time by step 4(a) |
| crash after commit | the session is on `serve` (live, detached), and the laptop copy is current to the last read-back. `--resume` → RA6 attaches |
| `serve` dies while exposed | the TUI's link redials (`channelFactory`). On restart `serve` reloads the session (daemon store) and the client re-attaches (daemon copy wins). If `serve` is gone for good, `off` fails at freeze → "serve unreachable — the laptop copy is current to <time>; /remote-control off --force resumes from it" (RA5; the loss is named, never silent) |
| two TUIs on one machine both expose (two different sessions) | independent sessions on one `serve`; fine. Same uid twice is impossible: one TUI owns a laptop session per uid (lock per write) and step 4(a) refuses an attached copy |
| `--resume <uid>` while a newer serve copy exists | RA6: a live serve copy → attach; a `serve` not running but its store holds a newer copy of the uid → "this session continued on serve — start serve (or /remote-control) to get it", never a silent fork from the stale laptop copy |

### Slices (dependency order)

| id | scope | files (main) | Size | Blast |
|---|---|---|---|---|
| RA1 | Pure modules: the `/remote-control [off]` parser → `HopSpec`; the `serve` place in `HopPlace`; the plan refusals (from a container, jobs/sub-agents, a token-only serve, attached copy on `off`); the pure serve pick from sibling records (`projectKey`, alive, loopback) | `tui/src/hop-command.ts`, `cli/src/hop-plan.ts`, `cli/src/serve-pick.ts` (new) + tests | S | contained |
| RA2 | Daemon: `session/open{supersede}` for an archived id, non-device principal, store restating write + sidecar `archivedAt` cleared; protocol field + JSON schema regen at merge | `protocol/src/…open`, `daemon/src/session-host.ts`, `daemon/src/connection.ts` + tests (red: the repro's REFUSED line) | M | load-bearing |
| RA3 | The serve target factory: dial loopback WS, `createLocalRuntime` with the shared broker + saver and the `connect` trust bits, `preexisting: true`; facade teardown `release()` on the serve place; the hop back seeds the worker from the laptop record. Tests on in-memory daemons (repro rig) + a `SpyBroker` single-broker mutation | `cli/src/hop-targets.ts`, `cli/src/hop-runtime.ts`, `cli/src/session-hop.ts` | M | load-bearing |
| RA4 | Auto-start `serve` (if Q2 = yes): detached spawn, wait on the sibling record, kill on timeout, log in the store dir | `cli/src/serve-start.ts` (new), `cli/src/hop-targets.ts` | M | cross-module |
| RA5 | TUI: the `/remote-control` command, the `⇄ remote` badge, the outcome/exit lines, the `off --force` path; frame-diff tests | `tui/src/commands/remote-control.ts`, `tui/src/target-view.ts`, `tui/src/status-view.ts`, `cli/src/main.ts` | M | cross-module |
| RA6 | `--resume`/`/sessions` routing: a uid live (or newer) on the project's `serve` attaches there instead of seeding from the laptop copy | `cli/src/session-resume.ts`, `cli/src/tui-sessions.ts` | S | load-bearing (persistence fork guard) |
| RA7 | Opt-in live check (real `serve` + `connect` + the repro), changelog fragment, README line | `cli/test/remote-control.live.test.ts`, `changelog.d/remote-control.added.md`, `README.md` | S | contained |

RA1 → RA2 → RA3 → (RA4 ∥ RA6) → RA5 → RA7. RA1–RA3 + RA5 is the viable
product with "serve must be running" (Q2 = no).

### Owner questions (each with a recommendation)

**Q1 — Quitting the TUI while exposed.** Recommended: **(a) detach, the session
stays on serve** (that is the point: leave the desk, continue on the phone).
Alternatives: (b) hop back first, so the phone loses it; (c) ask every time.
```
[remote-access] left session ab12cd34 on serve (auto-accept: off) — resume: tentacle --resume ab12cd34
```

**Q2 — No `serve` running for this folder.** Recommended: **(a) start one in the
background** (loopback, this config). It keeps running after the TUI quits,
since it now holds the session, and is stopped like any `serve`. The first time,
a one-line confirmation is shown. Alternative: (b) refuse with the hint.
```
  no serve for this folder — start one in the background (127.0.0.1, this config)? [y/N]
  ✓ serve started (pid 4242, log ~/.config/tentacle/daemon/…/serve.log)
```

**Q3 — `/remote-control` during a turn.** Recommended: **queue it until the turn
ends**, the same as `/move` (a live turn cannot migrate). Alternative: refuse.
```
  ⇄ remote-access queued — runs when this turn ends (/remote-control cancel)
```

**Q4 — Meaning of `/remote-control off`.** Recommended: **(a) hop back to this
laptop; the serve copy is ended (archived) and phones see it ended.**
Alternative: (b) stay on `serve` but hidden from devices. That needs a new
per-session visibility flag on `serve` (design E), and the session would no
longer be "local".

**Q5 — No paired device for this project.** Recommended: **expose anyway, and
print the `tentacle pair` hint** (local `connect` TUIs can still join).
Alternative: show the pairing QR inside the TUI (bigger: Ink rendering of the
QR, pairing state).

## Implementation

*(empty until promoted — AGENTS §10)*

## Execution

*(empty until promoted)*

## Review

*— claude-opus-5-5, 2026-11-29* · verdict: **GO for design A, pending Q1–Q5**

**What holds:**
- One session path: A only adds a target to the existing hop (RA3), over the
  existing `createLocalRuntime`/`RemoteClient` stack.
- One broker: the same instance through the facade.
- Each log file has one writer process: the laptop file is the TUI saver's, the
  daemon file is the serve persister's. §7 explicitly allows a trusted daemon
  and the main thread to both persist.
- The protocol change is one optional field. It is free under §7 forward
  compat, and an older `serve` refuses cleanly.
- The load-bearing seed property is proven on a persisting host (repro).

**What does not hold yet, and is designed:**
- re-exposing an archived uid (RA2; proven failing today);
- the stale laptop copy after a detached quit (RA6);
- `off` with another client attached (refused, not forked).

**Risks the owner should weigh:**
- Exposing a session puts it within reach of any same-uid process via the
  loopback `serve` (the local-relay M1 class, accepted for `serve`, now opt-in
  per session).
- Auto-accept keeps approving after the quit.
- Two copies of one uid exist on the machine.

**Unverified:**
- whether scheduled wakes survive a seed (RA3 test);
- a real `serve` + phone end to end (RA7).

**How the author behaved:** evidence first (the repro ran on `main`, and its
gap shaped RA2). Two loose claims were corrected while reading:
- AGENTS §7 says `connect` goes through `createLocalRuntime`. In the code it
  builds a `RemoteClient` directly (`connect.ts:297`). This is the same stack,
  so it does not change the verdict.
- `local-relay.md`'s in-process fallback is gone (`main.ts:2365-2369`).

A fresh-context review is still due at promotion, because the design is
load-bearing.

### Owner decisions

- **Q1 quit after `/remote-control` (owner 2026-11-29): DETACH** — closing the TUI closes one window; the session lives on in `serve` (phone, `tentacle connect`). Owner: this is close to the parked `/detach` (docs/eval/local-relay.md, feat/tui-detach): once the session lives in `serve`, «detach» is just quitting the window — the slices should say whether `/detach` becomes the same hop without the relay hint, instead of a separate mechanism.
- **Q2 no `serve` running (owner 2026-11-29): START IT** in the background for that project (it stays up afterwards, like a hand-started `tentacle serve`), then hop; one TUI line «started serve (port …) · session exposed».
- **Q3 command during a turn (owner 2026-11-29): QUEUED** to the turn boundary, like `/move` (TUI line «remote-control queued · runs at turn end»).
- **Q4 `/remote-control off` (owner 2026-11-29): BACK TO THE LAPTOP** — the reverse hop at a turn boundary; the session returns to the local worker inside the TUI and is no longer available to the phone.
- **Q5 no phone paired (owner 2026-11-29): EXPOSE + HINT** — the hop still happens; the TUI says «no phone paired · run `/pair`». **New: `/pair`** = the TUI-command equivalent of `tentacle pair` (QR + paste text + the 6-digit compare code + the [y/N] confirm, all inside the TUI) — an extra slice; the pairing security stays as designed (owner kept the SAS, option A, same day).

## Unified session store

*— claude-opus-5-5, 2026-11-29* · owner follow-up: «can we UNIFY where sessions are saved between serve and the local TUI, so we dedupe from the start?» · owner constraint: **no migration, no backward compatibility** (pre-public clean break).

### Evidence: the two stores today

Both stores use ONE class, `LogSessionStore`, and ONE log format (`session-log-file.ts`, header `{format, schemaVersion, id, cwd, model, createdAt}`, `:7`, `:50`). They differ in their root, their writer and their sidecar.

| | laptop store | `serve` daemon store |
|---|---|---|
| path | `<configDir>/sessions/<projectKey(cwd)>/` (`main.ts:1431`, `:1518`; `tui-sessions.ts:85-90`) | `<configDir>/daemon/<projectKey(cwd)>/` (`daemonStoreDir`, `serve.ts:223-225`) |
| keying | `projectKey` = `<basename>-<sha256(realpath)[:12]>` (`agent/src/session-store.ts:151-163`) | the same function |
| writer | the TUI main thread, through ONE `SessionSaver` (`tui-sessions.ts:101`). It saves entries the client read with `session/log`, validated and re-serialized (store header, `session-log-store.ts:1-14`). Several laptop writers may share one file: two TUIs of a detached run, or a relay. Every write holds `.<uid>.lock`; a writer appends only what the file lacks, or skips when the file is ahead (`:16-21`). | the `serve` process's `SessionPersister`, writing its OWN entries (`serve.ts:656-663`) |
| sidecar | none | `<uid>.state.json`, written AFTER the log; it is the unit's commit marker. It holds the turn, pending asks, keys, title, archive stamp, schedules and `logHead` (`daemon-state-file.ts:1-21`, `:71`) |
| reload lock | none; the lock is taken per write | `.lock` = one `serve` per store (`acquireStoreLock`, `session-persister.ts:670-695`; `serve.ts:605`) |
| aside | a replace that would drop uncontained content sets it aside first, as `<uid>.stale-<ms>-<hex>.aside` (`session-log-store.ts:9-14`, `:375-380`) | the same. At start-up, **every log with no state file is set aside** (`serve.ts:1003-1009`; `NO_STATE`, `session-persister.ts:132`, `:412-413`) |
| superseded history | `sessions.keepSuperseded` from the laptop config (`tui-sessions.ts:90-91`; store `:823`) | the same switch, from THIS host's config (`serve.ts:646-648`) |
| `/clear` fork | a NEW session (`SessionSaver` "fork", `session-saver.ts:104-110`; `saveAside`, `session-log-store.ts:519`) | written ARCHIVED (AGENTS §7) |
| pod `run`/`attach` | persisted HERE by the laptop, filed under the original folder's key (`main.ts:2058-2060`). Pod daemons store nothing (§7). | never |
| lineage | a resumed or hopped session restates its segment (`session-hop.md:219-223`) | a seeded open continues the client's head (`session-host.ts:1246-1250`). A reload continues the log lineage only up to the sidecar's `logHead` (`daemon-state-file.ts:12-17`) |
| deletes | the file is removed under its lock | tombstones in the store dir (`serve.ts:655`), finished on reload (`:995-999`) |

**How the stores are read:**
- `--resume`, `--continue` and the picker read the laptop store of THIS folder only (`tui-sessions.ts:69-110`; scope filter `session-resume.ts:73`).
- The local `/sessions` reads the same laptop directory.
- `session/list` (`connect`, the phone) reads `serve`'s registry: live sessions plus an archived index built from sidecars (`session-list.ts:25-49`; `serve.ts:983-1020`, through `daemonFiles`, `session-log-store.ts:1289-1303`).
- Neither side ever sees the other's sessions. That is the duplication the owner wants gone: after a hop to `serve`, one uid lives in two files (Design A's "two copies" risk, plus RA2 and RA6).

**The blocker that a naive unification hits:** if both point at one directory, the next `serve` start-up sets aside every laptop session, because a laptop log has no state file (`serve.ts:1003-1009`). It would also reload, as its own live sessions, any session that has a sidecar. So unifying cannot be "change a path". It needs an ownership rule the reload honours.

### Decision: one store per project, ownership in the sidecar

**Where** (Q-U3, as built in U0b, `remote-access-u0b.md` D1). ONE directory per project for session files, the laptop's existing `<configDir>/sessions/<projectKey(cwd)>/`. Every writer uses it: the laptop TUI (local and pod sessions) and `serve`. The daemon-only per-project state stays in `<configDir>/daemon/<projectKey(cwd)>/`: `.lock` (one daemon per project), `relay.json` (the phones' relay id) and `deleted-sessions` (tombstones).
- **Why per project and not global:** a `serve` hosts exactly one project (`serve.ts:607-609`). Devices pair to a project (`serve.ts:768-775`). `--resume` is already scoped per folder.
- **Why reuse `sessions/<key>/`:** a log with no state file is a laptop session, which is every file there today, so local history keeps working with no migration. **Why the daemon-only files stay:** recreating `relay.json` elsewhere would give every paired phone a new relay id, and one `.lock` keeps an old-build and a new-build daemon of one project exclusive.

**The ownership rule** (one writer class per session at a time, §7). The sidecar becomes the ownership marker:
- **No `<uid>.state.json` → a laptop session.**
  - Written by laptop main threads under today's rules: a per-write `.<uid>.lock`, append-what-lacks, asides.
  - This keeps detached runs' several laptop writers working unchanged.
  - Local and pod sessions stay sidecar-less, exactly as today, so the laptop write path does not change.
- **A sidecar with `host: "daemon"` → a `daemon` session.**
  - Only the `serve` that holds `.lock` writes it. This is today's daemon path.
- **A sidecar with `host: "laptop"` → a session that `serve` handed back.**
  - It is written by laptop writers.
  - `serve` keeps only the stamp (title, archive) and never loads it.
- **The owner, as built (U0a decision 1, `remote-access-u0a.md`):** the daemon's own state file stays a v1–v5 unit and means `daemon`; a v6 ownership marker `{host: "daemon" | "laptop", logHead}` is written only by a hand-over (U0c). When `host` is `laptop` the turn, asks, keys and schedules are absent: a hand-back happens only at an idle boundary (`session-hop.md` D4), so there is no turn state to carry. The classifier is `daemon/src/session-owner.ts`.
- **Every laptop write checks ownership.** Under `.<uid>.lock`, it re-reads the sidecar's `host` and refuses if it says `daemon` (a sealed writer: one notice, no write). A stale TUI can never double-write a session that `serve` now owns.

**`serve`'s reload, in the shared directory:**
- It loads only `host: "daemon"` sessions (live or archived).
- It ignores laptop sessions: no sidecar, or `host: "laptop"`.
- It **never sets aside a log with no sidecar.** In the shared store that is a laptop session. FM 5, a `serve` session cut before its first sidecar landed, then shows up as a laptop session in the local `/sessions`. Nothing is lost, and the phone never saw it acknowledged.
- `.lock` keeps meaning "one `serve` per store", NOT "one writer per store". TUIs never take it.

**Hand-over: the hop no longer copies the log.**

| step | local → `serve` (`/remote-control`) | `serve` → local (`/remote-control off`) |
|---|---|---|
| 1 | freeze the worker: `saveNow` → `saver.drain` → `cleanFor(uid)` (exists, `session-hop.md` D1 step 3) | the TUI sends `session/release{sessionId}` (new method). Refused if another client is attached (D7c rule) or a turn runs |
| 2 | under `.<uid>.lock`: write sidecar `{host: "daemon", logHead}` (the commit marker), then seal the TUI's controllers | `serve` seals the session, writes its last unit, then under the lock rewrites the sidecar to `host: "laptop"`. It drops the session from memory (NOT archived), then answers |
| 3 | the TUI sends `session/open{sessionId, adopt: true}` (new field): `serve` runs its ONE-session reload path (`persister.load(id)` → restore) and checks `host === "daemon"` | the TUI re-reads the sidecar (`host: "laptop"`), loads the record from the SAME file, and seeds a fresh worker. The saver continues that file |
| gap / double write | none: the worker is frozen and sealed before the flip, and `serve` writes only after the flip | none: `serve` is sealed before the flip, and laptop writes refuse until it |
| crash before the flip | still a laptop session; the worker is live (rollback = unseal) | still `serve`'s; it reloads on restart. The TUI says "serve gone mid-release — retry" |
| crash after the flip, before adopt / seed | `host: "daemon"`: the next `serve` start loads it as detached, which is Q1's outcome anyway. `--resume` routes to it (below) | `host: "laptop"`: the next `--resume` seeds it locally |
| adopt fails (`serve` down, version) | the TUI flips the sidecar back to laptop under the lock, unseals, and the worker continues. The old session is untouched | — |

`messages` never cross the wire for a hop. The SAME file continues, with one uid and one copy.

**`--resume`, `/sessions` and `session/list`, unified:**
- **Local `/sessions` and `--resume`** list every session of the project from the one directory, with a marker on the ones that `serve` owns.
  - Opening a laptop session works as today.
  - Opening a `serve` session attaches to `serve`, starting it if needed (Q2 = start it). This is all RA6 is now.
- **`session/list` (phone, `connect`)** lists what `serve` hosts: `host: "daemon"`, live or archived (Q-U1).
- **Deletes:** a `serve` session is deleted only through `session/delete`, never by the laptop. A laptop session is deleted by the laptop.

**Pod `run`/`attach` sessions.**
- They are laptop sessions: no sidecar, and the writer is the laptop main thread, which keeps writing only entries it validated and re-serialized (§7).
- The pod still writes nothing durable.
- `serve` never loads a sidecar-less session on reload. It adopts only on an explicit `/remote-control`, which is refused from a pod place (Design A).
- So pod-supplied history never reaches the trusted daemon by itself, and "a pod is not trusted" is not weakened.
- **Pre-existing and unchanged:** a session that went `/move local` from a pod already carries pod-originated history into the worker, and that move is always confirmed.

**Old files** (U0b D2): the laptop's `<configDir>/sessions/<key>/` IS the shared store, so its logs keep working as laptop sessions. The session files an older `serve` left in `<configDir>/daemon/<key>/` are never loaded, moved, set aside or deleted by the new build; one start-up notice counts them and says how to keep hosting them (stop the daemon, move their `*.jsonl`, `*.state.json`, `*.aside`, `*.attachments`, `*.artifacts` into `sessions/<key>/`, leave `relay.json` and `deleted-sessions`). `tentacle logs <id>` still reads them in place.

**What it removes from Design A:**
- **RA2 is deleted.** No archived `serve` copy exists to re-seed: `off` is a release that turns the session back into a laptop session, not a close.
- **RA6 becomes S:** "a `host: daemon` uid → attach". The newer-copy comparison and the stale-copy fork guard disappear.
- **RA3 gets smaller:** no `messages` seed, and no laptop copy kept while the session is exposed (the TUI on `serve` saves nothing, like `connect`).
- **The "two copies of one uid" risk disappears.**
- **Cost:** one new method (`session/release`) and one new field (`adopt`). Both are free under §7 forward compat (fields and methods are free; an older `serve` answers `MethodNotFound` or ignores `adopt` → a clean refusal). No `PROTOCOL_VERSION` bump is needed.
- **AGENTS §7 persistence text** must be rewritten: one store per project, the writer named by the sidecar. That is a substantive rule change, so it rides the feat branch (§10).

**Overlap with `feat/windows-platform-core` (W2, running now).** W2 moves `projectKey` into a `paths` module (case-insensitive on win32, `windows-support.md:169-175`, `:353`). The unified store is keyed by that same function.
- Under §10 there is one code task at a time, so U lands after W2 merges and uses W2's `projectKey`.
- If W2 changes keys on any platform, the clean break absorbs it: the new store starts with W2's key and nothing old is read.

### U1 vs U2 vs U3

| | what | cost | what it leaves |
|---|---|---|---|
| **U1 — unify now, as RA0 before RA2** | the ownership rule plus a hop through adopt/release | U0a–U0c below (S + M + M) | RA2 deleted, RA6 S, and one copy per session from the first exposed session |
| U2 — two stores, the hop copies | Design A as written | RA2 (M, load-bearing) plus RA6 (S, load-bearing fork guard) | two files per exposed uid forever. The dedupe the owner asked for never happens |
| U3 — unify later | A now, unify after | U2's cost now, plus U1's later, plus reconciling copies that U2 created (by then they are real sessions to dedupe) | U3 pays twice, and the later unify would face a migration the clean break avoids today |

**Recommendation: U1.** Today there is no migration to do, by the owner's decision. Unifying first deletes RA2 and the hardest half of RA6, so the total work is about the same as U2 and the result has one copy per session. U3 is strictly worse than U1.

### Slices (replacing RA2; dependency order, after W2 merges)

| id | scope | Size | Blast |
|---|---|---|---|
| U0a | Pure modules: the sidecar `host` field and the minimal laptop sidecar schema (`DAEMON_STATE_VERSION` bump); `ownerOf(sidecar \| null)`; the reload filter; the laptop write-refusal predicate; table tests | S | contained |
| U0b | Store: the new root `<configDir>/store/<projectKey>/` for the laptop saver and `serve`. The laptop write re-checks `host` under `.<uid>.lock`. `serve`'s reload loads `host: "daemon"` only and stops setting aside sidecar-less logs. The AGENTS §7 persistence text is rewritten. Tests: a `serve` start beside a laptop session leaves it byte-identical (red today: set aside); a sealed laptop writer refuses after the flip (mutation: drop the re-check → double write) | M | load-bearing |
| U0c | Daemon and protocol: `session/release` (new method) and `session/open{adopt}` (new field). The adopt goes through the one-session reload path. Both ends wired, plus the JSON schema regenerated at merge. Tests: a crash at every step of the table above converges (in-memory rig plus a real temp store) | M | load-bearing |
| RA3′ | The `serve` target factory through freeze → flip → adopt, and the hop back through release → seed. There is no seed copy and no laptop saver for the exposed uid | M | load-bearing |
| RA6′ | `--resume` and `/sessions`: a `host: daemon` uid attaches to `serve` (starting it, per Q2) | S | cross-module |

RA1, RA4, RA5, RA7 and `/pair` are unchanged. RA2 is deleted.

### Owner questions

**Q-U1 — What the phone's list shows.** Recommended: **only the sessions `serve` hosts** (exposed with `/remote-control`, or started on the phone or a `connect` TUI). Laptop-only sessions stay invisible to devices. Alternative: every session of the project, read-only. That widens what a paired device can read to every local and pod session of the project.

**Q-U2 — `--resume` of a `serve`-owned session while `serve` is not running.** Recommended: **start `serve` and attach** (consistent with Q2: the session lives in `serve`). Alternative: take it back locally. With `.lock` free, no `serve` runs, so the TUI could flip the sidecar to `host: "laptop"` under the session lock safely.
```
  session ab12cd34 lives in serve (not running) — starting serve… ✓ attached
```

**Q-U3 — Name of the new root.** Recommended: **`<configDir>/store/<projectKey>/`**. It is neutral: it names neither "laptop" nor "daemon", which is the point. Alternative: `<configDir>/projects/<projectKey>/sessions/`, which leaves room for other per-project state later.
- **Command name (owner 2026-11-29): `tentacle serve` → `tentacle daemon`** (clean break, no alias; pre-public). Everywhere this doc says `serve` read `tentacle daemon` for the user-facing command; the sidecar field `host: "serve"` becomes `host: "daemon"`. The pods' internal `serve --stdio` is not user-facing (rename optional, same slice). Owner also wants flags (exact attachment to be confirmed): `--remote-control`, `--pair` (shows the QR + compare code at once), `--continue`, `--resume`.
- **Q-U3 store root (owner 2026-11-29): REUSE `<configDir>/sessions/<projectKey>/`** (not a new `store/`): a sidecar-less log = a laptop-written local session, which is exactly every existing file there → local history keeps working with no migration code. Old `serve` sessions stay in `<configDir>/daemon/<projectKey>/`, untouched, not loaded. U0b uses `sessions/`.
- **Flags (owner 2026-11-29), on BOTH `tentacle` and `tentacle daemon`:** `--remote-control` (open/continue a session already exposed: start the daemon if needed, then hop), `--pair` (show the QR + paste text + 6-digit compare code at once), `--continue` / `--resume` (as today, over the unified store, so they see daemon-hosted sessions too); combinable (`tentacle --continue --remote-control`). The slice plan defines what each flag means on `tentacle daemon` (e.g. `daemon --pair` = start + pair; `daemon --continue` = start + ensure the last session is hosted) and refuses a meaningless combination loudly.
- **Q-U1 what the phone lists (owner 2026-11-29): ONLY daemon-hosted sessions** (exposed with `/remote-control` or born on the phone); local sessions stay private until the user exposes them.
- **`--path <dir>` (owner 2026-11-29), on `tentacle` and `tentacle daemon`:** where the session is started / resumed / continued. Semantics: exactly as if launched from `<dir>` (`cd <dir> && tentacle …`) — the launch folder stays THE working folder (docs/feat/remove-tentacle-cwd.md: no separate tools cwd comes back); it selects the project (`projectKey`), the store folder under `sessions/`, AGENTS.md/config discovery and the tools' cwd together. A missing/non-directory path is refused before anything starts.
- **Q-U2 resume of a daemon-hosted session while the daemon is down (owner 2026-11-29): START IT AND ATTACH** (consistent with Q2); the session stays exposed.

**Execution order (orchestrator, after all owner answers, 2026-11-29):** after feat/windows-platform-core (W2, touches `projectKey`) merges: (1) rename `serve` → `tentacle daemon` (S, cross-module; first, so every later slice uses the new names); (2) U0a → U0b (store root = `sessions/`) → U0c; (3) RA1 → RA3′ → RA4 → RA5 → RA6′ → RA7; (4) `/pair` + the flags (`--remote-control`, `--pair`, `--continue`, `--resume`, `--path`) on `tentacle` and `tentacle daemon`. Load-bearing slices get a fresh-context Opus review each. The doc is promoted to docs/feat/ when (1) starts.

### Owner decisions — `tentacle ps` and session short ids (2026-11-29)

- **Short session id:** the first 6 hex chars of the session uid (no new hash, no format/protocol change), lengthened git-style only when two sessions in the listing share the prefix. Shown wherever sessions are listed (`tentacle ps`, `connect`'s list, `/sessions` — today 8 chars at `tui/src/sessions-panel.ts:133`, aligned to 6 —, the `--resume` picker); accepted wherever a session is named (`--resume`, `connect --resume`, `/sessions`, later `tentacle daemon stop`) as any unique prefix ≥ 4 chars; an ambiguous prefix fails listing the candidates (id · name · folder). Phone: only in the session info, not in the list. First check: the existing hint `connect --resume <8 chars>` (`sessions-panel.ts:326`) — no prefix match was found for sessions (only `devices-cmd.ts:253`), so it may be broken today.
- **`tentacle ps` = variant B, one row per SESSION** (owner: «voglio vedere le sessioni non il contenuto»): live sessions on this Mac — daemon-hosted ones and local ones open in a terminal (from the TUI's session lock) — plus kept workloads' sessions:

  ```
  $ tentacle ps
  ID      SESSION            WHERE                STATE           CLIENTS
  a3f9c2  fix login bug      daemon ~/tentacle    turn running    phone, 1 term
  7be104  refactor parser    daemon ~/tentacle    idle 12m        —
  c0d2e9  daily notes        daemon ~/assistant   idle 1h         phone
  51aa07  tests cleanup      local ~/tentacle     idle 3m         1 term (pid 9120)
  e8f310  (pod) tnt-a1b2     podman               running         1 term
  ```
  Discovery: the daemon records in each project folder + a pid check, then each live daemon is asked over its local socket with a short timeout (a hung one shows `not responding`, never blocks); local TUIs from their session locks. This Mac only (no network; `--remote` maybe later). `--verbose` adds the full uid, pid/port and the folder path. States are words/glyphs, never hue alone. Stopping a daemon: `tentacle daemon stop [--path]`.
- **Order:** the short-id slice goes FIRST (before the `serve` → `daemon` rename), after W2 merges (it touches `session-resume.ts`, whose cwd scope filter W2's path comparisons may change); the `ps` slice after RA4 (it needs the daemon record).
