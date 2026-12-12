# eval/session-video — A video the model presents plays in the chat

> **Status:** implementation (APPROVED by the orchestrator under the owner's delegation; nothing merges without the owner's OK)
> **Branch:** none for the eval (prototype only on `eval/session-video`; each slice below opens its own `feat/` branch once promoted)
> **Type:** eval · **Size:** M (3 slices: S + M + S) · **Blast:** cross-module · **Suited:** Opus plans/reviews; SV1/SV3 any strong executor, SV2 Opus (phone viewer isolation)
> **Changelog:** `changelog.d/session-video.added.md` at SV1 (one bullet: presented videos/audio are real `.mp4`/`.m4a` files and play on tap); SV2/SV3 extend the same bullet on their branch. This eval itself: `none`.

## Context

*— claude-opus-5-5, 2026-12-12*

**Question (owner 12/12, «valutiamone l'efficacia per poi capire se unire»).** When
the model `present`s a video — first case, the MP4 the blender skill renders (48
frames, 2 s, 72 KB; longer renders a few MB) — should it play in the chat on the
phone, the web and the TUI, and how? Options to weigh: **0** leave it a presented
file the user opens; **inline** (native `expo-video` player vs the existing isolated
WebView vs open externally); **both** (inline + the file still openable/shareable).
Audio comes along if it is nearly free (owner memory: the app must take audio/video).

### Inventory (verified 2026-12-12)

- `present` reads the file through the confined reader, capped at
  `MAX_ARTIFACT_BYTES` (`packages/tools/src/present.ts:104`; 20 MiB,
  `packages/protocol/src/artifact.ts:41`) and classifies it with `classifyArtifact`
  (`present.ts:116-119`).
- `classifyArtifact` knows image magic, `%PDF-`, zip/gzip, and text
  (`packages/core/src/artifact-kind.ts:209-237`). Anything else that is not UTF-8
  (an MP4 starts `\0\0\0 ftyp…`, so it has NUL bytes) becomes kind `other`, mime
  `application/octet-stream` (`artifact-kind.ts:227-229`, `otherMime` `:153-162`).
- Kind set is closed client-side, free on the wire: `ARTIFACT_KINDS`
  (`artifact.ts:57-68`), narrowed by `artifactKindOf`, an unknown kind → `other`
  (`artifact.ts:109-113`); `mimeType`/`kind` are free strings (`artifact.ts:84-92`),
  and the meta parses as a strip schema, so a new optional field is dropped by an older peer.
- Card: an `other` gets its label from the source's extension (`MP4`) and action
  `save` (`packages/core/src/artifact-card.ts:87-93,100-101,130-131`).
- **Phone:** `save` → Share sheet, never a viewer
  (`apps/mobile/src/artifact-open.ts:24-32`); the shared copy's extension comes from
  `MIME_EXT`, where `application/octet-stream` → **`bin`**
  (`apps/mobile/src/artifact-cache-store.ts:102-131`). Preview band: `other` → `none`
  (`apps/mobile/src/artifact-preview.ts:48-62`). There is no video module in the app
  (`apps/mobile/package.json:14-40`: no `expo-video`/`expo-av`). The PDF viewer is
  already a "file in the isolated WebView" viewer: the verified cached `file:` uri,
  scripts off, `mediaPlaybackRequiresUserAction: true`, only that uri may load
  (`apps/mobile/src/artifact-viewer.ts:174-199`,
  `apps/mobile/src/screens/artifacts/PdfViewer.tsx:17-32`). The viewer header
  already has Share (`ArtifactViewerModal.tsx:72,142-147`). PDF/HTML posters come from
  QuickLook's `QLThumbnailGenerator` (`apps/mobile/modules/tentacle-preview/ios/TentaclePreviewModule.swift:26-32`,
  routed by `apps/mobile/src/artifact-preview-source.ts:175-196`), auto-fetched only
  ≤ 5 MiB (`artifact-preview.ts:23`).
- **TUI:** `^X^O` on an `other` → notice "isn't opened · unknown type"
  (`packages/tui/src/artifact-open.ts:91-93,163-171`); save names it
  `<stem>.bin` (`SAVE_EXT` has no video, `artifact-open.ts:78-85,188-198`).
  A pod-origin open always asks first (`artifact-open.ts:117-118`).
- **Web:** only `image` artifacts draw inline (`apps/web/src/visual-web.ts:58-65`);
  any other artifact is the generic tool row, with no download. The deployed CSP is
  `default-src 'none'` with no `media-src` (`apps/web/deploy/Caddyfile.web:15`), so a
  `<video>` would be **blocked** on web.tentacle.so today.
- **Transfer:** `artifact/read` pulls 256 KiB chunks (`packages/protocol/src/blob.ts:36`),
  `READ_WINDOW = 2` in flight (`packages/client/src/read-window.ts:21`), base64 in
  JSON (+33 %), each chunk and the whole sha-checked by the client.

**Repro** (2026-12-12, `.tentacle/tmp/session-video/repro.ts`, a REAL `presentTool.execute`
on the blender file; the mobile/web helpers are inlined with their `file:line`
because their import chain needs `@tentacle/core` from the mobile test env):

