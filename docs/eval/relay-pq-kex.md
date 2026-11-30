# eval/relay-pq-kex — Post-quantum key exchange for the end-to-end channel and push envelopes

> **Status:** context · review (verdict below; awaiting owner answers)
> **Branch:** none (an `eval` is committed directly to `main`, AGENTS §10)
> **Size:** M · **Blast:** load-bearing (E2E channel + pairing-adjacent + push wire) · **Suited:** Opus eval; slices per the list below
> **Changelog:** none (eval). The slices that ship carry their own `security` fragments.

## Context

*— claude-opus-5-5, 2026-11-30*

### The question

Owner, 2026-11-30: should tentacle add post-quantum key exchange (ML-KEM, FIPS 203)
to its end-to-end crypto against "harvest now, decrypt later" (HNDL)? If so, where
and how, at what cost, and with which versioning? Is the launch claim
"post-quantum-ready end-to-end encryption" true afterwards?

HNDL is about **confidentiality of traffic recorded today**. Someone who records it
now can decrypt it once a cryptographically relevant quantum computer (CRQC)
exists. **Authentication** (signatures, static-key DH used as proof of identity)
can only be attacked live, so it matters only once a CRQC exists. PQ key exchange
is urgent. PQ signatures are not.

### 1. Inventory: every key agreement and every signature (verified 2026-11-30)

