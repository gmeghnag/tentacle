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

*— deepseek-v4.1, 2026-12-15*

**Load-bearing check (re-run first, worktree off `main` 97120e038).**
`.tentacle/tmp/acp-images/repro.ts` printed exactly the Context's output —
`{"image":false,…}` and `{"ok":false,"what":"an image block"}` — so the
capability is genuinely missing; the plan's load-bearing assumption
(`SessionController.attachImage`/`imageInput`/`send{attachments}` already exist
and the lazy open is the session's) held as written: no new seam was added.

**As built, in dependency order.**

1. `packages/cli/src/acp-map.ts` — `promptText` became `promptParts(blocks)`
   (`:279`): `{ok, text, skill?, images[]}` / `{ok:false, what}`. Each
   `image` block is checked in the plan's order — `isKnownImageType` naming the
   type and the supported list, non-empty strict base64, then the size
   estimated from the base64 LENGTH — and the count is checked after the loop;
   the empty-prompt rule is now "blank text and no image". `uri` is ignored and
   no `name` is sent (OD4). `agentInfo` advertises `image: true` in both places
   (`:77`).
2. `packages/cli/src/acp.ts` — `uploadImages` (`:494-542`) does the pre-flight
   (`imageInput()` `off` → `-32602` with the daemon's reason; any image over
   `mode.maxBytes` → `-32602` naming size and cap) BEFORE one frame, then
   attaches each image and maps `ImagesUnavailableError`/`RangeError`/
   `InvalidAttachmentError` → `-32602`, an abort → `cancelled`, anything else →
   `-32603`. `prompt` (`:545+`) parses the prompt before taking the turn slot,
   sets `session.turn` and the abort hook first, and sends
   `{skill?, attachments}` (image-only prompts send `""` + refs).
3. `packages/cli/test/acp-rig.ts` — `images?: ImagePolicy` reaches `SessionHost`,
   `ctx.attachments` reaches the `Agent`, plus `promptWith` (arbitrary blocks)
   and an `uploadGate` that holds the first `blob/open` on the channel until the
   test frees it.
4. Tests: `acp-map.test.ts` (7 new/updated pure cases),
   `acp-journey.test.ts` (the core journey + the no-images fallback + cancel
   during the upload), `acp-local.test.ts` (the `--local` place).
5. `changelog.d/acp-images.added.md`.

**Drift from the Implementation (and why).**

- The strict-base64 check is a linear character scan, not a pattern: the
  plan's shape ("alphabet + padding, length % 4 == 0") is kept, but a
  group-repeating regexp returns **false** for a 20 MB valid line in this engine
  (measured: length 20971524 → `false`, same pattern → `true` at 1000 chars), so
  the over-cap estimate would have been reported as "not base64". The scan keeps
  the property and is linear.
- `--local`: the test config's own model has images OFF, and the plan allowed
  either outcome; the test turns them on the way a user does
  (`config: {images: true}`) and asserts the positive path (ref + bytes read
  from the in-process store). The `off` path is proved in the journey test.
- The `--local` test reads the ref BEFORE `editor.close()`: `close()` disposes
  the in-process host and its store, so a ref stops resolving after it. That is
  the test's ordering, not a product change.
- The cancel test needs no product seam: the rig holds the `blob/open` frame,
  and the sync point is a later `session/prompt` answered
  `-32603 a turn is already running` (frames dispatch in arrival order, so that
  answer proves the cancel ran first). No sleep.

**Mutation checks (each red, then reverted).**

| Mutation | Result |
|---|---|
| drop `attachments` from the `send` options (the plan's target) | JOURNEY + `--local` both fail (`2 fail`) |
| `image: false` in `agentInfo` | JOURNEY + 2 map cases fail (`3 fail`) |
| skip the `isKnownImageType` check | map refusal case fails (`1 fail`) |
| drop the aborted → `cancelled` mapping | the cancel test fails (`1 fail`) |

**Tests run.** `bun test packages/cli/test/acp-map.test.ts
packages/cli/test/acp-journey.test.ts packages/cli/test/acp-local.test.ts` →
45 pass / 0 fail. `bunx biome check` on the 6 changed files: clean. Full
`bun run check` is the orchestrator's gate, not run here (per the executor
brief).

**No wire/on-disk change:** no schema edit, so `protocol.json` was not
regenerated and no `protocol.d/` note is needed; nothing about persistence
changed (the same `blob/open` + ref path the TUI uses).

**Unverified.** (1) Zed's real image block shape — Spike B
(`.tentacle/tmp/acp-adapter/zed-capture.jsonl`) still does not exist; the spec's
`image` block is implemented, and a binary `resource` stays refused (OD3), so if
Zed sends images that way it is a one-line follow-up in `promptParts`.
(2) Windows stdio with a large base64 line: not run here (needs the Windows test
PC). (3) Live use in a real editor — not reachable from this agent: paste a
screenshot in Zed's agent panel on a build of this branch and confirm the reply
names it (that is the owner's one real end-to-end use, §10).

### Fix round 1

*— claude-opus-5-5, 2026-12-15*

**Finding 1 (MEDIUM, test-only) — FIXED.** The OD2 per-mode cap pre-flight is
now pinned. `packages/cli/test/acp-rig.ts` gained a `countBlobOpen` channel
wrapper (`:293-305`) that tallies every `blob/open` the editor sends (forwarded
unchanged, composed with the existing `uploadGate`), exposed as
`AcpRig.blobOpens`; the successful core journey now also asserts
`blobOpens` is exactly 1, so the counter itself is proved non-vacuous.
New test `packages/cli/test/acp-journey.test.ts:270` — rig with
`images: {source: "store", maxBytes: 64}`, one 8 B image then one 65 B image:
asserts `-32602` containing "over the 64 B limit", `blobOpens` empty, the model
saw nothing, and the turn slot is free (an ordinary prompt then ends `end_turn`).

**Mutation (reverted; loop restored, `git status` shows only the two test
files).** `if (false && image.bytes.length > mode.maxBytes)` in
`packages/cli/src/acp.ts:509` → the new test fails at
`expect(rig.blobOpens).toHaveLength(0)` with `Expected length: 0 / Received
length: 1` — exactly the orphan blob image 1 would leave, which is the property
OD2 promises. Green again with the loop.

**Tests run.** `bun test acp-journey acp-local acp-map` → 46 pass / 0 fail;
`bunx biome check` on the two touched test files (+`acp.ts`, restored) clean.
No production code changed. Full `bun run check` is the orchestrator's gate.

## Review

**Verdict: REQUEST-CHANGES** (one MEDIUM, test-only; the code holds).

**Findings**
1. **MEDIUM — the per-mode cap pre-flight (OD2) is untested.** `packages/cli/src/acp.ts:508-515`
   (the `image.bytes.length > mode.maxBytes` loop). Mutation: disable it → all 45
   tests in the three touched files stay green. Scenario: a daemon whose image
   policy `maxBytes` is below 15 MiB gets a 2-image prompt whose 2nd image is
   over that cap. Without the loop, image 1 is uploaded, then `attachImage`
   throws `RangeError` → `-32602`: still loud, but a blob is left orphaned in the
   session store. That is the property OD2 and the Failure-modes row "An image
   over this mode's cap … Zero frames" promise, and nothing pins it. Fix: one
   journey test (rig `images: {source: "store", maxBytes: <small>}`, 2 images with
   the 2nd over the cap) asserting `-32602` with the cap, and no `blob/open` frame
   (count it with the `gateBlobOpen` channel wrapper) — red with the loop disabled.

**Gate (touched files only, as briefed):** `bun test acp-map/acp-journey/acp-local`
45 pass / 0 fail; `bun run lint` clean (3695 files); `bun run typecheck` clean.
Full `bun run check` not run by this review.

**Mutations (each reverted; `git status` empty afterwards):**
- M1 drop `attachments` from `send` → JOURNEY red ✔.
- M2 `abortedNow` branch disabled → cancel-during-upload test red ✔.
- M3 `mode.kind === "off"` pre-flight disabled → green: an equivalent mutant
  (`RemoteClient.attachImage` throws `ImagesUnavailableError` before any frame,
  mapped to the same `-32602`), so not a finding.
- M4 mode-cap loop disabled → green → finding 1.

**Premises:** `attachImage` checks mode/size/ref before any frame
(`client/src/remote-client.ts:3384-3420`) TRUE; capabilities are re-read on every
handshake (`remote-client.ts:4469`) and the daemon place dials before
`session/new` (`acp.ts:738`), so `imageInput()` is never read pre-handshake TRUE;
`--local` wrapper forwards `imageInput`/`attachImage` (`local-runtime.ts:955-963`) TRUE.

**Attacks tried (no finding):** strict base64 edge cases (`====`, `A===`,
`AB=C` all refused by the linear scan); size estimate vs padding; a second prompt
during the upload (`session.turn` set first → `-32603`, tested); a `RequestError`
now passes the turn's catch unwrapped (only this module's refusals or the SDK's
own, never daemon text); no wire/protocol/on-disk change, so no `protocol.d/` note
needed; §7 pod trust untouched (daemon and in-process places only); privacy scan
of the whole diff: no IPs, user/host names or key paths.

**Open (not findings):** Zed's real image block shape (Spike B), Windows stdio
with a large line, and the §10 live use are unverified — the task stays in
execution until the owner's one real paste in Zed is recorded.

**Executor:** plan followed closely, honest Execution notes, deterministic gate
(no sleeps) in the cancel test. Reviewer is a different model family from the
executor (DeepSeek).

*— claude-opus-5-5, 2026-12-15*

### Round 2

**Verdict: APPROVE** — finding 1 is fixed. The task stays in execution until the
§10 live use (a real paste in Zed) is recorded.

- **Finding 1 fixed (`a765f2919`).** New journey test "an image over the daemon's
  cap refuses the prompt before any blob" (`acp-journey.test.ts`): cap 64 B, a
  2-image prompt → `-32602 … over the 64 B limit`, `blobOpens` 0, model unseen,
  and the next prompt still runs. **Mutation:** with the `mode.maxBytes` loop
  (`acp.ts:509`) disabled → red on `Expected length: 0 / Received length: 1` (the
  orphan upload), i.e. the exact OD2 property. **Counter non-vacuity:** a
  `countBlobOpen` that never counts → JOURNEY red (its new `blobOpens` length 1
  check). Both reverted; `git status` clean.
- **Regressions:** the rig change wraps every editor channel (`countBlobOpen`
  outside `gateBlobOpen`, so a held upload is still counted once).
  `acp-map/journey/local` 46 pass / 0 fail, `acp-sessions` (the third rig user)
  8 pass / 0 fail, `bun run lint` clean, `bun run typecheck` 0 errors. Test-only
  diff: no production code changed.

*— claude-opus-5-5, 2026-12-15*
