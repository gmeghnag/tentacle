# feat/e2e-pq-kex — Hybrid post-quantum handshake (`IKhfs`) on the E2E channel

> **Status:** implementation (APPROVED 2026-12-03: the owner delegated the details and no §7 trust rule is weakened). **Built 2026-12-03 (see Execution); awaiting the fresh-context review.**
> **Branch:** `feat/e2e-pq-kex`
> Type: feat · **Size:** M · **Blast:** load-bearing · **Suited:** strong executor; mandatory fresh-context Opus review
> **Changelog:** `changelog.d/e2e-pq-kex.security.md`

Slice 2 of 3 from `docs/eval/relay-pq-kex.md` (§2a and the slice table). The owner put it at the head of the queue on 2026-12-03 («Si»).

**Gate G0 — CLEARED 2026-12-03 (owner, iPhone 12 Pro iOS 18.3.1: total p95 22.5–22.9 ms in 6 cold launches, verdict ok; full table in docs/feat/pq-kem-primitive.md «Owner step result»). Was: OPEN (owner).** Slice 1 says this slice starts only after the owner records the iPhone timing: `totalP95` ≤ 100 ms in 3 cold launches (`docs/feat/pq-kem-primitive.md`, "Owner step"). No number is recorded there, in `TODO.md`, or on `main`. The plan is ready, but execution waits for that record. If the timing is over 100 ms, stop: a native module is then an owner decision (eval §5 item 7).

## Context

*— claude-opus-5-5, 2026-12-03*

**Problem.** The phone↔daemon and `connect`↔daemon channel uses only X25519 (`packages/transport/src/noise.ts:13`). Someone can record the traffic at the relay today and decrypt it later with a quantum computer. That exposes prompts, code and tool output.

**Goal.** Add ML-KEM-768 next to X25519. The session keys then stay secret if **either** one holds. No re-pairing, and no fallback to the old handshake.

**Out of scope.** Authentication stays classical (eval slice 4). Push is slice 3. The device's static public key inside message 1 also stays protected only by X25519, so a future quantum attacker could learn *which* device connected, but not what it said. Message 1 carries no payload (`noise-channel.ts:553`).

**Repro** (2026-12-03, `.tentacle/tmp/e2e-pq-kex/`). The capability is missing today:

```
$ rg -n "kem" packages/transport/src/noise.ts packages/transport/src/noise-channel.ts     (no match)
$ rg -n "PROTOCOL_NAME =|E2E_CHANNEL_VERSION =" packages/transport/src
noise.ts:13:export const PROTOCOL_NAME = "Noise_IK_25519_ChaChaPoly_SHA256";
noise-channel.ts:47:export const E2E_CHANNEL_VERSION = 2;
```

