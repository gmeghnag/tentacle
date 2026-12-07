# fix/zod-untrusted-caps — bound what one untrusted JSON-RPC frame can make us parse

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated)
> **Branch:** `fix/zod-untrusted-caps`
> **Size:** S–M · **Blast:** load-bearing · **Suited:** Opus plan/review, Sonnet exec; Review mandatory fresh-context (it touches the "a pod is not trusted" invariant and every `RpcPeer`)
> **Changelog:** `changelog.d/zod-untrusted-caps.security.md`

## Context

*— claude-opus-5-5, 2026-12-05*

zod 3.23.8 (our exact pin, 11 workspaces) is affected by GHSA-mrhx-c7xc-m3w5: `ZodArray._parse`
records a failure per element and never aborts, so one array of N bad elements builds N issue
objects. There is no 3.x fix; zod 4.6.6 only short-circuits collections that declare
`.max()` (dependency triage, owner «Si» 2026-12-05). A zod 4 migration is a separate eval;
this task keeps zod 3.23.8.

A pod is not trusted (AGENTS §7): the laptop's `RpcPeer` parses every pod frame —
`JSON.parse` (`packages/transport/src/peer.ts:292`), then the envelope
(`peer.ts:296`), then request params (`peer.ts:341`), notification params (`peer.ts:394`) and
response results (`peer.ts:452`) with zod. The only bound is the frame size:
`maxFrameBytes: MAX_STREAM_LINE_BYTES` (`packages/client/src/remote-client.ts:4063`), i.e.
256 MiB (`packages/transport/src/byte-framer.ts:36`). Pod-reachable unbounded collections
exist, e.g. `model/stream` `messages` (`packages/protocol/src/model.ts:91`).

**Repro** (2026-12-05, this branch = `main` 34f4d72c, Bun on the macOS dev machine). `.tentacle/tmp/zod-untrusted-caps/amp.ts` drives one hostile pod →
laptop `model/stream` request (`messages: [0,0,…]`, N elements) into a real `RpcPeer` over
`createChannelPair()` and measures until the error reply:

```ts
// Measures what one hostile pod frame costs the laptop's RpcPeer (pod → laptop model/stream).
import { createChannelPair, RpcPeer } from "../../worktrees/zod-untrusted-caps/packages/transport/src/index.ts";

const n = Number(process.argv[2] ?? 200000);
const [pod, laptop] = createChannelPair();
let reply = "";
pod.setOnMessage((d) => {
  reply = d;
});
pod.setOnClose(() => {});
new RpcPeer(laptop, { onRequest: async () => ({}) });
const frame = `{"jsonrpc":"2.0","id":1,"method":"model/stream","params":{"sessionId":"s","request":{"messages":[${"0,".repeat(n - 1)}0]}}}`;
Bun.gc(true);
const before = process.memoryUsage();
let peak = before.heapUsed;
const iv = setInterval(() => {
  peak = Math.max(peak, process.memoryUsage().heapUsed);
}, 1);
const t0 = performance.now();
pod.send(frame);
while (!reply) await Bun.sleep(1);
const ms = Math.round(performance.now() - t0);
clearInterval(iv);
const after = process.memoryUsage();
peak = Math.max(peak, after.heapUsed);
console.log(JSON.stringify({ n, frameKiB: Math.round(frame.length / 1024), ms,
  peakHeapGrowthMiB: Math.round((peak - before.heapUsed) / 2 ** 20),
  rssGrowthMiB: Math.round((after.rss - before.rss) / 2 ** 20),
  heapBytesPerFrameByte: Math.round((peak - before.heapUsed) / frame.length), reply: reply.slice(0, 110) }));
```

```
{"n":1000,"frameKiB":2,"ms":2,"peakHeapGrowthMiB":0,"rssGrowthMiB":2,...,"reply":"{\"jsonrpc\":\"2.0\",\"id\":1,\"error\":{\"code\":-32602,\"message\":\"invalid params for model/stream\"}}"}
{"n":100000,"frameKiB":195,"ms":24,"peakHeapGrowthMiB":20,"rssGrowthMiB":47,...}
{"n":1000000,"frameKiB":1953,"ms":193,"peakHeapGrowthMiB":145,"rssGrowthMiB":553,...}
```

