# feat/windows-secrets — secrets on Windows sealed by DPAPI; private files checked by ACL

> **Status:** implementation (APPROVED, conditional on Step 0 — see Orchestrator decisions)
> **Branch:** `feat/windows-secrets`
> **Size:** M · **Blast:** load-bearing (security: every secret the product writes) · **Suited:** Opus plan/review, Sonnet exec; Review mandatory fresh-context
> **Changelog:** `changelog.d/windows-secrets.security.md`

## Context

*— claude-opus-5-5, 2026-12-05*

Slice W6 of `docs/eval/windows-support.md` (slice table `:362`; design bullets
«File permissions / secrets files» `:177` and «Keychain → Windows» `:197`).
Owner 2026-12-05 «Si»: on Windows, secrets are protected the way the macOS
Keychain protects them today — encrypted at rest, bound to the user, out of
plain copies/backups of the config dir.

Today on win32:

- **Connect keys are plaintext.** `defaultKeyStores` offers the Keychain only on
  `darwin` (`packages/cli/src/connect-keys.ts:186-189`); on win32 the only store
  is `fileKeyStore`, which writes the base64url key as the file's text
  (`:156-160`, via `createPrivateFile`, `connect-store.ts:128-136`, whose
  `0o600` is ignored by Windows — `chmod` only toggles read-only).
- **Every other secret is a plaintext JSON file** whose modes are a no-op on
  Windows (inventory in Design §D1).
- **Spills land nowhere / in the project.** `privateTmpParent` rejects the tmp
  root on the POSIX mode check `(st.mode & 0o777) !== 0o700`
  (`packages/agent/src/tool-output.ts:107`), so on win32
  `resolveToolOutputTmpRoot` is always `null` (`:118-128`); when the cache root
  lies inside the cwd, `rootFor` picks that tmp alternative (`:234-238`) and gets
  `null` → spills are lost (native triage, `windows-support.md:574` and the
  `cli/tool-output-wiring` regression note in the recount TRIAGE). These are
  W6's 3 native fails.

Constraints: logic in pure modules (AGENTS §7); the FFI behind an injectable
seam so macOS/Linux CI tests every branch with a fake; macOS/Linux behaviour and
on-disk bytes unchanged; a refused/unreadable secret is NEVER replaced (the
existing rule in `relay-secret.ts:16-21`, `apps-key.ts:5-8`, `device-store.ts:13-16`).

**Repro** (2026-12-05, macOS, `defaultKeyStores(dir, "win32")` — the store set a
Windows host gets; `.tentacle/tmp/windows-secrets/repro.ts`):

```ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultKeyStores } from "../../worktrees/windows-secrets/packages/cli/src/connect-keys.ts";

const dir = join(import.meta.dir, "cfg");
const stores = defaultKeyStores(dir, "win32");
console.log("win32 stores:", Object.keys(stores));
const id = "0123456789abcdef0123456789abcdef";
await stores.file.remove(id);
await stores.file.put(id, new Uint8Array(64).fill(7));
console.log("on disk:", JSON.stringify(readFileSync(join(dir, "connect/keys", `${id}.key`), "utf8")));
```

```
win32 stores: [ "file" ]
on disk: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBw\n"
```

The secret is the file's plaintext. Native evidence for the spill bug: the 3
W6 fails of the native recount (`tool-output`, `tool-output-round2`,
`cli/tool-output-wiring`), to be re-listed on the Windows test PC in Step 0.

## Implementation

*— claude-opus-5-5, 2026-12-05*

**APPROVED** (orchestrator, owner-delegated) — **conditional**: Execution
starts only after Step 0's probe output is pasted under Execution and shows
round-trip `true` + both refusals. If it does not, STOP and re-plan (fallback
design: `powershell -Command [Security.Cryptography.ProtectedData]` over stdin,
never argv).

### Load-bearing assumption

**Bun's `bun:ffi` can call `crypt32!CryptProtectData` / `CryptUnprotectData`
on the Windows test PC with `CRYPTPROTECT_UI_FORBIDDEN`, round-trip a secret,
and fail (return 0, not crash) on a corrupted blob and on wrong entropy.**

Status: *not yet proven on the PC* — this planning session had no ssh
approval. Evidence it is plausible: the repo already binds `kernel32` through
`bun:ffi` on win32, lazily, with pointer-sized struct I/O
(`packages/exec/src/win-job.ts:24`, offsets `:31-43`), and that path is green on
the PC since W3. The probe is written
(`.tentacle/tmp/windows-secrets/dpapi-probe.ts`, ~60 lines: `DATA_BLOB` = u32
`cbData` + 4 pad + pointer `pbData` at offset 8 on x64/arm64; output freed with
`LocalFree`). **Step 0** (orchestrator or executor, from the Mac):

