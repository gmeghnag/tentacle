# feat/web-attachments — Photos and PDFs from the browser

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegation 2026-12-08)
> **Branch:** `feat/web-attachments`
> **Type:** feat · **Size:** M · **Blast:** load-bearing · **Suited:** opus executes; mandatory fresh-context Review that red-teams the `web` principal's trust boundary (eval D1)
> **Changelog:** `changelog.d/web-attachments.added.md`

## Context

*— claude-opus-5-5, 2026-12-09*

The owner decided on 2026-12-08 (recorded in `docs/eval/web-client.md` «Owner decisions — mockups», bullet **Attachments**) that the web client supports attachments, as a slice of its own right after the chat: photos and files from the browser, over the SAME E2E channel and with the SAME size caps as the phone, and the daemon allows blob upload for a `web` principal. Until then the paperclip is visible but disabled with an inline reason (`apps/web/src/Composer.tsx:44-58`, `apps/web/src/strings.ts:29-30`).

Today a browser cannot upload anything, and the refusal comes from the daemon, not only from the page:

- `blob/open` is not in `WEB_CHAT_METHODS` (`packages/daemon/src/web-allowlist.ts:35-41`), so `assertWebAllowed` throws `Unauthorized` (`web-allowlist.ts:62-66`, called at `packages/daemon/src/connection.ts:530-531`). The test that pins this is `packages/daemon/test/web-allowlist.test.ts:52-69` (`Method.BlobOpen` in the denied list).
- `blob/close` is dropped for a browser: `webNotificationAllowed` admits only `session/cancel` (`web-allowlist.ts:90-101`, gate at `connection.ts:1805-1809`).
- The page's `RemoteClient` has no binary sha-256: `webClientOptions` (`apps/web/src/web-session.ts:100-110`) sets no `sha256Bytes`, and the default is Bun's hasher (`packages/client/src/remote-client.ts:1336`), which does not exist in a browser — `attachImage` would throw before a frame goes out (`remote-client.ts:3215-3220`; the phone hit the same thing, `apps/mobile/src/hash.ts:1-13`).

Security constraints (the browser is the LEAST trusted client, eval D1): a Read-only grant must not upload; caps are enforced by the DAEMON, never only by the page; a blob the browser uploaded is usable only in its grant's session; nothing the browser held survives the tab.

**Repro** (2026-12-09, run from the worktree; script in `.tentacle/tmp/web-attachments/repro.ts`):

```ts
import { Method, Notification } from "@tentacle/protocol";
import {
  assertWebAllowed,
  webNotificationAllowed,
} from "../../worktrees/web-attachments/packages/daemon/src/web-allowlist.ts";

const chat = { kind: "web" as const, grantId: "g1", sessionId: "S", scope: "chat" as const };
try {
  assertWebAllowed(chat, Method.BlobOpen, { sessionId: "S", id: "a".repeat(64), size: 10 });
  console.log("blob/open: allowed");
} catch (e) {
  console.log("blob/open:", (e as Error).message);
}
console.log("blob/close allowed:", webNotificationAllowed(chat, Notification.BlobClose, { stream: 1 }));
```

```
$ bun ../../tmp/web-attachments/repro.ts
blob/open: a web connection may not call blob/open
blob/close allowed: false
```

## Implementation

*— claude-opus-5-5, 2026-12-09*

### Load-bearing assumption

**Every byte a browser can put on the daemon goes through ONE gated door — `blob/open` on its granted session — and lands in that session's own store.** Proven:

1. Byte frames have no route of their own: `channel.setOnBytes` hands every frame to this connection's `BlobIntake` (`connection.ts:396`), which accepts a chunk only on a stream it allocated in `open` (`packages/daemon/src/blob-intake.ts:86-95` — any other frame is a `violation`, and the connection closes, `connection.ts:379-382`; pinned for token clients by `packages/daemon/test/blob-upload.test.ts:176`).
2. Streams are allocated only by `blob/open` (`connection.ts:822-823` → `blob-intake.ts:62-81`), a REQUEST, so it passes `assertWebAllowed` first (`connection.ts:530-531`), which requires `params.sessionId === principal.sessionId` (`web-allowlist.ts:70-76`).
3. The store is the SESSION's: `intake` resolves `this.lookup(sessionId).uploads` (`connection.ts:378`), re-resolved per chunk (`blob-intake.ts:103-110`); each `HostedSession` gets its own `AttachmentStore`, its `serve` disk scoped by session id (`packages/daemon/src/session-host.ts:2145-2146`).
4. A prompt may name only refs its OWN session holds: `this.uploads.holds(ref)` else `AttachmentRefused{not_uploaded}` (`packages/daemon/src/hosted-session.ts:4080-4085`).

