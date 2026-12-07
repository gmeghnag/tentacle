# feat/push-psk — A shared secret (HPKE AuthPSK) on pushes and Live Activities

> **Status:** implementation (APPROVED 2026-12-04: the owner delegated the details and no §7 trust rule is weakened)
> **Branch:** `feat/push-psk`
> Type: feat · **Size:** L · **Blast:** load-bearing · **Suited:** strong executor; mandatory fresh-context Opus review
> **Changelog:** `changelog.d/push-psk.security.md`

Slice 3 of 3 from `docs/eval/relay-pq-kex.md` (§2b). Slice 2 (`feat/e2e-pq-kex`) is on `main`.

## Context

*— claude-opus-5-5, 2026-12-04*

**Problem.** Pushes and Live Activity states are sealed with X25519 only (HPKE Auth mode, `packages/transport/src/push-seal.ts:120`). Someone who records them at the relay or at Apple today could read them later with a quantum computer.

**Goal.** Mix a 32-byte secret (the **PSK**) into every seal. The phone makes it and sends it once, over the hybrid channel from slice 2. The seal then stays private if **either** X25519 **or** that channel's ML-KEM holds.

**What does not change.** Sizes, padding, the relay, pairing, and who may send a push. No re-pairing. Old pushes that were already recorded are not protected.

**Live Activities today.** The daemon seals them and `LACore` can open them, but no shipped Swift view does. `openActivityState` is called only by tests (`PushCoreTests.swift:408,432,450`), and nothing in `apps/mobile` imports ActivityKit. So that half is proven by vectors, not on a device.

**Repro** (2026-12-04, `.tentacle/tmp/push-psk/`). The capability is missing today:

```
packages/transport/src/push-seal.ts:120   const MODE_AUTH = 0x02;                 (the only mode)
packages/transport/src/push-seal.ts:194   psk_id_hash  ← EMPTY
packages/transport/src/push-seal.ts:197   secret       ← EMPTY
packages/protocol/src/push.ts:514-518     register params: token, env, key        (no psk)
```

Prototype `seal.ts` is an AuthPSK sealer that uses nothing from `src/`: X25519 and HMAC come from `node:crypto`, ChaCha20-Poly1305 from noble. Run in Auth mode, it matches the published RFC block already in `push-v1.json`:

```
$ bun seal.ts
control A.2.3 ct equal: true key equal: true
{…,"enc":"57db4b35…d421","ct":"0adc16929cb1a08a28c86aebf0418953057452e384"}      (mode 3)
```

Its core, so the executor can rebuild it (`le` = LabeledExtract, `lx` = LabeledExpand, from RFC 9180 §4):

```ts
const prk = le(KEM, E, "eae_prk", cat(dh(skE, pkR), dh(skS, pkR)));
const ss = lx(KEM, prk, "shared_secret", cat(enc, pkR, pk(skS)), 32);
const ctx = cat(Uint8Array.of(mode), le(HPKE, E, "psk_id_hash", pskId), le(HPKE, E, "info_hash", info));
const secret = le(HPKE, ss, "secret", psk);          // mode 2: psk = pskId = empty. mode 3: both set
const key = lx(HPKE, secret, "key", ctx, 32), nonce = lx(HPKE, secret, "base_nonce", ctx, 12);
```

**Not proven here:** running Swift and downloading the RFC both needed an approval this session did not have. Gate G1 below covers both.

## Implementation

*— claude-opus-5-5, 2026-12-04*

### Load-bearing assumption

**CryptoKit opens RFC 9180 AuthPSK for our exact suite.** The phone has no other way to decrypt.

- **Known:** the initializer is in the installed iOS SDK: `HPKE.Recipient.init(privateKey:ciphersuite:info:encapsulatedKey:authenticatedBy:presharedKey:presharedKeyIdentifier:)` (`CryptoKit.swiftinterface:695`). It is a sibling of the one used today (`PushOpen.swift:106-117`).
- **Not known:** that it gives the RFC's bytes.

**Gate G1 — the first step, before any product edit.** In `PushCoreTests`, open the published RFC 9180 A.2.4 vector (Appendix A.2, AuthPSK) with that initializer, using `bun run test:swift`. Fetch the vector from rfc-editor.org. Run `seal.ts` on the same inputs: its `enc` and `ct` must equal the published ones, which also catches a copying mistake. **If G1 fails, or Swift or the RFC is unavailable: STOP and report.** Never invent or recall the vector bytes.

