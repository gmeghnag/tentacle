# feat/pq-kem-primitive — ML-KEM-768 primitive (`kem.ts`) for the hybrid key exchange

> **Status:** implementation (APPROVED 2026-12-03 — owner delegated the details; no §7 trust rule is weakened)
> **Branch:** `feat/pq-kem-primitive`
> **Size:** S · **Blast:** contained · **Suited:** a weaker model executes; standard in-context Review. Type: feat · Size: S · Blast: contained · Suited: DeepSeek exec, Sonnet review.
> **Changelog:** none (no user-visible change: nothing calls the primitive until slice 2, `feat/e2e-pq-kex`).

Slice 1 of 3 from `docs/eval/relay-pq-kex.md` (owner «ok» 2026-11-30, GO for slices 1–3; moved to the head of the queue 2026-12-03, owner «Si»).

## Context

*— claude-sonnet-5-5, 2026-12-03*

The device↔daemon Noise channel (`Noise_IK_25519_ChaChaPoly_SHA256`) is classical only: traffic recorded at the relay today could be decrypted by a future quantum computer (harvest-now-decrypt-later). The eval (`docs/eval/relay-pq-kex.md` §2a, §3) recommends a hybrid X25519 + ML-KEM-768 handshake. Hermes has no WebCrypto (`apps/mobile/src/connection.ts:86` — randomness is injected from `expo-crypto`), so the phone needs pure JS. This slice adds only the **primitive**, so that slice 2 (the handshake, load-bearing) builds on a vector-checked, timed, bundled dependency.

**This slice proves four things, and nothing else:**
1. `@noble/post-quantum` bundles with Metro into the app.
2. A pure sync `kem.ts` wrapper matches NIST ACVP ML-KEM-768 vectors (FIPS 203 final).
3. It agrees with Bun's native ML-KEM (an independent second implementation).
4. Keygen + decaps on Hermes has a recorded p95 (gate: ≤ 100 ms on a real iPhone — an owner step, see Execution).

**Repro (feature missing):** `ls packages/transport/src/kem.ts` → no such file; `packages/transport/package.json` has no `@noble/post-quantum`. Costs already measured (eval Repro, 2026-11-30): noble 0.7.1 with JIT: keygen 0.43 / encaps 0.48 / decaps 0.46 ms; JIT off (Hermes proxy): 11.1 / 11.9 / 14.8 ms; Bun native encaps/decaps ≈ 0.01 ms.

## Implementation

*— claude-sonnet-5-5, 2026-12-03*

### Load-bearing assumption

`@noble/post-quantum` 0.7.1 is **sync, seedable, and needs no randomness or Node built-in at call time**: `ml_kem768.keygen(seed64)` and `encapsulate(pk, msg32)` take explicit seeds, so `randomBytes` (WebCrypto, absent in Hermes) is never reached. And its dependencies are the exact `@noble/curves` / `@noble/hashes` 2.4.0 we pin. Source: eval §3 (`docs/eval/relay-pq-kex.md:159-163`), the pins at `packages/transport/package.json` (`"@noble/curves": "2.4.0"`, `"@noble/hashes": "2.4.0"`).
**First executor step, before any edit:** `bun add -E @noble/post-quantum@0.7.1` in `packages/transport`, then `bun -e` a keygen with a fixed 64-byte seed and an encaps with a fixed 32-byte message, with `crypto.getRandomValues` replaced by a function that throws — it must still work. If it needs randomness or pulls a second `@noble/hashes`, STOP and fix this plan (`bun.lock` must show one copy of each noble package).

### Preconditions

- `noise.ts` is "the only module that touches `@noble/*`", pure and synchronous, every key injected (`packages/transport/src/noise.ts:1-6`). `kem.ts` follows the same rule: no I/O, no randomness of its own. (Slice 2 relaxes the "only module" sentence in this comment to "only modules".)
- The phone reaches transport only through its exports map: `@tentacle/transport/noise`, `/push`, `/relay-id` (`packages/transport/package.json` `exports`; imports at `apps/mobile/src/connection.ts:41`, `pairing-flow.ts:43`, `notification-action.ts:32`). A new `./kem` subpath export is the matching seam. `bundle-node-free.test.ts` walks workspace packages through that exports map and treats third-party packages as leaves (`apps/mobile/test/bundle-node-free.test.ts:1-12`), so it covers `kem.ts` itself and will follow the new subpath without change.
- **No Metro config exists** (`apps/mobile/metro.config.js`: absent), so Metro uses Expo defaults; noble packages are ESM with `exports` maps, already consumed that way for `@noble/curves`.
- Bun is 1.4.3 (`bun --version`; `engines.bun`), which has native ML-KEM-768 in WebCrypto (eval Repro: `raw-seed` export/import OK, pk 1184 B, ct 1088 B).
- No AGENTS §7 invariant is touched: no protocol, persistence, broker, or pod change. Nothing in the daemon or client imports `kem.ts`.

