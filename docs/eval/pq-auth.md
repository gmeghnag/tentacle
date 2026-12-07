# eval/pq-auth — Hybrid post-quantum authentication, on native crypto only

> Type: eval · **Size:** M (the eval); built work = 6 slices, below · **Blast:** load-bearing · **Suited:** Opus eval; each slice: strong executor + mandatory fresh-context Opus review (P1, P5 touch §7 / the channel)
> **Status:** Context + Review verdict (eval, AGENTS §10). Implementation is a **plan**; each slice opens its own `feat/` branch when promoted. Owner decisions D1–D4 (2026-12-04) are recorded below and supersede the planner's Q1/Q2.
> **Branch:** none (eval → `main`). **Changelog:** none (eval); slices name their own fragments.

Slice 4 of `docs/eval/relay-pq-kex.md` (§1 rows 2, 3, 6, 7). Slices 1–3 are merged:
`docs/feat/pq-kem-primitive.md`, `docs/feat/e2e-pq-kex.md`, `docs/feat/push-psk.md`.

Sources of this doc: the planner's eval (commit `9da06e9b`, branch `eval/pq-auth`); the
**measurements only** of an executor that ran by mistake on that branch (commit
`39eb984b`, see Notes); primary web sources for aws-lc (listed at the end).

## Context

*— claude-opus-5-5, 2026-12-04*

### The question

Owner, 2026-12-04: «voglio comunque essere preparato e non mi importa di dover riabbinare i devices».

How does tentacle make **authentication** post-quantum — device and computer identity,
pairing (QR + SAS), the phone push key, the apps publisher signature — **hybrid** (an
attacker must break the classical part AND the PQ part), on **native, reviewed**
implementations only?

**Threat recap** (`relay-pq-kex.md:19-23`). HNDL threatens confidentiality only, and
slices 2–3 closed it (hybrid KEM in the channel, HPKE AuthPSK for push). Forging
authentication needs a **live** CRQC. This is preparation, not an emergency — which is
why re-pairing is an acceptable price.

### Owner decisions (2026-12-04)

- **D1 — No `@noble/post-quantum` unless strictly necessary.** It is not authoritative:
  no independent audit (only a self-audit of 0.6.1) and no constant-time claim. Native
  everywhere, **including replacing it in the merged `packages/transport/src/kem.ts:7`**
  (`import { ml_kem768 } from "@noble/post-quantum/ml-kem.js"`; dependency pinned at
  `packages/transport/package.json:18`, `0.7.1`). Any place left on noble is a listed,
  temporary gap with an end slice.
- **D2 — iPhone on iOS 26+: CryptoKit native ML-KEM / ML-DSA**, the identity key in the
  **Secure Enclave where CryptoKit allows it**.
- **D3 — iOS 18–25 stays SUPPORTED** (minimum stays `deploymentTarget: "18.0"`,
  `apps/mobile/app.json:36`) through **aws-lc compiled into the app**; **Android uses the
  same aws-lc build**. ONE interface (`pq-native`), two backends; the **same NIST/ACVP
  vectors and the same cross-check run against BOTH backends in CI**.
- **D4 — Re-pairing every device once is accepted.**
- Also: **hybrid always** (classical AND PQ); **APNs JWT (ES256) out of scope** (Apple's
  requirement, not ours to change).

### What exists today (verified on `main`, from the planner, re-checked where cited)

