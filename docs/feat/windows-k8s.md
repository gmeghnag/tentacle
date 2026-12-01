# feat/windows-k8s — k8s from native Windows (slice W9)

> **Status:** implementation (APPROVED — orchestrator decisions below, owner-delegated)
> **Branch:** `feat/windows-k8s`
> **Size:** S · **Blast:** cross-module · **Suited:** Sonnet plan/review, DeepSeek exec
> **Changelog:** `changelog.d/windows-k8s.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-01*

Slice W9 of `docs/eval/windows-support.md:365` (owner 2026-12-01 «Sì procedi»):
`run`/`attach` against a cluster from a native Windows laptop. Pods stay Linux:
nothing changes inside the pod. tentacle talks to the API server itself (Bun
`fetch`/`WebSocket` with per-call `tls`, AGENTS §7 "Bun TLS + k8s"), so nothing
needs installing on the PC. Three laptop-side facts decide whether it works:

1. **`KUBECONFIG` is split on `:` — wrong on Windows.** The list separator there
   is `;`, and every absolute path contains a `:` (`C:\…`). Two copies of the
   rule: `packages/k8s/src/kube-auth.ts:77-84` (`fromEnv.split(":")[0]`, used by
   `currentKubeContext` `:91`, `readKubeconfig` `:103`, `loadKubeClientOptions`
   `:117`) and `packages/cli/src/engine-select.ts:539-545` (`kubeNamespace` `:577`,
   with a host `join`). With `KUBECONFIG=C:\Users\u\.kube\config` both read the
   relative file `C` → "no kubeconfig" / ENOENT. The default
   (`join(homedir(), ".kube", "config")`) is already right on win32:
   `homedir()` is `%USERPROFILE%`.
2. **Exec-credential plugins are spawned as `Bun.spawnSync([exec.command, …args])`**
   (`kube-auth.ts:59-75`, called at `:129-130`). On Windows the common plugins
   are `kubelogin.exe`, `gke-gcloud-auth-plugin.exe`, `aws.exe`, and `.cmd`
   shims (npm-installed tools, `gcloud.cmd`). Whether Bun 1.4.3 resolves a bare
   name through `PATHEXT`, and whether it can start a `.cmd`/`.bat` at all
   (Node refuses since CVE-2024-27980), is **not verified** — the PC was not
   reachable from this planning session (ssh needed an approval it lacked).
   The design below does not depend on either answer (OD2).
3. **Pod-binary paths: no change needed.** The pod binary is picked by the POD's
   arch (`packages/cli/src/pod-binary.ts:41-56`); a release reads
   `<configDir>\bin\tentacle-bun-linux-<arch>` via `resolve`
   (`packages/cli/src/pod-binary-build.ts:229-232`, `:340-347`) — filled on
   win32 by `tentacle update`/`install.ps1` since W11 (merged e69232bf,
   `update-plan.ts:84-94` names the win32 asset). In-pod paths are POSIX string
   literals (`POD_BIN_PATH` `pod-binary.ts:33`, the stage command `:329`), never
   a host `join`. W9 only re-runs the pod-binary tests natively (Execution 0).

The 3 native fails the triage gave W9 (`cli/engine-select`, TRIAGE row 17) were
test-side and already fixed by `windows-test-triage` (b00967e5: the test now
builds `HOME_KUBECONFIG` with host `join`, `engine-select.test.ts:22`) — but it
injects `platform: "linux"` (`:105-115`), so no test covers a win32 kubeconfig.

**Repro** (to run on the PC, Execution step 0 — not run by the planner, ssh
blocked): the script below is `.tentacle/tmp/windows-k8s/probe.ts` (copy it to
`%USERPROFILE%\wk8s-tmp\probe.ts`; run
`& "$env:USERPROFILE\.bun\bin\bun.exe" "$env:USERPROFILE\wk8s-tmp\probe.ts"`).
It records how Bun spawns a bare `.exe`, a bare/absolute `.cmd`, a `%Path%`
argument, and the `cmd.exe /d /s /c` verbatim form OD1 relies on. The `KUBECONFIG`
half needs no PC: `"C:\\Users\\u\\.kube\\config".split(":")[0] === "C"`.

```ts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = join(import.meta.dir, "bin");
mkdirSync(dir, { recursive: true });
const cmdFile = join(dir, "plugcmd.cmd");
writeFileSync(cmdFile, "@echo off\r\necho ARGS=[%*]\r\necho ONE=[%~1]\r\n");
const pathWith = `${dir};${process.env.Path ?? process.env.PATH ?? ""}`;
const env = { ...process.env, Path: pathWith, PATH: pathWith } as Record<string, string>;
const cmdExe = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\cmd.exe`;
function run(label: string, argv: string[], extra: Record<string, unknown> = {}): void {
  try {
    const p = Bun.spawnSync(argv, { env, stdout: "pipe", stderr: "pipe", ...extra });
    console.log(`${label}: ok=${p.success} code=${p.exitCode} out=${JSON.stringify(p.stdout.toString().trim())} err=${JSON.stringify(p.stderr.toString().trim().slice(0, 200))}`);
  } catch (e) { console.log(`${label}: THROW ${(e as Error).message}`); }
}
console.log(`bun ${Bun.version} which(whoami)=${Bun.which("whoami")} which(plugcmd,PATH)=${Bun.which("plugcmd", { PATH: pathWith })}`);
run("1 bare .exe via PATH", ["whoami"]);
run("2 bare .cmd via PATH", ["plugcmd", "a b", "c"]);
run("3 absolute .cmd", [cmdFile, "a b", "c"]);
run("4 absolute .cmd, %Path% arg", [cmdFile, "%Path%"]);
run("5 cmd.exe /d /s /c verbatim", [cmdExe, "/d", "/s", "/c", `""${cmdFile}" "a b" "c""`], { windowsVerbatimArguments: true });
```

