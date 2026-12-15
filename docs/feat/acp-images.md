# feat/acp-images — ACP image prompts reach the model (v2c)

> **Status:** implementation (APPROVED, owner delegated 2026-12-15)
> **Branch:** `feat/acp-images`
> **Size:** M · **Blast:** cross-module · **Suited:** DeepSeek executes · standard Review (Sonnet)
> **Changelog:** `changelog.d/acp-images.added.md` (written by the executor)

## Context

*— claude-opus-5-5, 2026-12-15*

Slice v2c of the approved ACP adapter (`docs/eval/acp-adapter.md`, Option B,
phasing table row v2c, F14; owner 2026-12-15 «completiamo anche il lavoro su
acp v1 e acp v2», D1–D5 = the recommendations). Today `tentacle acp` refuses
every image an editor pastes, and advertises `image: false`, although the
protocol-23 path (blob upload → `attachment` ref) already carries images for
the TUI and the phone. This slice routes an ACP `image` block through that
same path and only then advertises `image: true`. Nothing is dropped: what
cannot be taken is a JSON-RPC error that names why.

Spike B (`zed-capture.jsonl`) does not exist yet, so the exact block Zed
sends for a pasted image is unverified (the ACP spec says `image` when the
agent advertises it; Zed could also send a binary `resource`). This slice does
not touch the permission design.

**Repro** (2026-12-15, worktree off `main` 97120e038;
`.tentacle/tmp/acp-images/repro.ts`, run from the repo root with `bun`):

```ts
import { agentInfo, promptText } from "../../worktrees/acp-images/packages/cli/src/acp-map.ts";
console.log(JSON.stringify(agentInfo("x").agentCapabilities?.promptCapabilities));
console.log(JSON.stringify(promptText([
  { type: "text", text: "what is this?" },
  { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
])));
```

```
{"image":false,"audio":false,"embeddedContext":true}
{"ok":false,"what":"an image block"}
```

`acp.ts:499-501` turns that into `-32602 the prompt carries an image block`.

## Implementation

*— claude-opus-5-5, 2026-12-15*

### Load-bearing assumption

**The controller the adapter already drives can attach an image and name it in
a prompt, in both places, with no new seam.** `acp.ts` holds a
`PersistingController` (`cli/src/acp.ts:85`), which extends the TUI's
`SessionController` (`cli/src/local-runtime.ts:366`). That interface has
`attachImage(bytes, {mimeType, name?}, {signal})` → `AttachmentRef`,
`imageInput()`, and `send(prompt, signal, {skill, attachments})`
(`tui/src/app-types.ts:131-163`). The session itself does the lazy open
`blob/open` needs (`app-types.ts:144-147`). `RemoteClient.attachImage`
(`client/src/remote-client.ts:3381-3437`) checks the mode, the size and the
ref before sending any frame, builds the ref from the laptop's own bytes
(sha-256), and uploads by `blob/open`. An image-only prompt is valid: with
refs and no text, the client sends `[attachment…]` and no empty text block
(`remote-client.ts:4090-4101`). The executor's first red journey test proves
this end to end (an image reaches the scripted model).

### Preconditions

- The ACP `ImageContent` is `{data: base64, mimeType, uri?}`
  (`cli/node_modules/@agentclientprotocol/sdk/dist/v1/schema/types.gen.d.ts:310-325`).
- Limits are shared truth in `@tentacle/protocol`: `IMAGE_MIME_TYPES` (png,
  jpeg, gif, webp), `MAX_ATTACHMENTS_PER_MESSAGE = 5`,
  `MAX_IMAGE_BYTES = 15 MiB` (`protocol/src/attachment.ts:25,29,37`), and
  `isKnownImageType` (`:82`).
- `ImageInput` is `upload | laptop | off{reason}`, with `maxBytes` clamped
  to `MAX_IMAGE_BYTES` (`client/src/image-input.ts:155-161`). `off` carries a
  sentence a user can read. `attachImage` throws `ImagesUnavailableError`
  (`remote-client.ts:311`, exported from `client/src/index.ts`) or a
  `RangeError` (`:3391-3397`).
