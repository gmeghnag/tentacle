# feat/pq-ios-awslc — The phone's ML-KEM on aws-lc (iOS 18–25), in the `tentacle-pq` module

> **Status:** context — **STOPPED at step 1** (not verified: no network access). Implementation **NOT approved**.
> **Branch:** `feat/pq-ios-awslc`
> **Type:** feat · **Size:** L · **Blast:** cross-module · **Suited:** strong model executes, mandatory fresh-context review
> **Changelog:** `changelog.d/pq-ios-awslc.security.md` (not written yet). The eval names it `pq-native-ios.security.md`; AGENTS §10 requires the task slug.

Slice **P3** of `docs/eval/pq-auth.md` (D1–D4; P3 row at `:417`, gate G0-AWS at `:441-443`).
P1 (`c3827000`) and P2 (`ceb6d33c`) are merged.

## Context

*— claude-sonnet-5-5, 2026-12-05*

iOS 18–25 still runs ML-KEM on noble: the selector returns noble below 26
(`apps/mobile/src/pq-select.ts:62`). D3 requires aws-lc, compiled into the app, with the
deployment target staying 18.0 (`apps/mobile/app.json:36`,
`apps/mobile/modules/tentacle-pq/ios/TentaclePq.podspec:12`). The wire stays E2E v3.

The `TODO.md` of this branch has no `feat/pq-ios-awslc` item (searched); the scope above
comes from the eval and the task brief.

**Repro (capability missing):** `pq-select.ts:62` is `return noble("ios<26")`, and the
backend union has no aws-lc member (`packages/transport/src/pq-native.ts:50`:
`"bun-boringssl" | "noble" | "cryptokit"`).

## Implementation

*— claude-sonnet-5-5, 2026-12-05*

**DRAFT, NOT APPROVED.** It stands on the step-1 checks in Execution, which are all open.
Re-verify and complete it once they are answered.

### Load-bearing assumption

A pinned aws-lc release can be built for iOS device arm64 and simulator arm64, with
prefixed symbols, and its EVP API provides ML-KEM-768 and ML-DSA-65 whose results match
the shared vectors. **Not proven.**

### Preconditions (verified in this repo)

- KEM seam: async `PqKem` (`packages/transport/src/pq-native.ts:48-50`).
- Selector: pure, in `apps/mobile/src/pq-select.ts`; the `<26` branch is at `:62`.
- Module: `TentaclePq.podspec` is 18.0 (`:12`), links only CryptoKit (`:19`), and compiles
  `**/*.{h,m,swift}` (`:20`). C sources or a vendored xcframework need a podspec change.
- Swift harness: target `PqCore` in
  `apps/mobile/native-tests/PushCoreTests/Package.swift:28-32`.
- `.tentacle/*` is gitignored (`.gitignore:32`).
- **No in-app licence list was found.** A `licen[cs]e|acknowledg` search of
  `apps/mobile/src`, `App.tsx` and `app.json` finds only the font notice comment
  (`src/fonts-expo.ts:8`) and unrelated "acknowledged" wording. "Add to the app's licence
  list" therefore means creating one, or choosing a notices file. Decide this at approval.
- Local tools on `PATH`: `cmake`, `ninja`, `go`, `perl`, `clang` (versions not checked).

### Design (outline)

- Pin one release tag and the SHA-256 of its source archive in a `scripts/` build script.
  The script refuses a hash mismatch.
- Build two slices (device arm64, simulator arm64), then
  `xcodebuild -create-xcframework`, into a gitignored cache. No binary is committed. A
  missing cache fails the app build loudly; it never ships without aws-lc. A macOS slice
  or host build is also needed so `swift test` can run aws-lc.
- An aws-lc backend next to `PqCore` in `modules/tentacle-pq`, with the same handle-table
  rules as P2 (one-shot, bounded, key never crosses the bridge).
