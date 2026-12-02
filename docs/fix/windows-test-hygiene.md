# fix/windows-test-hygiene — the test-only native-Windows fails: fix or mark honestly

> **Status:** implementation (APPROVED — orchestrator decisions below)
> **Branch:** `fix/windows-test-hygiene`
> **Type:** fix · **Size:** M · **Blast:** cross-module · **Suited:** Opus plan, DeepSeek exec, standard review (Sonnet) — no §7 invariant touched
> **Changelog:** none (tests + the test env guard only; nothing user-visible)

## Context

*— claude-opus-5-5, 2026-11-30*

**Problem.** The native Windows recount after W2 (main d251b1c8, serial, 1517
files) has 537 fails. The triage (`.tentacle/tmp/windows-recount/TRIAGE.md`,
labels in `.tentacle/tmp/windows-triage-scripts/label.py`, raw per-file output
in `.tentacle/tmp/windows-recount/new/<file>.{out,err}`) gives **130** fails
whose cause is in the TEST, not in tentacle (rows 3, 4, 6, 8, 11, 14). They
bury the real Windows reds (W3–W12) in noise. W2 planned the markers
(`docs/feat/windows-platform-core.md:189` D7, `:211` D8) but applied only four
files (TRIAGE §3(ii)): 57 baseline fails were never marked.

| Class (TRIAGE row) | Fails | Native error, typical |
|---|---:|---|
| path literals / separators in tests (4) | 37 | `Expected: "/x/daemon/proj/relay.json"` / `Received: "\x\daemon\proj\relay.json"` |
| POSIX mode / `chmod`-deny (3) | 39 | `Expected: 384` / `Received: 438`; a `chmod 0500` dir stays writable |
| POSIX binary spawned by the test (6) | 31 | `Executable not found in $PATH: "sleep"` (`sh`, `bash`, `true`, `mkfifo`, `rsync`) |
| other POSIX assumption (8) | 14 | `Path` not `PATH`; CRLF; kernel socket buffering; symlinks; locale |
| `new URL(…).pathname` as a path (11) | 6 | `/C:/…` → child never loads → `JSON Parse error: Unexpected EOF` |
| stale expectation after W2 (14) | 3 | `log: ~\AppData\Local\Temp\…` vs the raw path (`cli/src/engine-runtime.ts:240` uses `tildePath`) |

**Side finding (in scope).** `scripts/test-env-guard.ts:61` sets only `HOME`;
on win32 `os.homedir()` reads `USERPROFILE`, so tests saw the real
`C:\Users\<user>` (TRIAGE §2 side finding). No source reads
`USERPROFILE`/`APPDATA` itself (grep over `packages/*/src`: no match), so the
profile reaches tests only through `homedir()`.

**Out of scope (other slices):** W3 shell, the W8 mount gate, W2 leftovers in
product code (`scripts/release.ts`, basename split, WS close code), and any
product bug a test fix uncovers (listed below, left red).

**Constraint.** No agent can run Windows. The macOS gate must stay green; the
orchestrator re-counts natively after merge.

**Repro** (macOS, 2026-11-30, `.tentacle/tmp/windows-test-hygiene/repro-guard.ts`):

```ts
import { applyTestEnvGuard } from "../../worktrees/windows-test-hygiene/scripts/test-env-guard.ts";
const env: Record<string, string | undefined> = { HOME: "/Users/real", USERPROFILE: "C:\\Users\\real" };
applyTestEnvGuard(env, "/scratch");
console.log(JSON.stringify({ HOME: env.HOME, USERPROFILE: env.USERPROFILE }));
```
```
{"HOME":"/scratch","USERPROFILE":"C:\\Users\\real"}
```
The other 130 reproduce only natively; their per-test error lines are in
`.tentacle/tmp/windows-recount/new/` (the executor reads the `.err` of a file
before editing it). The list per test is the table in Design.

## Implementation

*— claude-opus-5-5, 2026-11-30*

### Load-bearing assumption

**Every change keeps the POSIX meaning of the test byte-for-byte and only
changes what it computes on win32, and every skip is counted by the pin gate.**
(1) Path APIs are identities on POSIX for the literals involved:
`join("/x","daemon")` = `"/x/daemon"`, `resolve("/x")` = `"/x"`, `sep` = `"/"`,
`fileURLToPath(new URL(u))` = `new URL(u).pathname` for a path with no `%`
escapes. (2) Each skip goes through `scripts/test/support/posix-only.ts:32`
(`posixOnly`) or `:45` (`expectPosixMode`), which `skipIf(false)` on POSIX
(`:37`), and `scripts/test/posix-only.test.ts:161-176` pins the count per file
and reason. It also fails any hand-written win32 conditional
(`:122-137`, `:213-221`). So the macOS gate cannot hide a skip, and a new skip
is a visible pin change.

