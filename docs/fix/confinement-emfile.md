# fix/confinement-emfile — a confinement check fails closed on an unexpected errno

> **Status:** implementation (APPROVED)
> **Branch:** `fix/confinement-emfile`
> **Size:** S · **Blast:** cross-module · **Suited:** Opus executes; mandatory fresh-context Review that red-teams the confinement invariant (security-relevant)
> **Changelog:** `changelog.d/confinement-emfile.security.md`

Type: fix · Size: S · Blast: cross-module · Suited: Opus

## Context

*— claude-opus-5-5, 2026-12-10*

`packages/exec/src/host-execution.ts` decides whether a path is inside the
workspace by resolving it to its REAL path. Two helpers swallow every errno:

- `safeRealpath` (`host-execution.ts:187-193`): any `realpath` failure → the
  path returned unchanged (lexical).
- `entryExists` (`host-execution.ts:240-247`): any `lstat` failure → "does not
  exist", so `realTarget` (`:263-285`) walks up and re-appends the "missing"
  tail lexically.
- `realEntryPath` (`:213-237`) does the same on its own `lstat`/`readlink`
  failures (`:217-221`, `:230-233`).

A lexical answer is only sound for a path that DOES NOT EXIST (nothing there to
follow). For an existing path whose resolution failed for another reason
(`EMFILE` under fd pressure, `EACCES`, `EIO`…), the lexical name can contain a
symlink, and the check compares the wrong path. Two effects, both reproduced
below on the real default path (no seam):