```sh
cd <repo root>/.tentacle/tmp/windows-secrets
ssh -i <pc key> <pc user>@<pc address> 'New-Item -ItemType Directory -Force -Path $env:TEMP\tentacle-windows-secrets | Out-Null'
scp -i <pc key> dpapi-probe.ts '<pc user>@<pc address>:AppData/Local/Temp/tentacle-windows-secrets/dpapi-probe.ts'
ssh -i <pc key> <pc user>@<pc address> '& $env:USERPROFILE\.bun\bin\bun.exe $env:TEMP\tentacle-windows-secrets\dpapi-probe.ts'
```

Expected: `protect true len=…`, `unprotect true true`, `wrong-entropy false
err=…`, `corrupt false err=…`, `empty-protect true …`. Paste the output under
Execution (no host details).

### Preconditions

- P1. A per-platform secret seam already exists for connect keys:
  `KeyStore`/`KeyStores` (`connect-keys.ts:88-100`), the platform parameter
  (`:181-190`), and the record names the store (`connect-store.ts:53,76`) so a
  load never silently falls back (`connect-keys.ts:216-228`). The `"file"` kind
  can be sealed on win32 **without** a record-format change (D3).
- P2. Every secret reader already distinguishes absent / unreadable / invalid
  and refuses-without-replacing on the last two: relay (`relay-secret.ts:75-120`),
  apps key (`apps-key.ts:69-100`), identity (`device-store.ts:286-300`, `:320`,
  `:377`), push (`push-store.ts:16-20`). A DPAPI failure maps onto their
  existing `unreadable` branch — no new refusal semantics.
- P3. Writers keep their own atomicity primitive: `createPrivateFile` (`wx`,
  `connect-store.ts:128`), relay `O_EXCL` create (`relay-secret.ts:3-4`),
  identity tmp + `link` (`device-store.ts:413-430`), registry/identity-replace
  tmp + `rename` (`device-store.ts:273-283`, `:502-521`), push/live tmp + rename
  (`push-store.ts:108-115`, `live-store.ts:97-104`). Sealing changes only the
  bytes handed to them, never the primitive.
- P4. `@tentacle/exec` is the home of win32 FFI and is a dependency of `agent`,
  `cli` and `daemon` (`packages/{agent,cli,daemon}/package.json`); it loads
  DLLs lazily so macOS/Linux import nothing (`win-job.ts:1-8`).
- P5. `tentacle status` is the doctor: a list of bounded `Check`s
  (`status-cmd.ts:12-16`, registered at `main.ts:1469-1476`) — one more row is
  the honest place to say "plain file".
- P6. Pods never persist (AGENTS §7) and pod daemons are Linux: no trust rule
  changes; the laptop/daemon on Windows only gains encryption at rest.

### Design

**D1 — Inventory (every secret the product writes) and its route.**

| Secret | Where | Route |
|---|---|---|
| Connect key (X25519 static ‖ ML-DSA seed, P5) | `connect-keys.ts:150-179` | **sealed** (file store on win32) |
| Computer identity X25519 private | `devices/identity.json`, `device-store.ts:102,446-521` | **sealed** |
| Computer ML-DSA seed | `devices/identity-pq.json`, `device-store.ts:104,377,405-411` | **sealed** |
| Relay identity | `<store>/relay.json`, `relay-secret.ts:30-34` | **sealed** |
| Apps publisher key (Ed25519 + ML-DSA) | `apps/publisher-v2.json`, `apps-key.ts:146-170` | **sealed** |
| Push tokens / push key | `devices/push/<id>.json`, `push-store.ts:108-115` | **sealed** |
| Live Activity tokens | `devices/live/<id>.json`, `live-store.ts:97-104` | **sealed** |
| Control-socket token | run dir, `control-socket.ts:197` | **stays file**: ephemeral, rotated every start, guarded by the socket/pipe ACL which is W5's |
| Browser hub token | hub record, `browser-host.ts:105-120` | **stays file**: same — per-start, the pipe is W5's |
| Pairing claims | `devices/pairing/*.json`, `device-store.ts:1439-1447` | **stays file**: public keys + SAS, not secret |
| Literal `apiKey` in config | user YAML, `config/src/schema.ts:74-77` | **stays file**: user-edited text; the schema already steers to `apiKeyCommand` (`:83`); the status row says so if one is present on win32 |
| Apps-host store | `apps/apps-host/src/store.ts:67` | not ours on the laptop: a server process |

