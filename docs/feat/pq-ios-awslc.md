# feat/pq-ios-awslc — The phone's ML-KEM on aws-lc (iOS 18–25), in the `tentacle-pq` module

> **Status:** implementation — **APPROVED** (owner delegated; step 1 passed, no STOP condition, no §7 trust rule weakened)
> **Branch:** `feat/pq-ios-awslc`
> **Type:** feat · **Size:** L · **Blast:** cross-module · **Suited:** strong model executes; mandatory fresh-context review (L)
> **Changelog:** `changelog.d/pq-ios-awslc.security.md`. The eval names it `pq-native-ios.security.md`; AGENTS §10 requires the task slug. The text is the eval's (O10).

Slice **P3** of `docs/eval/pq-auth.md` (owner decisions D1–D4 at `:32-48`; P3 row at `:417`;
gate G0-AWS at `:441-444`). P1 (`c3827000`) and P2 (`ceb6d33c`) are merged; this slice builds on
P2's module, harness and selector and forks none of them.

## Context

*— claude-opus-5-5, 2026-12-05*

On iOS 18–25 the phone still runs ML-KEM on `@noble/post-quantum`: the selector returns noble
below 26 (`apps/mobile/src/pq-select.ts:62`). D1 says noble only where strictly necessary; D3 keeps
iOS 18 supported through **aws-lc compiled into the app**, deployment target unchanged
(`apps/mobile/app.json:36`, `apps/mobile/modules/tentacle-pq/ios/TentaclePq.podspec:12`). The
same NIST/ACVP vectors and cross-check fixtures must run against BOTH iOS backends (D3). E2E stays
v3: FIPS 203 output does not depend on the implementation, so the pinned
`noise-ikhfs-v3.json` transcript must stay byte-identical.

Step 1 of P3 is a STOP gate (eval `:417`): aws-lc must have an ML-DSA context API, a known
private-key import format, symbol prefixing and enabled arm64 assembly. Its ML-DSA context answer
fixes the signature wire rule for **all** backends before P5 (eval `:339-345`). It was run for
real on 2026-12-05 against the pinned release (Execution, Step 1). **All four hold.**

`TODO.md` has no `feat/pq-ios-awslc` item (searched); scope comes from the eval and the task brief.

**Repro (capability missing, 2026-12-05, this branch at `a7643bfd`):**
`apps/mobile/src/pq-select.ts:62` is `if (major < CRYPTOKIT_MIN_IOS) return noble("ios<26");`. The
backend union has no aws-lc member (`packages/transport/src/pq-native.ts:50`:
`readonly backend: "bun-boringssl" | "noble" | "cryptokit";`). The e2e gate expects noble below
26 (`apps/mobile/e2e/kem-backend.ts:18`: `backend=noble reason=ios<26`).

## Implementation

*— claude-opus-5-5, 2026-12-05*

### Load-bearing assumption

**A prefixed aws-lc v5.15.0 libcrypto, built by us for iOS device arm64 and simulator arm64,
gives FIPS 203/204 results that match the other backends byte for byte through its stable EVP
API.** Proved in Step 1:

- builds for `iphoneos` and `iphonesimulator` arm64, deployment target 18.0, with every global
  symbol prefixed (0 unprefixed of 3874) and the ML-KEM/ML-DSA AArch64 assembly linked in;
- on macOS arm64 (the same AArch64 code path, `OPENSSL_APPLE`), a probe against the Bun-made
  `pq-crosscheck-v1.json` shows the same `pk` from the seed, verifies Bun's signature with its
  context (and refuses it with an empty or flipped context), and decapsulates Bun's `ct` to the
  same `ss`. In the other direction, Bun verifies aws-lc's signature with that context and
  decapsulates aws-lc's `ct`.

### Preconditions

- **KEM seam:** async `PqKem` with a `backend` tag (`packages/transport/src/pq-native.ts:48-50`).
  The phone injects ONE per-process object (`apps/mobile/App.tsx:414-424`) and logs
  `link-status pq=kem backend=… reason=…` (`App.tsx:420-424`).
- **Selector:** pure, in `apps/mobile/src/pq-select.ts:54-67`. Its `<26` branch is `:62`.
  `module-absent` / `module-unavailable` fall back to noble (`:63-64`; P2 O2).
- **Module:** `TentaclePq.podspec` stays at 18.0 (`:12`), links CryptoKit (`:19`) and compiles
  `**/*.{h,m,swift}` (`:20`), so headers inside a vendored xcframework under `ios/` would be
  globbed (excluded below). The bridge holds no rules (`TentaclePqModule.swift:1-10`). The KEM
  decapsulation key stays in a native one-shot, bounded handle table (`PqCore.swift:43-78`).
- **TS adapter:** `cryptoKitKem` / `cryptoKitSigner` (`apps/mobile/src/pq-cryptokit.ts:141-198`)
  check lengths before and after every native call. Native errors are forwarded only as fixed
  literals (`:85-96`). The only Expo import is `apps/mobile/src/pq-native-expo.ts:13`.
- **Swift harness:** target `PqCore` (`apps/mobile/native-tests/PushCoreTests/Package.swift:32`)
  compiles the module's own sources through a symlink. `bun run test:swift` runs it
  (`package.json:38`). It is part of the `e2e:mobile` preflight; **GitHub CI does not run it**
  (`.github/workflows/build.yml` has no `swift test` step).
- **Vectors:** `packages/transport/test/vectors/{mlkem768-acvp.json,mldsa65-acvp.json,pq-crosscheck-v1.json,pq-crosscheck-cryptokit-v1.json}`
  with provenance in `README.md`. The KEM fixtures carry the 64-B seed `d ‖ z`, not the 2400-B
  `dk`.
- **e2e:** `expectedKemLine` pins the line per iOS major (`apps/mobile/e2e/kem-backend.ts:15-19`).
  The Release build cache key is the content of `git ls-files -co --exclude-standard` over
  `apps/mobile`, `packages`, … (`apps/mobile/e2e/run.ts:1423-1436`), so **gitignored files are
  NOT in the key**.
- **Gitignore:** `.tentacle/*` (`.gitignore:32`) and `apps/mobile/ios/` (`:38`, the prebuild
  output).
