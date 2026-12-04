# feat/pq-native-computer — The computer runs ML-KEM natively (Bun/BoringSSL) behind a KEM seam

> **Status:** implementation (APPROVED — orchestrator, owner-delegated 2026-12-04)
> **Branch:** `feat/pq-native-computer`
> Type: feat · **Size:** M · **Blast:** load-bearing (the E2E handshake every channel uses; AGENTS §7 "protocol" — no wire change allowed) · **Suited:** Opus plan + strong executor + mandatory fresh-context Opus review
> **Changelog:** `changelog.d/pq-native-computer.security.md` (decision O6 below)

Slice **P1** of `docs/eval/pq-auth.md` (§P1 `:347-356`, slice row `:415`, tests `:486-487`).
Owner 2026-12-04 «Ok a iniziare». Owner decisions D1–D4 live in the eval (`:32-48`).

## Context

*— claude-opus-5-5, 2026-12-04*

**Problem.** D1 (`pq-auth.md:34-39`): no `@noble/post-quantum` unless strictly
necessary — it has no independent audit and no constant-time claim. Today EVERY end runs
the channel's ML-KEM-768 through noble, the computer included:
- `packages/transport/src/kem.ts:7` imports `ml_kem768` from `@noble/post-quantum`
  (pinned `0.7.1`, `packages/transport/package.json:18`).
- `packages/transport/src/noise.ts:15-24` imports `kemKeygen/kemEncapsulate/kemDecapsulate`
  from `kem.ts` and calls them **synchronously inside the handshake**: initiator
  `writeMessage1` (`:300`), `readMessage2` (`:329`); responder `writeMessage2` (`:421`).
- The daemon (`packages/daemon/src/device-accept.ts:186` → `noiseResponder`) and the
  laptop (`packages/cli/src/connect-device.ts:147` → `secureChannelFactory` →
  `noiseInitiator`, `packages/client/src/secure-channel.ts:52`; pairing
  `packages/client/src/pairing.ts:188`) therefore run noble.

Bun 1.4.3 (the repo floor, `package.json:8-9`) has native ML-KEM-768 and ML-DSA-65 in
WebCrypto, backed by BoringSSL (eval `:73-99`). But the native KEM is **async only**
(`node:crypto` has no sync ML-KEM, eval `:84-86`), while `noise.ts` is pure and sync. So the
handshake must stop *calling* the KEM: its inputs/outputs are injected, and the async
call happens in `noise-channel.ts` between handshake steps (eval `:349-352`).

**Constraints.**
- **No wire change.** FIPS 203 is deterministic and implementation-independent → E2E stays
  v3; the pinned `packages/transport/test/vectors/noise-ikhfs-v3.json` must stay
  byte-identical; no `protocol.d/` note. If a wire change appears: STOP and report.
- **The phone keeps noble** until P2/P3/P4 (listed gap, D1; eval `:353-354`). Hermes has no
  WebCrypto (`kem.ts:3-5`), so the phone injects a noble-backed adapter through the same seam.
- **iOS minimum stays 18.0** (D3). Nothing under `apps/mobile` changes beyond passing the
  noble adapter. The mistaken executor's `apps/mobile` work (deploymentTarget 26.0,
  `modules/tentacle-pq`) is OUT of scope and WRONG per D3.
- **Step 1 is a STOP gate** (eval `:415`): BoringSSL constant-time evidence at Bun's pin.

**Repro** (2026-12-04, Bun 1.4.3 revision `c6da4a4d`): the computer path reaches noble, and
Bun's native KEM/DSA does what the seam needs.

```
$ rg -n "from \"./kem.ts\"|noble/post-quantum" packages/transport/src
packages/transport/src/noise-channel.ts:27:import { KEM_MESSAGE_BYTES, KEM_SEED_BYTES } from "./kem.ts";
packages/transport/src/kem.ts:7:import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
packages/transport/src/noise.ts:24:} from "./kem.ts";
```

