# fix/windows-ws-backpressure — a slow or frozen WebSocket client is never closed on win32

> **Status:** implementation (APPROVED)
> **Branch:** `fix/windows-ws-backpressure`
> **Size:** S · **Blast:** load-bearing · **Suited:** Opus plan + mandatory fresh-context review, Sonnet exec (needs the Windows test PC for the before/after evidence)
> **Changelog:** `changelog.d/windows-ws-backpressure.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-07*

Found by `fix/windows-native-fails` (row 39, S6, and its «Orchestrator decisions» of 2026-12-07,
decision 2). Owner 2026-12-07 «si grazie». On the Windows test PC, a labelled copy of
`packages/daemon/test/ws-server.test.ts:137` («the frozen socket is closed and detached») sent
3300 × 20 KB chunks to a PAUSED raw client. The client read only 20 798 bytes, yet the frozen socket
was still attached 5 s after `turn_end` (`attachedCount` 2, and the audit held only the two
`connection-open` lines). The same test closes the socket on macOS.

The daemon's contract (`packages/daemon/src/ws-server.ts:53-63`, `:169-171`) is: a client that stops
reading is **closed**, so its `Connection` detaches and the client resyncs on re-attach. It must never
be left attached with a **silent gap** in its stream.

**Step 1 result — Bun's bug, measured (Bun 1.4.5 on both machines, no tentacle code).** A
`Bun.serve` websocket with `backpressureLimit: 256 KiB` and `closeOnBackpressureLimit: true` sends
20 KB text frames, one per tick, to a paused `node:net` client. The script records every `send()`
return (`>0` sent, `-1` queued with backpressure, `0` dropped) and `getBufferedAmount()`:

| | first `-1` | first `0` (drop) | max buffered | closed? | client read | RSS Δ |
|---|---|---|---|---|---|---|
| macOS | chunk 40 | chunk 54 | 273 096 | **yes**, code 1006 at chunk 55 | 80 182 | 0.5 MB |
| win32 | chunk 11 | chunk 25 | 280 056 | **never** (3275 frames dropped) | 20 170 | 3.8 MB |

So on win32 Bun DOES report backpressure (`-1`, then `0`) and DOES cap its own queue: the buffer stays
at the limit plus one frame, and RSS stays flat while 66 MB are sent. What it never does is honour
`closeOnBackpressureLimit`. That corrects the TODO's guess. The daemon's memory is **not** unbounded.
The real defect is that every frame past the limit is dropped silently while the client stays
attached:
- A **frozen** phone is closed only later, by the idle timeout (`:176`; up to 60 s + Bun's 4 s tick),
  and in the meantime it has missed frames.
- A **slow** client is never closed at all, because it still answers pings. It keeps a corrupted
  stream with no resync. On the device route (`WsEnd` is also the Noise carrier, `:440`), a dropped
  ciphertext frame also breaks the Noise channel.

A second variant of the script calls `ws.close(1013, "backpressure")` or `ws.terminate()` on the
FIRST `send() === 0`. Both converge on both platforms. On win32 the `close` handler fired 5 ms after
`close(1013)` (with code 1013), and 0 ms after `terminate()` (code 1006). On macOS both fired at 0 ms.
So a tentacle-side close works on win32.

**Repro** (2026-12-07; `.tentacle/tmp/windows-ws-backpressure/bp.ts`, run as `bun bp.ts 3300`; the
variant `bp2.ts` adds `[none|close|terminate]` as a second argument):

```ts
// Bun-only: does a paused raw client trip backpressureLimit? No tentacle code.
import { connect } from "node:net";

