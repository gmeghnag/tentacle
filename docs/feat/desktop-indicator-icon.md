# feat/desktop-indicator-icon — Menu-bar / tray icon: «anello del tempo»

> **Status:** implementation (APPROVED 2026-12-01, owner delegated the details)
> **Branch:** `feat/desktop-indicator-icon`
> **Type:** feat · **Size:** S · **Blast:** contained · **Suited:** Sonnet exec, standard Review (a visual check on real screenshots is part of «done»)
> **Changelog:** `changelog.d/desktop-indicator-icon.changed.md` — «The desktop indicator is now an icon: the tentacle mascot in a ring that empties with the lease time left (macOS menu bar and Windows tray), instead of the word "tentacle".»

## Context

*— claude-sonnet-5-5, 2026-12-01*

The macOS menu-bar item still shows the TEXT placeholder «tentacle» (`native/desktop-mac/Sources/TentacleDesktop/StatusItem.swift:31,44`; the active title is `▶ tentacle · App · m:ss`, `StatusModel.swift:53,65`). D3 S5 built the behaviour before the owner's visual pick and nobody applied it. The Windows tray uses the stock `IDI_APPLICATION` icon (`native/desktop-win/src/tray.rs:80`).

The pick (owner 30/11, `.tentacle/mockups/desktop-indicator/README.md:30`): **variant C «anello del tempo»** — icon only (~20 pt): the app's 9×9 mascot inside a ring that EMPTIES with the lease time left, a dot that ORBITS while acting; idle = mascot alone; stopped = mascot struck through (~10 s, then idle); app name and time ONLY in the menu (rows unchanged, `statusMenu`, `StatusModel.swift:77`). Constraints: template image (macOS tints it; the owner is colour-blind — never state by hue), crisp pixel art, redraw per second only while active, honour Reduce motion, no change to menu behaviour or stop paths (⌃⌥⎋, any input).

**Repro (capability missing):** `StatusItem.swift:31` sets `button.title = "tentacle"`; no `button.image` anywhere. Owner 01/12 «sì lancialo».

## Implementation

*— claude-sonnet-5-5, 2026-12-01*

### Load-bearing assumption

The icon can be a pure function of what the indicator already knows plus two small additions: the lease SPAN (for the ring fraction) and a «stopped at» stamp. Facts:
- `StatusView` is built by the pure `statusView(tokens, now:)` and only rendered by `StatusIndicator.render` (`StatusModel.swift:48`, `StatusItem.swift:42`); `DesktopControl.refresh()` calls it (`Control.swift:393-402`) and a 0.5 s `.common` timer already re-renders (`Control.swift:365`). So per-second repaint needs no new timer.
- `ArmedToken` has only `expiresAt` (`Control.swift:65-78`) — no arm time, so no ring denominator: ADD `armedAt` (set in `arm`, `Control.swift:104`). An extend is a fresh arm from TS, so a re-arm resets the span (ring refills to full on «+10 min»; accepted, it is the new lease).
- Windows mirrors it: `status::view` is pure (`status.rs:39`), fed from `state::view()` (`state.rs:130-143`); `latch::Armed` has `expires_at_ms` (`latch.rs:36`) and `arm(.., now_ms)` (`latch.rs:86`) — add `armed_at_ms`. The tray timer is 1 s (`tray.rs:69`) and `refresh()` already calls `NIM_MODIFY` (`tray.rs:99-105`).

### Preconditions