| # | Site | Primitive | Protects | HNDL-relevant? |
|---|---|---|---|---|
| 1 | **E2E channel**: phone ↔ daemon and laptop `connect` ↔ daemon, through the relay or direct. `Noise_IK_25519_ChaChaPoly_SHA256` (`packages/transport/src/noise.ts:3,13`), one implementation on `@noble/*` 2.4.0 (`noise.ts:8-11`, `packages/transport/package.json:14-16`). Channel wrapper and version: `noise-channel.ts:40-41` (`E2E_CHANNEL_VERSION = 2`, prologue `tentacle-e2e/2`). Initiators: the app (`apps/mobile/src/connection.ts:32,372`, randomness from `expo-crypto`, `connection.ts:81`) and the laptop (`packages/client/src/secure-channel.ts:15,52`). | Session keys: HKDF-SHA-256 chain over `es, ss, ee, se` (`noise.ts:88-94,178-209,247-266,305-330`), ChaCha20-Poly1305 transport (`noise.ts:137-153`) | **CONFIDENTIALITY of everything**: prompts, code, tool output, permission answers, and the `device/push_register` call (`protocol/src/methods.ts:307`, `push.ts:493-507`) | **YES, highest priority** |
| 2 | **Static identity keys**: the computer's X25519 key in the pairing QR (`tentacle://pair?v=2&k=…`, `protocol/src/pairing.ts:5,45-46`). The device keys are kept by the daemon (`daemon/src/device-store.ts:25`). | X25519 static DH inside IK (`ss`, `es`, `se`) | Mutual AUTHENTICATION (and they feed the key chain) | No, later. A CRQC could derive a static private key from its public key and then impersonate live |
| 3 | **Pairing compare code (SAS)**: `SHA-256("tentacle-pair-sas/1" ‖ computerPub ‖ devicePub)` (`transport/src/pairing-sas.ts:1-57`). Pairing itself is an IK handshake against the QR key (`pairing.ts:5`). | Hash | Authentication, at pairing time only | No (a hash; the code is short-lived) |
| 4 | **Push envelopes**: HPKE **Auth** mode, DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / ChaCha20-Poly1305 (`transport/src/push-seal.ts:1-27,115-116,302-347`). Opened by iOS CryptoKit in the Notification Service Extension (`apps/mobile/targets/notification-service/PushCore/PushOpen.swift:104-113`). Envelope fields: `apps/mobile/targets/notification-service/PushCore/PushEnvelope.swift:12-16`. | Ephemeral-static DH (Auth adds sender-static) | **CONFIDENTIALITY** of notification text (ask text, command previews, titles). The relay operator and Apple both see the sealed blob. Also sender authentication. | **YES**: the relay and APNs are exactly where a recording happens |
| 5 | **Live Activity content-state**: the same seal (`sealActivity`, `daemon/src/live-activity-notifier.ts:45,363`; `protocol/src/live-activity.ts:48,64`), opened in `apps/mobile/targets/live-activity/LACore/LACore.swift:104-127`. | Same as 4 | Confidentiality of activity text | **YES** |
| 6 | **Phone push key**: one X25519 key per phone, deliberately not the Noise key (`apps/mobile/src/push-key.ts:9-13,71`). Registered via `device/push_register` (`apps/mobile/src/push-registration.ts:48`) and stored by the daemon (`daemon/src/push-store.ts:46`). | Recipient key of 4/5 | (see 4/5) | Yes, through 4/5 |
| 7 | **Apps publisher signature**: Ed25519 via WebCrypto (`daemon/src/apps-key.ts:2,65-77,98`), verified by apps-host (`apps/apps-host/src/signed-request.ts:2,93-103`). | Signature | AUTHENTICATION only | No, later |
| 8 | **Relay id**: `SHA-256("tentacle-relay-id/1" ‖ secret)` (`transport/src/relay-id.ts`). The secret is sent in the `hello` frame over TLS (`protocol/src/relay.ts:49-58,115`). | Hash + bearer secret | Authorization to register an id. A leaked secret buys a DoS, never a session (`relay.ts:19`). | No (hash). The TLS hop is already hybrid PQ, see 10 |
| 9 | **APNs provider JWT**: ES256 / P-256 (`apps/relay/src/apns.ts:135-168`, `apps/relay/src/main.ts:365-368`) | Signature | Relay → Apple authentication | **Out of scope** (Apple's requirement) |
| 10 | **TLS hops** (phone/daemon → relay `wss`, daemon → apps-host) | TLS 1.3 | Metadata only (ids, tokens, device tokens). All content is inside 1/4/5. | Measured: `relay.tentacle.so` negotiates **X25519MLKEM768**, and Bun 1.4.3's client TLS offers it (Repro). The phone hop depends on iOS. The app targets iOS 18.0 (`apps/mobile/app.json:36`). |

Notes:
- **An incidental obstacle that is not a guarantee.** In IK the responder's static
  key never crosses the wire (`noise.ts:243-244`). A recorder at the relay also needs
  the computer public key to rebuild `es` and `h`. The QR, the laptop configs and
  the device store all hold that key, and Noise does not treat it as secret. The
  analysis assumes the attacker has it.
- Relay stream tokens are random bearer values (`relay-core.ts:396`), not key agreement.

**Conclusion of the inventory:** three sites carry recorded confidential content
under classical-only key agreement: **#1 (E2E channel)**, **#4 (push)** and
**#5 (Live Activity)**. Everything else is authentication, a hash, out of scope, or
already PQ-hybrid at the TLS layer.

### 2. Design: hybrid X25519 + ML-KEM-768

#### 2a. The E2E channel: Noise IK + KEM "hybrid forward secrecy" (`IKhfs`)

Use Noise's own hybrid extension (the HFS extension: tokens `e1`/`ekem1`) with
ML-KEM-768, instead of an opaque X-Wing KEM. X-Wing would duplicate the X25519 term
that `ee` already provides.

```
Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256      (prologue "tentacle-e2e/3")
  <- s
  ...
  -> e, es, e1, s, ss          e1   = ML-KEM-768 encapsulation key (ephemeral, per connection)
  <- e, ee, ekem1, se          ekem1 = ML-KEM-768 ciphertext to e1
```

The exact token placement must be checked against the HFS extension text in the
implementation slice. There is no third-party peer, so conformance is a claim about
the documentation, not about interop.

**The combiner, exactly:**
- **Transcript binding.**
  - `e1`: the initiator draws a 64-byte seed `d‖z`, runs `(ek, dk) = ML-KEM.KeyGen(d,z)`,
    and sends `EncryptAndHash(ek)`. `k` is already set after `es`, so `ek` is
    encrypted and mixed into `h`.
  - `ekem1`: the responder runs `(ss_pq, ct) = ML-KEM.Encaps(ek; m)` with a 32-byte `m`,
    sends `EncryptAndHash(ct)`, then `MixKey(ss_pq)`. The initiator runs
    `DecryptAndHash(ct)`, then `ss_pq = ML-KEM.Decaps(dk, ct)`, then `MixKey(ss_pq)`.
  - So `ek` and `ct` are both in `h`. `h` is the AEAD associated data of every later
    handshake payload: the authenticated status byte of message 2 and, through the
    keys, the confirm flight (`noise-channel.ts:9-13`).
- **Key combination.** `ck` is an HKDF-SHA-256 chain (`hkdf2`, `noise.ts:89-94`).
  Every DH output and `ss_pq` enter it one after the other as IKM, with the previous
  `ck` as salt: `ck ← HKDF(ck, DH(es))`, …, `ck ← HKDF(ck, DH(ee))`,
  `ck ← HKDF(ck, ss_pq)`, `ck ← HKDF(ck, DH(se))`. The transport keys are
  `HKDF(ck, "")` (`noise.ts:206-209`).
- **Why it is sound.** This is the dual-PRF chaining argument behind the TLS 1.3
  hybrid key schedule. The keys stay secret if **either** all X25519 terms
  **or** the ML-KEM term stays unbroken. It is the Noise-native form of
  "both secrets into HKDF with transcript binding", the same goal as X-Wing's
  `SHA3(ss_M ‖ ss_X ‖ ct_X ‖ pk_X ‖ label)`.
- **Why the KEM keys are ephemeral, not static.**
  - Forward secrecy for the PQ term.
  - No change to identity keys or the pairing QR, so **no re-pairing**.
  - A timing leak in a non-constant-time JS implementation only ever touches a
    one-connection key.

**Sizes** (version byte included; v2 sizes from `docs/feat/noise-binary-carrier.md` P3):

| Flight | v2 today | v3 (IKhfs) | Limit it must fit |
|---|---|---|---|
| message 1 | 97 B | 1 + 32 + (1184+16) + (32+16) + 16 = **1297 B** | Noise max 65 535 (`noise.ts:18`). Relay pre-accept buffer 64 KiB and frame cap 96 KiB (`protocol/src/relay.ts:101-105`). |
| message 2 | 50 B | 1 + 32 + (1088+16) + (1+16) = **1154 B** | same |
| confirm | 17 B | 17 B | — |

That is about +2.3 KB per connection, far below every limit, so **no relay limit
changes**. Only the stale "97 B" comment at `relay.ts:105` changes. Message 1 has a
fixed length (its payload is empty, `noise-channel.ts:446,507`), so v3 checks
**exact** lengths. Today's checks are minimums (`noise.ts:258,307`).

**Latency** (Repro):
- On the daemon or laptop, the extra work per handshake is one encapsulation.
  Measured costs: `@noble/post-quantum` with the JIT, about 0.5 ms; Bun native, about 0.01 ms.
- On the phone, the extra work is one KeyGen plus one Decaps. Hermes has no JIT.
  As a proxy I ran JSC with the JIT off on an M-series Mac: 11 ms + 15 ms.
  **Expected on iPhone: tens of ms per connection, not measured.** This is a gate for
  slice 1: measure on the oldest supported iPhone in a dev build. Pass if p95 of
  keygen + decaps is ≤ 100 ms; reconnects are already on a 15 s dial deadline
  (`noise-channel.ts:43-44`).

#### 2b. Push and Live Activity: keep the KEM, add a pre-shared key (HPKE AuthPSK)

Pushes are single-shot (no handshake to hang a KEM on), and the opener is CryptoKit
in a memory-limited extension. Recommended design:
- Move from HPKE **Auth** to HPKE **AuthPSK**: same suite, mode `0x03`.
- The PSK is 32 random bytes per (computer, phone). The phone generates it, stores
  it in the push Keychain group under the computer's key id `k`
  (`push-seal.ts:224-232`: the extension already picks the computer by `k`), and
  sends it in `device/push_register` **over the now-PQ E2E channel**.
- In RFC 9180's key schedule the PSK enters the derivation of the secret beside the
  DH shared secret. A future CRQC that breaks DHKEM(X25519) still lacks the 256-bit
  PSK, and that PSK only ever travelled inside a hybrid-PQ channel.

Why not X-Wing HPKE for pushes:
- **Size.** It adds about 1.1 KB to `enc` (1120 B, about 1494 base64 chars). Today's
  worst-case envelope is designed to just fit APNs's 4096 B
  (`protocol/src/push.ts:44,62-63,466-471`; `apps/relay/src/apns.ts:35`), so the
  2048 bucket would no longer fit.
- **No sender authentication.** X-Wing has no Auth mode, so a forged push would
  need a separate signature.
- **iOS version.** A CryptoKit PQ HPKE suite needs a newer iOS than the app's 18.0
  target. That last point is not verified here.

AuthPSK keeps every size and the iOS 17+ CryptoKit path as they are. RFC 9180's own
AuthPSK vectors for exactly this suite (Appendix A.2.4) extend the existing
`test/vectors/push-v1.json`.

### 3. Libraries: one implementation on both ends

- **Bun 1.4.3 (pinned by `engines.bun`) has ML-KEM-768 and ML-DSA-65 natively in
  WebCrypto.** `generateKey`, `encapsulateBits` and `decapsulateBits` work;
  `raw-seed` import and export works; pk is 1184 B and ct 1088 B (Repro). But:
  - the API is async, and `noise.ts` is deliberately pure and synchronous
    (`noise.ts:3-6`);
  - the encapsulation randomness cannot be injected, so that half cannot be
    vector-tested byte for byte, which is the property `noise.ts` exists for.
- **Hermes (the app) has no WebCrypto** (`connection.ts:81`). So the phone needs
  pure JS: **`@noble/post-quantum` 0.7.1**. It depends on `@noble/curves` and
  `@noble/hashes` **2.4.0, the exact versions `transport` already pins**, so the
  only new code is the lattice part. It is sync and seedable (`keygen(seed)`,
  `encapsulate(pk, m)`), and it also ships X-Wing (`ml_kem768_x25519`).
  - **Audit: not independently audited.** It was self-audited at 0.6.1 in Apr 2026
    (its README, "Security"), and it does not claim constant time. Our mitigations:
    the KEM keys are ephemeral, and the hybrid construction keeps the X25519
    security as a floor.
- **Recommendation: noble on both ends**, inside `@tentacle/transport` as today. The
  daemon, the laptop and the app then run the same bytes, so there are not two
  implementations to drift apart. Bun's native ML-KEM is used **only in tests**, as
  an independent second implementation:
  - import noble's `d‖z` seed as `raw-seed`, check the derived pk, and decapsulate
    noble's ciphertexts;
  - cross-check the shared secrets.
- **Vectors shared by both ends** (in `packages/transport/test/vectors/`, run by the
  same `bun test` that covers the code the app bundles):
  1. NIST ACVP ML-KEM-768 keyGen, encapDecap and decapsulation-failure cases (FIPS
     203 final). The old Kyber round-3 KATs **do not apply**.
  2. One pinned `IKhfs` transcript generated with injected keys. It is
     self-generated, so it pins regressions, not correctness. Correctness comes from
     (1) and the Bun cross-check.
  3. RFC 9180 A.2.4 AuthPSK for push.
  - The Swift side keeps opening with CryptoKit, and the existing PushCore and
    LACore `swift test` suites gain the A.2.4 vector, so the TS sealer and the Swift
    opener are pinned to one external truth.

### 4. Protocol and versioning (AGENTS §7)

- **E2E channel (slice 2): bump `E2E_CHANNEL_VERSION` from 2 to 3, with no `protocol.d/`
  note.** The channel has its own version byte, read before any crypto
  (`noise-channel.ts:39-41,448-449,492-502`). The JSON-RPC inside is byte-identical,
  so `@tentacle/protocol` and `protocol.json` do not change. This is the precedent
  set by the v1→v2 carrier change (`docs/feat/noise-binary-carrier.md:163-167`,
  "P2 … no `protocol.d/` note").
  - The brief assumed a `PROTOCOL_VERSION` bump. **Not needed for the channel.**
    A skew surfaces as the existing clean `version-mismatch`.
- **Push (slice 3): a `protocol.d/` note is needed.**
  - `device/push_register` gains a required `psk` field, a breaking schema change,
    pre-public, so a clean break.
  - The push and activity envelopes bump their own `v`. An older extension shows
    the placeholder, never a half-parsed banner (`PushEnvelope.swift:6-8`).
  - The daemon's push record (`push-store.ts`) gains the PSK. It is a secret at rest
    on the trusted host, beside the computer's own static private key.
- **Clean break, no classic fallback.** This matches the owner's rule for the
  unpublished app (memory "app unpublished: compat breaks OK") and AGENTS §7: no
  compat shims pre-public. A v2 responder kept "for old pairings" is not needed,
  because pairings do not change.
- **Re-pairing: NOT needed.**
  - Static keys, the QR (`v=2`) and the device store are unchanged.
  - Both ends must be updated: a new app build, plus restarting every `tentacle
    daemon` (including the owner's daily `serve`) on the new binary.
  - Push re-registers on its own: the registration hash covers the registered
    material (`push-registration.ts:25,43-49`), so adding the PSK triggers a
    re-send.

### 5. Failure modes

1. **Downgrade: an attacker strips or alters the PQ share.**
   - Within v3 this is impossible: `e1` and `ekem1` are fixed-length, encrypted,
     and mixed into `h`. The protocol name and the prologue `tentacle-e2e/3` are
     the first inputs to `h` (`noise.ts:162-172,243`). A truncated or altered
     message fails the exact-length check or an AEAD tag, so the handshake fails.
   - Across versions: the version byte is unauthenticated (`noise.ts:34`), so the
     rule is **no fallback on either side**. A v3 initiator that gets `[2]` reports
     `version-mismatch` and never retries v2. A test pins this.
   - A rewritten version byte would also change the prologue, so the handshake fails.
2. **Key-size DoS on the relay.**
   - Message 1 grows from 97 B to 1297 B. Anyone could already send up to 64 KiB
     before `accept` (`relay.ts:105`), so the attacker gains nothing.
   - The daemon's added CPU is one encapsulation per message 1 (about 0.5 ms in JS),
     behind the existing per-address bucket and global in-flight cap, which run
     before any crypto (`daemon/src/handshake-limit.ts:1-20`).
   - A malformed `ek` must be refused by FIPS 203's encapsulation-key check before
     any further work. A test pins noble's behaviour on a bad-modulus key and on a
     wrong length.
3. **Mismatched versions.**
   - An old app talking to a new daemon gets a lone `[3]` back
     (`noise-channel.ts:494-502`) and shows version-mismatch. A new app talking to an
     old daemon gets `[2]`.
   - Push: an old extension shows the placeholder.
   - Pods (`run`/`attach`) do not use this channel, so there is no skew there.
4. **ML-KEM decapsulation failure.** Implicit rejection gives a wrong `ss_pq`, so the
   message-2 status byte fails its AEAD check, so `handshake-failed`. It is clean
   and never silent.
5. **A bug or side channel in the new library.** Hybrid means a broken ML-KEM never
   leaves the channel weaker than v2. A wrong implementation shows up as an interop
   failure, caught by ACVP and the Bun cross-check.
6. **Randomness.** `e1`'s 64-byte seed and the responder's 32-byte `m` come from the
   injected `Random`, through `draw()` (`noise-channel.ts:54-58,120-129`). The phone
   uses `expo-crypto`. There is no fallback.
7. **Phone latency regression.** This is gated in slice 1 by an on-device
   measurement. If the gate fails, the fallback is a native Expo module: CryptoKit
   ML-KEM where the iOS version has it. That reintroduces a second implementation,
   so it is a last resort.
8. **Push PSK lost or desynced** (Keychain restore, phone reinstall). The extension
   cannot open the push, so it shows the placeholder, as today for an unknown `k`.
   The next foreground re-registration repairs it. It is never a silent drop.

### Repro (2026-11-30, `.tentacle/tmp/relay-pq-kex/`)

```ts
// bun-mlkem2.ts — Bun 1.4.3 native WebCrypto ML-KEM
const s = crypto.subtle as any;
const kp = await s.generateKey({ name: "ML-KEM-768" }, true, ["encapsulateBits", "decapsulateBits"]);
const pk = new Uint8Array(await s.exportKey("raw-public", kp.publicKey));
const { sharedKey, ciphertext } = await s.encapsulateBits({ name: "ML-KEM-768" }, kp.publicKey);
const ss2 = await s.decapsulateBits({ name: "ML-KEM-768" }, kp.privateKey, ciphertext);
// + raw-seed export/import, 200-iteration timing, ML-DSA-65 generateKey
```
```
pk 1184 ct 1088 ss 32 equal true
export raw-seed 64      import raw-seed OK
encaps avg ms 0.007     decaps avg ms 0.009
ML-DSA-65 OK true
(crypto.encapsulate/decapsulate in node:crypto: undefined; X25519MLKEM768/X-Wing in subtle: unrecognized)
```
```
// bench-noble.ts — @noble/post-quantum 0.7.1 (deps @noble/curves 2.4.0, @noble/hashes 2.4.0)
== Bun JIT                         == Bun JIT off (BUN_JSC_useJIT=0, Hermes proxy)
ml_kem768 keygen       0.43 ms     11.10 ms
ml_kem768 encapsulate  0.48 ms     11.92 ms
ml_kem768 decapsulate  0.46 ms     14.81 ms
xwing pk 1216 ct 1120 sk 32
xwing encapsulate      0.79 ms     13.38 ms
xwing decapsulate      1.11 ms     27.79 ms
```
```
$ bun -e 'fetch("https://pq.cloudflareresearch.com/cdn-cgi/trace")…'   → tls=TLSv1.3 | kex=X25519MLKEM768
$ openssl s_client -connect relay.tentacle.so:443 -groups X25519MLKEM768:X25519   (OpenSSL 3.6.3)
Negotiated TLS1.3 group: X25519MLKEM768
```
Not measured: Hermes on a real iPhone (the slice 1 gate). The iOS TLS group on the
phone → relay hop. Whether CryptoKit's AuthPSK initializer works as documented (the
first step of slice 3).

### Owner note (2026-11-30)

Owner: «per ora voglio valutare, non è detto che implementeremo, o magari renderemo opzionale». Added question for the owner: **always-on vs opt-in.** Orchestrator recommendation: always-on once built (an opt-in needs a negotiation, and a negotiation is exactly the downgrade surface — an attacker strips the PQ share and both ends fall back; an opt-in is safe only if the choice is pinned per pairing and authenticated, never negotiated per connection).

*— claude-opus-5-5 (orchestrator), 2026-11-30*

## Implementation

*— claude-opus-5-5, 2026-11-30*

Empty until promoted (AGENTS §10). Proposed slices, in dependency order:

| # | Slice | Size · Blast | Content | Needs |
|---|---|---|---|---|
| 1 | `feat/pq-kem-primitive` | S · contained | Add `@noble/post-quantum` (exact pin) to `@tentacle/transport`. A pure, sync `kem.ts` wrapper (seeded keygen, encaps, decaps, input checks). ACVP ML-KEM-768 vectors. A test cross-checking against Bun's native ML-KEM. **Gate:** an on-device Hermes timing with keygen + decaps p95 ≤ 100 ms, and Metro bundles the new dependency (simulator e2e). | — |
| 2 | `feat/e2e-pq-kex` | M · load-bearing | `IKhfs` in `noise.ts` (`e1`/`ekem1`, the new protocol name, exact lengths). `E2E_CHANNEL_VERSION` 3 and prologue `tentacle-e2e/3`, with `draw()` for the two new seeds. A pinned transcript vector. Tests: no-fallback, mismatch in both directions, a tampered or truncated `e1`/`ekem1`, a bad `ek`. Fix the `relay.ts:105` comment. **No** `protocol.d/` note and no re-pairing. App build and daemon ship together. Changelog `security`. Fresh-context Opus review. | 1 |
| 3 | `feat/push-psk` | L · load-bearing | HPKE AuthPSK in `push-seal.ts` (+ RFC 9180 A.2.4). PSK on the phone (push Keychain group, keyed by `k`). `device/push_register.psk` with a `protocol.d/` note. PSK stored in the daemon's `push-store`. PushCore + LACore open with AuthPSK, and the envelope `v` is bumped. Split TS and Swift if it grows past L. Changelog `security`. | 2 (the PSK must cross a PQ channel) |
| 4 | `eval/pq-authentication` (later) | eval | PQ identity: static ML-KEM keys (KEM-authenticated Noise) or ML-DSA identities, with the QR carrying a hash of the PQ key. apps-host publisher signatures on ML-DSA-65 (Bun native already has it). Needs re-pairing. Trigger: a credible CRQC timeline, not HNDL. | — |

## Execution

*— (empty: eval)*

## Review

*— claude-opus-5-5, 2026-11-30*

**Verdict: GO for slices 1–3. Defer slice 4.**
- **What HNDL threatens.** Recorded content is exposed in exactly three places:
  the E2E channel (#1), pushes (#4) and Live Activities (#5). Each has a cheap
  hybrid fix:
  - the channel: about 2.3 KB and tens of ms (to be measured on the phone) per
    connection;
  - pushes and Live Activities: zero bytes.
- **What it costs.**
  - Neither fix needs re-pairing.
  - The channel needs no `PROTOCOL_VERSION` bump.
  - One new dependency, built on the noble versions we already pin.
- **The risks.**
  - The library is not independently audited. The hybrid floor and ephemeral keys
    bound the damage.
  - Phone latency is unmeasured; it is a gate, not an assumption.
- **Authentication stays classical.** That is acceptable until a CRQC is near, and
  it must be stated honestly.

**Launch message** (launch is 2026-12-01): **"post-quantum-ready end-to-end
encryption" is NOT true at launch.** Nothing hybrid ships before tomorrow. After
slices 2 and 3 are in a published build, the true wording is: *"End-to-end
encrypted with hybrid post-quantum key exchange (X25519 + ML-KEM-768), notifications
included."* Do not imply PQ signatures or authentication.

### Owner questions (each with a recommendation first)

1. **Push: AuthPSK or X-Wing HPKE?** Recommend **AuthPSK**. Zero size change, iOS 17+
   CryptoKit as today, sender authentication kept. X-Wing breaks the 4096-byte APNs
   budget, has no Auth mode, and needs a newer iOS.
2. **Accept `@noble/post-quantum` (self-audited, not independently audited) as the
   single implementation on both ends, cross-checked against Bun's native ML-KEM in
   tests?** Recommend **yes**. The alternatives are a native Swift module (two
   implementations that can drift) or waiting for an audit.
3. **Scope and timing: slices 1–3 now, in the post-launch stabilization window, with
   PQ authentication (slice 4) deferred to a later eval?** Recommend **yes**. HNDL
   only needs the key exchange, and slice 4 forces a re-pairing for a threat that is
   not live yet.