Baselines, same machine (`parse-only.ts` and two `bun -e` one-liners, same dir):

```
JSON.parse + iterative walk, same 1M frame : {"parseMs":6,"walkMs":8,"nodes":1000008,"rssGrowthMiB":47}
JSON.parse only, [0,…] 20M elems (38 MiB)  : {"ms":109,"rssGrowthMiB":480}
JSON.parse only, [{},…] 2M objs (6 MiB)    : {"ms":39,"rssGrowthMiB":169}
```

Reading: a 2 MiB frame costs the laptop ~553 MiB RSS and ~0.2 s (~280× its size); zod is
~12× the memory and ~30× the time of the plain parse. Linear in N, so a frame at the 256 MiB
cap is tens of GiB → the CLI dies (availability; persistence is atomic). **And `JSON.parse`
alone is already an amplifier** (~12× for `[0,…]`, ~28× for `[{},…]`): at 256 MiB it is
3–7 GiB *before* zod. So a guard placed after `JSON.parse` would not bound memory — the
guard must run on the frame text, before `JSON.parse`.

**Every untrusted inbound zod parse, decided:**

| Boundary | Bound today | Decision |
|---|---|---|
| laptop ← pod, every `RpcPeer` (`RemoteClient` `remote-client.ts:4000`; `ps` `ps-cmd.ts:158`; `logs` `logs-cmd.ts:508,693`; resident probe `pod-resident.ts:560`) | 256 MiB / frame, unbounded values | **REACHED → fix here** (guard in `RpcPeer`, on by default) |
| serve daemon ← phone / laptop / relay leg (`Connection` → `RpcPeer`, `daemon/src/connection.ts:344`; 8 MiB `device-accept.ts:42`; Noise ≤ 32 MiB) | authenticated peers | covered by the same default (defence in depth, no extra wiring) |
| relay `parseFrame` (`apps/relay/src/server.ts:978-987`) | 96 KiB text (`protocol/src/relay.ts:101`, Bun `maxPayloadLength` `server.ts:202`), every collection `.max(≤16)` (`relay.ts:214,270,465`) | **no change**: ≤ ~48 k values per frame → ≤ ~26 MiB / ~5 ms (12× the measured ratio), and a malformed frame closes the socket (`server.ts:977` doc, `:666,889` paths), so each attempt costs the attacker a reconnect |
| apps-host tunnel JSON (`protocol/src/apps-tunnel.ts:119-128`) | payload ≤ 32 KiB checked BEFORE parse (`apps-tunnel.ts:191,206` with `maxPayload` `:131-148`) | **no change**: ≤ ~16 k values → ≤ ~9 MiB |
| MCP server responses (`mcp/src/http-transport.ts:137-145`, `mcp/src/transport.ts:72-80`) | — | **not this CVE**: `JSON.parse` only, no zod over responses (zod in `mcp/` is only `tool-adapter.ts:77`, the tool-input record) |
| A2A / MCP server HTTP routes (`daemon/src/a2a/http.ts`, `daemon/src/mcp/http.ts`) — *row corrected at execution; it said no A2A code exists* | authenticated caller, body ≤ 1 MiB before `JSON.parse` (`daemon/src/external/route.ts:36`, `readBoundedBody`) | **no change**: ≤ ~524 k values per body |

## Implementation

*— claude-opus-5-5, 2026-12-05*

**APPROVED** (orchestrator, owner delegated the details; no §7 trust rule is weakened — the
change only adds a laptop-side rejection).

#### Orchestrator decisions

1. **Where:** a pre-parse structural scan of the frame TEXT in `RpcPeer.receive`, after the
   `maxFrameBytes` check (`peer.ts:281-289`) and before `JSON.parse` (`peer.ts:292`) — not a
   walk of the parsed value (the parse is itself the amplifier, Repro). Rejected options:
   post-parse walk (doesn't bound `JSON.parse`); lowering the 256 MiB line cap (legit
   `session/log` / `session/open` replies are unbounded, `byte-framer.ts:30-35`); adding
   `.max()` everywhere (no effect on zod 3 — it does not abort, triage A1).
