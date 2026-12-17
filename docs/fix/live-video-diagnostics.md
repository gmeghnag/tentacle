# fix/live-video-diagnostics — evidence for a blank live picture

> **Status:** implementation (APPROVED — orchestrator, owner-delegated)
> **Branch:** `fix/live-video-diagnostics`
> **Size:** M · **Blast:** cross-module · **Suited:** Sonnet exec (Go + Swift + TS + mobile, one slice each, in the order below) · fresh-context review recommended (three languages, one new RPC method)
> **Changelog:** `changelog.d/live-video-diagnostics.added.md` — one bullet: the daemon log now records each live stream's start, connect and stop (with the reason) and the phone's playback report; the Mac helper's log is size-capped.

## Context

*— claude-opus-5-5, 2026-12-17*

**Owner, live, 2026-12-17** (iPhone build 19, daemon 0.14.0+04f6d16a9f52): the
expanded lease banner showed «● Live», «HD · 1172×976» / «Automatica · 1172×976»,
the quality buttons, Add 10 min and Stop, but **no picture**.

What is known, and from where:

- The picture is the expanded banner's WebView (`apps/mobile/src/screens/DesktopLeaseBanner.tsx:149-163` → `apps/mobile/src/screens/DesktopLiveView.tsx`).
- «● Live» = the phone's ICE state reached `connected|completed` after the Mac's answer (`apps/mobile/src/desktop-lease-view.ts:486-492`, set at `:591-599`).
- 1172×976 is the page's `<video>` `resize` event (`apps/mobile/src/desktop-live-page.ts:154-157`): the decoder knew the size, so at least a header/first frame arrived.
- The macOS unified log shows 5 captures 10:13:14–10:14:09.5, two lasting exactly 12.5 s. Hypothesis (UNPROVEN): the phone's connection-lost path — `disconnected` + a 5 s grace (`desktop-lease-view.ts:600-607`, `LIVE_ICE_MS` `:26`) — then a stop.
- The sidecar alone streamed fine for 20 s on loopback (`.tentacle/tmp/live-video-nothing/`).

Why nothing can be decided yet: **no layer records anything.**

- The sidecar's stderr is `/dev/null` (`native/desktop-mac/Sources/TentacleDesktop/Sidecar.swift:219-221`), and the sidecar writes nothing to stderr anyway (`native/media-sidecar/main.go:13-20`: exit codes only).
- The sidecar does report WHY it failed (`state failed` + `reason` `ice|bad-offer|no-h264|internal`, `native/media-sidecar/session.go:234-236,556-569`, constants `framing.go:225-232`), but the helper drops the reason: `SidecarMessage.state(String)` (`Sidecar.swift:105,128-130`), and `SidecarEnd.failed` has no detail (`Sidecar.swift:257-262`). The daemon sees only `stopped{failed}` (`LiveStreams.swift:181-188,384-401`).
- The daemon logs nothing about streams: `liveStart`/`liveStop`/`onStreamEvent` (`packages/tools/src/desktop.ts:911-989`) have no log hook, and the lease-end and helper-exit drops are silent too (`desktop.ts:992-1003`, `:2656-2661`).
- The phone page reports only `offer|ice|size|error` (`desktop-live-page.ts:63-67`): nothing about frames decoded or the `<video>` element's state.
- `bun run media:test` (`package.json:37`) fails `TestIceServersFromFilter`: case "more than 4 URLs truncated" (`native/media-sidecar/ice_test.go:44-48`) wants `ICEServer{URLs}` while `iceServersFrom` always sets `Credential: server.Credential` (`framing.go:181`). `webrtc.ICEServer.Credential` is an `interface{}`, so `""` ≠ `nil` under `reflect.DeepEqual`.

The task: build the DIAGNOSTICS, not a guessed fix. Then the owner re-runs the
test and the data decides the cause (a follow-up task).

**Repro** (the missing evidence; the executor re-runs these on the branch base before any edit and pastes the output into Execution):

```sh
rg -n '"/dev/null"' native/desktop-mac/Sources/TentacleDesktop/Sidecar.swift   # 219-221: fd 0/1/2
rg -n 'log|Stderr' native/media-sidecar/main.go native/media-sidecar/session.go # no stderr writer
rg -n 'log' packages/tools/src/desktop.ts | rg -i live                          # no stream log line
bun run media:test                                                              # TestIceServersFromFilter FAIL
```

The planner could not run `go test` (no approval in this session), so the
`media:test` failure is cited from the owner's report and the code above. The
executor captures its real output.

## Implementation

*— claude-opus-5-5, 2026-12-17*

### Load-bearing assumption

**Every layer that sees a stream end already knows the end reason, and simply
never writes it down.** The change only carries and records facts that exist:

- the sidecar knows the reason (`session.go:556-569`, `failure()` `:375-453`);
- the helper knows which side ended (`LiveStreams.swift:181-188` `onEnd` vs `onEncoderStop`, `endFailed` `:328-342`, `stop(reason:)` `:225-240`);
- the daemon toolset is the one place every end passes through: phone stop (`desktop.ts:962-970`), helper event (`:972-989`), lease end (`:992-1003`), helper exit (`:2656-2661`), and the connection closing (`packages/daemon/src/connection.ts:447-449`);
- the phone knows "lost" vs "closed by the person" (`desktop-lease-view.ts:600-610` vs `endLive` `:440-453`).

So no new state machine is needed: logging + one detail field + one optional
stop reason + one report method.

### Preconditions