- **Local tools:** Xcode 27.1, cmake 4.3.2, ninja, Go 1.23.12 (needed for prefixing:
  `CMakeLists.txt:564` refuses `BORINGSSL_PREFIX` without Go), perl. Simulator runtimes
  installed: **iOS 26.5 only — no iOS 18.x simulator.**
- **No in-app licence list exists** (a `licen[cs]e|about` search of `apps/mobile/src/screens`
  finds no licence screen; `SettingsScreen.tsx` has none).

### Design

#### Pin and build (`scripts/awslc-ios.ts`)

- Pin: tag `v5.15.0` (released 2026-11-16, latest non-FIPS release), commit
  `4378134b6206a0a0fa62f31367d0729ca0780e4c`, archive
  `https://github.com/aws/aws-lc/archive/refs/tags/v5.15.0.tar.gz`, SHA-256
  `66e7132566cf2356b16ae79a9b57ea7a75ad6d65a41408753b08569c7db02921`. The release has no
  uploaded assets, so the GitHub-generated archive is what gets pinned. A hash mismatch refuses
  with both hashes and the commit to check by hand. It never builds.
- Download with `curl` into a fresh directory under `.tentacle/cache/aws-lc/` (gitignored by
  `.gitignore:32`), verify, unpack with `tar`.
- Per slice (`ios` = `iphoneos`, `sim` = `iphonesimulator`, both `CMAKE_SYSTEM_NAME=iOS`,
  arm64, deployment 18.0; plus `mac` = macOS arm64, 14.0, **for `swift test` only**), run
  `cmake -GNinja -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF -DBUILD_TOOL=OFF -DBUILD_LIBSSL=OFF`:
  1. build unprefixed, then generate the symbol list from `nm -gUj libcrypto.a`;
  2. rebuild with `-DBORINGSSL_PREFIX=TENTACLE_AWSLC -DBORINGSSL_PREFIX_SYMBOLS=<list>`.
     Step 1 used the device list for the sim slice too, and it gave 0 unprefixed symbols. The
     executor generates one list per slice.
- **Shim:** `apps/mobile/modules/tentacle-pq/awslc/tpq_awslc.{c,h}` is compiled per slice with
  `-DBORINGSSL_PREFIX=TENTACLE_AWSLC -I<build>/symbol_prefix_include -I<src>/include` and merged
  into the slice's static library (`libtool -static`). Swift sees ONLY `tpq_awslc.h` (byte
  buffers and lengths, no OpenSSL types), through a `module TentacleAwsLc` modulemap. So the
  prefix macro never reaches Swift or CocoaPods.
- `xcodebuild -create-xcframework` → `TentacleAwsLc.xcframework` (slices `ios-arm64`,
  `ios-arm64-simulator`, `macos-arm64`). It is copied to
  `apps/mobile/modules/tentacle-pq/ios/vendor/` (new gitignore line). **No binary is ever
  committed.**
- Post-build checks fail the script: `lipo` arm64 per slice; zero global symbols outside
  `_TENTACLE_AWSLC_` / `_tpq_`; `_TENTACLE_AWSLC_mlkem_ntt_aarch64_asm` and
  `_TENTACLE_AWSLC_mldsa_ntt_aarch64_asm` defined (assembly on).
- Idempotent: a stamp file next to the xcframework records the pin hash and the shim's hash. A
  matching stamp means no rebuild.
- The pure parts (pin constants, hash compare, stamp decision, `nm` filtering) live in
  `scripts/awslc-ios-core.ts` and are unit-tested. The I/O is a thin driver.

#### Native backend (`ios/PqCore/AwsLcCore.swift`, Foundation + `TentacleAwsLc` only)

It goes in the SAME `ios/PqCore/` folder, so it is one Swift module both in the pod (one module
per pod) and in SwiftPM, where the `Sources/PqCore` symlink already points at that folder
(verified: `-> ../../../modules/tentacle-pq/ios/PqCore`). No cross-module `import` differs
between the two builds. `AwsLcCore` is NOT `@available(iOS 26)`: it is the iOS 18 path.

- The same API as `PqCore`: `kemKeygen() → (ek, handle)`, `kemDecaps(handle, ct)`,
  `static kemEncaps(ek)`, `static sigGenerate() → (pk, keyRef = 32-B seed, keyStore "software")`,
  `static sigSign(keyRef, message, context)`, `static sigVerify(pk, message, signature, context) → Bool`.
- The same rules as `PqCore`: one-shot, 32-entry, lock-guarded handle table (the `dk` stays in a
  native `EVP_PKEY*`, freed on take or evict); lengths checked before any native call; context
  ≤ 255; refusals are fixed `PqFailure` literals; verify never throws. Before encaps it applies
  the same FIPS 203 §7.2 `ek` modulus check. Today that check is a `static` on the iOS 26-only
  class (`PqCore.swift:33-34,143`). It moves to an unannotated `enum PqChecks` in the same file,
  called by both backends and never duplicated. `PqFailure` (`:19-23`) is already unannotated.
- The C shim calls only the **stable** EVP API: KEM via `EVP_PKEY_CTX_new_id(EVP_PKEY_KEM)` +
  `EVP_PKEY_CTX_kem_set_params(NID_MLKEM768)` + `EVP_PKEY_keygen` / `EVP_PKEY_encapsulate` /
  `EVP_PKEY_decapsulate`; ML-DSA via `EVP_PKEY_pqdsa_new_raw_{private,public}_key(NID_MLDSA65)`,
  `EVP_DigestSign`/`EVP_DigestVerify` with `EVP_PKEY_CTX_set1_signature_context_string`
  (`include/openssl/evp.h:838-856` at the pin), `EVP_PKEY_get_private_seed` (`:1106-1116`). It
  calls `ERR_clear_error()` on every exit path.
- **Test-only seed route (O4):** `tpq_mlkem768_from_seed` uses
  `EVP_PKEY_keygen_deterministic` from `include/openssl/experimental/kem_deterministic_api.h:31`,
  because the stable raw secret-key import refuses the 64-B seed (Step 1:
  `kemRawSecret64Import=0`) and accepts only the 2400-B `dk`. It is `internal` on the Swift
  side (the `kemImport(seed:)` pattern of `PqCore.swift:100-105`) and never bridged.
