# feat/pq-native-android — Android on aws-lc (ML-KEM + ML-DSA), v4 pairing on Android, `@noble/post-quantum` removed

> **Status:** implementation — **APPROVED** (owner delegated the details; no choice below weakens an AGENTS §7 trust rule)
> **Branch:** `feat/pq-native-android`
> **Type:** feat · **Size:** L · **Blast:** cross-module · **Suited:** strong model executes; mandatory fresh-context review (L)
> **Changelog:** `changelog.d/pq-native-android.security.md`

## Context

*— claude-opus-5-5, 2026-12-06*

P4 of `docs/eval/pq-auth.md` (row `:418`, gate G0-AND `:445-446`, test `:491`). D1
(`:34-39`): no `@noble/post-quantum` unless strictly necessary. D3 (`:42-45`): Android uses
the **same** aws-lc build as iOS 18–25, with the same vectors and cross-check.

P5 (`feat/pq-identity`, merged `2d7d098d`) went first, under the eval's Order clause (`:422-426`).
So today Android **refuses** E2E v4 pairing and connect:
`selectPhoneSigner` returns `unsupported-android` (`apps/mobile/src/pq-select.ts:119`), with the copy
"Pairing isn't supported on Android yet" (`:186`), and the pairing flow maps it
(`apps/mobile/src/pairing-flow.ts:71,194-195,584-586`). Android's KEM is still noble
(`pq-select.ts:73`). This slice therefore also:

1. gives Android the native ML-DSA-65 signer (the same aws-lc, FIPS 204 `ctx`
   `"tentacle-e2e/4 initiator"` / `"…responder"`, as decided in P3 O1, `docs/feat/pq-ios-awslc.md:207-210`);
2. **removes** the Android refusal. An emulator pairing plus a reconnect on v4 are part of the gate;
3. last, deletes `@noble/post-quantum` from every `package.json` and from `bun.lock`, and adds a
   guard test.

Android is not a shipping target yet (`TODO.md` eval/android-parity: no `android/` project is
committed; `.gitignore:39` ignores `apps/mobile/android/`). Expo CNG generates it with
`expo prebuild`. This slice makes the PQ path work on Android. It does not do Android parity.

**Repro (feature missing), 2026-12-06, on `main` `aa0f1c8d`.** Script
`.tentacle/tmp/pq-native-android/repro.ts`:

```ts
import { selectPhoneKem, selectPhoneSigner } from "../../worktrees/pq-native-android/apps/mobile/src/pq-select.ts";
const fake = { cryptoKit: false, awsLc: true, backendOverride: null } as never;
const random = (n: number) => new Uint8Array(n);
console.log("signer", JSON.stringify(selectPhoneSigner({ os: "android", osVersion: "35", native: fake })));
const kem = selectPhoneKem({ os: "android", osVersion: "35", native: fake, random });
console.log("kem", kem.backend, kem.reason);
```

```
$ bun .tentacle/tmp/pq-native-android/repro.ts
signer {"ok":false,"reason":"unsupported-android"}
kem noble not-ios
$ git grep -c "@noble/post-quantum" -- '*.json' '*.lock' '*.ts'
apps/mobile/src/kem-timing-expo.ts:1
bun.lock:2
packages/transport/package.json:1
packages/transport/src/kem.ts:2
packages/transport/test/pq-crosscheck.test.ts:1
packages/transport/test/pq-noble-guard.test.ts:3
```

So the refusal holds even when an aws-lc module is present, the KEM is noble, and noble sits in 6 tracked
files. The Android dev host (the second Mac, Apple silicon, `uname -m` = `arm64`) was probed
on 2026-12-06. It has JDK 17 and cmake. It has **no** Android SDK, NDK or emulator, and no `ninja` or `go`.
Step 0 installs them there.

## Implementation

*— claude-opus-5-5, 2026-12-06*

### Load-bearing assumption

**The SAME pinned aws-lc (v5.15.0, the hash in `scripts/awslc-ios-core.ts:9-17`) and the SAME C
shim (`apps/mobile/modules/tentacle-pq/awslc/tpq_awslc.c`) build with the Android NDK for
`arm64-v8a`, and on the Android emulator they give FIPS 203/204-correct results: the
ACVP rows and the Bun and CryptoKit cross-check fixtures.** The evidence on hand:

- the shim is plain C over the stable EVP API. Its only includes are `tpq_awslc.h` and
  `openssl/{err,evp,experimental/kem_deterministic_api,nid}.h` (`tpq_awslc.c:4-9`). It has no
  Apple header and no `__APPLE__` branch;
- aws-lc documents the NDK build (`BUILDING.md`, quoted in the eval at `:183-187`: the
  `android.toolchain.cmake` toolchain, `arm64-v8a` needs API ≥ 21);
- the shim's API (`tpq_awslc.h:25-48`) is byte buffers and lengths only, so a JNI binding is
  mechanical.

It is **not proven on Android yet.** **Step 1 below is a STOP gate.** It builds the prefixed
`arm64-v8a` library and runs a 30-line native probe on the emulator: ML-KEM keyGen from a seed
= ACVP row 1, ML-DSA verifies Bun's `pq-crosscheck-v1.json` signature with its ctx and refuses it
with an empty ctx. If either fails, or the NDK build of the pin fails, STOP and report. Do not patch
aws-lc and do not re-pin silently.

### Preconditions

- **Pin and build helpers to reuse, not copy.** `AWSLC_PIN`, `AWSLC_PREFIX`, `archiveRefusal`,
  `prefixSymbolList`, `noticesRefusal` and the stamp logic are in `scripts/awslc-ios-core.ts:9-177`.
  The iOS driver is `scripts/awslc-ios.ts` (236 lines). Root scripts: `awslc:ios` and `test:swift`
  (`package.json:38-39`).
- **Module surface to mirror.** `TentaclePqModule.swift:85-168`: constants `cryptoKit`,
  `awsLc` and `backendOverride`. Async `kemKeygen` / `kemEncaps` / `kemDecaps` / `sigGenerate` /
  `sigSign` / `sigVerify`, each taking a leading `backend`. Refusals are `"tentacle-pq: <reason>"`
  (`:21-26`). The JS adapter's contract is `NativePq` (`apps/mobile/src/pq-cryptokit.ts:41-74`), and
  it forwards only a matched `tentacle-pq: <reason>` line (`NATIVE_REASON`, same file). The
  FIPS 203 §7.2 `ek` modulus check is `PqChecks.encapsulationKeyIsReduced`
  (`ios/PqCore/PqCore.swift:27-47`).
- **Module config is Apple-only today:** `expo-module.config.json` has `"platforms": ["apple"]`.
  `pq-native-expo.ts` uses `requireOptionalNativeModule("TentaclePq")`, so Android gets `null` now.
- **Selection.** KEM is chosen in `pq-select.ts:65-86` (noble for `not-ios`, `bad-version`,
  `module-absent` and `module-unavailable`). The signer is chosen in `:118-140`, and `phoneSignerLookup`
  is at `:165-182`. `SigBackend = "cryptokit-se" | "cryptokit" | "aws-lc"` (`:95`). App wiring is
  `App.tsx:415-447`, and `PHONE_KEM.kem` is used at `App.tsx:852,1185`.
- **Key storage.** The phone record is written through `expo-secure-store`
  (`apps/mobile/src/computer-store.ts:430-440`; `keychainAccessible` is an iOS option). An aws-lc
  key is stored as the 32-B seed (P3 O2, `pq-ios-awslc.md:211-213`). Android-side SecureStore
  backup behaviour is **unverified** (the eval says P4 reads it, `pq-auth.md:332`). That is Step 1(c).
- **Who imports noble** (verified 2026-12-06 with `rg`):
  - production: `packages/transport/src/kem.ts:9` (`nobleKem`, export `./kem`, `packages/transport/package.json:9,20`);
  - the phone: `pq-select.ts:17`, `kem-timing-expo.ts:6`;
  - tests: `packages/transport/test/{kem,kem-acvp,kem-bun-crosscheck,noise-channel,noise-ikhfs,pq-bun-acvp,pq-crosscheck}.test.ts`
    and `apps/mobile/test/{connection,e2e-pairing,link-absent-relay,offline-scope-relay,pairing-e2e,pairing-flow,pq-cryptokit}.test.ts`,
    plus `apps/mobile/test/fake-native-pq.ts:13`;
  - comments only: `packages/client/src/pairing.ts:70`, `noise-channel.ts:161`, `pq-bun.ts:6`, `pq-native.ts:7`.

  The existing guard is `packages/transport/test/pq-noble-guard.test.ts:59-80`.
- **Bun covers everything noble did in tests except fixed-message encapsulation.**
  ML-KEM keygen from a seed is `importKey("raw-seed")` + `getPublicKey`, and decaps works on that key
  (`packages/transport/test/pq-bun-acvp.test.ts:35,70-71`). `bunPq` gives random KEM and ML-DSA
  (`packages/transport/src/pq-bun.ts:100-196`). Only `encapsulate(ek, m)` with a FIXED `m` has no
  Bun route (`noise-ikhfs.test.ts:109,145`, `noise-channel.test.ts:75,1872`, `pq-bun-acvp.test.ts:97`).
- **e2e harness.** `apps/mobile/e2e/run.ts` runs a real `serve`, a mock model and a real `tentacle pair`,
  then drives Maestro flows that pair over `/e2e` (`:1-15`). It is iOS-simulator-specific (`simctl`, `:227-233`).
  The flows are Maestro YAML (`apps/mobile/e2e/flows/_pair.yaml`).

### Design

#### 1. Build: `scripts/awslc-android.ts` (+ pure `scripts/awslc-android-core.ts`)

- It **imports** `AWSLC_PIN`, `AWSLC_PREFIX`, `archiveRefusal`, `prefixSymbolList` and `noticesRefusal`
  from `awslc-ios-core.ts`, and re-declares none of them. It uses the same download and hash-refusal path into
  `.tentacle/cache/aws-lc/`. If the shared helpers are worth it, move them to a neutral
  `scripts/awslc-core.ts` that iOS re-exports. Executor's call: pick the smaller diff.
- **ABIs: `arm64-v8a` and `x86_64`** (A3). For each ABI:
  - `cmake -GNinja -DCMAKE_TOOLCHAIN_FILE=$NDK/build/cmake/android.toolchain.cmake -DANDROID_ABI=<abi>
    -DANDROID_PLATFORM=android-<minSdk> -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF -DBUILD_TOOL=OFF
    -DBUILD_LIBSSL=OFF`;
  - build unprefixed, take the `nm` list, then rebuild with `-DBORINGSSL_PREFIX=TENTACLE_AWSLC`;
  - output: `libcrypto.a` plus the generated `symbol_prefix_include/` into
    `apps/mobile/modules/tentacle-pq/android/vendor/<abi>/`, which gets a new `.gitignore` line. **No binary is committed.**
- `$NDK` is the NDK version the prebuilt app declares (`ndkVersion` in the generated
  `apps/mobile/android/build.gradle`). `minSdk` comes from the same file. The script reads both and refuses a
  mismatched `$ANDROID_NDK_HOME` with both versions. That gives one NDK for the app and for aws-lc (A4).
- Post-build checks fail the script:
  - every global symbol in `libcrypto.a` is `TENTACLE_AWSLC_*`;
  - on arm64-v8a, `TENTACLE_AWSLC_mlkem_ntt_aarch64_asm` and `…mldsa_ntt_aarch64_asm` are defined
    (`ASM_SYMBOLS`, `awslc-ios-core.ts:28`);
  - the stamp (pin hash + shim hash + build-script hashes) is the same rule as iOS.
- Exit 2 names any missing prerequisite (NDK, ninja, go, cmake, perl) and how to install it, as `e2e/run.ts`
  does. It never skips silently.

#### 2. Native: `modules/tentacle-pq/android/`