### Preconditions

- **The PSK can only arrive over the new channel.** `device/push_register` is refused unless the principal is `device` (`packages/daemon/src/connection.ts:751-752`). That principal is created only after a finished handshake (`packages/daemon/src/device-accept.ts:186-241`). The handshake is v3 with no fallback (`docs/feat/e2e-pq-kex.md`, decisions 1 and 6).
- **One key id per computer.** `pushKeyId` hashes the computer's public key (`push-seal.ts:231-235`). All project records of one computer share it, so they share one PSK.
- **The relay reads the outer envelope and hangs up on one it cannot parse.** See the trap below.
- **The shared Keychain group already works** for the app and the extension (`apps/mobile/src/secure-kv.ts:49-66`, `PushDirectory.swift:140-177`). The extension reads an item by name, so one more item needs no new entitlement.
- **The app does not log the facts** it registers (`apps/mobile/src/push-trace.ts:110-125`). The daemon's audit line carries only the id and the environment.
- **A pod never has push** (`packages/daemon/src/session-host.ts:940-943`). Unchanged, so no PSK ever reaches a pod.

**Trap found: the eval's "bump the envelope `v`" would cut phones off.** `v` is `z.literal(1)` in the schema the relay parses (`packages/protocol/src/push.ts:301`, `relay.ts:335`). On a frame that does not parse, the relay closes the daemon's control socket with 1008 (`apps/relay/src/server.ts:653-656,932`). So one `v: 2` push would drop that computer's relay link, and every later push would do it again. See decision 1.

**Second trap: skipped records are silent.** `push-store.ts` promises one audit line per skipped file, but nothing reads `.skipped` (no match in any `packages/*/src`). After this upgrade every old record is skipped, so that line becomes necessary.

### Design

1. **Seal (`push-seal.ts`).**
   - Mode becomes `0x03`. `psk` goes into `secret`, and `psk_id` into `psk_id_hash`.
   - `psk_id` = the key id's bytes. The PSK must be exactly 32 bytes, else `bad-key`.
   - `info` becomes `tentacle-push/2` and `tentacle-la/2`.
   - The public calls take a named pair, `recipient: { publicKey, psk }`, because two bare 32-byte arguments are easy to swap.
   - The PSK is **required** in the types. Auth mode leaves `src/` and lives on only in a test reference.
2. **Wire.** `device/push_register` gains a required `psk`: 43 base64url characters that decode to exactly 32 bytes. `live_activity_register` does not change; it uses the same PSK.
3. **Daemon store.** `PUSH_RECORD_VERSION` becomes 2, and `psk` is stored in the same 0600 file. A v1 record is skipped, never upgraded and never sealed for in the old mode. The next registration replaces it.
4. **Daemon seal.** Both notifiers pass the PSK. `pushKeyOf` becomes `pushRecipientOf`, returning `{ key, psk }` from **one** read, so a key and a PSK from two different registrations never mix.
5. **Daemon audit.** `serve.ts` reports each skipped file once per process: `push-skipped <id8> <reason>`.
6. **Phone: one Keychain item per computer,** `tentacle.push.psk.<kid>` = `{ v: 1, psk }`, in the shared push group, class `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`. A new pure module `push-psk.ts` owns it:
   - `ensurePushPsk(kid)` returns the stored value, or creates one. It then reads the item back, and a mismatch throws.
   - All work on one kid is queued. Two project links coming up together must not make two PSKs.
   - A read **error** throws (the phone may be locked). Only "absent" or garbage creates a new one. An unknown `v` throws and is never overwritten.
7. **Phone: save first, register second.** `readPushFacts` takes the computer's key, ensures the PSK, and returns it in the facts. Nothing is sent unless the extension can already read it.
8. **Phone: fingerprint.** `pushFactsHash` adds a short tag, `b64url(SHA-256("tentacle-push-psk-tag/1" ‖ psk))[0..12]`. The raw PSK stays out of that string, because the string is copied into the computer's own record (`computer-store.ts:124-126`).
9. **Phone: opening.** After the directory names a peer for the envelope's kid, read that kid's PSK and open. No PSK → the placeholder. The same rule applies in three places: the extension (`PushPipeline.swift`), the tap/answer path (`notification-action.ts`, through `readAnswerMaterial`), and `LACore`.
10. **Phone: cleanup.** After `rewritePushDirectory` writes, delete the PSK of every kid that was in the old directory and is not in the new one. Skip this if any record is `broken`, because an unreadable record is not a removed one. Use the same per-kid queue.