So allowing `blob/open` for a Chat-scope `web` principal reaches exactly the granted session's store; a Read-only one still has no stream and therefore no byte path.

### Preconditions

- **Caps are daemon-side today, for every client.** `blob/open`'s params are schema-parsed before the handler (`packages/transport/src/peer.ts:174`): `size ≤ MAX_IMAGE_BYTES` = 15 MiB (`packages/protocol/src/attachment-upload.ts:51-53`, `packages/protocol/src/attachment.ts:37`). The store re-checks it and reserves the declared size up front against the session cap (100 MiB) and the daemon budget (256 MiB) (`packages/daemon/src/attachment-store.ts:44,47,225-253`); a connection's open-stream cap answers `busy` (`blob-intake.ts:70-78`). Five refs per message is a wire schema cap (`attachment.ts:29,74-78`, `packages/protocol/src/session.ts:186`). The prompt re-checks each ref's size against the policy (`hosted-session.ts:4073-4078`). Nothing here depends on the page.
- **The browser's channel already carries byte frames.** The page dials the SAME Noise secure channel as the phone (`apps/web/src/web-session.ts:63-90` → `secureChannelFactory`), which has `sendBytes`/`setOnBytes` (`packages/transport/src/noise-channel.ts:314,351`).
- **The client side exists.** `RemoteSession.attachImage` / `attachDocument` / `imageInput` / `documentsInput` (`packages/client/src/remote-session.ts:1020,1047,1095,1122`) do the hashing, `blob/open`, chunking, resume and `blob/close` (`remote-client.ts:3408`); `RemoteSession.send` takes `attachments` and `documents` (`remote-session.ts:2288-2297`).
- **The phone's attachment logic is already pure and RN-free** — reuse by import, no split needed: `apps/mobile/src/photo-input.ts` (imports only `@tentacle/core`, `:18-26`; `nextPhotoStep` `:149`, long edge `PHOTO_MAX_EDGE = 2048` `:81`, JPEG `0.8` `:84`), `apps/mobile/src/pdf-input.ts` (`@tentacle/core` only, `:19-26`; `nextPdfStep` `:103`), `apps/mobile/src/compose-chips.ts` (`@tentacle/core` + protocol types, `:22-23`), `apps/mobile/src/hash.ts` (`@noble/hashes`, already in the page's graph and admitted by `apps/web/test/forbid-native.test.ts`), `apps/mobile/src/transcript-rows.ts` `imageRowText`/`documentRowText` (`:258,270`). The RN adapter `photo-source.ts` (expo, `:2,20-21`) is NOT imported; the page gets its own browser adapter. The build forbids native imports (`apps/web/build/forbid-native.ts`).
- **The send rule with photos while a turn runs is already decided:** `composerAction` returns `none{why:"photos"}` when `photos > 0` and a turn runs (`apps/mobile/src/composer.ts:90-93`) — steer is text-only on the wire (`EnqueueParamsSchema`, `session.ts:2650-2661`).
- **The page's CSP** is `img-src 'self' data:` (`apps/web/build/harden.ts:26`): no `blob:` thumbnails without a CSP change.

### Orchestrator decisions