Output: *(to be pasted by the executor at step 0)*. Expected by OD1: line 5
prints `ARGS=["a b" "c"]` and `ONE=[a b]`.

## Implementation

*— claude-opus-5-5, 2026-12-01*

### Load-bearing assumption

**Every Windows-specific decision can be made by a pure function of
`(platform, env, isFile)`, so it is unit-testable on any host with an injected
win32 host, and the only native-only fact left is Bun's `windowsVerbatimArguments`
handing a verbatim command line to `cmd.exe`.** Proven for the first half:
kubeconfig resolution reads only `process.env.KUBECONFIG` + `homedir()`
(`kube-auth.ts:77-84`), and the cli copy already takes an injected
`EngineHostIO{env, platform, homeDir}` (`engine-select.ts:232-253`, `:577`); the
plugin spawn reads only `process.env` + `exec` (`kube-auth.ts:59-68`). The second
half: `windowsVerbatimArguments?: boolean` is a `Bun.spawnSync` option
(`bun-types@1.1.37/bun.d.ts:5048`); its runtime effect on win32 is verified by
the native test T4 (red/green on the PC) and probe line 5 — if it does not hand
`""C:\…\x.cmd" "a b""` through intact, **STOP** and re-plan OD1.

### Preconditions

- cli already depends on `@tentacle/k8s` (`engine-select.ts:34-41`), which
  re-exports `kube-auth.ts` (`packages/k8s/src/index.ts:15`): one shared rule is
  possible without a new dependency.
- `KubeExecConfig` = `{command, args?, env?, apiVersion?}` (`packages/k8s/src/kubeconfig.ts:22-27`).
- W3's rule for a system binary on win32 is an absolute `%SystemRoot%\System32\…`
  path, never a `PATH` lookup (`packages/exec/src/win-job.ts:284-285`,
  `packages/exec/src/shell.ts:119-129`); OD1 reuses it for `cmd.exe`.
- W2's platform-path pattern: `pathOf(platform)` → `win32 | posix`
  (`packages/tui/src/os-open.ts:149`).
- The test env guard points `KUBECONFIG` at `/nonexistent-tentacle-test-guard/kubeconfig`
  and `HOME`/`USERPROFILE` at a scratch dir (`scripts/test-env-guard.ts:43`, `:67`,
  `:73-74`), so no test reads a real kubeconfig on either OS.
- §7 trust: the kubeconfig and its plugin are the laptop user's own (identity
  side); the plugin already runs on the laptop today. No pod input reaches this
  code; no new pod→laptop capability. No protocol, persistence or lifecycle path
  is touched.

### Design

**D1 — one kubeconfig-path rule, in `@tentacle/k8s`.** Export from `kube-auth.ts`:

```ts
export function kubeconfigPath(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
  platform: string,
): string
```