**One shared truth:** `push-seal.ts` defines the crypto, and the vector files pin both the TypeScript and Swift sides.

### Files

Work in this order. One branch and one merge: half of it would turn every banner into a placeholder.

**S1 — crypto**
1. `packages/transport/src/push-seal.ts` and its header comment.
2. `packages/transport/test/support/hpke-reference.ts` (new, from `seal.ts`).
3. `packages/transport/test/push-seal.test.ts`.
4. `test/vectors/push-v1.json` → `push-v2.json` and `la-v1.json` → `la-v2.json` (`git mv`): add the A.2.4 block, keep A.2.3 for the reference, and regenerate our own blocks with the reference. Update `vectors/README.md`.

**S2 — protocol, daemon, cli**
5. `packages/protocol/src/push.ts` (params; comment on why `v` stays 1) and `protocol.d/push-psk.md` (new). Never edit `PROTOCOL_VERSION`.
6. `packages/daemon/src/push-store.ts`, `session-host.ts` (`registerPush`), `push-notifier.ts`, `live-activity-notifier.ts`.
7. `packages/cli/src/serve.ts` (`:396-411` audit, `:534-541` recipient). `packages/client/src/remote-client.ts` passes params through: comment only.

**S3 — app, TypeScript**
8. `apps/mobile/src/push-psk.ts` (new), `push-registration.ts`, `push-expo.ts`, `push-manager.ts`, `push-trace.ts` (facts per computer), `App.tsx:346` (wiring).
9. `push-directory-expo.ts` (cleanup, answer material), `notification-action.ts` (`PinnedComputer.psk`).
10. Comment in `live-activity-action.ts`; its opener is injected and gets the PSK through `LaPinnedKey`.

**S4 — app, Swift**
11. `targets/notification-service/PushCore/PushOpen.swift`, `PushDirectory.swift` (item name and parse), `PushPipeline.swift`. The widget's copies are symlinks, so they need no edit.
12. `targets/live-activity/LACore/LACore.swift`; `PushCoreTests.swift` and the comment in `Package.swift`.

**S5 — the rest**
13. `apps/mobile/e2e/notify-steps.ts`, `push-steps.ts`, `run.ts`: the harness makes a PSK and registers with it.
14. `SECURITY.md:54` (one clause) and `changelog.d/push-psk.security.md`.

Regenerate `packages/protocol/schema/protocol.json` if the drift test needs it; the orchestrator regenerates it again at merge.

**Not touched:** `apps/relay`, envelope `v`, the push directory's version, the QR, the device store, size buckets, the plaintext format.

Changelog text: "**Notifications are now sealed with a post-quantum-protected secret.** The iPhone sends each computer a random secret over the hybrid channel, and every notification is sealed with it as well as with X25519. Update the app and tentacle together, then open the app once while connected to each computer so notifications resume; no new pairing is needed." Do not claim post-quantum authentication.

### Failure modes

| Failure | What happens |
|---|---|
| New daemon, v1 record on disk | Skipped, one `push-skipped` line, no push. Opening the updated app fixes it. Never a push in the old mode. |
| Old app ↔ new daemon, or the reverse | Clean `VersionMismatch` at `initialize` (the `protocol.d` note). |
| Old daemon pushes to the new app, or the reverse | Does not open → placeholder, no buttons. |
| Old and new daemon share one config folder | The old one skips v2 records and the new one skips v1. The phone's next registration decides. |
| Relay not redeployed | Works: the envelope's shape is unchanged. |
| PSK lost on the phone | Placeholder until the next link-up makes a new one. The tag changes, so it registers again. |
| PSK lost on the computer (file deleted) | No push. The next app launch registers again, as today. |
| App killed between saving and registering | The same PSK is used at the next launch. |
| Registration fails after a new PSK was saved | Row shows `failed` and the next connect retries. Until then: placeholder. |
| Two project links come up at once | One queue per computer → one PSK, sent twice. |
| Phone locked, Keychain read fails | Throws → `failed`, retried. The PSK is never replaced. The extension shows the placeholder. |
| Short or missing randomness | Throws before anything is saved or sent. |
| Computer removed, then paired again | The PSK is deleted, then a new one is made. The queue stops the delete from hitting the new one. |
| `devices reset` (new computer key) | New kid → new PSK; the old item goes at the next directory write. |
| Wrong, short or non-canonical `psk` on the wire | `InvalidParams`; nothing is written and the value is not echoed. |
| Hostile relay moves a push between computers, or an activity between slots | Tag failure, as today (`aad` unchanged). |
| Push replayed as an activity | Tag failure (different `info`). |
| Phone has the PSK but the sender is forged | Tag failure: the sender's static key is still required. |