- `CMakeLists.txt` builds `libtentaclepq.so` from:
  - the **same** `../awslc/tpq_awslc.c`, with `-DBORINGSSL_PREFIX=TENTACLE_AWSLC` and the vendor include dir (one shim, two bindings: A2);
  - `src/main/cpp/tpq_jni.c`, the JNI glue (`jbyteArray` ↔ buffers, lengths checked before any call);
  - the vendored `libcrypto.a`.

  Link flags: `-fvisibility=hidden`, `-Wl,--gc-sections`, `-Wl,-z,max-page-size=16384` (16 KB pages), and a
  version script that exports only `JNI_OnLoad` / `Java_*` (A5).
- `build.gradle` (Expo module):
  - `externalNativeBuild.cmake`, with `abiFilters "arm64-v8a", "x86_64"`;
  - a guard that fails the configure with `aws-lc for Android missing — run: bun scripts/awslc-android.ts`
    when `vendor/<abi>/libcrypto.a` is absent, so no APK is ever built without it;
  - a `copyNotices` task that puts the ONE tracked `ios/THIRD-PARTY-NOTICES.txt` into generated assets.
    That is no second tracked copy (A9).
- `TentaclePqModule.kt` (Expo Modules Kotlin DSL) mirrors the Swift bridge:
  - `Constant("cryptoKit") { false }`, `Constant("awsLc") { true }`, `Constant("backendOverride") { null }`;
  - the six `AsyncFunction`s with the leading `backend`: `"aws-lc"` is served, `"cryptokit"` → `cryptokit unavailable`,
    anything else → `unknown backend`;
  - `sigGenerate` ignores `preferSecureEnclave` and answers `keyStore: "software"`, `keyRef` = the 32-B seed (base64);
  - `sigSign` refuses any `keyStore` but `"software"`;
  - refusals are a `CodedException` whose message is `tentacle-pq: <fixed literal>`.
- `AwsLcCore.kt`, the Kotlin twin of `AwsLcCore.swift`, under the same rules:
  - a one-shot, 32-entry, `synchronized` handle table (the native `tpq_kem_key*` as a `Long`, freed on take or evict);
  - lengths checked first; ctx ≤ 255; verify never throws;
  - `PqChecks.encapsulationKeyIsReduced` ported from `PqCore.swift:40-47`, pinned by the same rejection row.
- **The test-only seed route stays out of Release (O4 parity).**
  - `tpq_mlkem768_from_seed` (the experimental API) is reached only through `src/androidTest` + a
    `tpq_jni_test.c` compiled when CMake gets `-DTPQ_TEST_JNI=ON`, which only the `debug` build type passes;
  - the Release `.so` must not export or contain a `from_seed` JNI entry. A script check on the built APK enforces this (Tests 3).
- `expo-module.config.json` becomes `"platforms": ["apple", "android"]` with
  `"android": { "modules": ["expo.modules.tentaclepq.TentaclePqModule"] }`.

#### 3. JS: selection without noble

- `selectPhoneKem` returns a union: `{ ok: true, kem, backend, reason }` | `{ ok: false, reason: "update-app" }`.
  In order:
  1. `os === "android"` with `native?.awsLc === true` → aws-lc, `reason: "android"`;
  2. iOS → the existing rows, except that every former noble branch now refuses
     (`bad-version`, `module-absent`, `module-unavailable`). `not-ios` refuses for any OS that is neither iOS nor Android.
- `selectPhoneSigner`: the Android line becomes android + `awsLc` → `pick("aws-lc", "android")`, and android
  without the module → `update-app`.
  - `PhoneSignerRefusal` loses `"unsupported-android"`. Its copy (`pq-select.ts:186`), the `pairing-flow.ts`
    failure kind (`:71,194-195,584-586`) and the tests asserting it go too;
  - pre-public, so no compat (AGENTS §7 protocol rule). That is UI copy, not wire.
- `phoneSignerLookup` is unchanged in shape. On Android, an `aws-lc` binding resolves to `awsLcSigner(native)`.
- **KEM refusal ⇔ signer refusal** for every input. A table test pins this. `App.tsx` wires a refused
  KEM as `unavailableKem()`, a `PqKem` whose every call rejects with `PqError(SIGNER_REFUSAL_MESSAGES["update-app"])`.
  The refusal path is still the signer's, before any dial (`pairing-flow.ts:578-590`, `connection.ts:303`).
  `unavailableKem` is defence in depth, never a silent fallback. The log line prints `backend=none reason=update-app`.
- `PqKem["backend"]` drops `"noble"` (`packages/transport/src/pq-native.ts`). That is a type, not wire.

#### 4. Noble removal (last step, after G0-AND passes)

- Delete `packages/transport/src/kem.ts`, the `./kem` export and the `@noble/post-quantum` dependency
  (`packages/transport/package.json:9,20`). Run `bun install` to regenerate `bun.lock`. The lock diff must drop only
  `@noble/post-quantum` (its deps `@noble/{ciphers,curves,hashes}` stay: other code uses them, `pq-auth.md:571-572`).
- `kem-timing-expo.ts`: drop `runKemTiming` (the noble timing probe). `runPqProbe` (native) stays.
  Update the import pin in `apps/mobile/test/kem-timing.test.ts:151`.
- **Deterministic KEM in tests (A10).** The fixture `packages/transport/test/vectors/mlkem768-fixed-v1.json` is
  generated ONCE, **before** kem.ts is deleted, by a scratch script that uses noble. The script and its output go into
  Execution, and the README gets provenance and a SHA-256.
  - It holds every `(seed → ek)` and `(ek, m → ct, ss)` the tests use.
  - `test/support/fixed-kem.ts` serves them and **self-verifies at load**: for each seeded entry, Bun derives
    `ek` from the seed (`importKey("raw-seed")` + `getPublicKey`) and decapsulates the recorded `ct` to the recorded `ss`.
    Any mismatch throws, and an input not in the fixture throws `not in mlkem768-fixed-v1`.
  - Decapsulation, including the tampered-`ct` implicit rejection (`noise-ikhfs.test.ts:536`), runs on Bun natively.
- Tests that only test noble itself (`kem.test.ts`, `kem-acvp.test.ts`, `kem-bun-crosscheck.test.ts`) are deleted with
  `kem.ts`. Their FIPS 203 properties are covered by `pq-bun-acvp.test.ts`, Swift `test:swift` and the new Android
  instrumented suite. `pq-bun-acvp.test.ts:97` checks Bun's encapsulation by decapsulating with the ACVP row's `dk`
  instead of comparing with noble.
- `pq-crosscheck.test.ts`: noble's `ml_dsa65` is replaced as the independent verifier. Bun verifies the CryptoKit
  fixture and the **new** `pq-crosscheck-awslc-android-v1.json`, exported from the emulator run in the same shape as
  `pq-crosscheck-cryptokit-v1.json`.
- Mobile tests: `nobleKem(random)` → `bunPq`, which needs only a working KEM. `fake-native-pq.ts` backs its KEM with
  `bunPq` handles. A test that needs determinism uses `fixed-kem.ts`.
- **Guard (A12).** `pq-noble-guard.test.ts` becomes repo-wide. Over `git ls-files`, it fails on any `noble/post-quantum`
  string in a tracked file except `*.md` (history docs and changelog fragments may name it). Separately it fails if
  `bun.lock` names the package, or if any `package.json` lists it.
- Comments that name `nobleKem` are updated (`pairing.ts:70`, `noise-channel.ts:161`, `pq-bun.ts:6`, `pq-native.ts:7`,
  `pq-select.ts:1-15`, `App.tsx:409-414`). `README.md:91` says the phone is native everywhere.

#### 5. Gate G0-AND: `bun run test:android` (on the Android dev host)

`scripts/android-pq-gate.ts`, a thin driver; pure decisions go in a `-core.ts` with unit tests. It runs, in order:

1. `awslc-android.ts`;
2. `expo prebuild --platform android --no-install` (into the gitignored `android/`);
3. boot or verify an **arm64-v8a** emulator (an Apple-silicon host runs arm64 images; x86_64 is
   verified by ELF and symbol checks only, A3);
4. `./gradlew :tentacle-pq:connectedDebugAndroidTest`: the instrumented vector + cross-check suite (Tests 3),
   which writes the aws-lc Android cross-check fixture, pulled with `adb`;
5. `./gradlew assembleRelease` + APK checks: the `.so` per ABI is 16 KB-aligned (`readelf -lW`, every LOAD align
   `0x4000`); its dynamic exports are only `JNI_OnLoad` / `Java_*`; no `from_seed`; the size report (A14);
6. the **v4 pairing + reconnect** on the emulator (A13):
   - `bun run e2e:mobile --platform android --flows android-pq`;
   - `run.ts` gains an `android` platform that reuses its `serve` / mock model / `tentacle pair` setup and swaps only the
     device layer: `adb install` of the Release APK, `adb reverse tcp:<port> tcp:<port>` so `127.0.0.1` reaches `serve`,
     Maestro on the emulator;
   - the new flow `android-pq.yaml` runs `_pair` (a v4 pairing, SAS asserted on both ends), asserts the session list, then
     `stopApp` / `launchApp` and asserts the session list again (a reconnect from the stored v4 record, signing from the
     stored seed);
   - the app log must then show, at every launch, `pq=kem backend=aws-lc reason=android` and
     `pq=sig backend=aws-lc reason=android` (`kem-backend.ts` pattern, extended).

   If `run.ts` cannot take an `android` device layer in about 200 lines without copying its setup, STOP and report
   (AGENTS §7: no parallel harness).

If the generated Android app fails to build or start for reasons outside this slice (an iOS-only module, push), the
executor may exclude that module from Android autolinking (`expo.autolinking.android.exclude`) **only** if it has no PQ
role, and records it in Execution. Otherwise STOP and report: Android parity is `eval/android-parity`, not this slice.

#### Orchestrator decisions (delegated; none weakens a §7 rule)

- **A1 — Same pin.** aws-lc v5.15.0, the same archive hash, imported from `awslc-ios-core.ts`. No second pin.
- **A2 — One C shim.** `tpq_awslc.c` is shared verbatim by iOS and Android. Android adds only `tpq_jni.c` (and the
  debug-only `tpq_jni_test.c`). A shim change rebuilds both, through the stamps.