`KUBECONFIG` split on `platform === "win32" ? ";" : ":"`; the first NON-EMPTY
entry wins (kubectl ignores empty entries; first-entry-wins is today's rule, OD3);
none → `pathOf(platform).join(homeDir, ".kube", "config")` (`win32`/`posix` from
`node:path`). `defaultKubeconfigPath()` becomes
`kubeconfigPath(process.env, homedir(), process.platform)`.
`engine-select.ts` deletes its private copy (`:539-545`) and calls
`kubeconfigPath(io.env, io.homeDir, io.platform)` at `:577`.

**D2 — resolve the plugin command ourselves on win32 (OD2).** New pure function
in `kube-auth.ts`:

```ts
export interface ExecPluginHost {
  readonly platform: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly isFile: (path: string) => boolean;
}
export interface ExecPluginSpawn {
  readonly argv: readonly string[];
  readonly windowsVerbatimArguments?: true;
}
export function execPluginSpawn(exec: KubeExecConfig, host: ExecPluginHost): ExecPluginSpawn
```

- Not win32 → `{ argv: [exec.command, ...(exec.args ?? [])] }`, no `isFile` call
  (POSIX byte-identical).
- win32, mirroring Go's `exec.LookPath` (what kubectl does): extensions =
  `PATHEXT` (env key looked up case-insensitively; unset/empty → `.COM;.EXE;.BAT;.CMD`).
  Candidates: the name as-is if it already ends with one of them, else the name +
  each extension in order. A command containing `\` or `/` is checked as given
  (no `PATH` search); a bare name is searched in each `PATH` dir (key `Path`/`PATH`,
  case-insensitive; empty entries skipped). **No current-directory search**
  (Go ≥ 1.19 behaviour; CreateProcess's CWD-first lookup is a hijack vector).
  None found → throw `exec credential plugin "<command>" not found (searched PATH
  with <exts>)`.
- Resolved `.exe`/`.com`/other → `{ argv: [resolved, ...args] }`.
- Resolved `.cmd`/`.bat` (case-insensitive) → OD1:
  `{ argv: [<SystemRoot>\System32\cmd.exe, "/d", "/s", "/c", `"${tokens}"`],
  windowsVerbatimArguments: true }` where `tokens` = the resolved path and each
  arg, each wrapped in `"…"`, joined by spaces. Any token containing `"`, `%`,
  `!`, CR, LF or NUL → throw `exec credential plugin "<command>": argument <n>
  contains <char>, which cmd.exe would reinterpret — not run` (never run it
  half-escaped). `SystemRoot` from `host.env` (case-insensitive), default
  `C:\Windows`.

`runExecPlugin(exec, host = defaultExecPluginHost())` (`:59`) builds the env as
today, then spawns `execPluginSpawn(...)` with
`...(s.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {})`;
error and JSON handling unchanged. `runExecPlugin` is exported (for T4) but
`loadKubeClientOptions` keeps calling it with the default host.
`defaultExecPluginHost()` = `{ platform: process.platform, env: process.env,
isFile: (p) => statSync(p, {throwIfNoEntry: false})?.isFile() === true }`.

**D3 — pod binary: no code change** (Context 3). Execution step 0 runs the
pod-binary test files natively to confirm.

#### Orchestrator decisions

- **OD1 — `.cmd`/`.bat` plugins: run through `%SystemRoot%\System32\cmd.exe /d /s /c`
  with verbatim, fully-quoted args, refusing `" % !` CR LF NUL** (recommended,
  taken). Alternatives: (b) through W3's `hostShell()` (Git Bash/pwsh quoting, a
  second quoting dialect, and Git Bash may be absent); (c) refuse `.cmd` outright
  (breaks npm-shim plugins). (a) is Node's own `shell:true` shape on win32 and
  fails closed on the BatBadBut characters.
- **OD2 — own `PATH`×`PATHEXT` resolver, injected `isFile`** (taken), not
  `Bun.which` / Bun's argv0 search: their win32 semantics are unverified here and
  a pure resolver is testable on the Mac gate. An absolute `.exe` path spawns on
  any Bun.
- **OD3 — `KUBECONFIG`: first non-empty entry, no merge** (taken). Merging the
  list (kubectl semantics) is pre-existing on every OS and out of W9.
- **OD4 — home = `homedir()` (`%USERPROFILE%`)** (taken), not client-go's
  `HOME`→`HOMEDRIVE+HOMEPATH`→`USERPROFILE` probe: matches the slice
  (`%USERPROFILE%\.kube\config`) and every other tentacle path on win32. Debt below.
- **OD5 — no live cluster needed** (taken): the change is resolution + spawn,
  fully exercised by fakes and the native T4; the API traffic path (fetch/WS
  with per-call `tls`) is unchanged. The plan does not stand on a LAN kind cluster.

### Files

1. `packages/k8s/src/kube-auth.ts` — `kubeconfigPath`, `execPluginSpawn`,
   `ExecPluginHost`, `defaultExecPluginHost`, `runExecPlugin` exported + host param.
2. `packages/k8s/test/kubeconfig-path.test.ts` (new) — T1.
3. `packages/k8s/test/exec-plugin.test.ts` (new) — T3, T4.
4. `packages/cli/src/engine-select.ts` — drop `kubeconfigPath` copy, import it.
5. `packages/cli/test/engine-select.test.ts` — T2.
6. `changelog.d/windows-k8s.fixed.md` — one bullet: `- **Kubernetes from native
   Windows.** \`KUBECONFIG\` lists use \`;\`, and exec-credential plugins that are
   \`.exe\`, \`.cmd\` or \`.bat\` are found on \`PATH\` and run.`

### Failure modes

- `KUBECONFIG` unset, `""`, or only separators (`;;`) → the home default (T1).
- `KUBECONFIG` first entry missing → `readFileSync` throws ENOENT naming the
  now-correct path (unchanged behaviour, right file); `kubeNamespace` keeps its
  "no kubeconfig at <path>" error (`engine-select.ts:583-585`).
- A POSIX `KUBECONFIG` with a leading `:` (`:/a`) → `/a` (today: `""` → ENOENT on
  `""`); a strict improvement, pinned by T1.