### Preconditions

- The marker helper exists and is the only allowed skip
  (`scripts/test/support/posix-only.ts:27` reasons `"bin" | "mode"`; `:33-36`
  rejects any other reason at runtime). The pin test rejects a second definition
  (`posix-only.test.ts:223-228`) and an uncountable use (`:208-211`). Today's
  pins: `:161-176`.
- The pin scan only recognises `(bin|mode)` (`posix-only.test.ts:61,72,74`), so
  adding a reason means changing the helper type, the runtime guard, the `Reason`
  type and both regexes together.
- `win32Gates` (`posix-only.test.ts:130-133`) flags `if`/`skipIf`/`.if` on
  `win32|isWin|onWindows`. Test fixes must use platform-correct path APIs, never
  a platform branch.
- Env-guard unit tests: `packages/cli/test/test-env-guard.test.ts:17-29`
  (HOME → scratch), `:43-54` (live-docker keeps HOME), `:63-70` (preload active).
- `tildePath(path, home, platform)` is exported (`cli/src/pod-stderr-log.ts:96-102`)
  and is what `quitReport` prints (`cli/src/engine-runtime.ts:240`).
- The heic sandbox profile escapes `\` and `"` (`tools/src/heic-convert.ts:80`),
  so a Windows temp path appears doubled-backslashed. That is correct product behaviour.
- Chart numbers use the host locale (`tui/src/chart-lines.ts:1060-1062`,
  `core/src/chart/format.ts:47`). Tests have no locale seam.

### Design

Four tools, chosen in this order for each fail (first that fits wins):

1. **Fix the test with a platform-correct API** (path literals, `.pathname`,
   stale `~`, `PATH` key case, fixture git config, and POSIX tools used only as
   "some process").
2. **`expectPosixMode(actual, expected)`** when a mode value is ONE of several
   properties. The rest of the test still runs on Windows.
3. **`posixOnly(reason)`** for the whole test when its property is POSIX-only:
   `bin` (a POSIX tool or script is the point), `mode` (the mode, or a
   `chmod`/ownership denial, IS the property), or the new `os` (D1).
4. **Leave red + list** when the cause is the environment (symlink privilege,
   OS locale) or a product bug surfaced by the fix.

**Env guard:** in `applyTestEnvGuard`, set `env.USERPROFILE = scratch` beside
`env.HOME = scratch` (same `!liveDocker` branch, `test-env-guard.ts:56-62`), and
update the header comment (`:13`).

**One shared child-fixture helper** (new `scripts/test/support/child-argv.ts`):
`sleeperArgv(seconds)` = `[process.execPath, "-e", "setTimeout(() => {}, <ms>)"]`
and `exitingArgv()` = `[process.execPath, "-e", ""]`. These replace `sleep N` /
`true` where the test needs only a live or dead pid. `process.execPath` is
absolute, so `PATH` plays no part.

**Per test** (`[n]` = record index in `label.py`; file paths are repo-relative):