`.tentacle/tmp/pq-native-computer/probe.ts` (planner's probe, imports `kem.ts` by relative path):

```ts
const s = crypto.subtle as any;
const A = { name: "ML-KEM-768" };
// 1. random keygen, non-extractable private key
const kp = await s.generateKey(A, false, ["encapsulateBits", "decapsulateBits"]);
const ek = new Uint8Array(await s.exportKey("raw-public", kp.publicKey));
// 2. noble encaps to Bun's ek, Bun decaps   3. Bun encaps to noble's ek, noble decaps
// 4. ek with coefficient 0 = 4095 (FIPS 203 §7.2)   5. ek one byte short
// 6. ML-DSA-65 generateKey, sign with context "x", verify with "x" and with ""
```
```
generateKey ek 1184 priv extractable false
noble->bun ss equal true
bun->noble ss equal true
bad ek refused: DataError Invalid keyData
short ek refused: DataError
mldsa sig 3309 verify ctx true verify other ctx false
bun 1.4.3 c6da4a4d3010e5553438c60f6bd76d981976867c
```

## Implementation

*— claude-opus-5-5, 2026-12-04*

### Load-bearing assumption

**Moving the three KEM calls out of `noise.ts`, with the same values injected in the same
order, leaves every byte of the handshake unchanged.** Proof from the code: the KEM results
enter the transcript only through `encryptAndHash(ek)` (`noise.ts:305`),
`decryptAndHash(ct)` + `mixKey(secret)` (`:326-331`) and `encryptAndHash(ct)` +
`mixKey(sharedSecret)` (`:426-427`); nothing else in `SymmetricState` depends on where the
values were computed. The decisive test is the pinned v3 transcript (`noise-ikhfs.test.ts:186-217`)
re-run through the seam with `kemKeygen(SEED)` / `kemEncapsulate(ek, MESSAGE)` supplying the
injected values: byte-identical m1, m2, handshake hash, transport messages — or STOP.

Second leg (native = noble, so the wire does not care who computed): Bun's `raw-seed`
import of `SEED` gives the same `ek` and Bun's `decapsulateBits(ct)` gives the same `ss`
(already shown by `packages/transport/test/kem-bun-crosscheck.test.ts:36-64` and the Repro
rows 2–3).

### Preconditions

- **One handshake for every channel**: only `noiseInitiator`
  (`packages/transport/src/noise-channel.ts:489`) and `noiseResponder` (`:531`) drive
  `IkHfs*`; their only callers are `secure-channel.ts:52` (phone, laptop `connect`, pairing
  via `pairing.ts:188`) and `device-accept.ts:186` (daemon). A required option on
  `NoiseChannelOptions` (`noise-channel.ts:86-96`) therefore makes the compiler list every
  call site (`apps/mobile/src/connection.ts:376`, `pairing.ts:188`, `connect-device.ts:147`,
  `device-accept.ts:186`, tests).
- **Randomness is already injected, never defaulted** (`noise-channel.ts:70-74,136-145`:
  "Required: there is no silent fallback"). The KEM backend follows the same rule.
- **Version byte read before any crypto** (`readVersioned`, `noise-channel.ts:505,546`) and
  **exact message lengths before any DH** (`noise.ts:36-43,313-318,370-375`): unchanged,
  message layout untouched.
- **Handshake errors fail closed**: a throw inside a step → `fail(asNoise(error), true)`
  (`noise-channel.ts:427-431`); responder re-checks `phase() !== "authorizing"` after its
  async verdict and builds nothing if closed meanwhile (`:575-576`); a frame in an
  unexpected phase throws "unexpected frame during the handshake" (`:618`).
- **Initiator start is synchronous today** (`writeMessage1` then `raw.send`,
  `noise-channel.ts:495-528`); the default `step` before `setStep` is a no-op (`:391`).
  With an async keygen this becomes a window (handled in Design).
- **`kem.ts` importers**: in `packages/` only `noise.ts:24` and `noise-channel.ts:27`
  (constants) plus tests; outside, `apps/mobile/src/kem-timing-expo.ts:6`. Nothing else
  imports `@noble/post-quantum` (Repro `rg`).
- **Bun facts** (Repro): `generateKey("ML-KEM-768", false, …)` gives a 1184-B `ek` and a
  non-extractable private key; interop with noble both ways; an `ek` failing the FIPS 203
  modulus check or of the wrong length is refused (`DataError`) at `importKey`; ML-DSA-65
  honours the FIPS 204 `context`.

### Design

**1. Step 1 — STOP gate (before any code).** Read BoringSSL at the commit Bun 1.4.3 pins
(`oven-sh/boringssl` `41bf9b59c2ebf277a7aa427e1ecad5cc80dd4d4f`, per Bun's
`scripts/build/deps/boringssl.ts:27` at tag `bun-v1.4.3`, revision `c6da4a4d` — re-confirm
both lines from the sources): `crypto/fipsmodule/mlkem/mlkem.cc.inc` (ML-KEM: keygen,
encaps, decaps — in decaps the re-encryption compare and the implicit-rejection select
must be constant-time, e.g. `CRYPTO_memcmp`/`constant_time_*`, with no secret-dependent
branch or early return; matrix sampling from the public seed may be variable-time) and
re-check `crypto/fipsmodule/mldsa/mldsa.cc.inc` (eval `:90-96`: only the FIPS-sanctioned
rejection loop declassified). Paste `file:line` excerpts into Execution. **STOP and report**
if either signs/decapsulates with a secret-dependent branch beyond FIPS-sanctioned
rejection, or if the pin cannot be confirmed.

**2. `noise.ts` stops calling the KEM (stays pure + sync).** It no longer imports `kem.ts`.
- `IkHfsInitiator`: constructor drops `kemSeed`. `writeMessage1(payload, ek)` (checks `ek`
  is 1184 B) → `readMessage2(message): Uint8Array` returns the decrypted `ct` (exact length,
  `mixHash(re)`, `mixKey(dh(e,re))`, `decryptAndHash(ct)`) → **new** `finishMessage2(ss)`
  (checks 32 B; `mixKey(ss)`, `mixKey(dh(s,re))`, returns the status payload) → `split()`.
  `advance` counts 0, 1, 2, then 3 for split.
- `IkHfsResponder`: constructor drops `kemMessage`. `readMessage1` unchanged; **new** getter
  `encapsulationKey` (like `remoteStatic`, throws before message 1) →
  `writeMessage2(payload, { ct, ss })` (checks 1088 / 32 B; `ct` into `encryptAndHash`, then
  `mixKey(ss)`, exactly the current order `:426-428`).
- A wrong length or out-of-order call → `NoiseError("handshake-failed", …)`, no key material
  in the message. The `kem()` wrapper (`noise.ts:249-256`) moves to `noise-channel.ts`.

**3. The seam: `packages/transport/src/pq-native.ts` (types + constants, no implementation,
no noble).** Holds the size constants now in `kem.ts:9-16` (`kem.ts` re-exports them, so its
public API is unchanged) and:
```ts
export type KemKeyHandle = { readonly __kemKey: unique symbol }; // opaque, never serialized
export interface PqKem {
  readonly backend: "bun-boringssl" | "noble";
  kemKeygen(): Promise<{ ek: Uint8Array; dk: KemKeyHandle }>;          // ephemeral, random
  kemEncaps(ek: Uint8Array): Promise<{ ct: Uint8Array; ss: Uint8Array }>;
  kemDecaps(dk: KemKeyHandle, ct: Uint8Array): Promise<Uint8Array>;
}
export interface PqSign {
  sigKeygen(): Promise<{ pk: Uint8Array; seed: Uint8Array }>;
  sigPublicKey(seed: Uint8Array): Promise<Uint8Array>;
  sigSign(seed: Uint8Array, msg: Uint8Array, ctx: Uint8Array): Promise<Uint8Array>;
  sigVerify(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array, ctx: Uint8Array): Promise<boolean>;
}
export type PqNative = PqKem & PqSign;
```
The eval's `backend` union (`:287`) adds `"cryptokit" | "aws-lc"` in P2/P3; `"noble"` is the
listed temporary member and leaves with P4.

**4. `packages/transport/src/pq-bun.ts` → `export const bunPq: PqNative`** (new subpath
`@tentacle/transport/pq-bun`; computer only — it needs `crypto.subtle`). Reuse the
mistaken executor's file (`.tentacle/worktrees/pq-auth/packages/transport/src/pq-bun.ts`)
**after review**, reshaped to the interface:
- `kemKeygen` = `generateKey(…, extractable false)`; `dk` = the non-extractable private
  `CryptoKey` (the secret never becomes JS bytes) — not the executor's seed-import route.
- `kemEncaps`: `importKey("raw-public")` then `encapsulateBits`; a refused `ek` → a typed
  `PqError("ek failed the FIPS 203 encapsulation-key check")`.
- `sigVerify`: wrong lengths or an unimportable key answer `false` (the executor's comment
  claims "never throws" but its `check` throws — fix the contradiction: verify never throws).
- Lengths checked before every native call; outputs length-checked after; messages name the
  field, never key material. No `as any` without a narrow typed local interface for the
  non-DOM members (`getPublicKey`, `encapsulateBits`, `decapsulateBits`, `context`).

**5. `kem.ts` keeps noble, for the phone only**: add `nobleKem(random: Random): PqKem` (draws
the 64-B seed / 32-B message from the injected `random`; `dk` wraps the secret key bytes).
`kem.ts` becomes the ONLY noble-PQ module, reached only through the `./kem` subpath.

**6. `noise-channel.ts`**: `NoiseChannelOptions.kem: PqKem` — **required**, no default
(like `random`). No `kem.ts` import.
- *Initiator*: `start` sets a step that throws "unexpected frame during the handshake"
  while keygen is pending (closes today's no-op window `:391`), awaits `kemKeygen()`,
  re-checks the phase (closed/timed out meanwhile → send nothing), `writeMessage1(EMPTY,
  ek)`, sends. On message 2: `readMessage2` (sync) → `ct`; mark busy (a second frame →
  handshake-failed); `await kemDecaps(dk, ct)`; re-check phase; `finishMessage2(ss)`; the
  rest as today (`:506-526`). A keygen rejection before anything was sent → `fail(…, false)`
  (the existing "before anything was sent" rule, `:481-484`); a later rejection →
  `fail(…, true)`.
- *Responder*: unchanged until the verdict; inside the verdict's `then`, for allow AND deny,
  `await kem.kemEncaps(hs.encapsulationKey)`, re-check `phase() === "authorizing"`, then
  `writeMessage2(status, { ct, ss })` as today (`:577-600`). Order kept: authorize first,
  encapsulate second (today encaps runs inside `writeMessage2`, after the verdict). Frames
  meanwhile already throw (`:618`) → fail closed.
- Every KEM rejection maps to `NoiseError("handshake-failed", "ml-kem <op> failed…")`; a
  `KemError`/`PqError` message is kept (it carries no key material). Async rejections are
  caught (no unhandled rejection) and routed through `fail`.
- The `dk` reference is dropped after decaps, as `noise.ts:330` does today.

**7. Wiring.** `device-accept.ts:186` and `connect-device.ts:147` pass `kem: bunPq`;
`client/src/pairing.ts` `PairDeviceOptions` gains `kem: PqKem` (passed through at `:188`) and
the laptop's `pairDevice` call passes `bunPq`; `apps/mobile/src/connection.ts:376` and the
app's `pairDevice` call pass `nobleKem(random)` (the gap). `@tentacle/client` itself imports
neither backend.

#### Orchestrator decisions

*(owner delegated the details; recommended option taken. None weakens an AGENTS §7 trust
rule: the wire, the pinning, authorization and the broker are untouched.)*

- **O1 — KEM keygen/encaps are random inside the backend** (no seeded native op), as the
  eval specifies (`:124-125,288`). Determinism for tests comes from the noble adapter with a
  fixed `random`, or from injected values at the `IkHfs*` level. *Rejected:* seed-import
  keygen on Bun (keeps the secret as JS bytes; aws-lc seeded ops are experimental).
- **O2 — `kem` is a required option, no default backend** (mirrors `random`). *Rejected:* a
  default `bunPq` in `noise-channel.ts` — it would pull `crypto.subtle` code into Hermes and
  hide which backend a caller runs.
- **O3 — `PqSign` is seed-based in P1** (what Bun and the ACVP tests need). The eval's
  `SigKeyStore`/`SigKeyRef` handle shape (`:291-292`) is needed only for Secure Enclave keys
  (P2) and the identity stores (P5); it is introduced there (pre-public, internal type).
  ML-DSA has no runtime caller in P1.
- **O4 — Noble removal on the computer is proved by a guard test, not by deleting the
  dependency** (the phone still needs it; deletion is P4).
- **O5 — Reuse the executor's `pq-bun.ts`, ACVP test and vectors only after checking**:
  vector provenance (pinned NIST ACVP-Server commit + SHA-256 in
  `test/vectors/README.md`, re-fetched and compared), the fixes in Design §4. Nothing from
  its `apps/mobile` changes.
- **O6 — Changelog fragment `security`** (the eval said none, `:415`): `README.md:88-91`
  tells users ML-KEM comes from noble on every end; after P1 that is false for the computer,
  and the backend that guards their channel is a security property. Bullet:
  `- **Native ML-KEM on the computer.** The daemon and \`tentacle connect\` now run the
  channel's ML-KEM-768 on Bun's built-in BoringSSL instead of \`@noble/post-quantum\`; the
  phone keeps noble until the app's native backends ship. Nothing to re-pair.` — and
  README `:88-91` updated to match.

### Files

In dependency order (no protocol change):
1. `packages/transport/src/pq-native.ts` — **new**: interfaces + size constants.
2. `packages/transport/src/kem.ts` — constants re-exported from `pq-native.ts`; add `nobleKem`.
3. `packages/transport/src/pq-bun.ts` — **new**: `bunPq`.
4. `packages/transport/src/noise.ts` — KEM I/O seam (§2); drop the `kem.ts` import.
5. `packages/transport/src/noise-channel.ts` — `kem` option, async steps (§6); drop the `kem.ts` import.
6. `packages/transport/package.json` — export `./pq-bun` (and `./pq-native` if a consumer needs the types outside `index.ts`).
7. `packages/daemon/src/device-accept.ts:186` — `kem: bunPq`.
8. `packages/client/src/pairing.ts` — `kem` in `PairDeviceOptions`, passed at `:188`.
9. `packages/cli/src/connect-device.ts` — `kem: bunPq` at `:147` and in its `pairDevice` call.
10. `apps/mobile/src/connection.ts:376` + the app's `pairDevice` call (`apps/mobile/src/pairing-flow.ts`) — `kem: nobleKem(random)`.
11. Tests (below); `packages/transport/test/vectors/` (+ README provenance).
12. `README.md:88-91`; `changelog.d/pq-native-computer.security.md`.

Not touched: `PROTOCOL_VERSION`, `protocol.d/`, `noise-ikhfs-v3.json`, `apps/mobile/app.json`,
any podspec, `@noble/post-quantum` in `package.json`/`bun.lock`.

### Failure modes

| Failure | Convergence |
|---|---|
| Native KEM op rejects (bad `ek` from a peer, Bun error) | `handshake-failed`, reported once via `onViolation`, raw closed; nothing sent after it. Same outcome as today's `KemError` path (`noise.ts:253`). |
| Initiator keygen rejects before message 1 | `fail(…, false)`: loud, nothing sent, no weaker key (existing rule `:481-484`). |
| Frame arrives while a KEM op is pending | `handshake-failed` (fail closed), never queued or dropped silently. |
| Close / timeout while a KEM op is pending | `fail` already settled; on resolve the phase re-check sends nothing and builds no `Secured`. |
| Peer sends a non-reduced or wrong-length `ek` | Bun `importKey` refuses (Repro row 4–5) → `handshake-failed`, as noble did (`kem.test.ts:131-145`). |
| Wrong `ct`/`ss` length injected at `IkHfs*` | `NoiseError("handshake-failed")` before any `mixKey`. |
| Wrong `ct` (well-formed) from the peer | Implicit rejection → unrelated `ss` → message 2 status AEAD fails → `handshake-failed` (unchanged). |
| Mixed peers (daemon on Bun, phone on noble) | Same FIPS 203 bytes on the wire → interoperate (cross-check + pinned transcript); E2E stays v3, so no version skew exists. |
| A caller forgets `kem` | Type error at compile time; at runtime (untyped JS) → `handshake-failed` "no KEM backend" before anything is sent, like `draw` (`:136-139`). |
| `pq-bun` imported on Hermes | Never: only computer packages import it (guard test). |
| Step 1 finds a secret-dependent branch | STOP before code; report to owner. |

### Tests

Red before green (AGENTS §9); record each red run and each mutation in Execution.
- **Pinned transcript through the seam** (`noise-ikhfs.test.ts`): m1/m2/hash/transport
  byte-identical to the unchanged `noise-ikhfs-v3.json`, with `kemKeygen(SEED)` /
  `kemEncapsulate(ek, MESSAGE)` injected; plus the Bun leg (Bun `raw-seed` of `SEED` → same
  `ek`; Bun decaps of the transcript's `ct` → same `ss`). **Mutation:** skip `mixKey(ss)` in
  `finishMessage2` → red.
- **Existing `noise-ikhfs.test.ts` suites** (reference interop both ways, KEM load-bearing,
  exact lengths, tamper) ported to the seam; add: `finishMessage2` before `readMessage2`,
  wrong `ct`/`ss`/`ek` lengths → `handshake-failed`.
- **Channel uses the injected backend** (`noise-channel.test.ts`): a spy `PqKem` counts
  keygen/decaps (initiator) and encaps (responder). Red on old code at the assertion (the
  option is ignored → 0 calls). Full channel handshake with `bunPq` on both ends, and
  `bunPq` ↔ `nobleKem` both ways (mixed fleet).
- **Async failure modes** (deferred fake `PqKem`, resolved by hand): frame during pending
  keygen/decaps/encaps → `handshake-failed`; close during pending op → rejects `closed`,
  then resolving sends nothing (assert the fake carrier saw no further frame); keygen
  rejection → rejects, nothing sent, `onViolation` not called; encaps rejection on the
  responder → `handshake-failed`, reported. Use `until`/`untilAsync`, no sleeps.
- **`pq-bun` ACVP** (`pq-bun-acvp.test.ts`): ML-KEM-768 keyGen (existing
  `mlkem768-acvp.json`, via `raw-seed` + `getPublicKey`), ML-DSA-65 keyGen + sigVer
  (external/pure group, eval `:481-483`) vs `bunPq`; sign/verify round trip with a context,
  other context → `false`; malformed inputs → `false` / typed `PqError`; non-reduced `ek`
  refused. **Mutations:** drop `context` in `sigSign` → red; `kemDecaps` returning the
  ciphertext head → red. STOP if the NIST vectors cannot be fetched.
- **Cross-check fixtures** (`vectors/pq-crosscheck-v1.json`, Bun-exported): KEM rows
  (`ek`, `ct`, `ss`), one implicit-rejection row, one ML-DSA (`pk`, `msg`, `ctx`, `sig`);
  verified here by noble (independent), consumed by P2/P3/P4.
- **Guard: noble is off the computer path** (new test, e.g.
  `packages/transport/test/pq-noble-guard.test.ts`): no file under `packages/*/src` or
  `apps/{relay,apps-host}/src` imports `@noble/post-quantum` except `kem.ts`, and none
  imports `kem.ts` / `@tentacle/transport/kem`; no `apps/mobile/src` file imports
  `pq-bun`. Red on old code (`noise.ts:24`, `noise-channel.ts:27`). Mutation: re-add the
  import in `noise.ts` → red.
- **Gate**: `bun run check` green against the §6 baseline (5 opt-in skips only). One-off,
  recorded in Execution: `bun build packages/cli/src/main.ts --target bun` output contains no
  `@noble/post-quantum`.

## Execution

*— The first execution pass (deepseek, `7b18cef3` + `217979de`) recorded nothing here.*

### Fix round 1

*— claude-sonnet-5-5, 2026-12-04*

No production source changed; tests, vector notes, README, changelog and this section only.

**F1 (gate red).** `pq-noble-guard.test.ts` now pins the phone's three `./kem`
importers (`connection.ts`, `kem-timing-expo.ts`, `pairing-flow.ts`). Before:
`4 pass 1 fail` (`+ apps/mobile/src/connection.ts`, `+ …/pairing-flow.ts`); after: green.

**F2 (Step 1 STOP gate): PASSES — but recorded after the code, not before it.**
Network downloads were refused in this round, so the evidence uses the copies the
earlier runs saved under `.tentacle/tmp/`, checked by git blob id against the saved
tree listings at the two commits (listings not re-fetched):

| File | Blob id = listing's |
|---|---|
| Bun `scripts/build/deps/boringssl.ts` (tree `c6da4a4d…`) | `9db3b212…` |
| BoringSSL `crypto/fipsmodule/mlkem/mlkem.cc.inc` (tree `41bf9b59…`) | `f0ef6339…` |
| BoringSSL `crypto/fipsmodule/mldsa/mldsa.cc.inc` (tree `41bf9b59…`) | `5b332404…` |

Pin: `boringssl.ts:27` `const BORINGSSL_COMMIT = "41bf9b59c2ebf277a7aa427e1ecad5cc80dd4d4f";`.

ML-KEM decaps, `mlkem.cc.inc:1155-1174` (no branch, no early return):
```cpp
  decrypt_cpa(decrypted, priv, ciphertext);
  ...
  encrypt_cpa(expected_ciphertext, &priv->pub, decrypted,
              key_and_randomness + 32);
  uint8_t failure_key[32];
  kdf(failure_key, priv->fo_failure_secret, ciphertext, ciphertext_len);
  uint8_t mask = constant_time_eq_int_8(
      CRYPTO_memcmp(ciphertext, expected_ciphertext, ciphertext_len), 0);
  for (int i = 0; i < MLKEM_SHARED_SECRET_BYTES; i++) {
    out_shared_secret[i] =
        constant_time_select_8(mask, key_and_randomness[i], failure_key[i]);
  }
```
`decrypt_cpa` (`:1023-1041`) is straight-line; `reduce_once` (`:210-223`) is a mask
select; `compress` (`:948-961`) is Barrett reduction with `constant_time_lt_w`.
`CONSTTIME_DECLASSIFY` covers public values only: `rho` (`:1076`), `t` (`:1088`),
the output ciphertext (`:1318`).

ML-DSA signing, `mldsa.cc.inc:1908-1987`: the only `continue`s are the two FIPS 204
rejection checks, each on a declassified combined bit:
```cpp
    if (constant_time_declassify_w(
            constant_time_ge_w(z_max, gamma1<K>() - beta<K>()) |
            constant_time_ge_w(r0_max, gamma2<K>() - beta<K>()))) {  // :1955-1957
      continue;
    ...
    if (constant_time_declassify_w(constant_time_ge_w(ct0_max, gamma2<K>()) |
                                   constant_time_lt_w(omega<K>(), h_ones))) {  // :1974-1975
      continue;
    ...
    // Although computed with the private key, the signature is public.
    CONSTTIME_DECLASSIFY(values->sign.c_tilde, sizeof(values->sign.c_tilde));  // :1985
```
One more declassification the eval did not name: `SampleInBall` (`:1308-1342`,
called at `:1929`) declassifies the SHAKE output of the challenge seed (`:1325,1334`);
its rejection loop and memory pattern leak the challenge before a rejected attempt is
dropped. Upstream's comment (`:1321-1324`) argues it safe; it is the sampling FIPS 204
Algorithm 29 prescribes and reads no long-term key. Judged inside the gate's criterion.

**F3 (O6).** Added `changelog.d/pq-native-computer.security.md`; README paragraph now
says the computer uses Bun's BoringSSL and only the phone uses noble.

**F4 (untested failure modes).** `noise-channel.test.ts`: close and timeout while
encaps is pending (allow and deny), a frame while encaps is pending, close and timeout
while decaps is pending; each resolves the held op afterwards and asserts nothing more
was sent. 82 tests in the file, green.

**F5 (O5).** `test/vectors/README.md` documents `mldsa65-acvp.json` (commit, SHA-256
and size of the four ACVP files) and `pq-crosscheck-v1.json` (how each row was made).
Checked: all 25 keyGen rows (75 fields) and 15 external/pure sigVer rows (90 fields)
equal the saved upstream files, 0 differences; the two earlier runs' downloads have
identical SHA-256. Not re-fetched in this round (no network).

**Mutations** (`.tentacle/tmp/pq-native-computer/mutate.ts`, file restored after each):
```
M1 responder re-check after encaps removed [noise-channel.ts:665] → 77 pass, 5 fail
M2 initiator re-check after decaps removed [noise-channel.ts:525] → 79 pass, 3 fail
M3 initiator re-check after keygen removed [noise-channel.ts:565] → 80 pass, 2 fail
M4 noble import re-added in noise.ts → 4 pass, 1 fail (only kem.ts imports it)
M5 context dropped in sigSign → 14 pass, 1 fail (sign/verify binds the context)
M6 kemDecaps returns the ciphertext head → 14 pass, 1 fail (round trip)
```

**Checks.** Five transport test files + `scripts/test`: 480 pass, 0 fail; Biome clean
on the changed test files. Simulator, `--only 02-session-list,12-pair-declined` (real
pairing and connect, app on noble ↔ computer on Bun):
```
02-session-list   PASS    51       1
12-pair-declined  PASS    46       1
GATE PASS — 2 passed, 0 failed, 0 known-bug, 0 quarantined (of 2; 97 s)
```
The full e2e suite was not run. The one-off `bun build` bundle grep (Tests, Gate) was
not run (command refused); the source guard covers the imports. To verify:
`bun build packages/cli/src/main.ts --target bun --outfile <scratch file>`, then search
the output for `@noble/post-quantum`.

## Review

*— (empty; mandatory fresh-context Opus review — load-bearing)*

### Review round 1 — REQUEST-CHANGES

*— claude-opus-5-5, 2026-12-04* (same model as the planner, fresh context: shared blind spots possible; executor was deepseek)

**Verdict: REQUEST-CHANGES.** The seam itself is sound (wire unchanged: `noise-ikhfs-v3.json` untouched, pinned transcript green; no `protocol.d/`); the branch is not done.

Findings:
1. **HIGH — gate red.** `packages/transport/test/pq-noble-guard.test.ts:76` fails at HEAD: it pins the phone's `@tentacle/transport/kem` importers to `kem-timing-expo.ts` only, but this branch adds `apps/mobile/src/connection.ts:381` and `pairing-flow.ts:610`. `bun run test`: 24585 pass · 16 skip · **1 fail**. Fix the expected list.
2. **HIGH — Step 1 STOP gate has no evidence.** Design §1 requires the BoringSSL pin (`41bf9b59…`) re-confirmed and constant-time `file:line` excerpts of ML-KEM decaps / ML-DSA pasted in Execution BEFORE code. Execution is empty; nothing shows the gate ran.
3. **MEDIUM — O6 not delivered.** No `changelog.d/pq-native-computer.security.md` (the dir does not exist on the branch), and `README.md:88` still says ML-KEM comes from noble on every end — false for the computer after this branch.
4. **MEDIUM — planned failure mode untested (mutation survives).** Removing the responder's post-encaps phase re-check (`noise-channel.ts:665`) leaves `noise-channel.test.ts` 75/75 green: no test for close/timeout while `kemEncaps` (or `kemDecaps`) is pending, which the Tests section requires ("close during pending op → rejects `closed`, then resolving sends nothing").
5. **MEDIUM — O5 provenance incomplete.** `test/vectors/README.md` documents neither `mldsa65-acvp.json` (source commit only in-file, no SHA-256 of the fetched ACVP files) nor `pq-crosscheck-v1.json`.

Mutations: skip `mixKey(ss)` in `finishMessage2` → 39 fail (good). Drop the initiator `busy` guard (`noise-channel.ts:593`) → survives, but benign: `IkHfsInitiator.advance` already refuses a second message 2 (defence in depth, not a finding). Drop the responder re-check → survives (finding 4). Tree byte-identical after each (`git status` empty).

Attacks tried: wire drift (none: v3 vectors unchanged, transcript test green); runtime missing `kem` (TypeError caught inside the async try → `handshake-failed`, nothing sent — holds); frame during pending keygen/decaps (fails closed — holds); unhandled rejections (all awaits wrapped — holds); privacy grep of the diff (only `127.0.0.1:1` test addresses — clean).

Gate: lint clean, typecheck clean; touched files 543 pass / 1 fail (finding 1). Mobile e2e simulator gate not run (verdict already RC; run it on the fix round since `apps/mobile/src` changed).

Executor behaviour: core code careful and faithful to the plan; it skipped the mandatory Step 1 record, the Execution section and O5/O6, and committed a red gate after a commit titled "script gate failures".

### Round 2

*— claude-opus-5-5, 2026-12-04* (fresh context; reviewing fix commit `87b4186e`, executor claude-sonnet-5-5)

**Verdict: APPROVE.** All five round-1 findings are fixed. The fix commit touches only tests, docs, README and the changelog; no production source changed.

- F1 fixed: the guard test now pins three phone importers. Mutation (drop `pairing-flow.ts` from the expected list) → 4 pass / 1 fail; reverted.
- F2 fixed, late: the Step 1 evidence (pin `41bf9b59…`, ML-KEM decaps uses `CRYPTO_memcmp` + `constant_time_select_8`, ML-DSA's only `continue`s are the FIPS 204 rejection checks) is pasted and checked by git blob id. It was recorded AFTER the code, and the doc says so. The extra `SampleInBall` declassification is FIPS 204 Algorithm 29 and reads no long-term key, so I accept it.
- F3 fixed: the changelog fragment is present and `README.md:88-92` now says the computer uses Bun's BoringSSL and the phone uses noble.
- F4 fixed: my own mutations now fail the new tests. Responder re-check after encaps removed (`noise-channel.ts:665`) → 77 pass / 5 fail. Initiator re-check after decaps removed → 79 pass / 3 fail.
- F5 fixed: `vectors/README.md` documents `mldsa65-acvp.json` (commit + four SHA-256) and says plainly that `pq-crosscheck-v1.json` is self-generated.

Gate: `bun run test` 24593 pass · 16 skip · 0 fail (same skip count as round 1); lint clean; typecheck clean. Tree byte-identical after each mutation. The executor's simulator run (`02-session-list`, `12-pair-declined`: GATE PASS) covers phone on noble ↔ computer on Bun; I did not re-run it.
Still unverified: the one-off `bun build` bundle grep for `@noble/post-quantum`; the command was refused here too. The source guard test covers the imports.