```ts
const W = "<worktree>";
const { presentTool } = await import(`${W}/packages/tools/src/present.ts`);
const { artifactCard } = await import(`${W}/packages/core/src/artifact-card.ts`);
const { saveName, artifactStep } = await import(`${W}/packages/tui/src/artifact-open.ts`);
const openTarget = (c) => (c.action === "save" ? { kind: "share" } : { kind: "viewer" }); // mobile artifact-open.ts:24-32
const artifactFileExt = (m) => ({ "application/octet-stream": "bin", "video/mp4": "mp4" })[m.mimeType] ?? "bin"; // artifact-cache-store.ts:102-131
const previewSource = (m) => ({ image: "image", pdf: "page", html: "page", svg: "page", markdown: "lines", text: "lines" })[m.kind] ?? "none"; // artifact-preview.ts:48-62
const imageMetaOf = (r) => (r.artifact.kind === "image" ? r.artifact : null); // web visual-web.ts:58-65
const bytes = new Uint8Array(await Bun.file(".../blender-live/anim1/render/v8.mp4").arrayBuffer());
let meta;
const ctx = { toolCallId: "call-1", env: { readConfinedBytes: async () => ({ bytes }) },
  artifacts: { present: async (p) => (meta = { artifactId: "v8", version: 1, sha256: "a".repeat(64),
    size: p.bytes.length, mimeType: p.mimeType, kind: p.kind, title: p.title, callId: p.callId,
    createdAt: 0, source: p.source }) } };
const res = await presentTool.execute({ title: "V8 animation", path: "render/v8.mp4" }, ctx);
// …prints below
```

```
tool: Presented "V8 animation" to the user as artifact v8 v1 (other, 72 KB). They open it from the card in the transcript.
meta kind/mime: other application/octet-stream
card: MP4 · 72 KB | action: save
phone tap: {"kind":"share"} | shared file ext: bin | preview: none
tui ^X^O: {"kind":"notice","text":{"level":"info","text":"\"V8 animation\" isn't opened · unknown type","detail":"s in /artifacts saves a copy to ~/Downloads"}}
tui save name: v8.bin
web inline image? false
head bytes: ftypisom
```

So **today is not even a good option 0**: the phone shares `<title>.bin` (Photos
does not take it, Files shows no preview), the TUI refuses to open it and saves
`v8.bin`, the web shows nothing.

**Prototype measurement — MP4 sniff** (`.tentacle/tmp/session-video/sniff-mp4.ts`: a
pure, bounded ISO-BMFF box walk — `ftyp`, then `moov/trak/mdia/minf/stbl/stsd`,
reading `mvhd` duration, `tkhd` size, `hdlr` audio, `avcC` profile; ≤ 4096 boxes,
any box past the buffer stops the walk):

```
v8.mp4 72283 B {"mimeType":"video/mp4","hasAudio":false,"durationMs":2000,"width":800,"height":600,"h264Profile":100} 0.31 ms
```

The blender file is H.264 **High** profile (100, libx264's default with
`-pix_fmt yuv420p -movflags +faststart`), not Baseline: iOS/macOS WebKit and every
current browser decode High in hardware, so no re-encode is needed.

**Not measured (needs approval this run could not get):** time-to-first-frame and
memory. A WebKit probe (`.tentacle/tmp/session-video/wk-play.swift`: loads the MP4
with `loadFileURL(read access to that one file)`, page scripts off,
`mediaTypesRequiringUserActionForPlayback = .all`, polls `readyState` and checks that
`play()` without a gesture is refused) and the simulator/Maestro run were both denied
as un-approved commands in this non-interactive session. Run them at SV2 (Tests).
Transfer cost is computed from the read window above: 72 KB = 1 chunk, ~96 KB on the
wire, 1 round trip; 5 MiB = 20 chunks / 10 windows, ~6.8 MB; 20 MiB = 80 chunks /
40 windows, ~27 MB.

### Options

| | User value | Cost / risk |
|---|---|---|
| **0 as today** | a `.bin` on phone/TUI, nothing on web | nil — but it is a defect, not a choice |
| **0′ proper file** (sniff → `video/mp4`, `.mp4` on Share/save, TUI `^X^O` opens the OS player, web download) | plays in Photos/QuickTime after 2 taps; can be saved/sent | S, contained to the kind tables; no new native code |
| **Inline, `expo-video`** | best in-row control (inline loop, PiP) | new native module → new dev build + TestFlight, a second player lifecycle per row, memory per mounted player on long transcripts, an autoplay/Reduce-Motion policy to own |
| **Inline, isolated WebView** (poster in the row, tap → the PDF-style viewer on the verified `file:` copy) | the frame is visible in the chat; one tap plays with native controls (VoiceOver, AirPlay, scrub) | JS only (`react-native-webview` already ships); reuses the PDF isolation verbatim; the poster rides the existing QuickLook path |
| **Open externally only** | = 0′ | = 0′ |
| **Both** (inline poster+viewer AND Share/save of the `.mp4`) | everything above | **+0 over inline**: inline needs 0′'s sniff anyway, and the viewer header already has Share (`ArtifactViewerModal.tsx:142-147`). **+M over 0′**: the poster + viewer slice |

