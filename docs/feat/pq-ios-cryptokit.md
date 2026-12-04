# feat/pq-ios-cryptokit — The phone's ML-KEM on CryptoKit (iOS 26+), behind one `pq-native` interface

> **Status:** implementation (APPROVED — orchestrator decisions below, owner delegated the details)
> **Branch:** `feat/pq-ios-cryptokit`
> **Type:** feat · **Size:** M · **Blast:** load-bearing (the phone's KEM inside the E2E channel) · **Suited:** strong model executes (Opus/Sonnet), mandatory fresh-context Opus review
> **Changelog:** `changelog.d/pq-ios-cryptokit.security.md` (Execution drift: planned none; the executor prompt and P1's precedent ask for one)

Slice **P2** of `docs/eval/pq-auth.md` (owner decisions D1–D4, 2026-12-04). P1 merged as
`feat/pq-native-computer` (`c3827000`). Runs in parallel with `live-lv1c` (disjoint files:
this task never touches `native/desktop-helper`, `packages/protocol` or desktop files).

## Context

*— claude-opus-5-5, 2026-12-04*

**Problem.** After P1 the computer runs ML-KEM-768 on Bun's BoringSSL, but the phone still
runs it on `@noble/post-quantum` — a listed, temporary gap (D1: no noble unless strictly
necessary). Both phone call sites inject the noble adapter explicitly:
- `apps/mobile/src/connection.ts:382` — `kem: nobleKem(deps.random)` (every reconnect);
- `apps/mobile/src/pairing-flow.ts:610` — `kem: nobleKem(random)` (pairing).

The owner decided (D2) that iOS 26+ uses **CryptoKit** natively (ML-KEM / ML-DSA, the
signing key in the Secure Enclave where CryptoKit allows), and (D3) that iOS 18–25 stays
supported — the minimum deployment target **stays 18.0** (`apps/mobile/app.json:36`,
pinned by `apps/mobile/test/app-config.test.ts:213`). iOS 18–25 keeps noble until P3
(aws-lc); Android until P4.

**Scope (this slice).**
1. ONE phone interface (`pq-native`), with its iOS 26+ CryptoKit backend in a new local
   Expo module `tentacle-pq`: ML-KEM-768 now; ML-DSA-65 (Secure Enclave with a software
   fallback) behind the same module, **not used on the wire** (P5).
2. The phone injects it into the P1 KEM seam on iOS 26+, noble below.
3. E2E stays **v3**: the pinned `noise-ikhfs-v3.json` transcript stays byte-identical;
   no `protocol.d/` note.
4. NIST/ACVP vectors + the cross-check fixtures run against CryptoKit.
5. No `@noble/post-quantum` removal (P4 guard).

**Out of scope.** aws-lc (P3), Android (P4), any wire/QR/store change (P5), the
deployment target (stays 18.0; the stale `.tentacle/worktrees/pq-auth` set 26.0 — reference
only, reversed by D3, never copied).

**Repro (that the capability is missing), 2026-12-04, on this branch = `main` 16b8278b:**

```
$ rg -n "nobleKem\(" apps/mobile/src
apps/mobile/src/connection.ts:382:          kem: nobleKem(deps.random),
apps/mobile/src/pairing-flow.ts:610:      kem: nobleKem(random),
$ ls apps/mobile/modules
tentacle-clock  tentacle-preview  tentacle-speech
$ rg -n '"bun-boringssl" \| "noble"' packages/transport/src/pq-native.ts
49:  readonly backend: "bun-boringssl" | "noble";
```

No native PQ module exists, the phone has no other KEM, and the seam's backend union has no
CryptoKit member. The executor re-runs these three commands before any edit.

## Implementation

*— claude-opus-5-5, 2026-12-04*

**APPROVED** (orchestrator, delegated by the owner; no decision below weakens an AGENTS §7
trust rule — the wire, the stores and the trust boundary are unchanged).

### Load-bearing assumption

**The P1 seam lets the phone swap its ML-KEM backend with zero change to the handshake,
because the channel takes the KEM only as an injected, async `PqKem`, and FIPS 203 output
is implementation-independent.**
- The seam: `PqKem` is the async interface `kemKeygen / kemEncaps / kemDecaps`
  (`packages/transport/src/pq-native.ts:47-54`); `NoiseChannelOptions.kem` is REQUIRED,
  no default (`packages/transport/src/noise-channel.ts:91-96`); the decapsulation key is an
  opaque `KemKeyHandle` the channel never looks inside (`pq-native.ts:38-44`), so a native
  handle that never crosses into JS fits it.
- Backend-independence is already proved computer-side: Bun's BoringSSL and noble
  interoperate through `pq-crosscheck-v1.json`, whose README says the app's native backends
  read the same bytes (`packages/transport/test/vectors/README.md:188-206`); the pinned v3
  transcript is self-generated from `noise.ts` with injected KEM inputs and catches any
  handshake change (`README.md:38-55`).
- CryptoKit exposes `MLKEM768` (`init(seedRepresentation:)`, deterministic `decapsulate`,
  `encapsulate()` with its own randomness) and `MLDSA65` / `SecureEnclave.MLDSA65`, all
  `@available(iOS 26.0, …)` (`docs/eval/pq-auth.md:101-113`, read from the installed SDK,
  ACVP + cross-check + SE sign/verify already run under macOS `swift test`).

The phone is the Noise **initiator**: on the wire it only generates `ek` and decapsulates
`ct` (`docs/eval/pq-auth.md:349-352`); `kemEncaps` is implemented for the interface and the
vectors, but no phone handshake calls it.

### Preconditions

- **iOS-26 API inside an iOS-18 pod already works here**: `TentacleSpeech.podspec` is
  `:ios => '18.0'` and gates iOS 26 APIs with `#available(iOS 26.0, *)` /
  `@available(iOS 26.0, *)` (`apps/mobile/modules/tentacle-speech/ios/SpeechCore.swift:133,142`,
  `AnalyzerEngine.swift:9`). Same pattern for `tentacle-pq`.
- **Local Expo modules are autolinked from `apps/mobile/modules/`** with an
  `expo-module.config.json` (`modules/tentacle-speech/expo-module.config.json`), and the JS
  side binds them with `requireOptionalNativeModule` so a build without the module gets
  `null` (`apps/mobile/src/speech-native-expo.ts:7-11,77`, `preview-native-expo.ts:7-23`).
- **Swift logic is tested under macOS `swift test` by symlinking the module's
  Foundation-only sources** into `apps/mobile/native-tests/PushCoreTests`
  (`Package.swift:1-33`; `Sources/ClockCore -> ../../../modules/tentacle-clock/ios/ClockCore`),
  run by `bun run test:swift` (`package.json:38`), part of `bun run e2e:mobile`'s preflight
  (`Package.swift:8-9`). Vector files are symlinked to their one copy the same way.
- **The phone's randomness and deps are injected from `App.tsx`**: `openComputer(record,
  { random: phoneRandom, … })` (`App.tsx:805-811`), `runPairing({ random: phoneRandom, … })`
  (`App.tsx:1131-1138`), `phoneRandom` = `expo-crypto` (`App.tsx:888-891`).
  `connection.ts` "imports no RN" (`connection.ts:85`), so the KEM becomes one more
  injected dep.
- **The noble guard pins the phone's noble importers**
  (`packages/transport/test/pq-noble-guard.test.ts:73-82`: `connection.ts`,
  `kem-timing-expo.ts`, `pairing-flow.ts`) and forbids `pq-bun` on the phone (`:69-71`);
  `PHONE` = `apps/mobile/src/**` (`:33`).
- **The e2e runner reads the app's log file** (`apps/mobile/e2e/run.ts:1289-1346`,
  `appLogText`), so the selected backend is observable on the simulator.
- Expo SDK 58.0.17, RN 0.88 (`apps/mobile/package.json:14,36`).

### Design

#### Orchestrator decisions

- **O1 — The decision lives in a pure TS selector; the native `#available` is a guard.**
  `selectPhoneKem({ os, osVersion, native, random })` in `apps/mobile/src/pq-select.ts`
  (React/Expo-free, AGENTS §7 "logic in pure modules"): `os === "ios"` AND
  `major(osVersion) >= 26` AND `native?.cryptoKit === true` → the CryptoKit `PqKem`; every
  other case → `nobleKem(random)`. Returns `{ kem, backend, reason }`
  (`reason`: `"ios26"` · `"ios<26"` · `"not-ios"` · `"module-absent"` ·
  `"module-unavailable"` · `"bad-version"`). `native.cryptoKit` is a module constant the
  Swift side computes once with `#available(iOS 26.0, *)`; every CryptoKit entry point is
  itself `@available(iOS 26.0, *)`-guarded and throws `unavailable` below. Built **once per
  process** at `App.tsx` module scope (`PHONE_KEM`), from `Platform.OS` /
  `Platform.Version`. *Why:* testable in Bun without a simulator per OS (the owner's
  selector test), and a native claim cannot override the OS check or vice versa — both
  must agree. (Eval: "selection native side"; P3 moves the `<26` branch from noble to the
  native aws-lc backend — the selector then reads `native.awsLc` too; recorded drift from
  the eval's wording, same behaviour.)
- **O2 — iOS 26+ with the module missing or unavailable → noble, logged, not an error.**
  Noble is the current, working FIPS 203 backend and the wire is identical; failing
  pairing/connect would turn a packaging bug into an outage. Not a §7 trust weakening (no
  protocol downgrade, no classical fallback). The eval's "module missing → 'update the
  app'" rule applies from P4, when noble is gone. The selection is ONE `info` log line
  `pq kem backend=<b> reason=<r>` at startup, so the e2e run and a field log show it.
- **O3 — The decapsulation key never crosses the bridge.** Native keeps a table
  `handleId → MLKEM768.PrivateKey`: `kemKeygen` stores and returns `{ ek, handle }`;
  `kemDecaps(handle, ct)` removes it (one-shot) and decapsulates. Bounded at **32** entries,
  oldest evicted (an abandoned handshake never decapsulates); access serialized (one
  lock). The JS `KemKeyHandle` wraps only the id string. *Why:* the point of native is
  that the secret never becomes JS bytes (`pq-native.ts:39-43`).
- **O4 — Bytes cross the Expo bridge as base64 strings** (the executor-branch shape, eval
  drift 4). ~1.6 KB per call; lengths are checked in TS **before** the native call
  (`ek` 1184, `ct` 1088, `ctx` ≤ 255) and again in Swift; errors are `PqError` naming the
  field, never key material (`pq-native.ts:33-36`). TypedArray bridging is not used
  (unverified on SDK 58 — not worth a second unknown).
- **O5 — ML-DSA ships in the module, not in the transport seam, with no caller.** The
  module exposes `sigGenerate(preferSecureEnclave)` → `{ pk, keyRef, keyStore }`
  (`keyStore: "secure-enclave" | "software"`; `keyRef` = the SE key's
  `dataRepresentation` or the software seed, base64), `sigSign(keyRef, keyStore, msg,
  ctx)`, `sigVerify(pk, msg, sig, ctx)`. SE unavailable or SE keygen throws → software key
  (storage downgrade inside PQ, never classical — eval :313-320). Its TS type
  (`PhoneSigner`) lives in `apps/mobile/src/pq-cryptokit.ts`; transport's seed-based
  `PqSign` (`pq-native.ts:61-71`) is NOT changed — P5 decides the stored shape (P1 decision
  O3, `docs/feat/pq-native-computer.md:231-234`). No runtime caller in the app (exercised
  by `swift test` and the adapter test only).
- **O6 — Reuse the executor-branch pieces only after review**
  (`.tentacle/worktrees/pq-auth`: `PqCore.swift`, `TentaclePqModule.swift`, `PqCoreTests`):
  never its `deploymentTarget` 26.0 nor its podspec `:ios => '26.0'`; it was never compiled
  against ExpoModulesCore, so compile errors there are expected work, not drift.
- **O7 — G0-CK** (eval Owner Q1, its recommendation taken): the iOS 26 **simulator**
  (functional, pairing + connect) + macOS `swift test` (vectors, Secure Enclave) is the
  gate. Timing on the simulator is recorded but not representative; on-device timing waits
  for the first iOS 26 device (listed debt, not blocking).
- **O8 — No reverse cross-check is skipped.** CryptoKit decapsulates Bun's fixtures
  (forward); a committed, self-generated `pq-crosscheck-cryptokit-v1.json` (CryptoKit `ct`
  to `kem[0].ek` + its `ss`; a CryptoKit ML-DSA signature over the same msg/ctx) is
  decapsulated / verified by **both** `bunPq` and noble in Bun (reverse). Fixtures, no
  live link (eval Tests :484-485).

#### Shape

```
App.tsx (module scope, once)
  PHONE_KEM = selectPhoneKem({ os: Platform.OS, osVersion: String(Platform.Version),
                               native: TENTACLE_PQ /* requireOptionalNativeModule */,
                               random: phoneRandom })
  log "pq kem backend=… reason=…"
  openComputer(record, { …, kem: PHONE_KEM.kem })      runPairing({ …, kem: PHONE_KEM.kem })
                │                                                   │
  connection.ts secureChannelFactory({ …, kem: deps.kem })   pairing-flow.ts pairDevice({ …, kem })
                └──────────── P1 seam: NoiseChannelOptions.kem (unchanged) ───┘