### Tests

Each new test is shown red on its own assertion, then green. For the red state, add the new signatures first and ignore the PSK inside.

1. **Reference is right:** it reproduces A.2.3 (Auth) and A.2.4 (AuthPSK) byte for byte.
2. **Ours is right:** A.2.4 both ways, and our seal equals the reference on our own `info`/`aad`/padding for every bucket.
3. **The PSK matters:** a different PSK, `psk_id` or mode does not open. A reference Auth-mode blob with otherwise correct inputs is refused, for both push and activity.
4. **Sender still matters:** the right PSK with the wrong sender key does not open.
5. **PSK length:** 0, 16, 31 and 33 bytes → `bad-key`, on seal and on open.
6. **Sizes:** the worst-case push plus the relay's `aps` is still ≤ 4096 bytes. What the daemon sends still parses as envelope `v: 1` (pins the trap).
7. **Wire:** `psk` is required; bad lengths, a bad alphabet and a non-canonical last character are refused, and the error text does not contain the value.
8. **Store:** v2 round trip at mode 0600. A v1 file is skipped with its bytes unchanged, and registering replaces it. Delete and forget rules are unchanged.
9. **Daemon:** `push-hook` and `serve-push` run end to end, and the delivered push opens only with the registered PSK. A v1 record sends nothing and gives exactly one audit line after two pushes. The PSK never appears in any audit line.
10. **Activity:** the sealed state opens with the registered PSK. Re-registering between two sends uses the new key and PSK together.
11. **`push-psk.ts`:** created once and then stable; two calls at once → one value; read error → throws and writes nothing; unknown `v` → throws, bytes unchanged; garbage → replaced; read-back mismatch → throws; different kids → different PSKs.
12. **Registration:** the save happens before the send (recorded order). A changed PSK registers again; the same one sends nothing. The raw PSK is not in the fingerprint, the computer record or the app log.
13. **Cleanup:** Remove deletes the PSK. Removing one of two projects of a computer keeps it. A `broken` record or a refused directory write deletes nothing. Remove and re-pair together leave a working PSK.
14. **Answer path:** a tap opens with the right PSK. A missing or wrong PSK → refused, and no answer is sent.
15. **Swift** (`bun run test:swift`): A.2.4; every push and activity vector; wrong, missing and short PSK → placeholder. Extend `testReadsOnlyTheSharedNotificationItems`: an unknown kid reads only the directory; a known kid also reads only its own PSK item.
16. **Guards stay green:** `app-config`, `push-wiring-guards`, `pairing-guards`, `push-contract`, `bundle-node-free`, `json-schema`.

**Mutations to record** (each must break a test, then revert): ignore `psk` in `secret` (2, 3) · mode back to `0x02` (2, 3) · empty `psk_id` (2) · swap `publicKey` and `psk` (2) · accept v1 records (8) · envelope `v: 2` (6) · drop the per-kid queue (11) · register before saving (12) · raw PSK in the fingerprint (12) · delete despite a `broken` record (13) · Swift falls back to the old initializer (15).

**Gates:** G1 first. Then `bun run check`, `bun run test:swift`, and simulator flows 22 and push-placeholder.

**Owner step at release** (not a merge gate): install the new app build and restart every daemon together, open the app once per computer, then check one real banner and one Approve on the iPhone. A Simulator run does not prove the extension on a locked phone.

#### Orchestrator decisions

All are the recommended option. None weakens a §7 trust rule.