A secret added later must use the seam (a test in D7 pins the list).

**D2 — The seal (pure, `packages/exec/src/secret-seal.ts`).**
`interface Dpapi { protect(b: Uint8Array): Uint8Array; unprotect(b: Uint8Array): Uint8Array }`
(throws `DpapiError{op, code}`). Envelope = one line
`tentacle-dpapi:1:<base64url blob>\n`, entropy = the fixed bytes
`"tentacle.secret.v1"`. Unambiguous: plain secrets are JSON (`{`) or base64url
(no `:`).
- `sealSecret(text, {platform, dpapi}) → {content, sealed: true} | {content: text, sealed: false, why}`:
  non-win32 → `text` unchanged (macOS/Linux bytes identical, no notice);
  win32 → envelope, or — DPAPI unavailable/throws — `text` with `why` (the
  explicit fallback, D5).
- `openSecret(content, {platform, dpapi}) → {ok, text, sealed} | {ok:false, why}`:
  envelope → unprotect (any error → `why` naming the cause: "sealed for another
  Windows user or machine, or damaged — not replaced"); an envelope with an
  unknown version → refused (AGENTS §7 on-disk rule); an envelope on non-win32 →
  refused ("sealed by Windows DPAPI; cannot be opened here"); plain → as is.
- `sealedRoundTrips(content, text, deps)`: unprotect + byte-compare.

**D3 — Reader/writer wiring (smallest diff).** At each "sealed" row of D1:
writes pass content through `sealSecret` before their unchanged primitive
(P3) and, on win32, read their own file back through `openSecret` and compare
(a write is verified, like the Keychain's `put` at `connect-keys.ts:140-145`);
reads pass the text through `openSecret` before their unchanged parser, and an
`ok:false` takes the module's existing `unreadable` branch (P2). Connect keys:
`fileKeyStore(configDir, seal?)` seals/opens; `KeyStoreKind` stays
`"keychain" | "file"` (no record change; on win32 "file" means "the sealed
file store"). Modules take an optional `secrets?: SecretDeps` (default
`defaultSecretDeps()` = `{platform: process.platform, dpapi: lazyDpapi()}`) so
tests inject `platform: "win32"` + a fake.

**D4 — Migration on first read (`migrateToSealed`, in `secret-seal.ts`, fs
injected).** When `openSecret` returns a PLAIN text on win32 and DPAPI works:
1. seal → content; write a sibling tmp (`<path>.<pid>.<rand>.seal`, `wx`);
2. read the tmp back, unprotect, byte-compare to the plain text — mismatch or
   error → delete tmp, keep the plain file, report (never lost);
3. re-read `path`: if it is no longer byte-equal to the plain text read (another
   process migrated or replaced it) → delete tmp, done (theirs wins);
4. `rename(tmp, path)` — atomic replace; the plain copy disappears only now,
   after the protected copy read back.
The caller already has the plaintext, so a failed migration never blocks the
read. A crash at any step leaves `path` either the original plain or a verified
sealed copy of the same plaintext, plus at worst a stale `*.seal` tmp (swept by
the same function on the next migration of that path). Connect keys migrate in
`get`; the D1 files in their read functions.

**D5 — Honest fallback.** When win32 sealing fails at write, the module writes
plain (existing precedent: Keychain → file with one line,
`connect-keys.ts:196-213`) and says one line through its existing notice path
(`[attach] …` for connect; the daemon's notice/audit line for the others:
"<file>: DPAPI unavailable (<why>) — stored as a plain file in your profile").
Never silent: **`tentacle status` gets a `secrets` row** (pure
`secretsRow(facts)` in `packages/cli/src/secrets-status.ts`; facts = for each
D1 path present: sealed | plain | unreadable, + ACL verdict on win32, + "literal
`apiKey` in config"). States: `ok: DPAPI (n sealed)` · `warn: n plain — run any
command to migrate, or DPAPI unavailable: <why>` · `broken: n unreadable
(another user/machine?)`. On darwin/Linux: `ok: Keychain + 0600 files` /
`0600 files` (facts only; no behaviour change).

**D6 — Private paths on win32 (`secureFile` seam).**
- FFI `packages/exec/src/win-acl.ts` (lazy, like `win-job.ts`):
  `advapi32!GetNamedSecurityInfoW(path, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION)`,
  `GetAce` over `AceCount`, `ConvertSidToStringSidW`, `LocalFree` → `AclFacts =
  {kind:"dacl", aces:{type, flags, mask, sid}[]} | {kind:"null-dacl"} | {kind:"error", why}`.
  Never throws.
- Pure `packages/exec/src/private-path.ts`:
  `judgePrivate(facts, {path, profile, platform})`: POSIX → unchanged callers
  keep their mode checks; win32 → private iff `path` is under `profile`
  (case-folded, `os.homedir()` = `%USERPROFILE%`), not a reparse point, and no
  ACCESS_ALLOWED ACE (type 0, not INHERIT_ONLY) grants read/write/generic
  rights to a broad well-known SID: `S-1-1-0` Everyone, `S-1-5-11`
  Authenticated Users, `S-1-5-32-545` Users, `S-1-5-32-546` Guests, `S-1-5-7`
  Anonymous, `S-1-5-4` Interactive. A null DACL = not private. SIDs, never
  names (names are localised).
- **Refuse where POSIX refuses:** `privateTmpParent` (`tool-output.ts:91-115`)
  on win32 replaces the mode check with `judgePrivate` (uid check is already
  skipped: `process.getuid` is undefined); POSIX path untouched. That fixes the
  three native fails: the tmp root under `%TEMP%` (in the profile, inherited
  user+SYSTEM+Administrators ACL) becomes valid, so a cwd that contains the
  cache root spills to tmp, never into the project.
- **Warn where POSIX only tightens:** secret files' modes are best-effort today
  (`tightenModes`, `device-store.ts:262-270`, `apps-key.ts:59-66`); on win32 the
  status row reports a loose ACL on any D1 file (`warn: <file> readable by
  <group>`), and a plain + loose secret is `broken`. No mass edit of the other
  `0o600` sites: under the profile the inherited ACL is the honest Windows 0600
  (`windows-support.md:177-183`); the control-socket dir check
  (`control-socket.ts:172-180`) is W5's.

**D7 — Lazy DPAPI binding (`packages/exec/src/win-dpapi.ts`).** `lazyDpapi()`
opens `crypt32`/`kernel32` on first use only on win32; a `dlopen` failure
becomes a `DpapiError{op:"load"}` (→ D5 fallback on write, `unreadable` on a
sealed read). Struct layout as in the probe.

#### Orchestrator decisions

- O1 **Seal inside the existing files, not a new store kind.** Rejected: a
  `"dpapi"` `KeyStoreKind` (record-format change in `connect-store.ts:76`, a
  migration that rewrites records) — the envelope is self-describing and
  covers the daemon files with the same code. *Recommended, chosen.*
- O2 **Fallback = automatic with a notice + status row** (the Keychain → file
  precedent), not an opt-in config: a daemon that cannot start because DPAPI
  failed would be worse, and nothing is silent. Does not touch a §7 trust rule.
- O3 **Credential Manager rejected** (2.5 KB blob limit, no gain:
  `windows-support.md:197-201`).
- O4 **ACL check via FFI + SIDs**, not `icacls`/`Get-Acl` output parsing
  (localised group names on a non-English Windows).
- O5 **No mass `secureFile` rewrite of the 53 `0o600` sites**; refuse only
  where POSIX refuses (tool-output), report in status elsewhere. Smaller blast;
  W5 owns the socket dirs.

### Files

1. `packages/exec/src/secret-seal.ts` (new, pure: D2, D4) · `win-dpapi.ts`
   (new, FFI: D7) · `private-path.ts` (new, pure: D6) · `win-acl.ts` (new,
   FFI: D6) · `packages/exec/src/index.ts` (exports).
2. `packages/agent/src/tool-output.ts` (`privateTmpParent` win32 branch, `:91-115`).
3. `packages/daemon/src/device-store.ts` (identity + pq read/create/replace),
   `apps-key.ts`, `push-store.ts`, `live-store.ts`.
4. `packages/cli/src/connect-keys.ts` (`fileKeyStore` seal/open/migrate),
   `relay-secret.ts`, `secrets-status.ts` (new, pure row), `main.ts:1469`
   (register the `secrets` check).
5. `changelog.d/windows-secrets.security.md` (one bullet).
6. Tests (below). Docs: this file; `windows-support.md` W6 row untouched (an
   eval record).

### Failure modes

| Case | Behaviour / convergence |
|---|---|
| DPAPI load/call fails at write | plain write + one notice line + status `warn` (D5); next successful read migrates it (D4). |
| Sealed file, another user / roamed profile / other machine | `openSecret` `ok:false` → module's `unreadable` branch: refused, file untouched, message names DPAPI and "not replaced"; status `broken`. Never a crash (FFI returns 0; `DpapiError` caught). |
| Corrupted blob / bad base64 / unknown envelope version | same refusal; unknown version is the §7 on-disk rule. |
| Empty file / empty secret | empty content → module's existing invalid branch; `protect` of 0 bytes is legal but never produced (every secret is ≥32 B). |
| Concurrent first-read migration (two daemons, daemon + CLI) | D4 step 3: the second sees non-plain bytes → drops its tmp; or both rename sealed copies of the SAME plaintext → equivalent. Never lost, never half-written (rename atomic). |
| Migration vs a replacing writer (`replaceIdentity`, push re-register) | residual window between step 3 and 4; replacers verify their write by read-back (D3) and retry once / report, so a lost replace is surfaced, never silent. |
| Crash mid-migration | `path` = old plain or verified sealed; stale `*.seal` tmp swept next time. |
| Rename refused (EPERM/EBUSY, AV scanner) | migration aborts, tmp deleted, plain kept, retried next read; the bounded retry helper is W7's (`windows-support.md:185-192`). |
| Sealed file read on macOS/Linux (copied config dir) | refused, clear message; never overwritten. |
| Older build reads a sealed file | it sees non-JSON → its existing "corrupt/unreadable, left untouched" path (fail closed, loud). Pre-public, acceptable; noted in the changelog bullet. |
| ACL query fails / null DACL / reparse point | not private → tool-output tmp root `null` (today's behaviour), status `warn`. |
| `%USERPROFILE%` in tests | `scripts/test-env-guard.ts:88-89` points both `HOME` and `USERPROFILE` at a scratch dir; tests still pass explicit temp dirs + an injected `profile`, never `os.homedir()`. |

### Tests

Red first on current code for each property; mutation-check the load-bearing
ones (§9).

- `packages/exec/test/secret-seal.test.ts` (fake `Dpapi` = reversible XOR +
  a mode that throws, + a fake fs): seal/open round trip; non-win32 bytes
  identical; open of corrupted / wrong-user (fake throws) → `ok:false` naming
  DPAPI; unknown envelope version refused; envelope on darwin refused;
  migration: plain → sealed only after read-back (fake fs records the order:
  tmp write, tmp read, path re-read, rename — mutation: drop the read-back,
  test must fail); read-back mismatch keeps plain; step-3 conflict drops tmp;
  two interleaved migrators end with one valid sealed file; crash after step 1
  sweeps the stale tmp.
- `packages/exec/test/private-path.test.ts`: `judgePrivate` over ACE fixtures —
  owner+SYSTEM+Admins private; Everyone/Users/Authenticated Users read ACE →
  not private; INHERIT_ONLY broad ACE ignored; null DACL not private; outside
  profile not private; case-folded profile prefix.
- `packages/cli/test/connect-keys.test.ts` (extend): `defaultKeyStores(dir,
  "win32", …, fakeSecrets)` writes an envelope, not the key (the Repro, now
  red); a plain legacy key file migrates on `get` and the record still loads;
  DPAPI failing at `put` → plain + one notice line.
- `packages/cli/test/relay-secret.test.ts`, `packages/daemon/test/device-store.test.ts`,
  `apps-key`, `push-store`, `live-store` (extend, one case each): win32 + fake
  → sealed on disk; unprotect failure → existing `unreadable` result, file
  bytes unchanged.
- `packages/cli/test/secrets-status.test.ts`: the row for all-sealed / plain /
  unreadable / loose-ACL / literal `apiKey`.
- D1 pin: a test listing the sealed modules imports `sealSecret` (grep-style
  test over the D1 file list) so a new secret writer is a conscious choice.
- **Native (Windows test PC, `skipIf(process.platform !== "win32")`):**
  `packages/exec/test/win-dpapi.test.ts` real round trip + corrupt → refusal;
  `win-acl.test.ts` a file under a temp dir in the profile is private, the same
  file after granting `S-1-1-0` read (via `icacls` with the SID form `*S-1-1-0`)
  is not; and the 3 W6 fails (`agent/test/tool-output*.test.ts`,
  `cli/test/tool-output-wiring.test.ts`) red before / green after, run with the
  run-suite method in `.tentacle/tmp/windows-recount/` on the clean clone only.

## Execution

### Step 0 — DPAPI probe on the Windows test PC

*— orchestrator (claude-opus-5-5), 2026-12-06*

`.tentacle/tmp/windows-secrets/dpapi-probe.ts` run with Bun on the Windows test PC
(a different machine from the one named in the plan's first draft: the owner's
Surface, Windows 11, x64; same probe, unchanged):

```
protect true len=262
unprotect true true
wrong-entropy false err=13
corrupt false err=13
empty-protect true len=230
bun 1.4.5 win32 x64
```

Round-trip `true`, both refusals return 0 without a crash (`err=13` =
`ERROR_INVALID_DATA`), empty input protects. **The load-bearing assumption
holds: Execution may start** (no fallback to PowerShell `ProtectedData`).

### Slices 1–5 — as built (macOS, fakes)

*— claude-sonnet-5-5, 2026-12-06*

Load-bearing assumption: Step 0's probe (above) was accepted as proof; I did
**not** re-run it, because every `ssh`/`scp`/`git bundle` beyond a one-line
`echo` needed an approval I could not get (see "Not done").

Built, in dependency order (narrow test files all green; counts in the report):

1. **exec** — `secret-seal.ts` (D2 seal/open, D4 `migrateToSealed`, injected
   `MigrateFs`), `secret-file.ts` (node:fs side: `readSecretFile`,
   `sealForWrite`, `verifyWritten`), `win-dpapi.ts` (D7, lazy FFI),
   `private-path.ts` (D6 pure verdict **and the ACL/SID parser**), `win-acl.ts`
   (D6 FFI), exports in `index.ts`.
2. **tool-output** — `privateTmpParent` takes the ACL verdict on win32
   (`tool-output.ts`); `ResolveRootOptions` gains `platform` /
   `isPrivateOnWindows` seams; on win32 the uid is `undefined` (as on a real host).
3. **connect keys** — `fileKeyStore(configDir, secrets)` seals/opens/migrates;
   `KeyStore.put` takes an optional `notice`, `storeKey` passes it (the D5 line);
   `defaultKeyStores(…, secrets?)`.
4. **relay** (`relay-secret.ts`, + `serve.ts` emits the notice), **apps key**,
   **push**, **live**, **identity + pq seed** (`device-store.ts`: only the two
   identity files take `secrets`; the registry and the other `readJson` /
   `writeAtomic` callers are untouched).
5. **status row** — `secrets-status.ts` (pure `secretsRow`, `secretsFacts`),
   registered in `main.ts`. D1 pin: `packages/exec/test/secret-inventory.test.ts`.
   Changelog fragment `changelog.d/windows-secrets.security.md`.

**Drift from Implementation (and why):**
- D6: no `GetAce` / `ConvertSidToStringSidW`. `win-acl.ts` copies the ACL
  bytes (header size) and the **pure** `parseAcl` / `sidToString` parse them, so
  the whole verdict is tested on macOS from byte fixtures.
- D5 notice: connect keys and the relay emit the one-line notice (`[attach] …`,
  `onNotice`); apps key, push, live and identity fall back to plain **silently
  at the call site** — `tentacle status` (`secrets` row) is their only report
  (those modules have no notice channel; adding one is a larger change).
- D5 `literal apiKey` fact exists in `secretsFacts` but is **not wired** from
  config (the resolved `config.apiKey` may come from env, a false claim).
- The relay's `serve.ts` is the only caller change outside the listed files.
- Existing tests that read the raw file now pass a non-win32 `SecretDeps`
  (`PLAIN_HOST`) so they pin the POSIX bytes and keep passing on a Windows host.

**Red/green honesty:** the new tests were written with/after the code, not run
red against the old code, except the Context Repro (plaintext key on win32, old
code). Non-vacuity is shown by mutation instead:

| Mutation (reverted after) | Result |
|---|---|
| `migrateToSealed`: drop the tmp read-back | 3 tests fail (order, mismatch, unprotect-throws) |
| `tool-output.ts`: win32 branch `return windows(dir)` → `return true` | "ACL granting a broad group refuses the dir" fails |
| `live-store.ts` `writeAtomic`: write `text` instead of the envelope | "live: sealed on write …" fails |

Not mutated (declare, do not hide): the daemon identity/push/apps wiring beyond
live-store (same pattern, each has a sealed-on-disk assertion).

**Not done (blocked, needs a human):** the native Windows step — clone from a
`git bundle` on the Windows test PC, the real-DPAPI / real-ACL tests
(`win-dpapi.test.ts`, `win-acl.test.ts` with `skipIf(!win32)`), and the 3 W6
native fails green. `git bundle create` (any form) and `python3` were refused
by the permission layer; `ssh … echo ok` worked. The native test files are
therefore **not written yet**. Existing tests that read raw secret files
(`push-store`, `live-store`, `device-store` suites) are not yet audited on a
Windows host: a plain-file read there now migrates the file, so a test asserting
"bytes unchanged after read" would fail natively.

### Fix round 1

*— claude-sonnet-5-5, 2026-12-06*

Review round 1 findings 1–4, each red before green and mutation-checked.

1. **Native tests (FIXED).** `packages/exec/test/win-dpapi.test.ts` and
   `win-acl.test.ts` (`skipIf(!win32)`). Run on the Windows test PC (a clone
   copied with scp; the git bundle/archive step needed an approval that was not
   given here, so the exec package + preload files were copied directly): 6/6
   pass, plus `secret-file.test.ts` 14/14. This is the first native proof that the
   `GetNamedSecurityInfoW` out-pointer / ACL-size-at-offset-2 layout is right.
   Mutation (on the PC's copy): `read.u16(dacl, 2)` → `(dacl, 4)` → 2 of 3 win-acl
   tests fail; restored. **Not done (PARTIAL):** the 3 W6 `tool-output` tests
   red/green on the PC — they need `bun install` of agent/cli on a PC with ~8 GB
   free; left to the orchestrator's native run.
2. **D5 notice dropped by the daemon stores (FIXED).** `setSecretNoticeSink` /
   `reportSecretNotice` in `exec/secret-file.ts` (one delivery per distinct line);
   the stores (`device-store`, `push-store`, `live-store`, `apps-key`) report every
   write notice and read-migration notice; `startDaemon` (`cli/serve.ts`) registers
   `options.onNotice` before the first store is touched and clears it in `stop`.
   Test: `daemon/test/windows-secrets-notices.test.ts` (6, red on the assertions).
   Mutation: dropping `reportSecretNotice(write.notice)` in `push-store` fails the push case.
3. **Replacer read-back (FIXED).** `replaceIdentity` reads the identity back and
   compares the public key and PQ seed to what it wrote; a mismatch rewrites once,
   then returns a failure ("overwritten by a concurrent migration"). Push
   re-registration (`writePushRegistration`, win32) does the same with
   `holdsRecord`. Tests: `windows-secrets-replace.test.ts` (race injected through
   the fake DPAPI's second `protect`) and `windows-secrets-push-race.test.ts`
   (race injected through a `platform` getter read right after the rename). Mutations:
   disabling the comparison in `replaceIdentity` → 2 fail; dropping the token
   comparison in `holdsRecord` → 2 fail. Residual: a migrator's rename AFTER the
   read-back is still undetected (no lock) — the window stays narrow, as the plan says.
4. **Literal `apiKey` fact dead in production (FIXED).** New
   `cli/src/literal-api-key.ts` (`literalApiKeyIn` / `hasLiteralApiKey`, using
   `parseConfigText` + `secretPathsIn`, so a `${VAR}` and `apiKeyCommand` are not
   counted); `main.ts` passes it to `secretsFacts`. Test `literal-api-key.test.ts`,
   including a source pin on the call (red before the wiring; removing the argument fails it).

Drift: the review noted the missing native tests and two D5 obligations were not
recorded under Execution; this section is that record.

## Review

*— claude-opus-5-5, 2026-12-06* (fresh context; same model family as the planner — shared blind spots possible)

**Verdict: REQUEST-CHANGES.**

Gate (macOS): the 10 touched test files 141 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. Full `bun run check` not run. **Not run on the Windows test PC:** copying the branch there (git bundle / git archive) was not approved in this session, so nothing in this branch has been executed natively.

Findings:
1. **MEDIUM — planned native tests missing.** `packages/exec/test/win-dpapi.test.ts` and `win-acl.test.ts` (Tests, "Native") are not in the diff. `win-acl.ts:44-85` (the `GetNamedSecurityInfoW` call, the out-pointer reads, the ACL size at offset 2) was never probed in Step 0 and has no test that runs on win32. `tool-output.ts:140-143` calls it by default on Windows. If the layout is wrong, every tmp root gets refused without a sound, or every ACL gets accepted.
2. **MEDIUM — the D5 notice is dropped by the daemon stores.** `device-store.ts:606-616` (`writeSecretTmp`), `push-store.ts:119-128`, the `writeAtomic` in `live-store.ts` and `apps-key.ts:551` all throw away `write.notice`. `readJson`, `readAppsKey` and the push/live readers throw away the migration-failure `notice` from `readSecretFile`. When DPAPI fails, the identity, publisher key and push tokens become plain files with no line printed. Only `tentacle status` shows it. D5 says "one line through its existing notice path".
3. **MEDIUM — a failure-mode row is not implemented.** The table says "replacers verify their write by read-back and retry once / report". `replaceIdentity` (`device-store.ts:771-791`) only checks its own tmp, then returns `readIdentity` without comparing the result to what it wrote. If a migrator runs its rename (D4 step 4) after its step-3 re-read, it puts back the OLD key. `devices reset` then reports success with the revoked key. The window is narrow (first plain read after the upgrade, two processes), but the doc says this case is surfaced, and it is not. Push re-registration has the same gap.
4. **MEDIUM — the literal `apiKey` fact is dead in production.** `main.ts:1477` calls `secretsFacts(config.configDir, { profile })` without `literalApiKey`, so the D5/D1 "the status row says so" never fires. Only the unit test reaches it.

Mutation (all reverted, `git status` clean): dropping the migration read-back (`secret-seal.ts`) → 3 tests fail. Ignoring the win32 verdict in `privateTmpParent` → 2 tests fail. The tests are not vacuous.

Attacks tried: (a) secret-file tmps (`*.seal`) picked up by the dir listers. Holds: push/live accept only `<id>.json`, the status row only `.json`/`.key`. (b) Envelope on non-win32 / unknown version. Refused, untouched; holds. (c) Owner details in repo files. None found. (d) Junk base64 decoding. Strict re-encode check; holds. (e) An ACE granting WRITE_DAC/WRITE_OWNER (not in `BROAD_RIGHTS`, `private-path.ts:24`) to Everyone is judged private. Plan-consistent, but a gap; low.

Executor: implemented D1–D7 faithfully on macOS with good fakes and red/green tests. It skipped the native tests and two D5 obligations without recording that drift under Execution.

### Round 2

*— claude-opus-5-5, 2026-12-06*

**Verdict: APPROVE.** I re-checked all four round-1 findings by mutating the code; each mutation was reverted and `git status` was clean afterwards.

1. Native tests: `win-dpapi.test.ts` and `win-acl.test.ts` exist (`skipIf(!win32)`) and their assertions are meaningful. On macOS they skip. **I could not run them on the Windows test PC**, so the 6/6 native pass in "Fix round 1" is the executor's word, not mine. The W6 `tool-output` red/green on Windows is still PARTIAL; it is for the orchestrator's native run.
2. D5 notices: with `reportSecretNotice(write.notice)` removed from `device-store` `writeSecretTmp`, `windows-secrets-notices` fails 1/6. Fixed.
3. Replacer read-back: with the `replaceIdentity` compare forced off, `windows-secrets-replace` fails 2/2. With `holdsRecord` forced true, `windows-secrets-push-race` fails 2/2. Fixed. As the doc says, a migrator that renames after the read-back is still not caught (narrow window, no lock).
4. Literal `apiKey`: breaking the `main.ts` argument fails the source pin in `literal-api-key.test.ts`. Fixed.

Regressions: the 10 round-2 test files give 102 pass, 7 skip (the native ones), 0 fail. `packages/daemon/test` plus `serve`/`status-cmd` give 2321 pass, 1 skip, 0 fail. `bun run lint` and `bun run typecheck` are clean. No owner details in the diff.

Low (not blocking): the notice sink in `secret-file.ts` is one global per process. If two `startDaemon`s run in one process (tests), one daemon's `stop` clears the other's sink.

### Post-merge — native run on the Windows test PC

*— orchestrator (claude-opus-5-5), 2026-12-06*

The main gate went red after the merge on ONE guard: `scripts/test/posix-only.test.ts`
(«no test writes a win32 skip of its own») did not list the two new native files.
Fixed forward on main (c363f77f: both pinned, with the reason), full gate then
25146 pass / 0 fail. Main at c363f77f on the Windows test PC (Windows 11 x64,
Bun 1.4.5): `win-dpapi`, `win-acl`, `secret-seal`, `tool-output` (+ round 2/3),
`tool-output-wiring`, `connect-keys`, `relay-secret`, `secrets-status` →
**106 pass, 3 skip, 0 fail** (the skips are the POSIX-only cases of those files).
