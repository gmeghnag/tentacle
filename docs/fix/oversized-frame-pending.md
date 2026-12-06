# fix/oversized-frame-pending — an oversized frame must settle what it answers

> **Status:** implementation (APPROVED)
> **Branch:** `fix/oversized-frame-pending`
> **Size:** S · **Blast:** load-bearing · **Suited:** Opus plan/review, Sonnet exec; Review mandatory fresh-context (RPC peer, every runtime's transport)
> **Changelog:** `changelog.d/oversized-frame-pending.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-06*

Debt recorded in the Review of `docs/fix/zod-untrusted-caps.md` («Debt (from the plan)»); owner
2026-12-06 «Si» to fixing it.

`RpcPeer.receive()` drops a frame longer than `opts.maxFrameBytes` before `JSON.parse` and replies
with a **null-id** `InvalidRequest "frame too large"` error, leaving the connection open
(`packages/transport/src/peer.ts:290-297`). Because the frame is never read:

- an oversized **response** never reaches `handleResponse` (`peer.ts:452`), so the pending request
  it answers stays in `this.pending` until its `requestTimeoutMs` timer fires (`peer.ts:172-177`) —
  or forever, when the caller set no timeout;
- an oversized **request** gets an error whose `id` is `null`, which the sender cannot correlate:
  its own pending request also hangs until its timeout.

The cap is real on both ends: the laptop's `RemoteClient` sets `maxFrameBytes:
MAX_STREAM_LINE_BYTES` (256 MiB, `packages/client/src/remote-client.ts:4063`,
`packages/transport/src/byte-framer.ts:36`) and the daemon's WS/device accept paths default to
8 MiB (`packages/daemon/src/device-accept.ts:42,286`, `packages/daemon/src/ws-server.ts:450`).

Constraints (owner): no `JSON.parse` / no materializing of the oversized frame; the connection
**stays open** in every case (closing would drop a whole session for one large reply — the owner
rejected that alternative); no wire schema change.

**Repro** (2026-12-06, on `main` 0b4be324, `.tentacle/tmp/oversized-frame-pending/repro.ts`):

```ts
import { createChannelPair } from "../../worktrees/oversized-frame-pending/packages/transport/src/channel.ts";
import { RpcPeer } from "../../worktrees/oversized-frame-pending/packages/transport/src/peer.ts";
const [ca, cb] = createChannelPair();
const peer = new RpcPeer(ca, {
  maxFrameBytes: 100,
  requestTimeoutMs: 500,
  onError: (e) => console.log("onError:", e.message),
});
const back: string[] = [];
cb.setOnMessage((d) => {
  back.push(d);
  const req = JSON.parse(d);
  if (req.method === "x/big") {
    cb.send(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { blob: "a".repeat(500) } }));
  }
});
const t0 = Date.now();
await peer.request("x/big").then(
  () => console.log("resolved"),
  (e) => console.log(`rejected after ${Date.now() - t0} ms: ${e.message}`),
);
cb.send(JSON.stringify({ jsonrpc: "2.0", id: 42, method: "x/req", params: { blob: "b".repeat(500) } }));
await new Promise((r) => setTimeout(r, 20));
console.log("reply to oversized request:", back.at(-1));
```

```
onError: inbound frame of 547 units over the 100 cap: dropped
rejected after 503 ms: request x/big timed out
onError: inbound frame of 563 units over the 100 cap: dropped
reply to oversized request: {"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"frame too large"}}
```

The response hangs for the full timeout; the request's error carries `id: null`, not `42`.

## Implementation

*— claude-opus-5-5, 2026-12-06*

**APPROVED** (owner delegated the details; no choice below weakens an AGENTS §7 trust rule —
see Failure modes, "hostile peer").

### Load-bearing assumption

**Pending requests are keyed by `String(id)` of the wire id, and every settlement goes through
`settlePending`** — so knowing only the top-level `id` of the dropped frame is enough to reject
exactly the request it answers, with the timer and abort listener cleaned up. Proven:
`request()` stores under `const id = String(this.nextId++)` (`peer.ts:168,199`); responses are
looked up by `String(id)` (`peer.ts:457-458`; the invalid-response path likewise, `peer.ts:327-328`);
`settlePending` clears the abort listener and timer and deletes the entry before running the
settle function (`peer.ts:225-233`).

### Preconditions

- The size check runs first in `receive()`, before `scanJsonShape` and `JSON.parse`
  (`peer.ts:289-298`); the change stays inside that branch.
- The existing pre-parse scanner is a pure, allocation-free, linear, string-aware module
  (`packages/transport/src/json-shape.ts:43-83`: `"` toggles `inString`, `\` skips the next unit);
  the new scan reuses that string model so the two never read a text differently.
- The in-cap invalid-frame path already sets the precedent this fix mirrors: a response-shaped
  frame (no own `method` key) whose id matches a pending request rejects THAT request locally and
  sends nothing back (`peer.ts:323-336`); otherwise it replies with the readable id
  (`peer.ts:337`), recovered by `extractId` (string or number only, `peer.ts:507-515`).
- Don't-serialize-the-peer (§7): `receive()` stays synchronous; the scan adds no await or lock.
- Pod-not-trusted (§7): a peer can already reject any pending request of ours by sending a small,
  valid error response with its id (`peer.ts:466-472`), so letting an oversized frame do the same
  grants nothing new.

### Design

**1. `scanFrameEnvelope` in `packages/transport/src/json-shape.ts`** (same pure module):

```ts
export const MAX_SCANNED_ID_LENGTH = 128;
export interface FrameEnvelope {
  /** The top-level `id` if readable (a plain string ≤ the cap, or a safe integer), else null. */
  readonly id: string | number | null;
  /** Whether the top-level object has a `method` key. */
  readonly hasMethod: boolean;
}
export function scanFrameEnvelope(text: string, maxIdLength = MAX_SCANNED_ID_LENGTH): FrameEnvelope;
```

One forward pass over `text`, O(n) time, O(1) state (indices, a depth integer, flags — no stack,
no recursion), no allocation except the final slice of the id (≤ `maxIdLength` units):

- Skip leading JSON whitespace; anything but `{` → `{ id: null, hasMethod: false }`.
- Track `depth` and `inString` exactly as `scanJsonShape` does (backslash skips one unit).
- At depth 1, a string that opens in **key position** (after `{` or `,`) is a key. On its close,
  compare it in place (length + `charCodeAt`) to `id` / `method`; a key containing `\` matches
  neither (an escaped spelling such as `"id"` stays unknown — conservative).
- After an `id` key and its `:` (whitespace skipped): a string value is readable only if it has no
  `\` and its length ≤ `maxIdLength` (a longer one is still scanned to its end, then marked
  unreadable); a number is readable only as `-?(0|[1-9][0-9]{0,15})` followed by whitespace, `,`
  or `}` and within `Number.isSafeInteger`; anything else (`null`, `1.5`, `1e3`, an object…) is
  unreadable. Record start/end offsets only; slice once at the end.
- Duplicate `id` keys: the **last** wins (mirrors `JSON.parse`); if the last is unreadable, id is
  null.
- The scan stops when depth returns to 0. If the text ends first (unterminated string or
  container) or the closing `}` is followed by non-whitespace, the result is
  `{ id: null, hasMethod: false }` — a frame we cannot delimit is never trusted.

**2. `peer.ts` `receive()` oversized branch** (`peer.ts:291-297`), keeping `reportError` on every
path (never a silent drop) and never closing:

- `const env = scanFrameEnvelope(data)`.
- `!env.hasMethod && env.id !== null` and `this.pending.get(String(env.id))` exists →
  `settlePending(key, pending, () => pending.reject(new RpcError(InternalError, "response too
  large for <method>")))`, send nothing back (mirrors `peer.ts:329-335`; JSON-RPC never answers a
  response). Local error report: `inbound response of N units over the M cap: request <id>
  rejected`.
- `env.hasMethod && env.id !== null` → `sendErrorResponse(env.id, InvalidRequest, "frame too
  large")` (same code and message as today, real id). The handler is never called.
- Otherwise (id unreadable, a notification, or a response-shaped frame for no pending request —
  e.g. a late answer after a timeout or cancel) → today's behaviour unchanged: null-id
  `"frame too large"` + the existing `onError` message.

**Wire meaning.** No schema change and no new code/message: the only visible difference is that
an error a peer used to receive with `id: null` now carries the id of the request it answers, so
the peer's own pending request rejects instead of timing out. That is the JSON-RPC-correct shape
and older peers already handle an id'd error response (`peer.ts:466-472`). Not breaking → **no
`protocol.d/` note**.

#### Orchestrator decisions

- **Unreadable / unclosed / trailing-garbage frame → treat id as unknown** (recommended over
  "use whatever id was seen"): only a fully delimited top-level object yields an id, so a truncated
  or mangled frame can never mis-target a pending request.
- **Number ids: integers only** (recommended over accepting fractions/exponents): our own ids are
  decimal counters (`peer.ts:168`), and `String(Number(text))` is unambiguous only for canonical
  integers; non-canonical numbers fall back to null-id.
- **Id string cap 128 units** (matches `PermissionRequestIdSchema` max,
  `packages/protocol/src/permission.ts:52`); the slice is the only allocation.
- **Response-shaped, no pending match → unchanged null-id reply** (recommended over silently
  consuming a `cancelledIds` entry): keeps the diff minimal; the late-answer case already reports.

### Files

1. `packages/transport/src/json-shape.ts` — add `MAX_SCANNED_ID_LENGTH`, `FrameEnvelope`,
   `scanFrameEnvelope` (header comment: cite this doc).
2. `packages/transport/src/peer.ts` — import it; rewrite the `maxFrameBytes` branch of `receive()`
   (`peer.ts:290-297`) as in Design §2. Nothing else.
3. `packages/transport/test/json-shape.test.ts` — `describe("scanFrameEnvelope")`.
4. `packages/transport/test/peer.test.ts` — new oversized-frame tests next to
   `peer.test.ts:341`.
5. `changelog.d/oversized-frame-pending.fixed.md` — one bullet, e.g. `- **A reply too large to
   accept now fails its request at once.** An over-size response used to leave its request waiting
   until its timeout, and an over-size request got an error its sender could not match; the
   request now fails immediately with "response too large", the connection stays open.`

### Failure modes

- **Oversized response for a pending request** → rejected at once, timer/abort cleared via
  `settlePending`; connection open; later frames processed normally.
- **Oversized request with readable id** → error with the real id; the handler never runs.
- **Id unreadable** (escaped, > 128 units, non-integer number, missing, non-object frame,
  unterminated, trailing garbage) → today's null-id reply; caller still bounded by its timeout
  (pre-existing, unchanged).
- **Late oversized answer after timeout/cancel** → no pending match → null-id reply + `onError`
  (unchanged; not a hang, nothing pending).
- **Hostile input** — huge nesting (`{"a":[[[[…`), a 10 MB id string, megabytes of `\\`, an
  unterminated string → one linear pass, constant memory, no recursion → no crash, no hang;
  result id null except where genuinely readable.
- **Hostile peer targeting a pending id** → rejects that one request; it could already do so with a
  small valid error frame (`peer.ts:466-472`) — no new capability, no laptop effect, no approval.
- **Scanner/`JSON.parse` disagreement** (duplicate keys, escaped key names) → last-wins mirrors
  `JSON.parse`; escaped keys read as unknown → falls back to null-id, never a wrong success.
- **Race with close** → `receive` after `handleClose` already found `pending` empty
  (`peer.ts:261-265`); the lookup simply misses.

### Tests

Red on current `main` first (the peer tests fail on their assertion: timeout / `id: null`; the
scanner tests fail on the missing export — acceptable for a new pure function, but the peer tests
are the property's red), then green. Use `createChannelPair` + a bare `cb` end, as
`peer.test.ts:341-365` does; no fixed-sleep sync points for the new asserts (await the promise; for
the echoed-id case poll `back.length` with a throwing timeout).

`peer.test.ts`:
1. **Oversized response rejects promptly**: `maxFrameBytes: 100`, `requestTimeoutMs: 5_000`; the
   `cb` side answers with a 500-unit result → `request()` rejects with `RpcError`
   `InternalError`, message contains `response too large`, within ≪ 5 s (assert elapsed < 1 s);
   nothing sent back on `cb` after the request; a following normal request still resolves
   (connection open).
2. **Oversized request echoes the real id**: numeric id `42` and string id `"r-7"` → one error frame
   each with that id, `InvalidRequest`, `"frame too large"`; `onRequest` never called.
3. **Unreadable id → null-id, unchanged**: escaped id key, a 200-unit id string, `id: 1.5`, an
   unterminated frame → `id: null`; a pending request with a different id stays pending (not
   wrongly rejected).
4. The existing `peer.test.ts:341` test stays green unmodified.

`json-shape.test.ts` (`scanFrameEnvelope`): number/string id, last-duplicate wins, `id` nested in
`params` ignored, `"method"` only at depth 1, `method` value containing `"id"` text, braces and
quotes inside strings, escaped key → unknown, id at the 128 boundary (128 readable, 129 null),
leading-zero / fraction / exponent / unsafe integer → null, non-object root, trailing garbage,
unterminated string/container → null; **hostile bounded-time**: 1e6-deep `[`, a 5e6-unit id
string, 5e6 backslashes — each returns in well under a second without throwing.

Non-vacuity (§9): mutate the peer branch to skip the pending lookup → test 1 must fail on its
elapsed/message assertion; mutate the scanner to accept an id at depth 2 → the nested-id test must
fail. Revert both.

Gate: `bun test packages/transport/test/{peer,json-shape}.test.ts` while iterating; `bun run
check` before done.

## Execution

*— claude-sonnet-5-5, 2026-12-06*

- **Load-bearing check holds**: `request()` keys `pending` by `String(this.nextId++)`, responses look up `String(id)`, `settlePending` clears abort/timer and deletes before settling (`peer.ts` as cited).
- **Repro**: the Context repro was not re-run separately; the new peer tests reproduce it and were RED on unmodified `peer.ts` (response test: `toBeLessThan(1000)` failed at 5002 ms; request test: ids were `null`).
- **Built** (as planned, no drift): `scanFrameEnvelope` + `MAX_SCANNED_ID_LENGTH` + `FrameEnvelope` in `json-shape.ts`; the `maxFrameBytes` branch of `RpcPeer.receive()` in `peer.ts` (pending-match response → `settlePending` reject `response too large for <method>`, nothing sent back, `onError` kept; request with readable id → `frame too large` under its id; everything else → unchanged null-id reply). Tests: `scanFrameEnvelope` suite in `json-shape.test.ts` (incl. hostile 1e6 nesting / 5e6 id / 5e6 backslashes, <1 s); three oversized-frame tests in `peer.test.ts`; the old `frame too large` test is untouched and green. Fragment `changelog.d/oversized-frame-pending.fixed.md`. No wire change, no `protocol.d` note.
- **Small implementation choices**: the id string/number reads use a shared `endOfString` helper; a numeric token longer than 17 units is rejected before slicing (no allocation on hostile digit runs); `-0` is unreadable.
- **Mutations** (both reverted, files re-checked clean): (1) peer branch `if (false && key…)` skipping the pending lookup → `an oversized response rejects the request…` FAILED (5003 ms); (2) scanner accepting keys at depth ≤ 2 and commas at any depth → `only depth-1 keys count` FAILED. After revert: `bun test` json-shape + peer: 61 pass, 0 fail; `biome check packages/transport/{src,test}` clean.
- **Not run** (per owner budget): full suite / whole-repo typecheck / lint — left to the gate script.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-06*

- **Review finding 1 (MEDIUM) FIXED**: two tests in `packages/transport/test/peer.test.ts` (before the `$/cancelRequest` block): an oversized REQUEST whose id equals our own pending request is answered under that id and our request stays pending (settles only by its timeout); an oversized RESPONSE for an id no longer pending gets a `null`-id reply.
- **Mutations** (each reverted, `git status` shows only the test file): (a) dropping `!env.hasMethod` from the pending-match condition → the collision test FAILED; (b) replying with `env.id` regardless of `hasMethod` → the no-longer-pending test FAILED. Restored: peer.test.ts 45 pass, 0 fail; `biome check` on the file clean.
- Not run (owner budget): full gate.

## Review

*— claude-opus-5-5, 2026-12-06* (fresh context; same model as the planner, other family than the executor)

**Verdict: REQUEST-CHANGES** (one MEDIUM, test-only).

1. **MEDIUM: nothing tests whether an oversized frame is a request or a response** (`packages/transport/src/peer.ts:302`, `:322`). Two mutations survive both test files (61/61 green): (a) dropping `!env.hasMethod` from the pending-match condition, and (b) replying with `env.id` whatever `hasMethod` says. Each peer numbers its ids from 1 (`peer.ts:139`), so ids collide across the two directions all the time. Under (a), an oversized *request* from the other side with id 5 rejects OUR unrelated pending request 5. Under (b), a late oversized *response* (its request already timed out) gets an id'd error back, which rejects the other side's unrelated pending request with that id. The code is correct today, but these are exactly the guards the load-bearing change depends on. Add a peer test where the side receiving the oversized request has its own pending request with the same id (it must stay pending). Add a second where an oversized response arrives for an id that is no longer pending (the reply must have `id: null`).

**Gate:** touched files 61 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run test`: 25044 pass, 16 skip, 1 fail, `packages/agent/test/status-line-request.test.ts` ("provider returning undefined"). That file is not in this diff and passes alone (10/10), so it looks like a parallel-run flake not caused by this change. Not proven on `main`.

**Premises:** `peer.ts:139,173` (`String(nextId++)`), the `settlePending` cleanup, and the size check running first in `receive()`: TRUE.

**Attacks tried:** id key nested at depth 2 or inside strings (held: tests pin it); hostile linear-time input (held: <1 s, no recursion); a truncated or trailing-garbage frame mis-targeting a request (held: null id); escaped `method` with a colliding id rejects a pending request (hostile only, and the peer can already do this with a small error frame: LOW); the two mutations above (survived → finding 1). Restored after each mutation (`git status` clean).

**Executor:** followed the plan without drift. Its mutation evidence is honest, but it never tested the request/response split.

### Round 2

*— claude-opus-5-5, 2026-12-06*

**Verdict: APPROVE.** Finding 1 is fixed (test-only diff, `peer.test.ts:460-497`). Both mutations that survived round 1 now fail one test each: (a) dropping `!env.hasMethod` from the pending-match condition fails "an oversized REQUEST whose id collides…"; (b) replying with `env.id` whatever `hasMethod` says fails "an oversized response for an id no longer pending…". Both reverted; `git status` clean apart from this doc. Gate: transport peer + json-shape 63 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. No regressions: the round-2 diff touches no source.