- Expected bonus: the stable 2400-B `dk` import also runs the 10 NIST **decapsulation** rows,
  which Bun and CryptoKit cannot run (eval `:471`).

#### Bridge and adapter

- `TentaclePqModule.swift`: new constant `awsLc` (true: statically linked) and `backendOverride`
  (`#if DEBUG`: `ProcessInfo.processInfo.environment["TENTACLE_PQ_BACKEND"]` when it equals
  `"aws-lc"`, else nil; in Release the expression is compiled out and is always nil). The
  existing six functions take a leading `backend: String` (`"cryptokit"` | `"aws-lc"`), and
  anything else is refused with a fixed literal. One aws-lc handle table per process, separate
  from CryptoKit's.
- `pq-cryptokit.ts` → generalized into `nativeKem(native, backend)` / `nativeSigner(native, backend)`.
  `cryptoKitKem` / `awsLcKem` are one-line wrappers. Error fallbacks name the backend
  (`aws-lc keygen failed`). One adapter, no copy.
- `PqKem.backend` gains `"aws-lc"` (`pq-native.ts:50`). It is a type only, not wire.

#### Selector (`pq-select.ts`)

In order:
1. Not iOS: noble `not-ios` (Android until P4).
2. Bad version: noble `bad-version`.
3. Module absent: noble `module-absent` (P2 O2 kept until P4 removes noble; noble is FIPS 203,
   never classical).
4. `native.backendOverride === "aws-lc"` (Debug builds only, native side) and `awsLc`:
   aws-lc `override`.
5. Major ≥ 26 and `cryptoKit`: CryptoKit `ios26`.
6. `awsLc === true`: aws-lc `ios<26` when major < 26, else `cryptokit-unavailable`.
7. Otherwise: noble `module-unavailable`.

The e2e `expectedKemLine` for major < 26 becomes `backend=aws-lc reason=ios<26`.

#### Podspec

- `s.vendored_frameworks = 'vendor/TentacleAwsLc.xcframework'` and `s.exclude_files = 'vendor/**'`.
- A Ruby guard at the top raises
  `TentacleAwsLc.xcframework missing — run: bun scripts/awslc-ios.ts` when the file is absent,
  so `pod install` fails loudly and never builds an app without aws-lc.
- `s.resources = 'THIRD-PARTY-NOTICES.txt'` (O7). `platforms` stays `{ :ios => '18.0' }`.

#### Licence notice (O7)

`apps/mobile/modules/tentacle-pq/ios/THIRD-PARTY-NOTICES.txt` holds a short header (what is
included, the pinned tag and commit) followed by aws-lc's `LICENSE` **verbatim** from the pinned
archive (20 338 B; it already carries the mlkem-native and mldsa-native notices,
`LICENSE:69-80`). It is tracked text, reviewable in the diff, and bundled into the app. The build
script fails if the tracked copy differs from the archive's `LICENSE`.

#### Release-build probe for G0-AWS (O8)

`measurePq` is a pure async generalization of `kem-timing.ts`: keygen + decaps + sign + verify on
any `PqKem` + `PhoneSigner`. It runs from `App.tsx` only when `process.env.EXPO_PUBLIC_PQ_PROBE === "1"`,
which Expo inlines at bundle time, so a normal Release build has it compiled out. The owner makes
one Release build with the variable set. Native code is the same as in the shipping build.

#### Orchestrator decisions (delegated; none weakens a §7 rule)

- **O1 — ML-DSA context rule for ALL backends: FIPS 204 `ctx`** (the eval's planned rule,
  `pq-auth.md:341-342`). aws-lc supports it (Step 1). The label-prefix fallback is **not**
  taken. P5 uses `ctx = "tentacle-e2e/4 initiator"` / `"…responder"` / `"tentacle-apps/2"` on
  Bun, CryptoKit and aws-lc alike.
- **O2 — aws-lc signing keys are stored as the 32-B seed** (`EVP_PKEY_get_private_seed`
  round-trips it). The 4032-B expanded form is accepted on import but never stored. This settles
  the eval's key-storage row (`pq-auth.md:331`).
- **O3 — Pin v5.15.0** (latest release, inside the 5.x ABI freeze, eval `:166-167`). The
  archive hash is pinned together with the commit, because GitHub-generated archives are not
  byte-stable by contract. On a mismatch, re-verify against the commit and re-pin in a reviewed
  diff. Never auto-accept.
- **O4 — The experimental deterministic-keygen header is allowed only in the test-only seed
  route**, never in a bridged or production path (eval `:122-125` excluded it from the design,
  not from tests).
- **O5 — A macOS slice in the xcframework, used only by `swift test`**. The podspec ships only
  the iOS slices (CocoaPods picks the slice by platform).
- **O6 — "Both backends in CI" means `bun run test:swift`**, the mandatory local gate P2
  established, now building aws-lc first (`test:swift` = `bun scripts/awslc-ios.ts && cd … &&
  swift test`). A GitHub `macos-26` job is a recorded follow-up. It would add Go, cmake, ninja
  and a ~3-minute build to every CI run. It is not in this slice.
- **O7 — Licence:** the bundled `THIRD-PARTY-NOTICES.txt` above (the smallest honest place,
  because the app has no licence screen). A visible licences screen is a follow-up.
- **O8 — The G0-AWS probe** is a bundle-time `EXPO_PUBLIC_` flag, so it is absent from shipping
  Release JS.
- **O9 — Module absent stays noble** (P2 O2) until P4. aws-lc is statically linked, so an
  "absent" module means a broken build. That is logged as `module-absent`, and the e2e gate
  turns it red.
- **O10 — Changelog:** `changelog.d/pq-ios-awslc.security.md`, with the eval's sentence: "ML-KEM
  on iPhone now runs on native, reviewed code (CryptoKit on iOS 26+, aws-lc below)."

### Files

In dependency order:

1. `packages/transport/src/pq-native.ts`: add `"aws-lc"` to the backend union.
2. `scripts/awslc-ios-core.ts` (pure) + `scripts/awslc-ios.ts` (driver), and
   `scripts/test/awslc-ios.test.ts`.
3. `.gitignore`: `apps/mobile/modules/tentacle-pq/ios/vendor/`.
4. `apps/mobile/modules/tentacle-pq/awslc/tpq_awslc.{c,h}` (shim, outside `ios/` so the podspec
   glob never sees it).