- **Additive is safe on the wire.** Protocol payloads are strip schemas: an older daemon drops an unknown `reason` on `desktop_live_stop` (`packages/protocol/src/desktop.ts:221-224`). An older daemon answers a new method with `MethodNotFound`, which the client already maps to `{ok:false, reason: DESKTOP_OLD_DAEMON}` (`packages/client/src/remote-client.ts:2221-2235`). ⇒ no `PROTOCOL_VERSION` change and no `protocol.d/` note.
- **The helper → TS event is strip too.** `DesktopHelperEvent` is a non-strict `z.object` (`packages/tools/src/desktop-wire.ts:539-550`), so a new optional `detail` member is dropped by an older TS. A new `state` VALUE is NOT safe: the `state` enum has no `.catch` (`:543`), and a line that is neither an event nor a reply kills the child (`:553-557`). ⇒ new information goes in a NEW optional member, never in a new `state` value.
- **The helper's stderr is already a file.** `createDesktopLink` spawns the helper with `stderr: <configDir>/desktop/helper.log`, opened for append (`packages/cli/src/desktop-link.ts:206-209,339-348,469-477`). It is uncapped today. A sidecar that inherits the helper's fd 2 writes into it.
- **The daemon log is `onAudit`.** `serve` prints audit lines as `HH:MM:SS <line>` through `say.log("daemon.log", …)` (`packages/cli/src/main.ts:2172`). The share starter already uses the same sink (`packages/cli/src/serve.ts:1062`). The desktop link is built in `serve` at `serve.ts:775-799`.
- **The phone's page messages go through one validator** (`parseLiveMessage`, `desktop-live-page.ts:73-113`) and one dispatch (`DesktopLiveView.tsx:44-48` → `liveEvent`, `desktop-lease-view.ts:579-611`).
- **The page is an untrusted renderer** (`desktop-live-page.ts:5-8`). Its report is validated in the app AND in the daemon. Only numbers and closed enums reach the log.
- **§7 trust rules: none weakened.** The report is device-only (`requireDesktopDevice`, as `connection.ts:876-895`), creates no authority, and logs no free text. The sidecar log never sees a credential, token or SDP. The pod rules do not apply (live video is `serve`-only, `serve.ts:790-792`; a pod/worker has no port, `hosted-session.ts:5487-5503`).

### Design

**(1) Sidecar stderr → the helper's log, capped and rotated.**