const LIMIT = 256 * 1024;
const CHUNKS = Number(process.argv[2] ?? 3300);
const big = "x".repeat(20_000);
const stats = {
  sent: 0, backpressure: 0, dropped: 0, firstBp: -1, firstDrop: -1, maxBuffered: 0,
  closed: null as null | { code: number; at: number },
};
let srvWs: any = null;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req, srv) {
    return srv.upgrade(req) ? undefined : new Response("no", { status: 426 });
  },
  websocket: {
    backpressureLimit: LIMIT, closeOnBackpressureLimit: true, idleTimeout: 60, sendPings: true,
    open(ws) { srvWs = ws; },
    message() {},
    drain() { console.log("drain event"); },
    close(_ws, code) {
      stats.closed = { code, at: stats.sent + stats.backpressure + stats.dropped };
    },
  },
});
const sock = connect(server.port, "127.0.0.1");
await new Promise<void>((r) => sock.once("connect", () => r()));
sock.pause();
sock.write(
  "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n",
);
while (srvWs === null) await new Promise((r) => setTimeout(r, 5));
const rss0 = process.memoryUsage().rss;
const mb = (): string => ((process.memoryUsage().rss - rss0) / 1e6).toFixed(1);
for (let i = 0; i < CHUNKS && stats.closed === null; i++) {
  await new Promise((r) => setTimeout(r, 0));
  const n = srvWs.send(big);
  // bp2.ts only: if (n === 0 && MODE !== "none" && !acted) { acted = true;
  //   MODE === "close" ? srvWs.close(1013, "backpressure") : srvWs.terminate(); }
  const b = srvWs.getBufferedAmount();
  if (b > stats.maxBuffered) stats.maxBuffered = b;
  if (n > 0) stats.sent++;
  else if (n === -1) { stats.backpressure++; if (stats.firstBp < 0) stats.firstBp = i; }
  else { stats.dropped++; if (stats.firstDrop < 0) stats.firstDrop = i; }
  if (i % 500 === 0) console.log(`i=${i} send=${n} buffered=${b} rssDeltaMB=${mb()}`);
}
await new Promise((r) => setTimeout(r, 1000));
console.log(JSON.stringify({ platform: process.platform, bun: Bun.version, ...stats,
  clientBytesRead: sock.bytesRead, rssDeltaMB: mb() }));