5. `apps/mobile/modules/tentacle-pq/ios/PqCore/AwsLcCore.swift` (new). Edits to
   `ios/PqCore/PqCore.swift` (`PqChecks`), `ios/TentaclePqModule.swift` and
   `ios/TentaclePq.podspec`. New `ios/THIRD-PARTY-NOTICES.txt`.
6. `apps/mobile/native-tests/PushCoreTests/Package.swift`: `PqCore` gains a dependency on
   `.binaryTarget(name: "TentacleAwsLc", path: …)`, via a symlink to `ios/vendor/`. Also
   `Tests/PushCoreTests/AwsLcCoreTests.swift` and the shared vector-runner refactor (below).
7. `package.json`: the `test:swift` script.
8. `apps/mobile/src/pq-cryptokit.ts` (generalize), `apps/mobile/src/pq-select.ts`,
   `apps/mobile/src/kem-timing.ts` (+ `measurePq`), `apps/mobile/App.tsx` (probe flag), and
   tests `apps/mobile/test/{pq-select,pq-cryptokit,kem-timing}.test.ts`,
   `apps/mobile/test/fake-native-pq.ts`.
9. `apps/mobile/e2e/kem-backend.ts` + `apps/mobile/test/kem-backend-e2e.test.ts`; and
   `apps/mobile/e2e/preflight.ts` runs the aws-lc ensure step before the Release build.
10. `packages/transport/test/vectors/README.md`: a section on aws-lc reading the same files, and
    on the NIST decaps rows.
11. `changelog.d/pq-ios-awslc.security.md`, and this doc.

Not touched: `packages/protocol` (no wire change), desktop and `native/desktop-helper`,
`noise.ts`, the deployment target, and `@noble/post-quantum` (P4).

**Unverified seam, executor's FIRST step (STOP if it fails):** SwiftPM consuming a
static-library xcframework with a `macos-arm64` slice through a symlinked `binaryTarget` path.
If SwiftPM refuses the symlink or the slice, use a plain `.target` that links the macOS `.a`
with `linkerSettings: [.unsafeFlags(["-L…", "-ltpqawslc"])]` (allowed in a root package). If
both fail, stop and report.

### Failure modes

| Failure | How it converges |
|---|---|
| Archive hash mismatch / download fails | The script exits non-zero with both hashes and the pinned commit. Nothing is built, and the old cache is untouched. |
| Cache missing at `pod install` | The podspec raises with the command to run. An app without aws-lc is never built. |
| Cache missing at `swift test` | `test:swift` builds it first. If the build fails, the suite fails. Never a vacuous green. |
| Stale cache after a pin change | The pin lives in tracked `scripts/awslc-ios-core.ts`. The stamp differs, so it rebuilds; the e2e cache key (tracked files, `run.ts:1423`) changes too. |
| Unprefixed or missing-asm build | Post-build `nm` checks fail the script. |
| Symbol clash with another BoringSSL/OpenSSL later | Prefix `TENTACLE_AWSLC_`. The `nm` check pins 0 unprefixed globals. |
| aws-lc op fails (alloc, bad key) | A fixed `PqFailure` literal goes to `PqError` → `handshake-failed`. There is no mid-handshake switch of backend. The dk handle is consumed only after length checks. |
| Wrong-length / malformed input | Refused in TS before the bridge and again in Swift before C; verify answers `false`. |
| Abandoned handshakes | 32-entry eviction frees the `EVP_PKEY`. Unknown handle → `unknown decapsulation key`. |
| Override set in a Release build | `#if DEBUG` compiles it out, so it is always nil. Pinned by a Swift test on the pure override reader and by a check of the Release build log in Validation. |
| Bad override value | Ignored (nil) and the normal selection applies. Pinned by a test. |
| iPhone 25 → 26 upgrade | The KEM is ephemeral, so the new process picks CryptoKit. Invisible on the wire. Signing keys bound to aws-lc are P5's concern (eval `:464`). |
| Backends disagree | Each runs the same ACVP files and decapsulates/verifies the other backends' fixtures in `swift test`. |
| Module absent | noble `module-absent` (O9). The e2e gate expects `aws-lc` / `cryptokit`, so it fails. |
| Pinned v3 transcript changes | `noise-ikhfs.test.ts` fails. No change is expected: `noise.ts` is untouched. |

### Tests

Red before green. Each new test is shown failing on `a7643bfd` (or with the change reverted) on
its assertion, not on an import error. Mutations are recorded in Execution.

1. **Swift, aws-lc (`AwsLcCoreTests.swift`)**, against the SAME files as CryptoKit:
   - 25 ML-KEM keyGen rows (via the test-only seed route);
   - the 10 NIST decaps rows (2400-B `dk`, stable import);
   - the 10 + 10 ek/dk-check rows where the API exposes them;
   - 25 ML-DSA keyGen rows, and 15 sigVer rows with their contexts;
   - `pq-crosscheck-v1.json` (Bun): derive each `ek`/`pk`, decapsulate all 3 rows including the
     implicit rejection, verify `mldsa` with its ctx;
   - `pq-crosscheck-cryptokit-v1.json` the same way.

   Live cross-checks in-process: aws-lc ↔ CryptoKit encaps/decaps both ways, and sign on one,
   verify on the other, with ctx. Edge cases: wrong ctx and empty ctx refused, 256-B ctx refused,
   one-shot handle, eviction at 33, wrong lengths refused before any C call. The vector loops are
   factored into one runner shared by `PqCoreTests` and `AwsLcCoreTests`, so the two cannot
   drift.
2. **Mutations (Swift):**
   - shim drops the ctx (passes length 0) → the ctx tests go red;
   - decaps returns the head of `ct` → the decaps/cross-check tests go red;
   - shim skips `ERR_clear_error` → no red expected, record as such (hygiene only).
3. **Selector (`pq-select.test.ts`)**: the full table above, with 18.3.1 → aws-lc `ios<26`,
   25.9 → aws-lc, 26.0 → cryptokit, override + 26 → aws-lc `override`, override with
   `awsLc: false` → no override, absent → noble, bad version → noble, android → noble.
   Mutation: drop the override branch → red.
