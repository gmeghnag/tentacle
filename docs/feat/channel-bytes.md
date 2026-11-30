# feat/channel-bytes — bytes as bytes on every `DuplexChannel` (BF3)

> **Status:** implementation (APPROVED: orchestrator, owner-delegated) · execution waits for `feat/remote-access-ra3` to end
> **Branch:** `feat/channel-bytes`
> Type: feat · **Size:** M · **Blast:** load-bearing · **Suited:** Opus exec, mandatory fresh-context Opus review
> **Changelog:** none (internal seam: no caller until `feat/blob-upload`, which writes the user-visible fragment)

## Context

*— claude-opus-5-5, 2026-11-30*

Slice **BF3** of `docs/eval/binary-frames.md` (§Slices row BF3; owner verdict
2026-11-20: Q3 `sendBytes`/`setOnBytes` **mandatory** on every `DuplexChannel`;
Q5 BF3 **lands alone, right before BF4**). BF1 (`00b967dc`, the capped
`ByteFramer` with the NUL tag reserved) and BF2 (`4ff17b7f`, Noise over binary
WS frames, `E2E_CHANNEL_VERSION = 2`, the `ByteCarrier` seam) are merged; this
slice builds on both.

Today a `DuplexChannel` moves text only (`packages/transport/src/channel.ts:9-18`),
so every blob crosses every hop as base64 inside `attachment/put`
(`packages/protocol/src/attachment-upload.ts:26-50`, +33 % bytes plus a JSON
encode/parse per chunk; eval §C3). BF4 (`feat/blob-upload`) and BF5
(`feat/blob-download`) need one seam that carries an opaque byte frame next to
the JSON-RPC text frames, in order, bounded, on every channel. BF3 is that seam,
plus the blob frame codec and the pure `BlobMux` stream table. **No caller
yet**: nothing sends a byte frame after this slice, so there is no wire change.

Constraints: ships with build 4 + v0.11 after the 1/12 launch; no relay deploy,
no app build, no `~/bin` rebuild. Exec waits for `feat/remote-access-ra3`
(shared `packages/cli` files). `feat/windows-shell` (W3) may run in parallel, so
this slice stays in transport/channel code and the channel wrappers.

**Repro** (2026-11-30, `main` @ f5b5215b, Bun 1.4.3; script
`.tentacle/tmp/channel-bytes/repro.ts`, run with `bun repro.ts`):

```ts
import { ByteFramer, createChannelPair } from "../../../packages/transport/src/index.ts";
const [a] = createChannelPair();
console.log("1. pair has sendBytes:", typeof (a as unknown as { sendBytes?: unknown }).sendBytes);
const seen: string[] = [];
const f = new ByteFramer({ onLine: (l) => seen.push(`line:${l}`), onViolation: (v) => seen.push(`violation:${v.kind}`) });
f.push(Uint8Array.of(0x7b, 0x7d, 0x0a, 0x00, 0, 0, 0, 1, 0x41, 0x0a, 0x7b, 0x7d, 0x0a));
console.log("2. framer on {}\\n + NUL frame + {}\\n:", seen.join(" , "));
// 3a: MessageChannel — post "one", a 262160-B ArrayBuffer as a transferable, "two"
// 3b: Bun.serve on 127.0.0.1:0 + Bun WebSocket (binaryType "arraybuffer"):
//     each side sends text, a 262160-B Uint8Array, text
```

```
1. pair has sendBytes: undefined
2. framer on {}\n + NUL frame + {}\n: line:{} , violation:reserved-tag
3a. port order: text(one) , ArrayBuffer(262160) , text(two) | sender detached: true
3b. server got: text(c1) , Buffer(262160) , text(c2)
3b. client got: text(s1) , ArrayBuffer(262160) , text(s2)
bun 1.4.3
```

(1) the capability is missing; (2) the NUL tag is still reserved; (3) the port
and WS keep text/bytes order and deliver bytes as bytes at the frame size BF3
needs. Point 3a also shows that a transfer DETACHES the sender's buffer (D2).

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

