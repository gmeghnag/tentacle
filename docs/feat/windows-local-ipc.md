# feat/windows-local-ipc — Local IPC on win32: authenticated named pipes for the control and hub sockets; `run --detach` on win32

> **Status:** implementation (APPROVED — see Orchestrator decisions)
> **Branch:** `feat/windows-local-ipc`
> **Size:** M · **Blast:** load-bearing · **Suited:** Opus executes; mandatory fresh-context Opus Review red-teaming §7 "pod is not trusted" / lifecycle (the control channel can disarm a run's exit net)
> **Changelog:** `changelog.d/windows-local-ipc.added.md`

## Context

*— claude-opus-5-5, 2026-12-01*

Slice W5 of `docs/eval/windows-support.md` (slice table `:361`, design note
`:154-163`). Two laptop-local sockets exist, both unix sockets guarded only by
file modes:

- the detached run's **control socket** (`packages/cli/src/control-socket.ts`):
  path `<runDir>/control.sock` or a 0700 `<tmp>/tentacle-<uid>/` fallback
  (`:132-159`), listened with `node:net`, then `chmodSync(path, 0o600)` (`:232`),
  unlinked before listen and on close (`:200`, `:237`); dialled by `attach`
  (`:252`, `attach-run.ts:154-155`). It carries `prepare`/`commit` — a
  hand-over that disarms the relay's exit net (`:7-9`), so whoever can dial it
  can steer a §7 lifecycle decision.
- the browser **hub socket** (`packages/cli/src/browser-host.ts`):
  `<configDir>/browser/hub.sock` (`:45-47`), dir 0700 + socket 0600
  (`:331-341`); dialled by every daemon's link (`browser-link.ts:70-71`), probed
  by `browser-install.ts:302` and `browser-status.ts:46`. A rogue hub could feed
  forged page content to the model; a rogue client could drive the browser.

On win32 neither guard exists. Native evidence (Windows PC, Bun 1.4.5,
2026-12-01; see Repro): a `node:net` pipe server's default DACL is
`D:(A;;FR;;;WD)(A;;FR;;;AN)(A;;FA;;;SY)(A;;FA;;;BA)` — **Everyone and
Anonymous can connect for read**, there is no explicit entry for the user, and
`chmod` has no meaning on a pipe. Today on win32 the relay's
`<runDir>/control.sock` listen fails (`lstat` → EACCES, triage
`.tentacle/tmp/windows-recount/TRIAGE.md:30`), so a detached run cannot be
handed over. Also, stopping a detached run is `process.kill(pid, "SIGTERM")`
(`pod-resident.ts:637`, called for a relay from `kept-cmd.ts:433` and
`attach-run.ts:601`), which on win32 is TerminateProcess: the relay's
graceful stop (`relay.ts:277-292`: cancel the turn, save, delete on `--rm`)
never runs — a §7 save-before-delete gap.

Native fails owned by W5 (TRIAGE `:30`): `control-socket` 2, `browser-host` 1,
`serve-resident` 2 (inferred). W4 handed over `cli/run-state` and `cli/relay`
detached-run fails (`docs/feat/windows-signals.md:55-60`).

Not in scope: native-messaging registration on Windows (W12 — so the hub is
not yet reachable from Chrome on win32), Docker/Podman pipes (W8) and k8s from
Windows (W9) — so an end-to-end `run --detach` against a real engine on win32
waits for W8/W9; W5 makes the relay, its hand-over and its stop correct on
win32, proven with the relay's injected resident (`relay.ts:131`). Process
start-time liveness (`ps`, `run-state.ts:390-396`) is W7: on win32 `procOf` is
`undefined`, so `holderAlive` degrades to `kill(pid,0)` (`pod-resident.ts:193-197`).

**Repro** (orchestrator, Windows PC, 2026-12-01 04:30; `.tentacle/tmp/windows-local-ipc/pipe-probe2.ts`):

```ts
// W5 load-bearing probe (run natively on win32): what DACL does a Bun
// node:net named pipe get, and does a second listen on the same name fail?
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createConnection, createServer } from "node:net";

const name = `\\\\.\\pipe\\tentacle-probe-${randomBytes(8).toString("hex")}`;
console.log("bun", Bun.version, "pipe", name);
const server = createServer((s) => { s.on("error", () => {}); s.end("hello\n"); });
await new Promise<void>((ok, ko) => { server.once("error", ko); server.listen(name, () => ok()); });
try {
  const sddl = execFileSync("powershell", ["-NoProfile", "-Command",
    `$p = New-Object System.IO.Pipes.NamedPipeClientStream('.', '${name.split("\\").pop()}', [System.IO.Pipes.PipeDirection]::In); $p.Connect(3000); $p.GetAccessControl().GetSecurityDescriptorSddlForm('All'); $p.Dispose()`],
    { encoding: "utf8" });
  console.log("SDDL", sddl.trim());
} catch (e) { console.log("Get-Acl failed", String(e)); }
const second = createServer();
await new Promise<void>((ok) => {
  second.once("error", (e) => { console.log("second listen error:", (e as NodeJS.ErrnoException).code); ok(); });
  second.listen(name, () => { console.log("second listen SUCCEEDED"); second.close(); ok(); });
});
const got = await new Promise<string>((ok) => {
  const c = createConnection(name); let buf = "";
  c.on("data", (d) => { buf += d; }); c.on("close", () => ok(buf)); c.on("error", (e) => ok(`error ${String(e)}`));
});
console.log("same-user dial:", JSON.stringify(got));
server.close();
```

```
bun 1.4.5 pipe \\.\pipe\tentacle-probe-33f6e29633ea392a
SDDL O:BAG:S-1-5-21-704311490-1747706258-3572130710-513D:(A;;FR;;;WD)(A;;FR;;;AN)(A;;FA;;;SY)(A;;FA;;;BA)
second listen error: EADDRINUSE
same-user dial: "hello\n"
user laptop-8pji0g6s\giuli  S-1-5-21-704311490-1747706258-3572130710-1001 (Administrators; elevated ssh session → owner BA)
```

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**On win32 the pipe's ACL cannot be made owner-only from `node:net`, so the
guarantee must come from the bytes: a peer is accepted only after proving it
holds a secret that only the user's own processes can read.** Proven:

- No ACL seam: `serveControl`/the hub call plain `createServer` + `listen(path)`
  (`control-socket.ts:202,227`, `browser-host.ts:336-339`); `node:net` exposes
  no security-descriptor option, and the probe shows the resulting DACL grants
  Everyone/Anonymous read (Repro). Rebuilding the server on `CreateNamedPipeW`
  via `bun:ffi` would replace libuv's overlapped accept loop — rejected (D1).
- A user-only place for the secret exists: `configDir` on win32 is
  `<home>/.config/tentacle` with `home = homedir()` = `%USERPROFILE%`
  (`config/src/load.ts:564-579`); the run dir and `browser/` live under it.
  Every session log already relies on that directory's ACL (inherited from the
  profile: user, SYSTEM, Administrators). A token there is no more exposed than
  the conversation it protects (D5).