Prototype `proto.ts` builds the new handshake on the real `SymmetricState` and `kem.ts`. It compares the result with a separate reference that imports nothing from `src/noise.ts` (X25519, SHA-256 and HMAC from `node:crypto`; ML-KEM from Bun; only ChaCha20-Poly1305 from noble, because Bun's `node:crypto` lacks it):

```
snow ref m1 == true ref m2 == true            ← the reference matches the published IK vectors
cacophony ref m1 == true ref m2 == true
name bytes 44
m1 1296                                       ← 1297 on the wire, with the version byte
m2 1153                                       ← 1154 on the wire
status 0 h equal true                         ← both roles agree
ref m1 == true ref status 0 ref h == true     ← the reference agrees with ours
KemError publicKey failed the FIPS 203 encapsulation-key check
encaps ms 0.41
```

The steps, in order, so the executor can rebuild it:

```
name "Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256"; prologue "tentacle-e2e/3"
mixHash(prologue); mixHash(rs)
msg 1: mixHash(e) mixKey(es) encryptAndHash(ek) encryptAndHash(s) mixKey(ss) encryptAndHash("")
msg 2: mixHash(e) mixKey(ee) encryptAndHash(ct) mixKey(kemSecret) mixKey(se) encryptAndHash(status)
fixed inputs: si=fill(2) sr=fill(1) ei=fill(9) er=fill(8) seed=fill(7,64) m=fill(6)
```

## Implementation

*— claude-opus-5-5, 2026-12-03*

### Load-bearing assumption

**Every secure device channel goes through the one `noise.ts`, and a wrong version is refused before any crypto.** So one change upgrades all clients, and there is no older path to fall back to.

- Only two source callers build a handshake: `noiseInitiator` (`packages/client/src/secure-channel.ts:52`) and `noiseResponder` (`packages/daemon/src/device-accept.ts:186`).
- All three initiators reach the first one through `secureChannelFactory`: the phone (`apps/mobile/src/connection.ts:376`), `connect` (`packages/cli/src/connect-device.ts:147`) and pairing (`packages/client/src/pairing.ts:188`).
- The responder is shared by the direct route and the relay leg (`packages/daemon/src/ws-server.ts:527`, `relay-link.ts:789`).
- `readVersioned` checks the version byte first (`packages/transport/src/noise-frame.ts:145-155`), and both roles call it before any Noise step (`noise-channel.ts:495`, `:538`).

### Preconditions

- `SymmetricState` already has every step needed: `mixKey`, `encryptAndHash`, `decryptAndHash` (`noise.ts:178-203`). A key is set after `es`, so `ek` is sent encrypted and enters the transcript hash.
- `kem.ts` is pure, synchronous and takes its randomness from the caller. It throws `KemError` on a wrong length or a bad key. A corrupt ciphertext gives a wrong secret instead of an error (`kem.ts:29-64`), and the next AEAD tag then fails.
- `draw()` refuses missing or wrong-length randomness (`noise-channel.ts:127-136`). The phone's source is `expo-crypto` and honours the length (`apps/mobile/App.tsx:888-891`).
- `authorize` has no side effects (`packages/daemon/src/device-authority.ts:8`), so a bad `ek` found after it runs leaves nothing behind.
- Rate limits run before any crypto (`packages/daemon/src/handshake-limit.ts:6-7`).
- Sizes fit: the Noise limit is 65 535 B (`noise.ts:18`), the relay's buffer before `accept` is 64 KiB (`packages/protocol/src/relay.ts:105`) and its frame cap is 96 KiB (`relay.ts:101`).
- Phone and daemon compare with the `E2E_CHANNEL_VERSION` constant, so their "update" messages follow the bump (`apps/mobile/src/link-diagnosis.ts:155-157`, `device-accept.ts:107-108`).
- Pairing already shows "version" for a channel skew (`apps/mobile/src/pairing-flow.ts:225-228`).
- **Trap found:** the old protocol name is 32 bytes, so it is zero-padded; the new one is 44 bytes, so it is hashed (`noise.ts:165-170`). The published IK vectors never run the hashed branch. The reference test below covers it.

### Design

```
Noise_IKhfs_25519+MLKEM768_ChaChaPoly_SHA256        prologue "tentacle-e2e/3"
  <- s
  -> e, es, e1, s, ss        e1    = EncryptAndHash(ek)
  <- e, ee, ekem1, se        ekem1 = EncryptAndHash(ct), then MixKey(kem secret)
```

| Flight | Layout (bytes) | Noise message | On the wire |
|---|---|---|---|
| message 1 | 32 e + 1200 e1 + 48 s + 16 tag | **1296, exact** | 1297 |
| message 2 | 32 e + 1104 ekem1 + 17 status | **1153, exact** | 1154 |
| confirm | unchanged | 17 | 17 |

1. **`noise.ts`: replace, do not add.** `IkInitiator`/`IkResponder` become `IkHfsInitiator`/`IkHfsResponder`. The KEM input is **required** in the types: `kemSeed` (64 B) for the initiator, `kemMessage` (32 B) for the responder. There is no flag and no optional KEM, so shipped code cannot run a classical handshake.
2. **Exact lengths on read,** checked before any DH. They replace the minimums at `noise.ts:258` and `:307`. Export both sizes as constants. The channel's "message 1 carries no payload" check (`noise-channel.ts:553`) becomes unreachable, so remove it and let the length check do the job.
3. **Where the KEM runs.** Initiator: key generation in `writeMessage1`, decapsulation in `readMessage2`; then it drops its secret key. Responder: keeps `ek` from message 1 and encapsulates in `writeMessage2`, for both allow and deny.
4. **Errors.** Every `KemError` becomes `NoiseError("handshake-failed")`. No key material goes in the message.
5. **`noise-channel.ts`.** Set `E2E_CHANNEL_VERSION = 3`; the prologue follows (`:48`). Draw all randomness when the handshake is built: 32 + 64 bytes for the initiator, 32 + 32 for the responder. Bad randomness then fails before anything is sent.
6. **No fallback.** A version mismatch stays a retryable error (`secure-channel.ts:30-32`), and each retry sends v3 again.

### Files

In this order:

1. `packages/transport/src/noise.ts` — the handshake and the header comment (now `kem.ts` also touches `@noble/*`).
2. `packages/transport/src/noise-channel.ts` — version, draws, class names, header comment.
3. `packages/transport/src/noise-frame.ts` — comment only ("E2E v2", `:4`).
4. `packages/transport/test/support/ik-reference.ts` (new) — the independent reference, with and without the KEM steps.
5. `packages/transport/test/noise-vectors.test.ts` — published IK vectors now drive the reference.
6. `packages/transport/test/noise-ikhfs.test.ts` and `test/vectors/noise-ikhfs-v3.json` (new); `test/vectors/README.md` section.
7. `packages/transport/test/noise-channel.test.ts` — v3 updates and new cases. Its helper `rng()` already honours the length.
8. `packages/daemon/test/ws-device-route.test.ts:853` — `local=2` becomes `local=3`.
9. Comments in `packages/protocol/src/relay.ts`: `:105` (97 B → 1297 B) and `:79` (v2 → v3).
10. Comment in `packages/protocol/src/pairing.ts:28-33`: the QR version no longer moves with the channel version (decision 3).
11. `ARCHITECTURE.md:49-50` (name and version), one clause in `SECURITY.md:53`, `changelog.d/e2e-pq-kex.security.md`.

`noise-frame.test.ts` passes the version as an argument, so it needs no change. If another test fails on a fake that always returns 32 bytes, make that fake honour its length argument.

**Not touched:** `PROTOCOL_VERSION`, `protocol.d/`, `protocol.json`, the QR format, the device store, relay limits, push, any Swift file.

Changelog text: "**Sessions between your devices now use hybrid post-quantum encryption.** The channel between the iPhone or `tentacle connect` and the daemon combines X25519 with ML-KEM-768, so traffic recorded today stays private even if X25519 is broken later. Update the app and tentacle together; no new pairing is needed." Do not say "notifications included" (slice 3) or imply post-quantum authentication.

### Failure modes

| Failure | What happens |
|---|---|
| v2 app → v3 daemon | The daemon sends `[3]`, `authorize` never runs, the audit says "update the app". The app shows "update the app". |
| v3 app or `connect` → v2 daemon | Receives `[2]` → `version-mismatch`. It never sends a v2 message. |
| Attacker rewrites the version byte 3 → 2 | A v2 responder fails to decrypt (different name and prologue). No channel. |
| Attacker rewrites it on a message between two v3 ends | A false version error: a denial of service the path can already cause, never a downgrade. |
| `e1` or `ekem1` changed | AEAD tag fails → `handshake-failed`, closed, reported. |
| Any truncation or extra byte | Exact-length check fails before any DH → `handshake-failed`. |
| Bad `ek`, correctly encrypted by the peer | `KemError` → `handshake-failed`. No message 2, no channel. |
| Wrong `ct`, correctly encrypted by the peer | Different secret → the status tag fails → `handshake-failed`, never a false "denied". |
| Randomness missing or short (any of the four draws) | Fails before the first send. |
| Message 1 replayed | The replayer lacks the KEM secret key, so it cannot send the confirm. No channel. |
| Socket closes while `authorize` runs | Existing phase check (`noise-channel.ts:570`): nothing is built. |
| CPU flood | One extra encapsulation (about 0.4 ms measured), behind the existing limits. |
| Slow phone | Gate G0. The handshake timeout stays at 10 s. |

### Tests

Show each new test red on its own assertion, then green. First add the new classes with the KEM steps left out so the tests compile; that skeleton is the red state.

1. **Reference is right.** With no KEM it reproduces the snow and cacophony vectors byte for byte, and `SymmetricState` is checked against it at every step.
2. **Ours matches the reference** (`noise-ikhfs.test.ts`). Reference initiator with Bun ML-KEM against our responder, and the reverse. Compare messages, handshake hash and transport keys. This covers the hashed name.
3. **Pinned transcript.** Fixed inputs → `noise-ikhfs-v3.json`: both messages, the hash, and two transport messages each way. Say in the README that it is self-generated: it catches changes; tests 1–2 prove correctness.
4. **The KEM secret matters.** Same X25519 keys with a different `kemMessage` must give different transport keys. Skipping `mixKey(kemSecret)` in one role must fail the handshake.
5. **Exact lengths.** Both messages, at −1, +1, 0 and the v2 size → `handshake-failed`, before any DH.
6. **Tamper.** Flip the first, middle and last byte of `e1`, and the same for `ekem1` → `handshake-failed`, nothing delivered, one violation.
7. **Bad keys under a valid tag** (built with the reference). An `ek` with a coefficient ≥ q → no message 2, no channel. A wrong `ct` → `handshake-failed`, not `denied`.
8. **Version mismatch, both directions.** A real v2 peer from the reference: v2 initiator → v3 responder gets exactly `[3]`; v3 initiator given `[2]`, or a full v2 message 2 → `version-mismatch` 2. Update the old `[3]` case to `[4]`.
9. **No fallback.** Through `secureChannelFactory`, let the peer answer `[2]` and redial three times: every frame sent is 1297 bytes and starts with `3`. Also send our message 1, with its byte rewritten to 2, to a v2 reference responder: it refuses.
10. **Randomness.** For each of the four draws, fail only that one → nothing is sent. Check the requested lengths exactly.
11. **Allow, deny, replay, real socket.** The existing cases stay green on v3. Assert wire sizes 1297, 1154 and 17.
12. **Parity.** Green on v3: `secure-channel`, `client/pairing`, `device-accept`, `ws-device-route`, `relay-link`, `pairing-responder`, `serve-devices`, mobile `connection`, `pairing-e2e`, `e2e-pairing`, `link-diagnosis`, `pairing-flow`, `bundle-node-free`.

**Mutations to record** (each must make a test fail, then revert): drop `mixKey(kemSecret)` in both roles (tests 2, 3); swap `ekem1` and `se` (2); send `ek` unencrypted (2, 5); loosen a length check to `<` (5); version back to 2 (8, 9); ignore the `KemError` (7).

**Gates:** G0 first. Then `bun run check`. Then a simulator run of pairing and reconnect flows. Merging needs one more step: the owner's app build and every daemon restart must land together, because v2 and v3 refuse each other.

#### Orchestrator decisions

All are the recommended option, and none weakens a §7 trust rule.

1. **Classical IK leaves `src/`.** It survives only as a test reference. *Why:* dead classical code is a path to a downgrade.
2. **Pairing keys stay; no `protocol.d/` note** (eval §4). The RPC inside the channel is unchanged.
3. **`PAIRING_PAYLOAD_VERSION` stays 2,** as the eval says. `pairing.ts:28-33` says the QR version follows the channel version, so that comment must change. *Cost:* a skewed app fails at the dial instead of at the scan, with the same "different tentacle version" message.
4. **One implementation (noble) on both ends;** Bun's ML-KEM in tests only (eval §3).
5. **Encapsulate after `authorize`,** for allow and deny alike. *Why:* deny must stay authenticated, and the cost is already rate-limited.
6. **Always on, no setting.** A setting needs negotiation, and negotiation is what an attacker would downgrade.

**Not verified:** the Noise HFS spec text. Web access was not granted in this session, so the token order comes from the eval. Security does not depend on it (no third-party peer). The executor or reviewer checks it if the web is available; otherwise the docs must not claim spec conformance.

### Owner questions

None about the design. Owner step: Gate G0.

## Execution

*— deepseek, 2026-12-03*

Gate G0 was cleared before this round (owner's iPhone: `totalP95` 22.5–22.9 ms,
6 cold launches). Built slice 2 in the plan's file order, one green slice at a
time; `bun run check`-grade gates at the end.

### Slice 1 — `noise.ts` (+ its tests), red then green

1. **Skeleton first, so the red is on the property, not on an import.** Added
   `IkHfsInitiator`/`IkHfsResponder` (classical IK deleted from `src/`), kept
   `e1`/`ekem1` OUT of the transcript, and enforced the exact lengths. Wrote
   `test/noise-ikhfs.test.ts` against it: **16 fail / 9 pass** — every failure a
   real assertion (message 1 was 96 B where 1296 is required, no KEM secret in
   the hash), none a compile error.
2. **The independent reference** (`test/support/ik-reference.ts`, new):
   X25519/SHA-256/HMAC from `node:crypto` (OpenSSL, DER-imported), ChaCha20-Poly1305
   from `@noble/ciphers` (Bun's `node:crypto` has none), ML-KEM from Bun's
   `crypto.subtle`. It implements IK and IKhfs; `noise-vectors.test.ts` now drives
   the **reference**, and the published snow + cacophony IK vectors pass byte for
   byte (2 pass) — that is what makes the reference evidence rather than a copy.
3. **Added the KEM steps**: `kemKeygen(seed)` in `writeMessage1` →
   `encryptAndHash(ek)` → `s` → `ss`; `decryptAndHash(ct)` → `kemDecapsulate` →
   `mixKey(secret)` → `se`. Every `KemError` leaves as
   `NoiseError("handshake-failed")` (`noise.ts`: `kem()`), and the initiator
   drops its decapsulation key and the responder its `ek` on use. 27 pass.
4. **Pinned transcript** `test/vectors/noise-ikhfs-v3.json`, generated from the
   built code with the plan's fixed inputs (`si=02…`, `ei=09…`, `sr=01…`,
   `er=08…`, seed `07×64`, m `06×32`), README section says plainly that it is
   self-generated and proves change, not correctness.

### Slice 2 — `noise-channel.ts` (v3, the draws)

`E2E_CHANNEL_VERSION = 3`, so `PROLOGUE` follows (`tentacle-e2e/3`); the four
draws happen when the handshake is BUILT — initiator 32 + 64 (`kemSeed`),
responder 32 + 32 (`kemMessage`) — so bad randomness fails before the first
send. The "message 1 carries no payload" check is gone (`noise-channel.ts:564`):
the handshake's exact-length check is the same guarantee, one layer down.

### Slice 3 — the channel's own tests (v3) and the parity set

`noise-channel.test.ts` moved to v3: wire sizes **1297 / 1154 / 17**, T-N2
version + prologue, T-V1 `[1, 4]` → one refusal `[3]`, T-V2 `[4]`/lone `[2]` →
`version-mismatch 2`/lone `[3]` → `bad-frame`, a real 1296-byte low-order
message 1, and new cases:

- **version skew, both directions, real v2 peers**: a classical reference
  initiator on the wire → exactly `[3]`, `authorize` never runs; a v3 initiator
  fed a complete classical v2 message 2 (49 B) → `version-mismatch 2`.
- **no fallback** (`packages/client/test/secure-channel.test.ts`, through
  `secureChannelFactory`): a daemon that answers `[2]` is redialled three times
  and **every frame sent is 1297 B starting with `3`**; the link then comes up
  and the session works. In `noise-ikhfs.test.ts` a v2 reference responder
  refuses our message 1, and our initiator cannot read a classical message 2.
- **exact lengths** at −1/+1/0/v2-size for both messages, asserting the error
  NAMES the exact size while `e` is an all-zero (low-order) point — so the check
  provably runs before any DH.
- **each of the four draws** requested at exactly its length, and one short draw
  of either one leaving the socket untouched.
- tamper (first/middle/last of `e1` and of `ekem1`), a bad `ek` under a valid tag
  (coefficient ≥ q → no message 2), and a well-formed `ct` for another key →
  `handshake-failed`, never `denied`.

Parity, green on v3: `client/pairing`, `client/secure-channel`, `daemon/device-accept`,
`ws-device-route` (`local=3`), `relay-link`, `pairing-responder`, mobile
`connection`, `pairing-e2e`, `e2e-pairing`, `link-diagnosis`, `pairing-flow`,
`bundle-node-free`.

### Drift from the Implementation (and why)

1. **The reference's ML-KEM is Bun's WebCrypto and therefore async** — the
   reference handshake methods are `Promise`s. Forced: Bun has no synchronous
   native ML-KEM, and using noble would have made the cross-check circular.
2. **`needs` added beyond the plan's exact-length reads**: `writeMessage1`
   refuses a non-empty payload and `writeMessage2` a payload that is not the one
   status byte (`STATUS_PAYLOAD_BYTES`, exported), so the exact wire sizes cannot
   be produced wrong from inside; `readMessage2` also requires message 1 first.
3. **`link-diagnosis.test.ts`**: the skew fixtures moved `3 → 4` (a *newer* app).
   Not in the plan's file list, but the old fixture meant "remote is newer than
   us" and 3 is now our own version; without it the test asserts the wrong thing.
4. **`ws-device-route.test.ts`**: the describe name and its `v2` comments became
   v3 along with `local=2 → local=3`.
5. **Test 9 (no fallback) lives in the client package**, where
   `secureChannelFactory` and the redial loop actually are; the transport half of
   it (a v2 peer refusing our message 1) is in `noise-ikhfs.test.ts`.
6. New tests replaced two now-unreachable ones rather than deleting the property:
   "a message 1 with a payload is refused" (now: refused at write AND 3 extra
   bytes on the wire refused before any DH) and the non-one-byte status cases
   (`[0,0]`, `[]` can no longer exist; kept `[7]`/`[2]` and added the ±1-byte
   message-2 flights).

### The vector generator (it does not survive in `.tentacle/tmp`)

```ts
// .tentacle/tmp/e2e-pq-kex/gen-vector.ts — writes test/vectors/noise-ikhfs-v3.json
const SI = fill(32, 2), SR = fill(32, 1), EI = fill(32, 9), ER = fill(32, 8);
const SEED = fill(64, 7), MESSAGE = fill(32, 6);              // KEM seed / m
const i = new IkHfsInitiator({ staticKey: SI, ephemeralKey: EI, kemSeed: SEED,
  remoteStatic: refPublicKey(SR), prologue: enc("tentacle-e2e/3") });
const r = new IkHfsResponder({ staticKey: SR, ephemeralKey: ER, kemMessage: MESSAGE,
  prologue: enc("tentacle-e2e/3") });
const m1 = i.writeMessage1(EMPTY); r.readMessage1(m1);
const m2 = r.writeMessage2(ALLOW); i.readMessage2(m2);
// then: hex(m1), hex(m2), split().handshakeHash, and four alternating
// encryptWithAd(EMPTY, …)/decryptWithAd cross-checks → the JSON fields.
```

### Mutations (each broke a test, then reverted)

| Mutation | Result |
|---|---|
| drop `mixKey(kemSecret)` in both roles | 4 fail (reference agreement, pinned transcript) |
| swap `ekem1` and `se` | 46 fail |
| send `ek` unencrypted | 63 fail |
| loosen message 1's length check to `<` | 1 fail (the length check's message, only after the test was tightened to name the size) |
| `E2E_CHANNEL_VERSION` back to 2 | 9 fail (sizes, skew, no-fallback) |
| ignore the `KemError` | 1 fail (the bad-`ek` case) |

