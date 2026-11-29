# eval/remote-control — expose a live local session on the relay via `serve`

> **Command label (owner 2026-11-29):** `/remote-control` (renamed from the brief's `/remote-access` throughout; the file/slug stays `remote-access`).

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