### Preconditions

- Bun honours pipe paths in `node:net` `listen`/`createConnection` on win32,
  and same-user dial works (Repro; also eval `:521-522`).
- A live pipe name cannot be listened twice (`EADDRINUSE`, Repro) — a second
  hub finding a live one keeps today's "exit" path (`browser-host.ts:332`).
- `owner.json` already carries a non-default control address (`run-state.ts:84-85,210`;
  written by the relay when it differs from `<dir>/control.sock`, `relay.ts:237-239`;
  read by attach, `attach-run.ts:154-155`) — the pipe name rides it, no format change.
- The relay has ONE stop closure (`relay.ts:277-292`) installed through
  `deps.onStop ?? stopOnSignals` (`:110-125`); a control `stop` reuses it.
- The relay survives its launcher on win32: `spawn(..., {detached:true})`
  (`relay.ts:796`) is `DETACHED_PROCESS` and survives console close
  (`docs/feat/windows-signals.md:79-85`); `selfCommand` already knows `bun.exe`
  (`pod-resident.ts:88-90`).
- `kill(pid, 0)` works on win32 (eval probe); `alive()` uses it
  (`pod-resident.ts:603-613`).
- §7 single broker / one session path: untouched — neither socket carries
  session frames (`control-socket.ts:4-5`, `browser-host.ts:5-6`).

