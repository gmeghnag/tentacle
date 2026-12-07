# feat/pq-identity — Hybrid X25519 + ML-DSA-65 authentication (E2E v4, QR v3, SAS v2)

> **Status:** implementation — **APPROVED** (owner delegated the details; no choice below weakens an AGENTS §7 trust rule)
> **Branch:** `feat/pq-identity`
> **Type:** feat · **Size:** L (executed in two stages, P5a then P5b, on this ONE branch, merged together) · **Blast:** load-bearing · **Suited:** strong model executes; mandatory fresh-context review red-teaming §7 (identity with the user, single broker, pod not trusted)
> **Changelog:** `changelog.d/pq-identity.security.md` — "Devices and computers now authenticate with hybrid X25519 + ML-DSA-65; every device must be paired again." (eval `docs/eval/pq-auth.md:419`)

Slice **P5** of `docs/eval/pq-auth.md` (design B, `:213-239`; P5 design `:358-400`; key storage
`:323-337`; context strings `:339-345`; failure modes `:448-474`; tests `:492-497`; P5 row `:419`).
P1–P3 and P6 are merged (`docs/feat/pq-native-computer.md`, `pq-ios-cryptokit.md`,
`pq-ios-awslc.md`, `apps-pq-publisher.md`).

## Context

*— claude-opus-5-5, 2026-12-05*

**Why.** Owner 2026-12-04: «voglio comunque essere preparato e non mi importa di dover riabbinare
i devices» (eval `:20`). The channel's KEY EXCHANGE is already hybrid (E2E v3,
`packages/transport/src/noise.ts:23`), so recorded traffic stays private. Its AUTHENTICATION is
still X25519 static DH only (`noise.ts:281-291`: message 1's payload is empty; `:29-30`: message 2
carries one status byte). A live CRQC could impersonate either end, and the push PSK travelled
over a channel with classical authentication (eval `:65-69`). P5 makes every device↔computer
handshake require BOTH an X25519 static secret AND an ML-DSA-65 signature. Every device re-pairs
once (D4, eval `:46`).

**Owner decisions for this slice.**
- 05/12 «andiamo con p6, p4 e p5»; 05/12 «possiamo fare p5 prima di p4?» → **yes**, under the
  eval's Order clause (`:422-426`): Android is not a shipping target, so **P5 ships before P4**.
- **Drift from the eval, recorded:** Android builds have no native signer (P4 not built), so
  they **refuse pairing and connect explicitly** ("Pairing isn't supported on Android yet"),
  never silently and never with a v3 fallback. `@noble/post-quantum` stays only where it is
  imported today (`packages/transport/src/kem.ts`, `apps/mobile/src/pq-select.ts:17`,
  `apps/mobile/src/kem-timing-expo.ts`; guard `packages/transport/test/pq-noble-guard.test.ts`);
  its removal stays at P4's end, unchanged.
- **ML-DSA ctx rule (P3 O1, `docs/feat/pq-ios-awslc.md:207-210`):** FIPS 204 `ctx` on every
  backend — `"tentacle-e2e/4 initiator"` / `"tentacle-e2e/4 responder"`. aws-lc supports it
  (`pq-ios-awslc.md:365`).

**Constraints.** Pre-public, no compat shims (§7 protocol). No classical fallback anywhere. Every
device must re-pair and both the CLI and the app must SAY so — never a silent failure.

**Repro** (capability missing; `.tentacle/tmp/pq-identity/repro.ts`, run 2026-12-05 on this
branch = `main` at `654e42cf`):

```ts
import { E2E_CHANNEL_VERSION } from "../../worktrees/pq-identity/packages/transport/src/noise-channel.ts";
import { IKHFS_MESSAGE_1_BYTES, IKHFS_MESSAGE_2_BYTES } from "../../worktrees/pq-identity/packages/transport/src/noise.ts";
import { PAIRING_PAYLOAD_VERSION } from "../../worktrees/pq-identity/packages/protocol/src/pairing.ts";
import { PAIRING_SAS_PREFIX } from "../../worktrees/pq-identity/packages/transport/src/pairing-sas.ts";
import { DEVICE_STORE_VERSION, REGISTRY_VERSION } from "../../worktrees/pq-identity/packages/daemon/src/device-store.ts";
console.log({ E2E_CHANNEL_VERSION, IKHFS_MESSAGE_1_BYTES, IKHFS_MESSAGE_2_BYTES,
  PAIRING_PAYLOAD_VERSION, PAIRING_SAS_PREFIX, REGISTRY_VERSION, DEVICE_STORE_VERSION });
```
```
{ E2E_CHANNEL_VERSION: 3, IKHFS_MESSAGE_1_BYTES: 1296, IKHFS_MESSAGE_2_BYTES: 1153,
  PAIRING_PAYLOAD_VERSION: 2, PAIRING_SAS_PREFIX: "tentacle-pair-sas/1",
  REGISTRY_VERSION: 2, DEVICE_STORE_VERSION: 1 }
```
After this task: `4, 6557, 6414, 3, "tentacle-pair-sas/2", 3`, and the computer has an ML-DSA seed.

## Implementation

*— claude-opus-5-5, 2026-12-05*

### Load-bearing assumption

**The handshake hash `h` can be exposed at the two points where each side's signature must be
made and checked, and both handshake ends are the ONLY places a device channel is built — so
signing `h` inside the encrypted payloads authenticates every channel (pairing, phone, `connect`)
with no second code path.**

- `noise.ts` is pure and sync, every key injected (`noise.ts:1-12`); the payload of message 1 is
  `encryptAndHash(payload)` right after `ss` (`:288-291`), and message 2's after `ekem1`, `ss`
  (the KEM secret) and `se` (`:426-429`). The symmetric state's `h` is readable
  (`handshakeHash`, `:196`). So "h right before the payload's EncryptAndHash" exists on both
  sides; it only needs a split step (begin → h, finish(payload)), exactly as P1 split the KEM
  (`:294-327`).
- The only builders: `noiseInitiator` (`noise-channel.ts:496`, reached through
  `secureChannelFactory`, `packages/client/src/secure-channel.ts:47-58`) and `noiseResponder`
  (`noise-channel.ts:592`, called only by `packages/daemon/src/device-accept.ts:187`). Pairing
  (`packages/client/src/pairing.ts:196-201`), the phone (`apps/mobile/src/connection.ts:385-387`)
  and `connect` (`packages/cli/src/connect-device.ts:147-154`, `:464`) all go through
  `secureChannelFactory` / `pairDevice`.
- The async signing/verifying fits the existing async steps: the initiator already awaits
  `kemKeygen` before writing message 1 (`noise-channel.ts:557-585`) and `kemDecaps` before
  finishing message 2 (`:516-551`); the responder awaits `authorize` then `kemEncaps` before
  writing message 2 (`:638-687`).