- Plugin not on `PATH` (win32) → a named "not found" error instead of an opaque
  Bun ENOENT; POSIX keeps today's Bun error (no resolution there).
- `PATHEXT` unset, `Path` vs `PATH` key casing, empty `PATH` entries → T3.
- Explicit extension (`kubelogin.exe`) → not re-suffixed; `x.EXE` vs `.exe`
  case-insensitive (T3).
- `.cmd` arg with `%`/`"`/`!`/newline → refused before any spawn, nothing runs
  (T3); a `.cmd` path containing one (e.g. `C:\100%\x.cmd`) → same refusal.
- Plugin exits non-zero / prints non-JSON → unchanged (`kube-auth.ts:69-74`).
- `cmd.exe` exit code: `/c` returns the batch file's exit code → non-zero still
  surfaces as "failed" (T4 checks a failing `.cmd` → error with its stderr).
- Version skew / persistence / protocol: none (laptop-local resolution only).

### Tests

Red before green on the **assertion**, not an import error: the executor first
adds `kubeconfigPath` and `execPluginSpawn` with TODAY's behaviour
(`split(":")` + host `join`; `[command, ...args]`), runs the tests → red, then
implements. Repo style: no `!`, double quotes; no new skip on any host (a
win32-native test runs its POSIX twin on Mac/Linux, like
`packages/agent/test/session-store.test.ts:72`).

- **T1 `kubeconfigPath`** (any host): win32 `C:\a\k;D:\b\k` → `C:\a\k`
  (red today: `C`); win32 `;C:\k` → `C:\k`; posix `/a:/b` → `/a`, `:/a` → `/a`;
  unset/`""`/`";;"` → `C:\Users\u\.kube\config` (win32) and
  `/home/u/.kube/config` (linux) — exact strings, not host `join`.
- **T2 `kubeNamespace`** (any host): `io` with `platform: "win32"`,
  `homeDir: "C:\\Users\\u"`, `KUBECONFIG: "C:\\k\\config;C:\\other"`, `readFile`
  answering only `C:\k\config` → namespace from that file and
  `kubeconfig: "C:\\k\\config"` (red today: reads `C`). Mutation: restore the
  local `split(":")` copy → T2 fails.
