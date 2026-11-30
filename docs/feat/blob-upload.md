# feat/blob-upload — image/PDF uploads as byte frames, `attachment/put` removed (BF4)

> **Status:** implementation (APPROVED — orchestrator, owner-delegated)
> **Branch:** `feat/blob-upload`
> **Size:** M · **Blast:** load-bearing · **Suited:** Opus plan, strong exec (Sonnet), mandatory fresh-context Opus review
> **Changelog:** `changelog.d/blob-upload.changed.md`

## Context

*— claude-opus-5-5, 2026-11-30*

Slice **BF4** of `docs/eval/binary-frames.md` (§Slices row, `:626`). Owner
verdict 2026-11-20 (`:671`): **Q4 — replace `attachment/put`'s base64 with
byte frames, a `protocol.d/` note, clean break** (the app is unpublished, no
compat shim). BF3 (`feat/channel-bytes`, merged `2f2a180c`) gave every
`DuplexChannel` `sendBytes`/`setOnBytes`, the blob frame codec
(`protocol/src/blob.ts`) and the pure receiver table `BlobMux`
(`transport/src/blob-mux.ts`) — with **no caller**. BF2 (merged `4ff17b7f`)
carries Noise messages as WS binary frames to/from the phone.

Today every upload chunk is a JSON-RPC text request carrying 256 KiB as
base64 (`protocol/src/attachment-upload.ts:41-52`), encoded by the client
(`client/src/remote-client.ts:3033-3038`, `encodeBase64`) and decoded by the
daemon (`daemon/src/attachment-store.ts:290`). Wire cost 1.334×; eval C3
measured a 2 MB photo on a 5 Mbit/s phone uplink at 5.7 s → 3.2 s and 15 MiB
at 44.8 s → 25.2 s with byte frames.