### Preconditions

- **Version byte before any crypto.** `readVersioned(frame, E2E_CHANNEL_VERSION)`
  (`noise-channel.ts:578,609`); the responder answers a binary flight of another version with its
  own version byte and refuses (`:610-621`); `NoiseError.remoteVersion` reaches the app
  (`secure-channel.ts:40`), which maps it to "update the app / update the computer"
  (`apps/mobile/src/link-diagnosis.ts:155-157`). The prologue binds the version
  (`noise-channel.ts:55-57`). So v3↔v4 is a clean `version-mismatch`, no fallback.
- **Exact message lengths before any DH** (`noise.ts:36-40`, `:297-302`, `:378-383`).
- **`authorize` is side-effect free** (`device-authority.ts:7-13`, `:188-194`); success effects
  (adoption, `seen/`, `PairHandler`) run on the resolve (`device-accept.ts:198-264`).
- **The registered key comes from the channel, never from params** (`device-store.ts:1200-1205`,
  `pairing-handler.ts:63-64,156,188`; `device/pair` params carry no key,
  `packages/protocol/src/device.ts:37-47`).
- **SAS grinding resistance = commit order** (`pairing-sas.ts:8-18`): adding fingerprints to the
  input keeps it.
- **The QR is not a wire schema** (`packages/protocol/src/pairing.ts:19-23`); the E2E channel has
  its own version, not `PROTOCOL_VERSION` (`noise-channel.ts:55`).
- **Stores refuse unknown versions and never write them** (`device-store.ts:13-16`, `:308-309`,
  `:486-487`); a readable-older pattern exists (`READABLE_REGISTRY_VERSIONS`, `:75`); the phone
  store refuses an unknown `v` and never repairs it (`apps/mobile/src/computer-store.ts:144-154`,
  `:164`, `:223`); the `connect` record likewise (`packages/cli/src/connect-store.ts:39,52,143`).
- **Identity creation race** = tmp + exclusive `link`, loser reads the winner (`device-store.ts:336-388`);
  a daemon never invents an identity (`:286-288`).
- **The registry lock does NOT wait** (`device-store.ts:563-569`) — so a daemon must not need it
  to start (decision O3).
- **The phone generates a fresh X25519 key per pairing** (`apps/mobile/src/pairing-flow.ts:547-552`);
  the computer id is `deviceIdOf(computer X25519)` (`device-store.ts:130`, `device.ts:22-27`) —
  unchanged by P5 (O3), so a re-pair overwrites the SAME phone record.
- **Phone signing surface exists, unused on the wire** (P2/P3): `PhoneSigner.generate(preferSecureEnclave)`
  / `sign(key, msg, ctx)` / `verify` (`apps/mobile/src/pq-cryptokit.ts:75-95`, `:210-253`),
  `keyStore: "secure-enclave" | "software"` (`:68`), backends `cryptokit | aws-lc` (`:32`); the
  native module exports `sigGenerate/sigSign/sigVerify` (`modules/tentacle-pq/ios/TentaclePqModule.swift:131-168`).
  Computer: `PqSign` seed-based `sigKeygen/sigPublicKey/sigSign/sigVerify`
  (`packages/transport/src/pq-native.ts:61-72`), sizes `:23-28`.
- **Size limits along the path fit 6558 B:** Noise 65 535 (`noise.ts:28`, `noise-frame.ts:150`),
  relay frame 96 KiB and pre-accept 64 KiB (`packages/protocol/src/relay.ts:101-105`),
  `/e2e` frames 8 MiB (`device-accept.ts:41`).