1. **The outer envelope and activity `v` stay 1** (differs from the eval and is safer). *Why:* the shape is the same, and changing it would make the deployed relay drop daemons, or force a two-version relay rollout. The new mode and `info` already make old and new unable to open each other. *Cost:* a skewed pair shows a placeholder instead of naming the version, which the phone did not show before either.
2. **One Keychain item per computer, not a field in the directory.** *Why:* the directory is rebuilt on every change, so a secret inside it could be lost in a race. The directory's version also stays 1.
3. **`psk_id` = the key id.** *Why:* the RFC requires it to be non-empty, and this one already names the computer.
4. **Same PSK for pushes and activities.** *Why:* `info` already separates them, as with today's shared keys.
5. **No rotation, and no old PSK kept.** *Why:* it changes only when lost or removed, and then the old one is gone. *Cost:* a leaked PSK stays valid until Remove; reading pushes still also needs the X25519 key.
6. **Clean break:** no Auth-mode fallback and no optional field. *Why:* a fallback is a downgrade path, and the app is unpublished.
7. **Not split.** TypeScript and Swift cannot ship apart.
8. **Post-quantum authentication stays out** (eval slice 4).

**Follow-up for the orchestrator (not this branch):** `docs/eval/android-parity.md` A5b plans a Kotlin HPKE **Auth** opener; it must now be AuthPSK.

### Owner questions

None.

## Execution

*— claude-sonnet-5-5, 2026-12-04* (G1 blocked; the first pass below)

**STOPPED at Gate G1; no product edit made.**

- Swift works here: `bun run test:swift` passes (19 tests, 0 failures).
- The RFC 9180 A.2.4 vector could not be fetched. `curl` to rfc-editor.org needed an approval this non-interactive session cannot get. The web-fetch agent also failed (WebFetch permission not granted).
- The plan forbids inventing or recalling the vector bytes, so G1 (open A.2.4 with CryptoKit's AuthPSK initializer and compare with `seal.ts`) was not run.
- Needed to continue: either the owner/orchestrator puts `rfc9180.txt` into `.tentacle/tmp/push-psk/`, or grants network access for `https://www.rfc-editor.org/rfc/rfc9180.txt`.

### Execution (second pass)

*— claude-opus-5-5, 2026-12-04*

**G1 — PASSES.** Both halves, from the RFC text the orchestrator supplied.

- Swift: `CryptoKit`'s `HPKE.Recipient(privateKey:ciphersuite:info:encapsulatedKey:authenticatedBy:presharedKey:presharedKeyIdentifier:)` opens the published A.2.4 ciphertext. Prototype run (`.tentacle/tmp/push-psk/`, scratch): `right psk → "Beauty is truth, truth beauty"` (the RFC's pt); wrong psk, wrong psk_id, empty psk, empty psk_id, a 16-byte psk and Auth-mode-without-psk all `authenticationFailure`. So the initializer is AuthPSK and empty inputs are NOT silently dropped.
- TypeScript: `packages/transport/test/support/hpke-reference.ts` (new, `node:crypto` X25519/HMAC + noble ChaCha20-Poly1305, imports nothing from `src/`) reproduces A.2.3 AND A.2.4 byte for byte — `enc`, `shared_secret`, `key_schedule_context`, `secret`, `key`, `base_nonce`, `ct` — for both modes. The prototype `seal.ts` the plan referred to did not survive (gitignored scratch); the reference was rebuilt from RFC §4 plus the plan's snippet and is *proved* by those two blocks, not by recall.

**S1 — done.** `push-seal.ts`: mode `0x03`, `psk` into `secret`, `psk_id` = the key id's bytes, `PUSH_INFO`/`LA_INFO` → `/2`, `hpkeAuthSeal/Open` → `hpkeAuthPskSeal/Open` (psk required, exactly 32 bytes else `bad-key`), and the public calls take `recipient: { publicKey, psk }` / `{ privateKey, psk }`. The Auth-mode code path is gone from `src/`; the test reference is the only Auth implementation left. Vectors `push-v1.json`→`push-v2.json`, `la-v1.json`→`la-v2.json` (`git mv`): the `hpke` block now carries A.2.3 (`auth`) and A.2.4 (`authpsk`) transcribed from the RFC, and the tentacle blocks were regenerated by the reference. 46 tests pass.