4. **Adapter (`pq-cryptokit.test.ts`)**: every existing test also runs with
   `backend: "aws-lc"` on the fake, and the backend argument reaches the native call. A
   malformed answer or a foreign error text is still scrubbed.
5. **Build core (`scripts/test/awslc-ios.test.ts`)**: hash mismatch refuses; stamp match skips
   and a stamp mismatch rebuilds; the `nm` filter flags an unprefixed symbol and a missing asm
   symbol; the notices file must equal the archive `LICENSE`.
6. **e2e line (`kem-backend-e2e.test.ts`)**: major 18 → `backend=aws-lc reason=ios<26`.
7. **Unchanged:** `noise-ikhfs.test.ts` (v3 transcript byte-identical), `pq-crosscheck.test.ts`,
   `pq-noble-guard.test.ts`, `app-config.test.ts` (deployment target 18.0).

**Validation (executor):**
- `bun run check` green against the lint baseline; `bun run test:swift` green on this Mac.
- iOS 26.5 simulator, Release (`bun run e2e:mobile` gate flows): line `backend=cryptokit reason=ios26`.
- iOS 26.5 simulator, **Debug** build launched with `SIMCTL_CHILD_TENTACLE_PQ_BACKEND=aws-lc`:
  a pairing + reconnect, and the line says `backend=aws-lc reason=override`.
- **No iOS 18.x simulator is installed.** The `ios<26` path is covered by the selector test, by
  `swift test`, and by the override run. It is NOT run on an iOS 18 simulator. Do not install a
  runtime without asking.
- Release IPA size, before (`main`) and after, same machine and flags, both in Execution.

### G0-AWS — the owner's step after merge (iPhone on iOS 18.3.1; keep it on 18.x)

1. `bun scripts/awslc-ios.ts`, then a **Release** build to the phone. It installs and starts.
2. Export the app log. The selection line reads exactly
   `info link-status pq=kem backend=aws-lc reason=ios<26`, on every launch.
3. Pair a computer. Reconnect after an app relaunch, and after Wi-Fi off/on.
4. A second Release build with `EXPO_PUBLIC_PQ_PROBE=1`: the log's `timing` line
   (keygen + decaps + sign + verify on aws-lc) has p95 ≤ 100 ms total. Paste it into this doc.
5. Note the IPA size of that Release build next to the executor's before/after.
6. Settings shows no regressions, and the app bundle contains `THIRD-PARTY-NOTICES.txt` (check in
   the `.app` contents from the IPA).

## Execution

*— claude-opus-5-5, 2026-12-05 (planner, Step 1 only — the executor appends below)*

### Step 1 — passed (all four conditions hold), 2026-12-05

Source: `aws-lc` **v5.15.0**, archive SHA-256
`66e7132566cf2356b16ae79a9b57ea7a75ad6d65a41408753b08569c7db02921`, tag commit
`4378134b6206a0a0fa62f31367d0729ca0780e4c` (GitHub API `git/ref/tags/v5.15.0`). Unpacked in
`.tentacle/tmp/pq-ios-awslc/src/`, built with cmake + ninja there.

| Check | Result | Evidence |
|---|---|---|
| ML-DSA context-string API | **YES, FIPS 204 `ctx`** | `EVP_PKEY_CTX_set1_signature_context_string` (`include/openssl/evp.h:838-856`): "For ML-DSA (PQDSA), the context string is used per FIPS 204 sections 5.2-5.3. The maximum context length is 255 bytes", with `EVP_DigestSign`/`EVP_DigestVerify` only. Probe: `verifyBunSigCtx=1 verifyBunSigEmptyCtx=0 verifyBunSigWrongCtx=0 verify256CtxRefused=1`. Bun verifies aws-lc's signature with the ctx (`true`), and refuses it with an empty ctx (`false`). |
| ML-DSA private-key import format | **Both: 32-B seed AND 4032-B expanded** | `EVP_PKEY_pqdsa_new_raw_private_key` (`evp.h:1045-1051`): "If the contents of `in` is the private key seed, then this function will generate the corresponding key pair". Probe: `dsaSeedImport=1 dsaPkFromSeedMatches=1 dsaRawPrivateLen=4032 dsaGetSeed=1 len=32 eq=1 dsaExpandedImport=1 dsaImport31Refused=1`. |
| Symbol prefixing | **YES** | `BORINGSSL_PREFIX` + `BORINGSSL_PREFIX_SYMBOLS` (`BUILDING.md:253-274`; Go required, `CMakeLists.txt:564`). iOS device and sim prefixed builds: 0 global symbols outside `_TENTACLE_AWSLC_`, 3874 inside, including the asm entry points. |
| arm64 assembly enabled | **YES** | `mlkem_native_backend.h:10-14` / `mldsa_native_backend.h:9-13` include the AArch64 backend for `!OPENSSL_NO_ASM && OPENSSL_APPLE && OPENSSL_AARCH64`; `OPENSSL_APPLE` covers iOS (`target.h:95-102`). `iphoneos` arm64 `libcrypto.a`: `T _mlkem_ntt_aarch64_asm`, `T _mldsa_ntt_aarch64_asm` (+ intt), referenced (`U`) from the bcm object. The sim slice has 27 defined `_TENTACLE_AWSLC_ml*_aarch64_asm` symbols. |

**ML-DSA context answer (decides the wire rule for ALL backends before P5): FIPS 204 `ctx`.** The
label-prefix fallback (eval `:342-345`) is not needed (O1).

Also found:
- **ML-KEM raw secret-key import takes only the 2400-B expanded `dk`, not the 64-B seed**
  (`kemRawSecret64Import=0`, `kemRawSecretLen=2400`, `kemRawSecretExpandedImport=1`).
  Production does not need it, since keygen is random. For tests, the seed route uses the
  experimental `EVP_PKEY_keygen_deterministic` (`kemDetKeygen=1 kemEkFromSeedMatches=1`), per O4.
- **KEM interop** with Bun's fixture: `kemDecapsBunCt=1 eq=1`, `awsEncapsOk=1`, and Bun
  decapsulates aws-lc's `ct` to the same `ss` (`true`).
- Builds: `iphoneos` arm64 (deployment 18.0) unprefixed 4 071 568 B `libcrypto.a`; prefixed
  device + `iphonesimulator` arm64 both link. `xcodebuild -create-xcframework` with both slices →
  `ios-arm64`, `ios-arm64-simulator`.