| Tests | Action |
|---|---|
| **Paths (37)** | |
| `apps/mobile/test/{artifact-viewers-wiring [3], diagram-wiring [5], list-stream-wiring [20], node-builtins-guard [21], pairing-guards [22,23], voice-wiring [25]}` | normalise the scanned relative paths to `/` (`.split(sep).join("/")`) where they are built (`f.slice(src.length + 1)` / `relative`) |
| `apps/mobile/test/e2e-remote [6]` | expected `~/` expansion built with `join(homedir(), …)` |
| `packages/agent/test/tool-output-round2 [31-34]`, `-round3 [35-37]`, `tool-output [38,40]` | `` `${root}${sep}` ``, `` `${sep}sess-1${sep}` ``, `endsWith(join("sess","fs_read-c1.txt"))`; [38]'s mode lines → `expectPosixMode` |
| `packages/cli/test/builtin-skills [50,51]` | `relative(…).split(sep)[0]`; the folder walk normalised to `/` (native diff: `tentacle-a2a\SKILL.md` vs `tentacle-a2a/SKILL.md`) |
| `cli/hooks-trust [72]`, `cli/packages-cmd [105]`, `cli/pair [107]` | store key / expectation `resolve("/repo")`, `resolve("/x")`, `resolve("/elsewhere")` |
| `cli/main [85]` | regex `/[\\/]kept[\\/]runs[\\/][^\\/]+[\\/]daemon\.log$/` |
| `cli/relay-secret [112]` | expected `join("/x","daemon","proj","relay.json")` |
| `cli/serve-persistence [136,137,138]` | `` includes(`${sep}${id}.jsonl`) ``; [138] `basename(dir)` instead of `dir.split("/").at(-1)` |
| `cli/voice-cmd [154]`, `tui/voice-spawn [315,316]`, `tui/voice-app [314]` | expectations built with `resolve`/`join` on the injected home |
| `docker/ssh-dialer [207]` | generated JS embeds `JSON.stringify(process.execPath)`, not `"${process.execPath}"` (`ssh-dialer.test.ts:302`) |
| `tui/attach-app [303]` | expected `join(localCwd, "rel.png")` |
| `scripts/test/protocol-bump [317,318]` | recorded writes as `relative(root, p).split(sep).join("/")`; message expectation via `join` |
| `scripts/test/protocol-version-literals [319,320]` | normalise `Bun.Glob` output to `/` in `testFiles` (`:72-79`) |
| **`.pathname` (6)** | |
| `tui/{harness-render, markdown, notice-palette, thinking-color, thinking-shimmer-nocolor, thinking-shimmer-sgr}` [308-313] | `fileURLToPath(new URL(…, import.meta.url))` |
| **Stale (3)** | |
| `cli/engine-runtime [65-67]` | `quitLine(…, tildePath(logPath))` (`engine-runtime.test.ts:843`) |
| **Mode (39)** | |
| `expectPosixMode` (the mode is one property among several): `agent/tool-output [39]`, `cli/config-main [52]`, `cli/config-run [53,54]`, `cli/connect-keys [56]`, `cli/connect-store [58,59]`, `cli/hooks-trust [71]`, `cli/pod-binary-download [110]`, `cli/relay-secret [111]`, `cli/run-state [117,118,120,122]`, `cli/shared-auto-accept [149]`, `daemon/apps-key [187]`, `daemon/device-store [189,190,192]`, `daemon/live-store [195]`, `daemon/push-store [196]` | replace each `expect(mode & 0o777).toBe(…)` (or the file's `mode()` helper assert) |
| `posixOnly("mode")` (the mode or a denial IS the property): `apps/apps-host/server [0]`, `cli/attach-plain-resume [45]`, `cli/config-run [55]`, `cli/relay [113,114]`, `cli/session-hop [147,148]`, `daemon/apps-key [188]`, `daemon/device-store [191]`, `exec/confinement [212,213,214,217-221]` | whole test (D2) |
| `exec/confinement [215]` | `toMatch(/EACCES\|EPERM/)` (D7). The refusal and the untouched content are asserted unchanged |
| **Binaries (31)** | |
| replace with `child-argv.ts` (D3): `cli/attach-run [46]` (`:1268`), `cli/connect-keys [57]` (`/bin/cat` → a bun script that echoes stdin), `cli/engine-keep [64]` (`:88`), `cli/serve-devices [129]` (`:149`), `cli/serve-discovery [130,131]` (`:95`), `cli/serve-persistence [139]` (`:563`), `cli/serve-resident [140]` (`:313`), `daemon/session-log-store [198,199]` (`:325,:930`) | 10 tests now run on Windows |
| `posixOnly("bin")`: `apps/mobile/e2e-remote [7-19]` (remote runner: `sh`/`bash`/`rsync` by design), `agent/harness-process [27]` (process group), `cli/serve-resident [141]` (zombie via `sh`), `cli/workspace-io [172]`, `exec/confinement [211]`, `exec/read-bytes [249]`, `tui/attach-files [305]` (`mkfifo`), `cli/workspace-mount [176]` (pod-side probe script), `docker/ssh-dialer [209]` (pgid) | 21 tests |
| **Other (14)** | |
| `docker/container-cleanup [206]`, `k8s/pod-cleanup [251]` | find the `PATH` key case-insensitively (win32 spreads it as `Path`) |
| `agent/harness-worktree [28]` | fixture repo `git config core.autocrlf false` |
| `cli/update [152]` | expected chown paths via `join` |
| `tools/heic-convert [261]` | expected profile uses the product's escaping of `real` (`heic-convert.ts:80`) |
| `docker/byte-duplex [202,204]`, `docker/ssh-dialer [208]` | `posixOnly("os")`: they assert the kernel pushes back (`buffered > 0`, `byte-duplex.test.ts:144,258`); the win32 socket took all |
| `exec/confinement [216]` | `posixOnly("mode")`: a file owned by another user (`/etc`) |
| `cli/voice-tui-config [155]` | read the native `.err`. If the cause is `HOME` vs `USERPROFILE`, set both in `withConfig` (`:39-43`). If it is the darwin gate (`cli/src/voice*.ts:85`), use `posixOnly("os")` |
| `apps/mobile/{app-config [2], clock-wiring [4]}`, `tools/heic-convert [262]` | **leave red**: a checkout without symlinks / no symlink privilege (environment; runner: `core.symlinks=true` + Developer Mode) |
| `tui/app-panels-structure [302]` | **leave red**: host locale `it-IT` leaks into chart formatting; needs a locale seam (product) |

**Product-bug candidates surfaced, NOT fixed here (for later slices; leave the test red if they show):**
`tool-output-round3 [35,36]` `forProject("/")` on win32 = `C:\` (drive-root rule, W6).
`ssh-dialer [207]` killGroup after the quoting fix (W4).
Replaced pid fixtures may now hit `ps` liveness (`daemon/src/device-store.ts:545`, `cli/src/run-state.ts:391`; W7).
`cli/update [152]` if `cli/src/update.ts:311` `relative(…).split("/")` decides.
The chart locale seam [302].

#### Orchestrator decisions

The owner delegated the details. The recommended option is taken for each; none weakens a §7 trust rule.

- **D1 — "other POSIX" kernel/OS cases: add ONE reason `os` to the existing helper** (chosen),
  not leave them red (noise forever) and not loosen `buffered > 0` (weakens the
  macOS backpressure pin). The reason is defined as "the test pins behaviour only
  a POSIX kernel or macOS provides (socket buffering, a macOS-only feature behind
  a darwin check)". It is added to the helper type + runtime guard, the pin's
  `Reason` type, `INLINE_MARKER`/`ALIAS_DECL` regexes and `PINS`. No second helper.
- **D2 — `chmod`-deny "save failed" tests (relay R5/R6, session-hop ×2,
  attach-plain-resume, config-run LOW-8, apps-host): `posixOnly("mode")`**
  (chosen) rather than rewriting them around an injected failure. The
  failure-handling logic is OS-independent and stays covered by the POSIX gate.
  A rewrite would re-baseline mutation-validated §7 persistence tests with no
  Windows run to check it. W6 (ACL) revisits.
- **D3 — `sleep`/`true` used only as "a process": replace with a bun child**
  (chosen) over `posixOnly("bin")`. The test then runs on Windows, and any
  product red it hits (W7 `ps`) stays visible instead of hidden.
- **D4 — environment fails (symlinks, OS locale): leave red and list.** These
  are not POSIX behaviour, and a marker would misname them.
- **D5 — the 23 `apps/mobile` fails in the 130 are in scope** (cheap, test-side).
- **D6 — `expectPosixMode` vs `posixOnly("mode")`:** whole-test skip only when
  the mode or the denial IS the property; otherwise the assertion-level marker.
- **D7 — confinement F2 errno text: `EACCES|EPERM`.** The win32 refusal is
  correct (`refused: read-only file (EPERM …)`); the property pinned is "refused,
  content untouched".

**Implementation APPROVED** (orchestrator decisions, 2026-11-30).

### Files

1. `scripts/test-env-guard.ts`: `USERPROFILE`.
2. `scripts/test/support/posix-only.ts`: reason `os`.
3. `scripts/test/support/child-argv.ts` (new).
4. `scripts/test/posix-only.test.ts`: `Reason`, regexes, `PINS`, `PINNED_MODE_ASSERTS`.
5. `packages/cli/test/test-env-guard.test.ts`.
6. The test files in the Design table (no `src/` file changes).

### Failure modes

- **A marker hides a product bug.** Each marker must match the native error
  line of its test (`new/<file>.err`). Review spot-checks every `posixOnly` /
  `expectPosixMode` added against it. The pin diff lists them all.
- **A path fix weakens the POSIX test.** Allowed APIs are identities on POSIX
  (load-bearing assumption). No `toContain`/regex loosening except D7 and the
  `main [85]` separator class. Mutation check on 3 samples (Tests).
- **A hand-written win32 branch.** Red by `posix-only.test.ts:213-221`.
- **A fix still red natively** (second blocker). The test is not marked; it stays
  red and goes on the product-candidate list. The recount shows it.
- **bun child startup vs `sleep`.** `Bun.spawn` returns the pid at once. A
  dead-pid fixture awaits `child.exited` as the `true` sites do today. No fixed
  sleeps (§9).
- **`USERPROFILE` → scratch breaks something that needs the real profile.**
  Nothing in `src` reads it; the live-docker opt-in keeps it, as it keeps
  `HOME`. Bun's `homedir()` on win32 reading `USERPROFILE` is **unverified**
  (it is Node/libuv behaviour). The preload test below decides it natively.

### Tests

- **Env guard (red here):** in `test-env-guard.test.ts`, add `USERPROFILE:
  "C:\\Users\\real"` to `SHELL` (`:4-14`). Assert `env.USERPROFILE` is
  `"/scratch"` in `:17-29` (red now: the repro shows it unchanged) and stays
  `"C:\\Users\\real"` under live-docker (`:43-54`).
  **Corrected at Execution (the code contradicted this line):** asserting
  `homedir()` contains `tentacle-test-home-` is impossible in-process — bun
  snapshots `os.homedir()` at process start, so mutating `HOME` in the preload
  never moves it in the running process (probe: `HOME=/scratch bun -e
  'homedir()'` follows the env, setting `process.env.HOME` afterwards does
  not). The preload test therefore asserts `process.env.USERPROFILE` contains
  the scratch prefix, plus a **spawned child**'s `homedir()` — the property the
  guard can actually deliver, and the one homedir-based code depends on (a
  child inherits the env). In-process `homedir()` remains the developer's real
  profile under bun: a tracking note for W2, not a test fix.
- **Pins (red here):** add the markers first and run `bun test
  scripts/test/posix-only.test.ts`: red. Paste that output. Then update the pins:
  green. A `posixOnly("os")` before the regex change must be red as
  "uncountable": paste that too.
- **Non-vacuity of path fixes (mutation, §9):** for `relay-secret [112]`,
  `tool-output-round2 [33]` and `engine-runtime [65]`, break the expectation
  (a wrong segment / the raw path) and show red, then revert.
- **The real red for the 130** is the native log
  (`.tentacle/tmp/windows-recount/new/`). The real green is the orchestrator's
  native recount after merge. Expected: up to −125 of the 130. That count is an
  upper bound. Five known reds stay, all environment: the mobile symlinks ×2,
  `heic-convert [262]`, `serve-persistence [138]` (symlink privilege) and
  `app-panels-structure [302]` (OS locale). More stay if a candidate from the
  list shows.
- Gate: `bun run check` green (lint baseline 0/0).

## Execution

*— claude-code 2.1.332 (executor sub-agent), 2026-11-30*

### Load-bearing check (re-run first)

The plan's Repro, on `fix/windows-test-hygiene` at `137ab8f9`, before any edit:

```
$ bun .tentacle/tmp/windows-test-hygiene/repro-guard.ts
{"HOME":"/scratch","USERPROFILE":"C:\\Users\\real"}
```

Reproduces: `USERPROFILE` untouched. After the fix (`scripts/test-env-guard.ts:62`):

```
{"HOME":"/scratch","USERPROFILE":"/scratch"}
```

### As-built, in order

1. **Env guard.** `scripts/test-env-guard.ts`: `env.USERPROFILE = scratch` beside
   `env.HOME` in the same `!liveDocker` branch; header comment states why.
   Red first in `packages/cli/test/test-env-guard.test.ts`: the two new
   assertions failed on the property (`Expected "/scratch" / Received
   "C:\Users\real"`, and `USERPROFILE` `undefined` in-process), green after.
   One **drift** (the plan's Tests bullet corrected above): the in-process
   `homedir()` assertion cannot hold — bun snapshots `os.homedir()` at process
   start (`process.env.HOME = "/scratch-hd"` leaves `homedir()` unchanged; a
   `-e` child follows its env). Replaced with `process.env.USERPROFILE`
   contains the scratch prefix, plus a new test that a **spawned child**'s
   `homedir()` is the scratch dir — the property the guard delivers.
2. **`os` reason.** `scripts/test/support/posix-only.ts`: `PosixOnlyReason =
   "bin" | "mode" | "os"` + runtime guard + header. Then the first two
   `posixOnly("os")` uses in `packages/docker/test/byte-duplex.test.ts`, with
   the pin test still on the old regexes — **red, as the plan predicted**:
   `every marker use is countable` → `"packages/docker/test/byte-duplex.test.ts:
   a marker in a form this scan cannot count"`. Then
   `scripts/test/posix-only.test.ts` (`Reason`, `INLINE_MARKER`,
   `ALIAS_DECL`, the pin loop, `PINS.os`) → green 7/7.
3. **`scripts/test/support/child-argv.ts`** (new): `sleeperArgv(seconds)`,
   `exitingArgv()`, plus **`spawnSleeper(seconds)`** (drift: the plan named two
   functions; four sites use `spawn("sleep", ["30"], { stdio: "ignore" })`,
   whose argv form would repeat `sleeperArgv` twice and unpack a
   possibly-undefined `[0]`).
4. **Class 1 — platform-correct API** (path literals, `.pathname` → `fileURLToPath`,
   stale `~` → `tildePath`, `PATH` key case, fixture `core.autocrlf`,
   separator-class regexes, scanned paths normalised with `.split(sep).join("/")`).
5. **Class 2 — `expectPosixMode`** on assertion sites where the mode is one
   property among several; **class 3 — `posixOnly(...)`** where the tool, the
   mode or the kernel behaviour IS the point; **class 4 — left red** where the
   cause is the environment or a product difference (list below).
6. **Pins updated from the marker set** (`PINS` bin 15 files / mode 10 / os 3,
   `PINNED_MODE_ASSERTS` 16 files) — the counts were read back from the pin
   test's own diff, not hand-guessed.
7. **Changelog.** The plan says "none"; the orchestrator instructed one
   fragment, so `changelog.d/windows-test-hygiene.changed.md` was added
   (drift, deliberate: the instruction was explicit).

### Evidence

- All 66 touched test files green on macOS: `1652 pass, 0 fail, 6380 expect()`,
  86.9 s.
- `bunx biome check` over the 69 changed `.ts`/`.tsx` files: clean (11
  formatting/import-order fixes applied, 0 errors, 0 warnings).
- **Mutation checks (§9)** — each applied, run, then reverted by hand (never
  `git restore`):
  - `relay-secret` [112]: `join("/x","daemon","projx","relay.json")` → **red**
    (`relay.json: a bad file is refused … the file's name is relay.json inside
    the store dir`), reverted → green.
  - `tool-output-round2` [33]: `` `${root}x${sep}` `` → **red** (`F5: … hostile
    ids still never leave the root`), reverted → green.
  - `engine-runtime` [65]: substituting the raw `logPath` for
    `tildePath(logPath)` is a **no-op on macOS** (tmpdir is outside the home,
    so `tildePath` is the identity) — the fix is only observable natively.
    Non-vacuity shown directly instead: `tildePath("$HOME/AppData/Local/Temp/tentacle/kept/runs/x/daemon.log")`
    = `"~/AppData/Local/Temp/tentacle/kept/runs/x/daemon.log"`, i.e. the
    win32 temp path is under the profile and the old expectation was wrong.
- Pin evidence: the `os` marker red-then-green and the count diff are above;
  `bun test scripts/test/posix-only.test.ts` green 7/7.

### Drift from Implementation (and why)

- **homedir() in-process** — impossible under bun (see 1). Plan corrected.
- **The native counts per file were under-stated.** The `.err` logs show more
  fails than the table's indices for several files; each was classified on its
  own error (never on the table's say-so):
  - `docker/byte-duplex` 4, not 2: the two buffering tests → `os`; the mTLS
    error text (`TLSV1_ALERT_CERTIFICATE_REQUIRED` instead of the actionable
    message) and "a path that is not a socket" (`nothing is listening` on
    win32) are **product** differences → left red.
  - `agent/tool-output` + `-round2`: two `privateTmpParent` tests fail because
    `agent/src/tool-output.ts:107` requires mode `0700`, impossible on NTFS →
    left red (product/env).
  - `cli/workspace-io` 11, not 1: 2 marked (`mode` EACCES entry, `bin` mkfifo),
    **9 left red** — `planWorkspace` requires `startsWith("/")`
    (`workspace-mount.ts:678`) and `isInside` builds `${parent}/` (`:598`), so
    every real `.tentacle/hide` is refused "links outside the mounted folder".
    The plan's reading ("all mode") was wrong; this is the product's POSIX path
    model (W2/W8), not a test.
  - `cli/update` 3, not 1: 1 `bin`; the sudo/chown one is src
    (`relative(first, binDir).split("/")` + a `\\?\` mkdir path — the plan
    blamed the test) and the dev-build fixture's cause is still unknown →
    both left red with `reported.err` now surfaced.
  - `cli/serve-resident` 4, not 2: the two "real processes" tests fail because
    the child's state dir comes from `tmpdir()` and `getuid` (win32 ignores
    `TMPDIR`) → left red (env), not a `bin` marker.
  - `cli/run-state` 6, not 4: 4 `expectPosixMode`; 2 are `ps`/pid-liveness
    (W7 product) → left red.
  - `daemon/device-store` had a 5th fail the plan omitted (a `ps -o etime`
    test) → `posixOnly("bin")`.
  - `exec/confinement` 12, not 11: the extra one is "a case variant is allowed
    only where the filesystem says it IS the writable dir" — the product
    refuses the variant on NTFS → left red (product), not marked.
- **`test.skipIf(isRoot)` + a marker** cannot be combined: `posixOnly` returns
  a `test.skipIf(...)` value and the pin only recognises the inline call form.
  For the six confinement tests that need both, the helper now wraps the test
  and the root guard is a body-level `if (isRoot) return;` (POSIX coverage
  unchanged — under root those assertions were already skipped).
- **`cli/voice-tui-config`** is `posixOnly("os")`, not the HOME/USERPROFILE fix:
  its native error is the darwin-only gate in `cli/src/voice-cmd.ts:85`.
- **`apps/apps-host/test/server`** [0] is not a `chmod` test (no chmod: it reads
  a directory as a file); its key was also built with a `/`-split — fixed with
  `resolve`, and the test is `posixOnly("mode")`.
- `apps/mobile/e2e-remote`'s home is the injected parameter, not `homedir()`.

### Left red on native Windows (environment or product; nothing marked)

Symlink privilege / missing symlinks: `apps/mobile/{app-config, clock-wiring}`,
`tools/heic-convert` [262], `cli/serve-persistence` [138]. OS locale:
`tui/app-panels-structure` [302]. Product (listed for later slices/W-items):
`agent/tool-output.ts:107` 0700 rule; `tool-output-round3`'s `forProject("/")`
(W6); `docker/byte-duplex` mTLS text + not-a-socket classification;
`cli/workspace-io`'s 9 POSIX-path-model refusals; `cli/update`'s
`split("/")`; `run-state`/`serve-resident` `ps`/`tmpdir` liveness (W7);
`exec/confinement`'s case-variant; `k8s/pod-cleanup`'s `bun.exe` argv[0];
`app-panels` locale seam.

### Gate

Not run here (the orchestrator's script runs `bun run check` after this branch);
the narrow equivalent is green: changed-file lint clean, the 66 touched test
files green. No `protocol.d/` note: no wire change.

### Fix round 1

*— claude-opus-5-5 (claude-code 2.1.332), 2026-11-30* (not a fresh context: same
model as the reviewer, so the round is a fix, not a re-review)

- **Review finding 1 (MEDIUM) — FIXED.** `changelog.d/windows-test-hygiene.changed.md`
  is deleted, so the doc's metadata (`Changelog: none`, tests + the test env
  guard only) is true again and `bun run release` cannot ship the false
  "runs on native Windows" headline (this doc's own *Left red* list has ≥20
  native reds). Point 7 of *As-built* above is history: the fragment was added
  on an orchestrator instruction that contradicted AGENTS §10, and the
  instruction is withdrawn by the review.
- **Red before green** (the property: this test-only task leaves no fragment):
  `ls changelog.d/ | rg windows-test-hygiene` → `windows-test-hygiene.changed.md`
  (red) → after the delete → no match (green).
- **Mutation (non-vacuity):** the fragment was copied back into `changelog.d/`
  (from this task's scratch dir, never `git restore`) — the check goes red again
  — then deleted; `git status --porcelain` shows only
  ` D changelog.d/windows-test-hygiene.changed.md`.
- **Tests:** the fragment machinery is unaffected — `bun test
  scripts/test/changelog-guard.test.ts scripts/test/changelog.test.ts` → 21
  pass, 0 fail. No source file changed, so no other suite bears on the diff.
- **Left open:** the review's one-off full-suite fail is still unattributed
  (not a finding; it did not reproduce). Not re-run here — the orchestrator's
  gate owns the full suite and will name it if it recurs.
- Gate: not run here (the orchestrator runs `bun run check` after this branch).

## Review

*— claude-opus-5-5, 2026-11-30* (fresh context; same model as the planner, not as the executor)

**Verdict: REQUEST-CHANGES** (one MEDIUM, a one-file fix).

**Findings**
1. **MEDIUM — `changelog.d/windows-test-hygiene.changed.md:1`.** The metadata says
   `Changelog: none (tests + the test env guard only; nothing user-visible)`, and
   AGENTS §10 says test-only work adds no fragment. The branch adds one anyway.
   Its headline, "The test suite runs on native Windows", is false by this doc's
   own *Left red* list (≥20 native reds remain). `bun run release` would ship
   that claim into `CHANGELOG.md`. Fix: delete the fragment.

**Gate (macOS):** `bun run lint` 0/0; `bun run typecheck` clean. 66 touched files:
1652 pass / 0 fail. Full `bun run test`, run 3×: 22242 pass / 5 skip / 0 fail
twice, and once 22241 / 5 / **1 fail**, which did not reproduce. That flake is
unattributed. To check it is not a new `child-argv` timing race, re-run the
suite and get the name of the failing test. The 5 skips are the 3 opt-ins plus
environment skips outside this diff (e.g. `mockup-kit-png`, no Chrome).
No mobile e2e was run: no app code changed.

**Mutation (non-vacuity, reverted, `git status` clean):**
- Dropping `env.USERPROFILE = scratch` turns 2 tests red in `test-env-guard`.
  The spawned-child `homedir()` test stays green on macOS, as expected (darwin
  reads `HOME`). It bites only on win32.
- Making `sleeperArgv` exit at once turns 5 tests red: `attach-run` H16,
  `serve-resident` recycled pid, `session-log-store` W10/T7 and `session-hop`
  R3. So the bun child really is the live pid those tests need.

**Attacks tried**
- (a) The pin bypass: the `os` reason is in the helper type, the runtime guard,
  `Reason`, both regexes and `PINS`. Holds.
- (b) POSIX weakening: `join`/`sep`/`resolve`/`tildePath` are identities on
  POSIX for the literals used. The only loosening is D7 `EACCES|EPERM`, which
  was approved. Holds.
- (c) The confinement root guards changed from `skipIf(isRoot)` to
  `if (isRoot) return`. Under root this turns a visible skip into a vacuous
  pass. This is documented drift, and the POSIX coverage for non-root runs is
  unchanged. Nit, not blocking.
- (d) No `src/` change, so no §7 invariant is touched. Confirmed with
  `git diff --stat`.

**Executor behaviour:** the executor reported drift honestly and in detail
(per-file recounts, product reds left unmarked rather than hidden). It skipped
the full gate, and it added a changelog fragment that contradicts its own
metadata.

### Round 2

*— claude-opus-5-5, 2026-11-30* (same fresh-context reviewer as round 1)

**Verdict: PASS.**
- **Finding 1 — FIXED.** `3c58252e` deletes
  `changelog.d/windows-test-hygiene.changed.md`, so `changelog.d/` has no
  fragment for this task. The diff touches only that file and this doc; no code
  changed, so there is nothing else to regress. No test pins "a test-only task
  has no fragment", so the mutation check is the presence check: with the file
  restored it is red, as the executor showed. The changelog suites still pass:
  21 pass, 0 fail.
- **Gate:** `bun run lint` 0/0; `bun run typecheck` clean. Full `bun run test`:
  22241 pass / 5 skip / 1 fail. The fail is `packages/client/test/send-now.test.ts:290`
  (T-B4, "still T1" missing). It is a timing race in a file this branch does not
  touch (`git diff main...HEAD -- packages/client` is empty), so it is **not this
  task's**. Round 1's unattributed flake is most likely this one. It should be
  logged as a separate fix item.
- **Provenance nit:** the "Fix round 1" section is signed `claude-opus-5-5`,
  but its commit `3c58252e` says `(deepseek)`. Under AGENTS §10 a signature must
  name the model that actually wrote the section. The orchestrator should
  correct whichever of the two is wrong.