**S2 — done.** Protocol: `psk` is a required 43-character base64url field, its last character canonical (42 free characters + `[AEIMQUYcgkosw048]`), `PUSH_PSK_TEXT_LENGTH`/`PUSH_PSK_BYTES` exported; envelope `v` untouched, with the trap documented; `protocol.d/push-psk.md` written (never `PROTOCOL_VERSION`); `protocol.json` regenerated. Daemon: `PUSH_RECORD_VERSION` 2, `psk` in the same 0600 file, `pushRecipientOf` gives key+secret from one read (refusing anything not 32 bytes), both notifiers seal with it, `LaRegistrationsSource.pushKeyOf` → `pushRecipientOf`. CLI: `serve.ts` reports each skipped record once per process, `push-skipped <id8> <reason>`, never a path or a secret.

*Mutations run and reverted (each broke the named test):* ignore `psk` in `secret` (11 fail) · mode `0x02` (8) · empty `psk_id` (9) · swap `publicKey`/`psk` (9) · accept a v1 record via a defaulted psk (1) · accept v1 by version (1) · envelope `v: 2` (12, after adding the `PushEnvelopeSchema` check the daemon's payload needed).

### Execution (third pass: S3–S5)

*— claude-opus-5-5, 2026-12-04*

**S3, app TypeScript: done.** New `push-psk.ts` makes one secret per computer, saves it, reads it back, and runs one job at a time per computer. Registration sends the secret only after it is saved. A removed computer's secret is deleted, after a second look at the store.

**S4, Swift: done.** `openPush` and `openActivityState` need the 32-byte secret. `bun run test:swift`: 21 tests, 0 failures. Gate G1 is now a permanent test (`testCryptoKitOpensThePublishedAuthPskVector`).

**S5: code done, simulator not run.** The e2e harness, `SECURITY.md` and the changelog are updated.

**Choices the plan left open**
- `push-manager.ts` looks up the computer's key. If the record is gone, no secret is made and nothing is sent.
- The second look before a delete reads the computer store, not the directory, because the store is updated first when a computer is paired again.
- A secret whose `v` is present but not 1 counts as unknown: it throws and stays as it is. A record with no `v` is garbage and is replaced.

**Checks run:** 19 app test files covering this change, 259 pass, 0 fail. After that, one type fix (`push-manager.test.ts`, re-run: 49 pass), formatting and comments. `tsc -p apps/mobile` and Biome on `apps/mobile`: clean. The full gate was not run here.

**Mutations, applied in memory so the tree never changed. All caught:**

| Broken on purpose | Failing tests |
|---|---|
| No per-computer queue | 3 |
| Registered before the save finished | 3 |
| Raw secret in the fingerprint | 2 |
| Deleted despite a `broken` record | 1 |
| No second look before a delete | 1 |
| Deleted after a refused directory write | 1 |
| Read error treated as absent | 1 |

**Not done**
- **Mutation "Swift falls back to the old initializer".** It needs an edit in the tree, and a reviewer was working there.
- **Simulator flows 22 and push-placeholder.** Same reason: the build could have included the reviewer's deliberate breakage. Run `scripts/e2e-gate.sh` with `--only` for each once the tree is quiet.
- **Red before green, as the plan describes it.** The new app tests were written after the code. Only the mutations above show that they can fail.

**Chain problem:** other agents reviewed, fixed and committed on this branch while this pass was still running. So `f044da00`, `4999ec3b` and `06bedda1` contain parts of S3–S5 under other labels, and `git diff HEAD~1` does not show all of it.

## Review

*— claude-opus-5-5, 2026-12-04*

**Verdict: REQUEST-CHANGES.** Reviewed: the commits `main...HEAD` (`ecd1cd5e`). The computer side is sound. The phone side is not in the commits, so this cannot merge.

1. **HIGH — the phone half is missing.** `git diff main...HEAD -- apps` is empty. The daemon requires `psk` and seals with `/2`, but the phone code at `HEAD` sends no `psk` and opens `/1` (`PushOpen.swift:23`, `LACore.swift:34`, `notification-action.ts:230`). Result if merged: the phone cannot register, so it gets no pushes. S5 (e2e harness, `SECURITY.md`, changelog) is missing too.
2. **HIGH — the gate is red.** Typecheck fails: 12 errors in `apps/mobile`, plus `packages/client/test/push-register.test.ts:69`, `packages/daemon/test/push-registered-audit.test.ts:78` and `packages/transport/test/support/hpke-reference.ts:125`. Lint: 1 error (import order, `packages/daemon/test/push-notifier.test.ts:14`). Full suite: 24407 pass, 69 fail. Re-run alone, the two package files above fail 5 tests, so those do not depend on the missing phone code.
3. **HIGH — Swift tests fail.** `bun run test:swift`: 7 of 19 fail, because `push-v1.json` and `la-v1.json` were renamed but `PushCoreTests.swift:33-38` still reads them. Nothing committed proves Gate G1.
4. **LOW — Windows.** `serve.ts:407` splits the path on `/`. With `\` the line would start with part of the path instead of the device id, and several devices could share one line.

**Attacks that found nothing.** A.2.3/A.2.4 spot-checked against the RFC text (key, secret, nonce, ct: match). A push and an activity cannot be swapped. Key and PSK come from one read. No PSK in the audit lines tested.

**Mutations (all caught, all reverted):** PSK ignored · empty `psk_id` · v1 record accepted · one-line-per-process rule removed · wrong PSK in the activity notifier.

**Limits.** Touched test files: 885 pass, 0 fail. `RA4 the real spawn` failed in the full run and passed alone. No simulator flow was run: there is no mobile diff to test. During this review another process edited `apps/mobile` in this worktree; that uncommitted work was not reviewed, and it may have affected the mobile part of the full-suite count. Same model as the one that signed the Execution, so shared blind spots are possible.

*Orchestrator 2026-12-04 00:52:* `rfc9180.txt` (RFC Editor, 4810 lines, sha256 f45a8b7c30231b26…) is now at `.tentacle/tmp/push-psk/rfc9180.txt` in this worktree — take the A.2.4 AuthPSK vector from it and resume at G1.

### Fix round 1 (packages only)

*— claude-sonnet-5-5, 2026-12-04*

`apps/mobile`, `SECURITY.md` and the changelog fragment belong to the executor working in parallel (S3–S5, Swift); this round took only `packages/**`.

- Review 2 (packages part): `push-register.test.ts` and `push-registered-audit.test.ts` now send `psk`; `hpke-reference.ts:125` typed `Uint8Array`; `push-notifier.test.ts` import order fixed by biome. `tsc --noEmit` at the root is clean; those files plus `push-seal`, `serve-push` pass (90 tests).
- Review 4: `serve.ts` takes the file name with `split(/[\\/]/)`. Not regression-tested: the path comes from the store's `join`, so a backslash cannot be injected on this host. No mutation run for it.
- Left to the other executor: review 1 (phone half), review 3 (Swift tests), `apps/mobile` type errors (e2e, push-contract, push-manager.test:231).

### Round 2

*— claude-opus-5-5, 2026-12-04*

**Verdict: PASS.** Reviewed all of `main...HEAD` at `00fdb901`, not only the last commit, because the phone half is spread over several commits.

**Round 1 findings**
1. Phone half missing: **fixed.** The phone makes, saves, reads back and then sends the secret. All three openers require it. The e2e harness, `SECURITY.md` and the changelog are there.
2. Red gate: **fixed.** Typecheck and lint are clean. Full suite: 24511 pass, 0 fail, 16 skipped.
3. Swift tests: **fixed.** 21 of 21 pass, and Gate G1 is now a permanent test.
4. Windows log line: **fixed by reading the code.** No test covers it.

**Planted bugs, all caught, none left behind:** no per-computer queue · raw secret in the fingerprint · `broken` record ignored · no second look before a delete · answer path loses the secret · wrong secret on a tap · daemon stores another secret · Swift opens pushes without the secret.

**Simulator.** The Release app builds. `49-push-ask-undetermined`: `GATE PASS — 1 passed, 0 failed`. `22-notify-render`, `22-notify-forged` and `push-placeholder` did not run: they are quarantined, so their "GATE PASS" lines (0 passed) prove nothing.

**Not proven.** No real notification was opened on an iPhone. The owner step at release covers it: one real banner and one Approve. Same model as the one that signed the third pass, so shared blind spots are possible.