- **T3 `execPluginSpawn`** (any host, injected win32 host): bare `kubelogin`,
  `Path` = `C:\a;;C:\b`, `isFile` true only for `C:\b\kubelogin.EXE` → argv
  `["C:\\b\\kubelogin.EXE", ...args]` (red today: `["kubelogin", …]`);
  `PATHEXT` unset → `.COM;.EXE;.BAT;.CMD` order (a `.com` and `.exe` both present
  → `.com`); `kubelogin.exe` not re-suffixed; bare `plug` → `plug.cmd` →
  `[C:\Windows\System32\cmd.exe, "/d", "/s", "/c", "\"\"C:\\b\\plug.cmd\" \"a b\" \"c\"\""]`
  + `windowsVerbatimArguments: true`; `SystemRoot: "D:\\Win"` honoured; arg
  `%Path%` / `a"b` / `x\ny` → throws, `isFile`-only (no spawn seam called); not
  found → throws naming the command; a command with `\` is not searched on
  `PATH`; linux host → `[command, ...args]` and `isFile` never called.
- **T4 native `runExecPlugin`** (real spawn): writes a plugin into a temp dir
  (from `mkdtempSync(tmpdir())`) that prints an `ExecCredential` with
  `status.token` = its first argument, and calls `runExecPlugin` with a host whose
  env `PATH` = that dir. win32: `plug.cmd`, bare command `plug`, arg `a b` →
  token `a b`; a second `.cmd` that `exit /b 3` with stderr → throws "failed:
  <stderr>". POSIX twin: an executable `/bin/sh` script by absolute path, same
  assertions. **Red natively** on today's code is expected for the `.cmd` case
  (if Bun already runs it, record that in Execution — the red then stands on T3).
- Mutation for OD1: drop `windowsVerbatimArguments` → T4 must fail on the PC.

## Execution

*— DeepSeek V4.1 Flash (exec), 2026-12-01*

**Step 0 — the load-bearing check, on the PC** (`ssh -i ~/.ssh/win-pc-key
giuli@192.168.1.2`, bun 1.4.5; the planning session had no ssh, this one did).

Probe (`%USERPROFILE%\wk8s-tmp\probe.ts`, the Context's script + a line 5b):

```
bun 1.4.5 systemRoot=C:\WINDOWS which(whoami)=C:\WINDOWS\system32\whoami.exe which(plugcmd,PATH)=C:\Users\giuli\wk8s-tmp\bin\plugcmd.cmd
1 bare .exe via PATH: ok=true code=0 out="laptop-8pji0g6s\\giuli" err=""
2 bare .cmd via PATH: ok=true code=0 out="ARGS=[\"a b\" c]\r\nONE=[a b]" err=""
3 absolute .cmd: ok=true code=0 out="ARGS=[\"a b\" c]\r\nONE=[a b]" err=""
4 absolute .cmd, %Path% arg: THROW The argument 'args[1]' contains a cmd.exe special character and cannot be safely passed to a .bat/.cmd file. Received "%Path%"
5 cmd.exe /d /s /c verbatim: ok=true code=0 out="ARGS=[\"a b\" \"c\"]\r\nONE=[a b]" err=""
5b same WITHOUT windowsVerbatimArguments: ok=false code=1 out="" err="Impossibile trovare il percorso di rete."
```

Line 5 is exactly OD1's expectation (`ARGS=["a b" "c"]`, `ONE=[a b]`) ⇒ the
assumption HOLDS: `windowsVerbatimArguments: true` hands the whole line to
`cmd.exe` intact, and 5b shows it is load-bearing, not decoration. Two facts the
plan did not know, both recorded rather than re-planned: Bun 1.4.5 **does** start
a bare and an absolute `.cmd` (lines 2-3), so T4's `.cmd` case is NOT red on
today's code; and Bun's own route throws on a `%` argument (line 4) — the reason
the `.cmd` path is ours (OD2) with an explicit refusal, not Bun's escaping.
`PATHEXT` on this box is `.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC;.CPL`,
so the resolver's default list applies only when it is unset.

**Step 0 — native baseline** (PC checkout `C:\Users\giuli\tentacle-w2` @ 778e27a4,
an ancestor of this branch with no diff in the files touched here):
`bun test` on `k8s/test/kubeconfig.test.ts`, `cli/test/engine-select.test.ts`,
`cli/test/pod-binary.test.ts`, `cli/test/pod-binary-build.test.ts`,
`cli/test/kept-cmd.test.ts` → **141 pass, 9 skip (pre-existing, kept-cmd), 0 fail**
⇒ D3 confirmed: the pod-binary path needs no change on win32.

**Red before green.** `kubeconfigPath` and `execPluginSpawn` were first added
with today's behaviour (`split(":")`, host `join`, `[command, ...args]`) and the
new tests written against the plan's assertions: **16 fail / 19 pass** across
`k8s/test/kubeconfig-path.test.ts`, `k8s/test/exec-plugin.test.ts` and
`cli/test/engine-select.test.ts`. Sample reds: `kubeconfigPath` win32 →
`"C"`; posix `:/a` → `""`; win32 default → `"C:\Users\u/.kube/config"` (host
`join`); T2 → `kubeconfig has no current-context … no kubeconfig at C`;
`execPluginSpawn` win32 → `["kubelogin", …]` unchanged. T4 passed on POSIX at
that point (a script by absolute path spawns the same either way) — see the
`.cmd` note above for why its native twin was not red either. **The red stands on
T1/T2/T3, which are the resolution assertions.**

**Implemented** in the plan's order: D1 `kubeconfigPath(env, homeDir, platform)`
+ `pathOf` in `packages/k8s/src/kube-auth.ts`; `defaultKubeconfigPath()` now
delegates to it; `packages/cli/src/engine-select.ts` deletes its private copy and
calls `kubeconfigPath(io.env, io.homeDir, io.platform)`. D2 `ExecPluginHost` /
`ExecPluginSpawn` / `execPluginSpawn` / `defaultExecPluginHost`, `runExecPlugin`
exported with an injectable host, spawning `execPluginSpawn(...)`'s argv with
`windowsVerbatimArguments` only when the spawn asks for it. D3 nothing.

**Drift from the Implementation (2 items, both found natively, both kept in the
doc rather than forced):**

1. **The resolver's env** is `{ ...host.env, ...execOverrides }`, and the
   process's env stays `{ ...process.env, ...execOverrides }` (today's, byte for
   byte). The Implementation said only "builds the env as today, then spawns";
   the first cut passed that same `process.env`-derived object to the resolver,
   which **wiped the injected `PATH`** and made native T4 fail
   (`exec credential plugin "plug" not found (searched PATH with .COM .EXE …)`).
   A kubeconfig's own `env` entries must override in both worlds, and the host
   supplies the substrate — the injectable seam the whole design rests on.
2. **`cli/test/engine-select.test.ts`'s `HOME_KUBECONFIG`** was `join("/home/u",
   ".kube", "config")` (host `join`, a `windows-test-triage` leftover). Its `io`
   fixtures inject `platform: "linux"`, and the rule now follows the INJECTED
   platform — so on the PC three pre-existing `kubeNamespace` tests failed on the
   backslash path. The fixture is the POSIX literal `/home/u/.kube/config` now,
   which is T1's own rule ("exact strings, not host `join`"); nothing else in
   that file changed.

**Green.** Mac: `kubeconfig-path.test.ts` + `exec-plugin.test.ts` +
`engine-select.test.ts` + `kubeconfig.test.ts` → **42 pass, 0 fail**. PC (the
same files, plus `pod-binary.test.ts`, `pod-binary-build.test.ts`,
`kept-cmd.test.ts`) → **158 pass, 9 pre-existing skips, 0 fail**, including both
win32 T4 real spawns (`plug.cmd` → token `a b`; a `.cmd` that `exit /b 3` →
`failed: boom`). `bunx tsc -p packages/k8s` clean; `bunx tsc -p packages/cli`
reports only its 162 pre-existing standalone-config errors (none in
`engine-select.ts` — the root config is the gate's authority); `bunx biome check`
clean on all five changed files. The full gate is the orchestrator's, not run
here.

**Mutation checks (paste).**

- *T2, restore the local `split(":")` copy* (`engine-select.ts`):
  `(fail) kubeNamespace > a win32 host splits KUBECONFIG on ;` — 18 pass, 1
  fail; reverted → 19 pass, 0 fail.
- *OD1, drop `windowsVerbatimArguments` on the PC*: both T4 win32 tests fail —
  `exec credential plugin "plug" failed: Impossibile trovare il percorso di rete.`
  and `'""C:\…\boom.CMD""' non è riconosciuto come comando interno o esterno`
  ("`""…""`" is not recognized as an internal or external command) — 0 pass, 2
  fail; restored → 2 pass, 0 fail.
- *The stub phase itself* is the third mutation: today's two implementations ⇒ 16
  reds, as above.

**Per slice:** T1 DONE · T2 DONE · T3 DONE · T4 DONE (Mac + PC) · D1 DONE · D2
DONE · D3 DONE (no change needed, re-confirmed natively) · changelog DONE ·
Review PARTIAL (left to the reviewer).

### Fix round 1

*— claude-opus-5-5 (executor), 2026-12-01*

**Finding 1 (MEDIUM, win32 `env: PATH` override ignored) — FIXED.** Root cause: the
process env (and the resolver env) was a plain `{ ...base, ...overrides }`, so on
win32 `Path` (Windows' own spelling) and `PATH` (the kubeconfig's) both survived
and `envValue`'s first case-insensitive match — the inherited `Path` — won.

New pure helper `execPluginEnv(base, overrides, platform)`
(`packages/k8s/src/kube-auth.ts:94`): on win32 any base key equal to an override
ignoring case is **dropped**, so one spelling remains; POSIX keys are
case-sensitive and untouched. Used at both sites the finding names: the plugin's
own env (`runExecPlugin`, `:70`) and the resolution env — `execPluginSpawn` now
merges `host.env` with the plugin's `env` before `pluginExtensions` /
`resolvePlugin` / the `SystemRoot` lookup (`:249-269`), so a T3 resolution case
sees the override too. `execOverrides` (`:227`) is the 4-line loop lifted out of
`runExecPlugin` (no behaviour change).

**Red before green** (stub = today's plain spread, as the executor's own stub
phase): `execPluginSpawn > a plugin \`PATH\` override beats the host's \`Path\`` →
received `"C:\Windows\System32\kubelogin.EXE"` (wanted `C:\tools\kubelogin.EXE`);
`execPluginEnv > win32: an override replaces the base key whatever its case` →
`+ "Path": "C:\Windows\System32"` alongside `"PATH"` — **15 pass, 2 fail**. After
the fix: **16 pass, 0 fail**.

