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
2. **Poster in the row, play in the viewer; no player in the transcript row.** No
   autoplay ever, muted or not (D10 "nothing opens by itself", `present.ts:5-6`;
   `mediaPlaybackRequiresUserAction: true`, `artifact-viewer.ts:131`). So Reduce
   Motion has nothing to gate and long transcripts hold thumbnails only. A muted
   inline loop for short clips is left as debt (Review), reopened only on the owner's ask.
3. **Container sniff, not codec gating:** `ftyp` brands → `video` (mp4/m4v/mov) or
   `audio` (`M4A `), plus `ID3`/MPEG-frame → `audio/mpeg`, `RIFF…WAVE` →
   `audio/wav`. WebM/MKV/AVI stay `other` (a file). An undecodable codec inside a
   `video` still has Share in the viewer.
4. **Audio in the same slices** (same sniff, same viewer; WebKit renders an audio
   document with native controls): it is nearly free.
5. **Web: `<video controls preload="metadata" playsinline>` on a `blob:` URL of the
   sha-verified bytes**, opened on tap above 5 MiB; CSP gains `media-src blob:` only.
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
native controls carry VoiceOver. Maestro flow `61-video-artifact.yaml` (pattern of
`36-preview-cards.yaml`): present → poster visible → tap → viewer → play →
screenshot; Share present.

**SV3 `feat/video-web` (S).** `mediaMetaOf(row)` beside `imageMetaOf`; a block with
`<video>`/`<audio controls preload="metadata">` on `URL.createObjectURL` of the
verified bytes, revoked on unmount; ≤ 5 MiB read with the row, larger on tap;
download link with the mime extension; Caddyfile CSP += `media-src blob:`.

### Files

SV1: `packages/protocol/src/artifact.ts` · `packages/core/src/artifact-kind.ts` (+
`media-sniff.ts`) · `packages/core/src/artifact-card.ts` ·
`packages/daemon/src/artifact-store.ts` (+ the sink type) ·
`packages/tools/src/present.ts` (pass `durationMs`) ·
`packages/tui/src/artifact-open.ts` · `apps/mobile/src/artifact-cache-store.ts`,
`artifact-viewer.ts`, `gallery-layout.ts` (table entries) · `changelog.d/session-video.added.md`.
SV2: `apps/mobile/src/artifact-preview.ts`, `artifact-viewer.ts`,
`screens/artifacts/PdfViewer.tsx` → `FileViewer.tsx`, `ArtifactViewerModal.tsx`,
`apps/mobile/e2e/flows/61-video-artifact.yaml`. SV3: `apps/web/src/visual-web.ts`,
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
  only that uri, `mediaPlaybackRequiresUserAction: true`); the WebKit probe
  (first frame, `play()` without a gesture refused); Maestro flow 61 with
  screenshots; measure time-to-first-frame over the relay (72 KB and a 5 MiB clip).
- **Journey (SV1+SV2):** the real daemon presents a fixture MP4 → a fake phone
  client (its real `initialize`) lists a meta with kind `video`, reads it, sha
  matches, its open target is the `media` viewer. Crosses: forward-compat narrowing
  (older client → `other`), persistence of the meta in the store seed.

## Execution

*(empty — eval; filled per slice once promoted)*

## Review

*(pending — fresh-context review of this plan before SV1)*