2. **On by default in every `RpcPeer`** (overridable options), not opt-in per site: every
   pod-facing peer (four sites in the table) is covered and a future one cannot forget it.
3. **Limits:** `MAX_INBOUND_JSON_VALUES = 1_000_000`, `MAX_INBOUND_JSON_DEPTH = 512`. One
   frame's worst case becomes ≈ 1M failing values ≈ 0.55 GiB transient / ~0.2 s (Repro row
   n=1M), processed one frame at a time (below), instead of tens of GiB. A legit frame is far
   below: the largest legit frames are whole-segment conversations bounded by the context
   window (≲ a few hundred k values); images are long strings, i.e. few values. Depth: no
   protocol schema recurses (`rg z.lazy packages/*/src apps/*/src` → none); 512 only stops
   pathological nesting from reaching downstream recursive code (`JSON.stringify` on save).
4. **On violation: send a null-id `InvalidRequest` `"frame too complex"`, `reportError`, then
   `close()` the peer.** Why close (and not survive like `"frame too large"`): the frame was
   never parsed, so its `id` is unknown; surviving would leave a pending outbound request
   whose over-cap RESPONSE it was hanging until timeout — or forever where no
   `requestTimeoutMs` is set (a silent hang). `close()` rejects every pending request and
   aborts inbound handlers (`peer.ts:239-262`), and `RemoteClient` converges on it
   (`onClose` → `onLinkClosed`, `remote-client.ts:4058-4061,4228-4243`: ends the turns, or
   `link_down` + backoff reconnect). Precedent: a framing violation already closes the
   channel (`stream-channel.ts:11-12`). A conforming peer never sends such a frame.
5. **No `protocol.d/` note, no `PROTOCOL_VERSION` bump:** no schema, method, field or error
   code changes (`InvalidRequest` -32600 exists, `protocol/src/jsonrpc.ts:18`); the only new
   behaviour is a receiver rejecting frames no conforming peer emits.
6. Relay and apps-host: no change (table). The pre-existing `"frame too large"` response hang
   (`peer.ts:282-289` replies null-id and survives) is recorded as debt, not fixed here.

### Load-bearing assumption

**`JSON.parse` + zod on one frame run synchronously inside `RpcPeer.receive`, so a text
scan placed before `JSON.parse` sees every inbound frame before any parse allocates, and
frames are processed one at a time.** Proof: the channel hands each frame to `receive`
(`peer.ts:131`); `receive` is synchronous (`peer.ts:280`) and calls `JSON.parse`
(`:292`) and `parseJsonRpcMessage` (`:296`) inline; `handleRequest`/`handleNotification`
are `async` but run their `safeParse` (`:341`, `:394`) before their first `await`, i.e.
synchronously inside the `void` call (`:325,327`); `handleResponse` is synchronous (`:427`,
parse `:452`). So no zod parse of frame k+1 overlaps frame k's.

### Preconditions

- Every inbound frame of a pod reaches the laptop through `RpcPeer.receive`: pod transports
  are `DuplexChannel`s (k8s/docker exec → `ByteFramer` lines → `streamChannel`,
  `stream-channel.ts:8-12`) under `RemoteClient`'s `RpcPeer` (`remote-client.ts:4000`), the
  one session path (§7).
- A valid JSON text has ≤ `1 + (#"[" + #"{") + #","` values counted outside strings: every
  value is the root, or the first member of a container, or follows a comma (RFC 8259).
  Inside strings only `\` (escape: skip the next unit) and `"` (end) matter. An invalid text
  that the scan miscounts is rejected by `JSON.parse` anyway (`peer.ts:291-295`).
- The scan is allocation-free and O(prefix): it stops at the first unit past a limit.
- Bun does not typecheck in `bun test`, so a red test may pass the new options to the old
  `RpcPeer` (ignored) and fail on its assertion, not on an import error (AGENTS §4).

### Design

New pure module `packages/transport/src/json-shape.ts` (React-free, no I/O):