- **A3 — ABIs `arm64-v8a` + `x86_64`** (the eval's pair). On the Apple-silicon dev host the emulator runs
  `arm64-v8a`, which is also the device ABI. `x86_64` is built and checked statically. Running it needs an x86 host,
  and that is a recorded follow-up.
- **A4 — One NDK:** the app's own `ndkVersion`. `ANDROID_PLATFORM` = the app's `minSdk`.
- **A5 — Prefixed + hidden + version script.** Prefixing as on iOS (parity, no clash with any BoringSSL in another
  `.so`). Hidden visibility plus a JNI-only export list, so the `.so` exposes nothing else.
- **A6 — Signing key = 32-B seed in the existing record** (`sigBackend: "aws-lc"`, `keyStore: "software"`), stored
  through `expo-secure-store` like iOS 18–25 (P3 O2). There is no hardware-backed ML-DSA on Android. The seed is wrapped
  by SecureStore's Keystore-backed encryption. This is the same trust level the eval assigns to aws-lc on iOS 18–25
  (`pq-auth.md:237`), so it does not weaken it. If Step 1(c) finds that the seed is backed up in a form readable off the
  device, STOP and ask the owner.
- **A7 — No backend override on Android.** There is only one backend. `backendOverride` is always `null`.
- **A8 — Remove `unsupported-android` outright** (type, copy, failure kind, tests). Pre-public, no shim.
- **A9 — Licence:** the one tracked `THIRD-PARTY-NOTICES.txt`, copied into the APK assets at build time.
- **A10 — Deterministic test KEM = a recorded, self-verifying fixture** (Design 4), not a test-only ML-KEM
  re-implementation. noble produces it once, before it is removed. Bun re-checks it on every run.
- **A11 — noble's ACVP/self tests are deleted with noble.** The properties live on in the three native harnesses and in
  Bun's ACVP test.
- **A12 — Guard = repo-wide tracked-file scan + lockfile + every `package.json`**, `*.md` excluded.
- **A13 — The pairing + reconnect gate goes through the existing e2e harness**, with an `android` device layer and one
  new flow. A reconnect = app relaunch + session list.
- **A14 — APK delta.**
  - Release APK `assembleRelease` with the module vs the same tree with `expo-module.config.json` set back to
    `["apple"]` (scratch only);
  - report per ABI the `lib/<abi>/libtentaclepq.so` size (`unzip -lv`) and the total APK size delta, in Execution;
  - no budget is set (the eval assumes no number, `:196`).
- **A15 — "CI on the emulator" = the mandatory local gate `bun run test:android`** on the dev host, as P3 O6 did for
  `test:swift`. A GitHub emulator job is a recorded follow-up (an Android SDK, an NDK and a ~3-min aws-lc build per run).
- **A16 — Order:** native + JS selection + gate first. Noble removal last, in its own commit, after G0-AND is green and
  the Android fixture is committed.
- **A17 — Changelog:** `changelog.d/pq-native-android.security.md`, text below.

### Files

In dependency order:

1. `scripts/awslc-android-core.ts` (pure) + `scripts/awslc-android.ts` (driver); `scripts/test/awslc-android.test.ts`;
   optionally `scripts/awslc-core.ts` (shared helpers moved, iOS re-exports); root `package.json` scripts
   `awslc:android` and `test:android`; `.gitignore` adds `apps/mobile/modules/tentacle-pq/android/vendor/`.
2. `apps/mobile/modules/tentacle-pq/android/`:
   - `build.gradle`, `CMakeLists.txt`, `src/main/AndroidManifest.xml`;
   - `src/main/cpp/tpq_jni.c`, `src/main/cpp/tpq_jni_test.c`, `src/main/cpp/tpq_exports.map`;
   - `src/main/java/expo/modules/tentaclepq/{TentaclePqModule,AwsLcCore,PqChecks}.kt`;
   - `src/androidTest/java/expo/modules/tentaclepq/AwsLcVectorsTest.kt` (assets from `packages/transport/test/vectors`
     via `sourceSets.androidTest.assets.srcDirs`, no copy);
   - `expo-module.config.json`; `modules/tentacle-pq/README.md` (Android section).
3. `packages/transport/src/pq-native.ts` (backend type), `packages/transport/test/vectors/pq-crosscheck-awslc-android-v1.json`
   (from the emulator) and `mlkem768-fixed-v1.json` + `README.md` provenance; `packages/transport/test/support/fixed-kem.ts`.
4. `apps/mobile/src/pq-select.ts`, `pq-native-expo.ts` (comment), `pairing-flow.ts`, `App.tsx`, `kem-timing-expo.ts`.
5. `apps/mobile/e2e/run.ts` (android device layer), `apps/mobile/e2e/kem-backend.ts` (android lines + sig line),
   `apps/mobile/e2e/flows/android-pq.yaml`, `scripts/android-pq-gate.ts` (+ `-core.ts` and test).
6. Noble removal (last): delete `packages/transport/src/kem.ts`, `test/{kem,kem-acvp,kem-bun-crosscheck}.test.ts`;
   edit `packages/transport/package.json`, `bun.lock` (by `bun install`), the transport and mobile tests listed in
   Preconditions, `apps/mobile/test/fake-native-pq.ts`, `pq-noble-guard.test.ts` (repo-wide), and the comments plus
   `README.md:91`.
7. `changelog.d/pq-native-android.security.md`:
   `- **Native post-quantum on Android; noble removed.** Android now pairs and connects over E2E v4 with ML-KEM-768 and ML-DSA-65 on aws-lc compiled into the app (the same pinned build as iOS 18–25); \`@noble/post-quantum\` is gone from every platform. Android devices pair once.`

No `protocol.d/` note: the wire is unchanged (FIPS 203/204 outputs do not depend on the backend; v4 is P5's).

### Failure modes

| Failure | What happens / how it converges |
|---|---|
| Pinned aws-lc fails to build with the app's NDK | Step 1 STOP. Report the NDK and the error. Never patch aws-lc, never re-pin silently. |
| Archive hash mismatch | The shared `archiveRefusal` path: exit non-zero with both hashes and the commit. Nothing built, old cache kept. |
| NDK on the host ≠ the app's `ndkVersion` | The script refuses with both versions. No mixed-NDK artefacts. |
| `vendor/<abi>/libcrypto.a` missing at Gradle configure | The guard fails the build with the `bun scripts/awslc-android.ts` command. No APK without aws-lc. |
| Stale vendor after a shim/pin change | The stamp differs, so it rebuilds (same rule as iOS). |
| Symbol clash with another BoringSSL `.so` | Prefixed + hidden + version script. The APK check fails on any export other than `JNI_OnLoad` / `Java_*`. |
| `.so` not 16 KB-aligned | The APK check fails (`readelf` LOAD align). |
| Test-only seed route reaches Release | The APK check fails on any `from_seed` symbol in the Release `.so`. |
| Native refusal text format differs on Android (Expo Kotlin exception wording) | The adapter forwards only a `tentacle-pq: <reason>` line, so the worst case is the generic `aws-lc <step> failed`, never key material. The instrumented and e2e runs force one refusal (bad backend name) and assert the literal reaches JS. |
| Handle table overflow / reuse | 32-entry one-shot table, oldest evicted and freed, unknown handle → `unknown decapsulation key` (instrumented test). |
| Bad `ek` (unreduced coefficient) | `PqChecks` refuses before encaps (rejection row, both platforms). |
| Android without the module (a broken build) | KEM and signer both `update-app`, refused before any dial. No noble, no classical. |
| Android record from the refusal era | None can exist: pairing was refused before any write (`pairing-flow.ts:578-590`). |
| SecureStore seed unreadable (reinstall, restore, Keystore key lost) | The record cannot sign → `RepairNeeded`, the existing P5 path. Never silent. |
| SecureStore backup readable off-device | Step 1(c). If true: STOP, owner question (A6). |
| Fixture KEM entry missing / wrong | `fixed-kem.ts` throws at load (self-check) or on lookup. A test never silently gets a random KEM. |
| A noble import sneaks back (source, test, lockfile, package.json) | The repo-wide guard goes red. |
| Generated Android app fails for non-PQ reasons | Exclude a non-PQ module from Android autolinking and record it, else STOP (scope). |
| Emulator unavailable / host off | `test:android` exits 2 naming the prerequisite. The gate is not passed, so do not merge. |

### Tests

Red before green (AGENTS §9). Mutations are recorded in Execution.

1. **Selector (`apps/mobile/test/pq-select.test.ts`), RED first on today's code.**
   - android + aws-lc module → KEM `aws-lc/android`, signer ok `aws-lc/android`;
   - android without the module → both `update-app`;
   - iOS rows unchanged except the former noble rows → `update-app`;
   - **for every row, KEM refused ⇔ signer refused**;
   - `phoneSignerLookup("aws-lc")` on Android → `awsLcSigner`.
   - Today's code answers `unsupported-android` / noble, so the new rows are red.
2. **Pairing/connect (`pairing-flow.test.ts`, `connection.test.ts`).** The Android-refusal cases are replaced: android +
   fake aws-lc module pairs and connects (v4, fake-native-pq). Android without the module is refused before any dial (0
   sockets). Mutation: let a refused KEM selection through with a working signer → the `unavailableKem` assertion goes red.
3. **Instrumented, on the emulator (`AwsLcVectorsTest.kt`):**
   - 25 ML-KEM keyGen rows (debug seed route), 10 NIST decaps rows (2400-B `dk`), 25 ML-DSA keyGen + 15 sigVer rows
     with ctx;
   - `pq-crosscheck-v1.json` (Bun) and `pq-crosscheck-cryptokit-v1.json`: derive, decapsulate (including implicit
     rejection), verify with ctx; refuse an empty or flipped ctx and a 256-B ctx;
   - bad `ek` refused, unknown or used handle refused, table eviction;
   - writes `pq-crosscheck-awslc-android-v1.json`.

   Mutations (each must go red, then revert): JNI drops the ctx (length 0); decaps returns the ciphertext head;
   `PqChecks` always true.
4. **Transport (`pq-crosscheck.test.ts`).** Bun verifies the Android fixture's signature with ctx and refuses it with an
   empty ctx, and decapsulates its `ct`. Mutation: flip one byte of the fixture's `sig` → red.
5. **Build scripts (`scripts/test/awslc-android.test.ts`, gate core test).** NDK-version refusal, stamp decision,
   export-list filter (`JNI_OnLoad` / `Java_*` only), LOAD-align parse, `from_seed` detector, prerequisite → exit 2.
6. **Fixture KEM (`packages/transport/test/fixed-kem.test.ts`).** It loads and self-verifies. A corrupted `ss` in a copy
   → throws. An unknown seed → throws. `noise-ikhfs.test.ts`'s pinned v4 transcript stays byte-identical on the fixture
   KEM (the existing pin is the red/green: a wrong fixture breaks it).
7. **Guard (`pq-noble-guard.test.ts`).** Red BEFORE removal (it finds the 6 files of the Repro), green after. Mutation:
   re-add `"@noble/post-quantum"` to one `package.json` → red.
8. **e2e (`bun run test:android`).** `android-pq` flow: v4 pairing (SAS both ends) + relaunch reconnect + both log lines.
   Before the change: the flow fails at pairing with "Pairing isn't supported on Android yet" (recorded as the red).
9. **Full gate:** `bun run check` (typecheck, lint, tests) and `bun run test:swift` (the shared shim and the iOS harness
   still green), plus `bun run test:android` on the dev host.

#### Execution steps (for the executor)

- **Step 0 — dev host setup (user space, the Android dev host only; never this Mac).**
  - Android cmdline-tools into a user directory; `sdkmanager` for platform-tools, the emulator, an `arm64-v8a` system
    image of the app's `targetSdk`, the platform, and the NDK at the app's `ndkVersion` (read it after a first
    `expo prebuild` there);
  - `brew install ninja go` (user Homebrew);
  - Maestro (as the iOS harness uses);
  - a scratch checkout of this branch on the host (by the orchestrator's notes). Never commit there.
  - Record the installed versions in Execution, with no host names, users, addresses or paths.
- **Step 1 — STOP gate:**
  - (a) the prefixed `arm64-v8a` build of the pin with the app's NDK;
  - (b) the native probe on the emulator (Load-bearing assumption);
  - (c) read how `expo-secure-store` 58.0.3 stores values on Android (Keystore key, backup rules) and record it with
    file:line from its sources.

  STOP if (a)/(b) fail, or (c) shows an off-device-readable backup.
- Then Files 1→5, the gate, then 6 (noble removal), then the full gate.

## Execution

*— claude-opus-5-5, 2026-12-06*

**Repro re-run** (this branch, before any edit): identical to Context — `signer {"ok":false,"reason":"unsupported-android"}`, `kem noble not-ios`.

**Step 0 — Android dev host (the second Mac, arm64), user space.** Installed: Android cmdline-tools 13114758
(`latest`), platform-tools, emulator, `platforms;android-36` + `android-37.0`, `build-tools;37.0.0` + `36.0.0`,
`ndk;27.1.12297006`, `cmake;3.22.1`, `system-images;android-36;google_apis_ps16k;arm64-v8a` (a **16 KB-page**
image, `getconf PAGE_SIZE` = 16384), AVD on a Pixel 7 profile; Homebrew `ninja`, `go`. Already there: JDK 17, Homebrew
cmake, Bun 1.4.5. The branch is rsynced to a scratch directory there (no git, never committed from).

**Plan drift (precondition):** the generated `android/build.gradle` declares **no** `ndkVersion`/`minSdk`. Expo's
root-project plugin takes them from react-native's `gradle/libs.versions.toml` (the `expoLibs` catalog,
`expo-modules-autolinking` `ExpoAutolinkingSettingsExtension.kt:99-133`, `ExpoRootProjectPlugin.kt:202-208`), with
`android.minSdkVersion` in `gradle.properties` as the only override. `awslc-android-core.ts` `appToolchain` reads
exactly that. Today: NDK `27.1.12297006`, minSdk 24, targetSdk 36, compileSdk 37 (react-native 0.88.0).

**Step 1 — STOP gate: PASSED.**

- (a) `bun scripts/awslc-android.ts` on the host: both ABIs built from the pin in 1 min 24 s, every global
  `TENTACLE_AWSLC_*`, `…mlkem_ntt_aarch64_asm` / `…mldsa_ntt_aarch64_asm` defined on arm64-v8a:
  `awslc-android: built arm64-v8a + x86_64 (aws-lc v5.15.0, NDK 27.1.12297006)`.
- (b) a 30-line C probe (scratch `probe.c` + generated `probe_data.h`: ACVP keyGen tcId 26 and Bun's
  `pq-crosscheck-v1.json` ML-DSA row), compiled with the NDK clang against the SAME `tpq_awslc.c` and the vendored
  prefixed `libcrypto.a`, run by `adb shell` on the arm64 emulator:
  ```
  mlkem keyGen acvp row: MATCH
  mldsa verify bun sig with ctx: 1
  mldsa verify bun sig empty ctx: 0 (want 0)
  PROBE PASS
  ```
  The first run segfaulted (rc 139) before printing: the executable was linked with the default 4 KB
  `max-page-size` on a 16 KB-page kernel. With `-Wl,-z,max-page-size=16384` (what A5 prescribes for the `.so`) it
  passes. That is direct evidence the APK's 16 KB-alignment check is load-bearing, not cosmetic.
- (c) `expo-secure-store` 58.0.3 on Android: values live in SharedPreferences `"SecureStore"`
  (`SecureStoreModule.kt:361-362,375`), each AES-256-GCM-encrypted under an `AndroidKeyStore` key
  (`AESEncryptor.kt:58-62,143`, `SecureStoreModule.kt:376`), which is non-exportable. The config plugin (applied: it is
  in `app.json` `plugins`, default `configureAndroidBackup = true`, `plugin/src/withSecureStore.ts:32`) sets
  `fullBackupContent` / `dataExtractionRules` that **exclude** the `SecureStore` prefs from cloud backup AND
  device transfer (`res/xml/secure_store_data_extraction_rules.xml:5-12`, `secure_store_backup_rules.xml:4-7`); the
  generated manifest carries both attributes. So the seed is not backed up, and a copy would be ciphertext under a key
  that never leaves the device. A6 holds; no owner question.

**Files 1 — build (DONE).** `scripts/awslc-android-core.ts` (pure: `appToolchain`, `ndkRefusal`, `androidCmakeArgs`,
`elfSymbolList`/`elfSymbolProblems`, `missingPrerequisites`, and the APK checks `loadAlignProblems`, `exportProblems`,
`fromSeedProblems`), `scripts/awslc-android.ts` (driver), `scripts/test/awslc-android.test.ts` (21 pass), root
script `awslc:android`, `.gitignore` (`android/vendor/`, `build/`, `.cxx/`). Drift:
- the pin, `archiveRefusal`, `stampFor`/`needsRebuild` and `noticesRefusal` are imported from `awslc-ios-core.ts`; the
  ~25-line download/unpack (`ensureSource`) is re-written in the Android driver against the SAME cache dir and the SAME
  refusal, because the iOS driver runs `main()` on import and moving it would change the iOS stamp (an iOS rebuild) for
  no behaviour change. The smaller diff (plan: executor's call);
- ELF names carry no leading `_`, so the Mach-O `prefixSymbolList` would drop every symbol: `elfSymbolList` is the ELF twin;
- the stamp's `build` hash also covers the NDK version and minSdk.

**Files 2 — native module (DONE, emulator-verified).** `modules/tentacle-pq/android/`: `build.gradle`,
`CMakeLists.txt`, `AndroidManifest.xml`, `src/main/cpp/{tpq_jni.c,tpq_jni_test.c,tpq_exports.map}`,
`src/main/java/expo/modules/tentaclepq/{TentaclePqModule,AwsLcCore,PqChecks}.kt`,
`src/androidTest/java/expo/modules/tentaclepq/{AwsLcVectorsTest,AwsLcTestNative}.kt`; `expo-module.config.json`
gains android. `./gradlew :tentacle-pq:connectedDebugAndroidTest` on the arm64 16 KB emulator:
`Finished 13 tests on tpq36(AVD) - 16` · `BUILD SUCCESSFUL` (25 ML-KEM keyGen ek+dk rows, 10 decaps rows, 10 ek-check
rows, Bun + CryptoKit fixtures incl. implicit rejection, round trip / one-shot / eviction at 33 / lengths, 25 ML-DSA keyGen,
15 sigVer, both fixtures' signatures with ctx and refused with empty / flipped / 256-B ctx, sign-with-ctx + seed storage,
refusals, and the fixture writer). Drift:
- the version script exports `Java_*` only: the NDK links with `--no-undefined-version`, and there is no `JNI_OnLoad`
  (the first build failed on exactly that);
- `Constant("awsLc")` is `AwsLcNative.loaded`, not a literal `true`: the app also packages armeabi-v7a/x86, where no
  `.so` is built (A3), so such a device answers `awsLc: false` → `update-app` before any dial, instead of
  "native call failed" mid-pairing;
- `kemDk` / `kemFromDk` are test-only JNI too (only `tpq_jni_test.c`), so the Release `.so` binds the production calls only;
- the fixture is pulled with `-Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true` + `adb exec-out run-as
  expo.modules.tentaclepq.test cat files/pq-crosscheck-awslc-android-v1.json` (connectedAndroidTest otherwise uninstalls
  the test APK and its files), then normalized to 2-space JSON.

Mutations (Tests 3, each run = 13 tests executed on the emulator; scratch `mutate-itest.sh`):
```
M1 JNI drops the ctx (length 0) in sigVerify        rc=1  (red)
M2 decaps returns the ciphertext head               rc=1  (red)
M3 PqChecks.encapsulationKeyIsReduced always true   rc=1  (red)
restored                                            rc=0  Finished 13 tests
```

**Files 3 (partial) — transport.** `pq-native.ts`: `PqKem["backend"]` gains `"none"` (the refusing stand-in). `"noble"`
stays until Files 6 deletes `kem.ts`, so each step typechecks. `vectors/pq-crosscheck-awslc-android-v1.json` (from the
emulator). Not done: `mlkem768-fixed-v1.json`, `test/support/fixed-kem.ts`, README provenance (Files 6 prerequisites).

**Files 4 — JS selection (DONE except `pq-native-expo.ts` comment).** `pq-select.ts`: `selectPhoneKem` returns the
union; Android + `awsLc` → `aws-lc/android`; every former noble row → `update-app`; `selectPhoneSigner` Android +
`awsLc` → `aws-lc/android` (`preferSecureEnclave: false`); `unsupported-android` removed (type, copy); `unavailableKem()`
added; `PhoneKemInput` loses its now-unused `random`. `pairing-flow.ts`: the `unsupported-android` failure kind is gone.
`App.tsx`: `PHONE_KEM_SELECTION`, a refused KEM wired as `unavailableKem()`, log `backend=none reason=update-app`.
`kem-timing-expo.ts`: `runPqProbe` takes the union (`runKemTiming`, noble, stays until Files 6).

Tests 1/2 — RED on the old selector (before the code change): `13 pass · 39 fail` in `pq-select.test.ts`, every new row
failing on its assertion (no `ok`, `unsupported-android`, `noble`). GREEN after: `pq-select` 52 pass; with
`pairing-flow` + `connection`: 113 pass / 0 fail; `tsc -p apps/mobile` clean. New: the KEM ⇔ signer equivalence table;
Android pairs over v4 AND reconnects from the stored aws-lc record against the REAL daemon through the real selectors
(`pairing-e2e.test.ts`, fake module, every native call `aws-lc`, `sigSign` on the reconnect); Android/iOS without the module
refused with 0 dials (`pairing-flow`, `connection`). Mutations:
```
Ma a refused iOS KEM selection let through (→ aws-lc)   4 fail (incl. "KEM refused ⇔ signer refused")
Mc unavailableKem resolves instead of rejecting         1 fail (the unavailableKem test)
restored                                                77 pass / 0 fail
```

**Tests 4 (DONE).** `pq-crosscheck.test.ts` gains "the Android aws-lc fixture reads back on Bun" (own output for Bun's
key; Bun decapsulates its `ct`; verifies its signature with ctx, refuses empty ctx): 10 pass. Mutation: one hex digit of
the fixture's `sig` flipped → `9 pass · 1 fail`; restored → 10 pass.

**NOT DONE (this run ran out of context; next executor continues here, in this order):**
1. `pq-native-expo.ts` comment (Files 4).
2. Files 5: the Android device layer in `apps/mobile/e2e/run.ts`, `kem-backend.ts` android + sig lines, flow
   `android-pq.yaml`, `scripts/android-pq-gate.ts` + `-core.ts` + test (the APK checks already exist and are tested in
   `awslc-android-core.ts`), then re-add the root script `test:android` (removed for now so no script points at a
   missing file). Then the gate run on the host: Release APK checks (16 KB LOAD align, `Java_*`-only exports, no
   `from_seed`), the A14 size delta, the e2e v4 pairing + relaunch reconnect, and the e2e red on `main`.
3. Files 6 (noble removal) with the fixed-KEM fixture generated by noble FIRST; the repo-wide guard red→green.
4. Changelog: the fragment currently omits the noble clause (not yet true); append it with Files 6.
5. `bun run test:swift` (the shim is unchanged, so expected green) and the full gate.

Host state for the next run: SDK/NDK/emulator installed (Step 0), AVD `tpq36`, the branch rsynced to a scratch
directory with `vendor/` built and `android/` prebuilt; the gate ran nothing else there.

### Fix round 1

*— claude-opus-5-5, 2026-12-06*

Against Review round 1 (HIGH 1, MEDIUM 2, MEDIUM 3).

**Done (Files 4 rest + Files 5):**
- `pq-native-expo.ts:7-9`: the comment no longer says Android gets noble.
- `e2e/kem-backend.ts`: a `PqTarget` (`IosMajor | "android"`). On Android, every launch must log BOTH
  `pq=kem backend=aws-lc reason=android` and `pq=sig backend=aws-lc reason=android`, and no other selection line.
  iOS behaviour is unchanged.
- `e2e/android-device.ts` (new, the device layer only): `pickSerial`, a clean `adb install`, `adb root` (a Release APK
  is not debuggable, so `run-as` is refused; a `google_apis` image allows root), `adb reverse` of the `serve` and relay
  ports, and the app log read from `files/`.
- `e2e/run.ts` (+162 lines, no copy of the setup): `--platform android [--apk] [--udid <serial>]`. It skips the
  simulator, CocoaPods and Swift steps, then reuses `serve`, the mock model, the relay, `tentacle pair`, the seed, the
  hooks and `spawnFlow`. One attempt per flow, then `androidKemCheck` (relaunch, then poll the log).
- `e2e/flows/android-pq.yaml` (new; not in the iOS `FLOWS`): a v4 pairing with the SAS asserted on both ends, the
  session list (the first dial), then `stopApp` / `launchApp` and the session list again (the reconnect). `_pair` is
  not reused: its `clearKeychain` and Face ID `_unlock` are iOS-only, and an emulator with no screen lock runs the app
  unlocked (`app-lock.ts:256-261`). The notification prompt is optional: the emulator grants the permission without
  showing it.
- `scripts/android-pq-gate.ts` + `-core.ts` + `scripts/test/android-pq-gate.test.ts` (5 pass); root `test:android`.
  The steps, in order: aws-lc, prebuild, the instrumented suite, `assembleRelease`, then the APK checks (16 KB LOAD
  align, JNI-only exports, no `from_seed`, every ABI's `.so` present, size line), then the e2e.
- Tests: `e2e-android.test.ts` (new, 4); `kem-backend-e2e.test.ts` +2. Two existing guards were adjusted:
  `e2e-flows.test.ts`, because the flow files are `FLOWS` + the Android flow, and `e2e-preflight.test.ts`, because its
  regex now reads the `android ?` selector. 54 + 111 pass.

**Mutation:** in `checkKemBackend`, Android checks only the KEM prefix → `kem-backend-e2e` 9 pass · 1 fail (the
"KEM AND signer" row). Restored → 10 pass.

**e2e on the emulator (the Android dev host, arm64 16 KB AVD), BLOCKER found:**
1. The branch's Release APK fails `android-pq` at `pair-confirm.js`: `the phone never claimed the pairing code`. The
   phone shows "Can't reach the computer at its addresses". Cause: the merged manifest has no
   `usesCleartextTraffic` (`aapt2 dump xmltree`: only `targetSdkVersion=36`), and Android ≥ 9 then refuses every
   cleartext socket, including `ws://127.0.0.1` through `adb reverse`. The phone dials computers over `ws://` (Noise
   on top). iOS allows this with `NSAllowsLocalNetworking` (`app.json:21-23`); Android has no equivalent in
   `app.json`. So **no Release Android build can reach a computer over the LAN**. This is outside the approved
   Implementation, so it is not changed here (see the owner question below).
2. Scratch experiment, on the host only and never in the repo: the same tree with `android:usesCleartextTraffic="true"`
   added to the generated (gitignored) manifest, `assembleRelease`, then the same harness:
   ```
   KEM OK — expected "…pq=kem backend=aws-lc reason=android + …pq=sig backend=aws-lc reason=android"; found: info link-status pq=kem backend=aws-lc reason=android | info link-status pq=sig backend=aws-lc reason=android
   ✓ android-pq (Android) pass
   GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 78 s)
   ```
   So the PQ path holds end to end on Android: the v4 pairing with SAS on both ends, the first dial, the reconnect
   after a relaunch from the stored seed, and both selection lines on aws-lc.

**Owner question (blocks G0-AND):** add `"android": { "usesCleartextTraffic": true }` to the `expo-build-properties`
plugin in `app.json`? This is the Android counterpart of iOS `NSAllowsLocalNetworking`: the traffic is Noise/E2E v4
inside the socket. Android cannot scope cleartext to the LAN, because `network_security_config` takes domains and IP
literals but no ranges. So the flag is app-wide.

**Red on `main` (e77dae33).** The red APK is `main`'s app files (`App.tsx`, `pq-select.ts`, `pairing-flow.ts`,
`kem-timing-expo.ts`, `pq-native-expo.ts`, transport `pq-native.ts`, the Apple-only `expo-module.config.json`) in the
same scratch tree with the same cleartext manifest. This branch's harness ran against it:
```
KEM FAIL — expected "…aws-lc reason=android + …"; found: info link-status pq=kem backend=noble reason=not-ios
FAILED runScriptCommand Error: pair-confirm failed: 500 {"ok":false,"error":"the phone never claimed the pairing code …"}
GATE FAIL — 0 passed, 1 failed (of 1; 127 s)
```
Green on the branch: the `GATE PASS` above.

**MEDIUM 3: one refusal forced on e2e.** The branch built with `expo-module.config.json` set back to `["apple"]` (so
the module is absent: the same selector row as iOS `module-absent`). Result: `pair-confirm failed … never claimed`, and
the phone shows "Update the app — this build can't sign in to tentacle (post-quantum)". So the refusal reaches the user,
and nothing is dialled. `GATE FAIL` (expected).

**A14 (Release APKs, same tree; the module APK has the scratch cleartext flag, +24 B against the plain one):**
`lib/arm64-v8a/libtentaclepq.so` 1,809,160 B, `lib/x86_64/libtentaclepq.so` 1,954,904 B (both stored);
APK 115,832,790 B with the module against 112,041,117 B without it, so **+3,791,673 B (+3.62 MiB)**.

**iOS path of the changed harness:** `scripts/e2e-gate.sh <sim> --only 01-shell` gave
`KEM OK — … backend=cryptokit reason=ios26` · `GATE PASS — 1 passed, 0 failed (of 1; 54 s)`.

The scratch manifest on the host was restored afterwards (0 `usesCleartextTraffic`).

**Still NOT DONE (next round, in this order):**
1. The owner's cleartext answer. If yes: `app.json` `expo-build-properties.android.usesCleartextTraffic`, then a full
   `bun run test:android` on the host. `G0-AND PASS` is the merge gate (not yet run as one command; every step of it
   ran separately above).
2. Files 6 (noble removal): first the fixed-KEM fixture generated by noble, then the repo-wide guard red→green. Then
   the changelog's noble clause.
3. `bun run test:swift` and the full gate.

### Fix round 2

*— claude-opus-5-5, 2026-12-06*

Against Review round 2 (HIGH 1 still open, MEDIUM 2).

**HIGH 1a — cleartext flag (owner YES).** `apps/mobile/app.json:39-41`: `expo-build-properties` gains
`"android": { "usesCleartextTraffic": true }`. On the Android dev host, a clean prebuild of the COMMITTED tree writes
`usesCleartextTraffic="true"` into the generated manifest (checked). Red = Fix round 1's run of the same tree without
the flag (`pair-confirm … never claimed`).

**HIGH 1b — `G0-AND PASS` as ONE command** (`bun run test:android` on the host, this branch's tracked files, the flag
from `app.json`, no scratch edit; the arm64 16 KB AVD):
```
── aws-lc for Android … ── expo prebuild (android) …
── instrumented vectors + cross-check (emulator): … BUILD SUCCESSFUL in 52s
── Release APK: … BUILD SUCCESSFUL in 2m 4s
size: lib/arm64-v8a/libtentaclepq.so 1766.8 KiB · lib/x86_64/libtentaclepq.so 1909.1 KiB · APK 110.47 MiB
  KEM OK — … found: info link-status pq=kem backend=aws-lc reason=android | info link-status pq=sig backend=aws-lc reason=android
✓ android-pq (Android) pass
GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 78 s)
G0-AND PASS
```
(A first try exited 2, `missing prerequisites: maestro`: the gate's prerequisite check works; Maestro was installed but
not on that shell's PATH.)

**HIGH 1c — Files 6, noble removal.**
1. Fixture first, while noble still existed. A scratch recorder took the place of `test/support/fixed-kem.ts`: it
   wrapped noble's `kemKeygen` / `kemEncapsulate` / `kemDecapsulate`, and `noise-ikhfs.test.ts` ran against it
   (32 pass). It captured 2 seeds, 3 encapsulations and 5 decapsulations. Two decapsulation rows changed between two
   runs: they decapsulate a random Bun ciphertext, so no fixture can hold them. The generator
   (`gen-fixed.ts`: keep a decapsulation row only if its `ct` is a recorded encapsulation) wrote
   `vectors/mlkem768-fixed-v1.json`: 2 keygen rows, 3 encaps rows, 3 decaps rows, SHA-256
   `ebfc40f8…3a0b` (full hash and provenance in `vectors/README.md`).
<details><summary>Recorder and generator (scratch, run once; pasted because <code>.tentacle/tmp</code> is gitignored)</summary>

```ts
// test/support/fixed-kem.ts during the recording run ONLY (noble still present)
import { writeFileSync } from "node:fs";
import { kemDecapsulate as nd, kemEncapsulate as ne, kemKeygen as nk } from "../../src/kem.ts";
export { KEM_CIPHERTEXT_BYTES, KEM_MESSAGE_BYTES, KEM_PUBLIC_KEY_BYTES, KEM_SEED_BYTES,
  KEM_SHARED_SECRET_BYTES, KemError } from "../../src/pq-native.ts";
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const keygen = new Map(), encaps = new Map(), decaps = new Map(), seedOf = new Map<string, string>();
const flush = () => writeFileSync("<scratch>/recorded.json", JSON.stringify({
  keygen: [...keygen.values()], encaps: [...encaps.values()], decaps: [...decaps.values()] }));
export function kemKeygen(seed: Uint8Array) {
  const k = nk(seed); keygen.set(hex(seed), { seed: hex(seed), ek: hex(k.publicKey) });
  seedOf.set(hex(k.secretKey), hex(seed)); flush(); return k;
}
export function kemEncapsulate(ek: Uint8Array, m: Uint8Array) {
  const s = ne(ek, m);
  encaps.set(hex(ek) + hex(m), { ek: hex(ek), m: hex(m), ct: hex(s.cipherText), ss: hex(s.sharedSecret) });
  flush(); return s;
}
export function kemDecapsulate(ct: Uint8Array, sk: Uint8Array) {
  const ss = nd(ct, sk); const seed = seedOf.get(hex(sk));
  if (seed !== undefined) decaps.set(seed + hex(ct), { seed, ct: hex(ct), ss: hex(ss) });
  flush(); return ss;
}
```

```ts
// Run ONCE, while noble still exists: turns the recorder's capture of every
// deterministic noble call in noise-ikhfs.test.ts into mlkem768-fixed-v1.json.
// Decaps rows whose ct is not one of the recorded encaps (a random Bun ct) are dropped.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import r from "./recorded.json";

const cts = new Set(r.encaps.map((e) => e.ct));
const up = (h: string): string => h.toUpperCase();
const fixture = {
  name: "mlkem768-fixed-v1",
  source: "@noble/post-quantum 0.7.1 ml_kem768 (keygen(seed), encapsulate(ek, m), decapsulate)",
  keygen: r.keygen.map((k) => ({ seed: up(k.seed), ek: up(k.ek) })),
  encaps: r.encaps.map((e) => ({ ek: up(e.ek), m: up(e.m), ct: up(e.ct), ss: up(e.ss) })),
  decaps: r.decaps
    .filter((d) => cts.has(d.ct))
    .map((d) => ({ seed: up(d.seed), ct: up(d.ct), ss: up(d.ss) })),
};
const text = `${JSON.stringify(fixture, null, 2)}\n`;
const out = process.argv[2];
if (!out) throw new Error("usage: gen-fixed.ts <out.json>");
writeFileSync(out, text);
console.log(
  fixture.keygen.length,
  fixture.encaps.length,
  fixture.decaps.length,
  createHash("sha256").update(text).digest("hex"),
);
```

The generator printed `2 3 3 ee3c6e29…`. The `source` field was then reworded so that the file does not spell the
package name (the guard scans every tracked JSON file). That gives the committed hash `ebfc40f8…`.

</details>

2. `test/support/fixed-kem.ts`: the sync `kemKeygen` / `kemEncapsulate` / `kemDecapsulate` that `noise-ikhfs.test.ts`
   needs. At load, `verifyFixture` re-derives every `ek` with Bun (`importKey("raw-seed")` + `getPublicKey`) and
   decapsulates every recorded `ct` to its `ss`; a mismatch throws. An input it does not hold throws
   `… not in mlkem768-fixed-v1`. Encapsulation keeps the FIPS 203 modulus check (an unreduced `ek` → `KemError`),
   which the crafted-`ek` test needs. The pinned v4 transcript is byte-identical (`noise-ikhfs` 32 pass).
   `fixed-kem.test.ts` (new, 5): loads, Bun reproduces it, a corrupted `ss` / decaps `ss` / `ek` is refused, an
   unknown seed / `(ek, m)` / `(seed, ct)` throws, a bad length or an unreduced `ek` is a `KemError`.
3. Tests moved off noble:
   - `noise-ikhfs`: two tests decapsulate a random Bun ciphertext; they now decapsulate on Bun (`acceptNative`,
     `bunKem.decapsulate`).
   - `noise-channel`: `kemPublicKey` comes from Bun's seed route, `encapsulate()` is Bun's (async), and the held-op
     fake KEM is backed by `bunKem`.
   - `pq-crosscheck`: Bun checks its own rows (derive, decapsulate, implicit rejection, ML-DSA with and without ctx).
     The independent readers are CryptoKit / aws-lc (`test:swift`) and Android (`AwsLcVectorsTest`), whose fixtures
     Bun reads back. noble's `ml_dsa65` is gone.
   - `pq-bun-acvp`: noble's two comparisons replaced. See Drift 1.
   - Mobile: `nobleKem(…)` → `bunPq` in 7 test files (35 sites). `fake-native-pq.ts` is backed by `bunPq` handles.
4. Deleted `src/kem.ts` and `test/{kem,kem-acvp,kem-bun-crosscheck}.test.ts`. Dropped the `./kem` export and the
   dependency (`packages/transport/package.json`). `bun.lock`: −3 lines, the package only. A plain `bun install` also
   re-nested some `@tentacle/mobile/react-native` entries, unrelated to this change. So the lock is HEAD's minus
   noble's two entries, and `bun install --frozen-lockfile` accepts it (`no changes`).
5. `kem-timing-expo.ts`: `runKemTiming` (the noble probe) removed. Also removed: its `__DEV__` call in `App.tsx` and its
   import. `runPqProbe` stays. The `kem-timing.test.ts` wiring pin now asserts `{ runPqProbe }` only and that
   `runKemTiming` is gone. `measureKem` / `kemTimingFields` in the pure `kem-timing.ts` are left as they are (their
   own unit tests still pass; no caller in the app).
6. Comments: `pq-native.ts` (header, seed / `m` / handle docs; the `backend` union loses `"noble"`), `pq-bun.ts:6`,
   `noise-channel.ts:161`, `pairing.ts:70`, `connection.ts:94`. `README.md:88-91`: the phone is native everywhere.
7. Guard (A12): `pq-noble-guard.test.ts` is now repo-wide. Over `git ls-files`, every non-`*.md` file is scanned for
   the package name. Separately, `bun.lock` and every `package.json` dependency field are checked. The guard also
   checks that the scan is not vacuous, and the phone↛`pq-bun` rule is kept. The name is built from parts, so the guard
   does not match itself.
   - **Red before removal** (the new guard on the tree with `kem.ts`, `package.json` and `bun.lock` still present):
     `(fail) … no tracked file outside Markdown names it` · `(fail) … the lockfile does not resolve it, and no
     package.json lists it` · 3 pass / 2 fail.
   - **Green after:** 5 pass.

**After the removal, on the devices:**
- `bun run test:android` on the host, on the post-removal tree: aws-lc, prebuild, the instrumented suite (`BUILD
  SUCCESSFUL in 52s`), the Release APK (`2m 9s`) and the APK checks all passed: `size: … arm64-v8a 1766.8 KiB · x86_64
  1909.1 KiB · APK 110.43 MiB`, which is −0.04 MiB with noble's JS gone. Then the e2e step failed:
  ```
  [pair] Paired 'iPhone' (…) … [pair] exit 0
  KEM FAIL — expected "…aws-lc reason=android + …"; found: (no selection line in the log)
  G0-AND FAIL — e2e v4 pairing + reconnect (android-pq) (exit 1)
  ```
  The pairing and the Maestro flow passed. Only the post-flow log check found nothing within `KEM_WAIT_MS` (8 s,
  `run.ts:1530`) after `relaunch`. I re-ran ONLY that step on the same APK
  (`bun apps/mobile/e2e/run.ts --platform android --apk …`):
  ```
  KEM OK — … found: info link-status pq=kem backend=aws-lc reason=android | info link-status pq=sig backend=aws-lc reason=android
  ✓ android-pq (Android) pass
  GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 79 s)
  ```
  So this is a timing flake in the harness's log poll (1 run of 3 today), not in the PQ path. The removal touched only
  the dead `__DEV__` timing effect in `App.tsx`. It is NOT fixed here, because that would change `KEM_WAIT_MS` (shared
  with iOS) outside this round's findings. It is listed for the reviewer.
- iOS, `scripts/e2e-gate.sh <sim> --only 01-shell` on the post-removal tree: `KEM OK — … backend=cryptokit
  reason=ios26` · `GATE PASS — 1 passed, 0 failed (of 1; 58 s)`.

**MEDIUM 2 — changelog.** `changelog.d/pq-native-android.security.md` now uses the plan's text, which is now true
(G0-AND PASS, noble gone). It adds one honest sentence about the app-wide cleartext flag.

**Mutations** (each reverted, then green again):
- `@noble/post-quantum` re-added to `packages/transport/package.json` → guard 3 pass / 2 fail;
- `verifyFixture`'s `ek` comparison disabled → `fixed-kem.test.ts` 4 pass / 1 fail ("a corrupted … ek is refused");
- `J(z ‖ c)` computed with `d` instead of `z` → `pq-bun-acvp` 14 pass / 1 fail (implicit-rejection row).

**Tests run:**
- `packages/transport/test/` and the 11 touched or affected mobile test files: 591 pass / 0 fail;
- changelog tests: 21 pass;
- `bun run test:swift`: 60 tests, 0 failures;
- `bunx biome check` on every changed path: clean.

**Drift from the Implementation:**
1. `pq-bun-acvp.test.ts:97` was to decapsulate with the ACVP row's `dk`. Bun refuses that key. Probe:
   `importKey("pkcs8", <expandedKey dk>)` → `NotSupportedError: Importing an ML-KEM PKCS#8 key without a seed is not
   supported`. So:
   - the encapsulation test round-trips Bun's encapsulation to a published `ek` through that row's `d ‖ z` key;
   - the implicit-rejection test now checks Bun against FIPS 203's own formula `J(z ‖ c) = SHAKE256(z ‖ c, 32)`,
     computed with `node:crypto`. That is independent of every KEM implementation and stronger than the noble
     comparison.
   - The 2400-byte `dk` decapsulation rows run on the phone's backends (Swift, `AwsLcVectorsTest`).
2. `fixed-kem.ts` serves decapsulation from recorded `(seed, ct → ss)` rows, which Bun verifies at load, rather than
   calling Bun at each use. Bun's decapsulation is async, and `noise-ikhfs`' helpers are sync. A `ct` the fixture
   cannot hold is decapsulated on Bun directly (2 tests).
3. `noise-channel.test.ts` needed no fixture: nothing in it is byte-pinned to a KEM output.

### Fix round 1 (Review Round 3, resumed)

*— claude-sonnet-5-5, 2026-12-06*

- **Push-ask guard (HIGH).** True behaviour per Review Round 3: Maestro's Android `launchApp` grants `POST_NOTIFICATIONS`, so
  the explainer never shows. `e2e-push-ask-flows.test.ts` exempts `android-pq.yaml` (`ANDROID_GRANTED`, with that reason) and a new test
  pins `- assertNotVisible: "<PUSH_ASK_TITLE>"` in the flow; the two `optional: true` taps in `android-pq.yaml` were replaced by that
  assertion. Mutation: dropping the exemption turns the guard red (1 fail), restored → 4 pass.
- **androidKemCheck (MEDIUM).** Own `ANDROID_KEM_WAIT_MS = 30_000` (it already polled).
- **Still flaky (not fixed, outside the approved Implementation).** `test:android` on the second Mac: 1 FAIL (no selection line in
  the log at all, even after 30 s) then 1 PASS (`G0-AND PASS`). The launch's log file lacked the module-load `pq=kem/sig` lines
  while later lines were present. Hypothesis: `createAppLogFile.append` (`app-log-fs.ts`) is read-modify-write and unserialized;
  the drain in `App.tsx` fires appends from overlapping intervals, so a lost update drops lines. Cheapest test: serialize appends
  through one promise chain and run the gate ≥5 times. That is a production change, so it needs approval.

### Fix round 2 (resumed, serialized app-log appends)

*— claude-sonnet-5-5, 2026-12-07*

- **Push-ask guard (HIGH) and `androidKemCheck` timeout (MEDIUM): already in the tree** from Fix round 1 (resumed) — the guard
  exempts `android-pq.yaml` (Maestro's Android `launchApp` grants `POST_NOTIFICATIONS`, so the explainer never shows) and the flow
  asserts `assertNotVisible`; `androidKemCheck` polls up to `ANDROID_KEM_WAIT_MS = 30_000`. Guard file: 4 pass.
- **Serialized appends (orchestrator-approved).** `createAppLogFile.append` (`app-log-fs.ts`) now chains every append on one tail
  promise (`appendNow` never rejects, so a failure cannot wedge the chain). Red first: `app-log-fs.test.ts` "every line of
  overlapping appends lands, in call order" with a fake whose read and write yield: on the old code only line `4` survived
  (`-"0" -"1" -"2" -"3"`), green after (`31 pass` with `app-log.test.ts`). The second test pins that a failed append does not
  wedge the chain. Mutation = the old code (the red run above).
- **`bun run test:android` on the second Mac: NOT green, 0 of 2.** Both runs: the flow passes, `kem.txt` reports
  `no selection line in the log`. The app log after run 2 holds only the last process's lines from `dial-confirm` on
  (`timing`, `push step=…`), none of the module-load `link-status pq=kem/sig` lines and none from before the dial. So the missing
  lines are not (only) the lost update: with appends serialized the flake persisted, and by the orchestrator's stop rule I did not
  widen timeouts or run the 5-run series. Open hypothesis for the next step: the file is rewritten from one line when `readLive`
  (`app-log-fs-expo.ts`, which turns every read error into `""`) fails once, or `rotateToPrevious` fires; cheapest test: log
  the byte length `append` sees on each call on the device.

## Review

**Verdict: REQUEST-CHANGES.** The code on the branch is sound. The task is not done: the plan's merge gate (G0-AND) has not run.

Findings:
1. **HIGH — the merge gate is missing.** No `test:android`, no Android e2e (v4 pairing + relaunch reconnect), no Release-APK checks (16 KB LOAD align, `Java_*`-only exports, no `from_seed`), no A14 size delta, no noble removal (Files 6), no fixed-KEM fixture, no repo-wide guard. The plan says "the gate is not passed, so do not merge" (Failure modes, last row; A16). Execution's own NOT DONE list (items 1–5) confirms this. `package.json:40` has only `awslc:android`.
2. **MEDIUM — the changelog claims more than was shown.** `changelog.d/pq-native-android.security.md:1` says "Android now pairs and connects over E2E v4". Nothing has proven that end to end: the JS paths run only against fakes, and the native code ran only in the Step 1 probe and the instrumented suite.
3. **MEDIUM (behaviour change not yet covered by e2e)** — `apps/mobile/src/pq-select.ts:65-81`: on iOS, `bad-version`, `module-absent` and `module-unavailable` used to fall back to noble and now refuse with `update-app`. This is intended (Design 3), but no e2e flow forces a refusal. The plan's "force one refusal on e2e" was not done.

Gate (this review):
- touched tests: 7 files, 174 pass / 0 fail;
- `bun run lint`: clean;
- `bun run typecheck`: clean;
- `scripts/e2e-gate.sh <sim>` (full): 30 ✓ and 2 ✗ (`08b-permission-deny`, `08c-permission-reply`). Pairing succeeded in both failing flows, and the failure came later in the permission UI. The run was killed by the reviewer's 1 h background limit before it printed its GATE table. Not checked: whether 08b/08c also fail on `main` (flake or pre-existing); verify with `--only 08b-permission-deny` on `main`.

Mutation: in `pq-select.ts:70`, Android was made to pick aws-lc without `awsLc` → `pq-select.test.ts` 50 pass / 2 fail. Reverted, and `git status` is clean.

Attacks tried:
- JNI length and ctx checks: every buffer's length is checked before any shim call, ctx is ≤ 255 on both sign and verify, and `nonnull()` in the shim covers an empty msg/ctx. Holds.
- Seed route in Release: `tpq_jni_test.c` is compiled only with `-DTPQ_TEST_JNI=ON` (debug `buildTypes`). Holds statically; not verified on a built APK.
- A device on an unsupported ABI: `loadLibrary` fails → `awsLc: false` → KEM and signer both refuse with `update-app` before any dial. Holds.
- KEM refused ⇔ signer refused: holds for every input. `unavailableKem` only rejects.
- Privacy scan of the diff (IPs, users, hosts, key paths): clean.

How the executor behaved: it was honest about the partial state (an explicit NOT DONE list), and the code follows the iOS twin closely. It ran out of context before the gate.

*— claude-opus-5-5, 2026-12-06* (same model family as the plan author; a fresh context)

### Owner answers

*— orchestrator (claude-opus-5-5), 2026-12-06, relaying the owner*

- **Cleartext on Android — YES** (owner 2026-12-06 «Sì, attiviamolo»): add
  `expo-build-properties` `android.usesCleartextTraffic: true` to `app.json` (Android's twin of iOS
  `NSAllowsLocalNetworking`; the traffic inside the socket stays E2E v4). The owner was told it is
  app-wide on Android, not LAN-only as on iOS. Then the full `bun run test:android` (G0-AND) as the
  merge gate, then Files 6 (noble removal), as listed under «Still NOT DONE».

### Round 2

**Verdict: REQUEST-CHANGES.** I reviewed `7f4de333..HEAD`. `HEAD~1` alone is the docs-only owner answer; the fixes are in `e37aca98` and `0def0ef1`.

Round-1 findings:
1. **HIGH 1 — still OPEN, now narrower.**
   - Done: `test:android` (`package.json:41`), the gate driver and its core, the Android device layer in `run.ts`, the `android-pq` flow, the APK checks (16 KB LOAD align, JNI-only exports, no `from_seed`, every ABI present), the A14 size delta (+3.62 MiB), and the Android red-on-`main` / green-on-branch pair. These ran step by step on the host.
   - Open: the owner-approved cleartext flag is NOT in `apps/mobile/app.json:33` (`expo-build-properties` has no `android.usesCleartextTraffic`). So the COMMITTED tree builds an Android APK that cannot reach any computer: the executor's own blocker 1, where `pair-confirm` reports "never claimed". The green e2e came from a scratch manifest edit only.
   - Also open: `G0-AND PASS` as one command, Files 6 (noble removal, fixed-KEM fixture, guard red→green) and `test:swift`.
2. **MEDIUM 2 — OPEN.** `changelog.d/pq-native-android.security.md:1` is unchanged. Its "Android now pairs and connects" is false for the committed tree until item 1's cleartext flag lands.
3. **MEDIUM 3 — RESOLVED.** One refusal was forced on e2e (module absent → the "Update the app" copy, nothing dialled), as recorded in Fix round 1.

Regressions on the new diff: none found.
- `checkKemBackend` still fails a refused launch (its `backend=none` line matches the prefix and is not expected).
- The gate fails loudly on a tool error: an error line from `llvm-nm` counts as an extra export, a run with no LOAD segment is a problem, and `from_seed` is also scanned in the raw `.so` bytes.
- The iOS path of `run.ts` changes only behind `android` conditionals. The executor's `--only 01-shell` iOS run passed; I did not re-run it.

Gate:
- touched tests: 7 files, 203 pass / 0 fail;
- `bun run lint`: clean;
- `bun run typecheck`: clean.

Mutations (each reverted; `git status` clean afterwards):
- In `checkKemBackend`, "every found line expected" was replaced with `found.length > 0` → `kem-backend-e2e` 8 pass / 2 fail;
- `missingLibraryProblems` was made never to fire → `android-pq-gate.test.ts` 4 pass / 1 fail.

Privacy scan of the new diff: clean.

*— claude-opus-5-5, 2026-12-06* (same model family as the executor's orchestrator; a fresh context)

### Round 3

**Verdict: REQUEST-CHANGES.** One finding: the parallel test gate is red. I reviewed `21d7bf99..HEAD`. `HEAD~1` alone is a 9-line `pq-bun-acvp` test edit; the round's fixes are mostly in `27b227a6`.

Round-2 findings:
1. **HIGH 1 — RESOLVED.**
   - (a) `app.json:39-41` sets `android.usesCleartextTraffic`;
   - (b) one `bun run test:android` → `G0-AND PASS` on the committed tree before the removal;
   - (c) Files 6 is done: `kem.ts` and its tests are deleted, the `./kem` export and the dependency are gone, and `bun.lock` loses only `@noble/post-quantum`. `git grep noble/post-quantum -- ':!*.md'` finds nothing. The fixed-KEM fixture self-verifies at load, and its provenance and SHA-256 are in `vectors/README.md`.
2. **MEDIUM 2 — RESOLVED.** The changelog text is now true, and it states that cleartext is allowed app-wide.

New findings:
1. **HIGH — `bun run test` is red: 25064 pass · 16 skip · 1 fail.** The failing test is `apps/mobile/test/e2e-push-ask-flows.test.ts:51`: "every clean-install pairing flow runs _push-allow right after pair-answer" gets `missing = ["android-pq.yaml"]`. The flow (`apps/mobile/e2e/flows/android-pq.yaml`, added in `e37aca98`) is a clean-install pairing flow, and its step after `pair-answer.js` is not `- runFlow: _push-allow.yaml`; it answers the prompt optionally (Fix round 1: the emulator grants it without showing it). Reproduced in parallel, serially, and with the file on its own (2 pass / 1 fail). Fix: give that test an explicit, reasoned exemption for the Android flow (as it has for `DECLINES`), or make the flow follow the rule. My Round 2 missed this because I ran only the touched files, not the full suite.
2. **MEDIUM — the post-removal `G0-AND` is not green as one command.** On the final tree, `test:android` failed at its last step with `KEM FAIL — (no selection line in the log)` and passed when that step was re-run alone. The executor counts 1 flake in 3 runs, in `androidKemCheck`'s 8 s log poll after `relaunch` (`run.ts`, shared `KEM_WAIT_MS`). A flaky merge gate will block or mislead whoever merges. Widen the Android poll (or wait for the launch line) and re-run `test:android` once on the final tree.

Regressions on the diff: none in the PQ path. The new `pq-bun-acvp` implicit-rejection row checks Bun against FIPS 203's `J(z ‖ c)` via SHAKE256, which is independent of any KEM implementation. The encapsulation row is now Bun round-tripping its own output, but the cross-check fixtures cover Bun against CryptoKit and aws-lc.

Gate:
- `bun run lint`: clean;
- `bun run typecheck`: clean;
- `bun run test`: 1 fail (above).

Mutation: the fixture's encaps-row `ss` check was disabled → `fixed-kem.test.ts` 4 pass / 1 fail. Reverted; `git status` clean.

Privacy scan of the diff: clean.

*— claude-opus-5-5, 2026-12-06* (same model family as the orchestrator; a fresh context)

### Round 3 (resumed)

**Verdict: REQUEST-CHANGES.** HEAD is still `12e741b0`, the Round 3 doc commit. No code has changed since Round 3, so both of its findings are still open. This round settles what the push-ask fix should be.

1. **HIGH (still open) — `bun run test` is red: 25064 pass · 16 skip · 1 fail** (`apps/mobile/test/e2e-push-ask-flows.test.ts:51`, `missing = ["android-pq.yaml"]`).
   - **What actually happens: under Maestro, the Android app shows no notification prompt after pairing.**
     - The merged release manifest declares `POST_NOTIFICATIONS`.
     - Maestro's `launchApp` grants every manifest runtime permission on Android: `maestro.log` shows `setPermissionInternal` at launch.
     - `dumpsys package` on the emulator after the run: `POST_NOTIFICATIONS: granted=true`.
     - So the permission is never `undetermined`, `shouldAskNotificationPermission` (`push-registration.ts:255`) is false, and the app's explainer never opens.
     - In the last run, both optional taps (`android-pq.yaml:44-49`) logged `WARNED`, meaning skipped.
   - **Fix:**
     - (a) Exempt `android-pq.yaml` in the guard, next to `DECLINES`, with this reason: "Maestro's Android `launchApp` grants `POST_NOTIFICATIONS`, so the explainer is never shown".
     - (b) Replace the two `optional: true` taps with `- assertNotVisible: "Get notified when a computer needs you"`. As written, they pass whether or not a prompt appears, so a change in behaviour would go unnoticed. The guard's own `_push-allow` test rejects that pattern.
     - Do not add `_push-allow`: it would wait 30 s for an alert that never comes, and fail.
     - A real Android 13+ user (permission not pre-granted) does see the explainer. This flow does not cover that path.
2. **MEDIUM (still open) — `androidKemCheck` can still flake** (`apps/mobile/e2e/run.ts:1421-1428`).
   - It already polls every 250 ms, but its timeout is the shared `KEM_WAIT_MS = 8000` (`run.ts:1530`).
   - `relaunch` (`android-device.ts:128`) returns as soon as `monkey` has fired, so a cold emulator start (JS bundle load and the log write) has to fit in 8 s. The executor saw it miss 1 time in 3.
   - **Fix:** give Android its own, longer timeout (e.g. 30 s), or poll until the relaunch's own launch line appears. Then run `bun run test:android` once on the final tree, as one command, and get `G0-AND PASS`.

Gate (this tree): `bun run lint` clean (3229 files); `bun run typecheck` clean; `bun run test` 25064 pass · 16 skip · 1 fail (finding 1); the push-ask guard file on its own: 2 pass · 1 fail. I did not run `test:android` or the iOS e2e gate, because nothing changed since the last runs. Mutation: none in this round (no new code since Round 3).

Attacks tried:
- Could an unconditional `_push-allow` work on Android? No: the permission is `granted=true` before the app starts (above).
- Is the poll still a single read? No, it polls; only the timeout is too short.
- Privacy scan of the diff's added lines (IPs, user and host names, key or JDK paths): clean.

*— claude-opus-5-5, 2026-12-06* (same model family as the orchestrator; a fresh context)

### Orchestrator decision — serialized app-log appends (2026-12-06 23:55)

*— orchestrator (claude-opus-5-5), owner-delegated detail*

**APPROVED** in scope: the executor's hypothesis (Fix round 1, resumed) that `createAppLogFile.append`
(`app-log-fs.ts`) is an unserialized read-modify-write, so overlapping drains in `App.tsx` lose lines,
is a production bug on BOTH platforms, not only a test flake. Fix it here: serialize appends through one
promise chain (order kept, a failed append does not wedge the chain, no line dropped). Red first: a unit
test with overlapping appends that LOSES a line on the current code, green after. Then `bun run
test:android` **5 times in a row as one command each** — all `G0-AND PASS` — plus `bun run check`.
If the 5 runs still show the missing-selection-line flake, STOP and report the evidence (do not widen
timeouts further). Changelog: add one clause to the existing fragment only if user-visible (a log that
lost lines is — say «app logs no longer drop lines»).

### Round 2

This round covers the resumed series and reviews `f59e911b..HEAD`. The code is in `fe35297b`; `HEAD` (`88596191`) changes the doc only.

**Verdict: REQUEST-CHANGES.** The HIGH is resolved. The MEDIUM's code change is in, but `G0-AND` is still not reliably green. The orchestrator has approved a root-cause fix for it, and that fix has not been made yet.

1. **HIGH — RESOLVED.** `e2e-push-ask-flows.test.ts:13-14,43-45` exempts `android-pq.yaml` and records the true reason. A new test (`:58-60`) requires the flow to contain `assertNotVisible: "<PUSH_ASK_TITLE>"`, and `android-pq.yaml:48-50` now has that assertion; the two `optional: true` taps are gone.
   - Mutation 1: I swapped the assertion back to an optional `Continue` tap → the new test fails (3 pass / 1 fail).
   - Mutation 2: I dropped the exemption → the `_push-allow` guard fails (3 pass / 1 fail).
   - Both were reverted, and `git status` is clean.
2. **MEDIUM — still open: `bun run test:android` (`G0-AND`) still flakes.**
   - `run.ts:1423,1532` now gives Android its own `ANDROID_KEM_WAIT_MS = 30_000`, and the check still polls (no fixed sleep). The timeout constant has no unit test to mutate.
   - The executor's own runs: 1 FAIL, then 1 PASS. On the failing run the selection line never appeared, even after 30 s, so the timeout was not the cause.
   - Their hypothesis holds up when I read the code. `app-log-fs.ts:95-112` `append` reads the file, then writes it back whole, and nothing makes one append wait for another. Two appends that overlap can drop a line.
   - This bug predates the branch (the file is not in `main...HEAD`), and it affects both platforms.
   - It is open until the approved serialized-append fix lands, with a test that loses a line on the current code, and `test:android` passes 5 times in a row.

Regressions on the diff: none found. The `assertNotVisible` runs after `computers-list` appears. If the explainer ever showed up later than that, it would block the next `tapOn` and fail the flow, so the change cannot fail silently.

Gate:
- `bun run lint`: clean (3229 files).
- `bun run typecheck`: clean.
- Touched tests (`e2e-push-ask-flows`, `e2e-android`, `e2e-flows`): 89 pass / 0 fail.
- `bun run test`, first run: 25065 pass · 16 skip · 1 fail. The failure was `packages/cli/test/oneshot-session.test.ts` "10: an MCP tool is in the first request", a 10 s timeout under parallel load. The branch does not touch `packages/cli`, and the file passes on its own (12 pass).
- `bun run test`, re-run: 25066 pass · 16 skip · 0 fail.

I did not run `test:android` this round: the flake is known, and the fix for it is still to come.

Privacy scan of the round's diff: clean.

*— claude-opus-5-5, 2026-12-07* (same model family as the orchestrator; a fresh context)

### Orchestrator decision — the readLive hypothesis (2026-12-07 00:35)

*— orchestrator (claude-opus-5-5), owner-delegated detail*

**APPROVED, in this order.** (1) Prove it first: a TEMPORARY instrumentation on the second Mac's scratch tree only
(never committed) that logs, per `append`, the byte length `readLive` returned and whether it threw; one
`bun run test:android`. (2) If a read error turned into `""` (or a rotation) is what wipes the module-load lines,
fix it in the product: a read error must never become an empty file — prefer a true append (no read-modify-write)
if the expo FileSystem API on both platforms supports it; otherwise skip that append and report it, never
rewrite from one line. Red first with a fake whose read throws once (the old code loses the earlier lines).
(3) Then `bun run test:android` 5 times, each as one command, all `G0-AND PASS`, and `bun run check`. If (1)
does NOT confirm the hypothesis, STOP with the measurement — no more timeout or retry changes.

### Round 3

This round reviews `07cdc91d..HEAD`. The code is in `51dbf826`; `HEAD` (`224d9c4d`) changes the doc only.

**Verdict: REQUEST-CHANGES.** The serialized-append fix is correct, and its tests are not vacuous. `G0-AND` still passes 0 runs out of 2, and the next step the orchestrator approved (measure `readLive` on the device, then fix it) has not been done.

1. **Serialized appends — HOLDS.**
   - `app-log-fs.ts:94-124` chains every append on one `tail` promise. `appendNow` catches its own errors, so the chain cannot get stuck.
   - Mutation 1: `append` calls `appendNow` directly again → "every line of overlapping appends lands, in call order" fails (13 pass / 1 fail).
   - Mutation 2: `appendNow` rethrows → "a failed append does not wedge the chain" fails, and so does the existing "a file system that THROWS never breaks the caller" (12 pass / 2 fail).
   - Both were reverted, and `git status` is clean.
   - Regressions: none. Call order is kept. An `await append()` (`App.tsx:3644`) now also waits for appends already queued before it, which only matters for timing. Each finished link of the chain is released, so memory does not grow.
2. **MEDIUM — still open: the Android gate (`G0-AND`) passes 0 runs out of 2.** Each failure: `no selection line in the log`. The executor stopped, as the stop rule required; that was correct.
   - From the code, the `readLive` hypothesis is a real way to lose data:
     - `app-log-fs-expo.ts:32-38` turns any read error into `""`.
     - `appendNow` then runs `writeLive(afterAppend("", line))` (`app-log-fs.ts:115`), which replaces the whole live file with one line. Every earlier line is gone.
     - That matches the symptom: only the lines from `dial-confirm` onward survive.
   - Serializing the appends does not cover this case.
   - The fix the orchestrator approved is still open: an `expo-file-system` `append` write, the option `app-log-fs-expo.ts:41-46` itself mentions, or else skipping the append. It needs a red test with a fake whose read throws once, then 5 green `test:android` runs.
   - One other possibility to measure at the same time: a second rotation in one run. That is unlikely, because the bound is 256 KiB (`app-log-fs.ts:21`).

Gate:
- `bun run lint`: clean (3229 files).
- `bun run typecheck`: clean.
- Touched tests: `app-log-fs` + `app-log` 31 pass / 0 fail.
- `bun run test`, two runs: 14 fail, then 17 fail, out of about 25070 tests. The machine had a load average of about 10 from other agents.
  - Almost every failure was a 2–60 s process, spawn or ssh timeout in `cli`, `daemon`, `exec`, `docker` or the TUI. The branch's code touches none of those packages.
  - The first run also had two fast failures (7 ms and 25 ms) in `packages/transport/test/noise-channel.test.ts`. This branch changed that file: its fake KEM is now async (`bunKem`).
  - The file passes alone, and `--rerun-each 30` gave 2520 pass / 0 fail. Not reproduced. Re-run `bun run check` on a quiet machine before the merge, and watch that file.

I did not run `test:android` this round: the measurement it depends on (step 1) has not been done yet.

Privacy scan of the round's diff: clean.

*— claude-opus-5-5, 2026-12-07* (same model family as the orchestrator; a fresh context)

### Round 3 (resumed) — the readLive measurement (step 1)

**Verdict: REQUEST-CHANGES — STOP at step 1: the hypothesis as approved is NOT confirmed.**
No product code was edited.

The probe was temporary and lived only in the scratch tree on the second Mac (never committed).
- It logged each `readLive` (whether the file exists, the length it returned, whether it threw), each `append` (the length it got, whether the text was readable, the line), each `writeLive` length and each rotation.
- The output went to `console.log`, and was read back with `adb logcat`.
- One `bun run test:android` → **`G0-AND PASS`** (exit 0), 123 probe lines.

Result:
- **`readLive` threw 0 times. There were 0 rotations.** So "a read error turned into `""`" is not what loses the lines.
- **What does lose them: a read right after a write returns stale or empty content.** It does not throw. Each line below is from the logcat:
  - First launch, on an empty container: `writeLive len=95` → the next read says `exists=false` → `writeLive len=95`. The `pq=kem` line is replaced by `pq=sig`, and that one by `lock`. **Both selection lines are lost.**
  - `writeLive len=608` → next `readLive exists=true len=0` → `writeLive len=101`. Everything before `dial-open` is wiped, which is the symptom from rounds 1–2.
  - Shorter content than was just written: `writeLive len=362` → next read `len=295`. `writeLive len=802` → `len=735`. `writeLive len=1376` → `len=1306`. Each time, one line is lost.
  - In the second launch, a read of `len=0` led to `writeLive len=76`. The read after that returned `len=1244`, so the 76-byte write was itself overwritten.
- Count: 7 reads out of about 40 were stale or empty in this one run.
- The gate passed only because, this time, the wipes in the relaunch missed the two selection lines.

Conclusion: the cause is in the same family as the hypothesis. A read-modify-write in `appendNow` (`app-log-fs.ts:98-115`) depends on a read that is not consistent with the write before it (`app-log-fs-expo.ts:32-47`). But the cause is not a thrown read. So the fix the orchestrator conditioned on that, "a read whose error becomes `""` must never empty the file" (a fake whose read throws once), would **not** fix what was measured.

**The orchestrator must decide (STOP rule):**
- A true append with no read-before-write would fix both mechanisms: the `append` write option that `app-log-fs-expo.ts:41-46` names, with rotation decided from a size kept in memory or from `File.size`.
- A fix that only guards against a throwing read would not.
- The red test would then be a fake whose `readLive` returns stale content once. The old code loses lines with that fake.

Gate (local): `app-log-fs` + `app-log` 31 pass / 0 fail. `bun run lint`: clean (3229 files). `bun run typecheck`: clean.
I did not run the five `test:android` runs or `bun run check`, because the rule says STOP at step 1. The diff since Round 3 changes docs only.
Privacy scan of `git diff main...HEAD` for addresses, users, hosts and key paths: clean.

*— claude-opus-5-5, 2026-12-07*

### Orchestrator decision — stale reads: a true append (2026-12-07 01:35)

*— orchestrator (claude-opus-5-5), owner-delegated detail*

**APPROVED: remove the read-before-write.** The measurement shows reads that are stale or empty right after a
write (7 of ~40), never a throw — so the fix is the TRUE append, not a guard on a throwing read:
- `append` writes with the file system's own append mode (the option `app-log-fs-expo.ts:41-46` names);
  confirm it exists and appends atomically on BOTH iOS and Android (cite the expo-file-system API you use);
- rotation decided from a size kept in memory, seeded once from `File.size` (or the stat call) at open and
  advanced by each written byte length — never from a read of the content;
- reading the log (for the viewer, share, tests) stays a read, but nothing ever writes back what it read;
- red first: a fake whose `readLive` returns STALE content once — the old code loses lines, the new code
  cannot (it never reads to write); keep the serialized-chain tests green;
- then `bun run test:android` 5 times, each as one command, all `G0-AND PASS`; the iOS shell flow once
  (`scripts/e2e-gate.sh <sim> --only 01-shell`); `bun run check` on a quiet machine (watch
  `packages/transport/test/noise-channel.test.ts`).
If expo-file-system has no reliable append on one platform, STOP and report which, with the API evidence.

### Fix round (resumed) — true append (2026-12-07)

*— claude-sonnet-5-5, 2026-12-07*

Done per the orchestrator decision "stale reads: a true append":
- `app-log-fs.ts`: `LogFiles.appendLive`; `createAppLogFile` keeps the live file's length in memory, seeded by ONE read at the first append (F19 rotate-away kept), advanced by each written length. Rotation is decided from that size; a fresh file is `writeLive(header+line)`, every other append is `appendLive(line\n)`. Nothing is ever written back from a read. The serialized chain is unchanged.
- `app-log-fs-expo.ts`: `appendLive` = `File.write(text, { append: true })` (`FileWriteOptions.append`, expo-file-system@58.0.10 `File.types.d.ts:44`; one JS API for iOS and Android).
- Tests (`app-log-fs.test.ts`): red first on the old code — "a read that goes stale or empty after a write never costs a line" and "after the first append the file is never read again" failed; green now (34 pass / 0 fail with `app-log.test.ts`); biome clean on the 3 files; `tsc -p apps/mobile` clean.

NOT DONE (needs the second Mac / a quiet machine): 5× `bun run test:android`, `scripts/e2e-gate.sh <sim> --only 01-shell`, `bun run check`.
Unverified on device: that the native `append: true` is atomic on both OSes (documented API only).

### Round 2

This round reviews `71ab41b4`: the true-append fix.

**Verdict: PASS for this diff.** The finding from the earlier round, that a stale read in the read-modify-write lost lines, is fixed.

- **Fix — HOLDS.**
  - `app-log-fs.ts` now reads the live file once, at the first append, to learn its size. After that it keeps the size in memory and never reads the file again.
  - Each later line is written with a true append (`appendLive`). Only a new file or a file just rotated is written whole: the header plus one line.
  - The `append` option exists in the installed `expo-file-system` (`build/File.types.d.ts:44`).
  - `createAppLogFile` has a single instance (`App.tsx:408`), so the size in memory has only one writer.
- **Mutations** (each reverted from a backup copy; `git status` is clean afterwards):
  - M1, append again through `writeLive(afterAppend(readLive(), line))`: 2 tests fail, "a read that goes stale or empty…" and "…never read again" (15 pass / 2 fail).
  - M2, the size is no longer advanced after an append: "rotation follows the in-memory size" fails (16 pass / 1 fail).
  - M3, the header-plus-line write is skipped after a rotation: 7 tests fail.
- **On the device** (the second Mac, the branch rsynced to the scratch tree, no instrumentation): one `bun run test:android` → **`G0-AND PASS`**, exit 0.
  - Afterwards the live log starts `tentacle-log v1`, then the first launch's `pq=kem … backend=aws-lc` line. So the earliest lines now survive.
- **Gate:**
  - `app-log-fs` + `app-log`: 34 pass / 0 fail.
  - `bun run lint`: clean (3229 files).
  - `bun run typecheck`: clean.
- **LOW, not blocking:**
  - `rotateToPrevious` (`app-log-fs-expo.ts:58`) still copies `live.text()`. A stale read there could drop the newest lines from the predecessor file. That happens only at the 256 KiB rotation, and never in the live file.
  - If the one read at launch came back stale and empty while the file has content, the first write replaces the previous run's file. Nothing has been written earlier in that process, so this is unlikely.
- **Still open before merge (the orchestrator's acceptance, not run in this round):**
  - 4 more `test:android` runs, for 5 in total.
  - The iOS `--only 01-shell` gate.
  - `bun run check` on a quiet machine; watch `noise-channel.test.ts`.

*— claude-opus-5-5, 2026-12-07*