- *Swift.* `spawnSidecar(executable:arguments:stderr:)` gains `stderr: Int32? = nil` (nil = today's `/dev/null`). When it is `STDERR_FILENO`, use `posix_spawn_file_actions_addinherit_np(&actions, 2)`, because `POSIX_SPAWN_CLOEXEC_DEFAULT` (`Sidecar.swift:226`) would otherwise close it. Any other fd: `adddup2(fd, 2)`. `Sidecar` passes `STDERR_FILENO` in production (the `LiveStreams.swift:485` path); tests pass a temp file. fd 0/1 stay `/dev/null`.
- *Go — what the sidecar writes.* A small `diag.go` with:
  - `logLine(now, event string, fields []kv) string`: a PURE formatter. The line is `<RFC3339ms> sidecar[<pid>] <event> k=v …`. Values are restricted to `[A-Za-z0-9._:/-]`, anything else becomes `?`, and each value is ≤ 64 chars.
  - `diagLog`: an `io.Writer` wrapper with a per-process cap of 400 lines, then one `log-capped` line, then silence. Writes are best-effort: an error is ignored and never ends the stream.
- *Go — the events.*
  - `hello`.
  - `offer ice=<n> schemes=stun,turn/udp maxBps=<n>`: counts and schemes ONLY. Never a URL host, username, credential, SDP, ufrag or fingerprint.
  - `answer fec=… playoutDelay=…`.
  - Every `PeerConnectionState` and `ICEConnectionState` change.
  - `selected-pair local=<host|srflx|relay>/<udp> remote=<…>`: candidate TYPES only.
  - `state failed reason=<r>`.
  - Every 5 s while connected: `stats aus=<n> keyframes=<n> bytes=<n> pli=<n> nack=<n> dropped=<n>`. These are counters the sidecar keeps itself on its write/RTCP paths, with no pion stats API dependency.
  - `end cause=<stop|eof|failed>`.
  - The Go runtime's own panic trace also lands in the file (fd 2), which is the point.
- *TS — rotation.* `openLog` (`desktop-link.ts:340-348`) rotates before it opens: if `helper.log` is > 4 MiB, rename it to `helper.log.1` (replacing the old one), then open a fresh one. This is a pure decision `helperLogRotation(size) → "keep"|"rotate"` plus the rename. Rotation happens at each helper spawn; within one helper process, the 400-line cap per sidecar process bounds growth (see Notes).
- *Go test fix.* In `ice_test.go:44-48`, set the wanted case's `Credential: ""`. The code's behaviour is right as is: a STUN server with an empty credential is valid in pion.

**(2) One daemon line per stream start / connect / stop, with the reason.**

- *Helper (Swift).*
  - `SidecarMessage.state` carries the sidecar's `reason` (`.state(String, reason: String?)`).
  - `SidecarEnd.failed` becomes `.failed(detail: String)`, where the detail is one of:
    - the sidecar's reason (`ice|bad-offer|no-h264|internal`),
    - `peer-closed` (`state closed`),
    - `sidecar-exit` (EOF/exit),
    - `violation`,
    - `hello-timeout`,
    - `write-stall`,
    - `spawn`.
  - The helper adds its own causes: `capture` (`endFailed`, `LiveStreams.swift:328-342`), `encoder` (`onEncoderStop` while still leased, `:185-188`) and `answer-timeout` (`:212-218`).
  - The `stream` `stopped` event gains an optional `detail` member, in `DesktopEvent` (`Protocol.swift`) and in `StreamEventReason`'s neighbourhood. `reason` keeps today's values exactly (`failed|lease-ended|stopped`).
- *TS wire.* `DesktopHelperEvent.detail: z.string().regex(/^[a-z0-9-]{1,32}$/).optional().catch(undefined)` (`desktop-wire.ts:539-550`).
- *Toolset.* `createDesktopToolset` gains `log?: (line: string) => void`. `LiveEntry` (`desktop.ts:800-810`) gains `startedAt` and `connected`. Lines are built by a NEW pure module, `packages/tools/src/desktop-live-log.ts`; the session id is cut to 8 chars and lease ids and tokens never appear:
  - **start.** `live start session=<s8> quality=<auto|hd> result=answered` at `:957-959`. `result=refused reason=<r>` at each early return (`:918,:920,:944,:950,:955`). A refused start is also its own end, so no stop line follows it.
  - **connected.** `live connected session=<s8> quality=<q> size=<w>x<h>` on the FIRST `visible` or `format` event of the entry (`:972-989`). Capture starts only after the peer connects (`LiveStreams.swift:314-326`), so this line means "peer connected AND the Mac is capturing".
  - **stop.** `live stop session=<s8> reason=<r> [detail=<d>] after=<n.n>s connected=<yes|no>`, written EXACTLY ONCE per entry, by whichever end removes it first:
    - phone stop → the phone's `reason`, or `cancelled` when absent (an older phone);
    - connection closed (`connection.ts:447-449`) → `detached`;
    - helper `stopped` → its `reason` + `detail`;
    - lease ended (`:992-1003`) → `lease-ended`;
    - helper exit (`:2656-2661`) → `helper-exited`;
    - a newer start replacing the entry (`:922-923`) → `superseded`.
- *Wiring.* `serve.ts:775-799` passes `log: (line) => options.onAudit?.(line)` into `createDesktopLink`, which passes it on to the toolset (`desktop-link.ts:164-182`).
- *Phone stop reason.*
  - `DesktopLiveStopParamsSchema` gains `reason: z.enum(["cancelled","lost","ice-failed","page-error"]).optional().catch(undefined)`.
  - `RemoteClient.desktopLiveStop(sessionId, leaseId, reason?)` (`remote-client.ts:2214-2219`) and `RemoteSession.desktopLiveStop(leaseId, reason?)` (`packages/client/src/remote-session.ts:1339-1341`) carry it.
  - `connection.ts:888-893` → `hosted.desktopLiveStop(leaseId, owner, reason)` (`hosted-session.ts:5506-5508`) → the port's `liveStop(…, reason?)` (`packages/daemon/src/desktop-port.ts:49`).
  - On the phone, `failLive`/`endLive` (`desktop-lease-view.ts:440-464`) pass the reason through `stopQuietly` (`:389-395`):
    - `LOST` → `lost`;
    - `noPath()` → `ice-failed`;
    - an `error` event → `page-error`;
    - the person collapsing, quitting or switching quality → `cancelled`.

**(3) The phone page's playback report, every 2 s while live.**

- *Page.* `LIVE_PAGE_SCRIPT` (`desktop-live-page.ts:124-173`) gains a 2 s `setInterval`, started at `ontrack` and stopped at `pc.connectionState === "closed"`. Each tick reads `pc.getStats()` → the video `inbound-rtp`, then posts:

  ```text
  {t:"diag", decoded, dropped, received, bytes, keyframes, freezes, pc, ice,
   ready, paused, vw, vh, cw, ch, vis}
  ```

  | Field | Source |
  |---|---|
  | `decoded` | `framesDecoded` |
  | `dropped` | `framesDropped` |
  | `received` | `framesReceived` |
  | `bytes` | `bytesReceived` |
  | `keyframes` | `keyFramesDecoded` |
  | `freezes` | `freezeCount` |
  | `pc` | `pc.connectionState` |
  | `ice` | `pc.iceConnectionState` |
  | `ready` | `video.readyState` |
  | `paused` | `video.paused` |
  | `vw` / `vh` | `video.videoWidth` / `video.videoHeight` |
  | `cw` / `ch` | the visible size, `video.getBoundingClientRect()` rounded |
  | `vis` | `document.visibilityState` |

  A stat the WebView lacks is omitted, never invented. `setInterval` and `clearInterval` join the free variables a test substitutes (`:120-123`).
- *Validation in the app.* `parseLiveMessage` gets a `diag` case: non-negative integers ≤ 2^53, `ready` ∈ 0..4, `paused` boolean, sizes ≤ 16 384, `pc`/`ice` from closed lists, `vis` ∈ `visible|hidden`. Anything else is `null` (dropped). Every member is optional except `t`.
- *Forwarding.* `liveEvent` (`desktop-lease-view.ts:579-611`) forwards a `diag` only while `isCurrent(attempt) && startState === "done"`, through `DesktopBannerSession.desktopLiveReport?(leaseId, report)`. The call is optional, like `desktopLiveIce?` at `:94`. It is fire-and-forget: a `{ok:false, reason: DESKTOP_OLD_DAEMON}` (or any error) turns reporting off for this attempt. It is not shown to the person.
- *Protocol.* A new method `Method.DesktopLiveReport = "session/desktop_live_report"`. Params: `{sessionId, leaseId, report: DesktopLiveReportSchema}`, a strip object with the same bounds, every member `.optional().catch(undefined)`. Result: `{ok: boolean}`. It is registered in `methods.ts:713-725`'s table; `protocol.json` is regenerated with `bun run schema:export`.
- *Daemon.* `connection.ts` adds a `case Method.DesktopLiveReport`: `requireDesktopDevice`, then `hosted.desktopLiveReport(leaseId, this.liveOwner, report)`, then the port's `liveReport?(sessionId, leaseId, owner, report)`.
- *Toolset.* Logs `live report session=<s8> …` (pure `liveReportLine`) only when the entry exists, matches the lease and owner, and ≥ 1 s has passed since that entry's last report (flood bound). Otherwise it returns `{ok:false}` silently.

#### Orchestrator decisions

*(owner-delegated, recommended option taken)*

- **D1 — the phone → daemon channel is a REQUEST, not a `session/update`.** The owner's "display-only update class" names the intent: purely diagnostic, never mandatory. But `UPDATE_CLASS` (`packages/protocol/src/updates.ts`) classifies daemon → client updates only. The equivalent for phone → daemon is an additive, optional, fire-and-forget method. An older daemon's `MethodNotFound` is tolerated (`remote-client.ts:2229-2231`), so there is no version bump and no `UPDATE_CLASS` entry. No §7 trust rule is weakened.
- **D2 — the sidecar log is the helper's existing `helper.log`** (`<configDir>/desktop/`, "next to the helper's config"), not a second file. The helper does not know `configDir`, and one interleaved, time-stamped file is easier to read. The prefix `sidecar[<pid>]` tells the lines apart.
- **D3 — the end detail travels in a new optional `detail` member, never in new `reason`/`state` values.** An older TS kills the helper on an unknown `state` (Preconditions).
- **D4 — "connected" is a separate daemon line.** It fires on the first `visible`/`format` event, not on a new helper event: no helper → TS wire change beyond `detail`.
- **D5 — reasons are closed vocabularies** (bounded regex on `detail`). The daemon log never echoes free text from the phone or the helper.

### Files

In dependency order:

1. `native/media-sidecar/ice_test.go` — expected `Credential: ""`.
2. `native/media-sidecar/diag.go` (new): the formatter and the capped writer. `diag_test.go` (new).
3. `native/media-sidecar/session.go` + `main.go` — emit the events above to `os.Stderr` through `diagLog`; counters on the write and RTCP paths.
4. `native/desktop-mac/Sources/TentacleDesktop/Sidecar.swift` — the `stderr` spawn parameter, `state` reason, `SidecarEnd.failed(detail:)`.
5. `native/desktop-mac/Sources/TentacleDesktop/LiveStreams.swift` + `Protocol.swift` — the detail carried into the `stopped` event.
6. `native/desktop-mac/Tests/TentacleDesktopTests/SidecarTests.swift`, `LiveStreamsTests.swift` / `StreamLifecycleTests.swift`.
7. `packages/protocol/src/desktop.ts` (stop `reason`, `DesktopLiveReportSchema`, params/result) and `methods.ts` (method + table). Then `bun run schema:export` → `packages/protocol/schema/protocol.json`.
8. `packages/tools/src/desktop-wire.ts` (`detail`), `packages/tools/src/desktop-live-log.ts` (new, pure), and `packages/tools/src/desktop.ts` (`log`, entry bookkeeping, `liveStop` reason, `liveReport`).
9. `packages/daemon/src/desktop-port.ts`, `hosted-session.ts`, `connection.ts`.
10. `packages/client/src/remote-client.ts`, `remote-session.ts`.
11. `packages/cli/src/desktop-link.ts` (log rotation; `log` passthrough) and `packages/cli/src/serve.ts` (`onAudit` wiring).
12. `apps/mobile/src/desktop-live-page.ts` (script + `diag` parse) and `apps/mobile/src/desktop-lease-view.ts` (stop reasons, forwarding). `DesktopLiveView.tsx` should need no change: `diag` flows through `liveEvent`. Verify the `DesktopLiveEvent` type.
13. `changelog.d/live-video-diagnostics.added.md`.

### Failure modes

| Failure | How it converges |
|---|---|
| The log file is unwritable or full | Sidecar writes are best-effort (errors ignored). The stream is unaffected. A spawn still fails only where it does today (`desktop-link.ts:345-347`). |
| A sidecar log flood (a reconnect storm) | 400-line cap per sidecar process, then silence. `helper.log` rotates at > 4 MiB at the next helper spawn. |
| A secret leaks into the log | Structurally excluded: the formatter takes only counts, schemes, candidate types and enums. A Go test feeds a credential, a username and an SDP and asserts none appears. |
| Two ends race: phone stop vs helper `stopped` | The FIRST removal of the entry writes the one stop line; later ones find no entry and write nothing. Tested. |
| A start refused | One `start … result=refused reason=` line, no stop line. |
| A start in flight when a stop lands | Today's `liveRecord` re-check (`desktop.ts:947-951`) → `refused reason=gone`. |
| A report flood or a forged report from a paired phone | Device-only; strip schema with bounds; ≥ 1 s per entry; numbers and enums only. A report for no or another owner's stream → `{ok:false}`, nothing logged. |
| Version skew: new phone, old daemon | `MethodNotFound` → `DESKTOP_OLD_DAEMON` → the phone stops reporting for the attempt. The stop `reason` is stripped by the old daemon. |
| Version skew: old phone, new daemon | No reports; stop lines say `cancelled` for a phone stop. |
| Version skew: old helper, new TS | No `detail` → the stop line omits it. |
| Version skew: new helper, old TS | `detail` is stripped. |
| The WebView lacks `getStats` or a stat | The member is omitted; the report still carries the element state. `getStats` rejecting → that tick posts the element state only. |
| The page is torn down | The interval dies with the WebView. The app ignores a `diag` for a non-current attempt (`isCurrent`). |
| A helper crash mid-stream | `helper-exited` stop line. The sidecar's panic trace is in `helper.log`. |

### Tests

Red before green: each new assertion is first run against a stub that compiles,
so it fails on the PROPERTY, not on an import (AGENTS §4).

- **Daemon toolset, the property the owner asked for** (`packages/tools/test/desktop-live.test.ts`, existing harness `h.set` + fake backend, with a spy `log`):
  - start → `visible` → helper `stopped{reason:"failed", detail:"ice"}` ⇒ exactly ONE `live start … result=answered`, ONE `live connected`, ONE `live stop … reason=failed detail=ice … connected=yes`.
  - The race: phone `liveStop(…, "lost")` THEN helper `stopped` ⇒ one stop line, `reason=lost`.
  - Lease end ⇒ `reason=lease-ended`. `helperExited()` ⇒ `reason=helper-exited`. A superseding start ⇒ `superseded`. A refused start ⇒ a start line with `result=refused` and no stop line.
  - Mutation check: remove the "first removal wins" guard and the race test must fail.
- **Daemon RPC** (`packages/daemon/test/desktop-live-rpc.test.ts`): `desktop_live_stop{reason:"lost"}` reaches the port as `"lost"`; a `desktop_live_report` from a device reaches `liveReport`; from a non-device principal it is refused like `DesktopLiveStart`; a connection close passes `detached`.
- **Pure formatting** (`packages/tools/test/desktop-live-log.test.ts`, new): start, connected, stop and report lines byte-exact. The session id is cut to 8 chars. No lease id or token appears, even if one is passed in. Missing report members are omitted.
- **Phone page** (`apps/mobile/test/desktop-live-page.test.ts`):
  - `parseLiveMessage` `diag`: valid → typed; out-of-range, wrong-type and unknown enum members → `null`.
  - The page script, with a substituted `setInterval` and a fake `pc.getStats`, posts one `diag` per tick with the mapped members.
- **Phone lease view** (`apps/mobile/test/desktop-lease-view.test.ts`):
  - A `diag` is forwarded only after `startState === "done"` and only for the current attempt.
  - An old-daemon answer turns forwarding off.
  - Grace expiry → stop with `lost`; `noPath` → `ice-failed`; collapse → `cancelled`.
- **CLI** (`packages/cli/test/desktop-link.test.ts`): a pre-existing 5 MiB `helper.log` is rotated to `helper.log.1` at spawn; a small one is appended to.
- **Swift** (`bun run desktop:test`):
  - `spawnSidecar(stderr: tempFd)` with a `/bin/sh -c 'echo x >&2'` child writes `x` into the temp file; the default stays `/dev/null`.
  - A sidecar `state failed reason=ice` ⇒ the `stopped` event's `detail == "ice"`; EOF ⇒ `sidecar-exit`; the encoder stop while leased ⇒ `encoder`.
- **Go** (`bun run media:test`):
  - `TestIceServersFromFilter` green.
  - `diag_test.go`: the formatter excludes credentials, usernames and SDP; non-whitelisted characters become `?`; the cap writes exactly 400 lines + `log-capped`.
- **Journey (AGENTS §8):** phone → daemon → helper is one principal's path (the paired phone watching its own Mac). It is covered end to end only by the **owner's live re-run**: no fake can stand in for the WebView decoder this task diagnoses. It is recorded in Execution (date, the daemon lines, the `helper.log` excerpt and the phone reports), after which a follow-up fix task is opened from the data.

#### Notes / debt

- `helper.log` rotates only at a helper spawn. The 400-line cap per sidecar process is what bounds growth inside one long helper life (≈ 40 KB per stream).
- The phone half ships with the next iPhone build. The Mac half (sidecar log, helper detail, daemon lines) gives data with build 19 already.
- Windows: no media sidecar there today, so it is out of scope.

## Execution

*— claude-sonnet-5-5, 2026-12-17*

**Load-bearing check, before any edit:** holds. `Sidecar.swift:221` opens fd 2 on `/dev/null`; `main.go`/`session.go` have no stderr writer; `desktop.ts` has no live log line; `bun run media:test`:

```text
--- FAIL: TestIceServersFromFilter (0.00s)
    ice_test.go:53: more than 4 URLs truncated: … Credential:"" … want … Credential:interface {}(nil) …
```

**As built**, in order, each slice red on its assertions before the code:

1. Go: `diag.go`, events and counters in `session.go`, stderr in `main.go`, `ice_test.go` fixed. Red: 5 `diag_test.go` failures on stubs. Green.
2. Swift: fd 2 inheritance, `failed(detail:)`, `detail` on the `stopped` event. Red: 17 failures. Green: 213 tests, 2 skipped, 0 failures.
3. Protocol: stop `reason`, `session/desktop_live_report`, `protocol.json` regenerated. No version bump.
4. Toolset: `desktop-live-log.ts` + `desktop.ts`. Red: 5 + 12. Green: 32.
5. Daemon + client: red 4 on the daemon RPC file; green. The two client tests were added after the client code (no separate red run).
6. CLI: rotation + `log` passthrough, `serve` → `onAudit`. Red 3, green 26.
7. Phone: page report, parse, stop reasons, forwarding. Red: 4 page + 7 model. Green. (`bun install --frozen-lockfile` was needed once: the worktree had no `apps/mobile` dependencies.)

Final narrow run, all desktop suites of tools/daemon/cli/client/protocol/mobile: `565 pass, 11 skip, 0 fail (38 files)`. Full `bun run check` is the orchestrator's gate, not run here. Simulator gate not run.

**Drift from Implementation:**

- The sidecar value whitelist also admits `,`: the plan's own `schemes=stun,turn/udp` needs it.
- `onEncoderStop` carries the sidecar's failure detail. A sidecar failure stops the encoder *before* the sidecar's `onEnd` is delivered, so the planned "encoder stop while leased ⇒ `encoder`" alone would have mislabelled every sidecar failure.
- `answer-timeout` (and any other failure before the answer) has no `stopped` event, because that end is silent by design. It is a `helper live start failed detail=<d>` line in `helper.log`; the daemon log shows `result=refused`.
- A stop that lands while the start is in flight, and the helper still answers, logs `result=answered` and then its stop line. An unanswered entry never logs a stop line.
- The json-schema fixture for the report is `report: {}` only: the members are `.catch` (dropped, not refused), which the Ajv ⇔ zod mutation test cannot express.

**Mutations** (each applied, shown red, reverted):

| Mutation | Result |
|---|---|
| `endLive` no longer removes the entry (first-removal-wins guard) | 6 fail, incl. `the race: the phone's stop, then the helper's stopped → one line` |
| phone `report` without the `startState === "done"` guard | fails `a report is forwarded only once the start is answered…` |
| Go `diagLog` cap case disabled | fails `TestDiagLogCap` |
| Swift `detail: "encoder"` ignoring the sidecar's detail | fails `testAnEncoderStopCausedByASidecarFailureKeepsTheSidecarsDetail` |

**Live use: pending.** Needs the owner: install the new daemon, helper and sidecar, open the live view from the phone, then read the daemon log's `live …` lines and `helper.log`. The phone's `live report` lines need the next iPhone build. The task stays in `execution` until that run is recorded here.

### Fix round 1

*— deepseek, 2026-12-17* (signature corrected in Fix round 2: the run was deepseek, as its commit says) (owner decision after the review: the every-2-s report is opt-in; one end summary always.)

**As built**, one own test per behaviour, +8 new tests; Red shown per fix by mutation (below), the tree green after each revert.

1. **The switch.** `desktop.liveVideo` now takes `true` or `{ diagnostics: true }` (`schema.ts:778`), resolved as `desktop.liveVideo` (boolean, unchanged meaning) + `desktop.liveVideoDiagnostics` (`resolve.ts:915-934`), both file-only and tracked in `sources`. `serve.ts:792-796` passes it through `desktop-link.ts:129`, into the toolset. `docs/guide/configuration.md` regenerated, `key-docs.ts` gains the nested entry. The phone's settings screen is untouched — the plan never touched it, and the owner made the toggle conditional on that.
2. **Announced, not assumed.** `liveStart` returns `diagnostics: true` only when the mode is on (`desktop.ts:1157-1162`), on `DesktopLiveStartResultSchema` (optional, strip). The phone stores it per attempt and `report()` returns before any RPC unless it is `true` (`desktop-lease-view.ts:611-612`). The daemon also refuses to log a report line with the mode off (`desktop.ts:1179`), so an older phone cannot flood it.
3. **ONE end summary, always.** `DesktopLiveStopParamsSchema` gains optional `report` (the player's last numbers), wired client → `hosted-session.ts` → `desktop-port.ts` → toolset. The toolset logs `live stop …` as before and then exactly one new line, `live summary session=<s8> reason=<r> [detail] after=<n>s connected=<yes|no> [decoded= received= dropped= bytes= keyframes= freezes=]` (`desktop-live-log.ts:liveSummaryLine`). The summary is written at the end when the numbers are known (the stop's report, or the latest periodic one); for a daemon-side end with none (lease ended), it is deferred and completed by the phone's late stop (≤10 s, same lease+owner); if no player is left (`detached`, `helper-exited`, `superseded`) it is written without numbers. A pending summary is flushed when the same session's next stream ends. The phone keeps the latest page diag even with diagnostics off and puts it on the stop (`desktop-lease-view.ts:460-464`).

**Drift from Implementation.** The plan's §(3) said "a playback report, every 2 s while live"; that is now diagnostics-only, and the page still samples itself every 2 s locally (no RPC, no daemon line) so the end summary has real numbers with diagnostics off — the owner's "must not run every 2 s" is about the report, and without local sampling there is nothing to summarise. The summary is a second line rather than fields on `live stop`: the daemon-side end happens before the phone can report, and only a separate line can be completed later.

**Tests:** 95 pass across the 5 touched files; config + schema + client desktop suites 749 pass. New: the `live summary` line shape (pure), a stop with numbers, a late stop completing a lease-ended stream, diagnostics off = no report + the stop carries the numbers, diagnostics on = the start announces it and the report is logged, the config union and its strictness, the stop's report reaching the port.

**Mutations** (each applied, shown red, reverted; `git status` unchanged afterwards):

| Mutation | Red |
|---|---|
| `desktop.ts`: log a report with diagnostics off | `diagnostics off by default: … no report is logged` |
| `desktop.ts`: announce `diagnostics` unconditionally | 3 starting/log tests |
| `desktop.ts`: summary at every end, never deferred | 6 log tests, incl. `a lease ending first: the late stop's numbers…` |
| `desktop-lease-view.ts`: no `diagnosticsOn` gate | `diagnostics off (the default): no report is sent…` |
| `desktop-lease-view.ts`: stop without `lastReport` | same test (`reportsAtStop` empty) |
| `connection.ts`: stop without `report` | `the player's numbers reach the port on the stop` |
| `resolve.ts`: object form read as off | `` `{ diagnostics: true }` is live video with the report on `` |
| `protocol/desktop.ts`: no `.catch` on the stop's `report` | `a malformed report never blocks the stop` |

**Gate:** not run here (the orchestrator's script runs it). Simulator e2e not run: no rendered UI or page script changed. Live use still pending, unchanged (the iPhone build now also needs the opt-in switch).

### Fix round 2

*— deepseek, 2026-12-17* (after the Review's round 2, one MEDIUM finding.)

**As built.** The stale path of `lateSummary` (`desktop.ts:957`) no longer returns after deleting the pending summary: it writes it without numbers, exactly as `sweepEnded` already did. So the ONE summary is unconditional on every path that completes the wait, including a stop (or a `detached` stop) more than 10 s after a daemon-side end.

**Regression test** (`desktop-live.test.ts`, `a stop later than the 10 s wait still writes the ONE summary, without numbers`): start, lease ends at +3 s, clock +11 s, stop `{decoded:7}` → `live stop … reason=lease-ended` then one `live summary … reason=lease-ended` with no numbers. RED on the buggy code (the summary line missing), green after the fix.

**Mutation:** the stale write keeps the stop's numbers (`liveSummaryLine(sessionId, pending, report)`) → the same test fails on the extra `decoded=7`; reverted.

**The Review's LOW (signature).** Fixed: Fix round 1 is now signed `deepseek`, matching its commit and its run log (`tentacle --resume …`), not the planner's id.

**Residual (LOW, not changed).** A pending summary with NO later event at all is still only flushed by the same session's next stream (`sweepEnded`, called from `liveStart`): if the daemon exits first, it is lost. A timer or a shutdown flush would cover it; the review called that optional, and the toolset has no dispose seam or timer to hang it on.

**Gate:** not run here (the orchestrator's script runs it). Narrow runs: `desktop-live` + `desktop-live-log`, 38 pass, 0 fail; `bunx biome check` on both changed files clean. Simulator e2e not run: no UI or page script changed.

## Review

*— claude-opus-5-5, 2026-12-17* (fresh context. Same model as the planner, different from the executor, claude-sonnet-5-5.)

**Verdict: APPROVE-WITH-NITS.** No HIGH or MEDIUM findings. The task stays in `execution` until the owner's live run is recorded.

**Gate** (re-run on the branch):

- `bun run test`: 28214 pass, 24 skip, 0 fail (1999 files). The diff adds no skip.
- `bun run typecheck`: clean.
- `bun run lint`: clean.
- `bun run media:test`: ok.
- `bun run desktop:test`: 213 tests, 2 skipped, 0 failures.
- The 8 touched TS test files: 157 pass.
- The simulator e2e gate was NOT run. The diff changes no rendered UI, and the WebView decoder cannot be faked.

**Mutations** (each reverted; the tree is byte-identical afterwards):

- `liveStop` logs without removing the entry → 4 fail, including the race test. That test is non-vacuous.
- Deleting only the `streams.get(sessionId) !== entry` guard in `endLive` → still green. The guard is redundant: every caller already finds the entry in `streams` first. This is harmless, and it is not the mutation the Execution table describes.

**Attacks tried:**

1. **Secret or PII in a log line.**
   - Go: only counts, schemes, candidate types and enums, filtered through the value whitelist.
   - Swift: `SIDECAR_FAILURE_REASONS` is a closed set.
   - TS: `detail` is checked with a regex; the daemon lines use `TOKEN_RE`, an 8-char session id and no lease id or token.
   - No owner IP, user, host or key path appears in the diff.
   - Holds.
2. **Version skew.** An old daemon strips the stop `reason`. `MethodNotFound` on the report turns reporting off. An old TS strips `detail`, and no new `state` value is sent. Holds.
3. **§7 checks.**
   - The report is `requireDesktopDevice` and owner-checked. It creates no authority.
   - No await or lock is added in `Connection`.
   - `onAudit` is reached only from the `tentacle daemon` process (`startDaemon` has one caller), so no raw write lands under Ink.
   - Holds.
4. **Ordering.**
   - A stop that lands before the answer → the start line, then its stop line.
   - A superseded start → `superseded`.
   - Helper exit while iterating the map → safe.
   - Holds.

**Nits (LOW):**

1. `native/media-sidecar/diag.go:18,21`: the 400-line cap plus a `stats` line every 5 s mutes the sidecar after about 33 min. The later `state failed` and `end` lines are lost. The daemon log still has the reason through `detail`.
2. `packages/tools/src/desktop.ts:1091`: `connected=yes` needs a `visible` or `format` event. A peer that connects while the window is hidden logs `connected=no`.
3. `packages/tools/src/desktop.ts:847`: the guard noted in the mutations above is dead code.

**Executor:** followed the plan, and recorded its drift honestly (`,` in the whitelist; the sidecar detail carried through `onEncoderStop`). The two client tests had no separate red run, as Execution says.

## Review — round 2

*— claude-opus-5-5, 2026-12-17* (fresh context. Same model as the planner and the round-1 reviewer, so shared blind spots are possible. The executor was a different model.)

**Verdict: APPROVE.** No HIGH or MEDIUM findings. The code is unchanged since round 1 (`35f2c3c63`). The task stays in `execution` until the owner's live run is recorded.

**Gate** (scope: `git diff main...HEAD`):

- The 8 touched TS test files: 157 pass, 0 fail.
- `bun run typecheck`: clean.
- `bun run lint`: clean.
- `bun run media:test`: ok.
- `bun run desktop:test`: 213 tests, 2 skipped, 0 failures.
- The full `bun run test` was not re-run (round 1 did).
- The simulator e2e gate was not run. No rendered UI changed. The page script is executed by `desktop-live-page.test.ts` with substituted free variables, so a syntax break would be caught there.

**Mutations** (each reverted; `git status` clean afterwards):

- `desktop.ts:1086`: drop `event.detail` → "a failed end with its detail" fails.
- `desktop.ts:1061`: flood bound `< 1000` → `< 0` → "at most one a second" fails.
- `desktop-lease-view.ts:605`: never turn reporting off → "an older daemon's answer turns reporting off" fails.

**Attacks tried:**

1. **Raw terminal write under Ink (§7).** `onAudit` writes to the process's stderr (`main.ts:2172`). `startDaemon` has one caller, `tentacle daemon` (`main.ts:2155`). The helper's fd 2, and therefore the sidecar's fd 2, is always the `helper.log` fd (`desktop-link.ts:491`), never a pipe or a TTY. A Go process writing to fd 2 therefore cannot take a SIGPIPE. Holds.
2. **Secrets and privacy.** The ICE scheme logic is correct, because `iceServersFrom` admits only `stun:` and `turn:` (`framing.go:170`). No IP address, user name, host or key path appears in the added lines. Holds.
3. **Ordering in the toolset.** A stop before the answer is logged after the start line. A superseded start, or one stopped and then refused, writes only its refused line. `helperExited` deletes entries while iterating the map, which is safe in JS. Holds.
4. **The phone.** Reports are sent only while `startState === "done"`. `endLive` resets that state, so reporting stops at once. A `desktopLiveReport` missing on the session throws synchronously, which is caught and turns reporting off. Holds.

**Notes (LOW, no change needed):**

- The phone reports every 2 s, so `daemon.log` gains about 1 800 lines per streamed hour. This is by design, and the log is not capped. **(Superseded by the owner's decision, Fix round 1: the report is opt-in; only the one end summary is unconditional.)**
- `helper.log` sits in `<configDir>/desktop/`, which every project's daemon shares. Two daemons spawning helpers at the same moment could race the rotation. This is harmless.

### Round 2

*— claude-opus-5-5, 2026-12-17* (fresh context, reviewing Fix round 1, `b193ab059`, `git diff HEAD~1`)

**Verdict: REQUEST-CHANGES.** One MEDIUM finding.

**Gate:**

- The 10 touched test files: 212 pass, 0 fail.
- `packages/config` and `scripts/test`: 1186 pass, 0 fail.
- `bun run typecheck`: clean.
- `bun run lint`: clean.

**Mutations** (each reverted; `git status` clean afterwards):

- `desktop.ts:1179`: log the report with diagnostics off → 1 fail.
- `desktop.ts:899`: never defer the summary → 6 fail.
- `desktop-lease-view.ts:464`: the stop without `lastReport` → 1 fail.
- `resolve.ts:923`: the object form read as off → 1 fail.

**Findings:**

1. **MEDIUM — a late stop silently drops the "always" summary.** In `packages/tools/src/desktop.ts`, `lateSummary` deletes a pending summary that is more than 10 s old WITHOUT writing it (`if (now() - pending.at > ENDED_WAIT_MS) { ended.delete(sessionId); return; }`). `sweepEnded` writes such a summary anyway; this path does not.
   - Repro (`.tentacle/tmp/live-video-diagnostics/late-summary.test.ts`): start, the lease ends, the clock moves 11 s, then the phone's stop `{decoded:7}` arrives. The log holds only `live start …` and `live stop … reason=lease-ended`. There is no `live summary`.
   - The same loss happens through `detached` when the connection closes more than 10 s after a daemon-side end, for example a backgrounded phone.
   - A pending summary is also never written if nothing follows: no stop, no next start, the daemon exits. The repro shows the same for a helper `stopped{failed}` with nothing after it.
   - Fix: write the summary without numbers when it is stale. Optionally also write it on a timer or at shutdown.
   - Test it: a late stop after more than 10 s gives one `live summary` with no numbers.
2. **LOW — the signature does not match the commit.** "Fix round 1" is signed `claude-opus-5-5`, but its commit `b193ab059` says `(deepseek)`. AGENTS §10 asks that each section be signed by the model that actually wrote it.

**What holds:**

- The opt-in is gated on both ends. The daemon never writes a report line with diagnostics off (`desktop.ts:1179`). The phone sends nothing unless the start reply announces `diagnostics: true`.
- The stop's `report` is a strip schema with `.catch`, so a malformed one never blocks the stop.
- `liveVideo: true` keeps its old meaning. The object form is strict.
- No other reader of `desktop.liveVideo` assumes a boolean.

### Fix round 3 — the gate's stray 404

*— deepseek, 2026-12-17* (after the orchestrator's gate; one failing test, not this task's code.)

**Symptom.** `packages/tui/test/connect-model-error.test.tsx:87` (`toContain("Invalid API Key")`) saw `status 404: not found` in the transcript. The test's fake endpoint answers 401 for every request, so a 404 came from another process. The file passed alone and with `packages/tui/test --parallel` (3814 pass) and with `tui+cli+daemon+tools --parallel` (11939 pass): a rare cross-worker port collision.

**Root cause (reproduced, `.tentacle/tmp/live-video-diagnostics/steal.ts`).** `Bun.serve({ port: 0 })` binds the dual-stack `localhost` socket; another worker's explicit `127.0.0.1:<that port>` bind SUCCEEDS and takes the IPv4 traffic — the request then reaches a server that answers `404 not found` (the daemon dials `127.0.0.1:<api.port>/v1`). `steal2.ts`: an IPv4-pinned victim (`hostname: "127.0.0.1"`) is stolen 0/20 times, and two port-0 binds never share a port (0/200).

**Fix.** The three fakes in that test file bind `hostname: "127.0.0.1"`, as `packages/cli/test/connect-model-error.test.ts` already does with the same comment. Test-only; no production code touched. 3 pass, `bunx biome check` clean.

### Round 3

*— claude-opus-5-5, 2026-12-17* (fresh context, reviewing Fix rounds 2 and 3: `00c5a71f1`, `579439b5d`)

**Verdict: APPROVE.** No HIGH or MEDIUM findings.

- **Round-2 MEDIUM: fixed.**
  - `lateSummary` (`desktop.ts:957-962`) now writes a stale pending summary without numbers.
  - My repro case A (`.tentacle/tmp/live-video-diagnostics/late-summary.test.ts`: the lease ends, then a stop 11 s later) now ends in one `live summary … reason=lease-ended`.
  - Mutation: removing the new `options.log?.(…)` line fails "a stop later than the 10 s wait…". Reverted; `git status` clean.
- **Round-2 LOW (signature): fixed.** Fix rounds 1 and 2 are signed `deepseek`, which matches their commits.
- **Residual (LOW, accepted).** A pending summary with no later event at all is still flushed only by the session's next `liveStart`. My repro case B, a helper `stopped{failed}` with nothing after it, still has no summary. The Fix round names this, and there is no dispose seam to hang a flush on.
- **Fix round 3 (test only).** The three fake servers in `connect-model-error.test.tsx` now bind `hostname: "127.0.0.1"`, as AGENTS §9 prescribes for this race. The race cannot be reproduced on demand, so no mutation was run. The file passes 3/3.
- **Gate:**
  - `desktop-live`, `desktop-live-log` and `connect-model-error`: 42 pass. The 1 fail is my repro's case B, the residual above.
  - `bun run typecheck`: clean.
  - `bun run lint`: clean.