```ts
export const MAX_INBOUND_JSON_VALUES = 1_000_000;
export const MAX_INBOUND_JSON_DEPTH = 512;
export interface JsonShapeLimits { readonly maxValues: number; readonly maxDepth: number; }
export type JsonShapeVerdict =
  | { readonly ok: true; readonly values: number; readonly depth: number }
  | { readonly ok: false; readonly reason: "values" | "depth"; readonly limit: number; readonly offset: number };
/** Upper bound on the values / nesting of a JSON text, scanned before JSON.parse. */
export function scanJsonShape(text: string, limits: JsonShapeLimits): JsonShapeVerdict;
```

One `charCodeAt` loop: `values = 1`, `depth = 0`, `inString = false`. In a string: `0x5C`
→ `i++`; `0x22` → leave. Outside: `0x22` → enter; `0x5B`/`0x7B` → `values++`, `depth++`;
`0x5D`/`0x7D` → `depth--`; `0x2C` → `values++`. Check `values > maxValues` /
`depth > maxDepth` right after each increment; return `{ ok: false, …, offset: i }` at once.

`RpcPeer` (`peer.ts`): two options in `RpcPeerOptions` (beside `maxFrameBytes`, `:72`) —
`maxInboundValues?: number` (default `MAX_INBOUND_JSON_VALUES`), `maxInboundDepth?: number`
(default `MAX_INBOUND_JSON_DEPTH`), documented as "a pod is not trusted; on by default". In
`receive`, between the size check and `JSON.parse`:

```ts
const shape = scanJsonShape(data, limits);
if (!shape.ok) {
  this.sendErrorResponse(null, JsonRpcErrorCode.InvalidRequest, "frame too complex");
  this.reportError(new Error(`inbound frame over the ${shape.limit} ${shape.reason} cap (at unit ${shape.offset}): connection closed`));
  this.close();
  return;
}
```

`index.ts` already re-exports `peer.ts`; add `export * from "./json-shape.ts";`. No caller
changes (default on). No protocol change.

### Files

1. `packages/transport/src/json-shape.ts` — new (scan + constants).
2. `packages/transport/src/index.ts` — one export line.
3. `packages/transport/src/peer.ts` — two options + the guard in `receive`.
4. `packages/transport/test/json-shape.test.ts` — new.
5. `packages/transport/test/peer.test.ts` — new cases beside "rejects an inbound frame larger
   than maxFrameBytes" (`:165`).
6. `changelog.d/zod-untrusted-caps.security.md` — one bullet, e.g. `- **A pod can no longer
   exhaust the laptop's memory with one oversized JSON frame.** Inbound JSON-RPC frames are
   bounded in values and nesting before they are parsed; an over-limit frame closes the
   connection with an error.`

### Failure modes

- **Legit frame over the cap** (a huge `session/log` reply): the link closes with
  `"frame too complex"` reported through `onError` (`remote-client.ts:4065-4070`, never a raw
  terminal write) and pending requests reject `"connection closed"`; `RemoteClient` ends the
  turns or reconnects (`:4233-4243`). Surfaced, never a silent drop; the laptop's on-disk copy
  is untouched (a failed read writes nothing). A reconnect may hit it again (backoff loop,
  visible) — accepted because the cap is ~3× above any realistic segment; the error text
  names the cap so it can be raised.
- **Hostile pod repeats it:** each frame costs a bounded scan (O(frame) ≤ 256 MiB of
  `charCodeAt`, no allocation) and the link closes; the pod cannot keep the link and spam.
- **Over-cap response to a pending request:** rejected by `close()` (`peer.ts:254-258`) — no hang.
- **Over-cap notification (`session/update`):** link closes → `onLinkClosed` steps every
  session (`link_down`) or stops them — the turn is not left waiting.