1. **Over-refusal (the TODO's symptom).** A write/read INSIDE the project is
   refused as "outside the workspace": the root was realpath'd at construction
   (`/private/var/…`), the target fell back to lexical (`/var/…`).
2. **Fail-OPEN (found while planning; more serious than the TODO says).**
   `readConfinedBytes` (`:640-705`, the `present` read whose bytes may leave
   the workspace — phone, browser) returns the bytes of a file OUTSIDE the
   workspace when reached through an in-root symlink to an outside directory:
   `confineRead` (`:711-733`) gets the lexical `root/link/notes.txt`, which is
   `within` the root; the open follows the intermediate link; the
   post-open re-confinement (`:669-676`) is lexical again (table full again)
   and `statSync` follows the same link, so dev/ino match. Writes stay closed
   only by accident of `dirChain` (`:988-1027`: it `lstat`s every component and
   re-realpaths the parent). Deterministic 3/3 with `beforeOpen` freeing ONE fd.

Who can set it up: an in-root symlink is one approved shell command or a cloned
repo away; fd pressure is environmental (seen in the full gate, TODO evidence
`mobile-session-actions-gate-main-1.log:17`). A first attempt (WIP `6b51238a`,
errno whitelist + retry + a `pathCall` seam) broke `packages/cli/test/wiring.test.ts:812`
("buildAgent always hands the runner config.projectDir", root `/repo/sub` that
does not exist) and `packages/cli/test/model-proxy.test.ts:591` ("hostile
pod…", `ENOENT lstat '/repo/sub'`): a NON-EXISTENT root must keep resolving
lexically.

**Repro** (2026-12-10, macOS, Bun 1.4.5; scripts in
`.tentacle/tmp/confinement-emfile/`, run from there).

`child.ts` — exhaust fds, then one confined op:

```ts
import { openSync, realpathSync } from "node:fs";
import { HostExecution } from "../../worktrees/confinement-emfile/packages/exec/src/host-execution.ts";
const [mode, root, target] = process.argv.slice(2) as [string, string, string];
const e = new HostExecution({ root, cwd: root });
const fds: number[] = [];
try { for (;;) fds.push(openSync("/dev/null", "r")); } catch { /* EMFILE */ }
let probe = "";
try { realpathSync(root); probe = "realpath ok"; } catch (err) { probe = `realpath ${(err as NodeJS.ErrnoException).code}`; }
try {
  if (mode === "write") await e.writeFile(target, "x");
  else await e.readConfinedBytes(target, { maxBytes: 100 });
  console.log(JSON.stringify({ probe, ok: true }));
} catch (err) {
  const x = err as NodeJS.ErrnoException;
  console.log(JSON.stringify({ probe, name: x.name, code: x.code, message: x.message }));
}
```

`repro.ts` spawns it under `sh -c "ulimit -n 128; exec $0 $@"` with a root
named through a symlink (`via → real`) and with the real root. Output (tmp
prefix shortened to `<tmp>`):

```
write root=via-link: {"probe":"realpath EMFILE","name":"WorkspaceWriteError","message":"refusing to write outside the workspace (/private<tmp>/real): <tmp>/via/new.txt"}
read root=via-link: {"probe":"realpath EMFILE","name":"WorkspaceReadError","message":"outside the workspace (/private<tmp>/real) — copy it into the workspace first: <tmp>/via/r.txt"}
write root=real: {"probe":"realpath EMFILE","name":"WorkspaceWriteError","message":"refusing to write outside the workspace (/private<tmp>/real): <tmp>/real/new.txt"}
```

`escape-child.ts` — the fail-open, real default path (root realpath'd, `proj/link → outside/`):

```ts
const fds: number[] = [];
const e = new HostExecution({
  root, cwd: root,
  beforeOpen: () => { const fd = fds.pop(); if (fd !== undefined) closeSync(fd); }, // free ONE fd
});
try { for (;;) fds.push(openSync("/dev/null", "r")); } catch { /* full */ }
const r = await e.readConfinedBytes(join(root, "link", "notes.txt"), { maxBytes: 100 });
```

run 3× under `ulimit -n 128` (`run-escape.ts`):

```
{"probe":"realpath EMFILE","read":"OUTSIDE BYTES"}
{"probe":"realpath EMFILE","read":"OUTSIDE BYTES"}
{"probe":"realpath EMFILE","read":"OUTSIDE BYTES"}
```

Without fd pressure the same read is refused "outside the workspace" (control,
`escape.ts`).

## Implementation

*— claude-opus-5-5, 2026-12-10*

**APPROVED** (orchestrator, delegated by the owner, night list 10/12). The
change only TIGHTENS confinement; it weakens no AGENTS §7 trust rule.

### Load-bearing assumption

**The lexical fallback is sound exactly when the errno says the path does not
exist — `ENOENT` or `ENOTDIR` — and for nothing else.** `realTarget` walks up
only `while (!entryExists(existing))` (`host-execution.ts:266`) and re-appends
the tail lexically (`:284`): the tail is DESIGNED as "components that do not
exist yet" (comment `:255-262`), and a component that does not exist cannot be
a symlink. `ENOENT` (a component is missing) and `ENOTDIR` (a prefix component
is a non-directory, so nothing below it exists) both mean that. Any other errno
means "it may exist, I could not look" — the case where a lexical name can hide
a link (proven fail-open above). The non-existent-root case that broke the WIP
is `ENOENT` (`lstat '/repo/sub'`), so it stays lexical.

### Preconditions

- One resolver for every confinement path: `this.resolvePath`
  (`:397`) feeds the root (`:401`), the writable dirs (`:402`, `:341`), and
  every target via `realTarget` in `confineRead` (`:712`) and `confineWrite`
  (`:1052`). Fixing it plus `entryExists`/`realEntryPath` covers all of them.
- `entryExists` has two more callers after confinement: `placeFile` (`:775`)
  and `writeContents` (`:798`); both run after `confineWrite`.
- The `realpath` config seam (`:106-112`) today REPLACES `safeRealpath`
  (swallow included, `:397`); its three users
  (`packages/exec/test/confinement.test.ts:343,362,577`) pass `realpathSync`
  for existing paths, so they do not depend on the swallow.
- The errors carry what is needed: `WorkspaceWriteError(message, code)`
  (`:127-135`), `WorkspaceReadError("unresolvable", …)` (`:141-158`).
- The only production construction is `packages/cli/src/wiring.ts:1032`
  (root = `config.cwd`, which may not exist in tests: `wiring.test.ts:815`);
  `droppedWritableDirs` is already reported there (`wiring.ts:1045`).
- `dirChain`'s recheck (`:1019-1026`) already fails closed on any realpath
  failure (refused as "moved"); not changed.

### Design

1. `isAbsent(error)`: `errnoOf(error)` is `ENOENT` or `ENOTDIR`.
2. New exported `PathResolveError extends Error` (`name`, `path`, `code:
   string | undefined`): "could not tell where `path` is (`code`)".
3. `resolverOf(kernel)` returns `(p) => { try { return kernel(p) } catch (e)
   { if (isAbsent(e)) return p; throw new PathResolveError(p, errnoOf(e)) } }`.
   `safeRealpath` becomes `resolverOf(canonicalRealpath)`.
   **Seam semantics change:** `config.realpath` now stands in for the KERNEL
   (it may throw); the constructor always wraps it:
   `this.resolvePath = resolverOf(config?.realpath ?? canonicalRealpath)`. A
   test can then inject an errno, and no seam can bypass the classification.
   The three existing seam tests are unaffected (their `realpathSync` throws
   only `ENOENT`, now classified → lexical, as before). Update the comment.
4. `entryExists`: `false` only when `isAbsent`; any other errno →
   `PathResolveError`.
5. `realEntryPath`: its `lstat` catch (`:219-221`) and `readlink` catch
   (`:231-233`) fall back to `resolvePath(at)` only when `isAbsent`; else throw
   `PathResolveError`.
6. Surfacing (one message shape, model-actionable, naming the errno):
   - `confineWrite`: catch `PathResolveError` → `WorkspaceWriteError("refused:
     cannot resolve <p> (<code>) — try again: <path>", code)`.
   - `confineRead`: → `WorkspaceReadError("unresolvable", same text)`.
   - `placeFile` `:775` and `writeContents` `:798`: the same
     `WorkspaceWriteError` mapping (a small private helper, not a copy).
   - Constructor, project root: a `PathResolveError` PROPAGATES (decision D2).
   - Constructor, writable dir: `writableRootsOf` treats it like a dangling
     link — dropped and reported in `droppedWritableDirs` (decision D3).
7. No retry (decision D1).

#### Orchestrator decisions

- **D1 — retry on `EMFILE`?** No (recommended, chosen). A retry narrows the
  over-refusal but is not the security fix, adds timing to a sync path, and was
  part of the WIP that broke. A refused write is retryable by the model; the
  message says "try again".
- **D2 — project root unresolvable (non-absent errno) at construction?** Throw
  (recommended, chosen): a `HostExecution` with no known root cannot confine,
  and a loud start-up failure beats a silently mis-rooted session. Alternative
  (keep lexical root) only over-refuses, but violates the spec's "never fall
  back to lexical". `ENOENT` roots keep working (load-bearing assumption).
- **D3 — writable dir unresolvable at construction?** Drop and report, as for
  a dangling link (recommended, chosen; `:330-347`). Fails closed (the dir is
  not writable) without killing start-up.
- **D4 — new `lstat` seam?** No (recommended, chosen): the WIP's `pathCall`
  seam is where it broke; real-errno tests (below) cover `lstat` instead.

### Files

1. `packages/exec/src/host-execution.ts` — design 1-6 (≈40 lines).
2. `packages/exec/test/fixtures/emfile-confine.ts` — NEW child (the repro's
   `escape-child.ts` + `child.ts` modes, printing one JSON line).
3. `packages/exec/test/confinement-errno.test.ts` — NEW tests below.
4. `scripts/test/posix-only.test.ts` — add the new file's `bin` count
   (`sh`+`ulimit`, near `:188`) and `mode` count (`chmod 000`, near `:219`).
5. `changelog.d/confinement-emfile.security.md` — one bullet: under file-
   descriptor pressure (or another unexpected filesystem error) a confined
   read could return a file outside the workspace through an in-workspace
   symlink, and in-workspace writes were refused as "outside"; such a path is
   now refused with the error named.

### Failure modes

- **`ENOENT` root/target/writable dir** (not created yet): lexical, unchanged —
  pinned by T4 and by `wiring.test.ts:812` / `model-proxy.test.ts:591`.
- **`EMFILE`/`ENFILE` on any resolve**: refused with the errno; the model may
  retry. No write, no read, no partial temp (refusal is before `dirChain`).
- **`EACCES` on a component** (unsearchable dir): refused at confinement with
  `EACCES` (was: walked up, lexical, then a later accidental refusal).
- **A seam/kernel error with no `code`**: not absent → refused (closed).
- **Race (fd freed between checks)**: every resolve on the path is classified,
  so the first failure refuses; a later success cannot be reached through a
  lexical answer. The re-confinement after open (`:669`) also refuses.
- **win32**: `realpathSync.native` failure still falls back to the JS form
  (`:175-184`, unchanged); only the JS form's errno is classified. A missing
  path is `ENOENT` there too. Unverified on the Windows test PC — the seam test
  T2 runs on the win32 CI leg.
- **Start-up under fd exhaustion** (D2): the agent build fails loudly instead of
  running mis-rooted. Accepted.

### Tests

New file `packages/exec/test/confinement-errno.test.ts`. Red first on the
current code, each on the property's assertion.

- **T1 (real errno, the fail-open; `posixOnly("bin")`)** — spawn the fixture
  under `sh -c "ulimit -n 128; exec …"`: root realpath'd, `root/link → outside/`,
  `beforeOpen` frees one fd. Assert the result is NOT `OUTSIDE BYTES`, and,
  when the child's probe reports `realpath EMFILE`, that it is a
  `WorkspaceReadError` `unresolvable` naming `EMFILE`. RED today (3/3 above).
  (On a Linux whose `realpath` needs no fd the escape cannot happen and the
  read is refused "outside": green on both there, never wrong; macOS is the red.)
- **T2 (real errno, over-refusal; `posixOnly("bin")`)** — same child, write
  inside a root named through a symlink: the error must NOT match
  `/outside the workspace/` and must carry `code === "EMFILE"` when the probe
  saw it. RED today (repro line 1).
- **T3 (seam, all platforms incl. win32)** — `realpath` seam throws an error
  with `code` `EMFILE`, `EACCES`, `EIO`, and one with no code, for the target
  only: `writeFile` → `WorkspaceWriteError` with that `code`, nothing written;
  `readConfinedBytes` → `WorkspaceReadError` `unresolvable`. RED today (the raw
  error escapes untyped). And the seam throwing `ENOENT`/`ENOTDIR` for a new
  path still lets a write into a new sub-dir succeed.
- **T4 (non-existent root/writable dir)** — `new HostExecution({ root:
  <tmp>/missing/sub, writableDirs: [<tmp>/missing2] })` does not throw and does
  not drop the dir. Green before and after (regression guard for the WIP's break).
- **T5 (`EACCES` via `entryExists`; `posixOnly("mode")`, skip as root)** — a
  `chmod 000` dir in the root; `readConfinedBytes(locked/f)` →
  `WorkspaceReadError` `unresolvable` with `EACCES` (today: the raw `open`
  error, `:662`). Restore the mode in `finally`.
- **Mutation (§9):** make `isAbsent` return `true` → T1, T2, T3, T5 must go red;
  revert.
- Must stay green: `packages/exec/test/confinement.test.ts` (seam users),
  `packages/cli/test/wiring.test.ts`, `packages/cli/test/model-proxy.test.ts`,
  `scripts/test/posix-only.test.ts`; then `bun run check`.

Unverified: whether Bun's `realpathSync` needs an fd on Linux (decides only
whether T1/T2 are red there; the ubuntu CI leg runs them either way).

## Execution

*— claude-opus-5-5, 2026-12-10*

**Load-bearing check re-run (holds).** `realpathSync`/`lstatSync` on
`/repo/sub` → `ENOENT`; on `/etc/hosts/x` and `/etc/hosts/x/y` → `ENOTDIR`.
Repro re-run on the unchanged code: still `OUTSIDE BYTES` 3/3 and the three
over-refusals (identical to Context).

**As built** (`packages/exec/src/host-execution.ts`), in plan order:
- `PathResolveError` (`:194`), `isAbsent` (`:210`), `resolverOf` (`:219`),
  `safeRealpath = resolverOf(canonicalRealpath)` (`:233`).
- `realEntryPath`: `lstat`/`readlink` catches fall back only when absent, else
  `PathResolveError`. `entryExists` (`:307`): `false` only when absent.
- Seam: `this.resolvePath = config?.realpath ? resolverOf(config.realpath) :
  safeRealpath` (`:478`); seam doc comment updated.
- Surfacing: `unresolvedText` + `writeChecked` (`:241`) map to
  `WorkspaceWriteError(…, code)` in `confineWrite` (`:1141`), `placeFile`
  (`:864`), `writeContents` (`:887`); `confineRead` →
  `WorkspaceReadError("unresolvable", …)`. Root: propagates (D2).
  `writableRootsOf`: dropped and reported (D3). No retry (D1), no lstat seam (D4).
- Tests: `packages/exec/test/confinement-errno.test.ts` (T1–T5, 10 cases),
  fixture `packages/exec/test/fixtures/emfile-confine.ts`, pins in
  `scripts/test/posix-only.test.ts` (bin +2, mode +1; sorted before
  `confinement.test.ts`). Fragment `changelog.d/confinement-emfile.security.md`.

**Red → green.** On the buggy code: 9 fail / 1 pass (T4, green by design) — T1
`Expected: not "OUTSIDE BYTES"`; T2 `Expected: "EMFILE" Received: undefined`;
T3 raw `seam EMFILE` etc. escaping untyped (ENOENT/ENOTDIR rows too: the seam
was unwrapped); T5 raw `open` error. After: 10/10. Repro after the fix:
`{"probe":"realpath EMFILE","name":"WorkspaceReadError","reason":"unresolvable"}`
×3; writes → `WorkspaceWriteError code EMFILE "refused: cannot resolve <tmp>/… (EMFILE) — try again: …"`.

**Mutations (§9), each reverted:**
- `isAbsent` → always `true`: T1, T2, T3 ×4, T5 red (7 fail, 3 pass = T3
  ENOENT/ENOTDIR + T4).
- `entryExists` swallows again (`return false`): with T5 as planned (`chmod
  000`) it stayed GREEN on macOS — `realpath` of a `000` dir fails `EACCES`
  itself, so the next resolve catches it. **Drift:** T5 now also runs a `0400`
  dir (readable, not searchable: the dir resolves, `lstat` of its entry does
  not) → this mutation goes red (1 fail).
- Seam unwrapped (`config?.realpath ?? safeRealpath`): T3 ×6 red.

**Covering files green:** `packages/exec/test/` (all), `cli/test/wiring.test.ts`,
`cli/test/model-proxy.test.ts`, `scripts/test/posix-only.test.ts`: 332 pass,
7 skip (pre-existing opt-in/platform), 0 fail. `tsc -p packages/exec` clean;
`biome check` on the 4 changed files clean. Full gate: left to the script.

**Debt (not changed, fail-closed):** `realTarget`'s dangling test
(`entryExists(existing) && !existsSync(existing)`) still reads any `stat`
failure as "dangling" — refused, but with a dangling-link message if `stat`
ever failed for another errno (`stat` takes no fd, so not the EMFILE path).
`placeFile` maps a refused re-read to `taken` (no write). Linux red/green of
T1/T2 unverified here (see Context's Unverified line).

## Review

*— claude-opus-5-5, 2026-12-10* (fresh context; same model as the plan's
author, different from the executor — shared plan blind spots may survive.)

**Verdict: APPROVE-WITH-NITS.** No HIGH/MEDIUM finding.

**Gate (run here, macOS):** touched + dependent files
(`confinement-errno`, `confinement`, `posix-only`, `wiring`, `model-proxy`):
138 pass / 0 fail. `bun test packages/exec`: 255 pass / 7 skip / 0 fail (the
new file: 10 pass, 0 skip). `bun run lint` clean; `bun run typecheck` OK. The
full `bun run test` was not run by this review.

**Red / mutation (§9), tree byte-identical after each:**
- `main`'s `host-execution.ts` with the new tests: 9/10 fail (T1, T2, T3 ×6, T5).
  T4 is green on both, as planned.
- `isAbsent` → always `true`: T1, T2, T3 (EMFILE/EACCES/EIO/no-code) and T5 fail.
- `entryExists` swallowing every errno again: T5 fails.

**Premise table:** walk-up `while (!entryExists)` + lexical tail (`:336`,
`:354`) TRUE; one resolver feeds root/writable/targets (`:478-483`, `:795`,
`:1141`) TRUE; `entryExists` callers after confinement (`:864`, `:887`) TRUE;
only production construction `cli/src/wiring.ts:1032` TRUE; no consumer
outside `exec` reads `WorkspaceWriteError.code` TRUE (grep).

**Attacks tried:**
1. ENOTDIR as "absent": a non-dir prefix (even a link to an outside file) makes
   the walk stop at an existing entry, which `realEntryPath` follows → still
   refused "outside". Holds.
2. ELOOP / ENAMETOOLONG on an intermediate component: was lexical walk-up, now
   `PathResolveError`. Still refused (fail-closed); the message is slightly
   worse. No finding.
3. A seam bypass: the constructor always wraps `config.realpath`
   (`resolverOf`), so no test seam skips classification. Holds.
4. win32: a native `realpath` failure falls back to the JS form (unchanged); a
   missing path is ENOENT there. Not verified on win32.
5. Privacy grep of the diff (IPs, user/host names, key paths): none.

**Nits (low):**
- N1 `host-execution.ts:414-420` (D3) and `:482` (D2 root propagates): no test
  pins either. Both are fail-closed whichever way they break.
- N2 `cli/src/wiring.ts:1045`: the drop notice says "(not an absolute dir, or
  the filesystem root)", which is wrong for a D3 drop (EMFILE/EACCES). It is
  misleading, but the dir is still not writable.
- N3 `host-execution.ts:276-295`: the `realEntryPath` errno branches can only be
  reached in a race and are not pinned by a test.
- N4 `placeFile:872`: under fd pressure an identical file is reported `taken`
  (fail-closed, noted in Execution).

**Executor:** followed the plan (design 1-6, D1-D4), and the tests are real-errno
plus a seam on all platforms, with no fixed sleeps. Its claims match the code.