- Selector: iOS 26+ → CryptoKit, iOS 18–25 → aws-lc, plus a debug-only
  `TENTACLE_PQ_BACKEND=aws-lc` override compiled out of Release. Android stays on noble
  until P4. No `@noble` removal.
- Open for approval: what iOS does when the module is absent. P2's O2 falls back to noble.

### Files

Not listed: depends on the step-1 answers (API shape, how prefixing works, packaging).

### Failure modes

To be completed with Design. At least: hash mismatch, missing cache, symbol clash,
override present in Release, aws-lc init or decaps failure (→ `handshake-failed`, no
mid-handshake switch of backend), CryptoKit/aws-lc disagreement.

### Tests

Per the eval (`:475-495`), red before green: the same ACVP and cross-check files against
both iOS backends under macOS `swift test`; selector table; override absent from Release;
pinned `noise-ikhfs-v3.json` byte-identical; mutations (decaps returns the ciphertext
head, drop the context). Release IPA size, before and after.

### G0-AWS — the owner's step after merge (iPhone 12 Pro, iOS 18.3.1; keep it on 18.x)

1. A **Release** build installs and starts.
2. The app log's selection line says `backend=aws-lc` with the `ios<26` reason.
3. Pairing works, and a reconnect works (app relaunch, and Wi-Fi off/on).
4. Slice-1 probe (`pq-kem-primitive.md`): keygen + decaps + sign + verify, p95 ≤ 100 ms
   total, run on aws-lc. The existing probe is sync and noble-only, so this slice must
   provide the aws-lc probe.
5. IPA size before and after.

## Execution

*— claude-sonnet-5-5, 2026-12-05*

### Step 1 — STOP: none of the four conditions could be verified

This is "not verified", **not** "aws-lc lacks it". No aws-lc source was read.

| Check | Result |
|---|---|
| ML-DSA context-string API | **NOT DETERMINED** |
| ML-DSA private-key import: seed (32 B) or expanded (4032 B) | **NOT DETERMINED**. The eval only cites a 4032-B use in aws-lc-rs (`pq-auth.md:122-128`) |
| Symbol prefixing | **NOT DETERMINED** |
| AArch64 assembly enabled for iOS arm64 | **NOT DETERMINED** |

**ML-DSA context answer (it decides the wire rule for all backends before P5): none yet.**
Neither rule is chosen. The eval's two options stand (`pq-auth.md:322-329`): FIPS 204
`ctx`, or empty `ctx` with `label ‖ 0x00 ‖ h`.

What was tried (2026-12-05):
- `git clone` of `github.com/aws/aws-lc` and `gh api` for the latest release: both need an
  approval that this session does not have.
- WebFetch (releases and tags pages) and WebSearch: permission not granted.
- A search of `.tentacle/tmp` for a local aws-lc copy: none.
- `xcrun simctl list runtimes` and `xcodebuild -version`: need approval. So **whether an
  iOS 18.x simulator is installed is unknown**.

No release is pinned, no hash recorded, and no code, script or test was written.

### To unblock

Either grant network access (`git clone` / WebFetch for `github.com`,
`raw.githubusercontent.com`), or put a release source archive of aws-lc under
`.tentacle/tmp/pq-ios-awslc/` and give its tag. Also allow `xcrun simctl` and
`xcodebuild`.

Then, on the pinned tag:
1. **Context:** read `include/openssl/evp.h` and the PQDSA EVP sources; follow what the EVP
   sign and verify paths pass as `ctx` to ML-DSA. Prove it by running: sign with a context
   through the public API and verify with Bun using the same context.
2. **Import:** read `EVP_PKEY_pqdsa_new_raw_private_key`; try 32 B and 4032 B.
3. **Prefixing:** read `BUILDING.md`; build with a prefix; `nm` must show no unprefixed
   crypto symbols.
4. **Assembly:** build for `iphoneos` arm64; check with `nm` that the ML-KEM and ML-DSA
   AArch64 assembly routines are in the library.

## Review

*— (empty)*