- **Inbound handlers in flight** when the violation arrives: aborted by `close()` (`:259-261`).
- **Text a scanner misreads (invalid JSON, lone `\` at end):** counts are an upper bound on
  valid JSON only; invalid JSON still fails at `JSON.parse` → `ParseError` (unchanged).
- **Empty / whitespace frame:** `values = 1`, passes the scan, `JSON.parse` fails as today.
- **Cost on legit traffic:** one extra linear pass; the executor measures throughput (MB/s)
  on a ~20 MiB realistic frame and records it in Execution (expected same order as `JSON.parse`).
- **Version skew:** none on the wire (decision 5); an old peer meeting a new one sees the
  same frames.
- **Concurrency (§7 "don't serialize the peer"):** the scan is synchronous, adds no
  await/lock; dispatch stays `void handleRequest`.

### Tests

Red first (run on the unmodified `peer.ts`, record the failing assertion in Execution), then green.

`packages/transport/test/peer.test.ts` (drive raw frames from the bare `createChannelPair`
end as at `:165-190`; wait by polling the asserted condition with a throwing timeout — no
fixed sleep, §9):
1. **Over-cap request is refused before parsing, and the peer closes** — `maxInboundValues:
   1000`; frame = a `model/stream` request whose `messages` has 1001 zeros AND a truncated
   tail (invalid JSON). Expect: one reply `{id:null, error:{code:-32600, message:"frame too
   complex"}}` (today: `ParseError` — proves the scan runs BEFORE `JSON.parse`), handler never
   called, `onError` got the cap message, `onClose` fired and `isClosed` is true. RED today.
2. **Default cap, no options** — a valid request with `MAX_INBOUND_JSON_VALUES + 1` zeros
   (~2 MiB, scan-only after the fix): reply `"frame too complex"`, peer closed. RED today
   (`InvalidParams`, peer open). Cheap after the fix because nothing is parsed.
3. **Boundary** — with `maxInboundValues: 1000`, a frame with exactly 1000 counted values is
   dispatched normally (handler called / `InvalidParams` as today); 1001 is refused.
4. **Pending request rejects, no hang** — peer A `request("session/list")`; from the raw end
   answer with an over-cap response-shaped frame; the promise rejects (`"connection
   closed"`) without any `requestTimeoutMs`. RED today (it rejects with `invalid result`
   only because it parses — so assert the error message, which differs).
5. **Depth** — `maxInboundDepth: 8`, a frame nested 9 deep is refused; 8 deep passes.

`packages/transport/test/json-shape.test.ts` (pure):
- count rule on small texts (`{}`, `[]`, `[1,2]`, `{"a":[1,{"b":2}]}`) equals the upper bound;
- `,`, `[`, `{`, `]` inside strings don't count; `"\""`, `"\\"` then `,` (escaped backslash
  ends the string) handled;
- early exit: on a 1 MiB text whose limit is crossed in its first 100 units, `offset < 100`;
- depth goes back down after `]`/`}` (sibling containers don't accumulate).

Non-vacuity (§9): after green, delete the `this.close()` line → tests 1/2/4 fail; move the
scan after `JSON.parse` → test 1 fails (`ParseError`); revert both.

Gate: `bun test packages/transport/test/peer.test.ts packages/transport/test/json-shape.test.ts`
while iterating; `bun run check` before done. Re-run `amp.ts` at n=1M after the fix and paste
the before/after in Execution (expected: reply `"frame too complex"`, ms and RSS ≈ scan only).

## Execution

*— claude-sonnet-5-5, 2026-12-05*

**Load-bearing check: holds.** `peer.ts` as cited: the constructor hands each frame to
`receive`, which is synchronous up to `JSON.parse` and the envelope parse;
`handleRequest`/`handleNotification` run `safeParse` before their first `await`;
`handleResponse` is synchronous.

**Repro before** (`amp.ts 1000000`): `ms 206, peakHeapGrowthMiB 203, rssGrowthMiB 530`,
reply `-32602 invalid params for model/stream`.

**As built** (plan order): `transport/src/json-shape.ts` (new), one export in `index.ts`,
two options + the guard in `peer.ts`, `test/json-shape.test.ts` (new), cases in
`test/peer.test.ts`, `changelog.d/zod-untrusted-caps.security.md`. No schema or protocol
change. `depth` in an `ok` verdict is the deepest nesting seen (the plan left it open).

**Drift:**
- `createChannelPair` **drops** a frame still in flight when its sender closes, so the
  planned "one reply" cannot be observed at the raw end. The tests record what the guarded
  peer *sends*. No production change: the pod transport (`streamChannel`) writes the reply
  before `close()`. For the same reason the original `amp.ts` would wait forever after the
  fix; `amp-after.ts` (same dir) records the laptop's `send` instead.
- The Context table's A2A row was wrong (A2A exists, behind a 1 MiB body cap); row
  corrected, decision unchanged (no change needed).
- `createChannelPair` also carries production in-process links (`cli/src/oneshot-session.ts:73`,
  `daemon/src/external/session-driver.ts:49`); they get the default cap too (decision 2).
  Over the cap there, the peer closes and pending requests reject, but the null-id reply
  is dropped.
- Added beyond the Tests list, for the listed failure modes: over-cap notification,
  in-flight handler aborted, empty/blank/lone-`\` frames, and pure cap-boundary and
  unterminated-string cases.

**Red** (old `peer.ts`): 33 pass, 7 fail, all on assertions or the polled condition —
tests 1, 2, 3, 5 (`toEqual` on the reply), test 4 (`Expected: "connection closed"
Received: "invalid result for session/list"`), notification and in-flight abort
(`condition not met in time`). The ParseError case passes on both (no-regression guard).
`json-shape.test.ts` is new code, so it has no red run.

**Green:** `peer.test.ts` + `json-shape.test.ts` 49 pass, 0 fail; `packages/transport/test/`
378 pass, 0 fail; `biome check packages/transport` clean.

**Mutations** (each reverted):
- delete `this.close()` → 34 pass, 6 fail (tests 1, 2, 4, depth, notification, abort);
- `JSON.parse` before the scan → 39 pass, 1 fail (test 1, reply `-32700`).

**After** (`amp-after.ts 1000000`): `ms 5, peakHeapGrowthMiB 0, rssGrowthMiB 4, closed true`,
reply `-32600 frame too complex`.

**Throughput** (`bench.ts`, 20.7 MiB conversation frame, best of 7): scan 18.6 ms
(1118 MiB/s) vs `JSON.parse` 17.9 ms (1159 MiB/s) — same order; the scan roughly doubles
the pre-zod cost of a large string-heavy frame.

**Not run here:** `bun run check` (the orchestrator's script runs the gate).

## Review

*— <model-id>, <YYYY-MM-DD>*

**Debt (from the plan):** the `"frame too large"` path (`peer.ts:282-289`) replies null-id and
survives, so an oversized RESPONSE leaves its pending request hanging until timeout — pre-existing,
not changed here. Relay / apps-host get no guard (bounded, see table); revisit if their frame caps
grow or in the zod 4 eval.

### Review round 1 — APPROVE

*— claude-opus-5-5, 2026-12-05* (fresh context; same model family as the plan author, a
different family from the executor)

**Verdict: APPROVE.** No HIGH/MEDIUM findings.

- **Gate (touched scope):** `bun test packages/transport/test/{peer,json-shape}.test.ts` → 49
  pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test` not re-run
  by this reviewer.
- **Mutations (each reverted, tree byte-identical, 49/49 green after):** drop `this.close()`
  in the guard → 6 peer tests fail; drop the in-string backslash skip → the escape test fails.
  Test 1's truncated (invalid) frame pins scan-before-`JSON.parse` (a post-parse check
  would give `ParseError`).
- **Attacks tried:** (1) bypass via a text the scanner reads differently from `JSON.parse`:
  none — for any text `JSON.parse` accepts, the scanner's string model (`"` opens/closes, `\`
  skips one unit) is exact, and invalid text is rejected by `JSON.parse` anyway; (2) §7 "don't
  serialize the peer": the guard is synchronous, no await/lock; (3) legit traffic over 1M
  values: the only numeric arrays in the schemas are `times` (one per message) and a ≤16 list;
  members count once (key + value ≈ 2 allocations each, still bounded); (4) the over-cap
  response, notification and in-flight handler paths each converge via `close()` (tests
  cover them); (5) privacy: no host, user, IP or key path in the diff.
- **Low (not blocking):** the count is values, not keys: `{"a":1}` counts 2 while the parse
  allocates a key too, so the real allocation bound is ≈ 2× the cap. That fits the stated budget.
- **Executor behaviour:** the diff matches the plan exactly (files, options, error text,
  close-on-violation); no extra scope.