- Persistence is unchanged and already correct. The daemon persists blobs
  (`daemon/src/session-persister.ts:89,691`), and the in-process place saves
  through `saver.putBlob` (`cli/src/local-runtime.ts:1693`). No new on-disk
  format, no wire change, no `protocol.d/` note.
- `initialize` is answered before any dial (F7; `acp-map.ts:55-72`), so the
  capability cannot depend on the daemon's model config.
- §7 trust: the adapter drives the daemon place and the in-process place
  only. v3 (pod) is not approved. The bytes go from the user's editor to the
  user's daemon, which is the TUI's own upload path. No pod ever requests a
  blob. No §7 rule is weakened.

### Design

1. **Pure (`acp-map.ts`).** `promptText` becomes `promptParts(blocks)`. It
   returns `{ok: true, text, skill?, images: {mimeType, bytes}[]}` or
   `{ok: false, what}`. Each `image` block is checked in this order:
   - its `mimeType` is in `IMAGE_MIME_TYPES`; else `what` names the type
     (`an image of type image/bmp; supported: …`);
   - `data` is non-empty, strict base64 (alphabet + padding, length % 4 == 0);
   - the decoded size is ≤ `MAX_IMAGE_BYTES`, estimated from the base64
     length before decoding.

   After the loop, more than `MAX_ATTACHMENTS_PER_MESSAGE` images is refused.
   The empty-prompt rule becomes "blank text and no image". `uri` is ignored
   and no `name` is sent, so no editor string reaches a stored record. Audio
   and binary `resource` blocks stay refused, as today. The `/skill` rule is
   unchanged.
2. **Capability.** `agentInfo` advertises `image: true` in both places. When a
   session's model cannot take images, the prompt is refused at prompt time
   with `imageInput().reason` (step 3).
3. **Adapter (`acp.ts` `prompt`).** After the F11 check, set `session.turn`
   and hook the abort first, so a second prompt or a `session/cancel` during
   the upload behaves as it does in a turn. Then, inside the existing
   `try`/`finally`:
   - a. **Pre-flight before any frame.** Read `controller.imageInput()`.
     `off` → `-32602` with its reason. Any image over `mode.maxBytes` →
     `-32602` naming its size and the cap. A refusal uploads nothing.
   - b. **Upload.** Call `controller.attachImage(bytes, {mimeType},
     {signal: turn.abort.signal})` for each image, one after the other,
     collecting the refs.
   - c. **Send.** `send(text, signal, {skill?, attachments: refs})`. Pass
     `attachments` only when there are refs.
   - d. **Errors.** An abort during the upload → `{stopReason: "cancelled"}`
     and no daemon turn (ACP: a cancelled prompt answers `cancelled`).
     `ImagesUnavailableError`, `RangeError` or `InvalidAttachmentError` →
     `-32602`. Any other upload failure (the link dropped) → `-32603` with
     `untrustedText`.

#### Orchestrator decisions

- **OD1 — static `image: true`** (recommended) vs. dial before answering
  `initialize`. Dialing would undo F7 (2.3–2.6 s) and still be stale after a
  config change. A per-session refusal that names the reason is honest and
  never silent.
- **OD2 — pre-flight the whole prompt** before uploading any image
  (recommended) vs. failing on the first bad image. With the pre-flight, a
  refusal costs zero frames and leaves no orphan blob in the session store.
- **OD3 — binary `resource` with an `image/*` mime stays refused** (as F14
  today). Widen it only if Spike B shows Zed sends images that way. That is a
  one-line follow-up in the same pure function.
- **OD4 — no `name`** on the ref (from `uri`). The ref is labelled by its
  mime. That keeps editor strings out of stored records, and the rule is easy
  to revisit.

### Files