| # (relay-pq-kex §1) | Site | Today | Source |
|---|---|---|---|
| 2 | Computer identity | One X25519 static key, `<configDir>/devices/identity.json`, tmp+`link`; `DEVICE_STORE_VERSION = 1` | `packages/daemon/src/device-store.ts:5-27,65,156-161,337-360` |
| 2 | Device identity (computer's view) | `registry.json` v2, `PairedDevice.publicKey` X25519 b64url; one writer (CLI) under a lock | `device-store.ts:73,178-189,558` |
| 2 | Device identity (phone) | One X25519 key **per computer** in the Keychain record `StoredComputer.deviceKey`, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` via `expo-secure-store` | `apps/mobile/src/computer-store.ts:13,112-114,200`, `pairing-flow.ts:547,598` |
| 2 | Device identity (laptop `connect`) | X25519 key | `packages/cli/src/connect-device.ts:447-457` |
| 2 | Channel | `Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256`, E2E v3; auth = X25519 static DH only; msg1 1296 B (+1 version byte), msg2 1153 B | `packages/transport/src/noise.ts:26,39-43`, `docs/feat/e2e-pq-kex.md:89-93` |
| 3 | QR | `tentacle://pair?v=2&k=<X25519>&n=&c=&a=…`, `PAIRING_PAYLOAD_VERSION = 2`, `uqr` defaults (ECC L) | `packages/protocol/src/pairing.ts:5,36,58`, `packages/cli/src/pair.ts:56,622` |
| 3 | SAS | `uint32(SHA-256("tentacle-pair-sas/1" ‖ Cpub ‖ Dpub)[0..4]) mod 10^6` | `packages/transport/src/pairing-sas.ts:5-6,27,39-57` |
| 6 | Push key | Separate X25519 key per phone; HPKE **AuthPSK** (mode 0x03), PSK registered over the hybrid channel | `apps/mobile/src/push-key.ts:9-13`, `packages/transport/src/push-seal.ts:112-113,150,221-231`, `packages/daemon/src/push-store.ts:49,54-69` |
| 7 | Apps publisher | Ed25519 (WebCrypto), `<configDir>/apps/publisher.json`; headers `Tentacle-Key` (43 ch) + `Tentacle-Signature` (86 ch); ownership `record.ownerKey === key` | `packages/daemon/src/apps-key.ts:2-3,65-77,98`, `packages/protocol/src/apps-host.ts:44-58`, `apps/apps-host/src/signed-request.ts:93-103`, `apps/apps-host/src/host-core.ts:160,242,740` |
| — | noble on the PQ path | `kem.ts` wraps noble `ml_kem768`; runs on phone (Hermes), laptop and daemon | `packages/transport/src/kem.ts:7` |

**Row 6 needs no change of its own** (planner's finding, kept). AuthPSK mixes the PSK into
the key schedule (`push-seal.ts:221-231`); a CRQC that breaks X25519 lacks the PSK. The only
classical link left is that the PSK travelled over a channel with classical
*authentication*. Making the channel's authentication PQ (P5) closes it; re-pairing
re-registers push (`relay-pq-kex.md:211-214`). The push key stays X25519; no push slice.

### Native implementations — evidence

**Computer (daemon + laptop): Bun 1.4.3 WebCrypto, backed by BoringSSL.** *Measured.*
- The Bun binary contains `boringssl/crypto/evp/p_mldsa.cc` and `p_mlkem.cc` (planner,
  ripgrep over the binary).
- Bun 1.4.3 pins `oven-sh/boringssl` `41bf9b59c2ebf277a7aa427e1ecad5cc80dd4d4f`
  (Bun's `scripts/build/deps/boringssl.ts:27`; executor evidence).
- ML-DSA-65: `generateKey`, `sign`/`verify` **with a `context`**, `raw-seed` export (32 B);
  pk 1952 B, sig 3309 B; signing is randomized. ML-KEM-768: `encapsulateBits` /
  `decapsulateBits`, ct 1088 B, ss 32 B (`.tentacle/tmp/pq-auth/lb.ts`: `mldsa65 pk 1952
  seed 32 sig 3309 verify true`, `mlkem ct 1088 ss 32 decaps equal true`).
- Interop with an independent implementation: noble verifies Bun's signatures and
  `keygen(Bun seed)` gives the same public key (planner Repro).
- `node:crypto` has sync ML-DSA but **no sync ML-KEM** (`encapsulate`/`decapsulate`
  undefined) → the KEM on Bun is **async WebCrypto only**. This is why `noise.ts` must
  stop *calling* the KEM (P1 seam).
- Seed → public key: `importKey("raw-seed")` yields a key with no `raw-public` export;
  Bun's `crypto.subtle.getPublicKey` extension works and is already used by
  `kem-bun-crosscheck.test.ts` (executor drift 1).
- **Constant-time, ML-DSA (executor, read at the pinned commit):** signing lives in
  `crypto/fipsmodule/mldsa/mldsa.cc.inc`; every secret-dependent early exit is a
  `constant_time_declassify_*` (6 in the file), arithmetic uses
  `constant_time_select_32` / `value_barrier_u32`. The only declassified branch in
  signing is the rejection loop (`:1951-1962`), commented as the leak FIPS 204 /
  Dilithium round-3 §5.5 deems acceptable — the signature publishes that outcome anyway.
  **STOP condition not met.** **Constant-time, ML-KEM at that commit: NOT recorded** →
  P1 step 1.
- Timing (planner, this Mac): ML-DSA-65 keygen 0.056 / sign 0.143 (p95 0.463) / verify
  0.055 ms; ML-KEM-768 encaps 0.006 / decaps 0.009 ms.

**iPhone iOS 26+: CryptoKit.** *Read from the installed SDK; exercised on macOS.*
- `CryptoKit.swiftinterface` (planner): `MLDSA65` `:851-880` (`signature(for:context:)`,
  `isValidSignature(_:for:context:)`, `init(seedRepresentation:)`); `MLKEM768` `:911-940`
  (`init(seedRepresentation:)`, deterministic `decapsulate`; `encapsulate()` takes no
  injected randomness, `:921`); `SecureEnclave.MLDSA65` `:825-836`;
  `SecureEnclave.MLKEM768` `:1713-1715`; `XWingMLKEM768X25519` `:753-795`. All
  `@available(iOS 26.0, …)`.
- Executor: `swift test` on this Mac (macOS 27 CryptoKit) signs and verifies with both a
  software and a **Secure Enclave** ML-DSA-65 key; 25 ML-DSA keyGen + 15 sigVer ACVP
  vectors and 25 ML-KEM keyGen vectors pass; Bun-produced fixtures (3 KEM rows + 1
  implicit-rejection row + one 3309-B signature) decapsulate/verify on CryptoKit
  (BoringSSL ↔ corecrypto interop). Mutations (context dropped; decaps returning the
  ciphertext head) turn 7/8 and 5/8 Swift tests red.
- **Not measured:** CryptoKit timing on an iPhone, Secure Enclave included. Apple's
  constant-time / verification claims for corecrypto: **unverified**.

**iOS 18–25 and Android: aws-lc** (D3). *Primary sources, fetched 2026-12-04.*
- **API, ML-KEM-768 — stable EVP.** `EVP_PKEY_CTX_new_id(EVP_PKEY_KEM, NULL)` +
  `EVP_PKEY_CTX_kem_set_params(ctx, NID_MLKEM768)`, then `EVP_PKEY_keygen`,
  `EVP_PKEY_encapsulate`, `EVP_PKEY_decapsulate`; raw I/O via
  `EVP_PKEY_kem_new_raw_{key,public_key,secret_key}`, `EVP_PKEY_get_raw_{public,private}_key`
  ([kem/README.md][kem-readme]). Seeded keygen / encaps exist only in
  `include/openssl/experimental/kem_deterministic_api.h`, which says: "These APIs are
  marked as experimental…" ([header][kem-det]). **Our design needs no seeded op** (P1 injects
  KEM I/O; the phone keygen is random), so the experimental header is not used.
- **API, ML-DSA-65 — EVP.** `EVP_PKEY_PQDSA`, `EVP_PKEY_CTX_pqdsa_set_params`,
  `EVP_PKEY_pqdsa_new_raw_public_key`, `EVP_PKEY_pqdsa_new_raw_private_key`,
  `EVP_PKEY_pqdsa_get_type` are in the API index ([evp.h docs][evp-h]); aws-lc-rs calls
  the raw-private constructor with `NID_MLDSA65` and sizes it by the 4032-B expanded key
  ([aws-lc-rs source][awslcrs-pqdsa]). **Unverified:** (a) a **context-string** parameter
  for ML-DSA sign/verify; (b) **seed** (32 B) import — an issue title, "ML-DSA private-key
  import and seed expansion…" ([#3888][i3888]), suggests seed expansion exists. Both are
  P3 step 1, with a planned answer if missing (Design, "Context strings").
- **Implementation provenance.** mlkem-native lists AWS-LC as a user "since v1.50.0"
  ([mlkem-native][mlkem-native]); mldsa-native lists AWS-LC as a user
  ([mldsa-native][mldsa-native]); AWS states AWS-LC imports both unmodified and moved
  ML-DSA to mldsa-native ([AWS blog][aws-blog-routine], body read via search summary
  only — the page fetch returned navigation). The first mldsa-native import used "no
  assembly" ([PR #2849][pr2849], search summary); a later issue re-imports both "to pick
  up the vzeroupper fix in the AVX2 assembly" ([#3775][i3775]). **Whether the AArch64
  assembly backends are enabled in an aws-lc build for iOS / Android arm64: unverified.**
- **What is formally verified (upstream claims).**
  - mlkem-native: C code "proved memory-safe… and type-safe… using CBMC"; AArch64 and
    x86_64 assembly "proved functionally correct, memory-safe, and of secret-independent
    timing (constant-time)" with HOL-Light / s2n-bignum; C hardened against
    compiler-introduced timing leaks; scope "timing side-channels only" ([README][mlkem-native]).
  - mldsa-native: CBMC for the C code (no out-of-bounds, no integer overflow); AArch64,
    x86_64 (and RV32IM arithmetic) assembly "proved functionally correct and memory-safe
    at the object-code level using HOL-Light and s2n-bignum"; "All routines are
    additionally proved to have secret-independent timing", except `rej_uniform`, which
    "operates on public data only and is deliberately variable-time" ([README][mldsa-native]).
  - The AWS-LC README's own verification tables list SHA-2, HMAC, AES-KW/GCM and
    s2n-bignum for RSA/ECC/X25519/Ed25519 — **not** ML-KEM/ML-DSA ([aws-lc][aws-lc]); the
    PQ proofs are the upstream projects'.
  - Consequence: if the arm64 assembly is not enabled in our build, the
    functional-correctness/constant-time *proofs* cover less of the code we run; CBMC
    memory safety of the C still applies. Recorded as a P3 step-1 check, not a STOP.
- **FIPS 140-3.** Certificate **#5298**, "AWS-LC 3 Cryptographic Module (dynamic)", Active,
  initial validation 6/3/2026, lists "ML-KEM KeyGen" and "ML-KEM EncapDecap"; **ML-DSA is
  not in it** ([CMVP #5298][cmvp5298]). AWS states ML-DSA is in the FIPS 4.0 module and
  mldsa-native in FIPS 5.0, "submitted to NIST" ([AWS blog][aws-blog-routine], via search);
  `FIPS.md` lists v4.0 static/dynamic as "submitted to NIST for FIPS 140-3 validation"
  ([FIPS.md][fips-md]). **Our iOS/Android build is not a validated module** (we compile
  the general tree for our own targets); FIPS status is evidence of review, not a
  property we inherit.
- **Releases.** Latest is v5.15.0 ("Latest", "16 Nov", year not shown); v5.14.0: "Freeze
  mainline ABI against AWS-LC-FIPS 5 until 6.0.0" ([releases][releases]).
- **Licence.** New AWS-LC code "Apache-2.0 license OR the ISC license"; BoringSSL-derived
  code ISC (older) / Apache-2.0 (newer); OpenSSL-derived code Apache-2.0; third-party
  files carry MIT, BSD-3-Clause, CC0 ([LICENSE][license]); aws-lc-rs summarises it as
  "ISC AND ( Apache-2.0 OR ISC ) AND OpenSSL" ([aws-lc-rs][awslcrs]). Permissive; an app
  must ship the notices (P3/P4 add them to the app's licence list).
- **Build, iOS.** `BUILDING.md`: "To build for iOS, pass `-DCMAKE_OSX_SYSROOT=iphoneos`
  and `-DCMAKE_OSX_ARCHITECTURES=ARCH`"; "Passing multiple architectures for a
  multiple-architecture build is not supported" ([BUILDING.md][building]). **No
  xcframework, no `Package.swift` / SwiftPM** in the repo (README + BUILDING.md read).
  The repo root carries a `PrivacyInfo.xcprivacy`. The README lists iOS aarch64 as
  supported. ⇒ **We build it ourselves**: one CMake build per slice (device arm64,
  simulator arm64), then `xcodebuild -create-xcframework`, vendored by the Expo module's
  podspec. Symbol prefixing (BoringSSL's `BORINGSSL_PREFIX` mechanism) to avoid clashes
  with any other BoringSSL/OpenSSL in the app: **unverified for aws-lc** → P3 step 1. (No
  such library is in `apps/mobile/package.json` today — `grep webrtc|openssl|boringssl`: 0.)
- **Build, Android.** `BUILDING.md`: export `ANDROID_NDK`, then
  `cmake -DANDROID_ABI=armeabi-v7a -DANDROID_PLATFORM=android-19
  -DCMAKE_TOOLCHAIN_FILE=${ANDROID_NDK}/build/cmake/android.toolchain.cmake -GNinja -B build`
  and `ninja`; for aarch64 use `arm64-v8a` with API ≥ 21; text inherited from BoringSSL,
  "tested with version r16b of the NDK" ([BUILDING.md][building]). We need `arm64-v8a`
  (devices) + `x86_64` (emulator).
- **Binary size: no published total for libcrypto** (BUILDING.md, aws-lc-rs docs, issue
  page 1 — none). Published levers only: `-DOPENSSL_SMALL=1` "to optimize instead for
  binary size"; "Linker garbage collection can more than halve the resulting binary"; a
  148 KiB P-256 precomputed table; ~370 KiB of x86_64 ADX/AVX2 paths (irrelevant on
  arm64) ([BUILDING.md][building]). **Estimate, unverified:** with dead-stripping and
  only ML-KEM/ML-DSA (+ SHA-3, RNG) referenced, the app delta should be well under the
  full static library — low single-digit MB at most. **P3 measures it** (Release IPA,
  before/after) and P4 the APK per ABI; no number is assumed anywhere in the plan.

### Sizes and QR (measured by the planner, `uqr` 0.1.3, ECC L as `pair.ts:622`)

| Payload | chars | ECC L | ECC M |
|---|---|---|---|
| today, v=2 | 211 | v9, **55×55** | v10, 59×59 |
| + `p=` 32-byte fingerprint | 257 | v10, **59×59** | v12, 67×67 |
| + full ML-KEM-768 pk | 1793 | v31, 143×143 | v35, 159×159 |
| + full ML-DSA-65 pk | 2817 | v40, 179×179 | does not fit |

A 32-byte fingerprint costs the same QR version as a 16-byte one (both 59×59): 256-bit
second-preimage resistance for 4 extra modules per side. apps-host: `Bun.serve` answers
431 from a 16 KiB header; 15 KiB passes; the hybrid publisher headers are ≈ 7.1 KB.

### Designs compared (planner's analysis, kept)

All keep the slice-2 hybrid KEM exchange (`e1`/`ekem1`).
- **(A) KEM-authenticated hybrid Noise** (PQNoise / KEMTLS family): static ML-KEM keys on
  both sides. Smaller (~2.4 KB/msg) but **+1 round trip at pairing** (IK needs the static
  KEM key first), no Noise spec token for it, and a **long-lived decapsulation key fed
  attacker-chosen ciphertexts on every dial**.
- **(B) Noise IK (X25519 static DH = classical half) + ML-DSA-65 signatures over the
  handshake hash `h`** with role contexts; the ML-DSA pk travels in the encrypted payload
  and is checked against a stored 32-byte fingerprint. 2 messages, pairing included; one
  PQ signature primitive for rows 2, 3, 7; signing touches only our own `h`.
- **(C) Established designs**: LAMPS composite ML-DSA (`MLDSA65-Ed25519`) is the
  standalone-signature combiner → used for row 7; Signal PQXDH / Apple PQ3 = PQ KEX with
  classical auth (tentacle's state today); Rosenpass needs McEliece keys (does not fit a
  QR/relay frame); TLS 1.3 + ML-DSA certs supports (B) as mainstream. Citations not
  re-checked online in this pass (draft status of composite sigs: **unverified**).

| | (A) | (B) | today v3 |
|---|---|---|---|
| msg1 / msg2 on the wire | 2401 / 2258 B + a pairing pre-round | **6558 / 6415 B** | 1297 / 1154 B |
| Round trips | +1 at pairing | unchanged | — |
| Relay limits 64 KiB / 96 KiB / Noise 65 535 (`protocol/src/relay.ts:101-105`, `noise.ts:31`) | fit | fit (10×) | fit |
| Daemon DoS | static decaps before the device is known | verify only after the `ss` AEAD passes and `s` is registered, behind `handshake-limit.ts` | — |
| Long-lived secret on attacker input | yes | no | — |

**The new evidence does not change the verdict: (B).** D3 adds a backend with no Secure
Enclave (aws-lc on iOS 18–25 and Android); that weakens key *storage* there equally for (A)
and (B), and (A)'s static decapsulation oracle would now sit in a software key on those
devices — an argument for (B), not against it.

## Implementation

*— claude-opus-5-5, 2026-12-04*

A **plan** (eval). Not approved for build until each slice is promoted (AGENTS §10).

### Load-bearing assumption

**Every endpoint can run ML-DSA-65 (with a role context) and ML-KEM-768 natively, behind
one interface, with byte-identical FIPS 203/204 results across backends.**
- Computer (Bun/BoringSSL): **proved** (measured, ACVP, interop, ML-DSA constant-time read).
- iOS 26+ (CryptoKit): **proved on macOS** (ACVP + cross-check + SE sign/verify); on-device
  cost unmeasured (G0-CK).
- iOS 18–25 / Android (aws-lc): **API exists** (EVP KEM + PQDSA, sources above); **context
  string and seed import unverified**; the iOS/Android build is ours to make (no upstream
  xcframework). This is the riskiest link → P3 step 1, with a STOP.

### Preconditions (verified by the planner on `main`)

- **One handshake for every channel**: only `noiseInitiator`
  (`packages/client/src/secure-channel.ts:52`) and `noiseResponder`
  (`packages/daemon/src/device-accept.ts:186`) build handshakes; phone, `connect` and
  pairing all go through `secureChannelFactory` (`e2e-pq-kex.md:61-66`).
- **Version byte read before any crypto** (`noise-frame.ts:145-155`,
  `noise-channel.ts:495,538`): a v3↔v4 skew is the existing clean `version-mismatch`, no
  fallback (`e2e-pq-kex.md:100,128-131`).
- **Exact message lengths** checked before any DH (`noise.ts:39-43`).
- **`authorize` has no side effects** (`device-authority.ts:8`); rate limits before crypto
  (`handshake-limit.ts:6-7`).
- **Pairing grinding resistance** = commit order (`pairing-sas.ts:8-13`); unchanged by
  adding fingerprints to the SAS input.
- **Stores carry their own versions**; unknown `v` refused, never written (§7;
  `device-store.ts:13-16`); a readable-older version pattern exists
  (`READABLE_REGISTRY_VERSIONS`, `device-store.ts:75`).
- **The apps-host API is not in `protocol.json`** (planner grep: 0 matches) → P6 needs no
  `protocol.d/` note.

### Design

#### `pq-native` — one interface, backends chosen by platform

A TS interface in `@tentacle/transport` (types only, no implementation), implemented by
`pq-bun.ts` (computer) and by the `tentacle-pq` Expo module (phone):

```ts
interface PqNative {
  readonly backend: "bun-boringssl" | "cryptokit" | "aws-lc";
  kemKeygen(): Promise<{ ek: Uint8Array; dk: KemKeyHandle }>;      // ephemeral, random
  kemEncaps(ek: Uint8Array): Promise<{ ct: Uint8Array; ss: Uint8Array }>;
  kemDecaps(dk: KemKeyHandle, ct: Uint8Array): Promise<Uint8Array>;
  sigCreate(store: SigKeyStore): Promise<{ pk: Uint8Array; ref: SigKeyRef }>;
  sigSign(ref: SigKeyRef, msg: Uint8Array, ctx: Uint8Array): Promise<Uint8Array>;
  sigVerify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array, ctx: Uint8Array): Promise<boolean>;
}
```
Lengths are checked before any native call (as `pq-bun.ts` on the executor branch does);
errors name the field, never key material. Binary crosses the Expo bridge as base64
(executor drift 4).

**Backend selection (phone, native side, once per process):**
- `if #available(iOS 26.0, *)` → **CryptoKit**; else → **aws-lc** (statically linked, so it
  cannot be "missing" at runtime). Android → **aws-lc** always.
- A **debug-only override** (`TENTACLE_PQ_BACKEND=aws-lc`, compiled out of Release) lets the
  iOS 26 simulator and CI drive the aws-lc backend, so both iOS backends run on one host.
- **A signing key is bound to the backend that created it** for its whole life (recorded in
  its record, below). An iPhone that upgrades 25 → 26 keeps signing with aws-lc (still in
  the binary) — no re-pair forced by an OS update. Ephemeral KEM ops use the
  process-selected backend; FIPS 203 output is backend-independent, so this is invisible
  on the wire.
- **No classical fallback, ever**: the module absent (Expo Go, a broken build) → explicit
  "update the app" error at pairing/connect (`requirePqNative()`), never X25519-only.

**Secure Enclave on iOS 26+ (D2: "where CryptoKit allows").**
- Default: `SecureEnclave.MLDSA65.PrivateKey`, stored as its `dataRepresentation` (an
  SE-wrapped blob; the key never leaves the SE) in the computer's Keychain record.
- `SecureEnclave.isAvailable == false`, or SE key creation throws → a **CryptoKit software
  key** (`MLDSA65.PrivateKey`, seed in the Keychain). Recorded as `keyStore: "software"`,
  shown in the app's computer diagnostics. This is a storage downgrade inside PQ, never a
  protocol downgrade. Whether the iOS **Simulator** offers the SE: **unverified** — the
  code handles both.
- The ML-KEM keys are ephemeral (per handshake): no SE, no storage.

#### Key storage per backend

| Endpoint | Signing key (ML-DSA-65) | Classical half | Where |
|---|---|---|---|
| Computer (daemon) | 32-B seed | X25519 (unchanged) | `identity.json` **v2**, same file perms; upgrade v1→v2 **under the registry lock** (`device-store.ts:558`), re-read, tmp + `rename` (`:390`): two daemons converge on one key |
| Laptop `connect` | 32-B seed | X25519 | next to the existing key (`connect-device.ts:447-457`), file version bumped |
| iPhone, iOS 26+, SE | SE blob (`dataRepresentation`) | X25519 in the record (SE has no X25519) | Keychain record per computer, `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` (`computer-store.ts:13,200`) |
| iPhone, iOS 26+, no SE | CryptoKit seed | X25519 | same record |
| iPhone, iOS 18–25 | aws-lc private key — the 32-B seed if P3 step 1 confirms seed import, else the 4032-B expanded key | X25519 | same record |
| Android | aws-lc private key (as above) | X25519 | `expo-secure-store`, as today's device key (Android-side storage details: **unverified** for this app; P4 reads them) |
| Apps publisher | Ed25519 + ML-DSA seed | (composite) | `publisher.json` **v2** |

The phone record gains `computerPqId` (the QR `p`), `sigBackend`
(`cryptokit-se | cryptokit | aws-lc`), and its version bumps. `ThisDeviceOnly` means a
backup or a new phone never carries the key → "re-pair" (D4).

#### Context strings

Planned: ML-DSA's FIPS 204 `ctx` = `"tentacle-e2e/4 initiator"` / `"…responder"` /
`"tentacle-apps/2"` — supported by Bun and CryptoKit (verified). **If P3 step 1 finds aws-lc
has no ML-DSA context API**, every backend switches to the same rule instead: empty `ctx`,
message `= label ‖ 0x00 ‖ h`. Same security for our use (these keys sign nothing else), one
wire rule for all backends; decided once in P3 **before** P5 freezes v4, never per backend.

#### P1 — the computer goes native; the KEM seam

- `noise.ts` stays pure and **sync**; it stops calling the KEM. KEM inputs/outputs are
  injected: initiator `writeMessage1({ ek })` → `readMessage2(msg) → ct` →
  `finishMessage2(ss)`; responder `readMessage1 → ek` → `writeMessage2({ ct, ss })`. The
  async native calls happen in `noise-channel.ts` between steps.
- Daemon and laptop inject `pq-bun.ts` (WebCrypto). The **phone keeps injecting noble**
  results until P2/P3/P4 ship its backends (listed gap, D1).
- FIPS 203 is deterministic and implementation-independent → **E2E stays v3**; the pinned
  `noise-ikhfs-v3.json` transcript proves no wire change; no `protocol.d/`.

#### P5 — E2E v4 (design B), QR v3, SAS v2, stores

```
Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256        prologue "tentacle-e2e/4"
  -> e, es, e1, s, ss     payload = pkD ‖ ML-DSA-65.Sign(skD, h, ctx="tentacle-e2e/4 initiator")
  <- e, ee, ekem1, se     payload = status ‖ pkC ‖ ML-DSA-65.Sign(skC, h, ctx="tentacle-e2e/4 responder")
  -> confirm (unchanged)
```
- `h` = transcript hash right before the payload's `EncryptAndHash`. Initiator's covers its
  fresh `e`, `ek`, `s` and the computer's static key (replay fails at confirm, as today);
  responder's covers the initiator's `e`/`ek` (fresh). Role contexts stop reflection.
- Verify: `SHA-256("tentacle-pq-id/1" ‖ pk)` == stored fingerprint, **then** the
  signature; the key always comes from the payload, never RPC params
  (`pairing-sas.ts:15-18` rule). Deny stays signed (`e2e-pq-kex.md` decision 5).
- Exact sizes: msg1 = 32 + 1200 + 48 + (1952 + 3309 + 16) = **6557** (6558 wire); msg2 =
  32 + 1104 + (1 + 1952 + 3309 + 16) = **6414** (6415). One length per message.
- **Hybrid**: impersonating either side needs its X25519 static secret **and** an
  ML-DSA-65 forgery. Initiator identity hiding stays classical, as in IK today.
- **QR v3**: `tentacle://pair?v=3&k=<X25519>&p=<43-ch b64url SHA-256("tentacle-pq-id/1" ‖ pkC)>&n=&c=&a=…`,
  `PAIRING_PAYLOAD_VERSION = 3`, `p` required; `v=2` refused with the existing "QR from
  another version". **59×59 at ECC L** (measured; today 55×55).
- **SAS v2** = `SHA-256("tentacle-pair-sas/2" ‖ Cx ‖ fp(pkC) ‖ Dx ‖ fp(pkD))[0..4] mod 10^6`;
  same six digits; both ends compute it from keys their own handshake authenticated.
- **Registry v3**: `PairedDevice.pqId` (43-ch fingerprint). v2 entries are read, listed by
  `tentacle devices` as **"re-pair needed"**, denied with one audit line; pairing the
  same phone again replaces the entry. Fail closed.
- Session sidecars and `push-store` unchanged; push re-registers on re-pair.
- P5 step 1: check whether the QR payload / device RPC schemas are in `protocol.json`; if
  any wire schema changes, add `protocol.d/pq-identity.md` (the E2E channel byte is its
  own version, already bumped by v4).

#### Version skew, no fallback, re-pairing UX (D4)

- v3 ↔ v4 → clean `version-mismatch` before any crypto, both ways; nobody retries v3.
- **Old app → new daemon**: "update the app". **New app → old daemon**: "update tentacle
  on the computer". App build and daemon/CLI release ship together (one release).
- **Re-pair, computer side**: `tentacle devices` shows each v2 entry as "re-pair needed";
  `tentacle pair` replaces it. `connect` laptops re-pair the same way.
- **Re-pair, phone side**: each computer record without `computerPqId` / a PQ key shows a
  per-computer "Re-pair" banner whose action opens the scanner; the old record is replaced
  only after the new pairing succeeds (never deleted first).
- Push: re-registers over v4 (new device id, new PSK); pushes sealed for the old pairing
  show the placeholder, as an unknown `k` does today.

#### P6 — apps publisher: composite Ed25519 + ML-DSA-65

Both signatures over the same `appsSigningPayload`, ML-DSA with ctx `"tentacle-apps/2"`;
**both must verify**. Headers `Tentacle-Key` (Ed25519, 43 ch), new `Tentacle-Key-PQ`
(2603 ch), `Tentacle-Signature` = Ed25519 ‖ ML-DSA (4498 ch). `ownerKey =
SHA-256("tentacle-apps-key/2" ‖ edPk ‖ mldsaPk)`. No shim: requests without
`Tentacle-Key-PQ` get "update tentacle"; apps owned by an old key serve until they lapse.
Computer-only (Bun), so it depends only on P1.

### Slices (dependency order)

| # | Branch | Size · Blast | Content | Gate | Changelog |
|---|---|---|---|---|---|
| **P1** | `feat/pq-native-computer` | M · load-bearing | **Step 1:** re-check the BoringSSL ML-DSA constant-time evidence at Bun's pin and record ML-KEM's (`mlkem.cc.inc`); STOP if either signs/decapsulates with secret-dependent branches beyond FIPS-sanctioned rejection. `pq-bun.ts` + the `PqNative` type; ACVP ML-KEM keyGen + ML-DSA keyGen/sigVer vs Bun; the `noise.ts` KEM I/O seam; daemon + laptop inject Bun; phone still injects noble (gap). | pinned v3 transcript byte-identical; `bun run check` | none (no user-visible change) |
| **P2** | `feat/pq-native-ios-cryptokit` | M · cross-module | Expo module `tentacle-pq` (iOS), CryptoKit backend behind `#available(iOS 26)`, **podspec and app stay at iOS 18.0**; SE key with software fallback; the backend-agnostic vector harness (Swift package, runs on macOS); phone selector: iOS 26+ → CryptoKit for the KEM, iOS 18–25 → noble (gap, ends in P3). | **G0-CK** | none |
| **P3** | `feat/pq-native-ios-awslc` | L · cross-module | **Step 1 (STOP if unmet):** aws-lc ML-DSA context API + private-key import format; symbol prefixing; whether arm64 assembly is enabled. Pinned aws-lc release + source hash; `scripts/` build → xcframework (device arm64 + sim arm64), gitignored cache, never a committed binary; aws-lc backend in the same module; debug override; **the same ACVP + cross-check files against BOTH iOS backends in CI** (macOS `swift test` builds both); licence notices; measure the Release IPA delta. iOS 18–25 KEM leaves noble. | **G0-AWS** | `pq-native-ios.security.md`: "ML-KEM on iPhone now runs on native, reviewed code (CryptoKit on iOS 26+, aws-lc below)." |
| **P4** | `feat/pq-native-android` | M · cross-module | NDK build of the same pinned aws-lc (`arm64-v8a`, `x86_64`), Kotlin/JNI side of the module, same vectors + cross-check on the Android backend (CI on the emulator); APK delta measured. **Then delete `@noble/post-quantum`** from every `package.json` and `bun.lock` + a guard test (no import in source or lockfile). | **G0-AND** | `pq-native-android.security.md` |
| **P5** | `feat/pq-identity` (split P5a transport+daemon+cli / P5b app if > L; they ship together) | L · load-bearing | E2E v4, QR v3, SAS v2, identity v2, registry v3, phone record + SE/software key, `connect` key, re-pair UX in CLI and app, `ARCHITECTURE.md` / `SECURITY.md`, the `relay.ts:104` comment (1297 → 6558 B). | simulator pairing + reconnect per backend; owner live re-pair | `pq-identity.security.md`: "Devices and computers now authenticate with hybrid X25519 + ML-DSA-65; every device must be paired again." |
| **P6** | `feat/apps-pq-publisher` | M · cross-module | **Step 1:** header limit of whatever proxies apps-host in production (≥ 8 KB). Composite signature, `Tentacle-Key-PQ`, `ownerKey`, `publisher.json` v2. Deploy apps-host first, then daemons. | `bun run check` | `apps-pq-publisher.security.md` |

**Order.** P1 → P2 → P3 → P4 → P5; **P6 needs only P1** and may run in parallel with
P2–P4 (disjoint files; owner allows two disjoint code tasks). P4 precedes P5 so that v4 never
ships to a platform without a native signer. **If Android is not a shipping target when P5
is ready**, P5 may go first with Android builds refusing pairing/connect explicitly
("unsupported") — noble removal then moves to P4's end unchanged.

**Every merge is shippable**: no slice leaves a phone without a working KEM; noble shrinks
platform by platform (computer at P1, iOS 26+ at P2, iOS 18–25 at P3, Android + repo at P4).

### G0 — on-device gates, one per backend

Budget (from slice 1): keygen + decaps + sign + verify **p95 ≤ 100 ms total**, Release
build, a standalone probe app as in `pq-kem-primitive.md:295-306`; results recorded in the
slice's Execution.
- **G0-Bun (computer):** passed (planner's bench; sub-ms).
- **G0-CK (P2, CryptoKit):** needs **iOS 26**. No iOS 26 physical device is known in this
  project. Available: the **iOS 26 simulator** (functional + vectors, both `sigBackend`
  values; timing not representative — Mac CPU) and **macOS `swift test`** (Secure Enclave
  sign/verify already passes there; executor). On-device timing → Owner Q1.
- **G0-AWS (P3, aws-lc):** the **owner's iPhone 12 Pro on iOS 18.3.1**
  (`pq-kem-primitive.md:295`) exercises exactly this backend. **Keep it on iOS 18.x** until
  G0-AWS passes (and ideally as the standing aws-lc regression device). Also measures the IPA
  size delta.
- **G0-AND (P4):** the Android emulator on the Android dev host (functional); a real
  device's timing when one is available (none verified in this project).

### Failure modes

| Failure | What happens |
|---|---|
| v3 ↔ v4 peer | Clean `version-mismatch` before crypto; no v3 retry (test, 3 redials). |
| Version byte rewritten | Prologue changes → AEAD fails; a DoS the path already allows, never a downgrade. |
| Payload pk ≠ stored fingerprint | `handshake-failed`; signature never verified; nothing delivered. |
| Bad / absent signature, wrong `h`, other role's ctx | `handshake-failed`; allow AND deny refused (no "denied" shown for a forged responder). |
| Truncated / extended message | Exact-length check before any DH. |
| CPU DoS on the daemon | Verify only after the `ss` AEAD passes and `s` is registered (or a pairing window with a valid code is open), behind `handshake-limit.ts`; ~0.06 ms. |
| Old device (registry v2) dials | Denied, one audit line, listed "re-pair needed". Fail closed. |
| Old QR (v=2) in a new app | "This QR is from another version." |
| Identity v1, two daemons start | Upgrade under the registry lock with re-read → one ML-DSA key. |
| Identity / registry unknown version | Refused, never written; every device denied (existing rule). |
| SE unavailable / SE keygen throws | CryptoKit software key, `keyStore: "software"`, visible in diagnostics. Never classical. |
| SE key lost (restore, new phone, reinstall) | `ThisDeviceOnly`: record cannot sign → "re-pair". Never silent. |
| iPhone upgrades 25 → 26 | Existing key stays on aws-lc (`sigBackend`), keeps working; new pairings use CryptoKit/SE. |
| `tentacle-pq` module missing (Expo Go, broken build) | Explicit "update the app" at pairing/connect; no classical fallback (test). |
| aws-lc lacks ML-DSA ctx | P3 step 1 switches ALL backends to the label-prefix rule before v4 freezes (Design, "Context strings"). |
| aws-lc lacks seed import | Store the 4032-B expanded key (Keychain item size is fine); vectors pin keyGen via the expanded form. |
| Symbol clash with another BoringSSL/OpenSSL in the app | Prefixed build (P3 step 1); if prefixing is unavailable, a link-time check in CI fails the build. |
| Backends disagree (a bug in one) | Caught by the shared cross-check in CI (each backend verifies/decapsulates the others' fixtures), not in the field. |
| ML-DSA randomized signing | Vectors pin keyGen + sigVer, never signature bytes; transcript tests inject a fixed signer. |
| ACVP decaps vectors use the expanded 2400-B `dk` | Bun/CryptoKit take only the 64-B seed (executor drift 2): pin keyGen against NIST, decaps against the cross-check fixtures; aws-lc's raw secret-key import may take the expanded `dk` directly (**unverified**) — if so it runs the NIST decaps vectors too. |
| apps-host proxy header limit < 8 KB | P6 step 1 checks first; if too small, `Tentacle-Key-PQ` moves into a signed body envelope (plan change). |
| Old daemon → new apps-host | 4xx "update tentacle"; its apps lapse on TTL. |
| Push after re-pair | Re-registers over v4; old seals show the placeholder. |

### Tests

Red before green per slice (AGENTS §9), mutations recorded in Execution.
- **Shared vector set** (one directory, provenance + hashes in its README, as the executor's
  `packages/transport/test/vectors/README.md`): NIST ACVP ML-KEM-768 keyGen, ML-DSA-65
  keyGen + external/pure sigVer (the only usable group — executor drift 3), and the
  cross-check fixtures. **Every backend runs the same files**: Bun (P1), CryptoKit (P2),
  aws-lc iOS (P3), aws-lc Android (P4). STOP if NIST vectors cannot be fetched.
- **Cross-check**: each backend's signature verifies on every other; each backend's
  `ek`/`ct` decapsulates on every other (fixtures exported per backend, no live link).
- **P1**: pinned v3 transcript byte-identical with injected KEM I/O; mutation: skip
  `mixKey(ss)` → red.
- **P2/P3**: selector picks CryptoKit on 26+ and aws-lc below / under the override; SE
  unavailable → software key; module missing → explicit error; mutations: drop ctx,
  decaps returns the ciphertext head.
- **P4**: guard test — no `@noble/post-quantum` in source or `bun.lock`.
- **P5**: v4 transcript with a deterministic signer; tampered pk, wrong fingerprint, wrong
  `h`, other role's ctx, ±1 byte → `handshake-failed`; v3↔v4 both ways, no fallback; SAS v2
  vectors on both ends; QR v3 parse + refuse v2; registry v2 → "re-pair needed" + deny;
  two-daemon identity race; SE-loss → "re-pair"; 25→26 upgrade keeps the aws-lc key;
  parity set of `e2e-pq-kex.md` Tests 12; mutations: verify against a stored key instead
  of fingerprint-then-payload, drop the context, accept an unsigned deny.
- **P6**: each composite half alone refused; swapped halves refused; oversize header
  refused; `ownerKey` changes with either key; replayed nonce still refused.

### Owner questions

1. **CryptoKit on a real iOS 26 device (G0-CK timing).** No iOS 26 iPhone is known here,
   and your iPhone 12 Pro should stay on 18.3.1 to test aws-lc. **Recommended:** accept
   G0-CK as simulator (functional) + macOS Secure Enclave (already green), and take the
   on-device numbers from the first iOS 26 phone available (yours after G0-AWS, or a
   tester) through a hidden diagnostics probe — not blocking. Native CryptoKit on an A14+
   is very unlikely to approach the 100 ms budget, but that is an expectation, not a
   measurement.

(Android real-device timing has the same shape; same recommendation: emulator gate now, a
device when one exists.)

## Execution

*— (empty: eval; each slice records its own)*

## Review

*— claude-opus-5-5, 2026-12-04 (same context as the Context/Implementation above — not a
fresh-context review; the slices' reviews must be)*

**Verdict: GO for P1 as planned; P2–P6 GO subject to their step-1 checks.** The design (B)
stands; D1–D4 change the *backends*, not the protocol.

What holds:
- Computer side is fully evidenced: native, ACVP-pinned, interop with an independent
  implementation, ML-DSA constant-time read at the exact BoringSSL commit Bun pins.
- CryptoKit is evidenced on macOS including the Secure Enclave; the API is iOS 26-only, and
  the plan keeps iOS 18.0 by guarding it with `#available`, as D3 requires.
- aws-lc is a defensible D3 choice: ML-KEM via stable EVP, ML-KEM-768 inside a FIPS 140-3
  certificate (#5298), upstream ML-KEM/ML-DSA from projects with CBMC + HOL-Light proofs
  and explicit constant-time claims, permissive licence.
- Every merge is shippable and noble's removal is scheduled per platform, with the end
  slice named (P4).

What does not hold yet / red-team:
- **aws-lc ML-DSA context and seed import are unverified.** Mitigated: P3 step 1 decides
  before P5 freezes the wire, with a backend-independent alternative already specified.
- **The proofs may not cover the code we run**: if aws-lc's arm64 assembly backends are
  off in our build, only CBMC memory safety (C) and design-level constant-time apply.
  Not a STOP (still far better than noble's position), but P3 must record which.
- **ML-KEM constant-time at Bun's pin was not read** (only ML-DSA). P1 step 1.
- **No upstream iOS packaging**: the xcframework build is ours, a real maintenance cost
  (two OS slices × pinned updates). The upstream ABI freeze until 6.0.0 helps.
- **Two iOS backends double the iOS test matrix** for one benefit, the Secure Enclave on 26+.
  That is the owner's choice (D2) and is covered by the shared vectors and the debug
  override; noted, not contested.
- **Binary size is an estimate only**; P3/P4 measure it.
- **Apple corecrypto constant-time claims: unverified.**

How the inputs behaved: the planner's analysis is sound and source-cited; its iOS-26-only
path is superseded by D3. The mistaken executor produced useful, honest evidence (red
before green, mutations, two explicit "NOT verified" items) but acted outside an eval's
scope and set a floor the owner reversed (Notes).

## Notes / debt

- **Executor branch, reference only.** Commit `39eb984b` on branch `eval/pq-auth`
  (worktree `.tentacle/worktrees/pq-auth`; committed there, not on `main`) holds:
  `apps/mobile/modules/tentacle-pq/` (`ios/PqCore/PqCore.swift`,
  `ios/TentaclePqModule.swift`, `TentaclePq.podspec`, `expo-module.config.json`),
  `apps/mobile/src/pq-native-expo.ts`, `apps/mobile/native-tests/PqCoreTests/`,
  `packages/transport/src/pq-bun.ts`, `packages/transport/test/pq-bun-acvp.test.ts`,
  `packages/transport/test/vectors/{mldsa65-acvp.json,pq-crosscheck-v1.json,README.md}`,
  `changelog.d/pq-auth.changed.md`. It **set `deploymentTarget` 26.0**
  (`apps/mobile/app.json:36`, pinned by a test in `app-config.test.ts`) and the podspec to
  `:ios => '26.0'` — **both REVERSED by D3** (minimum stays 18.0). Its iOS module was never
  compiled against ExpoModulesCore. P1/P2 may reuse pieces after review; nothing merges
  from that branch as is.
- `@noble/curves` / `hashes` / `ciphers` stay (X25519, SHA-256, ChaCha20-Poly1305): D1 names
  `@noble/post-quantum`. Their audit status is not re-verified here; a separate question
  if the owner wants it.
- APNs JWT (ES256): out of scope (Apple's requirement).

### Web sources (fetched or searched 2026-12-04)

[aws-lc]: https://github.com/aws/aws-lc
[building]: https://github.com/aws/aws-lc/blob/main/BUILDING.md
[license]: https://github.com/aws/aws-lc/blob/main/LICENSE
[kem-readme]: https://github.com/aws/aws-lc/blob/main/crypto/fipsmodule/kem/README.md
[kem-det]: https://github.com/aws/aws-lc/blob/main/include/openssl/experimental/kem_deterministic_api.h
[fips-md]: https://github.com/aws/aws-lc/blob/main/crypto/fipsmodule/FIPS.md
[releases]: https://github.com/aws/aws-lc/releases
[i3775]: https://github.com/aws/aws-lc/issues/3775
[i3888]: https://github.com/aws/aws-lc/issues/3888
[pr2849]: https://github.com/aws/aws-lc/pull/2849
[evp-h]: https://aws.github.io/aws-lc/evp.h.html
[awslcrs]: https://aws.github.io/aws-lc-rs/
[awslcrs-pqdsa]: https://docs.rs/aws-lc-rs/1.13.3/src/aws_lc_rs/pqdsa/key_pair.rs.html
[mlkem-native]: https://github.com/pq-code-package/mlkem-native
[mldsa-native]: https://github.com/pq-code-package/mldsa-native
[cmvp5298]: https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5298
[aws-blog-routine]: https://aws.amazon.com/blogs/security/make-post-quantum-cryptography-updates-routine-with-aws-lc/

- aws-lc: <https://github.com/aws/aws-lc> · BUILDING.md · LICENSE · `crypto/fipsmodule/kem/README.md` · `include/openssl/experimental/kem_deterministic_api.h` · `crypto/fipsmodule/FIPS.md` · releases · issues #3775, #3888 · PR #2849
- API index: <https://aws.github.io/aws-lc/evp.h.html>; aws-lc-rs: <https://aws.github.io/aws-lc-rs/>, <https://docs.rs/aws-lc-rs/1.13.3/src/aws_lc_rs/pqdsa/key_pair.rs.html>
- <https://github.com/pq-code-package/mlkem-native> · <https://github.com/pq-code-package/mldsa-native>
- NIST CMVP #5298: <https://csrc.nist.gov/projects/cryptographic-module-validation-program/certificate/5298>
- AWS blog (body seen only via search summary): <https://aws.amazon.com/blogs/security/make-post-quantum-cryptography-updates-routine-with-aws-lc/>; ML-KEM FIPS 3.0 post (title only): <https://aws.amazon.com/blogs/security/aws-lc-fips-3-0-first-cryptographic-library-to-include-ml-kem-in-fips-140-3-validation>