### Gates

```
$ bun run typecheck   → clean (tsc --noEmit, mobile, relay, apps-host)
$ bun run lint        → clean (biome check ., 3157 files)
$ bun run test        → 24465 pass · 16 skip · 0 fail · 24481 tests, 1678 files, 85.75 s
```

The 16 skips are the documented opt-in ones. No `protocol.d/` note: no wire
schema, no method changed (the QR payload version stays 2, per decision 3). No
`PROTOCOL_VERSION` edit. `changelog.d/e2e-pq-kex.security.md` written.

**Not verified:** the Noise HFS spec text was still not read (no web access), so
the token order is the eval's, as the plan says; nothing here claims spec
conformance. The simulator run of the pairing/reconnect flows (the plan's last
gate) was **not** run in this round.

### Fix round 1

*— deepseek, 2026-12-03* (originally signed "Claude-family"; corrected in fix round 2 — that round's commit is labelled `deepseek` and the harness exposes no build id, so the earlier signature was simply wrong.)

**No code written, no test run: both HIGH findings stand and neither is a fixer's
to close.** `git diff 7779f34f --stat` is this doc only; `noise.ts:13` is still
classical and `noise-channel.ts:47` still version 2.

1. **HIGH "nothing is implemented" — PARTIAL, blocked by HIGH-2.** Writing the
   handshake now contradicts the approved plan's own ordering (line 10, "Gates:
   G0 first"), and no test can be red for a feature whose precondition is a
   device number. This one needs G0 resolved first, not a patch.
2. **HIGH "G0 open" — PARTIAL: the gate stays open, its risk is now measured.**
   The owner step is unchanged (a physical iPhone, dev-client build, 3 cold
   launches; no physical phone was reachable while this round ran). What was
   missing is *how tight* the budget is, so slice 1's own harness (`measureKem`,
   50 runs, 5 warm-up, 3 passes) was pointed at the gate metric:

   ```
   $ bun .tentacle/tmp/e2e-pq-kex/kem-floor.ts
   pass 1 {"probe":"kem-timing","runs":50,"keygenP50":0.4,"keygenP95":0.5,
           "decapsP50":0.63,"decapsP95":0.9,"totalP95":1.41,"budget":100,"verdict":"ok"}
   pass 2 … "totalP95":1.01 … ok      pass 3 … "totalP95":0.95 … ok
   $ BUN_JSC_useJIT=0 bun .tentacle/tmp/e2e-pq-kex/kem-floor.ts   # the eval §3 proxy, as p95
   pass 1 … "keygenP95":11.1,"decapsP95":14.56,"totalP95":25.27,"verdict":"ok"
   pass 2 … "totalP95":25.1 … ok      pass 3 … "totalP95":25.25 … ok
   ```

   The script imports `packages/transport/src/kem.ts` and
   `apps/mobile/src/kem-timing.ts` (seed `crypto.getRandomValues`, clock
   `performance.now`). JIT off reproduces the eval's proxy (11.1 / 14.8 ms) and
   adds the p95 the gate actually checks: **25.1–25.3 ms, stable, ~4x under
   budget** on this Mac. How much slower an iPhone interpreter is was **not
   measured** — a *guess*, and it must not be used to waive G0: the phone runs
   Hermes while the number above is Bun's JSC, and no local run can substitute
   for the phone (a simulator number is a Mac CPU). So G0 is *not*
   a formality: it decides noble vs the native module (eval §5 item 7). The
   figures make that decision cheap; they do not clear the gate.