**Mutation checks (paste; each reverted, tree back to the two intended files).**

- *Restore the plain spread* (= the stub above): those 2 tests fail again.
- *Drop the platform gate* (`platform === "win32"` → always) ⇒
  `(fail) execPluginEnv > POSIX: keys are case-sensitive, so both spellings stay`
  — 15 pass, 1 fail.
- *Resolver uses the un-merged env* (`resolvePlugin(…, host)` instead of
  `{ ...host, env }`) ⇒ `(fail) execPluginSpawn resolution > a plugin \`PATH\`
  override beats the host's \`Path\`` — 15 pass, 1 fail, i.e. the wiring itself is
  pinned, not just the helper.

**Drift from the Implementation:** none of substance. Finding 1's note is now
true of the resolver env as well (Execution drift 1's claim), and the spawn env
keeps today's base (`process.env`), only with win32 duplicate keys dropped. Files
touched: `packages/k8s/src/kube-auth.ts`, `packages/k8s/test/exec-plugin.test.ts`
(+3 tests). The spawn-env half is pinned by the pure helper (both call sites);
its real child env is only observable in a native win32 spawn (T4 on the PC), not
re-run in this round.

**Narrow gate here:** `exec-plugin.test.ts` 16/16, `kubeconfig.test.ts` 7/7,
`cli/test/engine-select.test.ts` 19/19 · `bunx tsc -p packages/k8s` clean ·
`bunx biome check` clean on both files. Full `bun run check` is the
orchestrator's.

### Fix round 1 — review round 3's LOW test gaps

*— deepseek (executor), 2026-12-01*

**No HIGH/MEDIUM to fix.** Round 3's verdict is PASS; its only actionable residue
is the two mutations it reported as surviving the Mac gate (LOW, non-vacuity
gaps, §9). Both are now pinned by tests; no production code changed.

**Closed: `!`, CR, NUL were unpinned in `CMD_UNSAFE`** (`kube-auth.ts:155-161`).
The old refusal test covered `%`, `"` and LF only, so dropping any other entry
was invisible on this host. New test `\`!\`, CR and NUL are refused too` gives
each its own assertion (one `toThrow` per character, `argument 1 contains <label>`).

**Closed: the batch route's case-insensitivity was unpinned** (`:250`,
`/\.(cmd|bat)$/i`). New test `the batch route matches \`.CMD\` and \`.BAT\`,
whatever the case` asserts the whole spawn for a resolved `C:\b\plug.CMD`
(cmd.exe + `/d /s /c` + the quoted line + `windowsVerbatimArguments`) and the
verbatim flag for a `plug.BAT` resolved through `PATHEXT: ".BAT"`. Previously
only the native PC run (T4) covered the upper-case spelling.