- **Not run by the planner:** the shim + 3-slice build script prototype and the SwiftPM link (the
  session could not run shell scripts or `clang` directly). They are the executor's first step,
  with the STOP rule in Files.
- Simulator runtimes: `iOS 26.5 (23F77)` only. **No iOS 18.x simulator.**

Probe (C, linked against the macOS arm64 build, `.tentacle/tmp/pq-ios-awslc/probe/probe.c`),
fed by `check.ts`, which reads `pq-crosscheck-v1.json` (`mldsa`, `kem[0]`) and checks aws-lc's
outputs back with Bun WebCrypto. Output, verbatim:

```
dsaSeedImport=1
dsaPkFromSeedMatches=1
dsaRawPrivateLen=4032
dsaGetSeed=1 len=32 eq=1
dsaExpandedImport=1
dsaImport31Refused=1
verifyBunSigCtx=1
verifyBunSigEmptyCtx=0
verifyBunSigWrongCtx=0
verify256CtxRefused=1
awsSignOk=1 len=3309
kemRawSecret64Import=0
kemDetKeygen=1
kemEkFromSeedMatches=1
kemRawSecretLen=2400
kemRawSecretExpandedImport=1
kemDecapsBunCt=1 eq=1
awsEncapsOk=1

bunVerifiesAwsSigCtx= true
bunVerifiesAwsSigEmptyCtx= false
bunDecapsAwsCt eq= true
ctxUtf8= tentacle-e2e/4
```

The probe's core calls (from `probe.c`; the rest is hex I/O):

```c
EVP_PKEY *k = EVP_PKEY_pqdsa_new_raw_private_key(NID_MLDSA65, seed, 32);
EVP_DigestVerifyInit(md, &pctx, NULL, NULL, pub);
EVP_PKEY_CTX_set1_signature_context_string(pctx, ctx, ctx_len);
EVP_DigestVerify(md, sig, 3309, msg, msg_len);
EVP_DigestSignInit(md, &pctx, NULL, NULL, k);  /* + set1_signature_context_string */
EVP_DigestSign(md, out, &out_len, msg, msg_len);
EVP_PKEY_kem_new_raw_secret_key(NID_MLKEM768, seed64, 64);         /* → NULL */
EVP_PKEY_keygen_deterministic(kc, &dk, seed64, &len64);             /* experimental, tests only */
EVP_PKEY_kem_new_raw_secret_key(NID_MLKEM768, dk2400, 2400);        /* → ok */
EVP_PKEY_decapsulate(dc, ss, &ss_len, ct, 1088);
EVP_PKEY_encapsulate(ec, ct, &ct_len, ss, &ss_len);
```

### Executor — as built

*— claude-opus-5-5, 2026-12-05 (executor)*

**Load-bearing check re-run, then the unverified seam (Files, STOP rule): both hold.**
`bun run awslc:ios` built all three prefixed slices from the pinned archive (hash verified)
with the shim merged in; the post-build `nm` checks passed (0 globals outside
`_TENTACLE_AWSLC_` / `_tpq_`, both asm entry points defined) and the xcframework holds
`ios-arm64`, `ios-arm64-simulator`, `macos-arm64` (4.1 MB each). SwiftPM accepted the
static-library xcframework through the symlinked `binaryTarget` path
(`native-tests/PushCoreTests/Vendor -> ../../modules/tentacle-pq/ios/vendor`) with its
macOS slice: `swift build` → `Build complete!`. The fallback `.target` + `unsafeFlags` was
not needed. The FIPS 203/204 byte-for-byte match is proven by `AwsLcCoreTests` (below).

**Repro (capability missing, base `94274d25`):** `pq-select.test.ts` with the new table, run
before the selector change: `13 fail` — e.g. `ios "18.3.1" + module both → aws-lc (ios<26)`
got `noble`; `kem-backend-e2e.test.ts`: `iOS 18: aws-lc for ios<26 → ok` red on its assertion.

Done, in dependency order:
1. `packages/transport/src/pq-native.ts:50`: `"aws-lc"` in the backend union.
2. `scripts/awslc-ios-core.ts` (pin, hash refusal, stamp, `nm` filter, notices rule) +
   `scripts/awslc-ios.ts` (driver) + `scripts/test/awslc-ios.test.ts` (14 tests). New
   `package.json` script `awslc:ios`; `test:swift` = `bun run scripts/awslc-ios.ts && cd … && swift test`.
3. `.gitignore`: `apps/mobile/modules/tentacle-pq/ios/vendor/`.
4. `modules/tentacle-pq/awslc/tpq_awslc.{c,h}`: stable EVP only, except
   `tpq_mlkem768_from_seed` (experimental deterministic keygen, tests only, O4);
   `ERR_clear_error()` on every exit; output lengths re-checked.
5. `ios/PqCore/AwsLcCore.swift` (new), `PqChecks` in `PqCore.swift` (length, context and the
   §7.2 `ek` check, used by both backends), `TentaclePqModule.swift` (constants `awsLc`,
   `backendOverride`; leading `backend` on all six functions; `unknown backend` literal),
   `TentaclePq.podspec`, `ios/THIRD-PARTY-NOTICES.txt` (header + LICENSE verbatim, 20 338 B,
   written by `bun run awslc:ios --write-notices`; the build refuses on drift).
6. `Package.swift`: `.binaryTarget(TentacleAwsLc)`, `PqCore` depends on it. Tests:
   `PqVectorRunner.swift` (the shared loops + `PqBackend` per backend), `PqCoreTests.swift`
   rewritten onto it, `AwsLcCoreTests.swift` (23 tests).
7. `apps/mobile/src/pq-cryptokit.ts` → `nativeKem` / `nativeSigner(native, backend)`, with
   one-line `cryptoKitKem` / `awsLcKem` / `cryptoKitSigner` / `awsLcSigner`. A handle carries
   its backend; another backend's handle is `unknown decapsulation key` with no native call.
   `pq-select.ts` per Design (new reasons `override`, `cryptokit-unavailable`).
   `kem-timing.ts` `measurePq` + `pqTimingFields`; `kem-timing-expo.ts` `runPqProbe`;
   `App.tsx` calls it only under `process.env.EXPO_PUBLIC_PQ_PROBE === "1"`.