The owner delegated the details; each is the recommended option. None weakens an AGENTS §7 rule (the owner decided the `web` upload itself; eval D1's daemon-side gate is kept and tightened by tests).

- **OD1 — daemon gate: `blob/open` in `WEB_CHAT_METHODS`, `blob/close` for Chat scope, nothing else.** `blob/close` carries a connection-scoped stream id (no session id, like `WATCH_ID_METHODS`, `web-allowlist.ts:48`) and is idempotent on an unknown id (`blob-intake.ts:124-127`), so admit it by method + scope. Without it a browser leaks a stream per upload until `busy`. Read scope: neither. No change to byte-frame handling (a Read-only connection has no stream, so any frame is a violation and closes the link — pinned by a test, not new code).
- **OD2 — the phone's caps, no web-specific ones.** 15 MiB per blob, 5 per message, the session and daemon budgets — all already daemon-side (Preconditions). The page checks the same numbers first for UX only.
- **OD3 — kinds: what the phone accepts.** Images PNG/JPEG/GIF/WebP (type sniffed from the BYTES, `sniffImageType`, never the file's MIME or extension) and PDF when `documentsInput()` is `upload`. HEIC: one conversion attempt in the browser (`createImageBitmap` → JPEG); a browser that cannot decode it gets `nextPhotoStep`'s own refusal. Other document types stay out (that question is `eval/mobile-file-attachments`, TODO.md:72).
- **OD4 — downscale: the phone's rule.** `nextPhotoStep`'s `resize` to the 2048 px long edge at JPEG 0.8 and its one over-cap `downscale`, performed with `createImageBitmap` + `OffscreenCanvas.convertToBlob`. No "send original" switch on the web (it would need a stored setting).
- **OD5 — chips show the name only, no thumbnails.** Keeps the CSP as it is and no `URL.createObjectURL`. A chip: icon glyph + name + ✕ (remove). A refused chip reads **`Couldn't attach · <why>`**, `<why>` being the pure step's sentence (or the client error's reason), nothing more (owner rule: no superfluous info).
- **OD6 — upload at pick, like the phone.** A chip goes `uploading → ready | refused` (`compose-chips.ts`). Bytes live only in a JS `Map` keyed by chip, dropped when the chip is ready, removed or sent. Removing an uploading chip aborts its upload (`UploadOptions.signal`).
- **OD7 — sending.** Send takes the ready chips and clears them in the same call (`takeChips`); the turn goes out with `attachments` (image refs) and `documents` (PDF blocks). While any chip is still uploading, Send is disabled (`none{why:"uploading"}`, a web-side wrapper over `composerAction`). While a turn runs, chips wait for the next send (`composerAction`'s `photos` rule; queue stays text-only). A send refused before the daemon's ack gives back the text (today's `restoreAfterFailure`) AND its chips; a `not_uploaded` refusal turns them into refused chips.
- **OD8 — hasher: reuse `apps/mobile/src/hash.ts`** as `sha256Bytes` in `webClientOptions`. `RemoteClient` needs it synchronous (`remote-client.ts:750`), WebCrypto's digest is async, and `@noble/hashes` is already bundled — no new dependency.
- **OD9 — browser inputs:** the paperclip opens a hidden `<input type="file" multiple>`; files dropped on the composer and files pasted into it (`clipboardData.files`) go the same way. A paste with no files keeps the default text paste; `preventDefault` only when files are taken.
- **OD10 — Read-only grant:** the paperclip stays visible, dimmed, with the inline reason `Read-only access — attachments need Chat access` (UI empty-action rule), and the page never calls `attachImage`. The daemon refusal is the security; this is UX.
- **OD11 — user bubbles show what was attached:** `[image: name]` / `[pdf: name]` lines under the text (`imageRowText`, `documentRowText`, the phone's and TUI's wording), so a photo-only message — from the browser or another device — is not an empty bubble. No pixels (no read-back method; `feat/attachment-get`, TODO.md:77).
- **OD12 — nothing persists in the browser:** no `localStorage`, `sessionStorage`, `indexedDB`, Cache API or object URLs for attachments; a source test pins it. Daemon-side the blob lives in the session's store (durable on `serve`, like the phone's) — the trusted daemon's persistence, unchanged.

### Design

**Daemon (one file).** `web-allowlist.ts`: add `Method.BlobOpen` to `WEB_CHAT_METHODS` (it already passes the granted-session check, `:70-76`); in `webNotificationAllowed`, return `true` for `Notification.BlobClose` when `scope === "chat"`. Update the stale comments at `web-allowlist.ts:7-9` and `connection.ts:1805-1806` ("no blob"). No change to `BlobIntake`, the store, the caps or the protocol: no `protocol.d/` note.

**Page.**

- `web-session.ts`: `webClientOptions` adds `sha256Bytes: sha256Hex`. `WebSession` gains `attach(files)`, `removeChip(key)` and `view().chips` + `view().attach` (the paperclip's state: `on` | `off{reason}`, from the grant scope and `imageInput()`/`documentsInput()`). `send(text)` takes the ready chips and calls `session.send(text, signal, {turnId, attachments, documents})`; the own row's `OwnPrompt` carries `attachments` and `documents` labels (`apps/mobile/src/session-feed.ts:173-190`).
- `attach-flow.ts` (new, pure, React-free): one file's journey as a conversation over INJECTED effects — sniff → `nextPhotoStep`/`nextPdfStep` → the effect it names (`convert-to-jpeg`, `resize`, `downscale`) → again; returns `Picked | PickedDocument` exactly as the phone's adapters do. Plus `attachGate(action, chips)` (OD7) and `chipLine(chip)` (`Couldn't attach · <why>` / name).
- `image-effects.ts` (new, thin browser adapter): `createImageBitmap` + `OffscreenCanvas` for the three effects. The only file that touches canvas.
- `Composer.tsx`: enabled paperclip + hidden file input, `onDrop`/`onDragOver`, `onPaste`, the chip row (renders `chipLine`, ✕ calls `removeChip`); the slot button uses `attachGate`.
- `screens/Session.tsx`: passes chips/attach to `Composer`; `UserBubble` renders the image/document lines.
- `strings.ts`: drop the "coming in the next update" strings; add the attach labels and the Read-only reason.

### Files

In dependency order:

1. `packages/daemon/src/web-allowlist.ts` — OD1.
2. `packages/daemon/src/connection.ts` — comment only (`:1805-1806`).
3. `packages/daemon/test/web-allowlist.test.ts` — move `BlobOpen` out of the chat-denied list; read-scope denial; `BlobClose` chat yes / read no.
4. `packages/daemon/test/web-blob.test.ts` (new) — the Connection-level red team (Tests 2–6).
5. `apps/web/src/attach-flow.ts` (new), `apps/web/src/image-effects.ts` (new).
6. `apps/web/src/web-session.ts`, `apps/web/src/Composer.tsx`, `apps/web/src/screens/Session.tsx`, `apps/web/src/strings.ts`, `apps/web/src/styles.css` (chip row).
7. `apps/web/test/support/daemon.ts` — `serveHost` gains an images/documents `store` policy; `webDialer` gains a `scope` parameter.
8. `apps/web/test/attach-flow.test.ts` (new), `apps/web/test/web-attachments.test.ts` (new), `apps/web/test/no-persist.test.ts` (new), `apps/web/test/strings.test.ts` (paperclip assertion at `:104`).
9. `changelog.d/web-attachments.added.md`.

### Failure modes

| Case | How it converges |
|---|---|
| Read-only grant calls `blob/open` (a modified page) | `Unauthorized` at the gate; no stream, no reservation. |
| Read-only grant sends a raw chunk frame | No stream → `violation` → the connection closes; the store is untouched. |
| Chat grant names another session in `blob/open` | `Unauthorized` ("not the granted session"). |
| A ref the browser uploaded, used from another session | That session's store does not hold it → `not_uploaded`. |
| Declared size > 15 MiB, or a chunk past the declared size | Schema `InvalidParams` / intake refusal — daemon-side, whatever the page says. |
| Session or daemon budget full | `store_full` → the chip shows `Couldn't attach · <reason>`. |
| Many opens without bytes (reservation pressure) | Bounded by the per-connection stream cap (`busy`), the session cap and partial-idle eviction — the phone's bounds. Accepted, same as the phone. |
| `blob/open` probe for an id the session already holds | `complete:true` with no bytes. The browser can only name its own session's blobs, whose refs it already sees in the transcript: accepted. |
| Model without vision / documents off | `imageInput()`/`documentsInput()` is `off` → refused chip with the client's own sentence; the daemon refuses the ref anyway (`images_off`). |
| HEIC the browser cannot decode; corrupt image | `nextPhotoStep` refusal (`not-an-image`) → refused chip. |
| Still over cap after the one downscale; GIF over cap | `too-large` refusal (no loop: each step at most once). |
| 6th file | `too-many` refused chip (`addPicks`'s belt); the wire cap is the real one. |
| Link drops mid-upload | The client resumes from the store's `have` within its bounded reconnect; past it `UploadLinkLostError` → refused chip. |
| Chip removed mid-upload | Upload aborted; the partial is idle-evicted daemon-side. |
| Send while a chip uploads | Disabled (`attachGate`); Enter does nothing (`fire` re-checks the action, `Composer.tsx:37`). |
| Send refused before the ack | Text and chips come back; `not_uploaded` marks the chips refused. |
| Grant revoked/expired, or tab closed, mid-upload | The socket closes → `intake.closeAll()` (`connection.ts:407`); the page's memory is gone; daemon partial idle-evicted. |
| Paste/drop with no files | Default behaviour, nothing attached. |
| Older daemon (no web blob allowance) | `blob/open` → `Unauthorized` → refused chip `Couldn't attach · <message>`; no compat shim (pre-public, AGENTS §7). |

### Tests

Red before green: each test below is written and shown FAILING on the current branch before the change (the daemon ones on the gate's `Unauthorized`, the page ones on the disabled paperclip / missing API), then green. Mutation named per test.

1. **`web-allowlist.test.ts`** — chat: `blob/open` on `S` passes, on `S2` refused; read: `blob/open` refused; `webNotificationAllowed`: `blob/close` chat → true, read → false, other notifications unchanged. *Mutation:* add `BlobOpen` to `WEB_READ_METHODS` → red.
2. **`web-blob.test.ts` — Read-only cannot upload (red team):** a real `Connection` with a read-scope `web` principal on a store-policy host: `blob/open` → `Unauthorized`; a forged chunk frame closes the link; the session store's `held` stays 0. *Mutation:* gate on `WEB_CHAT_METHODS` for both scopes → red.
3. **Chat upload lands in the granted session only:** upload a PNG on `S` via `RemoteSession.attachImage` → a token client prompting `S2` with that ref → `AttachmentRefused{not_uploaded}`; prompting `S` with it → accepted. *Mutation:* make `lookup` ignore the session id (one shared store) → red.
4. **Caps daemon-side:** a raw `blob/open` with `size = MAX_IMAGE_BYTES + 1` from the web peer → `InvalidParams` (not reached by the page's own check); a session store with a small `maxBytes` → `store_full`. *Mutation:* skip the store's reserve → red.
5. **`blob/close` from a browser retires the stream:** after close, a frame on that stream is `late` and dropped, the link stays (mirror of `blob-upload.test.ts:190` for the web principal). *Mutation:* revert OD1's notification half → the frame is stored → red.
6. **No serialization:** a web `session/enqueue` is answered while an upload is mid-flight (mirror of `blob-upload.test.ts:330`).
7. **`attach-flow.test.ts`** (pure, fake effects): PNG ready; HEIC → convert called once → refused when the fake returns HEIC again; a 4000×3000 JPEG → `resize` to 2048×1536 once; over-cap → one `downscale` then refusal; PDF bytes → `PickedDocument`; a PNG named `.pdf` is an image (bytes decide); `attachGate` disables while uploading; `chipLine` → `Couldn't attach · <why>`.
8. **`web-attachments.test.ts`** (over the real web `Connection`, `apps/web/test/support/daemon.ts`): attach a PNG and a PDF → `blob/open` in `spy.sent`, chips go ready → send → the daemon's prompt carries one image ref and one document block, the own bubble shows `[image: …]` and `[pdf: …]`; remove a chip before send → not sent; Read-only scope → `view().attach` is `off` with the reason and `spy.sent` has no `blob/open`. Still zero `FORBIDDEN` frames (`web-session.test.ts:18`).
9. **`no-persist.test.ts`:** no `localStorage`, `sessionStorage`, `indexedDB`, `caches.`, `createObjectURL` in `apps/web/src/**` (string scan, like the forbid-native gate). *Mutation:* add a `sessionStorage.setItem` in `web-session.ts` → red.

Gate before done: `bun run check` (typecheck, lint, test) green against the baseline (AGENTS §6); no deploy (the orchestrator redeploys web.tentacle.so after merge).

## Execution

*— claude-opus-5-5, 2026-12-09*

**Load-bearing check re-run first:** the Repro still prints `blob/open: a web connection may not call blob/open` / `blob/close allowed: false`; the cited sites (`connection.ts` intake per session at `:377-386`, `setOnBytes` → intake, `assertWebAllowed` before dispatch, `BlobOpen` → `intake.open`; `hosted-session.ts` `holds` → `not_uploaded`) match. Holds.

**As built, in plan order:**

1. `packages/daemon/src/web-allowlist.ts` — `Method.BlobOpen` in `WEB_CHAT_METHODS`; `webNotificationAllowed` returns true for `Notification.BlobClose` on chat scope only (checked before the cancel branch); header comment updated. `connection.ts` — comment only (`onNotification`). No protocol change: no `protocol.d/` note, `protocol.json` untouched.
2. Tests: `web-allowlist.test.ts` (BlobOpen moved out of the denied list; chat S yes / S2 / no id / read no; `blob/close` chat yes / read no; other notifications dropped) and new `web-blob.test.ts` (Tests 2–6 over a real `Connection` with a `web` principal).
3. Page: new pure `apps/web/src/attach-flow.ts` (`prepareFile` — sniff `isPdf` → `nextPdfStep`, else the `nextPhotoStep` conversation over injected `ImageEffects`; `attachGate`, `slotOf`, `chipCount`, `chipLine`, `chipRef`, `bubbleLines`, `uploadRefusal`), new adapter `image-effects.ts` (`createImageBitmap` + `OffscreenCanvas.convertToBlob`). `web-session.ts`: `sha256Bytes: sha256Hex`; `view().chips` / `view().attach`; `attach(files)`, `removeChip(key)`; `send` takes ready chips (`takeChips`) and sends `attachments` + `documents`, own row carries the refs and `[pdf: …]` labels; a send refused before the ack gives back the text and the chips (refused when `AttachmentRefused{not_uploaded}`); `close()` aborts uploads and drops bytes. `Composer.tsx`: live paperclip + hidden `<input type=file multiple>`, drop, paste (files only; a text paste is untouched), chip row (◌ while uploading, name / `Couldn't attach · <why>`, ✕). `strings.ts`: old "next update" strings removed; `attachLabel`, `attachReadOnly`, `attachUploading`, `removeChip`. `styles.css`: chip row, dimmed paperclip, bubble attachment lines.
4. Test support `apps/web/test/support/daemon.ts`: `serveHost(script, {store})` (image + document `store` policies, fake extractor recording bytes), `webDialer(host, spy, scope)`, `spy.prompts`. New `attach-flow.test.ts`, `web-attachments.test.ts`, `no-persist.test.ts`; `strings.test.ts` updated.
5. `changelog.d/web-attachments.added.md`.

**Drift from Implementation (and why):**

- `apps/web/src/link-driver.ts` (not listed): the page only learns the grant scope there, so `startWebSession` gets `scope: effect.granted.scope`. `StartInput.scope` is optional and absent = Read-only (fail closed).
- `apps/web/src/transcript/Rows.tsx` (not listed): `UserBubble` lives there, not in `Session.tsx`; it takes `lines`.
- `apps/web/test/web-session-dial.test.ts` (not listed): it pins the exact `webClientOptions` keys; OD8 adds `sha256Bytes`, so the pin now lists it and checks the hasher on `"abc"` against the known sha-256.
- Test 3 uploads with `RemoteClient.upload` on a web connection attached via `attachSession` (a web `openSession` sends `create`, which the gate refuses), not `RemoteSession.attachImage`; the page-level `attachImage` path is covered by Test 8.
- Test 4's `store_full` uses the daemon budget (`SessionHost.uploadBytes`): the per-session store cap is not configurable from `SessionHost`. Its `InvalidParams` half is green on base too (the schema parse precedes the gate) — it pins the property, not the change.
- Test 8 also covers: photo-only message (not an empty bubble), removal mid-upload (byte frames held, removal → `blob/close`, no refused chip comes back), `not_uploaded` at send.
- Environment: this worktree had an incomplete install (no `apps/mobile/node_modules`, so every web test importing a mobile module failed to resolve, the existing ones too). Ran `bun install --frozen-lockfile`; no tracked file changed.

**Red before green** (the change reverted in place, then restored):

```
# HEAD web-allowlist.ts, new daemon tests
(fail) Test 3 / Test 4 store_full / Test 5 / Test 6 / blob/open chat / blob/close chat — 12 pass, 6 fail
# HEAD web-session.ts + strings.ts, new page tests
(fail) dial options pin, all 6 web-attachments tests, strings — 9 pass, 8 fail
# new page, HEAD daemon gate
(fail) web-attachments: until timed out waiting for allReady(web) (blob/open Unauthorized → refused chips)
```

**Mutations** (each killed, source restored; `git diff --stat` checked after each):

| Mutation | Killed by |
|---|---|
| `BlobOpen` in `WEB_READ_METHODS` | Test 2 (read blob/open), allowlist read-scope + OD1 tests |
| gate on `WEB_CHAT_METHODS` for both scopes | Test 2 |
| `blob/close` allowance removed | Test 5, allowlist blob/close test |
| one shared `AttachmentStore` for every session (`session-host.ts:2146`) | Test 3 |
| store `reserve` skipped | Test 3, Test 4 `store_full` |
| `attachGate` ignores uploading chips | `attach-flow.test.ts` attachGate |
| `sessionStorage.setItem` in `web-session.ts` | `no-persist.test.ts` |
| attach state ignores the scope | Test 8 Read-only |

**Green:** `web-allowlist` + `web-blob` + `blob-upload` + `web-autoaccept` + `web-grant-rpc` + `web-grants`: 72 pass; `apps/web/test/`: 114 pass. `bunx biome check` on the 19 changed files: clean. `tsc -p apps/web` (src + test): clean. Full gate is the orchestrator's.

**Unverified:** `image-effects.ts` and the Composer's drop/paste/file-input wiring run only in a real browser (Bun has no canvas or DOM here). To verify: on the deployed page, attach a HEIC, a 4000 px JPEG and a PDF by picker, drop and paste, then check the chips and the `[image: …]` / `[pdf: …]` lines. No mobile change, so the simulator gate was not run.

### Fix round 1

*— claude-opus-5-5, 2026-12-09*

Tests only; no production file changed.

- **MEDIUM 1 (FIXED)** — `apps/web/test/link-driver.test.ts`: `a granted {chat,read} link dials the session with scope {chat,read}`. It drives the real driver over the fake mailbox (open → sealed `card` → sealed `granted` with that scope) and asserts the injected `start` gets `scope` and `sessionId`. `FakeSocket` gained `message(data)`.
- **LOW 3 (FIXED)** — `apps/web/test/web-attachments.test.ts`: `no scope handed to the page fails closed`. A Chat grant on the daemon, no `scope` on the page → the paperclip is off with `S.attachReadOnly`, no chip, no `blob/open`. `start()` takes `pageScope` (`null` = not passed).
- **LOW 2 (not fixed, noted)**: a chip given back after a refusal can still go over the 5-chip cap. It can be recovered by removing chips, and the review asked only for a note.

**Red (mutation = the reviewer's, source restored, `git diff --stat` empty after each):**

```
# link-driver.ts: line `scope: effect.granted.scope,` deleted
Expected: "chat"  Received: undefined
(fail) page driver > a granted chat link dials the session with scope chat
Expected: "read"  Received: undefined
(fail) page driver > a granted read link dials the session with scope read
 3 pass / 2 fail
# web-session.ts: `input.scope !== "chat"` → `input.scope === "read"` (fail open)
(fail) attachments from the page > no scope handed to the page fails closed: off as Read-only, no blob/open
 6 pass / 1 fail
```

**Green:** `apps/web/test/` 117 pass / 0 fail; `bunx biome check` on the 2 files: clean; `tsc -p apps/web --noEmit`: clean. The full gate is the orchestrator's.

## Review

*— claude-opus-5-5, 2026-12-09* (fresh context; same model as the planner, different from the executor)

**Verdict: REQUEST-CHANGES** (one MEDIUM, test-only fix).

**Findings**

1. **MEDIUM — the one production wiring of the grant scope is unpinned.** `apps/web/src/link-driver.ts:127` (`scope: effect.granted.scope`) is the only place a real page learns it holds Chat scope; `attachState` fails closed without it (`web-session.ts`, `input.scope !== "chat"`). Mutation: delete that line → `apps/web/test/` stays **114/114 green**. Scenario: a refactor drops it and every Chat grant in production shows the paperclip dimmed "Read-only access" — the whole feature silently dead, no test red. Fix: a link-driver test asserting `start` receives the granted `scope` (chat and read).
2. LOW — `giveChipsBack` (`web-session.ts`, `chips = [...back, ...chips]`) can exceed the 5-chip cap if the user attaches more between send and a pre-ack refusal; the next send then fails the wire schema until chips are removed. Recoverable; note only.
3. LOW — the absent-scope ⇒ off default is untested (mutating `!== "chat"` to `=== "read"` stays green).

**Gate:** `bun run typecheck` clean; `bun run lint` clean (3492 files); touched files (`web-allowlist`, `web-blob`, `apps/web/test/`) 132 pass / 0 fail; full `bun run test` 26379 pass / 24 skip / 5 fail — the 5 are timeouts in `docker/test/ssh-dialer.test.ts` and `cli/test/serve-start.test.ts` (233 s run under load), both files **39/39 green in isolation**, untouched by this diff.

**Mutations (reverted, tree clean):** `blob/close` denied → 2 red (allowlist + Test 5) ✓; Read scope given `WEB_CHAT_METHODS` → 3 red (incl. Test 2) ✓; scope dropped in link-driver → 0 red ✗ (finding 1); fail-open scope default → 0 red (finding 3).

**Attacks tried:** Read-only `blob/open`/`blob/close`/forged frame — refused, link closes (Test 2 holds); Chat `blob/open` naming `S2` — `Unauthorized` before schema parse (`assertWebAllowed` session check covers `BlobOpen`); cross-session ref reuse — `not_uploaded`; `blob/close` admitted by method+scope only — safe, stream ids are connection-scoped; Stop hidden while chips wait during a turn — Escape still stops (`composer-keys.ts:24`), the phone's rule; privacy scan of the diff — no IP/host/user/key path.

**What holds:** the load-bearing assumption (one gated door, session store) is true; no §7 invariant broken; no protocol change, so no `protocol.d/` note is needed. No `apps/mobile` file changed, so the simulator gate was not run.

**Executor:** followed the plan file-for-file; honest about the browser-only unverified part; missed pinning the driver wiring.

### Round 2

*— claude-opus-5-5, 2026-12-09*

**Verdict: APPROVE-WITH-NITS.** Fix commit `45838d83` changes tests only (`link-driver.test.ts`, `web-attachments.test.ts`); no production file changed, so there is no new regression surface.

- **MEDIUM 1, fixed.** Mutation: delete `scope: effect.granted.scope` at `link-driver.ts:127` → both new driver tests fail (`chat`, `read`: received `undefined`).
- **LOW 3, fixed.** Mutation: make `attachState` fail open (`=== "read"`) → `no scope handed to the page fails closed` fails. Both mutations reverted; `git status` clean.
- **LOW 2:** not fixed, recorded as accepted (the user can recover by removing chips). Fine.
- **Gate:** `apps/web/test/` + `web-allowlist` + `web-blob`: 135 pass / 0 fail; `bun run typecheck` clean; `bun run lint` clean (3492 files).
- **Nit:** the Execution section's "Fix round 1" is signed `claude-opus-5-5`, but commit `45838d83` names deepseek. AGENTS §10 wants the signature of the model that wrote it.