sock.destroy();
server.stop(true);
process.exit(0);
```

```
# macOS, bun bp.ts 3300
{"platform":"darwin","bun":"1.4.5","sent":40,"backpressure":14,"dropped":2,"firstBp":40,"firstDrop":54,"maxBuffered":273096,"closed":{"code":1006,"at":55},"clientBytesRead":80182,"rssDeltaMB":"0.5"}
# the Windows test PC, bun bp.ts 3300 (over ssh: a plain script needs no workspace links)
i=0 send=20000 buffered=0 rssDeltaMB=0.1
i=500 send=0 buffered=280056 rssDeltaMB=3.5
...                                    (unchanged every 500 up to i=3000)
{"platform":"win32","bun":"1.4.5","sent":11,"backpressure":14,"dropped":3275,"firstBp":11,"firstDrop":25,"maxBuffered":280056,"closed":null,"clientBytesRead":20170,"rssDeltaMB":"3.8"}
# bp2.ts 3300 close / terminate
darwin {"dropped":1,"firstDrop":54,"closed":{"code":1013,"at":54,"ms":0}}   {"dropped":1,"closed":{"code":1006,"at":54,"ms":0}}
win32  {"dropped":1,"firstDrop":25,"closed":{"code":1013,"at":25,"ms":5}}   {"dropped":1,"closed":{"code":1006,"at":25,"ms":0}}
```

## Implementation

*— claude-opus-5-5, 2026-12-07* — **APPROVED** (owner delegated the details, 2026-12-07; no AGENTS §7
trust rule is weakened: the change only closes more sockets, sooner)

### Load-bearing assumption

**A `send()` that returns `0` on Bun's server WebSocket means the frame was dropped, and that is the
earliest point that is the same on every platform where the stream has a gap.** This is proven above
on both macOS and win32: `0` appears only after `-1`, once the buffer is past the limit. On macOS it
appears right before Bun's own close. On win32 every frame after it is dropped. Every outbound frame
of both routes goes through `WsEnd.send` / `WsEnd.sendBytes`
(`packages/daemon/src/ws-server.ts:269-280`), which today ignore the return value (`:271`, `:278`).
So acting on `0` there covers both the plain route (`:445`) and the device carrier (`:440`) without
depending on `closeOnBackpressureLimit`.

### Preconditions

- `WsEnd` already types the socket's `send` as returning `number` (`ws-server.ts:267`). Its `close`
  is typed `close(): void`, so it must widen to `close(code?: number, reason?: string): void`. Bun's
  `ServerWebSocket.close` takes both arguments.
- Detach happens only in the server's Bun `close` handler: `connections.get(ws)?.close()`
  (`ws-server.ts:493`) → `Connection.close()` releases every attached session
  (`packages/daemon/src/connection.ts:362-380`). `WsEnd.fireClose` reaches only the peer
  (`packages/transport/src/peer.ts:146`). The `close` handler fired within 5 ms of
  `close(1013)` on win32 (Repro), so detach converges.
- `WsEnd.fireClose` is idempotent (`ws-server.ts:322-325`). The `close` handler calls it again
  (`:491`), and that is harmless.
- Bun caps its own queue at about `backpressureLimit` + one frame on win32 (Repro, `maxBuffered`), so
  no tentacle-side byte accounting is needed for a memory bound. `-1` (queued, e.g. an attach's replay
  burst, `:56-57`) stays legal.
- `socketOptions` stays as it is (`ws-server.ts:160-179`). `closeOnBackpressureLimit: true` is still
  correct where Bun honours it, and the new close is the bound that does not depend on it.

### Design

In `WsEnd` (`ws-server.ts:262-329`), one private helper is used by both `send` and `sendBytes`:

```ts
private dropped = false;
private sent(result: number): void {
  if (result !== 0 || this.dropped || this.closed) return;
  this.dropped = true; // no further frame reaches a stream that already has a gap
  queueMicrotask(() => {
    this.ws.close(BACKPRESSURE_CLOSE_CODE, "backpressure");
    this.fireClose();
  });
}
```

- `send` / `sendBytes` no-op once `dropped` is set (in addition to `closed`), and they pass
  `this.ws.send(data)`'s return value to `sent`.
- `BACKPRESSURE_CLOSE_CODE = 1013` ("try again later"), exported, with one comment that names the
  library-bugs entry. A client that is still reading sees a clear reason. A frozen one never reads it,
  but its socket is closed anyway.
- **Why the close is deferred:** `send` runs inside a session broadcast (and inside `Connection`
  handlers). A synchronous `ws.close` may run Bun's `close` handler on the same stack →
  `Connection.close()` → `release()` of the session currently broadcasting. The microtask runs the
  close and detach right after the current synchronous fan-out. Setting `dropped` synchronously
  guarantees no frame after the gap is sent.
- Comments to update: the `backpressureLimit` doc (`:52-63`: Bun's close is not relied on; the server
  closes on the first dropped frame, code 1013) and `socketOptions` (`:169-171`).
- `docs/library-bugs.md`: a new entry, «Bun / win32 — `closeOnBackpressureLimit` is ignored (frames
  dropped, socket kept)», with the Repro table above, the platform and Bun version, and «our
  workaround: `WsEnd` closes on `send() === 0`».

Rejected alternatives:
- Our own queued-bytes accounting from `-1`: Bun already bounds the queue, so it would duplicate
  that, and it would need a drain-based release.
- A drain deadline: it adds a timer per socket, and it would still let a frame be dropped before it
  fires.
- `terminate()`: it converges too, but it gives the client no reason. `close(1013)` was measured to
  fire the handler within 5 ms, and the idle timeout backs it up anyway (see Failure modes).

### Files

1. `packages/daemon/src/ws-server.ts`: `WsEnd` (the `dropped` flag, the `sent` helper, the widened
   `close` signature), `BACKPRESSURE_CLOSE_CODE`, two comment updates.
2. `packages/daemon/test/ws-server.test.ts`: the new unit tests (below). The fake at `:385-391`
   returns `0` from `send`, so it must return `data.length` to stay a «sent» socket.
3. `docs/library-bugs.md`: the Bun/win32 entry.
4. `changelog.d/windows-ws-backpressure.fixed.md`: «**A slow or frozen phone/client is disconnected
   on Windows instead of silently missing updates.** …».

No protocol, persistence or client change: the client already handles a closed socket by re-attaching
and resyncing.

### Failure modes

- **Frozen** (a paused reader): first `0` → `dropped` → microtask `close(1013)` → Bun `close` handler
  → detach, and the audit logs `connection-close`. Converges in ms on both platforms (Repro). If
  Bun's graceful close ever waited on the frozen peer's echo, the idle timeout (`:176`, no pong from a
  peer that is not reading) still closes it within 64 s, and no frame is sent in the meantime.
- **Slow** (still reading and answering pings, but slower than the stream): today on win32 it is
  never closed and its stream has gaps. Now it is closed at the first drop, then re-attaches and
  resyncs.
- **Gone** (RST/FIN): Bun's `close` handler fires as today. A `send` on an already-closed Bun socket
  returns `0`. `sent` sees `closed` already set, or it schedules a redundant close, which is a no-op
  on a closed socket, and an idempotent `fireClose`.
- **Burst on attach** (replay ring, up to 4 MiB): `-1` returns are untouched. Only a real drop (a
  burst past `backpressureLimit`) closes the socket, which is the existing documented behaviour
  (`:58-61`), now the same on every platform.
- **Race, a drop then more sends in the same tick:** they are suppressed by `dropped`, so no frame
  after the gap is sent.
- **Device route:** the same path through `sendBytes`. A dropped Noise frame now closes the carrier
  instead of desynchronising it silently.
- **Version skew:** none. Close code 1013 is generic WebSocket, and old clients treat any close as a
  disconnect.

### Tests

The red evidence is required before any `src` edit (AGENTS §9):

1. **Unit, red on macOS and win32** (`ws-server.test.ts`, next to the `WsEnd` fake at `:382`), «a
   dropped frame closes the socket once, with 1013, and nothing follows the gap». The fake's `send`
   returns `20` then `0` then `20`. Send three frames, then `await` one microtask. Expect: the fake
   saw exactly frames 1 and 2 (frame 3 is suppressed); `close` was called once with
   `(1013, "backpressure")`; `isClosed()` is true; the `setOnClose` handler fired once. A fourth
   `send` reaches nothing. The same applies through `sendBytes`. Today it is red on «close called»
   and on «frame 3 suppressed».
2. **Unit:** `-1` is not a drop. The fake returns `-1` repeatedly → no close, and every frame is
   forwarded. This pins that an attach burst is not closed.
3. **Mutation (non-vacuity):** change `result !== 0` to `result < 0` → test 1 goes red. Drop the
   `dropped` guard → the «frame 3 suppressed» assertion goes red. Revert both.
4. **Integration, already present:** `ws-server.test.ts:137`. It is green on macOS before and after.
   On the Windows test PC it is RED before (the wait for `attachedCount === 1` times out) and must be
   GREEN after. Paste both runs in Execution. Over ssh workspace files fail with `EUNKNOWN`, so run it
   through the scheduled task, as in `docs/fix/windows-native-fails.md`.
5. The Mac gate: `bun run check` green (lint baseline clean).

## Execution

*— claude-sonnet-5-5, 2026-12-07*

- **Load-bearing check re-run (macOS, `bp2.ts 3300 close`):** holds. First `send() === 0` at chunk 54,
  `close(1013)` converged (`closed.code 1013, ms 0`).
- **Red** (`ws-server.test.ts`, new `describe` «WsEnd closes a socket whose frame Bun dropped»; with
  only the `BACKPRESSURE_CLOSE_CODE` constant added, so the red is on the property, not on an import
  error): 3 fail — frame suppression, `close` called with `(1013, "backpressure")`, deferral.
  The `-1` and «already closed» tests are green on both (they pin what must not change).
- **Green:** `ws-server.ts` — `WsEnd.dropped`, private `sent()`, widened `close(code?, reason?)`,
  exported `BACKPRESSURE_CLOSE_CODE = 1013`, two comments updated. `bun test
  packages/daemon/test/ws-server.test.ts`: 18 pass / 1 skip (opt-in) / 0 fail. The existing fake
  at «sendBytes runs the one sender check» now returns `data.length`.
- **Mutations:** (M1) `result !== 0` → `result < 0`: 3 fail (the new «dropped frame» and «sendBytes»
  tests, plus the existing frozen-socket integration test). (M2) drop the `!this.dropped` guard in
  `send`/`sendBytes`: 2 fail (frame-after-gap assertions). Both reverted; 18 pass again.
- `docs/library-bugs.md` entry and `changelog.d/windows-ws-backpressure.fixed.md` written.
  Biome clean on the two touched files; no tsc error in `ws-server*` (per-package tsc has unrelated
  `BufferSource` noise).
- **NOT DONE — Windows test PC before/after of `ws-server.test.ts:137`:** `git bundle create` was
  refused ("requires approval") in this session, and the branch has no commit (I may not commit), so no
  clone could be built there. Needs the orchestrator/owner: sync the working tree to the PC's
  `tentacle-wsbp` clone and run the file through a scheduled task (RED on the parent commit,
  GREEN with this diff).

## Review

*— claude-opus-5-5, 2026-12-07* (fresh context; same model as the planner, different from the executor)

**Verdict: APPROVE-WITH-NITS.** Scope: `8ff033fc..HEAD`. The local `main` ref is stale, so
`main...HEAD` also shows the already-merged windows-native-fails and windows-browser-native work.
That was not re-reviewed.

1. **MEDIUM: plan Tests 4 was never run.** That is the win32 RED→GREEN run of `ws-server.test.ts:137`.
   `git bundle` needs an approval this session could not get either, and the PC has no
   `tentacle-wsbp` clone. Mitigation: the mechanism was re-proven on the Windows test PC (below).
   Action: the orchestrator runs the file there at merge.

- **Gate:** `bun test packages/daemon/test/ws-server.test.ts` gives 18 pass / 1 skip (the opt-in
  keepalive) / 0 fail. Lint is clean (3255 files). Typecheck is clean (all 4 projects). The full
  suite was not run.
- **Mutations** (all reverted; `git status` is clean afterwards):
  - Close on `-1` instead of `0`: 4 tests fail.
  - Remove the `!dropped` guard in `send`: «nothing follows the gap» fails.
  - Make the close synchronous instead of `queueMicrotask`: «deferred» fails.
- **Premises:**
  - Every outbound frame goes through `WsEnd.send`/`sendBytes`: TRUE. The only `ws.send` calls are
    at `ws-server.ts:287` and `:294`.
  - Detach happens only in the Bun `close` handler: TRUE (`:519-528`).
  - `fireClose` is idempotent: TRUE.
- **Attacks tried:**
  - (a) win32 end-to-end. A Bun-only script copies `WsEnd`'s drop→close logic and runs against a
    paused raw client, with a 256 KiB limit and 20 KB frames.
    - win32, Bun 1.4.5: first `0` at send 26, close handler code 1013 after 1 ms, 0 frames sent
      after the gap.
    - darwin: first `0` at send 55, 1013 after 0 ms, 0 frames after the gap.
  - (b) A send on an already-closed end: no close is scheduled (pinned by a test).
  - (c) Device route: the carrier shares the same `WsEnd`, and detach goes through
    `ws.data.release` in the close handler. Nothing found.
  - (d) A redundant `close` when Bun has already closed it on macOS: harmless, converged in (a).
  - (e) Privacy: no host, IP, user name or key path appears in the diff.
- **§7:** the change does not serialize the RPC peer, and it changes no protocol or persistence.
- **Executor:** honest. It flagged the missing Windows run instead of claiming it.