- **§7 trust rules this leans on.** Identity with the user: the computer's ML-DSA seed sits next to
  its X25519 key on the computer; the laptop `connect` key in the laptop's Keychain/0600 file
  (`packages/cli/src/connect-keys.ts:1-14,164-185`); the phone's in its Keychain record
  (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`, `computer-store.ts:13,200`). No key moves to a pod; no
  pod→laptop capability is added; `PermissionBroker` is not touched. Device channels exist only on
  the host daemon (`acceptDevice` callers: `ws-server.ts`, `relay-link.ts`, `pairing-responder.ts`).

### Design

#### Orchestrator decisions

- **O1 — Wire (design B, eval `:358-374`).** `E2E_CHANNEL_VERSION = 4`, prologue
  `"tentacle-e2e/4"`, `PROTOCOL_NAME` unchanged (signatures are payload, not Noise tokens).
  Message 1 payload = `pkD (1952) ‖ Sign(skD, h1, "tentacle-e2e/4 initiator") (3309)`; message 2
  payload = `status (1) ‖ pkC ‖ Sign(skC, h2, "tentacle-e2e/4 responder")`. `h1`/`h2` = the
  transcript hash right before the payload's EncryptAndHash. Lengths fixed: **6557 / 6414**
  (+1 version byte on the wire). One length per message.
- **O2 — Order of checks, both ends.** Fingerprint FIRST (`fp(pk) = SHA-256("tentacle-pq-id/1" ‖ pk)`
  against the stored/pinned 32 B), THEN the signature; the key always from the payload.
  - Initiator: on ANY status (allow or deny), `fp(pkC) == remotePqId` and the signature must
    verify, else `handshake-failed` — a forged deny is never shown as "denied".
  - Responder: `readMessage1` → `fp(pkD)` (a hash, no verify) → `authorize({ remoteStatic,
    remotePqId })` → on allow ONLY, verify the signature (bad → `handshake-failed`, no message 2,
    nothing registered); on deny, no verify (nothing to protect), message 2 is a SIGNED deny. CPU
    cost of a stranger stays behind `handshake-limit.ts` and `authorize` (eval `:457`).
- **O3 — The computer's ML-DSA seed lives in a NEW file `identity-pq.json`** (its own `v: 1`,
  0600, created with the same tmp + exclusive-`link` pattern as `identity.json`,
  `device-store.ts:336-388`), not in an in-place `identity.json` v2 upgrade (the eval's wording,
  `:327`). **Drift, recorded:** an in-place upgrade needs the registry lock, which does not wait
  (`:563-569`), so a daemon starting while `pair` holds it would fail; the exclusive-create
  pattern is race-free with no lock, leaves the X25519 key and the computer id unchanged, and two
  creators converge on one seed. `readIdentity` returns the X25519 key + the seed and refuses
  (fail closed, every device denied, one log line naming `tentacle pair`) if `identity-pq.json`
  is absent or unreadable; only `tentacle pair` (and `devices reset`, which replaces BOTH files)
  creates it — a daemon never invents it (`:286-288` rule). The authority's change detection also
  stats `identity-pq.json`. `pk` is derived with `bunPq.sigPublicKey(seed)` once per loaded seed
  (memoized promise), never stored, so no stored-pk/seed mismatch class exists.
- **O4 — QR v3 uses `q=` for the computer fingerprint, not `p=`.** **Drift, recorded:** `p=` is
  already the project label (`pairing.ts:156-160,184,225`). `tentacle://pair?v=3&k=…&q=<43-ch
  b64url fp(pkC)>&n=&c=&a=…[&p=…]`, `PAIRING_PAYLOAD_VERSION = 3`, `q` required; `v=2` refused
  with the existing `version` reason (`pairing.ts:179,199`; app copy `pairing-flow.ts:154`). QR
  size is measured by a test (the eval measured +46 chars → 59×59 at ECC L, `:200-205`).
- **O5 — SAS v2** = `uint32(SHA-256("tentacle-pair-sas/2" ‖ Cx ‖ fp(pkC) ‖ Dx ‖ fp(pkD))[0..4]) mod 10^6`,
  `pairingSas(computerPub, computerPqId, devicePub, devicePqId)`. Each end uses only what its own
  handshake authenticated (`SecureChannel.remoteStatic` / new `remotePqId`; the phone: the QR's
  `q` it pinned and its own key).
- **O6 — Registry v3:** `PairedDevice.pqId` (32 B, b64url 43 ch), required in a v3 entry;
  `READABLE_REGISTRY_VERSIONS = {1, 2, 3}`, writes v3. A v1/v2 entry is read with no `pqId` =
  **"re-pair needed"**: `authorize` denies it with one audit line `device-needs-repair <id8>`;
  an entry whose `pqId` ≠ the handshake's is denied (`device-pq-mismatch <id8>`). The pairing
  claim file gains `pqId`. On a successful `pair`, entries WITHOUT `pqId` of the same project and
  the same name are dropped in the same locked write (audited): they are already denied, so a
  spoofed name can only remove a dead entry. Legacy adoption (`device-authority.ts:207-217`) is
  left as is; it can only match entries that carry a `pqId`.
- **O7 — Laptop `connect`:** the stored key blob becomes `X25519 (32) ‖ ML-DSA seed (32)` = 64 B
  (`connect-keys.ts:80` length check); `RECORD_VERSION = 2` with `computerPqId`. A v1 record is
  listed and refused before any dial with "'<name>' must be paired again (post-quantum sign-in):
  run `tentacle pair` on it, then `tentacle pair '<line>'` here" — never dialled as v3.
- **O8 — Phone.** One pure selector `selectPhoneSigner` beside `selectPhoneKem`
  (`pq-select.ts:57-80`): iOS ≥ 26 with CryptoKit → `cryptokit` with `preferSecureEnclave: true`;
  the Debug override → `aws-lc`; iOS < 26 → `aws-lc`; **Android → `unsupported-android`**;
  module absent/unavailable or bad version → `update-app`. Pairing and connect consult it FIRST
  and refuse with copy, before any dial. Phone record `STORE_VERSION = 2` adds `computerPqId`
  and `pqKey: { keyRef, keyStore, sigBackend: "cryptokit-se" | "cryptokit" | "aws-lc" }`; v1 is
  READ (new readable-older set) as state **`repair`**: a per-computer "Re-pair" banner whose
  action opens the scanner; the dial is refused locally. A signing key is bound to its
  `sigBackend` for life (eval `:305-309`); `keyStore: "software"` shown in the computer's
  diagnostics. The old record is replaced only after the new pairing succeeds (same computer id,
  O3). The KEM selection is unchanged (its noble branches remain only for Android/broken builds,
  which never reach a handshake now).
- **O9 — No `protocol.d/` note** unless the regenerated `protocol.json` changes. Evidence: the QR
  is not exported (`pairing.ts:19-23`), `device/pair` carries no key (`device.ts:37-47`), the
  E2E byte is its own version (`noise-channel.ts:55`). A needless `PROTOCOL_VERSION` bump would
  make every kept pod/container on an older image mismatch at `initialize` for no wire change.
  **Drift from the brief's scope list (which named a note), recorded;** the eval itself made the
  note conditional (`:385-387`). The executor proves it: `bun run check`'s
  `protocol/test/json-schema.test.ts` shows no drift; if it does, write
  `protocol.d/pq-identity.md` instead.
- **O10 — Split, one branch.** P5a (transport + daemon + client + cli + docs) then P5b (app),
  each its own executor stage with `bun run check` between; **merged together in one merge
  window**, because P5a alone would leave every phone unable to connect (eval `:428`, "every
  merge is shippable"). One branch, one doc (AGENTS §10 "one task, one branch").

#### Transport (`noise.ts`, `noise-channel.ts`, new `pq-identity.ts`)

- `noise.ts`: initiator `beginMessage1(ek) → h1`, `finishMessage1(payload) → message1`;
  `finishMessage2(ss) → { payload, h2 }`. Responder `readMessage1(msg) → { payload, h1 }`;
  `beginMessage2({ ct, ss }) → h2`, `finishMessage2(payload) → message2`. Exact payload lengths
  checked (`need`). Still pure and sync.
- `pq-identity.ts` (pure): `PQ_ID_PREFIX`, `pqIdOf(pk)`, `CTX_INITIATOR`, `CTX_RESPONDER`,
  `encode/parseInitiatorPayload`, `encode/parseResponderPayload`.
- `NoiseChannelOptions` gains `identity: { publicKey; sign(message, context) }` and
  `verify(pk, message, signature, context)` — both REQUIRED, no default (the `kem` rule,
  `noise-channel.ts:90-96`). `InitiatorOptions` gains `remotePqId`; `authorize` takes
  `{ remoteStatic, remotePqId }`; `SecureChannel` gains `remotePqId`. A signer/verifier throw or
  `false` → `handshake-failed` with a message that names the step, never key material; every
  async step re-checks `phase()` as the KEM steps do (`:525,565,640,658,665`).

#### Daemon, client, CLI

- `device-store.ts`: `identity-pq.json` (O3), registry v3 + `pqId` (O6), claim `pqId`.
- `device-authority.ts`: `authorize({ remoteStatic, remotePqId })` (O6); snapshot includes the seed.
- `device-accept.ts`: passes `identity` (seed + memoized pk via `bunPq`) and `verify: bunPq.sigVerify`;
  `PairHandler` gets `remotePqId`.
- `pairing-handler.ts`: claim + `addDevice` record `pqId`; SAS v2.
- `client/pairing.ts`: options gain `identity` + `verify`; SAS v2 from `payload.q` and its own pk.
- `cli/pair.ts`: creates `identity-pq.json` if absent, prints QR v3; drop stale same-name entries (O6);
  `devices-cmd.ts`: "re-pair needed" column; `connect-device.ts`/`connect-keys.ts`/`connect-store.ts`: O7.
- Docs: `ARCHITECTURE.md:49-53`, `SECURITY.md:53` (authentication now hybrid; every device re-pairs),
  `relay.ts:104` comment "1297 B" → "6558 B".

#### App (P5b)

`pq-select.ts` (`selectPhoneSigner`), `computer-store.ts` (v2 + readable v1 → `repair`),
`pairing-flow.ts` (generate the signing key BEFORE the exchange, store it in the new record only
on success; refuse Android/update-app with copy), `connection.ts` (signer from the record's
`sigBackend`; `repair` → no dial), `computer-rows.ts` + `pair-copy.ts` (banner, copy),
`App.tsx` (`PHONE_SIGNER` once per process, next to `PHONE_KEM`, `App.tsx:415`). No Swift change
(the module surface exists).

### Files

Dependency order. P5a: `packages/transport/src/{pq-identity.ts (new), noise.ts, noise-channel.ts,
pairing-sas.ts, index.ts}` · `packages/protocol/src/{pairing.ts, relay.ts (comment)}` ·
`packages/daemon/src/{device-store.ts, device-authority.ts, device-accept.ts, pairing-handler.ts}` ·
`packages/client/src/{pairing.ts, secure-channel.ts}` · `packages/cli/src/{pair.ts, devices-cmd.ts,
connect-device.ts, connect-keys.ts, connect-store.ts}` · `ARCHITECTURE.md`, `SECURITY.md` ·
`changelog.d/pq-identity.security.md` · tests beside each (the pinned v3 transcript fixture
becomes a v4 one). P5b: `apps/mobile/src/{pq-select.ts, computer-store.ts, pairing-flow.ts,
connection.ts, computer-rows.ts, pair-copy.ts}`, `apps/mobile/App.tsx` + their tests.
(`protocol.d/pq-identity.md` only under O9's condition.)

### Failure modes

| Failure | Convergence |
|---|---|
| v3 ↔ v4 peer, either way | Clean `version-mismatch` before crypto; app says which side to update (`link-diagnosis.ts:155-157`); CLI says "update tentacle on …/here". No v3 retry (test: 3 redials). |
| Payload pk ≠ pinned/stored fingerprint | `handshake-failed`; the signature is never verified; nothing registered or delivered. |
| Bad/absent signature, wrong `h`, other role's ctx | `handshake-failed`, allow AND deny (a forged deny is never "denied"). |
| Truncated/extended message | Exact length before any DH. |
| Signer/verifier throws or hangs | `handshake-failed` / the existing handshake timer; `phase()` re-checked after every await, nothing sent after close. |
| Registry v1/v2 entry dials | Denied, one audit line, `tentacle devices` shows "re-pair needed". Fail closed. |
| `identity-pq.json` missing on a running daemon | Every device denied, one log line "run `tentacle pair`"; `pair` creates it; the authority's stat sees it on the next handshake. |
| Two `pair`s create the seed at once | Exclusive `link`: one seed. |
| `identity-pq.json` / registry unknown version | Refused, never written; everyone denied (existing rule). |
| Old build reads the new store | Registry v3 → refused → denies all (fail closed, as v2 did to v1, `device-store.ts:70-71`). |
| Old QR (v=2) in a new app / new QR in an old app | "This code is from a different tentacle version" (`pairing-flow.ts:154`). |
| Phone record v1 | State `repair`, banner, no dial. Never silent. |
| `connect` record v1 | Refused before dial with the re-pair sentence (O7). |
| Android | "Pairing isn't supported on Android yet" at scan and at connect; no dial. |
| Module absent (Expo Go, broken build) | "Update the app" before any dial; no classical or noble-signing fallback. |
| SE unavailable / SE keygen throws | Software CryptoKit key, `keyStore: "software"`, visible in diagnostics. |
| SE key unusable (restore, new phone) | `ThisDeviceOnly`: sign fails → `repair` state with the re-pair banner. |
| iPhone 25 → 26 | Existing key keeps signing on aws-lc (`sigBackend`); new pairings use CryptoKit/SE. |
| Pairing cancelled / fails after key generation | New signing key discarded; old record (if any) untouched. |
| Push after re-pair | New device id → re-registers over v4; old seals show the placeholder. |

### Tests

Red before green (§9); mutations recorded in Execution.
- **transport**: v4 pinned transcript with an injected deterministic signer (fixture replaces
  `noise-ikhfs-v3.json`); real `bunPq` round trip; tampered pk, wrong fingerprint, wrong `h`,
  other role's ctx, unsigned/forged deny, ±1 byte → `handshake-failed`; v3↔v4 both ways, no
  fallback; lengths 6557/6414; signer throw/hang; close during sign → nothing sent. Mutations:
  verify against the stored key without the fingerprint check; drop the ctx; accept an unsigned
  deny; responder verifies BEFORE `authorize` (a counter on `verify` must stay 0 for a denied stranger).
- **pairing-sas**: v2 vectors pinned on both ends (the app imports the same function).
- **protocol**: QR v3 parse/format round trip, `q` required, `v=2` refused, `p` still the project
  label; QR module count at ECC L recorded.
- **daemon**: registry v2 entry → deny + audit + listed "re-pair needed"; `pqId` mismatch → deny;
  `identity-pq.json` race (two creators, one seed); missing seed → deny all; claim carries `pqId`;
  same-name stale entries dropped on pair (other project's kept).
- **cli**: `connect` v1 record → refusal text, no dial (fake carrier counts 0); 64-B key blob round trip.
- **app (P5b)**: `selectPhoneSigner` table (26+/SE, override, <26, Android, absent, bad version);
  store v1 → `repair`; pairing on Android/absent refused before dial; replace-on-success only;
  25→26 keeps `aws-lc`; SE-loss → `repair`.
- **Simulator gate (owner brief):** pairing + reconnect on the iOS 26 simulator, Release
  (`backend=cryptokit`, `scripts/e2e-gate.sh`), and on the same simulator with the Debug
  `TENTACLE_PQ_BACKEND=aws-lc` override (no iOS 18 runtime is installed, `pq-ios-awslc.md:386`;
  do not install one without asking). Record `keyStore` seen on the simulator. The owner does the
  live re-pair.
- Full gate before done: `bun run check` (typecheck, lint, test).

## Execution

*— claude-opus-5-5, 2026-12-05 (stage 1 of P5a: transport slice only — PARTIAL)*

**Repro** re-run on this branch before any edit: identical to Context (`E2E_CHANNEL_VERSION: 3`,
`1296`/`1153`, QR v2, `tentacle-pair-sas/1`, registry v2, store v1) — capability missing.
**Load-bearing check** re-run (`rg 'noiseInitiator\(|noiseResponder\('` over `packages/*/src`,
`apps/*/src`): the only production builders are `noise-channel.ts:noiseInitiator`/`noiseResponder`,
called only from `client/src/secure-channel.ts:52` and `daemon/src/device-accept.ts:187` — holds.

**Done (transport, P5a slice 1).**
- `packages/transport/src/pq-identity.ts` (new, pure): `PQ_ID_PREFIX`, `PQ_ID_BYTES`, `pqIdOf`,
  `samePqId`, `CTX_INITIATOR`/`CTX_RESPONDER` (+ `_BYTES`), `encode/parseInitiatorPayload`,
  `encode/parseResponderPayload` (exact lengths, `handshake-failed`).
- `noise.ts`: `MESSAGE_1_PAYLOAD_BYTES` 5261 / `MESSAGE_2_PAYLOAD_BYTES` 5262; message lengths
  6557 / 6414. Initiator `beginMessage1(ek) → h1`, `finishMessage1(payload)`,
  `finishMessage2(ss) → { payload, h2 }`; responder `readMessage1 → { payload, h1 }`,
  `beginMessage2({ct, ss}) → h2`, `finishMessage2(payload)`. Still pure and sync.
- `noise-channel.ts`: `E2E_CHANNEL_VERSION = 4`; `NoiseChannelOptions.identity: PqIdentity` and
  `verify: PqVerify` REQUIRED; `InitiatorOptions.remotePqId`; `SecureChannel.remotePqId`;
  re-exports the fingerprint API on the `./noise` subpath. Initiator: sign `h1` after keygen
  (phase re-checked); on message 2, fingerprint FIRST, then verify, on allow AND deny, then
  status. Responder: parse → `pqIdOf` → `authorize(remoteStatic, remotePqId)` → verify ONLY on
  allow (bad → `handshake-failed`, no message 2) → encaps → sign `h2` (allow and deny both signed).
  Signer throw/non-bytes and verifier throw/`false` → `handshake-failed` with a step name, never
  key material.
- `pairing-sas.ts`: v2, `pairingSas(computerPub, computerPqId, devicePub, devicePqId)`, prefix
  `tentacle-pair-sas/2`.
- Tests: new `test/pq-identity.test.ts` (16: real `bunPq` round trip with distinct keys,
  wrong pin with verify count 0, other role's ctx, wrong `h`, forged deny, genuine deny,
  bad initiator signature → no message 2, someone else's key, denied stranger verify count 0,
  verifier throw, signer throw (no key material in message, nothing sent), close during sign,
  hanging signer → timeout, lengths 6557/6414); `noise-channel.test.ts` adapted (shared
  `test/support/pq-test-identity.ts` `TEST_PQ` spread into both roles; hand-built flights now
  signed; status tests now encapsulate to the initiator's real key, so they fail on the STATUS,
  not on a decrypt — they were partly vacuous before) + a v3-peer test (3 redials, every flight
  a v4 message 1, `version-mismatch 3`); `noise-ikhfs.test.ts` + fixture
  `vectors/noise-ikhfs-v4.json` (replaces `-v3.json`; deterministic payloads = fixed pk ‖ a pure
  function of `h1`/`h2`, generator in `.tentacle/tmp/pq-identity/gen-v4.ts`, README updated);
  `pairing-sas.test.ts` v2 vectors computed independently with `node:crypto`
  (`907498`, `992532`, `867011`, `566027`, `639748`).
- `changelog.d/pq-identity.security.md` written.

**Evidence.** `bun test packages/transport` → 361 pass, 0 fail (from the repo root;
`pq-noble-guard` is cwd-sensitive). `bunx biome check` on the package clean.
`tsc -p packages/transport`: no error in touched files (the `pq-bun.ts` `BufferSource` errors are
that per-package config's missing DOM lib, untouched file, not mine).

**Mutations (`test/pq-identity.test.ts`, each restored from a backup copy):**
- M1 skip the fingerprint check (verify against the payload key only) → 1 fail ("not the pinned one").
- M2 initiator verifies with the initiator ctx (ctx dropped/confused) → 4 fail (incl. "other role's ctx").
- M3 accept a deny before fingerprint/verify → 1 fail ("forged deny").
- M4 responder verifies a denied stranger (verify not gated on `authorize`) → 1 fail (verify count 0).

**Drift, recorded.**
- `authorize(remoteStatic, remotePqId)` is POSITIONAL, not the plan's `{ remoteStatic, remotePqId }`
  object: same information, and every existing `authorize: (k) => …` / `() => true` (≈100 test
  sites, `device-accept.ts`) keeps type-checking; only callers that need the fingerprint read arg 2.
- Red-before-green for the new transport tests is by construction (the APIs did not exist on the
  base commit, the Repro shows it); the property tests were proven non-vacuous by M1–M4 instead.

**Not done — the next executor stage continues here (gate WILL fail until then):** every other
package still calls the v3 API, so `bun run typecheck` fails in `client`, `daemon`, `cli`,
`apps/mobile` and their tests. Remaining P5a, in this order: `protocol/src/pairing.ts` (QR v3 `q=`,
O4) + `relay.ts` comment → `daemon/src/{device-store.ts (identity-pq.json O3, registry v3 O6,
claim pqId), device-authority.ts (arg 2 `remotePqId`; repair/mismatch audit), device-accept.ts
(identity from the seed + memoized `bunPq.sigPublicKey`, `verify: bunPq.sigVerify`,
`PairHandler` gets `remotePqId`), pairing-handler.ts (SAS v2)}` → `client/src/{pairing.ts,
secure-channel.ts}` → `cli/src/{pair.ts, devices-cmd.ts, connect-*.ts}` (O7) → `ARCHITECTURE.md`,
`SECURITY.md` → their tests (test sites that build a channel by hand: spread
`TEST_PQ` from `packages/transport/test/support/pq-test-identity.ts`; ones dialling a real
`acceptDevice` must pin the computer's `pqIdOf(sigPublicKey(seed))`). Then P5b (app). Then the
O9 proof (`protocol.json` drift → `protocol.d/` note only if it changed).

*— claude-opus-5-5, 2026-12-05 (stage 2 of P5a: protocol + daemon + client + cli sources — PARTIAL)*

**Load-bearing check** re-run (`rg 'noiseInitiator\(|noiseResponder\('` over `packages/*/src`,
`apps/*/src`): still only `client/src/secure-channel.ts:52` and `daemon/src/device-accept.ts:187` — holds.

**Done (sources).**
- `protocol/src/pairing.ts`: QR v3 (`PAIRING_PAYLOAD_VERSION = 3`), `q=` required (canonical
  43-ch b64url, bad/absent → reason `key`), `PairingPayload.pqId`; `p=` unchanged. `relay.ts`
  comment → 6558 B.
- `daemon/src/device-store.ts`: `identity-pq.json` (`PQ_IDENTITY_VERSION = 1`, `{v, seed, createdAt}`,
  0600, tmp + exclusive `link`, unknown `v`/unreadable refused); `DeviceIdentity.pqSeed`;
  `readIdentity` fails (`missing`, reason names `tentacle pair`) without it; `replaceIdentity`
  rewrites BOTH files. Registry v3 (`REGISTRY_VERSION = 3`, readable {1,2,3}), `PairedDevice.pqId?`
  (a `pqId` in a v1/v2 file = malformed). `addDevice` takes `pqId`, drops same-project same-name
  entries without one (returned as `dropped`), and updates the `pqId` of an existing same-key entry.
  Claim carries `pqId`; `claimPairing` takes `devicePqId` + `computerPqId`; SAS v2.
- `device-authority.ts`: `authorize(remoteStatic, remotePqId)`; a known/adoptable id whose entry has
  no `pqId` → `device-needs-repair <id8>`, a different one → `device-pq-mismatch <id8>` (one line per
  id), denied — or a `pairing` verdict if a window of this project is open (so the same phone can
  re-pair). Identity failure audit now names the file and reason; `identity-pq.json` is in the stat stamp.
- `device-accept.ts`: `computerPq(seed)` (exported; memoized per seed, failures not memoized)
  derives pk + `pqIdOf`; the responder gets `identity` (sign with the seed) and
  `verify: bunPq.sigVerify`; `PairHandler` gets `computerPqId` + `remotePqId`. Frames arriving
  while the key is derived are HELD by `holdFrames` (≤ 4 frames, close replayed).
- `pairing-handler.ts`: options `computerPqId`, `remotePqId` → claim.
- `client/src/pairing.ts`: options `identity` + `verify`; `remotePqId: payload.pqId`; SAS v2.
  (`secure-channel.ts`: no change needed — `InitiatorOptions` already carries the fields.)
- `cli`: `connect-keys.ts` blob = X25519 ‖ ML-DSA seed (64 B, `CONNECT_KEY_BYTES`,
  `split/joinConnectKey`; a 32-B blob reads as absent); `connect-store.ts` `RECORD_VERSION = 2`
  (+ `computerPqId`), v1 read as `kind: "repair"` (forgettable), `repairSentence`;
  `connect-device.ts` refuses a v1 record before any key read/dial, derives the laptop pk once
  per dial factory, pins `computerPqId`; `pairLaptop` draws a fresh seed per pairing.
  `pair.ts` prints `q=` from `computerPq(seed)`, registers `claim.pqId`, prints one line per
  dropped stale entry. `devices-cmd.ts` gains a `STATUS` column (`re-pair needed`, empty otherwise).

**Drift, recorded.**
- **O3 premise contradicted the code:** `serve` ALREADY creates the identity
  (`cli/src/serve.ts:869` `loadOrCreateIdentity`), so "a daemon never invents it" was not true for
  `identity.json`. Following the plan literally (only `pair` creates the seed) would make an
  upgraded non-loopback `serve` without a token refuse to START (`serve.ts:870-875`). Fixed here:
  `loadOrCreateIdentity` creates EACH missing file with the exclusive-link pattern (an existing one
  is never touched), so `serve` and `pair` converge on one seed; a RUNNING daemon still reads
  without creating (authority → `readIdentity`) and denies everyone until the file exists.
- **O6 "pqId required in a v3 entry" cannot hold:** any rewrite (revoke, a new pairing) of an
  upgraded registry re-serializes its v1/v2 entries as v3. A v3 entry without `pqId` is therefore
  read as "re-pair needed", exactly as it was read before the rewrite; the CLI never writes a new one so.
- **`acceptDevice` must stay synchronous** (a `ByteCarrier` has one handler and no buffer, so a late
  `setOnMessage` loses message 1), but the pk derivation is async: hence `holdFrames`. Not in the plan.
- Legacy adoption (no-project entries) now only ever matches v3 entries with a `pqId` — in
  production every legacy entry is v1/v2 and denied as re-pair needed (plan O6 says as much). The
  adoption tests now seed a v3 no-project entry.

**Tests migrated / added (all green, run per file):** protocol `pairing-payload` (23: `q` required,
`v=2` refused, `p` still the label); daemon `device-authority` (22, +4: v2 entry denied + one audit
line, pq mismatch denied, re-pair key = pairing during a window, missing `identity-pq.json` → deny all
+ one line naming `tentacle pair`, recovers when the file appears), `device-store`, `project-pairing`
(+1: v1/v2 entry → re-pair needed on every serve, `pqId` in a v1/v2 file malformed), `pairing-handler`
(claim carries the channel's `pqId`, SAS v2 vector), `device-accept`, `ws-device-route`,
`relay-link`, `pairing-responder`, `ws-device-slot-once`, `relay-link-turn`, `live-store`,
`push-store`, `relay-link-push`, `artifact-connection`; client `secure-channel` (16; flights now
6558 B, version byte 4). New support `daemon/test/support/pq.ts` (`devicePq(configDir |
DeviceIdentity | seed)`, `computerPqIdOf`).

**Mutations (each restored from a backup copy, `cmp` verified):**
- M5 `device-authority.ts` accept any fingerprint (`samePqId(...)` → `true`) → 1 fail ("pq mismatch").
- M6 treat a no-`pqId` entry as valid (`pinned === undefined` → `false`) → 2 fail (re-pair deny, window).

**Not done — next executor stage continues here (gate WILL fail until then):**
1. Tests still on the old API (run each, fix as above): `client/test/pairing.test.ts` (pairDevice needs
   `identity`/`verify` from `TEST_PQ`; payloads need `pqId` = the daemon's `computerPqIdOf`);
   cli tests `connect-pair`, `connect-store` (v2 records + `computerPqId`; add: v1 → `repair`,
   forgettable), `connect-keys` (64-B blob round trip), `connect-device` (64-B keys; add: v1 record →
   `repairSentence`, fake carrier dials 0), `connect-device-main` (key file 64 B), `pair`,
   `pair-offline`, `pair-dispatch`, `pair-e2e`, `serve-devices`, `serve-relay`, `serve-push`,
   `serve-hooks-trust`, `devices-cmd` (STATUS header), `devices-projects`, `ps-table`, `ps-cmd`,
   `blob-carriers`; then `rg -l 'noiseInitiator\(|addDevice\(|pairDevice\(' packages/*/test` for any left.
2. Add the plan's remaining tests: `identity-pq.json` race (two creators → one seed), stale same-name
   drop on pair (other project kept), QR module count at ECC L (uqr) recorded.
3. `ARCHITECTURE.md:49-53`, `SECURITY.md:53` (authentication hybrid; every device re-pairs).
4. P5b (app), then the O9 proof (`protocol.json` drift → `protocol.d/` note only if it changed).

### Fix round 1

*— claude-opus-5-5, 2026-12-05 (fixes Review round 1: H1, H2, M3, M4)*

**As-built of the earlier stages (M4).** `2aef2e6f` = P5a source (transport/protocol/daemon/client/cli)
+ the daemon tests listed above; `36a4922a` = the cli + client test migrations of "Not done" item 1
(`blob-carriers`, `connect-*`, `devices-*`, `pair*`, `ps-*`, `serve-*`, client `pairing`). Item 1 is
done. Item 2 was NOT done: added here (below). Items 3–4 are done here.

**Red (base `4c96235f`):** `tsc -p apps/mobile` fails (`connection.ts:383`, `pairing-flow.ts:602`, 13
test files); `bun test apps/mobile` = 6535 pass / 55 fail (pairing-flow, e2e-pairing, pairing-e2e,
connection, link-diagnosis T-M1, deep-link, …): the app cannot pair with or dial a v4 daemon.

**P5b, as built (H1/H2):**
- `apps/mobile/src/pq-select.ts`: `selectPhoneSigner` (Android → `unsupported-android`; not iOS / bad
  version / no module / neither backend → `update-app`; override → aws-lc; iOS ≥ 26 + CryptoKit →
  `cryptokit`, `preferSecureEnclave: true`; else aws-lc), `sigBackendOf`, `nativeBackendOf`,
  `phoneSignerLookup` (a stored key's OWN binding: aws-lc stays aws-lc on iOS 26), `SIGNER_REFUSAL_MESSAGES`.
- `computer-store.ts`: `STORE_VERSION = 2`, `READABLE_STORE_VERSIONS = {1, 2}`; `computerPqId` +
  `pqKey { pk, keyRef, keyStore, sigBackend }`; a record missing/malformed either → new entry state
  `repair` (listed, never dialled); `add(computer, deviceKey, pqKey)` requires both and refuses a
  malformed key before any write; `RepairNeeded` error. `computers.ts` passes the new `add` through.
- `connection.ts`: `OpenComputerDeps.signers` (required); `pqIdentityOf` refuses BEFORE any socket
  (`RepairNeeded` for a v1 record, `ComputerRecordError` with the signer copy for Android / no module /
  a missing backend) and builds `remotePqId` / `identity` / `verify` from the record; a sign that
  throws during the dial (SE key after a restore) → `RepairNeeded` instead of the race's error.
- `pairing-flow.ts`: `RunPairingOptions.signer` (required); refusal → `unsupported-android` / `no-signer`
  before any dial; a fresh key generated BEFORE the exchange, stored only by the success path's
  `store.add`; `recordFor` writes `computerPqId` (the QR's `q`); `retireLegacy` also retires a `repair` record.
- Rows: `probe-round.ts` never observes a non-`paired` entry; `computer-rows.ts` / `project-rows.ts` /
  `computer-status.ts` gain state `repair` (word "Pair again", `pair-again` + Remove, no Try again; never
  counted as an answered sibling; a `RepairNeeded` probe error wins over the diagnosis); copy in `pair-copy.ts`.
- `App.tsx`: `PHONE_SIGNER` / `PHONE_SIGNERS` once per process beside `PHONE_KEM` (log line
  `link-status pq=sig backend=… reason=…`), wired into `openComputer` and `runPairing`; a `repair` entry
  is re-pairable (`existing`) and shown in the push list.
- Tests: new support `apps/mobile/test/support/phone-pq.ts` (a `PhoneSigner` over `bunPq`); every test
  above migrated (payload `pqId`, `signer`/`signers`, store `pqKey`, version pins E2E 4→5 / QR 3→4 in
  `link-diagnosis` / `pairing-flow` / `deep-link`). New: store v1 → `repair`, malformed → `repair`,
  v3 → `broken`, v2 round trip, re-pair replaces v1; signer table + refusals + binding lookup; pairing
  refused before dial (dials 0, nothing stored), keygen before dial, keygen throw → `no-signer`; connect
  v1 → `RepairNeeded` (WebSocket constructed 0 times), Android/no-module → refused (0), binding lookup,
  SE-loss → `RepairNeeded` against a real daemon, wrong pinned fingerprint → rejected; rows `repair`.

**Item 2 (M4):** `device-store.test.ts`: six processes race `loadOrCreateIdentity` → one ML-DSA seed,
0600; O6 drop test (only this project's same-name no-`pqId` entry dropped; another project's, another
name's and a v3 entry kept). `packages/cli/test/pair-qr-size.test.ts`: QR v3 (LAN + relay + `p=`) at
ECC L = **59×59** (measured, pinned).

**Docs (M3):** `ARCHITECTURE.md` §2 (E2E 4, hybrid authentication, re-pair), `SECURITY.md` (hybrid
authentication, re-pair). **O9 proof:** `protocol/test/json-schema.test.ts` + `version.test.ts` 25/0,
`git diff main -- packages/protocol/schema/protocol.json` empty → no `protocol.d/` note.

**Mutations (each restored from a scratch copy, `cmp` verified):**
- M7 store lists every readable item `paired` → 2 fail (v1 → repair, malformed → repair).
- M8 `pqIdentityOf` skips the re-pair check → 1 fail (v1 record).
- M9 `runPairing` skips the signer refusal → 1 fail (Android/no module before dial).
- M10 `probeRound` observes every non-broken entry → 1 fail (repair never dialled).
- M11 `openComputer` ignores `lost()` → 1 fail (SE-loss → RepairNeeded).
- M12 `selectPhoneSigner` without the Android line → 3 fail.
- M13 O6 drop without the project check → 1 fail.
- M14 seed created with a plain atomic write instead of the exclusive link → the race test stays
  GREEN: six processes do not hit the check-then-create window. That test is a convergence smoke
  test, NOT proven non-vacuous (the X25519 file has the same shape and the same limit).

**Drift:** (a) `pqKey` also stores `pk` (the native module has no pk-from-keyRef call); (b) the
"Re-pair banner" is the row state `repair` with the existing `pair-again` action (opens the scanner),
not a separate banner component; (c) SE-loss → `repair` is detected per dial (a failed sign), not
persisted in the record; (d) the CryptoKit e2e test pairs with the `bunPq` test signer (the fake
native module has no ML-DSA), so ML-DSA over the real bridge is covered only by the simulator gate.

**Gate (narrow):** `tsc -p apps/mobile` clean; `bun test apps/mobile` 6625 pass / 0 fail; daemon
`device-store` 51/0; cli `pair-qr-size` 1/0; protocol schema/version 25/0; biome on every changed file clean.

**Simulator (iOS 26, Release):** `scripts/e2e-gate.sh <sim> --only 11-disconnect-mid-turn` (real
`tentacle pair` → the app pairs over E2E v4 → daemon drop → reconnect) →
`GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 64 s)`. Red side: at base the app
does not typecheck against a v4 daemon (`pairDevice`/`secureChannelFactory` without `identity`/`verify`),
so no e2e run was made there. **Not done:** the `TENTACLE_PQ_BACKEND=aws-lc` Debug run, and the
`keyStore` the simulator chose (the gate's saved logs have no `pq=sig` line). To check: run the gate with
the override and read the app log export.

## Review

*— claude-opus-5-5, 2026-12-05 (fresh context; same model as the planner, a different model, deepseek, executed)*

**Verdict: REQUEST-CHANGES** — P5a looks sound, but the branch is not done: P5b was never executed, so the gate is red.

1. **HIGH: `bun run typecheck` fails** (the root `tsc` passes; `tsc -p apps/mobile` fails): `apps/mobile/src/connection.ts:383` (no `remotePqId`/`identity`/`verify`), `apps/mobile/src/pairing-flow.ts:602` (no `identity`/`verify`), plus test fixtures that lack `pqId`. Failure: `bun run check` short-circuits, and an app built from this tree cannot pair or connect to a v4 daemon.
2. **HIGH: `bun run test` = 24861 pass / 55 fail / 16 skip.** All 55 failures are in `apps/mobile` (`bun test apps/mobile`: 6535 pass, 55 fail; for example pairing-flow, e2e-pairing, connection, link-diagnosis T-M1). The tests are pinned to E2E v3 and QR v2. O10 says P5a and P5b merge together; P5b (`apps/mobile/src/{pq-select,computer-store,pairing-flow,connection,computer-rows,pair-copy}.ts`, `App.tsx`) is absent from `git diff main...HEAD`.
3. **MEDIUM: planned docs are missing.** `ARCHITECTURE.md:49-53` and `SECURITY.md:53` are untouched (Files list, Execution "Not done" item 3). The O9 proof (`protocol.json` drift) is not recorded.
4. **MEDIUM: Execution is stale.** It ends at the "Not done" list; the two deepseek commits (`2aef2e6f`, `36a4922a`) are not recorded as-built, and items 1–2 of that list (remaining cli tests, the `identity-pq.json` race test, the QR module count) are not confirmed.

**Gate:** lint clean (3211 files). Typecheck red (item 1). Tests red (item 2). Touched non-mobile tests (transport, client, protocol, daemon device-*/project-pairing, cli connect-device/pair): 2276 pass, 0 fail.
**Mutation:** in `noise-channel.ts:621`, the initiator's fingerprint check forced to pass → 1 fail ("the responder's key is not the pinned one"). Restored from a scratch backup; `git diff` is empty.

