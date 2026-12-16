# feat/live-video-hd — «Qualità: Automatica / Alta definizione» for the live Mac video

> **Status:** implementation (APPROVED — orchestrator, owner-delegated) → execution
> **Branch:** `feat/live-video-hd`
> **Size:** M · **Blast:** cross-module (Mac helper stream policy, Go media sidecar, an additive signalling field daemon/client, mobile) · **Suited:** Sonnet exec, Opus fresh-context review
> **Changelog:** `changelog.d/live-video-hd.added.md`

## Context

*— claude-opus-5-5, 2026-12-16*

Owner 2026-12-16: «oggi la risoluzione video è bassissima, voglio alta
definizione (o quantomeno la possibilità di scegliere l'alta definizione)»,
then «Sì, subito» to a phone choice **«Qualità: Automatica / Alta definizione»**
for the live Mac video (today's lease stream, `session/desktop_live_start`;
later reused by eval/live-watch-only).

Why it is blurry today (verified on `main` @ df948a967):

| Cap | Value | Where |
|---|---|---|
| Longest edge of the encoded window | 1440 px (fallback 1280) — a Retina window is ~3000 px | `native/desktop-mac/Sources/TentacleDesktop/KeyframePolicy.swift:37-38`, applied at `Stream.swift:175,225` |
| Encoder target / clamp of the peer's estimate | 6 Mbit/s, min 1 | `Stream.swift:25-28`, clamp at `Stream.swift:325` |
| The SAME cap in the Go sidecar's GCC estimator (the helper's clamp is not the only one) | initial 6, min 1, max 6 Mbit/s | `native/media-sidecar/bitrate.go:14-18`, `session.go:475-478`, `clampTarget` `bitrate.go:25`, `session.go:649` |
| Starting QP floor | 38 — chosen so a full-res 1440 px IDR fits 150 KB (200 ms at 6 Mbit/s) | `KeyframePolicy.swift:40-47`, installed at `Stream.swift:195`; budget `KeyframePolicy.swift:25,85-88` |
| Half resolution on start/resume | 1.0 s at scale 0.5 | `KeyframePolicy.swift:34,97-102,176` |
| Codec | H.264 Constrained Baseline, hardware only | `Stream.swift:655,682`; sidecar offers only H.264 `42e01f` (`session.go:52,128-130`, `reasonNoH264` `session.go:377`); the phone pins H.264 (`apps/mobile/src/desktop-live-page.ts:145-148`) |

Other ends checked:
- **Windows helper:** has no live stream at all (only `Shot`, `native/desktop-win/src/protocol.rs:74`); nothing to change there.
- **Phone:** a WKWebView `<video>` with `object-fit:contain` and no zoom (`desktop-live-page.ts:180`; `screens/DesktopLiveView.tsx` is 76 lines with no pinch); it already reports the decoded size (`desktop-live-page.ts:154-156` → `desktop-lease-view.ts:496-497`). So on the phone, pixels above the panel size only show in landscape (an iPhone panel is up to ~2800 px on its long edge). The QP floor and the bitrate cause most of the blur on text, more than the 1440 cap does. This is why HD caps the edge at 2560 rather than going fully native (below).

**Repro (for a feat: the capability is missing):** `rg -n "quality" packages/protocol/src/desktop.ts native/desktop-mac/Sources/TentacleDesktop/Protocol.swift native/media-sidecar/framing.go` → no match (2026-12-16): no request can ask for anything but the caps above. The executor's first Execution step re-measures the baseline (E1).

## Implementation

*— claude-opus-5-5, 2026-12-16*

### Load-bearing assumption

**An extra member on every hop is ignored by an older peer, so an old peer streams "auto" unchanged.** Each hop already ignores unknown members:
- the protocol params are a plain (strip) `z.object` (`packages/protocol/src/desktop.ts:146-150`);
- the helper decodes named members only ("Unknown members are dropped", `Protocol.swift:110`, decode `:146-170`);
- the sidecar's ctrl decode is a strip decode ("Unknown members are ignored", `framing.go:130-138`).

So the request needs no protocol bump and no `protocol.d/` note (AGENTS §7 forward compat: fields are free).

### Preconditions

- The whole path, in order:
  - the phone (`desktop-lease-view.ts:83,457`);
  - `RemoteSession.desktopLiveStart` (`packages/client/src/remote-session.ts:1317-1321`);
  - `RemoteClient.desktopLiveStart` (`remote-client.ts:2173-2178`);
  - the daemon `Method.DesktopLiveStart` (`packages/daemon/src/connection.ts:850-856`, device-only, `requireDesktopDevice`);
  - `HostedSession.desktopLiveStart` (`hosted-session.ts:5437-5448`);
  - `DesktopPort.liveStart` (`desktop-port.ts:40`);
  - `tools/desktop.ts:780-805`, which calls the helper `stream_start {token, offer, ice?}`;
  - the helper `main.swift:191-200`, then `LiveStreams.start` (`LiveStreams.swift:114`);
  - `SidecarLiveStream`, which builds `StreamPipeline(...)` with default caps (`LiveStreams.swift:427`);
  - the sidecar ctrl `offer` (`Sidecar.swift:61-62`).
- The latest start wins on a lease (`desktop-port.ts:36-39`). Switching quality mid-view is a new offer with the new field, and it reuses the existing restart path.
- The encoder bitrate per scale and the IDR budget both follow `targetBitrate` (`Stream.swift:494-497`, `KeyframePolicy.swift:85-88`). So raising the target scales the IDR budget by itself: 200 ms at 20 Mbit/s = 500 KB.
- §7 trust: the field comes only from an authenticated paired device (`connection.ts:853`). It selects among caps the HELPER owns; it carries no number the helper obeys blindly. No pod is involved and no approval is created, so no §7 trust rule is weakened.

### Orchestrator decisions

(The owner delegated these; each pick is recommended.)