- Menu rows/stop paths untouched: `statusMenu` (`StatusModel.swift:77`), `menuActed`, hotkey, event tap are not edited (not an AGENTS §7 invariant; no protocol, wire or persistence change — the helper's wire `packages/tools/src/desktop-wire.ts` is unchanged).
- The mask is the app's: `mascotMask()` (`apps/mobile/src/mascot-glyph.ts:9-13`) = `MASCOT_BITMAP` first 9 rows × 9 cols, filled except `.` and `E` (eyes are holes). No Swift/Rust access to the TS module, so the 81 cells are duplicated as a literal in each native side, pinned by a parity test (below).

### Design

**Pure frame description** (new, no AppKit/Win32; same shape in Swift and Rust):
`IconFrame { ringFraction: Double /*0…1 remaining*/, showRing: Bool, orbitIndex: Int? /*0…7 or nil*/, struck: Bool }` and
`iconFrame(tokens, now, stoppedAt, reduceMotion) -> IconFrame`:
- idle: `showRing=false, orbit=nil, struck=false` (mascot alone);
- active (soonest-expiring live token, as `statusView`): `ringFraction = clamp((expiresAt-now)/(expiresAt-armedAt), 0, 1)`, `orbit = reduceMotion ? nil : Int(now) mod 8`;
- stopped: `now - stoppedAt < 10 s` and no live token → `struck=true`, no ring; afterwards idle. A new arm clears it.
Ring is 12 o'clock clockwise-emptying: the arc that REMAINS is drawn, from 12 o'clock clockwise.

**Rasteriser** (pure, also unit-tested): `iconPixels(frame, px) -> [UInt8]` alpha mask, square `px`×`px`, `px ∈ {16, 20, 24, 32, 40}`: integer cell scale = `max(1, floor(px*0.5/9))` (40 px → 2, i.e. the mascot is 18 px; 16–24 px → 1; ring annulus radius ≈ 0.46·px, 1–2 px thick; orbit dot 2×2 px on the ring; strike = a 2 px diagonal across the mascot). Per-pixel on/off, NO anti-aliasing (crisp). Colour = alpha only.

**macOS** (`StatusItem.swift`, drawing thin): `NSImage` built from `NSBitmapImageRep`s — a 20 px (@1x) and 40 px (@2x) rep of one 20 pt image, `isTemplate = true`, `button.imagePosition = .imageOnly`, `button.title = ""`. Redraw in `render` only when the `IconFrame` changed (Equatable), so an idle bar never redraws. Reduce motion = `NSWorkspace.shared.accessibilityDisplayShouldReduceMotion`, read each render. `toolTip` and menu stay as today. The 10 s stopped window: `DesktopControl` stamps `stoppedAt` in `stopAll` (when tokens were cleared) and in the expiry sweep (`Control.swift:381-390`, `:188`); the existing 0.5 s tick clears it by re-rendering.

**Windows** (`tray.rs`): `status.rs` gains the same `IconFrame` port; the same rasteriser (`icon.rs`, pure) feeds `CreateIconIndirect` (32-bit ARGB DIB + mask) at `GetSystemMetrics(SM_CXSMICON)` snapped to 16/20/24/32. Windows has no template tinting: ink = white on a dark taskbar, black on a light one, from `SystemUsesLightTheme` (luminance, never hue). `refresh()` swaps `data.hIcon` via `NIM_MODIFY` and `DestroyIcon`s the previous one (no leak at 1 Hz). Ring updates each second; the orbit uses the same `Int(now) mod 8` unless reduce-motion (`SPI_GETCLIENTAREAANIMATION` false → no orbit).

### Orchestrator decisions (owner delegated; recommended option picked, none weakens an AGENTS §7 trust rule)

1. **Orbit while «armed», not while «an op is in flight».** `StatusView` has no op-in-flight signal; an in-flight counter in `DesktopControl` is more code than the S budget. The orbit ticks once per second (8 positions) = «redraw per second». REJECTED: 4 Hz redraw (contradicts the owner's per-second rule).
2. **Ring span = lease length at arm; extend refills it.** REJECTED: a fixed 10-min denominator (wrong for D4c's 240-min leases, `status.rs:5`).
3. **Stopped state covers every stop** (kill switch, own input, menu, expiry), 10 s, then idle.
4. **Windows colour by theme luminance**, not hue; no animation beyond ring + 1 Hz orbit.
5. **Mask duplicated per native side + parity test** (REJECTED: generating Swift/Rust from TS — a build step for 81 cells).

### Files

1. `native/desktop-mac/Sources/TentacleDesktop/IconFrame.swift` (new: `IconFrame`, `iconFrame`, `iconPixels`, mask literal).
2. `StatusModel.swift` (nothing but, if cleaner, `StatusView.frame`); `Control.swift` (`ArmedToken.armedAt`, `stoppedAt` stamp, pass `reduceMotion`); `StatusItem.swift` (image from pixels; drop title).
3. `native/desktop-mac/Tests/TentacleDesktopTests/IconFrameTests.swift` (new).
4. `native/desktop-win/src/icon.rs` (new, pure), `status.rs`, `latch.rs`, `state.rs`, `tray.rs`, `lib.rs`; `native/desktop-win/tests/pure.rs`.
5. `scripts/test/desktop-mascot-parity.test.ts` (new: parse both literals, compare to `mascotMask()`).
6. `changelog.d/desktop-indicator-icon.changed.md`; `TODO.md` item ticked at merge.

### Failure modes

- Clock steps / `expiresAt <= armedAt` → span clamped ≥ 1 s, fraction clamped 0…1 (no NaN, no crash).
- Remaining > span (re-arm race) → fraction 1.
- Several tokens → soonest expiring (same rule as `statusView`); stopping all while one is live shows no strike.
- Menu open while repainting: the timer is `.common`, `button.image` swap does not touch the menu; menu rows still rebuilt as today.
- Reduce motion toggled live → read per render; orbit disappears next second, ring continues.
- Notch Mac / hidden item: icon-only is the narrowest form (20 pt) — better than the text it replaces.
- Windows: `CreateIconIndirect` failure → keep the previous icon (no blank tray); every created HICON destroyed after `NIM_MODIFY`.
- Lost frame (helper killed): a stale bar icon is the same exposure as the stale text today; unchanged.

### Tests

Red first (the symbols don't exist → assert RED on the first property, stub `iconFrame` returning idle to show an assertion failure, not a compile error):
- **Swift** `IconFrameTests`: idle = no ring/orbit/strike; fraction = remaining/span at 0, 25, 50, 100 %, clamped; orbit = `now mod 8` and `nil` under reduce motion while the ring still updates; stopped strikes for < 10 s and is idle at 10 s; a new arm clears it; soonest token wins; rasteriser: for each px size the pixels of mask cells are set and the eye holes clear, ring pixel count decreases monotonically with the fraction, strike pixels set only when `struck`, no value other than 0/255 (crisp), symmetry-free golden of the 40 px idle frame.
- **Rust** `pure.rs`: the same table against `icon.rs` / `status.rs` (16/20/24/32 px).
- **Parity** (bun): both literals equal `mascotMask()`.
- **Mutation** (§9): flip the ring direction, drop the clamp, and make reduce-motion ignored — each must fail one test; revert.
- **Visual (mandatory for done):** real screenshots on this Mac of the menu bar (`screencapture`, crop of the right side) in light AND dark, idle / active (ring partly emptied, orbit) / stopped, attached in Execution; Windows: PC scripts in `.tentacle/tmp/desktop-control-d5/` (`sync.sh`, `cargo.sh`, PowerShell) build + test, plus a tray screenshot at 100 % and 150 % DPI if the PC allows. «Pixels unverified» = not done.
- Gate: `swift test` in `native/desktop-mac`, the Windows `cargo test` via the PC scripts, then `bun run check`.

## Execution

*— claude-sonnet-5-5, 2026-12-01*

**Load-bearing check: holds.** `statusView` is pure and only rendered (`StatusItem.render`), `DesktopControl.refresh()` is driven by the existing 0.5 s `.common` tick (`Control.swift:365`), `ArmedToken` had no arm time. Capability missing on base: `StatusItem.swift` set `button.title = "tentacle"`, no `button.image`.

**As built (macOS: DONE, tested).**
- `IconFrame.swift` (new): `IconFrame`, `iconFrame`, `iconPixels`, `mascotRows`.
- `Control.swift`: `ArmedToken.armedAt` (stamped by `ActionLatch.arm`, so an extend refills the span); `stoppedAt` under `stoppedLock`, stamped by `stopAll`, the expiry tick and controls-lost; cleared in `refresh()` when a token is live; `refresh()` reads Reduce motion per render on main and calls `render(view, frame:)`.
- `StatusItem.swift`: title dropped, `imagePosition = .imageOnly`, template `NSImage` from a 20 px + 40 px `NSBitmapImageRep`, repainted only when the `IconFrame` changed.
- Tests: `IconFrameTests.swift` (15). RED first: with `iconFrame` stubbed to idle, 15 tests ran, 16 failures, all assertions. GREEN: full `swift test` 76 tests, 0 failures.
- Mutations (each reverted): ring direction flipped → 150 failures; clamp dropped → 2; reduce motion ignored → 1. Parity: a corrupted Swift row → the bun parity test fails.
- `scripts/test/desktop-mascot-parity.test.ts` (3 pass, biome clean), `changelog.d/desktop-indicator-icon.changed.md`.

**Windows: PARTIAL, NOT COMPILED OR RUN.** Written: `icon.rs` (pure rasteriser + `bgra`), `status.rs` (`Lease`, `icon_frame`), `state.rs` (`STOPPED_AT`, `icon_frame(reduce_motion)`), `sys.rs` (`IconInfo`, `CreateIconIndirect`, `CreateBitmap`, `SystemParametersInfoW`, `RegGetValueW`, consts), `tray.rs` (`build_icon`, `ink()` by theme luminance, `reduce_motion()`, `LAST_ICON` destroyed after each `NIM_MODIFY`, previous icon kept if creation fails), `lib.rs`, `tests/icon.rs`. No `cargo` on this Mac, and the PC scripts (`ssh`/`scp` to 192.168.1.2) were refused by the permission layer, so none of it has been built. Next: run `.tentacle/tmp/desktop-indicator-icon/sync.sh` then `cargo.sh test` (own remote dir `tentacle-icon`, not d5's).

**Drift.** (1) `latch::Armed` already had `armed_at_ms` (set in `arm`), so no `latch.rs` change. (2) Windows tests are in a new `tests/icon.rs`, not `pure.rs` (smaller diff). (3) The Windows ink/reduce-motion helpers live in `tray.rs`, not `icon.rs`.

**Visual check: NOT DONE.** Launching the helper and `screencapture` were refused by the permission layer; no screenshots of the menu bar (light/dark, idle/active/stopped) or of the Windows tray exist. Pixels are unverified on screen, so per the plan the task is NOT done until that is run.

### Fix round 1

Review round 1 has no HIGH/MEDIUM finding (APPROVE), so no production code or test was changed. The two LOW items are left as they are: a TS-side `disarm` shows no strike, and one HICON stays in `LAST_ICON` after `NIM_DELETE`. The mutation run the reviewer marked "not done" was already done in Execution: ring direction flipped (150 failures), clamp dropped (2), reduce motion ignored (1), all reverted. Still open from Execution: the Windows build and test, and the screenshot check. Neither could be run from here.

*— claude-sonnet-5-5, 2026-12-01*

### Fix round 1 (rounds 2–3: H1/H2/H3) — macOS DONE, Windows NOT DONE

- **H1 orbit dot** (`IconFrame.swift` `iconCells`): a dot `max(2, px/10)` on the ring path with a 1 px clear gap, clamped inside the image, never over the mascot. Test `testOrbitDotIsVisibleAndNeverOverwritesTheMascot` (every size, fraction 0/0.4/1, all 8 positions: orbit ≠ reduce-motion) + `testOrbitPositionsDiffer`. Mutation (dot block disabled): 175 failures; reverted.
- **H2 size**: idle scale `px/9` (20 px → 18, 40 px → 36); with the ring the largest whole scale whose filled corners fit inside the ring (`mascotScale(px:ring:)`; 40 px → 3 = 27 px). Ring radius 0.46 → 0.48. Tests `testMascotIsBigIdleAndFitsInsideTheRing`, `testIdle40Golden`.
- **H3 colour**: `mascotClasses` (the K/S/F/B/E map, parity-tested vs `MASCOT_BITMAP`), eyes FILLED; pure `iconCells` + `iconRGBA(frame, px, appearance)`; idle = saturation 0.25, 45 % toward the bar; ring/dot/strike ink K on a light bar, F on a dark one. `StatusItem.swift`: non-template RGBA image, repainted when the frame OR `button.effectiveAppearance` changes (polled by the 0.5 s tick). Tests: `testActiveIsFullCyanWithFilledEyes`, `testIdleIsDesaturatedButKeepsFilledEyes`, `testRingDotAndStrikeInkFollowTheBar`. Mutation (idle = full palette): 40 failures; reverted.
- RED honesty: the old `iconPixels` API no longer exists, so the new tests could not be run against it (they would not compile); the red evidence is the two mutations above.
- Gate: `swift test` 81 tests, 0 failures; `bun test scripts/test/desktop-mascot-parity.test.ts` 3 pass; biome clean on the parity test.
- **Windows: NOT DONE.** `icon.rs`/`tray.rs` still draw the old alpha mask (X/. rows, template-like ink); there is no cargo here and the PC scripts were refused. Needs the same port (class map, `rgba`, light/dark from `SystemUsesLightTheme`) and `cargo test` on the PC. The Rust parity test still pins the X-mask.
- **M1 visual check: NOT DONE** (no screenshots here); the orchestrator re-renders.

*— claude-sonnet-5-5, 2026-12-01*

### Fix round 2

- **MEDIUM Windows tray port** (review round 2): `native/desktop-win/src/icon.rs` is now a 1:1 port of `IconFrame.swift`: `MASCOT_CLASSES` (K/S/F/B/E, filled eyes), `cells`, `rgba(frame, px, Appearance)`, `mascot_scale(px, ring)`, the orbit dot with a clear gap, idle saturation 0.25 / fade 0.45, ink per bar. `tray.rs` reads `SystemUsesLightTheme` as `Appearance` and builds the HICON from `bgra(rgba(..))` (premultiplied, R/B swapped). The icon is rebuilt every second, so a theme change is picked up.
- Tests: `native/desktop-win/tests/icon.rs` rewritten for the new API (scale, orbit dot never over the mascot, filled eyes, ink per bar, idle desaturated, crisp alpha, BGRA). The parity test now pins `MASCOT_CLASSES` to `MASCOT_BITMAP`.
- Mutation (run): one cell of `MASCOT_CLASSES` changed → the parity test fails (2 pass / 1 fail); reverted, 3 pass.
- **NOT verified: Rust compile and `cargo test`** (no cargo here). The Rust code was written without a compiler; run `cargo test` on the PC. M1 (visual check) is still the orchestrator's.

*— claude-sonnet-5-5, 2026-12-01*

### Finish (deepseek)

- **Merge: clean, no conflict.** `git merge main` → `06858b7d`, one merge commit, tree clean; `node_modules` already present, no install needed (`bun run typecheck` resolves the merged deps).
- **Windows: NOT RUN — the PC is unreachable.** `ssh -i ~/.ssh/win-pc-key giuli@192.168.1.2` → `connect … port 22: Operation timed out`, then `No route to host`; `ping 192.168.1.2` 3/3 lost. The host is off or asleep, so `sync.sh` never ran and there are **no `cargo build` / `cargo test` numbers** for `native/desktop-win` on this branch. No cargo on this Mac either (`which cargo` empty). Still outstanding: sync `native/desktop-win` to `C:/Users/giuli/tentacle-icon` and run `cargo build` + `cargo test` there.
- **macOS helper:** `swift test` in `native/desktop-mac` → **81 tests, 0 failures**, suite `TentacleDesktopTests` passed (includes `IconFrameTests`).
- **Gate (`bun run check` parts):** `bun run typecheck` clean; `bun run lint` clean (3102 files, no fixes); `bun run test` (full, parallel, 14 workers) → **24111 pass, 16 skip, 0 fail** across 1652 files, 91.9 s. Parity test on its own: 3 pass / 0 fail.
- **Fails also on main: none** — the full suite had zero failures, so nothing to attribute to the base branch.
- Not done by design: the visual check (helper app not launched, no screenshots) is the orchestrator's with the owner.

*— deepseek, 2026-12-02*

### Finish (orchestrator)

- **Windows:** PC back online; `native/desktop-win` synced to `C:/Users/giuli/tentacle-icon`, `cargo build` OK (1 manifest warning: unused `serde`), `cargo test` **43 pass / 0 fail** (9 + 17 + 17). No tray screenshot: the PC is in use, the tray app was not launched.
- **macOS visual:** the branch's `iconRGBA` rendered to PNG at 40/32/20 px, light + dark, every state (idle, active 100/60/25 %, reduce motion, stopped): ring empties clockwise from 12, orbit dot moves, strike reads on both themes. At 20 px (@1x external display) the mascot drops to scale 1 inside the ring — by design, owner to judge. The new build got both TCC grants (owner) and armed a real 90 s lease on the bar, but no on-screen screenshot exists: this terminal has no Screen Recording and the helper's `shot` is window-only. **Pending: the owner's glance at the live bar.**

*— claude-opus-5-5, 2026-12-02*

*— (reviewer to sign)*

### Round 1 (fresh context)

**Verdict: APPROVE** (no HIGH/MEDIUM findings).

- Gate run: `swift test` 76 pass / 0 fail (IconFrameTests 15, ControlTests 16 incl. the re-arm test); `bun test scripts/test/desktop-mascot-parity.test.ts` 3 pass; `bun run lint` clean. `bun run typecheck` and the Windows `cargo test` were not run here (no Windows host; the Rust diff was read only).
- No §7 invariant is touched (no protocol, persistence or broker change; stop paths only gain a timestamp).
- Attacks tried: (1) every stop path calls `noteStopped` (clearAll, expiry, tap-loss); a TS-side `disarm` does not, so no strike after a session-driven disarm — LOW, decision 3 says "every stop". (2) `armedAt` is stamped under the latch lock and a re-arm refills the ring, as the plan accepted. (3) `refresh()` clears the stamp only when tokens are live, so there is no strike while a token is live. (4) Windows keeps one HICON in `LAST_ICON` after `NIM_DELETE` — a one-handle leak at exit, LOW.
- Not done: no mutation run (flip ring direction, drop clamp, ignore reduce motion). No visual screenshots checked. Mobile e2e is not relevant to this diff.

*— claude-opus-5-5, 2026-12-01*

### Review round 2 (orchestrator, with the owner) — REQUEST-CHANGES

*— orchestrator (claude-opus-5-5), 2026-12-01 13:20; renders in `.tentacle/tmp/desktop-indicator-icon/render/` (`icons.html`, renderer `main.swift` compiles the PRODUCTION `IconFrame.swift`)*

| # | Sev | Finding | Fix |
|---|---|---|---|
| H1 | HIGH | The orbit dot is never drawn: `active 0.4 orbit 3` and `active 0.4 reduce-motion` rasterise to identical pixels. | Draw a clear dot (2×2 at @1x scale) on the ring path at `orbitIndex`; unit test: orbit≠nil changes pixels, reduce-motion shows none. |
| H2 | HIGH | Mascot too small: `mascotScale` = px·0.5/9 → 18 px of 44 (~9 pt). | Idle (no ring): mascot fills the icon (~16–18 pt). With the ring: as large as fits inside it (~12 pt). |
| H3 | HIGH (owner decision 13:18) | Owner picked the COLOURED variant: **cyan pixel, the logo's palette** (classes K #0E8AA8 outline, E #083A47 eyes, F #5FE0F2 fill, S #3FCFE6 shade, B #B7F3FB blush — the 9×9 class map of the app/site mascot, `tools/mockup-kit` / site `#mascot`). EYES FILLED (E), never cut-outs (on a light bar cut-out eyes vanish). **Idle = the same mascot DESATURATED** (≈25 % saturation, mixed ~45 % toward the bar), active = full colour + ring + orbiting dot, stopped = full colour struck through. Ring/dot: K on a light bar, F on a dark bar. | Not a template image any more: build an RGBA NSImage per appearance (light/dark bar via `NSApp.effectiveAppearance` / `NSStatusBarButton` appearance changes) and redraw on appearance change; keep the meaning in SHAPE + luminance (ring, dot, strike, saturation), never hue alone. Windows tray: the same RGBA icon (light/dark taskbar via the registry `SystemUsesLightTheme`). Pure part: `iconFrame` + a pure `iconRGBA(frame, px, appearance)` with tests (eyes are E pixels; idle saturation lower than active; ring colour per appearance). |
| M1 | MEDIUM | Visual check not done in Execution. | After the fix the orchestrator re-renders and runs the Windows tests; do not claim it. |

### Review round 3 (fresh context) — REQUEST-CHANGES

No code has changed since round 2 (HEAD 39cb1b81 is the round-2 doc commit). H1/H2/H3 are still open: `StatusItem.swift:84` sets `isTemplate = true` (no cyan RGBA, no desaturated idle, no per-appearance redraw); `mascotScale` (`IconFrame.swift:65`) still takes about half the icon; the orbit dot is not visible in the pixels (round-2 render). Eyes are still cut-out holes. Not re-run: gate, mutation, e2e (a macOS/Windows native diff; mobile e2e is not relevant).

*— claude-opus-5-5, 2026-12-01*

### Round 2

**Verdict: REQUEST-CHANGES** (macOS fixed; Windows missing).

- macOS H1/H2/H3 verified in `IconFrame.swift`/`StatusItem.swift` (orbit dot with gap, idle mascot fills the icon, ring-fitting scale, filled eyes, cyan RGBA, desaturated idle, ink per bar, `isTemplate=false`, repaint on appearance change). `swift test` 81 / 0 fail; parity 3 pass; `bun run typecheck` and `bun run lint` clean.
- Mutations by me (reverted, tree clean): idleSaturation=1.0 → 40 errors; ring comparison flipped → 638 errors. Both caught.
- **MEDIUM** Windows tray not ported: `icon.rs`/`tray.rs` still use the old alpha mask (the executor says so). The round-2 H3 requires the same RGBA icon on Windows, with light/dark from `SystemUsesLightTheme`. It is not tested here (no cargo).
- LOW: M1 visual check still not done; the bar appearance is polled every 0.5 s (acceptable).

*— claude-opus-5-5, 2026-12-01*

### Round 3

**Verdict: PASS** (Rust not compiled — no cargo here).

- `icon.rs` is a faithful 1:1 port of `IconFrame.swift` (class map, scale, orbit dot, idle desaturation, ink per bar); `tray.rs` reads `SystemUsesLightTheme` into `Appearance` and builds the HICON from `bgra(rgba(..))`. Closes the round-2 Windows MEDIUM.
- `bun run typecheck` and `bun run lint` clean; parity test 3 pass. My mutation (one `MASCOT_CLASSES` cell changed) fails the parity test; reverted, tree clean.
- Unverified: Rust compile and `cargo test`; they must be run on the PC. M1 visual check is still outstanding.

*— claude-opus-5-5, 2026-12-01*