**Attacks tried:**
- (a) Forged deny: the initiator checks the fingerprint and verifies the signature before branching on status (`noise-channel.ts:617-641`). Holds.
- (b) Responder verifies a denied stranger: `verifyStep` runs only when `decided.allowed`, and the signature is checked after `authorize`. Holds.
- (c) A known X25519 key with a v1/v2 entry or a mismatched `pqId` (`device-authority.ts:218-235`): denied with one audit line. While a pairing window is open it is admitted only as `pairing` (SAS-gated, same as a stranger). Holds.
- (d) Privacy scan of the diff (IPs, user/host names, home paths): clean.
- (e) §7: no pod→laptop capability is added and `PermissionBroker` is not touched. The ML-DSA seed stays on the computer (`device-accept.ts`, `sign` closes over the seed). Holds.

**Executor behaviour:** honest about being partial (an explicit "Not done" list), but the later commits did not update Execution, and the branch was handed to review with typecheck and tests red.

### Round 2

*— claude-opus-5-5, 2026-12-05 (fresh context; reviewed `25dbcab9` round-1 fix + `969dad6c`)*

**Verdict: APPROVE.** Every round-1 finding is closed.

- **R1-1 (typecheck): closed.** `bun run typecheck` is green: all four `tsc` runs pass, `apps/mobile` included.
- **R1-2 (P5b / mobile tests): closed.** `bun run test` = **24954 pass / 0 fail / 16 skip**. The skip count matches round 1, and the diff adds no new `.skip`/`skipIf`/`.todo`. P5b is present: `pq-select.ts` (`selectPhoneSigner`, `phoneSignerLookup`), `computer-store.ts` v2 (+ v1 → repair), `pairing-flow.ts`, `connection.ts` (`pqIdentityOf`), the rows and the copy.
- **R1-3 (docs): closed.** `ARCHITECTURE.md` and `SECURITY.md` now state hybrid authentication and that every device re-pairs. The O9 proof is recorded: `protocol.json` is unchanged, so no `protocol.d/` note is needed.
- **R1-4 (Execution): closed.** Round-1 fixes are recorded as-built.
- **`969dad6c`:** `posix-only.test.ts` pins one more 0600 assert in `device-store.test.ts` (4 → 5) for `identity-pq.json`. Consistent with the new test; no regression.
- **Lint:** clean (3213 files).