### Design

**Seam: `packages/core/src/platform/local-endpoint.ts`** (pure, beside
`paths.ts`/`signals.ts`):
- `endpointAuth(platform)` → `"file-mode"` (POSIX: today's behaviour,
  unchanged) | `"token"` (win32).
- `pipeName(kind: "control" | "hub", rand = randomBytes(16))` →
  `\\.\pipe\tentacle-<kind>-<32 hex>`. **Random, never `hash(dir)`**: a
  predictable name can be pre-created by another local user (a squat → our
  listen gets EADDRINUSE, a DoS). Recorded in user-private files (below).
- `isPipePath(p)` (`\\.\pipe\` prefix, case-insensitive) — the only branch the
  IO code needs (skip `chmod`/`rm`/`lstat`/`SUN_PATH_MAX` on a pipe).
- `newToken()` (32 random bytes, hex); `proof(token, role: "server"|"client",
  kind, clientNonce, serverNonce)` = HMAC-SHA256 over
  `tentacle-local/1\n<role>\n<kind>\n<cn>\n<sn>`; `proofOk(a, b)` with
  `timingSafeEqual` (length-checked).

**Handshake: `packages/cli/src/local-auth.ts`** (thin socket glue), used only
when auth is `"token"`. Mutual, the token never on the wire:
1. client → `{"auth":1,"nonce":cn}\n`
2. server → `{"auth":1,"nonce":sn,"proof":proof(server)}\n`
3. client checks the server proof — fail ⇒ destroy, report "not ours" — then
   → `{"proof":proof(client)}\n`
4. server checks — fail ⇒ destroy. Only then is the socket handed to the
   existing protocol code, **with any bytes already buffered past the proof
   line** (a coalesced first request must not be lost).
Each handshake line is capped at 512 bytes; the server gives a dialler 2 s to
finish (then destroys). Kind is bound into the MAC, so a hub token can't open
a control pipe. A same-principal guarantee, matching POSIX 0600: whoever can
read the user's configDir (the user, SYSTEM, elevated admins ≈ root) can dial;
nobody else, local or over SMB (the DACL even denies them write; the token
makes that moot).

**Control (`control-socket.ts`):**
- `controlSocketPath(runDir, stem, env)` gains `env.platform`; win32 ⇒
  `pipeName("control")` (no fallback dir, no length limit). POSIX unchanged.
- `serveControl(path, handlers, opts?: { token?: string })`: with a token,
  every accepted socket runs the server handshake before `lines()`; on a pipe
  path no `rmSync`/`chmodSync`.
- `dialControl(path, opts?: { token?: string })`: with a token, the client
  handshake runs before `resolve(conn)`; a failed handshake resolves `null`
  (same as "nothing listens"; the callers' existing liveness/"join" logic
  applies).
- Token file `<runDir>/control.token` (`writeFileSync`, mode 0o600 — a no-op
  on win32, ACL inherited, D5): written by the relay BEFORE listening, removed
  by `close()`; read by attach. Helpers `writeControlToken` /
  `readControlToken` (missing/unreadable ⇒ `undefined` ⇒ dial skipped as "no
  socket": S2's existing refusal).
- New op `stop` in `parseControl` (+ `ControlRequest`): the relay answers
  `{ok:true}` and calls the same stop closure as a signal (`relay.ts:277`
  refactored into `const requestStop = () => {…}`, passed to `onStop` and
  called by `onControl`). Additive; `CONTROL_SCHEMA_VERSION` stays 1 (an older
  relay answers `invalid` → the caller falls back to the hard stop below).
- `stopDetachedRun(runDir, graceMs, procOf, platform)`: POSIX ⇒
  `residentStop` (unchanged, SIGTERM). win32 ⇒ dial the owner's control (with
  token), send `stop`, poll `alive` until `graceMs`, then `process.kill(pid)`
  (TerminateProcess = today's SIGKILL path; the exit net's existing "not saved
  — workload kept" rules apply, §7). Default of `kept-cmd.ts:79/433` and
  `attach-run.ts:601` (both today `residentStop`).

**Relay (`relay.ts:195-198, 556-571`):** passes `platform`; when
`endpointAuth` is `"token"`, mints a token, writes `control.token`, serves
with it. Record path (`:237`) unchanged — a pipe name is never
`<dir>/control.sock`, so it is recorded.

**Attach (`attach-run.ts:154-155`, every `dialControl` call):** reads
`control.token` when `isPipePath(address)`; passes it.

**Hub (`browser-host.ts`):**
- Endpoint record `<configDir>/browser/hub.json` `{schemaVersion:1, pipe, token}`
  on win32 only. `hubEndpoint(configDir, platform)` →
  POSIX `{path: hub.sock}` | win32 the record (or `null`).
- `start()` on win32: if `hub.json` names a pipe and an authenticated probe
  answers ⇒ `return false` (a live hub, today's `:332` semantics); else mint
  name + token, write `hub.json`, listen (EADDRINUSE ⇒ throw, like today),
  serve each connection through the server handshake. `stop()` deletes
  `hub.json` only if it still names our pipe.
- `probeSocket(path)` → `probeHub(configDir, platform)` (authenticated on
  win32); callers `browser-install.ts:302`, `browser-status.ts:46`,
  `browser-host.ts:332`.
- `browser-link.ts:70-71`: resolves the endpoint per connect (a hub restart
  mints a new name); runs the client handshake before the existing hello.
  `BROWSER_LINK_VERSION` unchanged (POSIX wire unchanged; win32 had none).

#### Orchestrator decisions

- **D1 — authenticate in-band (token + mutual HMAC) over `node:net`
  (recommended, chosen)** vs an explicit pipe DACL via `bun:ffi`
  `CreateNamedPipeW` (reimplements libuv's accept/IO loop in FFI: large,
  fragile, still no server authentication for the client) vs `127.0.0.1` TCP +
  token (same token need, plus a port any local process — and firewall
  rules — can see). **Does not weaken §7**: the accepted principal set equals
  POSIX 0600-in-0700 (the user + root-equivalents).
- **D2 — handshake only where `endpointAuth` is `"token"` (win32)**; POSIX
  keeps file modes and its wire byte-for-byte. Tests force token mode on macOS
  so the code is exercised everywhere. (Uniform-everywhere was rejected: it
  changes the POSIX wire and adds a token-file failure mode for no gain.)
- **D3 — random pipe names recorded in private files** (owner.json `control`,
  `browser/hub.json`), not `hash(dir)` (pre-squat DoS).
- **D4 — graceful stop of a relay on win32 = authenticated control `stop`**,
  TerminateProcess only after the grace (POSIX SIGTERM path unchanged). Same
  principal as POSIX's SIGTERM sender.
- **D5 — the token files inherit the configDir ACL** (the same trust as the
  session logs beside them; a configDir readable by others already leaks every
  conversation). Hardening every private file is W6 (`secure-file`); Execution
  records the native `icacls` of a token file in the default configDir.
- **D6 — the 2 `serve-resident` fails**: Execution step 0 reads their native
  error; if they are the pod resident (Linux-only, eval `:44`), mark them
  `posixOnly("os")` and update the pinned count in
  `scripts/test/posix-only.test.ts`; if they are W5 sockets, fix them here.

No owner question: the non-elevated pipe owner SID is irrelevant to this design
(nothing depends on the DACL).

### Files

Dependency order:
1. `packages/core/src/platform/local-endpoint.ts` (new) + export in
   `packages/core/src/index.ts:43-44`; test `packages/core/test/platform-local-endpoint.test.ts`.
2. `packages/cli/src/local-auth.ts` (new); test `packages/cli/test/local-auth.test.ts`.
3. `packages/cli/src/control-socket.ts` (win32 path, token option, `stop` op,
   token helpers, `stopDetachedRun`); `packages/cli/test/control-socket.test.ts`.
4. `packages/cli/src/relay.ts` (token, `requestStop`, `stop` op);
   `packages/cli/test/relay.test.ts`.
5. `packages/cli/src/attach-run.ts`, `packages/cli/src/kept-cmd.ts` (token on
   dial, `stopDetachedRun` default); their existing tests.
6. `packages/cli/src/browser-host.ts`, `browser-link.ts`, `browser-install.ts`,
   `browser-status.ts`; `packages/cli/test/browser-host.test.ts` (+ link test).
7. Possibly `packages/cli/test/serve-resident.test.ts` + `scripts/test/posix-only.test.ts` (D6).
8. `changelog.d/windows-local-ipc.added.md`.
No `@tentacle/protocol` change ⇒ no `protocol.d/` note.

### Failure modes

- **Dialler without / with a wrong token** (another user, a same-user process
  that can't read configDir, a remote SMB client): server destroys before any
  frame is parsed; `onRequest`/hub op never runs.
- **Squatter on a stale name** (relay crashed, owner.json still names its
  pipe; another user created it): it cannot produce the server proof ⇒ the
  client destroys without sending anything but a nonce ⇒ `dialControl` →
  `null` ⇒ attach's existing dead-relay path (lock free ⇒ plain join).
- **Replay** of a captured proof: nonces differ per connection ⇒ refused.
- **Cross-kind** (hub token on control): kind in the MAC ⇒ refused.
- **Slow-loris / garbage before auth**: 2 s deadline, 512-byte line cap ⇒ destroy.
- **Coalesced bytes** (client proof + first request in one chunk): leftover
  buffer handed to `lines()` — tested.
- **Token file missing/unreadable** at attach: no dial ⇒ the existing "no
  control socket" refusal (`relay.ts:569-570` message family), never an
  unauthenticated dial.
- **Relay crashes after writing the token, before listen**: stale token file;
  the next relay overwrites it; attach dials a dead name ⇒ `null`.
- **Hub restart**: new name + token in `hub.json`; links resolve per connect;
  a link mid-connect to the old name gets ENOENT ⇒ existing reconnect.
- **Two hubs race on win32**: both find no live hub, both mint; the second
  `hub.json` write wins but its listen succeeds on a different random name —
  ⇒ the first hub becomes unreachable. Converge: after listen, re-read
  `hub.json`; if it does not name our pipe, close and `return false`
  (one hub survives). Tested with two `start()`s.
- **`hub.json` read during its write** (W7 EPERM/partial class): write to a
  temp file + rename; a parse failure on read = "no hub" ⇒ retry on next
  connect. Rename EPERM under a concurrent reader is W7 — logged, not silent.
- **`stop` op on a relay already handed over**: same closure ⇒ `stopAfterCommit`
  branch (`relay.ts:278-285`). Older relay ⇒ `invalid` ⇒ hard stop after grace.
- **Relay ignores `stop` past the grace**: TerminateProcess; no exit handler
  runs ⇒ the §7 SIGKILL rules (`… lost · not saved`, workload kept).

### Tests

Red first (each assertion fails on current code for the property, not an import):
- `platform-local-endpoint.test.ts`: `endpointAuth` per platform; `pipeName`
  shape + two calls differ; `proof` differs by role/kind/nonce; `proofOk`
  rejects wrong length and one-bit flips.
- `local-auth.test.ts` (real `node:net` on a unix socket in a temp dir, auth
  forced): good pair connects; **no-token dialler ⇒ server never invokes the
  handler (spy) and closes**; wrong token ⇒ same; **fake server without the
  token ⇒ client sends nothing beyond the nonce line (capture bytes) and
  reports failure**; replayed proof refused; cross-kind refused; 2 s deadline
  (small injected timeout) destroys; oversize line destroys; coalesced proof +
  request delivered intact. Mutation: make the server skip the check ⇒ the
  no-token test must fail.
- `control-socket.test.ts`: `controlSocketPath` with `platform:"win32"` ⇒ a
  pipe name, two calls differ; `serveControl`/`dialControl` with a token
  round-trip; dial with the wrong token ⇒ `null` and handler not called;
  `parseControl` accepts `stop`; `stopDetachedRun` (injected dial/kill/alive)
  sends `stop`, then kills only past the grace; POSIX branch calls `residentStop`.
- `relay.test.ts`: control `stop` runs the same path as a signal (turn
  cancelled + saved, same events as the existing SIGTERM test); token file
  exists while serving and is gone after close.
- `browser-host.test.ts`: win32-mode start writes `hub.json`; a second start
  with a live authenticated hub returns `false`; a link without the token is
  refused before hello; two concurrent starts leave exactly one hub.
- **Native (Windows PC, `%USERPROFILE%\tentacle-w2`, method
  `.tentacle/tmp/windows-recount/`)**: red on the branch base for
  `control-socket`, `browser-host`, `relay`, `run-state`, `serve-resident`;
  green after, with the new tests running on REAL pipes (they are not
  `posixOnly`). Record `icacls` of a `control.token` under the default configDir.

**Unverified (stated, not blocking):** refusal of a *second OS account* is
argued (DACL denies it write; it cannot read the token) and covered by the
no-token tests, not run as another user. To verify: on the PC, `runas
/user:<other>` a 10-line dialler against a live control pipe ⇒ expect a
refused/closed connection.

## Execution

The first execution (`ec28f110`, `b506cc73`) left no record here.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-01*

- **F1 (draining relay):** `stopDetachedRun`'s win32 branch
  (`control-socket.ts`) takes its pid from `lockHolder`, as `residentStop`
  does. `owner.json` now only names the control address. The older win32 tests
  hold a real lock (`.lock.1` = `ppid`, `kill` injected). Drift from the
  Design: it said to dial "the owner's control" and did not name the pid source.
- **F2 (plan items):** `statusBrowser` uses `probeHub(configDir, platform)`
  (`browser-install.ts`); added `changelog.d/windows-local-ipc.added.md`.
- **D6:** native errors read from the earlier recount
  (`.tentacle/tmp/windows-recount/new/…serve-resident….err`). It has 4 fails:
  two are missing `sleep`/`sh`; the other two are the real-process
  `serve --resident` tests (lock never seen, no resident). Those two drive the
  Linux-only pod resident and are now `posixOnly("os")`, pinned at 2. That they
  are the 2 left in the later count is inferred; their cause on win32 was not
  investigated further.
- **Red** (tests added, source unchanged): 34 pass, 4 fail — status
  `Received: "chrome link: not running …"`; draining relay `Expected: true,
  Received: false`; the kill-past-grace and nothing-to-stop tests, now
  lock-based.
- **Mutations** (each reverted):
  - F1, `kind !== "relay" → return false` restored ⇒ 14 pass, 1 fail
    (`a draining relay … is still asked, then killed`: `Expected: true,
    Received: false`).
  - F2, status probes the POSIX socket (`probeHub(dir, "linux")`) ⇒ 22 pass,
    1 fail (`browser status finds the live piped hub`).
- **Tests:** 12 affected files, 373 pass / 0 fail; after the last revert and
  reformat, `control-socket`, `relay`, `kept-cmd`, `attach-run`: 239 pass /
  0 fail. `biome check` on the changed files is clean. Full gate: the script's.
- **Low items** (two live hubs in one interleaving; server proof check pinned
  only by the replay test): not changed.
- **Not run:** the Design's native win32 runs and the `icacls` record (D5). To
  verify, use the `.tentacle/tmp/windows-recount/` method on the PC.

### Gate fix

*— claude-sonnet-5-5, 2026-12-01*

- The gate failed `bundle-node-free` and `node-builtins-guard`: the seam put
  `node:crypto` in `@tentacle/core`, which the phone bundles. A subpath export
  fixes only the first: the second scans every file in `core/src`.
- **Drift from the Design and Files 1:** the seam is now
  `packages/cli/src/local-endpoint.ts` (its only consumer), its test
  `packages/cli/test/local-endpoint.test.ts`; the `core/src/index.ts` export is
  gone. Only imports and comments changed. The guards are unchanged.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; SAME model as the planner, a different model executed — shared planner blind spots possible)

**Verdict: REQUEST-CHANGES**

Findings:
1. **MEDIUM — win32 never stops a draining relay.** `stopDetachedRun` (`packages/cli/src/control-socket.ts:463-466`) picks its target from `owner.json` and returns `false` unless `kind === "relay"`. After a hand-over the TUI rewrites `owner.json` as `kind:"tui"` (`attach-run.ts:452-473`) while the relay keeps the lock and drains. That is exactly the case the `--rm` quit path calls it for (`attach-run.ts:616-626`, after `relayDraining` says true). Scenario (win32, `run --detach --rm`, attach, `/quit`): nothing is sent or killed, `acquireResidentLock` fails, the workload is NOT deleted. Repro `.tentacle/tmp/windows-local-ipc/drain.ts`: `owner{kind:"tui"}` + token + `alive:()=>true` ⇒ `result false calls []`. POSIX `residentStop` targets the lock holder. Fix: take the pid from `lockHolder` (the relay answers `stop` even when handed over, `relay.ts:519-527`).
2. **MEDIUM — plan items not done.** `browser-install.ts:302` still probes `hub.sock`, so `tentacle browser status` always says "not running" on win32. `probeHub` is imported at `:19` but never used. Also missing: `changelog.d/windows-local-ipc.added.md` (plan Files 8), D6's `serve-resident` triage, and the Execution section (still empty).

Low (not blocking): the hub's two-start convergence (`browser-host.ts:494-500`) still leaves two live hubs when the first re-reads `hub.json` before the second writes it. The server-side proof check is pinned only by the replay test: the "no/wrong token" tests stop at the client's own check.

Gate: 7 touched files, 275 pass / 0 fail. `bun run lint` is clean and `bun run typecheck` is clean. I did not run the full suite.
Mutations (each reverted, tree clean afterwards): server skips the client-proof check ⇒ 1 fail (replay test). Relay ignores `stop` ⇒ 2 fails.
Attacks tried: reflection or cross-role (refused by the role in the MAC), cross-kind (refused by the kind in the MAC), coalesced bytes (buffered, not lost), a squatter on a stale name (only the nonce is ever sent to it), a draining relay (finding 1).
Holds: the handshake design, the POSIX wire unchanged, the token never sent and no unauthenticated dial.
Executor: the code is clean and well commented, but it left out plan items in finding 2 and wrote no Execution record.

### Round 2

*— claude-opus-5-5, 2026-12-01* (fresh context; same model as round 1)

**Verdict: APPROVE**

Reviewed every change since round 1: `9fc74a4d` (the fixes) and `ac3efb41` (the gate fix, which moves `local-endpoint.ts` from `@tentacle/core` into `packages/cli/src/`, because core must import no Node built-in for the phone bundle).

- **Finding 1, fixed.** `stopDetachedRun` now targets the lock holder (`control-socket.ts:460-464`). It reads `owner.json` only for the pipe address. A new test covers it: a draining relay whose `owner.json` is the TUI's is asked to `stop`, then killed. Mutation (bring back the `kind !== "relay"` early return) ⇒ that test fails. The removed `alive()` pre-check is covered by `lockHolder`'s own liveness check.
- **Finding 2, fixed.** `browser-install.ts:302` now uses `probeHub(configDir, platform)`, with a new `browser status` test. Mutation (force `"linux"`) ⇒ that test fails. The changelog fragment is added. D6 is done: both real-process `serve-resident` tests are `posixOnly("os")`, and the pinned count in `scripts/test/posix-only.test.ts` is updated. The Execution section is written.
- **Regressions:** none found. The module move leaves no stale import (typecheck is clean).
- Gate: 9 touched files, 325 pass / 0 fail. `bun run lint` is clean and `bun run typecheck` is clean. I did not run the full suite.
- Both mutations were reverted; the tree is clean.
- The round-1 low findings (the two-hub race window, the server-side check pinned only by the replay test) are still open and do not block.