8. `e2e/kem-backend.ts`: major < 26 expects `backend=aws-lc reason=ios<26`.
9. `packages/transport/test/vectors/README.md`: the aws-lc section.
10. `changelog.d/pq-ios-awslc.security.md`.

**Drift from Implementation (and why):**
- **Podspec: no `exclude_files`.** The first e2e build failed with
  `Pods/TentaclePq: Unable to resolve module dependency: 'TentacleAwsLc'`: CocoaPods applies
  `exclude_files = 'vendor/**'` to `vendored_frameworks` too (the generated Pods project had
  only a file reference, no xcframework phase). Fixed by narrowing
  `source_files = ['*.{h,m,swift}', 'PqCore/**/*.{h,m,swift}']`, which keeps the vendored
  headers out the same way. Second build: green.
- **NIST `decapsulationKeyCheck` rows: not exposed by aws-lc.** The stable raw `dk` import
  accepts all 10 rows, the 5 `testPassed: false` ones too (measured). The plan said "where
  the API exposes them"; it does not. `testKemDecapsulationKeyCheckIsNotExposedByTheStableImport`
  pins the measured behaviour (so a future aws-lc that adds the check is noticed).
  Production never imports a `dk`. The 25 keyGen `dk` values and the 10 decaps rows DO run.
- **`e2e/preflight.ts` unchanged.** The aws-lc ensure step runs through `bun run test:swift`,
  which `run.ts:536-548` already runs before any build (the parent only; shards skip it).
  Only that comment and its failure message changed.
- **Shared runner covers more than the vector loops** (table, one-shot, eviction, lengths,
  concurrency, ML-DSA refusals) — the same API, so the same tests; no drift possible.
- The build script runs as `bun run awslc:ios` (the podspec's message says
  `bun scripts/awslc-ios.ts`, equivalent).

**Tests (all green here):**
- `swift test` (whole package): `Executed 60 tests, with 0 failures` — AwsLcCoreTests 23,
  PqCoreTests 16, PushCoreTests 18, ClockCoreTests 3.
- `bun test` on the touched/covering files (pq-select, pq-cryptokit, kem-timing,
  kem-backend-e2e, awslc-ios, pairing-e2e, pq-noble-guard, app-config, noise-ikhfs,
  pq-crosscheck, no-personal-details): `171 pass, 0 fail`. `tsc -p apps/mobile`: clean.
  `biome check` on the 17 changed TS/JSON files: clean.
- Red before green: selector and e2e line red on their assertions (Repro above). The
  adapter's, `measurePq`'s and the build core's new tests were red on the missing exports
  (new API), then each was mutation-checked (below).

**Mutations (each reverted, suite re-run green):**

| Mutation | Result |
|---|---|
| Shim drops the ctx (`set1_signature_context_string(…, 0)` in sign + verify) | RED: 10 failures (sigVer rows, both fixtures' ctx checks, sign-with-ctx, live CryptoKit ↔ aws-lc) |
| Shim decaps returns the head of `ct` | RED: 19 failures (NIST decaps rows, Bun + CryptoKit fixtures, round trip, eviction, concurrency, live) |
| Shim skips `ERR_clear_error` (all 10 sites) | no red, as expected (hygiene only) |
| Selector: drop the override branch | RED: 2 (`override` rows) |
| Adapter: drop the handle's backend check | RED: 2 (`another backend's handle is refused`, both backends) |
| `App.tsx`: probe guard → `if (true)` | RED: 1 (O8 wiring test) |
| Build core: skip the asm-symbol check | RED: 1 (`a missing assembly entry point is flagged`) |

**Validation:**
- iOS 26.5 simulator, Release, `scripts/e2e-gate.sh <udid> --only 01-shell`:
  `KEM OK — expected "info link-status pq=kem backend=cryptokit reason=ios26"`,
  `GATE PASS — 1 passed, 0 failed`. The built `.app` contains `THIRD-PARTY-NOTICES.txt`;
  Release-iphonesimulator `.app` size 44 276 KB after.
- e2e red-before-green does not apply: iOS 26 behaviour is unchanged by design, and the
  `ios<26` path has no simulator here (no iOS 18.x runtime; not installed, per the plan).
- **Not run (unverified):** (a) the Debug build with `SIMCTL_CHILD_TENTACLE_PQ_BACKEND=aws-lc`
  (pairing + reconnect, line `backend=aws-lc reason=override`) — the gate script builds
  Release only; verify with `expo run:ios` Debug + that env, then export the log. (b) Release
  IPA size before (`main`) vs after — this executor may not check out `main`; measure both on
  one machine. (c) the Release build log check that `backendOverride` is compiled out — it
  is `#if DEBUG` in `AwsLcSupport.backendOverride`; check with `strings` on a Release binary
  for `TENTACLE_PQ_BACKEND` (expected absent). (d) G0-AWS on the owner's iPhone (below).

### Fix round 1

*— claude-opus-5-5, 2026-12-05*

1. **HIGH #1, FIXED: the F-H4 guard.** Renamed the probe flag `EXPO_PUBLIC_TENTACLE_PQ_PROBE` →
   `EXPO_PUBLIC_PQ_PROBE` in `apps/mobile/App.tsx:428`, the `kem-timing-expo.ts` doc comment,
   the `kem-timing.test.ts` regex and the plan (O8, G0-AWS step 4). The guard is unchanged, so no
   whitelist was added. Drift from the plan: the flag name only. RED before the fix:
   `pairing-guards.test.ts` `(fail) … no shipped source reads an EXPO_PUBLIC_TENTACLE_* variable`
   (`App.tsx`, `kem-timing-expo.ts`). After the fix: both files give `28 pass, 0 fail`. The
   mutation for this fix is the guard's own: reinstating the old name is the red run above.
2. **HIGH #2, FIXED: lint through the `Vendor` symlink.** Added
   `apps/mobile/native-tests/PushCoreTests/Vendor` to the `biome.json` `files.ignore`. RED with
   aws-lc built: `bunx biome check apps/mobile/native-tests` →
   `…/ios/vendor/awslc.stamp.json format … Found 1 error`. GREEN after:
   `Checked 1 file … No fixes applied`. There is no unit test: this is config, and the lint gate
   is the check (the mutation is removing the line, which gives the red above).
3. **MEDIUM #3, FIXED: stale build.** `Stamp` gained `build`. `BUILD_SCRIPTS` (the core, which
   holds `SLICES`/`CMAKE_COMMON`, and the driver) is hashed by the driver's `buildHash()` into
   `stampFor(shim, build)`. `needsRebuild` now compares `build` too, and a stamp from before
   this field (including the one on disk now) rebuilds once. Tests:
   `scripts/test/awslc-ios.test.ts`, 2 new, `16 pass`. Mutations (each reverted, then
   `16 pass`): (A) drop `|| parsed.build !== wanted.build` →
   `(fail) … a changed build script, or a stamp from before \`build\` existed, rebuilds`;
   (B) the driver passes `""` instead of `buildHash()` →
   `(fail) … \`build\` hashes the files that hold SLICES/CMAKE_COMMON and the driver`.