**Red before green / mutation checks (paste; each mutation applied to
`kube-auth.ts`, run, reverted — `kube-auth.ts` is never in `git status` after
a revert, so the source is byte-identical):**

| mutation | result |
| --- | --- |
| drop `["!", "!"]` | `Expected pattern: /argument 1 contains !/` · `Received function did not throw` — `(fail) … \`!\`, CR and NUL are refused too` — **17 pass, 1 fail** |
| `\r` entry dropped (alone) | `Expected pattern: /argument 1 contains CR/` · did not throw — `(fail) … \`!\`, CR and NUL are refused too` — **17 pass, 1 fail** |
| `\0` entry dropped (alone) | `Expected pattern: /argument 1 contains NUL/` · did not throw — `(fail) … \`!\`, CR and NUL are refused too` — **17 pass, 1 fail** |
| `if (!/\.(cmd\|bat)$/i.test(resolved))` → `if (!/\.cmd$/.test(resolved))` | `(fail) … the batch route matches \`.CMD\` and \`.BAT\`, whatever the case` — **17 pass, 1 fail** |

Restored (no mutation, the shipped code): `exec-plugin.test.ts` **18 pass, 0
fail**.

**Accepted, not changed (outside the approved Implementation; both LOW in round
3):** a plugin command whose extension is not in `PATHEXT` (`x.py`) gets our
named not-found error where Go would stat the file as given — an error-text
difference in a not-found path; and T4 still resolves against the injected
`host.env` while spawning with `process.env` — a test-only difference. The LIVE
half of T4 (a real win32 spawn) remains pinned only by the native PC run.

**Narrow gate here:** `exec-plugin` + `kubeconfig-path` + `engine-select` = **41
pass, 0 fail**, 105 `expect()` calls (was 39) · `bunx tsc -p packages/k8s` clean ·
`bunx biome check packages/k8s/test/exec-plugin.test.ts` clean. Full `bun run
check` is the orchestrator's gate. Files touched: `packages/k8s/test/exec-plugin.test.ts` (+26).

**Premise re-check:** `KUBECONFIG` is still read only in `kubeconfigPath`
(`kube-auth.ts:119`; the only other hits are a doc comment and a help string) —
round 3's premise holds.

## Review

*— claude-opus-5-5, 2026-12-01* (fresh context; same model as the planner, different family from the DeepSeek executor)

**Verdict: REQUEST-CHANGES** (1 MEDIUM).

1. **MEDIUM — a kubeconfig `env: PATH` override is ignored on win32** (`packages/k8s/src/kube-auth.ts:71`, `:144-157`). Windows' real env key is `Path`; a kubeconfig writes `PATH`. `{ ...host.env, ...overrides }` keeps BOTH keys, and `envValue` returns the FIRST case-insensitive match → the inherited `Path`. Execution drift 1 claims the override "must override in both worlds"; it does not. Trace (`.tentacle/tmp/windows-k8s/override.ts`): host `{Path:"C:\\Windows\\System32"}` + override `{PATH:"C:\\tools"}`, file `C:\tools\kubelogin.EXE` → `ERR exec credential plugin "kubelogin" not found`. Fix: merge the overrides case-insensitively on win32 (drop any host key equal ignoring case, for both the resolver env and the spawn env), plus a T3 case with `Path` on the host and `PATH` in `exec.env`.

**Gate:** touched files 35 pass / 0 fail (`exec-plugin`, `kubeconfig-path`, `engine-select`); `bun run lint` clean; `bun run typecheck` clean. The full `bun run check` was not run (scope: the touched files only).

**Mutation (reverted; tree byte-identical, `git status` clean):** win32 split `";"`→`":"` ⇒ T1×3 + T2 fail; `%` dropped from `CMD_UNSAFE` ⇒ the refusal test fails; separator commands searched on PATH + cwd ⇒ the separator test fails. Dropping `windowsVerbatimArguments` is pinned only natively (T4 on the PC), as planned.