### Design

**`packages/transport/src/kem.ts`** — a thin pure wrapper over `ml_kem768`, fixed-size constants and explicit errors:

```ts
export const KEM_SEED_BYTES = 64;      // d ‖ z (FIPS 203 §6.1)
export const KEM_MESSAGE_BYTES = 32;   // m, the encapsulation randomness (injected)
export const KEM_PUBLIC_KEY_BYTES = 1184;
export const KEM_SECRET_KEY_BYTES = 2400;
export const KEM_CIPHERTEXT_BYTES = 1088;
export const KEM_SHARED_SECRET_BYTES = 32;
export class KemError extends Error {}   // message names the check; never includes key material
export function kemKeygen(seed: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array };
export function kemEncapsulate(publicKey: Uint8Array, message: Uint8Array): { cipherText: Uint8Array; sharedSecret: Uint8Array };
export function kemDecapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array;
```

Input checks (each throws `KemError`, checked **before** calling noble, exact lengths, not minimums):
- `seed` ≠ 64 B, `message` ≠ 32 B, `publicKey` ≠ 1184 B, `cipherText` ≠ 1088 B, `secretKey` ≠ 2400 B;
- an argument that is not a `Uint8Array`;
- **FIPS 203 encapsulation-key check** (§7.2: every 12-bit coefficient < q = 3329, i.e. the `ByteEncode₁₂(ByteDecode₁₂(ek)) == ek` round-trip): if noble 0.7.1 performs it, the wrapper turns its throw into `KemError`; if it does NOT (test decides — see Tests), the wrapper implements it (≈15 lines over the 384-byte polynomial chunks) so slice 2's "a bad `ek` is refused before any further work" (eval §5 failure mode 2) already holds here.
- Decapsulation never throws on a well-formed but wrong ciphertext: implicit rejection returns a pseudo-random secret (FIPS 203 §6.3). The caller (slice 2) detects it through the AEAD tag, so the wrapper does not try to.

The wrapper returns **copies** (`.slice()`) so a caller zeroing its buffer cannot corrupt noble's internal state; it does not hold state. No caching, no module-level randomness.

**`package.json` of `@tentacle/transport`:** add `"@noble/post-quantum": "0.7.1"` (exact pin, no caret — matches the siblings) and the export `"./kem": "./src/kem.ts"`. `index.ts` is NOT changed (the barrel does not re-export crypto; the daemon will import `@tentacle/transport/kem` as the app does). The mobile `package.json` gets **no** new line: it already lists only `@noble/hashes`, and `curves`/`ciphers` reach it through the workspace package; `post-quantum` does the same.