**Mutations** (each restored from a scratch copy; `git status` clean afterwards):
- M-A: `pairing-flow.ts:581` lets `unsupported-android` through → red ("Android / no module is refused BEFORE any dial").
- M-B: `connection.ts:492` drops the `lost()` check → red ("signing key the phone can no longer use → RepairNeeded").

**Attacks:**
- (a) `pqIdentityOf` refuses a record that needs repair, or has a bad-length fingerprint/pk, before any dial. Holds.
- (b) The stored record is written only after `pairDevice` succeeds (`store.add(..., pqKey)` after the exchange). Holds.
- (c) The signer is chosen per stored `sigBackend`, so an aws-lc key keeps aws-lc after iOS 26. Holds.
- (d) Privacy: the diff adds no IP, host or path. `"Gabriel's iPhone"` (`apps/mobile/test/computer-store.test.ts:162`) and `"Gabriel's Mac"` (`test/fixtures/push-render-v1.json`) are PRE-EXISTING on `main`; the branch only edits that line. Not a finding for this task; flagged to the orchestrator as a separate cleanup.

**Not run:** the iOS simulator e2e gate (one build at a time on this Mac). The owner's live re-pair stays the acceptance check for the Secure Enclave path.

**Executor behaviour:** addressed every finding with targeted tests that carry mutation notes, and updated Execution this time.