**Premises:** D1 cli copy removed, one rule (`engine-select.ts:570`) TRUE; `KUBECONFIG` read only via `kubeconfigPath` (grep) TRUE; POSIX argv byte-identical, no `isFile` call TRUE (test + code).

**Attacks tried:** other `KUBECONFIG` split sites (none) · cmd metacharacters `& | ^ < >` inside the quoted tokens (literal in cmd, fine) · a relative `PATH` entry (`.`) still resolves from the cwd (LOW: Go rejects this with `ErrDot`; not default on Windows) · a trailing `\` in an arg reaches an npm shim's `node` as `\"` (LOW: garbles, no injection) · env override casing (finding 1).

**Executor:** followed the plan, recorded both drifts honestly; drift 1's fix is incomplete on the exact platform it targets.

### Round 2

*— claude-opus-5-5, 2026-12-01*

**Verdict: PASS.** Finding 1 is fixed. `execPluginEnv` (`kube-auth.ts:90`) drops any base key that matches an override ignoring case on win32 and keeps every key as it is on POSIX. It now builds both the process env (`:67`) and the env used to find the plugin (`:246`), so a kubeconfig's `PATH`/`PATHEXT`/`SystemRoot` overrides also apply to the lookup.

**Mutations (reverted; `git status` clean):** (A) match the key with its case kept ⇒ the `PATH`-beats-`Path` test and the `execPluginEnv` win32 test fail; (B) leave `exec.env` out of the lookup ⇒ the `PATH`-beats-`Path` test fails.

**Regressions:** POSIX is unchanged: the early return comes before any env work, and the process env is still `{...process.env, ...overrides}` minus `undefined` values. **Gate:** `packages/k8s/test` + `engine-select` = 133 pass, 0 fail, 1 skip (the opt-in live-k8s test); lint clean; typecheck clean.

### Round 3

*— claude-opus-5-5, 2026-12-01* (fresh context; same model as the planner and the round 1–2 reviewer, so blind spots may be shared; a different family from the DeepSeek executor)

**Verdict: PASS** (no HIGH/MEDIUM).

**Gate:** touched files (`exec-plugin`, `kubeconfig-path`, `engine-select`) 39 pass / 0 fail; `bun run lint` clean; `bun run typecheck` clean. I did not run the full `bun run check`.

**Mutations (reverted from a scratch copy; `git status` clean):** with `hasExt` forced false, the explicit-extension test fails. With `KUBECONFIG` taking `[0]` instead of the first non-empty entry, 3 T1 tests fail. Two mutations **survive on the Mac gate** (LOW test gaps): dropping `!` from `CMD_UNSAFE`, and narrowing the batch regex to a case-sensitive `.cmd` (so `.bat` and `.CMD` are no longer covered). On the PC, native T4 does cover the `.CMD` spelling, because the real PATHEXT is upper-case.

**Premises:** the cli copy is removed and `engine-select.ts:570` calls the shared `kubeconfigPath` (TRUE). `KUBECONFIG` is read only through `kubeconfigPath`, which grep confirms (TRUE). `loadKubeClientOptions` → `runExecPlugin(ctx.exec)` uses the default host (`kube-auth.ts:331`) (TRUE).

**Attacks tried:**
- `&`, `^`, `|` and spaces in a quoted `.cmd` path or argument: cmd treats them as literal, so no finding.
- An extension that is not in PATHEXT (`x.py`): we get a named not-found error, where Go would stat the file as given. LOW.
- T4 resolves against `host.env` but spawns with `process.env`. That differs only in tests, not in production. Nit.
- The leftover `join` import in `engine-select`: lint is clean.

**Executor:** fixed the round-1 finding with tests that the round-2 mutations showed are not vacuous.

### Round 2 (re-review of the round-3 LOW fixes, commit 55fe1efa)

*— claude-opus-5-5, 2026-12-01* (fresh context; same model as the planner and the earlier reviews)

**Verdict: PASS.** The commit adds only tests (`exec-plugin.test.ts`, +26 lines); no source changes, so there is nothing to regress. Both LOW gaps are now closed on the Mac tests.

**Mutations** (each from a scratch copy, reverted; `git status` clean):
- Drop `!` from `CMD_UNSAFE` and narrow the batch regex to `.cmd`: the new `!`/CR/NUL test and the `.CMD`/`.BAT` test both fail.
- Drop the `i` flag from the batch regex: the `.CMD`/`.BAT` test fails.

**Gate:** the 3 touched test files pass (41 pass, 0 fail). `bun run lint` is clean and `bun run typecheck` is clean.

## Appendix — debt / not in W9

- `KUBECONFIG` merge semantics (kubectl merges every listed file) — all OSes.
- Relative `certificate-authority` / `client-certificate` / exec `command` paths
  are resolved against the cwd, not the kubeconfig's directory as kubectl does
  (`kube-auth.ts:41-48`) — all OSes.
- client-go's `HOME`-first home probe on Windows (OD4).
- `installHint` / `KUBERNETES_EXEC_INFO` for exec plugins — not parsed/sent today.