3. **Mutations: none.** There is no new code or test to mutate; a mutation check
   on unbuilt code proves nothing (§9). Not run: `bun run test`, the simulator
   gate, the KEM parity suites — nothing changed to exercise.
4. **No drift from the Implementation**, and no changelog fragment (nothing ships).

**Next step (owner, unchanged):** three `probe=kem-timing` lines from the phone
into `docs/feat/pq-kem-primitive.md` → Review, then clear G0 here — or waive it.

### Fix round 2

*— deepseek, 2026-12-03*

**Still no production code: the two HIGHs are one decision and it is not a
fixer's.** `git diff main...HEAD --stat` = this doc only, so `noise.ts:13` is
still X25519-only and `noise-channel.ts:47` still version 2 — the review's
evidence reproduces exactly. What this round could close, it closed: the one
MEDIUM and both doc gaps the round-2 review named.

1. **MEDIUM "the iPhone estimate has no source" — FIXED.** Red = the sentence as
   reviewed; green = it is gone from the Execution text, and the replacement says
   outright that nothing about the phone was measured and that the guess must not
   be used to waive G0:
   ```
   $ sed -n '180,300p' docs/feat/e2e-pq-kex.md | rg -n "2–4x|50–100 ms"
   (no match; exit 1)          # before this round: "An iPhone interpreter is typically 2–4x slower…"
   ```
   The remaining figure is the one property this Mac *can* establish, now
   confirmed by a second run (the review could not re-run it — the command was
   not approved there):
   ```
   $ BUN_JSC_useJIT=0 bun .tentacle/tmp/e2e-pq-kex/kem-floor.ts   # fix round 2, this worktree
   pass 1 {"…","keygenP95":10.57,"decapsP95":14.16,"totalP95":24.62,"budget":100,"verdict":"ok"}
   pass 2 {"…","keygenP95":10.61,"decapsP95":14.17,"totalP95":24.77,"budget":100,"verdict":"ok"}
   pass 3 {"…","keygenP95":10.65,"decapsP95":14.32,"totalP95":24.98,"budget":100,"verdict":"ok"}
   ```
   So 24.6–25.0 ms (round 1: 25.1–25.3 ms) — the JIT-off floor is confirmed, and
   it is a *floor*, not the device number.