**The Hermes timing harness (dev-only, pure + injected):**
- `apps/mobile/src/kem-timing.ts` — pure: `measureKem({ now, keygen, decapsulate, encapsulate, runs, warmup, seed })` runs keygen and decaps per iteration (the phone's cost per connection: eval §2a), with the seed drawn from an injected `Random`, and returns `{ runs, keygen: stats, decaps: stats, total: stats }` where `stats = { p50, p95, max }` in ms (nearest-rank percentile, defined and unit-tested). `formatKemTiming(result)` → one log line `kem-timing runs=50 keygen p50=… p95=… decaps p50=… p95=… total p95=… budget=100 ok|OVER`.
- `apps/mobile/src/kem-timing-expo.ts` — the thin Expo wiring: `performance.now`, `expo-crypto` `getRandomBytes`, `@tentacle/transport/kem`, the app log. It is **statically imported** from `App.tsx` and **invoked only when `__DEV__`** (same rule as `notification-dev-inject.ts`: a release build never runs it). The static import is the point: Metro's dependency graph (and so the Release e2e bundle, the shippable config) now includes `@noble/post-quantum`, which is what gate (a) proves. Slice 2 will import `kem.ts` from the connection anyway, so this adds no code the app will not ship.
- The log line goes to the app's single log (`app-log.ts`), readable on the simulator from the app container, as the other dev probes do; it must never reach `process.stdout` or a hard-coded path.

### Files

In dependency order:
1. `packages/transport/package.json` — dependency + `./kem` export.
2. `bun.lock` — regenerated by `bun add -E` (the diff must add only `@noble/post-quantum` and nothing under `@noble/curves`/`@noble/hashes`).
3. `packages/transport/src/kem.ts` — new.
4. `packages/transport/src/noise.ts:1-6` — comment only if needed: not in this slice (slice 2 owns that line).
5. `packages/transport/test/kem.test.ts` — new (unit + failure modes).
6. `packages/transport/test/kem-acvp.test.ts` — new (ACVP vectors).
7. `packages/transport/test/kem-bun-crosscheck.test.ts` — new (Bun native, tests only).
8. `packages/transport/test/vectors/mlkem768-acvp.json` — new, plus a section in `test/vectors/README.md` (source, FIPS 203 final, how to refresh, a trimmed set — see Tests).
9. `apps/mobile/src/kem-timing.ts`, `apps/mobile/src/kem-timing-expo.ts`, `apps/mobile/App.tsx` (import + `__DEV__` call) — new/edit.
10. `apps/mobile/test/kem-timing.test.ts` — new.
11. `TODO.md` — status mark only (existing item).

Not touched: `noise.ts`, `noise-channel.ts`, protocol, daemon, client, cli, tui, `CHANGELOG.md`, `changelog.d/`.

### Failure modes

| Failure | Behaviour |
|---|---|
| Wrong-length seed / message / pk / ct / sk, or a non-`Uint8Array` | `KemError` naming the field and the expected length, before noble runs; never a silent truncation or padding. |
| Public key with a coefficient ≥ q (bad modulus), right length | `KemError` from `kemEncapsulate` (FIPS 203 check); no ciphertext is produced. |
| Valid-length but corrupted ciphertext | Decaps returns the implicit-rejection secret (≠ the sender's); no throw. Pinned by a test so slice 2 can rely on the AEAD tag as the detector. |
| Wrong secret key (another keypair's) for a valid ciphertext | Same: a different 32-byte secret, no throw. |
| noble releases a changed behaviour | The exact pin plus the ACVP vectors and the Bun cross-check fail loudly at `bun run test`; a bump is a conscious edit. |
| Caller reuses/zeroes a returned buffer | Outputs are copies; a test mutates a result and re-runs. |
| Randomness: wrapper has none | Seeds/messages come from the caller (`Random` in slice 2). A test replaces `crypto.getRandomValues` with a throwing stub and runs all three operations, proving the primitive can never fall back to it (Hermes has none). |
| Hermes is slower than the proxy | The gate (≤ 100 ms p95, keygen + decaps) is measured, not assumed; failure → eval fallback is a native Expo module (eval §5 item 7), a last resort that reintroduces a second implementation. Slice 2 does not start before the owner records the device p95. |
| Metro cannot resolve the new package | The Release e2e (`bun run e2e:mobile`) fails at the build; also checked by `expo export` (Execution step 6). |
| Dev harness runs in a release build | Not reachable: call guarded by `__DEV__`; a wiring-guard test asserts the call site is inside the `__DEV__` branch (pattern: `apps/mobile/test/push-wiring-guards.test.ts`). |

### Tests

Red before green (AGENTS §9): write each test file first against a stub `kem.ts` that throws "not implemented" (or the missing import), show it failing on the **assertion** where possible (for the ACVP and cross-check files the red is the unimplemented export; state that honestly in Execution), then implement.

1. **`kem.test.ts`** — behaviour at the wrapper's boundary:
   - sizes: pk 1184, sk 2400, ct 1088, ss 32; keygen is deterministic for a fixed seed and differs for another;
   - encaps → decaps round-trip equals the shared secret (20 random seeds/messages from a seeded PRNG in the test, never `Math.random`);
   - each wrong length/type for each argument → `KemError` (table-driven);
   - bad-modulus pk (set the first coefficient to 0xFFF = 4095 ≥ q) → `KemError`; a pk one byte short/long → `KemError`;
   - corrupted ct and wrong sk → no throw, secret differs from the real one, and is deterministic (implicit rejection);
   - returned buffers are copies;
   - the throwing-`getRandomValues` test above.
2. **`kem-acvp.test.ts`** — NIST ACVP-Server ML-KEM-768 (FIPS 203 final; the same JSON files the CAVP uses: `ML-KEM-keyGen-FIPS203` and `ML-KEM-encapDecap-FIPS203`, parameter set `ML-KEM-768`), a **committed, trimmed** copy in `vectors/mlkem768-acvp.json`:
   - **keyGen:** `d`, `z` → `ek`, `dk`, compared byte for byte (`seed = d ‖ z`). The pk and sk must equal exactly;
   - **encapsulation:** `ek`, `m` → `c`, `k` byte for byte;
   - **decapsulation:** `dk`, `c` → `k`, including the ACVP "decapsulation-failure" / modified-ciphertext cases (implicit rejection, which pin the secret);
   - non-vacuity: the test file asserts the vector counts (≥ the committed numbers) so an empty JSON cannot pass; a mutation check — flip one byte of an expected value in memory — proves the comparison fails (a `expect(() => …).toThrow` on a deliberately wrong copy).
   - **Provenance is verified, not remembered:** the executor downloads the ACVP files from `github.com/usnistgov/ACVP-Server` (`gen-val/json-files/ML-KEM-keyGen-FIPS203/` and `ML-KEM-encapDecap-FIPS203/`, `prompt.json` + `expectedResults.json`) into an own empty directory under `.tentacle/tmp/pq-kem-primitive/` (downloaded data is untrusted: parse with Bun JSON only, never execute), trims to the ML-KEM-768 groups, and records the upstream commit hash and file SHA-256 in `vectors/README.md`. **If the files cannot be fetched, STOP and ask the orchestrator** — do not hand-copy vectors from memory and do not substitute self-generated ones (self-generated vectors would pin regressions, not correctness; eval §3).
3. **`kem-bun-crosscheck.test.ts`** — Bun's native WebCrypto ML-KEM-768 as the independent implementation; **tests only** (the wrapper never imports it). Skips with a thrown, named error — not a silent skip — if `crypto.subtle` lacks `ML-KEM-768` (Bun ≥ 1.4.3 is required, so a missing algorithm is a broken environment):
   - noble keygen(seed) → pk; Bun `importKey("raw-seed", seed)` → exported `raw-public` equals pk;
   - Bun `decapsulateBits` of noble's ciphertext equals noble's shared secret (noble → Bun);
   - Bun `encapsulateBits` against noble's pk → noble `kemDecapsulate` equals Bun's key (Bun → noble);
   - 10 distinct seeds. The exact WebCrypto call shapes are in the eval's Repro (`docs/eval/relay-pq-kex.md:262-268`); the executor re-runs that snippet first, since the API names (`raw-seed`, `raw-public`) are verified only on Bun 1.4.3.
4. **`apps/mobile/test/kem-timing.test.ts`** — `measureKem` with a fake clock and fake kem: percentile definition (nearest-rank, boundaries p95 of 1, 2, 20, 100 samples), warm-up runs excluded, keygen and decaps each timed per iteration and `total = keygen + decaps` per iteration, budget flag at 100 ms exactly (≤ ok, > OVER), `formatKemTiming` line shape, a throwing kem propagates (never a silent zero). Plus the wiring guard: `App.tsx` calls the harness only under `__DEV__`, and imports it statically.
5. **Existing guards that must stay green:** `bundle-node-free.test.ts` (the `./kem` subpath is followed), `bun run typecheck` (the mobile tsconfig includes the new files).
6. **Non-vacuity by mutation** (AGENTS §9), recorded in Execution: (a) change one constant in `kem.ts` (e.g. return `sharedSecret` from the wrong half) → ACVP and cross-check fail; (b) drop the modulus check → the bad-modulus test fails; (c) loosen a length check to `<` → the table test fails.

### Gate (this slice)

- **(a) Metro bundles the dependency.** `bun run e2e:mobile` (the 2-sim gate, Release build) green with the static import in place; plus, as the narrow cheap proof during iteration, `cd apps/mobile && bunx expo export --platform ios --output-dir <dir under .tentacle/tmp/pq-kem-primitive/>` succeeds and the emitted Hermes bundle contains an ML-KEM symbol (e.g. a `grep -c` of a noble-specific string such as `ML-KEM` in the JS bundle before bytecode, if the export keeps it; otherwise the e2e result is the proof — record which).
- **(b) Hermes timing, simulator.** Dev build on the simulator, harness run (50 runs, 5 warm-up), the log line pasted in Execution. The simulator runs Hermes on the Mac's CPU: it proves the harness works and gives an **upper-fidelity-lost** number, not the device number; label it as such.
- **(c) On-device p95 ≤ 100 ms (owner step; the merge does NOT wait for it, slice 2 does).** Exact steps for the owner, to be copied into Execution by the executor:
  1. On the Mac, build the dev client for a real iPhone (Debug config): `cd apps/mobile && bunx expo run:ios --device` and choose the phone (an iPhone as old as the app's minimum iOS 18.0 supports, ideally the oldest one owned).
  2. Start Metro for the dev client (`bunx expo start --dev-client`) and open the app on the phone; the harness runs once at launch under `__DEV__` and writes one `kem-timing …` line to the app log.
  3. Read the log through Settings → the app-log export (or the Xcode device console, filter `kem-timing`). Repeat 3 launches (a cold launch each; keep the phone unplugged from low-power mode: Low Power Mode throttles the CPU and must be OFF).
  4. Pass: `total p95 ≤ 100` in every launch. Record the three lines and the phone model + iOS version in the Review (no serial numbers, no names).
  5. If it is OVER: do not start slice 2; the fallback is the native-module path (eval §5 item 7), an owner decision.
- `bun run check` green against the lint baseline (clean); `bun run test` baseline unchanged (five opt-in skips).

### Orchestrator decisions

Taken under the owner's delegation (none weakens a §7 trust rule; all are the recommended option):
1. **Exact pin `0.7.1`**, not a range — matches how `transport` pins every `@noble/*`; an update is a deliberate edit gated by ACVP + cross-check. *(Recommended.)*
2. **Wrapper at `@tentacle/transport/kem`, a new subpath export, `index.ts` untouched** — same seam as `noise`/`push`; keeps crypto out of the barrel. *(Recommended over re-exporting from `noise.ts`, which would mix a second primitive into the file that must stay "Noise only".)*
3. **Bun native ML-KEM only in tests** (eval Q2 owner-approved 2026-11-30): never a runtime second implementation.
4. **Timing harness lives in the app, `__DEV__`-only, statically imported** — so the Release e2e proves the Metro bundle. *(Recommended over a throwaway script outside the graph, which would prove nothing about Metro.)*
5. **ACVP vectors are fetched from NIST, trimmed, with recorded provenance; no fallback to self-generated vectors.**
6. **Encapsulation-key (modulus) check lives in the wrapper if noble 0.7.1 does not enforce it** — slice 2's DoS argument (eval §5 item 2) relies on it.
7. **No changelog fragment** (nothing user-visible until slice 2).

### Owner questions

None blocking. (Owner step, non-blocking for merge: the on-device p95 in Gate (c).)

## Execution

*— claude-sonnet-5-5, 2026-12-03*

**State: PARTIAL. The NIST ACVP slice is not done, so claim 2 (FIPS 203 vectors) is unproven. Do not merge as complete.**

### Open items

1. **ACVP vectors (Files 6 and 8, Tests 2).** Fetching them was not possible: `gh api repos/usnistgov/ACVP-Server/…` and `curl https://api.github.com/…` both stopped at «This command requires approval», which nobody could grant in this run. Per Tests 2 the step stopped: no hand-copied or self-generated vectors; `kem-acvp.test.ts`, `mlkem768-acvp.json` and the README section do not exist. Needed: someone allows the download, or puts the four files (`prompt.json` + `expectedResults.json` for `ML-KEM-keyGen-FIPS203` and `ML-KEM-encapDecap-FIPS203`) with the upstream commit hash under `.tentacle/tmp/pq-kem-primitive/`.
2. **Gate (b), simulator Hermes timing: not run.** It needs a Debug build; this run was allowed only the Release e2e script. No timing number exists yet.
3. **Gate (c), on-device p95: owner step** (below).
4. **Full 2-sim `e2e:mobile`: not run**, one flow only.

### Repro and load-bearing check (holds)

Before: no `packages/transport/src/kem.ts`, no `@noble/post-quantum` in `package.json`. After `bun add -E @noble/post-quantum@0.7.1`, a scratch script (`.tentacle/tmp/pq-kem-primitive/load-bearing.ts`) replaced `crypto.getRandomValues` with a throwing stub, then ran `ml_kem768.keygen(new Uint8Array(64).fill(7))`, `encapsulate(pk, new Uint8Array(32).fill(9))`, `decapsulate`, and `encapsulate` on a pk whose first coefficient was 0xFFF:

```
1184 2400 1088 32 true
bad ek refused: ML-KEM.encapsulate: wrong publicKey modulus
```

`bun.lock`: +3 lines, only `@noble/post-quantum` (deps ciphers/curves/hashes 2.4.0); one copy of each noble package.

### As built

- `packages/transport/package.json`: exact pin and `./kem` export. `src/kem.ts`: the wrapper.
- noble 0.7.1 **does** enforce the modulus check, so the wrapper only turns its throw into `KemError`. noble also refuses a secret key with a bad key hash; that becomes `KemError` too (not in the plan's list; tested).
- `test/kem.test.ts` (22) and `test/kem-bun-crosscheck.test.ts` (3). Red against a throwing stub: `0 pass, 10 fail, 1 error` (the errors are the stub's «not implemented», not property assertions; the `refusals` block failed at load). Green: 25/25.
- `apps/mobile/src/kem-timing.ts`, `kem-timing-expo.ts`, `App.tsx` (static import, one `__DEV__` effect), `test/kem-timing.test.ts`. Red against a zero-returning stub: `0 pass, 12 fail`. Green: 12/12.

### Drift from Implementation

- The app log takes no free text (fields are capped at 24 characters), so the probe logs **structured fields** (`kemTimingFields`): `… info timing probe=kem-timing runs=50 keygenP50=… keygenP95=… decapsP50=… decapsP95=… totalP95=… budget=100 verdict=ok|OVER`. `formatKemTiming` exists and is tested, but the wiring does not call it. Nothing goes to the console, so owner step 3 uses the app-log export, not the Xcode console.
- The probe starts 3 s after mount: it blocks the JS thread while it measures.
- `changelog.d/pq-kem-primitive.added.md` was written on the spawn instruction, although the header and decision 7 say none. The orchestrator may delete it.
- `TODO.md` untouched (spawn instruction), against Files 11.

### Mutations (each reverted)

| Mutation | Result |
|---|---|
| (a) `sharedSecret` taken from the ciphertext | 3 fail: cross-check «we encapsulate, Bun decapsulates», round-trip, no-`getRandomValues`. ACVP half not checkable (open item 1). |
| (b) modulus refusal replaced (the wrapper encapsulates to an all-zero key instead of throwing) | 3 fail: the three bad-coefficient tests |
| (c) length check `!==` → `<` | 5 fail: every «any length but N» test |
| `__DEV__` guard removed in `App.tsx` | 1 fail: wiring guard |

The «returned buffers are copies» test pins the behaviour, but noble already returns fresh buffers, so it was not shown to fail without `.slice()`.

### Gate

- Covering tests (`kem`, `kem-bun-crosscheck`, `kem-timing`, `bundle-node-free`): 39 pass, 0 fail. `bun test scripts/test`: 345 pass, 0 fail. `biome check` on the changed files: clean. `tsc -p apps/mobile --noEmit`: clean. Full `bun run check`: left to the orchestrator.
- (a) `expo export --platform ios --no-bytecode`: succeeded; the JS bundle holds noble's `wrong publicKey modulus`.
- (a) Release build on the simulator, `scripts/e2e-gate.sh <udid> --only 01-shell`, run `1796287798654`: `01-shell PASS 52 s` / `GATE PASS — 1 passed, 0 failed, 0 known-bug, 0 quarantined (of 1; 52 s)`. No red run on the base commit: this slice changes no behaviour a flow can observe.

### Owner step: on-device p95 (does not block this merge; blocks slice 2)

1. `cd apps/mobile && bunx expo run:ios --device`, choose the phone (ideally the oldest one on iOS ≥ 18.0).
2. `bunx expo start --dev-client`, open the app; the probe runs once, 3 s after launch.
3. Wait a few seconds, then Settings → Export logs; find `probe=kem-timing`. Do 3 cold launches with Low Power Mode OFF.
4. Pass: `totalP95` ≤ 100 (`verdict=ok`) in every launch. Record the three lines, phone model and iOS version in Review.
5. If OVER: do not start slice 2; the native-module fallback (eval §5 item 7) is an owner decision.

## Review

*— (empty until executed)*

## Review

*— claude-opus-5-5, 2026-12-03* (Claude-family reviewer, fresh context; the plan author is Sonnet, so blind spots may be shared. The task is contained, so this is acceptable.)

**Verdict: REQUEST-CHANGES.** There is no code defect. Two things block merge: the ACVP vectors are missing, and the full e2e gate is unreliable.

1. **The ACVP half of the plan is missing** (Tests 2, Files 6 and 8). `kem-acvp.test.ts`, `vectors/mlkem768-acvp.json` and the README section do not exist. FIPS 203 correctness of `kem.ts` rests only on the Bun native cross-check. Execution says so honestly. The primitive is correct today because noble matches Bun, but the plan's claim 2 is unproven. Needed: fetch the NIST files, or the owner explicitly waives ACVP for this slice.
2. **The full e2e gate on this branch is GATE FAIL**, run `1796289149703`: `52 passed, 24 failed, 7 quarantined (of 84; 5724 s)`. The failures are the pair-dependent flows (05, 12-20, 08b/c, 09-16, 33, 34-workflows). Re-running `05-daemon-down` alone is GATE PASS, run `1796295038524`, so these look like environment or pair flakiness. I could not run the same full gate on `main` to confirm, so the red-before-green baseline is not done. I did not diagnose the 24 flows beyond that one rerun.
3. **Decision 7 is contradicted.** `changelog.d/pq-kem-primitive.added.md` exists although nothing is user-visible yet. Execution flags it; delete it. `TODO.md` status mark is also missing (Files 11).

**Gate:** `kem`, `kem-bun-crosscheck`, `kem-timing` and `bundle-node-free` give 39 pass, 0 fail. `bun run lint` is clean and `bun run typecheck` is clean. I did not run the full `bun run test`.

**Mutations (each reverted; tree clean):**

| Mutation | Result |
|---|---|
| drop the message check | 2 fail |
| drop the `instanceof` check | 5 fail |
| decaps catch no longer a `KemError` | 1 fail |
| encaps catch no longer a `KemError` | 3 fail |
| warm-up kept in the stats | 2 fail |
| budget exclusive | 1 fail |
| percentile uses `floor` | 3 fail |
| drop `.slice()` on the keygen outputs | 0 fail |

The `.slice()` mutation survives. The "returned buffers are copies" test is vacuous, because noble already returns fresh buffers. It is a low-severity nit.

**Attacks tried:**
- Implicit rejection against Bun native: 200 random single-bit-flipped ciphertexts. Noble's secret equals Bun's in 200 of 200 cases (script `reject.ts`, kept in the scratch folder). Nothing found.
- Randomness fallback: `crypto.getRandomValues` is replaced by a throwing stub and the primitive never reaches it. Holds.
- Privacy grep over the diff for owner IPs, user names, hosts and key paths: nothing found. The `grep` for `/Users/`, `gmeghnag`, IPs and `.pem` in `git diff main...HEAD` was empty.
- Dev harness reaching a Release build: the call sits inside `if (__DEV__)`. The Release build, as the e2e gate installs it, still bundles the noble dependency, so gate (a) holds.
- `bun.lock` adds only `@noble/post-quantum`, and the other noble packages stay at 2.4.0 (one copy each). Holds.

**Executor:** DeepSeek stopped honestly at the unfetchable vectors rather than inventing them, which is correct. It reported the drift in the app-log fields and the extra changelog file faithfully.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-03*

- **Review 1 (ACVP missing): FIXED.** The orchestrator put the four NIST files under `.tentacle/tmp/pq-kem-primitive/acvp/` (commit `c719d09…`, hashes in `vectors/README.md`). A scratch script trimmed them to ML-KEM-768 (25 keyGen, 25 encapsulation, 10 decapsulation, 10+10 key checks) into `test/vectors/mlkem768-acvp.json`; `test/kem-acvp.test.ts` (7 tests) compares byte for byte. Green: `kem-acvp` 7/7; with `kem` and `kem-bun-crosscheck` 32/32. Red: there is no independent stub run; non-vacuity by mutation instead (each reverted):

| Mutation in `kem.ts` | Result |
|---|---|
| `sharedSecret` taken from the ciphertext | encapsulation test fails (6 pass, 1 fail) |
| decapsulation output reversed | decapsulation test fails |
| keygen seed reversed | keyGen test fails |

  Beyond the plan, the encapsulation/decapsulation key checks are included: failing vectors must give `KemError` (5 of 10 each).
- **Review 2 (full e2e gate red, 24 pair flows): not changed, not a code defect.** The slice changes no behaviour a flow can observe; the rerun of `05-daemon-down` was GATE PASS. I did not rerun the full gate (the Mac allows one build at a time and it takes ~95 min). The red-before-green baseline on `main` is still not done: orchestrator or owner decision.
- **Review 3 (changelog, TODO): PARTIAL.** `changelog.d/pq-kem-primitive.added.md` deleted. `TODO.md` has no item for this slice, so no mark was added (new TODO items need the owner's yes).
- **Nit (`.slice()` test vacuous): left.** noble already returns fresh buffers; the test stays as a pin only.

### Round 2

*— claude-opus-5-5, 2026-12-03*

**Verdict: PASS.** Review 1's ACVP finding is fixed and the changelog fragment is gone.

- ACVP vectors: committed keyGen entries match the NIST source files in scratch byte for byte (25/25, script `verify.ts`). The other four groups were not re-compared. `kem-acvp` is 7/7.
- Mutations (all reverted, tree clean): shared secret taken from the ciphertext, decaps output reversed, keygen public key reversed, and each key-check `KemError` replaced by a plain `Error`. Every one fails exactly 1 ACVP test.
- `bun run lint` is clean and `bun run typecheck` is clean. The changelog fragment is deleted. The `TODO.md` mark is skipped, which is acceptable because no item exists.
- Open, not a code defect: no full e2e gate run on `main` for the baseline. The orchestrator should rerun the full gate at merge.
- Nit: the "not vacuous" ACVP test only compares a flipped copy and never exercises `kem.ts` (low value; the real mutations above prove non-vacuity).

### Owner step result: on-device p95 (Gate (c)) — PASS

*— claude-opus-5-5 (orchestrator), 2026-12-03, numbers read by the owner on the phone*

iPhone 12 Pro (A14), iOS 18.3.1, Low Power Mode off. Measured with a standalone Release probe app (Hermes, `__DEV__` false) built from the same `kem.ts` and `measureKem` (50 runs, 5 warm-up, `expo-crypto` randomness), installed beside the beta instead of a dev build of the app, because a dev client shares the app's bundle id and would have replaced the TestFlight install on the owner's only iPhone. Six cold launches (3 on Wi-Fi, 3 on cellular: the work is CPU-only, so the network does not matter):

| Launch | keygen p50 / p95 | decaps p50 / p95 | **total p95** (max) | verdict |
|---|---|---|---|---|
| 1 | 9.3 / 9.5 | 12.9 / 13.2 | **22.5** (23.5) | ok |
| 2 | 9.3 / 9.6 | 12.9 / 13.4 | **22.9** (23.8) | ok |
| 3 | 9.3 / 9.5 | 12.9 / 13.3 | **22.7** (23.4) | ok |
| 4 | 9.3 / 9.5 | 12.9 / 13.3 | **22.7** (23.3) | ok |
| 5 | 9.3 / 9.5 | 12.9 / 13.3 | **22.7** (23.5) | ok |
| 6 | 9.3 / 9.6 | 12.9 / 13.3 | **22.8** (23.4) | ok |

All ms. **total p95 ≤ 22.9 ms against the 100 ms budget (4.4× margin): slice 2 (`feat/e2e-pq-kex`) may proceed.** A Debug dev build would add dev-mode overhead; the Release number is what users run.