Delivers: images and PDFs (`document-input.ts` uses the same `upload`) at
**1.0×** on `connect` (WS plain route), the in-process worker (MessagePort,
transferable) and the phone (Noise `0x03/0x04` inside BF2's binary carrier).
One upload path for all three — `RemoteClient.upload`, which the phone also
uses (`apps/mobile/src/outbox-driver.ts:287` → `RemoteSession` →
`RemoteClient`).

Constraints (task brief): ships **after** the 1/12 launch with TestFlight
build 4 + v0.11. No relay deploy (bytes ride inside Noise messages ≤ 65 535 B,
BF3 P4 — the relay's 96 KiB cap and forwarding are untouched), no app build,
no `~/bin` rebuild in this task.

**Repro** (2026-11-30, worktree `feat/blob-upload` @ `2f2a180c`;
`.tentacle/tmp/blob-upload/repro.ts`):

```ts
import { ATTACHMENT_CHUNK_BYTES, encodeBlobChunk, Method, RequestSchemas }
  from "../../worktrees/blob-upload/packages/protocol/src/index.ts";
const payload = new Uint8Array(ATTACHMENT_CHUNK_BYTES).map((_, i) => (i * 31) & 0xff);
const text = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "attachment/put", params: {
  sessionId: "s_0123456789abcdef", id: "a".repeat(64), size: 2_000_000, offset: 0,
  data: Buffer.from(payload).toString("base64") } });
const methods = Object.values(Method) as string[];
console.log("attachment/put is a method:", methods.includes("attachment/put"), "| in RequestSchemas:", "attachment/put" in RequestSchemas);
console.log("blob/open is a method:", methods.includes("blob/open"));
const t = Buffer.byteLength(text);
console.log(`today: one 256 KiB chunk = ${t} B text frame (${(t / payload.length).toFixed(3)}x)`);
const frame = encodeBlobChunk({ stream: 1, offset: 0, payload });
console.log(`blob frame (BF3 codec, no caller yet): ${frame.length} B (${(frame.length / payload.length).toFixed(5)}x)`);
```

```
attachment/put is a method: true | in RequestSchemas: true
blob/open is a method: false
today: one 256 KiB chunk = 349730 B text frame (1.334x)
blob frame (BF3 codec, no caller yet): 262160 B (1.00006x)
```

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

> **The daemon's attachment store stays the single truth and can be fed
> synchronously from `setOnBytes`, with no await added anywhere in `RpcPeer`
> dispatch.**

Proof:

- `AttachmentStore.put` is synchronous from the offset check to the append
  (`attachment-store.ts:222-226`); rules 5–9 (`:285-316`) copy the payload into
  the store's own buffer (`partial.buf.set`, `:310`) and hash it (`:311`)
  before returning. So BF3's D3 contract ("a delivered view is valid only
  during the handler", `docs/feat/channel-bytes.md:250-252`) is met with no
  extra copy, once `put` takes a `Uint8Array` instead of base64.
- The only async ack is the durable last chunk on `serve` (`:323-330`,
  `land`), returned as a promise after the synchronous prefix — today's
  `connection.ts:607-617` already relies on exactly this.
- The `blob/open` handler runs synchronously up to the `switch`: `RpcPeer`
  dispatches with `void this.handleRequest` (`transport/src/peer.ts:325`),
  which runs synchronously until `await handler(...)` (`:335-355`), and
  `Connection.onRequest` has no await before its `switch`
  (`daemon/src/connection.ts:400-424`). So the mux stream exists before the
  next inbound frame is processed. The client cannot send a chunk earlier in
  any case: it learns the stream id from the response.

### Preconditions

- P1 — every production channel carries ordered text + bytes, sender copies
  and the receiver caps at `MAX_BYTES_FRAME` (BF3, `channel-bytes.md:132-203`,
  Review round 2 PASS `:562-576`). Covered: the worker port, the WS plain
  route, WS client, Noise `Secured`, byte streams.
- P2 — an inbound byte frame with no byte handler closes the channel (BF3 D4,
  `channel-bytes.md:253-256`). Owners register both handlers in the same tick.
  The client wrapper forwards `setOnBytes` (`client/src/remote-client.ts:3658-3663`),
  and no one sets it client-side in BF4, so a daemon (or pod) byte frame to
  the laptop still closes the link.
- P3 — `BlobMux` (`transport/src/blob-mux.ts:43-105`): the receiver
  allocates ids, never reused; ≤ 4 open (`:16`); `0 < size ≤ cap`; `accept`
  never throws; `gap`/`past-size`/`unknown-stream`/decode reasons are
  violations; a retired id is `late` (`:65-69`). Today `open` always starts at
  `have = 0` (`:55`).
- P4 — `UploadWindow` is pure and holds the laptop's trust checks
  (`client/src/upload-window.ts:150-168, 188-223`): `have` out of range, early
  `complete` and the `UPLOAD_MAX_SENT_FACTOR` send cap (`:26, 99, 134-139`)
  all throw `UploadProtocolError`.
- P5 — store semantics the client relies on: a probe reserves the declared size up
  front (`attachment-store.ts:249-267`); `have` is resumable and keyed by
  sha256 per session, across connections (`hosted-session.ts:983`, one store
  per session, built at `session-host.ts:1945` with a disk for `serve`); a
  duplicate or gap acks the current `have` and writes nothing (`:296-308`).
- P6 — refusals are `RpcError(DomainErrorCode.AttachmentRefused = -32016,
  msg, {reason})` (`attachment-store.ts:171-172`, `protocol/src/jsonrpc.ts:57`).
  The TUI branches on that code (`tui/src/attach-draft.ts:484`), so a refusal
  must keep reaching the caller as that same `RpcError`.
- P7 — a mixed-version pair fails `initialize` (`daemon/src/connection.ts:940-955`,
  `client/src/remote-client.ts:3758`, cited by BF3 P5). So the `protocol.d/`
  note gates every peer before any blob frame. `PROTOCOL_VERSION` is 31 at
  `protocol/src/version.ts:113`. It is never edited on the branch.
- P8 — `ATTACHMENT_CHUNK_B64_MAX` is still used by `artifact/read`
  (`protocol/src/artifact.ts:33, 156`) until BF5. It stays.
- P9 — notifications: registered in `Notification` + a params schema
  (`protocol/src/methods.ts:356-374, 534-535`); an unknown one no-ops at the
  receiver (`peer.ts:390`). The daemon routes its inbound ones synchronously
  in `Connection.onNotification` (`connection.ts:1406-1425`).

### Design

**Wire (protocol, the shared truth; `attachment-upload.ts`).** Replaces
`attachment/put`:

| Frame | Direction | Shape |
|---|---|---|
| `blob/open` (request) | client → daemon | params `{sessionId, id: sha256 hex (ATTACHMENT_ID_RE), size: int 1..MAX_IMAGE_BYTES}` → result `{have: int ≥ 0, complete: bool, stream?: int ≥ 1}` — `stream` present **iff** `!complete` |
| byte frame | client → daemon | `encodeBlobChunk({stream, offset, payload ≤ 256 KiB})` (BF3 codec) |
| `blob/have` (notification) | daemon → client | `{stream, offset, have, complete, error?: {code: int, message: string ≤ 1024, reason?: string ≤ 64}}` — one per stored chunk; `offset` names the frame it answers |
| `blob/close` (notification) | client → daemon | `{stream}` — idempotent; unknown/retired id → ignored |

All are strip schemas (no `.strict()`). `blob/open` is today's probe: same
store call, same refusals as an RPC error (`store_full`, `too_large`,
`bad_chunk`, + `busy` when the mux is full), same dedupe (`complete: true`, no
stream). Reasons stay a TS union (`AttachmentRefusedReason` + `"busy"`).

**Daemon — `BlobIntake` (new pure module `packages/daemon/src/blob-intake.ts`).**
Holds one `BlobMux` plus `stream → {sessionId, id, size}`. It is injected
with `store(sessionId)`, which throws like `lookup`; `notify(have)`; and
`violation(reason)`. No I/O of its own:

- `open(params)`: `store.put({id, size, offset: 0})` (the probe, no bytes).
  If `complete` → `{have, complete}`. Else `mux.open(size, MAX_IMAGE_BYTES,
  have)` → `{have, complete:false, stream}`, or `"too-many"` → refuse `busy`.
- `accept(frame)` — synchronous, called from `channel.setOnBytes`:
  - `chunk` → re-resolve the session store (it must still be open on this
    connection) → `put({id, size, offset, bytes: payload})` → `notify` the
    ack (sync), or `void promise.then(notify, notifyError)` for the durable
    last chunk (never awaited).
  - A thrown `RpcError` (refusal, or the session gone) → `notify {error}` +
    `mux.close(stream)`.
  - `late` → drop (counted by the mux).
  - `duplicate` or any `violation` → `violation(reason)`: the Connection
    closes the channel (BF3 F14 / eval F4). An honest BF4 sender never resends
    on a stream (D1), so a duplicate is a broken client.
- `close(stream)`, `closeSession(sessionId)` (on `session/detach`/`close` —
  `Connection.release`, `connection.ts:324`) and `closeAll()` (in
  `Connection.close`, `connection.ts:303-321`).

`Connection`'s constructor calls `channel.setOnBytes(b => intake.accept(b))`
in the same tick as `new RpcPeer` (`connection.ts:287`). The `blob/close`
route goes in `onNotification`, before the device-only gate
(`connection.ts:1415-1417`), because uploads are not device-only. A pairing
connection never reaches `blob/open` (`connection.ts:418-423`), so it can
never own a stream; its byte frames are `unknown-stream` → close.

**Store.** `PutChunk.data: string` → `bytes?: Uint8Array` (absent = probe).
Rules 1–9 are unchanged. `Buffer.from(…, "base64")` is removed
(`attachment-store.ts:290`). Durable landing, budgets and the on-disk layout
are unchanged.

**Client (`RemoteClient.upload`, the one path for TUI, worker, `connect` and
phone).**

- `makePeer` keeps the generation's raw channel (`remote-client.ts:3644-3665`)
  for `sendBytes`. Its `onNotification` routes `blob/have` (current generation
  only) to the upload that owns `stream`. An unknown stream is ignored.
- `upload` loop:
  - acquire a stream slot (`StreamSlots`, ≤ `MAX_OPEN_STREAMS` per
    generation, waiters FIFO);
  - `blob/open` → `window.probe(have, complete)`. A missing `stream` with
    `!complete` → `UploadProtocolError`.
  - Pump: `window.next()` → `sendBytes(encodeBlobChunk(...))`.
  - Each `blob/have` → `window.ack(offset, {have, complete})`. With `error`
    → reject with `new RpcError(code, message, reason ? {reason} : undefined)`
    (P6 unchanged for callers).
  - Done or failed → `blob/close` + release the slot.
- Drop/reconnect: unchanged outer loop (`:2743-2776`). A new generation means
  a new mux; `blob/open` reads `have` back.
- `UploadWindow.ack` gains a return value, `"in-order" | "resync"`. It is
  `"resync"` when `!complete && have !== sentOffset + length`, i.e. the store
  did not take this chunk where the stream expected it (another writer of the
  same blob, P5).
  - On `"resync"` the client closes this stream and re-opens
    (`blob/open` → `window.rewind(have)`). Late frames of the old stream are
    dropped daemon-side.
  - So a stream is never rewound and the mux's strict `gap` rule holds for
    honest clients.
  - The trust checks and the send cap are unchanged. The re-opens are bounded
    by the same `sentCap`.

**Removed:** `Method.AttachmentPut` and its schemas (`methods.ts:296,
492-494`), `AttachmentPutParams/Result` (`attachment-upload.ts:41-60`), the
`case` at `connection.ts:614-617`, `putChunk` and the base64 encode
(`remote-client.ts:3033-3060`). Also the `AttachmentsUnsupportedError`
mapping of `MethodNotFound` (`:2760-2762`): an old daemon now fails
`initialize` (P7). The class itself is removed too: outside tests it appears
only in `remote-client.ts` (`rg -l AttachmentsUnsupportedError packages apps
-g '!**/test/**'`, 2026-11-30). No compat path (owner Q2/Q4).

#### Orchestrator decisions

(Owner delegated the details; each is the recommended option.)

- **D1 — the store is the offset truth; a stream never rewinds.** On an
  out-of-order ack the client re-opens a stream instead. Alternatives
  rejected:
  - (a) a `BlobMux.resync` with an ack-on-`gap` policy: it weakens BF3's
    strict rule for every receiver, BF5 included.
  - (b) a per-blob writer lease across connections: new cross-connection
    state, and a stale lease after a drop.
- **D2 — `BlobMux.open(size, cap, have = 0)`** (additive, `0 ≤ have < size`,
  else `refused: "size"`). Needed because a resumed stream starts at the
  store's `have`.
- **D3 — `blob/have` carries `offset`.** It maps 1:1 onto today's
  `window.ack(sentOffset, …)` (`upload-window.ts:150`), with no FIFO
  inference.
- **D4 — errors ride `blob/have.error` as the `RpcError` triple.** Callers
  (TUI `attach-draft.ts:484`, mobile outbox) see the same object as today:
  no UI change.
- **D5 — no `purpose` field.** Upload has one purpose. BF5 uses its own
  `blob/read`. A field added later is optional, so it is additive.
- **D6 — client `StreamSlots` (≤ 4 per generation).** It lives in
  `upload-window.ts` (pure, the same concern), so the daemon's `busy` is
  never hit by a correct client.
- **D7 — a chunk-level violation closes the channel** (eval F4, BF3 F14). The
  client reconnects and resumes from `have`. Per-stream errors (refusals) do
  not close the channel.
- **D8 — `blob/close` and `blob/have` are notifications.** Fire-and-forget
  on an ordered channel, like `preview/*` (`methods.ts:371-373`).
- **D9 — schemas live in `attachment-upload.ts`** (it already imports
  `SessionIdSchema` without a cycle, `:11-13, 24`). `blob.ts` stays
  schema-free (BF3 P6).

None weakens an AGENTS §7 trust rule (red team below). **APPROVED.**

**§7 red team.**

- *Persistence (attachment store).*
  - The on-disk format, `land`, budgets and the session log are untouched.
    The store's API changes only base64 → bytes.
  - Durability ordering is kept: the `complete` ack is sent only after
    `land` resolves (`attachment-store.ts:327-330`).
  - Pods and the worker still get a memory-only store; only `startDaemon`'s
    host passes `disk` (`session-host.ts:1945`).
  - No log entry is added, so no `critical` type is added either.
- *Pod not trusted.*
  - BF4 adds no pod → laptop effect. The laptop's new inbound surface is the
    `blob/open` result and `blob/have`: both schema-bounded, both through
    `UploadWindow`'s unchanged checks and send cap (P4). A `blob/have` for a
    stream the laptop does not run is ignored.
  - A daemon byte frame to the laptop still closes the link (P2).
  - Uploading to a pod is still governed by the existing `images.input`
    capability; this is not widened. A pod session is `client` today
    (eval C2, `protocol/src/session.ts:301-315`).
- *Don't serialize the peer.* `accept` is synchronous; the durable ack is a
  detached `.then`; no lock is added, and `peer.ts` is not touched.
- *One session path.* No new runtime: the same `RemoteClient.upload` runs on
  every carrier.
- *Protocol.* Both ends are wired, and a `protocol.d/blob-upload.md` note
  goes in. `PROTOCOL_VERSION` is not edited. `protocol.json` is regenerated
  with `bun run schema:export` on the branch (the json-schema drift test),
  and again by `protocol:bump` at merge.

### Files

In dependency order:

1. `packages/protocol/src/attachment-upload.ts` (remove the put schemas; add
   `BlobOpenParams/ResultSchema`, `BlobHaveParamsSchema`,
   `BlobCloseParamsSchema`; `"busy"` reason), `methods.ts` (`Method.BlobOpen`;
   `Notification.BlobHave`/`BlobClose` + the schema map), `jsonrpc.ts:52`
   (doc comment), `index.ts`; `packages/protocol/schema/protocol.json`
   (`bun run schema:export`); **`protocol.d/blob-upload.md`** (new).
2. `packages/transport/src/blob-mux.ts` (D2).
3. `packages/daemon/src/attachment-store.ts` (`PutChunk.bytes`),
   `blob-intake.ts` (new), `connection.ts` (wire `setOnBytes`, `blob/open`
   case, `blob/close` route, release/close hooks; remove the put case).
4. `packages/client/src/upload-window.ts` (`ack` return, `StreamSlots`),
   `remote-client.ts` (raw channel per generation, `blob/have` routing, the
   `upload`/`pump` rewrite; remove `putChunk`/base64), comments in
   `remote-session.ts:945, 1021`, `image-input.ts`, `document-input.ts`.
5. Comment-only: `transport/src/index.ts:15`, `daemon/src/hosted-session.ts:983`,
   `session-host.ts:125, 329`, `prompt-documents.ts:134`,
   `protocol/src/content.ts:44, 65`, `session.ts:301, 315`, `tui/src/attach-files.ts:78`,
   `apps/mobile/src/{outbox,thumbnails,compose-chips,attach-sheet,pdf-input}.ts`
   (comments only — **no app logic change**).
6. Tests (below), plus migrating the 17 test files that name `attachment/put`
   (`rg -l "attachment/put|AttachmentPut" packages/*/test apps/mobile/test apps/mobile/e2e`).
7. **`changelog.d/blob-upload.changed.md`**: one bullet. Uploads of images
   and PDFs are about 25 % smaller on the wire (no base64), on `connect`, the
   worker and the phone. Needs app build 4 with daemon v0.11 (a mismatched
   pair refuses to connect with "update").

Not touched: `peer.ts`, `apps/relay`, `relay-link.ts`, `noise-*`,
`PROTOCOL_VERSION`, `E2E_CHANNEL_VERSION`, `artifact/read` (BF5), any
on-disk format.

### Failure modes

| # | Failure | How it converges |
|---|---|---|
| F1 | Version skew (build-3 app ↔ v0.11 daemon, or the reverse) | `initialize` → `VersionMismatch` (P7), the existing "update" message. Never a mid-upload error. Accepted: it ships with build 4 + v0.11. |
| F2 | Link drops mid-upload | The mux dies with the connection (`closeAll`). The outer loop waits for the next generation (`remote-client.ts:2743-2776`), then `blob/open` → store `have` (the partial is kept per session, P5) → `rewind`. Total bytes bounded by `sentCap`. |
| F3 | Two writers of the same blob (two clients on one session, or the same image twice) | The store acks its own `have`; the out-of-order ack → `"resync"` → close + re-open from the store's `have` (D1). No gap violation, no channel close. T3 pins it. |
| F4 | Refusal mid-stream (`hash_mismatch`, `store_failed` from `land`, `bad_chunk`) | `blob/have.error` → the upload rejects with the same `RpcError` (P6). The stream is closed daemon-side; its in-flight frames are `late`. A `hash_mismatch` drops the partial (`attachment-store.ts:319-321`), as today. |
| F5 | Session detached or closed while a stream is open | Each chunk re-resolves the session. The thrown `RpcError` → `error` + stream closed; `closeSession` on release. No write to a store the connection has left. |
| F6 | Broken or hostile client: forged stream, gap, past-size, resend, malformed header, > 4 opens | Bytes: violation → channel closed (D7), before any store write. Opens: refused `busy`/`size`. Memory stays bounded by the reservation (P5) and `MAX_BYTES_FRAME` (P1). |
| F7 | Hostile daemon or pod: lying `have`/`complete`, `stream` missing, acks for streams it never gave, byte frames to the laptop | `UploadWindow` checks → `UploadProtocolError`; a missing stream → `UploadProtocolError`; unknown stream → ignored; bytes → link closed (P2). Send bounded by `sentCap`. |
| F8 | Durable land is slow (`serve` disk) | The last ack comes when the file is durable (unchanged). The client's window waits; other RPC keeps flowing (no await in dispatch). |
| F9 | A `blob/have` for a closed stream arrives after the client re-opened | The client routes by stream id, so the old id has no owner and the frame is ignored. |
| F10 | Empty input / size bounds | `size` 0 or > 15 MiB → refused at `upload()` (`remote-client.ts:2715-2720`) and by the schema. A zero-payload frame → codec `empty` → violation. |
| F11 | The worker's MessagePort transfer | BF3 copies before transfer, so the caller's `bytes` stay intact for a resend (`channel-bytes.md:161-165`). T7 pins a resend after reconnect on the worker. |
| F12 | Interleaving with a streaming turn / `resolve_permission` | Byte frames bypass `RpcPeer`. Head-of-line delay is at most W=2 × 256 KiB on the wire. T6 pins it. |

### Tests

Red first: write T1 and T3 against today's code. T1 is red on its assertion
(text frames > 300 KB are sent, no byte frame). T3 goes red on the `"resync"`
assertion once T1 is green and before the resync branch exists. Iterate per
file (§4); full `bun run check` before done.

- **T1 — bytes as bytes** (`client/test/upload.test.ts`, migrated): a 1 MiB + 1 B
  upload over `createChannelPair` to a real `Connection`/`SessionHost`.
  - Spy channel: every text frame < 4 KiB; byte frames total
    `size + 16 × chunks`.
  - The store holds the same bytes (sha256).
  - Port the existing cases: window ≤ 2 in flight, re-attach → open only,
    `onProgress`.
- **T2 — `BlobIntake`** (`daemon/test/blob-intake.test.ts`, fakes for
  store/notify):
  - violations (forged id, gap, past-size, duplicate, bad header) → exactly
    one `violation`, nothing stored;
  - `late` → no notify;
  - a refusal → `error` + stream closed;
  - durable last chunk → the ack only after a fake `land` resolves;
  - session gone → `error`;
  - `closeSession`/`closeAll` retire streams;
  - the 5th open → `busy`.
- **T3 — two writers** (`daemon/test/blob-upload.test.ts`): two connections
  on one session upload the same blob at once. Both resolve; neither channel
  closes; the store holds it once. Mutation: make `ack` never return
  `"resync"` → a gap violation closes a channel → fails.
- **T4 — hostile daemon** (`upload.test.ts`, ported "refusals and hostile
  daemons" `:393-417`): a lying `have`/early `complete` → `UploadProtocolError`
  in bounded bytes; `stream` missing → error; `blob/have` for an unknown
  stream ignored; a daemon byte frame → link closed.
- **T5 — `StreamSlots` + `UploadWindow.ack`** (`upload-window.test.ts`): 6
  concurrent uploads never hold > 4 streams; `ack` returns `"resync"` exactly
  when `have ≠ sentOffset + length && !complete`.
- **T6 — don't serialize the peer** (`daemon/test/blob-upload.test.ts`, eval
  T-H1, 4 MiB):
  - Over a pair with a paced fake link, `session/enqueue` and
    `session/resolve_permission` issued mid-upload complete within one chunk
    time (poll with `untilAsync`, never a sleep).
  - Mutation: await the store ack inside `accept` → fails.
- **T7 — every carrier**: the same upload, byte frames asserted, over the
  worker (`cli/test/local-runtime.test.ts`, migrated, incl. reconnect resume),
  the WS plain route (`startWsServer` on loopback, as BF3 T1), and Noise
  `Secured` over `createByteCarrierPair` (the phone's path).
- **T8 — protocol** (`protocol/test/attachment-upload.test.ts`, rewritten):
  - the schemas strip unknown fields;
  - `stream` optional; size bounds;
  - `attachment/put` absent from `Method`/`RequestSchemas`;
  - `json-schema.test.ts` green after `schema:export`.
- **T9 — `BlobMux.open` start** (`transport/test/blob-mux.test.ts`): it
  starts at `have`; a frame at `have` is a chunk and one at 0 is a duplicate;
  `have ≥ size` is refused.
- **Mutations (§9):**
  - drop the `setOnBytes` wiring → T1 fails (the channel closes, D4);
  - re-add base64 text → T1 fails;
  - make `open` ignore `have` → T7's resume fails.

**Unverified here:** the real phone and TestFlight build 4. To verify:
simulator e2e with the attach-image flow (`apps/mobile/e2e/run.ts:1533`)
against a v0.11 `serve`, at build 4's QA.

## Execution

*— claude-sonnet-5-5, 2026-11-30*

**Load-bearing check: passes.** The Repro output is identical to Context's.
`put` was synchronous from the offset check to the append, `Connection.onRequest`
has no await before its `switch`, and `RpcPeer` dispatches with
`void this.handleRequest`.

**As built** (dependency order): protocol (`blob/open`, `blob/have`,
`blob/close`, `protocol.json`, `protocol.d/blob-upload.md`) →
`BlobMux.open(size, cap, have)` → `PutChunk.bytes`, `BlobIntake`, `Connection`
→ `UploadWindow.ack` verdict, `StreamSlots`, `BlobStreams`,
`RemoteClient.upload`/`uploadStream`/`pump` → comments, tests, changelog.

**Drift from the Implementation:**

1. `closeSession` is not a silent retire: it sends each stream a `blob/have`
   error (`UnknownSession`). Silently retired, later frames are `late`, so a
   waiting upload would never settle (F5).
2. **T3 as planned cannot go red.** Honest writers of the same bytes only see
   `have` AHEAD, which never rewinds: that case passes without `"resync"`. Added
   the case that needs it: the store holds LESS (partial dropped mid-upload).
   The violation it provokes is `duplicate`, not `gap`.
3. **The planned T6 mutation survives** ("await the store ack inside `accept`"):
   nothing awaits a byte handler, so it serializes nothing. T6 catches a real
   serialization (`onRequest` awaiting the pending landing).
4. Additions in the client: a stream is a watched item for liveness
   (`watchLink`, else a half-open link is never presumed dead once chunks are no
   longer requests); a `blob/have` failing its schema fails its upload
   (`BlobStreams.invalid`, else it hangs); a stream id given to two uploads is
   refused. Routing lives in `BlobStreams` (`upload-window.ts`).
5. Removed `ATTACHMENTS_OLD_DAEMON` with the class (its only user), and the
   test that pinned it. `BlobStreamIdSchema` is exported (the schema export
   refuses a reused anonymous schema) and bounded to u32. One user-facing string
   in `prompt-documents.ts` no longer names the method.
6. Tests: `attachment-put.test.ts` is replaced by `daemon/test/blob-upload.test.ts`
   (helper `support/upload-blob.ts`); T7 is a new `cli/test/blob-carriers.test.ts`,
   not `local-runtime.test.ts`; one more caller migrated
   (`tools/test/image-view.test.ts`). "No session of ours" on a dead link now
   sends 0 requests (was 1).
7. Process: one root `tsc -p .` and broad `biome check` runs, against the task's
   token budget; `bun install --frozen-lockfile` in the worktree (mobile deps).

**Red, then green:**

- T1 against the old client/daemon (old schema re-added temporarily):
  `Expected: < 4096 / Received: 349720` → green.
- T3 "holds LESS" before the resync branch: `UploadLinkLostError` → green.
- T9 before D2: 2 fail (`{"stream": 1}` for `refused: "size"`) → green.
- T2, T5 were written with their new modules (no separate red run).

**Mutations** (each reverted):

| Mutation | Result |
|---|---|
| drop `channel.setOnBytes` wiring | T1 fails |
| also send each chunk as base64 text | T1 fails (`Received: 349585`) |
| `ack` never returns `"resync"` | T3 "holds LESS" + T5 fail |
| await the ack inside `accept` (plan's) | T6 **passes** (drift 3) |
| `onRequest` awaits the pending landing | T6 fails (`"blocked"`) |
| `mux.open` ignores `have` | T7 worker resume fails |

**Gate (narrow):** every touched or covering test file: 1246 pass, 0 fail
(107 files). `biome check` on the touched areas: clean. Full suite and typecheck:
the orchestrator's script (the type errors the root `tsc` showed were fixed and
not re-checked).

**Simulator** (`18-photos`, the phone's first byte-frame send, against this
branch's daemon; app code is comment-only, so a non-regression run, no red leg):

```
18-photos  PASS    73       1
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 73 s)
```

**Unverified:** a real phone / TestFlight build 4. For Review: `blob/have.offset`
is chosen by the daemon and `UploadWindow` does not require it to be in flight
(its checks are unchanged, as planned); sends stay bounded by `sentCap`.

## Review

### Review round 1 — Verdict: APPROVE

*— claude-opus-5-5, 2026-11-30* (fresh context; same family as the planner, a different model from the executor — Sonnet)

**Gate:** `bun run typecheck` clean · `bun run lint` clean (2943 files) · `bun run test` 22739 pass, 14 skip, 0 fail (no skip added by the diff). Simulator `18-photos` (iOS 26, app built from this branch): `GATE PASS — 1 passed, 0 failed (of 1; 79 s)`. No red leg on `main`: app code is comment-only, so this run is a non-regression check of the phone's byte-frame path.

**Mutations (each reverted, tree clean afterwards):**
| Mutation | Result |
|---|---|
| client `onClose` without `streams.fail` | 8 fail (drop/resume, dead link, T7 worker resume, T4 daemon byte frame) |
| `BlobIntake.closeSession` does nothing | 2 fail (`session/detach` ends its streams; intake unit test) |
| `UploadWindow.ack` never returns `"resync"` | T3 "holds LESS" + T5 fail |

**Attacks tried:**
1. *Serialization (§7):* `accept` is synchronous; the durable ack is a `.then` that nothing awaits; `peer.ts` is untouched → holds.
2. *Retry classification:* `streams.fail` runs before `onLinkClosed`, but the rejection settles in a microtask, so `this.up` is already false when `upload`'s catch reads it → a drop retries; a refusal (`gen === this.gen && up`) rejects → holds.
3. *Trust (pod/daemon not trusted):* a daemon byte frame to the laptop still closes the link (T4); `blob/have.error` is bounded by the schema; resync loops are bounded because every re-open sends at least one chunk counted against `sentCap` → holds.
4. *Two writers / store eviction mid-stream:* store rule 3 answers `have: 0` → resync → re-open reserves again → bounded by 3×size → holds.
5. *Release ordering:* `close()` runs `closeAll` before `release`, so `closeSession` notifies nobody on a link that is going away → holds.

**Findings:** none at HIGH or MEDIUM. Low, and present before this change: a hostile daemon can ack `have=size, complete:false` for a non-final chunk, and the upload then resolves "done". The old `put` path had the same gap; the cost is only that the ref fails later on the daemon (Execution flagged it).

**Executor:** the drifts are honest and justified; drift 3 (the plan's T6 mutation could not catch the bug) was a correct finding against the plan.