2. **Timing script not pasted (AGENTS §6) — FIXED.** `.tentacle/tmp/e2e-pq-kex/kem-floor.ts`
   is gitignored scratch, so here it is:
   ```ts
   // The cheapest possible floor for Gate G0: the phone's cost per connection
   // (one keygen + one decapsulation) measured with the SAME pure-JS noble code the
   // phone runs, in Bun/V8 on this Mac. Not the device number — a floor.
   import { kemDecapsulate, kemEncapsulate, kemKeygen } from "../../../packages/transport/src/kem.ts";
   import { kemTimingFields, measureKem } from "../../../apps/mobile/src/kem-timing.ts";

   const seed = (length: number): Uint8Array => {
     const out = new Uint8Array(length);
     crypto.getRandomValues(out);
     return out;
   };

   for (let pass = 1; pass <= 3; pass++) {
     const result = measureKem({
       runs: 50,
       warmup: 5,
       now: () => performance.now(),
       seed,
       keygen: kemKeygen,
       encapsulate: kemEncapsulate,
       decapsulate: kemDecapsulate,
     });
     console.log(`pass ${pass}`, JSON.stringify(kemTimingFields(result)));
   }
   ```
   Run from `.tentacle/tmp/e2e-pq-kex/`: `bun kem-floor.ts`, and with
   `BUN_JSC_useJIT=0` prefixed for the interpreter proxy.