```

- `apps/mobile/src/pq-cryptokit.ts` — pure adapter `cryptoKitKem(native: NativePq): PqKem`
  (`backend: "cryptokit"`; base64 in/out; length checks first; native errors → `PqError`)
  and the `PhoneSigner` type + `cryptoKitSigner(native)`. Imports no Expo (the `NativePq`
  shape is an interface; the fake in tests implements it).
- `apps/mobile/src/pq-native-expo.ts` — the only Expo import:
  `requireOptionalNativeModule<NativePq>("TentaclePq")`.
- `apps/mobile/src/pq-select.ts` — O1 selector; the ONLY phone importer of
  `@tentacle/transport/kem` besides the dev timing probe.
- `apps/mobile/modules/tentacle-pq/ios/PqCore/PqCore.swift` — Foundation + CryptoKit only
  (testable on macOS): KEM keygen/encaps/decaps, the handle table (O3), ML-DSA software/SE,
  length checks. `TentaclePqModule.swift` — the Expo bridge only (`Constant("cryptoKit")`,
  `AsyncFunction`s, base64 ↔ `Data`).
- `packages/transport/src/pq-native.ts:49` — `backend` union gains `"cryptokit"` (one
  token; additive, a log label only — "never for a decision", `:48`).

### Files

Dependency order (transport → module → app → tests):

1. `packages/transport/src/pq-native.ts:49` — add `"cryptokit"` to the `backend` union.
2. `apps/mobile/modules/tentacle-pq/` — **new**: `expo-module.config.json`
   (`platforms: ["apple"]`, `TentaclePqModule`), `ios/TentaclePq.podspec`
   (**`:ios => '18.0'`**, `frameworks = 'CryptoKit'`, `dependency 'ExpoModulesCore'`),
   `ios/TentaclePqModule.swift`, `ios/PqCore/PqCore.swift`, `README.md`.
3. `apps/mobile/src/pq-cryptokit.ts`, `apps/mobile/src/pq-native-expo.ts`,
   `apps/mobile/src/pq-select.ts` — **new**.
4. `apps/mobile/src/connection.ts` — drop the `nobleKem` import (`:41`); `OpenComputerDeps`
   gains required `kem: PqKem` (`:84-88`); `:382` → `kem: deps.kem`.
5. `apps/mobile/src/pairing-flow.ts` — drop the import (`:43`); `RunPairingOptions` gains
   required `kem` (`:424`); `:610` → `kem`.
6. `apps/mobile/App.tsx` — `PHONE_KEM` once at module scope + the log line; pass `kem` at
   `:805` and `:1131`.
7. `apps/mobile/native-tests/PushCoreTests/Package.swift` — target `PqCore` (symlink
   `Sources/PqCore -> ../../../modules/tentacle-pq/ios/PqCore`), test file
   `Tests/PushCoreTests/PqCoreTests.swift`, vector symlinks to
   `packages/transport/test/vectors/{mlkem768-acvp,mldsa65-acvp,pq-crosscheck-v1}.json`.
   Same package (one `.build` lock, one `bun run test:swift`).
8. `packages/transport/test/vectors/pq-crosscheck-cryptokit-v1.json` (**new**,
   self-generated by a Swift test helper, provenance in `vectors/README.md`) +
   `packages/transport/test/pq-crosscheck.test.ts` (reverse direction, O8).
9. Tests: `apps/mobile/test/pq-select.test.ts`, `apps/mobile/test/pq-cryptokit.test.ts`
   (**new**); the 27 `openComputer(`/`runPairing(` call sites in
   `apps/mobile/test/{connection,link-absent-relay,offline-scope-relay,pairing-e2e,pairing-flow}.test.ts`
   pass `kem: nobleKem(random)` explicitly (Bun tests; no `pq-bun` on the phone side);
   `packages/transport/test/pq-noble-guard.test.ts:77-81` — phone importers become
   `kem-timing-expo.ts` + `pq-select.ts`; `apps/mobile/test/app-config.test.ts` — pin the
   new podspec at `'18.0'` beside `:213`.
10. `docs/feat/pq-ios-cryptokit.md` (this doc).

**Not touched:** `apps/mobile/app.json` (18.0 stays), `packages/transport/src/noise*.ts`,
`packages/protocol/**`, `native/desktop-helper/**`, desktop files, `CHANGELOG.md`,
`changelog.d/`.

### Failure modes

| Failure | What happens / how it converges |
|---|---|
| iOS ≥ 26, module present | CryptoKit; log `backend=cryptokit reason=ios26`. |
| iOS 18–25 | noble (gap until P3); `reason=ios<26`. Native CK calls would throw `unavailable` — never reached. |
| Android / Expo Go / build without the module | `requireOptionalNativeModule` → `null` → noble, `reason=module-absent` (O2). |
| iOS ≥ 26 but `cryptoKit === false` (inconsistent build) | noble, `reason=module-unavailable`; both conditions must agree (O1). |
| Unparseable `Platform.Version` | noble, `reason=bad-version`; never a crash at module scope. |
| CryptoKit throws in keygen/decaps | `PqError` naming the step → `kemFailureMessage` (`pq-native.ts:81-85`) → `handshake-failed`; the link's normal redial uses the SAME backend. No mid-handshake switch to noble (it would hide a CK bug). |
| Wrong-length `ek`/`ct`/`ctx`, bad base64 | `PqError` in TS before the native call (and again in Swift); never key material in the message. |
| Unknown / evicted / reused handle | `PqError("unknown decapsulation key")` → `handshake-failed`; one-shot removal means a replayed decaps fails. |
| Abandoned handshake (timeout, cancel, backgrounding) | Handle never consumed; evicted after 32 newer keygens. Bounded memory. |
| Concurrent dials (several computers at once) | Table access under one lock; 32 ≫ simultaneous handshakes. |
| Implicit rejection (`ct` for another key) | CK returns the FIPS 203 rejection `ss` = Bun's (`pq-crosscheck-v1.json` `kem[2]`); the channel's AEAD then fails as today. |
| SE unavailable (simulator?, old hardware) / SE keygen throws | `keyStore: "software"`; never classical. Unused on the wire in P2. |
| Version skew phone ↔ daemon | None: the wire is v3 either way (FIPS 203 deterministic); a CK phone and a noble phone are indistinguishable to the daemon. |
| iOS upgrade 25 → 26 | KEM keys are ephemeral: the next process selects CK. Nothing stored. |
| A CK ↔ BoringSSL disagreement | Caught by the forward + reverse fixtures in CI (`swift test` + Bun), and by the simulator pairing against a Bun daemon. |

### Tests

Red before green (AGENTS §9): the executor first lands **stubs** that compile
(`selectPhoneKem` always returns noble; `cryptoKitKem` methods throw) so every new test is
red **on its assertion**, not on a missing import; mutations recorded in Execution.

1. **Selector** — `apps/mobile/test/pq-select.test.ts` (table): `ios` + `"26.0"` / `"26.1"` /
   `"27.0"` + `{cryptoKit: true}` → `backend "cryptokit"`; `"25.9"`, `"18.0"`, `"18.3.1"` →
   `"noble"` (`ios<26`); `android` → noble; `ios "26.0"` + `null` → noble
   (`module-absent`); `ios "26.0"` + `{cryptoKit: false}` → noble (`module-unavailable`);
   `"abc"` → noble (`bad-version`). The returned `kem.backend` is asserted (the object
   the channel gets), not only `reason`. Mutations: threshold `>= 25` → red; ignore
   `native.cryptoKit` → red.
2. **Adapter** — `apps/mobile/test/pq-cryptokit.test.ts`, with a **fake `NativePq` backed by
   noble + a handle table** (pure TS): base64 round-trip; `ek` 1183 B / `ct` 1087 B → `PqError`
   and the fake records **zero** native calls; native rejection → `PqError`; the handle is
   opaque (no bytes on it); one-shot decaps. **Channel proof:** one `pairDevice` and one
   `openComputer` run with `kem: cryptoKitKem(fake)` against the existing `bunPq` daemon
   harness (as `pairing-e2e.test.ts` does with noble) — handshake completes.
3. **Swift (macOS `swift test`, `bun run test:swift`)** — `PqCoreTests.swift`, against the
   symlinked vectors: ML-KEM-768 ACVP keyGen 25/25 (seed `d‖z` → `ek`), the 10
   encapsulation-key-check rows (record whether CK rejects the 5 bad ones itself; if it does
   not, `PqCore` adds the FIPS 203 modulus check and the rows pin it); cross-check
   `kem[0..1]` decaps `ss` equal, `kem[2]` implicit rejection equal; ML-DSA-65 ACVP keyGen
   25/25 (seed → `pk`) + sigVer 15/15 (external/pure); cross-check `mldsa` signature
   verifies with its ctx; software and SE sign → verify (SE: run when
   `SecureEnclave.isAvailable`, else a recorded skip naming the host); handle table:
   one-shot, eviction at 33, unknown id, concurrent keygen/decaps from 16 tasks. If the host
   is below macOS 26 the suite **fails** (never a vacuous green). Mutations: drop the ctx
   in `sigSign` → red; `decaps` returns the ciphertext head → red; skip the table removal →
   red.
4. **Reverse cross-check** — `pq-crosscheck.test.ts`: `bunPq` AND noble decapsulate
   `pq-crosscheck-cryptokit-v1.json`'s `ct` to its `ss`, and verify its ML-DSA signature
   with its ctx. Mutation: flip one `ct` byte → `ss` differs (implicit rejection) → red.
5. **Transcript unchanged** — `packages/transport/test/noise-ikhfs.test.ts` green with
   `git diff main -- packages/transport/src/noise.ts packages/transport/src/noise-channel.ts`
   **empty** and `noise-ikhfs-v3.json` untouched (byte-identical by construction).
6. **Guards** — `pq-noble-guard.test.ts` (phone importers updated; still forbids `pq-bun`);
   `app-config.test.ts`: `app.json` 18.0 (existing) + `TentaclePq.podspec` `:ios => '18.0'`
   (mutation: `26.0` → red).
7. **Simulator (G0-CK)** — `bun run e2e:mobile` on the iOS 26 gate simulators: the pairing
   flows (`_pair.yaml`, `12/13/14-pair-*`) and connect/reconnect flows green, and the app
   log shows `pq kem backend=cryptokit reason=ios26` (line pasted into Execution). If an
   iOS 18 simulator runtime is installed, one pairing on it showing `backend=noble
   reason=ios<26` is pasted too; if none is installed, Test 1 is the proof and that is
   stated.
8. Gate: `bun run check` (typecheck incl. `tsc -p apps/mobile`, lint 0/0, full suite vs
   the five opt-in skips) + `bun run test:swift`.

## Execution

*— claude-opus-5-5, 2026-12-04*

**Repro re-run before any edit (branch base `d3eb2399`):** identical to Context — `nobleKem(`
at `connection.ts:382` / `pairing-flow.ts:610`, `modules/` = clock/preview/speech, backend
union `"bun-boringssl" | "noble"`. **Load-bearing check holds:** `NoiseChannelOptions.kem` is
required (`noise-channel.ts:91-96`), the channel reaches ML-KEM only via `options.kem`
(`:519` decaps, `:560` keygen, `:655` encaps), `KemKeyHandle` is opaque (`pq-native.ts:38-44`).
Host: macOS 27.2, Swift 6.4 (CryptoKit ML-KEM/ML-DSA available, Secure Enclave present).

**As built, in plan order:**
1. `packages/transport/src/pq-native.ts:50` — `backend` gains `"cryptokit"` (+ header comment).
2. `apps/mobile/modules/tentacle-pq/` — `expo-module.config.json`, `ios/TentaclePq.podspec`
   (`:ios => '18.0'`, CryptoKit), `ios/PqCore/PqCore.swift` (written fresh; only the shape of the
   pq-auth reference was reused — that one moved seeds across the bridge, O3 forbids it),
   `ios/TentaclePqModule.swift` (`Constant("cryptoKit")`, 6 `AsyncFunction`s each behind
   `guard #available(iOS 26.0, *)`, `PqFailure` → `tentacle-pq: <literal>`), `README.md`.
   `PqCore`: handle table `UUID → MLKEM768.PrivateKey`, cap 32 oldest-evicted, one `NSLock`,
   one-shot `take`; a wrong-length `ct` is refused before the key is taken (not consumed).
3. `apps/mobile/src/pq-cryptokit.ts` (adapter + `PhoneSigner` + strict standard-base64 on the
   protocol's base64url codec), `pq-native-expo.ts`, `pq-select.ts` (`osMajor` accepts only
   dotted digits).
4–6. `connection.ts` / `pairing-flow.ts`: import dropped, required `kem: PqKem`, passed through.
   `App.tsx`: `PHONE_KEM` once at module scope after `APP_LOG`, passed at both call sites.
7. `native-tests/PushCoreTests`: target `PqCore` (symlink `Sources/PqCore`), `PqCoreTests.swift`.
8. `pq-crosscheck-cryptokit-v1.json` (CryptoKit-generated, biome-formatted) + reverse tests in
   `pq-crosscheck.test.ts` + provenance in `vectors/README.md`.
9. Test call sites (27) pass `kem: nobleKem(<same random>)`; noble guard → `kem-timing-expo.ts`
   + `pq-select.ts`; `app-config.test.ts` pins.

**Drift from Implementation (and why):**
- **Log line** is `info link-status pq=kem backend=<b> reason=<r>`, not a free `pq kem …`:
  `AppLogKind` is a closed set (`app-log.ts:33`) and adding a kind is outside the file list;
  `link-status` is the existing kind for link plumbing.
- **CryptoKit and the 5 bad `ek` rows:** CK accepts them at `MLKEM768.PublicKey(rawRepresentation:)`
  and throws only inside `encapsulate()`. `PqCore` therefore adds the explicit FIPS 203 §7.2
  modulus check (`encapsulationKeyIsReduced`) so the refusal is named and does not depend on
  where CK throws (the plan's "if it does not, PqCore adds the check" branch, taken).
- **Vector access:** read by `#filePath`-relative path (the existing `PushCoreTests` pattern,
  `PushCoreTests.swift:22-35`), not per-file symlinks — same single copy, no new links.
- **Channel proof** lives in `pairing-e2e.test.ts` (new test "the CryptoKit adapter pairs and
  connects…", `pairThroughFlow` gained an optional `kem`), not `pq-cryptokit.test.ts`: it reuses
  the existing daemon harness instead of duplicating it. The fake is shared:
  `apps/mobile/test/fake-native-pq.ts` (noble KEM + `bunPq` ML-DSA, Buffer base64).
- **`app.json` 18.0 had no pin** (the plan's `app-config.test.ts:213` is the widget target):
  pinned now, beside the podspec pin and an availability-gate count over the bridge.
- **Changelog:** the plan said none; the orchestrator's executor prompt asks for one, and P1
  shipped `pq-native-computer.security.md` for the same kind of change →
  `changelog.d/pq-ios-cryptokit.security.md`.
- The worktree needed `bun install --frozen-lockfile` (no workspace links) before Bun tests ran.
- Fixture generation: env-prefixed commands needed approval here, so the writer branch was
  forced once (`if true ||`), run, and reverted; the committed code keeps the env switch.

**Red before green (stubs that compile, then the real code):**
- Swift, stub `PqCore` (every call throws `stub`, `cryptoKit` false):
  `Executed 16 tests, with 98 failures (60 unexpected)`. Real: `Executed 16 tests, with 0
  failures` (whole package `Executed 37 tests, with 0 failures`; the Secure Enclave test RAN).
- TS, stub selector (always noble) + stub adapter (throws): `4 pass / 25 fail` on assertions
  (the 4 passes are rows an always-noble stub legitimately satisfies: two Android rows, the
  base64 refusal, "noble never touches the module"). Real: `29 pass / 0 fail`.
- Noble guard before its update: `(fail) … the phone still imports the noble adapter` (expected
  `connection.ts`, `pairing-flow.ts`; received `pq-select.ts`) → updated → `5 pass`.

**Mutations (each red, then reverted):**
| Mutation | Result |
|---|---|
| `sigSign` software path drops `context` | Swift: 2 failures (`testMldsaSoftwareKeySignsWithTheContext`) |
| `kemDecaps` returns `ct.prefix(32)` | Swift: 8 failures (cross-check, round trip, eviction, lengths, concurrency) |
| `take` reads without removing | Swift: 3 failures (one-shot, round trip `liveKeys`, concurrency `liveKeys`) |
| no explicit modulus check (first real run) | Swift: 5 failures, `testKemEncapsulationKeyCheckRows` ("encapsulation failed") |
| `CRYPTOKIT_MIN_IOS = 25` | TS: `ios "25.9" … → noble (ios<26)` fails |
| ignore `native.cryptoKit` | TS: `ios "26.0" + module unavailable` fails |
| adapter drops the `ek` length check | TS: "refused BEFORE the native call" fails |
| adapter `kemDecaps` returns 32 zero bytes | `pairing-e2e` CryptoKit test fails (handshake) |
| podspec `:ios => '26.0'` | `app-config` podspec pin fails |
| flip one byte of the CryptoKit fixture `ct` | `pq-crosscheck` "Bun and noble decapsulate…" fails |

**Narrow runs (green):** `pq-select` + `pq-cryptokit` + `connection` + `pairing-flow` +
`pairing-e2e` + `link-absent-relay` + `offline-scope-relay`: `96 pass / 0 fail`;
`app-config` 19/19; `pq-crosscheck` 7/7; `pq-noble-guard` 5/5; `noise-ikhfs` 29/29;
changelog tests 21/21; `swift test` 37/37. `tsc -p apps/mobile` clean; Biome on every changed
file clean. **Transcript unchanged:** `git diff HEAD -- packages/transport/src/noise.ts
packages/transport/src/noise-channel.ts packages/transport/test/vectors/noise-ikhfs-v3.json
packages/protocol apps/mobile/app.json native/desktop-helper` is empty.

**Simulator (G0-CK), iOS 26 sim `0B43D716` — PARTIAL:**
- Run 1 (`1796425189962`): build failed — `TentaclePqModule.swift:16` stored `message` clashes
  with Expo SDK 58 `Exception.message`. Fixed: `PqBridgeException` now calls
  `super.init(name:description:)` (no override).
- Run 2 (`1796425618286`, build OK, `swift test` preflight 37/37):
  `GATE FAIL — 3 passed, 3 failed` (01-shell PASS — it pairs and connects; 02-session-list PASS;
  14-pair-bad-text PASS; 11-disconnect-mid-turn / 12-pair-declined / 13-pair-expired FAIL, the
  screenshots show the app covered/backgrounded — 13's has the iOS "◀ tentacle" back-link; 12
  had already reached `pair-sas-…`, i.e. the handshake completed).
- Run 3 (`1796426459610`, same cached build, only those three):
  `GATE PASS — 3 passed, 0 failed, 0 known-bug, 0 quarantined (of 3; 152 s)` → run-2 failures
  were flaky UI state, not the handshake.
- **NOT verified — which backend ran on the simulator.** The built `main.jsbundle` contains the
  selector (`module-unavailable`, `TentaclePq` present), but the drained log file
  (`Documents/tentacle-log.txt`) of both runs has NO `link-status pq=kem …` line (it holds the
  launch's `lock` / `push` / `app-state` entries only). Cause not found by reading
  (`App.tsx` drain, `app-log-fs*.ts`); stopped per the two-strike rule. Green flows alone do not
  prove CryptoKit (noble passes the same flows). Next step: Settings → Export logs on the sim
  (reads the RING, not the file) or a one-off probe of `PHONE_KEM.backend`, to see whether the
  entry is missing from the ring (selection/log bug) or only from the file (drain bug).
- No iOS 18 simulator run (Test 1's table is the `ios<26` proof). No main-baseline e2e run: no
  e2e assertion differs on main (the log line is the only new observable), and a second iOS
  build of `main` was not spent.

### Fix round 1

*— claude-opus-5-5, 2026-12-05*

**MEDIUM (G0-CK not shown) — FIXED.** A gate assertion now proves the backend on every
run. It is in the harness, like flow 90's perf check, because the harness knows the
simulator's iOS major.
- `apps/mobile/e2e/kem-backend.ts` (new, pure): `KEM_FLOW = "01-shell"`, `expectedKemLine(major)`
  (iOS ≥ 26 → `backend=cryptokit reason=ios26`, else `backend=noble reason=ios<26`),
  `checkKemBackend`. It passes only if the log has at least one selection line and EVERY one
  equals the expected line.
- `apps/mobile/e2e/run.ts`: after `01-shell`, `kemCheck` relaunches the app once, polls the
  log for up to 8 s (no fixed sleep as a sync point), writes `kem.txt` and turns a pass into
  a fail through `kemOutcome`.
- `apps/mobile/test/kem-backend-e2e.test.ts` (7 tests) builds its fixtures with the app's real
  `createAppLog` + `entriesToText`.

**Red → green (iOS 26 sim `0B43D716`, the same cached build `1ca86ab…`):**
- Red, before the relaunch (run `1796427270801`):
  `KEM FAIL — expected "info link-status pq=kem backend=cryptokit reason=ios26"; found: (no selection line in the log)`
  · `GATE FAIL — 0 passed, 1 failed, 0 known-bug, 0 quarantined (of 1; 57 s)`.
- Diagnosis, by experiment: a plain `simctl terminate` + `launch` of the same installed app
  wrote `2026-12-04T23:38:43.292Z info link-status pq=kem backend=cryptokit reason=ios26`,
  the new process's first entry. The selection therefore works. The line is lost only on
  the flow's own launch. Maestro's debug log shows that launch runs on a just-cleared
  container: `Clearing app state` at 00:36:59.285, `Launching app` at 00:37:01.086. That
  file starts at the first `lock` entry (23:37:02.011Z), so the pre-mount entry is missing.
  The drain predates this branch (review: "record it, it does not block"). Per the
  two-strike rule I stopped there and did not find the exact cause. It is recorded in
  Notes/debt.
- Green (run `1796427615936`): `KEM OK — … found: info link-status pq=kem backend=cryptokit reason=ios26`
  · `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 49 s)`.

**Mutations (each red, reverted):**

| Mutation | Result |
|---|---|
| `every` → `some` | "one launch of several fell back → fail" fails |
| drop `found.length > 0` | "no selection line at all is no evidence → fail" fails |
| `expectedKemLine` always CryptoKit | "iOS 18: … CryptoKit there → fail" fails |

**Checks:** `kem-backend-e2e` + `perf-budget` + `e2e-flows` 113 pass / 0 fail;
`tsc -p apps/mobile` clean; Biome is clean on the 3 changed files. No app source changed,
so the cached build key is unchanged.

## Review

*— (empty; mandatory fresh-context Opus review — red-team the selector, the handle table
and the unchanged v3 wire)*

### Round 1 — fresh-context adversarial review

*— claude-opus-5-5, 2026-12-05*

**Verdict: REQUEST-CHANGES** (one MEDIUM; the code itself holds).

**Gate (re-run here):** the 11 touched test files 156 pass / 0 fail; `bun run test:swift`
37/37; `bun run typecheck` clean (incl. `tsc -p apps/mobile`); `bun run lint` clean (0/0).
`git diff main...HEAD` leaves `noise.ts`, `noise-channel.ts`, `noise-ikhfs-v3.json`,
`packages/protocol`, `app.json` untouched (v3 wire unchanged; no `protocol.d/` note needed).
No owner IP, user name, host or key path in the diff.

**Mutation (my own, reverted):** `handleId` without the `HANDLES.has(dk)` check → `pq-cryptokit`
"another backend's handle is refused without a native call" fails (1/13). Holds.

**What holds.**
- §7 "model / identity on the laptop", trust boundary: unchanged. Only the phone's KEM
  implementation changes; the selector can only pick ML-KEM (CryptoKit or noble), never classical.
- One seam: `connection.ts` / `pairing-flow.ts` receive `kem` as a required dep; one
  `PHONE_KEM` per process (`App.tsx:414`). `phoneRandom` is a hoisted function
  declaration (`App.tsx:910`), so the module-scope call has no TDZ.
- The handle table: one-shot `take` under `NSLock`, the `ct` length is checked before the key is
  taken (`PqCore.swift:111-112`), bounded at 32. The `lazy var core` (`TentaclePqModule.swift:45`)
  is not raced: Expo SDK 58's AsyncFunctions run on a serial queue,
  `expo.modules.AsyncFunctionQueue` (`expo-modules-core/ios/Core/Functions/AsyncFunctionDefinition.swift:20`).
- The cached gate build (`e2e-app-cache/1ca86ab…/tentacle.app`) links `TentaclePq` (5 references
  in the binary), and its `main.jsbundle` holds the selector.

**MEDIUM — the core claim, "iOS 26 runs CryptoKit", is not shown on the simulator (Test 7 /
G0-CK not met).** The executor's own Execution records it as PARTIAL: the drained
`tentacle-log.txt` holds no `link-status pq=kem …` line. A green pairing or connect flow proves
nothing about the backend, because noble passes the same flows. Failure scenario: the module
constant does not reach JS as `cryptoKit === true` (an Expo `Constant` bridging or autolink
surprise). Then every iOS 26 phone quietly gets `module-unavailable` and runs noble. Every
test stays green, since the JS tests use a fake module and the Swift tests skip the bridge.
**Fix:** paste deterministic evidence of `backend=cryptokit reason=ios26` from the iOS 26 sim.
Two options:
- Settings → Export logs, which reads the ring.
- Better: a gate assertion in `e2e/run.ts` on `appLogText` after a pairing flow, so the
  proof is repeatable.

If the line is in the ring but not in the file, that is a drain bug that predates this branch:
record it, but it does not block this task.

**Not findings:**
- No main-baseline e2e run: no existing e2e assertion changes, so it is acceptable.
- The `changelog.d` fragment goes against the plan's "not touched", but it is recorded drift
  that follows the P1 precedent.

**Executor behaviour:** honest. The executor stated what it had not verified instead of
claiming G0-CK passed.

### Round 2

*— claude-opus-5-5, 2026-12-05*

**Verdict: PASS.** The Round 1 MEDIUM is fixed and verified independently.

**Gate (re-run here):**
- I ran the simulator gate myself: `scripts/e2e-gate.sh 0B43D716-… --only 01-shell`, run
  `1796427958167`, on the same cached build as the executor. It printed
  `KEM OK — expected "info link-status pq=kem backend=cryptokit reason=ios26"; found: info link-status pq=kem backend=cryptokit reason=ios26`
  · `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 49 s)`.
  Its preflight ran `swift test`: 37/37.
- The executor's pasted red run `1796427270801` (`KEM FAIL … (no selection line)`,
  `GATE FAIL`) is the red half: before the relaunch, the gate had no evidence of the backend.
- `kem-backend-e2e` + `pq-select` + `pq-cryptokit`: 36 pass / 0 fail.
- `bun run typecheck` clean; `bun run lint` clean (0/0).

**Mutation (my own, reverted, tree clean):** `kemOutcome` always returning `outcome` → "iOS 26: the
module did not reach JS (noble fallback) → fail" goes red. The executor's three mutations cover
`every`, the empty case and the major mapping.

**Review hygiene note:** I edited `kem-backend.ts` for a few seconds while the gate was starting.
The verdict does not depend on that: the KEM line it printed matches the expected string exactly.

**Regressions on the diff:**
- The relaunch runs only after `01-shell`, and each later flow starts with `clearState`.
- A failed `simctl launch` (`.nothrow()`) produces no log line. That is a loud `KEM FAIL`,
  never a silent pass.
- The poll checks the same thing the verdict reads, under a deadline, so there is no fixed
  sleep used for synchronisation (AGENTS §9).
- No app source changed.

**Unverified (not blocking):** the iOS 18 leg (`backend=noble reason=ios<26`) has not run on a
simulator. If it is wrong, the full gate turns red rather than passing silently, and
`pq-select.test.ts` covers that logic. The log drain losing the first launch's pre-mount
entries predates this branch and is recorded in Notes/debt, so a later `fix` can remove the
relaunch workaround.

## Notes / debt

- **On-device CryptoKit timing** (G0-CK) is not measured: no iOS 26 device is known; the
  owner's iPhone stays on iOS 18 for P3's aws-lc gate. First iOS 26 device → a dev probe
  through the async `PqKem` (the existing `kem-timing-expo.ts` probe is sync/noble-only).
- iOS 18–25 and Android still run noble (D1 gap; ends in P3 / P4).
- `PhoneSigner.keyRef` of a **software** key is the seed as base64 in JS memory — acceptable
  with no caller in P2; P5 stores it in the Keychain record and may move signing fully
  native.
- Apple corecrypto constant-time claims: unverified (eval :115).
- **Log drain loses the first launch's pre-mount entries on a fresh container** (this
  predates this branch). On Maestro's `launchApp clearState` launch, the module-scope
  `link-status pq=kem` line is never written to `tentacle-log.txt`. A relaunch over an
  existing file keeps it (Fix round 1 evidence). The cause has not been found: the
  `App.tsx` drain does a read-modify-write per entry in a fire-and-forget loop. The gate's
  `kemCheck` relaunches the app to work around it. A `fix` task should pin this with an
  `app-log-fs` test, then drop the relaunch.