1. `packages/cli/src/acp-map.ts` — `promptParts` (rename of `promptText`, plus
   images), `image: true` in `agentInfo`.
2. `packages/cli/src/acp.ts` — the prompt path: pre-flight, upload, send, and
   the error mapping (around `:499-540`).
3. `packages/cli/test/acp-rig.ts` — an `images?: ImagePolicy` option. It passes
   `images` to `SessionHost` (`daemon/src/session-host.ts:465`) and
   `attachments: ctx.attachments` to the `Agent`
   (`session-host.ts:184`, `agent/src/agent.ts:796`).
4. Tests: `acp-map.test.ts`, `acp-journey.test.ts`, `acp-local.test.ts`.
5. `changelog.d/acp-images.added.md` — one bullet: images pasted in an ACP
   editor (Zed) reach the model.

### Failure modes

| Case | Result (never a silent drop) |
|---|---|
| Unsupported mime, bad or empty base64, > 15 MiB, > 5 images | `-32602` naming the block. Zero frames (pure check). |
| The session's model has no vision (`imageInput` `off`) | `-32602` with the daemon's reason. Zero frames, no turn. |
| An image over this mode's cap | `-32602` with its size and the cap. Zero frames. |
| `session/cancel` during the upload | `stopReason: cancelled`. No daemon turn. Blobs already sent stay unnamed in the session store, as a cancelled TUI attach leaves them. |
| Daemon link drops mid-upload | `-32603`, and the turn slot is cleared in `finally`. The next prompt redials (F9). |
| A second prompt during the upload | `-32603 a turn is already running` (F11), because `session.turn` is set before the upload. |
| Image-only prompt | Valid: `send("", …, {attachments})` → `[attachment…]` (`remote-client.ts:4090`). |
| Audio / binary resource | Still refused by name (F14). |
| Version skew (daemon older than protocol 23) | `imageInput` is `off` with the "update" reason (`image-input.ts:170-176`) → `-32602`. |

### Tests

Each test is red on `main` first (the repro shows the refusal). Mutation
check: drop `attachments` from the `send` call, and the journey test must fail.

- **`acp-map.test.ts` (pure):**
  - image + text → `images[0].bytes` equals the decoded bytes, and `text` is kept;
  - image-only → ok, `text: ""`;
  - `image/bmp`, bad base64, empty `data`, 6 images and an over-cap estimate
    → each refused with a `what` naming the cause;
  - audio and binary resource → still refused;
  - `agentInfo(…, "daemon" | "local")` → `image: true`.
- **`acp-journey.test.ts` (core journey):** *in Zed, the user pastes a
  screenshot and asks "what is this?" → the daemon's model receives that image
  → the reply streams back.* The test uses the rig with
  `images: {source: "store", maxBytes: MAX_IMAGE_BYTES}`, then:
  - sends a raw `session/prompt` with a text block and a PNG block;
  - asserts that the `Scripted` model's last user message carries one ref whose
    id is the sha-256 of the bytes;
  - asserts that the request's attachment source (`core/src/model.ts:344`)
    returns those same bytes;
  - asserts that the prompt ends `end_turn`.

  Cross-cutting rule it crosses: the forward-compat fallback (no `images`
  capability → refusal). Two more tests:
  - the rig with no `images` (off) → `-32602` carrying the reason, and the model
    saw no request;
  - cancel during the upload (gate the rig's upload, or use a controller whose
    `attachImage` waits on a gate) → `stopReason: cancelled`, and the model saw
    nothing.
- **`acp-local.test.ts`:** one image prompt in the `--local` place. Either the
  in-process model gets the ref, or, if the test config's model has images
  off, a `-32602` with the reason. The executor asserts whichever matches the
  config and states which.
- **Unverified (state them in Execution):**
  - Zed's real image block shape: Spike B step 5, not yet run.
  - Windows stdio with a large base64 line: not run here. Use the Windows
    test PC.

## Execution

*— pending*

## Review

*— pending*