1. **Wire shape:** `quality?: "auto" | "hd"` on `DesktopLiveStartParams`. `DesktopLiveStartResult` gains `quality?: "auto" | "hd"`, which is what the helper ACTUALLY applied. The helper returns `{answer, quality}`. A missing result `quality` means `auto` (an older daemon or helper). Every decoder maps an unknown or missing request value to `auto`. It is a named profile, never raw numbers: the helper keeps authority over its caps.
2. **The HD profile** (pure, in `KeyframePolicy.swift`, a `StreamProfile` struct with `.auto` = today's constants byte-for-byte):
   - **maxEdge 2560** (the fallback edge is 2048);
   - **target and max 20 Mbit/s, min 1**;
   - **start QP floor = the lowest floor whose full-res IDR fits the 500 KB budget on the E9 page at 2560**, picked by the existing sweep (`KeyframeBudgetTests.swift:19-20,57-65`) and run on the second test Mac; the expected value is in the 20s;
   - **half-res start/resume: none** (scale 1.0). At 20 Mbit/s the budget absorbs a full IDR, and the learned floor still protects the budget.

   Why 2560 rather than native: the phone panel's long edge is ≲2800 px and there is no zoom, so native (~3000+) costs bitrate and encoder time for pixels the phone cannot show. If E1 shows a ~3000 px window at 2560 still blurry in landscape, raise the cap to 3200 and record it in Execution.
3. **HEVC: not in this task.** It would need three ends at once:
   - the sidecar registers only H.264 and refuses an offer without it (`session.go:52,128,377`);
   - the phone pins H.264 (`desktop-live-page.ts:145-148`);
   - the encoder is H.264-only (`Stream.swift:655`).

   The blur's causes are the QP floor and the bitrate, and both are fixed here. HEVC becomes a follow-up only if E3 shows HD at 20 Mbit/s still blurry or over budget.
4. **Slow or relayed path:** the sidecar's GCC limit and clamp become per-session (`maxBps` from the profile; HD is 20 Mbit/s with an initial 6 Mbit/s, so GCC ramps up instead of bursting). **When the selected ICE pair is a relay (TURN), the session's max falls back to the auto max (6 Mbit/s)** (pion `ICETransport().OnSelectedCandidatePairChange`). The edge and the floor stay HD, the floor learns, and GCC can still go as low as 1 Mbit/s. So HD degrades and never stalls.
5. **Persistence: one global phone setting.** It is not per Mac: the right quality depends on the network path, not on which Mac, and a global setting matches the existing settings-store pattern (`apps/mobile/src/photo-settings-store.ts:1-30`). It is a versioned `{v:1, liveQuality}` record behind `SecureKV`. An absent, unknown or unreadable record reads as `auto`, and an unknown `v` is never overwritten.
6. **Where the switch lives (the mockup recommendation):**
   - **A (recommended):** a text control in the live view's own controls, «Qualità: Automatica ▾ / Alta definizione». Changing it restarts the stream with a new offer. A status line under the video shows what the phone actually got: «HD · 2560×1600» or «Automatica · 1440×900». It reads the result's `quality` and the decoded `size`, so it is text, not colour.
   - **B:** a row in Settings → «Video live», plus a read-only status line in the view.

   A is recommended because the owner wants to choose while watching, and it is the one place to see the effect. The owner picks before merge.

### Design

- **Helper (Swift):**
  - `StreamProfile { maxEdge, fallbackEdge, targetBps, minBps, maxBps, startQpFloor, halfResSeconds }` with `.auto` and `.hd`, plus `func streamProfile(_ raw: String?) -> StreamProfile`, where anything but `"hd"` gives `.auto`;
  - `keyframeDecision` takes the `halfResSeconds` (or the profile), and with 0 the start/resume decision is scale 1.0;
  - `HelperRequest.quality`, decoded at `Protocol.swift:146-170`;
  - `LiveStreams.start(... quality:)` → `StreamPipeline(profile:)` replaces the defaults at `Stream.swift:174-175,195`, and `setTargetBitrate` clamps to the profile (`Stream.swift:325`);
  - `offerCtrlMessage` adds `"maxBps"` only for HD, so an auto stream's frame stays exactly today's;
  - the reply adds `"quality": profile.name`.
- **Sidecar (Go):** `ctrlIn.MaxBps`, clamped to `[maxTargetBps, 25_000_000]`; 0 means today's behaviour. It is per-session in `clampTarget` and in the GCC options, with the relay fallback (decision 4).
- **Protocol / daemon / client:**
  - the optional fields (decision 1) are passed through `connection.ts` → `hosted-session.ts` → `desktop-port.ts` → `tools/desktop.ts`, where `quality` is sent only when it is `"hd"`;
  - the result is `quality: result.quality === "hd" ? "hd" : "auto"`;
  - the fields are added to `remote-client.ts` / `remote-session.ts`.
- **Mobile:**
  - `live-quality-store.ts` (pure) + `live-quality-expo.ts`;
  - `desktop-lease-view.ts` passes the setting into `desktopLiveStart` and exposes `quality` + `size`;
  - a pure `live-quality-view.ts` builds the label («HD · W×H» / «Automatica · W×H», IT/EN), following AGENTS §7 "logic in pure modules";
  - `DesktopLiveView.tsx` renders the control (variant A).

### Files

In dependency order:
1. `packages/protocol/src/desktop.ts`;
2. `native/desktop-mac/Sources/TentacleDesktop/{KeyframePolicy,Stream,Protocol,LiveStreams,Sidecar,main}.swift`;
3. `native/media-sidecar/{framing,bitrate,session}.go`;
4. `packages/tools/src/desktop.ts`, `packages/daemon/src/{desktop-port,hosted-session,connection}.ts`;
5. `packages/client/src/{remote-client,remote-session}.ts`;
6. `apps/mobile/src/{live-quality-store,live-quality-expo,live-quality-view,desktop-lease-view}.ts`, `apps/mobile/src/screens/DesktopLiveView.tsx`, plus the Settings row only if the owner picks B;
7. `changelog.d/live-video-hd.added.md`.

No `protocol.d/` note: the change is additive (load-bearing assumption above).

### Failure modes

| Case | Convergence |
|---|---|
| An older daemon | It strips `quality` and returns no `quality`, so the phone shows «Automatica · W×H» and the switch is honest. |
| An older helper | It ignores the member and replies without `quality`, so the daemon reports `auto`. |
| An older sidecar | It ignores `maxBps`, so GCC stays capped at 6 Mbit/s. The HD edge and floor still apply. Accepted: the helper and the sidecar ship together in one bundle. |
| An unknown or garbage `quality` | `auto` on every decoder (tested). |
| A TURN or slow path | Max 6 Mbit/s on a relay pair, and GCC goes down to 1 Mbit/s. The floor learns from oversize IDRs (`KeyframePolicy.swift:155-160`). Measured in E4: no stall. |
| The encoder refuses 2560 | `encoder(scale:1)` fails (`Stream.swift:227-231`), so the stream retries at `fallbackEdge`, then at auto. The `stream_start` reply names the REQUESTED profile (it is sent before capture), so right after the encoder settles the helper emits a `stream` event, state `format`, with the REAL `quality` + encoded `width`/`height`. It rides the existing lease-view `live` member (additive) and the phone's status line prefers it over the start reply. So the phone never keeps «HD» over an auto stream (a short window between the answer and the event shows the requested one). |
| The phone's decoder refuses the size or level (the offer is `42e01f`, level 3.1) | Today 1440 px already exceeds level 3.1 and plays, so this is expected fine. E5 checks 2560 on the phone. If it fails, the sidecar advertises `42e034` for HD. |
| The quality is switched mid-stream | A new start, and the latest wins (existing path). The old stream is stopped. |
| A store read or write error | Read → `auto`. A write rejects, so the choice is kept in memory for this run. |

### Tests

Red before green, each shown failing first.
- **Swift, pure** (a new `StreamProfileTests`, in the style of `KeyframePolicyTests`):
  - `.auto` equals today's constants (1440/1280/6M/1M/6M/38/1.0);
  - `.hd` equals the new caps;
  - `streamProfile(nil|"x"|"AUTO"|"")` gives `.auto`;
  - start/resume with HD is scale 1.0;
  - `decodeRequest` carries `quality`;
  - auto's `offerCtrlMessage` has no `maxBps`.
  - Mutation: map an unknown value to `.hd` → red.
- **Swift budget:** `KeyframeBudgetTests` gets an HD case: every IDR at the HD start floor on E9 at 2560 fits 500 KB.
- **Go:**
  - `maxBps` parse and clamp;
  - 0 gives today's 6M;
  - a relay pair gives the auto max (fake estimator, `session_test.go:937` style).
- **TS:**
  - `packages/tools/test/desktop-live.test.ts`: `"hd"` reaches the fake helper; `auto` or absent sends no member; a helper reply without `quality` gives `"auto"`;
  - `packages/daemon/test/desktop-live-rpc.test.ts`: the params pass through, and an old client (no field) gives `auto`;
  - `apps/mobile/test/`: the store's fail-safes, the view label, and `desktop-lease-view` sends the stored choice.
- **Journey** (AGENTS §8): the phone, faked at `RemoteClient` with its real `initialize`, chooses HD, through the real daemon `Connection`, to the fake helper backend. It asserts the helper got `quality:"hd"` and the phone label reads «HD · …». An old-peer variant: the fake helper drops the member, and the label reads «Automatica».

## Execution

*— claude-sonnet-5-5, 2026-12-16*

**Load-bearing check (re-run): holds.** `DesktopLiveStartParamsSchema` is a strip `z.object`, `Protocol.swift` decodes named members only, `ctrlIn` in `framing.go` is a strip decode. No `protocol.d/` note needed (additive).

**Repro (capability missing):** `rg -n "quality" packages/protocol/src/desktop.ts native/desktop-mac/Sources/TentacleDesktop/Protocol.swift native/media-sidecar/framing.go` → no match before the change.

### As built (dependency order)
1. **Protocol** `packages/protocol/src/desktop.ts`: `DesktopLiveQualitySchema` (`auto|hd`), optional `quality` on the params and on the result, both with `.catch(undefined)` so an unknown value reads as absent = auto. `protocol.json` regenerated (`bun run schema:export`).
2. **Helper (Swift)**: `StreamProfile` `.auto`/`.hd` + `streamProfile(_:)` in `KeyframePolicy.swift`; `keyframeDecision(..., halfResSeconds:)` (default = today's 1.0; 0 ⇒ scale 1.0 at start/resume); `StreamPipeline(profile:)` (edge, target, min/max clamp, start QP floor from the profile, encoder-refusal steps down HD → fallback edge → auto, `appliedProfile`); `HelperRequest.quality`; `LiveStreams.startStream(quality:)`; `offerCtrlMessage(maxBps:)` only for HD; the `stream_start` reply adds `quality`.
3. **Sidecar (Go)**: `ctrlIn.MaxBps` → `resolveMaxBps` (0 ⇒ 6M, clamp `[6M, 25M]`); per-session GCC max + `clampTargetMax`; `OnSelectedCandidatePairChange` sets `relayed`, which drops the ceiling to 6M.
4. **TS**: `tools/desktop.ts` sends `quality` only for `"hd"`, reports the HELPER's reply (missing/garbage ⇒ `auto`); pass-through in `desktop-port`, `hosted-session`, `connection`, `remote-client`, `remote-session`.
5. **Mobile**: `live-quality-store.ts` (versioned `{v:1, liveQuality}`, fail-safes) + `live-quality-expo.ts` + pure `live-quality-view.ts`; `desktop-lease-view.ts` (`liveQuality` dep, `setLiveQuality` restarts the stream, `quality`/`appliedQuality` on the live view); `DesktopLeaseBanner.tsx` renders variant A (two text buttons with ✓ + a status line); wired in `session-screen-controller.ts` and `App.tsx`.
6. Fragment `changelog.d/live-video-hd.added.md`.

### E2 — the HD floor (this Mac, hardware encoder, E9 page → 2560 px, 20 Mbit/s, budget 500 KB)
`HDSWEEP` worst IDR per floor: 0/14/18 → 501 195 B at the start IDR (over by 1 195 B), **22 → 477 069 B (fits)**, 26 → 383 919, 30 → 300 022, 34 → 236 154. Lowest fitting floor = **22** → `HD_STREAM_START_QP_FLOOR = 22`. `testEveryKeyframeFitsTheBudgetAtTwentyMegabitsHd` is green at 22 (and the sweep shows it red at ≤18, so it is non-vacuous by data). Margin at 22 is 4.6 %; the learned floor covers the rest. (Run on the executing Mac, not a second test Mac.)

### Tests / evidence
- Swift: `StreamProfileTests` (7), `LiveStreamsTests` (+1, 17 total), `KeyframeBudgetTests` (HD case + sweep), `IceTests`, `StreamLifecycleTests` all green.
- Go: `maxbps_test.go` (4 tests) green. `TestIceServersFromFilter` (ice_test.go:53, `Credential` nil vs `""`) FAILS in the whole package; it is in code this task does not touch (`ice_test.go`, `iceServersFrom`) — not verified against `main` (no checkout allowed here).
- TS: `desktop-live.test.ts` (+2), `desktop-live-rpc.test.ts` (+1), `desktop-lease.test.ts` (+1), `desktop-tools-wiring.test.ts` (one expectation gains `quality:"auto"`), the new **journey** `packages/daemon/test/desktop-live-hd-journey.test.ts` (3: HD reaches the helper and reads back; old helper ⇒ `auto`; unknown quality ⇒ auto end to end) all green; protocol suite green after regenerating `protocol.json`.
- Mobile: `apps/mobile/test/live-quality.test.ts` (13) green; run with `bun test --tsconfig-override tsconfig.json …` because this worktree has no `@tentacle/*` workspace symlinks for `apps/mobile` (environmental; the existing `desktop-live-model.test.ts` fails identically without it).

### Mutations (all red, all reverted)
- Swift: unknown value → `.hd` ⇒ `testOnlyExactHdSelectsHd` red (5 failures).
- Go: ignore `relayed` in `ceiling()` ⇒ `maxbps_test.go:67: relayed target = 20000000, want 6000000`.
- Daemon: drop `quality` in `connection.ts` (+ report the request instead of the reply in `tools`) ⇒ journey, rpc and tools tests red (3 fails).
- Mobile: report the asked quality instead of the Mac's reply ⇒ the older-daemon test red.

### Drift from Implementation
- **Reply `quality` is the profile the helper STARTED with, not the encoder's final word.** Capture starts after the answer (`LiveStreams.connected` → `startCapture`), so an HD encoder refusal (`StreamPipeline.start`) falls back to the HD fallback edge / auto AFTER the reply already said `hd`. The phone's status line still shows the decoded size, so the truth is visible; making the reply fully honest needs an encoder probe before the answer (not done; hardware H.264 accepts 2560 on every supported Mac, so I left it). Flagging for Review.
- `LiveStreamFactory`/`LiveStreamHandle` gain a profile-aware `make` / `start(…maxBps:)` with extension defaults, so the existing fakes keep compiling.
- Italian labels (owner's) with an `en` option in the pure view; the app has no i18n, the banner passes the default `it`.
- Mobile typecheck (`tsc -p apps/mobile`) cannot run here (mobile deps not installed); root `tsc --noEmit` shows no error in any touched TS file.

### Owner's pick (2026-12-16)

**Variant A** (the switch in the live view's controls): «A per ora (quantomeno per vedere la differenza senza dover passare dalle impostazioni, in futuro forse switcheremo a B)». A is what is built; B (a Settings row) may come later and would reuse the same store and view-model. Marked in the mockup folder.

### Second pass (claude-sonnet-5-5, 2026-12-16)

- **E0 DONE.** Mockups A (consigliata) and B, Italian, light and dark, meaning by text and ✓ only, in `.tentacle/mockups/live-video-hd/` (`index.html`, inlined snapshot `index.inline.html`). Not versioned (gitignored).
- **Gap 3 (Review round 2, item 3) FIXED, not accepted.** After the encoder settles, `StreamPipeline.start()` calls `onFormat(profile.name, w, h)`; `LiveStreams` emits a `stream` event with state `format` + `quality` + `width`/`height` (current generation only); `tools/desktop.ts` keeps it on the stream entry and `liveOf` puts it on the lease view's `live` (`quality`, `width`, `height`, optional, additive, `.catch(undefined)`); the phone's `appliedQuality` = `live.quality ?? the start reply's`. The failure-mode row is amended to match. A short window between the answer and the event still shows the requested profile.
  - Red/green and mutations: Swift `testTheEncodersRealFormatIsReportedForTheCurrentGenerationOnly` + a byte-for-byte `encodeEvent` case (swift test 53/0); mutation «always report hd» ⇒ red. tools `format reports the encoder's REAL profile…` (752 pass incl. protocol); mutation `entry.quality = "hd"` ⇒ red. mobile `the encoder's reported auto overrides the start reply's hd` (14/0); mutation (ignore `live.quality`) ⇒ red. `protocol.json` regenerated. All mutations reverted.
- **E1/E3/E4: NOT RUN — blocked on the second test Mac.** Built there (helper + sidecar, this branch), but `probe` answers `grants: {accessibility:false, screenRecording:false}` and `state: locked` (`CGSSessionScreenIsLocked = 1`; the freshly built ad-hoc helper has no grant, TCC keys it to its hash). TCC was not bypassed. No `sudo -n` there, so E4 would use a sidecar-level cap. Owner: unlock that Mac and run `--setup` of the freshly built helper in its GUI session (grant Screen Recording + Accessibility), then these three steps run.

### E1 / E3 / E4 on a second test Mac (claude-sonnet-5-5, 2026-12-16)

Rig: the real helper + sidecar (built from this branch) driven over the D1 wire by a pion receiver (`lvprobe`, not versioned: `.tentacle/tmp`). It arms a lease on a harmless window (a tiny AppKit app with 2000 lines of text that scrolls at 30 fps, 1500×932 pt = 3000 px wide Retina: the WORST case for bitrate), offers H.264 `42e01f` with transport-cc + NACK, and measures the RTP it gets. The link is a UDP proxy on loopback with a token bucket and a 150 ms drop-tail queue (no `sudo` there). Visual: the first 300 decoded frames of each stream (`mockups/live-video-hd/e3/`).

| | auto (2 runs) | HD (2 runs, after the sampler fix below) |
|---|---|---|
| Encoded size (reported by the new `format` event) | 1440×895 | 2560×1591 |
| First IDR | 44.4 / 44.7 KB (half-res start), next IDR 122 KB | 562.5 / 558.6 KB (budget 500 KB: +12 % on this content; the E2 sweep was 477 KB on the E9 page) |
| Time to first frame (from `stream_start`) | 586 / 580 ms | 778 / 773 ms |
| Steady bitrate | 5.55 / 5.64 Mbit/s (cap 6) | ramps 5.6 → ~19.5 Mbit/s in ~15 s; mean over s≥3 of 40 s: 16.8 / 16.8 |
| CPU (ps cputime Δ, % of one core) | helper 22.6 / 22.2 · sidecar 9.4 / 9.1 | helper 31.6 / 32.2 · sidecar 15.1 / 15.2 |
| Longest gap between frames | 156 / 155 ms | 115 / 87 ms |

Visual: at the same text, HD has 1.78× the pixels per glyph (2560 vs 1440 px wide) and the strokes are visibly crisper; auto is soft at the glyph edges. The status line truth is also confirmed live: the helper's `format` event reported `auto 1440×895` and `hd 2560×1591` (gap 3 end to end).

**Bug found by E3 and fixed (Go).** Before the fix HD stayed at 5.65–5.77 Mbit/s for 70 s: `bitrateSampler.sampleOnce` re-clamped the session's estimate to the AUTO ceiling (`clampTarget`, 6 Mbit/s), so `maxBps` never took effect past the sampler. The unit tests of `maxBps` covered the estimator, not the sampler. Now `clampTargetMax(target(), hardMaxTargetBps)`. Red/green: `TestSamplerPassesAnHdTargetAboveTheAutoCeiling` (red: `sampleOnce = 6000000, want 15000000`); live: HD now reaches ~19.5 Mbit/s.

**E4: NOT OK for HD (open, owner's call).** Schedule: unlimited to 12 s, link 4 Mbit/s at 14 s, 1.5 Mbit/s at 28 s, unlimited at 42 s.
- auto: the sender backs off within ~4 s (offered ~2 Mbit/s), longest gap 407 / 724 ms, recovers after the release. Acceptable.
- HD with the default NACK: **the sender keeps offering ~26 Mbit/s for 28 s** (the encoder's 20 + retransmissions), the receiver gets 0.1–4 Mbit/s, longest gap 1.5–3.8 s. A debug build of the sidecar showed GCC's estimate frozen at exactly 18.78 Mbit/s for 20 s while RTCP kept arriving. Same with 1 NACK per packet (so it is not the receiver's NACK repeats).
- HD with NACK NOT negotiated: the offered rate follows the cap within ~1 s (3.9 then 1.45 Mbit/s received), longest gap 747 ms, and it ramps back to 19.5 Mbit/s 14 s after the release. So HD itself is fine; the failure is NACK retransmission + a GCC estimator that stops moving under heavy loss (cause not proven; likely upstream in pion's feedback adapter).
- Tried and removed: a receiver-report loss guard in the sidecar capped the target but the offered rate stayed 26 Mbit/s (retransmissions), so it was not shipped.
- Caveats: the receiver is pion (the phone's WKWebView NACKs differently), the proxy's drop-tail is harsher than a real buffer, and a 4× drop is the worst case. E5 on the phone is the real check. Options for the owner: (a) accept and watch E5, (b) not negotiate NACK for HD (PLI only), (c) pace/limit retransmissions to the estimate, (d) lower the HD ceiling.
- Flake: 1 of 6 early runs of auto got no first frame in 10 s (a restart 2 s after a stop); not reproduced in the 8 later runs.

### E4 follow-up: option (c) + loss guard, measured (2026-12-16)

Orchestrator decision: (c), resends paced to the estimate. The second test Mac was unlocked afterwards (a keep-active loop there). Same rig and schedule as the first E4 (unlimited to 12 s, 4 Mbit/s at 14 s, 1.5 Mbit/s at 28 s, unlimited at 42 s; 150 ms drop-tail proxy). HD, NACK on, all runs:

| Build | Offered rate during the cap | Longest gap |
|---|---|---|
| before (first E4) | ~26.5 Mbit/s for 28 s | 1.5–3.8 s |
| (c) resend limiter + TWCC stamper moved inside the responder | ~23.5 Mbit/s for 28 s (the 19 Mbit/s media + a quarter of it in resends) | 2.8 s |
| (c) + loss guard (final) | ≤ 1 s after onset: 0.8–1.1 Mbit/s, then 1–2.8 Mbit/s (always under the 4 / 1.5 cap) | **821 / 846 ms** (two runs) |

- **Final E4 numbers (HD, NACK on):** the offered rate is below the cap within ~2 s of each step (onset 14 s → 0.8 Mbit/s by 16 s; 28 s step → ~1.1 Mbit/s), no stall (longest gap 0.82–0.85 s ≤ 1 s), and 14 s after the release it is back to ~19.4 Mbit/s (≈ the GCC ramp; criterion «about 19.5»). It is conservative: it sits at 1–2.8 Mbit/s inside a 4 Mbit/s window (the guard only releases on clean reports, ~1 per second).
- **HD with 2 % random loss, no cap:** smooth: 30 fps, longest gap 108 ms; the bitrate plateaus at ~7 Mbit/s (6.1 mean over s≥3; pion's loss controller only increases below 2 % loss); with 0 % loss it reaches 17.2 mean. So NACK keeps ordinary loss smooth, and nothing in the new code caps it (the guard cuts only above 10 %).
- **Auto unchanged:** no cap: first access unit 44.6 KB then 122 KB, first frame 562 ms, 5.62 Mbit/s, longest gap 154 ms, helper CPU 22.5 % (before: 44.4 KB, 586 ms, 5.55–5.64, 156 ms, 22.6 %). Auto 2 % loss: smooth (gap 155 ms, 4.4 Mbit/s). Auto under the cap schedule: longest gap 505 ms (before 407 / 724 ms), settles at 1–3 Mbit/s.
- **Why a guard was needed, not just (c).** (c) alone left the media at the frozen GCC target. The freeze (estimate pinned at 18 784 055 bit/s for 20 s) depends on how late the feedback is: with the proxy queue at 40 ms instead of 150 ms the same HD stream followed both caps (longest gap 604 ms) with NACK on and no guard. pion's `FeedbackAdapter` keeps only 250 sent packets (~125 ms at 20 Mbit/s). Recorded in `docs/library-bugs.md`; not forkable. The TWCC reorder did not fix it (kept: it is correct, a resend should carry a fresh number).
- **Code (all in `native/media-sidecar/`):** `rtxlimit.go` (resends ≤ ¼ of the target, floor 200 kbit/s, burst 100 ms; media never limited; tests `rtxlimit_test.go`, mutation «never drop» red); `lossGuard` in `bitrate.go` fed by RTCP receiver reports in `session.go` (cap = base × (1 − loss) × 0.9 above 10 % loss, release ×1.25 per report below 5 %; tests `lossguard_test.go`, mutation «never cut» red); TWCC stamper registered inside the NACK responder.
- Option (b) (no NACK for HD) was not needed. Caveats as before: the receiver is pion, the link is an emulation, E5 on the phone is the real check.

### Not done / owner
- The simulator e2e gate was not run. E1/E3/E4 are in «E1 / E3 / E4 on a second test Mac» above (E0 done). E5 (live use on the iPhone) is the owner's; the task stays in `execution`.

Steps, in order:
- **E0, mockups:** A and B per `docs/MOCKUP-BRIEF.md` in `.tentacle/mockups/live-video-hd/`. Italian text, light and dark, meaning by text and glyph only (the owner is colour-blind). Mark A «consigliata». Hand over the inlined snapshots.
- **E1, baseline:** on a second test Mac, measure auto on a text-heavy window: IDR bytes, time to first frame, steady bitrate, helper CPU. This is also where to report a missing Screen Recording or Accessibility grant for the helper as one line for the owner, and STOP. Never write an address, user or path in this doc.
- **E2:** run the sweep at 2560 / 500 KB and set the HD start floor.
- **E3:** measure the same four numbers with HD, plus a visual on the same window.
- **E4:** HD over TURN, or with the link throttled: no stall, and the bitrate falls.
- **E5 (owner's live use):** on the iPhone, open a live view of a text window and switch Automatica → Alta definizione in portrait and landscape. Check the status line («HD · W×H») and the text sharpness. Report stalls or failures. The task stays in `execution` until this is recorded.

### Fix round 1

*— claude-code (claude-code_2-1-332_agent), 2026-12-16*

**No code change: I found nothing broken on the branch.** I re-checked the four
post-r2 commits on the orchestrator's list; each holds.

- **pion interceptor order (checked in the pinned module, `interceptor@v0.1.41`,
  `chain.go`): holds.** `BindLocalStream` wraps in registration order, so a
  later `registry.Add` is OUTER. The tree registers cc → playout → TWCC →
  `rtxLimiter` → NACK, so a resend meets the NACK responder first, then the
  limiter, then the TWCC stamper: a dropped resend never consumes a TWCC number
  and a delivered one carries a fresh one (`session.go:466-535`).
- **The limiter under loss: holds.** The bucket rate reads `targetBitrate()`
  (`rtxlimit.go:66,86`), which the guard already caps, so the resend allowance
  falls with the target instead of staying at ¼ of a frozen GCC estimate; media
  packets return before the bucket. No change.
- **RR guard false triggers: bounded.** The 200 ms step collapses a report burst
  into one cut; one >10 % report is 0.81× the target and one clean report
  releases it; 2 % loss never caps (`lossguard_test.go`). The conservative class
  is a real 100 %-loss interval (floor 1 Mbit/s, ~13 reports to climb back),
  which is what E4 measured on purpose. No change.
- **Forward compat of `format`: holds.** `desktop_lease` is display-class
  (`updates.ts:689`) with a strip payload; `quality`/`width`/`height` are
  optional with `.catch(undefined)`, so an older helper or daemon simply omits
  them. The daemon keys events on the token (`tools/desktop.ts:860-872`), so a
  stale `format` from a previous generation cannot reach a new stream. No
  `protocol.d/` note (additive).
- **gap-3 ordering (the one race worth ruling out): safe.** `onFormat` runs
  from `StreamPipeline.start()`, reached only on ICE `connected`
  (`LiveStreams.swift:315-326`) — after the `stream_start` reply, so the event
  can never beat the entry it belongs to.

Evidence: Go whole `native/media-sidecar` package green except the pre-existing
`TestIceServersFromFilter` (`ice_test.go:53`, `Credential: ""` vs `nil`;
`ice.go`/`ice_test.go` untouched by this branch). TS narrow: tools
`desktop-live` + mobile `live-quality`, `live-quality-wiring`, `pairing-guards`
→ 43/0; protocol `desktop-live`, client `desktop-lease`, daemon
`desktop-live-rpc`, mobile `desktop-live-model`, `desktop-lease-view` → 72/0.
Simulator e2e, re-run for the banner after the gap-3 mobile change:
`scripts/e2e-gate.sh <simulator> --only 51-desktop-control` →
`51-desktop-control PASS 140 s`, **GATE PASS — 1 passed, 0 failed**. No flow
drives the quality switch itself, so the feature's red/green stays with the unit
and journey tests. Swift unchanged since the gap-3 commit (its `swift test` is
in the verification pass above); privacy scan of the diff clean. No mutation to
show, because there was no fix.

Not run here: the full suite, the full typecheck/lint (the orchestrator's gate),
Swift, `apps/mobile` typecheck. **Observations, no change:** `a66191753` edits
`scripts/test/install.test.ts` — not this task's code, reads as another task's
gate fix on this branch (flagging, not reverting); and the low note from the
verification pass (GCC max fixed at `sessionMaxBps()` while the encoder ceiling
is `ceiling()`) still stands and is still harmless. E5 stays the owner's.

## Review

*— claude-opus-5-5, 2026-12-16* (fresh context; same model as the planner, different from the executor)

**Verdict: REQUEST-CHANGES.**

1. **HIGH — the «Qualità» switch is dead in the app.** `App.tsx:722` puts `liveQuality: LIVE_QUALITY` into `composeWiring(...)` (the `compose` member, `ComposeWiring.liveQuality`, `session-screen-controller.ts:469`), but `createSessionScreen` reads only `deps.liveQuality` (`session-screen-controller.ts:826,828`), and `App.tsx:2268-2317` never passes it at the top level. So the banner has no holder: `setLiveQuality` returns at once (`desktop-lease-view.ts:698`), the ✓ stays on Automatica, and every start is auto. Mutation: removing the holder in the controller (`:826`) leaves every mobile test green, so no test covers this wiring. Fix: pass it as `SessionScreenDeps.liveQuality`, drop the unused `ComposeWiring.liveQuality`, and add a controller-level test.
2. **HIGH — the gate is red.** `apps/mobile/test/pairing-guards.test.ts:65` ("only the wiring files import the Keychain") fails, because the new `src/live-quality-expo.ts` imports `expo-secure-store` and is not in the allowlist. Execution ran only `live-quality.test.ts`. Fix: add it to the list, with its comment line.
3. **MEDIUM — HD can still be claimed when it was not applied** (Implementation failure mode "The encoder refuses 2560 … never a silent HD claim"). `main.swift:202` replies `profile.name` before capture. The fallback to auto happens later, in `Stream.swift:233-247`, and `appliedProfile` (`Stream.swift:359`) is never read. So the phone shows «HD · 1440×…» while the stream is auto. The comment at `Stream.swift:146-149` claims the opposite. Either probe the encoder before the answer, or correct the plan and the comment and record the accepted gap.
4. **MEDIUM — after a failed write, the choice is not kept "for this run".** Each new session screen runs `liveQuality.load()` (`session-screen-controller.ts:828`), and that overwrites the holder's in-memory value with the disk value (`live-quality-store.ts:107-108`). Example: an unknown-`v` record (preserved) or a Keychain write error, then the user picks HD and opens another session. That session is back on auto, which breaks Implementation decision 5 and its failure-mode row. Fix: load once at launch (as `live-quality-expo.ts:9` says), or make `load` a no-op after `set`.

**Gate (narrow):**
- touched TS tests + protocol: 788 pass / 0 fail;
- `live-quality` + `desktop-live-model` + `desktop-lease-view`: 61 / 0;
- full `apps/mobile/test`: 7045 pass / **1 fail** (finding 2);
- `bun run lint` clean;
- `bun run typecheck` clean (it includes `tsc -p apps/mobile`, which contradicts Execution's "cannot run").

Not run: Go (`go test`, permission denied here), Swift, the simulator e2e gate, the full `bun run test`.

**Attacks tried:**
- The live-quality wiring from the app to the controller: broken (1).
- Mobile restart on a switch while a start is in flight: the existing `newerHolds` guard covers it, so this holds.
- Protocol: `.catch(undefined)` on a strip object; an old peer and garbage both give auto. This holds, and the journey covers it.
- The Go relay fallback: `ceiling()` and the pion handler are registered before SRD; the logic holds, and the handler wiring is not unit-tested.
- Privacy scan of the diff: clean.

**Executor:** the diff is clean and the drift is honestly flagged (3). But it claimed mobile was green from one test file, and it missed the App wiring.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-16*

- **1 FIXED.** `App.tsx` now passes `liveQuality: LIVE_QUALITY` to `createSessionScreen` (the `SessionScreenDeps` the controller reads); the unused `ComposeWiring.liveQuality` is gone. Test `apps/mobile/test/live-quality-wiring.test.ts` ("the banner's setLiveQuality reaches the holder"). Mutation: deleting the controller's pass-through (`session-screen-controller.ts:826`) turns it red (1 fail), reverted. Red on the pre-fix code: red too, but via finding 4's race (the screen's `load()` overwrote the pick); the test waits for that load, so after the fix it isolates the wiring.
- **2 FIXED.** `src/live-quality-expo.ts` added to the Keychain-importer list in `pairing-guards.test.ts` (with its comment); that file passes.
- **3 PARTIAL (accepted gap).** The reply to `stream_start` names the requested profile before capture starts, so an encoder step-down to auto is not reported to the phone: «HD» can show over an auto stream; the «W×H» is the real picture. The `Stream.swift` comment now says so (it claimed the opposite). Probing the encoder before the answer needs a new handle member and a Swift run; left to the owner's decision. Swift not built or run here.
- **4 FIXED.** `createLiveQualityHolder`: `load()` no longer overwrites a value chosen by `set()` in this run. Test "a failed write, then another screen's load(): still hd"; red before the fix, green after. Mutation: dropping the `chosen` guard turns it red (seen before the fix).
- Evidence: `bun test` of `live-quality-wiring`, `live-quality`, `pairing-guards`: 27 pass / 0 fail; `tsc -p apps/mobile` clean; biome clean on the 5 touched TS files. The simulator e2e gate was not run (no flow covers the quality switch).

### Round 2

*— claude-opus-5-5, 2026-12-16* (fresh context; a different model from the executor)

**Verdict: APPROVE** (scope: the round-1 fix diff, `git diff HEAD~1`). One gap stays open and is the owner's to decide (item 3).

1. **Fixed.** `App.tsx` now passes `liveQuality` to `createSessionScreen`, and the unused `ComposeWiring.liveQuality` is gone. Mutation: I removed the controller's pass-through (`session-screen-controller.ts:826`), and `live-quality-wiring.test.ts` turned red (1 fail). Reverted.
2. **Fixed.** `pairing-guards.test.ts` now lists `live-quality-expo.ts`. The full `apps/mobile/test` run is 7048 pass / 0 fail (it was 7045 / 1).
3. **Accepted gap, owner's call.** The phone can still show «HD» when the encoder stepped down to auto. The `Stream.swift:147-152` comment is now honest about it. But the Implementation failure-mode row "never a silent HD claim" was not amended, so the plan still promises something the code does not do. The owner either accepts the gap (then amend that row) or asks for the encoder probe before the answer. E5 is the place to watch for it.
4. **Fixed.** `load()` no longer overwrites a choice made in this run. Mutation: I dropped the `chosen` guard (`live-quality-store.ts:112`), and "still hd" turned red. Reverted.

**Regressions:** none found. If `set` runs before the first `load`, `set` wins, which is intended.

**Gate:**
- `bun run lint` clean;
- `bun run typecheck` clean, all six projects;
- the tree is byte-clean after the mutations.

Not run: the full `bun run test`, Go, Swift and the simulator e2e gate.

### Verification pass (post-r2 commits)

*— claude-code (claude-code_2-1-332_agent), 2026-12-16*

No code change: the plan's slices, review rounds 1–2 and the E4 fix are all in the
tree, and nothing here contradicted the code. This pass re-established the gate
evidence for the commits that no review had covered yet (gap-3 `format` event,
Go sampler fix, `rtxlimit.go` + `lossGuard` + TWCC move).

- **Load-bearing check (re-run): holds.** The request params stay a strip object
  (`quality: DesktopLiveQualitySchema.optional().catch(undefined)`,
  `packages/protocol/src/desktop.ts:60`), `HelperRequest` decodes named members
  only (`Protocol.swift:182`), `ctrlIn.MaxBps` is one more named member of a strip
  decode (`framing.go:142`). Additive: no `protocol.d/` note, `protocol.json`
  already regenerated (`json-schema` + `version` tests green).
- **Swift:** `swift test` → 195 tests, 2 skipped, 0 failures (stream profile,
  budget incl. the HD case, live streams incl. the `format` event).
- **Go:** `go test -race` on the new surface (maxBps / loss guard / sampler /
  RTX limiter / relay) green. The whole package has ONE failure,
  `TestIceServersFromFilter` (`ice_test.go:53`: got `Credential: ""`, wants
  `nil`): `ice.go`, `ice_test.go`, `go.mod` and `go.sum` are untouched by this
  branch, so main fails identically with the same pion — pre-existing, not this
  task's. Not fixed here (out of scope).
- **TS:** journey + rpc + tools + protocol (53) and the desktop-live wiring set
  (52) green; mobile `live-quality` + `live-quality-wiring` + `pairing-guards`
  (28) green.
- **Simulator e2e (regression, not the feature):**
  `scripts/e2e-gate.sh … --only 51-desktop-control` → `51-desktop-control PASS
  146 s`, **GATE PASS — 1 passed, 0 failed**. That flow drives the desktop lease
  banner this task changed (compact, expand to the live thumbnail, +10 min, Stop),
  so it guards the banner's new control + status line against a layout break. No
  flow exercises the quality switch itself (the fake helper answers no `quality`),
  so no red-on-base run exists for it: the red/green evidence stays with the unit
  and journey tests. E5 is still the real end-to-end check.
- **Mutations re-checked by this pass (all red, all reverted, tree byte-clean):**
  - Swift `streamProfile` unknown → `.hd`: `StreamProfileTests.swift:37` ×5 fails
    (`Optional("x")`, `"AUTO"` … each read as `hd`), 7 tests / 5 failures.
  - Go `allow()` always true: `rtxlimit_test.go:36 passed 2000 resends in 1 s` and
    `:52 an empty bucket let a resend through`.
  - Go `resolveMaxBps` → always 6 Mbit/s: `maxbps_test.go:25`
    (`resolveMaxBps(20000000) = 6000000, want 20000000`) and
    `TestSessionCeilingDefaultsHdAndRelayFallback:58 HD target = 6000000, want the
    estimate 15000000`.
  - Daemon pass-through drops `quality` (`connection.ts:855` → `undefined`):
    journey + rpc 11 pass / 2 fail (`quality reaches the port; absent or unknown
    is auto`).
- **Observation (low, left as is):** the session's ceiling is applied to the
  ENCODER target (`ceiling()` → `targetBitrate`), while pion's GCC max is fixed at
  `sessionMaxBps()` when the peer connection is built (`session.go:501`). On a
  relayed HD path GCC may therefore estimate above 6 Mbit/s; the media never
  follows it, because the encoder target is the only source. Harmless, and
  changing it would be a code change outside this pass.
- **Drift from Implementation:** none.
- **Still open:** E5 (owner's live use on the iPhone) and, for the reviewer, the
  four post-r2 commits above. The task stays in `execution`.

### Round 2 (re-run, HEAD 46ec050cd)

*— claude-opus-5-5, 2026-12-16* (fresh context; a different model from the executor)

**Verdict: APPROVE.** The latest commit (`git diff HEAD~1`) is doc-only: the executor's "no change" fix round. The only finding still open after my earlier Round 2 was item 3, the HD label over an auto stream. It was addressed in `68fff3e3d`, so that commit is what I verified.

- **Item 3: fixed.**
  - The helper now emits a `stream` event with `state:"format"` carrying the encoder's real profile and size (`Stream.swift` `onFormat`, current generation only, `LiveStreams.swift` `format`).
  - The daemon stores it on the lease view (`tools/desktop.ts` `liveOf` / `onHelperEvent`).
  - The phone prefers it over the start reply (`desktop-lease-view.ts:460`).
  - Mutations, both reverted:
    - phone ignores the report → `live-quality.test.ts` "the encoder's reported auto overrides the start reply's hd" red (13/1);
    - daemon stores `hd` regardless → `desktop-live.test.ts` "`format` reports the encoder's REAL profile" red (14/1).
- **Forward compatibility: holds.**
  - An older daemon fails to parse `state:"format"`: `parseDesktopEvent` returns null, so the event is ignored (main's `desktop-wire.ts:504-513`).
  - An older phone strips the new lease-view members.
  - Additive, so no `protocol.d/` note is needed.
- **Regressions: none.**
  - Switching quality mid-view can show the previous stream's reported quality for a moment, until the daemon's reset lease view arrives (a new start clears the report, as tested). Low, not a finding.
  - `a66191753` touches `scripts/test/install.test.ts` (a test-harness retry, not this task's code). Its rule is sound: it retries only a run that never reached the script's logic. Out of scope, low.

**Gate:**
- mobile `apps/mobile/test` 7049 / 0;
- tools + daemon journey/rpc + client lease + protocol + install 1932 / 0;
- `bun run lint` clean;
- `bun run typecheck` clean, all six projects;
- the tree is byte-clean after the mutations.

Not run by me: Swift, Go, the e2e gate. The verification pass and the executor recorded Swift 195/0, the Go new surface green, and `51-desktop-control` GATE PASS. E5 stays the owner's.