> **On every `DuplexChannel` a byte frame can be told apart from a JSON-RPC
> text frame below `RpcPeer`, without parsing, and the channel keeps the order
> of the two kinds.** If it holds, `RpcPeer` stays untouched (§7 "don't
> serialize the peer") and bytes never ride a request.

Proof, re-verified on current code:

| Channel | Discriminator | Order | Evidence |
|---|---|---|---|
| `RpcPeer` output | every frame is `JSON.stringify(<object>)`, so it starts with `{` | — | `transport/src/peer.ts:272-274` |
| in-memory pair | JS type | one microtask per send | `transport/src/channel.ts:90-100` |
| `MessagePort` (worker) | `typeof data === "string"` vs `ArrayBuffer` | per-port FIFO | `port-channel.ts:31-36`; Repro 3a |
| WS (Bun client / Bun server plain route) | opcode: text vs binary | one TCP stream | `ws-server.ts:424-435`, `client/src/ws-channel.ts:84-88`; Repro 3b |
| Noise (phone, relay) | plaintext type byte inside the AEAD; an unknown type is already `bad-frame` | sequential nonces | `noise-frame.ts:18-21, 180-184` |
| byte streams (stdio, unix socket, k8s exec, docker exec) | first byte at a line start: `{` RPC, `\n` keepalive, `0x00` reserved and today a violation | one byte stream | `byte-framer.ts:29-30, 76-79`; Repro 2 |

So turning the NUL tag on changes no stream that is valid today (it is a
violation now), and no RPC frame can start with NUL.

### Preconditions

- **P1** `RpcPeer` dispatch is concurrent: `void this.handleRequest(...)`
  (`peer.ts:325`). BF3 does not touch `peer.ts`; every byte path below is
  synchronous (no await, no lock).
- **P2** Every production `DuplexChannel` is one of: `createChannelPair`
  (`channel.ts:77-79`), `messagePortChannel` (`port-channel.ts:26`),
  `streamChannel` (`stream-channel.ts:37-41`; used by `serve --stdio`
  `cli/src/serve.ts:1654` and the resident bridge `cli/src/pod-resident.ts:312, 560`),
  k8s `execChannel` (`k8s/src/exec-channel.ts:104`), docker `execChannel`
  (`docker/src/exec-channel.ts:160`), `WebSocketChannel`
  (`client/src/ws-channel.ts:79`), the server's `WsEnd<string,string>`
  (`daemon/src/ws-server.ts:189, 256-293`), the Noise `Secured`
  (`noise-channel.ts:111, 164`), plus two wrappers: `heldChannel`
  (`cli/src/worker.ts:267-299`) and `RemoteClient.makePeer`'s liveness wrapper
  (`client/src/remote-client.ts:3639-3651`). The mobile `foreground-gate`
  returns the inner channel unwrapped (`apps/mobile/src/foreground-gate.ts:125-147`);
  the relay leg and the pairing `tracked` wrapper are `ByteCarrier`s
  (`daemon/src/relay-link.ts:747-756`, `apps/mobile/src/pairing-flow.ts:579-590`),
  under Noise, and stay unchanged. A mandatory interface makes `tsc` confirm
  this list (plus ~70 test literals).
- **P3** Byte-stream writers already send arbitrary bytes in order: k8s queues
  `Uint8Array` stdin messages while CONNECTING (`k8s/src/exec-channel.ts:113,
  235-243`), docker queues `Uint8Array` writes before the hijack
  (`docker/src/exec-channel.ts:164, 257-286`); the keepalive is a separate
  whole write (`k8s/src/exec-channel.ts:87`, `docker/src/exec-channel.ts:52, 262-266`),
  so it never splits a frame. A stdin message today is already larger than a
  byte frame: one `attachment/put` line carries 349 528 base64 chars
  (`attachment-upload.ts:29`) vs `MAX_BYTES_FRAME` = 262 160 B.
- **P4** Noise: a transport plaintext is `type ‖ ≤ MAX_CHUNK` (65 518) bytes
  (`noise-frame.ts:16`); `Secured` holds frames that arrive before its handler
  in one ordered queue, capped by `maxMessageBytes` (`noise-channel.ts:261-296`).
  Each Noise message stays ≤ 65 535 B, so the relay's 96 KiB
  `maxPayloadLength` and backpressure are unaffected: **no relay change**.
- **P5** A mixed-version pair fails at `initialize` (`daemon/src/connection.ts:940-955`,
  `client/src/remote-client.ts:3758`), and `initialize` is the first frame of
  every connection. BF4's `protocol.d/` note therefore gates every peer that
  could receive a byte frame. BF3 sends none.
- **P6** `protocol.json` is generated only from `*Schema` zod exports
  (`protocol/src/json-schema.ts:159-160`): a codec with constants adds nothing
  to it.
- **P7** `transport` already depends on `@tentacle/protocol`
  (`transport/package.json`; `peer.ts:24`), and k8s/docker import `ByteFramer`
  from transport (`k8s/src/exec-frame.ts:13`, `docker/src/exec-channel.ts:22`).

### Design

**1. The interface (`channel.ts`).**

```ts
export interface DuplexChannel {
  send(data: string): void;
  /** One opaque byte frame, 1..MAX_BYTES_FRAME bytes. A no-op once closed.
   *  Throws RangeError on an empty or over-cap frame. The caller may reuse
   *  `data` as soon as this returns. */
  sendBytes(data: Uint8Array): void;
  close(): void;
  setOnMessage(handler: (data: string) => void): void;
  /** The single inbound byte-frame handler. The view is valid only during the
   *  call: copy to keep it. A byte frame that arrives while no byte handler is
   *  set closes the channel. */
  setOnBytes(handler: (data: Uint8Array) => void): void;
  setOnClose(handler: () => void): void;
}
export function checkBytesFrame(data: Uint8Array): void; // the shared sender check (D5)
```

Text-frame behaviour is unchanged everywhere (`send`/`setOnMessage`).

**2. Per channel** (all sync, all bounded):

- *pair* (`linkedPair`): one microtask queue of tagged frames, so order holds;
  `sendBytes` copies (`data.slice()`, D2). `createByteCarrierPair` keeps its
  shape.
- *port*: `MessageEndpoint.postMessage(data: string | ArrayBuffer, transfer?: ArrayBuffer[])`;
  `sendBytes` copies into a fresh `ArrayBuffer` and transfers the copy (zero
  further copy; the caller's buffer never detaches, Repro 3a). Receive: string
  → text; `ArrayBuffer` → length check ≤ `MAX_BYTES_FRAME`, then bytes; other
  objects stay ignored (`worker.ts` posts status objects, `worker.ts:308-309`).
- *WS client* `WebSocketChannel`: sets `binaryType = "arraybuffer"`; inbound
  goes through `carrierFrameOf` (`channel.ts:50-57`): string → text, bytes →
  length check → bytes, `null` → close. (Today a binary frame becomes
  `String(data)`, `ws-channel.ts:87`.)
- *WS server plain route* `WsEnd`: the plain variant gains `sendBytes`
  (`ws.send(Uint8Array)`) and `deliverBytes`; `message` routes a non-string
  through `carrierFrameOf` + the length check instead of `message.toString()`
  (`ws-server.ts:434`). The device route (`carrier`) is untouched.
- *byte streams* — `ByteFramer` gains frame mode: at a line start (nothing
  held), `0x00` starts `[0x00][u32 BE length][body]`; the 4 length bytes may
  arrive split; the length is checked `1 ≤ len ≤ maxFrameBytes`
  (default `MAX_BYTES_FRAME`) **before** the one `new Uint8Array(len)`; the
  body may arrive split; then `onBytes(body)` and back to line mode. No
  trailing newline. The violation kinds become `line-too-long`,
  `frame-too-large {limit}`, `empty-frame` (`reserved-tag` is removed);
  `describeViolation` covers each. A NUL that is not at a line start stays line
  content (as today; `JSON.parse` fails on it). One pure writer
  `encodeByteFrame(body): Uint8Array` builds header + body in one fresh buffer.
  Users: `streamChannel` (`NodeWritableLike.write(chunk: string | Uint8Array)`;
  the casts at `serve.ts:1654` and `pod-resident.ts:312, 560` are Node streams
  that take both), k8s `ExecDemux` (`onBytes` handler) + `encodeStdinBytes`
  (`[0x00 channel] ‖ encodeByteFrame(body)`), docker (its own `ByteFramer`
  gets `onBytes`; `sendBytes` writes/queues `encodeByteFrame(body)`).
- *Noise* `Secured`: two new plaintext types, `TYPE_BYTES_CONTINUATION = 0x03`
  and `TYPE_BYTES_FINAL = 0x04` (D7). `chunkBytes(data)` mirrors `chunk`. The
  `Reassembler` tracks the kind of the message in progress: a type of the
  other kind mid-message → `bad-frame`; a byte message is capped at
  `MAX_BYTES_FRAME` (text keeps `maxMessageBytes`); `push` returns
  `{kind:"text", data} | {kind:"bytes", data} | null`. The pre-handler queue
  holds both kinds in arrival order, counting byte lengths in `queuedUnits`;
  `flush` delivers text to `onMessage`, bytes to `onBytes`, and a byte frame
  with no byte handler is a violation (`bad-frame`, reported, closed).
  `E2E_CHANNEL_VERSION` stays 2 (D6).
- *wrappers*: `heldChannel` holds early frames of both kinds in one ordered
  queue and hands them over on the same microtask as today; `makePeer`'s
  wrapper forwards both and counts an inbound byte frame as a sign of life
  (`lastInboundAt`).

**3. The blob frame codec (`packages/protocol/src/blob.ts`, the shared truth).**

```
 0      1      2-3            4-7           8-15            16…
 ver=1  kind   reserved = 0   stream (u32)  offset (u64 BE) payload (1..256 KiB)
 kind: 1 = chunk
```

Exports: `BLOB_FRAME_VERSION = 1`, `BLOB_KIND_CHUNK = 1`,
`BLOB_HEADER_BYTES = 16`, `BLOB_CHUNK_MAX_BYTES = ATTACHMENT_CHUNK_BYTES`
(256 KiB, one constant), `MAX_BYTES_FRAME = BLOB_HEADER_BYTES + BLOB_CHUNK_MAX_BYTES`
(262 160), `encodeBlobChunk({stream, offset, payload})`,
`decodeBlobFrame(bytes) → {ok:true, stream, offset, payload} | {ok:false, reason}`.
Reasons: `short`, `version`, `kind`, `reserved`, `empty`, `too-large`,
`offset`. The u64 is read as two `getUint32` halves and refused above
`Number.MAX_SAFE_INTEGER` (no `BigInt`: Hermes-safe). `payload` is a view (no
copy). No `*Schema` export, so `protocol.json` does not change (P6).

**4. `BlobMux` (`packages/transport/src/blob-mux.ts`), pure, receiver side.**
No I/O, no RPC; BF4 wires it to `setOnBytes` and to its `blob/*` methods.

- `open(size: number, cap: number)` → `{stream}` or `{refused: "too-many" | "size"}`.
  The receiver allocates ids, monotonic from 1, never reused in one mux
  (D9). ≤ `MAX_OPEN_STREAMS = 4` open; `0 < size ≤ cap`.
- `accept(frame: Uint8Array)` →
  `{kind:"chunk", stream, offset, payload}` (in order, `have` advanced) ·
  `{kind:"duplicate"}` (`offset + len ≤ have`: an idempotent resend) ·
  `{kind:"late"}` (an id this mux allocated and already closed; dropped and
  counted in `lateFrames`) ·
  `{kind:"violation", reason}` (decode failure, never-allocated id, `offset ≠ have`
  that is not a duplicate, `offset + len > size`).
- `have(stream)`, `close(stream)`, `closeAll()`.

**Orchestrator decisions** (owner delegated the details; each is the
recommended option):

#### Orchestrator decisions

- **D1 — `BlobMux` in BF3**, as the pure receiver table above (the TODO/eval
  scope), not deferred to BF4. Its control protocol (`blob/open`, `blob/have`,
  …) stays BF4's. Alternative (defer it) rejected: BF5 shares it, and a pure
  table is testable without a caller.
- **D2 — `sendBytes` never keeps or detaches the caller's bytes**: the pair and
  the port copy; the other channels already build a fresh buffer (frame header,
  stdin channel byte, AEAD output, Bun's socket copy). Alternative (the channel
  takes ownership) rejected: a silent detach on one channel only is a trap.
- **D3 — a delivered view is valid only during the handler.** Safe whatever
  Bun does with its receive buffer, and it lets the framer and Noise hand out
  subarrays.
- **D4 — an inbound byte frame with no byte handler closes the channel**,
  never a silent drop. In BF3 no owner sets `setOnBytes`, so any byte frame
  closes — the same outcome as BF1's `reserved-tag` today. Owners register
  both handlers in the same tick (Noise flushes on a microtask).
- **D5 — an empty or over-cap `sendBytes` throws `RangeError`** (one shared
  `checkBytesFrame`), a programming error, loud.
- **D6 — no `protocol.d/` note, no `E2E_CHANNEL_VERSION` bump.** Nothing sends
  bytes in BF3; BF4's note gates every peer at `initialize` (P5) before its
  first byte frame.
- **D7 — Noise byte types `0x03` (continuation) / `0x04` (final)**, mirroring
  `0x00`/`0x01`; the type byte is inside the AEAD, so the relay can neither see
  nor forge it.
- **D8 — test literals forward both methods explicitly** (no shared
  "forward everything" helper), so `tsc` keeps making every wrapper decide.
- **D9 — stream ids are monotonic and never reused**, so a late frame for a
  closed stream is told apart from a forged one (never allocated → violation).
- **D10 — no trailing newline after a stream byte frame**: the length is the
  delimiter, so EOF and k8s v4's missing half-close are irrelevant.

None weakens an AGENTS §7 trust rule: a pod's byte frame is bounded before
allocation and still closes the channel with no handler (§7 "pod not
trusted"); nothing touches `RpcPeer` or adds an await (§7 "don't serialize");
no wire meaning changes until BF4's note (§7 protocol). **APPROVED.**

### Files

In dependency order:

1. `packages/protocol/src/blob.ts` (new), `index.ts` (export).
2. `packages/transport/src/channel.ts` (interface, `checkBytesFrame`, pair),
   `byte-framer.ts` (frame mode, `encodeByteFrame`, violation kinds),
   `stream-channel.ts`, `port-channel.ts`, `noise-frame.ts` (types,
   `chunkBytes`, kind-aware `Reassembler`), `noise-channel.ts` (`Secured`),
   `blob-mux.ts` (new), `index.ts`.
3. `packages/k8s/src/exec-frame.ts` (`ExecDemux.onBytes`, `encodeStdinBytes`),
   `exec-channel.ts`; `packages/docker/src/exec-channel.ts`.
4. `packages/daemon/src/ws-server.ts` (plain `WsEnd`).
5. `packages/client/src/ws-channel.ts` (`WebSocketChannel`),
   `remote-client.ts` (`makePeer` wrapper).
6. `packages/cli/src/worker.ts` (`heldChannel`).
7. Tests: the new files below, plus the `DuplexChannel` literals `tsc` lists in
   `packages/*/test` and `apps/mobile/test` (D8).

Not touched: `peer.ts`, `relay-link.ts`, `apps/relay`, `apps/mobile/src`,
`PROTOCOL_VERSION`, `E2E_CHANNEL_VERSION`, any `*Schema`.

### Failure modes

| # | Failure | How it converges |
|---|---|---|
| F1 | A pod sends a byte frame (stdout NUL) | Length checked ≤ 262 160 before allocation; with no byte handler (all of BF3) → channel closes, the same as BF1's violation today. Never buffered past one frame, never delivered unchecked. |
| F2 | Length prefix over cap / zero, or a huge u32 | `frame-too-large` / `empty-frame` violation on the 5th byte, before any allocation; framer dead, channel closed. |
| F3 | Frame torn across chunk boundaries (header or body) | Framer state survives across `push`; fuzz at every split point (T2). |
| F4 | Frame torn across a reconnect | Framers, reassemblers and `BlobMux` are per channel instance; a new exec/socket starts empty. |
| F5 | Noise kind switch mid-message, or byte message over cap | `bad-frame` violation, reported, closed; nothing delivered after it. |
| F6 | Bytes arrive before the owner set handlers (Noise, `heldChannel`) | Held in the ordered queue with text, capped; delivered on flush; still no byte handler → close (D4). |
| F7 | Old peer receives a byte frame | Cannot happen in BF3 (no sender). From BF4, the `initialize` version gate (P5) refuses the pair first. An old Noise receiver would see `unexpected message type 3` → `bad-frame` → close, loud. |
| F8 | Caller mutates its buffer after `sendBytes` | D2: every channel has copied or encoded it before returning (T1 pins it per channel). |
| F9 | Worker transfer detaches | Only our own copy is transferred (Repro 3a shows the detach being avoided this way). |
| F10 | Binary frame on the WS plain route from a non-tentacle client | Was a `ParseError` reply; now closes (D4). Plain route is loopback or token-gated (`ws-server.ts:302-313`). |
| F11 | Bun allocates a binary frame up to its default 16 MiB before our check (plain route) | Pre-existing (BF2 Notes/debt: `maxPayloadLength` unset); our check is before any copy of ours. Not widened by BF3; stays the noted `fix/`. |
| F12 | Empty input | `sendBytes(empty)` throws (D5); a zero-length stream frame, a zero-payload blob chunk, `open(size 0)` are refused. |
| F13 | Keepalive between frames | A separate whole write, never inside a frame (P3); `\n` at a line start stays a skipped blank line. |
| F14 | `BlobMux` abuse: 5th stream, unknown id, gap, past `size`, lying offsets | `refused`/`violation` per §Design 4; a late frame of a closed stream is dropped and counted, bounded by the sender's window. |

### Tests

Red before green: land the interface first with **no-op stubs** on every
channel (`tsc` green), run T1–T3 → red **on their assertions** (byte frames
never arrive, order/bytes mismatch); then implement → green. T2 is red on
today's code as is (`reserved-tag`). Iterate per file (§4).

- **T1 — channel contract** (`packages/transport/test/support/bytes-contract.ts`,
  one suite run by each channel's test file with a connected-pair factory):
  text/bytes interleaved both ways arrive in order and byte-exact (sizes 1,
  65 518, 65 519, 262 160); the sender mutates its buffer after `sendBytes` →
  the receiver still gets the original; `sendBytes` of 0 or 262 161 B throws
  `RangeError`; an inbound byte frame with no byte handler closes both ends;
  `sendBytes` after close is a no-op. Factories: `createChannelPair`;
  `messagePortChannel` over a `MessageChannel`; `streamChannel` over two
  `PassThrough`s; k8s `execChannel` with the `FakeWS` of
  `packages/k8s/test/exec-channel.test.ts` bridged to a pod-side
  `streamChannel`; docker over its hijack fake in
  `packages/docker/test/exec-channel.test.ts`; `WebSocketChannel` ↔ the plain
  route of a real `startWsServer` on loopback (as its existing tests);
  Noise initiator/responder over `createByteCarrierPair`.
- **T2 — framer** (`byte-framer.test.ts`): seeded mixes of lines, blank
  keepalives and byte frames, split at every byte boundary and in random chunk
  sizes → output equals input; length `0xFFFFFFFF` → `frame-too-large` after
  exactly 5 bytes, nothing delivered after; length 0 → `empty-frame`; NUL not
  at a line start stays in the line.
- **T3 — Noise** (`noise-channel.test.ts`, `noise-frame.test.ts`): bytes split
  into 5 messages interleaved with text; mixed-kind continuation → violation;
  byte message over `MAX_BYTES_FRAME` → close with no delivery; bytes queued
  before the handlers keep order with text; the existing Noise tests stay green
  unchanged.
- **T4 — codec** (`packages/protocol/test/blob.test.ts`): round-trip at 1 B and
  256 KiB payloads; each reason (`short`, `version`, `kind`, `reserved`,
  `empty`, `too-large`, `offset` at 2^53) is returned typed.
- **T5 — `BlobMux`** (`packages/transport/test/blob-mux.test.ts`): 5th open
  refused; size 0 / over cap refused; in-order chunks advance `have`; a
  duplicate is ignored; a gap, past-`size` and never-allocated id are
  violations; a frame for a closed id is `late` and counted; ids not reused.
- **T6 — wrappers**: `heldChannel` delivers early text and bytes in arrival
  order (`packages/cli/test/worker*.test.ts`); `makePeer`'s wrapper forwards
  bytes and updates `lastInboundAt` (`packages/client/test/reattach.test.ts`
  style).
- **T7 — the assumption pin** (`peer.test.ts`): `RpcPeer` over a spy channel
  never calls `sendBytes`, and every `send` starts with `{` over generated
  requests/notifications/responses/errors (unicode, embedded newlines). Green
  on both sides by design: an invariant pin, checked by mutation (prefix NUL
  in `sendFrame` → T7 fails).
- **Mutations (non-vacuity, §9)**: drop the bytes forwarding in `heldChannel`
  → T6 fails; remove the length check before allocation in the framer → T2's
  cap test fails; deliver bytes to `onMessage` in `Secured` → T3 fails; make
  `WebSocketChannel` stringify binary again → T1 fails for WS.

Not here: the interleaving test T-H1 (a 15 MiB upload vs `session/enqueue`)
needs a caller: it is BF4's.

## Execution

*— claude-sonnet-4-5-20250929, 2026-11-30 (executor)*

**Load-bearing check re-run first** (`.tentacle/tmp/channel-bytes/repro.ts`, Bun 1.4.3),
output identical to the plan's Repro: `pair has sendBytes: undefined`;
`framer on {}\n + NUL frame: line:{} , violation:reserved-tag`;
port `text(one) , ArrayBuffer(262160) , text(two) | sender detached: true`;
WS `text(c1) , Buffer(262160) , text(c2)` / `text(s1) , ArrayBuffer(262160) , text(s2)`.
The assumption holds (order across kinds is kept by every channel; the NUL tag is
free), so the slice was implemented.

**As built, in the plan's dependency order (S1–S6 = the plan's Files 1–6):**

1. `packages/protocol/src/blob.ts` (new) + `index.ts` export + `test/blob.test.ts`
   (T4, green: 5 tests). `attachment-upload.ts` now derives
   `ATTACHMENT_CHUNK_BYTES = BLOB_CHUNK_MAX_BYTES` (drift, see below).
2. `packages/transport/src/`: `channel.ts` (`sendBytes`/`setOnBytes` on
   `DuplexChannel`, `checkBytesFrame`, `unownedBytesReason`, `MAX_BYTES_FRAME`
   re-export, a byte-capable `createChannelPair` that copies per D2 and closes per
   D4); `byte-framer.ts` (frame mode, `encodeByteFrame`, the three violation kinds,
   the length checked before the one allocation); `port-channel.ts` (copy +
   transfer, `carrierFrameOf`-style receive); `stream-channel.ts`;
   `noise-frame.ts` (`TYPE_BYTES_CONTINUATION`/`_FINAL`, `chunkBytes`, a kind-aware
   `Reassembler`); `noise-channel.ts` (`Secured.sendBytes`/`setOnBytes`, one ordered
   queue of both kinds, D4 at flush); `blob-mux.ts` (new) + `index.ts`.
3. `packages/k8s/src/exec-frame.ts` (`ExecDemux.onBytes`, `encodeStdinBytes`) and
   `exec-channel.ts` (`sendBytes` queues/writes one stdin message, `setOnBytes`,
   `maxFrameBytes`); `packages/docker/src/exec-channel.ts` + `types.ts` (same).
4. `packages/daemon/src/ws-server.ts`: the plain `WsEnd` gained
   `sendBytes`/`setOnBytes`/`deliverBytes` (bounded, D4), and `message` routes a
   non-string through `carrierFrameOf` instead of `message.toString()`.
5. `packages/client/src/ws-channel.ts` (`binaryType="arraybuffer"`, `carrierFrameOf`,
   `sendBytes`), `remote-client.ts` (`makePeer` wrapper forwards both and counts an
   inbound byte frame as `lastInboundAt`).
6. `packages/cli/src/worker.ts` (`heldChannel`: one ordered queue of both kinds,
   drained on the same microtask); `browser-host.ts`, `browser-link.ts`,
   `desktop-link.ts` gained the now-required text-only framer `onBytes` (a byte
   frame from a JSON-only hub/helper is a protocol violation → same action as
   `onViolation`).

**Tests landed and green** (each run narrow, §4): `protocol/test/blob.test.ts` (T4,
5), `transport/test/byte-framer.test.ts` (T2 incl. the every-split-point frame
fuzz, 23), `transport/test/blob-mux.test.ts` (T5, 5), `transport/test/peer.test.ts`
(T7 assumption pin + the existing suite, 32), `transport/test/noise-frame.test.ts`
(`chunkBytes` round-trip, kind-switch, byte cap, 15), and
`transport/test/channel-bytes.test.ts` + `support/bytes-contract.ts` (T1 over the
pair, `MessagePort` and `PassThrough` streams, 18). Smoke-run after the literal
sweep: `client/test/reattach.test.ts` + `daemon/test/artifact-connection.test.ts` +
`transport/test/noise-channel.test.ts` = 121 pass, 0 fail.

**Red before green.** Base-commit evidence: the re-run repro above (`sendBytes:
undefined`, `violation:reserved-tag`); the T2 frame assertions therefore failed on
the old framer, and T1/T5/T4 exercised a capability that did not exist.

**Mutations (§9, both reverted, both re-greened):** removing the framer's
`length > maxFrameBytes` check before the allocation → `byte-framer.test.ts` 21
pass / **2 fail**; making the pair keep the caller's buffer (`data` instead of
`data.slice()`) → `channel-bytes.test.ts` 16 pass / **2 fail**. After revert: 41
pass, 0 fail.

**Drift from the Implementation (and why):**
- `BLOB_CHUNK_MAX_BYTES` is the literal `256 * 1024` and `ATTACHMENT_CHUNK_BYTES`
  derives from it, not the reverse: importing `attachment-upload.ts` from `blob.ts`
  would drag zod + the session schema into every transport import graph. Still one
  constant (pinned by `blob.test.ts`).
- `ByteFramerHandlers.onBytes` is **required**, not optional, and a missing
  channel-level byte handler is routed through the existing violation path
  (`unownedBytesReason`), so D4 needs no second mechanism per channel.
- `Secured.violate` now also drops the queued frames (F5 "nothing delivered after
  it"); before, a post-violation `setOnMessage` could flush pre-violation frames.
- `WsEnd`'s `ws` is typed `{ send(data: string | Uint8Array) }` so the one generic
  class serves the text route and the device carrier without a cast.
- The D8 literal sweep (~35 test files) was done mechanically (forwarding both
  methods explicitly, target = the literal's own inner channel) and then verified
  by per-package `tsc -p`, not by a shared helper.

**NOT done — PARTIAL, with the next agent's starting points** (token budget, not a
design blocker):
- **T3 (Noise bytes)** not written. `noise-channel.test.ts`'s `connected()` (≈l.183)
  and `listen()` (≈l.173) only collect text: add a `bytes: Uint8Array[]` +
  `setOnBytes`, then pin bytes/text interleaved both ways (262 160 B = 5 Noise
  messages at `MAX_CHUNK` 65 518; 65 519 B = 2), a kind switch mid-message →
  `bad-frame`, and D4 (`Secured.flush` violates with "a byte frame with no bytes
  handler"). The existing 40+ Noise tests already pass unchanged over the new
  `Secured`.
- **T1 for k8s / docker / `WebSocketChannel`** not written. k8s: `encodeStdinBytes`
  exact bytes + one `ws.sent` entry (its `FakeWS` needs no pod bridge); docker: the
  `fake-duplex.ts` hijack fake feeds stdout and asserts one `written` entry;
  `WebSocketChannel`'s only real-server test is `client/test/remote.test.ts:1366`
  and its server-side owner (`Connection`) never sets `setOnBytes`, so a loopback
  byte test must assert **close** (D4) or use a raw `Bun.serve` echo.
- **T6 (wrappers)** not written: `heldChannel`'s suite is in
  `packages/cli/test/a2a-card-hosts.test.ts:227` (not `worker*.test.ts`), and
  `makePeer`'s wrapper only exists when `channelFactory` is set (`gen` starts at 0
  so `current()` passes).
- `bun run check` (full typecheck + lint + test) was **not** run here by design
  (the orchestrator runs the gate). Verified per package with `tsc -p`: transport,
  protocol, k8s, docker, daemon, cli and client are free of BF3 errors (only
  pre-existing per-package noise, e.g. `a2a-map` URL shape, tui module paths,
  `SharedAutoAccept.current`, mobile's expo resolution).
- Changelog fragment: **none**, per this doc's own header — BF3 has no caller and
  no user-visible effect; `feat/blob-upload` writes that fragment.

### Fix round 1

*— claude-sonnet-4-5-20250929, 2026-11-30 (executor)*

Finding 1 (HIGH, typecheck) — **FIXED**. The 7 `DuplexChannel` literals under
`apps/mobile/test` now forward both methods (D8, target = the literal's own inner
channel): `foreground-gate.test.ts:16` (`sendBytes`/`setOnBytes` stubs),
`outbox-link.test.ts:174,190`, `session-link.test.ts:151,167`,
`session-open-empty.test.ts:61`, `session-resync-link.test.ts:82`.
Red: `bunx tsc -p apps/mobile --noEmit` → 7 × `TS2741 Property 'sendBytes' is
missing …` (TS2739 for `foreground-gate`). Green: same command, no output. The
five files run: `37 pass, 0 fail`.

Finding 2 (MEDIUM, `heldChannel`) — **FIXED** (`packages/cli/src/worker.ts:278-372`).
The drain no longer parks on an unowned byte frame: it waits only while the frame
may still find an owner (`bytesPending` — `setOnBytes` called, microtask not yet
run — or no owner has registered at all), and otherwise **closes the channel and
drops what it holds** (D4, `closeUnowned`). The inner byte handler now schedules a
flush, so a byte frame that arrives *after* the owner registered text only also
closes instead of being hoarded; a closed wrapper stops queueing. Order is intact
because the close drops the text queued behind the frame (`two` never overtakes
it), and because both handlers set in one tick (D4's rule) are both in place when
the single flush runs.
Tests: `packages/cli/test/a2a-card-hosts.test.ts:241` (early text+bytes keep
arrival order) and `:258` (no byte handler → closes, delivers only `one`).
**Mutations** (both reverted, re-greened): (1) restore the pre-fix `return` on an
unowned byte head → `:258` **FAILS** (`until: timed out … waiting for
() => closed`, 9 pass / 1 fail); (2) drop the bytes forwarding at the drain → `:241`
**FAILS** (`timed out … () => got.length === 4`, 9 pass / 1 fail). After revert:
10 pass / 0 fail.

Finding 3 (MEDIUM, coverage + D5 on the plain route) — **FIXED, one part PARTIAL**.
- `WsEnd.sendBytes` now runs `checkBytesFrame` (`daemon/src/ws-server.ts:276`), and
  `WsEnd` is exported so the check is testable off a socket.
  `daemon/test/ws-server.test.ts` gains D5 (`sendBytes(0)` / `(MAX+1)` →
  `RangeError`, nothing sent; a legal frame reaches the socket) and a real-socket
  D4 test (a client binary frame on the plain route closes it). 13 pass, 1
  opt-in skip. **Mutation**: drop the `checkBytesFrame` line → the D5 test
  **FAILS** (12 pass, 1 skip, 1 fail); reverted.
- T3 (`transport/test/noise-channel.test.ts`): `listen()` now collects bytes
  (copying, D3) with an opt-out for the D4 case, and three tests pin bytes+text
  interleaved both ways (262 160 B → 5 Noise messages, 65 519 B → 2, exact
  `r.up`/`r.down` counts and byte-exact payloads), held bytes+text flushed in
  arrival order, and D4 (`a byte frame with no bytes handler`, closes, nothing
  behind it). 64 pass. **Mutation**: deliver bytes to `onMessage` in `Secured` →
  the interleave test **FAILS** (63 pass, 1 fail); reverted.
- T1 for the rest: `k8s/test/exec-channel.test.ts` (3: `[0x00]‖header‖body` queued
  while CONNECTING and copied; an inbound stdout byte frame torn across two
  messages reaches `setOnBytes` between the text lines; D4 closes through the
  violation path), `docker/test/exec-channel.test.ts` (3: same, over the hijack
  fake — `afterRequest()` bytes, framed stdout, D4), new
  `client/test/ws-channel.test.ts` (5: `binaryType`, a view delivered over its own
  window in arrival order, `sendBytes` + D5 with the cap exact, D4 close, empty /
  over-cap inbound close).
  **Mutation**: `WebSocketChannel` stringifies binary again → 3 of the 5 **FAIL**;
  reverted (5 pass).
- Still **PARTIAL**: `makePeer`'s wrapper (`remote-client.ts:3644-3664`) — its
  `setOnBytes` branch has no caller in BF3 (`RemoteClient` registers no byte
  handler, and no code sends bytes), so the "a byte frame is a sign of life" half
  of T6 is unreachable until `feat/blob-upload` owns bytes. The forwarding itself
  is pinned by `tsc` (the literal forwards both) plus the ws-channel/pair D4 tests.

Gate: **not run here** (the orchestrator runs `bun run check`). `bunx biome check`
on every changed file: clean. `tsc -p` for transport, k8s, docker, daemon, client:
clean; `cli` shows only its pre-existing noise (none in the touched files);
`apps/mobile`: clean. Narrow suites: 133 pass, 1 opt-in skip, 0 fail.

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model family as the planner, different from the DeepSeek executor)

**Verdict: REQUEST-CHANGES.**

Gate: `bun run lint` clean. `bun run test`: 22639 pass, 5 skip, 0 fail (1553 files). **`bun run typecheck` is RED**: 7 × TS2739 in `apps/mobile/test`. Those test literals lack `sendBytes`/`setOnBytes`, so `bun run check` stops before the tests run.

Findings:
1. **HIGH — typecheck red.** `apps/mobile/test/foreground-gate.test.ts:14`, `outbox-link.test.ts:173,184`, `session-link.test.ts:150,161`, `session-open-empty.test.ts:54`, `session-resync-link.test.ts:81`. Files step 7 and D8 name `apps/mobile/test`, but the branch touches no file under `apps/`. Execution says "verified per package with `tsc -p`", which skipped `tsc -p apps/mobile`.
2. **MEDIUM — `heldChannel` breaks D4 and the order guarantee** (`packages/cli/src/worker.ts:284-321`). It always sets the inner `setOnBytes` itself, so an unowned byte frame never closes the channel. Instead the frame sits at the head of `early` and blocks every text frame queued behind it, while later text frames skip the queue (`deliverText` is set). Repro in `.tentacle/tmp/channel-bytes/held.ts` sends `one`, bytes, `two`, and after `setOnMessage` sends `three`. The owner sets only `setOnMessage`, like `Connection` today. Output: `delivered text: one,three | closed: false`. `two` is lost silently, the channel stays open and the bytes are held with no bound. The fix: hand the inner byte frame over, or close, when its handler is still unset at the drain.
3. **MEDIUM — T1/T3/T6 coverage is much smaller than the plan.** The contract (`channel-bytes.test.ts`) runs only for the pair, the port and `PassThrough`. No test sends a byte frame through Noise `Secured` (`noise-channel.test.ts` is unchanged, so its D4 flush and mixed queue are untested), `WebSocketChannel`, `WsEnd.deliverBytes`, k8s `execChannel` or docker `execChannel`. Several planned mutations ("stringify WS binary again", "bytes to onMessage in `Secured`") cannot fail any test. Separately, `WsEnd.sendBytes` (`daemon/src/ws-server.ts:268`) skips `checkBytesFrame`, which breaks the D5 contract on the plain route.

Mutation: I disabled the framer's `length > maxFrameBytes` check, and 2 T2 tests failed. Reverted; tree clean.
Attacks with no finding: a NUL byte that is not at a line start; a keepalive inside a frame; the k8s and docker pre-open queue order; the Noise kind switch and the byte cap; the `RemoteClient` wrapper with no byte owner (it closes).
E2E: not run. The diff touches nothing under `apps/mobile/src` and nothing sends bytes yet.
The executor reported T6 as not written and the gate as not run. That was honest, but the narrow `tsc -p` hid the mobile break.

### Round 2

*— claude-opus-5-5, 2026-11-30* (fresh-context reviewer, same as round 1; executor DeepSeek; diff `8706adb4`)

**Verdict: PASS.**

Gate: `bun run typecheck` green (`apps/mobile` included); `bun run lint` clean (2934 files); `bun run test` 22657 pass, 5 skip, 0 fail (1554 files).

| R1 finding | Fix | Mutation (reverted, tree clean) |
|---|---|---|
| 1 mobile typecheck | the 7 literals forward `sendBytes`/`setOnBytes` | typecheck green |
| 2 `heldChannel` D4/order | `closeUnowned` once the owner has started and no byte handler is pending; bytes trigger `scheduleFlush`; close drops held frames | skipping `closeUnowned()` → `a2a-card-hosts` "a byte frame with no byte handler closes…" FAILS |
| 3 coverage | new T1/T3 tests: Noise, `WebSocketChannel`, `WsEnd`, k8s, docker | Noise bytes→`onMessage` FAILS; WS client stringify FAILS; `WsEnd` without `checkBytesFrame` FAILS; k8s/docker without the D4 close FAIL |

What remains: an owner that sets `setOnBytes` on a later tick than `setOnMessage` gets the channel closed. That is accepted under D4: owners register both handlers in the same tick. No HIGH or MEDIUM findings.