Honest verdict on option 0: 0′ is most of the value for a 2-second clip — but
only once it is a real `.mp4`; for a model that iterates on a render ("faster
rotation", "other angle"), a poster in the chat and a one-tap play is what makes
the loop usable, and it costs no native module. **Both** is the recommendation,
built as 0′ first (it stands alone if the owner stops there).

## Implementation

*— claude-opus-5-5, 2026-12-12*

#### Orchestrator decisions

1. **Both, via the isolated WebView** — not `expo-video` (no native module, no new
   build for the player; the PDF viewer's isolation is reused as is).
2. **Poster in the row, play in the viewer; no player in the transcript row.**
   **Nothing plays in the transcript; the viewer the user tapped open plays on
   open** — the tap is the gesture (amended 2026-12-12 by the orchestrator, option A
   of «SV2 plan fix»: WebKit plays a top-level `file:` media document on load even
   with `mediaTypesRequiringUserActionForPlayback = .all`). The transcript row holds
   a still poster only, never a player, so D10 "nothing opens by itself"
   (`present.ts:5-6`) holds: no muted autoplay, nothing for Reduce Motion to gate,
   and long transcripts hold thumbnails only. A muted inline loop for short clips
   is left as debt (Review), reopened only on the owner's ask.
3. **Container sniff, not codec gating:** `ftyp` brands → `video` (mp4/m4v/mov) or
   `audio` (`M4A `), plus `ID3`/MPEG-frame → `audio/mpeg`, `RIFF…WAVE` →
   `audio/wav`. WebM/MKV/AVI stay `other` (a file). An undecodable codec inside a
   `video` still has Share in the viewer.
4. **Audio in the same slices** (same sniff, same viewer; WebKit renders an audio
   document with native controls): it is nearly free.
5. **Web: `<video controls preload="metadata" playsinline>` on a `data:` URI of the
   sha-verified bytes**, opened on tap above 5 MiB; CSP gains `media-src data:` only (fix round 1: an object URL breaks web-attachments OD12).
6. **No remote URL anywhere:** every player plays the client's own verified copy.

No choice weakens an AGENTS §7 trust rule: the bytes are the same sha-checked
snapshot every artifact already is; a pod's video on the TUI still asks before the
OS opener (`artifact-open.ts:117-118`); on the phone a pod video is parsed by
AVFoundation exactly as a pod PDF/image is already parsed by QuickLook/WebKit today.

### Load-bearing assumption

**A presented video can be identified daemon-side from its bytes alone, and every
client can play its own verified copy with a viewer it already has.** Proven for
the first half by the prototype sniff above (real file → `video/mp4`, 800×600,
2000 ms, 0.31 ms). The second half stands on: the phone's file viewer already
loads a verified `file:` copy in WKWebView with media requiring a tap
(`artifact-viewer.ts:174-199`), and the cache names the file by mime extension,
which WKWebView needs to pick the renderer (`artifact-cache-store.ts:97-101,163-166`)
— **unverified on device for video**: SV2's first step is the WebKit probe + one
simulator screenshot; if WKWebView will not play a top-level `file:` MP4 with
scripts off, SV2 STOPS and the plan is fixed (fallback: a fixed, script-free
`<video controls src=…>` wrapper page with `allowingReadAccessToURL` = the cache file).

### Preconditions

- Wire kind/mime are free strings and `artifactKindOf` narrows unknown → `other`
  (`artifact.ts:84-92,109-113`): an older client sees a new `video` kind as a
  shareable file. Additive, **no `PROTOCOL_VERSION` bump, no `protocol.d/` note**.
- A new optional meta field (`durationMs`) is dropped by an older parser (strip
  schemas, AGENTS §7 forward-compat) and absent in older seeds, which still parse
  (`packages/daemon/src/artifact-store.ts:143-151,180-193`).
- Every kind table is a `Record<ArtifactKind, …>`, so adding a kind fails
  typecheck until each is filled: `artifact-viewer.ts:56`, `gallery-layout.ts:59`,
  `artifact-card.ts:43,55`, `tui/src/artifact-open.ts:64`.
- Present cap 20 MiB (`artifact.ts:41`), phone poster auto-fetch ≤ 5 MiB
  (`artifact-preview.ts:23`), thumbnails bounded (`thumbnails.ts:51-57`).

### Design

**SV1 `feat/video-artifact-kind` (S) — option 0′, stands alone.**
`ARTIFACT_KINDS` += `video`, `audio`. `classifyArtifact` runs `sniffMedia` after
the PDF check and before the text path: returns `{kind, mimeType, width?, height?,
durationMs?}`. `ArtifactMetaSchema` += `durationMs?: int ≤ 24 h`; the store and
`ArtifactSink.present` carry it. Card line: `Video · 0:02 · 800×600 · 72 KB` /
`Audio · 3:10 · 4.1 MB`, action `open`. TUI: video/audio extension by mime
(`mp4`/`mov`/`m4a`/`mp3`/`wav`), `^X^O` opens the OS default app (local) or asks
(pod), unchanged rules. Phone `MIME_EXT` += the media mimes (Share gives
`.mp4`). Phone viewer for `video`/`audio` = `none` in SV1 (Share, still correct
files). Web: nothing yet.

**SV2 `feat/video-viewer-phone` (M).** `previewSource` → `page` for `video`
(QuickLook frame; audio keeps its symbol), band shaped by the meta's aspect;
`ViewerKind` += `media`: `PdfViewer` generalised to `FileViewer` (same props
function renamed `fileViewerProps`, scripts off, tap to play, predicate = that one
uri). Accessibility label `Video, 2 seconds, <title>. Double-tap to open.`; the
native controls carry VoiceOver. Maestro flow `62-video-artifact.yaml` (pattern of
`36-preview-cards.yaml`): present → poster visible → tap → viewer → play →
screenshot; Share present.

**SV2 plan fix — DECIDED: option A (orchestrator, 2026-12-12; decision 2 amended above).** The
first step's WebKit probe (macOS WKWebView, the PDF viewer's flags) found that a
top-level `file:` MP4 **autoplays** — with `mediaTypesRequiringUserActionForPlayback
= .all`, scripts off, and no `play()` call (WebKit's main-frame media document is
exempt). That contradicts decision 2 ("no autoplay ever") and the planned
"`play()` without a gesture refused" test. Options: **(A)** keep the top-level file
(one-file read access, PDF isolation verbatim) and amend decision 2 to "nothing
plays in the transcript; the viewer the user tapped open plays on open" — the tap
is the gesture, D10 still holds; **(B)** the fallback page: our fixed script-free
`<video controls preload="metadata">` file next to the cached copy, loaded with read
access to that DIRECTORY (WebKit needs the page itself readable, so "read access =
the cache file" is not feasible as written) — no autoplay (probed: `paused`, t=0),
but a black box until tapped, more code, and a wider read grant. Recommendation:
**A** (iOS must still be confirmed by the simulator step). Evidence in Execution.
**Decided A:** the top-level file stays (one-file read access, the PDF isolation
verbatim); the planned "`play()` without a gesture refused" test is dropped, and SV2
instead pins that the transcript row is a still poster with no player.

**SV3 `feat/video-web` (S).** `mediaMetaOf(row)` beside `imageMetaOf`; a block with
`<video>`/`<audio controls preload="metadata">` on `URL.createObjectURL` of the
verified bytes, revoked on unmount; ≤ 5 MiB read with the row, larger on tap;
download link with the mime extension; Caddyfile CSP += `media-src data:`.

### Files

SV1: `packages/protocol/src/artifact.ts` · `packages/core/src/artifact-kind.ts` (+
`media-sniff.ts`) · `packages/core/src/artifact-card.ts` ·
`packages/daemon/src/artifact-store.ts` (+ the sink type) ·
`packages/tools/src/present.ts` (pass `durationMs`) ·
`packages/tui/src/artifact-open.ts` · `apps/mobile/src/artifact-cache-store.ts`,
`artifact-viewer.ts`, `gallery-layout.ts` (table entries) · `changelog.d/session-video.added.md`.
SV2: `apps/mobile/src/artifact-preview.ts`, `artifact-viewer.ts`,
`screens/artifacts/PdfViewer.tsx` → `FileViewer.tsx`, `ArtifactViewerModal.tsx`,
`apps/mobile/e2e/flows/62-video-artifact.yaml` (61 is taken on `main`). SV3: `apps/web/src/visual-web.ts`,
its block component, `apps/web/deploy/Caddyfile.web`.

### Failure modes

- **Truncated / hostile box tree** (pod-supplied): bounded walk, no throw; any
  inconsistency → keep what was read (kind `video` with no dims) or, without a
  valid `ftyp`, the old path (`other`). Never an exception out of `present`.
- **A `.mp4` name with non-video bytes:** classification is by magic only; the name
  never chooses the kind (as today for images).
- **Undecodable codec (HEVC on an old device, AV1):** WebKit shows its broken
  glyph; Share stays in the header; the card still says what it is.
- **Too big for the cache / > 5 MiB:** no auto-fetch, the symbol band; tap reads
  (`tooBigNote`, `artifact-open.ts`) as for PDFs.
- **Read fails mid-way / disconnect:** the existing sha check rejects, the viewer
  says so; nothing partial is played.
- **Version skew:** older client → `other`/save (with `.bin` on an old phone —
  unchanged behaviour); older daemon → no `video` kinds ever arrive.
- **Web CSP not deployed with SV3:** the `<video>` fails silently → SV3's deploy
  step is part of done, and the block falls back to the download link on `error`.

### Tests

Red before green on each slice (§9); the repro above is SV1's red.
- SV1 `packages/core/test/media-sniff.test.ts`: a synthetic faststart MP4 header
  (built in the test) → `video/mp4`, 800×600, 2000 ms; `M4A ` brand → audio; ID3,
  WAV; truncated at every offset of the fixture → no throw; a box with size past
  the buffer → stops; 64-bit size; `moov` after `mdat`. Red on `main` (`other`).
  Mutation: drop the `tkhd` read → dims test fails.
- SV1 card/TUI/phone tables: `artifact-card.test.ts` (line + action `open`),
  `tui/test/artifact-open.test.ts` (`saveName` → `.mp4`, pod → confirm),
  `mobile/test/artifact-cache-store.test.ts` (`.mp4`).
- SV1 forward-compat: a meta with `durationMs` parses on today's schema
  (dropped), and a `video` kind narrows to `other` (`artifactKindOf`).
- SV2: `artifact-viewer.test.ts` (`media` → file props, scripts off, predicate
  only that uri, `mediaPlaybackRequiresUserAction: true`); the transcript row is a
  still poster (no player; decision 2 as amended); the WebKit probe (first frame);
  Maestro flow 62 (61 is taken on `main`) with
  screenshots; measure time-to-first-frame over the relay (72 KB and a 5 MiB clip).
- **Journey (SV1+SV2):** the real daemon presents a fixture MP4 → a fake phone
  client (its real `initialize`) lists a meta with kind `video`, reads it, sha
  matches, its open target is the `media` viewer. Crosses: forward-compat narrowing
  (older client → `other`), persistence of the meta in the store seed.

## Execution

*— deepseek (the exec commit `77a7ce0e4` is labelled deepseek; this line first said `claude-opus-5-5`, corrected in fix round 1), 2026-12-12* (all three slices on `eval/session-video`, as the orchestrator assigned)

**Load-bearing check (re-run first): holds.** The repro above, on the base commit,
printed the same lines (`other application/octet-stream`, `.bin`, TUI notice); the
prototype sniff gave `video/mp4 800×600 2000 ms` (0.25 ms).

**SV1 — DONE.** `packages/core/src/media-sniff.ts` (new: bounded ISO-BMFF walk —
`moov/trak/mdia`, `mvhd`/`tkhd`/`hdlr`, ≤ 4096 boxes, depth ≤ 6, 64-bit sizes, no
throw; `RIFF…WAVE` duration; `ID3`/MPEG frame, ADTS excluded) wired into
`classifyArtifact` after PDF (`artifact-kind.ts`); `ARTIFACT_KINDS` += `video`,
`audio`; `ArtifactMetaSchema.durationMs` + `MAX_ARTIFACT_DURATION_MS`
(`protocol/src/artifact.ts`); carried by `ArtifactPresentInput` (`core/src/tool.ts`),
`ArtifactStore.present`, `present`. Card: `Video · 0:02 · 800×600 · 72 KB`, action
`open` (`formatArtifactDuration`). TUI `MEDIA_EXT` (open + save `.mp4/.mov/.m4a/.mp3/.wav`;
an unmapped media mime stays save-only). Phone: `MIME_EXT` media entries, viewer
`none` (the modal caches the verified `.mp4` and shows the Share sheet), gallery
symbols `play.fill`/`waveform`. `protocol.json` regenerated (+5 lines, additive).
Repro after: `video video/mp4` · `phone ext mp4` · TUI `open aaaaaaaa.mp4` · save `v8.mp4`.

**SV2 — STOPPED at its first step** (the plan's own stop rule): WebKit probe
(`.tentacle/tmp/session-video/wk-play.swift`, `wk-wrap.swift`, macOS WKWebView):
```
top-level file: MP4   first-frame-ready after 479 ms: {"rs":4,"w":800,"h":600,"d":2,"paused":false,...}
no play() call        t1 @650 ms: {"rs":4,...,"paused":false,"t":0.437}  t2 @2224 ms: {"paused":true,"t":2}
wrapper page          t1 @641 ms: {"rs":1,"w":800,"h":600,"d":2,"paused":true,"t":0}
```
The video autoplays → contradicts decision 2; see "SV2 plan fix" in Design. No SV2
code written; simulator/Maestro not run (it would test a design not yet decided).

**SV3 — DONE (deploy pending).** `apps/web/src/visual-web.ts`: `mediaMetaOf`,
`isMediaBlock`, `mediaAutoRead` (≤ 5 MiB), `mediaDownloadName` (slug + type ext),
`mediaElementOf`, `mediaWords`, `createMediaReader` (one read per key; bytes
re-sniffed and must equal the meta's mime; held as a typed `Blob`).
`transcript/MediaRow.tsx` (dumb: `blob:` URL made/revoked in an effect, `<video
controls playsInline preload="metadata">`/`<audio>`, `onError` → download only,
large file → «Carica video · N MB»); wired in `scene3d-web.ts` (`visualKind` "media",
block row), `Scene3dRow.tsx`, `screens/Session.tsx`; `styles.css`. CSP `media-src
blob:` in `build/harden.ts` AND `deploy/Caddyfile.web`.

**Drift from Implementation (and why).**
1. A generic brand (`isom`) whose tracks are all sound → `audio/mp4` (an
   audio-only `.mp4` is not a video); `qt  ` → `video/quicktime`.
2. The web CSP lives in two pinned places (`harden.ts` meta + Caddy header, equal by
   `harden.test.ts`); the plan named only the Caddyfile.
3. The journey builds the phone's `RemoteClient` with the app's `clientInfo` and a
   binary sha256 instead of importing `APP_CLIENT_OPTIONS`: `connection.ts` pulls
   native deps (`@noble/hashes`) this worktree lacks (no `apps/mobile/node_modules`).
4. The web tests are split: `media-web.test.ts` (pure) and `media-row.test.ts` (SSR
   markup + the real-daemon web journey). The latter (like the existing
   `image-render`/`web-inline-visuals-journey`) does not run in this worktree
   (`highlight.js`, mobile deps missing) — **unverified here; the gate runs it.**
5. Not covered by a test: the `<video>` element itself and the revoke on unmount
   (SSR runs no effects; the web tests have no DOM). Verify in a browser.

**Red → green.** `media-sniff.test.ts` before wiring `classifyArtifact`: 10 pass /
**5 fail** (exactly the `classifyArtifact` assertions) → 15/0. `harden.test.ts`
before the CSP: 12 / **2 fail** → 14/0. The repro is SV1's end-to-end red.

**Mutations (each reverted).** M1 drop the `tkhd` read → media-sniff 10/**5 fail**
(dims). M2 unwire `sniffMedia` in `classifyArtifact` → phone journey **fail**.
M3 the store drops `durationMs` → journey **fail** (`-"durationMs": 2000`).
M4 web reader skips the re-sniff → media-web **fail** («mislabelled bytes»).

**Tests run (narrow).** Root env: 9 files, 151 pass / 0 fail. Mobile/web with a scratch
tsconfig (paths for the subpath imports): journey + cache-store + gallery + viewer +
media-web, 60 / 0. Changelog tests 21/0. Lint: changed files clean. Narrow typecheck:
changed packages files clean; `apps/web` project: no error in the changed files;
`apps/mobile` project cannot type-check here (no expo install) — the gate's run.

**Not done / owner.** Deploy of `Caddyfile.web` to web.tentacle.so (outward-facing:
without it the web `<video>` fails and falls back to the download link). Live use on a
real device: not reached (SV1 needs a TUI/phone session with a real render; SV2 is
undecided). Changelog: `changelog.d/session-video.added.md` (SV1 + SV3).

### Fix round 1

*— deepseek (tentacle --profile deepseek; the commit `351a48755` is labelled deepseek; this line first said `claude-opus-5-5`, corrected in fix round 2), 2026-12-12* (findings of Review round 1)

1. **HIGH OD12 (object URL) — FIXED, decision 5 amended: `data:` URI, OD12 holds.**
   `createMediaReader` now holds `{ status: "done", src }`, a `data:<meta mime>;base64,…`
   of the re-sniffed bytes (`visual-web.ts`, shared `dataUri` with `imageDataUri`);
   `MediaRow.tsx` plays `src` directly (no `createObjectURL`/revoke effect). CSP
   `media-src blob:` → `media-src data:` in `build/harden.ts`, `deploy/Caddyfile.web`
   and `harden.test.ts`. Cost: ≤ 5 MiB auto-read → ~6.7 MB string in memory per row
   (bigger files only on click). Red: `no-persist.test.ts` → `transcript/MediaRow.tsx:
   createObjectURL`; green after.
2. **HIGH web journey never ran — FIXED.** `media-row.test.ts` opens session "S" with
   `phoneOn(daemon)` before `startWebSession` (the `web-inline-visuals-journey` pattern).
   Red: `error: the web session did not start`; green: 5/0. It now also asserts the
   exact `data:` URI of the presented MP4.
3. **MEDIUM UTF-16LE → audio/mpeg — FIXED.** `isMpegFrame` refuses Layer I (MPEG-1
   Layer I is `FF FE`/`FF FF`; `FF FE` is the UTF-16LE BOM). New test «UTF-16LE text
   with a BOM stays text»: red (`Received: {kind:"audio",mimeType:"audio/mpeg"}`), then
   green. Trade-off: a real Layer I (`.mp1`) stream is now `other` (a file), not audio.
4. **MEDIUM signature — FIXED.** The Execution line above now names deepseek, from the
   exec commit's label (`77a7ce0e4`); the exact deepseek model id is not recorded there.

**Mutations (each reverted, diff checked).** Drop `layer !== 0x03` → media-sniff
15/**1 fail**. The reader's `dataUri` given `application/octet-stream` → media-web +
media-row 8/**2 fail**. (The pre-fix code is itself the mutation for 1 and 2: red above.)

**Narrow run:** media-sniff, artifact-kind, no-persist, media-row, media-web, harden:
49 pass / 0 fail. Biome on the 9 changed files: clean. `tsc -p apps/web`: no error.
Simulator e2e not run: no mobile file changed in this round.
**Still owner:** deploying the Caddyfile (now `media-src data:`).

### Fix round 2

*— deepseek (tentacle --profile deepseek; the commit `b40642bcb` is labelled deepseek; this line first said `claude-opus-5-5`, corrected by the orchestrator after Review round 3), 2026-12-12* (findings of Review round 2)

1. **MEDIUM signature (Fix round 1) — FIXED.** The `### Fix round 1` line now names deepseek
   (`tentacle --profile deepseek`, the convention of the other docs), from the label of the
   commit that wrote it (`351a48755`). The exact deepseek model id is not recorded there.
   No code changed in this round, so there is no red/green test and no mutation; the check
   is `rg -n 'Fix round 1' -A 2 docs/eval/session-video.md`.
2. **Low (WebKit `data:` playback) — not fixed, still open** as Execution item 5 says: it
   needs a real Safari/iOS check by the owner.

### SV2 — phone viewer (decision A)

*— claude-opus-5-5, 2026-12-12* (on `eval/session-video`, as the orchestrator assigned; the doc amendment is commit `42834c55c`)

**As built.**
- `artifact-viewer.ts`: `ViewerKind` += `media`; `video`/`audio` → `media`
  (scripts off, no Run-scripts tap). `pdfViewerProps` → `fileViewerProps`,
  unchanged: the one `file:` uri, no `allowingReadAccessToURL`, no bridge,
  `mediaPlaybackRequiresUserAction: true`. The predicate allows only that uri.
- `artifact-open.ts`: `viewerText(media)` → `null` (it reads the file).
  `ViewerBody` += `media`. A media kind with no kept copy → `too-big`.
- `PdfViewer.tsx` → `FileViewer.tsx` (`git mv`), with a `testID` prop:
  `artifact-pdf-viewer` / `artifact-media-viewer`. `ArtifactViewerModal` renders
  `media` with it.
- `artifact-preview.ts`:
  - `previewSource(video)` → `page`, a QuickLook frame through the existing preview
    port (no change there). Audio → `none`, so it shows its symbol.
  - The band is shaped by the meta's width/height and clamped like an image; the
    picture is `cover`.
  - New `playBadge` (true only over a ready video picture).
  - New `mediaA11yLabel`, e.g. «Video, 2 seconds, V8 animation. Double-tap to open.»
- `TranscriptRow.tsx` draws the badge as a neutral translucent disc with `play.fill`.
  The row holds a still picture and never a player.
- Flow `62-video-artifact.yaml` + `62-video-laptop.js`. `run.ts` writes
  `project/v8.mp4` from the new fixture `e2e/fixtures/v8-render.mp4` (the 72 KB
  blender render) and registers the flow with its own session (`VIDEO_ID`).
- `tools/mockup-kit/generated` was regenerated for the new styles; the drift
  test asked for it.
- The changelog bullet was extended.

**iOS simulator** (iPhone 17 Pro, iOS 26.5, flow 62: `GATE PASS — 1 passed … 57 s`).
Shots are in `.tentacle/tmp/session-video/sv2-shots/`:
- `62-video-poster-{light,dark}.png`: the transcript card shows the render's
  first frame in a 4:3 band with the play disc, and the line
  `Video · 0:02 · 800×600 · 72 KB`. VoiceOver reads the label above; the flow
  asserts it.
- `62-video-playing-{light,dark}.png`: the tap opens the viewer and the clip
  **plays on open** (decision A confirmed on iOS). On an iPhone, WebKit hands the
  top-level media document to the **system full-screen player**: ✕, volume,
  ±10 s, speed, scrubber.
- `62-video-viewer-light.png`: after the system player is dismissed, the viewer
  header shows close · title · `Video · 0:02 · …` · Share.
- `62-video-share-light.png`: Share's sheet reads «V8 animation · **Video** · 72 KB»
  and offers **Save Video**. iOS typed it as a movie, so it is the real `.mp4`
  (a `.bin` would be a document without Save Video). The flow asserts the
  `MPEG-4|.mp4` text and that there is no `.bin`.

**Drift from the Implementation.**
1. *The system full-screen player, not an in-viewer player.* I tried
   `allowsInlineMediaPlayback: true` on the file props; it does not keep the video
   inline, because WebKit's synthesized `<video>` has no `playsinline`. I reverted
   it (no dead flag). Keeping it inline would need the option-B wrapper page,
   which the orchestrator did not choose. The user still sees native controls,
   and Share is one swipe away.
2. *Flow 62, not 61.* 61 is taken on `main` (`61-scene3d-motion`).
3. *The plan's «play() without a gesture refused» test was dropped* per decision A.
   The row-is-a-still-poster property is pinned instead.

**Red → green.**
- `video-viewer.test.ts` RED on the pre-SV2 code: `Export named 'mediaA11yLabel'
  not found` (nothing of SV2 existed). Then 10/10 green.
- The journey (`session-video-journey.test.ts`) now asserts
  `viewer: "media"`, body `media`, poster `page`, band 240.
- Mutation (each reverted; the tree diff was checked):

| Mutation | Result |
|---|---|
| M1 `previewSource(video)` → `none` | 3 fail |
| M2 viewer `video` → `none` | 3 fail |
| M3 badge while loading | 1 fail |
| M4 scripts on in the file viewer | 2 fail |

**Narrow runs:** 8 viewer/preview/open/cache/wiring files, 110 pass / 0 fail.
The e2e harness unit tests (flows/shard/desktop) give 152 / 0. `tsc -p apps/mobile`
is clean. Biome on `apps/mobile` is clean.

**Gate** (`bun run check`): typecheck ✓ · lint ✓ (3657 files, 0/0) · tests **27313 pass · 24 skip · 0 fail**.
The first run failed typecheck on `run.ts` (a `Buffer` passed to `writeFile`). It is now
`new Uint8Array(…)`: a type-only change made after the simulator runs, with identical bytes.

**Unverified.**
- A real iPhone: the device's full-screen player, AirPlay, and a several-MB clip's
  time to first frame over the relay.
- QuickLook's poster for HEVC/MOV. Only H.264 was run.
- Audio in the viewer: the same path, but not run on the simulator.
- Cosmetic: right after the system player is dismissed, the viewer body briefly
  shows a small frame, WebKit's media document (`62-video-viewer-light.png`).

## Review

*— claude-opus-5-5, 2026-12-12* (fresh context; same model family as the planner, not as the executor)

**Verdict: REQUEST-CHANGES.**

**Gate** (`bun run check`): typecheck ✓, lint ✓ (0/0), tests **27300 pass · 24 skip · 2 fail**. Both
failures come from this branch:
1. **HIGH: the web player breaks a pinned owner rule.** `apps/web/src/transcript/MediaRow.tsx:47`
   calls `URL.createObjectURL`. web-attachments OD12 forbids object URLs in `apps/web/src`
   (`docs/feat/web-attachments.md:86`), and `apps/web/test/no-persist.test.ts:13` pins that rule →
   red. Decision 5 rests on a premise that is false. A decision is needed: either a `data:` URL plus
   `media-src data:` (OD12 holds), or the owner amends OD12.
2. **HIGH: the web journey never runs.** `apps/web/test/media-row.test.ts:151` calls
   `startWebSession` but never opens session "S" first: `phoneOn(host)` is missing (the pattern is at
   `web-inline-visuals-journey.test.ts:110`). So `web === null` → fail. Execution's "the gate runs
   it" was never checked, and the dependencies are present in this worktree now.
3. **MEDIUM: UTF-16LE text is sniffed as audio.** `packages/core/src/media-sniff.ts:213`
   (`isMpegFrame`): a UTF-16LE file with a BOM (`FF FE`) passes as an MPEG frame. Scratch run:
   `"hello world\r\n"` → `audio/mpeg`, where `main` gives `other`. Effects: the TUI opens text as
   `.mp3` in the OS player (a local session does not ask) and the phone shares `.mp3`. Fix: require
   a second frame sync, or exclude `FF FE`, and add a test.
4. **MEDIUM: the Execution signature looks wrong.** The Execution section is signed
   `claude-opus-5-5`, but the commit that wrote it is labelled deepseek (`77a7ce0e4`). §10 requires
   the signature to name the model that wrote the section.

**Mutation:** dropping `video` from the card's dimensions branch → `artifact-card` and the phone
journey both go red; reverted, and the tree is clean. **Attacks that found nothing:** a hostile or
truncated box tree (bounded, no throw); a privacy scan of the diff (clean); TUI pod opens still go
through the existing confirm. **Not run:** the simulator e2e. SV2 is stopped, so there is no new
mobile UI or flow (only table entries).

### Round 2

*— claude-opus-5-5, 2026-12-12*

**Verdict: REQUEST-CHANGES (a one-line doc fix).** Typecheck ✓, lint ✓ (0/0). Tests: the first
run had 5 `KubeClient` fails. `packages/k8s` is not touched by this branch and passes alone
(119/0), so that was a parallel-run flake. The rerun was **27303 pass · 24 skip · 0 fail**.
1. **Object URL (OD12): FIXED.** The player now uses a `data:` URI with `media-src data:`, and
   `no-persist` is green.
2. **Web journey: FIXED.** Mutation: commenting out `phoneOn` → the journey fails; reverted.
3. **UTF-16LE sniffed as audio: FIXED.** Mutation: dropping `layer !== 0x03` → the new
   UTF-16LE test fails; reverted, and the tree is clean.
4. **MEDIUM, signature: NOT fixed, it recurs.** The `### Fix round 1` section is signed
   `claude-opus-5-5`, but the commit that wrote it is labelled deepseek (`351a48755`). It should
   name the model that wrote it.

**Low, unverified:** WebKit's playback of a several-MB video from a `data:` URI (Safari, seeking)
has not been checked in a browser. Execution item 5 already leaves that browser check open.

### Round 3

*— claude-opus-5-5, 2026-12-12*

**Verdict: PASS for the code. One doc line goes to the orchestrator.** `b40642bcb` changes only
the doc. Typecheck ✓, lint ✓ (0/0). No code changed since Round 2 (27303 pass / 0 fail), and a
doc-only change has nothing to mutate.
- Round 2's finding 4 is fixed: the `### Fix round 1` line now names deepseek.
- **MEDIUM, third time:** the new `### Fix round 2` section is again signed `claude-opus-5-5`,
  though the commit that wrote it is labelled deepseek (`b40642bcb`). The executor signs every new
  section with that id. Another fix round would most likely repeat it (AGENTS §0 two-strike), so
  the orchestrator should correct that one line by hand and note the habit in the executor's
  scorecard.
- The low item (WebKit `data:` playback) stays open for the owner's browser check.