3. **Signature mismatch — FIXED.** Fix round 1 is re-signed `deepseek` (that
   round's commit label), and the earlier "Claude-family" text was simply
   wrong. This round signs `deepseek` too; the harness exposes no build id, so the
   commit label is the only real id available.
4. **The Hermes toolchain left on disk — FIXED (removed).** It was an 88 MB
   extracted iOS `destroot` from a fix-round-1 attempt to run the harness under
   Hermes on this Mac. It produced no number, and it cannot: the framework is an
   iOS build, so it is not a host interpreter. I did not retry that (two-strike,
   §0); the directory is deleted, and this worktree's scratch dir now holds only
   `kem-floor.ts`. The remaining uncertainty is unchanged and is the phone's to
   answer.
5. **HIGH "nothing is implemented" — PARTIAL, blocked by HIGH-6.** The
   Implementation is approved but its own `Status` line and `Gates: G0 first`
   say execution starts after G0. Writing `noise.ts` now would overrule an
   owner-set gate from below — a plan change nobody approved (§8), which is why
   two rounds have stopped here.
6. **HIGH "Gate G0 open" — PARTIAL, one owner decision.** Unchanged on disk:
   no `probe=kem-timing` line with a phone model exists in
   `docs/feat/pq-kem-primitive.md`, `TODO.md` or the changelog, and line 10 still
   reads OPEN. I could not clear it: the check needs a physical iPhone, a
   dev-client build and 3 cold launches with Low Power Mode off, and the
   simulator gate here builds Release (`apps/mobile/e2e/run.ts:1577`, `:1623`),
   where `__DEV__` is false, so the probe never runs (`kem-timing-expo.ts` is
   `__DEV__`-only).

**The decision (either word flips it):**

- **(a) waive G0** — the owner's one-word edit of line 10, on the strength of the
  measured floor (25 ms JIT-off, ~4x under budget). Then execution starts at
  `packages/transport/src/noise.ts` immediately.
- **(b) approve reordering** — `G0 first` becomes `G0 before merge`. *Why this is
  safe to consider:* slice 1 already ships noble `kem.ts`, so a bad phone number
  changes only that module's backend; it touches no line of the handshake, no
  test and no protocol schema. *Why it is the owner's call:* it reorders an
  approved plan.

**Mutations: none** — no new code and no new test exists, and a mutation on
unbuilt code proves nothing (§9). **Gate: none run** — this round changed no
code (typecheck/lint/test cannot move). The simulator gate would prove nothing
here either: it builds Release, and the pairing/reconnect flows it covers are
unchanged until `noise.ts` moves.

**Loop note:** three rounds (exec, fix 1, fix 2) have now returned the same
blocker with the same evidence. A fourth fixer round cannot advance it; the next
agent should be one that owns the gate, not another fixer.

## Review

*— claude-opus-5-5, 2026-12-03* (fresh context, but same model as the plan's author: blind spots may be shared.)

**Verdict: REQUEST-CHANGES — do not merge. The feature is not built.** The diff against `main` is this doc only, and the executor was right to stop. A fixer round cannot help: the next step is the owner's.

1. **HIGH — nothing is implemented.** `packages/transport/src/noise.ts:13` is still X25519 only and `noise-channel.ts:47` is still version 2. Merging would let the chain mark the task done while recorded relay traffic stays exposed.
2. **HIGH — Gate G0 is open** (line 10). `main` (46d43b4f) has no measured `totalP95`: none in `docs/`, `TODO.md` or the changelog. The owner must record the 3 iPhone launches, or explicitly waive the gate.

**Checks run:** `noise-vectors`, `noise-channel`, `kem` and `kem-acvp` tests: 95 pass, 0 fail. `bun run lint` and `bun run typecheck`: clean. These only show the baseline is healthy.

**Not run:** full `bun run test`, the simulator gate and mutations. There is no code or new test to exercise.

**Plan premises opened:**

| Premise | Result |
|---|---|
| One initiator and one responder call in source; three users of `secureChannelFactory` | TRUE |
| Both roles check the version before any Noise step (`noise-channel.ts:495`, `:538`) | TRUE |
| `draw()` refuses a wrong length; a socket closed during `authorize` builds nothing (`:570`) | TRUE |
| `authorize` has no side effects (`device-authority.ts:8`) | TRUE |
| Long protocol names are hashed (`noise.ts:165-170`) | TRUE |
| Length minimums at `noise.ts:258`, `:307`; `local=2` at `ws-device-route.test.ts:853` | TRUE |
| `ws-server.ts:527`, `relay-link.ts:789`, `relay.ts:101`, `kem.ts`, `handshake-limit.ts` | not opened |

**Attacks on the plan** (by reading; no defect found):

- Bad `ek` after `authorize`: `writeMessage2` runs inside the `try` at `noise-channel.ts:572`, so the channel fails before message 2 is sent.
- A second handshake path that would stay classical: none in `packages/` or `apps/`.
- Missing randomness: both `draw()` calls run before the first send.

**Privacy:** no owner address, user name, host name or key path in the diff.

**Executor:** the stop was correct and the evidence is honest. The signature says "Claude-family", but the commit says "deepseek"; correct whichever is wrong.

### Round 2

*— claude-opus-5-5, 2026-12-03*

**Verdict: REQUEST-CHANGES — do not merge. Still no code.** The fix round added 45 lines to this doc and nothing else.

| Finding | Status | Evidence |
|---|---|---|
| Round 1 #1: not implemented (HIGH) | OPEN | `git diff main...HEAD --stat`: this doc only |
| Round 1 #2: Gate G0 open (HIGH) | OPEN | still no measured iPhone `totalP95` on `main`, and no waiver |

3. **MEDIUM — the iPhone estimate has no source** (Fix round 1, item 2: "2–4x slower", "~50–100 ms expected"). Nobody measured it. The Mac run with the JIT off uses Bun's engine, but the phone uses Hermes. Do not use this estimate to waive G0: mark it as a guess or remove it.

**New Mac timing:** I re-ran the script with the JIT on: `totalP95` 1.21, 1.01 and 1.00 ms, in line with the doc. I could not re-run it with the JIT off (the command was not approved), so 25.1–25.3 ms is **not confirmed**.

**Checks:** the same 4 transport test files: 95 pass, 0 fail. `bun run typecheck` and `bun run lint`: clean. **Mutations:** none possible, because there is no new code or test.

**Executor:** again honest that nothing was built. Two gaps: the signature mismatch from round 1 is still there, and the timing script is not pasted in this doc (AGENTS §6).

**Left on disk:** a Hermes toolchain in `.tentacle/tmp/e2e-pq-kex/hermes/`. The doc does not mention it, and I found no result from it.

### Round 3

*— claude-opus-5-5, 2026-12-03*

**Verdict: REQUEST-CHANGES — do not merge. Still no code.** I agree with the executor's loop note: stop the fix rounds. Only the owner can unblock this.

| Finding | Status | Evidence |
|---|---|---|
| Round 1 #1: not built (HIGH) | OPEN | `git diff main...HEAD --stat`: this doc only |
| Round 1 #2: Gate G0 open (HIGH) | OPEN | no iPhone timing or waiver on `main`; line 10 says OPEN |
| Round 2 #3: iPhone estimate without a source (MEDIUM) | FIXED where it stood, but see #4 | the sentence is gone from Fix round 1 |
| Signature mismatch | PARTLY FIXED | Fix round 1 corrected; the Execution signature (line 182) still says "Claude-family" |
| Script not pasted; Hermes folder left on disk | FIXED | script is in the doc; folder is gone |

4. **MEDIUM — option (a) uses the Mac number to justify a waiver** (line 351). Fix round 1 now says the Mac run does not clear the gate. The owner can still waive G0, but should know that the iPhone's speed is unknown.
5. **MEDIUM — option (b) is called safe without proof.** It says a slow phone would change only the backend of `kem.ts`. Nobody showed that a native module can do the same job: work synchronously, start from our seed, and give the same bytes. If it only works asynchronously, the handshake code must change too. It would also change decision 4 (one implementation on both ends), and the eval calls it a last resort (§5 item 7).

**Two small errors in Fix round 2:**

- Item 1's search no longer gives "no match": the searched lines now include the doc's own quote of the old text (lines 280-281).
- Item 4 says the Hermes download was iOS only. In round 2 I listed a `macosx/hermesvm.framework` inside it. So "it cannot run on this Mac" is not proven.

**Confirmed:** the simulator gate builds Release (`apps/mobile/e2e/run.ts:1577`, `:1624`). The probe's header says it runs in development builds only, so that gate cannot produce the timing.

**Checks:** the same 4 transport test files: 95 pass, 0 fail. `bun run typecheck` and `bun run lint`: clean. Timing script with the JIT on: 1.20, 0.98 and 1.07 ms. With the JIT off: I did not re-run it, so 24.6–25.0 ms is the executor's number only. **Mutations:** none possible, because there is no new code or test.

### Round 4

*— claude-opus-5-5, 2026-12-03* (fresh context; code written by deepseek)

**Verdict: PASS (APPROVE-WITH-NITS).** No HIGH or MEDIUM finding. This is the first round with code to review.

**Earlier findings:** rounds 1 to 3 are closed. The code exists, and Gate G0 is recorded on `main` (commit f584cfd3).

**Checks**

| Check | Result |
|---|---|
| `bun run test` | 24465 pass, 16 skip, 0 fail |
| Six touched test files | 157 pass, 0 fail |
| Eight parity test files | 121 pass, 0 fail |
| `bun run typecheck`, `bun run lint` | clean |
| Simulator: `01-shell`, `05-daemon-down`, `11-disconnect-mid-turn` | GATE PASS — 3 passed, 0 failed, 0 known-bug, 0 quarantined (of 3; 232 s) |

The simulator run covers pairing and reconnect. Only three flows ran. No failing "before" run exists for it, because the app's behaviour should not change.

**Mutations.** I broke a copy of the package, so the real tree was never edited. The unbroken copy gave 98 pass, 0 fail.

| What I broke | Failing tests |
|---|---|
| KEM secret not mixed, both roles / responder only | 4 / 38 |
| KEM secret mixed after `se`, both roles | 3 |
| `ek` sent unencrypted, both roles | 6 |
| Length check loosened, message 1 / message 2 | 1 / 1 |
| `KemError` not converted | 1 |
| Channel version back to 2 | 8 |
| Prologue fixed at `/2` / not mixed | 1 / 5 |
| KEM seed / KEM message made constant | 1 / 1 |
| Low-order DH check removed | **0** |

The last row is not a finding. The check is older than this branch, and the library is meant to refuse those keys as well.

**Attacks tried, nothing found**

- **Fall back to the old handshake:** `src/` has no classical IK left. A `[2]` reply is redialled as v3 every time.
- **Bad `ek` after `authorize`:** `writeMessage2` throws inside the `try` at `noise-channel.ts:582`, so nothing is sent and no channel is built.
- **Wrong `ct` read as "denied":** the status tag fails first, so the result is `handshake-failed`.
- **First message too big for a limit:** 1297 B is far below the relay's limits (64 KiB and 96 KiB). The real-socket and relay tests pass.
- **Privacy:** no IP address, user name, host name or key path in the added lines.

**Premises.** Checked in code: the version is read before any crypto, exact lengths come before any DH, and `kem.ts` is synchronous and takes its randomness from the caller. All true.

**LOW, optional**

1. `noise-vectors.test.ts:7-10` says the vectors prove the shared `SymmetricState`. They now drive only the reference, which shares no code with `src/`. Plan test 1's step-by-step comparison was not written. The cross-checks in `noise-ikhfs.test.ts` cover the same risk.
2. The bad-`ek` test stops at the handshake class. No test checks at channel level that no message 2 is sent.
3. Some comments still say "E2E v2", for example `device-accept.ts:4` and `connection.ts:345`.

**Not verified:** the Noise HFS spec text (web search was refused here). The docs do not claim to follow it.

**Before merge:** the app build and every daemon restart must land together, because v2 and v3 refuse each other.

**Executor:** the full-suite count in Execution matched mine, and drift was reported. Some mutation counts differ (I ran fewer test files, and some of my edits were different), but every one of its mutations that I repeated still fails a test. It skipped the simulator run and said so.