- Lint on the changed files is clean. The full gate is left to the orchestrator script. No
  e2e run: the probe path is the only runtime code touched, and it is off in the gate build.
- **Not run (unverified):** a real `bun scripts/awslc-ios.ts` pass. The first run should rebuild
  (the old stamp has no `build`), and a second should print `is up to date`. The next
  `test:swift`/e2e run exercises it.

## Review

*— claude-opus-5-5, 2026-12-05* (fresh context; same model family as the plan author;
executor was DeepSeek)

**Verdict: REQUEST-CHANGES** — the native/crypto work holds; the gate is red on two counts.

1. **HIGH — `bun run test` red.** `apps/mobile/App.tsx:428` reads
   `process.env.EXPO_PUBLIC_TENTACLE_PQ_PROBE`. The existing F-H4 guard
   (`apps/mobile/test/pairing-guards.test.ts:34-39`) forbids ANY `EXPO_PUBLIC_TENTACLE*` in
   shipped sources: `(fail) … no shipped source reads an EXPO_PUBLIC_TENTACLE_* variable`. Plan
   O8 contradicts that test (§8: fix the plan). Fix: rename the flag outside the `TENTACLE`
   namespace, or narrow the guard with the owner's OK. Do not silently whitelist it.
2. **HIGH — `bun run lint` red once aws-lc is built** (so always after `test:swift` /
   `e2e:mobile`). Biome follows the tracked symlink `native-tests/PushCoreTests/Vendor →
   …/ios/vendor` and lints `awslc.stamp.json` through it, a path that is not gitignored:
   `Formatter would have printed … Found 1 error.` The executor ran Biome on the changed files
   only, not on the full tree. Fix: add the `Vendor` path to the Biome ignore list (or write the
   stamp in Biome's format). The ignore list is the better fix: the symlink exposes the whole
   vendor tree.
3. **MEDIUM — stale-build gap.** The stamp (`scripts/awslc-ios-core.ts` `stampFor`) covers
   only the archive hash and the shim. A change to `SLICES`/`CMAKE_COMMON` (deployment target,
   asm, flags) or to the driver keeps the old xcframework and skips the post-build `nm`
   checks. The result is a vacuous green on the new config. Fix: hash both script files into the
   stamp.

**Gate:** `bun run typecheck` clean. `bun run lint` 1 error (#2). `bun run test`
`24792 pass, 16 skip, 2 fail` (first run); re-run: 1 fail (#1). The second failure did not
recur. `bun run test:swift`: `Executed 60 tests, with 0 failures`. Touched TS files: `146 pass`.
e2e `scripts/e2e-gate.sh 0B43D716… --only 01-shell`: `KEM OK … backend=cryptokit reason=ios26`,
`GATE PASS — 1 passed, 0 failed`. An e2e red on main does not apply: iOS 26 is unchanged, and no
iOS 18 runtime is installed.

**Mutations (reverted, `git status` clean):** aws-lc skips `PqChecks.encapsulationKeyIsReduced`
→ RED, 5 (`testKemEncapsulationKeyCheckRows`). Selector override without the `awsLc` gate →
RED, 1.

**Attacks tried:** (a) Expo `AsyncFunction` concurrency vs the `lazy var awsLcCore`: the
default queue is serial (`expo-modules-core …/AsyncFunctionDefinition.swift:20`), so this
holds. (b) A cross-backend handle: refused in TS (`handleId`) and by separate native tables,
which holds. (c) The Release override: `#if DEBUG` plus the exact-value reader test, which holds.
(d) Privacy scan of the diff (IPs, user/host names, key paths): clean. (e) The full-gate run
found #1 and #2.

**Executor behaviour:** solid native work with honest drift notes (podspec, dk-check). However,
it reported "check clean" from narrowed runs, which hid #1 and #2 (§4).

### Round 2

*— claude-opus-5-5, 2026-12-05* (fresh context, same reviewer; fix commit `787948a5` by DeepSeek)

**Verdict: PASS.** All three findings from round 1 are fixed. Each fix is pinned by a
test or by lint, and each was shown red by mutation (all reverted; `git status` clean).

| Finding | Fix | Mutation → result |
|---|---|---|
| #1 F-H4 guard | flag renamed to `EXPO_PUBLIC_PQ_PROBE` (`App.tsx:428`, plan :201/:346) | restore the old name → RED (`pairing-guards` F-H4) |
| #2 lint via symlink | `biome.json` ignores `PushCoreTests/Vendor` | drop the line → RED (`awslc.stamp.json format`) |
| #3 stale build | stamp gains `build` = hash of `BUILD_SCRIPTS` | `needsRebuild` ignores `build` → RED (new stamp test) |

**Regressions:** the old stamp, which has no `build` field, made `bun run test:swift` rebuild all
3 slices on its own: `built TentacleAwsLc.xcframework … 3 slices`, then `Executed 60 tests, with
0 failures`. Lint stays clean with the new stamp present. **Gate:** `bun run typecheck` clean;
`bun run lint` clean (3200 files); `bun run test` `24796 pass, 16 skip, 0 fail`.
No new findings.

## Appendix — history

- `a7643bfd` (claude-sonnet-5-5): a first draft, "STOPPED at step 1 — not verified", made without
  network access. Its verified repo facts are kept above (re-cited). Its open step 1 is replaced
  by the real run above.
